'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { Download, FileText, Printer } from 'lucide-react';
import { useMemo, useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api, type ReportParams } from '@/lib/api';
import { useLang } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { useSessionStore } from '@/stores/session';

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

const labelize = (key: string) =>
  key
    .replace(/([A-Z])/g, ' $1')
    .replace(/^./, (c) => c.toUpperCase())
    .trim();

export default function ReportsPage() {
  const { t } = useLang();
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
            <h2 className="text-lg font-semibold">{table.title}</h2>
            <p className="text-sm text-muted-foreground">
              {table.range.from} {t('reports.rangeTo')} {table.range.to} (Asia/Dhaka)
              {branchName ? ` · ${branchName}` : ` · ${t('reports.allBranches')}`}
            </p>

            <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {Object.entries(table.summary).map(([key, value]) => (
                <div key={key} className="rounded-lg bg-muted/50 px-3 py-2">
                  <dt className="text-xs text-muted-foreground">{labelize(key)}</dt>
                  <dd className="text-base font-semibold">{value ?? '—'}</dd>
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
                      <span className="w-24 shrink-0 text-right font-medium">{r.revenue}</span>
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
                          {c.label}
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
                              {row[c.key] ?? '—'}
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
