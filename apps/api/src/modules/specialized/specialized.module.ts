import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  UnprocessableEntityException,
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
  IsDateString,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { splitBillPoisha } from '@shopmaster/shared';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import { dec, pctOf, poishaOf } from '../../common/money';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { CurrentUser, RequirePermissions } from '../../common/auth/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/auth/guards';
import { FeatureGuard, RequireFeature } from '../../common/features';
import { PrismaService } from '../prisma/prisma.service';
import { SalePaymentInputDto } from '../sales/sales.dto';
import { SalesModule } from '../sales/sales.module';
import { mergedSettings, SalesService } from '../sales/sales.service';

/**
 * Phase 11 specialized modules. Every endpoint is feature-gated by
 * business category (settings.features can override) and tenant-scoped;
 * stock/sale effects always go through the shared inventory ledger and
 * SalesService — this module never writes stock quantities directly
 * except batch/serial provenance rows.
 */

// ------------------------------------------------------------------- DTOs
export class BulkVariantsDto {
  @ApiProperty({ type: [String], example: ['S', 'M', 'L'] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @IsString({ each: true })
  sizes!: string[];

  @ApiProperty({ type: [String], example: ['Red', 'Blue'] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @IsString({ each: true })
  colors!: string[];

  @ApiPropertyOptional({ example: 'TSHIRT', description: 'SKU = prefix-size-color' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  skuPrefix?: string;

  @ApiPropertyOptional({ description: 'Sale price override poisha for all created variants' })
  @IsOptional()
  @IsInt()
  @Min(0)
  salePricePoisha?: number;

  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) costPricePoisha?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) wholesalePricePoisha?: number;
}

export class UpdateSerialDto {
  @ApiPropertyOptional({ enum: ['IN_STOCK', 'DAMAGED', 'CLAIMED', 'RETURNED'] })
  @IsOptional()
  @IsEnum(['IN_STOCK', 'DAMAGED', 'CLAIMED', 'RETURNED'])
  status?: 'IN_STOCK' | 'DAMAGED' | 'CLAIMED' | 'RETURNED';

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class CreateTableDto {
  @ApiProperty() @IsString() branchId!: string;
  @ApiProperty({ example: 'Table 1' }) @IsString() @MaxLength(80) name!: string;
  @ApiProperty({ example: 'T1' }) @IsString() @MaxLength(20) code!: string;
  @ApiPropertyOptional({ default: 4 }) @IsOptional() @IsInt() @Min(1) @Max(100) seats?: number;
}

export class UpdateTableDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(100) seats?: number;
  @ApiPropertyOptional({ enum: ['AVAILABLE', 'OCCUPIED', 'RESERVED'] })
  @IsOptional()
  @IsEnum(['AVAILABLE', 'OCCUPIED', 'RESERVED'])
  status?: 'AVAILABLE' | 'OCCUPIED' | 'RESERVED';
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
}

export class RestaurantOrderItemInputDto {
  @ApiProperty() @IsString() productId!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() variantId?: string;
  @ApiProperty({ default: 1 }) @IsOptional() @IsInt() @Min(1) @Max(1000) quantity?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(255) note?: string;
  @ApiPropertyOptional({ example: 'Grill' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  station?: string;
}

export class CreateRestaurantOrderDto {
  @ApiProperty() @IsString() branchId!: string;
  @ApiProperty({ enum: ['DINE_IN', 'TAKEAWAY'] })
  @IsEnum(['DINE_IN', 'TAKEAWAY'])
  type!: 'DINE_IN' | 'TAKEAWAY';
  @ApiPropertyOptional({ description: 'Required for DINE_IN' })
  @IsOptional()
  @IsString()
  tableId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) customerName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) customerPhone?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() customerId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) note?: string;
  @ApiProperty({ type: [RestaurantOrderItemInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => RestaurantOrderItemInputDto)
  items!: RestaurantOrderItemInputDto[];
}

export class AddOrderItemsDto {
  @ApiProperty({ type: [RestaurantOrderItemInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => RestaurantOrderItemInputDto)
  items!: RestaurantOrderItemInputDto[];
}

export class UpdateOrderItemStatusDto {
  @ApiProperty({ enum: ['PENDING', 'PREPARING', 'READY', 'SERVED', 'CANCELLED'] })
  @IsEnum(['PENDING', 'PREPARING', 'READY', 'SERVED', 'CANCELLED'])
  status!: 'PENDING' | 'PREPARING' | 'READY' | 'SERVED' | 'CANCELLED';
}

export class UpdateOrderStatusDto {
  @ApiProperty({ enum: ['OPEN', 'PREPARING', 'READY', 'SERVED', 'CANCELLED'] })
  @IsEnum(['OPEN', 'PREPARING', 'READY', 'SERVED', 'CANCELLED'])
  status!: 'OPEN' | 'PREPARING' | 'READY' | 'SERVED' | 'CANCELLED';
}

export class BillOrderDto {
  @ApiProperty({ type: [SalePaymentInputDto] })
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => SalePaymentInputDto)
  payments!: SalePaymentInputDto[];

  @ApiPropertyOptional() @IsOptional() @IsString() customerId?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  invoiceDiscountPercent?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(128) idempotencyKey?: string;
}

export class CreateSplitDto {
  @ApiProperty({ example: 3, description: 'Equal shares, 2-10' })
  @IsInt() @Min(2) @Max(10) shares!: number;
}

export class PaySplitShareDto {
  @ApiProperty({ enum: ['CASH', 'BKASH', 'NAGAD', 'ROCKET', 'CARD', 'BANK'] })
  @IsEnum(['CASH', 'BKASH', 'NAGAD', 'ROCKET', 'CARD', 'BANK'])
  method!: 'CASH' | 'BKASH' | 'NAGAD' | 'ROCKET' | 'CARD' | 'BANK';
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) reference?: string;
}

export const RESERVATION_STATUSES = ['BOOKED', 'SEATED', 'COMPLETED', 'CANCELLED', 'NO_SHOW'] as const;
export type ReservationStatusValue = (typeof RESERVATION_STATUSES)[number];
export const RESERVATION_TRANSITIONS: Record<ReservationStatusValue, ReservationStatusValue[]> = {
  BOOKED: ['SEATED', 'CANCELLED', 'NO_SHOW'],
  SEATED: ['COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
  NO_SHOW: [],
};

export class CreateReservationDto {
  @ApiProperty() @IsString() branchId!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() tableId?: string;
  @ApiProperty() @IsString() @MaxLength(160) customerName!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) customerPhone?: string;
  @ApiProperty({ default: 2 }) @IsOptional() @IsInt() @Min(1) @Max(100) partySize?: number;
  @ApiProperty({ example: '2026-12-27T13:00:00.000Z' }) @IsDateString() reservedAt!: string;
  @ApiProperty({ default: 90 }) @IsOptional() @IsInt() @Min(15) @Max(720) durationMinutes?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class UpdateReservationDto {
  @ApiPropertyOptional() @IsOptional() @IsString() tableId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(160) customerName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) customerPhone?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(100) partySize?: number;
  @ApiPropertyOptional() @IsOptional() @IsDateString() reservedAt?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(15) @Max(720) durationMinutes?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class UpdateReservationStatusDto {
  @ApiProperty({ enum: RESERVATION_STATUSES })
  @IsEnum(RESERVATION_STATUSES)
  status!: ReservationStatusValue;
}


export const WARRANTY_CLAIM_STATUSES = [
  'RECEIVED',
  'IN_SERVICE',
  'READY',
  'DELIVERED',
  'REJECTED',
] as const;
export type WarrantyClaimStatusValue = (typeof WARRANTY_CLAIM_STATUSES)[number];

/** Forward-only lifecycle; REJECTED only from RECEIVED/IN_SERVICE,
 * DELIVERED and REJECTED are terminal. */
export const WARRANTY_CLAIM_TRANSITIONS: Record<WarrantyClaimStatusValue, WarrantyClaimStatusValue[]> =
  {
    RECEIVED: ['IN_SERVICE', 'REJECTED'],
    IN_SERVICE: ['READY', 'REJECTED'],
    READY: ['DELIVERED'],
    DELIVERED: [],
    REJECTED: [],
  };

export class CreateWarrantyClaimDto {
  @ApiPropertyOptional({ description: 'Serial/IMEI; matched to a SerialUnit in this tenant when found' })
  @IsOptional() @IsString() @MaxLength(128) serialNo?: string;
  @ApiPropertyOptional({ description: 'Snapshot; defaults from matched serial product' })
  @IsOptional() @IsString() @MaxLength(200) productName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() customerId?: string;
  @ApiPropertyOptional({ description: 'Snapshot; defaults from customer / sale customer' })
  @IsOptional() @IsString() @MaxLength(160) customerName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) customerPhone?: string;
  @ApiProperty({ example: 'Display flickering, touch not working on left side' })
  @IsString() @MaxLength(1000) issue!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() branchId?: string;
  @ApiPropertyOptional({ description: 'Expected ready date (ISO)' })
  @IsOptional() @IsDateString() expectedAt?: string;
  @ApiPropertyOptional({ description: 'Service charge in BDT (0 when free under warranty)' })
  @IsOptional() @IsNumber() @Min(0) @Max(10000000) serviceCost?: number;
}

export class UpdateWarrantyClaimStatusDto {
  @ApiProperty({ enum: WARRANTY_CLAIM_STATUSES })
  @IsEnum(WARRANTY_CLAIM_STATUSES)
  status!: WarrantyClaimStatusValue;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) resolutionNotes?: string;
}

export class UpdateWarrantyClaimDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) resolutionNotes?: string;
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(0) @Max(10000000) serviceCost?: number;
  @ApiPropertyOptional({ description: 'Expected ready date (ISO); null clears' })
  @IsOptional() @IsDateString() expectedAt?: string;
}

export class ListWarrantyClaimsQueryDto {
  @ApiPropertyOptional({ enum: WARRANTY_CLAIM_STATUSES })
  @IsOptional() @IsEnum(WARRANTY_CLAIM_STATUSES) status?: WarrantyClaimStatusValue;
  @ApiPropertyOptional({ description: 'Claim no / serial / customer name / phone search' })
  @IsOptional() @IsString() @MaxLength(128) search?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() branchId?: string;
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @ApiPropertyOptional({ default: 50 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) pageSize?: number;
}

const dec2 = (v: unknown) => (v == null ? null : Number(v).toFixed(2));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const serializeBatch = (b: any) => ({
  ...b,
  costPrice: dec2(b.costPrice),
  expired: !!b.expiryDate && new Date(b.expiryDate).getTime() < Date.now() - 86400000,
  daysToExpiry: b.expiryDate
    ? Math.ceil((new Date(b.expiryDate).getTime() - Date.now()) / 86400000)
    : null,
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const serializeOrder = (o: any) => ({
  ...o,
  total: o.items
    ? o.items
        .filter((i: { status: string }) => i.status !== 'CANCELLED')
        .reduce(
          (s: number, i: { quantity: number; unitPrice: unknown }) =>
            s + i.quantity * Number(i.unitPrice),
          0,
        )
        .toFixed(2)
    : undefined,
  items: o.items?.map((i: Record<string, unknown>) => ({ ...i, unitPrice: dec2(i.unitPrice) })),
  splitShares: o.splitShares?.map((sh: Record<string, unknown>) => ({
    ...sh,
    amount: dec2(sh.amount),
  })),
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const serializeClaim = (c: any) => ({
  ...c,
  serviceCost: dec2(c.serviceCost),
  // Live-computed alongside the stored snapshot flag.
  inWarrantyNow: !!c.warrantyExpiresAt && new Date(c.warrantyExpiresAt).getTime() > Date.now(),
});

@Injectable()
export class SpecializedService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccess: BranchAccessService,
    private readonly sales: SalesService,
  ) {}

  private tenant(user: AuthenticatedUser) {
    return this.prisma.tenant(user.tenantId);
  }

  // -------------------------------------------------------------- pharmacy
  async listBatches(
    user: AuthenticatedUser,
    query: { branchId?: string; warehouseId?: string; productId?: string },
  ) {
    if (query.branchId) await this.branchAccess.assertBranchAccess(user, query.branchId);
    const rows = await this.tenant(user).stockBatch.findMany({
      where: {
        ...(query.branchId ? { branchId: query.branchId } : {}),
        ...(query.warehouseId ? { warehouseId: query.warehouseId } : {}),
        ...(query.productId ? { productId: query.productId } : {}),
      },
      include: {
        product: {
          select: {
            id: true,
            name: true,
            genericName: true,
            strength: true,
            dosageForm: true,
            brand: { select: { name: true } },
          },
        },
        variant: { select: { id: true, name: true } },
        branch: { select: { id: true, name: true } },
        warehouse: { select: { id: true, name: true } },
      },
      orderBy: [{ expiryDate: { sort: 'asc', nulls: 'last' } }, { receivedAt: 'asc' }],
      take: 500,
    });
    return { items: rows.map(serializeBatch) };
  }

  async expiryAlerts(user: AuthenticatedUser, days = 30, branchId?: string) {
    if (branchId) await this.branchAccess.assertBranchAccess(user, branchId);
    const until = new Date(Date.now() + days * 86400000);
    const rows = await this.tenant(user).stockBatch.findMany({
      where: {
        quantity: { gt: 0 },
        expiryDate: { not: null, lte: until },
        ...(branchId ? { branchId } : {}),
      },
      include: {
        product: { select: { id: true, name: true, genericName: true, costPricePoisha: true } },
        branch: { select: { id: true, name: true } },
      },
      orderBy: { expiryDate: 'asc' },
      take: 500,
    });
    const items = rows.map((b) => ({
      ...serializeBatch(b),
      valueAtCost: (
        b.quantity * (b.costPrice != null ? Number(b.costPrice) : b.product.costPricePoisha / 100)
      ).toFixed(2),
    }));
    return {
      days,
      expiredCount: items.filter((i) => i.expired).length,
      expiringCount: items.filter((i) => !i.expired).length,
      totalValueAtCost: items.reduce((s, i) => s + Number(i.valueAtCost), 0).toFixed(2),
      items,
    };
  }

  // -------------------------------------------------------------- clothing
  async bulkVariants(user: AuthenticatedUser, productId: string, dto: BulkVariantsDto) {
    const db = this.tenant(user);
    const product = await db.product.findFirst({ where: { id: productId, deletedAt: null } });
    if (!product) throw new NotFoundException('Product not found');
    const existing = await db.productVariant.findMany({
      where: { productId, deletedAt: null },
      select: { name: true, sku: true, attributes: true },
    });
    const existingKeys = new Set(
      existing.map((v) => {
        const a = (v.attributes ?? {}) as Record<string, unknown>;
        return `${String(a.size ?? '').toLowerCase()}|${String(a.color ?? '').toLowerCase()}`;
      }),
    );
    const existingSkus = new Set(existing.map((v) => v.sku).filter(Boolean));
    const created: unknown[] = [];
    let skipped = 0;
    for (const size of dto.sizes) {
      for (const color of dto.colors) {
        const key = `${size.trim().toLowerCase()}|${color.trim().toLowerCase()}`;
        if (existingKeys.has(key)) {
          skipped += 1;
          continue;
        }
        const sku = dto.skuPrefix
          ? `${dto.skuPrefix}-${size}-${color}`
              .toUpperCase()
              .replace(/[^A-Z0-9-]/g, '-')
              .slice(0, 64)
          : null;
        if (sku && existingSkus.has(sku)) {
          skipped += 1;
          continue;
        }
        const variant = await db.productVariant.create({
          data: {
            tenantId: user.tenantId,
            productId,
            name: `${size} / ${color}`,
            sku,
            attributes: { size, color },
            salePricePoisha: dto.salePricePoisha ?? null,
            costPricePoisha: dto.costPricePoisha ?? null,
            wholesalePricePoisha: dto.wholesalePricePoisha ?? null,
            salePrice: dto.salePricePoisha != null ? (dto.salePricePoisha / 100).toFixed(2) : null,
            costPrice: dto.costPricePoisha != null ? (dto.costPricePoisha / 100).toFixed(2) : null,
            wholesalePrice:
              dto.wholesalePricePoisha != null ? (dto.wholesalePricePoisha / 100).toFixed(2) : null,
          },
        });
        created.push(variant);
        existingKeys.add(key);
        if (sku) existingSkus.add(sku);
      }
    }
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'product.variant.bulk_create',
      entityType: 'Product',
      entityId: productId,
      metadata: { created: created.length, skipped },
    });
    return { created, createdCount: created.length, skipped };
  }

  async variantMatrix(user: AuthenticatedUser, productId: string, branchId?: string) {
    const db = this.tenant(user);
    const product = await db.product.findFirst({
      where: { id: productId, deletedAt: null },
      select: { id: true, name: true },
    });
    if (!product) throw new NotFoundException('Product not found');
    if (branchId) await this.branchAccess.assertBranchAccess(user, branchId);
    const [variants, stocks] = await Promise.all([
      db.productVariant.findMany({
        where: { productId, deletedAt: null },
        orderBy: { name: 'asc' },
      }),
      db.branchStock.findMany({
        where: { productId, variantId: { not: null }, ...(branchId ? { branchId } : {}) },
      }),
    ]);
    const qty = new Map<string, number>();
    for (const s of stocks) qty.set(s.variantId!, (qty.get(s.variantId!) ?? 0) + s.quantity);
    const sizes = [
      ...new Set(
        variants.map((v) => String(((v.attributes ?? {}) as Record<string, unknown>).size ?? '')),
      ),
    ].filter(Boolean);
    const colors = [
      ...new Set(
        variants.map((v) => String(((v.attributes ?? {}) as Record<string, unknown>).color ?? '')),
      ),
    ].filter(Boolean);
    return {
      product,
      branchId: branchId ?? null,
      sizes,
      colors,
      variants: variants.map((v) => {
        const a = (v.attributes ?? {}) as Record<string, unknown>;
        return {
          id: v.id,
          name: v.name,
          sku: v.sku,
          barcode: v.barcode,
          size: a.size ?? null,
          color: a.color ?? null,
          quantity: qty.get(v.id) ?? 0,
          salePricePoisha: v.salePricePoisha,
          isActive: v.isActive,
        };
      }),
    };
  }

  // ------------------------------------------------------------ electronics
  async listSerials(
    user: AuthenticatedUser,
    query: { search?: string; status?: string; productId?: string; branchId?: string },
  ) {
    if (query.branchId) await this.branchAccess.assertBranchAccess(user, query.branchId);
    const rows = await this.tenant(user).serialUnit.findMany({
      where: {
        ...(query.status ? { status: query.status as never } : {}),
        ...(query.productId ? { productId: query.productId } : {}),
        ...(query.branchId ? { branchId: query.branchId } : {}),
        ...(query.search
          ? { serialNo: { contains: query.search, mode: 'insensitive' as const } }
          : {}),
      },
      include: {
        product: { select: { id: true, name: true, warrantyMonths: true } },
        variant: { select: { id: true, name: true } },
        branch: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    const saleIds = [...new Set(rows.map((r) => r.saleId).filter(Boolean))] as string[];
    const sales = saleIds.length
      ? await this.tenant(user).sale.findMany({
          where: { id: { in: saleIds } },
          select: { id: true, invoiceNo: true, soldAt: true },
        })
      : [];
    const saleById = new Map(sales.map((s) => [s.id, s]));
    return {
      items: rows.map((r) => ({
        ...r,
        sale: r.saleId ? (saleById.get(r.saleId) ?? null) : null,
        warrantyRemainingDays: r.warrantyExpiresAt
          ? Math.ceil((r.warrantyExpiresAt.getTime() - Date.now()) / 86400000)
          : null,
        underWarranty: !!r.warrantyExpiresAt && r.warrantyExpiresAt.getTime() > Date.now(),
      })),
    };
  }

  async updateSerial(user: AuthenticatedUser, id: string, dto: UpdateSerialDto) {
    const db = this.tenant(user);
    const existing = await db.serialUnit.findFirst({ where: { id } });
    if (!existing) throw new NotFoundException('Serial unit not found');
    if (dto.status === 'IN_STOCK' && existing.status === 'SOLD') {
      throw new UnprocessableEntityException(
        'A sold serial returns via sales return, not manual edit',
      );
    }
    const { count } = await db.serialUnit.updateMany({
      where: { id },
      data: {
        ...(dto.status ? { status: dto.status } : {}),
        ...(dto.note !== undefined ? { note: dto.note } : {}),
      },
    });
    if (count === 0) throw new NotFoundException('Serial unit not found');
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'serial.update',
      entityType: 'SerialUnit',
      entityId: id,
      metadata: { serialNo: existing.serialNo, status: dto.status ?? existing.status },
    });
    return db.serialUnit.findFirst({ where: { id } });
  }


  // -------------------------------------------------------- warranty claims
  async createWarrantyClaim(user: AuthenticatedUser, dto: CreateWarrantyClaimDto) {
    const db = this.tenant(user);
    if (dto.branchId) {
      await this.branchAccess.assertBranchAccess(user, dto.branchId);
      const branch = await db.branch.findFirst({
        where: { id: dto.branchId, deletedAt: null },
        select: { id: true },
      });
      if (!branch) throw new NotFoundException('Branch not found');
    }
    // Serial match is tenant-scoped: another tenant's serial never links.
    const serialNo = dto.serialNo?.trim() || null;
    const unit = serialNo
      ? await db.serialUnit.findFirst({
          where: { serialNo },
          include: { product: { select: { id: true, name: true } } },
        })
      : null;
    let customer: { id: string; name: string; phone: string | null } | null = null;
    if (dto.customerId) {
      customer = await db.customer.findFirst({
        where: { id: dto.customerId, deletedAt: null },
        select: { id: true, name: true, phone: true },
      });
      if (!customer) throw new NotFoundException('Customer not found');
    } else if (unit?.saleId) {
      const sale = await db.sale.findFirst({
        where: { id: unit.saleId },
        select: { customer: { select: { id: true, name: true, phone: true } } },
      });
      customer = sale?.customer ?? null;
    }
    const productName = dto.productName?.trim() || unit?.product.name;
    if (!productName) {
      throw new BadRequestException(
        'productName is required when the serial does not match a known unit',
      );
    }
    const customerName = dto.customerName?.trim() || customer?.name;
    if (!customerName) throw new BadRequestException('customerName is required');
    const warrantyExpiresAt = unit?.warrantyExpiresAt ?? null;
    const inWarranty = !!warrantyExpiresAt && warrantyExpiresAt.getTime() > Date.now();

    const claim = await this.prisma.db.$transaction(async (tx) => {
      // Claim number counter: same lock pattern as invoice numbering.
      await tx.$executeRaw`
        INSERT INTO "TenantCounter" ("id","tenantId","key","value","createdAt","updatedAt")
        VALUES (gen_random_uuid()::text, ${user.tenantId}, 'WARRANTY_CLAIM', 0, now(), now())
        ON CONFLICT ("tenantId","key") DO NOTHING`;
      const counterRows = await tx.$queryRaw<{ id: string; value: number }[]>`
        SELECT "id","value" FROM "TenantCounter"
        WHERE "tenantId" = ${user.tenantId} AND "key" = 'WARRANTY_CLAIM' FOR UPDATE`;
      const counter = counterRows[0]!;
      let next = counter.value;
      let claimNo = '';
      for (;;) {
        next += 1;
        claimNo = `WC-${String(next).padStart(6, '0')}`;
        const clash = await tx.warrantyClaim.findFirst({
          where: { tenantId: user.tenantId, claimNo },
          select: { id: true },
        });
        if (!clash) break;
      }
      await tx.tenantCounter.update({ where: { id: counter.id }, data: { value: next } });
      const created = await tx.warrantyClaim.create({
        data: {
          tenantId: user.tenantId,
          branchId: dto.branchId ?? unit?.branchId ?? null,
          serialUnitId: unit?.id ?? null,
          customerId: customer?.id ?? null,
          claimNo,
          productName,
          serialNo,
          customerName,
          customerPhone: dto.customerPhone?.trim() || customer?.phone || null,
          issue: dto.issue.trim(),
          inWarranty,
          warrantyExpiresAt,
          expectedAt: dto.expectedAt ? new Date(dto.expectedAt) : null,
          serviceCost: (dto.serviceCost ?? 0).toFixed(2),
          createdByMembershipId: user.membershipId,
        },
        include: {
          branch: { select: { id: true, name: true } },
          customer: { select: { id: true, name: true, phone: true } },
          serialUnit: { select: { id: true, serialNo: true, status: true } },
        },
      });
      if (unit && unit.status === 'SOLD') {
        await tx.serialUnit.update({
          where: { id: unit.id },
          data: { status: 'CLAIMED' },
        });
      }
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'warranty.claim.create',
          entityType: 'WarrantyClaim',
          entityId: created.id,
          metadata: { claimNo, serialNo, inWarranty },
        },
      });
      return created;
    });
    return serializeClaim(claim);
  }

  async listWarrantyClaims(user: AuthenticatedUser, query: ListWarrantyClaimsQueryDto) {
    if (query.branchId) await this.branchAccess.assertBranchAccess(user, query.branchId);
    const allowed = await this.branchAccess.allowedBranchIds(user);
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 50;
    const search = query.search?.trim();
    const where = {
      ...(query.status ? { status: query.status } : {}),
      AND: [
        ...(query.branchId
          ? [{ branchId: query.branchId }]
          : allowed !== null
            ? [{ OR: [{ branchId: { in: allowed } }, { branchId: null }] }]
            : []),
        ...(search
          ? [
              {
                OR: [
                  { claimNo: { contains: search, mode: 'insensitive' as const } },
                  { serialNo: { contains: search, mode: 'insensitive' as const } },
                  { customerName: { contains: search, mode: 'insensitive' as const } },
                  { customerPhone: { contains: search } },
                  { productName: { contains: search, mode: 'insensitive' as const } },
                ],
              },
            ]
          : []),
      ],
    };
    const db = this.tenant(user);
    const [total, rows, byStatus] = await Promise.all([
      db.warrantyClaim.count({ where }),
      db.warrantyClaim.findMany({
        where,
        include: {
          branch: { select: { id: true, name: true } },
          customer: { select: { id: true, name: true, phone: true } },
        },
        orderBy: { receivedAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      db.warrantyClaim.groupBy({ by: ['status'], _count: { _all: true } }),
    ]);
    return {
      items: rows.map(serializeClaim),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
      counts: Object.fromEntries(byStatus.map((r) => [r.status, r._count._all])),
    };
  }

  private async getClaimRow(user: AuthenticatedUser, id: string) {
    const claim = await this.tenant(user).warrantyClaim.findFirst({
      where: { id },
      include: {
        branch: { select: { id: true, name: true } },
        customer: { select: { id: true, name: true, phone: true } },
        serialUnit: {
          select: {
            id: true,
            serialNo: true,
            status: true,
            warrantyMonths: true,
            warrantyExpiresAt: true,
            soldAt: true,
            product: { select: { id: true, name: true } },
          },
        },
      },
    });
    if (!claim) throw new NotFoundException('Warranty claim not found');
    if (claim.branchId) await this.branchAccess.assertBranchAccess(user, claim.branchId);
    return claim;
  }

  async getWarrantyClaim(user: AuthenticatedUser, id: string) {
    return serializeClaim(await this.getClaimRow(user, id));
  }

  async updateWarrantyClaimStatus(
    user: AuthenticatedUser,
    id: string,
    dto: UpdateWarrantyClaimStatusDto,
  ) {
    const claim = await this.getClaimRow(user, id);
    const allowedNext = WARRANTY_CLAIM_TRANSITIONS[claim.status as WarrantyClaimStatusValue];
    if (!allowedNext.includes(dto.status)) {
      throw new UnprocessableEntityException(
        `Claim cannot go from ${claim.status} to ${dto.status}`,
      );
    }
    const terminal = dto.status === 'DELIVERED' || dto.status === 'REJECTED';
    await this.prisma.db.$transaction(async (tx) => {
      await tx.warrantyClaim.update({
        where: { id },
        data: {
          status: dto.status,
          ...(terminal ? { resolvedAt: new Date() } : {}),
          ...(dto.resolutionNotes !== undefined
            ? { resolutionNotes: dto.resolutionNotes.trim() || null }
            : {}),
        },
      });
      // Unit handed back / claim rejected: serial returns to SOLD state.
      if (terminal && claim.serialUnitId) {
        await tx.serialUnit.updateMany({
          where: { id: claim.serialUnitId, tenantId: user.tenantId, status: 'CLAIMED' },
          data: { status: 'SOLD' },
        });
      }
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'warranty.claim.status',
          entityType: 'WarrantyClaim',
          entityId: id,
          metadata: { claimNo: claim.claimNo, from: claim.status, to: dto.status },
        },
      });
    });
    return this.getWarrantyClaim(user, id);
  }

  async updateWarrantyClaim(user: AuthenticatedUser, id: string, dto: UpdateWarrantyClaimDto) {
    const claim = await this.getClaimRow(user, id);
    if (claim.status === 'DELIVERED' || claim.status === 'REJECTED') {
      throw new UnprocessableEntityException(`Claim is ${claim.status} and can no longer be edited`);
    }
    await this.tenant(user).warrantyClaim.updateMany({
      where: { id },
      data: {
        ...(dto.resolutionNotes !== undefined
          ? { resolutionNotes: dto.resolutionNotes.trim() || null }
          : {}),
        ...(dto.serviceCost !== undefined ? { serviceCost: dto.serviceCost.toFixed(2) } : {}),
        ...(dto.expectedAt !== undefined ? { expectedAt: new Date(dto.expectedAt) } : {}),
      },
    });
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'warranty.claim.update',
      entityType: 'WarrantyClaim',
      entityId: id,
      metadata: { claimNo: claim.claimNo },
    });
    return this.getWarrantyClaim(user, id);
  }

  // ------------------------------------------------------------- restaurant
  async listTables(user: AuthenticatedUser, branchId?: string) {
    if (branchId) await this.branchAccess.assertBranchAccess(user, branchId);
    const allowed = await this.branchAccess.allowedBranchIds(user);
    return {
      items: await this.tenant(user).restaurantTable.findMany({
        where: {
          isActive: true,
          ...(branchId ? { branchId } : allowed !== null ? { branchId: { in: allowed } } : {}),
        },
        include: { branch: { select: { id: true, name: true } } },
        orderBy: [{ branchId: 'asc' }, { code: 'asc' }],
      }),
    };
  }

  async createTable(user: AuthenticatedUser, dto: CreateTableDto) {
    await this.branchAccess.assertBranchAccess(user, dto.branchId);
    const branch = await this.tenant(user).branch.findFirst({
      where: { id: dto.branchId, deletedAt: null },
      select: { id: true },
    });
    if (!branch) throw new NotFoundException('Branch not found');
    try {
      return await this.tenant(user).restaurantTable.create({
        data: {
          tenantId: user.tenantId,
          branchId: dto.branchId,
          name: dto.name.trim(),
          code: dto.code.trim().toUpperCase(),
          seats: dto.seats ?? 4,
        },
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        throw new UnprocessableEntityException('Table code already exists in this branch');
      }
      throw err;
    }
  }

  async updateTable(user: AuthenticatedUser, id: string, dto: UpdateTableDto) {
    const db = this.tenant(user);
    const table = await db.restaurantTable.findFirst({ where: { id } });
    if (!table) throw new NotFoundException('Table not found');
    await this.branchAccess.assertBranchAccess(user, table.branchId);
    await db.restaurantTable.updateMany({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.seats !== undefined ? { seats: dto.seats } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
    return db.restaurantTable.findFirst({ where: { id } });
  }

  private async resolveMenuItems(user: AuthenticatedUser, inputs: RestaurantOrderItemInputDto[]) {
    const db = this.tenant(user);
    const resolved = [];
    for (const input of inputs) {
      const product = await db.product.findFirst({
        where: { id: input.productId, deletedAt: null },
        include: { variants: true },
      });
      if (!product) throw new NotFoundException(`Product not found: ${input.productId}`);
      if (!product.isMenuItem || !product.menuAvailable || !product.isActive) {
        throw new UnprocessableEntityException(`${product.name} is not an available menu item`);
      }
      let unitPricePoisha = product.salePricePoisha;
      let variantName: string | null = null;
      if (input.variantId) {
        const variant = product.variants.find((v) => v.id === input.variantId);
        if (!variant || !variant.isActive || variant.deletedAt) {
          throw new NotFoundException(`Variant not found for ${product.name}`);
        }
        variantName = variant.name;
        if (variant.salePricePoisha != null) unitPricePoisha = variant.salePricePoisha;
      }
      resolved.push({
        tenantId: user.tenantId,
        productId: product.id,
        variantId: input.variantId ?? null,
        productName: variantName ? `${product.name} (${variantName})` : product.name,
        quantity: input.quantity ?? 1,
        unitPrice: (unitPricePoisha / 100).toFixed(2),
        note: input.note?.trim() || null,
        station: input.station?.trim() || null,
      });
    }
    return resolved;
  }

  async createOrder(user: AuthenticatedUser, dto: CreateRestaurantOrderDto) {
    await this.branchAccess.assertBranchAccess(user, dto.branchId);
    const db = this.tenant(user);
    const branch = await db.branch.findFirst({
      where: { id: dto.branchId, deletedAt: null, isActive: true },
      select: { id: true },
    });
    if (!branch) throw new NotFoundException('Branch not found');
    if (dto.type === 'DINE_IN' && !dto.tableId) {
      throw new BadRequestException('tableId is required for dine-in orders');
    }
    // Phase 15 audit: customerId must belong to this tenant (was stored
    // unvalidated, allowing cross-tenant FK linkage).
    if (dto.customerId) {
      const customer = await this.prisma.tenant(user.tenantId).customer.findFirst({
        where: { id: dto.customerId, deletedAt: null },
        select: { id: true },
      });
      if (!customer) throw new NotFoundException('Customer not found');
    }
    const items = await this.resolveMenuItems(user, dto.items);
    const order = await this.prisma.db.$transaction(async (tx) => {
      let table = null;
      if (dto.tableId) {
        table = await tx.restaurantTable.findFirst({
          where: {
            id: dto.tableId,
            tenantId: user.tenantId,
            branchId: dto.branchId,
            isActive: true,
          },
        });
        if (!table) throw new NotFoundException('Table not found in this branch');
        if (dto.type === 'DINE_IN' && table.status === 'OCCUPIED') {
          const open = await tx.restaurantOrder.findFirst({
            where: {
              tenantId: user.tenantId,
              tableId: table.id,
              status: { in: ['OPEN', 'PREPARING', 'READY', 'SERVED'] },
            },
            select: { id: true },
          });
          if (open)
            throw new UnprocessableEntityException(`Table ${table.code} already has an open order`);
        }
      }
      const created = await tx.restaurantOrder.create({
        data: {
          tenantId: user.tenantId,
          branchId: dto.branchId,
          tableId: dto.type === 'DINE_IN' ? dto.tableId : null,
          type: dto.type,
          customerName: dto.customerName?.trim() || null,
          customerPhone: dto.customerPhone?.trim() || null,
          customerId: dto.customerId ?? null,
          note: dto.note?.trim() || null,
          openedByMembershipId: user.membershipId,
          items: { create: items },
        },
        include: { items: true, table: true },
      });
      if (table && dto.type === 'DINE_IN') {
        await tx.restaurantTable.update({ where: { id: table.id }, data: { status: 'OCCUPIED' } });
      }
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'restaurant.order.create',
          entityType: 'RestaurantOrder',
          entityId: created.id,
          metadata: { type: dto.type, tableId: created.tableId, items: items.length },
        },
      });
      return created;
    });
    return serializeOrder(order);
  }

  async listOrders(user: AuthenticatedUser, query: { branchId?: string; status?: string }) {
    if (query.branchId) await this.branchAccess.assertBranchAccess(user, query.branchId);
    const allowed = await this.branchAccess.allowedBranchIds(user);
    const rows = await this.tenant(user).restaurantOrder.findMany({
      where: {
        ...(query.branchId
          ? { branchId: query.branchId }
          : allowed !== null
            ? { branchId: { in: allowed } }
            : {}),
        ...(query.status ? { status: query.status as never } : {}),
      },
      include: { items: { orderBy: { createdAt: 'asc' } }, table: true, splitShares: { orderBy: { shareIndex: 'asc' } } },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return { items: rows.map(serializeOrder) };
  }

  private async getOrderRow(user: AuthenticatedUser, id: string) {
    const order = await this.tenant(user).restaurantOrder.findFirst({
      where: { id },
      include: {
        items: { orderBy: { createdAt: 'asc' } },
        table: true,
        splitShares: { orderBy: { shareIndex: 'asc' } },
      },
    });
    if (!order) throw new NotFoundException('Restaurant order not found');
    await this.branchAccess.assertBranchAccess(user, order.branchId);
    return order;
  }

  async getOrder(user: AuthenticatedUser, id: string) {
    return serializeOrder(await this.getOrderRow(user, id));
  }

  async addOrderItems(user: AuthenticatedUser, id: string, dto: AddOrderItemsDto) {
    const order = await this.getOrderRow(user, id);
    if ((order as { splitShares?: unknown[] }).splitShares?.length) {
      throw new UnprocessableEntityException('Order bill is split; items can no longer change');
    }
    if (!['OPEN', 'PREPARING'].includes(order.status)) {
      throw new UnprocessableEntityException(`Cannot add items to a ${order.status} order`);
    }
    const items = await this.resolveMenuItems(user, dto.items);
    await this.prisma.db.restaurantOrderItem.createMany({
      data: items.map((i) => ({ ...i, orderId: id })),
    });
    return this.getOrder(user, id);
  }

  async updateOrderItemStatus(
    user: AuthenticatedUser,
    orderId: string,
    itemId: string,
    dto: UpdateOrderItemStatusDto,
  ) {
    const order = await this.getOrderRow(user, orderId);
    if (['BILLED', 'CANCELLED'].includes(order.status)) {
      throw new UnprocessableEntityException(`Order is ${order.status}`);
    }
    const item = order.items.find((i) => i.id === itemId);
    if (!item) throw new NotFoundException('Order item not found');
    const flow = ['PENDING', 'PREPARING', 'READY', 'SERVED'];
    if (
      dto.status !== 'CANCELLED' &&
      item.status !== 'CANCELLED' &&
      flow.indexOf(dto.status) < flow.indexOf(item.status)
    ) {
      throw new UnprocessableEntityException(
        `Item cannot go back from ${item.status} to ${dto.status}`,
      );
    }
    await this.tenant(user).restaurantOrderItem.updateMany({
      where: { id: itemId, orderId },
      data: { status: dto.status },
    });
    // Derive order status from active items (kitchen progress).
    const fresh = await this.getOrderRow(user, orderId);
    const active = fresh.items.filter((i) => i.status !== 'CANCELLED');
    let derived: string | null = null;
    if (active.length && active.every((i) => i.status === 'SERVED')) derived = 'SERVED';
    else if (active.length && active.every((i) => ['READY', 'SERVED'].includes(i.status)))
      derived = 'READY';
    else if (active.some((i) => i.status === 'PREPARING')) derived = 'PREPARING';
    if (derived && derived !== fresh.status) {
      await this.tenant(user).restaurantOrder.updateMany({
        where: { id: orderId },
        data: { status: derived as never },
      });
    }
    return this.getOrder(user, orderId);
  }

  async updateOrderStatus(user: AuthenticatedUser, id: string, dto: UpdateOrderStatusDto) {
    const order = await this.getOrderRow(user, id);
    const transitions: Record<string, string[]> = {
      OPEN: ['PREPARING', 'READY', 'SERVED', 'CANCELLED'],
      PREPARING: ['READY', 'SERVED', 'CANCELLED'],
      READY: ['SERVED', 'CANCELLED'],
      SERVED: ['CANCELLED'],
      BILLED: [],
      CANCELLED: [],
    };
    if (
      dto.status === 'CANCELLED' &&
      ((order as { splitShares?: { status: string }[] }).splitShares ?? []).some(
        (sh) => sh.status === 'PAID',
      )
    ) {
      throw new UnprocessableEntityException('Cannot cancel: split shares already paid');
    }
    if (!transitions[order.status]?.includes(dto.status)) {
      throw new UnprocessableEntityException(
        `Order cannot go from ${order.status} to ${dto.status}`,
      );
    }
    await this.prisma.db.$transaction(async (tx) => {
      await tx.restaurantOrder.update({ where: { id }, data: { status: dto.status } });
      if (dto.status === 'CANCELLED' && order.tableId) {
        await tx.restaurantTable.update({
          where: { id: order.tableId },
          data: { status: 'AVAILABLE' },
        });
      }
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action:
            dto.status === 'CANCELLED' ? 'restaurant.order.cancel' : 'restaurant.order.status',
          entityType: 'RestaurantOrder',
          entityId: id,
          metadata: { from: order.status, to: dto.status },
        },
      });
    });
    return this.getOrder(user, id);
  }

  async kitchenQueue(user: AuthenticatedUser, branchId?: string) {
    if (branchId) await this.branchAccess.assertBranchAccess(user, branchId);
    const allowed = await this.branchAccess.allowedBranchIds(user);
    const orders = await this.tenant(user).restaurantOrder.findMany({
      where: {
        status: { in: ['OPEN', 'PREPARING', 'READY'] },
        ...(branchId ? { branchId } : allowed !== null ? { branchId: { in: allowed } } : {}),
      },
      include: {
        table: { select: { id: true, name: true, code: true } },
        items: {
          where: { status: { in: ['PENDING', 'PREPARING', 'READY'] } },
          orderBy: { createdAt: 'asc' },
        },
      },
      orderBy: { createdAt: 'asc' },
      take: 100,
    });
    return {
      items: orders.filter((o) => o.items.length > 0).map(serializeOrder),
      counts: {
        pending: orders.flatMap((o) => o.items).filter((i) => i.status === 'PENDING').length,
        preparing: orders.flatMap((o) => o.items).filter((i) => i.status === 'PREPARING').length,
        ready: orders.flatMap((o) => o.items).filter((i) => i.status === 'READY').length,
      },
    };
  }

  /** Bill = real Sale through the shared sales service (stock, invoice,
   * payments, idempotency). Table freed, order BILLED with saleId. */
  async billOrder(user: AuthenticatedUser, id: string, dto: BillOrderDto) {
    const order = await this.getOrderRow(user, id);
    if (order.status === 'BILLED' && order.saleId) {
      const sale = await this.sales.get(user, order.saleId);
      return { order: serializeOrder(order), sale, replayed: true };
    }
    if (order.status === 'CANCELLED') {
      throw new UnprocessableEntityException('Cannot bill a cancelled order');
    }
    const splitShares =
      (order as { splitShares?: { status: string }[] }).splitShares ?? [];
    if (splitShares.length && !splitShares.every((sh) => sh.status === 'PAID')) {
      throw new UnprocessableEntityException(
        'Order bill is split; collect all shares instead of billing directly',
      );
    }
    const activeItems = order.items.filter((i) => i.status !== 'CANCELLED');
    if (activeItems.length === 0)
      throw new UnprocessableEntityException('Order has no items to bill');
    const { sale, replayed } = await this.sales.create(
      user,
      {
        branchId: order.branchId,
        customerId: dto.customerId ?? order.customerId ?? undefined,
        items: activeItems.map((i) => ({
          productId: i.productId,
          variantId: i.variantId ?? undefined,
          quantity: i.quantity,
        })),
        invoiceDiscountPercent: dto.invoiceDiscountPercent,
        payments: dto.payments,
        idempotencyKey: dto.idempotencyKey ?? `restaurant-order-${order.id}`,
        note: `Restaurant ${order.type}${order.table ? ` table ${order.table.code}` : ''}`,
      },
      undefined,
    );
    await this.prisma.db.$transaction(async (tx) => {
      await tx.restaurantOrder.update({
        where: { id },
        data: { status: 'BILLED', saleId: sale.id, billedAt: new Date() },
      });
      if (order.tableId) {
        await tx.restaurantTable.update({
          where: { id: order.tableId },
          data: { status: 'AVAILABLE' },
        });
      }
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'restaurant.order.bill',
          entityType: 'RestaurantOrder',
          entityId: id,
          metadata: { saleId: sale.id, invoiceNo: sale.invoiceNo },
        },
      });
    });
    return { order: await this.getOrder(user, id), sale, replayed };
  }

  // ------------------------------------------------------- split billing
  private async splitView(user: AuthenticatedUser, orderId: string) {
    const order = await this.getOrder(user, orderId);
    const shares = (order.splitShares ?? []) as { amount: string; status: string }[];
    const totalPoisha = shares.reduce((sum, sh) => sum + poishaOf(sh.amount), 0);
    const paidPoisha = shares
      .filter((sh) => sh.status === 'PAID')
      .reduce((sum, sh) => sum + poishaOf(sh.amount), 0);
    return {
      order,
      split: {
        shares: order.splitShares ?? [],
        total: dec(totalPoisha),
        paid: dec(paidPoisha),
        remaining: dec(totalPoisha - paidPoisha),
        paidCount: shares.filter((sh) => sh.status === 'PAID').length,
        shareCount: shares.length,
        complete: shares.length > 0 && shares.every((sh) => sh.status === 'PAID'),
      },
    };
  }

  /** Create equal split shares from order total + tenant tax (integer
   * poisha, exact sum). Idempotent: existing split is returned as-is. */
  async createSplit(user: AuthenticatedUser, id: string, dto: CreateSplitDto) {
    const order = await this.getOrderRow(user, id);
    if (['BILLED', 'CANCELLED'].includes(order.status)) {
      throw new UnprocessableEntityException(`Cannot split a ${order.status} order`);
    }
    const existing = (order as { splitShares?: unknown[] }).splitShares ?? [];
    if (existing.length) return this.splitView(user, id);
    const activeItems = order.items.filter((i) => i.status !== 'CANCELLED');
    if (!activeItems.length) throw new UnprocessableEntityException('Order has no items to split');
    const subtotalPoisha = activeItems.reduce(
      (sum, i) => sum + i.quantity * poishaOf(i.unitPrice),
      0,
    );
    const tenant = await this.prisma.db.tenant.findUnique({
      where: { id: user.tenantId },
      select: { settings: true },
    });
    const taxPoisha = pctOf(subtotalPoisha, mergedSettings(tenant?.settings).taxRatePercent);
    const amounts = splitBillPoisha(subtotalPoisha + taxPoisha, dto.shares);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.restaurantBillSplitShare.createMany({
        data: amounts.map((amount, shareIndex) => ({
          tenantId: user.tenantId,
          orderId: id,
          shareIndex,
          amount: dec(amount),
        })),
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'restaurant.order.split',
          entityType: 'RestaurantOrder',
          entityId: id,
          metadata: { shares: dto.shares, total: dec(subtotalPoisha + taxPoisha) },
        },
      });
    });
    return this.splitView(user, id);
  }

  /** Mark one share paid. When the last share is paid the order is billed
   * into ONE Sale (payments built from shares) — revenue counted once. */
  async paySplitShare(user: AuthenticatedUser, id: string, shareId: string, dto: PaySplitShareDto) {
    const order = await this.getOrderRow(user, id);
    if (order.status === 'CANCELLED') {
      throw new UnprocessableEntityException('Cannot pay a share of a cancelled order');
    }
    const share = await this.tenant(user).restaurantBillSplitShare.findFirst({
      where: { id: shareId, orderId: id },
    });
    if (!share) throw new NotFoundException('Split share not found');
    if (share.status === 'PAID') return this.splitView(user, id);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.restaurantBillSplitShare.update({
        where: { id: share.id },
        data: {
          status: 'PAID',
          method: dto.method,
          reference: dto.reference?.trim() || null,
          paidAt: new Date(),
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'restaurant.order.split.pay',
          entityType: 'RestaurantOrder',
          entityId: id,
          metadata: { shareIndex: share.shareIndex, amount: dec(poishaOf(share.amount)), method: dto.method },
        },
      });
    });
    const shares = await this.tenant(user).restaurantBillSplitShare.findMany({
      where: { orderId: id },
      orderBy: { shareIndex: 'asc' },
    });
    if (shares.length && shares.every((sh) => sh.status === 'PAID') && order.status !== 'BILLED') {
      await this.billOrder(user, id, {
        payments: shares
          .filter((sh) => poishaOf(sh.amount) > 0)
          .map((sh) => ({
            method: (sh.method ?? 'CASH') as never,
            amount: poishaOf(sh.amount) / 100,
            reference: sh.reference ?? undefined,
          })),
        // Explicit 0 disables customer-group auto discount so the Sale
        // total matches the split total guests already paid against.
        invoiceDiscountPercent: 0,
      });
    }
    return this.splitView(user, id);
  }

  // -------------------------------------------------------- reservations
  private async assertNoReservationConflict(
    user: AuthenticatedUser,
    input: { tableId?: string | null; reservedAt: Date; durationMinutes: number; excludeId?: string },
  ) {
    if (!input.tableId) return;
    const start = input.reservedAt.getTime();
    const end = start + input.durationMinutes * 60_000;
    const candidates = await this.tenant(user).restaurantReservation.findMany({
      where: {
        tableId: input.tableId,
        status: { in: ['BOOKED', 'SEATED'] },
        ...(input.excludeId ? { id: { not: input.excludeId } } : {}),
        reservedAt: { lt: new Date(end) },
      },
      select: { id: true, reservedAt: true, durationMinutes: true, customerName: true },
    });
    const clash = candidates.find(
      (c) => c.reservedAt.getTime() + c.durationMinutes * 60_000 > start,
    );
    if (clash) {
      throw new ConflictException(
        `Table already reserved at that time (${clash.customerName}, ${clash.reservedAt.toISOString()})`,
      );
    }
  }

  private async validateReservationTable(
    user: AuthenticatedUser,
    branchId: string,
    tableId?: string,
  ) {
    if (!tableId) return;
    const table = await this.tenant(user).restaurantTable.findFirst({
      where: { id: tableId, branchId, isActive: true },
      select: { id: true },
    });
    if (!table) throw new NotFoundException('Table not found in this branch');
  }

  async listReservations(
    user: AuthenticatedUser,
    query: { branchId?: string; date?: string; status?: string },
  ) {
    if (query.branchId) await this.branchAccess.assertBranchAccess(user, query.branchId);
    const allowed = await this.branchAccess.allowedBranchIds(user);
    // date = YYYY-MM-DD in Asia/Dhaka; default = today (Dhaka).
    const dateStr =
      query.date ??
      new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
    const from = new Date(`${dateStr}T00:00:00+06:00`);
    const to = new Date(from.getTime() + 24 * 60 * 60_000);
    if (Number.isNaN(from.getTime())) throw new BadRequestException('Invalid date');
    return {
      items: await this.tenant(user).restaurantReservation.findMany({
        where: {
          ...(query.branchId
            ? { branchId: query.branchId }
            : allowed !== null
              ? { branchId: { in: allowed } }
              : {}),
          reservedAt: { gte: from, lt: to },
          ...(query.status ? { status: query.status as never } : {}),
        },
        include: { table: { select: { id: true, name: true, code: true } } },
        orderBy: { reservedAt: 'asc' },
        take: 200,
      }),
    };
  }

  async createReservation(user: AuthenticatedUser, dto: CreateReservationDto) {
    await this.branchAccess.assertBranchAccess(user, dto.branchId);
    const branch = await this.tenant(user).branch.findFirst({
      where: { id: dto.branchId, deletedAt: null, isActive: true },
      select: { id: true },
    });
    if (!branch) throw new NotFoundException('Branch not found');
    await this.validateReservationTable(user, dto.branchId, dto.tableId);
    const reservedAt = new Date(dto.reservedAt);
    const durationMinutes = dto.durationMinutes ?? 90;
    await this.assertNoReservationConflict(user, {
      tableId: dto.tableId,
      reservedAt,
      durationMinutes,
    });
    const created = await this.tenant(user).restaurantReservation.create({
      data: {
        tenantId: user.tenantId,
        branchId: dto.branchId,
        tableId: dto.tableId ?? null,
        customerName: dto.customerName.trim(),
        customerPhone: dto.customerPhone?.trim() || null,
        partySize: dto.partySize ?? 2,
        reservedAt,
        durationMinutes,
        notes: dto.notes?.trim() || null,
        createdByMembershipId: user.membershipId,
      },
      include: { table: { select: { id: true, name: true, code: true } } },
    });
    await this.prisma.db.auditLog.create({
      data: {
        tenantId: user.tenantId,
        actorUserId: user.userId,
        action: 'restaurant.reservation.create',
        entityType: 'RestaurantReservation',
        entityId: created.id,
        metadata: { tableId: created.tableId, reservedAt: created.reservedAt.toISOString() },
      },
    });
    return created;
  }

  private async getReservationRow(user: AuthenticatedUser, id: string) {
    const row = await this.tenant(user).restaurantReservation.findFirst({
      where: { id },
      include: { table: { select: { id: true, name: true, code: true } } },
    });
    if (!row) throw new NotFoundException('Reservation not found');
    await this.branchAccess.assertBranchAccess(user, row.branchId);
    return row;
  }

  async updateReservation(user: AuthenticatedUser, id: string, dto: UpdateReservationDto) {
    const row = await this.getReservationRow(user, id);
    if (['COMPLETED', 'CANCELLED', 'NO_SHOW'].includes(row.status)) {
      throw new UnprocessableEntityException(`Reservation is ${row.status}`);
    }
    const tableId = dto.tableId ?? row.tableId ?? undefined;
    await this.validateReservationTable(user, row.branchId, tableId);
    const reservedAt = dto.reservedAt ? new Date(dto.reservedAt) : row.reservedAt;
    const durationMinutes = dto.durationMinutes ?? row.durationMinutes;
    await this.assertNoReservationConflict(user, {
      tableId,
      reservedAt,
      durationMinutes,
      excludeId: id,
    });
    await this.tenant(user).restaurantReservation.updateMany({
      where: { id },
      data: {
        ...(dto.tableId !== undefined ? { tableId: dto.tableId } : {}),
        ...(dto.customerName !== undefined ? { customerName: dto.customerName.trim() } : {}),
        ...(dto.customerPhone !== undefined
          ? { customerPhone: dto.customerPhone.trim() || null }
          : {}),
        ...(dto.partySize !== undefined ? { partySize: dto.partySize } : {}),
        ...(dto.reservedAt !== undefined ? { reservedAt } : {}),
        ...(dto.durationMinutes !== undefined ? { durationMinutes } : {}),
        ...(dto.notes !== undefined ? { notes: dto.notes.trim() || null } : {}),
      },
    });
    return this.getReservationRow(user, id);
  }

  async updateReservationStatus(
    user: AuthenticatedUser,
    id: string,
    dto: UpdateReservationStatusDto,
  ) {
    const row = await this.getReservationRow(user, id);
    if (!RESERVATION_TRANSITIONS[row.status as ReservationStatusValue]?.includes(dto.status)) {
      throw new UnprocessableEntityException(
        `Reservation cannot go from ${row.status} to ${dto.status}`,
      );
    }
    await this.prisma.db.$transaction(async (tx) => {
      await tx.restaurantReservation.update({ where: { id }, data: { status: dto.status } });
      if (row.tableId && dto.status === 'SEATED') {
        await tx.restaurantTable.update({
          where: { id: row.tableId },
          data: { status: 'RESERVED' },
        });
      }
      if (row.tableId && ['COMPLETED', 'CANCELLED', 'NO_SHOW'].includes(dto.status)) {
        const table = await tx.restaurantTable.findUnique({ where: { id: row.tableId } });
        if (table?.status === 'RESERVED') {
          await tx.restaurantTable.update({
            where: { id: row.tableId },
            data: { status: 'AVAILABLE' },
          });
        }
      }
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'restaurant.reservation.status',
          entityType: 'RestaurantReservation',
          entityId: id,
          metadata: { from: row.status, to: dto.status },
        },
      });
    });
    return this.getReservationRow(user, id);
  }
}

