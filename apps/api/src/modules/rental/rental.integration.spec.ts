/**
 * Home Rent plan integration (real local PG, skipped in CI):
 * HOME_RENT category signup trials the HOME_RENT plan (৳499), property/
 * unit/tenant/lease flow, current-month invoice auto-create, utility
 * charge, partial collect -> due -> full pay, overpay guard, generate
 * idempotent, maintenance linked Expense, lease end -> vacant,
 * shop tenant feature-blocked, cross-tenant isolation, plan in public
 * list. Accounting: rent Payment has no sale/customer link.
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

describeLocal('Home Rent plan (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const ownerA = { email: `rent-owner-a-${stamp}@test.example`, password: 'password-a-123' };
  const ownerB = { email: `rent-owner-b-${stamp}@test.example`, password: 'password-b-123' };
  const shopOwner = { email: `rent-shop-${stamp}@test.example`, password: 'password-s-123' };
  const tenantIds: string[] = [];
  let tokenA = '';
  let tokenB = '';
  let tokenShop = '';
  let propertyId = '';
  let unitId = '';
  let rentalTenantId = '';
  let leaseId = '';
  let invoiceId = '';

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const dhakaToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(
    new Date(),
  );
  const period = dhakaToday.slice(0, 7);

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

    const register = async (
      owner: { email: string; password: string },
      name: string,
      businessTypeCode: string,
    ) => {
      const res = await http()
        .post('/api/v1/auth/register')
        .send({
          shopName: name,
          businessTypeCode,
          ownerName: 'Owner',
          email: owner.email,
          password: owner.password,
        })
        .expect(201);
      tenantIds.push(res.body.tenant.id);
      return res.body.accessToken as string;
    };
    tokenA = await register(ownerA, `Rent House A ${stamp}`, 'HOME_RENT');
    tokenB = await register(ownerB, `Rent House B ${stamp}`, 'HOME_RENT');
    tokenShop = await register(shopOwner, `Rent Shop ${stamp}`, 'GROCERY');
  }, 120_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await prisma.user.deleteMany({
      where: { email: { in: [ownerA.email, ownerB.email, shopOwner.email] } },
    });
    await app.close();
  }, 60_000);

  it('HOME_RENT signup trials HOME_RENT plan; plan listed publicly at 499/4990', async () => {
    const me = await http().get('/api/v1/auth/me').set(auth(tokenA)).expect(200);
    expect(me.body.tenant.businessType.code).toBe('HOME_RENT');
    expect(me.body.permissions).toContain('rental.view');
    expect(me.body.permissions).toContain('rental.manage');
    expect(me.body.permissions).toContain('rental.collect');

    const sub = await http().get('/api/v1/billing/subscription').set(auth(tokenA)).expect(200);
    expect(sub.body.subscription.plan.code).toBe('HOME_RENT');
    expect(sub.body.subscription.status).toBe('TRIAL');

    const features = await http()
      .get('/api/v1/businesses/current/features')
      .set(auth(tokenA))
      .expect(200);
    expect(features.body.planCode).toBe('HOME_RENT');
    expect(features.body.features.homeRent).toBe(true);

    const plans = await http().get('/api/v1/billing/plans').expect(200);
    const homeRent = plans.body.find((p: { code: string }) => p.code === 'HOME_RENT');
    expect(homeRent).toBeTruthy();
    expect(Number(homeRent.priceMonthly)).toBe(499);
    expect(Number(homeRent.priceYearly)).toBe(4990);
    expect(homeRent.limits.maxBranches).toBe(5);
    expect(homeRent.limits.maxProducts).toBe(200);
  });

  it('shop tenant is feature-blocked from rental', async () => {
    await http().get('/api/v1/rental/summary').set(auth(tokenShop)).expect(403);
  });

  it('property -> unit -> tenant -> lease auto-creates current month invoice', async () => {
    const property = await http()
      .post('/api/v1/rental/properties')
      .set(auth(tokenA))
      .send({ name: 'Rahim Villa', address: 'Mirpur, Dhaka' })
      .expect(201);
    propertyId = property.body.id;

    const unit = await http()
      .post('/api/v1/rental/units')
      .set(auth(tokenA))
      .send({ propertyId, name: '3B', floor: '3rd', monthlyRent: 15000 })
      .expect(201);
    unitId = unit.body.id;
    expect(unit.body.status).toBe('VACANT');

    const tenant = await http()
      .post('/api/v1/rental/tenants')
      .set(auth(tokenA))
      .send({ name: 'Karim Uddin', phone: '01712345678', nid: '1234567890123' })
      .expect(201);
    rentalTenantId = tenant.body.id;
    expect(tenant.body.nidMasked).toBe('••••0123');
    expect(tenant.body.nid).toBeUndefined();

    const lease = await http()
      .post('/api/v1/rental/leases')
      .set(auth(tokenA))
      .send({
        unitId,
        rentalTenantId,
        startDate: `${period}-01`,
        dueDay: 5,
        advanceAmount: 15000,
        securityDepositAmount: 30000,
      })
      .expect(201);
    leaseId = lease.body.id;
    expect(lease.body.status).toBe('ACTIVE');
    expect(lease.body.currentMonthInvoice.number).toMatch(/^RENT-\d{6}$/);
    invoiceId = lease.body.currentMonthInvoice.id;

    const units = await http().get('/api/v1/rental/units').set(auth(tokenA)).expect(200);
    expect(units.body.items[0].status).toBe('OCCUPIED');
    expect(units.body.items[0].activeLease.rentalTenant.name).toBe('Karim Uddin');

    // Second lease on the occupied unit is rejected.
    await http()
      .post('/api/v1/rental/leases')
      .set(auth(tokenA))
      .send({ unitId, rentalTenantId, startDate: `${period}-01` })
      .expect(409);
  });

  it('utility charge + partial collect -> due -> full pay, overpay rejected', async () => {
    const charged = await http()
      .post(`/api/v1/rental/invoices/${invoiceId}/charges`)
      .set(auth(tokenA))
      .send({ type: 'ELECTRICITY', amount: 1200.5 })
      .expect(201);
    expect(charged.body.totalAmount).toBe('16200.50');
    expect(charged.body.dueAmount).toBe('16200.50');
    expect(charged.body.status).toBe('UNPAID');

    await http()
      .post(`/api/v1/rental/invoices/${invoiceId}/payments`)
      .set(auth(tokenA))
      .send({ amount: 20000, method: 'CASH' })
      .expect(422);

    const partial = await http()
      .post(`/api/v1/rental/invoices/${invoiceId}/payments`)
      .set(auth(tokenA))
      .send({ amount: 10000, method: 'BKASH', reference: 'TXN1' })
      .expect(201);
    expect(partial.body.status).toBe('PARTIAL');
    expect(partial.body.paidAmount).toBe('10000.00');
    expect(partial.body.dueAmount).toBe('6200.50');
    expect(partial.body.payments).toHaveLength(1);

    const dueList = await http()
      .get('/api/v1/rental/invoices?dueOnly=true')
      .set(auth(tokenA))
      .expect(200);
    expect(dueList.body.items.map((i: { id: string }) => i.id)).toContain(invoiceId);

    const paid = await http()
      .post(`/api/v1/rental/invoices/${invoiceId}/payments`)
      .set(auth(tokenA))
      .send({ amount: 6200.5, method: 'CASH' })
      .expect(201);
    expect(paid.body.status).toBe('PAID');
    expect(paid.body.dueAmount).toBe('0.00');
    expect(paid.body.lease.rentalTenant.phone).toBe('01712345678');
    expect(paid.body.lease.unit.property.name).toBe('Rahim Villa');

    // Payment rows carry no sale/customer link (collected unchanged).
    const { prisma } = await import('@shopmaster/db');
    const payments = await prisma.payment.findMany({ where: { rentInvoiceId: invoiceId } });
    expect(payments).toHaveLength(2);
    expect(payments.every((p) => p.saleId === null && p.customerId === null)).toBe(true);
  });

  it('generate is idempotent; summary + maintenance linked expense', async () => {
    const generated = await http()
      .post('/api/v1/rental/invoices/generate')
      .set(auth(tokenA))
      .send({ period })
      .expect(201);
    expect(generated.body.created).toBe(0);
    expect(generated.body.skipped).toBe(1);

    const maintenance = await http()
      .post('/api/v1/rental/maintenance')
      .set(auth(tokenA))
      .send({ propertyId, unitId, title: 'Lift repair', amount: 8000 })
      .expect(201);
    expect(maintenance.body.expenseId).toBeTruthy();

    const summary = await http()
      .get(`/api/v1/rental/summary?period=${period}`)
      .set(auth(tokenA))
      .expect(200);
    expect(summary.body.collectedThisMonth).toBe('16200.50');
    expect(summary.body.totalDue).toBe('0.00');
    expect(summary.body.occupiedUnits).toBe(1);
    expect(summary.body.vacantUnits).toBe(0);
    expect(summary.body.occupancyPercent).toBe(100);
    expect(summary.body.maintenanceThisMonth).toBe('8000.00');
  });

  it('cross-tenant isolation + lease end makes unit vacant', async () => {
    await http().get(`/api/v1/rental/invoices/${invoiceId}`).set(auth(tokenB)).expect(404);
    const bInvoices = await http().get('/api/v1/rental/invoices').set(auth(tokenB)).expect(200);
    expect(bInvoices.body.total).toBe(0);

    const ended = await http()
      .post(`/api/v1/rental/leases/${leaseId}/end`)
      .set(auth(tokenA))
      .send({})
      .expect(201);
    expect(ended.body.status).toBe('ENDED');
    const units = await http().get('/api/v1/rental/units').set(auth(tokenA)).expect(200);
    expect(units.body.items[0].status).toBe('VACANT');
    expect(units.body.items[0].activeLease).toBeNull();
  });
});
