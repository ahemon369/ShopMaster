/**
 * Business timestamps are always shown in Asia/Dhaka, regardless of the
 * viewer's device timezone — matching Reports/Day closing business dates.
 * (A sale at 22:52 UTC is 04:52 next day in Dhaka, not the previous date.)
 */
export const BUSINESS_TIME_ZONE = 'Asia/Dhaka';
export const SUPPORTED_TIME_ZONES = ['Asia/Dhaka', 'Asia/Qatar'] as const;
export function normalizeTimeZone(tz?: string | null): string {
  return tz === 'Asia/Qatar' ? 'Asia/Qatar' : 'Asia/Dhaka';
}
export function todayInTimeZone(tz?: string | null): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: normalizeTimeZone(tz) }).format(new Date());
}

export function formatDhakaDateTime(value: string | number | Date, tz?: string | null): string {
  return new Date(value).toLocaleString('en-GB', { timeZone: normalizeTimeZone(tz) });
}

export function formatDhakaDate(value: string | number | Date, tz?: string | null): string {
  return new Date(value).toLocaleDateString('en-GB', { timeZone: normalizeTimeZone(tz) });
}

export function formatDhakaTime(value: string | number | Date, tz?: string | null): string {
  return new Date(value).toLocaleTimeString('en-GB', { timeZone: normalizeTimeZone(tz) });
}
