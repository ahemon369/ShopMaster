import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  DEFAULT_ROLES,
  DEFAULT_ROLE_PERMISSIONS,
  DEFAULT_UNITS,
  PERMISSIONS,
  type Permission,
} from '@shopmaster/shared';
import { loadEnv } from '@shopmaster/config';
import * as bcrypt from 'bcryptjs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { AccessTokenPayload, AuthenticatedUser } from '../../common/auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import type { RegisterDto } from './auth.dto';

export const REFRESH_COOKIE = 'sm_refresh';
const BCRYPT_ROUNDS = 12;

export interface AuthResult {
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  user: { id: string; email: string; fullName: string };
  tenant: { id: string; name: string; slug: string; shopType: string; status: string };
  role: string;
  permissions: Permission[];
  /** Raw refresh token — controller puts it in an httpOnly cookie, never in JSON. */
  refreshToken: string;
}

interface MembershipContext {
  membershipId: string;
  tenantId: string;
  role: string;
  permissions: Permission[];
  tenant: AuthResult['tenant'];
}

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `${base || 'shop'}-${randomBytes(3).toString('hex')}`;
}

function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
  ) {}

  // ---------------------------------------------------------------- register
  /**
   * Tenant provisioning in ONE transaction: tenant + owner user + default
   * branch + seeded roles/permissions + owner membership. Either everything
   * exists or nothing does.
   */
  async register(dto: RegisterDto, ipAddress?: string): Promise<AuthResult> {
    const email = dto.email.trim().toLowerCase();
    const existing = await this.prisma.db.user.findUnique({ where: { email } });
    if (existing) throw new ConflictException('Email is already registered');

    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);
    const db = this.prisma.db;

    const { user, tenant, membershipId } = await db.$transaction(async (tx) => {
      // Global permission catalog (idempotent upserts).
      const permissionRows = await Promise.all(
        PERMISSIONS.map((key) =>
          tx.permission.upsert({ where: { key }, update: {}, create: { key } }),
        ),
      );
      const permissionIdByKey = new Map(permissionRows.map((p) => [p.key, p.id]));

      const tenant = await tx.tenant.create({
        data: { name: dto.shopName.trim(), slug: slugify(dto.shopName), shopType: dto.shopType },
      });
      const user = await tx.user.create({
        data: {
          email,
          phone: dto.phone,
          passwordHash,
          fullName: dto.ownerName.trim(),
        },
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

      // Default catalog units (Phase 2); pre-Phase-2 tenants get these via
      // lazy seed on first catalog access (CatalogService.ensureDefaultUnits).
      await tx.unit.createMany({
        data: DEFAULT_UNITS.map((u) => ({
          tenantId: tenant.id,
          name: u.name,
          shortCode: u.shortCode,
        })),
      });

      await tx.branch.create({
        data: {
          tenantId: tenant.id,
          name: dto.branchName?.trim() || 'Main Branch',
          code: 'MAIN',
          isMain: true,
        },
      });

      const membership = await tx.membership.create({
        data: { tenantId: tenant.id, userId: user.id, roleId: ownerRoleId, status: 'ACTIVE' },
      });

      await tx.auditLog.create({
        data: {
          tenantId: tenant.id,
          actorUserId: user.id,
          action: 'auth.register',
          entityType: 'Tenant',
          entityId: tenant.id,
          ipAddress,
        },
      });

      return { user, tenant, membershipId: membership.id };
    });

    return this.issueTokens(user, {
      membershipId,
      tenantId: tenant.id,
      role: 'OWNER',
      permissions: [...PERMISSIONS],
      tenant: {
        id: tenant.id,
        name: tenant.name,
        slug: tenant.slug,
        shopType: tenant.shopType,
        status: tenant.status,
      },
    });
  }

  // ------------------------------------------------------------------- login
  /** Passport local strategy entry point. Returns null on bad credentials. */
  async validateUser(email: string, password: string) {
    const user = await this.prisma.db.user.findUnique({
      where: { email: email.trim().toLowerCase() },
    });
    if (!user) {
      // Compare against a dummy hash to keep timing uniform.
      await bcrypt.compare(
        password,
        '$2b$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinva',
      );
      return null;
    }
    const ok = await bcrypt.compare(password, user.passwordHash);
    return ok ? user : null;
  }

  async login(
    user: { id: string; email: string; fullName: string },
    meta: { ipAddress?: string; userAgent?: string },
  ): Promise<AuthResult> {
    const ctx = await this.membershipContext(user.id);
    await this.prisma.db.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });
    await this.prisma.audit({
      tenantId: ctx.tenantId,
      actorUserId: user.id,
      action: 'auth.login',
      ipAddress: meta.ipAddress,
    });
    return this.issueTokens(user, ctx, meta);
  }

  // ----------------------------------------------------------------- refresh
  /**
   * Refresh-token rotation with reuse detection: presenting an already-
   * rotated (revoked) token revokes the ENTIRE token family and audits it —
   * that means the token was stolen or replayed.
   */
  async refresh(
    rawToken: string | undefined,
    meta: { ipAddress?: string; userAgent?: string },
  ): Promise<AuthResult> {
    if (!rawToken) throw new UnauthorizedException('Missing refresh token');
    const stored = await this.prisma.db.refreshToken.findUnique({
      where: { tokenHash: hashToken(rawToken) },
      include: { user: true },
    });
    if (!stored) throw new UnauthorizedException('Invalid refresh token');

    if (stored.revokedAt) {
      await this.prisma.db.refreshToken.updateMany({
        where: { familyId: stored.familyId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.prisma.audit({
        tenantId: stored.tenantId,
        actorUserId: stored.userId,
        action: 'auth.refresh_reuse_detected',
        entityType: 'RefreshToken',
        entityId: stored.id,
        metadata: { familyId: stored.familyId },
        ipAddress: meta.ipAddress,
      });
      throw new UnauthorizedException('Refresh token reuse detected; session revoked');
    }
    if (stored.expiresAt.getTime() < Date.now()) {
      throw new UnauthorizedException('Refresh token expired');
    }

    const ctx = await this.membershipContext(stored.userId, stored.tenantId ?? undefined);
    const result = await this.issueTokens(stored.user, ctx, meta, stored.familyId);

    // Mark the presented token rotated (replaced by the new family member).
    const replacement = await this.prisma.db.refreshToken.findUnique({
      where: { tokenHash: hashToken(result.refreshToken) },
      select: { id: true },
    });
    await this.prisma.db.refreshToken.update({
      where: { id: stored.id },
      data: { revokedAt: new Date(), replacedById: replacement?.id },
    });
    return result;
  }

  // ------------------------------------------------------------------ logout
  async logout(
    rawToken: string | undefined,
    user: AuthenticatedUser | undefined,
    ipAddress?: string,
  ): Promise<void> {
    if (rawToken) {
      await this.prisma.db.refreshToken.updateMany({
        where: { tokenHash: hashToken(rawToken), revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
    if (user) {
      await this.prisma.audit({
        tenantId: user.tenantId,
        actorUserId: user.userId,
        action: 'auth.logout',
        ipAddress,
      });
    }
  }

  // ---------------------------------------------------------------------- me
  async me(user: AuthenticatedUser) {
    const [dbUser, ctx, branches] = await Promise.all([
      this.prisma.db.user.findUniqueOrThrow({
        where: { id: user.userId },
        select: { id: true, email: true, fullName: true, phone: true, lastLoginAt: true },
      }),
      this.membershipContext(user.userId, user.tenantId),
      this.prisma.tenant(user.tenantId).branch.findMany({
        where: { deletedAt: null },
        orderBy: [{ isMain: 'desc' }, { name: 'asc' }],
        select: { id: true, name: true, code: true, isMain: true },
      }),
    ]);
    return {
      user: dbUser,
      tenant: ctx.tenant,
      role: ctx.role,
      permissions: ctx.permissions,
      branches,
    };
  }

  // ----------------------------------------------------------------- helpers
  private async membershipContext(userId: string, tenantId?: string): Promise<MembershipContext> {
    const membership = await this.prisma.db.membership.findFirst({
      where: { userId, status: 'ACTIVE', ...(tenantId ? { tenantId } : {}) },
      orderBy: { createdAt: 'asc' },
      include: {
        tenant: true,
        role: { include: { permissions: { include: { permission: true } } } },
      },
    });
    if (!membership) throw new UnauthorizedException('No active shop membership for this user');
    return {
      membershipId: membership.id,
      tenantId: membership.tenantId,
      role: membership.role.name,
      permissions: membership.role.permissions.map((rp) => rp.permission.key as Permission),
      tenant: {
        id: membership.tenant.id,
        name: membership.tenant.name,
        slug: membership.tenant.slug,
        shopType: membership.tenant.shopType,
        status: membership.tenant.status,
      },
    };
  }

  private async issueTokens(
    user: { id: string; email: string; fullName: string },
    ctx: MembershipContext,
    meta: { ipAddress?: string; userAgent?: string } = {},
    familyId: string = randomUUID(),
  ): Promise<AuthResult> {
    const env = loadEnv();
    const payload: AccessTokenPayload = {
      sub: user.id,
      tenantId: ctx.tenantId,
      membershipId: ctx.membershipId,
      role: ctx.role,
      permissions: ctx.permissions,
    };
    const accessToken = await this.jwt.signAsync(payload, {
      expiresIn: env.JWT_ACCESS_TTL_SECONDS,
    });

    const refreshToken = randomBytes(48).toString('base64url');
    await this.prisma.db.refreshToken.create({
      data: {
        userId: user.id,
        tenantId: ctx.tenantId,
        tokenHash: hashToken(refreshToken),
        familyId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent?.slice(0, 255),
        expiresAt: new Date(Date.now() + env.JWT_REFRESH_TTL_DAYS * 24 * 60 * 60 * 1000),
      },
    });

    return {
      accessToken,
      tokenType: 'Bearer',
      expiresIn: env.JWT_ACCESS_TTL_SECONDS,
      user: { id: user.id, email: user.email, fullName: user.fullName },
      tenant: ctx.tenant,
      role: ctx.role,
      permissions: ctx.permissions,
      refreshToken,
    };
  }
}
