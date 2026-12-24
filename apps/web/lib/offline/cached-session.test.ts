import { describe, expect, it } from 'vitest';
import {
  CACHED_SESSION_KEY,
  cachedProfileToMe,
  clearCachedSession,
  decideSessionFallback,
  isNetworkLikeError,
  loadCachedSession,
  resolveCachedBranch,
  saveCachedSession,
  toCachedSessionProfile,
  updateCachedSessionSelectedBranch,
  type MeLike,
  type SessionStorageLike,
} from './cached-session';

function fakeStorage(): SessionStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

const me: MeLike = {
  user: {
    id: 'user-1',
    email: 'cashier@shop.example',
    fullName: 'Cashier One',
    emailVerified: true,
    isSuperAdmin: false,
  },
  tenant: {
    id: 'tenant-1',
    name: 'Dhaka Grocery',
    slug: 'dhaka-grocery',
    shopType: 'GROCERY',
    status: 'ACTIVE',
    businessType: { code: 'grocery', name: 'Grocery' },
    logoUrl: null,
  },
  role: 'CASHIER',
  permissions: ['sales.create', 'pos.view'],
  branches: [
    { id: 'branch-main', name: 'Main', code: 'MAIN', isMain: true },
    { id: 'branch-2', name: 'Uttara', code: 'UTT', isMain: false },
  ],
};

describe('cached session profile', () => {
  it('saves and loads the non-sensitive profile with selected branch', () => {
    const storage = fakeStorage();
    saveCachedSession(toCachedSessionProfile(me, 'branch-2', 1_700_000_000_000), storage);
    const loaded = loadCachedSession(storage);
    expect(loaded).toMatchObject({
      version: 1,
      user: { id: 'user-1', email: 'cashier@shop.example', fullName: 'Cashier One' },
      tenant: { id: 'tenant-1', name: 'Dhaka Grocery' },
      role: 'CASHIER',
      permissions: ['sales.create', 'pos.view'],
      selectedBranchId: 'branch-2',
      cachedAt: 1_700_000_000_000,
    });
    expect(loaded?.branches).toHaveLength(2);
  });

  it('never persists tokens, passwords or phone even if present on the response', () => {
    const storage = fakeStorage();
    const dirty = {
      ...me,
      accessToken: 'secret-access-token',
      user: { ...me.user, phone: '01700000000', password: 'hunter2' },
    } as unknown as MeLike;
    saveCachedSession(toCachedSessionProfile(dirty, null), storage);
    const raw = storage.map.get(CACHED_SESSION_KEY) ?? '';
    expect(raw).not.toContain('secret-access-token');
    expect(raw).not.toContain('hunter2');
    expect(raw).not.toContain('01700000000');
    expect(raw.toLowerCase()).not.toContain('token');
    expect(raw.toLowerCase()).not.toContain('password');
  });

  it('drops a selected branch that is not one of the user branches', () => {
    expect(toCachedSessionProfile(me, 'branch-from-other-tenant').selectedBranchId).toBeNull();
    expect(toCachedSessionProfile(me, null).selectedBranchId).toBeNull();
  });

  it('loads corrupt, foreign or wrong-version data as no cache', () => {
    const storage = fakeStorage();
    expect(loadCachedSession(storage)).toBeNull();
    storage.setItem(CACHED_SESSION_KEY, '{not json');
    expect(loadCachedSession(storage)).toBeNull();
    storage.setItem(CACHED_SESSION_KEY, JSON.stringify({ version: 2, user: me.user }));
    expect(loadCachedSession(storage)).toBeNull();
    storage.setItem(
      CACHED_SESSION_KEY,
      JSON.stringify({ ...toCachedSessionProfile(me, null), permissions: 'sales.create' }),
    );
    expect(loadCachedSession(storage)).toBeNull();
    storage.setItem(
      CACHED_SESSION_KEY,
      JSON.stringify({ ...toCachedSessionProfile(me, null), branches: [{ id: 42 }] }),
    );
    expect(loadCachedSession(storage)).toBeNull();
    expect(loadCachedSession(null)).toBeNull();
  });

  it('clear removes only the cached profile, leaving other keys untouched', () => {
    const storage = fakeStorage();
    saveCachedSession(toCachedSessionProfile(me, 'branch-main'), storage);
    storage.setItem('shopmaster.theme', 'dark');
    clearCachedSession(storage);
    expect(loadCachedSession(storage)).toBeNull();
    expect(storage.map.get('shopmaster.theme')).toBe('dark');
    // Clearing with no storage / no cache is a no-op, never a throw.
    expect(() => clearCachedSession(null)).not.toThrow();
    expect(() => clearCachedSession(storage)).not.toThrow();
  });

  it('updates the selected branch only for the same tenant', () => {
    const storage = fakeStorage();
    saveCachedSession(toCachedSessionProfile(me, 'branch-main'), storage);
    updateCachedSessionSelectedBranch('branch-2', 'tenant-1', storage);
    expect(loadCachedSession(storage)?.selectedBranchId).toBe('branch-2');
    updateCachedSessionSelectedBranch('branch-main', 'tenant-other', storage);
    expect(loadCachedSession(storage)?.selectedBranchId).toBe('branch-2');
    updateCachedSessionSelectedBranch('nope', 'tenant-1', storage);
    expect(loadCachedSession(storage)?.selectedBranchId).toBeNull();
  });

  it('shapes back into a me-like object for shell/POS rendering', () => {
    const shaped = cachedProfileToMe(toCachedSessionProfile(me, 'branch-2'));
    expect(shaped.user).toMatchObject({ id: 'user-1', phone: null, emailVerifiedAt: null });
    expect(shaped.tenant.id).toBe('tenant-1');
    expect(shaped.branches.map((b) => b.id)).toEqual(['branch-main', 'branch-2']);
  });

  it('resolves the branch to restore: live selection wins, then cached, then null', () => {
    const profile = toCachedSessionProfile(me, 'branch-2');
    expect(resolveCachedBranch(profile, 'branch-main')).toBe('branch-main');
    expect(resolveCachedBranch(profile, 'stale-branch')).toBe('branch-2');
    expect(resolveCachedBranch(profile, null)).toBe('branch-2');
    expect(resolveCachedBranch(toCachedSessionProfile(me, null), null)).toBeNull();
  });
});

