import { randomUUID } from 'node:crypto';
import { dhakaDateOf, type EmailSender } from './notifications';

/**
 * Owner daily summary email (Step 2, 2026-12-26). Shared core like the
 * Phase 13 notification checks: the worker's BullMQ repeatable job
 * (daily 08:00 Asia/Dhaka) and the API test endpoint
 * (POST /notifications/daily-summary/test) both call this, so the numbers
 * and dedupe behavior are identical.
 *
 * - Summary covers YESTERDAY in Asia/Dhaka, all branches of the tenant.
 * - Metric definitions match dashboard/accounting: sales = COMPLETED or
 *   PARTIALLY_RETURNED, not soft-deleted; revenue = SUM(totalAmount);
 *   COGS = SUM(costTotalPoisha/100 or quantity x costPrice);
 *   gross = revenue - COGS; net = gross - POSTED expenses + POSTED other
 *   income; collected = customer Payment IN (sale/baki) − sale-linked Payment OUT
 *   (refunds/void reversals) that day — net, same as dashboard/reports.
 * - Dedupe: one EMAIL Notification row per (tenant, owner user,
 *   `daily-summary:<date>:email`) is claimed BEFORE sending (unique
 *   tenantId+recipientKey+dedupeKey), so a rerun/overlap can never
 *   double-send. A previous FAILED row may be re-claimed atomically for
 *   retry; a SENT row always blocks. `not_configured` removes the claim
 *   so a later run (once mail is configured) can still send — nothing is
 *   ever marked SENT unless the provider accepted it.
 * - The test trigger bypasses the daily dedupe key (unique test key) so
 *   owners can verify delivery any time; it still logs an honest
 *   SENT/FAILED row.
 * - Toggle: Tenant.settings.dailySummaryEmail (JSON settings, default
 *   true). The scheduled job respects it; the explicit test endpoint
 *   sends regardless (the owner asked for it just now).
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Dhaka calendar date (YYYY-MM-DD) of yesterday relative to `now`. */
export function dhakaYesterday(now: Date): string {
  return dhakaDateOf(new Date(now.getTime() - DAY_MS));
}

/** UTC instant of Dhaka midnight starting a YYYY-MM-DD Dhaka date. */
export function dhakaDayStartUtc(date: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!) - DHAKA_OFFSET_MS);
}

/** UTC wall-clock string for raw SQL timestamp binds (see dashboard). */
const utcWall = (d: Date): string => d.toISOString().slice(0, 19).replace('T', ' ');

const poishaOf = (v: unknown): number => Math.round(Number(v ?? 0) * 100);

/** 123456 -> "৳1,234.56" (lakh grouping, mirrors @shopmaster/shared formatBDT). */
export function formatSummaryBDT(poisha: number): string {
  const sign = poisha < 0 ? '-' : '';
  const abs = Math.abs(Math.round(poisha));
  const taka = Math.floor(abs / 100);
  const rem = abs % 100;
  return `${sign}৳${taka.toLocaleString('en-IN')}.${rem.toString().padStart(2, '0')}`;
}

export interface DailySummaryData {
  /** Dhaka date covered, YYYY-MM-DD. */
  date: string;
  orders: number;
  /** SUM(Sale.subtotal) poisha — gross merchandise value. */
  totalSalesPoisha: number;
  /** SUM(Sale.totalAmount) poisha — net of discount, incl. tax. */
  revenuePoisha: number;
  cogsPoisha: number;
  grossProfitPoisha: number;
  expensesPoisha: number;
  otherIncomePoisha: number;
  netProfitPoisha: number;
  /** SUM(Payment IN) that day, poisha. */
  collectedPoisha: number;
  /** Outstanding customer baki right now (not just that day). */
  customerDuePoisha: number;
  customersWithDue: number;
  lowStockCount: number;
  topProduct: { name: string; quantity: number; valuePoisha: number } | null;
}

