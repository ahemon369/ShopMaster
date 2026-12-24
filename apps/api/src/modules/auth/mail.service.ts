import { Injectable, Logger } from '@nestjs/common';
import { loadEnv } from '@shopmaster/config';
import * as nodemailer from 'nodemailer';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Transactional mail for auth links (verification / password reset).
 * Delivery order:
 * - RESEND_API_KEY configured → HTTPS API (api.resend.com). Preferred:
 *   Railway trial/Hobby blocks outbound SMTP ports (proven 2026-12-25
 *   staging: smtp.gmail.com:587 connection timeout after 120s).
 * - Else SMTP_HOST configured → real email via nodemailer, with short
 *   timeouts so auth endpoints never hang on a blocked port.
 * - Otherwise → recorded as an EMAIL Notification row with status FAILED
 *   (when tenant known) plus a structured log line. It is never marked
 *   SENT unless a provider actually accepted it (Phase 13 honesty rule).
 *   The raw link/token is NEVER logged in production; in dev the API
 *   response carries a clearly-named dev field so flows are testable
 *   without a mailbox. Production MUST set RESEND_API_KEY or SMTP_*.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private transporter: nodemailer.Transporter | null = null;

  constructor(private readonly prisma: PrismaService) {}

  private webBaseUrl(): string {
    return (loadEnv().WEB_ORIGIN.split(',')[0] ?? 'http://localhost:3000').replace(/\/$/, '');
  }

  verificationLink(rawToken: string): string {
    return `${this.webBaseUrl()}/verify-email?token=${rawToken}`;
  }

  invitationLink(rawToken: string): string {
    return `${this.webBaseUrl()}/accept-invitation?token=${rawToken}`;
  }

  resetLink(rawToken: string): string {
    return `${this.webBaseUrl()}/reset-password?token=${rawToken}`;
  }

  private fromAddress(): string {
    const env = loadEnv();
    return env.MAIL_FROM ?? env.SMTP_FROM;
  }

  /** Single delivery path for all mail. Honest result — never 'sent'
   * unless the provider accepted the message. */
  private async deliver(
    to: string,
    subject: string,
    text: string,
  ): Promise<'sent' | 'failed' | 'not_configured'> {
    const env = loadEnv();
    if (env.RESEND_API_KEY) {
      try {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            authorization: `Bearer ${env.RESEND_API_KEY}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ from: this.fromAddress(), to, subject, text }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) {
          const detail = (await res.text().catch(() => '')).slice(0, 300);
          throw new Error(`Resend API ${res.status}: ${detail}`);
        }
        return 'sent';
      } catch (err) {
        this.logger.error(`email failed via Resend to=${to}: ${(err as Error).message}`);
        return 'failed';
      }
    }
    if (env.SMTP_HOST) {
      try {
        this.transporter ??= nodemailer.createTransport({
          host: env.SMTP_HOST,
          port: env.SMTP_PORT,
          secure: env.SMTP_PORT === 465,
          auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
          // Blocked SMTP ports must fail in seconds, not nodemailer's
          // 120s default (auth endpoints await delivery).
          connectionTimeout: 10_000,
          greetingTimeout: 10_000,
          socketTimeout: 20_000,
        });
        await this.transporter.sendMail({ from: this.fromAddress(), to, subject, text });
        return 'sent';
      } catch (err) {
        this.logger.error(`email failed via SMTP to=${to}: ${(err as Error).message}`);
        return 'failed';
      }
    }
    return 'not_configured';
  }

  /** Phase 13: plain notification email. Honest result — 'not_configured'
   * when no provider is set (caller must not record it as sent). */
  async sendPlain(
    to: string,
    subject: string,
    text: string,
  ): Promise<'sent' | 'failed' | 'not_configured'> {
    return this.deliver(to, subject, text);
  }

  async sendAuthEmail(input: {
    to: string;
    subject: string;
    intro: string;
    link: string;
    type: string;
    tenantId?: string | null;
    userId?: string | null;
  }): Promise<void> {
    const env = loadEnv();
    const text = `${input.intro}\n\n${input.link}\n\nIf you did not request this, ignore this email.`;
    const result = await this.deliver(input.to, input.subject, text);
    if (result === 'sent') {
      this.logger.log(`auth email sent type=${input.type} to=${input.to}`);
      return;
    }
    if (result === 'not_configured') {
      this.logger.warn(
        `mail not configured; auth email recorded only type=${input.type} to=${input.to}` +
          (env.NODE_ENV === 'production' ? ' (PRODUCTION: set RESEND_API_KEY or SMTP_*)' : ''),
      );
    } else {
      this.logger.error(`auth email failed type=${input.type} to=${input.to}`);
    }
    if (input.tenantId) {
      await this.prisma.db.notification
        .create({
          data: {
            tenantId: input.tenantId,
            userId: input.userId ?? null,
            type: input.type,
            title: input.subject,
            // Deliberately no link/token in the stored body.
            body:
              result === 'not_configured'
                ? `${input.intro} (email not sent: mail not configured)`
                : `${input.intro} (email delivery failed)`,
            channel: 'EMAIL',
            status: 'FAILED',
            sentAt: new Date(),
          },
        })
        .catch(() => undefined);
    }
  }
}
