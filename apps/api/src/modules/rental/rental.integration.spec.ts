/**
 * Home Rent plan integration (real local PG, skipped in CI):
 * HOME_RENT category signup trials the HOME_RENT plan (৳499), property/
 * unit/tenant/lease flow, current-month invoice auto-create, utility
 * charge, partial collect -> due -> full pay, overpay guard, generate
 * idempotent, maintenance linked Expense, lease end -> vacant,
 * shop tenant feature-blocked, cross-tenant isolation, plan in public
 * list. Accounting: rent Payment has no sale/customer link.
 * Qatar adaptation (2026-12-30, FAKE data only): QAR currency setting,
 * CR no., contract address parts/property type, Kahramaa flag + charge,
 * contract endpoint (full Qatar ID there, masked elsewhere), BDT default.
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

  it('rent finance: P&L other income, day-closing cash, receivable due', async () => {
    const pnl = await http()
      .get(`/api/v1/accounting/profit-loss?from=${period}-01&to=${dhakaToday}`)
      .set(auth(tokenA))
      .expect(200);
    expect(pnl.body.current.otherIncome).toBe('16200.50');
    expect(pnl.body.current.otherIncomeBySource).toContainEqual(
      expect.objectContaining({ source: 'Home rent', amount: '16200.50' }),
    );
    const preview = await http()
      .get(`/api/v1/accounting/day-closing/preview?date=${dhakaToday}`)
      .set(auth(tokenA))
      .expect(200);
    // Cash rent 6200.50 in otherCashIn/expected; bKash rent in mobile total.
    expect(Number(preview.body.otherCashIn)).toBeGreaterThanOrEqual(6200.5);
    expect(Number(preview.body.mobileTotal)).toBeGreaterThanOrEqual(10000);
    // Next month invoice (lease still active) becomes receivable.
    const [y, m] = period.split('-').map(Number);
    const next = m === 12 ? `${y! + 1}-01` : `${y}-${String(m! + 1).padStart(2, '0')}`;
    await http()
      .post('/api/v1/rental/invoices/generate')
      .set(auth(tokenA))
      .send({ period: next })
      .expect(201);
    const recv = await http().get('/api/v1/accounting/receivables').set(auth(tokenA)).expect(200);
    expect(recv.body.totalReceivable).toBe('15000.00');
    const fin = await http()
      .get('/api/v1/accounting/financial-summary')
      .set(auth(tokenA))
      .expect(200);
    expect(fin.body.rentReceivables).toBe('15000.00');
    expect(fin.body.receivables).toBe('15000.00');
  });

  it('auto monthly invoice: summary load creates, toggle off stops', async () => {
    const unit2 = await http()
      .post('/api/v1/rental/units')
      .set(auth(tokenA))
      .send({ propertyId, name: 'Auto-1', monthlyRent: 9000 })
      .expect(201);
    // Toggle OFF first: lease created in a past month so lease-create
    // auto-create does not fire; summary must not create either.
    await http()
      .patch('/api/v1/businesses/current')
      .set(auth(tokenA))
      .send({ settings: { autoGenerateRent: false } })
      .expect(200);
    const lease2 = await http()
      .post('/api/v1/rental/leases')
      .set(auth(tokenA))
      .send({
        unitId: unit2.body.id,
        rentalTenantId,
        startDate: `${period}-01`,
        monthlyRent: 9000,
        dueDay: 5,
      })
      .expect(201);
    // Remove lease-create's own invoice so only auto-generate can recreate it.
    const { prisma } = await import('@shopmaster/db');
    await prisma.rentInvoice.deleteMany({ where: { leaseId: lease2.body.id } });
    await http().get(`/api/v1/rental/summary?period=${period}`).set(auth(tokenA)).expect(200);
    let list = await http()
      .get(`/api/v1/rental/invoices?period=${period}&pageSize=50`)
      .set(auth(tokenA))
      .expect(200);
    expect(list.body.items.some((i: { leaseId: string }) => i.leaseId === lease2.body.id)).toBe(
      false,
    );
    // Toggle ON: next summary load auto-creates; rerun idempotent.
    await http()
      .patch('/api/v1/businesses/current')
      .set(auth(tokenA))
      .send({ settings: { autoGenerateRent: true } })
      .expect(200);
    await http().get(`/api/v1/rental/summary?period=${period}`).set(auth(tokenA)).expect(200);
    await http().get('/api/v1/rental/invoices').set(auth(tokenA)).expect(200);
    list = await http()
      .get(`/api/v1/rental/invoices?period=${period}&pageSize=50`)
      .set(auth(tokenA))
      .expect(200);
    const auto = list.body.items.filter((i: { leaseId: string }) => i.leaseId === lease2.body.id);
    expect(auto).toHaveLength(1);
    expect(auto[0].totalAmount).toBe('9000.00');
    expect(auto[0].status).toBe('UNPAID');
    await http()
      .post(`/api/v1/rental/leases/${lease2.body.id}/end`)
      .set(auth(tokenA))
      .send({})
      .expect(201);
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
  it('Qatar: QAR currency + CR persist, invalid currency rejected, BDT default kept', async () => {
    const before = await http().get('/api/v1/rental/summary').set(auth(tokenB)).expect(200);
    expect(before.body.currency).toBe('BDT');

    await http()
      .patch('/api/v1/businesses/current')
      .set(auth(tokenA))
      .send({ settings: { currency: 'USD' } })
      .expect(400);

    const updated = await http()
      .patch('/api/v1/businesses/current')
      .set(auth(tokenA))
      .send({
        phone: '+97455550000',
        email: 'fake-company@test.example',
        settings: { currency: 'QAR', crNo: '123456' },
      })
      .expect(200);
    expect(updated.body.settings.currency).toBe('QAR');
    expect(updated.body.settings.crNo).toBe('123456');
    expect(updated.body.phone).toBe('+97455550000');

    const summary = await http().get('/api/v1/rental/summary').set(auth(tokenA)).expect(200);
    expect(summary.body.currency).toBe('QAR');
    expect(summary.body.company.crNo).toBe('123456');
    expect(summary.body.company.email).toBe('fake-company@test.example');
  });

  it('Qatar: villa/unit/tenant/lease fields round-trip, KAHRAMAA charge, contract data', async () => {
    const property = await http()
      .post('/api/v1/rental/properties')
      .set(auth(tokenA))
      .send({
        name: 'VILLA-04',
        area: 'Fake Area, Doha',
        buildingNo: '12',
        zone: '55',
        street: '820',
        eleNo: '87654321',
      })
      .expect(201);
    expect(property.body).toMatchObject({
      area: 'Fake Area, Doha',
      buildingNo: '12',
      zone: '55',
      street: '820',
      eleNo: '87654321',
    });

    const patchedProperty = await http()
      .patch(`/api/v1/rental/properties/${property.body.id}`)
      .set(auth(tokenA))
      .send({ zone: '56' })
      .expect(200);
    expect(patchedProperty.body.zone).toBe('56');

    const unit = await http()
      .post('/api/v1/rental/units')
      .set(auth(tokenA))
      .send({
        propertyId: property.body.id,
        name: 'VILLA-04',
        propertyType: 'Family Accommodation (Two Bedroom, Hall, Kitchen, Bathroom)',
        monthlyRent: 3500,
      })
      .expect(201);
    expect(unit.body.propertyType).toContain('Family Accommodation');
    expect(unit.body.property.eleNo).toBe('87654321');

    const tenant = await http()
      .post('/api/v1/rental/tenants')
      .set(auth(tokenA))
      .send({ name: 'Fake Tenant', phone: '+97455550123', nid: '12345678901' })
      .expect(201);
    expect(tenant.body.nidMasked).toBe('••••8901');
    expect(tenant.body.nid).toBeUndefined();

    const lease = await http()
      .post('/api/v1/rental/leases')
      .set(auth(tokenA))
      .send({
        unitId: unit.body.id,
        rentalTenantId: tenant.body.id,
        startDate: '2026-12-01',
        endDate: '2027-11-30',
        monthlyRent: 3500,
        securityDepositAmount: 0,
        kahramaaIncluded: false,
      })
      .expect(201);
    expect(lease.body.kahramaaIncluded).toBe(false);
    expect(lease.body.unit.propertyType).toContain('Family Accommodation');
    expect(lease.body.unit.property.zone).toBe('56');

    // Contract print data: full Qatar ID only here + company/CR/currency.
    const contract = await http()
      .get(`/api/v1/rental/leases/${lease.body.id}/contract`)
      .set(auth(tokenA))
      .expect(200);
    expect(contract.body.currency).toBe('QAR');
    expect(contract.body.company.crNo).toBe('123456');
    expect(contract.body.contractDate).toBe('2026-12-01');
    expect(contract.body.startDate).toBe('2026-12-01');
    expect(contract.body.endDate).toBe('2027-11-30');
    expect(contract.body.monthlyRent).toBe('3500.00');
    expect(contract.body.securityDepositAmount).toBe('0.00');
    expect(contract.body.kahramaaIncluded).toBe(false);
    expect(contract.body.rentalTenant.nid).toBe('12345678901');
    expect(contract.body.rentalTenant.phone).toBe('+97455550123');
    expect(contract.body.property.eleNo).toBe('87654321');
    // Cross-tenant contract access is isolated.
    await http()
      .get(`/api/v1/rental/leases/${lease.body.id}/contract`)
      .set(auth(tokenB))
      .expect(404);

    // KAHRAMAA charge on the auto-created current-month invoice.
    expect(lease.body.currentMonthInvoice).toBeTruthy();
    const charged = await http()
      .post(`/api/v1/rental/invoices/${lease.body.currentMonthInvoice.id}/charges`)
      .set(auth(tokenA))
      .send({ type: 'KAHRAMAA', amount: 250 })
      .expect(201);
    expect(charged.body.currency).toBe('QAR');
    expect(charged.body.company.crNo).toBe('123456');
    expect(charged.body.charges[0].type).toBe('KAHRAMAA');
    expect(charged.body.totalAmount).toBe('3750.00');
    expect(charged.body.lease.kahramaaIncluded).toBe(false);

    // Lease terms can be fixed after entry.
    const patchedLease = await http()
      .patch(`/api/v1/rental/leases/${lease.body.id}`)
      .set(auth(tokenA))
      .send({ kahramaaIncluded: true })
      .expect(200);
    expect(patchedLease.body.kahramaaIncluded).toBe(true);
  });

  it('lease expiry alert + notification idempotent + renewal', async () => {
    const addDays = (base: string, days: number) => {
      const d = new Date(`${base}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + days);
      return d.toISOString().slice(0, 10);
    };
    const unit = await http()
      .post('/api/v1/rental/units')
      .set(auth(tokenA))
      .send({ propertyId, name: 'EXP-1', monthlyRent: 10000 })
      .expect(201);
    const endDate = addDays(dhakaToday, 20);
    const lease = await http()
      .post('/api/v1/rental/leases')
      .set(auth(tokenA))
      .send({
        unitId: unit.body.id,
        rentalTenantId,
        startDate: addDays(endDate, -364),
        endDate,
        monthlyRent: 10000,
        dueDay: 5,
      })
      .expect(201);

    const summary1 = await http().get('/api/v1/rental/summary').set(auth(tokenA)).expect(200);
    const expiring = summary1.body.expiringLeases.find(
      (l: { leaseId: string }) => l.leaseId === lease.body.id,
    );
    expect(expiring).toBeTruthy();
    expect(expiring.bucket).toBe(30);
    expect(expiring.daysLeft).toBe(20);
    expect(summary1.body.expiringCounts.within30).toBeGreaterThanOrEqual(1);

    // Notification created once; second summary load does not duplicate.
    const notif1 = await http()
      .get('/api/v1/notifications?type=LEASE_EXPIRY')
      .set(auth(tokenA))
      .expect(200);
    const mine1 = (notif1.body.items ?? notif1.body).filter(
      (n: { entityId?: string }) => n.entityId === lease.body.id,
    );
    expect(mine1.length).toBe(1);
    await http().get('/api/v1/rental/summary').set(auth(tokenA)).expect(200);
    const notif2 = await http()
      .get('/api/v1/notifications?type=LEASE_EXPIRY')
      .set(auth(tokenA))
      .expect(200);
    const mine2 = (notif2.body.items ?? notif2.body).filter(
      (n: { entityId?: string }) => n.entityId === lease.body.id,
    );
    expect(mine2.length).toBe(1);

    // Renew with edited rent: old ENDED, new ACTIVE next period.
    const renewed = await http()
      .post(`/api/v1/rental/leases/${lease.body.id}/renew`)
      .set(auth(tokenA))
      .send({ monthlyRent: 11000 })
      .expect(201);
    expect(renewed.body.status).toBe('ACTIVE');
    expect(renewed.body.monthlyRent).toBe('11000.00');
    expect(renewed.body.startDate).toBe(addDays(endDate, 1));
    expect(renewed.body.renewedFromLeaseId).toBe(lease.body.id);
    const leases = await http().get('/api/v1/rental/leases').set(auth(tokenA)).expect(200);
    const old = leases.body.items.find((l: { id: string }) => l.id === lease.body.id);
    expect(old.status).toBe('ENDED');
    expect(old.endDate).toBe(endDate);
    // Renewing an ended lease conflicts; cross-tenant renew is 404.
    await http()
      .post(`/api/v1/rental/leases/${lease.body.id}/renew`)
      .set(auth(tokenA))
      .send({})
      .expect(409);
    await http()
      .post(`/api/v1/rental/leases/${renewed.body.id}/renew`)
      .set(auth(tokenB))
      .send({})
      .expect(404);
  });

  it('tenant documents: create/list/filter/patch/delete + cross-tenant isolation', async () => {
    const tenantAId = tenantIds[0];
    const created = await http()
      .post('/api/v1/rental/documents')
      .set(auth(tokenA))
      .send({
        rentalTenantId,
        leaseId,
        type: 'QATAR_ID',
        name: 'Qatar ID copy',
        fileUrl: `https://cdn.example.com/tenants/${tenantAId}/rental-doc/fake-id.png`,
        fileKey: `tenants/${tenantAId}/rental-doc/fake-id.png`,
        contentType: 'image/png',
        sizeBytes: 12345,
      })
      .expect(201);
    expect(created.body.type).toBe('QATAR_ID');
    expect(created.body.rentalTenant.id).toBe(rentalTenantId);
    // Lease link fills property from the lease unit.
    expect(created.body.property.id).toBe(propertyId);
    const docId = created.body.id;

    const list = await http()
      .get(`/api/v1/rental/documents?rentalTenantId=${rentalTenantId}&type=QATAR_ID`)
      .set(auth(tokenA))
      .expect(200);
    expect(list.body.items.map((d: { id: string }) => d.id)).toContain(docId);

    // No link at all is rejected; another tenant's fileKey is rejected.
    await http()
      .post('/api/v1/rental/documents')
      .set(auth(tokenA))
      .send({ type: 'OTHER', name: 'Orphan', fileUrl: 'https://cdn.example.com/x.pdf' })
      .expect(422);
    await http()
      .post('/api/v1/rental/documents')
      .set(auth(tokenA))
      .send({
        rentalTenantId,
        type: 'CONTRACT',
        name: 'Stolen key',
        fileUrl: 'https://cdn.example.com/tenants/other/rental-doc/x.pdf',
        fileKey: 'tenants/other-tenant/rental-doc/x.pdf',
      })
      .expect(422);
    // Cross-tenant: B sees nothing, cannot patch/delete A's document,
    // and cannot link A's rental tenant.
    const listB = await http().get('/api/v1/rental/documents').set(auth(tokenB)).expect(200);
    expect(listB.body.items).toHaveLength(0);
    await http()
      .patch(`/api/v1/rental/documents/${docId}`)
      .set(auth(tokenB))
      .send({ name: 'Hijack' })
      .expect(404);
    await http().delete(`/api/v1/rental/documents/${docId}`).set(auth(tokenB)).expect(404);
    await http()
      .post('/api/v1/rental/documents')
      .set(auth(tokenB))
      .send({
        rentalTenantId,
        type: 'OTHER',
        name: 'Cross link',
        fileUrl: 'https://cdn.example.com/x.pdf',
      })
      .expect(404);

    const patched = await http()
      .patch(`/api/v1/rental/documents/${docId}`)
      .set(auth(tokenA))
      .send({ name: 'Qatar ID (front)', type: 'OTHER' })
      .expect(200);
    expect(patched.body.name).toBe('Qatar ID (front)');
    expect(patched.body.type).toBe('OTHER');

    await http().delete(`/api/v1/rental/documents/${docId}`).set(auth(tokenA)).expect(200);
    const after = await http().get('/api/v1/rental/documents').set(auth(tokenA)).expect(200);
    expect(after.body.items.map((d: { id: string }) => d.id)).not.toContain(docId);
  });

  it('post-dated cheques: lifecycle, bounce/re-deposit, clear collects invoice, isolation', async () => {
    // Fresh unit/tenant/lease so current-month invoice is unpaid.
    const unit = await http()
      .post('/api/v1/rental/units')
      .set(auth(tokenA))
      .send({ propertyId, name: `CHQ-${stamp}`, monthlyRent: 3500 })
      .expect(201);
    const tenant = await http()
      .post('/api/v1/rental/tenants')
      .set(auth(tokenA))
      .send({ name: 'Cheque Tenant', phone: '+97455550123' })
      .expect(201);
    const lease = await http()
      .post('/api/v1/rental/leases')
      .set(auth(tokenA))
      .send({
        unitId: unit.body.id,
        rentalTenantId: tenant.body.id,
        startDate: dhakaToday,
        monthlyRent: 3500,
        dueDay: 1,
      })
      .expect(201);
    const invoices = await http()
      .get(`/api/v1/rental/invoices?period=${period}`)
      .set(auth(tokenA))
      .expect(200);
    const invoice = invoices.body.items.find(
      (i: { leaseId: string }) => i.leaseId === lease.body.id,
    );
    expect(invoice).toBeTruthy();
    expect(invoice.status).toBe('UNPAID');

    const created = await http()
      .post('/api/v1/rental/cheques')
      .set(auth(tokenA))
      .send({
        rentInvoiceId: invoice.id,
        bankName: 'Qatar National Bank',
        chequeNo: `CHQ-${stamp}`,
        amount: 3500,
        dueDate: dhakaToday,
      })
      .expect(201);
    expect(created.body.status).toBe('PENDING');
    // Invoice link fills lease + tenant.
    expect(created.body.leaseId).toBe(lease.body.id);
    expect(created.body.rentalTenantId).toBe(tenant.body.id);
    const chequeId = created.body.id;

    // Duplicate bank+chequeNo rejected; invalid jump PENDING->CLEARED 409.
    await http()
      .post('/api/v1/rental/cheques')
      .set(auth(tokenA))
      .send({
        bankName: 'qatar national bank',
        chequeNo: `CHQ-${stamp}`,
        amount: 100,
        dueDate: dhakaToday,
      })
      .expect(422);
    await http()
      .post(`/api/v1/rental/cheques/${chequeId}/status`)
      .set(auth(tokenA))
      .send({ status: 'CLEARED' })
      .expect(409);

    // Deposit -> bounce (invoice still unpaid) -> re-deposit -> clear.
    await http()
      .post(`/api/v1/rental/cheques/${chequeId}/status`)
      .set(auth(tokenA))
      .send({ status: 'DEPOSITED' })
      .expect(201);
    const bounced = await http()
      .post(`/api/v1/rental/cheques/${chequeId}/status`)
      .set(auth(tokenA))
      .send({ status: 'BOUNCED' })
      .expect(201);
    expect(bounced.body.bouncedAt).toBeTruthy();
    const stillUnpaid = await http()
      .get(`/api/v1/rental/invoices/${invoice.id}`)
      .set(auth(tokenA))
      .expect(200);
    expect(stillUnpaid.body.status).toBe('UNPAID');

    const list = await http().get('/api/v1/rental/cheques').set(auth(tokenA)).expect(200);
    expect(list.body.summary.bouncedCount).toBeGreaterThanOrEqual(1);
    expect(Number(list.body.summary.bouncedAmount)).toBeGreaterThanOrEqual(3500);

    await http()
      .post(`/api/v1/rental/cheques/${chequeId}/status`)
      .set(auth(tokenA))
      .send({ status: 'DEPOSITED' })
      .expect(201);
    const cleared = await http()
      .post(`/api/v1/rental/cheques/${chequeId}/status`)
      .set(auth(tokenA))
      .send({ status: 'CLEARED' })
      .expect(201);
    expect(cleared.body.status).toBe('CLEARED');
    expect(cleared.body.paymentId).toBeTruthy();

    // Clearing collected the invoice once (BANK, cheque reference).
    const paid = await http()
      .get(`/api/v1/rental/invoices/${invoice.id}`)
      .set(auth(tokenA))
      .expect(200);
    expect(paid.body.status).toBe('PAID');
    expect(Number(paid.body.paidAmount)).toBe(3500);
    expect(paid.body.payments).toHaveLength(1);
    expect(paid.body.payments[0].method).toBe('BANK');
    expect(paid.body.payments[0].reference).toContain(`CHQ-${stamp}`);

    // Terminal: cannot edit/delete/re-clear a cleared cheque.
    await http()
      .patch(`/api/v1/rental/cheques/${chequeId}`)
      .set(auth(tokenA))
      .send({ amount: 1 })
      .expect(409);
    await http().delete(`/api/v1/rental/cheques/${chequeId}`).set(auth(tokenA)).expect(409);
    await http()
      .post(`/api/v1/rental/cheques/${chequeId}/status`)
      .set(auth(tokenA))
      .send({ status: 'DEPOSITED' })
      .expect(409);

    // Cross-tenant isolation.
    const listB = await http().get('/api/v1/rental/cheques').set(auth(tokenB)).expect(200);
    expect(listB.body.items.map((c: { id: string }) => c.id)).not.toContain(chequeId);
    await http()
      .post(`/api/v1/rental/cheques/${chequeId}/status`)
      .set(auth(tokenB))
      .send({ status: 'CANCELLED' })
      .expect(404);
    await http()
      .post('/api/v1/rental/cheques')
      .set(auth(tokenB))
      .send({
        leaseId: lease.body.id,
        bankName: 'Other Bank',
        chequeNo: `X-${stamp}`,
        amount: 100,
        dueDate: dhakaToday,
      })
      .expect(404);
  });

  it('rent increase schedule: auto-apply on summary, notification, idempotent, next invoice increased', async () => {
    const property = await http()
      .post('/api/v1/rental/properties')
      .set(auth(tokenA))
      .send({ name: `Increase House ${stamp}` })
      .expect(201);
    const unit = await http()
      .post('/api/v1/rental/units')
      .set(auth(tokenA))
      .send({ propertyId: property.body.id, name: 'INC-1', monthlyRent: 10000 })
      .expect(201);
    const tenant = await http()
      .post('/api/v1/rental/tenants')
      .set(auth(tokenA))
      .send({ name: 'Increase Tenant', phone: '01712345678' })
      .expect(201);
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const lease = await http()
      .post('/api/v1/rental/leases')
      .set(auth(tokenA))
      .send({
        unitId: unit.body.id,
        rentalTenantId: tenant.body.id,
        startDate: dhakaToday,
        monthlyRent: 10000,
        annualIncreasePercent: 10,
        nextIncreaseDate: yesterday,
      })
      .expect(201);
    expect(lease.body.annualIncreasePercent).toBe(10);
    expect(lease.body.nextIncreaseDate).toBe(yesterday);

    // Summary load applies the due increase: 10000 -> 11000, +1 year.
    await http().get('/api/v1/rental/summary').set(auth(tokenA)).expect(200);
    const leases = await http().get('/api/v1/rental/leases').set(auth(tokenA)).expect(200);
    const updated = leases.body.items.find((l: { id: string }) => l.id === lease.body.id);
    expect(Number(updated.monthlyRent)).toBe(11000);
    const expectedNext = `${Number(yesterday.slice(0, 4)) + 1}${yesterday.slice(4)}`;
    expect(updated.nextIncreaseDate).toBe(expectedNext);

    // Notification created once; second summary does not re-apply.
    await http().get('/api/v1/rental/summary').set(auth(tokenA)).expect(200);
    const leases2 = await http().get('/api/v1/rental/leases').set(auth(tokenA)).expect(200);
    expect(
      Number(leases2.body.items.find((l: { id: string }) => l.id === lease.body.id).monthlyRent),
    ).toBe(11000);
    const { prisma } = await import('@shopmaster/db');
    const notes = await prisma.notification.findMany({
      where: { tenantId: tenantIds[0], type: 'RENT_INCREASE', entityId: lease.body.id },
    });
    expect(notes).toHaveLength(1);

    // Next month invoice bills the increased rent.
    const [y, m] = period.split('-').map(Number);
    const nextPeriod = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
    await http()
      .post('/api/v1/rental/invoices/generate')
      .set(auth(tokenA))
      .send({ period: nextPeriod })
      .expect(201);
    const invoices = await http()
      .get(`/api/v1/rental/invoices?period=${nextPeriod}`)
      .set(auth(tokenA))
      .expect(200);
    const inv = invoices.body.items.find((i: { leaseId: string }) => i.leaseId === lease.body.id);
    expect(Number(inv.rentAmount)).toBe(11000);

    // Edit: percent without date defaults next date to start + 1 year.
    const patched = await http()
      .patch(`/api/v1/rental/leases/${lease.body.id}`)
      .set(auth(tokenA))
      .send({ annualIncreasePercent: 5, nextIncreaseDate: expectedNext })
      .expect(200);
    expect(patched.body.annualIncreasePercent).toBe(5);
    expect(patched.body.nextIncreaseDate).toBe(expectedNext);
  });
  it('owner profit report: per property/unit billed/collected/due/maintenance/net + CSV', async () => {
    const property = await http()
      .post('/api/v1/rental/properties')
      .set(auth(tokenA))
      .send({ name: `Profit House ${stamp}` })
      .expect(201);
    const mkUnitLease = async (name: string, rent: number, phone: string) => {
      const unit = await http()
        .post('/api/v1/rental/units')
        .set(auth(tokenA))
        .send({ propertyId: property.body.id, name, monthlyRent: rent })
        .expect(201);
      const tenant = await http()
        .post('/api/v1/rental/tenants')
        .set(auth(tokenA))
        .send({ name: `Profit Tenant ${name}`, phone })
        .expect(201);
      const lease = await http()
        .post('/api/v1/rental/leases')
        .set(auth(tokenA))
        .send({
          unitId: unit.body.id,
          rentalTenantId: tenant.body.id,
          startDate: dhakaToday,
          monthlyRent: rent,
          dueDay: 1,
        })
        .expect(201);
      return {
        unitId: unit.body.id as string,
        invoiceId: lease.body.currentMonthInvoice.id as string,
      };
    };
    const first = await mkUnitLease('P-1', 10000, '01711111111');
    const second = await mkUnitLease('P-2', 5000, '01722222222');
    await http()
      .post(`/api/v1/rental/invoices/${first.invoiceId}/payments`)
      .set(auth(tokenA))
      .send({ amount: 10000, method: 'CASH' })
      .expect(201);
    await http()
      .post(`/api/v1/rental/invoices/${second.invoiceId}/payments`)
      .set(auth(tokenA))
      .send({ amount: 2000, method: 'CASH' })
      .expect(201);
    // Unit maintenance 500 + property-level maintenance 1000.
    await http()
      .post('/api/v1/rental/maintenance')
      .set(auth(tokenA))
      .send({
        propertyId: property.body.id,
        unitId: first.unitId,
        title: 'Tap repair',
        amount: 500,
        expenseDate: dhakaToday,
      })
      .expect(201);
    await http()
      .post('/api/v1/rental/maintenance')
      .set(auth(tokenA))
      .send({
        propertyId: property.body.id,
        title: 'Gate repair',
        amount: 1000,
        expenseDate: dhakaToday,
      })
      .expect(201);

    const [y, m] = period.split('-').map(Number);
    const from = `${period}-01`;
    const to = new Date(Date.UTC(y!, m!, 0)).toISOString().slice(0, 10);
    const report = await http()
      .get(`/api/v1/rental/profit-report?from=${from}&to=${to}&propertyId=${property.body.id}`)
      .set(auth(tokenA))
      .expect(200);
    expect(report.body.from).toBe(from);
    expect(report.body.to).toBe(to);
    expect(report.body.properties).toHaveLength(1);
    const row = report.body.properties[0];
    expect(Number(row.billed)).toBe(15000);
    expect(Number(row.collected)).toBe(12000);
    expect(Number(row.due)).toBe(3000);
    expect(Number(row.maintenance)).toBe(1500);
    expect(Number(row.net)).toBe(10500);
    expect(row.collectionRatePercent).toBe(80);
    expect(Number(report.body.totals.net)).toBe(10500);
    const unit1 = row.units.find((u: { unitId: string }) => u.unitId === first.unitId);
    expect(Number(unit1.billed)).toBe(10000);
    expect(Number(unit1.collected)).toBe(10000);
    expect(Number(unit1.due)).toBe(0);
    expect(Number(unit1.maintenance)).toBe(500);
    expect(Number(unit1.net)).toBe(9500);
    const unit2 = row.units.find((u: { unitId: string }) => u.unitId === second.unitId);
    expect(Number(unit2.due)).toBe(3000);
    expect(Number(unit2.net)).toBe(2000);

    const csv = await http()
      .get(
        `/api/v1/rental/profit-report/export.csv?from=${from}&to=${to}&propertyId=${property.body.id}`,
      )
      .set(auth(tokenA))
      .expect(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain('Net profit');
    expect(csv.text).toContain(`Profit House ${stamp}`);
    expect(csv.text).toContain('10500.00');

    // Invalid range + cross-tenant property filter.
    await http()
      .get(`/api/v1/rental/profit-report?from=${to}&to=${from}`)
      .set(auth(tokenA))
      .expect(400);
    await http()
      .get(`/api/v1/rental/profit-report?propertyId=${property.body.id}`)
      .set(auth(tokenB))
      .expect(404);
    const reportB = await http().get('/api/v1/rental/profit-report').set(auth(tokenB)).expect(200);
    expect(reportB.body.properties.map((p: { propertyId: string }) => p.propertyId)).not.toContain(
      property.body.id,
    );
  });
  it('deposit settlement: deduction/adjust/refund ledger, guards, P&L, renewal transfer', async () => {
    const property = await http()
      .post('/api/v1/rental/properties')
      .set(auth(tokenA))
      .send({ name: `Deposit House ${stamp}` })
      .expect(201);
    const mkLease = async (name: string, rent: number, deposit: number, phone: string) => {
      const unit = await http()
        .post('/api/v1/rental/units')
        .set(auth(tokenA))
        .send({ propertyId: property.body.id, name, monthlyRent: rent })
        .expect(201);
      const tenant = await http()
        .post('/api/v1/rental/tenants')
        .set(auth(tokenA))
        .send({ name: `Deposit Tenant ${name}`, phone })
        .expect(201);
      const lease = await http()
        .post('/api/v1/rental/leases')
        .set(auth(tokenA))
        .send({
          unitId: unit.body.id,
          rentalTenantId: tenant.body.id,
          startDate: dhakaToday,
          monthlyRent: rent,
          securityDepositAmount: deposit,
          dueDay: 1,
        })
        .expect(201);
      return lease.body;
    };
    const lease = await mkLease('D-1', 4000, 10000, '01733333333');
    const depInvoiceId = lease.currentMonthInvoice.id as string;
    expect(Number(lease.depositBalance)).toBe(10000);

    // Guards: over balance, deduction without note, other lease's invoice.
    await http()
      .post(`/api/v1/rental/leases/${lease.id}/deposit-transactions`)
      .set(auth(tokenA))
      .send({ type: 'REFUND', amount: 10001, method: 'CASH' })
      .expect(422);
    await http()
      .post(`/api/v1/rental/leases/${lease.id}/deposit-transactions`)
      .set(auth(tokenA))
      .send({ type: 'DEDUCTION', amount: 100, method: 'CASH' })
      .expect(422);
    await http()
      .post(`/api/v1/rental/leases/${lease.id}/deposit-transactions`)
      .set(auth(tokenA))
      .send({ type: 'ADJUSTMENT', amount: 100, method: 'CASH', rentInvoiceId: invoiceId })
      .expect(422);

    // Deduction retained: balance 9000, Payment IN, P&L other income.
    const deducted = await http()
      .post(`/api/v1/rental/leases/${lease.id}/deposit-transactions`)
      .set(auth(tokenA))
      .send({ type: 'DEDUCTION', amount: 1000, method: 'CASH', note: 'Wall damage' })
      .expect(201);
    expect(Number(deducted.body.depositBalance)).toBe(9000);
    expect(Number(deducted.body.deductedAmount)).toBe(1000);
    expect(deducted.body.transaction.paymentId).toBeTruthy();
    const pnl = await http()
      .get(`/api/v1/accounting/profit-loss?from=${period}-01&to=${dhakaToday}`)
      .set(auth(tokenA))
      .expect(200);
    expect(pnl.body.current.otherIncomeBySource).toContainEqual(
      expect.objectContaining({ source: 'Deposit deduction', amount: '1000.00' }),
    );

    // Adjustment pays part of the invoice: due 4000 -> 1500, balance 6500.
    const adjusted = await http()
      .post(`/api/v1/rental/leases/${lease.id}/deposit-transactions`)
      .set(auth(tokenA))
      .send({
        type: 'ADJUSTMENT',
        amount: 2500,
        method: 'BANK',
        rentInvoiceId: depInvoiceId,
        reference: 'DEP-ADJ-1',
      })
      .expect(201);
    expect(Number(adjusted.body.depositBalance)).toBe(6500);
    const inv = await http()
      .get(`/api/v1/rental/invoices/${depInvoiceId}`)
      .set(auth(tokenA))
      .expect(200);
    expect(inv.body.status).toBe('PARTIAL');
    expect(Number(inv.body.paidAmount)).toBe(2500);
    expect(Number(inv.body.dueAmount)).toBe(1500);
    expect(inv.body.payments).toHaveLength(1);
    expect(inv.body.payments[0].method).toBe('BANK');

    // Refund the rest by bank: balance 0, Payment OUT, then locked.
    const refunded = await http()
      .post(`/api/v1/rental/leases/${lease.id}/deposit-transactions`)
      .set(auth(tokenA))
      .send({ type: 'REFUND', amount: 6500, method: 'BANK', reference: 'DEP-REF-1' })
      .expect(201);
    expect(Number(refunded.body.depositBalance)).toBe(0);
    expect(Number(refunded.body.refundedAmount)).toBe(6500);
    expect(refunded.body.transactions).toHaveLength(3);
    await http()
      .post(`/api/v1/rental/leases/${lease.id}/deposit-transactions`)
      .set(auth(tokenA))
      .send({ type: 'REFUND', amount: 1, method: 'CASH' })
      .expect(409);
    // Deposit total cannot drop below settled amount.
    await http()
      .patch(`/api/v1/rental/leases/${lease.id}`)
      .set(auth(tokenA))
      .send({ securityDepositAmount: 5000 })
      .expect(422);

    // Payment rows: IN deduction (no invoice), IN adjustment (invoice), OUT refund.
    const { prisma } = await import('@shopmaster/db');
    const payments = await prisma.payment.findMany({
      where: { rentalDepositTransaction: { leaseId: lease.id } },
      orderBy: { createdAt: 'asc' },
    });
    expect(payments.map((pay) => pay.direction)).toEqual(['IN', 'IN', 'OUT']);
    expect(payments[0]!.rentInvoiceId).toBeNull();
    expect(payments[1]!.rentInvoiceId).toBe(depInvoiceId);
    expect(payments.every((pay) => pay.saleId === null && pay.customerId === null)).toBe(true);

    // Cross-tenant isolation.
    await http().get(`/api/v1/rental/leases/${lease.id}/deposit`).set(auth(tokenB)).expect(404);
    await http()
      .post(`/api/v1/rental/leases/${lease.id}/deposit-transactions`)
      .set(auth(tokenB))
      .send({ type: 'REFUND', amount: 1, method: 'CASH' })
      .expect(404);

    // Renewal transfers remaining balance: 5000 - 1000 deducted = 4000.
    const lease2 = await mkLease('D-2', 3000, 5000, '01744444444');
    await http()
      .post(`/api/v1/rental/leases/${lease2.id}/deposit-transactions`)
      .set(auth(tokenA))
      .send({ type: 'DEDUCTION', amount: 1000, method: 'CASH', note: 'Cleaning' })
      .expect(201);
    const renewed = await http()
      .post(`/api/v1/rental/leases/${lease2.id}/renew`)
      .set(auth(tokenA))
      .send({ startDate: dhakaToday })
      .expect(201);
    expect(Number(renewed.body.securityDepositAmount)).toBe(4000);
    expect(Number(renewed.body.depositBalance)).toBe(4000);
    const oldDeposit = await http()
      .get(`/api/v1/rental/leases/${lease2.id}/deposit`)
      .set(auth(tokenA))
      .expect(200);
    expect(Number(oldDeposit.body.depositBalance)).toBe(0);
    expect(Number(oldDeposit.body.transferredAmount)).toBe(4000);
  });

  it('late fee: auto once past grace, waive never re-adds, paid fee locked', async () => {
    const past = new Date(`${period}-01T00:00:00.000Z`);
    past.setUTCMonth(past.getUTCMonth() - 2);
    const pastPeriod = past.toISOString().slice(0, 7);
    const mkOverdue = async (name: string, rent: number, phone: string) => {
      const unit = await http()
        .post('/api/v1/rental/units')
        .set(auth(tokenA))
        .send({ propertyId, name, monthlyRent: rent })
        .expect(201);
      const tenant = await http()
        .post('/api/v1/rental/tenants')
        .set(auth(tokenA))
        .send({ name: `${name} tenant`, phone })
        .expect(201);
      const lease = await http()
        .post('/api/v1/rental/leases')
        .set(auth(tokenA))
        .send({
          unitId: unit.body.id,
          rentalTenantId: tenant.body.id,
          startDate: `${pastPeriod}-01`,
          monthlyRent: rent,
          dueDay: 1,
        })
        .expect(201);
      await http()
        .post('/api/v1/rental/invoices/generate')
        .set(auth(tokenA))
        .send({ period: pastPeriod })
        .expect(201);
      const list = await http()
        .get(`/api/v1/rental/invoices?period=${pastPeriod}&pageSize=50`)
        .set(auth(tokenA))
        .expect(200);
      return list.body.items.find((i: { leaseId: string }) => i.leaseId === lease.body.id);
    };

    // Fee off by default: overdue invoice carries no late fee yet.
    const inv1 = await mkOverdue('LF-1', 10000, '01755555551');
    expect(Number(inv1.lateFeeAmount)).toBe(0);
    expect(inv1.totalAmount).toBe('10000.00');

    // 10% after 5 grace days: list load charges 1000 once.
    await http()
      .patch('/api/v1/businesses/current')
      .set(auth(tokenA))
      .send({ settings: { lateFeePercent: 10, lateFeeFlatAmount: 0, lateFeeGraceDays: 5 } })
      .expect(200);
    let got = await http().get('/api/v1/rental/invoices?pageSize=50').set(auth(tokenA)).expect(200);
    let row = got.body.items.find((i: { id: string }) => i.id === inv1.id);
    expect(row.lateFeeAmount).toBe('1000.00');
    expect(row.totalAmount).toBe('11000.00');
    expect(row.dueAmount).toBe('11000.00');
    // Idempotent on reload.
    got = await http().get('/api/v1/rental/invoices?pageSize=50').set(auth(tokenA)).expect(200);
    row = got.body.items.find((i: { id: string }) => i.id === inv1.id);
    expect(row.charges.filter((c: { type: string }) => c.type === 'LATE_FEE')).toHaveLength(1);
    expect(row.totalAmount).toBe('11000.00');

    // Cross-tenant waive blocked; waive drops totals, never re-added.
    await http()
      .post(`/api/v1/rental/invoices/${inv1.id}/late-fee/waive`)
      .set(auth(tokenB))
      .send({})
      .expect(404);
    const waived = await http()
      .post(`/api/v1/rental/invoices/${inv1.id}/late-fee/waive`)
      .set(auth(tokenA))
      .send({ note: 'Good tenant' })
      .expect(201);
    expect(waived.body.totalAmount).toBe('10000.00');
    expect(Number(waived.body.lateFeeAmount)).toBe(0);
    expect(waived.body.lateFeeWaived).toBe(true);
    await http()
      .post(`/api/v1/rental/invoices/${inv1.id}/late-fee/waive`)
      .set(auth(tokenA))
      .send({})
      .expect(409);
    got = await http().get('/api/v1/rental/invoices?pageSize=50').set(auth(tokenA)).expect(200);
    row = got.body.items.find((i: { id: string }) => i.id === inv1.id);
    expect(row.totalAmount).toBe('10000.00');
    expect(row.charges.filter((c: { type: string }) => c.type === 'LATE_FEE')).toHaveLength(1);

    // Flat wins over percent; fee paid in full cannot be waived.
    await http()
      .patch('/api/v1/businesses/current')
      .set(auth(tokenA))
      .send({ settings: { lateFeeFlatAmount: 250 } })
      .expect(200);
    const inv2 = await mkOverdue('LF-2', 8000, '01755555552');
    got = await http().get('/api/v1/rental/invoices?pageSize=50').set(auth(tokenA)).expect(200);
    row = got.body.items.find((i: { id: string }) => i.id === inv2.id);
    expect(row.lateFeeAmount).toBe('250.00');
    expect(row.totalAmount).toBe('8250.00');
    await http()
      .post(`/api/v1/rental/invoices/${inv2.id}/payments`)
      .set(auth(tokenA))
      .send({ amount: 8250, method: 'CASH' })
      .expect(201);
    await http()
      .post(`/api/v1/rental/invoices/${inv2.id}/late-fee/waive`)
      .set(auth(tokenA))
      .send({})
      .expect(409);

    // Reset so later runs/other tests see the default (off).
    await http()
      .patch('/api/v1/businesses/current')
      .set(auth(tokenA))
      .send({ settings: { lateFeePercent: 0, lateFeeFlatAmount: 0, lateFeeGraceDays: 5 } })
      .expect(200);
  });
  it('tenant portal: hashed token link, public due/receipts, regenerate + revoke kill old', async () => {
    const unit = await http()
      .post('/api/v1/rental/units')
      .set(auth(tokenA))
      .send({ propertyId, name: 'PORTAL-1', monthlyRent: 6000 })
      .expect(201);
    const tenant = await http()
      .post('/api/v1/rental/tenants')
      .set(auth(tokenA))
      .send({ name: 'Portal Tenant', phone: '01766666661', nid: '29912345678' })
      .expect(201);
    const lease = await http()
      .post('/api/v1/rental/leases')
      .set(auth(tokenA))
      .send({
        unitId: unit.body.id,
        rentalTenantId: tenant.body.id,
        startDate: `${period}-01`,
        monthlyRent: 6000,
        dueDay: 5,
        securityDepositAmount: 6000,
      })
      .expect(201);
    const invId = lease.body.currentMonthInvoice.id;
    await http()
      .post(`/api/v1/rental/invoices/${invId}/payments`)
      .set(auth(tokenA))
      .send({ amount: 2500, method: 'CASH', reference: 'rcpt-1' })
      .expect(201);

    // No link yet; cross-tenant owner cannot see/generate.
    const before = await http()
      .get(`/api/v1/rental/leases/${lease.body.id}/portal-link`)
      .set(auth(tokenA))
      .expect(200);
    expect(before.body.active).toBe(false);
    expect(before.body.token).toBeUndefined();
    await http()
      .get(`/api/v1/rental/leases/${lease.body.id}/portal-link`)
      .set(auth(tokenB))
      .expect(404);
    await http()
      .post(`/api/v1/rental/leases/${lease.body.id}/portal-link`)
      .set(auth(tokenB))
      .send({})
      .expect(404);

    const gen = await http()
      .post(`/api/v1/rental/leases/${lease.body.id}/portal-link`)
      .set(auth(tokenA))
      .send({})
      .expect(201);
    expect(gen.body.active).toBe(true);
    expect(gen.body.token.length).toBeGreaterThanOrEqual(40);
    expect(gen.body.path).toBe(`/tenant-portal/${gen.body.token}`);

    // Only the hash is stored.
    const { prisma } = await import('@shopmaster/db');
    const stored = await prisma.rentalPortalToken.findUnique({
      where: { leaseId: lease.body.id },
    });
    expect(stored).toBeTruthy();
    expect(stored!.tokenHash).not.toBe(gen.body.token);
    expect(stored!.tokenHash).toHaveLength(64);

    // Public page data: due/invoices/receipts, never the NID/Qatar ID.
    const pub = await http().get(`/api/v1/public/rental-portal/${gen.body.token}`).expect(200);
    expect(pub.body.tenantName).toBe('Portal Tenant');
    expect(pub.body.summary.totalDue).toBe('3500.00');
    expect(pub.body.summary.totalPaid).toBe('2500.00');
    expect(pub.body.lease.monthlyRent).toBe('6000.00');
    expect(pub.body.lease.depositBalance).toBe('6000.00');
    expect(pub.body.invoices).toHaveLength(1);
    expect(pub.body.receipts).toHaveLength(1);
    expect(pub.body.receipts[0].amount).toBe('2500.00');
    expect(JSON.stringify(pub.body)).not.toContain('29912345678');
    expect(JSON.stringify(pub.body)).not.toContain('nid');

    await http().get('/api/v1/public/rental-portal/not-a-real-token-1234567890').expect(404);

    // Regenerate: old link dies, new link works.
    const gen2 = await http()
      .post(`/api/v1/rental/leases/${lease.body.id}/portal-link`)
      .set(auth(tokenA))
      .send({})
      .expect(201);
    expect(gen2.body.token).not.toBe(gen.body.token);
    await http().get(`/api/v1/public/rental-portal/${gen.body.token}`).expect(404);
    await http().get(`/api/v1/public/rental-portal/${gen2.body.token}`).expect(200);

    // Revoke: link dies; status reflects it without exposing a token.
    const revoked = await http()
      .delete(`/api/v1/rental/leases/${lease.body.id}/portal-link`)
      .set(auth(tokenA))
      .expect(200);
    expect(revoked.body.active).toBe(false);
    expect(revoked.body.token).toBeUndefined();
    await http().get(`/api/v1/public/rental-portal/${gen2.body.token}`).expect(404);
  });

  it('bulk WhatsApp reminders: due list + message, bulk mark, isolation, paid skipped', async () => {
    const mkLease = async (unitName: string, tenantName: string, phone: string, rent: number) => {
      const unit = await http()
        .post('/api/v1/rental/units')
        .set(auth(tokenA))
        .send({ propertyId, name: unitName, monthlyRent: rent })
        .expect(201);
      const tenant = await http()
        .post('/api/v1/rental/tenants')
        .set(auth(tokenA))
        .send({ name: tenantName, phone })
        .expect(201);
      const lease = await http()
        .post('/api/v1/rental/leases')
        .set(auth(tokenA))
        .send({
          unitId: unit.body.id,
          rentalTenantId: tenant.body.id,
          startDate: `${period}-01`,
          monthlyRent: rent,
          dueDay: 1,
        })
        .expect(201);
      return lease.body as { id: string; currentMonthInvoice: { id: string; number: string } };
    };
    const lease1 = await mkLease('REMIND-1', 'Reminder One', '01777777771', 7000);
    const lease2 = await mkLease('REMIND-2', 'Reminder Two', '+97455550002', 3500);
    // Partial pay lease2: due 2000 remains.
    await http()
      .post(`/api/v1/rental/invoices/${lease2.currentMonthInvoice.id}/payments`)
      .set(auth(tokenA))
      .send({ amount: 1500, method: 'CASH' })
      .expect(201);

    const list = await http().get('/api/v1/rental/reminders').set(auth(tokenA)).expect(200);
    const item1 = list.body.items.find((i: { leaseId: string }) => i.leaseId === lease1.id);
    const item2 = list.body.items.find((i: { leaseId: string }) => i.leaseId === lease2.id);
    expect(item1).toBeTruthy();
    expect(item1.dueAmount).toBe('7000.00');
    expect(item1.tenantName).toBe('Reminder One');
    expect(item1.phone).toBe('01777777771');
    expect(item1.message).toContain('Reminder One');
    expect(item1.message).toContain('7,000.00');
    expect(item1.message).toContain(lease1.currentMonthInvoice.number);
    expect(item1.message).toContain(`Rent House A ${stamp}`);
    expect(item1.lastRemindedAt).toBeNull();
    expect(item2.dueAmount).toBe('2000.00');
    expect(list.body.summary.leasesWithDue).toBeGreaterThanOrEqual(2);

    // Cross-tenant list never contains A's leases; shop tenant blocked.
    const listB = await http().get('/api/v1/rental/reminders').set(auth(tokenB)).expect(200);
    expect(listB.body.items.some((i: { leaseId: string }) => i.leaseId === lease1.id)).toBe(false);
    await http().get('/api/v1/rental/reminders').set(auth(tokenShop)).expect(403);

    // Bulk mark both + a bogus id: 2 marked, bogus skipped (no leak).
    const marked = await http()
      .post('/api/v1/rental/reminders/mark')
      .set(auth(tokenA))
      .send({ leaseIds: [lease1.id, lease2.id, 'not-a-lease'] })
      .expect(201);
    expect(marked.body.markedCount).toBe(2);
    expect(marked.body.skipped).toEqual(['not-a-lease']);
    const snap = marked.body.marked.find((m: { leaseId: string }) => m.leaseId === lease1.id);
    expect(snap.amountSnapshot).toBe('7000.00');

    const after = await http().get('/api/v1/rental/reminders').set(auth(tokenA)).expect(200);
    const after1 = after.body.items.find((i: { leaseId: string }) => i.leaseId === lease1.id);
    expect(after1.lastRemindedAt).toBeTruthy();
    expect(after1.reminderCount).toBe(1);

    // Cross-tenant mark of A's lease: nothing marked -> 422.
    await http()
      .post('/api/v1/rental/reminders/mark')
      .set(auth(tokenB))
      .send({ leaseIds: [lease1.id] })
      .expect(422);

    // Pay lease1 in full: disappears from due list, mark now 422.
    await http()
      .post(`/api/v1/rental/invoices/${lease1.currentMonthInvoice.id}/payments`)
      .set(auth(tokenA))
      .send({ amount: 7000, method: 'CASH' })
      .expect(201);
    const paid = await http().get('/api/v1/rental/reminders').set(auth(tokenA)).expect(200);
    expect(paid.body.items.some((i: { leaseId: string }) => i.leaseId === lease1.id)).toBe(false);
    await http()
      .post('/api/v1/rental/reminders/mark')
      .set(auth(tokenA))
      .send({ leaseIds: [lease1.id] })
      .expect(422);
    // Empty selection rejected by DTO.
    await http()
      .post('/api/v1/rental/reminders/mark')
      .set(auth(tokenA))
      .send({ leaseIds: [] })
      .expect(400);
  });
});
