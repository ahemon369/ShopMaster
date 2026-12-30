import { randomUUID } from 'node:crypto';

/**
 * Phase 13 notification core, shared by the API (event notifications,
 * manual run-checks) and the worker (BullMQ scheduled digests) so both
 * paths create identical, deduped rows.
 *
 * Rules:
 * - Preferences: user row overrides tenant default; default is in-app ON,
 *   email OFF. A disabled in-app preference suppresses creation entirely.
 * - Dedupe: (tenantId, recipientKey, dedupeKey) unique + INSERT ... ON
 *   CONFLICT DO NOTHING, so rerunning a scheduled check the same day (or
 *   replaying an event) never duplicates — and never aborts a surrounding
 *   sale/stock transaction the way a caught unique-violation would.
 * - Email is only attempted when the preference enables it AND an email
 *   sender is injected (SMTP configured). Without SMTP the notification
 *   stays in-app only; nothing is ever marked SENT that was not sent.
 */

export const NOTIFICATION_TYPES = [
  'LOW_STOCK',
  'PRODUCT_EXPIRY',
  'CUSTOMER_DUE',
  'SUPPLIER_DUE',
  'SUBSCRIPTION_EXPIRY',
  'PAYMENT_RECEIVED',
  'EMPLOYEE_ACTIVITY',
  'LEASE_EXPIRY',
  'RENT_INCREASE',
  'LATE_FEE',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];
export type NotificationSeverityLevel = 'INFO' | 'WARNING' | 'CRITICAL';

export interface NotifyInput {
  tenantId: string;
  /** null/undefined = tenant-wide (visible to every member). */
  userId?: string | null;
  type: NotificationType | string;
  severity?: NotificationSeverityLevel;
  title: string;
  body?: string;
  entityType?: string;
  entityId?: string;
  dedupeKey?: string;
  metadata?: Record<string, unknown>;
}

export type EmailSender = (
  to: string,
  subject: string,
  text: string,
) => Promise<'sent' | 'failed' | 'not_configured'>;

