'use client';

import { formatBDT } from '@shopmaster/shared';
import { Printer, X } from 'lucide-react';
import { Button } from '@/components/ui/button';

export interface ProvisionalReceiptData {
  /** Local short reference (first 8 chars of the idempotency UUID). */
  localRef: string;
  createdAt: string;
  customerName?: string | null;
  lines: { name: string; quantity: number; unitLabel?: string; lineTotalPoisha: number }[];
  totalPoisha: number;
  /** Exchange/trade-in lines taken as payment-in-kind (included in paid). */
  exchangeLines?: { name: string; valuePoisha: number }[];
  paidPoisha: number;
  duePoisha: number;
  changePoisha: number;
}

/**
 * Receipt for an offline sale. Deliberately NOT an invoice: no invoice
 * number is invented on-device — the real number is assigned by the server
 * when the sale syncs. Marked OFFLINE — PENDING SYNC with the local ref.
 */
export function ProvisionalReceipt({
  data,
  onClose,
}: {
  data: ProvisionalReceiptData;
  onClose: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Offline sale receipt — pending sync"
    >
      <div className="max-h-[90vh] w-full max-w-sm overflow-y-auto rounded-xl bg-card p-5 shadow-xl">
        <div className="mb-3 flex items-start justify-between gap-2">
          <div>
            <p className="rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-center text-sm font-bold tracking-wide text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
              OFFLINE — PENDING SYNC
            </p>
            <p className="mt-2 text-xs text-muted-foreground">
              Local ref: <strong className="text-foreground">{data.localRef}</strong> ·{' '}
              {new Date(data.createdAt).toLocaleString('en-GB', { timeZone: 'Asia/Dhaka' })}
            </p>
            <p className="text-xs text-muted-foreground">
              Customer: {data.customerName ?? 'Walk-in'}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              This is a provisional receipt, not a tax invoice. The invoice number is assigned when
              the sale syncs to the server.
            </p>
          </div>
          <Button
            size="icon"
            variant="ghost"
            className="h-8 w-8 shrink-0"
            aria-label="Close receipt"
            onClick={onClose}
          >
            <X className="h-4 w-4" aria-hidden />
          </Button>
        </div>
        <ul className="divide-y text-sm">
          {data.lines.map((line, i) => (
            <li key={i} className="flex justify-between gap-2 py-1.5">
              <span>
                {line.name}
                <span className="block text-xs text-muted-foreground">
                  {line.quantity}
                  {line.unitLabel ? ` ${line.unitLabel}` : ''}
                </span>
              </span>
              <span className="font-medium">{formatBDT(line.lineTotalPoisha)}</span>
            </li>
          ))}
        </ul>
        <dl className="mt-3 space-y-1 border-t pt-3 text-sm">
          <div className="flex justify-between text-base font-bold">
            <dt>Total</dt>
            <dd>{formatBDT(data.totalPoisha)}</dd>
          </div>
          {(data.exchangeLines ?? []).map((e, i) => (
            <div key={i} className="flex justify-between">
              <dt>Exchange: {e.name}</dt>
              <dd>-{formatBDT(e.valuePoisha)}</dd>
            </div>
          ))}
          <div className="flex justify-between">
            <dt>Paid</dt>
            <dd>{formatBDT(data.paidPoisha)}</dd>
          </div>
          {data.changePoisha > 0 ? (
            <div className="flex justify-between">
              <dt>Change</dt>
              <dd>{formatBDT(data.changePoisha)}</dd>
            </div>
          ) : null}
          {data.duePoisha > 0 ? (
            <div className="flex justify-between font-semibold">
              <dt>Due (baki)</dt>
              <dd>{formatBDT(data.duePoisha)}</dd>
            </div>
          ) : null}
        </dl>
        <div className="mt-4 flex gap-2">
          <Button variant="outline" className="flex-1" onClick={() => window.print()}>
            <Printer className="mr-1 h-4 w-4" aria-hidden /> Print
          </Button>
          <Button className="flex-1" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    </div>
  );
}
