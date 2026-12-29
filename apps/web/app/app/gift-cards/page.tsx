'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Gift, Printer, Search } from 'lucide-react';
import { useState } from 'react';
import QRCode from 'react-qr-code';
import { AppShell } from '@/components/app-shell';
import { BarcodeSvg } from '@/components/barcode-label';
import { taka } from '@/components/receipt';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type GiftCard } from '@/lib/api';
import { formatDhakaDate, formatDhakaDateTime } from '@/lib/datetime';
import { useLang, type I18nKey } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { useSessionStore } from '@/stores/session';

const selectClass =
  'flex h-10 min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const METHODS = ['CASH', 'BKASH', 'NAGAD', 'ROCKET', 'CARD', 'BANK'] as const;
const STATUSES = ['ACTIVE', 'REDEEMED', 'EXPIRED', 'VOID'] as const;

function statusClass(status: GiftCard['status']): string {
  switch (status) {
    case 'ACTIVE':
      return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200';
    case 'REDEEMED':
      return 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200';
    case 'VOID':
      return 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200';
    default:
      return 'bg-muted text-muted-foreground';
  }
}

export default function GiftCardsPage() {
  const ready = useProtected();
  const { t } = useLang();
  const queryClient = useQueryClient();
  const shellBranchId = useSessionStore((s) => s.branchId);
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<string>('CASH');
  const [reference, setReference] = useState('');
  const [issuedToName, setIssuedToName] = useState('');
  const [issuedToPhone, setIssuedToPhone] = useState('');
  const [expiry, setExpiry] = useState('');
  const [note, setNote] = useState('');
  const [issued, setIssued] = useState<(GiftCard & { code: string }) | null>(null);
  const [lookupCode, setLookupCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['gift-cards', statusFilter, search, shellBranchId],
    queryFn: () =>
      api.giftCards({
        status: statusFilter || undefined,
        search: search.trim() || undefined,
        branchId: shellBranchId || undefined,
      }),
    enabled: ready,
  });
  const detail = useQuery({
    queryKey: ['gift-card', selectedId],
    queryFn: () => api.giftCard(selectedId!),
    enabled: ready && Boolean(selectedId),
  });
  const items = query.data?.items ?? [];
  const summary = query.data?.summary;

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['gift-cards'] });
    queryClient.invalidateQueries({ queryKey: ['gift-card'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard'] });
  };

  const issue = useMutation({
    mutationFn: () =>
      api.issueGiftCard({
        branchId: shellBranchId || undefined,
        amount: Number(amount),
        method,
        reference: reference.trim() || undefined,
        issuedToName: issuedToName.trim() || undefined,
        issuedToPhone: issuedToPhone.trim() || undefined,
        expiresAt: expiry ? new Date(`${expiry}T23:59:59+06:00`).toISOString() : undefined,
        note: note.trim() || undefined,
      }),
    onSuccess: (card) => {
      setIssued(card);
      setAmount('');
      setReference('');
      setIssuedToName('');
      setIssuedToPhone('');
      setExpiry('');
      setNote('');
      setError(null);
      invalidate();
    },
    onError: (err: Error) => setError(err.message),
  });

  const voidCard = useMutation({
    mutationFn: (id: string) => api.voidGiftCard(id, { method: 'CASH' }),
    onSuccess: () => {
      setError(null);
      invalidate();
    },
    onError: (err: Error) => setError(err.message),
  });

  const lookup = useMutation({
    mutationFn: () => api.lookupGiftCard(lookupCode.trim()),
    onError: (err: Error) => setError(err.message),
  });

  return (
    <AppShell>
      <div className="space-y-4">
        <div className="print:hidden">
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <Gift className="h-5 w-5" aria-hidden /> {t('giftCards.title')}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">{t('giftCards.subtitle')}</p>
        </div>

        {error ? (
          <p role="alert" className="text-sm text-destructive print:hidden">
            {error}
          </p>
        ) : null}

        <div className="grid grid-cols-2 gap-3 print:hidden lg:grid-cols-4">
          <div className="rounded-xl border bg-card p-4">
            <p className="text-xs text-muted-foreground">{t('giftCards.outstanding')}</p>
            <p className="mt-1 text-2xl font-bold">
              {summary ? taka(summary.outstandingBalance) : '—'}
            </p>
          </div>
          <div className="rounded-xl border bg-card p-4">
            <p className="text-xs text-muted-foreground">{t('giftCards.activeCards')}</p>
            <p className="mt-1 text-2xl font-bold">{summary?.activeCards ?? '—'}</p>
          </div>
          <div className="rounded-xl border bg-card p-4">
            <p className="text-xs text-muted-foreground">{t('giftCards.redeemedCards')}</p>
            <p className="mt-1 text-2xl font-bold">{summary?.redeemedCards ?? '—'}</p>
          </div>
          <div className="rounded-xl border bg-card p-4">
            <p className="text-xs text-muted-foreground">{t('giftCards.voidCards')}</p>
            <p className="mt-1 text-2xl font-bold">{summary?.voidCards ?? '—'}</p>
          </div>
        </div>

        <section className="space-y-3 rounded-xl border bg-card p-4 print:hidden">
          <h2 className="font-semibold">{t('giftCards.issue')}</h2>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="space-y-1">
              <Label htmlFor="gc-amount">{t('giftCards.amount')}</Label>
              <Input
                id="gc-amount"
                value={amount}
                inputMode="decimal"
                placeholder="1000"
                onChange={(e) => setAmount(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="gc-method">{t('giftCards.method')}</Label>
              <select
                id="gc-method"
                className={`${selectClass} w-full`}
                value={method}
                onChange={(e) => setMethod(e.target.value)}
              >
                {METHODS.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="gc-ref">{t('giftCards.reference')}</Label>
              <Input id="gc-ref" value={reference} onChange={(e) => setReference(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="gc-expiry">{t('giftCards.expiry')}</Label>
              <Input
                id="gc-expiry"
                type="date"
                value={expiry}
                onChange={(e) => setExpiry(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="gc-name">{t('giftCards.issuedToName')}</Label>
              <Input
                id="gc-name"
                value={issuedToName}
                onChange={(e) => setIssuedToName(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="gc-phone">{t('giftCards.issuedToPhone')}</Label>
              <Input
                id="gc-phone"
                value={issuedToPhone}
                onChange={(e) => setIssuedToPhone(e.target.value)}
              />
            </div>
            <div className="col-span-2 space-y-1">
              <Label htmlFor="gc-note">{t('giftCards.note')}</Label>
              <Input id="gc-note" value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
          </div>
          <Button
            className="min-h-11"
            disabled={!(Number(amount) > 0) || issue.isPending}
            onClick={() => issue.mutate()}
          >
            <Gift className="mr-1 h-4 w-4" aria-hidden /> {t('giftCards.issue')}
          </Button>
        </section>

        {issued ? (
          <section className="mx-auto max-w-md space-y-3 rounded-xl border-2 border-dashed bg-white p-5 text-center text-black">
            <p className="text-sm font-semibold print:hidden">{t('giftCards.codeOnce')}</p>
            <p className="text-lg font-bold">{t('giftCards.title')}</p>
            <p className="text-3xl font-bold">{taka(issued.balance)}</p>
            <div className="flex justify-center">
              <QRCode value={issued.code} size={128} aria-label={`QR ${issued.code}`} role="img" />
            </div>
            <div className="flex justify-center overflow-x-auto">
              <BarcodeSvg value={issued.code} />
            </div>
            <p className="font-mono text-xl font-bold tracking-widest">{issued.code}</p>
            {issued.issuedToName ? <p className="text-sm">{issued.issuedToName}</p> : null}
            <p className="text-xs">
              {issued.expiresAt
                ? `${t('giftCards.expires')}: ${formatDhakaDate(issued.expiresAt)}`
                : t('giftCards.noExpiry')}
            </p>
            <div className="flex justify-center gap-2 print:hidden">
              <Button size="sm" variant="outline" onClick={() => window.print()}>
                <Printer className="mr-1 h-4 w-4" aria-hidden /> {t('giftCards.print')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setIssued(null)}>
                {t('common.cancel')}
              </Button>
            </div>
          </section>
        ) : null}

        <section className="space-y-2 rounded-xl border bg-card p-4 print:hidden">
          <Label htmlFor="gc-lookup">{t('giftCards.lookup')}</Label>
          <div className="flex flex-wrap gap-2">
            <Input
              id="gc-lookup"
              value={lookupCode}
              placeholder="GC-XXXX-XXXX"
              className="min-w-0 flex-1 uppercase sm:max-w-xs"
              onChange={(e) => setLookupCode(e.target.value.toUpperCase())}
            />
            <Button
              variant="outline"
              className="min-h-10"
              disabled={!lookupCode.trim() || lookup.isPending}
              onClick={() => lookup.mutate()}
            >
              <Search className="mr-1 h-4 w-4" aria-hidden /> {t('pos.giftCardCheck')}
            </Button>
            {lookup.data ? (
              <p className="flex items-center text-sm">
                {lookup.data.codeMasked} · {t('giftCards.lookupResult')}:{' '}
                <strong className="ml-1">{taka(lookup.data.balance)}</strong>
                <span
                  className={`ml-2 rounded-full px-2 py-0.5 text-xs font-medium ${statusClass(lookup.data.status)}`}
                >
                  {t(`giftCards.status.${lookup.data.status}` as I18nKey)}
                </span>
              </p>
            ) : null}
          </div>
        </section>

        <div className="flex flex-wrap gap-2 print:hidden">
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('giftCards.searchPh')}
            aria-label={t('common.search')}
            className="min-w-0 flex-1 sm:max-w-sm"
          />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className={selectClass}
            aria-label={t('giftCards.allStatuses')}
          >
            <option value="">{t('giftCards.allStatuses')}</option>
            {STATUSES.map((status) => (
              <option key={status} value={status}>
                {t(`giftCards.status.${status}` as I18nKey)}
              </option>
            ))}
          </select>
        </div>

        {query.isLoading ? (
          <p className="text-sm text-muted-foreground print:hidden">Loading…</p>
        ) : query.isError ? (
          <p role="alert" className="text-sm text-destructive print:hidden">
            {t('giftCards.loadError')}
          </p>
        ) : items.length === 0 ? (
          <p className="rounded-lg border border-dashed px-3 py-8 text-center text-sm text-muted-foreground print:hidden">
            {t('giftCards.empty')}
          </p>
        ) : (
          <div className="overflow-x-auto rounded-xl border bg-card print:hidden">
            <table className="w-full min-w-[760px] text-sm">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th className="px-3 py-2 font-medium">{t('giftCards.code')}</th>
                  <th className="px-3 py-2 font-medium">{t('giftCards.balance')}</th>
                  <th className="px-3 py-2 font-medium">{t('giftCards.initial')}</th>
                  <th className="px-3 py-2 font-medium">{t('giftCards.recipient')}</th>
                  <th className="px-3 py-2 font-medium">{t('giftCards.expires')}</th>
                  <th className="px-3 py-2 font-medium">{t('common.date')}</th>
                  <th className="px-3 py-2 font-medium">{t('giftCards.allStatuses')}</th>
                  <th className="px-3 py-2 font-medium" />
                </tr>
              </thead>
              <tbody className="divide-y">
                {items.map((card) => (
                  <tr key={card.id}>
                    <td className="px-3 py-2">
                      <button
                        type="button"
                        className="font-mono font-medium underline-offset-2 hover:underline"
                        onClick={() => setSelectedId(selectedId === card.id ? null : card.id)}
                      >
                        {card.codeMasked}
                      </button>
                    </td>
                    <td className="px-3 py-2 font-semibold">{taka(card.balance)}</td>
                    <td className="px-3 py-2">{taka(card.initialAmount)}</td>
                    <td className="px-3 py-2">
                      {card.issuedToName ?? card.customer?.name ?? '—'}
                      {(card.issuedToPhone ?? card.customer?.phone) ? (
                        <span className="block text-xs text-muted-foreground">
                          {card.issuedToPhone ?? card.customer?.phone}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {card.expiresAt ? formatDhakaDate(card.expiresAt) : t('giftCards.noExpiry')}
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {formatDhakaDateTime(card.createdAt)}
                      {card.branch ? (
                        <span className="block text-xs">{card.branch.name}</span>
                      ) : null}
                    </td>
                    <td className="px-3 py-2">
                      <span
                        className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${statusClass(card.status)}`}
                      >
                        {t(`giftCards.status.${card.status}` as I18nKey)}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right">
                      {card.status === 'ACTIVE' || card.status === 'EXPIRED' ? (
                        <Button
                          size="sm"
                          variant="outline"
                          className="min-h-10"
                          disabled={voidCard.isPending}
                          onClick={() => {
                            if (window.confirm(t('giftCards.voidConfirm'))) {
                              voidCard.mutate(card.id);
                            }
                          }}
                        >
                          {t('giftCards.void')}
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {selectedId && detail.data ? (
          <section className="space-y-2 rounded-xl border bg-card p-4 print:hidden">
            <h2 className="font-mono font-semibold">
              {detail.data.codeMasked} · {taka(detail.data.balance)}
            </h2>
            <ul className="divide-y text-sm">
              {(detail.data.entries ?? []).map((entry) => (
                <li key={entry.id} className="flex flex-wrap justify-between gap-2 py-2">
                  <span>
                    {t(`giftCards.entry.${entry.type}` as I18nKey)}
                    <span className="block text-xs text-muted-foreground">
                      {formatDhakaDateTime(entry.createdAt)}
                      {entry.note ? ` · ${entry.note}` : ''}
                    </span>
                  </span>
                  <span className="text-right">
                    <span className="font-semibold">{taka(entry.amount)}</span>
                    <span className="block text-xs text-muted-foreground">
                      {t('giftCards.balance')}: {taka(entry.balanceAfter)}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </AppShell>
  );
}
