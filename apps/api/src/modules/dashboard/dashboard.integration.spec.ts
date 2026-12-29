/**
 * Phase 6 integration tests: dashboard analytics + notifications against
 * real local PG. Skipped in CI (no root .env). Sales/payments/expenses are
 * inserted as real rows (no POS service yet) and tenants/users cleaned up.
 *
 * Expected math (today, all branches):
 *   Sale1 main   subtotal 1000 total 950  COGS 560 (2×250 + 1×60)
 *   Sale2 branch2 subtotal 500 total 500  COGS 300 (5×60), 00:30 Dhaka
 *   Cancelled + draft sales of 9999 must be excluded.
 *   Payments IN today: cash 600 + bKash 350 + cash 500 = 1450.
 *   Sale refund OUT cash 100 (sale1) => collected net 1350.
 *   OUT also: bank 200 + unattributed supplier cash 100 (no sale/purchase/
 *   expense link) => Paid out 400 in All AND main-branch views.
 *   Expenses today: rent 300 (main) + utilities 100 (no branch)
 *                   + transport 50 (branch2) = 450.
 *   => sales 1500, revenue 1450, collected 1350 (net), expenses 450,
 *      COGS 860, net profit 1450-860-450 = 140, orders 2.
 * Yesterday: sale 200/200 COGS 100, expense 40 => profit 60, orders 1.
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

/** Dhaka calendar date (YYYY-MM-DD) shifted by `offsetDays` from today. */
function dhakaDate(offsetDays = 0): string {
  const nowDhaka = new Date(Date.now() + 6 * 60 * 60 * 1000);
  nowDhaka.setUTCDate(nowDhaka.getUTCDate() + offsetDays);
  return nowDhaka.toISOString().slice(0, 10);
}

/** UTC instant for a Dhaka wall-clock time on a Dhaka date. */
function dhakaInstant(date: string, hour: number, minute = 0): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!, hour - 6, minute));
}

