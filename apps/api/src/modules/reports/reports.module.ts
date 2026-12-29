import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@shopmaster/db';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, Min } from 'class-validator';
import type { Response } from 'express';
import PDFDocument from 'pdfkit';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { CurrentUser, RequirePermissions } from '../../common/auth/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/auth/guards';
import {
  addDays,
  dhakaDateString,
  dhakaToday,
  previousDhakaRange,
  resolveDhakaRange,
  type DhakaRange,
} from '../../common/dhaka-date';
import { dec, poishaOf } from '../../common/money';
import { AccountingModule } from '../accounting/accounting.module';
import { AccountingService } from '../accounting/accounting.service';
import { InventoryModule, InventoryService } from '../inventory/inventory.module';
import { PrismaService } from '../prisma/prisma.service';
import { PurchasesModule } from '../purchases/purchases.module';
import { PurchasesService } from '../purchases/purchases.service';

/**
 * Phase 13 reporting. Every figure is aggregated live from PostgreSQL for
 * the caller's tenant; P&L / valuation / purchase figures reuse the exact
 * Phase 8/9/10 services so reports reconcile with dashboard/accounting.
 * Each report returns a uniform table model {columns, rows, summary} that
 * the web page renders and CSV/PDF export serializes — one definition,
 * three presentations. Money = taka strings 2dp; dates = Dhaka business
 * days. Export row cap: 5000 rows (documented; narrow the range for more).
 */

export const REPORT_FORMATS = ['json', 'csv', 'pdf'] as const;
export const EXPORT_ROW_CAP = 5000;

export class ReportQueryDto {
  @ApiPropertyOptional({ enum: ['today', 'yesterday', 'last7', 'last30', 'custom'] })
  @IsOptional()
  @IsIn(['today', 'yesterday', 'last7', 'last30', 'custom'])
  preset?: string;

