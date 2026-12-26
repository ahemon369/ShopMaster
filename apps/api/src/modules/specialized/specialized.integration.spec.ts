/**
 * Phase 11 integration: specialized category modules on real local PG.
 * Skipped in CI (no root .env). Demo tenants/users cleaned up.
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

describeLocal('Phase 11 specialized modules (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const tenantIds: string[] = [];
  const emails: string[] = [];
  const shops: Record<
    string,
    { token: string; branchId: string; unitId: (code: string) => Promise<string> }
  > = {};
  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function register(key: string, category: string) {
    const email = `p11-${key}-${stamp}@test.example`;
    emails.push(email);
    const reg = await http()
      .post('/api/v1/auth/register')
      .send({
        shopName: `P11 ${key} ${stamp}`,
        businessTypeCode: category,
        ownerName: 'Owner',
        email,
        password: 'password-123',
      })
      .expect(201);
    tenantIds.push(reg.body.tenant.id);
    const token = reg.body.accessToken as string;
    const me = await http().get('/api/v1/auth/me').set(auth(token)).expect(200);
    shops[key] = {
      token,
      branchId: me.body.branches[0].id,
      unitId: async (code: string) => {
        const units = await http().get('/api/v1/units').set(auth(token)).expect(200);
        return units.body.find((u: { shortCode: string }) => u.shortCode === code).id;
      },
    };
    return shops[key];
  }

  async function product(shop: string, body: Record<string, unknown>) {
    const s = shops[shop]!;
    const res = await http()
      .post('/api/v1/products')
      .set(auth(s.token))
      .send({ unitId: await s.unitId('pcs'), branchId: s.branchId, ...body })
      .expect(201);
    return res.body;
  }

  async function stockOf(shop: string, productId: string): Promise<number> {
    const s = shops[shop]!;
    const res = await http()
      .get(`/api/v1/inventory?branchId=${s.branchId}`)
      .set(auth(s.token))
      .expect(200);
    return res.body.items.find((i: { productId: string }) => i.productId === productId)?.quantity;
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
    await register('pharmacy', 'PHARMACY');
    await register('grocery', 'GROCERY');
    await register('clothing', 'CLOTHING');
    await register('restaurant', 'RESTAURANT');
    await register('restaurant2', 'RESTAURANT');
    await register('electronics', 'ELECTRONICS');
    await register('electronics2', 'ELECTRONICS');
    await register('other', 'OTHER');
  }, 120_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: emails } } });
    await app.close();
  }, 60_000);

  it('feature guard: disabled module 403 feature_not_enabled, settings override enables', async () => {
    const other = shops.other!;
    const denied = await http().get('/api/v1/pharmacy/batches').set(auth(other.token)).expect(403);
    expect(denied.body.error.code).toBe('FEATURE_NOT_ENABLED');
    await http().get('/api/v1/restaurant/tables').set(auth(shops.grocery!.token)).expect(403);
    const features = await http()
      .get('/api/v1/businesses/current/features')
      .set(auth(shops.pharmacy!.token))
      .expect(200);
    expect(features.body.features).toMatchObject({
      'pharmacy.batchExpiry': true,
      'restaurant.tables': false,
    });
    await http()
      .patch('/api/v1/businesses/current')
      .set(auth(other.token))
      .send({ settings: { features: { 'pharmacy.batchExpiry': true } } })
      .expect(200);
    await http().get('/api/v1/pharmacy/batches').set(auth(other.token)).expect(200);
  });

  it('pharmacy: FEFO deduction, expired blocked, expiry alerts, return restocks batch', async () => {
    const s = shops.pharmacy!;
    const med = await product('pharmacy', {
      name: 'Paracetamol 500',
      genericName: 'Paracetamol',
      strength: '500mg',
      dosageForm: 'Tablet',
      trackBatchExpiry: true,
      costPricePoisha: 100,
      salePricePoisha: 200,
      openingQuantity: 5,
      openingBatchNo: 'MID',
      openingExpiryDate: '2027-06-30',
    });
    await http()
      .post('/api/v1/inventory/stock-in')
      .set(auth(s.token))
      .send({
        branchId: s.branchId,
        productId: med.id,
        quantity: 5,
        batchNo: 'EARLY',
        expiryDate: '2027-01-31',
      })
      .expect(201);
    await http()
      .post('/api/v1/inventory/stock-in')
      .set(auth(s.token))
      .send({
        branchId: s.branchId,
        productId: med.id,
        quantity: 5,
        batchNo: 'LATE',
        expiryDate: '2028-01-31',
      })
      .expect(201);
    const sale = await http()
      .post('/api/v1/sales')
      .set(auth(s.token))
      .set('Idempotency-Key', `p11-fefo-${stamp}`)
      .send({
        branchId: s.branchId,
        items: [{ productId: med.id, quantity: 7 }],
        payments: [{ method: 'CASH', amount: 14 }],
      })
      .expect(201);
    expect(sale.body.items[0].batchAllocations).toMatchObject([
      { batchNo: 'EARLY', quantity: 5 },
      { batchNo: 'MID', quantity: 2 },
    ]);
    let batches = await http()
      .get(`/api/v1/pharmacy/batches?branchId=${s.branchId}&productId=${med.id}`)
      .set(auth(s.token))
      .expect(200);
    const qty = Object.fromEntries(
      batches.body.items.map((b: { batchNo: string; quantity: number }) => [b.batchNo, b.quantity]),
    );
    expect(qty).toMatchObject({ EARLY: 0, MID: 3, LATE: 5 });
    expect(await stockOf('pharmacy', med.id)).toBe(8);

    // Expired-only remainder is blocked.
    const old = await product('pharmacy', {
      name: 'Old Syrup',
      trackBatchExpiry: true,
      salePricePoisha: 500,
      openingQuantity: 4,
      openingBatchNo: 'EXPIRED',
      openingExpiryDate: '2020-01-01',
    });
    await http()
      .post('/api/v1/sales')
      .set(auth(s.token))
      .set('Idempotency-Key', `p11-expired-${stamp}`)
      .send({
        branchId: s.branchId,
        items: [{ productId: old.id, quantity: 1 }],
        payments: [{ method: 'CASH', amount: 5 }],
      })
      .expect(422);
    const alerts = await http()
      .get(`/api/v1/pharmacy/expiry-alerts?days=400&branchId=${s.branchId}`)
      .set(auth(s.token))
      .expect(200);
    expect(alerts.body.expiredCount).toBe(1);
    expect(alerts.body.items.some((i: { batchNo: string }) => i.batchNo === 'EXPIRED')).toBe(true);

    // Return 2 restocks original allocations (EARLY first).
    await http()
      .post(`/api/v1/sales/${sale.body.id}/returns`)
      .set(auth(s.token))
      .send({ items: [{ saleItemId: sale.body.items[0].id, quantity: 2 }], refundMethod: 'CASH' })
      .expect(201);
    batches = await http()
      .get(`/api/v1/pharmacy/batches?branchId=${s.branchId}&productId=${med.id}`)
      .set(auth(s.token))
      .expect(200);
    const qty2 = Object.fromEntries(
      batches.body.items.map((b: { batchNo: string; quantity: number }) => [b.batchNo, b.quantity]),
    );
    expect(qty2).toMatchObject({ EARLY: 2, MID: 3, LATE: 5 });
  });

  it('clothing: bulk size/color matrix is idempotent, variant stock in matrix', async () => {
    const s = shops.clothing!;
    const tee = await product('clothing', { name: 'T-Shirt', salePricePoisha: 50000 });
    const bulk = await http()
      .post(`/api/v1/products/${tee.id}/variants/bulk`)
      .set(auth(s.token))
      .send({ sizes: ['S', 'M'], colors: ['Red', 'Blue'], skuPrefix: 'TEE' })
      .expect(201);
    expect(bulk.body).toMatchObject({ createdCount: 4, skipped: 0 });
    const again = await http()
      .post(`/api/v1/products/${tee.id}/variants/bulk`)
      .set(auth(s.token))
      .send({ sizes: ['S', 'M'], colors: ['Red', 'Blue'], skuPrefix: 'TEE' })
      .expect(201);
    expect(again.body).toMatchObject({ createdCount: 0, skipped: 4 });
    const variantId = bulk.body.created[0].id;
    await http()
      .post('/api/v1/inventory/stock-in')
      .set(auth(s.token))
      .send({ branchId: s.branchId, productId: tee.id, variantId, quantity: 3 })
      .expect(201);
    const matrix = await http()
      .get(`/api/v1/products/${tee.id}/variant-matrix?branchId=${s.branchId}`)
      .set(auth(s.token))
      .expect(200);
    expect(matrix.body.sizes).toEqual(expect.arrayContaining(['S', 'M']));
    expect(matrix.body.variants.find((v: { id: string }) => v.id === variantId).quantity).toBe(3);
    expect(matrix.body.variants[0].sku).toMatch(/^TEE-/);
  });

  it('grocery: weight sale 0.5kg from 2000g, purchase 2kg converts to 2000g', async () => {
    const s = shops.grocery!;
    const rice = await product('grocery', {
      name: 'Miniket Rice (loose)',
      unitId: await s.unitId('kg'),
      sellByWeight: true,
      baseUnitCode: 'g',
      displayUnitCode: 'kg',
      costPricePoisha: 4000, // ৳40 per kg
      salePricePoisha: 6000, // ৳60 per kg
      openingQuantity: 2000, // grams
    });
    const sale = await http()
      .post('/api/v1/sales')
      .set(auth(s.token))
      .set('Idempotency-Key', `p11-weight-${stamp}`)
      .send({
        branchId: s.branchId,
        items: [{ productId: rice.id, quantityDecimal: 0.5, displayUnit: 'kg' }],
        payments: [{ method: 'CASH', amount: 30 }],
      })
      .expect(201);
    expect(sale.body.totalAmount).toBe('30.00');
    expect(sale.body.items[0]).toMatchObject({
      quantity: 500,
      displayUnit: 'kg',
      costTotalPoisha: 2000,
    });
    expect(Number(sale.body.items[0].displayQuantity)).toBe(0.5);
    expect(await stockOf('grocery', rice.id)).toBe(1500);

    const supplier = await http()
      .post('/api/v1/suppliers')
      .set(auth(s.token))
      .send({ name: 'Rice Supplier', phone: '01722222222' })
      .expect(201);
    const purchase = await http()
      .post('/api/v1/purchases')
      .set(auth(s.token))
      .send({
        supplierId: supplier.body.id,
        branchId: s.branchId,
        receiveImmediately: true,
        items: [{ productId: rice.id, quantityDecimal: 2, displayUnit: 'kg', unitCost: 40 }],
      })
      .expect(201);
    expect(purchase.body.totalAmount).toBe('80.00');
    expect(purchase.body.items[0].quantity).toBe(2000);
    expect(await stockOf('grocery', rice.id)).toBe(3500);
  });

  it('restaurant: table order -> kitchen -> bill creates sale, frees table; takeaway cancel', async () => {
    const s = shops.restaurant!;
    const burger = await product('restaurant', {
      name: 'Beef Burger',
      isMenuItem: true,
      menuAvailable: true,
      costPricePoisha: 12000,
      salePricePoisha: 25000,
      openingQuantity: 10,
    });
    const table = await http()
      .post('/api/v1/restaurant/tables')
      .set(auth(s.token))
      .send({ branchId: s.branchId, name: 'Table 1', code: 'T1', seats: 4 })
      .expect(201);
    const order = await http()
      .post('/api/v1/restaurant/orders')
      .set(auth(s.token))
      .send({
        branchId: s.branchId,
        type: 'DINE_IN',
        tableId: table.body.id,
        items: [{ productId: burger.id, quantity: 2, station: 'Grill' }],
      })
      .expect(201);
    expect(order.body).toMatchObject({ status: 'OPEN', total: '500.00' });
    // Second order on occupied table blocked.
    await http()
      .post('/api/v1/restaurant/orders')
      .set(auth(s.token))
      .send({
        branchId: s.branchId,
        type: 'DINE_IN',
        tableId: table.body.id,
        items: [{ productId: burger.id, quantity: 1 }],
      })
      .expect(422);
    const kitchen = await http()
      .get(`/api/v1/restaurant/kitchen?branchId=${s.branchId}`)
      .set(auth(s.token))
      .expect(200);
    expect(kitchen.body.counts.pending).toBe(1);
    const itemId = order.body.items[0].id;
    await http()
      .patch(`/api/v1/restaurant/orders/${order.body.id}/items/${itemId}/status`)
      .set(auth(s.token))
      .send({ status: 'PREPARING' })
      .expect(200);
    const ready = await http()
      .patch(`/api/v1/restaurant/orders/${order.body.id}/items/${itemId}/status`)
      .set(auth(s.token))
      .send({ status: 'READY' })
      .expect(200);
    expect(ready.body.status).toBe('READY');
    const billed = await http()
      .post(`/api/v1/restaurant/orders/${order.body.id}/bill`)
      .set(auth(s.token))
      .send({ payments: [{ method: 'CASH', amount: 500 }] })
      .expect(201);
    expect(billed.body.order.status).toBe('BILLED');
    expect(billed.body.sale).toMatchObject({ totalAmount: '500.00', status: 'COMPLETED' });
    expect(billed.body.sale.invoiceNo).toMatch(/^INV-/);
    expect(await stockOf('restaurant', burger.id)).toBe(8);
    const tables = await http()
      .get(`/api/v1/restaurant/tables?branchId=${s.branchId}`)
      .set(auth(s.token))
      .expect(200);
    expect(tables.body.items[0].status).toBe('AVAILABLE');
    // Re-bill is replay-safe, no second sale.
    const rebill = await http()
      .post(`/api/v1/restaurant/orders/${order.body.id}/bill`)
      .set(auth(s.token))
      .send({ payments: [{ method: 'CASH', amount: 500 }] })
      .expect(201);
    expect(rebill.body.sale.id).toBe(billed.body.sale.id);
    expect(await stockOf('restaurant', burger.id)).toBe(8);

    const takeaway = await http()
      .post('/api/v1/restaurant/orders')
      .set(auth(s.token))
      .send({
        branchId: s.branchId,
        type: 'TAKEAWAY',
        customerName: 'Walk-in',
        items: [{ productId: burger.id, quantity: 1 }],
      })
      .expect(201);
    const cancelled = await http()
      .patch(`/api/v1/restaurant/orders/${takeaway.body.id}/status`)
      .set(auth(s.token))
      .send({ status: 'CANCELLED' })
      .expect(200);
    expect(cancelled.body.status).toBe('CANCELLED');
    // Cross-tenant: other restaurant cannot see this order.
    await http()
      .get(`/api/v1/restaurant/orders/${order.body.id}`)
      .set(auth(shops.restaurant2!.token))
      .expect(404);
  });


  it('restaurant split billing: exact shares, per-share pay, one sale; reservations conflict + lifecycle', async () => {
    const s = shops.restaurant!;
    const pasta = await product('restaurant', {
      name: 'Pasta',
      isMenuItem: true,
      menuAvailable: true,
      costPricePoisha: 15000,
      salePricePoisha: 33333,
      openingQuantity: 10,
    });
    const table = await http()
      .post('/api/v1/restaurant/tables')
      .set(auth(s.token))
      .send({ branchId: s.branchId, name: 'Table 2', code: 'T2', seats: 6 })
      .expect(201);
    const order = await http()
      .post('/api/v1/restaurant/orders')
      .set(auth(s.token))
      .send({
        branchId: s.branchId,
        type: 'DINE_IN',
        tableId: table.body.id,
        items: [{ productId: pasta.id, quantity: 1 }],
      })
      .expect(201);
    // 333.33 split 3 ways -> 111.11 each, exact sum.
    const split = await http()
      .post(`/api/v1/restaurant/orders/${order.body.id}/split`)
      .set(auth(s.token))
      .send({ shares: 3 })
      .expect(201);
    expect(split.body.split).toMatchObject({
      total: '333.33',
      paid: '0.00',
      remaining: '333.33',
      paidCount: 0,
      shareCount: 3,
      complete: false,
    });
    expect(split.body.split.shares.map((sh: { amount: string }) => sh.amount)).toEqual([
      '111.11',
      '111.11',
      '111.11',
    ]);
    // Idempotent re-split returns same shares.
    const resplit = await http()
      .post(`/api/v1/restaurant/orders/${order.body.id}/split`)
      .set(auth(s.token))
      .send({ shares: 2 })
      .expect(201);
    expect(resplit.body.split.shareCount).toBe(3);
    // Direct bill blocked while shares unpaid.
    await http()
      .post(`/api/v1/restaurant/orders/${order.body.id}/bill`)
      .set(auth(s.token))
      .send({ payments: [{ method: 'CASH', amount: 333.33 }] })
      .expect(422);
    const shares = split.body.split.shares;
    const pay1 = await http()
      .post(`/api/v1/restaurant/orders/${order.body.id}/split/${shares[0].id}/pay`)
      .set(auth(s.token))
      .send({ method: 'CASH' })
      .expect(201);
    expect(pay1.body.split).toMatchObject({ paid: '111.11', remaining: '222.22', paidCount: 1 });
    expect(pay1.body.order.status).not.toBe('BILLED');
    await http()
      .post(`/api/v1/restaurant/orders/${order.body.id}/split/${shares[1].id}/pay`)
      .set(auth(s.token))
      .send({ method: 'BKASH', reference: 'TRX1' })
      .expect(201);
    const pay3 = await http()
      .post(`/api/v1/restaurant/orders/${order.body.id}/split/${shares[2].id}/pay`)
      .set(auth(s.token))
      .send({ method: 'CARD' })
      .expect(201);
    expect(pay3.body.split.complete).toBe(true);
    expect(pay3.body.order.status).toBe('BILLED');
    expect(pay3.body.order.saleId).toBeTruthy();
    // Exactly one sale, paid in full, 3 payment rows summing to total.
    const sale = await http()
      .get(`/api/v1/sales/${pay3.body.order.saleId}`)
      .set(auth(s.token))
      .expect(200);
    expect(sale.body).toMatchObject({
      totalAmount: '333.33',
      paidAmount: '333.33',
      dueAmount: '0.00',
      paymentStatus: 'PAID',
    });
    const payments = sale.body.payments ?? [];
    expect(payments).toHaveLength(3);
    expect(
      payments.reduce((sum: number, p: { amount: string }) => sum + Number(p.amount), 0),
    ).toBeCloseTo(333.33, 2);
    // Table freed after final share.
    const tables = await http()
      .get(`/api/v1/restaurant/tables?branchId=${s.branchId}`)
      .set(auth(s.token))
      .expect(200);
    expect(tables.body.items.find((t: { id: string }) => t.id === table.body.id).status).toBe(
      'AVAILABLE',
    );
    // Cross-tenant split/reservation isolation.
    await http()
      .post(`/api/v1/restaurant/orders/${order.body.id}/split`)
      .set(auth(shops.restaurant2!.token))
      .send({ shares: 2 })
      .expect(404);

    // Reservations: create, overlap 409, adjacent ok, lifecycle, list by date.
    const day = '2027-01-15';
    const res1 = await http()
      .post('/api/v1/restaurant/reservations')
      .set(auth(s.token))
      .send({
        branchId: s.branchId,
        tableId: table.body.id,
        customerName: 'Rahim',
        customerPhone: '01700000000',
        partySize: 4,
        reservedAt: `${day}T13:00:00+06:00`,
        durationMinutes: 90,
      })
      .expect(201);
    expect(res1.body.status).toBe('BOOKED');
    await http()
      .post('/api/v1/restaurant/reservations')
      .set(auth(s.token))
      .send({
        branchId: s.branchId,
        tableId: table.body.id,
        customerName: 'Karim',
        partySize: 2,
        reservedAt: `${day}T13:30:00+06:00`,
        durationMinutes: 60,
      })
      .expect(409);
    // Adjacent slot (starts exactly when first ends) is fine.
    await http()
      .post('/api/v1/restaurant/reservations')
      .set(auth(s.token))
      .send({
        branchId: s.branchId,
        tableId: table.body.id,
        customerName: 'Karim',
        partySize: 2,
        reservedAt: `${day}T14:30:00+06:00`,
        durationMinutes: 60,
      })
      .expect(201);
    const listed = await http()
      .get(`/api/v1/restaurant/reservations?branchId=${s.branchId}&date=${day}`)
      .set(auth(s.token))
      .expect(200);
    expect(listed.body.items).toHaveLength(2);
    const seated = await http()
      .patch(`/api/v1/restaurant/reservations/${res1.body.id}/status`)
      .set(auth(s.token))
      .send({ status: 'SEATED' })
      .expect(200);
    expect(seated.body.status).toBe('SEATED');
    // Invalid transition rejected.
    await http()
      .patch(`/api/v1/restaurant/reservations/${res1.body.id}/status`)
      .set(auth(s.token))
      .send({ status: 'BOOKED' })
      .expect(422);
    await http()
      .patch(`/api/v1/restaurant/reservations/${res1.body.id}/status`)
      .set(auth(s.token))
      .send({ status: 'COMPLETED' })
      .expect(200);
    // Cross-tenant: other restaurant sees none of these.
    const otherList = await http()
      .get(`/api/v1/restaurant/reservations?date=${day}`)
      .set(auth(shops.restaurant2!.token))
      .expect(200);
    expect(otherList.body.items).toHaveLength(0);
    await http()
      .patch(`/api/v1/restaurant/reservations/${res1.body.id}/status`)
      .set(auth(shops.restaurant2!.token))
      .send({ status: 'CANCELLED' })
      .expect(404);
  });

  it('electronics: serial required, IMEI sale + warranty lookup, duplicate blocked, return reactivates', async () => {
    const s = shops.electronics!;
    const imei1 = `IMEI-${stamp}-1`;
    const imei2 = `IMEI-${stamp}-2`;
    const phone = await product('electronics', {
      name: 'Smartphone X',
      trackSerial: true,
      warrantyMonths: 12,
      costPricePoisha: 1500000,
      salePricePoisha: 1800000,
      openingQuantity: 2,
      openingSerialNos: [imei1, imei2],
    });
    // Missing serial -> 422, wrong serial -> 422.
    await http()
      .post('/api/v1/sales')
      .set(auth(s.token))
      .set('Idempotency-Key', `p11-serial-missing-${stamp}`)
      .send({
        branchId: s.branchId,
        items: [{ productId: phone.id, quantity: 1 }],
        payments: [{ method: 'CASH', amount: 18000 }],
      })
      .expect(422);
    await http()
      .post('/api/v1/sales')
      .set(auth(s.token))
      .set('Idempotency-Key', `p11-serial-wrong-${stamp}`)
      .send({
        branchId: s.branchId,
        items: [{ productId: phone.id, quantity: 1, serialNos: ['NOPE-123'] }],
        payments: [{ method: 'CASH', amount: 18000 }],
      })
      .expect(422);
    const sale = await http()
      .post('/api/v1/sales')
      .set(auth(s.token))
      .set('Idempotency-Key', `p11-serial-sale-${stamp}`)
      .send({
        branchId: s.branchId,
        items: [{ productId: phone.id, quantity: 1, serialNos: [imei1] }],
        payments: [{ method: 'CARD', amount: 18000 }],
      })
      .expect(201);
    const lookup = await http()
      .get(`/api/v1/electronics/serials?search=${imei1}`)
      .set(auth(s.token))
      .expect(200);
    expect(lookup.body.items[0]).toMatchObject({
      serialNo: imei1,
      status: 'SOLD',
      underWarranty: true,
    });
    expect(lookup.body.items[0].sale.invoiceNo).toBe(sale.body.invoiceNo);
    expect(lookup.body.items[0].warrantyRemainingDays).toBeGreaterThan(300);
    // Duplicate IMEI receive blocked.
    await http()
      .post('/api/v1/inventory/stock-in')
      .set(auth(s.token))
      .send({ branchId: s.branchId, productId: phone.id, quantity: 1, serialNos: [imei2] })
      .expect(409);
    // Cross-tenant serial search empty.
    const other = await http()
      .get(`/api/v1/electronics/serials?search=${imei1}`)
      .set(auth(shops.electronics2!.token))
      .expect(200);
    expect(other.body.items).toHaveLength(0);
    // Return reactivates serial + restocks.
    await http()
      .post(`/api/v1/sales/${sale.body.id}/returns`)
      .set(auth(s.token))
      .send({ items: [{ saleItemId: sale.body.items[0].id, quantity: 1 }], refundMethod: 'CARD' })
      .expect(201);
    const after = await http()
      .get(`/api/v1/electronics/serials?search=${imei1}`)
      .set(auth(s.token))
      .expect(200);
    expect(after.body.items[0].status).toBe('IN_STOCK');
    expect(await stockOf('electronics', phone.id)).toBe(2);
  });
});
