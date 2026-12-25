/**
 * Loyalty points math (shared by API + web so POS preview matches server).
 * Earn: `earnPer100Taka` points per full 100 taka actually paid.
 * Redeem: 1 point = `pointValuePoisha` poisha discount (default 100 = 1 taka),
 * capped by customer balance and by the amount left after other discounts.
 */
export interface LoyaltySettings {
  loyaltyEnabled: boolean;
  loyaltyEarnPer100Taka: number;
  loyaltyPointValuePoisha: number;
}

export function loyaltyRedeem(
  requestedPoints: number,
  customerPoints: number,
  maxDiscountPoisha: number,
  settings: LoyaltySettings,
): { points: number; discountPoisha: number } {
  if (!settings.loyaltyEnabled || requestedPoints <= 0) return { points: 0, discountPoisha: 0 };
  const value = Math.max(1, Math.floor(settings.loyaltyPointValuePoisha) || 100);
  const byAmount = Math.floor(Math.max(0, maxDiscountPoisha) / value);
  const points = Math.max(
    0,
    Math.min(Math.floor(requestedPoints), Math.max(0, Math.floor(customerPoints)), byAmount),
  );
  return { points, discountPoisha: points * value };
}

export function loyaltyEarn(paidPoisha: number, settings: LoyaltySettings): number {
  if (!settings.loyaltyEnabled || paidPoisha <= 0) return 0;
  const per100 = Math.max(0, Math.floor(settings.loyaltyEarnPer100Taka) || 0);
  return Math.floor(paidPoisha / 10000) * per100;
}
