import { describe, expect, it } from 'vitest';
import {
  addMonthsClamped,
  buildInstallmentSchedule,
  installmentRowStatus,
} from './installment';

describe('installment schedule', () => {
  it('splits equally with exact poisha remainder on the last row', () => {
    const rows = buildInstallmentSchedule({
      financedPoisha: 100_001, // ৳1,000.01 over 3 months
      months: 3,
      startDate: '2027-01-15',
    });
    expect(rows.map((r) => r.amountPoisha)).toEqual([33_333, 33_333, 33_335]);
    expect(rows.reduce((acc, r) => acc + r.amountPoisha, 0)).toBe(100_001);
    expect(rows.map((r) => r.dueDate)).toEqual(['2027-01-15', '2027-02-15', '2027-03-15']);
  });

  it('clamps month-end dates from the start date', () => {
    expect(addMonthsClamped('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonthsClamped('2027-01-31', 2)).toBe('2027-03-31');
    expect(addMonthsClamped('2028-01-31', 1)).toBe('2028-02-29');
  });

  it('rejects invalid inputs', () => {
    expect(() =>
      buildInstallmentSchedule({ financedPoisha: 0, months: 3, startDate: '2027-01-01' }),
    ).toThrow();
    expect(() =>
      buildInstallmentSchedule({ financedPoisha: 1000, months: 0, startDate: '2027-01-01' }),
    ).toThrow();
    expect(() =>
      buildInstallmentSchedule({ financedPoisha: 2, months: 3, startDate: '2027-01-01' }),
    ).toThrow();
  });

  it('computes row status incl. overdue', () => {
    const base = { amountPoisha: 1000, dueDate: '2027-01-10', today: '2027-01-10' };
    expect(installmentRowStatus({ ...base, paidPoisha: 0 })).toBe('PENDING');
    expect(installmentRowStatus({ ...base, paidPoisha: 400 })).toBe('PARTIAL');
    expect(installmentRowStatus({ ...base, paidPoisha: 1000 })).toBe('PAID');
    expect(installmentRowStatus({ ...base, paidPoisha: 400, today: '2027-01-11' })).toBe(
      'OVERDUE',
    );
    expect(installmentRowStatus({ ...base, paidPoisha: 1000, today: '2027-02-01' })).toBe(
      'PAID',
    );
  });
});
