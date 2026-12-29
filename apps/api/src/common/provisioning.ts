import {
  BUSINESS_CATEGORIES,
  DEFAULT_EXPENSE_CATEGORIES,
  DEFAULT_ROLES,
  DEFAULT_ROLE_PERMISSIONS,
  DEFAULT_PLANS,
  DEFAULT_UNITS,
  TRIAL_PLAN_CODE,
  LEGACY_SHOP_TYPE_BY_CATEGORY,
  PERMISSIONS,
  type BusinessCategoryCode,
} from '@shopmaster/shared';
import { randomBytes } from 'node:crypto';

/**
 * Shared business provisioning (Phase 5): creates a Tenant (= Business) with
 * seeded roles/permissions, default units, a main branch and the OWNER
 * membership for an existing user — always inside the caller's transaction.
 * Used by registration (new user) and POST /businesses (existing user
 * creating an additional business), so both paths stay identical.
 */

// Prisma transaction client; typed loosely to avoid coupling to generated
// transaction-client generics (same approach as AuthService auth tokens).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Tx = any;

export interface ProvisionBusinessInput {
  name: string;
  businessTypeCode: BusinessCategoryCode;
  ownerUserId: string;
  branchName?: string;
  branchAddress?: string;
  branchPhone?: string;
  profile?: {
    logoUrl?: string;
    phone?: string;
    email?: string;
    addressLine?: string;
    city?: string;
    district?: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    settings?: Record<string, any>;
  };
}

export function slugifyBusiness(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `${base || 'shop'}-${randomBytes(3).toString('hex')}`;
}

/** Idempotently ensure the 12 canonical BusinessType rows exist. */
export async function ensureBusinessTypes(tx: Tx): Promise<Map<string, string>> {
  const idByCode = new Map<string, string>();
  for (const category of BUSINESS_CATEGORIES) {
    const row = await tx.businessType.upsert({
      where: { code: category.code },
      update: {
        name: category.name,
        description: category.description,
        featureFlags: category.featureFlags,
        isActive: true,
      },
      create: {
        code: category.code,
        name: category.name,
        description: category.description,
        featureFlags: category.featureFlags,
      },
    });
    idByCode.set(category.code, row.id);
  }
  return idByCode;
}

export async function provisionBusiness(tx: Tx, input: ProvisionBusinessInput) {
  const [businessTypeIds, permissionRows] = await Promise.all([
    ensureBusinessTypes(tx),
    Promise.all(
      PERMISSIONS.map((key) =>
        tx.permission.upsert({ where: { key }, update: {}, create: { key } }),
      ),
    ),
  ]);
  const permissionIdByKey = new Map(
    permissionRows.map((p: { key: string; id: string }) => [p.key, p.id]),
  );

  const slug = slugifyBusiness(input.name);
  const tenant = await tx.tenant.create({
    data: {
      name: input.name.trim(),
      slug,
      // Public catalog link starts as the business slug; owner can
      // rename/disable it in Settings.
      catalogSlug: slug,
      catalogEnabled: true,
      // Legacy enum kept in sync for Phase 1 API compatibility.
      shopType: LEGACY_SHOP_TYPE_BY_CATEGORY[input.businessTypeCode],
      businessTypeId: businessTypeIds.get(input.businessTypeCode),
      logoUrl: input.profile?.logoUrl || null,
      phone: input.profile?.phone || null,
      email: input.profile?.email || null,
      addressLine: input.profile?.addressLine || null,
      city: input.profile?.city || null,
      district: input.profile?.district || null,
      settings: input.profile?.settings ?? undefined,
    },
    include: { businessType: { select: { code: true, name: true } } },
  });

  let ownerRoleId = '';
  for (const roleName of DEFAULT_ROLES) {
    const role = await tx.role.create({
      data: {
        tenantId: tenant.id,
        name: roleName,
        slug: roleName.toLowerCase(),
        isSystem: true,
      },
    });
    if (roleName === 'OWNER') ownerRoleId = role.id;
    await tx.rolePermission.createMany({
      data: DEFAULT_ROLE_PERMISSIONS[roleName].map((key) => ({
        roleId: role.id,
        permissionId: permissionIdByKey.get(key)!,
      })),
    });
  }

  await tx.unit.createMany({
    data: DEFAULT_UNITS.map((u) => ({ tenantId: tenant.id, name: u.name, shortCode: u.shortCode })),
  });

  // Phase 10: default expense categories (pre-Phase-10 tenants lazy-seed).
  await tx.expenseCategory.createMany({
    data: DEFAULT_EXPENSE_CATEGORIES.map((name, i) => ({
      tenantId: tenant.id,
      name,
      isSystem: true,
      sortOrder: i,
    })),
  });

  const branch = await tx.branch.create({
    data: {
      tenantId: tenant.id,
      name: input.branchName?.trim() || 'Main Branch',
      code: 'MAIN',
      address: input.branchAddress || null,
      phone: input.branchPhone || null,
      isMain: true,
    },
  });

  // Phase 12: every new business starts a 14-day trial (Business plan so
  // all specialized modules can be evaluated). Home Rent signups trial
  // the Home Rent plan itself (৳499/month after trial). Plans are
  // upserted so a fresh database works without running the seed first.
  const trialPlanCode = input.businessTypeCode === 'HOME_RENT' ? 'HOME_RENT' : TRIAL_PLAN_CODE;
  let trialPlanId = '';
  for (const plan of DEFAULT_PLANS) {
    const row = await tx.subscriptionPlan.upsert({
      where: { code: plan.code },
      update: {},
      create: { ...plan, limits: plan.limits, features: plan.features },
    });
    if (plan.code === trialPlanCode) trialPlanId = row.id;
  }
  const trialEndsAt = new Date(Date.now() + 14 * 24 * 3600 * 1000);
  await tx.subscription.create({
    data: {
      tenantId: tenant.id,
      planId: trialPlanId,
      status: 'TRIAL',
      billingCycle: 'MONTHLY',
      currentPeriodStart: new Date(),
      currentPeriodEnd: trialEndsAt,
      trialEndsAt,
    },
  });

  const membership = await tx.membership.create({
    data: { tenantId: tenant.id, userId: input.ownerUserId, roleId: ownerRoleId, status: 'ACTIVE' },
  });

  return { tenant, branch, membershipId: membership.id, ownerRoleId };
}