export async function computeDailySummary(
  db: Db,
  tenantId: string,
  date: string,
): Promise<DailySummaryData> {
  const start = dhakaDayStartUtc(date);
  const end = new Date(start.getTime() + DAY_MS);
  const saleWhere = {
    tenantId,
    status: { in: ['COMPLETED', 'PARTIALLY_RETURNED'] },
    deletedAt: null,
    soldAt: { gte: start, lt: end },
  };
  const [sales, cogsRows, expenses, income, collectedIn, refundsOut, due, lowRows, top] = await Promise.all([
    db.sale.aggregate({
      where: saleWhere,
      _sum: { subtotal: true, totalAmount: true },
      _count: { _all: true },
    }),
    db.$queryRawUnsafe(
      `SELECT COALESCE(SUM(COALESCE(si."costTotalPoisha" / 100.0, si."quantity" * si."costPrice")), 0) AS cogs
       FROM "SaleItem" si JOIN "Sale" s ON s."id" = si."saleId"
       WHERE si."tenantId" = $1 AND s."status" IN ('COMPLETED', 'PARTIALLY_RETURNED')
         AND s."deletedAt" IS NULL
         AND s."soldAt" >= $2::timestamp AND s."soldAt" < $3::timestamp`,
      tenantId,
      utcWall(start),
      utcWall(end),
    ) as Promise<{ cogs: unknown }[]>,
    db.expense.aggregate({
      where: { tenantId, deletedAt: null, status: 'POSTED', expenseDate: { gte: start, lt: end } },
      _sum: { amount: true },
    }),
    db.incomeEntry.aggregate({
      where: { tenantId, status: 'POSTED', incomeDate: { gte: start, lt: end } },
      _sum: { amount: true },
    }),
    db.payment.aggregate({
      where: {
        tenantId,
        direction: 'IN',
        paidAt: { gte: start, lt: end },
        OR: [{ saleId: { not: null } }, { customerId: { not: null } }],
      },
      _sum: { amount: true },
    }),
    db.payment.aggregate({
      where: {
        tenantId,
        direction: 'OUT',
        paidAt: { gte: start, lt: end },
        saleId: { not: null },
      },
      _sum: { amount: true },
    }),
    db.customer.aggregate({
      where: { tenantId, deletedAt: null, currentBalance: { gt: 0 } },
      _sum: { currentBalance: true },
      _count: { _all: true },
    }),
    db.$queryRawUnsafe(
      `SELECT COUNT(*) AS count FROM "Product" p CROSS JOIN "Branch" b
       LEFT JOIN "BranchStock" bs ON bs."branchId"=b."id" AND bs."productId"=p."id" AND bs."variantId" IS NULL
       WHERE p."tenantId"=$1 AND b."tenantId"=$1 AND b."deletedAt" IS NULL AND b."isActive"=true
         AND p."isActive"=true AND p."deletedAt" IS NULL AND p."trackStock"=true
         AND COALESCE(bs."quantity",0) <= p."reorderLevel"`,
      tenantId,
    ) as Promise<{ count: bigint }[]>,
    db.saleItem.groupBy({
      by: ['productId', 'productName'],
      where: {
        tenantId,
        sale: {
          status: { in: ['COMPLETED', 'PARTIALLY_RETURNED'] },
          deletedAt: null,
          soldAt: { gte: start, lt: end },
        },
      },
      _sum: { quantity: true, lineTotal: true },
      orderBy: { _sum: { quantity: 'desc' } },
      take: 1,
    }),
  ]);

  const revenuePoisha = poishaOf(sales._sum.totalAmount);
  const cogsPoisha = poishaOf(cogsRows[0]?.cogs);
  const grossProfitPoisha = revenuePoisha - cogsPoisha;
  const expensesPoisha = poishaOf(expenses._sum.amount);
  const otherIncomePoisha = poishaOf(income._sum.amount);
  const topRow = top[0];
  return {
    date,
    orders: sales._count._all,
    totalSalesPoisha: poishaOf(sales._sum.subtotal),
    revenuePoisha,
    cogsPoisha,
    grossProfitPoisha,
    expensesPoisha,
    otherIncomePoisha,
    netProfitPoisha: grossProfitPoisha - expensesPoisha + otherIncomePoisha,
    collectedPoisha: poishaOf(collectedIn._sum.amount) - poishaOf(refundsOut._sum.amount),
    customerDuePoisha: poishaOf(due._sum.currentBalance),
    customersWithDue: due._count._all,
    lowStockCount: Number(lowRows[0]?.count ?? 0),
    topProduct: topRow
      ? {
          name: topRow.productName,
          quantity: topRow._sum.quantity ?? 0,
          valuePoisha: poishaOf(topRow._sum.lineTotal),
        }
      : null,
  };
}

