'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { Download, FileText, Printer } from 'lucide-react';
import { useMemo, useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api, type ReportParams } from '@/lib/api';
import { useProtected } from '@/lib/use-protected';
import { useSessionStore } from '@/stores/session';

const REPORTS = [
  { value: 'sales', label: 'Sales (daily / monthly / yearly)' },
  { value: 'profit-loss', label: 'Profit and loss' },
  { value: 'vat', label: 'VAT sales register (Mushak-style)' },
  { value: 'inventory-valuation', label: 'Inventory valuation' },
  { value: 'stock-movement', label: 'Stock movement' },
  { value: 'purchases', label: 'Purchase report' },
  { value: 'customers', label: 'Customer report' },
  { value: 'suppliers', label: 'Supplier report' },
  { value: 'employees', label: 'Employee report' },
] as const;

const PRESETS = [
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: 'last7', label: 'Last 7 days' },
  { value: 'last30', label: 'Last 30 days' },
  { value: 'custom', label: 'Custom range' },
] as const;

const selectClass =
  'flex h-9 rounded-md border border-input bg-background px-2 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

const labelize = (key: string) =>
  key
    .replace(/([A-Z])/g, ' $1')
    .replace(/^./, (c) => c.toUpperCase())
    .trim();

export default function ReportsPage() {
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
      ...(preset === 'custom' ? { preset, from: from || undefined, to: to || undefined } : { preset }),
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
    onError: (err) => setDownloadError(err instanceof Error ? err.message : 'Download failed'),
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
            <h1 className="text-xl font-semibold">Reports</h1>
            <p className="text-sm text-muted-foreground">
              Real database-backed reports{branchName ? ` · ${branchName}` : ' · all branches'}.
              Use the branch selector above to filter.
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
              <Printer className="mr-1.5 h-4 w-4" /> Print
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4 print:hidden">
          <label className="space-y-1 text-sm">
            <span className="font-medium">Report</span>
            <select
              className={selectClass}
              value={report}
              onChange={(e) => setReport(e.target.value)}
            >
              {REPORTS.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-medium">Period</span>
            <select
              className={selectClass}
              value={preset}
              onChange={(e) => setPreset(e.target.value)}
            >
              {PRESETS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          {preset === 'custom' && (
            <>
              <label className="space-y-1 text-sm">
                <span className="font-medium">From</span>
                <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              </label>
              <label className="space-y-1 text-sm">
                <span className="font-medium">To</span>
                <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
              </label>
            </>
          )}
          {report === 'sales' && (
            <label className="space-y-1 text-sm">
              <span className="font-medium">Grouping</span>
              <select
                className={selectClass}
                value={granularity}
                onChange={(e) => setGranularity(e.target.value)}
              >
                <option value="daily">Daily</option>
                <option value="monthly">Monthly</option>
                <option value="yearly">Yearly</option>
              </select>
            </label>
          )}
          {report === 'stock-movement' && (
            <label className="space-y-1 text-sm">
              <span className="font-medium">Movement type</span>
              <select
                className={selectClass}
                value={movementType}
                onChange={(e) => setMovementType(e.target.value)}
              >
                <option value="">All types</option>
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
                ].map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </label>
          )}
          {customIncomplete && (
            <p className="text-sm text-muted-foreground">Pick both dates for a custom range.</p>
          )}
        </div>

        {downloadError && <p className="text-sm text-destructive print:hidden">{downloadError}</p>}

        {data.isLoading && (
          <div className="space-y-2" aria-label="Loading report">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-10 animate-pulse rounded-lg bg-muted" />
            ))}
          </div>
        )}
        {data.isError && (
          <div className="rounded-xl border bg-card p-6 text-center">
            <p className="text-destructive">
              {data.error instanceof Error ? data.error.message : 'Could not load this report.'}
            </p>
            <Button className="mt-3" variant="outline" onClick={() => data.refetch()}>
              Retry
            </Button>
          </div>
        )}

        {table && (
          <section id="report-print" className="rounded-xl border bg-card p-4 print:border-0 print:p-0 print:shadow-none">
            <h2 className="text-lg font-semibold">{table.title}</h2>
            <p className="text-sm text-muted-foreground">
              {table.range.from} to {table.range.to} (Asia/Dhaka)
              {branchName ? ` · ${branchName}` : ' · all branches'}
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
              <div className="mt-4 space-y-1 print:hidden" aria-label="Revenue by period chart">
                {table.rows
                  .filter((r) => r.period !== 'TOTAL')
                  .slice(-31)
                  .map((r) => (
                    <div key={String(r.period)} className="flex items-center gap-2 text-xs">
                      <span className="w-20 shrink-0 text-muted-foreground">{r.period}</span>
                      <div className="h-3 flex-1 rounded bg-muted">
                        <div
                          className="h-3 rounded bg-primary"
                          style={{ width: `${Math.max(1, (Number(r.revenue ?? 0) / maxBar) * 100)}%` }}
                        />
                      </div>
                      <span className="w-24 shrink-0 text-right font-medium">{r.revenue}</span>
                    </div>
                  ))}
              </div>
            )}

            {table.rows.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">
                No data in this period yet — this report fills in as real transactions happen.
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
            {table.notes && (
              <p className="mt-3 text-xs text-muted-foreground">{table.notes}</p>
            )}
          </section>
        )}
      </div>
    </AppShell>
  );
}
