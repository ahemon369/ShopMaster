import { create } from 'zustand';

/**
 * Session state (client state only — server data lives in TanStack Query).
 * The access token is kept in memory only, never localStorage (plan §7).
 * Phase 1: set on login/register/refresh, cleared on logout.
 */
interface SessionState {
  accessToken: string | null;
  tenantId: string | null;
  /** Selected branch id only — persisted for convenience; the API re-validates
   * branch assignment on every branch-scoped request (Phase 5). */
  branchId: string | null;
  setSession: (accessToken: string, tenantId: string) => void;
  setBranch: (branchId: string | null) => void;
  clearSession: () => void;
}

const BRANCH_KEY = 'shopmaster.branchId';

export const useSessionStore = create<SessionState>((set, get) => ({
  accessToken: null,
  tenantId: null,
  branchId: typeof window !== 'undefined' ? window.localStorage.getItem(BRANCH_KEY) : null,
  setSession: (accessToken, tenantId) => {
    // Switching business invalidates the previous branch selection.
    if (get().tenantId && get().tenantId !== tenantId) {
      if (typeof window !== 'undefined') window.localStorage.removeItem(BRANCH_KEY);
      set({ accessToken, tenantId, branchId: null });
      return;
    }
    set({ accessToken, tenantId });
  },
  setBranch: (branchId) => {
    if (typeof window !== 'undefined') {
      if (branchId) window.localStorage.setItem(BRANCH_KEY, branchId);
      else window.localStorage.removeItem(BRANCH_KEY);
    }
    set({ branchId });
  },
  clearSession: () => set({ accessToken: null, tenantId: null, branchId: null }),
}));
