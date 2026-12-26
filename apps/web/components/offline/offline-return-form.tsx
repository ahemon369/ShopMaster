'use client';

import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useLang } from '@/lib/i18n';
import { enqueueReturn, getDeviceId, newUuid, registerBackgroundSync } from '@/lib/offline/db';
import { notifyOutboxChanged } from '@/lib/offline/events';
import { searchSnapshotProducts } from '@/lib/offline/db';
import type { SnapshotProduct } from '@/lib/offline/types';

const selectClass =
  'flex h-9 rounded-md border border-input bg-background px-2 py-1 text-sm';

/**
 * Offline return capture (manual invoice reference + snapshot product).
 * Queues into the same Dexie outbox as offline sales; the server validates
 * quantities/stock/refund at sync — nothing is final on-device.
 */
export function OfflineReturnForm({
  tenantId,
  branchId,
  userId,
  products,
}: {
  tenantId: string;
  branchId: string;
  userId: string;
  products?: SnapshotProduct[];
}) {
  const { t } = useLang();
  const [invoiceNo, setInvoiceNo] = useState('');
  const [query, setQuery] = useState('');
  const [productId, setProductId] = useState('');
  const [qty, setQty] = useState('1');
  const [refundMethod, setRefundMethod] = useState('CASH');
  const [reason, setReason] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [receiptRef, setReceiptRef] = useState<string | null>(null);

  const matches = useMemo(
    () => (products ? searchSnapshotProducts(products, query, 20).map((m) => m.product) : []),
    [products, query],
  );
  const product = products?.find((p) => p.id === productId);

  async function queue() {
    const quantity = Math.floor(Number(qty) || 0);
    if (!invoiceNo.trim() || !product || quantity < 1) {
      setMessage(t('offlineReturn.needInvoiceProduct'));
      return;
    }
    const key = newUuid();
    await enqueueReturn({
      tenantId,
      branchId,
      userId,
      deviceId: await getDeviceId(),
      idempotencyKey: key,
      returnPayload: {
        invoiceNo: invoiceNo.trim(),
        items: [{ productId: product.id, quantity, productName: product.name }],
        refundMethod,
        reason: reason.trim() || undefined,
      },
      itemSummary: `${t('offlineReturn.returnBadge')} ${invoiceNo.trim()}: ${product.name} × ${quantity}`,
    });
    await registerBackgroundSync();
    notifyOutboxChanged();
    setReceiptRef(key.slice(0, 8));
    setMessage(`${t('offlineReturn.queued')} ${key.slice(0, 8)}`);
    setInvoiceNo('');
    setQty('1');
    setReason('');
  }

  return (
    <div className="space-y-2 rounded-lg border p-3">
      <h3 className="text-sm font-semibold">{t('offlineReturn.title')}</h3>
      <p className="text-xs text-muted-foreground">{t('offlineReturn.hint')}</p>
      <div className="flex flex-wrap gap-2">
        <Input
          value={invoiceNo}
          onChange={(e) => setInvoiceNo(e.target.value)}
          placeholder={t('offlineReturn.invoiceNo')}
          aria-label={t('offlineReturn.invoiceNo')}
          className="w-36"
        />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('offlineReturn.searchProduct')}
          aria-label={t('offlineReturn.searchProduct')}
          className="min-w-44 flex-1"
        />
        <select
          value={productId}
          onChange={(e) => setProductId(e.target.value)}
          aria-label={t('offlineReturn.product')}
          className={`${selectClass} min-w-44 flex-1`}
        >
          <option value="">{t('offlineReturn.product')}…</option>
          {matches.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
              {p.sku ? ` (${p.sku})` : ''}
            </option>
          ))}
        </select>
        <Input
          value={qty}
          onChange={(e) => setQty(e.target.value)}
          inputMode="numeric"
          aria-label={t('offlineReturn.qty')}
          className="w-20"
        />
        <select
          value={refundMethod}
          onChange={(e) => setRefundMethod(e.target.value)}
          aria-label={t('offlineReturn.refundMethod')}
          className={selectClass}
        >
          {['CASH', 'BKASH', 'NAGAD', 'ROCKET', 'CARD', 'BANK'].map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
        <Input
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder={t('offlineReturn.reason')}
          aria-label={t('offlineReturn.reason')}
          className="min-w-40 flex-1"
        />
        <Button type="button" size="sm" onClick={() => void queue()}>
          {t('offlineReturn.queue')}
        </Button>
      </div>
      {message ? (
        <p className="text-xs text-muted-foreground" role="status">
          {message}
        </p>
      ) : null}
      {receiptRef ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={t('offlineReturn.pendingSync')}
        >
          <div className="w-full max-w-sm space-y-3 rounded-xl bg-card p-5 shadow-xl">
            <p className="rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-center text-sm font-bold text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
              {t('offlineReturn.pendingSync')}
            </p>
            <p className="text-xs text-muted-foreground">
              Local ref: <strong className="text-foreground">{receiptRef}</strong>.{' '}
              {t('offlineReturn.hint')}
            </p>
            <div className="flex gap-2">
              <Button variant="outline" className="flex-1" onClick={() => window.print()}>
                Print
              </Button>
              <Button className="flex-1" onClick={() => setReceiptRef(null)}>
                Done
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
