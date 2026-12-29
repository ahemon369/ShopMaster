/**
 * Idempotent platform seed: BusinessType lookup + SubscriptionPlan catalog.
 * Run with `pnpm db:seed` (safe to run repeatedly — upserts by unique code).
 * Also backfills Tenant.businessTypeId from the legacy shopType enum.
 */
import { PrismaClient, ShopType } from '@prisma/client';

const prisma = new PrismaClient();

// Canonical 12 business categories (Phase 5 + Home Rent) — mirror of
// BUSINESS_CATEGORIES in @shopmaster/shared (seed runs standalone).
const BUSINESS_TYPES: Array<{
  code: string;
  name: string;
  description: string;
  featureFlags: Record<string, boolean>;
}> = [
  {
    code: 'GROCERY',
    name: 'Grocery',
    description: 'Grocery / mudi dokan and daily essentials',
    featureFlags: { weightUnits: true, baki: true },
  },
  {
    code: 'PHARMACY',
    name: 'Pharmacy',
    description: 'Medicine shop with batch/expiry tracking',
    featureFlags: { batchExpiry: true },
  },
  {
    code: 'CLOTHING',
    name: 'Clothing',
    description: 'Clothing and fashion retail',
    featureFlags: { variants: true },
  },
  {
    code: 'ELECTRONICS',
    name: 'Electronics',
    description: 'Electronics and appliances',
    featureFlags: { serialTracking: true, warranty: true },
  },
  {
    code: 'COSMETICS',
    name: 'Cosmetics',
    description: 'Cosmetics and personal care',
    featureFlags: { variants: true, batchExpiry: true },
  },
  {
    code: 'RESTAURANT',
    name: 'Restaurant',
    description: 'Restaurant / food business',
    featureFlags: { tables: true, kitchenOrders: true },
  },
  {
    code: 'MOBILE_SHOP',
    name: 'Mobile Shop',
    description: 'Mobile phones and accessories',
    featureFlags: { serialTracking: true, warranty: true, imei: true },
  },
  {
    code: 'SUPER_SHOP',
    name: 'Super Shop',
    description: 'Supermarket / super shop',
    featureFlags: { weightUnits: true, barcodePos: true },
  },
  {
    code: 'HARDWARE',
    name: 'Hardware',
    description: 'Hardware and construction materials',
    featureFlags: { weightUnits: true },
  },
  {
    code: 'BOOK_SHOP',
    name: 'Book Shop',
    description: 'Books and stationery',
    featureFlags: { isbn: true },
  },
  {
    code: 'HOME_RENT',
    name: 'Home Rent',
    description: 'House/flat rent management for owners',
    featureFlags: { homeRent: true },
  },
  { code: 'OTHER', name: 'Other', description: 'Any other business type', featureFlags: {} },
];

// Legacy Tenant.shopType enum -> canonical category code (backfill only).
const LEGACY_BACKFILL: Array<{ shopType: ShopType; code: string }> = [
  { shopType: 'GENERAL', code: 'OTHER' },
  { shopType: 'GROCERY', code: 'GROCERY' },
  { shopType: 'PHARMACY', code: 'PHARMACY' },
  { shopType: 'FASHION', code: 'CLOTHING' },
  { shopType: 'ELECTRONICS', code: 'ELECTRONICS' },
  { shopType: 'HARDWARE', code: 'HARDWARE' },
  { shopType: 'COSMETICS', code: 'COSMETICS' },
  { shopType: 'OTHER', code: 'OTHER' },
];

const PLANS = [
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
];

async function main(): Promise<void> {
  const typeIdByCode = new Map<string, string>();
  for (const bt of BUSINESS_TYPES) {
    const row = await prisma.businessType.upsert({
      where: { code: bt.code },
      update: {
        name: bt.name,
        description: bt.description,
        featureFlags: bt.featureFlags,
        isActive: true,
      },
      create: bt,
    });
    typeIdByCode.set(bt.code, row.id);
  }
  // Retire pre-Phase-5 lookup rows that are not canonical categories.
  await prisma.businessType.updateMany({
    where: { code: { in: ['GENERAL', 'FASHION'] } },
    data: { isActive: false },
  });
  // Backfill tenants created before Phase 5 (shopType enum -> FK).
  for (const { shopType, code } of LEGACY_BACKFILL) {
    await prisma.tenant.updateMany({
      where: { shopType, businessTypeId: null },
      data: { businessTypeId: typeIdByCode.get(code) },
    });
  }

  for (const plan of PLANS) {
    await prisma.subscriptionPlan.upsert({
      where: { code: plan.code },
      update: plan,
      create: plan,
    });
  }

  // Retire Phase 3 placeholder plans (subscriptions remapped in migration).
  await prisma.subscriptionPlan.updateMany({
    where: { code: { in: ['FREE', 'PRO'] } },
    data: { isActive: false },
  });
  const [types, plans] = await Promise.all([
    prisma.businessType.count({ where: { isActive: true } }),
    prisma.subscriptionPlan.count(),
  ]);
  console.log(`Seed complete: ${types} business types, ${plans} subscription plans.`);
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
