/**
 * Delivery challan integration (real local PG, skipped in CI):
 * CH numbering, manual + from-sale prefill, status lifecycle guards,
 * no stock movement, tenant isolation.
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

describeLocal('Delivery challans (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const ownerA = { email: `ch-owner-a-${stamp}@test.example`, password: 'password-a-123' };
  const ownerB = { email: `ch-owner-b-${stamp}@test.example`, password: 'password-b-123' };
  const tenantIds: string[] = [];
  let tokenA = '';
  let tokenB = '';
  let branchId = '';
  let productId = '';
  let customerId = '';
  let saleId = '';
  let invoiceNo = '';
  let challanId = '';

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
    tokenA = await register(ownerA, `CH Shop A ${stamp}`);
    tokenB = await register(ownerB, `CH Shop B ${stamp}`);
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
        name: 'CH TV',
        unitId,
        sku: `CH-TV-${stamp}`,
        costPricePoisha: 3000000,
        salePricePoisha: 5000000,
        branchId,
        openingQuantity: 10,
      })
      .expect(201);
    productId = product.body.id;
    const customer = await http()
      .post('/api/v1/customers')
      .set(auth(tokenA))
      .send({ name: 'CH Customer', phone: '01700000005', address: 'House 1, Dhaka' })
      .expect(201);
    customerId = customer.body.id;
    const sale = await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .set('Idempotency-Key', `ch-sale-${stamp}`)
      .send({
        branchId,
        customerId,
        items: [{ productId, quantity: 2 }],
        payments: [{ method: 'CASH', amount: 100000 }],
      })
      .expect(201);
    saleId = sale.body.id;
    invoiceNo = sale.body.invoiceNo;
  }, 120_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: [ownerA.email, ownerB.email] } } });
    await app.close();
  }, 60_000);

  it('creates CH-000001 prefilled from sale (items/customer/branch/address), no stock move', async () => {
    const res = await http()
      .post('/api/v1/challans')
      .set(auth(tokenA))
      .send({ saleId, vehicle: 'Dhaka Metro-1234', driverName: 'Karim', driverPhone: '01800000005' })
      .expect(201);
    challanId = res.body.id;
    expect(res.body.number).toBe('CH-000001');
    expect(res.body.status).toBe('DRAFT');
    expect(res.body.branchId).toBe(branchId);
    expect(res.body.customerId).toBe(customerId);
    expect(res.body.customerName).toBe('CH Customer');
    expect(res.body.deliveryAddress).toBe('House 1, Dhaka');
    expect(res.body.sale.invoiceNo).toBe(invoiceNo);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].name).toBe('CH TV');
    expect(res.body.items[0].quantity).toBe(2);
    expect(res.body.totalQuantity).toBe(2);
    expect(res.body.business.name).toContain('CH Shop A');

    const products = await http()
      .get(`/api/v1/pos/products?branchId=${branchId}&search=CH%20TV`)
      .set(auth(tokenA))
      .expect(200);
    // 10 - 2 (sale) = 8; challan itself moved nothing.
    expect(products.body.items[0].stockQuantity).toBe(8);
  });

  it('status lifecycle: dispatch -> delivered (receivedBy), invalid jumps rejected', async () => {
    await http()
      .patch(`/api/v1/challans/${challanId}/status`)
      .set(auth(tokenA))
      .send({ status: 'DELIVERED' })
      .expect(422);
    const dispatched = await http()
      .patch(`/api/v1/challans/${challanId}/status`)
      .set(auth(tokenA))
      .send({ status: 'DISPATCHED' })
      .expect(200);
    expect(dispatched.body.dispatchedAt).toBeTruthy();
    // Dispatched challan is locked for edit/delete.
    await http()
      .patch(`/api/v1/challans/${challanId}`)
      .set(auth(tokenA))
      .send({ branchId, items: [{ productId, quantity: 1 }] })
      .expect(409);
    await http().delete(`/api/v1/challans/${challanId}`).set(auth(tokenA)).expect(409);

    const delivered = await http()
      .patch(`/api/v1/challans/${challanId}/status`)
      .set(auth(tokenA))
      .send({ status: 'DELIVERED', receivedBy: 'Rahim (customer brother)' })
      .expect(200);
    expect(delivered.body.deliveredAt).toBeTruthy();
    expect(delivered.body.receivedBy).toBe('Rahim (customer brother)');
    await http()
      .patch(`/api/v1/challans/${challanId}/status`)
      .set(auth(tokenA))
      .send({ status: 'DISPATCHED' })
      .expect(422);
  });

  it('manual challan with custom line, numbering continues, cancel + delete', async () => {
    const res = await http()
      .post('/api/v1/challans')
      .set(auth(tokenA))
      .send({
        branchId,
        customerName: 'Walk-in Buyer',
        customerPhone: '01900000005',
        deliveryAddress: 'Mirpur 10',
        items: [
          { productId, quantity: 1 },
          { name: 'Gift box', quantity: 3, unitLabel: 'box' },
        ],
      })
      .expect(201);
    expect(res.body.number).toBe('CH-000002');
    expect(res.body.totalQuantity).toBe(4);
    expect(res.body.items[1].unitLabel).toBe('box');

    const list = await http()
      .get('/api/v1/challans?status=DRAFT')
      .set(auth(tokenA))
      .expect(200);
    expect(list.body.total).toBe(1);
    expect(list.body.items[0].number).toBe('CH-000002');

    await http()
      .patch(`/api/v1/challans/${res.body.id}/status`)
      .set(auth(tokenA))
      .send({ status: 'CANCELLED' })
      .expect(200);
    await http().delete(`/api/v1/challans/${res.body.id}`).set(auth(tokenA)).expect(200);
    await http().get(`/api/v1/challans/${res.body.id}`).set(auth(tokenA)).expect(404);
  });

  it('tenant isolation: other tenant cannot see, edit or create from sale', async () => {
    await http().get(`/api/v1/challans/${challanId}`).set(auth(tokenB)).expect(404);
    await http()
      .patch(`/api/v1/challans/${challanId}/status`)
      .set(auth(tokenB))
      .send({ status: 'RETURNED' })
      .expect(404);
    await http().post('/api/v1/challans').set(auth(tokenB)).send({ saleId }).expect(404);
    const list = await http().get('/api/v1/challans').set(auth(tokenB)).expect(200);
    expect(list.body.total).toBe(0);
  });
});
