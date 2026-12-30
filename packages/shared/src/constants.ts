/** Shared enums/constants used by both web and api. Keep runtime-dependency free. */
import type { EmiBankConfig } from './emi';
import type { BusinessCurrency } from './money';
import { DEFAULT_LOYALTY_CATEGORY_RATES, type LoyaltyCategoryKey } from './loyalty';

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
  'purchase.return',
  'purchase.pay',
  'supplier.manage',
  'sale.create',
  'sale.view',
  'sale.refund',
  'sale.void',
  'sale.discount',
  'customer.view',
  'customer.manage',
  'customer.credit.collect',
  // Phase 10 — accounting / CRM / employees.
  'customer.group.manage',
  'expense.view',
  'expense.create',
  'expense.manage',
  'income.manage',
  'accounting.view',
  'bank.manage',
  'employee.view',
  'employee.manage',
  'attendance.manage',
  'salary.manage',
  'report.view',
  'report.sales.view',
  'report.profit.view',
  'report.export',
  'audit.view',
  // Phase 11 — restaurant module.
  'restaurant.view',
  'restaurant.manage',
  'restaurant.order',
  'restaurant.kitchen',
  'restaurant.bill',
  // Repair / service job cards.
  'service.view',
  'service.manage',
  'service.pay',
  // Public online catalog order-request inbox.
  'catalog.view',
  'catalog.manage',
  // Gift cards + customer wallet (stored value).
  'giftcard.view',
  'giftcard.manage',
  'wallet.view',
  'wallet.manage',
  // Delivery management + COD collection/settlement.
  'delivery.view',
  'delivery.manage',
  'delivery.collect',
  // Bank/card EMI plans + settlement tracking (record-keeping only).
  'emi.view',
  'emi.manage',
  // Home Rent plan: properties/units/tenants/leases/rent collection.
  'rental.view',
  'rental.manage',
  'rental.collect',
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
    'dashboard.view',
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
    'purchase.return',
    'purchase.pay',
    'supplier.manage',
    'sale.create',
    'sale.view',
    'sale.refund',
    'sale.void',
    'sale.discount',
    'customer.view',
    'customer.manage',
    'customer.credit.collect',
    'customer.group.manage',
    'expense.view',
    'expense.create',
    'expense.manage',
    'income.manage',
    'employee.view',
    'attendance.manage',
    'report.view',
    'report.sales.view',
    'report.export',
    'audit.view',
    'restaurant.view',
    'restaurant.manage',
    'restaurant.order',
    'restaurant.kitchen',
    'restaurant.bill',
    'service.view',
    'service.manage',
    'service.pay',
    'catalog.view',
    'catalog.manage',
    'giftcard.view',
    'giftcard.manage',
    'wallet.view',
    'wallet.manage',
    'delivery.view',
    'delivery.manage',
    'delivery.collect',
    'emi.view',
    'emi.manage',
    'rental.view',
    'rental.manage',
    'rental.collect',
  ],
  CASHIER: [
    'dashboard.view',
    'product.view',
    'inventory.view',
    'sale.create',
    'sale.view',
    'sale.discount',
    'customer.view',
    'customer.manage',
    'customer.credit.collect',
    'restaurant.view',
    'restaurant.order',
    'restaurant.bill',
    'service.view',
    'service.manage',
    'service.pay',
    'catalog.view',
    'catalog.manage',
    'giftcard.view',
    'giftcard.manage',
    'wallet.view',
    'wallet.manage',
    'delivery.view',
    'delivery.manage',
    'delivery.collect',
    'emi.view',
    'rental.view',
    'rental.collect',
  ],
  INVENTORY_OFFICER: [
    'dashboard.view',
    'product.view',
    'product.create',
    'product.update',
    'inventory.view',
    'inventory.adjust',
    'inventory.transfer',
    'purchase.view',
    'purchase.receive',
    'purchase.return',
    'supplier.manage',
    'service.view',
    'service.manage',
    'delivery.view',
    'delivery.manage',
  ],
  ACCOUNTANT: [
    'dashboard.view',
    'product.view',
    'inventory.view',
    'purchase.view',
    'purchase.pay',
    'supplier.manage',
    'sale.view',
    'customer.view',
    'customer.credit.collect',
    'customer.group.manage',
    'expense.view',
    'expense.create',
    'expense.manage',
    'income.manage',
    'accounting.view',
    'bank.manage',
    'employee.view',
    'salary.manage',
    'report.view',
    'report.sales.view',
    'report.profit.view',
    'report.export',
    'audit.view',
    'service.view',
    'service.pay',
    'giftcard.view',
    'wallet.view',
    'delivery.view',
    'delivery.collect',
    'emi.view',
    'emi.manage',
    'rental.view',
    'rental.manage',
    'rental.collect',
  ],
  // Minimal role (Phase 4): can sign in and see the dashboard shell only.
  EMPLOYEE: [
    'dashboard.view',
    'restaurant.view',
    'restaurant.kitchen',
    'restaurant.order',
    'service.view',
    'catalog.view',
    'delivery.view',
    'emi.view',
    'rental.view',
  ],
  VIEWER: [
    'dashboard.view',
    'product.view',
    'inventory.view',
    'purchase.view',
    'sale.view',
    'customer.view',
    'expense.view',
    'report.view',
    'report.sales.view',
    'service.view',
    'catalog.view',
    'delivery.view',
    'emi.view',
    'rental.view',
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

/**
 * Business categories (Phase 5) — the canonical 12 verticals offered in
 * onboarding. Seeded into the platform BusinessType table (code = unique key);
 * Tenant.businessTypeId references it. Legacy Tenant.shopType enum is kept in
 * sync via LEGACY_SHOP_TYPE_BY_CATEGORY for Phase 1 API compatibility.
 */
export const BUSINESS_CATEGORIES = [
  {
    code: 'GROCERY',
    name: 'Grocery',
    description: 'Grocery / mudi dokan and daily essentials',
    featureFlags: { weightUnits: true, baki: true },
  },
  {
    code: 'PHARMACY',
    name: 'Pharmacy',
    description: 'Medicine shop with batch/expiry tracking',
    featureFlags: { batchExpiry: true },
  },
  {
    code: 'CLOTHING',
    name: 'Clothing',
    description: 'Clothing and fashion retail',
    featureFlags: { variants: true },
  },
  {
    code: 'ELECTRONICS',
    name: 'Electronics',
    description: 'Electronics and appliances',
    featureFlags: { serialTracking: true, warranty: true },
  },
  {
    code: 'COSMETICS',
    name: 'Cosmetics',
    description: 'Cosmetics and personal care',
    featureFlags: { variants: true, batchExpiry: true },
  },
  {
    code: 'RESTAURANT',
    name: 'Restaurant',
    description: 'Restaurant / food business',
    featureFlags: { tables: true, kitchenOrders: true },
  },
  {
    code: 'MOBILE_SHOP',
    name: 'Mobile Shop',
    description: 'Mobile phones and accessories',
    featureFlags: { serialTracking: true, warranty: true, imei: true },
  },
  {
    code: 'SUPER_SHOP',
    name: 'Super Shop',
    description: 'Supermarket / super shop',
    featureFlags: { weightUnits: true, barcodePos: true },
  },
  {
    code: 'HARDWARE',
    name: 'Hardware',
    description: 'Hardware and construction materials',
    featureFlags: { weightUnits: true },
  },
  {
    code: 'BOOK_SHOP',
    name: 'Book Shop',
    description: 'Books and stationery',
    featureFlags: { isbn: true },
  },
  {
    code: 'HOME_RENT',
    name: 'Home Rent',
    description: 'House/flat rent management for owners',
    featureFlags: { homeRent: true },
  },
  { code: 'OTHER', name: 'Other', description: 'Any other business type', featureFlags: {} },
] as const;
export type BusinessCategoryCode = (typeof BUSINESS_CATEGORIES)[number]['code'];
export const BUSINESS_CATEGORY_CODES = BUSINESS_CATEGORIES.map(
  (c) => c.code,
) as readonly BusinessCategoryCode[];

/** Canonical category -> legacy ShopType enum value stored on Tenant.shopType. */
export const LEGACY_SHOP_TYPE_BY_CATEGORY: Record<BusinessCategoryCode, ShopType> = {
  GROCERY: 'GROCERY',
  PHARMACY: 'PHARMACY',
  CLOTHING: 'FASHION',
  ELECTRONICS: 'ELECTRONICS',
  COSMETICS: 'COSMETICS',
  RESTAURANT: 'GENERAL',
  MOBILE_SHOP: 'ELECTRONICS',
  SUPER_SHOP: 'GENERAL',
  HARDWARE: 'HARDWARE',
  BOOK_SHOP: 'GENERAL',
  HOME_RENT: 'OTHER',
  OTHER: 'OTHER',
};

/** Legacy ShopType enum -> canonical category (for old registration payloads). */
export const CATEGORY_BY_LEGACY_SHOP_TYPE: Record<ShopType, BusinessCategoryCode> = {
  GENERAL: 'OTHER',
  GROCERY: 'GROCERY',
  PHARMACY: 'PHARMACY',
  FASHION: 'CLOTHING',
  ELECTRONICS: 'ELECTRONICS',
  HARDWARE: 'HARDWARE',
  COSMETICS: 'COSMETICS',
  OTHER: 'OTHER',
};

/** Default business settings (Phase 5); stored merged on Tenant.settings. */
export const DEFAULT_BUSINESS_SETTINGS = {
  // BDT default (BD shops); QAR only changes rental/settings display.
  currency: 'BDT' as BusinessCurrency,
  // Qatar company Commercial Registration no. (contract header/footer);
  // empty for BD businesses. Company phone/email live on Tenant columns.
  crNo: '',
  timezone: 'Asia/Dhaka',
  invoicePrefix: 'INV',
  // Phase 9: purchase order number prefix (PO-000001).
  purchasePrefix: 'PO',
  taxRatePercent: 0,
  receiptFooter: '',
  lowStockAlerts: true,
  // Phase 8: when false (default) stock can never go below zero —
  // adjustments, stock-out, transfers and POS sales are rejected instead.
  allowNegativeStock: false,
  // Phase 10: cash in hand before the first recorded cash movement (taka).
  // Cashbook running balance and the financial summary start from this.
  cashOpeningBalance: 0,
  // Phase 11: per-feature overrides over category defaults; expired
  // pharmacy batches cannot be sold unless explicitly allowed.
  features: {},
  allowExpiredSale: false,
  // Loyalty points: category-wise points per ৳1,000 net paid purchase;
  // 1 redeemed point = 100 poisha (1 taka). loyaltyEarnPer100Taka deprecated.
  loyaltyEnabled: true,
  loyaltyEarnPer100Taka: 1,
  loyaltyPointValuePoisha: 100,
  loyaltyCategoryRates: { ...DEFAULT_LOYALTY_CATEGORY_RATES },
  // Owner daily summary email (yesterday's sales/profit/due, 08:00 Dhaka).
  dailySummaryEmail: true,
  // Home Rent: auto-create current month rent invoices (default on).
  autoGenerateRent: true,
  // Home Rent late fee (Step 8): flat amount wins over percent;
  // both 0 = off (default, no surprise charges). Grace days after
  // the due date before the one-time fee lands.
  lateFeePercent: 0,
  lateFeeFlatAmount: 0,
  lateFeeGraceDays: 5,
  // Bank/card EMI (Step 10): record-keeping only, no bank API. Banks are
  // owner-configured (name/tenures/rate/fee/MDR); empty = POS shows a
  // configure hint. emiMinAmount is the eligibility floor in taka.
  emiEnabled: true,
  emiMinAmount: 5000,
  emiBanks: [] as EmiBankConfig[],
};
export interface BusinessSettings {
  currency: BusinessCurrency;
  crNo: string;
  timezone: string;
  invoicePrefix: string;
  purchasePrefix: string;
  taxRatePercent: number;
  receiptFooter: string;
  lowStockAlerts: boolean;
  allowNegativeStock: boolean;
  cashOpeningBalance: number;
  features: Record<string, boolean>;
  allowExpiredSale: boolean;
  loyaltyEnabled: boolean;
  loyaltyEarnPer100Taka: number;
  loyaltyPointValuePoisha: number;
  loyaltyCategoryRates: Record<LoyaltyCategoryKey, number>;
  dailySummaryEmail: boolean;
  autoGenerateRent: boolean;
  lateFeePercent: number;
  lateFeeFlatAmount: number;
  lateFeeGraceDays: number;
  emiEnabled: boolean;
  emiMinAmount: number;
  emiBanks: EmiBankConfig[];
}

/** Default expense categories seeded per tenant (Phase 10); lazily seeded
 * for pre-Phase-10 tenants on first accounting access. */
export const DEFAULT_EXPENSE_CATEGORIES = [
  'Rent',
  'Salary',
  'Utility',
  'Transport',
  'Marketing',
  'Maintenance',
  'Other',
] as const;
