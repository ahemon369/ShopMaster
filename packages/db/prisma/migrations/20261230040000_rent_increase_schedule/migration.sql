-- Home Rent Step 5 (2026-12-30): rent increase schedule.
ALTER TABLE "RentalLease" ADD COLUMN "annualIncreasePercent" DECIMAL(5,2) NOT NULL DEFAULT 0;
ALTER TABLE "RentalLease" ADD COLUMN "nextIncreaseDate" DATE;
