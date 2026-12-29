/** Phase 11 specialized business-category features + unit conversion. */

export const FEATURE_KEYS = [
  'pharmacy.batchExpiry',
  'clothing.variants',
  'grocery.weightUnits',
  'restaurant.tables',
  'restaurant.kitchen',
  'electronics.serialWarranty',
  'homeRent',
] as const;
export type FeatureKey = (typeof FEATURE_KEYS)[number];
export type FeatureMap = Record<FeatureKey, boolean>;

/** Default features by canonical business category code. */
export const CATEGORY_FEATURES: Record<string, readonly FeatureKey[]> = {
  PHARMACY: ['pharmacy.batchExpiry'],
  COSMETICS: ['pharmacy.batchExpiry', 'clothing.variants'],
  CLOTHING: ['clothing.variants'],
  GROCERY: ['grocery.weightUnits'],
  SUPER_SHOP: ['grocery.weightUnits'],
  HARDWARE: ['grocery.weightUnits'],
  RESTAURANT: ['restaurant.tables', 'restaurant.kitchen'],
  ELECTRONICS: ['electronics.serialWarranty'],
  MOBILE_SHOP: ['electronics.serialWarranty'],
  HOME_RENT: ['homeRent'],
};

/** Legacy BusinessType.featureFlags keys -> canonical feature keys. */
const FLAG_TO_FEATURE: Record<string, FeatureKey[]> = {
  batchExpiry: ['pharmacy.batchExpiry'],
  variants: ['clothing.variants'],
  weightUnits: ['grocery.weightUnits'],
  tables: ['restaurant.tables'],
  kitchenOrders: ['restaurant.kitchen'],
  serialTracking: ['electronics.serialWarranty'],
  warranty: ['electronics.serialWarranty'],
  imei: ['electronics.serialWarranty'],
  homeRent: ['homeRent'],
};

/**
 * Resolve a tenant's feature map: category defaults, then BusinessType
 * featureFlags, then explicit tenant settings.features overrides (win last,
 * so an owner can enable pharmacy batches in a grocery or disable a module).
 */
export function resolveFeatures(input: {
  categoryCode?: string | null;
  featureFlags?: unknown;
  settingsFeatures?: unknown;
}): FeatureMap {
  const out = Object.fromEntries(FEATURE_KEYS.map((k) => [k, false])) as FeatureMap;
  for (const key of CATEGORY_FEATURES[input.categoryCode ?? ''] ?? []) out[key] = true;
  if (input.featureFlags && typeof input.featureFlags === 'object') {
    for (const [flag, value] of Object.entries(input.featureFlags as Record<string, unknown>)) {
      if (value === true) for (const key of FLAG_TO_FEATURE[flag] ?? []) out[key] = true;
    }
  }
  if (input.settingsFeatures && typeof input.settingsFeatures === 'object') {
    for (const key of FEATURE_KEYS) {
      const value = (input.settingsFeatures as Record<string, unknown>)[key];
      if (typeof value === 'boolean') out[key] = value;
    }
  }
  return out;
}

/**
 * Unit conversion (Phase 11 grocery). Stock is always integer BASE units
 * (grams / millilitres / pieces); display units convert by a fixed factor.
 * Rounding rule: converting a display quantity to base rounds to the
 * nearest whole base unit (0.0005 kg = 0.5 g -> 1 g); money is computed
 * from the exact display quantity before that rounding (see sales service).
 */
export const UNIT_FACTORS_TO_BASE: Record<string, { base: string; factor: number }> = {
  g: { base: 'g', factor: 1 },
  gram: { base: 'g', factor: 1 },
  kg: { base: 'g', factor: 1000 },
  ml: { base: 'ml', factor: 1 },
  litre: { base: 'ml', factor: 1000 },
  liter: { base: 'ml', factor: 1000 },
  l: { base: 'ml', factor: 1000 },
  pcs: { base: 'pcs', factor: 1 },
  pc: { base: 'pcs', factor: 1 },
  piece: { base: 'pcs', factor: 1 },
  dozen: { base: 'pcs', factor: 12 },
};

export function unitFactor(unitCode: string): { base: string; factor: number } | null {
  return UNIT_FACTORS_TO_BASE[unitCode.trim().toLowerCase()] ?? null;
}

/** Display quantity -> integer base units (nearest, min 0). */
export function toBaseQuantity(quantity: number, unitCode: string): number {
  const entry = unitFactor(unitCode);
  if (!entry) throw new Error(`Unknown unit: ${unitCode}`);
  return Math.round(quantity * entry.factor);
}

/** Integer base units -> display quantity. */
export function fromBaseQuantity(baseQuantity: number, unitCode: string): number {
  const entry = unitFactor(unitCode);
  if (!entry) throw new Error(`Unknown unit: ${unitCode}`);
  return baseQuantity / entry.factor;
}

/** Human stock label, e.g. 1500 g -> "1.5 kg", 250 g -> "250 g". */
export function formatBaseQuantity(baseQuantity: number, displayUnitCode?: string | null): string {
  if (displayUnitCode && unitFactor(displayUnitCode)) {
    const value = fromBaseQuantity(baseQuantity, displayUnitCode);
    return `${Number(value.toFixed(3))} ${displayUnitCode}`;
  }
  return `${baseQuantity}`;
}
