/**
 * Customer-wise wholesale pricing (real local PG, skipped in CI):
 * WHOLESALE-tier customer auto wholesale price (no priceType sent),
 * retail customer retail price, wholesale fallback to retail when the
 * product has no wholesale price, personal discount auto-applies.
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

describeLocal('Wholesale customer tier pricing (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const owner = { email: `wt-owner-${stamp}@test.example`, password: 'password-123' };
  const tenantIds: string[] = [];
  let token = '';
  let branchId = '';
  let wholesaleCustomerId = '';
  let retailCustomerId = '';
  let productId = '';
  let noWholesaleProductId = '';

  const http = () => request(app.getHttpServer());
  const auth = () => ({ Authorization: `Bearer ${token}` });
  const sell = (key: string, customerId: string, items: unknown[], amount: number) =>
    http()
      .post('/api/v1/sales')
      .set(auth())
      .set('Idempotency-Key', `wt-${key}-${stamp}`)
      .send({ branchId, customerId, items, payments: [{ method: 'CASH', amount }] });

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
        shopName: `WT Shop ${stamp}`,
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

    const mkProduct = async (name: string, sku: string, wholesalePricePoisha?: number) => {
      const res = await http()
        .post('/api/v1/products')
        .set(auth())
        .send({
          name,
          unitId,
          sku,
          costPricePoisha: 30000,
          salePricePoisha: 50000, // retail ৳500
          ...(wholesalePricePoisha ? { wholesalePricePoisha } : {}),
          branchId,
          openingQuantity: 20,
        })
        .expect(201);
      return res.body.id as string;
    };
    productId = await mkProduct('WT Rice', 'WT-RICE', 40000); // wholesale ৳400
    noWholesaleProductId = await mkProduct('WT Oil', 'WT-OIL');

    const wholesale = await http()
      .post('/api/v1/customers')
      .set(auth())
      .send({ name: 'WT Paikari', phone: '01700000011', priceTier: 'WHOLESALE' })
      .expect(201);
    expect(wholesale.body.priceTier).toBe('WHOLESALE');
    wholesaleCustomerId = wholesale.body.id;
    const retail = await http()
      .post('/api/v1/customers')
      .set(auth())
      .send({ name: 'WT Retail', phone: '01700000012' })
      .expect(201);
    expect(retail.body.priceTier).toBe('RETAIL');
    retailCustomerId = retail.body.id;
  }, 120_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await prisma.user.deleteMany({ where: { email: owner.email } });
    await app.close();
  }, 60_000);

  it('wholesale customer auto-gets wholesale price without priceType', async () => {
    const sale = await sell('ws', wholesaleCustomerId, [{ productId, quantity: 2 }], 800).expect(201);
    expect(sale.body.items[0]).toMatchObject({ unitPrice: '400.00', priceType: 'WHOLESALE' });
    expect(sale.body.totalAmount).toBe('800.00');
  });

  it('retail customer gets retail price', async () => {
    const sale = await sell('rt', retailCustomerId, [{ productId, quantity: 1 }], 500).expect(201);
    expect(sale.body.items[0]).toMatchObject({ unitPrice: '500.00', priceType: 'RETAIL' });
    expect(sale.body.totalAmount).toBe('500.00');
  });

  it('wholesale fallback to retail when no wholesale price set', async () => {
    const sale = await sell(
      'fb',
      wholesaleCustomerId,
      [{ productId: noWholesaleProductId, quantity: 1 }],
      500,
    ).expect(201);
    expect(sale.body.items[0]).toMatchObject({ unitPrice: '500.00', priceType: 'WHOLESALE' });
  });

  it('personal discountPercent auto-applies as invoice discount', async () => {
    await http()
      .patch(`/api/v1/customers/${retailCustomerId}`)
      .set(auth())
      .send({ discountPercent: 10 })
      .expect(200);
    const sale = await sell('disc', retailCustomerId, [{ productId, quantity: 1 }], 450).expect(201);
    expect(sale.body.discountAmount).toBe('50.00');
    expect(sale.body.totalAmount).toBe('450.00');
  });
});
