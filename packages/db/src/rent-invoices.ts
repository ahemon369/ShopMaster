import type { PrismaClient } from '@prisma/client';
import { createNotification, dhakaDateOf } from './notifications';

/**
 * Home Rent auto monthly invoices (Step 1/10, 2026-12-30).
 * Shared core used by: API summary/invoice-list load (worker paused,
 * Redis quota), manual generate endpoint, and the worker daily job
 * when it resumes. Idempotent per (lease, periodYear, periodMonth):
 * the unique index + existence check mean reruns create nothing.
 * Only ACTIVE leases covering the month are billed automatically;
 * manual generate keeps its ACTIVE+ENDED behaviour via `statuses`.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Tx = any;

const dateOnly = (v: Date | null): string | null => (v ? v.toISOString().slice(0, 10) : null);

function coversMonth(start: string, end: string | null, year: number, month: number): boolean {
  const key = `${year}-${String(month).padStart(2, '0')}`;
  const monthEnd = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  if (start > monthEnd) return false;
  if (end && end < `${key}-01`) return false;
  return true;
}

function dueDateUtc(year: number, month: number, dueDay: number): Date {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const day = Math.min(Math.max(1, Math.round(dueDay)), last);
  // Dhaka calendar date stored as UTC midnight (dhakaDateOnly pattern).
  return new Date(Date.UTC(year, month - 1, day));
}

async function nextInvoiceNumber(tx: Tx, tenantId: string): Promise<string> {
  await tx.$executeRaw`
    INSERT INTO "TenantCounter" ("id","tenantId","key","value","createdAt","updatedAt")
    VALUES (gen_random_uuid()::text, ${tenantId}, 'RENT_INVOICE', 0, now(), now())
    ON CONFLICT ("tenantId","key") DO NOTHING`;
  const rows = await tx.$queryRaw`
    SELECT "id","value" FROM "TenantCounter"
    WHERE "tenantId" = ${tenantId} AND "key" = 'RENT_INVOICE' FOR UPDATE`;
  const counter = rows[0];
  let next = counter.value as number;
  let number = '';
  for (;;) {
    next += 1;
    number = `RENT-${String(next).padStart(6, '0')}`;
    const clash = await tx.rentInvoice.findFirst({
      where: { tenantId, number },
      select: { id: true },
    });
    if (!clash) break;
  }
  await tx.tenantCounter.update({ where: { id: counter.id }, data: { value: next } });
  return number;
}

export interface RentGenerateResult {
  period: string;
  leases: number;
  created: number;
  skipped: number;
  numbers: string[];
}

export async function generateRentInvoicesForTenant(
  db: PrismaClient,
  tenantId: string,
  year: number,
  month: number,
  statuses: string[] = ['ACTIVE'],
): Promise<RentGenerateResult> {
  // Due annual increases land before billing so the new invoice
  // uses the increased rent.
  await applyRentIncreasesForTenant(db, tenantId);
  const leases = await db.rentalLease.findMany({
    where: { tenantId, deletedAt: null, status: { in: statuses as never } },
    select: { id: true, monthlyRent: true, dueDay: true, startDate: true, endDate: true },
  });
  const covering = leases.filter((l) =>
    coversMonth(dateOnly(l.startDate)!, dateOnly(l.endDate), year, month),
  );
  let created = 0;
  let skipped = 0;
  const numbers: string[] = [];
  await db.$transaction(async (tx: Tx) => {
    for (const lease of covering) {
      const existing = await tx.rentInvoice.findFirst({
        where: { tenantId, leaseId: lease.id, periodYear: year, periodMonth: month },
        select: { id: true },
      });
      if (existing) {
        skipped += 1;
        continue;
      }
      const rent = lease.monthlyRent.toString();
      const invoice = await tx.rentInvoice.create({
        data: {
          tenantId,
          leaseId: lease.id,
          number: await nextInvoiceNumber(tx, tenantId),
          periodYear: year,
          periodMonth: month,
          dueDate: dueDateUtc(year, month, lease.dueDay),
          rentAmount: rent,
          utilityAmount: '0',
          totalAmount: rent,
          paidAmount: '0',
          dueAmount: rent,
          status: 'UNPAID',
        },
      });
      created += 1;
      numbers.push(invoice.number);
    }
  });
  return {
    period: `${year}-${String(month).padStart(2, '0')}`,
    leases: covering.length,
    created,
    skipped,
    numbers,
  };
}

/** Settings toggle: autoGenerateRent, default ON when unset. */
export function autoGenerateRentEnabled(settings: unknown): boolean {
  if (!settings || typeof settings !== 'object') return true;
  return (settings as Record<string, unknown>).autoGenerateRent !== false;
}

