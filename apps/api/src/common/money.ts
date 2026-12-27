/**
 * Money helpers (Phase 10 extraction of the Phase 7 helpers).
 * All server arithmetic is integer poisha; Decimal(14,2) taka is only the
 * storage/serialization format (poisha / 100, exact — no float drift).
 */
import { formatBDT, formatTakaBDT } from '@shopmaster/shared';

/** Notification/display money: poisha -> "৳25,649.05" (lakh grouping). */
export const bdt = (poisha: number): string => formatBDT(poisha);
/** Notification/display money from a Decimal taka string/number. */
export const bdtTaka = (value: string | number): string => formatTakaBDT(value);

export const dec = (poisha: number): string => (poisha / 100).toFixed(2);
export const poishaOf = (value: unknown): number => Math.round(Number(value ?? 0) * 100);
export const pctOf = (basePoisha: number, percent: number): number =>
  Math.round((basePoisha * percent) / 100);
