/**
 * Phase 10 integration tests: accounting + CRM + employees against real
 * local PG. Skipped in CI (no root .env). Tenants/users cleaned up.
 *
 * Tenant A exact-money scenario (all movements "today" Dhaka):
 *   settings cashOpeningBalance 1000; bank opening 10000.
 *   Expense rent cash 1500; utility bank 800.50; transport cash 200 VOID.
 *   Income service cash 300; income bank 1000; income cash 50 VOID.
 *   VIP group 10%: sale 2×500=1000 −100 group discount = 900 total,
 *   paid cash 400 + bank 300 + CREDIT due 200 (customer opening baki 200
 *   → balance 400; collect cash 150 → 250). COGS 2×400=800.
 *   Purchase 5×380=1900 received; supplier paid bank 900 → due 1000.
 *   Salary (period 2026-11, paid today): SALARY cash 20000 +
 *   ADVANCE bank 5000 + DEDUCTION 500 (non-cash).
 *   Bank: 10000 −800.50 +1000 +300 −900 −5000 = 4599.50.
 *   Cashbook today: opening 1000, in 300+400+150=850,
 *   out 1500+20000=21500, closing −19650.
 *   P&L today: revenue 900, COGS 800, gross 100,
 *   expenses 1500+800.50+25000=27300.50, other income 1300,
 *   net −25900.50 = dashboard netProfit (−27200.50) + other income.
 *   Financial summary: cash −19650 + bank 4599.50 + AR 950 (250+700)
 *   + inventory 23×400=9200 − AP 1000 = −5900.50.
 *   Payroll 2026-11: monthly 30000, absent 2, half 1 →
 *   expected 27500; cash paid 25000; deductions 500; remaining 2000.
 *   Daily employee 1000/day: present 3 + late 1 + half 1 → 4500.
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

function dhakaToday(): string {
  return new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

describeLocal('Phase 10 accounting + CRM + employees (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const today = dhakaToday();
  const ownerA = { email: `p10-owner-a-${stamp}@test.example`, password: 'password-a-123' };
  const ownerB = { email: `p10-owner-b-${stamp}@test.example`, password: 'password-b-123' };
  const manager = { email: `p10-manager-${stamp}@test.example`, password: 'password-m-123' };
  const cashier = { email: `p10-cashier-${stamp}@test.example`, password: 'password-c-123' };
  const staff = { email: `p10-staff-${stamp}@test.example`, password: 'password-s-123' };
  const createdTenantIds: string[] = [];
  const createdEmails = [ownerA.email, ownerB.email, manager.email, cashier.email, staff.email];

  let tokenA = '';
  let tokenB = '';
  let managerToken = '';
  let cashierToken = '';
  let staffToken = '';
  let staffMembershipId = '';
  let mainBranchId = '';
  let productId = '';
  let bankId = '';
  let customerId = '';
  let supplierId = '';
  let employeeId = '';
  let dailyEmployeeId = '';

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const asA = (r: request.Test) => r.set(auth(tokenA));
  const asB = (r: request.Test) => r.set(auth(tokenB));

  async function invite(email: string, password: string, roleName: string): Promise<string> {
    const roles = await asA(http().get('/api/v1/roles')).expect(200);
    const role = roles.body.find((r: { name: string }) => r.name === roleName);
    const inviteRes = await asA(http().post('/api/v1/members/invitations'))
      .send({ email, roleId: role.id, branchIds: [mainBranchId] })
      .expect(201);
    const accepted = await http()
      .post('/api/v1/auth/accept-invitation')
      .send({ token: inviteRes.body.devInvitationToken, name: roleName, password })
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
        shopName: `P10 Grocery ${stamp}`,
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
        shopName: `P10 Other ${stamp}`,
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

    await asA(http().patch('/api/v1/businesses/current'))
      .send({ settings: { cashOpeningBalance: 1000 } })
      .expect(200);

    const units = await asA(http().get('/api/v1/units')).expect(200);
    const pcsId = units.body.find((u: { shortCode: string }) => u.shortCode === 'pcs').id;
    const product = await asA(http().post('/api/v1/products'))
      .send({
        name: 'P10 Rice',
        unitId: pcsId,
        sku: 'P10-RICE',
        costPricePoisha: 40000,
        salePricePoisha: 50000,
        branchId: mainBranchId,
        openingQuantity: 20,
      })
      .expect(201);
    productId = product.body.id;

    managerToken = await invite(manager.email, manager.password, 'MANAGER');
    cashierToken = await invite(cashier.email, cashier.password, 'CASHIER');
    staffToken = await invite(staff.email, staff.password, 'EMPLOYEE');
    const members = await asA(http().get('/api/v1/members')).expect(200);
    staffMembershipId = members.body.find(
      (m: { user: { email: string } }) => m.user.email === staff.email,
    ).membershipId;
  }, 180_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: createdTenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: createdEmails } } });
    await app.close();
  }, 60_000);

  it('expense categories seeded; custom category + duplicate 409; bank account masked', async () => {
    const cats = await asA(http().get('/api/v1/accounting/expense-categories')).expect(200);
    const names = cats.body.items.map((c: { name: string }) => c.name);
    expect(names).toEqual(
      expect.arrayContaining(['Rent', 'Salary', 'Utility', 'Transport', 'Marketing', 'Maintenance', 'Other']),
    );
    await asA(http().post('/api/v1/accounting/expense-categories'))
      .send({ name: 'Delivery' })
      .expect(201);
    await asA(http().post('/api/v1/accounting/expense-categories'))
      .send({ name: 'delivery' })
      .expect(409);

    const bank = await asA(http().post('/api/v1/accounting/bank-accounts'))
      .send({
        name: 'Main current',
        bankName: 'Islami Bank',
        accountNumber: '20501234567890123',
        branchName: 'Feni',
        openingBalance: 10000,
      })
      .expect(201);
    bankId = bank.body.id;
    expect(bank.body.accountNumberMasked).toBe('••••0123');
    expect(bank.body.accountNumber).toBeUndefined();
    expect(bank.body.currentBalance).toBe('10000.00');
    await asA(http().post('/api/v1/accounting/bank-accounts'))
      .send({ name: 'Dup', bankName: 'Islami Bank', accountNumber: '20501234567890123' })
      .expect(409);
    // Cashier cannot manage bank accounts or expenses.
    await http()
      .post('/api/v1/accounting/bank-accounts')
      .set(auth(cashierToken))
      .send({ name: 'X', bankName: 'Y', accountNumber: '123456' })
      .expect(403);
    await http()
      .post('/api/v1/accounting/expenses')
      .set(auth(cashierToken))
      .send({ title: 'Nope', amount: 10 })
      .expect(403);
  });

  it('expenses + income post/void with bank balance effects', async () => {
    const rent = await asA(http().post('/api/v1/accounting/expenses'))
      .send({ title: 'Shop rent', amount: 1500, category: 'RENT', paymentMethod: 'CASH' })
      .expect(201);
    expect(rent.body.categoryName).toBe('Rent');
    expect(rent.body.status).toBe('POSTED');

    const utility = await asA(http().post('/api/v1/accounting/expenses'))
      .send({
        title: 'Electricity',
        amount: 800.5,
        category: 'UTILITIES',
        paymentMethod: 'BANK',
        bankAccountId: bankId,
      })
      .expect(201);
    expect(utility.body.categoryName).toBe('Utility');

    // bankAccountId without BANK method is rejected.
    await asA(http().post('/api/v1/accounting/expenses'))
      .send({ title: 'Bad', amount: 10, paymentMethod: 'CASH', bankAccountId: bankId })
      .expect(400);

    const transport = await asA(http().post('/api/v1/accounting/expenses'))
      .send({ title: 'Van fare', amount: 200, category: 'TRANSPORT' })
      .expect(201);
    const voided = await asA(http().post(`/api/v1/accounting/expenses/${transport.body.id}/void`))
      .send({ reason: 'entered twice' })
      .expect(201);
    expect(voided.body.status).toBe('VOID');
    await asA(http().post(`/api/v1/accounting/expenses/${transport.body.id}/void`))
      .send({})
      .expect(422);
    await asA(http().patch(`/api/v1/accounting/expenses/${transport.body.id}`))
      .send({ amount: 210 })
      .expect(422);

    await asA(http().post('/api/v1/accounting/income'))
      .send({ source: 'Service charge', amount: 300, method: 'CASH' })
      .expect(201);
    await asA(http().post('/api/v1/accounting/income'))
      .send({ source: 'Scrap sale', amount: 1000, method: 'BANK', bankAccountId: bankId })
      .expect(201);
    const badIncome = await asA(http().post('/api/v1/accounting/income'))
      .send({ source: 'Mistake', amount: 50, method: 'CASH' })
      .expect(201);
    await asA(http().post(`/api/v1/accounting/income/${badIncome.body.id}/void`))
      .send({ reason: 'wrong entry' })
      .expect(201);

    const banks = await asA(http().get('/api/v1/accounting/bank-accounts')).expect(200);
    // 10000 - 800.50 + 1000
    expect(banks.body.items[0].currentBalance).toBe('10199.50');

    const list = await asA(
      http().get(`/api/v1/accounting/expenses?from=${today}&to=${today}`),
    ).expect(200);
    expect(list.body.postedTotal).toBe('2300.50');
    const all = await asA(
      http().get(`/api/v1/accounting/expenses?from=${today}&to=${today}&status=ALL`),
    ).expect(200);
    expect(all.body.total).toBe(3);
  });

  it('CRM group discount auto-applies in POS; baki + collection + ledger reconcile', async () => {
    const group = await asA(http().post('/api/v1/customer-groups'))
      .send({ name: 'VIP', discountPercent: 10 })
      .expect(201);
    await asA(http().post('/api/v1/customer-groups')).send({ name: 'vip' }).expect(409);

    const customer = await asA(http().post('/api/v1/customers'))
      .send({
        name: 'Rahim Uddin',
        phone: '01712345678',
        groupId: group.body.id,
        area: 'Mirpur 10',
        city: 'Dhaka',
        openingBalance: 200,
        creditLimit: 5000,
      })
      .expect(201);
    customerId = customer.body.id;
    expect(customer.body.currentBalance).toBe('200.00');
    expect(customer.body.group.name).toBe('VIP');

    const sale = await asA(http().post('/api/v1/sales'))
      .set('Idempotency-Key', `p10-sale-${stamp}`)
      .send({
        branchId: mainBranchId,
        customerId,
        items: [{ productId, quantity: 2 }],
        payments: [
          { method: 'CASH', amount: 400 },
          { method: 'BANK', amount: 300, bankAccountId: bankId },
          { method: 'CREDIT', amount: 200 },
        ],
      })
      .expect(201);
    expect(sale.body.subtotal).toBe('1000.00');
    expect(sale.body.discountAmount).toBe('100.00'); // group 10%
    expect(sale.body.totalAmount).toBe('900.00');
    expect(sale.body.dueAmount).toBe('200.00');

    const collected = await asA(http().post(`/api/v1/customers/${customerId}/payments`))
      .send({ amount: 150, method: 'CASH' })
      .expect(201);
    expect(collected.body.customer.currentBalance).toBe('250.00');
    expect(collected.body.customer.totals.totalPurchased).toBe('900.00');
    expect(collected.body.customer.totals.totalPaid).toBe('850.00');
    expect(collected.body.customer.totals.orders).toBe(1);

    const ledger = await asA(http().get(`/api/v1/customers/${customerId}/ledger`)).expect(200);
    expect(ledger.body.computedBalance).toBe('250.00');
    expect(ledger.body.currentBalance).toBe('250.00');
    expect(ledger.body.reconciles).toBe(true);
    const types = ledger.body.entries.map((e: { type: string }) => e.type);
    expect(types).toContain('OPENING');
    expect(types).toContain('SALE');
    expect(ledger.body.entries.at(-1).runningBalance).toBe('250.00');

    // Second customer with opening due only (for AR total 950).
    await asA(http().post('/api/v1/customers'))
      .send({ name: 'Opening Due', phone: '01799999999', openingBalance: 700 })
      .expect(201);
    const dueOnly = await asA(http().get('/api/v1/customers?dueOnly=true')).expect(200);
    expect(dueOnly.body.total).toBe(2);
    const byGroup = await asA(http().get(`/api/v1/customers?groupId=${group.body.id}`)).expect(200);
    expect(byGroup.body.total).toBe(1);
  });

  it('purchase + supplier bank payment feeds payables (no P&L double count later)', async () => {
    const supplier = await asA(http().post('/api/v1/suppliers'))
      .send({ name: 'P10 Supplier', phone: '01812345678' })
      .expect(201);
    supplierId = supplier.body.id;
    const po = await asA(http().post('/api/v1/purchases'))
      .send({
        supplierId,
        branchId: mainBranchId,
        receiveImmediately: true,
        items: [{ productId, quantity: 5, unitCost: 380 }],
      })
      .expect(201);
    expect(po.body.totalAmount).toBe('1900.00');
    const paid = await asA(http().post(`/api/v1/suppliers/${supplierId}/payments`))
      .send({ amount: 900, method: 'BANK', bankAccountId: bankId, reference: 'BEFTN-1' })
      .expect(201);
    expect(paid.body.supplier.currentBalance).toBe('1000.00');

    const payables = await asA(http().get('/api/v1/accounting/payables')).expect(200);
    expect(payables.body.totalPayable).toBe('1000.00');
    expect(payables.body.aging[0].amount).toBe('1000.00'); // current bucket

    const receivables = await asA(http().get('/api/v1/accounting/receivables')).expect(200);
    expect(receivables.body.totalReceivable).toBe('950.00');
    expect(receivables.body.customerCount).toBe(2);
  });

  it('employees, attendance, salary entries, payroll math, privacy', async () => {
    const employee = await asA(http().post('/api/v1/employees'))
      .send({
        name: 'Karim Rahman',
        phone: '01612345678',
        designation: 'Sales executive',
        department: 'Sales',
        branchId: mainBranchId,
        membershipId: staffMembershipId,
        nid: '1990123456789',
        salary: 30000,
        salaryType: 'MONTHLY',
        joinedAt: '2026-01-15',
      })
      .expect(201);
    employeeId = employee.body.id;
    expect(employee.body.salary).toBe('30000.00');
    expect(employee.body.nidMasked).toBe('••••6789');
    expect(employee.body.nid).toBeUndefined();
    expect(employee.body.membership.role.name).toBe('EMPLOYEE');

    const daily = await asA(http().post('/api/v1/employees'))
      .send({ name: 'Daily Helper', salary: 1000, salaryType: 'DAILY', branchId: mainBranchId })
      .expect(201);
    dailyEmployeeId = daily.body.id;

    // Privacy: manager sees profiles without salary; cashier denied entirely.
    const managerList = await http()
      .get('/api/v1/employees')
      .set(auth(managerToken))
      .expect(200);
    expect(managerList.body.items.find((e: { id: string }) => e.id === employeeId).salary).toBeNull();
    await http().get('/api/v1/employees').set(auth(cashierToken)).expect(403);
    await http()
      .post(`/api/v1/employees/${employeeId}/salary-payments`)
      .set(auth(managerToken))
      .send({ periodMonth: '2026-11', amount: 100 })
      .expect(403);

    // Attendance Nov 2026: monthly absent 2, half 1; daily P3 L1 H1 A1.
    const mark = async (date: string, entries: { employeeId: string; status: string }[]) => {
      await http()
        .post('/api/v1/attendance/mark')
        .set(auth(managerToken))
        .send({ date, entries })
        .expect(201);
    };
    await mark('2026-11-02', [
      { employeeId, status: 'PRESENT' },
      { employeeId: dailyEmployeeId, status: 'PRESENT' },
    ]);
    await mark('2026-11-03', [
      { employeeId, status: 'ABSENT' },
      { employeeId: dailyEmployeeId, status: 'PRESENT' },
    ]);
    await mark('2026-11-04', [
      { employeeId, status: 'ABSENT' },
      { employeeId: dailyEmployeeId, status: 'PRESENT' },
    ]);
    await mark('2026-11-05', [
      { employeeId, status: 'HALF_DAY' },
      { employeeId: dailyEmployeeId, status: 'HALF_DAY' },
    ]);
    await mark('2026-11-06', [
      { employeeId, status: 'PRESENT' },
      { employeeId: dailyEmployeeId, status: 'LATE' },
    ]);
    await mark('2026-11-07', [{ employeeId: dailyEmployeeId, status: 'ABSENT' }]);

    const monthly = await asA(
      http().get(`/api/v1/employees/${employeeId}/attendance?month=2026-11`),
    ).expect(200);
    expect(monthly.body.counts).toMatchObject({ PRESENT: 2, ABSENT: 2, HALF_DAY: 1 });

    // Self check-in/out for linked staff; checking in someone else denied.
    const checkIn = await http()
      .post('/api/v1/attendance/check-in')
      .set(auth(staffToken))
      .send({})
      .expect(201);
    expect(checkIn.body.status).toBe('PRESENT');
    expect(checkIn.body.checkInAt).toBeTruthy();
    await http()
      .post('/api/v1/attendance/check-in')
      .set(auth(staffToken))
      .send({ employeeId: dailyEmployeeId })
      .expect(403);
    const checkOut = await http()
      .post('/api/v1/attendance/check-out')
      .set(auth(staffToken))
      .send({})
      .expect(201);
    expect(checkOut.body.checkOutAt).toBeTruthy();

    // Salary entries paid today for period 2026-11.
    const salary = await asA(http().post(`/api/v1/employees/${employeeId}/salary-payments`))
      .send({ periodMonth: '2026-11', type: 'SALARY', amount: 20000, method: 'CASH', paidAt: today })
      .expect(201);
    expect(salary.body.expenseId).toBeTruthy();
    expect(salary.body.paymentId).toBeTruthy();
    await asA(http().post(`/api/v1/employees/${employeeId}/salary-payments`))
      .send({
        periodMonth: '2026-11',
        type: 'ADVANCE',
        amount: 5000,
        method: 'BANK',
        bankAccountId: bankId,
        paidAt: today,
      })
      .expect(201);
    const deduction = await asA(http().post(`/api/v1/employees/${employeeId}/salary-payments`))
      .send({ periodMonth: '2026-11', type: 'DEDUCTION', amount: 500, paidAt: today })
      .expect(201);
    expect(deduction.body.expenseId).toBeNull();
    expect(deduction.body.paymentId).toBeNull();

    const payroll = await asA(http().get('/api/v1/employees/payroll?month=2026-11')).expect(200);
    const karim = payroll.body.items.find(
      (i: { employeeId: string }) => i.employeeId === employeeId,
    );
    expect(karim.expectedPayable).toBe('27500.00');
    expect(karim.cashPaid).toBe('25000.00');
    expect(karim.deductions).toBe('500.00');
    expect(karim.remaining).toBe('2000.00');
    const dailyRow = payroll.body.items.find(
      (i: { employeeId: string }) => i.employeeId === dailyEmployeeId,
    );
    expect(dailyRow.expectedPayable).toBe('4500.00');
    expect(payroll.body.totals.expectedPayable).toBe('32000.00');
    expect(payroll.body.totals.remaining).toBe('6500.00');

    // Own view: staff sees own salary + history.
    const me = await http().get('/api/v1/employees/me').set(auth(staffToken)).expect(200);
    expect(me.body.employee.salary).toBe('30000.00');
    expect(me.body.salaryHistory.length).toBe(3);
  });

  it('cashbook, bank ledger, P&L reconciliation, financial summary exact', async () => {
    const cashbook = await asA(
      http().get(`/api/v1/accounting/cashbook?from=${today}&to=${today}`),
    ).expect(200);
    expect(cashbook.body.openingBalance).toBe('1000.00');
    expect(cashbook.body.totalIn).toBe('850.00');
    expect(cashbook.body.totalOut).toBe('21500.00');
    expect(cashbook.body.closingBalance).toBe('-19650.00');
    expect(cashbook.body.entries).toHaveLength(5);
    expect(cashbook.body.entries.at(-1).runningBalance).toBe('-19650.00');
    expect(cashbook.body.dailyTotals).toEqual([
      { date: today, totalIn: '850.00', totalOut: '21500.00', net: '-20650.00' },
    ]);

    const ledger = await asA(
      http().get(`/api/v1/accounting/bank-accounts/${bankId}/ledger?from=2026-01-01&to=${today}`),
    ).expect(200);
    expect(ledger.body.openingBalance).toBe('10000.00');
    expect(ledger.body.totalIn).toBe('1300.00');
    expect(ledger.body.totalOut).toBe('6700.50');
    expect(ledger.body.closingBalance).toBe('4599.50');
    expect(ledger.body.account.currentBalance).toBe('4599.50');

    const pnl = await asA(
      http().get(`/api/v1/accounting/profit-loss?from=${today}&to=${today}`),
    ).expect(200);
    expect(pnl.body.current.revenue).toBe('900.00');
    expect(pnl.body.current.cogs).toBe('800.00');
    expect(pnl.body.current.grossProfit).toBe('100.00');
    expect(pnl.body.current.totalExpenses).toBe('27300.50');
    expect(pnl.body.current.otherIncome).toBe('1300.00');
    expect(pnl.body.current.netProfit).toBe('-25900.50');
    const salaryCat = pnl.body.current.expensesByCategory.find(
      (c: { category: string }) => c.category === 'Salary',
    );
    expect(salaryCat.amount).toBe('25000.00');

    const dashboard = await asA(http().get('/api/v1/dashboard/summary?preset=today')).expect(200);
    expect(dashboard.body.metrics.totalRevenue).toBe('900.00');
    expect(dashboard.body.metrics.totalExpenses).toBe('27300.50');
    expect(dashboard.body.metrics.netProfit).toBe('-27200.50');
    // P&L net = dashboard net + other income.
    expect(
      Number(pnl.body.current.netProfit) -
        Number(dashboard.body.metrics.netProfit),
    ).toBe(1300);

    // Manager has no accounting.view.
    await http()
      .get(`/api/v1/accounting/profit-loss?from=${today}&to=${today}`)
      .set(auth(managerToken))
      .expect(403);

    const summary = await asA(http().get('/api/v1/accounting/financial-summary')).expect(200);
    expect(summary.body.cashBalance).toBe('-19650.00');
    expect(summary.body.bankBalance).toBe('4599.50');
    expect(summary.body.receivables).toBe('950.00');
    expect(summary.body.payables).toBe('1000.00');
    expect(summary.body.inventoryValueAtCost).toBe('9200.00');
    expect(summary.body.netPosition).toBe('-5900.50');
  });

  it('salary bonus void reverses expense/payment/bank; activity log filters', async () => {
    const bonus = await asA(http().post(`/api/v1/employees/${employeeId}/salary-payments`))
      .send({
        periodMonth: '2026-11',
        type: 'BONUS',
        amount: 100,
        method: 'BANK',
        bankAccountId: bankId,
        paidAt: today,
      })
      .expect(201);
    let banks = await asA(http().get('/api/v1/accounting/bank-accounts')).expect(200);
    expect(banks.body.items[0].currentBalance).toBe('4499.50');

    const voided = await asA(http().post(`/api/v1/salary-payments/${bonus.body.id}/void`))
      .send({ reason: 'wrong employee' })
      .expect(201);
    expect(voided.body.status).toBe('VOID');
    banks = await asA(http().get('/api/v1/accounting/bank-accounts')).expect(200);
    expect(banks.body.items[0].currentBalance).toBe('4599.50');

    // Salary expense itself cannot be voided directly.
    const history = await asA(
      http().get(`/api/v1/employees/${employeeId}/salary-payments`),
    ).expect(200);
    const salaryEntry = history.body.items.find((i: { type: string }) => i.type === 'SALARY');
    await asA(http().post(`/api/v1/accounting/expenses/${salaryEntry.expenseId}/void`))
      .send({})
      .expect(422);

    const logs = await asA(http().get('/api/v1/activity-logs?actionPrefix=expense.')).expect(200);
    expect(logs.body.total).toBeGreaterThan(0);
    expect(
      logs.body.items.every((l: { action: string }) => l.action.startsWith('expense.')),
    ).toBe(true);
    const salaryLogs = await asA(http().get('/api/v1/activity-logs?actionPrefix=salary.')).expect(200);
    expect(
      salaryLogs.body.items.some((l: { action: string }) => l.action === 'salary.void'),
    ).toBe(true);
    await http().get('/api/v1/activity-logs').set(auth(cashierToken)).expect(403);

    const activity = await asA(http().get(`/api/v1/employees/${employeeId}/activity`)).expect(200);
    expect(activity.body.employee.id).toBe(employeeId);
  });

  it('tenant B: decimal exactness, expense edit/void bank reversal, explicit discount beats group', async () => {
    // Decimal exactness: 0.30 income - 0.10 expense = 0.20 cash.
    await asB(http().post('/api/v1/accounting/income'))
      .send({ source: 'Coins', amount: 0.3, method: 'CASH' })
      .expect(201);
    await asB(http().post('/api/v1/accounting/expenses'))
      .send({ title: 'Tea', amount: 0.1, category: 'OTHER' })
      .expect(201);
    const cashbook = await asB(
      http().get(`/api/v1/accounting/cashbook?from=${today}&to=${today}`),
    ).expect(200);
    expect(cashbook.body.openingBalance).toBe('0.00');
    expect(cashbook.body.closingBalance).toBe('0.20');

    // Bank expense edit + void reversal.
    const bank = await asB(http().post('/api/v1/accounting/bank-accounts'))
      .send({ name: 'B Bank', bankName: 'BRAC Bank', accountNumber: '1501234567', openingBalance: 100 })
      .expect(201);
    const expense = await asB(http().post('/api/v1/accounting/expenses'))
      .send({ title: 'Bill', amount: 40.25, paymentMethod: 'BANK', bankAccountId: bank.body.id })
      .expect(201);
    let banks = await asB(http().get('/api/v1/accounting/bank-accounts')).expect(200);
    expect(banks.body.items[0].currentBalance).toBe('59.75');
    await asB(http().patch(`/api/v1/accounting/expenses/${expense.body.id}`))
      .send({ amount: 50.25 })
      .expect(200);
    banks = await asB(http().get('/api/v1/accounting/bank-accounts')).expect(200);
    expect(banks.body.items[0].currentBalance).toBe('49.75');
    await asB(http().post(`/api/v1/accounting/expenses/${expense.body.id}/void`))
      .send({ reason: 'duplicate' })
      .expect(201);
    banks = await asB(http().get('/api/v1/accounting/bank-accounts')).expect(200);
    expect(banks.body.items[0].currentBalance).toBe('100.00');

    // Explicit invoice discount (even 0) overrides the group discount.
    const units = await asB(http().get('/api/v1/units')).expect(200);
    const pcsId = units.body.find((u: { shortCode: string }) => u.shortCode === 'pcs').id;
    const meB = await asB(http().get('/api/v1/auth/me')).expect(200);
    const branchB = meB.body.branches[0].id;
    const product = await asB(http().post('/api/v1/products'))
      .send({
        name: 'P10 B Item',
        unitId: pcsId,
        sku: 'P10-B',
        costPricePoisha: 30000,
        salePricePoisha: 50000,
        branchId: branchB,
        openingQuantity: 5,
      })
      .expect(201);
    const group = await asB(http().post('/api/v1/customer-groups'))
      .send({ name: 'VIP', discountPercent: 10 })
      .expect(201);
    const customer = await asB(http().post('/api/v1/customers'))
      .send({ name: 'B Customer', groupId: group.body.id })
      .expect(201);
    const autoSale = await asB(http().post('/api/v1/sales'))
      .set('Idempotency-Key', `p10-b-auto-${stamp}`)
      .send({
        branchId: branchB,
        customerId: customer.body.id,
        items: [{ productId: product.body.id, quantity: 1 }],
        payments: [{ method: 'BKASH', amount: 450 }],
      })
      .expect(201);
    expect(autoSale.body.totalAmount).toBe('450.00');
    const explicitSale = await asB(http().post('/api/v1/sales'))
      .set('Idempotency-Key', `p10-b-explicit-${stamp}`)
      .send({
        branchId: branchB,
        customerId: customer.body.id,
        invoiceDiscountPercent: 0,
        items: [{ productId: product.body.id, quantity: 1 }],
        payments: [{ method: 'BKASH', amount: 500 }],
      })
      .expect(201);
    expect(explicitSale.body.discountAmount).toBe('0.00');
    expect(explicitSale.body.totalAmount).toBe('500.00');
  });

  it('cross-tenant isolation: B cannot see or touch A accounting/CRM/employees', async () => {
    const expenses = await asB(http().get('/api/v1/accounting/expenses?status=ALL')).expect(200);
    expect(expenses.body.items.every((e: { title: string }) => e.title !== 'Shop rent')).toBe(true);
    const pnl = await asB(
      http().get(`/api/v1/accounting/profit-loss?from=${today}&to=${today}`),
    ).expect(200);
    expect(pnl.body.current.revenue).toBe('950.00'); // only B sales
    await asB(http().get(`/api/v1/customers/${customerId}/ledger`)).expect(404);
    await asB(http().get(`/api/v1/employees/${employeeId}`)).expect(404);
    await asB(http().post(`/api/v1/employees/${employeeId}/salary-payments`))
      .send({ periodMonth: '2026-11', amount: 100 })
      .expect(404);
    await asB(http().get(`/api/v1/accounting/bank-accounts/${bankId}/ledger`)).expect(404);
    const employees = await asB(http().get('/api/v1/employees')).expect(200);
    expect(employees.body.total).toBe(0);
    const groups = await asB(http().get('/api/v1/customer-groups')).expect(200);
    expect(groups.body.items).toHaveLength(1); // only B's own VIP
    const logs = await asB(http().get('/api/v1/activity-logs?actionPrefix=salary.')).expect(200);
    expect(logs.body.total).toBe(0);
  });
});
