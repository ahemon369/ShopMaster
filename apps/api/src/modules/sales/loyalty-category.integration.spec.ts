/**
 * Category-wise loyalty earn integration (real local PG, skipped in CI):
 * ৳500 Grocery = 5 pts, ৳10,000 Smartphones (mobile rate) = 25 pts,
 * multi-category sum, void clawback.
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

describeLocal('Category-wise loyalty earn (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const owner = { email: `lc-owner-${stamp}@test.example`, password: 'password-123' };
  const tenantIds: string[] = [];
  let token = '';
  let branchId = '';
  let customerId = '';
  let groceryId = '';
  let phoneId = '';

  const http = () => request(app.getHttpServer());
  const auth = () => ({ Authorization: `Bearer ${token}` });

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

    const reg = await http()
      .post('/api/v1/auth/register')
      .send({
        shopName: `LC Shop ${stamp}`,
        businessTypeCode: 'GROCERY',
        ownerName: 'Owner',
        email: owner.email,
        password: owner.password,
      })
      .expect(201);
    tenantIds.push(reg.body.tenant.id);
    token = reg.body.accessToken;
    await http()
      .patch('/api/v1/businesses/current')
      .set(auth())
      .send({ settings: { taxRatePercent: 0 } })
      .expect(200);
    const me = await http().get('/api/v1/auth/me').set(auth()).expect(200);
    branchId = me.body.branches[0].id;
    const units = await http().get('/api/v1/units').set(auth()).expect(200);
    const unitId = units.body.find((u: { shortCode: string }) => u.shortCode === 'pcs').id;

    const mkCategory = async (name: string) => {
      const res = await http().post('/api/v1/categories').set(auth()).send({ name }).expect(201);
      return res.body.id as string;
    };
    const groceryCat = await mkCategory('Grocery');
    const phoneCat = await mkCategory('Smartphones');
    const mkProduct = async (name: string, sku: string, pricePoisha: number, categoryId: string) => {
      const res = await http()
        .post('/api/v1/products')
        .set(auth())
        .send({
          name,
          unitId,
          sku,
          categoryId,
          costPricePoisha: Math.floor(pricePoisha / 2),
          salePricePoisha: pricePoisha,
          branchId,
          openingQuantity: 10,
        })
        .expect(201);
      return res.body.id as string;
    };
    groceryId = await mkProduct('LC Rice', 'LC-RICE', 50000, groceryCat); // ৳500
    phoneId = await mkProduct('LC Phone', 'LC-PHONE', 1000000, phoneCat); // ৳10,000
    const customer = await http()
      .post('/api/v1/customers')
      .set(auth())
      .send({ name: 'LC Customer', phone: '01700000002' })
      .expect(201);
    customerId = customer.body.id;
  }, 120_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await prisma.user.deleteMany({ where: { email: owner.email } });
    await app.close();
  }, 60_000);

  it('earns per category and sums multi-category; void claws back', async () => {
    const sale = await http()
      .post('/api/v1/sales')
      .set(auth())
      .set('Idempotency-Key', `lc-sale-${stamp}`)
      .send({
        branchId,
        customerId,
        items: [
          { productId: groceryId, quantity: 1 },
          { productId: phoneId, quantity: 1 },
        ],
        payments: [{ method: 'CASH', amount: 10500 }],
      })
      .expect(201);
    // ৳500 grocery @10/1000 = 5; ৳10,000 smartphones @2.5/1000 = 25; total 30
    expect(sale.body.loyaltyPointsEarned).toBe(30);
    const customer = await http().get(`/api/v1/customers/${customerId}`).set(auth()).expect(200);
    expect(customer.body.loyaltyPoints).toBe(30);

    await http().post(`/api/v1/sales/${sale.body.id}/void`).set(auth()).send({}).expect(201);
    const after = await http().get(`/api/v1/customers/${customerId}`).set(auth()).expect(200);
    expect(after.body.loyaltyPoints).toBe(0);
  });

  it('awards retroactive points on due collection, no double, void claws all', async () => {
    // ৳500 grocery, pay half now: earn 2.5 of potential 5.
    const sale = await http()
      .post('/api/v1/sales')
      .set(auth())
      .set('Idempotency-Key', `lc-partial-${stamp}`)
      .send({
        branchId,
        customerId,
        items: [{ productId: groceryId, quantity: 1 }],
        payments: [
          { method: 'CASH', amount: 250 },
          { method: 'CREDIT', amount: 250 },
        ],
      })
      .expect(201);
    expect(sale.body.loyaltyPointsEarned).toBe(2.5);
    expect(sale.body.loyaltyPointsPotential).toBe(5);
    let customer = await http().get(`/api/v1/customers/${customerId}`).set(auth()).expect(200);
    expect(customer.body.loyaltyPoints).toBe(2.5);

    // Collect the rest: +2.5, total exactly 5.
    const collect = await http()
      .post(`/api/v1/customers/${customerId}/payments`)
      .set(auth())
      .send({ amount: 250, method: 'CASH' })
      .expect(201);
    expect(collect.body.loyaltyPointsAwarded).toBe(2.5);
    customer = await http().get(`/api/v1/customers/${customerId}`).set(auth()).expect(200);
    expect(customer.body.loyaltyPoints).toBe(5);
    const saleAfter = await http().get(`/api/v1/sales/${sale.body.id}`).set(auth()).expect(200);
    expect(saleAfter.body.loyaltyPointsEarned).toBe(5);
    expect(saleAfter.body.paymentStatus).toBe('PAID');

    // Collecting again is rejected (no balance) — no double award.
    await http()
      .post(`/api/v1/customers/${customerId}/payments`)
      .set(auth())
      .send({ amount: 250, method: 'CASH' })
      .expect(422);
    customer = await http().get(`/api/v1/customers/${customerId}`).set(auth()).expect(200);
    expect(customer.body.loyaltyPoints).toBe(5);

    // Void after full award claws back everything.
    await http().post(`/api/v1/sales/${sale.body.id}/void`).set(auth()).send({}).expect(201);
    customer = await http().get(`/api/v1/customers/${customerId}`).set(auth()).expect(200);
    expect(customer.body.loyaltyPoints).toBe(0);
  });
});
