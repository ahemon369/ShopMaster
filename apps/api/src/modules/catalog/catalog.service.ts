import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DEFAULT_UNITS } from '@shopmaster/shared';
import { Prisma } from '@shopmaster/db';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { applyStockDelta } from '../../common/stock-ledger';
import { receiveBatch, receiveSerials } from '../../common/specialized-stock';
import { assertPlanLimit } from '../../common/plan-limits';
import { PrismaService } from '../prisma/prisma.service';
import type {
  CreateBrandDto,
  CreateCategoryDto,
  CreateProductDto,
  CreateUnitDto,
  CreateVariantDto,
  ListProductsQueryDto,
  SetProductImageDto,
  UpdateBrandDto,
  UpdateCategoryDto,
  UpdateProductDto,
  UpdateVariantDto,
} from './catalog.dto';

const productInclude = {
  category: { select: { id: true, name: true } },
  brand: { select: { id: true, name: true } },
  unit: { select: { id: true, name: true, shortCode: true } },
} as const;

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === 'P2002';
}

/** Phase 8: product/variant image URLs must be absolute http(s) URLs. */
export function assertHttpUrl(value: string, field = 'imageUrl'): string {
  const trimmed = value.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new BadRequestException(`${field} must be a valid http(s) URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BadRequestException(`${field} must be a valid http(s) URL`);
  }
  return trimmed;
}

function validateImages(imageUrl?: string | null, images?: string[] | null) {
  return {
    imageUrl: imageUrl ? assertHttpUrl(imageUrl) : (imageUrl ?? undefined),
    images: images ? images.map((u) => assertHttpUrl(u, 'images')) : (images ?? undefined),
  };
}

type VariantRow = {
  attributes: unknown;
  salePrice: unknown;
  costPrice: unknown;
  wholesalePrice: unknown;
  [key: string]: unknown;
};

/** Variant wire shape: Decimal prices as taka strings + size/color lifted
 * out of attributes for the frontend. Poisha fields stay authoritative. */
export function serializeVariant<T extends VariantRow>(variant: T) {
  const attrs =
    variant.attributes && typeof variant.attributes === 'object'
      ? (variant.attributes as Record<string, unknown>)
      : {};
  const dec = (v: unknown) => (v === null || v === undefined ? null : Number(v).toFixed(2));
  return {
    ...variant,
    salePrice: dec(variant.salePrice),
    costPrice: dec(variant.costPrice),
    wholesalePrice: dec(variant.wholesalePrice),
    size: typeof attrs.size === 'string' ? attrs.size : null,
    color: typeof attrs.color === 'string' ? attrs.color : null,
  };
}

const decOfPoisha = (poisha: number | null | undefined): string | null =>
  poisha === null || poisha === undefined ? null : (poisha / 100).toFixed(2);

@Injectable()
export class CatalogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccess: BranchAccessService,
  ) {}

  private tenant(user: AuthenticatedUser) {
    return this.prisma.tenant(user.tenantId);
  }

  /**
   * Default units are seeded at registration; tenants created before
   * Phase 2 get them lazily here (idempotent createMany + skipDuplicates).
   */
  async ensureDefaultUnits(tenantId: string): Promise<void> {
    await this.prisma.db.unit.createMany({
      data: DEFAULT_UNITS.map((u) => ({ tenantId, name: u.name, shortCode: u.shortCode })),
      skipDuplicates: true,
    });
  }

  // ------------------------------------------------------------- categories
  listCategories(user: AuthenticatedUser) {
    return this.tenant(user).category.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
  }

  async createCategory(user: AuthenticatedUser, dto: CreateCategoryDto) {
    if (dto.parentId) await this.assertCategory(user, dto.parentId);
    try {
      const category = await this.tenant(user).category.create({
        data: {
          tenantId: user.tenantId,
          name: dto.name.trim(),
          parentId: dto.parentId,
          sortOrder: dto.sortOrder ?? 0,
        },
      });
      await this.audit(user, 'category.create', 'Category', category.id);
      return category;
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException(`Category "${dto.name.trim()}" already exists`);
      }
      throw err;
    }
  }

  async updateCategory(user: AuthenticatedUser, id: string, dto: UpdateCategoryDto) {
    await this.assertCategory(user, id);
    if (dto.parentId) {
      if (dto.parentId === id) throw new BadRequestException('Category cannot be its own parent');
      await this.assertCategory(user, dto.parentId);
    }
    try {
      const { count } = await this.tenant(user).category.updateMany({
        where: { id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.parentId !== undefined ? { parentId: dto.parentId } : {}),
          ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
      });
      if (count === 0) throw new NotFoundException('Category not found');
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('Category name already exists');
      throw err;
    }
    return this.assertCategory(user, id);
  }

  /** Soft archive: products keep their category link; list hides it. */
  async archiveCategory(user: AuthenticatedUser, id: string) {
    await this.assertCategory(user, id);
    await this.tenant(user).category.updateMany({ where: { id }, data: { isActive: false } });
    await this.audit(user, 'category.archive', 'Category', id);
    return { id, isActive: false };
  }

  private async assertCategory(user: AuthenticatedUser, id: string) {
    const category = await this.tenant(user).category.findFirst({ where: { id } });
    if (!category) throw new NotFoundException('Category not found');
    return category;
  }

  // ----------------------------------------------------------------- brands
  listBrands(user: AuthenticatedUser) {
    return this.tenant(user).brand.findMany({
      where: { isActive: true, deletedAt: null },
      orderBy: { name: 'asc' },
      // QA: chip count must match the product list, which hides archived
      // (isActive=false) products unless includeInactive is requested.
      include: {
        _count: { select: { products: { where: { isActive: true, deletedAt: null } } } },
      },
    });
  }

  async createBrand(user: AuthenticatedUser, dto: CreateBrandDto) {
    try {
      const brand = await this.tenant(user).brand.create({
        data: { tenantId: user.tenantId, name: dto.name.trim() },
      });
      await this.audit(user, 'brand.create', 'Brand', brand.id);
      return brand;
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException(`Brand "${dto.name.trim()}" already exists`);
      }
      throw err;
    }
  }

  async updateBrand(user: AuthenticatedUser, id: string, dto: UpdateBrandDto) {
    await this.assertBrand(user, id);
    try {
      const { count } = await this.tenant(user).brand.updateMany({
        where: { id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
      });
      if (count === 0) throw new NotFoundException('Brand not found');
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('Brand name already exists');
      throw err;
    }
    await this.audit(user, 'brand.update', 'Brand', id);
    return this.assertBrand(user, id);
  }

  /** Soft archive — products keep their brand link; list hides it. */
  async archiveBrand(user: AuthenticatedUser, id: string) {
    await this.assertBrand(user, id);
    await this.tenant(user).brand.updateMany({ where: { id }, data: { isActive: false } });
    await this.audit(user, 'brand.archive', 'Brand', id);
    return { id, isActive: false };
  }

  private async assertBrand(user: AuthenticatedUser, id: string) {
    const brand = await this.tenant(user).brand.findFirst({ where: { id, deletedAt: null } });
    if (!brand) throw new NotFoundException('Brand not found');
    return brand;
  }

  // ------------------------------------------------------------------ units
  async listUnits(user: AuthenticatedUser) {
    await this.ensureDefaultUnits(user.tenantId);
    return this.tenant(user).unit.findMany({ orderBy: { name: 'asc' } });
  }

  async createUnit(user: AuthenticatedUser, dto: CreateUnitDto) {
    await this.ensureDefaultUnits(user.tenantId);
    try {
      return await this.tenant(user).unit.create({
        data: {
          tenantId: user.tenantId,
          name: dto.name.trim(),
          shortCode: dto.shortCode.trim().toLowerCase(),
          baseUnitId: dto.baseUnitId ?? null,
          factorToBase: dto.factorToBase != null ? String(dto.factorToBase) : null,
        },
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException(`Unit "${dto.shortCode}" already exists`);
      }
      throw err;
    }
  }

  // --------------------------------------------------------------- products
  async listProducts(user: AuthenticatedUser, query: ListProductsQueryDto) {
    const search = query.search?.trim();
    const where = {
      ...(query.includeInactive ? {} : { isActive: true }),
      ...(query.categoryId ? { categoryId: query.categoryId } : {}),
      ...(query.brandId ? { brandId: query.brandId } : {}),
      ...(query.menuOnly ? { isMenuItem: true, menuAvailable: true } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' as const } },
              { sku: { contains: search, mode: 'insensitive' as const } },
              { barcode: { contains: search, mode: 'insensitive' as const } },
              { genericName: { contains: search, mode: 'insensitive' as const } },
              {
                variants: {
                  some: {
                    deletedAt: null,
                    OR: [
                      { sku: { contains: search, mode: 'insensitive' as const } },
                      { barcode: { contains: search, mode: 'insensitive' as const } },
                    ],
                  },
                },
              },
            ],
          }
        : {}),
    };
    const db = this.tenant(user);
    const [items, total] = await Promise.all([
      db.product.findMany({
        where,
        include: {
          ...productInclude,
          variants: {
            where: { deletedAt: null },
            orderBy: { name: 'asc' },
            select: { id: true, name: true, sku: true, barcode: true, isActive: true },
          },
        },
        orderBy: { name: 'asc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      db.product.count({ where }),
    ]);
    return { items, total, page: query.page, pageSize: query.pageSize };
  }

  async getProduct(user: AuthenticatedUser, id: string) {
    const product = await this.tenant(user).product.findFirst({
      where: { id },
      include: {
        ...productInclude,
        stocks: {
          select: {
            branchId: true,
            variantId: true,
            quantity: true,
            branch: { select: { id: true, name: true, code: true } },
            variant: { select: { id: true, name: true } },
          },
        },
        variants: { where: { deletedAt: null }, orderBy: { name: 'asc' } },
      },
    });
    if (!product) throw new NotFoundException('Product not found');
    return { ...product, variants: product.variants.map(serializeVariant) };
  }

  async createProduct(user: AuthenticatedUser, dto: CreateProductDto) {
    await assertPlanLimit(this.prisma, user.tenantId, 'products');
    await this.ensureDefaultUnits(user.tenantId);
    if (dto.categoryId) await this.assertCategory(user, dto.categoryId);
    if (dto.brandId) await this.assertBrand(user, dto.brandId);
    const unit = await this.tenant(user).unit.findFirst({ where: { id: dto.unitId } });
    if (!unit) throw new NotFoundException('Unit not found');
    const { imageUrl, images } = validateImages(dto.imageUrl, dto.images);

    const opening = dto.openingQuantity ?? 0;
    if (opening > 0 && !dto.branchId) {
      throw new BadRequestException('branchId is required with openingQuantity');
    }
    if (opening > 0 && dto.trackStock === false) {
      throw new BadRequestException('Opening stock requires trackStock=true');
    }
    if (dto.branchId) {
      await this.branchAccess.assertBranchAccess(user, dto.branchId);
      const branch = await this.tenant(user).branch.findFirst({
        where: { id: dto.branchId, deletedAt: null },
        select: { id: true },
      });
      if (!branch) throw new NotFoundException('Branch not found');
    }
    await this.assertSkuBarcodeFree(user, dto.sku, dto.barcode);

    try {
      const product = await this.prisma.db.$transaction(async (tx) => {
        const created = await tx.product.create({
          data: {
            tenantId: user.tenantId,
            categoryId: dto.categoryId,
            brandId: dto.brandId,
            unitId: dto.unitId,
            name: dto.name.trim(),
            sku: dto.sku?.trim() || null,
            barcode: dto.barcode?.trim() || null,
            description: dto.description,
            costPricePoisha: dto.costPricePoisha ?? 0,
            salePricePoisha: dto.salePricePoisha ?? 0,
            wholesalePricePoisha: dto.wholesalePricePoisha ?? null,
            imageUrl: imageUrl ?? null,
            images: images ?? (imageUrl ? [imageUrl] : undefined),
            trackStock: dto.trackStock ?? true,
            reorderLevel: dto.reorderLevel ?? 0,
            genericName: dto.genericName?.trim() || null,
            strength: dto.strength?.trim() || null,
            dosageForm: dto.dosageForm?.trim() || null,
            trackBatchExpiry: dto.trackBatchExpiry ?? false,
            sellByWeight: dto.sellByWeight ?? false,
            baseUnitCode: dto.baseUnitCode?.trim().toLowerCase() || null,
            displayUnitCode: dto.displayUnitCode?.trim().toLowerCase() || null,
            isMenuItem: dto.isMenuItem ?? false,
            menuAvailable: dto.menuAvailable ?? true,
            trackSerial: dto.trackSerial ?? false,
            warrantyMonths: dto.warrantyMonths ?? 0,
          },
          include: productInclude,
        });
        if (opening > 0 && dto.branchId) {
          const { after } = await applyStockDelta(tx, {
            tenantId: user.tenantId,
            location: { branchId: dto.branchId },
            productId: created.id,
            variantId: null,
            delta: opening,
            allowNegative: false,
            label: created.name,
          });
          await tx.stockMovement.create({
            data: {
              tenantId: user.tenantId,
              branchId: dto.branchId,
              productId: created.id,
              type: 'OPENING',
              quantityDelta: opening,
              balanceAfter: after,
              reason: 'Opening stock',
              createdByMembershipId: user.membershipId,
            },
          });
          if (created.trackBatchExpiry) {
            await receiveBatch(tx, {
              tenantId: user.tenantId,
              productId: created.id,
              branchId: dto.branchId,
              batchNo: dto.openingBatchNo?.trim() || 'OPENING',
              expiryDate: dto.openingExpiryDate ? new Date(dto.openingExpiryDate) : null,
              quantity: opening,
              costPrice: String((dto.costPricePoisha ?? 0) / 100),
            });
          }
          if (created.trackSerial) {
            await receiveSerials(tx, {
              tenantId: user.tenantId,
              productId: created.id,
              branchId: dto.branchId,
              serialNos: dto.openingSerialNos ?? [],
              expectedQuantity: opening,
              warrantyMonths: created.warrantyMonths,
            });
          }
        }
        await tx.auditLog.create({
          data: {
            tenantId: user.tenantId,
            actorUserId: user.userId,
            action: 'product.create',
            entityType: 'Product',
            entityId: created.id,
            metadata: { openingQuantity: opening, branchId: dto.branchId ?? null },
          },
        });
        return created;
      });
      return product;
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException('SKU or barcode already exists in this shop');
      }
      throw err;
    }
  }

  async updateProduct(user: AuthenticatedUser, id: string, dto: UpdateProductDto) {
    await this.getProduct(user, id);
    if (dto.categoryId) await this.assertCategory(user, dto.categoryId);
    if (dto.brandId) await this.assertBrand(user, dto.brandId);
    if (dto.unitId) {
      const unit = await this.tenant(user).unit.findFirst({ where: { id: dto.unitId } });
      if (!unit) throw new NotFoundException('Unit not found');
    }
    const { imageUrl, images } = validateImages(dto.imageUrl, dto.images);
    await this.assertSkuBarcodeFree(user, dto.sku ?? undefined, dto.barcode ?? undefined, id);
    try {
      const { count } = await this.tenant(user).product.updateMany({
        where: { id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.categoryId !== undefined ? { categoryId: dto.categoryId } : {}),
          ...(dto.brandId !== undefined ? { brandId: dto.brandId } : {}),
          ...(dto.unitId !== undefined ? { unitId: dto.unitId } : {}),
          ...(dto.sku !== undefined ? { sku: dto.sku?.trim() || null } : {}),
          ...(dto.barcode !== undefined ? { barcode: dto.barcode?.trim() || null } : {}),
          ...(dto.description !== undefined ? { description: dto.description } : {}),
          ...(dto.costPricePoisha !== undefined ? { costPricePoisha: dto.costPricePoisha } : {}),
          ...(dto.salePricePoisha !== undefined ? { salePricePoisha: dto.salePricePoisha } : {}),
          ...(dto.wholesalePricePoisha !== undefined
            ? { wholesalePricePoisha: dto.wholesalePricePoisha }
            : {}),
          ...(dto.imageUrl !== undefined ? { imageUrl: imageUrl ?? null } : {}),
          ...(dto.images !== undefined ? { images: images ?? Prisma.JsonNull } : {}),
          ...(dto.trackStock !== undefined ? { trackStock: dto.trackStock } : {}),
          ...(dto.reorderLevel !== undefined ? { reorderLevel: dto.reorderLevel } : {}),
          ...(dto.genericName !== undefined ? { genericName: dto.genericName?.trim() || null } : {}),
          ...(dto.strength !== undefined ? { strength: dto.strength?.trim() || null } : {}),
          ...(dto.dosageForm !== undefined ? { dosageForm: dto.dosageForm?.trim() || null } : {}),
          ...(dto.trackBatchExpiry !== undefined ? { trackBatchExpiry: dto.trackBatchExpiry } : {}),
          ...(dto.sellByWeight !== undefined ? { sellByWeight: dto.sellByWeight } : {}),
          ...(dto.baseUnitCode !== undefined ? { baseUnitCode: dto.baseUnitCode?.trim().toLowerCase() || null } : {}),
          ...(dto.displayUnitCode !== undefined ? { displayUnitCode: dto.displayUnitCode?.trim().toLowerCase() || null } : {}),
          ...(dto.isMenuItem !== undefined ? { isMenuItem: dto.isMenuItem } : {}),
          ...(dto.menuAvailable !== undefined ? { menuAvailable: dto.menuAvailable } : {}),
          ...(dto.trackSerial !== undefined ? { trackSerial: dto.trackSerial } : {}),
          ...(dto.warrantyMonths !== undefined ? { warrantyMonths: dto.warrantyMonths } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
      });
      if (count === 0) throw new NotFoundException('Product not found');
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException('SKU or barcode already exists in this shop');
      }
      throw err;
    }
    await this.audit(user, 'product.update', 'Product', id);
    return this.getProduct(user, id);
  }

  /** Soft archive — stock ledger history is preserved. */
  async archiveProduct(user: AuthenticatedUser, id: string) {
    await this.getProduct(user, id);
    await this.tenant(user).product.updateMany({ where: { id }, data: { isActive: false } });
    await this.audit(user, 'product.archive', 'Product', id);
    return { id, isActive: false };
  }

  /**
   * Phase 8 image-by-URL: sets the primary imageUrl and appends the URL to
   * the images gallery (deduped). File upload / R2 stays deferred.
   */
  async setProductImage(user: AuthenticatedUser, id: string, dto: SetProductImageDto) {
    const product = await this.getProduct(user, id);
    const imageUrl = assertHttpUrl(dto.imageUrl);
    const gallery = Array.isArray(product.images)
      ? (product.images as unknown[]).filter((u): u is string => typeof u === 'string')
      : [];
    if (!gallery.includes(imageUrl)) gallery.push(imageUrl);
    await this.tenant(user).product.updateMany({
      where: { id },
      data: { imageUrl, images: gallery },
    });
    await this.audit(user, 'product.image', 'Product', id);
    return this.getProduct(user, id);
  }

  // --------------------------------------------------------------- variants
  async listVariants(user: AuthenticatedUser, productId: string) {
    await this.getProduct(user, productId);
    const variants = await this.tenant(user).productVariant.findMany({
      where: { productId, deletedAt: null },
      orderBy: { name: 'asc' },
    });
    return variants.map(serializeVariant);
  }

  async createVariant(user: AuthenticatedUser, productId: string, dto: CreateVariantDto) {
    await this.getProduct(user, productId);
    const attributes = this.mergeAttributes(dto.attributes, dto.size, dto.color);
    const name = dto.name?.trim() || this.autoVariantName(attributes);
    if (!name) {
      throw new BadRequestException('Variant needs a name, or size/color to derive one');
    }
    await this.assertVariantSkuBarcodeFree(user, dto.sku, dto.barcode);
    try {
      const variant = await this.tenant(user).productVariant.create({
        data: {
          tenantId: user.tenantId,
          productId,
          name,
          sku: dto.sku?.trim() || null,
          barcode: dto.barcode?.trim() || null,
          attributes: attributes as never,
          salePricePoisha: dto.salePricePoisha ?? null,
          costPricePoisha: dto.costPricePoisha ?? null,
          wholesalePricePoisha: dto.wholesalePricePoisha ?? null,
          salePrice: decOfPoisha(dto.salePricePoisha),
          costPrice: decOfPoisha(dto.costPricePoisha),
          wholesalePrice: decOfPoisha(dto.wholesalePricePoisha),
          reorderLevel: dto.reorderLevel ?? 0,
          isActive: dto.isActive ?? true,
        },
      });
      await this.audit(user, 'product.variant.create', 'ProductVariant', variant.id);
      return serializeVariant(variant);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException('Variant SKU or barcode already exists in this shop');
      }
      throw err;
    }
  }

  async updateVariant(
    user: AuthenticatedUser,
    productId: string,
    variantId: string,
    dto: UpdateVariantDto,
  ) {
    const existing = await this.assertVariant(user, productId, variantId);
    const baseAttrs =
      dto.attributes ??
      (existing.attributes && typeof existing.attributes === 'object'
        ? (existing.attributes as Record<string, unknown>)
        : {});
    const attributes = this.mergeAttributes(baseAttrs, dto.size, dto.color);
    // Name: explicit wins; otherwise re-derive when size/color changed.
    const name =
      dto.name?.trim() ||
      (dto.size !== undefined || dto.color !== undefined
        ? this.autoVariantName(attributes) || existing.name
        : existing.name);
    await this.assertVariantSkuBarcodeFree(
      user,
      dto.sku ?? undefined,
      dto.barcode ?? undefined,
      variantId,
    );
    try {
      const { count } = await this.tenant(user).productVariant.updateMany({
        where: { id: variantId, productId },
        data: {
          name,
          attributes: attributes as never,
          ...(dto.sku !== undefined ? { sku: dto.sku?.trim() || null } : {}),
          ...(dto.barcode !== undefined ? { barcode: dto.barcode?.trim() || null } : {}),
          ...(dto.salePricePoisha !== undefined
            ? {
                salePricePoisha: dto.salePricePoisha,
                salePrice: decOfPoisha(dto.salePricePoisha),
              }
            : {}),
          ...(dto.costPricePoisha !== undefined
            ? {
                costPricePoisha: dto.costPricePoisha,
                costPrice: decOfPoisha(dto.costPricePoisha),
              }
            : {}),
          ...(dto.wholesalePricePoisha !== undefined
            ? {
                wholesalePricePoisha: dto.wholesalePricePoisha,
                wholesalePrice: decOfPoisha(dto.wholesalePricePoisha),
              }
            : {}),
          ...(dto.reorderLevel !== undefined ? { reorderLevel: dto.reorderLevel } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
      });
      if (count === 0) throw new NotFoundException('Variant not found');
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException('Variant SKU or barcode already exists in this shop');
      }
      throw err;
    }
    await this.audit(user, 'product.variant.update', 'ProductVariant', variantId);
    return serializeVariant(await this.assertVariant(user, productId, variantId));
  }

  /** Soft archive — variant stock/ledger/sale history is preserved. */
  async archiveVariant(user: AuthenticatedUser, productId: string, variantId: string) {
    await this.assertVariant(user, productId, variantId);
    await this.tenant(user).productVariant.updateMany({
      where: { id: variantId, productId },
      data: { isActive: false, deletedAt: new Date() },
    });
    await this.audit(user, 'product.variant.archive', 'ProductVariant', variantId);
    return { id: variantId, isActive: false };
  }

  private async assertVariant(user: AuthenticatedUser, productId: string, variantId: string) {
    const variant = await this.tenant(user).productVariant.findFirst({
      where: { id: variantId, productId, deletedAt: null },
    });
    if (!variant) throw new NotFoundException('Variant not found');
    return variant;
  }

  private mergeAttributes(
    attributes: Record<string, unknown> | undefined,
    size?: string | null,
    color?: string | null,
  ): Record<string, unknown> {
    const merged: Record<string, unknown> = { ...(attributes ?? {}) };
    if (size !== undefined) {
      if (size?.trim()) merged.size = size.trim();
      else delete merged.size;
    }
    if (color !== undefined) {
      if (color?.trim()) merged.color = color.trim();
      else delete merged.color;
    }
    return merged;
  }

  private autoVariantName(attributes: Record<string, unknown>): string {
    const parts = [attributes.size, attributes.color].filter(
      (v): v is string => typeof v === 'string' && v.trim() !== '',
    );
    return parts.join(' / ');
  }

  private async assertVariantSkuBarcodeFree(
    user: AuthenticatedUser,
    sku?: string,
    barcode?: string,
    excludeVariantId?: string,
  ) {
    const checks: { sku?: string; barcode?: string }[] = [];
    if (sku?.trim()) checks.push({ sku: sku.trim() });
    if (barcode?.trim()) checks.push({ barcode: barcode.trim() });
    if (checks.length === 0) return;
    const clash = await this.tenant(user).productVariant.findFirst({
      where: {
        OR: checks,
        ...(excludeVariantId ? { id: { not: excludeVariantId } } : {}),
      },
      select: { id: true, sku: true },
    });
    if (clash) {
      throw new ConflictException(
        clash.sku === sku?.trim()
          ? `Variant SKU "${sku?.trim()}" already exists in this shop`
          : `Variant barcode "${barcode?.trim()}" already exists in this shop`,
      );
    }
  }

  private async assertSkuBarcodeFree(
    user: AuthenticatedUser,
    sku?: string,
    barcode?: string,
    excludeProductId?: string,
  ) {
    const checks: { sku?: string; barcode?: string }[] = [];
    if (sku?.trim()) checks.push({ sku: sku.trim() });
    if (barcode?.trim()) checks.push({ barcode: barcode.trim() });
    if (checks.length === 0) return;
    const clash = await this.tenant(user).product.findFirst({
      where: {
        OR: checks,
        ...(excludeProductId ? { id: { not: excludeProductId } } : {}),
      },
      select: { id: true, sku: true, barcode: true },
    });
    if (clash) {
      throw new ConflictException(
        clash.sku === sku?.trim()
          ? `SKU "${sku?.trim()}" already exists in this shop`
          : `Barcode "${barcode?.trim()}" already exists in this shop`,
      );
    }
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
