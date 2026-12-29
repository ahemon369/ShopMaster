import {
  BadRequestException,
  Controller,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@shopmaster/db';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, Min } from 'class-validator';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { CurrentUser, RequirePermissions } from '../../common/auth/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/auth/guards';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Phase 6 dashboard analytics. Every number is aggregated live from
 * PostgreSQL for the caller's tenant (JWT) — no demo/hardcoded statistics;
 * an empty shop honestly reports zeros.
 *
 * Metric definitions (also in README "Phase 6"):
 * - totalSales    = SUM(Sale.subtotal)     — gross merchandise value
 * - totalRevenue  = SUM(Sale.totalAmount)  — net of discount, incl. tax
 * - collected     = customer Payment IN (sale/baki) − sale-linked Payment
 *                   OUT (return refunds + void reversals) — net cash kept
 *                   from customers; supplier refunds / salary reversals
 *                   are not customer collections and never inflate it
 * - totalExpenses = SUM(Expense.amount)
 * - netProfit     = totalRevenue − COGS − totalExpenses, where
 *                   COGS = SUM(SaleItem.quantity × SaleItem.costPrice)
 * Sales counted: status COMPLETED or PARTIALLY_RETURNED, not soft-deleted.
 * DRAFT / CANCELLED / fully RETURNED sales are excluded everywhere.
 *
 * Dates are Asia/Dhaka business days (UTC+6, no DST) converted to UTC
 * instants for queries. Money is returned as taka strings with 2dp
 * (e.g. "1234.50"); counts are numbers.
 */

const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
export const DASHBOARD_PRESETS = ['today', 'yesterday', 'last7', 'last30', 'custom'] as const;
export type DashboardPreset = (typeof DASHBOARD_PRESETS)[number];

export class DashboardQueryDto {
  @ApiPropertyOptional({ enum: DASHBOARD_PRESETS, default: 'today' })
  @IsOptional()
  @IsIn(DASHBOARD_PRESETS)
  preset: DashboardPreset = 'today';

  @ApiPropertyOptional({ example: '2026-12-01', description: 'Custom range start (Dhaka date)' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-24', description: 'Custom range end, inclusive' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to?: string;

  @ApiPropertyOptional({
    description:
      "Limit to one branch (must be allowed for the caller); omit or 'all' for all allowed branches",
  })
  @IsOptional()
  @IsString()
  branchId?: string;
}

export class DashboardLimitQueryDto extends DashboardQueryDto {
  @ApiPropertyOptional({ default: 5, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit = 5;
}

interface ResolvedRange {
  preset: DashboardPreset;
  /** Inclusive Dhaka dates, YYYY-MM-DD. */
  from: string;
  to: string;
  /** UTC instants: [start, end). */
  start: Date;
  end: Date;
  days: number;
}

type BranchScope = { kind: 'all' } | { kind: 'list'; ids: string[] } | { kind: 'one'; id: string };

/** UTC wall-clock string for raw SQL: timestamp columns store UTC, but the
 * DB session timezone would shift a bound Date param — pass text instead. */
const utcWall = (d: Date): string => d.toISOString().slice(0, 19).replace('T', ' ');

const money = (v: Prisma.Decimal | null | undefined): string =>
  (v ?? new Prisma.Decimal(0)).toFixed(2);
const dec = (v: Prisma.Decimal | null | undefined): Prisma.Decimal => v ?? new Prisma.Decimal(0);

function dhakaDateString(instant: Date): string {
  return new Date(instant.getTime() + DHAKA_OFFSET_MS).toISOString().slice(0, 10);
}

/** UTC instant of Dhaka midnight at the start of a YYYY-MM-DD Dhaka date. */
function dhakaDayStartUtc(date: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!) - DHAKA_OFFSET_MS);
}

function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}

export function resolveRange(query: DashboardQueryDto, now = new Date()): ResolvedRange {
  const today = dhakaDateString(now);
  let from: string;
  let to: string;
  switch (query.preset) {
    case 'today':
      from = to = today;
      break;
    case 'yesterday':
      from = to = addDays(today, -1);
      break;
    case 'last7':
      from = addDays(today, -6);
      to = today;
      break;
    case 'last30':
      from = addDays(today, -29);
      to = today;
      break;
    case 'custom': {
      if (!query.from || !query.to) {
        throw new BadRequestException('Custom range requires both from and to (YYYY-MM-DD)');
      }
      // Reject impossible dates like 2026-02-31 (round-trip check).
      for (const value of [query.from, query.to]) {
        if (dhakaDateString(dhakaDayStartUtc(value)) !== value) {
          throw new BadRequestException(`Invalid date: ${value}`);
        }
      }
      from = query.from;
      to = query.to;
      break;
    }
    default:
      throw new BadRequestException(`Unknown preset: ${String(query.preset)}`);
  }
  if (from > to) throw new BadRequestException('from must be on or before to');
  const start = dhakaDayStartUtc(from);
  const end = new Date(dhakaDayStartUtc(to).getTime() + DAY_MS);
  const days = Math.round((end.getTime() - start.getTime()) / DAY_MS);
  if (days > 366) throw new BadRequestException('Date range must not exceed 366 days');
  return { preset: query.preset, from, to, start, end, days };
}

function previousRange(range: ResolvedRange): ResolvedRange {
  const end = range.start;
  const start = new Date(end.getTime() - range.days * DAY_MS);
  return {
    preset: range.preset,
    from: dhakaDateString(start),
    to: addDays(range.from, -1),
    start,
    end,
    days: range.days,
  };
}

const deltaPct = (current: Prisma.Decimal, previous: Prisma.Decimal): number | null => {
  if (previous.isZero()) return null;
  return Math.round(current.minus(previous).div(previous.abs()).mul(1000).toNumber()) / 10;
};

@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccess: BranchAccessService,
  ) {}

  private tenant(user: AuthenticatedUser) {
    return this.prisma.tenant(user.tenantId);
  }

  /**
   * Branch scope: explicit branch (validated) else caller's allowed set.
   * 'all' (and empty) is the explicit all-branches selector — aggregates
   * across every branch the caller may access, tenant-scoped. It must
   * never be treated as a branch id (that 404'd the dashboard).
   */
  private async scope(user: AuthenticatedUser, branchId?: string): Promise<BranchScope> {
    if (branchId && branchId !== 'all') {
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

  private branchWhere(scope: BranchScope): { branchId?: string | { in: string[] } } {
    if (scope.kind === 'one') return { branchId: scope.id };
    if (scope.kind === 'list') return { branchId: { in: scope.ids } };
    return {};
  }

  private saleWhere(range: ResolvedRange, scope: BranchScope): Prisma.SaleWhereInput {
    return {
      status: { in: ['COMPLETED', 'PARTIALLY_RETURNED'] },
      deletedAt: null,
      soldAt: { gte: range.start, lt: range.end },
      ...this.branchWhere(scope),
    };
  }

  private expenseWhere(range: ResolvedRange, scope: BranchScope): Prisma.ExpenseWhereInput {
    // Branch-less expenses are shop overhead: included in all-branches and
    // restricted-list views, excluded when one branch is singled out.
    const branch =
      scope.kind === 'one'
        ? { branchId: scope.id }
        : scope.kind === 'list'
          ? { OR: [{ branchId: { in: scope.ids } }, { branchId: null }] }
          : {};
    return {
      deletedAt: null,
      // Phase 10: voided expenses never count (P&L reconciliation).
      status: 'POSTED',
      expenseDate: { gte: range.start, lt: range.end },
      ...branch,
    };
  }

  /**
   * Payments carry no branchId column; attribution goes through the linked
   * sale / purchase / expense. Payments with no branch attribution at all
   * (baki collections, supplier payouts on branch-less purchases, salary)
   * are shop-level money: like branch-less overhead expenses and the
   * day-closing drawer rule, they count in a single-branch view too —
   * otherwise All-branches and the only branch disagree (2026-12-29:
   * Paid out ৳958 all vs ৳858 main, gap = ৳100 supplier payment).
   */
  private paymentBranchWhere(scope: BranchScope): Prisma.PaymentWhereInput {
    if (scope.kind === 'all') return {};
    const ids = scope.kind === 'one' ? [scope.id] : scope.ids;
    return {
      OR: [
        { sale: { branchId: { in: ids } } },
        { purchase: { branchId: { in: ids } } },
        { expense: { branchId: { in: ids } } },
        // Gift-card issue/void money attributes to the selling branch.
        { giftCard: { branchId: { in: ids } } },
        { giftCard: { branchId: null } },
        // COD money attributes to the delivery branch.
        { delivery: { branchId: { in: ids } } },
        { saleId: null, purchaseId: null, expenseId: null, giftCardId: null, deliveryId: null },
        { purchase: { branchId: null } },
        { expense: { branchId: null } },
      ],
    };
  }

  private paymentWhere(
    range: ResolvedRange,
    scope: BranchScope,
    direction: 'IN' | 'OUT',
  ): Prisma.PaymentWhereInput {
    return {
      direction,
      paidAt: { gte: range.start, lt: range.end },
      ...this.paymentBranchWhere(scope),
    };
  }

  /** Customer money in: sale tenders + baki/kisti collections. */
  private collectedInWhere(range: ResolvedRange, scope: BranchScope): Prisma.PaymentWhereInput {
    return {
      direction: 'IN',
      paidAt: { gte: range.start, lt: range.end },
      AND: [
        this.paymentBranchWhere(scope),
        { OR: [{ saleId: { not: null } }, { customerId: { not: null } }] },
      ],
    };
  }

  /** Customer money back out: return refunds + void reversals (sale-linked). */
  private refundOutWhere(range: ResolvedRange, scope: BranchScope): Prisma.PaymentWhereInput {
    return { ...this.paymentWhere(range, scope, 'OUT'), saleId: { not: null } };
  }

  private rangeMeta(range: ResolvedRange, scope: BranchScope) {
    return {
      preset: range.preset,
      from: range.from,
      to: range.to,
      timezone: 'Asia/Dhaka',
      startUtc: range.start.toISOString(),
      endUtc: range.end.toISOString(),
      branchId: scope.kind === 'one' ? scope.id : null,
    };
  }

  private async aggregates(user: AuthenticatedUser, range: ResolvedRange, scope: BranchScope) {
    const db = this.tenant(user);
    const branchSql =
      scope.kind === 'one'
        ? Prisma.sql`AND s."branchId" = ${scope.id}`
        : scope.kind === 'list'
          ? Prisma.sql`AND s."branchId" IN (${Prisma.join(scope.ids.length ? scope.ids : [''])})`
          : Prisma.empty;
    const [sales, collectedIn, refundsOut, expenses, cogsRows] = await Promise.all([
      db.sale.aggregate({
        where: this.saleWhere(range, scope),
        _sum: { subtotal: true, totalAmount: true },
        _count: { _all: true },
      }),
      db.payment.aggregate({
        where: this.collectedInWhere(range, scope),
        _sum: { amount: true },
      }),
      db.payment.aggregate({
        where: this.refundOutWhere(range, scope),
        _sum: { amount: true },
      }),
      db.expense.aggregate({
        where: this.expenseWhere(range, scope),
        _sum: { amount: true },
      }),
      this.prisma.db.$queryRaw<{ cogs: Prisma.Decimal | null }[]>`
        SELECT COALESCE(SUM(COALESCE(si."costTotalPoisha" / 100.0, si."quantity" * si."costPrice")), 0) AS cogs
        FROM "SaleItem" si
        JOIN "Sale" s ON s."id" = si."saleId"
        WHERE si."tenantId" = ${user.tenantId}
          AND s."status" IN ('COMPLETED', 'PARTIALLY_RETURNED')
          AND s."deletedAt" IS NULL
          AND s."soldAt" >= ${utcWall(range.start)}::timestamp AND s."soldAt" < ${utcWall(range.end)}::timestamp
          ${branchSql}`,
    ]);
    const totalSales = dec(sales._sum.subtotal);
    const totalRevenue = dec(sales._sum.totalAmount);
    const totalExpenses = dec(expenses._sum.amount);
    const cogs = dec(cogsRows[0]?.cogs);
    return {
      totalSales,
      totalRevenue,
      collectedAmount: dec(collectedIn._sum.amount).minus(dec(refundsOut._sum.amount)),
      totalExpenses,
      cogs,
      netProfit: totalRevenue.minus(cogs).minus(totalExpenses),
      totalOrders: sales._count._all,
    };
  }

  async summary(user: AuthenticatedUser, query: DashboardQueryDto) {
    const range = resolveRange(query);
    const scope = await this.scope(user, query.branchId);
    const db = this.tenant(user);
    const [current, previous, totalProducts, lowStock] = await Promise.all([
      this.aggregates(user, range, scope),
      this.aggregates(user, previousRange(range), scope),
      db.product.count({ where: { isActive: true, deletedAt: null } }),
      this.lowStockRows(user, scope, 0),
    ]);
    // Phase 15 audit: profit/COGS/expense figures require accounting or
    // profit-report permission; dashboard.view alone (cashier/employee)
    // must not expose margins. Nulls, not zeros (honest absence).
    const canSeeProfit =
      user.permissions.includes('accounting.view' as never) ||
      user.permissions.includes('report.profit.view' as never);
    return {
      range: this.rangeMeta(range, scope),
      metrics: {
        totalSales: money(current.totalSales),
        totalRevenue: money(current.totalRevenue),
        collectedAmount: money(current.collectedAmount),
        totalExpenses: canSeeProfit ? money(current.totalExpenses) : null,
        cogs: canSeeProfit ? money(current.cogs) : null,
        netProfit: canSeeProfit ? money(current.netProfit) : null,
        totalOrders: current.totalOrders,
        totalProducts,
        lowStockCount: lowStock.count,
      },
      /** % change vs the immediately preceding period of equal length. */
      deltas: {
        totalSales: deltaPct(current.totalSales, previous.totalSales),
        totalRevenue: deltaPct(current.totalRevenue, previous.totalRevenue),
        totalExpenses: canSeeProfit
          ? deltaPct(current.totalExpenses, previous.totalExpenses)
          : null,
        netProfit: canSeeProfit ? deltaPct(current.netProfit, previous.netProfit) : null,
        totalOrders: deltaPct(
          new Prisma.Decimal(current.totalOrders),
          new Prisma.Decimal(previous.totalOrders),
        ),
      },
    };
  }

  async salesAnalytics(user: AuthenticatedUser, query: DashboardQueryDto) {
    const range = resolveRange(query);
    const scope = await this.scope(user, query.branchId);
    const saleBranch =
      scope.kind === 'one'
        ? Prisma.sql`AND "branchId" = ${scope.id}`
        : scope.kind === 'list'
          ? Prisma.sql`AND "branchId" IN (${Prisma.join(scope.ids.length ? scope.ids : [''])})`
          : Prisma.empty;
    const expenseBranch =
      scope.kind === 'one'
        ? Prisma.sql`AND "branchId" = ${scope.id}`
        : scope.kind === 'list'
          ? Prisma.sql`AND ("branchId" IN (${Prisma.join(scope.ids.length ? scope.ids : [''])}) OR "branchId" IS NULL)`
          : Prisma.empty;
    const [saleRows, expenseRows] = await Promise.all([
      this.prisma.db.$queryRaw<
        { day: string; sales: Prisma.Decimal; revenue: Prisma.Decimal; orders: bigint }[]
      >`
        SELECT to_char(("soldAt" + interval '6 hours')::date, 'YYYY-MM-DD') AS day,
               COALESCE(SUM("subtotal"), 0) AS sales,
               COALESCE(SUM("totalAmount"), 0) AS revenue,
               COUNT(*) AS orders
        FROM "Sale"
        WHERE "tenantId" = ${user.tenantId}
          AND "status" IN ('COMPLETED', 'PARTIALLY_RETURNED')
          AND "deletedAt" IS NULL
          AND "soldAt" >= ${utcWall(range.start)}::timestamp AND "soldAt" < ${utcWall(range.end)}::timestamp
          ${saleBranch}
        GROUP BY day`,
      this.prisma.db.$queryRaw<{ day: string; expenses: Prisma.Decimal }[]>`
        SELECT to_char(("expenseDate" + interval '6 hours')::date, 'YYYY-MM-DD') AS day,
               COALESCE(SUM("amount"), 0) AS expenses
        FROM "Expense"
        WHERE "tenantId" = ${user.tenantId}
          AND "deletedAt" IS NULL
          AND "status" = 'POSTED'
          AND "expenseDate" >= ${utcWall(range.start)}::timestamp AND "expenseDate" < ${utcWall(range.end)}::timestamp
          ${expenseBranch}
        GROUP BY day`,
    ]);
    const byDay = new Map<
      string,
      { sales: Prisma.Decimal; revenue: Prisma.Decimal; orders: number; expenses: Prisma.Decimal }
    >();
    for (const row of saleRows) {
      byDay.set(row.day, {
        sales: dec(row.sales),
        revenue: dec(row.revenue),
        orders: Number(row.orders),
        expenses: new Prisma.Decimal(0),
      });
    }
    for (const row of expenseRows) {
      const entry = byDay.get(row.day) ?? {
        sales: new Prisma.Decimal(0),
        revenue: new Prisma.Decimal(0),
        orders: 0,
        expenses: new Prisma.Decimal(0),
      };
      entry.expenses = dec(row.expenses);
      byDay.set(row.day, entry);
    }
    // Zero-filled daily series; ranges over 62 days are bucketed into
    // consecutive 7-day buckets starting at `from` (label = bucket start).
    const weekly = range.days > 62;
    const points: {
      date: string;
      salesTotal: string;
      revenueTotal: string;
      orders: number;
      expenses: string;
    }[] = [];
    for (let offset = 0; offset < range.days; offset += weekly ? 7 : 1) {
      const bucketDays = weekly ? Math.min(7, range.days - offset) : 1;
      let sales = new Prisma.Decimal(0);
      let revenue = new Prisma.Decimal(0);
      let expenses = new Prisma.Decimal(0);
      let orders = 0;
      for (let i = 0; i < bucketDays; i += 1) {
        const entry = byDay.get(addDays(range.from, offset + i));
        if (!entry) continue;
        sales = sales.plus(entry.sales);
        revenue = revenue.plus(entry.revenue);
        expenses = expenses.plus(entry.expenses);
        orders += entry.orders;
      }
      points.push({
        date: addDays(range.from, offset),
        salesTotal: money(sales),
        revenueTotal: money(revenue),
        orders,
        expenses: money(expenses),
      });
    }
    return { range: this.rangeMeta(range, scope), bucket: weekly ? 'week' : 'day', points };
  }

  async topProducts(user: AuthenticatedUser, query: DashboardLimitQueryDto) {
    const range = resolveRange(query);
    const scope = await this.scope(user, query.branchId);
    const db = this.tenant(user);
    const grouped = await db.saleItem.groupBy({
      by: ['productId'],
      where: { sale: this.saleWhere(range, scope) },
      _sum: { quantity: true, lineTotal: true },
      orderBy: { _sum: { quantity: 'desc' } },
      take: query.limit,
    });
    const products = await db.product.findMany({
      where: { id: { in: grouped.map((g) => g.productId) } },
      select: { id: true, name: true, sku: true, unit: { select: { shortCode: true } } },
    });
    const byId = new Map(products.map((p) => [p.id, p]));
    return {
      range: this.rangeMeta(range, scope),
      items: grouped.map((g) => ({
        productId: g.productId,
        name: byId.get(g.productId)?.name ?? 'Unknown product',
        sku: byId.get(g.productId)?.sku ?? null,
        unitShortCode: byId.get(g.productId)?.unit.shortCode ?? null,
        quantitySold: g._sum.quantity ?? 0,
        revenue: money(g._sum.lineTotal),
      })),
    };
  }

  async paymentStatistics(user: AuthenticatedUser, query: DashboardQueryDto) {
    const range = resolveRange(query);
    const scope = await this.scope(user, query.branchId);
    const db = this.tenant(user);
    const [grouped, refundGrouped, out] = await Promise.all([
      db.payment.groupBy({
        by: ['method'],
        where: this.collectedInWhere(range, scope),
        _sum: { amount: true },
        _count: { _all: true },
      }),
      db.payment.groupBy({
        by: ['method'],
        where: this.refundOutWhere(range, scope),
        _sum: { amount: true },
      }),
      db.payment.aggregate({
        where: this.paymentWhere(range, scope, 'OUT'),
        _sum: { amount: true },
        _count: { _all: true },
      }),
    ]);
    // Net received per method (customer IN − sale refunds OUT), so the
    // donut total reconciles with summary collectedAmount.
    const netByMethod = new Map<string, Prisma.Decimal>();
    for (const g of grouped) netByMethod.set(g.method, dec(g._sum.amount));
    for (const g of refundGrouped) {
      netByMethod.set(
        g.method,
        (netByMethod.get(g.method) ?? new Prisma.Decimal(0)).minus(dec(g._sum.amount)),
      );
    }
    const totalIn = [...netByMethod.values()].reduce(
      (acc, v) => acc.plus(v),
      new Prisma.Decimal(0),
    );
    const methods = ['CASH', 'BKASH', 'NAGAD', 'ROCKET', 'CARD', 'BANK', 'CREDIT'] as const;
    return {
      range: this.rangeMeta(range, scope),
      totalIn: money(totalIn),
      totalOut: money(out._sum.amount),
      outCount: out._count._all,
      items: methods.map((method) => {
        const row = grouped.find((g) => g.method === method);
        const amount = netByMethod.get(method) ?? new Prisma.Decimal(0);
        return {
          method,
          amount: money(amount),
          count: row?._count._all ?? 0,
          sharePercent: totalIn.lessThanOrEqualTo(0)
            ? 0
            : Math.round(amount.div(totalIn).mul(1000).toNumber()) / 10,
        };
      }),
    };
  }

  async recentTransactions(user: AuthenticatedUser, query: DashboardLimitQueryDto) {
    const range = resolveRange(query);
    const scope = await this.scope(user, query.branchId);
    const db = this.tenant(user);
    const limit = query.limit;
    const [sales, payments, expenses] = await Promise.all([
      db.sale.findMany({
        where: this.saleWhere(range, scope),
        orderBy: { soldAt: 'desc' },
        take: limit,
        select: {
          id: true,
          invoiceNo: true,
          totalAmount: true,
          paymentStatus: true,
          soldAt: true,
          branch: { select: { id: true, name: true } },
          customer: { select: { name: true } },
        },
      }),
      db.payment.findMany({
        where: {
          paidAt: { gte: range.start, lt: range.end },
          ...this.paymentBranchWhere(scope),
        },
        orderBy: { paidAt: 'desc' },
        take: limit,
        select: {
          id: true,
          direction: true,
          method: true,
          amount: true,
          reference: true,
          paidAt: true,
          sale: { select: { invoiceNo: true, branch: { select: { id: true, name: true } } } },
          purchase: { select: { branch: { select: { id: true, name: true } } } },
          expense: { select: { branch: { select: { id: true, name: true } } } },
        },
      }),
      db.expense.findMany({
        where: this.expenseWhere(range, scope),
        orderBy: { expenseDate: 'desc' },
        take: limit,
        select: {
          id: true,
          title: true,
          category: true,
          amount: true,
          expenseDate: true,
          branch: { select: { id: true, name: true } },
        },
      }),
    ]);
    const items = [
      ...sales.map((s) => ({
        id: s.id,
        type: 'SALE' as const,
        label: `Sale ${s.invoiceNo}${s.customer ? ` · ${s.customer.name}` : ''}`,
        amount: money(s.totalAmount),
        at: s.soldAt.toISOString(),
        branch: s.branch,
        meta: s.paymentStatus,
      })),
      ...payments.map((p) => ({
        id: p.id,
        type: p.direction === 'IN' ? ('PAYMENT_IN' as const) : ('PAYMENT_OUT' as const),
        label: `${p.direction === 'IN' ? 'Payment received' : 'Payment made'} · ${p.method}${p.sale ? ` · ${p.sale.invoiceNo}` : ''}`,
        amount: money(p.amount),
        at: p.paidAt.toISOString(),
        branch: p.sale?.branch ?? p.purchase?.branch ?? p.expense?.branch ?? null,
        meta: p.reference,
      })),
      ...expenses.map((e) => ({
        id: e.id,
        type: 'EXPENSE' as const,
        label: `Expense · ${e.title}`,
        amount: money(e.amount),
        at: e.expenseDate.toISOString(),
        branch: e.branch,
        meta: e.category,
      })),
    ]
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, limit);
    return { range: this.rangeMeta(range, scope), items };
  }

  /** Tracked products at/below reorder level, per allowed branch. */
  private async lowStockRows(user: AuthenticatedUser, scope: BranchScope, limit: number) {
    const db = this.tenant(user);
    let branchIds: string[];
    if (scope.kind === 'one') branchIds = [scope.id];
    else {
      const branches = await db.branch.findMany({
        where: {
          deletedAt: null,
          isActive: true,
          ...(scope.kind === 'list' ? { id: { in: scope.ids } } : {}),
        },
        select: { id: true },
      });
      branchIds = branches.map((b) => b.id);
    }
    if (branchIds.length === 0) return { count: 0, items: [] as LowStockItem[] };
    const branchList = Prisma.join(branchIds);
    const [countRows, rows] = await Promise.all([
      this.prisma.db.$queryRaw<{ count: bigint }[]>`
        SELECT COUNT(*) AS count
        FROM "Product" p
        CROSS JOIN "Branch" b
        LEFT JOIN "BranchStock" bs ON bs."branchId" = b."id" AND bs."productId" = p."id" AND bs."variantId" IS NULL
        WHERE p."tenantId" = ${user.tenantId} AND b."tenantId" = ${user.tenantId}
          AND b."id" IN (${branchList}) AND b."deletedAt" IS NULL
          AND p."isActive" = true AND p."deletedAt" IS NULL AND p."trackStock" = true
          AND COALESCE(bs."quantity", 0) <= p."reorderLevel"`,
      limit > 0
        ? this.prisma.db.$queryRaw<LowStockRow[]>`
            SELECT p."id" AS "productId", p."name", p."sku", p."reorderLevel",
                   b."id" AS "branchId", b."name" AS "branchName",
                   COALESCE(bs."quantity", 0) AS quantity
            FROM "Product" p
            CROSS JOIN "Branch" b
            LEFT JOIN "BranchStock" bs ON bs."branchId" = b."id" AND bs."productId" = p."id" AND bs."variantId" IS NULL
            WHERE p."tenantId" = ${user.tenantId} AND b."tenantId" = ${user.tenantId}
              AND b."id" IN (${branchList}) AND b."deletedAt" IS NULL
              AND p."isActive" = true AND p."deletedAt" IS NULL AND p."trackStock" = true
              AND COALESCE(bs."quantity", 0) <= p."reorderLevel"
            ORDER BY COALESCE(bs."quantity", 0) ASC, p."name" ASC
            LIMIT ${limit}`
        : Promise.resolve([] as LowStockRow[]),
    ]);
    return {
      count: Number(countRows[0]?.count ?? 0),
      items: rows.map((r) => ({
        productId: r.productId,
        name: r.name,
        sku: r.sku,
        reorderLevel: r.reorderLevel,
        quantity: r.quantity,
        branch: { id: r.branchId, name: r.branchName },
      })) as LowStockItem[],
    };
  }

  async lowStock(user: AuthenticatedUser, query: DashboardLimitQueryDto) {
    const scope = await this.scope(user, query.branchId);
    const { count, items } = await this.lowStockRows(user, scope, query.limit);
    return { branchId: scope.kind === 'one' ? scope.id : null, count, items };
  }
}

interface LowStockRow {
  productId: string;
  name: string;
  sku: string | null;
  reorderLevel: number;
  branchId: string;
  branchName: string;
  quantity: number;
}
type LowStockItem = Omit<LowStockRow, 'branchName'> & { branch: { id: string; name: string } };

@ApiTags('dashboard')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions('dashboard.view')
@Controller({ path: 'dashboard', version: '1' })
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get('summary')
  @ApiOperation({ summary: 'KPI summary for a Dhaka date range (real aggregates, no demo data)' })
  summary(@CurrentUser() user: AuthenticatedUser, @Query() query: DashboardQueryDto) {
    return this.dashboard.summary(user, query);
  }

  @Get('sales-analytics')
  @ApiOperation({ summary: 'Zero-filled daily sales/orders/expenses series (weekly if >62 days)' })
  salesAnalytics(@CurrentUser() user: AuthenticatedUser, @Query() query: DashboardQueryDto) {
    return this.dashboard.salesAnalytics(user, query);
  }

  @Get('top-products')
  @ApiOperation({ summary: 'Top selling products by quantity in range' })
  topProducts(@CurrentUser() user: AuthenticatedUser, @Query() query: DashboardLimitQueryDto) {
    return this.dashboard.topProducts(user, query);
  }

  @Get('payment-statistics')
  @ApiOperation({ summary: 'Payments received grouped by method, plus total paid out' })
  paymentStatistics(@CurrentUser() user: AuthenticatedUser, @Query() query: DashboardQueryDto) {
    return this.dashboard.paymentStatistics(user, query);
  }

  @Get('recent-transactions')
  @ApiOperation({ summary: 'Merged recent sales, payments and expenses in range' })
  recentTransactions(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: DashboardLimitQueryDto,
  ) {
    return this.dashboard.recentTransactions(user, query);
  }

  @Get('low-stock')
  @ApiOperation({ summary: 'Tracked products at/below reorder level in allowed branches' })
  lowStock(@CurrentUser() user: AuthenticatedUser, @Query() query: DashboardLimitQueryDto) {
    return this.dashboard.lowStock(user, query);
  }
}

@Module({
  controllers: [DashboardController],
  providers: [DashboardService, BranchAccessService],
  exports: [DashboardService],
})
export class DashboardModule {}
