import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Module,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { CurrentUser, RequirePermissions } from '../../common/auth/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/auth/guards';
import { CreateCouponDto, UpdateCouponDto, ValidateCouponDto } from './coupons.dto';
import {
  CreateChallanDto,
  ListChallansQueryDto,
  UpdateChallanDto,
  UpdateChallanStatusDto,
} from './challans.dto';
import { ChallansService } from './challans.service';
import { CouponsService } from './coupons.service';
import { CustomersService } from './customers.service';
import {
  CreateInstallmentPlanDto,
  EligibleSalesQueryDto,
  ListInstallmentsQueryDto,
  PayInstallmentDto,
} from './installments.dto';
import { InstallmentsService } from './installments.service';
import { OfflinePosService } from './offline-pos.service';
import {
  CreateOfferDto,
  MarkOfferSentDto,
  OfferAudienceQueryDto,
  UpdateOfferDto,
} from './offers.dto';
import { OffersService } from './offers.service';
import {
  ConvertQuotationDto,
  CreateQuotationDto,
  ListQuotationsQueryDto,
  UpdateQuotationDto,
  UpdateQuotationStatusDto,
} from './quotations.dto';
import { QuotationsService } from './quotations.service';
import {
  CollectDueDto,
  CreateCustomerDto,
  CreateCustomerGroupDto,
  CreateReturnDto,
  CreateSaleDto,
  ListCustomersQueryDto,
  ListExchangesQueryDto,
  ListSalesQueryDto,
  PosProductsQueryDto,
  PosSnapshotQueryDto,
  SyncSalesDto,
  UpdateCustomerDto,
  UpdateCustomerGroupDto,
} from './sales.dto';
import { SalesService } from './sales.service';

@ApiTags('pos')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'pos', version: '1' })
export class PosController {
  constructor(
    private readonly sales: SalesService,
    private readonly offline: OfflinePosService,
  ) {}

  @Get('snapshot')
  @RequirePermissions('sale.create')
  @ApiOperation({
    summary:
      'Phase 14 offline POS snapshot for one branch: active products (branch + variant stock, resolved wholesale) + customers (baki/credit/group discount) + settings. Caps 10000 products / 5000 customers. Pass ?since=<snapshotVersion> from the cached snapshot: exact match returns { unchanged: true } without products/customers.',
  })
  snapshot(@CurrentUser() user: AuthenticatedUser, @Query() query: PosSnapshotQueryDto) {
    return this.offline.snapshot(user, query);
  }

  @Get('products')
  @RequirePermissions('sale.create')
  @ApiOperation({
    summary:
      'Fast POS product lookup (exact barcode/SKU first) with branch stock. Barcode scanners act as keyboards: scan + Enter hits the exact barcode.',
  })
  products(@CurrentUser() user: AuthenticatedUser, @Query() query: PosProductsQueryDto) {
    return this.sales.posProducts(user, query);
  }
}

@ApiTags('sales')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'sales', version: '1' })
export class SalesController {
  constructor(
    private readonly sales: SalesService,
    private readonly offline: OfflinePosService,
  ) {}

  @Post('sync')
  @HttpCode(200) // batch outcome is per-item in the body, not a creation status
  @RequirePermissions('sale.create')
  @ApiOperation({
    summary:
      'Phase 14 offline sync: replay up to 50 offline-captured sales sequentially, each in its own transaction through the online create path (soldAt = clientCreatedAt). Always 200 { results } for a well-formed batch; per-item SYNCED/DUPLICATE/CONFLICT (insufficient stock, structured conflictDetails)/REJECTED. forceOversell needs manager/owner role + sale.discount + forceReason. Expired subscription blocks the whole batch with 402, same as POST /sales.',
  })
  sync(@CurrentUser() user: AuthenticatedUser, @Body() dto: SyncSalesDto) {
    return this.offline.sync(user, dto);
  }