export interface NotifyOptions {
  emailSender?: EmailSender;
  /** Recipient email when known (avoids a lookup); looked up otherwise. */
  recipientEmail?: string | null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
export const dhakaDateOf = (instant: Date): string =>
  new Date(instant.getTime() + DHAKA_OFFSET_MS).toISOString().slice(0, 10);
const taka = (poisha: number): string => {
  const sign = poisha < 0 ? '-' : '';
  const abs = Math.abs(poisha);
  return `${sign}৳${Math.floor(abs / 100).toLocaleString('en-IN')}.${String(abs % 100).padStart(2, '0')}`;
};
const poishaOf = (v: unknown): number => Math.round(Number(v ?? 0) * 100);

async function resolvePreference(
  db: Db,
  tenantId: string,
  userId: string | null,
  type: string,
): Promise<{ inAppEnabled: boolean; emailEnabled: boolean }> {
  const rows = await db.notificationPreference.findMany({
    where: {
      tenantId,
      type,
      recipientKey: { in: userId ? [userId, 'tenant'] : ['tenant'] },
    },
    select: { recipientKey: true, inAppEnabled: true, emailEnabled: true },
  });
  const own = userId ? rows.find((r: Db) => r.recipientKey === userId) : undefined;
  const tenantDefault = rows.find((r: Db) => r.recipientKey === 'tenant');
  const chosen = own ?? tenantDefault;
  return {
    inAppEnabled: chosen?.inAppEnabled ?? true,
    emailEnabled: chosen?.emailEnabled ?? false,
  };
}

async function insertNotification(
  db: Db,
  input: NotifyInput & { channel: 'IN_APP' | 'EMAIL'; status: string },
): Promise<boolean> {
  const recipientKey = input.userId ?? 'tenant';
  const rows: number = await db.$executeRawUnsafe(
    `INSERT INTO "Notification"
       ("id","tenantId","userId","type","severity","title","body","channel","status",
        "entityType","entityId","dedupeKey","recipientKey","metadata","sentAt","createdAt","updatedAt")
     VALUES ($1,$2,$3,$4,$5::"NotificationSeverity",$6,$7,$8::"NotificationChannel",$9::"NotificationStatus",
             $10,$11,$12,$13,$14::jsonb,$15,NOW(),NOW())
     ON CONFLICT ("tenantId","recipientKey","dedupeKey") DO NOTHING`,
    randomUUID(),
    input.tenantId,
    input.userId ?? null,
    input.type,
    input.severity ?? 'INFO',
    input.title,
    input.body ?? null,
    input.channel,
    input.status,
    input.entityType ?? null,
    input.entityId ?? null,
    input.dedupeKey ?? null,
    recipientKey,
    input.metadata ? JSON.stringify(input.metadata) : null,
    input.channel === 'EMAIL' ? new Date() : null,
  );
  return rows > 0;
}

/** Create one notification honoring preferences + dedupe. Returns true
 * when a new in-app row was inserted. Never throws on duplicates. */
export async function createNotification(
  db: Db,
  input: NotifyInput,
  options: NotifyOptions = {},
): Promise<boolean> {
  const userId = input.userId ?? null;
  const pref = await resolvePreference(db, input.tenantId, userId, input.type);
  if (!pref.inAppEnabled && !pref.emailEnabled) return false;

  let created = false;
  if (pref.inAppEnabled) {
    created = await insertNotification(db, { ...input, channel: 'IN_APP', status: 'UNREAD' });
  }
  if (pref.emailEnabled && options.emailSender && (created || !pref.inAppEnabled)) {
    let email = options.recipientEmail ?? null;
    if (!email && userId) {
      const user = await db.user.findUnique({ where: { id: userId }, select: { email: true } });
      email = user?.email ?? null;
    }
    if (!email && !userId) {
      const tenant = await db.tenant.findUnique({
        where: { id: input.tenantId },
        select: { email: true },
      });
      email = tenant?.email ?? null;
    }
    if (email) {
      const result = await options
        .emailSender(email, input.title, input.body ?? input.title)
        .catch(() => 'failed' as const);
      if (result !== 'not_configured') {
        await insertNotification(db, {
          ...input,
          channel: 'EMAIL',
          status: result === 'sent' ? 'SENT' : 'FAILED',
          dedupeKey: input.dedupeKey ? `${input.dedupeKey}:email` : undefined,
        }).catch(() => false);
      }
    }
  }
  return created;
}

/** Notify every active member holding one of `roleNames` (falls back to a
 * tenant-wide notification when nobody holds them). Returns rows created. */
export async function notifyRoles(
  db: Db,
  tenantId: string,
  roleNames: string[],
  input: Omit<NotifyInput, 'tenantId' | 'userId'>,
  options: NotifyOptions = {},
): Promise<number> {
  const members = await db.membership.findMany({
    where: { tenantId, status: 'ACTIVE', role: { name: { in: roleNames } } },
    select: { userId: true, user: { select: { email: true } } },
  });
  if (members.length === 0) {
    return (await createNotification(db, { ...input, tenantId }, options)) ? 1 : 0;
  }
  let created = 0;
  for (const m of members) {
    const ok = await createNotification(
      db,
      { ...input, tenantId, userId: m.userId },
      { ...options, recipientEmail: m.user?.email ?? null },
    );
    if (ok) created += 1;
  }
  return created;
}

export interface NotificationCheckSummary {
  tenantsChecked: number;
  created: number;
  byType: Record<string, number>;
}

async function checkTenant(
  db: Db,
  tenantId: string,
  now: Date,
  options: NotifyOptions & { types?: string[] },
  byType: Record<string, number>,
): Promise<void> {
  const enabled = (type: string) => !options.types || options.types.includes(type);
  const today = dhakaDateOf(now);
  const add = (type: string, n: number) => {
    byType[type] = (byType[type] ?? 0) + n;
  };
  const managers = ['OWNER', 'ADMIN', 'MANAGER'];
  const owners = ['OWNER', 'ADMIN'];

  if (enabled('LOW_STOCK')) {
    // --- Low-stock digest (one notification, not one per product) ---
    const lowRows: { name: string; quantity: number; reorderLevel: number; branchName: string }[] =
      await db.$queryRawUnsafe(
        `SELECT p."name", COALESCE(bs."quantity",0) AS quantity, p."reorderLevel", b."name" AS "branchName"
       FROM "Product" p CROSS JOIN "Branch" b
       LEFT JOIN "BranchStock" bs ON bs."branchId"=b."id" AND bs."productId"=p."id" AND bs."variantId" IS NULL
       WHERE p."tenantId"=$1 AND b."tenantId"=$1 AND b."deletedAt" IS NULL AND b."isActive"=true
         AND p."isActive"=true AND p."deletedAt" IS NULL AND p."trackStock"=true
         AND COALESCE(bs."quantity",0) <= p."reorderLevel"
       ORDER BY COALESCE(bs."quantity",0) ASC, p."name" ASC LIMIT 6`,
        tenantId,
      );
    if (lowRows.length > 0) {
      const countRows: { count: bigint }[] = await db.$queryRawUnsafe(
        `SELECT COUNT(*) AS count FROM "Product" p CROSS JOIN "Branch" b
       LEFT JOIN "BranchStock" bs ON bs."branchId"=b."id" AND bs."productId"=p."id" AND bs."variantId" IS NULL
       WHERE p."tenantId"=$1 AND b."tenantId"=$1 AND b."deletedAt" IS NULL AND b."isActive"=true
         AND p."isActive"=true AND p."deletedAt" IS NULL AND p."trackStock"=true
         AND COALESCE(bs."quantity",0) <= p."reorderLevel"`,
        tenantId,
      );
      const count = Number(countRows[0]?.count ?? lowRows.length);
      add(
        'LOW_STOCK',
        await notifyRoles(
          db,
          tenantId,
          managers,
          {
            type: 'LOW_STOCK',
            severity: 'WARNING',
            title: `Low stock: ${count} item${count === 1 ? '' : 's'} at or below reorder level`,
            body: lowRows
              .slice(0, 5)
              .map(
                (r) =>
                  `${r.name} — ${r.quantity} left at ${r.branchName} (reorder ${r.reorderLevel})`,
              )
              .join('; '),
            entityType: 'Inventory',
            dedupeKey: `low-stock-digest:${today}`,
            metadata: { count, items: lowRows.slice(0, 5) },
          },
          options,
        ),
      );
    }
  }
  if (enabled('PRODUCT_EXPIRY')) {
    // --- Product expiry (expired / <=7d / <=30d batches with stock) ---
    const batches = await db.stockBatch.findMany({
      where: {
        tenantId,
        quantity: { gt: 0 },
        expiryDate: { not: null, lte: new Date(now.getTime() + 30 * DAY_MS) },
      },
      include: { product: { select: { name: true, costPricePoisha: true } } },
      orderBy: { expiryDate: 'asc' },
      take: 200,
    });
    if (batches.length > 0) {
      const expired = batches.filter((b: Db) => b.expiryDate.getTime() < now.getTime());
      const within7 = batches.filter(
        (b: Db) =>
          b.expiryDate.getTime() >= now.getTime() &&
          b.expiryDate.getTime() <= now.getTime() + 7 * DAY_MS,
      );
      const valuePoisha = batches.reduce(
        (sum: number, b: Db) =>
          sum +
          b.quantity * (b.costPrice != null ? poishaOf(b.costPrice) : b.product.costPricePoisha),
        0,
      );
      add(
        'PRODUCT_EXPIRY',
        await notifyRoles(
          db,
          tenantId,
          managers,
          {
            type: 'PRODUCT_EXPIRY',
            severity: expired.length > 0 ? 'CRITICAL' : 'WARNING',
            title:
              expired.length > 0
                ? `${expired.length} expired batch${expired.length === 1 ? '' : 'es'} in stock`
                : `${batches.length} batch${batches.length === 1 ? '' : 'es'} expiring within 30 days`,
            body:
              `${expired.length} expired, ${within7.length} expiring within 7 days, ` +
              `${batches.length} within 30 days. Value at cost ${taka(valuePoisha)}. ` +
              batches
                .slice(0, 5)
                .map(
                  (b: Db) =>
                    `${b.product.name} batch ${b.batchNo} expires ${dhakaDateOf(b.expiryDate)} (${b.quantity} left)`,
                )
                .join('; '),
            entityType: 'StockBatch',
            entityId: batches[0].id,
            dedupeKey: `product-expiry:${today}`,
            metadata: {
              expired: expired.length,
              within7: within7.length,
              within30: batches.length,
              valuePoisha,
            },
          },
          options,
        ),
      );
    }
  }
  if (enabled('CUSTOMER_DUE')) {
    // --- Customer due aged > 7 days ---
    const dueCustomers = await db.customer.findMany({
      where: { tenantId, deletedAt: null, currentBalance: { gt: 0 } },
      orderBy: { currentBalance: 'desc' },
      take: 100,
      select: { id: true, name: true, currentBalance: true },
    });
    if (dueCustomers.length > 0) {
      const dueSales = await db.sale.findMany({
        where: {
          tenantId,
          customerId: { in: dueCustomers.map((c: Db) => c.id) },
          status: { in: ['COMPLETED', 'PARTIALLY_RETURNED'] },
          deletedAt: null,
          dueAmount: { gt: 0 },
        },
        orderBy: { soldAt: 'asc' },
        select: { customerId: true, soldAt: true },
      });
      const oldest = new Map<string, Date>();
      for (const s of dueSales)
        if (s.customerId && !oldest.has(s.customerId)) oldest.set(s.customerId, s.soldAt);
      const aged = dueCustomers
        .map((c: Db) => ({
          ...c,
          ageDays: oldest.has(c.id)
            ? Math.floor((now.getTime() - oldest.get(c.id)!.getTime()) / DAY_MS)
            : 0,
        }))
        .filter((c: Db) => c.ageDays > 7);
      if (aged.length > 0) {
        const total = aged.reduce((s: number, c: Db) => s + poishaOf(c.currentBalance), 0);
        const critical = aged.some((c: Db) => c.ageDays > 30);
        add(
          'CUSTOMER_DUE',
          await notifyRoles(
            db,
            tenantId,
            owners,
            {
              type: 'CUSTOMER_DUE',
              severity: critical ? 'CRITICAL' : 'WARNING',
              title: `Customer due: ${taka(total)} from ${aged.length} customer${aged.length === 1 ? '' : 's'} over 7 days old`,
              body: aged
                .slice(0, 5)
                .map(
                  (c: Db) =>
                    `${c.name} owes ${taka(poishaOf(c.currentBalance))} (${c.ageDays} days)`,
                )
                .join('; '),
              entityType: 'Customer',
              entityId: aged[0].id,
              dedupeKey: `customer-due:${today}`,
              metadata: { count: aged.length, totalPoisha: total },
            },
            options,
          ),
        );
      }
    }
  }
  if (enabled('SUPPLIER_DUE')) {
    // --- Supplier due aged > 7 days ---
    const dueSuppliers = await db.supplier.findMany({
      where: { tenantId, deletedAt: null, currentBalance: { gt: 0 } },
      orderBy: { currentBalance: 'desc' },
      take: 100,
      select: { id: true, name: true, currentBalance: true },
    });
    if (dueSuppliers.length > 0) {
      const duePurchases = await db.purchase.findMany({
        where: {
          tenantId,
          supplierId: { in: dueSuppliers.map((s: Db) => s.id) },
          deletedAt: null,
          status: { not: 'CANCELLED' },
          dueAmount: { gt: 0 },
        },
        orderBy: { purchasedAt: 'asc' },
        select: { supplierId: true, purchasedAt: true },
      });
      const oldest = new Map<string, Date>();
      for (const p of duePurchases)
        if (p.supplierId && !oldest.has(p.supplierId)) oldest.set(p.supplierId, p.purchasedAt);
      const aged = dueSuppliers
        .map((s: Db) => ({
          ...s,
          ageDays: oldest.has(s.id)
            ? Math.floor((now.getTime() - oldest.get(s.id)!.getTime()) / DAY_MS)
            : 0,
        }))
        .filter((s: Db) => s.ageDays > 7);
      if (aged.length > 0) {
        const total = aged.reduce((sum: number, s: Db) => sum + poishaOf(s.currentBalance), 0);
        const critical = aged.some((s: Db) => s.ageDays > 30);
        add(
          'SUPPLIER_DUE',
          await notifyRoles(
            db,
            tenantId,
            owners,
            {
              type: 'SUPPLIER_DUE',
              severity: critical ? 'CRITICAL' : 'WARNING',
              title: `Supplier due: ${taka(total)} payable over 7 days old`,
              body: aged
                .slice(0, 5)
                .map(
                  (s: Db) =>
                    `${s.name} is owed ${taka(poishaOf(s.currentBalance))} (${s.ageDays} days)`,
                )
                .join('; '),
              entityType: 'Supplier',
              entityId: aged[0].id,
              dedupeKey: `supplier-due:${today}`,
              metadata: { count: aged.length, totalPoisha: total },
            },
            options,
          ),
        );
      }
    }
  }
  if (enabled('SUBSCRIPTION_EXPIRY')) {
    // --- Subscription expiry (7/3/1-day buckets, past due, expired) ---
    const sub = await db.subscription.findFirst({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      include: { plan: { select: { name: true } } },
    });
    if (sub?.currentPeriodEnd) {
      const end = new Date(sub.currentPeriodEnd).getTime();
      const daysLeft = Math.ceil((end - now.getTime()) / DAY_MS);
      let bucket: string | null = null;
      let title = '';
      let severity: NotificationSeverityLevel = 'WARNING';
      if (sub.status === 'EXPIRED' || sub.status === 'CANCELLED') {
        bucket = `ended:${sub.id}`;
        title = `Subscription ${sub.status.toLowerCase()} — renew to restore full access`;
        severity = 'CRITICAL';
      } else if (daysLeft < 0 || sub.status === 'PAST_DUE') {
        bucket = `past-due:${sub.id}:${today}`;
        title = 'Subscription payment past due — grace period running';
        severity = 'CRITICAL';
      } else if (daysLeft <= 7) {
        const threshold = daysLeft <= 1 ? 1 : daysLeft <= 3 ? 3 : 7;
        bucket = `expiring-${threshold}:${sub.id}:${dhakaDateOf(new Date(end))}`;
        title = `${sub.status === 'TRIAL' ? 'Free trial' : 'Subscription'} ends in ${Math.max(daysLeft, 0)} day${daysLeft === 1 ? '' : 's'}`;
        severity = daysLeft <= 1 ? 'CRITICAL' : 'WARNING';
      }
      if (bucket) {
        add(
          'SUBSCRIPTION_EXPIRY',
          await notifyRoles(
            db,
            tenantId,
            owners,
            {
              type: 'SUBSCRIPTION_EXPIRY',
              severity,
              title,
              body: `${sub.plan?.name ?? 'Current'} plan period ends ${dhakaDateOf(new Date(end))}. Renew from Billing to avoid read-only mode.`,
              entityType: 'Subscription',
              entityId: sub.id,
              dedupeKey: `subscription-expiry:${bucket}`,
              metadata: { status: sub.status, daysLeft, currentPeriodEnd: sub.currentPeriodEnd },
            },
            options,
          ),
        );
      }
    }
  }
  if (enabled('EMPLOYEE_ACTIVITY')) {
    // --- Yesterday's absentees (employee activity digest) ---
    const yesterday = dhakaDateOf(new Date(now.getTime() - DAY_MS));
    const [y, m, d] = yesterday.split('-').map(Number);
    const absentees = await db.attendance.findMany({
      where: {
        tenantId,
        status: 'ABSENT',
        date: new Date(Date.UTC(y!, m! - 1, d!)),
      },
      include: { employee: { select: { name: true } } },
      take: 50,
    });
    if (absentees.length > 0) {
      add(
        'EMPLOYEE_ACTIVITY',
        await notifyRoles(
          db,
          tenantId,
          managers,
          {
            type: 'EMPLOYEE_ACTIVITY',
            severity: 'INFO',
            title: `${absentees.length} employee${absentees.length === 1 ? '' : 's'} absent yesterday`,
            body: absentees.map((a: Db) => a.employee.name).join(', '),
            entityType: 'Attendance',
            dedupeKey: `absentees:${yesterday}`,
            metadata: { date: yesterday, count: absentees.length },
          },
          options,
        ),
      );
    }
  }
}

/**
 * Scheduled notification checks. With tenantId: that tenant only (manual
 * run-checks endpoint). Without: every tenant (worker daily job).
 * Idempotent per day via dedupe keys.
 */
export async function runNotificationChecks(
  db: Db,
  opts: { tenantId?: string; now?: Date; types?: string[] } & NotifyOptions = {},
): Promise<NotificationCheckSummary> {
  const now = opts.now ?? new Date();
  const tenants = opts.tenantId
    ? [{ id: opts.tenantId }]
    : await db.tenant.findMany({ select: { id: true }, take: 1000 });
  const byType: Record<string, number> = {};
  for (const tenant of tenants) {
    await checkTenant(db, tenant.id, now, opts, byType);
  }
  return {
    tenantsChecked: tenants.length,
    created: Object.values(byType).reduce((a, b) => a + b, 0),
    byType,
  };
}
