'use client';

import { formatBDT, formatPoints } from '@shopmaster/shared';
import { Printer, X } from 'lucide-react';
import { useState } from 'react';
import QRCode from 'react-qr-code';
import { useLang } from '@/lib/i18n';
import { Button } from '@/components/ui/button';
import type { SaleDetail } from '@/lib/api';
import { formatDhakaDateTime } from '../lib/datetime';

export type ReceiptFormat = '58mm' | '80mm' | 'A4';

/** Taka string ("1234.50") -> ৳ lakh-grouped display via shared poisha helper. */
export function taka(value: string | number): string {
  return formatBDT(Math.round(Number(value) * 100));
}

/** Plain-text invoice summary encoded in the receipt QR (phone-scannable,
 * no sensitive data, no URL). */
export function invoiceQrPayload(sale: SaleDetail): string {
  const lines = [
    sale.business.name,
    `Invoice: ${sale.invoiceNo}`,
    `Date: ${formatDhakaDateTime(sale.soldAt)}`,
    `Total: ${taka(sale.totalAmount)}`,
    `Paid: ${taka(sale.paidAmount)}`,
  ];
  if (Number(sale.exchangeAmount ?? 0) > 0) {
    lines.push(`Exchange: ${taka(sale.exchangeAmount ?? 0)}`);
  }
  if (Number(sale.giftCardAmount ?? 0) > 0) {
    lines.push(`Gift card: ${taka(sale.giftCardAmount ?? 0)}`);
  }
  if (Number(sale.walletAmount ?? 0) > 0) {
    lines.push(`Wallet: ${taka(sale.walletAmount ?? 0)}`);
  }
  if (Number(sale.deliveryChargeAmount ?? 0) > 0) {
    const dl = sale.deliveries?.[0];
    lines.push(
      `Delivery charge: ${taka(sale.deliveryChargeAmount ?? 0)}${dl ? ` (${dl.number})` : ''}`,
    );
  }
  if (sale.emiPlan) {
    lines.push(
      `Bank EMI: ${sale.emiPlan.bankName} ${sale.emiPlan.tenureMonths}mo ${taka(sale.emiPlan.principalAmount)} (${sale.emiPlan.number})`,
    );
    lines.push(`Monthly EMI: ${taka(sale.emiPlan.monthlyEmiAmount)}`);
  } else if (Number(sale.emiAmount ?? 0) > 0) {
    lines.push(`Bank EMI: ${taka(sale.emiAmount ?? 0)}`);
  }
  if (Number(sale.dueAmount) > 0) lines.push(`Due: ${taka(sale.dueAmount)}`);
  return lines.join('\n');
}

function InvoiceQr({ sale, sizeMm }: { sale: SaleDetail; sizeMm: number }) {
  const { t } = useLang();
  return (
    <div className="flex flex-col items-center gap-1 pt-2">
      <QRCode
        value={invoiceQrPayload(sale)}
        size={160}
        style={{ width: `${sizeMm}mm`, height: `${sizeMm}mm` }}
        aria-label={`Invoice QR ${sale.invoiceNo}`}
        role="img"
      />
      <p className="text-center text-[9px]">{t('receipt.scanQr')}</p>
    </div>
  );
}

function businessAddress(sale: SaleDetail): string {
  const b = sale.business;
  return [b.addressLine, b.city, b.district].filter(Boolean).join(', ');
}

