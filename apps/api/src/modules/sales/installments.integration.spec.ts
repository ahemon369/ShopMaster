/**
 * Installment (kisti) integration (real local PG, skipped in CI):
 * schedule split with poisha remainder, overdue computation, payment
 * allocation + targeted due collection accounting (one Payment row,
 * sale/customer balances), overpay guard, completion, cancel/recreate,
 * tenant isolation.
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

describeLocal('Installments (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const ownerA = { email: `kisti-owner-a-${stamp}@test.example`, password: 'password-a-123' };
  const ownerB = { email: `kisti-owner-b-${stamp}@test.example`, password: 'password-b-123' };
  const tenantIds: string[] = [];
  let tokenA = '';
  let tokenB = '';
  let branchId = '';
  let productId = '';
  let customerId = '';
  let saleId = '';
  let planId = '';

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
          businessTypeCode: 'ELECTRONICS',
          ownerName: 'Owner',
          email: owner.email,
          password: owner.password,
        })
        .expect(201);
      tenantIds.push(res.body.tenant.id);
      return res.body.accessToken as string;
    };
    tokenA = await register(ownerA, `Kisti Shop A ${stamp}`);
    tokenB = await register(ownerB, `Kisti Shop B ${stamp}`);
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
        name: 'Kisti Phone',
        unitId,
        sku: `KISTI-PHONE-${stamp}`,
        costPricePoisha: 700000,
        salePricePoisha: 1000001, // ৳10,000.01 — odd poisha on purpose
        branchId,
        openingQuantity: 5,
      })
      .expect(201);
    productId = product.body.id;
    const customer = await http()
      .post('/api/v1/customers')
      .set(auth(tokenA))
      .send({ name: 'Kisti Customer', phone: '01700000007' })
      .expect(201);
    customerId = customer.body.id;
    const sale = await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .set('Idempotency-Key', `kisti-sale-${stamp}`)
      .send({
        branchId,
        customerId,
        items: [{ productId, quantity: 1 }],
        payments: [
          { method: 'CASH', amount: 1000 },
          { method: 'CREDIT', amount: 9000.01 },
        ],
      })
      .expect(201);
    saleId = sale.body.id;
    expect(sale.body.totalAmount).toBe('10000.01');
    expect(sale.body.dueAmount).toBe('9000.01');
  }, 120_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: [ownerA.email, ownerB.email] } } });
    await app.close();
  }, 60_000);

  it('eligible sales lists the due sale; create plan splits due with remainder last', async () => {
    const eligible = await http()
      .get('/api/v1/installments/eligible-sales')
      .set(auth(tokenA))
      .expect(200);
    expect(eligible.body.items.map((s: { id: string }) => s.id)).toContain(saleId);

    const res = await http()
      .post('/api/v1/installments')
      .set(auth(tokenA))
      .send({ saleId, months: 3, startDate: '2026-12-01' })
      .expect(201);
    planId = res.body.id;
    expect(res.body.status).toBe('ACTIVE');
    expect(res.body.totalAmount).toBe('10000.01');
    expect(res.body.downPaymentAmount).toBe('1000.00');
    expect(res.body.financedAmount).toBe('9000.01');
    expect(res.body.monthlyAmount).toBe('3000.00');
    expect(res.body.schedule.map((r: { amount: string }) => r.amount)).toEqual([
      '3000.00',
      '3000.00',
      '3000.01',
    ]);
    expect(res.body.schedule.map((r: { dueDate: string }) => r.dueDate)).toEqual([
      '2026-12-01',
      '2027-01-01',
      '2027-02-01',
    ]);
    // First row is in the past relative to the test clock (late Dec 2026+).
    expect(res.body.schedule[0].status).toBe('OVERDUE');
    expect(res.body.overdueCount).toBeGreaterThanOrEqual(1);

    // Duplicate active plan + eligible exclusion.
    await http()
      .post('/api/v1/installments')
      .set(auth(tokenA))
      .send({ saleId, months: 3, startDate: '2027-01-01' })
      .expect(409);
    const eligibleAfter = await http()
      .get('/api/v1/installments/eligible-sales')
      .set(auth(tokenA))
      .expect(200);
    expect(eligibleAfter.body.items.map((s: { id: string }) => s.id)).not.toContain(saleId);

    const overdue = await http()
      .get('/api/v1/installments?status=OVERDUE')
      .set(auth(tokenA))
      .expect(200);
    expect(overdue.body.items[0].id).toBe(planId);
    expect(overdue.body.summary.overduePlans).toBe(1);
  });

  it('tenant isolation: other tenant cannot see or pay', async () => {
    await http().get(`/api/v1/installments/${planId}`).set(auth(tokenB)).expect(404);
    await http()
      .post(`/api/v1/installments/${planId}/payments`)
      .set(auth(tokenB))
      .send({ amount: 100 })
      .expect(404);
    const list = await http().get('/api/v1/installments').set(auth(tokenB)).expect(200);
    expect(list.body.total).toBe(0);
  });

  it('payment allocates oldest-first and moves sale/customer balances once', async () => {
    const res = await http()
      .post(`/api/v1/installments/${planId}/payments`)
      .set(auth(tokenA))
      .send({ amount: 4000, method: 'BKASH', reference: 'KISTI1' })
      .expect(201);
    expect(res.body.allocations).toEqual([
      { sequence: 1, amount: '3000.00' },
      { sequence: 2, amount: '1000.00' },
    ]);
    expect(res.body.plan.schedule[0].status).toBe('PAID');
    expect(res.body.plan.schedule[1].paidAmount).toBe('1000.00');
    expect(res.body.plan.remainingAmount).toBe('5000.01');
    expect(res.body.plan.sale.dueAmount).toBe('5000.01');
    expect(res.body.plan.sale.paidAmount).toBe('5000.00');

    const customer = await http().get(`/api/v1/customers/${customerId}`).set(auth(tokenA)).expect(200);
    expect(customer.body.currentBalance).toBe('5000.01');
    // Down payment 1000 + kisti 4000, counted exactly once.
    expect(customer.body.totals.totalPaid).toBe('5000.00');

    // Overpay beyond remaining installments is rejected.
    await http()
      .post(`/api/v1/installments/${planId}/payments`)
      .set(auth(tokenA))
      .send({ amount: 5000.02 })
      .expect(422);
  });

  it('final payment completes plan and sale; further payment rejected', async () => {
    const res = await http()
      .post(`/api/v1/installments/${planId}/payments`)
      .set(auth(tokenA))
      .send({ amount: 5000.01, method: 'CASH' })
      .expect(201);
    expect(res.body.plan.status).toBe('COMPLETED');
    expect(res.body.plan.remainingAmount).toBe('0.00');
    expect(res.body.plan.sale.dueAmount).toBe('0.00');

    const sale = await http().get(`/api/v1/sales/${saleId}`).set(auth(tokenA)).expect(200);
    expect(sale.body.paymentStatus).toBe('PAID');
    const customer = await http().get(`/api/v1/customers/${customerId}`).set(auth(tokenA)).expect(200);
    expect(customer.body.currentBalance).toBe('0.00');
    expect(customer.body.totals.totalPaid).toBe('10000.01');

    await http()
      .post(`/api/v1/installments/${planId}/payments`)
      .set(auth(tokenA))
      .send({ amount: 1 })
      .expect(422);
  });

  it('cancel frees the sale for a new plan; due stays normal baki', async () => {
    const sale = await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .set('Idempotency-Key', `kisti-sale2-${stamp}`)
      .send({
        branchId,
        customerId,
        items: [{ productId, quantity: 1 }],
        payments: [{ method: 'CREDIT', amount: 10000.01 }],
      })
      .expect(201);
    const plan = await http()
      .post('/api/v1/installments')
      .set(auth(tokenA))
      .send({ saleId: sale.body.id, months: 2, startDate: '2027-02-01' })
      .expect(201);
    const cancelled = await http()
      .post(`/api/v1/installments/${plan.body.id}/cancel`)
      .set(auth(tokenA))
      .send({})
      .expect(201);
    expect(cancelled.body.status).toBe('CANCELLED');
    expect(cancelled.body.sale.dueAmount).toBe('10000.01');

    const recreated = await http()
      .post('/api/v1/installments')
      .set(auth(tokenA))
      .send({ saleId: sale.body.id, months: 4, startDate: '2027-02-01' })
      .expect(201);
    expect(recreated.body.months).toBe(4);
    expect(recreated.body.downPaymentAmount).toBe('0.00');
  });
});
