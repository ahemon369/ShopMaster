import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Injectable,
  Module,
  NotFoundException,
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
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  NotEquals,
} from 'class-validator';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { CurrentUser, RequirePermissions } from '../../common/auth/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/auth/guards';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Adjustment contract: signed `quantityDelta` (+10 stock in, -3 stock out)
 * with a mandatory reason. The server is authoritative: it locks the
 * BranchStock row, computes balanceAfter, appends a StockMovement ledger
 * row and updates the cached quantity in ONE transaction. Invariant:
 * BranchStock.quantity == SUM(movement deltas) == last balanceAfter.
 */
export class AdjustStockDto {
  @ApiProperty()
  @IsString()
  branchId!: string;

  @ApiProperty()
  @IsString()
  productId!: string;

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

export class InventoryQueryDto {
  @ApiPropertyOptional({ description: 'Defaults to main branch (or first allowed branch)' })
  @IsOptional()
  @IsString()
  branchId?: string;
}

export class MovementsQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  productId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  branchId?: string;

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

  private async stockRows(user: AuthenticatedUser, branchId: string) {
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
          salePricePoisha: true,
          unit: { select: { shortCode: true } },
          category: { select: { id: true, name: true } },
        },
      }),
      db.branchStock.findMany({ where: { branchId } }),
    ]);
    const quantityByProduct = new Map(stocks.map((s) => [s.productId, s.quantity]));
    return products.map((p) => {
      const quantity = quantityByProduct.get(p.id) ?? 0;
      return {
        productId: p.id,
        name: p.name,
        sku: p.sku,
        barcode: p.barcode,
        category: p.category,
        unitShortCode: p.unit.shortCode,
        salePricePoisha: p.salePricePoisha,
        reorderLevel: p.reorderLevel,
        branchId,
        quantity,
        lowStock: quantity <= p.reorderLevel,
      };
    });
  }

  async list(user: AuthenticatedUser, query: InventoryQueryDto) {
    const branch = await this.resolveBranch(user, query.branchId);
    return { branch, items: await this.stockRows(user, branch.id) };
  }

  async lowStock(user: AuthenticatedUser, query: InventoryQueryDto) {
    const branch = await this.resolveBranch(user, query.branchId);
    const items = (await this.stockRows(user, branch.id)).filter((i) => i.lowStock);
    return { branch, items };
  }

  async adjust(user: AuthenticatedUser, dto: AdjustStockDto) {
    const branch = await this.resolveBranch(user, dto.branchId);
    const product = await this.tenant(user).product.findFirst({
      where: { id: dto.productId },
      select: { id: true, name: true, trackStock: true, isActive: true, reorderLevel: true },
    });
    if (!product) throw new NotFoundException('Product not found');
    if (!product.trackStock) {
      throw new BadRequestException('This product does not track stock');
    }

    const result = await this.prisma.db.$transaction(async (tx) => {
      // Ensure the cache row exists, then lock it so concurrent adjustments
      // serialize and balanceAfter stays truthful.
      const stock = await tx.branchStock.upsert({
        where: { branchId_productId: { branchId: branch.id, productId: product.id } },
        create: {
          tenantId: user.tenantId,
          branchId: branch.id,
          productId: product.id,
          quantity: 0,
        },
        update: {},
      });
      const locked = await tx.$queryRaw<{ quantity: number }[]>`
        SELECT "quantity" FROM "BranchStock" WHERE "id" = ${stock.id} FOR UPDATE`;
      const current = locked[0]?.quantity ?? stock.quantity;
      const balanceAfter = current + dto.quantityDelta;
      if (balanceAfter < 0) {
        throw new UnprocessableEntityException(
          `Insufficient stock: have ${current}, adjustment ${dto.quantityDelta} would go negative`,
        );
      }
      await tx.branchStock.update({
        where: { id: stock.id },
        data: { quantity: balanceAfter },
      });
      const movement = await tx.stockMovement.create({
        data: {
          tenantId: user.tenantId,
          branchId: branch.id,
          productId: product.id,
          type: dto.quantityDelta > 0 ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT',
          quantityDelta: dto.quantityDelta,
          balanceAfter,
          reason: dto.reason.trim(),
          createdByMembershipId: user.membershipId,
        },
      });
      // Phase 6: real low-stock event -> in-app notification (only when
      // crossing down through the reorder level, so no spam on every adjust).
      if (current > product.reorderLevel && balanceAfter <= product.reorderLevel) {
        await tx.notification.create({
          data: {
            tenantId: user.tenantId,
            type: 'LOW_STOCK',
            title: `Low stock: ${product.name}`,
            body: `${product.name} is down to ${balanceAfter} at this branch (reorder level ${product.reorderLevel}).`,
            channel: 'IN_APP',
            status: 'UNREAD',
            metadata: { productId: product.id, branchId: branch.id, quantity: balanceAfter },
          },
        });
      }
      await tx.auditLog.create({
        data: {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          action: 'inventory.adjust',
          entityType: 'Product',
          entityId: product.id,
          metadata: {
            branchId: branch.id,
            quantityDelta: dto.quantityDelta,
            balanceAfter,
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
      quantity: result.balanceAfter,
    };
  }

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
    const where = {
      ...(query.productId ? { productId: query.productId } : {}),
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
        },
      }),
      db.stockMovement.count({ where }),
    ]);
    return { items, total, page: query.page, pageSize: query.pageSize };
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
  @ApiOperation({ summary: 'Stock per product for a branch (defaults to main branch)' })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: InventoryQueryDto) {
    return this.inventory.list(user, query);
  }

  @Get('low-stock')
  @RequirePermissions('inventory.view')
  @ApiOperation({ summary: 'Products at/below reorder level for a branch' })
  lowStock(@CurrentUser() user: AuthenticatedUser, @Query() query: InventoryQueryDto) {
    return this.inventory.lowStock(user, query);
  }

  @Post('adjustments')
  @RequirePermissions('inventory.adjust')
  @ApiOperation({
    summary: 'Adjust stock by signed quantityDelta + reason (append-only ledger)',
  })
  adjust(@CurrentUser() user: AuthenticatedUser, @Body() dto: AdjustStockDto) {
    return this.inventory.adjust(user, dto);
  }

  @Get('movements')
  @RequirePermissions('inventory.view')
  @ApiOperation({ summary: 'Append-only stock movement ledger (paginated, newest first)' })
  movements(@CurrentUser() user: AuthenticatedUser, @Query() query: MovementsQueryDto) {
    return this.inventory.movements(user, query);
  }
}

@Module({
  controllers: [InventoryController],
  providers: [InventoryService, BranchAccessService],
})
export class InventoryModule {}
