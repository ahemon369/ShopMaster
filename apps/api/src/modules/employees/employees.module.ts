import {
  Body,
  Controller,
  Delete,
  Get,
  Module,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { CurrentUser, RequirePermissions } from '../../common/auth/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/auth/guards';
import { AccountingModule } from '../accounting/accounting.module';
import { VoidEntryDto } from '../accounting/accounting.dto';
import {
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
import { EmployeesService } from './employees.service';

/**
 * Employees, attendance, salary/payroll (Phase 10). Salary figures are
 * only visible with salary.manage/employee.manage (or to the employee
 * themself); role assignment stays on PATCH /members/:membershipId.
 */
@ApiTags('employees')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'employees', version: '1' })
export class EmployeesController {
  constructor(private readonly employees: EmployeesService) {}

  @Get()
  @RequirePermissions('employee.view')
  @ApiOperation({ summary: 'Employee profiles (salary hidden without salary/employee manage)' })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListEmployeesQueryDto) {
    return this.employees.list(user, query);
  }

  @Post()
  @RequirePermissions('employee.manage')
  @ApiOperation({ summary: 'Create employee profile (optional membership link for login/role)' })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateEmployeeDto) {
    return this.employees.create(user, dto);
  }

  @Get('me')
  @ApiOperation({ summary: 'Own employee profile + this month attendance + own salary history' })
  me(@CurrentUser() user: AuthenticatedUser) {
    return this.employees.me(user);
  }

  @Get('salespeople')
  @RequirePermissions('sale.create')
  @ApiOperation({
    summary: 'POS salesperson picker: active employees (branch or unassigned), no pay figures',
  })
  salespeople(@CurrentUser() user: AuthenticatedUser, @Query('branchId') branchId?: string) {
    return this.employees.salespeople(user, branchId);
  }

  @Get('commission')
  @RequirePermissions('salary.manage')
  @ApiOperation({
    summary: 'Staff commission report for a Dhaka month: sales, earned, paid, unpaid per employee',
  })
  commissionReport(@CurrentUser() user: AuthenticatedUser, @Query() query: MonthQueryDto) {
    return this.employees.commissionReport(user, query);
  }

  @Get('payroll')
  @RequirePermissions('salary.manage')
  @ApiOperation({
    summary: 'Monthly payroll: expected payable (attendance-adjusted) vs cash paid/deductions',
  })
  payroll(@CurrentUser() user: AuthenticatedUser, @Query() query: PayrollQueryDto) {
    return this.employees.payroll(user, query);
  }

  @Get(':id')
  @RequirePermissions('employee.view')
  @ApiOperation({ summary: 'Employee profile (NID masked; salary permission-gated)' })
  get(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.employees.get(user, id);
  }

  @Patch(':id')
  @RequirePermissions('employee.manage')
  @ApiOperation({
    summary: 'Update employee profile/salary/membership link (role itself via PATCH /members/:id)',
  })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateEmployeeDto,
  ) {
    return this.employees.update(user, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('employee.manage')
  @ApiOperation({ summary: 'Archive employee (attendance/salary history kept)' })
  archive(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.employees.archive(user, id);
  }

  @Get(':id/attendance')
  @RequirePermissions('employee.view')
  @ApiOperation({ summary: 'Employee attendance for a month with status counts' })
  employeeAttendance(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Query() query: MonthQueryDto,
  ) {
    return this.employees.employeeAttendance(user, id, query);
  }

  @Get(':id/salary-payments')
  @RequirePermissions('salary.manage')
  @ApiOperation({ summary: 'Salary/advance/bonus/deduction history for an employee' })
  salaryHistory(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.employees.salaryHistory(user, id);
  }

  @Post(':id/salary-payments')
  @RequirePermissions('salary.manage')
  @ApiOperation({
    summary:
      'Pay salary/advance/bonus (Expense + Payment OUT atomically) or record a deduction (non-cash)',
  })
  paySalary(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: SalaryPaymentDto,
  ) {
    return this.employees.paySalary(user, id, dto);
  }

  @Get(':id/commission')
  @RequirePermissions('salary.manage')
  @ApiOperation({ summary: 'Employee commission detail for a month: summary, payouts, sales' })
  commissionDetail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Query() query: MonthQueryDto,
  ) {
    return this.employees.commissionDetail(user, id, query);
  }

  @Post(':id/commission-payouts')
  @RequirePermissions('salary.manage')
  @ApiOperation({
    summary:
      'Mark commission paid for a month (capped at unpaid; Expense + Payment OUT atomically)',
  })
  payCommission(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: CommissionPayoutDto,
  ) {
    return this.employees.payCommission(user, id, dto);
  }

  @Get(':id/activity')
  @RequirePermissions('audit.view')
  @ApiOperation({ summary: 'Activity log of the linked login membership' })
  activity(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.employees.employeeActivity(user, id);
  }
}

@ApiTags('salary')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'salary-payments', version: '1' })
export class SalaryPaymentsController {
  constructor(private readonly employees: EmployeesService) {}

  @Post(':id/void')
  @RequirePermissions('salary.manage')
  @ApiOperation({
    summary: 'Void salary entry: expense voided + reversal payment + bank balance restored',
  })
  voidSalary(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: VoidEntryDto,
  ) {
    return this.employees.voidSalary(user, id, dto);
  }
}

@ApiTags('commission')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'commission-payouts', version: '1' })
export class CommissionPayoutsController {
  constructor(private readonly employees: EmployeesService) {}

  @Post(':id/void')
  @RequirePermissions('salary.manage')
  @ApiOperation({
    summary: 'Void commission payout: expense voided + reversal payment + bank balance restored',
  })
  voidCommission(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: VoidEntryDto,
  ) {
    return this.employees.voidCommissionPayout(user, id, dto);
  }
}

@ApiTags('attendance')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'attendance', version: '1' })
export class AttendanceController {
  constructor(private readonly employees: EmployeesService) {}

  @Get()
  @RequirePermissions('employee.view')
  @ApiOperation({ summary: 'Attendance board for a Dhaka date (unmarked employees included)' })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: AttendanceQueryDto) {
    return this.employees.attendanceList(user, query);
  }

  @Post('mark')
  @RequirePermissions('attendance.manage')
  @ApiOperation({ summary: 'Bulk-mark attendance for a date (upsert per employee)' })
  mark(@CurrentUser() user: AuthenticatedUser, @Body() dto: MarkAttendanceDto) {
    return this.employees.markAttendance(user, dto);
  }

  @Post('check-in')
  @ApiOperation({ summary: 'Self check-in (others require attendance.manage)' })
  checkIn(@CurrentUser() user: AuthenticatedUser, @Body() dto: CheckInOutDto) {
    return this.employees.checkIn(user, dto);
  }

  @Post('check-out')
  @ApiOperation({ summary: 'Self check-out (others require attendance.manage)' })
  checkOut(@CurrentUser() user: AuthenticatedUser, @Body() dto: CheckInOutDto) {
    return this.employees.checkOut(user, dto);
  }
}

@Module({
  imports: [AccountingModule],
  controllers: [
    EmployeesController,
    SalaryPaymentsController,
    CommissionPayoutsController,
    AttendanceController,
  ],
  providers: [EmployeesService, BranchAccessService],
})
export class EmployeesModule {}
