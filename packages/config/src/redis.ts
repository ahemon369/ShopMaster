import IORedis, { type RedisOptions } from 'ioredis';

/**
 * BullMQ-compatible Redis connection options.
 * - `maxRetriesPerRequest: null` is required by BullMQ blocking commands.
 * - `enableReadyCheck: false` is recommended for Upstash (managed Redis
 *   may not support the INFO-based ready check the same way).
 * - TLS is enabled automatically by ioredis for `rediss://` URLs (Upstash).
 * - Retry backoff caps at 10s so a Redis outage degrades gracefully
 *   instead of crashing the API/worker or hammering the provider.
 */
export function redisOptions(): RedisOptions {
  return {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    // Slow exponential backoff (cap 60s): when the provider rejects
    // commands (e.g. Upstash free-tier monthly request limit), fast
    // reconnects only burn more requests and spam logs.
    retryStrategy: (attempt: number) => Math.min(1_000 * 2 ** Math.min(attempt, 6), 60_000),
    reconnectOnError: (err: Error) => err.message.includes('READONLY'),
  };
}

/** Throttle repeated identical error logs to at most one per minute. */
const lastErrorLogAt = new Map<string, number>();
export function logRedisErrorThrottled(label: string, message: string): void {
  const key = `${label}:${message}`;
  const now = Date.now();
  if (now - (lastErrorLogAt.get(key) ?? 0) < 60_000) return;
  lastErrorLogAt.set(key, now);
  console.error(`[redis:${label}] connection error: ${message}`);
}

export function createRedisConnection(
  redisUrl: string,
  label: string,
  options: { failFast?: boolean } = {},
): IORedis {
  // Phase 15: failFast clients (rate limiting, health) must error quickly
  // when Redis is down so callers' fail-open handling actually engages.
  // The BullMQ defaults (offline queue + unlimited retries) would hang
  // request handlers indefinitely during a Redis outage — observed live.
  const connection = new IORedis(
    redisUrl,
    options.failFast
      ? {
          ...redisOptions(),
          enableOfflineQueue: false,
          maxRetriesPerRequest: 1,
          connectTimeout: 1_000,
          commandTimeout: 1_000,
        }
      : redisOptions(),
  );
  connection.on('error', (err: Error) => {
    // Log (throttled) and keep running: ioredis reconnects with backoff.
    // Never log the URL.
    logRedisErrorThrottled(label, err.message);
  });
  connection.on('ready', () => {
    console.log(`[redis:${label}] connected`);
  });
  return connection;
}
