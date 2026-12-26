/**
 * Weighing-scale barcode parsing (EAN-13, in-store prefix 21-29).
 *
 * Common BD/retail scale format: PP IIIII VVVVV C
 *   PP    = prefix 21-29 (variable-measure item)
 *   IIIII = 5-digit item/PLU code (store it as the product barcode/SKU)
 *   VVVVV = weight in grams (e.g. 00500 = 500 g, 01250 = 1.25 kg)
 *   C     = EAN-13 check digit
 *
 * Some scales embed price instead of weight; we treat the value as grams
 * (weight-embedded is the common setup) and the POS recomputes the line
 * total from the product's per-kg price, so a price-embedded label would
 * show an obviously wrong weight the cashier can correct in the cart.
 */
export interface ScaleBarcode {
  prefix: string;
  itemCode: string;
  weightGrams: number;
  weightKg: number;
}

export function ean13CheckDigitValid(code: string): boolean {
  if (!/^\d{13}$/.test(code)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    const digit = Number(code[i]);
    sum += i % 2 === 0 ? digit : digit * 3;
  }
  return (10 - (sum % 10)) % 10 === Number(code[12]);
}

export function parseScaleBarcode(code: string): ScaleBarcode | null {
  const trimmed = code.trim();
  if (!/^\d{13}$/.test(trimmed)) return null;
  const prefix = Number(trimmed.slice(0, 2));
  if (prefix < 21 || prefix > 29) return null;
  if (!ean13CheckDigitValid(trimmed)) return null;
  const itemCode = trimmed.slice(2, 7);
  const weightGrams = Number(trimmed.slice(7, 12));
  if (weightGrams <= 0) return null;
  return {
    prefix: trimmed.slice(0, 2),
    itemCode,
    weightGrams,
    weightKg: weightGrams / 1000,
  };
}

/** Line total in poisha for a weight sale: price per kg x weight. */
export function weightLineTotalPoisha(pricePerKgPoisha: number, weightGrams: number): number {
  return Math.round((pricePerKgPoisha * weightGrams) / 1000);
}
