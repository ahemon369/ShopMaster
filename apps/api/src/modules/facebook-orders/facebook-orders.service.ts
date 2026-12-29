import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { normalizeBdPhone, parseFacebookOrder, rankVoiceMatches } from '@shopmaster/shared';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { createDeliveryInTx } from '../../common/delivery-create';
import { dec, poishaOf } from '../../common/money';
import { PrismaService } from '../prisma/prisma.service';
import { serializeOrderRequest } from '../public-catalog/public-catalog.service';
import { QuotationsService } from '../sales/quotations.service';
import type { CreateSaleDto } from '../sales/sales.dto';
import { SalesService } from '../sales/sales.service';
import type {
  ConvertFacebookOrderDto,
  CreateFacebookOrderDto,
  FacebookDeliveryDto,
  ListFacebookOrdersQueryDto,
} from './facebook-orders.dto';

interface ResolvedLine {
  productId: string | null;
  name: string;
  quantity: number;
  unitPricePoisha: number;
  custom: boolean;
}

/**
 * Facebook Order -> Invoice (Step 9). Practical BD-seller flow, NOT a
 * Facebook Graph integration (that needs a Page access token + Meta
 * app review): paste the Messenger message -> shared parser hints ->
 * editable review -> confirm.
 *
 * Confirm modes:
 *  - ORDER_REQUEST: lead in the online-orders inbox (source FACEBOOK)
 *  - QUOTATION: real quotation (custom lines stay custom)
 *  - INVOICE: real sale via SalesService (stock, due/COD, loyalty);
 *    custom lines become non-stock products so the invoice is exact.
 * Customer is deduped by normalized BD phone. Matched products are
 * re-priced server-side; parsed/entered prices only price custom
 * lines. Optional delivery: sale-linked in INVOICE mode (COD = due),
 * order-request-linked otherwise (COD = order total).
 */
