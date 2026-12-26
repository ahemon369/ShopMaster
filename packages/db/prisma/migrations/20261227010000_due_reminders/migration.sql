-- Baki (customer due) reminder log.
CREATE TABLE "DueReminderLog" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'WHATSAPP',
    "amountSnapshot" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "oldestInvoiceNo" TEXT,
    "sentByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DueReminderLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "DueReminderLog_tenantId_customerId_createdAt_idx" ON "DueReminderLog"("tenantId", "customerId", "createdAt");
CREATE INDEX "DueReminderLog_tenantId_createdAt_idx" ON "DueReminderLog"("tenantId", "createdAt");

ALTER TABLE "DueReminderLog" ADD CONSTRAINT "DueReminderLog_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DueReminderLog" ADD CONSTRAINT "DueReminderLog_customerId_fkey"
    FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
