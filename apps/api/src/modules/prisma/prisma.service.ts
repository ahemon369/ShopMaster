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
        // Phase 15: defense-in-depth — secrets must never land in audit
        // metadata even if a caller passes them by mistake.
        metadata: redactSecrets(entry.metadata) as never,
        ipAddress: entry.ipAddress,
      },
    });
  }
}

const SECRET_KEY = /pass(word)?|token|secret|authorization|cookie|api[-_]?key|credential/i;

/** Recursively strip secret-looking keys before persisting audit metadata. */
export function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY.test(k) ? '[redacted]' : redactSecrets(v);
    }
    return out;
  }
  return value;
}
