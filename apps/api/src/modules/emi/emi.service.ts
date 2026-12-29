import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { applyBankDelta } from '../../common/bank';
import { serializeEmiPlan } from '../../common/emi-plan';
import { dec, poishaOf } from '../../common/money';
import { PrismaService } from '../prisma/prisma.service';
import type { EmiSettlementDto, ListEmiPlansQueryDto } from './emi.dto';

const INCLUDE = {
  branch: { select: { id: true, name: true, code: true } },
  customer: { select: { id: true, name: true, phone: true } },
  sale: {
    select: {
      id: true,
      invoiceNo: true,
      status: true,
      totalAmount: true,
      paidAmount: true,
      dueAmount: true,
      soldAt: true,
    },
  },
  payments: {
    orderBy: { paidAt: 'asc' },
    select: {
      id: true,
      direction: true,
      method: true,
      amount: true,
      reference: true,
      note: true,
      paidAt: true,
    },
  },
} as const;

/**
 * Bank/card EMI register + settlement tracking (Step 10).
 * Record-keeping only: plans are created at POS (sales.service), the
 * customer repays the BANK, and here the shop records when the bank
 * settles. Settlement money is a Payment IN (method BANK, emiPlanId
 * only — no saleId/customerId) so dashboard "collected", which counts
 * sale tenders, never double-counts the EMI portion; bank totals and
 * day-closing still see the money on the day it lands. Undoing a
 * settlement writes the mirror Payment OUT.
 */
