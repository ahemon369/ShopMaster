import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import type { Permission } from '@shopmaster/shared';
import type { AuthenticatedUser } from './auth.types';
import { PERMISSIONS_KEY } from './decorators';

/** Verifies the Bearer access JWT (Passport 'jwt' strategy). */
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {}

/** Verifies email/password via Passport 'local' strategy (login only). */
@Injectable()
export class LocalAuthGuard extends AuthGuard('local') {}

/**
 * RBAC guard: runs after JwtAuthGuard and checks the permissions embedded
 * in the access token against @RequirePermissions(...) metadata.
 * Endpoints without the decorator only require authentication.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    // Phase 15 audit: merge class + handler permissions (union, all
    // required) instead of handler silently replacing class-level gates.
    const required = [
      ...(this.reflector.get<Permission[] | undefined>(PERMISSIONS_KEY, context.getClass()) ?? []),
      ...(this.reflector.get<Permission[] | undefined>(PERMISSIONS_KEY, context.getHandler()) ??
        []),
    ];
    if (!required || required.length === 0) return true;
    const request = context.switchToHttp().getRequest<{ user?: AuthenticatedUser }>();
    const granted = new Set(request.user?.permissions ?? []);
    const missing = required.filter((p) => !granted.has(p));
    if (missing.length > 0) {
      throw new ForbiddenException(`Missing permission: ${missing.join(', ')}`);
    }
    return true;
  }
}

/** Platform Super Admin only (isSuperAdmin claim from User.isPlatformAdmin).
 * Runs after JwtAuthGuard. No tenant role — not even OWNER — passes. */
@Injectable()
export class SuperAdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{ user?: AuthenticatedUser }>();
    if (!request.user?.isSuperAdmin) {
      throw new ForbiddenException('Super Admin access required');
    }
    return true;
  }
}

/** Like JwtAuthGuard but allows anonymous requests (user = null). Used by
 * accept-invitation, where an existing user may be signed in or may prove
 * identity with their password instead. */
@Injectable()
export class OptionalJwtAuthGuard extends AuthGuard('jwt') {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handleRequest<TUser = any>(_err: unknown, user: TUser): TUser | null {
    return user ?? null;
  }
}
