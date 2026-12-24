import { create } from 'zustand';
import {
  resolveCachedBranch,
  type CachedSessionProfile,
} from '@/lib/offline/cached-session';

/**
 * Session state (client state only — server data lives in TanStack Query).
 * The access token is kept in memory only, never localStorage (plan §7).
 * Phase 1: set on login/register/refresh, cleared on logout.
 * Phase 14 follow-up: `cachedSession` marks the offline cached-profile
 * fallback (cold reload with no network) — tenant/branch come from the
 * non-sensitive cached profile, there is NO valid access token behind it,
 * and sync/API calls stay gated until revalidation clears the flag.
 */
interface SessionState {
  accessToken: string | null;
  tenantId: string | null;
  /** Selected branch id only — persisted for convenience; the API re-validates
   * branch assignment on every branch-scoped request (Phase 5). */
  branchId: string | null;
  /** True while rendering from the cached profile because refresh/me
   * failed on the network. Cleared by any real setSession (login/refresh). */
  cachedSession: boolean;
  setSession: (accessToken: string, tenantId: string) => void;
  setBranch: (branchId: string | null) => void;
  /** Enter cached-session mode from a validated cached profile. */
  activateCachedSession: (profile: CachedSessionProfile) => void;
  clearSession: () => void;
}

const BRANCH_KEY = 'shopmaster.branchId';

function persistBranch(branchId: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (branchId) window.localStorage.setItem(BRANCH_KEY, branchId);
    else window.localStorage.removeItem(BRANCH_KEY);
  } catch {
    // Storage blocked — selection still applies for this page load.
  }
}

export const useSessionStore = create<SessionState>((set, get) => ({
  accessToken: null,
  tenantId: null,
  cachedSession: false,
  branchId: typeof window !== 'undefined' ? window.localStorage.getItem(BRANCH_KEY) : null,
  setSession: (accessToken, tenantId) => {
    // A real (revalidated) session always ends cached-session mode.
    // Switching business invalidates the previous branch selection.
    if (get().tenantId && get().tenantId !== tenantId) {
      persistBranch(null);
      set({ accessToken, tenantId, branchId: null, cachedSession: false });
      return;
    }
    set({ accessToken, tenantId, cachedSession: false });
  },
  setBranch: (branchId) => {
    persistBranch(branchId);
    set({ branchId });
  },
  activateCachedSession: (profile) => {
    const branchId = resolveCachedBranch(profile, get().branchId);
    persistBranch(branchId);
    // Keep any in-memory token for the SAME tenant (warm offline case: it
    // may still be valid, but cachedSession=true keeps sync/API gated
    // until revalidation). A token for a different tenant is dropped so
    // it can never be paired with the cached tenant context.
    const keepToken = !get().tenantId || get().tenantId === profile.tenant.id;
    set({
      tenantId: profile.tenant.id,
      branchId,
      cachedSession: true,
      ...(keepToken ? {} : { accessToken: null }),
    });
  },
  clearSession: () => {
    persistBranch(null);
    set({ accessToken: null, tenantId: null, branchId: null, cachedSession: false });
  },
}));
