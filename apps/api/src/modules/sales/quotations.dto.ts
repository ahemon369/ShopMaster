import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PAYMENT_METHODS, SalePaymentInputDto } from './sales.dto';

export const QUOTATION_STATUSES = [
  'DRAFT',
  'SENT',
  'ACCEPTED',
  'REJECTED',
  'EXPIRED',
  'CONVERTED',
] as const;
export type QuotationStatusInput = (typeof QUOTATION_STATUSES)[number];

export class QuotationItemInputDto {
  @ApiPropertyOptional({ description: 'Linked product; omit for a custom/free-text line' })
  @IsOptional()
  @IsString()
  productId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  variantId?: string;

  @ApiPropertyOptional({ description: 'Line name; defaults to the product name when linked' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @ApiProperty({ example: 2 })
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  @Max(1000000)
  quantity!: number;

  @ApiPropertyOptional({
    example: 500,
    description: 'Quoted unit price in taka; defaults to product sale price when linked',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  unitPrice?: number;

  @ApiPropertyOptional({ example: 50, description: 'Line discount amount in taka' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  discountAmount?: number;
}

export class CreateQuotationDto {
  @ApiProperty()
  @IsString()
  branchId!: string;

  @ApiPropertyOptional({ description: 'Linked customer (optional)' })
  @IsOptional()
  @IsString()
  customerId?: string;

  @ApiPropertyOptional({ description: 'Walk-in name snapshot when no customer is linked' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  customerName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(30)
  customerPhone?: string;

  @ApiPropertyOptional({ enum: ['DRAFT', 'SENT', 'ACCEPTED'] })
  @IsOptional()
  @IsEnum(['DRAFT', 'SENT', 'ACCEPTED'])
  status?: 'DRAFT' | 'SENT' | 'ACCEPTED';

  @ApiPropertyOptional({ description: 'ISO date/datetime the quote stays valid until' })
  @IsOptional()
  @IsString()
  validUntil?: string;

  @ApiProperty({ type: [QuotationItemInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => QuotationItemInputDto)
  items!: QuotationItemInputDto[];

  @ApiPropertyOptional({ example: 100, description: 'Invoice-level discount in taka' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  discountAmount?: number;

  @ApiPropertyOptional({
    example: 5,
    description: 'VAT/tax percent; defaults to business settings taxRatePercent',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  taxRatePercent?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class UpdateQuotationDto extends CreateQuotationDto {}

export class UpdateQuotationStatusDto {
  @ApiProperty({ enum: ['DRAFT', 'SENT', 'ACCEPTED', 'REJECTED', 'EXPIRED'] })
  @IsEnum(['DRAFT', 'SENT', 'ACCEPTED', 'REJECTED', 'EXPIRED'])
  status!: 'DRAFT' | 'SENT' | 'ACCEPTED' | 'REJECTED' | 'EXPIRED';
}

export class ConvertQuotationDto {
  @ApiPropertyOptional({
    type: [SalePaymentInputDto],
    description:
      'Payments taken now; omit/empty = full due (baki, customer required or created from snapshot)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => SalePaymentInputDto)
  payments?: SalePaymentInputDto[];

  @ApiPropertyOptional({ description: 'Link/create this customer for the sale (overrides quote)' })
  @IsOptional()
  @IsString()
  customerId?: string;
}

export class ListQuotationsQueryDto {
  @ApiPropertyOptional({ enum: QUOTATION_STATUSES })
  @IsOptional()
  @IsEnum(QUOTATION_STATUSES)
  status?: QuotationStatusInput;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({ description: 'Quote number / customer name / phone search' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  search?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize = 20;
}

export { PAYMENT_METHODS };
