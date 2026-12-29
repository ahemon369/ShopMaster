import {
  computeDailySummary,
  dhakaYesterday,
  formatDailySummaryEmail,
  formatSummaryBDT,
  sendDailySummaryForTenant,
} from '@shopmaster/db';

/** In-memory fake of the Prisma surface daily-summary uses, incl. the
 * unique (tenantId, recipientKey, dedupeKey) claim semantics. */
function fakeDb(settings: Record<string, unknown> = {}) {
  const rows: {
    id: string;
    tenantId: string;
    recipientKey: string;
    dedupeKey: string;
    status: string;
    sentAt: Date;
    title: string;
    body: string;
  }[] = [];
  let seq = 0;
  const db = {
    tenant: {
      findUnique: async () => ({
        id: 't1',
        name: 'Rahim Store',
        status: 'ACTIVE',
        settings,
      }),
      findMany: async () => [{ id: 't1' }],
    },
    membership: {
      findMany: async () => [{ userId: 'u1', user: { email: 'owner@example.com' } }],
    },
    sale: {
      aggregate: async () => ({
        _sum: { subtotal: '1100.00', totalAmount: '1000.00' },
        _count: { _all: 4 },
      }),
    },
    expense: { aggregate: async () => ({ _sum: { amount: '100.00' } }) },
    incomeEntry: { aggregate: async () => ({ _sum: { amount: '50.00' } }) },
    payment: {
      // Collected is net: customer IN 900 − sale refund OUT 100 = 800.
      aggregate: async ({ where }: never) => ({
        _sum: { amount: (where as { direction: string }).direction === 'IN' ? '900.00' : '100.00' },
      }),
    },
    customer: {
      aggregate: async () => ({ _sum: { currentBalance: '250.00' }, _count: { _all: 2 } }),
    },
    saleItem: {
      groupBy: async () => [
        { productId: 'p1', productName: 'Rice 5kg', _sum: { quantity: 3, lineTotal: '600.00' } },
      ],
    },
    $queryRawUnsafe: async (sql: string) =>
      sql.includes('costTotalPoisha') ? [{ cogs: '600.00' }] : [{ count: BigInt(5) }],
    $executeRawUnsafe: async (
      _sql: string,
      id: string,
      tenantId: string,
      userId: string,
      title: string,
      body: string,
      dedupeKey: string,
    ) => {
      if (
        rows.some(
          (r) => r.tenantId === tenantId && r.recipientKey === userId && r.dedupeKey === dedupeKey,
        )
      ) {
        return 0;
      }
      rows.push({
        id: id ?? `row-${++seq}`,
        tenantId,
        recipientKey: userId,
        dedupeKey,
        status: 'FAILED',
        sentAt: new Date(),
        title,
        body,
      });
      return 1;
    },
    notification: {
      findFirst: async ({ where }: never) => {
        const w = where as { tenantId: string; recipientKey: string; dedupeKey: string };
        return (
          rows.find(
            (r) =>
              r.tenantId === w.tenantId &&
              r.recipientKey === w.recipientKey &&
              r.dedupeKey === w.dedupeKey,
          ) ?? null
        );
      },
      updateMany: async ({ where, data }: never) => {
        const w = where as Record<string, unknown>;
        const d = data as Record<string, unknown>;
        let count = 0;
        for (const r of rows) {
          const match = Object.entries(w).every(
            ([k, v]) => (r as unknown as Record<string, unknown>)[k] === v,
          );
          if (match) {
            Object.assign(r, d);
            count += 1;
          }
        }
        return { count };
      },
      deleteMany: async ({ where }: never) => {
        const w = where as { tenantId: string; recipientKey: string; dedupeKey: string };
        const before = rows.length;
        for (let i = rows.length - 1; i >= 0; i -= 1) {
          const r = rows[i]!;
          if (
            r.tenantId === w.tenantId &&
            r.recipientKey === w.recipientKey &&
            r.dedupeKey === w.dedupeKey
          ) {
            rows.splice(i, 1);
          }
        }
        return { count: before - rows.length };
      },
    },
  };
  return { db, rows };
}

const NOW = new Date('2026-12-26T02:00:00Z'); // 08:00 Dhaka, 26 Dec

