/**
 * Staff commission integration tests against real local PG (skipped in CI).
 *
 * Math: Rahim default 2%, Phones override 5%. Sale 1: phone ৳10,000 +
 * 2×case ৳1,000 = ৳12,000, invoice discount ৳1,200, VAT 5% =>
 * taxable/base ৳10,800, total ৳11,340. Base allocated 9,000/1,800 =>
 * commission 450 + 36 = ৳486 snapshot. Return 1 case (৳1,050 incl VAT)
 * claws ৳45 => earned ৳441. Payout capped at unpaid; void payout
 * restores unpaid. Voided sale claws in full and leaves the report.
 * Omitted salesperson defaults to the employee linked to the cashier
 * login; explicit null = none. Cross-tenant / inactive / other-branch
 * salespeople are rejected; tenant B sees none of tenant A's commission.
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

describeLocal('Staff commission (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const ownerA = { email: `cm-owner-a-${stamp}@test.example`, password: 'password-a-123' };
  const ownerB = { email: `cm-owner-b-${stamp}@test.example`, password: 'password-b-123' };
  const createdTenantIds: string[] = [];
  let tokenA = '';
  let tokenB = '';
  let branchA = '';
  let tenantA = '';
  let phoneId = '';
  let caseId = '';
  let rahimId = '';
  let ownerEmployeeId = '';
  let inactiveId = '';
  let otherBranchEmployeeId = '';
  let tenantBEmployeeId = '';
  let sale1Id = '';
  let sale1CaseItemId = '';
  let keySeq = 0;
  const key = () => `cm-${stamp}-${++keySeq}-key`;
  const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' })
    .format(new Date())
    .slice(0, 7);

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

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
        shopName: `Commission Shop A ${stamp}`,
        businessTypeCode: 'ELECTRONICS',
        ownerName: 'Owner A',
        email: ownerA.email,
        password: ownerA.password,
      })
      .expect(201);
    tokenA = regA.body.accessToken;
    tenantA = regA.body.tenant.id;
    createdTenantIds.push(tenantA);
    const regB = await http()
      .post('/api/v1/auth/register')
      .send({
        shopName: `Commission Shop B ${stamp}`,
        businessTypeCode: 'ELECTRONICS',
        ownerName: 'Owner B',
        email: ownerB.email,
        password: ownerB.password,
      })
      .expect(201);
    tokenB = regB.body.accessToken;
    createdTenantIds.push(regB.body.tenant.id);
    branchA = (await http().get('/api/v1/auth/me').set(auth(tokenA)).expect(200)).body.branches[0]
      .id;

    const units = await http().get('/api/v1/units').set(auth(tokenA)).expect(200);
    const pcsId = units.body.find((u: { shortCode: string }) => u.shortCode === 'pcs').id;
    const phones = await http()
      .post('/api/v1/categories')
      .set(auth(tokenA))
      .send({ name: `Phones ${stamp}` })
      .expect(201);
    const accessories = await http()
      .post('/api/v1/categories')
      .set(auth(tokenA))
      .send({ name: `Accessories ${stamp}` })
      .expect(201);
    const mkProduct = async (name: string, sku: string, price: number, categoryId: string) =>
      (
        await http()
          .post('/api/v1/products')
          .set(auth(tokenA))
          .send({
            name,
            unitId: pcsId,
            sku,
            categoryId,
            costPricePoisha: Math.round(price * 0.8),
            salePricePoisha: price,
            branchId: branchA,
            openingQuantity: 50,
          })
          .expect(201)
      ).body.id as string;
    phoneId = await mkProduct('Commission Phone', `CMPH-${stamp}`, 1_000_000, phones.body.id);
    caseId = await mkProduct('Commission Case', `CMCS-${stamp}`, 100_000, accessories.body.id);

    const rahim = await http()
      .post('/api/v1/employees')
      .set(auth(tokenA))
      .send({
        name: 'Rahim Salesman',
        designation: 'Salesman',
        branchId: branchA,
        salary: 20000,
        commissionRatePercent: 2,
        commissionCategoryRates: { [phones.body.id]: 5 },
      })
      .expect(201);
    rahimId = rahim.body.id;
    expect(rahim.body.commissionRatePercent).toBe(2);
    expect(rahim.body.commissionCategoryRates).toEqual({ [phones.body.id]: 5 });

    const members = await http().get('/api/v1/members').set(auth(tokenA)).expect(200);
    const ownerMembership = members.body.find(
      (m: { user: { email: string } }) => m.user.email === ownerA.email,
    );
    const ownerEmployee = await http()
      .post('/api/v1/employees')
      .set(auth(tokenA))
      .send({
        name: 'Owner A Employee',
        membershipId: ownerMembership.membershipId,
        commissionRatePercent: 1,
      })
      .expect(201);
    ownerEmployeeId = ownerEmployee.body.id;

    const inactive = await http()
      .post('/api/v1/employees')
      .set(auth(tokenA))
      .send({ name: 'Inactive Staff', commissionRatePercent: 3 })
      .expect(201);
    inactiveId = inactive.body.id;
    await http()
      .patch(`/api/v1/employees/${inactiveId}`)
      .set(auth(tokenA))
      .send({ isActive: false })
      .expect(200);

    const branch2 = await http()
      .post('/api/v1/branches')
      .set(auth(tokenA))
      .send({ name: 'Second Branch', code: `B2${stamp.slice(-4).toUpperCase()}` })
      .expect(201);
    const otherBranch = await http()
      .post('/api/v1/employees')
      .set(auth(tokenA))
      .send({ name: 'Other Branch Staff', branchId: branch2.body.id, commissionRatePercent: 3 })
      .expect(201);
    otherBranchEmployeeId = otherBranch.body.id;

    const tenantBEmp = await http()
      .post('/api/v1/employees')
      .set(auth(tokenB))
      .send({ name: 'Tenant B Staff', commissionRatePercent: 9 })
      .expect(201);
    tenantBEmployeeId = tenantBEmp.body.id;
  }, 120_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: createdTenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: [ownerA.email, ownerB.email] } } });
    await app.close();
  }, 60_000);

  const sell = (body: Record<string, unknown>) =>
    http().post('/api/v1/sales').set(auth(tokenA)).send({ branchId: branchA, ...body });

  it('snapshot: category override on net base excl. VAT', async () => {
    const res = await sell({
      salespersonEmployeeId: rahimId,
      items: [
        { productId: phoneId, quantity: 1 },
        { productId: caseId, quantity: 2 },
      ],
      invoiceDiscountAmount: 1200,
      taxRatePercent: 5,
      payments: [{ method: 'CASH', amount: 11340 }],
      idempotencyKey: key(),
    }).expect(201);
    sale1Id = res.body.id;
    sale1CaseItemId = res.body.items.find(
      (i: { productId: string }) => i.productId === caseId,
    ).id;
    expect(res.body).toMatchObject({
      totalAmount: '11340.00',
      salespersonEmployeeId: rahimId,
      commissionRatePercent: 2,
      commissionBaseAmount: '10800.00',
      commissionAmount: '486.00',
      commissionClawedAmount: '0.00',
    });
    expect(res.body.salesperson).toMatchObject({ id: rahimId, name: 'Rahim Salesman' });
  });

  it('return claws back proportionally; report earned/unpaid', async () => {
    const ret = await http()
      .post(`/api/v1/sales/${sale1Id}/returns`)
      .set(auth(tokenA))
      .send({ items: [{ saleItemId: sale1CaseItemId, quantity: 1 }], refundMethod: 'CASH' })
      .expect(201);
    expect(ret.body.sale.commissionClawedAmount).toBe('45.00');

    const report = await http()
      .get(`/api/v1/employees/commission?month=${month}`)
      .set(auth(tokenA))
      .expect(200);
    const rahim = report.body.items.find(
      (r: { employeeId: string }) => r.employeeId === rahimId,
    );
    expect(rahim).toMatchObject({
      salesCount: 1,
      netSalesTotal: '10290.00',
      commissionEarned: '441.00',
      commissionPaid: '0.00',
      commissionUnpaid: '441.00',
    });
  });

  it('payout: partial, cap at unpaid, default full, void restores', async () => {
    const partial = await http()
      .post(`/api/v1/employees/${rahimId}/commission-payouts`)
      .set(auth(tokenA))
      .send({ periodMonth: month, amount: 200, method: 'CASH' })
      .expect(201);
    expect(partial.body).toMatchObject({ amount: '200.00', status: 'POSTED' });
    expect(partial.body.expenseId).toBeTruthy();
    expect(partial.body.paymentId).toBeTruthy();

    await http()
      .post(`/api/v1/employees/${rahimId}/commission-payouts`)
      .set(auth(tokenA))
      .send({ periodMonth: month, amount: 300, method: 'CASH' })
      .expect(422);

    const rest = await http()
      .post(`/api/v1/employees/${rahimId}/commission-payouts`)
      .set(auth(tokenA))
      .send({ periodMonth: month, method: 'BKASH' })
      .expect(201);
    expect(rest.body.amount).toBe('241.00');

    await http()
      .post(`/api/v1/employees/${rahimId}/commission-payouts`)
      .set(auth(tokenA))
      .send({ periodMonth: month, method: 'CASH' })
      .expect(422);

    const { prisma } = await import('@shopmaster/db');
    const expense = await prisma.expense.findUnique({ where: { id: rest.body.expenseId } });
    expect(expense).toMatchObject({ category: 'SALARY', status: 'POSTED' });
    expect(Number(expense?.amount)).toBe(241);
    const payment = await prisma.payment.findUnique({ where: { id: rest.body.paymentId } });
    expect(payment).toMatchObject({ direction: 'OUT', method: 'BKASH', tenantId: tenantA });

    await http()
      .post(`/api/v1/commission-payouts/${rest.body.id}/void`)
      .set(auth(tokenA))
      .send({ reason: 'test void' })
      .expect(201);

    const detail = await http()
      .get(`/api/v1/employees/${rahimId}/commission?month=${month}`)
      .set(auth(tokenA))
      .expect(200);
    expect(detail.body.summary).toMatchObject({
      commissionEarned: '441.00',
      commissionPaid: '200.00',
      commissionUnpaid: '241.00',
    });
    expect(detail.body.payouts).toHaveLength(2);
    expect(detail.body.sales[0]).toMatchObject({
      commissionAmount: '486.00',
      commissionClawed: '45.00',
      commissionEarned: '441.00',
    });

    const payroll = await http()
      .get(`/api/v1/employees/payroll?month=${month}`)
      .set(auth(tokenA))
      .expect(200);
    const payrollRahim = payroll.body.items.find(
      (r: { employeeId: string }) => r.employeeId === rahimId,
    );
    expect(payrollRahim).toMatchObject({
      commissionEarned: '441.00',
      commissionPaid: '200.00',
      commissionUnpaid: '241.00',
    });
  });

  it('void sale claws in full and leaves report unchanged', async () => {
    const res = await sell({
      salespersonEmployeeId: rahimId,
      items: [{ productId: phoneId, quantity: 1 }],
      taxRatePercent: 0,
      payments: [{ method: 'CASH', amount: 10000 }],
      idempotencyKey: key(),
    }).expect(201);
    expect(res.body.commissionAmount).toBe('500.00');
    const voided = await http()
      .post(`/api/v1/sales/${res.body.id}/void`)
      .set(auth(tokenA))
      .send({})
      .expect(201);
    expect(voided.body).toMatchObject({
      status: 'CANCELLED',
      commissionAmount: '500.00',
      commissionClawedAmount: '500.00',
    });
    const report = await http()
      .get(`/api/v1/employees/commission?month=${month}`)
      .set(auth(tokenA))
      .expect(200);
    const rahim = report.body.items.find(
      (r: { employeeId: string }) => r.employeeId === rahimId,
    );
    expect(rahim.commissionEarned).toBe('441.00');
    expect(rahim.salesCount).toBe(1);
  });

  it('default salesperson = linked employee; explicit null = none', async () => {
    const auto = await sell({
      items: [{ productId: caseId, quantity: 1 }],
      taxRatePercent: 0,
      payments: [{ method: 'CASH', amount: 1000 }],
      idempotencyKey: key(),
    }).expect(201);
    expect(auto.body).toMatchObject({
      salespersonEmployeeId: ownerEmployeeId,
      commissionAmount: '10.00',
    });

    const none = await sell({
      salespersonEmployeeId: null,
      items: [{ productId: caseId, quantity: 1 }],
      taxRatePercent: 0,
      payments: [{ method: 'CASH', amount: 1000 }],
      idempotencyKey: key(),
    }).expect(201);
    expect(none.body.salespersonEmployeeId).toBeNull();
    expect(none.body.commissionAmount).toBe('0.00');
  });

  it('validation: cross-tenant 404, inactive/other-branch 422, bad category override 422', async () => {
    await sell({
      salespersonEmployeeId: tenantBEmployeeId,
      items: [{ productId: caseId, quantity: 1 }],
      payments: [{ method: 'CASH', amount: 1000 }],
      idempotencyKey: key(),
    }).expect(404);
    await sell({
      salespersonEmployeeId: inactiveId,
      items: [{ productId: caseId, quantity: 1 }],
      payments: [{ method: 'CASH', amount: 1000 }],
      idempotencyKey: key(),
    }).expect(422);
    await sell({
      salespersonEmployeeId: otherBranchEmployeeId,
      items: [{ productId: caseId, quantity: 1 }],
      payments: [{ method: 'CASH', amount: 1000 }],
      idempotencyKey: key(),
    }).expect(422);
    await http()
      .patch(`/api/v1/employees/${rahimId}`)
      .set(auth(tokenA))
      .send({ commissionCategoryRates: { 'no-such-category': 5 } })
      .expect(422);
  });

  it('salespeople picker + tenant isolation', async () => {
    const picker = await http()
      .get(`/api/v1/employees/salespeople?branchId=${branchA}`)
      .set(auth(tokenA))
      .expect(200);
    const ids = picker.body.items.map((e: { id: string }) => e.id);
    expect(ids).toContain(rahimId);
    expect(ids).toContain(ownerEmployeeId);
    expect(ids).not.toContain(inactiveId);
    expect(ids).not.toContain(otherBranchEmployeeId);
    expect(picker.body.items[0]).not.toHaveProperty('commissionRatePercent');

    const reportB = await http()
      .get(`/api/v1/employees/commission?month=${month}`)
      .set(auth(tokenB))
      .expect(200);
    expect(
      reportB.body.items.find((r: { employeeId: string }) => r.employeeId === rahimId),
    ).toBeUndefined();
    await http()
      .get(`/api/v1/employees/${rahimId}/commission?month=${month}`)
      .set(auth(tokenB))
      .expect(404);
    await http()
      .post(`/api/v1/employees/${rahimId}/commission-payouts`)
      .set(auth(tokenB))
      .send({ periodMonth: month, method: 'CASH' })
      .expect(404);
  });
});
