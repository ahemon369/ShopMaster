import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Prisma } from '@shopmaster/db';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import { applyBankDelta, assertMethodBankAccount } from '../../common/bank';
import { bdtTaka } from '../../common/money';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { mergedBusinessSettings } from '../../common/business-settings';
import { applyStockDelta } from '../../common/stock-ledger';
import { receiveBatch, receiveSerials } from '../../common/specialized-stock';
import { toBaseQuantity, unitFactor } from '@shopmaster/shared';
import { NotificationService } from '../notifications/notifications.module';
import { PrismaService } from '../prisma/prisma.service';
import { dec, poishaOf } from '../sales/sales.service';
import type {
  CreatePurchaseDto,
  CreatePurchaseReturnDto,
  ListPurchasesQueryDto,
  PurchaseItemInputDto,
  PurchaseReportQueryDto,
  ReceivePurchaseDto,
  SupplierPaymentDto,
  UpdatePurchaseDto,
} from './purchases.dto';
import { serializePurchase, serializeSupplier } from './serialize';

/**
 * Purchase + supplier payments (Phase 9). Money rules (integer poisha
 * server-side, Decimal taka storage — same convention as POS):
 *
 *   subtotal       = Σ orderedQty × unitCost
 *   discountAmount = line discounts + invoice discount
 *   tax            = round((subtotal − discount) × taxRate%)
 *   totalAmount    = subtotal − discount + tax        (ordered value)
 *
 * Accrual / payable recognition: a supplier payable is recognised only
 * as goods are RECEIVED, proportionally:
 *   receivedNet   = Σ receivedQty×unitCost − proportional line discount
 *   receivedValue = round(receivedNet × total / Σ lineTotal)
 *                   (invoice discount + tax allocated proportionally;
 *                   fully received therefore equals totalAmount exactly)
 *   returnedAmount likewise from returnedQty.
 *   recognised    = receivedValue − returnedAmount
 *   dueAmount     = max(recognised − paidAmount, 0)
 * Supplier.currentBalance (positive = shop owes, negative = advance):
 *   opening + Σ recognised − Σ(payments OUT − refunds IN)
 * Payments may exceed current due: the excess is advance credit. Supplier
 * payments allocate oldest-due-first; unallocated advance is automatically
 * applied (allocated to paidAmount) when later goods are received.
 * Purchase returns settle in order: due reduction first, then either a
 * refund Payment IN (refundMethod given) or advance credit.
 *
 * Accounting connection: receiving increases inventory (stock ledger
 * PURCHASE) and supplier payable; paying records Payment OUT. Purchases
 * are NOT expenses — dashboard profit already charges COGS at sale time,
 * so counting purchases as expenses would double-count (Phase 6 formula
 * unchanged). Cash-out is visible in dashboard payment statistics (OUT).
 */

type Tx = Prisma.TransactionClient;

const pctOf = (basePoisha: number, percent: number): number =>
  Math.round((basePoisha * percent) / 100);

const PURCHASE_INCLUDE = {
  items: { orderBy: { createdAt: 'asc' } },
  payments: { orderBy: { paidAt: 'asc' } },
  returns: { orderBy: { createdAt: 'asc' } },
  supplier: true,
  branch: { select: { id: true, name: true, code: true } },
  warehouse: { select: { id: true, name: true, code: true, branchId: true } },
} as const;

interface ResolvedLine {
  productId: string;
  variantId: string | null;
  productName: string;
  trackStock: boolean;
  quantity: number;
  unitCostPoisha: number;
  discountPercent: number;
  lineDiscountPoisha: number;
  lineTotalPoisha: number;
  batchNo: string | null;
  expiryDate: Date | null;
  displayQuantity: number | null;
  displayUnit: string | null;
  grossPoisha: number;
  serialNos: string[];
}

interface Totals {
  subtotal: number;
  discountAmount: number;
  taxAmount: number;
  total: number;
}

/** Dhaka business date YYYY-MM-DD -> UTC instant of Dhaka midnight. */
function dhakaDayStart(date: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!) - 6 * 60 * 60 * 1000);
}
function dhakaToday(): string {
  return new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}

