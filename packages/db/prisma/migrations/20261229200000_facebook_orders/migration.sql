-- Facebook Order -> Invoice (Step 9): order requests gain a source
-- (CATALOG public link / FACEBOOK pasted Messenger message / MANUAL),
-- customer address + raw pasted text, optional linked customer
-- (phone-deduped) and converted sale/quotation links. No Facebook
-- Graph API: real integration needs a Page access token + Meta app
-- review, which the shop does not have; sellers paste the message.
-- CreateEnum
CREATE TYPE "OrderRequestSource" AS ENUM ('CATALOG', 'FACEBOOK', 'MANUAL');

-- AlterTable
ALTER TABLE "OrderRequest" ADD COLUMN     "convertedQuotationId" TEXT,
ADD COLUMN     "convertedSaleId" TEXT,
ADD COLUMN     "customerAddress" TEXT,
ADD COLUMN     "customerId" TEXT,
ADD COLUMN     "rawText" TEXT,
ADD COLUMN     "source" "OrderRequestSource" NOT NULL DEFAULT 'CATALOG';

-- CreateIndex
CREATE INDEX "OrderRequest_tenantId_source_createdAt_idx" ON "OrderRequest"("tenantId", "source", "createdAt");

-- CreateIndex
CREATE INDEX "OrderRequest_tenantId_customerId_idx" ON "OrderRequest"("tenantId", "customerId");

-- AddForeignKey
ALTER TABLE "OrderRequest" ADD CONSTRAINT "OrderRequest_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderRequest" ADD CONSTRAINT "OrderRequest_convertedSaleId_fkey" FOREIGN KEY ("convertedSaleId") REFERENCES "Sale"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderRequest" ADD CONSTRAINT "OrderRequest_convertedQuotationId_fkey" FOREIGN KEY ("convertedQuotationId") REFERENCES "Quotation"("id") ON DELETE SET NULL ON UPDATE CASCADE;
