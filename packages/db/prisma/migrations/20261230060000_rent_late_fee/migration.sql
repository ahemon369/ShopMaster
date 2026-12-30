-- Step 8 late fee: LATE_FEE charge type + waive history on RentCharge.
ALTER TYPE "RentChargeType" ADD VALUE IF NOT EXISTS 'LATE_FEE';
ALTER TABLE "RentCharge" ADD COLUMN IF NOT EXISTS "waivedAt" TIMESTAMP(3);
ALTER TABLE "RentCharge" ADD COLUMN IF NOT EXISTS "waivedNote" TEXT;
