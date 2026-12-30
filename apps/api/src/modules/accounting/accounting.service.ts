import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { DEFAULT_EXPENSE_CATEGORIES } from '@shopmaster/shared';
import { Prisma } from '@shopmaster/db';
import { applyBankDelta, assertMethodBankAccount, maskAccountNumber } from '../../common/bank';
import { mergedBusinessSettings } from '../../common/business-settings';
import {
  AGING_BUCKETS,
  agingBucketIndex,
  assertValidDhakaDate,
  dhakaAgeDays,
  dhakaDateOnly,
  dhakaDateString,
  dhakaDayStartUtc,
  dhakaToday,
  previousDhakaRange,
  resolveDhakaRange,
  type DhakaRange,
} from '../../common/dhaka-date';
import { dec, poishaOf } from '../../common/money';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import type {
  AccountingRangeQueryDto,
  ActivityLogsQueryDto,
  CloseDayDto,
  DayClosingPreviewQueryDto,
  ListDayClosingsQueryDto,
  CreateBankAccountDto,
  CreateExpenseCategoryDto,
  CreateExpenseDto,
  CreateIncomeDto,
  LegacyExpenseCategoryInput,
  ListExpensesQueryDto,
  ListIncomeQueryDto,
  UpdateBankAccountDto,
  UpdateExpenseCategoryDto,
  UpdateExpenseDto,
  UpdateIncomeDto,
  VoidEntryDto,
} from './accounting.dto';

/**
 * Accounting (Phase 10): expenses, other income, bank accounts, cashbook,
 * bank book, receivables/payables, P&L and financial summary.
 *
 * Auditable rules:
 * - Posted entries are VOIDED (status + reason + audit), never deleted;
 *   VOID rows are excluded from every report and balance.
 * - Every BANK-method movement referencing a bank account adjusts that
 *   account's cached balance in the same transaction (common/bank.ts).
 * - Cashbook sources (deduplicated): CASH Payments + POSTED cash Expenses
 *   that have no Payment row (salary expenses have one — counted there) +
 *   POSTED cash IncomeEntries. Opening = settings.cashOpeningBalance +
 *   net cash movement before the range.
 * - P&L reconciles with the Phase 6 dashboard for the same range/branch:
 *   revenue = SUM(Sale.totalAmount), COGS = SUM(qty × costPrice) over
 *   COMPLETED/PARTIALLY_RETURNED sales, expenses = POSTED Expense sum.
 *   P&L net = dashboard netProfit + other income. Returns value is shown
 *   for information and NOT subtracted again (dashboard consistency:
 *   fully RETURNED sales are already excluded; partial returns keep the
 *   original sale total in revenue).
 * - Purchases are not expenses (COGS is recognised at sale time), so
 *   supplier payments move cash/bank but never double-count in P&L.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = any;

const LEGACY_BY_NAME: Record<string, LegacyExpenseCategoryInput> = {
  rent: 'RENT',
  salary: 'SALARY',
  utility: 'UTILITIES',
  utilities: 'UTILITIES',
  transport: 'TRANSPORT',
  marketing: 'MARKETING',
  maintenance: 'MAINTENANCE',
  supplies: 'SUPPLIES',
  tax: 'TAX',
  other: 'OTHER',
};
const NAME_BY_LEGACY: Record<LegacyExpenseCategoryInput, string> = {
  RENT: 'Rent',
  SALARY: 'Salary',
  UTILITIES: 'Utility',
  TRANSPORT: 'Transport',
  MARKETING: 'Marketing',
  SUPPLIES: 'Supplies',
  MAINTENANCE: 'Maintenance',
  TAX: 'Tax',
  OTHER: 'Other',
};

const utcWall = (d: Date): string => d.toISOString().slice(0, 19).replace('T', ' ');

function serializeExpense(e: Row) {
  return {
    ...e,
    amount: dec(poishaOf(e.amount)),
    expenseDate: dhakaDateString(e.expenseDate),
    categoryName:
      e.categoryRef?.name ?? NAME_BY_LEGACY[e.category as LegacyExpenseCategoryInput] ?? e.category,
    categoryRef: undefined,
    bankAccount: e.bankAccount
      ? { id: e.bankAccount.id, name: e.bankAccount.name, bankName: e.bankAccount.bankName }
      : null,
    branch: e.branch ? { id: e.branch.id, name: e.branch.name, code: e.branch.code } : null,
  };
}

function serializeIncome(e: Row) {
  return {
    ...e,
    amount: dec(poishaOf(e.amount)),
    incomeDate: dhakaDateString(e.incomeDate),
    bankAccount: e.bankAccount
      ? { id: e.bankAccount.id, name: e.bankAccount.name, bankName: e.bankAccount.bankName }
      : null,
    branch: e.branch ? { id: e.branch.id, name: e.branch.name, code: e.branch.code } : null,
  };
}

function serializeBankAccount(a: Row, withBalance: boolean) {
  return {
    id: a.id,
    name: a.name,
    bankName: a.bankName,
    accountNumberMasked: maskAccountNumber(a.accountNumber),
    branchName: a.branchName,
    isActive: a.isActive,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    ...(withBalance
      ? {
          openingBalance: dec(poishaOf(a.openingBalance)),
          currentBalance: dec(poishaOf(a.currentBalance)),
        }
      : {}),
  };
}

type Scope = { kind: 'all' } | { kind: 'list'; ids: string[] } | { kind: 'one'; id: string };

interface CashEntry {
  id: string;
  source: 'PAYMENT' | 'EXPENSE' | 'INCOME';
  direction: 'IN' | 'OUT';
  amountPoisha: number;
  at: Date;
  /** Real creation time — date-only entries (expense/income) sort by this
   * within their Dhaka day, so running balance follows actual order. */
  createdAt: Date;
  label: string;
  reference: string | null;
  branchId: string | null;
}

