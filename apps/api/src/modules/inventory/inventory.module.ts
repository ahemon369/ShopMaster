import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  NotEquals,
  ValidateNested,
} from 'class-validator';
import type { Response } from 'express';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { CurrentUser, RequirePermissions } from '../../common/auth/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/auth/guards';
import { allowNegativeStock } from '../../common/business-settings';
import { takaOf, toCsv } from '../../common/csv';
import { applyStockDelta, type StockLocation } from '../../common/stock-ledger';
import { deductBatchesFefo, receiveBatch, receiveSerials } from '../../common/specialized-stock';
import { mergedBusinessSettings } from '../../common/business-settings';
import { assertPlanLimit } from '../../common/plan-limits';
import { createNotification, dhakaDateOf, Prisma } from '@shopmaster/db';
import { computeInventoryInsight } from '@shopmaster/shared';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Inventory (Phase 2 + Phase 8). Stock identity is (location, product,
 * variant): variantId null = product-level row, set = that variant's own
 * row; operations touch exactly one identity. Every change appends a
 * StockMovement ledger row and updates the cached quantity in ONE
 * transaction under a row lock. Invariant per identity:
 * quantity == SUM(deltas) == last balanceAfter. Negative balances are
 * rejected (422) unless business settings allowNegativeStock=true.
 */

/**
 * QA: stock aggregates (valuation, warehouse totals, CSV export) must match
 * the stock list, which only shows active products/variants. Archived
 * (isActive=false / deletedAt set) product or variant stock lines are
 * excluded; there is no include-archived toggle on these endpoints.
 */
const activeStockLineWhere = {
  product: { isActive: true, deletedAt: null },
  OR: [{ variantId: null }, { variant: { isActive: true, deletedAt: null } }],
};

export class AdjustStockDto {
  @ApiProperty()
  @IsString()
  branchId!: string;

  @ApiProperty()
  @IsString()
  productId!: string;

  @ApiPropertyOptional({ description: 'Variant whose stock row to adjust (Phase 8)' })
  @IsOptional()
  @IsString()
  variantId?: string;

  @ApiProperty({ example: 10, description: 'Signed delta; must not be 0' })
  @IsInt()
  @NotEquals(0)
  quantityDelta!: number;

  @ApiProperty({ example: 'Damaged stock removed' })
  @IsString()
  @MinLength(3)
  @MaxLength(255)
  reason!: string;
}

export class StockInOutDto {
  @ApiProperty()
  @IsString()
  branchId!: string;

  @ApiProperty()
  @IsString()
  productId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  variantId?: string;

  @ApiProperty({ example: 20, description: 'Positive quantity' })
  @IsInt()
  @Min(1)
  @Max(1000000)
  quantity!: number;

