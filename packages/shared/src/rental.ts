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

const CONTRACT_MONTHS = [
  'JANUARY',
  'FEBRUARY',
  'MARCH',
  'APRIL',
  'MAY',
  'JUNE',
  'JULY',
  'AUGUST',
  'SEPTEMBER',
  'OCTOBER',
  'NOVEMBER',
  'DECEMBER',
];

/** Tenancy-contract date: "2026-12-01" -> "01st DECEMBER 2026"
 * (Qatar paper-contract style). Null/invalid -> "". */
export function formatContractDate(value: string | null | undefined): string {
  if (!value) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return '';
  const year = match[1]!;
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return '';
  const suffix =
    day % 10 === 1 && day !== 11
      ? 'st'
      : day % 10 === 2 && day !== 12
        ? 'nd'
        : day % 10 === 3 && day !== 13
          ? 'rd'
          : 'th';
  return `${String(day).padStart(2, '0')}${suffix} ${CONTRACT_MONTHS[month - 1]} ${year}`;
}

/** "01st DECEMBER 2026 to 30th NOVEMBER 2027"; open-ended -> "from …". */
export function formatContractPeriod(
  startDate: string | null | undefined,
  endDate: string | null | undefined,
): string {
  const start = formatContractDate(startDate);
  const end = formatContractDate(endDate);
  if (start && end) return `${start} to ${end}`;
  if (start) return `from ${start}`;
  return end;
}

/** Whole days from a to b (YYYY-MM-DD); negative when b is past. */
export function daysBetweenDates(from: string, to: string): number {
  const parse = (v: string) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v.trim());
    return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : NaN;
  };
  return Math.round((parse(to) - parse(from)) / 86_400_000);
}

/** Add days to YYYY-MM-DD. */
export function addDaysToDate(value: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return value;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
  return d.toISOString().slice(0, 10);
}

/**
 * Lease-expiry alert bucket: 0 = expired (end date passed, still
 * active), 30/60/90 = expires within that many days, null = no alert.
 */
export function leaseExpiryBucket(daysLeft: number): 0 | 30 | 60 | 90 | null {
  if (daysLeft < 0) return 0;
  if (daysLeft <= 30) return 30;
  if (daysLeft <= 60) return 60;
  if (daysLeft <= 90) return 90;
  return null;
}

/**
 * Renewal period: starts the day after the old end date and runs the
 * same length as the old lease (inclusive). Null when no end date.
 */
export function leaseRenewalPeriod(
  startDate: string,
  endDate: string | null,
): { startDate: string; endDate: string } | null {
  if (!endDate) return null;
  const lengthDays = daysBetweenDates(startDate, endDate);
  if (lengthDays < 0) return null;
  const start = addDaysToDate(endDate, 1);
  return { startDate: start, endDate: addDaysToDate(start, lengthDays) };
}

