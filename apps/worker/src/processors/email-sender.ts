import { Logger } from '@nestjs/common';
import { loadEnv } from '@shopmaster/config';
import type { EmailSender } from '@shopmaster/db';
import * as nodemailer from 'nodemailer';

const logger = new Logger('WorkerEmailSender');

let transporter: nodemailer.Transporter | null = null;

/**
 * Honest worker email sender, same delivery order as the API MailService:
 * - RESEND_API_KEY → HTTPS API (preferred; Railway blocks outbound SMTP).
 * - Else SMTP_HOST → nodemailer with short timeouts.
 * - Otherwise 'not_configured' — callers must not mark anything sent.
 */
export const emailSender: EmailSender = async (to, subject, text) => {
  const env = loadEnv();
  const from = env.MAIL_FROM ?? env.SMTP_FROM;
  if (env.RESEND_API_KEY) {
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${env.RESEND_API_KEY}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ from, to, subject, text }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        const detail = (await res.text().catch(() => '')).slice(0, 300);
        throw new Error(`Resend API ${res.status}: ${detail}`);
      }
      return 'sent';
    } catch (err) {
      logger.error(`email failed via Resend to=${to}: ${(err as Error).message}`);
      return 'failed';
    }
  }
  if (!env.SMTP_HOST) return 'not_configured';
  try {
    transporter ??= nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_PORT === 465,
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
    await transporter.sendMail({ from, to, subject, text });
    return 'sent';
  } catch (err) {
    logger.error(`email failed via SMTP to=${to}: ${(err as Error).message}`);
    return 'failed';
  }
};
