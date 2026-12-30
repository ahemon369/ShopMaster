import { createHash, randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  daysBetweenDates,
  leaseCoversMonth,
  leaseExpiryBucket,
  leaseRenewalPeriod,
  formatMoneyAmount,
  rentPeriodLabel,
  rentReminderMessage,
  defaultNextIncreaseDate,
  normalizeLimits,
  parseRentPeriod,
  rentDueDate,
  rentInvoiceTotals,
  rentalProfitTotals,
  rentPeriodKey,
} from '@shopmaster/shared';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import { mergedBusinessSettings } from '../../common/business-settings';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { applyBankDelta, assertMethodBankAccount } from '../../common/bank';
import {
  assertValidDhakaDate,
  dhakaDateOnly,
  dhakaDayStartUtc,
  dhakaToday,
} from '../../common/dhaka-date';
import { toCsv } from '../../common/csv';
import { dec, poishaOf } from '../../common/money';
import { currentSubscription } from '../../common/plan-limits';
import { PrismaService } from '../prisma/prisma.service';
import {
  applyLateFeesForTenant,
  applyRentIncreasesForTenant,
  autoGenerateRentEnabled,
  createNotification,
  generateRentInvoicesForTenant,
} from '@shopmaster/db';
import type {
  AddRentChargeDto,
  CollectRentDto,
  CreateRentalDepositTransactionDto,
  CreateRentalLeaseDto,
  CreateRentalMaintenanceDto,
  CreateRentalPropertyDto,
  CreateRentalTenantDto,
  CreateRentChequeDto,
  CreateRentalDocumentDto,
  CreateRentalUnitDto,
  EndRentalLeaseDto,
  GenerateRentInvoicesDto,
  ListRentInvoicesQueryDto,
  ListRentChequesQueryDto,
  ListRentalDocumentsQueryDto,
  MarkRentalRemindersDto,
  RentChequeStatusDto,
  RenewRentalLeaseDto,
  RentalProfitReportQueryDto,
  UpdateRentChequeDto,
  UpdateRentalDocumentDto,
  UpdateRentalLeaseDto,
  UpdateRentalPropertyDto,
  UpdateRentalTenantDto,
  UpdateRentalUnitDto,
  WaiveLateFeeDto,
} from './rental.dto';

// Prisma transaction client, loosely typed like provisioning/emi-plan.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Tx = any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = any;

const INVOICE_INCLUDE = {
  charges: { orderBy: { createdAt: 'asc' } },
  payments: {
    orderBy: { paidAt: 'asc' },
    select: {
      id: true,
      direction: true,
      method: true,
      amount: true,
      reference: true,
      note: true,
      paidAt: true,
    },
  },
  lease: {
    include: {
      unit: {
        include: {
          property: {
            select: {
              id: true,
              name: true,
              branchId: true,
              address: true,
              buildingNo: true,
              zone: true,
              street: true,
              eleNo: true,
              area: true,
            },
          },
        },
      },
      rentalTenant: { select: { id: true, name: true, phone: true } },
    },
  },
} as const;

const hashPortalToken = (raw: string) => createHash('sha256').update(raw).digest('hex');
const maskNid = (nid: string | null): string | null => (nid ? `••••${nid.slice(-4)}` : null);
const dateOnly = (value: Date | null): string | null =>
  value ? value.toISOString().slice(0, 10) : null;

/**
 * Home Rent plan (2026-12-29). Accounting: rent collection is a
 * Payment IN linked rentInvoiceId ONLY (no sale/customer), so the
 * dashboard/reports "collected" definition (sale/baki money) is
 * unchanged; day-closing counts it as otherCashIn (branch via the
 * property) and accounting P&L adds it as other income "Home rent".
 * Maintenance creates a linked Expense row (counted once in P&L and
 * day-closing). Advance/security deposit taken are lease records
 * only — held money, not income, so no Payment row at lease start.
 * Deposit settlement (Step 7) writes the Payment when held money
 * moves: refund OUT, invoice adjustment IN (rent income), deduction
 * IN retained (other income). Balance = deposit - ledger sum.
 * Plan limits reuse shared keys: maxBranches = buildings,
 * maxProducts = units (see DEFAULT_PLANS HOME_RENT).
 */
