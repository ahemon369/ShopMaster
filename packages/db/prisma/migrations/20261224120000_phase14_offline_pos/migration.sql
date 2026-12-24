-- Phase 14 offline POS: provenance of sales captured on a device while
-- offline and replayed via POST /api/v1/sales/sync. All nullable; online
-- sales leave them null. soldAt carries the client completion time.
ALTER TABLE "Sale" ADD COLUMN "deviceId" TEXT;
ALTER TABLE "Sale" ADD COLUMN "clientCreatedAt" TIMESTAMP(3);
ALTER TABLE "Sale" ADD COLUMN "supersedesKey" TEXT;

CREATE INDEX "Sale_tenantId_deviceId_idx" ON "Sale"("tenantId", "deviceId");
