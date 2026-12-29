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

/** Real-money methods for issue/top-up/refund (never CREDIT/stored value). */
export const STORED_VALUE_MONEY_METHODS = [
  'CASH',
  'BKASH',
  'NAGAD',
  'ROCKET',
  'CARD',
  'BANK',
] as const;
export type StoredValueMoneyMethod = (typeof STORED_VALUE_MONEY_METHODS)[number];

const money = () => IsNumber({ maxDecimalPlaces: 2 });

export class IssueGiftCardDto {
  @ApiPropertyOptional({ description: 'Branch where the card is sold (cash attribution)' })
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({ description: 'Optional buyer/recipient customer link' })
  @IsOptional()
  @IsString()
  customerId?: string;

  @ApiProperty({ example: 1000, description: 'Card value in taka, collected now' })
  @money()
  @Min(0.01)
  @Max(100000000)
  amount!: number;

  @ApiPropertyOptional({ enum: STORED_VALUE_MONEY_METHODS, default: 'CASH' })
  @IsOptional()
  @IsEnum(STORED_VALUE_MONEY_METHODS)
  method?: StoredValueMoneyMethod;

  @ApiPropertyOptional({ description: 'bKash/Nagad TrxID, card slip, bank reference…' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  reference?: string;

  @ApiPropertyOptional({ description: 'Tracked bank account to credit; method must be BANK' })
  @IsOptional()
  @IsString()
  bankAccountId?: string;

  @ApiPropertyOptional({ example: 'Rahim Uddin' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  issuedToName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(30)
  issuedToPhone?: string;

  @ApiPropertyOptional({ description: 'Expiry date/time (ISO); omit = no expiry' })
  @IsOptional()
  @IsDateString()
  expiresAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ListGiftCardsQueryDto {
  @ApiPropertyOptional({ enum: ['ACTIVE', 'REDEEMED', 'EXPIRED', 'VOID'] })
  @IsOptional()
  @IsEnum(['ACTIVE', 'REDEEMED', 'EXPIRED', 'VOID'])
  status?: 'ACTIVE' | 'REDEEMED' | 'EXPIRED' | 'VOID';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({ description: 'Search last-4 / recipient name / phone' })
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

export class LookupGiftCardDto {
  @ApiProperty({ example: 'GC-ABCD-EFGH', description: 'Full gift-card code (POS check)' })
  @IsString()
  @MaxLength(40)
  code!: string;
}

export class VoidGiftCardDto {
  @ApiPropertyOptional({
    enum: STORED_VALUE_MONEY_METHODS,
    default: 'CASH',
    description: 'How the remaining balance is refunded',
  })
  @IsOptional()
  @IsEnum(STORED_VALUE_MONEY_METHODS)
  method?: StoredValueMoneyMethod;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  reference?: string;

  @ApiPropertyOptional({ description: 'Tracked bank account to debit; method must be BANK' })
  @IsOptional()
  @IsString()
  bankAccountId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class WalletTopUpDto {
  @ApiProperty({ example: 500, description: 'Top-up amount in taka, collected now' })
  @money()
  @Min(0.01)
  @Max(100000000)
  amount!: number;

  @ApiPropertyOptional({ enum: STORED_VALUE_MONEY_METHODS, default: 'CASH' })
  @IsOptional()
  @IsEnum(STORED_VALUE_MONEY_METHODS)
  method?: StoredValueMoneyMethod;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  reference?: string;

  @ApiPropertyOptional({ description: 'Tracked bank account to credit; method must be BANK' })
  @IsOptional()
  @IsString()
  bankAccountId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class WalletRefundDto {
  @ApiProperty({ example: 500, description: 'Amount paid back out of the wallet (taka)' })
  @money()
  @Min(0.01)
  @Max(100000000)
  amount!: number;

  @ApiPropertyOptional({ enum: STORED_VALUE_MONEY_METHODS, default: 'CASH' })
  @IsOptional()
  @IsEnum(STORED_VALUE_MONEY_METHODS)
  method?: StoredValueMoneyMethod;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  reference?: string;

  @ApiPropertyOptional({ description: 'Tracked bank account to debit; method must be BANK' })
  @IsOptional()
  @IsString()
  bankAccountId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
