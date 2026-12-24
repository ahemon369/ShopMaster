/**
 * Phase 1 integration tests against the real local PostgreSQL.
 * Runs only when a local root .env exists (developer machine / Muse VM);
 * skipped in CI, where the ephemeral DB has no JWT secrets configured.
 * Created tenants/users are deleted afterwards.
 */
import { INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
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

describeLocal('Phase 1 auth + tenancy + RBAC (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const ownerA = { email: `owner-a-${stamp}@test.example`, password: 'password-a-123' };
  const ownerB = { email: `owner-b-${stamp}@test.example`, password: 'password-b-123' };
  const cashier = { email: `cashier-${stamp}@test.example`, password: 'password-c-123' };
  let tokenA = '';
  let tokenB = '';
  let refreshCookieA = '';
  const createdTenantIds: string[] = [];
  const createdEmails = [ownerA.email, ownerB.email, cashier.email];

  const http = () => request(app.getHttpServer());
  const cookieOf = (res: request.Response): string => {
    const header = res.headers['set-cookie']?.[0];
    if (!header) throw new Error('expected sm_refresh Set-Cookie header');
    return header.split(';')[0] ?? header;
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
  }, 60_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: createdTenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: createdEmails } } });
    await app.close();
  }, 60_000);

  it('registers tenant A with owner, default branch and seeded roles', async () => {
    const res = await http()
      .post('/api/v1/auth/register')
      .send({
        shopName: `Shop A ${stamp}`,
        shopType: 'GROCERY',
        ownerName: 'Owner A',
        email: ownerA.email,
        password: ownerA.password,
      })
      .expect(201);
    expect(res.body.accessToken).toBeTruthy();
    expect(res.body.role).toBe('OWNER');
    expect(res.body.permissions).toContain('branch.manage');
    expect(res.headers['set-cookie']?.[0]).toContain('sm_refresh=');
    expect(res.headers['set-cookie']?.[0]).toContain('HttpOnly');
    tokenA = res.body.accessToken;
    refreshCookieA = cookieOf(res);
    createdTenantIds.push(res.body.tenant.id);

    const me = await http()
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);
    expect(me.body.tenant.name).toBe(`Shop A ${stamp}`);
    expect(me.body.branches).toHaveLength(1);
    expect(me.body.branches[0].code).toBe('MAIN');
  });

  it('rejects duplicate email registration', async () => {
    await http()
      .post('/api/v1/auth/register')
      .send({
        shopName: 'Copycat Shop',
        shopType: 'GENERAL',
        ownerName: 'Copy Cat',
        email: ownerA.email,
        password: 'password-x-123',
      })
      .expect(409);
  });

  it('registers tenant B and keeps tenants isolated', async () => {
    const res = await http()
      .post('/api/v1/auth/register')
      .send({
        shopName: `Shop B ${stamp}`,
        shopType: 'PHARMACY',
        ownerName: 'Owner B',
        email: ownerB.email,
        password: ownerB.password,
      })
      .expect(201);
    tokenB = res.body.accessToken;
    createdTenantIds.push(res.body.tenant.id);

    // A creates a branch; B must never see it.
    await http()
      .post('/api/v1/branches')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'A Second Branch', code: 'A2' })
      .expect(201);

    const branchesA = await http()
      .get('/api/v1/branches')
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);
    expect(branchesA.body.map((b: { code: string }) => b.code).sort()).toEqual(['A2', 'MAIN']);

    const branchesB = await http()
      .get('/api/v1/branches')
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(200);
    expect(branchesB.body).toHaveLength(1);
    expect(branchesB.body[0].code).toBe('MAIN');

    // B can reuse code A2 (uniqueness is per-tenant) but sees only its own.
    await http()
      .post('/api/v1/branches')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ name: 'B Second Branch', code: 'A2' })
      .expect(201);

    const membersB = await http()
      .get('/api/v1/members')
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(200);
    expect(membersB.body).toHaveLength(1);
    expect(membersB.body[0].user.email).toBe(ownerB.email);

    // No token / garbage token cannot read tenant data.
    await http().get('/api/v1/branches').expect(401);
    await http().get('/api/v1/branches').set('Authorization', 'Bearer garbage').expect(401);
  });

  it('login works, wrong password is rejected', async () => {
    const res = await http().post('/api/v1/auth/login').send(ownerA).expect(200);
    expect(res.body.accessToken).toBeTruthy();
    await http()
      .post('/api/v1/auth/login')
      .send({ email: ownerA.email, password: 'wrong-password' })
      .expect(401);
  });

  it('refresh rotates and reuse of the old token revokes the family', async () => {
    const first = await http()
      .post('/api/v1/auth/refresh')
      .set('Cookie', refreshCookieA)
      .expect(200);
    const rotatedCookie = cookieOf(first);
    expect(rotatedCookie).not.toBe(refreshCookieA);

    // Replaying the already-rotated token = reuse → 401 and family revoked.
    await http().post('/api/v1/auth/refresh').set('Cookie', refreshCookieA).expect(401);
    // Even the newest token in that family is now dead.
    await http().post('/api/v1/auth/refresh').set('Cookie', rotatedCookie).expect(401);
  });

  it('RBAC: cashier cannot manage branches or list members', async () => {
    const { prisma } = await import('@shopmaster/db');
    const tenantAId = createdTenantIds[0]!;
    const cashierRole = await prisma.role.findFirstOrThrow({
      where: { tenantId: tenantAId, name: 'CASHIER' },
    });
    const mainBranch = await prisma.branch.findFirstOrThrow({
      where: { tenantId: tenantAId, code: 'MAIN' },
    });
    const cashierUser = await prisma.user.create({
      data: {
        email: cashier.email,
        fullName: 'Cashier One',
        passwordHash: await bcrypt.hash(cashier.password, 12),
      },
    });
    const membership = await prisma.membership.create({
      data: { tenantId: tenantAId, userId: cashierUser.id, roleId: cashierRole.id },
    });
    await prisma.membershipBranch.create({
      data: { membershipId: membership.id, branchId: mainBranch.id },
    });

    const login = await http().post('/api/v1/auth/login').send(cashier).expect(200);
    const cashierToken = login.body.accessToken;
    expect(login.body.role).toBe('CASHIER');
    expect(login.body.permissions).not.toContain('branch.manage');

    await http()
      .post('/api/v1/branches')
      .set('Authorization', `Bearer ${cashierToken}`)
      .send({ name: 'Nope', code: 'NOPE' })
      .expect(403);
    await http().get('/api/v1/members').set('Authorization', `Bearer ${cashierToken}`).expect(403);

    // Branch scoping: cashier assigned to MAIN only sees MAIN, not A2.
    const branches = await http()
      .get('/api/v1/branches')
      .set('Authorization', `Bearer ${cashierToken}`)
      .expect(200);
    expect(branches.body.map((b: { code: string }) => b.code)).toEqual(['MAIN']);
  });

  it('logout revokes the refresh token', async () => {
    const login = await http().post('/api/v1/auth/login').send(ownerB).expect(200);
    const cookie = cookieOf(login);
    await http()
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .set('Cookie', cookie)
      .expect(200);
    await http().post('/api/v1/auth/refresh').set('Cookie', cookie).expect(401);
  });

  it('audit log captured auth events', async () => {
    const { prisma } = await import('@shopmaster/db');
    const actions = await prisma.auditLog.findMany({
      where: { tenantId: { in: createdTenantIds } },
      select: { action: true },
    });
    const seen = new Set(actions.map((a) => a.action));
    expect(seen.has('auth.register')).toBe(true);
    expect(seen.has('auth.login')).toBe(true);
    expect(seen.has('auth.logout')).toBe(true);
    expect(seen.has('auth.refresh_reuse_detected')).toBe(true);
  });
});
