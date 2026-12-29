-- Bank/card EMI (Step 10): record-keeping + calculation ONLY, no bank
-- API. Sale.emiAmount is the financed portion inside paidAmount (no
-- Payment row at sale); EmiPlan snapshots bank/tenure/rate/fee/MDR +
-- amortization schedule and tracks bank settlement (PENDING ->
-- RECEIVED records a BANK Payment IN linked emiPlanId only, so
-- collected never double-counts). Settings (emiEnabled/emiMinAmount/
-- emiBanks) live in Tenant.settings JSON — no columns needed.
-- CreateEnum
CREATE TYPE "EmiSettlementStatus" AS ENUM ('PENDING', 'RECEIVED', 'CANCELLED');

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "emiPlanId" TEXT;

-- AlterTable
ALTER TABLE "Sale" ADD COLUMN     "emiAmount" DECIMAL(14,2) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "EmiPlan" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "customerId" TEXT,
    "number" TEXT NOT NULL,
    "bankName" TEXT NOT NULL,
    "tenureMonths" INTEGER NOT NULL,
    "annualRatePercent" DECIMAL(5,2) NOT NULL,
    "processingFeePercent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "merchantDiscountPercent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "principalAmount" DECIMAL(14,2) NOT NULL,
    "monthlyEmiAmount" DECIMAL(14,2) NOT NULL,
    "totalInterestAmount" DECIMAL(14,2) NOT NULL,
    "processingFeeAmount" DECIMAL(14,2) NOT NULL,
    "totalPayableAmount" DECIMAL(14,2) NOT NULL,
    "merchantDiscountAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "settlementExpectedAmount" DECIMAL(14,2) NOT NULL,
    "settlementStatus" "EmiSettlementStatus" NOT NULL DEFAULT 'PENDING',
    "settlementReceivedAmount" DECIMAL(14,2),
    "settlementReference" TEXT,
    "settlementReceivedAt" TIMESTAMP(3),
    "settledByMembershipId" TEXT,
    "cardReference" TEXT,
    "schedule" JSONB NOT NULL,
    "note" TEXT,
    "createdByMembershipId" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmiPlan_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EmiPlan_saleId_key" ON "EmiPlan"("saleId");

-- CreateIndex
CREATE INDEX "EmiPlan_tenantId_settlementStatus_createdAt_idx" ON "EmiPlan"("tenantId", "settlementStatus", "createdAt");

-- CreateIndex
CREATE INDEX "EmiPlan_tenantId_branchId_settlementStatus_idx" ON "EmiPlan"("tenantId", "branchId", "settlementStatus");

-- CreateIndex
CREATE INDEX "EmiPlan_tenantId_customerId_idx" ON "EmiPlan"("tenantId", "customerId");

-- CreateIndex
CREATE INDEX "EmiPlan_tenantId_bankName_idx" ON "EmiPlan"("tenantId", "bankName");

-- CreateIndex
CREATE INDEX "EmiPlan_tenantId_deletedAt_idx" ON "EmiPlan"("tenantId", "deletedAt");

-- CreateIndex
CREATE UNIQUE INDEX "EmiPlan_tenantId_number_key" ON "EmiPlan"("tenantId", "number");

-- CreateIndex
CREATE INDEX "Payment_tenantId_emiPlanId_idx" ON "Payment"("tenantId", "emiPlanId");

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_emiPlanId_fkey" FOREIGN KEY ("emiPlanId") REFERENCES "EmiPlan"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmiPlan" ADD CONSTRAINT "EmiPlan_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmiPlan" ADD CONSTRAINT "EmiPlan_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmiPlan" ADD CONSTRAINT "EmiPlan_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmiPlan" ADD CONSTRAINT "EmiPlan_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmiPlan" ADD CONSTRAINT "EmiPlan_createdByMembershipId_fkey" FOREIGN KEY ("createdByMembershipId") REFERENCES "Membership"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmiPlan" ADD CONSTRAINT "EmiPlan_settledByMembershipId_fkey" FOREIGN KEY ("settledByMembershipId") REFERENCES "Membership"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Permission backfill for existing tenants (new tenants get these from
-- DEFAULT_ROLE_PERMISSIONS at provisioning). Idempotent.
INSERT INTO "Permission" ("id", "key") VALUES
    (gen_random_uuid()::text, 'emi.view'),
    (gen_random_uuid()::text, 'emi.manage')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "Role" r
JOIN "Permission" p ON p."key" IN ('emi.view', 'emi.manage')
WHERE r."isSystem" = true AND r."name" IN ('OWNER', 'ADMIN', 'MANAGER', 'ACCOUNTANT')
ON CONFLICT DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "Role" r
JOIN "Permission" p ON p."key" = 'emi.view'
WHERE r."isSystem" = true AND r."name" IN ('CASHIER', 'EMPLOYEE', 'VIEWER')
ON CONFLICT DO NOTHING;
