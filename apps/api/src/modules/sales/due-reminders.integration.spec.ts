/**
 * Baki due reminders integration (real local PG, skipped in CI):
 * age/sort/filter/summary, mark-reminded log, tenant isolation.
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

describeLocal('Baki due reminders (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  let tokenA = '';
  let tokenB = '';
  let oldCustomerId = '';
  let newCustomerId = '';
  const http = () => request(app.getHttpServer());

  const register = async (label: string) => {
    const res = await http()
      .post('/api/v1/auth/register')
      .send({
        shopName: `Due ${label} ${stamp}`,
        businessTypeCode: 'GROCERY',
        ownerName: 'Owner',
        email: `due-${label}-${stamp}@test.example`,
        password: 'password-123',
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
    const mk = async (name: string, phone: string, openingBalance: number) => {
      const res = await http()
        .post('/api/v1/customers')
        .set({ Authorization: `Bearer ${tokenA}` })
        .send({ name, phone, openingBalance })
        .expect(201);
      return res.body.id as string;
    };
    oldCustomerId = await mk('Old Due', '01711111111', 1000);
    newCustomerId = await mk('New Due', '01722222222', 500);
    // Backdate opening-balance customers: age falls back to createdAt.
    await prisma.customer.updateMany({
      where: { id: oldCustomerId },
      data: { createdAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000) },
    });
    await prisma.customer.updateMany({
      where: { id: newCustomerId },
      data: { createdAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000) },
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('lists oldest first with summary + filters, marks reminded, tenant-scoped', async () => {
    const authA = { Authorization: `Bearer ${tokenA}` };
    const list = await http().get('/api/v1/customers/due-reminders').set(authA).expect(200);
    expect(list.body.items).toHaveLength(2);
    expect(list.body.items[0].customerId).toBe(oldCustomerId);
    expect(list.body.items[0].ageDays).toBeGreaterThanOrEqual(39);
    expect(list.body.items[1].ageDays).toBeGreaterThanOrEqual(9);
    expect(Number(list.body.summary.totalDue)).toBe(1500);
    expect(list.body.summary.customersWithDue).toBe(2);
    expect(Number(list.body.summary.due30Plus)).toBe(1000);

    const f30 = await http()
      .get('/api/v1/customers/due-reminders?filter=30')
      .set(authA)
      .expect(200);
    expect(f30.body.items).toHaveLength(1);
    expect(f30.body.items[0].customerId).toBe(oldCustomerId);

    await http()
      .post(`/api/v1/customers/${oldCustomerId}/due-reminders`)
      .set(authA)
      .send({ channel: 'WHATSAPP' })
      .expect(201);
    const after = await http().get('/api/v1/customers/due-reminders').set(authA).expect(200);
    expect(after.body.items[0].reminderCount).toBe(1);
    expect(after.body.items[0].lastRemindedAt).toBeTruthy();

    // Tenant B sees none and cannot mark A's customer.
    const authB = { Authorization: `Bearer ${tokenB}` };
    const listB = await http().get('/api/v1/customers/due-reminders').set(authB).expect(200);
    expect(listB.body.items).toHaveLength(0);
    await http()
      .post(`/api/v1/customers/${oldCustomerId}/due-reminders`)
      .set(authB)
      .send({ channel: 'WHATSAPP' })
      .expect(404);
  });
});
