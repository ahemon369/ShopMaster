import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { SHOP_TYPES } from '@shopmaster/shared';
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

  @ApiProperty({ enum: SHOP_TYPES, example: 'GROCERY' })
  @IsIn(SHOP_TYPES)
  shopType!: (typeof SHOP_TYPES)[number];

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
  @MaxLength(128)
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
  @MaxLength(128)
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
  @MaxLength(128)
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
