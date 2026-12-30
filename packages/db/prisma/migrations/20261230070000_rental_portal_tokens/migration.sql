-- Home Rent Step 9 (2026-12-30): tenant portal link token per lease.
-- Only the SHA-256 hash of the raw token is stored.
CREATE TABLE "RentalPortalToken" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "leaseId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "RentalPortalToken_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "RentalPortalToken_leaseId_key" ON "RentalPortalToken"("leaseId");
CREATE UNIQUE INDEX "RentalPortalToken_tokenHash_key" ON "RentalPortalToken"("tokenHash");
CREATE INDEX "RentalPortalToken_tenantId_revokedAt_idx" ON "RentalPortalToken"("tenantId", "revokedAt");
ALTER TABLE "RentalPortalToken" ADD CONSTRAINT "RentalPortalToken_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RentalPortalToken" ADD CONSTRAINT "RentalPortalToken_leaseId_fkey" FOREIGN KEY ("leaseId") REFERENCES "RentalLease"("id") ON DELETE CASCADE ON UPDATE CASCADE;
