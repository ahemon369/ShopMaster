import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DEFAULT_UNITS } from '@shopmaster/shared';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import type {
  CreateCategoryDto,
  CreateProductDto,
  CreateUnitDto,
  ListProductsQueryDto,
  UpdateCategoryDto,
  UpdateProductDto,
} from './catalog.dto';

const productInclude = {
  category: { select: { id: true, name: true } },
  unit: { select: { id: true, name: true, shortCode: true } },
} as const;

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === 'P2002';
}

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
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' as const } },
              { sku: { contains: search, mode: 'insensitive' as const } },
              { barcode: { contains: search, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };
    const db = this.tenant(user);
    const [items, total] = await Promise.all([
      db.product.findMany({
        where,
        include: productInclude,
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
            quantity: true,
            branch: { select: { id: true, name: true, code: true } },
          },
        },
      },
    });
    if (!product) throw new NotFoundException('Product not found');
    return product;
  }

  async createProduct(user: AuthenticatedUser, dto: CreateProductDto) {
    await this.ensureDefaultUnits(user.tenantId);
    if (dto.categoryId) await this.assertCategory(user, dto.categoryId);
    const unit = await this.tenant(user).unit.findFirst({ where: { id: dto.unitId } });
    if (!unit) throw new NotFoundException('Unit not found');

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
            unitId: dto.unitId,
            name: dto.name.trim(),
            sku: dto.sku?.trim() || null,
            barcode: dto.barcode?.trim() || null,
            description: dto.description,
            costPricePoisha: dto.costPricePoisha ?? 0,
            salePricePoisha: dto.salePricePoisha ?? 0,
            trackStock: dto.trackStock ?? true,
            reorderLevel: dto.reorderLevel ?? 0,
          },
          include: productInclude,
        });
        if (opening > 0 && dto.branchId) {
          await tx.branchStock.create({
            data: {
              tenantId: user.tenantId,
              branchId: dto.branchId,
              productId: created.id,
              quantity: opening,
            },
          });
          await tx.stockMovement.create({
            data: {
              tenantId: user.tenantId,
              branchId: dto.branchId,
              productId: created.id,
              type: 'OPENING',
              quantityDelta: opening,
              balanceAfter: opening,
              reason: 'Opening stock',
              createdByMembershipId: user.membershipId,
            },
          });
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
    if (dto.unitId) {
      const unit = await this.tenant(user).unit.findFirst({ where: { id: dto.unitId } });
      if (!unit) throw new NotFoundException('Unit not found');
    }
    await this.assertSkuBarcodeFree(user, dto.sku ?? undefined, dto.barcode ?? undefined, id);
    try {
      const { count } = await this.tenant(user).product.updateMany({
        where: { id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.categoryId !== undefined ? { categoryId: dto.categoryId } : {}),
          ...(dto.unitId !== undefined ? { unitId: dto.unitId } : {}),
          ...(dto.sku !== undefined ? { sku: dto.sku?.trim() || null } : {}),
          ...(dto.barcode !== undefined ? { barcode: dto.barcode?.trim() || null } : {}),
          ...(dto.description !== undefined ? { description: dto.description } : {}),
          ...(dto.costPricePoisha !== undefined ? { costPricePoisha: dto.costPricePoisha } : {}),
          ...(dto.salePricePoisha !== undefined ? { salePricePoisha: dto.salePricePoisha } : {}),
          ...(dto.trackStock !== undefined ? { trackStock: dto.trackStock } : {}),
          ...(dto.reorderLevel !== undefined ? { reorderLevel: dto.reorderLevel } : {}),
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
