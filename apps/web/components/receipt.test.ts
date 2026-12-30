import { describe, expect, it } from 'vitest';
import { invoiceQrPayload, totalInWords } from './receipt';
import type { SaleDetail } from '@/lib/api';

function sale(dueAmount: string): SaleDetail {
  return {
    invoiceNo: 'INV-000123',
    soldAt: '2026-12-26T10:30:00.000Z',
    totalAmount: '1500.00',
    paidAmount: '1000.00',
    dueAmount,
    business: { name: 'Test Shop' },
  } as unknown as SaleDetail;
}

describe('invoiceQrPayload', () => {
  it('includes shop, invoice, date, total, paid and due as plain text', () => {
    const payload = invoiceQrPayload(sale('500.00'));
    expect(payload).toContain('Test Shop');
    expect(payload).toContain('Invoice: INV-000123');
    expect(payload).toContain('Total: ৳1,500.00');
    expect(payload).toContain('Paid: ৳1,000.00');
    expect(payload).toContain('Due: ৳500.00');
    expect(payload).not.toMatch(/https?:\/\//);
  });

  it('omits due line when fully paid', () => {
    expect(invoiceQrPayload(sale('0.00'))).not.toContain('Due:');
  });
});

describe('totalInWords', () => {
  it('spells the receipt total in Taka', () => {
    expect(totalInWords(sale('0.00'))).toBe('One Thousand Five Hundred Taka only');
  });
});
