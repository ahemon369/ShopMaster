'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { Download, FileText, Printer } from 'lucide-react';
import { useMemo, useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api, type ReportParams } from '@/lib/api';
import { formatMoney } from '@/lib/billing-format';
import { useLang } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { useSessionStore } from '@/stores/session';
import { useBusiness } from '@/lib/use-business';

const REPORTS = [
  { value: 'sales', labelKey: 'reports.salesReport' },
  { value: 'profit-loss', labelKey: 'reports.profitLoss' },
  { value: 'vat', labelKey: 'reports.vatRegister' },
  { value: 'inventory-valuation', labelKey: 'reports.inventoryValuation' },
  { value: 'stock-movement', labelKey: 'reports.stockMovement' },
  { value: 'purchases', labelKey: 'reports.purchaseReport' },
  { value: 'customers', labelKey: 'reports.customerReport' },
  { value: 'suppliers', labelKey: 'reports.supplierReport' },
  { value: 'employees', labelKey: 'reports.employeeReport' },
] as const;

const PRESETS = [
  { value: 'today', labelKey: 'reports.today' },
  { value: 'yesterday', labelKey: 'reports.yesterday' },
  { value: 'last7', labelKey: 'reports.last7' },
  { value: 'last30', labelKey: 'reports.last30' },
  { value: 'custom', labelKey: 'reports.customRange' },
] as const;

const selectClass =
  'flex h-9 rounded-md border border-input bg-background px-2 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';


