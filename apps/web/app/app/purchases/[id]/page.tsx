'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { taka } from '@/components/receipt';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import { useProtected } from '@/lib/use-protected';

const selectClass =
  'flex h-10 rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const METHODS = ['CASH', 'BANK', 'BKASH', 'NAGAD', 'CARD', 'ROCKET'];
const methodLabel = (m: string) =>
  m === 'BKASH' ? 'bKash' : m.charAt(0) + m.slice(1).toLowerCase();

export default function PurchaseDetailPage() {
  const ready = useProtected();
  const params = useParams<{ id: string }>();
  const id = params.id;
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [receiveQty, setReceiveQty] = useState<Record<string, string>>({});
  const [returnQty, setReturnQty] = useState<Record<string, string>>({});
  const [returnReason, setReturnReason] = useState('');
  const [refundMethod, setRefundMethod] = useState('');
  const [updateCostPrice, setUpdateCostPrice] = useState(false);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('CASH');
  const [payReference, setPayReference] = useState('');

  const purchase = useQuery({
    queryKey: ['purchase', id],
    queryFn: () => api.purchase(id),
    enabled: ready && !!id,
  });

  const invalidate = () => {
    for (const key of [
      ['purchase', id],
      ['purchases'],
      ['purchase-report'],
      ['suppliers'],
      ['supplier'],
      ['dashboard'],
      ['inventory'],
      ['products'],
    ]) {
      queryClient.invalidateQueries({ queryKey: key });
    }
  };
  const fail = (err: Error) => setError(err.message);
  const done = (message: string) => {
    setError(null);
    setNotice(message);
    invalidate();
  };

  const order = useMutation({
    mutationFn: () => api.orderPurchase(id),
    onSuccess: (p) => done(`${p.purchaseNo} ordered. Now receive goods when they arrive.`),
    onError: fail,
  });
  const cancel = useMutation({
    mutationFn: () => api.cancelPurchase(id),
    onSuccess: (p) => done(`${p.purchaseNo} cancelled.`),
    onError: fail,
  });
  const receive = useMutation({
    mutationFn: (all: boolean) =>
      api.receivePurchase(id, {
        items: all
          ? undefined
          : Object.entries(receiveQty)
              .filter(([, qty]) => Number(qty) > 0)
              .map(([purchaseItemId, qty]) => ({ purchaseItemId, quantity: Number(qty) })),
        updateCostPrice,
      }),
    onSuccess: (p) => {
      setReceiveQty({});
      done(
        `Goods received on ${p.purchaseNo}. Recognised ${taka(p.recognisedValue)}, due ${taka(p.dueAmount)}.`,
      );
    },
    onError: fail,
  });
  const createReturn = useMutation({
    mutationFn: () =>
      api.returnPurchase(id, {
        items: Object.entries(returnQty)
          .filter(([, qty]) => Number(qty) > 0)
          .map(([purchaseItemId, qty]) => ({ purchaseItemId, quantity: Number(qty) })),
        reason: returnReason.trim() || undefined,
        refundMethod: refundMethod || undefined,
      }),
    onSuccess: (res) => {
      setReturnQty({});
      setReturnReason('');
      done(
        `Returned ${taka(res.return.amount)} — due reduced ${taka(res.return.dueReduced)}` +
          (Number(res.return.refundAmount) > 0
            ? `, refund received ${taka(res.return.refundAmount)}`
            : '') +
          (Number(res.return.advanceCredit) > 0
            ? `, advance credit ${taka(res.return.advanceCredit)}`
            : '') +
          '.',
      );
    },
    onError: fail,
  });
  const pay = useMutation({
    mutationFn: () =>
      api.payPurchase(id, {
        amount: Number(payAmount),
        method: payMethod,
        reference: payReference.trim() || undefined,
      }),
    onSuccess: (res) => {
      setPayAmount('');
      setPayReference('');
      done(
        `Payment recorded. Purchase due now ${taka(res.purchase.dueAmount)}; supplier balance ${taka(res.supplier.currentBalance)}.`,
      );
    },
    onError: fail,
  });

  const p = purchase.data;
  const canReceive = p && (p.status === 'ORDERED' || p.status === 'PARTIALLY_RECEIVED');
  const canReturn = p && p.items.some((i) => i.returnableQuantity > 0);
  const receiveSelected = Object.values(receiveQty).some((qty) => Number(qty) > 0);
  const returnSelected = Object.values(returnQty).some((qty) => Number(qty) > 0);

  return (
    <AppShell>
      <div className="space-y-4">
        <Link
          href="/app/purchases"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden /> Purchases
        </Link>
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

        {purchase.isLoading ? (
          <p className="text-sm text-muted-foreground">Loading purchase…</p>
        ) : purchase.isError || !p ? (
          <p className="text-sm text-destructive">
            Could not load this purchase.{' '}
            <button type="button" className="underline" onClick={() => purchase.refetch()}>
              Retry
            </button>
          </p>
        ) : (
          <>
            <section className="space-y-3 rounded-xl border bg-card p-4">
              <div className="flex flex-wrap items-center gap-3">
                <h1 className="text-xl font-semibold">{p.purchaseNo}</h1>
                <span className="rounded bg-muted px-2 py-0.5 text-xs">
                  {p.status.replaceAll('_', ' ')}
                </span>
                <span className="rounded bg-muted px-2 py-0.5 text-xs">
                  {p.paymentStatus.replaceAll('_', ' ')}
                </span>
                <span className="ml-auto flex gap-2">
                  {p.status === 'DRAFT' ? (
                    <Button size="sm" disabled={order.isPending} onClick={() => order.mutate()}>
                      Order
                    </Button>
                  ) : null}
                  {p.status !== 'CANCELLED' && p.items.every((i) => i.receivedQuantity === 0) ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={cancel.isPending}
                      onClick={() => cancel.mutate()}
                    >
                      Cancel purchase
                    </Button>
                  ) : null}
                </span>
              </div>
              <p className="text-sm text-muted-foreground">
                Supplier{' '}
                {p.supplier ? (
                  <Link
                    href="/app/suppliers"
                    className="font-medium text-foreground hover:underline"
                  >
                    {p.supplier.name}
                  </Link>
                ) : (
                  '—'
                )}
                {p.supplierInvoiceNo ? ` · supplier invoice ${p.supplierInvoiceNo}` : ''} · Receive
                into {p.branch?.name ?? p.warehouse?.name ?? '—'} ·{' '}
                {new Date(p.purchasedAt).toLocaleDateString()}
                {p.expectedDate
                  ? ` · expected ${new Date(p.expectedDate).toLocaleDateString()}`
                  : ''}
                {p.note ? ` · ${p.note}` : ''}
              </p>
              <div className="grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
                {[
                  { label: 'Ordered total', value: taka(p.totalAmount) },
                  { label: 'Received (recognised)', value: taka(p.recognisedValue) },
                  { label: 'Paid', value: taka(p.paidAmount) },
                  {
                    label: 'Due',
                    value: taka(p.dueAmount),
                    danger: Number(p.dueAmount) > 0,
                  },
                ].map((card) => (
                  <div key={card.label} className="rounded-lg border p-3">
                    <p className="text-xs text-muted-foreground">{card.label}</p>
                    <p
                      className={`mt-1 text-lg font-semibold ${card.danger ? 'text-destructive' : ''}`}
                    >
                      {card.value}
                    </p>
                  </div>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                Subtotal {taka(p.subtotal)} · discount −{taka(p.discountAmount)} · VAT{' '}
                {taka(p.taxAmount)}
                {Number(p.returnedAmount) > 0 ? ` · returned ${taka(p.returnedAmount)}` : ''}.
                Payable is recognised as goods are received.
              </p>
            </section>

            <section className="rounded-xl border bg-card p-4">
              <h2 className="mb-2 text-sm font-medium">Items</h2>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-xs text-muted-foreground">
                      <th className="py-2 pr-2">Product</th>
                      <th className="py-2 pr-2">Ordered</th>
                      <th className="py-2 pr-2">Received</th>
                      <th className="py-2 pr-2">Returned</th>
                      <th className="py-2 pr-2">Unit cost</th>
                      <th className="py-2 pr-2 text-right">Line total</th>
                      {canReceive ? <th className="py-2 pr-2">Receive qty</th> : null}
                      {canReturn ? <th className="py-2">Return qty</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {p.items.map((item) => (
                      <tr key={item.id} className="border-b">
                        <td className="py-2 pr-2">
                          {item.productName}
                          {item.batchNo ? (
                            <span className="block text-xs text-muted-foreground">
                              Batch {item.batchNo}
                              {item.expiryDate
                                ? ` · exp ${new Date(item.expiryDate).toLocaleDateString()}`
                                : ''}
                            </span>
                          ) : null}
                        </td>
                        <td className="py-2 pr-2">{item.quantity}</td>
                        <td className="py-2 pr-2">{item.receivedQuantity}</td>
                        <td className="py-2 pr-2">{item.returnedQuantity}</td>
                        <td className="py-2 pr-2">{taka(item.unitCost)}</td>
                        <td className="py-2 pr-2 text-right font-medium">{taka(item.lineTotal)}</td>
                        {canReceive ? (
                          <td className="py-2 pr-2">
                            <Input
                              value={receiveQty[item.id] ?? ''}
                              inputMode="numeric"
                              placeholder={String(item.outstandingQuantity)}
                              className="h-9 w-20"
                              aria-label={`Receive quantity for ${item.productName}`}
                              disabled={item.outstandingQuantity === 0}
                              onChange={(e) =>
                                setReceiveQty((prev) => ({ ...prev, [item.id]: e.target.value }))
                              }
                            />
                          </td>
                        ) : null}
                        {canReturn ? (
                          <td className="py-2">
                            <Input
                              value={returnQty[item.id] ?? ''}
                              inputMode="numeric"
                              placeholder="0"
                              className="h-9 w-20"
                              aria-label={`Return quantity for ${item.productName}`}
                              disabled={item.returnableQuantity === 0}
                              onChange={(e) =>
                                setReturnQty((prev) => ({ ...prev, [item.id]: e.target.value }))
                              }
                            />
                          </td>
                        ) : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {canReceive ? (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={updateCostPrice}
                      onChange={(e) => setUpdateCostPrice(e.target.checked)}
                    />
                    Update product cost price
                  </label>
                  <Button
                    variant="outline"
                    disabled={receive.isPending || !receiveSelected}
                    onClick={() => receive.mutate(false)}
                  >
                    Receive selected
                  </Button>
                  <Button disabled={receive.isPending} onClick={() => receive.mutate(true)}>
                    Receive all outstanding
                  </Button>
                </div>
              ) : null}

              {canReturn ? (
                <div className="mt-4 flex flex-wrap items-end gap-2 border-t pt-3">
                  <div className="min-w-44 flex-1 space-y-1">
                    <Label htmlFor="return-reason">Return reason</Label>
                    <Input
                      id="return-reason"
                      value={returnReason}
                      placeholder="Damaged / wrong item…"
                      onChange={(e) => setReturnReason(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="refund-method">Excess settlement</Label>
                    <select
                      id="refund-method"
                      value={refundMethod}
                      onChange={(e) => setRefundMethod(e.target.value)}
                      className={selectClass}
                    >
                      <option value="">Keep as advance credit</option>
                      {METHODS.map((m) => (
                        <option key={m} value={m}>
                          Refund via {methodLabel(m)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <Button
                    variant="outline"
                    disabled={createReturn.isPending || !returnSelected}
                    onClick={() => createReturn.mutate()}
                  >
                    Return selected to supplier
                  </Button>
                  <p className="w-full text-xs text-muted-foreground">
                    Due is reduced first; anything already paid beyond the reduced due is refunded
                    or kept as advance.
                  </p>
                </div>
              ) : null}
            </section>

            <div className="grid gap-4 lg:grid-cols-2">
              <section className="rounded-xl border bg-card p-4">
                <h2 className="mb-3 text-sm font-medium">Record supplier payment</h2>
                <form
                  className="flex flex-wrap items-end gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (Number(payAmount) > 0) pay.mutate();
                  }}
                >
                  <div className="space-y-1">
                    <Label htmlFor="po-pay-amount">Amount (৳)</Label>
                    <Input
                      id="po-pay-amount"
                      value={payAmount}
                      inputMode="decimal"
                      placeholder={p.dueAmount}
                      className="w-36"
                      onChange={(e) => setPayAmount(e.target.value)}
                    />
                  </div>
                  <select
                    value={payMethod}
                    onChange={(e) => setPayMethod(e.target.value)}
                    className={selectClass}
                    aria-label="Payment method"
                  >
                    {METHODS.map((m) => (
                      <option key={m} value={m}>
                        {methodLabel(m)}
                      </option>
                    ))}
                  </select>
                  <div className="space-y-1">
                    <Label htmlFor="po-pay-reference">Reference</Label>
                    <Input
                      id="po-pay-reference"
                      value={payReference}
                      placeholder="Trx id / cheque no"
                      onChange={(e) => setPayReference(e.target.value)}
                    />
                  </div>
                  <Button type="submit" disabled={pay.isPending || !(Number(payAmount) > 0)}>
                    Pay
                  </Button>
                  {Number(p.dueAmount) > 0 ? (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setPayAmount(p.dueAmount)}
                    >
                      Pay full due {taka(p.dueAmount)}
                    </Button>
                  ) : null}
                  <p className="w-full text-xs text-muted-foreground">
                    Partial payments are fine. Paying more than the due becomes advance allocated to
                    this purchase.
                  </p>
                </form>
              </section>

              <section className="rounded-xl border bg-card p-4">
                <h2 className="mb-2 text-sm font-medium">History</h2>
                {p.payments.length === 0 && p.returns.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No payments or returns yet. Receive goods, then record payment here.
                  </p>
                ) : (
                  <ul className="divide-y text-sm">
                    {p.returns.map((r) => (
                      <li key={r.id} className="flex flex-wrap gap-2 py-2">
                        <span>
                          Return {taka(r.amount)}
                          {r.reason ? ` · ${r.reason}` : ''}
                          {Number(r.refundAmount) > 0
                            ? ` · refund ${taka(r.refundAmount)} (${r.refundMethod ?? ''})`
                            : ''}
                        </span>
                        <span className="ml-auto text-xs text-muted-foreground">
                          {new Date(r.createdAt).toLocaleString()}
                        </span>
                      </li>
                    ))}
                    {p.payments.map((payRow) => (
                      <li key={payRow.id} className="flex flex-wrap gap-2 py-2">
                        <span>
                          {payRow.direction === 'OUT' ? 'Paid' : 'Refund received'} ·{' '}
                          {methodLabel(payRow.method)}
                          {payRow.reference ? ` · ${payRow.reference}` : ''}
                        </span>
                        <span className="ml-auto font-medium">
                          {payRow.direction === 'OUT' ? '−' : '+'}
                          {taka(payRow.amount)}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {new Date(payRow.paidAt).toLocaleString()}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          </>
        )}
      </div>
    </AppShell>
  );
}
