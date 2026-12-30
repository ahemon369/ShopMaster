import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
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
 * Home Rent plan (2026-12-29) + Qatar re-rent adaptation (2026-12-30):
 * properties/units/rental tenants/leases, monthly rent invoices +
 * utility/Kahramaa charges, collection and maintenance. Amounts are
 * major units (taka/riyal, max 2dp); server math is integer minor
 * units, never converted between currencies.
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

  @ApiPropertyOptional({ example: '12', description: 'Qatar building no.' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  buildingNo?: string;

  @ApiPropertyOptional({ example: '55', description: 'Qatar zone' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  zone?: string;

  @ApiPropertyOptional({ example: '820', description: 'Qatar street' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  street?: string;

  @ApiPropertyOptional({ example: '12345678', description: 'Electricity (ELE) no.' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  eleNo?: string;

  @ApiPropertyOptional({ example: 'Al Sadd, Doha', description: 'Area name' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  area?: string;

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

  @ApiPropertyOptional({
    example: 'Family Accommodation (Two Bedroom, Hall, Kitchen, Bathroom)',
    description: 'Contract TYPE OF PROPERTY description',
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  propertyType?: string;

  @ApiProperty({ example: 15000, description: 'Default monthly rent (major units)' })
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

  @ApiProperty({ example: '+97455550123', description: 'Intl allowed, e.g. +974… or BD 017…' })
  @IsString()
  @Matches(/^\+?[0-9]{8,15}$/, { message: 'phone must be 8-15 digits, optional +' })
  phone!: string;

  @ApiPropertyOptional({
    description: 'NID (BD) / Qatar ID (QAR) — optional, returned masked except contract print',
  })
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

  @ApiPropertyOptional({
    example: false,
    description: 'Qatar: rent includes Kahramaa utilities (default false = "+ Kahramaa")',
  })
  @IsOptional()
  @IsBoolean()
  kahramaaIncluded?: boolean;

  @ApiPropertyOptional({ example: 5, description: 'Annual rent increase % (0 = none)' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  annualIncreasePercent?: number;

  @ApiPropertyOptional({
    example: '2027-12-01',
    description: 'Defaults to startDate + 1 year when percent > 0',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  nextIncreaseDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/** Fix lease terms after entry (unit/tenant cannot change). */
export class UpdateRentalLeaseDto {
  @ApiPropertyOptional({ example: '2026-12-01', description: 'Dhaka date YYYY-MM-DD' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  startDate?: string;

  @ApiPropertyOptional({ example: '2027-11-30' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  endDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100_000_000)
  monthlyRent?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(31)
  dueDay?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100_000_000)
  advanceAmount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100_000_000)
  securityDepositAmount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  kahramaaIncluded?: boolean;

  @ApiPropertyOptional({ example: 5, description: 'Annual rent increase % (0 = none)' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  annualIncreasePercent?: number;

  @ApiPropertyOptional({
    example: '2027-12-01',
    description: 'Defaults to startDate + 1 year when percent > 0',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  nextIncreaseDate?: string;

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

export class RenewRentalLeaseDto {
  @ApiPropertyOptional({ description: 'New monthly rent; defaults to current rent' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100_000_000)
  monthlyRent?: number;

  @ApiPropertyOptional({ example: '2027-12-01', description: 'Defaults to day after old end' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  startDate?: string;

  @ApiPropertyOptional({ example: '2028-11-30', description: 'Defaults to same lease length' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  endDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(31)
  dueDay?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  advanceAmount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  securityDepositAmount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  kahramaaIncluded?: boolean;

  @ApiPropertyOptional({ example: 5, description: 'Annual rent increase % (0 = none)' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  annualIncreasePercent?: number;

  @ApiPropertyOptional({
    example: '2027-12-01',
    description: 'Defaults to startDate + 1 year when percent > 0',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  nextIncreaseDate?: string;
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
  @ApiProperty({ enum: ['GAS', 'WATER', 'ELECTRICITY', 'KAHRAMAA', 'OTHER'] })
  @IsEnum(['GAS', 'WATER', 'ELECTRICITY', 'KAHRAMAA', 'OTHER'])
  type!: 'GAS' | 'WATER' | 'ELECTRICITY' | 'KAHRAMAA' | 'OTHER';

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

export class WaiveLateFeeDto {
  @ApiPropertyOptional({ example: 'Tenant paid on time by bank' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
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

export const RENTAL_DOCUMENT_TYPES = ['QATAR_ID', 'CONTRACT', 'CHEQUE', 'OTHER'] as const;
export type RentalDocumentType = (typeof RENTAL_DOCUMENT_TYPES)[number];

/** Tenant document metadata; file bytes go browser -> R2 via the
 * rental-doc presigned upload, then this record stores URL/key. */
export class CreateRentalDocumentDto {
  @ApiPropertyOptional({ description: 'Rental tenant link (at least one link required)' })
  @IsOptional()
  @IsString()
  rentalTenantId?: string;

  @ApiPropertyOptional({ description: 'Lease link' })
  @IsOptional()
  @IsString()
  leaseId?: string;

  @ApiPropertyOptional({ description: 'Property link' })
  @IsOptional()
  @IsString()
  propertyId?: string;

  @ApiProperty({ enum: RENTAL_DOCUMENT_TYPES, example: 'QATAR_ID' })
  @IsEnum(RENTAL_DOCUMENT_TYPES)
  type!: RentalDocumentType;

  @ApiProperty({ example: 'Qatar ID copy' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name!: string;

  @ApiProperty({ description: 'Public file URL returned by the rental-doc upload' })
  @IsString()
  @MaxLength(1000)
  @Matches(/^https?:\/\//, { message: 'fileUrl must be an http(s) URL' })
  fileUrl!: string;

  @ApiPropertyOptional({ description: 'R2 object key from presign (tenant-prefixed)' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  fileKey?: string;

  @ApiPropertyOptional({ enum: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] })
  @IsOptional()
  @IsEnum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
  contentType?: string;

  @ApiPropertyOptional({ description: 'File size in bytes (max 10MB)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10 * 1024 * 1024)
  sizeBytes?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/** Rename/retype/relink a document; file itself is replaced by
 * uploading a new document and deleting the old record. */
export class UpdateRentalDocumentDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  rentalTenantId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  leaseId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  propertyId?: string;

  @ApiPropertyOptional({ enum: RENTAL_DOCUMENT_TYPES })
  @IsOptional()
  @IsEnum(RENTAL_DOCUMENT_TYPES)
  type?: RentalDocumentType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ListRentalDocumentsQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  rentalTenantId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  leaseId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  propertyId?: string;

  @ApiPropertyOptional({ enum: RENTAL_DOCUMENT_TYPES })
  @IsOptional()
  @IsEnum(RENTAL_DOCUMENT_TYPES)
  type?: RentalDocumentType;
}

export const RENT_CHEQUE_STATUSES = [
  'PENDING',
  'DEPOSITED',
  'CLEARED',
  'BOUNCED',
  'CANCELLED',
] as const;
export type RentChequeStatus = (typeof RENT_CHEQUE_STATUSES)[number];

/** Post-dated cheque from a rental tenant. Links optional; a lease
 * link fills the tenant, an invoice link fills lease + tenant. */
export class CreateRentChequeDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  rentalTenantId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  leaseId?: string;

  @ApiPropertyOptional({ description: 'Rent invoice this cheque will pay when cleared' })
  @IsOptional()
  @IsString()
  rentInvoiceId?: string;

  @ApiProperty({ example: 'Qatar National Bank' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  bankName!: string;

  @ApiProperty({ example: '000123' })
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  chequeNo!: string;

  @ApiProperty({ example: 3500 })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100_000_000)
  amount!: number;

  @ApiProperty({ example: '2027-01-01', description: 'Cheque date (deposit date)' })
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  dueDate!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class UpdateRentChequeDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  bankName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  chequeNo?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100_000_000)
  amount?: number;

  @ApiPropertyOptional({ example: '2027-01-01' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  dueDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  rentInvoiceId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class RentChequeStatusDto {
  @ApiProperty({ enum: RENT_CHEQUE_STATUSES })
  @IsEnum(RENT_CHEQUE_STATUSES)
  status!: RentChequeStatus;

  @ApiPropertyOptional({
    description:
      'When clearing: also collect the linked rent invoice (capped at due). Default true when an invoice is linked.',
  })
  @IsOptional()
  @IsBoolean()
  collectInvoice?: boolean;
}

export class ListRentChequesQueryDto {
  @ApiPropertyOptional({ enum: RENT_CHEQUE_STATUSES })
  @IsOptional()
  @IsEnum(RENT_CHEQUE_STATUSES)
  status?: RentChequeStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  rentalTenantId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  leaseId?: string;
}

/** Owner/property profit report period (Step 6). Defaults to the
 * current Dhaka month when neither bound is sent. */
export class RentalProfitReportQueryDto {
  @ApiPropertyOptional({ example: '2026-12-01', description: 'From date YYYY-MM-DD (inclusive)' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-31', description: 'To date YYYY-MM-DD (inclusive)' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to?: string;

  @ApiPropertyOptional({ description: 'Only this property (omit = all properties)' })
  @IsOptional()
  @IsString()
  propertyId?: string;
}

export const RENTAL_DEPOSIT_TRANSACTION_TYPES = ['REFUND', 'ADJUSTMENT', 'DEDUCTION'] as const;
export type RentalDepositTransactionType = (typeof RENTAL_DEPOSIT_TRANSACTION_TYPES)[number];

/** Security-deposit settlement (Step 7): refund held money, adjust it
 * against an unpaid rent invoice, or deduct (damage/cleaning, note
 * required). Amount is capped server-side at the remaining balance. */
export class CreateRentalDepositTransactionDto {
  @ApiProperty({ enum: RENTAL_DEPOSIT_TRANSACTION_TYPES })
  @IsEnum(RENTAL_DEPOSIT_TRANSACTION_TYPES)
  type!: RentalDepositTransactionType;

  @ApiProperty({ example: 1000 })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100_000_000)
  amount!: number;

  @ApiPropertyOptional({
    enum: ['CASH', 'BANK'],
    description: 'Refund payout / held-money form (default CASH)',
  })
  @IsOptional()
  @IsEnum(['CASH', 'BANK'])
  method?: 'CASH' | 'BANK';

  @ApiPropertyOptional({ description: 'Required for ADJUSTMENT: unpaid invoice of this lease' })
  @IsOptional()
  @IsString()
  rentInvoiceId?: string;

  @ApiPropertyOptional({ description: 'Tracked bank account (method BANK only)' })
  @IsOptional()
  @IsString()
  bankAccountId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  reference?: string;

  @ApiPropertyOptional({ description: 'Required for DEDUCTION (reason)' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/** Bulk WhatsApp reminder (Step 10): mark leases as reminded after
 * the owner sends each wa.me message. No auto-send happens here. */
export class MarkRentalRemindersDto {
  @ApiProperty({ type: [String], description: 'Lease ids with outstanding due (1-200)' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsString({ each: true })
  leaseIds!: string[];

  @ApiPropertyOptional({ example: 'WHATSAPP' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  channel?: string;
}
