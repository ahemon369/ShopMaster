import Dexie, { type Table } from 'dexie';
import type {
  MetaRecord,
  OfflineReturnPayload,
  OfflineSalePayload,
  OutboxEntry,
  OutboxStatus,
  PosSnapshot,
  SnapshotProduct,
  SnapshotRecord,
} from './types';

export type {
  ConflictDetail,
  OfflineReturnPayload,
  OfflineSalePayload,
  OutboxEntry,
  OutboxStatus,
  PosSnapshot,
  SnapshotCustomer,
  SnapshotProduct,
  SnapshotRecord,
  SnapshotVariant,
} from './types';

/**
 * Offline POS local store (IndexedDB via Dexie), Phase 14.
 *
 * Tables:
 *  - snapshots: one catalog/customer snapshot per `${tenantId}:${branchId}`
 *  - outbox:    queued offline sales, PK = idempotencyKey (client UUID)
 *  - meta:      small key/value (deviceId)
 *
 * Safety rules enforced here:
 *  - NEVER store tokens/passwords in IndexedDB (auth is memory + cookie).
 *  - NEVER delete PENDING/CONFLICT/FAILED entries. The only removal is
 *    pruneSynced() for SYNCED entries older than 7 days. Discarding marks
 *    DISCARDED with a mandatory reason and keeps the row as an audit log.
 *  - Entries are tenant-scoped: logout / business switch keeps other
 *    tenants' pending sales untouched (the UI warns about them).
 *
 * Migration: the Phase 0 stub (v1) had outbox PK `id`. Dexie cannot change
 * a primary key in place, so v2 creates `outboxV2` (PK idempotencyKey) and
 * copies any legacy rows across as PENDING, then v3 drops the old table.
 * `db.outbox` is aliased to the physical `outboxV2` table.
 */
interface LegacyOutboxEntry {
  id: string;
  kind: string;
  payload: unknown;
  createdAt: number;
  attempts: number;
  lastError?: string;
}

export class ShopMasterOfflineDb extends Dexie {
  outboxV2!: Table<OutboxEntry, string>;
  /** Alias for the physical outboxV2 table (see migration note above). */
  outbox: Table<OutboxEntry, string>;
  snapshots!: Table<SnapshotRecord, string>;
  meta!: Table<MetaRecord, string>;

  constructor(name = 'shopmaster-offline') {
    super(name);
    // Phase 0 stub schema — kept so existing databases upgrade cleanly.
    this.version(1).stores({
      outbox: 'id, kind, createdAt',
    });
    this.version(2)
      .stores({
        outboxV2:
          'idempotencyKey, tenantId, branchId, status, createdAt, [tenantId+status], [tenantId+branchId]',
        snapshots: 'key, tenantId, branchId, cachedAt',
        meta: 'key',
      })
      .upgrade(async (tx) => {
        const legacy = (await tx.table('outbox').toArray()) as LegacyOutboxEntry[];
        for (const old of legacy) {
          await tx.table('outboxV2').put({
            idempotencyKey: old.id,
            tenantId: '',
            branchId: '',
            userId: '',
            deviceId: '',
            payload: old.payload as OfflineSalePayload,
            clientCreatedAt: new Date(old.createdAt).toISOString(),
            status: 'PENDING',
            attempts: old.attempts ?? 0,
            lastError: old.lastError,
            createdAt: old.createdAt,
            updatedAt: old.createdAt,
            itemSummary: 'Legacy queued entry',
          } satisfies OutboxEntry);
        }
      });
    this.version(3).stores({
      outbox: null,
    });
    this.outbox = this.table('outboxV2');
  }
}

let db: ShopMasterOfflineDb | undefined;

/** Lazily created so importing this module never touches IndexedDB during SSR. */
export function getOfflineDb(): ShopMasterOfflineDb {
  db ??= new ShopMasterOfflineDb();
  return db;
}

/** Test helper: isolated database instance. */
export function createOfflineDb(name: string): ShopMasterOfflineDb {
  return new ShopMasterOfflineDb(name);
}

export function newUuid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `pos-${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random()
    .toString(36)
    .slice(2)}`;
}

// --------------------------------------------------------------------- meta

const DEVICE_ID_KEY = 'deviceId';

/** Stable per-device UUID, persisted in meta (not a credential). */
export async function getDeviceId(database: ShopMasterOfflineDb = getOfflineDb()): Promise<string> {
  const existing = await database.meta.get(DEVICE_ID_KEY);
  if (existing?.value) return existing.value;
  const deviceId = newUuid();
  await database.meta.put({ key: DEVICE_ID_KEY, value: deviceId });
  return deviceId;
}

// ----------------------------------------------------------------- snapshot

export const snapshotKey = (tenantId: string, branchId: string) => `${tenantId}:${branchId}`;

