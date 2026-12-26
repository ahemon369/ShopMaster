import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { buildInstallmentSchedule, installmentRowStatus, roundPoints } from '@shopmaster/shared';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { applyBankDelta, assertMethodBankAccount } from '../../common/bank';
import {
  assertValidDhakaDate,
  dhakaDateOnly,
  dhakaDateString,
  dhakaToday,
} from '../../common/dhaka-date';
import { dec, poishaOf } from '../../common/money';
import { NotificationService } from '../notifications/notifications.module';
import { PrismaService } from '../prisma/prisma.service';
import type {
  CreateInstallmentPlanDto,
  EligibleSalesQueryDto,
  ListInstallmentsQueryDto,
  PayInstallmentDto,
} from './installments.dto';

/**
 * Installment (kisti) plans over a sale's outstanding due.
 *
 * Accounting contract (no double counting): the plan/schedule tables are
 * TRACKING ONLY. A kisti payment creates exactly one Payment row via the
 * same semantics as baki due collection, but targeted at the plan's sale
 * (collectDue allocates oldest-first across sales, which could settle a
 * different invoice): sale paid/due/paymentStatus, invoice, customer
 * currentBalance, bank balance and retroactive loyalty all move in the
 * same transaction as the schedule allocation.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function serializePlan(plan: any, today: string) {
  const schedule = [...(plan.schedule ?? [])]
    .sort((a, b) => a.sequence - b.sequence)
    .map((row) => {
      const amount = poishaOf(row.amount);
      const paid = poishaOf(row.paidAmount);
      const dueDate =
        row.dueDate instanceof Date ? row.dueDate.toISOString().slice(0, 10) : String(row.dueDate);
      const status = installmentRowStatus({
        amountPoisha: amount,
        paidPoisha: paid,
        dueDate,
        today,
      });
      return {
        id: row.id,
        sequence: row.sequence,
        dueDate,
        amount: dec(amount),
        paidAmount: dec(paid),
        remainingAmount: dec(Math.max(0, amount - paid)),
        status,
        overdueDays:
          status === 'OVERDUE'
            ? Math.round(
                (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${dueDate}T00:00:00Z`)) /
                  86_400_000,
              )
            : 0,
        paidAt: row.paidAt ? row.paidAt.toISOString() : null,
      };
    });
  const paidPoisha = schedule.reduce((acc, r) => acc + poishaOf(r.paidAmount), 0);
  const financedPoisha = poishaOf(plan.financedAmount);
  const overdue = schedule.filter((r) => r.status === 'OVERDUE');
  const next = schedule.find((r) => poishaOf(r.remainingAmount) > 0);
  return {
    id: plan.id,
    branchId: plan.branchId,
    saleId: plan.saleId,
    customerId: plan.customerId,
    status: plan.status,
    totalAmount: dec(poishaOf(plan.totalAmount)),
    downPaymentAmount: dec(poishaOf(plan.downPaymentAmount)),
    financedAmount: dec(financedPoisha),
    months: plan.months,
    monthlyAmount: dec(poishaOf(plan.monthlyAmount)),
    startDate:
      plan.startDate instanceof Date
        ? plan.startDate.toISOString().slice(0, 10)
        : String(plan.startDate),
    note: plan.note,
    paidAmount: dec(paidPoisha),
    remainingAmount: dec(Math.max(0, financedPoisha - paidPoisha)),
    overdueAmount: dec(overdue.reduce((acc, r) => acc + poishaOf(r.remainingAmount), 0)),
    overdueCount: overdue.length,
    nextDueDate: next?.dueDate ?? null,
    nextDueAmount: next?.remainingAmount ?? null,
    createdAt: plan.createdAt.toISOString(),
    completedAt: plan.completedAt ? plan.completedAt.toISOString() : null,
    cancelledAt: plan.cancelledAt ? plan.cancelledAt.toISOString() : null,
    sale: plan.sale
      ? {
          id: plan.sale.id,
          invoiceNo: plan.sale.invoiceNo,
          totalAmount: dec(poishaOf(plan.sale.totalAmount)),
          paidAmount: dec(poishaOf(plan.sale.paidAmount)),
          dueAmount: dec(poishaOf(plan.sale.dueAmount)),
          soldAt: plan.sale.soldAt.toISOString(),
        }
      : null,
    customer: plan.customer
      ? { id: plan.customer.id, name: plan.customer.name, phone: plan.customer.phone }
      : null,
    branch: plan.branch
      ? { id: plan.branch.id, name: plan.branch.name, code: plan.branch.code }
      : null,
    schedule,
  };
}

const PLAN_INCLUDE = {
  schedule: { orderBy: { sequence: 'asc' as const } },
  sale: {
    select: {
      id: true,
      invoiceNo: true,
      totalAmount: true,
      paidAmount: true,
      dueAmount: true,
      soldAt: true,
    },
  },
  customer: { select: { id: true, name: true, phone: true } },
  branch: { select: { id: true, name: true, code: true } },
};

@Injectable()
export class InstallmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccess: BranchAccessService,
    private readonly notifications: NotificationService,
  ) {}

  private tenant(user: AuthenticatedUser) {
    return this.prisma.tenant(user.tenantId);
  }

  /** Sales that can go on kisti: customer sale, due > 0, no active plan. */
  async eligibleSales(user: AuthenticatedUser, query: EligibleSalesQueryDto) {
    const allowed = await this.branchAccess.allowedBranchIds(user);
    const search = query.search?.trim();
    const db = this.tenant(user);
    const sales = await db.sale.findMany({
      where: {
        deletedAt: null,
        customerId: { not: null },
        status: { in: ['COMPLETED', 'PARTIALLY_RETURNED'] },
        dueAmount: { gt: 0 },
        ...(allowed !== null ? { branchId: { in: allowed } } : {}),
        installmentPlans: { none: { status: 'ACTIVE' } },
        ...(search
          ? {
              OR: [
                { invoiceNo: { contains: search, mode: 'insensitive' as const } },
                { customer: { name: { contains: search, mode: 'insensitive' as const } } },
                { customer: { phone: { contains: search } } },
              ],
            }
          : {}),
      },
      include: {
        customer: { select: { id: true, name: true, phone: true } },
        branch: { select: { id: true, name: true, code: true } },
      },
      orderBy: { soldAt: 'desc' },
      take: 50,
    });
    return {
      items: sales.map((s) => ({
        id: s.id,
        invoiceNo: s.invoiceNo,
        branchId: s.branchId,
        branchName: s.branch.name,
        customerId: s.customerId,
        customerName: s.customer?.name ?? null,
        customerPhone: s.customer?.phone ?? null,
        totalAmount: dec(poishaOf(s.totalAmount)),
        paidAmount: dec(poishaOf(s.paidAmount)),
        dueAmount: dec(poishaOf(s.dueAmount)),
        soldAt: s.soldAt.toISOString(),
        soldDate: dhakaDateString(s.soldAt),
      })),
    };
  }

  async list(user: AuthenticatedUser, query: ListInstallmentsQueryDto) {
    const allowed = await this.branchAccess.allowedBranchIds(user);
    if (query.branchId) await this.branchAccess.assertBranchAccess(user, query.branchId);
    const search = query.search?.trim();
    const db = this.tenant(user);
    const plans = await db.installmentPlan.findMany({
      where: {
        ...(query.status && query.status !== 'OVERDUE' ? { status: query.status } : {}),
        ...(query.status === 'OVERDUE' ? { status: 'ACTIVE' as const } : {}),
        ...(query.branchId
          ? { branchId: query.branchId }
          : allowed !== null
            ? { branchId: { in: allowed } }
            : {}),
        ...(search
          ? {
              OR: [
                { sale: { invoiceNo: { contains: search, mode: 'insensitive' as const } } },
                { customer: { name: { contains: search, mode: 'insensitive' as const } } },
                { customer: { phone: { contains: search } } },
              ],
            }
          : {}),
      },
      include: PLAN_INCLUDE,
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    const today = dhakaToday();
    const serialized = plans.map((p) => serializePlan(p, today));
    const filtered =
      query.status === 'OVERDUE' ? serialized.filter((p) => p.overdueCount > 0) : serialized;
    // Overdue first (most overdue taka first), then next due date, then newest.
    filtered.sort((a, b) => {
      const overdueDiff = poishaOf(b.overdueAmount) - poishaOf(a.overdueAmount);
      if (overdueDiff !== 0) return overdueDiff;
      const aNext = a.nextDueDate ?? '9999-12-31';
      const bNext = b.nextDueDate ?? '9999-12-31';
      if (aNext !== bNext) return aNext < bNext ? -1 : 1;
      return b.createdAt.localeCompare(a.createdAt);
    });
    const active = serialized.filter((p) => p.status === 'ACTIVE');
    const summary = {
      activePlans: active.length,
      overduePlans: active.filter((p) => p.overdueCount > 0).length,
      overdueAmount: dec(active.reduce((acc, p) => acc + poishaOf(p.overdueAmount), 0)),
      outstandingAmount: dec(active.reduce((acc, p) => acc + poishaOf(p.remainingAmount), 0)),
    };
    const start = (query.page - 1) * query.pageSize;
    return {
      items: filtered.slice(start, start + query.pageSize),
      total: filtered.length,
      page: query.page,
      pageSize: query.pageSize,
      summary,
    };
  }

  async get(user: AuthenticatedUser, id: string) {
    const plan = await this.tenant(user).installmentPlan.findFirst({
      where: { id },
      include: PLAN_INCLUDE,
    });
    if (!plan) throw new NotFoundException('Installment plan not found');
    await this.branchAccess.assertBranchAccess(user, plan.branchId);
    return serializePlan(plan, dhakaToday());
  }

  async create(user: AuthenticatedUser, dto: CreateInstallmentPlanDto) {
    assertValidDhakaDate(dto.startDate, 'startDate');
    const planId = await this.prisma.db.$transaction(async (tx) => {
      const saleRows = await tx.$queryRaw<
        {
          id: string;
          branchId: string;
          customerId: string | null;
          invoiceNo: string;
          status: string;
          totalAmount: string;
          paidAmount: string;
          dueAmount: string;
        }[]
      >`
        SELECT "id", "branchId", "customerId", "invoiceNo", "status",
               "totalAmount"::text AS "totalAmount", "paidAmount"::text AS "paidAmount",
               "dueAmount"::text AS "dueAmount"
        FROM "Sale"
        WHERE "id" = ${dto.saleId} AND "tenantId" = ${user.tenantId} AND "deletedAt" IS NULL
        FOR UPDATE`;
      const sale = saleRows[0];
      if (!sale) throw new NotFoundException('Sale not found');
      await this.branchAccess.assertBranchAccess(user, sale.branchId);
      if (!sale.customerId) {
        throw new UnprocessableEntityException('Installment plan needs a customer sale');
      }
      if (!['COMPLETED', 'PARTIALLY_RETURNED'].includes(sale.status)) {
        throw new UnprocessableEntityException(`Sale is ${sale.status}; cannot start kisti`);
      }
      const financed = poishaOf(sale.dueAmount);
      if (financed <= 0) {
        throw new UnprocessableEntityException('Sale has no outstanding due');
      }
      const existing = await tx.installmentPlan.findFirst({
        where: { tenantId: user.tenantId, saleId: sale.id, status: 'ACTIVE' },
        select: { id: true },
      });
      if (existing) {
        throw new ConflictException('This sale already has an active installment plan');
      }
      let rows;
      try {
        rows = buildInstallmentSchedule({
          financedPoisha: financed,
          months: dto.months,
          startDate: dto.startDate,
        });
      } catch (e) {
        throw new UnprocessableEntityException((e as Error).message);
      }
      const plan = await tx.installmentPlan.create({
        data: {
          tenantId: user.tenantId,
          branchId: sale.branchId,
          saleId: sale.id,
          customerId: sale.customerId,
          totalAmount: dec(poishaOf(sale.totalAmount)),
          downPaymentAmount: dec(poishaOf(sale.paidAmount)),
          financedAmount: dec(financed),
          months: dto.months,
          monthlyAmount: dec(rows[0]!.amountPoisha),
          startDate: dhakaDateOnly(dto.startDate),
          note: dto.note?.trim() || null,
          createdByMembershipId: user.membershipId,
          schedule: {
            create: rows.map((r) => ({
              tenantId: user.tenantId,
              sequence: r.sequence,
              dueDate: dhakaDateOnly(r.dueDate),
              amount: dec(r.amountPoisha),
            })),
          },
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'installment.plan.create',
          entityType: 'InstallmentPlan',
          entityId: plan.id,
          metadata: {
            saleId: sale.id,
            invoiceNo: sale.invoiceNo,
            customerId: sale.customerId,
            financedAmount: dec(financed),
            downPaymentAmount: dec(poishaOf(sale.paidAmount)),
            months: dto.months,
            startDate: dto.startDate,
          },
        },
      });
      return plan.id;
    });
    return this.get(user, planId);
  }

  async pay(user: AuthenticatedUser, id: string, dto: PayInstallmentDto) {
    const method = dto.method ?? 'CASH';
    if (method === 'CREDIT') {
      throw new BadRequestException('Installment payment method cannot be CREDIT');
    }
    assertMethodBankAccount(method, dto.bankAccountId);
    const amount = poishaOf(dto.amount);
    if (amount <= 0) throw new BadRequestException('Amount must be positive');

    const result = await this.prisma.db.$transaction(async (tx) => {
      const planRows = await tx.$queryRaw<
        { id: string; branchId: string; saleId: string; customerId: string; status: string }[]
      >`
        SELECT "id", "branchId", "saleId", "customerId", "status" FROM "InstallmentPlan"
        WHERE "id" = ${id} AND "tenantId" = ${user.tenantId}
        FOR UPDATE`;
      const plan = planRows[0];
      if (!plan) throw new NotFoundException('Installment plan not found');
      await this.branchAccess.assertBranchAccess(user, plan.branchId);
      if (plan.status !== 'ACTIVE') {
        throw new UnprocessableEntityException(`Plan is ${plan.status}; payment not accepted`);
      }
      const customerRows = await tx.$queryRaw<
        { currentBalance: string; name: string; loyaltyPoints: string }[]
      >`
        SELECT "currentBalance"::text AS "currentBalance", "name",
               "loyaltyPoints"::text AS "loyaltyPoints"
        FROM "Customer"
        WHERE "id" = ${plan.customerId} AND "tenantId" = ${user.tenantId} AND "deletedAt" IS NULL
        FOR UPDATE`;
      const customer = customerRows[0];
      if (!customer) throw new NotFoundException('Customer not found');
      const saleRows = await tx.$queryRaw<
        {
          invoiceNo: string;
          status: string;
          totalAmount: string;
          paidAmount: string;
          dueAmount: string;
          returnedAmount: string;
          loyaltyPointsEarned: string;
          loyaltyPointsPotential: string | null;
        }[]
      >`
        SELECT "invoiceNo", "status", "totalAmount"::text AS "totalAmount",
               "paidAmount"::text AS "paidAmount", "dueAmount"::text AS "dueAmount",
               "returnedAmount"::text AS "returnedAmount",
               "loyaltyPointsEarned"::text AS "loyaltyPointsEarned",
               "loyaltyPointsPotential"::text AS "loyaltyPointsPotential"
        FROM "Sale"
        WHERE "id" = ${plan.saleId} AND "tenantId" = ${user.tenantId} AND "deletedAt" IS NULL
        FOR UPDATE`;
      const sale = saleRows[0];
      if (!sale) throw new NotFoundException('Sale not found');
      if (!['COMPLETED', 'PARTIALLY_RETURNED'].includes(sale.status)) {
        throw new UnprocessableEntityException(`Sale is ${sale.status}; payment not accepted`);
      }

      const schedule = await tx.installmentSchedule.findMany({
        where: { tenantId: user.tenantId, planId: plan.id },
        orderBy: { sequence: 'asc' },
      });
      const scheduleRemaining = schedule.reduce(
        (acc, r) => acc + Math.max(0, poishaOf(r.amount) - poishaOf(r.paidAmount)),
        0,
      );
      if (amount > scheduleRemaining) {
        throw new UnprocessableEntityException(
          `Payment ${dec(amount)} exceeds remaining installments ${dec(scheduleRemaining)}`,
        );
      }
      const saleDue = poishaOf(sale.dueAmount);
      if (amount > saleDue) {
        throw new UnprocessableEntityException(
          `Payment ${dec(amount)} exceeds sale due ${dec(saleDue)} (due may have been collected or returned outside the plan)`,
        );
      }
      const balance = poishaOf(customer.currentBalance);
      if (amount > balance) {
        throw new UnprocessableEntityException(
          `Payment ${dec(amount)} exceeds customer balance ${dec(balance)}`,
        );
      }

      if (dto.bankAccountId) {
        await applyBankDelta(tx, user.tenantId, dto.bankAccountId, amount);
      }
      // The one and only money row for this kisti payment.
      const payment = await tx.payment.create({
        data: {
          tenantId: user.tenantId,
          direction: 'IN',
          method,
          amount: dec(amount),
          saleId: plan.saleId,
          customerId: plan.customerId,
          bankAccountId: dto.bankAccountId ?? null,
          createdByMembershipId: user.membershipId,
          reference: dto.reference?.trim() || null,
          note: `Installment (kisti) payment for ${sale.invoiceNo}`,
        },
      });

      // Schedule allocation, oldest first.
      let left = amount;
      const allocations: { sequence: number; amount: string }[] = [];
      for (const row of schedule) {
        if (left <= 0) break;
        const rowRemaining = poishaOf(row.amount) - poishaOf(row.paidAmount);
        if (rowRemaining <= 0) continue;
        const applied = Math.min(left, rowRemaining);
        const paidAfter = poishaOf(row.paidAmount) + applied;
        const fullyPaid = paidAfter >= poishaOf(row.amount);
        await tx.installmentSchedule.update({
          where: { id: row.id },
          data: {
            paidAmount: dec(paidAfter),
            status: fullyPaid ? 'PAID' : 'PARTIAL',
            ...(fullyPaid ? { paidAt: new Date() } : {}),
          },
        });
        allocations.push({ sequence: row.sequence, amount: dec(applied) });
        left -= applied;
      }

      // Targeted due collection on the plan's sale (same semantics as
      // CustomersService.collectDue, incl. retroactive loyalty).
      const paidAfterSale = poishaOf(sale.paidAmount) + amount;
      const dueAfterSale = saleDue - amount;
      const totalPoisha = poishaOf(sale.totalAmount);
      const alreadyAwarded = Number(sale.loyaltyPointsEarned ?? 0);
      let potential =
        sale.loyaltyPointsPotential == null ? null : Number(sale.loyaltyPointsPotential);
      if (
        potential == null &&
        alreadyAwarded > 0 &&
        poishaOf(sale.paidAmount) > 0 &&
        totalPoisha > 0
      ) {
        potential = roundPoints((alreadyAwarded * totalPoisha) / poishaOf(sale.paidAmount));
      }
      let award = 0;
      if (potential != null && potential > 0 && totalPoisha > 0) {
        const earnablePaid = Math.min(
          paidAfterSale,
          Math.max(0, totalPoisha - poishaOf(sale.returnedAmount)),
        );
        const target = roundPoints((potential * earnablePaid) / totalPoisha);
        award = Math.max(0, roundPoints(target - alreadyAwarded));
      }
      await tx.sale.update({
        where: { id: plan.saleId },
        data: {
          paidAmount: dec(paidAfterSale),
          dueAmount: dec(dueAfterSale),
          paymentStatus: dueAfterSale === 0 ? 'PAID' : 'PARTIALLY_PAID',
          ...(award > 0
            ? {
                loyaltyPointsEarned: roundPoints(alreadyAwarded + award),
                loyaltyEarnPaidBasisPoisha: paidAfterSale,
                ...(sale.loyaltyPointsPotential == null && potential != null
                  ? { loyaltyPointsPotential: potential }
                  : {}),
              }
            : {}),
        },
      });
      await tx.invoice.updateMany({
        where: { saleId: plan.saleId, tenantId: user.tenantId },
        data: {
          paidAmount: dec(paidAfterSale),
          dueAmount: dec(dueAfterSale),
          status: dueAfterSale === 0 ? 'PAID' : 'ISSUED',
        },
      });
      await tx.customer.update({
        where: { id: plan.customerId },
        data: {
          currentBalance: dec(balance - amount),
          ...(award > 0
            ? { loyaltyPoints: roundPoints(Number(customer.loyaltyPoints) + award) }
            : {}),
        },
      });

      const completed = amount >= scheduleRemaining;
      if (completed) {
        await tx.installmentPlan.update({
          where: { id: plan.id },
          data: { status: 'COMPLETED', completedAt: new Date() },
        });
      }
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'installment.payment',
          entityType: 'InstallmentPlan',
          entityId: plan.id,
          metadata: {
            amount: dec(amount),
            method,
            paymentId: payment.id,
            saleId: plan.saleId,
            invoiceNo: sale.invoiceNo,
            allocations,
            loyaltyPointsAwarded: award,
            completed,
          },
        },
      });
      return {
        paymentId: payment.id,
        customerName: customer.name,
        invoiceNo: sale.invoiceNo,
        allocations,
        loyaltyPointsAwarded: award,
        completed,
      };
    });

    await this.notifications.notifyRolesSafe(user.tenantId, ['OWNER', 'ADMIN', 'MANAGER'], {
      type: 'PAYMENT_RECEIVED',
      severity: 'INFO',
      title: `Kisti received: Tk ${dec(amount)} from ${result.customerName}`,
      body: `Installment payment of Tk ${dec(amount)} via ${method} for ${result.invoiceNo}.`,
      entityType: 'InstallmentPlan',
      entityId: id,
      dedupeKey: `installment-payment:${result.paymentId}`,
      metadata: { amount: dec(amount), method, paymentId: result.paymentId },
    });
    const plan = await this.get(user, id);
    return {
      plan,
      paymentId: result.paymentId,
      allocations: result.allocations,
      loyaltyPointsAwarded: result.loyaltyPointsAwarded,
    };
  }

  async cancel(user: AuthenticatedUser, id: string) {
    const plan = await this.tenant(user).installmentPlan.findFirst({
      where: { id },
      select: { id: true, branchId: true, status: true, saleId: true },
    });
    if (!plan) throw new NotFoundException('Installment plan not found');
    await this.branchAccess.assertBranchAccess(user, plan.branchId);
    if (plan.status !== 'ACTIVE') {
      throw new UnprocessableEntityException(`Plan is ${plan.status}; cannot cancel`);
    }
    await this.tenant(user).installmentPlan.updateMany({
      where: { id },
      data: { status: 'CANCELLED', cancelledAt: new Date() },
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'installment.plan.cancel',
      entityType: 'InstallmentPlan',
      entityId: id,
      metadata: { saleId: plan.saleId },
    });
    return this.get(user, id);
  }
}