@Injectable()
export class AccountingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccess: BranchAccessService,
  ) {}

  private tenant(user: AuthenticatedUser) {
    return this.prisma.tenant(user.tenantId);
  }

  private async scope(user: AuthenticatedUser, branchId?: string): Promise<Scope> {
    if (branchId) {
      await this.branchAccess.assertBranchAccess(user, branchId);
      const branch = await this.tenant(user).branch.findFirst({
        where: { id: branchId, deletedAt: null },
        select: { id: true },
      });
      if (!branch) throw new NotFoundException('Branch not found');
      return { kind: 'one', id: branchId };
    }
    const allowed = await this.branchAccess.allowedBranchIds(user);
    return allowed === null ? { kind: 'all' } : { kind: 'list', ids: allowed };
  }

  /** Branch filter for branchId-bearing rows (expense/income): branch-less
   * overhead counts in all/list views, excluded for a single branch. */
  private branchWhere(scope: Scope): Row {
    if (scope.kind === 'one') return { branchId: scope.id };
    if (scope.kind === 'list') return { OR: [{ branchId: { in: scope.ids } }, { branchId: null }] };
    return {};
  }

  /** Branch filter for Payments (attributed through their sale). */
  private paymentBranchWhere(scope: Scope): Row {
    if (scope.kind === 'one') return { sale: { branchId: scope.id } };
    if (scope.kind === 'list') {
      return { OR: [{ sale: { branchId: { in: scope.ids } } }, { saleId: null }] };
    }
    return {};
  }

  private async assertBranch(user: AuthenticatedUser, branchId?: string | null) {
    if (!branchId) return null;
    await this.branchAccess.assertBranchAccess(user, branchId);
    const branch = await this.tenant(user).branch.findFirst({
      where: { id: branchId, deletedAt: null, isActive: true },
      select: { id: true },
    });
    if (!branch) throw new NotFoundException('Branch not found');
    return branch.id;
  }

  private entryDate(input?: string): Date {
    const date = input ?? dhakaToday();
    assertValidDhakaDate(date, 'date');
    // Store at Dhaka noon so the Dhaka calendar date is unambiguous in
    // every timezone rendering; range queries use Dhaka day bounds.
    return new Date(dhakaDayStartUtc(date).getTime() + 12 * 60 * 60 * 1000);
  }

  // ---------------------------------------------------------- categories
  async ensureExpenseCategories(tenantId: string) {
    await this.prisma.db.expenseCategory.createMany({
      data: DEFAULT_EXPENSE_CATEGORIES.map((name, i) => ({
        tenantId,
        name,
        isSystem: true,
        sortOrder: i,
      })),
      skipDuplicates: true,
    });
  }

  async listExpenseCategories(user: AuthenticatedUser) {
    await this.ensureExpenseCategories(user.tenantId);
    const items = await this.tenant(user).expenseCategory.findMany({
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    return { items };
  }

  async createExpenseCategory(user: AuthenticatedUser, dto: CreateExpenseCategoryDto) {
    await this.ensureExpenseCategories(user.tenantId);
    const name = dto.name.trim();
    const clash = await this.tenant(user).expenseCategory.findFirst({
      where: { name: { equals: name, mode: 'insensitive' } },
      select: { id: true },
    });
    if (clash) throw new ConflictException(`Expense category "${name}" already exists`);
    const created = await this.tenant(user).expenseCategory.create({
      data: { tenantId: user.tenantId, name, sortOrder: dto.sortOrder ?? 100 },
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'expense.category.create',
      entityType: 'ExpenseCategory',
      entityId: created.id,
      metadata: { name },
    });
    return created;
  }

  async updateExpenseCategory(user: AuthenticatedUser, id: string, dto: UpdateExpenseCategoryDto) {
    const db = this.tenant(user);
    const existing = await db.expenseCategory.findFirst({ where: { id } });
    if (!existing) throw new NotFoundException('Expense category not found');
    if (dto.name && dto.name.trim().toLowerCase() !== existing.name.toLowerCase()) {
      const clash = await db.expenseCategory.findFirst({
        where: { name: { equals: dto.name.trim(), mode: 'insensitive' }, id: { not: id } },
        select: { id: true },
      });
      if (clash)
        throw new ConflictException(`Expense category "${dto.name.trim()}" already exists`);
    }
    const updated = await db.expenseCategory.updateMany({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
    if (updated.count === 0) throw new NotFoundException('Expense category not found');
    return db.expenseCategory.findFirst({ where: { id } });
  }

  async archiveExpenseCategory(user: AuthenticatedUser, id: string) {
    return this.updateExpenseCategory(user, id, { isActive: false });
  }

  /** Resolve categoryId/legacy pair to a consistent stored pair. */
  private async resolveCategory(
    user: AuthenticatedUser,
    categoryId?: string,
    legacy?: LegacyExpenseCategoryInput,
  ): Promise<{ categoryId: string | null; category: LegacyExpenseCategoryInput }> {
    await this.ensureExpenseCategories(user.tenantId);
    const db = this.tenant(user);
    if (categoryId) {
      const row = await db.expenseCategory.findFirst({ where: { id: categoryId } });
      if (!row) throw new NotFoundException('Expense category not found');
      return {
        categoryId: row.id,
        category: LEGACY_BY_NAME[row.name.trim().toLowerCase()] ?? 'OTHER',
      };
    }
    const legacyValue = legacy ?? 'OTHER';
    const row = await db.expenseCategory.findFirst({
      where: { name: { equals: NAME_BY_LEGACY[legacyValue], mode: 'insensitive' } },
      select: { id: true },
    });
    return { categoryId: row?.id ?? null, category: legacyValue };
  }

  // -------------------------------------------------------------- expenses
  private expenseInclude = {
    categoryRef: { select: { id: true, name: true } },
    bankAccount: { select: { id: true, name: true, bankName: true } },
    branch: { select: { id: true, name: true, code: true } },
  } as const;

  async createExpense(user: AuthenticatedUser, dto: CreateExpenseDto) {
    const method = dto.paymentMethod ?? 'CASH';
    if (method === 'CREDIT') throw new BadRequestException('Expense method cannot be CREDIT');
    assertMethodBankAccount(method, dto.bankAccountId);
    const amount = poishaOf(dto.amount);
    if (amount <= 0) throw new BadRequestException('Amount must be positive');
    const branchId = await this.assertBranch(user, dto.branchId);
    const { categoryId, category } = await this.resolveCategory(user, dto.categoryId, dto.category);
    const expense = await this.prisma.db.$transaction(async (tx) => {
      if (dto.bankAccountId) {
        await applyBankDelta(tx, user.tenantId, dto.bankAccountId, -amount);
      }
      const created = await tx.expense.create({
        data: {
          tenantId: user.tenantId,
          branchId,
          createdByMembershipId: user.membershipId,
          category,
          categoryId,
          title: dto.title.trim(),
          amount: dec(amount),
          paymentMethod: method,
          bankAccountId: dto.bankAccountId ?? null,
          note: dto.note?.trim() || null,
          attachmentUrl: dto.attachmentUrl ?? null,
          expenseDate: this.entryDate(dto.expenseDate),
        },
        include: this.expenseInclude,
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'expense.create',
          entityType: 'Expense',
          entityId: created.id,
          metadata: { title: created.title, amount: dec(amount), method, categoryId },
        },
      });
      return created;
    });
    return serializeExpense(expense);
  }

  async listExpenses(user: AuthenticatedUser, query: ListExpensesQueryDto) {
    await this.ensureExpenseCategories(user.tenantId);
    const scope = await this.scope(user, query.branchId);
    const range = query.from || query.to ? resolveDhakaRange(query.from, query.to) : null;
    const where: Row = {
      deletedAt: null,
      ...(query.status === 'ALL' ? {} : { status: query.status ?? 'POSTED' }),
      ...(query.categoryId ? { categoryId: query.categoryId } : {}),
      ...(query.method ? { paymentMethod: query.method } : {}),
      ...(range ? { expenseDate: { gte: range.start, lt: range.end } } : {}),
      ...(query.search
        ? {
            OR: [
              { title: { contains: query.search, mode: 'insensitive' } },
              { note: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
      ...this.branchWhere(scope),
    };
    const db = this.tenant(user);
    const [items, total, sum] = await Promise.all([
      db.expense.findMany({
        where,
        include: this.expenseInclude,
        orderBy: [{ expenseDate: 'desc' }, { createdAt: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      db.expense.count({ where }),
      db.expense.aggregate({ where: { ...where, status: 'POSTED' }, _sum: { amount: true } }),
    ]);
    return {
      items: items.map(serializeExpense),
      total,
      page: query.page,
      pageSize: query.pageSize,
      postedTotal: dec(poishaOf(sum._sum.amount)),
    };
  }

  async updateExpense(user: AuthenticatedUser, id: string, dto: UpdateExpenseDto) {
    const db = this.tenant(user);
    const existing = await db.expense.findFirst({
      where: { id, deletedAt: null },
      include: { salaryPayment: { select: { id: true } } },
    });
    if (!existing) throw new NotFoundException('Expense not found');
    if (existing.status === 'VOID') {
      throw new UnprocessableEntityException('A voided expense cannot be edited');
    }
    if (existing.salaryPayment) {
      throw new UnprocessableEntityException(
        'Salary expenses are managed from Employees → Salary (void the salary entry instead)',
      );
    }
    const amount = dto.amount !== undefined ? poishaOf(dto.amount) : poishaOf(existing.amount);
    if (amount <= 0) throw new BadRequestException('Amount must be positive');
    const method = dto.paymentMethod ?? existing.paymentMethod;
    if (method === 'CREDIT') throw new BadRequestException('Expense method cannot be CREDIT');
    const bankAccountId =
      dto.bankAccountId !== undefined ? dto.bankAccountId || null : existing.bankAccountId;
    assertMethodBankAccount(method, bankAccountId);
    const branchId =
      dto.branchId !== undefined
        ? await this.assertBranch(user, dto.branchId || null)
        : existing.branchId;
    const categoryPair =
      dto.categoryId !== undefined || dto.category !== undefined
        ? await this.resolveCategory(user, dto.categoryId, dto.category)
        : { categoryId: existing.categoryId, category: existing.category };
    const updated = await this.prisma.db.$transaction(async (tx) => {
      // Reverse the old bank effect, then apply the new one.
      if (existing.bankAccountId) {
        await applyBankDelta(tx, user.tenantId, existing.bankAccountId, poishaOf(existing.amount));
      }
      if (bankAccountId) {
        await applyBankDelta(tx, user.tenantId, bankAccountId, -amount);
      }
      const row = await tx.expense.update({
        where: { id },
        data: {
          ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
          amount: dec(amount),
          category: categoryPair.category,
          categoryId: categoryPair.categoryId,
          branchId,
          paymentMethod: method,
          bankAccountId,
          ...(dto.expenseDate !== undefined
            ? { expenseDate: this.entryDate(dto.expenseDate) }
            : {}),
          ...(dto.note !== undefined ? { note: dto.note.trim() || null } : {}),
          ...(dto.attachmentUrl !== undefined ? { attachmentUrl: dto.attachmentUrl } : {}),
        },
        include: this.expenseInclude,
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'expense.update',
          entityType: 'Expense',
          entityId: id,
          metadata: {
            beforeAmount: dec(poishaOf(existing.amount)),
            afterAmount: dec(amount),
            beforeMethod: existing.paymentMethod,
            afterMethod: method,
          },
        },
      });
      return row;
    });
    return serializeExpense(updated);
  }

  async voidExpense(user: AuthenticatedUser, id: string, dto: VoidEntryDto) {
    const existing = await this.tenant(user).expense.findFirst({
      where: { id, deletedAt: null },
      include: { salaryPayment: { select: { id: true } } },
    });
    if (!existing) throw new NotFoundException('Expense not found');
    if (existing.status === 'VOID')
      throw new UnprocessableEntityException('Expense is already void');
    if (existing.salaryPayment) {
      throw new UnprocessableEntityException(
        'Salary expenses are voided from Employees → Salary (void the salary entry instead)',
      );
    }
    const updated = await this.prisma.db.$transaction(async (tx) => {
      if (existing.bankAccountId) {
        await applyBankDelta(tx, user.tenantId, existing.bankAccountId, poishaOf(existing.amount));
      }
      const row = await tx.expense.update({
        where: { id },
        data: { status: 'VOID', voidedAt: new Date(), voidReason: dto.reason?.trim() || null },
        include: this.expenseInclude,
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'expense.void',
          entityType: 'Expense',
          entityId: id,
          metadata: { amount: dec(poishaOf(existing.amount)), reason: dto.reason ?? null },
        },
      });
      return row;
    });
    return serializeExpense(updated);
  }

  // ---------------------------------------------------------------- income
  private incomeInclude = {
    bankAccount: { select: { id: true, name: true, bankName: true } },
    branch: { select: { id: true, name: true, code: true } },
  } as const;

  async createIncome(user: AuthenticatedUser, dto: CreateIncomeDto) {
    const method = dto.method ?? 'CASH';
    if (method === 'CREDIT') throw new BadRequestException('Income method cannot be CREDIT');
    assertMethodBankAccount(method, dto.bankAccountId);
    const amount = poishaOf(dto.amount);
    if (amount <= 0) throw new BadRequestException('Amount must be positive');
    const branchId = await this.assertBranch(user, dto.branchId);
    const income = await this.prisma.db.$transaction(async (tx) => {
      if (dto.bankAccountId) await applyBankDelta(tx, user.tenantId, dto.bankAccountId, amount);
      const created = await tx.incomeEntry.create({
        data: {
          tenantId: user.tenantId,
          branchId,
          createdByMembershipId: user.membershipId,
          source: dto.source.trim(),
          title: dto.title?.trim() || null,
          amount: dec(amount),
          method,
          bankAccountId: dto.bankAccountId ?? null,
          note: dto.note?.trim() || null,
          incomeDate: this.entryDate(dto.incomeDate),
        },
        include: this.incomeInclude,
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'income.create',
          entityType: 'IncomeEntry',
          entityId: created.id,
          metadata: { source: created.source, amount: dec(amount), method },
        },
      });
      return created;
    });
    return serializeIncome(income);
  }

  async listIncome(user: AuthenticatedUser, query: ListIncomeQueryDto) {
    const scope = await this.scope(user, query.branchId);
    const range = query.from || query.to ? resolveDhakaRange(query.from, query.to) : null;
    const where: Row = {
      ...(query.status === 'ALL' ? {} : { status: query.status ?? 'POSTED' }),
      ...(query.method ? { method: query.method } : {}),
      ...(query.source ? { source: { contains: query.source, mode: 'insensitive' } } : {}),
      ...(range ? { incomeDate: { gte: range.start, lt: range.end } } : {}),
      ...(query.search
        ? {
            OR: [
              { source: { contains: query.search, mode: 'insensitive' } },
              { title: { contains: query.search, mode: 'insensitive' } },
              { note: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
      ...this.branchWhere(scope),
    };
    const db = this.tenant(user);
    const [items, total, sum] = await Promise.all([
      db.incomeEntry.findMany({
        where,
        include: this.incomeInclude,
        orderBy: [{ incomeDate: 'desc' }, { createdAt: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      db.incomeEntry.count({ where }),
      db.incomeEntry.aggregate({ where: { ...where, status: 'POSTED' }, _sum: { amount: true } }),
    ]);
    return {
      items: items.map(serializeIncome),
      total,
      page: query.page,
      pageSize: query.pageSize,
      postedTotal: dec(poishaOf(sum._sum.amount)),
    };
  }

  async updateIncome(user: AuthenticatedUser, id: string, dto: UpdateIncomeDto) {
    const existing = await this.tenant(user).incomeEntry.findFirst({ where: { id } });
    if (!existing) throw new NotFoundException('Income entry not found');
    if (existing.status === 'VOID') {
      throw new UnprocessableEntityException('A voided income entry cannot be edited');
    }
    const amount = dto.amount !== undefined ? poishaOf(dto.amount) : poishaOf(existing.amount);
    if (amount <= 0) throw new BadRequestException('Amount must be positive');
    const method = dto.method ?? existing.method;
    if (method === 'CREDIT') throw new BadRequestException('Income method cannot be CREDIT');
    const bankAccountId =
      dto.bankAccountId !== undefined ? dto.bankAccountId || null : existing.bankAccountId;
    assertMethodBankAccount(method, bankAccountId);
    const branchId =
      dto.branchId !== undefined
        ? await this.assertBranch(user, dto.branchId || null)
        : existing.branchId;
    const updated = await this.prisma.db.$transaction(async (tx) => {
      if (existing.bankAccountId) {
        await applyBankDelta(tx, user.tenantId, existing.bankAccountId, -poishaOf(existing.amount));
      }
      if (bankAccountId) await applyBankDelta(tx, user.tenantId, bankAccountId, amount);
      const row = await tx.incomeEntry.update({
        where: { id },
        data: {
          ...(dto.source !== undefined ? { source: dto.source.trim() } : {}),
          ...(dto.title !== undefined ? { title: dto.title.trim() || null } : {}),
          amount: dec(amount),
          method,
          bankAccountId,
          branchId,
          ...(dto.incomeDate !== undefined ? { incomeDate: this.entryDate(dto.incomeDate) } : {}),
          ...(dto.note !== undefined ? { note: dto.note.trim() || null } : {}),
        },
        include: this.incomeInclude,
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'income.update',
          entityType: 'IncomeEntry',
          entityId: id,
          metadata: {
            beforeAmount: dec(poishaOf(existing.amount)),
            afterAmount: dec(amount),
          },
        },
      });
      return row;
    });
    return serializeIncome(updated);
  }

  async voidIncome(user: AuthenticatedUser, id: string, dto: VoidEntryDto) {
    const existing = await this.tenant(user).incomeEntry.findFirst({ where: { id } });
    if (!existing) throw new NotFoundException('Income entry not found');
    if (existing.status === 'VOID') {
      throw new UnprocessableEntityException('Income entry is already void');
    }
    const updated = await this.prisma.db.$transaction(async (tx) => {
      if (existing.bankAccountId) {
        await applyBankDelta(tx, user.tenantId, existing.bankAccountId, -poishaOf(existing.amount));
      }
      const row = await tx.incomeEntry.update({
        where: { id },
        data: { status: 'VOID', voidedAt: new Date(), voidReason: dto.reason?.trim() || null },
        include: this.incomeInclude,
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'income.void',
          entityType: 'IncomeEntry',
          entityId: id,
          metadata: { amount: dec(poishaOf(existing.amount)), reason: dto.reason ?? null },
        },
      });
      return row;
    });
    return serializeIncome(updated);
  }

  // ----------------------------------------------------------- bank accounts
  private canSeeBalances(user: AuthenticatedUser): boolean {
    return user.permissions.includes('accounting.view') || user.permissions.includes('bank.manage');
  }

  async listBankAccounts(user: AuthenticatedUser) {
    const items = await this.tenant(user).bankAccount.findMany({
      where: { deletedAt: null },
      orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
    });
    const withBalance = this.canSeeBalances(user);
    return { items: items.map((a) => serializeBankAccount(a, withBalance)) };
  }

  async createBankAccount(user: AuthenticatedUser, dto: CreateBankAccountDto) {
    const opening = poishaOf(dto.openingBalance ?? 0);
    try {
      const created = await this.tenant(user).bankAccount.create({
        data: {
          tenantId: user.tenantId,
          name: dto.name.trim(),
          bankName: dto.bankName.trim(),
          accountNumber: dto.accountNumber.trim(),
          branchName: dto.branchName?.trim() || null,
          openingBalance: dec(opening),
          currentBalance: dec(opening),
        },
      });
      await this.prisma.audit({
        tenantId: user.tenantId,
        actorUserId: user.userId,
        action: 'bank.account.create',
        entityType: 'BankAccount',
        entityId: created.id,
        metadata: { name: created.name, bankName: created.bankName, openingBalance: dec(opening) },
      });
      return serializeBankAccount(created, true);
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        throw new ConflictException('This bank account number already exists for that bank');
      }
      throw err;
    }
  }

  async updateBankAccount(user: AuthenticatedUser, id: string, dto: UpdateBankAccountDto) {
    const existing = await this.tenant(user).bankAccount.findFirst({
      where: { id, deletedAt: null },
    });
    if (!existing) throw new NotFoundException('Bank account not found');
    const openingDelta =
      dto.openingBalance !== undefined
        ? poishaOf(dto.openingBalance) - poishaOf(existing.openingBalance)
        : 0;
    try {
      const updated = await this.prisma.db.$transaction(async (tx) => {
        if (openingDelta !== 0) {
          await applyBankDelta(tx, user.tenantId, id, openingDelta);
        }
        return tx.bankAccount.update({
          where: { id },
          data: {
            ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
            ...(dto.bankName !== undefined ? { bankName: dto.bankName.trim() } : {}),
            ...(dto.accountNumber !== undefined ? { accountNumber: dto.accountNumber.trim() } : {}),
            ...(dto.branchName !== undefined ? { branchName: dto.branchName.trim() || null } : {}),
            ...(dto.openingBalance !== undefined
              ? { openingBalance: dec(poishaOf(dto.openingBalance)) }
              : {}),
            ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
          },
        });
      });
      await this.prisma.audit({
        tenantId: user.tenantId,
        actorUserId: user.userId,
        action: 'bank.account.update',
        entityType: 'BankAccount',
        entityId: id,
        metadata: { openingDelta: dec(openingDelta) },
      });
      return serializeBankAccount(updated, true);
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        throw new ConflictException('This bank account number already exists for that bank');
      }
      throw err;
    }
  }

  async archiveBankAccount(user: AuthenticatedUser, id: string) {
    const existing = await this.tenant(user).bankAccount.findFirst({
      where: { id, deletedAt: null },
    });
    if (!existing) throw new NotFoundException('Bank account not found');
    const updated = await this.prisma.db.bankAccount.update({
      where: { id },
      data: { isActive: false, deletedAt: new Date() },
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'bank.account.archive',
      entityType: 'BankAccount',
      entityId: id,
      metadata: { currentBalance: dec(poishaOf(existing.currentBalance)) },
    });
    return serializeBankAccount(updated, true);
  }

  // ------------------------------------------------------- cash / bank books
  private paymentLabel(p: Row): string {
    if (p.sale?.invoiceNo) {
      return p.direction === 'IN'
        ? `Sale receipt ${p.sale.invoiceNo}`
        : `Sale refund/void ${p.sale.invoiceNo}`;
    }
    if (p.expense?.title) {
      return p.direction === 'OUT' ? p.expense.title : `Reversal: ${p.expense.title}`;
    }
    if (p.supplier?.name) {
      return p.direction === 'OUT'
        ? `Supplier payment — ${p.supplier.name}`
        : `Supplier refund — ${p.supplier.name}`;
    }
    if (p.customer?.name) return `Baki collection — ${p.customer.name}`;
    return p.note?.trim() || (p.direction === 'IN' ? 'Money in' : 'Money out');
  }

  /** All cash movements (optionally bounded) as signed entries. */
  private async cashEntries(
    user: AuthenticatedUser,
    scope: Scope,
    start: Date | null,
    end: Date | null,
  ): Promise<CashEntry[]> {
    const db = this.tenant(user);
    const paidAt = {
      ...(start ? { gte: start } : {}),
      ...(end ? { lt: end } : {}),
    };
    const [payments, expenses, incomes] = await Promise.all([
      db.payment.findMany({
        where: { method: 'CASH', paidAt, ...this.paymentBranchWhere(scope) },
        include: {
          sale: { select: { invoiceNo: true, branchId: true } },
          customer: { select: { name: true } },
          supplier: { select: { name: true } },
          expense: { select: { title: true } },
        },
        orderBy: { paidAt: 'asc' },
      }),
      db.expense.findMany({
        where: {
          status: 'POSTED',
          deletedAt: null,
          paymentMethod: 'CASH',
          // Salary expenses carry a Payment row — counted there, not twice.
          payments: { none: {} },
          expenseDate: paidAt,
          ...this.branchWhere(scope),
        },
        include: { categoryRef: { select: { name: true } } },
        orderBy: { expenseDate: 'asc' },
      }),
      db.incomeEntry.findMany({
        where: {
          status: 'POSTED',
          method: 'CASH',
          incomeDate: paidAt,
          ...this.branchWhere(scope),
        },
        orderBy: { incomeDate: 'asc' },
      }),
    ]);
    const entries: CashEntry[] = [
      ...payments.map((p) => ({
        id: p.id,
        source: 'PAYMENT' as const,
        direction: p.direction as 'IN' | 'OUT',
        amountPoisha: poishaOf(p.amount),
        at: p.paidAt,
        createdAt: p.createdAt,
        label: this.paymentLabel(p),
        reference: p.reference,
        branchId: p.sale?.branchId ?? null,
      })),
      ...expenses.map((e) => ({
        id: e.id,
        source: 'EXPENSE' as const,
        direction: 'OUT' as const,
        amountPoisha: poishaOf(e.amount),
        at: e.expenseDate,
        createdAt: e.createdAt,
        label: e.categoryRef?.name ? `${e.title} (${e.categoryRef.name})` : e.title,
        reference: null,
        branchId: e.branchId,
      })),
      ...incomes.map((e) => ({
        id: e.id,
        source: 'INCOME' as const,
        direction: 'IN' as const,
        amountPoisha: poishaOf(e.amount),
        at: e.incomeDate,
        createdAt: e.createdAt,
        label: e.title ? `${e.source} — ${e.title}` : e.source,
        reference: null,
        branchId: e.branchId,
      })),
    ];
    entries.sort(
      (a, b) =>
        dhakaDateString(a.at).localeCompare(dhakaDateString(b.at)) ||
        a.createdAt.getTime() - b.createdAt.getTime() ||
        a.id.localeCompare(b.id),
    );
    return entries;
  }

  private async cashOpeningPoisha(
    user: AuthenticatedUser,
    scope: Scope,
    rangeStart: Date,
  ): Promise<number> {
    const tenant = await this.prisma.db.tenant.findUnique({
      where: { id: user.tenantId },
      select: { settings: true },
    });
    const settings = mergedBusinessSettings(tenant?.settings);
    const before = await this.cashEntries(user, scope, null, rangeStart);
    const net = before.reduce(
      (sum, e) => sum + (e.direction === 'IN' ? e.amountPoisha : -e.amountPoisha),
      0,
    );
    return poishaOf(settings.cashOpeningBalance ?? 0) + net;
  }

  async cashbook(user: AuthenticatedUser, query: AccountingRangeQueryDto) {
    const range = resolveDhakaRange(query.from, query.to);
    const scope = await this.scope(user, query.branchId);
    const [opening, entries] = await Promise.all([
      this.cashOpeningPoisha(user, scope, range.start),
      this.cashEntries(user, scope, range.start, range.end),
    ]);
    const CAP = 2000;
    const truncated = entries.length > CAP;
    let running = opening;
    let totalIn = 0;
    let totalOut = 0;
    const daily = new Map<string, { date: string; inPoisha: number; outPoisha: number }>();
    const out = entries.slice(0, CAP).map((e) => {
      running += e.direction === 'IN' ? e.amountPoisha : -e.amountPoisha;
      if (e.direction === 'IN') totalIn += e.amountPoisha;
      else totalOut += e.amountPoisha;
      const day = dhakaDateString(e.at);
      const bucket = daily.get(day) ?? { date: day, inPoisha: 0, outPoisha: 0 };
      if (e.direction === 'IN') bucket.inPoisha += e.amountPoisha;
      else bucket.outPoisha += e.amountPoisha;
      daily.set(day, bucket);
      return {
        id: e.id,
        source: e.source,
        direction: e.direction,
        amount: dec(e.amountPoisha),
        at: e.at.toISOString(),
        date: day,
        label: e.label,
        reference: e.reference,
        branchId: e.branchId,
        runningBalance: dec(running),
      };
    });
    // Totals/closing must cover ALL entries even when the list is capped.
    if (truncated) {
      for (const e of entries.slice(CAP)) {
        running += e.direction === 'IN' ? e.amountPoisha : -e.amountPoisha;
        if (e.direction === 'IN') totalIn += e.amountPoisha;
        else totalOut += e.amountPoisha;
      }
    }
    return {
      range: { from: range.from, to: range.to, timezone: 'Asia/Dhaka' },
      branchId: scope.kind === 'one' ? scope.id : null,
      openingBalance: dec(opening),
      totalIn: dec(totalIn),
      totalOut: dec(totalOut),
      closingBalance: dec(running),
      truncated,
      dailyTotals: [...daily.values()]
        .sort((a, b) => a.date.localeCompare(b.date))
        .map((d) => ({
          date: d.date,
          totalIn: dec(d.inPoisha),
          totalOut: dec(d.outPoisha),
          net: dec(d.inPoisha - d.outPoisha),
        })),
      entries: out,
    };
  }

  async bankLedger(user: AuthenticatedUser, accountId: string, query: AccountingRangeQueryDto) {
    const account = await this.tenant(user).bankAccount.findFirst({
      where: { id: accountId, deletedAt: null },
    });
    if (!account) throw new NotFoundException('Bank account not found');
    const range = resolveDhakaRange(query.from, query.to);
    const db = this.tenant(user);
    const fetch = async (start: Date | null, end: Date | null): Promise<CashEntry[]> => {
      const at = { ...(start ? { gte: start } : {}), ...(end ? { lt: end } : {}) };
      const [payments, expenses, incomes] = await Promise.all([
        db.payment.findMany({
          where: { bankAccountId: accountId, paidAt: at },
          include: {
            sale: { select: { invoiceNo: true, branchId: true } },
            customer: { select: { name: true } },
            supplier: { select: { name: true } },
            expense: { select: { title: true } },
          },
          orderBy: { paidAt: 'asc' },
        }),
        db.expense.findMany({
          where: {
            bankAccountId: accountId,
            status: 'POSTED',
            deletedAt: null,
            payments: { none: {} },
            expenseDate: at,
          },
          include: { categoryRef: { select: { name: true } } },
          orderBy: { expenseDate: 'asc' },
        }),
        db.incomeEntry.findMany({
          where: { bankAccountId: accountId, status: 'POSTED', incomeDate: at },
          orderBy: { incomeDate: 'asc' },
        }),
      ]);
      const entries: CashEntry[] = [
        ...payments.map((p) => ({
          id: p.id,
          source: 'PAYMENT' as const,
          direction: p.direction as 'IN' | 'OUT',
          amountPoisha: poishaOf(p.amount),
          at: p.paidAt,
          createdAt: p.createdAt,
          label: this.paymentLabel(p),
          reference: p.reference,
          branchId: p.sale?.branchId ?? null,
        })),
        ...expenses.map((e) => ({
          id: e.id,
          source: 'EXPENSE' as const,
          direction: 'OUT' as const,
          amountPoisha: poishaOf(e.amount),
          at: e.expenseDate,
          createdAt: e.createdAt,
          label: e.categoryRef?.name ? `${e.title} (${e.categoryRef.name})` : e.title,
          reference: null,
          branchId: e.branchId,
        })),
        ...incomes.map((e) => ({
          id: e.id,
          source: 'INCOME' as const,
          direction: 'IN' as const,
          amountPoisha: poishaOf(e.amount),
          at: e.incomeDate,
          createdAt: e.createdAt,
          label: e.title ? `${e.source} — ${e.title}` : e.source,
          reference: null,
          branchId: e.branchId,
        })),
      ];
      entries.sort(
        (a, b) =>
          dhakaDateString(a.at).localeCompare(dhakaDateString(b.at)) ||
          a.createdAt.getTime() - b.createdAt.getTime() ||
          a.id.localeCompare(b.id),
      );
      return entries;
    };
    const before = await fetch(null, range.start);
    const opening =
      poishaOf(account.openingBalance) +
      before.reduce((s, e) => s + (e.direction === 'IN' ? e.amountPoisha : -e.amountPoisha), 0);
    const entries = await fetch(range.start, range.end);
    let running = opening;
    let totalIn = 0;
    let totalOut = 0;
    const out = entries.map((e) => {
      running += e.direction === 'IN' ? e.amountPoisha : -e.amountPoisha;
      if (e.direction === 'IN') totalIn += e.amountPoisha;
      else totalOut += e.amountPoisha;
      return {
        id: e.id,
        source: e.source,
        direction: e.direction,
        amount: dec(e.amountPoisha),
        at: e.at.toISOString(),
        date: dhakaDateString(e.at),
        label: e.label,
        reference: e.reference,
        branchId: e.branchId,
        runningBalance: dec(running),
      };
    });
    return {
      account: serializeBankAccount(account, true),
      range: { from: range.from, to: range.to, timezone: 'Asia/Dhaka' },
      openingBalance: dec(opening),
      totalIn: dec(totalIn),
      totalOut: dec(totalOut),
      closingBalance: dec(running),
      entries: out,
    };
  }

  // ---------------------------------------------------------------- AR / AP
  async receivables(user: AuthenticatedUser) {
    const db = this.tenant(user);
    const customers = await db.customer.findMany({
      where: { deletedAt: null, currentBalance: { gt: 0 } },
      orderBy: { currentBalance: 'desc' },
      select: {
        id: true,
        name: true,
        phone: true,
        currentBalance: true,
        creditLimit: true,
        group: { select: { id: true, name: true } },
      },
    });
    const rentDue = await db.rentInvoice.findMany({
      where: { deletedAt: null, status: { in: ['UNPAID', 'PARTIAL'] }, dueAmount: { gt: 0 } },
      orderBy: { dueDate: 'asc' },
      select: {
        id: true,
        number: true,
        dueDate: true,
        dueAmount: true,
        lease: {
          select: {
            rentalTenant: { select: { name: true, phone: true } },
            unit: { select: { name: true, property: { select: { name: true } } } },
          },
        },
      },
    });
    const dueSales = await db.sale.findMany({
      where: {
        customerId: { in: customers.map((c) => c.id) },
        status: { in: ['COMPLETED', 'PARTIALLY_RETURNED'] },
        deletedAt: null,
        dueAmount: { gt: 0 },
      },
      orderBy: { soldAt: 'asc' },
      select: { customerId: true, soldAt: true, dueAmount: true },
    });
    const oldestByCustomer = new Map<string, Date>();
    for (const s of dueSales) {
      if (s.customerId && !oldestByCustomer.has(s.customerId)) {
        oldestByCustomer.set(s.customerId, s.soldAt);
      }
    }
    const buckets = AGING_BUCKETS.map((b) => ({ ...b, amountPoisha: 0, count: 0 }));
    let total = 0;
    const items = customers.map((c) => {
      const balance = poishaOf(c.currentBalance);
      total += balance;
      const oldest = oldestByCustomer.get(c.id) ?? null;
      const ageDays = oldest ? dhakaAgeDays(oldest) : 0;
      const bucket = buckets[agingBucketIndex(ageDays)]!;
      bucket.amountPoisha += balance;
      bucket.count += 1;
      return {
        customerId: c.id,
        name: c.name,
        phone: c.phone,
        group: c.group,
        dueAmount: dec(balance),
        creditLimit: dec(poishaOf(c.creditLimit)),
        oldestDueAt: oldest ? oldest.toISOString() : null,
        ageDays,
        bucket: bucket.bucket,
      };
    });
    for (const inv of rentDue) {
      const balance = poishaOf(inv.dueAmount);
      total += balance;
      const ageDays = Math.max(0, dhakaAgeDays(inv.dueDate));
      const bucket = buckets[agingBucketIndex(ageDays)]!;
      bucket.amountPoisha += balance;
      bucket.count += 1;
      items.push({
        customerId: inv.id,
        name: `${inv.lease.rentalTenant.name} (${inv.number} · ${inv.lease.unit.property.name} ${inv.lease.unit.name})`,
        phone: inv.lease.rentalTenant.phone,
        group: null,
        dueAmount: dec(balance),
        creditLimit: dec(0),
        oldestDueAt: inv.dueDate.toISOString(),
        ageDays,
        bucket: bucket.bucket,
      } as (typeof items)[number]);
    }
    return {
      totalReceivable: dec(total),
      customerCount: items.length,
      aging: buckets.map((b) => ({
        bucket: b.bucket,
        label: b.label,
        amount: dec(b.amountPoisha),
        count: b.count,
      })),
      items,
    };
  }

  async payables(user: AuthenticatedUser) {
    const db = this.tenant(user);
    const suppliers = await db.supplier.findMany({
      where: { deletedAt: null, currentBalance: { not: 0 } },
      orderBy: { currentBalance: 'desc' },
      select: { id: true, name: true, phone: true, currentBalance: true },
    });
    const duePurchases = await db.purchase.findMany({
      where: {
        supplierId: { in: suppliers.map((s) => s.id) },
        deletedAt: null,
        dueAmount: { gt: 0 },
      },
      orderBy: { purchasedAt: 'asc' },
      select: { supplierId: true, purchasedAt: true },
    });
    const oldestBySupplier = new Map<string, Date>();
    for (const p of duePurchases) {
      if (p.supplierId && !oldestBySupplier.has(p.supplierId)) {
        oldestBySupplier.set(p.supplierId, p.purchasedAt);
      }
    }
    const buckets = AGING_BUCKETS.map((b) => ({ ...b, amountPoisha: 0, count: 0 }));
    let totalPayable = 0;
    let totalAdvance = 0;
    const items = suppliers.map((s) => {
      const balance = poishaOf(s.currentBalance);
      const oldest = oldestBySupplier.get(s.id) ?? null;
      const ageDays = oldest ? dhakaAgeDays(oldest) : 0;
      let bucketName: string | null = null;
      if (balance > 0) {
        totalPayable += balance;
        const bucket = buckets[agingBucketIndex(ageDays)]!;
        bucket.amountPoisha += balance;
        bucket.count += 1;
        bucketName = bucket.bucket;
      } else {
        totalAdvance += -balance;
      }
      return {
        supplierId: s.id,
        name: s.name,
        phone: s.phone,
        payableAmount: dec(Math.max(balance, 0)),
        advanceAmount: dec(Math.max(-balance, 0)),
        oldestDueAt: oldest ? oldest.toISOString() : null,
        ageDays: balance > 0 ? ageDays : null,
        bucket: bucketName,
      };
    });
    return {
      totalPayable: dec(totalPayable),
      totalAdvance: dec(totalAdvance),
      supplierCount: items.filter((i) => i.bucket !== null).length,
      aging: buckets.map((b) => ({
        bucket: b.bucket,
        label: b.label,
        amount: dec(b.amountPoisha),
        count: b.count,
      })),
      items,
    };
  }

  // ------------------------------------------------------------------- P&L
  private async pnlAggregates(user: AuthenticatedUser, range: DhakaRange, scope: Scope) {
    const db = this.tenant(user);
    const saleWhere: Row = {
      status: { in: ['COMPLETED', 'PARTIALLY_RETURNED'] },
      deletedAt: null,
      soldAt: { gte: range.start, lt: range.end },
      ...(scope.kind === 'one'
        ? { branchId: scope.id }
        : scope.kind === 'list'
          ? { branchId: { in: scope.ids } }
          : {}),
    };
    const branchSql =
      scope.kind === 'one'
        ? Prisma.sql`AND s."branchId" = ${scope.id}`
        : scope.kind === 'list'
          ? Prisma.sql`AND s."branchId" IN (${Prisma.join(scope.ids.length ? scope.ids : [''])})`
          : Prisma.empty;
    const rentBranchWhere: Row =
      scope.kind === 'one'
        ? {
            rentInvoice: {
              lease: { unit: { property: { OR: [{ branchId: scope.id }, { branchId: null }] } } },
            },
          }
        : scope.kind === 'list'
          ? {
              rentInvoice: {
                lease: {
                  unit: {
                    property: {
                      OR: [{ branchId: { in: scope.ids } }, { branchId: null }],
                    },
                  },
                },
              },
            }
          : {};
    const depositBranchWhere: Row =
      scope.kind === 'one'
        ? {
            rentalDepositTransaction: {
              lease: { unit: { property: { OR: [{ branchId: scope.id }, { branchId: null }] } } },
            },
          }
        : scope.kind === 'list'
          ? {
              rentalDepositTransaction: {
                lease: {
                  unit: {
                    property: {
                      OR: [{ branchId: { in: scope.ids } }, { branchId: null }],
                    },
                  },
                },
              },
            }
          : {};
    const [
      sales,
      cogsRows,
      expenseGroups,
      incomeAgg,
      incomeGroups,
      returnsAgg,
      rentAgg,
      depositAgg,
    ] = await Promise.all([
      db.sale.aggregate({
        where: saleWhere,
        _sum: { subtotal: true, discountAmount: true, taxAmount: true, totalAmount: true },
        _count: { _all: true },
      }),
      this.prisma.db.$queryRaw<{ cogs: string | null }[]>`
          SELECT COALESCE(SUM(COALESCE(si."costTotalPoisha" / 100.0, si."quantity" * si."costPrice")), 0)::text AS cogs
          FROM "SaleItem" si JOIN "Sale" s ON s."id" = si."saleId"
          WHERE si."tenantId" = ${user.tenantId}
            AND s."status" IN ('COMPLETED', 'PARTIALLY_RETURNED')
            AND s."deletedAt" IS NULL
            AND s."soldAt" >= ${utcWall(range.start)}::timestamp
            AND s."soldAt" < ${utcWall(range.end)}::timestamp
            ${branchSql}`,
      db.expense.groupBy({
        by: ['categoryId', 'category'],
        where: {
          status: 'POSTED',
          deletedAt: null,
          expenseDate: { gte: range.start, lt: range.end },
          ...this.branchWhere(scope),
        },
        _sum: { amount: true },
        _count: { _all: true },
      }),
      db.incomeEntry.aggregate({
        where: {
          status: 'POSTED',
          incomeDate: { gte: range.start, lt: range.end },
          ...this.branchWhere(scope),
        },
        _sum: { amount: true },
        _count: { _all: true },
      }),
      db.incomeEntry.groupBy({
        by: ['source'],
        where: {
          status: 'POSTED',
          incomeDate: { gte: range.start, lt: range.end },
          ...this.branchWhere(scope),
        },
        _sum: { amount: true },
      }),
      db.saleReturn.aggregate({
        where: {
          createdAt: { gte: range.start, lt: range.end },
          ...(scope.kind === 'all' ? {} : { sale: saleWhereBranch(scope) }),
        },
        _sum: { amount: true },
        _count: { _all: true },
      }),
      // Home Rent collections (Payment IN, rentInvoiceId only) count
      // as other income; dashboard collected stays sale/baki-only.
      db.payment.aggregate({
        where: {
          direction: 'IN',
          rentInvoiceId: { not: null },
          paidAt: { gte: range.start, lt: range.end },
          ...rentBranchWhere,
        },
        _sum: { amount: true },
        _count: { _all: true },
      }),
      // Deposit deductions retained (Step 7) are other income.
      // Adjustments already count via rentInvoiceId above (once);
      // refunds are OUT held money, never income/expense.
      db.payment.aggregate({
        where: {
          direction: 'IN',
          rentalDepositTransaction: { type: 'DEDUCTION' },
          paidAt: { gte: range.start, lt: range.end },
          ...depositBranchWhere,
        },
        _sum: { amount: true },
        _count: { _all: true },
      }),
    ]);
    const categoryIds = expenseGroups
      .map((g) => g.categoryId)
      .filter((id): id is string => Boolean(id));
    const categories = categoryIds.length
      ? await db.expenseCategory.findMany({
          where: { id: { in: categoryIds } },
          select: { id: true, name: true },
        })
      : [];
    const categoryName = new Map(categories.map((c) => [c.id, c.name]));
    const byCategoryMap = new Map<string, { name: string; amountPoisha: number; count: number }>();
    let expensesTotal = 0;
    for (const g of expenseGroups) {
      const name =
        (g.categoryId ? categoryName.get(g.categoryId) : undefined) ??
        NAME_BY_LEGACY[g.category as LegacyExpenseCategoryInput] ??
        g.category;
      const amount = poishaOf(g._sum.amount);
      expensesTotal += amount;
      const row = byCategoryMap.get(name) ?? { name, amountPoisha: 0, count: 0 };
      row.amountPoisha += amount;
      row.count += g._count._all;
      byCategoryMap.set(name, row);
    }
    const revenue = poishaOf(sales._sum.totalAmount);
    const cogs = poishaOf(cogsRows[0]?.cogs);
    const rentIncome = poishaOf(rentAgg._sum.amount);
    const depositDeductionIncome = poishaOf(depositAgg._sum.amount);
    const otherIncome = poishaOf(incomeAgg._sum.amount) + rentIncome + depositDeductionIncome;
    const grossProfit = revenue - cogs;
    return {
      orders: sales._count._all,
      grossSales: poishaOf(sales._sum.subtotal),
      discounts: poishaOf(sales._sum.discountAmount),
      taxCollected: poishaOf(sales._sum.taxAmount),
      revenue,
      cogs,
      grossProfit,
      expensesTotal,
      expensesByCategory: [...byCategoryMap.values()].sort(
        (a, b) => b.amountPoisha - a.amountPoisha,
      ),
      otherIncome,
      otherIncomeBySource: [
        ...incomeGroups.map((g) => ({
          source: g.source,
          amountPoisha: poishaOf(g._sum.amount),
        })),
        ...(rentIncome > 0 ? [{ source: 'Home rent', amountPoisha: rentIncome }] : []),
        ...(depositDeductionIncome > 0
          ? [{ source: 'Deposit deduction', amountPoisha: depositDeductionIncome }]
          : []),
      ].sort((a, b) => b.amountPoisha - a.amountPoisha),
      returnsValue: poishaOf(returnsAgg._sum.amount),
      returnsCount: returnsAgg._count._all,
      netProfit: grossProfit - expensesTotal + otherIncome,
    };
  }

  async profitLoss(user: AuthenticatedUser, query: AccountingRangeQueryDto) {
    await this.ensureExpenseCategories(user.tenantId);
    const range = resolveDhakaRange(query.from, query.to);
    const scope = await this.scope(user, query.branchId);
    const [current, previous] = await Promise.all([
      this.pnlAggregates(user, range, scope),
      this.pnlAggregates(user, previousDhakaRange(range), scope),
    ]);
    const delta = (cur: number, prev: number): number | null =>
      prev === 0 ? null : Math.round(((cur - prev) / Math.abs(prev)) * 1000) / 10;
    const shape = (a: Awaited<ReturnType<AccountingService['pnlAggregates']>>) => ({
      orders: a.orders,
      grossSales: dec(a.grossSales),
      discounts: dec(a.discounts),
      taxCollected: dec(a.taxCollected),
      revenue: dec(a.revenue),
      cogs: dec(a.cogs),
      grossProfit: dec(a.grossProfit),
      totalExpenses: dec(a.expensesTotal),
      expensesByCategory: a.expensesByCategory.map((c) => ({
        category: c.name,
        amount: dec(c.amountPoisha),
        count: c.count,
      })),
      otherIncome: dec(a.otherIncome),
      otherIncomeBySource: a.otherIncomeBySource.map((s) => ({
        source: s.source,
        amount: dec(s.amountPoisha),
      })),
      returnsValue: dec(a.returnsValue),
      returnsCount: a.returnsCount,
      netProfit: dec(a.netProfit),
    });
    return {
      range: { from: range.from, to: range.to, timezone: 'Asia/Dhaka' },
      branchId: scope.kind === 'one' ? scope.id : null,
      current: shape(current),
      previous: shape(previous),
      deltas: {
        revenue: delta(current.revenue, previous.revenue),
        grossProfit: delta(current.grossProfit, previous.grossProfit),
        totalExpenses: delta(current.expensesTotal, previous.expensesTotal),
        otherIncome: delta(current.otherIncome, previous.otherIncome),
        netProfit: delta(current.netProfit, previous.netProfit),
      },
      notes:
        'Revenue/COGS/expenses use the Phase 6 dashboard definitions, so P&L net = dashboard netProfit + other income for the same range/branch. Returns value is informational (not subtracted again). Purchases are not expenses.',
    };
  }

  async financialSummary(user: AuthenticatedUser) {
    const db = this.tenant(user);
    const tenant = await this.prisma.db.tenant.findUnique({
      where: { id: user.tenantId },
      select: { settings: true },
    });
    const settings = mergedBusinessSettings(tenant?.settings);
    const [
      cashEntries,
      bankAgg,
      receivableAgg,
      payableAgg,
      advanceAgg,
      branchStocks,
      warehouseStocks,
      giftCardAgg,
      walletAgg,
      rentReceivableAgg,
    ] = await Promise.all([
      this.cashEntries(user, { kind: 'all' }, null, null),
      db.bankAccount.aggregate({
        where: { deletedAt: null, isActive: true },
        _sum: { currentBalance: true },
        _count: { _all: true },
      }),
      db.customer.aggregate({
        where: { deletedAt: null, currentBalance: { gt: 0 } },
        _sum: { currentBalance: true },
        _count: { _all: true },
      }),
      db.supplier.aggregate({
        where: { deletedAt: null, currentBalance: { gt: 0 } },
        _sum: { currentBalance: true },
        _count: { _all: true },
      }),
      db.supplier.aggregate({
        where: { deletedAt: null, currentBalance: { lt: 0 } },
        _sum: { currentBalance: true },
      }),
      db.branchStock.findMany({
        // Archived products excluded, consistent with inventory valuation.
        where: { quantity: { not: 0 }, product: { isActive: true, deletedAt: null } },
        select: {
          quantity: true,
          product: { select: { costPricePoisha: true } },
          variant: { select: { costPricePoisha: true, costPrice: true } },
        },
      }),
      db.warehouseStock.findMany({
        where: { quantity: { not: 0 }, product: { isActive: true, deletedAt: null } },
        select: {
          quantity: true,
          product: { select: { costPricePoisha: true } },
          variant: { select: { costPricePoisha: true, costPrice: true } },
        },
      }),
      // Stored-value liability (Step 6): unexpired gift-card balances
      // + customer wallet balances are owed back in goods/money.
      db.giftCard.aggregate({
        where: {
          status: 'ACTIVE',
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        },
        _sum: { balance: true },
        _count: { _all: true },
      }),
      db.customer.aggregate({
        where: { deletedAt: null, walletBalance: { gt: 0 } },
        _sum: { walletBalance: true },
        _count: { _all: true },
      }),
      db.rentInvoice.aggregate({
        where: { deletedAt: null, status: { in: ['UNPAID', 'PARTIAL'] } },
        _sum: { dueAmount: true },
        _count: { _all: true },
      }),
    ]);
    const cashNet = cashEntries.reduce(
      (s, e) => s + (e.direction === 'IN' ? e.amountPoisha : -e.amountPoisha),
      0,
    );
    const cashBalance = poishaOf(settings.cashOpeningBalance ?? 0) + cashNet;
    const bankBalance = poishaOf(bankAgg._sum.currentBalance);
    const rentReceivables = poishaOf(rentReceivableAgg._sum.dueAmount);
    const receivables = poishaOf(receivableAgg._sum.currentBalance) + rentReceivables;
    const payables = poishaOf(payableAgg._sum.currentBalance);
    const supplierAdvance = -poishaOf(advanceAgg._sum.currentBalance);
    const stockCost = (rows: Row[]): number =>
      rows.reduce((sum, r) => {
        const variantCost =
          r.variant?.costPricePoisha ??
          (r.variant?.costPrice != null ? poishaOf(r.variant.costPrice) : null);
        return sum + r.quantity * (variantCost ?? r.product.costPricePoisha);
      }, 0);
    const inventoryValue = stockCost(branchStocks) + stockCost(warehouseStocks);
    const giftCardLiability = poishaOf(giftCardAgg._sum.balance);
    const walletLiability = poishaOf(walletAgg._sum.walletBalance);
    const storedValueLiability = giftCardLiability + walletLiability;
    const netPosition =
      cashBalance +
      bankBalance +
      receivables +
      supplierAdvance +
      inventoryValue -
      payables -
      storedValueLiability;
    return {
      asOf: new Date().toISOString(),
      cashOpeningBalance: dec(poishaOf(settings.cashOpeningBalance ?? 0)),
      cashBalance: dec(cashBalance),
      bankBalance: dec(bankBalance),
      bankAccountCount: bankAgg._count._all,
      receivables: dec(receivables),
      receivableCustomerCount: receivableAgg._count._all,
      rentReceivables: dec(rentReceivables),
      rentReceivableCount: rentReceivableAgg._count._all,
      payables: dec(payables),
      payableSupplierCount: payableAgg._count._all,
      supplierAdvance: dec(supplierAdvance),
      inventoryValueAtCost: dec(inventoryValue),
      giftCardLiability: dec(giftCardLiability),
      giftCardCount: giftCardAgg._count._all,
      walletLiability: dec(walletLiability),
      walletCustomerCount: walletAgg._count._all,
      storedValueLiability: dec(storedValueLiability),
      netPosition: dec(netPosition),
      formula:
        'netPosition = cash + bank + receivables + supplier advance + inventory at cost − payables − stored-value liability (gift cards + wallets)',
    };
  }

  // ---------------------------------------------------------- day closing
  /** Resolve the branch a closing belongs to: explicit (access-checked)
   * or the main/first accessible active branch. */
  private async closingBranch(user: AuthenticatedUser, branchId?: string) {
    const db = this.tenant(user);
    if (branchId) {
      await this.branchAccess.assertBranchAccess(user, branchId);
      const branch = await db.branch.findFirst({
        where: { id: branchId, deletedAt: null },
        select: { id: true, name: true, code: true },
      });
      if (!branch) throw new NotFoundException('Branch not found');
      return branch;
    }
    const allowed = await this.branchAccess.allowedBranchIds(user);
    const branch = await db.branch.findFirst({
      where: {
        deletedAt: null,
        isActive: true,
        ...(allowed === null ? {} : { id: { in: allowed } }),
      },
      orderBy: [{ isMain: 'desc' }, { createdAt: 'asc' }],
      select: { id: true, name: true, code: true },
    });
    if (!branch) throw new UnprocessableEntityException('No active branch to close the day for');
    return branch;
  }

  /**
   * Day-closing figures for one Dhaka date + branch, integer poisha.
   * expectedCash = opening + cashSales + cashDueCollections + otherCashIn
   *   - cashExpenses - cashRefunds - cashPayouts
   * Cash movements come from real Payment rows (attributed via
   * sale/purchase/expense branch; unattributed baki collections and
   * supplier payouts count toward the drawer being closed, matching how
   * a single-counter shop physically holds that cash) plus POSTED cash
   * expenses/income without a Payment row (salary expenses carry one —
   * counted there, never twice; same rule as the cashbook).
   * card/mobile/bank totals are net received (IN - OUT) that day.
   */
  private async dayClosingFigures(
    user: AuthenticatedUser,
    date: string,
    branchId: string,
    openingPoisha: number,
  ) {
    const db = this.tenant(user);
    const start = dhakaDayStartUtc(date);
    const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
    const at = { gte: start, lt: end };
    const [payments, cashExpenses, expensesAgg, cashIncome, salesAgg] = await Promise.all([
      db.payment.findMany({
        where: { paidAt: at },
        select: {
          direction: true,
          method: true,
          amount: true,
          saleId: true,
          customerId: true,
          sale: { select: { branchId: true } },
          purchase: { select: { branchId: true } },
          expense: { select: { branchId: true } },
          giftCard: { select: { branchId: true } },
          delivery: { select: { branchId: true } },
          rentInvoice: {
            select: {
              lease: {
                select: {
                  unit: { select: { property: { select: { branchId: true } } } },
                },
              },
            },
          },
          rentalDepositTransaction: {
            select: {
              lease: {
                select: {
                  unit: { select: { property: { select: { branchId: true } } } },
                },
              },
            },
          },
        },
      }),
      db.expense.findMany({
        where: {
          status: 'POSTED',
          deletedAt: null,
          paymentMethod: 'CASH',
          payments: { none: {} },
          expenseDate: at,
          OR: [{ branchId }, { branchId: null }],
        },
        select: { amount: true },
      }),
      db.expense.aggregate({
        where: {
          status: 'POSTED',
          deletedAt: null,
          expenseDate: at,
          OR: [{ branchId }, { branchId: null }],
        },
        _sum: { amount: true },
      }),
      db.incomeEntry.findMany({
        where: {
          status: 'POSTED',
          method: 'CASH',
          incomeDate: at,
          OR: [{ branchId }, { branchId: null }],
        },
        select: { amount: true },
      }),
      db.sale.aggregate({
        where: {
          branchId,
          deletedAt: null,
          status: { in: ['COMPLETED', 'PARTIALLY_RETURNED'] },
          soldAt: at,
        },
        _sum: { totalAmount: true },
        _count: { _all: true },
      }),
    ]);

    let cashSales = 0;
    let cashDueCollections = 0;
    let otherCashIn = 0;
    let cashRefunds = 0;
    let cashPayouts = 0;
    let cardTotal = 0;
    let mobileTotal = 0;
    let bankTotal = 0;
    for (const p of payments) {
      const attributed =
        p.sale?.branchId ??
        p.purchase?.branchId ??
        p.expense?.branchId ??
        p.giftCard?.branchId ??
        p.delivery?.branchId ??
        p.rentInvoice?.lease.unit.property.branchId ??
        p.rentalDepositTransaction?.lease.unit.property.branchId ??
        null;
      if (attributed !== null && attributed !== branchId) continue;
      const amount = poishaOf(p.amount);
      const signed = p.direction === 'IN' ? amount : -amount;
      if (p.method === 'CARD') cardTotal += signed;
      else if (p.method === 'BKASH' || p.method === 'NAGAD' || p.method === 'ROCKET')
        mobileTotal += signed;
      else if (p.method === 'BANK') bankTotal += signed;
      else if (p.method === 'CASH') {
        if (p.direction === 'IN') {
          if (p.saleId) cashSales += amount;
          else if (p.customerId) cashDueCollections += amount;
          else otherCashIn += amount;
        } else if (p.saleId) cashRefunds += amount;
        else cashPayouts += amount;
      }
      // CREDIT tenders are baki, not drawer money — excluded everywhere.
    }
    const cashExpenseTotal = cashExpenses.reduce((sum, e) => sum + poishaOf(e.amount), 0);
    otherCashIn += cashIncome.reduce((sum, e) => sum + poishaOf(e.amount), 0);
    const expectedCash =
      openingPoisha +
      cashSales +
      cashDueCollections +
      otherCashIn -
      cashExpenseTotal -
      cashRefunds -
      cashPayouts;
    return {
      openingCash: openingPoisha,
      expectedCash,
      cashSales,
      cashDueCollections,
      otherCashIn,
      cashExpenses: cashExpenseTotal,
      cashRefunds,
      cashPayouts,
      cardTotal,
      mobileTotal,
      bankTotal,
      totalSales: poishaOf(salesAgg._sum.totalAmount ?? 0),
      orders: salesAgg._count._all,
      expenses: poishaOf(expensesAgg._sum.amount ?? 0),
    };
  }

  private serializeDayClosing(row: Row) {
    const money = (v: unknown) => dec(poishaOf(v));
    return {
      id: row.id,
      branchId: row.branchId,
      branch: row.branch
        ? { id: row.branch.id, name: row.branch.name, code: row.branch.code }
        : null,
      businessDate: row.businessDate.toISOString().slice(0, 10),
      openingCash: money(row.openingCash),
      expectedCash: money(row.expectedCash),
      countedCash: money(row.countedCash),
      difference: money(row.difference),
      cashSales: money(row.cashSales),
      cashDueCollections: money(row.cashDueCollections),
      otherCashIn: money(row.otherCashIn),
      cashExpenses: money(row.cashExpenses),
      cashRefunds: money(row.cashRefunds),
      cashPayouts: money(row.cashPayouts),
      cardTotal: money(row.cardTotal),
      mobileTotal: money(row.mobileTotal),
      bankTotal: money(row.bankTotal),
      totalSales: money(row.totalSales),
      orders: row.orders,
      expenses: money(row.expenses),
      note: row.note,
      closedBy: row.closedBy
        ? { id: row.closedBy.id, name: row.closedBy.user?.fullName ?? null }
        : null,
      closedAt: row.closedAt,
    };
  }

  private dayClosingInclude = {
    branch: { select: { id: true, name: true, code: true } },
    closedBy: { select: { id: true, user: { select: { fullName: true } } } },
  } as const;

  async dayClosingPreview(user: AuthenticatedUser, query: DayClosingPreviewQueryDto) {
    const date = query.date ?? dhakaToday();
    assertValidDhakaDate(date);
    const branch = await this.closingBranch(user, query.branchId);
    const db = this.tenant(user);
    const existing = await db.dayClosing.findFirst({
      where: { branchId: branch.id, businessDate: dhakaDateOnly(date) },
      include: this.dayClosingInclude,
    });
    let openingPoisha: number;
    let openingSource: 'input' | 'previousClosing' | 'zero';
    if (query.openingCash !== undefined) {
      openingPoisha = poishaOf(query.openingCash);
      openingSource = 'input';
    } else {
      const previous = await db.dayClosing.findFirst({
        where: { branchId: branch.id, businessDate: { lt: dhakaDateOnly(date) } },
        orderBy: { businessDate: 'desc' },
        select: { countedCash: true },
      });
      openingPoisha = previous ? poishaOf(previous.countedCash) : 0;
      openingSource = previous ? 'previousClosing' : 'zero';
    }
    const figures = await this.dayClosingFigures(user, date, branch.id, openingPoisha);
    const money = (v: number) => dec(v);
    return {
      date,
      timezone: 'Asia/Dhaka',
      branch,
      openingSource,
      openingCash: money(figures.openingCash),
      expectedCash: money(figures.expectedCash),
      cashSales: money(figures.cashSales),
      cashDueCollections: money(figures.cashDueCollections),
      otherCashIn: money(figures.otherCashIn),
      cashExpenses: money(figures.cashExpenses),
      cashRefunds: money(figures.cashRefunds),
      cashPayouts: money(figures.cashPayouts),
      cardTotal: money(figures.cardTotal),
      mobileTotal: money(figures.mobileTotal),
      bankTotal: money(figures.bankTotal),
      totalSales: money(figures.totalSales),
      orders: figures.orders,
      expenses: money(figures.expenses),
      existingClosing: existing ? this.serializeDayClosing(existing) : null,
    };
  }

  async closeDay(user: AuthenticatedUser, dto: CloseDayDto) {
    const date = dto.date ?? dhakaToday();
    assertValidDhakaDate(date);
    if (date > dhakaToday()) {
      throw new UnprocessableEntityException('Cannot close a future date');
    }
    const branch = await this.closingBranch(user, dto.branchId);
    const openingPoisha = poishaOf(dto.openingCash);
    const countedPoisha = poishaOf(dto.countedCash);
    // Recompute server-side at close time; client figures never trusted.
    const figures = await this.dayClosingFigures(user, date, branch.id, openingPoisha);
    const db = this.tenant(user);
    let created: Row;
    try {
      created = await db.dayClosing.create({
        data: {
          tenantId: user.tenantId,
          branchId: branch.id,
          businessDate: dhakaDateOnly(date),
          openingCash: dec(figures.openingCash),
          expectedCash: dec(figures.expectedCash),
          countedCash: dec(countedPoisha),
          difference: dec(countedPoisha - figures.expectedCash),
          cashSales: dec(figures.cashSales),
          cashDueCollections: dec(figures.cashDueCollections),
          otherCashIn: dec(figures.otherCashIn),
          cashExpenses: dec(figures.cashExpenses),
          cashRefunds: dec(figures.cashRefunds),
          cashPayouts: dec(figures.cashPayouts),
          cardTotal: dec(figures.cardTotal),
          mobileTotal: dec(figures.mobileTotal),
          bankTotal: dec(figures.bankTotal),
          totalSales: dec(figures.totalSales),
          orders: figures.orders,
          expenses: dec(figures.expenses),
          note: dto.note?.trim() || null,
          closedByMembershipId: user.membershipId,
          closedAt: new Date(),
        },
        include: this.dayClosingInclude,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException(
          `Day ${date} is already closed for this branch — reopen it first to close again`,
        );
      }
      throw error;
    }
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'accounting.dayClosing.close',
      entityType: 'DayClosing',
      entityId: created.id,
      metadata: {
        date,
        branchId: branch.id,
        expectedCash: dec(figures.expectedCash),
        countedCash: dec(countedPoisha),
        difference: dec(countedPoisha - figures.expectedCash),
      },
    });
    return this.serializeDayClosing(created);
  }

  async listDayClosings(user: AuthenticatedUser, query: ListDayClosingsQueryDto) {
    const db = this.tenant(user);
    let branchId: string | undefined;
    if (query.branchId) {
      branchId = (await this.closingBranch(user, query.branchId)).id;
    }
    const allowed = await this.branchAccess.allowedBranchIds(user);
    const rows = await db.dayClosing.findMany({
      where: {
        ...(branchId ? { branchId } : {}),
        ...(!branchId && allowed !== null ? { branchId: { in: allowed } } : {}),
      },
      include: this.dayClosingInclude,
      orderBy: [{ businessDate: 'desc' }, { closedAt: 'desc' }],
      take: query.limit ?? 30,
    });
    return { items: rows.map((r) => this.serializeDayClosing(r)) };
  }

  /** Reopen = delete the closing snapshot (owner/accountant permission at
   * the controller) so the day can be closed again with a fresh count. */
  async reopenDayClosing(user: AuthenticatedUser, id: string) {
    const db = this.tenant(user);
    const existing = await db.dayClosing.findFirst({ where: { id } });
    if (!existing) throw new NotFoundException('Day closing not found');
    await this.branchAccess.assertBranchAccess(user, existing.branchId);
    const deleted = await db.dayClosing.deleteMany({ where: { id } });
    if (deleted.count === 0) throw new NotFoundException('Day closing not found');
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'accounting.dayClosing.reopen',
      entityType: 'DayClosing',
      entityId: id,
      metadata: {
        date: existing.businessDate.toISOString().slice(0, 10),
        branchId: existing.branchId,
        countedCash: dec(poishaOf(existing.countedCash)),
        difference: dec(poishaOf(existing.difference)),
      },
    });
    return { reopened: true, id };
  }

  // ------------------------------------------------------------ activity log
  async activityLogs(user: AuthenticatedUser, query: ActivityLogsQueryDto) {
    const db = this.tenant(user);
    let actorUserId: string | undefined;
    if (query.actorMembershipId) {
      const membership = await db.membership.findFirst({
        where: { id: query.actorMembershipId },
        select: { userId: true },
      });
      if (!membership) throw new NotFoundException('Membership not found');
      actorUserId = membership.userId;
    }
    const range = query.from || query.to ? resolveDhakaRange(query.from, query.to) : null;
    const where: Row = {
      ...(actorUserId ? { actorUserId } : {}),
      ...(query.actionPrefix ? { action: { startsWith: query.actionPrefix } } : {}),
      ...(range ? { createdAt: { gte: range.start, lt: range.end } } : {}),
    };
    const [items, total] = await Promise.all([
      db.auditLog.findMany({
        where,
        include: { actor: { select: { id: true, fullName: true, email: true } } },
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      db.auditLog.count({ where }),
    ]);
    return { items, total, page: query.page, pageSize: query.pageSize };
  }
}

function saleWhereBranch(scope: Scope): Row {
  if (scope.kind === 'one') return { branchId: scope.id };
  if (scope.kind === 'list') return { branchId: { in: scope.ids } };
  return {};
}
