import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createOfflineDb,
  discardEntry,
  enqueueReturn,
  enqueueSale,
  getDeviceId,
  listOutbox,
  loadSnapshot,
  outboxCounts,
  pruneSynced,
  saveSnapshot,
  searchSnapshotProducts,
  updateOutboxEntry,
  type OfflineSalePayload,
  type PosSnapshot,
  type ShopMasterOfflineDb,
} from './db';
import { nextRetryDelay, syncOutbox } from './sync';

let counter = 0;
const dbs: ShopMasterOfflineDb[] = [];
function freshDb(): ShopMasterOfflineDb {
  const database = createOfflineDb(`shopmaster-test-${++counter}`);
  dbs.push(database);
  return database;
}
afterEach(async () => {
  while (dbs.length) await dbs.pop()!.delete();
});

function payload(key: string): OfflineSalePayload {
  return {
    branchId: 'branch-1',
    items: [{ productId: 'prod-1', quantity: 2, priceType: 'RETAIL' }],
    payments: [{ method: 'CASH', amount: 200 }],
    idempotencyKey: key,
  };
}

async function enqueue(
  database: ShopMasterOfflineDb,
  key: string,
  overrides: Partial<Parameters<typeof enqueueSale>[0]> = {},
) {
  return enqueueSale(
    {
      tenantId: 'tenant-1',
      branchId: 'branch-1',
      userId: 'user-1',
      deviceId: 'device-1',
      payload: payload(key),
      totalPoisha: 20000,
      itemSummary: '1 item(s): Rice x2',
      ...overrides,
    },
    database,
  );
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const syncOpts = (database: ShopMasterOfflineDb, fetchFn: typeof fetch) => ({
  tenantId: 'tenant-1',
  branchId: 'branch-1',
  getToken: () => 'token-1',
  refreshToken: async () => 'token-2',
  fetchFn,
  apiUrl: 'http://api.test/api/v1',
  database,
});

describe('outbox store', () => {
  it('enqueues, lists by tenant/branch/status, and dedupes by idempotency key', async () => {
    const database = freshDb();
    const entry = await enqueue(database, 'key-1');
    expect(entry.status).toBe('PENDING');
    expect(entry.attempts).toBe(0);

    const again = await enqueue(database, 'key-1');
    expect(again.idempotencyKey).toBe('key-1');
    expect(await listOutbox({ tenantId: 'tenant-1' }, database)).toHaveLength(1);
    expect(
      await listOutbox({ tenantId: 'tenant-1', branchId: 'branch-1', statuses: ['PENDING'] }, database),
    ).toHaveLength(1);
    expect(await listOutbox({ tenantId: 'other' }, database)).toHaveLength(0);
  });

  it('discard requires a typed reason, keeps the log row, and refuses SYNCED', async () => {
    const database = freshDb();
    await enqueue(database, 'key-discard');
    await expect(discardEntry('key-discard', '   ', database)).rejects.toThrow(/reason/i);

    const discarded = await discardEntry('key-discard', 'customer returned goods', database);
    expect(discarded.status).toBe('DISCARDED');
    expect(discarded.discardReason).toBe('customer returned goods');
    // Kept in the log — never hard-deleted.
    expect(await listOutbox({ tenantId: 'tenant-1' }, database)).toHaveLength(1);

    await enqueue(database, 'key-synced');
    await updateOutboxEntry('key-synced', { status: 'SYNCED', syncedAt: Date.now() }, database);
    await expect(discardEntry('key-synced', 'nope', database)).rejects.toThrow(/synced/i);
  });

  it('prune removes only SYNCED entries older than 7 days, never unsynced', async () => {
    const database = freshDb();
    const old = Date.now() - 8 * 24 * 60 * 60 * 1000;
    for (const [key, status] of [
      ['k-pending', 'PENDING'],
      ['k-conflict', 'CONFLICT'],
      ['k-failed', 'FAILED'],
      ['k-discarded', 'DISCARDED'],
      ['k-synced-old', 'SYNCED'],
      ['k-synced-new', 'SYNCED'],
    ] as const) {
      await enqueue(database, key);
      await updateOutboxEntry(
        key,
        {
          status,
          syncedAt: key === 'k-synced-old' ? old : Date.now(),
          discardReason: status === 'DISCARDED' ? 'test' : undefined,
        },
        database,
      );
    }
    // Even with an ancient updatedAt, unsynced rows must survive pruning.
    await database.outbox.update('k-pending', { updatedAt: old });

    expect(await pruneSynced(7 * 24 * 60 * 60 * 1000, database)).toBe(1);
    const remaining = (await listOutbox({ tenantId: 'tenant-1' }, database)).map(
      (r) => r.idempotencyKey,
    );
    expect(remaining.sort()).toEqual(
      ['k-conflict', 'k-discarded', 'k-failed', 'k-pending', 'k-synced-new'].sort(),
    );
  });

  it('counts other-tenant unsynced entries separately (kept across switch)', async () => {
    const database = freshDb();
    await enqueue(database, 'mine');
    await enqueue(database, 'theirs', { tenantId: 'tenant-2' });
    await enqueue(database, 'theirs-synced', { tenantId: 'tenant-2' });
    await updateOutboxEntry('theirs-synced', { status: 'SYNCED' }, database);
    const counts = await outboxCounts('tenant-1', database);
    expect(counts.pending).toBe(1);
    expect(counts.otherTenantUnsynced).toBe(1);
  });

  it('persists a stable deviceId in meta', async () => {
    const database = freshDb();
    const first = await getDeviceId(database);
    expect(first).toBeTruthy();
    expect(await getDeviceId(database)).toBe(first);
  });
});

describe('snapshot', () => {
  const snapshot: PosSnapshot = {
    branchId: 'branch-1',
    serverTime: new Date().toISOString(),
    snapshotVersion: 3,
    settings: { taxRatePercent: 5, invoicePrefix: 'INV', currency: 'BDT', allowNegativeStock: false },
    products: [
      {
        id: 'p-rice', name: 'Rice 12345 special', sku: 'RICE-1', barcode: '999',
        genericName: null, categoryName: 'Grocery', brandName: null, unitShortCode: 'kg',
        salePricePoisha: 7000, wholesalePricePoisha: null, stockQuantity: 50, trackStock: true,
        sellByWeight: true, baseUnitShortCode: 'g', displayUnitShortCode: 'kg',
        trackBatchExpiry: false, trackSerial: false, warrantyMonths: null, imageUrl: null,
        variants: [],
      },
      {
        id: 'p-oil', name: 'Soybean Oil', sku: 'OIL-1', barcode: '12345',
        genericName: null, categoryName: 'Grocery', brandName: null, unitShortCode: 'pc',
        salePricePoisha: 18000, wholesalePricePoisha: 17000, stockQuantity: 20, trackStock: true,
        sellByWeight: false, baseUnitShortCode: null, displayUnitShortCode: null,
        trackBatchExpiry: false, trackSerial: false, warrantyMonths: null, imageUrl: null,
        variants: [
          {
            id: 'v-1', name: '5L', sku: 'OIL-5L', barcode: '55555', salePricePoisha: 85000,
            wholesalePricePoisha: null, stockQuantity: 4, attributes: null,
          },
        ],
      },
    ],
    customers: [
      { id: 'c-1', name: 'Rahim', phone: '01700000000', currentBalance: '500.00', creditLimit: '5000.00', groupDiscountPercent: 5 },
    ],
  };

  it('saves and loads by tenant:branch key', async () => {
    const database = freshDb();
    await saveSnapshot({ tenantId: 'tenant-1', branchId: 'branch-1', userId: 'user-1', data: snapshot }, database);
    const loaded = await loadSnapshot('tenant-1', 'branch-1', database);
    expect(loaded?.data.products).toHaveLength(2);
    expect(loaded?.snapshotVersion).toBe(3);
    expect(await loadSnapshot('tenant-2', 'branch-1', database)).toBeUndefined();
  });

  it('search puts exact barcode/SKU (incl. variant) before substring matches', () => {
    const byBarcode = searchSnapshotProducts(snapshot.products, '12345');
    expect(byBarcode[0]!.product.id).toBe('p-oil');
    expect(byBarcode[0]!.exactMatch).toBe(true);
    expect(byBarcode[1]!.product.id).toBe('p-rice');
    expect(byBarcode[1]!.exactMatch).toBe(false);

    const byVariant = searchSnapshotProducts(snapshot.products, '55555');
    expect(byVariant).toHaveLength(1);
    expect(byVariant[0]!.exactMatch).toBe(true);

    const byName = searchSnapshotProducts(snapshot.products, 'soybean');
    expect(byName.map((r) => r.product.id)).toEqual(['p-oil']);
  });
});

describe('sync engine', () => {
  it('SYNCED: posts contract body and stores invoice number', async () => {
    const database = freshDb();
    await enqueue(database, 'key-sync');
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body.deviceId).toBeTruthy();
      expect(body.sales).toHaveLength(1);
      expect(body.sales[0].idempotencyKey).toBe('key-sync');
      expect(body.sales[0].clientCreatedAt).toBeTruthy();
      expect(body.sales[0].sale.items[0].productId).toBe('prod-1');
      return jsonResponse({
        results: [{ idempotencyKey: 'key-sync', status: 'SYNCED', saleId: 'sale-1', invoiceNo: 'INV-000123' }],
      });
    });
    const summary = await syncOutbox(syncOpts(database, fetchFn as never));
    expect(summary.synced).toBe(1);
    const entry = (await listOutbox({ tenantId: 'tenant-1' }, database))[0]!;
    expect(entry.status).toBe('SYNCED');
    expect(entry.invoiceNo).toBe('INV-000123');
    expect(entry.serverSaleId).toBe('sale-1');
    expect(entry.syncedAt).toBeTruthy();
  });

  it('DUPLICATE resolves to SYNCED with the original invoice', async () => {
    const database = freshDb();
    await enqueue(database, 'key-dup');
    const fetchFn = vi.fn(async () =>
      jsonResponse({
        results: [{ idempotencyKey: 'key-dup', status: 'DUPLICATE', saleId: 'sale-9', invoiceNo: 'INV-000009' }],
      }),
    );
    const summary = await syncOutbox(syncOpts(database, fetchFn as never));
    expect(summary.duplicates).toBe(1);
    const entry = (await listOutbox({ tenantId: 'tenant-1' }, database))[0]!;
    expect(entry.status).toBe('SYNCED');
    expect(entry.invoiceNo).toBe('INV-000009');
  });

  it('CONFLICT stores conflict details; REJECTED becomes FAILED with error', async () => {
    const database = freshDb();
    await enqueue(database, 'key-conflict');
    await enqueue(database, 'key-rejected');
    const fetchFn = vi.fn(async () =>
      jsonResponse({
        results: [
          {
            idempotencyKey: 'key-conflict', status: 'CONFLICT', errorCode: 'INSUFFICIENT_STOCK',
            message: 'Not enough stock',
            conflictDetails: [{ productId: 'prod-1', productName: 'Rice', requested: 2, available: 1 }],
          },
          {
            idempotencyKey: 'key-rejected', status: 'REJECTED', errorCode: 'CREDIT_LIMIT',
            message: 'Credit limit exceeded',
          },
        ],
      }),
    );
    const summary = await syncOutbox(syncOpts(database, fetchFn as never));
    expect(summary.conflicts).toBe(1);
    expect(summary.rejected).toBe(1);
    const rows = await listOutbox({ tenantId: 'tenant-1' }, database);
    const conflict = rows.find((r) => r.idempotencyKey === 'key-conflict')!;
    expect(conflict.status).toBe('CONFLICT');
    expect(conflict.conflictDetails?.[0]).toMatchObject({ requested: 2, available: 1 });
    const rejected = rows.find((r) => r.idempotencyKey === 'key-rejected')!;
    expect(rejected.status).toBe('FAILED');
    expect(rejected.errorCode).toBe('CREDIT_LIMIT');
    expect(rejected.lastError).toMatch(/credit/i);
  });

  it('401 refreshes the token once and retries once', async () => {
    const database = freshDb();
    await enqueue(database, 'key-401');
    const authHeaders: (string | null)[] = [];
    let calls = 0;
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      calls += 1;
      authHeaders.push(new Headers(init?.headers).get('Authorization'));
      if (calls === 1) return jsonResponse({ error: { message: 'expired' } }, 401);
      return jsonResponse({
        results: [{ idempotencyKey: 'key-401', status: 'SYNCED', saleId: 's1', invoiceNo: 'INV-1' }],
      });
    });
    const refreshToken = vi.fn(async () => 'token-fresh');
    const summary = await syncOutbox({
      ...syncOpts(database, fetchFn as never),
      refreshToken,
    });
    expect(summary.synced).toBe(1);
    expect(refreshToken).toHaveBeenCalledTimes(1);
    expect(authHeaders).toEqual(['Bearer token-1', 'Bearer token-fresh']);
  });

  it('network failure keeps entries PENDING with attempts incremented', async () => {
    const database = freshDb();
    await enqueue(database, 'key-net');
    await enqueue(database, 'key-net-failed');
    await updateOutboxEntry('key-net-failed', { status: 'FAILED', attempts: 2 }, database);
    const fetchFn = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const summary = await syncOutbox(syncOpts(database, fetchFn as never));
    expect(summary.networkError).toMatch(/fetch/i);
    const rows = await listOutbox({ tenantId: 'tenant-1' }, database);
    for (const row of rows) {
      expect(row.status).toBe('PENDING');
      expect(row.lastError).toMatch(/fetch/i);
    }
    expect(rows.find((r) => r.idempotencyKey === 'key-net')!.attempts).toBe(1);
    expect(rows.find((r) => r.idempotencyKey === 'key-net-failed')!.attempts).toBe(3);
  });

  it('whole-request 403 (force without permission) marks FAILED with server message', async () => {
    const database = freshDb();
    await enqueue(database, 'key-force', { forceOversell: true, forceReason: 'regular customer' });
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body.sales[0].forceOversell).toBe(true);
      expect(body.sales[0].forceReason).toBe('regular customer');
      return jsonResponse(
        { error: { message: 'Missing permission: sales.forceOversell', code: 'FORBIDDEN' } },
        403,
      );
    });
    const summary = await syncOutbox(syncOpts(database, fetchFn as never));
    expect(summary.rejected).toBe(1);
    const entry = (await listOutbox({ tenantId: 'tenant-1' }, database))[0]!;
    expect(entry.status).toBe('FAILED');
    expect(entry.lastError).toMatch(/permission/i);
    expect(entry.forceOversell).toBe(false); // consumed, not silently re-forced
  });

  it('batches at most 50 and only syncs the current tenant', async () => {
    const database = freshDb();
    for (let i = 0; i < 55; i += 1) await enqueue(database, `bulk-${i}`);
    await enqueue(database, 'other-tenant', { tenantId: 'tenant-2' });
    const batchSizes: number[] = [];
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      batchSizes.push(body.sales.length);
      return jsonResponse({
        results: body.sales.map((sale: { idempotencyKey: string }) => ({
          idempotencyKey: sale.idempotencyKey,
          status: 'SYNCED',
          saleId: `sale-${sale.idempotencyKey}`,
          invoiceNo: 'INV-X',
        })),
      });
    });
    const summary = await syncOutbox(syncOpts(database, fetchFn as never));
    expect(batchSizes).toEqual([50, 5]);
    expect(summary.synced).toBe(55);
    const other = await listOutbox({ tenantId: 'tenant-2' }, database);
    expect(other[0]!.status).toBe('PENDING'); // untouched
  });

  it('cached-session guard: no token + failed refresh skips without touching entries', async () => {
    const database = freshDb();
    await enqueue(database, 'key-cached');
    const fetchFn = vi.fn(async () => jsonResponse({ results: [] }));
    const summary = await syncOutbox({
      ...syncOpts(database, fetchFn as never),
      getToken: () => null,
      refreshToken: async () => {
        throw new TypeError('Failed to fetch'); // still offline / not revalidated
      },
    });
    expect(summary.skipped).toBe(true);
    expect(summary.attempted).toBe(0);
    expect(fetchFn).not.toHaveBeenCalled();
    const entry = (await listOutbox({ tenantId: 'tenant-1' }, database))[0]!;
    expect(entry.status).toBe('PENDING'); // never flipped to SYNCING
    expect(entry.attempts).toBe(0); // no burned attempt
  });

  it('cached-session guard: no token but refresh succeeds syncs with the fresh token', async () => {
    const database = freshDb();
    await enqueue(database, 'key-revalidated');
    let authHeader: string | null = null;
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      authHeader = new Headers(init?.headers).get('Authorization');
      return jsonResponse({
        results: [
          { idempotencyKey: 'key-revalidated', status: 'SYNCED', saleId: 's1', invoiceNo: 'INV-1' },
        ],
      });
    });
    const summary = await syncOutbox({
      ...syncOpts(database, fetchFn as never),
      getToken: () => null,
      refreshToken: async () => 'token-fresh',
    });
    expect(summary.synced).toBe(1);
    expect(authHeader).toBe('Bearer token-fresh');
  });

  it('backoff grows exponentially, has jitter, and is capped at 60s', () => {
    expect(nextRetryDelay(0, () => 0)).toBe(500);
    expect(nextRetryDelay(0, () => 1)).toBe(1000);
    expect(nextRetryDelay(1, () => 1)).toBe(2000);
    expect(nextRetryDelay(3, () => 1)).toBe(8000);
    expect(nextRetryDelay(6, () => 1)).toBe(60_000);
    expect(nextRetryDelay(100, () => 1)).toBe(60_000);
    expect(nextRetryDelay(100, () => 0)).toBe(30_000);
    for (let attempts = 0; attempts < 20; attempts += 1) {
      const delay = nextRetryDelay(attempts);
      expect(delay).toBeGreaterThan(0);
      expect(delay).toBeLessThanOrEqual(60_000);
    }
  });
});

