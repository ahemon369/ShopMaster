/** Shared enums/constants used by both web and api. Keep runtime-dependency free. */

export const SHOP_TYPES = [
  'GENERAL',
  'GROCERY',
  'PHARMACY',
  'FASHION',
  'ELECTRONICS',
  'HARDWARE',
  'COSMETICS',
  'OTHER',
] as const;
export type ShopType = (typeof SHOP_TYPES)[number];

/** Default tenant roles seeded at provisioning (Phase 1). Tenants can edit permissions. */
export const DEFAULT_ROLES = [
  'OWNER',
  'ADMIN',
  'MANAGER',
  'CASHIER',
  'INVENTORY_OFFICER',
  'ACCOUNTANT',
  'EMPLOYEE',
  'VIEWER',
] as const;
export type DefaultRole = (typeof DEFAULT_ROLES)[number];

/**
 * Permission catalog. Format: `<resource>.<action>`.
 * The API enforces these; the web app only uses them to show/hide UI.
 */
export const PERMISSIONS = [
  'dashboard.view',
  'tenant.settings.manage',
  'user.invite',
  'user.manage',
  'role.manage',
  'branch.manage',
  'product.view',
  'product.create',
  'product.update',
  'product.delete',
  'inventory.view',
  'inventory.adjust',
  'inventory.transfer',
  'purchase.view',
  'purchase.create',
  'purchase.receive',
  'supplier.manage',
  'sale.create',
  'sale.view',
  'sale.refund',
  'sale.discount',
  'customer.view',
  'customer.manage',
  'customer.credit.collect',
  'expense.view',
  'expense.create',
  'report.sales.view',
  'report.profit.view',
  'report.export',
  'audit.view',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const DEFAULT_TIMEZONE = 'Asia/Dhaka';
export const DEFAULT_CURRENCY = 'BDT';

/**
 * Default permission grants per seeded role. OWNER/ADMIN get the full
 * catalog; tenants may edit role permissions after provisioning.
 */
export const DEFAULT_ROLE_PERMISSIONS: Record<DefaultRole, readonly Permission[]> = {
  OWNER: PERMISSIONS,
  ADMIN: PERMISSIONS,
  MANAGER: [
    'branch.manage',
    'product.view',
    'product.create',
    'product.update',
    'inventory.view',
    'inventory.adjust',
    'inventory.transfer',
    'purchase.view',
    'purchase.create',
    'purchase.receive',
    'supplier.manage',
    'sale.create',
    'sale.view',
    'sale.refund',
    'sale.discount',
    'customer.view',
    'customer.manage',
    'customer.credit.collect',
    'expense.view',
    'expense.create',
    'report.sales.view',
    'report.export',
    'audit.view',
  ],
  CASHIER: [
    'product.view',
    'inventory.view',
    'sale.create',
    'sale.view',
    'customer.view',
    'customer.manage',
    'customer.credit.collect',
  ],
  INVENTORY_OFFICER: [
    'product.view',
    'product.create',
    'product.update',
    'inventory.view',
    'inventory.adjust',
    'inventory.transfer',
    'purchase.view',
    'purchase.receive',
    'supplier.manage',
  ],
  ACCOUNTANT: [
    'product.view',
    'inventory.view',
    'purchase.view',
    'sale.view',
    'customer.view',
    'customer.credit.collect',
    'expense.view',
    'expense.create',
    'report.sales.view',
    'report.profit.view',
    'report.export',
    'audit.view',
  ],
  // Minimal role (Phase 4): can sign in and see the dashboard shell only.
  EMPLOYEE: ['dashboard.view'],
  VIEWER: [
    'product.view',
    'inventory.view',
    'purchase.view',
    'sale.view',
    'customer.view',
    'expense.view',
    'report.sales.view',
  ],
};

/** Default units seeded for every tenant at registration (Phase 2).
 * Existing tenants get them via lazy seed on first catalog access. */
export const DEFAULT_UNITS = [
  { name: 'Pieces', shortCode: 'pcs' },
  { name: 'Kilogram', shortCode: 'kg' },
  { name: 'Gram', shortCode: 'g' },
  { name: 'Litre', shortCode: 'litre' },
  { name: 'Millilitre', shortCode: 'ml' },
  { name: 'Packet', shortCode: 'packet' },
  { name: 'Dozen', shortCode: 'dozen' },
] as const;

/**
 * Human labels for roles (Phase 4). Internal codes are stable; the labels
 * are what the UI shows. SUPER_ADMIN is platform-level (User.isPlatformAdmin),
 * never a tenant role and never self-assignable via any API.
 */
export const ROLE_LABELS: Record<string, string> = {
  SUPER_ADMIN: 'Super Admin',
  OWNER: 'Business Owner',
  ADMIN: 'Admin',
  MANAGER: 'Branch Manager',
  CASHIER: 'Cashier',
  INVENTORY_OFFICER: 'Inventory Manager',
  ACCOUNTANT: 'Accountant',
  EMPLOYEE: 'Employee',
  VIEWER: 'Viewer',
};
