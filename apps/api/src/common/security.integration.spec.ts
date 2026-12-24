/**
 * Phase 15 security integration suite (real local PostgreSQL + Redis;
 * auto-skips in CI like the other integration suites).
 *
 * Covers: security headers, CORS allowlist, public-endpoint inventory,
 * cross-tenant IDOR matrix, super-admin isolation, CSRF origin check on
 * the cookie-authenticated refresh endpoint, input-validation matrix,
 * CSV formula-injection sanitization, oversized payload 413, and the
 * expensive-endpoint throttle (429).
 */
import { INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AllExceptionsFilter } from './filters/all-exceptions.filter';
import { applyHttpSecurity } from './security';

const rootEnvPath = join(__dirname, '../../../../.env');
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

describeLocal('Phase 15 security hardening (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const emailA = `sec-a-${stamp}@test.example`;
  const emailB = `sec-b-${stamp}@test.example`;
  let tokenA = '';
  let tokenB = '';
  let cookieA = '';
  let branchA = '';
  const ids: Record<string, string> = {};
  const tenantIds: string[] = [];

  const http = () => request(app.getHttpServer());
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    applyHttpSecurity(app, {});
    app.enableCors({ origin: ['http://localhost:3000'], credentials: true });
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();

    for (const [email, shop] of [
      [emailA, 'Sec Shop A'],
      [emailB, 'Sec Shop B'],
    ] as const) {
      const res = await http()
        .post('/api/v1/auth/register')
        .send({
          shopName: `${shop} ${stamp}`,
          shopType: 'GROCERY',
          ownerName: 'Owner',
          email,
          password: 'password-12345',
        })
        .expect(201);
      tenantIds.push(res.body.tenant.id);
      if (email === emailA) {
        tokenA = res.body.accessToken;
        cookieA = (res.headers['set-cookie']?.[0] ?? '').split(';')[0] ?? '';
      } else {
        tokenB = res.body.accessToken;
      }
    }
    const me = await http().get('/api/v1/auth/me').set(auth(tokenA)).expect(200);
    branchA = me.body.branches[0].id;

    const units = await http().get('/api/v1/units').set(auth(tokenA)).expect(200);
    const unitId = (units.body.items ?? units.body)[0].id;
    const product = await http()
      .post('/api/v1/products')
      .set(auth(tokenA))
      .send({
        name: '=2+5+cmd|calc',
        unitId,
        costPricePoisha: 10000,
        salePricePoisha: 15000,
        branchId: branchA,
        openingQuantity: 10,
      })
      .expect(201);
    ids.product = product.body.id;
    const xss = await http()
      .post('/api/v1/products')
      .set(auth(tokenA))
      .send({ name: '<script>alert(1)</script> Rice', unitId, salePricePoisha: 100 })
      .expect(201);
    ids.xssProduct = xss.body.id;
    ids.customer = (
      await http().post('/api/v1/customers').set(auth(tokenA)).send({ name: 'Cust A' }).expect(201)
    ).body.id;
    ids.supplier = (
      await http().post('/api/v1/suppliers').set(auth(tokenA)).send({ name: 'Supp A' }).expect(201)
    ).body.id;
    ids.employee = (
      await http().post('/api/v1/employees').set(auth(tokenA)).send({ name: 'Emp A' }).expect(201)
    ).body.id;
    ids.bank = (
      await http()
        .post('/api/v1/accounting/bank-accounts')
        .set(auth(tokenA))
        .send({ name: 'Main', bankName: 'Test Bank', accountNumber: '123456789' })
        .expect(201)
    ).body.id;
    const sale = await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .send({
        branchId: branchA,
        items: [{ productId: ids.product, quantity: 1 }],
        payments: [{ method: 'CASH', amount: 150 }],
        idempotencyKey: `sec-sale-${stamp}`,
      })
      .expect(201);
    ids.sale = sale.body.id;
    ids.branch = branchA;
  }, 90_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: [emailA, emailB] } } });
    await app.close();
  }, 60_000);

  it('sets security headers and hides X-Powered-By', async () => {
    const res = await http().get('/api/v1/health').expect(200);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('CORS only echoes allowlisted origins', async () => {
    const evil = await http().get('/api/v1/health').set('Origin', 'https://evil.example');
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
    const good = await http().get('/api/v1/health').set('Origin', 'http://localhost:3000');
    expect(good.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    expect(good.headers['access-control-allow-credentials']).toBe('true');
  });

  it('public endpoints are only the documented inventory', async () => {
    await http().get('/api/v1/health').expect(200);
    await http().get('/api/v1/billing/plans').expect(200);
    await http().get('/api/v1/business-types').expect(200);
    for (const path of [
      '/api/v1/products',
      '/api/v1/sales',
      '/api/v1/customers',
      '/api/v1/suppliers',
      '/api/v1/purchases',
      '/api/v1/employees',
      '/api/v1/accounting/expenses',
      '/api/v1/reports/sales',
      '/api/v1/dashboard/summary',
      '/api/v1/notifications',
      '/api/v1/platform/overview',
      '/api/v1/auth/me',
      '/api/v1/members',
      '/api/v1/inventory',
    ]) {
      const res = await http().get(path);
      expect([401, 403]).toContain(res.status);
    }
  });

  it('cross-tenant IDOR matrix: tenant B cannot read or mutate tenant A resources', async () => {
    const attempts: Array<[string, string, object?]> = [
      ['get', `/api/v1/products/${ids.product}`],
      ['patch', `/api/v1/products/${ids.product}`, { name: 'Hijacked' }],
      ['delete', `/api/v1/products/${ids.product}`],
      ['get', `/api/v1/customers/${ids.customer}`],
      ['get', `/api/v1/suppliers/${ids.supplier}`],
      ['get', `/api/v1/employees/${ids.employee}`],
      ['patch', `/api/v1/employees/${ids.employee}`, { name: 'Hijacked' }],
      ['get', `/api/v1/accounting/bank-accounts/${ids.bank}/ledger`],
      ['patch', `/api/v1/accounting/bank-accounts/${ids.bank}`, { name: 'Hijacked' }],
      ['get', `/api/v1/sales/${ids.sale}`],
      ['get', `/api/v1/branches/${ids.branch}`],
      ['patch', `/api/v1/branches/${ids.branch}`, { name: 'Hijacked' }],
    ];
    for (const [method, path, body] of attempts) {
      const req = (http() as unknown as Record<string, (p: string) => request.Test>)[method]!(
        path,
      ).set(auth(tokenB));
      const res = body ? await req.send(body) : await req;
      expect([403, 404]).toContain(res.status);
    }
    // Resource untouched.
    const check = await http().get(`/api/v1/products/${ids.product}`).set(auth(tokenA)).expect(200);
    expect(check.body.name).toBe('=2+5+cmd|calc');
  });

  it('client-supplied tenantId is ignored (no tenant hopping via body/query)', async () => {
    const res = await http().get(`/api/v1/products?tenantId=${tenantIds[0]}`).set(auth(tokenB));
    // Either the unknown query param is rejected outright (whitelist
    // validation) or it is ignored and tenant B simply sees its own
    // (empty) catalog — never tenant A's product.
    if (res.status === 200) {
      const items = res.body.items ?? res.body;
      expect(items.find((p: { id: string }) => p.id === ids.product)).toBeUndefined();
    } else {
      expect(res.status).toBe(400);
    }
  });

  it('non-super-admin owner cannot reach platform endpoints', async () => {
    await http().get('/api/v1/platform/overview').set(auth(tokenA)).expect(403);
    await http().get('/api/v1/platform/businesses').set(auth(tokenA)).expect(403);
    await http().get('/api/v1/platform/users').set(auth(tokenA)).expect(403);
  });

  it('CSRF: cross-origin refresh is rejected, allowed origin rotates', async () => {
    await http()
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookieA)
      .set('Origin', 'https://evil.example')
      .expect(403);
    const ok = await http()
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookieA)
      .set('Origin', 'http://localhost:3000')
      .expect(200);
    expect(ok.body.accessToken).toBeTruthy();
    cookieA = (ok.headers['set-cookie']?.[0] ?? cookieA).split(';')[0] ?? cookieA;
  });

  it('input validation matrix rejects dangerous values', async () => {
    const units = await http().get('/api/v1/units').set(auth(tokenA)).expect(200);
    const unitId = (units.body.items ?? units.body)[0].id;
    const bad: object[] = [
      { name: 'Neg', unitId, salePricePoisha: -5 },
      { name: 'Huge', unitId, salePricePoisha: 9_999_999_999 },
      { name: 'JS URL', unitId, imageUrl: 'javascript:alert(1)' },
      { name: 'Data URL', unitId, imageUrl: 'data:text/html,<script>1</script>' },
      { name: 'Unknown field', unitId, tenantId: tenantIds[1], isPlatformAdmin: true },
      { name: 'x'.repeat(500), unitId },
    ];
    for (const body of bad) {
      const res = await http().post('/api/v1/products').set(auth(tokenA)).send(body);
      expect(res.status).toBe(400);
    }
    // Discount > 100% on a sale.
    const res = await http()
      .post('/api/v1/sales')
      .set(auth(tokenA))
      .send({
        branchId: branchA,
        items: [{ productId: ids.product, quantity: 1 }],
        invoiceDiscountPercent: 150,
        payments: [],
        idempotencyKey: `sec-bad-${stamp}`,
      });
    expect(res.status).toBe(400);
  });

  it('stored XSS payload is served as inert JSON; CSV export neutralizes formulas', async () => {
    const res = await http()
      .get(`/api/v1/products/${ids.xssProduct}`)
      .set(auth(tokenA))
      .expect(200);
    expect(res.headers['content-type']).toContain('application/json');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.body.name).toContain('<script>');

    const csv = await http().get('/api/v1/products/export.csv').set(auth(tokenA)).expect(200);
    expect(csv.text).toContain("'=2+5+cmd|calc");
    expect(csv.text).not.toMatch(/(^|,)=2\+5/m);
  });

  it('oversized JSON payload is rejected with 413', async () => {
    const res = await http()
      .post('/api/v1/auth/register')
      .send({ shopName: 'x'.repeat(3 * 1024 * 1024) });
    expect(res.status).toBe(413);
  });

  it('binary upload masquerading as CSV is rejected', async () => {
    const res = await http()
      .post('/api/v1/products/import')
      .set(auth(tokenA))
      .attach('file', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01, 0x02]), 'evil.csv');
    expect(res.status).toBe(400);
  });

  it('platform-disabled user cannot re-mint tokens via switch-business', async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.user.update({ where: { email: emailB }, data: { disabledAt: new Date() } });
    try {
      const res = await http()
        .post('/api/v1/auth/switch-business')
        .set(auth(tokenB))
        .send({ tenantId: tenantIds[1] });
      expect(res.status).toBe(403);
      expect(res.body.accessToken).toBeUndefined();
    } finally {
      await prisma.user.update({ where: { email: emailB }, data: { disabledAt: null } });
    }
  });

  it('expensive endpoints are throttled (429)', async () => {
    process.env.API_EXPENSIVE_RATE_LIMIT_MAX = '1';
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 3; i += 1) {
        const res = await http().get('/api/v1/reports/sales').set(auth(tokenA));
        statuses.push(res.status);
      }
      expect(statuses).toContain(429);
    } finally {
      delete process.env.API_EXPENSIVE_RATE_LIMIT_MAX;
    }
  });
});
