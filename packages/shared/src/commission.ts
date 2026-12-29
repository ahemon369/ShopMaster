/**
 * Staff commission math (Step 5). Pure, integer-poisha.
 *
 * Commission is a percent of the NET sale base: subtotal minus every
 * discount (line, coupon, invoice, loyalty), EXCLUDING VAT/tax — i.e.
 * the taxable amount. An employee has a default rate plus optional
 * per-category override rates (keyed by Category id); the base is split
 * across sale lines in proportion to each line's net total (largest
 * remainder, so allocations sum to the base exactly) and each line earns
 * at its category rate or the default.
 *
 * The rate + amount are snapshotted on the Sale at checkout; returns
 * claw commission back proportionally (cumulative rounding, so partial
 * returns never over-claw and a full return reverses exactly), and
 * voiding claws back the whole amount.
 */

export interface CommissionLine {
  /** Line net total in poisha (gross − line discount); allocation weight. */
  lineTotalPoisha: number;
  categoryId?: string | null;
}

export interface CommissionResult {
  commissionPoisha: number;
  /** Blended rate actually applied (commission / base), 2dp; 0 if base 0. */
  effectiveRatePercent: number;
}

const clampRate = (rate: number): number =>
  Number.isFinite(rate) ? Math.min(100, Math.max(0, rate)) : 0;

/** Sanitize a stored/sent category-rate map: {categoryId: percent 0–100}. */
export function sanitizeCategoryRates(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const rate = typeof value === 'number' ? value : Number(value);
    if (!key || !Number.isFinite(rate)) continue;
    const clamped = Math.round(clampRate(rate) * 100) / 100;
    out[key] = clamped;
  }
  return out;
}

export function computeSaleCommission(input: {
  /** Net base in poisha (taxable: after all discounts, excl. VAT). */
  basePoisha: number;
  lines: CommissionLine[];
  defaultRatePercent: number;
  categoryRatePercents?: Record<string, number> | null;
}): CommissionResult {
  const base = Math.max(0, Math.round(input.basePoisha));
  const defaultRate = clampRate(input.defaultRatePercent);
  const overrides = sanitizeCategoryRates(input.categoryRatePercents ?? {});
  if (base === 0) return { commissionPoisha: 0, effectiveRatePercent: 0 };

  const weights = input.lines.map((l) => Math.max(0, Math.round(l.lineTotalPoisha)));
  const weightTotal = weights.reduce((s, w) => s + w, 0);
  let commissionPoisha: number;
  if (weightTotal === 0) {
    commissionPoisha = Math.round((base * defaultRate) / 100);
  } else {
    // Largest-remainder allocation of the base across lines.
    const exact = weights.map((w) => (base * w) / weightTotal);
    const allocated = exact.map((v) => Math.floor(v));
    let remainder = base - allocated.reduce((s, v) => s + v, 0);
    const byFraction = exact
      .map((v, i) => ({ i, frac: v - Math.floor(v) }))
      .sort((a, b) => b.frac - a.frac);
    for (const { i } of byFraction) {
      if (remainder <= 0) break;
      allocated[i]! += 1;
      remainder -= 1;
    }
    commissionPoisha = allocated.reduce((sum, alloc, i) => {
      const categoryId = input.lines[i]?.categoryId;
      const rate =
        categoryId && overrides[categoryId] !== undefined
          ? overrides[categoryId]!
          : defaultRate;
      return sum + Math.round((alloc * rate) / 100);
    }, 0);
  }
  return {
    commissionPoisha,
    effectiveRatePercent: Math.round((commissionPoisha / base) * 10000) / 100,
  };
}

/**
 * Commission clawed back by a return, cumulative-proportional on the
 * sale total (returned amounts include VAT, matching Sale.returnedAmount):
 * round(commission × returnedAfter/total) − round(commission ×
 * returnedBefore/total). Full return reverses the commission exactly.
 */
export function commissionClawbackPoisha(
  commissionPoisha: number,
  returnedBeforePoisha: number,
  returnedAfterPoisha: number,
  totalPoisha: number,
): number {
  if (commissionPoisha <= 0 || totalPoisha <= 0) return 0;
  const at = (returned: number) =>
    Math.round((commissionPoisha * Math.min(Math.max(0, returned), totalPoisha)) / totalPoisha);
  return Math.max(0, at(returnedAfterPoisha) - at(returnedBeforePoisha));
}
