import {
  Body,
  CanActivate,
  Controller,
  Delete,
  ExecutionContext,
  ForbiddenException,
  Get,
  HttpException,
  Injectable,
  Module,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { loadEnv } from '@shopmaster/config';
import { JwtService } from '@nestjs/jwt';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsPositive,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import type { Request, Response } from 'express';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { CurrentUser } from '../../common/auth/decorators';
import { JwtAuthGuard, SuperAdminGuard } from '../../common/auth/guards';
import { PrismaService } from '../prisma/prisma.service';
import {
  assertOwnerBilling,
  BillingService,
  refreshSubscriptionStatus,
  type Cycle,
} from './billing.service';
import { FetchGatewayHttp, GATEWAY_HTTP, GatewaysService } from './gateways';
import { PlatformService } from './platform.service';

class ChangePlanDto {
  @IsString() @MaxLength(40) planCode!: string;
  @IsIn(['MONTHLY', 'ANNUAL']) cycle!: Cycle;
}
class RenewDto {
  @IsOptional() @IsIn(['MONTHLY', 'ANNUAL']) cycle?: Cycle;
}
class CheckoutDto extends ChangePlanDto {
  @IsIn(['SSLCOMMERZ', 'BKASH', 'NAGAD']) gateway!: string;
}
class ExtendTrialDto {
  @Type(() => Number) @IsInt() @Min(1) @Max(365) days!: number;
}
class GrantPlanDto {
  @IsString() planCode!: string;
  @IsIn(['MONTHLY', 'ANNUAL']) cycle!: Cycle;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(36) months?: number;
}
class ManualPaymentDto {
  @IsString() planCode!: string;
  @IsIn(['MONTHLY', 'ANNUAL']) cycle!: Cycle;
  @Type(() => Number) @IsNumber() @IsPositive() amount!: number;
  @IsIn(['CASH', 'BANK', 'BKASH', 'NAGAD', 'CARD']) method!: string;
  @IsOptional() @IsString() @MaxLength(120) reference?: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}
class PlanDto {
  @IsString() @MaxLength(40) code!: string;
  @IsString() @MaxLength(80) name!: string;
  @IsOptional() @IsString() @MaxLength(300) description?: string;
  @Type(() => Number) @IsNumber() @Min(0) priceMonthly!: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) priceYearly?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(90) trialDays?: number;
  @IsOptional() @IsObject() limits?: Record<string, number>;
  @IsOptional() @IsObject() features?: Record<string, unknown>;
  @IsOptional() @Type(() => Number) @IsInt() sortOrder?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
class UpdatePlanDto {
  @IsOptional() @IsString() @MaxLength(80) name?: string;
  @IsOptional() @IsString() @MaxLength(300) description?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) priceMonthly?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) priceYearly?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(90) trialDays?: number;
  @IsOptional() @IsObject() limits?: Record<string, number>;
  @IsOptional() @IsObject() features?: Record<string, unknown>;
  @IsOptional() @Type(() => Number) @IsInt() sortOrder?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

/**
 * Global subscription enforcement (Phase 12):
 * - SUSPENDED tenant: everything blocked except auth/me, billing reads and
 *   current-business read (so the owner can see why); Super Admin exempt.
 * - EXPIRED/CANCELLED subscription: read-only — writes 402
 *   SUBSCRIPTION_EXPIRED, GETs + billing/auth allowed.
 * - PAST_DUE (3-day grace): writes allowed; billing payload flags pastDue.
 * Public/anonymous requests and tenants without a subscription row pass.
 */
@Injectable()
export class SubscriptionGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request & { user?: AuthenticatedUser }>();
    // Global guards run before route-level Passport guards, so verify the
    // Bearer JWT here ourselves (invalid/absent token -> let JwtAuthGuard
    // produce the 401; enforcement only applies to verified principals).
    let user = req.user;
    if (!user) {
      const header = req.headers.authorization ?? '';
      if (header.startsWith('Bearer ')) {
        try {
          const payload = (await new JwtService({
            secret: loadEnv().JWT_ACCESS_SECRET,
          }).verifyAsync(header.slice(7), { algorithms: ['HS256'] })) as any;
          user = {
            userId: payload.sub,
            tenantId: payload.tenantId,
            membershipId: payload.membershipId,
            role: payload.role,
            permissions: payload.permissions ?? [],
            isSuperAdmin: Boolean(payload.isSuperAdmin),
          };
        } catch {
          return true;
        }
      }
    }
    if (!user?.tenantId) return true; // platform routes skipped by path below
    const path = req.path ?? req.url ?? '';
    if (/\/(auth|health|business-types|platform)(\/|$)/.test(path)) return true;
    const tenant = await this.prisma.db.tenant.findUnique({
      where: { id: user.tenantId },
      select: { status: true },
    });
    if (!tenant) return true;
    if (tenant.status === 'SUSPENDED') {
      const allowedRead =
        req.method === 'GET' && /\/(billing|businesses\/current)(\/|$)/.test(path);
      if (!allowedRead) {
        throw new ForbiddenException({
          error: 'tenant_suspended',
          message: 'This business is suspended by the platform. Contact ShopMaster support.',
        });
      }
      return true;
    }
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;
    if (/\/billing(\/|$)/.test(path)) return true;
    const sub = await this.prisma.db.subscription.findFirst({
      where: { tenantId: user.tenantId },
      orderBy: { createdAt: 'desc' },
      include: { plan: true, pendingPlan: true },
    });
    if (!sub) return true;
    const refreshed = await refreshSubscriptionStatus(this.prisma.db, sub);
    if (['EXPIRED', 'CANCELLED'].includes(refreshed.status)) {
      throw new HttpException(
        {
          error: 'subscription_expired',
          message:
            'Subscription expired. Renew from Billing to continue making changes (read-only until then).',
        },
        402,
      );
    }
    return true;
  }
}

