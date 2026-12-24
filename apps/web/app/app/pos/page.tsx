'use client';

import { formatBDT } from '@shopmaster/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Minus, Plus, Search, ShoppingCart, Trash2, UserPlus, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { ReceiptModal, taka } from '@/components/receipt';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type Customer, type PosProduct, type SaleDetail } from '@/lib/api';
import { useProtected } from '@/lib/use-protected';
import { useSessionStore } from '@/stores/session';

interface CartLine {
  key: string;
  productId: string;
  variantId?: string;
  name: string;
  unitShortCode: string;
  retailPoisha: number;
  /** Falls back to retail when the product/variant has no wholesale price. */
  wholesalePoisha: number;
  imageUrl?: string | null;
  stockQuantity: number | null;
  trackStock: boolean;
  /** Display quantity: decimal kg/litre for weight products, integer otherwise. */
  quantity: number;
  discountPercent: string;
  sellByWeight?: boolean;
  displayUnit?: string;
  baseUnit?: string;
  trackSerial?: boolean;
  serialNos?: string;
  nearestExpiry?: string | null;
  nearestBatchNo?: string | null;
  genericName?: string | null;
}

const baseFactor = (displayUnit?: string) =>
  displayUnit === 'kg' || displayUnit === 'litre' || displayUnit === 'liter' || displayUnit === 'l'
    ? 1000
    : displayUnit === 'dozen'
      ? 12
      : 1;
const stockLabel = (line: {
  stockQuantity: number | null;
  sellByWeight?: boolean;
  displayUnit?: string;
  baseUnit?: string;
}) =>
  line.sellByWeight && line.stockQuantity !== null
    ? `${(line.stockQuantity / baseFactor(line.displayUnit)).toFixed(3).replace(/\.?0+$/, '')} ${line.displayUnit ?? ''} (${line.stockQuantity} ${line.baseUnit ?? ''})`
    : `${line.stockQuantity ?? 0}`;

const METHODS = [
  { key: 'CASH', label: 'Cash' },
  { key: 'BKASH', label: 'bKash' },
  { key: 'NAGAD', label: 'Nagad' },
  { key: 'CARD', label: 'Card' },
  { key: 'BANK', label: 'Bank transfer' },
] as const;

const toPoisha = (value: string): number => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
};
const pct = (base: number, percent: number) => Math.round((base * percent) / 100);

/** Wholesale may arrive as poisha and/or a taka string; 0/missing = use retail. */
function wholesaleOrRetail(
  wholesalePoisha: number | null | undefined,
  wholesaleTaka: string | null | undefined,
  retailPoisha: number,
): number {
  if (wholesalePoisha && wholesalePoisha > 0) return wholesalePoisha;
  const fromTaka = wholesaleTaka ? Math.round(Number(wholesaleTaka) * 100) : 0;
  return fromTaka > 0 ? fromTaka : retailPoisha;
}

