/**
 * Phase 13 integration: notification center + scheduled checks (dedupe,
 * preferences, event hooks, email honesty) and real DB-backed reports
 * (daily/monthly/yearly buckets, P&L reconciliation, stock movement,
 * customer/supplier/employee, CSV BOM + PDF magic, branch + cross-tenant
 * isolation, permission deny). Skipped in CI (no root .env).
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
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m?.[1] && m[2] !== undefined && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}
// Email honesty test needs SMTP definitely unconfigured.
delete process.env.SMTP_HOST;
const describeLocal = hasLocalEnv && process.env.DATABASE_URL ? describe : describe.skip;

const DHAKA_MS = 6 * 60 * 60 * 1000;
const dhakaToday = () => new Date(Date.now() + DHAKA_MS).toISOString().slice(0, 10);
const addDays = (date: string, days: number) => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
};
/** UTC instant at Dhaka noon on a Dhaka date (safely inside the day). */
const dhakaNoonUtc = (date: string) => new Date(`${date}T06:00:00.000Z`);

describeLocal('Phase 13 notifications + reporting (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const tenantIds: string[] = [];
  const emails: string[] = [];
  const today = dhakaToday();
  const http = () => request(app.getHttpServer());
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

  let tokenA = '';
  let tokenB = '';
  let tenantA = '';
  let userA = '';
  let mainBranchId = '';
  let secondBranchId = '';
  let branchBId = '';
  let customerId = '';
  let supplierId = '';
  let employeeId = '';
  let cashierToken = '';

  async function register(key: string, category: string) {
    const email = `p13-${key}-${stamp}@test.example`;
    emails.push(email);
    const reg = await http()
      .post('/api/v1/auth/register')
      .send({
        shopName: `P13 ${key} ${stamp}`,
        businessTypeCode: category,
        ownerName: 'Owner',
        email,
        password: 'password123',
      })
      .expect(201);
    tenantIds.push(reg.body.tenant.id);
    return { token: reg.body.accessToken as string, tenantId: reg.body.tenant.id as string, userId: reg.body.user.id as string };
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

    const a = await register('a', 'PHARMACY');
    const b = await register('b', 'GROCERY');
    tokenA = a.token;
    tenantA = a.tenantId;
    userA = a.userId;
    tokenB = b.token;

    const branchesA = await http().get('/api/v1/branches').set(auth(tokenA)).expect(200);
    mainBranchId = branchesA.body[0].id;
    const second = await http()
      .post('/api/v1/branches')
      .set(auth(tokenA))
      .send({ name: 'Second', code: 'SECOND' })
      .expect(201);
    secondBranchId = second.body.id;
    const branchesB = await http().get('/api/v1/branches').set(auth(tokenB)).expect(200);
    branchBId = branchesB.body[0].id;

    const { prisma } = await import('@shopmaster/db');
    const unit =
      (await prisma.unit.findFirst({ where: { tenantId: tenantA } })) ??
      (await prisma.unit.create({
        data: { tenantId: tenantA, name: 'Piece', shortCode: 'pc' },
      }));
    const membership = await prisma.membership.findFirstOrThrow({
      where: { tenantId: tenantA, userId: userA },
    });

    const p1 = await prisma.product.create({
      data: {
        tenantId: tenantA,
        unitId: unit.id,
        name: 'P13 Medicine',
        sku: `P13-MED-${stamp}`,
        costPricePoisha: 4000,
        salePricePoisha: 10000,
        reorderLevel: 5,
        trackBatchExpiry: true,
      },
    });
    const p2 = await prisma.product.create({
      data: {
        tenantId: tenantA,
        unitId: unit.id,
        name: 'P13 Syrup',
        sku: `P13-SYR-${stamp}`,
        costPricePoisha: 2000,
        salePricePoisha: 5000,
      },
    });
    await prisma.branchStock.createMany({
      data: [
        { tenantId: tenantA, branchId: mainBranchId, productId: p1.id, quantity: 2 },
        { tenantId: tenantA, branchId: secondBranchId, productId: p1.id, quantity: 50 },
        { tenantId: tenantA, branchId: mainBranchId, productId: p2.id, quantity: 100 },
      ],
    });
    // Expired batch + expiring-soon batch for the expiry check.
    await prisma.stockBatch.createMany({
      data: [
        {
          tenantId: tenantA,
          productId: p1.id,
          branchId: mainBranchId,
          batchNo: 'OLD-1',
          quantity: 3,
          expiryDate: dhakaNoonUtc(addDays(today, -2)),
          costPrice: '40.00',
        },
        {
          tenantId: tenantA,
          productId: p1.id,
          branchId: mainBranchId,
          batchNo: 'SOON-1',
          quantity: 4,
          expiryDate: dhakaNoonUtc(addDays(today, 5)),
          costPrice: '40.00',
        },
      ],
    });

    const customer = await prisma.customer.create({
      data: { tenantId: tenantA, name: 'P13 Due Customer', currentBalance: '500.00' },
    });
    customerId = customer.id;
    const supplier = await prisma.supplier.create({
      data: { tenantId: tenantA, name: 'P13 Supplier', currentBalance: '800.00' },
    });
    supplierId = supplier.id;

    const sale = async (
      invoiceNo: string,
      daysAgo: number,
      branchId: string,
      total: string,
      paid: string,
      due: string,
      productId: string,
      qty: number,
      unitPrice: string,
      costTotalPoisha: number,
      withCustomer = false,
    ) => {
      const s = await prisma.sale.create({
        data: {
          tenantId: tenantA,
          branchId,
          customerId: withCustomer ? customerId : null,
          cashierMembershipId: membership.id,
          invoiceNo,
          status: 'COMPLETED',
          subtotal: total,
          totalAmount: total,
          paidAmount: paid,
          dueAmount: due,
          soldAt: dhakaNoonUtc(addDays(today, -daysAgo)),
        },
      });
      await prisma.saleItem.create({
        data: {
          tenantId: tenantA,
          saleId: s.id,
          productId,
          productName: 'seed',
          quantity: qty,
          unitPrice,
          costPrice: '0.00',
          costTotalPoisha,
          lineTotal: total,
        },
      });
      return s;
    };
    await sale(`P13-OLD-${stamp}`, 400, mainBranchId, '1000.00', '1000.00', '0.00', p1.id, 10, '100.00', 40000);
    await sale(`P13-DUE-${stamp}`, 40, mainBranchId, '500.00', '0.00', '500.00', p2.id, 10, '50.00', 20000, true);
    await sale(`P13-MID-${stamp}`, 10, secondBranchId, '300.00', '300.00', '0.00', p2.id, 6, '50.00', 12000);
    await sale(`P13-TODAY-${stamp}`, 0, mainBranchId, '200.00', '200.00', '0.00', p1.id, 2, '100.00', 8000);

    await prisma.purchase.create({
      data: {
        tenantId: tenantA,
        branchId: mainBranchId,
        supplierId,
        purchaseNo: `P13-PO-${stamp}`,
        status: 'RECEIVED',
        subtotal: '800.00',
        totalAmount: '800.00',
        receivedValue: '800.00',
        paidAmount: '0.00',
        dueAmount: '800.00',
        purchasedAt: dhakaNoonUtc(addDays(today, -40)),
      },
    });

    const category = await prisma.expenseCategory.create({
      data: { tenantId: tenantA, name: `P13 Rent ${stamp}` },
    });
    await prisma.expense.create({
      data: {
        tenantId: tenantA,
        branchId: mainBranchId,
        categoryId: category.id,
        title: 'P13 rent',
        amount: '50.00',
        expenseDate: dhakaNoonUtc(addDays(today, -1)),
        status: 'POSTED',
      },
    });

    // Stock movements inside last 30 days: in 10 (value 400), out 2 (value 80).
    await prisma.stockMovement.createMany({
      data: [
        {
          tenantId: tenantA,
          branchId: mainBranchId,
          productId: p1.id,
          type: 'PURCHASE',
          quantityDelta: 10,
          balanceAfter: 12,
          createdByMembershipId: membership.id,
          createdAt: dhakaNoonUtc(addDays(today, -3)),
        },
        {
          tenantId: tenantA,
          branchId: mainBranchId,
          productId: p1.id,
          type: 'SALE',
          quantityDelta: -2,
          balanceAfter: 10,
          createdByMembershipId: membership.id,
          createdAt: dhakaNoonUtc(addDays(today, -1)),
        },
      ],
    });

    const employee = await prisma.employee.create({
      data: {
        tenantId: tenantA,
        branchId: mainBranchId,
        membershipId: membership.id,
        userId: userA,
        name: 'P13 Employee',
        designation: 'Manager',
        salary: '30000.00',
      },
    });
    employeeId = employee.id;
    await prisma.attendance.createMany({
      data: [
        {
          tenantId: tenantA,
          employeeId,
          date: new Date(`${addDays(today, -1)}T00:00:00.000Z`),
          status: 'ABSENT',
        },
        {
          tenantId: tenantA,
          employeeId,
          date: new Date(`${today}T00:00:00.000Z`),
          status: 'PRESENT',
        },
      ],
    });
    await prisma.salaryPayment.createMany({
      data: [
        {
          tenantId: tenantA,
          employeeId,
          periodMonth: today.slice(0, 7),
          type: 'SALARY',
          amount: '1000.00',
          status: 'POSTED',
          paidAt: dhakaNoonUtc(today),
        },
        {
          tenantId: tenantA,
          employeeId,
          periodMonth: today.slice(0, 7),
          type: 'DEDUCTION',
          amount: '100.00',
          status: 'POSTED',
          paidAt: dhakaNoonUtc(today),
        },
      ],
    });

    // Subscription ending in 3 days -> SUBSCRIPTION_EXPIRY check fires.
    const sub = await prisma.subscription.findFirstOrThrow({
      where: { tenantId: tenantA },
      orderBy: { createdAt: 'desc' },
    });
    await prisma.subscription.update({
      where: { id: sub.id },
      data: {
        status: 'ACTIVE',
        currentPeriodEnd: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000),
        trialEndsAt: null,
      },
    });
  }, 120_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: emails } } });
    await app.close();
  }, 60_000);

  // ------------------------------------------------------------- reports
  it('sales daily buckets + previous-period comparison reconcile', async () => {
    const from = addDays(today, -6);
    const res = await http()
      .get(`/api/v1/reports/sales?preset=custom&from=${from}&to=${today}&granularity=daily`)
      .set(auth(tokenA))
      .expect(200);
    expect(res.body.rows).toHaveLength(8); // 7 days + TOTAL
    expect(res.body.summary).toMatchObject({
      totalSales: '200.00',
      totalRevenue: '200.00',
      totalOrders: 1,
      totalCogs: '80.00',
      grossProfit: '120.00',
      previousRevenue: '300.00',
    });
    const todayRow = res.body.rows.find((r: any) => r.period === today);
    expect(todayRow).toMatchObject({ revenue: '200.00', orders: 1 });
    // Dashboard today agrees with the report's today bucket.
    const dash = await http()
      .get('/api/v1/dashboard/summary?preset=today')
      .set(auth(tokenA))
      .expect(200);
    expect(dash.body.metrics.totalRevenue).toBe(todayRow.revenue);
    expect(dash.body.metrics.totalOrders).toBe(todayRow.orders);
  });

  it('sales monthly (12m default) and yearly buckets sum all seeded sales', async () => {
    const monthly = await http()
      .get('/api/v1/reports/sales?granularity=monthly')
      .set(auth(tokenA))
      .expect(200);
    expect(monthly.body.rows.length).toBeGreaterThanOrEqual(12);
    // 400-day-old sale is outside the last-12-months default window.
    expect(monthly.body.summary.totalRevenue).toBe('1000.00');
    expect(monthly.body.summary.totalOrders).toBe(3);

    const from = `${Number(today.slice(0, 4)) - 2}-01-01`;
    const yearly = await http()
      .get(`/api/v1/reports/sales?preset=custom&from=${from}&to=${today}&granularity=yearly`)
      .set(auth(tokenA))
      .expect(200);
    expect(yearly.body.summary).toMatchObject({
      totalRevenue: '2000.00',
      totalOrders: 4,
      totalCogs: '800.00',
      grossProfit: '1200.00',
    });
    const total = yearly.body.rows[yearly.body.rows.length - 1];
    expect(total).toMatchObject({ period: 'TOTAL', revenue: '2000.00' });
  });

  it('branch filter scopes sales; cross-tenant branch is rejected', async () => {
    const second = await http()
      .get(`/api/v1/reports/sales?preset=last30&branchId=${secondBranchId}`)
      .set(auth(tokenA))
      .expect(200);
    expect(second.body.summary).toMatchObject({ totalRevenue: '300.00', totalOrders: 1 });
    expect(second.body.range.branchId).toBe(secondBranchId);

    await http()
      .get(`/api/v1/reports/sales?preset=last30&branchId=${branchBId}`)
      .set(auth(tokenA))
      .expect(404);
    // Tenant B sees none of A's sales.
    const bSales = await http()
      .get('/api/v1/reports/sales?preset=last30')
      .set(auth(tokenB))
      .expect(200);
    expect(bSales.body.summary.totalRevenue).toBe('0.00');
  });

  it('profit-loss report reuses accounting math (revenue 500, expense 50, net 250)', async () => {
    const res = await http()
      .get('/api/v1/reports/profit-loss?preset=last30')
      .set(auth(tokenA))
      .expect(200);
    expect(res.body.summary).toMatchObject({
      revenue: '500.00',
      grossProfit: '300.00',
      totalExpenses: '50.00',
      netProfit: '250.00',
    });
    const accounting = await http()
      .get(`/api/v1/accounting/profit-loss?from=${addDays(today, -29)}&to=${today}`)
      .set(auth(tokenA))
      .expect(200);
    expect(res.body.summary.netProfit).toBe(accounting.body.current.netProfit);
    expect(res.body.summary.revenue).toBe(accounting.body.current.revenue);
  });

  it('inventory valuation + stock movement in/out value', async () => {
    const valuation = await http()
      .get('/api/v1/reports/inventory-valuation')
      .set(auth(tokenA))
      .expect(200);
    // P1: 52 units (2+50) cost 40 retail 100; P2: 100 units cost 20 retail 50.
    expect(valuation.body.summary).toMatchObject({
      totalUnits: 152,
      totalCost: '4080.00',
      totalRetail: '10200.00',
    });

    const movement = await http()
      .get('/api/v1/reports/stock-movement?preset=last30')
      .set(auth(tokenA))
      .expect(200);
    expect(movement.body.summary).toMatchObject({
      movements: 2,
      inQuantity: 10,
      outQuantity: 2,
      netQuantity: 8,
      inValueAtCost: '400.00',
      outValueAtCost: '80.00',
    });
    expect(movement.body.extra.byType).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'PURCHASE', netQuantity: 10 }),
        expect.objectContaining({ type: 'SALE', netQuantity: -2 }),
      ]),
    );
    expect(movement.body.extra.topMovedProducts[0]).toMatchObject({
      name: 'P13 Medicine',
      inQty: 10,
      outQty: 2,
      value: '480.00',
    });
  });

  it('customer / supplier / purchase / employee report math', async () => {
    const customers = await http()
      .get('/api/v1/reports/customers?preset=custom&from=' + addDays(today, -60) + '&to=' + today)
      .set(auth(tokenA))
      .expect(200);
    const dueRow = customers.body.rows.find((r: any) => r.customer === 'P13 Due Customer');
    expect(dueRow).toMatchObject({ orders: 1, purchased: '500.00', currentDue: '500.00' });
    expect(customers.body.summary.totalReceivable).toBe('500.00');

    const suppliers = await http()
      .get('/api/v1/reports/suppliers?preset=custom&from=' + addDays(today, -60) + '&to=' + today)
      .set(auth(tokenA))
      .expect(200);
    expect(suppliers.body.summary.totalPayable).toBe('800.00');
    expect(suppliers.body.rows[0]).toMatchObject({
      supplier: 'P13 Supplier',
      purchasedValue: '800.00',
      currentBalance: '800.00',
    });

    const purchases = await http()
      .get('/api/v1/reports/purchases?preset=custom&from=' + addDays(today, -60) + '&to=' + today)
      .set(auth(tokenA))
      .expect(200);
    expect(purchases.body.summary.purchasedValue).toBe('800.00');

    const employees = await http()
      .get('/api/v1/reports/employees?preset=last30')
      .set(auth(tokenA))
      .expect(200);
    const row = employees.body.rows.find((r: any) => r.employee === 'P13 Employee');
    expect(row).toMatchObject({
      present: 1,
      absent: 1,
      salaryPaid: '1000.00',
      deductions: '100.00',
    });
    // Cashier sales in last30: 300 + 200 across both branches.
    expect(row.salesOrders).toBe(2);
    expect(row.salesValue).toBe('500.00');
    expect(employees.body.summary.totalSalaryPaid).toBe('1000.00');
  });

  it('CSV export has UTF-8 BOM, headers, rows and filename; PDF is a real PDF', async () => {
    const csv = await http()
      .get('/api/v1/reports/sales?preset=last30&format=csv')
      .set(auth(tokenA))
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['content-disposition']).toContain('sales-');
    expect(csv.headers['content-disposition']).toContain('.csv');
    const body = csv.body as Buffer;
    expect([...body.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = body.toString('utf8');
    expect(text).toContain('Period,Sales (Tk),Revenue (Tk),Orders,COGS (Tk),Gross profit (Tk)');
    expect(text).toContain('TOTAL,500.00,500.00,2,200.00,300.00');

    const pdf = await http()
      .get('/api/v1/reports/profit-loss?preset=last30&format=pdf')
      .set(auth(tokenA))
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect(pdf.headers['content-disposition']).toContain('.pdf');
    const pdfBody = pdf.body as Buffer;
    expect(pdfBody.subarray(0, 4).toString('latin1')).toBe('%PDF');
    expect(pdfBody.length).toBeGreaterThan(1000);
  });

  it('cashier cannot view reports (no report.view)', async () => {
    const roles = await http().get('/api/v1/roles').set(auth(tokenA)).expect(200);
    const cashierRole = roles.body.find((r: any) => r.name === 'CASHIER');
    expect(cashierRole.permissions).not.toContain('report.view');
    const email = `p13-cashier-${stamp}@test.example`;
    emails.push(email);
    const invite = await http()
      .post('/api/v1/members/invitations')
      .set(auth(tokenA))
      .send({ email, roleId: cashierRole.id, branchIds: [mainBranchId] })
      .expect(201);
    const accepted = await http()
      .post('/api/v1/auth/accept-invitation')
      .send({ token: invite.body.devInvitationToken, name: 'P13 Cashier', password: 'password123' })
      .expect(200);
    cashierToken = accepted.body.accessToken;
    await http().get('/api/v1/reports/sales?preset=last30').set(auth(cashierToken)).expect(403);
    await http()
      .get('/api/v1/reports/sales?preset=last30&format=csv')
      .set(auth(cashierToken))
      .expect(403);
  });

  // -------------------------------------------------------- notifications
  it('run-checks creates digests once; second run same day dedupes', async () => {
    const first = await http()
      .post('/api/v1/notifications/run-checks')
      .set(auth(tokenA))
      .send({})
      .expect(200);
    expect(first.body.created).toBeGreaterThanOrEqual(5);
    expect(first.body.byType).toMatchObject({
      LOW_STOCK: expect.any(Number),
      PRODUCT_EXPIRY: expect.any(Number),
      CUSTOMER_DUE: expect.any(Number),
      SUPPLIER_DUE: expect.any(Number),
      SUBSCRIPTION_EXPIRY: expect.any(Number),
    });

    const list = await http()
      .get('/api/v1/notifications?page=1&pageSize=50')
      .set(auth(tokenA))
      .expect(200);
    const types = list.body.items.map((n: any) => n.type);
    for (const t of [
      'LOW_STOCK',
      'PRODUCT_EXPIRY',
      'CUSTOMER_DUE',
      'SUPPLIER_DUE',
      'SUBSCRIPTION_EXPIRY',
      'EMPLOYEE_ACTIVITY', // yesterday absentee + invitation accepted
    ]) {
      expect(types).toContain(t);
    }
    const expiry = list.body.items.find((n: any) => n.type === 'PRODUCT_EXPIRY');
    expect(expiry.severity).toBe('CRITICAL'); // expired batch present
    const customerDue = list.body.items.find((n: any) => n.type === 'CUSTOMER_DUE');
    expect(customerDue.severity).toBe('CRITICAL'); // >30 days aged
    expect(list.body.unreadCount).toBeGreaterThan(0);

    const second = await http()
      .post('/api/v1/notifications/run-checks')
      .set(auth(tokenA))
      .send({})
      .expect(200);
    expect(second.body.created).toBe(0);

    // Filters + mark flows.
    const filtered = await http()
      .get('/api/v1/notifications?type=LOW_STOCK&severity=WARNING&unreadOnly=true')
      .set(auth(tokenA))
      .expect(200);
    expect(filtered.body.items.length).toBeGreaterThanOrEqual(1);
    expect(filtered.body.items.every((n: any) => n.type === 'LOW_STOCK')).toBe(true);
    const target = filtered.body.items[0];
    await http()
      .patch(`/api/v1/notifications/${target.id}/read`)
      .set(auth(tokenA))
      .send({})
      .expect(200);
    const unread = await http()
      .get('/api/v1/notifications/unread-count')
      .set(auth(tokenA))
      .expect(200);
    expect(unread.body.unreadCount).toBe(list.body.unreadCount - 1);
    // Cross-tenant: B cannot mark A's notification, B's list is separate.
    await http()
      .patch(`/api/v1/notifications/${target.id}/read`)
      .set(auth(tokenB))
      .send({})
      .expect(404);
    const listB = await http().get('/api/v1/notifications').set(auth(tokenB)).expect(200);
    expect(listB.body.items.map((n: any) => n.id)).not.toContain(target.id);
  });

  it('preferences: disabling a type suppresses it; email without SMTP never fakes SENT', async () => {
    const prefs = await http()
      .get('/api/v1/notifications/preferences')
      .set(auth(tokenA))
      .expect(200);
    expect(prefs.body.smtpConfigured).toBe(false);
    expect(prefs.body.mine).toHaveLength(7);
    expect(prefs.body.mine.every((p: any) => p.inAppEnabled && !p.emailEnabled)).toBe(true);

    // Owner turns LOW_STOCK off for own user + enables email on CUSTOMER_DUE.
    await http()
      .patch('/api/v1/notifications/preferences')
      .set(auth(tokenA))
      .send({
        scope: 'mine',
        preferences: [
          { type: 'LOW_STOCK', inAppEnabled: false, emailEnabled: false },
          { type: 'CUSTOMER_DUE', inAppEnabled: true, emailEnabled: true },
        ],
      })
      .expect(200);

    // Delete today's digests so checks can recreate; LOW_STOCK must stay gone.
    const { prisma } = await import('@shopmaster/db');
    await prisma.notification.deleteMany({
      where: { tenantId: tenantA, type: { in: ['LOW_STOCK', 'CUSTOMER_DUE'] } },
    });
    const rerun = await http()
      .post('/api/v1/notifications/run-checks')
      .set(auth(tokenA))
      .send({})
      .expect(200);
    expect(rerun.body.byType.LOW_STOCK ?? 0).toBe(0);
    expect(rerun.body.byType.CUSTOMER_DUE).toBeGreaterThanOrEqual(1);

    // No Phase 13 EMAIL rows without SMTP, and nothing anywhere is marked
    // SENT that SMTP did not deliver (legacy auth-email records are FAILED).
    const emailRows = await prisma.notification.count({
      where: {
        tenantId: tenantA,
        channel: 'EMAIL',
        type: {
          in: [
            'LOW_STOCK',
            'PRODUCT_EXPIRY',
            'CUSTOMER_DUE',
            'SUPPLIER_DUE',
            'SUBSCRIPTION_EXPIRY',
            'PAYMENT_RECEIVED',
            'EMPLOYEE_ACTIVITY',
          ],
        },
      },
    });
    expect(emailRows).toBe(0);
    const fakeSent = await prisma.notification.count({
      where: { tenantId: tenantA, channel: 'EMAIL', status: 'SENT' },
    });
    expect(fakeSent).toBe(0);
    const dueRows = await prisma.notification.findMany({
      where: { tenantId: tenantA, type: 'CUSTOMER_DUE' },
    });
    expect(dueRows.length).toBeGreaterThanOrEqual(1);
    expect(dueRows.every((n) => n.channel === 'IN_APP' && n.status !== 'SENT')).toBe(true);

    // Restore preference for later tests.
    await http()
      .patch('/api/v1/notifications/preferences')
      .set(auth(tokenA))
      .send({
        scope: 'mine',
        preferences: [{ type: 'LOW_STOCK', inAppEnabled: true, emailEnabled: false }],
      })
      .expect(200);
  });

  it('event notifications: baki collection + salary payment', async () => {
    await http()
      .post(`/api/v1/customers/${customerId}/payments`)
      .set(auth(tokenA))
      .send({ amount: 200, method: 'CASH' })
      .expect(201);
    const payments = await http()
      .get('/api/v1/notifications?type=PAYMENT_RECEIVED&pageSize=50')
      .set(auth(tokenA))
      .expect(200);
    const baki = payments.body.items.find((n: any) => n.title.includes('Baki collected'));
    expect(baki).toBeTruthy();
    expect(baki.entityType).toBe('Customer');
    expect(baki.entityId).toBe(customerId);

    await http()
      .post(`/api/v1/employees/${employeeId}/salary-payments`)
      .set(auth(tokenA))
      .send({ periodMonth: today.slice(0, 7), type: 'BONUS', amount: 250, method: 'CASH' })
      .expect(201);
    const activity = await http()
      .get('/api/v1/notifications?type=EMPLOYEE_ACTIVITY&pageSize=50')
      .set(auth(tokenA))
      .expect(200);
    const salary = activity.body.items.find((n: any) => n.title.includes('paid: Tk 250.00'));
    expect(salary).toBeTruthy();
    expect(salary.entityType).toBe('SalaryPayment');

    const all = await http()
      .post('/api/v1/notifications/read-all')
      .set(auth(tokenA))
      .send({})
      .expect(200);
    expect(all.body.updated).toBeGreaterThan(0);
    const unread = await http()
      .get('/api/v1/notifications/unread-count')
      .set(auth(tokenA))
      .expect(200);
    expect(unread.body.unreadCount).toBe(0);
  });

  it('run-checks is owner/admin only (cashier denied)', async () => {
    expect(cashierToken).toBeTruthy();
    await http()
      .post('/api/v1/notifications/run-checks')
      .set(auth(cashierToken))
      .send({})
      .expect(403);
    await http()
      .patch('/api/v1/notifications/preferences')
      .set(auth(cashierToken))
      .send({
        scope: 'tenant',
        preferences: [{ type: 'LOW_STOCK', inAppEnabled: false, emailEnabled: false }],
      })
      .expect(403);
  });
});
