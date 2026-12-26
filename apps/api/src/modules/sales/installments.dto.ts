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
import { PAYMENT_METHODS, type PaymentMethodInput } from './sales.dto';

export class CreateInstallmentPlanDto {
  @ApiProperty({ description: 'Sale with outstanding due to put on kisti' })
  @IsString()
  saleId!: string;

  @ApiProperty({ example: 6, description: 'Number of monthly installments (1-60)' })
  @IsInt()
  @Min(1)
  @Max(60)
  months!: number;

  @ApiProperty({
    example: '2027-01-27',
    description: 'First installment due date (YYYY-MM-DD, Dhaka)',
  })
  @IsString()
  startDate!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class PayInstallmentDto {
  @ApiProperty({ example: 5000, description: 'Taka paid now (allocates oldest installment first)' })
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

  @ApiPropertyOptional({ description: 'Bank account to credit; method must be BANK' })
  @IsOptional()
  @IsString()
  bankAccountId?: string;
}

export class ListInstallmentsQueryDto {
  @ApiPropertyOptional({ enum: ['ACTIVE', 'COMPLETED', 'CANCELLED', 'OVERDUE'] })
  @IsOptional()
  @IsEnum(['ACTIVE', 'COMPLETED', 'CANCELLED', 'OVERDUE'])
  status?: 'ACTIVE' | 'COMPLETED' | 'CANCELLED' | 'OVERDUE';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({ description: 'Invoice no / customer name / phone search' })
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

  @ApiPropertyOptional({ default: 50, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize = 50;
}

export class EligibleSalesQueryDto {
  @ApiPropertyOptional({ description: 'Invoice no / customer name / phone search' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  search?: string;
}