@Injectable()
export class FacebookOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccess: BranchAccessService,
    private readonly sales: SalesService,
    private readonly quotations: QuotationsService,
  ) {}

  private tenant(user: AuthenticatedUser) {
    return this.prisma.tenant(user.tenantId);
  }

  /** Parse pasted text + fuzzy product suggestions per line. */
  async parse(user: AuthenticatedUser, text: string) {
    const parsed = parseFacebookOrder(text);
    const products = await this.tenant(user).product.findMany({
      where: { isActive: true, deletedAt: null },
      select: {
        id: true,
        name: true,
        sku: true,
        barcode: true,
        salePricePoisha: true,
        brand: { select: { name: true } },
      },
      orderBy: { name: 'asc' },
      take: 2000,
    });
    const candidates = products.map((p) => ({
      id: p.id,
      name: p.name,
      sku: p.sku,
      barcode: p.barcode,
      brand: p.brand?.name ?? null,
      salePricePoisha: p.salePricePoisha,
    }));
    return {
      ...parsed,
      items: parsed.items.map((item) => {
        const ranked = rankVoiceMatches(item.name, candidates).slice(0, 3);
        return {
          ...item,
          suggestedProductId: ranked[0]?.confident ? ranked[0].item.id : null,
          matches: ranked.map((r) => ({
            productId: r.item.id,
            name: r.item.name,
            brand: r.item.brand,
            salePrice: dec(r.item.salePricePoisha),
            score: r.score,
            confident: r.confident,
          })),
        };
      }),
    };
  }

  async list(user: AuthenticatedUser, query: ListFacebookOrdersQueryDto) {
    const db = this.tenant(user);
    const search = query.search?.trim();
    const where = {
      source: { in: ['FACEBOOK', 'MANUAL'] as never[] },
      ...(query.status ? { status: query.status } : {}),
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
    const [rows, total] = await Promise.all([
      db.orderRequest.findMany({
        where,
        include: { items: { orderBy: { productName: 'asc' } } },
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      db.orderRequest.count({ where }),
    ]);
    return {
      items: rows.map(serializeOrderRequest),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  private async resolveLines(
    user: AuthenticatedUser,
    items: CreateFacebookOrderDto['items'],
  ): Promise<ResolvedLine[]> {
    const db = this.tenant(user);
    const ids = [...new Set(items.map((i) => i.productId).filter(Boolean))] as string[];
    const products = ids.length
      ? await db.product.findMany({
          where: { id: { in: ids }, isActive: true, deletedAt: null },
          select: { id: true, name: true, salePricePoisha: true },
        })
      : [];
    const byId = new Map(products.map((p) => [p.id, p]));
    return items.map((item) => {
      const name = item.name.trim();
      if (!name) throw new BadRequestException('Each line needs a product name');
      if (item.productId) {
        const product = byId.get(item.productId);
        if (!product) throw new NotFoundException(`Product not found: ${item.productId}`);
        return {
          productId: product.id,
          name: product.name,
          quantity: item.quantity,
          // Server re-prices matched products; entered price ignored.
          unitPricePoisha: product.salePricePoisha,
          custom: false,
        };
      }
      const unitPricePoisha = poishaOf(item.unitPrice ?? 0);
      if (unitPricePoisha <= 0) {
        throw new UnprocessableEntityException(
          `Custom line "${name}" needs a unit price (no catalog match)`,
        );
      }
      return { productId: null, name, quantity: item.quantity, unitPricePoisha, custom: true };
    });
  }

  /** Customer deduped by normalized phone (unique tenant+phone). */
  private async upsertCustomer(
    user: AuthenticatedUser,
    name: string,
    phone: string,
    address?: string,
  ) {
    const db = this.tenant(user);
    const existing = await db.customer.findFirst({
      where: { phone, deletedAt: null },
      select: { id: true, name: true, address: true },
    });
    if (existing) {
      if (address && !existing.address) {
        await db.customer.updateMany({ where: { id: existing.id }, data: { address } });
      }
      return { id: existing.id, created: false };
    }
    const created = await db.customer.create({
      data: {
        tenantId: user.tenantId,
        name: name.trim(),
        phone,
        address: address?.trim() || null,
        note: 'Created from Facebook order',
      },
      select: { id: true },
    });
    return { id: created.id, created: true };
  }

  private async createOrderRow(
    user: AuthenticatedUser,
    input: {
      source: 'FACEBOOK' | 'MANUAL';
      rawText?: string;
      customerId: string;
      customerName: string;
      customerPhone: string;
      customerAddress?: string;
      note?: string;
      lines: ResolvedLine[];
      deliveryChargePoisha: number;
    },
  ) {
    const itemsTotal = input.lines.reduce((s, l) => s + l.unitPricePoisha * l.quantity, 0);
    const totalPoisha = itemsTotal + input.deliveryChargePoisha;
    return this.prisma.db.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO "TenantCounter" ("id","tenantId","key","value","createdAt","updatedAt")
        VALUES (gen_random_uuid()::text, ${user.tenantId}, 'ORDER_REQUEST', 0, now(), now())
        ON CONFLICT ("tenantId","key") DO NOTHING`;
      const rows = await tx.$queryRaw<{ id: string; value: number }[]>`
        SELECT "id","value" FROM "TenantCounter"
        WHERE "tenantId" = ${user.tenantId} AND "key" = 'ORDER_REQUEST' FOR UPDATE`;
      const counter = rows[0]!;
      let next = counter.value;
      let number = '';
      for (;;) {
        next += 1;
        number = `OR-${String(next).padStart(6, '0')}`;
        const clash = await tx.orderRequest.findFirst({
          where: { tenantId: user.tenantId, number },
          select: { id: true },
        });
        if (!clash) break;
      }
      await tx.tenantCounter.update({ where: { id: counter.id }, data: { value: next } });
      return tx.orderRequest.create({
        data: {
          tenantId: user.tenantId,
          number,
          source: input.source,
          customerId: input.customerId,
          customerName: input.customerName.trim(),
          customerPhone: input.customerPhone,
          customerAddress: input.customerAddress?.trim() || null,
          rawText: input.rawText?.trim() || null,
          note: input.note?.trim() || null,
          totalAmount: dec(totalPoisha),
          items: {
            create: input.lines.map((l) => ({
              tenantId: user.tenantId,
              productId: l.productId,
              productName: l.custom ? `${l.name} (custom)` : l.name,
              unitPrice: dec(l.unitPricePoisha),
              quantity: l.quantity,
              lineTotal: dec(l.unitPricePoisha * l.quantity),
            })),
          },
        },
        include: { items: true },
      });
    });
  }

  /**
   * Custom line -> non-stock product so SalesService can invoice it
   * exactly (no stock deduction). Reused by exact name + marker.
   */
  private async customProductId(user: AuthenticatedUser, line: ResolvedLine): Promise<string> {
    const db = this.tenant(user);
    const existing = await db.product.findFirst({
      where: {
        name: line.name,
        description: 'Facebook order custom line',
        deletedAt: null,
      },
      select: { id: true, salePricePoisha: true },
    });
    if (existing && existing.salePricePoisha === line.unitPricePoisha) return existing.id;
    let unit = await db.unit.findFirst({ where: { shortCode: 'pcs' }, select: { id: true } });
    if (!unit) {
      unit = await db.unit.create({
        data: { tenantId: user.tenantId, name: 'Piece', shortCode: 'pcs' },
        select: { id: true },
      });
    }
    const created = await db.product.create({
      data: {
        tenantId: user.tenantId,
        unitId: unit.id,
        name: line.name,
        sku: `FB-CUSTOM-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 9999)}`,
        description: 'Facebook order custom line',
        costPricePoisha: 0,
        salePricePoisha: line.unitPricePoisha,
        trackStock: false,
      },
      select: { id: true },
    });
    return created.id;
  }

  private assertModePermissions(
    user: AuthenticatedUser,
    mode: string,
    delivery?: FacebookDeliveryDto,
  ) {
    if (mode === 'INVOICE' && !user.permissions.includes('sale.create')) {
      throw new ForbiddenException('You do not have permission to create invoices');
    }
    if (delivery && !user.permissions.includes('delivery.manage')) {
      throw new ForbiddenException('You do not have permission to create deliveries');
    }
  }

  /** Convert an existing order row to quotation/invoice (+delivery). */
  private async convert(
    user: AuthenticatedUser,
    order: {
      id: string;
      number: string;
      customerId: string | null;
      customerName: string;
      customerPhone: string;
      customerAddress: string | null;
      totalAmount: unknown;
    },
    lines: ResolvedLine[],
    input: {
      branchId: string;
      mode: 'QUOTATION' | 'INVOICE';
      delivery?: FacebookDeliveryDto;
      advance?: CreateFacebookOrderDto['advance'];
    },
  ) {
    this.assertModePermissions(user, input.mode, input.delivery);
    await this.branchAccess.assertBranchAccess(user, input.branchId);
    const deliveryChargePoisha = input.delivery ? poishaOf(input.delivery.charge) : 0;
    const address = order.customerAddress?.trim();
    if (input.delivery && !address) {
      throw new BadRequestException('Customer address is required for delivery');
    }

    if (input.mode === 'QUOTATION') {
      const quotation = await this.quotations.create(user, {
        branchId: input.branchId,
        customerId: order.customerId ?? undefined,
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        status: 'SENT',
        note: `Facebook order ${order.number}`,
        items: lines.map((l) => ({
          productId: l.productId ?? undefined,
          name: l.custom ? `${l.name} (custom)` : l.name,
          quantity: l.quantity,
          unitPrice: l.unitPricePoisha / 100,
        })),
      });
      let delivery: { id: string; number: string } | null = null;
      if (input.delivery) {
        delivery = await this.prisma.db.$transaction((tx) =>
          createDeliveryInTx(tx, user.tenantId, user.membershipId, {
            branchId: input.branchId,
            orderRequestId: order.id,
            customerId: order.customerId,
            customerName: order.customerName,
            customerPhone: order.customerPhone,
            address: address!,
            area: input.delivery!.area,
            city: input.delivery!.city,
            itemsNote: lines.map((l) => `${l.name} x${l.quantity}`).join(', '),
            deliveryChargePoisha,
            codAmountPoisha: poishaOf(order.totalAmount),
            riderName: input.delivery!.riderName,
            riderPhone: input.delivery!.riderPhone,
            timeSlot: input.delivery!.timeSlot,
          }),
        );
      }
      await this.tenant(user).orderRequest.updateMany({
        where: { id: order.id },
        data: { status: 'CONVERTED', convertedQuotationId: quotation.id },
      });
      return { quotation, delivery };
    }

    // INVOICE: real sale, fully due (COD) unless advance received.
    const saleItems: CreateSaleDto['items'] = [];
    for (const line of lines) {
      saleItems.push({
        productId: line.productId ?? (await this.customProductId(user, line)),
        quantity: line.quantity,
      });
    }
    const { sale } = await this.sales.create(
      user,
      {
        branchId: input.branchId,
        customerId: order.customerId ?? undefined,
        items: saleItems,
        payments: input.advance
          ? [
              {
                method: input.advance.method,
                amount: input.advance.amount,
                reference: input.advance.reference,
              },
            ]
          : [],
        delivery: input.delivery
          ? {
              charge: input.delivery.charge,
              customerName: order.customerName,
              customerPhone: order.customerPhone,
              address: address!,
              area: input.delivery.area,
              city: input.delivery.city,
              riderName: input.delivery.riderName,
              riderPhone: input.delivery.riderPhone,
              timeSlot: input.delivery.timeSlot,
            }
          : undefined,
        note: `Facebook order ${order.number}`,
        idempotencyKey: `fb-order-${order.id}`,
      } as CreateSaleDto,
      `fb-order-${order.id}`,
    );
    await this.tenant(user).orderRequest.updateMany({
      where: { id: order.id },
      data: { status: 'CONVERTED', convertedSaleId: sale.id },
    });
    // Link the sale-created delivery back to the order request too.
    if (input.delivery) {
      await this.tenant(user).delivery.updateMany({
        where: { saleId: sale.id, orderRequestId: null },
        data: { orderRequestId: order.id },
      });
      // Keep the returned sale snapshot consistent with the link.
      if (Array.isArray(sale.deliveries)) {
        for (const d of sale.deliveries) if (!d.orderRequestId) d.orderRequestId = order.id;
      }
    }
    return { sale };
  }

  async create(user: AuthenticatedUser, dto: CreateFacebookOrderDto) {
    this.assertModePermissions(user, dto.mode, dto.delivery);
    await this.branchAccess.assertBranchAccess(user, dto.branchId);
    const phone = normalizeBdPhone(dto.customerPhone);
    if (!phone) {
      throw new BadRequestException('customerPhone must be a valid BD mobile (01XXXXXXXXX)');
    }
    if (dto.delivery && !dto.customerAddress?.trim()) {
      throw new BadRequestException('Customer address is required for delivery');
    }
    const lines = await this.resolveLines(user, dto.items);
    const customer = await this.upsertCustomer(user, dto.customerName, phone, dto.customerAddress);
    const deliveryChargePoisha = dto.delivery ? poishaOf(dto.delivery.charge) : 0;
    const order = await this.createOrderRow(user, {
      source: dto.source ?? 'FACEBOOK',
      rawText: dto.rawText,
      customerId: customer.id,
      customerName: dto.customerName,
      customerPhone: phone,
      customerAddress: dto.customerAddress,
      note: dto.note,
      lines,
      deliveryChargePoisha,
    });

    let extra: Record<string, unknown> = {};
    if (dto.mode === 'ORDER_REQUEST') {
      if (dto.delivery) {
        const delivery = await this.prisma.db.$transaction((tx) =>
          createDeliveryInTx(tx, user.tenantId, user.membershipId, {
            branchId: dto.branchId,
            orderRequestId: order.id,
            customerId: customer.id,
            customerName: dto.customerName.trim(),
            customerPhone: phone,
            address: dto.customerAddress!.trim(),
            area: dto.delivery!.area,
            city: dto.delivery!.city,
            itemsNote: lines.map((l) => `${l.name} x${l.quantity}`).join(', '),
            deliveryChargePoisha,
            codAmountPoisha: poishaOf(order.totalAmount),
            riderName: dto.delivery!.riderName,
            riderPhone: dto.delivery!.riderPhone,
            timeSlot: dto.delivery!.timeSlot,
          }),
        );
        extra = { delivery };
      }
    } else {
      extra = await this.convert(user, order, lines, {
        branchId: dto.branchId,
        mode: dto.mode,
        delivery: dto.delivery,
        advance: dto.advance,
      });
    }

    const fresh = await this.tenant(user).orderRequest.findFirst({
      where: { id: order.id },
      include: { items: { orderBy: { productName: 'asc' } } },
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'facebook_order.created',
      entityType: 'OrderRequest',
      entityId: order.id,
      metadata: {
        mode: dto.mode,
        source: dto.source ?? 'FACEBOOK',
        customerCreated: customer.created,
      },
    });
    return { order: serializeOrderRequest(fresh), customerCreated: customer.created, ...extra };
  }

  /** Retry/convert a still-open Facebook/manual order request. */
  async convertExisting(user: AuthenticatedUser, id: string, dto: ConvertFacebookOrderDto) {
    const db = this.tenant(user);
    const order = await db.orderRequest.findFirst({
      where: { id, source: { in: ['FACEBOOK', 'MANUAL'] as never[] } },
      include: { items: true },
    });
    if (!order) throw new NotFoundException('Facebook order not found');
    if (order.status === 'CONVERTED' || order.convertedSaleId || order.convertedQuotationId) {
      throw new ConflictException('Order already converted');
    }
    if (order.status === 'CANCELLED') throw new ConflictException('Cancelled order cannot convert');
    const lines: ResolvedLine[] = order.items.map((i) => ({
      productId: i.productId,
      name: i.productName.replace(/ \(custom\)$/, ''),
      quantity: i.quantity,
      unitPricePoisha: poishaOf(i.unitPrice),
      custom: !i.productId,
    }));
    const extra = await this.convert(user, order, lines, dto);
    const fresh = await db.orderRequest.findFirst({
      where: { id },
      include: { items: { orderBy: { productName: 'asc' } } },
    });
    return { order: serializeOrderRequest(fresh), ...extra };
  }
}
