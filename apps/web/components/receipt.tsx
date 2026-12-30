'use client';

import { formatBDT, formatPoints, moneyInWords } from '@shopmaster/shared';
import { Printer, X } from 'lucide-react';
import { useState, type CSSProperties, type ReactNode } from 'react';
import QRCode from 'react-qr-code';
import { useLang } from '@/lib/i18n';
import { Button } from '@/components/ui/button';
import type { SaleDetail } from '@/lib/api';
import { formatDhakaDateTime } from '../lib/datetime';

export type ReceiptFormat = '58mm' | '80mm' | 'A4';

/* Premium receipt design language (shared with the rent receipt):
   deep-navy header band, gold accent rule, clean zebra table, inverted
   total bar, amount-in-words box, QR card and navy footer. Colours are
   forced to print (print-color-adjust) and degrade to bold black/white
   on thermal printers. Data shown is unchanged. */
const NAVY = '#0b2440';
const NAVY_2 = '#123a63';
const GOLD = '#c9a227';
const GOLD_LIGHT = '#f3d67b';
const printExact: CSSProperties = {
  WebkitPrintColorAdjust: 'exact',
  printColorAdjust: 'exact',
};

/** Taka string ("1234.50") -> ৳ lakh-grouped display via shared poisha helper. */
export function taka(value: string | number): string {
  return formatBDT(Math.round(Number(value) * 100));
}

/** Amount in words for the receipt total ("Fifteen Thousand Taka only"). */
export function totalInWords(sale: SaleDetail): string {
  return moneyInWords(Math.round(Number(sale.totalAmount) * 100), 'BDT');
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
    <div className="flex flex-col items-center gap-1.5 pt-3">
      <div
        className="rounded-xl border-2 p-2"
        style={{ ...printExact, borderColor: GOLD, background: '#fff' }}
      >
        <QRCode
          value={invoiceQrPayload(sale)}
          size={160}
          style={{ width: `${sizeMm}mm`, height: `${sizeMm}mm`, display: 'block' }}
          aria-label={`Invoice QR ${sale.invoiceNo}`}
          role="img"
        />
      </div>
      <p className="text-center text-[9px] font-semibold uppercase tracking-[0.14em] text-neutral-500">
        {t('receipt.scanQr')}
      </p>
    </div>
  );
}

function businessAddress(sale: SaleDetail): string {
  const b = sale.business;
  return [b.addressLine, b.city, b.district].filter(Boolean).join(', ');
}

function Row({
  label,
  value,
  bold,
  danger,
}: {
  label: ReactNode;
  value: ReactNode;
  bold?: boolean;
  danger?: boolean;
}) {
  return (
    <p
      className={`flex items-baseline justify-between gap-3 py-[2px] ${bold ? 'font-bold' : ''}`}
      style={danger ? { color: '#b42318' } : undefined}
    >
      <span className="min-w-0">{label}</span>
      <span className="shrink-0 tabular-nums">{value}</span>
    </p>
  );
}

function GrandTotal({ label, value, large }: { label: string; value: string; large?: boolean }) {
  return (
    <p
      className={`my-1.5 flex items-center justify-between rounded-lg px-3 font-extrabold text-white ${
        large ? 'py-2.5 text-base' : 'py-2 text-[13px]'
      }`}
      style={{ ...printExact, background: `linear-gradient(135deg, ${NAVY}, ${NAVY_2})` }}
    >
      <span className="uppercase tracking-[0.14em]">{label}</span>
      <span className="tabular-nums" style={{ color: GOLD_LIGHT }}>
        {value}
      </span>
    </p>
  );
}

function WordsBox({ sale }: { sale: SaleDetail }) {
  const { t } = useLang();
  return (
    <div
      className="mt-2.5 rounded-lg border-[1.5px] border-dashed px-3 py-2"
      style={{ ...printExact, borderColor: GOLD, background: '#fffbf0' }}
    >
      <p
        className="text-[9px] font-bold uppercase tracking-[0.14em]"
        style={{ color: '#8a6d14' }}
      >
        {t('receipt.amountInWords')}
      </p>
      <p className="text-[11px] font-medium leading-snug">{totalInWords(sale)}</p>
    </div>
  );
}

