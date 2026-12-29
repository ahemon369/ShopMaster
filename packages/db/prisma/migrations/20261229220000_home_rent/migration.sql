-- Home Rent plan (2026-12-29): properties/units/rental tenants/leases,
-- monthly rent invoices + utility charges, maintenance linked to Expense.
-- Rent collection = Payment IN with rentInvoiceId only (collected stays
-- sale/baki money; day-closing otherCashIn + P&L other income see it).

-- CreateEnum
CREATE TYPE "RentalUnitStatus" AS ENUM ('VACANT', 'OCCUPIED', 'MAINTENANCE');

-- CreateEnum
CREATE TYPE "RentalLeaseStatus" AS ENUM ('ACTIVE', 'ENDED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "RentInvoiceStatus" AS ENUM ('UNPAID', 'PARTIAL', 'PAID', 'VOID');

-- CreateEnum
CREATE TYPE "RentChargeType" AS ENUM ('GAS', 'WATER', 'ELECTRICITY', 'OTHER');

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "rentInvoiceId" TEXT;

-- CreateTable
CREATE TABLE "RentalProperty" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "branchId" TEXT,
    "name" TEXT NOT NULL,
    "address" TEXT,
    "note" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RentalProperty_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RentalUnit" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "floor" TEXT,
    "monthlyRent" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "status" "RentalUnitStatus" NOT NULL DEFAULT 'VACANT',
    "note" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RentalUnit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RentalTenant" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "nid" TEXT,
    "address" TEXT,
    "note" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RentalTenant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RentalLease" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "rentalTenantId" TEXT NOT NULL,
    "startDate" DATE NOT NULL,
    "endDate" DATE,
    "monthlyRent" DECIMAL(14,2) NOT NULL,
    "dueDay" INTEGER NOT NULL DEFAULT 5,
    "advanceAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "securityDepositAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "status" "RentalLeaseStatus" NOT NULL DEFAULT 'ACTIVE',
    "endedAt" TIMESTAMP(3),
    "note" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RentalLease_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RentInvoice" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "leaseId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "periodYear" INTEGER NOT NULL,
    "periodMonth" INTEGER NOT NULL,
    "dueDate" DATE NOT NULL,
    "rentAmount" DECIMAL(14,2) NOT NULL,
    "utilityAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "totalAmount" DECIMAL(14,2) NOT NULL,
    "paidAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "dueAmount" DECIMAL(14,2) NOT NULL,
    "status" "RentInvoiceStatus" NOT NULL DEFAULT 'UNPAID',
    "note" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RentInvoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RentCharge" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "rentInvoiceId" TEXT NOT NULL,
    "type" "RentChargeType" NOT NULL,
    "label" TEXT,
    "amount" DECIMAL(14,2) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RentCharge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RentalMaintenance" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "unitId" TEXT,
    "expenseId" TEXT,
    "title" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "expenseDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RentalMaintenance_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RentalProperty_tenantId_deletedAt_idx" ON "RentalProperty"("tenantId", "deletedAt");

-- CreateIndex
CREATE INDEX "RentalProperty_tenantId_branchId_idx" ON "RentalProperty"("tenantId", "branchId");

-- CreateIndex
CREATE INDEX "RentalUnit_tenantId_propertyId_status_idx" ON "RentalUnit"("tenantId", "propertyId", "status");

-- CreateIndex
CREATE INDEX "RentalUnit_tenantId_deletedAt_idx" ON "RentalUnit"("tenantId", "deletedAt");

-- CreateIndex
CREATE UNIQUE INDEX "RentalUnit_tenantId_propertyId_name_key" ON "RentalUnit"("tenantId", "propertyId", "name");

-- CreateIndex
CREATE INDEX "RentalTenant_tenantId_phone_idx" ON "RentalTenant"("tenantId", "phone");

-- CreateIndex
CREATE INDEX "RentalTenant_tenantId_deletedAt_idx" ON "RentalTenant"("tenantId", "deletedAt");

-- CreateIndex
CREATE INDEX "RentalLease_tenantId_unitId_status_idx" ON "RentalLease"("tenantId", "unitId", "status");

-- CreateIndex
CREATE INDEX "RentalLease_tenantId_rentalTenantId_idx" ON "RentalLease"("tenantId", "rentalTenantId");

-- CreateIndex
CREATE INDEX "RentalLease_tenantId_status_idx" ON "RentalLease"("tenantId", "status");

-- CreateIndex
CREATE INDEX "RentalLease_tenantId_deletedAt_idx" ON "RentalLease"("tenantId", "deletedAt");

-- CreateIndex
CREATE INDEX "RentInvoice_tenantId_status_dueDate_idx" ON "RentInvoice"("tenantId", "status", "dueDate");

-- CreateIndex
CREATE INDEX "RentInvoice_tenantId_periodYear_periodMonth_idx" ON "RentInvoice"("tenantId", "periodYear", "periodMonth");

-- CreateIndex
CREATE INDEX "RentInvoice_tenantId_deletedAt_idx" ON "RentInvoice"("tenantId", "deletedAt");

-- CreateIndex
CREATE UNIQUE INDEX "RentInvoice_tenantId_number_key" ON "RentInvoice"("tenantId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "RentInvoice_leaseId_periodYear_periodMonth_key" ON "RentInvoice"("leaseId", "periodYear", "periodMonth");

-- CreateIndex
CREATE INDEX "RentCharge_tenantId_rentInvoiceId_idx" ON "RentCharge"("tenantId", "rentInvoiceId");

-- CreateIndex
CREATE UNIQUE INDEX "RentalMaintenance_expenseId_key" ON "RentalMaintenance"("expenseId");

-- CreateIndex
CREATE INDEX "RentalMaintenance_tenantId_propertyId_expenseDate_idx" ON "RentalMaintenance"("tenantId", "propertyId", "expenseDate");

-- CreateIndex
CREATE INDEX "RentalMaintenance_tenantId_deletedAt_idx" ON "RentalMaintenance"("tenantId", "deletedAt");

-- CreateIndex
CREATE INDEX "Payment_tenantId_rentInvoiceId_idx" ON "Payment"("tenantId", "rentInvoiceId");

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_rentInvoiceId_fkey" FOREIGN KEY ("rentInvoiceId") REFERENCES "RentInvoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentalProperty" ADD CONSTRAINT "RentalProperty_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentalProperty" ADD CONSTRAINT "RentalProperty_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentalUnit" ADD CONSTRAINT "RentalUnit_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentalUnit" ADD CONSTRAINT "RentalUnit_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "RentalProperty"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentalTenant" ADD CONSTRAINT "RentalTenant_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentalLease" ADD CONSTRAINT "RentalLease_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentalLease" ADD CONSTRAINT "RentalLease_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "RentalUnit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentalLease" ADD CONSTRAINT "RentalLease_rentalTenantId_fkey" FOREIGN KEY ("rentalTenantId") REFERENCES "RentalTenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentInvoice" ADD CONSTRAINT "RentInvoice_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentInvoice" ADD CONSTRAINT "RentInvoice_leaseId_fkey" FOREIGN KEY ("leaseId") REFERENCES "RentalLease"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentCharge" ADD CONSTRAINT "RentCharge_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentCharge" ADD CONSTRAINT "RentCharge_rentInvoiceId_fkey" FOREIGN KEY ("rentInvoiceId") REFERENCES "RentInvoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentalMaintenance" ADD CONSTRAINT "RentalMaintenance_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentalMaintenance" ADD CONSTRAINT "RentalMaintenance_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "RentalProperty"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentalMaintenance" ADD CONSTRAINT "RentalMaintenance_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "RentalUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentalMaintenance" ADD CONSTRAINT "RentalMaintenance_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "Expense"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Permission backfill for existing tenants (new tenants get these from
-- DEFAULT_ROLE_PERMISSIONS at provisioning). Idempotent.
INSERT INTO "Permission" ("id", "key") VALUES
    (gen_random_uuid()::text, 'rental.view'),
    (gen_random_uuid()::text, 'rental.manage'),
    (gen_random_uuid()::text, 'rental.collect')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "Role" r
JOIN "Permission" p ON p."key" IN ('rental.view', 'rental.manage', 'rental.collect')
WHERE r."isSystem" = true AND r."name" IN ('OWNER', 'ADMIN', 'MANAGER', 'ACCOUNTANT')
ON CONFLICT DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "Role" r
JOIN "Permission" p ON p."key" IN ('rental.view', 'rental.collect')
WHERE r."isSystem" = true AND r."name" = 'CASHIER'
ON CONFLICT DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "Role" r
JOIN "Permission" p ON p."key" = 'rental.view'
WHERE r."isSystem" = true AND r."name" IN ('EMPLOYEE', 'VIEWER')
ON CONFLICT DO NOTHING;

-- Home Rent category + plan rows (also ensured idempotently by
-- ensureBusinessTypes/ensurePlans at runtime; limits mapping:
-- maxBranches=buildings 5, maxUsers=5, maxProducts=units 200).
INSERT INTO "BusinessType" ("id", "code", "name", "description", "featureFlags", "isActive", "createdAt", "updatedAt")
VALUES (gen_random_uuid()::text, 'HOME_RENT', 'Home Rent',
        'House/flat rent management for owners', '{"homeRent": true}'::jsonb, true, now(), now())
ON CONFLICT ("code") DO UPDATE SET "name" = EXCLUDED."name",
    "description" = EXCLUDED."description", "featureFlags" = EXCLUDED."featureFlags",
    "isActive" = true, "updatedAt" = now();

INSERT INTO "SubscriptionPlan" ("id", "code", "name", "description", "priceMonthly", "priceYearly",
    "trialDays", "limits", "features", "sortOrder", "isActive", "createdAt", "updatedAt")
VALUES (gen_random_uuid()::text, 'HOME_RENT', 'Home Rent',
        'For house/flat owners — rent, tenants, dues and receipts', 499, 4990, 14,
        '{"maxBranches": 5, "maxUsers": 5, "maxProducts": 200, "maxWarehouses": 0}'::jsonb,
        '{"homeRent": true, "pharmacy.batchExpiry": false, "clothing.variants": false, "grocery.weightUnits": false, "restaurant.tables": false, "restaurant.kitchen": false, "electronics.serialWarranty": false, "reports": "standard"}'::jsonb,
        4, true, now(), now())
ON CONFLICT ("code") DO UPDATE SET "name" = EXCLUDED."name",
    "description" = EXCLUDED."description", "priceMonthly" = EXCLUDED."priceMonthly",
    "priceYearly" = EXCLUDED."priceYearly", "trialDays" = EXCLUDED."trialDays",
    "limits" = EXCLUDED."limits", "features" = EXCLUDED."features",
    "sortOrder" = EXCLUDED."sortOrder", "isActive" = true, "updatedAt" = now();
