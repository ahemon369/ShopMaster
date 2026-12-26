/* eslint-disable @typescript-eslint/no-explicit-any -- Prisma row serializers */
import { dec, poishaOf } from '../sales/sales.service';

/** Serializers shared by suppliers/purchases services (Phase 9).
 * Money leaves the API as taka strings with 2dp. */

export function serializeSupplier(s: any) {
  if (!s) return s;
  const balance = poishaOf(s.currentBalance);
  return {
    ...s,
    openingBalance: dec(poishaOf(s.openingBalance)),
    currentBalance: dec(balance),
    dueAmount: dec(Math.max(balance, 0)),
    promisedPaymentDate: s.promisedPaymentDate
      ? new Date(s.promisedPaymentDate).toISOString().slice(0, 10)
      : null,
    promisedPaymentNote: s.promisedPaymentNote ?? null,
    advanceAmount: dec(Math.max(-balance, 0)),
  };
}

export function serializePurchase(p: any) {
  if (!p) return p;
  const money = [
    'subtotal',
    'discountAmount',
    'taxAmount',
    'totalAmount',
    'paidAmount',
    'dueAmount',
    'receivedValue',
    'returnedAmount',
  ] as const;
  const out = { ...p };
  for (const key of money) out[key] = dec(poishaOf(p[key]));
  out.taxRatePercent = Number(p.taxRatePercent ?? 0);
  out.recognisedValue = dec(poishaOf(p.receivedValue) - poishaOf(p.returnedAmount));
  if (Array.isArray(p.items)) out.items = p.items.map(serializePurchaseItem);
  if (Array.isArray(p.payments)) {
    out.payments = p.payments.map((pay: any) => ({ ...pay, amount: dec(poishaOf(pay.amount)) }));
  }
  if (Array.isArray(p.returns)) {
    out.returns = p.returns.map((r: any) => ({
      ...r,
      amount: dec(poishaOf(r.amount)),
      dueReduced: dec(poishaOf(r.dueReduced)),
      refundAmount: dec(poishaOf(r.refundAmount)),
    }));
  }
  if (p.supplier) out.supplier = serializeSupplier(p.supplier);
  return out;
}

function serializePurchaseItem(item: any) {
  return {
    ...item,
    unitCost: dec(poishaOf(item.unitCost)),
    discountAmount: dec(poishaOf(item.discountAmount)),
    lineTotal: dec(poishaOf(item.lineTotal)),
    outstandingQuantity: item.quantity - item.receivedQuantity,
    returnableQuantity: item.receivedQuantity - item.returnedQuantity,
  };
}
