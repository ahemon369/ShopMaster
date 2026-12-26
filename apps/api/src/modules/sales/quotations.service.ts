import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { dec, pctOf, poishaOf } from '../../common/money';
import { PrismaService } from '../prisma/prisma.service';
import type {
  ConvertQuotationDto,
  CreateQuotationDto,
  ListQuotationsQueryDto,
  UpdateQuotationStatusDto,
} from './quotations.dto';
import { mergedSettings, SalesService } from './sales.service';
import type { CreateSaleDto } from './sales.dto';

const INCLUDE = {
  items: { orderBy: { createdAt: 'asc' } },
  branch: { select: { id: true, name: true, code: true, address: true, phone: true } },
  customer: { select: { id: true, name: true, phone: true, address: true } },
  convertedSale: { select: { id: true, invoiceNo: true, totalAmount: true, dueAmount: true } },
} as const;

/** Past validUntil, an open quote reads as EXPIRED (stored status kept). */
export function effectiveStatus(status: string, validUntil: Date | string | null): string {
  if (
    validUntil &&
    ['DRAFT', 'SENT', 'ACCEPTED'].includes(status) &&
    new Date(validUntil).getTime() < Date.now()
  ) {
    return 'EXPIRED';
  }
  return status;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function serializeQuotation(q: any) {
  if (!q) return q;
  const money = ['subtotal', 'discountAmount', 'taxAmount', 'totalAmount'] as const;
  const out = { ...q };
  for (const key of money) out[key] = Number(q[key] ?? 0).toFixed(2);
  out.taxRatePercent = Number(q.taxRatePercent ?? 0);
  out.status = effectiveStatus(q.status, q.validUntil);
  if (Array.isArray(q.items)) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    out.items = q.items.map((item: any) => ({
      ...item,
      quantity: Number(item.quantity),
      unitPrice: Number(item.unitPrice).toFixed(2),
      discountAmount: Number(item.discountAmount).toFixed(2),
      lineTotal: Number(item.lineTotal).toFixed(2),
    }));
  }
  if (q.convertedSale) {
    out.convertedSale = {
      ...q.convertedSale,
      totalAmount: Number(q.convertedSale.totalAmount).toFixed(2),
      dueAmount: Number(q.convertedSale.dueAmount).toFixed(2),
    };
  }
  return out;
}

/**
 * Quotation / estimate. No stock or money moves until conversion, which
 * creates a REAL sale through SalesService.create (stock deduction,
 * payments/due, invoice number, loyalty) with the quoted unit prices
 * honoured via a server-only pricing override, so the invoice total
 * matches the accepted quote. All money math is integer poisha.
 */