@Injectable()
export class PurchasesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccess: BranchAccessService,
    private readonly notifications: NotificationService,
  ) {}

  private tenant(user: AuthenticatedUser) {
    return this.prisma.tenant(user.tenantId);
  }

  private async settings(tenantId: string) {
    const tenant = await this.prisma.db.tenant.findUnique({
      where: { id: tenantId },
      select: { settings: true },
    });
    return mergedBusinessSettings(tenant?.settings);
  }

  // ------------------------------------------------------------ validation

  private async assertSupplier(user: AuthenticatedUser, supplierId: string) {
    const supplier = await this.tenant(user).supplier.findFirst({
      where: { id: supplierId, deletedAt: null },
    });
    if (!supplier) throw new NotFoundException('Supplier not found');
    if (!supplier.isActive) {
      throw new UnprocessableEntityException('Supplier is archived');
    }
    return supplier;
  }

  private async assertDestination(
    user: AuthenticatedUser,
    branchId?: string | null,
    warehouseId?: string | null,
  ): Promise<{ branchId: string | null; warehouseId: string | null; label: string }> {
    if ((branchId && warehouseId) || (!branchId && !warehouseId)) {
      throw new BadRequestException('Exactly one of branchId / warehouseId is required');
    }
    if (branchId) {
      const branch = await this.tenant(user).branch.findFirst({
        where: { id: branchId, deletedAt: null },
        select: { id: true, name: true, isActive: true },
      });
      if (!branch) throw new NotFoundException('Branch not found');
      await this.branchAccess.assertBranchAccess(user, branchId);
      return { branchId, warehouseId: null, label: branch.name };
    }
    const warehouse = await this.tenant(user).warehouse.findFirst({
      where: { id: warehouseId!, deletedAt: null },
      select: { id: true, name: true, branchId: true, isActive: true },
    });
    if (!warehouse) throw new NotFoundException('Warehouse not found');
    if (warehouse.branchId) {
      // Branch-restricted users only use warehouses of their branches
      // (mirrors Phase 8 warehouse access); unlinked warehouses are shared.
      const allowed = await this.branchAccess.allowedBranchIds(user);
      if (allowed !== null && !allowed.includes(warehouse.branchId)) {
        throw new ForbiddenException('You do not have access to this warehouse');
      }
    }
    return { branchId: null, warehouseId: warehouseId!, label: warehouse.name };
  }

  private async resolveLines(
    user: AuthenticatedUser,
    inputs: PurchaseItemInputDto[],
  ): Promise<ResolvedLine[]> {
    const db = this.tenant(user);
    const lines: ResolvedLine[] = [];
    for (const input of inputs) {
      const product = await db.product.findFirst({
        where: { id: input.productId, deletedAt: null },
      });
      if (!product) throw new NotFoundException(`Product not found: ${input.productId}`);
      let variant = null;
      if (input.variantId) {
        variant = await db.productVariant.findFirst({
          where: { id: input.variantId, productId: product.id, deletedAt: null },
        });
        if (!variant) throw new NotFoundException(`Variant not found: ${input.variantId}`);
      }
      const unitCostPoisha =
        input.unitCost !== undefined
          ? poishaOf(input.unitCost)
          : (variant?.costPricePoisha ?? product.costPricePoisha);
      const discountPercent = input.discountPercent ?? 0;
      // Phase 11 weight: quantity stored in base units, unitCost per
      // display unit (kg/litre); gross from exact display quantity.
      let quantity: number;
      let displayQuantity: number | null = null;
      let displayUnit: string | null = null;
      let gross: number;
      if (product.sellByWeight) {
        displayUnit = (input.displayUnit ?? product.displayUnitCode ?? 'kg').toLowerCase();
        const factor = unitFactor(displayUnit);
        if (!factor) throw new BadRequestException(`Unknown display unit: ${displayUnit}`);
        displayQuantity =
          input.quantityDecimal ?? (input.quantity != null ? input.quantity / factor.factor : null);
        if (displayQuantity == null || displayQuantity <= 0) {
          throw new BadRequestException(`quantityDecimal is required for weight product ${product.name}`);
        }
        quantity = toBaseQuantity(displayQuantity, displayUnit);
        gross = Math.round(unitCostPoisha * displayQuantity);
      } else {
        if (input.quantity == null && input.quantityDecimal == null) {
          throw new BadRequestException(`quantity is required for ${product.name}`);
        }
        quantity = input.quantity ?? Math.round(input.quantityDecimal!);
        gross = quantity * unitCostPoisha;
      }
      const lineDiscountPoisha = pctOf(gross, discountPercent);
      lines.push({
        productId: product.id,
        variantId: variant?.id ?? null,
        productName: variant ? `${product.name} (${variant.name})` : product.name,
        trackStock: product.trackStock,
        quantity,
        unitCostPoisha,
        discountPercent,
        lineDiscountPoisha,
        lineTotalPoisha: gross - lineDiscountPoisha,
        batchNo: input.batchNo?.trim() || null,
        expiryDate: input.expiryDate ? dhakaDayStart(input.expiryDate) : null,
        displayQuantity,
        displayUnit,
        grossPoisha: gross,
        serialNos: input.serialNos ?? [],
      });
    }
    return lines;
  }

  private computeTotals(
    lines: ResolvedLine[],
    discountPercent: number | undefined,
    discountAmountTaka: number | undefined,
    taxRatePercent: number,
  ): Totals {
    if (discountPercent !== undefined && discountAmountTaka !== undefined) {
      throw new BadRequestException('Give discountPercent XOR discountAmount, not both');
    }
    const subtotal = lines.reduce((sum, l) => sum + l.grossPoisha, 0);
    const lineDiscount = lines.reduce((sum, l) => sum + l.lineDiscountPoisha, 0);
    const afterLine = subtotal - lineDiscount;
    const invoiceDiscount =
      discountPercent !== undefined
        ? pctOf(afterLine, discountPercent)
        : Math.min(poishaOf(discountAmountTaka ?? 0), afterLine);
    const discountAmount = lineDiscount + invoiceDiscount;
    const taxAmount = pctOf(subtotal - discountAmount, taxRatePercent);
    return { subtotal, discountAmount, taxAmount, total: subtotal - discountAmount + taxAmount };
  }

  /**
   * Proportional recognised values from current received/returned
   * quantities. Recomputed from scratch each time so partial receives
   * never accumulate rounding drift; fully received = totalAmount exact.
   */
  private recognisedValues(
    purchase: { subtotal: unknown; discountAmount: unknown; totalAmount: unknown },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    items: any[],
  ): { receivedValue: number; returnedAmount: number; recognised: number } {
    // Denominator is Σ lineTotal (after line discounts, before invoice
    // discount/tax) so the invoice discount + tax share is allocated
    // proportionally and full receipt recognises totalAmount exactly.
    const netOrdered = items.reduce(
      (sum: number, i: { lineTotal: unknown }) => sum + poishaOf(i.lineTotal),
      0,
    );
    const total = poishaOf(purchase.totalAmount);
    if (netOrdered <= 0 || total <= 0) {
      return { receivedValue: 0, returnedAmount: 0, recognised: 0 };
    }
    const proportional = (qtyOf: (item: never) => number): number => {
      let net = 0;
      for (const item of items) {
        const qty = qtyOf(item as never);
        if (qty <= 0) continue;
        const gross = Math.round(((poishaOf(item.lineTotal) + poishaOf(item.discountAmount)) * qty) / item.quantity);
        const lineDiscShare = Math.round((poishaOf(item.discountAmount) * qty) / item.quantity);
        net += gross - lineDiscShare;
      }
      return Math.round((net * total) / netOrdered);
    };
    const receivedValue = proportional((i: { receivedQuantity: number }) => i.receivedQuantity);
    const returnedAmount = proportional((i: { returnedQuantity: number }) => i.returnedQuantity);
    return { receivedValue, returnedAmount, recognised: receivedValue - returnedAmount };
  }

  private paymentStatus(recognised: number, paid: number, due: number): string {
    if (due > 0) return paid > 0 ? 'PARTIALLY_PAID' : 'UNPAID';
    if (recognised > 0) return 'PAID';
    return paid > 0 ? 'PARTIALLY_PAID' : 'UNPAID'; // advance paid, nothing received yet
  }

  private async lockSupplier(tx: Tx, tenantId: string, supplierId: string): Promise<number> {
    const rows = await tx.$queryRaw<{ currentBalance: string }[]>`
      SELECT "currentBalance"::text AS "currentBalance" FROM "Supplier"
      WHERE "id" = ${supplierId} AND "tenantId" = ${tenantId} AND "deletedAt" IS NULL
      FOR UPDATE`;
    if (!rows[0]) throw new NotFoundException('Supplier not found');
    return poishaOf(rows[0].currentBalance);
  }

  private async lockPurchase(tx: Tx, tenantId: string, purchaseId: string) {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "Purchase"
      WHERE "id" = ${purchaseId} AND "tenantId" = ${tenantId} AND "deletedAt" IS NULL
      FOR UPDATE`;
    if (!rows[0]) throw new NotFoundException('Purchase not found');
    const purchase = await tx.purchase.findUnique({
      where: { id: purchaseId },
      include: { items: { orderBy: { createdAt: 'asc' } } },
    });
    return purchase!;
  }

  /** Unallocated supplier advance: payments made but not yet allocated to
   * any purchase's paidAmount. Applied automatically on goods receiving. */
  private async advancePool(tx: Tx, tenantId: string, supplierId: string): Promise<number> {
    const [out, inn, allocated] = await Promise.all([
      tx.payment.aggregate({
        where: { tenantId, supplierId, direction: 'OUT' },
        _sum: { amount: true },
      }),
      tx.payment.aggregate({
        where: { tenantId, supplierId, direction: 'IN' },
        _sum: { amount: true },
      }),
      tx.purchase.aggregate({
        where: { tenantId, supplierId, deletedAt: null },
        _sum: { paidAmount: true },
      }),
    ]);
    const pool =
      poishaOf(out._sum.amount) - poishaOf(inn._sum.amount) - poishaOf(allocated._sum.paidAmount);
    return Math.max(pool, 0);
  }

  private async detail(user: AuthenticatedUser, purchaseId: string) {
    const purchase = await this.tenant(user).purchase.findFirst({
      where: { id: purchaseId, deletedAt: null },
      include: PURCHASE_INCLUDE,
    });
    if (!purchase) throw new NotFoundException('Purchase not found');
    if (purchase.branchId) {
      await this.branchAccess.assertBranchAccess(user, purchase.branchId);
    }
    return serializePurchase(purchase);
  }

  // ---------------------------------------------------------------- create

  async create(user: AuthenticatedUser, dto: CreatePurchaseDto) {
    const supplier = await this.assertSupplier(user, dto.supplierId);
    const destination = await this.assertDestination(user, dto.branchId, dto.warehouseId);
    const settings = await this.settings(user.tenantId);
    const lines = await this.resolveLines(user, dto.items);
    const taxRatePercent = dto.taxRatePercent ?? settings.taxRatePercent ?? 0;
    const totals = this.computeTotals(
      lines,
      dto.discountPercent,
      dto.discountAmount,
      taxRatePercent,
    );
    const receiveImmediately = dto.receiveImmediately === true;
    const status = receiveImmediately ? 'RECEIVED' : (dto.status ?? 'ORDERED');

    const purchaseId = await this.prisma.db.$transaction(async (tx) => {
      // Purchase number counter (same pattern as invoice numbering):
      // lock inside the transaction, rollbacks leave no gaps.
      await tx.$executeRaw`
        INSERT INTO "TenantCounter" ("id","tenantId","key","value","createdAt","updatedAt")
        VALUES (gen_random_uuid()::text, ${user.tenantId}, 'PURCHASE', 0, now(), now())
        ON CONFLICT ("tenantId","key") DO NOTHING`;
      const counterRows = await tx.$queryRaw<{ id: string; value: number }[]>`
        SELECT "id","value" FROM "TenantCounter"
        WHERE "tenantId" = ${user.tenantId} AND "key" = 'PURCHASE' FOR UPDATE`;
      const counter = counterRows[0]!;
      const prefix =
        (settings.purchasePrefix || 'PO').replace(/[^A-Za-z0-9-]/g, '').slice(0, 10) || 'PO';
      let next = counter.value;
      let purchaseNo = '';
      for (;;) {
        next += 1;
        purchaseNo = `${prefix}-${String(next).padStart(6, '0')}`;
        const clash = await tx.purchase.findFirst({
          where: { tenantId: user.tenantId, purchaseNo },
          select: { id: true },
        });
        if (!clash) break;
      }
      await tx.tenantCounter.update({ where: { id: counter.id }, data: { value: next } });

      const purchase = await tx.purchase.create({
        data: {
          tenantId: user.tenantId,
          branchId: destination.branchId,
          warehouseId: destination.warehouseId,
          supplierId: supplier.id,
          createdByMembershipId: user.membershipId,
          purchaseNo,
          supplierInvoiceNo: dto.supplierInvoiceNo?.trim() || null,
          status,
          paymentStatus: 'UNPAID',
          subtotal: dec(totals.subtotal),
          discountAmount: dec(totals.discountAmount),
          taxAmount: dec(totals.taxAmount),
          totalAmount: dec(totals.total),
          taxRatePercent: taxRatePercent.toFixed(2),
          note: dto.note?.trim() || null,
          purchasedAt: dto.purchasedAt ? dhakaDayStart(dto.purchasedAt) : new Date(),
          expectedDate: dto.expectedDate ? dhakaDayStart(dto.expectedDate) : null,
          items: {
            create: lines.map((l) => ({
              tenantId: user.tenantId,
              productId: l.productId,
              variantId: l.variantId,
              productName: l.productName,
              quantity: l.quantity,
              receivedQuantity: receiveImmediately ? l.quantity : 0,
              unitCost: dec(l.unitCostPoisha),
              discountAmount: dec(l.lineDiscountPoisha),
              lineTotal: dec(l.lineTotalPoisha),
              batchNo: l.batchNo,
              expiryDate: l.expiryDate,
              displayQuantity: l.displayQuantity != null ? String(l.displayQuantity) : null,
              displayUnit: l.displayUnit,
            })),
          },
        },
        include: { items: true },
      });

      if (receiveImmediately) {
        await this.applyReceiving(tx, user, purchase, purchase.items, {
          updateCostPrice: dto.updateCostPrice === true,
          allowNegative: settings.allowNegativeStock === true,
          serialsByItem: new Map(purchase.items.map((item, i) => [item.id, lines[i]?.serialNos ?? []])),
        });
      }
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: receiveImmediately ? 'purchase.create_received' : 'purchase.create',
          entityType: 'Purchase',
          entityId: purchase.id,
          metadata: {
            purchaseNo,
            supplierId: supplier.id,
            status,
            total: dec(totals.total),
            destination: destination.label,
          },
        },
      });
      return purchase.id;
    });
    return this.detail(user, purchaseId);
  }

  /**
   * Shared receiving core (direct invoice + goods receiving): stock-in
   * with PURCHASE ledger movements, recognised payable delta to supplier
   * balance, advance-pool allocation, purchase due/status recompute.
   * `items` must already carry their NEW receivedQuantity values;
   * `previousRecognised` is the recognised value before this receive.
   */
  private async applyReceiving(
    tx: Tx,
    user: AuthenticatedUser,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    purchase: any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    items: any[],
    opts: {
      updateCostPrice: boolean;
      allowNegative: boolean;
      receivedNow?: Map<string, number>;
      previousRecognised?: number;
      serialsByItem?: Map<string, string[]>;
      batchByItem?: Map<string, { batchNo?: string; expiryDate?: string }>;
    },
  ) {
    const location = purchase.branchId
      ? { branchId: purchase.branchId as string }
      : { warehouseId: purchase.warehouseId as string };
    // Stock in, sorted locks to avoid deadlocks.
    const sorted = [...items].sort((a, b) =>
      `${a.productId}|${a.variantId ?? ''}`.localeCompare(`${b.productId}|${b.variantId ?? ''}`),
    );
    for (const item of sorted) {
      const qty = opts.receivedNow ? (opts.receivedNow.get(item.id) ?? 0) : item.receivedQuantity;
      if (qty <= 0) continue;
      const product = await tx.product.findUnique({
        where: { id: item.productId },
        select: { tenantId: true, trackStock: true, trackBatchExpiry: true, trackSerial: true, warrantyMonths: true },
      });
      // Phase 15 defense-in-depth: item was tenant-validated at PO
      // creation, but never trust a stored FK across tenants.
      if (product && product.tenantId !== user.tenantId) {
        throw new NotFoundException('Product not found');
      }
      if (product?.trackStock) {
        const { after } = await applyStockDelta(tx, {
          tenantId: user.tenantId,
          location,
          productId: item.productId,
          variantId: item.variantId,
          delta: qty,
          allowNegative: opts.allowNegative,
          label: item.productName,
        });
        await tx.stockMovement.create({
          data: {
            tenantId: user.tenantId,
            branchId: purchase.branchId ?? null,
            warehouseId: purchase.warehouseId ?? null,
            productId: item.productId,
            variantId: item.variantId,
            type: 'PURCHASE',
            quantityDelta: qty,
            balanceAfter: after,
            reason: `Goods received ${purchase.purchaseNo}`,
            referenceType: 'PURCHASE',
            referenceId: purchase.id,
            createdByMembershipId: user.membershipId,
          },
        });
        if (product.trackBatchExpiry) {
          const override = opts.batchByItem?.get(item.id);
          await receiveBatch(tx, {
            tenantId: user.tenantId,
            productId: item.productId,
            variantId: item.variantId,
            branchId: purchase.branchId ?? null,
            warehouseId: purchase.warehouseId ?? null,
            batchNo: override?.batchNo?.trim() || item.batchNo || purchase.purchaseNo,
            expiryDate: override?.expiryDate
              ? dhakaDayStart(override.expiryDate)
              : (item.expiryDate ?? null),
            quantity: qty,
            costPrice: String(item.unitCost),
          });
        }
        if (product.trackSerial) {
          await receiveSerials(tx, {
            tenantId: user.tenantId,
            productId: item.productId,
            variantId: item.variantId,
            branchId: purchase.branchId ?? null,
            warehouseId: purchase.warehouseId ?? null,
            serialNos: opts.serialsByItem?.get(item.id) ?? [],
            expectedQuantity: qty,
            purchaseId: purchase.id,
            warrantyMonths: product.warrantyMonths,
          });
        }
      }
      if (opts.updateCostPrice) {
        const costPoisha = poishaOf(item.unitCost);
        if (item.variantId) {
          await tx.productVariant.update({
            where: { id: item.variantId },
            data: { costPricePoisha: costPoisha, costPrice: dec(costPoisha) },
          });
        } else {
          await tx.product.update({
            where: { id: item.productId },
            data: { costPricePoisha: costPoisha },
          });
        }
      }
    }

    const values = this.recognisedValues(purchase, items);
    const previousRecognised = opts.previousRecognised ?? 0;
    const recognisedDelta = values.recognised - previousRecognised;

    // Supplier payable += recognised delta; then allocate any unallocated
    // advance pool against the new due.
    const balance = await this.lockSupplier(tx, user.tenantId, purchase.supplierId);
    let paid = poishaOf(purchase.paidAmount);
    const dueBeforePool = Math.max(values.recognised - paid, 0);
    if (dueBeforePool > 0) {
      const pool = await this.advancePool(tx, user.tenantId, purchase.supplierId);
      const applied = Math.min(pool, dueBeforePool);
      paid += applied;
    }
    const due = Math.max(values.recognised - paid, 0);
    const allReceived = items.every(
      (i: { receivedQuantity: number; quantity: number }) => i.receivedQuantity >= i.quantity,
    );
    const anyReceived = items.some((i: { receivedQuantity: number }) => i.receivedQuantity > 0);
    await tx.supplier.update({
      where: { id: purchase.supplierId },
      data: { currentBalance: dec(balance + recognisedDelta) },
    });
    await tx.purchase.update({
      where: { id: purchase.id },
      data: {
        status: allReceived ? 'RECEIVED' : anyReceived ? 'PARTIALLY_RECEIVED' : purchase.status,
        receivedValue: dec(values.receivedValue),
        returnedAmount: dec(values.returnedAmount),
        paidAmount: dec(paid),
        dueAmount: dec(due),
        paymentStatus: this.paymentStatus(values.recognised, paid, due) as never,
        receivedAt: anyReceived ? new Date() : purchase.receivedAt,
      },
    });
    return { ...values, paid, due };
  }

  // ------------------------------------------------------------------ read

  async list(user: AuthenticatedUser, query: ListPurchasesQueryDto) {
    const allowed = await this.branchAccess.allowedBranchIds(user);
    if (query.branchId) await this.branchAccess.assertBranchAccess(user, query.branchId);
    const search = query.search?.trim();
    const where = {
      deletedAt: null,
      ...(query.supplierId ? { supplierId: query.supplierId } : {}),
      ...(query.branchId ? { branchId: query.branchId } : {}),
      ...(query.warehouseId ? { warehouseId: query.warehouseId } : {}),
      ...(query.status ? { status: query.status as never } : {}),
      ...(query.paymentStatus ? { paymentStatus: query.paymentStatus as never } : {}),
      ...(query.from || query.to
        ? {
            purchasedAt: {
              ...(query.from ? { gte: dhakaDayStart(query.from) } : {}),
              ...(query.to ? { lt: dhakaDayStart(addDays(query.to, 1)) } : {}),
            },
          }
        : {}),
      // Branch-restricted members see their branches + warehouse purchases.
      ...(allowed !== null && !query.branchId
        ? { OR: [{ branchId: { in: allowed } }, { branchId: null }] }
        : {}),
      ...(search
        ? {
            AND: [
              {
                OR: [
                  { purchaseNo: { contains: search, mode: 'insensitive' as const } },
                  { supplierInvoiceNo: { contains: search, mode: 'insensitive' as const } },
                  { supplier: { name: { contains: search, mode: 'insensitive' as const } } },
                ],
              },
            ],
          }
        : {}),
    };
    const db = this.tenant(user);
    const [items, total, sums] = await Promise.all([
      db.purchase.findMany({
        where,
        orderBy: [{ purchasedAt: 'desc' }, { createdAt: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: {
          supplier: { select: { id: true, name: true, phone: true } },
          branch: { select: { id: true, name: true, code: true } },
          warehouse: { select: { id: true, name: true, code: true } },
          _count: { select: { items: true } },
        },
      }),
      db.purchase.count({ where }),
      db.purchase.aggregate({
        where: { ...where, status: { not: 'CANCELLED' } },
        _sum: { totalAmount: true, receivedValue: true, returnedAmount: true, dueAmount: true },
      }),
    ]);
    return {
      items: items.map((p) => serializePurchase(p)),
      total,
      page: query.page,
      pageSize: query.pageSize,
      sums: {
        totalAmount: dec(poishaOf(sums._sum.totalAmount)),
        recognisedValue: dec(
          poishaOf(sums._sum.receivedValue) - poishaOf(sums._sum.returnedAmount),
        ),
        dueAmount: dec(poishaOf(sums._sum.dueAmount)),
      },
    };
  }

  async get(user: AuthenticatedUser, purchaseId: string) {
    return this.detail(user, purchaseId);
  }

  // ------------------------------------------------------- draft lifecycle

  async updateDraft(user: AuthenticatedUser, purchaseId: string, dto: UpdatePurchaseDto) {
    const existing = await this.tenant(user).purchase.findFirst({
      where: { id: purchaseId, deletedAt: null },
      include: { items: true },
    });
    if (!existing) throw new NotFoundException('Purchase not found');
    if (existing.status !== 'DRAFT') {
      throw new UnprocessableEntityException('Only DRAFT purchases can be edited');
    }
    if (existing.branchId) await this.branchAccess.assertBranchAccess(user, existing.branchId);
    const supplierId = dto.supplierId ?? existing.supplierId!;
    await this.assertSupplier(user, supplierId);
    const branchId = dto.branchId ?? (dto.warehouseId ? null : existing.branchId);
    const warehouseId = dto.warehouseId ?? (dto.branchId ? null : existing.warehouseId);
    const destination = await this.assertDestination(user, branchId, warehouseId);
    const settings = await this.settings(user.tenantId);
    const taxRatePercent = dto.taxRatePercent ?? Number(existing.taxRatePercent);
    const lines = dto.items
      ? await this.resolveLines(user, dto.items)
      : existing.items.map((i) => ({
          productId: i.productId,
          variantId: i.variantId,
          productName: i.productName,
          trackStock: true,
          quantity: i.quantity,
          unitCostPoisha: poishaOf(i.unitCost),
          discountPercent: 0,
          lineDiscountPoisha: poishaOf(i.discountAmount),
          lineTotalPoisha: poishaOf(i.lineTotal),
          batchNo: i.batchNo,
          expiryDate: i.expiryDate,
          displayQuantity: i.displayQuantity != null ? Number(i.displayQuantity) : null,
          displayUnit: i.displayUnit,
          grossPoisha: poishaOf(i.lineTotal) + poishaOf(i.discountAmount),
          serialNos: [],
        }));
    // When items are not replaced, keep stored totals unless discount/tax
    // inputs were explicitly given (line discount % is not stored).
    const totals =
      dto.items ||
      dto.discountPercent !== undefined ||
      dto.discountAmount !== undefined ||
      dto.taxRatePercent !== undefined
        ? this.computeTotals(
            lines,
            dto.discountPercent,
            dto.discountAmount ?? (dto.items ? undefined : undefined),
            taxRatePercent,
          )
        : {
            subtotal: poishaOf(existing.subtotal),
            discountAmount: poishaOf(existing.discountAmount),
            taxAmount: poishaOf(existing.taxAmount),
            total: poishaOf(existing.totalAmount),
          };
    await this.prisma.db.$transaction(async (tx) => {
      if (dto.items) {
        await tx.purchaseItem.deleteMany({ where: { purchaseId, tenantId: user.tenantId } });
        await tx.purchaseItem.createMany({
          data: lines.map((l) => ({
            tenantId: user.tenantId,
            purchaseId,
            productId: l.productId,
            variantId: l.variantId,
            productName: l.productName,
            quantity: l.quantity,
            unitCost: dec(l.unitCostPoisha),
            discountAmount: dec(l.lineDiscountPoisha),
            lineTotal: dec(l.lineTotalPoisha),
            batchNo: l.batchNo,
            expiryDate: l.expiryDate,
            displayQuantity: l.displayQuantity != null ? String(l.displayQuantity) : null,
            displayUnit: l.displayUnit,
          })),
        });
      }
      await tx.purchase.update({
        where: { id: purchaseId },
        data: {
          supplierId,
          branchId: destination.branchId,
          warehouseId: destination.warehouseId,
          subtotal: dec(totals.subtotal),
          discountAmount: dec(totals.discountAmount),
          taxAmount: dec(totals.taxAmount),
          totalAmount: dec(totals.total),
          taxRatePercent: taxRatePercent.toFixed(2),
          ...(dto.supplierInvoiceNo !== undefined
            ? { supplierInvoiceNo: dto.supplierInvoiceNo.trim() || null }
            : {}),
          ...(dto.expectedDate ? { expectedDate: dhakaDayStart(dto.expectedDate) } : {}),
          ...(dto.note !== undefined ? { note: dto.note.trim() || null } : {}),
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'purchase.update_draft',
          entityType: 'Purchase',
          entityId: purchaseId,
          metadata: { purchaseNo: existing.purchaseNo, total: dec(totals.total) },
        },
      });
      void settings;
    });
    return this.detail(user, purchaseId);
  }

  async order(user: AuthenticatedUser, purchaseId: string) {
    const purchase = await this.tenant(user).purchase.findFirst({
      where: { id: purchaseId, deletedAt: null },
      select: { id: true, status: true, branchId: true, purchaseNo: true },
    });
    if (!purchase) throw new NotFoundException('Purchase not found');
    if (purchase.branchId) await this.branchAccess.assertBranchAccess(user, purchase.branchId);
    if (purchase.status !== 'DRAFT') {
      throw new UnprocessableEntityException(`Cannot order a ${purchase.status} purchase`);
    }
    await this.tenant(user).purchase.updateMany({
      where: { id: purchaseId },
      data: { status: 'ORDERED' },
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'purchase.order',
      entityType: 'Purchase',
      entityId: purchaseId,
      metadata: { purchaseNo: purchase.purchaseNo },
    });
    return this.detail(user, purchaseId);
  }

  async cancel(user: AuthenticatedUser, purchaseId: string) {
    await this.prisma.db.$transaction(async (tx) => {
      const purchase = await this.lockPurchase(tx, user.tenantId, purchaseId);
      if (purchase.branchId) await this.branchAccess.assertBranchAccess(user, purchase.branchId);
      if (purchase.status === 'CANCELLED') {
        throw new UnprocessableEntityException('Purchase is already cancelled');
      }
      if (purchase.items.some((i) => i.receivedQuantity > 0)) {
        throw new UnprocessableEntityException(
          'Goods already received — return them to the supplier instead of cancelling',
        );
      }
      // Any advance allocated to this PO returns to the unallocated pool
      // (supplier balance unchanged; it stays as advance credit).
      await tx.purchase.update({
        where: { id: purchaseId },
        data: {
          status: 'CANCELLED',
          paidAmount: dec(0),
          dueAmount: dec(0),
          paymentStatus: 'UNPAID',
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'purchase.cancel',
          entityType: 'Purchase',
          entityId: purchaseId,
          metadata: {
            purchaseNo: purchase.purchaseNo,
            advanceFreed: dec(poishaOf(purchase.paidAmount)),
          },
        },
      });
    });
    return this.detail(user, purchaseId);
  }

  async deleteDraft(user: AuthenticatedUser, purchaseId: string) {
    const purchase = await this.tenant(user).purchase.findFirst({
      where: { id: purchaseId, deletedAt: null },
      include: { items: { select: { receivedQuantity: true } } },
    });
    if (!purchase) throw new NotFoundException('Purchase not found');
    if (purchase.branchId) await this.branchAccess.assertBranchAccess(user, purchase.branchId);
    if (purchase.status !== 'DRAFT') {
      throw new UnprocessableEntityException('Only DRAFT purchases can be deleted; cancel instead');
    }
    if (poishaOf(purchase.paidAmount) > 0) {
      throw new UnprocessableEntityException(
        'Advance payment is allocated to this draft — cancel it to free the advance first',
      );
    }
    await this.tenant(user).purchase.updateMany({
      where: { id: purchaseId },
      data: { deletedAt: new Date(), status: 'CANCELLED' },
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'purchase.delete_draft',
      entityType: 'Purchase',
      entityId: purchaseId,
      metadata: { purchaseNo: purchase.purchaseNo },
    });
    return { id: purchaseId, deleted: true };
  }

  // --------------------------------------------------------- goods receive

  async receive(user: AuthenticatedUser, purchaseId: string, dto: ReceivePurchaseDto) {
    const settings = await this.settings(user.tenantId);
    await this.prisma.db.$transaction(async (tx) => {
      const purchase = await this.lockPurchase(tx, user.tenantId, purchaseId);
      if (purchase.branchId) await this.branchAccess.assertBranchAccess(user, purchase.branchId);
      if (purchase.status === 'DRAFT') {
        throw new UnprocessableEntityException('Order the purchase before receiving goods');
      }
      if (purchase.status === 'CANCELLED') {
        throw new UnprocessableEntityException('Cannot receive against a cancelled purchase');
      }
      if (purchase.status === 'RECEIVED') {
        throw new UnprocessableEntityException('All goods already received');
      }
      const byId = new Map(purchase.items.map((i) => [i.id, i]));
      const requested = new Map<string, number>();
      if (dto.items && dto.items.length > 0) {
        for (const input of dto.items) {
          const item = byId.get(input.purchaseItemId);
          if (!item) {
            throw new BadRequestException(`Item ${input.purchaseItemId} is not on this purchase`);
          }
          requested.set(item.id, (requested.get(item.id) ?? 0) + input.quantity);
        }
      } else {
        for (const item of purchase.items) {
          const outstanding = item.quantity - item.receivedQuantity;
          if (outstanding > 0) requested.set(item.id, outstanding);
        }
      }
      if (requested.size === 0) {
        throw new UnprocessableEntityException('Nothing to receive');
      }
      for (const [itemId, qty] of requested) {
        const item = byId.get(itemId)!;
        if (item.receivedQuantity + qty > item.quantity) {
          throw new UnprocessableEntityException(
            `Over-receiving ${item.productName}: ordered ${item.quantity}, already received ${item.receivedQuantity}, receiving ${qty}`,
          );
        }
      }
      const previous = this.recognisedValues(purchase, purchase.items);
      const updatedItems = purchase.items.map((i) => ({
        ...i,
        receivedQuantity: i.receivedQuantity + (requested.get(i.id) ?? 0),
      }));
      for (const item of updatedItems) {
        if (requested.has(item.id)) {
          await tx.purchaseItem.update({
            where: { id: item.id },
            data: { receivedQuantity: item.receivedQuantity },
          });
        }
      }
      const result = await this.applyReceiving(tx, user, purchase, updatedItems, {
        updateCostPrice: dto.updateCostPrice === true,
        allowNegative: settings.allowNegativeStock === true,
        receivedNow: requested,
        previousRecognised: previous.recognised,
        serialsByItem: new Map((dto.items ?? []).map((i) => [i.purchaseItemId, i.serialNos ?? []])),
        batchByItem: new Map(
          (dto.items ?? []).map((i) => [
            i.purchaseItemId,
            { batchNo: i.batchNo, expiryDate: i.expiryDate },
          ]),
        ),
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'purchase.receive',
          entityType: 'Purchase',
          entityId: purchaseId,
          metadata: {
            purchaseNo: purchase.purchaseNo,
            received: [...requested.entries()].map(([purchaseItemId, quantity]) => ({
              purchaseItemId,
              quantity,
            })),
            recognisedValue: dec(result.recognised),
            due: dec(result.due),
          },
        },
      });
    });
    return this.detail(user, purchaseId);
  }

  // -------------------------------------------------------- purchase return

  async createReturn(user: AuthenticatedUser, purchaseId: string, dto: CreatePurchaseReturnDto) {
    if (dto.bankAccountId && !dto.refundMethod) {
      throw new BadRequestException('bankAccountId requires refundMethod BANK');
    }
    if (dto.refundMethod) assertMethodBankAccount(dto.refundMethod, dto.bankAccountId);
    const settings = await this.settings(user.tenantId);
    const result = await this.prisma.db.$transaction(async (tx) => {
      const purchase = await this.lockPurchase(tx, user.tenantId, purchaseId);
      if (purchase.branchId) await this.branchAccess.assertBranchAccess(user, purchase.branchId);
      if (purchase.status === 'CANCELLED' || purchase.status === 'DRAFT') {
        throw new UnprocessableEntityException(
          `Cannot return goods on a ${purchase.status} purchase`,
        );
      }
      const byId = new Map(purchase.items.map((i) => [i.id, i]));
      const requested = new Map<string, number>();
      for (const input of dto.items) {
        const item = byId.get(input.purchaseItemId);
        if (!item) {
          throw new BadRequestException(`Item ${input.purchaseItemId} is not on this purchase`);
        }
        requested.set(item.id, (requested.get(item.id) ?? 0) + input.quantity);
      }
      for (const [itemId, qty] of requested) {
        const item = byId.get(itemId)!;
        const returnable = item.receivedQuantity - item.returnedQuantity;
        if (qty > returnable) {
          throw new UnprocessableEntityException(
            `Over-returning ${item.productName}: received ${item.receivedQuantity}, already returned ${item.returnedQuantity}, returning ${qty}`,
          );
        }
      }
      const before = this.recognisedValues(purchase, purchase.items);
      const updatedItems = purchase.items.map((i) => ({
        ...i,
        returnedQuantity: i.returnedQuantity + (requested.get(i.id) ?? 0),
      }));
      const after = this.recognisedValues(purchase, updatedItems);
      const returnValue = before.recognised - after.recognised;
      const paidBefore = poishaOf(purchase.paidAmount);
      const dueBefore = Math.max(before.recognised - paidBefore, 0);
      const dueReduced = Math.min(returnValue, dueBefore);
      const excess = returnValue - dueReduced;
      const refund = dto.refundMethod ? excess : 0;
      const paidAfter = paidBefore - excess;

      // Stock out of the original destination (variant-aware, ledger).
      const location = purchase.branchId
        ? { branchId: purchase.branchId }
        : { warehouseId: purchase.warehouseId! };
      const sorted = [...requested.entries()].sort(([a], [b]) => {
        const ia = byId.get(a)!;
        const ib = byId.get(b)!;
        return `${ia.productId}|${ia.variantId ?? ''}`.localeCompare(
          `${ib.productId}|${ib.variantId ?? ''}`,
        );
      });
      for (const [itemId, qty] of sorted) {
        const item = byId.get(itemId)!;
        const product = await tx.product.findUnique({
          where: { id: item.productId },
          select: { tenantId: true, trackStock: true, trackBatchExpiry: true, trackSerial: true },
        });
        if (product && product.tenantId !== user.tenantId) {
          throw new NotFoundException('Product not found');
        }
        if (product?.trackStock) {
          const { after: balanceAfter } = await applyStockDelta(tx, {
            tenantId: user.tenantId,
            location,
            productId: item.productId,
            variantId: item.variantId,
            delta: -qty,
            allowNegative: settings.allowNegativeStock === true,
            label: `${item.productName} (purchase return)`,
          });
          await tx.stockMovement.create({
            data: {
              tenantId: user.tenantId,
              branchId: purchase.branchId ?? null,
              warehouseId: purchase.warehouseId ?? null,
              productId: item.productId,
              variantId: item.variantId,
              type: 'PURCHASE_RETURN',
              quantityDelta: -qty,
              balanceAfter,
              reason: dto.reason?.trim() || `Returned to supplier ${purchase.purchaseNo}`,
              referenceType: 'PURCHASE_RETURN',
              referenceId: purchase.id,
              createdByMembershipId: user.membershipId,
            },
          });
          if (product.trackBatchExpiry) {
            // Decrement the originating batch first, then FEFO lots.
            let remaining = qty;
            const batches = await tx.stockBatch.findMany({
              where: {
                tenantId: user.tenantId,
                productId: item.productId,
                variantId: item.variantId,
                branchId: purchase.branchId ?? null,
                warehouseId: purchase.warehouseId ?? null,
                quantity: { gt: 0 },
              },
              orderBy: [{ expiryDate: { sort: 'asc', nulls: 'last' } }, { receivedAt: 'asc' }],
            });
            const ordered = item.batchNo
              ? [...batches.filter((b) => b.batchNo === item.batchNo), ...batches.filter((b) => b.batchNo !== item.batchNo)]
              : batches;
            for (const batch of ordered) {
              if (remaining <= 0) break;
              const take = Math.min(batch.quantity, remaining);
              await tx.stockBatch.update({
                where: { id: batch.id },
                data: { quantity: { decrement: take } },
              });
              remaining -= take;
            }
            if (remaining > 0) {
              await receiveBatch(tx, {
                tenantId: user.tenantId,
                productId: item.productId,
                variantId: item.variantId,
                branchId: purchase.branchId ?? null,
                warehouseId: purchase.warehouseId ?? null,
                batchNo: item.batchNo || 'UNKNOWN',
                quantity: -remaining,
              });
            }
          }
          if (product.trackSerial) {
            const units = await tx.serialUnit.findMany({
              where: {
                tenantId: user.tenantId,
                productId: item.productId,
                variantId: item.variantId,
                branchId: purchase.branchId ?? null,
                warehouseId: purchase.warehouseId ?? null,
                status: 'IN_STOCK',
              },
              take: qty,
            });
            if (units.length > 0) {
              await tx.serialUnit.updateMany({
                where: { id: { in: units.map((u) => u.id) } },
                data: { status: 'RETURNED', branchId: null, warehouseId: null },
              });
            }
          }
        }
        await tx.purchaseItem.update({
          where: { id: itemId },
          data: { returnedQuantity: item.returnedQuantity + qty },
        });
      }

      const balance = await this.lockSupplier(tx, user.tenantId, purchase.supplierId!);
      let refundPaymentId: string | null = null;
      if (refund > 0 && dto.refundMethod) {
        if (dto.bankAccountId) {
          await applyBankDelta(tx, user.tenantId, dto.bankAccountId, refund);
        }
        const payment = await tx.payment.create({
          data: {
            tenantId: user.tenantId,
            direction: 'IN',
            method: dto.refundMethod,
            amount: dec(refund),
            purchaseId: purchase.id,
            supplierId: purchase.supplierId,
            bankAccountId: dto.bankAccountId ?? null,
            createdByMembershipId: user.membershipId,
            reference: dto.reference?.trim() || null,
            note: `Supplier refund for return on ${purchase.purchaseNo}`,
          },
        });
        refundPaymentId = payment.id;
      }
      await tx.supplier.update({
        where: { id: purchase.supplierId! },
        data: { currentBalance: dec(balance - returnValue + refund) },
      });
      const dueAfter = Math.max(after.recognised - paidAfter, 0);
      await tx.purchase.update({
        where: { id: purchase.id },
        data: {
          receivedValue: dec(after.receivedValue),
          returnedAmount: dec(after.returnedAmount),
          paidAmount: dec(paidAfter),
          dueAmount: dec(dueAfter),
          paymentStatus: this.paymentStatus(after.recognised, paidAfter, dueAfter) as never,
        },
      });
      const purchaseReturn = await tx.purchaseReturn.create({
        data: {
          tenantId: user.tenantId,
          purchaseId: purchase.id,
          amount: dec(returnValue),
          dueReduced: dec(dueReduced),
          refundAmount: dec(refund),
          refundMethod: refund > 0 ? (dto.refundMethod ?? null) : null,
          reason: dto.reason?.trim() || null,
          items: [...requested.entries()].map(([purchaseItemId, quantity]) => ({
            purchaseItemId,
            productId: byId.get(purchaseItemId)!.productId,
            quantity,
          })) as never,
          createdByMembershipId: user.membershipId,
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'purchase.return',
          entityType: 'Purchase',
          entityId: purchase.id,
          metadata: {
            purchaseNo: purchase.purchaseNo,
            amount: dec(returnValue),
            dueReduced: dec(dueReduced),
            refund: dec(refund),
            advanceCredit: dec(excess - refund),
            refundPaymentId,
          },
        },
      });
      return {
        returnId: purchaseReturn.id,
        amount: dec(returnValue),
        dueReduced: dec(dueReduced),
        refundAmount: dec(refund),
        advanceCredit: dec(excess - refund),
      };
    });
    if (result.refundAmount !== '0.00') {
      await this.notifications.notifyRolesSafe(user.tenantId, ['OWNER', 'ADMIN', 'MANAGER'], {
        type: 'PAYMENT_RECEIVED',
        severity: 'INFO',
        title: `Supplier refund received: ${bdtTaka(result.refundAmount)}`,
        body: `Refund of ${bdtTaka(result.refundAmount)} received for purchase return ${result.returnId}.`,
        entityType: 'PurchaseReturn',
        entityId: result.returnId,
        dedupeKey: `supplier-refund:${result.returnId}`,
        metadata: { purchaseId, refundAmount: result.refundAmount },
      });
    }
    const purchase = await this.detail(user, purchaseId);
    return { purchase, return: result };
  }

  // ------------------------------------------------------- supplier payment

  /**
   * Record a supplier payment. Allocation: explicit purchase first (up to
   * its due, or fully when `allocateAllToPurchase` from the purchase
   * endpoint), then oldest due first; remainder stays unallocated advance
   * credit (supplier balance goes negative) and is auto-applied on later
   * goods receiving. Partial payments are the normal case.
   */
  async paySupplier(
    user: AuthenticatedUser,
    supplierId: string,
    dto: SupplierPaymentDto,
    opts: { allocateAllToPurchase?: boolean } = {},
  ) {
    const amount = poishaOf(dto.amount);
    if (amount <= 0) throw new BadRequestException('Amount must be positive');
    const method = dto.method ?? 'CASH';
    assertMethodBankAccount(method, dto.bankAccountId);
    const allocations = await this.prisma.db.$transaction(async (tx) => {
      const balance = await this.lockSupplier(tx, user.tenantId, supplierId);
      let left = amount;
      const allocated: { purchaseId: string; purchaseNo: string; amount: string }[] = [];

      const applyTo = async (
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        purchase: any,
        applied: number,
      ) => {
        if (applied <= 0) return;
        const recognised = poishaOf(purchase.receivedValue) - poishaOf(purchase.returnedAmount);
        const paid = poishaOf(purchase.paidAmount) + applied;
        const due = Math.max(recognised - paid, 0);
        await tx.purchase.update({
          where: { id: purchase.id },
          data: {
            paidAmount: dec(paid),
            dueAmount: dec(due),
            paymentStatus: this.paymentStatus(recognised, paid, due) as never,
          },
        });
        allocated.push({
          purchaseId: purchase.id,
          purchaseNo: purchase.purchaseNo,
          amount: dec(applied),
        });
        left -= applied;
      };

      let firstPurchaseId: string | null = null;
      if (dto.purchaseId) {
        const target = await tx.purchase.findFirst({
          where: {
            id: dto.purchaseId,
            tenantId: user.tenantId,
            supplierId,
            deletedAt: null,
          },
        });
        if (!target) throw new NotFoundException('Purchase not found for this supplier');
        if (target.status === 'CANCELLED') {
          throw new UnprocessableEntityException('Cannot pay against a cancelled purchase');
        }
        if (target.branchId) await this.branchAccess.assertBranchAccess(user, target.branchId);
        firstPurchaseId = target.id;
        const applied = opts.allocateAllToPurchase
          ? left
          : Math.min(left, poishaOf(target.dueAmount));
        await applyTo(target, applied);
      }
      if (left > 0 && !opts.allocateAllToPurchase) {
        const duePurchases = await tx.purchase.findMany({
          where: {
            tenantId: user.tenantId,
            supplierId,
            deletedAt: null,
            status: { not: 'CANCELLED' },
            dueAmount: { gt: 0 },
            ...(dto.purchaseId ? { id: { not: dto.purchaseId } } : {}),
          },
          orderBy: [{ purchasedAt: 'asc' }, { createdAt: 'asc' }],
        });
        for (const purchase of duePurchases) {
          if (left <= 0) break;
          await applyTo(purchase, Math.min(left, poishaOf(purchase.dueAmount)));
        }
      }
      if (dto.bankAccountId) {
        await applyBankDelta(tx, user.tenantId, dto.bankAccountId, -amount);
      }
      const payment = await tx.payment.create({
        data: {
          tenantId: user.tenantId,
          direction: 'OUT',
          method,
          amount: dec(amount),
          purchaseId: firstPurchaseId ?? allocated[0]?.purchaseId ?? null,
          supplierId,
          bankAccountId: dto.bankAccountId ?? null,
          createdByMembershipId: user.membershipId,
          reference: dto.reference?.trim() || null,
          note: dto.note?.trim() || 'Supplier payment',
        },
      });
      await tx.supplier.update({
        where: { id: supplierId },
        data: { currentBalance: dec(balance - amount) },
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'supplier.payment',
          entityType: 'Supplier',
          entityId: supplierId,
          metadata: {
            amount: dec(amount),
            method,
            paymentId: payment.id,
            allocated,
            advance: dec(left),
          },
        },
      });
      return { allocated, advance: left, paymentId: payment.id };
    });
    const supplier = await this.tenant(user).supplier.findFirst({
      where: { id: supplierId, deletedAt: null },
    });
    return {
      supplier: serializeSupplier(supplier),
      allocations: allocations.allocated,
      advanceAmount: dec(allocations.advance),
      paymentId: allocations.paymentId,
    };
  }

  async payPurchase(user: AuthenticatedUser, purchaseId: string, dto: SupplierPaymentDto) {
    const purchase = await this.tenant(user).purchase.findFirst({
      where: { id: purchaseId, deletedAt: null },
      select: { id: true, supplierId: true, branchId: true },
    });
    if (!purchase) throw new NotFoundException('Purchase not found');
    if (!purchase.supplierId) throw new UnprocessableEntityException('Purchase has no supplier');
    if (purchase.branchId) await this.branchAccess.assertBranchAccess(user, purchase.branchId);
    const result = await this.paySupplier(
      user,
      purchase.supplierId,
      { ...dto, purchaseId },
      { allocateAllToPurchase: true },
    );
    return { ...result, purchase: await this.detail(user, purchaseId) };
  }

  async supplierPayments(user: AuthenticatedUser, supplierId: string) {
    const supplier = await this.tenant(user).supplier.findFirst({
      where: { id: supplierId, deletedAt: null },
      select: { id: true },
    });
    if (!supplier) throw new NotFoundException('Supplier not found');
    const payments = await this.tenant(user).payment.findMany({
      where: { supplierId },
      orderBy: { paidAt: 'desc' },
      take: 100,
      include: { purchase: { select: { id: true, purchaseNo: true } } },
    });
    return {
      items: payments.map((p) => ({ ...p, amount: dec(poishaOf(p.amount)) })),
    };
  }

  // ---------------------------------------------------------------- reports

  async reportSummary(user: AuthenticatedUser, query: PurchaseReportQueryDto) {
    const to = query.to ?? dhakaToday();
    const from = query.from ?? addDays(to, -29);
    if (from > to) throw new BadRequestException('from must be on or before to');
    const start = dhakaDayStart(from);
    const end = dhakaDayStart(addDays(to, 1));
    const db = this.tenant(user);
    if (query.branchId) await this.branchAccess.assertBranchAccess(user, query.branchId);
    const purchaseWhere = {
      deletedAt: null,
      status: { not: 'CANCELLED' as const },
      purchasedAt: { gte: start, lt: end },
      ...(query.branchId ? { branchId: query.branchId } : {}),
    };
    const paymentBranch = query.branchId ? { purchase: { branchId: query.branchId } } : {};
    const [orders, paidOut, refundsIn, returns, bySupplierRows, itemRows, duePurchases] =
      await Promise.all([
        db.purchase.aggregate({
          where: purchaseWhere,
          _sum: { totalAmount: true, receivedValue: true, returnedAmount: true, dueAmount: true },
          _count: { _all: true },
        }),
        db.payment.aggregate({
          where: { supplierId: { not: null }, direction: 'OUT', paidAt: { gte: start, lt: end }, ...paymentBranch },
          _sum: { amount: true },
        }),
        db.payment.aggregate({
          where: { supplierId: { not: null }, direction: 'IN', paidAt: { gte: start, lt: end }, ...paymentBranch },
          _sum: { amount: true },
        }),
        db.purchaseReturn.aggregate({
          where: {
            createdAt: { gte: start, lt: end },
            ...(query.branchId ? { purchase: { branchId: query.branchId } } : {}),
          },
          _sum: { amount: true },
          _count: { _all: true },
        }),
        db.purchase.groupBy({
          by: ['supplierId'],
          where: { ...purchaseWhere, supplierId: { not: null } },
          _sum: { receivedValue: true, returnedAmount: true, dueAmount: true },
          _count: { _all: true },
        }),
        db.purchaseItem.findMany({
          where: { purchase: purchaseWhere },
          select: {
            productId: true,
            productName: true,
            quantity: true,
            receivedQuantity: true,
            returnedQuantity: true,
            unitCost: true,
          },
        }),
        db.purchase.findMany({
          where: { deletedAt: null, status: { not: 'CANCELLED' }, dueAmount: { gt: 0 }, ...(query.branchId ? { branchId: query.branchId } : {}) },
          select: { purchasedAt: true, dueAmount: true, supplierId: true },
        }),
      ]);

    const supplierIds = bySupplierRows.map((r) => r.supplierId!).filter(Boolean);
    const suppliers = supplierIds.length
      ? await db.supplier.findMany({
          where: { id: { in: supplierIds } },
          select: { id: true, name: true, currentBalance: true },
        })
      : [];
    const supplierName = new Map(suppliers.map((s) => [s.id, s]));
    const bySupplier = bySupplierRows
      .map((r) => ({
        supplierId: r.supplierId,
        supplierName: supplierName.get(r.supplierId!)?.name ?? 'Unknown',
        orders: r._count._all,
        purchasedValue: dec(poishaOf(r._sum.receivedValue) - poishaOf(r._sum.returnedAmount)),
        dueAmount: dec(poishaOf(r._sum.dueAmount)),
        currentBalance: dec(poishaOf(supplierName.get(r.supplierId!)?.currentBalance)),
      }))
      .sort((a, b) => poishaOf(b.purchasedValue) - poishaOf(a.purchasedValue))
      .slice(0, 10);

    const productMap = new Map<
      string,
      { productId: string; productName: string; quantity: number; value: number }
    >();
    for (const item of itemRows) {
      const netQty = item.receivedQuantity - item.returnedQuantity;
      if (netQty === 0) continue;
      const row = productMap.get(item.productId) ?? {
        productId: item.productId,
        productName: item.productName,
        quantity: 0,
        value: 0,
      };
      row.quantity += netQty;
      row.value += netQty * poishaOf(item.unitCost);
      productMap.set(item.productId, row);
    }
    const byProduct = [...productMap.values()]
      .sort((a, b) => b.value - a.value)
      .slice(0, 10)
      .map((r) => ({ ...r, value: dec(r.value) }));

    // Payable aging: unpaid due bucketed by purchase age (Dhaka days).
    const todayStart = dhakaDayStart(dhakaToday()).getTime();
    const buckets = [
      { bucket: 'current', label: 'Current (0 days)', amount: 0, count: 0 },
      { bucket: '1-30', label: '1–30 days', amount: 0, count: 0 },
      { bucket: '31-60', label: '31–60 days', amount: 0, count: 0 },
      { bucket: '61-90', label: '61–90 days', amount: 0, count: 0 },
      { bucket: '90+', label: '90+ days', amount: 0, count: 0 },
    ];
    for (const p of duePurchases) {
      const dhakaDate = new Date(p.purchasedAt.getTime() + 6 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);
      const age = Math.max(
        0,
        Math.floor((todayStart - dhakaDayStart(dhakaDate).getTime()) / 86400000),
      );
      const idx = age === 0 ? 0 : age <= 30 ? 1 : age <= 60 ? 2 : age <= 90 ? 3 : 4;
      buckets[idx]!.amount += poishaOf(p.dueAmount);
      buckets[idx]!.count += 1;
    }

    const payable = await db.supplier.aggregate({
      where: { deletedAt: null, currentBalance: { gt: 0 } },
      _sum: { currentBalance: true },
    });
    const advance = await db.supplier.aggregate({
      where: { deletedAt: null, currentBalance: { lt: 0 } },
      _sum: { currentBalance: true },
    });

    return {
      range: { from, to, timezone: 'Asia/Dhaka', branchId: query.branchId ?? null },
      summary: {
        orders: orders._count._all,
        orderedValue: dec(poishaOf(orders._sum.totalAmount)),
        purchasedValue: dec(
          poishaOf(orders._sum.receivedValue) - poishaOf(orders._sum.returnedAmount),
        ),
        paidAmount: dec(poishaOf(paidOut._sum.amount) - poishaOf(refundsIn._sum.amount)),
        returnsValue: dec(poishaOf(returns._sum.amount)),
        returnsCount: returns._count._all,
        dueInRange: dec(poishaOf(orders._sum.dueAmount)),
        totalPayable: dec(poishaOf(payable._sum.currentBalance)),
        totalAdvance: dec(-poishaOf(advance._sum.currentBalance)),
      },
      bySupplier,
      byProduct,
      aging: buckets.map((b) => ({ ...b, amount: dec(b.amount) })),
    };
  }
}
