-- Phase 8 — inventory & product management: brands/variants/warehouses/
-- transfers/valuation/CSV. Variant-level stock rows, warehouse ledger
-- movements, wholesale prices, product images, SaleItem.priceType.
-- Generated via prisma migrate diff (live DB -> schema) because the
-- Phase 7 migration checksum drifted in the local VM DB and migrate dev
-- demanded a reset; SQL below is exactly what migrate dev would emit,
-- plus hand-written partial unique indexes + variant poisha backfill.

-- CreateEnum
CREATE TYPE "SalePriceType" AS ENUM ('RETAIL', 'WHOLESALE');

-- CreateEnum
CREATE TYPE "StockLocationType" AS ENUM ('BRANCH', 'WAREHOUSE');

-- CreateEnum
CREATE TYPE "StockTransferStatus" AS ENUM ('COMPLETED', 'CANCELLED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "StockMovementType" ADD VALUE 'STOCK_IN';
ALTER TYPE "StockMovementType" ADD VALUE 'STOCK_OUT';

-- DropIndex
DROP INDEX "BranchStock_branchId_productId_key";

-- DropIndex
DROP INDEX "WarehouseStock_warehouseId_productId_key";

-- AlterTable
ALTER TABLE "BranchStock" ADD COLUMN     "variantId" TEXT;

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "imageUrl" TEXT,
ADD COLUMN     "images" JSONB,
ADD COLUMN     "wholesalePricePoisha" INTEGER;

-- AlterTable
ALTER TABLE "ProductVariant" ADD COLUMN     "costPricePoisha" INTEGER,
ADD COLUMN     "salePricePoisha" INTEGER,
ADD COLUMN     "wholesalePrice" DECIMAL(14,2),
ADD COLUMN     "wholesalePricePoisha" INTEGER;

-- AlterTable
ALTER TABLE "SaleItem" ADD COLUMN     "priceType" "SalePriceType" NOT NULL DEFAULT 'RETAIL';

-- AlterTable
ALTER TABLE "StockMovement" ADD COLUMN     "variantId" TEXT,
ADD COLUMN     "warehouseId" TEXT,
ALTER COLUMN "branchId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "WarehouseStock" ADD COLUMN     "variantId" TEXT;

-- CreateTable
CREATE TABLE "StockTransfer" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "fromType" "StockLocationType" NOT NULL,
    "fromId" TEXT NOT NULL,
    "toType" "StockLocationType" NOT NULL,
    "toId" TEXT NOT NULL,
    "status" "StockTransferStatus" NOT NULL DEFAULT 'COMPLETED',
    "note" TEXT,
    "createdByMembershipId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StockTransfer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockTransferItem" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "transferId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "variantId" TEXT,
    "quantity" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockTransferItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StockTransfer_tenantId_createdAt_idx" ON "StockTransfer"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "StockTransfer_tenantId_fromType_fromId_idx" ON "StockTransfer"("tenantId", "fromType", "fromId");

-- CreateIndex
CREATE INDEX "StockTransfer_tenantId_toType_toId_idx" ON "StockTransfer"("tenantId", "toType", "toId");

-- CreateIndex
CREATE INDEX "StockTransferItem_tenantId_transferId_idx" ON "StockTransferItem"("tenantId", "transferId");

-- CreateIndex
CREATE INDEX "StockTransferItem_tenantId_productId_idx" ON "StockTransferItem"("tenantId", "productId");

-- CreateIndex
CREATE INDEX "BranchStock_branchId_productId_variantId_idx" ON "BranchStock"("branchId", "productId", "variantId");

-- CreateIndex
CREATE INDEX "BranchStock_tenantId_variantId_idx" ON "BranchStock"("tenantId", "variantId");

-- CreateIndex
CREATE INDEX "StockMovement_tenantId_warehouseId_productId_createdAt_idx" ON "StockMovement"("tenantId", "warehouseId", "productId", "createdAt");

-- CreateIndex
CREATE INDEX "StockMovement_tenantId_variantId_createdAt_idx" ON "StockMovement"("tenantId", "variantId", "createdAt");

-- CreateIndex
CREATE INDEX "WarehouseStock_warehouseId_productId_variantId_idx" ON "WarehouseStock"("warehouseId", "productId", "variantId");

-- CreateIndex
CREATE INDEX "WarehouseStock_tenantId_variantId_idx" ON "WarehouseStock"("tenantId", "variantId");

-- AddForeignKey
ALTER TABLE "BranchStock" ADD CONSTRAINT "BranchStock_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WarehouseStock" ADD CONSTRAINT "WarehouseStock_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockTransfer" ADD CONSTRAINT "StockTransfer_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockTransferItem" ADD CONSTRAINT "StockTransferItem_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockTransferItem" ADD CONSTRAINT "StockTransferItem_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "StockTransfer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockTransferItem" ADD CONSTRAINT "StockTransferItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockTransferItem" ADD CONSTRAINT "StockTransferItem_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Partial unique indexes: a plain UNIQUE(branchId, productId, variantId)
-- cannot prevent duplicate product-level rows because Postgres treats NULL
-- variantId values as distinct. Split uniqueness by null-ness instead.
CREATE UNIQUE INDEX "BranchStock_branch_product_null_variant_key"
  ON "BranchStock"("branchId", "productId") WHERE "variantId" IS NULL;
CREATE UNIQUE INDEX "BranchStock_branch_product_variant_key"
  ON "BranchStock"("branchId", "productId", "variantId") WHERE "variantId" IS NOT NULL;
CREATE UNIQUE INDEX "WarehouseStock_warehouse_product_null_variant_key"
  ON "WarehouseStock"("warehouseId", "productId") WHERE "variantId" IS NULL;
CREATE UNIQUE INDEX "WarehouseStock_warehouse_product_variant_key"
  ON "WarehouseStock"("warehouseId", "productId", "variantId") WHERE "variantId" IS NOT NULL;

-- Backfill exact poisha overrides from the legacy Decimal variant prices.
UPDATE "ProductVariant"
SET "salePricePoisha" = ROUND("salePrice" * 100)::int
WHERE "salePrice" IS NOT NULL AND "salePricePoisha" IS NULL;
UPDATE "ProductVariant"
SET "costPricePoisha" = ROUND("costPrice" * 100)::int
WHERE "costPrice" IS NOT NULL AND "costPricePoisha" IS NULL;
