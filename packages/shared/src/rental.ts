/**
 * Home Rent plan math (2026-12-29). All amounts integer poisha.
 * A monthly rent invoice = lease rent + utility/other charges;
 * payments may be partial, due never goes negative.
 */
export type RentInvoiceStatus = 'UNPAID' | 'PARTIAL' | 'PAID' | 'VOID';

export interface RentInvoiceTotals {
  rentPoisha: number;
  chargesPoisha: number;
  totalPoisha: number;
  paidPoisha: number;
  duePoisha: number;
  status: Exclude<RentInvoiceStatus, 'VOID'>;
}

export function rentInvoiceTotals(input: {
  rentPoisha: number;
  chargePoishaList: readonly number[];
  paidPoisha: number;
}): RentInvoiceTotals {
  const rentPoisha = Math.max(0, Math.round(input.rentPoisha));
  const chargesPoisha = input.chargePoishaList.reduce(
    (sum, value) => sum + Math.max(0, Math.round(value)),
    0,
  );
  const totalPoisha = rentPoisha + chargesPoisha;
  const paidPoisha = Math.min(totalPoisha, Math.max(0, Math.round(input.paidPoisha)));
  const duePoisha = totalPoisha - paidPoisha;
  const status = duePoisha === 0 ? 'PAID' : paidPoisha > 0 ? 'PARTIAL' : 'UNPAID';
  return { rentPoisha, chargesPoisha, totalPoisha, paidPoisha, duePoisha, status };
}

/** Days in a calendar month (month 1-12). */
export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Due date YYYY-MM-DD: lease dueDay clamped to the month's last day. */
export function rentDueDate(year: number, month: number, dueDay: number): string {
  const day = Math.min(Math.max(1, Math.round(dueDay)), daysInMonth(year, month));
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** "2026-12" period key for a year/month pair. */
export function rentPeriodKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`;
}

/** Parse a YYYY-MM period; null when invalid. */
export function parseRentPeriod(value: string): { year: number; month: number } | null {
  const match = /^(\d{4})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12 || year < 2000 || year > 2100) return null;
  return { year, month };
}

/**
 * Does a lease cover any day of the given month? Dates are YYYY-MM-DD
 * strings (Dhaka calendar dates), so lexicographic compare is exact.
 */
export function leaseCoversMonth(
  startDate: string,
  endDate: string | null,
  year: number,
  month: number,
): boolean {
  const monthStart = rentPeriodKey(year, month) + '-01';
  const monthEnd = rentDueDate(year, month, 31);
  if (startDate > monthEnd) return false;
  if (endDate && endDate < monthStart) return false;
  return true;
}
