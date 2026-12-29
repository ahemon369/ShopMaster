/**
 * Repair/service job card integration (real local PG, skipped in CI):
 * JC numbering, advance + delivery payment money, lifecycle guards,
 * cancel refund, summary, tenant isolation.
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

describeLocal('Service job cards (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const ownerA = { email: `jc-owner-a-${stamp}@test.example`, password: 'password-a-123' };
  const ownerB = { email: `jc-owner-b-${stamp}@test.example`, password: 'password-b-123' };
  const tenantIds: string[] = [];
  let tokenA = '';
  let tokenB = '';
  let branchId = '';
  let customerId = '';
  let technicianId = '';
  let jobId = '';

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

    const register = async (owner: { email: string; password: string }, shop: string) => {
      const res = await http()
        .post('/api/v1/auth/register')
        .send({
          shopName: shop,
          businessTypeCode: 'MOBILE_SHOP',
          ownerName: 'Owner',
          email: owner.email,
          password: owner.password,
        })
        .expect(201);
      tenantIds.push(res.body.tenant.id);
      return res.body.accessToken as string;
    };
    tokenA = await register(ownerA, `JC Shop A ${stamp}`);
    tokenB = await register(ownerB, `JC Shop B ${stamp}`);
    const me = await http().get('/api/v1/auth/me').set(auth(tokenA)).expect(200);
    branchId = me.body.branches[0].id;
    // Owner of a fresh tenant must already hold the new service.* grants.
    expect(me.body.permissions).toContain('service.manage');
    const customer = await http()
      .post('/api/v1/customers')
      .set(auth(tokenA))
      .send({ name: 'JC Customer', phone: '01700000007' })
      .expect(201);
    customerId = customer.body.id;
    const employee = await http()
      .post('/api/v1/employees')
      .set(auth(tokenA))
      .send({
        name: 'JC Technician',
        phone: '01800000007',
        designation: 'Technician',
        salary: 15000,
      })
      .expect(201);
    technicianId = employee.body.id;
  }, 120_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: [ownerA.email, ownerB.email] } } });
    await app.close();
  }, 60_000);

  it('creates JC-000001 with advance payment recorded', async () => {
    const res = await http()
      .post('/api/v1/service-jobs')
      .set(auth(tokenA))
      .send({
        branchId,
        customerId,
        technicianId,
        device: 'Smartphone',
        brand: 'Samsung',
        model: 'Galaxy A56',
        imeiSerial: '356789012345678',
        problem: 'Display broken',
        accessories: 'SIM tray, back cover',
        estimatedCost: 3500,
        advanceAmount: 1000,
        advanceMethod: 'BKASH',
        promisedAt: new Date(Date.now() - 60_000).toISOString(),
      })
      .expect(201);
    jobId = res.body.id;
    expect(res.body.number).toBe('JC-000001');
    expect(res.body.status).toBe('RECEIVED');
    expect(res.body.customerName).toBe('JC Customer');
    expect(res.body.customerPhone).toBe('01700000007');
    expect(res.body.technician.name).toBe('JC Technician');
    expect(res.body.estimatedCost).toBe('3500.00');
    expect(res.body.paidAmount).toBe('1000.00');
    expect(res.body.balanceDue).toBe('2500.00');
    expect(res.body.isOverdue).toBe(true);
    expect(res.body.payments).toHaveLength(1);
    expect(res.body.payments[0]).toMatchObject({
      direction: 'IN',
      method: 'BKASH',
      amount: '1000.00',
    });
    expect(res.body.business.name).toContain('JC Shop A');

    const summary = await http().get('/api/v1/service-jobs/summary').set(auth(tokenA)).expect(200);
    expect(summary.body).toMatchObject({ ready: 0, overdue: 1, inProgress: 1 });
  });

  it('lifecycle guards + final cost, overpayment rejected, delivery collects balance', async () => {
    // Cannot deliver before READY.
    await http()
      .patch(`/api/v1/service-jobs/${jobId}/status`)
      .set(auth(tokenA))
      .send({ status: 'DELIVERED' })
      .expect(422);
    await http()
      .patch(`/api/v1/service-jobs/${jobId}/status`)
      .set(auth(tokenA))
      .send({ status: 'DIAGNOSING', diagnosis: 'Display + frame' })
      .expect(200);
    await http()
      .patch(`/api/v1/service-jobs/${jobId}/status`)
      .set(auth(tokenA))
      .send({ status: 'REPAIRING' })
      .expect(200);
    const ready = await http()
      .patch(`/api/v1/service-jobs/${jobId}/status`)
      .set(auth(tokenA))
      .send({ status: 'READY', finalCost: 4000, partsCost: 2600 })
      .expect(200);
    expect(ready.body.readyAt).toBeTruthy();
    expect(ready.body.finalCost).toBe('4000.00');
    expect(ready.body.balanceDue).toBe('3000.00');
    expect(ready.body.profit).toBe('1400.00');

    // Balance is 3000 — 3000.01 must be rejected, status untouched.
    await http()
      .post(`/api/v1/service-jobs/${jobId}/payments`)
      .set(auth(tokenA))
      .send({ amount: 3000.01, method: 'CASH' })
      .expect(422);

    const delivered = await http()
      .patch(`/api/v1/service-jobs/${jobId}/status`)
      .set(auth(tokenA))
      .send({
        status: 'DELIVERED',
        deliveredTo: 'JC Customer',
        paymentAmount: 3000,
        paymentMethod: 'CASH',
      })
      .expect(200);
    expect(delivered.body.status).toBe('DELIVERED');
    expect(delivered.body.deliveredAt).toBeTruthy();
    expect(delivered.body.paidAmount).toBe('4000.00');
    expect(delivered.body.balanceDue).toBe('0.00');
    expect(delivered.body.payments).toHaveLength(2);

    // Terminal: no more moves, no edit, no delete.
    await http()
      .patch(`/api/v1/service-jobs/${jobId}/status`)
      .set(auth(tokenA))
      .send({ status: 'REPAIRING' })
      .expect(422);
    await http()
      .patch(`/api/v1/service-jobs/${jobId}`)
      .set(auth(tokenA))
      .send({ note: 'x' })
      .expect(409);
    await http().delete(`/api/v1/service-jobs/${jobId}`).set(auth(tokenA)).expect(409);
  });

  it('walk-in job, search by phone, cancel refunds advance via original method', async () => {
    const res = await http()
      .post('/api/v1/service-jobs')
      .set(auth(tokenA))
      .send({
        branchId,
        customerName: 'Walk-in Rahim',
        customerPhone: '01900000007',
        device: 'Laptop',
        problem: 'No power',
        estimatedCost: 2000,
        advanceAmount: 500,
        advanceMethod: 'CASH',
      })
      .expect(201);
    expect(res.body.number).toBe('JC-000002');

    const found = await http()
      .get('/api/v1/service-jobs?search=01900000007')
      .set(auth(tokenA))
      .expect(200);
    expect(found.body.total).toBe(1);
    expect(found.body.items[0].number).toBe('JC-000002');

    const cancelled = await http()
      .patch(`/api/v1/service-jobs/${res.body.id}/status`)
      .set(auth(tokenA))
      .send({ status: 'CANCELLED' })
      .expect(200);
    expect(cancelled.body.status).toBe('CANCELLED');
    expect(cancelled.body.paidAmount).toBe('0.00');
    expect(cancelled.body.payments).toHaveLength(2);
    expect(cancelled.body.payments[1]).toMatchObject({
      direction: 'OUT',
      method: 'CASH',
      amount: '500.00',
    });

    // Cancelled job takes no payment; can be deleted.
    await http()
      .post(`/api/v1/service-jobs/${res.body.id}/payments`)
      .set(auth(tokenA))
      .send({ amount: 100 })
      .expect(409);
    await http().delete(`/api/v1/service-jobs/${res.body.id}`).set(auth(tokenA)).expect(200);
  });

  it('tenant isolation: other tenant cannot see, pay, move or use refs', async () => {
    await http().get(`/api/v1/service-jobs/${jobId}`).set(auth(tokenB)).expect(404);
    await http()
      .patch(`/api/v1/service-jobs/${jobId}/status`)
      .set(auth(tokenB))
      .send({ status: 'CANCELLED' })
      .expect(404);
    await http()
      .post(`/api/v1/service-jobs/${jobId}/payments`)
      .set(auth(tokenB))
      .send({ amount: 100 })
      .expect(404);
    // Cross-tenant customer/technician/branch refs are not found.
    const meB = await http().get('/api/v1/auth/me').set(auth(tokenB)).expect(200);
    await http()
      .post('/api/v1/service-jobs')
      .set(auth(tokenB))
      .send({ branchId: meB.body.branches[0].id, customerId, device: 'Phone', problem: 'x' })
      .expect(404);
    const list = await http().get('/api/v1/service-jobs').set(auth(tokenB)).expect(200);
    expect(list.body.total).toBe(0);
  });
});
