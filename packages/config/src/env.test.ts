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
    // APP_ENV defaults to production (fail-closed) even when unset.
    expect(loadEnv(strong).APP_ENV).toBe('production');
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

describe('APP_ENV gateway credential matrix (Phase 16)', () => {
  const strong = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://u:p@db.example.com:5432/shopmaster?sslmode=require',
    REDIS_URL: 'rediss://u:p@redis.example.com:6379',
    JWT_ACCESS_SECRET: 'a'.repeat(48),
    JWT_REFRESH_SECRET: 'b'.repeat(48),
    WEB_ORIGIN: 'https://app.shopmaster.example',
  } as NodeJS.ProcessEnv;
  const gateways = [
    ['SSLCOMMERZ_STORE_ID', 'SSLCOMMERZ_IS_SANDBOX'],
    ['BKASH_APP_KEY', 'BKASH_IS_SANDBOX'],
    ['NAGAD_MERCHANT_ID', 'NAGAD_IS_SANDBOX'],
  ] as const;

  it.each(gateways)('%s: all four APP_ENV x sandbox combinations', (credKey, flagKey) => {
    // production + sandbox credentials => refused (fake money, real plans)
    expect(() =>
      loadEnv({ ...strong, APP_ENV: 'production', [credKey]: 'store', [flagKey]: 'true' }),
    ).toThrow(new RegExp(flagKey));
    // production + live credentials => allowed
    expect(
      loadEnv({ ...strong, APP_ENV: 'production', [credKey]: 'store', [flagKey]: 'false' })
        .APP_ENV,
    ).toBe('production');
    // staging + sandbox credentials => allowed (sandbox testing on staging)
    expect(
      loadEnv({ ...strong, APP_ENV: 'staging', [credKey]: 'store', [flagKey]: 'true' }).APP_ENV,
    ).toBe('staging');
    // staging + live credentials => refused (real money on staging)
    expect(() =>
      loadEnv({ ...strong, APP_ENV: 'staging', [credKey]: 'store', [flagKey]: 'false' }),
    ).toThrow(new RegExp(flagKey));
    // no credentials boots in either APP_ENV (checkout 503s, never fakes)
    expect(loadEnv({ ...strong, APP_ENV: 'staging' }).APP_ENV).toBe('staging');
  });

  it('rejects unknown APP_ENV values', () => {
    expect(() => loadEnv({ ...strong, APP_ENV: 'qa' })).toThrow(/APP_ENV/);
  });
});
