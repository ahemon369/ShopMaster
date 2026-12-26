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
  AccountingRangeQueryDto,
  ActivityLogsQueryDto,
  CloseDayDto,
  DayClosingPreviewQueryDto,
  ListDayClosingsQueryDto,
  CreateBankAccountDto,
  CreateExpenseCategoryDto,
  CreateExpenseDto,
  CreateIncomeDto,
  ListExpensesQueryDto,
  ListIncomeQueryDto,
  UpdateBankAccountDto,
  UpdateExpenseCategoryDto,
  UpdateExpenseDto,
  UpdateIncomeDto,
  VoidEntryDto,
} from './accounting.dto';
import { AccountingService } from './accounting.service';

/**
 * Accounting (Phase 10): expenses/categories, other income, bank accounts,
 * cashbook/bank book, AR/AP aging, P&L, financial summary. Posted entries
 * are voided — never hard-deleted — and every figure derives from real
 * Payment/Expense/Income/Sale rows (formulas in README Phase 10).
 */
@ApiTags('accounting')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'accounting', version: '1' })
export class AccountingController {
  constructor(private readonly accounting: AccountingService) {}

  // ----------------------------------------------------- expense categories
  @Get('expense-categories')
  @RequirePermissions('expense.view')
  @ApiOperation({ summary: 'Expense categories (defaults seeded lazily)' })
  listCategories(@CurrentUser() user: AuthenticatedUser) {
    return this.accounting.listExpenseCategories(user);
  }

  @Post('expense-categories')
  @RequirePermissions('expense.manage')
  @ApiOperation({ summary: 'Create expense category (name unique per business)' })
  createCategory(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateExpenseCategoryDto) {
    return this.accounting.createExpenseCategory(user, dto);
  }

  @Patch('expense-categories/:id')
  @RequirePermissions('expense.manage')
  @ApiOperation({ summary: 'Rename/reorder/archive an expense category' })
  updateCategory(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateExpenseCategoryDto,
  ) {
    return this.accounting.updateExpenseCategory(user, id, dto);
  }

  @Delete('expense-categories/:id')
  @RequirePermissions('expense.manage')
  @ApiOperation({ summary: 'Archive expense category (history kept)' })
  archiveCategory(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.accounting.archiveExpenseCategory(user, id);
  }

  // ---------------------------------------------------------------- expenses
  @Get('expenses')
  @RequirePermissions('expense.view')
  @ApiOperation({ summary: 'Expenses (date/category/branch/method/status filters, posted total)' })
  listExpenses(@CurrentUser() user: AuthenticatedUser, @Query() query: ListExpensesQueryDto) {
    return this.accounting.listExpenses(user, query);
  }

  @Post('expenses')
  @RequirePermissions('expense.manage')
  @ApiOperation({
    summary: 'Record expense; BANK + bankAccountId moves that account balance atomically',
  })
  createExpense(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateExpenseDto) {
    return this.accounting.createExpense(user, dto);
  }

  @Patch('expenses/:id')
  @RequirePermissions('expense.manage')
  @ApiOperation({ summary: 'Edit a POSTED expense (bank effect reversed + reapplied, audited)' })
  updateExpense(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateExpenseDto,
  ) {
    return this.accounting.updateExpense(user, id, dto);
  }

  @Post('expenses/:id/void')
  @RequirePermissions('expense.manage')
  @ApiOperation({ summary: 'Void expense (excluded from reports, kept for audit, bank reversed)' })
  voidExpense(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: VoidEntryDto,
  ) {
    return this.accounting.voidExpense(user, id, dto);
  }

  // ------------------------------------------------------------------ income
  @Get('income')
  @RequirePermissions('income.manage')
  @ApiOperation({ summary: 'Other-income entries (non-sales income)' })
  listIncome(@CurrentUser() user: AuthenticatedUser, @Query() query: ListIncomeQueryDto) {
    return this.accounting.listIncome(user, query);
  }

  @Post('income')
  @RequirePermissions('income.manage')
  @ApiOperation({ summary: 'Record other income; BANK + bankAccountId credits the account' })
  createIncome(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateIncomeDto) {
    return this.accounting.createIncome(user, dto);
  }

  @Patch('income/:id')
  @RequirePermissions('income.manage')
  @ApiOperation({ summary: 'Edit a POSTED income entry (bank effect reversed + reapplied)' })
  updateIncome(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateIncomeDto,
  ) {
    return this.accounting.updateIncome(user, id, dto);
  }

  @Post('income/:id/void')
  @RequirePermissions('income.manage')
  @ApiOperation({ summary: 'Void income entry (excluded from reports, bank reversed)' })
  voidIncome(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: VoidEntryDto,
  ) {
    return this.accounting.voidIncome(user, id, dto);
  }

  // ------------------------------------------------------------ bank accounts
  @Get('bank-accounts')
  @RequirePermissions('expense.manage')
  @ApiOperation({
    summary:
      'Bank accounts (masked numbers; balances only with accounting.view/bank.manage). expense.manage suffices so expense/income forms can pick an account.',
  })
  listBankAccounts(@CurrentUser() user: AuthenticatedUser) {
    return this.accounting.listBankAccounts(user);
  }

