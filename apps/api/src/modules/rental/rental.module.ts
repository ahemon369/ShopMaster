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
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { CurrentUser, RequirePermissions } from '../../common/auth/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/auth/guards';
import { FeatureGuard, RequireFeature } from '../../common/features';
import {
  AddRentChargeDto,
  CollectRentDto,
  WaiveLateFeeDto,
  CreateRentalDepositTransactionDto,
  CreateRentalLeaseDto,
  CreateRentalMaintenanceDto,
  CreateRentalPropertyDto,
  CreateRentalTenantDto,
  CreateRentChequeDto,
  CreateRentalDocumentDto,
  CreateRentalUnitDto,
  EndRentalLeaseDto,
  GenerateRentInvoicesDto,
  ListRentInvoicesQueryDto,
  ListRentChequesQueryDto,
  ListRentalDocumentsQueryDto,
  MarkRentalRemindersDto,
  RentChequeStatusDto,
  RenewRentalLeaseDto,
  RentalProfitReportQueryDto,
  UpdateRentChequeDto,
  UpdateRentalDocumentDto,
  UpdateRentalLeaseDto,
  UpdateRentalPropertyDto,
  UpdateRentalTenantDto,
  UpdateRentalUnitDto,
} from './rental.dto';
import { RentalService } from './rental.service';

/**
 * Home Rent plan module: enabled by HOME_RENT category or HOME_RENT
 * plan (feature homeRent). Shop tenants without it get 403
 * feature_not_enabled; routes are also permission-protected.
 */
@ApiTags('rental')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, FeatureGuard)
@RequireFeature('homeRent')
@Controller({ path: 'rental', version: '1' })
export class RentalController {
  constructor(private readonly rental: RentalService) {}

  @Get('summary')
  @RequirePermissions('rental.view')
  @ApiQuery({ name: 'period', required: false, example: '2026-12' })
  @ApiOperation({ summary: 'Owner dashboard: collected/due/vacant/occupancy' })
  summary(@CurrentUser() user: AuthenticatedUser, @Query('period') period?: string) {
    return this.rental.summary(user, period || undefined);
  }

  @Get('profit-report')
  @RequirePermissions('rental.view')
  @ApiOperation({
    summary:
      'Owner/property profit: billed/collected/due/maintenance/net per property + unit (?from=&to=&propertyId=)',
  })
  profitReport(@CurrentUser() user: AuthenticatedUser, @Query() query: RentalProfitReportQueryDto) {
    return this.rental.profitReport(user, query);
  }

  @Get('profit-report/export.csv')
  @RequirePermissions('rental.view')
  @ApiOperation({ summary: 'Profit report CSV (same filters as profit-report)' })
  async profitReportCsv(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: RentalProfitReportQueryDto,
    @Res() res: Response,
  ) {
    const { filename, csv } = await this.rental.profitReportCsv(user, query);
    res
      .status(200)
      .setHeader('Content-Type', 'text/csv; charset=utf-8')
      .setHeader('Content-Disposition', `attachment; filename="${filename}"`)
      .send(csv);
  }

  // ---------------------------------------------------------- properties
  @Get('properties')
  @RequirePermissions('rental.view')
  listProperties(@CurrentUser() user: AuthenticatedUser) {
    return this.rental.listProperties(user);
  }

  @Post('properties')
  @RequirePermissions('rental.manage')
  createProperty(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateRentalPropertyDto) {
    return this.rental.createProperty(user, dto);
  }

  @Patch('properties/:id')
  @RequirePermissions('rental.manage')
  updateProperty(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateRentalPropertyDto,
  ) {
    return this.rental.updateProperty(user, id, dto);
  }

  @Delete('properties/:id')
  @RequirePermissions('rental.manage')
  deleteProperty(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.rental.deleteProperty(user, id);
  }

  // --------------------------------------------------------------- units
  @Get('units')
  @RequirePermissions('rental.view')
  @ApiQuery({ name: 'propertyId', required: false })
  listUnits(@CurrentUser() user: AuthenticatedUser, @Query('propertyId') propertyId?: string) {
    return this.rental.listUnits(user, propertyId || undefined);
  }

  @Post('units')
  @RequirePermissions('rental.manage')
  createUnit(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateRentalUnitDto) {
    return this.rental.createUnit(user, dto);
  }

  @Patch('units/:id')
  @RequirePermissions('rental.manage')
  updateUnit(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateRentalUnitDto,
  ) {
    return this.rental.updateUnit(user, id, dto);
  }

  @Delete('units/:id')
  @RequirePermissions('rental.manage')
  deleteUnit(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.rental.deleteUnit(user, id);
  }

  // -------------------------------------------------------- rental tenants
  @Get('tenants')
  @RequirePermissions('rental.view')
  listTenants(@CurrentUser() user: AuthenticatedUser) {
    return this.rental.listRentalTenants(user);
  }

  @Post('tenants')
  @RequirePermissions('rental.manage')
  createTenant(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateRentalTenantDto) {
    return this.rental.createRentalTenant(user, dto);
  }

