import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import type { Prisma } from '@shopmaster/db';

/**
 * Phase 11 lot/serial layer over the shared stock ledger. BranchStock /
 * WarehouseStock quantities remain the totals; StockBatch rows explain
 * WHICH lots make up a batch-tracked product's total, SerialUnit rows
 * explain which physical units. All helpers run inside the caller's
 * transaction so sale/purchase/stock-in stay atomic.
 */
type Tx = Prisma.TransactionClient;

export interface BatchAllocation {
  batchId: string | null;
  batchNo: string | null;
  expiryDate: string | null;
  quantity: number;
}

export async function receiveBatch(
  tx: Tx,
  args: {
    tenantId: string;
    productId: string;
    variantId?: string | null;
    branchId?: string | null;
    warehouseId?: string | null;
    batchNo: string;
    expiryDate?: Date | null;
    quantity: number;
    costPrice?: string | null;
  },
): Promise<string> {
  const existing = await tx.stockBatch.findFirst({
    where: {
      tenantId: args.tenantId,
      productId: args.productId,
      variantId: args.variantId ?? null,
      branchId: args.branchId ?? null,
      warehouseId: args.warehouseId ?? null,
      batchNo: args.batchNo,
    },
  });
  if (existing) {
    await tx.$queryRaw`SELECT "id" FROM "StockBatch" WHERE "id" = ${existing.id} FOR UPDATE`;
    const updated = await tx.stockBatch.update({
      where: { id: existing.id },
      data: {
        quantity: { increment: args.quantity },
        ...(args.expiryDate ? { expiryDate: args.expiryDate } : {}),
        ...(args.costPrice ? { costPrice: args.costPrice } : {}),
      },
    });
    return updated.id;
  }
  const created = await tx.stockBatch.create({
    data: {
      tenantId: args.tenantId,
      productId: args.productId,
      variantId: args.variantId ?? null,
      branchId: args.branchId ?? null,
      warehouseId: args.warehouseId ?? null,
      batchNo: args.batchNo,
      expiryDate: args.expiryDate ?? null,
      quantity: args.quantity,
      costPrice: args.costPrice ?? null,
    },
  });
  return created.id;
}

/**
 * Deduct `quantity` from batches FEFO (earliest expiry first, no-expiry
 * last). Expired lots are skipped unless allowExpired; if only expired
 * stock could cover the sale it is rejected. Legacy unbatched stock
 * (branch total above batch total, e.g. tracking enabled later) is used
 * after dated lots and recorded as a null-batch allocation.
 */
export async function deductBatchesFefo(
  tx: Tx,
  args: {
    tenantId: string;
    productId: string;
    variantId?: string | null;
    branchId: string;
    quantity: number;
    branchStockBefore: number;
    allowExpired: boolean;
    label: string;
    /** Phase 14 forced oversell: allocate whatever usable batches exist
     * and record the shortfall as a null-batch allocation instead of
     * rejecting. Expired lots are still never allocated. */
    allowShortfall?: boolean;
  },
): Promise<BatchAllocation[]> {
  const batches = await tx.stockBatch.findMany({
    where: {
      tenantId: args.tenantId,
      productId: args.productId,
      variantId: args.variantId ?? null,
      branchId: args.branchId,
      quantity: { gt: 0 },
    },
    orderBy: [{ expiryDate: { sort: 'asc', nulls: 'last' } }, { receivedAt: 'asc' }],
  });
  for (const b of batches) {
    await tx.$queryRaw`SELECT "id" FROM "StockBatch" WHERE "id" = ${b.id} FOR UPDATE`;
  }
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const isExpired = (d: Date | null) => !!d && d.getTime() < today.getTime();
  const batchTotal = batches.reduce((s, b) => s + b.quantity, 0);
  const unbatched = Math.max(0, args.branchStockBefore - batchTotal);
  const usable =
    batches
      .filter((b) => args.allowExpired || !isExpired(b.expiryDate))
      .reduce((s, b) => s + b.quantity, 0) + unbatched;
  if (usable < args.quantity && !args.allowShortfall) {
    const expiredQty = batches
      .filter((b) => isExpired(b.expiryDate))
      .reduce((s, b) => s + b.quantity, 0);
    throw new UnprocessableEntityException({
      message:
        expiredQty > 0 && !args.allowExpired
          ? `Only expired stock remains for ${args.label} (${expiredQty} expired); sale blocked`
          : `Insufficient batch stock for ${args.label}: have ${usable}, need ${args.quantity}`,
      // Phase 14 additive structured detail (see stock-ledger).
      details: {
        code: 'INSUFFICIENT_STOCK',
        productId: args.productId,
        variantId: args.variantId ?? null,
        productName: args.label,
        requested: args.quantity,
        available: usable,
      },
    });
  }
  const allocations: BatchAllocation[] = [];
  let remaining = args.quantity;
  for (const batch of batches) {
    if (remaining <= 0) break;
    if (!args.allowExpired && isExpired(batch.expiryDate)) continue;
    const take = Math.min(batch.quantity, remaining);
    if (take <= 0) continue;
    await tx.stockBatch.update({
      where: { id: batch.id },
      data: { quantity: { decrement: take } },
    });
    allocations.push({
      batchId: batch.id,
      batchNo: batch.batchNo,
      expiryDate: batch.expiryDate ? batch.expiryDate.toISOString() : null,
      quantity: take,
    });
    remaining -= take;
  }
  if (remaining > 0) {
    allocations.push({ batchId: null, batchNo: null, expiryDate: null, quantity: remaining });
  }
  return allocations;
}

