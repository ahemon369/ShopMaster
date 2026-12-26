-- Installment (kisti) plans over a sale's outstanding due. Tracking only:
-- money moves exclusively through Payment rows (targeted due collection),
-- never through these tables, so accounting counts each taka once.
CREATE TYPE "InstallmentPlanStatus" AS ENUM ('ACTIVE', 'COMPLETED', 'CANCELLED');
CREATE TYPE "InstallmentScheduleStatus" AS ENUM ('PENDING', 'PARTIAL', 'PAID');

CREATE TABLE "InstallmentPlan" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "status" "InstallmentPlanStatus" NOT NULL DEFAULT 'ACTIVE',
    "totalAmount" DECIMAL(14,2) NOT NULL,
    "downPaymentAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "financedAmount" DECIMAL(14,2) NOT NULL,
    "months" INTEGER NOT NULL,
    "monthlyAmount" DECIMAL(14,2) NOT NULL,
    "startDate" DATE NOT NULL,
    "note" TEXT,
    "createdByMembershipId" TEXT,
    "completedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InstallmentPlan_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "InstallmentSchedule" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "dueDate" DATE NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "paidAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "status" "InstallmentScheduleStatus" NOT NULL DEFAULT 'PENDING',
    "paidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InstallmentSchedule_pkey" PRIMARY KEY ("id")
);

-- One ACTIVE plan per sale; a cancelled/completed plan frees the sale.
CREATE UNIQUE INDEX "InstallmentPlan_active_sale_key"
    ON "InstallmentPlan"("saleId") WHERE "status" = 'ACTIVE';
CREATE INDEX "InstallmentPlan_tenantId_status_createdAt_idx" ON "InstallmentPlan"("tenantId", "status", "createdAt");
CREATE INDEX "InstallmentPlan_tenantId_customerId_idx" ON "InstallmentPlan"("tenantId", "customerId");
CREATE INDEX "InstallmentPlan_tenantId_saleId_idx" ON "InstallmentPlan"("tenantId", "saleId");
CREATE INDEX "InstallmentPlan_tenantId_branchId_status_idx" ON "InstallmentPlan"("tenantId", "branchId", "status");

CREATE UNIQUE INDEX "InstallmentSchedule_planId_sequence_key" ON "InstallmentSchedule"("planId", "sequence");
CREATE INDEX "InstallmentSchedule_tenantId_planId_idx" ON "InstallmentSchedule"("tenantId", "planId");
CREATE INDEX "InstallmentSchedule_tenantId_dueDate_status_idx" ON "InstallmentSchedule"("tenantId", "dueDate", "status");

ALTER TABLE "InstallmentPlan" ADD CONSTRAINT "InstallmentPlan_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "InstallmentPlan" ADD CONSTRAINT "InstallmentPlan_branchId_fkey"
    FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InstallmentPlan" ADD CONSTRAINT "InstallmentPlan_saleId_fkey"
    FOREIGN KEY ("saleId") REFERENCES "Sale"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "InstallmentPlan" ADD CONSTRAINT "InstallmentPlan_customerId_fkey"
    FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "InstallmentPlan" ADD CONSTRAINT "InstallmentPlan_createdByMembershipId_fkey"
    FOREIGN KEY ("createdByMembershipId") REFERENCES "Membership"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "InstallmentSchedule" ADD CONSTRAINT "InstallmentSchedule_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "InstallmentSchedule" ADD CONSTRAINT "InstallmentSchedule_planId_fkey"
    FOREIGN KEY ("planId") REFERENCES "InstallmentPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;
