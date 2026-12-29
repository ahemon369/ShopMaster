import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { CATEGORY_BY_LEGACY_SHOP_TYPE, PERMISSIONS, type Permission } from '@shopmaster/shared';
import { devTokensAllowed, loadEnv } from '@shopmaster/config';
import * as bcrypt from 'bcryptjs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { AccessTokenPayload, AuthenticatedUser } from '../../common/auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import { provisionBusiness } from '../../common/provisioning';
import type { AcceptInvitationDto, RegisterDto } from './auth.dto';
import { MailService } from './mail.service';
import { NotificationService } from '../notifications/notifications.module';

export const REFRESH_COOKIE = 'sm_refresh';
const BCRYPT_ROUNDS = 12;

export interface AuthResult {
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  user: {
    id: string;
    email: string;
    fullName: string;
    emailVerified: boolean;
    isSuperAdmin: boolean;
  };
  tenant: {
    id: string;
    name: string;
    slug: string;
    shopType: string;
    status: string;
    businessType: { code: string; name: string } | null;
    logoUrl: string | null;
  };
  role: string;
  permissions: Permission[];
  /** Raw refresh token — controller puts it in an httpOnly cookie, never in JSON. */
  refreshToken: string;
  /** DEV ONLY (NODE_ENV!=production): lets local flows be tested without a
   * mailbox. Controller strips it in production; never set there. */
  devEmailVerificationToken?: string;
}

interface MembershipContext {
  membershipId: string;
  tenantId: string;
  role: string;
  permissions: Permission[];
  tenant: AuthResult['tenant'];
}

function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