  @ApiPropertyOptional({ example: '2026-12-01' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-31' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to?: string;

  @ApiPropertyOptional({ description: 'Limit to one branch (validated)' })
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({ description: 'Valuation: limit to one warehouse' })
  @IsOptional()
  @IsString()
  warehouseId?: string;

  @ApiPropertyOptional({ enum: REPORT_FORMATS, default: 'json' })
  @IsOptional()
  @IsIn(REPORT_FORMATS)
  format: (typeof REPORT_FORMATS)[number] = 'json';

  @ApiPropertyOptional({ enum: ['daily', 'monthly', 'yearly'], default: 'daily' })
  @IsOptional()
  @IsIn(['daily', 'monthly', 'yearly'])
  granularity: 'daily' | 'monthly' | 'yearly' = 'daily';

  @ApiPropertyOptional({ description: 'Stock movement type filter' })
  @IsOptional()
  @IsString()
  type?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @ApiPropertyOptional({ default: 100, maximum: 500 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  pageSize = 100;
}

interface ReportColumn {
  key: string;
  label: string;
}
interface ReportTable {
  report: string;
  title: string;
  range: { from: string; to: string; timezone: 'Asia/Dhaka'; branchId: string | null };
  summary: Record<string, string | number | null>;
  columns: ReportColumn[];
  rows: Record<string, string | number | null>[];
  /** Structured extras for the web UI (aging buckets, breakdowns...). */
  extra?: Record<string, unknown>;
  notes?: string;
}

type Scope = { kind: 'all' } | { kind: 'list'; ids: string[] } | { kind: 'one'; id: string };
const utcWall = (d: Date): string => d.toISOString().slice(0, 19).replace('T', ' ');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = any;

@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccess: BranchAccessService,
    private readonly accounting: AccountingService,
    private readonly inventory: InventoryService,
    private readonly purchases: PurchasesService,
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

  private branchWhere(scope: Scope): Row {
    if (scope.kind === 'one') return { branchId: scope.id };
    if (scope.kind === 'list') return { branchId: { in: scope.ids } };
    return {};
  }

  /**
   * Payment branch attribution (no branchId column on Payment): via linked
   * sale/purchase/expense; unattributed shop-level payments (baki,
   * branch-less supplier payouts) count in single-branch views too, same
   * rule as dashboard + day closing.
   */
  private paymentBranchWhere(scope: Scope): Row {
    if (scope.kind === 'all') return {};
    const ids = scope.kind === 'one' ? [scope.id] : scope.ids;
    return {
      OR: [
        { sale: { branchId: { in: ids } } },
        { purchase: { branchId: { in: ids } } },
        { expense: { branchId: { in: ids } } },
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

  /** Net collected from customers: sale/baki IN − sale refund/void OUT. */
  private async collectedPoisha(user: AuthenticatedUser, range: DhakaRange, scope: Scope) {
    const db = this.tenant(user);
    const paidAt = { gte: range.start, lt: range.end };
    const [inAgg, outAgg] = await Promise.all([
      db.payment.aggregate({
        where: {
          direction: 'IN',
          paidAt,
          AND: [
            this.paymentBranchWhere(scope),
            { OR: [{ saleId: { not: null } }, { customerId: { not: null } }] },
          ],
        },
        _sum: { amount: true },
      }),
      db.payment.aggregate({
        where: {
          direction: 'OUT',
          paidAt,
          saleId: { not: null },
          ...this.paymentBranchWhere(scope),
        },
        _sum: { amount: true },
      }),
    ]);
    return poishaOf(inAgg._sum.amount) - poishaOf(outAgg._sum.amount);
  }

  /** Preset/custom range; sales monthly/yearly get long defaults. */
  private range(query: ReportQueryDto, kind: 'sales' | 'other'): DhakaRange {
    const today = dhakaToday();
    // Sales buckets: daily <=366d, monthly <=36 months, yearly <=10 years.
    const maxDays =
      kind === 'sales'
        ? query.granularity === 'yearly'
          ? 3662
          : query.granularity === 'monthly'
            ? 1098
            : 366
        : 366;
    if (!query.preset && !query.from && !query.to && kind === 'sales') {
      if (query.granularity === 'monthly') {
        const [y, m] = today.split('-').map(Number);
        const start = new Date(Date.UTC(y!, m! - 12, 1)).toISOString().slice(0, 10);
        return resolveDhakaRange(start, today, new Date(), maxDays);
      }
      if (query.granularity === 'yearly') {
        const y = Number(today.slice(0, 4));
        return resolveDhakaRange(`${y - 4}-01-01`, today, new Date(), maxDays);
      }
    }
    switch (query.preset) {
      case 'today':
        return resolveDhakaRange(today, today);
      case 'yesterday': {
        const y = addDays(today, -1);
        return resolveDhakaRange(y, y);
      }
      case 'last7':
        return resolveDhakaRange(addDays(today, -6), today);
      case 'last30':
        return resolveDhakaRange(addDays(today, -29), today);
      case 'custom':
        if (!query.from || !query.to) {
          throw new BadRequestException('Custom range requires both from and to');
        }
        return resolveDhakaRange(query.from, query.to, new Date(), maxDays);
      default:
        return resolveDhakaRange(query.from, query.to, new Date(), maxDays);
    }
  }

  private meta(report: string, title: string, range: DhakaRange, scope: Scope) {
    return {
      report,
      title,
      range: {
        from: range.from,
        to: range.to,
        timezone: 'Asia/Dhaka' as const,
        branchId: scope.kind === 'one' ? scope.id : null,
      },
    };
  }

  // ---------------------------------------------------------------- sales
  async sales(user: AuthenticatedUser, query: ReportQueryDto): Promise<ReportTable> {
    const range = this.range(query, 'sales');
    const scope = await this.scope(user, query.branchId);
    const granularity = query.granularity ?? 'daily';
    const fmt =
      granularity === 'daily' ? 'YYYY-MM-DD' : granularity === 'monthly' ? 'YYYY-MM' : 'YYYY';
    const branchSql =
      scope.kind === 'one'
        ? Prisma.sql`AND s."branchId" = ${scope.id}`
        : scope.kind === 'list'
          ? Prisma.sql`AND s."branchId" IN (${Prisma.join(scope.ids.length ? scope.ids : [''])})`
          : Prisma.empty;

    const bucketQuery = (r: DhakaRange) =>
      this.prisma.db.$queryRaw<
        { bucket: string; sales: string; revenue: string; orders: bigint; cogs: string }[]
      >`
        SELECT to_char((s."soldAt" + interval '6 hours')::date, ${fmt}) AS bucket,
               COALESCE(SUM(s."subtotal"),0)::text AS sales,
               COALESCE(SUM(s."totalAmount"),0)::text AS revenue,
               COUNT(DISTINCT s."id") AS orders,
               COALESCE(SUM(c.cost),0)::text AS cogs
        FROM "Sale" s
        LEFT JOIN (
          SELECT "saleId", SUM(COALESCE("costTotalPoisha"/100.0, "quantity"*"costPrice")) AS cost
          FROM "SaleItem" WHERE "tenantId" = ${user.tenantId} GROUP BY "saleId"
        ) c ON c."saleId" = s."id"
        WHERE s."tenantId" = ${user.tenantId}
          AND s."status" IN ('COMPLETED','PARTIALLY_RETURNED')
          AND s."deletedAt" IS NULL
          AND s."soldAt" >= ${utcWall(r.start)}::timestamp
          AND s."soldAt" < ${utcWall(r.end)}::timestamp
          ${branchSql}
        GROUP BY bucket ORDER BY bucket`;

    const [rows, prevRows, collected] = await Promise.all([
      bucketQuery(range),
      bucketQuery(previousDhakaRange(range)),
      this.collectedPoisha(user, range, scope),
    ]);
    const byBucket = new Map(rows.map((r) => [r.bucket, r]));

    // Zero-filled bucket labels across the range.
    const labels: string[] = [];
    if (granularity === 'daily') {
      for (let i = 0; i < range.days; i += 1) labels.push(addDays(range.from, i));
    } else if (granularity === 'monthly') {
      let [y, m] = range.from.split('-').map(Number) as [number, number];
      const [ey, em] = range.to.split('-').map(Number) as [number, number];
      while (y < ey || (y === ey && m <= em)) {
        labels.push(`${y}-${String(m).padStart(2, '0')}`);
        m += 1;
        if (m > 12) {
          m = 1;
          y += 1;
        }
      }
    } else {
      for (let y = Number(range.from.slice(0, 4)); y <= Number(range.to.slice(0, 4)); y += 1) {
        labels.push(String(y));
      }
    }

    let tSales = 0;
    let tRevenue = 0;
    let tCogs = 0;
    let tOrders = 0;
    const tableRows = labels.map((label) => {
      const r = byBucket.get(label);
      const sales = poishaOf(r?.sales);
      const revenue = poishaOf(r?.revenue);
      const cogs = poishaOf(r?.cogs);
      const orders = Number(r?.orders ?? 0);
      tSales += sales;
      tRevenue += revenue;
      tCogs += cogs;
      tOrders += orders;
      return {
        period: label,
        sales: dec(sales),
        revenue: dec(revenue),
        orders,
        cogs: dec(cogs),
        grossProfit: dec(revenue - cogs),
      };
    });
    const prev = prevRows.reduce(
      (acc, r) => ({
        sales: acc.sales + poishaOf(r.sales),
        revenue: acc.revenue + poishaOf(r.revenue),
        orders: acc.orders + Number(r.orders),
        cogs: acc.cogs + poishaOf(r.cogs),
      }),
      { sales: 0, revenue: 0, orders: 0, cogs: 0 },
    );
    const delta = (cur: number, before: number): number | null =>
      before === 0 ? null : Math.round(((cur - before) / Math.abs(before)) * 1000) / 10;
    return {
      ...this.meta('sales', `Sales report (${granularity})`, range, scope),
      summary: {
        totalSales: dec(tSales),
        totalRevenue: dec(tRevenue),
        totalOrders: tOrders,
        totalCogs: dec(tCogs),
        grossProfit: dec(tRevenue - tCogs),
        collectedAmount: dec(collected),
        previousRevenue: dec(prev.revenue),
        revenueDeltaPercent: delta(tRevenue, prev.revenue),
        ordersDeltaPercent: delta(tOrders, prev.orders),
      },
      columns: [
        { key: 'period', label: 'Period' },
        { key: 'sales', label: 'Sales (Tk)' },
        { key: 'revenue', label: 'Revenue (Tk)' },
        { key: 'orders', label: 'Orders' },
        { key: 'cogs', label: 'COGS (Tk)' },
        { key: 'grossProfit', label: 'Gross profit (Tk)' },
      ],
      rows: [
        ...tableRows,
        {
          period: 'TOTAL',
          sales: dec(tSales),
          revenue: dec(tRevenue),
          orders: tOrders,
          cogs: dec(tCogs),
          grossProfit: dec(tRevenue - tCogs),
        },
      ],
      extra: {
        granularity,
        previous: { ...prev, revenue: dec(prev.revenue), sales: dec(prev.sales) },
      },
      notes:
        'Counted sales: COMPLETED/PARTIALLY_RETURNED. Sales = subtotal, Revenue = totalAmount, Gross profit = revenue − COGS (expenses are in the P&L report). Collected (net) = customer payments in (sale/baki) minus sale refunds/void reversals out, by payment date — same definition as dashboard. Buckets are Dhaka calendar periods; monthly defaults to last 12 months, yearly to last 5 years.',
    };
  }

  // ------------------------------------------------------------------- VAT
  /**
   * VAT (Mushak-style) sales register: one row per invoice with taxable
   * amount (subtotal - discount), rate snapshot and VAT collected, plus
   * period totals. Returns are shown for adjustment awareness; this is a
   * register aid, not an NBR filing.
   */
  async vat(user: AuthenticatedUser, query: ReportQueryDto): Promise<ReportTable> {
    const range = this.range(query, 'other');
    const scope = await this.scope(user, query.branchId);
    const sales = await this.tenant(user).sale.findMany({
      where: {
        status: { in: ['COMPLETED', 'PARTIALLY_RETURNED'] },
        deletedAt: null,
        soldAt: { gte: range.start, lt: range.end },
        ...this.branchWhere(scope),
      },
      include: { customer: { select: { name: true } } },
      orderBy: { soldAt: 'asc' },
      take: EXPORT_ROW_CAP,
    });
    let tTaxable = 0;
    let tVat = 0;
    let tTotal = 0;
    let tReturned = 0;
    const rows = sales.map((s: Row) => {
      const taxable = poishaOf(s.subtotal) - poishaOf(s.discountAmount);
      const vat = poishaOf(s.taxAmount);
      const total = poishaOf(s.totalAmount);
      const returned = poishaOf(s.returnedAmount);
      tTaxable += taxable;
      tVat += vat;
      tTotal += total;
      tReturned += returned;
      return {
        date: dhakaDateString(s.soldAt),
        invoiceNo: s.invoiceNo,
        customer: s.customer?.name ?? 'Walk-in',
        taxable: dec(taxable),
        vatRatePercent: Number(s.taxRatePercent ?? 0),
        vat: dec(vat),
        total: dec(total),
        returned: dec(returned),
      };
    });
    return {
      ...this.meta('vat', 'VAT sales register', range, scope),
      summary: {
        invoices: sales.length,
        totalTaxable: dec(tTaxable),
        totalVat: dec(tVat),
        totalSales: dec(tTotal),
        totalReturned: dec(tReturned),
      },
      columns: [
        { key: 'date', label: 'Date' },
        { key: 'invoiceNo', label: 'Invoice' },
        { key: 'customer', label: 'Customer' },
        { key: 'taxable', label: 'Taxable (Tk)' },
        { key: 'vatRatePercent', label: 'VAT %' },
        { key: 'vat', label: 'VAT (Tk)' },
        { key: 'total', label: 'Total (Tk)' },
        { key: 'returned', label: 'Returned (Tk)' },
      ],
      rows: [
        ...rows,
        {
          date: 'TOTAL',
          invoiceNo: `${sales.length} invoices`,
          customer: '',
          taxable: dec(tTaxable),
          vatRatePercent: null,
          vat: dec(tVat),
          total: dec(tTotal),
          returned: dec(tReturned),
        },
      ],
      notes:
        'Taxable = subtotal - discount. VAT uses the rate snapshot stored on each sale. Register aid only — verify against NBR Mushak requirements before filing.',
    };
  }

  // ------------------------------------------------------------ profit/loss
  async profitLoss(user: AuthenticatedUser, query: ReportQueryDto): Promise<ReportTable> {
    const range = this.range(query, 'other');
    const scope = await this.scope(user, query.branchId);
    const pnl = await this.accounting.profitLoss(user, {
      from: range.from,
      to: range.to,
      branchId: query.branchId,
    });
    const c = pnl.current;
    const p = pnl.previous;
    const line = (label: string, cur: string, prev: string) => ({
      item: label,
      current: cur,
      previous: prev,
    });
    return {
      ...this.meta('profit-loss', 'Profit and loss', range, scope),
      summary: {
        revenue: c.revenue,
        grossProfit: c.grossProfit,
        totalExpenses: c.totalExpenses,
        otherIncome: c.otherIncome,
        netProfit: c.netProfit,
        netProfitDeltaPercent: pnl.deltas.netProfit,
      },
      columns: [
        { key: 'item', label: 'Item' },
        { key: 'current', label: 'Current period (Tk)' },
        { key: 'previous', label: 'Previous period (Tk)' },
      ],
      rows: [
        line('Gross sales', c.grossSales, p.grossSales),
        line('Discounts', c.discounts, p.discounts),
        line('Revenue', c.revenue, p.revenue),
        line('COGS', c.cogs, p.cogs),
        line('Gross profit', c.grossProfit, p.grossProfit),
        ...c.expensesByCategory.map((e) =>
          line(
            `Expense: ${e.category}`,
            e.amount,
            p.expensesByCategory.find((x) => x.category === e.category)?.amount ?? '0.00',
          ),
        ),
        line('Total expenses', c.totalExpenses, p.totalExpenses),
        line('Other income', c.otherIncome, p.otherIncome),
        line('Net profit', c.netProfit, p.netProfit),
      ],
      extra: { profitLoss: pnl },
      notes: pnl.notes,
    };
  }

  // ------------------------------------------------------ inventory valuation
  async inventoryValuation(user: AuthenticatedUser, query: ReportQueryDto): Promise<ReportTable> {
    const range = this.range(query, 'other');
    const scope = await this.scope(user, query.branchId);
    const v = await this.inventory.valuation(user, {
      branchId: query.branchId,
      warehouseId: query.warehouseId,
    });
    return {
      ...this.meta('inventory-valuation', 'Inventory valuation (current stock)', range, scope),
      summary: {
        totalCost: dec(v.totalCostPoisha),
        totalRetail: dec(v.totalRetailPoisha),
        potentialMargin: dec(v.potentialMarginPoisha),
        totalUnits: v.totalUnits,
        itemCount: v.itemCount,
      },
      columns: [
        { key: 'category', label: 'Category' },
        { key: 'units', label: 'Units' },
        { key: 'costValue', label: 'Cost value (Tk)' },
        { key: 'retailValue', label: 'Retail value (Tk)' },
        { key: 'margin', label: 'Margin (Tk)' },
      ],
      rows: [
        ...v.byCategory.map((c: Row) => ({
          category: c.categoryName,
          units: c.totalUnits,
          costValue: dec(c.totalCostPoisha),
          retailValue: dec(c.totalRetailPoisha),
          margin: dec(c.totalRetailPoisha - c.totalCostPoisha),
        })),
        {
          category: 'TOTAL',
          units: v.totalUnits,
          costValue: dec(v.totalCostPoisha),
          retailValue: dec(v.totalRetailPoisha),
          margin: dec(v.potentialMarginPoisha),
        },
      ],
      extra: {
        byLocation: v.byLocation.map((l: Row) => ({
          type: l.type,
          name: l.name,
          units: l.totalUnits,
          costValue: dec(l.totalCostPoisha),
          retailValue: dec(l.totalRetailPoisha),
        })),
      },
      notes:
        'Current stock snapshot (date range does not apply). Cost uses variant cost override when set, else product cost price.',
    };
  }

  // --------------------------------------------------------- stock movement
  async stockMovement(user: AuthenticatedUser, query: ReportQueryDto): Promise<ReportTable> {
    const range = this.range(query, 'other');
    const scope = await this.scope(user, query.branchId);
    const db = this.tenant(user);
    const where: Row = {
      createdAt: { gte: range.start, lt: range.end },
      ...(query.type ? { type: query.type } : {}),
      ...(scope.kind === 'one'
        ? { branchId: scope.id }
        : scope.kind === 'list'
          ? { OR: [{ branchId: { in: scope.ids } }, { warehouseId: { not: null } }] }
          : {}),
    };
    const isExport = query.format !== 'json';
    const take = isExport ? EXPORT_ROW_CAP : query.pageSize;
    const skip = isExport ? 0 : (query.page - 1) * query.pageSize;
    const [movements, total, grouped] = await Promise.all([
      db.stockMovement.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: {
          product: { select: { name: true, sku: true, costPricePoisha: true } },
          variant: { select: { name: true, costPricePoisha: true } },
          branch: { select: { name: true } },
          warehouse: { select: { name: true } },
        },
      }),
      db.stockMovement.count({ where }),
      db.stockMovement.groupBy({
        by: ['type'],
        where,
        _sum: { quantityDelta: true },
        _count: { _all: true },
      }),
    ]);
    // Value at current cost price (documented approximation for movements
    // whose historical cost is not stored on the ledger row). Summary and
    // top products aggregate the FULL filtered range, not just this page.
    const byType = grouped.map((g) => ({
      type: g.type,
      movements: g._count._all,
      netQuantity: g._sum.quantityDelta ?? 0,
    }));
    const branchSql =
      scope.kind === 'one'
        ? Prisma.sql`AND m."branchId" = ${scope.id}`
        : scope.kind === 'list'
          ? Prisma.sql`AND (m."branchId" IN (${Prisma.join(scope.ids.length ? scope.ids : [''])}) OR m."warehouseId" IS NOT NULL)`
          : Prisma.empty;
    const typeSql = query.type ? Prisma.sql`AND m."type" = ${query.type}` : Prisma.empty;
    const costExpr = Prisma.sql`COALESCE(v."costPricePoisha", p."costPricePoisha")`;
    const [aggRows, topRows] = await Promise.all([
      this.prisma.db.$queryRaw<
        { inQty: bigint; outQty: bigint; inValue: bigint; outValue: bigint }[]
      >`
        SELECT COALESCE(SUM(CASE WHEN m."quantityDelta" >= 0 THEN m."quantityDelta" ELSE 0 END),0) AS "inQty",
               COALESCE(SUM(CASE WHEN m."quantityDelta" < 0 THEN -m."quantityDelta" ELSE 0 END),0) AS "outQty",
               COALESCE(SUM(CASE WHEN m."quantityDelta" >= 0 THEN m."quantityDelta" * ${costExpr} ELSE 0 END),0) AS "inValue",
               COALESCE(SUM(CASE WHEN m."quantityDelta" < 0 THEN -m."quantityDelta" * ${costExpr} ELSE 0 END),0) AS "outValue"
        FROM "StockMovement" m
        JOIN "Product" p ON p."id" = m."productId"
        LEFT JOIN "ProductVariant" v ON v."id" = m."variantId"
        WHERE m."tenantId" = ${user.tenantId}
          AND m."createdAt" >= ${utcWall(range.start)}::timestamp
          AND m."createdAt" < ${utcWall(range.end)}::timestamp
          ${typeSql} ${branchSql}`,
      this.prisma.db.$queryRaw<{ name: string; inQty: bigint; outQty: bigint; value: bigint }[]>`
        SELECT p."name" AS name,
               COALESCE(SUM(CASE WHEN m."quantityDelta" >= 0 THEN m."quantityDelta" ELSE 0 END),0) AS "inQty",
               COALESCE(SUM(CASE WHEN m."quantityDelta" < 0 THEN -m."quantityDelta" ELSE 0 END),0) AS "outQty",
               COALESCE(SUM(ABS(m."quantityDelta") * ${costExpr}),0) AS value
        FROM "StockMovement" m
        JOIN "Product" p ON p."id" = m."productId"
        LEFT JOIN "ProductVariant" v ON v."id" = m."variantId"
        WHERE m."tenantId" = ${user.tenantId}
          AND m."createdAt" >= ${utcWall(range.start)}::timestamp
          AND m."createdAt" < ${utcWall(range.end)}::timestamp
          ${typeSql} ${branchSql}
        GROUP BY p."id", p."name"
        ORDER BY value DESC
        LIMIT 10`,
    ]);
    const agg = aggRows[0] ?? { inQty: 0n, outQty: 0n, inValue: 0n, outValue: 0n };
    const inQty = Number(agg.inQty);
    const outQty = Number(agg.outQty);
    const inValue = Number(agg.inValue);
    const outValue = Number(agg.outValue);
    return {
      ...this.meta('stock-movement', 'Stock movement', range, scope),
      summary: {
        movements: total,
        inQuantity: inQty,
        outQuantity: outQty,
        netQuantity: inQty - outQty,
        inValueAtCost: dec(inValue),
        outValueAtCost: dec(outValue),
      },
      columns: [
        { key: 'date', label: 'Date (Dhaka)' },
        { key: 'type', label: 'Type' },
        { key: 'product', label: 'Product' },
        { key: 'location', label: 'Location' },
        { key: 'quantityDelta', label: 'Qty change' },
        { key: 'balanceAfter', label: 'Balance after' },
        { key: 'valueAtCost', label: 'Value at cost (Tk)' },
        { key: 'reason', label: 'Reason' },
      ],
      rows: movements.map((m) => ({
        date: dhakaDateString(m.createdAt),
        type: m.type,
        product: m.variant ? `${m.product.name} (${m.variant.name})` : m.product.name,
        location: m.branch?.name ?? m.warehouse?.name ?? '',
        quantityDelta: m.quantityDelta,
        balanceAfter: m.balanceAfter,
        valueAtCost: dec(
          Math.abs(m.quantityDelta) * (m.variant?.costPricePoisha ?? m.product.costPricePoisha),
        ),
        reason: m.reason ?? '',
      })),
      extra: {
        byType,
        topMovedProducts: topRows.map((p) => ({
          name: p.name,
          inQty: Number(p.inQty),
          outQty: Number(p.outQty),
          value: dec(Number(p.value)),
        })),
        total,
        page: query.page,
        pageSize: query.pageSize,
        exportRowCap: EXPORT_ROW_CAP,
      },
      notes: `Append-only ledger rows. Value uses current cost price. Export capped at ${EXPORT_ROW_CAP} rows.`,
    };
  }

  // -------------------------------------------------------------- purchases
  async purchasesReport(user: AuthenticatedUser, query: ReportQueryDto): Promise<ReportTable> {
    const range = this.range(query, 'other');
    const scope = await this.scope(user, query.branchId);
    const report = await this.purchases.reportSummary(user, {
      from: range.from,
      to: range.to,
      branchId: query.branchId,
    });
    const db = this.tenant(user);
    const byStatus = await db.purchase.groupBy({
      by: ['status'],
      where: {
        deletedAt: null,
        purchasedAt: { gte: range.start, lt: range.end },
        ...this.branchWhere(scope),
      },
      _sum: { totalAmount: true, receivedValue: true, dueAmount: true },
      _count: { _all: true },
    });
    return {
      ...this.meta('purchases', 'Purchase report', range, scope),
      summary: { ...report.summary },
      columns: [
        { key: 'supplier', label: 'Supplier' },
        { key: 'orders', label: 'Orders' },
        { key: 'purchasedValue', label: 'Purchased value (Tk)' },
        { key: 'dueAmount', label: 'Due in range (Tk)' },
        { key: 'currentBalance', label: 'Current balance (Tk)' },
      ],
      rows: report.bySupplier.map((s) => ({
        supplier: s.supplierName,
        orders: s.orders,
        purchasedValue: s.purchasedValue,
        dueAmount: s.dueAmount,
        currentBalance: s.currentBalance,
      })),
      extra: {
        byProduct: report.byProduct,
        aging: report.aging,
        byStatus: byStatus.map((s) => ({
          status: s.status,
          orders: s._count._all,
          orderedValue: dec(poishaOf(s._sum.totalAmount)),
          receivedValue: dec(poishaOf(s._sum.receivedValue)),
          dueAmount: dec(poishaOf(s._sum.dueAmount)),
        })),
      },
      notes:
        'Purchased value = received value − returns (accrual). Payable aging buckets unpaid due by purchase age.',
    };
  }

  // -------------------------------------------------------------- customers
  async customers(user: AuthenticatedUser, query: ReportQueryDto): Promise<ReportTable> {
    const range = this.range(query, 'other');
    const scope = await this.scope(user, query.branchId);
    const db = this.tenant(user);
    const saleWhere: Row = {
      status: { in: ['COMPLETED', 'PARTIALLY_RETURNED'] },
      deletedAt: null,
      soldAt: { gte: range.start, lt: range.end },
      customerId: { not: null },
      ...this.branchWhere(scope),
    };
    const [grouped, newCustomers, receivables, groups] = await Promise.all([
      db.sale.groupBy({
        by: ['customerId'],
        where: saleWhere,
        _sum: { totalAmount: true, paidAmount: true, dueAmount: true },
        _count: { _all: true },
        orderBy: { _sum: { totalAmount: 'desc' } },
        take: 100,
      }),
      db.customer.count({
        where: { deletedAt: null, createdAt: { gte: range.start, lt: range.end } },
      }),
      this.accounting.receivables(user),
      db.customerGroup.findMany({
        where: { isActive: true },
        include: { _count: { select: { customers: { where: { deletedAt: null } } } } },
      }),
    ]);
    const ids = grouped.map((g) => g.customerId!).filter(Boolean);
    const customers = ids.length
      ? await db.customer.findMany({
          where: { id: { in: ids } },
          select: {
            id: true,
            name: true,
            phone: true,
            currentBalance: true,
            group: { select: { name: true } },
          },
        })
      : [];
    const byId = new Map(customers.map((c) => [c.id, c]));
    const totalPurchased = grouped.reduce((s, g) => s + poishaOf(g._sum.totalAmount), 0);
    return {
      ...this.meta('customers', 'Customer report', range, scope),
      summary: {
        customersWithPurchases: grouped.length,
        totalPurchased: dec(totalPurchased),
        newCustomers,
        totalReceivable: receivables.totalReceivable,
        customersWithDue: receivables.customerCount,
      },
      columns: [
        { key: 'customer', label: 'Customer' },
        { key: 'phone', label: 'Phone' },
        { key: 'group', label: 'Group' },
        { key: 'orders', label: 'Orders' },
        { key: 'purchased', label: 'Purchased (Tk)' },
        { key: 'paid', label: 'Paid (Tk)' },
        { key: 'currentDue', label: 'Current due (Tk)' },
      ],
      rows: grouped.map((g) => {
        const c = byId.get(g.customerId!);
        return {
          customer: c?.name ?? 'Unknown',
          phone: c?.phone ?? '',
          group: c?.group?.name ?? '',
          orders: g._count._all,
          purchased: dec(poishaOf(g._sum.totalAmount)),
          paid: dec(poishaOf(g._sum.paidAmount)),
          currentDue: dec(poishaOf(c?.currentBalance)),
        };
      }),
      extra: {
        dueAging: receivables.aging,
        dueCustomers: receivables.items.slice(0, 20),
        groups: groups.map((g) => ({
          id: g.id,
          name: g.name,
          discountPercent: g.discountPercent ? String(g.discountPercent) : '0',
          customerCount: g._count.customers,
        })),
      },
      notes: 'Top 100 customers by purchased value in range. Due aging is current (all open baki).',
    };
  }

  // -------------------------------------------------------------- suppliers
  async suppliers(user: AuthenticatedUser, query: ReportQueryDto): Promise<ReportTable> {
    const range = this.range(query, 'other');
    const scope = await this.scope(user, query.branchId);
    const [report, payables] = await Promise.all([
      this.purchases.reportSummary(user, {
        from: range.from,
        to: range.to,
        branchId: query.branchId,
      }),
      this.accounting.payables(user),
    ]);
    const db = this.tenant(user);
    const paidBySupplier = await db.payment.groupBy({
      by: ['supplierId'],
      where: {
        supplierId: { not: null },
        direction: 'OUT',
        paidAt: { gte: range.start, lt: range.end },
        ...(query.branchId ? { purchase: { branchId: query.branchId } } : {}),
      },
      _sum: { amount: true },
    });
    const paidMap = new Map(paidBySupplier.map((p) => [p.supplierId, poishaOf(p._sum.amount)]));
    return {
      ...this.meta('suppliers', 'Supplier report', range, scope),
      summary: {
        purchasedValue: report.summary.purchasedValue,
        paidAmount: report.summary.paidAmount,
        totalPayable: payables.totalPayable,
        totalAdvance: payables.totalAdvance,
        suppliersWithDue: payables.supplierCount,
      },
      columns: [
        { key: 'supplier', label: 'Supplier' },
        { key: 'orders', label: 'Orders' },
        { key: 'purchasedValue', label: 'Purchased (Tk)' },
        { key: 'paidInRange', label: 'Paid in range (Tk)' },
        { key: 'currentBalance', label: 'Payable / (advance) (Tk)' },
      ],
      rows: report.bySupplier.map((s) => ({
        supplier: s.supplierName,
        orders: s.orders,
        purchasedValue: s.purchasedValue,
        paidInRange: dec(paidMap.get(s.supplierId) ?? 0),
        currentBalance: s.currentBalance,
      })),
      extra: { aging: payables.aging, payableSuppliers: payables.items.slice(0, 20) },
      notes:
        'Purchased = received value − returns in range. Balance positive = shop owes supplier.',
    };
  }

  // -------------------------------------------------------------- employees
  async employees(user: AuthenticatedUser, query: ReportQueryDto): Promise<ReportTable> {
    const range = this.range(query, 'other');
    const scope = await this.scope(user, query.branchId);
    const db = this.tenant(user);
    const employees = await db.employee.findMany({
      where: { deletedAt: null, ...this.branchWhere(scope) },
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        designation: true,
        membershipId: true,
        userId: true,
        branch: { select: { name: true } },
      },
    });
    const dateOnlyStart = new Date(`${range.from}T00:00:00.000Z`);
    const dateOnlyEnd = new Date(`${addDays(range.to, 1)}T00:00:00.000Z`);
    const [attendance, salary, salesByCashier, activity] = await Promise.all([
      db.attendance.groupBy({
        by: ['employeeId', 'status'],
        where: { date: { gte: dateOnlyStart, lt: dateOnlyEnd } },
        _count: { _all: true },
      }),
      db.salaryPayment.groupBy({
        by: ['employeeId', 'type'],
        where: { status: 'POSTED', paidAt: { gte: range.start, lt: range.end } },
        _sum: { amount: true },
        _count: { _all: true },
      }),
      db.sale.groupBy({
        by: ['cashierMembershipId'],
        where: {
          status: { in: ['COMPLETED', 'PARTIALLY_RETURNED'] },
          deletedAt: null,
          soldAt: { gte: range.start, lt: range.end },
          cashierMembershipId: { not: null },
          ...this.branchWhere(scope),
        },
        _sum: { totalAmount: true },
        _count: { _all: true },
      }),
      db.auditLog.groupBy({
        by: ['actorUserId'],
        where: { createdAt: { gte: range.start, lt: range.end }, actorUserId: { not: null } },
        _count: { _all: true },
      }),
    ]);
    const attMap = new Map<string, Record<string, number>>();
    for (const a of attendance) {
      const row = attMap.get(a.employeeId) ?? {};
      row[a.status] = a._count._all;
      attMap.set(a.employeeId, row);
    }
    // Cash paid = SALARY+ADVANCE+BONUS; DEDUCTION is a non-cash payable
    // adjustment (Phase 10 semantics) and is reported separately.
    const salaryMap = new Map<string, { paid: number; deductions: number }>();
    for (const s of salary) {
      const entry = salaryMap.get(s.employeeId) ?? { paid: 0, deductions: 0 };
      if (s.type === 'DEDUCTION') entry.deductions += poishaOf(s._sum.amount);
      else entry.paid += poishaOf(s._sum.amount);
      salaryMap.set(s.employeeId, entry);
    }
    const salesMap = new Map(salesByCashier.map((s) => [s.cashierMembershipId, s]));
    const activityMap = new Map(activity.map((a) => [a.actorUserId, a._count._all]));
    let totalSalary = 0;
    const rows = employees.map((e) => {
      const att = attMap.get(e.id) ?? {};
      const sal = salaryMap.get(e.id);
      const salPoisha = sal?.paid ?? 0;
      totalSalary += salPoisha;
      const sale = e.membershipId ? salesMap.get(e.membershipId) : undefined;
      return {
        employee: e.name,
        designation: e.designation ?? '',
        branch: e.branch?.name ?? '',
        present: att.PRESENT ?? 0,
        late: att.LATE ?? 0,
        absent: att.ABSENT ?? 0,
        halfDay: att.HALF_DAY ?? 0,
        leave: att.LEAVE ?? 0,
        salaryPaid: dec(salPoisha),
        deductions: dec(sal?.deductions ?? 0),
        salesOrders: sale?._count._all ?? 0,
        salesValue: dec(poishaOf(sale?._sum.totalAmount)),
        activityCount: e.userId ? (activityMap.get(e.userId) ?? 0) : 0,
      };
    });
    return {
      ...this.meta('employees', 'Employee report', range, scope),
      summary: {
        employees: employees.length,
        totalSalaryPaid: dec(totalSalary),
        totalAbsent: rows.reduce((s, r) => s + r.absent, 0),
        totalSalesValue: dec(rows.reduce((s, r) => s + poishaOf(r.salesValue), 0)),
      },
      columns: [
        { key: 'employee', label: 'Employee' },
        { key: 'designation', label: 'Designation' },
        { key: 'branch', label: 'Branch' },
        { key: 'present', label: 'Present' },
        { key: 'late', label: 'Late' },
        { key: 'absent', label: 'Absent' },
        { key: 'halfDay', label: 'Half day' },
        { key: 'leave', label: 'Leave' },
        { key: 'salaryPaid', label: 'Salary paid (Tk)' },
        { key: 'deductions', label: 'Deductions (Tk)' },
        { key: 'salesOrders', label: 'Sales orders' },
        { key: 'salesValue', label: 'Sales value (Tk)' },
        { key: 'activityCount', label: 'Activity logs' },
      ],
      rows,
      notes:
        'Attendance by Dhaka date; salary = POSTED salary/advance/bonus/deduction entries paid in range; sales attributed via cashier membership link.',
    };
  }
}

// ------------------------------------------------------------------ export
const csvCell = (v: string | number | null): string => {
  const text = v === null ? '' : String(v);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export function reportToCsv(table: ReportTable): string {
  const lines = [
    table.columns.map((c) => csvCell(c.label)).join(','),
    ...table.rows
      .slice(0, EXPORT_ROW_CAP)
      .map((row) => table.columns.map((c) => csvCell(row[c.key] ?? null)).join(',')),
  ];
  // UTF-8 BOM so Excel renders Bangla names correctly.
  return `﻿${lines.join('\r\n')}\r\n`;
}

export async function reportToPdf(table: ReportTable, businessName: string): Promise<Buffer> {
  const landscape = table.columns.length > 6;
  const doc = new PDFDocument({
    size: 'A4',
    layout: landscape ? 'landscape' : 'portrait',
    margin: 36,
    bufferPages: true,
    info: { Title: `${businessName} — ${table.title}` },
  });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) =>
    doc.on('end', () => resolve(Buffer.concat(chunks))),
  );

  const pageWidth = doc.page.width - 72;
  // Helvetica has no ৳ glyph — money columns are labelled (Tk) already.
  const clean = (v: string | number | null): string =>
    (v === null ? '' : String(v)).replace(/৳/g, 'Tk ').replace(/[^\x20-\x7E]/g, '?');
  const colWidth = pageWidth / table.columns.length;

  const header = () => {
    doc.font('Helvetica-Bold').fontSize(14).text(clean(businessName), { align: 'left' });
    doc.fontSize(12).text(clean(table.title));
    doc
      .font('Helvetica')
      .fontSize(9)
      .fillColor('#555555')
      .text(
        `Range: ${table.range.from} to ${table.range.to} (Asia/Dhaka)` +
          `${table.range.branchId ? ' · one branch' : ' · all branches'}` +
          ` · Generated ${dhakaDateString(new Date())}`,
      )
      .fillColor('#000000');
    doc.moveDown(0.5);
    const summary = Object.entries(table.summary)
      .map(([k, v]) => `${k}: ${clean(v)}`)
      .join('   ');
    if (summary) doc.fontSize(9).text(summary);
    doc.moveDown(0.5);
  };
  const tableHeader = () => {
    const y = doc.y;
    doc.font('Helvetica-Bold').fontSize(8);
    table.columns.forEach((c, i) => {
      doc.text(clean(c.label), 36 + i * colWidth, y, { width: colWidth - 4, ellipsis: true });
    });
    doc
      .moveTo(36, y + 12)
      .lineTo(36 + pageWidth, y + 12)
      .strokeColor('#999999')
      .stroke()
      .strokeColor('#000000');
    doc.y = y + 16;
    doc.font('Helvetica').fontSize(8);
  };

  header();
  tableHeader();
  for (const row of table.rows.slice(0, EXPORT_ROW_CAP)) {
    if (doc.y > doc.page.height - 60) {
      doc.addPage();
      tableHeader();
    }
    const y = doc.y;
    const isTotal = Object.values(row).some((v) => v === 'TOTAL');
    doc.font(isTotal ? 'Helvetica-Bold' : 'Helvetica');
    table.columns.forEach((c, i) => {
      doc.text(clean(row[c.key] ?? null), 36 + i * colWidth, y, {
        width: colWidth - 4,
        ellipsis: true,
      });
    });
    doc.y = y + 13;
  }
  if (table.notes) {
    doc
      .moveDown(1)
      .font('Helvetica-Oblique')
      .fontSize(8)
      .fillColor('#555555')
      .text(clean(table.notes));
  }
  const pages = doc.bufferedPageRange();
  for (let i = 0; i < pages.count; i += 1) {
    doc.switchToPage(i);
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor('#777777')
      .text(`Page ${i + 1} of ${pages.count}`, 36, doc.page.height - 28, {
        width: pageWidth,
        align: 'center',
      });
  }
  doc.end();
  return done;
}

@ApiTags('reports')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions('report.view')
@Controller({ path: 'reports', version: '1' })
export class ReportsController {
  constructor(
    private readonly reports: ReportsService,
    private readonly prisma: PrismaService,
  ) {}

  private async respond(
    user: AuthenticatedUser,
    query: ReportQueryDto,
    table: ReportTable,
    res: Response,
  ) {
    const format = query.format ?? 'json';
    if (format === 'json') return res.json(table);
    if (!user.permissions.includes('report.export')) {
      throw new ForbiddenException('Missing permission: report.export');
    }
    const filename = `${table.report}-${table.range.from}-to-${table.range.to}.${format}`;
    if (format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      return res.send(reportToCsv(table));
    }
    const tenant = await this.prisma.db.tenant.findUnique({
      where: { id: user.tenantId },
      select: { name: true },
    });
    const pdf = await reportToPdf(table, tenant?.name ?? 'ShopMaster');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(pdf);
  }

  @Get('sales')
  @ApiOperation({ summary: 'Daily/monthly/yearly sales buckets + totals + previous comparison' })
  async sales(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ReportQueryDto,
    @Res() res: Response,
  ) {
    return this.respond(user, query, await this.reports.sales(user, query), res);
  }

  @Get('vat')
  @ApiOperation({
    summary: 'VAT sales register per invoice with taxable/VAT totals (Mushak-style aid)',
  })
  async vat(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ReportQueryDto,
    @Res() res: Response,
  ) {
    return this.respond(user, query, await this.reports.vat(user, query), res);
  }

  @Get('profit-loss')
  @RequirePermissions('report.profit.view')
  @ApiOperation({ summary: 'Profit and loss (reuses accounting P&L definitions)' })
  async profitLoss(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ReportQueryDto,
    @Res() res: Response,
  ) {
    return this.respond(user, query, await this.reports.profitLoss(user, query), res);
  }

  @Get('inventory-valuation')
  @ApiOperation({ summary: 'Current stock valuation by category/location' })
  async inventoryValuation(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ReportQueryDto,
    @Res() res: Response,
  ) {
    return this.respond(user, query, await this.reports.inventoryValuation(user, query), res);
  }

  @Get('stock-movement')
  @ApiOperation({ summary: 'Stock ledger movements with in/out summary and top moved products' })
  async stockMovement(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ReportQueryDto,
    @Res() res: Response,
  ) {
    return this.respond(user, query, await this.reports.stockMovement(user, query), res);
  }

  @Get('purchases')
  @ApiOperation({ summary: 'Purchase report by supplier/product/status with payable aging' })
  async purchases(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ReportQueryDto,
    @Res() res: Response,
  ) {
    return this.respond(user, query, await this.reports.purchasesReport(user, query), res);
  }

  @Get('customers')
  @ApiOperation({ summary: 'Top customers, new customers, due aging, group breakdown' })
  async customers(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ReportQueryDto,
    @Res() res: Response,
  ) {
    return this.respond(user, query, await this.reports.customers(user, query), res);
  }

  @Get('suppliers')
  @ApiOperation({ summary: 'Supplier purchased/paid/balance with payable aging' })
  async suppliers(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ReportQueryDto,
    @Res() res: Response,
  ) {
    return this.respond(user, query, await this.reports.suppliers(user, query), res);
  }

  @Get('employees')
  @ApiOperation({ summary: 'Attendance, salary paid, sales by cashier, activity counts' })
  async employees(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ReportQueryDto,
    @Res() res: Response,
  ) {
    return this.respond(user, query, await this.reports.employees(user, query), res);
  }
}

@Module({
  imports: [AccountingModule, InventoryModule, PurchasesModule],
  controllers: [ReportsController],
  providers: [ReportsService, BranchAccessService],
})
export class ReportsModule {}