@Injectable()
export class QuotationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccess: BranchAccessService,
    private readonly sales: SalesService,
  ) {}

  private tenant(user: AuthenticatedUser) {
    return this.prisma.tenant(user.tenantId);
  }

  private async business(user: AuthenticatedUser) {
    const tenant = await this.prisma.db.tenant.findUnique({
      where: { id: user.tenantId },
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
    return { profile, settings: mergedSettings(settings) };
  }

  /** Validate branch/customer/products and compute poisha totals. */
  private async prepare(user: AuthenticatedUser, dto: CreateQuotationDto) {
    await this.branchAccess.assertBranchAccess(user, dto.branchId);
    const db = this.tenant(user);
    const branch = await db.branch.findFirst({
      where: { id: dto.branchId, deletedAt: null, isActive: true },
      select: { id: true },
    });
    if (!branch) throw new NotFoundException('Branch not found');

    let customer: { id: string; name: string; phone: string | null } | null = null;
    if (dto.customerId) {
      customer = await db.customer.findFirst({
        where: { id: dto.customerId, deletedAt: null },
        select: { id: true, name: true, phone: true },
      });
      if (!customer) throw new NotFoundException('Customer not found');
    }

    const productIds = [...new Set(dto.items.map((i) => i.productId).filter(Boolean))] as string[];
    const products = productIds.length
      ? await db.product.findMany({
          where: { id: { in: productIds } },
          include: { variants: true },
        })
      : [];
    const byId = new Map(products.map((p) => [p.id, p]));

    const lines = dto.items.map((item) => {
      const product = item.productId ? byId.get(item.productId) : undefined;
      if (item.productId && !product) {
        throw new NotFoundException(`Product not found: ${item.productId}`);
      }
      let variantName: string | null = null;
      let defaultPricePoisha = product?.salePricePoisha ?? 0;
      if (item.variantId) {
        const variant = product?.variants.find((v) => v.id === item.variantId);
        if (!variant) throw new NotFoundException('Variant not found for product');
        variantName = variant.name;
        const vSale =
          variant.salePricePoisha ??
          (variant.salePrice != null ? poishaOf(variant.salePrice) : null);
        if (vSale != null) defaultPricePoisha = vSale;
      }
      const name = (item.name?.trim() ||
        (product ? (variantName ? `${product.name} (${variantName})` : product.name) : '')) as string;
      if (!name) throw new BadRequestException('Each quotation line needs a product or a name');
      const unitPricePoisha =
        item.unitPrice != null ? poishaOf(item.unitPrice) : defaultPricePoisha;
      const gross = Math.round(unitPricePoisha * item.quantity);
      const lineDiscount = Math.min(gross, poishaOf(item.discountAmount ?? 0));
      return {
        tenantId: user.tenantId,
        productId: item.productId ?? null,
        variantId: item.variantId ?? null,
        name,
        quantity: item.quantity,
        unitPrice: dec(unitPricePoisha),
        discountAmount: dec(lineDiscount),
        lineTotal: dec(gross - lineDiscount),
        grossPoisha: gross,
        lineDiscountPoisha: lineDiscount,
      };
    });

    const subtotal = lines.reduce((s, l) => s + l.grossPoisha, 0);
    const lineDiscountTotal = lines.reduce((s, l) => s + l.lineDiscountPoisha, 0);
    const invoiceDiscount = Math.min(
      Math.max(0, subtotal - lineDiscountTotal),
      poishaOf(dto.discountAmount ?? 0),
    );
    const discountAmount = lineDiscountTotal + invoiceDiscount;
    const { settings } = await this.business(user);
    const taxRatePercent = dto.taxRatePercent ?? settings.taxRatePercent;
    const taxAmount = pctOf(subtotal - discountAmount, taxRatePercent);
    const total = subtotal - discountAmount + taxAmount;

    let validUntil: Date | null = null;
    if (dto.validUntil) {
      validUntil = new Date(dto.validUntil);
      if (Number.isNaN(validUntil.getTime())) {
        throw new BadRequestException('validUntil must be an ISO date/datetime');
      }
    }

    return {
      customer,
      lines,
      data: {
        branchId: dto.branchId,
        customerId: customer?.id ?? null,
        customerName: dto.customerName?.trim() || customer?.name || null,
        customerPhone: dto.customerPhone?.trim() || customer?.phone || null,
        status: dto.status ?? 'DRAFT',
        validUntil,
        subtotal: dec(subtotal),
        discountAmount: dec(discountAmount),
        taxRatePercent,
        taxAmount: dec(taxAmount),
        totalAmount: dec(total),
        note: dto.note?.trim() || null,
      },
    };
  }

  async create(user: AuthenticatedUser, dto: CreateQuotationDto) {
    const { lines, data } = await this.prepare(user, dto);
    const id = await this.prisma.db.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO "TenantCounter" ("id","tenantId","key","value","createdAt","updatedAt")
        VALUES (gen_random_uuid()::text, ${user.tenantId}, 'QUOTATION', 0, now(), now())
        ON CONFLICT ("tenantId","key") DO NOTHING`;
      const rows = await tx.$queryRaw<{ id: string; value: number }[]>`
        SELECT "id","value" FROM "TenantCounter"
        WHERE "tenantId" = ${user.tenantId} AND "key" = 'QUOTATION' FOR UPDATE`;
      const counter = rows[0]!;
      let next = counter.value;
      let number = '';
      for (;;) {
        next += 1;
        number = `QT-${String(next).padStart(6, '0')}`;
        const clash = await tx.quotation.findFirst({
          where: { tenantId: user.tenantId, number },
          select: { id: true },
        });
        if (!clash) break;
      }
      await tx.tenantCounter.update({ where: { id: counter.id }, data: { value: next } });
      const created = await tx.quotation.create({
        data: {
          tenantId: user.tenantId,
          number,
          ...data,
          createdByMembershipId: user.membershipId,
          items: {
            create: lines.map(({ grossPoisha: _g, lineDiscountPoisha: _d, ...line }) => line),
          },
        },
        select: { id: true },
      });
      return created.id;
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'quotation.created',
      entityType: 'Quotation',
      entityId: id,
      metadata: { totalAmount: data.totalAmount },
    });
    return this.get(user, id);
  }

  async list(user: AuthenticatedUser, query: ListQuotationsQueryDto) {
    const db = this.tenant(user);
    const search = query.search?.trim();
    const where = {
      deletedAt: null,
      ...(query.branchId ? { branchId: query.branchId } : {}),
      ...(search
        ? {
            OR: [
              { number: { contains: search, mode: 'insensitive' as const } },
              { customerName: { contains: search, mode: 'insensitive' as const } },
              { customerPhone: { contains: search } },
            ],
          }
        : {}),
    };
    const rows = await db.quotation.findMany({
      where,
      include: INCLUDE,
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    // Status filter applies to the effective (expiry-aware) status.
    const filtered = query.status
      ? rows.filter((r) => effectiveStatus(r.status, r.validUntil) === query.status)
      : rows;
    const total = filtered.length;
    const start = (query.page - 1) * query.pageSize;
    return {
      items: filtered.slice(start, start + query.pageSize).map(serializeQuotation),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  private async find(user: AuthenticatedUser, id: string) {
    const q = await this.tenant(user).quotation.findFirst({
      where: { id, deletedAt: null },
      include: INCLUDE,
    });
    if (!q) throw new NotFoundException('Quotation not found');
    await this.branchAccess.assertBranchAccess(user, q.branchId);
    return q;
  }

  async get(user: AuthenticatedUser, id: string) {
    const q = await this.find(user, id);
    const { profile } = await this.business(user);
    return { ...serializeQuotation(q), business: profile };
  }

  async update(user: AuthenticatedUser, id: string, dto: CreateQuotationDto) {
    const existing = await this.find(user, id);
    if (existing.status === 'CONVERTED') {
      throw new ConflictException('Converted quotation cannot be edited');
    }
    const { lines, data } = await this.prepare(user, dto);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.quotationItem.deleteMany({
        where: { tenantId: user.tenantId, quotationId: id },
      });
      await tx.quotation.updateMany({
        where: { id, tenantId: user.tenantId, deletedAt: null },
        data,
      });
      await tx.quotationItem.createMany({
        data: lines.map(({ grossPoisha: _g, lineDiscountPoisha: _d, ...line }) => ({
          ...line,
          quotationId: id,
        })),
      });
    });
    return this.get(user, id);
  }

  async setStatus(user: AuthenticatedUser, id: string, dto: UpdateQuotationStatusDto) {
    const existing = await this.find(user, id);
    if (existing.status === 'CONVERTED') {
      throw new ConflictException('Converted quotation status cannot change');
    }
    await this.tenant(user).quotation.updateMany({
      where: { id, deletedAt: null },
      data: { status: dto.status },
    });
    return this.get(user, id);
  }

  async remove(user: AuthenticatedUser, id: string) {
    const existing = await this.find(user, id);
    if (existing.status === 'CONVERTED') {
      throw new ConflictException('Converted quotation cannot be deleted');
    }
    await this.tenant(user).quotation.updateMany({
      where: { id, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    return { ok: true as const };
  }

  /**
   * Convert to a real sale. Claim-first (status -> CONVERTED) so a
   * double-click / concurrent convert can never mint two sales; the sale
   * itself is idempotent on key `quotation-<id>`. On sale failure the
   * claim is rolled back to the previous status.
   */
  async convert(user: AuthenticatedUser, id: string, dto: ConvertQuotationDto) {
    const q = await this.find(user, id);
    if (q.convertedSaleId) {
      throw new ConflictException(
        `Quotation already converted to invoice ${q.convertedSale?.invoiceNo ?? ''}`.trim(),
      );
    }
    const status = effectiveStatus(q.status, q.validUntil);
    if (status === 'EXPIRED') {
      throw new UnprocessableEntityException(
        'Quotation has expired; extend validity or create a new quotation',
      );
    }
    if (status === 'REJECTED') {
      throw new UnprocessableEntityException('Rejected quotation cannot be converted');
    }

    const custom = q.items.filter((i) => !i.productId);
    if (custom.length) {
      throw new UnprocessableEntityException(
        `Custom line(s) must be linked to a product before conversion: ${custom
          .map((i) => i.name)
          .join(', ')}`,
      );
    }

    const db = this.tenant(user);
    const products = await db.product.findMany({
      where: { id: { in: q.items.map((i) => i.productId!) } },
      select: { id: true, name: true, sellByWeight: true, displayUnitCode: true },
    });
    const productById = new Map(products.map((p) => [p.id, p]));
    for (const item of q.items) {
      const product = productById.get(item.productId!);
      if (!product) throw new NotFoundException(`Product not found: ${item.name}`);
      if (!product.sellByWeight && !Number.isInteger(Number(item.quantity))) {
        throw new UnprocessableEntityException(
          `Quantity for ${item.name} must be a whole number to convert`,
        );
      }
    }

    // Customer for due: explicit > linked > find-or-create from snapshot.
    const payments = dto.payments ?? [];
    const tenderedPoisha = payments
      .filter((p) => p.method !== 'CREDIT')
      .reduce((s, p) => s + poishaOf(p.amount), 0);
    const totalPoisha = poishaOf(q.totalAmount);
    let customerId = dto.customerId ?? q.customerId ?? undefined;
    if (!customerId && tenderedPoisha < totalPoisha) {
      if (q.customerPhone || q.customerName) {
        const existingCustomer = q.customerPhone
          ? await db.customer.findFirst({
              where: { phone: q.customerPhone, deletedAt: null },
              select: { id: true },
            })
          : null;
        if (existingCustomer) {
          customerId = existingCustomer.id;
        } else {
          const created = await db.customer.create({
            data: {
              tenantId: user.tenantId,
              name: q.customerName || q.customerPhone!,
              phone: q.customerPhone,
            },
            select: { id: true },
          });
          customerId = created.id;
        }
      } else {
        throw new UnprocessableEntityException(
          'Add a customer (or pay in full) to convert with due amount',
        );
      }
    }

    // Crashed-claim recovery: CONVERTED with no sale and a stale claim
    // (>2 min) resets so conversion can be retried; the deterministic
    // sale idempotency key still prevents a double sale.
    if (q.status === 'CONVERTED' && !q.convertedSaleId) {
      const landed = await db.sale.findFirst({
        where: { idempotencyKey: `quotation-${q.id}` },
        select: { id: true, invoiceNo: true },
      });
      if (landed) {
        await db.quotation.updateMany({
          where: { id, deletedAt: null },
          data: { convertedSaleId: landed.id },
        });
        throw new ConflictException(`Quotation already converted to invoice ${landed.invoiceNo}`);
      }
      if (q.convertedAt && Date.now() - new Date(q.convertedAt).getTime() < 120_000) {
        throw new ConflictException('Quotation conversion already in progress');
      }
      await db.quotation.updateMany({
        where: { id, deletedAt: null, status: 'CONVERTED', convertedSaleId: null },
        data: { status: 'ACCEPTED', convertedAt: null },
      });
    }
    // Claim: atomic status transition, only one converter wins.
    const claim = await db.quotation.updateMany({
      where: { id, deletedAt: null, convertedSaleId: null, status: { not: 'CONVERTED' } },
      data: { status: 'CONVERTED', convertedAt: new Date() },
    });
    if (claim.count === 0) throw new ConflictException('Quotation already converted');

    const lineDiscountTotal = q.items.reduce((s, i) => s + poishaOf(i.discountAmount), 0);
    const invoiceDiscountPoisha = Math.max(0, poishaOf(q.discountAmount) - lineDiscountTotal);
    const saleDto: CreateSaleDto = {
      branchId: q.branchId,
      customerId,
      items: q.items.map((item) => {
        const product = productById.get(item.productId!)!;
        return product.sellByWeight
          ? {
              productId: item.productId!,
              variantId: item.variantId ?? undefined,
              quantityDecimal: Number(item.quantity),
              displayUnit: product.displayUnitCode ?? 'kg',
            }
          : {
              productId: item.productId!,
              variantId: item.variantId ?? undefined,
              quantity: Number(item.quantity),
            };
      }),
      taxRatePercent: Number(q.taxRatePercent),
      payments:
        payments.length > 0
          ? payments
          : [{ method: 'CREDIT' as const, amount: Number(q.totalAmount) }],
      note: `Converted from quotation ${q.number}`,
    };

    try {
      const { sale } = await this.sales.create(user, saleDto, `quotation-${q.id}`, {
        quotationPricing: {
          unitPricePoisha: q.items.map((i) => poishaOf(i.unitPrice)),
          lineDiscountPoisha: q.items.map((i) => poishaOf(i.discountAmount)),
          invoiceDiscountPoisha,
        },
      });
      await db.quotation.updateMany({
        where: { id, deletedAt: null },
        data: { status: 'CONVERTED', convertedSaleId: sale.id, convertedAt: new Date() },
      });
      await this.prisma.audit({
        tenantId: user.tenantId,
        actorUserId: user.userId,
        action: 'quotation.converted',
        entityType: 'Quotation',
        entityId: id,
        metadata: { number: q.number, saleId: sale.id, invoiceNo: sale.invoiceNo },
      });
      return { quotation: await this.get(user, id), sale };
    } catch (error) {
      // Roll the claim back so the quote can be fixed and retried —
      // unless a sale actually landed (idempotent replay will link it).
      const landed = await db.sale.findFirst({
        where: { idempotencyKey: `quotation-${q.id}` },
        select: { id: true },
      });
      if (landed) {
        await db.quotation.updateMany({
          where: { id, deletedAt: null },
          data: { status: 'CONVERTED', convertedSaleId: landed.id },
        });
      } else {
        await db.quotation.updateMany({
          where: { id, deletedAt: null, convertedSaleId: null },
          data: { status: q.status === 'CONVERTED' ? 'ACCEPTED' : q.status, convertedAt: null },
        });
      }
      throw error;
    }
  }
}
