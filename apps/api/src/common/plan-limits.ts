import { ForbiddenException } from '@nestjs/common';
import { normalizeLimits } from '@shopmaster/shared';
import type { PrismaService } from '../modules/prisma/prisma.service';

export type LimitKind = 'branches' | 'users' | 'products' | 'warehouses';
const KEY: Record<LimitKind, 'maxBranches' | 'maxUsers' | 'maxProducts' | 'maxWarehouses'> = {
  branches: 'maxBranches',
  users: 'maxUsers',
  products: 'maxProducts',
  warehouses: 'maxWarehouses',
};

/** Current subscription (latest) with plan, or null for legacy tenants. */
export async function currentSubscription(prisma: PrismaService, tenantId: string) {
  return prisma.db.subscription.findFirst({
    where: { tenantId },
    orderBy: { createdAt: 'desc' },
    include: { plan: true, pendingPlan: true },
  });
}

export async function usageCounts(prisma: PrismaService, tenantId: string) {
  const db = prisma.db;
  const [branches, users, products, warehouses, rentalProperties, rentalUnits] = await Promise.all([
    db.branch.count({ where: { tenantId, deletedAt: null } }),
    db.membership.count({ where: { tenantId, status: 'ACTIVE' } }),
    // Archived (isActive=false) products/warehouses are hidden from their
    // lists, so they must not consume plan quota or inflate usage counts.
    db.product.count({ where: { tenantId, isActive: true, deletedAt: null } }),
    db.warehouse.count({ where: { tenantId, isActive: true, deletedAt: null } }),
    db.rentalProperty.count({ where: { tenantId, deletedAt: null } }),
    db.rentalUnit.count({ where: { tenantId, deletedAt: null } }),
  ]);
  return { branches, users, products, warehouses, rentalProperties, rentalUnits };
}

/** Throws 403 PLAN_LIMIT_EXCEEDED when creating one more would exceed the
 * plan limit. No subscription (legacy) or -1 = unlimited. Downgrades below
 * current usage are allowed; enforcement then blocks further creation. */
export async function assertPlanLimit(
  prisma: PrismaService,
  tenantId: string,
  kind: LimitKind,
): Promise<void> {
  const sub = await currentSubscription(prisma, tenantId);
  if (!sub) return;
  const limit = normalizeLimits(sub.plan.limits)[KEY[kind]];
  if (limit < 0) return;
  const usage = await usageCounts(prisma, tenantId);
  const current = usage[kind];
  if (current >= limit) {
    throw new ForbiddenException({
      error: 'plan_limit_exceeded',
      message: `Plan limit reached for ${kind}: ${current}/${limit}. Upgrade your plan to add more.`,
      limit,
      current,
      kind,
    });
  }
}
