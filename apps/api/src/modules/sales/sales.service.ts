import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { DEFAULT_BUSINESS_SETTINGS, type BusinessSettings } from '@shopmaster/shared';
import { createHash } from 'node:crypto';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import type {
  CreateReturnDto,
  CreateSaleDto,
  ListSalesQueryDto,
  PosProductsQueryDto,
} from './sales.dto';

/**
 * POS & billing (Phase 7). Money rules:
 * - All arithmetic is integer poisha server-side; Decimal(14,2) taka is
 *   only the storage/serialization format (poisha / 100, exact).
 * - subtotal = Σ qty×unitPrice (gross); discountAmount = line discounts +
 *   invoice discount; tax = round((subtotal − discount) × taxRate%);
 *   total = subtotal − discount + tax. (Matches Phase 6 dashboard:
 *   Total Sales = subtotal, Revenue = totalAmount, COGS from costPrice.)
 * - Client prices/totals are never accepted; prices snapshot from Product
 *   (poisha) or ProductVariant override (Decimal taka) at sale time.
 * - Overpay: only cash may exceed the total; excess is changeAmount and is
 *   NOT recorded as a payment. CREDIT payment entries declare the baki
 *   portion and are not money received. due > 0 requires a customer.
 */
export const dec = (poisha: number): string => (poisha / 100).toFixed(2);
export const poishaOf = (value: unknown): number => Math.round(Number(value ?? 0) * 100);
const pctOf = (basePoisha: number, percent: number): number =>
  Math.round((basePoisha * percent) / 100);

export function mergedSettings(raw: unknown): BusinessSettings {
  const stored = (raw && typeof raw === 'object' ? raw : {}) as Partial<BusinessSettings>;
  return { ...DEFAULT_BUSINESS_SETTINGS, ...stored };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function serializeSale(sale: any) {
  if (!sale) return sale;
  const money = [
    'subtotal',
    'discountAmount',
    'taxAmount',
    'totalAmount',
    'paidAmount',
    'dueAmount',
    'changeAmount',
    'returnedAmount',
  ] as const;
  const out = { ...sale };
  for (const key of money) out[key] = Number(sale[key] ?? 0).toFixed(2);
  out.taxRatePercent = Number(sale.taxRatePercent ?? 0);
  if (Array.isArray(sale.items)) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    out.items = sale.items.map((item: any) => ({
      ...item,
      unitPrice: Number(item.unitPrice).toFixed(2),
      costPrice: Number(item.costPrice).toFixed(2),
      discountAmount: Number(item.discountAmount).toFixed(2),
      lineTotal: Number(item.lineTotal).toFixed(2),
    }));
  }
  if (Array.isArray(sale.payments)) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    out.payments = sale.payments.map((p: any) => ({
      ...p,
      amount: Number(p.amount).toFixed(2),
    }));
  }
  if (sale.invoice) {
    out.invoice = {
      ...sale.invoice,
      subtotal: Number(sale.invoice.subtotal).toFixed(2),
      taxAmount: Number(sale.invoice.taxAmount).toFixed(2),
      totalAmount: Number(sale.invoice.totalAmount).toFixed(2),
      paidAmount: Number(sale.invoice.paidAmount).toFixed(2),
      dueAmount: Number(sale.invoice.dueAmount).toFixed(2),
    };
  }
  if (sale.customer) {
    out.customer = {
      ...sale.customer,
      currentBalance: Number(sale.customer.currentBalance ?? 0).toFixed(2),
      creditLimit: Number(sale.customer.creditLimit ?? 0).toFixed(2),
    };
  }
  if (Array.isArray(sale.returns)) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    out.returns = sale.returns.map((r: any) => ({
      ...r,
      amount: Number(r.amount).toFixed(2),
      dueReduced: Number(r.dueReduced).toFixed(2),
      refundAmount: Number(r.refundAmount).toFixed(2),
    }));
  }
  delete out.idempotencyPayloadHash;
  return out;
}

const SALE_INCLUDE = {
  items: { orderBy: { createdAt: 'asc' } },
  payments: { orderBy: { createdAt: 'asc' } },
  customer: {
    select: {
      id: true,
      name: true,
      phone: true,
      address: true,
      currentBalance: true,
      creditLimit: true,
    },
  },
  branch: { select: { id: true, name: true, code: true, address: true, phone: true } },
  invoice: true,
  returns: { orderBy: { createdAt: 'asc' } },
  cashier: { select: { id: true, user: { select: { fullName: true } } } },
} as const;

