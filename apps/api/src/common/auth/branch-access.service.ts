import { ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../modules/prisma/prisma.service';
import type { AuthenticatedUser } from './auth.types';

/**
 * Branch scoping on top of RBAC: a membership with MembershipBranch rows may
 * only operate in those branches. OWNER/ADMIN, and memberships with no
 * branch rows, may operate in every branch of their tenant.
 */
@Injectable()
export class BranchAccessService {
  constructor(private readonly prisma: PrismaService) {}

  /** Branch ids the user is restricted to, or null = all tenant branches. */
  async allowedBranchIds(user: AuthenticatedUser): Promise<string[] | null> {
    if (user.role === 'OWNER' || user.role === 'ADMIN') return null;
    const rows = await this.prisma.db.membershipBranch.findMany({
      where: { membershipId: user.membershipId },
      select: { branchId: true },
    });
    if (rows.length === 0) return null;
    return rows.map((r) => r.branchId);
  }

  async assertBranchAccess(user: AuthenticatedUser, branchId: string): Promise<void> {
    const allowed = await this.allowedBranchIds(user);
    if (allowed !== null && !allowed.includes(branchId)) {
      throw new ForbiddenException('You do not have access to this branch');
    }
  }
}
