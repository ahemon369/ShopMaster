import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { normalizeLimits } from '@shopmaster/shared';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { usageCounts } from '../../common/plan-limits';
import { invalidateTtlCache } from '../../common/ttl-cache';
import { PrismaService } from '../prisma/prisma.service';
import {
  BillingService,
  cycleDays,
  planPrice,
  refreshSubscriptionStatus,
  serializePlan,
  serializeSubscription,
} from './billing.service';

const DAY = 24 * 3600 * 1000;
const money = (n: number) => (Math.round(n * 100) / 100).toFixed(2);

/** Super Admin platform operations. Every mutating action is audit-logged
 * with the platform admin as actor. Guarded by SuperAdminGuard. */
@Injectable()
export class PlatformService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: BillingService,
  ) {}

  private async audit(
    admin: AuthenticatedUser,
    action: string,
    entityType: string,
    entityId: string,
    tenantId?: string,
    metadata?: Record<string, unknown>,
  ) {
    await this.prisma.audit({
      tenantId: tenantId ?? null,
      actorUserId: admin.userId,
      action,
      entityType,
      entityId,
      metadata,
    });
  }

  async overview() {
    const db = this.prisma.db;
    const [total, suspended, trialTenants, subs, paidAgg, trialsSoon, new30] = await Promise.all([
      db.tenant.count(),
      db.tenant.count({ where: { status: 'SUSPENDED' } }),
      db.tenant.count({ where: { status: 'TRIAL' } }),
      db.subscription.findMany({ include: { plan: true }, orderBy: { createdAt: 'desc' } }),
      db.billingPayment.aggregate({ where: { status: 'PAID' }, _sum: { amount: true } }),
      db.subscription.count({
        where: {
          status: 'TRIAL',
          trialEndsAt: { gte: new Date(), lte: new Date(Date.now() + 3 * DAY) },
        },
      }),
      db.tenant.count({ where: { createdAt: { gte: new Date(Date.now() - 30 * DAY) } } }),
    ]);
    // Latest subscription per tenant only.
    const latest = new Map<string, (typeof subs)[number]>();
    for (const s of subs) if (!latest.has(s.tenantId)) latest.set(s.tenantId, s);
    const current = [...latest.values()];
    const byStatus = (st: string) => current.filter((s) => s.status === st).length;
    const byPlanMap = new Map<string, number>();
    let mrr = 0;
    for (const s of current) {
      if (s.status === 'ACTIVE') {
        byPlanMap.set(s.plan.code, (byPlanMap.get(s.plan.code) ?? 0) + 1);
        // MRR: monthly price, or annual price normalized /12.
        mrr +=
          s.billingCycle === 'ANNUAL'
            ? Number(s.plan.priceYearly) / 12
            : Number(s.plan.priceMonthly);
      }
    }
    return {
      businesses: { total, active: total - suspended, suspended, trial: trialTenants },
      subscriptions: {
        active: byStatus('ACTIVE'),
        trial: byStatus('TRIAL'),
        pastDue: byStatus('PAST_DUE'),
        expired: byStatus('EXPIRED'),
        cancelled: byStatus('CANCELLED'),
        byPlan: [...byPlanMap].map(([planCode, count]) => ({ planCode, count })),
      },
      revenue: { totalCollected: money(Number(paidAgg._sum.amount ?? 0)), mrr: money(mrr) },
      trialsExpiringSoon: trialsSoon,
      newBusinesses30d: new30,
    };
  }

  async analytics(months = 12) {
    const db = this.prisma.db;
    const n = Math.min(24, Math.max(1, months));
    const start = new Date();
    start.setDate(1);
    start.setHours(0, 0, 0, 0);
    start.setMonth(start.getMonth() - (n - 1));
    const [payments, tenants, cancellations, subs] = await Promise.all([
      db.billingPayment.findMany({
        where: { status: 'PAID', paidAt: { gte: start } },
        select: { amount: true, paidAt: true },
      }),
      db.tenant.findMany({ where: { createdAt: { gte: start } }, select: { createdAt: true } }),
      db.subscription.findMany({
        where: { cancelledAt: { gte: start } },
        select: { cancelledAt: true },
      }),
      db.subscription.findMany({
        where: { status: 'ACTIVE' },
        include: { plan: true },
        orderBy: { createdAt: 'desc' },
      }),
    ]);
    const buckets = Array.from({ length: n }, (_, i) => {
      const d = new Date(start);
      d.setMonth(d.getMonth() + i);
      return { month: d.toISOString().slice(0, 7), revenue: 0, newBusinesses: 0, cancellations: 0 };
    });
    const idx = (d: Date) => buckets.findIndex((b) => b.month === d.toISOString().slice(0, 7));
    for (const p of payments) {
      const i = p.paidAt ? idx(p.paidAt) : -1;
      if (i >= 0) buckets[i]!.revenue += Number(p.amount);
    }
    for (const t of tenants) {
      const i = idx(t.createdAt);
      if (i >= 0) buckets[i]!.newBusinesses += 1;
    }
    for (const c of cancellations) {
      const i = c.cancelledAt ? idx(c.cancelledAt) : -1;
      if (i >= 0) buckets[i]!.cancellations += 1;
    }
    const seen = new Set<string>();
    const dist = new Map<string, number>();
    for (const s of subs) {
      if (seen.has(s.tenantId)) continue;
      seen.add(s.tenantId);
      dist.set(s.plan.code, (dist.get(s.plan.code) ?? 0) + 1);
    }
    return {
      months: buckets.map((b) => ({ ...b, revenue: money(b.revenue) })),
      planDistribution: [...dist].map(([planCode, count]) => ({ planCode, count })),
    };
  }

  async businesses(q: { search?: string; status?: string; page?: number; pageSize?: number }) {
    const page = Math.max(1, q.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, q.pageSize ?? 20));
    const where: any = {};
    if (q.status) where.status = q.status;
    if (q.search)
      where.OR = [
        { name: { contains: q.search, mode: 'insensitive' } },
        { slug: { contains: q.search, mode: 'insensitive' } },
        { email: { contains: q.search, mode: 'insensitive' } },
      ];
    const [rows, total] = await Promise.all([
      this.prisma.db.tenant.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          memberships: {
            where: { status: 'ACTIVE' },
            include: { user: true, role: true },
            take: 20,
          },
          subscriptions: {
            include: { plan: true, pendingPlan: true },
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
          businessType: { select: { code: true, name: true } },
        },
      }),
      this.prisma.db.tenant.count({ where }),
    ]);
    const items = await Promise.all(
      rows.map(async (t) => {
        const owner = t.memberships.find((m) => m.role.name === 'OWNER') ?? t.memberships[0];
        const sub = t.subscriptions[0]
          ? await refreshSubscriptionStatus(this.prisma.db, t.subscriptions[0])
          : null;
        return {
          id: t.id,
          name: t.name,
          slug: t.slug,
          status: t.status,
          createdAt: t.createdAt,
          businessType: t.businessType,
          owner: owner
            ? { id: owner.user.id, email: owner.user.email, fullName: owner.user.fullName }
            : null,
          plan: sub ? { code: sub.plan.code, name: sub.plan.name } : null,
          subscriptionStatus: sub?.status ?? null,
          subscription: serializeSubscription(sub),
          usage: await usageCounts(this.prisma, t.id),
        };
      }),
    );
    return { items, total, page, pageSize };
  }

  async businessDetail(id: string) {
    const res = await this.businesses({ page: 1, pageSize: 1 });
    void res;
    const t = await this.prisma.db.tenant.findUnique({
      where: { id },
      include: {
        businessType: { select: { code: true, name: true } },
        memberships: {
          include: { user: { select: { id: true, email: true, fullName: true } }, role: true },
        },
        subscriptions: {
          include: { plan: true, pendingPlan: true },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
        billingPayments: { orderBy: { createdAt: 'desc' }, take: 20 },
      },
    });
    if (!t) throw new NotFoundException('Business not found');
    const sub = t.subscriptions[0]
      ? await refreshSubscriptionStatus(this.prisma.db, t.subscriptions[0])
      : null;
    return {
      id: t.id,
      name: t.name,
      slug: t.slug,
      status: t.status,
      createdAt: t.createdAt,
      businessType: t.businessType,
      phone: t.phone,
      email: t.email,
      members: t.memberships.map((m) => ({
        id: m.id,
        role: m.role.name,
        status: m.status,
        user: m.user,
      })),
      subscription: serializeSubscription(sub),
      usage: await usageCounts(this.prisma, id),
      payments: t.billingPayments.map(({ rawResponse: _r, ...p }) => ({
        ...p,
        amount: Number(p.amount).toFixed(2),
      })),
    };
  }

  async suspend(admin: AuthenticatedUser, id: string) {
    const t = await this.prisma.db.tenant
      .update({ where: { id }, data: { status: 'SUSPENDED' } })
      .catch(() => null);
    if (!t) throw new NotFoundException('Business not found');
    await this.audit(admin, 'platform.business_suspended', 'Tenant', id, id);
    return { id, status: t.status };
  }
  async reactivate(admin: AuthenticatedUser, id: string) {
    const sub = await this.billing.subscriptionFor(id).catch(() => null);
    const status = sub?.status === 'TRIAL' ? 'TRIAL' : 'ACTIVE';
    const t = await this.prisma.db.tenant
      .update({ where: { id }, data: { status } })
      .catch(() => null);
    if (!t) throw new NotFoundException('Business not found');
    await this.audit(admin, 'platform.business_reactivated', 'Tenant', id, id);
    return { id, status: t.status };
  }
  async extendTrial(admin: AuthenticatedUser, id: string, days: number) {
    if (!days || days < 1 || days > 365) throw new BadRequestException('days must be 1..365');
    const sub = await this.billing.subscriptionFor(id);
    const base =
      sub.currentPeriodEnd && new Date(sub.currentPeriodEnd) > new Date()
        ? new Date(sub.currentPeriodEnd)
        : new Date();
    const end = new Date(base.getTime() + days * DAY);
    const updated = await this.prisma.db.subscription.update({
      where: { id: sub.id },
      data: {
        status: sub.status === 'ACTIVE' ? 'ACTIVE' : 'TRIAL',
        currentPeriodEnd: end,
        trialEndsAt: sub.status === 'ACTIVE' ? sub.trialEndsAt : end,
        cancelAtPeriodEnd: false,
      },
      include: { plan: true, pendingPlan: true },
    });
    await this.audit(admin, 'platform.trial_extended', 'Subscription', sub.id, id, { days });
    return serializeSubscription(updated);
  }
  /** Manual grant (comped plan) — audited, no fake payment row. */
  async grantPlan(
    admin: AuthenticatedUser,
    id: string,
    planCode: string,
    cycle: string,
    months?: number,
  ) {
    await this.billing.ensurePlans();
    const plan = await this.prisma.db.subscriptionPlan.findFirst({
      where: { code: planCode, isActive: true },
    });
    if (!plan) throw new NotFoundException(`Plan ${planCode} not found`);
    const sub = await this.billing.subscriptionFor(id);
    const now = new Date();
    // A granted year is a real 365-day year, not 12×30=360 days.
    const days = months
      ? Math.floor(months / 12) * 365 + (months % 12) * 30
      : cycleDays(cycle);
    const updated = await this.prisma.db.subscription.update({
      where: { id: sub.id },
      data: {
        planId: plan.id,
        billingCycle: cycle,
        status: 'ACTIVE',
        currentPeriodStart: now,
        currentPeriodEnd: new Date(now.getTime() + days * DAY),
        cancelAtPeriodEnd: false,
        pendingPlanId: null,
        pendingCycle: null,
        // Granted ACTIVE plan is no longer a trial — clear stale trial end
        // so billing/admin never show "Trial ends" for a paid/granted sub.
        trialEndsAt: null,
      },
      include: { plan: true, pendingPlan: true },
    });
    await this.prisma.db.tenant.updateMany({
      where: { id, status: { in: ['TRIAL', 'PAST_DUE', 'CANCELLED'] } },
      data: { status: 'ACTIVE' },
    });
    await this.audit(admin, 'platform.plan_granted', 'Subscription', sub.id, id, {
      planCode,
      cycle,
      months,
    });
    return serializeSubscription(updated);
  }
  /** Manual payment recording (bank transfer / manual bKash verified by
   * the operator outside the gateway). Clearly manual=true + audited;
   * activates exactly like a verified gateway payment. */
  async recordManualPayment(
    admin: AuthenticatedUser,
    id: string,
    dto: {
      planCode: string;
      cycle: string;
      amount: number;
      method: string;
      reference?: string;
      note?: string;
    },
  ) {
    if (!(dto.amount > 0)) throw new BadRequestException('amount must be positive');
    const sub = await this.billing.subscriptionFor(id);
    const tranId = `MANUAL-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    const invoice = await this.prisma.db.invoice.create({
      data: {
        tenantId: id,
        subscriptionId: sub.id,
        invoiceNo: `SUB-${tranId}`,
        status: 'PENDING',
        subtotal: dto.amount,
        totalAmount: dto.amount,
        dueAmount: dto.amount,
        planCode: dto.planCode,
        billingCycle: dto.cycle,
        gateway: 'MANUAL',
      },
    });
    const payment = await this.prisma.db.billingPayment.create({
      data: {
        tenantId: id,
        subscriptionId: sub.id,
        invoiceId: invoice.id,
        planCode: dto.planCode,
        billingCycle: dto.cycle,
        gateway: 'MANUAL',
        amount: dto.amount,
        tranId,
        manual: true,
        recordedByUserId: admin.userId,
        gatewayTxnId: dto.reference,
        note: `Manual ${dto.method}: ${dto.note ?? ''}`.trim(),
      },
    });
    await this.billing.activate(payment, {
      ok: true,
      amount: String(dto.amount),
      currency: 'BDT',
      gatewayTxnId: dto.reference,
      raw: { manual: true, method: dto.method },
    });
    await this.audit(admin, 'platform.manual_payment_recorded', 'BillingPayment', payment.id, id, {
      amount: dto.amount,
      planCode: dto.planCode,
      method: dto.method,
    });
    return { paymentId: payment.id, tranId, status: 'PAID', manual: true };
  }

  async listPlans() {
    await this.billing.ensurePlans();
    const rows = await this.prisma.db.subscriptionPlan.findMany({ orderBy: { sortOrder: 'asc' } });
    return rows.map(serializePlan);
  }
  async createPlan(admin: AuthenticatedUser, dto: any) {
    const row = await this.prisma.db.subscriptionPlan
      .create({
        data: {
          code: dto.code.toUpperCase(),
          name: dto.name,
          description: dto.description,
          priceMonthly: dto.priceMonthly,
          priceYearly: dto.priceYearly ?? Number(dto.priceMonthly) * 10,
          trialDays: dto.trialDays ?? 14,
          limits: dto.limits ?? {},
          features: dto.features ?? {},
          sortOrder: dto.sortOrder ?? 99,
          isActive: dto.isActive ?? true,
        },
      })
      .catch((e) => {
        throw new BadRequestException(
          `Cannot create plan: ${e?.code === 'P2002' ? 'code already exists' : e?.message}`,
        );
      });
    invalidateTtlCache('plans');
    await this.audit(admin, 'platform.plan_created', 'SubscriptionPlan', row.id, undefined, {
      code: row.code,
    });
    return serializePlan(row);
  }
  async updatePlan(admin: AuthenticatedUser, id: string, dto: any) {
    const data: any = { ...dto };
    if (data.limits) data.limits = { ...normalizeLimits(data.limits) };
    delete data.code;
    const row = await this.prisma.db.subscriptionPlan
      .update({ where: { id }, data })
      .catch(() => null);
    if (!row) throw new NotFoundException('Plan not found');
    invalidateTtlCache('plans');
    await this.audit(admin, 'platform.plan_updated', 'SubscriptionPlan', id, undefined, {
      fields: Object.keys(dto),
    });
    return serializePlan(row);
  }
  async deactivatePlan(admin: AuthenticatedUser, id: string) {
    const row = await this.prisma.db.subscriptionPlan
      .update({ where: { id }, data: { isActive: false } })
      .catch(() => null);
    if (!row) throw new NotFoundException('Plan not found');
    invalidateTtlCache('plans');
    await this.audit(admin, 'platform.plan_deactivated', 'SubscriptionPlan', id);
    return serializePlan(row);
  }

  async users(q: { search?: string; page?: number; pageSize?: number }) {
    const page = Math.max(1, q.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, q.pageSize ?? 20));
    const where: any = q.search
      ? {
          OR: [
            { email: { contains: q.search, mode: 'insensitive' } },
            { fullName: { contains: q.search, mode: 'insensitive' } },
          ],
        }
      : {};
    const [rows, total] = await Promise.all([
      this.prisma.db.user.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { _count: { select: { memberships: true } } },
      }),
      this.prisma.db.user.count({ where }),
    ]);
    return {
      items: rows.map((u) => ({
        id: u.id,
        email: u.email,
        fullName: u.fullName,
        phone: u.phone,
        emailVerified: Boolean(u.emailVerifiedAt),
        isPlatformAdmin: u.isPlatformAdmin,
        disabledAt: u.disabledAt,
        businesses: u._count.memberships,
        lastLoginAt: u.lastLoginAt,
        createdAt: u.createdAt,
      })),
      total,
      page,
      pageSize,
    };
  }
  async setUserDisabled(admin: AuthenticatedUser, id: string, disabled: boolean) {
    if (id === admin.userId) throw new BadRequestException('You cannot disable your own account');
    const row = await this.prisma.db.user
      .update({
        where: { id },
        data: { disabledAt: disabled ? new Date() : null },
      })
      .catch(() => null);
    if (!row) throw new NotFoundException('User not found');
    if (disabled) {
      await this.prisma.db.refreshToken.updateMany({
        where: { userId: id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
    await this.audit(
      admin,
      disabled ? 'platform.user_disabled' : 'platform.user_enabled',
      'User',
      id,
    );
    return { id, disabledAt: row.disabledAt };
  }

  async auditLogs(q: { page?: number; pageSize?: number; action?: string; tenantId?: string }) {
    const page = Math.max(1, q.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, q.pageSize ?? 50));
    const where: any = {};
    if (q.action) where.action = { startsWith: q.action };
    if (q.tenantId) where.tenantId = q.tenantId;
    const [rows, total] = await Promise.all([
      this.prisma.db.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          actor: { select: { id: true, email: true, fullName: true } },
          tenant: { select: { id: true, name: true } },
        },
      }),
      this.prisma.db.auditLog.count({ where }),
    ]);
    return { items: rows, total, page, pageSize };
  }
}
export { planPrice };