/** Restock a return into its original FEFO allocations (first lots first);
 * unknown provenance goes to an UNKNOWN no-expiry batch. */
export async function restockBatches(
  tx: Tx,
  args: {
    tenantId: string;
    productId: string;
    variantId?: string | null;
    branchId: string;
    quantity: number;
    allocations?: BatchAllocation[] | null;
  },
): Promise<void> {
  let remaining = args.quantity;
  for (const alloc of args.allocations ?? []) {
    if (remaining <= 0) break;
    if (!alloc.batchId) continue;
    const qty = Math.min(alloc.quantity, remaining);
    const batch = await tx.stockBatch.findFirst({
      where: { id: alloc.batchId, tenantId: args.tenantId },
    });
    if (!batch) continue;
    await tx.stockBatch.update({
      where: { id: batch.id },
      data: { quantity: { increment: qty } },
    });
    remaining -= qty;
  }
  if (remaining > 0) {
    await receiveBatch(tx, {
      tenantId: args.tenantId,
      productId: args.productId,
      variantId: args.variantId ?? null,
      branchId: args.branchId,
      batchNo: 'UNKNOWN',
      expiryDate: null,
      quantity: remaining,
    });
  }
}

export async function receiveSerials(
  tx: Tx,
  args: {
    tenantId: string;
    productId: string;
    variantId?: string | null;
    branchId?: string | null;
    warehouseId?: string | null;
    serialNos: string[];
    expectedQuantity: number;
    purchaseId?: string | null;
    warrantyMonths: number;
  },
): Promise<void> {
  const serials = args.serialNos.map((s) => s.trim()).filter(Boolean);
  if (serials.length !== args.expectedQuantity) {
    throw new UnprocessableEntityException(
      `Serial-tracked product needs exactly ${args.expectedQuantity} serial/IMEI numbers, got ${serials.length}`,
    );
  }
  if (new Set(serials).size !== serials.length) {
    throw new ConflictException('Duplicate serial/IMEI in payload');
  }
  const existing = await tx.serialUnit.findMany({
    where: { tenantId: args.tenantId, serialNo: { in: serials } },
    select: { serialNo: true },
  });
  if (existing.length > 0) {
    throw new ConflictException(
      `Serial/IMEI already exists: ${existing.map((e) => e.serialNo).join(', ')}`,
    );
  }
  await tx.serialUnit.createMany({
    data: serials.map((serialNo) => ({
      tenantId: args.tenantId,
      productId: args.productId,
      variantId: args.variantId ?? null,
      branchId: args.branchId ?? null,
      warehouseId: args.warehouseId ?? null,
      serialNo,
      status: 'IN_STOCK' as const,
      purchaseId: args.purchaseId ?? null,
      warrantyMonths: args.warrantyMonths,
    })),
  });
}

export async function validateSerialsForSale(
  tx: Tx,
  args: {
    tenantId: string;
    productId: string;
    variantId?: string | null;
    branchId: string;
    serialNos: string[];
    expectedQuantity: number;
    label: string;
  },
): Promise<string[]> {
  const serials = (args.serialNos ?? []).map((s) => s.trim()).filter(Boolean);
  if (serials.length !== args.expectedQuantity) {
    throw new UnprocessableEntityException(
      `${args.label} is serial-tracked: provide exactly ${args.expectedQuantity} serial/IMEI numbers`,
    );
  }
  const rows = await tx.serialUnit.findMany({
    where: { tenantId: args.tenantId, serialNo: { in: serials } },
  });
  for (const serialNo of serials) {
    const row = rows.find((r) => r.serialNo === serialNo);
    if (
      !row ||
      row.productId !== args.productId ||
      (row.variantId ?? null) !== (args.variantId ?? null) ||
      row.branchId !== args.branchId ||
      row.status !== 'IN_STOCK'
    ) {
      throw new UnprocessableEntityException(
        `Serial/IMEI ${serialNo} is not in stock at this branch for ${args.label}`,
      );
    }
  }
  return serials;
}

export async function markSerialsSold(
  tx: Tx,
  args: {
    tenantId: string;
    serialNos: string[];
    saleId: string;
    saleItemId: string;
    warrantyMonths: number;
  },
): Promise<void> {
  if (args.serialNos.length === 0) return;
  const soldAt = new Date();
  const warrantyExpiresAt = new Date(soldAt);
  warrantyExpiresAt.setMonth(warrantyExpiresAt.getMonth() + args.warrantyMonths);
  await tx.serialUnit.updateMany({
    where: { tenantId: args.tenantId, serialNo: { in: args.serialNos } },
    data: {
      status: 'SOLD',
      saleId: args.saleId,
      saleItemId: args.saleItemId,
      soldAt,
      warrantyMonths: args.warrantyMonths,
      warrantyExpiresAt: args.warrantyMonths > 0 ? warrantyExpiresAt : null,
    },
  });
}

/** Returned serials go back IN_STOCK (warranty clock cleared) so they can
 * be resold; the sale link is kept for provenance until the next sale. */
export async function returnSerials(
  tx: Tx,
  args: { tenantId: string; serialNos: string[]; quantity: number },
): Promise<void> {
  const candidates = await tx.serialUnit.findMany({
    where: {
      tenantId: args.tenantId,
      serialNo: { in: args.serialNos },
      status: 'SOLD',
    },
    take: args.quantity,
  });
  if (candidates.length === 0) return;
  await tx.serialUnit.updateMany({
    where: { id: { in: candidates.map((c) => c.id) } },
    data: { status: 'IN_STOCK', soldAt: null, warrantyExpiresAt: null },
  });
}