/**
 * Worker daily job: current Dhaka month invoices for every tenant
 * with the toggle on. Tenants without leases cost one query each.
 */
export async function runAutoRentInvoices(
  db: PrismaClient,
  now = new Date(),
): Promise<{ tenantsChecked: number; created: number; skipped: number }> {
  const today = dhakaDateOf(now);
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const tenants = await db.tenant.findMany({ select: { id: true, settings: true } });
  let created = 0;
  let skipped = 0;
  let tenantsChecked = 0;
  for (const tenant of tenants) {
    if (!autoGenerateRentEnabled(tenant.settings)) continue;
    tenantsChecked += 1;
    const result = await generateRentInvoicesForTenant(db, tenant.id, year, month);
    created += result.created;
    skipped += result.skipped;
  }
  return { tenantsChecked, created, skipped };
}

/**
 * Step 5 rent increase schedule: apply due annual increases for a
 * tenant's ACTIVE leases (compound catch-up, +1yr per application),
 * notify once per lease+date applied. Row-locked per lease so
 * concurrent summary loads cannot double-apply. Returns count.
 * Math duplicated from @shopmaster/shared applyRentIncrease (db
 * package cannot import shared without a cycle check — keep in sync).
 */
export async function applyRentIncreasesForTenant(
  db: PrismaClient,
  tenantId: string,
  today = dhakaDateOf(new Date()),
): Promise<{ applied: number; leases: number }> {
  const due = await db.rentalLease.findMany({
    where: {
      tenantId,
      deletedAt: null,
      status: 'ACTIVE',
      annualIncreasePercent: { gt: 0 },
      nextIncreaseDate: { not: null, lte: new Date(`${today}T00:00:00.000Z`) },
    },
    select: { id: true },
  });
  let applied = 0;
  let leases = 0;
  for (const { id } of due) {
    const result = await db.$transaction(async (tx: Tx) => {
      const locked = await tx.$queryRaw`
        SELECT "id", "monthlyRent"::text AS "monthlyRent",
               "annualIncreasePercent"::text AS "annualIncreasePercent",
               "nextIncreaseDate"::text AS "nextIncreaseDate"
        FROM "RentalLease"
        WHERE "id" = ${id} AND "tenantId" = ${tenantId}
          AND "deletedAt" IS NULL AND "status" = 'ACTIVE' FOR UPDATE`;
      const row = locked[0];
      if (!row || !row.nextIncreaseDate) return null;
      const percent = Number(row.annualIncreasePercent);
      if (!(percent > 0)) return null;
      let rentPoisha = Math.round(Number(row.monthlyRent) * 100);
      const oldRentPoisha = rentPoisha;
      let next = String(row.nextIncreaseDate).slice(0, 10);
      const firstDate = next;
      let count = 0;
      while (next <= today && count < 50) {
        rentPoisha = Math.round(rentPoisha * (1 + percent / 100));
        const [y = 0, m = 1, d = 1] = next.split('-').map(Number);
        const last = new Date(Date.UTC(y + 1, m, 0)).getUTCDate();
        next = `${y + 1}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
        count += 1;
      }
      if (count === 0) return null;
      await tx.rentalLease.updateMany({
        where: { id, tenantId },
        data: {
          monthlyRent: (rentPoisha / 100).toFixed(2),
          nextIncreaseDate: new Date(`${next}T00:00:00.000Z`),
        },
      });
      return { count, oldRentPoisha, rentPoisha, firstDate, next, percent };
    });
    if (!result) continue;
    applied += result.count;
    leases += 1;
    const lease = await db.rentalLease.findFirst({
      where: { id, tenantId },
      select: {
        unit: { select: { name: true, property: { select: { name: true } } } },
        rentalTenant: { select: { name: true } },
      },
    }).catch(() => null);
    await createNotification(db, {
      tenantId,
      type: 'RENT_INCREASE',
      severity: 'INFO',
      title: `Rent increased ${result.percent}%: ${lease?.unit?.property?.name ?? ''} · ${lease?.unit?.name ?? ''}`,
      body: `${lease?.rentalTenant?.name ?? ''} — monthly rent ${(result.oldRentPoisha / 100).toFixed(2)} -> ${(result.rentPoisha / 100).toFixed(2)} from ${result.firstDate}. Next increase ${result.next}.`,
      entityType: 'RentalLease',
      entityId: id,
      dedupeKey: `rent-increase:${id}:${result.firstDate}`,
      metadata: { percent: result.percent, applied: result.count, nextIncreaseDate: result.next },
    }).catch(() => undefined);
  }
  return { applied, leases };
}
