-- Delivery challan / delivery note: goods-out document, optionally linked
-- to a Sale. Document only: no money/stock movement. CH-000001 per tenant.
CREATE TYPE "ChallanStatus" AS ENUM ('DRAFT', 'DISPATCHED', 'DELIVERED', 'RETURNED', 'CANCELLED');

CREATE TABLE "DeliveryChallan" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "customerId" TEXT,
    "customerName" TEXT,
    "customerPhone" TEXT,
    "saleId" TEXT,
    "number" TEXT NOT NULL,
    "status" "ChallanStatus" NOT NULL DEFAULT 'DRAFT',
    "deliveryAddress" TEXT,
    "vehicle" TEXT,
    "driverName" TEXT,
    "driverPhone" TEXT,
    "note" TEXT,
    "dispatchedAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "returnedAt" TIMESTAMP(3),
    "receivedBy" TEXT,
    "createdByMembershipId" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeliveryChallan_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "DeliveryChallanItem" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "challanId" TEXT NOT NULL,
    "productId" TEXT,
    "variantId" TEXT,
    "name" TEXT NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "unitLabel" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeliveryChallanItem_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DeliveryChallan_tenantId_number_key" ON "DeliveryChallan"("tenantId", "number");
CREATE INDEX "DeliveryChallan_tenantId_status_createdAt_idx" ON "DeliveryChallan"("tenantId", "status", "createdAt");
CREATE INDEX "DeliveryChallan_tenantId_branchId_createdAt_idx" ON "DeliveryChallan"("tenantId", "branchId", "createdAt");
CREATE INDEX "DeliveryChallan_tenantId_customerId_idx" ON "DeliveryChallan"("tenantId", "customerId");
CREATE INDEX "DeliveryChallan_tenantId_saleId_idx" ON "DeliveryChallan"("tenantId", "saleId");
CREATE INDEX "DeliveryChallan_tenantId_deletedAt_idx" ON "DeliveryChallan"("tenantId", "deletedAt");
CREATE INDEX "DeliveryChallanItem_tenantId_challanId_idx" ON "DeliveryChallanItem"("tenantId", "challanId");
CREATE INDEX "DeliveryChallanItem_tenantId_productId_idx" ON "DeliveryChallanItem"("tenantId", "productId");

ALTER TABLE "DeliveryChallan" ADD CONSTRAINT "DeliveryChallan_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DeliveryChallan" ADD CONSTRAINT "DeliveryChallan_branchId_fkey"
    FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DeliveryChallan" ADD CONSTRAINT "DeliveryChallan_customerId_fkey"
    FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "DeliveryChallan" ADD CONSTRAINT "DeliveryChallan_saleId_fkey"
    FOREIGN KEY ("saleId") REFERENCES "Sale"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "DeliveryChallan" ADD CONSTRAINT "DeliveryChallan_createdByMembershipId_fkey"
    FOREIGN KEY ("createdByMembershipId") REFERENCES "Membership"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "DeliveryChallanItem" ADD CONSTRAINT "DeliveryChallanItem_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DeliveryChallanItem" ADD CONSTRAINT "DeliveryChallanItem_challanId_fkey"
    FOREIGN KEY ("challanId") REFERENCES "DeliveryChallan"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DeliveryChallanItem" ADD CONSTRAINT "DeliveryChallanItem_productId_fkey"
    FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "DeliveryChallanItem" ADD CONSTRAINT "DeliveryChallanItem_variantId_fkey"
    FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;
