import { BadRequestException } from '@nestjs/common';

/**
 * Asia/Dhaka business-date helpers (UTC+6, no DST). Timestamps are stored
 * as UTC instants; reports bucket by Dhaka calendar dates.
 */
export const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;

/** Dhaka calendar date (YYYY-MM-DD) containing an instant. */
export function dhakaDateString(instant: Date): string {
  return new Date(instant.getTime() + DHAKA_OFFSET_MS).toISOString().slice(0, 10);
}

export function dhakaToday(now = new Date()): string {
  return dhakaDateString(now);
}

/** UTC instant of Dhaka midnight at the start of a YYYY-MM-DD Dhaka date. */
export function dhakaDayStartUtc(date: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!) - DHAKA_OFFSET_MS);
}

/** Date-only value stored for a Dhaka calendar date (UTC midnight). */
export function dhakaDateOnly(date: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!));
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}

export function assertValidDhakaDate(date: string, field = 'date'): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || dhakaDateString(dhakaDayStartUtc(date)) !== date) {
    throw new BadRequestException(`Invalid ${field}: ${date} (expected YYYY-MM-DD)`);
  }
}

export interface DhakaRange {
  from: string;
  to: string;
  /** UTC instants [start, end). */
  start: Date;
  end: Date;
  days: number;
}

/**
 * Resolve an inclusive Dhaka date range. Defaults: last 30 days ending
 * today when neither bound is sent; a single bound mirrors the other.
 */
export function resolveDhakaRange(
  fromInput?: string,
  toInput?: string,
  now = new Date(),
  maxDays = 366,
): DhakaRange {
  const today = dhakaToday(now);
  const to = toInput ?? today;
  const from = fromInput ?? (toInput ? toInput : addDays(today, -29));
  assertValidDhakaDate(from, 'from');
  assertValidDhakaDate(to, 'to');
  if (from > to) throw new BadRequestException('from must be on or before to');
  const start = dhakaDayStartUtc(from);
  const end = new Date(dhakaDayStartUtc(to).getTime() + DAY_MS);
  const days = Math.round((end.getTime() - start.getTime()) / DAY_MS);
  if (days > maxDays) throw new BadRequestException(`Date range must not exceed ${maxDays} days`);
  return { from, to, start, end, days };
}

export function previousDhakaRange(range: DhakaRange): DhakaRange {
  const end = range.start;
  const start = new Date(end.getTime() - range.days * DAY_MS);
  return {
    from: dhakaDateString(start),
    to: addDays(range.from, -1),
    start,
    end,
    days: range.days,
  };
}

/** Whole Dhaka days between a past instant's Dhaka date and today. */
export function dhakaAgeDays(instant: Date, now = new Date()): number {
  const todayStart = dhakaDayStartUtc(dhakaToday(now)).getTime();
  const thenStart = dhakaDayStartUtc(dhakaDateString(instant)).getTime();
  return Math.max(0, Math.floor((todayStart - thenStart) / DAY_MS));
}

export const AGING_BUCKETS = [
  { bucket: 'current', label: 'Current (0 days)' },
  { bucket: '1-30', label: '1–30 days' },
  { bucket: '31-60', label: '31–60 days' },
  { bucket: '61-90', label: '61–90 days' },
  { bucket: '90+', label: '90+ days' },
] as const;

export function agingBucketIndex(ageDays: number): number {
  return ageDays === 0 ? 0 : ageDays <= 30 ? 1 : ageDays <= 60 ? 2 : ageDays <= 90 ? 3 : 4;
}
