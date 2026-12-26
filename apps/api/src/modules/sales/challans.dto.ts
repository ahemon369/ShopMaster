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

export const CHALLAN_STATUSES = [
  'DRAFT',
  'DISPATCHED',
  'DELIVERED',
  'RETURNED',
  'CANCELLED',
] as const;
export type ChallanStatusInput = (typeof CHALLAN_STATUSES)[number];

export class ChallanItemInputDto {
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

  @ApiPropertyOptional({ example: 'pcs', description: 'Display unit label (pcs/kg/box…)' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  unitLabel?: string;
}

export class CreateChallanDto {
  @ApiPropertyOptional({
    description: 'Branch; defaults to the linked sale branch when saleId is given',
  })
  @IsOptional()
  @IsString()
  branchId?: string;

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

  @ApiPropertyOptional({
    description:
      'Linked sale/invoice. When items are omitted, lines/customer/branch prefill from the sale.',
  })
  @IsOptional()
  @IsString()
  saleId?: string;

  @ApiPropertyOptional({ enum: ['DRAFT', 'DISPATCHED'] })
  @IsOptional()
  @IsEnum(['DRAFT', 'DISPATCHED'])
  status?: 'DRAFT' | 'DISPATCHED';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  deliveryAddress?: string;

  @ApiPropertyOptional({ example: 'Dhaka Metro-1234', description: 'Vehicle number / type' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  vehicle?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  driverName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(30)
  driverPhone?: string;

  @ApiPropertyOptional({
    type: [ChallanItemInputDto],
    description: 'Omit to prefill from the linked sale (saleId required then)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ChallanItemInputDto)
  items?: ChallanItemInputDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class UpdateChallanDto extends CreateChallanDto {}

export class UpdateChallanStatusDto {
  @ApiProperty({ enum: CHALLAN_STATUSES })
  @IsEnum(CHALLAN_STATUSES)
  status!: ChallanStatusInput;

  @ApiPropertyOptional({ description: 'Receiver name when marking DELIVERED' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  receivedBy?: string;
}

export class ListChallansQueryDto {
  @ApiPropertyOptional({ enum: CHALLAN_STATUSES })
  @IsOptional()
  @IsEnum(CHALLAN_STATUSES)
  status?: ChallanStatusInput;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({ description: 'Challan number / customer / phone / driver / vehicle' })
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
