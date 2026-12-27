/**
 * Business timestamps are always shown in Asia/Dhaka, regardless of the
 * viewer's device timezone — matching Reports/Day closing business dates.
 * (A sale at 22:52 UTC is 04:52 next day in Dhaka, not the previous date.)
 */
export const BUSINESS_TIME_ZONE = 'Asia/Dhaka';

export function formatDhakaDateTime(value: string | number | Date): string {
  return new Date(value).toLocaleString('en-GB', { timeZone: BUSINESS_TIME_ZONE });
}

export function formatDhakaDate(value: string | number | Date): string {
  return new Date(value).toLocaleDateString('en-GB', { timeZone: BUSINESS_TIME_ZONE });
}

export function formatDhakaTime(value: string | number | Date): string {
  return new Date(value).toLocaleTimeString('en-GB', { timeZone: BUSINESS_TIME_ZONE });
}
