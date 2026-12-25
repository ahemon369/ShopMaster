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
