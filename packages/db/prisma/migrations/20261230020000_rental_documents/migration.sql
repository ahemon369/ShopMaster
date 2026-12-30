-- Home Rent Step 3 (2026-12-30): tenant document upload.
-- Qatar ID copy / signed contract scan / cheque copy stored in R2 via
-- the rental-doc presigned upload; only URL/key metadata lives here.
-- Links to rental tenant / lease / property are optional individually
-- (API requires at least one).

-- CreateEnum
CREATE TYPE "RentalDocumentType" AS ENUM ('QATAR_ID', 'CONTRACT', 'CHEQUE', 'OTHER');

-- CreateTable
CREATE TABLE "RentalDocument" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "rentalTenantId" TEXT,
    "leaseId" TEXT,
    "propertyId" TEXT,
    "type" "RentalDocumentType" NOT NULL DEFAULT 'OTHER',
    "name" TEXT NOT NULL,
    "fileUrl" TEXT NOT NULL,
    "fileKey" TEXT,
    "contentType" TEXT,
    "sizeBytes" INTEGER,
    "note" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RentalDocument_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RentalDocument_tenantId_rentalTenantId_deletedAt_idx" ON "RentalDocument"("tenantId", "rentalTenantId", "deletedAt");

-- CreateIndex
CREATE INDEX "RentalDocument_tenantId_leaseId_deletedAt_idx" ON "RentalDocument"("tenantId", "leaseId", "deletedAt");

-- CreateIndex
CREATE INDEX "RentalDocument_tenantId_propertyId_deletedAt_idx" ON "RentalDocument"("tenantId", "propertyId", "deletedAt");

-- CreateIndex
CREATE INDEX "RentalDocument_tenantId_type_deletedAt_idx" ON "RentalDocument"("tenantId", "type", "deletedAt");

-- AddForeignKey
ALTER TABLE "RentalDocument" ADD CONSTRAINT "RentalDocument_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentalDocument" ADD CONSTRAINT "RentalDocument_rentalTenantId_fkey" FOREIGN KEY ("rentalTenantId") REFERENCES "RentalTenant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentalDocument" ADD CONSTRAINT "RentalDocument_leaseId_fkey" FOREIGN KEY ("leaseId") REFERENCES "RentalLease"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentalDocument" ADD CONSTRAINT "RentalDocument_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "RentalProperty"("id") ON DELETE SET NULL ON UPDATE CASCADE;
