import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  FEATURE_KEYS,
  resolveFeatures,
  type FeatureKey,
  type FeatureMap,
} from '@shopmaster/shared';
import { PrismaService } from '../modules/prisma/prisma.service';
import type { AuthenticatedUser } from './auth/auth.types';
import { mergedBusinessSettings } from './business-settings';

/**
 * Phase 11 feature configuration. A specialized module is enabled by the
 * tenant's business category (BusinessType flags) unless the owner
 * overrides it in Tenant.settings.features. Guarded endpoints return
 * 403 { error: { code: "FEATURE_NOT_ENABLED" } } when disabled.
 */
export const FEATURE_KEY = 'requiredFeature';
export const RequireFeature = (feature: FeatureKey) => SetMetadata(FEATURE_KEY, feature);

export async function tenantFeatures(
  prisma: PrismaService,
  tenantId: string,
): Promise<{
  features: FeatureMap;
  categoryCode: string | null;
  planCode: string | null;
  settings: ReturnType<typeof mergedBusinessSettings>;
}> {
  const tenant = await prisma.db.tenant.findUnique({
    where: { id: tenantId },
    select: {
      settings: true,
      businessType: { select: { code: true, featureFlags: true } },
    },
  });
  const settings = mergedBusinessSettings(tenant?.settings);
  const features = resolveFeatures({
    categoryCode: tenant?.businessType?.code,
    featureFlags: tenant?.businessType?.featureFlags,
    settingsFeatures: settings.features,
  });
  // Phase 12: plan features intersect category/settings — a settings
  // override can never enable a module the paid plan excludes. Tenants
  // without a subscription row (legacy) keep category features.
  const sub = await prisma.db.subscription.findFirst({
    where: { tenantId },
    orderBy: { createdAt: 'desc' },
    select: { plan: { select: { code: true, features: true } } },
  });
  const planFeatures = (sub?.plan.features ?? null) as Record<string, unknown> | null;
  if (planFeatures) {
    for (const key of FEATURE_KEYS) if (planFeatures[key] === false) features[key] = false;
  }
  // Home Rent is enabled by category OR by the HOME_RENT plan itself
  // (a shop tenant who switches plan gets the rental module; a Home
  // Rent category tenant keeps it during trial/plan transitions).
  if (sub?.plan.code === 'HOME_RENT') features.homeRent = true;
  return {
    categoryCode: tenant?.businessType?.code ?? null,
    planCode: sub?.plan.code ?? null,
    settings,
    features,
  };
}

export function featureDisabled(feature: FeatureKey): ForbiddenException {
  return new ForbiddenException({
    error: 'feature_not_enabled',
    message: `Feature not enabled for this business: ${feature}`,
  });
}

export async function assertFeature(
  prisma: PrismaService,
  tenantId: string,
  feature: FeatureKey,
): Promise<FeatureMap> {
  const { features } = await tenantFeatures(prisma, tenantId);
  if (!features[feature]) throw featureDisabled(feature);
  return features;
}

@Injectable()
export class FeatureGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const feature = this.reflector.getAllAndOverride<FeatureKey | undefined>(FEATURE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!feature) return true;
    const request = context.switchToHttp().getRequest<{ user?: AuthenticatedUser }>();
    if (!request.user) throw new ForbiddenException('Authentication required');
    await assertFeature(this.prisma, request.user.tenantId, feature);
    return true;
  }
}
