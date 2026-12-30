import { describe, expect, it } from 'vitest';
import { buildRentReceiptHtml, type RentReceiptLabels } from './rent-receipt';
import type { RentInvoice } from './api';

const labels: RentReceiptLabels = {
  rentReceipt: 'Rent Receipt',
  invoice: 'Invoice',
  period: 'Month',
  dueDate: 'Due date',
  receivedFrom: 'Received from',
  phone: 'Phone',
  propertyUnit: 'Property / Unit',
  description: 'Description',
  amount: 'Amount',
  rent: 'Rent',
  total: 'Total',
  paid: 'Paid',
  due: 'Due',
  status: 'Paid',
  payments: 'Payments',
  amountInWords: 'Amount in words',
  receivedBy: 'Received by',
  tenantSignature: 'Tenant signature',
  thankYou: 'Thank you!',
  poweredBy: 'Powered by ShopMaster',
};

function invoice(): RentInvoice {
  return {
    id: 'inv1',
    leaseId: 'lease1',
    number: 'RENT-000001',
    period: '2026-12',
    dueDate: '2026-12-01',
    rentAmount: '3500.00',
    utilityAmount: '100.00',
    totalAmount: '3600.00',
    paidAmount: '3600.00',
    dueAmount: '0.00',
    status: 'PAID',
    currency: 'QAR',
    company: {
      name: 'FUTURE VISION <W.L.L>',
      logoUrl: 'https://example.com/logo.png',
      crNo: '123456',
      phone: '+974 5555 0000',
      email: 'office@example.com',
    },
    charges: [
      { id: 'c1', type: 'KAHRAMAA', label: null, amount: '100.00' },
      { id: 'c2', type: 'LATE_FEE', label: null, amount: '50.00', waivedAt: '2026-12-05' },
    ],
    payments: [
      {
        id: 'p1',
        direction: 'IN',
        method: 'CASH',
        amount: '3600.00',
        reference: null,
        paidAt: '2026-12-30T00:00:00.000Z',
      },
    ],
    lease: {
      id: 'lease1',
      monthlyRent: '3500.00',
      dueDay: 1,
      unit: {
        id: 'u1',
        name: 'Villa 75',
        floor: null,
        propertyType: null,
        property: { id: 'pr1', name: 'Lukta', zone: '52', street: '850' },
      },
      rentalTenant: { id: 't1', name: 'Tenant & Co', phone: '+974 5555 1111' },
    },
  } as RentInvoice;
}

describe('buildRentReceiptHtml', () => {
  it('A4: premium header, words, stamp, signatures, escaped data, waived charge hidden', () => {
    const html = buildRentReceiptHtml({
      invoice: invoice(),
      format: 'A4',
      labels,
      chargeLabel: (type) => type,
    });
    expect(html).toContain('@page { size: A4');
    expect(html).toContain('FUTURE VISION &lt;W.L.L&gt;');
    expect(html).toContain('Tenant &amp; Co');
    expect(html).toContain('Villa 75');
    expect(html).toContain('QAR 3,600.00');
    expect(html).toContain('Three Thousand Six Hundred Qatari Riyal only');
    expect(html).toContain('KAHRAMAA');
    expect(html).not.toContain('LATE_FEE');
    expect(html).toContain('Received by');
    expect(html).toContain('CR NO: 123456');
    expect(html).toContain('logo.png');
  });

  it('80mm: thermal page size, compact, no signature block', () => {
    const html = buildRentReceiptHtml({
      invoice: invoice(),
      format: '80mm',
      labels,
      chargeLabel: (type) => type,
    });
    expect(html).toContain('@page { size: 80mm auto');
    expect(html).toContain('width: 80mm');
    expect(html).not.toContain('Received by');
    expect(html).toContain('Three Thousand Six Hundred Qatari Riyal only');
  });
});
