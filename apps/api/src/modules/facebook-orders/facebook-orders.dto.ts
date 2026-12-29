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

/**
 * Facebook Order -> Invoice (Step 9). NO Facebook Graph API: sellers
 * paste the Messenger order message; the shared parser extracts hints,
 * staff review/edit, then confirm creates an order request, quotation
 * or a real sale invoice (due/COD) with optional delivery. Matched
 * products are ALWAYS re-priced server-side from salePricePoisha;
 * unmatched lines are custom lines with the entered price, clearly
 * marked (productId null on the order request).
 */
export class ParseFacebookOrderDto {
  @ApiProperty({ description: 'Pasted Messenger/Facebook order message' })
  @IsString()
  @MaxLength(10000)
  text!: string;
}

export class FacebookOrderItemDto {
  @ApiPropertyOptional({ description: 'Matched catalog product; omit for a custom line' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  productId?: string;

  @ApiProperty({ example: 'Samsung Galaxy A56' })
  @IsString()
  @MaxLength(200)
  name!: string;

  @ApiProperty({ example: 2 })
  @IsInt()
  @Min(1)
  @Max(999)
  quantity!: number;

  @ApiPropertyOptional({
    example: 45000,
    description:
      'Entered unit price in taka. Required for custom lines; ignored for matched products (server re-prices).',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  unitPrice?: number;
}

export class FacebookDeliveryDto {
  @ApiProperty({ example: 60, description: 'Delivery charge in taka' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1000000)
  charge!: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  area?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  riderName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(30)
  riderPhone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  timeSlot?: string;
}

export class FacebookAdvanceDto {
  @ApiProperty({ example: 500, description: 'Advance already received (bKash etc.), taka' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount!: number;

  @ApiProperty({ enum: ['CASH', 'BKASH', 'NAGAD', 'ROCKET', 'CARD', 'BANK'] })
  @IsEnum(['CASH', 'BKASH', 'NAGAD', 'ROCKET', 'CARD', 'BANK'])
  method!: 'CASH' | 'BKASH' | 'NAGAD' | 'ROCKET' | 'CARD' | 'BANK';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  reference?: string;
}

export const FACEBOOK_ORDER_MODES = ['ORDER_REQUEST', 'QUOTATION', 'INVOICE'] as const;
export type FacebookOrderMode = (typeof FACEBOOK_ORDER_MODES)[number];

export class CreateFacebookOrderDto {
  @ApiProperty()
  @IsString()
  branchId!: string;

  @ApiPropertyOptional({ enum: ['FACEBOOK', 'MANUAL'], default: 'FACEBOOK' })
  @IsOptional()
  @IsEnum(['FACEBOOK', 'MANUAL'])
  source?: 'FACEBOOK' | 'MANUAL';

  @ApiPropertyOptional({ description: 'Original pasted message, kept for audit' })
  @IsOptional()
  @IsString()
  @MaxLength(10000)
  rawText?: string;

  @ApiProperty({ example: 'Rahim Uddin' })
  @IsString()
  @MaxLength(200)
  customerName!: string;

  @ApiProperty({ example: '01712345678', description: 'BD mobile; customer deduped by phone' })
  @IsString()
  @MaxLength(30)
  customerPhone!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  customerAddress?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @ApiProperty({ enum: FACEBOOK_ORDER_MODES })
  @IsEnum(FACEBOOK_ORDER_MODES)
  mode!: FacebookOrderMode;

  @ApiProperty({ type: [FacebookOrderItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => FacebookOrderItemDto)
  items!: FacebookOrderItemDto[];

  @ApiPropertyOptional({ type: FacebookDeliveryDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => FacebookDeliveryDto)
  delivery?: FacebookDeliveryDto;

  @ApiPropertyOptional({ type: FacebookAdvanceDto, description: 'INVOICE mode only' })
  @IsOptional()
  @ValidateNested()
  @Type(() => FacebookAdvanceDto)
  advance?: FacebookAdvanceDto;
}

export class ConvertFacebookOrderDto {
  @ApiProperty()
  @IsString()
  branchId!: string;

  @ApiProperty({ enum: ['QUOTATION', 'INVOICE'] })
  @IsEnum(['QUOTATION', 'INVOICE'])
  mode!: 'QUOTATION' | 'INVOICE';

  @ApiPropertyOptional({ type: FacebookDeliveryDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => FacebookDeliveryDto)
  delivery?: FacebookDeliveryDto;

  @ApiPropertyOptional({ type: FacebookAdvanceDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => FacebookAdvanceDto)
  advance?: FacebookAdvanceDto;
}

export class ListFacebookOrdersQueryDto {
  @ApiPropertyOptional({ enum: ['NEW', 'CONTACTED', 'CONVERTED', 'CANCELLED'] })
  @IsOptional()
  @IsEnum(['NEW', 'CONTACTED', 'CONVERTED', 'CANCELLED'])
  status?: 'NEW' | 'CONTACTED' | 'CONVERTED' | 'CANCELLED';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @ApiPropertyOptional({ example: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize = 50;
}
