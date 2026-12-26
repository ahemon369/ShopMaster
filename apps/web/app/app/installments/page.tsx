'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageCircle, Plus, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { buildInstallmentSchedule, formatBDT } from '@shopmaster/shared';
import { AppShell } from '@/components/app-shell';
import { taka } from '@/components/receipt';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type InstallmentPlan } from '@/lib/api';
import { useLang } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { whatsAppLink } from '@/lib/whatsapp';

const selectClass =
  'flex h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

function statusClass(status: string): string {
  switch (status) {
    case 'PAID':
    case 'COMPLETED':
      return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200';
    case 'OVERDUE':
      return 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200';
    case 'PARTIAL':
      return 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200';
    case 'CANCELLED':
      return 'bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300';
    default:
      return 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200';
  }
}

function defaultStartDate(): string {
  const d = new Date(Date.now() + 30 * 86_400_000);
  return d.toISOString().slice(0, 10);
}

export default function InstallmentsPage() {
  const ready = useProtected();
  const { t, lang } = useLang();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [saleId, setSaleId] = useState('');
  const [months, setMonths] = useState('6');
  const [startDate, setStartDate] = useState(defaultStartDate());
  const [note, setNote] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('CASH');
  const [payReference, setPayReference] = useState('');

  const data = useQuery({
    queryKey: ['installments', filter],
    queryFn: () => api.installments(filter ? { status: filter } : {}),
    enabled: ready,
  });
  const eligible = useQuery({
    queryKey: ['installment-eligible-sales'],
    queryFn: () => api.installmentEligibleSales(),
    enabled: ready && showCreate,
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['installments'] });
    queryClient.invalidateQueries({ queryKey: ['installment-eligible-sales'] });
    queryClient.invalidateQueries({ queryKey: ['customers'] });
    queryClient.invalidateQueries({ queryKey: ['sales'] });
  };

  const create = useMutation({
    mutationFn: () =>
      api.createInstallment({
        saleId,
        months: Number(months),
        startDate,
        note: note.trim() || undefined,
      }),
    onSuccess: (plan) => {
      setNotice(t('installments.created'));
      setError(null);
      setShowCreate(false);
      setSaleId('');
      setNote('');
      setSelectedId(plan.id);
      invalidate();
    },
    onError: (e: Error) => setError(e.message),
  });

  const pay = useMutation({
    mutationFn: (id: string) =>
      api.payInstallment(id, {
        amount: Number(payAmount),
        method: payMethod,
        reference: payReference.trim() || undefined,
      }),
    onSuccess: () => {
      setNotice(t('installments.paidNotice'));
      setError(null);
      setPayAmount('');
      setPayReference('');
      invalidate();
    },
    onError: (e: Error) => setError(e.message),
  });

  const cancel = useMutation({
    mutationFn: (id: string) => api.cancelInstallment(id),
    onSuccess: () => {
      setNotice(t('installments.cancelled'));
      setError(null);
      invalidate();
    },
    onError: (e: Error) => setError(e.message),
  });

  const selectedSale = eligible.data?.items.find((s) => s.id === saleId);
  const preview = useMemo(() => {
    if (!selectedSale) return null;
    try {
      return buildInstallmentSchedule({
        financedPoisha: Math.round(Number(selectedSale.dueAmount) * 100),
        months: Number(months),
        startDate,
      });
    } catch {
      return null;
    }
  }, [selectedSale, months, startDate]);

  const selected: InstallmentPlan | undefined = data.data?.items.find((p) => p.id === selectedId);

  const reminderMessage = (plan: InstallmentPlan) => {
    const name = plan.customer?.name ?? '';
    const inv = plan.sale?.invoiceNo ?? '';
    const amount = taka(plan.overdueCount > 0 ? plan.overdueAmount : (plan.nextDueAmount ?? '0'));
    const date = plan.nextDueDate ?? '';
    return lang === 'bn'
      ? `আসসালামু আলাইকুম ${name}, আপনার কিস্তি ${amount} (${inv}) ${date} তারিখে দেওয়ার কথা। সময় করে পরিশোধ করলে উপকৃত হবো। ধন্যবাদ!`
      : `Assalamu alaikum ${name}, your installment of ${amount} (${inv}) is due on ${date}. Please pay at your convenience. Thank you!`;
  };

  const summary = data.data?.summary;
  const cards = [
    { label: t('installments.activePlans'), value: summary ? String(summary.activePlans) : '—' },
    { label: t('installments.overduePlans'), value: summary ? String(summary.overduePlans) : '—' },
    {
      label: t('installments.overdueAmount'),
      value: summary ? taka(summary.overdueAmount) : '—',
    },
    {
      label: t('installments.outstanding'),
      value: summary ? taka(summary.outstandingAmount) : '—',
    },
  ];
  const filters = [
    { value: '', label: t('installments.filterAll') },
    { value: 'OVERDUE', label: t('installments.filterOverdue') },
    { value: 'ACTIVE', label: t('installments.filterActive') },
    { value: 'COMPLETED', label: t('installments.filterCompleted') },
    { value: 'CANCELLED', label: t('installments.filterCancelled') },
  ];

  return (
    <AppShell>
      <div className="space-y-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold">{t('installments.title')}</h1>
            <p className="text-sm text-muted-foreground">{t('installments.subtitle')}</p>
          </div>
          <Button type="button" onClick={() => setShowCreate((v) => !v)}>
            {showCreate ? <X className="mr-1 h-4 w-4" /> : <Plus className="mr-1 h-4 w-4" />}
            {t('installments.newPlan')}
          </Button>
        </div>
        {notice && <p className="text-sm text-emerald-600">{notice}</p>}
        {error && <p className="text-sm text-red-600">{error}</p>}

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {cards.map((c) => (
            <div key={c.label} className="rounded-lg border p-4">
              <p className="text-sm text-muted-foreground">{c.label}</p>
              <p className="text-lg font-semibold">{c.value}</p>
            </div>
          ))}
        </div>

        {showCreate && (
          <div className="space-y-3 rounded-lg border p-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="space-y-1 sm:col-span-2">
                <Label>{t('installments.sale')}</Label>
                <select
                  className={selectClass}
                  value={saleId}
                  onChange={(e) => setSaleId(e.target.value)}
                >
                  <option value="">{t('installments.selectSale')}</option>
                  {(eligible.data?.items ?? []).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.invoiceNo} · {s.customerName ?? ''} · {taka(s.dueAmount)}
                    </option>
                  ))}
                </select>
                {eligible.data && eligible.data.items.length === 0 && (
                  <p className="text-sm text-muted-foreground">{t('installments.noEligible')}</p>
                )}
              </div>
              <div className="space-y-1">
                <Label>{t('installments.months')}</Label>
                <Input
                  type="number"
                  min={1}
                  max={60}
                  value={months}
                  onChange={(e) => setMonths(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label>{t('installments.firstDue')}</Label>
                <Input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                />
              </div>
            </div>
            {selectedSale && (
              <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
                <span>
                  {t('installments.total')}: <strong>{taka(selectedSale.totalAmount)}</strong>
                </span>
                <span>
                  {t('installments.downPayment')}:{' '}
                  <strong>{taka(selectedSale.paidAmount)}</strong>
                </span>
                <span>
                  {t('installments.financed')}: <strong>{taka(selectedSale.dueAmount)}</strong>
                </span>
              </div>
            )}
            {preview && (
              <div className="space-y-1">
                <p className="text-sm font-medium">{t('installments.preview')}</p>
                <div className="flex flex-wrap gap-2 text-sm">
                  {preview.map((r) => (
                    <span key={r.sequence} className="rounded border px-2 py-1">
                      {r.sequence}. {r.dueDate} · {formatBDT(r.amountPoisha)}
                    </span>
                  ))}
                </div>
              </div>
            )}
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-0 flex-1 space-y-1">
                <Label>{t('installments.note')}</Label>
                <Input value={note} onChange={(e) => setNote(e.target.value)} />
              </div>
              <Button
                type="button"
                disabled={!saleId || !preview || create.isPending}
                onClick={() => create.mutate()}
              >
                {t('installments.create')}
              </Button>
            </div>
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          {filters.map((f) => (
            <Button
              key={f.value}
              type="button"
              size="sm"
              variant={filter === f.value ? 'default' : 'outline'}
              onClick={() => setFilter(f.value)}
            >
              {f.label}
            </Button>
          ))}
        </div>

        {data.isLoading ? (
          <p className="text-sm text-muted-foreground">…</p>
        ) : !data.data?.items.length ? (
          <p className="text-sm text-muted-foreground">{t('installments.empty')}</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full min-w-[820px] text-sm">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="p-3">{t('installments.customer')}</th>
                  <th className="p-3">{t('installments.invoice')}</th>
                  <th className="p-3">{t('installments.monthly')}</th>
                  <th className="p-3">{t('installments.paid')}</th>
                  <th className="p-3">{t('installments.remaining')}</th>
                  <th className="p-3">{t('installments.nextDue')}</th>
                  <th className="p-3">{t('installments.status')}</th>
                  <th className="p-3" />
                </tr>
              </thead>
              <tbody>
                {data.data.items.map((plan) => {
                  const link =
                    plan.status === 'ACTIVE'
                      ? whatsAppLink(plan.customer?.phone, reminderMessage(plan))
                      : null;
                  return (
                    <tr
                      key={plan.id}
                      className={`cursor-pointer border-b last:border-0 ${selectedId === plan.id ? 'bg-muted/50' : ''}`}
                      onClick={() => {
                        setSelectedId(selectedId === plan.id ? null : plan.id);
                        setPayAmount(plan.nextDueAmount ?? '');
                      }}
                    >
                      <td className="p-3">
                        <div className="font-medium">{plan.customer?.name ?? '—'}</div>
                        <div className="text-muted-foreground">{plan.customer?.phone ?? ''}</div>
                      </td>
                      <td className="p-3">{plan.sale?.invoiceNo ?? '—'}</td>
                      <td className="p-3">
                        {taka(plan.monthlyAmount)} × {plan.months}
                      </td>
                      <td className="p-3">{taka(plan.paidAmount)}</td>
                      <td className="p-3 font-medium">{taka(plan.remainingAmount)}</td>
                      <td className="p-3">
                        {plan.nextDueDate ?? '—'}
                        {plan.overdueCount > 0 && (
                          <div className="text-red-600">
                            {taka(plan.overdueAmount)} {t('installments.filterOverdue')}
                          </div>
                        )}
                      </td>
                      <td className="p-3">
                        <span
                          className={`rounded px-2 py-0.5 ${statusClass(plan.overdueCount > 0 && plan.status === 'ACTIVE' ? 'OVERDUE' : plan.status)}`}
                        >
                          {plan.overdueCount > 0 && plan.status === 'ACTIVE'
                            ? 'OVERDUE'
                            : plan.status}
                        </span>
                      </td>
                      <td className="p-3">
                        {link && (
                          <Button type="button" size="sm" variant="outline" asChild>
                            <a
                              href={link}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <MessageCircle className="mr-1 h-4 w-4" />
                              {t('installments.whatsapp')}
                            </a>
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {selected && (
          <div className="space-y-3 rounded-lg border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold">
                {t('installments.schedule')} · {selected.sale?.invoiceNo ?? ''} ·{' '}
                {selected.customer?.name ?? ''}
              </h2>
              <Button type="button" size="sm" variant="outline" onClick={() => setSelectedId(null)}>
                {t('installments.close')}
              </Button>
            </div>
            <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
              <span>
                {t('installments.total')}: <strong>{taka(selected.totalAmount)}</strong>
              </span>
              <span>
                {t('installments.downPayment')}:{' '}
                <strong>{taka(selected.downPaymentAmount)}</strong>
              </span>
              <span>
                {t('installments.financed')}: <strong>{taka(selected.financedAmount)}</strong>
              </span>
              <span>
                {t('installments.remaining')}: <strong>{taka(selected.remainingAmount)}</strong>
              </span>
            </div>
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full min-w-[560px] text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="p-3">{t('installments.sequence')}</th>
                    <th className="p-3">{t('installments.dueDate')}</th>
                    <th className="p-3">{t('installments.amount')}</th>
                    <th className="p-3">{t('installments.paid')}</th>
                    <th className="p-3">{t('installments.remaining')}</th>
                    <th className="p-3">{t('installments.status')}</th>
                  </tr>
                </thead>
                <tbody>
                  {selected.schedule.map((row) => (
                    <tr key={row.id} className="border-b last:border-0">
                      <td className="p-3">{row.sequence}</td>
                      <td className="p-3">{row.dueDate}</td>
                      <td className="p-3">{taka(row.amount)}</td>
                      <td className="p-3">{taka(row.paidAmount)}</td>
                      <td className="p-3">{taka(row.remainingAmount)}</td>
                      <td className="p-3">
                        <span className={`rounded px-2 py-0.5 ${statusClass(row.status)}`}>
                          {row.status}
                        </span>
                        {row.status === 'OVERDUE' && (
                          <span className="ml-2 text-red-600">
                            {row.overdueDays} {t('installments.overdueDays')}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {selected.status === 'ACTIVE' && (
              <div className="flex flex-wrap items-end gap-3">
                <div className="space-y-1">
                  <Label>{t('installments.payAmount')}</Label>
                  <Input
                    type="number"
                    min={0}
                    step="0.01"
                    className="w-36"
                    value={payAmount}
                    onChange={(e) => setPayAmount(e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label>{t('installments.method')}</Label>
                  <select
                    className={`${selectClass} w-36`}
                    value={payMethod}
                    onChange={(e) => setPayMethod(e.target.value)}
                  >
                    {['CASH', 'BKASH', 'NAGAD', 'ROCKET', 'CARD', 'BANK'].map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <Label>{t('installments.reference')}</Label>
                  <Input value={payReference} onChange={(e) => setPayReference(e.target.value)} />
                </div>
                <Button
                  type="button"
                  disabled={!payAmount || Number(payAmount) <= 0 || pay.isPending}
                  onClick={() => pay.mutate(selected.id)}
                >
                  {t('installments.confirmPay')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={cancel.isPending}
                  onClick={() => {
                    if (window.confirm(t('installments.cancelConfirm'))) cancel.mutate(selected.id);
                  }}
                >
                  {t('installments.cancelPlan')}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </AppShell>
  );
}