@Injectable()
export class EmiService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccess: BranchAccessService,
  ) {}

  private tenant(user: AuthenticatedUser) {
    return this.prisma.tenant(user.tenantId);
  }

  private async branchWhere(user: AuthenticatedUser, branchId?: string) {
    if (branchId) {
      await this.branchAccess.assertBranchAccess(user, branchId);
      return { branchId };
    }
    const allowed = await this.branchAccess.allowedBranchIds(user);
    return allowed !== null ? { branchId: { in: allowed } } : {};
  }

  async list(user: AuthenticatedUser, query: ListEmiPlansQueryDto) {
    const db = this.tenant(user);
    const search = query.search?.trim();
    const where = {
      deletedAt: null,
      ...(await this.branchWhere(user, query.branchId)),
      ...(query.settlementStatus ? { settlementStatus: query.settlementStatus } : {}),
      ...(search
        ? {
            OR: [
              { number: { contains: search, mode: 'insensitive' as const } },
              { bankName: { contains: search, mode: 'insensitive' as const } },
              { customer: { name: { contains: search, mode: 'insensitive' as const } } },
              { customer: { phone: { contains: search } } },
              { sale: { invoiceNo: { contains: search, mode: 'insensitive' as const } } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      db.emiPlan.findMany({
        where,
        include: INCLUDE,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      db.emiPlan.count({ where }),
    ]);
    return {
      items: rows.map(serializeEmiPlan),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  /** Register summary cards: pending/received settlement + financed total. */
  async summary(user: AuthenticatedUser, branchId?: string) {
    const db = this.tenant(user);
    const base = { deletedAt: null, ...(await this.branchWhere(user, branchId)) };
    const [pending, received, cancelled, financed] = await Promise.all([
      db.emiPlan.aggregate({
        where: { ...base, settlementStatus: 'PENDING' },
        _count: true,
        _sum: { settlementExpectedAmount: true },
      }),
      db.emiPlan.aggregate({
        where: { ...base, settlementStatus: 'RECEIVED' },
        _count: true,
        _sum: { settlementReceivedAmount: true },
      }),
      db.emiPlan.count({ where: { ...base, settlementStatus: 'CANCELLED' } }),
      db.emiPlan.aggregate({
        where: { ...base, settlementStatus: { not: 'CANCELLED' } },
        _sum: { principalAmount: true },
      }),
    ]);
    return {
      pendingCount: pending._count,
      pendingSettlement: dec(poishaOf(pending._sum.settlementExpectedAmount ?? 0)),
      receivedCount: received._count,
      receivedSettlement: dec(poishaOf(received._sum.settlementReceivedAmount ?? 0)),
      cancelledCount: cancelled,
      financedTotal: dec(poishaOf(financed._sum.principalAmount ?? 0)),
    };
  }

  private async find(user: AuthenticatedUser, id: string) {
    const plan = await this.tenant(user).emiPlan.findFirst({
      where: { id, deletedAt: null },
      include: INCLUDE,
    });
    if (!plan) throw new NotFoundException('EMI plan not found');
    await this.branchAccess.assertBranchAccess(user, plan.branchId);
    return plan;
  }

  async get(user: AuthenticatedUser, id: string) {
    const plan = await this.find(user, id);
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
    return { ...serializeEmiPlan(plan), business: tenant };
  }

  /**
   * Record (or undo) the bank settlement. Row-locked so a double-click
   * can never record the money twice.
   */
  async settlement(user: AuthenticatedUser, id: string, dto: EmiSettlementDto) {
    await this.find(user, id); // tenant + branch gate before the tx
    await this.prisma.db.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "EmiPlan" WHERE "id" = ${id} AND "tenantId" = ${user.tenantId} FOR UPDATE`;
      if (!locked[0]) throw new NotFoundException('EMI plan not found');
      const plan = await tx.emiPlan.findFirst({
        where: { id, tenantId: user.tenantId, deletedAt: null },
        include: { payments: { where: { direction: 'IN' } } },
      });
      if (!plan) throw new NotFoundException('EMI plan not found');
      if (plan.settlementStatus === 'CANCELLED') {
        throw new ConflictException('This EMI plan is cancelled (sale voided)');
      }
      if (dto.action === 'RECEIVED') {
        if (plan.settlementStatus === 'RECEIVED') {
          throw new ConflictException('Settlement already recorded for this EMI plan');
        }
        const amountPoisha =
          dto.amount != null ? poishaOf(dto.amount) : poishaOf(plan.settlementExpectedAmount);
        if (amountPoisha <= 0) {
          throw new UnprocessableEntityException('Settlement amount must be positive');
        }
        if (dto.bankAccountId) {
          await applyBankDelta(tx, user.tenantId, dto.bankAccountId, amountPoisha);
        }
        await tx.payment.create({
          data: {
            tenantId: user.tenantId,
            direction: 'IN',
            method: 'BANK',
            amount: dec(amountPoisha),
            emiPlanId: plan.id,
            bankAccountId: dto.bankAccountId ?? null,
            createdByMembershipId: user.membershipId,
            reference: dto.reference?.trim() || null,
            note: `Bank EMI settlement ${plan.number} (${plan.bankName})`,
          },
        });
        await tx.emiPlan.update({
          where: { id: plan.id },
          data: {
            settlementStatus: 'RECEIVED',
            settlementReceivedAmount: dec(amountPoisha),
            settlementReference: dto.reference?.trim() || null,
            settlementReceivedAt: new Date(),
            settledByMembershipId: user.membershipId,
          },
        });
      } else {
        if (plan.settlementStatus !== 'RECEIVED') {
          throw new ConflictException('No received settlement to undo on this EMI plan');
        }
        // Reverse only the currently-received amount (earlier IN/OUT
        // pairs from previous undo cycles already net to zero).
        const receivedPoisha = poishaOf(plan.settlementReceivedAmount ?? 0);
        const lastIn = plan.payments[plan.payments.length - 1];
        if (receivedPoisha > 0) {
          if (lastIn?.bankAccountId) {
            await applyBankDelta(tx, user.tenantId, lastIn.bankAccountId, -receivedPoisha);
          }
          await tx.payment.create({
            data: {
              tenantId: user.tenantId,
              direction: 'OUT',
              method: 'BANK',
              amount: dec(receivedPoisha),
              emiPlanId: plan.id,
              bankAccountId: lastIn?.bankAccountId ?? null,
              createdByMembershipId: user.membershipId,
              reference: plan.settlementReference,
              note: `EMI settlement undo ${plan.number}`,
            },
          });
        }
        await tx.emiPlan.update({
          where: { id: plan.id },
          data: {
            settlementStatus: 'PENDING',
            settlementReceivedAmount: null,
            settlementReference: null,
            settlementReceivedAt: null,
            settledByMembershipId: null,
          },
        });
      }
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: dto.action === 'RECEIVED' ? 'emi.settlement.received' : 'emi.settlement.undo',
          entityType: 'EmiPlan',
          entityId: plan.id,
          metadata: { number: plan.number, bankName: plan.bankName },
        },
      });
    });
    return this.get(user, id);
  }
}
