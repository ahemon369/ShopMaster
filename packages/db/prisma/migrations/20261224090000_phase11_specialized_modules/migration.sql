-- CreateEnum
CREATE TYPE "SerialUnitStatus" AS ENUM ('IN_STOCK', 'SOLD', 'RETURNED', 'DAMAGED', 'CLAIMED');

-- CreateEnum
CREATE TYPE "RestaurantTableStatus" AS ENUM ('AVAILABLE', 'OCCUPIED', 'RESERVED');

-- CreateEnum
CREATE TYPE "RestaurantOrderType" AS ENUM ('DINE_IN', 'TAKEAWAY');

-- CreateEnum
CREATE TYPE "RestaurantOrderStatus" AS ENUM ('OPEN', 'PREPARING', 'READY', 'SERVED', 'BILLED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "RestaurantOrderItemStatus" AS ENUM ('PENDING', 'PREPARING', 'READY', 'SERVED', 'CANCELLED');

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "baseUnitCode" TEXT,
ADD COLUMN     "displayUnitCode" TEXT,
ADD COLUMN     "dosageForm" TEXT,
ADD COLUMN     "genericName" TEXT,
ADD COLUMN     "isMenuItem" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "menuAvailable" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "sellByWeight" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "strength" TEXT,
ADD COLUMN     "trackBatchExpiry" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "trackSerial" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "warrantyMonths" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "PurchaseItem" ADD COLUMN     "displayQuantity" DECIMAL(14,4),
ADD COLUMN     "displayUnit" TEXT;

-- AlterTable
ALTER TABLE "SaleItem" ADD COLUMN     "batchAllocations" JSONB,
ADD COLUMN     "costTotalPoisha" INTEGER,
ADD COLUMN     "displayQuantity" DECIMAL(14,4),
ADD COLUMN     "displayUnit" TEXT,
ADD COLUMN     "serialNos" JSONB;

-- AlterTable
ALTER TABLE "StockMovement" ADD COLUMN     "batchId" TEXT;

-- AlterTable
ALTER TABLE "Unit" ADD COLUMN     "baseUnitId" TEXT,
ADD COLUMN     "factorToBase" DECIMAL(14,4);

-- CreateTable
CREATE TABLE "StockBatch" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "variantId" TEXT,
    "branchId" TEXT,
    "warehouseId" TEXT,
    "batchNo" TEXT NOT NULL,
    "expiryDate" TIMESTAMP(3),
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "costPrice" DECIMAL(14,2),
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StockBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SerialUnit" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "variantId" TEXT,
    "branchId" TEXT,
    "warehouseId" TEXT,
    "serialNo" TEXT NOT NULL,
    "status" "SerialUnitStatus" NOT NULL DEFAULT 'IN_STOCK',
    "purchaseId" TEXT,
    "saleId" TEXT,
    "saleItemId" TEXT,
    "warrantyMonths" INTEGER NOT NULL DEFAULT 0,
    "warrantyExpiresAt" TIMESTAMP(3),
    "soldAt" TIMESTAMP(3),
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SerialUnit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RestaurantTable" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "seats" INTEGER NOT NULL DEFAULT 4,
    "status" "RestaurantTableStatus" NOT NULL DEFAULT 'AVAILABLE',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RestaurantTable_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RestaurantOrder" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "tableId" TEXT,
    "type" "RestaurantOrderType" NOT NULL,
    "status" "RestaurantOrderStatus" NOT NULL DEFAULT 'OPEN',
    "customerName" TEXT,
    "customerPhone" TEXT,
    "customerId" TEXT,
    "note" TEXT,
    "saleId" TEXT,
    "openedByMembershipId" TEXT,
    "billedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RestaurantOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RestaurantOrderItem" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "variantId" TEXT,
    "productName" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "unitPrice" DECIMAL(14,2) NOT NULL,
    "note" TEXT,
    "station" TEXT,
    "status" "RestaurantOrderItemStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RestaurantOrderItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StockBatch_tenantId_productId_expiryDate_idx" ON "StockBatch"("tenantId", "productId", "expiryDate");

-- CreateIndex
CREATE INDEX "StockBatch_tenantId_branchId_expiryDate_idx" ON "StockBatch"("tenantId", "branchId", "expiryDate");

-- CreateIndex
CREATE INDEX "StockBatch_tenantId_warehouseId_expiryDate_idx" ON "StockBatch"("tenantId", "warehouseId", "expiryDate");

-- CreateIndex
CREATE INDEX "StockBatch_tenantId_expiryDate_idx" ON "StockBatch"("tenantId", "expiryDate");

-- CreateIndex
CREATE INDEX "SerialUnit_tenantId_productId_status_idx" ON "SerialUnit"("tenantId", "productId", "status");

-- CreateIndex
CREATE INDEX "SerialUnit_tenantId_branchId_status_idx" ON "SerialUnit"("tenantId", "branchId", "status");

-- CreateIndex
CREATE INDEX "SerialUnit_tenantId_saleId_idx" ON "SerialUnit"("tenantId", "saleId");

-- CreateIndex
CREATE UNIQUE INDEX "SerialUnit_tenantId_serialNo_key" ON "SerialUnit"("tenantId", "serialNo");

-- CreateIndex
CREATE INDEX "RestaurantTable_tenantId_branchId_status_idx" ON "RestaurantTable"("tenantId", "branchId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "RestaurantTable_tenantId_branchId_code_key" ON "RestaurantTable"("tenantId", "branchId", "code");

-- CreateIndex
CREATE INDEX "RestaurantOrder_tenantId_branchId_status_createdAt_idx" ON "RestaurantOrder"("tenantId", "branchId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "RestaurantOrder_tenantId_tableId_status_idx" ON "RestaurantOrder"("tenantId", "tableId", "status");

-- CreateIndex
CREATE INDEX "RestaurantOrder_tenantId_saleId_idx" ON "RestaurantOrder"("tenantId", "saleId");

-- CreateIndex
CREATE INDEX "RestaurantOrderItem_tenantId_orderId_status_idx" ON "RestaurantOrderItem"("tenantId", "orderId", "status");

-- CreateIndex
CREATE INDEX "RestaurantOrderItem_tenantId_status_createdAt_idx" ON "RestaurantOrderItem"("tenantId", "status", "createdAt");

-- AddForeignKey
ALTER TABLE "Unit" ADD CONSTRAINT "Unit_baseUnitId_fkey" FOREIGN KEY ("baseUnitId") REFERENCES "Unit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockBatch" ADD CONSTRAINT "StockBatch_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockBatch" ADD CONSTRAINT "StockBatch_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockBatch" ADD CONSTRAINT "StockBatch_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockBatch" ADD CONSTRAINT "StockBatch_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockBatch" ADD CONSTRAINT "StockBatch_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SerialUnit" ADD CONSTRAINT "SerialUnit_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SerialUnit" ADD CONSTRAINT "SerialUnit_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SerialUnit" ADD CONSTRAINT "SerialUnit_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SerialUnit" ADD CONSTRAINT "SerialUnit_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SerialUnit" ADD CONSTRAINT "SerialUnit_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RestaurantTable" ADD CONSTRAINT "RestaurantTable_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RestaurantTable" ADD CONSTRAINT "RestaurantTable_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RestaurantOrder" ADD CONSTRAINT "RestaurantOrder_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RestaurantOrder" ADD CONSTRAINT "RestaurantOrder_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RestaurantOrder" ADD CONSTRAINT "RestaurantOrder_tableId_fkey" FOREIGN KEY ("tableId") REFERENCES "RestaurantTable"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RestaurantOrderItem" ADD CONSTRAINT "RestaurantOrderItem_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RestaurantOrderItem" ADD CONSTRAINT "RestaurantOrderItem_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "RestaurantOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RestaurantOrderItem" ADD CONSTRAINT "RestaurantOrderItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RestaurantOrderItem" ADD CONSTRAINT "RestaurantOrderItem_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Phase 11 restaurant permission catalog + grants for existing tenants.
INSERT INTO "Permission" ("id", "key", "description") VALUES
  (gen_random_uuid()::text, 'restaurant.view', 'View restaurant tables/orders/kitchen'),
  (gen_random_uuid()::text, 'restaurant.manage', 'Manage restaurant tables/menu'),
  (gen_random_uuid()::text, 'restaurant.order', 'Create and update restaurant orders'),
  (gen_random_uuid()::text, 'restaurant.kitchen', 'Advance kitchen order items'),
  (gen_random_uuid()::text, 'restaurant.bill', 'Bill restaurant orders into sales')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id" FROM "Role" r CROSS JOIN "Permission" p
WHERE r."isSystem" = true AND r."slug" IN ('owner', 'admin', 'manager')
  AND p."key" IN ('restaurant.view','restaurant.manage','restaurant.order','restaurant.kitchen','restaurant.bill')
ON CONFLICT ("roleId", "permissionId") DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id" FROM "Role" r CROSS JOIN "Permission" p
WHERE r."isSystem" = true AND r."slug" = 'cashier'
  AND p."key" IN ('restaurant.view','restaurant.order','restaurant.bill')
ON CONFLICT ("roleId", "permissionId") DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id" FROM "Role" r CROSS JOIN "Permission" p
WHERE r."isSystem" = true AND r."slug" = 'employee'
  AND p."key" IN ('restaurant.view','restaurant.kitchen','restaurant.order')
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