// API report titles/columns/summary keys are English; map for display in BN.
const BN_TITLES: Record<string, string> = {
  'Sales report (daily)': 'বিক্রি রিপোর্ট (দৈনিক)',
  'Sales report (monthly)': 'বিক্রি রিপোর্ট (মাসিক)',
  'Sales report (yearly)': 'বিক্রি রিপোর্ট (বার্ষিক)',
  'VAT sales register': 'ভ্যাট বিক্রি রেজিস্টার',
  'Profit and loss': 'লাভ ও ক্ষতি',
  'Inventory valuation (current stock)': 'মজুদের মূল্যায়ন (বর্তমান মজুদ)',
  'Stock movement': 'মজুদ চলাচল',
  'Purchase report': 'ক্রয় রিপোর্ট',
  'Customer report': 'ক্রেতা রিপোর্ট',
  'Supplier report': 'সরবরাহকারী রিপোর্ট',
  'Employee report': 'কর্মচারী রিপোর্ট',
};
const BN_COLUMNS: Record<string, string> = {
  period: 'সময়কাল', sales: 'বিক্রি (৳)', revenue: 'আয় (৳)', orders: 'অর্ডার',
  cogs: 'পণ্যের খরচ (৳)', grossProfit: 'মোট লাভ (৳)', date: 'তারিখ', invoiceNo: 'ইনভয়েস',
  customer: 'ক্রেতা', taxable: 'করযোগ্য (৳)', vatRatePercent: 'ভ্যাট %', vat: 'ভ্যাট (৳)',
  total: 'সর্বমোট (৳)', returned: 'ফেরত (৳)', item: 'খাত', current: 'চলতি সময় (৳)',
  previous: 'আগের সময় (৳)', category: 'ক্যাটাগরি', units: 'পরিমাণ', costValue: 'ক্রয়মূল্য (৳)',
  retailValue: 'খুচরা মূল্য (৳)', margin: 'মার্জিন (৳)', type: 'ধরন', product: 'পণ্য',
  location: 'অবস্থান', quantityDelta: 'পরিমাণের পরিবর্তন', balanceAfter: 'পরের ব্যালেন্স',
  valueAtCost: 'ক্রয়মূল্যে মূল্য (৳)', reason: 'কারণ', supplier: 'সরবরাহকারী',
  purchasedValue: 'ক্রয়ের মূল্য (৳)', dueAmount: 'সময়কালে বাকি (৳)', currentBalance: 'বর্তমান ব্যালেন্স (৳)',
  currentDue: 'বর্তমান বাকি (৳)', paidInRange: 'সময়কালে আদায় (৳)', salesOrders: 'বিক্রির অর্ডার',
  salesValue: 'বিক্রির মূল্য (৳)', employee: 'কর্মচারী', designation: 'পদবি', phone: 'ফোন',
  present: 'উপস্থিত', absent: 'অনুপস্থিত', late: 'দেরি', halfDay: 'অর্ধদিন', leave: 'ছুটি',
  salaryPaid: 'বেতন দেওয়া (৳)', deductions: 'কর্তন (৳)', paid: 'পরিশোধ (৳)',
  purchased: 'ক্রয় (৳)', branch: 'শাখা', group: 'গ্রুপ', activityCount: 'কার্যক্রম লগ',
};
const BN_SUMMARY: Record<string, string> = {
  totalSales: 'মোট বিক্রি', totalRevenue: 'মোট আয়', totalOrders: 'মোট অর্ডার',
  totalCogs: 'মোট পণ্যের খরচ (COGS)', collectedAmount: 'আদায় (ফেরত বাদে)', totalGrossProfit: 'মোট লাভ', avgBasket: 'গড় ঝুড়ি',
  revenue: 'আয়', cogs: 'পণ্যের খরচ', grossProfit: 'মোট লাভ', expenses: 'খরচ',
  netProfit: 'নিট লাভ', totalReceivable: 'মোট পাওনা', totalPayable: 'মোট দেনা',
  purchasedValue: 'ক্রয়ের মূল্য', totalSalaryPaid: 'মোট বেতন দেওয়া',
  totalCostValue: 'মোট ক্রয়মূল্য', totalRetailValue: 'মোট খুচরা মূল্য',
  totalTaxable: 'মোট করযোগ্য', totalVat: 'মোট ভ্যাট', totalReturned: 'মোট ফেরত',
  previousRevenue: 'আগের আয়', revenueDeltaPercent: 'আয়ের পরিবর্তন %',
  ordersDeltaPercent: 'অর্ডারের পরিবর্তন %', netProfitDeltaPercent: 'নিট লাভের পরিবর্তন %',
  customersWithDue: 'বাকি থাকা ক্রেতা', customersWithPurchases: 'ক্রয় করা ক্রেতা',
  dueAmount: 'বাকির পরিমাণ', employees: 'কর্মচারী', inQuantity: 'ঢুকেছে (পরিমাণ)',
  inValueAtCost: 'ঢুকেছে (ক্রয়মূল্যে)', invoices: 'ইনভয়েস', itemCount: 'আইটেম সংখ্যা',
  movements: 'চলাচল', netQuantity: 'নিট পরিমাণ', orders: 'অর্ডার',
  otherIncome: 'অন্যান্য আয়', outQuantity: 'বেরিয়েছে (পরিমাণ)', outValueAtCost: 'বেরিয়েছে (ক্রয়মূল্যে)',
  paidAmount: 'পরিশোধিত পরিমাণ', potentialMargin: 'সম্ভাব্য মার্জিন',
  suppliersWithDue: 'বাকি থাকা সরবরাহকারী', totalAbsent: 'মোট অনুপস্থিত',
  totalAdvance: 'মোট অগ্রিম', totalCost: 'মোট খরচ', totalExpenses: 'মোট ব্যয়',
  totalPurchased: 'মোট ক্রয়', totalRetail: 'মোট খুচরা মূল্য', totalSalesValue: 'মোট বিক্রির মূল্য',
  totalUnits: 'মোট পরিমাণ',
};