// -------------------------------------------------------------- controllers
@ApiTags('pharmacy')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, FeatureGuard)
@RequireFeature('pharmacy.batchExpiry')
@Controller({ path: 'pharmacy', version: '1' })
export class PharmacyController {
  constructor(private readonly specialized: SpecializedService) {}

  @Get('batches')
  @RequirePermissions('inventory.view')
  @ApiOperation({ summary: 'Batch lots (FEFO order) with expiry status' })
  batches(
    @CurrentUser() user: AuthenticatedUser,
    @Query('branchId') branchId?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('productId') productId?: string,
  ) {
    return this.specialized.listBatches(user, { branchId, warehouseId, productId });
  }

  @Get('expiry-alerts')
  @RequirePermissions('inventory.view')
  @ApiOperation({ summary: 'Expired + expiring batches with value at cost' })
  expiryAlerts(
    @CurrentUser() user: AuthenticatedUser,
    @Query('days') days?: string,
    @Query('branchId') branchId?: string,
  ) {
    return this.specialized.expiryAlerts(
      user,
      Math.min(Math.max(Number(days) || 30, 0), 365),
      branchId,
    );
  }
}

@ApiTags('clothing')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, FeatureGuard)
@RequireFeature('clothing.variants')
@Controller({ version: '1' })
export class ClothingController {
  constructor(private readonly specialized: SpecializedService) {}

