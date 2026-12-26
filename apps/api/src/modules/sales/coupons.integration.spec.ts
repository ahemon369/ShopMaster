/**
 * POS coupons integration tests against real local PG (skipped in CI).
 *
 * Math: product ৳1000, coupon EID10 = 10% capped at ৳80, manual invoice
 * discount ৳50 -> discountAmount 130, total 870 (tax 0). Void returns
 * usedCount to 0. Tenant B cannot see/redeem tenant A's code.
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

describeLocal('POS coupons (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const ownerA = { email: `cpn-owner-a-${stamp}@test.example`, password: 'password-a-123' };
  const ownerB = { email: `cpn-owner-b-${stamp}@test.example`, password: 'password-b-123' };
  const createdTenantIds: string[] = [];
  let tokenA = '';
  let tokenB = '';
  let branchA = '';
  let branchB = '';
  let productId = '';
  let couponId = '';
  let saleId = '';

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

    const regA = await http()
      .post('/api/v1/auth/register')
      .send({
        shopName: `Coupon Shop A ${stamp}`,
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
        shopName: `Coupon Shop B ${stamp}`,
        businessTypeCode: 'GROCERY',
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
        name: 'Coupon Test Item',
        unitId: pcsId,
        sku: `CPN-${stamp}`,
        costPricePoisha: 60000,
        salePricePoisha: 100000,
        branchId: branchA,
        openingQuantity: 10,
      })
      .expect(201);
    productId = product.body.id;
  }, 120_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: createdTenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: [ownerA.email, ownerB.email] } } });
    await app.close();
  }, 60_000);

  it('CRUD: create normalizes code, duplicate 409, percent >100 rejected', async () => {
    const created = await http()
      .post('/api/v1/coupons')
      .set(auth(tokenA))
      .send({ code: ' eid10 ', type: 'PERCENT', value: 10, maxDiscount: 80, usageLimit: 2 })
      .expect(201);
    couponId = created.body.id;
    expect(created.body).toMatchObject({
      code: 'EID10',
      type: 'PERCENT',
      value: '10.00',
      maxDiscount: '80.00',
      usedCount: 0,
      active: true,
    });
    await http()
      .post('/api/v1/coupons')
      .set(auth(tokenA))
      .send({ code: 'EID10', type: 'FIXED', value: 50 })
      .expect(409);
    await http()
      .post('/api/v1/coupons')
      .set(auth(tokenA))
      .send({ code: 'TOOMUCH', type: 'PERCENT', value: 150 })
      .expect(400);
    const list = await http().get('/api/v1/coupons').set(auth(tokenA)).expect(200);
    expect(list.body.items).toHaveLength(1);
  });

  it('validate: preview with cap, honest errors for unknown/min/expired/inactive', async () => {
    const ok = await http()
      .post('/api/v1/coupons/validate')
      .set(auth(tokenA))
      .send({ code: 'eid10', subtotal: 1000 })
      .expect(200);
    expect(ok.body).toMatchObject({ valid: true, code: 'EID10', discountAmount: '80.00' });

    const missing = await http()
      .post('/api/v1/coupons/validate')
      .set(auth(tokenA))
      .send({ code: 'NOPE', subtotal: 1000 })
      .expect(422);
    expect(JSON.stringify(missing.body)).toContain('NOT_FOUND');

    const minCoupon = await http()
      .post('/api/v1/coupons')
      .set(auth(tokenA))
      .send({ code: 'MIN500', type: 'FIXED', value: 50, minSubtotal: 500 })
      .expect(201);
    const belowMin = await http()
      .post('/api/v1/coupons/validate')
      .set(auth(tokenA))
      .send({ code: 'MIN500', subtotal: 400 })
      .expect(422);
    expect(JSON.stringify(belowMin.body)).toContain('MIN_SUBTOTAL');

    await http()
      .patch(`/api/v1/coupons/${minCoupon.body.id}`)
      .set(auth(tokenA))
      .send({ endsAt: '2020-01-01T00:00:00.000Z' })
      .expect(200);
    const expired = await http()
      .post('/api/v1/coupons/validate')
      .set(auth(tokenA))
      .send({ code: 'MIN500', subtotal: 1000 })
      .expect(422);
    expect(JSON.stringify(expired.body)).toContain('EXPIRED');

    await http()
      .patch(`/api/v1/coupons/${minCoupon.body.id}`)
      .set(auth(tokenA))
      .send({ endsAt: null, active: false })
      .expect(200);
    const inactive = await http()
      .post('/api/v1/coupons/validate')
      .set(auth(tokenA))
      .send({ code: 'MIN500', subtotal: 1000 })
      .expect(422);
    expect(JSON.stringify(inactive.body)).toContain('INACTIVE');
    await http().delete(`/api/v1/coupons/${minCoupon.body.id}`).set(auth(tokenA)).expect(200);
  });

  it('sale with coupon + manual discount: server math, snapshot, usedCount++', async () => {
    const res = await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .set('Idempotency-Key', `cpn-sale-${stamp}`)
      .send({
        branchId: branchA,
        items: [{ productId, quantity: 1 }],
        couponCode: 'eid10',
        invoiceDiscountAmount: 50,
        payments: [{ method: 'CASH', amount: 870 }],
      })
      .expect(201);
    saleId = res.body.id;
    expect(res.body).toMatchObject({
      subtotal: '1000.00',
      couponCode: 'EID10',
      couponDiscountAmount: '80.00',
      discountAmount: '130.00',
      totalAmount: '870.00',
      paidAmount: '870.00',
    });
    const list = await http().get('/api/v1/coupons').set(auth(tokenA)).expect(200);
    expect(list.body.items.find((c: { id: string }) => c.id === couponId).usedCount).toBe(1);
  });

  it('usage limit enforced at sale; void restores usedCount', async () => {
    // Limit is 2, one used: second sale ok, third rejected.
    const second = await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .set('Idempotency-Key', `cpn-sale2-${stamp}`)
      .send({
        branchId: branchA,
        items: [{ productId, quantity: 1 }],
        couponCode: 'EID10',
        payments: [{ method: 'CASH', amount: 920 }],
      })
      .expect(201);
    expect(second.body.totalAmount).toBe('920.00');
    await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .set('Idempotency-Key', `cpn-sale3-${stamp}`)
      .send({
        branchId: branchA,
        items: [{ productId, quantity: 1 }],
        couponCode: 'EID10',
        payments: [{ method: 'CASH', amount: 920 }],
      })
      .expect(422);

    await http().post(`/api/v1/sales/${saleId}/void`).set(auth(tokenA)).send({}).expect(201);
    const list = await http().get('/api/v1/coupons').set(auth(tokenA)).expect(200);
    expect(list.body.items.find((c: { id: string }) => c.id === couponId).usedCount).toBe(1);
    const detail = await http().get(`/api/v1/sales/${saleId}`).set(auth(tokenA)).expect(200);
    expect(detail.body).toMatchObject({ status: 'CANCELLED', couponCode: 'EID10' });
  });

  it('cross-tenant: B cannot list, validate, edit or redeem A coupon', async () => {
    const listB = await http().get('/api/v1/coupons').set(auth(tokenB)).expect(200);
    expect(listB.body.items).toHaveLength(0);
    await http()
      .post('/api/v1/coupons/validate')
      .set(auth(tokenB))
      .send({ code: 'EID10', subtotal: 1000 })
      .expect(422);
    await http()
      .patch(`/api/v1/coupons/${couponId}`)
      .set(auth(tokenB))
      .send({ active: false })
      .expect(404);
    await http().delete(`/api/v1/coupons/${couponId}`).set(auth(tokenB)).expect(404);
    // Same code in B is a different coupon (unique per tenant).
    const ownB = await http()
      .post('/api/v1/coupons')
      .set(auth(tokenB))
      .send({ code: 'EID10', type: 'FIXED', value: 5 })
      .expect(201);
    expect(ownB.body.id).not.toBe(couponId);
    expect(branchB).toBeTruthy();
  });
});
