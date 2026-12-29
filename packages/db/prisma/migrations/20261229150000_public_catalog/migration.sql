-- Public online catalog link (/shop/[catalogSlug]) + order-request inbox.
-- catalogSlug backfilled from the existing unique business slug; catalog
-- enabled by default, owner can disable/edit in Settings.
ALTER TABLE "Tenant" ADD COLUMN "catalogSlug" TEXT;
ALTER TABLE "Tenant" ADD COLUMN "catalogEnabled" BOOLEAN NOT NULL DEFAULT true;
UPDATE "Tenant" SET "catalogSlug" = "slug" WHERE "catalogSlug" IS NULL;
CREATE UNIQUE INDEX "Tenant_catalogSlug_key" ON "Tenant"("catalogSlug");

CREATE TYPE "OrderRequestStatus" AS ENUM ('NEW', 'CONTACTED', 'CONVERTED', 'CANCELLED');

CREATE TABLE "OrderRequest" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "status" "OrderRequestStatus" NOT NULL DEFAULT 'NEW',
    "customerName" TEXT NOT NULL,
    "customerPhone" TEXT NOT NULL,
    "note" TEXT,
    "totalAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "OrderRequest_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "OrderRequestItem" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "orderRequestId" TEXT NOT NULL,
    "productId" TEXT,
    "productName" TEXT NOT NULL,
    "unitPrice" DECIMAL(14,2) NOT NULL,
    "quantity" INTEGER NOT NULL,
    "lineTotal" DECIMAL(14,2) NOT NULL,
    CONSTRAINT "OrderRequestItem_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "OrderRequest_tenantId_number_key" ON "OrderRequest"("tenantId", "number");
CREATE INDEX "OrderRequest_tenantId_status_createdAt_idx" ON "OrderRequest"("tenantId", "status", "createdAt");
CREATE INDEX "OrderRequest_tenantId_customerPhone_idx" ON "OrderRequest"("tenantId", "customerPhone");
CREATE INDEX "OrderRequestItem_tenantId_orderRequestId_idx" ON "OrderRequestItem"("tenantId", "orderRequestId");
CREATE INDEX "OrderRequestItem_tenantId_productId_idx" ON "OrderRequestItem"("tenantId", "productId");

ALTER TABLE "OrderRequest" ADD CONSTRAINT "OrderRequest_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OrderRequestItem" ADD CONSTRAINT "OrderRequestItem_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OrderRequestItem" ADD CONSTRAINT "OrderRequestItem_orderRequestId_fkey"
    FOREIGN KEY ("orderRequestId") REFERENCES "OrderRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OrderRequestItem" ADD CONSTRAINT "OrderRequestItem_productId_fkey"
    FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Permission backfill for existing tenants. Idempotent.
INSERT INTO "Permission" ("id", "key") VALUES
    (gen_random_uuid()::text, 'catalog.view'),
    (gen_random_uuid()::text, 'catalog.manage')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "Role" r
JOIN "Permission" p ON p."key" IN ('catalog.view', 'catalog.manage')
WHERE r."isSystem" = true AND r."name" IN ('OWNER', 'ADMIN', 'MANAGER', 'CASHIER')
ON CONFLICT DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "Role" r
JOIN "Permission" p ON p."key" = 'catalog.view'
WHERE r."isSystem" = true AND r."name" IN ('EMPLOYEE', 'VIEWER')
ON CONFLICT DO NOTHING;