  @Post('products/:id/variants/bulk')
  @RequirePermissions('product.update')
  @ApiOperation({ summary: 'Bulk-create size x color variants (idempotent skip existing combos)' })
  bulk(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: BulkVariantsDto,
  ) {
    return this.specialized.bulkVariants(user, id, dto);
  }

  @Get('products/:id/variant-matrix')
  @RequirePermissions('product.view')
  @ApiOperation({ summary: 'Size/color variant matrix with per-variant stock' })
  matrix(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Query('branchId') branchId?: string,
  ) {
    return this.specialized.variantMatrix(user, id, branchId);
  }
}

@ApiTags('electronics')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, FeatureGuard)
@RequireFeature('electronics.serialWarranty')
@Controller({ path: 'electronics', version: '1' })
export class ElectronicsController {
  constructor(private readonly specialized: SpecializedService) {}

  @Get('serials')
  @RequirePermissions('inventory.view')
  @ApiOperation({ summary: 'Serial/IMEI search + warranty lookup' })
  serials(
    @CurrentUser() user: AuthenticatedUser,
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('productId') productId?: string,
    @Query('branchId') branchId?: string,
  ) {
    return this.specialized.listSerials(user, { search, status, productId, branchId });
  }

  @Patch('serials/:id')
  @RequirePermissions('inventory.adjust')
  @ApiOperation({ summary: 'Mark serial DAMAGED/CLAIMED/RETURNED or back IN_STOCK' })
  updateSerial(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateSerialDto,
  ) {
    return this.specialized.updateSerial(user, id, dto);
  }
}


