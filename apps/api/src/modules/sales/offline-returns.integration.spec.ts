/**
 * Offline returns sync integration (real local PG, skipped in CI):
 * happy path via manual invoiceNo + productId, duplicate idempotency,
 * over-return CONFLICT, cross-tenant isolation, loyalty clawback.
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

describeLocal('Offline returns sync (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const ownerA = { email: `or-owner-a-${stamp}@test.example`, password: 'password-a-123' };
  const ownerB = { email: `or-owner-b-${stamp}@test.example`, password: 'password-b-123' };
  const createdTenantIds: string[] = [];
  let tokenA = '';
  let tokenB = '';
  let branchId = '';
  let productId = '';
  let customerId = '';
  let invoiceNo = '';

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const syncReturn = (token: string, key: string, quantity: number) =>
    http()
      .post('/api/v1/sales/sync')
      .set(auth(token))
      .send({
        deviceId: 'or-device-1',
        sales: [],
        returns: [
          {
            idempotencyKey: key,
            clientCreatedAt: new Date().toISOString(),
            return: {
              invoiceNo,
              items: [{ productId, quantity }],
              refundMethod: 'CASH',
              reason: 'offline return test',
            },
          },
        ],
      })
      .expect(200);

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

    for (const [owner, shop] of [
      [ownerA, 'OR Grocery'],
      [ownerB, 'OR Other'],
    ] as const) {
      const reg = await http()
        .post('/api/v1/auth/register')
        .send({
          shopName: `${shop} ${stamp}`,
          businessTypeCode: 'GROCERY',
          ownerName: 'Owner',
          email: owner.email,
          password: owner.password,
        })
        .expect(201);
      createdTenantIds.push(reg.body.tenant.id);
      if (owner === ownerA) tokenA = reg.body.accessToken;
      else tokenB = reg.body.accessToken;
    }
    await http()
      .patch('/api/v1/businesses/current')
      .set(auth(tokenA))
      .send({ settings: { taxRatePercent: 0, invoicePrefix: 'INV' } })
      .expect(200);
    const me = await http().get('/api/v1/auth/me').set(auth(tokenA)).expect(200);
    branchId = me.body.branches[0].id;
    const units = await http().get('/api/v1/units').set(auth(tokenA)).expect(200);
    const unitId = units.body.find((u: { shortCode: string }) => u.shortCode === 'packet').id;
    const product = await http()
      .post('/api/v1/products')
      .set(auth(tokenA))
      .send({
        name: 'OR Rice',
        unitId,
        sku: 'OR-RICE',
        costPricePoisha: 6000,
        salePricePoisha: 10000,
        branchId,
        openingQuantity: 10,
      })
      .expect(201);
    productId = product.body.id;
    const customer = await http()
      .post('/api/v1/customers')
      .set(auth(tokenA))
      .send({ name: 'OR Customer', phone: '01700000001' })
      .expect(201);
    customerId = customer.body.id;
    const sale = await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .set('Idempotency-Key', `or-sale-${stamp}-key`)
      .send({
        branchId,
        customerId,
        items: [{ productId, quantity: 2 }],
        payments: [{ method: 'CASH', amount: 200 }],
      })
      .expect(201);
    invoiceNo = sale.body.invoiceNo;
    expect(sale.body.loyaltyPointsEarned).toBe(2);
  }, 120_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: createdTenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: [ownerA.email, ownerB.email] } } });
    await app.close();
  }, 60_000);

  it('syncs return: restock, refund, loyalty clawback; duplicate is idempotent', async () => {
    const res = await syncReturn(tokenA, `or-return-${stamp}-1`, 1);
    expect(res.body.results[0]).toMatchObject({
      kind: 'RETURN',
      status: 'SYNCED',
      invoiceNo,
      refundAmount: '100.00',
    });
    const dup = await syncReturn(tokenA, `or-return-${stamp}-1`, 1);
    expect(dup.body.results[0].status).toBe('DUPLICATE');
    expect(dup.body.results[0].returnId).toBe(res.body.results[0].returnId);

    const inv = await http().get(`/api/v1/inventory?branchId=${branchId}`).set(auth(tokenA)).expect(200);
    expect(inv.body.items.find((i: { productId: string }) => i.productId === productId).quantity).toBe(9);
    const customer = await http().get(`/api/v1/customers/${customerId}`).set(auth(tokenA)).expect(200);
    expect(customer.body.loyaltyPoints).toBe(1);
  });

  it('over-return returns CONFLICT, not dropped/applied', async () => {
    const res = await syncReturn(tokenA, `or-return-${stamp}-2`, 2);
    expect(res.body.results[0]).toMatchObject({ status: 'CONFLICT', errorCode: 'RETURN_CONFLICT' });
    const inv = await http().get(`/api/v1/inventory?branchId=${branchId}`).set(auth(tokenA)).expect(200);
    expect(inv.body.items.find((i: { productId: string }) => i.productId === productId).quantity).toBe(9);
  });

  it('tenant isolation: other tenant cannot return this invoice', async () => {
    const res = await syncReturn(tokenB, `or-return-${stamp}-3`, 1);
    expect(res.body.results[0].status).toBe('CONFLICT');
    expect(res.body.results[0].errorCode).toBe('SALE_NOT_FOUND');
  });
});
