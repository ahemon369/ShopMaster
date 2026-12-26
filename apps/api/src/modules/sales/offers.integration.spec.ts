/**
 * Season/Eid offers integration (real local PG, skipped in CI):
 * campaign CRUD + computed status/active window, coupon link, audience
 * filters + personalized message, idempotent send log, tenant isolation.
 * No SMS is sent — WhatsApp wa.me is client-side, log only.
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

describeLocal('Offers (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const ownerA = { email: `offer-a-${stamp}@test.example`, password: 'password-a-123' };
  const ownerB = { email: `offer-b-${stamp}@test.example`, password: 'password-b-123' };
  const tenantIds: string[] = [];
  let tokenA = '';
  let tokenB = '';
  let offerId = '';
  let customerId = '';

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const iso = (days: number) => new Date(Date.now() + days * 86400_000).toISOString();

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
          businessTypeCode: 'ELECTRONICS',
          ownerName: 'Owner',
          email: owner.email,
          password: owner.password,
        })
        .expect(201);
      tenantIds.push(res.body.tenant.id);
      return res.body.accessToken as string;
    };
    tokenA = await register(ownerA, `Offer Shop A ${stamp}`);
    tokenB = await register(ownerB, `Offer Shop B ${stamp}`);

    const coupon = await http()
      .post('/api/v1/coupons')
      .set(auth(tokenA))
      .send({ code: 'EID10', type: 'PERCENT', value: 10 })
      .expect(201);

    const c1 = await http()
      .post('/api/v1/customers')
      .set(auth(tokenA))
      .send({ name: 'Loyalty Rahim', phone: '01700000011' })
      .expect(201);
    customerId = c1.body.id;
    await http()
      .post('/api/v1/customers')
      .set(auth(tokenA))
      .send({ name: 'No Phone', })
      .expect(201);
    const { prisma } = await import('@shopmaster/db');
    await prisma.customer.update({
      where: { id: customerId },
      data: { loyaltyPoints: 25, currentBalance: 500 },
    });

    const offer = await http()
      .post('/api/v1/offers')
      .set(auth(tokenA))
      .send({
        title: 'Eid Offer',
        message: 'Assalamu alaikum {name}, {shop}-e {offer}! Coupon: {coupon}',
        discountText: '10% off',
        couponId: coupon.body.id,
        startsAt: iso(-1),
        endsAt: iso(7),
        isPublished: true,
      })
      .expect(201);
    offerId = offer.body.id;
    expect(offer.body.status).toBe('ACTIVE');
    expect(offer.body.couponCode).toBe('EID10');
  }, 120_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: [ownerA.email, ownerB.email] } } });
    await app.close();
  }, 60_000);

  it('active banner + audience filters + personalized message', async () => {
    const active = await http().get('/api/v1/offers/active').set(auth(tokenA)).expect(200);
    expect(active.body.items).toHaveLength(1);
    expect(active.body.items[0].title).toBe('Eid Offer');

    const all = await http()
      .get(`/api/v1/offers/${offerId}/audience?filter=all`)
      .set(auth(tokenA))
      .expect(200);
    expect(all.body.items).toHaveLength(1); // phone-less excluded
    expect(all.body.items[0].message).toContain('Loyalty Rahim');
    expect(all.body.items[0].message).toContain('10% off');
    expect(all.body.items[0].message).toContain('EID10');
    expect(all.body.progress).toEqual({ sent: 0, total: 1 });

    for (const filter of ['loyalty', 'due']) {
      const res = await http()
        .get(`/api/v1/offers/${offerId}/audience?filter=${filter}`)
        .set(auth(tokenA))
        .expect(200);
      expect(res.body.items).toHaveLength(1);
    }
    const wholesale = await http()
      .get(`/api/v1/offers/${offerId}/audience?filter=wholesale`)
      .set(auth(tokenA))
      .expect(200);
    expect(wholesale.body.items).toHaveLength(0);
  });

  it('mark sent is idempotent and progress updates', async () => {
    const first = await http()
      .post(`/api/v1/offers/${offerId}/sends`)
      .set(auth(tokenA))
      .send({ customerId })
      .expect(201);
    expect(first.body).toMatchObject({ sentCount: 1, alreadySent: false });
    const again = await http()
      .post(`/api/v1/offers/${offerId}/sends`)
      .set(auth(tokenA))
      .send({ customerId })
      .expect(201);
    expect(again.body).toMatchObject({ sentCount: 1, alreadySent: true });
    const audience = await http()
      .get(`/api/v1/offers/${offerId}/audience`)
      .set(auth(tokenA))
      .expect(200);
    expect(audience.body.progress).toEqual({ sent: 1, total: 1 });
    expect(audience.body.items[0].sent).toBe(true);
  });

  it('draft/ended offers are not active; tenant isolation', async () => {
    const draft = await http()
      .post('/api/v1/offers')
      .set(auth(tokenA))
      .send({
        title: 'Draft Offer',
        message: 'Hello {name} {offer}',
        startsAt: iso(-1),
        endsAt: iso(7),
        isPublished: false,
      })
      .expect(201);
    expect(draft.body.status).toBe('DRAFT');
    const ended = await http()
      .post('/api/v1/offers')
      .set(auth(tokenA))
      .send({
        title: 'Old Offer',
        message: 'Hello {name} {offer}',
        startsAt: iso(-10),
        endsAt: iso(-1),
        isPublished: true,
      })
      .expect(201);
    expect(ended.body.status).toBe('ENDED');
    const active = await http().get('/api/v1/offers/active').set(auth(tokenA)).expect(200);
    expect(active.body.items).toHaveLength(1);

    const listB = await http().get('/api/v1/offers').set(auth(tokenB)).expect(200);
    expect(listB.body.items).toHaveLength(0);
    await http().get(`/api/v1/offers/${offerId}/audience`).set(auth(tokenB)).expect(404);
    await http()
      .post(`/api/v1/offers/${offerId}/sends`)
      .set(auth(tokenB))
      .send({ customerId })
      .expect(404);
  });
});
