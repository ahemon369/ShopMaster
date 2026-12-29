import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  COUPON_REJECT_MESSAGES,
  normalizeCurrency,
  DEFAULT_BUSINESS_SETTINGS,
  commissionClawbackPoisha,
  computeSaleCommission,
  evaluateCoupon,
  loyaltyEarnCategory,
  roundPoints,
  loyaltyRedeem,
  normalizeCouponCode,
  sanitizeEmiBanks,
  toBaseQuantity,
  unitFactor,
  type BusinessSettings,
} from '@shopmaster/shared';
import { createHash } from 'node:crypto';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import { applyBankDelta, assertMethodBankAccount } from '../../common/bank';
import { createDeliveryInTx } from '../../common/delivery-create';
import {
  createEmiPlanInTx,
  resolveEmi,
  serializeEmiPlan,
  type ResolvedEmi,
} from '../../common/emi-plan';
import { bdtTaka, dec, pctOf, poishaOf } from '../../common/money';
import { applyStockDelta } from '../../common/stock-ledger';
import {
  assertGiftCardsRedeemable,
  creditWallet,
  maskGiftCardCode,
  redeemGiftCards,
  reverseStoredValueForSale,
  spendWallet,
} from '../../common/stored-value';
import {
  deductBatchesFefo,
  markSerialsSold,
  restockBatches,
  returnSerials,
  validateSerialsForSale,
  type BatchAllocation,
} from '../../common/specialized-stock';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { createNotification, dhakaDateOf } from '@shopmaster/db';
import { NotificationService } from '../notifications/notifications.module';
import { PrismaService } from '../prisma/prisma.service';
import { couponTerms } from './coupons.service';
import type {
  CreateReturnDto,
  CreateSaleDto,
  ListExchangesQueryDto,
  ListSalesQueryDto,
  PosProductsQueryDto,
} from './sales.dto';

/**
 * POS & billing (Phase 7). Money rules:
 * - All arithmetic is integer poisha server-side; Decimal(14,2) taka is
 *   only the storage/serialization format (poisha / 100, exact).
 * - subtotal = Σ qty×unitPrice (gross); discountAmount = line discounts +
 *   invoice discount; tax = round((subtotal − discount) × taxRate%);
 *   total = subtotal − discount + tax. (Matches Phase 6 dashboard:
 *   Total Sales = subtotal, Revenue = totalAmount, COGS from costPrice.)
 * - Client prices/totals are never accepted; prices snapshot from Product
 *   (poisha) or ProductVariant override (Decimal taka) at sale time.
 * - Overpay: only cash may exceed the total; excess is changeAmount and is
 *   NOT recorded as a payment. CREDIT payment entries declare the baki
 *   portion and are not money received. due > 0 requires a customer.
 */
// Re-exported for existing Phase 7-9 imports; canonical home is common/money.
export { dec, poishaOf };

export function mergedSettings(raw: unknown): BusinessSettings {
  const stored = (raw && typeof raw === 'object' ? raw : {}) as Partial<BusinessSettings>;
  return {
    ...DEFAULT_BUSINESS_SETTINGS,
    ...stored,
    currency: normalizeCurrency(stored.currency),
    crNo: typeof stored.crNo === 'string' ? stored.crNo : '',
    loyaltyCategoryRates: {
      ...DEFAULT_BUSINESS_SETTINGS.loyaltyCategoryRates,
      ...(stored.loyaltyCategoryRates ?? {}),
    },
    emiBanks: sanitizeEmiBanks(stored.emiBanks),
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function serializeSale(sale: any) {
  if (!sale) return sale;
  const money = [
    'subtotal',
    'discountAmount',
    'taxAmount',
    'totalAmount',
    'paidAmount',
    'dueAmount',
    'changeAmount',
    'returnedAmount',
    'loyaltyDiscountAmount',
    'couponDiscountAmount',
    'exchangeAmount',
    'giftCardAmount',
    'walletAmount',
    'deliveryChargeAmount',
    'emiAmount',
    'commissionBaseAmount',
    'commissionAmount',
    'commissionClawedAmount',
  ] as const;
  const out = { ...sale };
  for (const key of money) out[key] = Number(sale[key] ?? 0).toFixed(2);
  out.taxRatePercent = Number(sale.taxRatePercent ?? 0);
  out.commissionRatePercent =
    sale.commissionRatePercent == null ? null : Number(sale.commissionRatePercent);
  out.loyaltyPointsEarned = Number(sale.loyaltyPointsEarned ?? 0);
  out.loyaltyPointsRedeemed = Number(sale.loyaltyPointsRedeemed ?? 0);
  out.loyaltyPointsPotential =
    sale.loyaltyPointsPotential == null ? null : Number(sale.loyaltyPointsPotential);
  if (Array.isArray(sale.items)) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    out.items = sale.items.map((item: any) => ({
      ...item,
      unitPrice: Number(item.unitPrice).toFixed(2),
      costPrice: Number(item.costPrice).toFixed(2),
      discountAmount: Number(item.discountAmount).toFixed(2),
      lineTotal: Number(item.lineTotal).toFixed(2),
    }));
  }
  if (Array.isArray(sale.exchanges)) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    out.exchanges = sale.exchanges.map((e: any) => serializeExchange(e));
  }
  if (Array.isArray(sale.giftCardEntries)) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    out.giftCardEntries = sale.giftCardEntries.map((e: any) => ({
      ...e,
      amount: Number(e.amount).toFixed(2),
      balanceAfter: Number(e.balanceAfter).toFixed(2),
      codeMasked: e.giftCard?.codeLast4 ? maskGiftCardCode(e.giftCard.codeLast4) : null,
    }));
  }
  if (Array.isArray(sale.deliveries)) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    out.deliveries = sale.deliveries.map((d: any) => ({
      ...d,
      deliveryCharge: Number(d.deliveryCharge ?? 0).toFixed(2),
      codAmount: Number(d.codAmount ?? 0).toFixed(2),
      codCollectedAmount: Number(d.codCollectedAmount ?? 0).toFixed(2),
    }));
  }
  if (sale.emiPlan) {
    out.emiPlan = serializeEmiPlan(sale.emiPlan);
  }
  if (Array.isArray(sale.walletEntries)) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    out.walletEntries = sale.walletEntries.map((e: any) => ({
      ...e,
      amount: Number(e.amount).toFixed(2),
      balanceAfter: Number(e.balanceAfter).toFixed(2),
    }));
  }
  if (Array.isArray(sale.payments)) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    out.payments = sale.payments.map((p: any) => ({
      ...p,
      amount: Number(p.amount).toFixed(2),
    }));
  }
  if (sale.invoice) {
    out.invoice = {
      ...sale.invoice,
      subtotal: Number(sale.invoice.subtotal).toFixed(2),
      taxAmount: Number(sale.invoice.taxAmount).toFixed(2),
      totalAmount: Number(sale.invoice.totalAmount).toFixed(2),
      paidAmount: Number(sale.invoice.paidAmount).toFixed(2),
      dueAmount: Number(sale.invoice.dueAmount).toFixed(2),
    };
  }
  if (sale.customer) {
    out.customer = {
      ...sale.customer,
      currentBalance: Number(sale.customer.currentBalance ?? 0).toFixed(2),
      creditLimit: Number(sale.customer.creditLimit ?? 0).toFixed(2),
    };
  }
  if (Array.isArray(sale.returns)) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    out.returns = sale.returns.map((r: any) => ({
      ...r,
      amount: Number(r.amount).toFixed(2),
      dueReduced: Number(r.dueReduced).toFixed(2),
      refundAmount: Number(r.refundAmount).toFixed(2),
    }));
  }
  delete out.idempotencyPayloadHash;
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function serializeExchange(exchange: any) {
  if (!exchange) return exchange;
  return {
    ...exchange,
    exchangeValue: Number(exchange.exchangeValue ?? 0).toFixed(2),
  };
}

/**
 * Phase 14 offline sync replays through the exact same create() path as
 * online POS (pricing, stock, invoice sequence, idempotency) with these
 * extra options. Online callers pass none and behavior is unchanged.
 */
export interface CreateSaleOptions {
  /** soldAt override: the on-device completion time of an offline sale. */
  soldAt?: Date;
  /** Manager-approved forced oversell: bypass the negative-stock block
   * (branch stock and batch shortfall) for this sale only. Serial-tracked
   * lines still require real in-stock serials. */
  allowOversellOverride?: boolean;
  /** Offline provenance recorded on the Sale row + audit metadata. */
  /** Quotation conversion: server-only quoted prices (never from client
   * DTO) so the sale total matches the accepted quote exactly. Arrays
   * align with dto.items order. */
  quotationPricing?: {
    unitPricePoisha: number[];
    lineDiscountPoisha: number[];
    invoiceDiscountPoisha: number;
  };
  offlineMeta?: {
    deviceId?: string;
    clientCreatedAt?: Date;
    supersedesKey?: string;
    forceOversell?: boolean;
    forceReason?: string;
  };
}

/** Canonical idempotency payload hash (Phase 7), shared with offline sync
 * so a replayed offline sale hashes identically to the original submit. */
export function hashReturnPayload(ref: string, dto: CreateReturnDto): string {
  return createHash('sha256')
    .update(JSON.stringify({ ref, ...dto }))
    .digest('hex');
}

export function hashSalePayload(dto: CreateSaleDto): string {
  return createHash('sha256')
    .update(JSON.stringify({ ...dto, idempotencyKey: undefined }))
    .digest('hex');
}

const SALE_INCLUDE = {
  items: { orderBy: { createdAt: 'asc' } },
  payments: { orderBy: { createdAt: 'asc' } },
  customer: {
    select: {
      id: true,
      name: true,
      phone: true,
      address: true,
      currentBalance: true,
      creditLimit: true,
    },
  },
  branch: { select: { id: true, name: true, code: true, address: true, phone: true } },
  invoice: true,
  returns: { orderBy: { createdAt: 'asc' } },
  exchanges: { orderBy: { createdAt: 'asc' } },
  giftCardEntries: {
    orderBy: { createdAt: 'asc' },
    include: { giftCard: { select: { codeLast4: true } } },
  },
  walletEntries: { orderBy: { createdAt: 'asc' } },
  deliveries: { where: { deletedAt: null }, orderBy: { createdAt: 'asc' } },
  emiPlan: true,
  cashier: { select: { id: true, user: { select: { fullName: true } } } },
  salesperson: { select: { id: true, name: true, designation: true } },
} as const;

