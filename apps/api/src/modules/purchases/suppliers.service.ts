import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import { dec, poishaOf } from '../sales/sales.service';
import type { CreateSupplierDto, ListSuppliersQueryDto, UpdateSupplierDto } from './purchases.dto';
import { serializePurchase, serializeSupplier } from './serialize';

/**
 * Suppliers (Phase 9). currentBalance is the payable cache:
 *   balance = openingBalance + Σ(recognised received value − returns)
 *             − Σ(supplier payments OUT − refunds IN)
 * Positive = shop owes supplier (due); negative = advance paid.
 * Balance is only mutated inside purchase/payment transactions
 * (purchases.service.ts) under a supplier row lock.
 */
@Injectable()
export class SuppliersService {
  constructor(private readonly prisma: PrismaService) {}

  private tenant(user: AuthenticatedUser) {
    return this.prisma.tenant(user.tenantId);
  }

  async list(user: AuthenticatedUser, query: ListSuppliersQueryDto) {
    const search = query.search?.trim();
    const where = {
      deletedAt: null,
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' as const } },
              { phone: { contains: search } },
              { contactPerson: { contains: search, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };
    const db = this.tenant(user);
    const [items, total] = await Promise.all([
      db.supplier.findMany({
        where,
        orderBy: [{ currentBalance: 'desc' }, { name: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      db.supplier.count({ where }),
    ]);
    return {
      items: items.map(serializeSupplier),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  private async assertPhoneFree(user: AuthenticatedUser, phone: string | null, exceptId?: string) {
    if (!phone) return;
    const clash = await this.tenant(user).supplier.findFirst({
      where: { phone, ...(exceptId ? { id: { not: exceptId } } : {}) },
      select: { id: true, name: true },
    });
    if (clash) {
      throw new ConflictException(`A supplier with phone ${phone} already exists (${clash.name})`);
    }
  }

  async create(user: AuthenticatedUser, dto: CreateSupplierDto) {
    const phone = dto.phone?.trim() || null;
    await this.assertPhoneFree(user, phone);
    const opening = poishaOf(dto.openingBalance ?? 0);
    const supplier = await this.tenant(user).supplier.create({
      data: {
        tenantId: user.tenantId,
        name: dto.name.trim(),
        contactPerson: dto.contactPerson?.trim() || null,
        phone,
        email: dto.email?.trim() || null,
        address: dto.address?.trim() || null,
        tradeLicense: dto.tradeLicense?.trim() || null,
        tin: dto.tin?.trim() || null,
        openingBalance: dec(opening),
        currentBalance: dec(opening),
      },
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'supplier.create',
      entityType: 'Supplier',
      entityId: supplier.id,
      metadata: { name: supplier.name, phone, openingBalance: dec(opening) },
    });
    return serializeSupplier(supplier);
  }

  async get(user: AuthenticatedUser, supplierId: string) {
    const db = this.tenant(user);
    const supplier = await db.supplier.findFirst({
      where: { id: supplierId, deletedAt: null },
    });
    if (!supplier) throw new NotFoundException('Supplier not found');
    const [recentPurchases, recentPayments, totals] = await Promise.all([
      db.purchase.findMany({
        where: { supplierId, deletedAt: null },
        orderBy: { purchasedAt: 'desc' },
        take: 20,
        include: {
          branch: { select: { id: true, name: true, code: true } },
          warehouse: { select: { id: true, name: true, code: true } },
          supplier: { select: { id: true, name: true, phone: true } },
        },
      }),
      db.payment.findMany({
        where: { supplierId },
        orderBy: { paidAt: 'desc' },
        take: 20,
      }),
      db.purchase.aggregate({
        where: { supplierId, deletedAt: null, status: { not: 'CANCELLED' } },
        _sum: { receivedValue: true, returnedAmount: true, paidAmount: true, dueAmount: true },
        _count: { _all: true },
      }),
    ]);
    return {
      ...serializeSupplier(supplier),
      totals: {
        purchaseCount: totals._count._all,
        totalReceivedValue: dec(
          poishaOf(totals._sum.receivedValue) - poishaOf(totals._sum.returnedAmount),
        ),
        totalPaidAllocated: dec(poishaOf(totals._sum.paidAmount)),
        totalDue: dec(poishaOf(totals._sum.dueAmount)),
      },
      recentPurchases: recentPurchases.map((p) => serializePurchase(p)),
      recentPayments: recentPayments.map((p) => ({ ...p, amount: dec(poishaOf(p.amount)) })),
    };
  }

  async update(user: AuthenticatedUser, supplierId: string, dto: UpdateSupplierDto) {
    const db = this.tenant(user);
    const existing = await db.supplier.findFirst({
      where: { id: supplierId, deletedAt: null },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('Supplier not found');
    const phone = dto.phone !== undefined ? dto.phone.trim() || null : undefined;
    if (phone) await this.assertPhoneFree(user, phone, supplierId);
    await db.supplier.updateMany({
      where: { id: supplierId },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.contactPerson !== undefined
          ? { contactPerson: dto.contactPerson.trim() || null }
          : {}),
        ...(phone !== undefined ? { phone } : {}),
        ...(dto.email !== undefined ? { email: dto.email.trim() || null } : {}),
        ...(dto.address !== undefined ? { address: dto.address.trim() || null } : {}),
        ...(dto.tradeLicense !== undefined
          ? { tradeLicense: dto.tradeLicense.trim() || null }
          : {}),
        ...(dto.tin !== undefined ? { tin: dto.tin.trim() || null } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
    const supplier = await db.supplier.findFirst({ where: { id: supplierId } });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'supplier.update',
      entityType: 'Supplier',
      entityId: supplierId,
      metadata: { fields: Object.keys(dto) },
    });
    return serializeSupplier(supplier);
  }

  async archive(user: AuthenticatedUser, supplierId: string) {
    return this.update(user, supplierId, { isActive: false });
  }
}