@Injectable()
export class SalesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccess: BranchAccessService,
  ) {}

  private tenant(user: AuthenticatedUser) {
    return this.prisma.tenant(user.tenantId);
  }

  private async businessBlock(tenantId: string) {
    const tenant = await this.prisma.db.tenant.findUnique({
      where: { id: tenantId },
      select: {
        id: true,
        name: true,
        logoUrl: true,
        phone: true,
        email: true,
        addressLine: true,
        city: true,
        district: true,
        settings: true,
      },
    });
    if (!tenant) throw new NotFoundException('Business not found');
    const { settings, ...profile } = tenant;
    return { ...profile, settings: mergedSettings(settings) };
  }

  private async detail(user: AuthenticatedUser, saleId: string) {
    const sale = await this.tenant(user).sale.findFirst({
      where: { id: saleId },
      include: SALE_INCLUDE,
    });
    if (!sale) throw new NotFoundException('Sale not found');
    await this.branchAccess.assertBranchAccess(user, sale.branchId);
    const business = await this.businessBlock(user.tenantId);
    return { ...serializeSale(sale), business };
  }

  /** Fast POS lookup: exact barcode/SKU first, then name matches. */
  async posProducts(user: AuthenticatedUser, query: PosProductsQueryDto) {
    await this.branchAccess.assertBranchAccess(user, query.branchId);
    const db = this.tenant(user);
    const branch = await db.branch.findFirst({
      where: { id: query.branchId, deletedAt: null },
      select: { id: true },
    });
    if (!branch) throw new NotFoundException('Branch not found');
    const search = query.search?.trim();
    const products = await db.product.findMany({
      where: {
        isActive: true,
        deletedAt: null,
        ...(search
          ? {
              OR: [
                { barcode: search },
                { sku: search },
                { name: { contains: search, mode: 'insensitive' as const } },
                { sku: { contains: search, mode: 'insensitive' as const } },
                { barcode: { contains: search, mode: 'insensitive' as const } },
              ],
            }
          : {}),
      },
      orderBy: { name: 'asc' },
      take: 100,
      include: {
        unit: { select: { shortCode: true } },
        category: { select: { id: true, name: true } },
        variants: { where: { isActive: true, deletedAt: null }, orderBy: { name: 'asc' } },
      },
    });
    const stocks = await db.branchStock.findMany({
      where: { branchId: query.branchId, productId: { in: products.map((p) => p.id) } },
    });
    const qty = new Map(stocks.map((s) => [s.productId, s.quantity]));
    const rank = (p: (typeof products)[number]) =>
      search && (p.barcode === search || p.sku === search) ? 0 : 1;
    return {
      branchId: query.branchId,
      items: products
        .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
        .slice(0, query.limit)
        .map((p) => ({
          productId: p.id,
          name: p.name,
          sku: p.sku,
          barcode: p.barcode,
          category: p.category,
          unitShortCode: p.unit.shortCode,
          salePricePoisha: p.salePricePoisha,
          salePrice: dec(p.salePricePoisha),
          trackStock: p.trackStock,
          reorderLevel: p.reorderLevel,
          stockQuantity: p.trackStock ? (qty.get(p.id) ?? 0) : null,
          exactMatch: rank(p) === 0 && !!search,
          variants: p.variants.map((v) => ({
            variantId: v.id,
            name: v.name,
            sku: v.sku,
            barcode: v.barcode,
            salePrice:
              v.salePrice != null ? Number(v.salePrice).toFixed(2) : dec(p.salePricePoisha),
          })),
        })),
    };
  }

  async create(user: AuthenticatedUser, dto: CreateSaleDto, headerKey?: string) {
    const idempotencyKey = (headerKey || dto.idempotencyKey || '').trim();
    if (!idempotencyKey || idempotencyKey.length < 8) {
      throw new BadRequestException(
        'Idempotency-Key header (or idempotencyKey) of at least 8 characters is required',
      );
    }
    if (dto.invoiceDiscountPercent != null && dto.invoiceDiscountAmount != null) {
      throw new BadRequestException(
        'Send either invoiceDiscountPercent or invoiceDiscountAmount, not both',
      );
    }
    const hasDiscount =
      (dto.invoiceDiscountPercent ?? 0) > 0 ||
      (dto.invoiceDiscountAmount ?? 0) > 0 ||
      dto.items.some((i) => (i.discountPercent ?? 0) > 0);
    if (hasDiscount && !user.permissions.includes('sale.discount')) {
      throw new ForbiddenException('You do not have permission to give discounts');
    }
    const payloadHash = createHash('sha256')
      .update(JSON.stringify({ ...dto, idempotencyKey: undefined }))
      .digest('hex');

    const existing = await this.tenant(user).sale.findFirst({
      where: { idempotencyKey },
      select: { id: true, idempotencyPayloadHash: true },
    });
    if (existing) {
      if (existing.idempotencyPayloadHash && existing.idempotencyPayloadHash !== payloadHash) {
        throw new ConflictException('Idempotency key already used with a different payload');
      }
      return { sale: await this.detail(user, existing.id), replayed: true };
    }

    await this.branchAccess.assertBranchAccess(user, dto.branchId);
    const db = this.tenant(user);
    const branch = await db.branch.findFirst({
      where: { id: dto.branchId, deletedAt: null, isActive: true },
      select: { id: true, name: true },
    });
    if (!branch) throw new NotFoundException('Branch not found');

    const productIds = [...new Set(dto.items.map((i) => i.productId))];
    const products = await db.product.findMany({
      where: { id: { in: productIds } },
      include: { variants: true },
    });
    const productById = new Map(products.map((p) => [p.id, p]));
    for (const id of productIds) {
      const p = productById.get(id);
      if (!p) throw new NotFoundException(`Product not found: ${id}`);
      if (!p.isActive || p.deletedAt) {
        throw new UnprocessableEntityException(`Product is not sellable: ${p.name}`);
      }
    }

    let customer: { id: string; name: string } | null = null;
    if (dto.customerId) {
      customer = await db.customer.findFirst({
        where: { id: dto.customerId, deletedAt: null, isActive: true },
        select: { id: true, name: true },
      });
      if (!customer) throw new NotFoundException('Customer not found');
    }

    const business = await this.businessBlock(user.tenantId);
    const settings = business.settings;
    const taxRatePercent = dto.taxRatePercent ?? settings.taxRatePercent;

    // ---- Server-side pricing (integer poisha) ----
    const lines = dto.items.map((item) => {
      const product = productById.get(item.productId)!;
      let unitPricePoisha = product.salePricePoisha;
      let costPricePoisha = product.costPricePoisha;
      let variantName: string | null = null;
      if (item.variantId) {
        const variant = product.variants.find((v) => v.id === item.variantId);
        if (!variant || !variant.isActive || variant.deletedAt) {
          throw new NotFoundException(`Variant not found for product ${product.name}`);
        }
        variantName = variant.name;
        if (variant.salePrice != null) unitPricePoisha = poishaOf(variant.salePrice);
        if (variant.costPrice != null) costPricePoisha = poishaOf(variant.costPrice);
      }
      const gross = unitPricePoisha * item.quantity;
      const lineDiscount = pctOf(gross, item.discountPercent ?? 0);
      return {
        product,
        variantId: item.variantId ?? null,
        productName: variantName ? `${product.name} (${variantName})` : product.name,
        quantity: item.quantity,
        unitPricePoisha,
        costPricePoisha,
        discountPoisha: lineDiscount,
        lineTotalPoisha: gross - lineDiscount,
      };
    });
    const subtotal = lines.reduce((s, l) => s + l.unitPricePoisha * l.quantity, 0);
    const lineDiscountTotal = lines.reduce((s, l) => s + l.discountPoisha, 0);
    const afterLineDiscount = subtotal - lineDiscountTotal;
    const invoiceDiscount =
      dto.invoiceDiscountAmount != null
        ? Math.min(poishaOf(dto.invoiceDiscountAmount), afterLineDiscount)
        : pctOf(afterLineDiscount, dto.invoiceDiscountPercent ?? 0);
    const discountAmount = lineDiscountTotal + invoiceDiscount;
    const taxable = subtotal - discountAmount;
    const taxAmount = pctOf(taxable, taxRatePercent);
    const total = taxable + taxAmount;

    // ---- Payments / due / change ----
    const tenderedEntries = dto.payments
      .filter((p) => p.method !== 'CREDIT')
      .map((p) => ({ ...p, poisha: poishaOf(p.amount) }))
      .filter((p) => p.poisha > 0);
    const creditDeclared = dto.payments
      .filter((p) => p.method === 'CREDIT')
      .reduce((s, p) => s + poishaOf(p.amount), 0);
    const tendered = tenderedEntries.reduce((s, p) => s + p.poisha, 0);
    const paid = Math.min(tendered, total);
    const change = tendered - paid;
    const due = total - paid;
    if (change > 0) {
      const cashTendered = tenderedEntries
        .filter((p) => p.method === 'CASH')
        .reduce((s, p) => s + p.poisha, 0);
      if (cashTendered < change) {
        throw new UnprocessableEntityException(
          'Overpayment is only allowed in cash (excess is returned as change)',
        );
      }
    }
    if (creditDeclared > 0 && creditDeclared !== due) {
      throw new BadRequestException(
        `CREDIT amount must equal the computed due (${dec(due)}), got ${dec(creditDeclared)}`,
      );
    }
    if (due > 0 && !customer) {
      throw new UnprocessableEntityException(
        'A customer is required for partial/due (baki) sales; walk-in sales must be paid in full',
      );
    }
    const paymentStatus = due === 0 ? 'PAID' : paid > 0 ? 'PARTIALLY_PAID' : 'UNPAID';

    // Aggregate tracked stock need per product (branch-specific).
    const stockNeed = new Map<string, number>();
    for (const line of lines) {
      if (line.product.trackStock) {
        stockNeed.set(line.product.id, (stockNeed.get(line.product.id) ?? 0) + line.quantity);
      }
    }

    try {
      const saleId = await this.prisma.db.$transaction(async (tx) => {
        // Invoice counter: create-if-absent, then lock. Increment rolls
        // back with the transaction, so failed sales leave no gaps.
        await tx.$executeRaw`
          INSERT INTO "TenantCounter" ("id","tenantId","key","value","createdAt","updatedAt")
          VALUES (gen_random_uuid()::text, ${user.tenantId}, 'INVOICE', 0, now(), now())
          ON CONFLICT ("tenantId","key") DO NOTHING`;
        const counterRows = await tx.$queryRaw<{ id: string; value: number }[]>`
          SELECT "id","value" FROM "TenantCounter"
          WHERE "tenantId" = ${user.tenantId} AND "key" = 'INVOICE' FOR UPDATE`;
        const counter = counterRows[0]!;
        const prefix =
          (settings.invoicePrefix || 'INV').replace(/[^A-Za-z0-9-]/g, '').slice(0, 10) || 'INV';
        let next = counter.value;
        let invoiceNo = '';
        // Skip numbers already taken (e.g. manually inserted legacy sales).
        for (;;) {
          next += 1;
          invoiceNo = `${prefix}-${String(next).padStart(6, '0')}`;
          const clash = await tx.sale.findFirst({
            where: { tenantId: user.tenantId, invoiceNo },
            select: { id: true },
          });
          if (!clash) break;
        }
        await tx.tenantCounter.update({ where: { id: counter.id }, data: { value: next } });

        // Customer baki: lock row, enforce credit limit, add due.
        if (customer && due > 0) {
          const rows = await tx.$queryRaw<
            { currentBalance: string; creditLimit: string }[]
          >`SELECT "currentBalance"::text AS "currentBalance", "creditLimit"::text AS "creditLimit"
            FROM "Customer" WHERE "id" = ${customer.id} AND "tenantId" = ${user.tenantId} FOR UPDATE`;
          const row = rows[0];
          if (!row) throw new NotFoundException('Customer not found');
          const balance = poishaOf(row.currentBalance);
          const limit = poishaOf(row.creditLimit);
          if (limit > 0 && balance + due > limit) {
            throw new UnprocessableEntityException(
              `Credit limit exceeded: balance ${dec(balance)} + due ${dec(due)} > limit ${dec(limit)}`,
            );
          }
          await tx.customer.update({
            where: { id: customer.id },
            data: { currentBalance: dec(balance + due) },
          });
        }

        // Atomic branch stock deduction (sorted locks = no deadlock).
        const movements: {
          productId: string;
          name: string;
          reorderLevel: number;
          before: number;
          after: number;
          qty: number;
        }[] = [];
        for (const productId of [...stockNeed.keys()].sort()) {
          const qty = stockNeed.get(productId)!;
          const product = productById.get(productId)!;
          const stock = await tx.branchStock.upsert({
            where: { branchId_productId: { branchId: branch.id, productId } },
            create: { tenantId: user.tenantId, branchId: branch.id, productId, quantity: 0 },
            update: {},
          });
          const locked = await tx.$queryRaw<{ quantity: number }[]>`
            SELECT "quantity" FROM "BranchStock" WHERE "id" = ${stock.id} FOR UPDATE`;
          const before = locked[0]?.quantity ?? stock.quantity;
          if (before < qty) {
            throw new UnprocessableEntityException(
              `Insufficient stock at ${branch.name} for ${product.name}: have ${before}, need ${qty}`,
            );
          }
          const after = before - qty;
          await tx.branchStock.update({ where: { id: stock.id }, data: { quantity: after } });
          movements.push({
            productId,
            name: product.name,
            reorderLevel: product.reorderLevel,
            before,
            after,
            qty,
          });
        }

        const sale = await tx.sale.create({
          data: {
            tenantId: user.tenantId,
            branchId: branch.id,
            customerId: customer?.id ?? null,
            cashierMembershipId: user.membershipId,
            invoiceNo,
            status: 'COMPLETED',
            paymentStatus,
            subtotal: dec(subtotal),
            discountAmount: dec(discountAmount),
            taxAmount: dec(taxAmount),
            totalAmount: dec(total),
            paidAmount: dec(paid),
            dueAmount: dec(due),
            changeAmount: dec(change),
            taxRatePercent: taxRatePercent.toFixed(2),
            note: dto.note?.trim() || null,
            idempotencyKey,
            idempotencyPayloadHash: payloadHash,
            items: {
              create: lines.map((l) => ({
                tenantId: user.tenantId,
                productId: l.product.id,
                variantId: l.variantId,
                productName: l.productName,
                quantity: l.quantity,
                unitPrice: dec(l.unitPricePoisha),
                costPrice: dec(l.costPricePoisha),
                discountAmount: dec(l.discountPoisha),
                lineTotal: dec(l.lineTotalPoisha),
              })),
            },
          },
        });

        for (const m of movements) {
          await tx.stockMovement.create({
            data: {
              tenantId: user.tenantId,
              branchId: branch.id,
              productId: m.productId,
              type: 'SALE',
              quantityDelta: -m.qty,
              balanceAfter: m.after,
              reason: `Sale ${invoiceNo}`,
              referenceType: 'Sale',
              referenceId: sale.id,
              createdByMembershipId: user.membershipId,
            },
          });
          if (settings.lowStockAlerts && m.before > m.reorderLevel && m.after <= m.reorderLevel) {
            await tx.notification.create({
              data: {
                tenantId: user.tenantId,
                type: 'LOW_STOCK',
                title: `Low stock: ${m.name}`,
                body: `${m.name} is down to ${m.after} at ${branch.name} (reorder level ${m.reorderLevel}).`,
                channel: 'IN_APP',
                status: 'UNREAD',
                metadata: { productId: m.productId, branchId: branch.id, quantity: m.after },
              },
            });
          }
        }

        // Record money actually received (cash reduced by change given).
        let changeLeft = change;
        for (const entry of tenderedEntries) {
          let recorded = entry.poisha;
          if (entry.method === 'CASH' && changeLeft > 0) {
            const cut = Math.min(recorded, changeLeft);
            recorded -= cut;
            changeLeft -= cut;
          }
          if (recorded <= 0) continue;
          await tx.payment.create({
            data: {
              tenantId: user.tenantId,
              direction: 'IN',
              method: entry.method,
              amount: dec(recorded),
              saleId: sale.id,
              customerId: customer?.id ?? null,
              createdByMembershipId: user.membershipId,
              reference: entry.reference?.trim() || null,
            },
          });
        }

        await tx.invoice.create({
          data: {
            tenantId: user.tenantId,
            saleId: sale.id,
            invoiceNo,
            status: due === 0 ? 'PAID' : 'ISSUED',
            subtotal: dec(subtotal),
            taxAmount: dec(taxAmount),
            totalAmount: dec(total),
            paidAmount: dec(paid),
            dueAmount: dec(due),
          },
        });
        await tx.auditLog.create({
          data: {
            tenantId: user.tenantId,
            actorUserId: user.userId,
            action: 'sale.create',
            entityType: 'Sale',
            entityId: sale.id,
            metadata: {
              invoiceNo,
              branchId: branch.id,
              total: dec(total),
              paid: dec(paid),
              due: dec(due),
              items: lines.length,
            },
          },
        });
        return sale.id;
      });
      return { sale: await this.detail(user, saleId), replayed: false };
    } catch (error) {
      // Concurrent duplicate submit: unique (tenantId, idempotencyKey).
      const code = (error as { code?: string })?.code;
      if (code === 'P2002') {
        const raced = await this.tenant(user).sale.findFirst({
          where: { idempotencyKey },
          select: { id: true, idempotencyPayloadHash: true },
        });
        if (raced) {
          if (raced.idempotencyPayloadHash && raced.idempotencyPayloadHash !== payloadHash) {
            throw new ConflictException('Idempotency key already used with a different payload');
          }
          return { sale: await this.detail(user, raced.id), replayed: true };
        }
      }
      throw error;
    }
  }

  async list(user: AuthenticatedUser, query: ListSalesQueryDto) {
    const allowed = await this.branchAccess.allowedBranchIds(user);
    if (query.branchId) await this.branchAccess.assertBranchAccess(user, query.branchId);
    const from = query.from ? new Date(query.from) : undefined;
    const to = query.to ? new Date(query.to) : undefined;
    if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) {
      throw new BadRequestException('from/to must be valid ISO dates');
    }
    const where = {
      deletedAt: null,
      ...(query.branchId
        ? { branchId: query.branchId }
        : allowed !== null
          ? { branchId: { in: allowed } }
          : {}),
      ...(query.customerId ? { customerId: query.customerId } : {}),
      ...(query.status ? { status: query.status as never } : {}),
      ...(query.search
        ? { invoiceNo: { contains: query.search, mode: 'insensitive' as const } }
        : {}),
      ...(from || to
        ? { soldAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } }
        : {}),
    };
    const db = this.tenant(user);
    const [items, total] = await Promise.all([
      db.sale.findMany({
        where,
        orderBy: { soldAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: {
          customer: { select: { id: true, name: true, phone: true } },
          branch: { select: { id: true, name: true, code: true } },
          _count: { select: { items: true } },
        },
      }),
      db.sale.count({ where }),
    ]);
    return {
      items: items.map((s) => serializeSale(s)),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async get(user: AuthenticatedUser, saleId: string) {
    return this.detail(user, saleId);
  }

  /**
   * Sales return. Refund value per line is proportional:
   *   (returnedQty / soldQty) × lineTotal × totalAmount/(subtotal−discount)
   * i.e. the customer gets back what they effectively paid for those units,
   * including their share of invoice discount and VAT. Settlement order:
   * outstanding due is reduced first (customer baki down), any remainder is
   * paid out as a Payment OUT in refundMethod (default CASH).
   */
  async createReturn(user: AuthenticatedUser, saleId: string, dto: CreateReturnDto) {
    const refundMethod = dto.refundMethod ?? 'CASH';
    if (refundMethod === 'CREDIT') {
      throw new BadRequestException('Refund method cannot be CREDIT');
    }
    const resultId = await this.prisma.db.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "Sale" WHERE "id" = ${saleId} AND "tenantId" = ${user.tenantId} FOR UPDATE`;
      if (!locked[0]) throw new NotFoundException('Sale not found');
      const sale = await tx.sale.findFirst({
        where: { id: saleId, tenantId: user.tenantId },
        include: { items: { include: { product: { select: { trackStock: true, name: true } } } } },
      });
      if (!sale || sale.deletedAt) throw new NotFoundException('Sale not found');
      await this.branchAccess.assertBranchAccess(user, sale.branchId);
      if (sale.status !== 'COMPLETED' && sale.status !== 'PARTIALLY_RETURNED') {
        throw new UnprocessableEntityException(`Cannot return a ${sale.status} sale`);
      }
      const itemById = new Map(sale.items.map((i) => [i.id, i]));
      const seen = new Set<string>();
      let refundTotal = 0;
      const returnLines: {
        saleItemId: string;
        productId: string;
        productName: string;
        quantity: number;
        amountPoisha: number;
        trackStock: boolean;
      }[] = [];
      const taxable = poishaOf(sale.subtotal) - poishaOf(sale.discountAmount);
      const totalPoisha = poishaOf(sale.totalAmount);
      for (const entry of dto.items) {
        if (seen.has(entry.saleItemId)) {
          throw new BadRequestException('Duplicate saleItemId in return items');
        }
        seen.add(entry.saleItemId);
        const item = itemById.get(entry.saleItemId);
        if (!item) throw new NotFoundException(`Sale item not found: ${entry.saleItemId}`);
        const returnable = item.quantity - item.returnedQuantity;
        if (entry.quantity > returnable) {
          throw new UnprocessableEntityException(
            `Cannot return ${entry.quantity} of ${item.productName}; only ${returnable} returnable`,
          );
        }
        const lineShare =
          taxable > 0
            ? Math.round(
                (poishaOf(item.lineTotal) * entry.quantity * totalPoisha) /
                  (item.quantity * taxable),
              )
            : 0;
        refundTotal += lineShare;
        returnLines.push({
          saleItemId: item.id,
          productId: item.productId,
          productName: item.productName,
          quantity: entry.quantity,
          amountPoisha: lineShare,
          trackStock: item.product.trackStock,
        });
      }
      const alreadyReturned = poishaOf(sale.returnedAmount);
      refundTotal = Math.min(refundTotal, Math.max(0, totalPoisha - alreadyReturned));

      // Restock (aggregated per product, sorted locks).
      const restock = new Map<string, number>();
      for (const line of returnLines) {
        if (line.trackStock) {
          restock.set(line.productId, (restock.get(line.productId) ?? 0) + line.quantity);
        }
      }
      for (const productId of [...restock.keys()].sort()) {
        const qty = restock.get(productId)!;
        const stock = await tx.branchStock.upsert({
          where: { branchId_productId: { branchId: sale.branchId, productId } },
          create: { tenantId: user.tenantId, branchId: sale.branchId, productId, quantity: 0 },
          update: {},
        });
        const rows = await tx.$queryRaw<{ quantity: number }[]>`
          SELECT "quantity" FROM "BranchStock" WHERE "id" = ${stock.id} FOR UPDATE`;
        const after = (rows[0]?.quantity ?? stock.quantity) + qty;
        await tx.branchStock.update({ where: { id: stock.id }, data: { quantity: after } });
        await tx.stockMovement.create({
          data: {
            tenantId: user.tenantId,
            branchId: sale.branchId,
            productId,
            type: 'RETURN_IN',
            quantityDelta: qty,
            balanceAfter: after,
            reason: dto.reason?.trim() || `Return against ${sale.invoiceNo}`,
            referenceType: 'Sale',
            referenceId: sale.id,
            createdByMembershipId: user.membershipId,
          },
        });
      }
      for (const line of returnLines) {
        await tx.saleItem.update({
          where: { id: line.saleItemId },
          data: { returnedQuantity: { increment: line.quantity } },
        });
      }

      const dueBefore = poishaOf(sale.dueAmount);
      const paidBefore = poishaOf(sale.paidAmount);
      const dueReduced = Math.min(refundTotal, dueBefore);
      const refundCash = refundTotal - dueReduced;
      const dueAfter = dueBefore - dueReduced;
      const paidAfter = Math.max(0, paidBefore - refundCash);
      const fullyReturned = sale.items.every((item) => {
        const returnedNow = returnLines.find((l) => l.saleItemId === item.id)?.quantity ?? 0;
        return item.returnedQuantity + returnedNow >= item.quantity;
      });

      if (sale.customerId && dueReduced > 0) {
        const rows = await tx.$queryRaw<{ currentBalance: string }[]>`
          SELECT "currentBalance"::text AS "currentBalance" FROM "Customer"
          WHERE "id" = ${sale.customerId} AND "tenantId" = ${user.tenantId} FOR UPDATE`;
        if (rows[0]) {
          const balance = Math.max(0, poishaOf(rows[0].currentBalance) - dueReduced);
          await tx.customer.update({
            where: { id: sale.customerId },
            data: { currentBalance: dec(balance) },
          });
        }
      }
      if (refundCash > 0) {
        await tx.payment.create({
          data: {
            tenantId: user.tenantId,
            direction: 'OUT',
            method: refundMethod,
            amount: dec(refundCash),
            saleId: sale.id,
            customerId: sale.customerId,
            createdByMembershipId: user.membershipId,
            note: `Refund for return against ${sale.invoiceNo}`,
          },
        });
      }
      const saleReturn = await tx.saleReturn.create({
        data: {
          tenantId: user.tenantId,
          saleId: sale.id,
          amount: dec(refundTotal),
          dueReduced: dec(dueReduced),
          refundAmount: dec(refundCash),
          refundMethod: refundCash > 0 ? refundMethod : null,
          reason: dto.reason?.trim() || null,
          items: returnLines.map((l) => ({
            saleItemId: l.saleItemId,
            productId: l.productId,
            productName: l.productName,
            quantity: l.quantity,
            amount: dec(l.amountPoisha),
          })),
          createdByMembershipId: user.membershipId,
        },
      });
      await tx.sale.update({
        where: { id: sale.id },
        data: {
          status: fullyReturned ? 'RETURNED' : 'PARTIALLY_RETURNED',
          paidAmount: dec(paidAfter),
          dueAmount: dec(dueAfter),
          returnedAmount: dec(alreadyReturned + refundTotal),
          paymentStatus: dueAfter > 0 ? (paidAfter > 0 ? 'PARTIALLY_PAID' : 'UNPAID') : 'PAID',
        },
      });
      await tx.invoice.updateMany({
        where: { saleId: sale.id, tenantId: user.tenantId },
        data: {
          paidAmount: dec(paidAfter),
          dueAmount: dec(dueAfter),
          status: dueAfter === 0 ? 'PAID' : 'ISSUED',
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'sale.return',
          entityType: 'Sale',
          entityId: sale.id,
          metadata: {
            invoiceNo: sale.invoiceNo,
            amount: dec(refundTotal),
            dueReduced: dec(dueReduced),
            refundAmount: dec(refundCash),
            refundMethod: refundCash > 0 ? refundMethod : null,
          },
        },
      });
      return saleReturn.id;
    });
    const sale = await this.detail(user, saleId);
    return { returnId: resultId, sale };
  }

  /**
   * Void a completed sale (owner/manager via sale.void): restocks every
   * line, reverses received payments as Payment OUT rows, removes the due
   * from the customer balance, voids the invoice. Sales with returns
   * cannot be voided — use returns instead.
   */
  async voidSale(user: AuthenticatedUser, saleId: string) {
    await this.prisma.db.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "Sale" WHERE "id" = ${saleId} AND "tenantId" = ${user.tenantId} FOR UPDATE`;
      if (!locked[0]) throw new NotFoundException('Sale not found');
      const sale = await tx.sale.findFirst({
        where: { id: saleId, tenantId: user.tenantId },
        include: {
          items: { include: { product: { select: { trackStock: true } } } },
          payments: { where: { direction: 'IN' } },
        },
      });
      if (!sale || sale.deletedAt) throw new NotFoundException('Sale not found');
      await this.branchAccess.assertBranchAccess(user, sale.branchId);
      if (sale.status !== 'COMPLETED') {
        throw new UnprocessableEntityException(
          `Only a COMPLETED sale can be voided (this sale is ${sale.status})`,
        );
      }
      const restock = new Map<string, number>();
      for (const item of sale.items) {
        if (item.product.trackStock) {
          restock.set(item.productId, (restock.get(item.productId) ?? 0) + item.quantity);
        }
      }
      for (const productId of [...restock.keys()].sort()) {
        const qty = restock.get(productId)!;
        const stock = await tx.branchStock.upsert({
          where: { branchId_productId: { branchId: sale.branchId, productId } },
          create: { tenantId: user.tenantId, branchId: sale.branchId, productId, quantity: 0 },
          update: {},
        });
        const rows = await tx.$queryRaw<{ quantity: number }[]>`
          SELECT "quantity" FROM "BranchStock" WHERE "id" = ${stock.id} FOR UPDATE`;
        const after = (rows[0]?.quantity ?? stock.quantity) + qty;
        await tx.branchStock.update({ where: { id: stock.id }, data: { quantity: after } });
        await tx.stockMovement.create({
          data: {
            tenantId: user.tenantId,
            branchId: sale.branchId,
            productId,
            type: 'RETURN_IN',
            quantityDelta: qty,
            balanceAfter: after,
            reason: `Void of sale ${sale.invoiceNo}`,
            referenceType: 'Sale',
            referenceId: sale.id,
            createdByMembershipId: user.membershipId,
          },
        });
      }
      for (const payment of sale.payments) {
        await tx.payment.create({
          data: {
            tenantId: user.tenantId,
            direction: 'OUT',
            method: payment.method,
            amount: payment.amount,
            saleId: sale.id,
            customerId: sale.customerId,
            createdByMembershipId: user.membershipId,
            reference: payment.reference,
            note: `Void reversal for ${sale.invoiceNo}`,
          },
        });
      }
      const due = poishaOf(sale.dueAmount);
      if (sale.customerId && due > 0) {
        const rows = await tx.$queryRaw<{ currentBalance: string }[]>`
          SELECT "currentBalance"::text AS "currentBalance" FROM "Customer"
          WHERE "id" = ${sale.customerId} AND "tenantId" = ${user.tenantId} FOR UPDATE`;
        if (rows[0]) {
          await tx.customer.update({
            where: { id: sale.customerId },
            data: { currentBalance: dec(Math.max(0, poishaOf(rows[0].currentBalance) - due)) },
          });
        }
      }
      await tx.sale.update({
        where: { id: sale.id },
        data: { status: 'CANCELLED', paymentStatus: 'REFUNDED', dueAmount: '0.00' },
      });
      await tx.invoice.updateMany({
        where: { saleId: sale.id, tenantId: user.tenantId },
        data: { status: 'VOID', dueAmount: '0.00' },
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'sale.void',
          entityType: 'Sale',
          entityId: sale.id,
          metadata: { invoiceNo: sale.invoiceNo, total: Number(sale.totalAmount).toFixed(2) },
        },
      });
    });
    return this.detail(user, saleId);
  }
}