@Injectable()
export class SalesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccess: BranchAccessService,
    private readonly notifications: NotificationService,
  ) {}

  private tenant(user: AuthenticatedUser) {
    return this.prisma.tenant(user.tenantId);
  }

  private async businessBlock(tenantId: string) {
    const tenant = await this.prisma.db.tenant.findUnique({
      where: { id: tenantId },
      select: {
        id: true,
        name: true,
        logoUrl: true,
        phone: true,
        email: true,
        addressLine: true,
        city: true,
        district: true,
        settings: true,
      },
    });
    if (!tenant) throw new NotFoundException('Business not found');
    const { settings, ...profile } = tenant;
    return { ...profile, settings: mergedSettings(settings) };
  }

  private async detail(user: AuthenticatedUser, saleId: string) {
    const sale = await this.tenant(user).sale.findFirst({
      where: { id: saleId },
      include: SALE_INCLUDE,
    });
    if (!sale) throw new NotFoundException('Sale not found');
    await this.branchAccess.assertBranchAccess(user, sale.branchId);
    const business = await this.businessBlock(user.tenantId);
    return { ...serializeSale(sale), business };
  }

  /** Fast POS lookup: exact barcode/SKU first, then name matches. */
  async posProducts(user: AuthenticatedUser, query: PosProductsQueryDto) {
    await this.branchAccess.assertBranchAccess(user, query.branchId);
    const db = this.tenant(user);
    const branch = await db.branch.findFirst({
      where: { id: query.branchId, deletedAt: null },
      select: { id: true },
    });
    if (!branch) throw new NotFoundException('Branch not found');
    const search = query.search?.trim();
    const products = await db.product.findMany({
      where: {
        isActive: true,
        deletedAt: null,
        ...(search
          ? {
              OR: [
                { barcode: search },
                { sku: search },
                { name: { contains: search, mode: 'insensitive' as const } },
                { sku: { contains: search, mode: 'insensitive' as const } },
                { barcode: { contains: search, mode: 'insensitive' as const } },
              ],
            }
          : {}),
      },
      orderBy: { name: 'asc' },
      take: 100,
      include: {
        unit: { select: { shortCode: true } },
        category: { select: { id: true, name: true } },
        brand: { select: { id: true, name: true } },
        variants: { where: { isActive: true, deletedAt: null }, orderBy: { name: 'asc' } },
      },
    });
    const stocks = await db.branchStock.findMany({
      where: { branchId: query.branchId, productId: { in: products.map((p) => p.id) } },
    });
    // Phase 8: stock identity is (product, variant); null variant is the
    // product-level row. Variant rows never inflate the product quantity.
    const qty = new Map(stocks.map((s) => [`${s.productId}|${s.variantId ?? ''}`, s.quantity]));
    // Phase 11: nearest batch expiry per product for POS warning.
    const batches = products.some((p) => p.trackBatchExpiry)
      ? await db.stockBatch.findMany({
          where: {
            branchId: query.branchId,
            productId: { in: products.filter((p) => p.trackBatchExpiry).map((p) => p.id) },
            quantity: { gt: 0 },
            expiryDate: { not: null },
          },
          orderBy: { expiryDate: 'asc' },
          select: { productId: true, batchNo: true, expiryDate: true, quantity: true },
        })
      : [];
    const nearestBatch = new Map<string, (typeof batches)[number]>();
    for (const b of batches) if (!nearestBatch.has(b.productId)) nearestBatch.set(b.productId, b);
    const rank = (p: (typeof products)[number]) =>
      search && (p.barcode === search || p.sku === search) ? 0 : 1;
    return {
      branchId: query.branchId,
      items: products
        .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
        .slice(0, query.limit)
        .map((p) => ({
          productId: p.id,
          name: p.name,
          sku: p.sku,
          barcode: p.barcode,
          category: p.category,
          brand: p.brand,
          imageUrl: p.imageUrl,
          unitShortCode: p.unit.shortCode,
          salePricePoisha: p.salePricePoisha,
          salePrice: dec(p.salePricePoisha),
          wholesalePricePoisha: p.wholesalePricePoisha,
          wholesalePrice:
            p.wholesalePricePoisha != null ? dec(p.wholesalePricePoisha) : dec(p.salePricePoisha),
          trackStock: p.trackStock,
          genericName: p.genericName,
          strength: p.strength,
          dosageForm: p.dosageForm,
          trackBatchExpiry: p.trackBatchExpiry,
          nearestExpiry: nearestBatch.get(p.id)?.expiryDate ?? null,
          nearestBatchNo: nearestBatch.get(p.id)?.batchNo ?? null,
          sellByWeight: p.sellByWeight,
          baseUnitCode: p.baseUnitCode,
          displayUnitCode: p.displayUnitCode,
          isMenuItem: p.isMenuItem,
          menuAvailable: p.menuAvailable,
          trackSerial: p.trackSerial,
          warrantyMonths: p.warrantyMonths,
          reorderLevel: p.reorderLevel,
          stockQuantity: p.trackStock ? (qty.get(`${p.id}|`) ?? 0) : null,
          exactMatch: rank(p) === 0 && !!search,
          variants: p.variants.map((v) => {
            const attrs =
              v.attributes && typeof v.attributes === 'object'
                ? (v.attributes as Record<string, unknown>)
                : {};
            const salePoisha =
              v.salePricePoisha ??
              (v.salePrice != null ? poishaOf(v.salePrice) : p.salePricePoisha);
            const wholesalePoisha =
              v.wholesalePricePoisha ??
              (v.wholesalePrice != null ? poishaOf(v.wholesalePrice) : null) ??
              p.wholesalePricePoisha ??
              salePoisha;
            return {
              variantId: v.id,
              name: v.name,
              size: typeof attrs.size === 'string' ? attrs.size : null,
              color: typeof attrs.color === 'string' ? attrs.color : null,
              sku: v.sku,
              barcode: v.barcode,
              attributes: v.attributes,
              salePricePoisha: salePoisha,
              salePrice: dec(salePoisha),
              wholesalePricePoisha: wholesalePoisha,
              wholesalePrice: dec(wholesalePoisha),
              reorderLevel: v.reorderLevel,
              stockQuantity: p.trackStock ? (qty.get(`${p.id}|${v.id}`) ?? 0) : null,
            };
          }),
        })),
    };
  }

  async create(
    user: AuthenticatedUser,
    dto: CreateSaleDto,
    headerKey?: string,
    options: CreateSaleOptions = {},
  ) {
    const idempotencyKey = (headerKey || dto.idempotencyKey || '').trim();
    if (!idempotencyKey || idempotencyKey.length < 8) {
      throw new BadRequestException(
        'Idempotency-Key header (or idempotencyKey) of at least 8 characters is required',
      );
    }
    if (dto.invoiceDiscountPercent != null && dto.invoiceDiscountAmount != null) {
      throw new BadRequestException(
        'Send either invoiceDiscountPercent or invoiceDiscountAmount, not both',
      );
    }
    for (const entry of dto.payments) assertMethodBankAccount(entry.method, entry.bankAccountId);
    const hasDiscount =
      (dto.invoiceDiscountPercent ?? 0) > 0 ||
      (dto.invoiceDiscountAmount ?? 0) > 0 ||
      dto.items.some((i) => (i.discountPercent ?? 0) > 0);
    if (hasDiscount && !options.quotationPricing && !user.permissions.includes('sale.discount')) {
      throw new ForbiddenException('You do not have permission to give discounts');
    }
    // Exchange value is negotiated like a discount: same permission gate.
    const exchangeInputs = (dto.exchanges ?? []).map((e) => ({
      name: e.name.trim(),
      brand: e.brand?.trim() || null,
      model: e.model?.trim() || null,
      imeiSerial: e.imeiSerial?.trim() || null,
      condition: e.condition?.trim() || null,
      valuePoisha: poishaOf(e.exchangeValue),
      addToStock: e.addToStock !== false,
      productId: e.productId ?? null,
      resalePricePoisha: e.resalePrice != null ? poishaOf(e.resalePrice) : null,
    }));
    if (exchangeInputs.length > 0 && !user.permissions.includes('sale.discount')) {
      throw new ForbiddenException('You do not have permission to take exchange / trade-in items');
    }
    for (const e of exchangeInputs) {
      if (!e.name) throw new BadRequestException('Exchange item name is required');
      if (e.valuePoisha <= 0) {
        throw new UnprocessableEntityException(`Exchange value must be positive for ${e.name}`);
      }
    }
    const exchangeTotal = exchangeInputs.reduce((sum, e) => sum + e.valuePoisha, 0);
    // Stored-value tenders (Step 6): gift card codes + customer wallet.
    // Like exchange they count into paidAmount with no Payment row;
    // balances are debited in the sale transaction under row locks.
    const giftTenders = dto.payments
      .filter((entry) => entry.method === 'GIFT_CARD')
      .map((entry) => ({
        code: entry.giftCardCode?.trim() ?? '',
        amountPoisha: poishaOf(entry.amount),
      }));
    for (const tender of giftTenders) {
      if (!tender.code) {
        throw new BadRequestException('giftCardCode is required for GIFT_CARD payment');
      }
      if (tender.amountPoisha <= 0) {
        throw new UnprocessableEntityException('Gift card payment amount must be positive');
      }
    }
    const giftCardTotal = giftTenders.reduce((sum, t) => sum + t.amountPoisha, 0);
    const walletTotal = dto.payments
      .filter((entry) => entry.method === 'WALLET')
      .reduce((sum, entry) => sum + poishaOf(entry.amount), 0);
    if (walletTotal < 0) {
      throw new UnprocessableEntityException('Wallet payment amount must be positive');
    }
    if (walletTotal > 0 && !dto.customerId) {
      throw new UnprocessableEntityException('Select a customer to pay from their wallet');
    }
    const storedValueTotal = giftCardTotal + walletTotal;
    // Home delivery (Step 7): charge added to the sale total; a Delivery
    // row is created in the sale transaction with COD = sale due.
    const deliveryInput = dto.delivery ?? null;
    const deliveryChargePoisha = deliveryInput ? poishaOf(deliveryInput.charge) : 0;
    if (deliveryInput) {
      if (!user.permissions.includes('delivery.manage')) {
        throw new ForbiddenException('You do not have permission to create deliveries');
      }
      if (!deliveryInput.address?.trim()) {
        throw new BadRequestException('Delivery address is required');
      }
      if (deliveryChargePoisha < 0) {
        throw new UnprocessableEntityException('Delivery charge cannot be negative');
      }
    }
    const payloadHash = hashSalePayload(dto);

    const existing = await this.tenant(user).sale.findFirst({
      where: { idempotencyKey },
      select: { id: true, idempotencyPayloadHash: true },
    });
    if (existing) {
      if (existing.idempotencyPayloadHash && existing.idempotencyPayloadHash !== payloadHash) {
        throw new ConflictException('Idempotency key already used with a different payload');
      }
      return { sale: await this.detail(user, existing.id), replayed: true };
    }

    await this.branchAccess.assertBranchAccess(user, dto.branchId);
    const db = this.tenant(user);
    const branch = await db.branch.findFirst({
      where: { id: dto.branchId, deletedAt: null, isActive: true },
      select: { id: true, name: true },
    });
    if (!branch) throw new NotFoundException('Branch not found');

    // Staff commission salesperson: explicit id must be an active employee
    // of this tenant assigned to this branch (or unassigned); explicit
    // null = no salesperson; omitted = employee linked to the cashier
    // login when one exists (branch-compatible), else none. Client-sent
    // rates are never accepted — the snapshot comes from the employee row.
    let salesperson: {
      id: string;
      name: string;
      commissionRatePercent: unknown;
      commissionCategoryRates: unknown;
    } | null = null;
    if (dto.salespersonEmployeeId) {
      const employee = await db.employee.findFirst({
        where: { id: dto.salespersonEmployeeId, deletedAt: null },
        select: {
          id: true,
          name: true,
          branchId: true,
          isActive: true,
          commissionRatePercent: true,
          commissionCategoryRates: true,
        },
      });
      if (!employee) throw new NotFoundException('Salesperson not found in this business');
      if (!employee.isActive) {
        throw new UnprocessableEntityException(`Salesperson is not active: ${employee.name}`);
      }
      if (employee.branchId && employee.branchId !== branch.id) {
        throw new UnprocessableEntityException(
          `Salesperson ${employee.name} belongs to another branch`,
        );
      }
      salesperson = employee;
    } else if (dto.salespersonEmployeeId === undefined) {
      const linked = await db.employee.findFirst({
        where: { membershipId: user.membershipId, deletedAt: null, isActive: true },
        select: {
          id: true,
          name: true,
          branchId: true,
          commissionRatePercent: true,
          commissionCategoryRates: true,
        },
      });
      if (linked && (!linked.branchId || linked.branchId === branch.id)) {
        salesperson = linked;
      }
    }

    let deliveryRider: { id: string; name: string; phone: string | null } | null = null;
    if (deliveryInput?.riderEmployeeId) {
      deliveryRider = await db.employee.findFirst({
        where: { id: deliveryInput.riderEmployeeId, deletedAt: null, isActive: true },
        select: { id: true, name: true, phone: true },
      });
      if (!deliveryRider) throw new NotFoundException('Rider (employee) not found');
    }

    // Exchange stock targets: linked products must be this tenant's,
    // sellable and stock-tracked; the same IMEI cannot be traded in twice
    // while the first unit is still in stock.
    for (const e of exchangeInputs) {
      if (e.addToStock && e.productId) {
        const linked = await db.product.findFirst({ where: { id: e.productId } });
        if (!linked)
          throw new NotFoundException(`Exchange stock product not found: ${e.productId}`);
        if (!linked.isActive || linked.deletedAt) {
          throw new UnprocessableEntityException(
            `Exchange stock product is not active: ${linked.name}`,
          );
        }
        if (!linked.trackStock) {
          throw new UnprocessableEntityException(
            `Exchange stock product does not track stock: ${linked.name}`,
          );
        }
      }
    }
    const exchangeImeis = exchangeInputs.map((e) => e.imeiSerial).filter(Boolean) as string[];
    if (new Set(exchangeImeis).size !== exchangeImeis.length) {
      throw new UnprocessableEntityException('Duplicate IMEI/serial in exchange items');
    }
    if (exchangeImeis.length > 0) {
      const clash = await db.saleExchange.findFirst({
        where: { imeiSerial: { in: exchangeImeis }, status: 'IN_STOCK' },
        select: { imeiSerial: true },
      });
      if (clash) {
        throw new UnprocessableEntityException(
          `IMEI/serial ${clash.imeiSerial} is already in stock from an earlier trade-in`,
        );
      }
    }

    const productIds = [...new Set(dto.items.map((i) => i.productId))];
    const products = await db.product.findMany({
      where: { id: { in: productIds } },
      include: { variants: true, category: { select: { id: true, name: true } } },
    });
    const productById = new Map(products.map((p) => [p.id, p]));
    for (const id of productIds) {
      const p = productById.get(id);
      if (!p) throw new NotFoundException(`Product not found: ${id}`);
      if (!p.isActive || p.deletedAt) {
        throw new UnprocessableEntityException(`Product is not sellable: ${p.name}`);
      }
    }

    let customer: {
      id: string;
      name: string;
      phone: string | null;
      address: string | null;
      loyaltyPoints: unknown;
      walletBalance: unknown;
      priceTier: 'RETAIL' | 'WHOLESALE';
      discountPercent: unknown;
      group: { name: string; discountPercent: unknown; isActive: boolean } | null;
    } | null = null;
    if (dto.customerId) {
      customer = await db.customer.findFirst({
        where: { id: dto.customerId, deletedAt: null, isActive: true },
        select: {
          id: true,
          name: true,
          phone: true,
          address: true,
          loyaltyPoints: true,
          walletBalance: true,
          priceTier: true,
          discountPercent: true,
          group: { select: { name: true, discountPercent: true, isActive: true } },
        },
      });
      if (!customer) throw new NotFoundException('Customer not found');
    }
    // Stored-value pre-flight (locked re-check happens in the sale tx):
    // card exists/active/unexpired/with balance; wallet balance covers.
    if (giftTenders.length > 0) {
      await assertGiftCardsRedeemable(db, user.tenantId, giftTenders);
    }
    if (walletTotal > 0 && customer && walletTotal > poishaOf(customer.walletBalance)) {
      throw new UnprocessableEntityException(
        `Wallet balance is ${dec(poishaOf(customer.walletBalance))}, cannot spend ${dec(walletTotal)}`,
      );
    }
    // Wholesale pricing: a WHOLESALE-tier customer auto-gets wholesale
    // prices (owner-configured, no permission needed). Manually forcing
    // WHOLESALE for a retail/walk-in customer is a discount-class
    // privilege. Client-sent prices are never trusted either way — the
    // unit price always comes from product/variant rows below.
    const customerTier = customer?.priceTier ?? 'RETAIL';
    if (
      !options.quotationPricing &&
      customerTier !== 'WHOLESALE' &&
      dto.items.some((i) => i.priceType === 'WHOLESALE') &&
      !user.permissions.includes('sale.discount')
    ) {
      throw new ForbiddenException('You do not have permission to sell at wholesale prices');
    }

    const business = await this.businessBlock(user.tenantId);
    const settings = business.settings;
    // Bank/card EMI (Step 10): terms from settings only; customer
    // required (the bank contract is in the customer's name).
    let emi: ResolvedEmi | null = null;
    if (dto.emi) {
      if (!customer) {
        throw new UnprocessableEntityException('Select a customer for bank EMI');
      }
      emi = resolveEmi(
        settings,
        {
          bankName: dto.emi.bankName,
          tenureMonths: dto.emi.tenureMonths,
          amountPoisha: poishaOf(dto.emi.amount),
          cardReference: dto.emi.cardReference,
          note: dto.emi.note,
        },
        options.soldAt ?? new Date(),
      );
    }
    const emiTotal = emi?.amountPoisha ?? 0;
    const taxRatePercent = dto.taxRatePercent ?? settings.taxRatePercent;

    // ---- Server-side pricing (integer poisha) ----
    const lines = dto.items.map((item, itemIndex) => {
      const product = productById.get(item.productId)!;
      const priceType = item.priceType ?? customerTier;
      let retailPoisha = product.salePricePoisha;
      let wholesalePoisha: number | null = product.wholesalePricePoisha;
      let costPricePoisha = product.costPricePoisha;
      let variantName: string | null = null;
      let variantReorderLevel: number | null = null;
      if (item.variantId) {
        const variant = product.variants.find((v) => v.id === item.variantId);
        if (!variant || !variant.isActive || variant.deletedAt) {
          throw new NotFoundException(`Variant not found for product ${product.name}`);
        }
        variantName = variant.name;
        variantReorderLevel = variant.reorderLevel;
        // Poisha override is authoritative; legacy Decimal is the fallback.
        const vSale =
          variant.salePricePoisha ??
          (variant.salePrice != null ? poishaOf(variant.salePrice) : null);
        if (vSale != null) retailPoisha = vSale;
        const vWholesale =
          variant.wholesalePricePoisha ??
          (variant.wholesalePrice != null ? poishaOf(variant.wholesalePrice) : null);
        if (vWholesale != null) wholesalePoisha = vWholesale;
        const vCost =
          variant.costPricePoisha ??
          (variant.costPrice != null ? poishaOf(variant.costPrice) : null);
        if (vCost != null) costPricePoisha = vCost;
      }
      // Wholesale chain: variant wholesale ?? product wholesale ?? retail.
      const unitPricePoisha =
        options.quotationPricing?.unitPricePoisha[itemIndex] ??
        (priceType === 'WHOLESALE' ? (wholesalePoisha ?? retailPoisha) : retailPoisha);
      // Phase 11 weight lines: quantity stored in integer base units
      // (g/ml), price is per display unit (kg/litre); money from the
      // exact display quantity, rounded to poisha once.
      let quantity: number;
      let displayQuantity: number | null = null;
      let displayUnit: string | null = null;
      let gross: number;
      let costTotalPoisha: number;
      if (product.sellByWeight) {
        displayUnit = (item.displayUnit ?? product.displayUnitCode ?? 'kg').toLowerCase();
        const factor = unitFactor(displayUnit);
        if (!factor) throw new BadRequestException(`Unknown display unit: ${displayUnit}`);
        displayQuantity =
          item.quantityDecimal ?? (item.quantity != null ? item.quantity / factor.factor : null);
        if (displayQuantity == null || displayQuantity <= 0) {
          throw new BadRequestException(
            `quantityDecimal is required for weight product ${product.name}`,
          );
        }
        quantity = toBaseQuantity(displayQuantity, displayUnit);
        if (quantity < 1) throw new BadRequestException(`Quantity too small for ${product.name}`);
        gross = Math.round(unitPricePoisha * displayQuantity);
        costTotalPoisha = Math.round(costPricePoisha * displayQuantity);
      } else {
        if (item.quantity == null && item.quantityDecimal == null) {
          throw new BadRequestException(`quantity is required for ${product.name}`);
        }
        quantity = item.quantity ?? Math.round(item.quantityDecimal!);
        if (!Number.isInteger(quantity) || quantity < 1) {
          throw new BadRequestException(`quantity must be a positive integer for ${product.name}`);
        }
        gross = unitPricePoisha * quantity;
        costTotalPoisha = costPricePoisha * quantity;
      }
      const lineDiscount = Math.min(
        gross,
        options.quotationPricing?.lineDiscountPoisha[itemIndex] ??
          pctOf(gross, item.discountPercent ?? 0),
      );
      return {
        product,
        variantId: item.variantId ?? null,
        variantReorderLevel,
        priceType,
        productName: variantName ? `${product.name} (${variantName})` : product.name,
        quantity,
        displayQuantity,
        displayUnit,
        serialNos: item.serialNos ?? [],
        grossPoisha: gross,
        costTotalPoisha,
        unitPricePoisha,
        costPricePoisha,
        discountPoisha: lineDiscount,
        lineTotalPoisha: gross - lineDiscount,
      };
    });
    const subtotal = lines.reduce((s, l) => s + l.grossPoisha, 0);
    const lineDiscountTotal = lines.reduce((s, l) => s + l.discountPoisha, 0);
    const afterLineDiscount = subtotal - lineDiscountTotal;
    // Coupon: computed on the subtotal from server-side coupon terms
    // (client amount never trusted), capped by what remains after line
    // discounts. Manual invoice discount and loyalty then apply to the
    // remainder, so total discount can never exceed the subtotal.
    // Owner-configured like group discount: no sale.discount permission
    // needed to redeem a code the owner created.
    let coupon: { id: string; code: string; discountPoisha: number } | null = null;
    const couponCodeInput = dto.couponCode ? normalizeCouponCode(dto.couponCode) : '';
    if (couponCodeInput) {
      const row = await db.coupon.findFirst({ where: { code: couponCodeInput } });
      if (!row) {
        throw new UnprocessableEntityException({
          message: COUPON_REJECT_MESSAGES.NOT_FOUND,
          details: { reason: 'NOT_FOUND' },
        });
      }
      const evaluated = evaluateCoupon(couponTerms(row), subtotal);
      if (!evaluated.ok) {
        throw new UnprocessableEntityException({
          message:
            evaluated.reason === 'MIN_SUBTOTAL' && row.minSubtotal != null
              ? `Coupon needs a minimum subtotal of ${bdtTaka(Number(row.minSubtotal))}`
              : COUPON_REJECT_MESSAGES[evaluated.reason],
          details: { reason: evaluated.reason },
        });
      }
      coupon = {
        id: row.id,
        code: row.code,
        discountPoisha: Math.min(evaluated.discountPoisha, afterLineDiscount),
      };
    }
    const afterCoupon = afterLineDiscount - (coupon?.discountPoisha ?? 0);
    // Phase 10 CRM: customer-group discount auto-applies as the invoice
    // discount only when the cashier sent no explicit invoice discount.
    // It is owner-configured (group setup), so no sale.discount permission
    // is required for the automatic part; explicit discounts still are.
    // Auto discount: higher of personal vs group percent (never stacked).
    const groupDiscountPercent =
      dto.invoiceDiscountAmount == null && dto.invoiceDiscountPercent == null
        ? Math.max(
            Number(customer?.discountPercent ?? 0),
            customer?.group?.isActive ? Number(customer.group.discountPercent ?? 0) : 0,
          )
        : 0;
    const invoiceDiscount =
      options.quotationPricing != null
        ? Math.min(options.quotationPricing.invoiceDiscountPoisha, afterCoupon)
        : dto.invoiceDiscountAmount != null
          ? Math.min(poishaOf(dto.invoiceDiscountAmount), afterCoupon)
          : pctOf(afterCoupon, dto.invoiceDiscountPercent ?? groupDiscountPercent);
    // Loyalty redeem: points -> discount, capped by balance + remaining
    // amount. Included in discountAmount; tracked separately on the sale.
    const redeemRequested = dto.loyaltyPointsToRedeem ?? 0;
    if (redeemRequested > 0 && !customer) {
      throw new UnprocessableEntityException('Select a customer to redeem loyalty points');
    }
    if (redeemRequested > 0 && !settings.loyaltyEnabled) {
      throw new UnprocessableEntityException('Loyalty points are disabled in settings');
    }
    const loyalty = loyaltyRedeem(
      redeemRequested,
      Number(customer?.loyaltyPoints ?? 0),
      afterCoupon - invoiceDiscount,
      settings,
    );
    const discountAmount =
      lineDiscountTotal + (coupon?.discountPoisha ?? 0) + invoiceDiscount + loyalty.discountPoisha;
    const taxable = subtotal - discountAmount;
    const taxAmount = pctOf(taxable, taxRatePercent);
    const total = taxable + taxAmount + deliveryChargePoisha;

    // ---- Payments / due / change ----
    const tenderedEntries = dto.payments
      .filter((p) => p.method !== 'CREDIT' && p.method !== 'GIFT_CARD' && p.method !== 'WALLET')
      .map((p) => ({ ...p, poisha: poishaOf(p.amount) }))
      .filter((p) => p.poisha > 0);
    const creditDeclared = dto.payments
      .filter((p) => p.method === 'CREDIT')
      .reduce((s, p) => s + poishaOf(p.amount), 0);
    // Exchange / trade-in: payment-in-kind. Value is capped at the sale
    // total (excess is never customer credit); money tendered only needs
    // to cover total - exchange, and due is computed after exchange.
    // paidAmount includes the exchange value; no Payment row is created
    // for it, so cash collected / day-closing stay money-only. Loyalty
    // earn below uses paid/total, so exchange counts as paid (the shop
    // received value), and due collections award up to the same potential
    // with no double-count.
    if (exchangeTotal > total) {
      throw new UnprocessableEntityException(
        `Exchange value ${dec(exchangeTotal)} cannot exceed the sale total ${dec(total)}`,
      );
    }
    // Stored value is capped the same way: gift card / wallet tender
    // above the remaining total is rejected (never converted to change
    // or credit — the balance simply stays on the card/wallet).
    if (exchangeTotal + storedValueTotal > total) {
      throw new UnprocessableEntityException(
        `Gift card / wallet amount ${dec(storedValueTotal)} exceeds the payable amount ${dec(Math.max(0, total - exchangeTotal))}`,
      );
    }
    // EMI portion is capped the same way (down payment covers the rest
    // as a normal tender; EMI can never exceed the remaining total).
    if (exchangeTotal + storedValueTotal + emiTotal > total) {
      throw new UnprocessableEntityException(
        `EMI amount ${dec(emiTotal)} exceeds the payable amount ${dec(Math.max(0, total - exchangeTotal - storedValueTotal))}`,
      );
    }
    const tendered = tenderedEntries.reduce((s, p) => s + p.poisha, 0);
    const paidMoney = Math.min(tendered, total - exchangeTotal - storedValueTotal - emiTotal);
    const paid = paidMoney + exchangeTotal + storedValueTotal + emiTotal;
    const change = tendered - paidMoney;
    const due = total - paid;
    if (change > 0) {
      const cashTendered = tenderedEntries
        .filter((p) => p.method === 'CASH')
        .reduce((s, p) => s + p.poisha, 0);
      if (cashTendered < change) {
        throw new UnprocessableEntityException(
          'Overpayment is only allowed in cash (excess is returned as change)',
        );
      }
    }
    if (creditDeclared > 0 && creditDeclared !== due) {
      throw new BadRequestException(
        `CREDIT amount must equal the computed due (${dec(due)}), got ${dec(creditDeclared)}`,
      );
    }
    if (due > 0 && !customer) {
      throw new UnprocessableEntityException(
        'A customer is required for partial/due (baki) sales; walk-in sales must be paid in full',
      );
    }
    const paymentStatus = due === 0 ? 'PAID' : paid > 0 ? 'PARTIALLY_PAID' : 'UNPAID';
    // Category-wise earn on net line amounts, scaled by invoice discounts
    // and paid proportion (unpaid portion earns nothing).
    const loyaltyDiscountScale =
      afterLineDiscount > 0
        ? Math.max(
            0,
            (afterLineDiscount -
              (coupon?.discountPoisha ?? 0) -
              invoiceDiscount -
              loyalty.discountPoisha) /
              afterLineDiscount,
          )
        : 0;
    const loyaltyLines = lines.map((l) => ({
      categoryName: l.product.category?.name ?? null,
      amountPoisha: l.lineTotalPoisha,
    }));
    // Snapshot full earn potential (rates at sale time); due collections
    // later award the unpaid proportion incrementally up to this cap.
    const loyaltyPotential = customer
      ? loyaltyEarnCategory(loyaltyLines, loyaltyDiscountScale, settings)
      : 0;
    const loyaltyEarned =
      customer && total > 0
        ? loyaltyEarnCategory(loyaltyLines, loyaltyDiscountScale * (paid / total), settings)
        : 0;

    // Staff commission snapshot: rate% of the net base (taxable = after
    // every discount, excl. VAT), per-category overrides by line weight.
    const commission = salesperson
      ? computeSaleCommission({
          basePoisha: taxable,
          lines: lines.map((l) => ({
            lineTotalPoisha: l.lineTotalPoisha,
            categoryId: l.product.categoryId,
          })),
          defaultRatePercent: Number(salesperson.commissionRatePercent ?? 0),
          categoryRatePercents: salesperson.commissionCategoryRates as Record<
            string,
            number
          > | null,
        })
      : { commissionPoisha: 0, effectiveRatePercent: 0 };

    // Aggregate tracked stock need per (product, variant) identity
    // (branch-specific). A variant line deducts ONLY the variant row; a
    // product-level line deducts ONLY the null-variant row (Phase 8).
    const stockNeed = new Map<
      string,
      {
        productId: string;
        variantId: string | null;
        name: string;
        reorderLevel: number;
        qty: number;
      }
    >();
    for (const line of lines) {
      if (!line.product.trackStock) continue;
      const key = `${line.product.id}|${line.variantId ?? ''}`;
      const prev = stockNeed.get(key);
      if (prev) prev.qty += line.quantity;
      else
        stockNeed.set(key, {
          productId: line.product.id,
          variantId: line.variantId,
          name: line.productName,
          reorderLevel: line.variantReorderLevel ?? line.product.reorderLevel,
          qty: line.quantity,
        });
    }

    try {
      const saleId = await this.prisma.db.$transaction(async (tx) => {
        // Invoice counter: create-if-absent, then lock. Increment rolls
        // back with the transaction, so failed sales leave no gaps.
        await tx.$executeRaw`
          INSERT INTO "TenantCounter" ("id","tenantId","key","value","createdAt","updatedAt")
          VALUES (gen_random_uuid()::text, ${user.tenantId}, 'INVOICE', 0, now(), now())
          ON CONFLICT ("tenantId","key") DO NOTHING`;
        const counterRows = await tx.$queryRaw<{ id: string; value: number }[]>`
          SELECT "id","value" FROM "TenantCounter"
          WHERE "tenantId" = ${user.tenantId} AND "key" = 'INVOICE' FOR UPDATE`;
        const counter = counterRows[0]!;
        const prefix =
          (settings.invoicePrefix || 'INV').replace(/[^A-Za-z0-9-]/g, '').slice(0, 10) || 'INV';
        let next = counter.value;
        let invoiceNo = '';
        // Skip numbers already taken (e.g. manually inserted legacy sales).
        for (;;) {
          next += 1;
          invoiceNo = `${prefix}-${String(next).padStart(6, '0')}`;
          const clash = await tx.sale.findFirst({
            where: { tenantId: user.tenantId, invoiceNo },
            select: { id: true },
          });
          if (!clash) break;
        }
        await tx.tenantCounter.update({ where: { id: counter.id }, data: { value: next } });

        // Customer baki + loyalty: lock row, enforce credit limit, add due,
        // move points (-redeemed +earned) atomically with the sale. The
        // locked points balance is re-checked so concurrent redeems cannot
        // overdraw.
        if (customer && (due > 0 || loyalty.points > 0 || loyaltyEarned > 0)) {
          const rows = await tx.$queryRaw<
            { currentBalance: string; creditLimit: string; loyaltyPoints: string }[]
          >`SELECT "currentBalance"::text AS "currentBalance", "creditLimit"::text AS "creditLimit", "loyaltyPoints"::text AS "loyaltyPoints"
            FROM "Customer" WHERE "id" = ${customer.id} AND "tenantId" = ${user.tenantId} FOR UPDATE`;
          const row = rows[0];
          if (!row) throw new NotFoundException('Customer not found');
          const balance = poishaOf(row.currentBalance);
          const limit = poishaOf(row.creditLimit);
          if (due > 0 && limit > 0 && balance + due > limit) {
            throw new UnprocessableEntityException(
              `Credit limit exceeded: balance ${dec(balance)} + due ${dec(due)} > limit ${dec(limit)}`,
            );
          }
          if (loyalty.points > Number(row.loyaltyPoints)) {
            throw new UnprocessableEntityException(
              `Not enough loyalty points: balance ${Number(row.loyaltyPoints)}, redeem ${loyalty.points}`,
            );
          }
          await tx.customer.update({
            where: { id: customer.id },
            data: {
              currentBalance: dec(balance + due),
              loyaltyPoints: roundPoints(
                Number(row.loyaltyPoints) - loyalty.points + loyaltyEarned,
              ),
            },
          });
        }

        // Coupon redemption: lock the coupon row and re-evaluate against
        // the locked usedCount/terms so concurrent checkouts cannot
        // exceed the usage limit; increment atomically with the sale.
        if (coupon) {
          const rows = await tx.$queryRaw<
            {
              id: string;
              code: string;
              type: 'PERCENT' | 'FIXED';
              value: string;
              minSubtotal: string | null;
              maxDiscount: string | null;
              startsAt: Date | null;
              endsAt: Date | null;
              usageLimit: number | null;
              usedCount: number;
              active: boolean;
            }[]
          >`SELECT "id","code","type","value"::text AS "value","minSubtotal"::text AS "minSubtotal","maxDiscount"::text AS "maxDiscount","startsAt","endsAt","usageLimit","usedCount","active"
            FROM "Coupon" WHERE "id" = ${coupon.id} AND "tenantId" = ${user.tenantId} FOR UPDATE`;
          const lockedCoupon = rows[0];
          if (!lockedCoupon) {
            throw new UnprocessableEntityException({
              message: COUPON_REJECT_MESSAGES.NOT_FOUND,
              details: { reason: 'NOT_FOUND' },
            });
          }
          const rechecked = evaluateCoupon(couponTerms(lockedCoupon), subtotal);
          if (!rechecked.ok) {
            throw new UnprocessableEntityException({
              message: COUPON_REJECT_MESSAGES[rechecked.reason],
              details: { reason: rechecked.reason },
            });
          }
          if (Math.min(rechecked.discountPoisha, afterLineDiscount) !== coupon.discountPoisha) {
            throw new ConflictException('Coupon terms changed during checkout, please retry');
          }
          await tx.coupon.update({
            where: { id: coupon.id },
            data: { usedCount: lockedCoupon.usedCount + 1 },
          });
        }

        // Atomic branch stock deduction (sorted locks = no deadlock).
        const movements: {
          productId: string;
          variantId: string | null;
          name: string;
          reorderLevel: number;
          before: number;
          after: number;
          qty: number;
          batchAllocations: BatchAllocation[];
        }[] = [];
        // Phase 11 serial validation (inside tx, before any deduction).
        for (const line of lines) {
          if (line.product.trackSerial) {
            await validateSerialsForSale(tx, {
              tenantId: user.tenantId,
              productId: line.product.id,
              variantId: line.variantId,
              branchId: branch.id,
              serialNos: line.serialNos,
              expectedQuantity: line.quantity,
              label: line.productName,
            });
          }
        }
        for (const key of [...stockNeed.keys()].sort()) {
          const need = stockNeed.get(key)!;
          const { before, after } = await applyStockDelta(tx, {
            tenantId: user.tenantId,
            location: { branchId: branch.id },
            productId: need.productId,
            variantId: need.variantId,
            delta: -need.qty,
            // Phase 8: settings.allowNegativeStock (default false).
            // Phase 14: a manager-approved forced oversell overrides it
            // for this sale only (permission checked by the sync service).
            allowNegative:
              settings.allowNegativeStock === true || options.allowOversellOverride === true,
            label: `${need.name} at ${branch.name}`,
            productName: need.name,
          });
          const needProduct = productById.get(need.productId)!;
          const batchAllocations = needProduct.trackBatchExpiry
            ? await deductBatchesFefo(tx, {
                tenantId: user.tenantId,
                productId: need.productId,
                variantId: need.variantId,
                branchId: branch.id,
                quantity: need.qty,
                branchStockBefore: before,
                allowExpired: settings.allowExpiredSale === true,
                label: need.name,
                // Forced oversell allocates what batches exist; expired
                // lots are still never sold.
                allowShortfall: options.allowOversellOverride === true,
              })
            : [];
          movements.push({ ...need, before, after, batchAllocations });
        }

        const sale = await tx.sale.create({
          data: {
            tenantId: user.tenantId,
            branchId: branch.id,
            customerId: customer?.id ?? null,
            cashierMembershipId: user.membershipId,
            invoiceNo,
            status: 'COMPLETED',
            paymentStatus,
            subtotal: dec(subtotal),
            discountAmount: dec(discountAmount),
            taxAmount: dec(taxAmount),
            totalAmount: dec(total),
            paidAmount: dec(paid),
            dueAmount: dec(due),
            changeAmount: dec(change),
            loyaltyPointsEarned: loyaltyEarned,
            loyaltyPointsPotential: loyaltyPotential,
            loyaltyEarnPaidBasisPoisha: paid,
            loyaltyPointsRedeemed: loyalty.points,
            loyaltyDiscountAmount: dec(loyalty.discountPoisha),
            couponId: coupon?.id ?? null,
            couponCode: coupon?.code ?? null,
            couponDiscountAmount: dec(coupon?.discountPoisha ?? 0),
            exchangeAmount: dec(exchangeTotal),
            giftCardAmount: dec(giftCardTotal),
            walletAmount: dec(walletTotal),
            deliveryChargeAmount: dec(deliveryChargePoisha),
            emiAmount: dec(emiTotal),
            salespersonEmployeeId: salesperson?.id ?? null,
            commissionRatePercent: salesperson
              ? Number(salesperson.commissionRatePercent ?? 0).toFixed(2)
              : null,
            commissionBaseAmount: dec(salesperson ? taxable : 0),
            commissionAmount: dec(commission.commissionPoisha),
            taxRatePercent: taxRatePercent.toFixed(2),
            note: dto.note?.trim() || null,
            idempotencyKey,
            idempotencyPayloadHash: payloadHash,
            // Phase 14 offline provenance (null/now for online sales).
            ...(options.soldAt ? { soldAt: options.soldAt } : {}),
            deviceId: options.offlineMeta?.deviceId ?? null,
            clientCreatedAt: options.offlineMeta?.clientCreatedAt ?? null,
            supersedesKey: options.offlineMeta?.supersedesKey ?? null,
            items: {
              create: lines.map((l, lineIndex) => ({
                tenantId: user.tenantId,
                productId: l.product.id,
                variantId: l.variantId,
                productName: l.productName,
                priceType: l.priceType,
                quantity: l.quantity,
                displayQuantity: l.displayQuantity != null ? String(l.displayQuantity) : null,
                displayUnit: l.displayUnit,
                costTotalPoisha: l.costTotalPoisha,
                batchAllocations: (lines.findIndex(
                  (x) => x.product.id === l.product.id && x.variantId === l.variantId,
                ) === lineIndex
                  ? (movements.find(
                      (m) => m.productId === l.product.id && m.variantId === l.variantId,
                    )?.batchAllocations ?? [])
                  : []) as never,
                serialNos: l.serialNos as never,
                unitPrice: dec(l.unitPricePoisha),
                costPrice: dec(l.costPricePoisha),
                discountAmount: dec(l.discountPoisha),
                lineTotal: dec(l.lineTotalPoisha),
              })),
            },
          },
        });

        if (lines.some((l) => l.product.trackSerial)) {
          const createdItems = await tx.saleItem.findMany({
            where: { saleId: sale.id },
            orderBy: { createdAt: 'asc' },
            select: { id: true },
          });
          for (let i = 0; i < lines.length; i++) {
            const line = lines[i]!;
            if (!line.product.trackSerial) continue;
            await markSerialsSold(tx, {
              tenantId: user.tenantId,
              serialNos: line.serialNos,
              saleId: sale.id,
              saleItemId: createdItems[i]?.id ?? '',
              warrantyMonths: line.product.warrantyMonths,
            });
          }
        }
        for (const m of movements) {
          await tx.stockMovement.create({
            data: {
              tenantId: user.tenantId,
              branchId: branch.id,
              productId: m.productId,
              variantId: m.variantId,
              type: 'SALE',
              quantityDelta: -m.qty,
              balanceAfter: m.after,
              batchId: m.batchAllocations[0]?.batchId ?? null,
              reason: `Sale ${invoiceNo}`,
              referenceType: 'Sale',
              referenceId: sale.id,
              createdByMembershipId: user.membershipId,
            },
          });
          if (settings.lowStockAlerts && m.before > m.reorderLevel && m.after <= m.reorderLevel) {
            await createNotification(tx, {
              tenantId: user.tenantId,
              type: 'LOW_STOCK',
              severity: 'WARNING',
              title: `Low stock: ${m.name}`,
              body: `${m.name} is down to ${m.after} at ${branch.name} (reorder level ${m.reorderLevel}).`,
              entityType: 'Product',
              entityId: m.productId,
              dedupeKey: `low-stock:${branch.id}:${m.productId}:${m.variantId ?? 'base'}:${dhakaDateOf(new Date())}`,
              metadata: {
                productId: m.productId,
                variantId: m.variantId,
                branchId: branch.id,
                quantity: m.after,
              },
            });
          }
        }

        // Record money actually received (cash reduced by change given).
        let changeLeft = change;
        for (const entry of tenderedEntries) {
          let recorded = entry.poisha;
          if (entry.method === 'CASH' && changeLeft > 0) {
            const cut = Math.min(recorded, changeLeft);
            recorded -= cut;
            changeLeft -= cut;
          }
          if (recorded <= 0) continue;
          if (entry.bankAccountId) {
            await applyBankDelta(tx, user.tenantId, entry.bankAccountId, recorded);
          }
          await tx.payment.create({
            data: {
              tenantId: user.tenantId,
              direction: 'IN',
              method: entry.method,
              amount: dec(recorded),
              saleId: sale.id,
              customerId: customer?.id ?? null,
              bankAccountId: entry.bankAccountId ?? null,
              createdByMembershipId: user.membershipId,
              reference: entry.reference?.trim() || null,
            },
          });
        }

        // Stored-value debit (row-locked, balance re-validated): gift
        // cards first, then wallet — same lock order as sale void.
        if (giftTenders.length > 0) {
          await redeemGiftCards(tx, {
            tenantId: user.tenantId,
            saleId: sale.id,
            invoiceNo,
            tenders: giftTenders,
            createdByMembershipId: user.membershipId,
          });
        }
        if (walletTotal > 0 && customer) {
          await spendWallet(tx, {
            tenantId: user.tenantId,
            customerId: customer.id,
            saleId: sale.id,
            invoiceNo,
            amountPoisha: walletTotal,
            createdByMembershipId: user.membershipId,
          });
        }

        await tx.invoice.create({
          data: {
            tenantId: user.tenantId,
            saleId: sale.id,
            invoiceNo,
            status: due === 0 ? 'PAID' : 'ISSUED',
            subtotal: dec(subtotal),
            taxAmount: dec(taxAmount),
            totalAmount: dec(total),
            paidAmount: dec(paid),
            dueAmount: dec(due),
          },
        });
        // Exchange / trade-in stock-in: auto-create a "(Used)" product
        // (cost = exchange value, category "Used / Trade-in") or link the
        // chosen product, then +1 with an EXCHANGE_IN ledger movement.
        // Record-only exchanges create no product and move no stock.
        for (let i = 0; i < exchangeInputs.length; i++) {
          const e = exchangeInputs[i]!;
          let stockProductId: string | null = null;
          let autoCreatedProduct = false;
          if (e.addToStock) {
            if (e.productId) {
              stockProductId = e.productId;
            } else {
              let unit = await tx.unit.findFirst({
                where: { tenantId: user.tenantId, shortCode: 'pcs' },
              });
              if (!unit) {
                unit = await tx.unit.create({
                  data: { tenantId: user.tenantId, name: 'Piece', shortCode: 'pcs' },
                });
              }
              let category = await tx.category.findFirst({
                where: { tenantId: user.tenantId, name: 'Used / Trade-in' },
              });
              if (!category) {
                category = await tx.category.create({
                  data: { tenantId: user.tenantId, name: 'Used / Trade-in' },
                });
              } else if (category.deletedAt || !category.isActive) {
                category = await tx.category.update({
                  where: { id: category.id },
                  data: { deletedAt: null, isActive: true },
                });
              }
              let brandId: string | null = null;
              if (e.brand) {
                let brand = await tx.brand.findFirst({
                  where: { tenantId: user.tenantId, name: e.brand },
                });
                if (!brand) {
                  brand = await tx.brand.create({
                    data: { tenantId: user.tenantId, name: e.brand },
                  });
                } else if (brand.deletedAt || !brand.isActive) {
                  brand = await tx.brand.update({
                    where: { id: brand.id },
                    data: { deletedAt: null, isActive: true },
                  });
                }
                brandId = brand.id;
              }
              const description = [
                e.model ? `Model: ${e.model}` : null,
                e.imeiSerial ? `IMEI/Serial: ${e.imeiSerial}` : null,
                e.condition ? `Condition: ${e.condition}` : null,
                `Trade-in against ${invoiceNo}`,
              ]
                .filter(Boolean)
                .join(' · ');
              const used = await tx.product.create({
                data: {
                  tenantId: user.tenantId,
                  categoryId: category.id,
                  brandId,
                  unitId: unit.id,
                  name: `(Used) ${e.name}`,
                  sku: `EX-${invoiceNo}-${i + 1}`,
                  description,
                  costPricePoisha: e.valuePoisha,
                  salePricePoisha: e.resalePricePoisha ?? e.valuePoisha,
                  trackStock: true,
                },
              });
              stockProductId = used.id;
              autoCreatedProduct = true;
            }
          }
          const exchange = await tx.saleExchange.create({
            data: {
              tenantId: user.tenantId,
              saleId: sale.id,
              branchId: branch.id,
              customerId: customer?.id ?? null,
              productId: stockProductId,
              autoCreatedProduct,
              name: e.name,
              brand: e.brand,
              model: e.model,
              imeiSerial: e.imeiSerial,
              condition: e.condition,
              exchangeValue: dec(e.valuePoisha),
              addToStock: e.addToStock,
              status: e.addToStock ? 'IN_STOCK' : 'RECORD_ONLY',
              createdByMembershipId: user.membershipId,
            },
          });
          if (e.addToStock && stockProductId) {
            const { after } = await applyStockDelta(tx, {
              tenantId: user.tenantId,
              location: { branchId: branch.id },
              productId: stockProductId,
              variantId: null,
              delta: 1,
              allowNegative: true, // inbound
              label: e.name,
            });
            await tx.stockMovement.create({
              data: {
                tenantId: user.tenantId,
                branchId: branch.id,
                productId: stockProductId,
                type: 'EXCHANGE_IN',
                quantityDelta: 1,
                balanceAfter: after,
                reason: `Exchange / trade-in against ${invoiceNo}`,
                referenceType: 'SaleExchange',
                referenceId: exchange.id,
                createdByMembershipId: user.membershipId,
              },
            });
          }
        }

        let deliveryNumber: string | null = null;
        if (deliveryInput) {
          const delivery = await createDeliveryInTx(tx, user.tenantId, user.membershipId, {
            branchId: branch.id,
            saleId: sale.id,
            customerId: customer?.id ?? null,
            riderEmployeeId: deliveryRider?.id ?? null,
            riderName: deliveryInput.riderName?.trim() || deliveryRider?.name || null,
            riderPhone: deliveryInput.riderPhone?.trim() || deliveryRider?.phone || null,
            customerName:
              deliveryInput.customerName?.trim() || customer?.name || 'Walk-in customer',
            customerPhone: deliveryInput.customerPhone?.trim() || customer?.phone || null,
            address: deliveryInput.address.trim(),
            area: deliveryInput.area?.trim() || null,
            city: deliveryInput.city?.trim() || null,
            itemsNote: `Invoice ${invoiceNo}`,
            deliveryChargePoisha,
            codAmountPoisha: due,
            scheduledAt: deliveryInput.scheduledAt ? new Date(deliveryInput.scheduledAt) : null,
            timeSlot: deliveryInput.timeSlot ?? null,
            note: deliveryInput.note ?? null,
          });
          deliveryNumber = delivery.number;
        }

        let emiNumber: string | null = null;
        if (emi) {
          const plan = await createEmiPlanInTx(tx, user.tenantId, user.membershipId, {
            branchId: branch.id,
            saleId: sale.id,
            customerId: customer?.id ?? null,
            emi,
          });
          emiNumber = plan.number;
        }

        await tx.auditLog.create({
          data: {
            tenantId: user.tenantId,
            actorUserId: user.userId,
            action: 'sale.create',
            entityType: 'Sale',
            entityId: sale.id,
            metadata: {
              invoiceNo,
              branchId: branch.id,
              total: dec(total),
              ...(groupDiscountPercent > 0
                ? { customerGroup: customer?.group?.name, groupDiscountPercent }
                : {}),
              paid: dec(paid),
              due: dec(due),
              ...(loyalty.points > 0 || loyaltyEarned > 0
                ? { loyaltyRedeemed: loyalty.points, loyaltyEarned }
                : {}),
              ...(coupon
                ? { couponCode: coupon.code, couponDiscount: dec(coupon.discountPoisha) }
                : {}),
              ...(exchangeTotal > 0
                ? { exchangeAmount: dec(exchangeTotal), exchangeItems: exchangeInputs.length }
                : {}),
              ...(giftCardTotal > 0 ? { giftCardAmount: dec(giftCardTotal) } : {}),
              ...(walletTotal > 0 ? { walletAmount: dec(walletTotal) } : {}),
              ...(deliveryNumber
                ? { deliveryNumber, deliveryCharge: dec(deliveryChargePoisha) }
                : {}),
              ...(emi && emiNumber
                ? {
                    emiNumber,
                    emiBank: emi.bank.name,
                    emiTenureMonths: emi.tenureMonths,
                    emiAmount: dec(emiTotal),
                    emiMonthly: dec(emi.math.monthlyEmiPoisha),
                  }
                : {}),
              ...(salesperson
                ? {
                    salespersonEmployeeId: salesperson.id,
                    salespersonName: salesperson.name,
                    commissionAmount: dec(commission.commissionPoisha),
                  }
                : {}),
              items: lines.length,
              ...(options.offlineMeta
                ? {
                    offline: true,
                    deviceId: options.offlineMeta.deviceId ?? null,
                    clientCreatedAt: options.offlineMeta.clientCreatedAt?.toISOString() ?? null,
                    supersedesKey: options.offlineMeta.supersedesKey ?? null,
                    forceOversell: options.offlineMeta.forceOversell === true,
                    forceReason: options.offlineMeta.forceReason ?? null,
                  }
                : {}),
            },
          },
        });
        if (coupon) {
          await tx.auditLog.create({
            data: {
              tenantId: user.tenantId,
              actorUserId: user.userId,
              action: 'coupon.redeem',
              entityType: 'Coupon',
              entityId: coupon.id,
              metadata: {
                code: coupon.code,
                invoiceNo,
                saleId: sale.id,
                discount: dec(coupon.discountPoisha),
              },
            },
          });
        }
        // Phase 14: forced oversell gets its own audit row in the SAME
        // transaction as the sale, with the manager's reason.
        if (options.offlineMeta?.forceOversell) {
          await tx.auditLog.create({
            data: {
              tenantId: user.tenantId,
              actorUserId: user.userId,
              action: 'sale.offline_sync.force',
              entityType: 'Sale',
              entityId: sale.id,
              metadata: {
                invoiceNo,
                branchId: branch.id,
                deviceId: options.offlineMeta.deviceId ?? null,
                clientCreatedAt: options.offlineMeta.clientCreatedAt?.toISOString() ?? null,
                supersedesKey: options.offlineMeta.supersedesKey ?? null,
                forceReason: options.offlineMeta.forceReason ?? null,
                actorRole: user.role,
                movements: movements.map((m) => ({
                  productId: m.productId,
                  variantId: m.variantId,
                  name: m.name,
                  before: m.before,
                  after: m.after,
                })),
              },
            },
          });
        }
        return sale.id;
      });
      const sale = await this.detail(user, saleId);
      if (paidMoney > 0 || emiTotal > 0) {
        await this.notifications.notifyRolesSafe(user.tenantId, ['OWNER', 'ADMIN', 'MANAGER'], {
          type: 'PAYMENT_RECEIVED',
          severity: 'INFO',
          title: `Payment received: ${bdtTaka(dec(paidMoney))} (${sale.invoiceNo})`,
          body: `POS sale ${sale.invoiceNo} collected ${bdtTaka(dec(paidMoney))} of ${bdtTaka(sale.totalAmount)}${exchangeTotal > 0 ? ` plus ${bdtTaka(dec(exchangeTotal))} exchange` : ''}${storedValueTotal > 0 ? ` plus ${bdtTaka(dec(storedValueTotal))} gift card/wallet` : ''}${emiTotal > 0 ? ` plus ${bdtTaka(dec(emiTotal))} bank EMI (settlement pending)` : ''}${Number(sale.dueAmount) > 0 ? `, due ${bdtTaka(sale.dueAmount)}` : ''}.`,
          entityType: 'Sale',
          entityId: sale.id,
          dedupeKey: `sale-payment:${sale.id}`,
          metadata: { invoiceNo: sale.invoiceNo, paidAmount: sale.paidAmount },
        });
      }
      return { sale, replayed: false };
    } catch (error) {
      // Concurrent duplicate submit: unique (tenantId, idempotencyKey).
      const code = (error as { code?: string })?.code;
      if (code === 'P2002') {
        const raced = await this.tenant(user).sale.findFirst({
          where: { idempotencyKey },
          select: { id: true, idempotencyPayloadHash: true },
        });
        if (raced) {
          if (raced.idempotencyPayloadHash && raced.idempotencyPayloadHash !== payloadHash) {
            throw new ConflictException('Idempotency key already used with a different payload');
          }
          return { sale: await this.detail(user, raced.id), replayed: true };
        }
      }
      throw error;
    }
  }

  async list(user: AuthenticatedUser, query: ListSalesQueryDto) {
    const allowed = await this.branchAccess.allowedBranchIds(user);
    if (query.branchId) await this.branchAccess.assertBranchAccess(user, query.branchId);
    const from = query.from ? new Date(query.from) : undefined;
    const to = query.to ? new Date(query.to) : undefined;
    if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) {
      throw new BadRequestException('from/to must be valid ISO dates');
    }
    const where = {
      deletedAt: null,
      ...(query.branchId
        ? { branchId: query.branchId }
        : allowed !== null
          ? { branchId: { in: allowed } }
          : {}),
      ...(query.customerId ? { customerId: query.customerId } : {}),
      ...(query.status ? { status: query.status as never } : {}),
      ...(query.search
        ? { invoiceNo: { contains: query.search, mode: 'insensitive' as const } }
        : {}),
      ...(from || to
        ? { soldAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } }
        : {}),
    };
    const db = this.tenant(user);
    const [items, total] = await Promise.all([
      db.sale.findMany({
        where,
        orderBy: { soldAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: {
          customer: { select: { id: true, name: true, phone: true } },
          branch: { select: { id: true, name: true, code: true } },
          salesperson: { select: { id: true, name: true, designation: true } },
          _count: { select: { items: true } },
        },
      }),
      db.sale.count({ where }),
    ]);
    return {
      items: items.map((s) => serializeSale(s)),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async get(user: AuthenticatedUser, saleId: string) {
    return this.detail(user, saleId);
  }

  /**
   * Exchange / trade-in register: every traded-in item with its resale
   * status. Stored status is IN_STOCK / RECORD_ONLY / REVERSED; RESOLD is
   * computed (unit gone from branch stock AND a later non-cancelled sale
   * line exists for the stock product), OUT_OF_STOCK when the unit left
   * stock without a resale line (adjustment/transfer).
   */
  async listExchanges(user: AuthenticatedUser, query: ListExchangesQueryDto) {
    const allowed = await this.branchAccess.allowedBranchIds(user);
    if (query.branchId) await this.branchAccess.assertBranchAccess(user, query.branchId);
    const search = query.search?.trim();
    const where = {
      ...(query.branchId
        ? { branchId: query.branchId }
        : allowed !== null
          ? { branchId: { in: allowed } }
          : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' as const } },
              { brand: { contains: search, mode: 'insensitive' as const } },
              { model: { contains: search, mode: 'insensitive' as const } },
              { imeiSerial: { contains: search, mode: 'insensitive' as const } },
              { sale: { invoiceNo: { contains: search, mode: 'insensitive' as const } } },
            ],
          }
        : {}),
    };
    const db = this.tenant(user);
    const include = {
      sale: { select: { id: true, invoiceNo: true, soldAt: true } },
      customer: { select: { id: true, name: true, phone: true } },
      branch: { select: { id: true, name: true } },
      product: { select: { id: true, name: true, sku: true } },
    } as const;

    // RESOLD is computed, so that filter runs over the IN_STOCK set in
    // memory (capped); stored-status filters page in the database.
    const storedStatus = query.status === 'RESOLD' ? 'IN_STOCK' : query.status;
    const rows = await db.saleExchange.findMany({
      where: { ...where, ...(storedStatus ? { status: storedStatus as never } : {}) },
      orderBy: { createdAt: 'desc' },
      ...(query.status === 'RESOLD'
        ? { take: 1000 }
        : { skip: (query.page - 1) * query.pageSize, take: query.pageSize }),
      include,
    });
    const total =
      query.status === 'RESOLD'
        ? rows.length
        : await db.saleExchange.count({
            where: { ...where, ...(storedStatus ? { status: storedStatus as never } : {}) },
          });

    const inStock = rows.filter((r) => r.status === 'IN_STOCK' && r.productId);
    const productIds = [...new Set(inStock.map((r) => r.productId!))];
    const [stocks, resaleLines] = await Promise.all([
      productIds.length
        ? db.branchStock.findMany({
            where: { productId: { in: productIds }, variantId: null },
            select: { branchId: true, productId: true, quantity: true },
          })
        : Promise.resolve([]),
      productIds.length
        ? db.saleItem.findMany({
            where: {
              productId: { in: productIds },
              sale: { status: { in: ['COMPLETED', 'PARTIALLY_RETURNED', 'RETURNED'] } },
            },
            select: { productId: true, sale: { select: { createdAt: true } } },
          })
        : Promise.resolve([]),
    ]);
    const stockQty = new Map(stocks.map((st) => [`${st.branchId}|${st.productId}`, st.quantity]));
    const withStatus = rows.map((r) => {
      let resaleStatus: string = r.status;
      if (r.status === 'IN_STOCK' && r.productId) {
        const qty = stockQty.get(`${r.branchId}|${r.productId}`) ?? 0;
        const resold = resaleLines.some(
          (l) => l.productId === r.productId && l.sale.createdAt > r.createdAt,
        );
        resaleStatus = qty > 0 ? 'IN_STOCK' : resold ? 'RESOLD' : 'OUT_OF_STOCK';
      }
      return { ...serializeExchange(r), resaleStatus };
    });
    const filtered =
      query.status === 'RESOLD'
        ? withStatus.filter((r) => r.resaleStatus === 'RESOLD')
        : withStatus;
    const items =
      query.status === 'RESOLD'
        ? filtered.slice((query.page - 1) * query.pageSize, query.page * query.pageSize)
        : filtered;

    const [agg, inStockAgg] = await Promise.all([
      db.saleExchange.aggregate({ where, _count: true, _sum: { exchangeValue: true } }),
      db.saleExchange.aggregate({
        where: { ...where, status: 'IN_STOCK' },
        _count: true,
        _sum: { exchangeValue: true },
      }),
    ]);
    return {
      items,
      total: query.status === 'RESOLD' ? filtered.length : total,
      page: query.page,
      pageSize: query.pageSize,
      summary: {
        count: agg._count,
        totalValue: Number(agg._sum.exchangeValue ?? 0).toFixed(2),
        inStockCount: inStockAgg._count,
        inStockValue: Number(inStockAgg._sum.exchangeValue ?? 0).toFixed(2),
      },
    };
  }

  /**
   * Sales return. Refund value per line is proportional:
   *   (returnedQty / soldQty) × lineTotal × totalAmount/(subtotal−discount)
   * i.e. the customer gets back what they effectively paid for those units,
   * including their share of invoice discount and VAT. Settlement order:
   * outstanding due is reduced first (customer baki down), any remainder is
   * paid out as a Payment OUT in refundMethod (default CASH).
   */
  async createReturn(
    user: AuthenticatedUser,
    saleId: string,
    dto: CreateReturnDto,
    opts: {
      idempotencyKey?: string;
      payloadHash?: string;
      /** Offline manual reference: resolve sale by invoice number in tenant. */
      invoiceNo?: string;
    } = {},
  ) {
    const refundMethod = dto.refundMethod ?? 'CASH';
    if (!saleId && opts.invoiceNo) {
      const found = await this.tenant(user).sale.findFirst({
        where: { invoiceNo: opts.invoiceNo.trim(), deletedAt: null },
        select: { id: true },
      });
      if (!found) throw new NotFoundException(`Sale not found for invoice ${opts.invoiceNo}`);
      saleId = found.id;
    }
    if (opts.idempotencyKey) {
      const existing = await this.tenant(user).saleReturn.findFirst({
        where: { idempotencyKey: opts.idempotencyKey },
        select: {
          id: true,
          saleId: true,
          idempotencyPayloadHash: true,
          refundAmount: true,
          dueReduced: true,
        },
      });
      if (existing) {
        if (
          existing.idempotencyPayloadHash &&
          opts.payloadHash &&
          existing.idempotencyPayloadHash !== opts.payloadHash
        ) {
          throw new ConflictException('Idempotency key already used with a different payload');
        }
        const sale = await this.detail(user, existing.saleId);
        return {
          returnId: existing.id,
          sale,
          replayed: true,
          refundAmount: existing.refundAmount.toFixed(2),
          dueReduced: existing.dueReduced.toFixed(2),
        };
      }
    }
    if (refundMethod === 'CREDIT') {
      throw new BadRequestException('Refund method cannot be CREDIT');
    }
    assertMethodBankAccount(refundMethod, dto.bankAccountId);
    const resultId = await this.prisma.db.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "Sale" WHERE "id" = ${saleId} AND "tenantId" = ${user.tenantId} FOR UPDATE`;
      if (!locked[0]) throw new NotFoundException('Sale not found');
      const sale = await tx.sale.findFirst({
        where: { id: saleId, tenantId: user.tenantId },
        include: {
          items: {
            include: {
              product: {
                select: { trackStock: true, name: true, trackBatchExpiry: true, trackSerial: true },
              },
            },
          },
        },
      });
      if (!sale || sale.deletedAt) throw new NotFoundException('Sale not found');
      await this.branchAccess.assertBranchAccess(user, sale.branchId);
      if (sale.status !== 'COMPLETED' && sale.status !== 'PARTIALLY_RETURNED') {
        throw new UnprocessableEntityException(`Cannot return a ${sale.status} sale`);
      }
      const itemById = new Map(sale.items.map((i) => [i.id, i]));
      const seen = new Set<string>();
      let refundTotal = 0;
      const returnLines: {
        saleItemId: string;
        productId: string;
        variantId: string | null;
        productName: string;
        quantity: number;
        amountPoisha: number;
        trackStock: boolean;
        trackBatchExpiry: boolean;
        trackSerial: boolean;
        batchAllocations: BatchAllocation[] | null;
        serialNos: string[];
      }[] = [];
      const taxable = poishaOf(sale.subtotal) - poishaOf(sale.discountAmount);
      const totalPoisha = poishaOf(sale.totalAmount);
      for (const entry of dto.items) {
        if (entry.saleItemId && seen.has(entry.saleItemId)) {
          throw new BadRequestException('Duplicate saleItemId in return items');
        }
        if (!entry.saleItemId && !entry.productId) {
          throw new BadRequestException('Return item needs saleItemId or productId');
        }
        const item = entry.saleItemId
          ? itemById.get(entry.saleItemId)
          : sale.items.find(
              (i) =>
                i.productId === entry.productId &&
                (entry.variantId ? i.variantId === entry.variantId : !i.variantId) &&
                !seen.has(i.id),
            );
        if (!item)
          throw new NotFoundException(
            `Sale item not found: ${entry.saleItemId ?? entry.productId ?? 'unknown'}`,
          );
        seen.add(item.id);
        const returnable = item.quantity - item.returnedQuantity;
        if (entry.quantity > returnable) {
          throw new UnprocessableEntityException(
            `Cannot return ${entry.quantity} of ${item.productName}; only ${returnable} returnable`,
          );
        }
        const lineShare =
          taxable > 0
            ? Math.round(
                (poishaOf(item.lineTotal) * entry.quantity * totalPoisha) /
                  (item.quantity * taxable),
              )
            : 0;
        refundTotal += lineShare;
        returnLines.push({
          saleItemId: item.id,
          productId: item.productId,
          variantId: item.variantId,
          productName: item.productName,
          quantity: entry.quantity,
          amountPoisha: lineShare,
          trackStock: item.product.trackStock,
          trackBatchExpiry: item.product.trackBatchExpiry,
          trackSerial: item.product.trackSerial,
          batchAllocations: (item.batchAllocations as BatchAllocation[] | null) ?? null,
          serialNos: Array.isArray(item.serialNos) ? (item.serialNos as string[]) : [],
        });
      }
      const alreadyReturned = poishaOf(sale.returnedAmount);
      refundTotal = Math.min(refundTotal, Math.max(0, totalPoisha - alreadyReturned));

      // Restock the SAME (product, variant) identity that was sold
      // (aggregated, sorted locks).
      const restock = new Map<
        string,
        { productId: string; variantId: string | null; name: string; qty: number }
      >();
      for (const line of returnLines) {
        if (!line.trackStock) continue;
        const key = `${line.productId}|${line.variantId ?? ''}`;
        const prev = restock.get(key);
        if (prev) prev.qty += line.quantity;
        else
          restock.set(key, {
            productId: line.productId,
            variantId: line.variantId,
            name: line.productName,
            qty: line.quantity,
          });
      }
      for (const key of [...restock.keys()].sort()) {
        const entry = restock.get(key)!;
        const { after } = await applyStockDelta(tx, {
          tenantId: user.tenantId,
          location: { branchId: sale.branchId },
          productId: entry.productId,
          variantId: entry.variantId,
          delta: entry.qty,
          allowNegative: true, // inbound restock
          label: entry.name,
        });
        await tx.stockMovement.create({
          data: {
            tenantId: user.tenantId,
            branchId: sale.branchId,
            productId: entry.productId,
            variantId: entry.variantId,
            type: 'RETURN_IN',
            quantityDelta: entry.qty,
            balanceAfter: after,
            reason: dto.reason?.trim() || `Return against ${sale.invoiceNo}`,
            referenceType: 'Sale',
            referenceId: sale.id,
            createdByMembershipId: user.membershipId,
          },
        });
      }
      for (const line of returnLines) {
        if (line.trackStock && line.trackBatchExpiry) {
          await restockBatches(tx, {
            tenantId: user.tenantId,
            productId: line.productId,
            variantId: line.variantId,
            branchId: sale.branchId,
            quantity: line.quantity,
            allocations: line.batchAllocations,
          });
        }
        if (line.trackSerial) {
          await returnSerials(tx, {
            tenantId: user.tenantId,
            serialNos: line.serialNos,
            quantity: line.quantity,
          });
        }
        await tx.saleItem.update({
          where: { id: line.saleItemId },
          data: { returnedQuantity: { increment: line.quantity } },
        });
      }

      const dueBefore = poishaOf(sale.dueAmount);
      const paidBefore = poishaOf(sale.paidAmount);
      const dueReduced = Math.min(refundTotal, dueBefore);
      const refundCash = refundTotal - dueReduced;
      const dueAfter = dueBefore - dueReduced;
      const paidAfter = Math.max(0, paidBefore - refundCash);
      // Commission clawback: proportional to the returned share of the
      // sale total, cumulative-rounded (full return reverses exactly).
      const commissionClawNow = commissionClawbackPoisha(
        poishaOf(sale.commissionAmount),
        alreadyReturned,
        alreadyReturned + refundTotal,
        totalPoisha,
      );
      const fullyReturned = sale.items.every((item) => {
        const returnedNow = returnLines.find((l) => l.saleItemId === item.id)?.quantity ?? 0;
        return item.returnedQuantity + returnedNow >= item.quantity;
      });

      // Loyalty: proportional clawback of earned / refund of redeemed,
      // cumulative-floor so partial returns never over-adjust (full return
      // reverses exactly, matching void). Same for online + offline sync.
      const loyaltyDelta = (points: number) =>
        totalPoisha > 0
          ? roundPoints((points * (alreadyReturned + refundTotal)) / totalPoisha) -
            roundPoints((points * alreadyReturned) / totalPoisha)
          : 0;
      const pointsNet = roundPoints(
        loyaltyDelta(Number(sale.loyaltyPointsRedeemed ?? 0)) -
          loyaltyDelta(Number(sale.loyaltyPointsEarned ?? 0)),
      );
      if (sale.customerId && (dueReduced > 0 || pointsNet !== 0)) {
        const rows = await tx.$queryRaw<{ currentBalance: string; loyaltyPoints: string }[]>`
          SELECT "currentBalance"::text AS "currentBalance", "loyaltyPoints"::text AS "loyaltyPoints" FROM "Customer"
          WHERE "id" = ${sale.customerId} AND "tenantId" = ${user.tenantId} FOR UPDATE`;
        if (rows[0]) {
          await tx.customer.update({
            where: { id: sale.customerId },
            data: {
              currentBalance: dec(Math.max(0, poishaOf(rows[0].currentBalance) - dueReduced)),
              loyaltyPoints: Math.max(0, roundPoints(Number(rows[0].loyaltyPoints) + pointsNet)),
            },
          });
        }
      }
      if (refundCash > 0 && refundMethod === 'WALLET') {
        // Refund into the customer wallet: no Payment OUT (cash stays in
        // the shop as stored-value liability, collected unchanged); the
        // wallet ledger carries the credit.
        if (!sale.customerId) {
          throw new UnprocessableEntityException('Wallet refund needs a customer on the sale');
        }
        await creditWallet(tx, {
          tenantId: user.tenantId,
          customerId: sale.customerId,
          type: 'RETURN_CREDIT',
          amountPoisha: refundCash,
          saleId: sale.id,
          note: `Return refund against ${sale.invoiceNo}`,
          createdByMembershipId: user.membershipId,
        });
      } else if (refundCash > 0) {
        if (dto.bankAccountId) {
          await applyBankDelta(tx, user.tenantId, dto.bankAccountId, -refundCash);
        }
        await tx.payment.create({
          data: {
            tenantId: user.tenantId,
            direction: 'OUT',
            method: refundMethod,
            amount: dec(refundCash),
            saleId: sale.id,
            customerId: sale.customerId,
            bankAccountId: dto.bankAccountId ?? null,
            createdByMembershipId: user.membershipId,
            note: `Refund for return against ${sale.invoiceNo}`,
          },
        });
      }
      const saleReturn = await tx.saleReturn.create({
        data: {
          tenantId: user.tenantId,
          saleId: sale.id,
          amount: dec(refundTotal),
          dueReduced: dec(dueReduced),
          refundAmount: dec(refundCash),
          refundMethod: refundCash > 0 ? refundMethod : null,
          reason: dto.reason?.trim() || null,
          items: returnLines.map((l) => ({
            saleItemId: l.saleItemId,
            productId: l.productId,
            productName: l.productName,
            quantity: l.quantity,
            amount: dec(l.amountPoisha),
          })),
          createdByMembershipId: user.membershipId,
          idempotencyKey: opts.idempotencyKey ?? null,
          idempotencyPayloadHash: opts.payloadHash ?? null,
        },
      });
      await tx.sale.update({
        where: { id: sale.id },
        data: {
          status: fullyReturned ? 'RETURNED' : 'PARTIALLY_RETURNED',
          paidAmount: dec(paidAfter),
          dueAmount: dec(dueAfter),
          returnedAmount: dec(alreadyReturned + refundTotal),
          commissionClawedAmount: dec(poishaOf(sale.commissionClawedAmount) + commissionClawNow),
          paymentStatus: dueAfter > 0 ? (paidAfter > 0 ? 'PARTIALLY_PAID' : 'UNPAID') : 'PAID',
        },
      });
      await tx.invoice.updateMany({
        where: { saleId: sale.id, tenantId: user.tenantId },
        data: {
          paidAmount: dec(paidAfter),
          dueAmount: dec(dueAfter),
          status: dueAfter === 0 ? 'PAID' : 'ISSUED',
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'sale.return',
          entityType: 'Sale',
          entityId: sale.id,
          metadata: {
            invoiceNo: sale.invoiceNo,
            amount: dec(refundTotal),
            dueReduced: dec(dueReduced),
            refundAmount: dec(refundCash),
            refundMethod: refundCash > 0 ? refundMethod : null,
            ...(commissionClawNow > 0 ? { commissionClawed: dec(commissionClawNow) } : {}),
          },
        },
      });
      return { id: saleReturn.id, refundCash, dueReduced };
    });
    const sale = await this.detail(user, saleId);
    return {
      returnId: resultId.id,
      sale,
      replayed: false,
      refundAmount: dec(resultId.refundCash),
      dueReduced: dec(resultId.dueReduced),
    };
  }

  /**
   * Void a completed sale (owner/manager via sale.void): restocks every
   * line, reverses received payments as Payment OUT rows, removes the due
   * from the customer balance, voids the invoice. Sales with returns
   * cannot be voided — use returns instead.
   */
  async voidSale(user: AuthenticatedUser, saleId: string) {
    await this.prisma.db.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "Sale" WHERE "id" = ${saleId} AND "tenantId" = ${user.tenantId} FOR UPDATE`;
      if (!locked[0]) throw new NotFoundException('Sale not found');
      const sale = await tx.sale.findFirst({
        where: { id: saleId, tenantId: user.tenantId },
        include: {
          items: {
            include: {
              product: { select: { trackStock: true, trackBatchExpiry: true, trackSerial: true } },
            },
          },
          payments: { where: { direction: 'IN' } },
          exchanges: true,
          emiPlan: { include: { payments: { where: { direction: 'IN' } } } },
        },
      });
      if (!sale || sale.deletedAt) throw new NotFoundException('Sale not found');
      await this.branchAccess.assertBranchAccess(user, sale.branchId);
      if (sale.status !== 'COMPLETED') {
        throw new UnprocessableEntityException(
          `Only a COMPLETED sale can be voided (this sale is ${sale.status})`,
        );
      }
      const restock = new Map<
        string,
        { productId: string; variantId: string | null; name: string; qty: number }
      >();
      for (const item of sale.items) {
        if (!item.product.trackStock) continue;
        const key = `${item.productId}|${item.variantId ?? ''}`;
        const prev = restock.get(key);
        if (prev) prev.qty += item.quantity;
        else
          restock.set(key, {
            productId: item.productId,
            variantId: item.variantId,
            name: item.productName,
            qty: item.quantity,
          });
      }
      for (const key of [...restock.keys()].sort()) {
        const entry = restock.get(key)!;
        const { after } = await applyStockDelta(tx, {
          tenantId: user.tenantId,
          location: { branchId: sale.branchId },
          productId: entry.productId,
          variantId: entry.variantId,
          delta: entry.qty,
          allowNegative: true, // inbound restock
          label: entry.name,
        });
        await tx.stockMovement.create({
          data: {
            tenantId: user.tenantId,
            branchId: sale.branchId,
            productId: entry.productId,
            variantId: entry.variantId,
            type: 'RETURN_IN',
            quantityDelta: entry.qty,
            balanceAfter: after,
            reason: `Void of sale ${sale.invoiceNo}`,
            referenceType: 'Sale',
            referenceId: sale.id,
            createdByMembershipId: user.membershipId,
          },
        });
      }
      for (const item of sale.items) {
        if (item.product.trackStock && item.product.trackBatchExpiry) {
          await restockBatches(tx, {
            tenantId: user.tenantId,
            productId: item.productId,
            variantId: item.variantId,
            branchId: sale.branchId,
            quantity: item.quantity,
            allocations: (item.batchAllocations as BatchAllocation[] | null) ?? null,
          });
        }
        if (item.product.trackSerial) {
          await returnSerials(tx, {
            tenantId: user.tenantId,
            serialNos: Array.isArray(item.serialNos) ? (item.serialNos as string[]) : [],
            quantity: item.quantity,
          });
        }
      }
      // Exchange reversal: remove the traded-in unit if it is still in
      // stock (EXCHANGE_OUT); if it was already resold/adjusted out, stock
      // is left alone. Auto-created used products with no stock and no
      // resale history are archived; linked products are never touched.
      for (const exchange of sale.exchanges) {
        if (exchange.status === 'REVERSED') continue;
        if (exchange.addToStock && exchange.productId) {
          const stock = await tx.branchStock.findFirst({
            where: {
              tenantId: user.tenantId,
              branchId: sale.branchId,
              productId: exchange.productId,
              variantId: null,
            },
            select: { quantity: true },
          });
          if (stock && stock.quantity > 0) {
            const { after } = await applyStockDelta(tx, {
              tenantId: user.tenantId,
              location: { branchId: sale.branchId },
              productId: exchange.productId,
              variantId: null,
              delta: -1,
              allowNegative: false,
              label: exchange.name,
            });
            await tx.stockMovement.create({
              data: {
                tenantId: user.tenantId,
                branchId: sale.branchId,
                productId: exchange.productId,
                type: 'EXCHANGE_OUT',
                quantityDelta: -1,
                balanceAfter: after,
                reason: `Void of sale ${sale.invoiceNo} (exchange reversed)`,
                referenceType: 'SaleExchange',
                referenceId: exchange.id,
                createdByMembershipId: user.membershipId,
              },
            });
          }
          if (exchange.autoCreatedProduct) {
            const [remaining, resaleCount] = await Promise.all([
              tx.branchStock.aggregate({
                where: { tenantId: user.tenantId, productId: exchange.productId },
                _sum: { quantity: true },
              }),
              tx.saleItem.count({
                where: { tenantId: user.tenantId, productId: exchange.productId },
              }),
            ]);
            if ((remaining._sum.quantity ?? 0) <= 0 && resaleCount === 0) {
              await tx.product.update({
                where: { id: exchange.productId },
                data: { isActive: false, deletedAt: new Date() },
              });
            }
          }
        }
        await tx.saleExchange.update({
          where: { id: exchange.id },
          data: { status: 'REVERSED', reversedAt: new Date() },
        });
      }
      // Stored-value reversal: gift-card / wallet redemptions on this
      // sale are restored with REVERSAL ledger entries (no money moves).
      await reverseStoredValueForSale(tx, {
        tenantId: user.tenantId,
        saleId: sale.id,
        invoiceNo: sale.invoiceNo,
        createdByMembershipId: user.membershipId,
      });
      for (const payment of sale.payments) {
        if (payment.bankAccountId) {
          await applyBankDelta(tx, user.tenantId, payment.bankAccountId, -poishaOf(payment.amount));
        }
        await tx.payment.create({
          data: {
            tenantId: user.tenantId,
            direction: 'OUT',
            method: payment.method,
            amount: payment.amount,
            saleId: sale.id,
            customerId: sale.customerId,
            bankAccountId: payment.bankAccountId,
            createdByMembershipId: user.membershipId,
            reference: payment.reference,
            note: `Void reversal for ${sale.invoiceNo}`,
          },
        });
      }
      const due = poishaOf(sale.dueAmount);
      const pointsBack = roundPoints(
        Number(sale.loyaltyPointsRedeemed ?? 0) - Number(sale.loyaltyPointsEarned ?? 0),
      );
      if (sale.customerId && (due > 0 || pointsBack !== 0)) {
        const rows = await tx.$queryRaw<{ currentBalance: string; loyaltyPoints: string }[]>`
          SELECT "currentBalance"::text AS "currentBalance", "loyaltyPoints"::text AS "loyaltyPoints" FROM "Customer"
          WHERE "id" = ${sale.customerId} AND "tenantId" = ${user.tenantId} FOR UPDATE`;
        if (rows[0]) {
          await tx.customer.update({
            where: { id: sale.customerId },
            data: {
              currentBalance: dec(Math.max(0, poishaOf(rows[0].currentBalance) - due)),
              // Refund redeemed, claw back earned (clamp at 0 if already spent).
              loyaltyPoints: Math.max(0, roundPoints(Number(rows[0].loyaltyPoints) + pointsBack)),
            },
          });
        }
      }
      // Coupon usage returns to the pool (floor 0) when its sale voids.
      if (sale.couponId) {
        await tx.$executeRaw`
          UPDATE "Coupon" SET "usedCount" = GREATEST(0, "usedCount" - 1), "updatedAt" = now()
          WHERE "id" = ${sale.couponId} AND "tenantId" = ${user.tenantId}`;
      }
      // Open deliveries for a voided sale are cancelled; a delivered
      // one stays as the record (its COD money is reversed above with
      // the other sale payments).
      await tx.delivery.updateMany({
        where: {
          tenantId: user.tenantId,
          saleId: sale.id,
          status: { in: ['PENDING', 'ASSIGNED', 'PICKED_UP', 'ON_THE_WAY', 'FAILED'] },
        },
        data: { status: 'CANCELLED', cancelledAt: new Date() },
      });
      // EMI plan on a voided sale: cancel it; a settlement the bank
      // already paid is reversed as a Payment OUT (emiPlanId-linked,
      // mirroring the settlement IN) so bank money nets to zero.
      if (sale.emiPlan && sale.emiPlan.settlementStatus !== 'CANCELLED') {
        // Reverse only the currently-received settlement (earlier
        // receive/undo cycles already net to zero).
        const receivedPoisha =
          sale.emiPlan.settlementStatus === 'RECEIVED'
            ? poishaOf(sale.emiPlan.settlementReceivedAmount ?? 0)
            : 0;
        const lastIn = sale.emiPlan.payments[sale.emiPlan.payments.length - 1];
        if (receivedPoisha > 0) {
          if (lastIn?.bankAccountId) {
            await applyBankDelta(tx, user.tenantId, lastIn.bankAccountId, -receivedPoisha);
          }
          await tx.payment.create({
            data: {
              tenantId: user.tenantId,
              direction: 'OUT',
              method: 'BANK',
              amount: dec(receivedPoisha),
              emiPlanId: sale.emiPlan.id,
              bankAccountId: lastIn?.bankAccountId ?? null,
              createdByMembershipId: user.membershipId,
              reference: sale.emiPlan.settlementReference,
              note: `Void reversal of EMI settlement for ${sale.invoiceNo}`,
            },
          });
        }
        await tx.emiPlan.update({
          where: { id: sale.emiPlan.id },
          data: { settlementStatus: 'CANCELLED' },
        });
      }
      await tx.sale.update({
        where: { id: sale.id },
        data: {
          status: 'CANCELLED',
          paymentStatus: 'REFUNDED',
          dueAmount: '0.00',
          // Commission fully clawed back on void.
          commissionClawedAmount: sale.commissionAmount,
        },
      });
      await tx.invoice.updateMany({
        where: { saleId: sale.id, tenantId: user.tenantId },
        data: { status: 'VOID', dueAmount: '0.00' },
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'sale.void',
          entityType: 'Sale',
          entityId: sale.id,
          metadata: {
            invoiceNo: sale.invoiceNo,
            total: Number(sale.totalAmount).toFixed(2),
            ...(sale.couponCode ? { couponCode: sale.couponCode } : {}),
            ...(poishaOf(sale.commissionAmount) > 0
              ? { commissionClawed: dec(poishaOf(sale.commissionAmount)) }
              : {}),
          },
        },
      });
    });
    return this.detail(user, saleId);
  }
}
