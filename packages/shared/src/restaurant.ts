/** Restaurant split billing math (integer poisha, exact-sum shares). */

/**
 * Split a bill total into N equal shares. Remainder poisha are assigned
 * one each to the first shares, so shares always sum exactly to the total
 * (e.g. 10000 poisha / 3 -> [3334, 3333, 3333]).
 */
export function splitBillPoisha(totalPoisha: number, shares: number): number[] {
  if (!Number.isInteger(totalPoisha) || totalPoisha < 0) {
    throw new Error('totalPoisha must be a non-negative integer');
  }
  if (!Number.isInteger(shares) || shares < 2 || shares > 10) {
    throw new Error('shares must be an integer between 2 and 10');
  }
  const base = Math.floor(totalPoisha / shares);
  const remainder = totalPoisha - base * shares;
  return Array.from({ length: shares }, (_, i) => base + (i < remainder ? 1 : 0));
}
