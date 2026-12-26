import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import type {
  ChallanStatusInput,
  CreateChallanDto,
  ListChallansQueryDto,
  UpdateChallanStatusDto,
} from './challans.dto';

const INCLUDE = {
  items: { orderBy: { createdAt: 'asc' } },
  branch: { select: { id: true, name: true, code: true, address: true, phone: true } },
  customer: { select: { id: true, name: true, phone: true, address: true } },
  sale: { select: { id: true, invoiceNo: true, totalAmount: true, dueAmount: true } },
} as const;

/** Allowed lifecycle moves; RETURNED/CANCELLED are terminal. */
export const CHALLAN_TRANSITIONS: Record<ChallanStatusInput, ChallanStatusInput[]> = {
  DRAFT: ['DISPATCHED', 'CANCELLED'],
  DISPATCHED: ['DELIVERED', 'RETURNED', 'CANCELLED'],
  DELIVERED: ['RETURNED'],
  RETURNED: [],
  CANCELLED: [],
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function serializeChallan(c: any) {
  if (!c) return c;
  const out = { ...c };
  if (Array.isArray(c.items)) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    out.items = c.items.map((item: any) => ({ ...item, quantity: Number(item.quantity) }));
    out.totalQuantity = out.items.reduce(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (s: number, i: any) => s + i.quantity,
      0,
    );
  }
  if (c.sale) {
    out.sale = {
      ...c.sale,
      totalAmount: Number(c.sale.totalAmount).toFixed(2),
      dueAmount: Number(c.sale.dueAmount).toFixed(2),
    };
  }
  return out;
}

/**
 * Delivery challan / delivery note. Document only: creating, dispatching
 * or delivering a challan moves NO money and NO stock — that happens
 * through the linked Sale (POS) or inventory adjustments. A challan can
 * be created manually or prefilled from a sale (items/customer/branch).
 */
