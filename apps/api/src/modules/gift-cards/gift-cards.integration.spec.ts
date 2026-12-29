/**
 * Gift card + customer wallet integration tests against real local PG
 * (skipped in CI).
 *
 * Accounting under test: issue/top-up collect real money as Payment rows
 * (giftCardId/walletEntryId linked, no sale/customer link) — dashboard
 * collected (sale/baki IN − sale refund OUT) must NOT count them, and
 * redemption/spend at POS creates no Payment row, so collected counts
 * the money exactly once. Sale paidAmount includes stored value like
 * exchange. Balances are row-locked: concurrent double-spend of one
 * card / one wallet lets exactly one checkout through. Expired/void
 * cards and over-balance tenders are 422; voiding a sale restores the
 * redeemed value; a return can refund into the wallet; tenant B can
 * neither see nor spend tenant A's card/wallet.
 */
import { INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { AppModule } from '../../app.module';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';

const rootEnvPath = join(__dirname, '../../../../../.env');
const hasLocalEnv = existsSync(rootEnvPath);
if (hasLocalEnv) {
  for (const line of readFileSync(rootEnvPath, 'utf8').split('\n')) {
    const match = line.match(/^([A-Z_]+)=(.*)$/);
    if (match?.[1] && match[2] !== undefined && !process.env[match[1]]) {
      process.env[match[1]] = match[2];
    }
  }
}
const describeLocal = hasLocalEnv && process.env.DATABASE_URL ? describe : describe.skip;

describeLocal('Gift cards + customer wallet (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const ownerA = { email: `gc-owner-a-${stamp}@test.example`, password: 'password-a-123' };
  const ownerB = { email: `gc-owner-b-${stamp}@test.example`, password: 'password-b-123' };
  const createdTenantIds: string[] = [];
  let tokenA = '';
  let tokenB = '';
  let branchA = '';
  let branchB = '';
  let productId = '';
  let customerId = '';
  let card1Id = '';
  let card1Code = '';
  let keySeq = 0;
  const key = () => `gc-${stamp}-${++keySeq}-key`;

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  const sale = (token: string, branchId: string, body: Record<string, unknown>) =>
    http()
      .post('/api/v1/sales')
      .set(auth(token))
      .send({
        branchId,
        items: [{ productId, quantity: 1 }],
        idempotencyKey: key(),
        ...body,
      });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();

    const regA = await http()
      .post('/api/v1/auth/register')
      .send({
        shopName: `GiftCard Shop A ${stamp}`,
        businessTypeCode: 'ELECTRONICS',
        ownerName: 'Owner A',
        email: ownerA.email,
        password: ownerA.password,
      })
      .expect(201);
    tokenA = regA.body.accessToken;
    createdTenantIds.push(regA.body.tenant.id);
    const regB = await http()
      .post('/api/v1/auth/register')
      .send({
        shopName: `GiftCard Shop B ${stamp}`,
        businessTypeCode: 'ELECTRONICS',
        ownerName: 'Owner B',
        email: ownerB.email,
        password: ownerB.password,
      })
      .expect(201);
    tokenB = regB.body.accessToken;
    createdTenantIds.push(regB.body.tenant.id);

    branchA = (await http().get('/api/v1/auth/me').set(auth(tokenA)).expect(200)).body.branches[0]
      .id;
    branchB = (await http().get('/api/v1/auth/me').set(auth(tokenB)).expect(200)).body.branches[0]
      .id;

    const units = await http().get('/api/v1/units').set(auth(tokenA)).expect(200);
    const pcsId = units.body.find((u: { shortCode: string }) => u.shortCode === 'pcs').id;
    const product = await http()
      .post('/api/v1/products')
      .set(auth(tokenA))
      .send({
        name: 'GiftCard Test Phone',
        unitId: pcsId,
        sku: `GCPHONE-${stamp}`,
        costPricePoisha: 60000,
        salePricePoisha: 100000, // ৳1,000
        branchId: branchA,
        openingQuantity: 50,
      })
      .expect(201);
    productId = product.body.id;

    const customer = await http()
      .post('/api/v1/customers')
      .set(auth(tokenA))
      .send({ name: 'Wallet Customer', phone: `018${stamp.slice(-8)}` })
      .expect(201);
    customerId = customer.body.id;
    expect(customer.body.walletBalance).toBe('0.00');
  }, 120_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: createdTenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: [ownerA.email, ownerB.email] } } });
    await app.close();
  }, 60_000);

  it('issue: code shown once, list masked, money collected as liability payment', async () => {
    const res = await http()
      .post('/api/v1/gift-cards')
      .set(auth(tokenA))
      .send({
        branchId: branchA,
        amount: 1500,
        method: 'BKASH',
        reference: 'TRX-GC-1',
        issuedToName: 'Gift Recipient',
      })
      .expect(201);
    card1Id = res.body.id;
    card1Code = res.body.code;
    expect(card1Code).toMatch(/^GC-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(res.body).toMatchObject({
      initialAmount: '1500.00',
      balance: '1500.00',
      status: 'ACTIVE',
      codeMasked: `GC-••••-${card1Code.slice(-4)}`,
    });
    expect(res.body.codeHash).toBeUndefined();
    expect(res.body.entries).toHaveLength(1);
    expect(res.body.entries[0]).toMatchObject({ type: 'ISSUE', amount: '1500.00' });
    expect(res.body.payments).toHaveLength(1);
    expect(res.body.payments[0]).toMatchObject({
      direction: 'IN',
      method: 'BKASH',
      amount: '1500.00',
    });

    const list = await http().get('/api/v1/gift-cards').set(auth(tokenA)).expect(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0].code).toBeUndefined();
    expect(list.body.items[0].codeMasked).toBe(`GC-••••-${card1Code.slice(-4)}`);
    expect(list.body.summary).toMatchObject({
      outstandingBalance: '1500.00',
      activeCards: 1,
    });

    // Lookup accepts sloppy typing (lowercase, no dashes).
    const lookup = await http()
      .post('/api/v1/gift-cards/lookup')
      .set(auth(tokenA))
      .send({ code: card1Code.toLowerCase().replace(/-/g, '') })
      .expect(201);
    expect(lookup.body).toMatchObject({ balance: '1500.00', status: 'ACTIVE' });
  });

  it('redeem partial at POS: paid includes gift value, no Payment row, balance remains', async () => {
    const res = await sale(tokenA, branchA, {
      payments: [
        { method: 'GIFT_CARD', amount: 600, giftCardCode: card1Code },
        { method: 'CASH', amount: 400 },
      ],
    }).expect(201);
    expect(res.body).toMatchObject({
      totalAmount: '1000.00',
      giftCardAmount: '600.00',
      walletAmount: '0.00',
      paidAmount: '1000.00',
      dueAmount: '0.00',
      paymentStatus: 'PAID',
    });
    // Money rows only: the ৳400 cash. Gift redemption is a ledger entry.
    expect(res.body.payments).toHaveLength(1);
    expect(res.body.payments[0]).toMatchObject({ method: 'CASH', amount: '400.00' });
    expect(res.body.giftCardEntries).toHaveLength(1);
    expect(res.body.giftCardEntries[0]).toMatchObject({
      type: 'REDEEM',
      amount: '-600.00',
      balanceAfter: '900.00',
    });

    const card = await http().get(`/api/v1/gift-cards/${card1Id}`).set(auth(tokenA)).expect(200);
    expect(card.body).toMatchObject({ balance: '900.00', status: 'ACTIVE' });
    expect(card.body.entries.map((e: { type: string }) => e.type)).toEqual(['ISSUE', 'REDEEM']);
  });

  it('collected counts money once: issue/top-up excluded, redemption not double-counted', async () => {
    // Wallet top-up ৳800 cash.
    const topUp = await http()
      .post(`/api/v1/customers/${customerId}/wallet/top-up`)
      .set(auth(tokenA))
      .send({ amount: 800, method: 'CASH' })
      .expect(201);
    expect(topUp.body.balance).toBe('800.00');
    expect(topUp.body.entries[0]).toMatchObject({ type: 'TOP_UP', amount: '800.00' });

    // Spend ৳300 wallet + ৳700 cash on a ৳1,000 sale.
    const res = await sale(tokenA, branchA, {
      customerId,
      payments: [
        { method: 'WALLET', amount: 300 },
        { method: 'CASH', amount: 700 },
      ],
    }).expect(201);
    expect(res.body).toMatchObject({
      walletAmount: '300.00',
      paidAmount: '1000.00',
      paymentStatus: 'PAID',
    });
    expect(res.body.payments).toHaveLength(1);
    expect(res.body.walletEntries[0]).toMatchObject({
      type: 'SPEND',
      amount: '-300.00',
      balanceAfter: '500.00',
    });

    // Dashboard collected = sale cash 400 + 700 only. The ৳1,500 gift
    // issue (bKash) and ৳800 wallet top-up are liability collections,
    // and the ৳600/৳300 redemptions created no Payment rows.
    const summary = await http()
      .get('/api/v1/dashboard/summary?preset=last30')
      .set(auth(tokenA))
      .expect(200);
    expect(summary.body.metrics.collectedAmount).toBe('1100.00');
    expect(summary.body.metrics.totalRevenue).toBe('2000.00');
  });

  it('caps: over-balance, over-total, wallet without customer, missing code', async () => {
    await sale(tokenA, branchA, {
      payments: [{ method: 'GIFT_CARD', amount: 901, giftCardCode: card1Code }],
    }).expect(422);
    // Stored value above the sale total is rejected (never converted
    // to change/credit); balances stay put. Cash overpay alone would
    // be change, so combine gift 900 + wallet 200 > total 1000.
    await sale(tokenA, branchA, {
      customerId,
      payments: [
        { method: 'GIFT_CARD', amount: 900, giftCardCode: card1Code },
        { method: 'WALLET', amount: 200 },
      ],
    }).expect(422);
    await sale(tokenA, branchA, {
      payments: [{ method: 'WALLET', amount: 100 }],
    }).expect(422);
    await sale(tokenA, branchA, {
      customerId,
      payments: [{ method: 'WALLET', amount: 501 }],
    }).expect(422);
    await sale(tokenA, branchA, {
      payments: [{ method: 'GIFT_CARD', amount: 100 }],
    }).expect(400);
    await sale(tokenA, branchA, {
      payments: [{ method: 'GIFT_CARD', amount: 100, giftCardCode: 'GC-XXXX-XXXX' }],
    }).expect(404);
    const card = await http().get(`/api/v1/gift-cards/${card1Id}`).set(auth(tokenA)).expect(200);
    expect(card.body.balance).toBe('900.00');
  });

  it('concurrent double-spend: exactly one checkout wins the card balance', async () => {
    const issued = await http()
      .post('/api/v1/gift-cards')
      .set(auth(tokenA))
      .send({ branchId: branchA, amount: 1000, method: 'CASH' })
      .expect(201);
    const code = issued.body.code as string;
    const attempt = () =>
      sale(tokenA, branchA, {
        payments: [{ method: 'GIFT_CARD', amount: 1000, giftCardCode: code }],
      });
    const [r1, r2] = await Promise.all([attempt(), attempt()]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses[0]).toBe(201);
    expect(statuses[1]).toBeGreaterThanOrEqual(400);
    const card = await http()
      .get(`/api/v1/gift-cards/${issued.body.id}`)
      .set(auth(tokenA))
      .expect(200);
    expect(card.body).toMatchObject({ balance: '0.00', status: 'REDEEMED' });
    expect(card.body.entries.filter((e: { type: string }) => e.type === 'REDEEM')).toHaveLength(1);
  });

  it('concurrent wallet double-spend: balance never goes negative', async () => {
    // Wallet balance is 500; two concurrent 500 spends, one must fail.
    const attempt = () =>
      sale(tokenA, branchA, {
        customerId,
        payments: [
          { method: 'WALLET', amount: 500 },
          { method: 'CASH', amount: 500 },
        ],
      });
    const [r1, r2] = await Promise.all([attempt(), attempt()]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses[0]).toBe(201);
    expect(statuses[1]).toBeGreaterThanOrEqual(400);
    const wallet = await http()
      .get(`/api/v1/customers/${customerId}/wallet`)
      .set(auth(tokenA))
      .expect(200);
    expect(wallet.body.balance).toBe('0.00');
  });

  it('expiry: expired card cannot redeem; void refunds remaining balance', async () => {
    const issued = await http()
      .post('/api/v1/gift-cards')
      .set(auth(tokenA))
      .send({
        branchId: branchA,
        amount: 700,
        method: 'CASH',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      })
      .expect(201);
    const { prisma } = await import('@shopmaster/db');
    await prisma.giftCard.update({
      where: { id: issued.body.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const lookup = await http()
      .post('/api/v1/gift-cards/lookup')
      .set(auth(tokenA))
      .send({ code: issued.body.code })
      .expect(201);
    expect(lookup.body.status).toBe('EXPIRED');
    await sale(tokenA, branchA, {
      payments: [{ method: 'GIFT_CARD', amount: 100, giftCardCode: issued.body.code }],
    }).expect(422);

    // Void refunds the full remaining 700 in cash.
    const voided = await http()
      .post(`/api/v1/gift-cards/${issued.body.id}/void`)
      .set(auth(tokenA))
      .send({ method: 'CASH', reason: 'Expired, refunded' })
      .expect(201);
    expect(voided.body).toMatchObject({ status: 'VOID', balance: '0.00' });
    const refundPayment = voided.body.payments.find(
      (p: { direction: string }) => p.direction === 'OUT',
    );
    expect(refundPayment).toMatchObject({ method: 'CASH', amount: '700.00' });
    // Double void rejected.
    await http()
      .post(`/api/v1/gift-cards/${issued.body.id}/void`)
      .set(auth(tokenA))
      .send({ method: 'CASH' })
      .expect(422);
  });

  it('sale void restores gift + wallet value; return can refund to wallet', async () => {
    await http()
      .post(`/api/v1/customers/${customerId}/wallet/top-up`)
      .set(auth(tokenA))
      .send({ amount: 400, method: 'CASH' })
      .expect(201);
    const res = await sale(tokenA, branchA, {
      customerId,
      payments: [
        { method: 'GIFT_CARD', amount: 600, giftCardCode: card1Code },
        { method: 'WALLET', amount: 400 },
      ],
    }).expect(201);
    expect(res.body).toMatchObject({ paidAmount: '1000.00', paymentStatus: 'PAID' });
    expect(res.body.payments).toHaveLength(0);
    let card = await http().get(`/api/v1/gift-cards/${card1Id}`).set(auth(tokenA)).expect(200);
    expect(card.body.balance).toBe('300.00');

    await http().post(`/api/v1/sales/${res.body.id}/void`).set(auth(tokenA)).expect(201);
    card = await http().get(`/api/v1/gift-cards/${card1Id}`).set(auth(tokenA)).expect(200);
    expect(card.body).toMatchObject({ balance: '900.00', status: 'ACTIVE' });
    expect(card.body.entries.at(-1)).toMatchObject({ type: 'REVERSAL', amount: '600.00' });
    let wallet = await http()
      .get(`/api/v1/customers/${customerId}/wallet`)
      .set(auth(tokenA))
      .expect(200);
    expect(wallet.body.balance).toBe('400.00');
    expect(wallet.body.entries[0]).toMatchObject({ type: 'REVERSAL', amount: '400.00' });

    // Cash sale, then return refunded into the wallet (no money out).
    const cashSale = await sale(tokenA, branchA, {
      customerId,
      payments: [{ method: 'CASH', amount: 1000 }],
    }).expect(201);
    const itemId = cashSale.body.items[0].id;
    const ret = await http()
      .post(`/api/v1/sales/${cashSale.body.id}/returns`)
      .set(auth(tokenA))
      .send({ items: [{ saleItemId: itemId, quantity: 1 }], refundMethod: 'WALLET' })
      .expect(201);
    expect(ret.body.refundAmount).toBe('1000.00');
    wallet = await http()
      .get(`/api/v1/customers/${customerId}/wallet`)
      .set(auth(tokenA))
      .expect(200);
    expect(wallet.body.balance).toBe('1400.00');
    expect(wallet.body.entries[0]).toMatchObject({
      type: 'RETURN_CREDIT',
      amount: '1000.00',
    });

    // Wallet refund-out capped at balance.
    await http()
      .post(`/api/v1/customers/${customerId}/wallet/refund`)
      .set(auth(tokenA))
      .send({ amount: 1401, method: 'CASH' })
      .expect(422);
    const refunded = await http()
      .post(`/api/v1/customers/${customerId}/wallet/refund`)
      .set(auth(tokenA))
      .send({ amount: 400, method: 'CASH' })
      .expect(201);
    expect(refunded.body.balance).toBe('1000.00');
  });

  it('cross-tenant: B cannot see, lookup, spend or void A stored value', async () => {
    const listB = await http().get('/api/v1/gift-cards').set(auth(tokenB)).expect(200);
    expect(listB.body.items).toHaveLength(0);
    await http().get(`/api/v1/gift-cards/${card1Id}`).set(auth(tokenB)).expect(404);
    await http()
      .post('/api/v1/gift-cards/lookup')
      .set(auth(tokenB))
      .send({ code: card1Code })
      .expect(404);
    await http()
      .post(`/api/v1/gift-cards/${card1Id}/void`)
      .set(auth(tokenB))
      .send({ method: 'CASH' })
      .expect(404);
    await http().get(`/api/v1/customers/${customerId}/wallet`).set(auth(tokenB)).expect(404);
    await http()
      .post(`/api/v1/customers/${customerId}/wallet/top-up`)
      .set(auth(tokenB))
      .send({ amount: 100, method: 'CASH' })
      .expect(404);
    // B has no products; spending A's card in B fails at card lookup
    // before product validation only if product exists — assert via
    // lookup + a sale attempt that must not succeed.
    const attempt = await http()
      .post('/api/v1/sales')
      .set(auth(tokenB))
      .send({
        branchId: branchB,
        items: [{ productId, quantity: 1 }],
        payments: [{ method: 'GIFT_CARD', amount: 100, giftCardCode: card1Code }],
        idempotencyKey: key(),
      });
    expect(attempt.status).toBeGreaterThanOrEqual(400);
    const card = await http().get(`/api/v1/gift-cards/${card1Id}`).set(auth(tokenA)).expect(200);
    expect(card.body.balance).toBe('900.00');
  });
});
