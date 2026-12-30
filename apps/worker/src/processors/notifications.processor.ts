import { Logger } from '@nestjs/common';
import { prisma, runAutoRentInvoices, runDailySummaries, runNotificationChecks } from '@shopmaster/db';
import type { Job } from 'bullmq';
import { emailSender } from './email-sender';

const logger = new Logger('NotificationsProcessor');

/**
 * Phase 13 scheduled notification digests + owner daily summary email.
 * The logic itself lives in @shopmaster/db (shared with the API
 * run-checks / daily-summary test endpoints) and is deduped per
 * tenant/day, so reruns and overlapping schedules are harmless.
 * - daily-digest (08:00 Asia/Dhaka): low stock, expiry, customer/supplier
 *   due, subscription expiry, yesterday's absentees.
 * - daily-summary (08:00 Asia/Dhaka): yesterday's sales/profit/collected/
 *   due/low-stock/top-product email to OWNER members (settings toggle
 *   dailySummaryEmail, default on). Honest SENT/FAILED logging.
 * - subscription-check (hourly): subscription expiry buckets only.
 */
export async function processNotificationsJob(
  job: Job,
): Promise<{ ok: true; created: number; byType: Record<string, number> }> {
  if (job.name === 'subscription-check') {
    const result = await runNotificationChecks(prisma, {
      types: ['SUBSCRIPTION_EXPIRY'],
      emailSender,
    });
    if (result.created) logger.log(`subscription check created ${result.created} notifications`);
    return { ok: true, created: result.created, byType: result.byType };
  }
  if (job.name === 'daily-summary') {
    const result = await runDailySummaries(prisma, { emailSender });
    logger.log(
      `owner daily summary: ${result.tenantsChecked} tenants, sent=${result.sent} ` +
        `failed=${result.failed} notConfigured=${result.notConfigured} ` +
        `duplicates=${result.duplicates} skipped=${result.skipped}`,
    );
    return { ok: true, created: result.sent, byType: { DAILY_SUMMARY: result.sent } };
  }
  if (job.name === 'auto-rent-invoices') {
    const result = await runAutoRentInvoices(prisma);
    logger.log(
      `auto rent invoices: ${result.tenantsChecked} tenants, created=${result.created} skipped=${result.skipped}`,
    );
    return { ok: true, created: result.created, byType: { RENT_INVOICE: result.created } };
  }
  if (job.name === 'daily-digest') {
    const result = await runNotificationChecks(prisma, { emailSender });
    logger.log(
      `daily notification digest: ${result.tenantsChecked} tenants, ${result.created} created ${JSON.stringify(result.byType)}`,
    );
    return { ok: true, created: result.created, byType: result.byType };
  }
  return { ok: true, created: 0, byType: {} };
}
