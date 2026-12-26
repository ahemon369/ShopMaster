/**
 * Owner daily summary email (Step 2): test endpoint honesty (mail
 * unconfigured locally -> not_configured, never fake SENT), settings
 * toggle round-trip, scheduled-path dedupe via the shared db core.
 * Skipped in CI (no root .env).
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
// Honesty: no mail provider may be configured for this suite.
delete process.env.SMTP_HOST;
delete process.env.RESEND_API_KEY;
const describeLocal = hasLocalEnv && process.env.DATABASE_URL ? describe : describe.skip;

describeLocal('Owner daily summary email (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const email = `daily-summary-${stamp}@test.example`;
  let token = '';
  let tenantId = '';
  const http = () => request(app.getHttpServer());
  const auth = () => ({ Authorization: `Bearer ${token}` });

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

    const reg = await http()
      .post('/api/v1/auth/register')
      .send({
        shopName: `Daily Summary ${stamp}`,
        businessTypeCode: 'GROCERY',
        ownerName: 'Owner',
        email,
        password: 'TestPass123!',
      })
      .expect(201);
    token = reg.body.accessToken;
    tenantId = reg.body.tenant.id;
  });

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: tenantId } }).catch(() => undefined);
    await prisma.user.deleteMany({ where: { email } }).catch(() => undefined);
    await app.close();
  });

  it('settings default dailySummaryEmail=true and toggle persists', async () => {
    const before = await http().get('/api/v1/businesses/current').set(auth()).expect(200);
    expect(before.body.settings.dailySummaryEmail).toBe(true);

    const updated = await http()
      .patch('/api/v1/businesses/current')
      .set(auth())
      .send({ settings: { dailySummaryEmail: false } })
      .expect(200);
    expect(updated.body.settings.dailySummaryEmail).toBe(false);
  });

  it('test endpoint reports not_configured honestly (no fake SENT row)', async () => {
    const res = await http()
      .post('/api/v1/notifications/daily-summary/test')
      .set(auth())
      .send({})
      .expect(200);
    expect(res.body.status).toBe('not_configured');
    expect(res.body.recipients).toEqual([email]);
    expect(res.body.summary.orders).toBe(0);
    expect(res.body.summary.revenuePoisha).toBe(0);

    const { prisma } = await import('@shopmaster/db');
    const rows = await prisma.notification.findMany({
      where: { tenantId, type: 'DAILY_SUMMARY' },
    });
    expect(rows).toHaveLength(0);
  });

  it('scheduled path respects toggle, then dedupes after a sent run', async () => {
    const { prisma, sendDailySummaryForTenant } = await import('@shopmaster/db');
    const sender = jest.fn(async () => 'sent' as const);

    // Toggle is off from the previous test.
    const skipped = await sendDailySummaryForTenant(prisma, tenantId, { emailSender: sender });
    expect(skipped.status).toBe('skipped_disabled');
    expect(sender).not.toHaveBeenCalled();

    await http()
      .patch('/api/v1/businesses/current')
      .set(auth())
      .send({ settings: { dailySummaryEmail: true } })
      .expect(200);

    const first = await sendDailySummaryForTenant(prisma, tenantId, { emailSender: sender });
    expect(first.status).toBe('sent');
    const second = await sendDailySummaryForTenant(prisma, tenantId, { emailSender: sender });
    expect(second.status).toBe('duplicate');
    expect(sender).toHaveBeenCalledTimes(1);

    const rows = await prisma.notification.findMany({
      where: { tenantId, type: 'DAILY_SUMMARY', channel: 'EMAIL' },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe('SENT');
  });
});