@ApiTags('warranty-claims')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, FeatureGuard)
@RequireFeature('electronics.serialWarranty')
@Controller({ path: 'warranty-claims', version: '1' })
export class WarrantyClaimsController {
  constructor(private readonly specialized: SpecializedService) {}

  @Post()
  @RequirePermissions('inventory.adjust')
  @ApiOperation({ summary: 'Receive a warranty/service claim (serial auto-links when matched)' })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateWarrantyClaimDto) {
    return this.specialized.createWarrantyClaim(user, dto);
  }

  @Get()
  @RequirePermissions('inventory.view')
  @ApiOperation({ summary: 'List warranty claims (status/search filters, paginated)' })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListWarrantyClaimsQueryDto) {
    return this.specialized.listWarrantyClaims(user, query);
  }

  @Get(':id')
  @RequirePermissions('inventory.view')
  get(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.specialized.getWarrantyClaim(user, id);
  }

  @Patch(':id/status')
  @RequirePermissions('inventory.adjust')
  @ApiOperation({ summary: 'Advance claim status (forward-only lifecycle)' })
  status(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateWarrantyClaimStatusDto,
  ) {
    return this.specialized.updateWarrantyClaimStatus(user, id, dto);
  }

  @Patch(':id')
  @RequirePermissions('inventory.adjust')
  @ApiOperation({ summary: 'Update resolution notes / service cost / expected date' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateWarrantyClaimDto,
  ) {
    return this.specialized.updateWarrantyClaim(user, id, dto);
  }
}

