/**
 * Phase 14 follow-up — cached-session fallback for cold offline reloads.
 *
 * The access token lives in memory only and the service worker never caches
 * API/auth traffic, so a full page reload while offline used to die at the
 * refresh gate and bounce to /login even though the POS catalog + outbox
 * were safely on-device. To fix that we persist the last known
 * NON-SENSITIVE session profile (who/which shop/role/branches — display
 * data only) in localStorage whenever /auth/me succeeds. If the refresh /
 * me fetch then fails because of the network (not a 401), the shell + POS
 * render from this profile in a clearly-bannered "Offline — cached
 * session" mode; sales queue in the Dexie outbox as usual. On reconnect
 * the session is revalidated through the existing refresh flow and this
 * cache is replaced by the fresh /auth/me response; a 401 on revalidation
 * clears the cache and redirects to /login (the outbox is never touched).
 *
 * NEVER stored here: access tokens, refresh tokens, passwords, phone
 * numbers. `toCachedSessionProfile` picks fields explicitly so extra
 * fields on the API response cannot leak into localStorage.
 *
 * This module is pure/injectable (storage is a parameter) so the
 * save/load/clear + fallback decision are unit-testable without a DOM.
 */

export const CACHED_SESSION_KEY = 'shopmaster.cachedSession';
/** Window event the shell banner's "Retry connection" button dispatches. */
export const REVALIDATE_SESSION_EVENT = 'shopmaster:revalidate-session';

export interface CachedBranch {
  id: string;
  name: string;
  code: string;
  isMain: boolean;
}

export interface CachedSessionProfile {
  version: 1;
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
  permissions: string[];
  branches: CachedBranch[];
  /** Branch selected in the shell when last saved (null = all branches). */
  selectedBranchId: string | null;
  cachedAt: number;
}

/** Structural subset of MeResponse (lib/api.ts) this module needs. */
export interface MeLike {
  user: {
    id: string;
    email: string;
    fullName: string;
    emailVerified: boolean;
    isSuperAdmin: boolean;
  };
  tenant: CachedSessionProfile['tenant'];
  role: string;
  permissions: string[];
  branches: CachedBranch[];
}

export interface SessionStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

function defaultStorage(): SessionStorageLike | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null; // storage blocked (private mode etc.) — fallback just won't exist
  }
}

/**
 * Build the persistable profile from a /auth/me response, picking fields
 * explicitly (tokens/passwords/phone can never ride along). A selected
 * branch that is not one of the user's branches is dropped to null.
 */
export function toCachedSessionProfile(
  me: MeLike,
  selectedBranchId: string | null,
  now: number = Date.now(),
): CachedSessionProfile {
  return {
    version: 1,
    user: {
      id: me.user.id,
      email: me.user.email,
      fullName: me.user.fullName,
      emailVerified: me.user.emailVerified,
      isSuperAdmin: me.user.isSuperAdmin,
    },
    tenant: {
      id: me.tenant.id,
      name: me.tenant.name,
      slug: me.tenant.slug,
      shopType: me.tenant.shopType,
      status: me.tenant.status,
      businessType: me.tenant.businessType
        ? { code: me.tenant.businessType.code, name: me.tenant.businessType.name }
        : null,
      logoUrl: me.tenant.logoUrl,
    },
    role: me.role,
    permissions: [...me.permissions],
    branches: me.branches.map((b) => ({
      id: b.id,
      name: b.name,
      code: b.code,
      isMain: b.isMain,
    })),
    selectedBranchId:
      selectedBranchId && me.branches.some((b) => b.id === selectedBranchId)
        ? selectedBranchId
        : null,
    cachedAt: now,
  };
}

/** Shape the cached profile back into a MeResponse-like object for the shell/POS. */
export function cachedProfileToMe(profile: CachedSessionProfile): MeLike & {
  user: MeLike['user'] & { phone: null; emailVerifiedAt: null };
} {
  return {
    user: { ...profile.user, phone: null, emailVerifiedAt: null },
    tenant: profile.tenant,
    role: profile.role,
    permissions: profile.permissions,
    branches: profile.branches,
  };
}