export default function PosPage() {
  const ready = useProtected();
  const queryClient = useQueryClient();
  const shellBranchId = useSessionStore((s) => s.branchId);
  const setBranch = useSessionStore((s) => s.setBranch);
  const [branchId, setBranchId] = useState<string>('');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [highlight, setHighlight] = useState(0);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [priceType, setPriceType] = useState<'RETAIL' | 'WHOLESALE'>('RETAIL');
  const [invoiceDiscount, setInvoiceDiscount] = useState('');
  const [taxRate, setTaxRate] = useState<string>('');
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [customerSearch, setCustomerSearch] = useState('');
  const [newCustomerName, setNewCustomerName] = useState('');
  const [newCustomerPhone, setNewCustomerPhone] = useState('');
  const [showNewCustomer, setShowNewCustomer] = useState(false);
  const [payments, setPayments] = useState<Record<string, string>>({ CASH: '' });
  const [references, setReferences] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<SaleDetail | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const idempotencyRef = useRef<string | null>(null);

  const me = useQuery({ queryKey: ['me'], queryFn: api.me, enabled: ready });
  const business = useQuery({
    queryKey: ['businesses', 'current'],
    queryFn: api.currentBusiness,
    enabled: ready,
  });

  // POS needs one concrete branch: shell selection, else main branch.
  useEffect(() => {
    if (!me.data) return;
    const branches = me.data.branches;
    const chosen =
      branches.find((b) => b.id === shellBranchId) ?? branches.find((b) => b.isMain) ?? branches[0];
    if (chosen && chosen.id !== branchId) {
      setBranchId(chosen.id);
      if (!shellBranchId) setBranch(chosen.id);
    }
  }, [me.data, shellBranchId]);

  useEffect(() => {
    if (business.data && taxRate === '') {
      setTaxRate(String(business.data.settings.taxRatePercent));
    }
  }, [business.data, taxRate]);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 200);
    return () => clearTimeout(t);
  }, [search]);

  const results = useQuery({
    queryKey: ['pos-products', branchId, debouncedSearch],
    queryFn: () => api.posProducts(branchId, debouncedSearch || undefined),
    enabled: ready && !!branchId,
  });
  const items = useMemo(() => results.data?.items ?? [], [results.data]);
  useEffect(() => setHighlight(0), [debouncedSearch, branchId]);

  const customerResults = useQuery({
    queryKey: ['customers', customerSearch],
    queryFn: () => api.customers(customerSearch || undefined),
    enabled: ready && customerSearch.trim().length >= 2 && !customer,
  });

  const unitPrice = (line: CartLine) =>
    priceType === 'WHOLESALE' ? line.wholesalePoisha : line.retailPoisha;

  const totals = useMemo(() => {
    const price = (l: CartLine) => (priceType === 'WHOLESALE' ? l.wholesalePoisha : l.retailPoisha);
    const subtotal = cart.reduce((s, l) => s + Math.round(price(l) * l.quantity), 0);
    const lineDiscount = cart.reduce(
      (s, l) => s + pct(Math.round(price(l) * l.quantity), Number(l.discountPercent) || 0),
      0,
    );
    const invoiceDisc = Math.min(toPoisha(invoiceDiscount), subtotal - lineDiscount);
    const discount = lineDiscount + invoiceDisc;
    const taxable = subtotal - discount;
    const tax = pct(taxable, Number(taxRate) || 0);
    const total = taxable + tax;
    const tendered = METHODS.reduce((s, m) => s + toPoisha(payments[m.key] ?? ''), 0);
    const paid = Math.min(tendered, total);
    return {
      subtotal,
      lineDiscount,
      invoiceDisc,
      discount,
      taxable,
      tax,
      total,
      tendered,
      paid,
      due: total - paid,
      change: tendered - paid,
    };
  }, [cart, invoiceDiscount, taxRate, payments, priceType]);

  function addToCart(product: PosProduct, variantId?: string) {
    const variant = product.variants.find((v) => v.variantId === variantId);
    const key = `${product.productId}:${variantId ?? ''}`;
    const retailPoisha = variant
      ? (variant.salePricePoisha ?? Math.round(Number(variant.salePrice) * 100))
      : product.salePricePoisha;
    const wholesalePoisha = variant
      ? wholesaleOrRetail(variant.wholesalePricePoisha, variant.wholesalePrice, retailPoisha)
      : wholesaleOrRetail(product.wholesalePricePoisha, product.wholesalePrice, retailPoisha);
    setCart((prev) => {
      const existing = prev.find((l) => l.key === key);
      if (existing) {
        return prev.map((l) => (l.key === key ? { ...l, quantity: +(l.quantity + (l.sellByWeight ? 0.25 : 1)).toFixed(3) } : l));
      }
      return [
        ...prev,
        {
          key,
          productId: product.productId,
          variantId,
          name: variant ? `${product.name} (${variant.name})` : product.name,
          unitShortCode: product.unitShortCode,
          retailPoisha,
          wholesalePoisha,
          imageUrl: product.imageUrl ?? product.images?.[0] ?? null,
          stockQuantity: product.stockQuantity,
          trackStock: product.trackStock,
          quantity: 1,
          discountPercent: '',
          sellByWeight: product.sellByWeight,
          displayUnit: product.displayUnitCode ?? undefined,
          baseUnit: product.baseUnitCode ?? undefined,
          trackSerial: product.trackSerial,
          serialNos: '',
          nearestExpiry: product.nearestExpiry,
          nearestBatchNo: product.nearestBatchNo,
          genericName: product.genericName,
        },
      ];
    });
    setSearch('');
    searchRef.current?.focus();
  }

  function onSearchKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlight((h) => Math.min(h + 1, Math.max(items.length - 1, 0)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlight((h) => Math.max(h - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      // Barcode scanners send the code + Enter: exact match wins.
      const exact = items.find((i) => i.exactMatch);
      const chosen = exact ?? items[highlight] ?? items[0];
      if (chosen) addToCart(chosen);
    } else if (e.key === 'Escape' && !search && cart.length > 0) {
      if (window.confirm('Clear the whole cart?')) clearCart();
    }
  }

  function clearCart() {
    setCart([]);
    setPriceType('RETAIL');
    setInvoiceDiscount('');
    setPayments({ CASH: '' });
    setReferences({});
    setCustomer(null);
    setCustomerSearch('');
    setError(null);
    idempotencyRef.current = null;
    searchRef.current?.focus();
  }

  const createCustomer = useMutation({
    mutationFn: () =>
      api.createCustomer({
        name: newCustomerName.trim(),
        phone: newCustomerPhone.trim() || undefined,
      }),
    onSuccess: (created) => {
      setCustomer(created);
      setShowNewCustomer(false);
      setNewCustomerName('');
      setNewCustomerPhone('');
      queryClient.invalidateQueries({ queryKey: ['customers'] });
    },
    onError: (err: Error) => setError(err.message),
  });

  const checkout = useMutation({
    mutationFn: () => {
      if (!idempotencyRef.current) {
        idempotencyRef.current =
          typeof crypto !== 'undefined' && 'randomUUID' in crypto
            ? crypto.randomUUID()
            : `pos-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      }
      const paymentEntries = METHODS.filter((m) => toPoisha(payments[m.key] ?? '') > 0).map(
        (m) => ({
          method: m.key,
          amount: toPoisha(payments[m.key] ?? '') / 100,
          reference: references[m.key]?.trim() || undefined,
        }),
      );
      if (totals.due > 0) {
        paymentEntries.push({
          method: 'CREDIT' as never,
          amount: totals.due / 100,
          reference: undefined,
        });
      }
      return api.createSale({
        branchId,
        customerId: customer?.id,
        items: cart.map((l) => ({
          productId: l.productId,
          variantId: l.variantId,
          ...(l.sellByWeight
            ? { quantityDecimal: l.quantity, displayUnit: l.displayUnit }
            : { quantity: l.quantity }),
          ...(l.trackSerial
            ? {
                serialNos: (l.serialNos ?? '')
                  .split(/[\n,]+/)
                  .map((x) => x.trim())
                  .filter(Boolean),
              }
            : {}),
          discountPercent: Number(l.discountPercent) || undefined,
          priceType,
        })),
        invoiceDiscountAmount:
          toPoisha(invoiceDiscount) > 0 ? toPoisha(invoiceDiscount) / 100 : undefined,
        taxRatePercent: taxRate === '' ? undefined : Number(taxRate),
        payments: paymentEntries,
        idempotencyKey: idempotencyRef.current,
      });
    },
    onSuccess: (sale) => {
      setReceipt(sale);
      clearCart();
      for (const key of [
        ['dashboard'],
        ['pos-products'],
        ['products'],
        ['inventory'],
        ['sales'],
        ['customers'],
        ['notifications'],
      ]) {
        queryClient.invalidateQueries({ queryKey: key });
      }
    },
    // Keep the same idempotency key on failure: a retry can never double-post.
    onError: (err: Error) => setError(err.message),
  });

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key === 'Enter' && cart.length > 0 && !checkout.isPending) {
        e.preventDefault();
        setError(null);
        checkout.mutate();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [cart.length, checkout]);

  useEffect(() => {
    searchRef.current?.focus();
  }, [ready, branchId]);

  const branchName = me.data?.branches.find((b) => b.id === branchId)?.name;

  return (
    <AppShell>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <ShoppingCart className="h-5 w-5" aria-hidden /> POS
          </h1>
          <span className="text-sm text-muted-foreground">
            Branch: <strong className="text-foreground">{branchName ?? '—'}</strong>
            {!shellBranchId && me.data && me.data.branches.length > 1
              ? ' (select a branch in the top bar to change)'
              : ''}
          </span>
          <span className="ml-auto hidden text-xs text-muted-foreground md:block">
            Scan/type + Enter to add · ↑↓ select · Ctrl+Enter complete sale · Esc clear cart
          </span>
        </div>

        {error ? (
          <p
            role="alert"
            className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {error}
          </p>
        ) : null}

        <div className="grid gap-4 xl:grid-cols-[1.2fr_1fr]">
          {/* ------------------------------------------------ search + cart */}
          <section className="space-y-3 rounded-xl border bg-card p-4">
            <div className="flex flex-wrap items-center gap-3">
              <div
                className="flex rounded-lg border p-0.5"
                role="group"
                aria-label="Price type for this sale"
              >
                {(['RETAIL', 'WHOLESALE'] as const).map((type) => (
                  <button
                    key={type}
                    type="button"
                    aria-pressed={priceType === type}
                    onClick={() => {
                      setPriceType(type);
                      searchRef.current?.focus();
                    }}
                    className={`rounded-md px-4 py-1.5 text-sm font-medium transition-colors ${
                      priceType === type
                        ? 'bg-primary text-primary-foreground'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {type === 'RETAIL' ? 'Retail' : 'Wholesale'}
                  </button>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                {priceType === 'WHOLESALE'
                  ? 'Wholesale prices apply to the whole cart (retail used where no wholesale price is set).'
                  : 'Retail prices apply to the whole cart.'}
              </p>
            </div>
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                ref={searchRef}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={onSearchKeyDown}
                placeholder="Search name / SKU / scan barcode…"
                className="h-11 pl-9 text-base"
                aria-label="Product search or barcode"
              />
            </div>
            {results.isLoading ? (
              <p className="text-sm text-muted-foreground">Loading products…</p>
            ) : results.isError ? (
              <p className="text-sm text-destructive">
                Could not load products.{' '}
                <button type="button" className="underline" onClick={() => results.refetch()}>
                  Retry
                </button>
              </p>
            ) : items.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No products match. Add products from Products &amp; stock first.
              </p>
            ) : (
              <ul
                className="max-h-64 divide-y overflow-y-auto rounded-lg border"
                aria-label="Search results"
              >
                {items.map((product, idx) => (
                  <li key={product.productId} className={idx === highlight ? 'bg-accent' : ''}>
                    <button
                      type="button"
                      className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-accent"
                      onClick={() => addToCart(product)}
                      onMouseEnter={() => setHighlight(idx)}
                    >
                      {(product.imageUrl || product.images?.[0]) && (
                        <img
                          src={product.imageUrl ?? product.images?.[0]}
                          alt=""
                          className="h-10 w-10 shrink-0 rounded-md border object-cover"
                        />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{product.name}</span>
                        <span className="block text-xs text-muted-foreground">
                          {product.sku ?? product.barcode ?? ''} · {product.unitShortCode}
                          {product.genericName ? ` · ${product.genericName}` : ''}
                          {product.trackStock
                            ? ` · stock ${stockLabel({ stockQuantity: product.stockQuantity, sellByWeight: product.sellByWeight, displayUnit: product.displayUnitCode ?? undefined, baseUnit: product.baseUnitCode ?? undefined })}`
                            : ' · no stock tracking'}
                          {product.sellByWeight ? ` · price per ${product.displayUnitCode ?? 'kg'}` : ''}
                          {product.trackSerial ? ' · serial required' : ''}
                          {product.nearestExpiry
                            ? ` · nearest expiry ${product.nearestExpiry.slice(0, 10)}${product.nearestBatchNo ? ` (${product.nearestBatchNo})` : ''}`
                            : ''}
                        </span>
                      </span>
                      <span className="font-semibold">
                        {formatBDT(
                          priceType === 'WHOLESALE'
                            ? wholesaleOrRetail(
                                product.wholesalePricePoisha,
                                product.wholesalePrice,
                                product.salePricePoisha,
                              )
                            : product.salePricePoisha,
                        )}
                      </span>
                    </button>
                    {product.variants.length > 0 ? (
                      <div className="flex flex-wrap gap-1 px-3 pb-2">
                        {product.variants.map((v) => (
                          <button
                            key={v.variantId}
                            type="button"
                            className="rounded-full border px-2 py-0.5 text-xs hover:bg-accent"
                            onClick={() => addToCart(product, v.variantId)}
                          >
                            {v.name} ·{' '}
                            {formatBDT(
                              priceType === 'WHOLESALE'
                                ? wholesaleOrRetail(
                                    v.wholesalePricePoisha,
                                    v.wholesalePrice,
                                    v.salePricePoisha ?? Math.round(Number(v.salePrice) * 100),
                                  )
                                : (v.salePricePoisha ?? Math.round(Number(v.salePrice) * 100)),
                            )}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}

            {cart.length === 0 ? (
              <p className="rounded-lg border border-dashed px-3 py-8 text-center text-sm text-muted-foreground">
                Cart is empty — scan a barcode or press Enter on a search result.
              </p>
            ) : (
              <ul className="divide-y" aria-label="Cart">
                {cart.map((line) => {
                  const overStock =
                    line.trackStock &&
                    line.stockQuantity !== null &&
                    line.quantity * (line.sellByWeight ? baseFactor(line.displayUnit) : 1) >
                      line.stockQuantity;
                  const gross = Math.round(unitPrice(line) * line.quantity);
                  const lineTotal = gross - pct(gross, Number(line.discountPercent) || 0);
                  const expirySoon =
                    line.nearestExpiry &&
                    new Date(line.nearestExpiry).getTime() - Date.now() < 30 * 86_400_000;
                  return (
                    <li key={line.key} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                      {line.imageUrl && (
                        <img
                          src={line.imageUrl}
                          alt=""
                          className="h-9 w-9 shrink-0 rounded-md border object-cover"
                        />
                      )}
                      <span className="min-w-40 flex-1">
                        <span className="block font-medium">{line.name}</span>
                        <span
                          className={`block text-xs ${overStock ? 'font-semibold text-destructive' : 'text-muted-foreground'}`}
                        >
                          {formatBDT(unitPrice(line))} /{' '}
                          {line.sellByWeight ? (line.displayUnit ?? 'kg') : line.unitShortCode}
                          {priceType === 'WHOLESALE' ? ' · wholesale' : ''}
                          {line.trackStock ? ` · stock ${stockLabel(line)}` : ''}
                          {overStock ? ' · exceeds stock!' : ''}
                          {line.genericName ? ` · ${line.genericName}` : ''}
                          {line.nearestExpiry
                            ? ` · expiry ${line.nearestExpiry.slice(0, 10)}${expirySoon ? ' — expiring soon!' : ''}`
                            : ''}
                        </span>
                      </span>
                      <span className="flex items-center gap-1">
                        <Button
                          size="icon"
                          variant="outline"
                          className="h-8 w-8"
                          aria-label="Decrease quantity"
                          onClick={() =>
                            setCart((prev) =>
                              prev.map((l) =>
                                l.key === line.key
                                  ? { ...l, quantity: Math.max(line.sellByWeight ? 0.001 : 1, +(l.quantity - (line.sellByWeight ? 0.25 : 1)).toFixed(3)) }
                                  : l,
                              ),
                            )
                          }
                        >
                          <Minus className="h-3.5 w-3.5" aria-hidden />
                        </Button>
                        <Input
                          value={line.quantity}
                          inputMode="decimal"
                          step={line.sellByWeight ? '0.001' : '1'}
                          aria-label={`Quantity for ${line.name}${line.sellByWeight ? ` in ${line.displayUnit ?? 'kg'}` : ''}`}
                          className="h-8 w-20 text-center"
                          onChange={(e) => {
                            const raw = Number(e.target.value);
                            const qty = line.sellByWeight
                              ? Math.max(0.001, Number.isFinite(raw) && raw > 0 ? raw : 0.001)
                              : Math.max(1, Math.floor(raw || 1));
                            setCart((prev) =>
                              prev.map((l) => (l.key === line.key ? { ...l, quantity: qty } : l)),
                            );
                          }}
                        />
                        <Button
                          size="icon"
                          variant="outline"
                          className="h-8 w-8"
                          aria-label="Increase quantity"
                          onClick={() =>
                            setCart((prev) =>
                              prev.map((l) =>
                                l.key === line.key ? { ...l, quantity: +(l.quantity + (l.sellByWeight ? 0.25 : 1)).toFixed(3) } : l,
                              ),
                            )
                          }
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden />
                        </Button>
                      </span>
                      <label className="flex items-center gap-1 text-xs text-muted-foreground">
                        Disc %
                        <Input
                          value={line.discountPercent}
                          inputMode="decimal"
                          aria-label={`Discount percent for ${line.name}`}
                          className="h-8 w-16"
                          placeholder="0"
                          onChange={(e) =>
                            setCart((prev) =>
                              prev.map((l) =>
                                l.key === line.key ? { ...l, discountPercent: e.target.value } : l,
                              ),
                            )
                          }
                        />
                      </label>
                      <span className="w-24 text-right font-semibold">{formatBDT(lineTotal)}</span>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-8 w-8"
                        aria-label={`Remove ${line.name}`}
                        onClick={() => setCart((prev) => prev.filter((l) => l.key !== line.key))}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </Button>
                      {line.trackSerial && (
                        <label className="flex w-full items-center gap-2 text-xs text-muted-foreground">
                          Serial / IMEI (one per unit, comma separated) *
                          <Input
                            value={line.serialNos ?? ''}
                            aria-label={`Serial numbers for ${line.name}`}
                            className="h-8 flex-1"
                            placeholder="356938035643809"
                            onChange={(e) =>
                              setCart((prev) =>
                                prev.map((l) =>
                                  l.key === line.key ? { ...l, serialNos: e.target.value } : l,
                                ),
                              )
                            }
                          />
                        </label>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* --------------------------------------------- customer + payment */}
          <section className="space-y-4 rounded-xl border bg-card p-4">
            <div className="space-y-2">
              <Label>Customer (required for due/baki)</Label>
              {customer ? (
                <div className="flex items-center gap-2 rounded-lg border px-3 py-2 text-sm">
                  <span className="flex-1">
                    <strong>{customer.name}</strong>
                    {customer.phone ? ` · ${customer.phone}` : ''} · balance{' '}
                    {taka(customer.currentBalance)}
                  </span>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-7 w-7"
                    aria-label="Clear customer"
                    onClick={() => setCustomer(null)}
                  >
                    <X className="h-4 w-4" aria-hidden />
                  </Button>
                </div>
              ) : (
                <>
                  <div className="flex gap-2">
                    <Input
                      value={customerSearch}
                      onChange={(e) => setCustomerSearch(e.target.value)}
                      placeholder="Search customer name / phone…"
                      aria-label="Customer search"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setShowNewCustomer((v) => !v)}
                    >
                      <UserPlus className="mr-1 h-4 w-4" aria-hidden /> New
                    </Button>
                  </div>
                  {customerResults.data && customerResults.data.items.length > 0 ? (
                    <ul className="divide-y rounded-lg border text-sm">
                      {customerResults.data.items.map((c) => (
                        <li key={c.id}>
                          <button
                            type="button"
                            className="flex w-full justify-between px-3 py-2 text-left hover:bg-accent"
                            onClick={() => {
                              setCustomer(c);
                              setCustomerSearch('');
                            }}
                          >
                            <span>
                              {c.name} {c.phone ? `· ${c.phone}` : ''}
                            </span>
                            <span className="text-muted-foreground">
                              due {taka(c.currentBalance)}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {showNewCustomer ? (
                    <div className="flex flex-wrap gap-2">
                      <Input
                        value={newCustomerName}
                        onChange={(e) => setNewCustomerName(e.target.value)}
                        placeholder="Customer name"
                        className="min-w-40 flex-1"
                        aria-label="New customer name"
                      />
                      <Input
                        value={newCustomerPhone}
                        onChange={(e) => setNewCustomerPhone(e.target.value)}
                        placeholder="Phone"
                        className="w-36"
                        aria-label="New customer phone"
                      />
                      <Button
                        type="button"
                        disabled={!newCustomerName.trim() || createCustomer.isPending}
                        onClick={() => createCustomer.mutate()}
                      >
                        Add customer
                      </Button>
                    </div>
                  ) : null}
                </>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label htmlFor="invoice-discount">Invoice discount (৳)</Label>
                <Input
                  id="invoice-discount"
                  value={invoiceDiscount}
                  inputMode="decimal"
                  placeholder="0"
                  onChange={(e) => setInvoiceDiscount(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="tax-rate">VAT / tax %</Label>
                <Input
                  id="tax-rate"
                  value={taxRate}
                  inputMode="decimal"
                  placeholder="0"
                  onChange={(e) => setTaxRate(e.target.value)}
                />
              </div>
            </div>

            <dl className="space-y-1 text-sm">
              <div className="flex justify-between">
                <dt>Subtotal</dt>
                <dd>{formatBDT(totals.subtotal)}</dd>
              </div>
              {totals.discount > 0 ? (
                <div className="flex justify-between">
                  <dt>Discount</dt>
                  <dd>-{formatBDT(totals.discount)}</dd>
                </div>
              ) : null}
              {totals.tax > 0 ? (
                <div className="flex justify-between">
                  <dt>VAT ({taxRate || 0}%)</dt>
                  <dd>{formatBDT(totals.tax)}</dd>
                </div>
              ) : null}
              <div className="flex justify-between border-t pt-2 text-lg font-bold">
                <dt>Total</dt>
                <dd>{formatBDT(totals.total)}</dd>
              </div>
            </dl>

            <div className="space-y-2">
              <Label>Payment (split / partial allowed)</Label>
              {METHODS.map((method) => (
                <div key={method.key} className="flex gap-2">
                  <span className="flex w-28 items-center text-sm">{method.label}</span>
                  <Input
                    value={payments[method.key] ?? ''}
                    inputMode="decimal"
                    placeholder="0"
                    aria-label={`${method.label} amount`}
                    className="w-32"
                    onChange={(e) =>
                      setPayments((prev) => ({ ...prev, [method.key]: e.target.value }))
                    }
                  />
                  {method.key !== 'CASH' ? (
                    <Input
                      value={references[method.key] ?? ''}
                      placeholder="Reference / TrxID"
                      aria-label={`${method.label} reference`}
                      className="flex-1"
                      onChange={(e) =>
                        setReferences((prev) => ({ ...prev, [method.key]: e.target.value }))
                      }
                    />
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="self-center"
                      disabled={totals.total === 0}
                      onClick={() =>
                        setPayments((prev) => ({
                          ...prev,
                          CASH: String(
                            (totals.total -
                              METHODS.filter((m) => m.key !== 'CASH').reduce(
                                (s, m) => s + toPoisha(prev[m.key] ?? ''),
                                0,
                              )) /
                              100,
                          ),
                        }))
                      }
                    >
                      Exact cash
                    </Button>
                  )}
                </div>
              ))}
              <dl className="space-y-1 pt-1 text-sm">
                <div className="flex justify-between">
                  <dt>Tendered</dt>
                  <dd>{formatBDT(totals.tendered)}</dd>
                </div>
                {totals.change > 0 ? (
                  <div className="flex justify-between font-semibold">
                    <dt>Change</dt>
                    <dd>{formatBDT(totals.change)}</dd>
                  </div>
                ) : null}
                {totals.due > 0 ? (
                  <div
                    className={`flex justify-between font-semibold ${customer ? '' : 'text-destructive'}`}
                  >
                    <dt>Due (baki){customer ? ` — ${customer.name}` : ' — select a customer!'}</dt>
                    <dd>{formatBDT(totals.due)}</dd>
                  </div>
                ) : null}
              </dl>
            </div>

            <div className="flex gap-2">
              <Button
                className="h-12 flex-1 text-base"
                disabled={
                  cart.length === 0 ||
                  !branchId ||
                  checkout.isPending ||
                  (totals.due > 0 && !customer)
                }
                onClick={() => {
                  setError(null);
                  checkout.mutate();
                }}
              >
                {checkout.isPending
                  ? 'Completing…'
                  : `Complete sale · ${formatBDT(totals.total)} (Ctrl+Enter)`}
              </Button>
              <Button
                variant="outline"
                className="h-12"
                disabled={cart.length === 0}
                onClick={() => {
                  if (window.confirm('Clear the whole cart?')) clearCart();
                }}
              >
                Clear
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              Card / bank / bKash / Nagad are recorded payments (no gateway charge yet). Server
              recomputes all prices, discounts, VAT and stock — preview above mirrors it.
            </p>
          </section>
        </div>
      </div>
      {receipt ? <ReceiptModal sale={receipt} onClose={() => setReceipt(null)} /> : null}
    </AppShell>
  );
}
