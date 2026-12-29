/**
 * Money is always integer minor units (100 minor = 1 major) in the DB
 * and API — poisha for BDT, dirham for QAR. Formatting/parsing happens
 * only at the edges (UI, imports). Amounts are never converted between
 * currencies; the business currency only changes display (rental +
 * settings label — shop/POS pages keep ৳).
 */

export const BUSINESS_CURRENCIES = ['BDT', 'QAR'] as const;
export type BusinessCurrency = (typeof BUSINESS_CURRENCIES)[number];

/** Stored/unknown currency -> supported code; anything else is BDT (BD default). */
export function normalizeCurrency(value: unknown): BusinessCurrency {
  return value === 'QAR' ? 'QAR' : 'BDT';
}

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

/** Format minor units in the business currency: BDT "৳12,34,567.89"
 * (lakh grouping), QAR "QAR 1,234,567.89" (western grouping). */
export function formatMoneyMinor(minor: number, currency: BusinessCurrency | string): string {
  assertPoisha(minor);
  if (normalizeCurrency(currency) === 'BDT') return formatBDT(minor);
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  const major = Math.floor(abs / 100);
  const rem = abs % 100;
  return `${sign}QAR ${major.toLocaleString('en-US')}.${rem.toString().padStart(2, '0')}`;
}

/** Format a major-unit amount (Decimal string/number, e.g. "3500.00")
 * in the business currency — rental UI/receipt/contract display. */
export function formatMoneyAmount(
  value: string | number,
  currency: BusinessCurrency | string,
): string {
  const major = typeof value === 'string' ? Number(value) : value;
  if (!Number.isFinite(major)) return formatMoneyMinor(0, currency);
  return formatMoneyMinor(Math.round(major * 100), currency);
}

const ONES = [
  'Zero',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const SCALES = ['', 'Thousand', 'Million', 'Billion', 'Trillion'];

function underThousandWords(value: number): string {
  const parts: string[] = [];
  const hundreds = Math.floor(value / 100);
  const rest = value % 100;
  if (hundreds > 0) parts.push(`${ONES[hundreds]} Hundred`);
  if (rest >= 20) {
    const tens = TENS[Math.floor(rest / 10)]!;
    parts.push(rest % 10 > 0 ? `${tens}-${ONES[rest % 10]}` : tens);
  } else if (rest > 0) {
    parts.push(ONES[rest]!);
  }
  return parts.join(' ');
}

/** English words for a non-negative integer, e.g. 3500 ->
 * "Three Thousand Five Hundred". Western scales (contract wording). */
export function numberToWords(value: number): string {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`numberToWords needs a non-negative integer, got ${value}`);
  }
  if (value === 0) return 'Zero';
  const groups: string[] = [];
  let remaining = value;
  let scale = 0;
  while (remaining > 0) {
    const group = remaining % 1000;
    if (group > 0) {
      const words = underThousandWords(group);
      groups.unshift(scale > 0 ? `${words} ${SCALES[scale]}` : words);
    }
    remaining = Math.floor(remaining / 1000);
    scale += 1;
    if (scale >= SCALES.length && remaining > 0) throw new Error('Amount too large for words');
  }
  return groups.join(' ');
}

/**
 * Amount in words for contracts/receipts, from minor units:
 * QAR 350000 -> "Three Thousand Five Hundred Qatari Riyal only";
 * BDT 1500000 -> "Fifteen Thousand Taka only". Fractional minor units
 * are named (dirham/poisha) when present.
 */
export function moneyInWords(minor: number, currency: BusinessCurrency | string): string {
  assertPoisha(minor);
  const code = normalizeCurrency(currency);
  const majorName = code === 'QAR' ? 'Qatari Riyal' : 'Taka';
  const minorName = code === 'QAR' ? 'Dirham' : 'Poisha';
  const sign = minor < 0 ? 'Minus ' : '';
  const abs = Math.abs(minor);
  const major = Math.floor(abs / 100);
  const rem = abs % 100;
  const base = `${sign}${numberToWords(major)} ${majorName}`;
  return rem > 0 ? `${base} and ${numberToWords(rem)} ${minorName} only` : `${base} only`;
}
