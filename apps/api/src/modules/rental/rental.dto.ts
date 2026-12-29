import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

/**
 * Home Rent plan (2026-12-29): properties/units/rental tenants/leases,
 * monthly rent invoices + utility charges, collection and maintenance.
 * Amounts are taka (max 2dp); server math is integer poisha.
 */
export class CreateRentalPropertyDto {
  @ApiProperty({ example: 'Rahim Villa' })
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  name!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  address?: string;

  @ApiPropertyOptional({ description: 'Branch for accounting attribution; defaults to main' })
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
export class UpdateRentalPropertyDto extends PartialType(CreateRentalPropertyDto) {}

export class CreateRentalUnitDto {
  @ApiProperty()
  @IsString()
  propertyId!: string;

  @ApiProperty({ example: '3B' })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @ApiPropertyOptional({ example: '3rd floor' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  floor?: string;

  @ApiProperty({ example: 15000, description: 'Default monthly rent in taka' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100_000_000)
  monthlyRent!: number;

  @ApiPropertyOptional({ enum: ['VACANT', 'MAINTENANCE'] })
  @IsOptional()
  @IsEnum(['VACANT', 'MAINTENANCE'])
  status?: 'VACANT' | 'MAINTENANCE';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
export class UpdateRentalUnitDto extends PartialType(CreateRentalUnitDto) {}

export class CreateRentalTenantDto {
  @ApiProperty({ example: 'Karim Uddin' })
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  name!: string;

  @ApiProperty({ example: '01712345678' })
  @IsString()
  @Matches(/^\+?[0-9]{10,15}$/, { message: 'phone must be 10-15 digits, optional +' })
  phone!: string;

  @ApiPropertyOptional({ description: 'National ID (optional, returned masked)' })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  nid?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  address?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
export class UpdateRentalTenantDto extends PartialType(CreateRentalTenantDto) {}

export class CreateRentalLeaseDto {
  @ApiProperty()
  @IsString()
  unitId!: string;

  @ApiProperty()
  @IsString()
  rentalTenantId!: string;

  @ApiProperty({ example: '2026-12-01', description: 'Dhaka date YYYY-MM-DD' })
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  startDate!: string;

  @ApiPropertyOptional({ example: '2027-11-30' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  endDate?: string;

  @ApiPropertyOptional({ description: 'Monthly rent taka; defaults to unit rent' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100_000_000)
  monthlyRent?: number;

  @ApiPropertyOptional({ example: 5, description: 'Due day of month 1-31' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(31)
  dueDay?: number;

  @ApiPropertyOptional({ description: 'Advance taken (taka, record only)' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100_000_000)
  advanceAmount?: number;

  @ApiPropertyOptional({ description: 'Security deposit held (taka, record only)' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100_000_000)
  securityDepositAmount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class EndRentalLeaseDto {
  @ApiPropertyOptional({ example: '2026-12-31', description: 'Defaults to today (Dhaka)' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  endDate?: string;
}

export class GenerateRentInvoicesDto {
  @ApiProperty({ example: '2026-12', description: 'Period YYYY-MM' })
  @IsString()
  @Matches(/^\d{4}-\d{2}$/)
  period!: string;
}

export class ListRentInvoicesQueryDto {
  @ApiPropertyOptional({ enum: ['UNPAID', 'PARTIAL', 'PAID', 'VOID'] })
  @IsOptional()
  @IsEnum(['UNPAID', 'PARTIAL', 'PAID', 'VOID'])
  status?: 'UNPAID' | 'PARTIAL' | 'PAID' | 'VOID';

  @ApiPropertyOptional({ example: '2026-12' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}$/)
  period?: string;

  @ApiPropertyOptional({ description: 'Only invoices with due > 0' })
  @IsOptional()
  @IsEnum(['true', 'false'])
  dueOnly?: 'true' | 'false';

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

  @ApiPropertyOptional({ default: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize = 100;
}

export class AddRentChargeDto {
  @ApiProperty({ enum: ['GAS', 'WATER', 'ELECTRICITY', 'OTHER'] })
  @IsEnum(['GAS', 'WATER', 'ELECTRICITY', 'OTHER'])
  type!: 'GAS' | 'WATER' | 'ELECTRICITY' | 'OTHER';

  @ApiPropertyOptional({ example: 'Service charge' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  label?: string;

  @ApiProperty({ example: 500 })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100_000_000)
  amount!: number;
}

export class CollectRentDto {
  @ApiProperty({ example: 15000, description: 'Amount collected in taka (partial allowed)' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100_000_000)
  amount!: number;

  @ApiPropertyOptional({ enum: ['CASH', 'BKASH', 'NAGAD', 'ROCKET', 'CARD', 'BANK'] })
  @IsOptional()
  @IsEnum(['CASH', 'BKASH', 'NAGAD', 'ROCKET', 'CARD', 'BANK'])
  method?: 'CASH' | 'BKASH' | 'NAGAD' | 'ROCKET' | 'CARD' | 'BANK';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  reference?: string;

  @ApiPropertyOptional({ description: 'Tracked bank account (method BANK only)' })
  @IsOptional()
  @IsString()
  bankAccountId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class CreateRentalMaintenanceDto {
  @ApiProperty()
  @IsString()
  propertyId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  unitId?: string;

  @ApiProperty({ example: 'Lift repair' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  @ApiProperty({ example: 8000 })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100_000_000)
  amount!: number;

  @ApiPropertyOptional({ enum: ['CASH', 'BKASH', 'NAGAD', 'ROCKET', 'CARD', 'BANK'] })
  @IsOptional()
  @IsEnum(['CASH', 'BKASH', 'NAGAD', 'ROCKET', 'CARD', 'BANK'])
  method?: 'CASH' | 'BKASH' | 'NAGAD' | 'ROCKET' | 'CARD' | 'BANK';

  @ApiPropertyOptional({ example: '2026-12-20' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  expenseDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
