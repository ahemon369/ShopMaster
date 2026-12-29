import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { PAYMENT_METHODS, type PaymentMethodInput } from '../sales/sales.dto';

/**
 * Employee / attendance / salary contracts (Phase 10). Salary money is
 * taka (max 2dp) converted to poisha server-side. Salary entries are
 * voided, never deleted; SALARY/ADVANCE/BONUS create Expense + Payment
 * atomically, DEDUCTION is a non-cash payable adjustment.
 */
export const ATTENDANCE_STATUSES = ['PRESENT', 'ABSENT', 'LATE', 'HALF_DAY', 'LEAVE'] as const;
export type AttendanceStatusInput = (typeof ATTENDANCE_STATUSES)[number];
export const SALARY_ENTRY_TYPES = ['SALARY', 'ADVANCE', 'BONUS', 'DEDUCTION'] as const;
export type SalaryEntryTypeInput = (typeof SALARY_ENTRY_TYPES)[number];

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export class CreateEmployeeDto {
  @ApiProperty({ example: 'Karim Rahman' })
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  name!: string;

  @ApiPropertyOptional({ description: 'Unique per business when present' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  phone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(160)
  email?: string;

  @ApiPropertyOptional({ example: 'Sales executive' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  designation?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  department?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({ description: 'Link to a login membership of this business (role/activity/self views)' })
  @IsOptional()
  @IsString()
  membershipId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  address?: string;

  @ApiPropertyOptional({ description: 'National ID; only ever returned masked' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  nid?: string;

  @ApiPropertyOptional({ example: 25000, description: 'Monthly salary (or daily rate) in taka' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100000000)
  salary?: number;

  @ApiPropertyOptional({ enum: ['MONTHLY', 'DAILY'], default: 'MONTHLY' })
  @IsOptional()
  @IsEnum(['MONTHLY', 'DAILY'])
  salaryType?: 'MONTHLY' | 'DAILY';

  @ApiPropertyOptional({
    example: 2,
    description: 'Staff commission: percent of net sale base (after discount, excl. VAT)',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  commissionRatePercent?: number;

  @ApiPropertyOptional({
    description: 'Per-category commission overrides {categoryId: percent}; {} clears',
    example: { cat_123: 5 },
  })
  @IsOptional()
  @IsObject()
  commissionCategoryRates?: Record<string, number>;

  @ApiPropertyOptional({ example: '2026-01-15' })
  @IsOptional()
  @Matches(DATE_RE)
  joinedAt?: string;
}

export class UpdateEmployeeDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  name?: string;

  @ApiPropertyOptional({ description: 'Empty string clears' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  phone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(160)
  email?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  designation?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  department?: string;

  @ApiPropertyOptional({ description: 'Empty string clears branch' })
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({ description: 'Empty string unlinks membership' })
  @IsOptional()
  @IsString()
  membershipId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  address?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(32)
  nid?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100000000)
  salary?: number;

  @ApiPropertyOptional({ enum: ['MONTHLY', 'DAILY'] })
  @IsOptional()
  @IsEnum(['MONTHLY', 'DAILY'])
  salaryType?: 'MONTHLY' | 'DAILY';

  @ApiPropertyOptional({
    example: 2,
    description: 'Staff commission: percent of net sale base (after discount, excl. VAT)',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  commissionRatePercent?: number;

  @ApiPropertyOptional({
    description: 'Per-category commission overrides {categoryId: percent}; {} clears',
    example: { cat_123: 5 },
  })
  @IsOptional()
  @IsObject()
  commissionCategoryRates?: Record<string, number>;

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(DATE_RE)
  joinedAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class ListEmployeesQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({ enum: ['ACTIVE', 'INACTIVE', 'ALL'], default: 'ACTIVE' })
  @IsOptional()
  @IsEnum(['ACTIVE', 'INACTIVE', 'ALL'])
  status?: 'ACTIVE' | 'INACTIVE' | 'ALL';

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @ApiPropertyOptional({ default: 50, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize = 50;
}

export class AttendanceEntryDto {
  @ApiProperty()
  @IsString()
  employeeId!: string;

  @ApiProperty({ enum: ATTENDANCE_STATUSES })
  @IsEnum(ATTENDANCE_STATUSES)
  status!: AttendanceStatusInput;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class MarkAttendanceDto {
  @ApiPropertyOptional({ example: '2026-12-24', description: 'Dhaka date; defaults to today' })
  @IsOptional()
  @Matches(DATE_RE)
  date?: string;

  @ApiProperty({ type: [AttendanceEntryDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => AttendanceEntryDto)
  entries!: AttendanceEntryDto[];
}

export class CheckInOutDto {
  @ApiPropertyOptional({
    description: 'Omit for self check-in/out (linked employee); others need attendance.manage',
  })
  @IsOptional()
  @IsString()
  employeeId?: string;

  @ApiPropertyOptional({ description: 'Dhaka date for manager backfill; self is always today' })
  @IsOptional()
  @Matches(DATE_RE)
  date?: string;
}

export class AttendanceQueryDto {
  @ApiPropertyOptional({ example: '2026-12-24', description: 'Dhaka date; defaults to today' })
  @IsOptional()
  @Matches(DATE_RE)
  date?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  branchId?: string;
}

export class MonthQueryDto {
  @ApiPropertyOptional({ example: '2026-12', description: 'YYYY-MM; defaults to current Dhaka month' })
  @IsOptional()
  @Matches(MONTH_RE)
  month?: string;
}

export class SalaryPaymentDto {
  @ApiProperty({ example: '2026-12', description: 'Payroll month YYYY-MM' })
  @Matches(MONTH_RE)
  periodMonth!: string;

  @ApiPropertyOptional({ enum: SALARY_ENTRY_TYPES, default: 'SALARY' })
  @IsOptional()
  @IsEnum(SALARY_ENTRY_TYPES)
  type?: SalaryEntryTypeInput;

  @ApiProperty({ example: 25000 })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100000000)
  amount!: number;

  @ApiPropertyOptional({ enum: PAYMENT_METHODS, default: 'CASH' })
  @IsOptional()
  @IsEnum(PAYMENT_METHODS)
  method?: PaymentMethodInput;

  @ApiPropertyOptional({ description: 'Bank account to debit; method must be BANK' })
  @IsOptional()
  @IsString()
  bankAccountId?: string;

  @ApiPropertyOptional({ example: '2026-12-24', description: 'Dhaka paid date; defaults to today' })
  @IsOptional()
  @Matches(DATE_RE)
  paidAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class PayrollQueryDto extends MonthQueryDto {
  @ApiPropertyOptional({ description: 'Include inactive employees with entries this month' })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  includeInactive?: boolean;
}

export class CommissionPayoutDto {
  @ApiProperty({ example: '2026-12', description: 'Commission month YYYY-MM (Dhaka)' })
  @Matches(MONTH_RE)
  periodMonth!: string;

  @ApiPropertyOptional({
    description: 'Taka amount; defaults to the full unpaid commission for the month',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100000000)
  amount?: number;

  @ApiPropertyOptional({ enum: PAYMENT_METHODS, default: 'CASH' })
  @IsOptional()
  @IsEnum(PAYMENT_METHODS)
  method?: PaymentMethodInput;

  @ApiPropertyOptional({ description: 'Bank account to debit; method must be BANK' })
  @IsOptional()
  @IsString()
  bankAccountId?: string;

  @ApiPropertyOptional({ example: '2026-12-31', description: 'Dhaka paid date; defaults to today' })
  @IsOptional()
  @Matches(DATE_RE)
  paidAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