  @Patch('tenants/:id')
  @RequirePermissions('rental.manage')
  updateTenant(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateRentalTenantDto,
  ) {
    return this.rental.updateRentalTenant(user, id, dto);
  }

  @Delete('tenants/:id')
  @RequirePermissions('rental.manage')
  deleteTenant(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.rental.deleteRentalTenant(user, id);
  }

  // -------------------------------------------------------------- leases
  @Get('leases')
  @RequirePermissions('rental.view')
  @ApiQuery({ name: 'status', required: false, enum: ['ACTIVE', 'ENDED', 'CANCELLED'] })
  listLeases(@CurrentUser() user: AuthenticatedUser, @Query('status') status?: string) {
    return this.rental.listLeases(user, status || undefined);
  }

  @Post('leases')
  @RequirePermissions('rental.manage')
  @ApiOperation({
    summary: 'Start a lease (unit becomes occupied; current-month invoice auto-created)',
  })
  createLease(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateRentalLeaseDto) {
    return this.rental.createLease(user, dto);
  }

  @Patch('leases/:id')
  @RequirePermissions('rental.manage')
  @ApiOperation({ summary: 'Fix lease terms (rent/dates/Kahramaa/deposit)' })
  updateLease(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateRentalLeaseDto,
  ) {
    return this.rental.updateLease(user, id, dto);
  }

  @Get('leases/:id/contract')
  @RequirePermissions('rental.view')
  @ApiOperation({
    summary: 'Tenancy contract print data (full Qatar ID/NID — contract print only)',
  })
  leaseContract(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.rental.leaseContract(user, id);
  }

  @Post('leases/:id/renew')
  @RequirePermissions('rental.manage')
  @ApiOperation({ summary: 'Renew lease: end old, start next period same terms' })
  renewLease(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: RenewRentalLeaseDto,
  ) {
    return this.rental.renewLease(user, id, dto);
  }

  @Get('leases/:id/deposit')
  @RequirePermissions('rental.view')
  @ApiOperation({ summary: 'Security deposit balance + settlement ledger for a lease' })
  leaseDeposit(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.rental.leaseDeposit(user, id);
  }

  @Post('leases/:id/deposit-transactions')
  @RequirePermissions('rental.collect')
  @ApiOperation({
    summary: 'Settle security deposit: refund / adjust against invoice / deduction',
  })
  createDepositTransaction(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: CreateRentalDepositTransactionDto,
  ) {
    return this.rental.createDepositTransaction(user, id, dto);
  }

  @Get('leases/:id/portal-link')
  @RequirePermissions('rental.view')
  @ApiOperation({ summary: 'Tenant portal link status (raw token never stored/shown)' })
  portalLinkStatus(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.rental.portalLinkStatus(user, id);
  }

  @Post('leases/:id/portal-link')
  @RequirePermissions('rental.manage')
  @ApiOperation({
    summary: 'Generate/regenerate tenant portal link (token shown once; old link dies)',
  })
  generatePortalLink(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.rental.generatePortalLink(user, id);
  }

  @Delete('leases/:id/portal-link')
  @RequirePermissions('rental.manage')
  @ApiOperation({ summary: 'Revoke tenant portal link' })
  revokePortalLink(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.rental.revokePortalLink(user, id);
  }

  @Post('leases/:id/end')
  @RequirePermissions('rental.manage')
  @ApiOperation({ summary: 'End a lease (unit becomes vacant)' })
  endLease(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: EndRentalLeaseDto,
  ) {
    return this.rental.endLease(user, id, dto);
  }

  // ------------------------------------------------------------ invoices
  @Post('invoices/generate')
  @RequirePermissions('rental.manage')
  @ApiOperation({ summary: 'Generate a month of rent invoices (idempotent per lease)' })
  generateInvoices(@CurrentUser() user: AuthenticatedUser, @Body() dto: GenerateRentInvoicesDto) {
    return this.rental.generateInvoices(user, dto);
  }

  @Get('invoices')
  @RequirePermissions('rental.view')
  listInvoices(@CurrentUser() user: AuthenticatedUser, @Query() query: ListRentInvoicesQueryDto) {
    return this.rental.listInvoices(user, query);
  }

  @Get('invoices/:id')
  @RequirePermissions('rental.view')
  @ApiOperation({ summary: 'Rent invoice / receipt data with charges + payments' })
  getInvoice(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.rental.getInvoice(user, id);
  }

  @Post('invoices/:id/charges')
  @RequirePermissions('rental.manage')
  @ApiOperation({ summary: 'Add utility/other charge (gas/water/electricity/Kahramaa)' })
  addCharge(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: AddRentChargeDto,
  ) {
    return this.rental.addCharge(user, id, dto);
  }

  @Post('invoices/:id/late-fee/waive')
  @RequirePermissions('rental.manage')
  @ApiOperation({ summary: 'Waive the one-time late fee (never re-added)' })
  waiveLateFee(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: WaiveLateFeeDto,
  ) {
    return this.rental.waiveLateFee(user, id, dto);
  }

