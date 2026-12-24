import {
  Body,
  ConflictException,
  Controller,
  Get,
  Injectable,
  Module,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { CurrentUser, RequirePermissions } from '../../common/auth/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/auth/guards';
import { PrismaService } from '../prisma/prisma.service';

export class CreateBranchDto {
  @ApiProperty({ example: 'Mirpur Branch' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ example: 'MIRPUR', description: 'Unique per tenant, uppercase code' })
  @IsString()
  @Matches(/^[A-Z0-9_-]{2,20}$/, { message: 'code must be 2-20 chars of A-Z 0-9 _ -' })
  code!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  address?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(20)
  phone?: string;
}

@Injectable()
export class BranchesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccess: BranchAccessService,
  ) {}

  async list(user: AuthenticatedUser) {
    const allowed = await this.branchAccess.allowedBranchIds(user);
    // Tenant-scoped client: tenantId is forced from the JWT, and branch
    // assignment further restricts non-owner/admin memberships.
    return this.prisma.tenant(user.tenantId).branch.findMany({
      where: {
        deletedAt: null,
        ...(allowed !== null ? { id: { in: allowed } } : {}),
      },
      orderBy: [{ isMain: 'desc' }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        code: true,
        address: true,
        phone: true,
        isMain: true,
        createdAt: true,
      },
    });
  }

  async create(user: AuthenticatedUser, dto: CreateBranchDto) {
    const existing = await this.prisma.tenant(user.tenantId).branch.findFirst({
      where: { code: dto.code },
      select: { id: true },
    });
    if (existing) throw new ConflictException(`Branch code ${dto.code} already exists`);
    const branch = await this.prisma.tenant(user.tenantId).branch.create({
      data: {
        tenantId: user.tenantId, // stamped/overridden by tenant-scoped client
        name: dto.name.trim(),
        code: dto.code,
        address: dto.address,
        phone: dto.phone,
      },
      select: {
        id: true,
        name: true,
        code: true,
        address: true,
        phone: true,
        isMain: true,
        createdAt: true,
      },
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'branch.create',
      entityType: 'Branch',
      entityId: branch.id,
    });
    return branch;
  }
}

@ApiTags('branches')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'branches', version: '1' })
export class BranchesController {
  constructor(private readonly branches: BranchesService) {}

  @Get()
  @ApiOperation({ summary: 'List branches of my tenant (branch-assignment scoped)' })
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.branches.list(user);
  }

  @Post()
  @RequirePermissions('branch.manage')
  @ApiOperation({ summary: 'Create a branch (requires branch.manage)' })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateBranchDto) {
    return this.branches.create(user, dto);
  }
}

@Module({
  controllers: [BranchesController],
  providers: [BranchesService, BranchAccessService],
})
export class BranchesModule {}
