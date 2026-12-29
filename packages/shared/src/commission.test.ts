import { describe, expect, it } from 'vitest';
import {
  commissionClawbackPoisha,
  computeSaleCommission,
  sanitizeCategoryRates,
} from './commission';

describe('computeSaleCommission', () => {
  it('default rate on net base (discounts already removed, VAT excluded by caller)', () => {
    // Base ৳9,500 (10,000 − 500 discount), 2% => ৳190.
    const r = computeSaleCommission({
      basePoisha: 950_000,
      lines: [{ lineTotalPoisha: 1_000_000, categoryId: 'c1' }],
      defaultRatePercent: 2,
    });
    expect(r.commissionPoisha).toBe(19_000);
    expect(r.effectiveRatePercent).toBe(2);
  });

  it('category override applies per line, base allocated by line weight', () => {
    // Lines ৳6,000 (Phones @5%) + ৳4,000 (default 2%), base ৳9,000 after
    // invoice discount: allocations 5,400 / 3,600 => 270 + 72 = ৳342.
    const r = computeSaleCommission({
      basePoisha: 900_000,
      lines: [
        { lineTotalPoisha: 600_000, categoryId: 'phones' },
        { lineTotalPoisha: 400_000, categoryId: 'other' },
      ],
      defaultRatePercent: 2,
      categoryRatePercents: { phones: 5 },
    });
    expect(r.commissionPoisha).toBe(34_200);
    expect(r.effectiveRatePercent).toBe(3.8);
  });

  it('override of 0% means no commission on that category', () => {
    const r = computeSaleCommission({
      basePoisha: 100_000,
      lines: [{ lineTotalPoisha: 100_000, categoryId: 'promo' }],
      defaultRatePercent: 10,
      categoryRatePercents: { promo: 0 },
    });
    expect(r.commissionPoisha).toBe(0);
  });

  it('allocation remainder keeps poisha exact on awkward splits', () => {
    // Base 100 poisha over 3 equal lines at 100%: exactly 100 back.
    const r = computeSaleCommission({
      basePoisha: 100,
      lines: [
        { lineTotalPoisha: 100 },
        { lineTotalPoisha: 100 },
        { lineTotalPoisha: 100 },
      ],
      defaultRatePercent: 100,
    });
    expect(r.commissionPoisha).toBe(100);
  });

  it('zero base / zero rate / fractional rate', () => {
    expect(
      computeSaleCommission({ basePoisha: 0, lines: [], defaultRatePercent: 5 })
        .commissionPoisha,
    ).toBe(0);
    expect(
      computeSaleCommission({
        basePoisha: 100_000,
        lines: [{ lineTotalPoisha: 100_000 }],
        defaultRatePercent: 0,
      }).commissionPoisha,
    ).toBe(0);
    // 2.5% of ৳1,000 = ৳25.
    expect(
      computeSaleCommission({
        basePoisha: 100_000,
        lines: [{ lineTotalPoisha: 100_000 }],
        defaultRatePercent: 2.5,
      }).commissionPoisha,
    ).toBe(2_500);
  });

  it('no line weights falls back to default rate on whole base', () => {
    expect(
      computeSaleCommission({ basePoisha: 50_000, lines: [], defaultRatePercent: 4 })
        .commissionPoisha,
    ).toBe(2_000);
  });
});

describe('commissionClawbackPoisha', () => {
  it('proportional partial return, cumulative rounding', () => {
    // Commission ৳190 on total ৳10,450 (incl VAT). Return ৳5,225 (half).
    expect(commissionClawbackPoisha(19_000, 0, 522_500, 1_045_000)).toBe(9_500);
    // Second half claws the rest exactly.
    expect(commissionClawbackPoisha(19_000, 522_500, 1_045_000, 1_045_000)).toBe(9_500);
  });

  it('full return reverses exactly; over-return clamps', () => {
    expect(commissionClawbackPoisha(333, 0, 999, 999)).toBe(333);
    expect(commissionClawbackPoisha(333, 0, 5_000, 999)).toBe(333);
    expect(commissionClawbackPoisha(0, 0, 100, 100)).toBe(0);
    expect(commissionClawbackPoisha(100, 0, 100, 0)).toBe(0);
  });
});

describe('sanitizeCategoryRates', () => {
  it('keeps valid rates, clamps and drops junk', () => {
    expect(
      sanitizeCategoryRates({ a: 5, b: 150, c: -1, d: 'x', e: 2.555 }),
    ).toEqual({ a: 5, b: 100, c: 0, e: 2.56 });
    expect(sanitizeCategoryRates(null)).toEqual({});
    expect(sanitizeCategoryRates([1, 2])).toEqual({});
  });
});
