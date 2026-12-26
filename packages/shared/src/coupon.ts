/**
 * Coupon / discount-code math (shared by API + web so the POS preview
 * matches the server). All money is integer poisha; a PERCENT coupon's
 * `value` is a percent (0-100, up to 2dp), a FIXED coupon's `valuePoisha`
 * is a taka amount in poisha.
 *
 * Discount order at checkout (server-enforced): coupon discount is
 * computed on the sale subtotal, then line/invoice (manual) discounts and
 * loyalty redemption are capped by what remains, so the total discount
 * can never exceed the subtotal.
 */
export type CouponType = 'PERCENT' | 'FIXED';

export type CouponRejectReason =
  'NOT_FOUND' | 'INACTIVE' | 'NOT_STARTED' | 'EXPIRED' | 'USAGE_LIMIT' | 'MIN_SUBTOTAL';

export interface CouponTerms {
  type: CouponType;
  /** PERCENT: percent 0-100. FIXED: ignored (see valuePoisha). */
  valuePercent: number;
  /** FIXED: discount amount in poisha. PERCENT: ignored. */
  valuePoisha: number;
  minSubtotalPoisha: number | null;
  maxDiscountPoisha: number | null;
  startsAt: Date | string | null;
  endsAt: Date | string | null;
  usageLimit: number | null;
  usedCount: number;
  active: boolean;
}

export type CouponEvaluation =
  | { ok: true; discountPoisha: number }
  | { ok: false; reason: CouponRejectReason; discountPoisha: 0 };

/** Codes are stored/compared uppercase, trimmed, inner spaces removed. */
export function normalizeCouponCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, '');
}

const toTime = (v: Date | string | null): number | null => {
  if (v == null) return null;
  const t = v instanceof Date ? v.getTime() : new Date(v).getTime();
  return Number.isNaN(t) ? null : t;
};

/**
 * Evaluate a coupon against a subtotal. Pure: no I/O, `now` injectable.
 * The returned discount is capped by maxDiscount (when set) and by the
 * subtotal itself, so it can never make a total negative.
 */
export function evaluateCoupon(
  terms: CouponTerms,
  subtotalPoisha: number,
  now: Date = new Date(),
): CouponEvaluation {
  const subtotal = Math.max(0, Math.floor(subtotalPoisha));
  if (!terms.active) return { ok: false, reason: 'INACTIVE', discountPoisha: 0 };
  const starts = toTime(terms.startsAt);
  if (starts != null && now.getTime() < starts) {
    return { ok: false, reason: 'NOT_STARTED', discountPoisha: 0 };
  }
  const ends = toTime(terms.endsAt);
  if (ends != null && now.getTime() > ends) {
    return { ok: false, reason: 'EXPIRED', discountPoisha: 0 };
  }
  if (terms.usageLimit != null && terms.usedCount >= terms.usageLimit) {
    return { ok: false, reason: 'USAGE_LIMIT', discountPoisha: 0 };
  }
  if (terms.minSubtotalPoisha != null && subtotal < terms.minSubtotalPoisha) {
    return { ok: false, reason: 'MIN_SUBTOTAL', discountPoisha: 0 };
  }
  let discount =
    terms.type === 'PERCENT'
      ? Math.round((subtotal * Math.min(100, Math.max(0, terms.valuePercent))) / 100)
      : Math.max(0, Math.floor(terms.valuePoisha));
  if (terms.maxDiscountPoisha != null) {
    discount = Math.min(discount, Math.max(0, Math.floor(terms.maxDiscountPoisha)));
  }
  discount = Math.min(discount, subtotal);
  return { ok: true, discountPoisha: discount };
}

export const COUPON_REJECT_MESSAGES: Record<CouponRejectReason, string> = {
  NOT_FOUND: 'Coupon code not found',
  INACTIVE: 'Coupon is inactive',
  NOT_STARTED: 'Coupon is not active yet',
  EXPIRED: 'Coupon has expired',
  USAGE_LIMIT: 'Coupon usage limit reached',
  MIN_SUBTOTAL: 'Coupon minimum subtotal not met',
};
