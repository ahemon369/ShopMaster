import { env } from '../env';
import {
  getDeviceId,
  getOfflineDb,
  listOutbox,
  updateOutboxEntry,
  type ShopMasterOfflineDb,
} from './db';
import type { OutboxEntry, SyncRequestReturn, SyncRequestSale, SyncResult } from './types';

export const POS_SYNC_TAG = 'shopmaster-pos-sync';
export const SYNC_BATCH_SIZE = 50;

/**
 * Exponential backoff with jitter, capped at 60s. Pure + injectable random
 * so it is unit-testable. attempts=0 → ~0.5–1s, 1 → 1–2s, … 6+ → 30–60s.
 */
export function nextRetryDelay(attempts: number, random: () => number = Math.random): number {
  const exponent = Math.min(Math.max(attempts, 0), 6);
  const ceiling = Math.min(1000 * 2 ** exponent, 60_000);
  return Math.round(ceiling / 2 + random() * (ceiling / 2));
}

export interface SyncSummary {
  attempted: number;
  synced: number;
  duplicates: number;
  conflicts: number;
  rejected: number;
  /** Set when the request never reached / failed at the server. */
  networkError?: string;
  authError?: string;
  skipped?: boolean;
}

export interface SyncOutboxOptions {
  tenantId: string;
  branchId?: string;
  /** Current access token (memory only — never persisted). */
  getToken: () => string | null;
  /**
   * Refresh the session once (existing httpOnly-cookie flow). Return the new
   * token, or null/undefined to re-read via getToken / signal failure.
   */
  refreshToken: () => Promise<string | null | undefined>;
  fetchFn?: typeof fetch;
  apiUrl?: string;
  database?: ShopMasterOfflineDb;
  /**
   * Restrict to specific entries (per-entry retry / force-sync). CONFLICT
   * entries are only sent when explicitly named here; bulk sync sends
   * PENDING + FAILED (retryable) for the current tenant only.
   */
  onlyKeys?: string[];
}

const inFlight = new Map<string, Promise<SyncSummary>>();

export function syncOutbox(options: SyncOutboxOptions): Promise<SyncSummary> {
  const existing = inFlight.get(options.tenantId);
  if (existing && !options.onlyKeys?.length) return existing;
  const run = runSync(options).finally(() => {
    if (inFlight.get(options.tenantId) === run) inFlight.delete(options.tenantId);
  });
  if (!options.onlyKeys?.length) inFlight.set(options.tenantId, run);
  return run;
}

async function eligibleEntries(options: SyncOutboxOptions): Promise<OutboxEntry[]> {
  const database = options.database ?? getOfflineDb();
  const rows = await listOutbox(
    { tenantId: options.tenantId, branchId: options.branchId },
    database,
  );
  if (options.onlyKeys?.length) {
    const wanted = new Set(options.onlyKeys);
    return rows.filter(
      (r) =>
        wanted.has(r.idempotencyKey) &&
        (r.status === 'PENDING' || r.status === 'FAILED' || r.status === 'CONFLICT'),
    );
  }
  return rows.filter((r) => r.status === 'PENDING' || r.status === 'FAILED');
}

