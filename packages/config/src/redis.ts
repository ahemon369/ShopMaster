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
    retryStrategy: (attempt: number) => Math.min(attempt * 500, 10_000),
    reconnectOnError: (err: Error) => err.message.includes('READONLY'),
  };
}

export function createRedisConnection(redisUrl: string, label: string): IORedis {
  const connection = new IORedis(redisUrl, redisOptions());
  connection.on('error', (err: Error) => {
    // Log and keep running: ioredis reconnects with backoff. Never log the URL.
    console.error(`[redis:${label}] connection error: ${err.message}`);
  });
  connection.on('ready', () => {
    console.log(`[redis:${label}] connected`);
  });
  return connection;
}
