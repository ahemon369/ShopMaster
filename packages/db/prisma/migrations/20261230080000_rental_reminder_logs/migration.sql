-- Home Rent Step 10 (2026-12-30): bulk WhatsApp rent-due reminder log.
-- One row per lease marked reminded; sending is owner one-tap wa.me.
CREATE TABLE "RentalReminderLog" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "leaseId" TEXT NOT NULL,
    "rentalTenantId" TEXT NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'WHATSAPP',
    "amountSnapshot" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "invoiceNumbers" TEXT,
    "sentByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RentalReminderLog_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "RentalReminderLog_tenantId_leaseId_createdAt_idx" ON "RentalReminderLog"("tenantId", "leaseId", "createdAt");
CREATE INDEX "RentalReminderLog_tenantId_rentalTenantId_createdAt_idx" ON "RentalReminderLog"("tenantId", "rentalTenantId", "createdAt");
CREATE INDEX "RentalReminderLog_tenantId_createdAt_idx" ON "RentalReminderLog"("tenantId", "createdAt");
ALTER TABLE "RentalReminderLog" ADD CONSTRAINT "RentalReminderLog_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RentalReminderLog" ADD CONSTRAINT "RentalReminderLog_leaseId_fkey" FOREIGN KEY ("leaseId") REFERENCES "RentalLease"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RentalReminderLog" ADD CONSTRAINT "RentalReminderLog_rentalTenantId_fkey" FOREIGN KEY ("rentalTenantId") REFERENCES "RentalTenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
