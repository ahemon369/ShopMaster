-- Retroactive loyalty on due collection: snapshot full earn potential and
-- track cumulative paid basis already awarded.
ALTER TABLE "Sale" ADD COLUMN "loyaltyPointsPotential" DECIMAL(12,2);
ALTER TABLE "Sale" ADD COLUMN "loyaltyEarnPaidBasisPoisha" INTEGER NOT NULL DEFAULT 0;
