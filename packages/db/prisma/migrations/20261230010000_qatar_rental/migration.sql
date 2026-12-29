-- Qatar re-rent adaptation (2026-12-30): contract address parts on the
-- property, TYPE OF PROPERTY on the unit, Kahramaa included flag on the
-- lease, KAHRAMAA charge type. Currency (BDT default / QAR) and company
-- CR no. live in Tenant.settings JSON — no column change needed.
-- All additive/optional: existing BD rows keep working unchanged.

-- AlterEnum
ALTER TYPE "RentChargeType" ADD VALUE 'KAHRAMAA';

-- AlterTable
ALTER TABLE "RentalProperty" ADD COLUMN     "buildingNo" TEXT,
ADD COLUMN     "zone" TEXT,
ADD COLUMN     "street" TEXT,
ADD COLUMN     "eleNo" TEXT,
ADD COLUMN     "area" TEXT;

-- AlterTable
ALTER TABLE "RentalUnit" ADD COLUMN     "propertyType" TEXT;

-- AlterTable
ALTER TABLE "RentalLease" ADD COLUMN     "kahramaaIncluded" BOOLEAN NOT NULL DEFAULT false;
