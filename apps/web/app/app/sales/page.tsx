'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Printer, ReceiptText } from 'lucide-react';
import { useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { ReceiptModal, taka } from '@/components/receipt';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type SaleDetail } from '@/lib/api';
import { whatsAppLink } from '@/lib/whatsapp';
import { useLang } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { useSessionStore } from '@/stores/session';
import { enqueueReturn, getDeviceId, registerBackgroundSync } from '@/lib/offline/db';
import { notifyOutboxChanged } from '@/lib/offline/events';
import { formatDhakaDateTime } from '../../../lib/datetime';

const selectClass =
  'flex h-10 rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export default function SalesPage() {
  const ready = useProtected();
  const { t } = useLang();
  const queryClient = useQueryClient();
  const shellBranchId = useSessionStore((s) => s.branchId);
  const tenantId = useSessionStore((s) => s.tenantId);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<SaleDetail | null>(null);
  const [returnQty, setReturnQty] = useState<Record<string, string>>({});
  const [refundMethod, setRefundMethod] = useState('CASH');
  const [returnReason, setReturnReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmVoid, setConfirmVoid] = useState(false);

  const sales = useQuery({
    queryKey: ['sales', search, status, from, to, shellBranchId],
    queryFn: () =>
      api.sales({
        search: search || undefined,
        status: status || undefined,
        branchId: shellBranchId ?? undefined,
        from: from ? `${from}T00:00:00` : undefined,
        to: to ? `${to}T23:59:59` : undefined,
        pageSize: 50,
      }),
    enabled: ready,
  });
  const detail = useQuery({
    queryKey: ['sale', selectedId],
    queryFn: () => api.sale(selectedId!),
    enabled: ready && !!selectedId,
  });

  const invalidate = () => {
    for (const key of [
      ['sales'],
      ['sale'],
      ['dashboard'],
      ['pos-products'],
      ['inventory'],
      ['customers'],
    ]) {
      queryClient.invalidateQueries({ queryKey: key });
    }
  };

  const doReturn = useMutation({
    mutationFn: () => {
      const items = Object.entries(returnQty)
        .map(([saleItemId, qty]) => ({ saleItemId, quantity: Math.floor(Number(qty) || 0) }))
        .filter((i) => i.quantity > 0);
      if (items.length === 0) throw new Error('Enter a return quantity for at least one item');
      return api.returnSale(selectedId!, {
        items,
        refundMethod,
        reason: returnReason.trim() || undefined,
      });
    },
    onSuccess: (res) => {
      setReturnQty({});
      setReturnReason('');
      setError(null);
      setNotice(
        `Return recorded for ${res.sale.invoiceNo}: returned ${taka(res.sale.returnedAmount)}, due now ${taka(res.sale.dueAmount)}.`,
      );
      invalidate();
    },
    onError: (err: Error) => setError(err.message),
  });

  async function queueOfflineReturn() {
    if (!sale || !tenantId) return;
    const items = sale.items
      .map((item) => ({
        saleItemId: item.id,
        productId: item.productId,
        productName: item.productName,
        quantity: Math.floor(Number(returnQty[item.id]) || 0),
      }))
      .filter((i) => i.quantity > 0);
    if (!items.length) {
      setError('Enter a return quantity for at least one item');
      return;
    }
    const entry = await enqueueReturn({
      tenantId,
      branchId: sale.branchId,
      userId: '',
      deviceId: await getDeviceId(),
      returnPayload: {
        saleId: sale.id,
        invoiceNo: sale.invoiceNo,
        items,
        refundMethod,
        reason: returnReason.trim() || undefined,
      },
      itemSummary: `RETURN ${sale.invoiceNo}: ${items.map((i) => `${i.productName} × ${i.quantity}`).join(', ')}`,
    });
    await registerBackgroundSync();
    notifyOutboxChanged();
    setReturnQty({});
    setReturnReason('');
    setError(null);
    setNotice(`${t('offlineReturn.pendingSync')} · ref ${entry.idempotencyKey.slice(0, 8)}`);
  }

  const doVoid = useMutation({
    mutationFn: () => api.voidSale(selectedId!),
    onSuccess: (sale) => {
      setError(null);
      setNotice(`Sale ${sale.invoiceNo} voided — stock restored and payments reversed.`);
      invalidate();
    },
    onError: (err: Error) => setError(err.message),
  });

  const sale = detail.data;

  return (
    <AppShell>
      <div className="space-y-4">
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <ReceiptText className="h-5 w-5" aria-hidden /> {t('sales.title')}
        </h1>
        {error ? (
          <p
            role="alert"
            className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {error}
          </p>
        ) : null}
        {notice ? (
          <p className="rounded-lg border border-primary/40 bg-primary/10 px-3 py-2 text-sm">
            {notice}
          </p>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('sales.searchPh')}
            className="w-52"
            aria-label="Search invoice number"
          />
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className={selectClass}
            aria-label="Status filter"
          >
            <option value="">{t('sales.allStatuses')}</option>
            <option value="COMPLETED">{t('sales.completed')}</option>
            <option value="PARTIALLY_RETURNED">{t('sales.partiallyReturned')}</option>
            <option value="RETURNED">{t('sales.returned')}</option>
            <option value="CANCELLED">{t('sales.cancelled')}</option>
          </select>
          <Input
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            className="w-44"
            aria-label="From date"
          />
          <Input
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            className="w-44"
            aria-label="To date"
          />
          {shellBranchId ? (
            <span className="self-center text-xs text-muted-foreground">
              Showing selected branch only (top bar)
            </span>
          ) : null}
        </div>

        <div className="grid gap-4 xl:grid-cols-[1.2fr_1fr]">
          <section className="rounded-xl border bg-card p-4">
            {sales.isLoading ? (
              <p className="text-sm text-muted-foreground">Loading sales…</p>
            ) : sales.isError ? (
              <p className="text-sm text-destructive">
                Could not load sales.{' '}
                <button type="button" className="underline" onClick={() => sales.refetch()}>
                  Retry
                </button>
              </p>
            ) : !sales.data || sales.data.items.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                No sales yet in this view. Complete a sale from the POS to see it here.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-muted-foreground">
                      <th className="py-2 pr-2">{t('sales.invoice')}</th>
                      <th className="py-2 pr-2">{t('common.date')}</th>
                      <th className="py-2 pr-2">{t('common.customer')}</th>
                      <th className="py-2 pr-2">{t('common.status')}</th>
                      <th className="py-2 pr-2 text-right">Total</th>
                      <th className="py-2 text-right">{t('sales.due')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sales.data.items.map((s) => (
                      <tr
                        key={s.id}
                        className={`cursor-pointer border-b hover:bg-accent ${s.id === selectedId ? 'bg-accent' : ''}`}
                        onClick={() => {
                          setSelectedId(s.id);
                          setConfirmVoid(false);
                          setReturnQty({});
                          setError(null);
                          setNotice(null);
                        }}
                      >
                        <td className="py-2 pr-2 font-medium">{s.invoiceNo}</td>
                        <td className="py-2 pr-2">{formatDhakaDateTime(s.soldAt)}</td>
                        <td className="py-2 pr-2">{s.customer?.name ?? 'Walk-in'}</td>
                        <td className="py-2 pr-2">
                          {s.status.replace('_', ' ')} · {s.paymentStatus.replace('_', ' ')}
                        </td>
                        <td className="py-2 pr-2 text-right font-semibold">
                          {taka(s.totalAmount)}
                        </td>
                        <td className="py-2 text-right">
                          {Number(s.dueAmount) > 0 ? taka(s.dueAmount) : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="pt-2 text-xs text-muted-foreground">{sales.data.total} sale(s)</p>
              </div>
            )}
          </section>

          <section className="rounded-xl border bg-card p-4">
            {!selectedId ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                Select a sale to see items, payments, returns and reprint options.
              </p>
            ) : detail.isLoading ? (
              <p className="text-sm text-muted-foreground">Loading sale…</p>
            ) : detail.isError || !sale ? (
              <p className="text-sm text-destructive">Could not load this sale.</p>
            ) : (
              <div className="space-y-4 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="mr-auto text-base font-semibold">
                    {sale.invoiceNo} · {taka(sale.totalAmount)}
                  </h2>
                  <Button size="sm" variant="outline" onClick={() => setReceipt(sale)}>
                    <Printer className="mr-1 h-4 w-4" aria-hidden /> Reprint
                  </Button>
                  {(() => {
                    const link = whatsAppLink(
                      sale.customer?.phone,
                      [
                        `Assalamu alaikum ${sale.customer?.name ?? ''}, apnar invoice ${sale.invoiceNo}:`,
                        ...sale.items.map(
                          (i) => `- ${i.productName} x${i.quantity} = ${taka(i.lineTotal)}`,
                        ),
                        `Mot: ${taka(sale.totalAmount)} | Porishodh: ${taka(sale.paidAmount)}${Number(sale.dueAmount) > 0 ? ` | Baki: ${taka(sale.dueAmount)}` : ''}`,
                        'Dhonnobad!',
                      ].join('\n'),
                    );
                    return link ? (
                      <Button size="sm" variant="outline" asChild>
                        <a href={link} target="_blank" rel="noreferrer">
                          WhatsApp invoice
                        </a>
                      </Button>
                    ) : null;
                  })()}
                  {sale.status === 'COMPLETED' && !confirmVoid ? (
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={doVoid.isPending}
                      onClick={() => setConfirmVoid(true)}
                    >
                      Void sale
                    </Button>
                  ) : null}
                  {sale.status === 'COMPLETED' && confirmVoid ? (
                    <>
                      <span className="text-sm text-destructive">
                        Void {sale.invoiceNo}? Stock restored, payments reversed.
                      </span>
                      <Button
                        size="sm"
                        variant="destructive"
                        disabled={doVoid.isPending}
                        onClick={() => {
                          setConfirmVoid(false);
                          doVoid.mutate();
                        }}
                      >
                        {doVoid.isPending ? 'Voiding…' : 'Yes, void it'}
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setConfirmVoid(false)}>
                        Cancel
                      </Button>
                    </>
                  ) : null}
                </div>
                <p className="text-muted-foreground">
                  {formatDhakaDateTime(sale.soldAt)} · {sale.branch.name} ·{' '}
                  {sale.customer
                    ? `${sale.customer.name} (${sale.customer.phone ?? 'no phone'})`
                    : 'Walk-in'}{' '}
                  · {sale.status.replace('_', ' ')} · {sale.paymentStatus.replace('_', ' ')}
                </p>
                <ul className="divide-y">
                  {sale.items.map((item) => {
                    const returnable = item.quantity - item.returnedQuantity;
                    return (
                      <li key={item.id} className="flex flex-wrap items-center gap-2 py-2">
                        <span className="min-w-40 flex-1">
                          <span className="block font-medium">{item.productName}</span>
                          <span className="block text-xs text-muted-foreground">
                            {item.quantity} × {taka(item.unitPrice)}
                            {item.returnedQuantity > 0
                              ? ` · returned ${item.returnedQuantity}`
                              : ''}
                          </span>
                        </span>
                        <span className="font-semibold">{taka(item.lineTotal)}</span>
                        {(sale.status === 'COMPLETED' || sale.status === 'PARTIALLY_RETURNED') &&
                        returnable > 0 ? (
                          <label className="flex items-center gap-1 text-xs text-muted-foreground">
                            Return
                            <Input
                              value={returnQty[item.id] ?? ''}
                              inputMode="numeric"
                              placeholder="0"
                              aria-label={`Return quantity for ${item.productName} (max ${returnable})`}
                              className="h-8 w-16"
                              onChange={(e) =>
                                setReturnQty((prev) => ({ ...prev, [item.id]: e.target.value }))
                              }
                            />
                            / {returnable}
                          </label>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
                <dl className="space-y-1">
                  <div className="flex justify-between">
                    <dt>Subtotal</dt>
                    <dd>{taka(sale.subtotal)}</dd>
                  </div>
                  {Number(sale.discountAmount) > 0 ? (
                    <div className="flex justify-between">
                      <dt>Discount</dt>
                      <dd>-{taka(sale.discountAmount)}</dd>
                    </div>
                  ) : null}
                  {Number(sale.taxAmount) > 0 ? (
                    <div className="flex justify-between">
                      <dt>VAT ({sale.taxRatePercent}%)</dt>
                      <dd>{taka(sale.taxAmount)}</dd>
                    </div>
                  ) : null}
                  <div className="flex justify-between font-bold">
                    <dt>Total</dt>
                    <dd>{taka(sale.totalAmount)}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>{t('sales.paid')}</dt>
                    <dd>{taka(sale.paidAmount)}</dd>
                  </div>
                  {(sale.exchanges ?? []).map((e) => (
                    <div key={e.id} className="flex justify-between text-muted-foreground">
                      <dt>
                        {t('pos.exchangeTotal')}: {e.name}
                        {e.imeiSerial ? ` (${e.imeiSerial})` : ''}
                        {e.status === 'REVERSED' ? ` · ${t('exchanges.status.REVERSED')}` : ''}
                      </dt>
                      <dd>-{taka(e.exchangeValue)}</dd>
                    </div>
                  ))}
                  {Number(sale.dueAmount) > 0 ? (
                    <div className="flex justify-between font-semibold">
                      <dt>Due (baki)</dt>
                      <dd>{taka(sale.dueAmount)}</dd>
                    </div>
                  ) : null}
                  {Number(sale.returnedAmount) > 0 ? (
                    <div className="flex justify-between">
                      <dt>{t('sales.returned')}</dt>
                      <dd>{taka(sale.returnedAmount)}</dd>
                    </div>
                  ) : null}
                </dl>
                {sale.payments.length > 0 ? (
                  <div>
                    <p className="font-semibold">{t('sales.payments')}</p>
                    <ul className="text-muted-foreground">
                      {sale.payments.map((p) => (
                        <li key={p.id} className="flex justify-between py-0.5">
                          <span>
                            {p.direction === 'IN' ? 'Received' : 'Refund'} · {p.method}
                            {p.reference ? ` · ${p.reference}` : ''}
                          </span>
                          <span>
                            {p.direction === 'OUT' ? '-' : ''}
                            {taka(p.amount)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {sale.returns.length > 0 ? (
                  <div>
                    <p className="font-semibold">{t('sales.returns')}</p>
                    <ul className="text-muted-foreground">
                      {sale.returns.map((r) => (
                        <li key={r.id} className="py-0.5">
                          {formatDhakaDateTime(r.createdAt)} · {taka(r.amount)}
                          {Number(r.dueReduced) > 0 ? ` · due reduced ${taka(r.dueReduced)}` : ''}
                          {Number(r.refundAmount) > 0
                            ? ` · refunded ${taka(r.refundAmount)} via ${r.refundMethod}`
                            : ''}
                          {r.reason ? ` · ${r.reason}` : ''}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {sale.status === 'COMPLETED' || sale.status === 'PARTIALLY_RETURNED' ? (
                  <div className="space-y-2 border-t pt-3">
                    <Label>Process return (due is reduced first, remainder refunded)</Label>
                    <div className="flex flex-wrap gap-2">
                      <select
                        value={refundMethod}
                        onChange={(e) => setRefundMethod(e.target.value)}
                        className={selectClass}
                        aria-label="Refund method"
                      >
                        <option value="CASH">Cash refund</option>
                        <option value="BKASH">bKash refund</option>
                        <option value="NAGAD">Nagad refund</option>
                        <option value="CARD">Card refund</option>
                        <option value="BANK">Bank refund</option>
                        {sale.customer ? (
                          <option value="WALLET">Refund to customer wallet</option>
                        ) : null}
                      </select>
                      <Input
                        value={returnReason}
                        onChange={(e) => setReturnReason(e.target.value)}
                        placeholder="Reason (optional)"
                        className="min-w-40 flex-1"
                        aria-label="Return reason"
                      />
                      <Button
                        disabled={doReturn.isPending}
                        onClick={() =>
                          typeof navigator !== 'undefined' && !navigator.onLine
                            ? void queueOfflineReturn()
                            : doReturn.mutate()
                        }
                      >
                        {doReturn.isPending ? 'Processing…' : 'Return items'}
                      </Button>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Returns and voids need manager/owner permission (sale.refund / sale.void); the
                      server rejects cashier attempts.
                    </p>
                  </div>
                ) : null}
              </div>
            )}
          </section>
        </div>
      </div>
      {receipt ? <ReceiptModal sale={receipt} onClose={() => setReceipt(null)} /> : null}
    </AppShell>
  );
}
