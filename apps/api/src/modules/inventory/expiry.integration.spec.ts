/** Expiry alerts integration: buckets, summary value, tenant isolation. Local PG only. */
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
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m?.[1] && m[2] !== undefined && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}
const describeLocal = hasLocalEnv && process.env.DATABASE_URL ? describe : describe.skip;
const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

describeLocal('Expiry alerts (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const emails = [`exp-a-${stamp}@test.example`, `exp-b-${stamp}@test.example`];
  const tenantIds: string[] = [];
  let tokenA = ''; let tokenB = ''; let branchId = '';
  const http = () => request(app.getHttpServer());
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    const register = async (email: string, shop: string) => {
      const res = await http().post('/api/v1/auth/register')
        .send({ shopName: `${shop} ${stamp}`, businessTypeCode: 'PHARMACY', ownerName: 'Owner', email, password: 'password-12345' })
        .expect(201);
      tenantIds.push(res.body.tenant.id);
      return res.body.accessToken as string;
    };
    tokenA = await register(emails[0]!, 'Expiry A');
    tokenB = await register(emails[1]!, 'Expiry B');
    const me = await http().get('/api/v1/auth/me').set(auth(tokenA)).expect(200);
    branchId = me.body.branches[0].id;
    const units = await http().get('/api/v1/units').set(auth(tokenA)).expect(200);
    const pcsId = units.body.find((u: { shortCode: string }) => u.shortCode === 'pcs').id;
    const product = await http().post('/api/v1/products').set(auth(tokenA)).send({
      name: 'Paracetamol', unitId: pcsId, sku: `EXP-${stamp}`, costPricePoisha: 1000,
      salePricePoisha: 1500, branchId, openingQuantity: 10,
      trackBatchExpiry: true, openingBatchNo: 'SOON', openingExpiryDate: day(5),
    }).expect(201);
    const { prisma } = await import('@shopmaster/db');
    await prisma.stockBatch.createMany({ data: [
      { tenantId: tenantIds[0]!, productId: product.body.id, branchId, batchNo: 'OLD', expiryDate: new Date(`${day(-2)}T00:00:00Z`), quantity: 4, costPrice: 10 },
      { tenantId: tenantIds[0]!, productId: product.body.id, branchId, batchNo: 'MID', expiryDate: new Date(`${day(20)}T00:00:00Z`), quantity: 6, costPrice: 10 },
      { tenantId: tenantIds[0]!, productId: product.body.id, branchId, batchNo: 'FAR', expiryDate: new Date(`${day(200)}T00:00:00Z`), quantity: 8, costPrice: 10 },
      { tenantId: tenantIds[0]!, productId: product.body.id, branchId, batchNo: 'EMPTY', expiryDate: new Date(`${day(-1)}T00:00:00Z`), quantity: 0, costPrice: 10 },
    ] });
  }, 120_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: emails } } });
    await app.close();
  }, 60_000);

  it('buckets + summary + tenant isolation', async () => {
    const all = await http().get('/api/v1/inventory/expiry?bucket=all').set(auth(tokenA)).expect(200);
    expect(all.body.items.map((i: any) => i.batchNo)).toEqual(['OLD', 'SOON', 'MID', 'FAR']);
    expect(all.body.summary.expired).toMatchObject({ batches: 1, units: 4, valueAtCostPoisha: 4000 });
    expect(all.body.summary.within7.batches).toBe(1);
    expect(all.body.summary.within30).toMatchObject({ batches: 2, units: 16 });
    const expired = await http().get('/api/v1/inventory/expiry?bucket=expired').set(auth(tokenA)).expect(200);
    expect(expired.body.items).toHaveLength(1);
    expect(expired.body.items[0].daysLeft).toBeLessThan(0);
    const d30 = await http().get(`/api/v1/inventory/expiry?bucket=30&branchId=${branchId}`).set(auth(tokenA)).expect(200);
    expect(d30.body.items.map((i: any) => i.batchNo)).toEqual(['SOON', 'MID']);
    const other = await http().get('/api/v1/inventory/expiry?bucket=all').set(auth(tokenB)).expect(200);
    expect(other.body.items).toHaveLength(0);
    expect(other.body.summary.tracked.batches).toBe(0);
  });
});
