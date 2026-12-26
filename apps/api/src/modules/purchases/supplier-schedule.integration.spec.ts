/**
 * Supplier payment schedule integration (real local PG, skipped in CI):
 * effective due date (promised or oldest+30d), sorting, buckets/filters,
 * summary, promise update, tenant isolation.
 */
import { INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { prisma } from '@shopmaster/db';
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
const DAY = 24 * 60 * 60 * 1000;
const datePlus = (days: number) =>
  new Date(Date.now() + 6 * 60 * 60 * 1000 + days * DAY).toISOString().slice(0, 10);

describeLocal('Supplier payment schedule (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  let tokenA = '';
  let tokenB = '';
  let oldId = '';
  let midId = '';
  let newId = '';
  const http = () => request(app.getHttpServer());

  const register = async (label: string) => {
    const res = await http()
      .post('/api/v1/auth/register')
      .send({
        shopName: `Sched ${label} ${stamp}`,
        businessTypeCode: 'GROCERY',
        ownerName: 'Owner',
        email: `sched-${label}-${stamp}@test.example`,
        password: 'TestPass123!',
      })
      .expect(201);
    return res.body.accessToken as string;
  };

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
    tokenA = await register('a');
    tokenB = await register('b');
    const mk = async (name: string, phone: string, openingBalance: number, ageDays: number) => {
      const res = await http()
        .post('/api/v1/suppliers')
        .set({ Authorization: `Bearer ${tokenA}` })
        .send({ name, phone, openingBalance })
        .expect(201);
      await prisma.supplier.updateMany({
        where: { id: res.body.id },
        data: { createdAt: new Date(Date.now() - ageDays * DAY) },
      });
      return res.body.id as string;
    };
    oldId = await mk('Old Supplier', '01811111111', 1000, 40); // effective -10d overdue
    midId = await mk('Mid Supplier', '01822222222', 500, 25); // effective +5d due7
    newId = await mk('New Supplier', '01833333333', 300, 5); // effective +25d due30
  });

  afterAll(async () => {
    await app?.close();
  });

  it('sorts most urgent first with buckets, summary, filters, promise, tenant scope', async () => {
    const authA = { Authorization: `Bearer ${tokenA}` };
    const list = await http().get('/api/v1/suppliers/payment-schedule').set(authA).expect(200);
    expect(list.body.items.map((i: { supplierId: string }) => i.supplierId)).toEqual([
      oldId,
      midId,
      newId,
    ]);
    expect(list.body.items[0].bucket).toBe('overdue');
    expect(list.body.items[0].daysUntilDue).toBeLessThan(0);
    expect(list.body.items[1].bucket).toBe('due7');
    expect(list.body.items[2].bucket).toBe('due30');
    expect(Number(list.body.summary.totalDue)).toBe(1800);
    expect(list.body.summary.suppliersWithDue).toBe(3);
    expect(Number(list.body.summary.overdueAmount)).toBe(1000);
    expect(Number(list.body.summary.dueThisWeekAmount)).toBe(1500);
    expect(list.body.summary.dueThisWeekCount).toBe(2);

    const overdue = await http()
      .get('/api/v1/suppliers/payment-schedule?filter=overdue')
      .set(authA)
      .expect(200);
    expect(overdue.body.items).toHaveLength(1);
    const week = await http()
      .get('/api/v1/suppliers/payment-schedule?filter=7')
      .set(authA)
      .expect(200);
    expect(week.body.items).toHaveLength(2);
    const month = await http()
      .get('/api/v1/suppliers/payment-schedule?filter=30')
      .set(authA)
      .expect(200);
    expect(month.body.items).toHaveLength(3);

    // Promise date overrides effective due date.
    const promised = datePlus(3);
    const patched = await http()
      .patch(`/api/v1/suppliers/${oldId}/promise`)
      .set(authA)
      .send({ promisedPaymentDate: promised, promisedPaymentNote: 'after Eid sales' })
      .expect(200);
    expect(patched.body.promisedPaymentDate).toBe(promised);
    const after = await http().get('/api/v1/suppliers/payment-schedule').set(authA).expect(200);
    const oldRow = after.body.items.find(
      (i: { supplierId: string }) => i.supplierId === oldId,
    );
    expect(oldRow.effectiveDueDate).toBe(promised);
    expect(oldRow.bucket).toBe('due7');
    expect(oldRow.promisedPaymentNote).toBe('after Eid sales');
    expect(Number(after.body.summary.overdueAmount)).toBe(0);

    // Clear promise restores oldest+30d.
    await http()
      .patch(`/api/v1/suppliers/${oldId}/promise`)
      .set(authA)
      .send({ promisedPaymentDate: null, promisedPaymentNote: null })
      .expect(200);
    const cleared = await http()
      .get('/api/v1/suppliers/payment-schedule?filter=overdue')
      .set(authA)
      .expect(200);
    expect(cleared.body.items).toHaveLength(1);

    // Tenant B sees none and cannot promise A's supplier.
    const authB = { Authorization: `Bearer ${tokenB}` };
    const listB = await http().get('/api/v1/suppliers/payment-schedule').set(authB).expect(200);
    expect(listB.body.items).toHaveLength(0);
    await http()
      .patch(`/api/v1/suppliers/${oldId}/promise`)
      .set(authB)
      .send({ promisedPaymentDate: promised })
      .expect(404);
  });
});
