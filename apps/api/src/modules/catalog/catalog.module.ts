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
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { BranchAccessService } from '../../common/auth/branch-access.service';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { CurrentUser, RequirePermissions } from '../../common/auth/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/auth/guards';
import {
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
import { ProductCsvService } from './catalog-csv.service';
import { CatalogService } from './catalog.service';

function sendCsv(res: Response, filename: string, csv: string) {
  res
    .status(200)
    .setHeader('Content-Type', 'text/csv; charset=utf-8')
    .setHeader('Content-Disposition', `attachment; filename="${filename}"`)
    .send(csv);
}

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

@ApiTags('brands')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller({ path: 'brands', version: '1' })
export class BrandsController {
  constructor(private readonly catalog: CatalogService) {}

  @Get()
  @RequirePermissions('product.view')
  @ApiOperation({ summary: 'List active brands of my tenant (Phase 8)' })
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.catalog.listBrands(user);
  }

  @Post()
  @RequirePermissions('product.create')
  @ApiOperation({ summary: 'Create a brand (requires product.create)' })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateBrandDto) {
    return this.catalog.createBrand(user, dto);
  }

  @Patch(':id')
  @RequirePermissions('product.update')
  @ApiOperation({ summary: 'Update a brand (requires product.update)' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateBrandDto,
  ) {
    return this.catalog.updateBrand(user, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('product.delete')
  @ApiOperation({ summary: 'Archive a brand (soft, requires product.delete)' })
  archive(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.catalog.archiveBrand(user, id);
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
  constructor(
    private readonly catalog: CatalogService,
    private readonly csv: ProductCsvService,
  ) {}

  @Get()
  @RequirePermissions('product.view')
  @ApiOperation({
    summary: 'List products (search name/SKU/barcode incl. variants, category/brand filter)',
  })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListProductsQueryDto) {
    return this.catalog.listProducts(user, query);
  }

  // CSV routes must be declared before GET ':id' so "export.csv" is not
  // captured as a product id.
  @Get('export.csv')
  @RequirePermissions('product.view')
  @ApiOperation({ summary: 'Export all products as CSV (Phase 8)' })
  async exportCsv(@CurrentUser() user: AuthenticatedUser, @Res() res: Response) {
    sendCsv(res, 'products.csv', await this.csv.exportCsv(user));
  }

  @Get('import-template.csv')
  @RequirePermissions('product.view')
  @ApiOperation({ summary: 'Download the product import CSV template (Phase 8)' })
  importTemplate(@Res() res: Response) {
    sendCsv(res, 'products-import-template.csv', this.csv.templateCsv());
  }

  @Post('import')
  @RequirePermissions('product.create')
  @ApiConsumes('multipart/form-data')
  @ApiQuery({ name: 'mode', required: false, enum: ['skip', 'update'] })
  @ApiBody({
    schema: {
      type: 'object',
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @ApiOperation({
    summary: 'Import products from CSV (multipart field "file", ?mode=skip|update, max 5000 rows)',
  })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  importCsv(
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file: { buffer: Buffer; originalname: string } | undefined,
    @Query('mode') mode?: string,
  ) {
    return this.csv.importCsv(user, file, mode);
  }

  @Get(':id')
  @RequirePermissions('product.view')
  @ApiOperation({ summary: 'Get one product with brand, variants and per-branch stock' })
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

  @Post(':id/image-url')
  @RequirePermissions('product.update')
  @ApiOperation({
    summary: 'Set product image by http(s) URL; appended to the images gallery (Phase 8)',
  })
  setImage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: SetProductImageDto,
  ) {
    return this.catalog.setProductImage(user, id, dto);
  }

  @Get(':id/variants')
  @RequirePermissions('product.view')
  @ApiOperation({ summary: 'List variants of a product (size/color, price overrides)' })
  listVariants(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.catalog.listVariants(user, id);
  }

  @Post(':id/variants')
  @RequirePermissions('product.create')
  @ApiOperation({
    summary: 'Create a variant; name auto-derives as "Size / Color" when omitted',
  })
  createVariant(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: CreateVariantDto,
  ) {
    return this.catalog.createVariant(user, id, dto);
  }

  @Patch(':id/variants/:variantId')
  @RequirePermissions('product.update')
  @ApiOperation({ summary: 'Update a variant (requires product.update)' })
  updateVariant(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Param('variantId') variantId: string,
    @Body() dto: UpdateVariantDto,
  ) {
    return this.catalog.updateVariant(user, id, variantId, dto);
  }

  @Delete(':id/variants/:variantId')
  @RequirePermissions('product.delete')
  @ApiOperation({ summary: 'Archive a variant (soft; stock/ledger preserved)' })
  archiveVariant(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Param('variantId') variantId: string,
  ) {
    return this.catalog.archiveVariant(user, id, variantId);
  }
}

@Module({
  controllers: [CategoriesController, BrandsController, UnitsController, ProductsController],
  providers: [CatalogService, ProductCsvService, BranchAccessService],
  exports: [CatalogService],
})
export class CatalogModule {}
