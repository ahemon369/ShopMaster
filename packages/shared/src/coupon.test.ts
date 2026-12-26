import { describe, expect, it } from 'vitest';
import { evaluateCoupon, normalizeCouponCode, type CouponTerms } from './coupon';

const base: CouponTerms = {
  type: 'PERCENT',
  valuePercent: 10,
  valuePoisha: 0,
  minSubtotalPoisha: null,
  maxDiscountPoisha: null,
  startsAt: null,
  endsAt: null,
  usageLimit: null,
  usedCount: 0,
  active: true,
};
const now = new Date('2026-12-26T06:00:00.000Z');

describe('normalizeCouponCode', () => {
  it('trims, uppercases and removes inner spaces', () => {
    expect(normalizeCouponCode(' eid 10 ')).toBe('EID10');
    expect(normalizeCouponCode('First30')).toBe('FIRST30');
  });
});

describe('evaluateCoupon', () => {
  it('percent discount on subtotal, rounded to poisha', () => {
    expect(evaluateCoupon(base, 100_000, now)).toEqual({ ok: true, discountPoisha: 10_000 });
    expect(evaluateCoupon({ ...base, valuePercent: 12.5 }, 99_999, now)).toEqual({
      ok: true,
      discountPoisha: 12_500,
    });
  });

  it('percent capped by maxDiscount', () => {
    expect(
      evaluateCoupon({ ...base, valuePercent: 50, maxDiscountPoisha: 20_000 }, 100_000, now),
    ).toEqual({ ok: true, discountPoisha: 20_000 });
  });

  it('fixed discount, capped by subtotal', () => {
    const fixed = { ...base, type: 'FIXED' as const, valuePoisha: 15_000 };
    expect(evaluateCoupon(fixed, 100_000, now)).toEqual({ ok: true, discountPoisha: 15_000 });
    expect(evaluateCoupon(fixed, 10_000, now)).toEqual({ ok: true, discountPoisha: 10_000 });
  });

  it('100% percent never exceeds subtotal', () => {
    expect(evaluateCoupon({ ...base, valuePercent: 100 }, 55_500, now)).toEqual({
      ok: true,
      discountPoisha: 55_500,
    });
  });

  it('rejects below minimum subtotal, accepts exactly at minimum', () => {
    const terms = { ...base, minSubtotalPoisha: 50_000 };
    expect(evaluateCoupon(terms, 49_999, now)).toEqual({
      ok: false,
      reason: 'MIN_SUBTOTAL',
      discountPoisha: 0,
    });
    expect(evaluateCoupon(terms, 50_000, now).ok).toBe(true);
  });

  it('rejects inactive, not-started and expired', () => {
    expect(evaluateCoupon({ ...base, active: false }, 100_000, now)).toMatchObject({
      ok: false,
      reason: 'INACTIVE',
    });
    expect(
      evaluateCoupon({ ...base, startsAt: '2026-12-27T00:00:00.000Z' }, 100_000, now),
    ).toMatchObject({ ok: false, reason: 'NOT_STARTED' });
    expect(
      evaluateCoupon({ ...base, endsAt: '2026-12-25T00:00:00.000Z' }, 100_000, now),
    ).toMatchObject({ ok: false, reason: 'EXPIRED' });
    // Boundary: exactly at endsAt is still valid.
    expect(evaluateCoupon({ ...base, endsAt: now }, 100_000, now).ok).toBe(true);
  });

  it('rejects when usage limit reached', () => {
    expect(evaluateCoupon({ ...base, usageLimit: 5, usedCount: 5 }, 100_000, now)).toMatchObject({
      ok: false,
      reason: 'USAGE_LIMIT',
    });
    expect(evaluateCoupon({ ...base, usageLimit: 5, usedCount: 4 }, 100_000, now).ok).toBe(true);
  });
});
