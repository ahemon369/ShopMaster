/**
 * Phase 14 integration tests: offline POS snapshot + sync against real
 * local PG. Skipped in CI (no root .env). Tenants/users cleaned up after.
 *
 * Fixture math (settings VAT 5%, rice ৳100): rice x2 = 210 with VAT.
 * Rice opening stock 10 at main branch, 0 at second branch.
 * Sync sequence: INV-000001 (rice x2), INV-000002 (rice x1),
 * INV-000003 (variant), INV-000004 (supersede rice x7 -> stock 0),
 * INV-000005 (forced oversell rice x2 -> stock -2). Failed/conflicted/
 * rejected entries consume no invoice numbers.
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

describeLocal('Phase 14 offline POS snapshot + sync (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const ownerA = { email: `p14-owner-a-${stamp}@test.example`, password: 'password-a-123' };
  const ownerB = { email: `p14-owner-b-${stamp}@test.example`, password: 'password-b-123' };
  const cashier = { email: `p14-cashier-${stamp}@test.example`, password: 'password-c-123' };
  const manager = { email: `p14-manager-${stamp}@test.example`, password: 'password-m-123' };
  const createdTenantIds: string[] = [];
  const createdEmails = [ownerA.email, ownerB.email, cashier.email, manager.email];

  let tenantAId = '';
  let tokenA = '';
  let tokenB = '';
  let cashierToken = '';
  let managerToken = '';
  let mainBranchId = '';
  let secondBranchId = '';
  let branchBId = '';
  let riceId = '';
  let poloId = '';
  let variantXlId = '';
  let looseId = '';
  let inactiveId = '';
  let productBId = '';
  let customerId = '';
  let creditCustomerId = '';

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const key = (name: string) => `p14-${name}-${stamp}-key`;
  const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
  const HOUR = 60 * 60 * 1000;
  const DAY = 24 * HOUR;

  function snapshot(token: string, branchId: string, since?: string) {
    const qs = since ? `&since=${encodeURIComponent(since)}` : '';
    return http().get(`/api/v1/pos/snapshot?branchId=${branchId}${qs}`).set(auth(token));
  }

  async function riceStock(): Promise<number> {
    const res = await snapshot(tokenA, mainBranchId).expect(200);
    return res.body.products.find((p: { id: string }) => p.id === riceId).stockQuantity;
  }

  function riceSale(idempotencyKey: string, quantity: number, paidTaka: number) {
    return {
      branchId: mainBranchId,
      idempotencyKey,
      items: [{ productId: riceId, quantity }],
      payments: paidTaka > 0 ? [{ method: 'CASH', amount: paidTaka }] : [],
    };
  }

  async function sync(token: string, sales: unknown[], deviceId = 'device-test-1') {
    return http().post('/api/v1/sales/sync').set(auth(token)).send({ deviceId, sales }).expect(200);
  }

  async function invite(roleName: string, person: { email: string; password: string }) {
    const roles = await http().get('/api/v1/roles').set(auth(tokenA)).expect(200);
    const role = roles.body.find((r: { name: string }) => r.name === roleName);
    const invitation = await http()
      .post('/api/v1/members/invitations')
      .set(auth(tokenA))
      .send({ email: person.email, roleId: role.id, branchIds: [mainBranchId] })
      .expect(201);
    const accepted = await http()
      .post('/api/v1/auth/accept-invitation')
      .send({
        token: invitation.body.devInvitationToken,
        name: roleName,
        password: person.password,
      })
      .expect(200);
    return accepted.body.accessToken as string;
  }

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
        shopName: `P14 Grocery ${stamp}`,
        businessTypeCode: 'GROCERY',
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
        shopName: `P14 Other ${stamp}`,
        businessTypeCode: 'GROCERY',
        ownerName: 'Owner B',
        email: ownerB.email,
        password: ownerB.password,
      })
      .expect(201);
    tokenB = regB.body.accessToken;
    createdTenantIds.push(regB.body.tenant.id);
    const meB = await http().get('/api/v1/auth/me').set(auth(tokenB)).expect(200);
    branchBId = meB.body.branches[0].id;
    const unitsB = await http().get('/api/v1/units').set(auth(tokenB)).expect(200);
    const productB = await http()
      .post('/api/v1/products')
      .set(auth(tokenB))
      .send({
        name: 'B Secret Product',
        unitId: unitsB.body[0].id,
        salePricePoisha: 12300,
        branchId: branchBId,
        openingQuantity: 5,
      })
      .expect(201);
    productBId = productB.body.id;

    await http()
      .patch('/api/v1/businesses/current')
      .set(auth(tokenA))
      .send({ settings: { taxRatePercent: 5, invoicePrefix: 'INV', currency: 'BDT' } })
      .expect(200);

    const me = await http().get('/api/v1/auth/me').set(auth(tokenA)).expect(200);
    mainBranchId = me.body.branches[0].id;
    const branch2 = await http()
      .post('/api/v1/branches')
      .set(auth(tokenA))
      .send({ name: 'Uttara', code: 'UTTARA' })
      .expect(201);
    secondBranchId = branch2.body.id;

    const units = await http().get('/api/v1/units').set(auth(tokenA)).expect(200);
    const pcsId = units.body.find((u: { shortCode: string }) => u.shortCode === 'pcs').id;
    const kgId = units.body.find((u: { shortCode: string }) => u.shortCode === 'kg').id;
    const category = await http()
      .post('/api/v1/categories')
      .set(auth(tokenA))
      .send({ name: 'Grains' })
      .expect(201);
    const brand = await http()
      .post('/api/v1/brands')
      .set(auth(tokenA))
      .send({ name: 'FreshBrand' })
      .expect(201);

    const rice = await http()
      .post('/api/v1/products')
      .set(auth(tokenA))
      .send({
        name: 'Miniket Rice 5kg',
        unitId: pcsId,
        categoryId: category.body.id,
        brandId: brand.body.id,
        genericName: 'Miniket',
        sku: 'RICE-OFF',
        barcode: '8941140000001',
        costPricePoisha: 8000,
        salePricePoisha: 10000,
        wholesalePricePoisha: 9000,
        branchId: mainBranchId,
        openingQuantity: 10,
      })
      .expect(201);
    riceId = rice.body.id;

    const polo = await http()
      .post('/api/v1/products')
      .set(auth(tokenA))
      .send({
        name: 'Polo Shirt',
        unitId: pcsId,
        sku: 'POLO-OFF',
        costPricePoisha: 30000,
        salePricePoisha: 50000,
        wholesalePricePoisha: 40000,
        branchId: mainBranchId,
        openingQuantity: 4,
      })
      .expect(201);
    poloId = polo.body.id;
    const variant = await http()
      .post(`/api/v1/products/${poloId}/variants`)
      .set(auth(tokenA))
      .send({
        size: 'XL',
        color: 'Red',
        sku: 'POLO-XL-R',
        barcode: '8941140000011',
        salePricePoisha: 55000,
        wholesalePricePoisha: 45000,
      })
      .expect(201);
    variantXlId = variant.body.id;
    await http()
      .post('/api/v1/inventory/adjustments')
      .set(auth(tokenA))
      .send({
        branchId: mainBranchId,
        productId: poloId,
        variantId: variantXlId,
        quantityDelta: 3,
        reason: 'Variant opening count',
      })
      .expect(201);

    const loose = await http()
      .post('/api/v1/products')
      .set(auth(tokenA))
      .send({
        name: 'Loose Rice',
        unitId: kgId,
        sellByWeight: true,
        baseUnitCode: 'g',
        displayUnitCode: 'kg',
        costPricePoisha: 4000,
        salePricePoisha: 6000,
        branchId: mainBranchId,
        openingQuantity: 2000,
      })
      .expect(201);
    looseId = loose.body.id;

    const inactive = await http()
      .post('/api/v1/products')
      .set(auth(tokenA))
      .send({ name: 'Discontinued Item', unitId: pcsId, salePricePoisha: 100 })
      .expect(201);
    inactiveId = inactive.body.id;
    await http()
      .patch(`/api/v1/products/${inactiveId}`)
      .set(auth(tokenA))
      .send({ isActive: false })
      .expect(200);

    const group = await http()
      .post('/api/v1/customer-groups')
      .set(auth(tokenA))
      .send({ name: 'VIP', discountPercent: 10 })
      .expect(201);
    const customer = await http()
      .post('/api/v1/customers')
      .set(auth(tokenA))
      .send({
        name: 'Rahim Uddin',
        phone: '01711400001',
        creditLimit: 5000,
        openingBalance: 200,
        groupId: group.body.id,
      })
      .expect(201);
    customerId = customer.body.id;
    const creditCustomer = await http()
      .post('/api/v1/customers')
      .set(auth(tokenA))
      .send({ name: 'Low Limit', phone: '01711400002', creditLimit: 100 })
      .expect(201);
    creditCustomerId = creditCustomer.body.id;

    cashierToken = await invite('CASHIER', cashier);
    managerToken = await invite('MANAGER', manager);
  }, 120_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: createdTenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: createdEmails } } });
    await app.close();
  }, 60_000);

  it('snapshot: products/variants/customers/settings, branch stock, inactive + cross-tenant excluded', async () => {
    const res = await snapshot(tokenA, mainBranchId).expect(200);
    expect(res.body.unchanged).toBe(false);
    expect(res.body.branchId).toBe(mainBranchId);
    expect(Number.isNaN(Date.parse(res.body.serverTime))).toBe(false);
    expect(res.body.snapshotVersion).toMatch(/^v1\.[0-9a-f]{32}$/);
    expect(res.body.settings).toEqual({
      taxRatePercent: 5,
      invoicePrefix: 'INV',
      currency: 'BDT',
      allowNegativeStock: false,
    });
    expect(res.body.limits).toEqual({ products: 10000, customers: 5000 });
    expect(res.body.truncated).toEqual({ products: false, customers: false });

    const ids = res.body.products.map((p: { id: string }) => p.id);
    expect(ids).toEqual(expect.arrayContaining([riceId, poloId, looseId]));
    expect(ids).not.toContain(inactiveId);
    expect(ids).not.toContain(productBId);

    const rice = res.body.products.find((p: { id: string }) => p.id === riceId);
    expect(rice).toMatchObject({
      name: 'Miniket Rice 5kg',
      sku: 'RICE-OFF',
      barcode: '8941140000001',
      genericName: 'Miniket',
      categoryName: 'Grains',
      brandName: 'FreshBrand',
      unitShortCode: 'pcs',
      salePricePoisha: 10000,
      wholesalePricePoisha: 9000,
      stockQuantity: 10,
      trackStock: true,
      sellByWeight: false,
      baseUnitShortCode: null,
      displayUnitShortCode: null,
      trackBatchExpiry: false,
      trackSerial: false,
      warrantyMonths: 0,
      imageUrl: null,
      variants: [],
    });

    const polo = res.body.products.find((p: { id: string }) => p.id === poloId);
    // Product-level row only (4); variant row (3) must not inflate it.
    expect(polo.stockQuantity).toBe(4);
    expect(polo.variants).toHaveLength(1);
    expect(polo.variants[0]).toMatchObject({
      id: variantXlId,
      sku: 'POLO-XL-R',
      barcode: '8941140000011',
      salePricePoisha: 55000,
      wholesalePricePoisha: 45000,
      stockQuantity: 3,
      attributes: { size: 'XL', color: 'Red' },
    });

    const loose = res.body.products.find((p: { id: string }) => p.id === looseId);
    expect(loose).toMatchObject({
      sellByWeight: true,
      baseUnitShortCode: 'g',
      displayUnitShortCode: 'kg',
      stockQuantity: 2000,
      salePricePoisha: 6000,
      wholesalePricePoisha: 6000, // resolved fallback to retail
    });

    const vip = res.body.customers.find((c: { id: string }) => c.id === customerId);
    expect(vip).toEqual({
      id: customerId,
      name: 'Rahim Uddin',
      phone: '01711400001',
      currentBalance: '200.00',
      creditLimit: '5000.00',
      groupDiscountPercent: 10,
      priceTier: 'RETAIL',
    });
    const low = res.body.customers.find((c: { id: string }) => c.id === creditCustomerId);
    expect(low.groupDiscountPercent).toBe(0);

    // Branch scoping: second branch has no rice stock row.
    const second = await snapshot(tokenA, secondBranchId).expect(200);
    expect(second.body.products.find((p: { id: string }) => p.id === riceId).stockQuantity).toBe(0);
    expect(second.body.snapshotVersion).not.toBe(res.body.snapshotVersion);

    // Cashier is branch-restricted to main; B cannot snapshot A's branch.
    await snapshot(cashierToken, mainBranchId).expect(200);
    await snapshot(cashierToken, secondBranchId).expect(403);
    await snapshot(tokenB, mainBranchId).expect(404);
    const ownB = await snapshot(tokenB, branchBId).expect(200);
    expect(ownB.body.products.map((p: { id: string }) => p.id)).toEqual([productBId]);
    expect(ownB.body.customers).toEqual([]);
  });

  it('snapshot since: exact version -> unchanged; any change -> full snapshot with new version', async () => {
    const first = await snapshot(tokenA, mainBranchId).expect(200);
    const version = first.body.snapshotVersion;

    const unchanged = await snapshot(tokenA, mainBranchId, version).expect(200);
    expect(unchanged.body).toMatchObject({
      unchanged: true,
      branchId: mainBranchId,
      snapshotVersion: version,
      settings: first.body.settings,
    });
    expect(unchanged.body.products).toBeUndefined();
    expect(unchanged.body.customers).toBeUndefined();

    const stale = await snapshot(tokenA, mainBranchId, 'v1.deadbeef').expect(200);
    expect(stale.body.unchanged).toBe(false);
    expect(stale.body.snapshotVersion).toBe(version);

    await http()
      .patch(`/api/v1/products/${riceId}`)
      .set(auth(tokenA))
      .send({ salePricePoisha: 10100 })
      .expect(200);
    const changed = await snapshot(tokenA, mainBranchId, version).expect(200);
    expect(changed.body.unchanged).toBe(false);
    expect(changed.body.snapshotVersion).not.toBe(version);
    expect(changed.body.products.find((p: { id: string }) => p.id === riceId).salePricePoisha).toBe(
      10100,
    );

    await http()
      .patch(`/api/v1/products/${riceId}`)
      .set(auth(tokenA))
      .send({ salePricePoisha: 10000 })
      .expect(200);
  });

  it('online insufficient stock keeps 422 shape + additive structured details', async () => {
    const res = await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .set('Idempotency-Key', key('online-too-many'))
      .send(riceSale(key('online-too-many'), 999, 999999))
      .expect(422);
    expect(res.body.error.code).toBe('UNPROCESSABLE_ENTITY');
    expect(res.body.error.message).toContain('Insufficient stock');
    expect(res.body.error.details).toMatchObject({
      code: 'INSUFFICIENT_STOCK',
      productId: riceId,
      productName: 'Miniket Rice 5kg',
      requested: 999,
      available: 10,
    });
    expect(await riceStock()).toBe(10);
  });

  it('sync mixed batch: invalid first does not block valid; duplicate/conflict/timestamp/credit per item', async () => {
    const valid1Key = key('valid1');
    const valid1At = iso(2 * HOUR);
    const valid1 = {
      idempotencyKey: valid1Key,
      clientCreatedAt: valid1At,
      sale: riceSale(valid1Key, 2, 210),
    };
    const conflictKey = key('conflict');
    const res = await sync(tokenA, [
      // Malformed entry first: must not block the rest of the batch.
      {
        idempotencyKey: key('broken'),
        clientCreatedAt: iso(HOUR),
        sale: { branchId: mainBranchId, items: [], payments: [] },
      },
      valid1,
      // Exact replay inside the same batch.
      valid1,
      {
        idempotencyKey: conflictKey,
        clientCreatedAt: iso(HOUR),
        sale: riceSale(conflictKey, 20, 2100),
      },
      {
        idempotencyKey: key('future'),
        clientCreatedAt: iso(-HOUR),
        sale: riceSale(key('future'), 1, 105),
      },
      {
        idempotencyKey: key('too-old'),
        clientCreatedAt: iso(31 * DAY),
        sale: riceSale(key('too-old'), 1, 105),
      },
      {
        idempotencyKey: key('credit'),
        clientCreatedAt: iso(HOUR),
        sale: {
          branchId: mainBranchId,
          customerId: creditCustomerId,
          idempotencyKey: key('credit'),
          items: [{ productId: riceId, quantity: 2 }],
          payments: [{ method: 'CREDIT', amount: 210 }],
        },
      },
      {
        idempotencyKey: key('valid2'),
        clientCreatedAt: iso(30 * 60 * 1000),
        sale: riceSale(key('valid2'), 1, 105),
      },
    ]);

    expect(res.body.deviceId).toBe('device-test-1');
    expect(res.body.summary).toEqual({ synced: 2, duplicate: 1, conflict: 1, rejected: 4 });
    const [broken, synced, duplicate, conflict, future, tooOld, credit, valid2] = res.body.results;

    expect(broken).toMatchObject({
      status: 'REJECTED',
      errorCode: 'VALIDATION_ERROR',
      httpStatus: 400,
      saleId: null,
      invoiceNo: null,
      conflictDetails: [],
    });
    expect(synced).toMatchObject({
      idempotencyKey: valid1Key,
      status: 'SYNCED',
      invoiceNo: 'INV-000001',
      errorCode: null,
      conflictDetails: [],
    });
    expect(synced.saleId).toBeTruthy();
    expect(duplicate).toMatchObject({
      status: 'DUPLICATE',
      saleId: synced.saleId,
      invoiceNo: 'INV-000001',
    });
    expect(conflict).toMatchObject({
      idempotencyKey: conflictKey,
      status: 'CONFLICT',
      errorCode: 'INSUFFICIENT_STOCK',
      httpStatus: 422,
      saleId: null,
      invoiceNo: null,
      conflictDetails: [
        { productId: riceId, productName: 'Miniket Rice 5kg', requested: 20, available: 8 },
      ],
    });
    expect(future).toMatchObject({ status: 'REJECTED', errorCode: 'TIMESTAMP_IN_FUTURE' });
    expect(tooOld).toMatchObject({ status: 'REJECTED', errorCode: 'TIMESTAMP_TOO_OLD' });
    expect(credit).toMatchObject({
      status: 'REJECTED',
      errorCode: 'UNPROCESSABLE_ENTITY',
      httpStatus: 422,
    });
    expect(credit.message).toContain('Credit limit exceeded');
    expect(valid2).toMatchObject({ status: 'SYNCED', invoiceNo: 'INV-000002' });

    // Stock deducted once per synced sale: 10 - 2 - 1 = 7.
    expect(await riceStock()).toBe(7);

    // soldAt = clientCreatedAt; offline provenance stored on the sale.
    const sale = await http().get(`/api/v1/sales/${synced.saleId}`).set(auth(tokenA)).expect(200);
    expect(sale.body.soldAt).toBe(valid1At);
    expect(sale.body.clientCreatedAt).toBe(valid1At);
    expect(sale.body.deviceId).toBe('device-test-1');
    expect(sale.body.supersedesKey).toBeNull();
    expect(sale.body.totalAmount).toBe('210.00');

    // Conflict created no sale: only the two synced sales exist.
    const list = await http().get('/api/v1/sales').set(auth(tokenA)).expect(200);
    expect(list.body.total).toBe(2);
  });

  it('sync duplicate replay in a later batch + same key different payload rejected 409-code', async () => {
    const valid1Key = key('valid1');
    const replay = await sync(tokenA, [
      {
        idempotencyKey: valid1Key,
        clientCreatedAt: iso(2 * HOUR),
        sale: riceSale(valid1Key, 2, 210),
      },
    ]);
    expect(replay.body.results[0]).toMatchObject({
      status: 'DUPLICATE',
      invoiceNo: 'INV-000001',
    });
    expect(await riceStock()).toBe(7);

    const mismatch = await sync(tokenA, [
      { idempotencyKey: valid1Key, clientCreatedAt: iso(HOUR), sale: riceSale(valid1Key, 3, 315) },
    ]);
    expect(mismatch.body.results[0]).toMatchObject({
      status: 'REJECTED',
      errorCode: 'IDEMPOTENCY_PAYLOAD_MISMATCH',
      httpStatus: 409,
      saleId: null,
    });
    expect(await riceStock()).toBe(7);
  });

  it('sync variant sale deducts only the variant row', async () => {
    const variantKey = key('variant');
    const res = await sync(cashierToken, [
      {
        idempotencyKey: variantKey,
        clientCreatedAt: iso(HOUR),
        sale: {
          branchId: mainBranchId,
          idempotencyKey: variantKey,
          items: [{ productId: poloId, variantId: variantXlId, quantity: 1 }],
          payments: [{ method: 'CASH', amount: 577.5 }],
        },
      },
    ]);
    expect(res.body.results[0]).toMatchObject({ status: 'SYNCED', invoiceNo: 'INV-000003' });
    const snap = await snapshot(tokenA, mainBranchId).expect(200);
    const polo = snap.body.products.find((p: { id: string }) => p.id === poloId);
    expect(polo.stockQuantity).toBe(4);
    expect(polo.variants[0].stockQuantity).toBe(2);
  });

  it('supersede after conflict: edited quantity syncs with supersedesKey recorded + audited', async () => {
    const supersedeKey = key('supersede');
    const res = await sync(tokenA, [
      {
        idempotencyKey: supersedeKey,
        clientCreatedAt: iso(15 * 60 * 1000),
        supersedesKey: key('conflict'),
        sale: riceSale(supersedeKey, 7, 735),
      },
    ]);
    const result = res.body.results[0];
    expect(result).toMatchObject({ status: 'SYNCED', invoiceNo: 'INV-000004' });
    expect(await riceStock()).toBe(0);

    const sale = await http().get(`/api/v1/sales/${result.saleId}`).set(auth(tokenA)).expect(200);
    expect(sale.body.supersedesKey).toBe(key('conflict'));

    const { prisma } = await import('@shopmaster/db');
    const audits = await prisma.auditLog.findMany({
      where: { tenantId: tenantAId, action: { startsWith: 'sale.offline_sync' } },
      orderBy: { createdAt: 'asc' },
    });
    const byAction = (action: string) => audits.filter((a) => a.action === action);
    expect(byAction('sale.offline_sync.conflict')).toHaveLength(1);
    expect(byAction('sale.offline_sync.conflict')[0]?.metadata).toMatchObject({
      outcome: 'CONFLICT',
      idempotencyKey: key('conflict'),
      conflictDetails: [
        { productId: riceId, productName: 'Miniket Rice 5kg', requested: 20, available: 8 },
      ],
    });
    expect(byAction('sale.offline_sync.rejected').length).toBeGreaterThanOrEqual(4);
    const supersedeAudit = byAction('sale.offline_sync').find((a) => a.entityId === result.saleId);
    expect(supersedeAudit?.metadata).toMatchObject({
      outcome: 'SYNCED',
      supersedesKey: key('conflict'),
      deviceId: 'device-test-1',
    });
  });

  it('force oversell: cashier denied, manager needs reason, manager+reason syncs into negative + force audit', async () => {
    const cashierKey = key('force-cashier');
    const denied = await sync(cashierToken, [
      {
        idempotencyKey: cashierKey,
        clientCreatedAt: iso(HOUR),
        forceOversell: true,
        forceReason: 'Customer waiting, delivery tomorrow',
        sale: riceSale(cashierKey, 2, 210),
      },
    ]);
    expect(denied.body.results[0]).toMatchObject({
      status: 'REJECTED',
      errorCode: 'FORCE_OVERSELL_FORBIDDEN',
      httpStatus: 403,
    });
    expect(await riceStock()).toBe(0);

    const noReasonKey = key('force-no-reason');
    const noReason = await sync(managerToken, [
      {
        idempotencyKey: noReasonKey,
        clientCreatedAt: iso(HOUR),
        forceOversell: true,
        sale: riceSale(noReasonKey, 2, 210),
      },
    ]);
    expect(noReason.body.results[0]).toMatchObject({
      status: 'REJECTED',
      errorCode: 'FORCE_REASON_REQUIRED',
      httpStatus: 400,
    });
    expect(await riceStock()).toBe(0);

    const forceKey = key('force-manager');
    const forced = await sync(managerToken, [
      {
        idempotencyKey: forceKey,
        clientCreatedAt: iso(HOUR),
        forceOversell: true,
        forceReason: 'Regular customer, supplier delivery tomorrow morning',
        sale: riceSale(forceKey, 2, 210),
      },
    ]);
    const result = forced.body.results[0];
    expect(result).toMatchObject({ status: 'SYNCED', invoiceNo: 'INV-000005' });
    expect(await riceStock()).toBe(-2);

    const { prisma } = await import('@shopmaster/db');
    const forceAudit = await prisma.auditLog.findFirst({
      where: { tenantId: tenantAId, action: 'sale.offline_sync.force', entityId: result.saleId },
    });
    expect(forceAudit?.metadata).toMatchObject({
      invoiceNo: 'INV-000005',
      forceReason: 'Regular customer, supplier delivery tomorrow morning',
      actorRole: 'MANAGER',
    });
  });

  it('cross-tenant product in sync is REJECTED; batch-level validation still 400', async () => {
    const crossKey = key('cross-tenant');
    const res = await sync(tokenB, [
      {
        idempotencyKey: crossKey,
        clientCreatedAt: iso(HOUR),
        sale: {
          branchId: branchBId,
          idempotencyKey: crossKey,
          items: [{ productId: riceId, quantity: 1 }],
          payments: [{ method: 'CASH', amount: 105 }],
        },
      },
    ]);
    expect(res.body.results[0]).toMatchObject({
      status: 'REJECTED',
      errorCode: 'NOT_FOUND',
      httpStatus: 404,
      saleId: null,
    });
    const listB = await http().get('/api/v1/sales').set(auth(tokenB)).expect(200);
    expect(listB.body.total).toBe(0);

    await http()
      .post('/api/v1/sales/sync')
      .set(auth(tokenA))
      .send({ sales: [{ idempotencyKey: key('x'), clientCreatedAt: iso(0), sale: {} }] })
      .expect(400); // missing deviceId
    await http()
      .post('/api/v1/sales/sync')
      .set(auth(tokenA))
      .send({ deviceId: 'd1', sales: [] })
      .expect(400); // empty batch
    await http()
      .post('/api/v1/sales/sync')
      .set(auth(tokenA))
      .send({
        deviceId: 'd1',
        sales: Array.from({ length: 51 }, (_, i) => ({
          idempotencyKey: key(`bulk-${i}`),
          clientCreatedAt: iso(0),
          sale: riceSale(key(`bulk-${i}`), 1, 105),
        })),
      })
      .expect(400); // over the 50 cap
  });
});
