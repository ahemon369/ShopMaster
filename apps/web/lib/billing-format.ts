import type { MoneyAmount, PlanLimits } from './api';

/** Format a taka amount ("499.00" | 499) as ৳499 / ৳1,234.50 (lakh grouping). */
export function formatMoney(
  value: MoneyAmount | null | undefined,
  currency: string = 'BDT',
): string {
  const amount = typeof value === 'string' ? Number(value) : (value ?? 0);
  const qar = currency === 'QAR';
  if (!Number.isFinite(amount)) return qar ? 'QAR 0' : '৳0';
  const rounded = Math.round(amount * 100) / 100 || 0; // normalize -0 → 0 (no "QAR -0")
  const hasPaisa = Math.abs(rounded % 1) > 0.001;
  const body = rounded.toLocaleString(qar ? 'en-US' : 'en-IN', {
    minimumFractionDigits: hasPaisa ? 2 : 0,
    maximumFractionDigits: 2,
  });
  return qar ? `QAR ${body}` : `৳${body}`;
}

export function moneyValue(value: MoneyAmount | null | undefined): number {
  const amount = typeof value === 'string' ? Number(value) : (value ?? 0);
  return Number.isFinite(amount) ? amount : 0;
}

/** -1 / null / very large limit means unlimited. */
export function isUnlimited(limit: number | null | undefined): boolean {
  return limit == null || limit < 0 || limit >= 999_999;
}

export function limitLabel(limit: number | null | undefined): string {
  return isUnlimited(limit) ? 'Unlimited' : String(limit);
}

export function planLimitLines(limits: PlanLimits, planCode?: string): string[] {
  if (planCode === 'HOME_RENT') {
    // Shared limit keys mapped for rent: branches=buildings, products=units.
    return [
      `${limitLabel(limits.maxBranches)} buildings`,
      `${limitLabel(limits.maxUsers)} users`,
      `${limitLabel(limits.maxProducts)} flats / units`,
      'Rent invoices, dues & receipts',
    ];
  }
  return [
    `${limitLabel(limits.maxBranches)} branch${limits.maxBranches === 1 ? '' : 'es'}`,
    `${limitLabel(limits.maxUsers)} users`,
    `${limitLabel(limits.maxProducts)} products`,
    `${limitLabel(limits.maxWarehouses)} warehouse${limits.maxWarehouses === 1 ? '' : 's'}`,
  ];
}

function prettify(key: string): string {
  const text = key
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : key;
}

/** Plan features arrive as a string list or a flag object — render either. */
export function featureLabels(
  features: string[] | Record<string, unknown> | null | undefined,
): string[] {
  if (!features) return [];
  if (Array.isArray(features)) return features.map((f) => prettify(String(f)));
  const known: Record<string, string> = {
    'pharmacy.batchExpiry': 'Pharmacy batch & expiry',
    'clothing.variants': 'Clothing size/color variants',
    'grocery.weightUnits': 'Grocery weight units',
    'restaurant.tables': 'Restaurant tables',
    'restaurant.kitchen': 'Kitchen display',
    'electronics.serialWarranty': 'Serial / IMEI & warranty',
    homeRent: 'Home rent management',
    offlinePos: 'Offline POS',
    reports: 'Reports',
  };
  return Object.entries(features)
    .filter(([, v]) => v !== false && v != null && v !== '')
    .map(([k, v]) => {
      const label = known[k] ?? prettify(k);
      return typeof v === 'string' || typeof v === 'number' ? `${label}: ${v}` : label;
    });
}

export function formatDate(value: string | null | undefined, timeZone = 'Asia/Dhaka'): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone,
  });
}

export function formatDateTime(value: string | null | undefined, timeZone = 'Asia/Dhaka'): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-GB', { timeZone });
}

/** Whole days from now until `value` (negative when already past). */
export function daysUntil(value: string | null | undefined): number | null {
  if (!value) return null;
  const target = new Date(value).getTime();
  if (Number.isNaN(target)) return null;
  return Math.ceil((target - Date.now()) / 86_400_000);
}

export function statusBadgeClass(status: string | null | undefined): string {
  switch ((status ?? '').toUpperCase()) {
    case 'ACTIVE':
    case 'PAID':
    case 'SUCCESS':
    case 'COMPLETED':
      return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300';
    case 'TRIAL':
    case 'TRIALING':
    case 'PENDING':
    case 'PAST_DUE':
      return 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300';
    case 'EXPIRED':
    case 'SUSPENDED':
    case 'CANCELLED':
    case 'CANCELED':
    case 'FAILED':
      return 'bg-destructive/10 text-destructive';
    default:
      return 'bg-muted text-muted-foreground';
  }
}

/** Older stored notifications say "Tk 25649.05" — display as ৳25,649.05. */
export function formatNotificationText(text: string): string {
  return text.replace(/Tk\s+(-?\d+(?:\.\d{1,2})?)/g, (_m, amt: string) =>
    formatMoney(amt).includes('.') ? formatMoney(amt) : `${formatMoney(amt)}.00`,
  );
}
