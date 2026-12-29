import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class OrderRequestItemDto {
  @ApiProperty({ description: 'Product id from the public catalog' })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  productId!: string;

  @ApiProperty({ example: 2 })
  @IsInt()
  @Min(1)
  @Max(999)
  quantity!: number;
}

/** Public order request: NO prices accepted — server re-prices from retail. */
export class CreateOrderRequestDto {
  @ApiProperty({ example: 'Rahim Uddin' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  customerName!: string;

  @ApiProperty({ example: '01712345678' })
  @IsString()
  @Matches(/^\+?[0-9]{10,15}$/, { message: 'customerPhone must be 10-15 digits, optional +' })
  customerPhone!: string;

  @ApiPropertyOptional({ example: 'Please deliver tomorrow' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @ApiProperty({ type: [OrderRequestItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => OrderRequestItemDto)
  items!: OrderRequestItemDto[];
}

export class ListOrderRequestsQueryDto {
  @ApiPropertyOptional({ enum: ['NEW', 'CONTACTED', 'CONVERTED', 'CANCELLED'] })
  @IsOptional()
  @IsIn(['NEW', 'CONTACTED', 'CONVERTED', 'CANCELLED'])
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

export class UpdateOrderRequestStatusDto {
  @ApiProperty({ enum: ['NEW', 'CONTACTED', 'CONVERTED', 'CANCELLED'] })
  @IsIn(['NEW', 'CONTACTED', 'CONVERTED', 'CANCELLED'])
  status!: 'NEW' | 'CONTACTED' | 'CONVERTED' | 'CANCELLED';
}
