-- Fractional loyalty points (category rates like 2.5 per ৳1,000).
ALTER TABLE "Customer" ALTER COLUMN "loyaltyPoints" TYPE DECIMAL(12,2);
ALTER TABLE "Sale" ALTER COLUMN "loyaltyPointsEarned" TYPE DECIMAL(12,2);
ALTER TABLE "Sale" ALTER COLUMN "loyaltyPointsRedeemed" TYPE DECIMAL(12,2);
