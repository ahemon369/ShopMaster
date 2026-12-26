'use client';

import { formatBDT } from '@shopmaster/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  Download,
  History,
  TriangleAlert,
  Upload,
  Warehouse as WarehouseIcon,
} from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  api,
  type ImportReport,
  type InventoryItem,
  type LocationRef,
  type Product,
  type StockMovement,
  type StockTransfer,
  type ValuationGroup,
} from '@/lib/api';
import { useLang } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { useSessionStore } from '@/stores/session';

const selectClass =
  'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

type Tab = 'stock' | 'history' | 'transfers' | 'low';

const MOVEMENT_TYPES = [
  'STOCK_IN',
  'STOCK_OUT',
  'ADJUSTMENT',
  'OPENING',
  'SALE',
  'RETURN',
  'TRANSFER_IN',
  'TRANSFER_OUT',
];

function parseLoc(key: string): LocationRef | null {
  const [type, id] = key.split(':');
  if ((type === 'branch' || type === 'warehouse') && id) return { type, id };
  return null;
}

function itemLabel(item: InventoryItem): string {
  const variant = [item.variantName, item.size, item.color].filter(Boolean).join(' · ');
  const base = item.name || item.productName || item.productId;
  return variant ? `${base} (${variant})` : base;
}

function isLow(item: InventoryItem): boolean {
  return item.lowStock || (item.reorderLevel > 0 && item.quantity <= item.reorderLevel);
}

interface TransferRow {
  productId: string;
  variantId: string;
  quantity: string;
}

