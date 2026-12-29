/**
 * Public online catalog integration (real local PG, skipped in CI):
 * allow-list payload (no cost/wholesale/stock-qty leak), disabled 404,
 * slug uniqueness/reserved, server-priced order requests, inbox +
 * cross-tenant isolation.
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

describeLocal('Public online catalog (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const ownerA = { email: `cat-owner-a-${stamp}@test.example`, password: 'password-a-123' };
  const ownerB = { email: `cat-owner-b-${stamp}@test.example`, password: 'password-b-123' };
  const tenantIds: string[] = [];
  let tokenA = '';
  let tokenB = '';
  let slugA = '';
  let productId = '';
  let requestId = '';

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
    tokenA = await register(ownerA, `Catalog Shop A ${stamp}`);
    tokenB = await register(ownerB, `Catalog Shop B ${stamp}`);

    const me = await http().get('/api/v1/auth/me').set(auth(tokenA)).expect(200);
    expect(me.body.permissions).toContain('catalog.manage');
    const branchId = me.body.branches[0].id;
    const profile = await http().get('/api/v1/businesses/current').set(auth(tokenA)).expect(200);
    slugA = profile.body.catalogSlug;
    expect(slugA).toBeTruthy();
    expect(profile.body.catalogEnabled).toBe(true);
    await http()
      .patch('/api/v1/businesses/current')
      .set(auth(tokenA))
      .send({ phone: '01712345678', addressLine: 'Road 1', city: 'Dhaka' })
      .expect(200);

    const units = await http().get('/api/v1/units').set(auth(tokenA)).expect(200);
    const unitId = units.body.find((u: { shortCode: string }) => u.shortCode === 'pcs').id;
    const product = await http()
      .post('/api/v1/products')
      .set(auth(tokenA))
      .send({
        name: 'Catalog Phone',
        unitId,
        sku: `CAT-PHONE-${stamp}`,
        barcode: `CAT-BC-${stamp}`,
        costPricePoisha: 800000,
        salePricePoisha: 1000000,
        wholesalePricePoisha: 900000,
        branchId,
        openingQuantity: 7,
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

  it('public catalog leaks no cost/wholesale/stock-qty/internal fields', async () => {
    const res = await http().get(`/api/v1/public/catalog/${slugA}`).expect(200);
    expect(res.body.shop.name).toContain('Catalog Shop A');
    expect(res.body.shop.phone).toBe('01712345678');
    expect(res.body.products).toHaveLength(1);
    const p = res.body.products[0];
    expect(p.name).toBe('Catalog Phone');
    expect(p.price).toBe('10000.00');
    expect(p.inStock).toBe(true);
    const raw = JSON.stringify(res.body);
    for (const leak of [
      'costPrice',
      'wholesale',
      '8000',
      '9000',
      'sku',
      'barcode',
      'quantity',
      'tenantId',
      'supplier',
      'reorderLevel',
    ]) {
      expect(raw).not.toContain(leak);
    }
  });

  it('order request is server-priced and lands in the owner inbox', async () => {
    const res = await http()
      .post(`/api/v1/public/catalog/${slugA}/order-requests`)
      .send({
        customerName: 'Rahim Uddin',
        customerPhone: '01812345678',
        note: 'Deliver tomorrow',
        items: [{ productId, quantity: 2 }],
      })
      .expect(201);
    requestId = res.body.id;
    expect(res.body.number).toBe('OR-000001');
    expect(res.body.status).toBe('NEW');
    expect(res.body.totalAmount).toBe('20000.00');
    expect(res.body.items[0].unitPrice).toBe('10000.00');

    const inbox = await http().get('/api/v1/order-requests').set(auth(tokenA)).expect(200);
    expect(inbox.body.total).toBe(1);
    expect(inbox.body.newCount).toBe(1);

    // Cross-tenant: shop B sees nothing and cannot change A's request.
    const inboxB = await http().get('/api/v1/order-requests').set(auth(tokenB)).expect(200);
    expect(inboxB.body.total).toBe(0);
    await http()
      .patch(`/api/v1/order-requests/${requestId}/status`)
      .set(auth(tokenB))
      .send({ status: 'CANCELLED' })
      .expect(404);

    const updated = await http()
      .patch(`/api/v1/order-requests/${requestId}/status`)
      .set(auth(tokenA))
      .send({ status: 'CONTACTED' })
      .expect(200);
    expect(updated.body.status).toBe('CONTACTED');
  });

  it('rejects products from another tenant / unknown ids', async () => {
    await http()
      .post(`/api/v1/public/catalog/${slugA}/order-requests`)
      .send({
        customerName: 'Rahim Uddin',
        customerPhone: '01812345678',
        items: [{ productId: 'nonexistent-id', quantity: 1 }],
      })
      .expect(400);
  });

  it('slug uniqueness + reserved words enforced in Settings update', async () => {
    await http()
      .patch('/api/v1/businesses/current')
      .set(auth(tokenB))
      .send({ catalogSlug: slugA })
      .expect(409);
    await http()
      .patch('/api/v1/businesses/current')
      .set(auth(tokenA))
      .send({ catalogSlug: 'admin' })
      .expect(400);
    const renamed = await http()
      .patch('/api/v1/businesses/current')
      .set(auth(tokenA))
      .send({ catalogSlug: `my-shop-${stamp}` })
      .expect(200);
    expect(renamed.body.catalogSlug).toBe(`my-shop-${stamp}`);
    await http().get(`/api/v1/public/catalog/my-shop-${stamp}`).expect(200);
    await http().get(`/api/v1/public/catalog/${slugA}`).expect(404);
    slugA = `my-shop-${stamp}`;
  });

  it('disabled catalog 404s for view and order requests', async () => {
    await http()
      .patch('/api/v1/businesses/current')
      .set(auth(tokenA))
      .send({ catalogEnabled: false })
      .expect(200);
    await http().get(`/api/v1/public/catalog/${slugA}`).expect(404);
    await http()
      .post(`/api/v1/public/catalog/${slugA}/order-requests`)
      .send({
        customerName: 'Rahim Uddin',
        customerPhone: '01812345678',
        items: [{ productId, quantity: 1 }],
      })
      .expect(404);
    await http().get('/api/v1/public/catalog/no-such-shop-xyz').expect(404);
  });
});
