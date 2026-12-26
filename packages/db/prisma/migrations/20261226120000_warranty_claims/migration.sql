-- Warranty claim tracking (electronics / mobile shop service claims).
CREATE TYPE "WarrantyClaimStatus" AS ENUM ('RECEIVED', 'IN_SERVICE', 'READY', 'DELIVERED', 'REJECTED');

CREATE TABLE "WarrantyClaim" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "branchId" TEXT,
    "serialUnitId" TEXT,
    "customerId" TEXT,
    "claimNo" TEXT NOT NULL,
    "productName" TEXT NOT NULL,
    "serialNo" TEXT,
    "customerName" TEXT NOT NULL,
    "customerPhone" TEXT,
    "issue" TEXT NOT NULL,
    "status" "WarrantyClaimStatus" NOT NULL DEFAULT 'RECEIVED',
    "inWarranty" BOOLEAN NOT NULL DEFAULT false,
    "warrantyExpiresAt" TIMESTAMP(3),
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expectedAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "resolutionNotes" TEXT,
    "serviceCost" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "createdByMembershipId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WarrantyClaim_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WarrantyClaim_tenantId_claimNo_key" ON "WarrantyClaim"("tenantId", "claimNo");
CREATE INDEX "WarrantyClaim_tenantId_status_receivedAt_idx" ON "WarrantyClaim"("tenantId", "status", "receivedAt");
CREATE INDEX "WarrantyClaim_tenantId_serialNo_idx" ON "WarrantyClaim"("tenantId", "serialNo");
CREATE INDEX "WarrantyClaim_tenantId_customerId_idx" ON "WarrantyClaim"("tenantId", "customerId");
CREATE INDEX "WarrantyClaim_tenantId_branchId_status_idx" ON "WarrantyClaim"("tenantId", "branchId", "status");

ALTER TABLE "WarrantyClaim" ADD CONSTRAINT "WarrantyClaim_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WarrantyClaim" ADD CONSTRAINT "WarrantyClaim_branchId_fkey"
    FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "WarrantyClaim" ADD CONSTRAINT "WarrantyClaim_serialUnitId_fkey"
    FOREIGN KEY ("serialUnitId") REFERENCES "SerialUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "WarrantyClaim" ADD CONSTRAINT "WarrantyClaim_customerId_fkey"
    FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