@ApiTags('billing')
@Controller({ version: '1' })
export class BillingController {
  constructor(
    private readonly billing: BillingService,
    private readonly gateways: GatewaysService,
  ) {}

  @Get('billing/plans')
  @ApiOperation({
    summary: 'Public subscription plans (Starter/Basic/Business/Enterprise/Home Rent)',
  })
  plans() {
    return this.billing.listPlans();
  }

  @Get('billing/subscription')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  subscription(@CurrentUser() user: AuthenticatedUser) {
    return this.billing.getSubscription(user);
  }

  @Post('billing/change-plan')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Quote upgrade (prorated) or schedule downgrade at period end' })
  changePlan(@CurrentUser() user: AuthenticatedUser, @Body() dto: ChangePlanDto) {
    assertOwnerBilling(user);
    return this.billing.changePlan(user, dto.planCode, dto.cycle);
  }
  @Post('billing/renew')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  renew(@CurrentUser() user: AuthenticatedUser, @Body() dto: RenewDto) {
    assertOwnerBilling(user);
    return this.billing.renew(user, dto.cycle);
  }
  @Post('billing/cancel')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  cancel(@CurrentUser() user: AuthenticatedUser) {
    assertOwnerBilling(user);
    return this.billing.cancel(user);
  }
  @Post('billing/checkout')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Start gateway checkout; 503 GATEWAY_NOT_CONFIGURED without merchant credentials',
  })
  checkout(@CurrentUser() user: AuthenticatedUser, @Body() dto: CheckoutDto) {
    assertOwnerBilling(user);
    return this.billing.checkout(user, dto.planCode, dto.cycle, dto.gateway);
  }
  @Get('billing/invoices')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  invoices(@CurrentUser() user: AuthenticatedUser) {
    assertOwnerBilling(user);
    return this.billing.invoices(user);
  }
  @Get('billing/payments')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  payments(@CurrentUser() user: AuthenticatedUser) {
    assertOwnerBilling(user);
    return this.billing.payments(user);
  }

  // ------------------------------------------------ gateway callbacks
  // Public by necessity (gateway servers/browsers call them). Nothing is
  // marked paid here without server-side verification in GatewaysService.
  private async respond(req: Request, res: Response, result: { status: string }) {
    if ((req.headers.accept ?? '').includes('text/html')) {
      return res.redirect(
        `${loadEnv().PUBLIC_WEB_URL.replace(/\/$/, '')}/app/billing?payment=${result.status}`,
      );
    }
    return res.json(result);
  }
  @Post('billing/callbacks/sslcommerz/ipn')
  async sslIpn(@Body() body: Record<string, unknown>, @Req() req: Request, @Res() res: Response) {
    const verified = await this.gateways.sslVerify(body);
    return this.respond(
      req,
      res,
      verified.tranId
        ? await this.billing.settleVerified(verified.tranId, verified)
        : { status: 'FAILED' },
    );
  }
  @Post('billing/callbacks/sslcommerz/success')
  async sslSuccess(
    @Body() body: Record<string, unknown>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const verified = await this.gateways.sslVerify(body);
    return this.respond(
      req,
      res,
      verified.tranId
        ? await this.billing.settleVerified(verified.tranId, verified)
        : { status: 'FAILED' },
    );
  }
  @Post('billing/callbacks/sslcommerz/fail')
  async sslFail(@Body() _body: Record<string, unknown>, @Req() req: Request, @Res() res: Response) {
    // Phase 15 audit: unauthenticated fail callback must not flip payment
    // state or act as a tranId existence oracle. A genuine later IPN can
    // still settle; abandoned payments stay PENDING until expiry review.
    return this.respond(req, res, { status: 'FAILED' });
  }
  @Get('billing/callbacks/bkash')
  async bkashCallback(
    @Query() q: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const paymentId = q.paymentID ?? '';
    if (!paymentId || q.status === 'cancel' || q.status === 'failure') {
      return this.respond(req, res, { status: 'FAILED' });
    }
    const verified = await this.gateways.bkashVerify(paymentId);
    const tranId = verified.tranId ?? '';
    const result = tranId
      ? await this.billing.settleVerified(tranId, verified)
      : { status: 'FAILED' };
    return this.respond(req, res, result);
  }
  @Get('billing/callbacks/nagad')
  async nagadCallback(
    @Query() q: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const ref = q.payment_ref_id ?? q.paymentRefId ?? '';
    if (!ref) return this.respond(req, res, { status: 'FAILED' });
    const verified = await this.gateways.nagadVerify(ref);
    const tranId = verified.tranId ?? ''; // gateway response only, never caller-supplied
    const result = tranId
      ? await this.billing.settleVerified(tranId, verified)
      : { status: 'FAILED' };
    return this.respond(req, res, result);
  }
  @Post('billing/callbacks/nagad')
  async nagadCallbackPost(
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    return this.nagadCallback(body, req, res);
  }
}

