'use client';

import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Banknote,
  Boxes,
  CircleDollarSign,
  ClipboardList,
  Package,
  Receipt,
  ShoppingBag,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState, type ReactNode } from 'react';
import { AppShell } from '@/components/app-shell';
import { OfferBanner } from '@/components/offer-banner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api, type DashboardParams, type DashboardPreset } from '@/lib/api';
import { useLang, type I18nKey } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { useSessionStore } from '@/stores/session';
import { useBusiness } from '@/lib/use-business';

/**
 * Phase 6 dashboard. Every widget reads live aggregates from
 * /api/v1/dashboard/* (PostgreSQL) — no hardcoded statistics. An empty
 * shop shows honest zeros and empty states.
 */

const PRESETS: { value: DashboardPreset; labelKey: I18nKey }[] = [
  { value: 'today', labelKey: 'dash.presetToday' },
  { value: 'yesterday', labelKey: 'dash.presetYesterday' },
  { value: 'last7', labelKey: 'dash.presetLast7' },
  { value: 'last30', labelKey: 'dash.presetLast30' },
  { value: 'custom', labelKey: 'dash.presetCustom' },
];

const METHOD_LABELS: Record<string, string> = {
  CASH: 'Cash',
  BKASH: 'bKash',
  NAGAD: 'Nagad',
  ROCKET: 'Rocket',
  CARD: 'Card',
  BANK: 'Bank',
  CREDIT: 'Credit (baki)',
};
const METHOD_COLORS = ['#059669', '#e2136e', '#f97316', '#8b5cf6', '#2563eb', '#0891b2', '#ca8a04'];


function Skeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-2" aria-label="Loading">
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className="h-4 animate-pulse rounded bg-muted"
          style={{ width: `${92 - i * 14}%` }}
        />
      ))}
    </div>
  );
}

function Widget({
  title,
  subtitle,
  action,
  query,
  empty,
  emptyMessage,
  skeletonRows,
  children,
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
  query: UseQueryResult<unknown, Error>;
  empty?: boolean;
  emptyMessage?: string;
  skeletonRows?: number;
  children: ReactNode;
}) {
  return (
    <section className="rounded-2xl border bg-card p-5 shadow-sm">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">{title}</h2>
          {subtitle && <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p>}
        </div>
        {action}
      </div>
      {query.isLoading ? (
        <Skeleton rows={skeletonRows} />
      ) : query.isError ? (
        <div className="py-4 text-center text-sm">
          <p className="text-destructive">{query.error.message || 'Could not load this widget.'}</p>
          <Button size="sm" variant="outline" className="mt-3" onClick={() => query.refetch()}>
            Retry
          </Button>
        </div>
      ) : empty ? (
        <p className="py-6 text-center text-sm text-muted-foreground">{emptyMessage}</p>
      ) : (
        children
      )}
    </section>
  );
}

function DeltaChip({ value, invert = false }: { value: number | null; invert?: boolean }) {
  if (value === null) {
    return <span className="text-xs text-muted-foreground">— vs previous period</span>;
  }
  const good = invert ? value <= 0 : value >= 0;
  const Icon = value >= 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <span
      className={`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-xs font-medium ${
        good
          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
          : 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300'
      }`}
    >
      <Icon className="h-3 w-3" aria-hidden />
      {Math.abs(value).toFixed(1)}% vs previous
    </span>
  );
}