  @ApiPropertyOptional({ example: 'Supplier delivery received' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  reason?: string;

  @ApiPropertyOptional({ example: 'PURCHASE' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  referenceType?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(128)
  referenceId?: string;

  @ApiPropertyOptional({ description: 'Phase 11 pharmacy batch number (stock-in)' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  batchNo?: string;
  @ApiPropertyOptional({ description: 'Phase 11 batch expiry ISO date' })
  @IsOptional()
  @IsString()
  expiryDate?: string;
  @ApiPropertyOptional({
    type: [String],
    description: 'Phase 11 serial/IMEI list (stock-in, serial-tracked)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @IsString({ each: true })
  serialNos?: string[];
}

export class WarehouseStockInOutDto {
  @ApiProperty()
  @IsString()
  warehouseId!: string;

  @ApiProperty()
  @IsString()
  productId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  variantId?: string;

  @ApiProperty({ example: 20, description: 'Positive quantity' })
  @IsInt()
  @Min(1)
  @Max(1000000)
  quantity!: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  reason?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  referenceType?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(128)
  referenceId?: string;

  @ApiPropertyOptional({ description: 'Phase 11 pharmacy batch number (stock-in)' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  batchNo?: string;
  @ApiPropertyOptional({ description: 'Phase 11 batch expiry ISO date' })
  @IsOptional()
  @IsString()
  expiryDate?: string;
  @ApiPropertyOptional({
    type: [String],
    description: 'Phase 11 serial/IMEI list (stock-in, serial-tracked)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @IsString({ each: true })
  serialNos?: string[];
}

export class CreateWarehouseDto {
  @ApiProperty({ example: 'Central Warehouse' })
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  name!: string;

  @ApiProperty({ example: 'WH-01', description: 'Unique per tenant' })
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  code!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  address?: string;

  @ApiPropertyOptional({ description: 'Optional branch this warehouse belongs to' })
  @IsOptional()
  @IsString()
  branchId?: string;
}

export class UpdateWarehouseDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  code?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  address?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  branchId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class TransferLocationDto {
  @ApiProperty({ enum: ['BRANCH', 'WAREHOUSE'] })
  @IsEnum(['BRANCH', 'WAREHOUSE'])
  type!: 'BRANCH' | 'WAREHOUSE';

  @ApiProperty()
  @IsString()
  id!: string;
}

export class TransferItemDto {
  @ApiProperty()
  @IsString()
  productId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  variantId?: string;

  @ApiProperty({ example: 5 })
  @IsInt()
  @Min(1)
  @Max(1000000)
  quantity!: number;
}

export class CreateTransferDto {
  @ApiProperty({ type: TransferLocationDto })
  @ValidateNested()
  @Type(() => TransferLocationDto)
  from!: TransferLocationDto;

  @ApiProperty({ type: TransferLocationDto })
  @ValidateNested()
  @Type(() => TransferLocationDto)
  to!: TransferLocationDto;

  @ApiProperty({ type: [TransferItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => TransferItemDto)
  items!: TransferItemDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class InventoryQueryDto {
  @ApiPropertyOptional({ description: 'Defaults to main branch (or first allowed branch)' })
  @IsOptional()
  @IsString()
  branchId?: string;
}

export class ExpiryQueryDto {
  @ApiPropertyOptional({ description: 'Omit for all allowed branches + warehouses' })
  @IsOptional()
  @IsString()
  branchId?: string;
  @ApiPropertyOptional({ enum: ['expired', '7', '30', '90', 'all'], default: '90' })
  @IsOptional()
  @IsEnum(['expired', '7', '30', '90', 'all'])
  bucket?: string;
}

export class InsightsQueryDto {
  @ApiPropertyOptional({ description: 'Omit for all allowed branches combined' })
  @IsOptional()
  @IsString()
  branchId?: string;
  @ApiPropertyOptional({
    enum: [30, 60, 90],
    default: 60,
    description: 'Dead-stock window (days without a sale)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsIn([30, 60, 90])
  deadDays = 60;
  @ApiPropertyOptional({ default: 7, description: 'Supplier lead time in days' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(60)
  leadDays = 7;
  @ApiPropertyOptional({ default: 3, description: 'Safety-stock days added to lead time' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(30)
  safetyDays = 3;
  @ApiPropertyOptional({ default: 14, description: 'Order up to this many days of velocity' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  coverDays = 14;
}

export class InsightsExportQueryDto extends InsightsQueryDto {
  @ApiPropertyOptional({ enum: ['dead', 'reorder'], default: 'dead' })
  @IsOptional()
  @IsEnum(['dead', 'reorder'])
  type?: 'dead' | 'reorder';
}

export class WarehouseInventoryQueryDto {
  @ApiPropertyOptional({ description: 'Omit to list stock across all warehouses' })
  @IsOptional()
  @IsString()
  warehouseId?: string;
}

export class ValuationQueryDto {
  @ApiPropertyOptional({ description: 'Value one branch (mutually exclusive with warehouseId)' })
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({ description: 'Value one warehouse' })
  @IsOptional()
  @IsString()
  warehouseId?: string;
}

export class InventoryExportQueryDto {
  @ApiPropertyOptional({ description: 'Export one branch; omit for all locations' })
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({ description: 'Export one warehouse' })
  @IsOptional()
  @IsString()
  warehouseId?: string;
}

export const MOVEMENT_TYPES = [
  'OPENING',
  'ADJUSTMENT_IN',
  'ADJUSTMENT_OUT',
  'PURCHASE',
  'SALE',
  'RETURN_IN',
  'RETURN_OUT',
  'TRANSFER_IN',
  'TRANSFER_OUT',
  'STOCK_IN',
  'STOCK_OUT',
] as const;

export class MovementsQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  productId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  warehouseId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  variantId?: string;

  @ApiPropertyOptional({ enum: MOVEMENT_TYPES })
  @IsOptional()
  @IsEnum(MOVEMENT_TYPES)
  type?: (typeof MOVEMENT_TYPES)[number];

  @ApiPropertyOptional({ description: 'Inclusive ISO date/datetime lower bound' })
  @IsOptional()
  @IsString()
  from?: string;

  @ApiPropertyOptional({ description: 'Inclusive ISO date/datetime upper bound' })
  @IsOptional()
  @IsString()
  to?: string;

  @ApiPropertyOptional({ description: 'Search product name / SKU / variant SKU' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @ApiPropertyOptional({ default: 50, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize = 50;
}

export class TransfersQueryDto {
  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @ApiPropertyOptional({ default: 50, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize = 50;
}

interface ProductLite {
  id: string;
  name: string;
  trackStock: boolean;
  reorderLevel: number;
  costPricePoisha: number;
  salePricePoisha: number;
  wholesalePricePoisha: number | null;
  trackBatchExpiry: boolean;
  trackSerial: boolean;
  warrantyMonths: number;
}
interface VariantLite {
  id: string;
  name: string;
  reorderLevel: number;
  costPricePoisha: number | null;
  salePricePoisha: number | null;
  wholesalePricePoisha: number | null;
  costPrice: unknown;
  salePrice: unknown;
  wholesalePrice: unknown;
  attributes: unknown;
}

const poishaOr = (poisha: number | null, decimal: unknown): number | null =>
  poisha ?? (decimal === null || decimal === undefined ? null : Math.round(Number(decimal) * 100));

function variantSizeColor(variant: { attributes: unknown } | null | undefined) {
  const attrs =
    variant?.attributes && typeof variant.attributes === 'object'
      ? (variant.attributes as Record<string, unknown>)
      : {};
  return {
    size: typeof attrs.size === 'string' ? attrs.size : null,
    color: typeof attrs.color === 'string' ? attrs.color : null,
  };
}

@Injectable()
export class InventoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccess: BranchAccessService,
  ) {}

  private tenant(user: AuthenticatedUser) {
    return this.prisma.tenant(user.tenantId);
  }

  /** Resolve + authorize the branch: explicit id, else main/first allowed. */
  private async resolveBranch(user: AuthenticatedUser, branchId?: string) {
    const allowed = await this.branchAccess.allowedBranchIds(user);
    if (branchId) {
      await this.branchAccess.assertBranchAccess(user, branchId);
      const branch = await this.tenant(user).branch.findFirst({
        where: { id: branchId, deletedAt: null },
        select: { id: true, name: true, code: true },
      });
      if (!branch) throw new NotFoundException('Branch not found');
      return branch;
    }
    const branch = await this.tenant(user).branch.findFirst({
      where: {
        deletedAt: null,
        ...(allowed !== null ? { id: { in: allowed } } : {}),
      },
      orderBy: [{ isMain: 'desc' }, { name: 'asc' }],
      select: { id: true, name: true, code: true },
    });
    if (!branch) throw new NotFoundException('No branch available');
    return branch;
  }

  private async assertWarehouse(user: AuthenticatedUser, warehouseId: string) {
    const warehouse = await this.tenant(user).warehouse.findFirst({
      where: { id: warehouseId, deletedAt: null },
    });
    if (!warehouse) throw new NotFoundException('Warehouse not found');
    await this.assertWarehouseAccess(user, warehouse);
    return warehouse;
  }

  /** Branch-restricted users only touch warehouses linked to their branch
   * (or unlinked warehouses). */
  private async assertWarehouseAccess(
    user: AuthenticatedUser,
    warehouse: { branchId: string | null },
  ) {
    if (!warehouse.branchId) return;
    const allowed = await this.branchAccess.allowedBranchIds(user);
    if (allowed !== null && !allowed.includes(warehouse.branchId)) {
      throw new ForbiddenException('You do not have access to this warehouse');
    }
  }

  private async assertProductVariant(
    user: AuthenticatedUser,
    productId: string,
    variantId?: string | null,
  ): Promise<{ product: ProductLite; variant: VariantLite | null }> {
    const product = await this.tenant(user).product.findFirst({
      where: { id: productId },
      select: {
        id: true,
        name: true,
        trackStock: true,
        reorderLevel: true,
        costPricePoisha: true,
        salePricePoisha: true,
        wholesalePricePoisha: true,
        trackBatchExpiry: true,
        trackSerial: true,
        warrantyMonths: true,
      },
    });
    if (!product) throw new NotFoundException('Product not found');
    if (!product.trackStock) {
      throw new BadRequestException('This product does not track stock');
    }
    let variant: VariantLite | null = null;
    if (variantId) {
      variant = await this.tenant(user).productVariant.findFirst({
        where: { id: variantId, productId, deletedAt: null },
        select: {
          id: true,
          name: true,
          reorderLevel: true,
          costPricePoisha: true,
          salePricePoisha: true,
          wholesalePricePoisha: true,
          costPrice: true,
          salePrice: true,
          wholesalePrice: true,
          attributes: true,
        },
      });
      if (!variant) throw new NotFoundException('Variant not found for this product');
    }
    return { product, variant };
  }

  /**
   * One ledger write inside a caller transaction: delta + movement +
   * low-stock notification (branch locations, crossing down through the
   * reorder level — variant reorder level when a variant row moves).
   */
  private async applyMovement(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    tx: any,
    user: AuthenticatedUser,
    args: {
      location: StockLocation;
      product: ProductLite;
      variant: VariantLite | null;
      delta: number;
      type: (typeof MOVEMENT_TYPES)[number];
      reason?: string | null;
      referenceType?: string | null;
      referenceId?: string | null;
      allowNegative: boolean;
    },
  ) {
    const label = args.variant ? `${args.product.name} (${args.variant.name})` : args.product.name;
    const { before, after } = await applyStockDelta(tx, {
      tenantId: user.tenantId,
      location: args.location,
      productId: args.product.id,
      variantId: args.variant?.id ?? null,
      delta: args.delta,
      allowNegative: args.allowNegative,
      label,
    });
    const movement = await tx.stockMovement.create({
      data: {
        tenantId: user.tenantId,
        branchId: args.location.branchId ?? null,
        warehouseId: args.location.warehouseId ?? null,
        productId: args.product.id,
        variantId: args.variant?.id ?? null,
        type: args.type,
        quantityDelta: args.delta,
        balanceAfter: after,
        reason: args.reason?.trim() || null,
        referenceType: args.referenceType ?? null,
        referenceId: args.referenceId ?? null,
        createdByMembershipId: user.membershipId,
      },
    });
    const reorderLevel = args.variant?.reorderLevel ?? args.product.reorderLevel;
    if (args.location.branchId && before > reorderLevel && after <= reorderLevel) {
      await createNotification(tx, {
        tenantId: user.tenantId,
        type: 'LOW_STOCK',
        severity: 'WARNING',
        title: `Low stock: ${label}`,
        body: `${label} is down to ${after} at this branch (reorder level ${reorderLevel}).`,
        entityType: 'Product',
        entityId: args.product.id,
        dedupeKey: `low-stock:${args.location.branchId}:${args.product.id}:${args.variant?.id ?? 'base'}:${dhakaDateOf(new Date())}`,
        metadata: {
          productId: args.product.id,
          variantId: args.variant?.id ?? null,
          branchId: args.location.branchId,
          quantity: after,
        },
      });
    }
    return { movement, before, after };
  }

  // ------------------------------------------------------------ stock list
  private async stockRows(
    user: AuthenticatedUser,
    location: { branchId: string } | { warehouseId: string },
  ) {
    const db = this.tenant(user);
    const [products, stocks] = await Promise.all([
      db.product.findMany({
        where: { isActive: true, trackStock: true },
        orderBy: { name: 'asc' },
        select: {
          id: true,
          name: true,
          sku: true,
          barcode: true,
          reorderLevel: true,
          costPricePoisha: true,
          salePricePoisha: true,
          wholesalePricePoisha: true,
          imageUrl: true,
          unit: { select: { shortCode: true } },
          category: { select: { id: true, name: true } },
          brand: { select: { id: true, name: true } },
          variants: {
            where: { isActive: true, deletedAt: null },
            orderBy: { name: 'asc' },
            select: {
              id: true,
              name: true,
              sku: true,
              barcode: true,
              attributes: true,
              reorderLevel: true,
              costPricePoisha: true,
              salePricePoisha: true,
              wholesalePricePoisha: true,
              costPrice: true,
              salePrice: true,
              wholesalePrice: true,
            },
          },
        },
      }),
      'branchId' in location
        ? db.branchStock.findMany({ where: { branchId: location.branchId } })
        : db.warehouseStock.findMany({ where: { warehouseId: location.warehouseId } }),
    ]);
    const quantityByKey = new Map(
      stocks.map((s) => [`${s.productId}|${s.variantId ?? ''}`, s.quantity]),
    );
    const items: Record<string, unknown>[] = [];
    for (const p of products) {
      // Product-level row first (backward-compatible shape), then one row
      // per active variant with its own quantity/prices/reorder level.
      const baseQty = quantityByKey.get(`${p.id}|`) ?? 0;
      items.push({
        productId: p.id,
        name: p.name,
        sku: p.sku,
        barcode: p.barcode,
        category: p.category,
        brand: p.brand,
        unitShortCode: p.unit.shortCode,
        imageUrl: p.imageUrl,
        costPricePoisha: p.costPricePoisha,
        salePricePoisha: p.salePricePoisha,
        wholesalePricePoisha: p.wholesalePricePoisha,
        reorderLevel: p.reorderLevel,
        ...location,
        variantId: null,
        variantName: null,
        size: null,
        color: null,
        quantity: baseQty,
        lowStock: baseQty <= p.reorderLevel,
      });
      for (const v of p.variants) {
        const qty = quantityByKey.get(`${p.id}|${v.id}`) ?? 0;
        const { size, color } = variantSizeColor(v);
        items.push({
          productId: p.id,
          name: p.name,
          sku: v.sku ?? p.sku,
          productSku: p.sku,
          barcode: v.barcode ?? p.barcode,
          category: p.category,
          brand: p.brand,
          unitShortCode: p.unit.shortCode,
          imageUrl: p.imageUrl,
          costPricePoisha: poishaOr(v.costPricePoisha, v.costPrice) ?? p.costPricePoisha,
          salePricePoisha: poishaOr(v.salePricePoisha, v.salePrice) ?? p.salePricePoisha,
          wholesalePricePoisha:
            poishaOr(v.wholesalePricePoisha, v.wholesalePrice) ?? p.wholesalePricePoisha,
          reorderLevel: v.reorderLevel,
          ...location,
          variantId: v.id,
          variantName: v.name,
          size,
          color,
          quantity: qty,
          lowStock: qty <= v.reorderLevel,
        });
      }
    }
    return items;
  }

  async list(user: AuthenticatedUser, query: InventoryQueryDto) {
    const branch = await this.resolveBranch(user, query.branchId);
    return { branch, items: await this.stockRows(user, { branchId: branch.id }) };
  }

  async lowStock(user: AuthenticatedUser, query: InventoryQueryDto) {
    const branch = await this.resolveBranch(user, query.branchId);
    const items = (await this.stockRows(user, { branchId: branch.id })).filter((i) => i.lowStock);
    return { branch, items };
  }

  /** Expiry alerts: batches with stock + expiryDate, Dhaka days-left buckets. */
  async expiryAlerts(user: AuthenticatedUser, query: ExpiryQueryDto) {
    const allowed = await this.branchAccess.allowedBranchIds(user);
    let branchFilter: Record<string, unknown> = {};
    if (query.branchId) {
      await this.branchAccess.assertBranchAccess(user, query.branchId);
      branchFilter = { branchId: query.branchId };
    } else if (allowed !== null) {
      branchFilter = { OR: [{ branchId: { in: allowed } }, { branchId: null }] };
    }
    const batches = await this.tenant(user).stockBatch.findMany({
      where: {
        quantity: { gt: 0 },
        expiryDate: { not: null },
        product: { isActive: true, deletedAt: null },
        ...branchFilter,
      },
      orderBy: [{ expiryDate: 'asc' }, { receivedAt: 'asc' }],
      take: 1000,
      include: {
        product: {
          select: { id: true, name: true, sku: true, barcode: true, costPricePoisha: true },
        },
        variant: { select: { id: true, name: true } },
        branch: { select: { id: true, name: true } },
        warehouse: { select: { id: true, name: true } },
      },
    });
    const todayMs = Date.parse(`${dhakaDateOf(new Date())}T00:00:00Z`);
    const rows = batches.map((b: any) => {
      const expiry = dhakaDateOf(b.expiryDate);
      const daysLeft = Math.round((Date.parse(`${expiry}T00:00:00Z`) - todayMs) / 86400000);
      const unitCostPoisha =
        b.costPrice != null ? Math.round(Number(b.costPrice) * 100) : b.product.costPricePoisha;
      return {
        id: b.id,
        productId: b.productId,
        productName: b.product.name,
        sku: b.product.sku,
        barcode: b.product.barcode,
        variantName: b.variant?.name ?? null,
        batchNo: b.batchNo,
        branchId: b.branchId,
        branchName: b.branch?.name ?? null,
        warehouseName: b.warehouse?.name ?? null,
        quantity: b.quantity,
        expiryDate: expiry,
        daysLeft,
        unitCostPoisha,
        valueAtCostPoisha: unitCostPoisha * b.quantity,
        bucket:
          daysLeft < 0
            ? 'expired'
            : daysLeft <= 7
              ? '7'
              : daysLeft <= 30
                ? '30'
                : daysLeft <= 90
                  ? '90'
                  : 'later',
      };
    });
    const agg = (pred: (r: any) => boolean) => {
      const rs = rows.filter(pred);
      return {
        batches: rs.length,
        units: rs.reduce((a, r) => a + r.quantity, 0),
        valueAtCostPoisha: rs.reduce((a, r) => a + r.valueAtCostPoisha, 0),
      };
    };
    const summary = {
      expired: agg((r) => r.daysLeft < 0),
      within7: agg((r) => r.daysLeft >= 0 && r.daysLeft <= 7),
      within30: agg((r) => r.daysLeft >= 0 && r.daysLeft <= 30),
      within90: agg((r) => r.daysLeft >= 0 && r.daysLeft <= 90),
      tracked: agg(() => true),
    };
    const bucket = query.bucket ?? '90';
    // 90-day view includes expired first (most urgent); 7/30 upcoming only.
    const items = rows.filter((r) =>
      bucket === 'all'
        ? true
        : bucket === 'expired'
          ? r.daysLeft < 0
          : bucket === '90'
            ? r.daysLeft <= 90
            : r.daysLeft >= 0 && r.daysLeft <= Number(bucket),
    );
    return { bucket, today: dhakaDateOf(new Date()), summary, count: items.length, items };
  }

  /**
   * Dead stock + reorder suggestions (Step 4). Real aggregates only:
   * branch stock summed over the scoped branches, net units sold in the
   * last 30 days and last-sale date per product+variant from completed
   * sales (CANCELLED/DRAFT excluded, returns subtracted), latest known
   * supplier per product+variant from non-cancelled purchases.
   * Warehouse stock is intentionally excluded — sales happen at branches,
   * so velocity/days-left would be inflated by warehouse units.
   */
  async insights(user: AuthenticatedUser, query: InsightsQueryDto) {
    const db = this.tenant(user);
    const allowed = await this.branchAccess.allowedBranchIds(user);
    let branchId: string | null = null;
    let branchIds: string[];
    if (query.branchId) {
      branchId = (await this.resolveBranch(user, query.branchId)).id;
      branchIds = [branchId];
    } else {
      const branches = await db.branch.findMany({
        where: {
          deletedAt: null,
          isActive: true,
          ...(allowed !== null ? { id: { in: allowed } } : {}),
        },
        orderBy: [{ isMain: 'desc' }, { name: 'asc' }],
        select: { id: true, isMain: true },
      });
      branchIds = branches.map((b) => b.id);
    }
    const mainBranch = await db.branch.findFirst({
      where: {
        deletedAt: null,
        ...(allowed !== null ? { id: { in: allowed } } : {}),
      },
      orderBy: [{ isMain: 'desc' }, { name: 'asc' }],
      select: { id: true, name: true },
    });
    const params = {
      deadDays: query.deadDays,
      leadDays: query.leadDays,
      safetyDays: query.safetyDays,
      coverDays: query.coverDays,
    };
    const today = dhakaDateOf(new Date());
    const empty = {
      branchId,
      mainBranchId: mainBranch?.id ?? null,
      mainBranchName: mainBranch?.name ?? null,
      today,
      params,
      summary: {
        deadStockValuePoisha: 0,
        deadSkus: 0,
        deadUnits: 0,
        reorderCount: 0,
        estimatedReorderCostPoisha: 0,
      },
      deadStock: [] as Record<string, unknown>[],
      reorder: [] as Record<string, unknown>[],
      fastMovers: [] as Record<string, unknown>[],
    };
    if (branchIds.length === 0) return empty;

    const cutoff30 = new Date(Date.now() - 30 * 86400000);
    const branchList = Prisma.join(branchIds);
    const [products, stockGroups, saleGroups, supplierRows] = await Promise.all([
      db.product.findMany({
        where: { isActive: true, deletedAt: null, trackStock: true },
        orderBy: { name: 'asc' },
        select: {
          id: true,
          name: true,
          sku: true,
          barcode: true,
          reorderLevel: true,
          costPricePoisha: true,
          salePricePoisha: true,
          createdAt: true,
          category: { select: { id: true, name: true } },
          unit: { select: { shortCode: true } },
          variants: {
            where: { isActive: true, deletedAt: null },
            orderBy: { name: 'asc' },
            select: {
              id: true,
              name: true,
              sku: true,
              reorderLevel: true,
              costPricePoisha: true,
              salePricePoisha: true,
              costPrice: true,
              salePrice: true,
            },
          },
        },
      }),
      db.branchStock.groupBy({
        by: ['productId', 'variantId'],
        where: { branchId: { in: branchIds } },
        _sum: { quantity: true },
      }),
      this.prisma.db.$queryRaw<
        {
          productId: string;
          variantId: string | null;
          sold30: number;
          lastSoldAt: Date | null;
        }[]
      >`
        SELECT si."productId" AS "productId", si."variantId" AS "variantId",
               COALESCE(SUM(CASE WHEN s."soldAt" >= ${cutoff30}
                    THEN si."quantity" - si."returnedQuantity" ELSE 0 END), 0)::int AS "sold30",
               MAX(s."soldAt") AS "lastSoldAt"
        FROM "SaleItem" si
        JOIN "Sale" s ON s."id" = si."saleId"
        WHERE si."tenantId" = ${user.tenantId} AND s."tenantId" = ${user.tenantId}
          AND s."branchId" IN (${branchList})
          AND s."status" IN ('COMPLETED', 'PARTIALLY_RETURNED', 'RETURNED')
          AND s."deletedAt" IS NULL
        GROUP BY si."productId", si."variantId"`,
      this.prisma.db.$queryRaw<
        {
          productId: string;
          variantId: string | null;
          supplierId: string;
          supplierName: string;
          unitCost: string;
        }[]
      >`
        SELECT DISTINCT ON (pi."productId", pi."variantId")
               pi."productId" AS "productId", pi."variantId" AS "variantId",
               pu."supplierId" AS "supplierId", sup."name" AS "supplierName",
               pi."unitCost"::text AS "unitCost"
        FROM "PurchaseItem" pi
        JOIN "Purchase" pu ON pu."id" = pi."purchaseId"
        JOIN "Supplier" sup ON sup."id" = pu."supplierId"
        WHERE pi."tenantId" = ${user.tenantId} AND pu."tenantId" = ${user.tenantId}
          AND pu."supplierId" IS NOT NULL AND pu."status" <> 'CANCELLED'
          AND pu."deletedAt" IS NULL
        ORDER BY pi."productId", pi."variantId", pu."purchasedAt" DESC, pu."createdAt" DESC`,
    ]);

    const key = (productId: string, variantId: string | null) => `${productId}|${variantId ?? ''}`;
    const stockByKey = new Map(
      stockGroups.map((g) => [key(g.productId, g.variantId), g._sum.quantity ?? 0]),
    );
    const saleByKey = new Map(saleGroups.map((g) => [key(g.productId, g.variantId), g]));
    const supplierByKey = new Map(supplierRows.map((r) => [key(r.productId, r.variantId), r]));
    const todayMs = Date.parse(`${today}T00:00:00Z`);
    const daysSince = (d: Date) =>
      Math.max(0, Math.round((todayMs - Date.parse(`${dhakaDateOf(d)}T00:00:00Z`)) / 86400000));

    type Row = Record<string, unknown> & {
      stock: number;
      velocityPerDay: number;
      daysOfStockLeft: number | null;
      needsReorder: boolean;
      dead: boolean;
      deadValuePoisha: number;
      estimatedReorderCostPoisha: number;
    };
    const rows: Row[] = [];
    for (const p of products) {
      const identities = [
        {
          variantId: null as string | null,
          variantName: null as string | null,
          sku: p.sku,
          reorderLevel: p.reorderLevel,
          costPricePoisha: p.costPricePoisha,
          salePricePoisha: p.salePricePoisha,
        },
        ...p.variants.map((v) => ({
          variantId: v.id as string | null,
          variantName: v.name as string | null,
          sku: v.sku ?? p.sku,
          reorderLevel: v.reorderLevel,
          costPricePoisha: poishaOr(v.costPricePoisha, v.costPrice) ?? p.costPricePoisha,
          salePricePoisha: poishaOr(v.salePricePoisha, v.salePrice) ?? p.salePricePoisha,
        })),
      ];
      for (const idn of identities) {
        const k = key(p.id, idn.variantId);
        const stock = stockByKey.get(k) ?? 0;
        const sale = saleByKey.get(k);
        const soldLast30Days = Math.max(0, sale?.sold30 ?? 0);
        // Skip identities with nothing to say (no stock, no recent sales,
        // never sold recently) — keeps variant base rows out of the lists.
        if (stock <= 0 && soldLast30Days === 0) continue;
        const supplier = supplierByKey.get(k) ?? supplierByKey.get(key(p.id, null));
        const lastUnitCostPoisha = supplier ? Math.round(Number(supplier.unitCost) * 100) : null;
        const unitCostPoisha = lastUnitCostPoisha ?? idn.costPricePoisha;
        const daysSinceLastSale = sale?.lastSoldAt ? daysSince(sale.lastSoldAt) : null;
        const ageDays = daysSince(p.createdAt);
        const insight = computeInventoryInsight(
          {
            stock,
            soldLast30Days,
            daysSinceLastSale,
            ageDays,
            reorderLevel: idn.reorderLevel,
            unitCostPoisha,
          },
          params,
        );
        rows.push({
          productId: p.id,
          variantId: idn.variantId,
          productName: p.name,
          variantName: idn.variantName,
          sku: idn.sku,
          barcode: p.barcode,
          categoryName: p.category?.name ?? null,
          unitShortCode: p.unit.shortCode,
          stock,
          reorderLevel: idn.reorderLevel,
          costPricePoisha: idn.costPricePoisha,
          salePricePoisha: idn.salePricePoisha,
          soldLast30Days,
          lastSaleDate: sale?.lastSoldAt ? dhakaDateOf(sale.lastSoldAt) : null,
          daysSinceLastSale,
          ageDays,
          supplierId: supplier?.supplierId ?? null,
          supplierName: supplier?.supplierName ?? null,
          lastUnitCostPoisha,
          ...insight,
        });
      }
    }

    const allDead = rows.filter((r) => r.dead);
    const allReorder = rows.filter((r) => r.needsReorder);
    const deadStock = [...allDead]
      .sort((a, b) => b.deadValuePoisha - a.deadValuePoisha)
      .slice(0, 200);
    const reorder = [...allReorder]
      .sort(
        (a, b) =>
          (a.daysOfStockLeft ?? 9999) - (b.daysOfStockLeft ?? 9999) ||
          b.velocityPerDay - a.velocityPerDay,
      )
      .slice(0, 200);
    const fastMovers = rows
      .filter((r) => r.velocityPerDay > 0)
      .sort((a, b) => b.velocityPerDay - a.velocityPerDay)
      .slice(0, 20);
    return {
      ...empty,
      summary: {
        deadStockValuePoisha: allDead.reduce((a, r) => a + r.deadValuePoisha, 0),
        deadSkus: allDead.length,
        deadUnits: allDead.reduce((a, r) => a + r.stock, 0),
        reorderCount: allReorder.length,
        estimatedReorderCostPoisha: allReorder.reduce(
          (a, r) => a + r.estimatedReorderCostPoisha,
          0,
        ),
      },
      deadStock,
      reorder,
      fastMovers,
    };
  }

  async insightsCsv(user: AuthenticatedUser, query: InsightsExportQueryDto): Promise<string> {
    const data = await this.insights(user, query);
    if ((query.type ?? 'dead') === 'reorder') {
      return toCsv(
        [
          'productName',
          'variantName',
          'sku',
          'category',
          'stock',
          'soldLast30Days',
          'velocityPerDay',
          'daysOfStockLeft',
          'reorderPoint',
          'suggestedQty',
          'supplier',
          'estimatedCost',
        ],
        data.reorder.map((r) => [
          r.productName,
          r.variantName ?? '',
          r.sku ?? '',
          r.categoryName ?? '',
          r.stock,
          r.soldLast30Days,
          r.velocityPerDay,
          r.daysOfStockLeft ?? '',
          r.reorderPoint,
          r.suggestedQty,
          r.supplierName ?? '',
          takaOf(r.estimatedReorderCostPoisha as number),
        ]),
      );
    }
    return toCsv(
      [
        'productName',
        'variantName',
        'sku',
        'category',
        'stock',
        'lastSaleDate',
        'daysSinceLastSale',
        'ageDays',
        'valueAtCost',
        'suggestion',
      ],
      data.deadStock.map((r) => [
        r.productName,
        r.variantName ?? '',
        r.sku ?? '',
        r.categoryName ?? '',
        r.stock,
        r.lastSaleDate ?? '',
        r.daysSinceLastSale ?? '',
        r.ageDays,
        takaOf(r.deadValuePoisha as number),
        r.suggestion ?? '',
      ]),
    );
  }

  async warehouseStock(user: AuthenticatedUser, query: WarehouseInventoryQueryDto) {
    if (query.warehouseId) {
      const warehouse = await this.assertWarehouse(user, query.warehouseId);
      return {
        warehouse: {
          id: warehouse.id,
          name: warehouse.name,
          code: warehouse.code,
          branchId: warehouse.branchId,
        },
        items: await this.stockRows(user, { warehouseId: warehouse.id }),
      };
    }
    const warehouses = await this.listWarehouses(user);
    const items: Record<string, unknown>[] = [];
    for (const w of warehouses) {
      items.push(...(await this.stockRows(user, { warehouseId: w.id })));
    }
    return { warehouse: null, warehouses, items };
  }

  // ------------------------------------------------------------- warehouses
  async listWarehouses(user: AuthenticatedUser) {
    const allowed = await this.branchAccess.allowedBranchIds(user);
    const warehouses = await this.tenant(user).warehouse.findMany({
      where: {
        isActive: true,
        deletedAt: null,
        ...(allowed !== null ? { OR: [{ branchId: null }, { branchId: { in: allowed } }] } : {}),
      },
      orderBy: { name: 'asc' },
      include: { branch: { select: { id: true, name: true, code: true } } },
    });
    const totals = await this.tenant(user).warehouseStock.groupBy({
      by: ['warehouseId'],
      where: { warehouseId: { in: warehouses.map((w) => w.id) }, ...activeStockLineWhere },
      _sum: { quantity: true },
      _count: { _all: true },
    });
    const byId = new Map(totals.map((t) => [t.warehouseId, t]));
    return warehouses.map((w) => ({
      ...w,
      totalUnits: byId.get(w.id)?._sum.quantity ?? 0,
      itemCount: byId.get(w.id)?._count._all ?? 0,
    }));
  }

  async createWarehouse(user: AuthenticatedUser, dto: CreateWarehouseDto) {
    await assertPlanLimit(this.prisma, user.tenantId, 'warehouses');
    if (dto.branchId) {
      await this.branchAccess.assertBranchAccess(user, dto.branchId);
      const branch = await this.tenant(user).branch.findFirst({
        where: { id: dto.branchId, deletedAt: null },
        select: { id: true },
      });
      if (!branch) throw new NotFoundException('Branch not found');
    }
    try {
      const warehouse = await this.tenant(user).warehouse.create({
        data: {
          tenantId: user.tenantId,
          name: dto.name.trim(),
          code: dto.code.trim(),
          address: dto.address?.trim() || null,
          branchId: dto.branchId ?? null,
        },
        include: { branch: { select: { id: true, name: true, code: true } } },
      });
      await this.audit(user, 'warehouse.create', 'Warehouse', warehouse.id);
      return warehouse;
    } catch (err) {
      if ((err as { code?: string })?.code === 'P2002') {
        throw new ConflictException(`Warehouse code "${dto.code.trim()}" already exists`);
      }
      throw err;
    }
  }

  async updateWarehouse(user: AuthenticatedUser, id: string, dto: UpdateWarehouseDto) {
    await this.assertWarehouse(user, id);
    if (dto.branchId) {
      await this.branchAccess.assertBranchAccess(user, dto.branchId);
      const branch = await this.tenant(user).branch.findFirst({
        where: { id: dto.branchId, deletedAt: null },
        select: { id: true },
      });
      if (!branch) throw new NotFoundException('Branch not found');
    }
    try {
      const { count } = await this.tenant(user).warehouse.updateMany({
        where: { id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.code !== undefined ? { code: dto.code.trim() } : {}),
          ...(dto.address !== undefined ? { address: dto.address?.trim() || null } : {}),
          ...(dto.branchId !== undefined ? { branchId: dto.branchId } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
      });
      if (count === 0) throw new NotFoundException('Warehouse not found');
    } catch (err) {
      if ((err as { code?: string })?.code === 'P2002') {
        throw new ConflictException('Warehouse code already exists');
      }
      throw err;
    }
    await this.audit(user, 'warehouse.update', 'Warehouse', id);
    return this.assertWarehouse(user, id);
  }

  /** Soft archive — warehouse stock/ledger history is preserved. */
  async archiveWarehouse(user: AuthenticatedUser, id: string) {
    await this.assertWarehouse(user, id);
    await this.tenant(user).warehouse.updateMany({
      where: { id },
      data: { isActive: false, deletedAt: new Date() },
    });
    await this.audit(user, 'warehouse.archive', 'Warehouse', id);
    return { id, isActive: false };
  }

  // ------------------------------------------------- adjust / stock in-out
  async adjust(user: AuthenticatedUser, dto: AdjustStockDto) {
    const branch = await this.resolveBranch(user, dto.branchId);
    const { product, variant } = await this.assertProductVariant(
      user,
      dto.productId,
      dto.variantId,
    );
    const allowNegative = await allowNegativeStock(this.prisma.db, user.tenantId);
    const result = await this.prisma.db.$transaction(async (tx) => {
      const { movement } = await this.applyMovement(tx, user, {
        location: { branchId: branch.id },
        product,
        variant,
        delta: dto.quantityDelta,
        type: dto.quantityDelta > 0 ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT',
        reason: dto.reason,
        allowNegative,
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'inventory.adjust',
          entityType: 'Product',
          entityId: product.id,
          metadata: {
            branchId: branch.id,
            variantId: variant?.id ?? null,
            quantityDelta: dto.quantityDelta,
            balanceAfter: movement.balanceAfter,
            reason: dto.reason.trim(),
          },
        },
      });
      return movement;
    });
    return {
      movement: result,
      branchId: branch.id,
      productId: product.id,
      variantId: variant?.id ?? null,
      quantity: result.balanceAfter,
    };
  }

  private async stockInOut(
    user: AuthenticatedUser,
    location: StockLocation,
    dto: {
      productId: string;
      variantId?: string;
      quantity: number;
      reason?: string;
      referenceType?: string;
      referenceId?: string;
      batchNo?: string;
      expiryDate?: string;
      serialNos?: string[];
    },
    direction: 'IN' | 'OUT',
  ) {
    const { product, variant } = await this.assertProductVariant(
      user,
      dto.productId,
      dto.variantId,
    );
    const allowNegative = await allowNegativeStock(this.prisma.db, user.tenantId);
    const delta = direction === 'IN' ? dto.quantity : -dto.quantity;
    const movement = await this.prisma.db.$transaction(async (tx) => {
      const applied = await this.applyMovement(tx, user, {
        location,
        product,
        variant,
        delta,
        type: direction === 'IN' ? 'STOCK_IN' : 'STOCK_OUT',
        reason: dto.reason ?? (direction === 'IN' ? 'Stock in' : 'Stock out'),
        referenceType: dto.referenceType ?? null,
        referenceId: dto.referenceId ?? null,
        allowNegative,
      });
      // Phase 11 lot/serial layer, same transaction as the ledger write.
      if (direction === 'IN' && product.trackBatchExpiry) {
        await receiveBatch(tx, {
          tenantId: user.tenantId,
          productId: product.id,
          variantId: variant?.id ?? null,
          branchId: location.branchId ?? null,
          warehouseId: location.warehouseId ?? null,
          batchNo: dto.batchNo?.trim() || 'STOCK-IN',
          expiryDate: dto.expiryDate ? new Date(dto.expiryDate) : null,
          quantity: dto.quantity,
          costPrice: String(product.costPricePoisha / 100),
        });
      }
      if (direction === 'OUT' && product.trackBatchExpiry && location.branchId) {
        const tenantRow = await tx.tenant.findUnique({
          where: { id: user.tenantId },
          select: { settings: true },
        });
        await deductBatchesFefo(tx, {
          tenantId: user.tenantId,
          productId: product.id,
          variantId: variant?.id ?? null,
          branchId: location.branchId,
          quantity: dto.quantity,
          branchStockBefore: applied.before,
          allowExpired: mergedBusinessSettings(tenantRow?.settings).allowExpiredSale === true,
          label: product.name,
        });
      }
      if (direction === 'IN' && product.trackSerial) {
        await receiveSerials(tx, {
          tenantId: user.tenantId,
          productId: product.id,
          variantId: variant?.id ?? null,
          branchId: location.branchId ?? null,
          warehouseId: location.warehouseId ?? null,
          serialNos: dto.serialNos ?? [],
          expectedQuantity: dto.quantity,
          warrantyMonths: product.warrantyMonths,
        });
      }
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: direction === 'IN' ? 'inventory.stock-in' : 'inventory.stock-out',
          entityType: 'Product',
          entityId: product.id,
          metadata: {
            branchId: location.branchId ?? null,
            warehouseId: location.warehouseId ?? null,
            variantId: variant?.id ?? null,
            quantityDelta: delta,
            balanceAfter: applied.after,
          },
        },
      });
      return applied.movement;
    });
    return {
      movement,
      branchId: location.branchId ?? null,
      warehouseId: location.warehouseId ?? null,
      productId: product.id,
      variantId: variant?.id ?? null,
      quantity: movement.balanceAfter,
    };
  }

  async stockIn(user: AuthenticatedUser, dto: StockInOutDto) {
    const branch = await this.resolveBranch(user, dto.branchId);
    return this.stockInOut(user, { branchId: branch.id }, dto, 'IN');
  }

  async stockOut(user: AuthenticatedUser, dto: StockInOutDto) {
    const branch = await this.resolveBranch(user, dto.branchId);
    return this.stockInOut(user, { branchId: branch.id }, dto, 'OUT');
  }

  async warehouseStockIn(user: AuthenticatedUser, dto: WarehouseStockInOutDto) {
    const warehouse = await this.assertWarehouse(user, dto.warehouseId);
    return this.stockInOut(user, { warehouseId: warehouse.id }, dto, 'IN');
  }

  async warehouseStockOut(user: AuthenticatedUser, dto: WarehouseStockInOutDto) {
    const warehouse = await this.assertWarehouse(user, dto.warehouseId);
    return this.stockInOut(user, { warehouseId: warehouse.id }, dto, 'OUT');
  }

  // -------------------------------------------------------------- transfers
  private async resolveLocation(
    user: AuthenticatedUser,
    loc: TransferLocationDto,
  ): Promise<{ location: StockLocation; name: string; code: string }> {
    if (loc.type === 'BRANCH') {
      const branch = await this.resolveBranch(user, loc.id);
      return { location: { branchId: branch.id }, name: branch.name, code: branch.code };
    }
    const warehouse = await this.assertWarehouse(user, loc.id);
    return {
      location: { warehouseId: warehouse.id },
      name: warehouse.name,
      code: warehouse.code,
    };
  }

  async createTransfer(user: AuthenticatedUser, dto: CreateTransferDto) {
    if (dto.from.type === dto.to.type && dto.from.id === dto.to.id) {
      throw new BadRequestException('Transfer source and destination must differ');
    }
    const from = await this.resolveLocation(user, dto.from);
    const to = await this.resolveLocation(user, dto.to);
    // Aggregate duplicate product+variant lines; validate every line first.
    const aggregated = new Map<
      string,
      { productId: string; variantId: string | null; quantity: number }
    >();
    for (const item of dto.items) {
      const key = `${item.productId}|${item.variantId ?? ''}`;
      const prev = aggregated.get(key);
      if (prev) prev.quantity += item.quantity;
      else
        aggregated.set(key, {
          productId: item.productId,
          variantId: item.variantId ?? null,
          quantity: item.quantity,
        });
    }
    const lines: { product: ProductLite; variant: VariantLite | null; quantity: number }[] = [];
    for (const line of [...aggregated.values()].sort((a, b) =>
      `${a.productId}|${a.variantId ?? ''}`.localeCompare(`${b.productId}|${b.variantId ?? ''}`),
    )) {
      const { product, variant } = await this.assertProductVariant(
        user,
        line.productId,
        line.variantId,
      );
      lines.push({ product, variant, quantity: line.quantity });
    }
    const allowNegative = await allowNegativeStock(this.prisma.db, user.tenantId);

    const transferId = await this.prisma.db.$transaction(async (tx) => {
      const transfer = await tx.stockTransfer.create({
        data: {
          tenantId: user.tenantId,
          fromType: dto.from.type,
          fromId: dto.from.id,
          toType: dto.to.type,
          toId: dto.to.id,
          status: 'COMPLETED',
          note: dto.note?.trim() || null,
          createdByMembershipId: user.membershipId,
          items: {
            create: lines.map((l) => ({
              tenantId: user.tenantId,
              productId: l.product.id,
              variantId: l.variant?.id ?? null,
              quantity: l.quantity,
            })),
          },
        },
      });
      // Atomic: any insufficient source line rolls back the whole transfer
      // (including the transfer row and earlier lines' movements).
      for (const line of lines) {
        await this.applyMovement(tx, user, {
          location: from.location,
          product: line.product,
          variant: line.variant,
          delta: -line.quantity,
          type: 'TRANSFER_OUT',
          reason: dto.note?.trim() || `Transfer to ${to.name}`,
          referenceType: 'STOCK_TRANSFER',
          referenceId: transfer.id,
          allowNegative,
        });
        await this.applyMovement(tx, user, {
          location: to.location,
          product: line.product,
          variant: line.variant,
          delta: line.quantity,
          type: 'TRANSFER_IN',
          reason: dto.note?.trim() || `Transfer from ${from.name}`,
          referenceType: 'STOCK_TRANSFER',
          referenceId: transfer.id,
          allowNegative: true, // inbound can never go negative
        });
      }
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'inventory.transfer',
          entityType: 'StockTransfer',
          entityId: transfer.id,
          metadata: {
            from: { type: dto.from.type, id: dto.from.id },
            to: { type: dto.to.type, id: dto.to.id },
            items: lines.map((l) => ({
              productId: l.product.id,
              variantId: l.variant?.id ?? null,
              quantity: l.quantity,
            })),
          },
        },
      });
      return transfer.id;
    });
    return this.getTransfer(user, transferId);
  }

  private async transferVisibility(user: AuthenticatedUser) {
    const allowed = await this.branchAccess.allowedBranchIds(user);
    if (allowed === null) return {};
    return {
      OR: [
        { fromType: 'BRANCH' as const, fromId: { in: allowed } },
        { toType: 'BRANCH' as const, toId: { in: allowed } },
      ],
    };
  }

  private async decorateTransfers(
    user: AuthenticatedUser,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    transfers: any[],
  ) {
    const db = this.tenant(user);
    const [branches, warehouses] = await Promise.all([
      db.branch.findMany({ select: { id: true, name: true, code: true } }),
      db.warehouse.findMany({ select: { id: true, name: true, code: true } }),
    ]);
    const branchById = new Map(branches.map((b) => [b.id, b]));
    const warehouseById = new Map(warehouses.map((w) => [w.id, w]));
    const decorate = (type: string, id: string) => {
      const found = type === 'BRANCH' ? branchById.get(id) : warehouseById.get(id);
      return { type, id, name: found?.name ?? null, code: found?.code ?? null };
    };
    return transfers.map((t) => ({
      ...t,
      from: decorate(t.fromType, t.fromId),
      to: decorate(t.toType, t.toId),
    }));
  }

  async listTransfers(user: AuthenticatedUser, query: TransfersQueryDto) {
    const where = await this.transferVisibility(user);
    const db = this.tenant(user);
    const [items, total] = await Promise.all([
      db.stockTransfer.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: {
          items: {
            include: {
              product: { select: { id: true, name: true, sku: true } },
              variant: { select: { id: true, name: true, sku: true, attributes: true } },
            },
          },
        },
      }),
      db.stockTransfer.count({ where }),
    ]);
    return {
      items: await this.decorateTransfers(user, items),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async getTransfer(user: AuthenticatedUser, id: string) {
    const transfer = await this.tenant(user).stockTransfer.findFirst({
      where: { id },
      include: {
        items: {
          include: {
            product: { select: { id: true, name: true, sku: true } },
            variant: { select: { id: true, name: true, sku: true, attributes: true } },
          },
        },
      },
    });
    if (!transfer) throw new NotFoundException('Transfer not found');
    const allowed = await this.branchAccess.allowedBranchIds(user);
    if (
      allowed !== null &&
      !(
        (transfer.fromType === 'BRANCH' && allowed.includes(transfer.fromId)) ||
        (transfer.toType === 'BRANCH' && allowed.includes(transfer.toId))
      )
    ) {
      throw new ForbiddenException('You do not have access to this transfer');
    }
    const [decorated] = await this.decorateTransfers(user, [transfer]);
    return decorated;
  }

  // -------------------------------------------------------------- valuation
  async valuation(user: AuthenticatedUser, query: ValuationQueryDto) {
    if (query.branchId && query.warehouseId) {
      throw new BadRequestException('Send either branchId or warehouseId, not both');
    }
    const allowed = await this.branchAccess.allowedBranchIds(user);
    const db = this.tenant(user);
    type Row = {
      locationType: 'BRANCH' | 'WAREHOUSE';
      locationId: string;
      locationName: string;
      productId: string;
      categoryId: string | null;
      categoryName: string | null;
      quantity: number;
      costPoisha: number;
      retailPoisha: number;
    };
    const rows: Row[] = [];
    const productSelect = {
      select: {
        id: true,
        costPricePoisha: true,
        salePricePoisha: true,
        category: { select: { id: true, name: true } },
      },
    } as const;
    const variantSelect = {
      select: {
        costPricePoisha: true,
        salePricePoisha: true,
        costPrice: true,
        salePrice: true,
      },
    } as const;

    if (!query.warehouseId) {
      let branchIds: string[] | undefined;
      if (query.branchId) {
        const branch = await this.resolveBranch(user, query.branchId);
        branchIds = [branch.id];
      } else if (allowed !== null) {
        branchIds = allowed;
      }
      const stocks = await db.branchStock.findMany({
        where: {
          quantity: { not: 0 },
          ...activeStockLineWhere,
          ...(branchIds ? { branchId: { in: branchIds } } : {}),
        },
        include: {
          branch: { select: { id: true, name: true } },
          product: productSelect,
          variant: variantSelect,
        },
      });
      for (const s of stocks) {
        rows.push({
          locationType: 'BRANCH',
          locationId: s.branch.id,
          locationName: s.branch.name,
          productId: s.productId,
          categoryId: s.product.category?.id ?? null,
          categoryName: s.product.category?.name ?? null,
          quantity: s.quantity,
          costPoisha:
            (s.variant ? poishaOr(s.variant.costPricePoisha, s.variant.costPrice) : null) ??
            s.product.costPricePoisha,
          retailPoisha:
            (s.variant ? poishaOr(s.variant.salePricePoisha, s.variant.salePrice) : null) ??
            s.product.salePricePoisha,
        });
      }
    }
    if (!query.branchId) {
      let warehouseIds: string[] | undefined;
      if (query.warehouseId) {
        const warehouse = await this.assertWarehouse(user, query.warehouseId);
        warehouseIds = [warehouse.id];
      } else if (allowed !== null) {
        const visible = await this.listWarehouses(user);
        warehouseIds = visible.map((w) => w.id);
      }
      const stocks = await db.warehouseStock.findMany({
        where: {
          quantity: { not: 0 },
          ...activeStockLineWhere,
          ...(warehouseIds ? { warehouseId: { in: warehouseIds } } : {}),
        },
        include: {
          warehouse: { select: { id: true, name: true } },
          product: productSelect,
          variant: variantSelect,
        },
      });
      for (const s of stocks) {
        rows.push({
          locationType: 'WAREHOUSE',
          locationId: s.warehouse.id,
          locationName: s.warehouse.name,
          productId: s.productId,
          categoryId: s.product.category?.id ?? null,
          categoryName: s.product.category?.name ?? null,
          quantity: s.quantity,
          costPoisha:
            (s.variant ? poishaOr(s.variant.costPricePoisha, s.variant.costPrice) : null) ??
            s.product.costPricePoisha,
          retailPoisha:
            (s.variant ? poishaOr(s.variant.salePricePoisha, s.variant.salePrice) : null) ??
            s.product.salePricePoisha,
        });
      }
    }

    const totals = { totalCostPoisha: 0, totalRetailPoisha: 0, totalUnits: 0, itemCount: 0 };
    const byCategory = new Map<
      string,
      Record<string, unknown> & {
        totalCostPoisha: number;
        totalRetailPoisha: number;
        totalUnits: number;
        itemCount: number;
      }
    >();
    const byLocation = new Map<
      string,
      Record<string, unknown> & {
        totalCostPoisha: number;
        totalRetailPoisha: number;
        totalUnits: number;
        itemCount: number;
      }
    >();
    for (const r of rows) {
      const cost = r.quantity * r.costPoisha;
      const retail = r.quantity * r.retailPoisha;
      totals.totalCostPoisha += cost;
      totals.totalRetailPoisha += retail;
      totals.totalUnits += r.quantity;
      totals.itemCount += 1;
      const catKey = r.categoryId ?? '__none__';
      const cat = byCategory.get(catKey) ?? {
        categoryId: r.categoryId,
        categoryName: r.categoryName ?? 'Uncategorized',
        totalCostPoisha: 0,
        totalRetailPoisha: 0,
        totalUnits: 0,
        itemCount: 0,
      };
      cat.totalCostPoisha += cost;
      cat.totalRetailPoisha += retail;
      cat.totalUnits += r.quantity;
      cat.itemCount += 1;
      byCategory.set(catKey, cat);
      const locKey = `${r.locationType}|${r.locationId}`;
      const loc = byLocation.get(locKey) ?? {
        type: r.locationType,
        id: r.locationId,
        name: r.locationName,
        totalCostPoisha: 0,
        totalRetailPoisha: 0,
        totalUnits: 0,
        itemCount: 0,
      };
      loc.totalCostPoisha += cost;
      loc.totalRetailPoisha += retail;
      loc.totalUnits += r.quantity;
      loc.itemCount += 1;
      byLocation.set(locKey, loc);
    }
    return {
      ...totals,
      potentialMarginPoisha: totals.totalRetailPoisha - totals.totalCostPoisha,
      byCategory: [...byCategory.values()].sort((a, b) => b.totalCostPoisha - a.totalCostPoisha),
      byLocation: [...byLocation.values()].sort((a, b) => b.totalCostPoisha - a.totalCostPoisha),
    };
  }

  // -------------------------------------------------------------- movements
  async movements(user: AuthenticatedUser, query: MovementsQueryDto) {
    const allowed = await this.branchAccess.allowedBranchIds(user);
    if (query.branchId) await this.branchAccess.assertBranchAccess(user, query.branchId);
    if (query.productId) {
      const product = await this.tenant(user).product.findFirst({
        where: { id: query.productId },
        select: { id: true },
      });
      if (!product) throw new NotFoundException('Product not found');
    }
    const from = query.from ? new Date(query.from) : undefined;
    let to = query.to ? new Date(query.to) : undefined;
    if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) {
      throw new BadRequestException('from/to must be valid ISO dates');
    }
    // Date-only `to` means end of that day.
    if (to && /^\d{4}-\d{2}-\d{2}$/.test(query.to!.trim())) {
      to = new Date(to.getTime() + 24 * 60 * 60 * 1000 - 1);
    }
    const search = query.search?.trim();
    const where = {
      ...(query.productId ? { productId: query.productId } : {}),
      ...(query.variantId ? { variantId: query.variantId } : {}),
      ...(query.warehouseId ? { warehouseId: query.warehouseId } : {}),
      ...(query.type ? { type: query.type } : {}),
      ...(from || to
        ? { createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } }
        : {}),
      ...(search
        ? {
            OR: [
              { product: { name: { contains: search, mode: 'insensitive' as const } } },
              { product: { sku: { contains: search, mode: 'insensitive' as const } } },
              { variant: { sku: { contains: search, mode: 'insensitive' as const } } },
              { variant: { name: { contains: search, mode: 'insensitive' as const } } },
            ],
          }
        : {}),
      // Branch scoping: a restricted user sees only their branches'
      // movements (warehouse movements have branchId null and are hidden).
      // An unrestricted user sees branch + warehouse movements alike.
      ...(query.branchId
        ? { branchId: query.branchId }
        : allowed !== null
          ? { branchId: { in: allowed } }
          : {}),
    };
    const db = this.tenant(user);
    const [items, total] = await Promise.all([
      db.stockMovement.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: {
          product: { select: { id: true, name: true, sku: true } },
          branch: { select: { id: true, name: true, code: true } },
          warehouse: { select: { id: true, name: true, code: true } },
          variant: { select: { id: true, name: true, sku: true, attributes: true } },
        },
      }),
      db.stockMovement.count({ where }),
    ]);
    return {
      items: items.map((m) => ({ ...m, ...variantSizeColor(m.variant) })),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  // ------------------------------------------------------------------ export
  async exportCsv(user: AuthenticatedUser, query: InventoryExportQueryDto): Promise<string> {
    if (query.branchId && query.warehouseId) {
      throw new BadRequestException('Send either branchId or warehouseId, not both');
    }
    const allowed = await this.branchAccess.allowedBranchIds(user);
    const db = this.tenant(user);
    const headers = [
      'locationType',
      'locationCode',
      'locationName',
      'productName',
      'sku',
      'barcode',
      'category',
      'brand',
      'variantName',
      'size',
      'color',
      'quantity',
      'reorderLevel',
      'costPrice',
      'salePrice',
      'wholesalePrice',
      'stockValueCost',
      'stockValueRetail',
    ];
    const productInclude = {
      select: {
        name: true,
        sku: true,
        barcode: true,
        reorderLevel: true,
        costPricePoisha: true,
        salePricePoisha: true,
        wholesalePricePoisha: true,
        category: { select: { name: true } },
        brand: { select: { name: true } },
      },
    } as const;
    const variantInclude = {
      select: {
        name: true,
        sku: true,
        barcode: true,
        attributes: true,
        reorderLevel: true,
        costPricePoisha: true,
        salePricePoisha: true,
        wholesalePricePoisha: true,
        costPrice: true,
        salePrice: true,
        wholesalePrice: true,
      },
    } as const;
    const rows: unknown[][] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pushRow = (type: string, code: string, name: string, s: any) => {
      const v = s.variant;
      const cost =
        (v ? poishaOr(v.costPricePoisha, v.costPrice) : null) ?? s.product.costPricePoisha;
      const sale =
        (v ? poishaOr(v.salePricePoisha, v.salePrice) : null) ?? s.product.salePricePoisha;
      const wholesale =
        (v ? poishaOr(v.wholesalePricePoisha, v.wholesalePrice) : null) ??
        s.product.wholesalePricePoisha;
      const { size, color } = variantSizeColor(v);
      rows.push([
        type,
        code,
        name,
        s.product.name,
        v?.sku ?? s.product.sku ?? '',
        v?.barcode ?? s.product.barcode ?? '',
        s.product.category?.name ?? '',
        s.product.brand?.name ?? '',
        v?.name ?? '',
        size ?? '',
        color ?? '',
        s.quantity,
        v?.reorderLevel ?? s.product.reorderLevel,
        takaOf(cost),
        takaOf(sale),
        takaOf(wholesale),
        takaOf(s.quantity * cost),
        takaOf(s.quantity * sale),
      ]);
    };

    if (!query.warehouseId) {
      let branchIds: string[] | undefined;
      if (query.branchId) {
        branchIds = [(await this.resolveBranch(user, query.branchId)).id];
      } else if (allowed !== null) {
        branchIds = allowed;
      }
      const stocks = await db.branchStock.findMany({
        where: { ...activeStockLineWhere, ...(branchIds ? { branchId: { in: branchIds } } : {}) },
        orderBy: [{ branchId: 'asc' }],
        include: {
          branch: { select: { name: true, code: true } },
          product: productInclude,
          variant: variantInclude,
        },
      });
      for (const s of stocks) pushRow('BRANCH', s.branch.code, s.branch.name, s);
    }
    if (!query.branchId) {
      let warehouseIds: string[] | undefined;
      if (query.warehouseId) {
        warehouseIds = [(await this.assertWarehouse(user, query.warehouseId)).id];
      } else if (allowed !== null) {
        warehouseIds = (await this.listWarehouses(user)).map((w) => w.id);
      }
      const stocks = await db.warehouseStock.findMany({
        where: {
          ...activeStockLineWhere,
          ...(warehouseIds ? { warehouseId: { in: warehouseIds } } : {}),
        },
        orderBy: [{ warehouseId: 'asc' }],
        include: {
          warehouse: { select: { name: true, code: true } },
          product: productInclude,
          variant: variantInclude,
        },
      });
      for (const s of stocks) pushRow('WAREHOUSE', s.warehouse.code, s.warehouse.name, s);
    }
    return toCsv(headers, rows);
  }

  private audit(user: AuthenticatedUser, action: string, entityType: string, entityId: string) {
    return this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action,
      entityType,
      entityId,
    });
  }
}

@ApiTags('inventory')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'inventory', version: '1' })
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}

  @Get()
  @RequirePermissions('inventory.view')
  @ApiOperation({
    summary: 'Stock per product+variant for a branch (defaults to main branch)',
  })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: InventoryQueryDto) {
    return this.inventory.list(user, query);
  }

  @Get('low-stock')
  @RequirePermissions('inventory.view')
  @ApiOperation({ summary: 'Products/variants at/below reorder level for a branch' })
  lowStock(@CurrentUser() user: AuthenticatedUser, @Query() query: InventoryQueryDto) {
    return this.inventory.lowStock(user, query);
  }

  @Get('expiry')
  @RequirePermissions('inventory.view')
  @ApiOperation({
    summary: 'Expiry alerts: batches by expired/7/30/90-day bucket with value at cost',
  })
  expiryAlerts(@CurrentUser() user: AuthenticatedUser, @Query() query: ExpiryQueryDto) {
    return this.inventory.expiryAlerts(user, query);
  }

  @Get('insights')
  @RequirePermissions('inventory.view')
  @ApiOperation({
    summary:
      'Dead stock + reorder suggestions from real stock/sales aggregates (?branchId=&deadDays=30|60|90&leadDays=&safetyDays=&coverDays=)',
  })
  insights(@CurrentUser() user: AuthenticatedUser, @Query() query: InsightsQueryDto) {
    return this.inventory.insights(user, query);
  }

  @Get('insights/export.csv')
  @RequirePermissions('inventory.view')
  @ApiOperation({ summary: 'Export dead-stock or reorder list as CSV (?type=dead|reorder)' })
  async insightsCsv(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: InsightsExportQueryDto,
    @Res() res: Response,
  ) {
    const csv = await this.inventory.insightsCsv(user, query);
    res
      .status(200)
      .setHeader('Content-Type', 'text/csv; charset=utf-8')
      .setHeader(
        'Content-Disposition',
        `attachment; filename="inventory-insights-${query.type ?? 'dead'}.csv"`,
      )
      .send(csv);
  }

  @Get('warehouse')
  @RequirePermissions('inventory.view')
  @ApiOperation({ summary: 'Warehouse stock rows (?warehouseId=, omit for all warehouses)' })
  warehouseStock(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: WarehouseInventoryQueryDto,
  ) {
    return this.inventory.warehouseStock(user, query);
  }

  @Get('valuation')
  @RequirePermissions('inventory.view')
  @ApiOperation({
    summary: 'Stock valuation in poisha (cost/retail/margin, by category + location)',
  })
  valuation(@CurrentUser() user: AuthenticatedUser, @Query() query: ValuationQueryDto) {
    return this.inventory.valuation(user, query);
  }

  @Get('export.csv')
  @RequirePermissions('inventory.view')
  @ApiOperation({ summary: 'Export stock rows as CSV (?branchId= or ?warehouseId=, omit = all)' })
  async exportCsv(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: InventoryExportQueryDto,
    @Res() res: Response,
  ) {
    const csv = await this.inventory.exportCsv(user, query);
    res
      .status(200)
      .setHeader('Content-Type', 'text/csv; charset=utf-8')
      .setHeader('Content-Disposition', 'attachment; filename="inventory.csv"')
      .send(csv);
  }

  @Post('adjustments')
  @RequirePermissions('inventory.adjust')
  @ApiOperation({
    summary: 'Adjust stock by signed quantityDelta + reason (append-only ledger)',
  })
  adjust(@CurrentUser() user: AuthenticatedUser, @Body() dto: AdjustStockDto) {
    return this.inventory.adjust(user, dto);
  }

  @Post('stock-in')
  @RequirePermissions('inventory.adjust')
  @ApiOperation({ summary: 'Stock in to a branch (STOCK_IN ledger movement)' })
  stockIn(@CurrentUser() user: AuthenticatedUser, @Body() dto: StockInOutDto) {
    return this.inventory.stockIn(user, dto);
  }

  @Post('stock-out')
  @RequirePermissions('inventory.adjust')
  @ApiOperation({ summary: 'Stock out of a branch (STOCK_OUT ledger movement)' })
  stockOut(@CurrentUser() user: AuthenticatedUser, @Body() dto: StockInOutDto) {
    return this.inventory.stockOut(user, dto);
  }

  @Post('warehouse-stock-in')
  @RequirePermissions('inventory.adjust')
  @ApiOperation({ summary: 'Stock in to a warehouse (STOCK_IN, warehouse ledger)' })
  warehouseStockIn(@CurrentUser() user: AuthenticatedUser, @Body() dto: WarehouseStockInOutDto) {
    return this.inventory.warehouseStockIn(user, dto);
  }

  @Post('warehouse-stock-out')
  @RequirePermissions('inventory.adjust')
  @ApiOperation({ summary: 'Stock out of a warehouse (STOCK_OUT, warehouse ledger)' })
  warehouseStockOut(@CurrentUser() user: AuthenticatedUser, @Body() dto: WarehouseStockInOutDto) {
    return this.inventory.warehouseStockOut(user, dto);
  }

  @Post('transfers')
  @RequirePermissions('inventory.transfer')
  @ApiOperation({
    summary: 'Atomic stock transfer between branch/warehouse locations',
  })
  createTransfer(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateTransferDto) {
    return this.inventory.createTransfer(user, dto);
  }

  @Get('transfers')
  @RequirePermissions('inventory.view')
  @ApiOperation({ summary: 'List stock transfers (paginated, newest first)' })
  listTransfers(@CurrentUser() user: AuthenticatedUser, @Query() query: TransfersQueryDto) {
    return this.inventory.listTransfers(user, query);
  }

  @Get('transfers/:id')
  @RequirePermissions('inventory.view')
  @ApiOperation({ summary: 'Get one stock transfer with items' })
  getTransfer(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.inventory.getTransfer(user, id);
  }

  @Get('movements')
  @RequirePermissions('inventory.view')
  @ApiOperation({
    summary:
      'Append-only stock movement ledger (filters: type/branch/warehouse/variant/product/from/to/search)',
  })
  movements(@CurrentUser() user: AuthenticatedUser, @Query() query: MovementsQueryDto) {
    return this.inventory.movements(user, query);
  }
}

@ApiTags('warehouses')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'warehouses', version: '1' })
export class WarehousesController {
  constructor(private readonly inventory: InventoryService) {}

  @Get()
  @RequirePermissions('inventory.view')
  @ApiOperation({ summary: 'List active warehouses with stock totals' })
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.inventory.listWarehouses(user);
  }

  @Post()
  @RequirePermissions('inventory.adjust')
  @ApiOperation({ summary: 'Create a warehouse (requires inventory.adjust)' })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateWarehouseDto) {
    return this.inventory.createWarehouse(user, dto);
  }

  @Patch(':id')
  @RequirePermissions('inventory.adjust')
  @ApiOperation({ summary: 'Update a warehouse (requires inventory.adjust)' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateWarehouseDto,
  ) {
    return this.inventory.updateWarehouse(user, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('inventory.adjust')
  @ApiOperation({ summary: 'Archive a warehouse (soft; stock/ledger preserved)' })
  archive(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.inventory.archiveWarehouse(user, id);
  }
}

@Module({
  controllers: [InventoryController, WarehousesController],
  providers: [InventoryService, BranchAccessService],
  exports: [InventoryService],
})
export class InventoryModule {}