/** Plain-text owner email (Bengali + English mix, BD shopkeeper style). */
export function formatDailySummaryEmail(
  shopName: string,
  s: DailySummaryData,
): { subject: string; text: string } {
  const subject = `${shopName} — গতকালের সারসংক্ষেপ / Daily summary (${s.date})`;
  const lines = [
    `আসসালামু আলাইকুম,`,
    ``,
    `${shopName}-এর ${s.date} তারিখের হিসাব (Asia/Dhaka):`,
    ``,
    `মোট বিক্রি (Total sales): ${formatSummaryBDT(s.revenuePoisha)} (${s.orders}টি অর্ডার)`,
    `আদায় (Collected): ${formatSummaryBDT(s.collectedPoisha)}`,
    `মোট লাভ (Gross profit): ${formatSummaryBDT(s.grossProfitPoisha)}`,
    `খরচ (Expenses): ${formatSummaryBDT(s.expensesPoisha)}`,
  ];
  if (s.otherIncomePoisha !== 0) {
    lines.push(`অন্যান্য আয় (Other income): ${formatSummaryBDT(s.otherIncomePoisha)}`);
  }
  lines.push(
    `নিট লাভ (Net profit): ${formatSummaryBDT(s.netProfitPoisha)}`,
    ``,
    `ক্রেতার বাকি (Customer due): ${formatSummaryBDT(s.customerDuePoisha)} (${s.customersWithDue} জন ক্রেতা)`,
    `কম মজুদ (Low stock): ${s.lowStockCount}টি আইটেম`,
  );
  if (s.topProduct) {
    lines.push(
      `সবচেয়ে বেশি বিক্রি (Top product): ${s.topProduct.name} — ${s.topProduct.quantity}টি (${formatSummaryBDT(s.topProduct.valuePoisha)})`,
    );
  }
  lines.push(
    ``,
    `বিস্তারিত দেখতে ShopMaster ড্যাশবোর্ডে লগইন করুন।`,
    `— ShopMaster`,
    ``,
    `(এই ইমেইল বন্ধ করতে Settings থেকে "Daily summary email" অফ করুন।)`,
  );
  return { subject, text: lines.join('\n') };
}

export type DailySummaryStatus =
  | 'sent'
  | 'failed'
  | 'not_configured'
  | 'duplicate'
  | 'skipped_disabled'
  | 'skipped_no_owner'
  | 'skipped_inactive';

export interface DailySummaryResult {
  tenantId: string;
  date: string;
  status: DailySummaryStatus;
  /** Owner emails attempted (empty when skipped). */
  recipients: string[];
  summary?: DailySummaryData;
}

async function claimEmailRow(
  db: Db,
  tenantId: string,
  userId: string,
  dedupeKey: string,
  title: string,
  body: string,
): Promise<'claimed' | 'duplicate'> {
  const inserted: number = await db.$executeRawUnsafe(
    `INSERT INTO "Notification"
       ("id","tenantId","userId","type","severity","title","body","channel","status",
        "dedupeKey","recipientKey","sentAt","createdAt","updatedAt")
     VALUES ($1,$2,$3,'DAILY_SUMMARY','INFO',$4,$5,'EMAIL','FAILED',$6,$3,NOW(),NOW(),NOW())
     ON CONFLICT ("tenantId","recipientKey","dedupeKey") DO NOTHING`,
    randomUUID(),
    tenantId,
    userId,
    title,
    body,
    dedupeKey,
  );
  if (inserted > 0) return 'claimed';
  // Existing row: SENT blocks forever; FAILED may be re-claimed atomically
  // (sentAt compare-and-swap) so exactly one retry wins.
  const existing = await db.notification.findFirst({
    where: { tenantId, recipientKey: userId, dedupeKey },
    select: { id: true, status: true, sentAt: true },
  });
  if (!existing || existing.status === 'SENT') return 'duplicate';
  const reclaimed = await db.notification.updateMany({
    where: { id: existing.id, status: 'FAILED', sentAt: existing.sentAt },
    data: { title, body, sentAt: new Date() },
  });
  return reclaimed.count === 1 ? 'claimed' : 'duplicate';
}

/**
 * Send yesterday's summary to every active OWNER member of one tenant.
 * With `test: true` the settings toggle and daily dedupe are bypassed
 * (explicit owner request); delivery logging stays honest.
 */
