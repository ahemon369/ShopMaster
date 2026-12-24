import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class CreateCategoryDto {
  @ApiProperty({ example: 'Rice & Grains' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ description: 'Parent category id (same tenant)' })
  @IsOptional()
  @IsString()
  parentId?: string;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;
}

export class UpdateCategoryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ nullable: true, description: 'null clears the parent' })
  @IsOptional()
  @IsString()
  parentId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class CreateUnitDto {
  @ApiProperty({ example: 'Box' })
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name!: string;

  @ApiProperty({ example: 'box', description: 'Unique per tenant' })
  @IsString()
  @MinLength(1)
  @MaxLength(20)
  shortCode!: string;

  @ApiPropertyOptional({ description: 'Phase 11: base unit id for conversion' })
  @IsOptional() @IsString() baseUnitId?: string;

  @ApiPropertyOptional({ example: 5, description: '1 of this unit = factorToBase base units' })
  @IsOptional() @IsNumber() @Min(0.0001) factorToBase?: number;
}

export class CreateProductDto {
  @ApiProperty({ example: 'Miniket Rice 5kg' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  categoryId?: string;

  @ApiPropertyOptional({ description: 'Brand id from GET /brands (Phase 8)' })
  @IsOptional()
  @IsString()
  brandId?: string;

  @ApiProperty({ description: 'Unit id from GET /units' })
  @IsString()
  unitId!: string;

  @ApiPropertyOptional({ example: 'RICE-5KG', description: 'Unique per tenant' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  sku?: string;

  @ApiPropertyOptional({ example: '8941100123456', description: 'Unique per tenant' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  barcode?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiPropertyOptional({ description: 'Integer poisha (৳1 = 100)', example: 42000 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2000000000)
  costPricePoisha?: number;

  @ApiPropertyOptional({ description: 'Integer poisha (৳1 = 100)', example: 48000 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2000000000)
  salePricePoisha?: number;

  @ApiPropertyOptional({ description: 'Wholesale price, integer poisha (Phase 8)' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2000000000)
  wholesalePricePoisha?: number;

  @ApiPropertyOptional({ description: 'Primary image http(s) URL (Phase 8)' })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  imageUrl?: string;

  @ApiPropertyOptional({ description: 'Gallery image http(s) URLs (Phase 8)', type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(2048, { each: true })
  images?: string[];

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  trackStock?: boolean;

  @ApiPropertyOptional({ default: 0, description: 'Low-stock threshold per branch' })
  @IsOptional()
  @IsInt()
  @Min(0)
  reorderLevel?: number;

  // Phase 11 specialized fields (feature-gated UI; API stores them for any
  // tenant so enabling a module later needs no data migration).
  @ApiPropertyOptional({ description: 'Pharmacy generic name' }) @IsOptional() @IsString() @MaxLength(200) genericName?: string;
  @ApiPropertyOptional({ example: '500mg' }) @IsOptional() @IsString() @MaxLength(60) strength?: string;
  @ApiPropertyOptional({ example: 'Tablet' }) @IsOptional() @IsString() @MaxLength(60) dosageForm?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() trackBatchExpiry?: boolean;
  @ApiPropertyOptional({ description: 'Grocery: stock in base units, price per display unit' }) @IsOptional() @IsBoolean() sellByWeight?: boolean;
  @ApiPropertyOptional({ example: 'g' }) @IsOptional() @IsString() @MaxLength(20) baseUnitCode?: string;
  @ApiPropertyOptional({ example: 'kg' }) @IsOptional() @IsString() @MaxLength(20) displayUnitCode?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isMenuItem?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() menuAvailable?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() trackSerial?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(240) warrantyMonths?: number;
  @ApiPropertyOptional({ description: 'Opening batch number (pharmacy)' }) @IsOptional() @IsString() @MaxLength(80) openingBatchNo?: string;
  @ApiPropertyOptional({ description: 'Opening batch expiry ISO date' }) @IsOptional() @IsString() openingExpiryDate?: string;
  @ApiPropertyOptional({ type: [String], description: 'Opening serial/IMEI list (electronics)' }) @IsOptional() @IsArray() @ArrayMaxSize(1000) @IsString({ each: true }) openingSerialNos?: string[];

  @ApiPropertyOptional({ description: 'Branch for opening stock (with openingQuantity)' })
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({ description: 'Opening quantity; writes an OPENING ledger movement' })
  @IsOptional()
  @IsInt()
  @Min(0)
  openingQuantity?: number;
}

export class UpdateProductDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  categoryId?: string | null;

  @ApiPropertyOptional({ nullable: true, description: 'Brand id; null clears (Phase 8)' })
  @IsOptional()
  @IsString()
  brandId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  unitId?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  sku?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  barcode?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional({ description: 'Integer poisha' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2000000000)
  costPricePoisha?: number;

  @ApiPropertyOptional({ description: 'Integer poisha' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2000000000)
  salePricePoisha?: number;

  @ApiPropertyOptional({ nullable: true, description: 'Wholesale price poisha; null clears' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2000000000)
  wholesalePricePoisha?: number | null;

  @ApiPropertyOptional({ nullable: true, description: 'Primary image http(s) URL; null clears' })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  imageUrl?: string | null;

  @ApiPropertyOptional({ nullable: true, description: 'Gallery image URLs', type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(2048, { each: true })
  images?: string[] | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  trackStock?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  reorderLevel?: number;


  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @MaxLength(200) genericName?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @MaxLength(60) strength?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @MaxLength(60) dosageForm?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() trackBatchExpiry?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() sellByWeight?: boolean;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @MaxLength(20) baseUnitCode?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @MaxLength(20) displayUnitCode?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isMenuItem?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() menuAvailable?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() trackSerial?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(240) warrantyMonths?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class ListProductsQueryDto {
  @ApiPropertyOptional({ description: 'Phase 11: only restaurant menu items' })
  @IsOptional() @Transform(({ value }) => value === true || value === 'true') @IsBoolean() menuOnly?: boolean;

  @ApiPropertyOptional({ description: 'Search name / SKU / barcode' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  categoryId?: string;

  @ApiPropertyOptional({ description: 'Filter by brand id (Phase 8)' })
  @IsOptional()
  @IsString()
  brandId?: string;

  @ApiPropertyOptional({ description: 'Include archived products', default: false })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  includeInactive?: boolean;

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

// ---------------------------------------------------------------------------
// Phase 8 — brands, variants, product image
// ---------------------------------------------------------------------------

export class CreateBrandDto {
  @ApiProperty({ example: 'Pran' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;
}

export class UpdateBrandDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

/**
 * Variant contract (Phase 8): size/color are stored in `attributes`
 * ({size, color, ...extra}) and the display name auto-derives as
 * "Size / Color" when `name` is omitted. Prices are integer poisha
 * overrides; null/absent = inherit the product price. The legacy Decimal
 * salePrice/costPrice columns are kept synced (poisha / 100).
 */
export class CreateVariantDto {
  @ApiPropertyOptional({ description: 'Display name; auto "Size / Color" when omitted' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name?: string;

  @ApiPropertyOptional({ example: 'XL' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  size?: string;

  @ApiPropertyOptional({ example: 'Red' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  color?: string;

  @ApiPropertyOptional({ description: 'Unique per tenant' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  sku?: string;

  @ApiPropertyOptional({ description: 'Unique per tenant' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  barcode?: string;

  @ApiPropertyOptional({ description: 'Sale price override, integer poisha' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2000000000)
  salePricePoisha?: number;

  @ApiPropertyOptional({ description: 'Cost price override, integer poisha' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2000000000)
  costPricePoisha?: number;

  @ApiPropertyOptional({ description: 'Wholesale price override, integer poisha' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2000000000)
  wholesalePricePoisha?: number;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  reorderLevel?: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ description: 'Extra attributes; size/color keys are merged in' })
  @IsOptional()
  @IsObject()
  attributes?: Record<string, unknown>;
}

export class UpdateVariantDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  size?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  color?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  sku?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  barcode?: string | null;

  @ApiPropertyOptional({ nullable: true, description: 'null clears the override' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2000000000)
  salePricePoisha?: number | null;

  @ApiPropertyOptional({ nullable: true, description: 'null clears the override' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2000000000)
  costPricePoisha?: number | null;

  @ApiPropertyOptional({ nullable: true, description: 'null clears the override' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2000000000)
  wholesalePricePoisha?: number | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  reorderLevel?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsObject()
  attributes?: Record<string, unknown>;
}

export class SetProductImageDto {
  @ApiProperty({ example: 'https://cdn.example.com/rice.jpg' })
  @IsString()
  @MinLength(1)
  @MaxLength(2048)
  imageUrl!: string;
}
