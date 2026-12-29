import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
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

export const SERVICE_JOB_STATUSES = [
  'RECEIVED',
  'DIAGNOSING',
  'REPAIRING',
  'READY',
  'DELIVERED',
  'CANCELLED',
] as const;
export type ServiceJobStatusInput = (typeof SERVICE_JOB_STATUSES)[number];

export const SERVICE_PAYMENT_METHODS = [
  'CASH',
  'BKASH',
  'NAGAD',
  'ROCKET',
  'CARD',
  'BANK',
] as const;
export type ServicePaymentMethod = (typeof SERVICE_PAYMENT_METHODS)[number];

const money = () => IsNumber({ maxDecimalPlaces: 2 });

export class CreateServiceJobDto {
  @ApiProperty()
  @IsString()
  branchId!: string;

  @ApiPropertyOptional({
    description: 'Linked customer (optional); name/phone snapshot either way',
  })
  @IsOptional()
  @IsString()
  customerId?: string;

  @ApiPropertyOptional({ description: 'Required when customerId is not given' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  customerName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(30)
  customerPhone?: string;

  @ApiProperty({ example: 'Smartphone' })
  @IsString()
  @MaxLength(200)
  device!: string;

  @ApiPropertyOptional({ example: 'Samsung' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  brand?: string;

  @ApiPropertyOptional({ example: 'Galaxy A56' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  model?: string;

  @ApiPropertyOptional({ description: 'IMEI / serial number' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  imeiSerial?: string;

  @ApiProperty({ example: 'Display broken, touch not working' })
  @IsString()
  @MaxLength(2000)
  problem!: string;

  @ApiPropertyOptional({ example: 'SIM tray, back cover, charger' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  accessories?: string;

  @ApiPropertyOptional({ description: 'Technician (employee id, optional)' })
  @IsOptional()
  @IsString()
  technicianId?: string;

  @ApiPropertyOptional({ example: 3500, description: 'Estimated cost (taka)' })
  @IsOptional()
  @money()
  @Min(0)
  @Max(100000000)
  estimatedCost?: number;

  @ApiPropertyOptional({
    example: 1000,
    description: 'Advance paid now (taka); recorded as a payment',
  })
  @IsOptional()
  @money()
  @Min(0)
  @Max(100000000)
  advanceAmount?: number;

  @ApiPropertyOptional({ enum: SERVICE_PAYMENT_METHODS, default: 'CASH' })
  @IsOptional()
  @IsEnum(SERVICE_PAYMENT_METHODS)
  advanceMethod?: ServicePaymentMethod;

  @ApiPropertyOptional({ description: 'Promised delivery date/time (ISO)' })
  @IsOptional()
  @IsDateString()
  promisedAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class UpdateServiceJobDto {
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
  @MaxLength(200)
  device?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  brand?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  model?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  imeiSerial?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  problem?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  accessories?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  diagnosis?: string;

  @ApiPropertyOptional({ description: 'Technician (employee id); empty string unassigns' })
  @IsOptional()
  @IsString()
  technicianId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @money()
  @Min(0)
  @Max(100000000)
  estimatedCost?: number;

  @ApiPropertyOptional({ description: 'Final bill (taka)' })
  @IsOptional()
  @money()
  @Min(0)
  @Max(100000000)
  finalCost?: number;

  @ApiPropertyOptional({ description: 'Parts cost (taka, for profit view)' })
  @IsOptional()
  @money()
  @Min(0)
  @Max(100000000)
  partsCost?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  promisedAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class UpdateServiceJobStatusDto {
  @ApiProperty({ enum: SERVICE_JOB_STATUSES })
  @IsEnum(SERVICE_JOB_STATUSES)
  status!: ServiceJobStatusInput;

  @ApiPropertyOptional({
    description: 'Final bill (taka), can be set when marking READY/DELIVERED',
  })
  @IsOptional()
  @money()
  @Min(0)
  @Max(100000000)
  finalCost?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @money()
  @Min(0)
  @Max(100000000)
  partsCost?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  diagnosis?: string;

  @ApiPropertyOptional({ description: 'Who collected the device (DELIVERED)' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  deliveredTo?: string;

  @ApiPropertyOptional({
    description: 'Collect this amount (taka) in the same step, e.g. balance on delivery',
  })
  @IsOptional()
  @money()
  @Min(0)
  @Max(100000000)
  paymentAmount?: number;

  @ApiPropertyOptional({ enum: SERVICE_PAYMENT_METHODS, default: 'CASH' })
  @IsOptional()
  @IsEnum(SERVICE_PAYMENT_METHODS)
  paymentMethod?: ServicePaymentMethod;
}

export class ServiceJobPaymentDto {
  @ApiProperty({ example: 2500, description: 'Amount collected (taka)' })
  @money()
  @Min(0.01)
  @Max(100000000)
  amount!: number;

  @ApiPropertyOptional({ enum: SERVICE_PAYMENT_METHODS, default: 'CASH' })
  @IsOptional()
  @IsEnum(SERVICE_PAYMENT_METHODS)
  method?: ServicePaymentMethod;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reference?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ListServiceJobsQueryDto {
  @ApiPropertyOptional({ enum: SERVICE_JOB_STATUSES })
  @IsOptional()
  @IsEnum(SERVICE_JOB_STATUSES)
  status?: ServiceJobStatusInput;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({ description: 'Job no / customer / phone / IMEI / device' })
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
