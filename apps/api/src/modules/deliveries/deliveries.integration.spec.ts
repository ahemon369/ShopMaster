/**
 * Delivery management integration (real local PG, skipped in CI):
 * POS home-delivery charge in sale total + DL row with COD = due,
 * lifecycle guards, COD collection applied to sale due (no double
 * count), rider settlement, manual delivery, tenant isolation.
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

describeLocal('Delivery management (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const ownerA = { email: `dl-owner-a-${stamp}@test.example`, password: 'password-a-123' };
  const ownerB = { email: `dl-owner-b-${stamp}@test.example`, password: 'password-b-123' };
  const tenantIds: string[] = [];
  let tokenA = '';
  let tokenB = '';
  let branchId = '';
  let branchB = '';
  let customerId = '';
  let riderId = '';
  let productId = '';
  let saleId = '';
  let deliveryId = '';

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
    tokenA = await register(ownerA, `DL Shop A ${stamp}`);
    tokenB = await register(ownerB, `DL Shop B ${stamp}`);
    const me = await http().get('/api/v1/auth/me').set(auth(tokenA)).expect(200);
    branchId = me.body.branches[0].id;
    expect(me.body.permissions).toContain('delivery.manage');
    expect(me.body.permissions).toContain('delivery.collect');
    branchB = (await http().get('/api/v1/auth/me').set(auth(tokenB)).expect(200)).body.branches[0]
      .id;

    const units = await http().get('/api/v1/units').set(auth(tokenA)).expect(200);
    const pcsId = units.body.find((u: { shortCode: string }) => u.shortCode === 'pcs').id;
    const product = await http()
      .post('/api/v1/products')
      .set(auth(tokenA))
      .send({
        name: 'Delivery Phone',
        unitId: pcsId,
        sku: `DL-${stamp}`,
        costPricePoisha: 800000,
        salePricePoisha: 1000000,
        branchId,
        openingQuantity: 5,
      })
      .expect(201);
    productId = product.body.id;
    const customer = await http()
      .post('/api/v1/customers')
      .set(auth(tokenA))
      .send({ name: 'DL Customer', phone: '01700000011', address: 'House 1, Mirpur' })
      .expect(201);
    customerId = customer.body.id;
    const rider = await http()
      .post('/api/v1/employees')
      .set(auth(tokenA))
      .send({ name: 'DL Rider', phone: '01800000011', designation: 'Rider', salary: 12000 })
      .expect(201);
    riderId = rider.body.id;
  }, 120_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: [ownerA.email, ownerB.email] } } });
    await app.close();
  }, 60_000);

  it('POS home delivery: charge in total, DL-000001 with COD = due', async () => {
    const res = await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .send({
        branchId,
        customerId,
        items: [{ productId, quantity: 1 }],
        payments: [{ method: 'CREDIT', amount: 10060 }],
        idempotencyKey: `dl-sale-${stamp}`,
        delivery: {
          charge: 60,
          address: 'House 12, Road 5, Mirpur',
          area: 'Mirpur',
          riderEmployeeId: riderId,
          timeSlot: '4pm-6pm',
        },
      })
      .expect(201);
    const sale = res.body.sale ?? res.body;
    saleId = sale.id;
    expect(sale.totalAmount).toBe('10060.00');
    expect(sale.deliveryChargeAmount).toBe('60.00');
    expect(sale.dueAmount).toBe('10060.00');
    expect(sale.deliveries).toHaveLength(1);
    deliveryId = sale.deliveries[0].id;
    expect(sale.deliveries[0].number).toBe('DL-000001');
    expect(sale.deliveries[0].status).toBe('ASSIGNED');
    expect(sale.deliveries[0].codAmount).toBe('10060.00');
    expect(sale.deliveries[0].riderName).toBe('DL Rider');

    const summary = await http().get('/api/v1/deliveries/summary').set(auth(tokenA)).expect(200);
    expect(summary.body).toMatchObject({ pending: 1, onTheWay: 0, codPending: '10060.00' });
  });

  it('lifecycle guards + COD on delivery settles sale due exactly once', async () => {
    // Cannot jump ASSIGNED -> DELIVERED.
    await http()
      .patch(`/api/v1/deliveries/${deliveryId}/status`)
      .set(auth(tokenA))
      .send({ status: 'DELIVERED' })
      .expect(422);
    await http()
      .patch(`/api/v1/deliveries/${deliveryId}/status`)
      .set(auth(tokenA))
      .send({ status: 'PICKED_UP' })
      .expect(200);
    await http()
      .patch(`/api/v1/deliveries/${deliveryId}/status`)
      .set(auth(tokenA))
      .send({ status: 'ON_THE_WAY' })
      .expect(200);

    // Over-collect rejected, status untouched.
    await http()
      .patch(`/api/v1/deliveries/${deliveryId}/status`)
      .set(auth(tokenA))
      .send({ status: 'DELIVERED', codCollectedAmount: 10060.01, codMethod: 'CASH' })
      .expect(422);

    const delivered = await http()
      .patch(`/api/v1/deliveries/${deliveryId}/status`)
      .set(auth(tokenA))
      .send({
        status: 'DELIVERED',
        proofNote: 'Received by customer',
        codCollectedAmount: 10060,
        codMethod: 'CASH',
      })
      .expect(200);
    expect(delivered.body.status).toBe('DELIVERED');
    expect(delivered.body.codCollectedAmount).toBe('10060.00');
    expect(delivered.body.codPendingAmount).toBe('0.00');
    expect(delivered.body.codUnsettledAmount).toBe('10060.00');
    expect(delivered.body.payments).toHaveLength(1);
    expect(delivered.body.payments[0]).toMatchObject({
      direction: 'IN',
      method: 'CASH',
      amount: '10060.00',
      saleId,
    });

    // Sale due cleared, customer baki cleared — counted once.
    const sale = await http().get(`/api/v1/sales/${saleId}`).set(auth(tokenA)).expect(200);
    const saleBody = sale.body.sale ?? sale.body;
    expect(saleBody.dueAmount).toBe('0.00');
    expect(saleBody.paidAmount).toBe('10060.00');
    expect(saleBody.paymentStatus).toBe('PAID');
    const customer = await http()
      .get(`/api/v1/customers/${customerId}`)
      .set(auth(tokenA))
      .expect(200);
    expect(Number(customer.body.currentBalance)).toBe(0);

    // Terminal + no double collection.
    await http()
      .patch(`/api/v1/deliveries/${deliveryId}/status`)
      .set(auth(tokenA))
      .send({ status: 'ON_THE_WAY' })
      .expect(422);
    await http()
      .post(`/api/v1/deliveries/${deliveryId}/cod`)
      .set(auth(tokenA))
      .send({ amount: 1 })
      .expect(422);
  });

  it('rider settlement: unsettled list, settle stamps without new payment', async () => {
    const list = await http().get('/api/v1/deliveries/settlements').set(auth(tokenA)).expect(200);
    expect(list.body.totalUnsettled).toBe('10060.00');
    expect(list.body.riders).toHaveLength(1);
    expect(list.body.riders[0].riderName).toBe('DL Rider');
    expect(list.body.riders[0].totalUnsettled).toBe('10060.00');

    const settled = await http()
      .post('/api/v1/deliveries/settlements')
      .set(auth(tokenA))
      .send({ deliveryIds: [deliveryId] })
      .expect(201);
    expect(settled.body).toMatchObject({ settled: 1, total: '10060.00' });

    const after = await http().get('/api/v1/deliveries/settlements').set(auth(tokenA)).expect(200);
    expect(after.body.totalUnsettled).toBe('0.00');
    const detail = await http()
      .get(`/api/v1/deliveries/${deliveryId}`)
      .set(auth(tokenA))
      .expect(200);
    expect(detail.body.codSettledAt).toBeTruthy();
    expect(detail.body.codUnsettledAmount).toBe('0.00');
    // Settlement created no extra payment row.
    expect(detail.body.payments).toHaveLength(1);
    // Settling again conflicts.
    await http()
      .post('/api/v1/deliveries/settlements')
      .set(auth(tokenA))
      .send({ deliveryIds: [deliveryId] })
      .expect(409);
  });

  it('manual delivery: external rider, partial COD, failed -> returned', async () => {
    const res = await http()
      .post('/api/v1/deliveries')
      .set(auth(tokenA))
      .send({
        branchId,
        customerName: 'Manual Rahim',
        customerPhone: '01900000011',
        address: 'Block C, Uttara',
        area: 'Uttara',
        itemsNote: 'Parcel: charger',
        deliveryCharge: 80,
        codAmount: 580,
        riderName: 'External Karim',
        riderPhone: '01600000011',
      })
      .expect(201);
    expect(res.body.number).toBe('DL-000002');
    expect(res.body.status).toBe('ASSIGNED');
    const id = res.body.id;
    await http()
      .patch(`/api/v1/deliveries/${id}/status`)
      .set(auth(tokenA))
      .send({ status: 'PICKED_UP' })
      .expect(200);
    const partial = await http()
      .post(`/api/v1/deliveries/${id}/cod`)
      .set(auth(tokenA))
      .send({ amount: 200, method: 'BKASH' })
      .expect(201);
    expect(partial.body.codCollectedAmount).toBe('200.00');
    expect(partial.body.codPendingAmount).toBe('380.00');
    expect(partial.body.payments[0].saleId).toBeNull();
    await http()
      .patch(`/api/v1/deliveries/${id}/status`)
      .set(auth(tokenA))
      .send({ status: 'FAILED', failureReason: 'Customer not home' })
      .expect(200);
    const returned = await http()
      .patch(`/api/v1/deliveries/${id}/status`)
      .set(auth(tokenA))
      .send({ status: 'RETURNED' })
      .expect(200);
    expect(returned.body.status).toBe('RETURNED');
    // Collected COD still unsettled for the external rider.
    const list = await http().get('/api/v1/deliveries/settlements').set(auth(tokenA)).expect(200);
    expect(list.body.riders[0].riderName).toBe('External Karim');
    expect(list.body.totalUnsettled).toBe('200.00');
  });

  it('tenant isolation: other tenant cannot see/move/collect or use refs', async () => {
    await http().get(`/api/v1/deliveries/${deliveryId}`).set(auth(tokenB)).expect(404);
    await http()
      .patch(`/api/v1/deliveries/${deliveryId}/status`)
      .set(auth(tokenB))
      .send({ status: 'CANCELLED' })
      .expect(404);
    await http()
      .post(`/api/v1/deliveries/${deliveryId}/cod`)
      .set(auth(tokenB))
      .send({ amount: 1 })
      .expect(404);
    await http()
      .post('/api/v1/deliveries')
      .set(auth(tokenB))
      .send({ branchId: branchB, saleId, address: 'x' })
      .expect(404);
    const list = await http().get('/api/v1/deliveries').set(auth(tokenB)).expect(200);
    expect(list.body.total).toBe(0);
  });
});
