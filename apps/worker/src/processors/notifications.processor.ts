import { Logger } from '@nestjs/common';
import { loadEnv } from '@shopmaster/config';
import { prisma, runNotificationChecks, type EmailSender } from '@shopmaster/db';
import type { Job } from 'bullmq';
import * as nodemailer from 'nodemailer';

const logger = new Logger('NotificationsProcessor');

let transporter: nodemailer.Transporter | null = null;

/** Honest email sender: without SMTP it reports not_configured and the
 * notification stays in-app only (never marked sent). */
const emailSender: EmailSender = async (to, subject, text) => {
  const env = loadEnv();
  if (!env.SMTP_HOST) return 'not_configured';
  try {
    transporter ??= nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_PORT === 465,
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
    });
    await transporter.sendMail({ from: env.SMTP_FROM, to, subject, text });
    return 'sent';
  } catch (err) {
    logger.error(`notification email failed to=${to}: ${(err as Error).message}`);
    return 'failed';
  }
};

/**
 * Phase 13 scheduled notification digests. The check logic itself lives in
 * @shopmaster/db (shared with the API run-checks endpoint) and is deduped
 * per tenant/type/day, so reruns and overlapping schedules are harmless.
 * - daily-digest (08:00 Asia/Dhaka): low stock, expiry, customer/supplier
 *   due, subscription expiry, yesterday's absentees.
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
  if (job.name === 'daily-digest') {
    const result = await runNotificationChecks(prisma, { emailSender });
    logger.log(
      `daily notification digest: ${result.tenantsChecked} tenants, ${result.created} created ${JSON.stringify(result.byType)}`,
    );
    return { ok: true, created: result.created, byType: result.byType };
  }
  return { ok: true, created: 0, byType: {} };
}
