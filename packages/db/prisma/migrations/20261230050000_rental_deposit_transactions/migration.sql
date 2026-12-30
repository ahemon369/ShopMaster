-- Home Rent Step 7 (2026-12-30): security deposit refund/adjust/deduction ledger.
CREATE TYPE "RentalDepositTransactionType" AS ENUM ('REFUND', 'ADJUSTMENT', 'DEDUCTION', 'TRANSFER');

CREATE TABLE "RentalDepositTransaction" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "leaseId" TEXT NOT NULL,
    "type" "RentalDepositTransactionType" NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "method" "PaymentMethod" NOT NULL DEFAULT 'CASH',
    "rentInvoiceId" TEXT,
    "paymentId" TEXT,
    "reference" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "RentalDepositTransaction_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "Payment" ADD COLUMN "rentalDepositTransactionId" TEXT;
CREATE UNIQUE INDEX "RentalDepositTransaction_paymentId_key" ON "RentalDepositTransaction"("paymentId");
CREATE UNIQUE INDEX "Payment_rentalDepositTransactionId_key" ON "Payment"("rentalDepositTransactionId");
CREATE INDEX "RentalDepositTransaction_tenantId_leaseId_createdAt_idx" ON "RentalDepositTransaction"("tenantId", "leaseId", "createdAt");
CREATE INDEX "RentalDepositTransaction_tenantId_type_createdAt_idx" ON "RentalDepositTransaction"("tenantId", "type", "createdAt");
CREATE INDEX "RentalDepositTransaction_tenantId_rentInvoiceId_idx" ON "RentalDepositTransaction"("tenantId", "rentInvoiceId");
CREATE INDEX "Payment_tenantId_rentalDepositTransactionId_idx" ON "Payment"("tenantId", "rentalDepositTransactionId");

ALTER TABLE "RentalDepositTransaction" ADD CONSTRAINT "RentalDepositTransaction_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RentalDepositTransaction" ADD CONSTRAINT "RentalDepositTransaction_leaseId_fkey" FOREIGN KEY ("leaseId") REFERENCES "RentalLease"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RentalDepositTransaction" ADD CONSTRAINT "RentalDepositTransaction_rentInvoiceId_fkey" FOREIGN KEY ("rentInvoiceId") REFERENCES "RentInvoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "RentalDepositTransaction" ADD CONSTRAINT "RentalDepositTransaction_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_rentalDepositTransactionId_fkey" FOREIGN KEY ("rentalDepositTransactionId") REFERENCES "RentalDepositTransaction"("id") ON DELETE SET NULL ON UPDATE CASCADE;
