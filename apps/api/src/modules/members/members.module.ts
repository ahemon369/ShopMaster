import { Controller, Get, Injectable, Module, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { CurrentUser, RequirePermissions } from '../../common/auth/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/auth/guards';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class MembersService {
  constructor(private readonly prisma: PrismaService) {}

  async list(user: AuthenticatedUser) {
    const memberships = await this.prisma.tenant(user.tenantId).membership.findMany({
      orderBy: { createdAt: 'asc' },
      include: {
        user: { select: { id: true, email: true, fullName: true, phone: true, lastLoginAt: true } },
        role: { select: { name: true } },
        branches: { select: { branchId: true } },
      },
    });
    return memberships.map((m) => ({
      membershipId: m.id,
      status: m.status,
      role: m.role.name,
      user: m.user,
      branchIds: m.branches.map((b) => b.branchId),
      createdAt: m.createdAt,
    }));
  }
}

@ApiTags('members')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'members', version: '1' })
export class MembersController {
  constructor(private readonly members: MembersService) {}

  @Get()
  @RequirePermissions('user.manage')
  @ApiOperation({ summary: 'List members of my tenant (requires user.manage)' })
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.members.list(user);
  }
}

@Module({
  controllers: [MembersController],
  providers: [MembersService],
})
export class MembersModule {}
