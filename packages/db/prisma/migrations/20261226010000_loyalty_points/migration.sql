-- Loyalty points: customer balance + per-sale earn/redeem record.
ALTER TABLE "Customer" ADD COLUMN "loyaltyPoints" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Sale" ADD COLUMN "loyaltyPointsEarned" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Sale" ADD COLUMN "loyaltyPointsRedeemed" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Sale" ADD COLUMN "loyaltyDiscountAmount" DECIMAL(14,2) NOT NULL DEFAULT 0;
