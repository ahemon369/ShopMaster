import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { BUSINESS_CATEGORY_CODES, type BusinessCategoryCode } from '@shopmaster/shared';
import { Type } from 'class-transformer';
import {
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
}

/** Category-wise loyalty earn rates: points per ৳1,000 purchase. */
export class LoyaltyCategoryRatesDto {
  @ApiPropertyOptional({ example: 10 }) @IsOptional() @IsNumber() @Min(0) @Max(1000) grocery?: number;
  @ApiPropertyOptional({ example: 2.5 }) @IsOptional() @IsNumber() @Min(0) @Max(1000) mobilePhones?: number;
  @ApiPropertyOptional({ example: 5 }) @IsOptional() @IsNumber() @Min(0) @Max(1000) electronics?: number;
  @ApiPropertyOptional({ example: 5 }) @IsOptional() @IsNumber() @Min(0) @Max(1000) pharmacy?: number;
  @ApiPropertyOptional({ example: 20 }) @IsOptional() @IsNumber() @Min(0) @Max(1000) fashionClothing?: number;
  @ApiPropertyOptional({ example: 20 }) @IsOptional() @IsNumber() @Min(0) @Max(1000) cosmetics?: number;
  @ApiPropertyOptional({ example: 10 }) @IsOptional() @IsNumber() @Min(0) @Max(1000) furniture?: number;
  @ApiPropertyOptional({ example: 10 }) @IsOptional() @IsNumber() @Min(0) @Max(1000) general?: number;
}

export class BusinessSettingsDto {
  @ApiPropertyOptional({ example: 'BDT', description: 'Only BDT is supported for now' })
  @IsOptional()
  @IsIn(['BDT'])
  currency?: string;

  @ApiPropertyOptional({ example: 'Asia/Dhaka' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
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

  @ApiPropertyOptional({ example: false, description: 'Phase 11: allow selling expired pharmacy batches' })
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

  @ApiPropertyOptional({ example: 100, description: 'Poisha value of 1 redeemed point (100 = 1 taka)' })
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
  @Matches(/^\+?[0-9]{10,15}$/, { message: 'phone must be 10-15 digits, optional +' })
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
  @Matches(/^\+?[0-9]{10,15}$/, { message: 'branchPhone must be 10-15 digits, optional +' })
  branchPhone?: string;
}

export class UpdateBusinessDto extends BusinessProfileFields {
  @ApiPropertyOptional({ example: 'rahim-store', description: 'Public catalog slug (/shop/<slug>)' })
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