@Injectable()
export class RentalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccess: BranchAccessService,
  ) {}

  private tenant(user: AuthenticatedUser) {
    return this.prisma.tenant(user.tenantId);
  }

  /** Business currency (BDT default / QAR) + company header for rental
   * display, receipt and tenancy-contract print. Phone/email are the
   * Tenant profile columns; CR no. is a business setting. */
  private async companyInfo(user: AuthenticatedUser) {
    const tenant = await this.prisma.db.tenant.findUnique({
      where: { id: user.tenantId },
      select: { name: true, logoUrl: true, phone: true, email: true, settings: true },
    });
    const settings = mergedBusinessSettings(tenant?.settings);
    return {
      currency: settings.currency,
      company: {
        name: tenant?.name ?? '',
        logoUrl: tenant?.logoUrl ?? null,
        crNo: settings.crNo || null,
        phone: tenant?.phone ?? null,
        email: tenant?.email ?? null,
      },
    };
  }

  // ---------------------------------------------------------- serializers
  /** Property summary embedded in unit/lease/invoice rows. */
  private propertyRef(row: Row) {
    if (!row) return undefined;
    return {
      id: row.id,
      name: row.name,
      address: row.address ?? null,
      buildingNo: row.buildingNo ?? null,
      zone: row.zone ?? null,
      street: row.street ?? null,
      eleNo: row.eleNo ?? null,
      area: row.area ?? null,
      ...(row.branchId !== undefined ? { branchId: row.branchId } : {}),
    };
  }

  private property(row: Row) {
    return {
      id: row.id,
      branchId: row.branchId,
      name: row.name,
      address: row.address,
      buildingNo: row.buildingNo ?? null,
      zone: row.zone ?? null,
      street: row.street ?? null,
      eleNo: row.eleNo ?? null,
      area: row.area ?? null,
      note: row.note,
      units: row.units?.map((u: Row) => this.unit(u)),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private unit(row: Row) {
    return {
      id: row.id,
      propertyId: row.propertyId,
      property: this.propertyRef(row.property),
      name: row.name,
      floor: row.floor,
      propertyType: row.propertyType ?? null,
      monthlyRent: dec(poishaOf(row.monthlyRent)),
      status: row.status,
      note: row.note,
      activeLease: row.leases?.[0]
        ? {
            id: row.leases[0].id,
            rentalTenant: row.leases[0].rentalTenant,
            monthlyRent: dec(poishaOf(row.leases[0].monthlyRent)),
            kahramaaIncluded: row.leases[0].kahramaaIncluded ?? false,
            startDate: dateOnly(row.leases[0].startDate),
            endDate: dateOnly(row.leases[0].endDate),
          }
        : null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private rentalTenant(row: Row) {
    return {
      id: row.id,
      name: row.name,
      phone: row.phone,
      nidMasked: maskNid(row.nid),
      address: row.address,
      note: row.note,
      activeLeases: row._count?.leases ?? row.leases?.length ?? undefined,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private lease(row: Row) {
    const depositTxs: Row[] = row.depositTransactions ?? [];
    const depositSettled = depositTxs.reduce((sum, tx) => sum + poishaOf(tx.amount), 0);
    const depositTotal = poishaOf(row.securityDepositAmount);
    return {
      id: row.id,
      unitId: row.unitId,
      rentalTenantId: row.rentalTenantId,
      unit: row.unit
        ? {
            id: row.unit.id,
            name: row.unit.name,
            floor: row.unit.floor,
            propertyType: row.unit.propertyType ?? null,
            status: row.unit.status,
            property: this.propertyRef(row.unit.property),
          }
        : undefined,
      rentalTenant: row.rentalTenant
        ? {
            id: row.rentalTenant.id,
            name: row.rentalTenant.name,
            phone: row.rentalTenant.phone,
          }
        : undefined,
      startDate: dateOnly(row.startDate),
      endDate: dateOnly(row.endDate),
      monthlyRent: dec(poishaOf(row.monthlyRent)),
      dueDay: row.dueDay,
      advanceAmount: dec(poishaOf(row.advanceAmount)),
      securityDepositAmount: dec(depositTotal),
      depositSettledAmount: dec(depositSettled),
      depositBalance: dec(Math.max(depositTotal - depositSettled, 0)),
      depositTransactions: depositTxs.map((tx) => this.depositTransaction(tx)),
      kahramaaIncluded: row.kahramaaIncluded ?? false,
      annualIncreasePercent: Number(row.annualIncreasePercent ?? 0),
      nextIncreaseDate: dateOnly(row.nextIncreaseDate ?? null),
      status: row.status,
      note: row.note,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private invoice(row: Row) {
    return {
      id: row.id,
      leaseId: row.leaseId,
      number: row.number,
      period: rentPeriodKey(row.periodYear, row.periodMonth),
      periodYear: row.periodYear,
      periodMonth: row.periodMonth,
      dueDate: dateOnly(row.dueDate),
      rentAmount: dec(poishaOf(row.rentAmount)),
      utilityAmount: dec(poishaOf(row.utilityAmount)),
      totalAmount: dec(poishaOf(row.totalAmount)),
      paidAmount: dec(poishaOf(row.paidAmount)),
      dueAmount: dec(poishaOf(row.dueAmount)),
      status: row.status,
      note: row.note,
      lateFeeAmount: dec(
        (row.charges ?? [])
          .filter((c: Row) => c.type === 'LATE_FEE' && !c.waivedAt)
          .reduce((sum: number, c: Row) => sum + poishaOf(c.amount), 0),
      ),
      lateFeeWaived: (row.charges ?? []).some((c: Row) => c.type === 'LATE_FEE' && c.waivedAt),
      charges: row.charges?.map((c: Row) => ({
        id: c.id,
        type: c.type,
        label: c.label,
        amount: dec(poishaOf(c.amount)),
        waivedAt: c.waivedAt ?? null,
        waivedNote: c.waivedNote ?? null,
        createdAt: c.createdAt,
      })),
      payments: row.payments?.map((p: Row) => ({
        ...p,
        amount: dec(poishaOf(p.amount)),
      })),
      lease: row.lease
        ? {
            id: row.lease.id,
            monthlyRent: dec(poishaOf(row.lease.monthlyRent)),
            dueDay: row.lease.dueDay,
            kahramaaIncluded: row.lease.kahramaaIncluded ?? false,
            startDate: dateOnly(row.lease.startDate),
            endDate: dateOnly(row.lease.endDate),
            securityDepositAmount: dec(poishaOf(row.lease.securityDepositAmount ?? 0)),
            unit: row.lease.unit
              ? {
                  id: row.lease.unit.id,
                  name: row.lease.unit.name,
                  floor: row.lease.unit.floor,
                  propertyType: row.lease.unit.propertyType ?? null,
                  property: this.propertyRef(row.lease.unit.property),
                }
              : undefined,
            rentalTenant: row.lease.rentalTenant,
          }
        : undefined,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private document(row: Row) {
    return {
      id: row.id,
      rentalTenantId: row.rentalTenantId,
      leaseId: row.leaseId,
      propertyId: row.propertyId,
      type: row.type,
      name: row.name,
      fileUrl: row.fileUrl,
      fileKey: row.fileKey,
      contentType: row.contentType,
      sizeBytes: row.sizeBytes,
      note: row.note,
      rentalTenant: row.rentalTenant
        ? { id: row.rentalTenant.id, name: row.rentalTenant.name, phone: row.rentalTenant.phone }
        : null,
      lease: row.lease
        ? {
            id: row.lease.id,
            status: row.lease.status,
            startDate: dateOnly(row.lease.startDate),
            endDate: dateOnly(row.lease.endDate),
            unit: row.lease.unit ? { id: row.lease.unit.id, name: row.lease.unit.name } : null,
          }
        : null,
      property: row.property ? { id: row.property.id, name: row.property.name } : null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private cheque(row: Row) {
    return {
      id: row.id,
      rentalTenantId: row.rentalTenantId,
      leaseId: row.leaseId,
      rentInvoiceId: row.rentInvoiceId,
      bankName: row.bankName,
      chequeNo: row.chequeNo,
      amount: dec(poishaOf(row.amount)),
      dueDate: dateOnly(row.dueDate),
      status: row.status,
      depositedAt: row.depositedAt,
      clearedAt: row.clearedAt,
      bouncedAt: row.bouncedAt,
      paymentId: row.paymentId,
      note: row.note,
      rentalTenant: row.rentalTenant
        ? { id: row.rentalTenant.id, name: row.rentalTenant.name, phone: row.rentalTenant.phone }
        : null,
      lease: row.lease
        ? {
            id: row.lease.id,
            status: row.lease.status,
            unit: row.lease.unit ? { id: row.lease.unit.id, name: row.lease.unit.name } : null,
          }
        : null,
      rentInvoice: row.rentInvoice
        ? {
            id: row.rentInvoice.id,
            number: row.rentInvoice.number,
            status: row.rentInvoice.status,
            dueAmount: dec(poishaOf(row.rentInvoice.dueAmount)),
          }
        : null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private depositTransaction(row: Row) {
    return {
      id: row.id,
      leaseId: row.leaseId,
      type: row.type,
      amount: dec(poishaOf(row.amount)),
      method: row.method,
      rentInvoiceId: row.rentInvoiceId ?? null,
      rentInvoice: row.rentInvoice
        ? { id: row.rentInvoice.id, number: row.rentInvoice.number, status: row.rentInvoice.status }
        : null,
      paymentId: row.paymentId ?? null,
      reference: row.reference ?? null,
      note: row.note ?? null,
      createdAt: row.createdAt,
    };
  }

  // ------------------------------------------------------------- helpers
  /** HOME_RENT limit mapping: buildings = maxBranches, units = maxProducts. */
  private async assertRentalLimit(
    user: AuthenticatedUser,
    kind: 'properties' | 'units',
  ): Promise<void> {
    const sub = await currentSubscription(this.prisma, user.tenantId);
    if (!sub) return;
    const limits = normalizeLimits(sub.plan.limits);
    const limit = kind === 'properties' ? limits.maxBranches : limits.maxProducts;
    if (limit < 0) return;
    const db = this.tenant(user);
    const current =
      kind === 'properties'
        ? await db.rentalProperty.count({ where: { deletedAt: null } })
        : await db.rentalUnit.count({ where: { deletedAt: null } });
    if (current >= limit) {
      throw new ForbiddenException({
        error: 'plan_limit_exceeded',
        message: `Plan limit reached for ${kind}: ${current}/${limit}. Upgrade your plan to add more.`,
        limit,
        current,
        kind,
      });
    }
  }

  private async resolveBranchId(
    user: AuthenticatedUser,
    branchId?: string,
  ): Promise<string | null> {
    if (branchId) {
      await this.branchAccess.assertBranchAccess(user, branchId);
      return branchId;
    }
    const allowed = await this.branchAccess.allowedBranchIds(user);
    const branch = await this.tenant(user).branch.findFirst({
      where: {
        deletedAt: null,
        ...(allowed !== null ? { id: { in: allowed } } : {}),
      },
      orderBy: [{ isMain: 'desc' }, { createdAt: 'asc' }],
      select: { id: true },
    });
    return branch?.id ?? null;
  }

  /** RENT-000001 numbering under the TenantCounter row lock (EMI pattern). */
  private async nextInvoiceNumber(tx: Tx, tenantId: string): Promise<string> {
    await tx.$executeRaw`
      INSERT INTO "TenantCounter" ("id","tenantId","key","value","createdAt","updatedAt")
      VALUES (gen_random_uuid()::text, ${tenantId}, 'RENT_INVOICE', 0, now(), now())
      ON CONFLICT ("tenantId","key") DO NOTHING`;
    const rows = await tx.$queryRaw<{ id: string; value: number }[]>`
      SELECT "id","value" FROM "TenantCounter"
      WHERE "tenantId" = ${tenantId} AND "key" = 'RENT_INVOICE' FOR UPDATE`;
    const counter = rows[0]!;
    let next = counter.value;
    let number = '';
    for (;;) {
      next += 1;
      number = `RENT-${String(next).padStart(6, '0')}`;
      const clash = await tx.rentInvoice.findFirst({
        where: { tenantId, number },
        select: { id: true },
      });
      if (!clash) break;
    }
    await tx.tenantCounter.update({ where: { id: counter.id }, data: { value: next } });
    return number;
  }

  /** Create the month invoice for a lease inside tx; null if it exists. */
  private async createInvoiceInTx(
    tx: Tx,
    tenantId: string,
    lease: Row,
    year: number,
    month: number,
  ): Promise<Row | null> {
    const existing = await tx.rentInvoice.findFirst({
      where: { tenantId, leaseId: lease.id, periodYear: year, periodMonth: month },
      select: { id: true },
    });
    if (existing) return null;
    const totals = rentInvoiceTotals({
      rentPoisha: poishaOf(lease.monthlyRent),
      chargePoishaList: [],
      paidPoisha: 0,
    });
    return tx.rentInvoice.create({
      data: {
        tenantId,
        leaseId: lease.id,
        number: await this.nextInvoiceNumber(tx, tenantId),
        periodYear: year,
        periodMonth: month,
        dueDate: dhakaDateOnly(rentDueDate(year, month, lease.dueDay)),
        rentAmount: dec(totals.rentPoisha),
        utilityAmount: dec(0),
        totalAmount: dec(totals.totalPoisha),
        paidAmount: dec(0),
        dueAmount: dec(totals.duePoisha),
        status: totals.status,
      },
    });
  }

  /** Auto monthly invoice (Step 1): on summary/list load, create the
   * current Dhaka month invoice for active covering leases when the
   * autoGenerateRent setting is on (default). Idempotent; worker
   * daily job does the same when it resumes. */
  private async ensureCurrentMonthInvoices(user: AuthenticatedUser): Promise<void> {
    const tenant = await this.prisma.db.tenant.findUnique({
      where: { id: user.tenantId },
      select: { settings: true },
    });
    if (!autoGenerateRentEnabled(tenant?.settings)) return;
    const today = dhakaToday();
    await generateRentInvoicesForTenant(
      this.prisma.db,
      user.tenantId,
      Number(today.slice(0, 4)),
      Number(today.slice(5, 7)),
    );
  }

  /** Active leases ending within 90 days (or already past end). */
  private async expiringLeases(user: AuthenticatedUser, today: string) {
    const rows = await this.tenant(user).rentalLease.findMany({
      where: { deletedAt: null, status: 'ACTIVE', endDate: { not: null } },
      include: {
        unit: { include: { property: { select: { id: true, name: true } } } },
        rentalTenant: { select: { id: true, name: true, phone: true } },
      },
      orderBy: { endDate: 'asc' },
    });
    return rows
      .map((r: Row) => {
        const endDate = dateOnly(r.endDate)!;
        const daysLeft = daysBetweenDates(today, endDate);
        return {
          leaseId: r.id,
          unitId: r.unitId,
          unitName: r.unit?.name ?? '',
          propertyName: r.unit?.property?.name ?? '',
          tenantName: r.rentalTenant?.name ?? '',
          tenantPhone: r.rentalTenant?.phone ?? '',
          startDate: dateOnly(r.startDate),
          endDate,
          daysLeft,
          bucket: leaseExpiryBucket(daysLeft),
          monthlyRent: dec(poishaOf(r.monthlyRent)),
        };
      })
      .filter((l: Row) => l.bucket !== null);
  }

  /** Idempotent in-app alerts per lease+endDate+bucket (30/60/90/expired). */
  private async notifyExpiringLeases(
    user: AuthenticatedUser,
    expiring: Awaited<ReturnType<RentalService['expiringLeases']>>,
  ): Promise<void> {
    for (const lease of expiring) {
      const label =
        lease.bucket === 0
          ? `Lease expired ${Math.abs(lease.daysLeft)} day(s) ago`
          : `Lease expires in ${lease.daysLeft} day(s)`;
      await createNotification(this.prisma.db, {
        tenantId: user.tenantId,
        type: 'LEASE_EXPIRY',
        severity: lease.bucket === 0 || lease.bucket === 30 ? 'WARNING' : 'INFO',
        title: `${label}: ${lease.propertyName} · ${lease.unitName}`,
        body: `${lease.tenantName} — lease ends ${lease.endDate}. Renew or end the lease.`,
        entityType: 'RentalLease',
        entityId: lease.leaseId,
        dedupeKey: `lease-expiry:${lease.leaseId}:${lease.endDate}:${lease.bucket}`,
        metadata: { daysLeft: lease.daysLeft, bucket: lease.bucket },
      }).catch(() => undefined);
    }
  }

  // ------------------------------------------------------------ summary
  async summary(user: AuthenticatedUser, periodInput?: string) {
    await applyRentIncreasesForTenant(this.prisma.db, user.tenantId);
    await this.ensureCurrentMonthInvoices(user);
    await applyLateFeesForTenant(this.prisma.db, user.tenantId);
    const db = this.tenant(user);
    const today = dhakaToday();
    const period = periodInput ? parseRentPeriod(periodInput) : parseRentPeriod(today.slice(0, 7));
    if (!period) throw new BadRequestException('period must be YYYY-MM');
    const monthStart = dhakaDayStartUtc(`${rentPeriodKey(period.year, period.month)}-01`);
    const next =
      period.month === 12
        ? { year: period.year + 1, month: 1 }
        : { year: period.year, month: period.month + 1 };
    const monthEnd = dhakaDayStartUtc(`${rentPeriodKey(next.year, next.month)}-01`);

    const [
      properties,
      units,
      vacant,
      occupied,
      activeLeases,
      monthInvoices,
      dueAgg,
      collectedAgg,
      maintenanceAgg,
    ] = await Promise.all([
      db.rentalProperty.count({ where: { deletedAt: null } }),
      db.rentalUnit.count({ where: { deletedAt: null } }),
      db.rentalUnit.count({ where: { deletedAt: null, status: 'VACANT' } }),
      db.rentalUnit.count({ where: { deletedAt: null, status: 'OCCUPIED' } }),
      db.rentalLease.count({ where: { deletedAt: null, status: 'ACTIVE' } }),
      db.rentInvoice.aggregate({
        where: {
          deletedAt: null,
          periodYear: period.year,
          periodMonth: period.month,
          status: { not: 'VOID' },
        },
        _count: true,
        _sum: { totalAmount: true, paidAmount: true, dueAmount: true },
      }),
      db.rentInvoice.aggregate({
        where: { deletedAt: null, status: { in: ['UNPAID', 'PARTIAL'] } },
        _count: true,
        _sum: { dueAmount: true },
      }),
      db.payment.aggregate({
        where: {
          direction: 'IN',
          rentInvoiceId: { not: null },
          paidAt: { gte: monthStart, lt: monthEnd },
        },
        _sum: { amount: true },
      }),
      db.rentalMaintenance.aggregate({
        where: {
          deletedAt: null,
          expenseDate: { gte: monthStart, lt: monthEnd },
        },
        _count: true,
        _sum: { amount: true },
      }),
    ]);
    const expiringLeases = await this.expiringLeases(user, today);
    await this.notifyExpiringLeases(user, expiringLeases);
    const { currency, company } = await this.companyInfo(user);
    return {
      currency,
      company,
      period: rentPeriodKey(period.year, period.month),
      expiringLeases,
      expiringCounts: {
        expired: expiringLeases.filter((l) => l.bucket === 0).length,
        within30: expiringLeases.filter((l) => l.bucket === 30).length,
        within60: expiringLeases.filter((l) => l.bucket === 60).length,
        within90: expiringLeases.filter((l) => l.bucket === 90).length,
      },
      properties,
      units,
      vacantUnits: vacant,
      occupiedUnits: occupied,
      occupancyPercent: units > 0 ? Math.round((occupied / units) * 1000) / 10 : 0,
      activeLeases,
      monthInvoices: monthInvoices._count,
      monthBilled: dec(poishaOf(monthInvoices._sum.totalAmount)),
      monthInvoicePaid: dec(poishaOf(monthInvoices._sum.paidAmount)),
      monthDue: dec(poishaOf(monthInvoices._sum.dueAmount)),
      collectedThisMonth: dec(poishaOf(collectedAgg._sum.amount)),
      totalDue: dec(poishaOf(dueAgg._sum.dueAmount)),
      dueInvoices: dueAgg._count,
      maintenanceThisMonth: dec(poishaOf(maintenanceAgg._sum.amount)),
      maintenanceCount: maintenanceAgg._count,
    };
  }

  // ---------------------------------------------------------- properties
  async listProperties(user: AuthenticatedUser) {
    const rows = await this.tenant(user).rentalProperty.findMany({
      where: { deletedAt: null },
      include: {
        units: {
          where: { deletedAt: null },
          include: {
            leases: {
              where: { status: 'ACTIVE', deletedAt: null },
              include: {
                rentalTenant: { select: { id: true, name: true, phone: true } },
              },
              take: 1,
            },
          },
          orderBy: { name: 'asc' },
        },
      },
      orderBy: { name: 'asc' },
    });
    return { items: rows.map((r: Row) => this.property(r)) };
  }

  async createProperty(user: AuthenticatedUser, dto: CreateRentalPropertyDto) {
    await this.assertRentalLimit(user, 'properties');
    const branchId = await this.resolveBranchId(user, dto.branchId);
    const created = await this.tenant(user).rentalProperty.create({
      data: {
        tenantId: user.tenantId,
        branchId,
        name: dto.name.trim(),
        address: dto.address?.trim() || null,
        buildingNo: dto.buildingNo?.trim() || null,
        zone: dto.zone?.trim() || null,
        street: dto.street?.trim() || null,
        eleNo: dto.eleNo?.trim() || null,
        area: dto.area?.trim() || null,
        note: dto.note?.trim() || null,
      },
    });
    return this.property(created);
  }

  async updateProperty(user: AuthenticatedUser, id: string, dto: UpdateRentalPropertyDto) {
    const db = this.tenant(user);
    const existing = await db.rentalProperty.findFirst({ where: { id, deletedAt: null } });
    if (!existing) throw new NotFoundException('Property not found');
    const branchId =
      dto.branchId !== undefined ? await this.resolveBranchId(user, dto.branchId) : undefined;
    await db.rentalProperty.updateMany({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.address !== undefined ? { address: dto.address.trim() || null } : {}),
        ...(dto.buildingNo !== undefined ? { buildingNo: dto.buildingNo.trim() || null } : {}),
        ...(dto.zone !== undefined ? { zone: dto.zone.trim() || null } : {}),
        ...(dto.street !== undefined ? { street: dto.street.trim() || null } : {}),
        ...(dto.eleNo !== undefined ? { eleNo: dto.eleNo.trim() || null } : {}),
        ...(dto.area !== undefined ? { area: dto.area.trim() || null } : {}),
        ...(dto.note !== undefined ? { note: dto.note.trim() || null } : {}),
        ...(branchId !== undefined ? { branchId } : {}),
      },
    });
    return this.property(
      await db.rentalProperty.findFirst({ where: { id }, include: { units: true } }),
    );
  }

  async deleteProperty(user: AuthenticatedUser, id: string) {
    const db = this.tenant(user);
    const existing = await db.rentalProperty.findFirst({
      where: { id, deletedAt: null },
      include: { units: { where: { deletedAt: null }, select: { id: true } } },
    });
    if (!existing) throw new NotFoundException('Property not found');
    if (existing.units.length > 0) {
      throw new ConflictException('Delete the units first, then the property');
    }
    await db.rentalProperty.updateMany({ where: { id }, data: { deletedAt: new Date() } });
    return { ok: true };
  }

  // --------------------------------------------------------------- units
  async listUnits(user: AuthenticatedUser, propertyId?: string) {
    const rows = await this.tenant(user).rentalUnit.findMany({
      where: { deletedAt: null, ...(propertyId ? { propertyId } : {}) },
      include: {
        property: {
          select: {
            id: true,
            name: true,
            address: true,
            buildingNo: true,
            zone: true,
            street: true,
            eleNo: true,
            area: true,
          },
        },
        leases: {
          where: { status: 'ACTIVE', deletedAt: null },
          include: { rentalTenant: { select: { id: true, name: true, phone: true } } },
          take: 1,
        },
      },
      orderBy: [{ property: { name: 'asc' } }, { name: 'asc' }],
    });
    return { items: rows.map((r: Row) => this.unit(r)) };
  }

  async createUnit(user: AuthenticatedUser, dto: CreateRentalUnitDto) {
    const db = this.tenant(user);
    const property = await db.rentalProperty.findFirst({
      where: { id: dto.propertyId, deletedAt: null },
      select: { id: true },
    });
    if (!property) throw new NotFoundException('Property not found');
    await this.assertRentalLimit(user, 'units');
    const clash = await db.rentalUnit.findFirst({
      where: { propertyId: dto.propertyId, name: dto.name.trim(), deletedAt: null },
      select: { id: true },
    });
    if (clash) throw new ConflictException(`Unit "${dto.name.trim()}" already exists here`);
    const created = await db.rentalUnit.create({
      data: {
        tenantId: user.tenantId,
        propertyId: dto.propertyId,
        name: dto.name.trim(),
        floor: dto.floor?.trim() || null,
        propertyType: dto.propertyType?.trim() || null,
        monthlyRent: dec(poishaOf(dto.monthlyRent)),
        status: dto.status ?? 'VACANT',
        note: dto.note?.trim() || null,
      },
      include: {
        property: {
          select: {
            id: true,
            name: true,
            address: true,
            buildingNo: true,
            zone: true,
            street: true,
            eleNo: true,
            area: true,
          },
        },
      },
    });
    return this.unit(created);
  }

  async updateUnit(user: AuthenticatedUser, id: string, dto: UpdateRentalUnitDto) {
    const db = this.tenant(user);
    const existing = await db.rentalUnit.findFirst({ where: { id, deletedAt: null } });
    if (!existing) throw new NotFoundException('Unit not found');
    if (dto.status === 'VACANT' && existing.status === 'OCCUPIED') {
      throw new ConflictException('End the active lease first — the unit then becomes vacant');
    }
    await db.rentalUnit.updateMany({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.floor !== undefined ? { floor: dto.floor.trim() || null } : {}),
        ...(dto.propertyType !== undefined
          ? { propertyType: dto.propertyType.trim() || null }
          : {}),
        ...(dto.monthlyRent !== undefined ? { monthlyRent: dec(poishaOf(dto.monthlyRent)) } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(dto.note !== undefined ? { note: dto.note.trim() || null } : {}),
      },
    });
    return this.unit(
      await db.rentalUnit.findFirst({
        where: { id },
        include: {
          property: {
            select: {
              id: true,
              name: true,
              address: true,
              buildingNo: true,
              zone: true,
              street: true,
              eleNo: true,
              area: true,
            },
          },
        },
      }),
    );
  }

  async deleteUnit(user: AuthenticatedUser, id: string) {
    const db = this.tenant(user);
    const existing = await db.rentalUnit.findFirst({ where: { id, deletedAt: null } });
    if (!existing) throw new NotFoundException('Unit not found');
    const active = await db.rentalLease.count({
      where: { unitId: id, status: 'ACTIVE', deletedAt: null },
    });
    if (active > 0) throw new ConflictException('End the active lease before deleting the unit');
    await db.rentalUnit.updateMany({ where: { id }, data: { deletedAt: new Date() } });
    return { ok: true };
  }

  // -------------------------------------------------------- rental tenants
  async listRentalTenants(user: AuthenticatedUser) {
    const rows = await this.tenant(user).rentalTenant.findMany({
      where: { deletedAt: null },
      include: {
        _count: { select: { leases: { where: { status: 'ACTIVE', deletedAt: null } } } },
      },
      orderBy: { name: 'asc' },
    });
    return { items: rows.map((r: Row) => this.rentalTenant(r)) };
  }

  async createRentalTenant(user: AuthenticatedUser, dto: CreateRentalTenantDto) {
    const created = await this.tenant(user).rentalTenant.create({
      data: {
        tenantId: user.tenantId,
        name: dto.name.trim(),
        phone: dto.phone.trim(),
        nid: dto.nid?.trim() || null,
        address: dto.address?.trim() || null,
        note: dto.note?.trim() || null,
      },
    });
    return this.rentalTenant(created);
  }

  async updateRentalTenant(user: AuthenticatedUser, id: string, dto: UpdateRentalTenantDto) {
    const db = this.tenant(user);
    const existing = await db.rentalTenant.findFirst({ where: { id, deletedAt: null } });
    if (!existing) throw new NotFoundException('Rental tenant not found');
    await db.rentalTenant.updateMany({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.phone !== undefined ? { phone: dto.phone.trim() } : {}),
        ...(dto.nid !== undefined ? { nid: dto.nid.trim() || null } : {}),
        ...(dto.address !== undefined ? { address: dto.address.trim() || null } : {}),
        ...(dto.note !== undefined ? { note: dto.note.trim() || null } : {}),
      },
    });
    return this.rentalTenant(await db.rentalTenant.findFirst({ where: { id } }));
  }

  async deleteRentalTenant(user: AuthenticatedUser, id: string) {
    const db = this.tenant(user);
    const existing = await db.rentalTenant.findFirst({ where: { id, deletedAt: null } });
    if (!existing) throw new NotFoundException('Rental tenant not found');
    const active = await db.rentalLease.count({
      where: { rentalTenantId: id, status: 'ACTIVE', deletedAt: null },
    });
    if (active > 0) throw new ConflictException('End the active lease before deleting');
    await db.rentalTenant.updateMany({ where: { id }, data: { deletedAt: new Date() } });
    return { ok: true };
  }

  // -------------------------------------------------------------- leases
  async listLeases(user: AuthenticatedUser, status?: string) {
    const rows = await this.tenant(user).rentalLease.findMany({
      where: {
        deletedAt: null,
        ...(status ? { status: status as Row } : {}),
      },
      include: {
        unit: {
          include: {
            property: {
              select: {
                id: true,
                name: true,
                address: true,
                buildingNo: true,
                zone: true,
                street: true,
                eleNo: true,
                area: true,
              },
            },
          },
        },
        rentalTenant: { select: { id: true, name: true, phone: true } },
        depositTransactions: {
          orderBy: { createdAt: 'asc' },
          include: { rentInvoice: { select: { id: true, number: true, status: true } } },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    return { items: rows.map((r: Row) => this.lease(r)) };
  }

  async createLease(user: AuthenticatedUser, dto: CreateRentalLeaseDto) {
    assertValidDhakaDate(dto.startDate, 'startDate');
    if (dto.endDate) {
      assertValidDhakaDate(dto.endDate, 'endDate');
      if (dto.endDate < dto.startDate) {
        throw new BadRequestException('endDate must be on or after startDate');
      }
    }
    if (dto.nextIncreaseDate) assertValidDhakaDate(dto.nextIncreaseDate, 'nextIncreaseDate');
    const db = this.tenant(user);
    const [unit, rentalTenant] = await Promise.all([
      db.rentalUnit.findFirst({ where: { id: dto.unitId, deletedAt: null } }),
      db.rentalTenant.findFirst({
        where: { id: dto.rentalTenantId, deletedAt: null },
        select: { id: true },
      }),
    ]);
    if (!unit) throw new NotFoundException('Unit not found');
    if (!rentalTenant) throw new NotFoundException('Rental tenant not found');
    if (unit.status === 'MAINTENANCE') {
      throw new ConflictException('Unit is under maintenance');
    }
    const monthlyRentPoisha =
      dto.monthlyRent !== undefined ? poishaOf(dto.monthlyRent) : poishaOf(unit.monthlyRent);
    if (monthlyRentPoisha <= 0) {
      throw new UnprocessableEntityException('Monthly rent must be positive');
    }

    const created = await this.prisma.db.$transaction(async (tx: Tx) => {
      // Lock the unit row so two leases cannot race onto one unit.
      const locked = await tx.$queryRaw<{ id: string; status: string }[]>`
        SELECT "id", "status"::text AS "status" FROM "RentalUnit"
        WHERE "id" = ${dto.unitId} AND "tenantId" = ${user.tenantId}
          AND "deletedAt" IS NULL FOR UPDATE`;
      if (!locked[0]) throw new NotFoundException('Unit not found');
      const active = await tx.rentalLease.count({
        where: {
          tenantId: user.tenantId,
          unitId: dto.unitId,
          status: 'ACTIVE',
          deletedAt: null,
        },
      });
      if (active > 0) throw new ConflictException('Unit already has an active lease');
      const lease = await tx.rentalLease.create({
        data: {
          tenantId: user.tenantId,
          unitId: dto.unitId,
          rentalTenantId: dto.rentalTenantId,
          startDate: dhakaDateOnly(dto.startDate),
          endDate: dto.endDate ? dhakaDateOnly(dto.endDate) : null,
          monthlyRent: dec(monthlyRentPoisha),
          dueDay: dto.dueDay ?? 5,
          advanceAmount: dec(poishaOf(dto.advanceAmount ?? 0)),
          securityDepositAmount: dec(poishaOf(dto.securityDepositAmount ?? 0)),
          kahramaaIncluded: dto.kahramaaIncluded ?? false,
          annualIncreasePercent: (dto.annualIncreasePercent ?? 0).toFixed(2),
          nextIncreaseDate:
            (dto.annualIncreasePercent ?? 0) > 0
              ? dhakaDateOnly(dto.nextIncreaseDate ?? defaultNextIncreaseDate(dto.startDate))
              : dto.nextIncreaseDate
                ? dhakaDateOnly(dto.nextIncreaseDate)
                : null,
          status: 'ACTIVE',
          note: dto.note?.trim() || null,
        },
      });
      await tx.rentalUnit.updateMany({
        where: { id: dto.unitId, tenantId: user.tenantId },
        data: { status: 'OCCUPIED' },
      });
      // Auto-create the current month's invoice when the lease covers it.
      const today = dhakaToday();
      const period = parseRentPeriod(today.slice(0, 7))!;
      let invoice: Row | null = null;
      if (leaseCoversMonth(dto.startDate, dto.endDate ?? null, period.year, period.month)) {
        invoice = await this.createInvoiceInTx(tx, user.tenantId, lease, period.year, period.month);
      }
      return { lease, invoice };
    });

    const full = await db.rentalLease.findFirst({
      where: { id: created.lease.id },
      include: {
        unit: {
          include: {
            property: {
              select: {
                id: true,
                name: true,
                address: true,
                buildingNo: true,
                zone: true,
                street: true,
                eleNo: true,
                area: true,
              },
            },
          },
        },
        rentalTenant: { select: { id: true, name: true, phone: true } },
        depositTransactions: {
          orderBy: { createdAt: 'asc' },
          include: { rentInvoice: { select: { id: true, number: true, status: true } } },
        },
      },
    });
    return {
      ...this.lease(full),
      currentMonthInvoice: created.invoice
        ? { id: created.invoice.id, number: created.invoice.number }
        : null,
    };
  }

  /** Fix lease terms (rent/dates/Kahramaa/deposit) after entry. */
  async updateLease(user: AuthenticatedUser, id: string, dto: UpdateRentalLeaseDto) {
    const db = this.tenant(user);
    const existing = await db.rentalLease.findFirst({ where: { id, deletedAt: null } });
    if (!existing) throw new NotFoundException('Lease not found');
    const startDate = dto.startDate ?? dateOnly(existing.startDate)!;
    const endDate = dto.endDate ?? dateOnly(existing.endDate);
    if (dto.startDate) assertValidDhakaDate(dto.startDate, 'startDate');
    if (dto.endDate) assertValidDhakaDate(dto.endDate, 'endDate');
    if (dto.nextIncreaseDate) assertValidDhakaDate(dto.nextIncreaseDate, 'nextIncreaseDate');
    if (endDate && endDate < startDate) {
      throw new BadRequestException('endDate must be on or after startDate');
    }
    if (dto.securityDepositAmount !== undefined) {
      const settled = await db.rentalDepositTransaction.aggregate({
        where: { leaseId: id },
        _sum: { amount: true },
      });
      if (poishaOf(dto.securityDepositAmount) < poishaOf(settled._sum.amount)) {
        throw new UnprocessableEntityException(
          'Security deposit cannot be less than the amount already settled',
        );
      }
    }
    await db.rentalLease.updateMany({
      where: { id },
      data: {
        ...(dto.startDate !== undefined ? { startDate: dhakaDateOnly(dto.startDate) } : {}),
        ...(dto.endDate !== undefined ? { endDate: dhakaDateOnly(dto.endDate) } : {}),
        ...(dto.monthlyRent !== undefined ? { monthlyRent: dec(poishaOf(dto.monthlyRent)) } : {}),
        ...(dto.dueDay !== undefined ? { dueDay: dto.dueDay } : {}),
        ...(dto.advanceAmount !== undefined
          ? { advanceAmount: dec(poishaOf(dto.advanceAmount)) }
          : {}),
        ...(dto.securityDepositAmount !== undefined
          ? { securityDepositAmount: dec(poishaOf(dto.securityDepositAmount)) }
          : {}),
        ...(dto.kahramaaIncluded !== undefined ? { kahramaaIncluded: dto.kahramaaIncluded } : {}),
        ...(dto.annualIncreasePercent !== undefined
          ? { annualIncreasePercent: dto.annualIncreasePercent.toFixed(2) }
          : {}),
        ...(dto.nextIncreaseDate !== undefined
          ? { nextIncreaseDate: dhakaDateOnly(dto.nextIncreaseDate) }
          : dto.annualIncreasePercent !== undefined &&
              dto.annualIncreasePercent > 0 &&
              !existing.nextIncreaseDate
            ? { nextIncreaseDate: dhakaDateOnly(defaultNextIncreaseDate(startDate)) }
            : {}),
        ...(dto.note !== undefined ? { note: dto.note.trim() || null } : {}),
      },
    });
    const full = await db.rentalLease.findFirst({
      where: { id },
      include: {
        unit: {
          include: {
            property: {
              select: {
                id: true,
                name: true,
                address: true,
                buildingNo: true,
                zone: true,
                street: true,
                eleNo: true,
                area: true,
              },
            },
          },
        },
        rentalTenant: { select: { id: true, name: true, phone: true } },
        depositTransactions: {
          orderBy: { createdAt: 'asc' },
          include: { rentInvoice: { select: { id: true, number: true, status: true } } },
        },
      },
    });
    return this.lease(full);
  }

  /**
   * Tenancy-contract print data (Qatar paper style). This is the ONE
   * endpoint that returns the tenant's full NID/Qatar ID — the paper
   * contract shows it in full; every other response masks it. Guarded
   * by rental.view like the rest of the module.
   */
  async leaseContract(user: AuthenticatedUser, id: string) {
    const row = await this.tenant(user).rentalLease.findFirst({
      where: { id, deletedAt: null },
      include: {
        unit: { include: { property: true } },
        rentalTenant: true,
      },
    });
    if (!row) throw new NotFoundException('Lease not found');
    const { currency, company } = await this.companyInfo(user);
    return {
      currency,
      company,
      leaseId: row.id,
      status: row.status,
      // Paper contract date = tenancy start (re-entered contracts keep
      // their original date this way; there is no separate field).
      contractDate: dateOnly(row.startDate),
      startDate: dateOnly(row.startDate),
      endDate: dateOnly(row.endDate),
      monthlyRent: dec(poishaOf(row.monthlyRent)),
      advanceAmount: dec(poishaOf(row.advanceAmount)),
      securityDepositAmount: dec(poishaOf(row.securityDepositAmount)),
      kahramaaIncluded: row.kahramaaIncluded ?? false,
      dueDay: row.dueDay,
      property: this.property(row.unit.property),
      unit: {
        id: row.unit.id,
        name: row.unit.name,
        floor: row.unit.floor,
        propertyType: row.unit.propertyType ?? null,
      },
      rentalTenant: {
        id: row.rentalTenant.id,
        name: row.rentalTenant.name,
        phone: row.rentalTenant.phone,
        // Full ID for the printed contract only (see doc comment).
        nid: row.rentalTenant.nid,
        nidMasked: maskNid(row.rentalTenant.nid),
        address: row.rentalTenant.address,
      },
    };
  }

  /**
   * Renew: old lease ENDED (its endDate kept), new ACTIVE lease for the
   * next period with the same terms; rent/dates editable via dto.
   * Unit stays OCCUPIED throughout.
   */
  async renewLease(user: AuthenticatedUser, id: string, dto: RenewRentalLeaseDto) {
    const db = this.tenant(user);
    const old = await db.rentalLease.findFirst({ where: { id, deletedAt: null } });
    if (!old) throw new NotFoundException('Lease not found');
    if (old.status !== 'ACTIVE') throw new ConflictException('Lease is not active');
    const oldStart = dateOnly(old.startDate)!;
    const oldEnd = dateOnly(old.endDate);
    const defaults = leaseRenewalPeriod(oldStart, oldEnd);
    const startDate = dto.startDate ?? defaults?.startDate;
    if (!startDate) {
      throw new UnprocessableEntityException(
        'Lease has no end date — set startDate to renew an open-ended lease',
      );
    }
    const endDate = dto.endDate ?? defaults?.endDate ?? null;
    assertValidDhakaDate(startDate, 'startDate');
    if (endDate) {
      assertValidDhakaDate(endDate, 'endDate');
      if (endDate < startDate) {
        throw new BadRequestException('endDate must be on or after startDate');
      }
    }
    const monthlyRentPoisha =
      dto.monthlyRent !== undefined ? poishaOf(dto.monthlyRent) : poishaOf(old.monthlyRent);
    if (monthlyRentPoisha <= 0) {
      throw new UnprocessableEntityException('Monthly rent must be positive');
    }
    const created = await this.prisma.db.$transaction(async (tx: Tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "RentalUnit"
        WHERE "id" = ${old.unitId} AND "tenantId" = ${user.tenantId}
          AND "deletedAt" IS NULL FOR UPDATE`;
      if (!locked[0]) throw new NotFoundException('Unit not found');
      // Lock the lease row too: deposit settlement locks it, so a
      // refund/adjust cannot race the renewal transfer below.
      await tx.$queryRaw`SELECT "id" FROM "RentalLease"
        WHERE "id" = ${id} AND "tenantId" = ${user.tenantId} AND "deletedAt" IS NULL
        FOR UPDATE`;
      const fresh = await tx.rentalLease.findFirst({
        where: { id, tenantId: user.tenantId, deletedAt: null },
      });
      if (!fresh || fresh.status !== 'ACTIVE') {
        throw new ConflictException('Lease is not active');
      }
      const settledAgg = await tx.rentalDepositTransaction.aggregate({
        where: { tenantId: user.tenantId, leaseId: id },
        _sum: { amount: true },
      });
      const depositRemaining = Math.max(
        poishaOf(fresh.securityDepositAmount) - poishaOf(settledAgg._sum.amount),
        0,
      );
      await tx.rentalLease.updateMany({
        where: { id, tenantId: user.tenantId },
        data: { status: 'ENDED', endedAt: new Date() },
      });
      const lease = await tx.rentalLease.create({
        data: {
          tenantId: user.tenantId,
          unitId: old.unitId,
          rentalTenantId: old.rentalTenantId,
          startDate: dhakaDateOnly(startDate),
          endDate: endDate ? dhakaDateOnly(endDate) : null,
          monthlyRent: dec(monthlyRentPoisha),
          dueDay: dto.dueDay ?? old.dueDay,
          advanceAmount: dec(poishaOf(dto.advanceAmount ?? old.advanceAmount)),
          // Remaining held deposit carries over (not the original
          // amount — part may already be refunded/adjusted/deducted).
          securityDepositAmount: dec(
            dto.securityDepositAmount !== undefined
              ? poishaOf(dto.securityDepositAmount)
              : depositRemaining,
          ),
          kahramaaIncluded: dto.kahramaaIncluded ?? old.kahramaaIncluded,
          annualIncreasePercent: (
            dto.annualIncreasePercent ?? Number(old.annualIncreasePercent ?? 0)
          ).toFixed(2),
          nextIncreaseDate:
            (dto.annualIncreasePercent ?? Number(old.annualIncreasePercent ?? 0)) > 0
              ? dhakaDateOnly(dto.nextIncreaseDate ?? defaultNextIncreaseDate(startDate))
              : null,
          status: 'ACTIVE',
          note: old.note,
        },
      });
      if (depositRemaining > 0) {
        // Ledger-only transfer: old lease balance -> 0, new lease
        // holds the remaining deposit. No Payment/income movement.
        await tx.rentalDepositTransaction.create({
          data: {
            tenantId: user.tenantId,
            leaseId: id,
            type: 'TRANSFER',
            amount: dec(depositRemaining),
            method: 'CASH',
            note: 'Transferred to renewed lease',
          },
        });
      }
      await tx.rentalUnit.updateMany({
        where: { id: old.unitId, tenantId: user.tenantId },
        data: { status: 'OCCUPIED' },
      });
      const today = dhakaToday();
      const period = parseRentPeriod(today.slice(0, 7))!;
      let invoice: Row | null = null;
      if (leaseCoversMonth(startDate, endDate, period.year, period.month)) {
        invoice = await this.createInvoiceInTx(tx, user.tenantId, lease, period.year, period.month);
      }
      return { lease, invoice };
    });
    const full = await db.rentalLease.findFirst({
      where: { id: created.lease.id },
      include: {
        unit: {
          include: {
            property: {
              select: {
                id: true,
                name: true,
                address: true,
                buildingNo: true,
                zone: true,
                street: true,
                eleNo: true,
                area: true,
              },
            },
          },
        },
        rentalTenant: { select: { id: true, name: true, phone: true } },
        depositTransactions: {
          orderBy: { createdAt: 'asc' },
          include: { rentInvoice: { select: { id: true, number: true, status: true } } },
        },
      },
    });
    return {
      ...this.lease(full),
      renewedFromLeaseId: id,
      currentMonthInvoice: created.invoice
        ? { id: created.invoice.id, number: created.invoice.number }
        : null,
    };
  }

  // ------------------------------------------------- security deposit
  /** Deposit balance + ledger for one lease (Step 7). */
  async leaseDeposit(user: AuthenticatedUser, id: string) {
    const db = this.tenant(user);
    const lease = await db.rentalLease.findFirst({
      where: { id, deletedAt: null },
      include: {
        unit: { select: { id: true, name: true } },
        rentalTenant: { select: { id: true, name: true, phone: true } },
        depositTransactions: {
          orderBy: { createdAt: 'asc' },
          include: { rentInvoice: { select: { id: true, number: true, status: true } } },
        },
      },
    });
    if (!lease) throw new NotFoundException('Lease not found');
    const total = poishaOf(lease.securityDepositAmount);
    const byType = (type: string) =>
      lease.depositTransactions
        .filter((tx: Row) => tx.type === type)
        .reduce((sum: number, tx: Row) => sum + poishaOf(tx.amount), 0);
    const settled = lease.depositTransactions.reduce(
      (sum: number, tx: Row) => sum + poishaOf(tx.amount),
      0,
    );
    return {
      leaseId: lease.id,
      status: lease.status,
      unit: lease.unit,
      rentalTenant: lease.rentalTenant,
      securityDepositAmount: dec(total),
      refundedAmount: dec(byType('REFUND')),
      adjustedAmount: dec(byType('ADJUSTMENT')),
      deductedAmount: dec(byType('DEDUCTION')),
      transferredAmount: dec(byType('TRANSFER')),
      settledAmount: dec(settled),
      depositBalance: dec(Math.max(total - settled, 0)),
      transactions: lease.depositTransactions.map((tx: Row) => this.depositTransaction(tx)),
    };
  }

  /**
   * Settle held security deposit (Step 7), capped at the remaining
   * balance under a lease row lock (concurrent settlements cannot
   * overdraw):
   * - REFUND: Payment OUT cash/bank — held money returned.
   * - ADJUSTMENT: Payment IN linked to the unpaid rent invoice of
   *   this lease — held money becomes rent income, invoice paid.
   * - DEDUCTION: Payment IN retained (note/reason required) —
   *   recognised as other income ("Deposit deduction") in P&L.
   * Bank-account balances move in the same transaction when a
   * tracked account is given. No sale/customer link, so dashboard
   * "collected" (sale/baki) is unchanged; day-closing sees the cash.
   */
  async createDepositTransaction(
    user: AuthenticatedUser,
    id: string,
    dto: CreateRentalDepositTransactionDto,
  ) {
    const method = dto.method ?? 'CASH';
    assertMethodBankAccount(method, dto.bankAccountId);
    const amountPoisha = poishaOf(dto.amount);
    if (amountPoisha <= 0) throw new BadRequestException('Amount must be positive');
    const note = dto.note?.trim() || null;
    if (dto.type === 'DEDUCTION' && !note) {
      throw new UnprocessableEntityException('A deduction note (reason) is required');
    }
    if (dto.type === 'ADJUSTMENT' && !dto.rentInvoiceId) {
      throw new UnprocessableEntityException('rentInvoiceId is required for an adjustment');
    }
    if (dto.type !== 'ADJUSTMENT' && dto.rentInvoiceId) {
      throw new UnprocessableEntityException('rentInvoiceId is only allowed for an adjustment');
    }
    const createdId = await this.prisma.db.$transaction(async (tx: Tx) => {
      const locked = await tx.$queryRaw<Row[]>`
        SELECT "id", "securityDepositAmount"::text AS "securityDepositAmount"
        FROM "RentalLease"
        WHERE "id" = ${id} AND "tenantId" = ${user.tenantId} AND "deletedAt" IS NULL
        FOR UPDATE`;
      const lease = locked[0];
      if (!lease) throw new NotFoundException('Lease not found');
      const settledAgg = await tx.rentalDepositTransaction.aggregate({
        where: { tenantId: user.tenantId, leaseId: id },
        _sum: { amount: true },
      });
      const balance = poishaOf(lease.securityDepositAmount) - poishaOf(settledAgg._sum.amount);
      if (balance <= 0) throw new ConflictException('No security deposit balance remaining');
      if (amountPoisha > balance) {
        throw new UnprocessableEntityException(
          `Amount ${dec(amountPoisha)} exceeds deposit balance ${dec(balance)}`,
        );
      }

      let invoice: Row | null = null;
      if (dto.type === 'ADJUSTMENT') {
        const lockedInvoice = await tx.$queryRaw<Row[]>`
          SELECT "id", "leaseId", "status"::text AS "status",
                 "rentAmount"::text AS "rentAmount",
                 "utilityAmount"::text AS "utilityAmount",
                 "paidAmount"::text AS "paidAmount",
                 "dueAmount"::text AS "dueAmount"
          FROM "RentInvoice"
          WHERE "id" = ${dto.rentInvoiceId} AND "tenantId" = ${user.tenantId}
            AND "deletedAt" IS NULL
          FOR UPDATE`;
        invoice = lockedInvoice[0] ?? null;
        if (!invoice) throw new NotFoundException('Rent invoice not found');
        if (invoice.leaseId !== id) {
          throw new UnprocessableEntityException('Invoice does not belong to this lease');
        }
        if (invoice.status === 'VOID') throw new ConflictException('Invoice is void');
        const duePoisha = poishaOf(invoice.dueAmount);
        if (duePoisha <= 0) throw new ConflictException('Invoice is already fully paid');
        if (amountPoisha > duePoisha) {
          throw new UnprocessableEntityException(
            `Amount ${dec(amountPoisha)} exceeds invoice due ${dec(duePoisha)}`,
          );
        }
      }

      const direction = dto.type === 'REFUND' ? 'OUT' : 'IN';
      if (dto.bankAccountId) {
        await applyBankDelta(
          tx,
          user.tenantId,
          dto.bankAccountId,
          direction === 'IN' ? amountPoisha : -amountPoisha,
        );
      }
      const label =
        dto.type === 'REFUND'
          ? 'Security deposit refund'
          : dto.type === 'ADJUSTMENT'
            ? 'Security deposit adjusted against rent'
            : 'Security deposit deduction';
      const ledger = await tx.rentalDepositTransaction.create({
        data: {
          tenantId: user.tenantId,
          leaseId: id,
          type: dto.type,
          amount: dec(amountPoisha),
          method,
          rentInvoiceId: dto.type === 'ADJUSTMENT' ? dto.rentInvoiceId : null,
          reference: dto.reference?.trim() || null,
          note,
        },
      });
      const payment = await tx.payment.create({
        data: {
          tenantId: user.tenantId,
          direction,
          method,
          amount: dec(amountPoisha),
          rentInvoiceId: dto.type === 'ADJUSTMENT' ? dto.rentInvoiceId : null,
          rentalDepositTransactionId: ledger.id,
          bankAccountId: dto.bankAccountId ?? null,
          createdByMembershipId: user.membershipId,
          reference: dto.reference?.trim() || label,
          note: note ? `${label}: ${note}` : label,
        },
      });
      await tx.rentalDepositTransaction.update({
        where: { id: ledger.id },
        data: { paymentId: payment.id },
      });
      if (invoice) {
        const totals = rentInvoiceTotals({
          rentPoisha: poishaOf(invoice.rentAmount),
          chargePoishaList: [poishaOf(invoice.utilityAmount)],
          paidPoisha: poishaOf(invoice.paidAmount) + amountPoisha,
        });
        await tx.rentInvoice.updateMany({
          where: { id: invoice.id, tenantId: user.tenantId },
          data: {
            paidAmount: dec(totals.paidPoisha),
            dueAmount: dec(totals.duePoisha),
            status: totals.status,
          },
        });
      }
      return ledger.id as string;
    });
    const deposit = await this.leaseDeposit(user, id);
    return {
      ...deposit,
      transaction: deposit.transactions.find((tx: Row) => tx.id === createdId) ?? null,
    };
  }

  async endLease(user: AuthenticatedUser, id: string, dto: EndRentalLeaseDto) {
    const endDate = dto.endDate ?? dhakaToday();
    assertValidDhakaDate(endDate, 'endDate');
    const db = this.tenant(user);
    const lease = await db.rentalLease.findFirst({ where: { id, deletedAt: null } });
    if (!lease) throw new NotFoundException('Lease not found');
    if (lease.status !== 'ACTIVE') throw new ConflictException('Lease is not active');
    await this.prisma.db.$transaction(async (tx: Tx) => {
      await tx.rentalLease.updateMany({
        where: { id, tenantId: user.tenantId },
        data: {
          status: 'ENDED',
          endDate: dhakaDateOnly(endDate),
          endedAt: new Date(),
        },
      });
      const stillActive = await tx.rentalLease.count({
        where: {
          tenantId: user.tenantId,
          unitId: lease.unitId,
          status: 'ACTIVE',
          deletedAt: null,
        },
      });
      if (stillActive === 0) {
        await tx.rentalUnit.updateMany({
          where: { id: lease.unitId, tenantId: user.tenantId },
          data: { status: 'VACANT' },
        });
      }
    });
    const full = await db.rentalLease.findFirst({
      where: { id },
      include: {
        unit: {
          include: {
            property: {
              select: {
                id: true,
                name: true,
                address: true,
                buildingNo: true,
                zone: true,
                street: true,
                eleNo: true,
                area: true,
              },
            },
          },
        },
        rentalTenant: { select: { id: true, name: true, phone: true } },
        depositTransactions: {
          orderBy: { createdAt: 'asc' },
          include: { rentInvoice: { select: { id: true, number: true, status: true } } },
        },
      },
    });
    return this.lease(full);
  }

  // ------------------------------------------------------------ invoices
  async generateInvoices(user: AuthenticatedUser, dto: GenerateRentInvoicesDto) {
    const period = parseRentPeriod(dto.period);
    if (!period) throw new BadRequestException('period must be YYYY-MM');
    // Manual generate also covers ENDED leases that covered the month.
    return generateRentInvoicesForTenant(this.prisma.db, user.tenantId, period.year, period.month, [
      'ACTIVE',
      'ENDED',
    ]);
  }

  async listInvoices(user: AuthenticatedUser, query: ListRentInvoicesQueryDto) {
    await this.ensureCurrentMonthInvoices(user);
    await applyLateFeesForTenant(this.prisma.db, user.tenantId);
    const db = this.tenant(user);
    const period = query.period ? parseRentPeriod(query.period) : null;
    if (query.period && !period) throw new BadRequestException('period must be YYYY-MM');
    const search = query.search?.trim();
    const where: Row = {
      deletedAt: null,
      ...(query.status ? { status: query.status } : {}),
      ...(period ? { periodYear: period.year, periodMonth: period.month } : {}),
      ...(query.dueOnly === 'true' ? { dueAmount: { gt: 0 }, status: { not: 'VOID' } } : {}),
      ...(search
        ? {
            OR: [
              { number: { contains: search, mode: 'insensitive' } },
              {
                lease: {
                  rentalTenant: { name: { contains: search, mode: 'insensitive' } },
                },
              },
              { lease: { rentalTenant: { phone: { contains: search } } } },
              { lease: { unit: { name: { contains: search, mode: 'insensitive' } } } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      db.rentInvoice.findMany({
        where,
        include: INVOICE_INCLUDE,
        orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      db.rentInvoice.count({ where }),
    ]);
    const { currency, company } = await this.companyInfo(user);
    return {
      currency,
      company,
      items: rows.map((r: Row) => this.invoice(r)),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async getInvoice(user: AuthenticatedUser, id: string) {
    const row = await this.tenant(user).rentInvoice.findFirst({
      where: { id, deletedAt: null },
      include: INVOICE_INCLUDE,
    });
    if (!row) throw new NotFoundException('Rent invoice not found');
    const { currency, company } = await this.companyInfo(user);
    return { ...this.invoice(row), currency, company };
  }

  async addCharge(user: AuthenticatedUser, id: string, dto: AddRentChargeDto) {
    const amountPoisha = poishaOf(dto.amount);
    if (amountPoisha <= 0) throw new BadRequestException('Amount must be positive');
    await this.prisma.db.$transaction(async (tx: Tx) => {
      const locked = await tx.$queryRaw<Row[]>`
        SELECT "id", "status"::text AS "status", "rentAmount"::text AS "rentAmount",
               "paidAmount"::text AS "paidAmount"
        FROM "RentInvoice"
        WHERE "id" = ${id} AND "tenantId" = ${user.tenantId} AND "deletedAt" IS NULL
        FOR UPDATE`;
      const invoice = locked[0];
      if (!invoice) throw new NotFoundException('Rent invoice not found');
      if (invoice.status === 'VOID') throw new ConflictException('Invoice is void');
      await tx.rentCharge.create({
        data: {
          tenantId: user.tenantId,
          rentInvoiceId: id,
          type: dto.type,
          label: dto.label?.trim() || null,
          amount: dec(amountPoisha),
        },
      });
      const charges = await tx.rentCharge.findMany({
        where: { tenantId: user.tenantId, rentInvoiceId: id, waivedAt: null },
        select: { amount: true },
      });
      const totals = rentInvoiceTotals({
        rentPoisha: poishaOf(invoice.rentAmount),
        chargePoishaList: charges.map((c: Row) => poishaOf(c.amount)),
        paidPoisha: poishaOf(invoice.paidAmount),
      });
      await tx.rentInvoice.updateMany({
        where: { id, tenantId: user.tenantId },
        data: {
          utilityAmount: dec(totals.chargesPoisha),
          totalAmount: dec(totals.totalPoisha),
          dueAmount: dec(totals.duePoisha),
          status: totals.status,
        },
      });
    });
    return this.getInvoice(user, id);
  }

  /** Waive the one-time late fee: charge row stays (never re-added),
   * totals drop by the fee. Blocked once the fee itself is paid. */
  async waiveLateFee(user: AuthenticatedUser, id: string, dto: WaiveLateFeeDto) {
    await this.prisma.db.$transaction(async (tx: Tx) => {
      const locked = await tx.$queryRaw<Row[]>`
        SELECT "id", "status"::text AS "status", "rentAmount"::text AS "rentAmount",
               "totalAmount"::text AS "totalAmount", "paidAmount"::text AS "paidAmount"
        FROM "RentInvoice"
        WHERE "id" = ${id} AND "tenantId" = ${user.tenantId} AND "deletedAt" IS NULL
        FOR UPDATE`;
      const invoice = locked[0];
      if (!invoice) throw new NotFoundException('Rent invoice not found');
      if (invoice.status === 'VOID') throw new ConflictException('Invoice is void');
      const fee = await tx.rentCharge.findFirst({
        where: { tenantId: user.tenantId, rentInvoiceId: id, type: 'LATE_FEE' },
      });
      if (!fee) throw new NotFoundException('No late fee on this invoice');
      if (fee.waivedAt) throw new ConflictException('Late fee is already waived');
      const feePoisha = poishaOf(fee.amount);
      if (poishaOf(invoice.paidAmount) > poishaOf(invoice.totalAmount) - feePoisha) {
        throw new ConflictException('Late fee is already paid; it cannot be waived');
      }
      await tx.rentCharge.updateMany({
        where: { id: fee.id, tenantId: user.tenantId },
        data: { waivedAt: new Date(), waivedNote: dto.note?.trim() || null },
      });
      const charges = await tx.rentCharge.findMany({
        where: { tenantId: user.tenantId, rentInvoiceId: id, waivedAt: null },
        select: { amount: true },
      });
      const totals = rentInvoiceTotals({
        rentPoisha: poishaOf(invoice.rentAmount),
        chargePoishaList: charges.map((c: Row) => poishaOf(c.amount)),
        paidPoisha: poishaOf(invoice.paidAmount),
      });
      await tx.rentInvoice.updateMany({
        where: { id, tenantId: user.tenantId },
        data: {
          utilityAmount: dec(totals.chargesPoisha),
          totalAmount: dec(totals.totalPoisha),
          dueAmount: dec(totals.duePoisha),
          status: totals.status,
        },
      });
    });
    return this.getInvoice(user, id);
  }

  async collect(user: AuthenticatedUser, id: string, dto: CollectRentDto) {
    const method = dto.method ?? 'CASH';
    assertMethodBankAccount(method, dto.bankAccountId);
    const amountPoisha = poishaOf(dto.amount);
    if (amountPoisha <= 0) throw new BadRequestException('Amount must be positive');
    await this.prisma.db.$transaction(async (tx: Tx) => {
      const locked = await tx.$queryRaw<Row[]>`
        SELECT "id", "status"::text AS "status", "rentAmount"::text AS "rentAmount",
               "utilityAmount"::text AS "utilityAmount", "paidAmount"::text AS "paidAmount",
               "dueAmount"::text AS "dueAmount"
        FROM "RentInvoice"
        WHERE "id" = ${id} AND "tenantId" = ${user.tenantId} AND "deletedAt" IS NULL
        FOR UPDATE`;
      const invoice = locked[0];
      if (!invoice) throw new NotFoundException('Rent invoice not found');
      if (invoice.status === 'VOID') throw new ConflictException('Invoice is void');
      const duePoisha = poishaOf(invoice.dueAmount);
      if (duePoisha <= 0) throw new ConflictException('Invoice is already fully paid');
      if (amountPoisha > duePoisha) {
        throw new UnprocessableEntityException(
          `Amount ${dec(amountPoisha)} exceeds due ${dec(duePoisha)}`,
        );
      }
      if (dto.bankAccountId) {
        await applyBankDelta(tx, user.tenantId, dto.bankAccountId, amountPoisha);
      }
      await tx.payment.create({
        data: {
          tenantId: user.tenantId,
          direction: 'IN',
          method,
          amount: dec(amountPoisha),
          rentInvoiceId: id,
          bankAccountId: dto.bankAccountId ?? null,
          createdByMembershipId: user.membershipId,
          reference: dto.reference?.trim() || null,
          note: dto.note?.trim() || null,
        },
      });
      const totals = rentInvoiceTotals({
        rentPoisha: poishaOf(invoice.rentAmount),
        chargePoishaList: [poishaOf(invoice.utilityAmount)],
        paidPoisha: poishaOf(invoice.paidAmount) + amountPoisha,
      });
      await tx.rentInvoice.updateMany({
        where: { id, tenantId: user.tenantId },
        data: {
          paidAmount: dec(totals.paidPoisha),
          dueAmount: dec(totals.duePoisha),
          status: totals.status,
        },
      });
    });
    return this.getInvoice(user, id);
  }

  async voidInvoice(user: AuthenticatedUser, id: string) {
    const db = this.tenant(user);
    const invoice = await db.rentInvoice.findFirst({ where: { id, deletedAt: null } });
    if (!invoice) throw new NotFoundException('Rent invoice not found');
    if (invoice.status === 'VOID') throw new ConflictException('Invoice is already void');
    if (poishaOf(invoice.paidAmount) > 0) {
      throw new ConflictException('Cannot void an invoice with payments collected');
    }
    await db.rentInvoice.updateMany({
      where: { id },
      data: { status: 'VOID', dueAmount: dec(0) },
    });
    return this.getInvoice(user, id);
  }

  // ------------------------------------------------- owner profit report
  /**
   * Owner/property profit (Step 6), cash-basis net:
   * - billed/due: non-VOID invoices whose dueDate falls in [from,to]
   *   (due = still unpaid on those invoices today)
   * - collected: rent Payments actually received in [from,to]
   *   (includes old dues collected in the period)
   * - maintenance: RentalMaintenance expenseDate in [from,to]
   * - net = collected - maintenance, per unit, per property, total.
   * Property-level maintenance (no unit) counts in the property row
   * only. All properties/units appear, even with zero activity.
   */
  async profitReport(user: AuthenticatedUser, query: RentalProfitReportQueryDto) {
    const today = dhakaToday();
    const [ty, tm] = today.split('-').map(Number);
    const from = query.from ?? `${rentPeriodKey(ty!, tm!)}-01`;
    const to = query.to ?? rentDueDate(ty!, tm!, 31);
    assertValidDhakaDate(from, 'from');
    assertValidDhakaDate(to, 'to');
    if (from > to) throw new BadRequestException('from must be on or before to');
    if (daysBetweenDates(from, to) > 1830) {
      throw new BadRequestException('Date range must not exceed 5 years');
    }
    const db = this.tenant(user);
    if (query.propertyId) {
      const exists = await db.rentalProperty.findFirst({
        where: { id: query.propertyId, deletedAt: null },
        select: { id: true },
      });
      if (!exists) throw new NotFoundException('Property not found');
    }
    const propertyWhere = {
      deletedAt: null,
      ...(query.propertyId ? { id: query.propertyId } : {}),
    };
    const start = dhakaDayStartUtc(from);
    const end = new Date(dhakaDayStartUtc(to).getTime() + 86_400_000);
    const [properties, invoices, payments, maintenance] = await Promise.all([
      db.rentalProperty.findMany({
        where: propertyWhere,
        include: {
          units: {
            where: { deletedAt: null },
            select: { id: true, name: true, status: true, monthlyRent: true },
            orderBy: { name: 'asc' },
          },
        },
        orderBy: { name: 'asc' },
      }),
      db.rentInvoice.findMany({
        where: {
          deletedAt: null,
          status: { not: 'VOID' },
          dueDate: { gte: dhakaDateOnly(from), lte: dhakaDateOnly(to) },
          ...(query.propertyId ? { lease: { unit: { propertyId: query.propertyId } } } : {}),
        },
        select: {
          totalAmount: true,
          paidAmount: true,
          dueAmount: true,
          lease: { select: { unitId: true, unit: { select: { propertyId: true } } } },
        },
      }),
      db.payment.findMany({
        where: {
          direction: 'IN',
          rentInvoiceId: { not: null },
          paidAt: { gte: start, lt: end },
          ...(query.propertyId
            ? { rentInvoice: { lease: { unit: { propertyId: query.propertyId } } } }
            : {}),
        },
        select: {
          amount: true,
          rentInvoice: {
            select: { lease: { select: { unitId: true, unit: { select: { propertyId: true } } } } },
          },
        },
      }),
      db.rentalMaintenance.findMany({
        where: {
          deletedAt: null,
          expenseDate: { gte: start, lt: end },
          ...(query.propertyId ? { propertyId: query.propertyId } : {}),
        },
        select: { propertyId: true, unitId: true, amount: true },
      }),
    ]);

    type Bucket = {
      billed: number;
      collected: number;
      due: number;
      maintenance: number;
      invoices: number;
      payments: number;
      maintenanceCount: number;
    };
    const empty = (): Bucket => ({
      billed: 0,
      collected: 0,
      due: 0,
      maintenance: 0,
      invoices: 0,
      payments: 0,
      maintenanceCount: 0,
    });
    const unitBuckets = new Map<string, Bucket>();
    const propertyBuckets = new Map<string, Bucket>();
    const bucketFor = (map: Map<string, Bucket>, id: string) => {
      let bucket = map.get(id);
      if (!bucket) {
        bucket = empty();
        map.set(id, bucket);
      }
      return bucket;
    };
    for (const inv of invoices) {
      for (const bucket of [
        bucketFor(unitBuckets, inv.lease.unitId),
        bucketFor(propertyBuckets, inv.lease.unit.propertyId),
      ]) {
        bucket.billed += poishaOf(inv.totalAmount);
        bucket.due += poishaOf(inv.dueAmount);
        bucket.invoices += 1;
      }
    }
    for (const payment of payments) {
      const lease = payment.rentInvoice?.lease;
      if (!lease) continue;
      for (const bucket of [
        bucketFor(unitBuckets, lease.unitId),
        bucketFor(propertyBuckets, lease.unit.propertyId),
      ]) {
        bucket.collected += poishaOf(payment.amount);
        bucket.payments += 1;
      }
    }
    for (const row of maintenance) {
      const propertyBucket = bucketFor(propertyBuckets, row.propertyId);
      propertyBucket.maintenance += poishaOf(row.amount);
      propertyBucket.maintenanceCount += 1;
      if (row.unitId) {
        const unitBucket = bucketFor(unitBuckets, row.unitId);
        unitBucket.maintenance += poishaOf(row.amount);
        unitBucket.maintenanceCount += 1;
      }
    }
    const serialize = (bucket: Bucket) => {
      const totals = rentalProfitTotals({
        billedPoisha: bucket.billed,
        collectedPoisha: bucket.collected,
        duePoisha: bucket.due,
        maintenancePoisha: bucket.maintenance,
      });
      return {
        billed: dec(totals.billedPoisha),
        collected: dec(totals.collectedPoisha),
        due: dec(totals.duePoisha),
        maintenance: dec(totals.maintenancePoisha),
        net: dec(totals.netPoisha),
        collectionRatePercent: totals.collectionRatePercent,
        invoiceCount: bucket.invoices,
        paymentCount: bucket.payments,
        maintenanceCount: bucket.maintenanceCount,
      };
    };
    const totalBucket = empty();
    for (const property of properties) {
      const bucket = propertyBuckets.get(property.id) ?? empty();
      totalBucket.billed += bucket.billed;
      totalBucket.collected += bucket.collected;
      totalBucket.due += bucket.due;
      totalBucket.maintenance += bucket.maintenance;
      totalBucket.invoices += bucket.invoices;
      totalBucket.payments += bucket.payments;
      totalBucket.maintenanceCount += bucket.maintenanceCount;
    }
    const { currency, company } = await this.companyInfo(user);
    return {
      currency,
      company,
      from,
      to,
      totals: serialize(totalBucket),
      properties: properties.map((property: Row) => ({
        propertyId: property.id,
        propertyName: property.name,
        area: property.area ?? null,
        ...serialize(propertyBuckets.get(property.id) ?? empty()),
        units: (property.units ?? []).map((unit: Row) => ({
          unitId: unit.id,
          unitName: unit.name,
          status: unit.status,
          monthlyRent: dec(poishaOf(unit.monthlyRent)),
          ...serialize(unitBuckets.get(unit.id) ?? empty()),
        })),
      })),
    };
  }

  /** CSV of the profit report: one row per unit + property subtotal
   * + grand total. Amounts are plain decimals (currency in header). */
  async profitReportCsv(user: AuthenticatedUser, query: RentalProfitReportQueryDto) {
    const report = await this.profitReport(user, query);
    const rows: unknown[][] = [];
    for (const property of report.properties) {
      for (const unit of property.units) {
        rows.push([
          property.propertyName,
          unit.unitName,
          unit.status,
          unit.billed,
          unit.collected,
          unit.due,
          unit.maintenance,
          unit.net,
          unit.collectionRatePercent,
          unit.invoiceCount,
        ]);
      }
      rows.push([
        property.propertyName,
        '(property total)',
        '',
        property.billed,
        property.collected,
        property.due,
        property.maintenance,
        property.net,
        property.collectionRatePercent,
        property.invoiceCount,
      ]);
    }
    rows.push([
      '(all properties)',
      '(total)',
      '',
      report.totals.billed,
      report.totals.collected,
      report.totals.due,
      report.totals.maintenance,
      report.totals.net,
      report.totals.collectionRatePercent,
      report.totals.invoiceCount,
    ]);
    const cur = report.currency;
    return {
      filename: `home-rent-profit-${report.from}-to-${report.to}.csv`,
      csv: toCsv(
        [
          'Property',
          'Unit',
          'Status',
          `Billed (${cur})`,
          `Collected (${cur})`,
          `Due (${cur})`,
          `Maintenance (${cur})`,
          `Net profit (${cur})`,
          'Collection %',
          'Invoices',
        ],
        rows,
      ),
    };
  }

  // ---------------------------------------------------------- maintenance
  // ------------------------------------------------- bulk WhatsApp reminders
  /** Due leases grouped for bulk WhatsApp reminders (Step 10):
   * one row per lease with outstanding due, oldest due first, with a
   * ready message (due amount/months/company). Sending is owner
   * one-tap wa.me per tenant — no WhatsApp API/auto-send. */
  async listReminders(user: AuthenticatedUser, filter?: string) {
    await this.ensureCurrentMonthInvoices(user);
    await applyLateFeesForTenant(this.prisma.db, user.tenantId);
    const db = this.tenant(user);
    const minAge = filter === '30' ? 30 : filter === '7' ? 7 : filter === 'overdue' ? 1 : 0;
    const invoices = await db.rentInvoice.findMany({
      where: { deletedAt: null, status: { in: ['UNPAID', 'PARTIAL'] }, dueAmount: { gt: 0 } },
      include: {
        lease: {
          include: {
            unit: { include: { property: { select: { id: true, name: true } } } },
            rentalTenant: { select: { id: true, name: true, phone: true } },
          },
        },
      },
      orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }],
      take: 1000,
    });
    const leaseIds = [...new Set(invoices.map((i: Row) => i.leaseId))];
    const reminderAgg = leaseIds.length
      ? await db.rentalReminderLog.groupBy({
          by: ['leaseId'],
          where: { leaseId: { in: leaseIds } },
          _count: { _all: true },
          _max: { createdAt: true },
        })
      : [];
    const reminders = new Map(reminderAgg.map((r: Row) => [r.leaseId, r]));
    const { currency, company } = await this.companyInfo(user);
    const today = dhakaToday();
    const byLease = new Map<string, Row[]>();
    for (const inv of invoices) {
      const list = byLease.get(inv.leaseId) ?? [];
      list.push(inv);
      byLease.set(inv.leaseId, list);
    }
    const all = [...byLease.values()].map((list) => {
      const first = list[0];
      const lease = first.lease;
      const duePoisha = list.reduce((sum: number, i: Row) => sum + poishaOf(i.dueAmount), 0);
      const oldestDueDate = dateOnly(first.dueDate) as string;
      const ageDays = Math.max(0, daysBetweenDates(oldestDueDate, today));
      const periods = list.map((i: Row) => rentPeriodLabel(i.periodYear, i.periodMonth));
      const unitLabel = [lease?.unit?.property?.name, lease?.unit?.name]
        .filter(Boolean)
        .join(' · ');
      const rem = reminders.get(first.leaseId);
      return {
        leaseId: first.leaseId,
        rentalTenantId: lease?.rentalTenant?.id ?? null,
        tenantName: lease?.rentalTenant?.name ?? '',
        phone: lease?.rentalTenant?.phone ?? null,
        unitName: lease?.unit?.name ?? null,
        propertyName: lease?.unit?.property?.name ?? null,
        unitLabel: unitLabel || null,
        dueAmount: dec(duePoisha),
        invoiceCount: list.length,
        invoices: list.map((i: Row) => ({
          id: i.id,
          number: i.number,
          period: rentPeriodKey(i.periodYear, i.periodMonth),
          periodLabel: rentPeriodLabel(i.periodYear, i.periodMonth),
          dueAmount: dec(poishaOf(i.dueAmount)),
          dueDate: dateOnly(i.dueDate),
          status: i.status,
        })),
        periods,
        oldestDueDate,
        ageDays,
        reminderCount: rem?._count._all ?? 0,
        lastRemindedAt: rem?._max.createdAt ? rem._max.createdAt.toISOString() : null,
        message: rentReminderMessage({
          tenantName: lease?.rentalTenant?.name ?? '',
          companyName: company.name,
          unitLabel: unitLabel || null,
          dueAmountText: formatMoneyAmount(dec(duePoisha), currency),
          periods,
          invoiceNumbers: list.map((i: Row) => i.number),
          oldestDueDate,
        }),
      };
    });
    all.sort(
      (a, b) => b.ageDays - a.ageDays || Number(b.dueAmount) - Number(a.dueAmount),
    );
    const sum = (rows: typeof all) =>
      dec(rows.reduce((acc, r) => acc + poishaOf(r.dueAmount), 0));
    return {
      currency,
      company,
      summary: {
        totalDue: sum(all),
        leasesWithDue: all.length,
        overdueDue: sum(all.filter((r) => r.ageDays >= 1)),
        leasesOverdue: all.filter((r) => r.ageDays >= 1).length,
        due30Plus: sum(all.filter((r) => r.ageDays >= 30)),
        leases30Plus: all.filter((r) => r.ageDays >= 30).length,
      },
      items: all.filter((r) => r.ageDays >= minAge),
    };
  }

  /** Mark leases reminded (bulk). Only leases of this business with
   * outstanding due are logged; unknown/cross-tenant/paid leases are
   * reported as skipped, never leaked. This records the owner's
   * manual wa.me send — nothing is auto-sent. */
  async markReminders(user: AuthenticatedUser, dto: MarkRentalRemindersDto) {
    const db = this.tenant(user);
    const leaseIds = [...new Set(dto.leaseIds)];
    const channel = (dto.channel ?? 'WHATSAPP').toUpperCase().slice(0, 20) || 'WHATSAPP';
    const invoices = await db.rentInvoice.findMany({
      where: {
        leaseId: { in: leaseIds },
        deletedAt: null,
        status: { in: ['UNPAID', 'PARTIAL'] },
        dueAmount: { gt: 0 },
      },
      include: { lease: { select: { id: true, rentalTenantId: true } } },
      orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }],
    });
    const byLease = new Map<string, Row[]>();
    for (const inv of invoices) {
      const list = byLease.get(inv.leaseId) ?? [];
      list.push(inv);
      byLease.set(inv.leaseId, list);
    }
    const marked: { leaseId: string; logId: string; amountSnapshot: string }[] = [];
    const skipped: string[] = [];
    for (const leaseId of leaseIds) {
      const list = byLease.get(leaseId);
      if (!list || list.length === 0) {
        skipped.push(leaseId);
        continue;
      }
      const duePoisha = list.reduce((sum: number, i: Row) => sum + poishaOf(i.dueAmount), 0);
      const log = await db.rentalReminderLog.create({
        data: {
          tenantId: user.tenantId,
          leaseId,
          rentalTenantId: list[0].lease.rentalTenantId,
          channel,
          amountSnapshot: dec(duePoisha),
          invoiceNumbers: list.map((i: Row) => i.number).join(', ').slice(0, 500),
          sentByUserId: user.userId,
        },
      });
      marked.push({ leaseId, logId: log.id, amountSnapshot: dec(duePoisha) });
    }
    if (marked.length === 0) {
      throw new UnprocessableEntityException('No selected lease has outstanding due');
    }
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'rental.reminder.mark',
      entityType: 'RentalLease',
      entityId: marked[0]!.leaseId,
      metadata: { channel, marked: marked.length, skipped: skipped.length },
    });
    return { marked, skipped, markedCount: marked.length, createdAt: new Date().toISOString() };
  }

  async listMaintenance(user: AuthenticatedUser, propertyId?: string) {
    const rows = await this.tenant(user).rentalMaintenance.findMany({
      where: { deletedAt: null, ...(propertyId ? { propertyId } : {}) },
      include: {
        property: {
          select: {
            id: true,
            name: true,
            address: true,
            buildingNo: true,
            zone: true,
            street: true,
            eleNo: true,
            area: true,
          },
        },
        unit: { select: { id: true, name: true } },
      },
      orderBy: { expenseDate: 'desc' },
      take: 200,
    });
    return {
      items: rows.map((r: Row) => ({
        id: r.id,
        propertyId: r.propertyId,
        property: r.property,
        unitId: r.unitId,
        unit: r.unit,
        expenseId: r.expenseId,
        title: r.title,
        amount: dec(poishaOf(r.amount)),
        expenseDate: r.expenseDate,
        note: r.note,
        createdAt: r.createdAt,
      })),
    };
  }

  async createMaintenance(user: AuthenticatedUser, dto: CreateRentalMaintenanceDto) {
    const db = this.tenant(user);
    const property = await db.rentalProperty.findFirst({
      where: { id: dto.propertyId, deletedAt: null },
    });
    if (!property) throw new NotFoundException('Property not found');
    let unit: Row | null = null;
    if (dto.unitId) {
      unit = await db.rentalUnit.findFirst({
        where: { id: dto.unitId, propertyId: dto.propertyId, deletedAt: null },
      });
      if (!unit) throw new NotFoundException('Unit not found in this property');
    }
    const amountPoisha = poishaOf(dto.amount);
    if (amountPoisha <= 0) throw new BadRequestException('Amount must be positive');
    const expenseDate = dto.expenseDate
      ? (assertValidDhakaDate(dto.expenseDate, 'expenseDate'), dhakaDayStartUtc(dto.expenseDate))
      : new Date();
    const method = dto.method ?? 'CASH';

    const created = await this.prisma.db.$transaction(async (tx: Tx) => {
      // Linked Expense row: P&L + day-closing count the cost once.
      const expense = await tx.expense.create({
        data: {
          tenantId: user.tenantId,
          branchId: property.branchId,
          createdByMembershipId: user.membershipId,
          category: 'OTHER',
          title: `Maintenance: ${dto.title.trim()} (${property.name}${unit ? ` · ${unit.name}` : ''})`,
          amount: dec(amountPoisha),
          paymentMethod: method,
          note: dto.note?.trim() || null,
          expenseDate,
          status: 'POSTED',
        },
      });
      return tx.rentalMaintenance.create({
        data: {
          tenantId: user.tenantId,
          propertyId: dto.propertyId,
          unitId: dto.unitId ?? null,
          expenseId: expense.id,
          title: dto.title.trim(),
          amount: dec(amountPoisha),
          expenseDate,
          note: dto.note?.trim() || null,
        },
        include: {
          property: {
            select: {
              id: true,
              name: true,
              address: true,
              buildingNo: true,
              zone: true,
              street: true,
              eleNo: true,
              area: true,
            },
          },
          unit: { select: { id: true, name: true } },
        },
      });
    });
    return {
      id: created.id,
      propertyId: created.propertyId,
      property: created.property,
      unitId: created.unitId,
      unit: created.unit,
      expenseId: created.expenseId,
      title: created.title,
      amount: dec(poishaOf(created.amount)),
      expenseDate: created.expenseDate,
      note: created.note,
      createdAt: created.createdAt,
    };
  }

  // ------------------------------------------------------------ documents
  private readonly documentInclude = {
    rentalTenant: { select: { id: true, name: true, phone: true } },
    lease: {
      select: {
        id: true,
        status: true,
        startDate: true,
        endDate: true,
        unit: { select: { id: true, name: true } },
      },
    },
    property: { select: { id: true, name: true } },
  } as const;

  /** Validate document links inside this tenant; a lease link fills
   * tenant/property from the lease and rejects mismatched links. */
  private async resolveDocumentLinks(
    user: AuthenticatedUser,
    input: { rentalTenantId?: string; leaseId?: string; propertyId?: string },
  ) {
    const db = this.tenant(user);
    let { rentalTenantId, leaseId, propertyId } = input;
    if (leaseId) {
      const lease = await db.rentalLease.findFirst({
        where: { id: leaseId, deletedAt: null },
        include: { unit: { select: { propertyId: true } } },
      });
      if (!lease) throw new NotFoundException('Lease not found');
      if (rentalTenantId && rentalTenantId !== lease.rentalTenantId) {
        throw new UnprocessableEntityException('Tenant does not match the lease');
      }
      if (propertyId && propertyId !== lease.unit.propertyId) {
        throw new UnprocessableEntityException('Property does not match the lease');
      }
      rentalTenantId = lease.rentalTenantId;
      propertyId = lease.unit.propertyId;
    }
    if (rentalTenantId) {
      const tenant = await db.rentalTenant.findFirst({
        where: { id: rentalTenantId, deletedAt: null },
      });
      if (!tenant) throw new NotFoundException('Rental tenant not found');
    }
    if (propertyId) {
      const property = await db.rentalProperty.findFirst({
        where: { id: propertyId, deletedAt: null },
      });
      if (!property) throw new NotFoundException('Property not found');
    }
    if (!rentalTenantId && !leaseId && !propertyId) {
      throw new UnprocessableEntityException('Link the document to a tenant, lease or property');
    }
    return {
      rentalTenantId: rentalTenantId ?? null,
      leaseId: leaseId ?? null,
      propertyId: propertyId ?? null,
    };
  }

  async listDocuments(user: AuthenticatedUser, query: ListRentalDocumentsQueryDto) {
    const rows = await this.tenant(user).rentalDocument.findMany({
      where: {
        deletedAt: null,
        ...(query.rentalTenantId ? { rentalTenantId: query.rentalTenantId } : {}),
        ...(query.leaseId ? { leaseId: query.leaseId } : {}),
        ...(query.propertyId ? { propertyId: query.propertyId } : {}),
        ...(query.type ? { type: query.type } : {}),
      },
      include: this.documentInclude,
      orderBy: { createdAt: 'desc' },
    });
    return { items: rows.map((r: Row) => this.document(r)) };
  }

  async createDocument(user: AuthenticatedUser, dto: CreateRentalDocumentDto) {
    // The object key must be this tenant's rental-doc prefix — a client
    // cannot register another tenant's uploaded file as its document.
    if (dto.fileKey && !dto.fileKey.startsWith(`tenants/${user.tenantId}/rental-doc/`)) {
      throw new UnprocessableEntityException('fileKey does not belong to this business');
    }
    const links = await this.resolveDocumentLinks(user, dto);
    const created = await this.tenant(user).rentalDocument.create({
      data: {
        tenantId: user.tenantId,
        ...links,
        type: dto.type,
        name: dto.name.trim(),
        fileUrl: dto.fileUrl.trim(),
        fileKey: dto.fileKey?.trim() || null,
        contentType: dto.contentType ?? null,
        sizeBytes: dto.sizeBytes ?? null,
        note: dto.note?.trim() || null,
      },
      include: this.documentInclude,
    });
    return this.document(created);
  }

  async updateDocument(user: AuthenticatedUser, id: string, dto: UpdateRentalDocumentDto) {
    const db = this.tenant(user);
    const existing = await db.rentalDocument.findFirst({ where: { id, deletedAt: null } });
    if (!existing) throw new NotFoundException('Document not found');
    const links =
      dto.rentalTenantId !== undefined || dto.leaseId !== undefined || dto.propertyId !== undefined
        ? await this.resolveDocumentLinks(user, {
            rentalTenantId: dto.rentalTenantId ?? existing.rentalTenantId ?? undefined,
            leaseId: dto.leaseId ?? existing.leaseId ?? undefined,
            propertyId: dto.propertyId ?? existing.propertyId ?? undefined,
          })
        : null;
    await db.rentalDocument.updateMany({
      where: { id },
      data: {
        ...(links ?? {}),
        ...(dto.type !== undefined ? { type: dto.type } : {}),
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.note !== undefined ? { note: dto.note.trim() || null } : {}),
      },
    });
    return this.document(
      await db.rentalDocument.findFirst({ where: { id }, include: this.documentInclude }),
    );
  }

  async deleteDocument(user: AuthenticatedUser, id: string) {
    const db = this.tenant(user);
    const existing = await db.rentalDocument.findFirst({ where: { id, deletedAt: null } });
    if (!existing) throw new NotFoundException('Document not found');
    // Soft-delete the record; the R2 object is left for storage
    // lifecycle cleanup (no delete permission on the presign path).
    await db.rentalDocument.updateMany({ where: { id }, data: { deletedAt: new Date() } });
    return { ok: true };
  }

  // ------------------------------------------------------------ cheques
  private readonly chequeInclude = {
    rentalTenant: { select: { id: true, name: true, phone: true } },
    lease: {
      select: { id: true, status: true, unit: { select: { id: true, name: true } } },
    },
    rentInvoice: { select: { id: true, number: true, status: true, dueAmount: true } },
  } as const;

  /** Validate cheque links in-tenant; invoice fills lease+tenant,
   * lease fills tenant; mismatches rejected. All links optional. */
  private async resolveChequeLinks(
    user: AuthenticatedUser,
    input: { rentalTenantId?: string; leaseId?: string; rentInvoiceId?: string },
  ) {
    const db = this.tenant(user);
    let { rentalTenantId, leaseId, rentInvoiceId } = input;
    if (rentInvoiceId) {
      const invoice = await db.rentInvoice.findFirst({
        where: { id: rentInvoiceId, deletedAt: null },
        include: { lease: { select: { id: true, rentalTenantId: true } } },
      });
      if (!invoice) throw new NotFoundException('Rent invoice not found');
      if (leaseId && leaseId !== invoice.leaseId) {
        throw new UnprocessableEntityException('Lease does not match the invoice');
      }
      if (rentalTenantId && rentalTenantId !== invoice.lease.rentalTenantId) {
        throw new UnprocessableEntityException('Tenant does not match the invoice');
      }
      leaseId = invoice.leaseId;
      rentalTenantId = invoice.lease.rentalTenantId;
    }
    if (leaseId) {
      const lease = await db.rentalLease.findFirst({ where: { id: leaseId, deletedAt: null } });
      if (!lease) throw new NotFoundException('Lease not found');
      if (rentalTenantId && rentalTenantId !== lease.rentalTenantId) {
        throw new UnprocessableEntityException('Tenant does not match the lease');
      }
      rentalTenantId = lease.rentalTenantId;
    }
    if (rentalTenantId) {
      const tenant = await db.rentalTenant.findFirst({
        where: { id: rentalTenantId, deletedAt: null },
      });
      if (!tenant) throw new NotFoundException('Rental tenant not found');
    }
    return {
      rentalTenantId: rentalTenantId ?? null,
      leaseId: leaseId ?? null,
      rentInvoiceId: rentInvoiceId ?? null,
    };
  }

  private async assertChequeNotDuplicate(
    user: AuthenticatedUser,
    bankName: string,
    chequeNo: string,
    excludeId?: string,
  ) {
    const dup = await this.tenant(user).rentCheque.findFirst({
      where: {
        deletedAt: null,
        status: { not: 'CANCELLED' },
        bankName: { equals: bankName, mode: 'insensitive' },
        chequeNo,
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
    });
    if (dup) {
      throw new UnprocessableEntityException(
        `Cheque ${chequeNo} at ${bankName} is already recorded`,
      );
    }
  }

  async listCheques(user: AuthenticatedUser, query: ListRentChequesQueryDto) {
    const rows = await this.tenant(user).rentCheque.findMany({
      where: {
        deletedAt: null,
        ...(query.status ? { status: query.status } : {}),
        ...(query.rentalTenantId ? { rentalTenantId: query.rentalTenantId } : {}),
        ...(query.leaseId ? { leaseId: query.leaseId } : {}),
      },
      include: this.chequeInclude,
      orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }],
    });
    const today = dhakaToday();
    const soon = new Date(`${today}T00:00:00Z`);
    soon.setUTCDate(soon.getUTCDate() + 7);
    const soonKey = soon.toISOString().slice(0, 10);
    const sum = (list: Row[]) => dec(list.reduce((a, r) => a + poishaOf(r.amount), 0));
    const open = rows.filter((r: Row) => r.status === 'PENDING' || r.status === 'DEPOSITED');
    return {
      items: rows.map((r: Row) => this.cheque(r)),
      summary: {
        pendingCount: rows.filter((r: Row) => r.status === 'PENDING').length,
        pendingAmount: sum(rows.filter((r: Row) => r.status === 'PENDING')),
        depositedAmount: sum(rows.filter((r: Row) => r.status === 'DEPOSITED')),
        dueSoonCount: open.filter((r: Row) => (dateOnly(r.dueDate) ?? '') <= soonKey).length,
        dueSoonAmount: sum(open.filter((r: Row) => (dateOnly(r.dueDate) ?? '') <= soonKey)),
        overdueCount: open.filter((r: Row) => (dateOnly(r.dueDate) ?? '') < today).length,
        bouncedCount: rows.filter((r: Row) => r.status === 'BOUNCED').length,
        bouncedAmount: sum(rows.filter((r: Row) => r.status === 'BOUNCED')),
        clearedAmount: sum(rows.filter((r: Row) => r.status === 'CLEARED')),
      },
    };
  }

  async createCheque(user: AuthenticatedUser, dto: CreateRentChequeDto) {
    assertValidDhakaDate(dto.dueDate, 'dueDate');
    const links = await this.resolveChequeLinks(user, dto);
    await this.assertChequeNotDuplicate(user, dto.bankName.trim(), dto.chequeNo.trim());
    const created = await this.tenant(user).rentCheque.create({
      data: {
        tenantId: user.tenantId,
        ...links,
        bankName: dto.bankName.trim(),
        chequeNo: dto.chequeNo.trim(),
        amount: dec(poishaOf(dto.amount)),
        dueDate: dhakaDateOnly(dto.dueDate),
        note: dto.note?.trim() || null,
      },
      include: this.chequeInclude,
    });
    return this.cheque(created);
  }

  async updateCheque(user: AuthenticatedUser, id: string, dto: UpdateRentChequeDto) {
    const db = this.tenant(user);
    const existing = await db.rentCheque.findFirst({ where: { id, deletedAt: null } });
    if (!existing) throw new NotFoundException('Cheque not found');
    if (existing.status === 'CLEARED' || existing.status === 'CANCELLED') {
      throw new ConflictException(`A ${existing.status.toLowerCase()} cheque cannot be edited`);
    }
    if (dto.dueDate) assertValidDhakaDate(dto.dueDate, 'dueDate');
    const bankName = dto.bankName?.trim() ?? existing.bankName;
    const chequeNo = dto.chequeNo?.trim() ?? existing.chequeNo;
    if (bankName !== existing.bankName || chequeNo !== existing.chequeNo) {
      await this.assertChequeNotDuplicate(user, bankName, chequeNo, id);
    }
    const links =
      dto.rentInvoiceId !== undefined
        ? await this.resolveChequeLinks(user, { rentInvoiceId: dto.rentInvoiceId || undefined })
        : null;
    await db.rentCheque.updateMany({
      where: { id },
      data: {
        ...(links ?? {}),
        bankName,
        chequeNo,
        ...(dto.amount !== undefined ? { amount: dec(poishaOf(dto.amount)) } : {}),
        ...(dto.dueDate !== undefined ? { dueDate: dhakaDateOnly(dto.dueDate) } : {}),
        ...(dto.note !== undefined ? { note: dto.note.trim() || null } : {}),
      },
    });
    return this.cheque(
      await db.rentCheque.findFirst({ where: { id }, include: this.chequeInclude }),
    );
  }

  /** Lifecycle: PENDING -> DEPOSITED -> CLEARED/BOUNCED; BOUNCED can
   * be re-deposited; PENDING/DEPOSITED/BOUNCED -> CANCELLED.
   * Clearing optionally collects the linked invoice (BANK payment,
   * capped at due) atomically — money counted once. */
  async setChequeStatus(user: AuthenticatedUser, id: string, dto: RentChequeStatusDto) {
    const allowed: Record<string, string[]> = {
      PENDING: ['DEPOSITED', 'CANCELLED'],
      DEPOSITED: ['CLEARED', 'BOUNCED', 'CANCELLED'],
      BOUNCED: ['DEPOSITED', 'CANCELLED'],
      CLEARED: [],
      CANCELLED: [],
    };
    await this.prisma.db.$transaction(async (tx: Tx) => {
      const locked = await tx.$queryRaw<Row[]>`
        SELECT "id", "status"::text AS "status", "amount"::text AS "amount",
               "bankName", "chequeNo", "rentInvoiceId", "paymentId"
        FROM "RentCheque"
        WHERE "id" = ${id} AND "tenantId" = ${user.tenantId} AND "deletedAt" IS NULL
        FOR UPDATE`;
      const cheque = locked[0];
      if (!cheque) throw new NotFoundException('Cheque not found');
      if (!(allowed[cheque.status] ?? []).includes(dto.status)) {
        throw new ConflictException(`Cheque cannot go from ${cheque.status} to ${dto.status}`);
      }
      const now = new Date();
      const data: Row = { status: dto.status };
      if (dto.status === 'DEPOSITED') data.depositedAt = now;
      if (dto.status === 'BOUNCED') data.bouncedAt = now;
      if (dto.status === 'CLEARED') {
        data.clearedAt = now;
        const collect = dto.collectInvoice ?? Boolean(cheque.rentInvoiceId);
        if (collect && cheque.rentInvoiceId && !cheque.paymentId) {
          const invLocked = await tx.$queryRaw<Row[]>`
            SELECT "id", "status"::text AS "status", "rentAmount"::text AS "rentAmount",
                   "utilityAmount"::text AS "utilityAmount", "paidAmount"::text AS "paidAmount",
                   "dueAmount"::text AS "dueAmount"
            FROM "RentInvoice"
            WHERE "id" = ${cheque.rentInvoiceId} AND "tenantId" = ${user.tenantId}
              AND "deletedAt" IS NULL
            FOR UPDATE`;
          const invoice = invLocked[0];
          if (!invoice) throw new NotFoundException('Rent invoice not found');
          if (invoice.status === 'VOID') throw new ConflictException('Invoice is void');
          const duePoisha = poishaOf(invoice.dueAmount);
          if (duePoisha <= 0) throw new ConflictException('Invoice is already fully paid');
          const collectPoisha = Math.min(poishaOf(cheque.amount), duePoisha);
          const payment = await tx.payment.create({
            data: {
              tenantId: user.tenantId,
              direction: 'IN',
              method: 'BANK',
              amount: dec(collectPoisha),
              rentInvoiceId: cheque.rentInvoiceId,
              createdByMembershipId: user.membershipId,
              reference: `Cheque ${cheque.chequeNo} (${cheque.bankName})`,
              note:
                collectPoisha < poishaOf(cheque.amount)
                  ? `Cheque ${dec(poishaOf(cheque.amount))} cleared; collected up to invoice due`
                  : null,
            },
          });
          data.paymentId = payment.id;
          const totals = rentInvoiceTotals({
            rentPoisha: poishaOf(invoice.rentAmount),
            chargePoishaList: [poishaOf(invoice.utilityAmount)],
            paidPoisha: poishaOf(invoice.paidAmount) + collectPoisha,
          });
          await tx.rentInvoice.updateMany({
            where: { id: cheque.rentInvoiceId, tenantId: user.tenantId },
            data: {
              paidAmount: dec(totals.paidPoisha),
              dueAmount: dec(totals.duePoisha),
              status: totals.status,
            },
          });
        }
      }
      await tx.rentCheque.updateMany({ where: { id, tenantId: user.tenantId }, data });
    });
    const db = this.tenant(user);
    return this.cheque(
      await db.rentCheque.findFirst({ where: { id }, include: this.chequeInclude }),
    );
  }

  async deleteCheque(user: AuthenticatedUser, id: string) {
    const db = this.tenant(user);
    const existing = await db.rentCheque.findFirst({ where: { id, deletedAt: null } });
    if (!existing) throw new NotFoundException('Cheque not found');
    if (existing.status === 'CLEARED') {
      throw new ConflictException('A cleared cheque cannot be deleted (payment history)');
    }
    await db.rentCheque.updateMany({ where: { id }, data: { deletedAt: new Date() } });
    return { ok: true };
  }
  // ------------------------------------------------------- tenant portal
  private async portalLeaseOr404(user: AuthenticatedUser, leaseId: string) {
    const lease = await this.tenant(user).rentalLease.findFirst({
      where: { id: leaseId, deletedAt: null },
      select: { id: true, status: true },
    });
    if (!lease) throw new NotFoundException('Lease not found');
    return lease;
  }

  private portalStatus(row: Row | null) {
    return {
      active: Boolean(row && !row.revokedAt),
      createdAt: row?.createdAt ?? null,
      updatedAt: row?.updatedAt ?? null,
      lastUsedAt: row?.lastUsedAt ?? null,
      revokedAt: row?.revokedAt ?? null,
    };
  }

  /** Owner view of the portal link state (raw token is never stored,
   * so it cannot be shown again — regenerate to get a fresh link). */
  async portalLinkStatus(user: AuthenticatedUser, leaseId: string) {
    await this.portalLeaseOr404(user, leaseId);
    const row = await this.tenant(user).rentalPortalToken.findFirst({ where: { leaseId } });
    return { leaseId, ...this.portalStatus(row) };
  }

  /** Create or regenerate the portal link. Regenerating replaces the
   * stored hash, so the previous link stops working immediately.
   * The raw token is returned ONCE here. */
  async generatePortalLink(user: AuthenticatedUser, leaseId: string) {
    await this.portalLeaseOr404(user, leaseId);
    const raw = randomBytes(32).toString('base64url');
    const row = await this.tenant(user).rentalPortalToken.upsert({
      where: { leaseId },
      create: { tenantId: user.tenantId, leaseId, tokenHash: hashPortalToken(raw) },
      update: { tokenHash: hashPortalToken(raw), revokedAt: null },
    });
    return {
      leaseId,
      ...this.portalStatus(row),
      token: raw,
      path: `/tenant-portal/${raw}`,
    };
  }

  async revokePortalLink(user: AuthenticatedUser, leaseId: string) {
    await this.portalLeaseOr404(user, leaseId);
    const existing = await this.tenant(user).rentalPortalToken.findFirst({ where: { leaseId } });
    if (!existing || existing.revokedAt) {
      return { leaseId, ...this.portalStatus(existing) };
    }
    await this.tenant(user).rentalPortalToken.updateMany({
      where: { id: existing.id },
      data: { revokedAt: new Date() },
    });
    const row = await this.tenant(user).rentalPortalToken.findFirst({ where: { leaseId } });
    return { leaseId, ...this.portalStatus(row) };
  }

  /** Public tenant portal (no login): allow-list payload for ONE lease
   * — due, invoices, receipts (payments), lease summary. Never the
   * Qatar ID/NID, never other tenants/leases. Unknown/revoked token
   * is a plain 404 (no oracle). */
  async publicPortal(rawToken: string) {
    const token = (rawToken ?? '').trim();
    if (token.length < 20 || token.length > 200) {
      throw new NotFoundException('Portal link not found');
    }
    const row = await this.prisma.db.rentalPortalToken.findUnique({
      where: { tokenHash: hashPortalToken(token) },
      include: {
        lease: {
          include: {
            unit: { include: { property: true } },
            rentalTenant: { select: { name: true, phone: true } },
            invoices: {
              where: { deletedAt: null, status: { not: 'VOID' } },
              orderBy: [{ periodYear: 'desc' }, { periodMonth: 'desc' }],
              include: {
                charges: { orderBy: { createdAt: 'asc' } },
                payments: {
                  where: { direction: 'IN' },
                  orderBy: { paidAt: 'asc' },
                  select: { id: true, method: true, amount: true, reference: true, paidAt: true },
                },
              },
            },
            depositTransactions: { orderBy: { createdAt: 'asc' } },
          },
        },
      },
    });
    if (!row || row.revokedAt || !row.lease || row.lease.deletedAt) {
      throw new NotFoundException('Portal link not found');
    }
    // Best-effort usage stamp; never fail the page for it.
    void this.prisma.db.rentalPortalToken
      .update({ where: { id: row.id }, data: { lastUsedAt: new Date() } })
      .catch(() => undefined);

    const lease = row.lease;
    const tenantRow = await this.prisma.db.tenant.findUnique({
      where: { id: row.tenantId },
      select: { name: true, logoUrl: true, phone: true, email: true, settings: true },
    });
    const settings = mergedBusinessSettings(tenantRow?.settings);
    const invoices = lease.invoices.map((inv: Row) => this.invoice(inv));
    const totalDue = lease.invoices.reduce(
      (sum: number, inv: Row) => sum + poishaOf(inv.dueAmount),
      0,
    );
    const totalPaid = lease.invoices.reduce(
      (sum: number, inv: Row) => sum + poishaOf(inv.paidAmount),
      0,
    );
    const receipts = lease.invoices.flatMap((inv: Row) =>
      (inv.payments ?? []).map((p: Row) => ({
        id: p.id,
        invoiceId: inv.id,
        invoiceNumber: inv.number,
        period: rentPeriodKey(inv.periodYear, inv.periodMonth),
        method: p.method,
        amount: dec(poishaOf(p.amount)),
        reference: p.reference ?? null,
        paidAt: p.paidAt,
      })),
    );
    receipts.sort((a: Row, b: Row) => +new Date(b.paidAt) - +new Date(a.paidAt));
    const depositSettled = (lease.depositTransactions ?? []).reduce(
      (sum: number, tx: Row) => sum + poishaOf(tx.amount),
      0,
    );
    return {
      currency: settings.currency,
      company: {
        name: tenantRow?.name ?? '',
        logoUrl: tenantRow?.logoUrl ?? null,
        crNo: settings.crNo || null,
        phone: tenantRow?.phone ?? null,
        email: tenantRow?.email ?? null,
      },
      tenantName: lease.rentalTenant?.name ?? '',
      lease: {
        status: lease.status,
        startDate: dateOnly(lease.startDate),
        endDate: dateOnly(lease.endDate),
        monthlyRent: dec(poishaOf(lease.monthlyRent)),
        dueDay: lease.dueDay,
        kahramaaIncluded: lease.kahramaaIncluded ?? false,
        advanceAmount: dec(poishaOf(lease.advanceAmount)),
        securityDepositAmount: dec(poishaOf(lease.securityDepositAmount)),
        depositBalance: dec(Math.max(poishaOf(lease.securityDepositAmount) - depositSettled, 0)),
        unit: lease.unit
          ? {
              name: lease.unit.name,
              floor: lease.unit.floor,
              propertyType: lease.unit.propertyType ?? null,
              property: this.propertyRef(lease.unit.property),
            }
          : null,
      },
      summary: {
        totalDue: dec(totalDue),
        totalPaid: dec(totalPaid),
        unpaidInvoices: lease.invoices.filter((inv: Row) => poishaOf(inv.dueAmount) > 0).length,
        nextDueDate:
          lease.invoices
            .filter((inv: Row) => poishaOf(inv.dueAmount) > 0)
            .map((inv: Row) => dateOnly(inv.dueDate))
            .filter(Boolean)
            .sort()[0] ?? null,
      },
      invoices,
      receipts,
    };
  }
}