@ApiTags('restaurant')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, FeatureGuard)
@RequireFeature('restaurant.tables')
@Controller({ path: 'restaurant', version: '1' })
export class RestaurantController {
  constructor(private readonly specialized: SpecializedService) {}

  @Get('tables')
  @RequirePermissions('restaurant.view')
  tables(@CurrentUser() user: AuthenticatedUser, @Query('branchId') branchId?: string) {
    return this.specialized.listTables(user, branchId);
  }

  @Post('tables')
  @RequirePermissions('restaurant.manage')
  createTable(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateTableDto) {
    return this.specialized.createTable(user, dto);
  }

  @Patch('tables/:id')
  @RequirePermissions('restaurant.manage')
  updateTable(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateTableDto,
  ) {
    return this.specialized.updateTable(user, id, dto);
  }

  @Delete('tables/:id')
  @RequirePermissions('restaurant.manage')
  @ApiOperation({ summary: 'Deactivate a table (history kept)' })
  deleteTable(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.specialized.updateTable(user, id, { isActive: false });
  }

  @Post('orders')
  @RequirePermissions('restaurant.order')
  @ApiOperation({ summary: 'Create dine-in (table) or takeaway order from menu items' })
  createOrder(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateRestaurantOrderDto) {
    return this.specialized.createOrder(user, dto);
  }

