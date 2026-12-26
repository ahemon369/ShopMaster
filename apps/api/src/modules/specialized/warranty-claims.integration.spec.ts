/**
 * Warranty claim tracking integration: serial-linked claim lifecycle,
 * walk-in claim, invalid transitions, tenant isolation. Real local PG;
 * skipped in CI (no root .env). Demo tenants/users cleaned up.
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

describeLocal('Warranty claims (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const tenantIds: string[] = [];
  const emails: string[] = [];
  const shops: Record<string, { token: string; branchId: string }> = {};
  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function register(key: string) {
    const email = `wc-${key}-${stamp}@test.example`;
    emails.push(email);
    const reg = await http()
      .post('/api/v1/auth/register')
      .send({
        shopName: `WC ${key} ${stamp}`,
        businessTypeCode: 'ELECTRONICS',
        ownerName: 'Owner',
        email,
        password: 'TestPass123!',
      })
      .expect(201);
    tenantIds.push(reg.body.tenant.id);
    const token = reg.body.accessToken as string;
    const me = await http().get('/api/v1/auth/me').set(auth(token)).expect(200);
    shops[key] = { token, branchId: me.body.branches[0].id };
    return shops[key];
  }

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
    await register('a');
    await register('b');
  }, 120_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: emails } } });
    await app.close();
  }, 60_000);

  it('serial-linked claim: snapshot, in-warranty, lifecycle, serial status sync', async () => {
    const s = shops.a!;
    const imei = `IMEI-WC-${stamp}`;
    const units = await http().get('/api/v1/units').set(auth(s.token)).expect(200);
    const unitId = units.body.find((u: { shortCode: string }) => u.shortCode === 'pcs').id;
    const customer = await http()
      .post('/api/v1/customers')
      .set(auth(s.token))
      .send({ name: 'Karim Rahman', phone: '01812345678' })
      .expect(201);
    const phone = await http()
      .post('/api/v1/products')
      .set(auth(s.token))
      .send({
        unitId,
        branchId: s.branchId,
        name: 'Smartphone WC',
        trackSerial: true,
        warrantyMonths: 12,
        costPricePoisha: 1500000,
        salePricePoisha: 1800000,
        openingQuantity: 1,
        openingSerialNos: [imei],
      })
      .expect(201);
    await http()
      .post('/api/v1/sales')
      .set(auth(s.token))
      .set('Idempotency-Key', `wc-sale-${stamp}`)
      .send({
        branchId: s.branchId,
        customerId: customer.body.id,
        items: [{ productId: phone.body.id, quantity: 1, serialNos: [imei] }],
        payments: [{ method: 'CASH', amount: 18000 }],
      })
      .expect(201);

    const claim = await http()
      .post('/api/v1/warranty-claims')
      .set(auth(s.token))
      .send({ serialNo: imei, issue: 'Display flickering' })
      .expect(201);
    expect(claim.body).toMatchObject({
      claimNo: 'WC-000001',
      productName: 'Smartphone WC',
      serialNo: imei,
      customerName: 'Karim Rahman',
      customerPhone: '01812345678',
      status: 'RECEIVED',
      inWarranty: true,
      serviceCost: '0.00',
    });
    expect(claim.body.serialUnitId).toBeTruthy();
    expect(claim.body.customerId).toBe(customer.body.id);
    const claimId = claim.body.id as string;

    // Serial marked CLAIMED while in service.
    const serials = await http()
      .get(`/api/v1/electronics/serials?search=${imei}`)
      .set(auth(s.token))
      .expect(200);
    expect(serials.body.items[0].status).toBe('CLAIMED');

    // Invalid jumps rejected.
    await http()
      .patch(`/api/v1/warranty-claims/${claimId}/status`)
      .set(auth(s.token))
      .send({ status: 'DELIVERED' })
      .expect(422);
    await http()
      .patch(`/api/v1/warranty-claims/${claimId}/status`)
      .set(auth(s.token))
      .send({ status: 'READY' })
      .expect(422);

    // Edit notes/cost/expected date.
    const edited = await http()
      .patch(`/api/v1/warranty-claims/${claimId}`)
      .set(auth(s.token))
      .send({ resolutionNotes: 'Display replaced', serviceCost: 0 })
      .expect(200);
    expect(edited.body.resolutionNotes).toBe('Display replaced');

    // Forward lifecycle to delivery.
    for (const status of ['IN_SERVICE', 'READY', 'DELIVERED']) {
      const res = await http()
        .patch(`/api/v1/warranty-claims/${claimId}/status`)
        .set(auth(s.token))
        .send({ status })
        .expect(200);
      expect(res.body.status).toBe(status);
    }
    const done = await http()
      .get(`/api/v1/warranty-claims/${claimId}`)
      .set(auth(s.token))
      .expect(200);
    expect(done.body.resolvedAt).toBeTruthy();
    // Terminal: no further transitions or edits.
    await http()
      .patch(`/api/v1/warranty-claims/${claimId}/status`)
      .set(auth(s.token))
      .send({ status: 'IN_SERVICE' })
      .expect(422);
    await http()
      .patch(`/api/v1/warranty-claims/${claimId}`)
      .set(auth(s.token))
      .send({ serviceCost: 100 })
      .expect(422);
    // Serial back to SOLD after delivery.
    const after = await http()
      .get(`/api/v1/electronics/serials?search=${imei}`)
      .set(auth(s.token))
      .expect(200);
    expect(after.body.items[0].status).toBe('SOLD');

    // Tenant isolation: other tenant cannot see or touch the claim,
    // and its serial lookup never links across tenants.
    await http()
      .get(`/api/v1/warranty-claims/${claimId}`)
      .set(auth(shops.b!.token))
      .expect(404);
    const otherList = await http()
      .get('/api/v1/warranty-claims')
      .set(auth(shops.b!.token))
      .expect(200);
    expect(otherList.body.items).toHaveLength(0);
    const crossClaim = await http()
      .post('/api/v1/warranty-claims')
      .set(auth(shops.b!.token))
      .send({
        serialNo: imei,
        productName: 'Unknown phone',
        customerName: 'Walk-in',
        issue: 'No power',
      })
      .expect(201);
    expect(crossClaim.body.serialUnitId).toBeNull();
    expect(crossClaim.body.inWarranty).toBe(false);
    expect(crossClaim.body.claimNo).toBe('WC-000001'); // per-tenant sequence
  });

  it('walk-in claim without serial + reject flow + list filters', async () => {
    const s = shops.a!;
    const claim = await http()
      .post('/api/v1/warranty-claims')
      .set(auth(s.token))
      .send({
        productName: 'Old feature phone',
        customerName: 'Walk-in Customer',
        customerPhone: '01700000000',
        issue: 'Battery swelling',
        serviceCost: 350,
      })
      .expect(201);
    expect(claim.body).toMatchObject({
      claimNo: 'WC-000002',
      inWarranty: false,
      serviceCost: '350.00',
      serialUnitId: null,
    });
    const rejected = await http()
      .patch(`/api/v1/warranty-claims/${claim.body.id}/status`)
      .set(auth(s.token))
      .send({ status: 'REJECTED', resolutionNotes: 'Out of warranty, customer declined paid repair' })
      .expect(200);
    expect(rejected.body.status).toBe('REJECTED');
    expect(rejected.body.resolvedAt).toBeTruthy();

    const filtered = await http()
      .get('/api/v1/warranty-claims?status=REJECTED&search=battery')
      .set(auth(s.token))
      .expect(200);
    // Search matches claim/serial/customer/product, not issue text.
    expect(filtered.body.total).toBe(0);
    const byStatus = await http()
      .get('/api/v1/warranty-claims?status=REJECTED')
      .set(auth(s.token))
      .expect(200);
    expect(byStatus.body.total).toBe(1);
    expect(byStatus.body.counts).toMatchObject({ DELIVERED: 1, REJECTED: 1 });
    const bySearch = await http()
      .get('/api/v1/warranty-claims?search=WC-000002')
      .set(auth(s.token))
      .expect(200);
    expect(bySearch.body.items[0].claimNo).toBe('WC-000002');

    // Missing product/customer snapshots rejected.
    await http()
      .post('/api/v1/warranty-claims')
      .set(auth(s.token))
      .send({ issue: 'Broken' })
      .expect(400);
  });
});
