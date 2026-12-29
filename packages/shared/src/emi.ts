/**
 * Bank/card EMI math (Step 10). This is record-keeping + calculation
 * ONLY: ShopMaster never talks to a bank. The customer repays the BANK
 * monthly; the shop records the plan snapshot and tracks the bank's
 * settlement to the shop separately.
 *
 * Reducing-balance formula: monthly rate r = annualRate% / 1200,
 * EMI = P·r·(1+r)^n / ((1+r)^n − 1). All money is integer poisha.
 * The schedule amortizes exactly: each month interest =
 * round(balance × r), principal = EMI − interest, and the LAST row
 * clears the remaining balance, so principal rows sum to the financed
 * amount to the poisha. The processing fee (percent of principal,
 * charged by the bank to the customer) rides on the FIRST installment,
 * matching common BD bank practice. Total payable by the customer =
 * principal + total interest + processing fee.
 *
 * Merchant discount (MDR): the bank may settle the shop less than the
 * financed amount. Settlement expected = principal − MDR% — interest
 * and the processing fee are the bank's, never the shop's revenue.
 */
import { addMonthsClamped } from './installment';

export const EMI_TENURES = [3, 6, 9, 12, 18, 24, 36] as const;
export type EmiTenure = (typeof EMI_TENURES)[number];

/** One bank's EMI terms, configured by the shop owner in Settings. */
export interface EmiBankConfig {
  name: string;
  tenures: number[];
  /** Annual reducing-balance interest rate percent (0 = 0% EMI offer). */
  annualRatePercent: number;
  /** Processing fee percent of principal, charged to the customer. */
  processingFeePercent: number;
  /** Merchant discount percent the bank deducts from shop settlement. */
  merchantDiscountPercent: number;
}

export interface EmiScheduleRow {
  sequence: number;
  /** YYYY-MM-DD (first row = one month after the sale date). */
  dueDate: string;
  amountPoisha: number;
  principalPoisha: number;
  interestPoisha: number;
  /** Processing fee portion (first row only, else 0). */
  feePoisha: number;
  balanceAfterPoisha: number;
}

export interface EmiPlanMath {
  principalPoisha: number;
  tenureMonths: number;
  annualRatePercent: number;
  /** Standard monthly installment (principal + interest, excl. fee). */
  monthlyEmiPoisha: number;
  totalInterestPoisha: number;
  processingFeePoisha: number;
  /** principal + interest + fee — what the customer repays the bank. */
  totalPayablePoisha: number;
  merchantDiscountPoisha: number;
  /** What the bank should settle to the shop (principal − MDR). */
  settlementExpectedPoisha: number;
  schedule: EmiScheduleRow[];
}

const clampPercent = (value: number, max = 100): number =>
  Number.isFinite(value) ? Math.min(max, Math.max(0, value)) : 0;

/** Sanitize a stored/sent bank list: known shape, valid tenures, deduped. */
export function sanitizeEmiBanks(raw: unknown): EmiBankConfig[] {
  if (!Array.isArray(raw)) return [];
  const out: EmiBankConfig[] = [];
  const seen = new Set<string>();
  for (const entry of raw.slice(0, 30)) {
    if (!entry || typeof entry !== 'object') continue;
    const bank = entry as Record<string, unknown>;
    const name = typeof bank.name === 'string' ? bank.name.trim().slice(0, 80) : '';
    if (!name || seen.has(name.toLowerCase())) continue;
    const tenures = Array.isArray(bank.tenures)
      ? [...new Set(bank.tenures.map((t) => Number(t)))].filter((t) =>
          (EMI_TENURES as readonly number[]).includes(t),
        )
      : [];
    if (tenures.length === 0) continue;
    seen.add(name.toLowerCase());
    out.push({
      name,
      tenures: tenures.sort((a, b) => a - b),
      annualRatePercent: Math.round(clampPercent(Number(bank.annualRatePercent)) * 100) / 100,
      processingFeePercent: Math.round(clampPercent(Number(bank.processingFeePercent)) * 100) / 100,
      merchantDiscountPercent:
        Math.round(clampPercent(Number(bank.merchantDiscountPercent)) * 100) / 100,
    });
  }
  return out;
}

export function computeEmiPlan(input: {
  principalPoisha: number;
  tenureMonths: number;
  annualRatePercent: number;
  processingFeePercent?: number;
  merchantDiscountPercent?: number;
  /** Sale date YYYY-MM-DD; first installment is one month later. */
  startDate: string;
}): EmiPlanMath {
  const principal = Math.round(input.principalPoisha);
  const months = input.tenureMonths;
  if (!Number.isInteger(principal) || principal <= 0) {
    throw new Error('EMI principal must be positive integer poisha');
  }
  if (!(EMI_TENURES as readonly number[]).includes(months)) {
    throw new Error(`EMI tenure must be one of ${EMI_TENURES.join('/')}`);
  }
  if (principal < months) {
    throw new Error('EMI amount is too small for that tenure');
  }
  const annualRatePercent = clampPercent(input.annualRatePercent);
  const processingFeePercent = clampPercent(input.processingFeePercent ?? 0);
  const merchantDiscountPercent = clampPercent(input.merchantDiscountPercent ?? 0);
  const r = annualRatePercent / 1200;

  const monthlyEmiPoisha =
    r === 0
      ? Math.floor(principal / months)
      : Math.round((principal * r * Math.pow(1 + r, months)) / (Math.pow(1 + r, months) - 1));
  const processingFeePoisha = Math.round((principal * processingFeePercent) / 100);
  const merchantDiscountPoisha = Math.round((principal * merchantDiscountPercent) / 100);

  let balance = principal;
  let totalInterestPoisha = 0;
  const schedule: EmiScheduleRow[] = [];
  for (let i = 0; i < months; i++) {
    const interestPoisha = Math.round(balance * r);
    const isLast = i === months - 1;
    // Last row clears the balance exactly (rounding remainder lands here).
    const principalPoisha = isLast
      ? balance
      : Math.min(balance, Math.max(1, monthlyEmiPoisha - interestPoisha));
    const feePoisha = i === 0 ? processingFeePoisha : 0;
    balance -= principalPoisha;
    totalInterestPoisha += interestPoisha;
    schedule.push({
      sequence: i + 1,
      dueDate: addMonthsClamped(input.startDate, i + 1),
      amountPoisha: principalPoisha + interestPoisha + feePoisha,
      principalPoisha,
      interestPoisha,
      feePoisha,
      balanceAfterPoisha: balance,
    });
  }

  return {
    principalPoisha: principal,
    tenureMonths: months,
    annualRatePercent,
    monthlyEmiPoisha,
    totalInterestPoisha,
    processingFeePoisha,
    totalPayablePoisha: principal + totalInterestPoisha + processingFeePoisha,
    merchantDiscountPoisha,
    settlementExpectedPoisha: principal - merchantDiscountPoisha,
    schedule,
  };
}
