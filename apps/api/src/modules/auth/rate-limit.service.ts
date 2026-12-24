import { HttpException, HttpStatus, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { createRedisConnection } from '@shopmaster/config';
type RedisClient = ReturnType<typeof createRedisConnection>;

/**
 * Redis fixed-window rate limiting for auth endpoints.
 * - Login: failed attempts counted per IP+email (default 5 / 15 min → 429);
 *   a successful login clears the counter.
 * - Register/forgot/resend/reset/verify: per-IP cap (default 100 / 15 min).
 * Knobs are read from process.env on every call so tests/ops can override
 * without a rebuild: AUTH_LOGIN_MAX_FAILURES, AUTH_LOGIN_WINDOW_SECONDS,
 * AUTH_RATE_LIMIT_MAX, AUTH_RATE_LIMIT_WINDOW_SECONDS.
 * Fail-open: if Redis is unreachable we log and allow the request — a Redis
 * outage must not lock every shop out of login. Failures are still audited
 * in the DB by callers where relevant. (Trade-off documented in README.)
 */
@Injectable()
export class RateLimitService implements OnModuleDestroy {
  async onModuleDestroy(): Promise<void> {
    // Close the Redis socket so tests/shutdown don't hang on an open handle.
    await this.redis?.quit().catch(() => undefined);
    this.redis = null;
  }

  private readonly logger = new Logger(RateLimitService.name);
  private redis: RedisClient | null = null;
  private warnedNoRedis = false;

  private client(): RedisClient | null {
    const url = process.env.REDIS_URL;
    if (!url) {
      if (!this.warnedNoRedis) {
        this.logger.warn('REDIS_URL not set; auth rate limiting disabled (fail-open)');
        this.warnedNoRedis = true;
      }
      return null;
    }
    this.redis ??= createRedisConnection(url, 'rate-limit', { failFast: true });
    return this.redis;
  }

  /** Atomic INCR + first-hit EXPIRE (Lua): a crash between the two could
   * otherwise leave a permanent lockout key (Phase 15 audit). */
  private async incrWindow(
    redis: RedisClient,
    key: string,
    windowSeconds: number,
  ): Promise<number> {
    const count = await redis.eval(
      "local c = redis.call('INCR', KEYS[1]); if c == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end; return c",
      1,
      key,
      String(windowSeconds),
    );
    return Number(count);
  }

  private knob(name: string, fallback: number): number {
    const v = Number(process.env[name]);
    return Number.isFinite(v) && v > 0 ? Math.floor(v) : fallback;
  }

  private loginKey(ip: string | undefined, email: string): string {
    return `rl:login-fail:${ip ?? 'unknown'}:${email.trim().toLowerCase()}`;
  }

  private tooMany(retryAfterSeconds: number): HttpException {
    return new HttpException(
      {
        statusCode: 429,
        message: `Too many attempts. Try again in ${retryAfterSeconds} seconds.`,
        retryAfterSeconds,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  async assertLoginAllowed(ip: string | undefined, email: string): Promise<void> {
    const redis = this.client();
    if (!redis) return;
    try {
      const key = this.loginKey(ip, email);
      const accountKey = this.loginKey('account', email);
      const [count, accountCount] = await Promise.all([
        redis.get(key).then((v) => Number(v ?? 0)),
        redis.get(accountKey).then((v) => Number(v ?? 0)),
      ]);
      // Account-wide cap is looser (shared NATs) but stops distributed
      // credential stuffing against one account.
      const accountMax = this.knob('AUTH_LOGIN_ACCOUNT_MAX_FAILURES', 25);
      if (count >= this.knob('AUTH_LOGIN_MAX_FAILURES', 5) || accountCount >= accountMax) {
        const ttl = await redis.ttl(accountCount >= accountMax ? accountKey : key);
        throw this.tooMany(ttl > 0 ? ttl : this.knob('AUTH_LOGIN_WINDOW_SECONDS', 900));
      }
    } catch (err) {
      if (err instanceof HttpException) throw err;
      this.logger.warn(`rate limit check failed (fail-open): ${(err as Error).message}`);
    }
  }

  async recordLoginFailure(ip: string | undefined, email: string): Promise<void> {
    const redis = this.client();
    if (!redis) return;
    try {
      const key = this.loginKey(ip, email);
      await this.incrWindow(redis, key, this.knob('AUTH_LOGIN_WINDOW_SECONDS', 900));
      // Per-account counter as well: distributed IPs cannot stuff one
      // account past the cap (checked in assertLoginAllowed via same key
      // family with ip='account').
      await this.incrWindow(
        redis,
        this.loginKey('account', email),
        this.knob('AUTH_LOGIN_WINDOW_SECONDS', 900),
      );
    } catch (err) {
      this.logger.warn(`rate limit record failed (fail-open): ${(err as Error).message}`);
    }
  }

  async clearLoginFailures(ip: string | undefined, email: string): Promise<void> {
    const redis = this.client();
    if (!redis) return;
    try {
      await redis.del(this.loginKey(ip, email), this.loginKey('account', email));
    } catch {
      /* fail-open */
    }
  }

  /**
   * Phase 15 generic fixed-window limiter used by the global throttle
   * guard. Env knobs read per call: API_RATE_LIMIT_MAX (default 3000/min
   * per IP — an abuse ceiling, not a UX limit) and
   * API_EXPENSIVE_RATE_LIMIT_MAX (default 120/min for export/import/
   * reports/snapshot/run-checks/callback paths).
   */
  async assertWindowLimit(bucket: string, ip: string | undefined): Promise<void> {
    const redis = this.client();
    if (!redis) return;
    const expensive = bucket === 'expensive';
    const max = this.knob(
      expensive ? 'API_EXPENSIVE_RATE_LIMIT_MAX' : 'API_RATE_LIMIT_MAX',
      expensive ? 120 : 3000,
    );
    const windowSeconds = this.knob('API_RATE_LIMIT_WINDOW_SECONDS', 60);
    try {
      const key = `rl:api:${bucket}:${ip ?? 'unknown'}`;
      const count = await this.incrWindow(redis, key, windowSeconds);
      if (count > max) {
        const ttl = await redis.ttl(key);
        throw this.tooMany(ttl > 0 ? ttl : windowSeconds);
      }
    } catch (err) {
      if (err instanceof HttpException) throw err;
      this.logger.warn(`api rate limit check failed (fail-open): ${(err as Error).message}`);
    }
  }

  /** Per-IP fixed window for register/forgot/resend/reset/verify. */
  async assertIpLimit(action: string, ip: string | undefined): Promise<void> {
    const redis = this.client();
    if (!redis) return;
    try {
      const key = `rl:${action}:${ip ?? 'unknown'}`;
      const count = await this.incrWindow(
        redis,
        key,
        this.knob('AUTH_RATE_LIMIT_WINDOW_SECONDS', 900),
      );
      if (count > this.knob('AUTH_RATE_LIMIT_MAX', 100)) {
        const ttl = await redis.ttl(key);
        throw this.tooMany(ttl > 0 ? ttl : this.knob('AUTH_RATE_LIMIT_WINDOW_SECONDS', 900));
      }
    } catch (err) {
      if (err instanceof HttpException) throw err;
      this.logger.warn(`rate limit check failed (fail-open): ${(err as Error).message}`);
    }
  }
}
