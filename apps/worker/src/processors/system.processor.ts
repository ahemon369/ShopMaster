import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';

const logger = new Logger('SystemProcessor');

/**
 * `system` queue processor. Phase 0/0.5 proves the BullMQ pipeline with a
 * ping job; real processors (reports, notifications, imports, billing)
 * register as separate queues with their modules. Every job must carry
 * tenantId and processors must re-establish tenant context before touching
 * data (plan §4/§10).
 */
export async function processSystemJob(job: Job): Promise<{ ok: true; job: string }> {
  logger.log(`system job ${job.name} (${job.id}) processed`);
  return { ok: true, job: job.name };
}