@ApiTags('platform (super admin)')
@Controller({ path: 'platform', version: '1' })
@UseGuards(JwtAuthGuard, SuperAdminGuard)
@ApiBearerAuth()
export class PlatformController {
  constructor(private readonly platform: PlatformService) {}
  @Get('overview') overview() {
    return this.platform.overview();
  }
  @Get('analytics') analytics(@Query('months') months?: string) {
    return this.platform.analytics(months ? Number(months) : 12);
  }
  @Get('businesses') businesses(@Query() q: any) {
    return this.platform.businesses({
      search: q.search,
      status: q.status,
      page: q.page ? Number(q.page) : 1,
      pageSize: q.pageSize ? Number(q.pageSize) : 20,
    });
  }
  @Get('businesses/:id') business(@Param('id') id: string) {
    return this.platform.businessDetail(id);
  }
  @Post('businesses/:id/suspend') suspend(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.platform.suspend(u, id);
  }
  @Post('businesses/:id/reactivate') reactivate(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.platform.reactivate(u, id);
  }
  @Post('businesses/:id/extend-trial') extend(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: ExtendTrialDto,
  ) {
    return this.platform.extendTrial(u, id, dto.days);
  }
  @Post('businesses/:id/grant-plan') grant(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: GrantPlanDto,
  ) {
    return this.platform.grantPlan(u, id, dto.planCode, dto.cycle, dto.months);
  }
  @Post('businesses/:id/manual-payment') manual(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: ManualPaymentDto,
  ) {
    return this.platform.recordManualPayment(u, id, dto);
  }
  @Get('plans') plans() {
    return this.platform.listPlans();
  }
  @Post('plans') createPlan(@CurrentUser() u: AuthenticatedUser, @Body() dto: PlanDto) {
    return this.platform.createPlan(u, dto);
  }
  @Patch('plans/:id') updatePlan(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdatePlanDto,
  ) {
    return this.platform.updatePlan(u, id, dto);
  }
  @Delete('plans/:id') deletePlan(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string) {
    return this.platform.deactivatePlan(u, id);
  }
  @Get('users') users(@Query() q: any) {
    return this.platform.users({
      search: q.search,
      page: q.page ? Number(q.page) : 1,
      pageSize: q.pageSize ? Number(q.pageSize) : 20,
    });
  }
  @Post('users/:id/disable') disable(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string) {
    return this.platform.setUserDisabled(u, id, true);
  }
  @Post('users/:id/enable') enable(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string) {
    return this.platform.setUserDisabled(u, id, false);
  }
  @Get('audit-logs') audit(@Query() q: any) {
    return this.platform.auditLogs({
      page: q.page ? Number(q.page) : 1,
      pageSize: q.pageSize ? Number(q.pageSize) : 50,
      action: q.action,
      tenantId: q.tenantId,
    });
  }
}

@Module({
  controllers: [BillingController, PlatformController],
  providers: [
    BillingService,
    PlatformService,
    { provide: GATEWAY_HTTP, useClass: FetchGatewayHttp },
    {
      provide: GatewaysService,
      useFactory: (http: FetchGatewayHttp) => new GatewaysService(http),
      inject: [GATEWAY_HTTP],
    },
    { provide: APP_GUARD, useClass: SubscriptionGuard },
  ],
  exports: [BillingService],
})
export class BillingModule {}
