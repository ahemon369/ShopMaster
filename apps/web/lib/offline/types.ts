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
  /** Salesperson earning commission; server validates + snapshots at sync. */
  salespersonEmployeeId?: string | null;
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
  payments: { method: string; amount: number; reference?: string; giftCardCode?: string }[];
  /** Exchange/trade-in captured online; server applies it at sync like any sale. */
  exchanges?: {
    name: string;
    brand?: string;
    model?: string;
    imeiSerial?: string;
    condition?: string;
    exchangeValue: number;
    addToStock?: boolean;
    productId?: string;
    resalePrice?: number;
  }[];
  /** Home delivery captured online; server creates the Delivery at sync. */
  delivery?: {
    charge: number;
    customerName?: string;
    customerPhone?: string;
    address: string;
    area?: string;
    city?: string;
    riderEmployeeId?: string;
    riderName?: string;
    riderPhone?: string;
    scheduledAt?: string;
    timeSlot?: string;
    note?: string;
  };
  /** Bank EMI captured online; terms re-verified from Settings at sync. */
  emi?: {
    bankName: string;
    tenureMonths: number;
    amount: number;
    cardReference?: string;
    note?: string;
  };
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
  priceTier?: 'RETAIL' | 'WHOLESALE';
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

export interface OfflineReturnPayload {
  saleId?: string;
  invoiceNo?: string;
  items: {
    saleItemId?: string;
    productId?: string;
    variantId?: string;
    quantity: number;
    productName?: string;
  }[];
  refundMethod?: string;
  reason?: string;
  bankAccountId?: string;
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
  kind?: 'SALE' | 'RETURN';
  /** The exact create-sale payload to replay (kind SALE). */
  payload: OfflineSalePayload;
  /** Return payload (kind RETURN); payload stays a minimal stub. */
  returnPayload?: OfflineReturnPayload;
  serverReturnId?: string;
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
  kind?: 'SALE' | 'RETURN';
  returnId?: string | null;
  refundAmount?: string | null;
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

export interface SyncRequestReturn {
  idempotencyKey: string;
  clientCreatedAt: string;
  supersedesKey?: string;
  return: OfflineReturnPayload;
}
