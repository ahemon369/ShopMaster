import { Body, Controller, Get, Module, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { CurrentUser, RequirePermissions } from '../../common/auth/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/auth/guards';
import { CreateBusinessDto, UpdateBusinessDto } from './businesses.dto';
import { BusinessesService } from './businesses.service';

@ApiTags('businesses')
@Controller({ version: '1' })
export class BusinessesController {
  constructor(private readonly businesses: BusinessesService) {}

  @Get('business-types')
  @ApiOperation({
    summary: 'List the 11 business categories (public, for onboarding)',
  })
  listBusinessTypes() {
    return this.businesses.listBusinessTypes();
  }

  @Get('businesses')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List businesses I am a member of (for business switching)' })
  listMine(@CurrentUser() user: AuthenticatedUser) {
    return this.businesses.listMine(user);
  }

  @Post('businesses')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Create an additional business (I become its Business Owner)',
    description:
      'Provisions tenant + main branch + seeded roles/units + OWNER membership ' +
      'in one transaction. Switch into it with POST /auth/switch-business.',
  })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateBusinessDto,
    @Req() req: Request,
  ) {
    return this.businesses.create(user, dto, req.ip);
  }

  @Get('businesses/current')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Current business profile + settings (tenant from JWT)' })
  current(@CurrentUser() user: AuthenticatedUser) {
    return this.businesses.current(user);
  }

  @Get('businesses/current/features')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Resolved specialized-module feature map (Phase 11)' })
  currentFeatures(@CurrentUser() user: AuthenticatedUser) {
    return this.businesses.currentFeatures(user);
  }

  @Patch('businesses/current')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('tenant.settings.manage')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Update business profile/settings (requires tenant.settings.manage)',
    description:
      'Logo is a URL string for now (upload/R2 deferred); empty string clears it. ' +
      'Settings keys are validated (currency/timezone/invoicePrefix/taxRatePercent/' +
      'receiptFooter/lowStockAlerts/allowNegativeStock).',
  })
  updateCurrent(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateBusinessDto,
    @Req() req: Request,
  ) {
    return this.businesses.updateCurrent(user, dto, req.ip);
  }
}

@Module({
  controllers: [BusinessesController],
  providers: [BusinessesService],
})
export class BusinessesModule {}
