import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { createNotification } from '@shopmaster/db';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { normalizeCatalogSlug } from '../../common/catalog-slug';
import { bdt, dec, poishaOf } from '../../common/money';
import { PrismaService } from '../prisma/prisma.service';
import type { CreateOrderRequestDto, ListOrderRequestsQueryDto } from './public-catalog.dto';

/**
 * Public online catalog (/shop/[slug]) + order-request inbox.
 * Public payload is an explicit allow-list: shop name/logo/phone/address,
 * categories, and active products with RETAIL price + in/out availability
 * only. Cost/wholesale prices, exact stock, SKU/barcode, supplier and
 * customer data are never selected. Disabled/unknown catalog => 404.
 * Order requests are leads: server re-prices every line from
 * salePricePoisha; no stock/money movement, no fake online payment.
 */
@Injectable()
export class PublicCatalogService {
  constructor(private readonly prisma: PrismaService) {}

  private async tenantBySlug(slugRaw: string) {
    const slug = normalizeCatalogSlug(slugRaw ?? '');
    if (!slug) throw new NotFoundException('Shop not found');
    const tenant = await this.prisma.db.tenant.findFirst({
      where: { catalogSlug: slug, catalogEnabled: true },
      select: {
        id: true,
        name: true,
        catalogSlug: true,
        logoUrl: true,
        phone: true,
        addressLine: true,
        city: true,
        district: true,
        status: true,
      },
    });
    if (!tenant || tenant.status === 'SUSPENDED' || tenant.status === 'CANCELLED') {
      throw new NotFoundException('Shop not found');
    }
    return tenant;
  }