function GoldRule() {
  return (
    <div
      aria-hidden
      className="h-[3px]"
      style={{
        ...printExact,
        background: `linear-gradient(90deg, ${GOLD}, #e7c65a, ${GOLD})`,
      }}
    />
  );
}

function ThermalReceipt({ sale, widthMm }: { sale: SaleDetail; widthMm: 58 | 80 }) {
  const { t } = useLang();
  const b = sale.business;
  return (
    <div
      className="mx-auto overflow-hidden bg-white font-sans text-[11px] leading-snug text-black shadow-sm"
      style={{ width: `${widthMm}mm` }}
    >
      {/* Header band */}
      <div
        className="px-[4mm] pb-3 pt-[4mm] text-center text-white"
        style={{ ...printExact, background: `linear-gradient(135deg, ${NAVY}, ${NAVY_2})` }}
      >
        {b.logoUrl ? (
          <img
            src={b.logoUrl}
            alt=""
            className="mx-auto mb-1.5 h-12 w-12 rounded-lg bg-white object-contain p-1"
            style={printExact}
          />
        ) : null}
        <p className="text-[15px] font-extrabold uppercase leading-tight tracking-wide">
          {b.name}
        </p>
        <p className="text-[10px]" style={{ color: '#c7d7ea' }}>
          {sale.branch.name}
        </p>
        {businessAddress(sale) ? (
          <p className="text-[10px]" style={{ color: '#c7d7ea' }}>
            {businessAddress(sale)}
          </p>
        ) : null}
        {b.phone ? (
          <p className="text-[10px]" style={{ color: '#c7d7ea' }}>
            {t('receipt.phone')}: {b.phone}
          </p>
        ) : null}
        <p
          className="mx-auto mt-2 inline-block rounded-full border px-3 py-[2px] text-[10px] font-extrabold uppercase tracking-[0.2em]"
          style={{ ...printExact, borderColor: '#e7c65a', color: GOLD_LIGHT }}
        >
          {t('receipt.invoice')}
        </p>
      </div>
      <GoldRule />

      <div className="px-[4mm] pb-[4mm] pt-2.5">
        <div className="rounded-lg border border-neutral-200 bg-neutral-50 px-2.5 py-1.5" style={printExact}>
          <Row label={t('receipt.invoice')} value={<b>{sale.invoiceNo}</b>} />
          <Row label={t('receipt.date')} value={formatDhakaDateTime(sale.soldAt)} />
          <Row
            label={t('receipt.customer')}
            value={sale.customer ? sale.customer.name : t('receipt.walkIn')}
          />
          {sale.cashier ? (
            <Row label={t('receipt.cashier')} value={sale.cashier.user.fullName} />
          ) : null}
        </div>

        {/* Items */}
        <div className="mt-2.5">
          <div
            className="flex justify-between rounded-t-lg px-2.5 py-1.5 text-[9px] font-bold uppercase tracking-[0.14em] text-white"
            style={{ ...printExact, background: NAVY }}
          >
            <span>{t('receipt.item')}</span>
            <span>{t('receipt.amount')}</span>
          </div>
          {sale.items.map((item, idx) => (
            <div
              key={item.id}
              className="border-b border-neutral-100 px-2.5 py-1.5"
              style={idx % 2 ? { ...printExact, background: '#f8fafc' } : undefined}
            >
              <p className="font-semibold leading-tight">{item.productName}</p>
              <p className="flex justify-between text-neutral-600">
                <span>
                  {item.quantity} × {taka(item.unitPrice)}
                  {Number(item.discountAmount) > 0 ? ` (−${taka(item.discountAmount)})` : ''}
                </span>
                <span className="font-semibold text-black tabular-nums">
                  {taka(item.lineTotal)}
                </span>
              </p>
            </div>
          ))}
        </div>

        {/* Totals */}
        <div className="mt-2">
          <Row label={t('receipt.subtotal')} value={taka(sale.subtotal)} />
          {Number(sale.discountAmount) > 0 ? (
            <Row label={t('receipt.discount')} value={`−${taka(sale.discountAmount)}`} />
          ) : null}
          {Number(sale.taxAmount) > 0 ? (
            <Row label={`VAT (${sale.taxRatePercent}%)`} value={taka(sale.taxAmount)} />
          ) : null}
          {Number(sale.deliveryChargeAmount ?? 0) > 0 ? (
            <Row
              label={t('receipt.deliveryCharge')}
              value={taka(sale.deliveryChargeAmount ?? 0)}
            />
          ) : null}
          <GrandTotal label={t('receipt.total')} value={taka(sale.totalAmount)} />
          {sale.payments
            .filter((p) => p.direction === 'IN')
            .map((p) => (
              <Row key={p.id} label={p.method} value={taka(p.amount)} />
            ))}
          {(sale.exchanges ?? []).map((e) => (
            <Row
              key={e.id}
              label={`${t('receipt.exchange')}: ${e.name}${e.imeiSerial ? ` (${e.imeiSerial})` : ''}`}
              value={`−${taka(e.exchangeValue)}`}
            />
          ))}
          {(sale.giftCardEntries ?? [])
            .filter((e) => e.type === 'REDEEM')
            .map((e) => (
              <Row
                key={e.id}
                label={`${t('receipt.giftCard')} ${e.codeMasked ?? ''}`.trim()}
                value={taka(Math.abs(Number(e.amount)))}
              />
            ))}
          {(sale.walletEntries ?? [])
            .filter((e) => e.type === 'SPEND')
            .map((e) => (
              <Row
                key={e.id}
                label={t('receipt.wallet')}
                value={taka(Math.abs(Number(e.amount)))}
              />
            ))}
          {sale.emiPlan ? (
            <Row
              label={`${t('receipt.bankEmi')} (${sale.emiPlan.bankName} ${sale.emiPlan.tenureMonths}mo)`}
              value={taka(sale.emiPlan.principalAmount)}
            />
          ) : Number(sale.emiAmount ?? 0) > 0 ? (
            <Row label={t('receipt.bankEmi')} value={taka(sale.emiAmount ?? 0)} />
          ) : null}
          <Row label={t('receipt.paid')} value={taka(sale.paidAmount)} bold />
          {Number(sale.changeAmount) > 0 ? (
            <Row label={t('receipt.change')} value={taka(sale.changeAmount)} />
          ) : null}
          {Number(sale.dueAmount) > 0 ? (
            <Row label={t('receipt.due')} value={taka(sale.dueAmount)} bold danger />
          ) : null}
          {Number(sale.returnedAmount) > 0 ? (
            <Row label={t('receipt.returned')} value={taka(sale.returnedAmount)} />
          ) : null}
          {sale.couponCode && Number(sale.couponDiscountAmount ?? 0) > 0 ? (
            <Row
              label={`${t('receipt.coupon')} (${sale.couponCode})`}
              value={`−${taka(sale.couponDiscountAmount ?? 0)}`}
            />
          ) : null}
          {(sale.loyaltyPointsRedeemed ?? 0) > 0 ? (
            <Row
              label={`${t('receipt.loyaltyRedeemed')} (${formatPoints(sale.loyaltyPointsRedeemed ?? 0)} pts)`}
              value={`−${taka(sale.loyaltyDiscountAmount ?? 0)}`}
            />
          ) : null}
          {(sale.loyaltyPointsEarned ?? 0) > 0 ? (
            <Row
              label={t('receipt.loyaltyEarned')}
              value={`${formatPoints(sale.loyaltyPointsEarned ?? 0)} pts`}
            />
          ) : null}
        </div>

        <WordsBox sale={sale} />

        {sale.emiPlan ? (
          <div className="mt-3 border-t border-dashed border-neutral-300 pt-2">
            <p className="font-extrabold uppercase tracking-wide">
              EMI Schedule ({sale.emiPlan.number})
            </p>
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
            <p className="pt-1 text-neutral-600">Pay installments to the bank, not the shop.</p>
          </div>
        ) : null}

        <InvoiceQr sale={sale} sizeMm={widthMm === 58 ? 20 : 24} />
      </div>

      {/* Footer band */}
      <div
        className="px-[4mm] py-2.5 text-center text-[10px] leading-relaxed"
        style={{ ...printExact, background: NAVY, color: '#dbe7f5' }}
      >
        <p className="font-bold" style={{ color: GOLD_LIGHT }}>
          {b.settings.receiptFooter || t('receipt.thankYou')}
        </p>
        <p>{t('receipt.poweredBy')}</p>
      </div>
    </div>
  );
}