  @Post('invoices/:id/payments')
  @RequirePermissions('rental.collect')
  @ApiOperation({ summary: 'Collect rent (partial allowed, capped at due)' })
  collect(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: CollectRentDto,
  ) {
    return this.rental.collect(user, id, dto);
  }

  @Post('invoices/:id/void')
  @RequirePermissions('rental.manage')
  voidInvoice(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.rental.voidInvoice(user, id);
  }

  // ------------------------------------------------------------ documents
  @Get('documents')
  @RequirePermissions('rental.view')
  @ApiOperation({ summary: 'Tenant documents (Qatar ID/contract/cheque copies)' })
  listDocuments(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListRentalDocumentsQueryDto,
  ) {
    return this.rental.listDocuments(user, query);
  }

  @Post('documents')
  @RequirePermissions('rental.manage')
  @ApiOperation({ summary: 'Save document record after rental-doc presigned upload' })
  createDocument(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateRentalDocumentDto) {
    return this.rental.createDocument(user, dto);
  }

  @Patch('documents/:id')
  @RequirePermissions('rental.manage')
  updateDocument(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateRentalDocumentDto,
  ) {
    return this.rental.updateDocument(user, id, dto);
  }

  @Delete('documents/:id')
  @RequirePermissions('rental.manage')
  deleteDocument(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.rental.deleteDocument(user, id);
  }

  // -------------------------------------------------------------- cheques
  @Get('cheques')
  @RequirePermissions('rental.view')
  @ApiOperation({ summary: 'Post-dated cheques + pending/due-soon/bounced summary' })
  listCheques(@CurrentUser() user: AuthenticatedUser, @Query() query: ListRentChequesQueryDto) {
    return this.rental.listCheques(user, query);
  }

  @Post('cheques')
  @RequirePermissions('rental.manage')
  createCheque(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateRentChequeDto) {
    return this.rental.createCheque(user, dto);
  }

  @Patch('cheques/:id')
  @RequirePermissions('rental.manage')
  updateCheque(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateRentChequeDto,
  ) {
    return this.rental.updateCheque(user, id, dto);
  }

  @Post('cheques/:id/status')
  @RequirePermissions('rental.collect')
  @ApiOperation({
    summary: 'Cheque lifecycle; clearing optionally collects linked invoice',
  })
  setChequeStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: RentChequeStatusDto,
  ) {
    return this.rental.setChequeStatus(user, id, dto);
  }

  @Delete('cheques/:id')
  @RequirePermissions('rental.manage')
  deleteCheque(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.rental.deleteCheque(user, id);
  }

  // ------------------------------------------- bulk WhatsApp reminders
  @Get('reminders')
  @RequirePermissions('rental.view')
  @ApiQuery({ name: 'filter', required: false, enum: ['overdue', '7', '30'] })
  @ApiOperation({
    summary: 'Due leases grouped with ready WhatsApp reminder message (owner sends via wa.me)',
  })
  listReminders(@CurrentUser() user: AuthenticatedUser, @Query('filter') filter?: string) {
    return this.rental.listReminders(user, filter || undefined);
  }

  @Post('reminders/mark')
  @RequirePermissions('rental.manage')
  @ApiOperation({ summary: 'Mark leases reminded (logs date + due snapshot; no auto-send)' })
  markReminders(@CurrentUser() user: AuthenticatedUser, @Body() dto: MarkRentalRemindersDto) {
    return this.rental.markReminders(user, dto);
  }

  // ---------------------------------------------------------- maintenance
  @Get('maintenance')
  @RequirePermissions('rental.view')
  @ApiQuery({ name: 'propertyId', required: false })
  listMaintenance(
    @CurrentUser() user: AuthenticatedUser,
    @Query('propertyId') propertyId?: string,
  ) {
    return this.rental.listMaintenance(user, propertyId || undefined);
  }

  @Post('maintenance')
  @RequirePermissions('rental.manage')
  @ApiOperation({ summary: 'Record maintenance cost (linked Expense row)' })
  createMaintenance(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateRentalMaintenanceDto,
  ) {
    return this.rental.createMaintenance(user, dto);
  }
}

/** Unauthenticated tenant portal (/tenant-portal/[token]). Rate-limited
 * via the global throttle guard's expensive bucket (public/ paths).
 * Allow-list payload only — never Qatar ID/NID. */
@ApiTags('public-rental-portal')
@Controller({ path: 'public/rental-portal', version: '1' })
export class PublicRentalPortalController {
  constructor(private readonly rental: RentalService) {}

  @Get(':token')
  @ApiOperation({ summary: 'Tenant portal: due/invoices/receipts/lease summary' })
  get(@Param('token') token: string) {
    return this.rental.publicPortal(token);
  }
}

@Module({
  controllers: [RentalController, PublicRentalPortalController],
  providers: [RentalService, BranchAccessService],
})
export class RentalModule {}