describe('offline returns', () => {
  it('queues a return idempotently and syncs it in returns[] with conflict kept', async () => {
    const database = freshDb();
    const input = {
      tenantId: 'tenant-1', branchId: 'branch-1', userId: 'user-1', deviceId: 'device-1',
      idempotencyKey: 'return-key-1',
      returnPayload: { invoiceNo: 'INV-000001', items: [{ productId: 'prod-1', quantity: 1, productName: 'Rice' }], refundMethod: 'CASH' },
      itemSummary: 'RETURN INV-000001: Rice × 1',
    };
    const entry = await enqueueReturn(input, database);
    expect(entry.kind).toBe('RETURN');
    expect((await enqueueReturn(input, database)).idempotencyKey).toBe('return-key-1');
    expect(await listOutbox({ tenantId: 'tenant-1' }, database)).toHaveLength(1);

    let body: { sales: unknown[]; returns: { return: { items: unknown[] } }[] } | undefined;
    const fetchFn = vi.fn(async (_url: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return jsonResponse({ results: [{ idempotencyKey: 'return-key-1', kind: 'RETURN',
        status: 'CONFLICT', errorCode: 'RETURN_CONFLICT', message: 'only 0 returnable' }] });
    }) as unknown as typeof fetch;
    const summary = await syncOutbox(syncOpts(database, fetchFn));
    expect(body?.sales).toHaveLength(0);
    expect(body?.returns).toHaveLength(1);
    expect(body?.returns[0].return.items).toEqual([{ productId: 'prod-1', quantity: 1 }]);
    expect(summary.conflicts).toBe(1);
    const [stored] = await listOutbox({ tenantId: 'tenant-1' }, database);
    expect(stored.status).toBe('CONFLICT');
    expect(stored.lastError).toContain('returnable');
  });
});