  async catalog(slugRaw: string) {
    const tenant = await this.tenantBySlug(slugRaw);
    const [categories, products] = await Promise.all([
      this.prisma.db.category.findMany({
        where: { tenantId: tenant.id, isActive: true, deletedAt: null },
        select: { id: true, name: true, sortOrder: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      }),
      this.prisma.db.product.findMany({
        where: { tenantId: tenant.id, isActive: true, deletedAt: null },
        select: {
          id: true,
          name: true,
          description: true,
          salePricePoisha: true,
          imageUrl: true,
          trackStock: true,
          sellByWeight: true,
          displayUnitCode: true,
          category: { select: { id: true, name: true } },
          brand: { select: { name: true } },
          unit: { select: { shortCode: true } },
          stocks: { select: { quantity: true } },
        },
        orderBy: { name: 'asc' },
        take: 1000,
      }),
    ]);
    const usedCategoryIds = new Set(
      products.map((p) => p.category?.id).filter(Boolean) as string[],
    );
    return {
      shop: {
        name: tenant.name,
        slug: tenant.catalogSlug,
        logoUrl: tenant.logoUrl,
        phone: tenant.phone,
        addressLine: tenant.addressLine,
        city: tenant.city,
        district: tenant.district,
      },
      categories: categories
        .filter((c) => usedCategoryIds.has(c.id))
        .map((c) => ({ id: c.id, name: c.name })),
      products: products.map((p) => {
        const qty = p.stocks.reduce((sum, s) => sum + s.quantity, 0);
        return {
          id: p.id,
          name: p.name,
          description: p.description,
          price: dec(p.salePricePoisha),
          imageUrl: p.imageUrl,
          categoryId: p.category?.id ?? null,
          categoryName: p.category?.name ?? null,
          brandName: p.brand?.name ?? null,
          unit: p.displayUnitCode ?? p.unit?.shortCode ?? null,
          sellByWeight: p.sellByWeight,
          inStock: !p.trackStock || qty > 0,
        };
      }),
    };
  }

  async createOrderRequest(slugRaw: string, dto: CreateOrderRequestDto) {
    const tenant = await this.tenantBySlug(slugRaw);
    // Merge duplicate product lines.
    const qtyById = new Map<string, number>();
    for (const item of dto.items) {
      qtyById.set(item.productId, (qtyById.get(item.productId) ?? 0) + item.quantity);
    }
    const ids = [...qtyById.keys()];
    const products = await this.prisma.db.product.findMany({
      where: { tenantId: tenant.id, id: { in: ids }, isActive: true, deletedAt: null },
      select: { id: true, name: true, salePricePoisha: true },
    });
    if (products.length !== ids.length) {
      throw new BadRequestException('One or more products are not available in this shop');
    }
    const lines = products.map((p) => {
      const quantity = qtyById.get(p.id)!;
      if (quantity > 999) throw new BadRequestException('Quantity too large');
      return {
        productId: p.id,
        productName: p.name,
        unitPricePoisha: p.salePricePoisha,
        quantity,
        lineTotalPoisha: p.salePricePoisha * quantity,
      };
    });
    const totalPoisha = lines.reduce((sum, l) => sum + l.lineTotalPoisha, 0);

    const created = await this.prisma.db.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO "TenantCounter" ("id","tenantId","key","value","createdAt","updatedAt")
        VALUES (gen_random_uuid()::text, ${tenant.id}, 'ORDER_REQUEST', 0, now(), now())
        ON CONFLICT ("tenantId","key") DO NOTHING`;
      const rows = await tx.$queryRaw<{ id: string; value: number }[]>`
        SELECT "id","value" FROM "TenantCounter"
        WHERE "tenantId" = ${tenant.id} AND "key" = 'ORDER_REQUEST' FOR UPDATE`;
      const counter = rows[0]!;
      let next = counter.value;
      let number = '';
      for (;;) {
        next += 1;
        number = `OR-${String(next).padStart(6, '0')}`;
        const clash = await tx.orderRequest.findFirst({
          where: { tenantId: tenant.id, number },
          select: { id: true },
        });
        if (!clash) break;
      }
      await tx.tenantCounter.update({ where: { id: counter.id }, data: { value: next } });
      return tx.orderRequest.create({
        data: {
          tenantId: tenant.id,
          number,
          customerName: dto.customerName.trim(),
          customerPhone: dto.customerPhone.trim(),
          note: dto.note?.trim() || null,
          totalAmount: dec(totalPoisha),
          items: {
            create: lines.map((l) => ({
              tenantId: tenant.id,
              productId: l.productId,
              productName: l.productName,
              unitPrice: dec(l.unitPricePoisha),
              quantity: l.quantity,
              lineTotal: dec(l.lineTotalPoisha),
            })),
          },
        },
        include: { items: true },
      });
    });

    await createNotification(this.prisma.db, {
      tenantId: tenant.id,
      type: 'ORDER_REQUEST',
      title: `New online order request ${created.number}: ${bdt(totalPoisha)}`,
      body: `${created.customerName} (${created.customerPhone})`,
      entityType: 'OrderRequest',
      entityId: created.id,
      dedupeKey: `order-request:${created.id}`,
    }).catch(() => undefined);

    return serializeOrderRequest(created);
  }

  // ---- Owner inbox (tenant from JWT only) ----

  async list(user: AuthenticatedUser, query: ListOrderRequestsQueryDto) {
    const db = this.prisma.tenant(user.tenantId);
    const search = query.search?.trim();
    const where = {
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
    const [rows, total, newCount] = await Promise.all([
      db.orderRequest.findMany({
        where,
        include: { items: { orderBy: { productName: 'asc' } } },
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      db.orderRequest.count({ where }),
      db.orderRequest.count({ where: { status: 'NEW' } }),
    ]);
    return {
      items: rows.map(serializeOrderRequest),
      total,
      newCount,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async setStatus(user: AuthenticatedUser, id: string, status: string) {
    const db = this.prisma.tenant(user.tenantId);
    const existing = await db.orderRequest.findFirst({ where: { id }, select: { id: true } });
    if (!existing) throw new NotFoundException('Order request not found');
    await db.orderRequest.updateMany({ where: { id }, data: { status: status as never } });
    const row = await db.orderRequest.findFirst({
      where: { id },
      include: { items: { orderBy: { productName: 'asc' } } },
    });
    return serializeOrderRequest(row);
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function serializeOrderRequest(row: any) {
  if (!row) return row;
  return {
    id: row.id,
    number: row.number,
    status: row.status,
    source: row.source ?? 'CATALOG',
    customerId: row.customerId ?? null,
    customerName: row.customerName,
    customerPhone: row.customerPhone,
    customerAddress: row.customerAddress ?? null,
    rawText: row.rawText ?? null,
    note: row.note,
    totalAmount: dec(poishaOf(row.totalAmount)),
    convertedSaleId: row.convertedSaleId ?? null,
    convertedQuotationId: row.convertedQuotationId ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    items: (row.items ?? []).map((i: any) => ({
      id: i.id,
      productId: i.productId,
      custom: !i.productId,
      productName: i.productName,
      unitPrice: dec(poishaOf(i.unitPrice)),
      quantity: i.quantity,
      lineTotal: dec(poishaOf(i.lineTotal)),
    })),
  };
}
