/**
 * Bank/card EMI integration (real local PG, skipped in CI):
 * settings-configured bank terms, POS EMI portion in paidAmount with
 * plan snapshot + schedule, eligibility/bank/tenure guards, settlement
 * received/undo (no double count), void cancels + reverses, tenant
 * isolation. Record-keeping only — no bank API anywhere.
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

describeLocal('Bank EMI (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const ownerA = { email: `emi-owner-a-${stamp}@test.example`, password: 'password-a-123' };
  const ownerB = { email: `emi-owner-b-${stamp}@test.example`, password: 'password-b-123' };
  const tenantIds: string[] = [];
  let tokenA = '';
  let tokenB = '';
  let branchId = '';
  let customerId = '';
  let productId = '';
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
          businessTypeCode: 'MOBILE_SHOP',
          ownerName: 'Owner',
          email: owner.email,
          password: owner.password,
        })
        .expect(201);
      tenantIds.push(res.body.tenant.id);
      return res.body.accessToken as string;
    };
    tokenA = await register(ownerA, `EMI Shop A ${stamp}`);
    tokenB = await register(ownerB, `EMI Shop B ${stamp}`);
    const me = await http().get('/api/v1/auth/me').set(auth(tokenA)).expect(200);
    branchId = me.body.branches[0].id;
    expect(me.body.permissions).toContain('emi.view');
    expect(me.body.permissions).toContain('emi.manage');

    // Configure one bank: 3/6/12 months, 15% annual, 1% fee, 2% MDR,
    // eligibility floor ৳5,000.
    const patched = await http()
      .patch('/api/v1/businesses/current')
      .set(auth(tokenA))
      .send({
        settings: {
          emiEnabled: true,
          emiMinAmount: 5000,
          emiBanks: [
            {
              name: 'Test Bank',
              tenures: [3, 6, 12],
              annualRatePercent: 15,
              processingFeePercent: 1,
              merchantDiscountPercent: 2,
            },
          ],
        },
      })
      .expect(200);
    expect(patched.body.settings.emiBanks).toHaveLength(1);
    expect(patched.body.settings.emiBanks[0].name).toBe('Test Bank');

    const units = await http().get('/api/v1/units').set(auth(tokenA)).expect(200);
    const pcsId = units.body.find((u: { shortCode: string }) => u.shortCode === 'pcs').id;
    const product = await http()
      .post('/api/v1/products')
      .set(auth(tokenA))
      .send({
        name: 'EMI Phone',
        unitId: pcsId,
        sku: `EMI-${stamp}`,
        costPricePoisha: 9_000_000,
        salePricePoisha: 12_000_000, // ৳1,20,000
        branchId,
        openingQuantity: 5,
      })
      .expect(201);
    productId = product.body.id;
    const customer = await http()
      .post('/api/v1/customers')
      .set(auth(tokenA))
      .send({ name: 'EMI Customer', phone: '01700000021' })
      .expect(201);
    customerId = customer.body.id;
  }, 120_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: [ownerA.email, ownerB.email] } } });
    await app.close();
  }, 60_000);

  const saleBody = (over: Record<string, unknown> = {}) => ({
    branchId,
    customerId,
    items: [{ productId, quantity: 1 }],
    payments: [{ method: 'CASH', amount: 20000 }], // down payment
    emi: { bankName: 'Test Bank', tenureMonths: 12, amount: 100000, cardReference: '**** 4321' },
    idempotencyKey: `emi-sale-${stamp}-${Math.random().toString(36).slice(2, 8)}`,
    ...over,
  });

  it('POS EMI: ৳20k down + ৳1,00,000 EMI = PAID, plan snapshot exact', async () => {
    const res = await http().post('/api/v1/sales').set(auth(tokenA)).send(saleBody()).expect(201);
    const sale = res.body.sale ?? res.body;
    saleId = sale.id;
    expect(sale.totalAmount).toBe('120000.00');
    expect(sale.paidAmount).toBe('120000.00');
    expect(sale.dueAmount).toBe('0.00');
    expect(sale.emiAmount).toBe('100000.00');
    // Only the down payment is a Payment row; EMI creates none.
    expect(sale.payments).toHaveLength(1);
    expect(sale.payments[0].amount).toBe('20000.00');
    const plan = sale.emiPlan;
    expect(plan.number).toBe('EMI-000001');
    expect(plan.bankName).toBe('Test Bank');
    expect(plan.tenureMonths).toBe(12);
    expect(plan.principalAmount).toBe('100000.00');
    expect(plan.monthlyEmiAmount).toBe('9025.83');
    expect(plan.processingFeeAmount).toBe('1000.00');
    expect(plan.merchantDiscountAmount).toBe('2000.00');
    expect(plan.settlementExpectedAmount).toBe('98000.00');
    expect(plan.settlementStatus).toBe('PENDING');
    expect(plan.schedule).toHaveLength(12);
    const scheduleSum = plan.schedule.reduce(
      (s: number, r: { amount: string }) => s + Math.round(Number(r.amount) * 100),
      0,
    );
    expect(scheduleSum).toBe(Math.round(Number(plan.totalPayableAmount) * 100));
    planId = plan.id;
  });

  it('guards: unknown bank, unoffered tenure, below minimum, no customer, over total', async () => {
    await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .send(saleBody({ emi: { bankName: 'Other Bank', tenureMonths: 12, amount: 100000 } }))
      .expect(422);
    await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .send(saleBody({ emi: { bankName: 'Test Bank', tenureMonths: 24, amount: 100000 } }))
      .expect(422);
    await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .send(
        saleBody({
          payments: [{ method: 'CASH', amount: 116000 }],
          emi: { bankName: 'Test Bank', tenureMonths: 3, amount: 4000 },
        }),
      )
      .expect(422);
    await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .send(saleBody({ customerId: undefined }))
      .expect(422);
    await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .send(
        saleBody({
          payments: [],
          emi: { bankName: 'Test Bank', tenureMonths: 12, amount: 120001 },
        }),
      )
      .expect(422);
  });

  it('register + summary + settlement received/undo (money recorded once)', async () => {
    const list = await http().get('/api/v1/emi-plans').set(auth(tokenA)).expect(200);
    expect(list.body.total).toBe(1);
    expect(list.body.items[0].number).toBe('EMI-000001');
    const summary = await http().get('/api/v1/emi-plans/summary').set(auth(tokenA)).expect(200);
    expect(summary.body.pendingCount).toBe(1);
    expect(summary.body.pendingSettlement).toBe('98000.00');
    expect(summary.body.financedTotal).toBe('100000.00');

    const settled = await http()
      .patch(`/api/v1/emi-plans/${planId}/settlement`)
      .set(auth(tokenA))
      .send({ action: 'RECEIVED', reference: 'SETTLE-1' })
      .expect(200);
    expect(settled.body.settlementStatus).toBe('RECEIVED');
    expect(settled.body.settlementReceivedAmount).toBe('98000.00');
    expect(settled.body.payments).toHaveLength(1);
    expect(settled.body.payments[0].method).toBe('BANK');
    expect(settled.body.payments[0].direction).toBe('IN');
    // Double-record is a conflict, never a second payment.
    await http()
      .patch(`/api/v1/emi-plans/${planId}/settlement`)
      .set(auth(tokenA))
      .send({ action: 'RECEIVED' })
      .expect(409);

    const undone = await http()
      .patch(`/api/v1/emi-plans/${planId}/settlement`)
      .set(auth(tokenA))
      .send({ action: 'PENDING' })
      .expect(200);
    expect(undone.body.settlementStatus).toBe('PENDING');
    expect(undone.body.payments).toHaveLength(2); // IN + mirror OUT

    // Receive again with the actual (slightly different) amount.
    const again = await http()
      .patch(`/api/v1/emi-plans/${planId}/settlement`)
      .set(auth(tokenA))
      .send({ action: 'RECEIVED', amount: 97950, reference: 'SETTLE-2' })
      .expect(200);
    expect(again.body.settlementReceivedAmount).toBe('97950.00');
  });

  it('voiding the sale cancels the plan and reverses the settlement', async () => {
    const voided = await http()
      .post(`/api/v1/sales/${saleId}/void`)
      .set(auth(tokenA))
      .send({})
      .expect(201);
    const sale = voided.body.sale ?? voided.body;
    expect(sale.status).toBe('CANCELLED');
    expect(sale.emiPlan.settlementStatus).toBe('CANCELLED');
    const detail = await http().get(`/api/v1/emi-plans/${planId}`).set(auth(tokenA)).expect(200);
    const net = detail.body.payments.reduce(
      (s: number, p: { direction: string; amount: string }) =>
        s + (p.direction === 'IN' ? 1 : -1) * Math.round(Number(p.amount) * 100),
      0,
    );
    expect(net).toBe(0);
    await http()
      .patch(`/api/v1/emi-plans/${planId}/settlement`)
      .set(auth(tokenA))
      .send({ action: 'RECEIVED' })
      .expect(409);
  });

  it('tenant isolation: other shop sees nothing', async () => {
    const list = await http().get('/api/v1/emi-plans').set(auth(tokenB)).expect(200);
    expect(list.body.total).toBe(0);
    await http().get(`/api/v1/emi-plans/${planId}`).set(auth(tokenB)).expect(404);
    await http()
      .patch(`/api/v1/emi-plans/${planId}/settlement`)
      .set(auth(tokenB))
      .send({ action: 'RECEIVED' })
      .expect(404);
  });
});
