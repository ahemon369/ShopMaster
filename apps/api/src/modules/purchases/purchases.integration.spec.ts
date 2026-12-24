/**
 * Phase 9 integration tests: purchase + supplier management against real
 * local PG. Skipped in CI (no root .env). Tenants/users cleaned up.
 *
 * Main accrual math (PO-000001):
 *   Rice 10 @400 line discount 10% -> 4000-400; Oil 10 @150 -> 1500
 *   subtotal 5500, invoice discount 100 -> discount 500, VAT 5% = 250
 *   total 5250. Partial receive (Rice 4 + Oil 10): receivedNet 2940,
 *   receivedValue = 2940 x 5250/5100 = 3026.47 payable recognised.
 *   Pay 2000 -> due 1026.47. Receive rest -> recognised 5250, due 3250.
 *   Return Rice 2 -> returnedAmount 720 x 5250/5100 = 741.18, due 2508.82.
 * Advance pool: overpaying creates advance credit that auto-applies
 * (allocates) when the next PO's goods are received.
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

function dhakaDate(offsetDays = 0): string {
  return new Date(Date.now() + 6 * 60 * 60 * 1000 + offsetDays * 86400000)
    .toISOString()
    .slice(0, 10);
}

describeLocal('Phase 9 purchase + supplier (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const ownerA = { email: `p9-owner-a-${stamp}@test.example`, password: 'password-a-123' };
  const ownerB = { email: `p9-owner-b-${stamp}@test.example`, password: 'password-b-123' };
  const cashier = { email: `p9-cashier-${stamp}@test.example`, password: 'password-c-123' };
  const createdTenantIds: string[] = [];
  const createdEmails = [ownerA.email, ownerB.email, cashier.email];

  let tokenA = '';
  let tokenB = '';
  let cashierToken = '';
  let mainBranchId = '';
  let riceId = '';
  let oilId = '';
  let shirtId = '';
  let variantId = '';
  let warehouseId = '';
  let supplierId = '';
  let po1Id = '';
  let po1RiceItemId = '';
  let po1OilItemId = '';
  let po2Id = '';
  let po3Id = '';
  let po6Id = '';
  let po6ItemId = '';

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const asA = (r: request.Test) => r.set(auth(tokenA));
  const asB = (r: request.Test) => r.set(auth(tokenB));

  async function stockOf(productId: string): Promise<number> {
    const res = await asA(http().get(`/api/v1/inventory?branchId=${mainBranchId}`)).expect(200);
    return res.body.items.find(
      (i: { productId: string; variantId: string | null }) =>
        i.productId === productId && !i.variantId,
    )?.quantity;
  }
  async function supplierBalance(): Promise<string> {
    const res = await asA(http().get(`/api/v1/suppliers/${supplierId}`)).expect(200);
    return res.body.currentBalance;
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
        shopName: `P9 Grocery ${stamp}`,
        businessTypeCode: 'GROCERY',
        ownerName: 'Owner A',
        email: ownerA.email,
        password: ownerA.password,
      })
      .expect(201);
    tokenA = regA.body.accessToken;
    createdTenantIds.push(regA.body.tenant.id);
    const regB = await http()
      .post('/api/v1/auth/register')
      .send({
        shopName: `P9 Other ${stamp}`,
        businessTypeCode: 'PHARMACY',
        ownerName: 'Owner B',
        email: ownerB.email,
        password: ownerB.password,
      })
      .expect(201);
    tokenB = regB.body.accessToken;
    createdTenantIds.push(regB.body.tenant.id);

    const me = await asA(http().get('/api/v1/auth/me')).expect(200);
    mainBranchId = me.body.branches[0].id;
    const units = await asA(http().get('/api/v1/units')).expect(200);
    const packetId = units.body.find((u: { shortCode: string }) => u.shortCode === 'packet').id;
    const rice = await asA(http().post('/api/v1/products'))
      .send({
        name: 'Miniket Rice 5kg',
        unitId: packetId,
        sku: 'P9-RICE',
        costPricePoisha: 42000,
        salePricePoisha: 48000,
        branchId: mainBranchId,
        openingQuantity: 10,
      })
      .expect(201);
    riceId = rice.body.id;
    const oil = await asA(http().post('/api/v1/products'))
      .send({
        name: 'Soybean Oil 1L',
        unitId: packetId,
        sku: 'P9-OIL',
        costPricePoisha: 15000,
        salePricePoisha: 20000,
        branchId: mainBranchId,
        openingQuantity: 5,
      })
      .expect(201);
    oilId = oil.body.id;
    const shirt = await asA(http().post('/api/v1/products'))
      .send({
        name: 'Polo Shirt',
        unitId: packetId,
        sku: 'P9-SHIRT',
        costPricePoisha: 30000,
        salePricePoisha: 50000,
      })
      .expect(201);
    shirtId = shirt.body.id;
    const variant = await asA(http().post(`/api/v1/products/${shirtId}/variants`))
      .send({ size: 'XL', color: 'Red', sku: 'P9-SHIRT-XL', costPricePoisha: 32000 })
      .expect(201);
    variantId = variant.body.id;
    const warehouse = await asA(http().post('/api/v1/warehouses'))
      .send({ name: 'Central Warehouse', code: 'WH-P9' })
      .expect(201);
    warehouseId = warehouse.body.id;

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
  }, 120_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: createdTenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: createdEmails } } });
    await app.close();
  }, 60_000);

  it('supplier CRUD: profile, duplicate phone 409, opening balance, archive blocks PO', async () => {
    const created = await asA(http().post('/api/v1/suppliers'))
      .send({
        name: 'Rahim Traders',
        contactPerson: 'Md. Rahim',
        phone: '01711111111',
        email: 'rahim@traders.example',
        address: 'Karwan Bazar, Dhaka',
        tradeLicense: 'TRAD/DNCC/123',
        tin: '123456789012',
      })
      .expect(201);
    supplierId = created.body.id;
    expect(created.body).toMatchObject({
      currentBalance: '0.00',
      dueAmount: '0.00',
      advanceAmount: '0.00',
      tradeLicense: 'TRAD/DNCC/123',
    });
    await asA(http().post('/api/v1/suppliers'))
      .send({ name: 'Duplicate', phone: '01711111111' })
      .expect(409);

    const withOpening = await asA(http().post('/api/v1/suppliers'))
      .send({ name: 'Old Supplier', phone: '01722222222', openingBalance: 1000 })
      .expect(201);
    expect(withOpening.body).toMatchObject({ currentBalance: '1000.00', dueAmount: '1000.00' });
    await asA(http().delete(`/api/v1/suppliers/${withOpening.body.id}`)).expect(200);
    await asA(http().post('/api/v1/purchases'))
      .send({
        supplierId: withOpening.body.id,
        branchId: mainBranchId,
        items: [{ productId: oilId, quantity: 1, unitCost: 150 }],
      })
      .expect(422);
    const list = await asA(http().get('/api/v1/suppliers?search=rahim')).expect(200);
    expect(list.body.total).toBe(1);
  });

  it('PO draft -> order -> partial receive: accrual payable + stock + ledger', async () => {
    const draft = await asA(http().post('/api/v1/purchases'))
      .send({
        supplierId,
        branchId: mainBranchId,
        status: 'DRAFT',
        supplierInvoiceNo: 'RT-9981',
        items: [
          { productId: riceId, quantity: 10, unitCost: 400, discountPercent: 10 },
          { productId: oilId, quantity: 10, unitCost: 150 },
        ],
        discountAmount: 100,
        taxRatePercent: 5,
      })
      .expect(201);
    po1Id = draft.body.id;
    po1RiceItemId = draft.body.items.find((i: { productId: string }) => i.productId === riceId).id;
    po1OilItemId = draft.body.items.find((i: { productId: string }) => i.productId === oilId).id;
    expect(draft.body).toMatchObject({
      purchaseNo: 'PO-000001',
      status: 'DRAFT',
      subtotal: '5500.00',
      discountAmount: '500.00',
      taxAmount: '250.00',
      totalAmount: '5250.00',
      receivedValue: '0.00',
      dueAmount: '0.00',
    });
    // Receiving a draft is rejected; order first.
    await asA(http().post(`/api/v1/purchases/${po1Id}/receive`))
      .send({})
      .expect(422);
    const ordered = await asA(http().post(`/api/v1/purchases/${po1Id}/order`))
      .send({})
      .expect(201);
    expect(ordered.body.status).toBe('ORDERED');
    // Editing after order is rejected.
    await asA(http().patch(`/api/v1/purchases/${po1Id}`))
      .send({ note: 'x' })
      .expect(422);

    const partial = await asA(http().post(`/api/v1/purchases/${po1Id}/receive`))
      .send({
        items: [
          { purchaseItemId: po1RiceItemId, quantity: 4 },
          { purchaseItemId: po1OilItemId, quantity: 10 },
        ],
      })
      .expect(201);
    expect(partial.body).toMatchObject({
      status: 'PARTIALLY_RECEIVED',
      receivedValue: '3026.47',
      recognisedValue: '3026.47',
      dueAmount: '3026.47',
      paymentStatus: 'UNPAID',
    });
    expect(await stockOf(riceId)).toBe(14);
    expect(await stockOf(oilId)).toBe(15);
    expect(await supplierBalance()).toBe('3026.47');

    // Over-receiving rolls back.
    await asA(http().post(`/api/v1/purchases/${po1Id}/receive`))
      .send({ items: [{ purchaseItemId: po1RiceItemId, quantity: 7 }] })
      .expect(422);
    expect(await stockOf(riceId)).toBe(14);
  });

  it('partial payment allocation, full receive, return reduces due', async () => {
    const paid = await asA(http().post(`/api/v1/suppliers/${supplierId}/payments`))
      .send({ amount: 2000, method: 'BKASH', reference: 'TRX-P9-1' })
      .expect(201);
    expect(paid.body.allocations).toEqual([
      { purchaseId: po1Id, purchaseNo: 'PO-000001', amount: '2000.00' },
    ]);
    expect(paid.body.supplier.currentBalance).toBe('1026.47');
    expect(paid.body.advanceAmount).toBe('0.00');

    const received = await asA(http().post(`/api/v1/purchases/${po1Id}/receive`))
      .send({})
      .expect(201);
    expect(received.body).toMatchObject({
      status: 'RECEIVED',
      receivedValue: '5250.00',
      paidAmount: '2000.00',
      dueAmount: '3250.00',
      paymentStatus: 'PARTIALLY_PAID',
    });
    expect(await stockOf(riceId)).toBe(20);
    expect(await supplierBalance()).toBe('3250.00');

    const returned = await asA(http().post(`/api/v1/purchases/${po1Id}/returns`))
      .send({
        items: [{ purchaseItemId: po1RiceItemId, quantity: 2 }],
        reason: 'Damaged bags',
      })
      .expect(201);
    expect(returned.body.return).toMatchObject({
      amount: '741.18',
      dueReduced: '741.18',
      refundAmount: '0.00',
    });
    expect(returned.body.purchase).toMatchObject({
      returnedAmount: '741.18',
      recognisedValue: '4508.82',
      dueAmount: '2508.82',
    });
    expect(await stockOf(riceId)).toBe(18);
    expect(await supplierBalance()).toBe('2508.82');
    // Over-return rejected.
    await asA(http().post(`/api/v1/purchases/${po1Id}/returns`))
      .send({ items: [{ purchaseItemId: po1RiceItemId, quantity: 9 }] })
      .expect(422);
  });

  it('direct invoice receiveImmediately + cost price update flag', async () => {
    const direct = await asA(http().post('/api/v1/purchases'))
      .send({
        supplierId,
        branchId: mainBranchId,
        receiveImmediately: true,
        updateCostPrice: true,
        items: [{ productId: oilId, quantity: 4, unitCost: 160 }],
      })
      .expect(201);
    po2Id = direct.body.id;
    expect(direct.body).toMatchObject({
      purchaseNo: 'PO-000002',
      status: 'RECEIVED',
      totalAmount: '640.00',
      receivedValue: '640.00',
      dueAmount: '640.00',
    });
    expect(await stockOf(oilId)).toBe(19);
    expect(await supplierBalance()).toBe('3148.82');
    const products = await asA(http().get('/api/v1/products?search=Soybean')).expect(200);
    expect(products.body.items[0].costPricePoisha).toBe(16000);
  });

  it('oldest-due-first allocation + advance auto-applied on next receive', async () => {
    const paid = await asA(http().post(`/api/v1/suppliers/${supplierId}/payments`))
      .send({ amount: 3000, method: 'BANK', reference: 'BEFTN-1' })
      .expect(201);
    expect(paid.body.allocations).toEqual([
      { purchaseId: po1Id, purchaseNo: 'PO-000001', amount: '2508.82' },
      { purchaseId: po2Id, purchaseNo: 'PO-000002', amount: '491.18' },
    ]);
    expect(await supplierBalance()).toBe('148.82');

    const advance = await asA(http().post(`/api/v1/suppliers/${supplierId}/payments`))
      .send({ amount: 500, method: 'CASH' })
      .expect(201);
    expect(advance.body.allocations).toEqual([
      { purchaseId: po2Id, purchaseNo: 'PO-000002', amount: '148.82' },
    ]);
    expect(advance.body.advanceAmount).toBe('351.18');
    expect(advance.body.supplier).toMatchObject({
      currentBalance: '-351.18',
      advanceAmount: '351.18',
      dueAmount: '0.00',
    });

    const po3 = await asA(http().post('/api/v1/purchases'))
      .send({
        supplierId,
        branchId: mainBranchId,
        items: [{ productId: riceId, quantity: 5, unitCost: 400 }],
      })
      .expect(201);
    po3Id = po3.body.id;
    expect(po3.body.purchaseNo).toBe('PO-000003');
    const received = await asA(http().post(`/api/v1/purchases/${po3Id}/receive`))
      .send({})
      .expect(201);
    // Advance 351.18 allocated automatically against the new due.
    expect(received.body).toMatchObject({
      status: 'RECEIVED',
      receivedValue: '2000.00',
      paidAmount: '351.18',
      dueAmount: '1648.82',
    });
    expect(await supplierBalance()).toBe('1648.82');
    expect(await stockOf(riceId)).toBe(23);
  });

  it('cancel rules + sequence numbers', async () => {
    const po4 = await asA(http().post('/api/v1/purchases'))
      .send({
        supplierId,
        branchId: mainBranchId,
        status: 'DRAFT',
        items: [{ productId: oilId, quantity: 1, unitCost: 160 }],
      })
      .expect(201);
    expect(po4.body.purchaseNo).toBe('PO-000004');
    await asA(http().post(`/api/v1/purchases/${po4.body.id}/order`))
      .send({})
      .expect(201);
    const cancelled = await asA(http().post(`/api/v1/purchases/${po4.body.id}/cancel`))
      .send({})
      .expect(201);
    expect(cancelled.body.status).toBe('CANCELLED');

    const po5 = await asA(http().post('/api/v1/purchases'))
      .send({
        supplierId,
        branchId: mainBranchId,
        receiveImmediately: true,
        items: [{ productId: oilId, quantity: 1, unitCost: 160 }],
      })
      .expect(201);
    expect(po5.body.purchaseNo).toBe('PO-000005');
    await asA(http().post(`/api/v1/purchases/${po5.body.id}/cancel`))
      .send({})
      .expect(422);
    expect(await supplierBalance()).toBe('1808.82');
  });

  it('variant + warehouse receiving, pay in full, return with cash refund', async () => {
    const po6 = await asA(http().post('/api/v1/purchases'))
      .send({
        supplierId,
        warehouseId,
        receiveImmediately: true,
        items: [{ productId: shirtId, variantId, quantity: 6, unitCost: 310 }],
      })
      .expect(201);
    po6Id = po6.body.id;
    po6ItemId = po6.body.items[0].id;
    expect(po6.body).toMatchObject({ purchaseNo: 'PO-000006', dueAmount: '1860.00' });
    const wh = await asA(
      http().get(`/api/v1/inventory/warehouse?warehouseId=${warehouseId}`),
    ).expect(200);
    expect(
      wh.body.items.find(
        (i: { productId: string; variantId: string | null }) =>
          i.productId === shirtId && i.variantId === variantId,
      )?.quantity,
    ).toBe(6);
    expect(await supplierBalance()).toBe('3668.82');

    const paid = await asA(http().post(`/api/v1/purchases/${po6Id}/payments`))
      .send({ amount: 1860, method: 'BANK' })
      .expect(201);
    expect(paid.body.purchase).toMatchObject({ dueAmount: '0.00', paymentStatus: 'PAID' });
    expect(await supplierBalance()).toBe('1808.82');

    const returned = await asA(http().post(`/api/v1/purchases/${po6Id}/returns`))
      .send({
        items: [{ purchaseItemId: po6ItemId, quantity: 2 }],
        reason: 'Stitching defect',
        refundMethod: 'CASH',
      })
      .expect(201);
    expect(returned.body.return).toMatchObject({
      amount: '620.00',
      dueReduced: '0.00',
      refundAmount: '620.00',
      advanceCredit: '0.00',
    });
    expect(returned.body.purchase).toMatchObject({
      recognisedValue: '1240.00',
      paidAmount: '1240.00',
      dueAmount: '0.00',
    });
    // Refund received back: payable unchanged overall.
    expect(await supplierBalance()).toBe('1808.82');
    const whAfter = await asA(
      http().get(`/api/v1/inventory/warehouse?warehouseId=${warehouseId}`),
    ).expect(200);
    expect(
      whAfter.body.items.find(
        (i: { productId: string; variantId: string | null }) =>
          i.productId === shirtId && i.variantId === variantId,
      )?.quantity,
    ).toBe(4);
    const payments = await asA(http().get(`/api/v1/suppliers/${supplierId}/payments`)).expect(200);
    expect(
      payments.body.items.some(
        (p: { direction: string; amount: string }) => p.direction === 'IN' && p.amount === '620.00',
      ),
    ).toBe(true);
  });

  it('reports: summary, by-supplier, by-product, payable aging (backdated PO)', async () => {
    const po7 = await asA(http().post('/api/v1/purchases'))
      .send({
        supplierId,
        branchId: mainBranchId,
        receiveImmediately: true,
        purchasedAt: dhakaDate(-45),
        items: [{ productId: oilId, quantity: 2, unitCost: 160 }],
      })
      .expect(201);
    expect(po7.body.purchaseNo).toBe('PO-000007');
    expect(await supplierBalance()).toBe('2128.82');

    const report = await asA(
      http().get(`/api/v1/purchases/reports/summary?from=${dhakaDate(-60)}&to=${dhakaDate(0)}`),
    ).expect(200);
    expect(report.body.summary).toMatchObject({
      orders: 6,
      purchasedValue: '8868.82',
      paidAmount: '6740.00',
      returnsValue: '1361.18',
      returnsCount: 2,
      totalPayable: '3128.82', // + archived Old Supplier opening 1000
      totalAdvance: '0.00',
    });
    expect(report.body.bySupplier[0]).toMatchObject({
      supplierId,
      purchasedValue: '8868.82',
      currentBalance: '2128.82',
    });
    expect(report.body.byProduct[0]).toMatchObject({
      productId: riceId,
      quantity: 13,
      value: '5200.00',
    });
    const aging = Object.fromEntries(
      report.body.aging.map((b: { bucket: string; amount: string }) => [b.bucket, b.amount]),
    );
    expect(aging['current']).toBe('1808.82');
    expect(aging['31-60']).toBe('320.00');
  });

  it('dashboard profit is not double-counted by purchases (COGS only)', async () => {
    const sale = await asA(http().post('/api/v1/sales'))
      .set('Idempotency-Key', `p9-sale-${stamp}`)
      .send({
        branchId: mainBranchId,
        items: [{ productId: riceId, quantity: 1 }],
        payments: [{ method: 'CASH', amount: 480 }],
      })
      .expect(201);
    expect(sale.body.totalAmount).toBe('480.00');
    const summary = await asA(http().get('/api/v1/dashboard/summary?preset=today')).expect(200);
    expect(summary.body.metrics).toMatchObject({
      totalSales: '480.00',
      totalRevenue: '480.00',
      totalExpenses: '0.00',
      cogs: '420.00',
      netProfit: '60.00',
      totalOrders: 1,
    });
  });

  it('cashier denied + cross-tenant isolation', async () => {
    const asCashier = (r: request.Test) => r.set(auth(cashierToken));
    await asCashier(http().post('/api/v1/suppliers')).send({ name: 'Nope' }).expect(403);
    await asCashier(http().post('/api/v1/purchases'))
      .send({
        supplierId,
        branchId: mainBranchId,
        items: [{ productId: oilId, quantity: 1, unitCost: 160 }],
      })
      .expect(403);
    await asCashier(http().post(`/api/v1/suppliers/${supplierId}/payments`))
      .send({ amount: 100 })
      .expect(403);
    await asCashier(http().post(`/api/v1/purchases/${po3Id}/receive`))
      .send({})
      .expect(403);
    await asCashier(http().get('/api/v1/suppliers')).expect(403);

    await asB(http().get(`/api/v1/suppliers/${supplierId}`)).expect(404);
    await asB(http().get(`/api/v1/purchases/${po1Id}`)).expect(404);
    await asB(http().post(`/api/v1/suppliers/${supplierId}/payments`))
      .send({ amount: 100 })
      .expect(404);
    await asB(http().post(`/api/v1/purchases/${po1Id}/receive`))
      .send({})
      .expect(404);
    const listB = await asB(http().get('/api/v1/purchases')).expect(200);
    expect(listB.body.total).toBe(0);
    const reportB = await asB(http().get('/api/v1/purchases/reports/summary')).expect(200);
    expect(reportB.body.summary).toMatchObject({ orders: 0, purchasedValue: '0.00' });
  });
});
