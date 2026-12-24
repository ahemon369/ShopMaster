-- AlterEnum
ALTER TYPE "PurchaseStatus" ADD VALUE 'PARTIALLY_RECEIVED';

-- AlterEnum
ALTER TYPE "StockMovementType" ADD VALUE 'PURCHASE_RETURN';

-- AlterTable
ALTER TABLE "Purchase" ADD COLUMN     "expectedDate" TIMESTAMP(3),
ADD COLUMN     "receivedValue" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "returnedAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "taxRatePercent" DECIMAL(5,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "PurchaseItem" ADD COLUMN     "returnedQuantity" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Supplier" ADD COLUMN     "tin" TEXT,
ADD COLUMN     "tradeLicense" TEXT;

-- CreateTable
CREATE TABLE "PurchaseReturn" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "purchaseId" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "dueReduced" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "refundAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "refundMethod" "PaymentMethod",
    "reason" TEXT,
    "items" JSONB NOT NULL,
    "createdByMembershipId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PurchaseReturn_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PurchaseReturn_tenantId_purchaseId_createdAt_idx" ON "PurchaseReturn"("tenantId", "purchaseId", "createdAt");

-- CreateIndex
CREATE INDEX "PurchaseReturn_tenantId_createdAt_idx" ON "PurchaseReturn"("tenantId", "createdAt");

-- AddForeignKey
ALTER TABLE "PurchaseReturn" ADD CONSTRAINT "PurchaseReturn_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseReturn" ADD CONSTRAINT "PurchaseReturn_purchaseId_fkey" FOREIGN KEY ("purchaseId") REFERENCES "Purchase"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Phase 9: new purchase.return / purchase.pay permissions; grant to
-- operational system roles of EXISTING tenants (new tenants get them from
-- DEFAULT_ROLE_PERMISSIONS at provisioning). Idempotent.
INSERT INTO "Permission" ("id", "key", "description") VALUES
  (gen_random_uuid()::text, 'purchase.return', 'Return goods to suppliers'),
  (gen_random_uuid()::text, 'purchase.pay', 'Pay suppliers / record supplier payments')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "Role" r
CROSS JOIN "Permission" p
WHERE r."isSystem" = true
  AND (
    (p."key" = 'purchase.return' AND r."slug" IN ('manager', 'inventory_officer'))
    OR (p."key" = 'purchase.pay' AND r."slug" IN ('manager', 'accountant'))
    OR (p."key" = 'supplier.manage' AND r."slug" IN ('accountant'))
  )
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
