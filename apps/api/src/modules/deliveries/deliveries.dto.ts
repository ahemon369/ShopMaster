import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export const DELIVERY_STATUSES = [
  'PENDING',
  'ASSIGNED',
  'PICKED_UP',
  'ON_THE_WAY',
  'DELIVERED',
  'FAILED',
  'RETURNED',
  'CANCELLED',
] as const;
export type DeliveryStatusInput = (typeof DELIVERY_STATUSES)[number];

export const COD_METHODS = ['CASH', 'BKASH', 'NAGAD', 'ROCKET', 'CARD', 'BANK'] as const;
export type CodMethod = (typeof COD_METHODS)[number];

const money = () => IsNumber({ maxDecimalPlaces: 2 });

export class CreateDeliveryDto {
  @ApiProperty()
  @IsString()
  branchId!: string;

  @ApiPropertyOptional({ description: 'Link an existing sale (COD defaults to its due)' })
  @IsOptional()
  @IsString()
  saleId?: string;

  @ApiPropertyOptional({ description: 'Link a public-catalog order request' })
  @IsOptional()
  @IsString()
  orderRequestId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  customerId?: string;

  @ApiPropertyOptional({ description: 'Required when neither customer nor sale/order is linked' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  customerName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(30)
  customerPhone?: string;

  @ApiProperty({ example: 'House 12, Road 5, Dhanmondi' })
  @IsString()
  @MaxLength(500)
  address!: string;

  @ApiPropertyOptional({ example: 'Dhanmondi' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  area?: string;

  @ApiPropertyOptional({ example: 'Dhaka' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string;

  @ApiPropertyOptional({ description: 'What is being delivered (manual deliveries)' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  itemsNote?: string;

  @ApiPropertyOptional({
    example: 60,
    description: 'Delivery charge in taka (recorded on the delivery)',
  })
  @IsOptional()
  @money()
  @Min(0)
  @Max(100000000)
  deliveryCharge?: number;

  @ApiPropertyOptional({
    example: 1250,
    description:
      'COD amount to collect on delivery. Defaults: linked sale due, else order-request total + charge, else charge only.',
  })
  @IsOptional()
  @money()
  @Min(0)
  @Max(100000000)
  codAmount?: number;

  @ApiPropertyOptional({
    description: 'Rider (employee id); or use riderName/riderPhone for external',
  })
  @IsOptional()
  @IsString()
  riderEmployeeId?: string;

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

  @ApiPropertyOptional({ description: 'Scheduled delivery date/time (ISO)' })
  @IsOptional()
  @IsDateString()
  scheduledAt?: string;

  @ApiPropertyOptional({ example: '4pm-6pm' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  timeSlot?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class UpdateDeliveryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  customerName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(30)
  customerPhone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  address?: string;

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
  @MaxLength(500)
  itemsNote?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @money()
  @Min(0)
  @Max(100000000)
  deliveryCharge?: number;

  @ApiPropertyOptional({ description: 'Editable only before COD collection' })
  @IsOptional()
  @money()
  @Min(0)
  @Max(100000000)
  codAmount?: number;

  @ApiPropertyOptional({ nullable: true, description: 'Assign rider employee; null clears' })
  @IsOptional()
  @IsString()
  riderEmployeeId?: string | null;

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
  @IsDateString()
  scheduledAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(50)
  timeSlot?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class UpdateDeliveryStatusDto {
  @ApiProperty({ enum: DELIVERY_STATUSES })
  @IsEnum(DELIVERY_STATUSES)
  status!: DeliveryStatusInput;

  @ApiPropertyOptional({ description: 'Assign rider employee in the same step (ASSIGNED)' })
  @IsOptional()
  @IsString()
  riderEmployeeId?: string;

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

  @ApiPropertyOptional({ description: 'Proof-of-delivery note (received by, etc.)' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  proofNote?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  failureReason?: string;

  @ApiPropertyOptional({
    example: 1250,
    description:
      'COD collected on delivery (taka, capped at codAmount). Applied to the linked sale due first; remainder is delivery money. Requires delivery.collect.',
  })
  @IsOptional()
  @money()
  @Min(0)
  @Max(100000000)
  codCollectedAmount?: number;

  @ApiPropertyOptional({ enum: COD_METHODS, default: 'CASH' })
  @IsOptional()
  @IsEnum(COD_METHODS)
  codMethod?: CodMethod;

  @ApiPropertyOptional({ description: 'Bank account to credit; codMethod must be BANK' })
  @IsOptional()
  @IsString()
  bankAccountId?: string;
}

export class CollectCodDto {
  @ApiProperty({ example: 1250, description: 'COD amount collected (taka)' })
  @money()
  @Min(0.01)
  @Max(100000000)
  amount!: number;

  @ApiPropertyOptional({ enum: COD_METHODS, default: 'CASH' })
  @IsOptional()
  @IsEnum(COD_METHODS)
  method?: CodMethod;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  bankAccountId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  reference?: string;
}

export class SettleCodDto {
  @ApiProperty({
    type: [String],
    description: 'Delivered deliveries whose COD cash the rider handed over',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsString({ each: true })
  deliveryIds!: string[];
}

export class ListDeliveriesQueryDto {
  @ApiPropertyOptional({ enum: DELIVERY_STATUSES })
  @IsOptional()
  @IsEnum(DELIVERY_STATUSES)
  status?: DeliveryStatusInput;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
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
