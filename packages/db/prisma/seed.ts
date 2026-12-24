/**
 * Idempotent platform seed: BusinessType lookup + SubscriptionPlan catalog.
 * Run with `pnpm db:seed` (safe to run repeatedly — upserts by unique code).
 * Also backfills Tenant.businessTypeId from the legacy shopType enum.
 */
import { PrismaClient, ShopType } from '@prisma/client';

const prisma = new PrismaClient();

// Canonical 11 business categories (Phase 5) — mirror of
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
    code: 'FREE',
    name: 'Free Trial',
    description: '14-day trial for new shops',
    priceMonthly: '0',
    priceYearly: '0',
    trialDays: 14,
    sortOrder: 0,
    limits: { branches: 1, users: 2, products: 200 },
    features: { pos: true, inventory: true, reports: false, offlinePos: false },
  },
  {
    code: 'BASIC',
    name: 'Basic',
    description: 'For single-branch shops',
    priceMonthly: '499',
    priceYearly: '4990',
    trialDays: 14,
    sortOrder: 1,
    limits: { branches: 1, users: 5, products: 5000 },
    features: { pos: true, inventory: true, reports: true, offlinePos: true },
  },
  {
    code: 'PRO',
    name: 'Pro',
    description: 'For multi-branch businesses',
    priceMonthly: '999',
    priceYearly: '9990',
    trialDays: 14,
    sortOrder: 2,
    limits: { branches: 10, users: 50, products: 100000 },
    features: { pos: true, inventory: true, reports: true, offlinePos: true, warehouse: true },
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
