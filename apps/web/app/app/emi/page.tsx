'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Printer, X } from 'lucide-react';
import { useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { taka } from '@/components/receipt';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type EmiPlan } from '@/lib/api';
import { useLang } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';

const selectClass =
  'flex h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

function statusClass(status: string): string {
  switch (status) {
    case 'RECEIVED':
      return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200';
    case 'CANCELLED':
      return 'bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300';
    default:
      return 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200';
  }
}

export default function EmiPage() {
  const ready = useProtected();
  const { t } = useLang();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState('');
  const [search, setSearch] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<EmiPlan | null>(null);
  const [settleAmount, setSettleAmount] = useState('');
  const [settleReference, setSettleReference] = useState('');

  const summary = useQuery({
    queryKey: ['emi-summary'],
    queryFn: () => api.emiSummary(),
    enabled: ready,
  });
  const data = useQuery({
    queryKey: ['emi-plans', filter, search],
    queryFn: () =>
      api.emiPlans({
        ...(filter ? { settlementStatus: filter } : {}),
        ...(search.trim() ? { search: search.trim() } : {}),
      }),
    enabled: ready,
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['emi-plans'] });
    queryClient.invalidateQueries({ queryKey: ['emi-summary'] });
  };

  const settlement = useMutation({
    mutationFn: (input: { id: string; action: 'RECEIVED' | 'PENDING' }) =>
      api.emiSettlement(input.id, {
        action: input.action,
        ...(input.action === 'RECEIVED' && settleAmount.trim()
          ? { amount: Number(settleAmount) }
          : {}),
        ...(settleReference.trim() ? { reference: settleReference.trim() } : {}),
      }),
    onSuccess: (plan) => {
      setNotice(t('emi.saved'));
      setError(null);
      setSelected(plan);
      setSettleAmount('');
      setSettleReference('');
      invalidate();
    },
    onError: (e: Error) => setError(e.message),
  });

  const statusLabel = (status: string) =>
    status === 'RECEIVED'
      ? t('emi.statusReceived')
      : status === 'CANCELLED'
        ? t('emi.statusCancelled')
        : t('emi.statusPending');

  const openDetail = async (plan: EmiPlan) => {
    setSelected(plan);
    setSettleAmount(plan.settlementExpectedAmount);
    try {
      setSelected(await api.emiPlan(plan.id));
    } catch {
      // List row already carries the schedule; detail refresh is best-effort.
    }
  };

  return (
    <AppShell>
      <div className="mx-auto w-full max-w-6xl space-y-4 p-4">
        <div>
          <h1 className="text-lg font-semibold">{t('emi.title')}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t('emi.subtitle')}</p>
        </div>
        {notice ? (
          <p className="rounded-md bg-emerald-100 px-3 py-2 text-sm text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100">
            {notice}
          </p>
        ) : null}
        {error ? (
          <p className="rounded-md bg-red-100 px-3 py-2 text-sm text-red-900 dark:bg-red-950 dark:text-red-100">
            {error}
          </p>
        ) : null}

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-xl border p-3">
            <p className="text-xs text-muted-foreground">{t('emi.pendingSettlement')}</p>
            <p className="text-lg font-semibold">{taka(summary.data?.pendingSettlement ?? 0)}</p>
            <p className="text-xs text-muted-foreground">
              {summary.data?.pendingCount ?? 0} {t('emi.plans')}
            </p>
          </div>
          <div className="rounded-xl border p-3">
            <p className="text-xs text-muted-foreground">{t('emi.receivedSettlement')}</p>
            <p className="text-lg font-semibold">{taka(summary.data?.receivedSettlement ?? 0)}</p>
            <p className="text-xs text-muted-foreground">
              {summary.data?.receivedCount ?? 0} {t('emi.plans')}
            </p>
          </div>
          <div className="rounded-xl border p-3">
            <p className="text-xs text-muted-foreground">{t('emi.financedTotal')}</p>
            <p className="text-lg font-semibold">{taka(summary.data?.financedTotal ?? 0)}</p>
          </div>
          <div className="rounded-xl border p-3">
            <p className="text-xs text-muted-foreground">{t('emi.statusCancelled')}</p>
            <p className="text-lg font-semibold">{summary.data?.cancelledCount ?? 0}</p>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <Input
            className="min-w-0 flex-1 basis-56"
            placeholder={t('emi.search')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select
            className={`${selectClass} w-auto`}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            aria-label={t('emi.all')}
          >
            <option value="">{t('emi.all')}</option>
            <option value="PENDING">{t('emi.statusPending')}</option>
            <option value="RECEIVED">{t('emi.statusReceived')}</option>
            <option value="CANCELLED">{t('emi.statusCancelled')}</option>
          </select>
        </div>

        {data.isLoading ? <p className="text-sm">{t('emi.loading')}</p> : null}
        {data.data && data.data.items.length === 0 ? (
          <p className="rounded-xl border p-6 text-center text-sm text-muted-foreground">
            {t('emi.empty')}
          </p>
        ) : null}

        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-b bg-muted/50 text-left">
                <th className="px-3 py-2">EMI</th>
                <th className="px-3 py-2">{t('emi.customer')}</th>
                <th className="px-3 py-2">{t('emi.bank')}</th>
                <th className="px-3 py-2 text-right">{t('emi.principal')}</th>
                <th className="px-3 py-2 text-right">{t('emi.monthly')}</th>
                <th className="px-3 py-2 text-right">{t('emi.settlementExpected')}</th>
                <th className="px-3 py-2">{t('emi.statusPending')}</th>
              </tr>
            </thead>
            <tbody>
              {(data.data?.items ?? []).map((plan) => (
                <tr
                  key={plan.id}
                  className="cursor-pointer border-b last:border-0 hover:bg-muted/40"
                  onClick={() => openDetail(plan)}
                >
                  <td className="px-3 py-2 font-medium">
                    {plan.number}
                    <span className="block text-xs text-muted-foreground">
                      {plan.sale?.invoiceNo ?? ''}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    {plan.customer?.name ?? '—'}
                    <span className="block text-xs text-muted-foreground">
                      {plan.customer?.phone ?? ''}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    {plan.bankName}
                    <span className="block text-xs text-muted-foreground">
                      {plan.tenureMonths} {t('emi.months')} · {plan.annualRatePercent}%
                    </span>
                  </td>
                  <td className="px-3 py-2 text-right">{taka(plan.principalAmount)}</td>
                  <td className="px-3 py-2 text-right">{taka(plan.monthlyEmiAmount)}</td>
                  <td className="px-3 py-2 text-right">{taka(plan.settlementExpectedAmount)}</td>
                  <td className="px-3 py-2">
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusClass(plan.settlementStatus)}`}
                    >
                      {statusLabel(plan.settlementStatus)}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {selected ? (
          <div className="rounded-xl border p-4">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <p className="mr-auto font-semibold">
                {selected.number} · {selected.bankName} · {selected.tenureMonths} {t('emi.months')}
              </p>
              <Button size="sm" variant="outline" onClick={() => window.print()}>
                <Printer className="mr-1 h-4 w-4" aria-hidden /> {t('emi.printSchedule')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setSelected(null)}
                aria-label="Close"
              >
                <X className="h-4 w-4" aria-hidden />
              </Button>
            </div>
            <div id="receipt-print" className="space-y-3 bg-white p-3 text-black">
              <div className="grid grid-cols-2 gap-2 text-sm md:grid-cols-4">
                <p>
                  <span className="block text-xs text-neutral-500">{t('emi.customer')}</span>
                  {selected.customer?.name ?? '—'} {selected.customer?.phone ?? ''}
                </p>
                <p>
                  <span className="block text-xs text-neutral-500">{t('emi.invoice')}</span>
                  {selected.sale?.invoiceNo ?? '—'}
                </p>
                <p>
                  <span className="block text-xs text-neutral-500">{t('emi.principal')}</span>
                  {taka(selected.principalAmount)}
                </p>
                <p>
                  <span className="block text-xs text-neutral-500">{t('emi.monthly')}</span>
                  {taka(selected.monthlyEmiAmount)}
                </p>
                <p>
                  <span className="block text-xs text-neutral-500">{t('emi.rate')}</span>
                  {selected.annualRatePercent}%
                </p>
                <p>
                  <span className="block text-xs text-neutral-500">{t('emi.interest')}</span>
                  {taka(selected.totalInterestAmount)}
                </p>
                <p>
                  <span className="block text-xs text-neutral-500">{t('emi.fee')}</span>
                  {taka(selected.processingFeeAmount)}
                </p>
                <p>
                  <span className="block text-xs text-neutral-500">{t('emi.totalPayable')}</span>
                  {taka(selected.totalPayableAmount)}
                </p>
                {selected.cardReference ? (
                  <p>
                    <span className="block text-xs text-neutral-500">{t('emi.cardRef')}</span>
                    {selected.cardReference}
                  </p>
                ) : null}
              </div>
              <p className="text-sm font-semibold">{t('emi.schedule')}</p>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[520px] text-sm">
                  <thead>
                    <tr className="border-y bg-neutral-100 text-left">
                      <th className="py-1 pr-2">#</th>
                      <th className="py-1 pr-2">{t('emi.dueDate')}</th>
                      <th className="py-1 pr-2 text-right">{t('emi.amount')}</th>
                      <th className="py-1 pr-2 text-right">{t('emi.principal')}</th>
                      <th className="py-1 pr-2 text-right">{t('emi.interest')}</th>
                      <th className="py-1 text-right">{t('emi.balance')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selected.schedule.map((row) => (
                      <tr key={row.sequence} className="border-b">
                        <td className="py-1 pr-2">{row.sequence}</td>
                        <td className="py-1 pr-2">{row.dueDate}</td>
                        <td className="py-1 pr-2 text-right">{taka(row.amount)}</td>
                        <td className="py-1 pr-2 text-right">{taka(row.principal)}</td>
                        <td className="py-1 pr-2 text-right">{taka(row.interest)}</td>
                        <td className="py-1 text-right">{taka(row.balanceAfter)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {selected.settlementStatus === 'PENDING' ? (
              <div className="mt-4 flex flex-wrap items-end gap-2">
                <div className="min-w-0 basis-40">
                  <Label htmlFor="settle-amount">{t('emi.settlementAmount')}</Label>
                  <Input
                    id="settle-amount"
                    inputMode="decimal"
                    value={settleAmount}
                    onChange={(e) => setSettleAmount(e.target.value)}
                  />
                </div>
                <div className="min-w-0 basis-48">
                  <Label htmlFor="settle-ref">{t('emi.settlementReference')}</Label>
                  <Input
                    id="settle-ref"
                    value={settleReference}
                    onChange={(e) => setSettleReference(e.target.value)}
                  />
                </div>
                <Button
                  disabled={settlement.isPending}
                  onClick={() => settlement.mutate({ id: selected.id, action: 'RECEIVED' })}
                >
                  {t('emi.markReceived')}
                </Button>
              </div>
            ) : null}
            {selected.settlementStatus === 'RECEIVED' ? (
              <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
                <p>
                  {t('emi.settlementReceived')}:{' '}
                  <strong>{taka(selected.settlementReceivedAmount ?? 0)}</strong>
                  {selected.settlementReference ? ` · ${selected.settlementReference}` : ''}
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={settlement.isPending}
                  onClick={() => settlement.mutate({ id: selected.id, action: 'PENDING' })}
                >
                  {t('emi.undoSettlement')}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </AppShell>
  );
}