/** Add whole years to YYYY-MM-DD (Feb 29 clamps to Feb 28). */
export function addYearsToDate(value: string, years: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return value;
  const year = Number(m[1]) + years;
  const month = Number(m[2]);
  const day = Math.min(Number(m[3]), daysInMonth(year, month));
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export interface RentIncreaseResult {
  applied: number;
  rentPoisha: number;
  nextIncreaseDate: string | null;
}

/**
 * Auto rent increase: while nextIncreaseDate <= today, compound rent
 * by annualIncreasePercent (rounded to poisha each year) and push the
 * date +1 year. Catch-up applies every missed year exactly once.
 */
export function applyRentIncrease(input: {
  rentPoisha: number;
  annualIncreasePercent: number;
  nextIncreaseDate: string | null;
  today: string;
}): RentIncreaseResult {
  let rentPoisha = Math.max(0, Math.round(input.rentPoisha));
  let next = input.nextIncreaseDate;
  let applied = 0;
  if (!(input.annualIncreasePercent > 0) || !next) {
    return { applied, rentPoisha, nextIncreaseDate: next };
  }
  while (next <= input.today && applied < 50) {
    rentPoisha = Math.round(rentPoisha * (1 + input.annualIncreasePercent / 100));
    next = addYearsToDate(next, 1);
    applied += 1;
  }
  return { applied, rentPoisha, nextIncreaseDate: next };
}

/** Default first increase date: one year after lease start. */
export function defaultNextIncreaseDate(startDate: string): string {
  return addYearsToDate(startDate, 1);
}

export interface LateFeeSettings {
  /** % of rent amount; used when no flat amount is set. */
  percent: number;
  /** Flat fee in poisha; wins over percent when > 0. */
  flatPoisha: number;
  /** Days after dueDate before the fee lands. */
  graceDays: number;
}

/** Late fee for one invoice (Step 8): flat amount if set, else
 * percent of the rent amount. 0 = late fee off. Integer poisha. */
export function lateFeePoisha(input: {
  rentPoisha: number;
  percent: number;
  flatPoisha: number;
}): number {
  const flat = Math.max(0, Math.round(input.flatPoisha));
  if (flat > 0) return flat;
  if (!(input.percent > 0)) return 0;
  return Math.round((Math.max(0, input.rentPoisha) * input.percent) / 100);
}

/** Overdue past grace: today strictly after dueDate + graceDays. */
export function isLateFeeDue(dueDate: string, today: string, graceDays: number): boolean {
  return daysBetweenDates(dueDate, today) > Math.max(0, Math.round(graceDays));
}

export interface RentalProfitTotals {
  billedPoisha: number;
  /** Cash actually received in the period (incl. old dues). */
  collectedPoisha: number;
  /** Still unpaid on invoices billed (due) in the period. */
  duePoisha: number;
  maintenancePoisha: number;
  /** collected - maintenance (cash-basis owner profit). */
  netPoisha: number;
  /** collected / billed * 100, 1dp; can exceed 100 when old dues
   * are collected in the period. 0 when nothing was billed. */
  collectionRatePercent: number;
}

/** Owner/property profit row math (Step 6). All integer poisha. */
export function rentalProfitTotals(input: {
  billedPoisha: number;
  collectedPoisha: number;
  duePoisha: number;
  maintenancePoisha: number;
}): RentalProfitTotals {
  const billedPoisha = Math.max(0, Math.round(input.billedPoisha));
  const collectedPoisha = Math.max(0, Math.round(input.collectedPoisha));
  const duePoisha = Math.max(0, Math.round(input.duePoisha));
  const maintenancePoisha = Math.max(0, Math.round(input.maintenancePoisha));
  return {
    billedPoisha,
    collectedPoisha,
    duePoisha,
    maintenancePoisha,
    netPoisha: collectedPoisha - maintenancePoisha,
    collectionRatePercent:
      billedPoisha > 0 ? Math.round((collectedPoisha / billedPoisha) * 1000) / 10 : 0,
  };
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** "December 2026" for a rent period. */
export function rentPeriodLabel(year: number, month: number): string {
  return `${MONTH_NAMES[Math.min(12, Math.max(1, month)) - 1]} ${year}`;
}

/**
 * Bulk WhatsApp rent-due reminder message (Step 10). Pure text —
 * sending is one-tap wa.me per tenant by the owner; there is no
 * WhatsApp API/auto-send. Amount is pre-formatted by the caller in
 * the business currency (QAR/BDT, never converted).
 */
export function rentReminderMessage(input: {
  tenantName: string;
  companyName: string;
  unitLabel?: string | null;
  dueAmountText: string;
  /** e.g. ["December 2026"] or ["November 2026", "December 2026"] */
  periods: string[];
  invoiceNumbers?: string[];
  oldestDueDate?: string | null;
}): string {
  const periods = input.periods.filter(Boolean);
  const periodText =
    periods.length === 0
      ? ''
      : periods.length === 1
        ? ` for ${periods[0]}`
        : ` for ${periods.slice(0, -1).join(', ')} and ${periods[periods.length - 1]}`;
  const unitText = input.unitLabel ? ` (${input.unitLabel})` : '';
  const invoiceText =
    input.invoiceNumbers && input.invoiceNumbers.length > 0
      ? ` Invoice: ${input.invoiceNumbers.join(', ')}.`
      : '';
  const dueText = input.oldestDueDate ? ` Due date: ${input.oldestDueDate}.` : '';
  const company = input.companyName.trim();
  return (
    `Assalamu alaikum ${input.tenantName.trim()}, your rent due is ${input.dueAmountText}` +
    `${periodText}${unitText}.${invoiceText}${dueText} ` +
    `Please pay at your earliest convenience. Thank you.` +
    (company ? ` — ${company}` : '')
  );
}
