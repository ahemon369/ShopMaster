/**
 * QA item 2 regression: archived (isActive=false) products must not be
 * counted by aggregates while product lists hide them — brand chip counts,
 * dashboard totalProducts, billing usage, and inventory valuation/stock
 * lines (branch + warehouse). Runs only with a local root .env (real local
 * PostgreSQL), like the other integration suites; tenant/user deleted after.
 */
import { INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AllExceptionsFilter } from './filters/all-exceptions.filter';

const rootEnvPath = join(__dirname, '../../../../.env');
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

describeLocal('archived product count consistency (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const owner = { email: `arch-count-${stamp}@test.example`, password: 'password-a-123' };
  let token = '';
  let tenantId = '';

  const http = () => request(app.getHttpServer());
  const auth = (req: request.Test) => req.set('Authorization', `Bearer ${token}`);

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
        shopName: `Archived Counts ${stamp}`,
        shopType: 'GENERAL',
        ownerName: 'Owner',
        email: owner.email,
        password: owner.password,
      })
      .expect(201);
    token = reg.body.accessToken;
    tenantId = reg.body.tenant.id;
  }, 60_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: tenantId } });
    await prisma.user.deleteMany({ where: { email: owner.email } });
    await app.close();
  }, 60_000);

  it('excludes archived products from brand/dashboard/billing/valuation counts', async () => {
    const branches = await auth(http().get('/api/v1/branches')).expect(200);
    const branchId = branches.body[0].id;
    const units = await auth(http().get('/api/v1/units')).expect(200);
    const unitId = units.body.find((u: { shortCode: string }) => u.shortCode === 'pcs').id;
    const brand = await auth(http().post('/api/v1/brands'))
      .send({ name: 'CountBrand' })
      .expect(201);
    const warehouse = await auth(http().post('/api/v1/warehouses'))
      .send({ name: 'Count Warehouse', code: 'WH-COUNT' })
      .expect(201);
    const archivedWarehouse = await auth(http().post('/api/v1/warehouses'))
      .send({ name: 'Old Warehouse', code: 'WH-OLD' })
      .expect(201);

    const active = await auth(http().post('/api/v1/products'))
      .send({
        name: 'Active Widget',
        brandId: brand.body.id,
        unitId,
        costPricePoisha: 1000,
        salePricePoisha: 2000,
        branchId,
        openingQuantity: 10,
      })
      .expect(201);
    const archived = await auth(http().post('/api/v1/products'))
      .send({
        name: 'Archived Widget',
        brandId: brand.body.id,
        unitId,
        costPricePoisha: 5000,
        salePricePoisha: 9000,
        branchId,
        openingQuantity: 7,
      })
      .expect(201);
    // Archived product also holds warehouse stock.
    await auth(http().post('/api/v1/inventory/warehouse-stock-in'))
      .send({ warehouseId: warehouse.body.id, productId: archived.body.id, quantity: 3 })
      .expect(201);
    await auth(http().post('/api/v1/inventory/warehouse-stock-in'))
      .send({ warehouseId: warehouse.body.id, productId: active.body.id, quantity: 2 })
      .expect(201);

    await auth(http().delete(`/api/v1/products/${archived.body.id}`)).expect(200);
    await auth(http().delete(`/api/v1/warehouses/${archivedWarehouse.body.id}`)).expect(200);

    // Product list (reference behaviour): only the active product.
    const list = await auth(http().get('/api/v1/products')).expect(200);
    expect(list.body.total).toBe(1);

    // (a) Brand chip count.
    const brands = await auth(http().get('/api/v1/brands')).expect(200);
    expect(brands.body).toHaveLength(1);
    expect(brands.body[0]._count.products).toBe(1);

    // (b) Dashboard total.
    const dashboard = await auth(http().get('/api/v1/dashboard/summary')).expect(200);
    expect(dashboard.body.metrics.totalProducts).toBe(1);

    // (c) Billing usage (archived warehouse likewise excluded).
    const billing = await auth(http().get('/api/v1/billing/subscription')).expect(200);
    expect(billing.body.usage.products).toBe(1);
    expect(billing.body.usage.warehouses).toBe(1);

    // (d) Valuation: branch 10 + warehouse 2 active units only.
    const valuation = await auth(http().get('/api/v1/inventory/valuation')).expect(200);
    expect(valuation.body).toMatchObject({
      totalCostPoisha: 12 * 1000,
      totalRetailPoisha: 12 * 2000,
      totalUnits: 12,
      itemCount: 2,
    });

    // Warehouse list totals exclude the archived product's 3 units.
    const warehouses = await auth(http().get('/api/v1/warehouses')).expect(200);
    expect(warehouses.body).toHaveLength(1);
    expect(warehouses.body[0]).toMatchObject({ totalUnits: 2, itemCount: 1 });

    // Stock CSV export has no archived-product line.
    const csv = await auth(http().get('/api/v1/inventory/export.csv')).expect(200);
    expect(csv.text).toContain('Active Widget');
    expect(csv.text).not.toContain('Archived Widget');
  });
});
