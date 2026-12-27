import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { loadEnv } from '@shopmaster/config';
import { ExtractJwt, Strategy as JwtStrategyBase } from 'passport-jwt';
import { Strategy as LocalStrategyBase } from 'passport-local';
import type { AccessTokenPayload, AuthenticatedUser } from '../../common/auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from './auth.service';

function requireAccessSecret(): string {
  const secret = loadEnv().JWT_ACCESS_SECRET;
  if (!secret) {
    throw new Error(
      'JWT_ACCESS_SECRET is not set. Generate one (openssl rand -base64 48) ' +
        'and put it in .env / platform secrets — see .env.example.',
    );
  }
  return secret;
}

/** Email + password login (Passport local). */
@Injectable()
export class LocalStrategy extends PassportStrategy(LocalStrategyBase) {
  constructor(private readonly auth: AuthService) {
    super({ usernameField: 'email', passwordField: 'password' });
  }

  async validate(email: string, password: string) {
    const user = await this.auth.validateUser(email, password);
    if (!user) throw new UnauthorizedException('Invalid email or password');
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      isPlatformAdmin: user.isPlatformAdmin,
      emailVerifiedAt: user.emailVerifiedAt,
    };
  }
}

/** Bearer access JWT. The tenant context comes from these verified claims only. */
@Injectable()
export class JwtStrategy extends PassportStrategy(JwtStrategyBase) {
  /** familyId -> last touch attempt (ms); avoids a DB write per request. */
  private readonly touchedAt = new Map<string, number>();
  private static readonly TOUCH_INTERVAL_MS = 5 * 60 * 1000;

  constructor(private readonly prisma: PrismaService) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      algorithms: ['HS256'],
      secretOrKey: requireAccessSecret(),
    });
  }

  async validate(payload: AccessTokenPayload): Promise<AuthenticatedUser> {
    if (payload.sid) await this.touchSession(payload.sub, payload.sid);
    return {
      userId: payload.sub,
      tenantId: payload.tenantId,
      membershipId: payload.membershipId,
      role: payload.role,
      permissions: payload.permissions ?? [],
      isSuperAdmin: payload.isSuperAdmin ?? false,
      sessionFamilyId: payload.sid,
    };
  }

  /** Session "Last used" follows real activity, throttled: at most one
   * conditional write per family per 5 minutes (in-memory gate per
   * instance + DB condition across instances). Never fails the request. */
  private async touchSession(userId: string, familyId: string): Promise<void> {
    const now = Date.now();
    const last = this.touchedAt.get(familyId) ?? 0;
    if (now - last < JwtStrategy.TOUCH_INTERVAL_MS) return;
    this.touchedAt.set(familyId, now);
    if (this.touchedAt.size > 10_000) this.touchedAt.clear();
    try {
      const cutoff = new Date(now - JwtStrategy.TOUCH_INTERVAL_MS);
      await this.prisma.db.refreshToken.updateMany({
        where: {
          familyId,
          userId,
          revokedAt: null,
          OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: cutoff } }],
        },
        data: { lastUsedAt: new Date(now) },
      });
    } catch {
      // Activity tracking must never break authentication.
    }
  }
}

export { requireAccessSecret };
