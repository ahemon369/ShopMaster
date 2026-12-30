import { formatMoneyAmount, moneyInWords, normalizeCurrency } from '@shopmaster/shared';
import type { RentInvoice, RentalCompany } from './api';

export type RentReceiptFormat = 'A4' | '80mm';

export interface RentReceiptLabels {
  rentReceipt: string;
  invoice: string;
  period: string;
  dueDate: string;
  receivedFrom: string;
  phone: string;
  propertyUnit: string;
  description: string;
  amount: string;
  rent: string;
  total: string;
  paid: string;
  due: string;
  status: string;
  payments: string;
  amountInWords: string;
  receivedBy: string;
  tenantSignature: string;
  thankYou: string;
  poweredBy: string;
}

function esc(value: string | null | undefined): string {
  return (value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/**
 * Premium rent-receipt print document (A4 or 80mm thermal), matching the
 * POS receipt design language: navy/gold header band with company logo,
 * clean charge table, inverted total bar, amount in words, status stamp,
 * signature lines (A4) and a navy footer with CR/phone/email.
 * Same invoice data as before — presentation only.
 */
export function buildRentReceiptHtml(input: {
  invoice: RentInvoice;
  company?: RentalCompany;
  currency?: string;
  format: RentReceiptFormat;
  labels: RentReceiptLabels;
  chargeLabel: (type: string, label: string | null) => string;
}): string {
  const { invoice, labels: L, format } = input;
  const company = input.company ?? invoice.company;
  const cur = normalizeCurrency(input.currency ?? invoice.currency);
  const money = (v: string | number) => formatMoneyAmount(v, cur);
  const tenant = invoice.lease?.rentalTenant;
  const unit = invoice.lease?.unit;
  const property = unit?.property;
  const unitLine = [property?.name, unit?.name].filter(Boolean).join(' · ');
  const addressLine = [
    property?.area,
    property?.buildingNo ? `Building ${property.buildingNo}` : '',
    property?.zone ? `Zone ${property.zone}` : '',
    property?.street ? `Street ${property.street}` : '',
    property?.eleNo ? `ELE NO: ${property.eleNo}` : '',
    property?.address ?? '',
  ]
    .filter(Boolean)
    .join(', ');
  const charges = (invoice.charges ?? []).filter((c) => !c.waivedAt);
  const payments = (invoice.payments ?? []).filter((p) => p.direction === 'IN');
  const wordsAmount = Number(invoice.paidAmount) > 0 ? invoice.paidAmount : invoice.totalAmount;
  const words = moneyInWords(Math.round(Number(wordsAmount) * 100), cur);
  const statusColor =
    invoice.status === 'PAID'
      ? '#067647'
      : invoice.status === 'VOID'
        ? '#667085'
        : invoice.status === 'PARTIAL'
          ? '#b54708'
          : '#b42318';
  const footer = [
    company?.crNo ? `CR NO: ${company.crNo}` : '',
    company?.phone ?? '',
    company?.email ?? '',
  ]
    .filter(Boolean)
    .join(' &nbsp;·&nbsp; ');
  const thermal = format === '80mm';

  const chargeRows = charges
    .map(
      (c) =>
        `<tr><td>${esc(input.chargeLabel(c.type, c.label))}</td><td class="num">${esc(money(c.amount))}</td></tr>`,
    )
    .join('');
  const paymentRows = payments
    .map(
      (p) =>
        `<div class="row"><span>${esc(p.method)}${p.reference ? ` (${esc(p.reference)})` : ''} · ${esc(p.paidAt.slice(0, 10))}</span><span>${esc(money(p.amount))}</span></div>`,
    )
    .join('');

  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(L.rentReceipt)} ${esc(invoice.number)}</title>
<style>
  @page { size: ${thermal ? '80mm auto' : 'A4'}; margin: ${thermal ? '0' : '12mm'}; }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { font-family: Arial, Helvetica, sans-serif; color: #101828; margin: 0; background: #fff; }
  .sheet { position: relative; overflow: hidden; ${thermal ? 'width: 80mm; padding: 4mm 4mm 5mm;' : 'max-width: 186mm; margin: 0 auto; border: 1px solid #d0d5dd; border-radius: 14px;'} }
  .watermark { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; opacity: .06; pointer-events: none; }
  .watermark img { max-width: 55%; max-height: 55%; object-fit: contain; }
  .head { position: relative; background: linear-gradient(135deg, #0b2440, #123a63); color: #fff; ${thermal ? 'margin: -4mm -4mm 0; padding: 5mm 4mm 4mm; text-align: center;' : 'display: flex; justify-content: space-between; align-items: center; gap: 16px; padding: 22px 26px;'} }
  .head::after { content: ''; position: absolute; left: 0; right: 0; bottom: 0; height: 4px; background: linear-gradient(90deg, #c9a227, #e7c65a, #c9a227); }
  .brand { display: flex; align-items: center; gap: 14px; ${thermal ? 'flex-direction: column; gap: 6px;' : ''} }
  .logo { background: #fff; border-radius: 12px; padding: 6px; object-fit: contain; ${thermal ? 'width: 16mm; height: 16mm;' : 'width: 64px; height: 64px;'} }
  .company { font-size: ${thermal ? '15px' : '21px'}; font-weight: 800; letter-spacing: .02em; text-transform: uppercase; line-height: 1.2; }
  .company-sub { font-size: ${thermal ? '10px' : '12px'}; color: #c7d7ea; margin-top: 3px; }
  .doc { ${thermal ? 'margin-top: 8px;' : 'text-align: right;'} }
  .doc-title { display: inline-block; border: 1.5px solid #e7c65a; color: #f3d67b; border-radius: 999px; padding: 4px 14px; font-size: ${thermal ? '12px' : '14px'}; font-weight: 800; letter-spacing: .18em; text-transform: uppercase; }
  .doc-meta { font-size: ${thermal ? '10.5px' : '12.5px'}; color: #dbe7f5; margin-top: 7px; line-height: 1.55; }
  .body { position: relative; ${thermal ? 'padding-top: 10px;' : 'padding: 22px 26px 8px;'} }
  .meta { display: grid; grid-template-columns: ${thermal ? '1fr' : '1fr 1fr'}; gap: ${thermal ? '6px' : '14px'}; margin-bottom: ${thermal ? '10px' : '18px'}; }
  .card { border: 1px solid #e4e7ec; border-radius: 10px; padding: ${thermal ? '7px 9px' : '12px 14px'}; background: #fcfcfd; }
  .card h4 { margin: 0 0 5px; font-size: 10px; letter-spacing: .14em; text-transform: uppercase; color: #b08a1e; }
  .card .big { font-size: ${thermal ? '13px' : '15px'}; font-weight: 700; }
  .card .small { font-size: ${thermal ? '10.5px' : '12.5px'}; color: #475467; margin-top: 2px; line-height: 1.5; }
  table { width: 100%; border-collapse: collapse; font-size: ${thermal ? '11.5px' : '13.5px'}; }
  thead th { background: #0b2440; color: #fff; text-align: left; padding: ${thermal ? '6px 8px' : '9px 12px'}; font-size: 10.5px; letter-spacing: .12em; text-transform: uppercase; }
  thead th.num, td.num { text-align: right; }
  tbody td { padding: ${thermal ? '6px 8px' : '9px 12px'}; border-bottom: 1px solid #eaecf0; }
  tbody tr:nth-child(even) td { background: #f8fafc; }
  .totals { margin: ${thermal ? '10px 0 0' : '16px 0 0 auto'}; ${thermal ? '' : 'width: 320px;'} font-size: ${thermal ? '11.5px' : '13.5px'}; }
  .row { display: flex; justify-content: space-between; gap: 12px; padding: 4px 2px; color: #344054; }
  .grand { display: flex; justify-content: space-between; align-items: center; background: #0b2440; color: #fff; border-radius: 9px; padding: ${thermal ? '8px 10px' : '11px 14px'}; margin: 7px 0; font-weight: 800; font-size: ${thermal ? '14px' : '16px'}; }
  .grand .amt { color: #f3d67b; }
  .due-row { font-weight: 800; color: #b42318; }
  .words { margin-top: 14px; border: 1.5px dashed #c9a227; background: #fffbf0; border-radius: 10px; padding: ${thermal ? '8px 10px' : '11px 14px'}; font-size: ${thermal ? '11px' : '13px'}; }
  .words b { color: #8a6d14; text-transform: uppercase; letter-spacing: .1em; font-size: 10px; display: block; margin-bottom: 3px; }
  .stamp { display: inline-block; border: 2.5px solid ${statusColor}; color: ${statusColor}; border-radius: 8px; padding: 3px 16px; font-weight: 900; letter-spacing: .22em; text-transform: uppercase; transform: rotate(-4deg); font-size: ${thermal ? '13px' : '16px'}; }
  .stamp-wrap { text-align: ${thermal ? 'center' : 'right'}; margin-top: 16px; }
  .sign { display: flex; justify-content: space-between; gap: 40px; margin-top: 52px; font-size: 12px; color: #344054; }
  .sign div { flex: 1; border-top: 1.5px solid #98a2b3; padding-top: 7px; text-align: center; }
  .foot { position: relative; margin-top: ${thermal ? '12px' : '22px'}; background: #0b2440; color: #dbe7f5; text-align: center; padding: ${thermal ? '8px 6px' : '13px 16px'}; font-size: ${thermal ? '10px' : '12px'}; line-height: 1.6; ${thermal ? 'margin-left: -4mm; margin-right: -4mm; margin-bottom: -5mm;' : 'border-radius: 0 0 13px 13px;'} }
  .foot .thanks { color: #f3d67b; font-weight: 700; }
  @media print { body { margin: 0; } .sheet { border: none; } }
</style></head><body>
<div class="sheet">
  ${company?.logoUrl && !thermal ? `<div class="watermark"><img src="${esc(company.logoUrl)}" alt=""></div>` : ''}
  <div class="head">
    <div class="brand">
      ${company?.logoUrl ? `<img class="logo" src="${esc(company.logoUrl)}" alt="">` : ''}
      <div>
        <div class="company">${esc(company?.name ?? '')}</div>
        ${company?.crNo ? `<div class="company-sub">CR NO: ${esc(company.crNo)}</div>` : ''}
      </div>
    </div>
    <div class="doc">
      <span class="doc-title">${esc(L.rentReceipt)}</span>
      <div class="doc-meta">${esc(L.invoice)}: <b>${esc(invoice.number)}</b><br>${esc(L.period)}: ${esc(invoice.period)}${invoice.dueDate ? `<br>${esc(L.dueDate)}: ${esc(invoice.dueDate)}` : ''}</div>
    </div>
  </div>
  <div class="body">
    <div class="meta">
      <div class="card">
        <h4>${esc(L.receivedFrom)}</h4>
        <div class="big">${esc(tenant?.name ?? '')}</div>
        ${tenant?.phone ? `<div class="small">${esc(L.phone)}: ${esc(tenant.phone)}</div>` : ''}
      </div>
      <div class="card">
        <h4>${esc(L.propertyUnit)}</h4>
        <div class="big">${esc(unitLine)}</div>
        ${addressLine ? `<div class="small">${esc(addressLine)}</div>` : ''}
      </div>
    </div>
    <table>
      <thead><tr><th>${esc(L.description)}</th><th class="num">${esc(L.amount)}</th></tr></thead>
      <tbody>
        <tr><td>${esc(L.rent)} — ${esc(invoice.period)}</td><td class="num">${esc(money(invoice.rentAmount))}</td></tr>
        ${chargeRows}
      </tbody>
    </table>
    <div class="totals">
      <div class="grand"><span>${esc(L.total)}</span><span class="amt">${esc(money(invoice.totalAmount))}</span></div>
      <div class="row"><span>${esc(L.paid)}</span><span>${esc(money(invoice.paidAmount))}</span></div>
      ${Number(invoice.dueAmount) > 0 ? `<div class="row due-row"><span>${esc(L.due)}</span><span>${esc(money(invoice.dueAmount))}</span></div>` : ''}
      ${paymentRows ? `<div style="margin-top:8px;border-top:1px dashed #d0d5dd;padding-top:6px"><div style="font-size:10px;letter-spacing:.12em;text-transform:uppercase;color:#98a2b3;margin-bottom:3px">${esc(L.payments)}</div>${paymentRows}</div>` : ''}
    </div>
    <div class="words"><b>${esc(L.amountInWords)}</b>${esc(words)}</div>
    <div class="stamp-wrap"><span class="stamp">${esc(L.status)}</span></div>
    ${thermal ? '' : `<div class="sign"><div>${esc(L.receivedBy)}</div><div>${esc(L.tenantSignature)}</div></div>`}
  </div>
  <div class="foot">
    <div class="thanks">${esc(L.thankYou)}</div>
    ${footer ? `<div>${footer}</div>` : ''}
    <div>${esc(L.poweredBy)}</div>
  </div>
</div>
</body></html>`;
}