/** PLATFORM_ADMIN_EMAILS allowlist check (comma-separated, case-insensitive). */
export function isPlatformAdminEmail(email: string, rawList: string): boolean {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return false;
  return rawList
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
    .includes(normalized);
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly mail: MailService,
    private readonly notifications: NotificationService,
  ) {}

  // ---------------------------------------------------------------- register
  /**
   * Tenant provisioning in ONE transaction: tenant + owner user + default
   * branch + seeded roles/permissions + owner membership. Either everything
   * exists or nothing does.
   */
  async register(
    dto: RegisterDto,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ): Promise<AuthResult> {
    const ipAddress = meta.ipAddress;
    const email = dto.email.trim().toLowerCase();
    const existing = await this.prisma.db.user.findUnique({ where: { email } });
    if (existing) throw new ConflictException('Email is already registered');

    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);
    const db = this.prisma.db;

    const businessTypeCode =
      dto.businessTypeCode ?? CATEGORY_BY_LEGACY_SHOP_TYPE[dto.shopType ?? 'OTHER'];
    const { user, tenant, membershipId, verificationToken } = await db.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email,
          phone: dto.phone,
          passwordHash,
          fullName: dto.ownerName.trim(),
        },
      });
      // Shared provisioning (Phase 5): tenant + roles/permissions + units +
      // main branch + OWNER membership. Same path as POST /businesses.
      const { tenant, membershipId } = await provisionBusiness(tx, {
        name: dto.shopName,
        businessTypeCode,
        ownerUserId: user.id,
        branchName: dto.branchName,
        profile: { phone: dto.phone },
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
      const verification = await this.createAuthToken(tx, user.id, 'EMAIL_VERIFICATION', ipAddress);
      return { user, tenant, membershipId, verificationToken: verification };
    });

    await this.mail.sendAuthEmail({
      to: user.email,
      subject: 'Verify your ShopMaster email',
      intro: `Welcome to ShopMaster, ${user.fullName}. Verify your email (link valid 24 hours):`,
      link: this.mail.verificationLink(verificationToken),
      type: 'auth.email_verification',
      tenantId: tenant.id,
      userId: user.id,
    });
    const result = await this.issueTokens(
      user,
      {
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
          businessType: tenant.businessType ?? null,
          logoUrl: tenant.logoUrl ?? null,
        },
      },
      meta,
    );
    if (devTokensAllowed(loadEnv())) {
      result.devEmailVerificationToken = verificationToken;
    }
    return result;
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
    if (!ok || user.disabledAt) return null;
    return user;
  }

  async login(
    user: { id: string; email: string; fullName: string },
    meta: { ipAddress?: string; userAgent?: string },
  ): Promise<AuthResult> {
    if (loadEnv().EMAIL_VERIFICATION_REQUIRED) {
      const row = await this.prisma.db.user.findUnique({
        where: { id: user.id },
        select: { emailVerifiedAt: true },
      });
      if (!row?.emailVerifiedAt) {
        throw new ForbiddenException(
          'Email not verified. Check your inbox or resend verification.',
        );
      }
    }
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
    if ((stored.user as { disabledAt?: Date | null }).disabledAt) {
      throw new ForbiddenException('This account has been disabled');
    }

    const ctx = await this.membershipContext(stored.userId, stored.tenantId ?? undefined);
    // Phase 15 audit: atomic claim — concurrent refresh with the same
    // token: exactly one wins, the loser is treated as reuse.
    const claim = await this.prisma.db.refreshToken.updateMany({
      where: { id: stored.id, revokedAt: null },
      data: { revokedAt: new Date(), lastUsedAt: new Date() },
    });
    if (claim.count !== 1) {
      await this.prisma.db.refreshToken.updateMany({
        where: { familyId: stored.familyId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      throw new UnauthorizedException('Refresh token reuse detected; session revoked');
    }
    const result = await this.issueTokens(stored.user, ctx, meta, stored.familyId);
    const replacement = await this.prisma.db.refreshToken.findUnique({
      where: { tokenHash: hashToken(result.refreshToken) },
      select: { id: true },
    });
    await this.prisma.db.refreshToken.update({
      where: { id: stored.id },
      data: { replacedById: replacement?.id },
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
        select: {
          id: true,
          email: true,
          fullName: true,
          phone: true,
          lastLoginAt: true,
          emailVerifiedAt: true,
          isPlatformAdmin: true,
        },
      }),
      this.membershipContext(user.userId, user.tenantId),
      this.prisma.tenant(user.tenantId).branch.findMany({
        where: { deletedAt: null },
        orderBy: [{ isMain: 'desc' }, { name: 'asc' }],
        select: { id: true, name: true, code: true, isMain: true },
      }),
    ]);
    const { isPlatformAdmin, ...userRest } = dbUser;
    return {
      user: {
        ...userRest,
        emailVerified: Boolean(dbUser.emailVerifiedAt),
        isSuperAdmin: isPlatformAdmin,
      },
      tenant: ctx.tenant,
      role: ctx.role,
      permissions: ctx.permissions,
      branches,
    };
  }

  // ------------------------------------------------------- email verification
  async verifyEmail(rawToken: string, ipAddress?: string): Promise<{ ok: true }> {
    const token = await this.consumeAuthToken(rawToken, 'EMAIL_VERIFICATION');
    await this.prisma.db.user.update({
      where: { id: token.userId },
      data: { emailVerifiedAt: new Date() },
    });
    await this.prisma.audit({
      actorUserId: token.userId,
      action: 'auth.email_verified',
      ipAddress,
    });
    return { ok: true };
  }

  /** Generic response always (no account enumeration). */
  async resendVerification(email: string, ipAddress?: string) {
    const generic = {
      ok: true,
      message: 'If that email needs verification, a new link has been sent.',
    } as { ok: true; message: string; devEmailVerificationToken?: string };
    const user = await this.prisma.db.user.findUnique({
      where: { email: email.trim().toLowerCase() },
      include: { memberships: { take: 1, orderBy: { createdAt: 'asc' } } },
    });
    if (!user || user.emailVerifiedAt) return generic;
    const raw = await this.createAuthToken(
      this.prisma.db,
      user.id,
      'EMAIL_VERIFICATION',
      ipAddress,
    );
    await this.mail.sendAuthEmail({
      to: user.email,
      subject: 'Verify your ShopMaster email',
      intro: 'Verify your email (link valid 24 hours):',
      link: this.mail.verificationLink(raw),
      type: 'auth.email_verification',
      tenantId: user.memberships[0]?.tenantId ?? null,
      userId: user.id,
    });
    await this.prisma.audit({
      tenantId: user.memberships[0]?.tenantId ?? null,
      actorUserId: user.id,
      action: 'auth.verification_resent',
      ipAddress,
    });
    if (devTokensAllowed(loadEnv())) generic.devEmailVerificationToken = raw;
    return generic;
  }

  // ---------------------------------------------------------- forgot / reset
  /** Generic response always (no account enumeration). */
  async forgotPassword(email: string, ipAddress?: string) {
    const generic = {
      ok: true,
      message: 'If an account exists for that email, a password reset link has been sent.',
    } as { ok: true; message: string; devPasswordResetToken?: string };
    const user = await this.prisma.db.user.findUnique({
      where: { email: email.trim().toLowerCase() },
      include: { memberships: { take: 1, orderBy: { createdAt: 'asc' } } },
    });
    if (!user) return generic;
    const raw = await this.createAuthToken(this.prisma.db, user.id, 'PASSWORD_RESET', ipAddress);
    await this.mail.sendAuthEmail({
      to: user.email,
      subject: 'Reset your ShopMaster password',
      intro: 'Reset your password (link valid 1 hour). All sessions will be signed out:',
      link: this.mail.resetLink(raw),
      type: 'auth.password_reset',
      tenantId: user.memberships[0]?.tenantId ?? null,
      userId: user.id,
    });
    await this.prisma.audit({
      tenantId: user.memberships[0]?.tenantId ?? null,
      actorUserId: user.id,
      action: 'auth.password_reset_requested',
      ipAddress,
    });
    if (devTokensAllowed(loadEnv())) generic.devPasswordResetToken = raw;
    return generic;
  }

  async resetPassword(
    rawToken: string,
    newPassword: string,
    ipAddress?: string,
  ): Promise<{ ok: true }> {
    const token = await this.consumeAuthToken(rawToken, 'PASSWORD_RESET');
    const passwordHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
    await this.prisma.db.$transaction([
      this.prisma.db.user.update({ where: { id: token.userId }, data: { passwordHash } }),
      // Sign out everywhere: every refresh family for this user dies.
      this.prisma.db.refreshToken.updateMany({
        where: { userId: token.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);
    await this.prisma.audit({
      actorUserId: token.userId,
      action: 'auth.password_reset',
      ipAddress,
    });
    return { ok: true };
  }

  // ---------------------------------------------------------- switch business
  /**
   * Business switching (Phase 5). The requested tenantId is NEVER trusted:
   * a token for it is issued only after verifying an ACTIVE membership of
   * the caller in that tenant. Non-members get 403 and no token. The
   * refresh cookie is user-level; when presented, its stored tenant is
   * updated so refresh-on-load restores the switched business.
   */
  async switchBusiness(
    user: AuthenticatedUser,
    tenantId: string,
    currentRefreshToken?: string,
    ipAddress?: string,
  ): Promise<Omit<AuthResult, 'refreshToken' | 'devEmailVerificationToken'>> {
    let ctx: MembershipContext;
    try {
      ctx = await this.membershipContext(user.userId, tenantId);
    } catch {
      throw new ForbiddenException('You are not a member of that business');
    }
    const dbUser = await this.prisma.db.user.findUniqueOrThrow({
      where: { id: user.userId },
      select: { id: true, email: true, fullName: true },
    });
    if (currentRefreshToken) {
      await this.prisma.db.refreshToken.updateMany({
        where: { tokenHash: hashToken(currentRefreshToken), userId: user.userId, revokedAt: null },
        data: { tenantId: ctx.tenantId },
      });
    }
    await this.prisma.audit({
      tenantId: ctx.tenantId,
      actorUserId: user.userId,
      action: 'business.switch',
      entityType: 'Tenant',
      entityId: ctx.tenantId,
      metadata: { fromTenantId: user.tenantId },
      ipAddress,
    });
    return this.issueAccessToken(dbUser, ctx);
  }

  // --------------------------------------------------------- accept invitation
  /**
   * Accept an employee invitation (Phase 5). Secure flow:
   * - email not registered: create account with name+password (email is
   *   treated as verified — the token was delivered to that inbox);
   * - email registered: caller must be signed in as that user OR supply
   *   that account's current password. Knowing the token alone is not
   *   enough to attach a membership to someone else's account.
   * Returns a full session (access JWT + refresh cookie) scoped to the
   * invited business.
   */
  async acceptInvitation(
    dto: AcceptInvitationDto,
    currentUser: AuthenticatedUser | null,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ): Promise<AuthResult> {
    const invitation = await this.prisma.db.invitation.findUnique({
      where: { tokenHash: hashToken(dto.token) },
      include: {
        tenant: { select: { id: true, name: true } },
        role: { select: { id: true, name: true } },
      },
    });
    if (!invitation || invitation.status !== 'PENDING') {
      throw new BadRequestException('This invitation is invalid or has already been used.');
    }
    if (invitation.expiresAt.getTime() < Date.now()) {
      await this.prisma.db.invitation.update({
        where: { id: invitation.id },
        data: { status: 'EXPIRED' },
      });
      throw new BadRequestException('This invitation has expired. Ask for a new one.');
    }

    const email = invitation.email.toLowerCase();
    const existing = await this.prisma.db.user.findUnique({ where: { email } });

    let user: { id: string; email: string; fullName: string };
    if (existing) {
      const signedInAsInvitee = currentUser?.userId === existing.id;
      const passwordOk =
        !signedInAsInvitee && dto.password
          ? await bcrypt.compare(dto.password, existing.passwordHash)
          : false;
      if (!signedInAsInvitee && !passwordOk) {
        throw new UnauthorizedException(
          'This email already has an account. Sign in as that user, or provide its password, to accept.',
        );
      }
      user = existing;
    } else {
      if (!dto.name?.trim() || !dto.password) {
        throw new BadRequestException('Name and password are required to create your account.');
      }
      user = await this.prisma.db.user.create({
        data: {
          email,
          phone: dto.phone,
          fullName: dto.name.trim(),
          passwordHash: await bcrypt.hash(dto.password, BCRYPT_ROUNDS),
          emailVerifiedAt: new Date(),
        },
        select: { id: true, email: true, fullName: true },
      });
    }

    const prior = await this.prisma.db.membership.findUnique({
      where: { tenantId_userId: { tenantId: invitation.tenantId, userId: user.id } },
    });
    if (prior?.status === 'ACTIVE') {
      throw new ConflictException('You are already a member of this business.');
    }

    // Branch assignment re-validated against the tenant at accept time.
    const requestedBranchIds = Array.isArray(invitation.branchIds)
      ? (invitation.branchIds as string[])
      : [];
    const validBranches = requestedBranchIds.length
      ? await this.prisma.db.branch.findMany({
          where: { tenantId: invitation.tenantId, id: { in: requestedBranchIds }, deletedAt: null },
          select: { id: true },
        })
      : [];
    const branchIds = validBranches.map((b) => b.id);

    await this.prisma.db.$transaction(async (tx) => {
      const membership = prior
        ? await tx.membership.update({
            where: { id: prior.id },
            data: { roleId: invitation.roleId, status: 'ACTIVE' },
          })
        : await tx.membership.create({
            data: {
              tenantId: invitation.tenantId,
              userId: user.id,
              roleId: invitation.roleId,
              status: 'ACTIVE',
            },
          });
      await tx.membershipBranch.deleteMany({ where: { membershipId: membership.id } });
      if (branchIds.length) {
        await tx.membershipBranch.createMany({
          data: branchIds.map((branchId) => ({ membershipId: membership.id, branchId })),
        });
      }
      const claim = await tx.invitation.updateMany({
        where: { id: invitation.id, status: 'PENDING' },
        data: { status: 'ACCEPTED', acceptedAt: new Date(), acceptedByUserId: user.id },
      });
      if (claim.count !== 1) {
        throw new BadRequestException('This invitation is invalid or has already been used.');
      }
      await tx.auditLog.create({
        data: {
          tenantId: invitation.tenantId,
          actorUserId: user.id,
          action: 'member.invitation_accepted',
          entityType: 'Invitation',
          entityId: invitation.id,
          metadata: { role: invitation.role.name, branchIds },
          ipAddress: meta.ipAddress,
        },
      });
    });

    await this.notifications.notifyRolesSafe(
      invitation.tenantId,
      ['OWNER', 'ADMIN', 'MANAGER'],
      {
        type: 'EMPLOYEE_ACTIVITY',
        severity: 'INFO',
        title: `${user.fullName} joined as ${invitation.role.name}`,
        body: `${user.fullName} (${user.email}) accepted the invitation to join ${invitation.tenant.name} as ${invitation.role.name}.`,
        entityType: 'Invitation',
        entityId: invitation.id,
        dedupeKey: `invitation-accepted:${invitation.id}`,
        metadata: { role: invitation.role.name, userId: user.id },
      },
    );
    const ctx = await this.membershipContext(user.id, invitation.tenantId);
    return this.issueTokens(user, ctx, meta);
  }

  // ---------------------------------------------------------------- sessions
  /** Active refresh-token families (= signed-in devices) for the caller. */
  async listSessions(user: AuthenticatedUser, currentRawToken?: string) {
    // All tokens (incl. rotated/revoked predecessors) so each family can
    // report its real sign-in time (oldest token) and last activity
    // (newest lastUsedAt) instead of both showing the latest rotation.
    const rows = await this.prisma.db.refreshToken.findMany({
      where: { userId: user.userId },
      orderBy: { createdAt: 'desc' },
    });
    let currentFamilyId: string | null = null;
    if (currentRawToken) {
      const current = await this.prisma.db.refreshToken.findUnique({
        where: { tokenHash: hashToken(currentRawToken) },
        select: { familyId: true },
      });
      currentFamilyId = current?.familyId ?? null;
    }
    const now = new Date();
    const families = new Map<
      string,
      { newest: (typeof rows)[number]; signedInAt: Date; lastUsedAt: Date | null }
    >();
    for (const row of rows) {
      const fam = families.get(row.familyId);
      if (!fam) {
        // Rows are newest-first: first row seen is the current token.
        families.set(row.familyId, {
          newest: row,
          signedInAt: row.createdAt,
          lastUsedAt: row.lastUsedAt,
        });
      } else {
        if (row.createdAt < fam.signedInAt) fam.signedInAt = row.createdAt;
        if (row.lastUsedAt && (!fam.lastUsedAt || row.lastUsedAt > fam.lastUsedAt)) {
          fam.lastUsedAt = row.lastUsedAt;
        }
      }
    }
    return [...families.values()]
      .filter((f) => !f.newest.revokedAt && f.newest.expiresAt > now)
      // Strictly newest activity first (lastUsed, then sign-in).
      .sort(
        (a, b) =>
          (b.lastUsedAt ?? b.signedInAt).getTime() - (a.lastUsedAt ?? a.signedInAt).getTime() ||
          b.signedInAt.getTime() - a.signedInAt.getTime(),
      )
      .map((f) => ({
        familyId: f.newest.familyId,
        deviceLabel: f.newest.deviceLabel,
        userAgent: f.newest.userAgent,
        ipAddress: f.newest.ipAddress,
        createdAt: f.signedInAt,
        lastUsedAt: f.lastUsedAt,
        expiresAt: f.newest.expiresAt,
        isCurrent: f.newest.familyId === currentFamilyId,
      }));
  }

  async revokeSession(
    user: AuthenticatedUser,
    familyId: string,
    ipAddress?: string,
  ): Promise<{ ok: true }> {
    const { count } = await this.prisma.db.refreshToken.updateMany({
      where: { userId: user.userId, familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (count === 0) throw new NotFoundException('Session not found');
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'auth.session_revoked',
      metadata: { familyId },
      ipAddress,
    });
    return { ok: true };
  }

  async revokeOtherSessions(
    user: AuthenticatedUser,
    currentRawToken?: string,
    ipAddress?: string,
  ): Promise<{ ok: true; revoked: number }> {
    let currentFamilyId: string | null = null;
    if (currentRawToken) {
      const current = await this.prisma.db.refreshToken.findUnique({
        where: { tokenHash: hashToken(currentRawToken) },
        select: { familyId: true },
      });
      currentFamilyId = current?.familyId ?? null;
    }
    const { count } = await this.prisma.db.refreshToken.updateMany({
      where: {
        userId: user.userId,
        revokedAt: null,
        ...(currentFamilyId ? { familyId: { not: currentFamilyId } } : {}),
      },
      data: { revokedAt: new Date() },
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'auth.other_sessions_revoked',
      metadata: { revoked: count },
      ipAddress,
    });
    return { ok: true, revoked: count };
  }

  // ------------------------------------------------------------- auth tokens
  private async createAuthToken(
    // Prisma client or transaction client; both expose authToken delegate.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    client: any,
    userId: string,
    type: 'EMAIL_VERIFICATION' | 'PASSWORD_RESET',
    ipAddress?: string,
  ): Promise<string> {
    const raw = randomBytes(32).toString('base64url');
    const ttlMs = type === 'EMAIL_VERIFICATION' ? 24 * 3600_000 : 3600_000;
    // Issuing a new token invalidates previous unused ones of the same type.
    await client.authToken.updateMany({
      where: { userId, type, usedAt: null },
      data: { usedAt: new Date() },
    });
    await client.authToken.create({
      data: {
        userId,
        type,
        tokenHash: hashToken(raw),
        expiresAt: new Date(Date.now() + ttlMs),
        ipAddress,
      },
    });
    return raw;
  }

  private async consumeAuthToken(
    rawToken: string,
    type: 'EMAIL_VERIFICATION' | 'PASSWORD_RESET',
  ): Promise<{ userId: string }> {
    const token = await this.prisma.db.authToken.findUnique({
      where: { tokenHash: hashToken(rawToken) },
    });
    if (!token || token.type !== type || token.usedAt || token.expiresAt.getTime() < Date.now()) {
      throw new BadRequestException('This link is invalid or has expired. Request a new one.');
    }
    const claim = await this.prisma.db.authToken.updateMany({
      where: { id: token.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    if (claim.count !== 1) {
      throw new BadRequestException('This link is invalid or has expired. Request a new one.');
    }
    return { userId: token.userId };
  }

  // ----------------------------------------------------------------- helpers
  private async membershipContext(userId: string, tenantId?: string): Promise<MembershipContext> {
    const membership = await this.prisma.db.membership.findFirst({
      where: { userId, status: 'ACTIVE', ...(tenantId ? { tenantId } : {}) },
      orderBy: { createdAt: 'asc' },
      include: {
        tenant: { include: { businessType: { select: { code: true, name: true } } } },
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
        businessType: membership.tenant.businessType ?? null,
        logoUrl: membership.tenant.logoUrl ?? null,
      },
    };
  }

  /** Access JWT for a verified membership context. The ONLY way a token
   * carrying a tenantId is minted — ctx always comes from a DB membership
   * lookup, never from client-supplied ids. */
  private async issueAccessToken(
    user: { id: string; email: string; fullName: string },
    ctx: MembershipContext,
    familyId?: string,
  ): Promise<Omit<AuthResult, 'refreshToken' | 'devEmailVerificationToken'>> {
    const env = loadEnv();
    const flags = await this.prisma.db.user.findUnique({
      where: { id: user.id },
      select: { isPlatformAdmin: true, emailVerifiedAt: true, disabledAt: true },
    });
    // Phase 15 audit: central disabled check — switch-business and
    // invitation accept mint tokens without a password check, so a
    // platform-disabled user must be stopped here, not only at login.
    if (flags?.disabledAt) throw new ForbiddenException('Account is disabled');
    // Platform owner bootstrap: PLATFORM_ADMIN_EMAILS promotes on token
    // issue (register/login/refresh all pass through here). Promotion only.
    let isSuperAdmin = flags?.isPlatformAdmin ?? false;
    if (!isSuperAdmin && isPlatformAdminEmail(user.email, env.PLATFORM_ADMIN_EMAILS)) {
      await this.prisma.db.user.update({
        where: { id: user.id },
        data: { isPlatformAdmin: true },
      });
      await this.prisma.audit({
        tenantId: ctx.tenantId,
        actorUserId: user.id,
        action: 'platform.admin_promoted_env',
        entityType: 'User',
        entityId: user.id,
      });
      isSuperAdmin = true;
    }
    const payload: AccessTokenPayload = {
      sub: user.id,
      tenantId: ctx.tenantId,
      membershipId: ctx.membershipId,
      role: ctx.role,
      permissions: ctx.permissions,
      isSuperAdmin,
      sid: familyId,
    };
    const accessToken = await this.jwt.signAsync(payload, {
      expiresIn: env.JWT_ACCESS_TTL_SECONDS,
    });
    return {
      accessToken,
      tokenType: 'Bearer',
      expiresIn: env.JWT_ACCESS_TTL_SECONDS,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        emailVerified: Boolean(flags?.emailVerifiedAt),
        isSuperAdmin,
      },
      tenant: ctx.tenant,
      role: ctx.role,
      permissions: ctx.permissions,
    };
  }

  private async issueTokens(
    user: { id: string; email: string; fullName: string },
    ctx: MembershipContext,
    meta: { ipAddress?: string; userAgent?: string } = {},
    familyId: string = randomUUID(),
  ): Promise<AuthResult> {
    const env = loadEnv();
    const base = await this.issueAccessToken(user, ctx, familyId);

    const refreshToken = randomBytes(48).toString('base64url');
    await this.prisma.db.refreshToken.create({
      data: {
        userId: user.id,
        tenantId: ctx.tenantId,
        tokenHash: hashToken(refreshToken),
        familyId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent?.slice(0, 255),
        lastUsedAt: new Date(),
        expiresAt: new Date(Date.now() + env.JWT_REFRESH_TTL_DAYS * 24 * 60 * 60 * 1000),
      },
    });

    return { ...base, refreshToken };
  }
}
