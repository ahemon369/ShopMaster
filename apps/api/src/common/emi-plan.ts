/**
 * Bank/card EMI plan creation inside the POS sale transaction (Step 10).
 * Record-keeping + calculation ONLY: no bank API is called and no
 * approval is requested or faked. Terms (rate / processing fee /
 * merchant discount) always come from owner-configured settings —
 * the client only picks bank + tenure + financed amount.
 */
import { UnprocessableEntityException } from '@nestjs/common';
import {
  computeEmiPlan,
  type BusinessSettings,
  type EmiBankConfig,
  type EmiPlanMath,
} from '@shopmaster/shared';
import { dhakaDateOf } from '@shopmaster/db';
import { dec } from './money';

export interface ResolvedEmi {
  bank: EmiBankConfig;
  tenureMonths: number;
  amountPoisha: number;
  cardReference: string | null;
  note: string | null;
  math: EmiPlanMath;
}

/** Validate the POS EMI request against settings; throws 422 with reason. */
export function resolveEmi(
  settings: BusinessSettings,
  input: {
    bankName: string;
    tenureMonths: number;
    amountPoisha: number;
    cardReference?: string;
    note?: string;
  },
  soldAt: Date,
): ResolvedEmi {
  if (!settings.emiEnabled) {
    throw new UnprocessableEntityException('Bank EMI is disabled in settings');
  }
  const bank = settings.emiBanks.find(
    (b) => b.name.toLowerCase() === input.bankName.trim().toLowerCase(),
  );
  if (!bank) {
    throw new UnprocessableEntityException(
      `EMI bank "${input.bankName}" is not configured in Settings`,
    );
  }
  if (!bank.tenures.includes(input.tenureMonths)) {
    throw new UnprocessableEntityException(
      `${bank.name} does not offer ${input.tenureMonths}-month EMI (offered: ${bank.tenures.join('/')})`,
    );
  }
  const minPoisha = Math.round((settings.emiMinAmount ?? 0) * 100);
  if (input.amountPoisha < minPoisha) {
    throw new UnprocessableEntityException(
      `EMI amount must be at least ${dec(minPoisha)} (minimum set in Settings)`,
    );
  }
  if (input.amountPoisha <= 0) {
    throw new UnprocessableEntityException('EMI amount must be positive');
  }
  const math = computeEmiPlan({
    principalPoisha: input.amountPoisha,
    tenureMonths: input.tenureMonths,
    annualRatePercent: bank.annualRatePercent,
    processingFeePercent: bank.processingFeePercent,
    merchantDiscountPercent: bank.merchantDiscountPercent,
    startDate: dhakaDateOf(soldAt),
  });
  return {
    bank,
    tenureMonths: input.tenureMonths,
    amountPoisha: input.amountPoisha,
    cardReference: input.cardReference?.trim() || null,
    note: input.note?.trim() || null,
    math,
  };
}

/** Schedule snapshot stored on the plan (taka strings, exact poisha). */
export function emiScheduleSnapshot(math: EmiPlanMath) {
  return math.schedule.map((row) => ({
    sequence: row.sequence,
    dueDate: row.dueDate,
    amount: dec(row.amountPoisha),
    principal: dec(row.principalPoisha),
    interest: dec(row.interestPoisha),
    fee: dec(row.feePoisha),
    balanceAfter: dec(row.balanceAfterPoisha),
  }));
}

export async function createEmiPlanInTx(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tx: any,
  tenantId: string,
  createdByMembershipId: string,
  input: {
    branchId: string;
    saleId: string;
    customerId: string | null;
    emi: ResolvedEmi;
  },
): Promise<{ id: string; number: string }> {
  await tx.$executeRaw`
    INSERT INTO "TenantCounter" ("id","tenantId","key","value","createdAt","updatedAt")
    VALUES (gen_random_uuid()::text, ${tenantId}, 'EMI_PLAN', 0, now(), now())
    ON CONFLICT ("tenantId","key") DO NOTHING`;
  const rows = await tx.$queryRaw<{ id: string; value: number }[]>`
    SELECT "id","value" FROM "TenantCounter"
    WHERE "tenantId" = ${tenantId} AND "key" = 'EMI_PLAN' FOR UPDATE`;
  const counter = rows[0]!;
  let next = counter.value;
  let number = '';
  for (;;) {
    next += 1;
    number = `EMI-${String(next).padStart(6, '0')}`;
    const clash = await tx.emiPlan.findFirst({
      where: { tenantId, number },
      select: { id: true },
    });
    if (!clash) break;
  }
  await tx.tenantCounter.update({ where: { id: counter.id }, data: { value: next } });
  const { bank, math } = input.emi;
  const plan = await tx.emiPlan.create({
    data: {
      tenantId,
      branchId: input.branchId,
      saleId: input.saleId,
      customerId: input.customerId,
      number,
      bankName: bank.name,
      tenureMonths: input.emi.tenureMonths,
      annualRatePercent: bank.annualRatePercent.toFixed(2),
      processingFeePercent: bank.processingFeePercent.toFixed(2),
      merchantDiscountPercent: bank.merchantDiscountPercent.toFixed(2),
      principalAmount: dec(math.principalPoisha),
      monthlyEmiAmount: dec(math.monthlyEmiPoisha),
      totalInterestAmount: dec(math.totalInterestPoisha),
      processingFeeAmount: dec(math.processingFeePoisha),
      totalPayableAmount: dec(math.totalPayablePoisha),
      merchantDiscountAmount: dec(math.merchantDiscountPoisha),
      settlementExpectedAmount: dec(math.settlementExpectedPoisha),
      cardReference: input.emi.cardReference,
      schedule: emiScheduleSnapshot(math),
      note: input.emi.note,
      createdByMembershipId,
    },
  });
  return { id: plan.id, number: plan.number };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function serializeEmiPlan(plan: any) {
  if (!plan) return plan;
  const money = [
    'principalAmount',
    'monthlyEmiAmount',
    'totalInterestAmount',
    'processingFeeAmount',
    'totalPayableAmount',
    'merchantDiscountAmount',
    'settlementExpectedAmount',
    'settlementReceivedAmount',
  ] as const;
  const out = { ...plan };
  for (const key of money) {
    out[key] = plan[key] == null ? null : Number(plan[key]).toFixed(2);
  }
  out.annualRatePercent = Number(plan.annualRatePercent ?? 0);
  out.processingFeePercent = Number(plan.processingFeePercent ?? 0);
  out.merchantDiscountPercent = Number(plan.merchantDiscountPercent ?? 0);
  if (plan.sale) {
    out.sale = {
      ...plan.sale,
      totalAmount: Number(plan.sale.totalAmount ?? 0).toFixed(2),
      paidAmount: Number(plan.sale.paidAmount ?? 0).toFixed(2),
      dueAmount: Number(plan.sale.dueAmount ?? 0).toFixed(2),
    };
  }
  if (Array.isArray(plan.payments)) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    out.payments = plan.payments.map((p: any) => ({
      ...p,
      amount: Number(p.amount).toFixed(2),
    }));
  }
  return out;
}
