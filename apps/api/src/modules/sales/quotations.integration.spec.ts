/**
 * Quotation / estimate integration (real local PG, skipped in CI):
 * server totals, QT numbering, status/expiry, convert to real sale at
 * quoted price (stock + due), double-convert guard, custom-line guard,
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

describeLocal('Quotations (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const ownerA = { email: `qt-owner-a-${stamp}@test.example`, password: 'password-a-123' };
  const ownerB = { email: `qt-owner-b-${stamp}@test.example`, password: 'password-b-123' };
  const tenantIds: string[] = [];
  let tokenA = '';
  let tokenB = '';
  let branchId = '';
  let productId = '';
  let customerId = '';
  let quoteId = '';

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
    tokenA = await register(ownerA, `QT Shop A ${stamp}`);
    tokenB = await register(ownerB, `QT Shop B ${stamp}`);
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
        name: 'QT Fridge',
        unitId,
        sku: `QT-FRIDGE-${stamp}`,
        costPricePoisha: 3000000,
        salePricePoisha: 5000000, // ৳50,000 retail; quote will offer ৳45,000
        branchId,
        openingQuantity: 5,
      })
      .expect(201);
    productId = product.body.id;
    const customer = await http()
      .post('/api/v1/customers')
      .set(auth(tokenA))
      .send({ name: 'QT Customer', phone: '01700000004' })
      .expect(201);
    customerId = customer.body.id;
  }, 120_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: [ownerA.email, ownerB.email] } } });
    await app.close();
  }, 60_000);

  it('creates QT-000001 with server totals (quoted price, discounts, tax)', async () => {
    const res = await http()
      .post('/api/v1/quotations')
      .set(auth(tokenA))
      .send({
        branchId,
        customerId,
        validUntil: new Date(Date.now() + 7 * 86400_000).toISOString(),
        items: [
          { productId, quantity: 2, unitPrice: 45000, discountAmount: 1000 },
          { name: 'Delivery & installation', quantity: 1, unitPrice: 2000 },
        ],
        discountAmount: 500,
        taxRatePercent: 5,
        note: 'Eid offer',
      })
      .expect(201);
    quoteId = res.body.id;
    expect(res.body.number).toBe('QT-000001');
    expect(res.body.status).toBe('DRAFT');
    // subtotal 92000, discount 1500, tax 5% of 90500 = 4525, total 95025
    expect(res.body.subtotal).toBe('92000.00');
    expect(res.body.discountAmount).toBe('1500.00');
    expect(res.body.taxAmount).toBe('4525.00');
    expect(res.body.totalAmount).toBe('95025.00');
    expect(res.body.customerName).toBe('QT Customer');
    expect(res.body.items).toHaveLength(2);
    expect(res.body.business.name).toContain('QT Shop A');
  });

  it('tenant isolation: other tenant cannot see or convert', async () => {
    await http().get(`/api/v1/quotations/${quoteId}`).set(auth(tokenB)).expect(404);
    await http().post(`/api/v1/quotations/${quoteId}/convert`).set(auth(tokenB)).send({}).expect(404);
    const list = await http().get('/api/v1/quotations').set(auth(tokenB)).expect(200);
    expect(list.body.total).toBe(0);
  });

  it('custom line blocks conversion until linked to a product', async () => {
    const res = await http()
      .post(`/api/v1/quotations/${quoteId}/convert`)
      .set(auth(tokenA))
      .send({})
      .expect(422);
    expect(JSON.stringify(res.body)).toContain('Delivery');
    // Link it by editing: replace custom line with the product at ৳2,000.
    const updated = await http()
      .patch(`/api/v1/quotations/${quoteId}`)
      .set(auth(tokenA))
      .send({
        branchId,
        customerId,
        status: 'ACCEPTED',
        items: [
          { productId, quantity: 2, unitPrice: 45000, discountAmount: 1000 },
          { productId, name: 'Delivery & installation', quantity: 1, unitPrice: 2000 },
        ],
        discountAmount: 500,
        taxRatePercent: 5,
      })
      .expect(200);
    expect(updated.body.status).toBe('ACCEPTED');
    expect(updated.body.totalAmount).toBe('95025.00');
  });

  it('converts to a real sale at quoted prices: stock deducted, partial pay + due', async () => {
    const res = await http()
      .post(`/api/v1/quotations/${quoteId}/convert`)
      .set(auth(tokenA))
      .send({ payments: [{ method: 'CASH', amount: 50000 }] })
      .expect(201);
    expect(res.body.quotation.status).toBe('CONVERTED');
    expect(res.body.quotation.convertedSale.invoiceNo).toBe(res.body.sale.invoiceNo);
    expect(res.body.sale.totalAmount).toBe('95025.00');
    expect(res.body.sale.paidAmount).toBe('50000.00');
    expect(res.body.sale.dueAmount).toBe('45025.00');
    expect(res.body.sale.items[0].unitPrice).toBe('45000.00');

    const products = await http()
      .get(`/api/v1/pos/products?branchId=${branchId}&search=QT%20Fridge`)
      .set(auth(tokenA))
      .expect(200);
    // 5 - 2 - 1 = 2 left.
    expect(products.body.items[0].stockQuantity).toBe(2);
  });

  it('double conversion is rejected', async () => {
    await http().post(`/api/v1/quotations/${quoteId}/convert`).set(auth(tokenA)).send({}).expect(409);
    await http()
      .patch(`/api/v1/quotations/${quoteId}/status`)
      .set(auth(tokenA))
      .send({ status: 'DRAFT' })
      .expect(409);
  });

  it('expired quote reads EXPIRED and cannot convert; walk-in snapshot quote converts full-due creating customer', async () => {
    const expired = await http()
      .post('/api/v1/quotations')
      .set(auth(tokenA))
      .send({
        branchId,
        validUntil: new Date(Date.now() - 86400_000).toISOString(),
        items: [{ productId, quantity: 1 }],
      })
      .expect(201);
    expect(expired.body.number).toBe('QT-000002');
    expect(expired.body.status).toBe('EXPIRED');
    await http()
      .post(`/api/v1/quotations/${expired.body.id}/convert`)
      .set(auth(tokenA))
      .send({ payments: [{ method: 'CASH', amount: 50000 }] })
      .expect(422);

    const walkIn = await http()
      .post('/api/v1/quotations')
      .set(auth(tokenA))
      .send({
        branchId,
        customerName: 'Walk-in Rahim',
        customerPhone: '01800000004',
        items: [{ productId, quantity: 1, unitPrice: 48000 }],
      })
      .expect(201);
    const converted = await http()
      .post(`/api/v1/quotations/${walkIn.body.id}/convert`)
      .set(auth(tokenA))
      .send({})
      .expect(201);
    expect(converted.body.sale.totalAmount).toBe('48000.00');
    expect(converted.body.sale.dueAmount).toBe('48000.00');
    expect(converted.body.sale.customer.name).toBe('Walk-in Rahim');
  });
});
