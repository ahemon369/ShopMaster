'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ClipboardList, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState, type FormEvent } from 'react';
import { AppShell } from '@/components/app-shell';
import { taka } from '@/components/receipt';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type Product } from '@/lib/api';
import { useLang } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { useSessionStore } from '@/stores/session';
import { formatDhakaDate } from '../../../lib/datetime';

const selectClass =
  'flex h-10 rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

interface Line {
  productId: string;
  productName: string;
  variantId?: string;
  variantName?: string;
  quantity: string;
  unitCost: string;
  discountPercent: string;
}

const STATUSES = ['DRAFT', 'ORDERED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED'];

export default function PurchasesPage() {
  const { t, lang } = useLang();
  const statusLabel = (status: string) =>
    status === 'DRAFT'
      ? t('purchases.statusDraft')
      : status === 'ORDERED'
        ? t('purchases.statusOrdered')
        : status === 'PARTIALLY_RECEIVED'
          ? t('purchases.statusPartiallyReceived')
          : status === 'RECEIVED'
            ? t('purchases.statusReceived')
            : status === 'CANCELLED'
              ? t('purchases.statusCancelled')
              : status.replaceAll('_', ' ');
  const ready = useProtected();
  const router = useRouter();
  const queryClient = useQueryClient();
  const shellBranchId = useSessionStore((s) => s.branchId);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Filters + report range
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [supplierFilter, setSupplierFilter] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  // Create form
  const [supplierId, setSupplierId] = useState('');
  const [newSupplierName, setNewSupplierName] = useState('');
  const [destination, setDestination] = useState(''); // branch:<id> | warehouse:<id>
  const [productSearch, setProductSearch] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [discountPercent, setDiscountPercent] = useState('');
  const [taxRatePercent, setTaxRatePercent] = useState('');
  const [supplierInvoiceNo, setSupplierInvoiceNo] = useState('');
  const [expectedDate, setExpectedDate] = useState('');
  const [updateCostPrice, setUpdateCostPrice] = useState(false);
  const [showCreate, setShowCreate] = useState(false);

  const suppliers = useQuery({
    queryKey: ['suppliers', 'all'],
    queryFn: () => api.suppliers(),
    enabled: ready,
  });
  const branches = useQuery({
    queryKey: ['branches'],
    queryFn: () => api.branches(),
    enabled: ready,
  });
  const warehouses = useQuery({
    queryKey: ['warehouses'],
    queryFn: () => api.warehouses(),
    enabled: ready,
  });
  const products = useQuery({
    queryKey: ['products', 'purchase-search', productSearch],
    queryFn: () => api.products({ search: productSearch || undefined }),
    enabled: ready && showCreate,
  });
  const purchases = useQuery({
    queryKey: ['purchases', search, status, supplierFilter, from, to],
    queryFn: () =>
      api.purchases({
        search: search || undefined,
        status: status || undefined,
        supplierId: supplierFilter || undefined,
        from: from || undefined,
        to: to || undefined,
      }),
    enabled: ready,
  });
  const report = useQuery({
    queryKey: ['purchase-report', from, to],
    queryFn: () => api.purchaseReport({ from: from || undefined, to: to || undefined }),
    enabled: ready,
  });

  const invalidate = () => {
    for (const key of [
      ['purchases'],
      ['purchase-report'],
      ['suppliers'],
      ['dashboard'],
      ['inventory'],
    ]) {
      queryClient.invalidateQueries({ queryKey: key });
    }
  };
  const fail = (err: Error) => setError(err.message);

  const totals = useMemo(() => {
    let subtotal = 0;
    let lineDiscount = 0;
    for (const line of lines) {
      const gross = (Number(line.quantity) || 0) * (Number(line.unitCost) || 0);
      subtotal += gross;
      lineDiscount += (gross * (Number(line.discountPercent) || 0)) / 100;
    }
    const invoiceDiscount = ((subtotal - lineDiscount) * (Number(discountPercent) || 0)) / 100;
    const taxable = subtotal - lineDiscount - invoiceDiscount;
    const tax = (taxable * (Number(taxRatePercent) || 0)) / 100;
    return {
      subtotal,
      discount: lineDiscount + invoiceDiscount,
      tax,
      total: taxable + tax,
    };
  }, [lines, discountPercent, taxRatePercent]);

  function addLine(
    product: Product,
    variantId?: string,
    variantName?: string,
    costPoisha?: number,
  ) {
    setLines((prev) => [
      ...prev,
      {
        productId: product.id,
        productName: product.name,
        variantId,
        variantName,
        quantity: '1',
        unitCost: String(((costPoisha ?? product.costPricePoisha) / 100).toFixed(2)),
        discountPercent: '',
      },
    ]);
    setProductSearch('');
  }

  const create = useMutation({
    mutationFn: async (mode: 'DRAFT' | 'ORDERED' | 'RECEIVE') => {
      let effectiveSupplierId = supplierId;
      if (!effectiveSupplierId && newSupplierName.trim()) {
        const created = await api.createSupplier({ name: newSupplierName.trim() });
        effectiveSupplierId = created.id;
      }
      if (!effectiveSupplierId) throw new Error(t('purchases.selectSupplierError'));
      const dest =
        destination ||
        (shellBranchId
          ? `branch:${shellBranchId}`
          : branches.data?.[0]
            ? `branch:${branches.data[0].id}`
            : '');
      if (!dest) throw new Error(t('purchases.selectDestinationError'));
      const [kind, id] = dest.split(':');
      return api.createPurchase({
        supplierId: effectiveSupplierId,
        branchId: kind === 'branch' ? id : undefined,
        warehouseId: kind === 'warehouse' ? id : undefined,
        items: lines.map((l) => ({
          productId: l.productId,
          variantId: l.variantId,
          quantity: Number(l.quantity),
          unitCost: Number(l.unitCost),
          discountPercent: l.discountPercent ? Number(l.discountPercent) : undefined,
        })),
        status: mode === 'DRAFT' ? 'DRAFT' : 'ORDERED',
        receiveImmediately: mode === 'RECEIVE',
        updateCostPrice,
        discountPercent: discountPercent ? Number(discountPercent) : undefined,
        taxRatePercent: taxRatePercent ? Number(taxRatePercent) : undefined,
        supplierInvoiceNo: supplierInvoiceNo.trim() || undefined,
        expectedDate: expectedDate || undefined,
      });
    },
    onSuccess: (purchase) => {
      setError(null);
      setNotice(
        `${t('purchases.purchaseWord')} ${purchase.purchaseNo} ${t('purchases.createdWord')} (${statusLabel(purchase.status)}).`,
      );
      setLines([]);
      setShowCreate(false);
      invalidate();
      router.push(`/app/purchases/${purchase.id}`);
    },
    onError: fail,
  });

  const summary = report.data?.summary;
  const cards = summary
    ? [
        { label: t('purchases.cardPurchased'), value: taka(summary.purchasedValue) },
        { label: t('purchases.cardPaidSuppliers'), value: taka(summary.paidAmount) },
        { label: t('purchases.cardReturns'), value: taka(summary.returnsValue) },
        { label: t('purchases.cardTotalPayableDue'), value: taka(summary.totalPayable) },
        { label: t('purchases.cardAdvanceSuppliers'), value: taka(summary.totalAdvance) },
        { label: t('purchases.cardOrdersInRange'), value: String(summary.orders) },
      ]
    : [];

  return (
    <AppShell>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <ClipboardList className="h-5 w-5" aria-hidden /> {t('nav.purchases')}
          </h1>
          <Button className="ml-auto" onClick={() => setShowCreate((v) => !v)}>
            <Plus className="mr-1 h-4 w-4" aria-hidden /> {t('purchases.newPurchase')}
          </Button>
        </div>
        {error ? (
          <p
            role="alert"
            className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {error}
          </p>
        ) : null}
        {notice ? (
          <p className="rounded-lg border border-primary/40 bg-primary/10 px-3 py-2 text-sm">
            {notice}
          </p>
        ) : null}

        {/* Report summary */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1">
              <Label htmlFor="report-from">{t('purchases.from')}</Label>
              <Input
                id="report-from"
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="report-to">{t('purchases.to')}</Label>
              <Input
                id="report-to"
                type="date"
                value={to}
                onChange={(e) => setTo(e.target.value)}
              />
            </div>
            <p className="pb-2 text-xs text-muted-foreground">
              {t('purchases.reportRangeNote')}
            </p>
          </div>
          {report.isLoading || !report.data ? (
            <p className="text-sm text-muted-foreground">{t('purchases.loadingReport')}</p>
          ) : report.isError ? (
            <p className="text-sm text-destructive">
              {t('purchases.couldNotLoadReport')}{' '}
              <button type="button" className="underline" onClick={() => report.refetch()}>
                {t('purchases.retry')}
              </button>
            </p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
                {cards.map((card) => (
                  <div key={card.label} className="rounded-xl border bg-card p-3">
                    <p className="text-xs text-muted-foreground">{card.label}</p>
                    <p className="mt-1 text-lg font-semibold">{card.value}</p>
                  </div>
                ))}
              </div>
              <div className="grid gap-3 lg:grid-cols-3">
                <div className="rounded-xl border bg-card p-4">
                  <h2 className="mb-2 text-sm font-medium">{t('purchases.topSuppliers')}</h2>
                  {report.data.bySupplier.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t('purchases.noPurchasesInRange')}</p>
                  ) : (
                    <ul className="divide-y text-sm">
                      {report.data.bySupplier.map((s) => (
                        <li key={s.supplierId} className="flex gap-2 py-2">
                          <span className="flex-1">{s.supplierName}</span>
                          <span>{taka(s.purchasedValue)}</span>
                          {Number(s.dueAmount) > 0 ? (
                            <span className="text-destructive">{t('purchases.dueLower')} {taka(s.dueAmount)}</span>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div className="rounded-xl border bg-card p-4">
                  <h2 className="mb-2 text-sm font-medium">{t('purchases.topPurchasedProducts')}</h2>
                  {report.data.byProduct.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t('purchases.nothingReceived')}</p>
                  ) : (
                    <ul className="divide-y text-sm">
                      {report.data.byProduct.map((p) => (
                        <li key={p.productId} className="flex gap-2 py-2">
                          <span className="flex-1">
                            {p.productName}{' '}
                            <span className="text-muted-foreground">× {p.quantity}</span>
                          </span>
                          <span>{taka(p.value)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div className="rounded-xl border bg-card p-4">
                  <h2 className="mb-2 text-sm font-medium">{t('purchases.payableAging')}</h2>
                  <ul className="divide-y text-sm">
                    {report.data.aging.map((b) => (
                      <li key={b.bucket} className="flex gap-2 py-2">
                        <span className="flex-1">{lang === 'bn' ? ({ current: 'চলতি (০ দিন)', '1-30': '১–৩০ দিন', '31-60': '৩১–৬০ দিন', '61-90': '৬১–৯০ দিন', '90+': '৯০+ দিন' } as Record<string,string>)[b.bucket] ?? b.label : b.label}</span>
                        <span className="text-muted-foreground">{b.count} {t('purchases.poSuffix')}</span>
                        <span className={Number(b.amount) > 0 ? 'font-medium' : ''}>
                          {taka(b.amount)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </>
          )}
        </section>

        {/* Create purchase */}
        {showCreate ? (
          <form
            className="space-y-3 rounded-xl border bg-card p-4"
            onSubmit={(e: FormEvent) => e.preventDefault()}
          >
            <h2 className="text-sm font-medium">{t('purchases.createHeading')}</h2>
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-52 flex-1 space-y-1">
                <Label htmlFor="po-supplier">{t('purchases.supplier')}</Label>
                <select
                  id="po-supplier"
                  value={supplierId}
                  onChange={(e) => setSupplierId(e.target.value)}
                  className={`${selectClass} w-full`}
                  disabled={suppliers.isLoading || suppliers.isError}
                >
                  <option value="">
                    {suppliers.isLoading
                      ? t('suppliers.loadingSuppliers')
                      : t('purchases.selectSupplier')}
                  </option>
                  {(suppliers.data?.items ?? [])
                    .filter((s) => s.isActive)
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                        {Number(s.dueAmount) > 0 ? ` (${t('purchases.dueLower')} ${taka(s.dueAmount)})` : ''}
                      </option>
                    ))}
                </select>
              </div>
              <div className="min-w-44 flex-1 space-y-1">
                <Label htmlFor="po-new-supplier">{t('purchases.orNewSupplier')}</Label>
                <Input
                  id="po-new-supplier"
                  value={newSupplierName}
                  placeholder={t('purchases.quickCreateName')}
                  onChange={(e) => setNewSupplierName(e.target.value)}
                />
              </div>
              <div className="min-w-52 flex-1 space-y-1">
                <Label htmlFor="po-destination">{t('purchases.receiveInto')}</Label>
                <select
                  id="po-destination"
                  value={destination}
                  onChange={(e) => setDestination(e.target.value)}
                  className={`${selectClass} w-full`}
                >
                  <option value="">{t('purchases.defaultBranch')}</option>
                  {(branches.data ?? []).map((b) => (
                    <option key={b.id} value={`branch:${b.id}`}>
                      {t('purchases.branchPrefix')} {b.name}
                    </option>
                  ))}
                  {(warehouses.data ?? []).map((w) => (
                    <option key={w.id} value={`warehouse:${w.id}`}>
                      {t('purchases.warehousePrefix')} {w.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="po-invoice-no">{t('purchases.supplierInvoiceNo')}</Label>
                <Input
                  id="po-invoice-no"
                  value={supplierInvoiceNo}
                  onChange={(e) => setSupplierInvoiceNo(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="po-expected">{t('purchases.expectedDate')}</Label>
                <Input
                  id="po-expected"
                  type="date"
                  value={expectedDate}
                  onChange={(e) => setExpectedDate(e.target.value)}
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="po-product-search">{t('purchases.addProducts')}</Label>
              <Input
                id="po-product-search"
                value={productSearch}
                placeholder={t('purchases.productSearchPh')}
                onChange={(e) => setProductSearch(e.target.value)}
              />
              {productSearch ? (
                <ul className="max-h-56 divide-y overflow-y-auto rounded-lg border text-sm">
                  {(products.data?.items ?? []).length === 0 ? (
                    <li className="px-3 py-2 text-muted-foreground">{t('purchases.noProductsMatch')}</li>
                  ) : (
                    (products.data?.items ?? []).slice(0, 20).map((p) => (
                      <li key={p.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                        <span className="min-w-48 flex-1">
                          {p.name}
                          <span className="block text-xs text-muted-foreground">
                            {p.sku ?? ''} · {t('purchases.costLower')} {taka(p.costPricePoisha / 100)}
                          </span>
                        </span>
                        <Button size="sm" variant="outline" onClick={() => addLine(p)}>
                          {t('purchases.add')}
                        </Button>
                      </li>
                    ))
                  )}
                </ul>
              ) : null}
            </div>

            {lines.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-xs text-muted-foreground">
                      <th className="py-2 pr-2">{t('common.product')}</th>
                      <th className="py-2 pr-2">{t('purchases.qty')}</th>
                      <th className="py-2 pr-2">{t('purchases.unitCostTaka')}</th>
                      <th className="py-2 pr-2">{t('purchases.discountPercent')}</th>
                      <th className="py-2 pr-2 text-right">{t('purchases.lineTotal')}</th>
                      <th className="py-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((line, index) => {
                      const gross = (Number(line.quantity) || 0) * (Number(line.unitCost) || 0);
                      const net = gross - (gross * (Number(line.discountPercent) || 0)) / 100;
                      const set = (patch: Partial<Line>) =>
                        setLines((prev) =>
                          prev.map((l, i) => (i === index ? { ...l, ...patch } : l)),
                        );
                      return (
                        <tr key={`${line.productId}-${index}`} className="border-b">
                          <td className="py-2 pr-2">
                            {line.productName}
                            {line.variantName ? ` (${line.variantName})` : ''}
                          </td>
                          <td className="py-2 pr-2">
                            <Input
                              value={line.quantity}
                              inputMode="numeric"
                              className="h-9 w-20"
                              aria-label={t('purchases.quantityAria')}
                              onChange={(e) => set({ quantity: e.target.value })}
                            />
                          </td>
                          <td className="py-2 pr-2">
                            <Input
                              value={line.unitCost}
                              inputMode="decimal"
                              className="h-9 w-28"
                              aria-label={t('purchases.unitCostAria')}
                              onChange={(e) => set({ unitCost: e.target.value })}
                            />
                          </td>
                          <td className="py-2 pr-2">
                            <Input
                              value={line.discountPercent}
                              inputMode="decimal"
                              className="h-9 w-20"
                              aria-label={t('purchases.lineDiscountPercentAria')}
                              onChange={(e) => set({ discountPercent: e.target.value })}
                            />
                          </td>
                          <td className="py-2 pr-2 text-right font-medium">{taka(net)}</td>
                          <td className="py-2">
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={t('purchases.removeLineAria')}
                              onClick={() => setLines((prev) => prev.filter((_, i) => i !== index))}
                            >
                              <Trash2 className="h-4 w-4" aria-hidden />
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                {t('purchases.addAtLeastOne')}
              </p>
            )}

            <div className="flex flex-wrap items-end gap-3">
              <div className="space-y-1">
                <Label htmlFor="po-discount">{t('purchases.invoiceDiscountPercent')}</Label>
                <Input
                  id="po-discount"
                  value={discountPercent}
                  inputMode="decimal"
                  className="w-28"
                  onChange={(e) => setDiscountPercent(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="po-tax">{t('purchases.vatPercent')}</Label>
                <Input
                  id="po-tax"
                  value={taxRatePercent}
                  inputMode="decimal"
                  placeholder={t('purchases.settingsDefault')}
                  className="w-32"
                  onChange={(e) => setTaxRatePercent(e.target.value)}
                />
              </div>
              <label className="flex items-center gap-2 pb-2 text-sm">
                <input
                  type="checkbox"
                  checked={updateCostPrice}
                  onChange={(e) => setUpdateCostPrice(e.target.checked)}
                />
                {t('purchases.updateCostPrice')}
              </label>
              <div className="ml-auto text-right text-sm">
                <p className="text-muted-foreground">
                  {t('purchases.subtotal')} {taka(totals.subtotal)} · {t('purchases.discount')} −{taka(totals.discount)} · {t('purchases.vat')}{' '}
                  {taka(totals.tax)}
                </p>
                <p className="text-base font-semibold">{t('purchases.total')} {taka(totals.total)}</p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={create.isPending || lines.length === 0}
                onClick={() => create.mutate('DRAFT')}
              >
                {t('purchases.saveDraft')}
              </Button>
              <Button
                variant="outline"
                disabled={create.isPending || lines.length === 0}
                onClick={() => create.mutate('ORDERED')}
              >
                {t('purchases.createOrder')}
              </Button>
              <Button
                disabled={create.isPending || lines.length === 0}
                onClick={() => create.mutate('RECEIVE')}
              >
                {t('purchases.createReceiveNow')}
              </Button>
            </div>
          </form>
        ) : null}

        {/* History */}
        <div className="flex flex-wrap gap-2">
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('purchases.searchPh')}
            className="max-w-sm"
            aria-label={t('purchases.searchAria')}
          />
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className={selectClass}
            aria-label={t('purchases.statusFilterAria')}
          >
            <option value="">{t('sales.allStatuses')}</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {statusLabel(s)}
              </option>
            ))}
          </select>
          <select
            value={supplierFilter}
            onChange={(e) => setSupplierFilter(e.target.value)}
            className={selectClass}
            aria-label={t('purchases.supplierFilterAria')}
            disabled={suppliers.isLoading || suppliers.isError}
          >
            <option value="">
              {suppliers.isLoading ? t('suppliers.loadingSuppliers') : t('purchases.allSuppliers')}
            </option>
            {(suppliers.data?.items ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          {suppliers.isError && (
            <p className="self-center text-sm text-destructive">
              {(suppliers.error as Error).message}{' '}
              <button type="button" className="underline" onClick={() => suppliers.refetch()}>
                {t('purchases.retry')}
              </button>
            </p>
          )}
        </div>

        <section className="rounded-xl border bg-card p-4">
          {purchases.isLoading ? (
            <p className="text-sm text-muted-foreground">{t('purchases.loadingPurchases')}</p>
          ) : purchases.isError ? (
            <p className="text-sm text-destructive">
              {t('purchases.couldNotLoadPurchases')}{' '}
              <button type="button" className="underline" onClick={() => purchases.refetch()}>
                {t('purchases.retry')}
              </button>
            </p>
          ) : !purchases.data || purchases.data.items.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {t('purchases.noPurchasesYet')}
            </p>
          ) : (
            <>
              <p className="mb-2 text-xs text-muted-foreground">
                {purchases.data.total} {t('purchases.purchaseCountSuffix')} · {t('purchases.orderedLower')} {taka(purchases.data.sums.totalAmount)}{' '}
                · {t('purchases.receivedLower')} {taka(purchases.data.sums.recognisedValue)} · {t('purchases.dueLower')}{' '}
                {taka(purchases.data.sums.dueAmount)}
              </p>
              <ul className="divide-y">
                {purchases.data.items.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
                    <span className="min-w-56 flex-1">
                      <Link
                        href={`/app/purchases/${p.id}`}
                        className="font-medium underline-offset-2 hover:underline"
                      >
                        {p.purchaseNo}
                      </Link>
                      <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-xs">
                        {statusLabel(p.status)}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {p.supplier?.name ?? t('purchases.noSupplier')} ·{' '}
                        {p.branch?.name ?? p.warehouse?.name ?? ''} ·{' '}
                        {formatDhakaDate(p.purchasedAt)} · {p._count?.items ?? 0}{' '}
                        {t('purchases.itemCountSuffix')}
                      </span>
                    </span>
                    <span className="text-right">
                      <span className="block font-medium">{taka(p.totalAmount)}</span>
                      <span className="block text-xs text-muted-foreground">
                        {t('purchases.receivedLower')} {taka(p.recognisedValue)} · {t('purchases.paidLower')} {taka(p.paidAmount)}
                        {Number(p.dueAmount) > 0 ? (
                          <span className="font-medium text-destructive">
                            {' '}
                            · {t('purchases.dueLower')} {taka(p.dueAmount)}
                          </span>
                        ) : null}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      </div>
    </AppShell>
  );
}
