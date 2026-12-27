import type { Permission } from '@shopmaster/shared';

/** Claims embedded in the short-lived access JWT. */
export interface AccessTokenPayload {
  sub: string; // userId
  tenantId: string;
  membershipId: string;
  role: string;
  permissions: Permission[];
  /** Platform Super Admin (User.isPlatformAdmin). Never tenant-grantable. */
  isSuperAdmin: boolean;
  /** Refresh-token family id — session activity (lastUsedAt) tracking. */
  sid?: string;
}

/**
 * Authenticated principal attached to the request by JwtAuthGuard.
 * tenantId ALWAYS comes from the verified JWT — never from client input.
 */
export interface AuthenticatedUser {
  userId: string;
  tenantId: string;
  membershipId: string;
  role: string;
  permissions: Permission[];
  isSuperAdmin: boolean;
  sessionFamilyId?: string;
}
