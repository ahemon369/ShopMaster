/**
 * Phase 8 integration tests: brands, variants (variant-level stock),
 * warehouses, stock in/out, transfers, wholesale POS, negative-stock
 * setting, valuation, CSV import/export, movement filters — against real
 * local PG. Skipped in CI (no root .env). Tenants/users cleaned up.
 *
 * Stock bookkeeping (tenant A, main branch, Polo Shirt):
 *   product-level: opening 10 -> adjust -3 = 7 -> stock-in +5 = 12
 *     -> wholesale sale 1 = 11 -> (negative on) adjust -20 = -9
 *     -> POS sale 1 = -10 -> adjust +21 = 11
 *   variant XL/Crimson: adjust +20 -> stock-out 5 = 15
 *     -> transfer in 8 = 23 -> wholesale sale 2 = 21 -> retail sale 1 = 20
 *     -> return 1 = 21. Warehouse XL: in 30 -> out 10 = 20 -> transfer 8 = 12.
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

describeLocal('Phase 8 inventory & product management (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const ownerA = { email: `p8-owner-a-${stamp}@test.example`, password: 'password-a-123' };
  const ownerB = { email: `p8-owner-b-${stamp}@test.example`, password: 'password-b-123' };
  const ownerC = { email: `p8-owner-c-${stamp}@test.example`, password: 'password-c-123' };
  const cashier = { email: `p8-cashier-${stamp}@test.example`, password: 'password-k-123' };
  const noDiscount = { email: `p8-nodisc-${stamp}@test.example`, password: 'password-n-123' };
  const createdTenantIds: string[] = [];
  const createdEmails = [ownerA.email, ownerB.email, ownerC.email, cashier.email, noDiscount.email];

  let tokenA = '';
  let tokenB = '';
  let tokenC = '';
  let cashierToken = '';
  let noDiscountToken = '';
  let tenantAId = '';
  let mainBranchId = '';
  let secondBranchId = '';
  let branchCId = '';
  let pcsId = '';
  let brandId = '';
  let shirtId = '';
  let variantXlId = '';
  let variantLId = '';
  let warehouseId = '';
  let transferId = '';
  let retailSaleId = '';
  let retailSaleItemId = '';

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const asA = (req: request.Test) => req.set(auth(tokenA));
  const asB = (req: request.Test) => req.set(auth(tokenB));

  async function inventoryRows(token = tokenA, branchId = mainBranchId) {
    const res = await http()
      .get(`/api/v1/inventory?branchId=${branchId}`)
      .set(auth(token))
      .expect(200);
    return res.body.items as Record<string, unknown>[];
  }
  async function qtyOf(productId: string, variantId: string | null = null) {
    const rows = await inventoryRows();
    return rows.find((r) => r.productId === productId && r.variantId === variantId)?.quantity;
  }
  async function warehouseQtyOf(productId: string, variantId: string | null = null) {
    const res = await asA(
      http().get(`/api/v1/inventory/warehouse?warehouseId=${warehouseId}`),
    ).expect(200);
    return (res.body.items as Record<string, unknown>[]).find(
      (r) => r.productId === productId && r.variantId === variantId,
    )?.quantity;
  }
  function sell(token: string, keyName: string, items: Record<string, unknown>[], amount: number) {
    return http()
      .post('/api/v1/sales')
      .set(auth(token))
      .set('Idempotency-Key', `p8-${keyName}-${stamp}-key`)
      .send({ branchId: mainBranchId, items, payments: [{ method: 'CASH', amount }] });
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

    const register = async (owner: typeof ownerA, shop: string, type: string) => {
      const res = await http()
        .post('/api/v1/auth/register')
        .send({
          shopName: `${shop} ${stamp}`,
          businessTypeCode: type,
          ownerName: 'Owner',
          email: owner.email,
          password: owner.password,
        })
        .expect(201);
      createdTenantIds.push(res.body.tenant.id);
      return res.body.accessToken as string;
    };
    tokenA = await register(ownerA, 'P8 Clothing', 'CLOTHING');
    tenantAId = createdTenantIds[0]!;
    tokenB = await register(ownerB, 'P8 Other', 'GROCERY');
    tokenC = await register(ownerC, 'P8 Valuation', 'GROCERY');

    const me = await asA(http().get('/api/v1/auth/me')).expect(200);
    mainBranchId = me.body.branches[0].id;
    expect(me.body.branches[0].code).toBe('MAIN');
    const branch2 = await asA(http().post('/api/v1/branches'))
      .send({ name: 'Uttara', code: 'UTTARA' })
      .expect(201);
    secondBranchId = branch2.body.id;
    const meC = await http().get('/api/v1/auth/me').set(auth(tokenC)).expect(200);
    branchCId = meC.body.branches[0].id;

    const units = await asA(http().get('/api/v1/units')).expect(200);
    pcsId = units.body.find((u: { shortCode: string }) => u.shortCode === 'pcs').id;

    // Cashier (branch-restricted to main) via invitation.
    const roles = await asA(http().get('/api/v1/roles')).expect(200);
    const cashierRole = roles.body.find((r: { name: string }) => r.name === 'CASHIER');
    const invite = await asA(http().post('/api/v1/members/invitations'))
      .send({ email: cashier.email, roleId: cashierRole.id, branchIds: [mainBranchId] })
      .expect(201);
    const accepted = await http()
      .post('/api/v1/auth/accept-invitation')
      .send({ token: invite.body.devInvitationToken, name: 'Cashier', password: cashier.password })
      .expect(200);
    cashierToken = accepted.body.accessToken;

    // Sales user WITHOUT sale.discount (custom role via DB) for wholesale 403.
    const { prisma } = await import('@shopmaster/db');
    const role = await prisma.role.create({
      data: { tenantId: tenantAId, name: 'SALES_NO_DISCOUNT', slug: 'sales-no-discount' },
    });
    const perms = await prisma.permission.findMany({
      where: {
        key: {
          in: ['dashboard.view', 'product.view', 'inventory.view', 'sale.create', 'sale.view'],
        },
      },
    });
    await prisma.rolePermission.createMany({
      data: perms.map((p) => ({ roleId: role.id, permissionId: p.id })),
    });
    const ndUser = await prisma.user.create({
      data: {
        email: noDiscount.email,
        fullName: 'No Discount',
        passwordHash: await bcrypt.hash(noDiscount.password, 12),
      },
    });
    await prisma.membership.create({
      data: { tenantId: tenantAId, userId: ndUser.id, roleId: role.id },
    });
    const login = await http().post('/api/v1/auth/login').send(noDiscount).expect(200);
    noDiscountToken = login.body.accessToken;
  }, 120_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: createdTenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: createdEmails } } });
    await app.close();
  }, 60_000);

  it('brands: CRUD, duplicate 409, product brandId + filter, cross-tenant isolation', async () => {
    const brand = await asA(http().post('/api/v1/brands')).send({ name: 'Aarong' }).expect(201);
    brandId = brand.body.id;
    await asA(http().post('/api/v1/brands')).send({ name: 'Aarong' }).expect(409);
    const renamed = await asA(http().patch(`/api/v1/brands/${brandId}`))
      .send({ name: 'Aarong BD' })
      .expect(200);
    expect(renamed.body.name).toBe('Aarong BD');

    const shirt = await asA(http().post('/api/v1/products'))
      .send({
        name: 'Polo Shirt',
        unitId: pcsId,
        brandId,
        sku: 'SHIRT-1',
        barcode: '8941000000001',
        costPricePoisha: 30000,
        salePricePoisha: 50000,
        wholesalePricePoisha: 40000,
        reorderLevel: 2,
        branchId: mainBranchId,
        openingQuantity: 10,
      })
      .expect(201);
    shirtId = shirt.body.id;
    expect(shirt.body.brand).toMatchObject({ id: brandId, name: 'Aarong BD' });
    expect(shirt.body.wholesalePricePoisha).toBe(40000);

    const filtered = await asA(http().get(`/api/v1/products?brandId=${brandId}`)).expect(200);
    expect(filtered.body.total).toBe(1);
    expect(filtered.body.items[0].id).toBe(shirtId);
    const detail = await asA(http().get(`/api/v1/products/${shirtId}`)).expect(200);
    expect(detail.body.brand.name).toBe('Aarong BD');

    // Archive hides from list.
    const temp = await asA(http().post('/api/v1/brands')).send({ name: 'TempBrand' }).expect(201);
    await asA(http().delete(`/api/v1/brands/${temp.body.id}`)).expect(200);
    const brands = await asA(http().get('/api/v1/brands')).expect(200);
    expect(brands.body.map((b: { name: string }) => b.name)).toEqual(['Aarong BD']);

    // Cross-tenant: B sees no brands, cannot patch A's brand or use its id.
    const brandsB = await asB(http().get('/api/v1/brands')).expect(200);
    expect(brandsB.body).toEqual([]);
    await asB(http().patch(`/api/v1/brands/${brandId}`))
      .send({ name: 'Hijack' })
      .expect(404);
    const unitsB = await asB(http().get('/api/v1/units')).expect(200);
    await asB(http().post('/api/v1/products'))
      .send({ name: 'Hijack', unitId: unitsB.body[0].id, brandId })
      .expect(404);
  });

  it('variants: auto name from size/color, poisha+Decimal sync, dup SKU, isolation', async () => {
    const xl = await asA(http().post(`/api/v1/products/${shirtId}/variants`))
      .send({
        size: 'XL',
        color: 'Red',
        sku: 'SHIRT-XL-R',
        barcode: '8941000000011',
        salePricePoisha: 55000,
        costPricePoisha: 32000,
        wholesalePricePoisha: 45000,
        reorderLevel: 2,
      })
      .expect(201);
    variantXlId = xl.body.id;
    expect(xl.body).toMatchObject({
      name: 'XL / Red',
      size: 'XL',
      color: 'Red',
      salePricePoisha: 55000,
      salePrice: '550.00',
      costPrice: '320.00',
      wholesalePrice: '450.00',
    });

    const l = await asA(http().post(`/api/v1/products/${shirtId}/variants`))
      .send({ size: 'L', color: 'Blue', sku: 'SHIRT-L-B' })
      .expect(201);
    variantLId = l.body.id;
    expect(l.body.name).toBe('L / Blue');
    expect(l.body.salePricePoisha).toBeNull();

    await asA(http().post(`/api/v1/products/${shirtId}/variants`))
      .send({ size: 'M', sku: 'SHIRT-XL-R' })
      .expect(409);
    await asA(http().post(`/api/v1/products/${shirtId}/variants`))
      .send({})
      .expect(400);

    const patched = await asA(http().patch(`/api/v1/products/${shirtId}/variants/${variantXlId}`))
      .send({ color: 'Crimson' })
      .expect(200);
    expect(patched.body.name).toBe('XL / Crimson');
    expect(patched.body.attributes).toMatchObject({ size: 'XL', color: 'Crimson' });

    // Archive a throwaway variant; list excludes it.
    const s = await asA(http().post(`/api/v1/products/${shirtId}/variants`))
      .send({ size: 'S', color: 'Green' })
      .expect(201);
    await asA(http().delete(`/api/v1/products/${shirtId}/variants/${s.body.id}`)).expect(200);
    const list = await asA(http().get(`/api/v1/products/${shirtId}/variants`)).expect(200);
    expect(list.body).toHaveLength(2);

    await asB(http().get(`/api/v1/products/${shirtId}/variants`)).expect(404);
    await asB(http().patch(`/api/v1/products/${shirtId}/variants/${variantXlId}`))
      .send({ color: 'Black' })
      .expect(404);
  });

  it('variant stock: adjust touches only the variant row; siblings isolated', async () => {
    const adj = await asA(http().post('/api/v1/inventory/adjustments'))
      .send({
        branchId: mainBranchId,
        productId: shirtId,
        variantId: variantXlId,
        quantityDelta: 20,
        reason: 'Variant opening count',
      })
      .expect(201);
    expect(adj.body.quantity).toBe(20);
    expect(adj.body.variantId).toBe(variantXlId);
    expect(await qtyOf(shirtId)).toBe(10); // product-level untouched
    expect(await qtyOf(shirtId, variantLId)).toBe(0); // sibling untouched

    // Negative rejected by default; nothing written.
    await asA(http().post('/api/v1/inventory/adjustments'))
      .send({
        branchId: mainBranchId,
        productId: shirtId,
        variantId: variantXlId,
        quantityDelta: -25,
        reason: 'Too much out',
      })
      .expect(422);
    expect(await qtyOf(shirtId, variantXlId)).toBe(20);

    await asA(http().post('/api/v1/inventory/adjustments'))
      .send({ branchId: mainBranchId, productId: shirtId, quantityDelta: -3, reason: 'Damaged' })
      .expect(201);
    expect(await qtyOf(shirtId)).toBe(7);
    expect(await qtyOf(shirtId, variantXlId)).toBe(20);

    // Ledger invariant per identity, straight from the DB.
    const { prisma } = await import('@shopmaster/db');
    for (const variantId of [null, variantXlId]) {
      const stock = await prisma.branchStock.findFirstOrThrow({
        where: { tenantId: tenantAId, branchId: mainBranchId, productId: shirtId, variantId },
      });
      const ledger = await prisma.stockMovement.findMany({
        where: { tenantId: tenantAId, branchId: mainBranchId, productId: shirtId, variantId },
        orderBy: { createdAt: 'asc' },
      });
      expect(ledger.reduce((sum, m) => sum + m.quantityDelta, 0)).toBe(stock.quantity);
      expect(ledger[ledger.length - 1]?.balanceAfter).toBe(stock.quantity);
    }
  });

  it('stock in/out + warehouses; cashier denied stock mutations', async () => {
    const inRes = await asA(http().post('/api/v1/inventory/stock-in'))
      .send({ branchId: mainBranchId, productId: shirtId, quantity: 5, reason: 'Delivery' })
      .expect(201);
    expect(inRes.body.quantity).toBe(12);
    expect(inRes.body.movement.type).toBe('STOCK_IN');

    const outRes = await asA(http().post('/api/v1/inventory/stock-out'))
      .send({
        branchId: mainBranchId,
        productId: shirtId,
        variantId: variantXlId,
        quantity: 5,
        reason: 'Display unit',
      })
      .expect(201);
    expect(outRes.body.quantity).toBe(15);
    expect(outRes.body.movement.type).toBe('STOCK_OUT');
    await asA(http().post('/api/v1/inventory/stock-out'))
      .send({ branchId: mainBranchId, productId: shirtId, quantity: 999, reason: 'Nope' })
      .expect(422);

    const wh = await asA(http().post('/api/v1/warehouses'))
      .send({ name: 'Central Warehouse', code: 'WH-01', address: 'Tejgaon' })
      .expect(201);
    warehouseId = wh.body.id;
    await asA(http().post('/api/v1/warehouses'))
      .send({ name: 'Duplicate', code: 'WH-01' })
      .expect(409);
    const patched = await asA(http().patch(`/api/v1/warehouses/${warehouseId}`))
      .send({ address: 'Tejgaon Industrial' })
      .expect(200);
    expect(patched.body.address).toBe('Tejgaon Industrial');

    await asA(http().post('/api/v1/inventory/warehouse-stock-in'))
      .send({ warehouseId, productId: shirtId, variantId: variantXlId, quantity: 30 })
      .expect(201);
    expect(await warehouseQtyOf(shirtId, variantXlId)).toBe(30);
    expect(await warehouseQtyOf(shirtId)).toBe(0);
    const whOut = await asA(http().post('/api/v1/inventory/warehouse-stock-out'))
      .send({ warehouseId, productId: shirtId, variantId: variantXlId, quantity: 10 })
      .expect(201);
    expect(whOut.body.branchId).toBeNull();
    expect(whOut.body.movement.warehouseId).toBe(warehouseId);
    expect(await warehouseQtyOf(shirtId, variantXlId)).toBe(20);

    const list = await asA(http().get('/api/v1/warehouses')).expect(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0]).toMatchObject({ code: 'WH-01', totalUnits: 20 });
    const listB = await asB(http().get('/api/v1/warehouses')).expect(200);
    expect(listB.body).toEqual([]);
    await asB(http().patch(`/api/v1/warehouses/${warehouseId}`))
      .send({ name: 'X' })
      .expect(404);

    // Cashier: can view, cannot adjust/stock/transfer/manage warehouses.
    await http().get('/api/v1/warehouses').set(auth(cashierToken)).expect(200);
    await http()
      .post('/api/v1/inventory/stock-in')
      .set(auth(cashierToken))
      .send({ branchId: mainBranchId, productId: shirtId, quantity: 1 })
      .expect(403);
    await http()
      .post('/api/v1/inventory/adjustments')
      .set(auth(cashierToken))
      .send({ branchId: mainBranchId, productId: shirtId, quantityDelta: 1, reason: 'try' })
      .expect(403);
    await http()
      .post('/api/v1/inventory/transfers')
      .set(auth(cashierToken))
      .send({
        from: { type: 'WAREHOUSE', id: warehouseId },
        to: { type: 'BRANCH', id: mainBranchId },
        items: [{ productId: shirtId, quantity: 1 }],
      })
      .expect(403);
    await http()
      .post('/api/v1/warehouses')
      .set(auth(cashierToken))
      .send({ name: 'Nope', code: 'WH-X' })
      .expect(403);
  });

  it('transfers: warehouse->branch variant, atomic insufficient rollback, same-location 400', async () => {
    const res = await asA(http().post('/api/v1/inventory/transfers'))
      .send({
        from: { type: 'WAREHOUSE', id: warehouseId },
        to: { type: 'BRANCH', id: mainBranchId },
        items: [{ productId: shirtId, variantId: variantXlId, quantity: 8 }],
        note: 'Restock shop floor',
      })
      .expect(201);
    transferId = res.body.id;
    expect(res.body.from).toMatchObject({ type: 'WAREHOUSE', code: 'WH-01' });
    expect(res.body.to).toMatchObject({ type: 'BRANCH', code: 'MAIN' });
    expect(res.body.items[0]).toMatchObject({ quantity: 8, variantId: variantXlId });
    expect(await warehouseQtyOf(shirtId, variantXlId)).toBe(12);
    expect(await qtyOf(shirtId, variantXlId)).toBe(23);
    expect(await qtyOf(shirtId)).toBe(12);

    const got = await asA(http().get(`/api/v1/inventory/transfers/${transferId}`)).expect(200);
    expect(got.body.status).toBe('COMPLETED');
    await asB(http().get(`/api/v1/inventory/transfers/${transferId}`)).expect(404);
    const listB = await asB(http().get('/api/v1/inventory/transfers')).expect(200);
    expect(listB.body.total).toBe(0);

    // Insufficient on one line rolls back every line + the transfer row.
    await asA(http().post('/api/v1/inventory/transfers'))
      .send({
        from: { type: 'BRANCH', id: mainBranchId },
        to: { type: 'BRANCH', id: secondBranchId },
        items: [
          { productId: shirtId, variantId: variantXlId, quantity: 1 },
          { productId: shirtId, quantity: 999 },
        ],
      })
      .expect(422);
    expect(await qtyOf(shirtId, variantXlId)).toBe(23);
    const list = await asA(http().get('/api/v1/inventory/transfers')).expect(200);
    expect(list.body.total).toBe(1);

    await asA(http().post('/api/v1/inventory/transfers'))
      .send({
        from: { type: 'BRANCH', id: mainBranchId },
        to: { type: 'BRANCH', id: mainBranchId },
        items: [{ productId: shirtId, quantity: 1 }],
      })
      .expect(400);
  });

  it('wholesale POS: variant/product wholesale chain, permission gate, variant deduction + return', async () => {
    // Variant wholesale 450.00 (variant override wins over product 400).
    const wholesaleVariant = await sell(
      tokenA,
      'wholesale-variant',
      [{ productId: shirtId, variantId: variantXlId, quantity: 2, priceType: 'WHOLESALE' }],
      900,
    ).expect(201);
    expect(wholesaleVariant.body.items[0]).toMatchObject({
      unitPrice: '450.00',
      priceType: 'WHOLESALE',
      variantId: variantXlId,
    });
    expect(wholesaleVariant.body.totalAmount).toBe('900.00');
    expect(await qtyOf(shirtId, variantXlId)).toBe(21);
    expect(await qtyOf(shirtId)).toBe(12); // product-level row untouched

    // Product wholesale 400.00.
    const wholesaleProduct = await sell(
      tokenA,
      'wholesale-product',
      [{ productId: shirtId, quantity: 1, priceType: 'WHOLESALE' }],
      400,
    ).expect(201);
    expect(wholesaleProduct.body.items[0].unitPrice).toBe('400.00');
    expect(await qtyOf(shirtId)).toBe(11);

    // Retail variant price 550.00; return restocks the variant row only.
    const retail = await sell(
      tokenA,
      'retail-variant',
      [{ productId: shirtId, variantId: variantXlId, quantity: 1 }],
      550,
    ).expect(201);
    retailSaleId = retail.body.id;
    retailSaleItemId = retail.body.items[0].id;
    expect(retail.body.items[0]).toMatchObject({ unitPrice: '550.00', priceType: 'RETAIL' });
    expect(await qtyOf(shirtId, variantXlId)).toBe(20);
    await asA(http().post(`/api/v1/sales/${retailSaleId}/returns`))
      .send({ items: [{ saleItemId: retailSaleItemId, quantity: 1 }], refundMethod: 'CASH' })
      .expect(201);
    expect(await qtyOf(shirtId, variantXlId)).toBe(21);
    expect(await qtyOf(shirtId)).toBe(11);

    // Wholesale without sale.discount -> 403 (retail-capable user).
    const denied = await sell(
      noDiscountToken,
      'wholesale-denied',
      [{ productId: shirtId, quantity: 1, priceType: 'WHOLESALE' }],
      400,
    ).expect(403);
    expect(JSON.stringify(denied.body)).toContain('wholesale');

    // POS lookup exposes variant stock + wholesale price.
    const pos = await asA(
      http().get(`/api/v1/pos/products?branchId=${mainBranchId}&search=SHIRT-1`),
    ).expect(200);
    const item = pos.body.items.find((i: { productId: string }) => i.productId === shirtId);
    expect(item.stockQuantity).toBe(11);
    expect(item.wholesalePrice).toBe('400.00');
    const xlPos = item.variants.find((v: { variantId: string }) => v.variantId === variantXlId);
    expect(xlPos).toMatchObject({
      stockQuantity: 21,
      salePrice: '550.00',
      wholesalePrice: '450.00',
      size: 'XL',
      color: 'Crimson',
    });
  });

  it('product image URL: validation, gallery append, DTO validation', async () => {
    await asA(http().post(`/api/v1/products/${shirtId}/image-url`))
      .send({ imageUrl: 'ftp://example.com/x.jpg' })
      .expect(400);
    await asA(http().post(`/api/v1/products/${shirtId}/image-url`))
      .send({ imageUrl: 'not-a-url' })
      .expect(400);
    const one = await asA(http().post(`/api/v1/products/${shirtId}/image-url`))
      .send({ imageUrl: 'https://cdn.example.com/shirt-1.jpg' })
      .expect(201);
    expect(one.body.imageUrl).toBe('https://cdn.example.com/shirt-1.jpg');
    expect(one.body.images).toEqual(['https://cdn.example.com/shirt-1.jpg']);
    const two = await asA(http().post(`/api/v1/products/${shirtId}/image-url`))
      .send({ imageUrl: 'https://cdn.example.com/shirt-2.jpg' })
      .expect(201);
    expect(two.body.images).toHaveLength(2);
    expect(two.body.imageUrl).toBe('https://cdn.example.com/shirt-2.jpg');

    await asA(http().post('/api/v1/products'))
      .send({ name: 'Bad Image', unitId: pcsId, imageUrl: 'javascript:alert(1)' })
      .expect(400);
    await asA(http().patch(`/api/v1/products/${shirtId}`))
      .send({ images: ['https://ok.example.com/a.jpg', 'nope'] })
      .expect(400);
    await asB(http().post(`/api/v1/products/${shirtId}/image-url`))
      .send({ imageUrl: 'https://cdn.example.com/hijack.jpg' })
      .expect(404);
  });

  it('negative stock setting: off rejects, on allows adjust + POS, then restore', async () => {
    const current = await asA(http().get('/api/v1/businesses/current')).expect(200);
    expect(current.body.settings.allowNegativeStock).toBe(false);
    await asA(http().post('/api/v1/inventory/adjustments'))
      .send({
        branchId: mainBranchId,
        productId: shirtId,
        quantityDelta: -20,
        reason: 'Below zero attempt',
      })
      .expect(422);

    await asA(http().patch('/api/v1/businesses/current'))
      .send({ settings: { allowNegativeStock: true } })
      .expect(200);
    const adj = await asA(http().post('/api/v1/inventory/adjustments'))
      .send({
        branchId: mainBranchId,
        productId: shirtId,
        quantityDelta: -20,
        reason: 'Count correction pending delivery',
      })
      .expect(201);
    expect(adj.body.quantity).toBe(-9);
    // POS sale succeeds into deeper negative.
    await sell(tokenA, 'negative-pos', [{ productId: shirtId, quantity: 1 }], 500).expect(201);
    expect(await qtyOf(shirtId)).toBe(-10);

    await asA(http().patch('/api/v1/businesses/current'))
      .send({ settings: { allowNegativeStock: false } })
      .expect(200);
    await asA(http().post('/api/v1/inventory/adjustments'))
      .send({ branchId: mainBranchId, productId: shirtId, quantityDelta: 21, reason: 'Delivery' })
      .expect(201);
    expect(await qtyOf(shirtId)).toBe(11);
    // Invalid settings value rejected by DTO.
    await asA(http().patch('/api/v1/businesses/current'))
      .send({ settings: { allowNegativeStock: 'yes' } })
      .expect(400);
  });

  it('valuation: exact poisha math, byCategory/byLocation, branch/warehouse filters', async () => {
    const unitsC = await http().get('/api/v1/units').set(auth(tokenC)).expect(200);
    const pcsC = unitsC.body.find((u: { shortCode: string }) => u.shortCode === 'pcs').id;
    const cat = await http()
      .post('/api/v1/categories')
      .set(auth(tokenC))
      .send({ name: 'ValCat' })
      .expect(201);
    const product = await http()
      .post('/api/v1/products')
      .set(auth(tokenC))
      .send({
        name: 'Val Item',
        unitId: pcsC,
        categoryId: cat.body.id,
        sku: 'VAL-1',
        costPricePoisha: 10000,
        salePricePoisha: 20000,
        branchId: branchCId,
        openingQuantity: 3,
      })
      .expect(201);
    const variant = await http()
      .post(`/api/v1/products/${product.body.id}/variants`)
      .set(auth(tokenC))
      .send({ size: 'M', costPricePoisha: 15000, salePricePoisha: 26000 })
      .expect(201);
    await http()
      .post('/api/v1/inventory/adjustments')
      .set(auth(tokenC))
      .send({
        branchId: branchCId,
        productId: product.body.id,
        variantId: variant.body.id,
        quantityDelta: 2,
        reason: 'Variant count',
      })
      .expect(201);
    const wh = await http()
      .post('/api/v1/warehouses')
      .set(auth(tokenC))
      .send({ name: 'Val Warehouse', code: 'WH-V' })
      .expect(201);
    await http()
      .post('/api/v1/inventory/warehouse-stock-in')
      .set(auth(tokenC))
      .send({ warehouseId: wh.body.id, productId: product.body.id, quantity: 4 })
      .expect(201);

    const all = await http().get('/api/v1/inventory/valuation').set(auth(tokenC)).expect(200);
    expect(all.body).toMatchObject({
      totalCostPoisha: 100000, // 3*100 + 2*150 + 4*100 taka
      totalRetailPoisha: 192000, // 3*200 + 2*260 + 4*200
      potentialMarginPoisha: 92000,
      totalUnits: 9,
      itemCount: 3,
    });
    expect(all.body.byCategory).toHaveLength(1);
    expect(all.body.byCategory[0]).toMatchObject({
      categoryName: 'ValCat',
      totalCostPoisha: 100000,
      totalUnits: 9,
    });
    expect(all.body.byLocation).toHaveLength(2);
    const branchLoc = all.body.byLocation.find((l: { type: string }) => l.type === 'BRANCH');
    const warehouseLoc = all.body.byLocation.find((l: { type: string }) => l.type === 'WAREHOUSE');
    expect(branchLoc).toMatchObject({ totalCostPoisha: 60000, totalUnits: 5, itemCount: 2 });
    expect(warehouseLoc).toMatchObject({ totalCostPoisha: 40000, totalUnits: 4, itemCount: 1 });

    const byBranch = await http()
      .get(`/api/v1/inventory/valuation?branchId=${branchCId}`)
      .set(auth(tokenC))
      .expect(200);
    expect(byBranch.body).toMatchObject({ totalCostPoisha: 60000, totalRetailPoisha: 112000 });
    const byWarehouse = await http()
      .get(`/api/v1/inventory/valuation?warehouseId=${wh.body.id}`)
      .set(auth(tokenC))
      .expect(200);
    expect(byWarehouse.body).toMatchObject({ totalCostPoisha: 40000, totalRetailPoisha: 80000 });
    await http()
      .get(`/api/v1/inventory/valuation?branchId=${branchCId}&warehouseId=${wh.body.id}`)
      .set(auth(tokenC))
      .expect(400);

    // Tenant B valuation is honest zeros.
    const empty = await asB(http().get('/api/v1/inventory/valuation')).expect(200);
    expect(empty.body).toMatchObject({ totalCostPoisha: 0, totalUnits: 0, itemCount: 0 });
  });

  it('CSV: template, export, import skip/update/errors, barcode dedupe, cashier denied', async () => {
    const template = await asA(http().get('/api/v1/products/import-template.csv')).expect(200);
    expect(template.headers['content-type']).toContain('text/csv');
    expect(template.text.trim()).toBe(
      'name,sku,barcode,category,brand,unit,costPrice,salePrice,wholesalePrice,reorderLevel,trackStock,description,imageUrl,openingStock,branchCode',
    );
    const exported = await asA(http().get('/api/v1/products/export.csv')).expect(200);
    expect(exported.headers['content-disposition']).toContain('products.csv');
    expect(exported.text).toContain('SHIRT-1');
    expect(exported.text).toContain('Aarong BD');
    expect(exported.text).toContain('400.00'); // wholesale taka

    const header =
      'name,sku,barcode,category,brand,unit,costPrice,salePrice,wholesalePrice,reorderLevel,trackStock,description,imageUrl,openingStock,branchCode';
    const csv = [
      header,
      'Polo Shirt,SHIRT-1,8941000000001,Clothing,Aarong BD,pcs,300,999,400,2,true,,,0,',
      'Imported Soap,SOAP-1,111,Hygiene,Lux,pcs,40.50,60,50,5,true,"Bar soap, 100g",,25,MAIN',
      ',BAD-1,,,,pcs,10,20,,,,,,',
      'Bad Price,BAD-2,,,,pcs,abc,20,,,,,,',
    ].join('\n');
    const imported = await asA(http().post('/api/v1/products/import?mode=skip'))
      .attach('file', Buffer.from(csv), 'products.csv')
      .expect(201);
    expect(imported.body).toMatchObject({ created: 1, updated: 0, skipped: 1, total: 4 });
    expect(imported.body.errors).toHaveLength(2);
    expect(imported.body.errors.map((e: { row: number }) => e.row)).toEqual([4, 5]);

    const soap = await asA(http().get('/api/v1/products?search=SOAP-1')).expect(200);
    expect(soap.body.total).toBe(1);
    expect(soap.body.items[0]).toMatchObject({
      name: 'Imported Soap',
      costPricePoisha: 4050,
      salePricePoisha: 6000,
      wholesalePricePoisha: 5000,
      description: 'Bar soap, 100g',
    });
    expect(soap.body.items[0].category.name).toBe('Hygiene');
    expect(soap.body.items[0].brand.name).toBe('Lux');
    expect(await qtyOf(soap.body.items[0].id)).toBe(25);
    // Skipped shirt kept its price.
    const shirt = await asA(http().get(`/api/v1/products/${shirtId}`)).expect(200);
    expect(shirt.body.salePricePoisha).toBe(50000);

    // Update mode: price changes, opening stock ignored on update.
    const updateCsv = [
      header,
      'Imported Soap,SOAP-1,111,Hygiene,Lux,pcs,40.50,65,50,5,true,"Bar soap, 100g",,99,MAIN',
    ].join('\n');
    const updated = await asA(http().post('/api/v1/products/import?mode=update'))
      .attach('file', Buffer.from(updateCsv), 'products.csv')
      .expect(201);
    expect(updated.body).toMatchObject({ created: 0, updated: 1, skipped: 0 });
    const soap2 = await asA(http().get('/api/v1/products?search=SOAP-1')).expect(200);
    expect(soap2.body.items[0].salePricePoisha).toBe(6500);
    expect(await qtyOf(soap2.body.items[0].id)).toBe(25);

    // Barcode-only dedupe in update mode.
    const barcodeCsv = [header, 'Soap Renamed,,111,,,,,70,,,,,,,'].join('\n');
    const renamed = await asA(http().post('/api/v1/products/import?mode=update'))
      .attach('file', Buffer.from(barcodeCsv), 'products.csv')
      .expect(201);
    expect(renamed.body.updated).toBe(1);
    const soap3 = await asA(http().get('/api/v1/products?search=SOAP-1')).expect(200);
    expect(soap3.body.items[0].name).toBe('Soap Renamed');
    expect(soap3.body.items[0].salePricePoisha).toBe(7000);

    await asA(http().post('/api/v1/products/import?mode=bogus'))
      .attach('file', Buffer.from(csv), 'products.csv')
      .expect(400);
    await http()
      .post('/api/v1/products/import')
      .set(auth(cashierToken))
      .attach('file', Buffer.from(csv), 'products.csv')
      .expect(403);

    const invCsv = await asA(http().get('/api/v1/inventory/export.csv')).expect(200);
    expect(invCsv.headers['content-type']).toContain('text/csv');
    expect(invCsv.text).toContain('locationType,locationCode');
    expect(invCsv.text).toContain('WAREHOUSE,WH-01');
    expect(invCsv.text).toContain('XL / Crimson');
    expect(invCsv.text).toContain('BRANCH,MAIN');
  });

  it('CSV update re-links category on archived product (case-insensitive)', async () => {
    const soap = await asA(http().get('/api/v1/products?search=SOAP-1')).expect(200);
    const soapId = soap.body.items[0].id;
    await asA(http().delete(`/api/v1/products/${soapId}`)).expect(200);
    const header =
      'name,sku,barcode,category,brand,unit,costPrice,salePrice,wholesalePrice,reorderLevel,trackStock,description,imageUrl,openingStock,branchCode';
    const csv = [header, 'Soap Renamed,SOAP-1,111,hygiene,Lux,pcs,40.50,70,50,5,true,,,25,MAIN'].join('\n');
    const res = await asA(http().post('/api/v1/products/import?mode=update'))
      .attach('file', Buffer.from(csv), 'products.csv')
      .expect(201);
    expect(res.body).toMatchObject({ created: 0, updated: 1, skipped: 0 });
    const after = await asA(http().get('/api/v1/products?search=SOAP-1')).expect(200);
    expect(after.body.items[0].isActive).toBe(true);
    expect(after.body.items[0].category.name).toBe('Hygiene');
    const categories = await asA(http().get('/api/v1/categories')).expect(200);
    expect(
      categories.body.filter((c: { name: string }) => c.name.toLowerCase() === 'hygiene'),
    ).toHaveLength(1);
  });

  it('movements: type/warehouse/variant/search/date filters + branch-restricted scope', async () => {
    const byType = await asA(
      http().get('/api/v1/inventory/movements?type=TRANSFER_IN&pageSize=50'),
    ).expect(200);
    expect(byType.body.total).toBeGreaterThanOrEqual(1);
    expect(byType.body.items.every((m: { type: string }) => m.type === 'TRANSFER_IN')).toBe(true);
    expect(byType.body.items[0]).toMatchObject({
      referenceType: 'STOCK_TRANSFER',
      referenceId: transferId,
      variantId: variantXlId,
    });

    const byWarehouse = await asA(
      http().get(`/api/v1/inventory/movements?warehouseId=${warehouseId}&pageSize=50`),
    ).expect(200);
    expect(byWarehouse.body.total).toBe(3); // in, out, transfer-out
    expect(
      byWarehouse.body.items.every(
        (m: { warehouseId: string; branchId: string | null }) =>
          m.warehouseId === warehouseId && m.branchId === null,
      ),
    ).toBe(true);
    expect(byWarehouse.body.items[0].warehouse.code).toBe('WH-01');

    const byVariant = await asA(
      http().get(`/api/v1/inventory/movements?variantId=${variantXlId}&pageSize=100`),
    ).expect(200);
    expect(byVariant.body.total).toBeGreaterThanOrEqual(6);
    expect(
      byVariant.body.items.every((m: { variantId: string }) => m.variantId === variantXlId),
    ).toBe(true);
    expect(byVariant.body.items[0].variant.name).toBe('XL / Crimson');
    expect(byVariant.body.items[0].size).toBe('XL');

    const bySearch = await asA(
      http().get('/api/v1/inventory/movements?search=SHIRT-XL-R&pageSize=100'),
    ).expect(200);
    expect(bySearch.body.total).toBe(byVariant.body.total);
    const byName = await asA(
      http().get('/api/v1/inventory/movements?search=Soap&pageSize=50'),
    ).expect(200);
    expect(byName.body.total).toBe(1); // CSV opening
    expect(byName.body.items[0].type).toBe('OPENING');

    const future = await asA(http().get('/api/v1/inventory/movements?from=2999-01-01')).expect(200);
    expect(future.body.total).toBe(0);
    const past = await asA(http().get('/api/v1/inventory/movements?to=2000-01-01')).expect(200);
    expect(past.body.total).toBe(0);
    await asA(http().get('/api/v1/inventory/movements?type=NOPE')).expect(400);

    // Branch-restricted cashier sees only main-branch movements.
    const cashierMoves = await http()
      .get('/api/v1/inventory/movements?pageSize=200')
      .set(auth(cashierToken))
      .expect(200);
    expect(cashierMoves.body.total).toBeGreaterThan(0);
    expect(
      cashierMoves.body.items.every(
        (m: { branchId: string | null }) => m.branchId === mainBranchId,
      ),
    ).toBe(true);

    const movesB = await asB(http().get('/api/v1/inventory/movements')).expect(200);
    expect(movesB.body.total).toBe(0);
  });

  it('cross-tenant: B inventory/warehouse/transfer views stay empty', async () => {
    const invB = await asB(http().get('/api/v1/inventory')).expect(200);
    expect(
      invB.body.items.find((i: { productId: string }) => i.productId === shirtId),
    ).toBeUndefined();
    await asB(http().post('/api/v1/inventory/stock-in'))
      .send({ branchId: invB.body.branch.id, productId: shirtId, quantity: 1 })
      .expect(404);
    await asB(http().post('/api/v1/inventory/warehouse-stock-in'))
      .send({ warehouseId, productId: shirtId, quantity: 1 })
      .expect(404);
  });
});
