-- Phase 13: notification center (severity/entity/dedupe/preferences)
-- + report.view permission backfill for existing tenants.

CREATE TYPE "NotificationSeverity" AS ENUM ('INFO', 'WARNING', 'CRITICAL');

ALTER TABLE "Notification"
  ADD COLUMN "severity" "NotificationSeverity" NOT NULL DEFAULT 'INFO',
  ADD COLUMN "entityType" TEXT,
  ADD COLUMN "entityId" TEXT,
  ADD COLUMN "dedupeKey" TEXT,
  ADD COLUMN "recipientKey" TEXT NOT NULL DEFAULT 'tenant';

-- Backfill recipient scope for existing user-targeted rows.
UPDATE "Notification" SET "recipientKey" = "userId" WHERE "userId" IS NOT NULL;

CREATE UNIQUE INDEX "Notification_tenantId_recipientKey_dedupeKey_key"
  ON "Notification"("tenantId", "recipientKey", "dedupeKey");
CREATE INDEX "Notification_tenantId_severity_status_createdAt_idx"
  ON "Notification"("tenantId", "severity", "status", "createdAt");

CREATE TABLE "NotificationPreference" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "userId" TEXT,
  "recipientKey" TEXT NOT NULL DEFAULT 'tenant',
  "type" TEXT NOT NULL,
  "inAppEnabled" BOOLEAN NOT NULL DEFAULT true,
  "emailEnabled" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "NotificationPreference_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "NotificationPreference_tenantId_recipientKey_type_key"
  ON "NotificationPreference"("tenantId", "recipientKey", "type");
CREATE INDEX "NotificationPreference_tenantId_userId_idx"
  ON "NotificationPreference"("tenantId", "userId");
ALTER TABLE "NotificationPreference"
  ADD CONSTRAINT "NotificationPreference_tenantId_fkey"
  FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "NotificationPreference"
  ADD CONSTRAINT "NotificationPreference_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- report.view for existing tenants (new tenants get it from
-- DEFAULT_ROLE_PERMISSIONS at provisioning). Cashier/employee excluded.
INSERT INTO "Permission" ("id", "key", "description")
VALUES (gen_random_uuid()::text, 'report.view', 'View business reports and exports')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "Role" r
CROSS JOIN "Permission" p
WHERE p."key" = 'report.view'
  AND r."isSystem" = true
  AND r."slug" IN ('owner', 'admin', 'manager', 'accountant', 'viewer')
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
