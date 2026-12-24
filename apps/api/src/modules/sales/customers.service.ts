import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import type { CollectDueDto, CreateCustomerDto, ListCustomersQueryDto } from './sales.dto';
import { dec, poishaOf, serializeSale } from './sales.service';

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
    creditLimit: Number(c.creditLimit ?? 0).toFixed(2),
    openingBalance: Number(c.openingBalance ?? 0).toFixed(2),
    currentBalance: Number(c.currentBalance ?? 0).toFixed(2),
  };
}

@Injectable()
export class CustomersService {
  constructor(private readonly prisma: PrismaService) {}

  private tenant(user: AuthenticatedUser) {
    return this.prisma.tenant(user.tenantId);
  }

  async list(user: AuthenticatedUser, query: ListCustomersQueryDto) {
    const search = query.search?.trim();
    const where = {
      deletedAt: null,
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
    const customer = await this.tenant(user).customer.create({
      data: {
        tenantId: user.tenantId,
        name: dto.name.trim(),
        phone,
        email: dto.email?.trim() || null,
        address: dto.address?.trim() || null,
        creditLimit: dec(poishaOf(dto.creditLimit ?? 0)),
      },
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
    const customer = await db.customer.findFirst({ where: { id: customerId, deletedAt: null } });
    if (!customer) throw new NotFoundException('Customer not found');
    const [recentSales, recentPayments] = await Promise.all([
      db.sale.findMany({
        where: { customerId, deletedAt: null },
        orderBy: { soldAt: 'desc' },
        take: 20,
        include: { branch: { select: { id: true, name: true, code: true } } },
      }),
      db.payment.findMany({
        where: { customerId },
        orderBy: { paidAt: 'desc' },
        take: 20,
      }),
    ]);
    return {
      ...serializeCustomer(customer),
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
    const amount = poishaOf(dto.amount);
    if (amount <= 0) throw new BadRequestException('Amount must be positive');

    const allocations = await this.prisma.db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ currentBalance: string; name: string }[]>`
        SELECT "currentBalance"::text AS "currentBalance", "name" FROM "Customer"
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
      const payment = await tx.payment.create({
        data: {
          tenantId: user.tenantId,
          direction: 'IN',
          method,
          amount: dec(amount),
          customerId,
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
        select: { id: true, invoiceNo: true, paidAmount: true, dueAmount: true },
      });
      let left = amount;
      const allocated: { saleId: string; invoiceNo: string; amount: string }[] = [];
      for (const sale of dueSales) {
        if (left <= 0) break;
        const applied = Math.min(left, poishaOf(sale.dueAmount));
        const dueAfter = poishaOf(sale.dueAmount) - applied;
        const paidAfter = poishaOf(sale.paidAmount) + applied;
        await tx.sale.update({
          where: { id: sale.id },
          data: {
            paidAmount: dec(paidAfter),
            dueAmount: dec(dueAfter),
            paymentStatus: dueAfter === 0 ? 'PAID' : 'PARTIALLY_PAID',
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
        allocated.push({ saleId: sale.id, invoiceNo: sale.invoiceNo, amount: dec(applied) });
        left -= applied;
      }
      await tx.customer.update({
        where: { id: customerId },
        data: { currentBalance: dec(balance - amount) },
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'customer.due.collect',
          entityType: 'Customer',
          entityId: customerId,
          metadata: { amount: dec(amount), method, paymentId: payment.id, allocated },
        },
      });
      return allocated;
    });

    const customer = await this.get(user, customerId);
    return { customer, allocations };
  }
}
