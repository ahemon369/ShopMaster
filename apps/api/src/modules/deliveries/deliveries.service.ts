import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { roundPoints } from '@shopmaster/shared';
import { createNotification } from '@shopmaster/db';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { applyBankDelta, assertMethodBankAccount } from '../../common/bank';
import { createDeliveryInTx } from '../../common/delivery-create';
import { bdt, dec, poishaOf } from '../../common/money';
import { PrismaService } from '../prisma/prisma.service';
import type {
  CollectCodDto,
  CreateDeliveryDto,
  DeliveryStatusInput,
  ListDeliveriesQueryDto,
  SettleCodDto,
  UpdateDeliveryDto,
  UpdateDeliveryStatusDto,
} from './deliveries.dto';

const INCLUDE = {
  branch: { select: { id: true, name: true, code: true, address: true, phone: true } },
  customer: { select: { id: true, name: true, phone: true } },
  rider: { select: { id: true, name: true, phone: true, designation: true } },
  sale: {
    select: {
      id: true,
      invoiceNo: true,
      totalAmount: true,
      paidAmount: true,
      dueAmount: true,
      deliveryChargeAmount: true,
      status: true,
    },
  },
  orderRequest: { select: { id: true, number: true, totalAmount: true, status: true } },
  payments: {
    orderBy: { paidAt: 'asc' },
    select: {
      id: true,
      direction: true,
      method: true,
      amount: true,
      saleId: true,
      reference: true,
      note: true,
      paidAt: true,
    },
  },
} as const;

const OPEN_STATUSES: DeliveryStatusInput[] = ['PENDING', 'ASSIGNED', 'PICKED_UP', 'ON_THE_WAY'];

