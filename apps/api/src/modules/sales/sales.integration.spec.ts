/**
 * Phase 7 integration tests: POS + billing against real local PG.
 * Skipped in CI (no root .env). Tenants/users cleaned up afterwards.
 *
 * Main workflow math (settings VAT 5%):
 *   Rice ৳480 ×2, line discount 10%  -> gross 960, line discount 96
 *   Oil  ৳200 ×1                     -> gross 200
 *   subtotal 1160, invoice discount 64 -> discount 160, taxable 1000
 *   VAT 5% = 50, total 1050. Cash 600 + bKash 250 + CREDIT 200
 *   -> paid 850, due 200 (customer baki), INV-000001.
 *   Collect 120 -> balance 80, sale paid 970/due 80.
 *   Return Oil ×1: 200 × (1050/1000) = 210 refund; due reduced 80 first,
 *   130 paid out via bKash; balance 0, sale PARTIALLY_RETURNED.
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

describeLocal('Phase 7 POS + billing (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const ownerA = { email: `p7-owner-a-${stamp}@test.example`, password: 'password-a-123' };
  const ownerB = { email: `p7-owner-b-${stamp}@test.example`, password: 'password-b-123' };
  const cashier = { email: `p7-cashier-${stamp}@test.example`, password: 'password-c-123' };
  const createdTenantIds: string[] = [];
  const createdEmails = [ownerA.email, ownerB.email, cashier.email];

  let tokenA = '';
  let tokenB = '';
  let cashierToken = '';
  let mainBranchId = '';
  let secondBranchId = '';
  let riceId = '';
  let oilId = '';
  let customerId = '';
  let sale1Id = '';
  let oilSaleItemId = '';
  let sale3Id = '';

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const key = (name: string) => `p7-${name}-${stamp}-key`;

  async function stockOf(productId: string, branchId = mainBranchId): Promise<number> {
    const res = await http()
      .get(`/api/v1/inventory?branchId=${branchId}`)
      .set(auth(tokenA))
      .expect(200);
    return res.body.items.find((i: { productId: string }) => i.productId === productId)?.quantity;
  }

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
        shopName: `P7 Grocery ${stamp}`,
        businessTypeCode: 'GROCERY',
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
        shopName: `P7 Other ${stamp}`,
        businessTypeCode: 'PHARMACY',
        ownerName: 'Owner B',
        email: ownerB.email,
        password: ownerB.password,
      })
      .expect(201);
    tokenB = regB.body.accessToken;
    createdTenantIds.push(regB.body.tenant.id);

    await http()
      .patch('/api/v1/businesses/current')
      .set(auth(tokenA))
      .send({ settings: { taxRatePercent: 5, invoicePrefix: 'INV', receiptFooter: 'Dhonnobad!' } })
      .expect(200);

    const me = await http().get('/api/v1/auth/me').set(auth(tokenA)).expect(200);
    mainBranchId = me.body.branches[0].id;
    const branch2 = await http()
      .post('/api/v1/branches')
      .set(auth(tokenA))
      .send({ name: 'Uttara', code: 'UTTARA' })
      .expect(201);
    secondBranchId = branch2.body.id;

    const units = await http().get('/api/v1/units').set(auth(tokenA)).expect(200);
    const packetId = units.body.find((u: { shortCode: string }) => u.shortCode === 'packet').id;
    const rice = await http()
      .post('/api/v1/products')
      .set(auth(tokenA))
      .send({
        name: 'Miniket Rice 5kg',
        unitId: packetId,
        sku: 'RICE-5KG',
        barcode: '8941100123456',
        costPricePoisha: 42000,
        salePricePoisha: 48000,
        reorderLevel: 5,
        branchId: mainBranchId,
        openingQuantity: 50,
      })
      .expect(201);
    riceId = rice.body.id;
    const oil = await http()
      .post('/api/v1/products')
      .set(auth(tokenA))
      .send({
        name: 'Soybean Oil 1L',
        unitId: packetId,
        sku: 'OIL-1L',
        barcode: '8941100654321',
        costPricePoisha: 15000,
        salePricePoisha: 20000,
        reorderLevel: 2,
        branchId: mainBranchId,
        openingQuantity: 10,
      })
      .expect(201);
    oilId = oil.body.id;

    const customer = await http()
      .post('/api/v1/customers')
      .set(auth(tokenA))
      .send({ name: 'Rahim Uddin', phone: '01712345678', creditLimit: 5000 })
      .expect(201);
    customerId = customer.body.id;
    expect(customer.body.currentBalance).toBe('0.00');
    await http()
      .post('/api/v1/customers')
      .set(auth(tokenA))
      .send({ name: 'Duplicate', phone: '01712345678' })
      .expect(409);

    const roles = await http().get('/api/v1/roles').set(auth(tokenA)).expect(200);
    const cashierRole = roles.body.find((r: { name: string }) => r.name === 'CASHIER');
    const invite = await http()
      .post('/api/v1/members/invitations')
      .set(auth(tokenA))
      .send({ email: cashier.email, roleId: cashierRole.id, branchIds: [mainBranchId] })
      .expect(201);
    const accepted = await http()
      .post('/api/auth/accept-invitation'.replace('/api/', '/api/v1/'))
      .send({ token: invite.body.devInvitationToken, name: 'Cashier', password: cashier.password })
      .expect(200);
    cashierToken = accepted.body.accessToken;
  }, 120_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: createdTenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: createdEmails } } });
    await app.close();
  }, 60_000);

  it('POS lookup: exact barcode first with branch stock + price', async () => {
    const res = await http()
      .get(`/api/v1/pos/products?branchId=${mainBranchId}&search=8941100123456`)
      .set(auth(tokenA))
      .expect(200);
    expect(res.body.items[0]).toMatchObject({
      productId: riceId,
      exactMatch: true,
      stockQuantity: 50,
      salePrice: '480.00',
    });
    const byName = await http()
      .get(`/api/v1/pos/products?branchId=${mainBranchId}&search=oil`)
      .set(auth(tokenA))
      .expect(200);
    expect(byName.body.items[0].productId).toBe(oilId);
  });

  it('full workflow: discounts + VAT + split partial payment + due + invoice sequence', async () => {
    const res = await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .set('Idempotency-Key', key('sale1'))
      .send({
        branchId: mainBranchId,
        customerId,
        items: [
          { productId: riceId, quantity: 2, discountPercent: 10 },
          { productId: oilId, quantity: 1 },
        ],
        invoiceDiscountAmount: 64,
        payments: [
          { method: 'CASH', amount: 600 },
          { method: 'BKASH', amount: 250, reference: 'TRX123' },
          { method: 'CREDIT', amount: 200 },
        ],
      })
      .expect(201);
    sale1Id = res.body.id;
    oilSaleItemId = res.body.items.find((i: { productId: string }) => i.productId === oilId).id;
    expect(res.body).toMatchObject({
      invoiceNo: 'INV-000001',
      status: 'COMPLETED',
      paymentStatus: 'PARTIALLY_PAID',
      subtotal: '1160.00',
      discountAmount: '160.00',
      taxAmount: '50.00',
      taxRatePercent: 5,
      totalAmount: '1050.00',
      paidAmount: '850.00',
      dueAmount: '200.00',
      changeAmount: '0.00',
      idempotentReplay: false,
    });
    expect(res.body.invoice).toMatchObject({ invoiceNo: 'INV-000001', status: 'ISSUED' });
    expect(res.body.payments).toHaveLength(2); // CREDIT is not money received
    expect(res.body.business.settings.receiptFooter).toBe('Dhonnobad!');
    expect(await stockOf(riceId)).toBe(48);
    expect(await stockOf(oilId)).toBe(9);

    const movements = await http()
      .get(`/api/v1/inventory/movements?productId=${riceId}&branchId=${mainBranchId}`)
      .set(auth(tokenA))
      .expect(200);
    const saleMovement = movements.body.items.find((m: { type: string }) => m.type === 'SALE');
    expect(saleMovement).toMatchObject({
      quantityDelta: -2,
      balanceAfter: 48,
      referenceId: sale1Id,
    });

    const customer = await http()
      .get(`/api/v1/customers/${customerId}`)
      .set(auth(tokenA))
      .expect(200);
    expect(customer.body.currentBalance).toBe('200.00');
  });

  it('idempotency: replay returns original (200, stock once); different payload 409', async () => {
    const payload = {
      branchId: mainBranchId,
      customerId,
      items: [
        { productId: riceId, quantity: 2, discountPercent: 10 },
        { productId: oilId, quantity: 1 },
      ],
      invoiceDiscountAmount: 64,
      payments: [
        { method: 'CASH', amount: 600 },
        { method: 'BKASH', amount: 250, reference: 'TRX123' },
        { method: 'CREDIT', amount: 200 },
      ],
    };
    const replay = await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .set('Idempotency-Key', key('sale1'))
      .send(payload)
      .expect(200);
    expect(replay.body.id).toBe(sale1Id);
    expect(replay.body.idempotentReplay).toBe(true);
    expect(await stockOf(riceId)).toBe(48);

    await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .set('Idempotency-Key', key('sale1'))
      .send({ ...payload, items: [{ productId: riceId, quantity: 1 }] })
      .expect(409);

    // Missing key is rejected.
    await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .send({
        branchId: mainBranchId,
        items: [{ productId: oilId, quantity: 1 }],
        payments: [{ method: 'CASH', amount: 210 }],
      })
      .expect(400);
  });

  it('collect due allocates to the sale; over-collection rejected', async () => {
    const res = await http()
      .post(`/api/v1/customers/${customerId}/payments`)
      .set(auth(tokenA))
      .send({ amount: 120, method: 'CASH' })
      .expect(201);
    expect(res.body.customer.currentBalance).toBe('80.00');
    expect(res.body.allocations).toEqual([
      { saleId: sale1Id, invoiceNo: 'INV-000001', amount: '120.00', loyaltyPointsAwarded: 1.14 },
    ]);
    const sale = await http().get(`/api/v1/sales/${sale1Id}`).set(auth(tokenA)).expect(200);
    expect(sale.body).toMatchObject({ paidAmount: '970.00', dueAmount: '80.00' });

    await http()
      .post(`/api/v1/customers/${customerId}/payments`)
      .set(auth(tokenA))
      .send({ amount: 9999, method: 'CASH' })
      .expect(422);
  });

  it('partial return: proportional refund, due first, restock, status; over-return 422', async () => {
    const res = await http()
      .post(`/api/v1/sales/${sale1Id}/returns`)
      .set(auth(tokenA))
      .send({
        items: [{ saleItemId: oilSaleItemId, quantity: 1 }],
        refundMethod: 'BKASH',
        reason: 'Customer changed mind',
      })
      .expect(201);
    expect(res.body.sale).toMatchObject({
      status: 'PARTIALLY_RETURNED',
      paidAmount: '840.00',
      dueAmount: '0.00',
      returnedAmount: '210.00',
      paymentStatus: 'PAID',
    });
    const ret = res.body.sale.returns[0];
    expect(ret).toMatchObject({
      amount: '210.00',
      dueReduced: '80.00',
      refundAmount: '130.00',
      refundMethod: 'BKASH',
    });
    const refundPayment = res.body.sale.payments.find(
      (p: { direction: string }) => p.direction === 'OUT',
    );
    expect(refundPayment).toMatchObject({ method: 'BKASH', amount: '130.00' });
    expect(await stockOf(oilId)).toBe(10);
    const customer = await http()
      .get(`/api/v1/customers/${customerId}`)
      .set(auth(tokenA))
      .expect(200);
    expect(customer.body.currentBalance).toBe('0.00');

    await http()
      .post(`/api/v1/sales/${sale1Id}/returns`)
      .set(auth(tokenA))
      .send({ items: [{ saleItemId: oilSaleItemId, quantity: 1 }] })
      .expect(422);
  });

  it('walk-in due rejected; cash overpay gives change; sequence increments', async () => {
    await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .set('Idempotency-Key', key('walkin-due'))
      .send({
        branchId: mainBranchId,
        items: [{ productId: riceId, quantity: 1 }],
        payments: [{ method: 'CASH', amount: 100 }],
      })
      .expect(422);
    expect(await stockOf(riceId)).toBe(48);

    const res = await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .set('Idempotency-Key', key('overpay'))
      .send({
        branchId: mainBranchId,
        taxRatePercent: 0,
        items: [{ productId: oilId, quantity: 1 }],
        payments: [{ method: 'CASH', amount: 500 }],
      })
      .expect(201);
    sale3Id = res.body.id;
    expect(res.body).toMatchObject({
      invoiceNo: 'INV-000002', // failed sale left no gap
      totalAmount: '200.00',
      paidAmount: '200.00',
      dueAmount: '0.00',
      changeAmount: '300.00',
      paymentStatus: 'PAID',
    });
    expect(res.body.payments).toEqual([
      expect.objectContaining({ method: 'CASH', amount: '200.00', direction: 'IN' }),
    ]);
    expect(await stockOf(oilId)).toBe(9);

    // Card overpay is not change — rejected.
    await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .set('Idempotency-Key', key('card-overpay'))
      .send({
        branchId: mainBranchId,
        taxRatePercent: 0,
        items: [{ productId: oilId, quantity: 1 }],
        payments: [{ method: 'CARD', amount: 500 }],
      })
      .expect(422);
  });

  it('insufficient stock rolls back atomically; other-branch stock does not count', async () => {
    const before = await http().get('/api/v1/sales').set(auth(tokenA)).expect(200);
    await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .set('Idempotency-Key', key('too-many'))
      .send({
        branchId: mainBranchId,
        taxRatePercent: 0,
        items: [
          { productId: oilId, quantity: 1 },
          { productId: riceId, quantity: 999 },
        ],
        payments: [{ method: 'CASH', amount: 999999 }],
      })
      .expect(422);
    expect(await stockOf(oilId)).toBe(9); // first line not deducted either
    expect(await stockOf(riceId)).toBe(48);
    const after = await http().get('/api/v1/sales').set(auth(tokenA)).expect(200);
    expect(after.body.total).toBe(before.body.total);

    // Rice exists at main branch only — selling at Uttara must fail.
    await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .set('Idempotency-Key', key('wrong-branch'))
      .send({
        branchId: secondBranchId,
        taxRatePercent: 0,
        items: [{ productId: riceId, quantity: 1 }],
        payments: [{ method: 'CASH', amount: 480 }],
      })
      .expect(422);
  });

  it('cashier can sell but cannot return or void; owner void restocks + reverses', async () => {
    const cashierSale = await http()
      .post('/api/v1/sales')
      .set(auth(cashierToken))
      .set('Idempotency-Key', key('cashier-sale'))
      .send({
        branchId: mainBranchId,
        taxRatePercent: 0,
        items: [{ productId: oilId, quantity: 1 }],
        payments: [{ method: 'NAGAD', amount: 200, reference: 'NGD1' }],
      })
      .expect(201);
    expect(cashierSale.body.invoiceNo).toBe('INV-000003');
    expect(await stockOf(oilId)).toBe(8);

    await http()
      .post(`/api/v1/sales/${sale1Id}/returns`)
      .set(auth(cashierToken))
      .send({ items: [{ saleItemId: oilSaleItemId, quantity: 1 }] })
      .expect(403);
    await http().post(`/api/v1/sales/${sale3Id}/void`).set(auth(cashierToken)).send({}).expect(403);

    const voided = await http()
      .post(`/api/v1/sales/${sale3Id}/void`)
      .set(auth(tokenA))
      .send({})
      .expect(201);
    expect(voided.body).toMatchObject({
      status: 'CANCELLED',
      paymentStatus: 'REFUNDED',
      dueAmount: '0.00',
    });
    expect(voided.body.invoice.status).toBe('VOID');
    expect(
      voided.body.payments.some(
        (p: { direction: string; amount: string }) =>
          p.direction === 'OUT' && p.amount === '200.00',
      ),
    ).toBe(true);
    expect(await stockOf(oilId)).toBe(9);
  });

  it('cross-tenant isolation: B cannot see or sell A data', async () => {
    await http().get(`/api/v1/sales/${sale1Id}`).set(auth(tokenB)).expect(404);
    await http().get(`/api/v1/customers/${customerId}`).set(auth(tokenB)).expect(404);
    const pos = await http()
      .get(`/api/v1/pos/products?search=8941100123456&branchId=${mainBranchId}`)
      .set(auth(tokenB))
      .expect(404); // A's branch does not exist inside B's tenant
    expect(pos.body).toBeTruthy();
    const meB = await http().get('/api/v1/auth/me').set(auth(tokenB)).expect(200);
    await http()
      .post('/api/v1/sales')
      .set(auth(tokenB))
      .set('Idempotency-Key', key('cross-tenant'))
      .send({
        branchId: meB.body.branches[0].id,
        taxRatePercent: 0,
        items: [{ productId: riceId, quantity: 1 }],
        payments: [{ method: 'CASH', amount: 480 }],
      })
      .expect(404);
    const listB = await http().get('/api/v1/sales').set(auth(tokenB)).expect(200);
    expect(listB.body.total).toBe(0);
  });

  it('dashboard reflects POS sales with Phase 6 definitions', async () => {
    const res = await http()
      .get('/api/v1/dashboard/summary?preset=today')
      .set(auth(tokenA))
      .expect(200);
    // Counted: sale1 (1160/1050, COGS 990) + cashier sale (200/200, COGS 150).
    // Voided sale3 excluded from sales. Collected net: IN 850 + 120 collect
    // + 200 + 200 (incl. voided sale3 tender) − 200 void reversal
    // − 130 partial-return refund = 1040.
    expect(res.body.metrics).toMatchObject({
      totalSales: '1360.00',
      totalRevenue: '1250.00',
      collectedAmount: '1040.00',
      totalExpenses: '0.00',
      cogs: '1140.00',
      netProfit: '110.00',
      totalOrders: 2,
    });
  });
});
