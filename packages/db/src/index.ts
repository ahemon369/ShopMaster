import { PrismaClient } from '@prisma/client';

export * from '@prisma/client';

/**
 * Single PrismaClient per process.
 *
 * Tenant isolation (Phase 1): application code must access tenant-owned
 * models through `tenantScopedClient(tenantId)`, where tenantId comes ONLY
 * from the verified JWT — never from client input. The extension force-
 * injects `tenantId` into where/data for tenant-owned models, so a missing
 * filter in a service cannot leak another tenant's rows.
 *
 * TODO(phase-1.5/RLS): PostgreSQL Row-Level Security as defense-in-depth is
 * deferred — it needs a non-owner DB role + `SET LOCAL app.tenant_id` per
 * transaction, which interacts with Neon pooling (transaction-mode pooler
 * required) and would break local dev until roles are provisioned in every
 * environment. Tracked in docs/IMPLEMENTATION_PLAN.md §4; isolation is
 * covered meanwhile by this extension + merge-blocking cross-tenant tests.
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

/** Models carrying a tenantId column. Add every new tenant-owned model here. */
export const TENANT_OWNED_MODELS = [
  'Role',
  'Membership',
  'Branch',
  'RefreshToken',
  'AuditLog',
  'Category',
  'Unit',
  'Product',
  'BranchStock',
  'StockMovement',
  // Phase 3 — complete domain schema. Platform-level models (BusinessType,
  // SubscriptionPlan, Permission, User, Tenant) intentionally excluded.
  'Brand',
  'ProductVariant',
  'Warehouse',
  'WarehouseStock',
  'Customer',
  'Supplier',
  'Sale',
  'SaleItem',
  'Purchase',
  'PurchaseItem',
  'Payment',
  'Expense',
  'Employee',
  'Subscription',
  'Invoice',
  'Notification',
  // Phase 5
  'Invitation',
  // Phase 7
  'TenantCounter',
  'SaleReturn',
  // Phase 8
  'StockTransfer',
  'StockTransferItem',
  // Phase 9
  'PurchaseReturn',
  // Phase 10 — accounting / CRM / employees
  'ExpenseCategory',
  'IncomeEntry',
  'BankAccount',
  'CustomerGroup',
  'Attendance',
  'SalaryPayment',
  // Phase 11 — specialized modules
  'StockBatch',
  'SerialUnit',
  'RestaurantTable',
  'RestaurantOrder',
  'RestaurantOrderItem',
  // Phase 12
  'BillingPayment',
  // Phase 13
  'NotificationPreference',
  // Warranty claim tracking
  'WarrantyClaim',
  // POS coupons
  'Coupon',
  // Restaurant split billing + reservations
  'RestaurantBillSplitShare',
  'RestaurantReservation',
  // Baki due reminders
  'DueReminderLog',
  // Day closing / cash reconciliation
  'DayClosing',
  // Quotation / estimate
  'Quotation',
  'QuotationItem',
  // Installment (kisti) plans
  'InstallmentPlan',
  'InstallmentSchedule',
  // Delivery challans
  'DeliveryChallan',
  'DeliveryChallanItem',
  // Season/Eid offers + broadcast
  'OfferCampaign',
  'OfferSendLog',
  // Repair / service job cards
  'ServiceJob',
  // Exchange / trade-in
  'SaleExchange',
  // Public online catalog order requests
  'OrderRequest',
  'OrderRequestItem',
  // Staff commission payouts
  'CommissionPayout',
  // Gift cards + customer wallet
  'GiftCard',
  'GiftCardEntry',
  'WalletEntry',
  // Delivery management
  'Delivery',
  // Bank/card EMI plans
  'EmiPlan',
  // Home Rent plan
  'RentalProperty',
  'RentalUnit',
  'RentalTenant',
  'RentalLease',
  'RentInvoice',
  'RentCharge',
  'RentalMaintenance',
  'RentalDocument',
  'RentCheque',
  'RentalDepositTransaction',
  'RentalPortalToken',
  'RentalReminderLog',
] as const;

const WHERE_OPERATIONS = new Set([
  'findMany',
  'findFirst',
  'findFirstOrThrow',
  'count',
  'aggregate',
  'groupBy',
  'updateMany',
  'deleteMany',
]);

/**
 * Returns a Prisma client extension that scopes every operation on
 * tenant-owned models to `tenantId`:
 * - reads/writes with a `where` get `tenantId` merged in (overriding any
 *   caller-supplied value),
 * - `create`/`createMany`/`upsert` get `tenantId` stamped into `data`,
 * - `findUnique`/`update`/`delete` by bare id are rejected for tenant
 *   models — use findFirst/updateMany with the scoped where instead, so an
 *   id from another tenant can never be addressed directly.
 */
export function tenantScopedClient(tenantId: string) {
  if (!tenantId) throw new Error('tenantScopedClient requires a tenantId');
  return prisma.$extends({
    name: 'tenant-scope',
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          if (!(TENANT_OWNED_MODELS as readonly string[]).includes(model)) {
            return query(args);
          }
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const a: Record<string, any> = (args ?? {}) as Record<string, any>;
          if (WHERE_OPERATIONS.has(operation)) {
            a.where = { ...(a.where ?? {}), tenantId };
            // A row must never be moved between tenants via update data.
            if (operation === 'updateMany' && a.data && typeof a.data === 'object') {
              delete a.data.tenantId;
            }
          } else if (operation === 'create') {
            a.data = { ...(a.data ?? {}), tenantId };
          } else if (operation === 'createMany' || operation === 'createManyAndReturn') {
            const rows = Array.isArray(a.data) ? a.data : [a.data];
            a.data = rows.map((row: Record<string, unknown>) => ({ ...row, tenantId }));
          } else if (operation === 'upsert') {
            a.where = { ...(a.where ?? {}), tenantId };
            a.create = { ...(a.create ?? {}), tenantId };
            if (a.update && typeof a.update === 'object') delete a.update.tenantId;
          } else {
            // Phase 15 audit: deny-by-default. findUnique/update/delete by
            // bare id and any future/unknown operation (updateManyAndReturn,
            // raw variants, ...) must not pass through unscoped.
            throw new Error(
              `${model}.${operation} is not allowed on tenant-owned models; ` +
                'use a tenant-scoped findFirst/updateMany/deleteMany instead.',
            );
          }
          return query(a as typeof args);
        },
      },
    },
  });
}

export type TenantScopedClient = ReturnType<typeof tenantScopedClient>;

export * from './notifications';
export * from './daily-summary';
export * from './rent-invoices';