  @Post()
  @RequirePermissions('sale.create')
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'UUID per checkout attempt; duplicate submit returns the original sale (200)',
  })
  @ApiOperation({
    summary:
      'Create a sale in ONE transaction: server-priced lines, discounts, VAT, split/partial payments, exchange/trade-in items as payment-in-kind (capped at total, optional used-stock in), atomic branch stock deduction + ledger, invoice numbering. 201 new, 200 idempotent replay.',
  })
  async create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateSaleDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { sale, replayed } = await this.sales.create(user, dto, idempotencyKey);
    res.status(replayed ? 200 : 201);
    return { ...sale, idempotentReplay: replayed };
  }

  @Get()
  @RequirePermissions('sale.view')
  @ApiOperation({
    summary: 'Sales history (branch-scoped; filter by date/status/branch/customer/invoice)',
  })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListSalesQueryDto) {
    return this.sales.list(user, query);
  }

  @Get('exchanges')
  @RequirePermissions('sale.view')
  @ApiOperation({
    summary:
      'Exchange / trade-in register: traded-in items with resale status (IN_STOCK/RESOLD/RECORD_ONLY/REVERSED), branch-scoped, search + summary totals',
  })
  listExchanges(@CurrentUser() user: AuthenticatedUser, @Query() query: ListExchangesQueryDto) {
    return this.sales.listExchanges(user, query);
  }

  @Get(':id')
  @RequirePermissions('sale.view')
  @ApiOperation({
    summary:
      'Sale detail incl. items/payments/invoice/returns/exchanges + business block for receipt printing',
  })
  get(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.sales.get(user, id);
  }

  @Post(':id/returns')
  @RequirePermissions('sale.refund')
  @ApiOperation({
    summary:
      'Return items: restock + proportional refund; due reduced first, remainder paid out (manager/owner by default)',
  })
  createReturn(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: CreateReturnDto,
  ) {
    return this.sales.createReturn(user, id, dto);
  }

  @Post(':id/void')
  @RequirePermissions('sale.void')
  @ApiOperation({
    summary: 'Void a completed sale: restock, reverse payments, void invoice (owner/manager)',
  })
  voidSale(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.sales.voidSale(user, id);
  }
}

@ApiTags('customers')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'customers', version: '1' })
export class CustomersController {
  constructor(private readonly customers: CustomersService) {}

  @Get()
  @RequirePermissions('customer.view')
  @ApiOperation({ summary: 'Customers (name/phone search, highest baki balance first)' })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListCustomersQueryDto) {
    return this.customers.list(user, query);
  }

  @Get('due-reminders')
  @RequirePermissions('customer.view')
  @ApiOperation({
    summary: 'Baki due reminders: customers with due, oldest-due first (?filter=7|30)',
  })
  dueReminders(@CurrentUser() user: AuthenticatedUser, @Query('filter') filter?: string) {
    return this.customers.dueReminders(user, filter);
  }

  @Post(':id/due-reminders')
  @RequirePermissions('customer.manage')
  @ApiOperation({ summary: 'Mark baki reminder sent (WhatsApp etc), logs amount snapshot' })
  markReminded(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: { channel?: string },
  ) {
    return this.customers.markReminded(user, id, body?.channel);
  }

  @Post()
  @RequirePermissions('customer.manage')
  @ApiOperation({ summary: 'Create customer (phone unique per business)' })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateCustomerDto) {
    return this.customers.create(user, dto);
  }

  @Get(':id')
  @RequirePermissions('customer.view')
  @ApiOperation({
    summary: 'Customer profile: group, totals (purchased/paid/due/orders), recent sales/payments',
  })
  get(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.customers.get(user, id);
  }

  @Patch(':id')
  @RequirePermissions('customer.manage')
  @ApiOperation({ summary: 'Update customer profile / group / credit limit / active flag' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateCustomerDto,
  ) {
    return this.customers.update(user, id, dto);
  }

  @Get(':id/ledger')
  @RequirePermissions('customer.view')
  @ApiOperation({
    summary:
      'Customer ledger: opening + sales − returns − payments + refunds, running baki balance',
  })
  ledger(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.customers.ledger(user, id);
  }

  @Post(':id/payments')
  @RequirePermissions('customer.credit.collect')
  @ApiOperation({
    summary: 'Collect baki due (allocates oldest-due-first; over-collection rejected)',
  })
  collectDue(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: CollectDueDto,
  ) {
    return this.customers.collectDue(user, id, dto);
  }
}

@ApiTags('customer-groups')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'customer-groups', version: '1' })
export class CustomerGroupsController {
  constructor(private readonly customers: CustomersService) {}

  @Get()
  @RequirePermissions('customer.view')
  @ApiOperation({ summary: 'Customer groups with member counts and POS discount percent' })
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.customers.listGroups(user);
  }

  @Post()
  @RequirePermissions('customer.group.manage')
  @ApiOperation({ summary: 'Create customer group (name unique per business)' })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateCustomerGroupDto) {
    return this.customers.createGroup(user, dto);
  }

  @Patch(':id')
  @RequirePermissions('customer.group.manage')
  @ApiOperation({ summary: 'Update customer group / discount / archive' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateCustomerGroupDto,
  ) {
    return this.customers.updateGroup(user, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('customer.group.manage')
  @ApiOperation({ summary: 'Archive customer group (members keep history, discount stops)' })
  archive(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.customers.archiveGroup(user, id);
  }
}

@ApiTags('coupons')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'coupons', version: '1' })
export class CouponsController {
  constructor(private readonly coupons: CouponsService) {}

