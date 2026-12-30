'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Banknote, Printer } from 'lucide-react';
import { useEffect, useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { useBusiness } from '@/lib/use-business';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type DayClosing } from '@/lib/api';
import { useLang } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { useSessionStore } from '@/stores/session';

const selectClass =
  'flex h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

const num = (v: string | undefined) => Number(v ?? 0);

export default function DayClosingPage() {
  const { money: taka, today: businessToday, currencyLabel } = useBusiness();
  const ready = useProtected();
  const { t } = useLang();
  const queryClient = useQueryClient();
  const shellBranchId = useSessionStore((s) => s.branchId);
  const [date, setDate] = useState(() => businessToday());
  const [branchId, setBranchId] = useState<string>('');
  const [opening, setOpening] = useState('');
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const branches = useQuery({
    queryKey: ['branches'],
    queryFn: () => api.branches(),
    enabled: ready,
  });
  useEffect(() => {
    if (!branchId && branches.data?.length) {
      const preferred =
        branches.data.find((b) => b.id === shellBranchId) ??
        branches.data.find((b) => b.isMain) ??
        branches.data[0];
      if (preferred) setBranchId(preferred.id);
    }
  }, [branches.data, branchId, shellBranchId]);

  const preview = useQuery({
    queryKey: ['day-closing-preview', date, branchId],
    queryFn: () => api.dayClosingPreview({ date, branchId: branchId || undefined }),
    enabled: ready && Boolean(branchId),
  });
  const history = useQuery({
    queryKey: ['day-closings', branchId],
    queryFn: () => api.dayClosings({ branchId: branchId || undefined, limit: '30' }),
    enabled: ready && Boolean(branchId),
  });

  // Seed opening cash from the preview (previous closing) whenever the
  // date/branch changes; the user can still edit it before closing.
  const previewOpening = preview.data?.openingCash;
  useEffect(() => {
    if (previewOpening !== undefined) setOpening(String(num(previewOpening)));
  }, [previewOpening, date, branchId]);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['day-closing-preview'] });
    queryClient.invalidateQueries({ queryKey: ['day-closings'] });
  };
  const close = useMutation({
    mutationFn: () =>
      api.closeDay({
        date,
        branchId: branchId || undefined,
        openingCash: Number(opening || 0),
        countedCash: Number(counted || 0),
        note: note.trim() || undefined,
      }),
    onSuccess: () => {
      setNotice(t('dayClosing.closed'));
      setError(null);
      setCounted('');
      setNote('');
      invalidate();
    },
    onError: (e: Error) => setError(e.message),
  });
  const reopen = useMutation({
    mutationFn: (id: string) => api.reopenDayClosing(id),
    onSuccess: () => {
      setNotice(t('dayClosing.reopened'));
      setError(null);
      invalidate();
    },
    onError: (e: Error) => setError(e.message),
  });

  const p = preview.data;
  const existing = p?.existingClosing ?? null;
  const openingNum = Number(opening || 0);
  const expected = p ? num(p.expectedCash) - num(p.openingCash) + openingNum : 0;
  const countedNum = counted === '' ? null : Number(counted);
  const difference = countedNum === null ? null : countedNum - expected;
  const diffClass =
    difference === null
      ? ''
      : difference === 0
        ? 'text-emerald-600 dark:text-emerald-400'
        : difference < 0
          ? 'text-red-600 dark:text-red-400'
          : 'text-amber-600 dark:text-amber-400';
  const diffLabel =
    difference === null
      ? '—'
      : difference === 0
        ? t('dayClosing.matched')
        : `${difference < 0 ? t('dayClosing.shortage') : t('dayClosing.excess')} ${taka(Math.abs(difference))}`;

  const cards = p
    ? [
        { label: t('dayClosing.cashSales'), value: taka(p.cashSales) },
        { label: t('dayClosing.dueCollections'), value: taka(p.cashDueCollections) },
        { label: t('dayClosing.cashExpenses'), value: taka(p.cashExpenses) },
        { label: t('dayClosing.refunds'), value: taka(p.cashRefunds) },
        { label: t('dayClosing.card'), value: taka(p.cardTotal) },
        { label: t('dayClosing.mobile'), value: taka(p.mobileTotal) },
        { label: t('dayClosing.bank'), value: taka(p.bankTotal) },
        { label: t('dayClosing.totalSales'), value: `${taka(p.totalSales)} (${p.orders})` },
      ]
    : [];

  const summaryRows: { label: string; value: string }[] = p
    ? [
        { label: currencyLabel(t('dayClosing.openingCash')), value: taka(openingNum) },
        { label: t('dayClosing.cashSales'), value: taka(p.cashSales) },
        { label: t('dayClosing.dueCollections'), value: taka(p.cashDueCollections) },
        { label: t('dayClosing.otherCashIn'), value: taka(p.otherCashIn) },
        { label: t('dayClosing.cashExpenses'), value: `− ${taka(p.cashExpenses)}` },
        { label: t('dayClosing.refunds'), value: `− ${taka(p.cashRefunds)}` },
        { label: t('dayClosing.payouts'), value: `− ${taka(p.cashPayouts)}` },
        { label: t('dayClosing.expectedCash'), value: taka(expected) },
        {
          label: currencyLabel(t('dayClosing.countedCash')),
          value: existing ? taka(existing.countedCash) : countedNum === null ? '—' : taka(countedNum),
        },
        {
          label: t('dayClosing.difference'),
          value: existing ? taka(existing.difference) : diffLabel,
        },
      ]
    : [];

  const historyRow = (row: DayClosing) => {
    const diff = num(row.difference);
    return (
      <tr key={row.id} className="border-b last:border-0">
        <td className="whitespace-nowrap py-2 pr-2">{row.businessDate}</td>
        <td className="py-2 pr-2 text-right">{taka(row.totalSales)}</td>
        <td className="py-2 pr-2 text-right">{taka(row.expectedCash)}</td>
        <td className="py-2 pr-2 text-right">{taka(row.countedCash)}</td>
        <td
          className={`py-2 pr-2 text-right font-medium ${
            diff === 0
              ? 'text-emerald-600 dark:text-emerald-400'
              : diff < 0
                ? 'text-red-600 dark:text-red-400'
                : 'text-amber-600 dark:text-amber-400'
          }`}
        >
          {taka(row.difference)}
        </td>
        <td className="hidden py-2 pr-2 sm:table-cell">{row.closedBy?.name ?? '—'}</td>
        <td className="py-2 text-right print:hidden">
          <Button
            size="sm"
            variant="outline"
            disabled={reopen.isPending}
            onClick={() => {
              if (window.confirm(t('dayClosing.confirmReopen'))) reopen.mutate(row.id);
            }}
          >
            {t('dayClosing.reopen')}
          </Button>
        </td>
      </tr>
    );
  };

  return (
    <AppShell>
      <div className="space-y-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3 print:hidden">
          <div>
            <h1 className="flex items-center gap-2 text-xl font-semibold">
              <Banknote className="h-5 w-5" /> {t('dayClosing.title')}
            </h1>
            <p className="text-sm text-muted-foreground">{t('dayClosing.subtitle')}</p>
          </div>
          <Button variant="outline" onClick={() => window.print()} disabled={!p}>
            <Printer className="mr-2 h-4 w-4" /> {t('dayClosing.print')}
          </Button>
        </div>

        {notice && <p className="text-sm text-emerald-600 print:hidden">{notice}</p>}
        {error && <p className="text-sm text-red-600 print:hidden">{error}</p>}
        {preview.isError && (
          <p className="text-sm text-red-600 print:hidden">{t('dayClosing.loadError')}</p>
        )}

        <div className="grid grid-cols-1 gap-3 rounded-xl border bg-card p-4 sm:grid-cols-2 print:hidden">
          <div className="min-w-0 space-y-1">
            <Label htmlFor="dc-date">{t('dayClosing.date')}</Label>
            <Input
              id="dc-date"
              type="date"
              value={date}
              max={businessToday()}
              onChange={(e) => setDate(e.target.value)}
            />
          </div>
          <div className="min-w-0 space-y-1">
            <Label htmlFor="dc-branch">{t('dayClosing.branch')}</Label>
            <select
              id="dc-branch"
              className={selectClass}
              value={branchId}
              onChange={(e) => setBranchId(e.target.value)}
            >
              {(branches.data ?? []).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {existing && (
          <p className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200 print:hidden">
            {t('dayClosing.alreadyClosed')} {currencyLabel(t('dayClosing.countedCash'))}: {taka(existing.countedCash)} ·{' '}
            {t('dayClosing.difference')}: {taka(existing.difference)}
          </p>
        )}

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {cards.map((c) => (
            <div key={c.label} className="min-w-0 rounded-xl border bg-card p-3">
              <p className="truncate text-xs text-muted-foreground">{c.label}</p>
              <p className="truncate text-base font-semibold sm:text-lg">{c.value}</p>
            </div>
          ))}
        </div>

        <div className="rounded-xl border bg-card p-4 print:border-0 print:p-0">
          <p className="mb-3 hidden text-lg font-semibold print:block">
            {t('dayClosing.title')} — {date}
            {p ? ` · ${p.branch.name}` : ''}
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 print:hidden">
            <div className="min-w-0 space-y-1">
              <Label htmlFor="dc-opening">{currencyLabel(t('dayClosing.openingCash'))}</Label>
              <Input
                id="dc-opening"
                type="number"
                inputMode="decimal"
                min="0"
                step="0.01"
                value={opening}
                onChange={(e) => setOpening(e.target.value)}
                disabled={Boolean(existing)}
              />
              {p?.openingSource === 'previousClosing' && (
                <p className="text-xs text-muted-foreground">{t('dayClosing.openingFromPrevious')}</p>
              )}
            </div>
            <div className="min-w-0 space-y-1">
              <Label htmlFor="dc-counted">{currencyLabel(t('dayClosing.countedCash'))}</Label>
              <Input
                id="dc-counted"
                type="number"
                inputMode="decimal"
                min="0"
                step="0.01"
                value={counted}
                onChange={(e) => setCounted(e.target.value)}
                disabled={Boolean(existing)}
              />
            </div>
          </div>

          <dl className="mt-4 space-y-1 text-sm">
            {summaryRows.map((row) => (
              <div key={row.label} className="flex items-center justify-between gap-3">
                <dt className="min-w-0 truncate text-muted-foreground">{row.label}</dt>
                <dd className="whitespace-nowrap font-medium">{row.value}</dd>
              </div>
            ))}
          </dl>
          <p className={`mt-3 text-base font-semibold ${existing ? '' : diffClass} print:hidden`}>
            {t('dayClosing.difference')}: {existing ? taka(existing.difference) : diffLabel}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">{t('dayClosing.formula')}</p>

          {!existing && (
            <div className="mt-4 space-y-3 print:hidden">
              <div className="space-y-1">
                <Label htmlFor="dc-note">{t('dayClosing.note')}</Label>
                <Input id="dc-note" value={note} onChange={(e) => setNote(e.target.value)} />
              </div>
              <Button
                className="w-full sm:w-auto"
                disabled={!p || counted === '' || close.isPending}
                onClick={() => {
                  if (window.confirm(t('dayClosing.confirmClose'))) close.mutate();
                }}
              >
                {close.isPending ? t('dayClosing.closing') : t('dayClosing.closeDay')}
              </Button>
            </div>
          )}
        </div>

        <div className="rounded-xl border bg-card p-4">
          <h2 className="mb-2 text-base font-semibold">{t('dayClosing.history')}</h2>
          {history.data && history.data.items.length === 0 && (
            <p className="py-4 text-center text-sm text-muted-foreground">{t('dayClosing.noHistory')}</p>
          )}
          {history.data && history.data.items.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b text-xs text-muted-foreground">
                    <th className="py-2 pr-2 font-medium">{t('dayClosing.date')}</th>
                    <th className="py-2 pr-2 text-right font-medium">{t('dayClosing.totalSales')}</th>
                    <th className="py-2 pr-2 text-right font-medium">{t('dayClosing.expectedCash')}</th>
                    <th className="py-2 pr-2 text-right font-medium">{currencyLabel(t('dayClosing.countedCash'))}</th>
                    <th className="py-2 pr-2 text-right font-medium">{t('dayClosing.difference')}</th>
                    <th className="hidden py-2 pr-2 font-medium sm:table-cell">{t('dayClosing.closedBy')}</th>
                    <th className="py-2 print:hidden" />
                  </tr>
                </thead>
                <tbody>{history.data.items.map(historyRow)}</tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </AppShell>
  );
}
