import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  DEFAULT_PLANS,
  SUBSCRIPTION_GRACE_DAYS,
  TRIAL_PLAN_CODE,
  normalizeLimits,
} from '@shopmaster/shared';
import { randomBytes } from 'node:crypto';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { bdtTaka } from '../../common/money';
import { currentSubscription, usageCounts } from '../../common/plan-limits';
import { ttlCached } from '../../common/ttl-cache';
import { NotificationService } from '../notifications/notifications.module';
import { PrismaService } from '../prisma/prisma.service';
import { GatewaysService, gatewayNotConfigured, type VerifiedPayment } from './gateways';

export type Cycle = 'MONTHLY' | 'ANNUAL';
const DAY = 24 * 3600 * 1000;
export const cycleDays = (c: string) => (c === 'ANNUAL' ? 365 : 30);
export const planPrice = (plan: { priceMonthly: unknown; priceYearly: unknown }, cycle: string) =>
  Number(cycle === 'ANNUAL' ? plan.priceYearly : plan.priceMonthly);
const money = (n: number) => Math.round(n * 100) / 100;
const dec = (v: unknown) => (v === null || v === undefined ? null : Number(v).toFixed(2));

export function serializePlan(p: any) {
  return {
    id: p.id,
    code: p.code,
    name: p.name,
    description: p.description,
    priceMonthly: dec(p.priceMonthly),
    priceYearly: dec(p.priceYearly),
    trialDays: p.trialDays,
    limits: normalizeLimits(p.limits),
    features: p.features ?? {},
    sortOrder: p.sortOrder,
    isActive: p.isActive,
  };
}
export function serializeSubscription(s: any) {
  if (!s) return null;
  const end = s.currentPeriodEnd ? new Date(s.currentPeriodEnd) : null;
  return {
    id: s.id,
    status: s.status,
    billingCycle: s.billingCycle,
    currentPeriodStart: s.currentPeriodStart,
    currentPeriodEnd: s.currentPeriodEnd,
    trialEndsAt: s.trialEndsAt,
    cancelledAt: s.cancelledAt,
    cancelAtPeriodEnd: s.cancelAtPeriodEnd,
    graceEndsAt: end ? new Date(end.getTime() + SUBSCRIPTION_GRACE_DAYS * DAY) : null,
    plan: serializePlan(s.plan),
    pendingPlan: s.pendingPlan ? { code: s.pendingPlan.code, name: s.pendingPlan.name } : null,
    pendingCycle: s.pendingCycle,
  };
}

/** Expiry transition shared by lazy reads, the guard and the worker job.
 * TRIAL/ACTIVE past period end -> PAST_DUE during 3-day grace -> EXPIRED.
 * Cancel-at-period-end becomes CANCELLED at period end (no grace). */
export async function refreshSubscriptionStatus(db: any, sub: any): Promise<any> {
  if (!sub?.currentPeriodEnd) return sub;
  const now = Date.now();
  const end = new Date(sub.currentPeriodEnd).getTime();
  let status: string | null = null;
  if (['TRIAL', 'ACTIVE', 'PAST_DUE'].includes(sub.status) && now > end) {
    if (sub.cancelAtPeriodEnd) status = 'CANCELLED';
    else status = now > end + SUBSCRIPTION_GRACE_DAYS * DAY ? 'EXPIRED' : 'PAST_DUE';
  }
  if (status && status !== sub.status) {
    return db.subscription.update({
      where: { id: sub.id },
      data: { status, ...(status === 'CANCELLED' ? { cancelledAt: new Date() } : {}) },
      include: { plan: true, pendingPlan: true },
    });
  }
  return sub;
}

