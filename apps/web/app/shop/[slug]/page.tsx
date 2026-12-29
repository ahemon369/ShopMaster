'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { MapPin, Minus, Phone, Plus, Search, ShoppingBag, Store } from 'lucide-react';
import { useParams } from 'next/navigation';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type PublicCatalogProduct } from '@/lib/api';
import { formatMoney, moneyValue } from '@/lib/billing-format';
import { useLang } from '@/lib/i18n';
import { whatsAppLink } from '@/lib/whatsapp';

/**
 * Public online catalog (/shop/[slug]) — no login. Customers browse,
 * build a cart-lite, then order via WhatsApp (prefilled message to the
 * shop) or send an order request the owner sees in the app. No online
 * payment is taken here.
 */
export default function PublicShopPage() {
  const params = useParams<{ slug: string }>();
  const slug = params.slug;
  const { t, lang, setLang } = useLang();
  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [cart, setCart] = useState<Record<string, number>>({});
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [note, setNote] = useState('');
  const [sent, setSent] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const catalog = useQuery({
    queryKey: ['public-catalog', slug],
    queryFn: () => api.publicCatalog(slug),
    retry: false,
  });

  const sendRequest = useMutation({
    mutationFn: (items: { productId: string; quantity: number }[]) =>
      api.createOrderRequest(slug, {
        customerName: name.trim(),
        customerPhone: phone.trim(),
        note: note.trim() || undefined,
        items,
      }),
    onSuccess: (result) => {
      setSent(result.number);
      setCart({});
      setFormError(null);
    },
    onError: (err) => setFormError((err as Error).message),
  });

  const products = useMemo(() => {
    const all = catalog.data?.products ?? [];
    const q = search.trim().toLowerCase();
    return all.filter(
      (p) =>
        (!categoryId || p.categoryId === categoryId) &&
        (!q ||
          p.name.toLowerCase().includes(q) ||
          (p.brandName ?? '').toLowerCase().includes(q) ||
          (p.categoryName ?? '').toLowerCase().includes(q)),
    );
  }, [catalog.data, search, categoryId]);

  const cartLines = useMemo(() => {
    const byId = new Map((catalog.data?.products ?? []).map((p) => [p.id, p]));
    return Object.entries(cart)
      .filter(([, qty]) => qty > 0)
      .map(([id, qty]) => ({ product: byId.get(id)!, qty }))
      .filter((l) => l.product);
  }, [cart, catalog.data]);
  const total = cartLines.reduce((sum, l) => sum + moneyValue(l.product.price) * l.qty, 0);

  const setQty = (p: PublicCatalogProduct, qty: number) =>
    setCart((prev) => ({ ...prev, [p.id]: Math.max(0, Math.min(999, qty)) }));

  if (catalog.isLoading) {
    return <main className="mx-auto max-w-5xl p-6 text-sm text-muted-foreground">{t('catalog.loading')}</main>;
  }
  if (catalog.isError || !catalog.data) {
    return (
      <main className="mx-auto flex max-w-md flex-col items-center gap-3 p-10 text-center">
        <Store className="h-10 w-10 text-muted-foreground" />
        <p className="font-medium">{t('catalog.notFound')}</p>
      </main>
    );
  }

  const { shop, categories } = catalog.data;
  const address = [shop.addressLine, shop.city, shop.district].filter(Boolean).join(', ');
  const waText = [
    t('catalog.waIntro'),
    ...cartLines.map(
      (l) => `• ${l.product.name} x ${l.qty} = ${formatMoney(moneyValue(l.product.price) * l.qty)}`,
    ),
    `${t('catalog.total')}: ${formatMoney(total)}`,
    name.trim() ? `${t('catalog.yourName')}: ${name.trim()}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  const waLink = cartLines.length ? whatsAppLink(shop.phone, waText) : null;

  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          {shop.logoUrl ? (
            <img src={shop.logoUrl} alt="" className="h-14 w-14 rounded-lg object-cover" />
          ) : (
            <span className="flex h-14 w-14 items-center justify-center rounded-lg bg-primary/10">
              <Store className="h-7 w-7 text-primary" />
            </span>
          )}
          <div>
            <h1 className="text-xl font-semibold sm:text-2xl">{shop.name}</h1>
            {address && (
              <p className="mt-0.5 flex items-center gap-1 text-sm text-muted-foreground">
                <MapPin className="h-4 w-4" /> {address}
              </p>
            )}
            {shop.phone && (
              <a
                href={`tel:${shop.phone}`}
                className="mt-0.5 flex items-center gap-1 text-sm text-primary"
              >
                <Phone className="h-4 w-4" /> {shop.phone}
              </a>
            )}
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setLang(lang === 'bn' ? 'en' : 'bn')}
        >
          {lang === 'bn' ? 'English' : 'বাংলা'}
        </Button>
      </header>

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_340px]">
        <section>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="pl-9"
              placeholder={t('catalog.search')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          {categories.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setCategoryId(null)}
                className={`rounded-full border px-3 py-1.5 text-sm ${!categoryId ? 'bg-primary text-primary-foreground' : ''}`}
              >
                {t('catalog.allCategories')}
              </button>
              {categories.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setCategoryId(c.id)}
                  className={`rounded-full border px-3 py-1.5 text-sm ${categoryId === c.id ? 'bg-primary text-primary-foreground' : ''}`}
                >
                  {c.name}
                </button>
              ))}
            </div>
          )}

          {products.length === 0 ? (
            <p className="mt-10 text-center text-sm text-muted-foreground">{t('catalog.noProducts')}</p>
          ) : (
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
              {products.map((p) => {
                const qty = cart[p.id] ?? 0;
                return (
                  <article key={p.id} className="flex flex-col rounded-lg border bg-card p-3">
                    {p.imageUrl ? (
                      <img
                        src={p.imageUrl}
                        alt=""
                        className="mb-2 aspect-square w-full rounded-md object-cover"
                        loading="lazy"
                      />
                    ) : (
                      <span className="mb-2 flex aspect-square w-full items-center justify-center rounded-md bg-muted">
                        <ShoppingBag className="h-8 w-8 text-muted-foreground" />
                      </span>
                    )}
                    <h2 className="line-clamp-2 text-sm font-medium">{p.name}</h2>
                    {(p.brandName || p.categoryName) && (
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {[p.brandName, p.categoryName].filter(Boolean).join(' · ')}
                      </p>
                    )}
                    <p className="mt-1 font-semibold">
                      {formatMoney(p.price)}
                      {p.unit ? <span className="text-xs font-normal text-muted-foreground"> /{p.unit}</span> : null}
                    </p>
                    <p className={`mt-0.5 text-xs ${p.inStock ? 'text-emerald-600' : 'text-destructive'}`}>
                      {p.inStock ? t('catalog.inStock') : t('catalog.outOfStock')}
                    </p>
                    <div className="mt-auto pt-2">
                      {qty === 0 ? (
                        <Button
                          type="button"
                          size="sm"
                          className="w-full"
                          disabled={!p.inStock}
                          onClick={() => setQty(p, 1)}
                        >
                          <Plus className="mr-1 h-4 w-4" /> {t('catalog.add')}
                        </Button>
                      ) : (
                        <div className="flex items-center justify-between">
                          <Button type="button" size="sm" variant="outline" onClick={() => setQty(p, qty - 1)}>
                            <Minus className="h-4 w-4" />
                          </Button>
                          <span className="font-medium">{qty}</span>
                          <Button type="button" size="sm" variant="outline" onClick={() => setQty(p, qty + 1)}>
                            <Plus className="h-4 w-4" />
                          </Button>
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        <aside className="h-fit rounded-lg border bg-card p-4 lg:sticky lg:top-4">
          <h2 className="font-semibold">{t('catalog.cart')}</h2>
          {sent && (
            <p className="mt-3 rounded-md bg-primary/10 px-3 py-2 text-sm text-primary">
              {t('catalog.requestSent')} ({sent})
            </p>
          )}
          {cartLines.length === 0 ? (
            <p className="mt-2 text-sm text-muted-foreground">{t('catalog.cartEmpty')}</p>
          ) : (
            <>
              <ul className="mt-3 space-y-2 text-sm">
                {cartLines.map((l) => (
                  <li key={l.product.id} className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate">
                      {l.product.name} <span className="text-muted-foreground">x {l.qty}</span>
                    </span>
                    <span className="shrink-0 font-medium">
                      {formatMoney(moneyValue(l.product.price) * l.qty)}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="mt-3 flex justify-between border-t pt-3 font-semibold">
                <span>{t('catalog.total')}</span>
                <span>{formatMoney(total)}</span>
              </p>
              <div className="mt-4 space-y-3">
                <div className="space-y-1.5">
                  <Label htmlFor="cust-name">{t('catalog.yourName')}</Label>
                  <Input id="cust-name" value={name} onChange={(e) => setName(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="cust-phone">{t('catalog.yourPhone')}</Label>
                  <Input
                    id="cust-phone"
                    inputMode="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="cust-note">{t('catalog.note')}</Label>
                  <Input id="cust-note" value={note} onChange={(e) => setNote(e.target.value)} />
                </div>
                {formError && (
                  <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
                    {formError}
                  </p>
                )}
                {waLink && (
                  <Button type="button" className="w-full" asChild>
                    <a href={waLink} target="_blank" rel="noreferrer">
                      {t('catalog.orderWhatsApp')}
                    </a>
                  </Button>
                )}
                <Button
                  type="button"
                  variant={waLink ? 'outline' : 'default'}
                  className="w-full"
                  disabled={sendRequest.isPending || name.trim().length < 2 || phone.trim().length < 10}
                  onClick={() =>
                    sendRequest.mutate(
                      cartLines.map((l) => ({ productId: l.product.id, quantity: l.qty })),
                    )
                  }
                >
                  {t('catalog.sendRequest')}
                </Button>
              </div>
            </>
          )}
        </aside>
      </div>
    </main>
  );
}
