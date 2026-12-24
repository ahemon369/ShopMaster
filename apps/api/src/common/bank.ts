import { BadRequestException, NotFoundException } from '@nestjs/common';
import { dec, poishaOf } from './money';

/**
 * Bank-account balance maintenance (Phase 10). Every BANK-method money
 * movement that references a tracked account adjusts
 * BankAccount.currentBalance inside the SAME transaction, under a row
 * lock, so the cache can never drift from the ledger rows:
 *   currentBalance = openingBalance + Σ IN − Σ OUT (referencing rows).
 * A BANK payment without bankAccountId is legacy recording only and does
 * not move any tracked account (documented in README Phase 10).
 */

// Prisma transaction client, loosely typed like provisioning/stock-ledger.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Tx = any;

/** bankAccountId only makes sense for BANK movements. */
export function assertMethodBankAccount(
  method: string | undefined,
  bankAccountId: string | undefined | null,
): void {
  if (bankAccountId && method !== 'BANK') {
    throw new BadRequestException('bankAccountId requires method BANK');
  }
}

/**
 * Lock + validate a bank account of this tenant and apply a signed poisha
 * delta (+ money in, − money out). Returns the new balance in poisha.
 */
export async function applyBankDelta(
  tx: Tx,
  tenantId: string,
  bankAccountId: string,
  deltaPoisha: number,
): Promise<number> {
  const rows = await tx.$queryRaw<{ currentBalance: string; isActive: boolean }[]>`
    SELECT "currentBalance"::text AS "currentBalance", "isActive"
    FROM "BankAccount"
    WHERE "id" = ${bankAccountId} AND "tenantId" = ${tenantId} AND "deletedAt" IS NULL
    FOR UPDATE`;
  const row = rows[0];
  if (!row) throw new NotFoundException('Bank account not found');
  if (!row.isActive) throw new BadRequestException('Bank account is inactive');
  const next = poishaOf(row.currentBalance) + deltaPoisha;
  await tx.bankAccount.update({
    where: { id: bankAccountId },
    data: { currentBalance: dec(next) },
  });
  return next;
}

/** Validate (without locking) that an account exists for this tenant. */
export async function assertBankAccountExists(
  db: Tx,
  tenantId: string,
  bankAccountId: string,
): Promise<void> {
  const account = await db.bankAccount.findFirst({
    where: { id: bankAccountId, tenantId, deletedAt: null },
    select: { id: true, isActive: true },
  });
  if (!account) throw new NotFoundException('Bank account not found');
  if (!account.isActive) throw new BadRequestException('Bank account is inactive');
}

/** Mask all but the last 4 digits for display. */
export function maskAccountNumber(accountNumber: string): string {
  const tail = accountNumber.slice(-4);
  return accountNumber.length <= 4 ? `••••${tail}` : `••••${tail}`;
}