export function saveCachedSession(
  profile: CachedSessionProfile,
  storage: SessionStorageLike | null = defaultStorage(),
): void {
  try {
    storage?.setItem(CACHED_SESSION_KEY, JSON.stringify(profile));
  } catch {
    // Quota/blocked storage must never break the online session.
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null;
const isString = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

function parseProfile(raw: unknown): CachedSessionProfile | null {
  if (!isRecord(raw) || raw.version !== 1) return null;
  const { user, tenant, role, permissions, branches, selectedBranchId, cachedAt } = raw;
  if (!isRecord(user) || !isString(user.id) || !isString(user.email) || !isString(user.fullName)) {
    return null;
  }
  if (!isRecord(tenant) || !isString(tenant.id) || !isString(tenant.name)) return null;
  if (!isString(role)) return null;
  if (!Array.isArray(permissions) || !permissions.every((p) => typeof p === 'string')) return null;
  if (
    !Array.isArray(branches) ||
    !branches.every(
      (b) =>
        isRecord(b) &&
        isString(b.id) &&
        typeof b.name === 'string' &&
        typeof b.code === 'string' &&
        typeof b.isMain === 'boolean',
    )
  ) {
    return null;
  }
  if (selectedBranchId !== null && !isString(selectedBranchId)) return null;
  const businessType =
    isRecord(tenant.businessType) &&
    typeof tenant.businessType.code === 'string' &&
    typeof tenant.businessType.name === 'string'
      ? { code: tenant.businessType.code, name: tenant.businessType.name }
      : null;
  return {
    version: 1,
    user: {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      emailVerified: user.emailVerified === true,
      isSuperAdmin: user.isSuperAdmin === true,
    },
    tenant: {
      id: tenant.id,
      name: tenant.name,
      slug: typeof tenant.slug === 'string' ? tenant.slug : '',
      shopType: typeof tenant.shopType === 'string' ? tenant.shopType : '',
      status: typeof tenant.status === 'string' ? tenant.status : '',
      businessType,
      logoUrl: typeof tenant.logoUrl === 'string' ? tenant.logoUrl : null,
    },
    role,
    permissions: [...(permissions as string[])],
    branches: (branches as CachedBranch[]).map((b) => ({ ...b })),
    selectedBranchId:
      selectedBranchId && (branches as CachedBranch[]).some((b) => b.id === selectedBranchId)
        ? selectedBranchId
        : null,
    cachedAt: typeof cachedAt === 'number' ? cachedAt : 0,
  };
}

/** Load + validate the cached profile; corrupt/foreign data reads as "no cache". */
export function loadCachedSession(
  storage: SessionStorageLike | null = defaultStorage(),
): CachedSessionProfile | null {
  try {
    const raw = storage?.getItem(CACHED_SESSION_KEY);
    if (!raw) return null;
    return parseProfile(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

/**
 * Clear ONLY the cached profile (explicit logout / definitive 401).
 * The Dexie outbox/snapshot and every other key are deliberately untouched:
 * unsynced offline sales survive logout and sync after the next sign-in.
 */
export function clearCachedSession(
  storage: SessionStorageLike | null = defaultStorage(),
): void {
  try {
    storage?.removeItem(CACHED_SESSION_KEY);
  } catch {
    // Nothing sensible to do if storage is blocked.
  }
}

/** Keep the cached selected branch fresh when the cashier switches branch. */
export function updateCachedSessionSelectedBranch(
  branchId: string | null,
  tenantId: string,
  storage: SessionStorageLike | null = defaultStorage(),
): void {
  const profile = loadCachedSession(storage);
  if (!profile || profile.tenant.id !== tenantId) return;
  saveCachedSession(
    {
      ...profile,
      selectedBranchId:
        branchId && profile.branches.some((b) => b.id === branchId) ? branchId : null,
    },
    storage,
  );
}

/**
 * Branch to restore in cached mode: the live shell selection wins when it
 * is still one of the cached branches (it is the most recent choice),
 * otherwise the branch saved with the profile, otherwise null (POS then
 * defaults to the main branch from the cached branch list).
 */
export function resolveCachedBranch(
  profile: CachedSessionProfile,
  storedBranchId: string | null,
): string | null {
  if (storedBranchId && profile.branches.some((b) => b.id === storedBranchId)) {
    return storedBranchId;
  }
  return profile.selectedBranchId;
}

/** HTTP status carried by ApiError (lib/api.ts); fetch network failures have none. */
export function errorStatus(error: unknown): number | null {
  if (isRecord(error) && typeof error.status === 'number') return error.status;
  return null;
}

/**
 * Network-like failure: the request never got a definitive answer from the
 * API — fetch rejected (offline/DNS/CORS) or a gateway 502/503/504 (same
 * rule the POS checkout uses to queue a sale instead of losing it).
 * A real API answer (401/403/500/…) is NOT network-like.
 */
export function isNetworkLikeError(error: unknown): boolean {
  const status = errorStatus(error);
  return status === null || status === 502 || status === 503 || status === 504;
}

export type SessionFallbackDecision = 'use-cached' | 'login';

/**
 * Pure fallback decision for a failed refresh / me fetch:
 * network-like failure + a cached profile → render from cache;
 * anything else (401/403/other HTTP, or no cache) → login, as before.
 */
export function decideSessionFallback(
  error: unknown,
  cached: CachedSessionProfile | null,
): SessionFallbackDecision {
  return cached && isNetworkLikeError(error) ? 'use-cached' : 'login';
}
