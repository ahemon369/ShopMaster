import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  COUPON_REJECT_MESSAGES,
  evaluateCoupon,
  normalizeCouponCode,
  type CouponTerms,
} from '@shopmaster/shared';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { bdtTaka, dec, poishaOf } from '../../common/money';
import { PrismaService } from '../prisma/prisma.service';
import type { CreateCouponDto, UpdateCouponDto, ValidateCouponDto } from './coupons.dto';

/** DB row -> shared coupon terms (poisha). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function couponTerms(row: any): CouponTerms {
  return {
    type: row.type,
    valuePercent: Number(row.value ?? 0),
    valuePoisha: poishaOf(row.value),
    minSubtotalPoisha: row.minSubtotal == null ? null : poishaOf(row.minSubtotal),
    maxDiscountPoisha: row.maxDiscount == null ? null : poishaOf(row.maxDiscount),
    startsAt: row.startsAt ?? null,
    endsAt: row.endsAt ?? null,
    usageLimit: row.usageLimit ?? null,
    usedCount: row.usedCount ?? 0,
    active: row.active !== false,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function serializeCoupon(row: any) {
  return {
    ...row,
    value: Number(row.value ?? 0).toFixed(2),
    minSubtotal: row.minSubtotal == null ? null : Number(row.minSubtotal).toFixed(2),
    maxDiscount: row.maxDiscount == null ? null : Number(row.maxDiscount).toFixed(2),
  };
}

function assertValidTerms(
  type: string,
  value: number,
  startsAt?: string | null,
  endsAt?: string | null,
) {
  if (type === 'PERCENT' && value > 100) {
    throw new BadRequestException('Percent coupon value cannot exceed 100');
  }
  if (startsAt && endsAt && new Date(startsAt).getTime() > new Date(endsAt).getTime()) {
    throw new BadRequestException('startsAt must be before endsAt');
  }
}

/**
 * POS coupons. Manage (create/update/delete) requires
 * tenant.settings.manage (enforced in the controller); list requires
 * sale.view; validate requires sale.create (POS roles). Codes are
 * tenant-scoped: another tenant's code is simply not found.
 */
@Injectable()
export class CouponsService {
  constructor(private readonly prisma: PrismaService) {}

  private tenant(user: AuthenticatedUser) {
    return this.prisma.tenant(user.tenantId);
  }

  async list(user: AuthenticatedUser) {
    const rows = await this.tenant(user).coupon.findMany({
      orderBy: [{ active: 'desc' }, { createdAt: 'desc' }],
    });
    return { items: rows.map(serializeCoupon) };
  }

  async create(user: AuthenticatedUser, dto: CreateCouponDto) {
    const code = normalizeCouponCode(dto.code);
    if (code.length < 2) throw new BadRequestException('Coupon code is too short');
    assertValidTerms(dto.type, dto.value, dto.startsAt, dto.endsAt);
    const existing = await this.tenant(user).coupon.findFirst({
      where: { code },
      select: { id: true },
    });
    if (existing) throw new ConflictException(`Coupon code already exists: ${code}`);
    try {
      const created = await this.prisma.db.$transaction(async (tx) => {
        const row = await tx.coupon.create({
          data: {
            tenantId: user.tenantId,
            code,
            description: dto.description?.trim() || null,
            type: dto.type,
            value: dto.value.toFixed(2),
            minSubtotal: dto.minSubtotal != null ? dto.minSubtotal.toFixed(2) : null,
            maxDiscount: dto.maxDiscount != null ? dto.maxDiscount.toFixed(2) : null,
            startsAt: dto.startsAt ? new Date(dto.startsAt) : null,
            endsAt: dto.endsAt ? new Date(dto.endsAt) : null,
            usageLimit: dto.usageLimit ?? null,
            active: dto.active ?? true,
          },
        });
        await tx.auditLog.create({
          data: {
            tenantId: user.tenantId,
            actorUserId: user.userId,
            action: 'coupon.create',
            entityType: 'Coupon',
            entityId: row.id,
            metadata: { code, type: dto.type, value: dto.value },
          },
        });
        return row;
      });
      return serializeCoupon(created);
    } catch (error) {
      if ((error as { code?: string })?.code === 'P2002') {
        throw new ConflictException(`Coupon code already exists: ${code}`);
      }
      throw error;
    }
  }

