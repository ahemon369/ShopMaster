/**
 * Phase 15 tiny in-process TTL cache for public reference data
 * (business types, subscription plans). These endpoints previously ran
 * seed/upsert writes on EVERY unauthenticated request. Values are
 * identical for all tenants, so there is no cross-tenant leakage risk;
 * tenant-scoped data (dashboard/reports) is deliberately NOT cached —
 * correctness over speed at this scale (see docs/SECURITY_REVIEW.md).
 * Plan edits invalidate via invalidateTtlCache('plans').
 */
type Entry = { value: unknown; expiresAt: number };
const store = new Map<string, Entry>();

export async function ttlCached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const hit = store.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.value as T;
  const value = await load();
  store.set(key, { value, expiresAt: Date.now() + ttlMs });
  return value;
}

export function invalidateTtlCache(key: string): void {
  store.delete(key);
}