/** Allowed lifecycle moves; DELIVERED/RETURNED/CANCELLED are terminal. */
export const DELIVERY_TRANSITIONS: Record<DeliveryStatusInput, DeliveryStatusInput[]> = {
  PENDING: ['ASSIGNED', 'PICKED_UP', 'CANCELLED'],
  ASSIGNED: ['PENDING', 'PICKED_UP', 'ON_THE_WAY', 'CANCELLED'],
  PICKED_UP: ['ON_THE_WAY', 'DELIVERED', 'FAILED', 'RETURNED'],
  ON_THE_WAY: ['DELIVERED', 'FAILED', 'RETURNED'],
  FAILED: ['ASSIGNED', 'ON_THE_WAY', 'RETURNED', 'CANCELLED'],
  DELIVERED: [],
  RETURNED: [],
  CANCELLED: [],
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function serializeDelivery(d: any) {
  if (!d) return d;
  const cod = poishaOf(d.codAmount);
  const collected = poishaOf(d.codCollectedAmount);
  return {
    ...d,
    deliveryCharge: dec(poishaOf(d.deliveryCharge)),
    codAmount: dec(cod),
    codCollectedAmount: dec(collected),
    codPendingAmount: dec(Math.max(0, cod - collected)),
    /** Rider still holds collected COD cash (not handed to the shop). */
    codUnsettledAmount: d.codSettledAt ? '0.00' : dec(collected),
    sale: d.sale
      ? {
          ...d.sale,
          totalAmount: dec(poishaOf(d.sale.totalAmount)),
          paidAmount: dec(poishaOf(d.sale.paidAmount)),
          dueAmount: dec(poishaOf(d.sale.dueAmount)),
          deliveryChargeAmount: dec(poishaOf(d.sale.deliveryChargeAmount)),
        }
      : d.sale,
    orderRequest: d.orderRequest
      ? { ...d.orderRequest, totalAmount: dec(poishaOf(d.orderRequest.totalAmount)) }
      : d.orderRequest,
    payments: Array.isArray(d.payments)
      ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
        d.payments.map((p: any) => ({ ...p, amount: dec(poishaOf(p.amount)) }))
      : d.payments,
  };
}

/**
 * Delivery management + COD. COD collection is real money: Payment
 * rows linked deliveryId. The part applied to a linked sale also
 * carries saleId/customerId and reduces sale due + customer baki like
 * a due collection (dashboard collected counts it once); any remainder
 * (manual charge / no sale) carries only deliveryId and lands in
 * day-closing otherCashIn. Rider settlement stamps codSettledAt only —
 * no Payment row — so the cash is never double-counted.
 */
@Injectable()
export class DeliveriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccess: BranchAccessService,
  ) {}

  private tenant(user: AuthenticatedUser) {
    return this.prisma.tenant(user.tenantId);
  }

  private async business(user: AuthenticatedUser) {
    const tenant = await this.prisma.db.tenant.findUnique({
      where: { id: user.tenantId },
      select: {
        id: true,
        name: true,
        logoUrl: true,
        phone: true,
        email: true,
        addressLine: true,
        city: true,
        district: true,
      },
    });
    if (!tenant) throw new NotFoundException('Business not found');
    return tenant;
  }

  private async validateRider(user: AuthenticatedUser, riderEmployeeId?: string | null) {
    if (!riderEmployeeId) return null;
    const rider = await this.tenant(user).employee.findFirst({
      where: { id: riderEmployeeId, deletedAt: null, isActive: true },
      select: { id: true, name: true, phone: true },
    });
    if (!rider) throw new NotFoundException('Rider (employee) not found');
    return rider;
  }

  async create(user: AuthenticatedUser, dto: CreateDeliveryDto) {
    const db = this.tenant(user);
    await this.branchAccess.assertBranchAccess(user, dto.branchId);
    const branch = await db.branch.findFirst({
      where: { id: dto.branchId, deletedAt: null, isActive: true },
      select: { id: true },
    });
    if (!branch) throw new NotFoundException('Branch not found');
    if (!dto.address?.trim()) throw new BadRequestException('address is required');

    let sale: {
      id: string;
      invoiceNo: string;
      customerId: string | null;
      dueAmount: unknown;
      deliveryChargeAmount: unknown;
      status: string;
      branchId: string;
    } | null = null;
    if (dto.saleId) {
      sale = await db.sale.findFirst({
        where: { id: dto.saleId, deletedAt: null },
        select: {
          id: true,
          invoiceNo: true,
          customerId: true,
          dueAmount: true,
          deliveryChargeAmount: true,
          status: true,
          branchId: true,
        },
      });
      if (!sale) throw new NotFoundException('Sale not found');
      if (sale.status === 'CANCELLED') {
        throw new UnprocessableEntityException('Cannot deliver a cancelled sale');
      }
    }
    let order: {
      id: string;
      number: string;
      customerName: string;
      customerPhone: string;
      totalAmount: unknown;
    } | null = null;
    if (dto.orderRequestId) {
      order = await db.orderRequest.findFirst({
        where: { id: dto.orderRequestId },
        select: {
          id: true,
          number: true,
          customerName: true,
          customerPhone: true,
          totalAmount: true,
        },
      });
      if (!order) throw new NotFoundException('Order request not found');
    }
    let customer: {
      id: string;
      name: string;
      phone: string | null;
      address: string | null;
    } | null = null;
    const customerId = dto.customerId ?? sale?.customerId ?? null;
    if (customerId) {
      customer = await db.customer.findFirst({
        where: { id: customerId, deletedAt: null },
        select: { id: true, name: true, phone: true, address: true },
      });
      if (!customer) throw new NotFoundException('Customer not found');
    }
    const rider = await this.validateRider(user, dto.riderEmployeeId);
    const customerName = dto.customerName?.trim() || customer?.name || order?.customerName;
    if (!customerName) {
      throw new BadRequestException('customerName is required (or link a customer/sale/order)');
    }
    const chargePoisha =
      dto.deliveryCharge != null
        ? poishaOf(dto.deliveryCharge)
        : sale
          ? poishaOf(sale.deliveryChargeAmount)
          : 0;
    const codPoisha =
      dto.codAmount != null
        ? poishaOf(dto.codAmount)
        : sale
          ? poishaOf(sale.dueAmount)
          : order
            ? poishaOf(order.totalAmount) + chargePoisha
            : chargePoisha;

    const created = await this.prisma.db.$transaction((tx) =>
      createDeliveryInTx(tx, user.tenantId, user.membershipId, {
        branchId: dto.branchId,
        saleId: sale?.id ?? null,
        orderRequestId: order?.id ?? null,
        customerId: customer?.id ?? null,
        riderEmployeeId: rider?.id ?? null,
        riderName: dto.riderName?.trim() || rider?.name || null,
        riderPhone: dto.riderPhone?.trim() || rider?.phone || null,
        customerName,
        customerPhone: dto.customerPhone?.trim() || customer?.phone || order?.customerPhone || null,
        address: dto.address.trim(),
        area: dto.area?.trim() || null,
        city: dto.city?.trim() || null,
        itemsNote:
          dto.itemsNote?.trim() ||
          (sale ? `Invoice ${sale.invoiceNo}` : order ? `Order ${order.number}` : null),
        deliveryChargePoisha: chargePoisha,
        codAmountPoisha: codPoisha,
        scheduledAt: dto.scheduledAt ? new Date(dto.scheduledAt) : null,
        timeSlot: dto.timeSlot ?? null,
        note: dto.note ?? null,
      }),
    );
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'delivery.created',
      entityType: 'Delivery',
      entityId: created.id,
      metadata: { number: created.number, branchId: dto.branchId, cod: dec(codPoisha) },
    });
    return this.get(user, created.id);
  }

  async list(user: AuthenticatedUser, query: ListDeliveriesQueryDto) {
    const db = this.tenant(user);
    if (query.branchId) await this.branchAccess.assertBranchAccess(user, query.branchId);
    const search = query.search?.trim();
    const where = {
      deletedAt: null,
      ...(query.status ? { status: query.status } : {}),
      ...(query.branchId ? { branchId: query.branchId } : {}),
      ...(search
        ? {
            OR: [
              { number: { contains: search, mode: 'insensitive' as const } },
              { customerName: { contains: search, mode: 'insensitive' as const } },
              { customerPhone: { contains: search } },
              { address: { contains: search, mode: 'insensitive' as const } },
              { area: { contains: search, mode: 'insensitive' as const } },
              { riderName: { contains: search, mode: 'insensitive' as const } },
              { sale: { invoiceNo: { contains: search, mode: 'insensitive' as const } } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      db.delivery.findMany({
        where,
        include: INCLUDE,
        orderBy: [{ scheduledAt: 'asc' }, { createdAt: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      db.delivery.count({ where }),
    ]);
    return {
      items: rows.map(serializeDelivery),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  /** Dashboard widget: open deliveries, on-the-way, COD to collect / unsettled. */
  async summary(user: AuthenticatedUser, branchId?: string) {
    const db = this.tenant(user);
    if (branchId) await this.branchAccess.assertBranchAccess(user, branchId);
    const base = { deletedAt: null, ...(branchId ? { branchId } : {}) };
    const [pending, onTheWay, openRows, unsettledRows] = await Promise.all([
      db.delivery.count({ where: { ...base, status: { in: ['PENDING', 'ASSIGNED'] } } }),
      db.delivery.count({ where: { ...base, status: { in: ['PICKED_UP', 'ON_THE_WAY'] } } }),
      db.delivery.findMany({
        where: { ...base, status: { in: OPEN_STATUSES } },
        select: { codAmount: true, codCollectedAmount: true },
      }),
      db.delivery.findMany({
        where: { ...base, codCollectedAmount: { gt: 0 }, codSettledAt: null },
        select: { codCollectedAmount: true },
      }),
    ]);
    const codPending = openRows.reduce(
      (s, d) => s + Math.max(0, poishaOf(d.codAmount) - poishaOf(d.codCollectedAmount)),
      0,
    );
    const codUnsettled = unsettledRows.reduce((s, d) => s + poishaOf(d.codCollectedAmount), 0);
    return {
      pending,
      onTheWay,
      codPending: dec(codPending),
      codUnsettled: dec(codUnsettled),
    };
  }

  private async find(user: AuthenticatedUser, id: string) {
    const delivery = await this.tenant(user).delivery.findFirst({
      where: { id, deletedAt: null },
      include: INCLUDE,
    });
    if (!delivery) throw new NotFoundException('Delivery not found');
    await this.branchAccess.assertBranchAccess(user, delivery.branchId);
    return delivery;
  }

  async get(user: AuthenticatedUser, id: string) {
    const delivery = await this.find(user, id);
    const business = await this.business(user);
    return { ...serializeDelivery(delivery), business };
  }

  async update(user: AuthenticatedUser, id: string, dto: UpdateDeliveryDto) {
    const existing = await this.find(user, id);
    if (['DELIVERED', 'RETURNED', 'CANCELLED'].includes(existing.status)) {
      throw new ConflictException('A finished delivery cannot be edited');
    }
    const rider =
      dto.riderEmployeeId !== undefined
        ? await this.validateRider(user, dto.riderEmployeeId)
        : null;
    if (
      dto.codAmount !== undefined &&
      poishaOf(existing.codCollectedAmount) > 0 &&
      poishaOf(dto.codAmount) < poishaOf(existing.codCollectedAmount)
    ) {
      throw new UnprocessableEntityException('COD amount cannot go below what was collected');
    }
    const data: Record<string, unknown> = {};
    const text = (key: string, value?: string) => {
      if (value !== undefined) data[key] = value.trim() || null;
    };
    if (dto.customerName !== undefined) {
      if (!dto.customerName.trim()) throw new BadRequestException('customerName cannot be empty');
      data.customerName = dto.customerName.trim();
    }
    text('customerPhone', dto.customerPhone);
    if (dto.address !== undefined) {
      if (!dto.address.trim()) throw new BadRequestException('address cannot be empty');
      data.address = dto.address.trim();
    }
    text('area', dto.area);
    text('city', dto.city);
    text('itemsNote', dto.itemsNote);
    text('timeSlot', dto.timeSlot);
    text('note', dto.note);
    if (dto.deliveryCharge !== undefined) data.deliveryCharge = dec(poishaOf(dto.deliveryCharge));
    if (dto.codAmount !== undefined) data.codAmount = dec(poishaOf(dto.codAmount));
    if (dto.scheduledAt !== undefined) data.scheduledAt = new Date(dto.scheduledAt);
    if (dto.riderEmployeeId !== undefined) {
      data.riderEmployeeId = rider?.id ?? null;
      if (rider) {
        data.riderName = dto.riderName?.trim() || rider.name;
        data.riderPhone = dto.riderPhone?.trim() || rider.phone;
      }
    }
    if (dto.riderName !== undefined && !rider) data.riderName = dto.riderName.trim() || null;
    if (dto.riderPhone !== undefined && !rider) data.riderPhone = dto.riderPhone.trim() || null;
    // Assigning a rider to a pending delivery moves it to ASSIGNED.
    const nowRider =
      (data.riderEmployeeId as string | null | undefined) ?? existing.riderEmployeeId;
    const nowRiderName = (data.riderName as string | null | undefined) ?? existing.riderName;
    if (existing.status === 'PENDING' && (nowRider || nowRiderName)) {
      data.status = 'ASSIGNED';
      data.assignedAt = existing.assignedAt ?? new Date();
    }
    await this.tenant(user).delivery.updateMany({ where: { id, deletedAt: null }, data });
    return this.get(user, id);
  }

  /**
   * Collect COD money inside a transaction (delivery row locked).
   * Applied to the linked sale due first (due-collection semantics +
   * retroactive loyalty), remainder is delivery-only money.
   */
  private async collectCodInTx(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    tx: any,
    user: AuthenticatedUser,
    deliveryId: string,
    amountPoisha: number,
    method: string,
    bankAccountId?: string,
    reference?: string,
  ) {
    const rows = await tx.$queryRaw<
      {
        id: string;
        number: string;
        status: string;
        saleId: string | null;
        customerId: string | null;
        codAmount: string;
        codCollectedAmount: string;
      }[]
    >`SELECT "id","number","status","saleId","customerId","codAmount"::text AS "codAmount",
             "codCollectedAmount"::text AS "codCollectedAmount"
      FROM "Delivery"
      WHERE "id" = ${deliveryId} AND "tenantId" = ${user.tenantId} AND "deletedAt" IS NULL
      FOR UPDATE`;
    const delivery = rows[0];
    if (!delivery) throw new NotFoundException('Delivery not found');
    if (['RETURNED', 'CANCELLED'].includes(delivery.status)) {
      throw new ConflictException('A returned/cancelled delivery cannot collect COD');
    }
    const cod = poishaOf(delivery.codAmount);
    const already = poishaOf(delivery.codCollectedAmount);
    if (already + amountPoisha > cod) {
      throw new UnprocessableEntityException(
        `COD collection exceeds amount to collect ${bdt(Math.max(0, cod - already))}`,
      );
    }
    if (bankAccountId) await applyBankDelta(tx, user.tenantId, bankAccountId, amountPoisha);

    let appliedToSale = 0;
    if (delivery.saleId) {
      const saleRows = await tx.$queryRaw<
        {
          id: string;
          invoiceNo: string;
          status: string;
          customerId: string | null;
          paidAmount: string;
          dueAmount: string;
          totalAmount: string;
          returnedAmount: string;
          loyaltyPointsEarned: string;
          loyaltyPointsPotential: string | null;
        }[]
      >`SELECT "id","invoiceNo","status","customerId","paidAmount"::text AS "paidAmount",
               "dueAmount"::text AS "dueAmount","totalAmount"::text AS "totalAmount",
               "returnedAmount"::text AS "returnedAmount",
               "loyaltyPointsEarned"::text AS "loyaltyPointsEarned",
               "loyaltyPointsPotential"::text AS "loyaltyPointsPotential"
        FROM "Sale"
        WHERE "id" = ${delivery.saleId} AND "tenantId" = ${user.tenantId} AND "deletedAt" IS NULL
        FOR UPDATE`;
      const sale = saleRows[0];
      if (sale && sale.status !== 'CANCELLED') {
        appliedToSale = Math.min(amountPoisha, poishaOf(sale.dueAmount));
        if (appliedToSale > 0) {
          const paidAfter = poishaOf(sale.paidAmount) + appliedToSale;
          const dueAfter = poishaOf(sale.dueAmount) - appliedToSale;
          // Retroactive loyalty, same rule as baki collection.
          const totalPoisha = poishaOf(sale.totalAmount);
          const alreadyAwarded = Number(sale.loyaltyPointsEarned ?? 0);
          let potential =
            sale.loyaltyPointsPotential == null ? null : Number(sale.loyaltyPointsPotential);
          if (
            potential == null &&
            alreadyAwarded > 0 &&
            poishaOf(sale.paidAmount) > 0 &&
            totalPoisha > 0
          ) {
            potential = roundPoints((alreadyAwarded * totalPoisha) / poishaOf(sale.paidAmount));
          }
          let award = 0;
          if (potential != null && potential > 0 && totalPoisha > 0) {
            const earnablePaid = Math.min(
              paidAfter,
              Math.max(0, totalPoisha - poishaOf(sale.returnedAmount)),
            );
            award = Math.max(
              0,
              roundPoints(roundPoints((potential * earnablePaid) / totalPoisha) - alreadyAwarded),
            );
          }
          await tx.payment.create({
            data: {
              tenantId: user.tenantId,
              direction: 'IN',
              method,
              amount: dec(appliedToSale),
              saleId: sale.id,
              customerId: sale.customerId,
              deliveryId,
              bankAccountId: bankAccountId ?? null,
              createdByMembershipId: user.membershipId,
              reference: reference?.trim() || delivery.number,
              note: `COD collected on delivery ${delivery.number} (${sale.invoiceNo})`,
            },
          });
          await tx.sale.update({
            where: { id: sale.id },
            data: {
              paidAmount: dec(paidAfter),
              dueAmount: dec(dueAfter),
              paymentStatus: dueAfter === 0 ? 'PAID' : 'PARTIALLY_PAID',
              ...(award > 0
                ? {
                    loyaltyPointsEarned: roundPoints(alreadyAwarded + award),
                    loyaltyEarnPaidBasisPoisha: paidAfter,
                    ...(sale.loyaltyPointsPotential == null && potential != null
                      ? { loyaltyPointsPotential: potential }
                      : {}),
                  }
                : {}),
            },
          });
          await tx.invoice.updateMany({
            where: { saleId: sale.id, tenantId: user.tenantId },
            data: {
              paidAmount: dec(paidAfter),
              dueAmount: dec(dueAfter),
              status: dueAfter === 0 ? 'PAID' : 'ISSUED',
            },
          });
          if (sale.customerId) {
            const custRows = await tx.$queryRaw<
              { currentBalance: string; loyaltyPoints: string }[]
            >`SELECT "currentBalance"::text AS "currentBalance","loyaltyPoints"::text AS "loyaltyPoints"
              FROM "Customer"
              WHERE "id" = ${sale.customerId} AND "tenantId" = ${user.tenantId} FOR UPDATE`;
            if (custRows[0]) {
              await tx.customer.update({
                where: { id: sale.customerId },
                data: {
                  currentBalance: dec(
                    Math.max(0, poishaOf(custRows[0].currentBalance) - appliedToSale),
                  ),
                  ...(award > 0
                    ? {
                        loyaltyPoints: roundPoints(Number(custRows[0].loyaltyPoints) + award),
                      }
                    : {}),
                },
              });
            }
          }
        }
      }
    }
    const remainder = amountPoisha - appliedToSale;
    if (remainder > 0) {
      await tx.payment.create({
        data: {
          tenantId: user.tenantId,
          direction: 'IN',
          method,
          amount: dec(remainder),
          deliveryId,
          bankAccountId: appliedToSale > 0 ? null : (bankAccountId ?? null),
          createdByMembershipId: user.membershipId,
          reference: reference?.trim() || delivery.number,
          note: `COD collected on delivery ${delivery.number}`,
        },
      });
    }
    await tx.delivery.update({
      where: { id: deliveryId },
      data: {
        codCollectedAmount: dec(already + amountPoisha),
        codMethod: method,
        codCollectedAt: new Date(),
        // New money after a settlement is unsettled again.
        codSettledAt: null,
        codSettledByMembershipId: null,
      },
    });
    return { appliedToSale, remainder, number: delivery.number };
  }

  async collectCod(user: AuthenticatedUser, id: string, dto: CollectCodDto) {
    const existing = await this.find(user, id);
    if (!['ON_THE_WAY', 'PICKED_UP', 'DELIVERED'].includes(existing.status)) {
      throw new ConflictException('COD can be collected once the parcel is picked up / delivered');
    }
    const amountPoisha = poishaOf(dto.amount);
    if (amountPoisha <= 0) throw new BadRequestException('amount must be positive');
    const method = dto.method ?? 'CASH';
    assertMethodBankAccount(method, dto.bankAccountId);
    const result = await this.prisma.db.$transaction((tx) =>
      this.collectCodInTx(tx, user, id, amountPoisha, method, dto.bankAccountId, dto.reference),
    );
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'delivery.cod.collect',
      entityType: 'Delivery',
      entityId: id,
      metadata: { amount: dec(amountPoisha), method, appliedToSale: dec(result.appliedToSale) },
    });
    return this.get(user, id);
  }

  async setStatus(user: AuthenticatedUser, id: string, dto: UpdateDeliveryStatusDto) {
    const existing = await this.find(user, id);
    const from = existing.status as DeliveryStatusInput;
    if (from !== dto.status && !DELIVERY_TRANSITIONS[from].includes(dto.status)) {
      throw new UnprocessableEntityException(`Delivery cannot move from ${from} to ${dto.status}`);
    }
    const codPoisha = poishaOf(dto.codCollectedAmount ?? 0);
    if (codPoisha > 0) {
      if (dto.status !== 'DELIVERED') {
        throw new BadRequestException('COD is collected on delivery (status DELIVERED)');
      }
      if (!user.permissions.includes('delivery.collect')) {
        throw new ForbiddenException('You do not have permission to collect COD');
      }
      assertMethodBankAccount(dto.codMethod ?? 'CASH', dto.bankAccountId);
    }
    let rider = null;
    if (dto.riderEmployeeId) rider = await this.validateRider(user, dto.riderEmployeeId);
    if (
      dto.status === 'ASSIGNED' &&
      !rider &&
      !dto.riderName?.trim() &&
      !existing.riderEmployeeId &&
      !existing.riderName
    ) {
      throw new BadRequestException('Assign a rider (employee or name) to move to ASSIGNED');
    }

    const now = new Date();
    await this.prisma.db.$transaction(async (tx) => {
      if (codPoisha > 0) {
        await this.collectCodInTx(
          tx,
          user,
          id,
          codPoisha,
          dto.codMethod ?? 'CASH',
          dto.bankAccountId,
        );
      }
      await tx.delivery.update({
        where: { id },
        data: {
          status: dto.status,
          ...(rider
            ? {
                riderEmployeeId: rider.id,
                riderName: dto.riderName?.trim() || rider.name,
                riderPhone: dto.riderPhone?.trim() || rider.phone,
              }
            : {
                ...(dto.riderName?.trim() ? { riderName: dto.riderName.trim() } : {}),
                ...(dto.riderPhone?.trim() ? { riderPhone: dto.riderPhone.trim() } : {}),
              }),
          ...(dto.status === 'ASSIGNED' && !existing.assignedAt ? { assignedAt: now } : {}),
          ...(dto.status === 'PICKED_UP' && !existing.pickedUpAt ? { pickedUpAt: now } : {}),
          ...(dto.status === 'ON_THE_WAY' && !existing.onTheWayAt ? { onTheWayAt: now } : {}),
          ...(dto.status === 'DELIVERED'
            ? {
                deliveredAt: now,
                ...(dto.proofNote?.trim() ? { proofNote: dto.proofNote.trim() } : {}),
              }
            : {}),
          ...(dto.status === 'FAILED'
            ? {
                failedAt: now,
                ...(dto.failureReason?.trim() ? { failureReason: dto.failureReason.trim() } : {}),
              }
            : {}),
          ...(dto.status === 'RETURNED' ? { returnedAt: now } : {}),
          ...(dto.status === 'CANCELLED' ? { cancelledAt: now } : {}),
        },
      });
    });

    if (dto.status === 'DELIVERED' && from !== 'DELIVERED') {
      await createNotification(this.prisma.db, {
        tenantId: user.tenantId,
        type: 'PAYMENT_RECEIVED',
        title: `Delivery ${existing.number} delivered`,
        body: `${existing.customerName} received the parcel${codPoisha > 0 ? `; COD ${bdt(codPoisha)} collected` : ''}.`,
        entityType: 'Delivery',
        entityId: id,
        dedupeKey: `delivery-delivered:${id}`,
      }).catch(() => undefined);
    }
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'delivery.status',
      entityType: 'Delivery',
      entityId: id,
      metadata: { number: existing.number, from, to: dto.status, cod: dec(codPoisha) },
    });
    return this.get(user, id);
  }

  /** Rider-wise unsettled COD (collected, not yet handed to the shop). */
  async settlements(user: AuthenticatedUser, branchId?: string) {
    const db = this.tenant(user);
    if (branchId) await this.branchAccess.assertBranchAccess(user, branchId);
    const rows = await db.delivery.findMany({
      where: {
        deletedAt: null,
        codCollectedAmount: { gt: 0 },
        codSettledAt: null,
        ...(branchId ? { branchId } : {}),
      },
      include: INCLUDE,
      orderBy: { codCollectedAt: 'asc' },
    });
    const byRider = new Map<
      string,
      {
        riderKey: string;
        riderEmployeeId: string | null;
        riderName: string;
        riderPhone: string | null;
        deliveries: ReturnType<typeof serializeDelivery>[];
        totalUnsettled: number;
      }
    >();
    for (const row of rows) {
      const key = row.riderEmployeeId ?? `ext:${(row.riderName ?? 'unknown').toLowerCase()}`;
      const entry = byRider.get(key) ?? {
        riderKey: key,
        riderEmployeeId: row.riderEmployeeId,
        riderName: row.riderName ?? row.rider?.name ?? 'Unknown rider',
        riderPhone: row.riderPhone ?? row.rider?.phone ?? null,
        deliveries: [],
        totalUnsettled: 0,
      };
      entry.deliveries.push(serializeDelivery(row));
      entry.totalUnsettled += poishaOf(row.codCollectedAmount);
      byRider.set(key, entry);
    }
    const riders = [...byRider.values()].map((r) => ({
      ...r,
      totalUnsettled: dec(r.totalUnsettled),
    }));
    return {
      riders,
      totalUnsettled: dec(rows.reduce((s, d) => s + poishaOf(d.codCollectedAmount), 0)),
    };
  }

  async settleCod(user: AuthenticatedUser, dto: SettleCodDto) {
    const db = this.tenant(user);
    const rows = await db.delivery.findMany({
      where: { id: { in: dto.deliveryIds }, deletedAt: null },
      select: {
        id: true,
        branchId: true,
        codCollectedAmount: true,
        codSettledAt: true,
        number: true,
      },
    });
    if (rows.length !== new Set(dto.deliveryIds).size) {
      throw new NotFoundException('One or more deliveries not found');
    }
    for (const row of rows) await this.branchAccess.assertBranchAccess(user, row.branchId);
    const unsettled = rows.filter((r) => !r.codSettledAt && poishaOf(r.codCollectedAmount) > 0);
    if (unsettled.length === 0) {
      throw new ConflictException('No unsettled COD on the selected deliveries');
    }
    const totalPoisha = unsettled.reduce((s, r) => s + poishaOf(r.codCollectedAmount), 0);
    await db.delivery.updateMany({
      where: { id: { in: unsettled.map((r) => r.id) }, codSettledAt: null },
      data: { codSettledAt: new Date(), codSettledByMembershipId: user.membershipId },
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'delivery.cod.settle',
      entityType: 'Delivery',
      entityId: unsettled[0]!.id,
      metadata: {
        deliveries: unsettled.map((r) => r.number),
        total: dec(totalPoisha),
      },
    });
    return { ok: true as const, settled: unsettled.length, total: dec(totalPoisha) };
  }

  async remove(user: AuthenticatedUser, id: string) {
    const existing = await this.find(user, id);
    if (poishaOf(existing.codCollectedAmount) > 0) {
      throw new ConflictException('A delivery with collected COD cannot be deleted');
    }
    if (!['PENDING', 'CANCELLED', 'FAILED'].includes(existing.status)) {
      throw new ConflictException('Only a pending/cancelled/failed delivery can be deleted');
    }
    await this.tenant(user).delivery.updateMany({
      where: { id, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    return { ok: true as const };
  }
}