  @Get()
  @RequirePermissions('sale.view')
  @ApiOperation({ summary: 'Coupon/discount codes for this business' })
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.coupons.list(user);
  }

  @Post('validate')
  @HttpCode(200)
  @RequirePermissions('sale.create')
  @ApiOperation({
    summary:
      'Preview a coupon discount for a subtotal (422 with reason when expired/inactive/limit/min-subtotal). Sale creation re-evaluates server-side.',
  })
  validate(@CurrentUser() user: AuthenticatedUser, @Body() dto: ValidateCouponDto) {
    return this.coupons.validate(user, dto);
  }

  @Post()
  @RequirePermissions('tenant.settings.manage')
  @ApiOperation({ summary: 'Create coupon (code unique per business, uppercase-normalized)' })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateCouponDto) {
    return this.coupons.create(user, dto);
  }

  @Patch(':id')
  @RequirePermissions('tenant.settings.manage')
  @ApiOperation({ summary: 'Update coupon terms / activate / deactivate' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateCouponDto,
  ) {
    return this.coupons.update(user, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('tenant.settings.manage')
  @ApiOperation({ summary: 'Delete coupon (past sales keep code/discount snapshot)' })
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.coupons.remove(user, id);
  }
}

@ApiTags('quotations')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'quotations', version: '1' })
export class QuotationsController {
  constructor(private readonly quotations: QuotationsService) {}

  @Get()
  @RequirePermissions('sale.view')
  @ApiOperation({ summary: 'Quotations (status filter is expiry-aware, search, paging)' })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListQuotationsQueryDto) {
    return this.quotations.list(user, query);
  }

  @Post()
  @RequirePermissions('sale.create')
  @ApiOperation({
    summary:
      'Create quotation QT-000001: server-computed totals (poisha), product or custom lines, no stock/money movement',
  })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateQuotationDto) {
    return this.quotations.create(user, dto);
  }

  @Get(':id')
  @RequirePermissions('sale.view')
  @ApiOperation({ summary: 'Quotation detail + business block for printing' })
  get(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.quotations.get(user, id);
  }

  @Patch(':id')
  @RequirePermissions('sale.create')
  @ApiOperation({ summary: 'Edit quotation (not after conversion); totals recomputed' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateQuotationDto,
  ) {
    return this.quotations.update(user, id, dto);
  }

  @Patch(':id/status')
  @RequirePermissions('sale.create')
  @ApiOperation({ summary: 'Set quotation status DRAFT/SENT/ACCEPTED/REJECTED/EXPIRED' })
  setStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateQuotationStatusDto,
  ) {
    return this.quotations.setStatus(user, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('sale.create')
  @ApiOperation({ summary: 'Delete quotation (soft; converted quotes are kept)' })
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.quotations.remove(user, id);
  }

  @Post(':id/convert')
  @RequirePermissions('sale.create')
  @ApiOperation({
    summary:
      'Convert to a real sale via POS create path at quoted prices (stock deduction, payments or full due). Double conversion is rejected.',
  })
  convert(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: ConvertQuotationDto,
  ) {
    return this.quotations.convert(user, id, dto);
  }
}

@ApiTags('offers')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'offers', version: '1' })
export class OffersController {
  constructor(private readonly offers: OffersService) {}

  @Get()
  @RequirePermissions('sale.view')
  @ApiOperation({ summary: 'Offer campaigns (computed DRAFT/ACTIVE/ENDED status)' })
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.offers.list(user);
  }

  @Get('active')
  @RequirePermissions('sale.view')
  @ApiOperation({ summary: 'Active offers for dashboard/POS banner' })
  active(@CurrentUser() user: AuthenticatedUser) {
    return this.offers.active(user);
  }

  @Post()
  @RequirePermissions('tenant.settings.manage')
  @ApiOperation({ summary: 'Create season/Eid offer campaign' })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateOfferDto) {
    return this.offers.create(user, dto);
  }

  @Patch(':id')
  @RequirePermissions('tenant.settings.manage')
  @ApiOperation({ summary: 'Update offer / publish / unpublish' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateOfferDto,
  ) {
    return this.offers.update(user, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('tenant.settings.manage')
  @ApiOperation({ summary: 'Delete offer (soft)' })
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.offers.remove(user, id);
  }

  @Get(':id/audience')
  @RequirePermissions('sale.view')
  @ApiOperation({
    summary:
      'Broadcast audience (filter all/loyalty/due/wholesale) with personalized message + sent flags',
  })
  audience(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Query() query: OfferAudienceQueryDto,
  ) {
    return this.offers.audience(user, query, id);
  }

  @Post(':id/sends')
  @RequirePermissions('customer.manage')
  @ApiOperation({ summary: 'Mark WhatsApp offer sent to a customer (idempotent log)' })
  markSent(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: MarkOfferSentDto,
  ) {
    return this.offers.markSent(user, id, dto);
  }
}

@ApiTags('installments')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'installments', version: '1' })
export class InstallmentsController {
  constructor(private readonly installments: InstallmentsService) {}