async function runSync(options: SyncOutboxOptions): Promise<SyncSummary> {
  const database = options.database ?? getOfflineDb();
  const fetchFn = options.fetchFn ?? fetch;
  const apiUrl = (options.apiUrl ?? env.NEXT_PUBLIC_API_URL).replace(/\/$/, '');
  const summary: SyncSummary = {
    attempted: 0,
    synced: 0,
    duplicates: 0,
    conflicts: 0,
    rejected: 0,
  };

  const queue = await eligibleEntries(options);
  if (queue.length === 0) return summary;

  // Cached-session guard: sync only when online with a refreshed token.
  // Offline, or with no token and a failed refresh (cold reload before
  // revalidation), leave every entry exactly as-is — no SYNCING flips, no
  // burned attempts — and report skipped so callers can say "waiting".
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    summary.skipped = true;
    summary.networkError = 'You are offline';
    return summary;
  }
  let token = options.getToken();
  if (!token) {
    try {
      token = (await options.refreshToken()) ?? options.getToken();
    } catch {
      token = options.getToken();
    }
    if (!token) {
      summary.skipped = true;
      summary.authError = 'Session not revalidated yet — sales will sync after reconnect';
      return summary;
    }
  }

  const deviceId = await getDeviceId(database);

  for (let offset = 0; offset < queue.length; offset += SYNC_BATCH_SIZE) {
    const batch = queue.slice(offset, offset + SYNC_BATCH_SIZE);
    for (const entry of batch) {
      await updateOutboxEntry(entry.idempotencyKey, { status: 'SYNCING' }, database);
    }
    summary.attempted += batch.length;

    const sales: SyncRequestSale[] = batch
      .filter((e) => e.kind !== 'RETURN')
      .map((entry) => ({
        idempotencyKey: entry.idempotencyKey,
        clientCreatedAt: entry.clientCreatedAt,
        ...(entry.supersedesKey ? { supersedesKey: entry.supersedesKey } : {}),
        ...(entry.forceOversell
          ? { forceOversell: true, forceReason: entry.forceReason }
          : {}),
        sale: entry.payload,
      }));
    const returns: SyncRequestReturn[] = batch
      .filter((e) => e.kind === 'RETURN' && e.returnPayload)
      .map((entry) => ({
        idempotencyKey: entry.idempotencyKey,
        clientCreatedAt: entry.clientCreatedAt,
        ...(entry.supersedesKey ? { supersedesKey: entry.supersedesKey } : {}),
        return: {
          ...entry.returnPayload!,
          items: entry.returnPayload!.items.map(({ productName: _n, ...i }) => i),
        },
      }));

    const post = (token: string | null) =>
      fetchFn(`${apiUrl}/sales/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        credentials: 'include',
        body: JSON.stringify({ deviceId, sales, returns }),
      });

    let response: Response;
    try {
      response = await post(token);
      if (response.status === 401) {
        // Access token expired while offline: refresh once, retry once.
        let refreshed: string | null | undefined;
        try {
          refreshed = await options.refreshToken();
        } catch {
          refreshed = null;
        }
        token = refreshed ?? options.getToken();
        if (!token) {
          await revertBatch(batch, database, 'Session expired — login again to sync', false);
          summary.authError = 'Session expired — login again to sync';
          return summary;
        }
        response = await post(token);
        if (response.status === 401) {
          await revertBatch(batch, database, 'Session expired — login again to sync', false);
          summary.authError = 'Session expired — login again to sync';
          return summary;
        }
      }
    } catch (err) {
      // Network failure: nothing was confirmed by the server. Back to
      // PENDING with attempts+1; the idempotency key makes retry safe.
      const message = err instanceof Error ? err.message : 'Network error';
      await revertBatch(batch, database, message, true);
      summary.networkError = message;
      return summary;
    }

    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as {
        error?: { message?: string; code?: string };
        message?: string;
      } | null;
      const message =
        body?.error?.message || body?.message || `Sync failed (${response.status})`;
      if (response.status >= 500) {
        await revertBatch(batch, database, message, true);
        summary.networkError = message;
      } else {
        // Whole-request rejection (e.g. force-oversell without permission,
        // suspended subscription): mark FAILED so the cashier sees why.
        // FAILED entries stay retryable — manual retry always available.
        for (const entry of batch) {
          await updateOutboxEntry(
            entry.idempotencyKey,
            {
              status: 'FAILED',
              attempts: entry.attempts + 1,
              lastError: message,
              errorCode: body?.error?.code ?? `HTTP_${response.status}`,
              forceOversell: false,
              forceReason: undefined,
            },
            database,
          );
        }
        summary.rejected += batch.length;
      }
      return summary;
    }

    const body = (await response.json().catch(() => null)) as {
      results?: SyncResult[];
    } | null;
    const results = new Map((body?.results ?? []).map((r) => [r.idempotencyKey, r]));

    for (const entry of batch) {
      const result = results.get(entry.idempotencyKey);
      if (!result) {
        await updateOutboxEntry(
          entry.idempotencyKey,
          {
            status: 'PENDING',
            attempts: entry.attempts + 1,
            lastError: 'No result returned by server — will retry',
          },
          database,
        );
        continue;
      }
      await applyResult(entry, result, database, summary);
    }
  }
  return summary;
}

async function revertBatch(
  batch: OutboxEntry[],
  database: ShopMasterOfflineDb,
  message: string,
  countAttempt: boolean,
): Promise<void> {
  for (const entry of batch) {
    await updateOutboxEntry(
      entry.idempotencyKey,
      {
        status: 'PENDING',
        attempts: countAttempt ? entry.attempts + 1 : entry.attempts,
        lastError: message,
      },
      database,
    );
  }
}

async function applyResult(
  entry: OutboxEntry,
  result: SyncResult,
  database: ShopMasterOfflineDb,
  summary: SyncSummary,
): Promise<void> {
  const attempts = entry.attempts + 1;
  switch (result.status) {
    case 'SYNCED':
    case 'DUPLICATE':
      // DUPLICATE = server already had this idempotency key (e.g. the
      // original online POST actually landed). Same end state: SYNCED.
      await updateOutboxEntry(
        entry.idempotencyKey,
        {
          status: 'SYNCED',
          attempts,
          serverSaleId: result.saleId ?? undefined,
          serverReturnId: result.returnId ?? undefined,
          invoiceNo: result.invoiceNo ?? undefined,
          lastError: undefined,
          errorCode: undefined,
          conflictDetails: undefined,
          forceOversell: false,
          forceReason: undefined,
          syncedAt: Date.now(),
        },
        database,
      );
      if (result.status === 'DUPLICATE') summary.duplicates += 1;
      else summary.synced += 1;
      break;
    case 'CONFLICT':
      await updateOutboxEntry(
        entry.idempotencyKey,
        {
          status: 'CONFLICT',
          attempts,
          conflictDetails: result.conflictDetails ?? [],
          errorCode: result.errorCode ?? undefined,
          lastError: result.message ?? 'Stock conflict — review quantities',
          forceOversell: false,
          forceReason: undefined,
        },
        database,
      );
      summary.conflicts += 1;
      break;
    case 'REJECTED':
      await updateOutboxEntry(
        entry.idempotencyKey,
        {
          status: 'FAILED',
          attempts,
          errorCode: result.errorCode ?? undefined,
          lastError: result.message ?? 'Rejected by server',
          conflictDetails: result.conflictDetails,
          forceOversell: false,
          forceReason: undefined,
        },
        database,
      );
      summary.rejected += 1;
      break;
  }
}
