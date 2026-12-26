-- Offline returns: sync idempotency on SaleReturn (client UUID + payload hash).
ALTER TABLE "SaleReturn" ADD COLUMN "idempotencyKey" TEXT;
ALTER TABLE "SaleReturn" ADD COLUMN "idempotencyPayloadHash" TEXT;
CREATE UNIQUE INDEX "SaleReturn_tenantId_idempotencyKey_key" ON "SaleReturn"("tenantId", "idempotencyKey");
