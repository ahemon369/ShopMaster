import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Global,
  HttpCode,
  Injectable,
  Logger,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { loadEnv } from '@shopmaster/config';
import {
  NOTIFICATION_TYPES,
  createNotification,
  notifyRoles,
  runNotificationChecks,
  sendDailySummaryForTenant,
  type NotifyInput,
} from '@shopmaster/db';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { CurrentUser, RequirePermissions } from '../../common/auth/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/auth/guards';
import { MailService } from '../auth/mail.service';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Phase 13 notification center. Creation logic (preferences, dedupe,
 * scheduled digests) lives in @shopmaster/db notifications core so the
 * worker's BullMQ job and this API create identical rows. This module is
 * global so event hooks in sales/inventory/employees/billing/auth can
 * inject NotificationService without import cycles.
 */

export class NotificationsQueryDto {
  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize = 20;

  @ApiPropertyOptional({ enum: NOTIFICATION_TYPES })
  @IsOptional()
  @IsIn(NOTIFICATION_TYPES)
  type?: string;

  @ApiPropertyOptional({ enum: ['INFO', 'WARNING', 'CRITICAL'] })
  @IsOptional()
  @IsIn(['INFO', 'WARNING', 'CRITICAL'])
  severity?: string;

  @ApiPropertyOptional({ description: 'true = unread only' })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  unreadOnly?: boolean;
}

class PreferenceItemDto {
  @ApiProperty({ enum: NOTIFICATION_TYPES })
  @IsIn(NOTIFICATION_TYPES)
  type!: string;

  @ApiProperty()
  @IsBoolean()
  inAppEnabled!: boolean;

  @ApiProperty()
  @IsBoolean()
  emailEnabled!: boolean;
}

export class UpdatePreferencesDto {
  @ApiPropertyOptional({
    enum: ['mine', 'tenant'],
    default: 'mine',
    description: 'tenant = business defaults (owner/admin only)',
  })
  @IsOptional()
  @IsIn(['mine', 'tenant'])
  scope: 'mine' | 'tenant' = 'mine';

