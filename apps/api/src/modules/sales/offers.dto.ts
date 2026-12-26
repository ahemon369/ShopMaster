import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

/** Season/Eid offer campaign contracts. Message placeholders: {name} {shop} {offer} {coupon}. */
export class CreateOfferDto {
  @ApiProperty({ example: 'Eid Offer' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  title!: string;

  @ApiProperty({
    example: 'Assalamu alaikum {name}, {shop}-e {offer}! Coupon: {coupon}',
    description: 'Template with {name} {shop} {offer} {coupon} placeholders',
  })
  @IsString()
  @MinLength(5)
  @MaxLength(1000)
  message!: string;

  @ApiPropertyOptional({ example: '10% off' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  discountText?: string;

  @ApiPropertyOptional({ description: 'Existing coupon id (tenant-scoped)' })
  @IsOptional()
  @IsString()
  couponId?: string | null;

  @ApiProperty({ description: 'ISO start datetime' })
  @IsDateString()
  startsAt!: string;

  @ApiProperty({ description: 'ISO end datetime' })
  @IsDateString()
  endsAt!: string;

  @ApiPropertyOptional({ default: false, description: 'Publish (banner + ACTIVE inside window)' })
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}

export class UpdateOfferDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(5)
  @MaxLength(1000)
  message?: string;

  @ApiPropertyOptional({ description: 'Empty string clears' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  discountText?: string;

  @ApiPropertyOptional({ description: 'Null clears' })
  @IsOptional()
  @IsString()
  couponId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  startsAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  endsAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}

export class OfferAudienceQueryDto {
  @ApiPropertyOptional({ enum: ['all', 'loyalty', 'due', 'wholesale'], default: 'all' })
  @IsOptional()
  @IsEnum(['all', 'loyalty', 'due', 'wholesale'])
  filter?: 'all' | 'loyalty' | 'due' | 'wholesale';
}

export class MarkOfferSentDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  customerId!: string;
}
