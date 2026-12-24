/**
 * Idempotent platform seed: BusinessType lookup + SubscriptionPlan catalog.
 * Run with `pnpm db:seed` (safe to run repeatedly — upserts by unique code).
 * Also backfills Tenant.businessTypeId from the legacy shopType enum.
 */
import { PrismaClient, ShopType } from '@prisma/client';

const prisma = new PrismaClient();

const BUSINESS_TYPES: Array<{
  code: ShopType;
  name: string;
  description: string;
  featureFlags: Record<string, boolean>;
}> = [
  { code: 'GENERAL', name: 'General Store', description: 'General retail shop', featureFlags: {} },
  {
    code: 'GROCERY',
    name: 'Grocery / Mudi Dokan',
    description: 'Grocery and daily essentials',
    featureFlags: { weightUnits: true, baki: true },
  },
  {
    code: 'PHARMACY',
    name: 'Pharmacy',
    description: 'Medicine shop with batch/expiry tracking',
    featureFlags: { batchExpiry: true },
  },
  {
    code: 'FASHION',
    name: 'Fashion / Clothing',
    description: 'Clothing and fashion retail',
    featureFlags: { variants: true },
  },
  {
    code: 'ELECTRONICS',
    name: 'Electronics / Mobile',
    description: 'Electronics and mobile phone shop',
    featureFlags: { serialTracking: true, warranty: true },
  },
  {
    code: 'HARDWARE',
    name: 'Hardware',
    description: 'Hardware and construction materials',
    featureFlags: { weightUnits: true },
  },
  {
    code: 'COSMETICS',
    name: 'Cosmetics',
    description: 'Cosmetics and personal care',
    featureFlags: { variants: true, batchExpiry: true },
  },
  { code: 'OTHER', name: 'Other', description: 'Any other shop type', featureFlags: {} },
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
  for (const bt of BUSINESS_TYPES) {
    const row = await prisma.businessType.upsert({
      where: { code: bt.code },
      update: { name: bt.name, description: bt.description, featureFlags: bt.featureFlags },
      create: bt,
    });
    // Backfill tenants created before Phase 3 (shopType enum -> FK).
    await prisma.tenant.updateMany({
      where: { shopType: bt.code, businessTypeId: null },
      data: { businessTypeId: row.id },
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
    prisma.businessType.count(),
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
