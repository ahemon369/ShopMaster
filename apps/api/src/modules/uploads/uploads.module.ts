import { Body, Controller, Get, Module, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsIn, IsInt, IsString, Max, Min } from 'class-validator';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { CurrentUser } from '../../common/auth/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/auth/guards';
import { UPLOAD_PURPOSES, UploadsService, type UploadPurpose } from './uploads.service';

export class PresignUploadDto {
  @ApiProperty({ enum: UPLOAD_PURPOSES, example: 'product-image' })
  @IsIn(UPLOAD_PURPOSES)
  purpose!: UploadPurpose;

  @ApiProperty({ example: 'image/jpeg' })
  @IsString()
  contentType!: string;

  @ApiProperty({ example: 245760, description: 'Exact file size in bytes (signed)' })
  @IsInt()
  @Min(1)
  @Max(10 * 1024 * 1024)
  sizeBytes!: number;
}

/**
 * Presigned direct-to-R2 uploads (Phase 16). Permission is purpose-specific
 * and enforced in the service (any-of), so no single @RequirePermissions
 * fits the route; JwtAuthGuard + PermissionsGuard still run.
 */
@ApiTags('uploads')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'uploads', version: '1' })
export class UploadsController {
  constructor(private readonly uploads: UploadsService) {}

  @Get('status')
  @ApiOperation({ summary: 'Whether object storage is configured (boolean only)' })
  status() {
    return this.uploads.status();
  }

  @Post('presign')
  @ApiOperation({ summary: 'Presign a direct-to-storage PUT (5 min, tenant-prefixed key)' })
  presign(@CurrentUser() user: AuthenticatedUser, @Body() dto: PresignUploadDto) {
    return this.uploads.presign(user, dto);
  }
}

@Module({
  controllers: [UploadsController],
  providers: [UploadsService],
})
export class UploadsModule {}
