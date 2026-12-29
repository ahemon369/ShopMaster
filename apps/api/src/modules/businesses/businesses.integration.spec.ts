/**
 * Phase 5 integration tests: multi-tenant businesses, switching, profile/
 * settings, branches, invitations, role assignment — against real local PG.
 * Skipped in CI (no root .env). Created tenants/users deleted afterwards.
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

describeLocal('Phase 5 multi-tenant businesses (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const ownerA = { email: `p5-owner-a-${stamp}@test.example`, password: 'password-a-123' };
  const ownerB = { email: `p5-owner-b-${stamp}@test.example`, password: 'password-b-123' };
  const cashier = { email: `p5-cashier-${stamp}@test.example`, password: 'password-c-123' };
  const admin = { email: `p5-admin-${stamp}@test.example`, password: 'password-d-123' };
  const ghost = { email: `p5-ghost-${stamp}@test.example`, password: 'password-g-123' };
  const createdTenantIds: string[] = [];
  const createdEmails = [ownerA.email, ownerB.email, cashier.email, admin.email, ghost.email];

  let tokenA = ''; // owner A, business 1
  let tokenA2 = ''; // owner A switched into business 2
  let tokenB = '';
  let business1Id = '';
  let business2Id = '';
  let businessBId = '';
  let mainBranchId = '';
  let secondBranchId = '';
  let cashierToken = '';
  let cashierInviteToken = '';
  let ownerAMembershipId = '';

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
  }, 60_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: createdTenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: createdEmails } } });
    await app.close();
  }, 60_000);

  it('business-types lists exactly the 12 canonical categories', async () => {
    const res = await http().get('/api/v1/business-types').expect(200);
    expect(res.body.map((t: { code: string }) => t.code)).toEqual([
      'GROCERY',
      'PHARMACY',
      'CLOTHING',
      'ELECTRONICS',
      'COSMETICS',
      'RESTAURANT',
      'MOBILE_SHOP',
      'SUPER_SHOP',
      'HARDWARE',
      'BOOK_SHOP',
      'HOME_RENT',
      'OTHER',
    ]);
    expect(res.body[1].name).toBe('Pharmacy');
    expect(res.body[1].featureFlags.batchExpiry).toBe(true);
  });

  it('registers with businessTypeCode and creates a second business', async () => {
    const reg = await http()
      .post('/api/v1/auth/register')
      .send({
        shopName: `P5 Grocery ${stamp}`,
        businessTypeCode: 'GROCERY',
        ownerName: 'Owner A',
        email: ownerA.email,
        password: ownerA.password,
      })
      .expect(201);
    tokenA = reg.body.accessToken;
    business1Id = reg.body.tenant.id;
    createdTenantIds.push(business1Id);
    expect(reg.body.tenant.businessType.code).toBe('GROCERY');
    expect(reg.body.tenant.shopType).toBe('GROCERY');

    const second = await http()
      .post('/api/v1/businesses')
      .set(auth(tokenA))
      .send({
        name: `P5 Pharmacy ${stamp}`,
        businessTypeCode: 'PHARMACY',
        branchName: 'Pharmacy Main',
        phone: '+8801712345678',
        city: 'Dhaka',
        logoUrl: 'https://example.com/logo.png',
        settings: { invoicePrefix: 'PH', taxRatePercent: 5 },
      })
      .expect(201);
    business2Id = second.body.id;
    createdTenantIds.push(business2Id);
    expect(second.body.role).toBe('OWNER');
    expect(second.body.businessType.code).toBe('PHARMACY');
    expect(second.body.settings.invoicePrefix).toBe('PH');
    expect(second.body.settings.currency).toBe('BDT');

    const mine = await http().get('/api/v1/businesses').set(auth(tokenA)).expect(200);
    expect(mine.body).toHaveLength(2);
    expect(mine.body[0].isCurrent).toBe(true);
    expect(mine.body[1].branchCount).toBe(1);
    expect(mine.body[1].roleLabel).toBe('Business Owner');
  });

  it('switching issues a token scoped to the new business only', async () => {
    const switched = await http()
      .post('/api/v1/auth/switch-business')
      .set(auth(tokenA))
      .send({ tenantId: business2Id })
      .expect(200);
    tokenA2 = switched.body.accessToken;
    expect(switched.body.tenant.id).toBe(business2Id);

    const me = await http().get('/api/v1/auth/me').set(auth(tokenA2)).expect(200);
    expect(me.body.tenant.id).toBe(business2Id);
    expect(me.body.branches.map((b: { name: string }) => b.name)).toEqual(['Pharmacy Main']);

    // Product created in business 2 is invisible from business 1.
    const units = await http().get('/api/v1/units').set(auth(tokenA2)).expect(200);
    await http()
      .post('/api/v1/products')
      .set(auth(tokenA2))
      .send({
        name: 'Paracetamol 500mg',
        unitId: units.body[0].id,
        costPricePoisha: 100,
        salePricePoisha: 150,
      })
      .expect(201);
    const inB2 = await http().get('/api/v1/products').set(auth(tokenA2)).expect(200);
    expect(inB2.body.total).toBe(1);
    const inB1 = await http().get('/api/v1/products').set(auth(tokenA)).expect(200);
    expect(inB1.body.total).toBe(0);
  });

  it('switching to a non-member business is denied with no token', async () => {
    const regB = await http()
      .post('/api/v1/auth/register')
      .send({
        shopName: `P5 Other ${stamp}`,
        businessTypeCode: 'BOOK_SHOP',
        ownerName: 'Owner B',
        email: ownerB.email,
        password: ownerB.password,
      })
      .expect(201);
    tokenB = regB.body.accessToken;
    businessBId = regB.body.tenant.id;
    createdTenantIds.push(businessBId);
    expect(regB.body.tenant.shopType).toBe('GENERAL'); // legacy mapping

    const denied = await http()
      .post('/api/v1/auth/switch-business')
      .set(auth(tokenA))
      .send({ tenantId: businessBId })
      .expect(403);
    expect(denied.body.accessToken).toBeUndefined();
    await http()
      .post('/api/v1/auth/switch-business')
      .set(auth(tokenB))
      .send({ tenantId: business1Id })
      .expect(403);
  });

  it('profile/settings update validates logo URL and settings keys', async () => {
    await http()
      .patch('/api/v1/businesses/current')
      .set(auth(tokenA))
      .send({ logoUrl: 'not-a-url' })
      .expect(400);
    await http()
      .patch('/api/v1/businesses/current')
      .set(auth(tokenA))
      .send({ settings: { evilKey: true } })
      .expect(400);

    const updated = await http()
      .patch('/api/v1/businesses/current')
      .set(auth(tokenA))
      .send({
        addressLine: 'House 12, Mirpur 10',
        district: 'Dhaka',
        settings: { receiptFooter: 'Dhonnobad!', taxRatePercent: 7.5 },
      })
      .expect(200);
    expect(updated.body.addressLine).toBe('House 12, Mirpur 10');
    expect(updated.body.settings.receiptFooter).toBe('Dhonnobad!');
    expect(updated.body.settings.taxRatePercent).toBe(7.5);
    expect(updated.body.settings.invoicePrefix).toBe('INV'); // default preserved

    const current = await http().get('/api/v1/businesses/current').set(auth(tokenA)).expect(200);
    expect(current.body.id).toBe(business1Id);
  });

  it('branches: create/edit/deactivate with main-branch protection + cross-tenant 404', async () => {
    const branches = await http().get('/api/v1/branches').set(auth(tokenA)).expect(200);
    mainBranchId = branches.body[0].id;

    const created = await http()
      .post('/api/v1/branches')
      .set(auth(tokenA))
      .send({ name: 'Uttara Branch', code: 'UTTARA', address: 'Sector 7' })
      .expect(201);
    secondBranchId = created.body.id;

    const edited = await http()
      .patch(`/api/v1/branches/${secondBranchId}`)
      .set(auth(tokenA))
      .send({ name: 'Uttara Outlet', phone: '+8801812345678' })
      .expect(200);
    expect(edited.body.name).toBe('Uttara Outlet');

    // Cross-tenant: B cannot read A's branch.
    await http().get(`/api/v1/branches/${secondBranchId}`).set(auth(tokenB)).expect(404);
    await http()
      .patch(`/api/v1/branches/${secondBranchId}`)
      .set(auth(tokenB))
      .send({ name: 'Hijack' })
      .expect(404);

    // Main branch cannot be deactivated.
    await http().delete(`/api/v1/branches/${mainBranchId}`).set(auth(tokenA)).expect(400);
  });

  it('invitation: new user accepts, gets role+branch assignment, can login', async () => {
    const roles = await http().get('/api/v1/roles').set(auth(tokenA)).expect(200);
    const cashierRole = roles.body.find((r: { name: string }) => r.name === 'CASHIER');
    expect(cashierRole.label).toBe('Cashier');
    expect(cashierRole.permissions).toContain('sale.create');

    const invite = await http()
      .post('/api/v1/members/invitations')
      .set(auth(tokenA))
      .send({ email: cashier.email, roleId: cashierRole.id, branchIds: [mainBranchId] })
      .expect(201);
    cashierInviteToken = invite.body.devInvitationToken;
    expect(cashierInviteToken).toBeTruthy();

    const pending = await http().get('/api/v1/members/invitations').set(auth(tokenA)).expect(200);
    expect(pending.body.map((i: { email: string }) => i.email)).toContain(cashier.email);

    const accepted = await http()
      .post('/api/v1/auth/accept-invitation')
      .send({ token: cashierInviteToken, name: 'Cashier One', password: cashier.password })
      .expect(200);
    expect(accepted.body.role).toBe('CASHIER');
    expect(accepted.body.tenant.id).toBe(business1Id);
    cashierToken = accepted.body.accessToken;

    // Branch assignment enforced: cashier sees MAIN only, Uttara is 403.
    const seen = await http().get('/api/v1/branches').set(auth(cashierToken)).expect(200);
    expect(seen.body.map((b: { code: string }) => b.code)).toEqual(['MAIN']);
    await http().get(`/api/v1/branches/${secondBranchId}`).set(auth(cashierToken)).expect(403);

    // Cashier cannot manage settings/members.
    await http()
      .patch('/api/v1/businesses/current')
      .set(auth(cashierToken))
      .send({ city: 'Nope' })
      .expect(403);
    await http().get('/api/v1/members').set(auth(cashierToken)).expect(403);

    // Login works and lands in the invited business.
    const login = await http().post('/api/v1/auth/login').send(cashier).expect(200);
    expect(login.body.tenant.id).toBe(business1Id);

    // Reused invitation token fails.
    await http()
      .post('/api/v1/auth/accept-invitation')
      .send({ token: cashierInviteToken, name: 'Again', password: cashier.password })
      .expect(400);
  });

  it('invitation: existing user must prove identity; then multi-business works', async () => {
    const roles = await http().get('/api/v1/roles').set(auth(tokenA)).expect(200);
    const accountantRole = roles.body.find((r: { name: string }) => r.name === 'ACCOUNTANT');
    const invite = await http()
      .post('/api/v1/members/invitations')
      .set(auth(tokenA))
      .send({ email: ownerB.email, roleId: accountantRole.id })
      .expect(201);

    // Token alone is not enough for an existing account.
    await http()
      .post('/api/v1/auth/accept-invitation')
      .send({ token: invite.body.devInvitationToken })
      .expect(401);
    await http()
      .post('/api/v1/auth/accept-invitation')
      .send({ token: invite.body.devInvitationToken, password: 'wrong-password' })
      .expect(401);

    const accepted = await http()
      .post('/api/v1/auth/accept-invitation')
      .send({ token: invite.body.devInvitationToken, password: ownerB.password })
      .expect(200);
    expect(accepted.body.role).toBe('ACCOUNTANT');
    expect(accepted.body.tenant.id).toBe(business1Id);

    // B now belongs to two businesses and can switch between them.
    const mine = await http().get('/api/v1/businesses').set(auth(tokenB)).expect(200);
    expect(mine.body).toHaveLength(2);
    const switched = await http()
      .post('/api/v1/auth/switch-business')
      .set(auth(tokenB))
      .send({ tenantId: business1Id })
      .expect(200);
    expect(switched.body.role).toBe('ACCOUNTANT');
  });

  it('invitation: revoked and expired tokens fail; resend replaces pending', async () => {
    const roles = await http().get('/api/v1/roles').set(auth(tokenA)).expect(200);
    const employeeRole = roles.body.find((r: { name: string }) => r.name === 'EMPLOYEE');

    const first = await http()
      .post('/api/v1/members/invitations')
      .set(auth(tokenA))
      .send({ email: ghost.email, roleId: employeeRole.id })
      .expect(201);
    // Resend: previous pending invite is revoked, only newest works.
    const second = await http()
      .post('/api/v1/members/invitations')
      .set(auth(tokenA))
      .send({ email: ghost.email, roleId: employeeRole.id })
      .expect(201);
    await http()
      .post('/api/v1/auth/accept-invitation')
      .send({ token: first.body.devInvitationToken, name: 'Ghost', password: ghost.password })
      .expect(400);

    // Expire the second invite directly in DB, then accept must fail.
    const { prisma } = await import('@shopmaster/db');
    await prisma.invitation.update({
      where: { id: second.body.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await http()
      .post('/api/v1/auth/accept-invitation')
      .send({ token: second.body.devInvitationToken, name: 'Ghost', password: ghost.password })
      .expect(400);
    const row = await prisma.invitation.findUniqueOrThrow({ where: { id: second.body.id } });
    expect(row.status).toBe('EXPIRED');

    // Explicit revoke path.
    const third = await http()
      .post('/api/v1/members/invitations')
      .set(auth(tokenA))
      .send({ email: ghost.email, roleId: employeeRole.id })
      .expect(201);
    await http()
      .delete(`/api/v1/members/invitations/${third.body.id}`)
      .set(auth(tokenA))
      .expect(200);
    await http()
      .post('/api/v1/auth/accept-invitation')
      .send({ token: third.body.devInvitationToken, name: 'Ghost', password: ghost.password })
      .expect(400);
  });

  it('role assignment protections: non-owner cannot invite/grant OWNER; last owner safe', async () => {
    const roles = await http().get('/api/v1/roles').set(auth(tokenA)).expect(200);
    const adminRole = roles.body.find((r: { name: string }) => r.name === 'ADMIN');
    const ownerRole = roles.body.find((r: { name: string }) => r.name === 'OWNER');

    const invite = await http()
      .post('/api/v1/members/invitations')
      .set(auth(tokenA))
      .send({ email: admin.email, roleId: adminRole.id })
      .expect(201);
    const accepted = await http()
      .post('/api/v1/auth/accept-invitation')
      .send({ token: invite.body.devInvitationToken, name: 'Admin One', password: admin.password })
      .expect(200);
    const adminToken = accepted.body.accessToken as string;

    // Admin (user.manage but not OWNER) cannot invite an Owner...
    await http()
      .post('/api/v1/members/invitations')
      .set(auth(adminToken))
      .send({ email: ghost.email, roleId: ownerRole.id })
      .expect(403);

    const members = await http().get('/api/v1/members').set(auth(tokenA)).expect(200);
    const ownerMember = members.body.find(
      (m: { user: { email: string } }) => m.user.email === ownerA.email,
    );
    ownerAMembershipId = ownerMember.membershipId;
    expect(ownerMember.roleLabel).toBe('Business Owner');

    // ...cannot demote the last Owner...
    await http()
      .patch(`/api/v1/members/${ownerAMembershipId}`)
      .set(auth(adminToken))
      .send({ roleId: adminRole.id })
      .expect(409);
    await http()
      .patch(`/api/v1/members/${ownerAMembershipId}`)
      .set(auth(adminToken))
      .send({ status: 'DISABLED' })
      .expect(409);
    // ...and the owner cannot change their own role.
    await http()
      .patch(`/api/v1/members/${ownerAMembershipId}`)
      .set(auth(tokenA))
      .send({ roleId: adminRole.id })
      .expect(403);

    // Normal assignment works: cashier gets both branches.
    const cashierMember = members.body.find(
      (m: { user: { email: string } }) => m.user.email === cashier.email,
    );
    const updated = await http()
      .patch(`/api/v1/members/${cashierMember.membershipId}`)
      .set(auth(tokenA))
      .send({ branchIds: [mainBranchId, secondBranchId] })
      .expect(200);
    expect(updated.body.branchIds.sort()).toEqual([mainBranchId, secondBranchId].sort());
    const seen = await http().get('/api/v1/branches').set(auth(cashierToken)).expect(200);
    expect(seen.body).toHaveLength(2);
  });

  it('cross-tenant members/roles/invitations isolation', async () => {
    // B acting in own business (tokenB tenant = businessB).
    const rolesA = await http().get('/api/v1/roles').set(auth(tokenA)).expect(200);
    const rolesB = await http().get('/api/v1/roles').set(auth(tokenB)).expect(200);
    expect(rolesB.body.map((r: { id: string }) => r.id)).not.toContain(rolesA.body[0].id);

    // B cannot patch A's member, invite with A's role, or see A's invitations.
    await http()
      .patch(`/api/v1/members/${ownerAMembershipId}`)
      .set(auth(tokenB))
      .send({ status: 'DISABLED' })
      .expect(404);
    await http()
      .post('/api/v1/members/invitations')
      .set(auth(tokenB))
      .send({ email: ghost.email, roleId: rolesA.body[0].id })
      .expect(400);
    const invitesB = await http().get('/api/v1/members/invitations').set(auth(tokenB)).expect(200);
    expect(invitesB.body).toHaveLength(0);

    const membersB = await http().get('/api/v1/members').set(auth(tokenB)).expect(200);
    expect(membersB.body.map((m: { user: { email: string } }) => m.user.email)).toEqual([
      ownerB.email,
    ]);
  });

  it('branch deactivate hides it from lists; reactivation restores', async () => {
    const deactivated = await http()
      .delete(`/api/v1/branches/${secondBranchId}`)
      .set(auth(tokenA))
      .expect(200);
    expect(deactivated.body.isActive).toBe(false);
    const list = await http().get('/api/v1/branches').set(auth(tokenA)).expect(200);
    expect(list.body.map((b: { code: string }) => b.code)).toEqual(['MAIN']);
    await http().get(`/api/v1/branches/${secondBranchId}`).set(auth(tokenA)).expect(404);

    const restored = await http()
      .patch(`/api/v1/branches/${secondBranchId}`)
      .set(auth(tokenA))
      .send({ isActive: true })
      .expect(200);
    expect(restored.body.isActive).toBe(true);
    const list2 = await http().get('/api/v1/branches').set(auth(tokenA)).expect(200);
    expect(list2.body).toHaveLength(2);
  });
});
