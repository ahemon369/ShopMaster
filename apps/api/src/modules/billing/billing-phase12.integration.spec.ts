/**
 * Phase 12 integration: subscriptions, plan limits/features, gateway
 * callback verification (mocked gateway HTTP — verification logic is real,
 * no payment is faked), super admin. Skipped in CI (no root .env).
 */
import { INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHash, generateKeyPairSync, privateDecrypt, constants } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { AppModule } from '../../app.module';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import {
  GATEWAY_HTTP,
  nagadEncrypt,
  nagadSign,
  verifySslCommerzHash,
  type GatewayHttp,
} from './gateways';

const rootEnvPath = join(__dirname, '../../../../../.env');
const hasLocalEnv = existsSync(rootEnvPath);
if (hasLocalEnv) {
  for (const line of readFileSync(rootEnvPath, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m?.[1] && m[2] !== undefined && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}
// Sandbox-shaped test credentials for SSLCommerz + bKash (mocked HTTP below
// intercepts every call). Nagad intentionally left unconfigured -> 503.
process.env.SSLCOMMERZ_STORE_ID = 'teststore';
process.env.SSLCOMMERZ_STORE_PASSWORD = 'testpass';
process.env.BKASH_APP_KEY = 'testkey';
process.env.BKASH_APP_SECRET = 'testsecret';
process.env.BKASH_USERNAME = 'testuser';
process.env.BKASH_PASSWORD = 'testpass';
delete process.env.NAGAD_MERCHANT_ID;
const describeLocal = hasLocalEnv && process.env.DATABASE_URL ? describe : describe.skip;

/** Mock gateway HTTP: records initiate calls, answers verification. */
class MockGatewayHttp implements GatewayHttp {
  sslTran = '';
  sslAmount = '0';
  validationAmount: string | null = null;
  bkashTran = '';
  bkashAmount = '0';
  async postForm(url: string, form: Record<string, string>) {
    if (url.includes('gwprocess')) {
      this.sslTran = form.tran_id!;
      this.sslAmount = form.total_amount!;
      return { status: 'SUCCESS', GatewayPageURL: 'https://sandbox.sslcommerz.com/pay/test' };
    }
    throw new Error(`unexpected postForm ${url}`);
  }
  async postJson(url: string, body: any) {
    if (url.includes('/token/grant')) return { id_token: 'mock-id-token' };
    if (url.includes('/checkout/create')) {
      this.bkashTran = body.merchantInvoiceNumber;
      this.bkashAmount = body.amount;
      return { paymentID: 'PAY123', bkashURL: 'https://sandbox.bka.sh/pay/test' };
    }
    if (url.includes('/checkout/execute') || url.includes('/payment/status')) {
      return {
        transactionStatus: 'Completed',
        trxID: 'TRX123',
        amount: this.bkashAmount,
        currency: 'BDT',
        merchantInvoiceNumber: this.bkashTran,
      };
    }
    throw new Error(`unexpected postJson ${url}`);
  }
  async getJson(url: string) {
    if (url.includes('validationserverAPI')) {
      return {
        status: 'VALID',
        tran_id: this.sslTran,
        bank_tran_id: 'BANK123',
        amount: this.validationAmount ?? this.sslAmount,
        currency: 'BDT',
      };
    }
    throw new Error(`unexpected getJson ${url}`);
  }
}

function sslHash(body: Record<string, string>, password: string): string {
  // Official SSLCommerz hash_validate_ipn: verify_key fields plus
  // store_passwd=md5(password) as a field, ksort, raw key=value join.
  const data: Record<string, string> = {};
  for (const k of Object.keys(body)) {
    if (!k.startsWith('verify_')) data[k] = body[k]!;
  }
  data.store_passwd = createHash('md5').update(password).digest('hex');
  const str = Object.keys(data)
    .sort()
    .map((k) => `${k}=${data[k]!}`)
    .join('&');
  return createHash('md5').update(str).digest('hex');
}

describeLocal('Phase 12 subscription + super admin + gateways (integration)', () => {
  let app: INestApplication;
  const mockHttp = new MockGatewayHttp();
  const stamp = Date.now().toString(36);
  const tenantIds: string[] = [];
  const emails: string[] = [];
  const shops: Record<string, { token: string; tenantId: string; email: string; userId: string }> =
    {};
  const http = () => request(app.getHttpServer());
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

  async function register(key: string, category: string) {
    const email = `p12-${key}-${stamp}@test.example`;
    emails.push(email);
    const reg = await http()
      .post('/api/v1/auth/register')
      .send({
        shopName: `P12 ${key} ${stamp}`,
        businessTypeCode: category,
        ownerName: 'Owner',
        email,
        password: 'password123',
      })
      .expect(201);
    tenantIds.push(reg.body.tenant.id);
    shops[key] = {
      token: reg.body.accessToken,
      tenantId: reg.body.tenant.id,
      email,
      userId: reg.body.user.id,
    };
    return shops[key]!;
  }
  async function relogin(key: string) {
    const s = shops[key]!;
    const res = await http()
      .post('/api/v1/auth/login')
      .send({ email: s.email, password: 'password123' })
      .expect(200);
    s.token = res.body.accessToken;
    return s;
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(GATEWAY_HTTP)
      .useValue(mockHttp)
      .compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    await register('a', 'RESTAURANT');
    await register('b', 'GROCERY');
    await register('c', 'OTHER');
    // Make A platform super admin (operator DB action) + fresh token claim.
    const { prisma } = await import('@shopmaster/db');
    await prisma.user.update({ where: { id: shops.a!.userId }, data: { isPlatformAdmin: true } });
    await relogin('a');
  }, 120_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: emails } } });
    await prisma.subscriptionPlan.deleteMany({ where: { code: { startsWith: 'TESTPLAN' } } });
    await app.close();
  }, 60_000);

  it('plans are Starter/Basic/Business/Enterprise; register starts Business trial', async () => {
    const plans = await http().get('/api/v1/billing/plans').expect(200);
    expect(plans.body.map((p: any) => p.code)).toEqual([
      'STARTER',
      'BASIC',
      'BUSINESS',
      'ENTERPRISE',
    ]);
    expect(plans.body[0].priceMonthly).toBe('299.00');
    expect(plans.body[0].priceYearly).toBe('2990.00');
    expect(plans.body[3].limits.maxBranches).toBe(-1);
    const sub = await http()
      .get('/api/v1/billing/subscription')
      .set(auth(shops.a!.token))
      .expect(200);
    expect(sub.body.subscription.status).toBe('TRIAL');
    expect(sub.body.subscription.plan.code).toBe('BUSINESS');
    expect(sub.body.usage.branches).toBe(1);
    expect(sub.body.limits.maxUsers).toBe(50);
  });

  it('unconfigured gateway checkout is 503 and activates nothing', async () => {
    const res = await http()
      .post('/api/v1/billing/checkout')
      .set(auth(shops.a!.token))
      .send({ planCode: 'BUSINESS', cycle: 'MONTHLY', gateway: 'NAGAD' })
      .expect(503);
    expect(res.body.error.code).toBe('GATEWAY_NOT_CONFIGURED');
    const payments = await http()
      .get('/api/v1/billing/payments')
      .set(auth(shops.a!.token))
      .expect(200);
    expect(payments.body).toHaveLength(0);
  });

  it('plan limits + feature restriction enforce on Starter, restore on Business', async () => {
    const a = shops.a!;
    await http()
      .post(`/api/v1/platform/businesses/${a.tenantId}/grant-plan`)
      .set(auth(a.token))
      .send({ planCode: 'STARTER', cycle: 'MONTHLY' })
      .expect(201);
    const branch = await http()
      .post('/api/v1/branches')
      .set(auth(a.token))
      .send({ name: 'Second', code: 'SECOND' })
      .expect(403);
    expect(branch.body.error.code).toBe('PLAN_LIMIT_EXCEEDED');
    await http()
      .post('/api/v1/warehouses')
      .set(auth(a.token))
      .send({ name: 'WH', code: 'WH1' })
      .expect(403);
    // Restaurant module excluded from Starter even though category allows it.
    const feat = await http().get('/api/v1/restaurant/tables').set(auth(a.token)).expect(403);
    expect(feat.body.error.code).toBe('FEATURE_NOT_ENABLED');
    await http()
      .post(`/api/v1/platform/businesses/${a.tenantId}/grant-plan`)
      .set(auth(a.token))
      .send({ planCode: 'BUSINESS', cycle: 'MONTHLY' })
      .expect(201);
    await http().get('/api/v1/restaurant/tables').set(auth(a.token)).expect(200);
  });

  it('annual grant with months=12 gives a full 365-day period', async () => {
    const a = shops.a!;
    const granted = await http()
      .post(`/api/v1/platform/businesses/${a.tenantId}/grant-plan`)
      .set(auth(a.token))
      .send({ planCode: 'ENTERPRISE', cycle: 'ANNUAL', months: 12 })
      .expect(201);
    const start = new Date(granted.body.currentPeriodStart).getTime();
    const end = new Date(granted.body.currentPeriodEnd).getTime();
    expect(Math.round((end - start) / 86_400_000)).toBe(365);
  });

  it('prorated upgrade via SSLCommerz verified IPN activates once; replay idempotent', async () => {
    const a = shops.a!;
    await http()
      .post(`/api/v1/platform/businesses/${a.tenantId}/grant-plan`)
      .set(auth(a.token))
      .send({ planCode: 'BASIC', cycle: 'MONTHLY' })
      .expect(201);
    const quote = await http()
      .post('/api/v1/billing/change-plan')
      .set(auth(a.token))
      .send({ planCode: 'BUSINESS', cycle: 'MONTHLY' })
      .expect(201);
    expect(quote.body.action).toBe('UPGRADE');
    expect(Number(quote.body.amountDue)).toBeGreaterThan(490);
    expect(Number(quote.body.amountDue)).toBeLessThanOrEqual(500);
    const before = await http().get('/api/v1/billing/subscription').set(auth(a.token)).expect(200);
    const checkout = await http()
      .post('/api/v1/billing/checkout')
      .set(auth(a.token))
      .send({ planCode: 'BUSINESS', cycle: 'MONTHLY', gateway: 'SSLCOMMERZ' })
      .expect(201);
    expect(checkout.body.redirectUrl).toContain('sslcommerz');
    // Plan must NOT change before verified callback.
    const mid = await http().get('/api/v1/billing/subscription').set(auth(a.token)).expect(200);
    expect(mid.body.subscription.plan.code).toBe('BASIC');
    const body: Record<string, string> = {
      tran_id: checkout.body.tranId,
      val_id: 'VAL1',
      amount: checkout.body.amount,
      currency: 'BDT',
      status: 'VALID',
    };
    body.verify_key = Object.keys(body).join(',');
    body.verify_sign = sslHash(body, 'testpass');
    expect(verifySslCommerzHash(body, 'testpass')).toBe(true);
    // Phase 15 audit: IPN + success race concurrently — exactly one
    // caller may claim/activate (atomic CAS), the other is a replay.
    const [ipn, success] = await Promise.all([
      http().post('/api/v1/billing/callbacks/sslcommerz/ipn').type('form').send(body),
      http().post('/api/v1/billing/callbacks/sslcommerz/success').type('form').send(body),
    ]);
    expect(ipn.status).toBe(201);
    expect(success.status).toBe(201);
    expect(ipn.body.status).toBe('PAID');
    expect(success.body.status).toBe('PAID');
    expect([ipn.body.alreadyProcessed, success.body.alreadyProcessed].sort()).toEqual([
      false,
      true,
    ]);
    const after = await http().get('/api/v1/billing/subscription').set(auth(a.token)).expect(200);
    expect(after.body.subscription.plan.code).toBe('BUSINESS');
    expect(after.body.subscription.status).toBe('ACTIVE');
    // Prorated upgrade keeps the original period end.
    expect(after.body.subscription.currentPeriodEnd).toBe(
      before.body.subscription.currentPeriodEnd,
    );
    const replay = await http()
      .post('/api/v1/billing/callbacks/sslcommerz/ipn')
      .type('form')
      .send(body)
      .expect(201);
    expect(replay.body.alreadyProcessed).toBe(true);
    const afterReplay = await http()
      .get('/api/v1/billing/subscription')
      .set(auth(a.token))
      .expect(200);
    expect(afterReplay.body.subscription.currentPeriodEnd).toBe(
      after.body.subscription.currentPeriodEnd,
    );
  });

  it('SSLCommerz amount mismatch and bad hash never activate', async () => {
    const a = shops.a!;
    const checkout = await http()
      .post('/api/v1/billing/checkout')
      .set(auth(a.token))
      .send({ planCode: 'ENTERPRISE', cycle: 'MONTHLY', gateway: 'SSLCOMMERZ' })
      .expect(201);
    mockHttp.validationAmount = '1.00';
    const body: Record<string, string> = {
      tran_id: checkout.body.tranId,
      val_id: 'VAL2',
      amount: checkout.body.amount,
      currency: 'BDT',
      status: 'VALID',
    };
    body.verify_key = Object.keys(body).join(',');
    body.verify_sign = sslHash(body, 'testpass');
    const res = await http()
      .post('/api/v1/billing/callbacks/sslcommerz/ipn')
      .type('form')
      .send(body)
      .expect(201);
    expect(res.body.status).toBe('FAILED');
    mockHttp.validationAmount = null;
    const sub = await http().get('/api/v1/billing/subscription').set(auth(a.token)).expect(200);
    expect(sub.body.subscription.plan.code).toBe('BUSINESS');
    // Bad hash on a fresh checkout.
    const co2 = await http()
      .post('/api/v1/billing/checkout')
      .set(auth(a.token))
      .send({ planCode: 'ENTERPRISE', cycle: 'MONTHLY', gateway: 'SSLCOMMERZ' })
      .expect(201);
    const bad: Record<string, string> = {
      tran_id: co2.body.tranId,
      val_id: 'VAL3',
      amount: co2.body.amount,
      currency: 'BDT',
      status: 'VALID',
      verify_key: 'tran_id,val_id,amount',
      verify_sign: 'deadbeef',
    };
    const res2 = await http()
      .post('/api/v1/billing/callbacks/sslcommerz/ipn')
      .type('form')
      .send(bad)
      .expect(201);
    expect(res2.body.status).toBe('FAILED');
    const sub2 = await http().get('/api/v1/billing/subscription').set(auth(a.token)).expect(200);
    expect(sub2.body.subscription.plan.code).toBe('BUSINESS');
  });

  it('bKash callback executes+queries server-side before activating; downgrade scheduled', async () => {
    const a = shops.a!;
    const down = await http()
      .post('/api/v1/billing/change-plan')
      .set(auth(a.token))
      .send({ planCode: 'BASIC', cycle: 'MONTHLY' })
      .expect(201);
    expect(down.body.action).toBe('DOWNGRADE_SCHEDULED');
    expect(down.body.subscription.pendingPlan.code).toBe('BASIC');
    const checkout = await http()
      .post('/api/v1/billing/checkout')
      .set(auth(a.token))
      .send({ planCode: 'BASIC', cycle: 'MONTHLY', gateway: 'BKASH' })
      .expect(201);
    expect(checkout.body.amount).toBe('499.00');
    const cb = await http()
      .get('/api/v1/billing/callbacks/bkash?paymentID=PAY123&status=success')
      .expect(200);
    expect(cb.body.status).toBe('PAID');
    const sub = await http().get('/api/v1/billing/subscription').set(auth(a.token)).expect(200);
    expect(sub.body.subscription.plan.code).toBe('BASIC');
    expect(sub.body.subscription.pendingPlan).toBeNull();
    const invoices = await http().get('/api/v1/billing/invoices').set(auth(a.token)).expect(200);
    expect(invoices.body.some((i: any) => i.status === 'PAID' && i.gateway === 'BKASH')).toBe(true);
    // Cross-tenant: B sees none of A's payments.
    const bPayments = await http()
      .get('/api/v1/billing/payments')
      .set(auth(shops.b!.token))
      .expect(200);
    expect(bPayments.body).toHaveLength(0);
  });

  it('expired subscription is read-only (402 writes), billing still allowed; renewal extends', async () => {
    const { prisma } = await import('@shopmaster/db');
    const a = shops.a!;
    await prisma.subscription.updateMany({
      where: { tenantId: a.tenantId },
      data: { currentPeriodEnd: new Date(Date.now() - 4 * 24 * 3600 * 1000) },
    });
    const sub = await http().get('/api/v1/billing/subscription').set(auth(a.token)).expect(200);
    expect(sub.body.subscription.status).toBe('EXPIRED');
    await http().get('/api/v1/products').set(auth(a.token)).expect(200);
    const write = await http()
      .post('/api/v1/branches')
      .set(auth(a.token))
      .send({ name: 'Nope', code: 'NOPE' })
      .expect(402);
    expect(write.body.error.code).toBe('SUBSCRIPTION_EXPIRED');
    const renew = await http()
      .post('/api/v1/billing/renew')
      .set(auth(a.token))
      .send({})
      .expect(201);
    expect(renew.body.amountDue).toBe('499.00');
    // Manual payment by super admin reactivates (audited, manual=true).
    const manual = await http()
      .post(`/api/v1/platform/businesses/${a.tenantId}/manual-payment`)
      .set(auth(a.token))
      .send({
        planCode: 'BASIC',
        cycle: 'MONTHLY',
        amount: 499,
        method: 'BANK',
        reference: 'TXN-MANUAL-1',
      })
      .expect(201);
    expect(manual.body).toMatchObject({ status: 'PAID', manual: true });
    const after = await http().get('/api/v1/billing/subscription').set(auth(a.token)).expect(200);
    expect(after.body.subscription.status).toBe('ACTIVE');
    expect(new Date(after.body.subscription.currentPeriodEnd).getTime()).toBeGreaterThan(
      Date.now() + 29 * 24 * 3600 * 1000,
    );
  });

  it('super admin: overview/MRR, suspend blocks tenant, plan CRUD, user disable; non-admin 403', async () => {
    const a = shops.a!;
    const b = shops.b!;
    await http().get('/api/v1/platform/overview').set(auth(b.token)).expect(403);
    const before = await http().get('/api/v1/platform/overview').set(auth(a.token)).expect(200);
    expect(before.body.businesses.total).toBeGreaterThanOrEqual(3);
    expect(Number(before.body.revenue.totalCollected)).toBeGreaterThan(0);
    // B is on BUSINESS trial (not counted in MRR). Grant ENTERPRISE annual:
    // MRR delta must be exactly 29990/12 = 2499.17.
    await http()
      .post(`/api/v1/platform/businesses/${b.tenantId}/grant-plan`)
      .set(auth(a.token))
      .send({ planCode: 'ENTERPRISE', cycle: 'ANNUAL' })
      .expect(201);
    const after = await http().get('/api/v1/platform/overview').set(auth(a.token)).expect(200);
    expect(Number(after.body.revenue.mrr) - Number(before.body.revenue.mrr)).toBeCloseTo(
      2499.17,
      1,
    );
    const analytics = await http()
      .get('/api/v1/platform/analytics?months=3')
      .set(auth(a.token))
      .expect(200);
    expect(analytics.body.months).toHaveLength(3);
    // Suspend B: writes and normal reads blocked, billing read allowed.
    await http()
      .post(`/api/v1/platform/businesses/${b.tenantId}/suspend`)
      .set(auth(a.token))
      .send({})
      .expect(201);
    const blocked = await http().get('/api/v1/products').set(auth(b.token)).expect(403);
    expect(blocked.body.error.code).toBe('TENANT_SUSPENDED');
    await http().get('/api/v1/billing/subscription').set(auth(b.token)).expect(200);
    await http()
      .post(`/api/v1/platform/businesses/${b.tenantId}/reactivate`)
      .set(auth(a.token))
      .send({})
      .expect(201);
    await http().get('/api/v1/products').set(auth(b.token)).expect(200);
    // Plan CRUD.
    const code = `TESTPLAN${stamp.toUpperCase()}`;
    const created = await http()
      .post('/api/v1/platform/plans')
      .set(auth(a.token))
      .send({
        code,
        name: 'Test Plan',
        priceMonthly: 100,
        limits: { maxBranches: 1 },
        features: {},
      })
      .expect(201);
    const updated = await http()
      .patch(`/api/v1/platform/plans/${created.body.id}`)
      .set(auth(a.token))
      .send({ priceMonthly: 150 })
      .expect(200);
    expect(updated.body.priceMonthly).toBe('150.00');
    await http().delete(`/api/v1/platform/plans/${created.body.id}`).set(auth(a.token)).expect(200);
    // User disable blocks login; enable restores.
    await http()
      .post(`/api/v1/platform/users/${shops.c!.userId}/disable`)
      .set(auth(a.token))
      .send({})
      .expect(201);
    await http()
      .post('/api/v1/auth/login')
      .send({ email: shops.c!.email, password: 'password123' })
      .expect(401);
    await http()
      .post(`/api/v1/platform/users/${shops.c!.userId}/enable`)
      .set(auth(a.token))
      .send({})
      .expect(201);
    await http()
      .post('/api/v1/auth/login')
      .send({ email: shops.c!.email, password: 'password123' })
      .expect(200);
    const logs = await http()
      .get('/api/v1/platform/audit-logs?action=platform.')
      .set(auth(a.token))
      .expect(200);
    expect(logs.body.total).toBeGreaterThan(3);
    const businesses = await http()
      .get(`/api/v1/platform/businesses?search=P12`)
      .set(auth(a.token))
      .expect(200);
    expect(businesses.body.items.length).toBeGreaterThanOrEqual(3);
  });

  it('Nagad RSA encrypt/sign helpers round-trip (official sensitiveData flow)', () => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pub = publicKey.export({ type: 'spki', format: 'pem' }) as string;
    const priv = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    const plain = JSON.stringify({
      merchantId: 'M1',
      orderId: 'SM-1',
      amount: '499.00',
      challenge: 'abc',
    });
    const cipher = nagadEncrypt(plain, pub);
    const decrypted = privateDecrypt(
      { key: priv, padding: constants.RSA_PKCS1_PADDING },
      Buffer.from(cipher, 'base64'),
    ).toString('utf8');
    expect(decrypted).toBe(plain);
    expect(nagadSign(plain, priv).length).toBeGreaterThan(100);
  });
});
