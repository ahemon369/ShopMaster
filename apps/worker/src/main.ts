import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { createRedisConnection, loadEnv, logRedisErrorThrottled } from '@shopmaster/config';
import { Queue, Worker } from 'bullmq';
import { processBillingJob } from './processors/billing.processor';
import { processNotificationsJob } from './processors/notifications.processor';
import { processSystemJob } from './processors/system.processor';
import { WorkerModule } from './worker.module';

/**
 * Separate long-running worker process (Railway service: shopmaster-worker).
 * Shares the codebase/packages with the API but deploys and scales
 * independently. Upstash TLS (rediss://) and BullMQ-compatible options come
 * from @shopmaster/config.
 */
async function bootstrap(): Promise<void> {
  const env = loadEnv();
  const logger = new Logger('Worker');
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.enableShutdownHooks();

  if (!env.REDIS_URL) {
    logger.warn('REDIS_URL is not set — worker idle (set it to enable BullMQ processing).');
    await app.close();
    return;
  }

  const connection = createRedisConnection(env.REDIS_URL, 'worker');
  // Upstash free tier = 500k requests/month. BullMQ defaults (drainDelay
  // 5s, stalled check 30s, x3 queues) burned ~160k commands/day and
  // exhausted the quota in 2 days (2026-12-26 incident). Long drain delay
  // does not add job latency: the blocking pop wakes when a job arrives.
  const workerOptions = {
    connection,
    drainDelay: 120,
    stalledInterval: 300_000,
    lockDuration: 120_000,
  };
  const worker = new Worker('system', processSystemJob, workerOptions);
  // Phase 12: daily subscription expiry sweep (02:00 Asia/Dhaka).
  const billingWorker = new Worker('billing', processBillingJob, workerOptions);
  const billingQueue = new Queue('billing', { connection });
  await billingQueue.add('subscription-expiry', {}, {
    repeat: { pattern: '0 2 * * *', tz: 'Asia/Dhaka' },
    jobId: 'subscription-expiry-daily',
  }).catch((err) => logger.warn(`billing repeat job not scheduled: ${err.message}`));
  billingWorker.on('error', (err) => logRedisErrorThrottled('billing-worker', err.message));

  // Phase 13: notification digests — daily 08:00 Asia/Dhaka for all types,
  // hourly subscription-expiry check. Stable repeat job ids = idempotent
  // registration across restarts; dedupe keys make reruns harmless.
  const notificationsWorker = new Worker('notifications', processNotificationsJob, workerOptions);
  const notificationsQueue = new Queue('notifications', { connection });
  await notificationsQueue
    .add('daily-digest', {}, {
      repeat: { pattern: '0 8 * * *', tz: 'Asia/Dhaka' },
      jobId: 'notification-daily-digest',
    })
    .catch((err) => logger.warn(`notification digest job not scheduled: ${err.message}`));
  // Owner daily summary email — yesterday's sales/profit/due to OWNER
  // members, same 08:00 Dhaka slot as the digest, own stable job id.
  await notificationsQueue
    .add('daily-summary', {}, {
      repeat: { pattern: '0 8 * * *', tz: 'Asia/Dhaka' },
      jobId: 'owner-daily-summary',
    })
    .catch((err) => logger.warn(`daily summary job not scheduled: ${err.message}`));
  await notificationsQueue
    .add('subscription-check', {}, {
      repeat: { pattern: '15 * * * *', tz: 'Asia/Dhaka' },
      jobId: 'notification-subscription-hourly',
    })
    .catch((err) => logger.warn(`subscription check job not scheduled: ${err.message}`));
  // Home Rent auto monthly invoices — daily 00:30 Asia/Dhaka (idempotent
  // per lease+month; API also ensures on summary/list load while the
  // worker is paused for the Redis quota).
  await notificationsQueue
    .add('auto-rent-invoices', {}, {
      repeat: { pattern: '30 0 * * *', tz: 'Asia/Dhaka' },
      jobId: 'auto-rent-invoices-daily',
    })
    .catch((err) => logger.warn(`auto rent invoice job not scheduled: ${err.message}`));
  notificationsWorker.on('failed', (job, err) => {
    logger.error(`notifications job ${job?.name} (${job?.id}) failed: ${err.message}`);
  });
  notificationsWorker.on('error', (err) =>
    logRedisErrorThrottled('notifications-worker', err.message),
  );
  logger.log('notification jobs registered (daily 08:00 Asia/Dhaka digest + owner summary, hourly subscription check)');

  worker.on('failed', (job, err) => {
    logger.error(`system job ${job?.name} (${job?.id}) failed: ${err.message}`);
  });
  worker.on('error', (err) => {
    // Connection-level errors: log and let ioredis reconnect with backoff
    // instead of crashing the worker process.
    logRedisErrorThrottled('system-worker', err.message);
  });

  const shutdown = async (): Promise<void> => {
    logger.log('Shutting down worker…');
    await worker.close();
    await billingWorker.close();
    await billingQueue.close();
    await notificationsWorker.close();
    await notificationsQueue.close();
    connection.disconnect();
    await app.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());

  logger.log('ShopMaster worker ready (queues: system, billing, notifications)');
}

void bootstrap();
