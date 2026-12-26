import {
  Body,
  Controller,
  Delete,
  Get,
  Module,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { CurrentUser, RequirePermissions } from '../../common/auth/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/auth/guards';
import {
  CreatePurchaseDto,
  CreatePurchaseReturnDto,
  CreateSupplierDto,
  ListPurchasesQueryDto,
  ListSuppliersQueryDto,
  PurchaseReportQueryDto,
  ReceivePurchaseDto,
  SupplierPaymentDto,
  UpdatePurchaseDto,
  UpdateSupplierDto,
  UpdateSupplierPromiseDto,
} from './purchases.dto';
import { PurchasesService } from './purchases.service';
import { SuppliersService } from './suppliers.service';

@ApiTags('suppliers')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'suppliers', version: '1' })
export class SuppliersController {
  constructor(
    private readonly suppliers: SuppliersService,
    private readonly purchases: PurchasesService,
  ) {}

  @Get()
  @RequirePermissions('purchase.view')
  @ApiOperation({ summary: 'Suppliers with payable due / advance balance (search + pagination)' })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListSuppliersQueryDto) {
    return this.suppliers.list(user, query);
  }

  @Get('payment-schedule')
  @RequirePermissions('purchase.view')
  @ApiOperation({ summary: 'Supplier payment schedule: due suppliers by effective due date (promised date or oldest due +30d), filter overdue|7|30' })
  paymentSchedule(@CurrentUser() user: AuthenticatedUser, @Query('filter') filter?: string) {
    return this.suppliers.paymentSchedule(user, filter);
  }

  @Post()
  @RequirePermissions('supplier.manage')
  @ApiOperation({ summary: 'Create supplier profile (phone unique per business)' })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateSupplierDto) {
    return this.suppliers.create(user, dto);
  }

  @Get(':id')
  @RequirePermissions('purchase.view')
  @ApiOperation({
    summary: 'Supplier detail: balance, totals, recent purchases and payments',
  })
  get(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.suppliers.get(user, id);
  }

  @Patch(':id')
  @RequirePermissions('supplier.manage')
  @ApiOperation({ summary: 'Update supplier profile / archive (isActive=false)' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateSupplierDto,
  ) {
    return this.suppliers.update(user, id, dto);
  }

  @Patch(':id/promise')
  @RequirePermissions('supplier.manage')
  @ApiOperation({ summary: 'Set/clear promised payment date + note for supplier schedule' })
  updatePromise(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateSupplierPromiseDto,
  ) {
    return this.suppliers.updatePromise(user, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('supplier.manage')
  @ApiOperation({ summary: 'Archive supplier (soft; history and balance kept)' })
  archive(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.suppliers.archive(user, id);
  }

  @Post(':id/payments')
  @RequirePermissions('purchase.pay')
  @ApiOperation({
    summary:
      'Pay supplier (partial OK): allocates oldest-due-first, remainder is advance credit auto-applied on later receiving',
  })
  pay(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: SupplierPaymentDto,
  ) {
    return this.purchases.paySupplier(user, id, dto);
  }

  @Get(':id/payments')
  @RequirePermissions('purchase.view')
  @ApiOperation({ summary: 'Supplier payment history (OUT payments + IN refunds)' })
  payments(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.purchases.supplierPayments(user, id);
  }
}

@ApiTags('purchases')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'purchases', version: '1' })
export class PurchasesController {
  constructor(private readonly purchases: PurchasesService) {}

  @Post()
  @RequirePermissions('purchase.create')
  @ApiOperation({
    summary:
      'Create purchase order/invoice: server-computed totals, sequential PO number; receiveImmediately=true receives all goods + recognises payable in one transaction',
  })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreatePurchaseDto) {
    return this.purchases.create(user, dto);
  }

  @Get()
  @RequirePermissions('purchase.view')
  @ApiOperation({
    summary:
      'Purchase history (filter status/supplier/branch/warehouse/date/search; branch-scoped)',
  })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListPurchasesQueryDto) {
    return this.purchases.list(user, query);
  }

  @Get('reports/summary')
  @RequirePermissions('purchase.view')
  @ApiOperation({
    summary:
      'Purchase reports: purchased/paid/returns/due totals, top suppliers, top products, payable aging buckets (Dhaka dates)',
  })
  report(@CurrentUser() user: AuthenticatedUser, @Query() query: PurchaseReportQueryDto) {
    return this.purchases.reportSummary(user, query);
  }

  @Get(':id')
  @RequirePermissions('purchase.view')
  @ApiOperation({
    summary: 'Purchase detail: items ordered/received/returned, payments, returns, supplier',
  })
  get(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.purchases.get(user, id);
  }

  @Patch(':id')
  @RequirePermissions('purchase.create')
  @ApiOperation({
    summary: 'Edit a DRAFT purchase (replace items, supplier, destination, discount/tax)',
  })
  updateDraft(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdatePurchaseDto,
  ) {
    return this.purchases.updateDraft(user, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('purchase.create')
  @ApiOperation({ summary: 'Delete a DRAFT purchase (soft)' })
  deleteDraft(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.purchases.deleteDraft(user, id);
  }

  @Post(':id/order')
  @RequirePermissions('purchase.create')
  @ApiOperation({ summary: 'DRAFT -> ORDERED' })
  order(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.purchases.order(user, id);
  }

  @Post(':id/cancel')
  @RequirePermissions('purchase.create')
  @ApiOperation({
    summary: 'Cancel a purchase with nothing received (allocated advance returns to the pool)',
  })
  cancel(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.purchases.cancel(user, id);
  }

  @Post(':id/receive')
  @RequirePermissions('purchase.receive')
  @ApiOperation({
    summary:
      'Receive goods (partial OK): stock-in + PURCHASE ledger, payable recognised proportionally, advance auto-applied. Omit items to receive all outstanding.',
  })
  receive(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: ReceivePurchaseDto,
  ) {
    return this.purchases.receive(user, id, dto);
  }

  @Post(':id/returns')
  @RequirePermissions('purchase.return')
  @ApiOperation({
    summary:
      'Return goods to supplier: stock-out + PURCHASE_RETURN ledger; due reduced first, excess refunded (refundMethod) or kept as advance',
  })
  createReturn(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: CreatePurchaseReturnDto,
  ) {
    return this.purchases.createReturn(user, id, dto);
  }

  @Post(':id/payments')
  @RequirePermissions('purchase.pay')
  @ApiOperation({
    summary: 'Pay against this purchase (partial OK; excess is advance allocated to this PO)',
  })
  pay(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: SupplierPaymentDto,
  ) {
    return this.purchases.payPurchase(user, id, dto);
  }
}

@Module({
  controllers: [SuppliersController, PurchasesController],
  providers: [SuppliersService, PurchasesService, BranchAccessService],
  exports: [PurchasesService],
})
export class PurchasesModule {}
