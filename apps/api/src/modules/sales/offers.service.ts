import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import type {
  CreateOfferDto,
  MarkOfferSentDto,
  OfferAudienceQueryDto,
  UpdateOfferDto,
} from './offers.dto';

export type OfferStatus = 'DRAFT' | 'ACTIVE' | 'ENDED';

/** Computed status: ENDED past endsAt, ACTIVE published inside window, else DRAFT. */
export function offerStatus(
  row: { isPublished: boolean; startsAt: Date; endsAt: Date },
  now = new Date(),
): OfferStatus {
  if (now.getTime() > new Date(row.endsAt).getTime()) return 'ENDED';
  if (row.isPublished && now.getTime() >= new Date(row.startsAt).getTime()) return 'ACTIVE';
  return 'DRAFT';
}

/** Fill {name} {shop} {offer} {coupon} placeholders. */
export function renderOfferMessage(
  template: string,
  vars: { name: string; shop: string; offer: string; coupon?: string | null },
): string {
  return template
    .replaceAll('{name}', vars.name)
    .replaceAll('{shop}', vars.shop)
    .replaceAll('{offer}', vars.offer)
    .replaceAll('{coupon}', vars.coupon ?? '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function serialize(row: any, sentCount: number, audienceCount: number) {
  const status = offerStatus(row);
  return {
    id: row.id,
    title: row.title,
    message: row.message,
    discountText: row.discountText,
    couponId: row.couponId,
    couponCode: row.coupon?.code ?? null,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    isPublished: row.isPublished,
    status,
    upcoming: row.isPublished && status === 'DRAFT',
    sentCount,
    audienceCount,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Season/Eid offers + customer broadcast. No SMS provider exists, so
 * sending is one-tap WhatsApp (wa.me) per customer from the web UI and
 * each send is logged here — nothing is faked as "SMS sent".
 * Manage requires tenant.settings.manage; list/audience/active need
 * sale.view; marking sent needs customer.manage (controller-enforced).
 */
@Injectable()
export class OffersService {
  constructor(private readonly prisma: PrismaService) {}

  private tenant(user: AuthenticatedUser) {
    return this.prisma.tenant(user.tenantId);
  }

  private assertWindow(startsAt: string, endsAt: string) {
    if (new Date(startsAt).getTime() > new Date(endsAt).getTime()) {
      throw new BadRequestException('startsAt must be before endsAt');
    }
  }

  private async assertCoupon(user: AuthenticatedUser, couponId?: string | null) {
    if (!couponId) return;
    const coupon = await this.tenant(user).coupon.findFirst({ where: { id: couponId } });
    if (!coupon) throw new NotFoundException('Coupon not found');
  }

  private async audienceCount(user: AuthenticatedUser) {
    return this.tenant(user).customer.count({
      where: { isActive: true, deletedAt: null, phone: { not: null } },
    });
  }

  async list(user: AuthenticatedUser) {
    const rows = await this.tenant(user).offerCampaign.findMany({
      where: { deletedAt: null },
      include: { coupon: { select: { code: true } }, _count: { select: { sendLogs: true } } },
      orderBy: [{ startsAt: 'desc' }, { createdAt: 'desc' }],
    });
    const audience = await this.audienceCount(user);
    return { items: rows.map((r) => serialize(r, r._count.sendLogs, audience)) };
  }

  /** Active offers for dashboard/POS banner. */
  async active(user: AuthenticatedUser) {
    const now = new Date();
    const rows = await this.tenant(user).offerCampaign.findMany({
      where: {
        deletedAt: null,
        isPublished: true,
        startsAt: { lte: now },
        endsAt: { gte: now },
      },
      include: { coupon: { select: { code: true } } },
      orderBy: { endsAt: 'asc' },
    });
    return {
      items: rows.map((r) => ({
        id: r.id,
        title: r.title,
        discountText: r.discountText,
        couponCode: r.coupon?.code ?? null,
        endsAt: r.endsAt,
      })),
    };
  }

  async create(user: AuthenticatedUser, dto: CreateOfferDto) {
    this.assertWindow(dto.startsAt, dto.endsAt);
    await this.assertCoupon(user, dto.couponId);
    const row = await this.tenant(user).offerCampaign.create({
      data: {
        tenantId: user.tenantId,
        title: dto.title.trim(),
        message: dto.message.trim(),
        discountText: dto.discountText?.trim() || null,
        couponId: dto.couponId || null,
        startsAt: new Date(dto.startsAt),
        endsAt: new Date(dto.endsAt),
        isPublished: dto.isPublished ?? false,
        createdByMembershipId: user.membershipId,
      },
      include: { coupon: { select: { code: true } } },
    });
    return serialize(row, 0, await this.audienceCount(user));
  }

  private async find(user: AuthenticatedUser, id: string) {
    const row = await this.tenant(user).offerCampaign.findFirst({
      where: { id, deletedAt: null },
      include: { coupon: { select: { code: true } }, _count: { select: { sendLogs: true } } },
    });
    if (!row) throw new NotFoundException('Offer not found');
    return row;
  }

  async update(user: AuthenticatedUser, id: string, dto: UpdateOfferDto) {
    const existing = await this.find(user, id);
    const startsAt = dto.startsAt ?? existing.startsAt.toISOString();
    const endsAt = dto.endsAt ?? existing.endsAt.toISOString();
    this.assertWindow(startsAt, endsAt);
    if (dto.couponId !== undefined) await this.assertCoupon(user, dto.couponId);
    await this.tenant(user).offerCampaign.updateMany({
      where: { id },
      data: {
        ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
        ...(dto.message !== undefined ? { message: dto.message.trim() } : {}),
        ...(dto.discountText !== undefined
          ? { discountText: dto.discountText.trim() || null }
          : {}),
        ...(dto.couponId !== undefined ? { couponId: dto.couponId || null } : {}),
        ...(dto.startsAt !== undefined ? { startsAt: new Date(dto.startsAt) } : {}),
        ...(dto.endsAt !== undefined ? { endsAt: new Date(dto.endsAt) } : {}),
        ...(dto.isPublished !== undefined ? { isPublished: dto.isPublished } : {}),
      },
    });
    const row = await this.find(user, id);
    return serialize(row, row._count.sendLogs, await this.audienceCount(user));
  }

  async remove(user: AuthenticatedUser, id: string) {
    await this.find(user, id);
    await this.tenant(user).offerCampaign.updateMany({
      where: { id },
      data: { deletedAt: new Date(), isPublished: false },
    });
    return { ok: true as const };
  }

  /** Customers with phone for broadcast, filterable, with sent flags. */
  async audience(user: AuthenticatedUser, query: OfferAudienceQueryDto, offerId: string) {
    const offer = await this.find(user, offerId);
    const filter = query.filter ?? 'all';
    const customers = await this.tenant(user).customer.findMany({
      where: {
        isActive: true,
        deletedAt: null,
        phone: { not: null },
        ...(filter === 'loyalty' ? { loyaltyPoints: { gt: 0 } } : {}),
        ...(filter === 'due' ? { currentBalance: { gt: 0 } } : {}),
        ...(filter === 'wholesale' ? { priceTier: 'WHOLESALE' as const } : {}),
      },
      select: {
        id: true,
        name: true,
        phone: true,
        loyaltyPoints: true,
        currentBalance: true,
        priceTier: true,
      },
      orderBy: { name: 'asc' },
      take: 500,
    });
    const logs = await this.tenant(user).offerSendLog.findMany({
      where: { offerId },
      select: { customerId: true, sentAt: true },
    });
    const sentMap = new Map(logs.map((l) => [l.customerId, l.sentAt]));
    const tenant = await this.prisma.db.tenant.findUnique({
      where: { id: user.tenantId },
      select: { name: true },
    });
    const shopName = tenant?.name ?? '';
    const items = customers.map((c) => ({
      id: c.id,
      name: c.name,
      phone: c.phone,
      loyaltyPoints: Number(c.loyaltyPoints),
      due: Number(c.currentBalance).toFixed(2),
      priceTier: c.priceTier,
      sent: sentMap.has(c.id),
      sentAt: sentMap.get(c.id) ?? null,
      message: renderOfferMessage(offer.message, {
        name: c.name,
        shop: shopName,
        offer: offer.discountText ?? offer.title,
        coupon: offer.coupon?.code ?? null,
      }),
    }));
    return {
      offer: serialize(offer, offer._count.sendLogs, items.length),
      shopName,
      items,
      progress: { sent: items.filter((i) => i.sent).length, total: items.length },
    };
  }

  /** Idempotent mark-sent log (unique offer+customer). */
  async markSent(user: AuthenticatedUser, offerId: string, dto: MarkOfferSentDto) {
    await this.find(user, offerId);
    const customer = await this.tenant(user).customer.findFirst({
      where: { id: dto.customerId, deletedAt: null },
    });
    if (!customer) throw new NotFoundException('Customer not found');
    const existing = await this.tenant(user).offerSendLog.findFirst({
      where: { offerId, customerId: dto.customerId },
    });
    if (!existing) {
      await this.tenant(user).offerSendLog.create({
        data: {
          tenantId: user.tenantId,
          offerId,
          customerId: dto.customerId,
          channel: 'WHATSAPP',
          sentByMembershipId: user.membershipId,
        },
      });
    }
    const sent = await this.tenant(user).offerSendLog.count({ where: { offerId } });
    return { ok: true as const, sentCount: sent, alreadySent: Boolean(existing) };
  }
}
