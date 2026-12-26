import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

/**
 * POS coupon contracts. Money inputs are taka numbers (max 2dp);
 * PERCENT value is a percent 0-100, FIXED value is a taka amount.
 * Code is normalized server-side (trim/uppercase/no spaces).
 */
export class CreateCouponDto {
  @ApiProperty({ example: 'EID10' })
  @IsString()
  @MinLength(2)
  @MaxLength(40)
  code!: string;

  @ApiPropertyOptional({ example: 'Eid offer 10% off' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  description?: string;

  @ApiProperty({ enum: ['PERCENT', 'FIXED'] })
  @IsEnum(['PERCENT', 'FIXED'])
  type!: 'PERCENT' | 'FIXED';

  @ApiProperty({
    example: 10,
    description: 'PERCENT: percent 0-100. FIXED: discount amount in taka.',
  })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(10000000)
  value!: number;

  @ApiPropertyOptional({ example: 1000, description: 'Minimum subtotal in taka' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  minSubtotal?: number;

  @ApiPropertyOptional({ example: 500, description: 'Discount cap in taka' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  maxDiscount?: number;

  @ApiPropertyOptional({ description: 'ISO start datetime' })
  @IsOptional()
  @IsDateString()
  startsAt?: string;

  @ApiPropertyOptional({ description: 'ISO end datetime (inclusive)' })
  @IsOptional()
  @IsDateString()
  endsAt?: string;

  @ApiPropertyOptional({ example: 100, description: 'Max total redemptions' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000000)
  usageLimit?: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class UpdateCouponDto {
  @ApiPropertyOptional({ description: 'Renaming keeps sale snapshots (couponCode) intact' })
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(40)
  code?: string;

  @ApiPropertyOptional({ description: 'Empty string clears' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  description?: string;

  @ApiPropertyOptional({ enum: ['PERCENT', 'FIXED'] })
  @IsOptional()
  @IsEnum(['PERCENT', 'FIXED'])
  type?: 'PERCENT' | 'FIXED';

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(10000000)
  value?: number;

  @ApiPropertyOptional({ description: 'Null clears' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  minSubtotal?: number | null;

  @ApiPropertyOptional({ description: 'Null clears' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  maxDiscount?: number | null;

  @ApiPropertyOptional({ description: 'ISO datetime; null clears' })
  @IsOptional()
  @IsDateString()
  startsAt?: string | null;

  @ApiPropertyOptional({ description: 'ISO datetime; null clears' })
  @IsOptional()
  @IsDateString()
  endsAt?: string | null;

  @ApiPropertyOptional({ description: 'Null clears (unlimited)' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000000)
  usageLimit?: number | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class ValidateCouponDto {
  @ApiProperty({ example: 'EID10' })
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  code!: string;

  @ApiProperty({
    example: 2500,
    description: 'Cart subtotal in taka (preview only; server recomputes at sale)',
  })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  subtotal!: number;
}