function ThermalReceipt({ sale, widthMm }: { sale: SaleDetail; widthMm: 58 | 80 }) {
  const b = sale.business;
  const line = '--------------------------------';
  return (
    <div
      className="mx-auto bg-white font-mono text-[11px] leading-snug text-black"
      style={{ width: `${widthMm}mm`, padding: '3mm' }}
    >
      <div className="text-center">
        {b.logoUrl ? (
          <img src={b.logoUrl} alt="" className="mx-auto mb-1 h-10 w-10 object-contain" />
        ) : null}
        <p className="text-sm font-bold">{b.name}</p>
        <p>{sale.branch.name}</p>
        {businessAddress(sale) ? <p>{businessAddress(sale)}</p> : null}
        {b.phone ? <p>Phone: {b.phone}</p> : null}
      </div>
      <p>{line}</p>
      <p>Invoice: {sale.invoiceNo}</p>
      <p>Date: {formatDhakaDateTime(sale.soldAt)}</p>
      <p>Customer: {sale.customer ? sale.customer.name : 'Walk-in'}</p>
      {sale.cashier ? <p>Cashier: {sale.cashier.user.fullName}</p> : null}
      <p>{line}</p>
      {sale.items.map((item) => (
        <div key={item.id}>
          <p>{item.productName}</p>
          <p className="flex justify-between">
            <span>
              {item.quantity} x {taka(item.unitPrice)}
              {Number(item.discountAmount) > 0 ? ` (-${taka(item.discountAmount)})` : ''}
            </span>
            <span>{taka(item.lineTotal)}</span>
          </p>
        </div>
      ))}
      <p>{line}</p>
      <Row label="Subtotal" value={taka(sale.subtotal)} />
      {Number(sale.discountAmount) > 0 ? (
        <Row label="Discount" value={`-${taka(sale.discountAmount)}`} />
      ) : null}
      {Number(sale.taxAmount) > 0 ? (
        <Row label={`VAT (${sale.taxRatePercent}%)`} value={taka(sale.taxAmount)} />
      ) : null}
      {Number(sale.deliveryChargeAmount ?? 0) > 0 ? (
        <Row label="Delivery charge" value={taka(sale.deliveryChargeAmount ?? 0)} />
      ) : null}
      <p className="flex justify-between text-[13px] font-bold">
        <span>TOTAL</span>
        <span>{taka(sale.totalAmount)}</span>
      </p>
      {sale.payments
        .filter((p) => p.direction === 'IN')
        .map((p) => (
          <Row key={p.id} label={p.method} value={taka(p.amount)} />
        ))}
      {(sale.exchanges ?? []).map((e) => (
        <Row
          key={e.id}
          label={`Exchange: ${e.name}${e.imeiSerial ? ` (${e.imeiSerial})` : ''}`}
          value={`-${taka(e.exchangeValue)}`}
        />
      ))}
      {(sale.giftCardEntries ?? [])
        .filter((e) => e.type === 'REDEEM')
        .map((e) => (
          <Row
            key={e.id}
            label={`Gift card ${e.codeMasked ?? ''}`.trim()}
            value={taka(Math.abs(Number(e.amount)))}
          />
        ))}
      {(sale.walletEntries ?? [])
        .filter((e) => e.type === 'SPEND')
        .map((e) => (
          <Row key={e.id} label="Wallet" value={taka(Math.abs(Number(e.amount)))} />
        ))}
      {sale.emiPlan ? (
        <Row
          label={`Bank EMI (${sale.emiPlan.bankName} ${sale.emiPlan.tenureMonths}mo)`}
          value={taka(sale.emiPlan.principalAmount)}
        />
      ) : Number(sale.emiAmount ?? 0) > 0 ? (
        <Row label="Bank EMI" value={taka(sale.emiAmount ?? 0)} />
      ) : null}
      <Row label="Paid" value={taka(sale.paidAmount)} />
      {Number(sale.changeAmount) > 0 ? (
        <Row label="Change" value={taka(sale.changeAmount)} />
      ) : null}
      {Number(sale.dueAmount) > 0 ? (
        <p className="flex justify-between font-bold">
          <span>DUE (Baki)</span>
          <span>{taka(sale.dueAmount)}</span>
        </p>
      ) : null}
      {Number(sale.returnedAmount) > 0 ? (
        <Row label="Returned" value={taka(sale.returnedAmount)} />
      ) : null}
      {sale.couponCode && Number(sale.couponDiscountAmount ?? 0) > 0 ? (
        <Row
          label={`Coupon (${sale.couponCode})`}
          value={`-${taka(sale.couponDiscountAmount ?? 0)}`}
        />
      ) : null}
      {(sale.loyaltyPointsRedeemed ?? 0) > 0 ? (
        <Row
          label={`Loyalty redeemed (${formatPoints(sale.loyaltyPointsRedeemed ?? 0)} pts)`}
          value={`-${taka(sale.loyaltyDiscountAmount ?? 0)}`}
        />
      ) : null}
      {(sale.loyaltyPointsEarned ?? 0) > 0 ? (
        <Row
          label="Loyalty points earned"
          value={`${formatPoints(sale.loyaltyPointsEarned ?? 0)} pts`}
        />
      ) : null}
      {sale.emiPlan ? (
        <>
          <p>{line}</p>
          <p className="font-bold">EMI SCHEDULE ({sale.emiPlan.number})</p>
          <Row label="Bank" value={sale.emiPlan.bankName} />
          <Row
            label="Tenure / rate"
            value={`${sale.emiPlan.tenureMonths} mo · ${sale.emiPlan.annualRatePercent}%`}
          />
          <Row label="Monthly EMI" value={taka(sale.emiPlan.monthlyEmiAmount)} />
          <Row label="Total interest" value={taka(sale.emiPlan.totalInterestAmount)} />
          {Number(sale.emiPlan.processingFeeAmount) > 0 ? (
            <Row label="Processing fee" value={taka(sale.emiPlan.processingFeeAmount)} />
          ) : null}
          <Row label="Total payable to bank" value={taka(sale.emiPlan.totalPayableAmount)} />
          {sale.emiPlan.schedule.map((row) => (
            <Row
              key={row.sequence}
              label={`${row.sequence}. ${row.dueDate}`}
              value={taka(row.amount)}
            />
          ))}
          <p>Pay installments to the bank, not the shop.</p>
        </>
      ) : null}
      <p>{line}</p>
      <InvoiceQr sale={sale} sizeMm={widthMm === 58 ? 20 : 24} />
      <p className="text-center">{b.settings.receiptFooter || 'Thank you!'}</p>
      <p className="text-center">Powered by ShopMaster</p>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <p className="flex justify-between">
      <span>{label}</span>
      <span>{value}</span>
    </p>
  );
}

