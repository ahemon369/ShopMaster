import {
  DEFAULT_BUSINESS_SETTINGS,
  normalizeCurrency,
  sanitizeEmiBanks,
  type BusinessSettings,
} from '@shopmaster/shared';
import type { PrismaClient } from '@shopmaster/db';

/** Tenant.settings JSON merged over the shared defaults (Phase 5/8). */
export function mergedBusinessSettings(raw: unknown): BusinessSettings {
  const stored = (raw && typeof raw === 'object' ? raw : {}) as Partial<BusinessSettings>;
  return {
    ...DEFAULT_BUSINESS_SETTINGS,
    ...stored,
    currency: normalizeCurrency(stored.currency),
    crNo: typeof stored.crNo === 'string' ? stored.crNo : '',
    emiBanks: sanitizeEmiBanks(stored.emiBanks),
  };
}

/**
 * Phase 8 negative-stock policy: default false. When false, adjustments,
 * stock-out, transfers and POS sales that would drive a (location, product,
 * variant) balance below zero are rejected with 422 and write nothing.
 */
export async function allowNegativeStock(db: PrismaClient, tenantId: string): Promise<boolean> {
  const tenant = await db.tenant.findUnique({
    where: { id: tenantId },
    select: { settings: true },
  });
  return mergedBusinessSettings(tenant?.settings).allowNegativeStock === true;
}
