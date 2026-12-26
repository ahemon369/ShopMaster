-- Customer-wise pricing: wholesale tier + personal discount.
-- Product wholesalePricePoisha already exists (Phase 8).
ALTER TABLE "Customer" ADD COLUMN "priceTier" "SalePriceType" NOT NULL DEFAULT 'RETAIL';
ALTER TABLE "Customer" ADD COLUMN "discountPercent" DECIMAL(5,2) NOT NULL DEFAULT 0;
