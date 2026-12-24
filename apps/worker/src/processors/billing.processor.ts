import { Logger } from '@nestjs/common';
import { prisma } from '@shopmaster/db';
import type { Job } from 'bullmq';

const logger = new Logger('BillingProcessor');
const GRACE_MS = 3 * 24 * 3600 * 1000;

/** Daily subscription expiry sweep (Phase 12): TRIAL/ACTIVE past period
 * end -> PAST_DUE for the 3-day grace -> EXPIRED; cancel-at-period-end ->
 * CANCELLED at period end. Mirrors refreshSubscriptionStatus in the API. */
export async function checkSubscriptionExpirations(now = new Date()): Promise<number> {
  const subs = await prisma.subscription.findMany({
    where: { status: { in: ['TRIAL', 'ACTIVE', 'PAST_DUE'] }, currentPeriodEnd: { lt: now } },
    take: 500,
  });
  let changed = 0;
  for (const sub of subs) {
    const end = sub.currentPeriodEnd!.getTime();
    const status = sub.cancelAtPeriodEnd
      ? 'CANCELLED'
      : now.getTime() > end + GRACE_MS
        ? 'EXPIRED'
        : 'PAST_DUE';
    if (status !== sub.status) {
      await prisma.subscription.update({
        where: { id: sub.id },
        data: { status, ...(status === 'CANCELLED' ? { cancelledAt: now } : {}) },
      });
      changed += 1;
    }
  }
  if (changed) logger.log(`subscription expiry sweep: ${changed} changed`);
  return changed;
}

export async function processBillingJob(job: Job): Promise<{ ok: true; changed: number }> {
  if (job.name !== 'subscription-expiry') return { ok: true, changed: 0 };
  return { ok: true, changed: await checkSubscriptionExpirations() };
}
