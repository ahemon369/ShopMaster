-- Exchange / trade-in: customer gives an old product toward a new purchase.
-- Exchange value is payment-in-kind: Sale.exchangeAmount is included in
-- Sale.paidAmount (due computed after exchange) but is NOT a Payment row,
-- so cash collected / day-closing never count it as money received.
-- The used item optionally enters stock (+1, EXCHANGE_IN movement) as an
-- auto-created "(Used)" product (cost = exchange value) or a linked product.
-- Voiding the sale removes the unit (EXCHANGE_OUT, if still present) and
-- marks the SaleExchange REVERSED. Exchange value is capped at the sale
-- total server-side (422 above it; no customer-credit excess).
ALTER TYPE "StockMovementType" ADD VALUE 'EXCHANGE_IN';
ALTER TYPE "StockMovementType" ADD VALUE 'EXCHANGE_OUT';

ALTER TABLE "Sale" ADD COLUMN "exchangeAmount" DECIMAL(14,2) NOT NULL DEFAULT 0;

CREATE TYPE "SaleExchangeStatus" AS ENUM ('IN_STOCK', 'RECORD_ONLY', 'REVERSED');

CREATE TABLE "SaleExchange" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "customerId" TEXT,
    "productId" TEXT,
    "autoCreatedProduct" BOOLEAN NOT NULL DEFAULT false,
    "name" TEXT NOT NULL,
    "brand" TEXT,
    "model" TEXT,
    "imeiSerial" TEXT,
    "condition" TEXT,
    "exchangeValue" DECIMAL(14,2) NOT NULL,
    "addToStock" BOOLEAN NOT NULL DEFAULT true,
    "status" "SaleExchangeStatus" NOT NULL DEFAULT 'IN_STOCK',
    "createdByMembershipId" TEXT,
    "reversedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SaleExchange_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SaleExchange_tenantId_status_createdAt_idx" ON "SaleExchange"("tenantId", "status", "createdAt");
CREATE INDEX "SaleExchange_tenantId_saleId_idx" ON "SaleExchange"("tenantId", "saleId");
CREATE INDEX "SaleExchange_tenantId_branchId_status_idx" ON "SaleExchange"("tenantId", "branchId", "status");
CREATE INDEX "SaleExchange_tenantId_customerId_idx" ON "SaleExchange"("tenantId", "customerId");
CREATE INDEX "SaleExchange_tenantId_productId_idx" ON "SaleExchange"("tenantId", "productId");
CREATE INDEX "SaleExchange_tenantId_imeiSerial_idx" ON "SaleExchange"("tenantId", "imeiSerial");

ALTER TABLE "SaleExchange" ADD CONSTRAINT "SaleExchange_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SaleExchange" ADD CONSTRAINT "SaleExchange_saleId_fkey"
    FOREIGN KEY ("saleId") REFERENCES "Sale"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SaleExchange" ADD CONSTRAINT "SaleExchange_branchId_fkey"
    FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SaleExchange" ADD CONSTRAINT "SaleExchange_customerId_fkey"
    FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "SaleExchange" ADD CONSTRAINT "SaleExchange_productId_fkey"
    FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "SaleExchange" ADD CONSTRAINT "SaleExchange_createdByMembershipId_fkey"
    FOREIGN KEY ("createdByMembershipId") REFERENCES "Membership"("id") ON DELETE SET NULL ON UPDATE CASCADE;
