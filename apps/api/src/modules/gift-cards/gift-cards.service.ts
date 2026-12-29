import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { applyBankDelta, assertMethodBankAccount } from '../../common/bank';
import { dec, poishaOf } from '../../common/money';
import {
  effectiveGiftCardStatus,
  generateGiftCardCode,
  hashGiftCardCode,
  maskGiftCardCode,
} from '../../common/stored-value';
import { PrismaService } from '../prisma/prisma.service';
import type {
  IssueGiftCardDto,
  ListGiftCardsQueryDto,
  VoidGiftCardDto,
  WalletRefundDto,
  WalletTopUpDto,
} from './gift-cards.dto';

const CARD_INCLUDE = {
  branch: { select: { id: true, name: true, code: true } },
  customer: { select: { id: true, name: true, phone: true } },
} as const;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function serializeGiftCard(card: any) {
  if (!card) return card;
  const { codeHash: _codeHash, ...rest } = card;
  return {
    ...rest,
    /** Lists/detail only ever show the masked code; plaintext is
     * returned exactly once, in the issue response. */
    codeMasked: maskGiftCardCode(card.codeLast4),
    status: effectiveGiftCardStatus(card.status, card.expiresAt),
    initialAmount: dec(poishaOf(card.initialAmount)),
    balance: dec(poishaOf(card.balance)),
    entries: Array.isArray(card.entries)
      ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
        card.entries.map((e: any) => ({
          ...e,
          amount: dec(poishaOf(e.amount)),
          balanceAfter: dec(poishaOf(e.balanceAfter)),
        }))
      : card.entries,
    payments: Array.isArray(card.payments)
      ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
        card.payments.map((p: any) => ({ ...p, amount: dec(poishaOf(p.amount)) }))
      : card.payments,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function serializeWalletEntry(e: any) {
  return {
    ...e,
    amount: dec(poishaOf(e.amount)),
    balanceAfter: dec(poishaOf(e.balanceAfter)),
  };
}

/**
 * Gift cards + customer wallet (Step 6). Stored value is a liability:
 * issue/top-up collect real money as Payment rows (giftCardId /
 * walletEntryId linked, no sale/customer link — collected stays
 * sale/baki money, day-closing sees otherCashIn); redemption/spend at
 * POS move value in the append-only ledgers with no Payment row.
 */
@Injectable()
export class GiftCardsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccess: BranchAccessService,
  ) {}

  private tenant(user: AuthenticatedUser) {
    return this.prisma.tenant(user.tenantId);
  }

  async issue(user: AuthenticatedUser, dto: IssueGiftCardDto) {
    const amount = poishaOf(dto.amount);
    if (amount <= 0) throw new UnprocessableEntityException('Gift card amount must be positive');
    const method = dto.method ?? 'CASH';
    assertMethodBankAccount(method, dto.bankAccountId);
    if (dto.branchId) await this.branchAccess.assertBranchAccess(user, dto.branchId);
    const db = this.tenant(user);
    if (dto.branchId) {
      const branch = await db.branch.findFirst({
        where: { id: dto.branchId, deletedAt: null, isActive: true },
        select: { id: true },
      });
      if (!branch) throw new NotFoundException('Branch not found');
    }
    if (dto.customerId) {
      const customer = await db.customer.findFirst({
        where: { id: dto.customerId, deletedAt: null },
        select: { id: true },
      });
      if (!customer) throw new NotFoundException('Customer not found');
    }
    const expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : null;
    if (expiresAt && expiresAt.getTime() <= Date.now()) {
      throw new BadRequestException('Gift card expiry must be in the future');
    }
    // Generate a unique code; plaintext leaves the server exactly once.
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const code = generateGiftCardCode();
      const codeHash = hashGiftCardCode(code);
      const clash = await db.giftCard.findFirst({ where: { codeHash }, select: { id: true } });
      if (clash) continue;
      const cardId = await this.prisma.db.$transaction(async (tx) => {
        const card = await tx.giftCard.create({
          data: {
            tenantId: user.tenantId,
            branchId: dto.branchId ?? null,
            customerId: dto.customerId ?? null,
            codeHash,
            codeLast4: code.slice(-4),
            initialAmount: dec(amount),
            balance: dec(amount),
            status: 'ACTIVE',
            issuedToName: dto.issuedToName?.trim() || null,
            issuedToPhone: dto.issuedToPhone?.trim() || null,
            note: dto.note?.trim() || null,
            expiresAt,
            issuedByMembershipId: user.membershipId,
          },
        });
        if (dto.bankAccountId) {
          await applyBankDelta(tx, user.tenantId, dto.bankAccountId, amount);
        }
        const payment = await tx.payment.create({
          data: {
            tenantId: user.tenantId,
            direction: 'IN',
            method,
            amount: dec(amount),
            giftCardId: card.id,
            bankAccountId: dto.bankAccountId ?? null,
            createdByMembershipId: user.membershipId,
            reference: dto.reference?.trim() || null,
            note: `Gift card issued ${maskGiftCardCode(card.codeLast4)}`,
          },
        });
        await tx.giftCardEntry.create({
          data: {
            tenantId: user.tenantId,
            giftCardId: card.id,
            type: 'ISSUE',
            amount: dec(amount),
            balanceAfter: dec(amount),
            paymentId: payment.id,
            note: dto.note?.trim() || null,
            createdByMembershipId: user.membershipId,
          },
        });
        await tx.auditLog.create({
          data: {
            tenantId: user.tenantId,
            actorUserId: user.userId,
            action: 'giftcard.issue',
            entityType: 'GiftCard',
            entityId: card.id,
            metadata: { codeLast4: card.codeLast4, amount: dec(amount), method },
          },
        });
        return card.id;
      });
      const card = await this.get(user, cardId);
      return { ...card, code };
    }
    throw new UnprocessableEntityException('Could not generate a unique gift card code, retry');
  }

  async list(user: AuthenticatedUser, query: ListGiftCardsQueryDto) {
    if (query.branchId) await this.branchAccess.assertBranchAccess(user, query.branchId);
    const search = query.search?.trim();
    const now = new Date();
    // EXPIRED is derived (ACTIVE + past expiry), so translate the filter.
    const statusWhere =
      query.status === 'EXPIRED'
        ? { status: 'ACTIVE' as const, expiresAt: { lte: now } }
        : query.status === 'ACTIVE'
          ? {
              status: 'ACTIVE' as const,
              OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
            }
          : query.status
            ? { status: query.status }
            : {};
    const where = {
      ...statusWhere,
      ...(query.branchId ? { branchId: query.branchId } : {}),
      ...(search
        ? {
            OR: [
              { codeLast4: { contains: search.toUpperCase() } },
              { issuedToName: { contains: search, mode: 'insensitive' as const } },
              { issuedToPhone: { contains: search } },
            ],
          }
        : {}),
    };
    const db = this.tenant(user);
    const [items, total, liability, counts] = await Promise.all([
      db.giftCard.findMany({
        where,
        include: CARD_INCLUDE,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      db.giftCard.count({ where }),
      // Outstanding liability: unexpired ACTIVE balances.
      db.giftCard.aggregate({
        where: {
          status: 'ACTIVE',
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          ...(query.branchId ? { branchId: query.branchId } : {}),
        },
        _sum: { balance: true },
        _count: { _all: true },
      }),
      db.giftCard.groupBy({ by: ['status'], _count: { _all: true } }),
    ]);
    const countOf = (status: string) => counts.find((c) => c.status === status)?._count._all ?? 0;
    return {
      items: items.map(serializeGiftCard),
      total,
      page: query.page,
      pageSize: query.pageSize,
      summary: {
        outstandingBalance: dec(poishaOf(liability._sum.balance)),
        activeCards: liability._count._all,
        redeemedCards: countOf('REDEEMED'),
        voidCards: countOf('VOID'),
      },
    };
  }

  async get(user: AuthenticatedUser, id: string) {
    const card = await this.tenant(user).giftCard.findFirst({
      where: { id },
      include: {
        ...CARD_INCLUDE,
        entries: { orderBy: { createdAt: 'asc' } },
        payments: {
          orderBy: { paidAt: 'asc' },
          select: {
            id: true,
            direction: true,
            method: true,
            amount: true,
            reference: true,
            note: true,
            paidAt: true,
          },
        },
      },
    });
    if (!card) throw new NotFoundException('Gift card not found');
    if (card.branchId) await this.branchAccess.assertBranchAccess(user, card.branchId);
    return serializeGiftCard(card);
  }

  /** POS balance check by full code; never returns the code itself. */
  async lookup(user: AuthenticatedUser, code: string) {
    const card = await this.tenant(user).giftCard.findFirst({
      where: { codeHash: hashGiftCardCode(code) },
      select: {
        id: true,
        codeLast4: true,
        balance: true,
        initialAmount: true,
        status: true,
        expiresAt: true,
        issuedToName: true,
      },
    });
    if (!card) throw new NotFoundException('Gift card not found in this business');
    return {
      id: card.id,
      codeMasked: maskGiftCardCode(card.codeLast4),
      balance: dec(poishaOf(card.balance)),
      initialAmount: dec(poishaOf(card.initialAmount)),
      status: effectiveGiftCardStatus(card.status, card.expiresAt),
      expiresAt: card.expiresAt,
      issuedToName: card.issuedToName,
    };
  }

  /**
   * Void a card and refund its remaining balance in real money
   * (Payment OUT linked to the card; collected unaffected, day-closing
   * cash payout). Already-redeemed value is not clawed back.
   */
  async voidCard(user: AuthenticatedUser, id: string, dto: VoidGiftCardDto) {
    const method = dto.method ?? 'CASH';
    assertMethodBankAccount(method, dto.bankAccountId);
    await this.prisma.db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        { balance: string; status: string; codeLast4: string; branchId: string | null }[]
      >`SELECT "balance"::text AS "balance","status","codeLast4","branchId" FROM "GiftCard"
        WHERE "id" = ${id} AND "tenantId" = ${user.tenantId} FOR UPDATE`;
      const card = rows[0];
      if (!card) throw new NotFoundException('Gift card not found');
      if (card.branchId) await this.branchAccess.assertBranchAccess(user, card.branchId);
      if (card.status === 'VOID') {
        throw new UnprocessableEntityException('Gift card is already void');
      }
      const refund = poishaOf(card.balance);
      if (dto.bankAccountId && refund > 0) {
        await applyBankDelta(tx, user.tenantId, dto.bankAccountId, -refund);
      }
      let paymentId: string | null = null;
      if (refund > 0) {
        const payment = await tx.payment.create({
          data: {
            tenantId: user.tenantId,
            direction: 'OUT',
            method,
            amount: dec(refund),
            giftCardId: id,
            bankAccountId: dto.bankAccountId ?? null,
            createdByMembershipId: user.membershipId,
            reference: dto.reference?.trim() || null,
            note: `Gift card void refund ${maskGiftCardCode(card.codeLast4)}`,
          },
        });
        paymentId = payment.id;
      }
      await tx.giftCard.update({
        where: { id },
        data: {
          balance: '0.00',
          status: 'VOID',
          voidedAt: new Date(),
          voidReason: dto.reason?.trim() || null,
        },
      });
      await tx.giftCardEntry.create({
        data: {
          tenantId: user.tenantId,
          giftCardId: id,
          type: 'VOID_REFUND',
          amount: dec(-refund),
          balanceAfter: '0.00',
          paymentId,
          note: dto.reason?.trim() || null,
          createdByMembershipId: user.membershipId,
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'giftcard.void',
          entityType: 'GiftCard',
          entityId: id,
          metadata: { codeLast4: card.codeLast4, refund: dec(refund), method },
        },
      });
    });
    return this.get(user, id);
  }

  // ---------------------------------------------------------------- wallet

  async wallet(user: AuthenticatedUser, customerId: string) {
    const db = this.tenant(user);
    const customer = await db.customer.findFirst({
      where: { id: customerId, deletedAt: null },
      select: { id: true, name: true, phone: true, walletBalance: true },
    });
    if (!customer) throw new NotFoundException('Customer not found');
    const entries = await db.walletEntry.findMany({
      where: { customerId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return {
      customerId: customer.id,
      customerName: customer.name,
      customerPhone: customer.phone,
      balance: dec(poishaOf(customer.walletBalance)),
      entries: entries.map(serializeWalletEntry),
    };
  }

  async walletTopUp(user: AuthenticatedUser, customerId: string, dto: WalletTopUpDto) {
    const amount = poishaOf(dto.amount);
    if (amount <= 0) throw new UnprocessableEntityException('Top-up amount must be positive');
    const method = dto.method ?? 'CASH';
    assertMethodBankAccount(method, dto.bankAccountId);
    await this.prisma.db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ walletBalance: string; name: string }[]>`
        SELECT "walletBalance"::text AS "walletBalance", "name" FROM "Customer"
        WHERE "id" = ${customerId} AND "tenantId" = ${user.tenantId} AND "deletedAt" IS NULL
        FOR UPDATE`;
      if (!rows[0]) throw new NotFoundException('Customer not found');
      const balanceAfter = poishaOf(rows[0].walletBalance) + amount;
      await tx.customer.update({
        where: { id: customerId },
        data: { walletBalance: dec(balanceAfter) },
      });
      const entry = await tx.walletEntry.create({
        data: {
          tenantId: user.tenantId,
          customerId,
          type: 'TOP_UP',
          amount: dec(amount),
          balanceAfter: dec(balanceAfter),
          note: dto.note?.trim() || null,
          createdByMembershipId: user.membershipId,
        },
      });
      if (dto.bankAccountId) {
        await applyBankDelta(tx, user.tenantId, dto.bankAccountId, amount);
      }
      await tx.payment.create({
        data: {
          tenantId: user.tenantId,
          direction: 'IN',
          method,
          amount: dec(amount),
          walletEntryId: entry.id,
          bankAccountId: dto.bankAccountId ?? null,
          createdByMembershipId: user.membershipId,
          reference: dto.reference?.trim() || null,
          note: `Wallet top-up for ${rows[0].name}`,
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'wallet.topup',
          entityType: 'Customer',
          entityId: customerId,
          metadata: { amount: dec(amount), method, balanceAfter: dec(balanceAfter) },
        },
      });
    });
    return this.wallet(user, customerId);
  }

  /** Pay wallet balance back out in real money (capped at balance). */
  async walletRefund(user: AuthenticatedUser, customerId: string, dto: WalletRefundDto) {
    const amount = poishaOf(dto.amount);
    if (amount <= 0) throw new UnprocessableEntityException('Refund amount must be positive');
    const method = dto.method ?? 'CASH';
    assertMethodBankAccount(method, dto.bankAccountId);
    await this.prisma.db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ walletBalance: string; name: string }[]>`
        SELECT "walletBalance"::text AS "walletBalance", "name" FROM "Customer"
        WHERE "id" = ${customerId} AND "tenantId" = ${user.tenantId} AND "deletedAt" IS NULL
        FOR UPDATE`;
      if (!rows[0]) throw new NotFoundException('Customer not found');
      const balance = poishaOf(rows[0].walletBalance);
      if (amount > balance) {
        throw new UnprocessableEntityException(
          `Wallet balance is ${dec(balance)}, cannot refund ${dec(amount)}`,
        );
      }
      const balanceAfter = balance - amount;
      await tx.customer.update({
        where: { id: customerId },
        data: { walletBalance: dec(balanceAfter) },
      });
      const entry = await tx.walletEntry.create({
        data: {
          tenantId: user.tenantId,
          customerId,
          type: 'REFUND_OUT',
          amount: dec(-amount),
          balanceAfter: dec(balanceAfter),
          note: dto.note?.trim() || null,
          createdByMembershipId: user.membershipId,
        },
      });
      if (dto.bankAccountId) {
        await applyBankDelta(tx, user.tenantId, dto.bankAccountId, -amount);
      }
      await tx.payment.create({
        data: {
          tenantId: user.tenantId,
          direction: 'OUT',
          method,
          amount: dec(amount),
          walletEntryId: entry.id,
          bankAccountId: dto.bankAccountId ?? null,
          createdByMembershipId: user.membershipId,
          reference: dto.reference?.trim() || null,
          note: `Wallet refund for ${rows[0].name}`,
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'wallet.refund',
          entityType: 'Customer',
          entityId: customerId,
          metadata: { amount: dec(amount), method, balanceAfter: dec(balanceAfter) },
        },
      });
    });
    return this.wallet(user, customerId);
  }
}