function A4Invoice({ sale }: { sale: SaleDetail }) {
  const { t } = useLang();
  const b = sale.business;
  const status = sale.paymentStatus.replace('_', ' ');
  return (
    <div className="relative mx-auto w-full max-w-[210mm] overflow-hidden rounded-2xl border border-neutral-200 bg-white text-sm text-black shadow-sm">
      {b.logoUrl ? (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 flex items-center justify-center opacity-[0.05]"
          style={printExact}
        >
          <img src={b.logoUrl} alt="" className="max-h-[45%] max-w-[45%] object-contain" />
        </div>
      ) : null}

      {/* Header band */}
      <div
        className="relative flex items-center justify-between gap-4 px-8 py-6 text-white"
        style={{ ...printExact, background: `linear-gradient(135deg, ${NAVY}, ${NAVY_2})` }}
      >
        <div className="flex items-center gap-4">
          {b.logoUrl ? (
            <img
              src={b.logoUrl}
              alt=""
              className="h-16 w-16 rounded-xl bg-white object-contain p-1.5"
              style={printExact}
            />
          ) : null}
          <div>
            <p className="text-[22px] font-extrabold uppercase leading-tight tracking-wide">
              {b.name}
            </p>
            <p className="text-[13px]" style={{ color: '#c7d7ea' }}>
              {sale.branch.name}
              {businessAddress(sale) ? ` · ${businessAddress(sale)}` : ''}
            </p>
            <p className="text-[13px]" style={{ color: '#c7d7ea' }}>
              {[b.phone ? `${t('receipt.phone')}: ${b.phone}` : '', b.email ?? '']
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
        </div>
        <div className="shrink-0 text-right">
          <p
            className="inline-block rounded-full border-[1.5px] px-4 py-1 text-sm font-extrabold uppercase tracking-[0.2em]"
            style={{ ...printExact, borderColor: '#e7c65a', color: GOLD_LIGHT }}
          >
            {t('receipt.invoice')}
          </p>
          <p className="mt-2 font-bold">{sale.invoiceNo}</p>
          <p className="text-[13px]" style={{ color: '#dbe7f5' }}>
            {formatDhakaDateTime(sale.soldAt)}
          </p>
          <p
            className="mt-1 inline-block rounded-full px-2.5 py-[2px] text-[11px] font-bold uppercase tracking-wider"
            style={{
              ...printExact,
              background:
                sale.paymentStatus === 'PAID'
                  ? '#067647'
                  : sale.paymentStatus === 'PARTIAL'
                    ? '#b54708'
                    : '#b42318',
              color: '#fff',
            }}
          >
            {status}
          </p>
        </div>
      </div>
      <GoldRule />

      <div className="relative px-8 pb-2 pt-6">
        <div className="grid grid-cols-2 gap-4 pb-5">
          <div
            className="rounded-xl border border-neutral-200 bg-neutral-50 px-4 py-3"
            style={printExact}
          >
            <p
              className="text-[10px] font-bold uppercase tracking-[0.14em]"
              style={{ color: '#b08a1e' }}
            >
              {t('receipt.billedTo')}
            </p>
            <p className="pt-1 text-[15px] font-bold">
              {sale.customer ? sale.customer.name : t('receipt.walkIn')}
            </p>
            {sale.customer?.phone ? (
              <p className="text-[13px] text-neutral-600">{sale.customer.phone}</p>
            ) : null}
            {sale.customer?.address ? (
              <p className="text-[13px] text-neutral-600">{sale.customer.address}</p>
            ) : null}
          </div>
          <div
            className="rounded-xl border border-neutral-200 bg-neutral-50 px-4 py-3"
            style={printExact}
          >
            <p
              className="text-[10px] font-bold uppercase tracking-[0.14em]"
              style={{ color: '#b08a1e' }}
            >
              {t('receipt.invoice')}
            </p>
            <div className="pt-1 text-[13px]">
              <Row label={t('receipt.invoice')} value={<b>{sale.invoiceNo}</b>} />
              <Row label={t('receipt.date')} value={formatDhakaDateTime(sale.soldAt)} />
              {sale.cashier ? (
                <Row label={t('receipt.cashier')} value={sale.cashier.user.fullName} />
              ) : null}
            </div>
          </div>
        </div>

        <table className="w-full border-collapse overflow-hidden rounded-xl">
          <thead>
            <tr
              className="text-left text-[11px] uppercase tracking-[0.12em] text-white"
              style={{ ...printExact, background: NAVY }}
            >
              <th className="px-3 py-2.5">#</th>
              <th className="px-3 py-2.5">{t('receipt.item')}</th>
              <th className="px-3 py-2.5 text-right">{t('receipt.qty')}</th>
              <th className="px-3 py-2.5 text-right">{t('receipt.unitPrice')}</th>
              <th className="px-3 py-2.5 text-right">{t('receipt.discount')}</th>
              <th className="px-3 py-2.5 text-right">{t('receipt.amount')}</th>
            </tr>
          </thead>
          <tbody>
            {sale.items.map((item, idx) => (
              <tr
                key={item.id}
                className="border-b border-neutral-100"
                style={idx % 2 ? { ...printExact, background: '#f8fafc' } : undefined}
              >
                <td className="px-3 py-2.5 text-neutral-500">{idx + 1}</td>
                <td className="px-3 py-2.5 font-semibold">{item.productName}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{item.quantity}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{taka(item.unitPrice)}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">
                  {Number(item.discountAmount) > 0 ? `−${taka(item.discountAmount)}` : '—'}
                </td>
                <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                  {taka(item.lineTotal)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="flex flex-wrap items-start justify-between gap-6 pt-5">
          <div className="min-w-[240px] flex-1">
            <WordsBox sale={sale} />
            <InvoiceQr sale={sale} sizeMm={26} />
          </div>
          <div className="w-80 max-w-full">
            <Row label={t('receipt.subtotal')} value={taka(sale.subtotal)} />
            {Number(sale.discountAmount) > 0 ? (
              <Row label={t('receipt.discount')} value={`−${taka(sale.discountAmount)}`} />
            ) : null}
            {sale.couponCode && Number(sale.couponDiscountAmount ?? 0) > 0 ? (
              <Row
                label={`${t('receipt.coupon')} (${sale.couponCode})`}
                value={`−${taka(sale.couponDiscountAmount ?? 0)}`}
              />
            ) : null}
            {Number(sale.taxAmount) > 0 ? (
              <Row label={`VAT (${sale.taxRatePercent}%)`} value={taka(sale.taxAmount)} />
            ) : null}
            {Number(sale.deliveryChargeAmount ?? 0) > 0 ? (
              <Row
                label={t('receipt.deliveryCharge')}
                value={taka(sale.deliveryChargeAmount ?? 0)}
              />
            ) : null}
            <GrandTotal label={t('receipt.total')} value={taka(sale.totalAmount)} large />
            {sale.payments.map((p) => (
              <Row
                key={p.id}
                label={`${p.direction === 'IN' ? t('receipt.paid') : t('receipt.refund')} · ${p.method}${p.reference ? ` (${p.reference})` : ''}`}
                value={`${p.direction === 'OUT' ? '−' : ''}${taka(p.amount)}`}
              />
            ))}
            {(sale.exchanges ?? []).map((e) => (
              <Row
                key={e.id}
                label={`${t('receipt.exchange')}: ${e.name}${e.brand ? ` · ${e.brand}` : ''}${e.model ? ` ${e.model}` : ''}${e.imeiSerial ? ` · IMEI ${e.imeiSerial}` : ''}${e.condition ? ` · ${e.condition}` : ''}`}
                value={`−${taka(e.exchangeValue)}`}
              />
            ))}
            {(sale.giftCardEntries ?? [])
              .filter((e) => e.type === 'REDEEM')
              .map((e) => (
                <Row
                  key={e.id}
                  label={`${t('receipt.paid')} · ${t('receipt.giftCard')} ${e.codeMasked ?? ''}`.trim()}
                  value={taka(Math.abs(Number(e.amount)))}
                />
              ))}
            {(sale.walletEntries ?? [])
              .filter((e) => e.type === 'SPEND')
              .map((e) => (
                <Row
                  key={e.id}
                  label={`${t('receipt.paid')} · ${t('receipt.wallet')}`}
                  value={taka(Math.abs(Number(e.amount)))}
                />
              ))}
            {sale.emiPlan ? (
              <Row
                label={`${t('receipt.paid')} · ${t('receipt.bankEmi')} (${sale.emiPlan.bankName} ${sale.emiPlan.tenureMonths}mo · ${sale.emiPlan.number})`}
                value={taka(sale.emiPlan.principalAmount)}
              />
            ) : Number(sale.emiAmount ?? 0) > 0 ? (
              <Row
                label={`${t('receipt.paid')} · ${t('receipt.bankEmi')}`}
                value={taka(sale.emiAmount ?? 0)}
              />
            ) : null}
            <Row label={t('receipt.paid')} value={taka(sale.paidAmount)} bold />
            {Number(sale.changeAmount) > 0 ? (
              <Row label={t('receipt.change')} value={taka(sale.changeAmount)} />
            ) : null}
            {Number(sale.dueAmount) > 0 ? (
              <Row label={t('receipt.due')} value={taka(sale.dueAmount)} bold danger />
            ) : null}
            {(sale.loyaltyPointsEarned ?? 0) > 0 ? (
              <Row
                label={t('receipt.loyaltyEarned')}
                value={`${formatPoints(sale.loyaltyPointsEarned ?? 0)} pts`}
              />
            ) : null}
          </div>
        </div>

        {sale.emiPlan ? (
          <div className="pt-6">
            <p className="font-bold">
              Bank EMI schedule — {sale.emiPlan.bankName} ({sale.emiPlan.number})
            </p>
            <p className="text-neutral-600">
              {sale.emiPlan.tenureMonths} months · {sale.emiPlan.annualRatePercent}% p.a.
              reducing balance · Monthly EMI {taka(sale.emiPlan.monthlyEmiAmount)} · Total
              interest {taka(sale.emiPlan.totalInterestAmount)}
              {Number(sale.emiPlan.processingFeeAmount) > 0
                ? ` · Processing fee ${taka(sale.emiPlan.processingFeeAmount)} (in first installment)`
                : ''}{' '}
              · Total payable to bank {taka(sale.emiPlan.totalPayableAmount)}. Installments are
              paid to the bank, not the shop.
            </p>
            <table className="mt-2 w-full border-collapse">
              <thead>
                <tr
                  className="text-left text-[11px] uppercase tracking-[0.12em] text-white"
                  style={{ ...printExact, background: NAVY }}
                >
                  <th className="px-3 py-2">#</th>
                  <th className="px-3 py-2">Due date</th>
                  <th className="px-3 py-2 text-right">Installment</th>
                  <th className="px-3 py-2 text-right">Principal</th>
                  <th className="px-3 py-2 text-right">Interest</th>
                  <th className="px-3 py-2 text-right">Balance</th>
                </tr>
              </thead>
              <tbody>
                {sale.emiPlan.schedule.map((row, idx) => (
                  <tr
                    key={row.sequence}
                    className="border-b border-neutral-100"
                    style={idx % 2 ? { ...printExact, background: '#f8fafc' } : undefined}
                  >
                    <td className="px-3 py-1.5">{row.sequence}</td>
                    <td className="px-3 py-1.5">{row.dueDate}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{taka(row.amount)}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{taka(row.principal)}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{taka(row.interest)}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">
                      {taka(row.balanceAfter)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>

      {/* Footer band */}
      <div
        className="relative mt-6 px-8 py-4 text-center text-[13px] leading-relaxed"
        style={{ ...printExact, background: NAVY, color: '#dbe7f5' }}
      >
        <p className="font-bold" style={{ color: GOLD_LIGHT }}>
          {b.settings.receiptFooter || t('receipt.thankYouBusiness')}
        </p>
        <p className="text-[11px]">{t('receipt.poweredBy')}</p>
      </div>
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