describe('session fallback decision', () => {
  const profile = toCachedSessionProfile(me, 'branch-main');
  const apiError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

  it('uses the cached profile on network failure when a cache exists', () => {
    expect(decideSessionFallback(new TypeError('Failed to fetch'), profile)).toBe('use-cached');
    expect(decideSessionFallback(apiError(502), profile)).toBe('use-cached');
    expect(decideSessionFallback(apiError(503), profile)).toBe('use-cached');
    expect(decideSessionFallback(apiError(504), profile)).toBe('use-cached');
  });

  it('goes to login on 401/403/other HTTP answers, cache or not', () => {
    expect(decideSessionFallback(apiError(401), profile)).toBe('login');
    expect(decideSessionFallback(apiError(403), profile)).toBe('login');
    expect(decideSessionFallback(apiError(500), profile)).toBe('login');
    expect(decideSessionFallback(apiError(404), profile)).toBe('login');
  });

  it('goes to login on network failure when there is no cache', () => {
    expect(decideSessionFallback(new TypeError('Failed to fetch'), null)).toBe('login');
    expect(decideSessionFallback(apiError(503), null)).toBe('login');
  });

  it('classifies network-like errors structurally', () => {
    expect(isNetworkLikeError(new TypeError('offline'))).toBe(true);
    expect(isNetworkLikeError('boom')).toBe(true);
    expect(isNetworkLikeError(apiError(401))).toBe(false);
    expect(isNetworkLikeError(apiError(503))).toBe(true);
  });
});
