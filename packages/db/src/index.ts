import { PrismaClient } from '@prisma/client';

export * from '@prisma/client';

/**
 * Single PrismaClient per process. The tenant-scoping client extension and
 * PostgreSQL RLS session handling are added in Phase 1 (see
 * docs/IMPLEMENTATION_PLAN.md §4) — until then this client must not be used
 * for tenant data access outside provisioning/tests.
 */
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma: PrismaClient =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
  });

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}
