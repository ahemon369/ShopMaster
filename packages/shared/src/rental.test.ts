import { describe, expect, it } from 'vitest';
import { leaseCoversMonth, parseRentPeriod, rentDueDate, rentInvoiceTotals } from './rental';

describe('rentInvoiceTotals', () => {
  it('rent + utilities, partial payment leaves exact due', () => {
    const totals = rentInvoiceTotals({
      rentPoisha: 1_500_000, // ৳15,000
      chargePoishaList: [50_000, 120_050], // gas ৳500 + electricity ৳1,200.50
      paidPoisha: 1_000_000,
    });
    expect(totals.totalPoisha).toBe(1_670_050);
    expect(totals.duePoisha).toBe(670_050);
    expect(totals.status).toBe('PARTIAL');
  });

  it('unpaid and fully paid statuses, overpay clamped', () => {
    expect(
      rentInvoiceTotals({ rentPoisha: 100_000, chargePoishaList: [], paidPoisha: 0 }).status,
    ).toBe('UNPAID');
    const paid = rentInvoiceTotals({
      rentPoisha: 100_000,
      chargePoishaList: [],
      paidPoisha: 150_000,
    });
    expect(paid.status).toBe('PAID');
    expect(paid.paidPoisha).toBe(100_000);
    expect(paid.duePoisha).toBe(0);
  });
});

describe('rent periods', () => {
  it('clamps due day to month end (Feb)', () => {
    expect(rentDueDate(2027, 2, 31)).toBe('2027-02-28');
    expect(rentDueDate(2026, 12, 5)).toBe('2026-12-05');
  });

  it('parses periods and rejects invalid', () => {
    expect(parseRentPeriod('2026-12')).toEqual({ year: 2026, month: 12 });
    expect(parseRentPeriod('2026-13')).toBeNull();
    expect(parseRentPeriod('Dec 2026')).toBeNull();
  });

  it('lease coverage overlaps month boundaries', () => {
    expect(leaseCoversMonth('2026-12-15', null, 2026, 12)).toBe(true);
    expect(leaseCoversMonth('2027-01-01', null, 2026, 12)).toBe(false);
    expect(leaseCoversMonth('2026-01-01', '2026-11-30', 2026, 12)).toBe(false);
    expect(leaseCoversMonth('2026-01-01', '2026-12-01', 2026, 12)).toBe(true);
  });
});