describeLocal('Phase 6 dashboard analytics (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const ownerA = { email: `p6-owner-a-${stamp}@test.example`, password: 'password-a-123' };
  const ownerB = { email: `p6-owner-b-${stamp}@test.example`, password: 'password-b-123' };
  const cashier = { email: `p6-cashier-${stamp}@test.example`, password: 'password-c-123' };
  const employee = { email: `p6-employee-${stamp}@test.example`, password: 'password-e-123' };
  const noDash = { email: `p6-nodash-${stamp}@test.example`, password: ownerA.password };
  const createdTenantIds: string[] = [];
  const createdEmails = [ownerA.email, ownerB.email, cashier.email, employee.email, noDash.email];

  let tokenA = '';
  let tokenB = '';
  let tenantA = '';
  let ownerAUserId = '';
  let mainBranchId = '';
  let secondBranchId = '';
  let product1Id = '';
  let product2Id = '';

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const today = dhakaDate(0);
  const yesterday = dhakaDate(-1);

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
        shopName: `P6 Grocery ${stamp}`,
        businessTypeCode: 'GROCERY',
        ownerName: 'Owner A',
        email: ownerA.email,
        password: ownerA.password,
      })
      .expect(201);
    tokenA = regA.body.accessToken;
    tenantA = regA.body.tenant.id;
    ownerAUserId = regA.body.user.id;
    createdTenantIds.push(tenantA);

    const regB = await http()
      .post('/api/v1/auth/register')
      .send({
        shopName: `P6 Other ${stamp}`,
        businessTypeCode: 'PHARMACY',
        ownerName: 'Owner B',
        email: ownerB.email,
        password: ownerB.password,
      })
      .expect(201);
    tokenB = regB.body.accessToken;
    createdTenantIds.push(regB.body.tenant.id);

    const me = await http().get('/api/v1/auth/me').set(auth(tokenA)).expect(200);
    mainBranchId = me.body.branches[0].id;
    const branch2 = await http()
      .post('/api/v1/branches')
      .set(auth(tokenA))
      .send({ name: 'Uttara', code: 'UTTARA' })
      .expect(201);
    secondBranchId = branch2.body.id;

    const units = await http().get('/api/v1/units').set(auth(tokenA)).expect(200);
    const unitId = units.body[0].id;
    const p1 = await http()
      .post('/api/v1/products')
      .set(auth(tokenA))
      .send({
        name: 'Rice 5kg',
        unitId,
        costPricePoisha: 25000,
        salePricePoisha: 45000,
        reorderLevel: 5,
        branchId: mainBranchId,
        openingQuantity: 3,
      })
      .expect(201);
    product1Id = p1.body.id;
    const p2 = await http()
      .post('/api/v1/products')
      .set(auth(tokenA))
      .send({
        name: 'Soybean Oil 1L',
        unitId,
        costPricePoisha: 6000,
        salePricePoisha: 10000,
        reorderLevel: 5,
        branchId: mainBranchId,
        openingQuantity: 100,
      })
      .expect(201);
    product2Id = p2.body.id;
    // Branch 2 stock above reorder so only Rice@main is low.
    for (const productId of [product1Id, product2Id]) {
      await http()
        .post('/api/v1/inventory/adjustments')
        .set(auth(tokenA))
        .send({ branchId: secondBranchId, productId, quantityDelta: 10, reason: 'Opening transfer' })
        .expect(201);
    }

    const { prisma } = await import('@shopmaster/db');
    const sale1 = await prisma.sale.create({
      data: {
        tenantId: tenantA,
        branchId: mainBranchId,
        invoiceNo: `P6-${stamp}-1`,
        status: 'COMPLETED',
        paymentStatus: 'PAID',
        subtotal: 1000,
        discountAmount: 100,
        taxAmount: 50,
        totalAmount: 950,
        paidAmount: 950,
        soldAt: dhakaInstant(today, 10),
        items: {
          create: [
            {
              tenantId: tenantA,
              productId: product1Id,
              productName: 'Rice 5kg',
              quantity: 2,
              unitPrice: 450,
              costPrice: 250,
              lineTotal: 800,
            },
            {
              tenantId: tenantA,
              productId: product2Id,
              productName: 'Soybean Oil 1L',
              quantity: 1,
              unitPrice: 100,
              costPrice: 60,
              lineTotal: 150,
            },
          ],
        },
      },
    });
    // 00:30 Dhaka today = 18:30 UTC yesterday — must count as TODAY.
    const sale2 = await prisma.sale.create({
      data: {
        tenantId: tenantA,
        branchId: secondBranchId,
        invoiceNo: `P6-${stamp}-2`,
        status: 'COMPLETED',
        paymentStatus: 'PAID',
        subtotal: 500,
        totalAmount: 500,
        paidAmount: 500,
        soldAt: dhakaInstant(today, 0, 30),
        items: {
          create: [
            {
              tenantId: tenantA,
              productId: product2Id,
              productName: 'Soybean Oil 1L',
              quantity: 5,
              unitPrice: 100,
              costPrice: 60,
              lineTotal: 500,
            },
          ],
        },
      },
    });
    await prisma.sale.create({
      data: {
        tenantId: tenantA,
        branchId: mainBranchId,
        invoiceNo: `P6-${stamp}-3`,
        status: 'COMPLETED',
        subtotal: 200,
        totalAmount: 200,
        soldAt: dhakaInstant(yesterday, 12),
        items: {
          create: [
            {
              tenantId: tenantA,
              productId: product1Id,
              productName: 'Rice 5kg',
              quantity: 1,
              unitPrice: 200,
              costPrice: 100,
              lineTotal: 200,
            },
          ],
        },
      },
    });
    for (const status of ['CANCELLED', 'DRAFT'] as const) {
      await prisma.sale.create({
        data: {
          tenantId: tenantA,
          branchId: mainBranchId,
          invoiceNo: `P6-${stamp}-${status}`,
          status,
          subtotal: 9999,
          totalAmount: 9999,
          soldAt: dhakaInstant(today, 11),
        },
      });
    }
    await prisma.payment.createMany({
      data: [
        { tenantId: tenantA, direction: 'IN', method: 'CASH', amount: 600, saleId: sale1.id, paidAt: dhakaInstant(today, 10, 5) },
        { tenantId: tenantA, direction: 'IN', method: 'BKASH', amount: 350, saleId: sale1.id, paidAt: dhakaInstant(today, 10, 6) },
        { tenantId: tenantA, direction: 'IN', method: 'CASH', amount: 500, saleId: sale2.id, paidAt: dhakaInstant(today, 0, 35) },
        { tenantId: tenantA, direction: 'OUT', method: 'BANK', amount: 200, paidAt: dhakaInstant(today, 12) },
        { tenantId: tenantA, direction: 'OUT', method: 'CASH', amount: 100, saleId: sale1.id, paidAt: dhakaInstant(today, 12, 30) },
        { tenantId: tenantA, direction: 'OUT', method: 'CASH', amount: 100, paidAt: dhakaInstant(today, 12, 45) },
        { tenantId: tenantA, direction: 'IN', method: 'CASH', amount: 200, paidAt: dhakaInstant(yesterday, 12, 5) },
      ],
    });
    await prisma.expense.createMany({
      data: [
        { tenantId: tenantA, branchId: mainBranchId, category: 'RENT', title: 'Shop rent', amount: 300, expenseDate: dhakaInstant(today, 9) },
        { tenantId: tenantA, branchId: null, category: 'UTILITIES', title: 'Electricity', amount: 100, expenseDate: dhakaInstant(today, 11) },
        { tenantId: tenantA, branchId: secondBranchId, category: 'TRANSPORT', title: 'Van fare', amount: 50, expenseDate: dhakaInstant(today, 13) },
        { tenantId: tenantA, branchId: mainBranchId, category: 'OTHER', title: 'Tea', amount: 40, expenseDate: dhakaInstant(yesterday, 13) },
      ],
    });
  }, 90_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: createdTenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: createdEmails } } });
    await app.close();
  }, 60_000);

  it('summary today: exact sales/revenue/collected/expenses/profit/orders + deltas', async () => {
    const res = await http().get('/api/v1/dashboard/summary?preset=today').set(auth(tokenA)).expect(200);
    expect(res.body.range).toMatchObject({ preset: 'today', from: today, to: today, timezone: 'Asia/Dhaka' });
    expect(res.body.metrics).toEqual({
      totalSales: '1500.00',
      totalRevenue: '1450.00',
      collectedAmount: '1350.00',
      totalExpenses: '450.00',
      cogs: '860.00',
      netProfit: '140.00',
      totalOrders: 2,
      totalProducts: 2,
      lowStockCount: 1,
    });
    expect(res.body.deltas.totalSales).toBe(650);
    expect(res.body.deltas.totalOrders).toBe(100);
    expect(res.body.deltas.netProfit).toBe(133.3);
  });

  it('summary branch filter: main branch only, overhead expense excluded', async () => {
    const res = await http()
      .get(`/api/v1/dashboard/summary?preset=today&branchId=${mainBranchId}`)
      .set(auth(tokenA))
      .expect(200);
    expect(res.body.metrics).toMatchObject({
      totalSales: '1000.00',
      totalRevenue: '950.00',
      collectedAmount: '850.00',
      totalExpenses: '300.00',
      cogs: '560.00',
      netProfit: '90.00',
      totalOrders: 1,
    });
  });

  it("summary branchId=all: aggregates across branches, same as omitting branchId", async () => {
    const res = await http()
      .get('/api/v1/dashboard/summary?preset=today&branchId=all')
      .set(auth(tokenA))
      .expect(200);
    expect(res.body.range.branchId).toBeNull();
    expect(res.body.metrics).toMatchObject({
      totalSales: '1500.00',
      totalRevenue: '1450.00',
      collectedAmount: '1350.00',
      totalExpenses: '450.00',
      totalOrders: 2,
    });
    const low = await http()
      .get('/api/v1/dashboard/low-stock?branchId=all')
      .set(auth(tokenA))
      .expect(200);
    expect(low.body.branchId).toBeNull();
    expect(low.body.count).toBeGreaterThanOrEqual(1);
  });

  it('custom range spans yesterday+today; invalid ranges are 400', async () => {
    const res = await http()
      .get(`/api/v1/dashboard/summary?preset=custom&from=${yesterday}&to=${today}`)
      .set(auth(tokenA))
      .expect(200);
    expect(res.body.metrics.totalSales).toBe('1700.00');
    expect(res.body.metrics.totalOrders).toBe(3);

    await http()
      .get(`/api/v1/dashboard/summary?preset=custom&from=${today}&to=${yesterday}`)
      .set(auth(tokenA))
      .expect(400);
    await http()
      .get('/api/v1/dashboard/summary?preset=custom&from=2024-01-01&to=2026-01-01')
      .set(auth(tokenA))
      .expect(400);
    await http().get('/api/v1/dashboard/summary?preset=custom').set(auth(tokenA)).expect(400);
    await http().get('/api/v1/dashboard/summary?preset=bogus').set(auth(tokenA)).expect(400);
  });

  it('sales analytics: zero-filled last7 with Dhaka-day buckets', async () => {
    const res = await http()
      .get('/api/v1/dashboard/sales-analytics?preset=last7')
      .set(auth(tokenA))
      .expect(200);
    expect(res.body.bucket).toBe('day');
    expect(res.body.points).toHaveLength(7);
    const byDate = new Map(res.body.points.map((p: { date: string }) => [p.date, p]));
    expect(byDate.get(today)).toMatchObject({ salesTotal: '1500.00', orders: 2, expenses: '450.00' });
    expect(byDate.get(yesterday)).toMatchObject({ salesTotal: '200.00', orders: 1, expenses: '40.00' });
    expect(byDate.get(dhakaDate(-3))).toMatchObject({ salesTotal: '0.00', orders: 0, expenses: '0.00' });
    // Preset=today must include the 00:30 Dhaka sale (raw-SQL boundary).
    const todayRes = await http()
      .get('/api/v1/dashboard/sales-analytics?preset=today')
      .set(auth(tokenA))
      .expect(200);
    expect(todayRes.body.points).toHaveLength(1);
    expect(todayRes.body.points[0]).toMatchObject({ date: today, salesTotal: '1500.00', orders: 2 });
  });

  it('top products ordered by quantity with revenue', async () => {
    const res = await http()
      .get('/api/v1/dashboard/top-products?preset=today&limit=5')
      .set(auth(tokenA))
      .expect(200);
    expect(res.body.items.map((i: { productId: string }) => i.productId)).toEqual([
      product2Id,
      product1Id,
    ]);
    expect(res.body.items[0]).toMatchObject({ quantitySold: 6, revenue: '650.00' });
    expect(res.body.items[1]).toMatchObject({ quantitySold: 2, revenue: '800.00' });
  });

  it('payment statistics grouped by method with share and total out', async () => {
    const res = await http()
      .get('/api/v1/dashboard/payment-statistics?preset=today')
      .set(auth(tokenA))
      .expect(200);
    expect(res.body.totalIn).toBe('1350.00'); // net of 100 sale refund
    expect(res.body.totalOut).toBe('400.00');
    expect(res.body.outCount).toBe(3);
    const cash = res.body.items.find((i: { method: string }) => i.method === 'CASH');
    const bkash = res.body.items.find((i: { method: string }) => i.method === 'BKASH');
    const nagad = res.body.items.find((i: { method: string }) => i.method === 'NAGAD');
    expect(cash).toMatchObject({ amount: '1000.00', count: 2, sharePercent: 74.1 });
    expect(bkash).toMatchObject({ amount: '350.00', count: 1, sharePercent: 25.9 });
    expect(nagad).toMatchObject({ amount: '0.00', count: 0, sharePercent: 0 });
  });

  it('paid out: unattributed payments count in main-branch view like All', async () => {
    const main = await http()
      .get(`/api/v1/dashboard/payment-statistics?preset=today&branchId=${mainBranchId}`)
      .set(auth(tokenA))
      .expect(200);
    // Sale1 refund 100 + bank 200 + unattributed supplier 100; branch2
    // sale payment excluded from collected (950 - 100 refund = 850).
    expect(main.body.totalOut).toBe('400.00');
    expect(main.body.outCount).toBe(3);
    expect(main.body.totalIn).toBe('850.00');
  });

  it('recent transactions merged and sorted newest first', async () => {
    const res = await http()
      .get('/api/v1/dashboard/recent-transactions?preset=today&limit=10')
      .set(auth(tokenA))
      .expect(200);
    expect(res.body.items).toHaveLength(10); // limit 10 of 2 sales + 6 payments + 3 expenses
    expect(res.body.items[0]).toMatchObject({ type: 'EXPENSE', amount: '50.00' });
    // Limit 10 drops the oldest (00:30 branch2 sale); next is its payment.
    expect(res.body.items[res.body.items.length - 1]).toMatchObject({
      type: 'PAYMENT_IN',
      amount: '500.00',
    });
    const times = res.body.items.map((i: { at: string }) => i.at);
    expect([...times].sort().reverse()).toEqual(times);
  });

  it('low stock lists only Rice at main branch', async () => {
    const res = await http().get('/api/v1/dashboard/low-stock?limit=10').set(auth(tokenA)).expect(200);
    expect(res.body.count).toBe(1);
    expect(res.body.items[0]).toMatchObject({
      productId: product1Id,
      quantity: 3,
      reorderLevel: 5,
      branch: { id: mainBranchId },
    });
  });

  it('cross-tenant isolation: tenant B sees honest zeros everywhere', async () => {
    const summary = await http()
      .get('/api/v1/dashboard/summary?preset=last30')
      .set(auth(tokenB))
      .expect(200);
    expect(summary.body.metrics).toMatchObject({
      totalSales: '0.00',
      totalRevenue: '0.00',
      totalExpenses: '0.00',
      netProfit: '0.00',
      totalOrders: 0,
      totalProducts: 0,
      lowStockCount: 0,
    });
    expect(summary.body.deltas.totalSales).toBeNull();
    const top = await http().get('/api/v1/dashboard/top-products?preset=last30').set(auth(tokenB)).expect(200);
    expect(top.body.items).toEqual([]);
    const recent = await http()
      .get('/api/v1/dashboard/recent-transactions?preset=last30')
      .set(auth(tokenB))
      .expect(200);
    expect(recent.body.items).toEqual([]);
    // B asking for A's branch: not found in B's tenant (never leaks).
    await http()
      .get(`/api/v1/dashboard/summary?preset=today&branchId=${mainBranchId}`)
      .set(auth(tokenB))
      .expect(404);
  });

  it('cashier + employee can view dashboard; branch assignment enforced', async () => {
    const roles = await http().get('/api/v1/roles').set(auth(tokenA)).expect(200);
    const inviteAndAccept = async (email: string, password: string, roleName: string, branchIds?: string[]) => {
      const role = roles.body.find((r: { name: string }) => r.name === roleName);
      const invite = await http()
        .post('/api/v1/members/invitations')
        .set(auth(tokenA))
        .send({ email, roleId: role.id, branchIds })
        .expect(201);
      const accepted = await http()
        .post('/api/v1/auth/accept-invitation')
        .send({ token: invite.body.devInvitationToken, name: roleName, password })
        .expect(200);
      return accepted.body.accessToken as string;
    };
    const cashierToken = await inviteAndAccept(cashier.email, cashier.password, 'CASHIER', [mainBranchId]);
    const ok = await http()
      .get(`/api/v1/dashboard/summary?preset=today&branchId=${mainBranchId}`)
      .set(auth(cashierToken))
      .expect(200);
    expect(ok.body.metrics.totalSales).toBe('1000.00');
    await http()
      .get(`/api/v1/dashboard/summary?preset=today&branchId=${secondBranchId}`)
      .set(auth(cashierToken))
      .expect(403);

    const employeeToken = await inviteAndAccept(employee.email, employee.password, 'EMPLOYEE');
    await http().get('/api/v1/dashboard/summary?preset=today').set(auth(employeeToken)).expect(200);
  });

  it('role without dashboard.view is denied (403)', async () => {
    const { prisma } = await import('@shopmaster/db');
    const owner = await prisma.user.findUniqueOrThrow({ where: { email: ownerA.email } });
    const role = await prisma.role.create({
      data: { tenantId: tenantA, name: 'NODASH', slug: `nodash-${stamp}`, isSystem: false },
    });
    const user = await prisma.user.create({
      data: { email: noDash.email, fullName: 'No Dash', passwordHash: owner.passwordHash },
    });
    await prisma.membership.create({
      data: { tenantId: tenantA, userId: user.id, roleId: role.id },
    });
    const login = await http().post('/api/v1/auth/login').send(noDash).expect(200);
    expect(login.body.permissions).not.toContain('dashboard.view');
    await http()
      .get('/api/v1/dashboard/summary?preset=today')
      .set(auth(login.body.accessToken))
      .expect(403);
    await http().get('/api/v1/notifications').set(auth(login.body.accessToken)).expect(403);
  });

  it('notifications: scope, unread count, mark read/all, isolation, low-stock event', async () => {
    const { prisma } = await import('@shopmaster/db');
    // Phase 13 event notifications (e.g. invitation accepted) may already
    // exist for the owner; assertions are relative to this baseline.
    const baseline = await http().get('/api/v1/notifications').set(auth(tokenA)).expect(200);
    const mine = await prisma.notification.create({
      data: { tenantId: tenantA, userId: ownerAUserId, type: 'TEST', title: 'For owner A' },
    });
    await prisma.notification.create({
      data: { tenantId: tenantA, userId: null, type: 'TEST', title: 'Tenant wide' },
    });
    const otherUser = await prisma.user.findUniqueOrThrow({ where: { email: ownerB.email } });
    await prisma.notification.create({
      data: { tenantId: tenantA, userId: otherUser.id, type: 'TEST', title: 'For someone else' },
    });

    const list = await http().get('/api/v1/notifications').set(auth(tokenA)).expect(200);
    expect(list.body.total).toBe(baseline.body.total + 2);
    expect(list.body.unreadCount).toBe(baseline.body.unreadCount + 2);
    expect(list.body.items.map((n: { title: string }) => n.title)).not.toContain('For someone else');

    const count = await http().get('/api/v1/notifications/unread-count').set(auth(tokenA)).expect(200);
    expect(count.body.unreadCount).toBe(baseline.body.unreadCount + 2);

    // Tenant B cannot mark A's notification read.
    await http().patch(`/api/v1/notifications/${mine.id}/read`).set(auth(tokenB)).expect(404);
    const bList = await http().get('/api/v1/notifications').set(auth(tokenB)).expect(200);
    expect(bList.body.total).toBe(0);

    await http().patch(`/api/v1/notifications/${mine.id}/read`).set(auth(tokenA)).expect(200);
    const afterOne = await http().get('/api/v1/notifications/unread-count').set(auth(tokenA)).expect(200);
    expect(afterOne.body.unreadCount).toBe(baseline.body.unreadCount + 1);

    // Real event: adjusting Oil 100 -> 4 crosses reorder level 5.
    await http()
      .post('/api/v1/inventory/adjustments')
      .set(auth(tokenA))
      .send({ branchId: mainBranchId, productId: product2Id, quantityDelta: -96, reason: 'Bulk sale offline' })
      .expect(201);
    const afterAdjust = await http().get('/api/v1/notifications').set(auth(tokenA)).expect(200);
    const lowStockNote = afterAdjust.body.items.find(
      (n: { type: string }) => n.type === 'LOW_STOCK',
    );
    expect(lowStockNote).toBeTruthy();
    expect(lowStockNote.title).toContain('Soybean Oil');
    // Restore stock so later state stays as documented.
    await http()
      .post('/api/v1/inventory/adjustments')
      .set(auth(tokenA))
      .send({ branchId: mainBranchId, productId: product2Id, quantityDelta: 96, reason: 'Restock' })
      .expect(201);

    const all = await http().post('/api/v1/notifications/read-all').set(auth(tokenA)).expect(200);
    expect(all.body.updated).toBeGreaterThanOrEqual(2);
    const final = await http().get('/api/v1/notifications/unread-count').set(auth(tokenA)).expect(200);
    expect(final.body.unreadCount).toBe(0);
  });
});
