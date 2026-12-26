import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { PAYMENT_METHODS, type PaymentMethodInput } from '../sales/sales.dto';

/**
 * Accounting contracts (Phase 10). Money inputs are taka numbers (max 2dp);
 * the server converts to integer poisha. Posted entries are voided, never
 * hard-deleted. bankAccountId is only valid with method BANK and moves
 * that account's balance in the same transaction.
 */
export const LEGACY_EXPENSE_CATEGORIES = [
  'RENT',
  'SALARY',
  'UTILITIES',
  'TRANSPORT',
  'MARKETING',
  'SUPPLIES',
  'MAINTENANCE',
  'TAX',
  'OTHER',
] as const;
export type LegacyExpenseCategoryInput = (typeof LEGACY_EXPENSE_CATEGORIES)[number];

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export class CreateExpenseCategoryDto {
  @ApiProperty({ example: 'Rent' })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(9999)
  sortOrder?: number;
}

export class UpdateExpenseCategoryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(9999)
  sortOrder?: number;

  @ApiPropertyOptional({ description: 'Archive with false (history kept)' })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class CreateExpenseDto {
  @ApiProperty({ example: 'Shop rent — December' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  @ApiProperty({ example: 15000, description: 'Taka, max 2dp' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100000000)
  amount!: number;

  @ApiPropertyOptional({ description: 'Tenant expense category id (preferred)' })
  @IsOptional()
  @IsString()
  categoryId?: string;

  @ApiPropertyOptional({
    enum: LEGACY_EXPENSE_CATEGORIES,
    description: 'Legacy coarse category; linked to the matching tenant category when present',
  })
  @IsOptional()
  @IsEnum(LEGACY_EXPENSE_CATEGORIES)
  category?: LegacyExpenseCategoryInput;

  @ApiPropertyOptional({ description: 'Branch the expense belongs to (omit = shop overhead)' })
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({ enum: PAYMENT_METHODS, default: 'CASH' })
  @IsOptional()
  @IsEnum(PAYMENT_METHODS)
  paymentMethod?: PaymentMethodInput;

  @ApiPropertyOptional({ description: 'Required to move a tracked account; method must be BANK' })
  @IsOptional()
  @IsString()
  bankAccountId?: string;

  @ApiPropertyOptional({ example: '2026-12-24', description: 'Dhaka date; defaults to today' })
  @IsOptional()
  @Matches(DATE_RE)
  expenseDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @ApiPropertyOptional({ description: 'Receipt/voucher image URL (upload via R2 later)' })
  @IsOptional()
  @IsUrl({ require_protocol: true })
  @MaxLength(1000)
  attachmentUrl?: string;
}

export class UpdateExpenseDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100000000)
  amount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  categoryId?: string;

  @ApiPropertyOptional({ enum: LEGACY_EXPENSE_CATEGORIES })
  @IsOptional()
  @IsEnum(LEGACY_EXPENSE_CATEGORIES)
  category?: LegacyExpenseCategoryInput;

  @ApiPropertyOptional({ description: 'Empty string clears the branch (overhead)' })
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({ enum: PAYMENT_METHODS })
  @IsOptional()
  @IsEnum(PAYMENT_METHODS)
  paymentMethod?: PaymentMethodInput;

  @ApiPropertyOptional({ description: 'Empty string clears the bank link' })
  @IsOptional()
  @IsString()
  bankAccountId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(DATE_RE)
  expenseDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl({ require_protocol: true })
  @MaxLength(1000)
  attachmentUrl?: string;
}

export class VoidEntryDto {
  @ApiPropertyOptional({ example: 'Entered twice by mistake' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export class ListExpensesQueryDto {
  @ApiPropertyOptional({ example: '2026-12-01' })
  @IsOptional()
  @Matches(DATE_RE)
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-31' })
  @IsOptional()
  @Matches(DATE_RE)
  to?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  categoryId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({ enum: PAYMENT_METHODS })
  @IsOptional()
  @IsEnum(PAYMENT_METHODS)
  method?: PaymentMethodInput;

  @ApiPropertyOptional({ enum: ['POSTED', 'VOID', 'ALL'], default: 'POSTED' })
  @IsOptional()
  @IsEnum(['POSTED', 'VOID', 'ALL'])
  status?: 'POSTED' | 'VOID' | 'ALL';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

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

export class CreateIncomeDto {
  @ApiProperty({ example: 'Service charge', description: 'Income source label' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  source!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  @ApiProperty({ example: 2000 })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100000000)
  amount!: number;

  @ApiPropertyOptional({ enum: PAYMENT_METHODS, default: 'CASH' })
  @IsOptional()
  @IsEnum(PAYMENT_METHODS)
  method?: PaymentMethodInput;

  @ApiPropertyOptional({ description: 'Method must be BANK when set' })
  @IsOptional()
  @IsString()
  bankAccountId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({ example: '2026-12-24', description: 'Dhaka date; defaults to today' })
  @IsOptional()
  @Matches(DATE_RE)
  incomeDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class UpdateIncomeDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  source?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100000000)
  amount?: number;

  @ApiPropertyOptional({ enum: PAYMENT_METHODS })
  @IsOptional()
  @IsEnum(PAYMENT_METHODS)
  method?: PaymentMethodInput;

  @ApiPropertyOptional({ description: 'Empty string clears the bank link' })
  @IsOptional()
  @IsString()
  bankAccountId?: string;

  @ApiPropertyOptional({ description: 'Empty string clears the branch' })
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(DATE_RE)
  incomeDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ListIncomeQueryDto extends ListExpensesQueryDto {
  @ApiPropertyOptional({ description: 'Filter by source label (contains)' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  source?: string;
}

export class CreateBankAccountDto {
  @ApiProperty({ example: 'Main current account' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ example: 'Islami Bank Bangladesh PLC' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  bankName!: string;

  @ApiProperty({ example: '20501234567890123', description: 'Stored as given; API returns masked' })
  @IsString()
  @MinLength(4)
  @MaxLength(40)
  accountNumber!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  branchName?: string;

  @ApiPropertyOptional({ example: 50000, description: 'Balance before first tracked movement' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  openingBalance?: number;
}

export class UpdateBankAccountDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  bankName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(4)
  @MaxLength(40)
  accountNumber?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  branchName?: string;

  @ApiPropertyOptional({ description: 'Adjusting opening balance shifts current balance by the delta' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  openingBalance?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class AccountingRangeQueryDto {
  @ApiPropertyOptional({ example: '2026-12-01', description: 'Dhaka date; default last 30 days' })
  @IsOptional()
  @Matches(DATE_RE)
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-31' })
  @IsOptional()
  @Matches(DATE_RE)
  to?: string;

  @ApiPropertyOptional({ description: 'Limit to one branch (validated against caller access)' })
  @IsOptional()
  @IsString()
  branchId?: string;
}

export class ActivityLogsQueryDto {
  @ApiPropertyOptional({ description: 'Filter by actor membership id (this tenant)' })
  @IsOptional()
  @IsString()
  actorMembershipId?: string;

  @ApiPropertyOptional({ example: 'expense.', description: 'Action prefix, e.g. sale. / auth. / salary.' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  actionPrefix?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(DATE_RE)
  from?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(DATE_RE)
  to?: string;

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

// ---------------------------------------------------------- day closing
export class DayClosingPreviewQueryDto {
  @ApiPropertyOptional({ example: '2026-12-27', description: 'Dhaka business date; default today' })
  @IsOptional()
  @Matches(DATE_RE)
  date?: string;

  @ApiPropertyOptional({ description: 'Branch (default: main/first accessible branch)' })
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({ example: 2000, description: 'Opening cash taka; default previous closing counted cash' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100000000)
  openingCash?: number;
}

export class CloseDayDto {
  @ApiPropertyOptional({ example: '2026-12-27', description: 'Dhaka business date; default today' })
  @IsOptional()
  @Matches(DATE_RE)
  date?: string;

  @ApiPropertyOptional({ description: 'Branch (default: main/first accessible branch)' })
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiProperty({ example: 2000, description: 'Opening cash in drawer, taka' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100000000)
  openingCash!: number;

  @ApiProperty({ example: 15450, description: 'Physically counted cash at close, taka' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100000000)
  countedCash!: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ListDayClosingsQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({ default: 30, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 30;
}
