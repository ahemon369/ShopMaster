/**
 * Money is always integer poisha (1 BDT = 100 poisha) in the DB and API.
 * Formatting/parsing happens only at the edges (UI, imports).
 */

export function takaToPoisha(taka: number): number {
  if (!Number.isFinite(taka)) throw new Error('Invalid taka amount');
  return Math.round(taka * 100);
}

export function poishaToTaka(poisha: number): number {
  assertPoisha(poisha);
  return poisha / 100;
}

export function assertPoisha(poisha: number): void {
  if (!Number.isInteger(poisha)) {
    throw new Error(`Money must be integer poisha, got ${poisha}`);
  }
}

/** Format poisha as BDT, e.g. 123456 -> "৳1,234.56". */
export function formatBDT(poisha: number): string {
  assertPoisha(poisha);
  const sign = poisha < 0 ? '-' : '';
  const abs = Math.abs(poisha);
  const taka = Math.floor(abs / 100);
  const rem = abs % 100;
  const grouped = taka.toLocaleString('en-IN'); // lakh-style grouping used in BD
  return `${sign}৳${grouped}.${rem.toString().padStart(2, '0')}`;
}

/** Format a taka amount (Decimal string/number, e.g. "25649.05") as
 * "৳25,649.05" with lakh grouping — notification/UI text. */
export function formatTakaBDT(value: string | number): string {
  const taka = typeof value === 'string' ? Number(value) : value;
  if (!Number.isFinite(taka)) return '৳0.00';
  return formatBDT(Math.round(taka * 100));
}

/** Parse a user-entered taka string ("1,234.5", "৳500") into integer poisha. */
export function parseTakaToPoisha(input: string): number {
  const cleaned = input.replace(/[৳,\s]/g, '');
  if (!/^-?\d+(\.\d{1,2})?$/.test(cleaned)) {
    throw new Error(`Invalid amount: ${input}`);
  }
  const negative = cleaned.startsWith('-');
  const [whole = '0', frac = ''] = cleaned.replace('-', '').split('.');
  const poisha = Number(whole) * 100 + Number(frac.padEnd(2, '0') || '0');
  return negative ? -poisha : poisha;
}
