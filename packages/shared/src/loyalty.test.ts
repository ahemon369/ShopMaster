import { describe, expect, it } from 'vitest';
import { loyaltyEarn, loyaltyRedeem } from './loyalty';

const settings = { loyaltyEnabled: true, loyaltyEarnPer100Taka: 1, loyaltyPointValuePoisha: 100 };

describe('loyaltyRedeem', () => {
  it('caps by balance and amount', () => {
    expect(loyaltyRedeem(50, 30, 100000, settings)).toEqual({ points: 30, discountPoisha: 3000 });
    expect(loyaltyRedeem(50, 100, 2500, settings)).toEqual({ points: 25, discountPoisha: 2500 });
    expect(loyaltyRedeem(10, 100, 100000, settings)).toEqual({ points: 10, discountPoisha: 1000 });
  });
  it('disabled or zero request redeems nothing', () => {
    expect(loyaltyRedeem(10, 100, 100000, { ...settings, loyaltyEnabled: false }).points).toBe(0);
    expect(loyaltyRedeem(0, 100, 100000, settings).points).toBe(0);
  });
});

describe('loyaltyEarn', () => {
  it('earns per full 100 taka paid', () => {
    expect(loyaltyEarn(9999, settings)).toBe(0);
    expect(loyaltyEarn(10000, settings)).toBe(1);
    expect(loyaltyEarn(55000, settings)).toBe(5);
    expect(loyaltyEarn(55000, { ...settings, loyaltyEarnPer100Taka: 2 })).toBe(10);
    expect(loyaltyEarn(55000, { ...settings, loyaltyEnabled: false })).toBe(0);
  });
});

import { formatPoints, loyaltyCategoryKey, loyaltyEarnCategory } from './loyalty';

describe('loyaltyEarnCategory', () => {
  const s = { loyaltyEnabled: true, loyaltyPointValuePoisha: 100 };
  it('proportional examples: 500 grocery = 5, 10000 mobile = 25', () => {
    expect(loyaltyEarnCategory([{ categoryName: 'Grocery', amountPoisha: 50000 }], 1, s)).toBe(5);
    expect(loyaltyEarnCategory([{ categoryName: 'Mobile Phones', amountPoisha: 1000000 }], 1, s)).toBe(25);
    expect(loyaltyEarnCategory([{ categoryName: 'Smartphones', amountPoisha: 1000000 }], 1, s)).toBe(25);
  });
  it('multi-category sums separately', () => {
    // 1000 grocery=10, 1000 fashion=20, 2000 electronics=10 => 40
    expect(
      loyaltyEarnCategory(
        [
          { categoryName: 'Grocery', amountPoisha: 100000 },
          { categoryName: 'Clothing', amountPoisha: 100000 },
          { categoryName: 'Electronics', amountPoisha: 200000 },
        ],
        1,
        s,
      ),
    ).toBe(40);
  });
  it('partial paid scaling and unpaid earns 0', () => {
    expect(loyaltyEarnCategory([{ categoryName: 'Grocery', amountPoisha: 100000 }], 0.5, s)).toBe(5);
    expect(loyaltyEarnCategory([{ categoryName: 'Grocery', amountPoisha: 100000 }], 0, s)).toBe(0);
  });
  it('unmapped category uses general rate; synonyms map', () => {
    expect(loyaltyCategoryKey('Hardware')).toBe('general');
    expect(loyaltyCategoryKey('Fashion & Clothing')).toBe('fashionClothing');
    expect(loyaltyEarnCategory([{ categoryName: 'Hardware', amountPoisha: 100000 }], 1, s)).toBe(10);
  });
  it('fractional points and editable rates', () => {
    expect(loyaltyEarnCategory([{ categoryName: 'Mobile Phones', amountPoisha: 100000 }], 1, s)).toBe(2.5);
    expect(
      loyaltyEarnCategory([{ categoryName: 'Grocery', amountPoisha: 100000 }], 1, {
        ...s,
        loyaltyCategoryRates: { grocery: 30 },
      }),
    ).toBe(30);
    expect(formatPoints(2.5)).toBe('2.5');
    expect(formatPoints(25)).toBe('25');
  });
  it('redeem fractional points', () => {
    expect(loyaltyRedeem(2.5, 10, 100000, s)).toEqual({ points: 2.5, discountPoisha: 250 });
  });
});
