import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { createRedisConnection, loadEnv } from '@shopmaster/config';
import { Queue, Worker } from 'bullmq';
import { processBillingJob } from './processors/billing.processor';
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
  const worker = new Worker('system', processSystemJob, { connection });
  // Phase 12: daily subscription expiry sweep (02:00 Asia/Dhaka).
  const billingWorker = new Worker('billing', processBillingJob, { connection });
  const billingQueue = new Queue('billing', { connection });
  await billingQueue.add('subscription-expiry', {}, {
    repeat: { pattern: '0 2 * * *', tz: 'Asia/Dhaka' },
    jobId: 'subscription-expiry-daily',
  }).catch((err) => logger.warn(`billing repeat job not scheduled: ${err.message}`));
  billingWorker.on('error', (err) => logger.error(`billing worker error: ${err.message}`));

  worker.on('failed', (job, err) => {
    logger.error(`system job ${job?.name} (${job?.id}) failed: ${err.message}`);
  });
  worker.on('error', (err) => {
    // Connection-level errors: log and let ioredis reconnect with backoff
    // instead of crashing the worker process.
    logger.error(`worker connection error: ${err.message}`);
  });

  const shutdown = async (): Promise<void> => {
    logger.log('Shutting down worker…');
    await worker.close();
    await billingWorker.close();
    await billingQueue.close();
    connection.disconnect();
    await app.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());

  logger.log('ShopMaster worker ready (queues: system, billing)');
}

void bootstrap();
