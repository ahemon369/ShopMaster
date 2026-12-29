-- Delivery management (Step 7): deliveries linked to sale / order
-- request / manual, rider assignment, COD collection (Payment rows
-- linked deliveryId; sale-applied part also saleId/customerId so due
-- collection counts once) and rider cash settlement (stamp only, no
-- Payment row). Sale.deliveryChargeAmount is the POS home-delivery
-- charge included in the sale total.
-- CreateEnum
CREATE TYPE "DeliveryStatus" AS ENUM ('PENDING', 'ASSIGNED', 'PICKED_UP', 'ON_THE_WAY', 'DELIVERED', 'FAILED', 'RETURNED', 'CANCELLED');

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "deliveryId" TEXT;

-- AlterTable
ALTER TABLE "Sale" ADD COLUMN     "deliveryChargeAmount" DECIMAL(14,2) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "Delivery" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "saleId" TEXT,
    "orderRequestId" TEXT,
    "customerId" TEXT,
    "riderEmployeeId" TEXT,
    "number" TEXT NOT NULL,
    "status" "DeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "customerName" TEXT NOT NULL,
    "customerPhone" TEXT,
    "address" TEXT NOT NULL,
    "area" TEXT,
    "city" TEXT,
    "itemsNote" TEXT,
    "deliveryCharge" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "codAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "codCollectedAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "codMethod" "PaymentMethod",
    "codCollectedAt" TIMESTAMP(3),
    "codSettledAt" TIMESTAMP(3),
    "codSettledByMembershipId" TEXT,
    "riderName" TEXT,
    "riderPhone" TEXT,
    "scheduledAt" TIMESTAMP(3),
    "timeSlot" TEXT,
    "note" TEXT,
    "proofNote" TEXT,
    "failureReason" TEXT,
    "assignedAt" TIMESTAMP(3),
    "pickedUpAt" TIMESTAMP(3),
    "onTheWayAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "returnedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "createdByMembershipId" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Delivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Delivery_tenantId_status_scheduledAt_idx" ON "Delivery"("tenantId", "status", "scheduledAt");

-- CreateIndex
CREATE INDEX "Delivery_tenantId_branchId_status_idx" ON "Delivery"("tenantId", "branchId", "status");

-- CreateIndex
CREATE INDEX "Delivery_tenantId_saleId_idx" ON "Delivery"("tenantId", "saleId");

-- CreateIndex
CREATE INDEX "Delivery_tenantId_orderRequestId_idx" ON "Delivery"("tenantId", "orderRequestId");

-- CreateIndex
CREATE INDEX "Delivery_tenantId_customerId_idx" ON "Delivery"("tenantId", "customerId");

-- CreateIndex
CREATE INDEX "Delivery_tenantId_customerPhone_idx" ON "Delivery"("tenantId", "customerPhone");

-- CreateIndex
CREATE INDEX "Delivery_tenantId_riderEmployeeId_status_idx" ON "Delivery"("tenantId", "riderEmployeeId", "status");

-- CreateIndex
CREATE INDEX "Delivery_tenantId_codSettledAt_idx" ON "Delivery"("tenantId", "codSettledAt");

-- CreateIndex
CREATE INDEX "Delivery_tenantId_deletedAt_idx" ON "Delivery"("tenantId", "deletedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Delivery_tenantId_number_key" ON "Delivery"("tenantId", "number");

-- CreateIndex
CREATE INDEX "Payment_tenantId_deliveryId_idx" ON "Payment"("tenantId", "deliveryId");

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "Delivery"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Delivery" ADD CONSTRAINT "Delivery_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Delivery" ADD CONSTRAINT "Delivery_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Delivery" ADD CONSTRAINT "Delivery_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Delivery" ADD CONSTRAINT "Delivery_orderRequestId_fkey" FOREIGN KEY ("orderRequestId") REFERENCES "OrderRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Delivery" ADD CONSTRAINT "Delivery_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Delivery" ADD CONSTRAINT "Delivery_riderEmployeeId_fkey" FOREIGN KEY ("riderEmployeeId") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Delivery" ADD CONSTRAINT "Delivery_createdByMembershipId_fkey" FOREIGN KEY ("createdByMembershipId") REFERENCES "Membership"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Delivery" ADD CONSTRAINT "Delivery_codSettledByMembershipId_fkey" FOREIGN KEY ("codSettledByMembershipId") REFERENCES "Membership"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Permission backfill for existing tenants (new tenants get these from
-- DEFAULT_ROLE_PERMISSIONS at provisioning). Idempotent.
INSERT INTO "Permission" ("id", "key") VALUES
    (gen_random_uuid()::text, 'delivery.view'),
    (gen_random_uuid()::text, 'delivery.manage'),
    (gen_random_uuid()::text, 'delivery.collect')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "Role" r
JOIN "Permission" p ON p."key" IN ('delivery.view', 'delivery.manage', 'delivery.collect')
WHERE r."isSystem" = true AND r."name" IN ('OWNER', 'ADMIN', 'MANAGER', 'CASHIER')
ON CONFLICT DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "Role" r
JOIN "Permission" p ON p."key" IN ('delivery.view', 'delivery.manage')
WHERE r."isSystem" = true AND r."name" = 'INVENTORY_OFFICER'
ON CONFLICT DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "Role" r
JOIN "Permission" p ON p."key" IN ('delivery.view', 'delivery.collect')
WHERE r."isSystem" = true AND r."name" = 'ACCOUNTANT'
ON CONFLICT DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "Role" r
JOIN "Permission" p ON p."key" = 'delivery.view'
WHERE r."isSystem" = true AND r."name" IN ('EMPLOYEE', 'VIEWER')
ON CONFLICT DO NOTHING;
