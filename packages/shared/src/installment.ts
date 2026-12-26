/**
 * Installment (kisti) schedule math. Money is integer poisha; the financed
 * amount is split equally across months and the exact poisha remainder
 * lands on the LAST installment, so rows always sum to the financed total.
 * Dates are YYYY-MM-DD business dates; monthly steps clamp to month end
 * (31 Jan -> 28 Feb -> 31 Mar, computed from the start date each time).
 */

export interface InstallmentScheduleRow {
  sequence: number;
  dueDate: string;
  amountPoisha: number;
}

export type InstallmentRowStatus = 'PENDING' | 'PARTIAL' | 'PAID' | 'OVERDUE';

export function addMonthsClamped(date: string, months: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) throw new Error(`Invalid date: ${date} (expected YYYY-MM-DD)`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  const clamped = Math.min(day, lastDay);
  const mm = String(target.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(clamped).padStart(2, '0');
  return `${target.getUTCFullYear()}-${mm}-${dd}`;
}

export function buildInstallmentSchedule(input: {
  financedPoisha: number;
  months: number;
  /** First installment due date (YYYY-MM-DD). */
  startDate: string;
}): InstallmentScheduleRow[] {
  const { financedPoisha, months, startDate } = input;
  if (!Number.isInteger(financedPoisha) || financedPoisha <= 0) {
    throw new Error('Financed amount must be positive integer poisha');
  }
  if (!Number.isInteger(months) || months < 1 || months > 60) {
    throw new Error('Months must be an integer between 1 and 60');
  }
  if (financedPoisha < months) {
    throw new Error('Financed amount is too small for that many installments');
  }
  const base = Math.floor(financedPoisha / months);
  return Array.from({ length: months }, (_, i) => ({
    sequence: i + 1,
    dueDate: addMonthsClamped(startDate, i),
    amountPoisha: i === months - 1 ? financedPoisha - base * (months - 1) : base,
  }));
}

/** OVERDUE is computed at read time (never stored, so it cannot go stale). */
export function installmentRowStatus(input: {
  amountPoisha: number;
  paidPoisha: number;
  dueDate: string;
  /** Business today, YYYY-MM-DD. */
  today: string;
}): InstallmentRowStatus {
  if (input.paidPoisha >= input.amountPoisha) return 'PAID';
  if (input.dueDate < input.today) return 'OVERDUE';
  if (input.paidPoisha > 0) return 'PARTIAL';
  return 'PENDING';
}