export default function InventoryPage() {
  const { t } = useLang();
  const ready = useProtected();
  const queryClient = useQueryClient();
  const shellBranchId = useSessionStore((s) => s.branchId);
  const [tab, setTab] = useState<Tab>('stock');
  const [locationKey, setLocationKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Stock in/out form
  const [direction, setDirection] = useState<'in' | 'out'>('in');
  const [stockItemKey, setStockItemKey] = useState('');
  const [stockQty, setStockQty] = useState('');
  const [stockReason, setStockReason] = useState('');

  // Transfer form
  const [transferFrom, setTransferFrom] = useState('');
  const [transferTo, setTransferTo] = useState('');
  const [transferRows, setTransferRows] = useState<TransferRow[]>([
    { productId: '', variantId: '', quantity: '1' },
  ]);
  const [transferNote, setTransferNote] = useState('');

  // History filters
  const [histType, setHistType] = useState('');
  const [histSearch, setHistSearch] = useState('');
  const [histFrom, setHistFrom] = useState('');
  const [histTo, setHistTo] = useState('');
  const [histPage, setHistPage] = useState(1);

  // CSV import
  const [importMode, setImportMode] = useState<'skip' | 'update'>('skip');
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importReport, setImportReport] = useState<ImportReport | null>(null);

  // Warehouse create form
  const [whName, setWhName] = useState('');
  const [whCode, setWhCode] = useState('');
  const [whAddress, setWhAddress] = useState('');

  const me = useQuery({ queryKey: ['me'], queryFn: api.me, enabled: ready });
  const warehouses = useQuery({
    queryKey: ['warehouses'],
    queryFn: api.warehouses,
    enabled: ready,
  });
  const products = useQuery({
    queryKey: ['products', 'inventory-picker'],
    queryFn: () => api.products({}),
    enabled: ready,
  });

  const branches = me.data?.branches ?? [];
  const warehouseList = warehouses.data ?? [];
  const defaultBranch =
    branches.find((b) => b.id === shellBranchId) ?? branches.find((b) => b.isMain) ?? branches[0];
  const effectiveKey = locationKey || (defaultBranch ? `branch:${defaultBranch.id}` : '');
  const location = parseLoc(effectiveKey);

  const locationName = (loc: LocationRef | null): string => {
    if (!loc) return '—';
    if (loc.type === 'branch')
      return branches.find((b) => b.id === loc.id)?.name ?? t('inventory.branch');
    return warehouseList.find((w) => w.id === loc.id)?.name ?? t('inventory.warehouse');
  };

  const inventory = useQuery({
    queryKey: ['inventory', effectiveKey],
    queryFn: (): Promise<{ items: InventoryItem[] }> =>
      location?.type === 'warehouse'
        ? api.warehouseInventory(location.id)
        : api.inventory(location?.id),
    enabled: ready && Boolean(location),
  });
  const items: InventoryItem[] = useMemo(() => inventory.data?.items ?? [], [inventory.data]);
  const lowItems = useMemo(() => items.filter(isLow), [items]);

  const valuation = useQuery({
    queryKey: ['inventory', 'valuation', effectiveKey],
    queryFn: () =>
      api.inventoryValuation(
        location?.type === 'warehouse' ? { warehouseId: location.id } : { branchId: location?.id },
      ),
    enabled: ready && Boolean(location),
  });

  const transfers = useQuery({
    queryKey: ['inventory', 'transfers'],
    queryFn: api.transfers,
    enabled: ready && tab === 'transfers',
  });

  const movements = useQuery({
    queryKey: [
      'inventory',
      'movements',
      histType,
      histSearch,
      histFrom,
      histTo,
      histPage,
      effectiveKey,
    ],
    queryFn: () =>
      api.stockMovements({
        type: histType || undefined,
        search: histSearch || undefined,
        from: histFrom || undefined,
        to: histTo || undefined,
        branchId: location?.type === 'branch' ? location.id : undefined,
        warehouseId: location?.type === 'warehouse' ? location.id : undefined,
        page: histPage,
        pageSize: 25,
      }),
    enabled: ready && tab === 'history',
  });

  const invalidateStock = () => {
    for (const key of [
      ['inventory'],
      ['products'],
      ['pos-products'],
      ['dashboard'],
      ['notifications'],
    ]) {
      void queryClient.invalidateQueries({ queryKey: key });
    }
  };
  const fail = (err: unknown) => {
    setNotice(null);
    setError(err instanceof Error ? err.message : t('inventory.somethingWentWrong'));
  };
  const succeed = (message: string) => {
    setError(null);
    setNotice(message);
    invalidateStock();
  };

  const stockMove = useMutation({
    mutationFn: () => {
      if (!location) throw new Error(t('inventory.chooseLocationFirst'));
      const [productId, variantId] = stockItemKey.split('|');
      if (!productId) throw new Error(t('inventory.chooseProductError'));
      const quantity = Number(stockQty);
      if (!Number.isInteger(quantity) || quantity <= 0) {
        throw new Error(t('inventory.quantityPositive'));
      }
      const base = {
        productId,
        ...(variantId ? { variantId } : {}),
        quantity,
        reason: stockReason.trim() || undefined,
      };
      if (location.type === 'warehouse') {
        const input = { ...base, warehouseId: location.id };
        return direction === 'in' ? api.warehouseStockIn(input) : api.warehouseStockOut(input);
      }
      const input = { ...base, branchId: location.id };
      return direction === 'in' ? api.stockIn(input) : api.stockOut(input);
    },
    onSuccess: () => {
      setStockQty('');
      setStockReason('');
      succeed(direction === 'in' ? t('inventory.stockAdded') : t('inventory.stockRemoved'));
    },
    onError: fail,
  });

  const createTransfer = useMutation({
    mutationFn: () => {
      const from = parseLoc(transferFrom || effectiveKey);
      const to = parseLoc(transferTo);
      if (!from || !to) throw new Error(t('inventory.chooseFromTo'));
      if (from.type === to.type && from.id === to.id) {
        throw new Error(t('inventory.fromToDifferent'));
      }
      const transferItems = transferRows
        .filter((r) => r.productId)
        .map((r) => ({
          productId: r.productId,
          ...(r.variantId ? { variantId: r.variantId } : {}),
          quantity: Number(r.quantity),
        }));
      if (transferItems.length === 0) throw new Error(t('inventory.addAtLeastOneProduct'));
      if (transferItems.some((i) => !Number.isInteger(i.quantity) || i.quantity <= 0)) {
        throw new Error(t('inventory.everyQuantityPositive'));
      }
      return api.createTransfer({
        from,
        to,
        items: transferItems,
        note: transferNote.trim() || undefined,
      });
    },
    onSuccess: () => {
      setTransferRows([{ productId: '', variantId: '', quantity: '1' }]);
      setTransferNote('');
      succeed(t('inventory.transferDone'));
    },
    onError: fail,
  });

  const createWarehouse = useMutation({
    mutationFn: () =>
      api.createWarehouse({
        name: whName.trim(),
        code: whCode.trim() || undefined,
        address: whAddress.trim() || undefined,
      }),
    onSuccess: (created) => {
      setWhName('');
      setWhCode('');
      setWhAddress('');
      void queryClient.invalidateQueries({ queryKey: ['warehouses'] });
      if (created?.id) setLocationKey(`warehouse:${created.id}`);
      succeed(t('inventory.warehouseCreated'));
    },
    onError: fail,
  });

  const archiveWarehouse = useMutation({
    mutationFn: api.archiveWarehouse,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['warehouses'] });
      setLocationKey('');
      succeed(t('inventory.warehouseArchived'));
    },
    onError: fail,
  });

  const download = useMutation({
    mutationFn: (fn: () => Promise<void>) => fn(),
    onSuccess: () => {
      setError(null);
      setNotice(t('inventory.downloadStarted'));
    },
    onError: fail,
  });

  const importCsv = useMutation({
    mutationFn: () => {
      if (!importFile) throw new Error(t('inventory.chooseCsvFirst'));
      return api.importProductsCsv(importFile, importMode);
    },
    onSuccess: (report) => {
      setImportReport(report);
      succeed(
        `${t('inventory.importFinished')} ${report.created} ${t('inventory.created')}, ${report.updated} ${t('inventory.updated')}, ${report.skipped} ${t('inventory.skipped')}.`,
      );
    },
    onError: fail,
  });

  // Stock picker: every inventory row (incl. variants), plus catalog products
  // that have no stock row at this location yet so first stock-in still works.
  const stockOptions = useMemo(() => {
    const fromItems = items.map((item) => ({
      key: `${item.productId}|${item.variantId ?? ''}`,
      label: `${itemLabel(item)} — ${item.quantity} ${t('inventory.inStockSuffix')}`,
    }));
    const seen = new Set(items.map((i) => i.productId));
    const fromCatalog = (products.data?.items ?? [])
      .filter((p) => p.trackStock && !seen.has(p.id))
      .map((p) => ({ key: `${p.id}|`, label: `${p.name} — ${t('inventory.noStockRowYet')}` }));
    return [...fromItems, ...fromCatalog];
  }, [items, products.data, t]);

  const locationOptions = (
    <>
      <optgroup label={t('nav.branches')}>
        {branches.map((b) => (
          <option key={b.id} value={`branch:${b.id}`}>
            {b.name}
            {b.isMain ? ` ${t('inventory.mainSuffix')}` : ''}
          </option>
        ))}
      </optgroup>
      <optgroup label={t('inventory.warehouses')}>
        {warehouseList.map((w) => (
          <option key={w.id} value={`warehouse:${w.id}`}>
            {w.name}
            {w.code ? ` (${w.code})` : ''}
          </option>
        ))}
      </optgroup>
    </>
  );

  const tabs: { key: Tab; label: string; icon: typeof History; badge?: number }[] = [
    { key: 'stock', label: t('common.stock'), icon: WarehouseIcon },
    { key: 'history', label: t('inventory.tabHistory'), icon: History },
    { key: 'transfers', label: t('inventory.tabTransfers'), icon: ArrowLeftRight },
    { key: 'low', label: t('inventory.lowStock'), icon: TriangleAlert, badge: lowItems.length },
  ];

  const v = valuation.data;
  const valuationCards = v
    ? [
        { label: t('inventory.stockValueCost'), value: formatBDT(v.totalCostPoisha) },
        { label: t('inventory.retailValue'), value: formatBDT(v.totalRetailPoisha) },
        { label: t('inventory.potentialMargin'), value: formatBDT(v.potentialMarginPoisha) },
        { label: t('inventory.unitsInStock'), value: String(v.totalUnits) },
        { label: t('inventory.stockLines'), value: String(v.itemCount) },
      ]
    : [];

  return (
    <AppShell>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t('nav.inventory')}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t('inventory.subtitle')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={download.isPending}
            onClick={() => download.mutate(api.exportProductsCsv)}
          >
            <Download className="h-4 w-4" aria-hidden /> {t('inventory.productsCsv')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={download.isPending}
            onClick={() => download.mutate(api.exportInventoryCsv)}
          >
            <Download className="h-4 w-4" aria-hidden /> {t('inventory.inventoryCsv')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={download.isPending}
            onClick={() => download.mutate(api.downloadImportTemplate)}
          >
            <Download className="h-4 w-4" aria-hidden /> {t('inventory.importTemplate')}
          </Button>
        </div>
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {error}
        </p>
      )}
      {notice && !error && (
        <p className="rounded-md border border-primary/30 bg-primary/10 px-4 py-3 text-sm text-primary">
          {notice}
        </p>
      )}

      <section className="rounded-lg border bg-card p-5">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-56 flex-1 space-y-1.5 sm:max-w-sm">
            <Label htmlFor="inventory-location">{t('inventory.location')}</Label>
            <select
              id="inventory-location"
              className={selectClass}
              value={effectiveKey}
              onChange={(e) => {
                setLocationKey(e.target.value);
                setStockItemKey('');
                setHistPage(1);
              }}
            >
              {branches.length === 0 && warehouseList.length === 0 && (
                <option value="">{t('inventory.noLocationsYet')}</option>
              )}
              {locationOptions}
            </select>
          </div>
          <p className="pb-2 text-sm text-muted-foreground">
            {location?.type === 'warehouse'
              ? t('inventory.showingWarehouseStockFor')
              : t('inventory.showingBranchStockFor')}{' '}
            <strong className="text-foreground">{locationName(location)}</strong>
            {warehouses.isError ? ` ${t('inventory.warehousesLoadFailed')}` : ''}
          </p>
        </div>

        <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {valuation.isLoading &&
            Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="rounded-lg border bg-muted/40 p-4">
                <p className="text-xs text-muted-foreground">{t('inventory.loadingValuation')}</p>
                <p className="mt-1 text-lg font-semibold">—</p>
              </div>
            ))}
          {valuation.isError && (
            <p className="text-sm text-destructive sm:col-span-2 lg:col-span-5">
              {t('inventory.valuationUnavailable')} {(valuation.error as Error).message}{' '}
              <button type="button" className="underline" onClick={() => valuation.refetch()}>
                {t('inventory.retry')}
              </button>
            </p>
          )}
          {valuationCards.map((card) => (
            <div key={card.label} className="rounded-lg border bg-muted/40 p-4">
              <p className="text-xs text-muted-foreground">{card.label}</p>
              <p className="mt-1 truncate text-lg font-semibold" title={card.value}>
                {card.value}
              </p>
            </div>
          ))}
        </div>

        <div
          className="mt-5 flex flex-wrap gap-1 rounded-lg border bg-muted/40 p-1"
          role="tablist"
          aria-label={t('inventory.sectionsAria')}
        >
          {tabs.map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={tab === t.key}
                onClick={() => setTab(t.key)}
                className={`flex items-center gap-2 rounded-md px-3 py-2 text-sm transition-colors ${
                  tab === t.key
                    ? 'bg-background font-medium shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden /> {t.label}
                {t.badge ? (
                  <span className="rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-semibold text-destructive">
                    {t.badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </section>

      {tab === 'stock' && (
        <>
          <section className="rounded-lg border bg-card p-5">
            <h2 className="font-semibold">
              {t('inventory.stockInOut')} {locationName(location)}
            </h2>
            <form
              className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-[auto_1fr_8rem_1fr_auto]"
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                stockMove.mutate();
              }}
            >
              <div
                className="flex rounded-md border p-0.5"
                role="group"
                aria-label={t('inventory.directionAria')}
              >
                <button
                  type="button"
                  onClick={() => setDirection('in')}
                  className={`flex items-center gap-1 rounded px-3 py-1.5 text-sm ${
                    direction === 'in'
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground'
                  }`}
                >
                  <ArrowDownToLine className="h-4 w-4" aria-hidden /> {t('inventory.directionIn')}
                </button>
                <button
                  type="button"
                  onClick={() => setDirection('out')}
                  className={`flex items-center gap-1 rounded px-3 py-1.5 text-sm ${
                    direction === 'out'
                      ? 'bg-destructive text-destructive-foreground'
                      : 'text-muted-foreground'
                  }`}
                >
                  <ArrowUpFromLine className="h-4 w-4" aria-hidden /> {t('inventory.directionOut')}
                </button>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="stock-item" className="sr-only">
                  {t('inventory.productVariant')}
                </Label>
                <select
                  id="stock-item"
                  className={selectClass}
                  value={stockItemKey}
                  onChange={(e) => setStockItemKey(e.target.value)}
                  required
                >
                  <option value="" disabled>
                    {t('inventory.chooseProductVariant')}
                  </option>
                  {stockOptions.map((o) => (
                    <option key={o.key} value={o.key}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
              <Input
                value={stockQty}
                onChange={(e) => setStockQty(e.target.value)}
                type="number"
                min={1}
                step={1}
                placeholder={t('inventory.qty')}
                aria-label={t('inventory.quantity')}
                required
              />
              <Input
                value={stockReason}
                onChange={(e) => setStockReason(e.target.value)}
                placeholder={t('inventory.reasonPh')}
                aria-label={t('inventory.reason')}
              />
              <Button type="submit" disabled={stockMove.isPending || !location}>
                {stockMove.isPending
                  ? t('inventory.saving')
                  : direction === 'in'
                    ? t('inventory.addStock')
                    : t('inventory.removeStock')}
              </Button>
            </form>
            {stockOptions.length === 0 && !inventory.isLoading && (
              <p className="mt-3 text-sm text-muted-foreground">
                {t('inventory.noTrackedProducts')}
              </p>
            )}
          </section>

          <section className="rounded-lg border bg-card p-5">
            <h2 className="font-semibold">
              {t('inventory.stockAt')} {locationName(location)}
            </h2>
            <StockTable items={items} query={inventory} emptyText={t('inventory.emptyStock')} />
            {v && ((v.byCategory?.length ?? 0) > 0 || (v.byLocation?.length ?? 0) > 0) && (
              <div className="mt-6 grid gap-6 lg:grid-cols-2">
                <ValuationGroups
                  title={t('inventory.valueByCategory')}
                  groups={v.byCategory ?? []}
                />
                <ValuationGroups
                  title={t('inventory.valueByLocation')}
                  groups={v.byLocation ?? []}
                />
              </div>
            )}
          </section>

          <section className="rounded-lg border bg-card p-5">
            <h2 className="flex items-center gap-2 font-semibold">
              <Upload className="h-4 w-4" aria-hidden /> {t('inventory.importProductsCsv')}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">{t('inventory.importHelp')}</p>
            <div className="mt-4 flex flex-wrap items-end gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="import-file">{t('inventory.csvFile')}</Label>
                <Input
                  id="import-file"
                  type="file"
                  accept=".csv,text/csv"
                  className="max-w-xs"
                  onChange={(e) => {
                    setImportFile(e.target.files?.[0] ?? null);
                    setImportReport(null);
                  }}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="import-mode">{t('inventory.existingProducts')}</Label>
                <select
                  id="import-mode"
                  className={`${selectClass} w-auto`}
                  value={importMode}
                  onChange={(e) => setImportMode(e.target.value as 'skip' | 'update')}
                >
                  <option value="skip">{t('inventory.skipExisting')}</option>
                  <option value="update">{t('inventory.updateExisting')}</option>
                </select>
              </div>
              <Button
                type="button"
                disabled={!importFile || importCsv.isPending}
                onClick={() => importCsv.mutate()}
              >
                {importCsv.isPending ? t('inventory.importing') : t('products.importCsv')}
              </Button>
            </div>
            {importReport && (
              <div className="mt-4 rounded-lg border bg-muted/40 p-4 text-sm">
                <p className="font-medium">
                  {importReport.created} {t('inventory.created')} · {importReport.updated}{' '}
                  {t('inventory.updated')} · {importReport.skipped} {t('inventory.skipped')} ·{' '}
                  {importReport.errors.length}{' '}
                  {importReport.errors.length === 1
                    ? t('inventory.errorSingular')
                    : t('inventory.errorPlural')}
                </p>
                {importReport.errors.length > 0 && (
                  <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto text-destructive">
                    {importReport.errors.map((err, i) => (
                      <li key={`${err.row}-${i}`}>
                        {t('inventory.row')} {err.row}: {err.message}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </section>

          <section className="rounded-lg border bg-card p-5">
            <h2 className="font-semibold">{t('inventory.warehouses')}</h2>
            <p className="mt-1 text-sm text-muted-foreground">{t('inventory.warehousesHelp')}</p>
            <form
              className="mt-4 grid gap-3 sm:grid-cols-[1fr_10rem_1fr_auto]"
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                if (whName.trim()) createWarehouse.mutate();
              }}
            >
              <Input
                value={whName}
                onChange={(e) => setWhName(e.target.value)}
                placeholder={t('inventory.warehouseNamePh')}
                aria-label={t('inventory.warehouseName')}
                required
              />
              <Input
                value={whCode}
                onChange={(e) => setWhCode(e.target.value)}
                placeholder={t('inventory.code')}
                aria-label={t('inventory.warehouseCode')}
              />
              <Input
                value={whAddress}
                onChange={(e) => setWhAddress(e.target.value)}
                placeholder={t('common.address')}
                aria-label={t('inventory.warehouseAddress')}
              />
              <Button type="submit" disabled={createWarehouse.isPending || !whName.trim()}>
                {createWarehouse.isPending ? t('inventory.adding') : t('inventory.addWarehouse')}
              </Button>
            </form>
            {warehouses.isLoading && (
              <p className="mt-3 text-sm text-muted-foreground">
                {t('inventory.loadingWarehouses')}
              </p>
            )}
            {warehouses.isError && (
              <p className="mt-3 text-sm text-destructive">
                {t('inventory.couldNotLoadWarehouses')} {(warehouses.error as Error).message}
              </p>
            )}
            {warehouses.data && warehouseList.length === 0 && (
              <p className="mt-3 text-sm text-muted-foreground">{t('inventory.noWarehouses')}</p>
            )}
            <ul className="mt-3 divide-y">
              {warehouseList.map((w) => (
                <li key={w.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">
                      {w.name}
                      {w.code ? <span className="text-muted-foreground"> · {w.code}</span> : null}
                    </span>
                    {w.address && (
                      <span className="block text-xs text-muted-foreground">{w.address}</span>
                    )}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setLocationKey(`warehouse:${w.id}`)}
                  >
                    {t('inventory.viewStock')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={archiveWarehouse.isPending}
                    onClick={() => {
                      if (
                        window.confirm(`${t('inventory.archiveWarehouseConfirm')} “${w.name}”?`)
                      ) {
                        archiveWarehouse.mutate(w.id);
                      }
                    }}
                  >
                    {t('inventory.archive')}
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}

      {tab === 'low' && (
        <section className="rounded-lg border bg-card p-5">
          <h2 className="font-semibold">
            {t('inventory.lowStockAt')} {locationName(location)}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">{t('inventory.lowStockHelp')}</p>
          <StockTable items={lowItems} query={inventory} emptyText={t('inventory.nothingLow')} />
        </section>
      )}

      {tab === 'transfers' && (
        <>
          <section className="rounded-lg border bg-card p-5">
            <h2 className="font-semibold">{t('inventory.newTransfer')}</h2>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="transfer-from">{t('inventory.from')}</Label>
                <select
                  id="transfer-from"
                  className={selectClass}
                  value={transferFrom || effectiveKey}
                  onChange={(e) => setTransferFrom(e.target.value)}
                >
                  {locationOptions}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="transfer-to">{t('inventory.to')}</Label>
                <select
                  id="transfer-to"
                  className={selectClass}
                  value={transferTo}
                  onChange={(e) => setTransferTo(e.target.value)}
                >
                  <option value="" disabled>
                    {t('inventory.chooseDestination')}
                  </option>
                  {locationOptions}
                </select>
              </div>
            </div>

            <div className="mt-4 space-y-3">
              {transferRows.map((row, idx) => (
                <TransferRowEditor
                  key={idx}
                  row={row}
                  products={products.data?.items ?? []}
                  onChange={(next) =>
                    setTransferRows((prev) => prev.map((r, i) => (i === idx ? next : r)))
                  }
                  onRemove={
                    transferRows.length > 1
                      ? () => setTransferRows((prev) => prev.filter((_, i) => i !== idx))
                      : undefined
                  }
                />
              ))}
            </div>
            <div className="mt-4 flex flex-wrap items-end gap-3">
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  setTransferRows((prev) => [
                    ...prev,
                    { productId: '', variantId: '', quantity: '1' },
                  ])
                }
              >
                {t('inventory.addItem')}
              </Button>
              <div className="min-w-52 flex-1 space-y-1.5">
                <Label htmlFor="transfer-note">{t('inventory.note')}</Label>
                <Input
                  id="transfer-note"
                  value={transferNote}
                  onChange={(e) => setTransferNote(e.target.value)}
                  placeholder={t('inventory.optionalNote')}
                />
              </div>
              <Button
                type="button"
                disabled={createTransfer.isPending || !transferTo}
                onClick={() => createTransfer.mutate()}
              >
                {createTransfer.isPending
                  ? t('inventory.transferring')
                  : t('inventory.completeTransfer')}
              </Button>
            </div>
            {warehouseList.length === 0 && branches.length < 2 && (
              <p className="mt-3 text-sm text-muted-foreground">
                {t('inventory.needTwoLocations')}
              </p>
            )}
          </section>

          <section className="rounded-lg border bg-card p-5">
            <h2 className="font-semibold">{t('inventory.recentTransfers')}</h2>
            {transfers.isLoading && (
              <p className="mt-3 text-sm text-muted-foreground">
                {t('inventory.loadingTransfers')}
              </p>
            )}
            {transfers.isError && (
              <p className="mt-3 text-sm text-destructive">
                {t('inventory.couldNotLoadTransfers')} {(transfers.error as Error).message}{' '}
                <button type="button" className="underline" onClick={() => transfers.refetch()}>
                  {t('inventory.retry')}
                </button>
              </p>
            )}
            {transfers.data && transfers.data.length === 0 && (
              <p className="mt-3 text-sm text-muted-foreground">{t('inventory.noTransfers')}</p>
            )}
            <ul className="mt-3 divide-y">
              {(transfers.data ?? []).map((tr) => (
                <li key={tr.id} className="py-3 text-sm">
                  <p className="font-medium">
                    {transferSideLabel(
                      tr,
                      'from',
                      branches,
                      warehouseList,
                      t('inventory.unknownLocation'),
                    )}{' '}
                    →{' '}
                    {transferSideLabel(
                      tr,
                      'to',
                      branches,
                      warehouseList,
                      t('inventory.unknownLocation'),
                    )}
                    {tr.status ? (
                      <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                        {tr.status === 'COMPLETED'
                          ? t('inventory.transferCompletedStatus')
                          : tr.status}
                      </span>
                    ) : null}
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {tr.createdAt
                      ? new Date(tr.createdAt).toLocaleString('en-GB', {
                          timeZone: 'Asia/Dhaka',
                        })
                      : ''}
                    {tr.note ? ` · ${tr.note}` : ''}
                  </p>
                  {tr.items && tr.items.length > 0 && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {tr.items
                        .map(
                          (i) =>
                            `${i.productName ?? i.name ?? i.productId}${
                              i.variantName ? ` (${i.variantName})` : ''
                            } × ${i.quantity}`,
                        )
                        .join(' · ')}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}

      {tab === 'history' && (
        <section className="rounded-lg border bg-card p-5">
          <h2 className="font-semibold">
            {t('inventory.movementHistory')} {locationName(location)}
          </h2>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1.5">
              <Label htmlFor="hist-search">{t('common.search')}</Label>
              <Input
                id="hist-search"
                value={histSearch}
                onChange={(e) => {
                  setHistSearch(e.target.value);
                  setHistPage(1);
                }}
                placeholder={t('inventory.histSearchPh')}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="hist-type">{t('inventory.type')}</Label>
              <Input
                id="hist-type"
                value={histType}
                onChange={(e) => {
                  setHistType(e.target.value.toUpperCase());
                  setHistPage(1);
                }}
                placeholder={t('inventory.allTypes')}
                list="movement-types"
              />
              <datalist id="movement-types">
                {MOVEMENT_TYPES.map((mt) => (
                  <option key={mt} value={mt} />
                ))}
              </datalist>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="hist-from">{t('inventory.fromDate')}</Label>
              <Input
                id="hist-from"
                type="date"
                value={histFrom}
                onChange={(e) => {
                  setHistFrom(e.target.value);
                  setHistPage(1);
                }}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="hist-to">{t('inventory.toDate')}</Label>
              <Input
                id="hist-to"
                type="date"
                value={histTo}
                onChange={(e) => {
                  setHistTo(e.target.value);
                  setHistPage(1);
                }}
              />
            </div>
          </div>

          {movements.isLoading && (
            <p className="mt-4 text-sm text-muted-foreground">{t('inventory.loadingMovements')}</p>
          )}
          {movements.isError && (
            <p className="mt-4 text-sm text-destructive">
              {t('inventory.couldNotLoadHistory')} {(movements.error as Error).message}{' '}
              <button type="button" className="underline" onClick={() => movements.refetch()}>
                {t('inventory.retry')}
              </button>
            </p>
          )}
          {movements.data && movements.data.items.length === 0 && (
            <p className="mt-4 text-sm text-muted-foreground">{t('inventory.noMovements')}</p>
          )}
          {movements.data && movements.data.items.length > 0 && (
            <>
              <div className="mt-4 overflow-x-auto">
                <table className="w-full min-w-[720px] text-sm">
                  <thead>
                    <tr className="border-b text-left text-muted-foreground">
                      <th className="py-2 pr-3 font-medium">{t('inventory.when')}</th>
                      <th className="py-2 pr-3 font-medium">{t('common.product')}</th>
                      <th className="py-2 pr-3 font-medium">{t('inventory.type')}</th>
                      <th className="py-2 pr-3 text-right font-medium">{t('inventory.change')}</th>
                      <th className="py-2 pr-3 text-right font-medium">{t('inventory.balance')}</th>
                      <th className="py-2 font-medium">{t('inventory.reasonNote')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {movements.data.items.map((m) => (
                      <MovementRow key={m.id} movement={m} />
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="mt-4 flex items-center justify-between text-sm">
                <p className="text-muted-foreground">
                  {movements.data.total}{' '}
                  {movements.data.total === 1 ? t('inventory.movement') : t('inventory.movements')}{' '}
                  · {t('inventory.page')} {movements.data.page}
                </p>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={histPage <= 1}
                    onClick={() => setHistPage((p) => Math.max(1, p - 1))}
                  >
                    {t('inventory.previous')}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={movements.data.page * movements.data.pageSize >= movements.data.total}
                    onClick={() => setHistPage((p) => p + 1)}
                  >
                    {t('inventory.next')}
                  </Button>
                </div>
              </div>
            </>
          )}
        </section>
      )}
    </AppShell>
  );
}

function StockTable({
  items,
  query,
  emptyText,
}: {
  items: InventoryItem[];
  query: { isLoading: boolean; isError: boolean; error: unknown; refetch: () => void };
  emptyText: string;
}) {
  const { t } = useLang();
  if (query.isLoading)
    return <p className="mt-4 text-sm text-muted-foreground">{t('inventory.loadingStock')}</p>;
  if (query.isError) {
    return (
      <p className="mt-4 text-sm text-destructive">
        {t('inventory.couldNotLoadStock')}{' '}
        {(query.error as Error)?.message ?? t('inventory.unknownError')}{' '}
        <button type="button" className="underline" onClick={() => query.refetch()}>
          {t('inventory.retry')}
        </button>
      </p>
    );
  }
  if (items.length === 0) return <p className="mt-4 text-sm text-muted-foreground">{emptyText}</p>;
  return (
    <div className="mt-4 overflow-x-auto">
      <table className="w-full min-w-[640px] text-sm">
        <thead>
          <tr className="border-b text-left text-muted-foreground">
            <th className="py-2 pr-3 font-medium">{t('common.product')}</th>
            <th className="py-2 pr-3 font-medium">SKU</th>
            <th className="py-2 pr-3 text-right font-medium">{t('inventory.quantity')}</th>
            <th className="py-2 pr-3 text-right font-medium">{t('products.lowStockLevel')}</th>
            <th className="py-2 font-medium">{t('common.status')}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr
              key={`${item.productId}|${item.variantId ?? ''}`}
              className={`border-b last:border-0 ${item.variantId ? 'bg-muted/30' : ''}`}
            >
              <td className="py-3 pr-3">
                <span className="flex items-center gap-3">
                  {item.imageUrl ? (
                    <img
                      src={item.imageUrl}
                      alt=""
                      className="h-9 w-9 shrink-0 rounded-md border object-cover"
                    />
                  ) : null}
                  <span className={item.variantId ? 'pl-3' : ''}>
                    <span className="block font-medium">{item.name || item.productName}</span>
                    {(item.variantName || item.size || item.color) && (
                      <span className="block text-xs text-muted-foreground">
                        {[item.variantName, item.size, item.color].filter(Boolean).join(' · ')}
                      </span>
                    )}
                  </span>
                </span>
              </td>
              <td className="py-3 pr-3 text-muted-foreground">{item.sku ?? item.barcode ?? '—'}</td>
              <td
                className={`py-3 pr-3 text-right font-semibold ${
                  item.quantity < 0 ? 'text-destructive' : ''
                }`}
              >
                {item.quantity}
                {item.unitShortCode ? (
                  <span className="ml-1 text-xs font-normal text-muted-foreground">
                    {item.unitShortCode}
                  </span>
                ) : null}
              </td>
              <td className="py-3 pr-3 text-right text-muted-foreground">{item.reorderLevel}</td>
              <td className="py-3">
                {item.quantity < 0 ? (
                  <span className="rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive">
                    {t('inventory.negative')}
                  </span>
                ) : isLow(item) ? (
                  <span className="rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive">
                    {t('inventory.lowStock')}
                  </span>
                ) : (
                  <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                    {t('inventory.ok')}
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ValuationGroups({ title, groups }: { title: string; groups: ValuationGroup[] }) {
  const { t } = useLang();
  if (groups.length === 0) return null;
  return (
    <div>
      <h3 className="text-sm font-semibold">{title}</h3>
      <ul className="mt-2 divide-y text-sm">
        {groups.map((g, i) => (
          <li
            key={g.id ?? g.categoryId ?? g.locationId ?? i}
            className="flex items-center justify-between gap-3 py-2"
          >
            <span className="min-w-0">
              <span className="block truncate font-medium">
                {g.name ?? g.categoryName ?? g.locationName ?? t('inventory.uncategorised')}
              </span>
              <span className="block text-xs text-muted-foreground">
                {g.totalUnits ?? 0} {t('inventory.units')} · {g.itemCount ?? 0}{' '}
                {t('inventory.lines')}
                {g.locationType || g.type ? ` · ${g.locationType ?? g.type}` : ''}
              </span>
            </span>
            <span className="text-right">
              <span className="block font-medium">{formatBDT(g.totalCostPoisha ?? 0)}</span>
              <span className="block text-xs text-muted-foreground">
                {t('inventory.retail')} {formatBDT(g.totalRetailPoisha ?? 0)}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function TransferRowEditor({
  row,
  products,
  onChange,
  onRemove,
}: {
  row: TransferRow;
  products: Product[];
  onChange: (row: TransferRow) => void;
  onRemove?: () => void;
}) {
  const { t } = useLang();
  const variants = useQuery({
    queryKey: ['products', row.productId, 'variants'],
    queryFn: () => api.productVariants(row.productId),
    enabled: Boolean(row.productId),
  });
  const variantList = (variants.data ?? []).filter((v) => v.isActive !== false);
  return (
    <div className="grid gap-3 sm:grid-cols-[1fr_1fr_7rem_auto]">
      <select
        className={selectClass}
        value={row.productId}
        aria-label={t('inventory.transferProduct')}
        onChange={(e) => onChange({ ...row, productId: e.target.value, variantId: '' })}
      >
        <option value="" disabled>
          {t('inventory.chooseProduct')}
        </option>
        {products
          .filter((p) => p.trackStock)
          .map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
              {p.sku ? ` (${p.sku})` : ''}
            </option>
          ))}
      </select>
      <select
        className={selectClass}
        value={row.variantId}
        aria-label={t('inventory.transferVariant')}
        disabled={!row.productId || variantList.length === 0}
        onChange={(e) => onChange({ ...row, variantId: e.target.value })}
      >
        <option value="">
          {variants.isLoading
            ? t('inventory.loadingVariants')
            : variantList.length === 0
              ? t('inventory.noVariants')
              : t('inventory.baseProduct')}
        </option>
        {variantList.map((v) => (
          <option key={v.id} value={v.id}>
            {[v.name, v.size, v.color].filter(Boolean).join(' · ')}
          </option>
        ))}
      </select>
      <Input
        value={row.quantity}
        onChange={(e) => onChange({ ...row, quantity: e.target.value })}
        type="number"
        min={1}
        step={1}
        aria-label={t('inventory.transferQuantity')}
        placeholder={t('inventory.qty')}
      />
      {onRemove ? (
        <Button type="button" variant="ghost" size="sm" onClick={onRemove}>
          {t('inventory.remove')}
        </Button>
      ) : (
        <span />
      )}
    </div>
  );
}

function transferSideLabel(
  transfer: StockTransfer,
  side: 'from' | 'to',
  branches: { id: string; name: string }[],
  warehouses: { id: string; name: string }[],
  unknownLabel: string,
): string {
  const nested = side === 'from' ? transfer.from : transfer.to;
  const flatName = side === 'from' ? transfer.fromName : transfer.toName;
  const flatType = side === 'from' ? transfer.fromType : transfer.toType;
  const flatId = side === 'from' ? transfer.fromId : transfer.toId;
  if (nested?.name) return nested.name;
  if (flatName) return flatName;
  const type = (nested?.type ?? flatType ?? '').toLowerCase();
  const id = nested?.id ?? flatId;
  const found =
    type === 'warehouse'
      ? warehouses.find((w) => w.id === id)?.name
      : branches.find((b) => b.id === id)?.name;
  return found ?? (type ? `${type} ${id ?? ''}`.trim() : unknownLabel);
}

function MovementRow({ movement: m }: { movement: StockMovement }) {
  const { t } = useLang();
  // Display-only labels; movement type values from the API stay unchanged.
  const typeLabel =
    m.type === 'STOCK_IN'
      ? t('inventory.movementStockIn')
      : m.type === 'STOCK_OUT'
        ? t('inventory.movementStockOut')
        : m.type === 'ADJUSTMENT'
          ? t('inventory.movementAdjustment')
          : m.type === 'OPENING'
            ? t('inventory.movementOpening')
            : m.type === 'SALE'
              ? t('inventory.movementSale')
              : m.type === 'RETURN'
                ? t('inventory.movementReturn')
                : m.type === 'TRANSFER_IN'
                  ? t('inventory.movementTransferIn')
                  : m.type === 'TRANSFER_OUT'
                    ? t('inventory.movementTransferOut')
                    : m.type;
  const delta = m.quantityDelta ?? m.quantity ?? 0;
  const productName = m.productName ?? m.name ?? m.product?.name ?? m.productId ?? '—';
  const variantName = m.variantName ?? m.variant?.name;
  const location = m.branch?.name ?? m.warehouse?.name;
  return (
    <tr className="border-b last:border-0">
      <td className="whitespace-nowrap py-3 pr-3 text-muted-foreground">
        {new Date(m.createdAt).toLocaleString('en-GB', { timeZone: 'Asia/Dhaka' })}
        {location ? <span className="block text-xs">{location}</span> : null}
      </td>
      <td className="py-3 pr-3">
        <span className="block font-medium">{productName}</span>
        {variantName && <span className="block text-xs text-muted-foreground">{variantName}</span>}
      </td>
      <td className="py-3 pr-3">
        <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium">{typeLabel}</span>
      </td>
      <td
        className={`py-3 pr-3 text-right font-semibold ${
          delta < 0 ? 'text-destructive' : delta > 0 ? 'text-primary' : ''
        }`}
      >
        {delta > 0 ? `+${delta}` : delta}
      </td>
      <td className="py-3 pr-3 text-right text-muted-foreground">{m.balanceAfter ?? '—'}</td>
      <td className="py-3 text-muted-foreground">{m.reason ?? m.note ?? '—'}</td>
    </tr>
  );
}
