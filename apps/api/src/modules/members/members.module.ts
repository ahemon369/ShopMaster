import {
  Body,
  Controller,
  Delete,
  Get,
  Module,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { CurrentUser, RequirePermissions } from '../../common/auth/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/auth/guards';
import { AuthModule } from '../auth/auth.module';
import {
  CreateRoleDto,
  InviteMemberDto,
  MembersService,
  UpdateMemberDto,
  UpdateRoleDto,
} from './members.service';

@ApiTags('members')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'members', version: '1' })
export class MembersController {
  constructor(private readonly members: MembersService) {}

  @Get()
  @RequirePermissions('user.manage')
  @ApiOperation({ summary: 'List members of my business (requires user.manage)' })
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.members.list(user);
  }

  @Patch(':membershipId')
  @RequirePermissions('user.manage')
  @ApiOperation({
    summary: 'Change a member role / branch assignment / status (user.manage)',
    description:
      'Last-Owner demotion/disable is blocked; only an Owner can grant Owner; ' +
      'you cannot change your own role or disable yourself.',
  })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('membershipId') membershipId: string,
    @Body() dto: UpdateMemberDto,
  ) {
    return this.members.updateMember(user, membershipId, dto);
  }

  @Post('invitations')
  @RequirePermissions('user.manage')
  @ApiOperation({
    summary: 'Invite an employee by email with role + branches (user.manage)',
    description:
      'Token link valid 7 days; re-inviting the same email revokes the previous ' +
      'pending invite. Only an Owner can invite an Owner.',
  })
  invite(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: InviteMemberDto,
    @Req() req: Request,
  ) {
    return this.members.invite(user, dto, req.ip);
  }

  @Get('invitations')
  @RequirePermissions('user.manage')
  @ApiOperation({ summary: 'List pending invitations (user.manage)' })
  listInvitations(@CurrentUser() user: AuthenticatedUser) {
    return this.members.listInvitations(user);
  }

  @Delete('invitations/:id')
  @RequirePermissions('user.manage')
  @ApiOperation({ summary: 'Revoke a pending invitation (user.manage)' })
  revokeInvitation(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Req() req: Request,
  ) {
    return this.members.revokeInvitation(user, id, req.ip);
  }
}

@ApiTags('roles')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'roles', version: '1' })
export class RolesController {
  constructor(private readonly members: MembersService) {}

  @Get()
  @RequirePermissions('user.manage')
  @ApiOperation({ summary: 'List my business roles + permissions (requires user.manage)' })
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.members.listRoles(user);
  }

  @Post()
  @RequirePermissions('role.manage')
  @ApiOperation({
    summary: 'Create a custom role (role.manage; cannot grant permissions you do not hold)',
  })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateRoleDto) {
    return this.members.createRole(user, dto);
  }

  @Patch(':id')
  @RequirePermissions('role.manage')
  @ApiOperation({ summary: 'Edit a custom role name/permissions (system roles are read-only)' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateRoleDto,
  ) {
    return this.members.updateRole(user, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('role.manage')
  @ApiOperation({ summary: 'Delete an unassigned custom role' })
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.members.deleteRole(user, id);
  }
}

@Module({
  imports: [AuthModule],
  controllers: [MembersController, RolesController],
  providers: [MembersService],
})
export class MembersModule {}
