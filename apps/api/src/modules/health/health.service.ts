import { Injectable } from '@nestjs/common';
import { createRedisConnection, loadEnv } from '@shopmaster/config';

export type DependencyStatus = 'ok' | 'error' | 'not_configured';

export interface ReadinessStatus {
  status: 'ok' | 'degraded';
  database: DependencyStatus;
  redis: DependencyStatus;
  timestamp: string;
}

const CHECK_TIMEOUT_MS = 3_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms),
    ),
  ]);
}

/**
 * Readiness probe for Railway healthchecks: verifies real DB and Redis
 * connectivity when configured, without failing liveness. Connection
 * strings are never included in responses or logs.
 */
@Injectable()
export class HealthService {
  // Reuse one Redis connection for readiness pings instead of opening a
  // fresh TLS connection (AUTH/CLIENT commands) on every probe — request
  // quota on managed Redis (Upstash free tier) is per command.
  private redisConnection: ReturnType<typeof createRedisConnection> | null = null;

  async readiness(): Promise<ReadinessStatus> {
    const env = loadEnv();
    const [database, redis] = await Promise.all([
      this.checkDatabase(env.DATABASE_URL),
      this.checkRedis(env.REDIS_URL),
    ]);
    const degraded = database === 'error' || redis === 'error';
    return {
      status: degraded ? 'degraded' : 'ok',
      database,
      redis,
      timestamp: new Date().toISOString(),
    };
  }

  private async checkDatabase(databaseUrl?: string): Promise<DependencyStatus> {
    if (!databaseUrl) return 'not_configured';
    try {
      const { prisma } = await import('@shopmaster/db');
      await withTimeout(prisma.$queryRaw`SELECT 1`, CHECK_TIMEOUT_MS);
      return 'ok';
    } catch {
      return 'error';
    }
  }

  private async checkRedis(redisUrl?: string): Promise<DependencyStatus> {
    if (!redisUrl) return 'not_configured';
    if (!this.redisConnection || this.redisConnection.status === 'end') {
      this.redisConnection = createRedisConnection(redisUrl, 'health', { failFast: true });
    }
    const connection = this.redisConnection;
    try {
      // failFast disables the offline queue, so wait for the socket to be
      // ready before pinging (bounded by the same timeout).
      if (connection.status !== 'ready') {
        await withTimeout(
          new Promise<void>((resolve, reject) => {
            connection.once('ready', () => resolve());
            connection.once('error', (err: Error) => reject(err));
          }),
          CHECK_TIMEOUT_MS,
        );
      }
      const pong = await withTimeout(connection.ping(), CHECK_TIMEOUT_MS);
      return pong === 'PONG' ? 'ok' : 'error';
    } catch {
      // Drop the cached connection so the next probe reconnects cleanly
      // (also avoids listener pile-up on a dead socket).
      connection.disconnect();
      if (this.redisConnection === connection) this.redisConnection = null;
      return 'error';
    }
  }
}