function KpiCard({
  label,
  value,
  sub,
  delta,
  invertDelta,
  icon: Icon,
  loading,
}: {
  label: string;
  value: string;
  sub?: string;
  delta?: number | null;
  invertDelta?: boolean;
  icon: typeof Wallet;
  loading: boolean;
}) {
  return (
    <section className="rounded-2xl border bg-card p-5 shadow-sm">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{label}</p>
        <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Icon className="h-[18px] w-[18px]" aria-hidden />
        </span>
      </div>
      {loading ? (
        <div className="mt-3 h-8 w-2/3 animate-pulse rounded bg-muted" aria-label="Loading" />
      ) : (
        <p className="mt-2 truncate text-2xl font-bold tracking-tight" title={value}>
          {value}
        </p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {delta !== undefined && !loading && <DeltaChip value={delta} invert={invertDelta} />}
        {sub && <span className="text-xs text-muted-foreground">{sub}</span>}
      </div>
    </section>
  );
}

export default function DashboardPage() {
  const ready = useProtected();
  const { money: formatTaka, currency, timezone, isHomeRent, today: businessToday } = useBusiness();
  const { t } = useLang();
  const branchId = useSessionStore((s) => s.branchId);
  const tenantId = useSessionStore((s) => s.tenantId);
  const [preset, setPreset] = useState<DashboardPreset>('today');
  const [customFrom, setCustomFrom] = useState(() => businessToday());
  const [customTo, setCustomTo] = useState(() => businessToday());
  const customValid =
    preset !== 'custom' || (customFrom <= customTo && Boolean(customFrom && customTo));

  const params: DashboardParams = useMemo(
    () => ({
      preset,
      from: preset === 'custom' ? customFrom : undefined,
      to: preset === 'custom' ? customTo : undefined,
      branchId,
    }),
    [preset, customFrom, customTo, branchId],
  );
  const key = [tenantId, preset, params.from ?? '', params.to ?? '', branchId ?? 'all'];
  const enabled = ready && customValid;

  const me = useQuery({ queryKey: ['me'], queryFn: api.me, enabled: ready });
  const summary = useQuery({
    queryKey: ['dashboard', 'summary', ...key],
    queryFn: () => api.dashboardSummary(params),
    enabled,
  });
  const analytics = useQuery({
    queryKey: ['dashboard', 'analytics', ...key],
    queryFn: () => api.salesAnalytics(params),
    enabled,
  });
  const topProducts = useQuery({
    queryKey: ['dashboard', 'top-products', ...key],
    queryFn: () => api.topProducts({ ...params, limit: 5 }),
    enabled,
  });
  const payments = useQuery({
    queryKey: ['dashboard', 'payments', ...key],
    queryFn: () => api.paymentStatistics(params),
    enabled,
  });
  const recent = useQuery({
    queryKey: ['dashboard', 'recent', ...key],
    queryFn: () => api.recentTransactions({ ...params, limit: 10 }),
    enabled,
  });
  const lowStock = useQuery({
    queryKey: ['dashboard', 'low-stock', tenantId, branchId ?? 'all'],
    queryFn: () => api.dashboardLowStock(branchId, 10),
    enabled: ready,
  });

  const expiry = useQuery({
    queryKey: ['dashboard', 'expiry', tenantId, branchId ?? 'all'],
    queryFn: () => api.expiryAlertList({ branchId: branchId ?? undefined, bucket: '90' }),
    enabled: ready,
  });
  const expiryUrgent = (expiry.data?.items ?? []).filter((i) => i.daysLeft <= 30);

  const insights = useQuery({
    queryKey: ['dashboard', 'inventory-insights', tenantId, branchId ?? 'all'],
    queryFn: () => api.inventoryInsights({ branchId: branchId ?? undefined }),
    enabled: ready,
  });

  const supplierDue = useQuery({
    queryKey: ['dashboard', 'supplier-due', tenantId],
    queryFn: () => api.supplierPaymentSchedule('7'),
    enabled: ready,
  });

  const serviceJobs = useQuery({
    queryKey: ['dashboard', 'service-jobs', tenantId, branchId ?? 'all'],
    queryFn: () => api.serviceJobSummary(branchId ?? undefined),
    enabled: ready,
  });

  const deliveries = useQuery({
    queryKey: ['dashboard', 'deliveries', tenantId, branchId ?? 'all'],
    queryFn: () => api.deliverySummary(branchId ?? undefined),
    enabled: ready,
  });

  const rental = useQuery({
    queryKey: ['dashboard', 'rental-summary', tenantId],
    queryFn: () => api.rentalSummary(),
    enabled: ready && isHomeRent,
  });
  const m = summary.data?.metrics;
  const d = summary.data?.deltas;
  const branchName = branchId
    ? (me.data?.branches.find((b) => b.id === branchId)?.name ?? 'Selected branch')
    : 'All branches';
  const rangeLabel = summary.data
    ? summary.data.range.from === summary.data.range.to
      ? summary.data.range.from
      : `${summary.data.range.from} → ${summary.data.range.to}`
    : '';

  const points = analytics.data?.points ?? [];
  const chartMax = Math.max(
    0,
    ...points.map((p) => Math.max(Number(p.salesTotal), Number(p.expenses))),
  );
  const chartEmpty = points.every((p) => Number(p.salesTotal) === 0 && Number(p.expenses) === 0);

  const paymentItems = (payments.data?.items ?? []).filter((i) => Number(i.amount) > 0);
  let donutCursor = 0;
  const donutSegments = paymentItems.map((item, index) => {
    const start = donutCursor;
    donutCursor += item.sharePercent;
    return `${METHOD_COLORS[index % METHOD_COLORS.length]} ${start}% ${donutCursor}%`;
  });

  const topMaxQty = Math.max(0, ...(topProducts.data?.items ?? []).map((i) => i.quantitySold));

  if (isHomeRent) {
    const r = rental.data;
    const cards: { label: string; value: string; sub?: string }[] = [
      { label: t('rental.monthBilled'), value: formatTaka(r?.monthBilled ?? '0'), sub: r?.period },
      { label: t('rental.collectedMonth'), value: formatTaka(r?.collectedThisMonth ?? '0') },
      { label: t('rental.totalDue'), value: formatTaka(r?.totalDue ?? '0'), sub: `${r?.dueInvoices ?? 0} invoice(s)` },
      { label: t('rental.occupancy'), value: `${r?.occupancyPercent ?? 0}%`, sub: `${r?.occupiedUnits ?? 0}/${r?.units ?? 0} ${t('rental.units')}` },
      { label: t('rental.vacant'), value: String(r?.vacantUnits ?? 0) },
      { label: t('rental.activeLeases'), value: String(r?.activeLeases ?? 0) },
      { label: t('rental.maintenanceMonth'), value: formatTaka(r?.maintenanceThisMonth ?? '0') },
      { label: t('rental.properties'), value: String(r?.properties ?? 0) },
    ];
    return (
      <AppShell>
        <h1 className="text-2xl font-semibold tracking-tight">{t('rental.title')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {me.data?.tenant.name ?? ''} · {currency} · {timezone}
        </p>
        {(r?.expiringLeases ?? []).length > 0 ? (
          <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-700 dark:bg-amber-950/40">
            <p className="font-semibold">⚠ {t('rental.expiringTitle')}</p>
            <ul className="mt-1 space-y-1">
              {(r?.expiringLeases ?? []).map((lease) => (
                <li key={lease.leaseId}>
                  {lease.propertyName} · {lease.unitName} — {lease.tenantName} · {lease.endDate} ·{' '}
                  {lease.daysLeft < 0
                    ? `${t('rental.expiredAgo')} ${Math.abs(lease.daysLeft)} ${t('rental.days')}`
                    : `${t('rental.expiringIn')} ${lease.daysLeft} ${t('rental.days')}`}
                </li>
              ))}
            </ul>
            <Button asChild size="sm" variant="outline" className="mt-2">
              <Link href="/app/rental">{t('rental.renew')}</Link>
            </Button>
          </div>
        ) : null}
        {rental.isError ? (
          <p className="mt-4 text-sm text-destructive">{rental.error.message}</p>
        ) : (
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {cards.map((c) => (
              <section key={c.label} className="rounded-2xl border bg-card p-5 shadow-sm">
                <p className="text-sm text-muted-foreground">{c.label}</p>
                <p className="mt-2 text-2xl font-bold tracking-tight">
                  {rental.isLoading ? '…' : c.value}
                </p>
                {c.sub ? <p className="mt-1 text-xs text-muted-foreground">{c.sub}</p> : null}
              </section>
            ))}
          </div>
        )}
        <div className="mt-6 flex gap-2">
          <Button asChild><Link href="/app/rental">{t('rental.tabRent')}</Link></Button>
          <Button asChild variant="outline"><Link href="/app/rental/contract-generator">Contract Generator</Link></Button>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell>
      <div className="mb-4">
        <OfferBanner />
      </div>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t('dash.title')}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {me.data?.tenant.name ?? 'Your shop'} · {branchName}
            {rangeLabel ? ` · ${rangeLabel} (${timezone})` : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div
            className="flex flex-wrap gap-1 rounded-xl border bg-card p-1"
            role="tablist"
            aria-label={t('dash.dateRange')}
          >
            {PRESETS.map((p) => (
              <button
                key={p.value}
                type="button"
                role="tab"
                aria-selected={preset === p.value}
                onClick={() => setPreset(p.value)}
                className={`rounded-lg px-3 py-1.5 text-sm transition-colors ${
                  preset === p.value
                    ? 'bg-primary font-medium text-primary-foreground'
                    : 'text-muted-foreground hover:bg-accent hover:text-foreground'
                }`}
              >
                {t(p.labelKey)}
              </button>
            ))}
          </div>
          {preset === 'custom' && (
            <div className="flex items-center gap-2">
              <Input
                type="date"
                aria-label={t('accounting.from')}
                value={customFrom}
                max={customTo}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="w-auto"
              />
              <span className="text-sm text-muted-foreground">{t('accounting.to')}</span>
              <Input
                type="date"
                aria-label={t('accounting.to')}
                value={customTo}
                min={customFrom}
                onChange={(e) => setCustomTo(e.target.value)}
                className="w-auto"
              />
            </div>
          )}
        </div>
      </div>
      {preset === 'custom' && !customValid && (
        <p role="alert" className="text-sm text-destructive">
          From date must be on or before the to date.
        </p>
      )}
      {summary.isError && (
        <section className="rounded-2xl border border-destructive/40 bg-destructive/5 p-5 text-sm">
          <p className="font-medium text-destructive">Dashboard could not be loaded.</p>
          <p className="mt-1 text-muted-foreground">{summary.error.message}</p>
          <Button size="sm" variant="outline" className="mt-3" onClick={() => summary.refetch()}>
            Retry
          </Button>
        </section>
      )}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <KpiCard
          label={t('dash.totalSales')}
          value={m ? formatTaka(m.totalSales) : '—'}
          sub="Gross, before discount"
          delta={d?.totalSales}
          icon={ShoppingBag}
          loading={summary.isLoading}
        />
        <KpiCard
          label={t('dash.totalRevenue')}
          value={m ? formatTaka(m.totalRevenue) : '—'}
          sub={m ? `${formatTaka(m.collectedAmount)} collected (net of refunds)` : undefined}
          delta={d?.totalRevenue}
          icon={CircleDollarSign}
          loading={summary.isLoading}
        />
        <KpiCard
          label={t('dash.totalExpenses')}
          value={m?.totalExpenses ? formatTaka(m.totalExpenses) : '—'}
          delta={d?.totalExpenses}
          invertDelta
          icon={Receipt}
          loading={summary.isLoading}
        />
        <KpiCard
          label={t('dash.netProfit')}
          value={m?.netProfit ? formatTaka(m.netProfit) : '—'}
          sub={m?.cogs ? `After ${formatTaka(m.cogs)} product cost` : undefined}
          delta={d?.netProfit}
          icon={TrendingUp}
          loading={summary.isLoading}
        />
        <KpiCard
          label={t('dash.totalOrders')}
          value={m ? String(m.totalOrders) : '—'}
          sub={t('dash.completedSales')}
          delta={d?.totalOrders}
          icon={ClipboardList}
          loading={summary.isLoading}
        />
        <KpiCard
          label={t('dash.totalProducts')}
          value={m ? String(m.totalProducts) : '—'}
          sub={
            m ? `${m.lowStockCount} low-stock alert${m.lowStockCount === 1 ? '' : 's'}` : undefined
          }
          icon={Boxes}
          loading={summary.isLoading}
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <div className="xl:col-span-2">
          <Widget
            title={t('dash.salesAnalytics')}
            subtitle={
              analytics.data?.bucket === 'week'
                ? `Weekly gross sales vs expenses (${timezone})`
                : `Daily gross sales vs expenses (${timezone})`
            }
            query={analytics}
            empty={chartEmpty}
            emptyMessage="No sales or expenses in this period yet. Completed sales will appear here automatically."
            skeletonRows={5}
          >
            <div className="flex items-center gap-4 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-primary" /> Gross sales
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-destructive/70" /> Expenses
              </span>
              <span className="ml-auto">Peak {formatTaka(String(chartMax))}</span>
            </div>
            <div
              className="mt-4 flex h-52 items-end gap-1 sm:gap-2"
              role="img"
              aria-label="Gross sales and expenses bar chart"
            >
              {points.map((point) => (
                <div
                  key={point.date}
                  className="flex min-w-0 flex-1 items-end justify-center gap-0.5"
                >
                  <div
                    title={`${point.date}: gross sales ${formatTaka(point.salesTotal)}, revenue ${formatTaka(point.revenueTotal)}, ${point.orders} orders`}
                    className="w-full max-w-6 rounded-t bg-primary transition-all"
                    style={{
                      height: `${chartMax ? Math.max(1.5, (Number(point.salesTotal) / chartMax) * 100) : 1.5}%`,
                    }}
                  />
                  <div
                    title={`${point.date}: expenses ${formatTaka(point.expenses)}`}
                    className="w-full max-w-3 rounded-t bg-destructive/70 transition-all"
                    style={{
                      height: `${chartMax ? Math.max(1.5, (Number(point.expenses) / chartMax) * 100) : 1.5}%`,
                    }}
                  />
                </div>
              ))}
            </div>
            <div className="mt-2 flex gap-1 sm:gap-2">
              {points.map((point, index) => (
                <div
                  key={point.date}
                  className="min-w-0 flex-1 text-center text-[10px] text-muted-foreground"
                >
                  {points.length <= 14 || index % Math.ceil(points.length / 10) === 0
                    ? point.date.slice(5)
                    : ''}
                </div>
              ))}
            </div>
          </Widget>
        </div>

        <Widget
          title={t('dash.paymentStats')}
          subtitle="Payments received by method"
          query={payments}
          empty={paymentItems.length === 0}
          emptyMessage="No payments received in this period yet."
          skeletonRows={5}
        >
          <div className="flex items-center gap-5">
            <div
              className="relative h-32 w-32 shrink-0 rounded-full"
              style={{ background: `conic-gradient(${donutSegments.join(', ')})` }}
              role="img"
              aria-label="Payment method share chart"
            >
              <div className="absolute inset-4 flex flex-col items-center justify-center rounded-full bg-card text-center">
                <span className="text-[11px] text-muted-foreground">Received</span>
                <span className="px-1 text-sm font-bold">
                  {payments.data ? formatTaka(payments.data.totalIn) : '—'}
                </span>
              </div>
            </div>
            <ul className="min-w-0 flex-1 space-y-2 text-sm">
              {paymentItems.map((item, index) => (
                <li key={item.method} className="flex items-center gap-2">
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-sm"
                    style={{ background: METHOD_COLORS[index % METHOD_COLORS.length] }}
                  />
                  <span className="truncate">{METHOD_LABELS[item.method] ?? item.method}</span>
                  <span className="ml-auto font-medium">{formatTaka(item.amount)}</span>
                  <span className="w-12 text-right text-xs text-muted-foreground">
                    {item.sharePercent.toFixed(1)}%
                  </span>
                </li>
              ))}
            </ul>
          </div>
          {payments.data && Number(payments.data.totalOut) > 0 && (
            <p className="mt-4 border-t pt-3 text-xs text-muted-foreground">
              Paid out: {formatTaka(payments.data.totalOut)} ({payments.data.outCount} payment
              {payments.data.outCount === 1 ? '' : 's'})
            </p>
          )}
        </Widget>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Widget
          title={t('dash.topProducts')}
          subtitle={t('dash.topProductsSubtitle')}
          query={topProducts}
          empty={(topProducts.data?.items.length ?? 0) === 0}
          emptyMessage={t('dash.topProductsEmpty')}
        >
          <ol className="space-y-3">
            {topProducts.data?.items.map((item, index) => (
              <li key={item.productId}>
                <div className="flex items-baseline gap-2 text-sm">
                  <span className="w-5 shrink-0 font-semibold text-muted-foreground">
                    {index + 1}.
                  </span>
                  <span className="min-w-0 flex-1 truncate font-medium">{item.name}</span>
                  <span className="shrink-0 text-muted-foreground">
                    {item.quantitySold} {item.unitShortCode ?? ''}
                  </span>
                  <span className="shrink-0 font-medium">{formatTaka(item.revenue)}</span>
                </div>
                <div className="ml-7 mt-1 h-1.5 rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-primary"
                    style={{ width: `${topMaxQty ? (item.quantitySold / topMaxQty) * 100 : 0}%` }}
                  />
                </div>
              </li>
            ))}
          </ol>
        </Widget>

        <Widget
          title={t('dash.lowStock')}
          subtitle={
            lowStock.data ? `${lowStock.data.count}${t('dash.lowStockSubtitleSuffix')}` : undefined
          }
          query={lowStock}
          empty={(lowStock.data?.items.length ?? 0) === 0}
          emptyMessage={t('dash.lowStockEmpty')}
          action={
            <Link href="/app/products" className="text-xs font-medium text-primary hover:underline">
              {t('dash.manageStock')}
            </Link>
          }
        >
          <ul className="divide-y">
            {lowStock.data?.items.map((item) => (
              <li
                key={`${item.branch.id}-${item.productId}`}
                className="flex items-center gap-3 py-2.5 text-sm"
              >
                <AlertTriangle
                  className={`h-4 w-4 shrink-0 ${item.quantity === 0 ? 'text-destructive' : 'text-amber-500'}`}
                  aria-hidden
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{item.name}</span>
                  <span className="block text-xs text-muted-foreground">
                    {item.branch.name} · {t('dash.reorderAt')} {item.reorderLevel}
                  </span>
                </span>
                <span
                  className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                    item.quantity === 0
                      ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300'
                      : 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300'
                  }`}
                >
                  {item.quantity} {t('dash.leftSuffix')}
                </span>
              </li>
            ))}
          </ul>
        </Widget>

        <Widget
          title={t('dash.expiry')}
          subtitle={
            expiry.data
              ? `${expiry.data.summary.expired.batches + expiry.data.summary.within30.batches} ${t('dash.expirySubtitle')}`
              : undefined
          }
          query={expiry}
          empty={expiryUrgent.length === 0}
          emptyMessage={t('dash.expiryEmpty')}
          action={
            <Link href="/app/expiry" className="text-xs font-medium text-primary hover:underline">
              {t('dash.viewExpiry')}
            </Link>
          }
        >
          <ul className="divide-y">
            {expiryUrgent.slice(0, 5).map((item) => (
              <li key={item.id} className="flex items-center gap-3 py-2.5 text-sm">
                <AlertTriangle
                  className={`h-4 w-4 shrink-0 ${item.daysLeft < 0 ? 'text-destructive' : 'text-amber-500'}`}
                  aria-hidden
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{item.productName}</span>
                  <span className="block text-xs text-muted-foreground">
                    {item.batchNo} · {item.expiryDate} · {item.quantity}
                  </span>
                </span>
                <span
                  className={`rounded-full px-2.5 py-1 text-xs font-semibold ${item.daysLeft < 0 ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300' : 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300'}`}
                >
                  {item.daysLeft < 0
                    ? t('expiry.expiredBadge')
                    : `${item.daysLeft} ${t('expiry.daysSuffix')}`}
                </span>
              </li>
            ))}
          </ul>
        </Widget>

        <Widget
          title={t('dash.insights')}
          subtitle={
            insights.data
              ? `${formatTaka(String(insights.data.summary.deadStockValuePoisha / 100))} · ${insights.data.summary.reorderCount} ${t('dash.toReorder')}`
              : undefined
          }
          query={insights}
          empty={
            (insights.data?.summary.deadSkus ?? 0) === 0 &&
            (insights.data?.summary.reorderCount ?? 0) === 0
          }
          emptyMessage={t('dash.insightsEmpty')}
          action={
            <Link
              href="/app/inventory-insights"
              className="text-xs font-medium text-primary hover:underline"
            >
              {t('dash.viewInsights')}
            </Link>
          }
        >
          <ul className="divide-y">
            {(insights.data?.reorder ?? []).slice(0, 3).map((item) => (
              <li
                key={`reorder-${item.productId}|${item.variantId ?? ''}`}
                className="flex items-center gap-3 py-2.5 text-sm"
              >
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{item.productName}</span>
                  <span className="block text-xs text-muted-foreground">
                    {item.stock} · {item.daysOfStockLeft ?? '—'} {t('expiry.daysSuffix')}
                  </span>
                </span>
                <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-700 dark:bg-amber-950 dark:text-amber-300">
                  +{item.suggestedQty}
                </span>
              </li>
            ))}
            {(insights.data?.deadStock ?? []).slice(0, 2).map((item) => (
              <li
                key={`dead-${item.productId}|${item.variantId ?? ''}`}
                className="flex items-center gap-3 py-2.5 text-sm"
              >
                <AlertTriangle className="h-4 w-4 shrink-0 text-destructive" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{item.productName}</span>
                  <span className="block text-xs text-muted-foreground">
                    {t('dash.deadStock')} · {item.daysSinceLastSale ?? item.ageDays}{' '}
                    {t('expiry.daysSuffix')}
                  </span>
                </span>
                <span className="rounded-full bg-red-100 px-2.5 py-1 text-xs font-semibold text-red-700 dark:bg-red-950 dark:text-red-300">
                  {formatTaka(String(item.deadValuePoisha / 100))}
                </span>
              </li>
            ))}
          </ul>
        </Widget>

        <Widget
          title={t('dash.supplierDue')}
          subtitle={
            supplierDue.data
              ? `${supplierDue.data.summary.dueThisWeekCount} ${t('dash.supplierDueSubtitle')}`
              : undefined
          }
          query={supplierDue}
          empty={(supplierDue.data?.items.length ?? 0) === 0}
          emptyMessage={t('dash.supplierDueEmpty')}
          action={
            <Link
              href="/app/supplier-payments"
              className="text-xs font-medium text-primary hover:underline"
            >
              {t('dash.viewSupplierPayments')}
            </Link>
          }
        >
          <ul className="divide-y">
            {(supplierDue.data?.items ?? []).slice(0, 5).map((item) => (
              <li key={item.supplierId} className="flex items-center gap-3 py-2.5 text-sm">
                <AlertTriangle
                  className={`h-4 w-4 shrink-0 ${item.daysUntilDue < 0 ? 'text-destructive' : 'text-amber-500'}`}
                  aria-hidden
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{item.name}</span>
                  <span className="block text-xs text-muted-foreground">
                    {item.effectiveDueDate}
                  </span>
                </span>
                <span
                  className={`rounded-full px-2.5 py-1 text-xs font-semibold ${item.daysUntilDue < 0 ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300' : 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300'}`}
                >
                  {formatTaka(item.dueAmount)}
                </span>
              </li>
            ))}
          </ul>
        </Widget>

        <Widget
          title={t('dash.serviceJobs')}
          subtitle={
            serviceJobs.data
              ? `${serviceJobs.data.ready + serviceJobs.data.overdue} ${t('dash.serviceJobsSubtitle')}`
              : undefined
          }
          query={serviceJobs}
          empty={
            Boolean(serviceJobs.data) &&
            serviceJobs.data!.ready === 0 &&
            serviceJobs.data!.overdue === 0 &&
            serviceJobs.data!.inProgress === 0
          }
          emptyMessage={t('dash.serviceJobsEmpty')}
          action={
            <Link
              href="/app/service-jobs"
              className="text-xs font-medium text-primary hover:underline"
            >
              {t('dash.viewServiceJobs')}
            </Link>
          }
        >
          <ul className="divide-y">
            <li className="flex items-center justify-between py-2.5 text-sm">
              <span>{t('dash.serviceReady')}</span>
              <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
                {serviceJobs.data?.ready ?? 0}
              </span>
            </li>
            <li className="flex items-center justify-between py-2.5 text-sm">
              <span>{t('dash.serviceOverdue')}</span>
              <span className="rounded-full bg-red-100 px-2.5 py-1 text-xs font-semibold text-red-700 dark:bg-red-950 dark:text-red-300">
                {serviceJobs.data?.overdue ?? 0}
              </span>
            </li>
            <li className="flex items-center justify-between py-2.5 text-sm">
              <span>{t('dash.serviceInProgress')}</span>
              <span className="rounded-full bg-muted px-2.5 py-1 text-xs font-semibold">
                {serviceJobs.data?.inProgress ?? 0}
              </span>
            </li>
            <li className="flex items-center justify-between py-2.5 text-sm">
              <span>{t('serviceJobs.balanceDue')}</span>
              <span className="font-semibold">
                {formatTaka(serviceJobs.data?.balanceDue ?? '0')}
              </span>
            </li>
          </ul>
        </Widget>

        <Widget
          title={t('dash.deliveries')}
          subtitle={
            deliveries.data
              ? `${deliveries.data.pending + deliveries.data.onTheWay} ${t('dash.deliveriesSubtitle')}`
              : undefined
          }
          query={deliveries}
          empty={
            Boolean(deliveries.data) &&
            deliveries.data!.pending === 0 &&
            deliveries.data!.onTheWay === 0 &&
            Number(deliveries.data!.codUnsettled) === 0
          }
          emptyMessage={t('dash.deliveriesEmpty')}
          action={
            <Link
              href="/app/deliveries"
              className="text-xs font-medium text-primary hover:underline"
            >
              {t('dash.deliveries')}
            </Link>
          }
        >
          <ul className="divide-y">
            <li className="flex items-center justify-between py-2.5 text-sm">
              <span>{t('deliveries.summaryPending')}</span>
              <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-700 dark:bg-amber-950 dark:text-amber-300">
                {deliveries.data?.pending ?? 0}
              </span>
            </li>
            <li className="flex items-center justify-between py-2.5 text-sm">
              <span>{t('deliveries.summaryOnWay')}</span>
              <span className="rounded-full bg-sky-100 px-2.5 py-1 text-xs font-semibold text-sky-700 dark:bg-sky-950 dark:text-sky-300">
                {deliveries.data?.onTheWay ?? 0}
              </span>
            </li>
            <li className="flex items-center justify-between py-2.5 text-sm">
              <span>{t('dash.codPending')}</span>
              <span className="font-semibold">
                {formatTaka(deliveries.data?.codPending ?? '0')}
              </span>
            </li>
            <li className="flex items-center justify-between py-2.5 text-sm">
              <span>{t('dash.codUnsettled')}</span>
              <span className="font-semibold">
                {formatTaka(deliveries.data?.codUnsettled ?? '0')}
              </span>
            </li>
          </ul>
        </Widget>

        <Widget
          title={t('dash.recentTx')}
          subtitle={t('dash.recentTxSubtitle')}
          query={recent}
          empty={(recent.data?.items.length ?? 0) === 0}
          emptyMessage={t('dash.recentTxEmpty')}
          skeletonRows={5}
        >
          <ul className="divide-y">
            {recent.data?.items.map((item) => {
              const incoming = item.type === 'SALE' || item.type === 'PAYMENT_IN';
              const Icon =
                item.type === 'SALE' ? ShoppingBag : item.type === 'EXPENSE' ? Receipt : Banknote;
              return (
                <li
                  key={`${item.type}-${item.id}`}
                  className="flex items-center gap-3 py-2.5 text-sm"
                >
                  <span
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                      incoming
                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                        : 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300'
                    }`}
                  >
                    <Icon className="h-4 w-4" aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{item.label}</span>
                    <span className="block text-xs text-muted-foreground">
                      {new Date(item.at).toLocaleString('en-GB', { timeZone: 'Asia/Dhaka' })}
                      {item.branch ? ` · ${item.branch.name}` : ''}
                    </span>
                  </span>
                  <span
                    className={`shrink-0 font-semibold ${
                      incoming ? 'text-emerald-600 dark:text-emerald-400' : 'text-destructive'
                    }`}
                  >
                    {incoming ? '+' : '−'}
                    {formatTaka(item.amount)}
                  </span>
                </li>
              );
            })}
          </ul>
        </Widget>
      </div>

      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <Package className="h-3.5 w-3.5" aria-hidden />
        {t('dash.footerNote')}
      </p>
    </AppShell>
  );
}
