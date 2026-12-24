import { Injectable } from '@nestjs/common';
import { prisma, tenantScopedClient, type TenantScopedClient } from '@shopmaster/db';

/**
 * Database access for the API.
 * - `db` — unscoped client: ONLY for provisioning, auth lookups (by email /
 *   token hash) and platform-level queries. Never for tenant data reads.
 * - `tenant(tenantId)` — tenant-scoped client (see @shopmaster/db): use for
 *   every tenant-owned model. tenantId must come from the JWT.
 */
@Injectable()
export class PrismaService {
  readonly db = prisma;

  tenant(tenantId: string): TenantScopedClient {
    return tenantScopedClient(tenantId);
  }

  async audit(entry: {
    tenantId?: string | null;
    actorUserId?: string | null;
    action: string;
    entityType?: string;
    entityId?: string;
    metadata?: Record<string, unknown>;
    ipAddress?: string;
  }): Promise<void> {
    await prisma.auditLog.create({
      data: {
        tenantId: entry.tenantId ?? null,
        actorUserId: entry.actorUserId ?? null,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId,
        metadata: entry.metadata as never,
        ipAddress: entry.ipAddress,
      },
    });
  }
}