// Display formatting only — CSV/PDF exports keep raw numeric values.
const MONEY_KEYS = new Set([
  'sales', 'revenue', 'cogs', 'grossProfit', 'taxable', 'vat', 'total',
  'returned', 'current', 'previous', 'costValue', 'retailValue', 'margin',
  'valueAtCost', 'purchasedValue', 'dueAmount', 'currentBalance',
  'currentDue', 'paidInRange', 'salesValue', 'salaryPaid', 'deductions',
  'paid', 'purchased', 'totalSales', 'totalRevenue', 'totalCogs',
  'totalGrossProfit', 'avgBasket', 'expenses', 'netProfit',
  'totalReceivable', 'totalPayable', 'totalSalaryPaid', 'totalCostValue',
  'totalRetailValue', 'totalTaxable', 'totalVat', 'totalReturned',
  'previousRevenue', 'inValueAtCost', 'otherIncome', 'outValueAtCost',
  'paidAmount', 'potentialMargin', 'totalAdvance', 'totalCost', 'collectedAmount',
  'totalExpenses', 'totalPurchased', 'totalRetail', 'totalSalesValue',
]);
const PERCENT_KEYS = new Set([
  'vatRatePercent', 'revenueDeltaPercent', 'ordersDeltaPercent',
  'netProfitDeltaPercent',
]);

const TEXT_KEYS = new Set(['period', 'date', 'invoiceNo', 'phone', 'item', 'type']);

function formatReportValue(key: string, value: unknown, currency = 'BDT'): string {
  if (value === null || value === undefined || value === '') return '—';
  if (TEXT_KEYS.has(key)) return String(value);
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || typeof value === 'boolean') return String(value);
  if (MONEY_KEYS.has(key)) return formatMoney(num, currency);
  if (PERCENT_KEYS.has(key)) return `${num.toLocaleString('en-IN', { maximumFractionDigits: 2 })}%`;
  return num.toLocaleString('en-IN', { maximumFractionDigits: 2 });
}

const EN_SUMMARY: Record<string, string> = {
  totalCogs: 'Total COGS',
  collectedAmount: 'Collected (net of refunds)',
};
const labelize = (key: string) =>
  EN_SUMMARY[key] ??
  key
    .replace(/([A-Z])/g, ' $1')
    .replace(/^./, (c) => c.toUpperCase())
    .trim();
// Web shows ৳; API column labels keep (Tk) for CSV/PDF (Helvetica has no ৳).
const displayColumnLabel = (label: string, currency = 'BDT') =>
  label.replace(/\(Tk\)/g, currency === 'QAR' ? '(QAR)' : '(৳)');

