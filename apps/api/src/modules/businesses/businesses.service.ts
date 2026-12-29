import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BUSINESS_CATEGORIES,
  normalizeCurrency,
  DEFAULT_BUSINESS_SETTINGS,
  LEGACY_SHOP_TYPE_BY_CATEGORY,
  ROLE_LABELS,
  resolveFeatures,
  sanitizeEmiBanks,
  type BusinessSettings,
} from '@shopmaster/shared';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { isValidCatalogSlug, normalizeCatalogSlug } from '../../common/catalog-slug';
import { ensureBusinessTypes, provisionBusiness } from '../../common/provisioning';
import { tenantFeatures } from '../../common/features';
import { ttlCached } from '../../common/ttl-cache';
import { PrismaService } from '../prisma/prisma.service';
import type { CreateBusinessDto, UpdateBusinessDto } from './businesses.dto';

function assertLogoUrl(logoUrl: string | undefined): void {
  if (logoUrl === undefined || logoUrl === '') return;
  let parsed: URL;
  try {
    parsed = new URL(logoUrl);
  } catch {
    throw new BadRequestException('logoUrl must be a valid URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new BadRequestException('logoUrl must start with http:// or https://');
  }
}

function mergedSettings(raw: unknown): BusinessSettings {
  const stored = (raw && typeof raw === 'object' ? raw : {}) as Partial<BusinessSettings>;
  return {
    ...DEFAULT_BUSINESS_SETTINGS,
    ...stored,
    currency: normalizeCurrency(stored.currency),
    crNo: typeof stored.crNo === 'string' ? stored.crNo : '',
    loyaltyCategoryRates: {
      ...DEFAULT_BUSINESS_SETTINGS.loyaltyCategoryRates,
      ...(stored.loyaltyCategoryRates ?? {}),
    },
    emiBanks: sanitizeEmiBanks(stored.emiBanks),
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function profileOf(tenant: any) {
  return {
    id: tenant.id,
    name: tenant.name,
    slug: tenant.slug,
    catalogSlug: tenant.catalogSlug ?? tenant.slug,
    catalogEnabled: tenant.catalogEnabled ?? true,
    status: tenant.status,
    shopType: tenant.shopType,
    businessType: tenant.businessType
      ? { code: tenant.businessType.code, name: tenant.businessType.name }
      : null,
    logoUrl: tenant.logoUrl,
    phone: tenant.phone,
    email: tenant.email,
    addressLine: tenant.addressLine,
    city: tenant.city,
    district: tenant.district,
    settings: mergedSettings(tenant.settings),
    features: resolveFeatures({
      categoryCode: tenant.businessType?.code,
      featureFlags: tenant.businessType?.featureFlags,
      settingsFeatures: mergedSettings(tenant.settings).features,
    }),
    createdAt: tenant.createdAt,
    updatedAt: tenant.updatedAt,
  };
}

@Injectable()
export class BusinessesService {
  constructor(private readonly prisma: PrismaService) {}

  /** Public category list for onboarding (canonical 12, shared order). */
  async listBusinessTypes() {
    // Phase 15: public reference data — 60s in-process cache so an
    // unauthenticated endpoint does not run seed writes per request.
    return ttlCached('business-types', 60_000, () => this.loadBusinessTypes());
  }

  private async loadBusinessTypes() {
    const ids = await ensureBusinessTypes(this.prisma.db);
    const rows = await this.prisma.db.businessType.findMany({
      where: { id: { in: [...ids.values()] }, isActive: true },
    });
    const byCode = new Map(rows.map((r) => [r.code, r]));
    return BUSINESS_CATEGORIES.map((category) => {
      const row = byCode.get(category.code);
      return {
        id: row?.id ?? null,
        code: category.code,
        name: row?.name ?? category.name,
        description: row?.description ?? category.description,
        featureFlags: row?.featureFlags ?? category.featureFlags,
      };
    });
  }

  /** Businesses the caller is an ACTIVE member of (from membership, never
   * from client input). isCurrent marks the tenant in the caller's JWT. */
  async listMine(user: AuthenticatedUser) {
    const memberships = await this.prisma.db.membership.findMany({
      where: { userId: user.userId, status: 'ACTIVE' },
      orderBy: { createdAt: 'asc' },
      include: {
        role: { select: { name: true } },
        tenant: {
          include: {
            businessType: { select: { code: true, name: true } },
            _count: { select: { branches: { where: { deletedAt: null } } } },
          },
        },
      },
    });
    return memberships.map((m) => ({
      id: m.tenant.id,
      name: m.tenant.name,
      slug: m.tenant.slug,
      status: m.tenant.status,
      logoUrl: m.tenant.logoUrl,
      businessType: m.tenant.businessType,
      membershipId: m.id,
      role: m.role.name,
      roleLabel: ROLE_LABELS[m.role.name] ?? m.role.name,
      branchCount: m.tenant._count.branches,
      isCurrent: m.tenant.id === user.tenantId,
    }));
  }

  /** Create an additional business; caller becomes its OWNER. */
  async create(user: AuthenticatedUser, dto: CreateBusinessDto, ipAddress?: string) {
    assertLogoUrl(dto.logoUrl);
    const { tenant, branch, membershipId } = await this.prisma.db.$transaction((tx) =>
      provisionBusiness(tx, {
        name: dto.name,
        businessTypeCode: dto.businessTypeCode,
        ownerUserId: user.userId,
        branchName: dto.branchName,
        branchAddress: dto.branchAddress,
        branchPhone: dto.branchPhone,
        profile: {
          logoUrl: dto.logoUrl,
          phone: dto.phone,
          email: dto.email,
          addressLine: dto.addressLine,
          city: dto.city,
          district: dto.district,
          settings: dto.settings as Record<string, unknown> | undefined,
        },
      }),
    );
    await this.prisma.audit({
      tenantId: tenant.id,
      actorUserId: user.userId,
      action: 'business.create',
      entityType: 'Tenant',
      entityId: tenant.id,
      ipAddress,
    });
    return {
      ...profileOf(tenant),
      role: 'OWNER',
      membershipId,
      branch: { id: branch.id, name: branch.name, code: branch.code, isMain: branch.isMain },
    };
  }

  /** Current business = tenant from the verified JWT membership. */
  async current(user: AuthenticatedUser) {
    const tenant = await this.prisma.db.tenant.findUnique({
      where: { id: user.tenantId },
      include: { businessType: { select: { code: true, name: true, featureFlags: true } } },
    });
    if (!tenant) throw new NotFoundException('Business not found');
    return { ...profileOf(tenant), role: user.role };
  }

  /** Resolved Phase 11 feature map for the current business. */
  async currentFeatures(user: AuthenticatedUser) {
    const tenant = await this.prisma.db.tenant.findUnique({
      where: { id: user.tenantId },
      include: { businessType: { select: { code: true, name: true, featureFlags: true } } },
    });
    if (!tenant) throw new NotFoundException('Business not found');
    const profile = profileOf(tenant);
    const resolved = await tenantFeatures(this.prisma, user.tenantId);
    return {
      businessType: profile.businessType,
      planCode: resolved.planCode,
      features: resolved.features,
      allowExpiredSale: profile.settings.allowExpiredSale,
    };
  }

  async updateCurrent(user: AuthenticatedUser, dto: UpdateBusinessDto, ipAddress?: string) {
    assertLogoUrl(dto.logoUrl);
    const existing = await this.prisma.db.tenant.findUnique({ where: { id: user.tenantId } });
    if (!existing) throw new NotFoundException('Business not found');

    let businessTypeId: string | undefined;
    if (dto.businessTypeCode) {
      const ids = await ensureBusinessTypes(this.prisma.db);
      businessTypeId = ids.get(dto.businessTypeCode);
    }
    const settings = dto.settings
      ? {
          ...mergedSettings(existing.settings),
          ...dto.settings,
          features: {
            ...mergedSettings(existing.settings).features,
            ...(dto.settings.features ?? {}),
          },
          loyaltyCategoryRates: {
            ...mergedSettings(existing.settings).loyaltyCategoryRates,
            ...(dto.settings.loyaltyCategoryRates ?? {}),
          },
          ...(dto.settings.emiBanks !== undefined
            ? { emiBanks: sanitizeEmiBanks(dto.settings.emiBanks) }
            : {}),
          ...(dto.settings.crNo !== undefined ? { crNo: dto.settings.crNo.trim() } : {}),
        }
      : undefined;

    let catalogSlug: string | undefined;
    if (dto.catalogSlug !== undefined) {
      catalogSlug = normalizeCatalogSlug(dto.catalogSlug);
      if (!isValidCatalogSlug(catalogSlug)) {
        throw new BadRequestException(
          'catalogSlug must be 3-60 lowercase letters/digits/hyphens and not a reserved word',
        );
      }
      const clash = await this.prisma.db.tenant.findFirst({
        where: { catalogSlug, id: { not: user.tenantId } },
        select: { id: true },
      });
      if (clash) throw new ConflictException('This catalog link is already taken');
    }

    const tenant = await this.prisma.db.tenant.update({
      where: { id: user.tenantId },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(catalogSlug !== undefined ? { catalogSlug } : {}),
        ...(dto.catalogEnabled !== undefined ? { catalogEnabled: dto.catalogEnabled } : {}),
        ...(dto.businessTypeCode
          ? {
              businessTypeId,
              shopType: LEGACY_SHOP_TYPE_BY_CATEGORY[dto.businessTypeCode],
            }
          : {}),
        ...(dto.logoUrl !== undefined ? { logoUrl: dto.logoUrl || null } : {}),
        ...(dto.phone !== undefined ? { phone: dto.phone || null } : {}),
        ...(dto.email !== undefined ? { email: dto.email || null } : {}),
        ...(dto.addressLine !== undefined ? { addressLine: dto.addressLine || null } : {}),
        ...(dto.city !== undefined ? { city: dto.city || null } : {}),
        ...(dto.district !== undefined ? { district: dto.district || null } : {}),
        ...(settings
          ? {
              settings: settings as never,
              currency: settings.currency,
              timezone: settings.timezone,
            }
          : {}),
      },
      include: { businessType: { select: { code: true, name: true, featureFlags: true } } },
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'business.update',
      entityType: 'Tenant',
      entityId: user.tenantId,
      ipAddress,
    });
    return { ...profileOf(tenant), role: user.role };
  }
}
