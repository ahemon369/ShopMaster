import { NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { createHash, randomInt } from 'node:crypto';
import { dec, poishaOf } from './money';

/**
 * Stored value (Step 6): gift cards + customer wallet.
 *
 * Accounting: stored value is a shop LIABILITY, never revenue. Money is
 * collected once, at gift-card issue / wallet top-up, as a Payment row
 * linked via giftCardId / walletEntryId (never saleId/customerId, so
 * dashboard "collected" stays sale/baki money; day-closing sees the cash
 * in otherCashIn, mobile/card/bank in their totals). Redemption at POS
 * is a tender like exchange: included in Sale.paidAmount, due computed
 * after it, NO Payment row — the value moves in the append-only
 * GiftCardEntry / WalletEntry ledgers under row locks, so collected can
 * never double-count. Voiding a sale restores the redeemed value with
 * REVERSAL entries; a return refunded to the wallet credits the wallet
 * (no Payment OUT — the cash stays in the shop as liability).
 */

// Prisma transaction client, loosely typed like bank/stock-ledger.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Tx = any;

/** Unambiguous alphabet (no 0/O/1/I/L) for printed gift-card codes. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function generateGiftCardCode(): string {
  const segment = () =>
    Array.from({ length: 4 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
  return `GC-${segment()}-${segment()}`;
}

/** Accept codes typed/scanned with any case, spaces or missing dashes. */
export function normalizeGiftCardCode(raw: string): string {
  const compact = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const body = compact.startsWith('GC') ? compact.slice(2) : compact;
  return body.length === 8 ? `GC-${body.slice(0, 4)}-${body.slice(4)}` : compact;
}

export function hashGiftCardCode(code: string): string {
  return createHash('sha256').update(normalizeGiftCardCode(code)).digest('hex');
}

export function maskGiftCardCode(codeLast4: string): string {
  return `GC-••••-${codeLast4}`;
}

/** Effective status: an ACTIVE card past expiry reads as EXPIRED. */
export function effectiveGiftCardStatus(
  status: string,
  expiresAt: Date | string | null | undefined,
  now = new Date(),
): string {
  if (status === 'ACTIVE' && expiresAt && new Date(expiresAt).getTime() <= now.getTime()) {
    return 'EXPIRED';
  }
  return status;
}

function assertCardRedeemable(
  card: { status: string; expiresAt: Date | null; balance: unknown; codeLast4: string },
  amountPoisha: number,
): void {
  const status = effectiveGiftCardStatus(card.status, card.expiresAt);
  if (status === 'VOID') {
    throw new UnprocessableEntityException(`Gift card ${maskGiftCardCode(card.codeLast4)} is void`);
  }
  if (status === 'EXPIRED') {
    throw new UnprocessableEntityException(
      `Gift card ${maskGiftCardCode(card.codeLast4)} has expired`,
    );
  }
  const balance = poishaOf(card.balance);
  if (amountPoisha > balance) {
    throw new UnprocessableEntityException(
      `Gift card ${maskGiftCardCode(card.codeLast4)} balance is ${dec(balance)}, cannot redeem ${dec(amountPoisha)}`,
    );
  }
}

export interface GiftCardTender {
  code: string;
  amountPoisha: number;
}

/**
 * Pre-flight check (no lock) so checkout fails with a clear message
 * before the sale transaction starts. The locked re-check inside
 * redeemGiftCards is authoritative against concurrent double-spend.
 */
export async function assertGiftCardsRedeemable(
  db: Tx,
  tenantId: string,
  tenders: GiftCardTender[],
): Promise<void> {
  const byHash = new Map<string, number>();
  for (const t of tenders) {
    const hash = hashGiftCardCode(t.code);
    byHash.set(hash, (byHash.get(hash) ?? 0) + t.amountPoisha);
  }
  for (const [hash, amount] of byHash) {
    const card = await db.giftCard.findFirst({
      where: { tenantId, codeHash: hash },
      select: { status: true, expiresAt: true, balance: true, codeLast4: true },
    });
    if (!card) throw new NotFoundException('Gift card not found in this business');
    assertCardRedeemable(card, amount);
  }
}

/**
 * Debit gift cards for a sale inside the sale transaction. Rows are
 * locked in codeHash order (deadlock-free) and balance/status/expiry
 * re-validated under the lock, so two concurrent checkouts can never
 * spend the same taka twice. Returns total redeemed poisha.
 */
export async function redeemGiftCards(
  tx: Tx,
  args: {
    tenantId: string;
    saleId: string;
    invoiceNo: string;
    tenders: GiftCardTender[];
    createdByMembershipId: string;
  },
): Promise<number> {
  const byHash = new Map<string, number>();
  for (const t of args.tenders) {
    const hash = hashGiftCardCode(t.code);
    byHash.set(hash, (byHash.get(hash) ?? 0) + t.amountPoisha);
  }
  let total = 0;
  for (const hash of [...byHash.keys()].sort()) {
    const amount = byHash.get(hash)!;
    const rows = await tx.$queryRaw<
      {
        id: string;
        status: string;
        expiresAt: Date | null;
        balance: string;
        codeLast4: string;
      }[]
    >`SELECT "id","status","expiresAt","balance"::text AS "balance","codeLast4"
      FROM "GiftCard" WHERE "tenantId" = ${args.tenantId} AND "codeHash" = ${hash} FOR UPDATE`;
    const card = rows[0];
    if (!card) throw new NotFoundException('Gift card not found in this business');
    assertCardRedeemable(card, amount);
    const balanceAfter = poishaOf(card.balance) - amount;
    await tx.giftCard.update({
      where: { id: card.id },
      data: {
        balance: dec(balanceAfter),
        status: balanceAfter === 0 ? 'REDEEMED' : 'ACTIVE',
      },
    });
    await tx.giftCardEntry.create({
      data: {
        tenantId: args.tenantId,
        giftCardId: card.id,
        type: 'REDEEM',
        amount: dec(-amount),
        balanceAfter: dec(balanceAfter),
        saleId: args.saleId,
        note: `Redeemed on sale ${args.invoiceNo}`,
        createdByMembershipId: args.createdByMembershipId,
      },
    });
    total += amount;
  }
  return total;
}

/**
 * Debit the customer wallet for a sale inside the sale transaction.
 * Customer row lock + balance re-check: balance can never go negative,
 * even under concurrent checkouts.
 */
export async function spendWallet(
  tx: Tx,
  args: {
    tenantId: string;
    customerId: string;
    saleId: string;
    invoiceNo: string;
    amountPoisha: number;
    createdByMembershipId: string;
  },
): Promise<void> {
  if (args.amountPoisha <= 0) return;
  const rows = await tx.$queryRaw<{ walletBalance: string; name: string }[]>`
    SELECT "walletBalance"::text AS "walletBalance", "name" FROM "Customer"
    WHERE "id" = ${args.customerId} AND "tenantId" = ${args.tenantId} AND "deletedAt" IS NULL
    FOR UPDATE`;
  const row = rows[0];
  if (!row) throw new NotFoundException('Customer not found');
  const balance = poishaOf(row.walletBalance);
  if (args.amountPoisha > balance) {
    throw new UnprocessableEntityException(
      `Wallet balance is ${dec(balance)}, cannot spend ${dec(args.amountPoisha)}`,
    );
  }
  const balanceAfter = balance - args.amountPoisha;
  await tx.customer.update({
    where: { id: args.customerId },
    data: { walletBalance: dec(balanceAfter) },
  });
  await tx.walletEntry.create({
    data: {
      tenantId: args.tenantId,
      customerId: args.customerId,
      type: 'SPEND',
      amount: dec(-args.amountPoisha),
      balanceAfter: dec(balanceAfter),
      saleId: args.saleId,
      note: `Spent on sale ${args.invoiceNo}`,
      createdByMembershipId: args.createdByMembershipId,
    },
  });
}

/**
 * Credit the wallet (return refund / void reversal) under the customer
 * row lock. Returns the new balance in poisha.
 */
export async function creditWallet(
  tx: Tx,
  args: {
    tenantId: string;
    customerId: string;
    type: 'RETURN_CREDIT' | 'REVERSAL';
    amountPoisha: number;
    saleId?: string | null;
    note: string;
    createdByMembershipId: string;
  },
): Promise<number> {
  const rows = await tx.$queryRaw<{ walletBalance: string }[]>`
    SELECT "walletBalance"::text AS "walletBalance" FROM "Customer"
    WHERE "id" = ${args.customerId} AND "tenantId" = ${args.tenantId} FOR UPDATE`;
  if (!rows[0]) throw new NotFoundException('Customer not found');
  const balanceAfter = poishaOf(rows[0].walletBalance) + args.amountPoisha;
  await tx.customer.update({
    where: { id: args.customerId },
    data: { walletBalance: dec(balanceAfter) },
  });
  await tx.walletEntry.create({
    data: {
      tenantId: args.tenantId,
      customerId: args.customerId,
      type: args.type,
      amount: dec(args.amountPoisha),
      balanceAfter: dec(balanceAfter),
      saleId: args.saleId ?? null,
      note: args.note,
      createdByMembershipId: args.createdByMembershipId,
    },
  });
  return balanceAfter;
}

/**
 * Sale void: restore every gift-card / wallet redemption made on the
 * sale with REVERSAL ledger entries. A card voided after redemption
 * stays VOID (balance restored for audit but unusable — the void refund
 * already paid the remaining balance out; owner resolves manually).
 */
export async function reverseStoredValueForSale(
  tx: Tx,
  args: {
    tenantId: string;
    saleId: string;
    invoiceNo: string;
    createdByMembershipId: string;
  },
): Promise<void> {
  const giftEntries = await tx.giftCardEntry.findMany({
    where: { tenantId: args.tenantId, saleId: args.saleId, type: 'REDEEM' },
    orderBy: { createdAt: 'asc' },
  });
  for (const entry of giftEntries) {
    const amount = Math.abs(poishaOf(entry.amount));
    if (amount <= 0) continue;
    const rows = await tx.$queryRaw<
      { balance: string; status: string; expiresAt: Date | null }[]
    >`SELECT "balance"::text AS "balance","status","expiresAt" FROM "GiftCard"
      WHERE "id" = ${entry.giftCardId} AND "tenantId" = ${args.tenantId} FOR UPDATE`;
    if (!rows[0]) continue;
    const balanceAfter = poishaOf(rows[0].balance) + amount;
    const status =
      rows[0].status === 'VOID'
        ? 'VOID'
        : effectiveGiftCardStatus('ACTIVE', rows[0].expiresAt) === 'EXPIRED'
          ? 'EXPIRED'
          : 'ACTIVE';
    await tx.giftCard.update({
      where: { id: entry.giftCardId },
      data: { balance: dec(balanceAfter), status },
    });
    await tx.giftCardEntry.create({
      data: {
        tenantId: args.tenantId,
        giftCardId: entry.giftCardId,
        type: 'REVERSAL',
        amount: dec(amount),
        balanceAfter: dec(balanceAfter),
        saleId: args.saleId,
        note: `Void of sale ${args.invoiceNo} (redemption reversed)`,
        createdByMembershipId: args.createdByMembershipId,
      },
    });
  }
  const walletEntries = await tx.walletEntry.findMany({
    where: { tenantId: args.tenantId, saleId: args.saleId, type: 'SPEND' },
    orderBy: { createdAt: 'asc' },
  });
  for (const entry of walletEntries) {
    const amount = Math.abs(poishaOf(entry.amount));
    if (amount <= 0) continue;
    await creditWallet(tx, {
      tenantId: args.tenantId,
      customerId: entry.customerId,
      type: 'REVERSAL',
      amountPoisha: amount,
      saleId: args.saleId,
      note: `Void of sale ${args.invoiceNo} (wallet spend reversed)`,
      createdByMembershipId: args.createdByMembershipId,
    });
  }
}
