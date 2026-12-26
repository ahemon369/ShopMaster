-- Day closing / cash reconciliation: one snapshot per tenant+branch+Dhaka date.
CREATE TABLE "DayClosing" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "businessDate" DATE NOT NULL,
    "openingCash" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "expectedCash" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "countedCash" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "difference" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "cashSales" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "cashDueCollections" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "otherCashIn" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "cashExpenses" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "cashRefunds" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "cashPayouts" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "cardTotal" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "mobileTotal" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "bankTotal" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "totalSales" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "orders" INTEGER NOT NULL DEFAULT 0,
    "expenses" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "note" TEXT,
    "closedByMembershipId" TEXT,
    "closedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DayClosing_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DayClosing_tenantId_branchId_businessDate_key" ON "DayClosing"("tenantId", "branchId", "businessDate");
CREATE INDEX "DayClosing_tenantId_businessDate_idx" ON "DayClosing"("tenantId", "businessDate");

ALTER TABLE "DayClosing" ADD CONSTRAINT "DayClosing_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DayClosing" ADD CONSTRAINT "DayClosing_branchId_fkey"
    FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DayClosing" ADD CONSTRAINT "DayClosing_closedByMembershipId_fkey"
    FOREIGN KEY ("closedByMembershipId") REFERENCES "Membership"("id") ON DELETE SET NULL ON UPDATE CASCADE;
