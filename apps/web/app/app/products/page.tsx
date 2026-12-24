'use client';

import { formatBDT, parseTakaToPoisha } from '@shopmaster/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, PackagePlus, Search } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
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
  unitId: z.string().min(1, 'Choose a unit'),
  costPrice: taka,
  salePrice: taka,
  reorderLevel: z.coerce.number().int().min(0),
  openingQuantity: z.coerce.number().int().min(0),
});

const selectClass =
  'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export default function ProductsPage() {
  const ready = useProtected();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [branchId, setBranchId] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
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
  const products = useQuery({
    queryKey: ['products', search, categoryFilter],
    queryFn: () =>
      api.products({ search: search || undefined, categoryId: categoryFilter || undefined }),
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

  const stockByProduct = useMemo(
    () => new Map((inventory.data?.items ?? []).map((i) => [i.productId, i])),
    [inventory.data],
  );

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
    onError: (err) => setFormError(err instanceof Error ? err.message : 'Could not create product'),
  });

  const adjustStock = useMutation({
    mutationFn: api.adjustStock,
    onSuccess: () => {
      setAdjusting(null);
      setAdjustDelta('');
      setAdjustReason('');
      invalidate();
    },
    onError: (err) => setFormError(err instanceof Error ? err.message : 'Adjustment failed'),
  });

  const archiveProduct = useMutation({
    mutationFn: api.archiveProduct,
    onSuccess: invalidate,
    onError: (err) => setFormError(err instanceof Error ? err.message : 'Archive failed'),
  });

  function onCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const parsed = productSchema.safeParse({
      name: form.get('name'),
      sku: form.get('sku') || undefined,
      barcode: form.get('barcode') || undefined,
      categoryId: form.get('categoryId') || undefined,
      unitId: form.get('unitId'),
      costPrice: form.get('costPrice') ?? '',
      salePrice: form.get('salePrice') ?? '',
      reorderLevel: form.get('reorderLevel') || 0,
      openingQuantity: form.get('openingQuantity') || 0,
    });
    if (!parsed.success) {
      setFormError(parsed.error.issues[0]?.message ?? 'Check the form');
      return;
    }
    const v = parsed.data;
    createProduct.mutate(
      {
        name: v.name,
        sku: v.sku,
        barcode: v.barcode,
        categoryId: v.categoryId,
        unitId: v.unitId,
        costPricePoisha: v.costPrice ? parseTakaToPoisha(v.costPrice) : 0,
        salePricePoisha: v.salePrice ? parseTakaToPoisha(v.salePrice) : 0,
        reorderLevel: v.reorderLevel,
        ...(v.openingQuantity > 0
          ? { branchId: selectedBranch, openingQuantity: v.openingQuantity }
          : {}),
      },
      { onSuccess: () => event.currentTarget.reset() },
    );
  }

  if (!ready) {
    return (
      <main className="flex min-h-screen items-center justify-center text-sm text-muted-foreground">
        Loading products…
      </main>
    );
  }

  return (
    <div className="min-h-screen">
      <header className="border-b">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between px-4 sm:px-6">
          <div className="flex items-center gap-3">
            <Button variant="ghost" size="sm" asChild>
              <Link href="/app">
                <ArrowLeft className="mr-1 h-4 w-4" aria-hidden /> Overview
              </Link>
            </Button>
            <h1 className="text-lg font-semibold">Products &amp; stock</h1>
          </div>
          <Link
            href="/app/categories"
            className="text-sm text-muted-foreground hover:text-foreground"
          >
            Categories
          </Link>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl space-y-6 px-4 py-8 sm:px-6">
        {formError && (
          <p className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            {formError}
          </p>
        )}

        <section className="rounded-lg border bg-card p-5">
          <h2 className="flex items-center gap-2 font-semibold">
            <PackagePlus className="h-4 w-4" aria-hidden /> Add product
          </h2>
          <form onSubmit={onCreate} className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="name">Name *</Label>
              <Input id="name" name="name" placeholder="Miniket Rice 5kg" required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sku">SKU</Label>
              <Input id="sku" name="sku" placeholder="RICE-5KG" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="barcode">Barcode</Label>
              <Input id="barcode" name="barcode" placeholder="8941100123456" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="categoryId">Category</Label>
              <select id="categoryId" name="categoryId" className={selectClass} defaultValue="">
                <option value="">No category</option>
                {(categories.data ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="unitId">Unit *</Label>
              <select id="unitId" name="unitId" className={selectClass} required defaultValue="">
                <option value="" disabled>
                  Choose unit
                </option>
                {(units.data ?? []).map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} ({u.shortCode})
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="costPrice">Cost price (৳)</Label>
              <Input id="costPrice" name="costPrice" inputMode="decimal" placeholder="420" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="salePrice">Sale price (৳)</Label>
              <Input id="salePrice" name="salePrice" inputMode="decimal" placeholder="480" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="reorderLevel">Low-stock level</Label>
              <Input id="reorderLevel" name="reorderLevel" type="number" min={0} defaultValue={0} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="openingQuantity">Opening stock (selected branch)</Label>
              <Input
                id="openingQuantity"
                name="openingQuantity"
                type="number"
                min={0}
                defaultValue={0}
              />
            </div>
            <div className="flex items-end">
              <Button type="submit" disabled={createProduct.isPending} className="w-full sm:w-auto">
                {createProduct.isPending ? 'Adding…' : 'Add product'}
              </Button>
            </div>
          </form>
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
                placeholder="Search name, SKU or barcode"
                className="pl-9"
              />
            </div>
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className={`${selectClass} w-auto`}
              aria-label="Filter by category"
            >
              <option value="">All categories</option>
              {(categories.data ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <select
              value={selectedBranch}
              onChange={(e) => setBranchId(e.target.value)}
              className={`${selectClass} w-auto`}
              aria-label="Branch for stock"
            >
              {(me.data?.branches ?? []).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>

          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="py-2 pr-3 font-medium">Product</th>
                  <th className="py-2 pr-3 font-medium">Category</th>
                  <th className="py-2 pr-3 font-medium">Sale price</th>
                  <th className="py-2 pr-3 font-medium">Stock</th>
                  <th className="py-2 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {(products.data?.items ?? []).map((p) => {
                  const stock = stockByProduct.get(p.id);
                  return (
                    <tr key={p.id} className="border-b last:border-0">
                      <td className="py-3 pr-3">
                        <p className="font-medium">{p.name}</p>
                        <p className="text-xs text-muted-foreground">
                          {p.sku ?? p.barcode ?? '—'} · {p.unit.shortCode}
                        </p>
                      </td>
                      <td className="py-3 pr-3">{p.category?.name ?? '—'}</td>
                      <td className="py-3 pr-3">{formatBDT(p.salePricePoisha)}</td>
                      <td className="py-3 pr-3">
                        {p.trackStock ? (
                          <span className="inline-flex items-center gap-2">
                            {stock?.quantity ?? 0}
                            {stock?.lowStock && (
                              <span className="rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive">
                                Low stock
                              </span>
                            )}
                          </span>
                        ) : (
                          'Not tracked'
                        )}
                      </td>
                      <td className="py-3">
                        <div className="flex gap-2">
                          {p.trackStock && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => setAdjusting(adjusting === p.id ? null : p.id)}
                            >
                              Adjust
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => archiveProduct.mutate(p.id)}
                          >
                            Archive
                          </Button>
                        </div>
                        {adjusting === p.id && (
                          <form
                            className="mt-2 flex flex-wrap gap-2"
                            onSubmit={(e) => {
                              e.preventDefault();
                              const delta = Number(adjustDelta);
                              if (!Number.isInteger(delta) || delta === 0) {
                                setFormError('Adjustment must be a non-zero whole number');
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
                              placeholder="Reason (required)"
                              className="w-44"
                              required
                              minLength={3}
                            />
                            <Button size="sm" type="submit" disabled={adjustStock.isPending}>
                              Save
                            </Button>
                          </form>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {products.isLoading && <p className="py-6 text-sm text-muted-foreground">Loading…</p>}
            {products.data && products.data.items.length === 0 && (
              <p className="py-6 text-sm text-muted-foreground">
                No products yet. Add your first product above.
              </p>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
