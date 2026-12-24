-- Phase 6: grant dashboard.view to operational system roles of EXISTING
-- tenants (new tenants get it from DEFAULT_ROLE_PERMISSIONS at provisioning).
-- Data-only migration; no schema change. Idempotent.
INSERT INTO "Permission" ("id", "key", "description")
VALUES (gen_random_uuid()::text, 'dashboard.view', 'View dashboard analytics')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "Role" r
CROSS JOIN "Permission" p
WHERE p."key" = 'dashboard.view'
  AND r."isSystem" = true
  AND r."slug" IN ('manager', 'cashier', 'inventory_officer', 'accountant', 'viewer')
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
