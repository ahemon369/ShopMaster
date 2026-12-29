/**
 * Facebook Order -> Invoice integration (real local PG, skipped in
 * CI): paste-parse with product match, invoice mode (server re-priced
 * matched line + custom line, customer phone dedupe, COD delivery),
 * quotation mode, order-request mode, convert existing, cross-tenant
 * isolation. No Facebook Graph API is faked.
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

describeLocal('Facebook orders (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const ownerA = { email: `fb-owner-a-${stamp}@test.example`, password: 'password-a-123' };
  const ownerB = { email: `fb-owner-b-${stamp}@test.example`, password: 'password-b-123' };
  const tenantIds: string[] = [];
  let tokenA = '';
  let tokenB = '';
  let branchId = '';
  let productId = '';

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
    tokenA = await register(ownerA, `FB Shop A ${stamp}`);
    tokenB = await register(ownerB, `FB Shop B ${stamp}`);

    const me = await http().get('/api/v1/auth/me').set(auth(tokenA)).expect(200);
    branchId = me.body.branches[0].id;
    const units = await http().get('/api/v1/units').set(auth(tokenA)).expect(200);
    const unitId = units.body.find((u: { shortCode: string }) => u.shortCode === 'pcs').id;
    const product = await http()
      .post('/api/v1/products')
      .set(auth(tokenA))
      .send({
        name: 'Samsung Galaxy A56',
        unitId,
        sku: `FB-A56-${stamp}`,
        costPricePoisha: 4000000,
        salePricePoisha: 4500000,
        branchId,
        openingQuantity: 10,
      })
      .expect(201);
    productId = product.body.id;
  }, 120_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: [ownerA.email, ownerB.email] } } });
    await app.close();
  }, 60_000);

  it('parses pasted Messenger text and suggests the catalog match', async () => {
    const res = await http()
      .post('/api/v1/facebook-orders/parse')
      .set(auth(tokenA))
      .send({
        text: [
          'Name: Rahim Uddin',
          'Phone: +8801712345678',
          'Address: House 12, Road 5, Dhanmondi, Dhaka',
          'Samsung Galaxy A56 x2 - 44000',
          'Delivery charge: 60',
        ].join('\n'),
      })
      .expect(201);
    expect(res.body.customerName).toBe('Rahim Uddin');
    expect(res.body.customerPhone).toBe('01712345678');
    expect(res.body.deliveryChargeHint).toBe(60);
    expect(res.body.items[0].suggestedProductId).toBe(productId);
    expect(res.body.items[0].quantity).toBe(2);
  });

  it('invoice mode: server re-prices matched line, custom line exact, COD delivery, customer dedupe', async () => {
    const payload = {
      branchId,
      source: 'FACEBOOK',
      rawText: 'Name: Rahim Uddin\nPhone: 01712345678',
      customerName: 'Rahim Uddin',
      customerPhone: '+8801712345678',
      customerAddress: 'House 12, Road 5, Dhanmondi, Dhaka',
      mode: 'INVOICE',
      items: [
        // Entered price 44000 must be ignored: server price 45000.
        { productId, name: 'Samsung Galaxy A56', quantity: 2, unitPrice: 44000 },
        { name: 'Phone Cover', quantity: 1, unitPrice: 500 },
      ],
      delivery: { charge: 60 },
      advance: { amount: 1000, method: 'BKASH', reference: 'TRX1' },
    };
    const res = await http()
      .post('/api/v1/facebook-orders')
      .set(auth(tokenA))
      .send(payload)
      .expect(201);
    expect(res.body.customerCreated).toBe(true);
    expect(res.body.order.source).toBe('FACEBOOK');
    expect(res.body.order.status).toBe('CONVERTED');
    expect(res.body.order.convertedSaleId).toBeTruthy();
    // Order total: 2x45000 + 500 + 60 delivery.
    expect(res.body.order.totalAmount).toBe('90560.00');
    const custom = res.body.order.items.find((i: { custom: boolean }) => i.custom);
    expect(custom.productName).toContain('(custom)');
    // Sale: same total (no VAT by default), advance paid, rest COD due.
    expect(res.body.sale.totalAmount).toBe('90560.00');
    expect(res.body.sale.paidAmount).toBe('1000.00');
    expect(res.body.sale.dueAmount).toBe('89560.00');
    expect(res.body.sale.deliveries).toHaveLength(1);
    expect(res.body.sale.deliveries[0].codAmount).toBe('89560.00');
    expect(res.body.sale.deliveries[0].orderRequestId).toBe(res.body.order.id);

    // Same phone again -> same customer, not created twice.
    const again = await http()
      .post('/api/v1/facebook-orders')
      .set(auth(tokenA))
      .send({
        branchId,
        customerName: 'Rahim Uddin',
        customerPhone: '01712345678',
        customerAddress: 'House 12, Road 5, Dhanmondi, Dhaka',
        mode: 'ORDER_REQUEST',
        items: [{ productId, name: 'Samsung Galaxy A56', quantity: 1 }],
      })
      .expect(201);
    expect(again.body.customerCreated).toBe(false);
    expect(again.body.order.customerId).toBe(res.body.order.customerId);
    expect(again.body.order.status).toBe('NEW');
  });

  it('quotation mode keeps custom lines; convert existing order to invoice', async () => {
    const quote = await http()
      .post('/api/v1/facebook-orders')
      .set(auth(tokenA))
      .send({
        branchId,
        customerName: 'Karim Hossain',
        customerPhone: '01812345678',
        customerAddress: 'Mirpur, Dhaka',
        mode: 'QUOTATION',
        items: [{ name: 'Unknown Gadget', quantity: 3, unitPrice: 200 }],
      })
      .expect(201);
    expect(quote.body.quotation.number).toMatch(/^QT-/);
    expect(quote.body.order.convertedQuotationId).toBe(quote.body.quotation.id);

    const lead = await http()
      .post('/api/v1/facebook-orders')
      .set(auth(tokenA))
      .send({
        branchId,
        customerName: 'Nusrat Jahan',
        customerPhone: '01612345678',
        customerAddress: 'Agrabad, Chattogram',
        mode: 'ORDER_REQUEST',
        items: [{ productId, name: 'Samsung Galaxy A56', quantity: 1 }],
        delivery: { charge: 80 },
      })
      .expect(201);
    expect(lead.body.delivery.number).toMatch(/^DL-/);
    const converted = await http()
      .post(`/api/v1/facebook-orders/${lead.body.order.id}/convert`)
      .set(auth(tokenA))
      .send({ branchId, mode: 'INVOICE' })
      .expect(201);
    expect(converted.body.sale.invoiceNo).toBeTruthy();
    expect(converted.body.order.status).toBe('CONVERTED');
    // Double convert is a conflict.
    await http()
      .post(`/api/v1/facebook-orders/${lead.body.order.id}/convert`)
      .set(auth(tokenA))
      .send({ branchId, mode: 'INVOICE' })
      .expect(409);
  });

  it('rejects bad phone and custom line without price; cross-tenant isolation', async () => {
    await http()
      .post('/api/v1/facebook-orders')
      .set(auth(tokenA))
      .send({
        branchId,
        customerName: 'Bad Phone',
        customerPhone: '12345',
        mode: 'ORDER_REQUEST',
        items: [{ productId, name: 'Samsung Galaxy A56', quantity: 1 }],
      })
      .expect(400);
    await http()
      .post('/api/v1/facebook-orders')
      .set(auth(tokenA))
      .send({
        branchId,
        customerName: 'No Price',
        customerPhone: '01512345678',
        mode: 'ORDER_REQUEST',
        items: [{ name: 'Mystery Item', quantity: 1 }],
      })
      .expect(422);

    const listB = await http().get('/api/v1/facebook-orders').set(auth(tokenB)).expect(200);
    expect(listB.body.total).toBe(0);
    const listA = await http().get('/api/v1/facebook-orders').set(auth(tokenA)).expect(200);
    expect(listA.body.total).toBeGreaterThanOrEqual(4);
    const foreignId = listA.body.items[0].id;
    await http()
      .post(`/api/v1/facebook-orders/${foreignId}/convert`)
      .set(auth(tokenB))
      .send({ branchId, mode: 'INVOICE' })
      .expect(404);
  });
});
