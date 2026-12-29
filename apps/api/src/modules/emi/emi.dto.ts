import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/**
 * Bank/card EMI register (Step 10). Plans are created only inside the
 * POS sale transaction; this module lists them and records the bank's
 * settlement to the shop. No bank API is involved anywhere.
 */
export class ListEmiPlansQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({ enum: ['PENDING', 'RECEIVED', 'CANCELLED'] })
  @IsOptional()
  @IsEnum(['PENDING', 'RECEIVED', 'CANCELLED'])
  settlementStatus?: 'PENDING' | 'RECEIVED' | 'CANCELLED';

  @ApiPropertyOptional({ description: 'Search EMI no / bank / customer / phone / invoice no' })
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

  @ApiPropertyOptional({ default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize = 50;
}

export class EmiSettlementDto {
  @ApiProperty({
    enum: ['RECEIVED', 'PENDING'],
    description:
      'RECEIVED = bank settled (records a BANK Payment IN); PENDING = undo a received settlement (records the reversal)',
  })
  @IsEnum(['RECEIVED', 'PENDING'])
  action!: 'RECEIVED' | 'PENDING';

  @ApiPropertyOptional({
    example: 49000,
    description: 'Actual settled amount in taka; defaults to the expected settlement',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100000000)
  amount?: number;

  @ApiPropertyOptional({ description: 'Bank settlement reference / batch no' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  reference?: string;

  @ApiPropertyOptional({ description: 'Tracked bank account the settlement landed in' })
  @IsOptional()
  @IsString()
  bankAccountId?: string;
}
