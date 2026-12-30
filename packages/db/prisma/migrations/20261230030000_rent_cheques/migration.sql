-- Home Rent Step 4 (2026-12-30): post-dated cheque tracking.
CREATE TYPE "RentChequeStatus" AS ENUM ('PENDING', 'DEPOSITED', 'CLEARED', 'BOUNCED', 'CANCELLED');

CREATE TABLE "RentCheque" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "rentalTenantId" TEXT,
    "leaseId" TEXT,
    "rentInvoiceId" TEXT,
    "bankName" TEXT NOT NULL,
    "chequeNo" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "dueDate" DATE NOT NULL,
    "status" "RentChequeStatus" NOT NULL DEFAULT 'PENDING',
    "depositedAt" TIMESTAMP(3),
    "clearedAt" TIMESTAMP(3),
    "bouncedAt" TIMESTAMP(3),
    "paymentId" TEXT,
    "note" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "RentCheque_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "RentCheque_paymentId_key" ON "RentCheque"("paymentId");
CREATE INDEX "RentCheque_tenantId_status_dueDate_idx" ON "RentCheque"("tenantId", "status", "dueDate");
CREATE INDEX "RentCheque_tenantId_rentalTenantId_deletedAt_idx" ON "RentCheque"("tenantId", "rentalTenantId", "deletedAt");
CREATE INDEX "RentCheque_tenantId_leaseId_deletedAt_idx" ON "RentCheque"("tenantId", "leaseId", "deletedAt");
CREATE INDEX "RentCheque_tenantId_rentInvoiceId_idx" ON "RentCheque"("tenantId", "rentInvoiceId");
CREATE INDEX "RentCheque_tenantId_deletedAt_idx" ON "RentCheque"("tenantId", "deletedAt");
ALTER TABLE "RentCheque" ADD CONSTRAINT "RentCheque_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RentCheque" ADD CONSTRAINT "RentCheque_rentalTenantId_fkey" FOREIGN KEY ("rentalTenantId") REFERENCES "RentalTenant"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "RentCheque" ADD CONSTRAINT "RentCheque_leaseId_fkey" FOREIGN KEY ("leaseId") REFERENCES "RentalLease"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "RentCheque" ADD CONSTRAINT "RentCheque_rentInvoiceId_fkey" FOREIGN KEY ("rentInvoiceId") REFERENCES "RentInvoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "RentCheque" ADD CONSTRAINT "RentCheque_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
