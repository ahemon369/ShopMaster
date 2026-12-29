/**
 * Exchange / trade-in integration tests against real local PG (skipped in CI).
 *
 * Math: new phone ৳20,000, trade-in ৳8,000 (payment-in-kind) + cash ৳7,000
 * -> paid ৳15,000, due ৳5,000, exchangeAmount ৳8,000, Payment rows = cash
 * only. Loyalty (General 10/৳1,000): potential 200, earned on paid
 * proportion (15,000/20,000) = 150. Used unit enters stock +1
 * (EXCHANGE_IN) as "(Used)" product, cost = exchange value. Void reverses
 * stock (EXCHANGE_OUT), archives the auto product, claws loyalty back.
 * Exchange above the sale total is 422; record-only moves no stock;
 * duplicate in-stock IMEI is 422; resale flips the register to RESOLD;
 * tenant B sees none of tenant A's exchanges.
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

describeLocal('Exchange / trade-in (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const ownerA = { email: `ex-owner-a-${stamp}@test.example`, password: 'password-a-123' };
  const ownerB = { email: `ex-owner-b-${stamp}@test.example`, password: 'password-b-123' };
  const createdTenantIds: string[] = [];
  let tokenA = '';
  let tokenB = '';
  let branchA = '';
  let branchB = '';
  let tenantA = '';
  let productId = '';
  let customerId = '';
  let sale1Id = '';
  let usedProductId = '';
  let keySeq = 0;
  const key = () => `ex-${stamp}-${++keySeq}-key`;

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
        shopName: `Exchange Shop A ${stamp}`,
        businessTypeCode: 'ELECTRONICS',
        ownerName: 'Owner A',
        email: ownerA.email,
        password: ownerA.password,
      })
      .expect(201);
    tokenA = regA.body.accessToken;
    tenantA = regA.body.tenant.id;
    createdTenantIds.push(tenantA);
    const regB = await http()
      .post('/api/v1/auth/register')
      .send({
        shopName: `Exchange Shop B ${stamp}`,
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
        name: 'New Phone X',
        unitId: pcsId,
        sku: `EXNEW-${stamp}`,
        costPricePoisha: 1500000,
        salePricePoisha: 2000000,
        branchId: branchA,
        openingQuantity: 10,
      })
      .expect(201);
    productId = product.body.id;

    const customer = await http()
      .post('/api/v1/customers')
      .set(auth(tokenA))
      .send({ name: 'Trade-in Customer', phone: `017${stamp.slice(-8)}` })
      .expect(201);
    customerId = customer.body.id;
  }, 120_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: createdTenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: [ownerA.email, ownerB.email] } } });
    await app.close();
  }, 60_000);

  it('money math + stock-in + loyalty: 20000 - 8000 exchange - 7000 cash = 5000 due', async () => {
    const res = await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .send({
        branchId: branchA,
        customerId,
        items: [{ productId, quantity: 1 }],
        payments: [
          { method: 'CASH', amount: 7000 },
          { method: 'CREDIT', amount: 5000 },
        ],
        exchanges: [
          {
            name: 'Samsung Galaxy A52',
            brand: 'Samsung',
            model: 'Galaxy A52 128GB',
            imeiSerial: `IMEI-${stamp}-1`,
            condition: 'Good, battery 85%',
            exchangeValue: 8000,
            resalePrice: 10500,
          },
        ],
        idempotencyKey: key(),
      })
      .expect(201);
    sale1Id = res.body.id;
    expect(res.body).toMatchObject({
      totalAmount: '20000.00',
      exchangeAmount: '8000.00',
      paidAmount: '15000.00',
      dueAmount: '5000.00',
      paymentStatus: 'PARTIALLY_PAID',
      loyaltyPointsEarned: 150,
    });
    // Payment rows are money only — no 8000 exchange row.
    expect(res.body.payments).toHaveLength(1);
    expect(res.body.payments[0]).toMatchObject({ method: 'CASH', amount: '7000.00' });
    expect(res.body.exchanges).toHaveLength(1);
    const exchange = res.body.exchanges[0];
    expect(exchange).toMatchObject({
      name: 'Samsung Galaxy A52',
      exchangeValue: '8000.00',
      status: 'IN_STOCK',
      addToStock: true,
      autoCreatedProduct: true,
    });
    usedProductId = exchange.productId;
    expect(usedProductId).toBeTruthy();

    const { prisma } = await import('@shopmaster/db');
    const used = await prisma.product.findUnique({
      where: { id: usedProductId },
      include: { category: true, brand: true },
    });
    expect(used).toMatchObject({
      name: '(Used) Samsung Galaxy A52',
      costPricePoisha: 800000,
      salePricePoisha: 1050000,
      tenantId: tenantA,
    });
    expect(used?.category?.name).toBe('Used / Trade-in');
    expect(used?.brand?.name).toBe('Samsung');
    const stock = await prisma.branchStock.findFirst({
      where: { tenantId: tenantA, branchId: branchA, productId: usedProductId, variantId: null },
    });
    expect(stock?.quantity).toBe(1);
    const movement = await prisma.stockMovement.findFirst({
      where: { tenantId: tenantA, productId: usedProductId, type: 'EXCHANGE_IN' },
    });
    expect(movement).toMatchObject({ quantityDelta: 1, balanceAfter: 1 });
    const customer = await prisma.customer.findUnique({ where: { id: customerId } });
    expect(Number(customer?.currentBalance)).toBe(5000);
    expect(Number(customer?.loyaltyPoints)).toBe(150);
  });

  it('cap: exchange above sale total is 422; duplicate in-stock IMEI is 422', async () => {
    await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .send({
        branchId: branchA,
        items: [{ productId, quantity: 1 }],
        payments: [],
        exchanges: [{ name: 'Too Valuable', exchangeValue: 20000.01 }],
        idempotencyKey: key(),
      })
      .expect(422);
    await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .send({
        branchId: branchA,
        items: [{ productId, quantity: 1 }],
        payments: [{ method: 'CASH', amount: 15000 }],
        exchanges: [
          { name: 'Same Phone Again', imeiSerial: `IMEI-${stamp}-1`, exchangeValue: 5000 },
        ],
        idempotencyKey: key(),
      })
      .expect(422);
  });

  it('exchange == total: walk-in, no money, PAID; record-only moves no stock', async () => {
    const res = await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .send({
        branchId: branchA,
        items: [{ productId, quantity: 1 }],
        payments: [],
        exchanges: [
          {
            name: 'Old Feature Phone',
            imeiSerial: `IMEI-${stamp}-2`,
            exchangeValue: 20000,
            addToStock: false,
          },
        ],
        idempotencyKey: key(),
      })
      .expect(201);
    expect(res.body).toMatchObject({
      paidAmount: '20000.00',
      dueAmount: '0.00',
      exchangeAmount: '20000.00',
      paymentStatus: 'PAID',
    });
    expect(res.body.payments).toHaveLength(0);
    expect(res.body.exchanges[0]).toMatchObject({
      status: 'RECORD_ONLY',
      productId: null,
      addToStock: false,
    });
  });

  it('register lists exchanges with resale status + summary; tenant B sees none', async () => {
    const list = await http().get('/api/v1/sales/exchanges').set(auth(tokenA)).expect(200);
    expect(list.body.total).toBe(2);
    expect(list.body.summary).toMatchObject({
      count: 2,
      totalValue: '28000.00',
      inStockCount: 1,
      inStockValue: '8000.00',
    });
    const inStock = list.body.items.find(
      (i: { imeiSerial: string }) => i.imeiSerial === `IMEI-${stamp}-1`,
    );
    expect(inStock.resaleStatus).toBe('IN_STOCK');
    expect(inStock.sale.invoiceNo).toBeTruthy();

    const listB = await http().get('/api/v1/sales/exchanges').set(auth(tokenB)).expect(200);
    expect(listB.body.total).toBe(0);
    // Cross-tenant: B cannot void A's sale nor link A's used product.
    await http().post(`/api/v1/sales/${sale1Id}/void`).set(auth(tokenB)).send({}).expect(404);
    const unitsB = await http().get('/api/v1/units').set(auth(tokenB)).expect(200);
    const pcsB = unitsB.body.find((u: { shortCode: string }) => u.shortCode === 'pcs').id;
    const productB = await http()
      .post('/api/v1/products')
      .set(auth(tokenB))
      .send({
        name: 'B Phone',
        unitId: pcsB,
        sku: `EXB-${stamp}`,
        costPricePoisha: 100000,
        salePricePoisha: 200000,
        branchId: branchB,
        openingQuantity: 5,
      })
      .expect(201);
    await http()
      .post('/api/v1/sales')
      .set(auth(tokenB))
      .send({
        branchId: branchB,
        items: [{ productId: productB.body.id, quantity: 1 }],
        payments: [{ method: 'CASH', amount: 1000 }],
        exchanges: [{ name: 'Link A product', exchangeValue: 1000, productId: usedProductId }],
        idempotencyKey: key(),
      })
      .expect(404);
  });

  it('void reverses exchange stock, archives auto product, claws loyalty/due', async () => {
    const res = await http()
      .post(`/api/v1/sales/${sale1Id}/void`)
      .set(auth(tokenA))
      .send({})
      .expect(201);
    expect(res.body.status).toBe('CANCELLED');
    expect(res.body.exchanges[0]).toMatchObject({ status: 'REVERSED' });
    expect(res.body.exchanges[0].reversedAt).toBeTruthy();

    const { prisma } = await import('@shopmaster/db');
    const stock = await prisma.branchStock.findFirst({
      where: { tenantId: tenantA, branchId: branchA, productId: usedProductId, variantId: null },
    });
    expect(stock?.quantity).toBe(0);
    const out = await prisma.stockMovement.findFirst({
      where: { tenantId: tenantA, productId: usedProductId, type: 'EXCHANGE_OUT' },
    });
    expect(out).toMatchObject({ quantityDelta: -1, balanceAfter: 0 });
    const used = await prisma.product.findUnique({ where: { id: usedProductId } });
    expect(used?.isActive).toBe(false);
    expect(used?.deletedAt).toBeTruthy();
    const customer = await prisma.customer.findUnique({ where: { id: customerId } });
    expect(Number(customer?.currentBalance)).toBe(0);
    expect(Number(customer?.loyaltyPoints)).toBe(0);
    // New phone restocked: 10 - 1 (sale1) - 1 (record-only sale) + 1 (void) = 9.
    const newStock = await prisma.branchStock.findFirst({
      where: { tenantId: tenantA, branchId: branchA, productId, variantId: null },
    });
    expect(newStock?.quantity).toBe(9);
  });

  it('resale flips register status to RESOLD', async () => {
    const sale = await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .send({
        branchId: branchA,
        items: [{ productId, quantity: 1 }],
        payments: [{ method: 'CASH', amount: 14000 }],
        exchanges: [
          {
            name: 'Xiaomi Redmi Note',
            brand: 'Xiaomi',
            imeiSerial: `IMEI-${stamp}-3`,
            exchangeValue: 6000,
            resalePrice: 7500,
          },
        ],
        idempotencyKey: key(),
      })
      .expect(201);
    const resaleProductId = sale.body.exchanges[0].productId;
    await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .send({
        branchId: branchA,
        items: [{ productId: resaleProductId, quantity: 1 }],
        payments: [{ method: 'CASH', amount: 7500 }],
        idempotencyKey: key(),
      })
      .expect(201);
    const resold = await http()
      .get('/api/v1/sales/exchanges?status=RESOLD')
      .set(auth(tokenA))
      .expect(200);
    expect(resold.body.total).toBe(1);
    expect(resold.body.items[0]).toMatchObject({
      imeiSerial: `IMEI-${stamp}-3`,
      resaleStatus: 'RESOLD',
    });
  });
});