  @ApiProperty({ type: [PreferenceItemDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PreferenceItemDto)
  preferences!: PreferenceItemDto[];
}

@Injectable()
export class NotificationService {
  private readonly logger = new Logger(NotificationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
  ) {}

  private emailSender = (to: string, subject: string, text: string) =>
    this.mail.sendPlain(to, subject, text);

  /** Event notification (single recipient or tenant-wide). */
  async notify(input: NotifyInput): Promise<boolean> {
    return createNotification(this.prisma.db, input, { emailSender: this.emailSender });
  }

  /** Event notification to members holding any of the roles. */
  async notifyRoles(
    tenantId: string,
    roleNames: string[],
    input: Omit<NotifyInput, 'tenantId' | 'userId'>,
  ): Promise<number> {
    return notifyRoles(this.prisma.db, tenantId, roleNames, input, {
      emailSender: this.emailSender,
    });
  }

  /** Fire-and-forget variant for business flows: a notification failure
   * must never fail the sale/payment/salary that triggered it. */
  async notifySafe(input: NotifyInput): Promise<void> {
    try {
      await this.notify(input);
    } catch (err) {
      this.logger.warn(`notification failed type=${input.type}: ${(err as Error).message}`);
    }
  }

  async notifyRolesSafe(
    tenantId: string,
    roleNames: string[],
    input: Omit<NotifyInput, 'tenantId' | 'userId'>,
  ): Promise<void> {
    try {
      await this.notifyRoles(tenantId, roleNames, input);
    } catch (err) {
      this.logger.warn(`notification failed type=${input.type}: ${(err as Error).message}`);
    }
  }

  /** In-app notifications for this tenant: tenant-wide or targeted at me. */
  private scopeWhere(user: AuthenticatedUser) {
    return {
      channel: 'IN_APP' as const,
      OR: [{ userId: null }, { userId: user.userId }],
    };
  }

  async list(user: AuthenticatedUser, query: NotificationsQueryDto) {
    const db = this.prisma.tenant(user.tenantId);
    const where = {
      ...this.scopeWhere(user),
      ...(query.type ? { type: query.type } : {}),
      ...(query.severity ? { severity: query.severity as never } : {}),
      ...(query.unreadOnly ? { status: 'UNREAD' as const } : {}),
    };
    const [items, total, unreadCount] = await Promise.all([
      db.notification.findMany({
        where,
        // Strictly chronological, newest first (id breaks same-instant ties).
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        select: {
          id: true,
          type: true,
          severity: true,
          title: true,
          body: true,
          status: true,
          entityType: true,
          entityId: true,
          metadata: true,
          readAt: true,
          createdAt: true,
        },
      }),
      db.notification.count({ where }),
      db.notification.count({ where: { ...this.scopeWhere(user), status: 'UNREAD' } }),
    ]);
    return { items, total, unreadCount, page: query.page, pageSize: query.pageSize };
  }

  async unreadCount(user: AuthenticatedUser) {
    const count = await this.prisma.tenant(user.tenantId).notification.count({
      where: { ...this.scopeWhere(user), status: 'UNREAD' },
    });
    return { unreadCount: count };
  }

  async markRead(user: AuthenticatedUser, id: string) {
    const result = await this.prisma.tenant(user.tenantId).notification.updateMany({
      where: { id, ...this.scopeWhere(user) },
      data: { status: 'READ', readAt: new Date() },
    });
    if (result.count === 0) throw new NotFoundException('Notification not found');
    return { ok: true };
  }

  async markAllRead(user: AuthenticatedUser) {
    const result = await this.prisma.tenant(user.tenantId).notification.updateMany({
      where: { ...this.scopeWhere(user), status: 'UNREAD' },
      data: { status: 'READ', readAt: new Date() },
    });
    return { ok: true, updated: result.count };
  }

  async getPreferences(user: AuthenticatedUser) {
    const rows = await this.prisma.db.notificationPreference.findMany({
      where: { tenantId: user.tenantId, recipientKey: { in: [user.userId, 'tenant'] } },
    });
    const shape = (recipientKey: string) =>
      NOTIFICATION_TYPES.map((type) => {
        const row = rows.find((r) => r.recipientKey === recipientKey && r.type === type);
        return {
          type,
          inAppEnabled: row?.inAppEnabled ?? true,
          emailEnabled: row?.emailEnabled ?? false,
          isSet: Boolean(row),
        };
      });
    const tenantDefaults = shape('tenant');
    const mine = NOTIFICATION_TYPES.map((type, i) => {
      const own = rows.find((r) => r.recipientKey === user.userId && r.type === type);
      return own
        ? { type, inAppEnabled: own.inAppEnabled, emailEnabled: own.emailEnabled, isSet: true }
        : { ...tenantDefaults[i]!, isSet: false };
    });
    return {
      types: NOTIFICATION_TYPES,
      mine,
      tenantDefaults,
      smtpConfigured: Boolean(loadEnv().SMTP_HOST),
      note: 'Email notifications are sent only when SMTP is configured on the server; otherwise notifications stay in-app (never marked sent).',
    };
  }

  async updatePreferences(user: AuthenticatedUser, dto: UpdatePreferencesDto) {
    const scope = dto.scope ?? 'mine';
    if (scope === 'tenant' && !['OWNER', 'ADMIN'].includes(user.role)) {
      throw new ForbiddenException('Only owner/admin can change business notification defaults');
    }
    const recipientKey = scope === 'tenant' ? 'tenant' : user.userId;
    for (const pref of dto.preferences) {
      await this.prisma.db.notificationPreference.upsert({
        where: {
          tenantId_recipientKey_type: { tenantId: user.tenantId, recipientKey, type: pref.type },
        },
        update: { inAppEnabled: pref.inAppEnabled, emailEnabled: pref.emailEnabled },
        create: {
          tenantId: user.tenantId,
          userId: scope === 'tenant' ? null : user.userId,
          recipientKey,
          type: pref.type,
          inAppEnabled: pref.inAppEnabled,
          emailEnabled: pref.emailEnabled,
        },
      });
    }
    return this.getPreferences(user);
  }

  /**
   * Send yesterday's owner daily summary to this tenant's OWNER members
   * right now (test trigger; bypasses the daily toggle/dedupe, delivery
   * status is honest — sent only when the provider accepted it).
   */
  async sendDailySummaryTest(user: AuthenticatedUser) {
    if (!['OWNER', 'ADMIN'].includes(user.role)) {
      throw new ForbiddenException('Only owner/admin can send the daily summary test');
    }
    const result = await sendDailySummaryForTenant(this.prisma.db, user.tenantId, {
      emailSender: this.emailSender,
      test: true,
    });
    this.logger.log(
      `daily summary test tenant=${user.tenantId} date=${result.date} status=${result.status} recipients=${result.recipients.length}`,
    );
    return result;
  }

  /** Manual trigger of the scheduled digests for the caller's tenant. */
  async runChecks(user: AuthenticatedUser) {
    if (!['OWNER', 'ADMIN'].includes(user.role)) {
      throw new ForbiddenException('Only owner/admin can run notification checks');
    }
    return runNotificationChecks(this.prisma.db, {
      tenantId: user.tenantId,
      emailSender: this.emailSender,
    });
  }
}

@ApiTags('notifications')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions('dashboard.view')
@Controller({ path: 'notifications', version: '1' })
export class NotificationsController {
  constructor(private readonly notifications: NotificationService) {}

  @Get()
  @ApiOperation({ summary: 'My notifications (filter type/severity/unread, unread first)' })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: NotificationsQueryDto) {
    return this.notifications.list(user, query);
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'Unread notification count for the bell badge' })
  unreadCount(@CurrentUser() user: AuthenticatedUser) {
    return this.notifications.unreadCount(user);
  }

  @Get('preferences')
  @ApiOperation({ summary: 'My resolved preferences + business defaults per type' })
  getPreferences(@CurrentUser() user: AuthenticatedUser) {
    return this.notifications.getPreferences(user);
  }

  @Patch('preferences')
  @ApiOperation({ summary: 'Update my preferences (scope=tenant needs owner/admin)' })
  updatePreferences(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdatePreferencesDto) {
    return this.notifications.updatePreferences(user, dto);
  }

  @Post('daily-summary/test')
  @HttpCode(200)
  @ApiOperation({
    summary:
      "Send yesterday's owner daily summary email now to OWNER members (owner/admin, honest delivery status)",
  })
  dailySummaryTest(@CurrentUser() user: AuthenticatedUser) {
    return this.notifications.sendDailySummaryTest(user);
  }

  @Post('run-checks')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Run scheduled digests now for my business (owner/admin, deduped per day)',
  })
  runChecks(@CurrentUser() user: AuthenticatedUser) {
    return this.notifications.runChecks(user);
  }

  @Post('read-all')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark all my notifications read' })
  markAllRead(@CurrentUser() user: AuthenticatedUser) {
    return this.notifications.markAllRead(user);
  }

  @Patch(':id/read')
  @ApiOperation({ summary: 'Mark one notification read' })
  markRead(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.notifications.markRead(user, id);
  }
}

@Global()
@Module({
  controllers: [NotificationsController],
  providers: [NotificationService, MailService],
  exports: [NotificationService],
})
export class NotificationsModule {}
