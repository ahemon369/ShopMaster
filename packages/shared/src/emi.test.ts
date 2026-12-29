import { describe, expect, it } from 'vitest';
import { computeEmiPlan, sanitizeEmiBanks } from './emi';

describe('bank EMI math', () => {
  it('reducing-balance EMI: ৳1,00,000, 12 months, 15% annual', () => {
    const plan = computeEmiPlan({
      principalPoisha: 10_000_000,
      tenureMonths: 12,
      annualRatePercent: 15,
      startDate: '2026-12-29',
    });
    // Formula: r=0.0125, EMI = 10000000*0.0125*1.0125^12/(1.0125^12-1)
    // = 902,583.14... poisha -> 902,583
    expect(plan.monthlyEmiPoisha).toBe(902_583);
    expect(plan.schedule).toHaveLength(12);
    // Principal rows sum to the financed amount exactly.
    expect(plan.schedule.reduce((s, r) => s + r.principalPoisha, 0)).toBe(10_000_000);
    expect(plan.schedule[11]!.balanceAfterPoisha).toBe(0);
    // Interest declines as balance falls (reducing balance).
    expect(plan.schedule[0]!.interestPoisha).toBe(125_000);
    expect(plan.schedule[11]!.interestPoisha).toBeLessThan(plan.schedule[0]!.interestPoisha);
    // Schedule amounts sum to total payable.
    expect(plan.schedule.reduce((s, r) => s + r.amountPoisha, 0)).toBe(plan.totalPayablePoisha);
    expect(plan.totalPayablePoisha).toBe(10_000_000 + plan.totalInterestPoisha);
    expect(plan.schedule[0]!.dueDate).toBe('2027-01-29');
    expect(plan.schedule[11]!.dueDate).toBe('2027-12-29');
  });

  it('0% EMI splits principal with remainder on the last row', () => {
    const plan = computeEmiPlan({
      principalPoisha: 1_000_001,
      tenureMonths: 3,
      annualRatePercent: 0,
      startDate: '2027-01-31',
    });
    expect(plan.monthlyEmiPoisha).toBe(333_333);
    expect(plan.schedule.map((r) => r.amountPoisha)).toEqual([333_333, 333_333, 333_335]);
    expect(plan.totalInterestPoisha).toBe(0);
    expect(plan.totalPayablePoisha).toBe(1_000_001);
    // Month-end clamping from the sale date.
    expect(plan.schedule.map((r) => r.dueDate)).toEqual(['2027-02-28', '2027-03-31', '2027-04-30']);
  });

  it('processing fee rides on the first installment; MDR cuts settlement', () => {
    const plan = computeEmiPlan({
      principalPoisha: 5_000_000, // ৳50,000
      tenureMonths: 6,
      annualRatePercent: 12,
      processingFeePercent: 1, // ৳500
      merchantDiscountPercent: 2, // ৳1,000
      startDate: '2026-12-29',
    });
    expect(plan.processingFeePoisha).toBe(50_000);
    expect(plan.schedule[0]!.feePoisha).toBe(50_000);
    expect(plan.schedule[1]!.feePoisha).toBe(0);
    expect(plan.schedule[0]!.amountPoisha).toBe(
      plan.schedule[0]!.principalPoisha + plan.schedule[0]!.interestPoisha + 50_000,
    );
    expect(plan.totalPayablePoisha).toBe(5_000_000 + plan.totalInterestPoisha + 50_000);
    expect(plan.merchantDiscountPoisha).toBe(100_000);
    expect(plan.settlementExpectedPoisha).toBe(4_900_000);
  });

  it('rejects invalid tenure / principal', () => {
    const base = { principalPoisha: 100_000, annualRatePercent: 10, startDate: '2027-01-01' };
    expect(() => computeEmiPlan({ ...base, tenureMonths: 5 })).toThrow();
    expect(() => computeEmiPlan({ ...base, tenureMonths: 12, principalPoisha: 0 })).toThrow();
    expect(() => computeEmiPlan({ ...base, tenureMonths: 36, principalPoisha: 10 })).toThrow();
  });

  it('sanitizes bank config (tenures, dedupe, clamps)', () => {
    const banks = sanitizeEmiBanks([
      {
        name: ' Test Bank ',
        tenures: [12, 3, 3, 5, 36],
        annualRatePercent: 15.555,
        processingFeePercent: -1,
        merchantDiscountPercent: 2,
      },
      { name: 'test bank', tenures: [6], annualRatePercent: 10 },
      { name: '', tenures: [6] },
      { name: 'No Tenure Bank', tenures: [5] },
      'junk',
    ]);
    expect(banks).toEqual([
      {
        name: 'Test Bank',
        tenures: [3, 12, 36],
        annualRatePercent: 15.56,
        processingFeePercent: 0,
        merchantDiscountPercent: 2,
      },
    ]);
    expect(sanitizeEmiBanks(undefined)).toEqual([]);
    expect(sanitizeEmiBanks('x')).toEqual([]);
  });
});
