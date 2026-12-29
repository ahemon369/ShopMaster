/**
 * Phase 4 auth completion integration tests (real local PostgreSQL + Redis).
 * Skipped in CI like the Phase 1 suite (no local .env / JWT secrets there).
 */
import { INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { AppModule } from '../../app.module';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { prisma } from '@shopmaster/db';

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

describeLocal('Phase 4 auth completion (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const owner = { email: `p4-owner-${stamp}@test.example`, password: 'password-p4-123' };
  const employee = { email: `p4-emp-${stamp}@test.example`, password: 'password-p4-456' };
  const limited = { email: `p4-limit-${stamp}@test.example`, password: 'password-p4-789' };
  let tenantId = '';
  let accessToken = '';
  let refreshCookie = '';
  let verificationToken = '';
  const tenantIds: string[] = [];
  const emails = [owner.email, employee.email, limited.email];

  const http = () => request(app.getHttpServer());
  const cookieOf = (res: request.Response): string => {
    const header = res.headers['set-cookie']?.[0];
    if (!header) throw new Error('expected sm_refresh Set-Cookie');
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
    delete process.env.AUTH_LOGIN_MAX_FAILURES;
    delete process.env.AUTH_LOGIN_WINDOW_SECONDS;
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: emails } } });
    await app.close();
  }, 60_000);

  it('register issues dev verification token; verify flow works, reuse fails', async () => {
    const res = await http()
      .post('/api/v1/auth/register')
      .send({
        shopName: `P4 Shop ${stamp}`,
        shopType: 'GROCERY',
        ownerName: 'P4 Owner',
        email: owner.email,
        password: owner.password,
      })
      .expect(201);
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
    expect(res.body.user.emailVerified).toBe(false);
    expect(res.body.user.isSuperAdmin).toBe(false);
    verificationToken = res.body.devEmailVerificationToken;
    expect(verificationToken).toBeTruthy();
    tenantId = res.body.tenant.id;
    tenantIds.push(tenantId);
    accessToken = res.body.accessToken;
    refreshCookie = cookieOf(res);

    const meBefore = await http()
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    expect(meBefore.body.user.emailVerified).toBe(false);
    expect(JSON.stringify(meBefore.body)).not.toContain('passwordHash');

    await http()
      .post('/api/v1/auth/verify-email')
      .send({ token: 'bogus-token-123456' })
      .expect(400);
    await http().post('/api/v1/auth/verify-email').send({ token: verificationToken }).expect(200);
    // Single-use: replaying the same token fails.
    await http().post('/api/v1/auth/verify-email').send({ token: verificationToken }).expect(400);

    const meAfter = await http()
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    expect(meAfter.body.user.emailVerified).toBe(true);

    // Resend for a verified/unknown email: generic, no dev token leaked.
    const resend = await http()
      .post('/api/v1/auth/resend-verification')
      .send({ email: owner.email })
      .expect(200);
    expect(resend.body.ok).toBe(true);
    expect(resend.body.devEmailVerificationToken).toBeUndefined();
    const resendUnknown = await http()
      .post('/api/v1/auth/resend-verification')
      .send({ email: `nobody-${stamp}@test.example` })
      .expect(200);
    expect(resendUnknown.body.message).toBe(resend.body.message);
  });

  it('EMPLOYEE role seeded with minimal permissions; super-admin guard denies owner', async () => {
    const { prisma } = await import('@shopmaster/db');
    const role = await prisma.role.findFirstOrThrow({
      where: { tenantId, name: 'EMPLOYEE' },
      include: { permissions: { include: { permission: true } } },
    });
    // Phase 11: EMPLOYEE doubles as waiter/kitchen (restaurant view/order/kitchen).
    expect(role.permissions.map((p) => p.permission.key).sort()).toEqual(
      ['dashboard.view', 'restaurant.kitchen', 'restaurant.order', 'restaurant.view'].sort(),
    );

    const empUser = await prisma.user.create({
      data: {
        email: employee.email,
        fullName: 'P4 Employee',
        passwordHash: await bcrypt.hash(employee.password, 12),
        emailVerifiedAt: new Date(),
      },
    });
    await prisma.membership.create({
      data: { tenantId, userId: empUser.id, roleId: role.id },
    });
    const login = await http().post('/api/v1/auth/login').send(employee).expect(200);
    expect(login.body.role).toBe('EMPLOYEE');
    expect([...login.body.permissions].sort()).toEqual(
      ['dashboard.view', 'restaurant.kitchen', 'restaurant.order', 'restaurant.view'].sort(),
    );
    await http()
      .get('/api/v1/members')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .expect(403);

    // Tenant OWNER is not a platform Super Admin.
    await http()
      .get('/api/v1/auth/super-admin-check')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(403);

    // Operator grants platform flag directly in DB (no API can do this).
    await prisma.user.update({
      where: { email: owner.email },
      data: { isPlatformAdmin: true },
    });
    const relogin = await http().post('/api/v1/auth/login').send(owner).expect(200);
    expect(relogin.body.user.isSuperAdmin).toBe(true);
    await http()
      .get('/api/v1/auth/super-admin-check')
      .set('Authorization', `Bearer ${relogin.body.accessToken}`)
      .expect(200);
    await prisma.user.update({
      where: { email: owner.email },
      data: { isPlatformAdmin: false },
    });
  });

  it('sessions: list, revoke one, revoke others', async () => {
    const first = await http()
      .post('/api/v1/auth/login')
      .set('User-Agent', 'P4 Device One')
      .send(owner)
      .expect(200);
    const cookie1 = cookieOf(first);
    const second = await http()
      .post('/api/v1/auth/login')
      .set('User-Agent', 'P4 Device Two')
      .send(owner)
      .expect(200);
    const cookie2 = cookieOf(second);

    const list = await http()
      .get('/api/v1/auth/sessions')
      .set('Authorization', `Bearer ${second.body.accessToken}`)
      .set('Cookie', cookie2)
      .expect(200);
    expect(list.body.length).toBeGreaterThanOrEqual(2);
    // Strictly newest activity first.
    const stamps = list.body.map((x: { lastUsedAt: string | null; createdAt: string }) =>
      new Date(x.lastUsedAt ?? x.createdAt).getTime(),
    );
    expect([...stamps].sort((a, b) => b - a)).toEqual(stamps);
    const current = list.body.find((s: { isCurrent: boolean }) => s.isCurrent);
    expect(current).toBeTruthy();
    expect(current.userAgent).toBe('P4 Device Two');
    const other = list.body.find(
      (s: { isCurrent: boolean; userAgent: string }) =>
        !s.isCurrent && s.userAgent === 'P4 Device One',
    );
    expect(other).toBeTruthy();

    await http()
      .delete(`/api/v1/auth/sessions/${other.familyId}`)
      .set('Authorization', `Bearer ${second.body.accessToken}`)
      .expect(200);
    await http().post('/api/v1/auth/refresh').set('Cookie', cookie1).expect(401);

    const revokeOthers = await http()
      .post('/api/v1/auth/sessions/revoke-others')
      .set('Authorization', `Bearer ${second.body.accessToken}`)
      .set('Cookie', cookie2)
      .send({})
      .expect(200);
    expect(revokeOthers.body.ok).toBe(true);
    // Current session still refreshes.
    const refreshed = await http().post('/api/v1/auth/refresh').set('Cookie', cookie2).expect(200);
    accessToken = refreshed.body.accessToken;
    refreshCookie = cookieOf(refreshed);
    // After refresh, Signed in stays at family start and Last used moves.
    const afterRefresh = await http()
      .get('/api/v1/auth/sessions')
      .set('Authorization', `Bearer ${refreshed.body.accessToken}`)
      .set('Cookie', refreshCookie)
      .expect(200);
    const currentAfter = afterRefresh.body.find((x: { isCurrent: boolean }) => x.isCurrent);
    expect(currentAfter).toBeTruthy();
    expect(new Date(currentAfter.createdAt).getTime()).toBeLessThanOrEqual(
      new Date(currentAfter.lastUsedAt).getTime(),
    );
    expect(currentAfter.familyId).toBe(current.familyId);

    // Activity (not just refresh) moves Last used, throttled to 5 min:
    // fresh login (new family, throttle gate never fired), backdate its
    // lastUsedAt, then an authenticated request touches it — no refresh.
    const third = await http()
      .post('/api/v1/auth/login')
      .set('User-Agent', 'P4 Device Three')
      .send(owner)
      .expect(200);
    const sid = JSON.parse(
      Buffer.from(third.body.accessToken.split('.')[1], 'base64url').toString(),
    ).sid as string;
    expect(sid).toBeTruthy();
    const backdated = new Date(Date.now() - 10 * 60 * 1000);
    await prisma.refreshToken.updateMany({
      where: { familyId: sid, revokedAt: null },
      data: { lastUsedAt: backdated },
    });
    await http()
      .get('/api/v1/auth/sessions')
      .set('Authorization', `Bearer ${third.body.accessToken}`)
      .set('Cookie', cookieOf(third))
      .expect(200);
    const touched = await prisma.refreshToken.findFirst({
      where: { familyId: sid, revokedAt: null },
      orderBy: { lastUsedAt: 'desc' },
      select: { lastUsedAt: true },
    });
    expect(touched?.lastUsedAt?.getTime() ?? 0).toBeGreaterThan(backdated.getTime() + 60_000);
  });
  it('forgot/reset: generic responses, old password+refresh die, token single-use, expired fails', async () => {
    const unknown = await http()
      .post('/api/v1/auth/forgot-password')
      .send({ email: `ghost-${stamp}@test.example` })
      .expect(200);
    expect(unknown.body.ok).toBe(true);
    expect(unknown.body.devPasswordResetToken).toBeUndefined();

    const forgot = await http()
      .post('/api/v1/auth/forgot-password')
      .send({ email: owner.email })
      .expect(200);
    expect(forgot.body.message).toBe(unknown.body.message);
    const resetToken = forgot.body.devPasswordResetToken;
    expect(resetToken).toBeTruthy();

    await http()
      .post('/api/v1/auth/reset-password')
      .send({ token: 'bogus-token-123456', newPassword: 'new-password-999' })
      .expect(400);
    await http()
      .post('/api/v1/auth/reset-password')
      .send({ token: resetToken, newPassword: 'new-password-999' })
      .expect(200);
    // Reuse fails.
    await http()
      .post('/api/v1/auth/reset-password')
      .send({ token: resetToken, newPassword: 'another-password-1' })
      .expect(400);
    // All refresh families revoked; old password dead; new password works.
    await http().post('/api/v1/auth/refresh').set('Cookie', refreshCookie).expect(401);
    await http().post('/api/v1/auth/login').send(owner).expect(401);
    const relogin = await http()
      .post('/api/v1/auth/login')
      .send({ email: owner.email, password: 'new-password-999' })
      .expect(200);
    expect(JSON.stringify(relogin.body)).not.toContain('passwordHash');
    owner.password = 'new-password-999';

    // Expired token fails.
    const { prisma } = await import('@shopmaster/db');
    const user = await prisma.user.findUniqueOrThrow({ where: { email: owner.email } });
    const rawExpired = `expired-${stamp}-token-value`;
    await prisma.authToken.create({
      data: {
        userId: user.id,
        type: 'PASSWORD_RESET',
        tokenHash: createHash('sha256').update(rawExpired).digest('hex'),
        expiresAt: new Date(Date.now() - 60_000),
      },
    });
    await http()
      .post('/api/v1/auth/reset-password')
      .send({ token: rawExpired, newPassword: 'whatever-password-1' })
      .expect(400);
  });

  it('login rate limiting: 429 after cap, succeeds after window expires', async () => {
    const reg = await http()
      .post('/api/v1/auth/register')
      .send({
        shopName: `P4 Limit ${stamp}`,
        shopType: 'GENERAL',
        ownerName: 'Limit Owner',
        email: limited.email,
        password: limited.password,
      })
      .expect(201);
    tenantIds.push(reg.body.tenant.id);

    process.env.AUTH_LOGIN_MAX_FAILURES = '3';
    process.env.AUTH_LOGIN_WINDOW_SECONDS = '2';
    try {
      for (let i = 0; i < 3; i++) {
        await http()
          .post('/api/v1/auth/login')
          .send({ email: limited.email, password: 'wrong-password' })
          .expect(401);
      }
      const blocked = await http().post('/api/v1/auth/login').send(limited).expect(429);
      expect(blocked.body.error?.message ?? blocked.body.message).toMatch(/Too many attempts/);
      await new Promise((r) => setTimeout(r, 2300));
      await http().post('/api/v1/auth/login').send(limited).expect(200);
    } finally {
      delete process.env.AUTH_LOGIN_MAX_FAILURES;
      delete process.env.AUTH_LOGIN_WINDOW_SECONDS;
    }
  }, 30_000);
});
