/**
 * Phase 14 offline POS — shared shapes.
 *
 * Backend contract (built in parallel, coded against exactly):
 *   GET  /api/v1/pos/snapshot?branchId=  -> PosSnapshot
 *   POST /api/v1/sales/sync { deviceId, sales: [...] } -> { results: [...] }
 *
 * Nothing in this file (or anywhere in IndexedDB) ever holds an access
 * token, refresh token or password — auth stays in memory + httpOnly cookie.
 */

/** Existing create-sale payload (mirrors CreateSaleInput in lib/api.ts). */
export interface OfflineSalePayload {
  branchId: string;
  customerId?: string;
  items: {
    productId: string;
    variantId?: string;
    quantity?: number;
    quantityDecimal?: number;
    displayUnit?: string;
    serialNos?: string[];
    discountPercent?: number;
    priceType?: 'RETAIL' | 'WHOLESALE';
  }[];
  invoiceDiscountPercent?: number;
  invoiceDiscountAmount?: number;
  loyaltyPointsToRedeem?: number;
  /** Coupon verified online before queueing; server re-validates at sync. */
  couponCode?: string;
  taxRatePercent?: number;
  payments: { method: string; amount: number; reference?: string }[];
  idempotencyKey: string;
  note?: string;
}

export interface SnapshotVariant {
  id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  salePricePoisha: number;
  wholesalePricePoisha: number | null;
  stockQuantity: number | null;
  attributes: Record<string, unknown> | null;
}

export interface SnapshotProduct {
  id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  genericName: string | null;
  categoryName: string | null;
  brandName: string | null;
  unitShortCode: string;
  salePricePoisha: number;
  wholesalePricePoisha: number | null;
  stockQuantity: number | null;
  trackStock: boolean;
  sellByWeight: boolean;
  baseUnitShortCode: string | null;
  displayUnitShortCode: string | null;
  trackBatchExpiry: boolean;
  trackSerial: boolean;
  warrantyMonths: number | null;
  imageUrl: string | null;
  variants: SnapshotVariant[];
}

export interface SnapshotCustomer {
  id: string;
  name: string;
  phone: string | null;
  /** Taka string/number as sent by the API; displayed, never recomputed. */
  currentBalance: string | number;
  creditLimit: string | number | null;
  groupDiscountPercent: number | null;
}

export interface PosSnapshot {
  /** Backend delta optimisation: full snapshots carry unchanged:false. */
  unchanged?: false;
  limits?: { products: number; customers: number };
  truncated?: { products: boolean; customers: boolean };
  branchId: string;
  serverTime: string;
  snapshotVersion: string | number;
  settings: {
    taxRatePercent: number;
    invoicePrefix: string;
    currency: string;
    allowNegativeStock: boolean;
  };
  products: SnapshotProduct[];
  customers: SnapshotCustomer[];
}

export type OutboxStatus = 'PENDING' | 'SYNCING' | 'CONFLICT' | 'FAILED' | 'SYNCED' | 'DISCARDED';

export interface ConflictDetail {
  productId: string;
  productName: string;
  requested: number;
  available: number;
}

export interface OutboxEntry {
  /** Client UUID — primary key and the sync idempotency key. */
  idempotencyKey: string;
  tenantId: string;
  branchId: string;
  userId: string;
  deviceId: string;
  /** The exact create-sale payload to replay. */
  payload: OfflineSalePayload;
  /** ISO timestamp of when the cashier completed the sale on-device. */
  clientCreatedAt: string;
  status: OutboxStatus;
  attempts: number;
  lastError?: string;
  errorCode?: string;
  conflictDetails?: ConflictDetail[];
  serverSaleId?: string;
  invoiceNo?: string;
  /** Set on a replacement entry created from a conflict resolution. */
  supersedesKey?: string;
  /** Required when status becomes DISCARDED; entry is kept as an audit log. */
  discardReason?: string;
  /** Set when this entry should be force-synced (oversell) with a reason. */
  forceOversell?: boolean;
  forceReason?: string;
  createdAt: number;
  updatedAt: number;
  syncedAt?: number;
  /** Local preview total (poisha) for list display; server recomputes. */
  totalPoisha?: number;
  itemSummary: string;
}

export interface SnapshotRecord {
  /** `${tenantId}:${branchId}` */
  key: string;
  tenantId: string;
  branchId: string;
  userId: string;
  data: PosSnapshot;
  cachedAt: number;
  snapshotVersion: string | number;
}

export interface MetaRecord {
  key: string;
  value: string;
}

export type SyncResultStatus = 'SYNCED' | 'DUPLICATE' | 'CONFLICT' | 'REJECTED';

export interface SyncResult {
  idempotencyKey: string;
  status: SyncResultStatus;
  saleId?: string | null;
  invoiceNo?: string | null;
  errorCode?: string | null;
  message?: string | null;
  httpStatus?: number | null;
  conflictDetails?: ConflictDetail[];
}

/** Returned when ?since=<snapshotVersion> still matches the server. */
export interface PosSnapshotUnchanged {
  unchanged: true;
  branchId: string;
  serverTime: string;
  snapshotVersion: string | number;
  settings: PosSnapshot['settings'];
}

export interface SyncRequestSale {
  idempotencyKey: string;
  clientCreatedAt: string;
  supersedesKey?: string;
  forceOversell?: boolean;
  forceReason?: string;
  sale: OfflineSalePayload;
}