@Injectable()
export class ChallansService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccess: BranchAccessService,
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
      },
    });
    if (!tenant) throw new NotFoundException('Business not found');
    return tenant;
  }

  /** Validate branch/customer/sale/products; prefill from sale when needed. */
  private async prepare(user: AuthenticatedUser, dto: CreateChallanDto) {
    const db = this.tenant(user);

    let sale: {
      id: string;
      branchId: string;
      customerId: string | null;
      customer: { id: string; name: string; phone: string | null; address: string | null } | null;
      items: {
        productId: string;
        variantId: string | null;
        productName: string;
        quantity: number;
        returnedQuantity: number;
        displayQuantity: unknown;
        displayUnit: string | null;
      }[];
    } | null = null;
    if (dto.saleId) {
      sale = await db.sale.findFirst({
        where: { id: dto.saleId, deletedAt: null },
        select: {
          id: true,
          branchId: true,
          customerId: true,
          customer: { select: { id: true, name: true, phone: true, address: true } },
          items: {
            select: {
              productId: true,
              variantId: true,
              productName: true,
              quantity: true,
              returnedQuantity: true,
              displayQuantity: true,
              displayUnit: true,
            },
            orderBy: { createdAt: 'asc' },
          },
        },
      });
      if (!sale) throw new NotFoundException('Sale not found');
      await this.branchAccess.assertBranchAccess(user, sale.branchId);
    }

    const branchId = dto.branchId ?? sale?.branchId;
    if (!branchId) {
      throw new BadRequestException('branchId is required (or link a sale with saleId)');
    }
    await this.branchAccess.assertBranchAccess(user, branchId);
    const branch = await db.branch.findFirst({
      where: { id: branchId, deletedAt: null, isActive: true },
      select: { id: true },
    });
    if (!branch) throw new NotFoundException('Branch not found');

    let customer: { id: string; name: string; phone: string | null; address: string | null } | null =
      null;
    const customerId = dto.customerId ?? sale?.customerId ?? undefined;
    if (customerId) {
      customer =
        sale?.customer && sale.customer.id === customerId
          ? sale.customer
          : await db.customer.findFirst({
              where: { id: customerId, deletedAt: null },
              select: { id: true, name: true, phone: true, address: true },
            });
      if (!customer) throw new NotFoundException('Customer not found');
    }

    // Lines: explicit items, or prefilled from the linked sale
    // (net of returns; weight lines use the display quantity/unit).
    const rawItems =
      dto.items && dto.items.length > 0
        ? dto.items
        : sale
          ? sale.items
              .map((i) => ({
                productId: i.productId,
                variantId: i.variantId ?? undefined,
                name: i.productName,
                quantity:
                  i.displayQuantity != null
                    ? Number(i.displayQuantity)
                    : i.quantity - i.returnedQuantity,
                unitLabel: i.displayUnit ?? undefined,
              }))
              .filter((i) => i.quantity > 0)
          : [];
    if (rawItems.length === 0) {
      throw new UnprocessableEntityException(
        'Challan needs at least one item (add items or link a sale with items)',
      );
    }

    const productIds = [...new Set(rawItems.map((i) => i.productId).filter(Boolean))] as string[];
    const products = productIds.length
      ? await db.product.findMany({ where: { id: { in: productIds } }, include: { variants: true } })
      : [];
    const byId = new Map(products.map((p) => [p.id, p]));

    const lines = rawItems.map((item) => {
      const product = item.productId ? byId.get(item.productId) : undefined;
      if (item.productId && !product) {
        throw new NotFoundException(`Product not found: ${item.productId}`);
      }
      let variantName: string | null = null;
      if (item.variantId) {
        const variant = product?.variants.find((v) => v.id === item.variantId);
        if (!variant) throw new NotFoundException('Variant not found for product');
        variantName = variant.name;
      }
      const name = (item.name?.trim() ||
        (product ? (variantName ? `${product.name} (${variantName})` : product.name) : '')) as string;
      if (!name) throw new BadRequestException('Each challan line needs a product or a name');
      return {
        tenantId: user.tenantId,
        productId: item.productId ?? null,
        variantId: item.variantId ?? null,
        name,
        quantity: item.quantity,
        unitLabel: item.unitLabel?.trim() || null,
      };
    });

    const status = dto.status ?? 'DRAFT';
    return {
      lines,
      data: {
        branchId,
        customerId: customer?.id ?? null,
        customerName: dto.customerName?.trim() || customer?.name || null,
        customerPhone: dto.customerPhone?.trim() || customer?.phone || null,
        saleId: sale?.id ?? null,
        status,
        deliveryAddress: dto.deliveryAddress?.trim() || customer?.address || null,
        vehicle: dto.vehicle?.trim() || null,
        driverName: dto.driverName?.trim() || null,
        driverPhone: dto.driverPhone?.trim() || null,
        note: dto.note?.trim() || null,
        dispatchedAt: status === 'DISPATCHED' ? new Date() : null,
      },
    };
  }

  async create(user: AuthenticatedUser, dto: CreateChallanDto) {
    const { lines, data } = await this.prepare(user, dto);
    const id = await this.prisma.db.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO "TenantCounter" ("id","tenantId","key","value","createdAt","updatedAt")
        VALUES (gen_random_uuid()::text, ${user.tenantId}, 'CHALLAN', 0, now(), now())
        ON CONFLICT ("tenantId","key") DO NOTHING`;
      const rows = await tx.$queryRaw<{ id: string; value: number }[]>`
        SELECT "id","value" FROM "TenantCounter"
        WHERE "tenantId" = ${user.tenantId} AND "key" = 'CHALLAN' FOR UPDATE`;
      const counter = rows[0]!;
      let next = counter.value;
      let number = '';
      for (;;) {
        next += 1;
        number = `CH-${String(next).padStart(6, '0')}`;
        const clash = await tx.deliveryChallan.findFirst({
          where: { tenantId: user.tenantId, number },
          select: { id: true },
        });
        if (!clash) break;
      }
      await tx.tenantCounter.update({ where: { id: counter.id }, data: { value: next } });
      const created = await tx.deliveryChallan.create({
        data: {
          tenantId: user.tenantId,
          number,
          ...data,
          createdByMembershipId: user.membershipId,
          items: { create: lines },
        },
        select: { id: true },
      });
      return created.id;
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'challan.created',
      entityType: 'DeliveryChallan',
      entityId: id,
      metadata: { saleId: data.saleId, status: data.status, items: lines.length },
    });
    return this.get(user, id);
  }

  async list(user: AuthenticatedUser, query: ListChallansQueryDto) {
    const db = this.tenant(user);
    const search = query.search?.trim();
    const where = {
      deletedAt: null,
      ...(query.status ? { status: query.status } : {}),
      ...(query.branchId ? { branchId: query.branchId } : {}),
      ...(search
        ? {
            OR: [
              { number: { contains: search, mode: 'insensitive' as const } },
              { customerName: { contains: search, mode: 'insensitive' as const } },
              { customerPhone: { contains: search } },
              { driverName: { contains: search, mode: 'insensitive' as const } },
              { vehicle: { contains: search, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      db.deliveryChallan.findMany({
        where,
        include: INCLUDE,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      db.deliveryChallan.count({ where }),
    ]);
    return {
      items: rows.map(serializeChallan),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  private async find(user: AuthenticatedUser, id: string) {
    const c = await this.tenant(user).deliveryChallan.findFirst({
      where: { id, deletedAt: null },
      include: INCLUDE,
    });
    if (!c) throw new NotFoundException('Challan not found');
    await this.branchAccess.assertBranchAccess(user, c.branchId);
    return c;
  }

  async get(user: AuthenticatedUser, id: string) {
    const c = await this.find(user, id);
    const business = await this.business(user);
    return { ...serializeChallan(c), business };
  }

  /** Edit is DRAFT-only; once dispatched the document is the record. */
  async update(user: AuthenticatedUser, id: string, dto: CreateChallanDto) {
    const existing = await this.find(user, id);
    if (existing.status !== 'DRAFT') {
      throw new ConflictException('Only a draft challan can be edited');
    }
    const { lines, data } = await this.prepare(user, dto);
    const { dispatchedAt: _ignored, ...rest } = data;
    await this.prisma.db.$transaction(async (tx) => {
      await tx.deliveryChallanItem.deleteMany({
        where: { tenantId: user.tenantId, challanId: id },
      });
      await tx.deliveryChallan.updateMany({
        where: { id, tenantId: user.tenantId, deletedAt: null },
        data: {
          ...rest,
          dispatchedAt: rest.status === 'DISPATCHED' ? new Date() : null,
        },
      });
      await tx.deliveryChallanItem.createMany({
        data: lines.map((line) => ({ ...line, challanId: id })),
      });
    });
    return this.get(user, id);
  }

  async setStatus(user: AuthenticatedUser, id: string, dto: UpdateChallanStatusDto) {
    const existing = await this.find(user, id);
    const from = existing.status as ChallanStatusInput;
    if (from !== dto.status && !CHALLAN_TRANSITIONS[from].includes(dto.status)) {
      throw new UnprocessableEntityException(
        `Challan cannot move from ${from} to ${dto.status}`,
      );
    }
    const now = new Date();
    await this.tenant(user).deliveryChallan.updateMany({
      where: { id, deletedAt: null },
      data: {
        status: dto.status,
        ...(dto.status === 'DISPATCHED' && !existing.dispatchedAt
          ? { dispatchedAt: now }
          : {}),
        ...(dto.status === 'DELIVERED'
          ? {
              deliveredAt: now,
              ...(dto.receivedBy?.trim() ? { receivedBy: dto.receivedBy.trim() } : {}),
            }
          : {}),
        ...(dto.status === 'RETURNED' ? { returnedAt: now } : {}),
      },
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'challan.status',
      entityType: 'DeliveryChallan',
      entityId: id,
      metadata: { number: existing.number, from, to: dto.status },
    });
    return this.get(user, id);
  }

  async remove(user: AuthenticatedUser, id: string) {
    const existing = await this.find(user, id);
    if (existing.status !== 'DRAFT' && existing.status !== 'CANCELLED') {
      throw new ConflictException('Only a draft or cancelled challan can be deleted');
    }
    await this.tenant(user).deliveryChallan.updateMany({
      where: { id, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    return { ok: true as const };
  }
}
