import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { devTokensAllowed, loadEnv } from '@shopmaster/config';
import { ROLE_LABELS } from '@shopmaster/shared';
import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { createHash, randomBytes } from 'node:crypto';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { MailService } from '../auth/mail.service';
import { assertPlanLimit } from '../../common/plan-limits';
import { PrismaService } from '../prisma/prisma.service';

const INVITATION_TTL_MS = 7 * 24 * 3600_000;

function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

export class InviteMemberDto {
  @ApiProperty({ example: 'cashier@yourshop.example' })
  @IsEmail()
  @MaxLength(190)
  email!: string;

  @ApiProperty({ description: 'Role id from GET /roles (must belong to my tenant)' })
  @IsString()
  @MaxLength(64)
  roleId!: string;

  @ApiPropertyOptional({
    type: [String],
    description: 'Branch ids to assign on accept. Empty/omitted = all branches.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  branchIds?: string[];
}

export class UpdateMemberDto {
  @ApiPropertyOptional({ description: 'New role id from GET /roles' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  roleId?: string;

  @ApiPropertyOptional({
    type: [String],
    description: 'Replace branch assignment. Empty array = all branches.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  branchIds?: string[];

  @ApiPropertyOptional({ enum: ['ACTIVE', 'DISABLED'] })
  @IsOptional()
  @IsIn(['ACTIVE', 'DISABLED'])
  status?: 'ACTIVE' | 'DISABLED';
}

@Injectable()
export class MembersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
  ) {}

  /** Pre-Phase-4 tenants lack the EMPLOYEE role; seed it lazily (idempotent). */
  private async ensureEmployeeRole(tenantId: string): Promise<void> {
    const existing = await this.prisma.db.role.findUnique({
      where: { tenantId_slug: { tenantId, slug: 'employee' } },
    });
    if (existing) return;
    const permission = await this.prisma.db.permission.upsert({
      where: { key: 'dashboard.view' },
      update: {},
      create: { key: 'dashboard.view' },
    });
    const role = await this.prisma.db.role.create({
      data: { tenantId, name: 'EMPLOYEE', slug: 'employee', isSystem: true },
    });
    await this.prisma.db.rolePermission.create({
      data: { roleId: role.id, permissionId: permission.id },
    });
  }

  async list(user: AuthenticatedUser) {
    await this.ensureEmployeeRole(user.tenantId);
    const memberships = await this.prisma.tenant(user.tenantId).membership.findMany({
      orderBy: { createdAt: 'asc' },
      include: {
        user: { select: { id: true, email: true, fullName: true, phone: true, lastLoginAt: true } },
        role: { select: { id: true, name: true } },
        branches: {
          include: { branch: { select: { id: true, name: true, code: true } } },
        },
      },
    });
    return memberships.map((m) => ({
      membershipId: m.id,
      status: m.status,
      isActive: m.status === 'ACTIVE',
      roleId: m.role.id,
      role: m.role.name,
      roleLabel: ROLE_LABELS[m.role.name] ?? m.role.name,
      user: m.user,
      branchIds: m.branches.map((b) => b.branchId),
      branches: m.branches.map((b) => b.branch),
      createdAt: m.createdAt,
    }));
  }

  /** Tenant roles with permissions (for invite / assignment UI). */
  async listRoles(user: AuthenticatedUser) {
    await this.ensureEmployeeRole(user.tenantId);
    const roles = await this.prisma.tenant(user.tenantId).role.findMany({
      orderBy: { createdAt: 'asc' },
      include: {
        permissions: { include: { permission: { select: { key: true } } } },
        _count: { select: { memberships: true } },
      },
    });
    return roles.map((r) => ({
      id: r.id,
      name: r.name,
      slug: r.slug,
      label: ROLE_LABELS[r.name] ?? r.name,
      isSystem: r.isSystem,
      permissions: r.permissions.map((p) => p.permission.key),
      memberCount: r._count.memberships,
    }));
  }

  private async tenantRole(user: AuthenticatedUser, roleId: string) {
    const role = await this.prisma.tenant(user.tenantId).role.findFirst({
      where: { id: roleId },
      select: { id: true, name: true },
    });
    if (!role) throw new BadRequestException('Role does not belong to this business');
    return role;
  }

  private async validateBranchIds(user: AuthenticatedUser, branchIds: string[]): Promise<string[]> {
    const unique = [...new Set(branchIds)];
    if (unique.length === 0) return [];
    const found = await this.prisma.tenant(user.tenantId).branch.findMany({
      where: { id: { in: unique }, deletedAt: null },
      select: { id: true },
    });
    if (found.length !== unique.length) {
      throw new BadRequestException('One or more branches do not belong to this business');
    }
    return unique;
  }

  /**
   * Role / branch-assignment / status change with safety rails:
   * - target + role + branches must belong to the caller's tenant (JWT);
   * - only an OWNER may grant OWNER;
   * - the last active OWNER cannot be demoted or disabled;
   * - you cannot change your own role or disable yourself.
   */
  async updateMember(user: AuthenticatedUser, membershipId: string, dto: UpdateMemberDto) {
    const target = await this.prisma.tenant(user.tenantId).membership.findFirst({
      where: { id: membershipId },
      include: { role: { select: { id: true, name: true } } },
    });
    if (!target) throw new NotFoundException('Member not found');

    const isSelf = target.id === user.membershipId;
    if (isSelf && dto.roleId && dto.roleId !== target.roleId) {
      throw new ForbiddenException('You cannot change your own role');
    }
    if (isSelf && dto.status === 'DISABLED') {
      throw new ForbiddenException('You cannot disable yourself');
    }

    let newRole: { id: string; name: string } | null = null;
    if (dto.roleId) {
      newRole = await this.tenantRole(user, dto.roleId);
      if (newRole.name === 'OWNER' && user.role !== 'OWNER') {
        throw new ForbiddenException('Only a Business Owner can grant the Owner role');
      }
    }

    const losingOwner =
      target.role.name === 'OWNER' &&
      target.status === 'ACTIVE' &&
      ((newRole !== null && newRole.name !== 'OWNER') || dto.status === 'DISABLED');
    if (losingOwner) {
      const ownerRole = await this.prisma.tenant(user.tenantId).role.findFirst({
        where: { name: 'OWNER' },
        select: { id: true },
      });
      const activeOwners = ownerRole
        ? await this.prisma.tenant(user.tenantId).membership.count({
            where: { roleId: ownerRole.id, status: 'ACTIVE' },
          })
        : 0;
      if (activeOwners <= 1) {
        throw new ConflictException('Cannot demote or disable the last Business Owner');
      }
    }

    const branchIds =
      dto.branchIds !== undefined ? await this.validateBranchIds(user, dto.branchIds) : undefined;

    await this.prisma.db.$transaction(async (tx) => {
      await tx.membership.update({
        where: { id: target.id },
        data: {
          ...(newRole ? { roleId: newRole.id } : {}),
          ...(dto.status ? { status: dto.status } : {}),
        },
      });
      if (branchIds !== undefined) {
        await tx.membershipBranch.deleteMany({ where: { membershipId: target.id } });
        if (branchIds.length) {
          await tx.membershipBranch.createMany({
            data: branchIds.map((branchId) => ({ membershipId: target.id, branchId })),
          });
        }
      }
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'member.update',
      entityType: 'Membership',
      entityId: target.id,
      metadata: { role: newRole?.name, status: dto.status, branchIds },
    });
    const members = await this.list(user);
    return members.find((m) => m.membershipId === target.id);
  }

  // -------------------------------------------------------------- invitations
  /**
   * Invite an employee by email. Resend semantics: a new invite for the same
   * tenant+email revokes the previous pending one, so only the newest link
   * works. Raw token goes by email; dev response field outside production.
   */
  async invite(user: AuthenticatedUser, dto: InviteMemberDto, ipAddress?: string) {
    await assertPlanLimit(this.prisma, user.tenantId, 'users');
    const email = dto.email.trim().toLowerCase();
    const role = await this.tenantRole(user, dto.roleId);
    if (role.name === 'OWNER' && user.role !== 'OWNER') {
      throw new ForbiddenException('Only a Business Owner can invite another Owner');
    }
    const branchIds = await this.validateBranchIds(user, dto.branchIds ?? []);

    const existingMember = await this.prisma.db.membership.findFirst({
      where: { tenantId: user.tenantId, status: 'ACTIVE', user: { email } },
      select: { id: true },
    });
    if (existingMember) {
      throw new ConflictException('That email is already a member of this business');
    }

    const rawToken = randomBytes(32).toString('base64url');
    const invitation = await this.prisma.db.$transaction(async (tx) => {
      await tx.invitation.updateMany({
        where: { tenantId: user.tenantId, email, status: 'PENDING' },
        data: { status: 'REVOKED' },
      });
      return tx.invitation.create({
        data: {
          tenantId: user.tenantId,
          email,
          roleId: role.id,
          branchIds,
          tokenHash: hashToken(rawToken),
          invitedByMembershipId: user.membershipId,
          expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
        },
      });
    });

    const tenant = await this.prisma.db.tenant.findUnique({
      where: { id: user.tenantId },
      select: { name: true },
    });
    await this.mail.sendAuthEmail({
      to: email,
      subject: `You are invited to join ${tenant?.name ?? 'a shop'} on ShopMaster`,
      intro:
        `You have been invited to join ${tenant?.name ?? 'a shop'} as ` +
        `${ROLE_LABELS[role.name] ?? role.name}. Accept the invitation (link valid 7 days):`,
      link: this.mail.invitationLink(rawToken),
      type: 'member.invitation',
      tenantId: user.tenantId,
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'member.invitation_created',
      entityType: 'Invitation',
      entityId: invitation.id,
      metadata: { email, role: role.name, branchIds },
      ipAddress,
    });

    return {
      id: invitation.id,
      email,
      roleId: role.id,
      role: role.name,
      roleLabel: ROLE_LABELS[role.name] ?? role.name,
      branchIds,
      status: invitation.status,
      expiresAt: invitation.expiresAt,
      ...(devTokensAllowed(loadEnv()) ? { devInvitationToken: rawToken } : {}),
    };
  }

  async listInvitations(user: AuthenticatedUser) {
    // Lazily expire stale pending invitations.
    await this.prisma.tenant(user.tenantId).invitation.updateMany({
      where: { status: 'PENDING', expiresAt: { lt: new Date() } },
      data: { status: 'EXPIRED' },
    });
    const rows = await this.prisma.tenant(user.tenantId).invitation.findMany({
      where: { status: 'PENDING' },
      orderBy: { createdAt: 'desc' },
      include: { role: { select: { id: true, name: true } } },
    });
    return rows.map((r) => ({
      id: r.id,
      email: r.email,
      roleId: r.role.id,
      role: r.role.name,
      roleLabel: ROLE_LABELS[r.role.name] ?? r.role.name,
      branchIds: Array.isArray(r.branchIds) ? r.branchIds : [],
      status: r.status,
      expiresAt: r.expiresAt,
      createdAt: r.createdAt,
    }));
  }

  async revokeInvitation(user: AuthenticatedUser, invitationId: string, ipAddress?: string) {
    const { count } = await this.prisma.tenant(user.tenantId).invitation.updateMany({
      where: { id: invitationId, status: 'PENDING' },
      data: { status: 'REVOKED' },
    });
    if (count === 0) throw new NotFoundException('Pending invitation not found');
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'member.invitation_revoked',
      entityType: 'Invitation',
      entityId: invitationId,
      ipAddress,
    });
    return { ok: true };
  }
}
