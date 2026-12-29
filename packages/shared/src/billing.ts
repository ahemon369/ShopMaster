/** Phase 12 SaaS plans. Prices are BDT placeholders (annual = 10× monthly,
 * i.e. two months free) — change via Super Admin plan management / seed.
 * -1 limit = unlimited. Trial tenants start on BUSINESS so every module
 * can be evaluated; paid plan features then intersect category features. */
export const PLAN_CODES = ['STARTER', 'BASIC', 'BUSINESS', 'ENTERPRISE', 'HOME_RENT'] as const;
export type PlanCode = (typeof PLAN_CODES)[number];
export interface PlanLimits {
  maxBranches: number;
  maxUsers: number;
  maxProducts: number;
  maxWarehouses: number;
}
export const DEFAULT_PLANS = [
  {
    code: 'STARTER',
    name: 'Starter',
    description: 'For a single small shop',
    priceMonthly: '299',
    priceYearly: '2990',
    trialDays: 14,
    sortOrder: 0,
    limits: { maxBranches: 1, maxUsers: 3, maxProducts: 1000, maxWarehouses: 0 },
    features: {
      'pharmacy.batchExpiry': false,
      'clothing.variants': true,
      'grocery.weightUnits': true,
      'restaurant.tables': false,
      'restaurant.kitchen': false,
      'electronics.serialWarranty': false,
      reports: 'basic',
    },
  },
  {
    code: 'BASIC',
    name: 'Basic',
    description: 'For growing shops',
    priceMonthly: '499',
    priceYearly: '4990',
    trialDays: 14,
    sortOrder: 1,
    limits: { maxBranches: 2, maxUsers: 10, maxProducts: 5000, maxWarehouses: 1 },
    features: {
      'pharmacy.batchExpiry': true,
      'clothing.variants': true,
      'grocery.weightUnits': true,
      'restaurant.tables': false,
      'restaurant.kitchen': false,
      'electronics.serialWarranty': false,
      reports: 'standard',
    },
  },
  {
    code: 'BUSINESS',
    name: 'Business',
    description: 'Multi-branch with all specialized modules',
    priceMonthly: '999',
    priceYearly: '9990',
    trialDays: 14,
    sortOrder: 2,
    limits: { maxBranches: 10, maxUsers: 50, maxProducts: 50000, maxWarehouses: 5 },
    features: {
      'pharmacy.batchExpiry': true,
      'clothing.variants': true,
      'grocery.weightUnits': true,
      'restaurant.tables': true,
      'restaurant.kitchen': true,
      'electronics.serialWarranty': true,
      reports: 'advanced',
    },
  },
  {
    code: 'ENTERPRISE',
    name: 'Enterprise',
    description: 'Unlimited scale and priority support',
    priceMonthly: '2999',
    priceYearly: '29990',
    trialDays: 14,
    sortOrder: 3,
    limits: { maxBranches: -1, maxUsers: -1, maxProducts: -1, maxWarehouses: -1 },
    features: {
      'pharmacy.batchExpiry': true,
      'clothing.variants': true,
      'grocery.weightUnits': true,
      'restaurant.tables': true,
      'restaurant.kitchen': true,
      'electronics.serialWarranty': true,
      reports: 'advanced',
    },
  },
  {
    // Home Rent (2026-12-29): ONLY home/flat rent management — no shop
    // POS/catalog modules. Limit mapping (reuses the shared limit keys):
    // maxBranches = buildings/properties (5), maxUsers = users (5),
    // maxProducts = rental units (200), maxWarehouses unused (0).
    code: 'HOME_RENT',
    name: 'Home Rent',
    description: 'For house/flat owners — rent, tenants, dues and receipts',
    priceMonthly: '499',
    priceYearly: '4990',
    trialDays: 14,
    sortOrder: 4,
    limits: { maxBranches: 5, maxUsers: 5, maxProducts: 200, maxWarehouses: 0 },
    features: {
      homeRent: true,
      'pharmacy.batchExpiry': false,
      'clothing.variants': false,
      'grocery.weightUnits': false,
      'restaurant.tables': false,
      'restaurant.kitchen': false,
      'electronics.serialWarranty': false,
      reports: 'standard',
    },
  },
] as const;
export const TRIAL_PLAN_CODE: PlanCode = 'BUSINESS';
export const SUBSCRIPTION_GRACE_DAYS = 3;
export function normalizeLimits(raw: unknown): PlanLimits {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const pick = (...keys: string[]) => {
    for (const k of keys) if (typeof r[k] === 'number') return r[k] as number;
    return -1;
  };
  return {
    maxBranches: pick('maxBranches', 'branches'),
    maxUsers: pick('maxUsers', 'users'),
    maxProducts: pick('maxProducts', 'products'),
    maxWarehouses: pick('maxWarehouses', 'warehouses'),
  };
}