  async update(user: AuthenticatedUser, id: string, dto: UpdateCouponDto) {
    const current = await this.tenant(user).coupon.findFirst({ where: { id } });
    if (!current) throw new NotFoundException('Coupon not found');
    const code = dto.code != null ? normalizeCouponCode(dto.code) : current.code;
    if (code.length < 2) throw new BadRequestException('Coupon code is too short');
    const type = dto.type ?? current.type;
    const value = dto.value ?? Number(current.value);
    const startsAt =
      dto.startsAt !== undefined ? dto.startsAt : (current.startsAt?.toISOString() ?? null);
    const endsAt = dto.endsAt !== undefined ? dto.endsAt : (current.endsAt?.toISOString() ?? null);
    assertValidTerms(type, value, startsAt, endsAt);
    if (code !== current.code) {
      const clash = await this.tenant(user).coupon.findFirst({
        where: { code },
        select: { id: true },
      });
      if (clash) throw new ConflictException(`Coupon code already exists: ${code}`);
    }
    try {
      const updated = await this.prisma.db.$transaction(async (tx) => {
        const row = await tx.coupon.update({
          where: { id: current.id },
          data: {
            code,
            ...(dto.description !== undefined
              ? { description: dto.description.trim() || null }
              : {}),
            type,
            value: value.toFixed(2),
            ...(dto.minSubtotal !== undefined
              ? { minSubtotal: dto.minSubtotal == null ? null : dto.minSubtotal.toFixed(2) }
              : {}),
            ...(dto.maxDiscount !== undefined
              ? { maxDiscount: dto.maxDiscount == null ? null : dto.maxDiscount.toFixed(2) }
              : {}),
            ...(dto.startsAt !== undefined
              ? { startsAt: dto.startsAt ? new Date(dto.startsAt) : null }
              : {}),
            ...(dto.endsAt !== undefined
              ? { endsAt: dto.endsAt ? new Date(dto.endsAt) : null }
              : {}),
            ...(dto.usageLimit !== undefined ? { usageLimit: dto.usageLimit } : {}),
            ...(dto.active !== undefined ? { active: dto.active } : {}),
          },
        });
        await tx.auditLog.create({
          data: {
            tenantId: user.tenantId,
            actorUserId: user.userId,
            action: 'coupon.update',
            entityType: 'Coupon',
            entityId: row.id,
            metadata: { code, type, value, active: row.active },
          },
        });
        return row;
      });
      return serializeCoupon(updated);
    } catch (error) {
      if ((error as { code?: string })?.code === 'P2002') {
        throw new ConflictException(`Coupon code already exists: ${code}`);
      }
      throw error;
    }
  }

  /** Hard delete; past sales keep couponCode/couponDiscountAmount snapshot. */
  async remove(user: AuthenticatedUser, id: string) {
    const current = await this.tenant(user).coupon.findFirst({ where: { id } });
    if (!current) throw new NotFoundException('Coupon not found');
    await this.prisma.db.$transaction(async (tx) => {
      await tx.coupon.delete({ where: { id: current.id } });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'coupon.delete',
          entityType: 'Coupon',
          entityId: current.id,
          metadata: { code: current.code, usedCount: current.usedCount },
        },
      });
    });
    return { ok: true, id: current.id, code: current.code };
  }

  /**
   * Preview only: returns the discount for a subtotal or throws an honest
   * 422 with the reject reason. Sale creation re-evaluates server-side.
   */
  async validate(user: AuthenticatedUser, dto: ValidateCouponDto) {
    const code = normalizeCouponCode(dto.code);
    const row = await this.tenant(user).coupon.findFirst({ where: { code } });
    if (!row) {
      throw new UnprocessableEntityException({
        message: COUPON_REJECT_MESSAGES.NOT_FOUND,
        details: { reason: 'NOT_FOUND' },
      });
    }
    const subtotalPoisha = poishaOf(dto.subtotal);
    const result = evaluateCoupon(couponTerms(row), subtotalPoisha);
    if (!result.ok) {
      throw new UnprocessableEntityException({
        message:
          result.reason === 'MIN_SUBTOTAL' && row.minSubtotal != null
            ? `Coupon needs a minimum subtotal of ${bdtTaka(Number(row.minSubtotal))}`
            : COUPON_REJECT_MESSAGES[result.reason],
        details: { reason: result.reason },
      });
    }
    return {
      valid: true,
      code: row.code,
      description: row.description,
      type: row.type,
      value: Number(row.value).toFixed(2),
      // Terms so the POS can re-preview locally as the cart changes;
      // the server still recomputes everything at sale creation.
      minSubtotal: row.minSubtotal == null ? null : Number(row.minSubtotal).toFixed(2),
      maxDiscount: row.maxDiscount == null ? null : Number(row.maxDiscount).toFixed(2),
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      usageLimit: row.usageLimit,
      usedCount: row.usedCount,
      active: row.active,
      subtotal: dec(subtotalPoisha),
      discountAmount: dec(result.discountPoisha),
      discountPoisha: result.discountPoisha,
    };
  }
}
