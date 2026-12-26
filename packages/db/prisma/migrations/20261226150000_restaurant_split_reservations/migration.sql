-- Restaurant split billing shares + table reservations.
CREATE TYPE "RestaurantSplitShareStatus" AS ENUM ('UNPAID', 'PAID');
CREATE TYPE "RestaurantReservationStatus" AS ENUM ('BOOKED', 'SEATED', 'COMPLETED', 'CANCELLED', 'NO_SHOW');

CREATE TABLE "RestaurantBillSplitShare" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "shareIndex" INTEGER NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "status" "RestaurantSplitShareStatus" NOT NULL DEFAULT 'UNPAID',
    "method" "PaymentMethod",
    "reference" TEXT,
    "paidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RestaurantBillSplitShare_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "RestaurantReservation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "tableId" TEXT,
    "customerName" TEXT NOT NULL,
    "customerPhone" TEXT,
    "partySize" INTEGER NOT NULL DEFAULT 2,
    "reservedAt" TIMESTAMP(3) NOT NULL,
    "durationMinutes" INTEGER NOT NULL DEFAULT 90,
    "status" "RestaurantReservationStatus" NOT NULL DEFAULT 'BOOKED',
    "notes" TEXT,
    "createdByMembershipId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RestaurantReservation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "RestaurantBillSplitShare_orderId_shareIndex_key" ON "RestaurantBillSplitShare"("orderId", "shareIndex");
CREATE INDEX "RestaurantBillSplitShare_tenantId_orderId_status_idx" ON "RestaurantBillSplitShare"("tenantId", "orderId", "status");
CREATE INDEX "RestaurantReservation_tenantId_branchId_reservedAt_idx" ON "RestaurantReservation"("tenantId", "branchId", "reservedAt");
CREATE INDEX "RestaurantReservation_tenantId_tableId_status_reservedAt_idx" ON "RestaurantReservation"("tenantId", "tableId", "status", "reservedAt");

ALTER TABLE "RestaurantBillSplitShare" ADD CONSTRAINT "RestaurantBillSplitShare_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RestaurantBillSplitShare" ADD CONSTRAINT "RestaurantBillSplitShare_orderId_fkey"
    FOREIGN KEY ("orderId") REFERENCES "RestaurantOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RestaurantReservation" ADD CONSTRAINT "RestaurantReservation_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RestaurantReservation" ADD CONSTRAINT "RestaurantReservation_branchId_fkey"
    FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RestaurantReservation" ADD CONSTRAINT "RestaurantReservation_tableId_fkey"
    FOREIGN KEY ("tableId") REFERENCES "RestaurantTable"("id") ON DELETE SET NULL ON UPDATE CASCADE;