export async function sendDailySummaryForTenant(
  db: Db,
  tenantId: string,
  opts: { emailSender: EmailSender; now?: Date; test?: boolean },
): Promise<DailySummaryResult> {
  const now = opts.now ?? new Date();
  const date = dhakaYesterday(now);
  const tenant = await db.tenant.findUnique({
    where: { id: tenantId },
    select: { id: true, name: true, status: true, settings: true },
  });
  if (!tenant) return { tenantId, date, status: 'skipped_inactive', recipients: [] };
  if (!opts.test) {
    if (tenant.status === 'SUSPENDED' || tenant.status === 'CANCELLED') {
      return { tenantId, date, status: 'skipped_inactive', recipients: [] };
    }
    const settings = (tenant.settings ?? {}) as { dailySummaryEmail?: boolean };
    if (settings.dailySummaryEmail === false) {
      return { tenantId, date, status: 'skipped_disabled', recipients: [] };
    }
  }
  const owners = await db.membership.findMany({
    where: { tenantId, status: 'ACTIVE', role: { name: 'OWNER' } },
    select: { userId: true, user: { select: { email: true } } },
  });
  const recipients = owners
    .map((o: Db) => ({ userId: o.userId as string, email: o.user?.email as string | undefined }))
    .filter((o: { email?: string }) => Boolean(o.email));
  if (recipients.length === 0) {
    return { tenantId, date, status: 'skipped_no_owner', recipients: [] };
  }

  const summary = await computeDailySummary(db, tenantId, date);
  const { subject, text } = formatDailySummaryEmail(tenant.name, summary);

  let sent = 0;
  let failed = 0;
  let notConfigured = 0;
  let duplicates = 0;
  const attempted: string[] = [];
  for (const owner of recipients) {
    const dedupeKey = opts.test
      ? `daily-summary:${date}:test:${randomUUID()}`
      : `daily-summary:${date}:email`;
    const claim = await claimEmailRow(db, tenantId, owner.userId, dedupeKey, subject, text);
    if (claim === 'duplicate') {
      duplicates += 1;
      continue;
    }
    attempted.push(owner.email!);
    const result = await opts.emailSender(owner.email!, subject, text).catch(() => 'failed' as const);
    if (result === 'sent') {
      sent += 1;
      await db.notification.updateMany({
        where: { tenantId, recipientKey: owner.userId, dedupeKey },
        data: { status: 'SENT', sentAt: new Date() },
      });
    } else if (result === 'not_configured') {
      notConfigured += 1;
      // Remove the claim: mail not configured is not a delivery failure of
      // this summary; a later run must be able to send it.
      await db.notification.deleteMany({
        where: { tenantId, recipientKey: owner.userId, dedupeKey },
      });
    } else {
      failed += 1;
      // Claim row already records FAILED honestly; refresh sentAt.
      await db.notification.updateMany({
        where: { tenantId, recipientKey: owner.userId, dedupeKey },
        data: { status: 'FAILED', sentAt: new Date() },
      });
    }
  }

  const status: DailySummaryStatus =
    sent > 0
      ? 'sent'
      : failed > 0
        ? 'failed'
        : notConfigured > 0
          ? 'not_configured'
          : duplicates > 0
            ? 'duplicate'
            : 'failed';
  return { tenantId, date, status, recipients: attempted, summary };
}

export interface DailySummaryRunSummary {
  tenantsChecked: number;
  sent: number;
  failed: number;
  notConfigured: number;
  duplicates: number;
  skipped: number;
}

/** Scheduled run: every non-suspended/cancelled tenant (worker daily job). */
export async function runDailySummaries(
  db: Db,
  opts: { emailSender: EmailSender; now?: Date },
): Promise<DailySummaryRunSummary> {
  const tenants = await db.tenant.findMany({
    where: { status: { in: ['TRIAL', 'ACTIVE', 'PAST_DUE'] } },
    select: { id: true },
    take: 1000,
  });
  const out: DailySummaryRunSummary = {
    tenantsChecked: tenants.length,
    sent: 0,
    failed: 0,
    notConfigured: 0,
    duplicates: 0,
    skipped: 0,
  };
  for (const tenant of tenants) {
    const result = await sendDailySummaryForTenant(db, tenant.id, opts);
    if (result.status === 'sent') out.sent += 1;
    else if (result.status === 'failed') out.failed += 1;
    else if (result.status === 'not_configured') out.notConfigured += 1;
    else if (result.status === 'duplicate') out.duplicates += 1;
    else out.skipped += 1;
  }
  return out;
}
