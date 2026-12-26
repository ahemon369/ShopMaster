CREATE TABLE "OfferCampaign" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "discountText" TEXT,
    "couponId" TEXT,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "isPublished" BOOLEAN NOT NULL DEFAULT false,
    "createdByMembershipId" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "OfferCampaign_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "OfferSendLog" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "offerId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'WHATSAPP',
    "sentByMembershipId" TEXT,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OfferSendLog_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "OfferCampaign_tenantId_isPublished_startsAt_endsAt_idx" ON "OfferCampaign"("tenantId", "isPublished", "startsAt", "endsAt");
CREATE INDEX "OfferCampaign_tenantId_deletedAt_idx" ON "OfferCampaign"("tenantId", "deletedAt");
CREATE UNIQUE INDEX "OfferSendLog_offerId_customerId_key" ON "OfferSendLog"("offerId", "customerId");
CREATE INDEX "OfferSendLog_tenantId_offerId_idx" ON "OfferSendLog"("tenantId", "offerId");
ALTER TABLE "OfferCampaign" ADD CONSTRAINT "OfferCampaign_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OfferCampaign" ADD CONSTRAINT "OfferCampaign_couponId_fkey" FOREIGN KEY ("couponId") REFERENCES "Coupon"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "OfferCampaign" ADD CONSTRAINT "OfferCampaign_createdByMembershipId_fkey" FOREIGN KEY ("createdByMembershipId") REFERENCES "Membership"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "OfferSendLog" ADD CONSTRAINT "OfferSendLog_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OfferSendLog" ADD CONSTRAINT "OfferSendLog_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "OfferCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OfferSendLog" ADD CONSTRAINT "OfferSendLog_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OfferSendLog" ADD CONSTRAINT "OfferSendLog_sentByMembershipId_fkey" FOREIGN KEY ("sentByMembershipId") REFERENCES "Membership"("id") ON DELETE SET NULL ON UPDATE CASCADE;
