-- Phase 12: SaaS subscriptions, Super Admin, BD payment gateways.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "disabledAt" TIMESTAMP(3);
ALTER TYPE "InvoiceStatus" ADD VALUE IF NOT EXISTS 'PENDING';
ALTER TYPE "InvoiceStatus" ADD VALUE IF NOT EXISTS 'FAILED';
ALTER TYPE "InvoiceStatus" ADD VALUE IF NOT EXISTS 'REFUNDED';
DO $$ BEGIN
  CREATE TYPE "BillingPaymentStatus" AS ENUM ('PENDING','PAID','FAILED','REFUNDED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
ALTER TABLE "Subscription" ADD COLUMN IF NOT EXISTS "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Subscription" ADD COLUMN IF NOT EXISTS "pendingPlanId" TEXT;
ALTER TABLE "Subscription" ADD COLUMN IF NOT EXISTS "pendingCycle" TEXT;
ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "planCode" TEXT;
ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "billingCycle" TEXT;
ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "gateway" TEXT;
ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "periodStart" TIMESTAMP(3);
ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "periodEnd" TIMESTAMP(3);
CREATE TABLE IF NOT EXISTS "BillingPayment" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "subscriptionId" TEXT,
  "invoiceId" TEXT,
  "planCode" TEXT NOT NULL,
  "billingCycle" TEXT NOT NULL DEFAULT 'MONTHLY',
  "gateway" TEXT NOT NULL,
  "amount" DECIMAL(14,2) NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'BDT',
  "status" "BillingPaymentStatus" NOT NULL DEFAULT 'PENDING',
  "tranId" TEXT NOT NULL,
  "gatewayTxnId" TEXT,
  "periodStart" TIMESTAMP(3),
  "periodEnd" TIMESTAMP(3),
  "paidAt" TIMESTAMP(3),
  "manual" BOOLEAN NOT NULL DEFAULT false,
  "recordedByUserId" TEXT,
  "note" TEXT,
  "rawResponse" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BillingPayment_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "BillingPayment_tranId_key" ON "BillingPayment"("tranId");
CREATE INDEX IF NOT EXISTS "BillingPayment_tenantId_status_createdAt_idx" ON "BillingPayment"("tenantId","status","createdAt");
CREATE INDEX IF NOT EXISTS "BillingPayment_gateway_status_createdAt_idx" ON "BillingPayment"("gateway","status","createdAt");
CREATE INDEX IF NOT EXISTS "BillingPayment_subscriptionId_idx" ON "BillingPayment"("subscriptionId");
DO $$ BEGIN
  ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_pendingPlanId_fkey" FOREIGN KEY ("pendingPlanId") REFERENCES "SubscriptionPlan"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "BillingPayment" ADD CONSTRAINT "BillingPayment_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "BillingPayment" ADD CONSTRAINT "BillingPayment_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "BillingPayment" ADD CONSTRAINT "BillingPayment_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Canonical plans: Starter/Basic/Business/Enterprise (annual = 10x monthly).
INSERT INTO "SubscriptionPlan" ("id","code","name","description","priceMonthly","priceYearly","trialDays","limits","features","sortOrder","isActive","createdAt","updatedAt") VALUES
('plan_starter','STARTER','Starter','For a single small shop',299,2990,14,'{"maxBranches":1,"maxUsers":3,"maxProducts":1000,"maxWarehouses":0}','{"pharmacy.batchExpiry":false,"clothing.variants":true,"grocery.weightUnits":true,"restaurant.tables":false,"restaurant.kitchen":false,"electronics.serialWarranty":false,"reports":"basic"}',0,true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('plan_basic','BASIC','Basic','For growing shops',499,4990,14,'{"maxBranches":2,"maxUsers":10,"maxProducts":5000,"maxWarehouses":1}','{"pharmacy.batchExpiry":true,"clothing.variants":true,"grocery.weightUnits":true,"restaurant.tables":false,"restaurant.kitchen":false,"electronics.serialWarranty":false,"reports":"standard"}',1,true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('plan_business','BUSINESS','Business','Multi-branch with all specialized modules',999,9990,14,'{"maxBranches":10,"maxUsers":50,"maxProducts":50000,"maxWarehouses":5}','{"pharmacy.batchExpiry":true,"clothing.variants":true,"grocery.weightUnits":true,"restaurant.tables":true,"restaurant.kitchen":true,"electronics.serialWarranty":true,"reports":"advanced"}',2,true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('plan_enterprise','ENTERPRISE','Enterprise','Unlimited scale and priority support',2999,29990,14,'{"maxBranches":-1,"maxUsers":-1,"maxProducts":-1,"maxWarehouses":-1}','{"pharmacy.batchExpiry":true,"clothing.variants":true,"grocery.weightUnits":true,"restaurant.tables":true,"restaurant.kitchen":true,"electronics.serialWarranty":true,"reports":"advanced"}',3,true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
ON CONFLICT ("code") DO UPDATE SET "name"=EXCLUDED."name","description"=EXCLUDED."description","priceMonthly"=EXCLUDED."priceMonthly","priceYearly"=EXCLUDED."priceYearly","trialDays"=EXCLUDED."trialDays","limits"=EXCLUDED."limits","features"=EXCLUDED."features","sortOrder"=EXCLUDED."sortOrder","isActive"=true,"updatedAt"=CURRENT_TIMESTAMP;
-- Retire Phase 3 placeholder plans; map existing subscriptions to nearest.
UPDATE "Subscription" SET "planId"=(SELECT "id" FROM "SubscriptionPlan" WHERE "code"='STARTER')
  WHERE "planId" IN (SELECT "id" FROM "SubscriptionPlan" WHERE "code"='FREE');
UPDATE "Subscription" SET "planId"=(SELECT "id" FROM "SubscriptionPlan" WHERE "code"='BUSINESS')
  WHERE "planId" IN (SELECT "id" FROM "SubscriptionPlan" WHERE "code"='PRO');
UPDATE "SubscriptionPlan" SET "isActive"=false WHERE "code" IN ('FREE','PRO');
-- Existing tenants without a subscription: ACTIVE Business for 30 days so
-- enforcement never locks out pre-Phase-12 shops without warning.
INSERT INTO "Subscription" ("id","tenantId","planId","status","billingCycle","currentPeriodStart","currentPeriodEnd","cancelAtPeriodEnd","createdAt","updatedAt")
SELECT 'sub_backfill_' || t."id", t."id", (SELECT "id" FROM "SubscriptionPlan" WHERE "code"='BUSINESS'),
  'ACTIVE','MONTHLY',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP + INTERVAL '30 days',false,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP
FROM "Tenant" t
WHERE NOT EXISTS (SELECT 1 FROM "Subscription" s WHERE s."tenantId"=t."id");
