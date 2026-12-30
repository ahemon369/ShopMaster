import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { BUSINESS_CATEGORY_CODES, type BusinessCategoryCode } from '@shopmaster/shared';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

/** Validated business settings — known keys only (whitelist pipe rejects
 * unknown keys, so Tenant.settings can never become a free-form blob). */
/** Phase 11 per-feature overrides over category defaults. */
export class BusinessFeaturesDto {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() 'pharmacy.batchExpiry'?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() 'clothing.variants'?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() 'grocery.weightUnits'?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() 'restaurant.tables'?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() 'restaurant.kitchen'?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() 'electronics.serialWarranty'?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() homeRent?: boolean;
}

/** Category-wise loyalty earn rates: points per ৳1,000 purchase. */
export class LoyaltyCategoryRatesDto {
  @ApiPropertyOptional({ example: 10 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000)
  grocery?: number;
  @ApiPropertyOptional({ example: 2.5 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000)
  mobilePhones?: number;
  @ApiPropertyOptional({ example: 5 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000)
  electronics?: number;
  @ApiPropertyOptional({ example: 5 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000)
  pharmacy?: number;
  @ApiPropertyOptional({ example: 20 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000)
  fashionClothing?: number;
  @ApiPropertyOptional({ example: 20 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000)
  cosmetics?: number;
  @ApiPropertyOptional({ example: 10 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000)
  furniture?: number;
  @ApiPropertyOptional({ example: 10 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000)
  general?: number;
}

/**
 * Bank/card EMI terms for one bank (Step 10, record-keeping only — no
 * bank API). Tenures are months from the fixed EMI list; rates/fees are
 * percents. The whole emiBanks list replaces the stored one on save.
 */
export class EmiBankDto {
  @ApiProperty({ example: 'Example Bank' })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @ApiProperty({ example: [3, 6, 12], description: 'Tenure months, each one of 3/6/9/12/18/24/36' })
  @IsArray()
  @ArrayMaxSize(7)
  @IsIn([3, 6, 9, 12, 18, 24, 36], { each: true })
  tenures!: number[];

  @ApiPropertyOptional({ example: 15, description: 'Annual reducing-balance rate % (0 = 0% EMI)' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  annualRatePercent?: number;

  @ApiPropertyOptional({
    example: 1,
    description: 'Processing fee % of principal (customer pays bank)',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  processingFeePercent?: number;

  @ApiPropertyOptional({
    example: 2,
    description: 'Merchant discount % deducted from shop settlement',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  merchantDiscountPercent?: number;
}

export class BusinessSettingsDto {
  @ApiPropertyOptional({
    example: 'BDT',
    description: 'BDT (default) or QAR; QAR changes rental/settings display only, no conversion',
  })
  @IsOptional()
  @IsIn(['BDT', 'QAR'])
  currency?: string;

  @ApiPropertyOptional({
    example: '123456',
    description: 'Qatar company Commercial Registration (CR) no. for rental contracts',
  })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  crNo?: string;

  @ApiPropertyOptional({ example: 'Asia/Dhaka', enum: ['Asia/Dhaka', 'Asia/Qatar'] })
  @IsOptional()
  @IsIn(['Asia/Dhaka', 'Asia/Qatar'])
  timezone?: string;

  @ApiPropertyOptional({ example: 'INV', description: 'Invoice number prefix' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9-]{1,12}$/, { message: 'invoicePrefix must be 1-12 letters/digits/-' })
  invoicePrefix?: string;

  @ApiPropertyOptional({ example: 'PO', description: 'Phase 9: purchase order number prefix' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9-]{1,12}$/, { message: 'purchasePrefix must be 1-12 letters/digits/-' })
  purchasePrefix?: string;

  @ApiPropertyOptional({ example: 0, description: 'Default tax/VAT percent applied to sales' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  taxRatePercent?: number;

  @ApiPropertyOptional({ example: 'Thank you for shopping with us!' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  receiptFooter?: string;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  lowStockAlerts?: boolean;

  @ApiPropertyOptional({
    example: false,
    description:
      'Phase 8: allow stock to go negative (adjust/stock-out/transfer/POS). Default false.',
  })
  @IsOptional()
  @IsBoolean()
  allowNegativeStock?: boolean;

  @ApiPropertyOptional({
    example: 5000,
    description: 'Phase 10: cash in hand (taka) before first recorded cash movement',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  cashOpeningBalance?: number;

  @ApiPropertyOptional({ type: BusinessFeaturesDto, description: 'Phase 11 feature overrides' })
  @IsOptional()
  @ValidateNested()
  @Type(() => BusinessFeaturesDto)
  features?: BusinessFeaturesDto;

  @ApiPropertyOptional({
    example: false,
    description: 'Phase 11: allow selling expired pharmacy batches',
  })
  @IsOptional()
  @IsBoolean()
  allowExpiredSale?: boolean;

  @ApiPropertyOptional({ example: true, description: 'Loyalty points earn/redeem on POS sales' })
  @IsOptional()
  @IsBoolean()
  loyaltyEnabled?: boolean;

  @ApiPropertyOptional({ example: 1, description: 'Points earned per full 100 taka paid' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  loyaltyEarnPer100Taka?: number;

  @ApiPropertyOptional({
    example: 100,
    description: 'Poisha value of 1 redeemed point (100 = 1 taka)',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100000)
  loyaltyPointValuePoisha?: number;

  @ApiPropertyOptional({ description: 'Category-wise loyalty points per 1000 taka' })
  @IsOptional()
  @ValidateNested()
  @Type(() => LoyaltyCategoryRatesDto)
  loyaltyCategoryRates?: LoyaltyCategoryRatesDto;

  @ApiPropertyOptional({
    example: true,
    description: 'Owner daily summary email at 08:00 Asia/Dhaka (default true)',
  })
  @IsOptional()
  @IsBoolean()
  dailySummaryEmail?: boolean;

  @ApiPropertyOptional({
    example: true,
    description: 'Home Rent auto monthly invoice generation (default true)',
  })
  @IsOptional()
  @IsBoolean()
  autoGenerateRent?: boolean;

  @ApiPropertyOptional({ example: 5, description: 'Home Rent late fee % of rent (0 = off)' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  lateFeePercent?: number;

  @ApiPropertyOptional({
    example: 200,
    description: 'Home Rent flat late fee amount; wins over percent when > 0',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100000000)
  lateFeeFlatAmount?: number;

  @ApiPropertyOptional({ example: 5, description: 'Days after due date before late fee' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(90)
  lateFeeGraceDays?: number;

  @ApiPropertyOptional({ example: true, description: 'Bank/card EMI at POS (record-keeping only)' })
  @IsOptional()
  @IsBoolean()
  emiEnabled?: boolean;

  @ApiPropertyOptional({
    example: 5000,
    description: 'Minimum EMI amount in taka (eligibility floor)',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100000000)
  emiMinAmount?: number;

  @ApiPropertyOptional({
    type: [EmiBankDto],
    description: 'Configured EMI banks (replaces stored list)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => EmiBankDto)
  emiBanks?: EmiBankDto[];
}

class BusinessProfileFields {
  @ApiPropertyOptional({
    example: 'https://example.com/logo.png',
    description: 'Logo image URL (file upload/R2 deferred). Empty string clears it.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  logoUrl?: string;

  @ApiPropertyOptional({ example: '+8801712345678' })
  @IsOptional()
  @IsString()
  @Matches(/^\+?[0-9]{8,15}$/, { message: 'phone must be 8-15 digits, optional +' })
  phone?: string;

  @ApiPropertyOptional({ example: 'hello@yourshop.example' })
  @IsOptional()
  @IsEmail()
  @MaxLength(190)
  email?: string;

  @ApiPropertyOptional({ example: 'House 12, Road 5, Mirpur 10' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  addressLine?: string;

  @ApiPropertyOptional({ example: 'Dhaka' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  city?: string;

  @ApiPropertyOptional({ example: 'Dhaka' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  district?: string;

  @ApiPropertyOptional({ type: BusinessSettingsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => BusinessSettingsDto)
  settings?: BusinessSettingsDto;
}

export class CreateBusinessDto extends BusinessProfileFields {
  @ApiProperty({ example: 'Rahim Pharmacy' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ enum: BUSINESS_CATEGORY_CODES, example: 'PHARMACY' })
  @IsIn(BUSINESS_CATEGORY_CODES)
  businessTypeCode!: BusinessCategoryCode;

  @ApiPropertyOptional({ example: 'Main Branch' })
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  branchName?: string;

  @ApiPropertyOptional({ example: 'Mirpur 10, Dhaka' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  branchAddress?: string;

  @ApiPropertyOptional({ example: '+8801712345678' })
  @IsOptional()
  @IsString()
  @Matches(/^\+?[0-9]{8,15}$/, { message: 'branchPhone must be 8-15 digits, optional +' })
  branchPhone?: string;
}

export class UpdateBusinessDto extends BusinessProfileFields {
  @ApiPropertyOptional({
    example: 'rahim-store',
    description: 'Public catalog slug (/shop/<slug>)',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message: 'catalogSlug must be lowercase letters/digits separated by single hyphens',
  })
  @MinLength(3)
  @MaxLength(60)
  catalogSlug?: string;

  @ApiPropertyOptional({ example: true, description: 'Public online catalog on/off' })
  @IsOptional()
  @IsBoolean()
  catalogEnabled?: boolean;

  @ApiPropertyOptional({ example: 'Rahim General Store' })
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ enum: BUSINESS_CATEGORY_CODES, example: 'GROCERY' })
  @IsOptional()
  @IsIn(BUSINESS_CATEGORY_CODES)
  businessTypeCode?: BusinessCategoryCode;
}
