import { BadRequestException, Injectable } from '@nestjs/common';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { parseCsv, takaOf, toCsv } from '../../common/csv';
import { applyStockDelta } from '../../common/stock-ledger';
import { PrismaService } from '../prisma/prisma.service';
import { assertHttpUrl, CatalogService } from './catalog.service';

/**
 * Phase 8 product CSV import/export.
 * Columns: name,sku,barcode,category,brand,unit,costPrice,salePrice,
 * wholesalePrice,reorderLevel,trackStock,description,imageUrl,
 * openingStock,branchCode. Prices are taka decimals -> integer poisha.
 * Import auto-creates category/brand/unit (unit by lower-cased shortCode),
 * dedupes by SKU then barcode (mode=skip|update), applies opening stock
 * only on create (branchCode must match a tenant branch, OPENING ledger),
 * caps at 5000 data rows and reports per-row errors without aborting.
 */
export const PRODUCT_CSV_HEADERS = [
  'name',
  'sku',
  'barcode',
  'category',
  'brand',
  'unit',
  'costPrice',
  'salePrice',
  'wholesalePrice',
  'reorderLevel',
  'trackStock',
  'description',
  'imageUrl',
  'openingStock',
  'branchCode',
] as const;

const MAX_IMPORT_ROWS = 5000;

export interface ProductImportReport {
  created: number;
  updated: number;
  skipped: number;
  total: number;
  errors: { row: number; message: string }[];
}

function parsePoisha(raw: string, field: string): number | undefined {
  const v = raw.trim();
  if (!v) return undefined;
  if (!/^\d+(\.\d{1,2})?$/.test(v)) {
    throw new Error(`${field} must be a taka amount with at most 2 decimals, got "${raw}"`);
  }
  return Math.round(Number(v) * 100);
}

function parseNonNegativeInt(raw: string, field: string): number | undefined {
  const v = raw.trim();
  if (!v) return undefined;
  if (!/^\d+$/.test(v)) throw new Error(`${field} must be a whole number >= 0, got "${raw}"`);
  return Number(v);
}

function parseBool(raw: string, field: string): boolean | undefined {
  const v = raw.trim().toLowerCase();
  if (!v) return undefined;
  if (['true', '1', 'yes', 'y'].includes(v)) return true;
  if (['false', '0', 'no', 'n'].includes(v)) return false;
  throw new Error(`${field} must be true/false, got "${raw}"`);
}

