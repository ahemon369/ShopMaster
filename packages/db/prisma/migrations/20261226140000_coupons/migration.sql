-- POS coupon / discount codes.
CREATE TYPE "CouponType" AS ENUM ('PERCENT', 'FIXED');

CREATE TABLE "Coupon" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "description" TEXT,
    "type" "CouponType" NOT NULL DEFAULT 'PERCENT',
    "value" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "minSubtotal" DECIMAL(14,2),
    "maxDiscount" DECIMAL(14,2),
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "usageLimit" INTEGER,
    "usedCount" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Coupon_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Coupon_tenantId_code_key" ON "Coupon"("tenantId", "code");
CREATE INDEX "Coupon_tenantId_active_idx" ON "Coupon"("tenantId", "active");

ALTER TABLE "Coupon" ADD CONSTRAINT "Coupon_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Sale coupon snapshot (couponDiscountAmount is included in discountAmount).
ALTER TABLE "Sale" ADD COLUMN "couponId" TEXT;
ALTER TABLE "Sale" ADD COLUMN "couponCode" TEXT;
ALTER TABLE "Sale" ADD COLUMN "couponDiscountAmount" DECIMAL(14,2) NOT NULL DEFAULT 0;

ALTER TABLE "Sale" ADD CONSTRAINT "Sale_couponId_fkey"
    FOREIGN KEY ("couponId") REFERENCES "Coupon"("id") ON DELETE SET NULL ON UPDATE CASCADE;
