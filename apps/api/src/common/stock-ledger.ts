import { UnprocessableEntityException } from '@nestjs/common';
import type { Prisma } from '@shopmaster/db';

/**
 * Phase 8 stock-ledger core, shared by catalog (opening), inventory
 * (adjust / stock-in-out / transfers) and sales (POS deduction, returns,
 * void).
 *
 * Stock identity is (location, product, variant): variantId = null is the
 * product-level row/ledger, a set variantId is that variant's own row.
 * A variant sale/adjustment touches ONLY the variant row; a product-level
 * operation touches ONLY the null-variant row. Invariant per identity:
 *   stock.quantity == SUM(StockMovement.quantityDelta) == last balanceAfter
 *
 * Uniqueness of a stock row is enforced by raw-SQL partial unique indexes
 * (see Phase 8 migration) because UNIQUE(..., variantId) cannot stop
 * duplicate NULL-variant rows. Row creation therefore uses
 * INSERT ... ON CONFLICT (partial-index predicate) DO NOTHING, then
 * SELECT ... FOR UPDATE — race-safe inside a transaction (a caught P2002
 * would abort the Postgres transaction, so upsert-by-unique is not usable).
 */

export interface StockLocation {
  branchId?: string | null;
  warehouseId?: string | null;
}

export interface StockDeltaResult {
  stockId: string;
  before: number;
  after: number;
}

type Tx = Prisma.TransactionClient;

async function lockBranchStock(
  tx: Tx,
  tenantId: string,
  branchId: string,
  productId: string,
  variantId: string | null,
): Promise<{ id: string; quantity: number }> {
  if (variantId) {
    await tx.$executeRaw`
      INSERT INTO "BranchStock" ("id","tenantId","branchId","productId","variantId","quantity","createdAt","updatedAt")
      VALUES (gen_random_uuid()::text, ${tenantId}, ${branchId}, ${productId}, ${variantId}, 0, now(), now())
      ON CONFLICT ("branchId","productId","variantId") WHERE "variantId" IS NOT NULL DO NOTHING`;
    const rows = await tx.$queryRaw<{ id: string; quantity: number }[]>`
      SELECT "id","quantity" FROM "BranchStock"
      WHERE "tenantId" = ${tenantId} AND "branchId" = ${branchId} AND "productId" = ${productId} AND "variantId" = ${variantId}
      FOR UPDATE`;
    return rows[0]!;
  }
  await tx.$executeRaw`
    INSERT INTO "BranchStock" ("id","tenantId","branchId","productId","variantId","quantity","createdAt","updatedAt")
    VALUES (gen_random_uuid()::text, ${tenantId}, ${branchId}, ${productId}, NULL, 0, now(), now())
    ON CONFLICT ("branchId","productId") WHERE "variantId" IS NULL DO NOTHING`;
  const rows = await tx.$queryRaw<{ id: string; quantity: number }[]>`
    SELECT "id","quantity" FROM "BranchStock"
    WHERE "tenantId" = ${tenantId} AND "branchId" = ${branchId} AND "productId" = ${productId} AND "variantId" IS NULL
    FOR UPDATE`;
  return rows[0]!;
}

async function lockWarehouseStock(
  tx: Tx,
  tenantId: string,
  warehouseId: string,
  productId: string,
  variantId: string | null,
): Promise<{ id: string; quantity: number }> {
  if (variantId) {
    await tx.$executeRaw`
      INSERT INTO "WarehouseStock" ("id","tenantId","warehouseId","productId","variantId","quantity","createdAt","updatedAt")
      VALUES (gen_random_uuid()::text, ${tenantId}, ${warehouseId}, ${productId}, ${variantId}, 0, now(), now())
      ON CONFLICT ("warehouseId","productId","variantId") WHERE "variantId" IS NOT NULL DO NOTHING`;
    const rows = await tx.$queryRaw<{ id: string; quantity: number }[]>`
      SELECT "id","quantity" FROM "WarehouseStock"
      WHERE "tenantId" = ${tenantId} AND "warehouseId" = ${warehouseId} AND "productId" = ${productId} AND "variantId" = ${variantId}
      FOR UPDATE`;
    return rows[0]!;
  }
  await tx.$executeRaw`
    INSERT INTO "WarehouseStock" ("id","tenantId","warehouseId","productId","variantId","quantity","createdAt","updatedAt")
    VALUES (gen_random_uuid()::text, ${tenantId}, ${warehouseId}, ${productId}, NULL, 0, now(), now())
    ON CONFLICT ("warehouseId","productId") WHERE "variantId" IS NULL DO NOTHING`;
  const rows = await tx.$queryRaw<{ id: string; quantity: number }[]>`
    SELECT "id","quantity" FROM "WarehouseStock"
    WHERE "tenantId" = ${tenantId} AND "warehouseId" = ${warehouseId} AND "productId" = ${productId} AND "variantId" IS NULL
    FOR UPDATE`;
  return rows[0]!;
}

/**
 * Apply a signed delta to one (location, product, variant) stock row inside
 * the caller's transaction: find-or-create + row lock, negative-stock
 * policy, cache update. The caller appends the StockMovement ledger row
 * with `after` as balanceAfter (same transaction).
 */
export async function applyStockDelta(
  tx: Tx,
  args: {
    tenantId: string;
    location: StockLocation;
    productId: string;
    variantId?: string | null;
    delta: number;
    allowNegative: boolean;
    /** Human label for the insufficient-stock error, e.g. product name. */
    label: string;
    /** Phase 14: display name for the structured conflict detail
     * (defaults to label). productId/variantId come from the args. */
    productName?: string;
  },
): Promise<StockDeltaResult> {
  const variantId = args.variantId ?? null;
  const branchId = args.location.branchId ?? null;
  const warehouseId = args.location.warehouseId ?? null;
  if ((branchId === null) === (warehouseId === null)) {
    throw new Error('applyStockDelta needs exactly one of branchId / warehouseId');
  }
  const row = branchId
    ? await lockBranchStock(tx, args.tenantId, branchId, args.productId, variantId)
    : await lockWarehouseStock(tx, args.tenantId, warehouseId!, args.productId, variantId);
  const before = row.quantity;
  const after = before + args.delta;
  if (after < 0 && !args.allowNegative) {
    // Phase 14: same 422 + message as before, plus additive structured
    // details (surfaced as error.details by AllExceptionsFilter) so the
    // offline sync endpoint can report a machine-readable CONFLICT.
    throw new UnprocessableEntityException({
      message: `Insufficient stock for ${args.label}: have ${before}, need ${-args.delta}`,
      details: {
        code: 'INSUFFICIENT_STOCK',
        productId: args.productId,
        variantId,
        productName: args.productName ?? args.label,
        requested: -args.delta,
        available: before,
      },
    });
  }
  if (branchId) {
    await tx.branchStock.update({ where: { id: row.id }, data: { quantity: after } });
  } else {
    await tx.warehouseStock.update({ where: { id: row.id }, data: { quantity: after } });
  }
  return { stockId: row.id, before, after };
}