function A4Invoice({ sale }: { sale: SaleDetail }) {
  const b = sale.business;
  return (
    <div className="mx-auto w-full max-w-[210mm] bg-white p-8 text-sm text-black">
      <div className="flex items-start justify-between border-b pb-4">
        <div className="flex items-center gap-3">
          {b.logoUrl ? <img src={b.logoUrl} alt="" className="h-14 w-14 object-contain" /> : null}
          <div>
            <p className="text-xl font-bold">{b.name}</p>
            <p>{sale.branch.name}</p>
            {businessAddress(sale) ? <p>{businessAddress(sale)}</p> : null}
            {b.phone ? <p>Phone: {b.phone}</p> : null}
            {b.email ? <p>{b.email}</p> : null}
          </div>
        </div>
        <div className="text-right">
          <p className="text-lg font-bold">INVOICE</p>
          <p>{sale.invoiceNo}</p>
          <p>{formatDhakaDateTime(sale.soldAt)}</p>
          <p className="font-medium">{sale.paymentStatus.replace('_', ' ')}</p>
        </div>
      </div>
      <div className="py-4">
        <p className="font-semibold">Billed to</p>
        <p>{sale.customer ? sale.customer.name : 'Walk-in customer'}</p>
        {sale.customer?.phone ? <p>{sale.customer.phone}</p> : null}
        {sale.customer?.address ? <p>{sale.customer.address}</p> : null}
      </div>
      <table className="w-full border-collapse">
        <thead>
          <tr className="border-y bg-neutral-100 text-left">
            <th className="py-2 pr-2">#</th>
            <th className="py-2 pr-2">Item</th>
            <th className="py-2 pr-2 text-right">Qty</th>
            <th className="py-2 pr-2 text-right">Unit price</th>
            <th className="py-2 pr-2 text-right">Discount</th>
            <th className="py-2 text-right">Amount</th>
          </tr>
        </thead>
        <tbody>
          {sale.items.map((item, idx) => (
            <tr key={item.id} className="border-b">
              <td className="py-2 pr-2">{idx + 1}</td>
              <td className="py-2 pr-2">{item.productName}</td>
              <td className="py-2 pr-2 text-right">{item.quantity}</td>
              <td className="py-2 pr-2 text-right">{taka(item.unitPrice)}</td>
              <td className="py-2 pr-2 text-right">
                {Number(item.discountAmount) > 0 ? `-${taka(item.discountAmount)}` : '—'}
              </td>
              <td className="py-2 text-right">{taka(item.lineTotal)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="ml-auto w-72 space-y-1 pt-4">
        <Row label="Subtotal" value={taka(sale.subtotal)} />
        {Number(sale.discountAmount) > 0 ? (
          <Row label="Discount" value={`-${taka(sale.discountAmount)}`} />
        ) : null}
        {sale.couponCode && Number(sale.couponDiscountAmount ?? 0) > 0 ? (
          <Row
            label={`Coupon (${sale.couponCode})`}
            value={`-${taka(sale.couponDiscountAmount ?? 0)}`}
          />
        ) : null}
        {Number(sale.taxAmount) > 0 ? (
          <Row label={`VAT (${sale.taxRatePercent}%)`} value={taka(sale.taxAmount)} />
        ) : null}
        <p className="flex justify-between border-t pt-2 text-base font-bold">
          <span>Total</span>
          <span>{taka(sale.totalAmount)}</span>
        </p>
        {sale.payments.map((p) => (
          <Row
            key={p.id}
            label={`${p.direction === 'IN' ? 'Paid' : 'Refund'} · ${p.method}${p.reference ? ` (${p.reference})` : ''}`}
            value={`${p.direction === 'OUT' ? '-' : ''}${taka(p.amount)}`}
          />
        ))}
        {(sale.exchanges ?? []).map((e) => (
          <Row
            key={e.id}
            label={`Exchange: ${e.name}${e.brand ? ` · ${e.brand}` : ''}${e.model ? ` ${e.model}` : ''}${e.imeiSerial ? ` · IMEI ${e.imeiSerial}` : ''}${e.condition ? ` · ${e.condition}` : ''}`}
            value={`-${taka(e.exchangeValue)}`}
          />
        ))}
        {(sale.giftCardEntries ?? [])
          .filter((e) => e.type === 'REDEEM')
          .map((e) => (
            <Row
              key={e.id}
              label={`Paid · Gift card ${e.codeMasked ?? ''}`.trim()}
              value={taka(Math.abs(Number(e.amount)))}
            />
          ))}
        {(sale.walletEntries ?? [])
          .filter((e) => e.type === 'SPEND')
          .map((e) => (
            <Row key={e.id} label="Paid · Wallet" value={taka(Math.abs(Number(e.amount)))} />
          ))}
        {sale.emiPlan ? (
          <Row
            label={`Paid · Bank EMI (${sale.emiPlan.bankName} ${sale.emiPlan.tenureMonths}mo · ${sale.emiPlan.number})`}
            value={taka(sale.emiPlan.principalAmount)}
          />
        ) : Number(sale.emiAmount ?? 0) > 0 ? (
          <Row label="Paid · Bank EMI" value={taka(sale.emiAmount ?? 0)} />
        ) : null}
        <Row label="Paid" value={taka(sale.paidAmount)} />
        {Number(sale.changeAmount) > 0 ? (
          <Row label="Change returned" value={taka(sale.changeAmount)} />
        ) : null}
        {Number(sale.dueAmount) > 0 ? (
          <p className="flex justify-between font-bold">
            <span>Due (Baki)</span>
            <span>{taka(sale.dueAmount)}</span>
          </p>
        ) : null}
      </div>
      {sale.emiPlan ? (
        <div className="pt-6">
          <p className="font-semibold">
            Bank EMI schedule — {sale.emiPlan.bankName} ({sale.emiPlan.number})
          </p>
          <p className="text-neutral-600">
            {sale.emiPlan.tenureMonths} months · {sale.emiPlan.annualRatePercent}% p.a. reducing
            balance · Monthly EMI {taka(sale.emiPlan.monthlyEmiAmount)} · Total interest{' '}
            {taka(sale.emiPlan.totalInterestAmount)}
            {Number(sale.emiPlan.processingFeeAmount) > 0
              ? ` · Processing fee ${taka(sale.emiPlan.processingFeeAmount)} (in first installment)`
              : ''}{' '}
            · Total payable to bank {taka(sale.emiPlan.totalPayableAmount)}. Installments are paid
            to the bank, not the shop.
          </p>
          <table className="mt-2 w-full border-collapse">
            <thead>
              <tr className="border-y bg-neutral-100 text-left">
                <th className="py-1 pr-2">#</th>
                <th className="py-1 pr-2">Due date</th>
                <th className="py-1 pr-2 text-right">Installment</th>
                <th className="py-1 pr-2 text-right">Principal</th>
                <th className="py-1 pr-2 text-right">Interest</th>
                <th className="py-1 text-right">Balance</th>
              </tr>
            </thead>
            <tbody>
              {sale.emiPlan.schedule.map((row) => (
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
      ) : null}
      <InvoiceQr sale={sale} sizeMm={28} />
      <p className="pt-4 text-center text-neutral-600">
        {b.settings.receiptFooter || 'Thank you for your business!'}
      </p>
    </div>
  );
}

export function ReceiptView({ sale, format }: { sale: SaleDetail; format: ReceiptFormat }) {
  if (format === 'A4') return <A4Invoice sale={sale} />;
  return <ThermalReceipt sale={sale} widthMm={format === '58mm' ? 58 : 80} />;
}

/**
 * Receipt modal with 58mm / 80mm thermal + A4 toggle. Printing uses the
 * #receipt-print area + @media print CSS in globals.css so only the
 * receipt (at its physical mm width) reaches the printer.
 */
export function ReceiptModal({ sale, onClose }: { sale: SaleDetail; onClose: () => void }) {
  const [format, setFormat] = useState<ReceiptFormat>('80mm');
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Receipt ${sale.invoiceNo}`}
    >
      <div className="w-full max-w-3xl rounded-xl bg-background p-4 shadow-xl">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <p className="mr-auto font-semibold">
            {sale.invoiceNo} · {taka(sale.totalAmount)}
            {sale.idempotentReplay ? ' (already recorded)' : ''}
          </p>
          {(['58mm', '80mm', 'A4'] as ReceiptFormat[]).map((f) => (
            <Button
              key={f}
              size="sm"
              variant={format === f ? 'default' : 'outline'}
              onClick={() => setFormat(f)}
            >
              {f}
            </Button>
          ))}
          <Button size="sm" onClick={() => window.print()}>
            <Printer className="mr-1 h-4 w-4" aria-hidden /> Print
          </Button>
          <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close receipt">
            <X className="h-4 w-4" aria-hidden />
          </Button>
        </div>
        <div className="max-h-[75vh] overflow-y-auto rounded-lg border bg-neutral-200 p-3 dark:bg-neutral-800">
          <div id="receipt-print">
            <ReceiptView sale={sale} format={format} />
          </div>
        </div>
      </div>
    </div>
  );
}
