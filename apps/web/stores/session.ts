import { create } from 'zustand';

/**
 * Session state (client state only — server data lives in TanStack Query).
 * The access token is kept in memory only, never localStorage (plan §7).
 * Phase 1: set on login/register/refresh, cleared on logout.
 */
interface SessionState {
  accessToken: string | null;
  tenantId: string | null;
  setSession: (accessToken: string, tenantId: string) => void;
  clearSession: () => void;
}

export const useSessionStore = create<SessionState>((set) => ({
  accessToken: null,
  tenantId: null,
  setSession: (accessToken, tenantId) => set({ accessToken, tenantId }),
  clearSession: () => set({ accessToken: null, tenantId: null }),
}));
