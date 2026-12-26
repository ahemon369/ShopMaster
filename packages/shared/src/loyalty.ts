/**
 * Loyalty points math (shared by API + web so POS preview matches server).
 * Earn: category-wise points per ৳1,000 of net paid purchase amount,
 * proportional (৳500 Grocery at 10/1000 = 5 points). Multi-category
 * invoices sum per-category points. Fractional points allowed (2 decimals).
 * Redeem: 1 point = `pointValuePoisha` poisha discount (default 100 = 1 taka),
 * capped by customer balance and by the amount left after other discounts.
 */
export const LOYALTY_CATEGORY_KEYS = [
  'grocery',
  'mobilePhones',
  'electronics',
  'pharmacy',
  'fashionClothing',
  'cosmetics',
  'furniture',
  'general',
] as const;
export type LoyaltyCategoryKey = (typeof LOYALTY_CATEGORY_KEYS)[number];

/** Points earned per ৳1,000 purchase, by category. */
export const DEFAULT_LOYALTY_CATEGORY_RATES: Record<LoyaltyCategoryKey, number> = {
  grocery: 10,
  mobilePhones: 2.5,
  electronics: 5,
  pharmacy: 5,
  fashionClothing: 20,
  cosmetics: 20,
  furniture: 10,
  general: 10,
};

export interface LoyaltySettings {
  loyaltyEnabled: boolean;
  /** @deprecated replaced by loyaltyCategoryRates; kept for stored settings. */
  loyaltyEarnPer100Taka?: number;
  loyaltyPointValuePoisha: number;
  loyaltyCategoryRates?: Partial<Record<LoyaltyCategoryKey, number>>;
}

export function roundPoints(points: number): number {
  return Math.round((points + Number.EPSILON) * 100) / 100;
}

/** Display: 25 -> "25", 2.50 -> "2.5", 2.25 -> "2.25". */
export function formatPoints(points: number): string {
  return String(roundPoints(Number(points) || 0));
}

const CATEGORY_SYNONYMS: Record<string, LoyaltyCategoryKey> = {
  grocery: 'grocery',
  groceries: 'grocery',
  mobilephones: 'mobilePhones',
  mobilephone: 'mobilePhones',
  smartphones: 'mobilePhones',
  smartphone: 'mobilePhones',
  mobileshop: 'mobilePhones',
  mobile: 'mobilePhones',
  phones: 'mobilePhones',
  phone: 'mobilePhones',
  electronics: 'electronics',
  electronic: 'electronics',
  pharmacy: 'pharmacy',
  fashionclothing: 'fashionClothing',
  fashion: 'fashionClothing',
  clothing: 'fashionClothing',
  clothes: 'fashionClothing',
  garments: 'fashionClothing',
  cosmetics: 'cosmetics',
  cosmetic: 'cosmetics',
  beauty: 'cosmetics',
  furniture: 'furniture',
  generalproducts: 'general',
  general: 'general',
  other: 'general',
};

/** Map a product category name to a loyalty rate key (unmapped -> general). */
export function loyaltyCategoryKey(categoryName?: string | null): LoyaltyCategoryKey {
  if (!categoryName) return 'general';
  const normalized = categoryName.toLowerCase().replace(/[^a-z0-9]/g, '');
  return CATEGORY_SYNONYMS[normalized] ?? 'general';
}

export function loyaltyRateFor(
  categoryName: string | null | undefined,
  settings: LoyaltySettings,
): number {
  const key = loyaltyCategoryKey(categoryName);
  const rate = settings.loyaltyCategoryRates?.[key];
  return rate != null && Number.isFinite(rate) && rate >= 0
    ? rate
    : DEFAULT_LOYALTY_CATEGORY_RATES[key];
}

export interface LoyaltyEarnLine {
  categoryName?: string | null;
  /** Net line amount in poisha (after line discount). */
  amountPoisha: number;
}

/**
 * Category-wise earn. `scaleFactor` (0..1) folds in invoice-level
 * discounts and the paid proportion, so unpaid/cancelled portions earn 0.
 */
export function loyaltyEarnCategory(
  lines: LoyaltyEarnLine[],
  scaleFactor: number,
  settings: LoyaltySettings,
): number {
  if (!settings.loyaltyEnabled || scaleFactor <= 0) return 0;
  const scale = Math.min(1, scaleFactor);
  let points = 0;
  for (const line of lines) {
    if (line.amountPoisha <= 0) continue;
    points += (line.amountPoisha / 100 / 1000) * loyaltyRateFor(line.categoryName, settings) * scale;
  }
  return roundPoints(points);
}

export function loyaltyRedeem(
  requestedPoints: number,
  customerPoints: number,
  maxDiscountPoisha: number,
  settings: LoyaltySettings,
): { points: number; discountPoisha: number } {
  if (!settings.loyaltyEnabled || requestedPoints <= 0) return { points: 0, discountPoisha: 0 };
  const value = Math.max(1, Math.floor(settings.loyaltyPointValuePoisha) || 100);
  const floor2 = (n: number) => Math.floor(n * 100) / 100;
  const byAmount = floor2(Math.max(0, maxDiscountPoisha) / value);
  const points = roundPoints(
    Math.max(0, Math.min(floor2(requestedPoints), floor2(Math.max(0, customerPoints)), byAmount)),
  );
  return { points, discountPoisha: Math.floor(points * value) };
}

/** @deprecated flat-rate earn; kept for backward compatibility. */
export function loyaltyEarn(paidPoisha: number, settings: LoyaltySettings): number {
  if (!settings.loyaltyEnabled || paidPoisha <= 0) return 0;
  const per100 = Math.max(0, Math.floor(settings.loyaltyEarnPer100Taka ?? 0) || 0);
  return Math.floor(paidPoisha / 10000) * per100;
}
