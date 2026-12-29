'use client';

import { formatBDT, parseTakaToPoisha, parseVoiceCommand } from '@shopmaster/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, ImagePlus, PackagePlus, Search, Tags } from 'lucide-react';
import Link from 'next/link';
import { Fragment, useMemo, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { AppShell } from '@/components/app-shell';
import { LabelPrintModal, type LabelProduct } from '@/components/barcode-label';
import { Button } from '@/components/ui/button';
import { VoiceSearchButton } from '@/components/voice-search-button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import { useLang } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { useSessionStore } from '@/stores/session';

const taka = z
  .string()
  .trim()
  .refine((v) => v === '' || /^\d+(\.\d{1,2})?$/.test(v), 'Enter an amount like 480 or 480.50');

const productSchema = z.object({
  name: z.string().min(1, 'Product name is required'),
  sku: z.string().max(64).optional(),
  barcode: z.string().max(64).optional(),
  categoryId: z.string().optional(),
  brandId: z.string().optional(),
  unitId: z.string().min(1, 'Choose a unit'),
  costPrice: taka,
  salePrice: taka,
  wholesalePrice: taka,
  imageUrl: z.string().url('Image must be a valid URL').optional().or(z.literal('')),
  reorderLevel: z.coerce.number().int().min(0),
  openingQuantity: z.coerce.number().int().min(0),
});

const selectClass =
  'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export default function ProductsPage() {
  const ready = useProtected();
  const { t } = useLang();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [brandFilter, setBrandFilter] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [uploadingImage, setUploadingImage] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  async function onPickImage(file: File | undefined) {
    if (!file) return;
    setUploadingImage(true);
    setUploadError(null);
    try {
      setImageUrl(await api.uploadProductImage(file));
    } catch (err) {
      // Includes 503 STORAGE_NOT_CONFIGURED — URL paste keeps working.
      setUploadError(err instanceof Error ? err.message : t('products.imageUploadFailed'));
    } finally {
      setUploadingImage(false);
    }
  }
  const [brandName, setBrandName] = useState('');
  const [expandedVariants, setExpandedVariants] = useState<string | null>(null);
  const [branchId, setBranchId] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [labelProduct, setLabelProduct] = useState<LabelProduct | null>(null);
  const [adjusting, setAdjusting] = useState<string | null>(null);
  const [adjustDelta, setAdjustDelta] = useState('');
  const [adjustReason, setAdjustReason] = useState('');

  const me = useQuery({ queryKey: ['me'], queryFn: api.me, enabled: ready });
  const categories = useQuery({
    queryKey: ['categories'],
    queryFn: api.categories,
    enabled: ready,
  });
  const units = useQuery({ queryKey: ['units'], queryFn: api.units, enabled: ready });
  const brands = useQuery({ queryKey: ['brands'], queryFn: api.brands, enabled: ready });
  const featureFlags = useQuery({
    queryKey: ['business-features'],
    queryFn: api.currentFeatures,
    enabled: ready,
  });
  const feat = featureFlags.data?.features ?? {};
  const products = useQuery({
    queryKey: ['products', search, categoryFilter, brandFilter],
    queryFn: () =>
      api.products({
        search: search || undefined,
        categoryId: categoryFilter || undefined,
        brandId: brandFilter || undefined,
      }),
    enabled: ready,
  });
  const shellBranchId = useSessionStore((s) => s.branchId);
  const selectedBranch =
    branchId ||
    me.data?.branches.find((b) => b.id === shellBranchId)?.id ||
    me.data?.branches[0]?.id ||
    '';
  const inventory = useQuery({
    queryKey: ['inventory', selectedBranch],
    queryFn: () => api.inventory(selectedBranch || undefined),
    enabled: ready && Boolean(selectedBranch),
  });

  const stockByProduct = useMemo(() => {
    const map = new Map<string, { quantity: number; lowStock: boolean }>();
    for (const item of inventory.data?.items ?? []) {
      const prev = map.get(item.productId);
      map.set(item.productId, {
        quantity: (prev?.quantity ?? 0) + item.quantity,
        lowStock: (prev?.lowStock ?? false) || item.lowStock,
      });
    }
    return map;
  }, [inventory.data]);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['products'] });
    void queryClient.invalidateQueries({ queryKey: ['inventory'] });
  };

  const createProduct = useMutation({
    mutationFn: api.createProduct,
    onSuccess: () => {
      setFormError(null);
      invalidate();
    },
    onError: (err) =>
      setFormError(err instanceof Error ? err.message : t('products.couldNotCreate')),
  });

  const adjustStock = useMutation({
    mutationFn: api.adjustStock,
    onSuccess: () => {
      setAdjusting(null);
      setAdjustDelta('');
      setAdjustReason('');
      invalidate();
    },
    onError: (err) =>
      setFormError(err instanceof Error ? err.message : t('products.adjustmentFailed')),
  });

  const createBrand = useMutation({
    mutationFn: api.createBrand,
    onSuccess: () => {
      setBrandName('');
      setFormError(null);
      void queryClient.invalidateQueries({ queryKey: ['brands'] });
    },
    onError: (err) =>
      setFormError(err instanceof Error ? err.message : t('products.couldNotCreateBrand')),
  });

  const archiveBrand = useMutation({
    mutationFn: api.archiveBrand,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['brands'] });
      invalidate();
    },
    onError: (err) =>
      setFormError(err instanceof Error ? err.message : t('products.brandArchiveFailed')),
  });

  const exportCsv = useMutation({
    mutationFn: api.exportProductsCsv,
    onError: (err) => setFormError(err instanceof Error ? err.message : t('products.exportFailed')),
  });

  const updateProduct = useMutation({
    mutationFn: ({ id, input }: { id: string; input: Parameters<typeof api.updateProduct>[1] }) =>
      api.updateProduct(id, input),
    onSuccess: () => {
      setEditing(null);
      setFormError(null);
      invalidate();
    },
    onError: (err) =>
      setFormError(err instanceof Error ? err.message : t('products.couldNotUpdate')),
  });

  const archiveProduct = useMutation({
    mutationFn: api.archiveProduct,
    onSuccess: invalidate,
    onError: (err) =>
      setFormError(err instanceof Error ? err.message : t('products.archiveFailed')),
  });

  function onCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    const parsed = productSchema.safeParse({
      name: form.get('name'),
      sku: form.get('sku') || undefined,
      barcode: form.get('barcode') || undefined,
      categoryId: form.get('categoryId') || undefined,
      brandId: form.get('brandId') || undefined,
      unitId: form.get('unitId'),
      costPrice: form.get('costPrice') ?? '',
      salePrice: form.get('salePrice') ?? '',
      wholesalePrice: form.get('wholesalePrice') ?? '',
      imageUrl: form.get('imageUrl') ?? '',
      reorderLevel: form.get('reorderLevel') || 0,
      openingQuantity: form.get('openingQuantity') || 0,
    });
    if (!parsed.success) {
      // Zod messages are defined at module level; map the known ones for display.
      const message = parsed.error.issues[0]?.message;
      const known: Record<string, string> = {
        'Enter an amount like 480 or 480.50': t('products.amountInvalid'),
        'Product name is required': t('products.nameRequired'),
        'Choose a unit': t('products.chooseUnitMsg'),
        'Image must be a valid URL': t('products.imageUrlInvalid'),
      };
      setFormError((message && known[message]) || message || t('products.checkForm'));
      return;
    }
    const v = parsed.data;
    const text = (key: string) => String(form.get(key) ?? '').trim() || undefined;
    const checked = (key: string) => form.get(key) === 'on';
    const serialText = text('openingSerialNos');
    createProduct.mutate(
      {
        name: v.name,
        sku: v.sku,
        barcode: v.barcode,
        categoryId: v.categoryId,
        brandId: v.brandId,
        unitId: v.unitId,
        costPricePoisha: v.costPrice ? parseTakaToPoisha(v.costPrice) : 0,
        salePricePoisha: v.salePrice ? parseTakaToPoisha(v.salePrice) : 0,
        ...(v.wholesalePrice ? { wholesalePricePoisha: parseTakaToPoisha(v.wholesalePrice) } : {}),
        ...(v.imageUrl ? { imageUrl: v.imageUrl, images: [v.imageUrl] } : {}),
        reorderLevel: v.reorderLevel,
        // Phase 11 specialized fields (shown per business feature).
        genericName: text('genericName'),
        strength: text('strength'),
        dosageForm: text('dosageForm'),
        trackBatchExpiry: checked('trackBatchExpiry') || undefined,
        openingBatchNo: text('openingBatchNo'),
        openingExpiryDate: text('openingExpiryDate'),
        sellByWeight: checked('sellByWeight') || undefined,
        baseUnitCode: text('baseUnitCode'),
        displayUnitCode: text('displayUnitCode'),
        isMenuItem: checked('isMenuItem') || undefined,
        menuAvailable: checked('isMenuItem') ? checked('menuAvailable') : undefined,
        trackSerial: checked('trackSerial') || undefined,
        warrantyMonths: text('warrantyMonths') ? Number(text('warrantyMonths')) : undefined,
        openingSerialNos: serialText
          ? serialText
              .split(/[\n,]+/)
              .map((x) => x.trim())
              .filter(Boolean)
          : undefined,
        ...(v.openingQuantity > 0
          ? { branchId: selectedBranch, openingQuantity: v.openingQuantity }
          : {}),
      },
      {
        onSuccess: () => {
          // currentTarget is gone by async success — reset captured element.
          formEl.reset();
          setImageUrl('');
        },
      },
    );
  }

  if (!ready) {
    return (
      <main className="flex min-h-dvh items-center justify-center text-sm text-muted-foreground">
        {t('products.loadingProducts')}
      </main>
    );
  }

  return (
    <AppShell>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{t('products.title')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('products.subtitle')}</p>
      </div>
      {formError && (
        <p className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {formError}
        </p>
      )}

      <section className="rounded-lg border bg-card p-5">
        <h2 className="flex items-center gap-2 font-semibold">
          <PackagePlus className="h-4 w-4" aria-hidden /> {t('products.add')}
        </h2>
        <form onSubmit={onCreate} className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="name">{t('common.name')} *</Label>
            <Input id="name" name="name" placeholder={t('products.namePh')} required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sku">SKU</Label>
            <Input id="sku" name="sku" placeholder="RICE-5KG" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="barcode">{t('common.barcode')}</Label>
            <Input id="barcode" name="barcode" placeholder="8941100123456" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="categoryId">{t('common.category')}</Label>
            <select id="categoryId" name="categoryId" className={selectClass} defaultValue="">
              <option value="">{t('products.noCategory')}</option>
              {(categories.data ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="brandId">{t('common.brand')}</Label>
            <select id="brandId" name="brandId" className={selectClass} defaultValue="">
              <option value="">{t('products.noBrand')}</option>
              {(brands.data ?? []).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="unitId">{t('products.unit')} *</Label>
            <select id="unitId" name="unitId" className={selectClass} required defaultValue="">
              <option value="" disabled>
                {t('products.chooseUnit')}
              </option>
              {(units.data ?? []).map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name} ({u.shortCode})
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="costPrice">{t('products.costPriceTaka')}</Label>
            <Input id="costPrice" name="costPrice" inputMode="decimal" placeholder="420" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="salePrice">{t('products.salePriceTaka')}</Label>
            <Input id="salePrice" name="salePrice" inputMode="decimal" placeholder="480" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="wholesalePrice">{t('products.wholesalePriceTaka')}</Label>
            <Input
              id="wholesalePrice"
              name="wholesalePrice"
              inputMode="decimal"
              placeholder="450"
            />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="imageUrl">{t('products.imageUrl')}</Label>
            <div className="flex items-center gap-3">
              <Input
                id="imageUrl"
                name="imageUrl"
                type="url"
                placeholder="https://example.com/product.jpg"
                value={imageUrl}
                onChange={(e) => setImageUrl(e.target.value)}
              />
              {imageUrl.trim() && (
                <img
                  src={imageUrl.trim()}
                  alt={t('products.productPreview')}
                  className="h-10 w-10 shrink-0 rounded-md border object-cover"
                />
              )}
              <label className="inline-flex h-10 shrink-0 cursor-pointer items-center gap-2 rounded-md border border-input bg-background px-3 text-sm hover:bg-accent">
                <ImagePlus className="h-4 w-4" />
                {uploadingImage ? t('products.uploading') : t('products.upload')}
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="hidden"
                  disabled={uploadingImage}
                  onChange={(e) => {
                    void onPickImage(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
            {uploadError && <p className="text-sm text-destructive">{uploadError}</p>}
            <p className="text-xs text-muted-foreground">{t('products.imageHint')}</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="reorderLevel">{t('products.lowStockLevel')}</Label>
            <Input id="reorderLevel" name="reorderLevel" type="number" min={0} defaultValue={0} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="openingQuantity">{t('products.openingStock')}</Label>
            <Input
              id="openingQuantity"
              name="openingQuantity"
              type="number"
              min={0}
              defaultValue={0}
            />
          </div>

          {(feat['pharmacy.batchExpiry'] ||
            feat['grocery.weightUnits'] ||
            feat['restaurant.tables'] ||
            feat['electronics.serialWarranty']) && (
            <fieldset className="grid gap-4 rounded-lg border p-4 sm:col-span-2 lg:col-span-4 sm:grid-cols-2 lg:grid-cols-4">
              <legend className="px-1 text-sm font-medium">{t('products.specialized')}</legend>
              {feat['pharmacy.batchExpiry'] && (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor="genericName">{t('products.genericName')}</Label>
                    <Input id="genericName" name="genericName" placeholder="Paracetamol" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="strength">{t('products.strength')}</Label>
                    <Input id="strength" name="strength" placeholder="500mg" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="dosageForm">{t('products.dosageForm')}</Label>
                    <Input
                      id="dosageForm"
                      name="dosageForm"
                      placeholder={t('products.dosageFormPh')}
                    />
                  </div>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      name="trackBatchExpiry"
                      defaultChecked
                      className="h-4 w-4"
                    />
                    {t('products.trackBatchExpiry')}
                  </label>
                  <div className="space-y-1.5">
                    <Label htmlFor="openingBatchNo">{t('products.openingBatchNo')}</Label>
                    <Input id="openingBatchNo" name="openingBatchNo" placeholder="B-2026-01" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="openingExpiryDate">{t('products.openingExpiry')}</Label>
                    <Input id="openingExpiryDate" name="openingExpiryDate" type="date" />
                  </div>
                </>
              )}
              {feat['grocery.weightUnits'] && (
                <>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name="sellByWeight" className="h-4 w-4" />
                    {t('products.sellByWeight')}
                  </label>
                  <div className="space-y-1.5">
                    <Label htmlFor="baseUnitCode">{t('products.baseUnit')}</Label>
                    <select
                      id="baseUnitCode"
                      name="baseUnitCode"
                      className={selectClass}
                      defaultValue="g"
                    >
                      <option value="g">{t('products.gramOption')}</option>
                      <option value="ml">{t('products.millilitreOption')}</option>
                      <option value="pcs">{t('products.pieceOption')}</option>
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="displayUnitCode">{t('products.displayUnit')}</Label>
                    <select
                      id="displayUnitCode"
                      name="displayUnitCode"
                      className={selectClass}
                      defaultValue="kg"
                    >
                      <option value="kg">kg</option>
                      <option value="litre">{t('products.litre')}</option>
                      <option value="dozen">{t('products.dozen')}</option>
                      <option value="pcs">pcs</option>
                    </select>
                  </div>
                  <p className="text-xs text-muted-foreground">{t('products.weightHint')}</p>
                </>
              )}
              {feat['restaurant.tables'] && (
                <>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name="isMenuItem" className="h-4 w-4" />
                    {t('products.menuItem')}
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      name="menuAvailable"
                      defaultChecked
                      className="h-4 w-4"
                    />
                    {t('products.availableToday')}
                  </label>
                </>
              )}
              {feat['electronics.serialWarranty'] && (
                <>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name="trackSerial" className="h-4 w-4" />
                    {t('products.trackSerial')}
                  </label>
                  <div className="space-y-1.5">
                    <Label htmlFor="warrantyMonths">{t('products.warrantyMonths')}</Label>
                    <Input
                      id="warrantyMonths"
                      name="warrantyMonths"
                      type="number"
                      min={0}
                      max={120}
                      defaultValue={12}
                    />
                  </div>
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label htmlFor="openingSerialNos">{t('products.openingSerials')}</Label>
                    <textarea
                      id="openingSerialNos"
                      name="openingSerialNos"
                      rows={2}
                      className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                      placeholder="356938035643809"
                    />
                  </div>
                </>
              )}
            </fieldset>
          )}
          <div className="flex items-end">
            <Button type="submit" disabled={createProduct.isPending} className="w-full sm:w-auto">
              {createProduct.isPending ? t('products.adding') : t('products.add')}
            </Button>
          </div>
        </form>
      </section>

      <section className="rounded-lg border bg-card p-5">
        <h2 className="flex items-center gap-2 font-semibold">
          <Tags className="h-4 w-4" aria-hidden /> {t('products.brands')}
        </h2>
        <form
          className="mt-4 flex flex-wrap gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (brandName.trim()) createBrand.mutate({ name: brandName.trim() });
          }}
        >
          <Input
            value={brandName}
            onChange={(e) => setBrandName(e.target.value)}
            placeholder={t('products.newBrandName')}
            aria-label={t('products.newBrandName')}
            className="max-w-xs"
          />
          <Button
            type="submit"
            variant="outline"
            disabled={createBrand.isPending || !brandName.trim()}
          >
            {createBrand.isPending ? t('products.adding') : t('products.addBrand')}
          </Button>
        </form>
        {brands.isLoading && (
          <p className="mt-3 text-sm text-muted-foreground">{t('products.loadingBrands')}</p>
        )}
        {brands.isError && (
          <p className="mt-3 text-sm text-destructive">
            {t('products.couldNotLoadBrands')} {(brands.error as Error).message}
          </p>
        )}
        {brands.data && brands.data.length === 0 && (
          <p className="mt-3 text-sm text-muted-foreground">{t('products.noBrands')}</p>
        )}
        <ul className="mt-3 flex flex-wrap gap-2">
          {(brands.data ?? []).map((b) => (
            <li
              key={b.id}
              className="flex items-center gap-2 rounded-full border bg-muted/40 py-1 pl-3 pr-1 text-sm"
            >
              <button
                type="button"
                className="font-medium hover:underline"
                title={t('products.filterByBrandTitle')}
                onClick={() => setBrandFilter(brandFilter === b.id ? '' : b.id)}
              >
                {b.name}
                {b._count ? (
                  <span className="ml-1 text-xs text-muted-foreground">({b._count.products})</span>
                ) : null}
              </button>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 rounded-full px-2 text-xs"
                disabled={archiveBrand.isPending}
                onClick={() => {
                  if (
                    window.confirm(
                      `${t('products.archiveBrandPrefix')}${b.name}${t('products.archiveBrandSuffix')}`,
                    )
                  )
                    archiveBrand.mutate(b.id);
                }}
              >
                {t('products.archive')}
              </Button>
            </li>
          ))}
        </ul>
      </section>

      <section className="rounded-lg border bg-card p-5">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-52 flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('products.searchPh')}
              className="pl-9"
            />
          </div>
          <VoiceSearchButton
            onTranscript={(transcript) =>
              setSearch(parseVoiceCommand(transcript).query || transcript)
            }
          />
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className={`${selectClass} w-auto`}
            aria-label={t('products.filterByCategory')}
          >
            <option value="">{t('products.allCategories')}</option>
            {(categories.data ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <select
            value={brandFilter}
            onChange={(e) => setBrandFilter(e.target.value)}
            className={`${selectClass} w-auto`}
            aria-label={t('products.filterByBrand')}
          >
            <option value="">{t('products.allBrands')}</option>
            {(brands.data ?? []).map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
          <select
            value={selectedBranch}
            onChange={(e) => setBranchId(e.target.value)}
            className={`${selectClass} w-auto`}
            aria-label={t('products.branchForStock')}
          >
            {(me.data?.branches ?? []).map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
          <Button
            variant="outline"
            size="sm"
            disabled={exportCsv.isPending}
            onClick={() => exportCsv.mutate()}
          >
            <Download className="h-4 w-4" aria-hidden /> {t('products.exportCsv')}
          </Button>
          <Button asChild variant="outline" size="sm">
            <Link href="/app/inventory">{t('products.importCsv')}</Link>
          </Button>
        </div>

        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="py-2 pr-3 font-medium">{t('common.product')}</th>
                <th className="py-2 pr-3 font-medium">{t('common.category')}</th>
                <th className="py-2 pr-3 font-medium">{t('common.salePrice')}</th>
                <th className="py-2 pr-3 font-medium">{t('common.stock')}</th>
                <th className="py-2 font-medium">{t('common.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {(products.data?.items ?? []).map((p) => {
                const stock = stockByProduct.get(p.id);
                return (
                  <Fragment key={p.id}>
                    <tr className="border-b last:border-0">
                      <td className="py-3 pr-3">
                        <div className="flex items-center gap-3">
                          {(p.imageUrl || p.images?.[0]) && (
                            <img
                              src={p.imageUrl ?? p.images?.[0]}
                              alt=""
                              className="h-10 w-10 shrink-0 rounded-md border object-cover"
                            />
                          )}
                          <div>
                            <p className="font-medium">{p.name}</p>
                            <p className="text-xs text-muted-foreground">
                              {p.sku ?? p.barcode ?? '—'} · {p.unit.shortCode}
                              {p.brand ? ` · ${p.brand.name}` : ''}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 pr-3">{p.category?.name ?? '—'}</td>
                      <td className="py-3 pr-3">
                        {formatBDT(p.salePricePoisha)}
                        {p.wholesalePricePoisha ? (
                          <span className="block text-xs text-muted-foreground">
                            {t('products.wholesalePrefix')} {formatBDT(p.wholesalePricePoisha)}
                          </span>
                        ) : null}
                      </td>
                      <td className="py-3 pr-3">
                        {p.trackStock ? (
                          <span className="inline-flex items-center gap-2">
                            {stock?.quantity ?? 0}
                            {stock?.lowStock && (
                              <span className="rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive">
                                {t('products.lowStock')}
                              </span>
                            )}
                          </span>
                        ) : (
                          t('products.notTracked')
                        )}
                      </td>
                      <td className="py-3">
                        <div className="flex gap-2">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setEditing(editing === p.id ? null : p.id)}
                          >
                            {t('products.edit')}
                          </Button>
                          {p.trackStock && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => setAdjusting(adjusting === p.id ? null : p.id)}
                            >
                              {t('products.adjust')}
                            </Button>
                          )}
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              setExpandedVariants(expandedVariants === p.id ? null : p.id)
                            }
                          >
                            {t('products.variants')}
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              setLabelProduct({
                                name: p.name,
                                barcode: p.barcode,
                                sku: p.sku,
                                salePricePoisha: p.salePricePoisha,
                              })
                            }
                          >
                            {t('products.label')}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => archiveProduct.mutate(p.id)}
                          >
                            {t('products.archive')}
                          </Button>
                        </div>
                        {adjusting === p.id && (
                          <form
                            className="mt-2 flex flex-wrap gap-2"
                            onSubmit={(e) => {
                              e.preventDefault();
                              const delta = Number(adjustDelta);
                              if (!Number.isInteger(delta) || delta === 0) {
                                setFormError(t('products.adjustmentInvalid'));
                                return;
                              }
                              adjustStock.mutate({
                                branchId: selectedBranch,
                                productId: p.id,
                                quantityDelta: delta,
                                reason: adjustReason,
                              });
                            }}
                          >
                            <Input
                              value={adjustDelta}
                              onChange={(e) => setAdjustDelta(e.target.value)}
                              placeholder="+10 / -3"
                              className="w-24"
                              required
                            />
                            <Input
                              value={adjustReason}
                              onChange={(e) => setAdjustReason(e.target.value)}
                              placeholder={t('products.reasonPh')}
                              className="w-44"
                              required
                              minLength={3}
                            />
                            <Button size="sm" type="submit" disabled={adjustStock.isPending}>
                              {t('products.save')}
                            </Button>
                          </form>
                        )}
                        {editing === p.id && (
                          <form
                            className="mt-2 grid min-w-72 gap-2"
                            onSubmit={(e) => {
                              e.preventDefault();
                              const f = new FormData(e.currentTarget);
                              const takaField = (key: string) =>
                                parseTakaToPoisha(String(f.get(key) ?? '0').trim() || '0');
                              updateProduct.mutate({
                                id: p.id,
                                input: {
                                  name: String(f.get('name') ?? '').trim(),
                                  sku: String(f.get('sku') ?? '').trim() || undefined,
                                  barcode: String(f.get('barcode') ?? '').trim() || undefined,
                                  categoryId: String(f.get('categoryId') ?? '') || undefined,
                                  costPricePoisha: takaField('costPrice'),
                                  salePricePoisha: takaField('salePrice'),
                                  wholesalePricePoisha: takaField('wholesalePrice'),
                                  reorderLevel: Number(f.get('reorderLevel') ?? 0) || 0,
                                },
                              });
                            }}
                          >
                            <Input
                              name="name"
                              defaultValue={p.name}
                              required
                              aria-label={t('products.productName')}
                            />
                            <div className="flex gap-2">
                              <Input
                                name="sku"
                                defaultValue={p.sku ?? ''}
                                placeholder="SKU"
                                aria-label="SKU"
                              />
                              <Input
                                name="barcode"
                                defaultValue={p.barcode ?? ''}
                                placeholder={t('common.barcode')}
                                aria-label={t('common.barcode')}
                              />
                            </div>
                            <select
                              name="categoryId"
                              defaultValue={p.categoryId ?? ''}
                              className={selectClass}
                              aria-label={t('common.category')}
                            >
                              <option value="">{t('products.noCategory')}</option>
                              {(categories.data ?? []).map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.name}
                                </option>
                              ))}
                            </select>
                            <div className="flex gap-2">
                              <Input
                                name="costPrice"
                                defaultValue={String(p.costPricePoisha / 100)}
                                placeholder={t('products.costPh')}
                                inputMode="decimal"
                                aria-label={t('common.costPrice')}
                              />
                              <Input
                                name="salePrice"
                                defaultValue={String(p.salePricePoisha / 100)}
                                placeholder={t('products.salePh')}
                                inputMode="decimal"
                                aria-label={t('common.salePrice')}
                              />
                              <Input
                                name="wholesalePrice"
                                defaultValue={String((p.wholesalePricePoisha ?? 0) / 100)}
                                placeholder={t('products.wholesalePh')}
                                inputMode="decimal"
                                aria-label={t('products.wholesalePrice')}
                              />
                              <Input
                                name="reorderLevel"
                                defaultValue={String(p.reorderLevel)}
                                placeholder={t('products.reorderPh')}
                                inputMode="numeric"
                                aria-label={t('products.reorderLevel')}
                                className="w-24"
                              />
                            </div>
                            <div className="flex gap-2">
                              <Button size="sm" type="submit" disabled={updateProduct.isPending}>
                                {updateProduct.isPending
                                  ? t('products.saving')
                                  : t('products.saveChanges')}
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                type="button"
                                onClick={() => setEditing(null)}
                              >
                                {t('products.cancel')}
                              </Button>
                            </div>
                          </form>
                        )}
                      </td>
                    </tr>
                    {expandedVariants === p.id && (
                      <tr className="border-b bg-muted/30 last:border-0">
                        <td colSpan={5} className="px-3 py-4">
                          <VariantEditor
                            productId={p.id}
                            productName={p.name}
                            clothing={Boolean(feat['clothing.variants'])}
                            branchId={selectedBranch || undefined}
                          />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          {products.isLoading && (
            <p className="py-6 text-sm text-muted-foreground">{t('products.loading')}</p>
          )}
          {products.isError && (
            <p className="py-6 text-sm text-destructive">
              {t('products.couldNotLoadProducts')} {(products.error as Error).message}{' '}
              <button type="button" className="underline" onClick={() => products.refetch()}>
                {t('products.retry')}
              </button>
            </p>
          )}
          {products.data && products.data.items.length === 0 && (
            <p className="py-6 text-sm text-muted-foreground">{t('products.noProductsMatch')}</p>
          )}
        </div>
      </section>
      {labelProduct && (
        <LabelPrintModal
          product={labelProduct}
          shopName={me.data?.tenant.name}
          onClose={() => setLabelProduct(null)}
        />
      )}
    </AppShell>
  );
}

/** Per-product variant editor (Phase 8): size/color variants with their own
 * SKU/barcode/prices. Blank prices are omitted so the variant inherits the
 * product price server-side. */
function VariantEditor({
  productId,
  productName,
  clothing,
  branchId,
}: {
  productId: string;
  productName: string;
  clothing?: boolean;
  branchId?: string;
}) {
  const { t } = useLang();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const variants = useQuery({
    queryKey: ['products', productId, 'variants'],
    queryFn: () => api.productVariants(productId),
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['products', productId, 'variants'] });
    void queryClient.invalidateQueries({ queryKey: ['inventory'] });
    void queryClient.invalidateQueries({ queryKey: ['pos-products'] });
  };
  const fail = (err: unknown) =>
    setError(err instanceof Error ? err.message : t('products.variantUpdateFailed'));

  const createVariant = useMutation({
    mutationFn: (input: Parameters<typeof api.createVariant>[1]) =>
      api.createVariant(productId, input),
    onSuccess: () => {
      setError(null);
      invalidate();
    },
    onError: fail,
  });
  const updateVariant = useMutation({
    mutationFn: (input: { variantId: string; isActive: boolean }) =>
      api.updateVariant(productId, input.variantId, { isActive: input.isActive }),
    onSuccess: invalidate,
    onError: fail,
  });
  const archiveVariant = useMutation({
    mutationFn: (variantId: string) => api.archiveVariant(productId, variantId),
    onSuccess: invalidate,
    onError: fail,
  });

  const matrix = useQuery({
    queryKey: ['products', productId, 'variant-matrix', branchId],
    queryFn: () => api.variantMatrix(productId, branchId),
    enabled: Boolean(clothing),
  });
  const bulkCreate = useMutation({
    mutationFn: (input: { sizes: string[]; colors: string[]; skuPrefix?: string }) =>
      api.bulkVariants(productId, input),
    onSuccess: () => {
      setError(null);
      invalidate();
      void queryClient.invalidateQueries({ queryKey: ['products', productId, 'variant-matrix'] });
    },
    onError: fail,
  });
  function onBulk(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const list = (key: string) =>
      String(form.get(key) ?? '')
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
    const sizes = list('bulkSizes');
    const colors = list('bulkColors');
    if (sizes.length === 0 || colors.length === 0) {
      setError(t('products.bulkInvalid'));
      return;
    }
    bulkCreate.mutate({
      sizes,
      colors,
      skuPrefix: String(form.get('bulkSkuPrefix') ?? '').trim() || undefined,
    });
  }

  function priceOrUndefined(value: FormDataEntryValue | null): number | undefined {
    const text = String(value ?? '').trim();
    if (!text) return undefined;
    if (!/^\d+(\.\d{1,2})?$/.test(text)) throw new Error(t('products.pricesInvalid'));
    return parseTakaToPoisha(text);
  }

  function onAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const size = String(form.get('size') ?? '').trim();
    const color = String(form.get('color') ?? '').trim();
    const name = String(form.get('name') ?? '').trim() || [size, color].filter(Boolean).join(' / ');
    if (!name) {
      setError(t('products.variantNameRequired'));
      return;
    }
    try {
      createVariant.mutate(
        {
          name,
          size: size || undefined,
          color: color || undefined,
          sku: String(form.get('sku') ?? '').trim() || undefined,
          barcode: String(form.get('barcode') ?? '').trim() || undefined,
          salePricePoisha: priceOrUndefined(form.get('salePrice')),
          costPricePoisha: priceOrUndefined(form.get('costPrice')),
          wholesalePricePoisha: priceOrUndefined(form.get('wholesalePrice')),
          reorderLevel: Number(form.get('reorderLevel') || 0),
        },
        { onSuccess: () => event.currentTarget.reset() },
      );
    } catch (err) {
      fail(err);
    }
  }

  const priceText = (poisha: number | null | undefined) =>
    poisha === null || poisha === undefined ? t('products.inherit') : formatBDT(poisha);

  return (
    <div>
      <h3 className="text-sm font-semibold">
        {t('products.variantsOf')} {productName}
      </h3>
      {error && (
        <p
          role="alert"
          className="mt-2 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {error}
        </p>
      )}
      {variants.isLoading && (
        <p className="mt-2 text-sm text-muted-foreground">{t('products.loadingVariants')}</p>
      )}
      {variants.isError && (
        <p className="mt-2 text-sm text-destructive">
          {t('products.couldNotLoadVariants')} {(variants.error as Error).message}{' '}
          <button type="button" className="underline" onClick={() => variants.refetch()}>
            {t('products.retry')}
          </button>
        </p>
      )}
      {variants.data && variants.data.length === 0 && (
        <p className="mt-2 text-sm text-muted-foreground">{t('products.noVariants')}</p>
      )}
      <ul className="mt-2 divide-y">
        {(variants.data ?? []).map((v) => (
          <li key={v.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
            <span className="min-w-40 flex-1">
              <span className="font-medium">{v.name}</span>
              {v.isActive === false && (
                <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                  {t('products.inactive')}
                </span>
              )}
              <span className="block text-xs text-muted-foreground">
                {[v.size, v.color, v.sku, v.barcode].filter(Boolean).join(' · ') || '—'} ·{' '}
                {t('products.saleLabel')} {priceText(v.salePricePoisha)} ·{' '}
                {t('products.wholesalePrefix')} {priceText(v.wholesalePricePoisha)} ·{' '}
                {t('products.costLabel')} {priceText(v.costPricePoisha)} ·{' '}
                {t('products.lowStockLabel')} {v.reorderLevel ?? 0}
              </span>
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={updateVariant.isPending}
              onClick={() =>
                updateVariant.mutate({ variantId: v.id, isActive: v.isActive === false })
              }
            >
              {v.isActive === false ? t('products.reactivate') : t('products.deactivate')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={archiveVariant.isPending}
              onClick={() => {
                if (
                  window.confirm(
                    `${t('products.archiveVariantPrefix')}${v.name}${t('products.archiveVariantSuffix')}`,
                  )
                )
                  archiveVariant.mutate(v.id);
              }}
            >
              {t('products.archive')}
            </Button>
          </li>
        ))}
      </ul>

      {clothing && (
        <div className="mt-4 space-y-3 rounded-lg border p-3">
          <h4 className="text-sm font-medium">{t('products.matrixTitle')}</h4>
          <form onSubmit={onBulk} className="grid gap-3 sm:grid-cols-4">
            <div className="space-y-1.5">
              <Label htmlFor={`bulk-sizes-${productId}`}>{t('products.sizesComma')}</Label>
              <Input id={`bulk-sizes-${productId}`} name="bulkSizes" placeholder="S,M,L,XL" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`bulk-colors-${productId}`}>{t('products.colorsComma')}</Label>
              <Input
                id={`bulk-colors-${productId}`}
                name="bulkColors"
                placeholder="Red,Blue,Black"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`bulk-prefix-${productId}`}>{t('products.skuPrefix')}</Label>
              <Input id={`bulk-prefix-${productId}`} name="bulkSkuPrefix" placeholder="TEE" />
            </div>
            <div className="flex items-end">
              <Button type="submit" size="sm" disabled={bulkCreate.isPending}>
                {bulkCreate.isPending ? t('products.creating') : t('products.createAllCombos')}
              </Button>
            </div>
          </form>
          {bulkCreate.data && (
            <p className="text-xs text-muted-foreground">
              {t('products.createdPrefix')} {bulkCreate.data.createdCount}
              {t('products.skippedMid')} {bulkCreate.data.skipped}
              {t('products.existingSuffix')}
            </p>
          )}
          {matrix.data && matrix.data.variants.length > 0 && (
            <div className="overflow-x-auto">
              <table className="text-sm">
                <thead>
                  <tr>
                    <th className="p-2 text-left text-xs text-muted-foreground">
                      {t('products.sizeColorHeader')}
                    </th>
                    {matrix.data.colors.map((color) => (
                      <th key={color} className="p-2 text-left text-xs text-muted-foreground">
                        {color}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {matrix.data.sizes.map((size) => (
                    <tr key={size}>
                      <th className="p-2 text-left text-xs text-muted-foreground">{size}</th>
                      {matrix.data!.colors.map((color) => {
                        const cell = matrix.data!.variants.find(
                          (v) => v.size === size && v.color === color,
                        );
                        return (
                          <td key={color} className="p-2">
                            {cell ? (
                              <span>
                                <span className="font-medium">{cell.quantity}</span>
                                <span className="block text-xs text-muted-foreground">
                                  {cell.sku ?? ''}
                                </span>
                              </span>
                            ) : (
                              '—'
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-xs text-muted-foreground">{t('products.matrixNote')}</p>
            </div>
          )}
        </div>
      )}
      <form onSubmit={onAdd} className="mt-3 grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <div className="space-y-1.5">
          <Label htmlFor={`variant-name-${productId}`}>{t('products.variantName')}</Label>
          <Input id={`variant-name-${productId}`} name="name" placeholder="M / Red" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`variant-size-${productId}`}>{t('products.size')}</Label>
          <Input id={`variant-size-${productId}`} name="size" placeholder="M" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`variant-color-${productId}`}>{t('products.color')}</Label>
          <Input id={`variant-color-${productId}`} name="color" placeholder="Red" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`variant-sku-${productId}`}>SKU</Label>
          <Input id={`variant-sku-${productId}`} name="sku" placeholder="TEE-M-RED" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`variant-barcode-${productId}`}>{t('common.barcode')}</Label>
          <Input id={`variant-barcode-${productId}`} name="barcode" placeholder="8941…" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`variant-sale-${productId}`}>{t('products.salePriceTaka')}</Label>
          <Input
            id={`variant-sale-${productId}`}
            name="salePrice"
            inputMode="decimal"
            placeholder={t('products.inherit')}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`variant-wholesale-${productId}`}>{t('products.wholesaleTaka')}</Label>
          <Input
            id={`variant-wholesale-${productId}`}
            name="wholesalePrice"
            inputMode="decimal"
            placeholder={t('products.inherit')}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`variant-cost-${productId}`}>{t('products.costPriceTaka')}</Label>
          <Input
            id={`variant-cost-${productId}`}
            name="costPrice"
            inputMode="decimal"
            placeholder={t('products.inherit')}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`variant-reorder-${productId}`}>{t('products.lowStockLevel')}</Label>
          <Input
            id={`variant-reorder-${productId}`}
            name="reorderLevel"
            type="number"
            min={0}
            defaultValue={0}
          />
        </div>
        <div className="flex items-end">
          <Button type="submit" size="sm" disabled={createVariant.isPending}>
            {createVariant.isPending ? t('products.adding') : t('products.addVariant')}
          </Button>
        </div>
      </form>
    </div>
  );
}