export default function ReportsPage() {
  const { t, lang } = useLang();
  const { currency, timezone, isHomeRent, money } = useBusiness();
  const rental = useQuery({
    queryKey: ['reports', 'rental-summary'],
    queryFn: () => api.rentalSummary(),
    enabled: isHomeRent,
  });
  const ready = useProtected();
  const branchId = useSessionStore((s) => s.branchId);
  const [report, setReport] = useState<string>('sales');
  const [preset, setPreset] = useState<string>('last30');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [granularity, setGranularity] = useState('daily');
  const [movementType, setMovementType] = useState('');
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const branches = useQuery({ queryKey: ['branches'], queryFn: api.branches, enabled: ready });
  const branchName = branches.data?.find((b) => b.id === branchId)?.name;

  const params: ReportParams = useMemo(
    () => ({
      ...(preset === 'custom'
        ? { preset, from: from || undefined, to: to || undefined }
        : { preset }),
      branchId: branchId ?? undefined,
      ...(report === 'sales' ? { granularity } : {}),
      ...(report === 'stock-movement' && movementType ? { type: movementType } : {}),
      pageSize: 100,
    }),
    [preset, from, to, branchId, report, granularity, movementType],
  );
  const customIncomplete = preset === 'custom' && (!from || !to);

  const data = useQuery({
    queryKey: ['report', report, params],
    queryFn: () => api.report(report, params),
    enabled: ready && !customIncomplete,
  });

  const download = useMutation({
    mutationFn: (format: 'csv' | 'pdf') => api.downloadReport(report, params, format),
    onError: (err) =>
      setDownloadError(err instanceof Error ? err.message : t('reports.downloadFailed')),
    onSuccess: () => setDownloadError(null),
  });

  const table = data.data;
  const maxBar = useMemo(() => {
    if (!table || report !== 'sales') return 0;
    return Math.max(0, ...table.rows.map((r) => Number(r.revenue ?? 0)));
  }, [table, report]);

  return (
    <AppShell>
      <div className="space-y-4 print:space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
          <div>
            <h1 className="text-xl font-semibold">{t('nav.reports')}</h1>
            <p className="text-sm text-muted-foreground">
              {t('reports.subtitle')}
              {branchName ? ` · ${branchName}` : ` · ${t('reports.allBranches')}`}.{' '}
              {t('reports.subtitleHint')}
            </p>
          </div>
          <div className="flex gap-2">
            <Button
              variant="outline"
              onClick={() => download.mutate('csv')}
              disabled={!table || download.isPending}
            >
              <Download className="mr-1.5 h-4 w-4" /> CSV
            </Button>
            <Button
              variant="outline"
              onClick={() => download.mutate('pdf')}
              disabled={!table || download.isPending}
            >
              <FileText className="mr-1.5 h-4 w-4" /> PDF
            </Button>
            <Button variant="outline" onClick={() => window.print()} disabled={!table}>
              <Printer className="mr-1.5 h-4 w-4" /> {t('reports.print')}
            </Button>
          </div>
        </div>

        {isHomeRent && rental.data ? (
          <section className="rounded-xl border bg-card p-4">
            <h2 className="font-semibold">{t('rental.title')} · {rental.data.period} ({currency} · {timezone})</h2>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-sm">
              <p>{t('rental.monthBilled')}: <strong>{money(rental.data.monthBilled)}</strong></p>
              <p>{t('rental.collectedMonth')}: <strong>{money(rental.data.collectedThisMonth)}</strong></p>
              <p>{t('rental.totalDue')}: <strong>{money(rental.data.totalDue)}</strong></p>
              <p>{t('rental.occupancy')}: <strong>{rental.data.occupancyPercent}%</strong> ({rental.data.occupiedUnits}/{rental.data.units})</p>
            </div>
          </section>
        ) : null}
        <div className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4 print:hidden">
          <label className="space-y-1 text-sm">
            <span className="font-medium">{t('reports.report')}</span>
            <select
              className={selectClass}
              value={report}
              onChange={(e) => setReport(e.target.value)}
            >
              {REPORTS.map((r) => (
                <option key={r.value} value={r.value}>
                  {t(r.labelKey)}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-medium">{t('reports.period')}</span>
            <select
              className={selectClass}
              value={preset}
              onChange={(e) => setPreset(e.target.value)}
            >
              {PRESETS.map((p) => (
                <option key={p.value} value={p.value}>
                  {t(p.labelKey)}
                </option>
              ))}
            </select>
          </label>
          {preset === 'custom' && (
            <>
              <label className="space-y-1 text-sm">
                <span className="font-medium">{t('reports.from')}</span>
                <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              </label>
              <label className="space-y-1 text-sm">
                <span className="font-medium">{t('reports.to')}</span>
                <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
              </label>
            </>
          )}
          {report === 'sales' && (
            <label className="space-y-1 text-sm">
              <span className="font-medium">{t('reports.grouping')}</span>
              <select
                className={selectClass}
                value={granularity}
                onChange={(e) => setGranularity(e.target.value)}
              >
                <option value="daily">{t('reports.daily')}</option>
                <option value="monthly">{t('reports.monthly')}</option>
                <option value="yearly">{t('reports.yearly')}</option>
              </select>
            </label>
          )}
          {report === 'stock-movement' && (
            <label className="space-y-1 text-sm">
              <span className="font-medium">{t('reports.movementType')}</span>
              <select
                className={selectClass}
                value={movementType}
                onChange={(e) => setMovementType(e.target.value)}
              >
                <option value="">{t('reports.allTypes')}</option>
                {[
                  'OPENING',
                  'PURCHASE',
                  'SALE',
                  'RETURN_IN',
                  'RETURN_OUT',
                  'PURCHASE_RETURN',
                  'STOCK_IN',
                  'STOCK_OUT',
                  'ADJUSTMENT_IN',
                  'ADJUSTMENT_OUT',
                  'TRANSFER_IN',
                  'TRANSFER_OUT',
                ].map((movement) => (
                  <option key={movement} value={movement}>
                    {t(
                      `reports.movement${movement
                        .split('_')
                        .map((w) => w.charAt(0) + w.slice(1).toLowerCase())
                        .join('')}` as never,
                    )}
                  </option>
                ))}
              </select>
            </label>
          )}
          {customIncomplete && (
            <p className="text-sm text-muted-foreground">{t('reports.pickBothDates')}</p>
          )}
        </div>

        {downloadError && <p className="text-sm text-destructive print:hidden">{downloadError}</p>}

        {data.isLoading && (
          <div className="space-y-2" aria-label={t('reports.loadingReport')}>
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-10 animate-pulse rounded-lg bg-muted" />
            ))}
          </div>
        )}
        {data.isError && (
          <div className="rounded-xl border bg-card p-6 text-center">
            <p className="text-destructive">
              {data.error instanceof Error ? data.error.message : t('reports.couldNotLoad')}
            </p>
            <Button className="mt-3" variant="outline" onClick={() => data.refetch()}>
              {t('reports.retry')}
            </Button>
          </div>
        )}

        {table && (
          <section
            id="report-print"
            className="rounded-xl border bg-card p-4 print:border-0 print:p-0 print:shadow-none"
          >
            <h2 className="text-lg font-semibold">{lang === 'bn' ? BN_TITLES[table.title] ?? table.title : table.title}</h2>
            <p className="text-sm text-muted-foreground">
              {table.range.from} {t('reports.rangeTo')} {table.range.to} ({timezone})
              {branchName ? ` · ${branchName}` : ` · ${t('reports.allBranches')}`}
            </p>

            <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {Object.entries(table.summary).map(([key, value]) => (
                <div key={key} className="rounded-lg bg-muted/50 px-3 py-2">
                  <dt className="text-xs text-muted-foreground">{lang === 'bn' ? BN_SUMMARY[key] ?? labelize(key) : labelize(key)}</dt>
                  <dd className="text-base font-semibold">{formatReportValue(key, value, currency)}</dd>
                </div>
              ))}
            </dl>

            {report === 'sales' && maxBar > 0 && (
              <div className="mt-4 space-y-1 print:hidden" aria-label={t('reports.revenueChart')}>
                {table.rows
                  .filter((r) => r.period !== 'TOTAL')
                  .slice(-31)
                  .map((r) => (
                    <div key={String(r.period)} className="flex items-center gap-2 text-xs">
                      <span className="w-20 shrink-0 text-muted-foreground">{r.period}</span>
                      <div className="h-3 flex-1 rounded bg-muted">
                        <div
                          className="h-3 rounded bg-primary"
                          style={{
                            width: `${Math.max(1, (Number(r.revenue ?? 0) / maxBar) * 100)}%`,
                          }}
                        />
                      </div>
                      <span className="w-28 shrink-0 text-right font-medium">{formatReportValue('revenue', r.revenue, currency)}</span>
                    </div>
                  ))}
              </div>
            )}

            {table.rows.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">
                {t('reports.noData')}
              </p>
            ) : (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-muted-foreground">
                      {table.columns.map((c) => (
                        <th key={c.key} className="px-2 py-2 font-medium">
                          {lang === 'bn' ? (BN_COLUMNS[c.key] ?? displayColumnLabel(c.label, currency)).replace(/\(৳\)/g, currency === 'QAR' ? '(QAR)' : '(৳)') : displayColumnLabel(c.label, currency)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {table.rows.map((row, i) => {
                      const isTotal = Object.values(row).some((v) => v === 'TOTAL');
                      return (
                        <tr
                          key={i}
                          className={`border-b last:border-b-0 ${isTotal ? 'font-semibold' : ''}`}
                        >
                          {table.columns.map((c) => (
                            <td key={c.key} className="px-2 py-2">
                              {formatReportValue(c.key, row[c.key], currency)}
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {table.notes && <p className="mt-3 text-xs text-muted-foreground">{table.notes}</p>}
          </section>
        )}
      </div>
    </AppShell>
  );
}