export async function saveSnapshot(
  input: { tenantId: string; branchId: string; userId: string; data: PosSnapshot },
  database: ShopMasterOfflineDb = getOfflineDb(),
): Promise<SnapshotRecord> {
  const record: SnapshotRecord = {
    key: snapshotKey(input.tenantId, input.branchId),
    tenantId: input.tenantId,
    branchId: input.branchId,
    userId: input.userId,
    data: input.data,
    cachedAt: Date.now(),
    snapshotVersion: input.data.snapshotVersion,
  };
  await database.snapshots.put(record);
  return record;
}

export async function loadSnapshot(
  tenantId: string,
  branchId: string,
  database: ShopMasterOfflineDb = getOfflineDb(),
): Promise<SnapshotRecord | undefined> {
  return database.snapshots.get(snapshotKey(tenantId, branchId));
}

/**
 * Local catalog search over a snapshot. Exact barcode/SKU (product or
 * variant) matches come first — barcode scanners type the code + Enter —
 * then name/SKU/barcode/generic substring matches.
 */
export function searchSnapshotProducts(
  products: SnapshotProduct[],
  query: string,
  limit = 20,
): { product: SnapshotProduct; exactMatch: boolean }[] {
  const q = query.trim().toLowerCase();
  if (!q) return products.slice(0, limit).map((product) => ({ product, exactMatch: false }));
  const exact: SnapshotProduct[] = [];
  const partial: SnapshotProduct[] = [];
  for (const product of products) {
    const codes = [
      product.barcode,
      product.sku,
      ...product.variants.flatMap((v) => [v.barcode, v.sku]),
    ]
      .filter(Boolean)
      .map((c) => String(c).toLowerCase());
    if (codes.includes(q)) {
      exact.push(product);
      continue;
    }
    const haystack = [
      product.name,
      product.sku ?? '',
      product.barcode ?? '',
      product.genericName ?? '',
      product.categoryName ?? '',
      product.brandName ?? '',
      ...product.variants.map((v) => v.name),
    ]
      .join(' ')
      .toLowerCase();
    if (haystack.includes(q)) partial.push(product);
  }
  return [
    ...exact.map((product) => ({ product, exactMatch: true })),
    ...partial.map((product) => ({ product, exactMatch: false })),
  ].slice(0, limit);
}

// ------------------------------------------------------------------- outbox

export interface EnqueueInput {
  tenantId: string;
  branchId: string;
  userId: string;
  deviceId: string;
  payload: OfflineSalePayload;
  /** Defaults to payload.idempotencyKey; must match it when given. */
  idempotencyKey?: string;
  clientCreatedAt?: string;
  supersedesKey?: string;
  forceOversell?: boolean;
  forceReason?: string;
  totalPoisha?: number;
  itemSummary: string;
}

/**
 * Queue an offline sale. Idempotent per idempotencyKey: re-enqueueing the
 * same key returns the existing entry instead of duplicating it (e.g. an
 * online POST that failed on the network, then saved to the outbox).
 */
export async function enqueueSale(
  input: EnqueueInput,
  database: ShopMasterOfflineDb = getOfflineDb(),
): Promise<OutboxEntry> {
  const idempotencyKey = input.idempotencyKey ?? input.payload.idempotencyKey;
  if (!idempotencyKey) throw new Error('enqueueSale requires an idempotencyKey');
  const existing = await database.outbox.get(idempotencyKey);
  if (existing) return existing;
  const now = Date.now();
  const entry: OutboxEntry = {
    idempotencyKey,
    tenantId: input.tenantId,
    branchId: input.branchId,
    userId: input.userId,
    deviceId: input.deviceId,
    payload: { ...input.payload, idempotencyKey },
    clientCreatedAt: input.clientCreatedAt ?? new Date(now).toISOString(),
    status: 'PENDING',
    attempts: 0,
    supersedesKey: input.supersedesKey,
    forceOversell: input.forceOversell,
    forceReason: input.forceReason,
    createdAt: now,
    updatedAt: now,
    totalPoisha: input.totalPoisha,
    itemSummary: input.itemSummary,
  };
  await database.outbox.add(entry);
  return entry;
}

export interface EnqueueReturnInput {
  tenantId: string; branchId: string; userId: string; deviceId: string;
  returnPayload: OfflineReturnPayload;
  idempotencyKey?: string; clientCreatedAt?: string; supersedesKey?: string;
  itemSummary: string;
}

/** Queue an offline return; idempotent per key, never auto-deleted. */
export async function enqueueReturn(
  input: EnqueueReturnInput,
  database: ShopMasterOfflineDb = getOfflineDb(),
): Promise<OutboxEntry> {
  const idempotencyKey = input.idempotencyKey ?? newUuid();
  const existing = await database.outbox.get(idempotencyKey);
  if (existing) return existing;
  const now = Date.now();
  const entry: OutboxEntry = {
    idempotencyKey, kind: 'RETURN',
    tenantId: input.tenantId, branchId: input.branchId, userId: input.userId,
    deviceId: input.deviceId,
    payload: { branchId: input.branchId, items: [], payments: [], idempotencyKey },
    returnPayload: input.returnPayload,
    clientCreatedAt: input.clientCreatedAt ?? new Date(now).toISOString(),
    status: 'PENDING', attempts: 0, supersedesKey: input.supersedesKey,
    createdAt: now, updatedAt: now, itemSummary: input.itemSummary,
  };
  await database.outbox.add(entry);
  return entry;
}

