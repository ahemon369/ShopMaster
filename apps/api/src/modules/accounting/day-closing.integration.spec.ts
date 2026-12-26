/**
 * Day closing / cash reconciliation integration (real local PG, skipped
 * in CI): preview math from real payments/expenses, duplicate guard,
 * tenant scope, reopen + reclose, next-day opening from previous closing.
 *
 * Scenario (today Dhaka, tenant A):
 *   Sale1 ৳1000: cash 600 + bKash 400.
 *   Sale2 ৳1000: cash 500 + credit 500; collect baki cash 200.
 *   Sale3 ৳100 cash, then voided (cash in 100, refund out 100).
 *   Cash expense ৳150.
 *   Preview opening 1000: cashSales 1200, dueCollections 200,
 *   cashExpenses 150, refunds 100, expected 2150, mobile 400,
 *   totalSales 2000, orders 2.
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

function dhakaToday(): string {
  return new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}

describeLocal('Day closing / cash reconciliation (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const today = dhakaToday();
  const ownerA = { email: `dc-owner-a-${stamp}@test.example`, password: 'password-a-123' };
  const ownerB = { email: `dc-owner-b-${stamp}@test.example`, password: 'password-b-123' };
  const tenantIds: string[] = [];
  let tokenA = '';
  let tokenB = '';
  let branchId = '';
  let productId = '';
  let customerId = '';
  let closingId = '';

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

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

    const register = async (owner: { email: string; password: string }, shop: string) => {
      const res = await http()
        .post('/api/v1/auth/register')
        .send({
          shopName: shop,
          businessTypeCode: 'GROCERY',
          ownerName: 'Owner',
          email: owner.email,
          password: owner.password,
        })
        .expect(201);
      tenantIds.push(res.body.tenant.id);
      return res.body.accessToken as string;
    };
    tokenA = await register(ownerA, `DC Shop A ${stamp}`);
    tokenB = await register(ownerB, `DC Shop B ${stamp}`);
    await http()
      .patch('/api/v1/businesses/current')
      .set(auth(tokenA))
      .send({ settings: { taxRatePercent: 0 } })
      .expect(200);
    const me = await http().get('/api/v1/auth/me').set(auth(tokenA)).expect(200);
    branchId = me.body.branches[0].id;
    const units = await http().get('/api/v1/units').set(auth(tokenA)).expect(200);
    const unitId = units.body.find((u: { shortCode: string }) => u.shortCode === 'pcs').id;
    const product = await http()
      .post('/api/v1/products')
      .set(auth(tokenA))
      .send({
        name: 'DC Rice 5kg',
        unitId,
        sku: `DC-RICE-${stamp}`,
        costPricePoisha: 60000,
        salePricePoisha: 100000,
        branchId,
        openingQuantity: 10,
      })
      .expect(201);
    productId = product.body.id;
    const customer = await http()
      .post('/api/v1/customers')
      .set(auth(tokenA))
      .send({ name: 'DC Customer', phone: '01700000003' })
      .expect(201);
    customerId = customer.body.id;

    const sale = (key: string, payments: { method: string; amount: number }[], withCustomer = false) =>
      http()
        .post('/api/v1/sales')
        .set(auth(tokenA))
        .set('Idempotency-Key', `dc-${key}-${stamp}`)
        .send({
          branchId,
          ...(withCustomer ? { customerId } : {}),
          items: [{ productId, quantity: 1 }],
          payments,
        })
        .expect(201);

    await sale('sale1', [
      { method: 'CASH', amount: 600 },
      { method: 'BKASH', amount: 400 },
    ]);
    await sale(
      'sale2',
      [
        { method: 'CASH', amount: 500 },
        { method: 'CREDIT', amount: 500 },
      ],
      true,
    );
    await http()
      .post(`/api/v1/customers/${customerId}/payments`)
      .set(auth(tokenA))
      .send({ amount: 200, method: 'CASH' })
      .expect(201);
    // Third sale at ৳100 via discount, then voided: cash in/out 100.
    const sale3 = await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .set('Idempotency-Key', `dc-sale3-${stamp}`)
      .send({
        branchId,
        items: [{ productId, quantity: 1 }],
        invoiceDiscountAmount: 900,
        payments: [{ method: 'CASH', amount: 100 }],
      })
      .expect(201);
    await http().post(`/api/v1/sales/${sale3.body.id}/void`).set(auth(tokenA)).send({}).expect(201);

    await http()
      .post('/api/v1/accounting/expenses')
      .set(auth(tokenA))
      .send({ title: 'DC transport', amount: 150, paymentMethod: 'CASH', branchId })
      .expect(201);
  }, 120_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: [ownerA.email, ownerB.email] } } });
    await app.close();
  }, 60_000);

  it('preview math from real payments and expenses', async () => {
    const res = await http()
      .get(`/api/v1/accounting/day-closing/preview?date=${today}&branchId=${branchId}&openingCash=1000`)
      .set(auth(tokenA))
      .expect(200);
    expect(res.body.date).toBe(today);
    expect(res.body.cashSales).toBe('1200.00');
    expect(res.body.cashDueCollections).toBe('200.00');
    expect(res.body.cashExpenses).toBe('150.00');
    expect(res.body.cashRefunds).toBe('100.00');
    expect(res.body.cashPayouts).toBe('0.00');
    expect(res.body.expectedCash).toBe('2150.00');
    expect(res.body.mobileTotal).toBe('400.00');
    expect(res.body.cardTotal).toBe('0.00');
    expect(res.body.bankTotal).toBe('0.00');
    expect(res.body.totalSales).toBe('2000.00');
    expect(res.body.orders).toBe(2);
    expect(res.body.expenses).toBe('150.00');
    expect(res.body.existingClosing).toBeNull();
  });

  it('close snapshots server figures; duplicate close is 409', async () => {
    const closed = await http()
      .post('/api/v1/accounting/day-closing')
      .set(auth(tokenA))
      .send({ date: today, branchId, openingCash: 1000, countedCash: 2100, note: 'DC test' })
      .expect(201);
    closingId = closed.body.id;
    expect(closed.body.expectedCash).toBe('2150.00');
    expect(closed.body.countedCash).toBe('2100.00');
    expect(closed.body.difference).toBe('-50.00');
    expect(closed.body.businessDate).toBe(today);

    await http()
      .post('/api/v1/accounting/day-closing')
      .set(auth(tokenA))
      .send({ date: today, branchId, openingCash: 1000, countedCash: 2150 })
      .expect(409);

    const preview = await http()
      .get(`/api/v1/accounting/day-closing/preview?date=${today}&branchId=${branchId}`)
      .set(auth(tokenA))
      .expect(200);
    expect(preview.body.existingClosing.id).toBe(closingId);
  });

  it('tenant scope: other tenant sees nothing and cannot reopen', async () => {
    const list = await http().get('/api/v1/accounting/day-closing').set(auth(tokenB)).expect(200);
    expect(list.body.items).toHaveLength(0);
    const preview = await http()
      .get(`/api/v1/accounting/day-closing/preview?date=${today}`)
      .set(auth(tokenB))
      .expect(200);
    expect(preview.body.cashSales).toBe('0.00');
    expect(preview.body.existingClosing).toBeNull();
    await http()
      .delete(`/api/v1/accounting/day-closing/${closingId}`)
      .set(auth(tokenB))
      .expect(404);
  });

  it('reopen then reclose; next-day opening from previous closing', async () => {
    await http().delete(`/api/v1/accounting/day-closing/${closingId}`).set(auth(tokenA)).expect(200);
    const reclosed = await http()
      .post('/api/v1/accounting/day-closing')
      .set(auth(tokenA))
      .send({ date: today, branchId, openingCash: 1000, countedCash: 2150 })
      .expect(201);
    expect(reclosed.body.difference).toBe('0.00');

    const tomorrow = addDays(today, 1);
    const preview = await http()
      .get(`/api/v1/accounting/day-closing/preview?date=${tomorrow}&branchId=${branchId}`)
      .set(auth(tokenA))
      .expect(200);
    expect(preview.body.openingSource).toBe('previousClosing');
    expect(preview.body.openingCash).toBe('2150.00');

    const history = await http()
      .get(`/api/v1/accounting/day-closing?branchId=${branchId}`)
      .set(auth(tokenA))
      .expect(200);
    expect(history.body.items).toHaveLength(1);
    expect(history.body.items[0].id).toBe(reclosed.body.id);
  });
});
