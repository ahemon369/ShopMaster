import { describe, expect, it } from 'vitest';
import {
  formatContractDate,
  formatContractPeriod,
  leaseCoversMonth,
  parseRentPeriod,
  rentDueDate,
  rentInvoiceTotals,
} from './rental';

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

describe('contract dates (Qatar paper style)', () => {
  it('formats ordinal uppercase dates and periods', () => {
    expect(formatContractDate('2026-12-01')).toBe('01st DECEMBER 2026');
    expect(formatContractDate('2027-11-30')).toBe('30th NOVEMBER 2027');
    expect(formatContractDate('2027-01-02')).toBe('02nd JANUARY 2027');
    expect(formatContractDate('2027-01-03')).toBe('03rd JANUARY 2027');
    expect(formatContractDate('2027-01-11')).toBe('11th JANUARY 2027');
    expect(formatContractDate('2027-01-21')).toBe('21st JANUARY 2027');
    expect(formatContractDate(null)).toBe('');
    expect(formatContractDate('01/12/2026')).toBe('');
    expect(formatContractPeriod('2026-12-01', '2027-11-30')).toBe(
      '01st DECEMBER 2026 to 30th NOVEMBER 2027',
    );
    expect(formatContractPeriod('2026-12-01', null)).toBe('from 01st DECEMBER 2026');
  });
});
