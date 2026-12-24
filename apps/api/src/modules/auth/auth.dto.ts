import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { BUSINESS_CATEGORY_CODES, SHOP_TYPES, type BusinessCategoryCode } from '@shopmaster/shared';
import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export class RegisterDto {
  @ApiProperty({ example: 'Rahim General Store' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  shopName!: string;

  @ApiPropertyOptional({
    enum: BUSINESS_CATEGORY_CODES,
    example: 'GROCERY',
    description: 'Canonical business category (Phase 5). Preferred over legacy shopType.',
  })
  @IsOptional()
  @IsIn(BUSINESS_CATEGORY_CODES)
  businessTypeCode?: BusinessCategoryCode;

  @ApiPropertyOptional({
    enum: SHOP_TYPES,
    example: 'GROCERY',
    description: 'Legacy shop type (Phase 1). Ignored when businessTypeCode is sent.',
  })
  @IsOptional()
  @IsIn(SHOP_TYPES)
  shopType?: (typeof SHOP_TYPES)[number];

  @ApiProperty({ example: 'Abdur Rahim' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  ownerName!: string;

  @ApiProperty({ example: 'owner@rahimstore.example' })
  @IsEmail()
  @MaxLength(190)
  email!: string;

  @ApiPropertyOptional({ example: '+8801712345678' })
  @IsOptional()
  @IsString()
  @Matches(/^\+?[0-9]{10,15}$/, { message: 'phone must be 10-15 digits, optional +' })
  phone?: string;

  @ApiProperty({ example: 'a-strong-password', minLength: 8 })
  @IsString()
  @MinLength(8)
  @MaxLength(72) // bcrypt truncates beyond 72 bytes; cap honestly
  password!: string;

  @ApiPropertyOptional({ example: 'Main Branch' })
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  branchName?: string;
}

export class LoginDto {
  @ApiProperty({ example: 'owner@rahimstore.example' })
  @IsEmail()
  email!: string;

  @ApiProperty({ example: 'a-strong-password' })
  @IsString()
  @MinLength(1)
  @MaxLength(72) // bcrypt truncates beyond 72 bytes; cap honestly
  password!: string;
}

export class ForgotPasswordDto {
  @ApiProperty({ example: 'owner@rahimstore.example' })
  @IsEmail()
  @MaxLength(190)
  email!: string;
}

export class ResetPasswordDto {
  @ApiProperty({ description: 'Raw token from the reset email link' })
  @IsString()
  @MinLength(10)
  @MaxLength(256)
  token!: string;

  @ApiProperty({ example: 'a-new-strong-password', minLength: 8 })
  @IsString()
  @MinLength(8)
  @MaxLength(72)
  newPassword!: string;
}

export class VerifyEmailDto {
  @ApiProperty({ description: 'Raw token from the verification email link' })
  @IsString()
  @MinLength(10)
  @MaxLength(256)
  token!: string;
}

export class ResendVerificationDto {
  @ApiProperty({ example: 'owner@rahimstore.example' })
  @IsEmail()
  @MaxLength(190)
  email!: string;
}

export class SwitchBusinessDto {
  @ApiProperty({
    description:
      'Tenant/business id to switch into. NEVER trusted: the server verifies ' +
      'an ACTIVE membership for the caller before issuing a token for it.',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  tenantId!: string;
}

export class AcceptInvitationDto {
  @ApiProperty({ description: 'Raw invitation token from the email link' })
  @IsString()
  @MinLength(10)
  @MaxLength(256)
  token!: string;

  @ApiPropertyOptional({ description: 'Your name (required when creating a new account)' })
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({
    description:
      'New account: choose a password. Existing account (not signed in): ' +
      'your current password, to prove the invitation email is yours.',
  })
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(72) // bcrypt truncates beyond 72 bytes; cap honestly
  password?: string;

  @ApiPropertyOptional({ example: '+8801712345678' })
  @IsOptional()
  @IsString()
  @Matches(/^\+?[0-9]{10,15}$/, { message: 'phone must be 10-15 digits, optional +' })
  phone?: string;
}
