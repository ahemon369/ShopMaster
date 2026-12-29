-- Gift cards + customer wallet (Step 6): stored value = shop liability.
-- Issue/top-up money is a Payment row (giftCardId/walletEntryId linked,
-- never saleId/customerId); redemption is a POS tender in
-- Sale.paidAmount with append-only ledger entries, no Payment row.
-- CreateEnum
CREATE TYPE "GiftCardStatus" AS ENUM ('ACTIVE', 'REDEEMED', 'EXPIRED', 'VOID');

-- CreateEnum
CREATE TYPE "GiftCardEntryType" AS ENUM ('ISSUE', 'REDEEM', 'VOID_REFUND', 'REVERSAL');

-- CreateEnum
CREATE TYPE "WalletEntryType" AS ENUM ('TOP_UP', 'SPEND', 'RETURN_CREDIT', 'REFUND_OUT', 'REVERSAL');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "PaymentMethod" ADD VALUE 'GIFT_CARD';
ALTER TYPE "PaymentMethod" ADD VALUE 'WALLET';

-- AlterTable
ALTER TABLE "Customer" ADD COLUMN     "walletBalance" DECIMAL(14,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "giftCardId" TEXT,
ADD COLUMN     "walletEntryId" TEXT;

-- AlterTable
ALTER TABLE "Sale" ADD COLUMN     "giftCardAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "walletAmount" DECIMAL(14,2) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "GiftCard" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "branchId" TEXT,
    "customerId" TEXT,
    "codeHash" TEXT NOT NULL,
    "codeLast4" TEXT NOT NULL,
    "initialAmount" DECIMAL(14,2) NOT NULL,
    "balance" DECIMAL(14,2) NOT NULL,
    "status" "GiftCardStatus" NOT NULL DEFAULT 'ACTIVE',
    "issuedToName" TEXT,
    "issuedToPhone" TEXT,
    "note" TEXT,
    "expiresAt" TIMESTAMP(3),
    "issuedByMembershipId" TEXT,
    "voidedAt" TIMESTAMP(3),
    "voidReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GiftCard_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GiftCardEntry" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "giftCardId" TEXT NOT NULL,
    "type" "GiftCardEntryType" NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "balanceAfter" DECIMAL(14,2) NOT NULL,
    "saleId" TEXT,
    "paymentId" TEXT,
    "note" TEXT,
    "createdByMembershipId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GiftCardEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WalletEntry" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "type" "WalletEntryType" NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "balanceAfter" DECIMAL(14,2) NOT NULL,
    "saleId" TEXT,
    "note" TEXT,
    "createdByMembershipId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WalletEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "GiftCard_tenantId_status_createdAt_idx" ON "GiftCard"("tenantId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "GiftCard_tenantId_branchId_status_idx" ON "GiftCard"("tenantId", "branchId", "status");

-- CreateIndex
CREATE INDEX "GiftCard_tenantId_customerId_idx" ON "GiftCard"("tenantId", "customerId");

-- CreateIndex
CREATE INDEX "GiftCard_tenantId_expiresAt_idx" ON "GiftCard"("tenantId", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "GiftCard_tenantId_codeHash_key" ON "GiftCard"("tenantId", "codeHash");

-- CreateIndex
CREATE UNIQUE INDEX "GiftCardEntry_paymentId_key" ON "GiftCardEntry"("paymentId");

-- CreateIndex
CREATE INDEX "GiftCardEntry_tenantId_giftCardId_createdAt_idx" ON "GiftCardEntry"("tenantId", "giftCardId", "createdAt");

-- CreateIndex
CREATE INDEX "GiftCardEntry_tenantId_saleId_idx" ON "GiftCardEntry"("tenantId", "saleId");

-- CreateIndex
CREATE INDEX "GiftCardEntry_tenantId_type_createdAt_idx" ON "GiftCardEntry"("tenantId", "type", "createdAt");

-- CreateIndex
CREATE INDEX "WalletEntry_tenantId_customerId_createdAt_idx" ON "WalletEntry"("tenantId", "customerId", "createdAt");

-- CreateIndex
CREATE INDEX "WalletEntry_tenantId_saleId_idx" ON "WalletEntry"("tenantId", "saleId");

-- CreateIndex
CREATE INDEX "WalletEntry_tenantId_type_createdAt_idx" ON "WalletEntry"("tenantId", "type", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_walletEntryId_key" ON "Payment"("walletEntryId");

-- CreateIndex
CREATE INDEX "Payment_tenantId_giftCardId_idx" ON "Payment"("tenantId", "giftCardId");

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_giftCardId_fkey" FOREIGN KEY ("giftCardId") REFERENCES "GiftCard"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_walletEntryId_fkey" FOREIGN KEY ("walletEntryId") REFERENCES "WalletEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GiftCard" ADD CONSTRAINT "GiftCard_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GiftCard" ADD CONSTRAINT "GiftCard_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GiftCard" ADD CONSTRAINT "GiftCard_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GiftCard" ADD CONSTRAINT "GiftCard_issuedByMembershipId_fkey" FOREIGN KEY ("issuedByMembershipId") REFERENCES "Membership"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GiftCardEntry" ADD CONSTRAINT "GiftCardEntry_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GiftCardEntry" ADD CONSTRAINT "GiftCardEntry_giftCardId_fkey" FOREIGN KEY ("giftCardId") REFERENCES "GiftCard"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GiftCardEntry" ADD CONSTRAINT "GiftCardEntry_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GiftCardEntry" ADD CONSTRAINT "GiftCardEntry_createdByMembershipId_fkey" FOREIGN KEY ("createdByMembershipId") REFERENCES "Membership"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletEntry" ADD CONSTRAINT "WalletEntry_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletEntry" ADD CONSTRAINT "WalletEntry_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletEntry" ADD CONSTRAINT "WalletEntry_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletEntry" ADD CONSTRAINT "WalletEntry_createdByMembershipId_fkey" FOREIGN KEY ("createdByMembershipId") REFERENCES "Membership"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Permission backfill for existing tenants (new tenants get these from
-- DEFAULT_ROLE_PERMISSIONS at provisioning). Idempotent.
INSERT INTO "Permission" ("id", "key") VALUES
    (gen_random_uuid()::text, 'giftcard.view'),
    (gen_random_uuid()::text, 'giftcard.manage'),
    (gen_random_uuid()::text, 'wallet.view'),
    (gen_random_uuid()::text, 'wallet.manage')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "Role" r
JOIN "Permission" p ON p."key" IN ('giftcard.view', 'giftcard.manage', 'wallet.view', 'wallet.manage')
WHERE r."isSystem" = true AND r."name" IN ('OWNER', 'ADMIN', 'MANAGER', 'CASHIER')
ON CONFLICT DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "Role" r
JOIN "Permission" p ON p."key" IN ('giftcard.view', 'wallet.view')
WHERE r."isSystem" = true AND r."name" = 'ACCOUNTANT'
ON CONFLICT DO NOTHING;