  @Get('eligible-sales')
  @RequirePermissions('customer.view')
  @ApiOperation({ summary: 'Customer sales with due and no active kisti plan' })
  eligibleSales(@CurrentUser() user: AuthenticatedUser, @Query() query: EligibleSalesQueryDto) {
    return this.installments.eligibleSales(user, query);
  }

  @Get()
  @RequirePermissions('customer.view')
  @ApiOperation({
    summary: 'Installment (kisti) plans, overdue first (?status=OVERDUE for overdue only)',
  })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListInstallmentsQueryDto) {
    return this.installments.list(user, query);
  }

  @Post()
  @RequirePermissions('customer.manage')
  @ApiOperation({
    summary:
      'Start kisti plan on a sale due: financed = current due, down payment = already paid, equal monthly schedule (remainder on last)',
  })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateInstallmentPlanDto) {
    return this.installments.create(user, dto);
  }

  @Get(':id')
  @RequirePermissions('customer.view')
  @ApiOperation({ summary: 'Installment plan detail + schedule (OVERDUE computed)' })
  get(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.installments.get(user, id);
  }

  @Post(':id/payments')
  @RequirePermissions('customer.credit.collect')
  @ApiOperation({
    summary:
      'Record kisti payment: one Payment row targeted at the plan sale (due/balance/loyalty updated), schedule allocated oldest-first',
  })
  pay(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: PayInstallmentDto,
  ) {
    return this.installments.pay(user, id, dto);
  }

  @Post(':id/cancel')
  @RequirePermissions('customer.manage')
  @ApiOperation({ summary: 'Cancel active kisti plan (sale due remains as normal baki)' })
  cancel(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.installments.cancel(user, id);
  }
}

@ApiTags('challans')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'challans', version: '1' })
export class ChallansController {
  constructor(private readonly challans: ChallansService) {}

  @Get()
  @RequirePermissions('sale.view')
  @ApiOperation({ summary: 'Delivery challans (status/branch filter, search, paging)' })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListChallansQueryDto) {
    return this.challans.list(user, query);
  }

  @Post()
  @RequirePermissions('sale.create')
  @ApiOperation({
    summary:
      'Create delivery challan CH-000001: manual items or prefill from linked sale (saleId). Document only — no money/stock movement.',
  })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateChallanDto) {
    return this.challans.create(user, dto);
  }

  @Get(':id')
  @RequirePermissions('sale.view')
  @ApiOperation({ summary: 'Challan detail + business block for printing' })
  get(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.challans.get(user, id);
  }

  @Patch(':id')
  @RequirePermissions('sale.create')
  @ApiOperation({ summary: 'Edit draft challan (dispatched challans are locked)' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateChallanDto,
  ) {
    return this.challans.update(user, id, dto);
  }

  @Patch(':id/status')
  @RequirePermissions('sale.create')
  @ApiOperation({
    summary: 'Move challan DRAFT→DISPATCHED→DELIVERED/RETURNED (or CANCELLED); stamps times',
  })
  setStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateChallanStatusDto,
  ) {
    return this.challans.setStatus(user, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('sale.create')
  @ApiOperation({ summary: 'Delete draft/cancelled challan (soft)' })
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.challans.remove(user, id);
  }
}

@Module({
  controllers: [
    PosController,
    SalesController,
    CustomersController,
    CustomerGroupsController,
    CouponsController,
    QuotationsController,
    OffersController,
    InstallmentsController,
    ChallansController,
  ],
  providers: [
    SalesService,
    CustomersService,
    OfflinePosService,
    BranchAccessService,
    CouponsService,
    QuotationsService,
    OffersService,
    InstallmentsService,
    ChallansService,
  ],
  exports: [SalesService, QuotationsService],
})
export class SalesModule {}
