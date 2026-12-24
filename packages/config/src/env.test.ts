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

  it('rejects invalid configuration', () => {
    expect(() => loadEnv({ PORT: 'not-a-number' } as NodeJS.ProcessEnv)).toThrow(
      /Invalid environment/,
    );
  });
});