describe('daily summary formatting', () => {
  it('yesterday is the Dhaka date', () => {
    expect(dhakaYesterday(NOW)).toBe('2026-12-25');
    // 19:30 UTC = 01:30 Dhaka next day -> yesterday is the 26th.
    expect(dhakaYesterday(new Date('2026-12-26T19:30:00Z'))).toBe('2026-12-26');
  });

  it('formats BDT with lakh grouping', () => {
    expect(formatSummaryBDT(123456)).toBe('৳1,234.56');
    expect(formatSummaryBDT(10000000)).toBe('৳1,00,000.00');
    expect(formatSummaryBDT(-5000)).toBe('-৳50.00');
  });

  it('computes profit from real aggregates (accounting definition)', async () => {
    const { db } = fakeDb();
    const s = await computeDailySummary(db, 't1', '2026-12-25');
    expect(s.orders).toBe(4);
    expect(s.revenuePoisha).toBe(100000);
    expect(s.grossProfitPoisha).toBe(40000); // 1000 - 600 COGS
    expect(s.netProfitPoisha).toBe(35000); // 400 - 100 expense + 50 income
    expect(s.collectedPoisha).toBe(80000);
    expect(s.customerDuePoisha).toBe(25000);
    expect(s.lowStockCount).toBe(5);
    expect(s.topProduct).toEqual({ name: 'Rice 5kg', quantity: 3, valuePoisha: 60000 });
  });

  it('email carries shop name, date and numbers', async () => {
    const { db } = fakeDb();
    const s = await computeDailySummary(db, 't1', '2026-12-25');
    const { subject, text } = formatDailySummaryEmail('Rahim Store', s);
    expect(subject).toContain('Rahim Store');
    expect(subject).toContain('2026-12-25');
    expect(text).toContain('৳1,000.00');
    expect(text).toContain('নিট লাভ');
    expect(text).toContain('Rice 5kg');
  });
});

describe('sendDailySummaryForTenant dedupe + honesty', () => {
  it('sends once; rerun same day is duplicate and does not re-send', async () => {
    const { db, rows } = fakeDb();
    const sender = jest.fn(async () => 'sent' as const);
    const first = await sendDailySummaryForTenant(db, 't1', { emailSender: sender, now: NOW });
    expect(first.status).toBe('sent');
    expect(first.recipients).toEqual(['owner@example.com']);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe('SENT');
    expect(rows[0]!.dedupeKey).toBe('daily-summary:2026-12-25:email');

    const second = await sendDailySummaryForTenant(db, 't1', { emailSender: sender, now: NOW });
    expect(second.status).toBe('duplicate');
    expect(sender).toHaveBeenCalledTimes(1);
  });

  it('failed delivery is recorded FAILED and a rerun retries', async () => {
    const { db, rows } = fakeDb();
    const failing = jest.fn(async () => 'failed' as const);
    const first = await sendDailySummaryForTenant(db, 't1', { emailSender: failing, now: NOW });
    expect(first.status).toBe('failed');
    expect(rows[0]!.status).toBe('FAILED');

    const ok = jest.fn(async () => 'sent' as const);
    const retry = await sendDailySummaryForTenant(db, 't1', { emailSender: ok, now: NOW });
    expect(retry.status).toBe('sent');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe('SENT');
  });

  it('not_configured leaves no claim row so a later run can send', async () => {
    const { db, rows } = fakeDb();
    const none = jest.fn(async () => 'not_configured' as const);
    const result = await sendDailySummaryForTenant(db, 't1', { emailSender: none, now: NOW });
    expect(result.status).toBe('not_configured');
    expect(rows).toHaveLength(0);
  });

  it('respects the settings toggle; test trigger bypasses it', async () => {
    const { db } = fakeDb({ dailySummaryEmail: false });
    const sender = jest.fn(async () => 'sent' as const);
    const scheduled = await sendDailySummaryForTenant(db, 't1', { emailSender: sender, now: NOW });
    expect(scheduled.status).toBe('skipped_disabled');
    expect(sender).not.toHaveBeenCalled();

    const test = await sendDailySummaryForTenant(db, 't1', {
      emailSender: sender,
      now: NOW,
      test: true,
    });
    expect(test.status).toBe('sent');
    // Test sends are repeatable (unique test dedupe keys).
    const again = await sendDailySummaryForTenant(db, 't1', {
      emailSender: sender,
      now: NOW,
      test: true,
    });
    expect(again.status).toBe('sent');
    expect(sender).toHaveBeenCalledTimes(2);
  });
});
