import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { sanitizeCategoryRates } from '@shopmaster/shared';
import { applyBankDelta, assertMethodBankAccount } from '../../common/bank';
import {
  assertValidDhakaDate,
  dhakaDateOnly,
  dhakaDateString,
  dhakaDayStartUtc,
  dhakaToday,
} from '../../common/dhaka-date';
import { bdt, dec, poishaOf } from '../../common/money';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { AccountingService } from '../accounting/accounting.service';
import type { VoidEntryDto } from '../accounting/accounting.dto';
import { NotificationService } from '../notifications/notifications.module';
import { PrismaService } from '../prisma/prisma.service';
import type {
  AttendanceQueryDto,
  CheckInOutDto,
  CommissionPayoutDto,
  CreateEmployeeDto,
  ListEmployeesQueryDto,
  MarkAttendanceDto,
  MonthQueryDto,
  PayrollQueryDto,
  SalaryPaymentDto,
  UpdateEmployeeDto,
} from './employees.dto';

/**
 * Employees, attendance, salary/payroll (Phase 10).
 *
 * - Salary is private: only salary.manage / employee.manage holders (and
 *   the employee themself via /employees/me) ever see salary figures.
 *   Plain employee.view (e.g. manager) gets profiles without salary.
 * - SALARY/ADVANCE/BONUS entries create Expense (Salary category) +
 *   Payment OUT + SalaryPayment atomically; voiding reverses all three
 *   (expense VOID + reversal Payment IN + bank balance back).
 * - DEDUCTION entries are non-cash: they reduce the month's payable in
 *   the payroll summary without moving money.
 * - Payroll suggestion: MONTHLY expected = salary − salary/30 × absent
 *   − salary/60 × half-days (poisha-rounded); DAILY expected = rate ×
 *   (present + late + 0.5 × half-day). Recorded entries are authoritative;
 *   partial/multiple entries per month are allowed (advance + balance).
 * - Role assignment stays on PATCH /members/:membershipId (Phase 5
 *   protections); the employee record only links to a membership.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = any;

const maskNid = (nid: string | null): string | null =>
  nid ? `••••${nid.slice(-4)}` : null;

function serializeEmployee(e: Row, includeSalary: boolean) {
  return {
    id: e.id,
    tenantId: e.tenantId,
    branchId: e.branchId,
    branch: e.branch ? { id: e.branch.id, name: e.branch.name, code: e.branch.code } : null,
    userId: e.userId,
    membershipId: e.membershipId,
    membership: e.membership
      ? {
          id: e.membership.id,
          status: e.membership.status,
          role: e.membership.role
            ? { id: e.membership.role.id, name: e.membership.role.name, slug: e.membership.role.slug }
            : null,
          user: e.membership.user
            ? { id: e.membership.user.id, fullName: e.membership.user.fullName, email: e.membership.user.email }
            : null,
        }
      : null,
    name: e.name,
    phone: e.phone,
    email: e.email,
    designation: e.designation,
    department: e.department,
    address: e.address,
    nidMasked: maskNid(e.nid),
    salary: includeSalary ? dec(poishaOf(e.salary)) : null,
    salaryType: e.salaryType,
    commissionRatePercent: includeSalary ? Number(e.commissionRatePercent ?? 0) : null,
    commissionCategoryRates: includeSalary
      ? sanitizeCategoryRates(e.commissionCategoryRates)
      : null,
    joinedAt: e.joinedAt ? e.joinedAt.toISOString().slice(0, 10) : null,
    isActive: e.isActive,
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
  };
}

function serializeSalary(s: Row) {
  return {
    ...s,
    amount: dec(poishaOf(s.amount)),
    paidAt: s.paidAt.toISOString(),
    paidDate: dhakaDateString(s.paidAt),
    employee: s.employee
      ? { id: s.employee.id, name: s.employee.name, designation: s.employee.designation }
      : undefined,
    bankAccount: s.bankAccount
      ? { id: s.bankAccount.id, name: s.bankAccount.name, bankName: s.bankAccount.bankName }
      : null,
  };
}

function serializeCommissionPayout(p: Row) {
  return {
    ...p,
    amount: dec(poishaOf(p.amount)),
    paidAt: p.paidAt.toISOString(),
    paidDate: dhakaDateString(p.paidAt),
    employee: p.employee
      ? { id: p.employee.id, name: p.employee.name, designation: p.employee.designation }
      : undefined,
    bankAccount: p.bankAccount
      ? { id: p.bankAccount.id, name: p.bankAccount.name, bankName: p.bankAccount.bankName }
      : null,
  };
}

const employeeInclude = {
  branch: { select: { id: true, name: true, code: true } },
  membership: {
    select: {
      id: true,
      status: true,
      role: { select: { id: true, name: true, slug: true } },
      user: { select: { id: true, fullName: true, email: true } },
    },
  },
} as const;

@Injectable()
export class EmployeesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccess: BranchAccessService,
    private readonly accounting: AccountingService,
    private readonly notifications: NotificationService,
  ) {}

  private tenant(user: AuthenticatedUser) {
    return this.prisma.tenant(user.tenantId);
  }

  private canSeeSalary(user: AuthenticatedUser): boolean {
    return (
      user.permissions.includes('salary.manage') ||
      user.permissions.includes('employee.manage')
    );
  }

  private async assertBranch(user: AuthenticatedUser, branchId?: string | null) {
    if (!branchId) return null;
    await this.branchAccess.assertBranchAccess(user, branchId);
    const branch = await this.tenant(user).branch.findFirst({
      where: { id: branchId, deletedAt: null, isActive: true },
      select: { id: true },
    });
    if (!branch) throw new NotFoundException('Branch not found');
    return branch.id;
  }

  private async resolveMembership(user: AuthenticatedUser, membershipId?: string | null) {
    if (!membershipId) return { membershipId: null, userId: null };
    const membership = await this.tenant(user).membership.findFirst({
      where: { id: membershipId },
      select: { id: true, userId: true },
    });
    if (!membership) throw new NotFoundException('Membership not found in this business');
    const clash = await this.tenant(user).employee.findFirst({
      where: { membershipId, deletedAt: null },
      select: { id: true, name: true },
    });
    if (clash) {
      throw new ConflictException(`Membership is already linked to employee ${clash.name}`);
    }
    return { membershipId: membership.id, userId: membership.userId };
  }

  /** Validate + sanitize per-category commission overrides (tenant categories only). */
  private async resolveCategoryRates(
    user: AuthenticatedUser,
    raw: Record<string, number> | undefined,
  ): Promise<Record<string, number> | null | undefined> {
    if (raw === undefined) return undefined;
    const rates = sanitizeCategoryRates(raw);
    const ids = Object.keys(rates);
    if (ids.length === 0) return null;
    const found = await this.tenant(user).category.findMany({
      where: { id: { in: ids } },
      select: { id: true },
    });
    if (found.length !== ids.length) {
      throw new UnprocessableEntityException(
        'Commission category override references a category that does not exist in this business',
      );
    }
    return rates;
  }

  async list(user: AuthenticatedUser, query: ListEmployeesQueryDto) {
    if (query.branchId) await this.assertBranch(user, query.branchId);
    const where: Row = {
      deletedAt: null,
      ...(query.status === 'ALL' ? {} : { isActive: query.status !== 'INACTIVE' }),
      ...(query.branchId ? { branchId: query.branchId } : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: 'insensitive' } },
              { phone: { contains: query.search } },
              { designation: { contains: query.search, mode: 'insensitive' } },
              { department: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const db = this.tenant(user);
    const [items, total] = await Promise.all([
      db.employee.findMany({
        where,
        include: employeeInclude,
        orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      db.employee.count({ where }),
    ]);
    const includeSalary = this.canSeeSalary(user);
    return {
      items: items.map((e) => serializeEmployee(e, includeSalary)),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async get(user: AuthenticatedUser, id: string) {
    const employee = await this.tenant(user).employee.findFirst({
      where: { id, deletedAt: null },
      include: employeeInclude,
    });
    if (!employee) throw new NotFoundException('Employee not found');
    return serializeEmployee(employee, this.canSeeSalary(user));
  }

  async create(user: AuthenticatedUser, dto: CreateEmployeeDto) {
    const phone = dto.phone?.trim() || null;
    if (phone) {
      const clash = await this.tenant(user).employee.findFirst({
        where: { phone },
        select: { id: true, name: true },
      });
      if (clash) {
        throw new ConflictException(`An employee with phone ${phone} already exists (${clash.name})`);
      }
    }
    const branchId = await this.assertBranch(user, dto.branchId);
    const link = await this.resolveMembership(user, dto.membershipId);
    const categoryRates = await this.resolveCategoryRates(user, dto.commissionCategoryRates);
    if (dto.joinedAt) assertValidDhakaDate(dto.joinedAt, 'joinedAt');
    const created = await this.tenant(user).employee.create({
      data: {
        tenantId: user.tenantId,
        branchId,
        userId: link.userId,
        membershipId: link.membershipId,
        name: dto.name.trim(),
        phone,
        email: dto.email?.trim() || null,
        designation: dto.designation?.trim() || null,
        department: dto.department?.trim() || null,
        address: dto.address?.trim() || null,
        nid: dto.nid?.trim() || null,
        salary: dec(poishaOf(dto.salary ?? 0)),
        salaryType: dto.salaryType ?? 'MONTHLY',
        commissionRatePercent: (dto.commissionRatePercent ?? 0).toFixed(2),
        commissionCategoryRates: categoryRates ?? {},
        joinedAt: dto.joinedAt ? dhakaDateOnly(dto.joinedAt) : null,
      },
      include: employeeInclude,
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'employee.create',
      entityType: 'Employee',
      entityId: created.id,
      metadata: { name: created.name, designation: created.designation },
    });
    return serializeEmployee(created, true);
  }

  async update(user: AuthenticatedUser, id: string, dto: UpdateEmployeeDto) {
    const db = this.tenant(user);
    const existing = await db.employee.findFirst({ where: { id, deletedAt: null } });
    if (!existing) throw new NotFoundException('Employee not found');
    const phone = dto.phone !== undefined ? dto.phone.trim() || null : existing.phone;
    if (phone && phone !== existing.phone) {
      const clash = await db.employee.findFirst({
        where: { phone, id: { not: id } },
        select: { id: true, name: true },
      });
      if (clash) {
        throw new ConflictException(`An employee with phone ${phone} already exists (${clash.name})`);
      }
    }
    const branchId =
      dto.branchId !== undefined
        ? await this.assertBranch(user, dto.branchId || null)
        : existing.branchId;
    let link = { membershipId: existing.membershipId, userId: existing.userId };
    if (dto.membershipId !== undefined && dto.membershipId !== existing.membershipId) {
      link = dto.membershipId
        ? await this.resolveMembership(user, dto.membershipId)
        : { membershipId: null, userId: null };
    }
    if (dto.joinedAt) assertValidDhakaDate(dto.joinedAt, 'joinedAt');
    const categoryRates = await this.resolveCategoryRates(user, dto.commissionCategoryRates);
    await db.employee.updateMany({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        phone,
        ...(dto.email !== undefined ? { email: dto.email.trim() || null } : {}),
        ...(dto.designation !== undefined ? { designation: dto.designation.trim() || null } : {}),
        ...(dto.department !== undefined ? { department: dto.department.trim() || null } : {}),
        branchId,
        membershipId: link.membershipId,
        userId: link.userId,
        ...(dto.address !== undefined ? { address: dto.address.trim() || null } : {}),
        ...(dto.nid !== undefined ? { nid: dto.nid.trim() || null } : {}),
        ...(dto.salary !== undefined ? { salary: dec(poishaOf(dto.salary)) } : {}),
        ...(dto.salaryType !== undefined ? { salaryType: dto.salaryType } : {}),
        ...(dto.commissionRatePercent !== undefined
          ? { commissionRatePercent: dto.commissionRatePercent.toFixed(2) }
          : {}),
        ...(categoryRates !== undefined
          ? { commissionCategoryRates: categoryRates ?? {} }
          : {}),
        ...(dto.joinedAt !== undefined ? { joinedAt: dhakaDateOnly(dto.joinedAt) } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'employee.update',
      entityType: 'Employee',
      entityId: id,
      metadata: { fields: Object.keys(dto) },
    });
    return this.get(user, id);
  }

  async archive(user: AuthenticatedUser, id: string) {
    const existing = await this.tenant(user).employee.findFirst({
      where: { id, deletedAt: null },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('Employee not found');
    await this.tenant(user).employee.updateMany({
      where: { id },
      data: { isActive: false, deletedAt: new Date() },
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'employee.archive',
      entityType: 'Employee',
      entityId: id,
    });
    return { id, archived: true };
  }

  private async ownEmployee(user: AuthenticatedUser) {
    const employee = await this.tenant(user).employee.findFirst({
      where: {
        deletedAt: null,
        OR: [{ membershipId: user.membershipId }, { userId: user.userId }],
      },
      include: employeeInclude,
    });
    if (!employee) {
      throw new NotFoundException('No employee profile is linked to your login in this business');
    }
    return employee;
  }

  async me(user: AuthenticatedUser) {
    const employee = await this.ownEmployee(user);
    const month = dhakaToday().slice(0, 7);
    const [attendance, salaryHistory, commission] = await Promise.all([
      this.employeeAttendance(user, employee.id, { month }, true),
      this.salaryHistory(user, employee.id, true),
      this.commissionRows(user, month),
    ]);
    return {
      employee: serializeEmployee(employee, true),
      currentMonth: month,
      attendance,
      salaryHistory: salaryHistory.items,
      commission: commission.items.find((r) => r.employeeId === employee.id) ?? null,
    };
  }

  // -------------------------------------------------------------- attendance
  async markAttendance(user: AuthenticatedUser, dto: MarkAttendanceDto) {
    const date = dto.date ?? dhakaToday();
    assertValidDhakaDate(date, 'date');
    const db = this.tenant(user);
    const ids = [...new Set(dto.entries.map((e) => e.employeeId))];
    const employees = await db.employee.findMany({
      where: { id: { in: ids }, deletedAt: null },
      select: { id: true, branchId: true },
    });
    if (employees.length !== ids.length) {
      throw new NotFoundException('One or more employees were not found in this business');
    }
    for (const e of employees) {
      if (e.branchId) await this.branchAccess.assertBranchAccess(user, e.branchId);
    }
    const dateOnly = dhakaDateOnly(date);
    await this.prisma.db.$transaction(async (tx) => {
      for (const entry of dto.entries) {
        await tx.attendance.upsert({
          where: {
            tenantId_employeeId_date: {
              tenantId: user.tenantId,
              employeeId: entry.employeeId,
              date: dateOnly,
            },
          },
          update: {
            status: entry.status,
            note: entry.note?.trim() || null,
            markedByMembershipId: user.membershipId,
          },
          create: {
            tenantId: user.tenantId,
            employeeId: entry.employeeId,
            date: dateOnly,
            status: entry.status,
            note: entry.note?.trim() || null,
            markedByMembershipId: user.membershipId,
          },
        });
      }
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'attendance.mark',
          entityType: 'Attendance',
          metadata: { date, count: dto.entries.length },
        },
      });
    });
    const absentIds = dto.entries.filter((e) => e.status === 'ABSENT').map((e) => e.employeeId);
    if (absentIds.length > 0) {
      const absent = await db.employee.findMany({
        where: { id: { in: absentIds } },
        select: { name: true },
      });
      await this.notifications.notifyRolesSafe(user.tenantId, ['OWNER', 'ADMIN', 'MANAGER'], {
        type: 'EMPLOYEE_ACTIVITY',
        severity: 'INFO',
        title: `${absentIds.length} employee${absentIds.length === 1 ? '' : 's'} marked absent (${date})`,
        body: absent.map((e) => e.name).join(', '),
        entityType: 'Attendance',
        dedupeKey: `attendance-absent:${date}:${[...absentIds].sort().join(',')}`,
        metadata: { date, employeeIds: absentIds },
      });
    }
    return this.attendanceList(user, { date });
  }

  private async resolveAttendanceTarget(user: AuthenticatedUser, dto: CheckInOutDto) {
    const canManage = user.permissions.includes('attendance.manage');
    if (dto.employeeId) {
      const own = await this.tenant(user).employee.findFirst({
        where: { id: dto.employeeId, deletedAt: null },
        include: employeeInclude,
      });
      if (!own) throw new NotFoundException('Employee not found');
      const isSelf = own.membershipId === user.membershipId || own.userId === user.userId;
      if (!isSelf && !canManage) {
        throw new ForbiddenException('You can only check in/out for yourself');
      }
      return { employee: own, isSelf };
    }
    return { employee: await this.ownEmployee(user), isSelf: true };
  }

  async checkIn(user: AuthenticatedUser, dto: CheckInOutDto) {
    const { employee, isSelf } = await this.resolveAttendanceTarget(user, dto);
    const date = isSelf ? dhakaToday() : (dto.date ?? dhakaToday());
    assertValidDhakaDate(date, 'date');
    const dateOnly = dhakaDateOnly(date);
    const now = new Date();
    const existing = await this.tenant(user).attendance.findFirst({
      where: { employeeId: employee.id, date: dateOnly },
    });
    const row = existing
      ? await this.prisma.db.attendance.update({
          where: { id: existing.id },
          data: {
            checkInAt: existing.checkInAt ?? now,
            status: existing.status === 'ABSENT' ? 'PRESENT' : existing.status,
            markedByMembershipId: user.membershipId,
          },
        })
      : await this.tenant(user).attendance.create({
          data: {
            tenantId: user.tenantId,
            employeeId: employee.id,
            date: dateOnly,
            status: 'PRESENT',
            checkInAt: now,
            markedByMembershipId: user.membershipId,
          },
        });
    return this.serializeAttendance(row, employee);
  }

  async checkOut(user: AuthenticatedUser, dto: CheckInOutDto) {
    const { employee, isSelf } = await this.resolveAttendanceTarget(user, dto);
    const date = isSelf ? dhakaToday() : (dto.date ?? dhakaToday());
    assertValidDhakaDate(date, 'date');
    const dateOnly = dhakaDateOnly(date);
    const existing = await this.tenant(user).attendance.findFirst({
      where: { employeeId: employee.id, date: dateOnly },
    });
    if (!existing || !existing.checkInAt) {
      throw new UnprocessableEntityException('No check-in recorded for this date yet');
    }
    const row = await this.prisma.db.attendance.update({
      where: { id: existing.id },
      data: { checkOutAt: new Date(), markedByMembershipId: user.membershipId },
    });
    return this.serializeAttendance(row, employee);
  }

  private serializeAttendance(a: Row, employee?: Row) {
    return {
      id: a.id,
      employeeId: a.employeeId,
      employee: employee
        ? {
            id: employee.id,
            name: employee.name,
            designation: employee.designation,
            branchId: employee.branchId,
          }
        : a.employee
          ? {
              id: a.employee.id,
              name: a.employee.name,
              designation: a.employee.designation,
              branchId: a.employee.branchId,
            }
          : undefined,
      date: a.date.toISOString().slice(0, 10),
      status: a.status,
      checkInAt: a.checkInAt ? a.checkInAt.toISOString() : null,
      checkOutAt: a.checkOutAt ? a.checkOutAt.toISOString() : null,
      note: a.note,
    };
  }

  async attendanceList(user: AuthenticatedUser, query: AttendanceQueryDto) {
    const date = query.date ?? dhakaToday();
    assertValidDhakaDate(date, 'date');
    if (query.branchId) await this.assertBranch(user, query.branchId);
    const db = this.tenant(user);
    const [employees, records] = await Promise.all([
      db.employee.findMany({
        where: {
          deletedAt: null,
          isActive: true,
          ...(query.branchId ? { branchId: query.branchId } : {}),
        },
        select: { id: true, name: true, designation: true, branchId: true },
        orderBy: { name: 'asc' },
      }),
      db.attendance.findMany({
        where: { date: dhakaDateOnly(date) },
        include: {
          employee: { select: { id: true, name: true, designation: true, branchId: true } },
        },
      }),
    ]);
    const byEmployee = new Map(records.map((r) => [r.employeeId, r]));
    const items = employees.map((e) => {
      const record = byEmployee.get(e.id);
      return record
        ? this.serializeAttendance(record)
        : {
            id: null,
            employeeId: e.id,
            employee: e,
            date,
            status: null,
            checkInAt: null,
            checkOutAt: null,
            note: null,
          };
    });
    const counts = { PRESENT: 0, ABSENT: 0, LATE: 0, HALF_DAY: 0, LEAVE: 0, UNMARKED: 0 };
    for (const item of items) {
      if (item.status) counts[item.status as keyof typeof counts] += 1;
      else counts.UNMARKED += 1;
    }
    return { date, counts, items };
  }

  private monthRange(monthInput?: string): { month: string; start: Date; end: Date } {
    const month = monthInput ?? dhakaToday().slice(0, 7);
    const [y, m] = month.split('-').map(Number);
    return {
      month,
      start: new Date(Date.UTC(y!, m! - 1, 1)),
      end: new Date(Date.UTC(y!, m!, 1)),
    };
  }

  async employeeAttendance(
    user: AuthenticatedUser,
    employeeId: string,
    query: MonthQueryDto,
    self = false,
  ) {
    const employee = await this.tenant(user).employee.findFirst({
      where: { id: employeeId, deletedAt: null },
      select: { id: true, name: true },
    });
    if (!employee) throw new NotFoundException('Employee not found');
    if (!self && !user.permissions.includes('employee.view')) {
      throw new ForbiddenException('Missing permission: employee.view');
    }
    const { month, start, end } = this.monthRange(query.month);
    const records = await this.tenant(user).attendance.findMany({
      where: { employeeId, date: { gte: start, lt: end } },
      orderBy: { date: 'asc' },
    });
    const counts = { PRESENT: 0, ABSENT: 0, LATE: 0, HALF_DAY: 0, LEAVE: 0 };
    for (const r of records) counts[r.status as keyof typeof counts] += 1;
    return {
      employee,
      month,
      counts,
      recordedDays: records.length,
      items: records.map((r) => this.serializeAttendance(r)),
    };
  }

  // ------------------------------------------------------------------ salary
  async paySalary(user: AuthenticatedUser, employeeId: string, dto: SalaryPaymentDto) {
    const type = dto.type ?? 'SALARY';
    const method = dto.method ?? 'CASH';
    if (method === 'CREDIT') throw new BadRequestException('Salary method cannot be CREDIT');
    assertMethodBankAccount(method, dto.bankAccountId);
    const amount = poishaOf(dto.amount);
    if (amount <= 0) throw new BadRequestException('Amount must be positive');
    const employee = await this.tenant(user).employee.findFirst({
      where: { id: employeeId, deletedAt: null },
    });
    if (!employee) throw new NotFoundException('Employee not found');
    const paidDate = dto.paidAt ?? dhakaToday();
    assertValidDhakaDate(paidDate, 'paidAt');
    const paidAt = new Date(dhakaDayStartUtc(paidDate).getTime() + 12 * 60 * 60 * 1000);
    await this.accounting.ensureExpenseCategories(user.tenantId);

    const created = await this.prisma.db.$transaction(async (tx) => {
      let expenseId: string | null = null;
      let paymentId: string | null = null;
      if (type !== 'DEDUCTION') {
        const salaryCategory = await tx.expenseCategory.findFirst({
          where: { tenantId: user.tenantId, name: { equals: 'Salary', mode: 'insensitive' } },
          select: { id: true },
        });
        const expense = await tx.expense.create({
          data: {
            tenantId: user.tenantId,
            branchId: employee.branchId,
            createdByMembershipId: user.membershipId,
            category: 'SALARY',
            categoryId: salaryCategory?.id ?? null,
            title: `${type === 'SALARY' ? 'Salary' : type === 'ADVANCE' ? 'Salary advance' : 'Bonus'} — ${employee.name} (${dto.periodMonth})`,
            amount: dec(amount),
            paymentMethod: method,
            bankAccountId: dto.bankAccountId ?? null,
            note: dto.note?.trim() || null,
            expenseDate: paidAt,
          },
        });
        expenseId = expense.id;
        if (dto.bankAccountId) {
          await applyBankDelta(tx, user.tenantId, dto.bankAccountId, -amount);
        }
        const payment = await tx.payment.create({
          data: {
            tenantId: user.tenantId,
            direction: 'OUT',
            method,
            amount: dec(amount),
            expenseId,
            bankAccountId: dto.bankAccountId ?? null,
            createdByMembershipId: user.membershipId,
            note: `Salary ${type.toLowerCase()} — ${employee.name} (${dto.periodMonth})`,
            paidAt,
          },
        });
        paymentId = payment.id;
      }
      const entry = await tx.salaryPayment.create({
        data: {
          tenantId: user.tenantId,
          employeeId,
          periodMonth: dto.periodMonth,
          type,
          amount: dec(amount),
          method,
          bankAccountId: dto.bankAccountId ?? null,
          expenseId,
          paymentId,
          paidAt,
          note: dto.note?.trim() || null,
          createdByMembershipId: user.membershipId,
        },
        include: {
          employee: { select: { id: true, name: true, designation: true } },
          bankAccount: { select: { id: true, name: true, bankName: true } },
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'salary.pay',
          entityType: 'SalaryPayment',
          entityId: entry.id,
          metadata: {
            employeeId,
            employeeName: employee.name,
            periodMonth: dto.periodMonth,
            type,
            amount: dec(amount),
            method,
          },
        },
      });
      return entry;
    });
    await this.notifications.notifyRolesSafe(user.tenantId, ['OWNER', 'ADMIN'], {
      type: 'EMPLOYEE_ACTIVITY',
      severity: 'INFO',
      title: `Salary ${type.toLowerCase()} paid: ${bdt(amount)} to ${employee.name}`,
      body: `${type} of ${bdt(amount)} for ${dto.periodMonth} paid to ${employee.name} via ${method}.`,
      entityType: 'SalaryPayment',
      entityId: created.id,
      dedupeKey: `salary-paid:${created.id}`,
      metadata: { employeeId, periodMonth: dto.periodMonth, type, amount: dec(amount) },
    });
    return serializeSalary(created);
  }

  async voidSalary(user: AuthenticatedUser, salaryPaymentId: string, dto: VoidEntryDto) {
    const entry = await this.tenant(user).salaryPayment.findFirst({
      where: { id: salaryPaymentId },
      include: { employee: { select: { id: true, name: true, designation: true } } },
    });
    if (!entry) throw new NotFoundException('Salary entry not found');
    if (entry.status === 'VOID') {
      throw new UnprocessableEntityException('Salary entry is already void');
    }
    const amount = poishaOf(entry.amount);
    const updated = await this.prisma.db.$transaction(async (tx) => {
      if (entry.expenseId) {
        await tx.expense.updateMany({
          where: { id: entry.expenseId, tenantId: user.tenantId, status: 'POSTED' },
          data: {
            status: 'VOID',
            voidedAt: new Date(),
            voidReason: dto.reason?.trim() || 'Salary entry voided',
          },
        });
      }
      if (entry.paymentId) {
        if (entry.bankAccountId) {
          await applyBankDelta(tx, user.tenantId, entry.bankAccountId, amount);
        }
        await tx.payment.create({
          data: {
            tenantId: user.tenantId,
            direction: 'IN',
            method: entry.method,
            amount: dec(amount),
            expenseId: entry.expenseId,
            bankAccountId: entry.bankAccountId,
            createdByMembershipId: user.membershipId,
            note: `Salary void reversal — ${entry.employee.name} (${entry.periodMonth})`,
          },
        });
      }
      const row = await tx.salaryPayment.update({
        where: { id: salaryPaymentId },
        data: { status: 'VOID', voidedAt: new Date(), voidReason: dto.reason?.trim() || null },
        include: {
          employee: { select: { id: true, name: true, designation: true } },
          bankAccount: { select: { id: true, name: true, bankName: true } },
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'salary.void',
          entityType: 'SalaryPayment',
          entityId: salaryPaymentId,
          metadata: { amount: dec(amount), reason: dto.reason ?? null },
        },
      });
      return row;
    });
    return serializeSalary(updated);
  }

  async salaryHistory(user: AuthenticatedUser, employeeId: string, self = false) {
    const employee = await this.tenant(user).employee.findFirst({
      where: { id: employeeId, deletedAt: null },
      select: { id: true, name: true },
    });
    if (!employee) throw new NotFoundException('Employee not found');
    if (!self && !user.permissions.includes('salary.manage')) {
      throw new ForbiddenException('Missing permission: salary.manage');
    }
    const items = await this.tenant(user).salaryPayment.findMany({
      where: { employeeId },
      include: {
        employee: { select: { id: true, name: true, designation: true } },
        bankAccount: { select: { id: true, name: true, bankName: true } },
      },
      orderBy: [{ periodMonth: 'desc' }, { paidAt: 'desc' }],
      take: 100,
    });
    return { employee, items: items.map(serializeSalary) };
  }

  async payroll(user: AuthenticatedUser, query: PayrollQueryDto) {
    const { month, start, end } = this.monthRange(query.month);
    const db = this.tenant(user);
    const commission = await this.commissionRows(user, month);
    const commissionBy = new Map(commission.items.map((r) => [r.employeeId, r]));
    const [employees, entries, attendance] = await Promise.all([
      db.employee.findMany({
        where: {
          deletedAt: null,
          ...(query.includeInactive ? {} : { isActive: true }),
        },
        include: { branch: { select: { id: true, name: true, code: true } } },
        orderBy: { name: 'asc' },
      }),
      db.salaryPayment.findMany({
        where: { periodMonth: month, status: 'POSTED' },
        select: { employeeId: true, type: true, amount: true },
      }),
      db.attendance.groupBy({
        by: ['employeeId', 'status'],
        where: { date: { gte: start, lt: end } },
        _count: { _all: true },
      }),
    ]);
    const paidBy = new Map<string, { cash: number; deductions: number }>();
    for (const e of entries) {
      const row = paidBy.get(e.employeeId) ?? { cash: 0, deductions: 0 };
      if (e.type === 'DEDUCTION') row.deductions += poishaOf(e.amount);
      else row.cash += poishaOf(e.amount);
      paidBy.set(e.employeeId, row);
    }
    const countsBy = new Map<string, Record<string, number>>();
    for (const a of attendance) {
      const row = countsBy.get(a.employeeId) ?? {};
      row[a.status] = a._count._all;
      countsBy.set(a.employeeId, row);
    }
    let totalExpected = 0;
    let totalCashPaid = 0;
    let totalDeductions = 0;
    const items = employees.map((e) => {
      const counts = {
        PRESENT: countsBy.get(e.id)?.PRESENT ?? 0,
        ABSENT: countsBy.get(e.id)?.ABSENT ?? 0,
        LATE: countsBy.get(e.id)?.LATE ?? 0,
        HALF_DAY: countsBy.get(e.id)?.HALF_DAY ?? 0,
        LEAVE: countsBy.get(e.id)?.LEAVE ?? 0,
      };
      const salary = poishaOf(e.salary);
      const expected =
        e.salaryType === 'DAILY'
          ? Math.round(salary * (counts.PRESENT + counts.LATE + counts.HALF_DAY / 2))
          : Math.max(
              0,
              salary -
                Math.round((salary / 30) * counts.ABSENT) -
                Math.round((salary / 60) * counts.HALF_DAY),
            );
      const paid = paidBy.get(e.id) ?? { cash: 0, deductions: 0 };
      const remaining = expected - paid.cash - paid.deductions;
      totalExpected += expected;
      totalCashPaid += paid.cash;
      totalDeductions += paid.deductions;
      return {
        employeeId: e.id,
        name: e.name,
        designation: e.designation,
        department: e.department,
        branch: e.branch,
        salaryType: e.salaryType,
        salary: dec(salary),
        attendance: counts,
        expectedPayable: dec(expected),
        cashPaid: dec(paid.cash),
        deductions: dec(paid.deductions),
        remaining: dec(remaining),
        commissionRatePercent: Number(e.commissionRatePercent ?? 0),
        commissionSalesCount: commissionBy.get(e.id)?.salesCount ?? 0,
        commissionEarned: commissionBy.get(e.id)?.commissionEarned ?? '0.00',
        commissionPaid: commissionBy.get(e.id)?.commissionPaid ?? '0.00',
        commissionUnpaid: commissionBy.get(e.id)?.commissionUnpaid ?? '0.00',
      };
    });
    return {
      month,
      totals: {
        expectedPayable: dec(totalExpected),
        cashPaid: dec(totalCashPaid),
        deductions: dec(totalDeductions),
        remaining: dec(totalExpected - totalCashPaid - totalDeductions),
        commissionEarned: commission.totals.commissionEarned,
        commissionPaid: commission.totals.commissionPaid,
        commissionUnpaid: commission.totals.commissionUnpaid,
      },
      formula:
        'MONTHLY expected = salary − salary/30×absent − salary/60×half-days; DAILY expected = rate × (present + late + ½ half-day). Remaining = expected − cash paid (salary/advance/bonus) − deductions. Commission (rate% of net sales) is tracked separately: earned/paid/unpaid per employee.',
      items,
    };
  }

  // ---------------------------------------------------------- commission
  /**
   * POS salesperson picker (sale.create): active employees of this tenant
   * assigned to the branch or unassigned. No salary/rate figures leak.
   */
  async salespeople(user: AuthenticatedUser, branchId?: string) {
    if (branchId) await this.assertBranch(user, branchId);
    const items = await this.tenant(user).employee.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        ...(branchId ? { OR: [{ branchId }, { branchId: null }] } : {}),
      },
      select: { id: true, name: true, designation: true, branchId: true, membershipId: true },
      orderBy: { name: 'asc' },
    });
    return {
      items: items.map((e) => ({
        id: e.id,
        name: e.name,
        designation: e.designation,
        branchId: e.branchId,
        isSelf: e.membershipId === user.membershipId,
      })),
    };
  }

  /** Dhaka month [start, end) UTC instants for soldAt bucketing. */
  private dhakaMonthRange(monthInput?: string): { month: string; start: Date; end: Date } {
    const month = monthInput ?? dhakaToday().slice(0, 7);
    const [y, m] = month.split('-').map(Number);
    const next = m === 12 ? `${y! + 1}-01` : `${y}-${String(m! + 1).padStart(2, '0')}`;
    return {
      month,
      start: dhakaDayStartUtc(`${month}-01`),
      end: dhakaDayStartUtc(`${next}-01`),
    };
  }

  /**
   * Per-employee commission aggregation for one Dhaka month. Earned =
   * Σ(snapshot amount − clawed) over non-cancelled sales sold in the
   * month; paid = POSTED payouts for the period; unpaid = earned − paid
   * (negative when a return claws back after payout — shown as-is).
   * Archived employees with activity stay visible (commission still owed).
   */
  private async commissionRows(user: AuthenticatedUser, monthInput?: string) {
    const { month, start, end } = this.dhakaMonthRange(monthInput);
    const db = this.tenant(user);
    const [employees, sales, payouts] = await Promise.all([
      db.employee.findMany({
        include: { branch: { select: { id: true, name: true, code: true } } },
        orderBy: { name: 'asc' },
      }),
      db.sale.findMany({
        where: {
          salespersonEmployeeId: { not: null },
          status: { not: 'CANCELLED' },
          deletedAt: null,
          soldAt: { gte: start, lt: end },
        },
        select: {
          salespersonEmployeeId: true,
          totalAmount: true,
          returnedAmount: true,
          commissionBaseAmount: true,
          commissionAmount: true,
          commissionClawedAmount: true,
        },
      }),
      db.commissionPayout.findMany({
        where: { periodMonth: month, status: 'POSTED' },
        select: { employeeId: true, amount: true },
      }),
    ]);
    type Agg = {
      salesCount: number;
      gross: number;
      returned: number;
      base: number;
      earned: number;
      paid: number;
    };
    const byEmployee = new Map<string, Agg>();
    const agg = (id: string): Agg => {
      const row =
        byEmployee.get(id) ??
        { salesCount: 0, gross: 0, returned: 0, base: 0, earned: 0, paid: 0 };
      byEmployee.set(id, row);
      return row;
    };
    for (const sale of sales) {
      const row = agg(sale.salespersonEmployeeId!);
      const total = poishaOf(sale.totalAmount);
      const returned = poishaOf(sale.returnedAmount);
      row.salesCount += 1;
      row.gross += total;
      row.returned += returned;
      row.base +=
        total > 0
          ? Math.round((poishaOf(sale.commissionBaseAmount) * (total - returned)) / total)
          : 0;
      row.earned += poishaOf(sale.commissionAmount) - poishaOf(sale.commissionClawedAmount);
    }
    for (const payout of payouts) agg(payout.employeeId).paid += poishaOf(payout.amount);

    const items = employees
      .map((e) => {
        const a = byEmployee.get(e.id) ?? {
          salesCount: 0,
          gross: 0,
          returned: 0,
          base: 0,
          earned: 0,
          paid: 0,
        };
        return {
          employeeId: e.id,
          name: e.name,
          designation: e.designation,
          branch: e.branch,
          isActive: e.isActive && !e.deletedAt,
          commissionRatePercent: Number(e.commissionRatePercent ?? 0),
          salesCount: a.salesCount,
          grossSalesTotal: dec(a.gross),
          returnedTotal: dec(a.returned),
          netSalesTotal: dec(a.gross - a.returned),
          commissionBase: dec(a.base),
          commissionEarned: dec(a.earned),
          commissionPaid: dec(a.paid),
          commissionUnpaid: dec(a.earned - a.paid),
          _earned: a.earned,
          _paid: a.paid,
          _net: a.gross - a.returned,
        };
      })
      .filter(
        (row) =>
          row.isActive || row.salesCount > 0 || row._paid > 0 || row.commissionRatePercent > 0,
      );
    const totals = {
      salesCount: items.reduce((s, r) => s + r.salesCount, 0),
      netSalesTotal: dec(items.reduce((s, r) => s + r._net, 0)),
      commissionEarned: dec(items.reduce((s, r) => s + r._earned, 0)),
      commissionPaid: dec(items.reduce((s, r) => s + r._paid, 0)),
      commissionUnpaid: dec(items.reduce((s, r) => s + (r._earned - r._paid), 0)),
    };
    return {
      month,
      totals,
      items: items.map(({ _earned, _paid, _net, ...row }) => row),
    };
  }

  async commissionReport(user: AuthenticatedUser, query: MonthQueryDto) {
    const report = await this.commissionRows(user, query.month);
    return {
      ...report,
      formula:
        'Commission = rate% of net sale base (after all discounts, excl. VAT), snapshotted at checkout; returns claw back proportionally, void claws in full. Unpaid = earned − paid for the month.',
    };
  }

  async commissionDetail(user: AuthenticatedUser, employeeId: string, query: MonthQueryDto) {
    const employee = await this.tenant(user).employee.findFirst({
      where: { id: employeeId },
      select: { id: true, name: true, designation: true },
    });
    if (!employee) throw new NotFoundException('Employee not found');
    const { month, start, end } = this.dhakaMonthRange(query.month);
    const [report, payouts, sales] = await Promise.all([
      this.commissionRows(user, month),
      this.tenant(user).commissionPayout.findMany({
        where: { employeeId, periodMonth: month },
        include: {
          employee: { select: { id: true, name: true, designation: true } },
          bankAccount: { select: { id: true, name: true, bankName: true } },
        },
        orderBy: { paidAt: 'desc' },
      }),
      this.tenant(user).sale.findMany({
        where: {
          salespersonEmployeeId: employeeId,
          status: { not: 'CANCELLED' },
          deletedAt: null,
          soldAt: { gte: start, lt: end },
        },
        select: {
          id: true,
          invoiceNo: true,
          soldAt: true,
          status: true,
          totalAmount: true,
          returnedAmount: true,
          commissionRatePercent: true,
          commissionBaseAmount: true,
          commissionAmount: true,
          commissionClawedAmount: true,
        },
        orderBy: { soldAt: 'desc' },
        take: 100,
      }),
    ]);
    const row = report.items.find((r) => r.employeeId === employeeId) ?? null;
    return {
      employee,
      month,
      summary: row,
      payouts: payouts.map(serializeCommissionPayout),
      sales: sales.map((sale) => ({
        id: sale.id,
        invoiceNo: sale.invoiceNo,
        soldAt: sale.soldAt.toISOString(),
        soldDate: dhakaDateString(sale.soldAt),
        status: sale.status,
        totalAmount: dec(poishaOf(sale.totalAmount)),
        returnedAmount: dec(poishaOf(sale.returnedAmount)),
        commissionRatePercent:
          sale.commissionRatePercent == null ? null : Number(sale.commissionRatePercent),
        commissionBase: dec(poishaOf(sale.commissionBaseAmount)),
        commissionAmount: dec(poishaOf(sale.commissionAmount)),
        commissionClawed: dec(poishaOf(sale.commissionClawedAmount)),
        commissionEarned: dec(
          poishaOf(sale.commissionAmount) - poishaOf(sale.commissionClawedAmount),
        ),
      })),
    };
  }

  /**
   * Mark commission paid for a month (partial allowed, capped at unpaid).
   * Expense (Salary category) + Payment OUT + CommissionPayout atomically,
   * exactly like salary. Employee row lock serializes concurrent payouts
   * so the unpaid cap cannot be overdrawn.
   */
  async payCommission(user: AuthenticatedUser, employeeId: string, dto: CommissionPayoutDto) {
    const method = dto.method ?? 'CASH';
    if (method === 'CREDIT') throw new BadRequestException('Commission method cannot be CREDIT');
    assertMethodBankAccount(method, dto.bankAccountId);
    const employee = await this.tenant(user).employee.findFirst({
      where: { id: employeeId },
    });
    if (!employee) throw new NotFoundException('Employee not found');
    const paidDate = dto.paidAt ?? dhakaToday();
    assertValidDhakaDate(paidDate, 'paidAt');
    const paidAt = new Date(dhakaDayStartUtc(paidDate).getTime() + 12 * 60 * 60 * 1000);
    const { start, end } = this.dhakaMonthRange(dto.periodMonth);
    await this.accounting.ensureExpenseCategories(user.tenantId);

    const created = await this.prisma.db.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "Employee" WHERE "id" = ${employeeId} AND "tenantId" = ${user.tenantId} FOR UPDATE`;
      if (!locked[0]) throw new NotFoundException('Employee not found');
      const [sales, payouts] = await Promise.all([
        tx.sale.findMany({
          where: {
            tenantId: user.tenantId,
            salespersonEmployeeId: employeeId,
            status: { not: 'CANCELLED' },
            deletedAt: null,
            soldAt: { gte: start, lt: end },
          },
          select: { commissionAmount: true, commissionClawedAmount: true },
        }),
        tx.commissionPayout.findMany({
          where: {
            tenantId: user.tenantId,
            employeeId,
            periodMonth: dto.periodMonth,
            status: 'POSTED',
          },
          select: { amount: true },
        }),
      ]);
      const earned = sales.reduce(
        (s, sale) =>
          s + poishaOf(sale.commissionAmount) - poishaOf(sale.commissionClawedAmount),
        0,
      );
      const alreadyPaid = payouts.reduce((s, p) => s + poishaOf(p.amount), 0);
      const unpaid = earned - alreadyPaid;
      const amount = dto.amount != null ? poishaOf(dto.amount) : unpaid;
      if (unpaid <= 0) {
        throw new UnprocessableEntityException(
          `No unpaid commission for ${employee.name} in ${dto.periodMonth} (earned ${dec(earned)}, paid ${dec(alreadyPaid)})`,
        );
      }
      if (amount <= 0) throw new BadRequestException('Amount must be positive');
      if (amount > unpaid) {
        throw new UnprocessableEntityException(
          `Commission payout ${dec(amount)} exceeds unpaid ${dec(unpaid)} for ${dto.periodMonth}`,
        );
      }
      const salaryCategory = await tx.expenseCategory.findFirst({
        where: { tenantId: user.tenantId, name: { equals: 'Salary', mode: 'insensitive' } },
        select: { id: true },
      });
      const expense = await tx.expense.create({
        data: {
          tenantId: user.tenantId,
          branchId: employee.branchId,
          createdByMembershipId: user.membershipId,
          category: 'SALARY',
          categoryId: salaryCategory?.id ?? null,
          title: `Commission — ${employee.name} (${dto.periodMonth})`,
          amount: dec(amount),
          paymentMethod: method,
          bankAccountId: dto.bankAccountId ?? null,
          note: dto.note?.trim() || null,
          expenseDate: paidAt,
        },
      });
      if (dto.bankAccountId) {
        await applyBankDelta(tx, user.tenantId, dto.bankAccountId, -amount);
      }
      const payment = await tx.payment.create({
        data: {
          tenantId: user.tenantId,
          direction: 'OUT',
          method,
          amount: dec(amount),
          expenseId: expense.id,
          bankAccountId: dto.bankAccountId ?? null,
          createdByMembershipId: user.membershipId,
          note: `Commission — ${employee.name} (${dto.periodMonth})`,
          paidAt,
        },
      });
      const entry = await tx.commissionPayout.create({
        data: {
          tenantId: user.tenantId,
          employeeId,
          periodMonth: dto.periodMonth,
          amount: dec(amount),
          method,
          bankAccountId: dto.bankAccountId ?? null,
          expenseId: expense.id,
          paymentId: payment.id,
          paidAt,
          note: dto.note?.trim() || null,
          createdByMembershipId: user.membershipId,
        },
        include: {
          employee: { select: { id: true, name: true, designation: true } },
          bankAccount: { select: { id: true, name: true, bankName: true } },
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'commission.pay',
          entityType: 'CommissionPayout',
          entityId: entry.id,
          metadata: {
            employeeId,
            employeeName: employee.name,
            periodMonth: dto.periodMonth,
            amount: dec(amount),
            method,
          },
        },
      });
      return entry;
    });
    await this.notifications.notifyRolesSafe(user.tenantId, ['OWNER', 'ADMIN'], {
      type: 'EMPLOYEE_ACTIVITY',
      severity: 'INFO',
      title: `Commission paid: ${bdt(poishaOf(created.amount))} to ${employee.name}`,
      body: `Commission of ${bdt(poishaOf(created.amount))} for ${dto.periodMonth} paid to ${employee.name} via ${method}.`,
      entityType: 'CommissionPayout',
      entityId: created.id,
      dedupeKey: `commission-paid:${created.id}`,
      metadata: { employeeId, periodMonth: dto.periodMonth, amount: dec(poishaOf(created.amount)) },
    });
    return serializeCommissionPayout(created);
  }

  async voidCommissionPayout(user: AuthenticatedUser, payoutId: string, dto: VoidEntryDto) {
    const entry = await this.tenant(user).commissionPayout.findFirst({
      where: { id: payoutId },
      include: { employee: { select: { id: true, name: true, designation: true } } },
    });
    if (!entry) throw new NotFoundException('Commission payout not found');
    if (entry.status === 'VOID') {
      throw new UnprocessableEntityException('Commission payout is already void');
    }
    const amount = poishaOf(entry.amount);
    const updated = await this.prisma.db.$transaction(async (tx) => {
      if (entry.expenseId) {
        await tx.expense.updateMany({
          where: { id: entry.expenseId, tenantId: user.tenantId, status: 'POSTED' },
          data: {
            status: 'VOID',
            voidedAt: new Date(),
            voidReason: dto.reason?.trim() || 'Commission payout voided',
          },
        });
      }
      if (entry.paymentId) {
        if (entry.bankAccountId) {
          await applyBankDelta(tx, user.tenantId, entry.bankAccountId, amount);
        }
        await tx.payment.create({
          data: {
            tenantId: user.tenantId,
            direction: 'IN',
            method: entry.method,
            amount: dec(amount),
            expenseId: entry.expenseId,
            bankAccountId: entry.bankAccountId,
            createdByMembershipId: user.membershipId,
            note: `Commission void reversal — ${entry.employee.name} (${entry.periodMonth})`,
          },
        });
      }
      const row = await tx.commissionPayout.update({
        where: { id: payoutId },
        data: { status: 'VOID', voidedAt: new Date(), voidReason: dto.reason?.trim() || null },
        include: {
          employee: { select: { id: true, name: true, designation: true } },
          bankAccount: { select: { id: true, name: true, bankName: true } },
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'commission.void',
          entityType: 'CommissionPayout',
          entityId: payoutId,
          metadata: { amount: dec(amount), reason: dto.reason ?? null },
        },
      });
      return row;
    });
    return serializeCommissionPayout(updated);
  }

  async employeeActivity(user: AuthenticatedUser, employeeId: string) {
    const employee = await this.tenant(user).employee.findFirst({
      where: { id: employeeId, deletedAt: null },
      select: { id: true, name: true, membershipId: true },
    });
    if (!employee) throw new NotFoundException('Employee not found');
    if (!employee.membershipId) {
      return {
        employee,
        items: [],
        total: 0,
        page: 1,
        pageSize: 50,
        note: 'Employee is not linked to a login membership, so there is no activity trail.',
      };
    }
    const logs = await this.accounting.activityLogs(user, {
      actorMembershipId: employee.membershipId,
      page: 1,
      pageSize: 50,
    });
    return { employee, ...logs };
  }
}
