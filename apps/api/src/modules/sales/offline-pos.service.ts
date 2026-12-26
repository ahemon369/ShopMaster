import { BadRequestException, HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { toBaseQuantity } from '@shopmaster/shared';
import { plainToInstance } from 'class-transformer';
import { validate, type ValidationError } from 'class-validator';
import { createHash } from 'node:crypto';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { mergedBusinessSettings } from '../../common/business-settings';
import { poishaOf } from '../../common/money';
import { PrismaService } from '../prisma/prisma.service';
import { CreateReturnDto, CreateSaleDto, type PosSnapshotQueryDto, type SyncSalesDto } from './sales.dto';
import { SalesService, hashReturnPayload, hashSalePayload } from './sales.service';

/**
 * Phase 14 offline POS backend.
 *
 * Snapshot (GET /pos/snapshot): everything a device needs to sell offline
 * at one branch — active products with branch stock (product-level row for
 * the product, variant rows for variants; variant stock never inflates the
 * product quantity), active customers with baki balance / credit limit /
 * group discount, and the POS-relevant business settings. Caps: 10,000
 * products / 5,000 customers (name order); `truncated` flags say when a
 * cap cut the list so the client can warn instead of silently missing
 * items. Prices are integer poisha; wholesale is RESOLVED (variant
 * wholesale ?? product wholesale ?? resolved retail) so the device never
 * re-implements the fallback chain. stockQuantity is null when the product
 * does not track stock (same convention as GET /pos/products).
 *
 * snapshotVersion / `since`: an optimistic change token, NOT a content
 * hash. It hashes row counts + max(updatedAt) (+ a few sums) of every
 * table that feeds the snapshot, the branch stock aggregate, and the
 * snapshot settings. The version is computed BEFORE the rows are fetched,
 * so a change racing the fetch can only make the stamped version older
 * than the data (next poll refreshes), never newer (stale cache believed
 * current). When the client sends ?since=<version> and it matches, the
 * response is { unchanged: true, branchId, serverTime, snapshotVersion,
 * settings } with no products/customers. Any mismatch returns the full
 * snapshot with unchanged: false. Known limit: two edits inside the same
 * millisecond that also keep counts/sums identical could theoretically
 * collide; the next change of any kind then forces a refresh.
 *
 * Sync (POST /sales/sync): replays offline sales sequentially, each in its
 * own transaction through the SAME SalesService.create path as online POS
 * (server pricing, stock deduction + ledger, invoice sequence, credit
 * limits, idempotency). One bad entry never blocks the others: every item
 * gets a result { idempotencyKey, status, saleId, invoiceNo, errorCode,
 * message, httpStatus, conflictDetails } with status one of
 * SYNCED | DUPLICATE | CONFLICT | REJECTED.
 * - DUPLICATE: idempotency key already synced with the identical payload;
 *   returns the original saleId/invoiceNo, stock untouched. Checked before
 *   the timestamp window and force-oversell permission so a late retry of
 *   an already-accepted sale still resolves as DUPLICATE.
 * - Same key, different payload: REJECTED, errorCode
 *   IDEMPOTENCY_PAYLOAD_MISMATCH, httpStatus 409.
 * - clientCreatedAt > 5 min in the future or > 30 days old: REJECTED
 *   (TIMESTAMP_IN_FUTURE / TIMESTAMP_TOO_OLD). Otherwise it becomes the
 *   sale's soldAt + clientCreatedAt; deviceId/supersedesKey are stored on
 *   the Sale row.
 * - Insufficient stock: CONFLICT with structured conflictDetails
 *   [{ productId, productName, requested, available }] for EVERY short
 *   line (re-read after rollback); no sale is created. The client can
 *   edit quantities and resubmit as a new key with supersedesKey set, or
 *   force it (below).
 * - forceOversell: bypasses the negative-stock block (incl. batch
 *   shortfall; expired lots and serial validation still apply). It is a
 *   manager-class action: role OWNER/ADMIN/MANAGER **and** the
 *   sale.discount permission — discount alone is not enough because the
 *   default CASHIER role also holds sale.discount. forceReason is
 *   required. Violations are per-item REJECTED
 *   (FORCE_OVERSELL_FORBIDDEN / FORCE_REASON_REQUIRED). A forced sale is
 *   audit-logged in its own transaction (sale.offline_sync.force).
 * - Validation / customer / credit-limit / branch / permission errors:
 *   REJECTED with the online error's message + mapped errorCode.
 * - Auth + subscription guards are identical to POST /sales: the global
 *   SubscriptionGuard blocks the WHOLE batch with 402 when the
 *   subscription is expired/cancelled (writes are read-only then), exactly
 *   like an online sale; the device keeps its outbox and retries after
 *   renewal. Snapshot is a GET, so it stays available read-only.
 * - Every outcome is audit-logged: sale.offline_sync (SYNCED/DUPLICATE),
 *   sale.offline_sync.conflict, sale.offline_sync.rejected, plus
 *   sale.offline_sync.force inside a forced sale's transaction.
 */

export const SNAPSHOT_PRODUCT_CAP = 10_000;
export const SNAPSHOT_CUSTOMER_CAP = 5_000;
export const SYNC_MAX_BATCH = 50;
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;
const MAX_OFFLINE_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const FORCE_OVERSELL_ROLES = new Set(['OWNER', 'ADMIN', 'MANAGER']);

export interface SyncConflictDetail {
  productId: string;
  productName: string;
  requested: number;
  available: number;
}

export interface SyncSaleResult {
  kind?: 'SALE' | 'RETURN';
  returnId?: string | null;
  refundAmount?: string | null;
  idempotencyKey: string | null;
  status: 'SYNCED' | 'DUPLICATE' | 'CONFLICT' | 'REJECTED';
  saleId: string | null;
  invoiceNo: string | null;
  errorCode: string | null;
  message: string | null;
  httpStatus: number | null;
  conflictDetails: SyncConflictDetail[];
}

function flattenValidationErrors(errors: ValidationError[], prefix = ''): string[] {
  const out: string[] = [];
  for (const error of errors) {
    const path = prefix ? `${prefix}.${error.property}` : error.property;
    for (const message of Object.values(error.constraints ?? {})) out.push(`${path}: ${message}`);
    if (error.children?.length) out.push(...flattenValidationErrors(error.children, path));
  }
  return out;
}

@Injectable()
export class OfflinePosService {
  private readonly logger = new Logger(OfflinePosService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccess: BranchAccessService,
    private readonly sales: SalesService,
  ) {}

  private tenant(user: AuthenticatedUser) {
    return this.prisma.tenant(user.tenantId);
  }

  // ---------------------------------------------------------------- snapshot

  async snapshot(user: AuthenticatedUser, query: PosSnapshotQueryDto) {
    await this.branchAccess.assertBranchAccess(user, query.branchId);
    const db = this.tenant(user);
    const branch = await db.branch.findFirst({
      where: { id: query.branchId, deletedAt: null },
      select: { id: true },
    });
    if (!branch) throw new NotFoundException('Branch not found');

    const tenant = await this.prisma.db.tenant.findUnique({
      where: { id: user.tenantId },
      select: { settings: true },
    });
    if (!tenant) throw new NotFoundException('Business not found');
    const merged = mergedBusinessSettings(tenant.settings);
    const settings = {
      taxRatePercent: merged.taxRatePercent,
      invoicePrefix: merged.invoicePrefix,
      currency: merged.currency,
      allowNegativeStock: merged.allowNegativeStock === true,
    };

    // Version FIRST (see header): aggregates over everything that feeds
    // the snapshot, all tenant-scoped, stock scoped to this branch.
    const activeProduct = { isActive: true, deletedAt: null } as const;
    const activeCustomer = { isActive: true, deletedAt: null } as const;
    const [
      productsAgg,
      variantsAgg,
      customersAgg,
      groupsAgg,
      categoriesAgg,
      brandsAgg,
      unitsAgg,
      stockAgg,
    ] = await Promise.all([
      db.product.aggregate({
        where: activeProduct,
        _count: { _all: true },
        _max: { updatedAt: true },
        _sum: { salePricePoisha: true },
      }),
      db.productVariant.aggregate({
        where: activeProduct,
        _count: { _all: true },
        _max: { updatedAt: true },
      }),
      db.customer.aggregate({
        where: activeCustomer,
        _count: { _all: true },
        _max: { updatedAt: true },
        _sum: { currentBalance: true },
      }),
      db.customerGroup.aggregate({ _count: { _all: true }, _max: { updatedAt: true } }),
      db.category.aggregate({ _count: { _all: true }, _max: { updatedAt: true } }),
      db.brand.aggregate({ _count: { _all: true }, _max: { updatedAt: true } }),
      db.unit.aggregate({ _count: { _all: true }, _max: { updatedAt: true } }),
      db.branchStock.aggregate({
        where: { branchId: query.branchId },
        _count: { _all: true },
        _max: { updatedAt: true },
        _sum: { quantity: true },
      }),
    ]);
    const aggPart = (agg: {
      _count: { _all: number };
      _max: { updatedAt: Date | null };
      _sum?: Record<string, unknown>;
    }) => [
      agg._count._all,
      agg._max.updatedAt?.toISOString() ?? null,
      ...Object.values(agg._sum ?? {}).map((v) => (v == null ? null : String(v))),
    ];
    const snapshotVersion =
      'v1.' +
      createHash('sha256')
        .update(
          JSON.stringify({
            branchId: query.branchId,
            settings,
            products: aggPart(productsAgg),
            variants: aggPart(variantsAgg),
            customers: aggPart(customersAgg),
            groups: aggPart(groupsAgg),
            categories: aggPart(categoriesAgg),
            brands: aggPart(brandsAgg),
            units: aggPart(unitsAgg),
            stock: aggPart(stockAgg),
          }),
        )
        .digest('hex')
        .slice(0, 32);

    const serverTime = new Date().toISOString();
    if (query.since && query.since === snapshotVersion) {
      return {
        unchanged: true,
        branchId: query.branchId,
        serverTime,
        snapshotVersion,
        settings,
      };
    }

    const [products, customers, stocks] = await Promise.all([
      db.product.findMany({
        where: activeProduct,
        orderBy: { name: 'asc' },
        take: SNAPSHOT_PRODUCT_CAP,
        select: {
          id: true,
          name: true,
          sku: true,
          barcode: true,
          genericName: true,
          salePricePoisha: true,
          wholesalePricePoisha: true,
          trackStock: true,
          sellByWeight: true,
          baseUnitCode: true,
          displayUnitCode: true,
          trackBatchExpiry: true,
          trackSerial: true,
          warrantyMonths: true,
          imageUrl: true,
          unit: { select: { shortCode: true } },
          category: { select: { name: true } },
          brand: { select: { name: true } },
          variants: {
            where: { isActive: true, deletedAt: null },
            orderBy: { name: 'asc' },
            select: {
              id: true,
              name: true,
              sku: true,
              barcode: true,
              attributes: true,
              salePricePoisha: true,
              salePrice: true,
              wholesalePricePoisha: true,
              wholesalePrice: true,
            },
          },
        },
      }),
      db.customer.findMany({
        where: activeCustomer,
        orderBy: { name: 'asc' },
        take: SNAPSHOT_CUSTOMER_CAP,
        select: {
          id: true,
          name: true,
          phone: true,
          currentBalance: true,
          creditLimit: true,
          priceTier: true,
          discountPercent: true,
          group: { select: { discountPercent: true, isActive: true } },
        },
      }),
      db.branchStock.findMany({
        where: { branchId: query.branchId },
        select: { productId: true, variantId: true, quantity: true },
      }),
    ]);
    // Stock identity is (product, variant): null variant = product-level.
    const qty = new Map(stocks.map((s) => [`${s.productId}|${s.variantId ?? ''}`, s.quantity]));

    return {
      unchanged: false,
      branchId: query.branchId,
      serverTime,
      snapshotVersion,
      settings,
      limits: { products: SNAPSHOT_PRODUCT_CAP, customers: SNAPSHOT_CUSTOMER_CAP },
      truncated: {
        products: productsAgg._count._all > products.length,
        customers: customersAgg._count._all > customers.length,
      },
      products: products.map((p) => ({
        id: p.id,
        name: p.name,
        sku: p.sku,
        barcode: p.barcode,
        genericName: p.genericName,
        categoryName: p.category?.name ?? null,
        brandName: p.brand?.name ?? null,
        unitShortCode: p.unit.shortCode,
        salePricePoisha: p.salePricePoisha,
        wholesalePricePoisha: p.wholesalePricePoisha ?? p.salePricePoisha,
        stockQuantity: p.trackStock ? (qty.get(`${p.id}|`) ?? 0) : null,
        trackStock: p.trackStock,
        sellByWeight: p.sellByWeight,
        baseUnitShortCode: p.baseUnitCode,
        displayUnitShortCode: p.displayUnitCode,
        trackBatchExpiry: p.trackBatchExpiry,
        trackSerial: p.trackSerial,
        warrantyMonths: p.warrantyMonths,
        imageUrl: p.imageUrl,
        variants: p.variants.map((v) => {
          const salePricePoisha =
            v.salePricePoisha ?? (v.salePrice != null ? poishaOf(v.salePrice) : p.salePricePoisha);
          const wholesalePricePoisha =
            v.wholesalePricePoisha ??
            (v.wholesalePrice != null ? poishaOf(v.wholesalePrice) : null) ??
            p.wholesalePricePoisha ??
            salePricePoisha;
          return {
            id: v.id,
            name: v.name,
            sku: v.sku,
            barcode: v.barcode,
            salePricePoisha,
            wholesalePricePoisha,
            stockQuantity: p.trackStock ? (qty.get(`${p.id}|${v.id}`) ?? 0) : null,
            attributes: v.attributes ?? null,
          };
        }),
      })),
      customers: customers.map((c) => ({
        id: c.id,
        name: c.name,
        phone: c.phone,
        currentBalance: Number(c.currentBalance ?? 0).toFixed(2),
        creditLimit: Number(c.creditLimit ?? 0).toFixed(2),
        groupDiscountPercent: Math.max(
          Number(c.discountPercent ?? 0),
          c.group?.isActive ? Number(c.group.discountPercent ?? 0) : 0,
        ),
        priceTier: c.priceTier ?? 'RETAIL',
      })),
    };
  }

  // -------------------------------------------------------------------- sync

  async sync(user: AuthenticatedUser, dto: SyncSalesDto) {
    if (!(dto.sales?.length) && !(dto.returns?.length)) {
      throw new BadRequestException('Sync batch must contain at least one sale or return');
    }
    const results: SyncSaleResult[] = [];
    // Sequential on purpose: later entries must see stock/invoice effects
    // of earlier ones, exactly as the device captured them in order.
    // Sales first so a return captured after its sale can resolve.
    for (const item of dto.sales ?? []) {
      results.push(await this.syncOne(user, dto.deviceId, item));
    }
    for (const item of dto.returns ?? []) {
      results.push(await this.syncReturnOne(user, dto.deviceId, item));
    }
    const count = (status: SyncSaleResult['status']) =>
      results.filter((r) => r.status === status).length;
    return {
      deviceId: dto.deviceId,
      serverTime: new Date().toISOString(),
      summary: {
        synced: count('SYNCED'),
        duplicate: count('DUPLICATE'),
        conflict: count('CONFLICT'),
        rejected: count('REJECTED'),
      },
      results,
    };
  }

  private async syncOne(
    user: AuthenticatedUser,
    deviceId: string,
    item: NonNullable<SyncSalesDto['sales']>[number],
  ): Promise<SyncSaleResult> {
    const base: SyncSaleResult = {
      idempotencyKey: typeof item?.idempotencyKey === 'string' ? item.idempotencyKey : null,
      status: 'REJECTED',
      saleId: null,
      invoiceNo: null,
      errorCode: null,
      message: null,
      httpStatus: null,
      conflictDetails: [],
    };
    const reject = (errorCode: string, message: string, httpStatus: number): SyncSaleResult => ({
      ...base,
      status: 'REJECTED',
      errorCode,
      message,
      httpStatus,
    });

    let result: SyncSaleResult;
    const captured: { clientCreatedAt: Date | null } = { clientCreatedAt: null };
    try {
      result = await this.syncOneInner(user, deviceId, item, base, reject, (d) => {
        captured.clientCreatedAt = d;
      });
    } catch (error) {
      // Last-resort isolation: an unexpected failure rejects this item
      // only; the rest of the batch still processes.
      this.logger.error(
        `Offline sync item ${base.idempotencyKey ?? '(no key)'} failed unexpectedly`,
        error instanceof Error ? error.stack : String(error),
      );
      result = reject('INTERNAL_ERROR', 'Internal error while syncing this sale', 500);
    }

    // Audit every outcome (best-effort: a synced sale must not be reported
    // as failed because its outcome audit row could not be written; the
    // sale.create / sale.offline_sync.force rows are already transactional).
    const action =
      result.status === 'CONFLICT'
        ? 'sale.offline_sync.conflict'
        : result.status === 'REJECTED'
          ? 'sale.offline_sync.rejected'
          : 'sale.offline_sync';
    try {
      await this.prisma.audit({
        tenantId: user.tenantId,
        actorUserId: user.userId,
        action,
        entityType: 'Sale',
        entityId: result.saleId ?? undefined,
        metadata: {
          outcome: result.status,
          deviceId,
          idempotencyKey: result.idempotencyKey,
          clientCreatedAt: captured.clientCreatedAt?.toISOString() ?? null,
          supersedesKey: typeof item?.supersedesKey === 'string' ? item.supersedesKey : null,
          forceOversell: item?.forceOversell === true,
          invoiceNo: result.invoiceNo,
          errorCode: result.errorCode,
          message: result.message,
          conflictDetails: result.conflictDetails,
          actorRole: user.role,
        },
      });
    } catch (error) {
      this.logger.error(
        `Offline sync audit (${action}) failed for ${result.idempotencyKey ?? '(no key)'}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
    return result;
  }

  private async syncOneInner(
    user: AuthenticatedUser,
    deviceId: string,
    item: NonNullable<SyncSalesDto['sales']>[number],
    base: SyncSaleResult,
    reject: (errorCode: string, message: string, httpStatus: number) => SyncSaleResult,
    onClientCreatedAt: (d: Date) => void,
  ): Promise<SyncSaleResult> {
    // ---- Per-item structural validation (batch never 400s for one item) ----
    const key = item?.idempotencyKey;
    if (typeof key !== 'string' || key.trim().length < 8 || key.length > 128) {
      return reject('VALIDATION_ERROR', 'idempotencyKey is required (8-128 characters)', 400);
    }
    const idempotencyKey = key.trim();
    base.idempotencyKey = idempotencyKey;

    if (typeof item.clientCreatedAt !== 'string' || !item.clientCreatedAt.trim()) {
      return reject('VALIDATION_ERROR', 'clientCreatedAt (ISO timestamp) is required', 400);
    }
    const clientCreatedAt = new Date(item.clientCreatedAt);
    if (Number.isNaN(clientCreatedAt.getTime())) {
      return reject('VALIDATION_ERROR', 'clientCreatedAt must be a valid ISO timestamp', 400);
    }
    onClientCreatedAt(clientCreatedAt);

    if (
      item.supersedesKey !== undefined &&
      item.supersedesKey !== null &&
      (typeof item.supersedesKey !== 'string' ||
        item.supersedesKey.trim().length < 8 ||
        item.supersedesKey.length > 128)
    ) {
      return reject('VALIDATION_ERROR', 'supersedesKey must be 8-128 characters when sent', 400);
    }
    const supersedesKey =
      typeof item.supersedesKey === 'string' && item.supersedesKey.trim()
        ? item.supersedesKey.trim()
        : undefined;
    if (supersedesKey && supersedesKey === idempotencyKey) {
      return reject('VALIDATION_ERROR', 'supersedesKey must differ from idempotencyKey', 400);
    }
    if (item.forceOversell !== undefined && typeof item.forceOversell !== 'boolean') {
      return reject('VALIDATION_ERROR', 'forceOversell must be a boolean', 400);
    }
    if (
      item.forceReason !== undefined &&
      item.forceReason !== null &&
      (typeof item.forceReason !== 'string' || item.forceReason.length > 500)
    ) {
      return reject(
        'VALIDATION_ERROR',
        'forceReason must be a string of at most 500 characters',
        400,
      );
    }
    const forceOversell = item.forceOversell === true;
    const forceReason =
      typeof item.forceReason === 'string' && item.forceReason.trim()
        ? item.forceReason.trim()
        : undefined;

    if (!item.sale || typeof item.sale !== 'object' || Array.isArray(item.sale)) {
      return reject('VALIDATION_ERROR', 'sale payload is required', 400);
    }
    const saleDto = plainToInstance(CreateSaleDto, item.sale);
    const validationErrors = await validate(saleDto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    if (validationErrors.length > 0) {
      return reject('VALIDATION_ERROR', flattenValidationErrors(validationErrors).join('; '), 400);
    }
    if (saleDto.idempotencyKey && saleDto.idempotencyKey.trim() !== idempotencyKey) {
      return reject(
        'VALIDATION_ERROR',
        'sale.idempotencyKey must equal the outer idempotencyKey',
        400,
      );
    }
    saleDto.idempotencyKey = idempotencyKey;

    // ---- Duplicate / payload-mismatch before window + force checks ----
    const existing = await this.tenant(user).sale.findFirst({
      where: { idempotencyKey },
      select: { id: true, invoiceNo: true, idempotencyPayloadHash: true },
    });
    if (existing) {
      if (
        existing.idempotencyPayloadHash &&
        existing.idempotencyPayloadHash !== hashSalePayload(saleDto)
      ) {
        return reject(
          'IDEMPOTENCY_PAYLOAD_MISMATCH',
          'Idempotency key already used with a different payload',
          409,
        );
      }
      return {
        ...base,
        status: 'DUPLICATE',
        saleId: existing.id,
        invoiceNo: existing.invoiceNo,
        message: 'Already synced; original sale returned',
      };
    }

    // ---- Timestamp window ----
    const now = Date.now();
    if (clientCreatedAt.getTime() > now + MAX_FUTURE_SKEW_MS) {
      return reject(
        'TIMESTAMP_IN_FUTURE',
        'clientCreatedAt is more than 5 minutes in the future; check the device clock',
        422,
      );
    }
    if (clientCreatedAt.getTime() < now - MAX_OFFLINE_AGE_MS) {
      return reject(
        'TIMESTAMP_TOO_OLD',
        'clientCreatedAt is more than 30 days old; offline sales must sync within 30 days',
        422,
      );
    }

    // ---- Forced oversell gate (manager-class, reason required) ----
    if (forceOversell) {
      if (!FORCE_OVERSELL_ROLES.has(user.role) || !user.permissions.includes('sale.discount')) {
        return reject(
          'FORCE_OVERSELL_FORBIDDEN',
          'Forcing an oversell requires a manager/owner role with sale.discount permission',
          403,
        );
      }
      if (!forceReason) {
        return reject(
          'FORCE_REASON_REQUIRED',
          'forceReason is required when forceOversell is true',
          400,
        );
      }
    }

    // ---- Replay through the online create path ----
    try {
      const { sale, replayed } = await this.sales.create(user, saleDto, idempotencyKey, {
        soldAt: clientCreatedAt,
        allowOversellOverride: forceOversell,
        offlineMeta: {
          deviceId,
          clientCreatedAt,
          supersedesKey,
          forceOversell,
          forceReason,
        },
      });
      return {
        ...base,
        status: replayed ? 'DUPLICATE' : 'SYNCED',
        saleId: sale.id,
        invoiceNo: sale.invoiceNo,
        message: replayed ? 'Already synced; original sale returned' : null,
      };
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
      const status = error.getStatus();
      const body = error.getResponse();
      const record = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
      const message =
        typeof body === 'string'
          ? body
          : typeof record.message === 'string'
            ? record.message
            : error.message;
      const details =
        record.details && typeof record.details === 'object'
          ? (record.details as Record<string, unknown>)
          : null;

      const isStockConflict =
        details?.code === 'INSUFFICIENT_STOCK' ||
        /^Insufficient (batch )?stock/.test(message) ||
        /^Only expired stock/.test(message);
      if (status === 422 && isStockConflict) {
        const conflictDetails = await this.conflictDetails(user, saleDto, details);
        return {
          ...base,
          status: 'CONFLICT',
          errorCode: 'INSUFFICIENT_STOCK',
          message,
          httpStatus: 422,
          conflictDetails,
        };
      }
      if (status === 409 && /Idempotency key already used/.test(message)) {
        return reject('IDEMPOTENCY_PAYLOAD_MISMATCH', message, 409);
      }
      const errorCode =
        typeof details?.code === 'string'
          ? details.code
          : typeof record.error === 'string'
            ? record.error.toUpperCase().replace(/\s+/g, '_')
            : ((
                {
                  400: 'VALIDATION_ERROR',
                  401: 'UNAUTHORIZED',
                  403: 'FORBIDDEN',
                  404: 'NOT_FOUND',
                  409: 'CONFLICT',
                  422: 'UNPROCESSABLE_ENTITY',
                } as Record<number, string>
              )[status] ?? 'ERROR');
      return reject(errorCode, message, status);
    }
  }


  private async syncReturnOne(
    user: AuthenticatedUser,
    deviceId: string,
    item: NonNullable<SyncSalesDto['returns']>[number],
  ): Promise<SyncSaleResult> {
    const base: SyncSaleResult = {
      kind: 'RETURN', returnId: null, refundAmount: null,
      idempotencyKey: typeof item?.idempotencyKey === 'string' ? item.idempotencyKey : null,
      status: 'REJECTED', saleId: null, invoiceNo: null,
      errorCode: null, message: null, httpStatus: null, conflictDetails: [],
    };
    const reject = (errorCode: string, message: string, httpStatus: number): SyncSaleResult =>
      ({ ...base, status: 'REJECTED', errorCode, message, httpStatus });
    let result: SyncSaleResult;
    try {
      result = await this.syncReturnInner(user, item, base, reject);
    } catch (error) {
      this.logger.error('Offline return sync failed unexpectedly',
        error instanceof Error ? error.stack : String(error));
      result = reject('INTERNAL_ERROR', 'Internal error while syncing this return', 500);
    }
    try {
      await this.prisma.audit({
        tenantId: user.tenantId, actorUserId: user.userId,
        action: result.status === 'CONFLICT' ? 'sale.return.offline_sync.conflict'
          : result.status === 'REJECTED' ? 'sale.return.offline_sync.rejected'
          : 'sale.return.offline_sync',
        entityType: 'Sale', entityId: result.saleId ?? undefined,
        metadata: { outcome: result.status, deviceId, idempotencyKey: result.idempotencyKey,
          returnId: result.returnId, invoiceNo: result.invoiceNo,
          errorCode: result.errorCode, message: result.message, actorRole: user.role },
      });
    } catch { /* best-effort audit, return already applied */ }
    return result;
  }

  private async syncReturnInner(
    user: AuthenticatedUser,
    item: NonNullable<SyncSalesDto['returns']>[number],
    base: SyncSaleResult,
    reject: (c: string, m: string, h: number) => SyncSaleResult,
  ): Promise<SyncSaleResult> {
    const key = item?.idempotencyKey;
    if (typeof key !== 'string' || key.trim().length < 8 || key.length > 128) {
      return reject('VALIDATION_ERROR', 'idempotencyKey is required (8-128 characters)', 400);
    }
    const idempotencyKey = key.trim();
    base.idempotencyKey = idempotencyKey;
    const clientCreatedAt = new Date(item.clientCreatedAt ?? '');
    if (!item.clientCreatedAt || Number.isNaN(clientCreatedAt.getTime())) {
      return reject('VALIDATION_ERROR', 'clientCreatedAt must be a valid ISO timestamp', 400);
    }
    if (!user.permissions.includes('sale.refund')) {
      return reject('FORBIDDEN', 'sale.refund permission is required to sync returns', 403);
    }
    if (!item.return || typeof item.return !== 'object') {
      return reject('VALIDATION_ERROR', 'return payload is required', 400);
    }
    const { saleId: _saleId, invoiceNo: _invoiceNo, ...returnBody } = item.return;
    const dto = plainToInstance(CreateReturnDto, returnBody);
    const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
    if (errors.length) return reject('VALIDATION_ERROR', flattenValidationErrors(errors).join('; '), 400);
    const ref = item.return.saleId ?? item.return.invoiceNo ?? '';
    if (!ref) return reject('VALIDATION_ERROR', 'return.saleId or return.invoiceNo is required', 400);
    const payloadHash = hashReturnPayload(ref, dto);
    // Duplicate before timestamp window (late retry still resolves).
    const existing = await this.tenant(user).saleReturn.findFirst({
      where: { idempotencyKey },
      select: { id: true, saleId: true, idempotencyPayloadHash: true, refundAmount: true,
        sale: { select: { invoiceNo: true } } },
    });
    if (existing) {
      if (existing.idempotencyPayloadHash && existing.idempotencyPayloadHash !== payloadHash) {
        return reject('IDEMPOTENCY_PAYLOAD_MISMATCH',
          'Idempotency key already used with a different payload', 409);
      }
      return { ...base, status: 'DUPLICATE', returnId: existing.id, saleId: existing.saleId,
        invoiceNo: existing.sale.invoiceNo, refundAmount: existing.refundAmount.toFixed(2),
        message: 'Already synced; original return returned' };
    }
    const now = Date.now();
    if (clientCreatedAt.getTime() > now + MAX_FUTURE_SKEW_MS) {
      return reject('TIMESTAMP_IN_FUTURE', 'clientCreatedAt is more than 5 minutes in the future', 422);
    }
    if (clientCreatedAt.getTime() < now - MAX_OFFLINE_AGE_MS) {
      return reject('TIMESTAMP_TOO_OLD', 'Offline returns must sync within 30 days', 422);
    }
    try {
      const res = await this.sales.createReturn(user, item.return.saleId ?? '', dto, {
        idempotencyKey, payloadHash, invoiceNo: item.return.invoiceNo,
      });
      return { ...base, status: res.replayed ? 'DUPLICATE' : 'SYNCED',
        returnId: res.returnId, saleId: res.sale.id, invoiceNo: res.sale.invoiceNo,
        refundAmount: res.refundAmount,
        message: res.replayed ? 'Already synced; original return returned' : null };
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
      const status = error.getStatus();
      const body = error.getResponse();
      const message = typeof body === 'string' ? body
        : typeof (body as Record<string, unknown>)?.message === 'string'
          ? String((body as Record<string, unknown>).message) : error.message;
      // Business-state conflicts go back for cashier review, never dropped:
      // over-return, already fully returned, voided sale, unknown invoice/item.
      if (status === 422 || status === 404) {
        return { ...base, status: 'CONFLICT',
          errorCode: status === 404 ? 'SALE_NOT_FOUND' : 'RETURN_CONFLICT',
          message, httpStatus: status };
      }
      if (status === 409) return reject('IDEMPOTENCY_PAYLOAD_MISMATCH', message, 409);
      return reject(status === 403 ? 'FORBIDDEN' : 'VALIDATION_ERROR', message, status);
    }
  }

  /**
   * Every short line for a stock conflict, re-read after the create
   * transaction rolled back (the thrown error only names the first short
   * identity). Falls back to the structured error detail when current
   * stock no longer shows a shortfall (concurrent restock race).
   */
  private async conflictDetails(
    user: AuthenticatedUser,
    saleDto: CreateSaleDto,
    errorDetails: Record<string, unknown> | null,
  ): Promise<SyncConflictDetail[]> {
    const db = this.tenant(user);
    const productIds = [...new Set(saleDto.items.map((i) => i.productId))];
    const [products, stocks] = await Promise.all([
      db.product.findMany({
        where: { id: { in: productIds } },
        select: {
          id: true,
          name: true,
          trackStock: true,
          sellByWeight: true,
          displayUnitCode: true,
          variants: { select: { id: true, name: true } },
        },
      }),
      db.branchStock.findMany({
        where: { branchId: saleDto.branchId, productId: { in: productIds } },
        select: { productId: true, variantId: true, quantity: true },
      }),
    ]);
    const productById = new Map(products.map((p) => [p.id, p]));
    const qty = new Map(stocks.map((s) => [`${s.productId}|${s.variantId ?? ''}`, s.quantity]));

    const need = new Map<string, SyncConflictDetail & { trackStock: boolean }>();
    for (const item of saleDto.items) {
      const product = productById.get(item.productId);
      if (!product?.trackStock) continue;
      let requested: number;
      if (product.sellByWeight) {
        const displayUnit = (item.displayUnit ?? product.displayUnitCode ?? 'kg').toLowerCase();
        requested =
          item.quantityDecimal != null
            ? toBaseQuantity(item.quantityDecimal, displayUnit)
            : (item.quantity ?? 0);
      } else {
        requested = item.quantity ?? Math.round(item.quantityDecimal ?? 0);
      }
      const variantName = item.variantId
        ? product.variants.find((v) => v.id === item.variantId)?.name
        : undefined;
      const key = `${item.productId}|${item.variantId ?? ''}`;
      const prev = need.get(key);
      if (prev) prev.requested += requested;
      else
        need.set(key, {
          productId: item.productId,
          productName: variantName ? `${product.name} (${variantName})` : product.name,
          requested,
          available: qty.get(key) ?? 0,
          trackStock: true,
        });
    }
    const short = [...need.values()]
      .filter((n) => n.requested > n.available)
      .map(({ trackStock: _trackStock, ...detail }) => detail);
    if (short.length > 0) return short;
    if (
      errorDetails &&
      typeof errorDetails.productId === 'string' &&
      typeof errorDetails.requested === 'number' &&
      typeof errorDetails.available === 'number'
    ) {
      return [
        {
          productId: errorDetails.productId,
          productName:
            typeof errorDetails.productName === 'string'
              ? errorDetails.productName
              : errorDetails.productId,
          requested: errorDetails.requested,
          available: errorDetails.available,
        },
      ];
    }
    return [];
  }
}

