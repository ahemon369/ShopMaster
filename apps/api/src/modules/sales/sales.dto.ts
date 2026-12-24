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
  MinLength,
  ValidateNested,
} from 'class-validator';

export const PAYMENT_METHODS = [
  'CASH',
  'CARD',
  'BANK',
  'BKASH',
  'NAGAD',
  'ROCKET',
  'CREDIT',
] as const;
export type PaymentMethodInput = (typeof PAYMENT_METHODS)[number];

/**
 * POS contracts (Phase 7). Money inputs are taka numbers with at most 2dp;
 * the server converts to integer poisha and recomputes EVERYTHING from
 * database prices — client-sent prices/totals are never trusted (there is
 * deliberately no price/total field in these DTOs).
 */
export class SaleItemInputDto {
  @ApiProperty()
  @IsString()
  productId!: string;

  @ApiPropertyOptional({ description: 'Variant of the product (price override if set)' })
  @IsOptional()
  @IsString()
  variantId?: string;

  @ApiProperty({ example: 2 })
  @IsInt()
  @Min(1)
  @Max(100000)
  quantity!: number;

  @ApiPropertyOptional({
    enum: ['RETAIL', 'WHOLESALE'],
    default: 'RETAIL',
    description:
      'Phase 8: WHOLESALE prices from variant wholesale ?? product wholesale ?? retail and requires sale.discount permission',
  })
  @IsOptional()
  @IsEnum(['RETAIL', 'WHOLESALE'])
  priceType?: 'RETAIL' | 'WHOLESALE';

  @ApiPropertyOptional({
    example: 10,
    description: 'Line discount percent 0-100 (requires sale.discount permission)',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  discountPercent?: number;
}

export class SalePaymentInputDto {
  @ApiProperty({ enum: PAYMENT_METHODS })
  @IsEnum(PAYMENT_METHODS)
  method!: PaymentMethodInput;

  @ApiProperty({
    example: 500,
    description:
      'Taka tendered. CREDIT declares the baki/due portion (must equal the computed due) and is not recorded as money received.',
  })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  amount!: number;

  @ApiPropertyOptional({ description: 'bKash/Nagad TrxID, card slip, bank reference…' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  reference?: string;
}

export class CreateSaleDto {
  @ApiProperty({ description: 'Branch the sale happens at (access re-validated server-side)' })
  @IsString()
  branchId!: string;

  @ApiPropertyOptional({ description: 'Required when any amount stays due (baki)' })
  @IsOptional()
  @IsString()
  customerId?: string;

  @ApiProperty({ type: [SaleItemInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => SaleItemInputDto)
  items!: SaleItemInputDto[];

  @ApiPropertyOptional({
    example: 5,
    description: 'Invoice discount percent (mutually exclusive with invoiceDiscountAmount)',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  invoiceDiscountPercent?: number;

  @ApiPropertyOptional({ example: 50, description: 'Invoice discount amount in taka' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  invoiceDiscountAmount?: number;

  @ApiPropertyOptional({
    example: 5,
    description: 'VAT/tax percent override; defaults to business settings taxRatePercent',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  taxRatePercent?: number;

  @ApiProperty({
    type: [SalePaymentInputDto],
    description: 'Split/partial payments; may be [] only for a fully-due sale with a customer',
  })
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => SalePaymentInputDto)
  payments!: SalePaymentInputDto[];

  @ApiPropertyOptional({
    description:
      'Duplicate-sale prevention key (UUID per checkout attempt). May also be sent as the Idempotency-Key header. Required.',
  })
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  idempotencyKey?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ListSalesQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  customerId?: string;

  @ApiPropertyOptional({
    enum: ['DRAFT', 'COMPLETED', 'CANCELLED', 'RETURNED', 'PARTIALLY_RETURNED'],
  })
  @IsOptional()
  @IsEnum(['DRAFT', 'COMPLETED', 'CANCELLED', 'RETURNED', 'PARTIALLY_RETURNED'])
  status?: string;

  @ApiPropertyOptional({ description: 'Invoice number search (contains, case-insensitive)' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  search?: string;

  @ApiPropertyOptional({ description: 'Inclusive ISO date/datetime lower bound on soldAt' })
  @IsOptional()
  @IsString()
  from?: string;

  @ApiPropertyOptional({ description: 'Inclusive ISO date/datetime upper bound on soldAt' })
  @IsOptional()
  @IsString()
  to?: string;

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

export class ReturnItemInputDto {
  @ApiProperty()
  @IsString()
  saleItemId!: string;

  @ApiProperty({ example: 1 })
  @IsInt()
  @Min(1)
  quantity!: number;
}

export class CreateReturnDto {
  @ApiProperty({ type: [ReturnItemInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ReturnItemInputDto)
  items!: ReturnItemInputDto[];

  @ApiPropertyOptional({
    enum: PAYMENT_METHODS,
    default: 'CASH',
    description: 'How the cash part of the refund is paid out (CREDIT not allowed)',
  })
  @IsOptional()
  @IsEnum(PAYMENT_METHODS)
  refundMethod?: PaymentMethodInput;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class PosProductsQueryDto {
  @ApiProperty({ description: 'Branch whose stock is shown / validated' })
  @IsString()
  branchId!: string;

  @ApiPropertyOptional({ description: 'Name/SKU/barcode search; exact barcode wins first' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @ApiPropertyOptional({ default: 20, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit = 20;
}

export class CreateCustomerDto {
  @ApiProperty({ example: 'Rahim Uddin' })
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  name!: string;

  @ApiPropertyOptional({ example: '01712345678', description: 'Unique per business when present' })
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
  @MaxLength(500)
  address?: string;

  @ApiPropertyOptional({
    example: 5000,
    description: 'Baki credit limit in taka; 0 = no limit set',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  creditLimit?: number;
}

export class ListCustomersQueryDto {
  @ApiPropertyOptional({ description: 'Name/phone search' })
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

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize = 20;
}

export class CollectDueDto {
  @ApiProperty({ example: 500, description: 'Taka collected against the customer baki balance' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount!: number;

  @ApiPropertyOptional({ enum: PAYMENT_METHODS, default: 'CASH' })
  @IsOptional()
  @IsEnum(PAYMENT_METHODS)
  method?: PaymentMethodInput;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  reference?: string;
}