@Injectable()
export class BillingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gateways: GatewaysService,
    private readonly notifications: NotificationService,
  ) {}

  async ensurePlans() {
    for (const plan of DEFAULT_PLANS) {
      await this.prisma.db.subscriptionPlan.upsert({
        where: { code: plan.code },
        update: {},
        create: { ...plan, limits: plan.limits, features: plan.features },
      });
    }
    // Retire placeholder plans from Phase 3 seed (rows kept for history).
    await this.prisma.db.subscriptionPlan.updateMany({
      where: { code: { in: ['FREE', 'PRO'] } },
      data: { isActive: false },
    });
  }

  async listPlans() {
    // Phase 15: public reference data cached 60s (plan edits invalidate).
    return ttlCached('plans', 60_000, async () => {
      await this.ensurePlans();
      const rows = await this.prisma.db.subscriptionPlan.findMany({
        where: { isActive: true },
        orderBy: { sortOrder: 'asc' },
      });
      return rows.map(serializePlan);
    });
  }

  /** Latest subscription; legacy tenants without one get a trial lazily. */
  async subscriptionFor(tenantId: string) {
    let sub = await currentSubscription(this.prisma, tenantId);
    if (!sub) {
      await this.ensurePlans();
      const plan = await this.prisma.db.subscriptionPlan.findUnique({
        where: { code: TRIAL_PLAN_CODE },
      });
      const end = new Date(Date.now() + 14 * DAY);
      sub = (await this.prisma.db.subscription.create({
        data: {
          tenantId,
          planId: plan!.id,
          status: 'TRIAL',
          currentPeriodStart: new Date(),
          currentPeriodEnd: end,
          trialEndsAt: end,
        },
        include: { plan: true, pendingPlan: true },
      })) as never;
    }
    return refreshSubscriptionStatus(this.prisma.db, sub);
  }

  async getSubscription(user: AuthenticatedUser) {
    const [sub, usage, tenant] = await Promise.all([
      this.subscriptionFor(user.tenantId),
      usageCounts(this.prisma, user.tenantId),
      this.prisma.db.tenant.findUnique({ where: { id: user.tenantId }, select: { status: true } }),
    ]);
    const serialized = serializeSubscription(sub);
    return {
      subscription: serialized,
      usage,
      limits: normalizeLimits(sub.plan.limits),
      graceEndsAt: serialized?.graceEndsAt ?? null,
      tenantStatus: tenant?.status,
      pastDue: sub.status === 'PAST_DUE',
    };
  }

  private async planByCode(code: string) {
    await this.ensurePlans();
    const plan = await this.prisma.db.subscriptionPlan.findFirst({
      where: { code, isActive: true },
    });
    if (!plan) throw new NotFoundException(`Plan ${code} not found`);
    return plan;
  }

  /** Prorated upgrade charge: new cycle price minus unused credit of the
   * current plan (remainingDays/periodDays × current cycle price), ≥ 0. */
  proratedUpgrade(sub: any, newPlan: any, cycle: Cycle): number {
    const now = Date.now();
    const start = sub.currentPeriodStart ? new Date(sub.currentPeriodStart).getTime() : now;
    const end = sub.currentPeriodEnd ? new Date(sub.currentPeriodEnd).getTime() : now;
    const periodDays = Math.max(1, Math.round((end - start) / DAY));
    const remainingDays = Math.max(0, Math.ceil((end - now) / DAY));
    const credit =
      sub.status === 'TRIAL'
        ? 0
        : planPrice(sub.plan, sub.billingCycle) * (remainingDays / periodDays);
    return money(Math.max(0, planPrice(newPlan, cycle) - credit));
  }

  async changePlan(user: AuthenticatedUser, planCode: string, cycle: Cycle) {
    const sub = await this.subscriptionFor(user.tenantId);
    const target = await this.planByCode(planCode);
    const currentMonthly = planPrice(sub.plan, 'MONTHLY');
    const targetMonthly = planPrice(target, 'MONTHLY');
    if (target.id === sub.planId && cycle === sub.billingCycle && sub.status !== 'EXPIRED') {
      return {
        action: 'UNCHANGED',
        amountDue: '0.00',
        subscription: serializeSubscription(sub),
        message: 'Already on this plan',
      };
    }
    if (targetMonthly < currentMonthly && ['ACTIVE', 'TRIAL', 'PAST_DUE'].includes(sub.status)) {
      const usage = await usageCounts(this.prisma, user.tenantId);
      const limits = normalizeLimits(target.limits);
      const over = (Object.keys(usage) as (keyof typeof usage)[]).filter(
        (k) =>
          limits[`max${k[0]!.toUpperCase()}${k.slice(1)}` as keyof typeof limits] >= 0 &&
          usage[k] >
            (limits[`max${k[0]!.toUpperCase()}${k.slice(1)}` as keyof typeof limits] as number),
      );
      const updated = await this.prisma.db.subscription.update({
        where: { id: sub.id },
        data: { pendingPlanId: target.id, pendingCycle: cycle, cancelAtPeriodEnd: false },
        include: { plan: true, pendingPlan: true },
      });
      await this.prisma.audit({
        tenantId: user.tenantId,
        actorUserId: user.userId,
        action: 'billing.downgrade_scheduled',
        entityType: 'Subscription',
        entityId: sub.id,
        metadata: { to: planCode, cycle, overLimit: over },
      });
      return {
        action: 'DOWNGRADE_SCHEDULED',
        amountDue: '0.00',
        subscription: serializeSubscription(updated),
        message: over.length
          ? `Downgrade scheduled at period end. Current usage exceeds new limits (${over.join(', ')}); existing data stays, new creation will be blocked.`
          : 'Downgrade scheduled at period end; renew on the new plan to apply it.',
      };
    }
    const amountDue =
      ['ACTIVE', 'PAST_DUE'].includes(sub.status) && targetMonthly > currentMonthly
        ? this.proratedUpgrade(sub, target, cycle)
        : planPrice(target, cycle);
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'billing.upgrade_quoted',
      entityType: 'Subscription',
      entityId: sub.id,
      metadata: { to: planCode, cycle, amountDue },
    });
    return {
      action: 'UPGRADE',
      amountDue: amountDue.toFixed(2),
      subscription: serializeSubscription(sub),
      message: 'Complete checkout to apply the upgrade; plan changes only after verified payment.',
    };
  }

  async renew(user: AuthenticatedUser, cycle?: Cycle) {
    const sub = await this.subscriptionFor(user.tenantId);
    const plan = sub.pendingPlan ?? sub.plan;
    const useCycle = cycle ?? (sub.pendingCycle as Cycle) ?? sub.billingCycle;
    return {
      amountDue: planPrice(plan, useCycle).toFixed(2),
      planCode: plan.code,
      cycle: useCycle,
      subscription: serializeSubscription(sub),
    };
  }

  async cancel(user: AuthenticatedUser) {
    const sub = await this.subscriptionFor(user.tenantId);
    const updated = await this.prisma.db.subscription.update({
      where: { id: sub.id },
      data: { cancelAtPeriodEnd: true, pendingPlanId: null, pendingCycle: null },
      include: { plan: true, pendingPlan: true },
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'billing.cancel_scheduled',
      entityType: 'Subscription',
      entityId: sub.id,
    });
    return serializeSubscription(updated);
  }

  /** Amount a checkout for target plan/cycle should charge right now. */
  private checkoutAmount(
    sub: any,
    target: any,
    cycle: Cycle,
  ): { amount: number; prorated: boolean } {
    const upgrading = planPrice(target, 'MONTHLY') > planPrice(sub.plan, 'MONTHLY');
    if (upgrading && ['ACTIVE', 'PAST_DUE'].includes(sub.status)) {
      return { amount: this.proratedUpgrade(sub, target, cycle), prorated: true };
    }
    return { amount: planPrice(target, cycle), prorated: false };
  }

  async checkout(user: AuthenticatedUser, planCode: string, cycle: Cycle, gateway: string) {
    if (!this.gateways.configured(gateway)) throw gatewayNotConfigured(gateway);
    const sub = await this.subscriptionFor(user.tenantId);
    const target = await this.planByCode(planCode);
    const { amount, prorated } = this.checkoutAmount(sub, target, cycle);
    if (amount <= 0) throw new BadRequestException('Nothing to pay for this change');
    const tenant = await this.prisma.db.tenant.findUnique({ where: { id: user.tenantId } });
    const owner = await this.prisma.db.user.findUnique({ where: { id: user.userId } });
    const tranId = `SM-${Date.now().toString(36).toUpperCase()}-${randomBytes(16).toString('hex').toUpperCase()}`;
    const invoiceNo = `SUB-${tranId}`;
    const { invoice, payment } = await this.prisma.db.$transaction(async (tx) => {
      const invoice = await tx.invoice.create({
        data: {
          tenantId: user.tenantId,
          subscriptionId: sub.id,
          invoiceNo,
          status: 'PENDING',
          subtotal: amount,
          totalAmount: amount,
          dueAmount: amount,
          planCode,
          billingCycle: cycle,
          gateway,
        },
      });
      const payment = await tx.billingPayment.create({
        data: {
          tenantId: user.tenantId,
          subscriptionId: sub.id,
          invoiceId: invoice.id,
          planCode,
          billingCycle: cycle,
          gateway,
          amount,
          tranId,
          note: prorated ? 'UPGRADE_PRORATE' : 'SUBSCRIPTION',
        },
      });
      return { invoice, payment };
    });
    try {
      const init = await this.gateways.initiate(gateway, {
        tranId,
        amount: amount.toFixed(2),
        customerName: owner?.fullName ?? tenant?.name ?? 'ShopMaster customer',
        customerEmail: owner?.email ?? tenant?.email ?? 'billing@shopmaster.example',
        customerPhone: tenant?.phone ?? undefined,
        productName: `ShopMaster ${target.name} (${cycle.toLowerCase()})`,
      });
      if (init.gatewayRef) {
        await this.prisma.db.billingPayment.update({
          where: { id: payment.id },
          data: { gatewayTxnId: init.gatewayRef },
        });
      }
      return {
        paymentId: payment.id,
        invoiceId: invoice.id,
        tranId,
        redirectUrl: init.redirectUrl,
        gateway,
        amount: amount.toFixed(2),
      };
    } catch (err) {
      await this.prisma.db.billingPayment
        .update({ where: { id: payment.id }, data: { status: 'FAILED' } })
        .catch(() => undefined);
      await this.prisma.db.invoice
        .update({ where: { id: invoice.id }, data: { status: 'FAILED' } })
        .catch(() => undefined);
      throw err;
    }
  }

  /**
   * Settle a gateway-verified result. Idempotent: an already-PAID payment
   * returns as-is (no double extension). Amount/currency mismatch or a
   * failed verification marks FAILED and never activates.
   */
  async settleVerified(tranId: string, verified: VerifiedPayment) {
    const payment = await this.prisma.db.billingPayment.findUnique({ where: { tranId } });
    if (!payment) throw new NotFoundException('Unknown transaction');
    if (payment.status === 'PAID')
      return { status: 'PAID', alreadyProcessed: true, paymentId: payment.id };
    const amountOk =
      verified.amount !== undefined &&
      Math.abs(Number(verified.amount) - Number(payment.amount)) < 0.01;
    const currencyOk = verified.currency === 'BDT';
    const gatewayOk = !verified.gateway || verified.gateway === payment.gateway;
    if (!verified.ok || !amountOk || !currencyOk || !gatewayOk) {
      await this.prisma.db.$transaction([
        this.prisma.db.billingPayment.update({
          where: { id: payment.id },
          data: {
            status: 'FAILED',
            gatewayTxnId: verified.gatewayTxnId ?? payment.gatewayTxnId,
            rawResponse: verified.raw as never,
          },
        }),
        ...(payment.invoiceId
          ? [
              this.prisma.db.invoice.update({
                where: { id: payment.invoiceId },
                data: { status: 'FAILED' },
              }),
            ]
          : []),
      ]);
      await this.prisma.audit({
        tenantId: payment.tenantId,
        action: 'billing.payment_verification_failed',
        entityType: 'BillingPayment',
        entityId: payment.id,
        metadata: {
          gateway: payment.gateway,
          reason:
            verified.reason ??
            (!gatewayOk ? 'gateway_mismatch' : !amountOk ? 'amount_mismatch' : 'currency_mismatch'),
        },
      });
      return { status: 'FAILED', alreadyProcessed: false, paymentId: payment.id };
    }
    const activated = await this.activate(payment, verified);
    return { status: 'PAID', alreadyProcessed: !activated, paymentId: payment.id };
  }

  /**
   * Shared activation for verified gateway + super-admin manual payments.
   * Phase 15 audit: atomic CAS claim (status != PAID -> PAID) inside the
   * transaction, so concurrent IPN+success callbacks cannot both extend
   * the subscription. Returns false when another caller already claimed.
   */
  async activate(payment: any, verified: VerifiedPayment): Promise<boolean> {
    const target = await this.planByCode(payment.planCode);
    const prorated = payment.note === 'UPGRADE_PRORATE';
    const now = new Date();
    let periodEnd = now;
    await this.subscriptionFor(payment.tenantId); // lazily create trial if legacy tenant
    const claimed = await this.prisma.db.$transaction(async (tx) => {
      const claim = await tx.billingPayment.updateMany({
        where: { id: payment.id, status: { not: 'PAID' } },
        data: {
          status: 'PAID',
          paidAt: now,
          gatewayTxnId: verified.gatewayTxnId ?? payment.gatewayTxnId,
          rawResponse: verified.raw as never,
        },
      });
      if (claim.count !== 1) return false;
      const sub = await tx.subscription.findFirst({
        where: { tenantId: payment.tenantId },
        orderBy: { createdAt: 'desc' },
        include: { pendingPlan: true },
      });
      if (!sub) throw new NotFoundException('Subscription not found');
      const currentEnd = sub.currentPeriodEnd ? new Date(sub.currentPeriodEnd) : now;
      const periodStart = prorated
        ? (sub.currentPeriodStart ?? now)
        : sub.status === 'ACTIVE' && currentEnd > now
          ? currentEnd
          : now;
      periodEnd = prorated
        ? currentEnd
        : new Date(periodStart.getTime() + cycleDays(payment.billingCycle) * DAY);
      await tx.billingPayment.update({
        where: { id: payment.id },
        data: { periodStart, periodEnd },
      });
      if (payment.invoiceId) {
        await tx.invoice.update({
          where: { id: payment.invoiceId },
          data: {
            status: 'PAID',
            paidAmount: payment.amount,
            dueAmount: 0,
            periodStart,
            periodEnd,
          },
        });
      }
      await tx.subscription.update({
        where: { id: sub.id },
        data: {
          planId: target.id,
          billingCycle: payment.billingCycle,
          status: 'ACTIVE',
          currentPeriodStart: periodStart,
          currentPeriodEnd: periodEnd,
          cancelAtPeriodEnd: false,
          cancelledAt: null,
          trialEndsAt: null,
          pendingPlanId: sub.pendingPlan?.code === payment.planCode ? null : sub.pendingPlanId,
          pendingCycle: sub.pendingPlan?.code === payment.planCode ? null : sub.pendingCycle,
        },
      });
      await tx.tenant.updateMany({
        where: { id: payment.tenantId, status: { in: ['TRIAL', 'PAST_DUE', 'CANCELLED'] } },
        data: { status: 'ACTIVE' },
      });
      return true;
    });
    if (!claimed) return false;
    await this.prisma.audit({
      tenantId: payment.tenantId,
      action: 'billing.payment_paid',
      entityType: 'BillingPayment',
      entityId: payment.id,
      metadata: {
        gateway: payment.gateway,
        amount: String(payment.amount),
        planCode: payment.planCode,
        manual: payment.manual,
      },
    });
    await this.notifications.notifyRolesSafe(payment.tenantId, ['OWNER', 'ADMIN'], {
      type: 'PAYMENT_RECEIVED',
      severity: 'INFO',
      title: `Subscription payment received: ${bdtTaka(Number(payment.amount))}`,
      body: `${payment.planCode} plan payment via ${payment.gateway} verified. Subscription active until ${periodEnd.toISOString().slice(0, 10)}.`,
      entityType: 'BillingPayment',
      entityId: payment.id,
      dedupeKey: `subscription-payment:${payment.id}`,
      metadata: { planCode: payment.planCode, gateway: payment.gateway, amount: String(payment.amount) },
    });
    return true;
  }

  async invoices(user: AuthenticatedUser) {
    const rows = await this.prisma.db.invoice.findMany({
      where: { tenantId: user.tenantId, subscriptionId: { not: null } },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return rows.map((r) => ({
      ...r,
      subtotal: dec(r.subtotal),
      taxAmount: dec(r.taxAmount),
      totalAmount: dec(r.totalAmount),
      paidAmount: dec(r.paidAmount),
      dueAmount: dec(r.dueAmount),
    }));
  }
  async payments(user: AuthenticatedUser) {
    const rows = await this.prisma.db.billingPayment.findMany({
      where: { tenantId: user.tenantId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return rows.map(({ rawResponse: _raw, ...r }) => ({ ...r, amount: dec(r.amount) }));
  }

  /** Worker/lazy expiry sweep. Returns how many subscriptions changed. */
  async checkExpirations(): Promise<number> {
    const subs = await this.prisma.db.subscription.findMany({
      where: {
        status: { in: ['TRIAL', 'ACTIVE', 'PAST_DUE'] },
        currentPeriodEnd: { lt: new Date() },
      },
      include: { plan: true, pendingPlan: true },
      take: 500,
    });
    let changed = 0;
    for (const sub of subs) {
      const before = sub.status;
      const after = await refreshSubscriptionStatus(this.prisma.db, sub);
      if (after.status !== before) changed += 1;
    }
    return changed;
  }
}

export function assertOwnerBilling(user: AuthenticatedUser) {
  if (!['OWNER', 'ADMIN'].includes(user.role) && !user.isSuperAdmin) {
    throw new ForbiddenException('Only the business owner/admin can manage billing');
  }
}
export { HttpException };
