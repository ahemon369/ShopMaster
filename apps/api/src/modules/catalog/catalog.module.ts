import {
  Body,
  Controller,
  Delete,
  Get,
  Module,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { CurrentUser, RequirePermissions } from '../../common/auth/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/auth/guards';
import {
  CreateCategoryDto,
  CreateProductDto,
  CreateUnitDto,
  ListProductsQueryDto,
  UpdateCategoryDto,
  UpdateProductDto,
} from './catalog.dto';
import { CatalogService } from './catalog.service';

@ApiTags('categories')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'categories', version: '1' })
export class CategoriesController {
  constructor(private readonly catalog: CatalogService) {}

  @Get()
  @RequirePermissions('product.view')
  @ApiOperation({ summary: 'List active categories of my tenant' })
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.catalog.listCategories(user);
  }

  @Post()
  @RequirePermissions('product.create')
  @ApiOperation({ summary: 'Create a category (requires product.create)' })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateCategoryDto) {
    return this.catalog.createCategory(user, dto);
  }

  @Patch(':id')
  @RequirePermissions('product.update')
  @ApiOperation({ summary: 'Update a category (requires product.update)' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateCategoryDto,
  ) {
    return this.catalog.updateCategory(user, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('product.delete')
  @ApiOperation({ summary: 'Archive a category (soft, requires product.delete)' })
  archive(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.catalog.archiveCategory(user, id);
  }
}

@ApiTags('units')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'units', version: '1' })
export class UnitsController {
  constructor(private readonly catalog: CatalogService) {}

  @Get()
  @RequirePermissions('product.view')
  @ApiOperation({ summary: 'List units (defaults seeded: pcs/kg/g/litre/ml/packet/dozen)' })
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.catalog.listUnits(user);
  }

  @Post()
  @RequirePermissions('product.create')
  @ApiOperation({ summary: 'Create a unit (requires product.create)' })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateUnitDto) {
    return this.catalog.createUnit(user, dto);
  }
}

@ApiTags('products')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'products', version: '1' })
export class ProductsController {
  constructor(private readonly catalog: CatalogService) {}

  @Get()
  @RequirePermissions('product.view')
  @ApiOperation({ summary: 'List products (search name/SKU/barcode, category filter, paginated)' })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListProductsQueryDto) {
    return this.catalog.listProducts(user, query);
  }

  @Get(':id')
  @RequirePermissions('product.view')
  @ApiOperation({ summary: 'Get one product with per-branch stock' })
  get(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.catalog.getProduct(user, id);
  }

  @Post()
  @RequirePermissions('product.create')
  @ApiOperation({
    summary: 'Create a product; optional branchId+openingQuantity writes OPENING movement',
  })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateProductDto) {
    return this.catalog.createProduct(user, dto);
  }

  @Patch(':id')
  @RequirePermissions('product.update')
  @ApiOperation({ summary: 'Update a product (requires product.update)' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateProductDto,
  ) {
    return this.catalog.updateProduct(user, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('product.delete')
  @ApiOperation({ summary: 'Archive a product (soft; ledger preserved)' })
  archive(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.catalog.archiveProduct(user, id);
  }
}

@Module({
  controllers: [CategoriesController, UnitsController, ProductsController],
  providers: [CatalogService, BranchAccessService],
  exports: [CatalogService],
})
export class CatalogModule {}