  @Post('bank-accounts')
  @RequirePermissions('bank.manage')
  @ApiOperation({ summary: 'Create bank account with opening balance' })
  createBankAccount(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateBankAccountDto) {
    return this.accounting.createBankAccount(user, dto);
  }

  @Patch('bank-accounts/:id')
  @RequirePermissions('bank.manage')
  @ApiOperation({ summary: 'Update bank account (opening-balance edit shifts current balance)' })
  updateBankAccount(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateBankAccountDto,
  ) {
    return this.accounting.updateBankAccount(user, id, dto);
  }

  @Delete('bank-accounts/:id')
  @RequirePermissions('bank.manage')
  @ApiOperation({ summary: 'Archive bank account (ledger history kept)' })
  archiveBankAccount(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.accounting.archiveBankAccount(user, id);
  }

  @Get('bank-accounts/:id/ledger')
  @RequirePermissions('accounting.view')
  @ApiOperation({ summary: 'Bank book: chronological movements with running balance' })
  bankLedger(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Query() query: AccountingRangeQueryDto,
  ) {
    return this.accounting.bankLedger(user, id, query);
  }


  // ---------------------------------------------------------- day closing
  @Get('day-closing/preview')
  @RequirePermissions('accounting.view')
  @ApiOperation({
    summary:
      'Day closing preview (Dhaka date + branch): expected drawer cash from real payments/expenses; opening defaults to previous closing counted cash',
  })
  dayClosingPreview(@CurrentUser() user: AuthenticatedUser, @Query() query: DayClosingPreviewQueryDto) {
    return this.accounting.dayClosingPreview(user, query);
  }

  @Get('day-closing')
  @RequirePermissions('accounting.view')
  @ApiOperation({ summary: 'Day closing history (newest first)' })
  listDayClosings(@CurrentUser() user: AuthenticatedUser, @Query() query: ListDayClosingsQueryDto) {
    return this.accounting.listDayClosings(user, query);
  }

  @Post('day-closing')
  @RequirePermissions('expense.manage')
  @ApiOperation({
    summary:
      'Close the day with counted cash; figures recomputed server-side, one closing per branch per Dhaka date',
  })
  closeDay(@CurrentUser() user: AuthenticatedUser, @Body() dto: CloseDayDto) {
    return this.accounting.closeDay(user, dto);
  }

  @Delete('day-closing/:id')
  @RequirePermissions('accounting.view', 'expense.manage')
  @ApiOperation({ summary: 'Reopen a closed day (owner/accountant) so it can be closed again' })
  reopenDayClosing(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.accounting.reopenDayClosing(user, id);
  }

  // ------------------------------------------------------------------ reports
  @Get('cashbook')
  @RequirePermissions('accounting.view')
  @ApiOperation({
    summary:
      'Cashbook: cash payments + cash expenses + cash income, running balance from settings opening + prior net, daily totals',
  })
  cashbook(@CurrentUser() user: AuthenticatedUser, @Query() query: AccountingRangeQueryDto) {
    return this.accounting.cashbook(user, query);
  }

  @Get('receivables')
  @RequirePermissions('accounting.view')
  @ApiOperation({ summary: 'Accounts receivable: customer baki with aging by oldest due sale' })
  receivables(@CurrentUser() user: AuthenticatedUser) {
    return this.accounting.receivables(user);
  }

  @Get('payables')
  @RequirePermissions('accounting.view')
  @ApiOperation({ summary: 'Accounts payable: supplier due/advance with aging by oldest due PO' })
  payables(@CurrentUser() user: AuthenticatedUser) {
    return this.accounting.payables(user);
  }

  @Get('profit-loss')
  @RequirePermissions('accounting.view')
  @ApiOperation({
    summary:
      'Profit & loss (Dhaka dates): revenue − COGS = gross; − expenses + other income = net; previous-period comparison; reconciles with dashboard',
  })
  profitLoss(@CurrentUser() user: AuthenticatedUser, @Query() query: AccountingRangeQueryDto) {
    return this.accounting.profitLoss(user, query);
  }

  @Get('financial-summary')
  @RequirePermissions('accounting.view')
  @ApiOperation({
    summary: 'Cash + bank + receivables + supplier advance + inventory at cost − payables',
  })
  financialSummary(@CurrentUser() user: AuthenticatedUser) {
    return this.accounting.financialSummary(user);
  }
}

@ApiTags('activity-logs')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'activity-logs', version: '1' })
export class ActivityLogsController {
  constructor(private readonly accounting: AccountingService) {}

  @Get()
  @RequirePermissions('audit.view')
  @ApiOperation({
    summary: 'Tenant activity/audit log (actor membership, action prefix, Dhaka date filters)',
  })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ActivityLogsQueryDto) {
    return this.accounting.activityLogs(user, query);
  }
}

@Module({
  controllers: [AccountingController, ActivityLogsController],
  providers: [AccountingService, BranchAccessService],
  exports: [AccountingService],
})
export class AccountingModule {}
