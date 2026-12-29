-- Repair / service job cards: JC-000001 per tenant, lifecycle
-- RECEIVED->DIAGNOSING->REPAIRING->READY->DELIVERED / CANCELLED.
-- Advance + delivery money are Payment rows linked via serviceJobId
-- (IN; cancel refund OUT) so day-closing cash/mobile totals reconcile.
CREATE TYPE "ServiceJobStatus" AS ENUM ('RECEIVED', 'DIAGNOSING', 'REPAIRING', 'READY', 'DELIVERED', 'CANCELLED');

CREATE TABLE "ServiceJob" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "customerId" TEXT,
    "technicianId" TEXT,
    "number" TEXT NOT NULL,
    "status" "ServiceJobStatus" NOT NULL DEFAULT 'RECEIVED',
    "customerName" TEXT NOT NULL,
    "customerPhone" TEXT,
    "device" TEXT NOT NULL,
    "brand" TEXT,
    "model" TEXT,
    "imeiSerial" TEXT,
    "problem" TEXT NOT NULL,
    "accessories" TEXT,
    "diagnosis" TEXT,
    "estimatedCost" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "finalCost" DECIMAL(14,2),
    "partsCost" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "paidAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "promisedAt" TIMESTAMP(3),
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "readyAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "deliveredTo" TEXT,
    "note" TEXT,
    "createdByMembershipId" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ServiceJob_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "Payment" ADD COLUMN "serviceJobId" TEXT;

CREATE UNIQUE INDEX "ServiceJob_tenantId_number_key" ON "ServiceJob"("tenantId", "number");
CREATE INDEX "ServiceJob_tenantId_status_receivedAt_idx" ON "ServiceJob"("tenantId", "status", "receivedAt");
CREATE INDEX "ServiceJob_tenantId_branchId_status_idx" ON "ServiceJob"("tenantId", "branchId", "status");
CREATE INDEX "ServiceJob_tenantId_customerPhone_idx" ON "ServiceJob"("tenantId", "customerPhone");
CREATE INDEX "ServiceJob_tenantId_customerId_idx" ON "ServiceJob"("tenantId", "customerId");
CREATE INDEX "ServiceJob_tenantId_technicianId_idx" ON "ServiceJob"("tenantId", "technicianId");
CREATE INDEX "ServiceJob_tenantId_promisedAt_idx" ON "ServiceJob"("tenantId", "promisedAt");
CREATE INDEX "ServiceJob_tenantId_deletedAt_idx" ON "ServiceJob"("tenantId", "deletedAt");
CREATE INDEX "Payment_tenantId_serviceJobId_idx" ON "Payment"("tenantId", "serviceJobId");

ALTER TABLE "ServiceJob" ADD CONSTRAINT "ServiceJob_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ServiceJob" ADD CONSTRAINT "ServiceJob_branchId_fkey"
    FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ServiceJob" ADD CONSTRAINT "ServiceJob_customerId_fkey"
    FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ServiceJob" ADD CONSTRAINT "ServiceJob_technicianId_fkey"
    FOREIGN KEY ("technicianId") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ServiceJob" ADD CONSTRAINT "ServiceJob_createdByMembershipId_fkey"
    FOREIGN KEY ("createdByMembershipId") REFERENCES "Membership"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_serviceJobId_fkey"
    FOREIGN KEY ("serviceJobId") REFERENCES "ServiceJob"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Permission backfill for existing tenants (new tenants get these from
-- DEFAULT_ROLE_PERMISSIONS at provisioning). Idempotent.
INSERT INTO "Permission" ("id", "key") VALUES
    (gen_random_uuid()::text, 'service.view'),
    (gen_random_uuid()::text, 'service.manage'),
    (gen_random_uuid()::text, 'service.pay')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "Role" r
JOIN "Permission" p ON p."key" IN ('service.view', 'service.manage', 'service.pay')
WHERE r."isSystem" = true AND r."name" IN ('OWNER', 'ADMIN', 'MANAGER', 'CASHIER')
ON CONFLICT DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "Role" r
JOIN "Permission" p ON p."key" IN ('service.view', 'service.manage')
WHERE r."isSystem" = true AND r."name" = 'INVENTORY_OFFICER'
ON CONFLICT DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "Role" r
JOIN "Permission" p ON p."key" IN ('service.view', 'service.pay')
WHERE r."isSystem" = true AND r."name" = 'ACCOUNTANT'
ON CONFLICT DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "Role" r
JOIN "Permission" p ON p."key" = 'service.view'
WHERE r."isSystem" = true AND r."name" IN ('EMPLOYEE', 'VIEWER')
ON CONFLICT DO NOTHING;