  @Get('orders')
  @RequirePermissions('restaurant.view')
  listOrders(
    @CurrentUser() user: AuthenticatedUser,
    @Query('branchId') branchId?: string,
    @Query('status') status?: string,
  ) {
    return this.specialized.listOrders(user, { branchId, status });
  }

  @Get('kitchen')
  @RequirePermissions('restaurant.kitchen')
  @RequireFeature('restaurant.kitchen')
  @ApiOperation({ summary: 'Kitchen queue: active orders with pending/preparing/ready items' })
  kitchen(@CurrentUser() user: AuthenticatedUser, @Query('branchId') branchId?: string) {
    return this.specialized.kitchenQueue(user, branchId);
  }

  @Get('orders/:id')
  @RequirePermissions('restaurant.view')
  getOrder(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.specialized.getOrder(user, id);
  }

  @Post('orders/:id/items')
  @RequirePermissions('restaurant.order')
  addItems(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: AddOrderItemsDto,
  ) {
    return this.specialized.addOrderItems(user, id, dto);
  }

  @Patch('orders/:id/items/:itemId/status')
  @RequirePermissions('restaurant.kitchen')
  @RequireFeature('restaurant.kitchen')
  itemStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Param('itemId') itemId: string,
    @Body() dto: UpdateOrderItemStatusDto,
  ) {
    return this.specialized.updateOrderItemStatus(user, id, itemId, dto);
  }

  @Patch('orders/:id/status')
  @RequirePermissions('restaurant.order')
  orderStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateOrderStatusDto,
  ) {
    return this.specialized.updateOrderStatus(user, id, dto);
  }

  @Post('orders/:id/bill')
  @RequirePermissions('restaurant.bill', 'sale.create')
  @ApiOperation({ summary: 'Bill order into a real Sale (shared POS service), free the table' })
  bill(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() dto: BillOrderDto) {
    return this.specialized.billOrder(user, id, dto);
  }
  @Post('orders/:id/split')
  @RequirePermissions('restaurant.bill')
  @ApiOperation({ summary: 'Split order bill into equal shares (exact-sum poisha)' })
  split(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() dto: CreateSplitDto) {
    return this.specialized.createSplit(user, id, dto);
  }

  @Post('orders/:id/split/:shareId/pay')
  @RequirePermissions('restaurant.bill', 'sale.create')
  @ApiOperation({ summary: 'Mark a split share paid; last share bills the order into one Sale' })
  payShare(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Param('shareId') shareId: string,
    @Body() dto: PaySplitShareDto,
  ) {
    return this.specialized.paySplitShare(user, id, shareId, dto);
  }

  @Get('reservations')
  @RequirePermissions('restaurant.view')
  @ApiOperation({ summary: 'Reservations for a Dhaka date (default today)' })
  reservations(
    @CurrentUser() user: AuthenticatedUser,
    @Query('branchId') branchId?: string,
    @Query('date') date?: string,
    @Query('status') status?: string,
  ) {
    return this.specialized.listReservations(user, { branchId, date, status });
  }

  @Post('reservations')
  @RequirePermissions('restaurant.manage')
  @ApiOperation({ summary: 'Create reservation (table overlap = 409)' })
  createReservation(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateReservationDto) {
    return this.specialized.createReservation(user, dto);
  }

  @Patch('reservations/:id')
  @RequirePermissions('restaurant.manage')
  updateReservation(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateReservationDto,
  ) {
    return this.specialized.updateReservation(user, id, dto);
  }

  @Patch('reservations/:id/status')
  @RequirePermissions('restaurant.manage')
  reservationStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateReservationStatusDto,
  ) {
    return this.specialized.updateReservationStatus(user, id, dto);
  }
}

@Module({
  imports: [SalesModule],
  controllers: [
    PharmacyController,
    ClothingController,
    ElectronicsController,
    WarrantyClaimsController,
    RestaurantController,
  ],
  providers: [SpecializedService, BranchAccessService, FeatureGuard],
})
export class SpecializedModule {}
