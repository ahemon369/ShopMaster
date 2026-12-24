import Dexie, { type Table } from 'dexie';

/**
 * Offline POS local store (IndexedDB via Dexie). Phase 0 defines the outbox
 * shape only; catalog snapshot, cart and sync engine land in Phase 3
 * (plan §9). Offline sales carry a client UUID used as the idempotency key.
 */
export interface OutboxEntry {
  /** Client-generated UUID — also the sync idempotency key. */
  id: string;
  kind: 'SALE' | 'RETURN' | 'REGISTER_CLOSE';
  payload: unknown;
  createdAt: number;
  attempts: number;
  lastError?: string;
}

class ShopMasterOfflineDb extends Dexie {
  outbox!: Table<OutboxEntry, string>;

  constructor() {
    super('shopmaster-offline');
    this.version(1).stores({
      outbox: 'id, kind, createdAt',
    });
  }
}

let db: ShopMasterOfflineDb | undefined;

/** Lazily created so importing this module never touches IndexedDB during SSR. */
export function getOfflineDb(): ShopMasterOfflineDb {
  db ??= new ShopMasterOfflineDb();
  return db;
}
