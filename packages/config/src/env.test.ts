import { describe, expect, it } from 'vitest';
import { loadEnv } from './env';

describe('loadEnv', () => {
  it('parses defaults from a minimal environment', () => {
    const env = loadEnv({ NODE_ENV: 'test' } as NodeJS.ProcessEnv);
    expect(env.PORT).toBe(4000);
    expect(env.WEB_ORIGIN).toBe('http://localhost:3000');
    expect(env.JWT_ACCESS_TTL_SECONDS).toBe(900);
  });

  it('refuses weak/missing secrets in production (Phase 15)', () => {
    expect(() => loadEnv({ NODE_ENV: 'production' } as NodeJS.ProcessEnv)).toThrow(
      /DATABASE_URL|JWT_ACCESS_SECRET/,
    );
    const strong = {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://u:p@db.example.com:5432/shopmaster',
      REDIS_URL: 'rediss://u:p@redis.example.com:6379',
      JWT_ACCESS_SECRET: 'a'.repeat(48),
      JWT_REFRESH_SECRET: 'b'.repeat(48),
      WEB_ORIGIN: 'https://app.shopmaster.example',
    } as NodeJS.ProcessEnv;
    expect(loadEnv(strong).NODE_ENV).toBe('production');
    expect(() => loadEnv({ ...strong, JWT_REFRESH_SECRET: strong.JWT_ACCESS_SECRET })).toThrow(
      /must differ/,
    );
    expect(() => loadEnv({ ...strong, WEB_ORIGIN: 'http://localhost:3000' })).toThrow(/WEB_ORIGIN/);
  });

  it('fails closed when NODE_ENV is forgotten + sandbox/dev-token guards', () => {
    // No NODE_ENV => production defaults => refuses to boot unconfigured.
    expect(() => loadEnv({} as NodeJS.ProcessEnv)).toThrow(/DATABASE_URL|JWT/);
    const strong = {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://u:p@db.example.com:5432/shopmaster',
      REDIS_URL: 'rediss://u:p@redis.example.com:6379',
      JWT_ACCESS_SECRET: 'a'.repeat(40),
      JWT_REFRESH_SECRET: 'b'.repeat(40),
      WEB_ORIGIN: 'https://app.shopmaster.example',
    } as NodeJS.ProcessEnv;
    expect(() => loadEnv({ ...strong, ALLOW_DEV_TOKENS: 'true' })).toThrow(/ALLOW_DEV_TOKENS/);
    expect(() =>
      loadEnv({ ...strong, SSLCOMMERZ_STORE_ID: 'live-store', SSLCOMMERZ_IS_SANDBOX: 'true' }),
    ).toThrow(/SSLCOMMERZ_IS_SANDBOX/);
    expect(
      loadEnv({ ...strong, SSLCOMMERZ_STORE_ID: 'live-store', SSLCOMMERZ_IS_SANDBOX: 'false' })
        .SSLCOMMERZ_IS_SANDBOX,
    ).toBe(false);
    expect(() => loadEnv({ ...strong, JWT_ACCESS_TTL_SECONDS: '86400' })).toThrow(
      /JWT_ACCESS_TTL_SECONDS/,
    );
  });

  it('rejects invalid configuration', () => {
    expect(() => loadEnv({ PORT: 'not-a-number' } as NodeJS.ProcessEnv)).toThrow(
      /Invalid environment/,
    );
  });
});
