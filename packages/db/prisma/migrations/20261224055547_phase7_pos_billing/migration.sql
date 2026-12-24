-- AlterTable
ALTER TABLE "Sale" ADD COLUMN     "changeAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "idempotencyPayloadHash" TEXT,
ADD COLUMN     "returnedAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "taxRatePercent" DECIMAL(5,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "SaleItem" ADD COLUMN     "returnedQuantity" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "TenantCounter" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TenantCounter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SaleReturn" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "dueReduced" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "refundAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "refundMethod" "PaymentMethod",
    "reason" TEXT,
    "items" JSONB NOT NULL,
    "createdByMembershipId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SaleReturn_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TenantCounter_tenantId_idx" ON "TenantCounter"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "TenantCounter_tenantId_key_key" ON "TenantCounter"("tenantId", "key");

-- CreateIndex
CREATE INDEX "SaleReturn_tenantId_saleId_createdAt_idx" ON "SaleReturn"("tenantId", "saleId", "createdAt");

-- CreateIndex
CREATE INDEX "SaleReturn_tenantId_createdAt_idx" ON "SaleReturn"("tenantId", "createdAt");

-- AddForeignKey
ALTER TABLE "TenantCounter" ADD CONSTRAINT "TenantCounter_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SaleReturn" ADD CONSTRAINT "SaleReturn_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SaleReturn" ADD CONSTRAINT "SaleReturn_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Phase 7 permission backfill for EXISTING tenants (new tenants get these
-- from DEFAULT_ROLE_PERMISSIONS at provisioning). Idempotent.
INSERT INTO "Permission" ("id", "key", "description")
VALUES (gen_random_uuid()::text, 'sale.void', 'Void a completed sale')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id" FROM "Role" r CROSS JOIN "Permission" p
WHERE p."key" = 'sale.void' AND r."isSystem" = true
  AND r."slug" IN ('owner', 'admin', 'manager')
ON CONFLICT ("roleId", "permissionId") DO NOTHING;

INSERT INTO "Permission" ("id", "key", "description")
VALUES (gen_random_uuid()::text, 'sale.discount', 'Give line/invoice discounts at POS')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id" FROM "Role" r CROSS JOIN "Permission" p
WHERE p."key" = 'sale.discount' AND r."isSystem" = true
  AND r."slug" IN ('owner', 'admin', 'manager', 'cashier')
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
