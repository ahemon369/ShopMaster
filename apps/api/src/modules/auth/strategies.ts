import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { loadEnv } from '@shopmaster/config';
import { ExtractJwt, Strategy as JwtStrategyBase } from 'passport-jwt';
import { Strategy as LocalStrategyBase } from 'passport-local';
import type { AccessTokenPayload, AuthenticatedUser } from '../../common/auth/auth.types';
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
  constructor() {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      algorithms: ['HS256'],
      secretOrKey: requireAccessSecret(),
    });
  }

  validate(payload: AccessTokenPayload): AuthenticatedUser {
    return {
      userId: payload.sub,
      tenantId: payload.tenantId,
      membershipId: payload.membershipId,
      role: payload.role,
      permissions: payload.permissions ?? [],
      isSuperAdmin: payload.isSuperAdmin ?? false,
    };
  }
}

export { requireAccessSecret };
