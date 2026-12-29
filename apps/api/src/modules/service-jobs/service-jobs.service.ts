import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { createNotification } from '@shopmaster/db';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { bdt, dec, poishaOf } from '../../common/money';
import { PrismaService } from '../prisma/prisma.service';
import type {
  CreateServiceJobDto,
  ListServiceJobsQueryDto,
  ServiceJobPaymentDto,
  ServiceJobStatusInput,
  UpdateServiceJobDto,
  UpdateServiceJobStatusDto,
} from './service-jobs.dto';

const INCLUDE = {
  branch: { select: { id: true, name: true, code: true, address: true, phone: true } },
  customer: { select: { id: true, name: true, phone: true } },
  technician: { select: { id: true, name: true, phone: true, designation: true } },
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

/** Allowed lifecycle moves; DELIVERED/CANCELLED are terminal. */
export const SERVICE_JOB_TRANSITIONS: Record<ServiceJobStatusInput, ServiceJobStatusInput[]> = {
  RECEIVED: ['DIAGNOSING', 'REPAIRING', 'READY', 'CANCELLED'],
  DIAGNOSING: ['RECEIVED', 'REPAIRING', 'READY', 'CANCELLED'],
  REPAIRING: ['DIAGNOSING', 'READY', 'CANCELLED'],
  READY: ['REPAIRING', 'DELIVERED', 'CANCELLED'],
  DELIVERED: [],
  CANCELLED: [],
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function serializeServiceJob(j: any) {
  if (!j) return j;
  const estimated = poishaOf(j.estimatedCost);
  const final = j.finalCost == null ? null : poishaOf(j.finalCost);
  const parts = poishaOf(j.partsCost);
  const paid = poishaOf(j.paidAmount);
  const bill = final ?? estimated;
  return {
    ...j,
    estimatedCost: dec(estimated),
    finalCost: final == null ? null : dec(final),
    partsCost: dec(parts),
    paidAmount: dec(paid),
    /** Bill used for balance: final cost once set, else the estimate. */
    billAmount: dec(bill),
    /** Positive = customer still owes; negative = refund due to customer. */
    balanceDue: dec(bill - paid),
    profit: final == null ? null : dec(final - parts),
    isOverdue:
      Boolean(j.promisedAt) &&
      new Date(j.promisedAt).getTime() < Date.now() &&
      !['DELIVERED', 'CANCELLED'].includes(j.status),
    payments: Array.isArray(j.payments)
      ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
        j.payments.map((p: any) => ({ ...p, amount: dec(poishaOf(p.amount)) }))
      : j.payments,
  };
}

/**
 * Repair / service job cards. Advance and delivery money are Payment
 * rows (serviceJobId, IN; cancel refund OUT) — cash lands in day-closing
 * otherCashIn and bkash/nagad in mobile totals, while dashboard sale
 * "collected" stays sale/baki-only (payments carry no sale/customer link).
 */
@Injectable()
export class ServiceJobsService {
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

  private async validateRefs(
    user: AuthenticatedUser,
    input: { branchId?: string; customerId?: string; technicianId?: string },
  ) {
    const db = this.tenant(user);
    if (input.branchId) {
      await this.branchAccess.assertBranchAccess(user, input.branchId);
      const branch = await db.branch.findFirst({
        where: { id: input.branchId, deletedAt: null, isActive: true },
        select: { id: true },
      });
      if (!branch) throw new NotFoundException('Branch not found');
    }
    let customer: { id: string; name: string; phone: string | null } | null = null;
    if (input.customerId) {
      customer = await db.customer.findFirst({
        where: { id: input.customerId, deletedAt: null },
        select: { id: true, name: true, phone: true },
      });
      if (!customer) throw new NotFoundException('Customer not found');
    }
    if (input.technicianId) {
      const tech = await db.employee.findFirst({
        where: { id: input.technicianId, deletedAt: null, isActive: true },
        select: { id: true },
      });
      if (!tech) throw new NotFoundException('Technician (employee) not found');
    }
    return { customer };
  }

  async create(user: AuthenticatedUser, dto: CreateServiceJobDto) {
    const { customer } = await this.validateRefs(user, dto);
    const customerName = dto.customerName?.trim() || customer?.name;
    if (!customerName) {
      throw new BadRequestException('customerName is required (or link a customer)');
    }
    const advancePoisha = poishaOf(dto.advanceAmount ?? 0);
    const id = await this.prisma.db.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO "TenantCounter" ("id","tenantId","key","value","createdAt","updatedAt")
        VALUES (gen_random_uuid()::text, ${user.tenantId}, 'SERVICE_JOB', 0, now(), now())
        ON CONFLICT ("tenantId","key") DO NOTHING`;
      const rows = await tx.$queryRaw<{ id: string; value: number }[]>`
        SELECT "id","value" FROM "TenantCounter"
        WHERE "tenantId" = ${user.tenantId} AND "key" = 'SERVICE_JOB' FOR UPDATE`;
      const counter = rows[0]!;
      let next = counter.value;
      let number = '';
      for (;;) {
        next += 1;
        number = `JC-${String(next).padStart(6, '0')}`;
        const clash = await tx.serviceJob.findFirst({
          where: { tenantId: user.tenantId, number },
          select: { id: true },
        });
        if (!clash) break;
      }
      await tx.tenantCounter.update({ where: { id: counter.id }, data: { value: next } });
      const job = await tx.serviceJob.create({
        data: {
          tenantId: user.tenantId,
          branchId: dto.branchId,
          customerId: customer?.id ?? null,
          technicianId: dto.technicianId ?? null,
          number,
          customerName,
          customerPhone: dto.customerPhone?.trim() || customer?.phone || null,
          device: dto.device.trim(),
          brand: dto.brand?.trim() || null,
          model: dto.model?.trim() || null,
          imeiSerial: dto.imeiSerial?.trim() || null,
          problem: dto.problem.trim(),
          accessories: dto.accessories?.trim() || null,
          estimatedCost: dec(poishaOf(dto.estimatedCost ?? 0)),
          paidAmount: dec(advancePoisha),
          promisedAt: dto.promisedAt ? new Date(dto.promisedAt) : null,
          note: dto.note?.trim() || null,
          createdByMembershipId: user.membershipId,
        },
        select: { id: true, number: true },
      });
      if (advancePoisha > 0) {
        await tx.payment.create({
          data: {
            tenantId: user.tenantId,
            direction: 'IN',
            method: dto.advanceMethod ?? 'CASH',
            amount: dec(advancePoisha),
            serviceJobId: job.id,
            createdByMembershipId: user.membershipId,
            reference: job.number,
            note: `Service advance ${job.number}`,
          },
        });
      }
      return job.id;
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'service_job.created',
      entityType: 'ServiceJob',
      entityId: id,
      metadata: { branchId: dto.branchId, advance: dec(advancePoisha) },
    });
    return this.get(user, id);
  }

  async list(user: AuthenticatedUser, query: ListServiceJobsQueryDto) {
    const db = this.tenant(user);
    if (query.branchId) await this.branchAccess.assertBranchAccess(user, query.branchId);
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
              { imeiSerial: { contains: search, mode: 'insensitive' as const } },
              { device: { contains: search, mode: 'insensitive' as const } },
              { brand: { contains: search, mode: 'insensitive' as const } },
              { model: { contains: search, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      db.serviceJob.findMany({
        where,
        include: INCLUDE,
        orderBy: { receivedAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      db.serviceJob.count({ where }),
    ]);
    return {
      items: rows.map(serializeServiceJob),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  /** Dashboard widget: ready to collect, overdue promises, open jobs, due. */
  async summary(user: AuthenticatedUser, branchId?: string) {
    const db = this.tenant(user);
    if (branchId) await this.branchAccess.assertBranchAccess(user, branchId);
    const base = { deletedAt: null, ...(branchId ? { branchId } : {}) };
    const now = new Date();
    const [ready, overdue, open, dueRows] = await Promise.all([
      db.serviceJob.count({ where: { ...base, status: 'READY' } }),
      db.serviceJob.count({
        where: {
          ...base,
          status: { in: ['RECEIVED', 'DIAGNOSING', 'REPAIRING', 'READY'] },
          promisedAt: { lt: now },
        },
      }),
      db.serviceJob.count({
        where: { ...base, status: { in: ['RECEIVED', 'DIAGNOSING', 'REPAIRING'] } },
      }),
      db.serviceJob.findMany({
        where: { ...base, status: { in: ['READY', 'DELIVERED'] } },
        select: { finalCost: true, estimatedCost: true, paidAmount: true },
      }),
    ]);
    const duePoisha = dueRows.reduce((sum, j) => {
      const bill = poishaOf(j.finalCost ?? j.estimatedCost);
      return sum + Math.max(0, bill - poishaOf(j.paidAmount));
    }, 0);
    return { ready, overdue, inProgress: open, balanceDue: dec(duePoisha) };
  }

  private async find(user: AuthenticatedUser, id: string) {
    const job = await this.tenant(user).serviceJob.findFirst({
      where: { id, deletedAt: null },
      include: INCLUDE,
    });
    if (!job) throw new NotFoundException('Service job not found');
    await this.branchAccess.assertBranchAccess(user, job.branchId);
    return job;
  }

  async get(user: AuthenticatedUser, id: string) {
    const job = await this.find(user, id);
    const business = await this.business(user);
    return { ...serializeServiceJob(job), business };
  }

  async update(user: AuthenticatedUser, id: string, dto: UpdateServiceJobDto) {
    const existing = await this.find(user, id);
    if (existing.status === 'DELIVERED' || existing.status === 'CANCELLED') {
      throw new ConflictException('A delivered/cancelled job card cannot be edited');
    }
    await this.validateRefs(user, {
      technicianId: dto.technicianId ? dto.technicianId : undefined,
    });
    const data: Record<string, unknown> = {};
    const text = (key: string, value?: string) => {
      if (value !== undefined) data[key] = value.trim() || null;
    };
    if (dto.customerName !== undefined) {
      if (!dto.customerName.trim()) throw new BadRequestException('customerName cannot be empty');
      data.customerName = dto.customerName.trim();
    }
    text('customerPhone', dto.customerPhone);
    if (dto.device !== undefined) {
      if (!dto.device.trim()) throw new BadRequestException('device cannot be empty');
      data.device = dto.device.trim();
    }
    text('brand', dto.brand);
    text('model', dto.model);
    text('imeiSerial', dto.imeiSerial);
    if (dto.problem !== undefined) {
      if (!dto.problem.trim()) throw new BadRequestException('problem cannot be empty');
      data.problem = dto.problem.trim();
    }
    text('accessories', dto.accessories);
    text('diagnosis', dto.diagnosis);
    text('note', dto.note);
    if (dto.technicianId !== undefined) data.technicianId = dto.technicianId || null;
    if (dto.estimatedCost !== undefined) data.estimatedCost = dec(poishaOf(dto.estimatedCost));
    if (dto.finalCost !== undefined) data.finalCost = dec(poishaOf(dto.finalCost));
    if (dto.partsCost !== undefined) data.partsCost = dec(poishaOf(dto.partsCost));
    if (dto.promisedAt !== undefined) data.promisedAt = new Date(dto.promisedAt);
    await this.tenant(user).serviceJob.updateMany({ where: { id, deletedAt: null }, data });
    return this.get(user, id);
  }

  /**
   * Record a collection (advance top-up / delivery balance / due after
   * delivery). Capped at the final bill once finalCost is set; before
   * that the shop may collect above the estimate (final may grow).
   */
  async collectPayment(user: AuthenticatedUser, id: string, dto: ServiceJobPaymentDto) {
    const amountPoisha = poishaOf(dto.amount);
    if (amountPoisha <= 0) throw new BadRequestException('amount must be positive');
    await this.prisma.db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        {
          id: string;
          status: string;
          finalCost: string | null;
          paidAmount: string;
          number: string;
        }[]
      >`SELECT "id","status","finalCost","paidAmount","number" FROM "ServiceJob"
        WHERE "id" = ${id} AND "tenantId" = ${user.tenantId} AND "deletedAt" IS NULL FOR UPDATE`;
      const job = rows[0];
      if (!job) throw new NotFoundException('Service job not found');
      if (job.status === 'CANCELLED') {
        throw new ConflictException('A cancelled job card cannot take payment');
      }
      const paid = poishaOf(job.paidAmount);
      if (job.finalCost != null && paid + amountPoisha > poishaOf(job.finalCost)) {
        throw new UnprocessableEntityException(
          `Payment exceeds balance due ${bdt(poishaOf(job.finalCost) - paid)}`,
        );
      }
      await tx.payment.create({
        data: {
          tenantId: user.tenantId,
          direction: 'IN',
          method: dto.method ?? 'CASH',
          amount: dec(amountPoisha),
          serviceJobId: id,
          createdByMembershipId: user.membershipId,
          reference: dto.reference?.trim() || job.number,
          note: dto.note?.trim() || `Service payment ${job.number}`,
        },
      });
      await tx.serviceJob.update({
        where: { id },
        data: { paidAmount: dec(paid + amountPoisha) },
      });
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'service_job.payment',
      entityType: 'ServiceJob',
      entityId: id,
      metadata: { amount: dec(amountPoisha), method: dto.method ?? 'CASH' },
    });
    return this.get(user, id);
  }

  async setStatus(user: AuthenticatedUser, id: string, dto: UpdateServiceJobStatusDto) {
    const existing = await this.find(user, id);
    const from = existing.status as ServiceJobStatusInput;
    if (from !== dto.status && !SERVICE_JOB_TRANSITIONS[from].includes(dto.status)) {
      throw new UnprocessableEntityException(
        `Service job cannot move from ${from} to ${dto.status}`,
      );
    }
    // Optional same-step collection (e.g. balance on delivery) first, so
    // an overpayment rejection leaves the status untouched. Apply the
    // final cost before collecting so the cap uses the new bill.
    if (dto.finalCost !== undefined || dto.partsCost !== undefined || dto.diagnosis !== undefined) {
      await this.update(user, id, {
        finalCost: dto.finalCost,
        partsCost: dto.partsCost,
        diagnosis: dto.diagnosis,
      });
    }
    if (dto.paymentAmount && dto.paymentAmount > 0) {
      if (dto.status === 'CANCELLED') {
        throw new BadRequestException('Cannot collect payment while cancelling');
      }
      await this.collectPayment(user, id, {
        amount: dto.paymentAmount,
        method: dto.paymentMethod,
      });
    }

    const now = new Date();
    if (dto.status === 'CANCELLED' && from !== 'CANCELLED') {
      // Refund everything collected, back through the original methods.
      await this.prisma.db.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<{ paidAmount: string; number: string }[]>`
          SELECT "paidAmount","number" FROM "ServiceJob"
          WHERE "id" = ${id} AND "tenantId" = ${user.tenantId} AND "deletedAt" IS NULL FOR UPDATE`;
        const job = rows[0];
        if (!job) throw new NotFoundException('Service job not found');
        const ins = await tx.payment.groupBy({
          by: ['method'],
          where: { tenantId: user.tenantId, serviceJobId: id, direction: 'IN' },
          _sum: { amount: true },
        });
        const outs = await tx.payment.groupBy({
          by: ['method'],
          where: { tenantId: user.tenantId, serviceJobId: id, direction: 'OUT' },
          _sum: { amount: true },
        });
        const outByMethod = new Map(outs.map((o) => [o.method, poishaOf(o._sum.amount)]));
        for (const row of ins) {
          const refund = poishaOf(row._sum.amount) - (outByMethod.get(row.method) ?? 0);
          if (refund > 0) {
            await tx.payment.create({
              data: {
                tenantId: user.tenantId,
                direction: 'OUT',
                method: row.method,
                amount: dec(refund),
                serviceJobId: id,
                createdByMembershipId: user.membershipId,
                reference: job.number,
                note: `Service advance refund ${job.number} (cancelled)`,
              },
            });
          }
        }
        await tx.serviceJob.update({
          where: { id },
          data: { status: 'CANCELLED', cancelledAt: now, paidAmount: '0.00' },
        });
      });
    } else {
      await this.tenant(user).serviceJob.updateMany({
        where: { id, deletedAt: null },
        data: {
          status: dto.status,
          ...(dto.status === 'READY' && !existing.readyAt ? { readyAt: now } : {}),
          ...(dto.status === 'DELIVERED'
            ? {
                deliveredAt: now,
                ...(dto.deliveredTo?.trim() ? { deliveredTo: dto.deliveredTo.trim() } : {}),
              }
            : {}),
        },
      });
    }

    if (dto.status === 'READY' && from !== 'READY') {
      await createNotification(this.prisma.db, {
        tenantId: user.tenantId,
        type: 'PAYMENT_RECEIVED',
        title: `Service job ${existing.number} ready`,
        body: `${existing.device} for ${existing.customerName} is ready to collect.`,
        entityType: 'ServiceJob',
        entityId: id,
        dedupeKey: `service-ready:${id}:${existing.readyAt ? 'again' : 'first'}`,
      }).catch(() => undefined);
    }
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'service_job.status',
      entityType: 'ServiceJob',
      entityId: id,
      metadata: { number: existing.number, from, to: dto.status },
    });
    return this.get(user, id);
  }

  async remove(user: AuthenticatedUser, id: string) {
    const existing = await this.find(user, id);
    if (existing.status !== 'CANCELLED' && poishaOf(existing.paidAmount) > 0) {
      throw new ConflictException(
        'Only a cancelled job (advance refunded) or an unpaid job can be deleted',
      );
    }
    if (existing.status === 'DELIVERED') {
      throw new ConflictException(
        'A delivered job card is the service record and cannot be deleted',
      );
    }
    await this.tenant(user).serviceJob.updateMany({
      where: { id, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    return { ok: true as const };
  }
}
