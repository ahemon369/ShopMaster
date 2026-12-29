import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { applyBankDelta, assertMethodBankAccount } from '../../common/bank';
import { assertValidDhakaDate, dhakaAgeDays, dhakaDateOnly, dhakaDateString } from '../../common/dhaka-date';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import type { CustomerGroup } from '@shopmaster/db';
import { NotificationService } from '../notifications/notifications.module';
import { PrismaService } from '../prisma/prisma.service';
import type {
  CollectDueDto,
  CreateCustomerDto,
  CreateCustomerGroupDto,
  ListCustomersQueryDto,
  UpdateCustomerDto,
  UpdateCustomerGroupDto,
} from './sales.dto';
import { roundPoints } from '@shopmaster/shared';
import { dec, poishaOf, serializeSale } from './sales.service';
import { bdt } from '../../common/money';

/**
 * Customers + baki (credit) collection (Phase 7). currentBalance is the
 * receivable cache: +due at sale time, −due-reduction at return/void,
 * −collection here. Collections allocate to the customer's oldest due
 * sales first, updating each sale/invoice paid+due+paymentStatus.
 * Over-collection (advance) is rejected — balance never goes negative.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function serializeCustomer(c: any) {
  return {
    ...c,
    creditLimit: dec(poishaOf(c.creditLimit)),
    openingBalance: dec(poishaOf(c.openingBalance)),
    currentBalance: dec(poishaOf(c.currentBalance)),
    loyaltyPoints: Number(c.loyaltyPoints ?? 0),
    walletBalance: dec(poishaOf(c.walletBalance)),
    priceTier: c.priceTier ?? 'RETAIL',
    discountPercent: Number(c.discountPercent ?? 0),
    birthday: c.birthday ? c.birthday.toISOString().slice(0, 10) : null,
    group: c.group
      ? {
          id: c.group.id,
          name: c.group.name,
          discountPercent: Number(c.group.discountPercent ?? 0),
          isActive: c.group.isActive,
        }
      : null,
  };
}

function serializeGroup(
  g: CustomerGroup & { _count?: { customers: number } },
) {
  const { _count, ...rest } = g;
  return {
    ...rest,
    discountPercent: Number(g.discountPercent ?? 0),
    customerCount: _count?.customers ?? undefined,
  };
}

@Injectable()
export class CustomersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationService,
  ) {}

  private tenant(user: AuthenticatedUser) {
    return this.prisma.tenant(user.tenantId);
  }

  async list(user: AuthenticatedUser, query: ListCustomersQueryDto) {
    const search = query.search?.trim();
    const where = {
      deletedAt: null,
      ...(query.groupId ? { groupId: query.groupId } : {}),
      ...(query.dueOnly ? { currentBalance: { gt: 0 } } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' as const } },
              { phone: { contains: search } },
            ],
          }
        : {}),
    };
    const db = this.tenant(user);
    const [items, total] = await Promise.all([
      db.customer.findMany({
        where,
        include: { group: { select: { id: true, name: true, discountPercent: true, isActive: true } } },
        orderBy: [{ currentBalance: 'desc' }, { name: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      db.customer.count({ where }),
    ]);
    return {
      items: items.map(serializeCustomer),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async create(user: AuthenticatedUser, dto: CreateCustomerDto) {
    const phone = dto.phone?.trim() || null;
    if (phone) {
      const clash = await this.tenant(user).customer.findFirst({
        where: { phone },
        select: { id: true, name: true },
      });
      if (clash) {
        throw new ConflictException(
          `A customer with phone ${phone} already exists (${clash.name})`,
        );
      }
    }
    if (dto.groupId) await this.assertGroup(user, dto.groupId);
    if (dto.birthday) assertValidDhakaDate(dto.birthday, 'birthday');
    const opening = poishaOf(dto.openingBalance ?? 0);
    const customer = await this.tenant(user).customer.create({
      data: {
        tenantId: user.tenantId,
        groupId: dto.groupId ?? null,
        name: dto.name.trim(),
        phone,
        email: dto.email?.trim() || null,
        address: dto.address?.trim() || null,
        area: dto.area?.trim() || null,
        city: dto.city?.trim() || null,
        birthday: dto.birthday ? dhakaDateOnly(dto.birthday) : null,
        note: dto.note?.trim() || null,
        creditLimit: dec(poishaOf(dto.creditLimit ?? 0)),
        priceTier: dto.priceTier ?? 'RETAIL',
        discountPercent: (dto.discountPercent ?? 0).toFixed(2),
        openingBalance: dec(opening),
        currentBalance: dec(opening),
      },
      include: { group: { select: { id: true, name: true, discountPercent: true, isActive: true } } },
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'customer.create',
      entityType: 'Customer',
      entityId: customer.id,
      metadata: { name: customer.name, phone },
    });
    return serializeCustomer(customer);
  }

  async get(user: AuthenticatedUser, customerId: string) {
    const db = this.tenant(user);
    const customer = await db.customer.findFirst({
      where: { id: customerId, deletedAt: null },
      include: { group: { select: { id: true, name: true, discountPercent: true, isActive: true } } },
    });
    if (!customer) throw new NotFoundException('Customer not found');
    const [recentSales, recentPayments, saleTotals, paymentTotals, lastSale] = await Promise.all([
      db.sale.findMany({
        where: { customerId, deletedAt: null },
        orderBy: { soldAt: 'desc' },
        take: 20,
        include: {
          branch: { select: { id: true, name: true, code: true } },
          _count: { select: { items: true } },
        },
      }),
      db.payment.findMany({
        where: { customerId },
        orderBy: { paidAt: 'desc' },
        take: 20,
      }),
      db.sale.aggregate({
        where: {
          customerId,
          deletedAt: null,
          status: { in: ['COMPLETED', 'PARTIALLY_RETURNED', 'RETURNED'] },
        },
        _sum: { totalAmount: true, returnedAmount: true },
        _count: { _all: true },
      }),
      db.payment.groupBy({
        by: ['direction'],
        where: { customerId, OR: [{ saleId: null }, { sale: { status: { not: 'CANCELLED' } } }] },
        _sum: { amount: true },
      }),
      db.sale.findFirst({
        where: { customerId, deletedAt: null, status: { not: 'CANCELLED' } },
        orderBy: { soldAt: 'desc' },
        select: { soldAt: true, invoiceNo: true },
      }),
    ]);
    const paidIn = poishaOf(paymentTotals.find((t) => t.direction === 'IN')?._sum.amount);
    const refundedOut = poishaOf(paymentTotals.find((t) => t.direction === 'OUT')?._sum.amount);
    return {
      ...serializeCustomer(customer),
      totals: {
        orders: saleTotals._count._all,
        totalPurchased: dec(poishaOf(saleTotals._sum.totalAmount)),
        totalReturned: dec(poishaOf(saleTotals._sum.returnedAmount)),
        totalPaid: dec(paidIn),
        totalRefunded: dec(refundedOut),
        dueAmount: dec(Math.max(poishaOf(customer.currentBalance), 0)),
        lastPurchaseAt: lastSale ? lastSale.soldAt.toISOString() : null,
        lastInvoiceNo: lastSale?.invoiceNo ?? null,
      },
      recentSales: recentSales.map((s) => serializeSale(s)),
      recentPayments: recentPayments.map((p) => ({
        ...p,
        amount: Number(p.amount).toFixed(2),
      })),
    };
  }

  async collectDue(user: AuthenticatedUser, customerId: string, dto: CollectDueDto) {
    const method = dto.method ?? 'CASH';
    if (method === 'CREDIT') {
      throw new BadRequestException('Due collection method cannot be CREDIT');
    }
    assertMethodBankAccount(method, dto.bankAccountId);
    const amount = poishaOf(dto.amount);
    if (amount <= 0) throw new BadRequestException('Amount must be positive');

    const allocations = await this.prisma.db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        { currentBalance: string; name: string; loyaltyPoints: string }[]
      >`
        SELECT "currentBalance"::text AS "currentBalance", "name", "loyaltyPoints"::text AS "loyaltyPoints" FROM "Customer"
        WHERE "id" = ${customerId} AND "tenantId" = ${user.tenantId} AND "deletedAt" IS NULL
        FOR UPDATE`;
      const row = rows[0];
      if (!row) throw new NotFoundException('Customer not found');
      const balance = poishaOf(row.currentBalance);
      if (amount > balance) {
        throw new UnprocessableEntityException(
          `Collection ${dec(amount)} exceeds outstanding balance ${dec(balance)} (advances are not supported)`,
        );
      }
      if (dto.bankAccountId) {
        await applyBankDelta(tx, user.tenantId, dto.bankAccountId, amount);
      }
      const payment = await tx.payment.create({
        data: {
          tenantId: user.tenantId,
          direction: 'IN',
          method,
          amount: dec(amount),
          customerId,
          bankAccountId: dto.bankAccountId ?? null,
          createdByMembershipId: user.membershipId,
          reference: dto.reference?.trim() || null,
          note: 'Baki due collection',
        },
      });
      // Allocate oldest-due-first so per-sale due/paymentStatus stay truthful.
      const dueSales = await tx.sale.findMany({
        where: {
          tenantId: user.tenantId,
          customerId,
          deletedAt: null,
          status: { in: ['COMPLETED', 'PARTIALLY_RETURNED'] },
          dueAmount: { gt: 0 },
        },
        orderBy: { soldAt: 'asc' },
        select: {
          id: true,
          invoiceNo: true,
          paidAmount: true,
          dueAmount: true,
          totalAmount: true,
          returnedAmount: true,
          loyaltyPointsEarned: true,
          loyaltyPointsPotential: true,
          loyaltyEarnPaidBasisPoisha: true,
        },
      });
      let left = amount;
      let loyaltyAwardedTotal = 0;
      const allocated: {
        saleId: string;
        invoiceNo: string;
        amount: string;
        loyaltyPointsAwarded: number;
      }[] = [];
      for (const sale of dueSales) {
        if (left <= 0) break;
        const applied = Math.min(left, poishaOf(sale.dueAmount));
        const dueAfter = poishaOf(sale.dueAmount) - applied;
        const paidAfter = poishaOf(sale.paidAmount) + applied;
        // Retroactive loyalty: award incremental points for the newly-paid
        // proportion, capped at the sale-time potential snapshot. Legacy
        // sales without a snapshot derive potential from earned/paid basis
        // when possible; otherwise no award (never guess rates).
        const totalPoisha = poishaOf(sale.totalAmount);
        const alreadyAwarded = Number(sale.loyaltyPointsEarned ?? 0);
        let potential =
          sale.loyaltyPointsPotential == null ? null : Number(sale.loyaltyPointsPotential);
        if (potential == null && alreadyAwarded > 0 && poishaOf(sale.paidAmount) > 0 && totalPoisha > 0) {
          potential = roundPoints((alreadyAwarded * totalPoisha) / poishaOf(sale.paidAmount));
        }
        let award = 0;
        if (potential != null && potential > 0 && totalPoisha > 0) {
          const returnedPoisha = poishaOf(sale.returnedAmount);
          const earnablePaid = Math.min(paidAfter, Math.max(0, totalPoisha - returnedPoisha));
          const target = roundPoints((potential * earnablePaid) / totalPoisha);
          award = Math.max(0, roundPoints(target - alreadyAwarded));
        }
        await tx.sale.update({
          where: { id: sale.id },
          data: {
            paidAmount: dec(paidAfter),
            dueAmount: dec(dueAfter),
            paymentStatus: dueAfter === 0 ? 'PAID' : 'PARTIALLY_PAID',
            ...(award > 0
              ? {
                  loyaltyPointsEarned: roundPoints(alreadyAwarded + award),
                  loyaltyEarnPaidBasisPoisha: paidAfter,
                  ...(sale.loyaltyPointsPotential == null && potential != null
                    ? { loyaltyPointsPotential: potential }
                    : {}),
                }
              : {}),
          },
        });
        loyaltyAwardedTotal = roundPoints(loyaltyAwardedTotal + award);
        await tx.invoice.updateMany({
          where: { saleId: sale.id, tenantId: user.tenantId },
          data: {
            paidAmount: dec(paidAfter),
            dueAmount: dec(dueAfter),
            status: dueAfter === 0 ? 'PAID' : 'ISSUED',
          },
        });
        allocated.push({
          saleId: sale.id,
          invoiceNo: sale.invoiceNo,
          amount: dec(applied),
          loyaltyPointsAwarded: award,
        });
        left -= applied;
      }
      await tx.customer.update({
        where: { id: customerId },
        data: {
          currentBalance: dec(balance - amount),
          ...(loyaltyAwardedTotal > 0
            ? { loyaltyPoints: roundPoints(Number(row.loyaltyPoints) + loyaltyAwardedTotal) }
            : {}),
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'customer.due.collect',
          entityType: 'Customer',
          entityId: customerId,
          metadata: { amount: dec(amount), method, paymentId: payment.id, allocated, loyaltyPointsAwarded: loyaltyAwardedTotal },
        },
      });
      return { allocated, paymentId: payment.id, customerName: row.name, loyaltyAwardedTotal };
    });

    await this.notifications.notifyRolesSafe(user.tenantId, ['OWNER', 'ADMIN', 'MANAGER'], {
      type: 'PAYMENT_RECEIVED',
      severity: 'INFO',
      title: `Baki collected: ${bdt(amount)} from ${allocations.customerName}`,
      body: `Due collection of ${bdt(amount)} via ${method} from ${allocations.customerName}.`,
      entityType: 'Customer',
      entityId: customerId,
      dedupeKey: `baki-collection:${allocations.paymentId}`,
      metadata: { amount: dec(amount), method, paymentId: allocations.paymentId },
    });
    const customer = await this.get(user, customerId);
    return {
      customer,
      allocations: allocations.allocated,
      loyaltyPointsAwarded: allocations.loyaltyAwardedTotal,
    };
  }

  // ------------------------------------------------------------ CRM groups
  private async assertGroup(user: AuthenticatedUser, groupId: string) {
    const group = await this.tenant(user).customerGroup.findFirst({
      where: { id: groupId },
      select: { id: true, isActive: true },
    });
    if (!group) throw new NotFoundException('Customer group not found');
    return group;
  }

  async listGroups(user: AuthenticatedUser) {
    const items = await this.tenant(user).customerGroup.findMany({
      orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
      include: { _count: { select: { customers: { where: { deletedAt: null } } } } },
    });
    return { items: items.map(serializeGroup) };
  }

  async createGroup(user: AuthenticatedUser, dto: CreateCustomerGroupDto) {
    const name = dto.name.trim();
    const clash = await this.tenant(user).customerGroup.findFirst({
      where: { name: { equals: name, mode: 'insensitive' } },
      select: { id: true },
    });
    if (clash) throw new ConflictException(`Customer group "${name}" already exists`);
    const created = await this.tenant(user).customerGroup.create({
      data: {
        tenantId: user.tenantId,
        name,
        discountPercent: (dto.discountPercent ?? 0).toFixed(2),
        note: dto.note?.trim() || null,
      },
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'customer.group.create',
      entityType: 'CustomerGroup',
      entityId: created.id,
      metadata: { name, discountPercent: dto.discountPercent ?? 0 },
    });
    return serializeGroup(created);
  }

  async updateGroup(user: AuthenticatedUser, id: string, dto: UpdateCustomerGroupDto) {
    const db = this.tenant(user);
    const existing = await db.customerGroup.findFirst({ where: { id } });
    if (!existing) throw new NotFoundException('Customer group not found');
    if (dto.name && dto.name.trim().toLowerCase() !== existing.name.toLowerCase()) {
      const clash = await db.customerGroup.findFirst({
        where: { name: { equals: dto.name.trim(), mode: 'insensitive' }, id: { not: id } },
        select: { id: true },
      });
      if (clash) throw new ConflictException(`Customer group "${dto.name.trim()}" already exists`);
    }
    await db.customerGroup.updateMany({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.discountPercent !== undefined
          ? { discountPercent: dto.discountPercent.toFixed(2) }
          : {}),
        ...(dto.note !== undefined ? { note: dto.note.trim() || null } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
    const updated = await db.customerGroup.findFirst({ where: { id } });
    if (!updated) throw new NotFoundException('Customer group not found');
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'customer.group.update',
      entityType: 'CustomerGroup',
      entityId: id,
      metadata: { ...dto },
    });
    return serializeGroup(updated);
  }

  async archiveGroup(user: AuthenticatedUser, id: string) {
    return this.updateGroup(user, id, { isActive: false });
  }

  async update(user: AuthenticatedUser, customerId: string, dto: UpdateCustomerDto) {
    const db = this.tenant(user);
    const existing = await db.customer.findFirst({ where: { id: customerId, deletedAt: null } });
    if (!existing) throw new NotFoundException('Customer not found');
    const phone = dto.phone !== undefined ? dto.phone.trim() || null : existing.phone;
    if (phone && phone !== existing.phone) {
      const clash = await db.customer.findFirst({
        where: { phone, id: { not: customerId } },
        select: { id: true, name: true },
      });
      if (clash) {
        throw new ConflictException(`A customer with phone ${phone} already exists (${clash.name})`);
      }
    }
    if (dto.groupId) await this.assertGroup(user, dto.groupId);
    if (dto.birthday) assertValidDhakaDate(dto.birthday, 'birthday');
    await db.customer.updateMany({
      where: { id: customerId },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        phone,
        ...(dto.email !== undefined ? { email: dto.email.trim() || null } : {}),
        ...(dto.address !== undefined ? { address: dto.address.trim() || null } : {}),
        ...(dto.area !== undefined ? { area: dto.area.trim() || null } : {}),
        ...(dto.city !== undefined ? { city: dto.city.trim() || null } : {}),
        ...(dto.birthday !== undefined
          ? { birthday: dto.birthday ? dhakaDateOnly(dto.birthday) : null }
          : {}),
        ...(dto.note !== undefined ? { note: dto.note.trim() || null } : {}),
        ...(dto.groupId !== undefined ? { groupId: dto.groupId || null } : {}),
        ...(dto.creditLimit !== undefined
          ? { creditLimit: dec(poishaOf(dto.creditLimit)) }
          : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        ...(dto.priceTier !== undefined ? { priceTier: dto.priceTier } : {}),
        ...(dto.discountPercent !== undefined
          ? { discountPercent: dto.discountPercent.toFixed(2) }
          : {}),
      },
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'customer.update',
      entityType: 'Customer',
      entityId: customerId,
      metadata: { fields: Object.keys(dto) },
    });
    return this.get(user, customerId);
  }

  /**
   * Customer ledger (Phase 10): chronological baki account.
   *   balance = openingBalance
   *           + Σ sale totals (COMPLETED/PARTIALLY_RETURNED/RETURNED)
   *           − Σ return values − Σ payments IN + Σ refunds OUT
   * Payments tied to CANCELLED (voided) sales are excluded with their sale.
   * The final running balance reconciles to Customer.currentBalance.
   */
  async ledger(user: AuthenticatedUser, customerId: string) {
    const db = this.tenant(user);
    const customer = await db.customer.findFirst({
      where: { id: customerId, deletedAt: null },
      include: { group: { select: { id: true, name: true, discountPercent: true, isActive: true } } },
    });
    if (!customer) throw new NotFoundException('Customer not found');
    const [sales, returns, payments] = await Promise.all([
      db.sale.findMany({
        where: {
          customerId,
          deletedAt: null,
          status: { in: ['COMPLETED', 'PARTIALLY_RETURNED', 'RETURNED'] },
        },
        orderBy: { soldAt: 'asc' },
        select: { id: true, invoiceNo: true, totalAmount: true, soldAt: true, status: true },
      }),
      db.saleReturn.findMany({
        where: { sale: { customerId } },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          amount: true,
          createdAt: true,
          sale: { select: { invoiceNo: true } },
        },
      }),
      db.payment.findMany({
        where: {
          customerId,
          OR: [{ saleId: null }, { sale: { status: { not: 'CANCELLED' } } }],
        },
        orderBy: { paidAt: 'asc' },
        select: {
          id: true,
          direction: true,
          method: true,
          amount: true,
          paidAt: true,
          reference: true,
          note: true,
          sale: { select: { invoiceNo: true } },
        },
      }),
    ]);
    type Entry = {
      id: string;
      type: 'OPENING' | 'SALE' | 'RETURN' | 'PAYMENT' | 'REFUND';
      at: Date;
      label: string;
      debitPoisha: number;
      creditPoisha: number;
    };
    const opening = poishaOf(customer.openingBalance);
    const entries: Entry[] = [
      ...(opening !== 0
        ? [
            {
              id: 'opening',
              type: 'OPENING' as const,
              at: customer.createdAt,
              label: 'Opening balance',
              debitPoisha: opening,
              creditPoisha: 0,
            },
          ]
        : []),
      ...sales.map((s) => ({
        id: s.id,
        type: 'SALE' as const,
        at: s.soldAt,
        label: `Sale ${s.invoiceNo}`,
        debitPoisha: poishaOf(s.totalAmount),
        creditPoisha: 0,
      })),
      ...returns.map((r) => ({
        id: r.id,
        type: 'RETURN' as const,
        at: r.createdAt,
        label: `Return against ${r.sale.invoiceNo}`,
        debitPoisha: 0,
        creditPoisha: poishaOf(r.amount),
      })),
      ...payments.map((p) => ({
        id: p.id,
        type: p.direction === 'IN' ? ('PAYMENT' as const) : ('REFUND' as const),
        at: p.paidAt,
        label:
          p.direction === 'IN'
            ? p.sale?.invoiceNo
              ? `Payment for ${p.sale.invoiceNo} (${p.method})`
              : `Baki collection (${p.method})`
            : `Refund${p.sale?.invoiceNo ? ` for ${p.sale.invoiceNo}` : ''} (${p.method})`,
        debitPoisha: p.direction === 'OUT' ? poishaOf(p.amount) : 0,
        creditPoisha: p.direction === 'IN' ? poishaOf(p.amount) : 0,
      })),
    ];
    entries.sort((a, b) => a.at.getTime() - b.at.getTime() || a.id.localeCompare(b.id));
    let running = 0;
    const out = entries.map((e) => {
      running += e.debitPoisha - e.creditPoisha;
      return {
        id: e.id,
        type: e.type,
        at: e.at.toISOString(),
        date: dhakaDateString(e.at),
        label: e.label,
        debit: dec(e.debitPoisha),
        credit: dec(e.creditPoisha),
        runningBalance: dec(running),
      };
    });
    const current = poishaOf(customer.currentBalance);
    return {
      customer: serializeCustomer(customer),
      entries: out,
      computedBalance: dec(running),
      currentBalance: dec(current),
      reconciles: running === current,
    };
  }

  /** Baki due reminders: customers with due, oldest-due first. */
  async dueReminders(user: AuthenticatedUser, filter?: string) {
    const minAge = filter === '30' ? 30 : filter === '7' ? 7 : 0;
    const db = this.tenant(user);
    const [customers, tenant] = await Promise.all([
      db.customer.findMany({
        where: { deletedAt: null, currentBalance: { gt: 0 } },
        select: { id: true, name: true, phone: true, currentBalance: true, createdAt: true },
        orderBy: { currentBalance: 'desc' },
        take: 500,
      }),
      this.prisma.db.tenant.findUnique({ where: { id: user.tenantId }, select: { name: true } }),
    ]);
    const ids = customers.map((c) => c.id);
    const [dueSales, lastPayments, reminderAgg] = ids.length
      ? await Promise.all([
          db.sale.findMany({
            where: { customerId: { in: ids }, dueAmount: { gt: 0 }, deletedAt: null, status: { not: 'CANCELLED' } },
            select: { customerId: true, invoiceNo: true, soldAt: true, dueAmount: true },
            orderBy: { soldAt: 'asc' },
          }),
          db.payment.groupBy({
            by: ['customerId'],
            where: { customerId: { in: ids }, direction: 'IN' },
            _max: { paidAt: true },
          }),
          db.dueReminderLog.groupBy({
            by: ['customerId'],
            where: { customerId: { in: ids } },
            _count: { _all: true },
            _max: { createdAt: true },
          }),
        ])
      : [[], [], []];
    const oldest = new Map<string, (typeof dueSales)[number]>();
    for (const sale of dueSales) {
      if (sale.customerId && !oldest.has(sale.customerId)) oldest.set(sale.customerId, sale);
    }
    const lastPay = new Map(lastPayments.map((r) => [r.customerId, r._max.paidAt]));
    const reminders = new Map(reminderAgg.map((r) => [r.customerId, r]));
    const now = new Date();
    const all = customers
      .map((c) => {
        const sale = oldest.get(c.id);
        const oldestAt = sale?.soldAt ?? c.createdAt;
        const rem = reminders.get(c.id);
        return {
          customerId: c.id,
          name: c.name,
          phone: c.phone,
          dueAmount: dec(poishaOf(c.currentBalance)),
          oldestInvoiceNo: sale?.invoiceNo ?? null,
          oldestInvoiceDate: dhakaDateString(oldestAt),
          ageDays: dhakaAgeDays(oldestAt, now),
          lastPaymentDate: lastPay.get(c.id) ? dhakaDateString(lastPay.get(c.id) as Date) : null,
          reminderCount: rem?._count._all ?? 0,
          lastRemindedAt: rem?._max.createdAt ? rem._max.createdAt.toISOString() : null,
        };
      })
      .sort((a, b) => b.ageDays - a.ageDays || Number(b.dueAmount) - Number(a.dueAmount));
    const sum = (rows: typeof all) => dec(rows.reduce((acc, r) => acc + poishaOf(r.dueAmount), 0));
    return {
      shopName: tenant?.name ?? '',
      summary: {
        totalDue: sum(all),
        customersWithDue: all.length,
        due30Plus: sum(all.filter((r) => r.ageDays >= 30)),
        customers30Plus: all.filter((r) => r.ageDays >= 30).length,
      },
      items: all.filter((r) => r.ageDays >= minAge),
    };
  }

  async markReminded(user: AuthenticatedUser, customerId: string, channel?: string) {
    const db = this.tenant(user);
    const customer = await db.customer.findFirst({
      where: { id: customerId, deletedAt: null },
      select: { id: true, name: true, currentBalance: true },
    });
    if (!customer) throw new NotFoundException('Customer not found');
    if (poishaOf(customer.currentBalance) <= 0) {
      throw new UnprocessableEntityException('Customer has no outstanding due');
    }
    const oldest = await db.sale.findFirst({
      where: { customerId, dueAmount: { gt: 0 }, deletedAt: null, status: { not: 'CANCELLED' } },
      orderBy: { soldAt: 'asc' },
      select: { invoiceNo: true },
    });
    const log = await db.dueReminderLog.create({
      data: {
        tenantId: user.tenantId,
        customerId,
        channel: (channel ?? 'WHATSAPP').toUpperCase().slice(0, 20),
        amountSnapshot: dec(poishaOf(customer.currentBalance)),
        oldestInvoiceNo: oldest?.invoiceNo ?? null,
        sentByUserId: user.userId,
      },
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'customer.due.reminder',
      entityType: 'Customer',
      entityId: customerId,
      metadata: { channel: log.channel, amount: dec(poishaOf(customer.currentBalance)) },
    });
    return { id: log.id, customerId, channel: log.channel, createdAt: log.createdAt.toISOString() };
  }
}
