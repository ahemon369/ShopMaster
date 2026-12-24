/**
 * Phase 2 integration tests against the real local PostgreSQL.
 * Runs only when a local root .env exists (developer machine / Muse VM);
 * skipped in CI like the Phase 1 suite. Created tenants/users are deleted
 * afterwards (tenant cascade removes catalog + ledger rows).
 */
import { INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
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

describeLocal('Phase 2 catalog + inventory (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const ownerA = { email: `cat-a-${stamp}@test.example`, password: 'password-a-123' };
  const ownerB = { email: `cat-b-${stamp}@test.example`, password: 'password-b-123' };
  const cashier = { email: `cat-cashier-${stamp}@test.example`, password: 'password-c-123' };
  const createdTenantIds: string[] = [];
  const createdEmails = [ownerA.email, ownerB.email, cashier.email];
  let tokenA = '';
  let tokenB = '';
  let tenantAId = '';
  let branchAId = '';
  let unitAId = '';
  let productAId = '';

  const http = () => request(app.getHttpServer());
  const asA = (req: request.Test) => req.set('Authorization', `Bearer ${tokenA}`);
  const asB = (req: request.Test) => req.set('Authorization', `Bearer ${tokenB}`);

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
        shopName: `Catalog A ${stamp}`,
        shopType: 'GROCERY',
        ownerName: 'Owner A',
        email: ownerA.email,
        password: ownerA.password,
      })
      .expect(201);
    tokenA = regA.body.accessToken;
    tenantAId = regA.body.tenant.id;
    createdTenantIds.push(tenantAId);

    const regB = await http()
      .post('/api/v1/auth/register')
      .send({
        shopName: `Catalog B ${stamp}`,
        shopType: 'GENERAL',
        ownerName: 'Owner B',
        email: ownerB.email,
        password: ownerB.password,
      })
      .expect(201);
    tokenB = regB.body.accessToken;
    createdTenantIds.push(regB.body.tenant.id);

    const branches = await asA(http().get('/api/v1/branches')).expect(200);
    branchAId = branches.body[0].id;
  }, 60_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: createdTenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: createdEmails } } });
    await app.close();
  }, 60_000);

  it('seeds default units and creates category + product with opening stock', async () => {
    const units = await asA(http().get('/api/v1/units')).expect(200);
    const codes = units.body.map((u: { shortCode: string }) => u.shortCode);
    expect(codes).toEqual(
      expect.arrayContaining(['pcs', 'kg', 'g', 'litre', 'ml', 'packet', 'dozen']),
    );
    unitAId = units.body.find((u: { shortCode: string }) => u.shortCode === 'packet').id;

    const category = await asA(http().post('/api/v1/categories'))
      .send({ name: 'Rice & Grains' })
      .expect(201);
    await asA(http().post('/api/v1/categories')).send({ name: 'Rice & Grains' }).expect(409);

    const product = await asA(http().post('/api/v1/products'))
      .send({
        name: 'Miniket Rice 5kg',
        categoryId: category.body.id,
        unitId: unitAId,
        sku: 'RICE-5KG',
        barcode: '8941100123456',
        costPricePoisha: 42000,
        salePricePoisha: 48000,
        reorderLevel: 10,
        branchId: branchAId,
        openingQuantity: 50,
      })
      .expect(201);
    productAId = product.body.id;
    expect(product.body.salePricePoisha).toBe(48000);

    const inventory = await asA(http().get(`/api/v1/inventory?branchId=${branchAId}`)).expect(200);
    const row = inventory.body.items.find((i: { productId: string }) => i.productId === productAId);
    expect(row.quantity).toBe(50);
    expect(row.lowStock).toBe(false);

    const movements = await asA(
      http().get(`/api/v1/inventory/movements?productId=${productAId}`),
    ).expect(200);
    expect(movements.body.total).toBe(1);
    expect(movements.body.items[0].type).toBe('OPENING');
    expect(movements.body.items[0].balanceAfter).toBe(50);
  });

  it('rejects duplicate SKU/barcode in same tenant, allows same SKU in another', async () => {
    await asA(http().post('/api/v1/products'))
      .send({ name: 'Copy Rice', unitId: unitAId, sku: 'RICE-5KG' })
      .expect(409);
    await asA(http().post('/api/v1/products'))
      .send({ name: 'Copy Rice 2', unitId: unitAId, barcode: '8941100123456' })
      .expect(409);

    const unitsB = await asB(http().get('/api/v1/units')).expect(200);
    const unitBId = unitsB.body.find((u: { shortCode: string }) => u.shortCode === 'packet').id;
    await asB(http().post('/api/v1/products'))
      .send({ name: 'B Rice', unitId: unitBId, sku: 'RICE-5KG', barcode: '8941100123456' })
      .expect(201);
  });

  it('cross-tenant isolation: B cannot read/update/archive/adjust A product', async () => {
    await asB(http().get(`/api/v1/products/${productAId}`)).expect(404);
    await asB(http().patch(`/api/v1/products/${productAId}`))
      .send({ name: 'Hijacked' })
      .expect(404);
    await asB(http().delete(`/api/v1/products/${productAId}`)).expect(404);

    const branchesB = await asB(http().get('/api/v1/branches')).expect(200);
    await asB(http().post('/api/v1/inventory/adjustments'))
      .send({
        branchId: branchesB.body[0].id,
        productId: productAId,
        quantityDelta: 5,
        reason: 'cross tenant attempt',
      })
      .expect(404);
    // B addressing A's branch directly is also invisible.
    await asB(http().get(`/api/v1/inventory?branchId=${branchAId}`)).expect(404);

    const inventoryB = await asB(http().get('/api/v1/inventory')).expect(200);
    expect(
      inventoryB.body.items.some((i: { productId: string }) => i.productId === productAId),
    ).toBe(false);

    const searchB = await asB(http().get('/api/v1/products?search=Miniket')).expect(200);
    expect(searchB.body.total).toBe(0);
  });

  it('adjustments keep ledger invariant and reject negative stock', async () => {
    await asA(http().post('/api/v1/inventory/adjustments'))
      .send({ branchId: branchAId, productId: productAId, quantityDelta: 10, reason: 'Restock' })
      .expect(201);
    // 60 in stock; removing 61 must fail cleanly and write nothing.
    await asA(http().post('/api/v1/inventory/adjustments'))
      .send({
        branchId: branchAId,
        productId: productAId,
        quantityDelta: -61,
        reason: 'Too much out',
      })
      .expect(422);
    const out = await asA(http().post('/api/v1/inventory/adjustments'))
      .send({
        branchId: branchAId,
        productId: productAId,
        quantityDelta: -51,
        reason: 'Damaged bags removed',
      })
      .expect(201);
    expect(out.body.quantity).toBe(9);

    const { prisma } = await import('@shopmaster/db');
    const stock = await prisma.branchStock.findFirstOrThrow({
      where: { tenantId: tenantAId, branchId: branchAId, productId: productAId },
    });
    const ledger = await prisma.stockMovement.findMany({
      where: { tenantId: tenantAId, branchId: branchAId, productId: productAId },
      orderBy: { createdAt: 'asc' },
    });
    const sum = ledger.reduce((acc, m) => acc + m.quantityDelta, 0);
    expect(stock.quantity).toBe(9);
    expect(sum).toBe(stock.quantity);
    expect(ledger[ledger.length - 1]?.balanceAfter).toBe(stock.quantity);
    expect(ledger.map((m) => m.type)).toEqual(['OPENING', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT']);
  });

  it('low-stock lists products at/below reorder level', async () => {
    const low = await asA(http().get(`/api/v1/inventory/low-stock?branchId=${branchAId}`)).expect(
      200,
    );
    const row = low.body.items.find((i: { productId: string }) => i.productId === productAId);
    expect(row).toBeTruthy();
    expect(row.quantity).toBe(9);
    expect(row.lowStock).toBe(true);
  });

  it('RBAC: cashier can view but cannot create products or adjust stock', async () => {
    const { prisma } = await import('@shopmaster/db');
    const cashierRole = await prisma.role.findFirstOrThrow({
      where: { tenantId: tenantAId, name: 'CASHIER' },
    });
    const cashierUser = await prisma.user.create({
      data: {
        email: cashier.email,
        fullName: 'Cashier Cat',
        passwordHash: await bcrypt.hash(cashier.password, 12),
      },
    });
    await prisma.membership.create({
      data: { tenantId: tenantAId, userId: cashierUser.id, roleId: cashierRole.id },
    });
    const login = await http().post('/api/v1/auth/login').send(cashier).expect(200);
    const cashierToken = login.body.accessToken;

    await http().get('/api/v1/products').set('Authorization', `Bearer ${cashierToken}`).expect(200);
    await http()
      .post('/api/v1/products')
      .set('Authorization', `Bearer ${cashierToken}`)
      .send({ name: 'Nope', unitId: unitAId })
      .expect(403);
    await http()
      .post('/api/v1/inventory/adjustments')
      .set('Authorization', `Bearer ${cashierToken}`)
      .send({
        branchId: branchAId,
        productId: productAId,
        quantityDelta: 1,
        reason: 'cashier attempt',
      })
      .expect(403);
  });

  it('archive hides product from list but keeps ledger', async () => {
    await asA(http().delete(`/api/v1/products/${productAId}`)).expect(200);
    const list = await asA(http().get('/api/v1/products?search=Miniket')).expect(200);
    expect(list.body.total).toBe(0);
    const withInactive = await asA(
      http().get('/api/v1/products?search=Miniket&includeInactive=true'),
    ).expect(200);
    expect(withInactive.body.total).toBe(1);
    const movements = await asA(
      http().get(`/api/v1/inventory/movements?productId=${productAId}`),
    ).expect(200);
    expect(movements.body.total).toBe(3);
  });
});