@Injectable()
export class ProductCsvService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalog: CatalogService,
  ) {}

  private tenant(user: AuthenticatedUser) {
    return this.prisma.tenant(user.tenantId);
  }

  templateCsv(): string {
    return toCsv([...PRODUCT_CSV_HEADERS], []);
  }

  async exportCsv(user: AuthenticatedUser): Promise<string> {
    const db = this.tenant(user);
    const products = await db.product.findMany({
      where: { deletedAt: null },
      orderBy: { name: 'asc' },
      include: {
        category: { select: { name: true } },
        brand: { select: { name: true } },
        unit: { select: { shortCode: true } },
        stocks: {
          select: { quantity: true, branch: { select: { code: true } } },
        },
      },
    });
    const rows = products.map((p) => {
      // openingStock = current total across branches (all variant rows);
      // branchCode is filled only when stock sits in exactly one branch,
      // so an export -> import round-trip into a fresh shop restores it.
      const totalQty = p.stocks.reduce((s, r) => s + r.quantity, 0);
      const branchCodes = [...new Set(p.stocks.map((r) => r.branch.code))];
      return [
        p.name,
        p.sku ?? '',
        p.barcode ?? '',
        p.category?.name ?? '',
        p.brand?.name ?? '',
        p.unit.shortCode,
        takaOf(p.costPricePoisha),
        takaOf(p.salePricePoisha),
        takaOf(p.wholesalePricePoisha),
        p.reorderLevel,
        p.trackStock ? 'true' : 'false',
        p.description ?? '',
        p.imageUrl ?? '',
        totalQty,
        branchCodes.length === 1 ? branchCodes[0] : '',
      ];
    });
    return toCsv([...PRODUCT_CSV_HEADERS], rows);
  }

  async importCsv(
    user: AuthenticatedUser,
    file: { buffer: Buffer } | undefined,
    modeRaw: string | undefined,
  ): Promise<ProductImportReport> {
    const mode = (modeRaw ?? 'skip').toLowerCase();
    if (mode !== 'skip' && mode !== 'update') {
      throw new BadRequestException('mode must be "skip" or "update"');
    }
    if (!file?.buffer?.length) {
      throw new BadRequestException('Multipart file field "file" with a CSV is required');
    }
    // Phase 15 upload hardening: reject binary payloads masquerading as CSV
    // (NUL bytes never occur in UTF-8 CSV text). Size (10MB) and row caps
    // are enforced by the interceptor / MAX_IMPORT_ROWS.
    if (file.buffer.includes(0)) {
      throw new BadRequestException('Uploaded file is not a text CSV');
    }
    const parsed = parseCsv(file.buffer.toString('utf8'));
    if (parsed.length === 0) throw new BadRequestException('CSV file is empty');
    const headers = parsed[0]!.map((h) => h.trim().toLowerCase());
    if (!headers.includes('name')) {
      throw new BadRequestException('CSV must have a header row including "name"');
    }
    const dataRows = parsed.slice(1);
    if (dataRows.length > MAX_IMPORT_ROWS) {
      throw new BadRequestException(
        `CSV has ${dataRows.length} rows; the import cap is ${MAX_IMPORT_ROWS} rows`,
      );
    }
    await this.catalog.ensureDefaultUnits(user.tenantId);

    const report: ProductImportReport = {
      created: 0,
      updated: 0,
      skipped: 0,
      total: dataRows.length,
      errors: [],
    };
    for (let i = 0; i < dataRows.length; i += 1) {
      const rowNumber = i + 2; // header is row 1
      const cells = dataRows[i]!;
      const get = (header: string): string => {
        const idx = headers.indexOf(header.toLowerCase());
        return idx >= 0 ? (cells[idx] ?? '').trim() : '';
      };
      try {
        const outcome = await this.importRow(user, get, mode);
        report[outcome] += 1;
      } catch (err) {
        report.errors.push({
          row: rowNumber,
          message: err instanceof Error ? err.message : 'Import failed for this row',
        });
      }
    }
    await this.prisma.audit({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      action: 'product.import',
      entityType: 'Product',
      metadata: {
        mode,
        created: report.created,
        updated: report.updated,
        skipped: report.skipped,
        errors: report.errors.length,
      },
    });
    return report;
  }

  private async importRow(
    user: AuthenticatedUser,
    get: (header: string) => string,
    mode: 'skip' | 'update',
  ): Promise<'created' | 'updated' | 'skipped'> {
    const db = this.tenant(user);
    const name = get('name');
    if (!name) throw new Error('name is required');
    if (name.length > 200) throw new Error('name must be at most 200 characters');
    const sku = get('sku') || null;
    const barcode = get('barcode') || null;
    const costPricePoisha = parsePoisha(get('costPrice'), 'costPrice');
    const salePricePoisha = parsePoisha(get('salePrice'), 'salePrice');
    const wholesalePricePoisha = parsePoisha(get('wholesalePrice'), 'wholesalePrice');
    const reorderLevel = parseNonNegativeInt(get('reorderLevel'), 'reorderLevel');
    const trackStock = parseBool(get('trackStock'), 'trackStock');
    const openingStock = parseNonNegativeInt(get('openingStock'), 'openingStock') ?? 0;
    const description = get('description') || undefined;
    const imageRaw = get('imageUrl');
    const imageUrl = imageRaw ? assertHttpUrl(imageRaw) : undefined;

    // Duplicate detection: SKU first, then barcode (tenant-scoped).
    let existing: { id: string; isActive: boolean } | null = null;
    if (sku) existing = await db.product.findFirst({ where: { sku }, select: { id: true, isActive: true } });
    if (!existing && barcode) {
      existing = await db.product.findFirst({ where: { barcode }, select: { id: true, isActive: true } });
    }
    if (existing && mode === 'skip') return 'skipped';

    // Resolve/auto-create lookup rows (only non-empty cells touch them).
    const categoryId = get('category')
      ? await this.ensureCategory(user, get('category'))
      : undefined;
    const brandId = get('brand') ? await this.ensureBrand(user, get('brand')) : undefined;
    const unitId = await this.ensureUnit(user, get('unit') || 'pcs');

    if (existing) {
      // Update mode: only non-empty cells overwrite; opening stock is
      // create-only for active products. Archived matches are reactivated
      // (importing a product means it should be sellable again) and their
      // stock is topped up to openingStock, since archiving hid the lines.
      const wasArchived = !existing.isActive;
      await db.product.updateMany({
        where: { id: existing.id },
        data: {
          ...(wasArchived ? { isActive: true, deletedAt: null } : {}),
          name,
          ...(sku ? { sku } : {}),
          ...(barcode ? { barcode } : {}),
          ...(categoryId ? { categoryId } : {}),
          ...(brandId ? { brandId } : {}),
          unitId,
          ...(costPricePoisha !== undefined ? { costPricePoisha } : {}),
          ...(salePricePoisha !== undefined ? { salePricePoisha } : {}),
          ...(wholesalePricePoisha !== undefined ? { wholesalePricePoisha } : {}),
          ...(reorderLevel !== undefined ? { reorderLevel } : {}),
          ...(trackStock !== undefined ? { trackStock } : {}),
          ...(description !== undefined ? { description } : {}),
          ...(imageUrl ? { imageUrl, images: [imageUrl] } : {}),
        },
      });
      if (wasArchived && openingStock > 0 && trackStock !== false) {
        const branchCode = get('branchCode');
        const branch = branchCode
          ? await db.branch.findFirst({
              where: { code: branchCode, deletedAt: null },
              select: { id: true },
            })
          : null;
        if (branch) {
          const line = await db.branchStock.findFirst({
            where: { branchId: branch.id, productId: existing.id, variantId: null },
            select: { quantity: true },
          });
          const delta = openingStock - (line?.quantity ?? 0);
          if (delta !== 0) {
            await this.prisma.db.$transaction(async (tx) => {
              const { after } = await applyStockDelta(tx, {
                tenantId: user.tenantId,
                location: { branchId: branch.id },
                productId: existing!.id,
                variantId: null,
                delta,
                allowNegative: true,
                label: name,
              });
              await tx.stockMovement.create({
                data: {
                  tenantId: user.tenantId,
                  branchId: branch.id,
                  productId: existing!.id,
                  type: 'OPENING',
                  quantityDelta: delta,
                  balanceAfter: after,
                  reason: 'Opening stock (CSV import reactivation)',
                  referenceType: 'CSV_IMPORT',
                  createdByMembershipId: user.membershipId,
                },
              });
            });
          }
        }
      }
      return 'updated';
    }

    // Create path: validate opening stock before writing anything.
    let branchId: string | null = null;
    if (openingStock > 0) {
      if (trackStock === false) {
        throw new Error('openingStock requires trackStock=true');
      }
      const branchCode = get('branchCode');
      if (!branchCode) throw new Error('branchCode is required with openingStock');
      const branch = await db.branch.findFirst({
        where: { code: branchCode, deletedAt: null },
        select: { id: true },
      });
      if (!branch) throw new Error(`branchCode "${branchCode}" does not match any branch`);
      branchId = branch.id;
    }

    await this.prisma.db.$transaction(async (tx) => {
      const created = await tx.product.create({
        data: {
          tenantId: user.tenantId,
          name,
          sku,
          barcode,
          categoryId: categoryId ?? null,
          brandId: brandId ?? null,
          unitId,
          costPricePoisha: costPricePoisha ?? 0,
          salePricePoisha: salePricePoisha ?? 0,
          wholesalePricePoisha: wholesalePricePoisha ?? null,
          reorderLevel: reorderLevel ?? 0,
          trackStock: trackStock ?? true,
          description: description ?? null,
          imageUrl: imageUrl ?? null,
          images: imageUrl ? [imageUrl] : undefined,
        },
      });
      if (openingStock > 0 && branchId) {
        const { after } = await applyStockDelta(tx, {
          tenantId: user.tenantId,
          location: { branchId },
          productId: created.id,
          variantId: null,
          delta: openingStock,
          allowNegative: false,
          label: created.name,
        });
        await tx.stockMovement.create({
          data: {
            tenantId: user.tenantId,
            branchId,
            productId: created.id,
            type: 'OPENING',
            quantityDelta: openingStock,
            balanceAfter: after,
            reason: 'Opening stock (CSV import)',
            referenceType: 'CSV_IMPORT',
            createdByMembershipId: user.membershipId,
          },
        });
      }
    });
    return 'created';
  }

  private async ensureCategory(user: AuthenticatedUser, name: string): Promise<string> {
    const db = this.tenant(user);
    // Case-insensitive match so "smartphones" links to the existing
    // "Smartphones" category instead of creating a near-duplicate; an
    // archived match is reactivated so the category shows in filters.
    const found = await db.category.findFirst({
      where: { name: { equals: name, mode: 'insensitive' } },
      select: { id: true, isActive: true, deletedAt: true },
    });
    if (found) {
      if (!found.isActive || found.deletedAt) {
        await db.category.updateMany({
          where: { id: found.id },
          data: { isActive: true, deletedAt: null },
        });
      }
      return found.id;
    }
    const created = await db.category.create({
      data: { tenantId: user.tenantId, name },
      select: { id: true },
    });
    return created.id;
  }

  private async ensureBrand(user: AuthenticatedUser, name: string): Promise<string> {
    const db = this.tenant(user);
    const found = await db.brand.findFirst({ where: { name }, select: { id: true } });
    if (found) return found.id;
    const created = await db.brand.create({
      data: { tenantId: user.tenantId, name },
      select: { id: true },
    });
    return created.id;
  }

  private async ensureUnit(user: AuthenticatedUser, raw: string): Promise<string> {
    const db = this.tenant(user);
    const shortCode = raw.trim().toLowerCase() || 'pcs';
    const found = await db.unit.findFirst({ where: { shortCode }, select: { id: true } });
    if (found) return found.id;
    const created = await db.unit.create({
      data: { tenantId: user.tenantId, name: raw.trim(), shortCode },
      select: { id: true },
    });
    return created.id;
  }
}
