import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Permission } from '@shopmaster/shared';
import type { AuthenticatedUser } from './auth.types';

export const PERMISSIONS_KEY = 'requiredPermissions';

/** Require ALL listed permissions (enforced by PermissionsGuard after JwtAuthGuard). */
export const RequirePermissions = (...permissions: Permission[]) =>
  SetMetadata(PERMISSIONS_KEY, permissions);

/** Inject the authenticated principal (from the JWT) into a handler param. */
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthenticatedUser => {
    const request = ctx.switchToHttp().getRequest<{ user: AuthenticatedUser }>();
    return request.user;
  },
);
