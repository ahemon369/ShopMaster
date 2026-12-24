import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Patch,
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
import { IsBoolean, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { CurrentUser, RequirePermissions } from '../../common/auth/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/auth/guards';
import { assertPlanLimit } from '../../common/plan-limits';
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

export class UpdateBranchDto {
  @ApiPropertyOptional({ example: 'Mirpur Branch' })
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ example: 'MIRPUR' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Z0-9_-]{2,20}$/, { message: 'code must be 2-20 chars of A-Z 0-9 _ -' })
  code?: string;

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

  @ApiPropertyOptional({ description: 'false deactivates (soft); true reactivates' })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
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
        isActive: true,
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
    await assertPlanLimit(this.prisma, user.tenantId, 'branches');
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
        isActive: true,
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
  /** Tenant-scoped fetch: another tenant's branch id is simply not found. */
  private async findBranch(user: AuthenticatedUser, branchId: string) {
    const branch = await this.prisma.tenant(user.tenantId).branch.findFirst({
      where: { id: branchId },
      select: {
        id: true,
        name: true,
        code: true,
        address: true,
        phone: true,
        isMain: true,
        isActive: true,
        deletedAt: true,
        createdAt: true,
      },
    });
    if (!branch) throw new NotFoundException('Branch not found');
    return branch;
  }

  async getOne(user: AuthenticatedUser, branchId: string) {
    const branch = await this.findBranch(user, branchId);
    if (branch.deletedAt) throw new NotFoundException('Branch not found');
    // Branch-level permission: assignment-restricted members only see theirs.
    await this.branchAccess.assertBranchAccess(user, branchId);
    return branch;
  }

  async update(user: AuthenticatedUser, branchId: string, dto: UpdateBranchDto) {
    const branch = await this.findBranch(user, branchId);
    if (dto.code && dto.code !== branch.code) {
      const clash = await this.prisma.tenant(user.tenantId).branch.findFirst({
        where: { code: dto.code },
        select: { id: true },
      });
      if (clash) throw new ConflictException(`Branch code ${dto.code} already exists`);
    }
    if (dto.isActive === false) return this.deactivate(user, branchId);
    const { count } = await this.prisma.tenant(user.tenantId).branch.updateMany({
      where: { id: branchId },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.code !== undefined ? { code: dto.code } : {}),
        ...(dto.address !== undefined ? { address: dto.address || null } : {}),
        ...(dto.phone !== undefined ? { phone: dto.phone || null } : {}),
        ...(dto.isActive === true ? { isActive: true, deletedAt: null } : {}),
      },
    });
    if (count === 0) throw new NotFoundException('Branch not found');
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'branch.update',
      entityType: 'Branch',
      entityId: branchId,
    });
    return this.findBranch(user, branchId);
  }

  /** Soft-deactivate: history preserved, branch leaves lists/POS. The main
   * branch and the last active branch can never be deactivated. */
  async deactivate(user: AuthenticatedUser, branchId: string) {
    const branch = await this.findBranch(user, branchId);
    if (branch.deletedAt) return branch;
    if (branch.isMain) {
      throw new BadRequestException('The main branch cannot be deactivated');
    }
    const activeCount = await this.prisma.tenant(user.tenantId).branch.count({
      where: { deletedAt: null },
    });
    if (activeCount <= 1) {
      throw new BadRequestException('Cannot deactivate the last active branch');
    }
    await this.prisma.tenant(user.tenantId).branch.updateMany({
      where: { id: branchId },
      data: { isActive: false, deletedAt: new Date() },
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'branch.deactivate',
      entityType: 'Branch',
      entityId: branchId,
    });
    return this.findBranch(user, branchId);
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

  @Get(':id')
  @ApiOperation({ summary: 'Get one branch (tenant + branch-assignment scoped)' })
  getOne(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.branches.getOne(user, id);
  }

  @Patch(':id')
  @RequirePermissions('branch.manage')
  @ApiOperation({ summary: 'Edit a branch; isActive=false deactivates (branch.manage)' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateBranchDto,
  ) {
    return this.branches.update(user, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('branch.manage')
  @ApiOperation({
    summary: 'Deactivate a branch (soft delete; main/last branch protected)',
  })
  deactivate(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.branches.deactivate(user, id);
  }
}

@Module({
  controllers: [BranchesController],
  providers: [BranchesService, BranchAccessService],
})
export class BranchesModule {}
