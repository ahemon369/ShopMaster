-- Staff commission: per-employee rate (% of net sale base after discount,
-- excl. VAT) + optional per-category overrides {categoryId: percent}.
-- Sale snapshots salesperson + rate/base/amount at checkout; returns claw
-- back proportionally (commissionClawedAmount), void claws in full.
-- CommissionPayout mirrors SalaryPayment money flow (Expense + Payment).
ALTER TABLE "Employee" ADD COLUMN "commissionRatePercent" DECIMAL(5,2) NOT NULL DEFAULT 0;
ALTER TABLE "Employee" ADD COLUMN "commissionCategoryRates" JSONB;

ALTER TABLE "Sale" ADD COLUMN "salespersonEmployeeId" TEXT;
ALTER TABLE "Sale" ADD COLUMN "commissionRatePercent" DECIMAL(5,2);
ALTER TABLE "Sale" ADD COLUMN "commissionBaseAmount" DECIMAL(14,2) NOT NULL DEFAULT 0;
ALTER TABLE "Sale" ADD COLUMN "commissionAmount" DECIMAL(14,2) NOT NULL DEFAULT 0;
ALTER TABLE "Sale" ADD COLUMN "commissionClawedAmount" DECIMAL(14,2) NOT NULL DEFAULT 0;

CREATE INDEX "Sale_tenantId_salespersonEmployeeId_soldAt_idx" ON "Sale"("tenantId", "salespersonEmployeeId", "soldAt");

ALTER TABLE "Sale" ADD CONSTRAINT "Sale_salespersonEmployeeId_fkey"
    FOREIGN KEY ("salespersonEmployeeId") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "CommissionPayout" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "periodMonth" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "method" "PaymentMethod" NOT NULL DEFAULT 'CASH',
    "bankAccountId" TEXT,
    "expenseId" TEXT,
    "paymentId" TEXT,
    "paidAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" TEXT,
    "status" "FinancialEntryStatus" NOT NULL DEFAULT 'POSTED',
    "voidedAt" TIMESTAMP(3),
    "voidReason" TEXT,
    "createdByMembershipId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommissionPayout_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CommissionPayout_expenseId_key" ON "CommissionPayout"("expenseId");
CREATE UNIQUE INDEX "CommissionPayout_paymentId_key" ON "CommissionPayout"("paymentId");
CREATE INDEX "CommissionPayout_tenantId_employeeId_periodMonth_idx" ON "CommissionPayout"("tenantId", "employeeId", "periodMonth");
CREATE INDEX "CommissionPayout_tenantId_periodMonth_status_idx" ON "CommissionPayout"("tenantId", "periodMonth", "status");
CREATE INDEX "CommissionPayout_tenantId_bankAccountId_paidAt_idx" ON "CommissionPayout"("tenantId", "bankAccountId", "paidAt");

ALTER TABLE "CommissionPayout" ADD CONSTRAINT "CommissionPayout_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CommissionPayout" ADD CONSTRAINT "CommissionPayout_employeeId_fkey"
    FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CommissionPayout" ADD CONSTRAINT "CommissionPayout_bankAccountId_fkey"
    FOREIGN KEY ("bankAccountId") REFERENCES "BankAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CommissionPayout" ADD CONSTRAINT "CommissionPayout_expenseId_fkey"
    FOREIGN KEY ("expenseId") REFERENCES "Expense"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CommissionPayout" ADD CONSTRAINT "CommissionPayout_createdByMembershipId_fkey"
    FOREIGN KEY ("createdByMembershipId") REFERENCES "Membership"("id") ON DELETE SET NULL ON UPDATE CASCADE;