export interface ListOutboxFilter {
  tenantId?: string;
  branchId?: string;
  statuses?: OutboxStatus[];
}

export async function listOutbox(
  filter: ListOutboxFilter = {},
  database: ShopMasterOfflineDb = getOfflineDb(),
): Promise<OutboxEntry[]> {
  let rows: OutboxEntry[];
  if (filter.tenantId && filter.branchId) {
    rows = await database.outbox
      .where('[tenantId+branchId]')
      .equals([filter.tenantId, filter.branchId])
      .toArray();
  } else if (filter.tenantId) {
    rows = await database.outbox.where('tenantId').equals(filter.tenantId).toArray();
  } else {
    rows = await database.outbox.toArray();
  }
  if (filter.branchId && !filter.tenantId) rows = rows.filter((r) => r.branchId === filter.branchId);
  if (filter.statuses?.length) rows = rows.filter((r) => filter.statuses!.includes(r.status));
  return rows.sort((a, b) => a.createdAt - b.createdAt);
}

export async function getOutboxEntry(
  idempotencyKey: string,
  database: ShopMasterOfflineDb = getOfflineDb(),
): Promise<OutboxEntry | undefined> {
  return database.outbox.get(idempotencyKey);
}

export async function updateOutboxEntry(
  idempotencyKey: string,
  patch: Partial<OutboxEntry>,
  database: ShopMasterOfflineDb = getOfflineDb(),
): Promise<void> {
  await database.outbox.update(idempotencyKey, { ...patch, updatedAt: Date.now() });
}

export interface OutboxCounts {
  pending: number;
  conflict: number;
  failed: number;
  /** Unsynced entries belonging to OTHER tenants (kept, never auto-deleted). */
  otherTenantUnsynced: number;
}

const UNSYNCED: OutboxStatus[] = ['PENDING', 'SYNCING', 'CONFLICT', 'FAILED'];

export async function outboxCounts(
  tenantId: string,
  database: ShopMasterOfflineDb = getOfflineDb(),
): Promise<OutboxCounts> {
  const rows = await database.outbox.toArray();
  const counts: OutboxCounts = { pending: 0, conflict: 0, failed: 0, otherTenantUnsynced: 0 };
  for (const row of rows) {
    if (row.tenantId !== tenantId) {
      if (UNSYNCED.includes(row.status)) counts.otherTenantUnsynced += 1;
      continue;
    }
    if (row.status === 'PENDING' || row.status === 'SYNCING') counts.pending += 1;
    else if (row.status === 'CONFLICT') counts.conflict += 1;
    else if (row.status === 'FAILED') counts.failed += 1;
  }
  return counts;
}

/**
 * Explicit discard: marks DISCARDED with a mandatory typed reason and keeps
 * the row visible in the log. This is the ONLY way an unsynced entry leaves
 * the active queue without syncing — nothing here ever hard-deletes it.
 */
export async function discardEntry(
  idempotencyKey: string,
  reason: string,
  database: ShopMasterOfflineDb = getOfflineDb(),
): Promise<OutboxEntry> {
  const trimmed = reason.trim();
  if (!trimmed) throw new Error('A reason is required to discard an offline sale');
  const entry = await database.outbox.get(idempotencyKey);
  if (!entry) throw new Error('Offline sale not found');
  if (entry.status === 'SYNCED') throw new Error('A synced sale cannot be discarded');
  const patch: Partial<OutboxEntry> = {
    status: 'DISCARDED',
    discardReason: trimmed,
    updatedAt: Date.now(),
  };
  await database.outbox.update(idempotencyKey, patch);
  return { ...entry, ...patch };
}

/**
 * Prune ONLY SYNCED entries synced more than `maxAgeMs` ago (default 7d).
 * PENDING/CONFLICT/FAILED/DISCARDED rows are never touched.
 * Returns the number pruned.
 */
export async function pruneSynced(
  maxAgeMs = 7 * 24 * 60 * 60 * 1000,
  database: ShopMasterOfflineDb = getOfflineDb(),
  now = Date.now(),
): Promise<number> {
  const cutoff = now - maxAgeMs;
  const stale = (await database.outbox.where('status').equals('SYNCED').toArray()).filter(
    (r) => (r.syncedAt ?? r.updatedAt) < cutoff,
  );
  if (stale.length) {
    await database.outbox.bulkDelete(stale.map((r) => r.idempotencyKey));
  }
  return stale.length;
}

/** Ask the browser to wake us via Background Sync when connectivity returns. */
export async function registerBackgroundSync(): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return false;
    const registration = await navigator.serviceWorker.ready;
    const syncManager = (
      registration as unknown as { sync?: { register: (tag: string) => Promise<void> } }
    ).sync;
    if (!syncManager) return false;
    await syncManager.register('shopmaster-pos-sync');
    return true;
  } catch {
    return false; // unsupported / permission denied — online event still covers us
  }
}
