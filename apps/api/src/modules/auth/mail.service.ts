import { Injectable, Logger } from '@nestjs/common';
import { loadEnv } from '@shopmaster/config';
import * as nodemailer from 'nodemailer';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Transactional mail for auth links (verification / password reset).
 * - SMTP_HOST configured → real email via nodemailer.
 * - Otherwise → recorded as an EMAIL Notification row (when tenant known)
 *   plus a structured log line. The raw link/token is NEVER logged in
 *   production; in dev the API response carries a clearly-named dev field
 *   so flows are testable without a mailbox. Production MUST set SMTP_*.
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
    return `${this.webBaseUrl()}/verify-email?token=${encodeURIComponent(rawToken)}`;
  }

  invitationLink(rawToken: string): string {
    return `${this.webBaseUrl()}/accept-invitation?token=${encodeURIComponent(rawToken)}`;
  }

  resetLink(rawToken: string): string {
    return `${this.webBaseUrl()}/reset-password?token=${encodeURIComponent(rawToken)}`;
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
    if (env.SMTP_HOST) {
      try {
        this.transporter ??= nodemailer.createTransport({
          host: env.SMTP_HOST,
          port: env.SMTP_PORT,
          secure: env.SMTP_PORT === 465,
          auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
        });
        await this.transporter.sendMail({
          from: env.SMTP_FROM,
          to: input.to,
          subject: input.subject,
          text,
        });
        this.logger.log(`auth email sent type=${input.type} to=${input.to}`);
        return;
      } catch (err) {
        // Never leak the link; record failure and continue (generic API responses).
        this.logger.error(
          `auth email failed type=${input.type} to=${input.to}: ${(err as Error).message}`,
        );
      }
    } else {
      this.logger.warn(
        `SMTP not configured; auth email recorded only type=${input.type} to=${input.to}` +
          (env.NODE_ENV === 'production' ? ' (PRODUCTION: set SMTP_* env vars!)' : ''),
      );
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
            body: `${input.intro} (link sent by email)`,
            channel: 'EMAIL',
            status: env.SMTP_HOST ? 'FAILED' : 'SENT',
            sentAt: new Date(),
          },
        })
        .catch(() => undefined);
    }
  }
}
