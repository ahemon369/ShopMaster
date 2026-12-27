'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageCircle } from 'lucide-react';
import { useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api, type OfferCampaign, type OfferInput } from '@/lib/api';
import { useLang } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { whatsAppLink } from '@/lib/whatsapp';
import { formatDhakaDate } from '../../../lib/datetime';

const today = () => new Date().toISOString().slice(0, 10);
const inDays = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);

export default function OffersPage() {
  const ready = useProtected();
  const { t, lang } = useLang();
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filter, setFilter] = useState('all');
  const [editing, setEditing] = useState<OfferCampaign | null>(null);
  const [form, setForm] = useState({
    title: '',
    discountText: '',
    message:
      lang === 'bn'
        ? 'আসসালামু আলাইকুম {name}, {shop}-এ {offer}! Coupon: {coupon}। ধন্যবাদ!'
        : 'Assalamu alaikum {name}, {offer} at {shop}! Coupon: {coupon}. Thank you!',
    couponId: '',
    startsAt: today(),
    endsAt: inDays(7),
    isPublished: true,
  });

  const offers = useQuery({
    queryKey: ['offers'],
    queryFn: () => api.offers(),
    enabled: ready,
  });
  const coupons = useQuery({
    queryKey: ['coupons'],
    queryFn: () => api.coupons(),
    enabled: ready,
  });
  const audience = useQuery({
    queryKey: ['offer-audience', selectedId, filter],
    queryFn: () => api.offerAudience(selectedId as string, filter),
    enabled: ready && Boolean(selectedId),
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['offers'] });
    queryClient.invalidateQueries({ queryKey: ['active-offers'] });
    queryClient.invalidateQueries({ queryKey: ['offer-audience'] });
  };
  const onError = (e: Error) => setError(e.message);

  const save = useMutation({
    mutationFn: () => {
      const input: OfferInput = {
        title: form.title,
        message: form.message,
        discountText: form.discountText || undefined,
        couponId: form.couponId || null,
        startsAt: new Date(`${form.startsAt}T00:00:00`).toISOString(),
        endsAt: new Date(`${form.endsAt}T23:59:59`).toISOString(),
        isPublished: form.isPublished,
      };
      return editing ? api.updateOffer(editing.id, input) : api.createOffer(input);
    },
    onSuccess: (offer) => {
      setNotice(t(editing ? 'offers.updated' : 'offers.created'));
      setEditing(null);
      setSelectedId(offer.id);
      invalidate();
    },
    onError,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteOffer(id),
    onSuccess: () => {
      setNotice(t('offers.deleted'));
      setSelectedId(null);
      invalidate();
    },
    onError,
  });
  const markSent = useMutation({
    mutationFn: (customerId: string) => api.markOfferSent(selectedId as string, customerId),
    onSuccess: invalidate,
    onError,
  });

  const statusLabel = (o: OfferCampaign) =>
    o.upcoming
      ? t('offers.statusUpcoming')
      : o.status === 'ACTIVE'
        ? t('offers.statusActive')
        : o.status === 'ENDED'
          ? t('offers.statusEnded')
          : t('offers.statusDraft');

  const filters = [
    { value: 'all', label: t('offers.filterAll') },
    { value: 'loyalty', label: t('offers.filterLoyalty') },
    { value: 'due', label: t('offers.filterDue') },
    { value: 'wholesale', label: t('offers.filterWholesale') },
  ];

  return (
    <AppShell>
      <div className="space-y-4 p-4 sm:p-6">
        <div>
          <h1 className="text-xl font-semibold">{t('offers.title')}</h1>
          <p className="text-sm text-muted-foreground">{t('offers.subtitle')}</p>
        </div>
        {notice && <p className="text-sm text-emerald-600">{notice}</p>}
        {error && <p className="text-sm text-red-600">{error}</p>}

        <form
          className="grid grid-cols-1 gap-3 rounded-lg border p-4 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            save.mutate();
          }}
        >
          <h2 className="font-medium sm:col-span-2">
            {editing ? t('offers.edit') : t('offers.new')}
          </h2>
          <label className="text-sm">
            {t('offers.offerTitle')}
            <Input
              required
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              placeholder="Eid Offer"
            />
          </label>
          <label className="text-sm">
            {t('offers.discountText')}
            <Input
              value={form.discountText}
              onChange={(e) => setForm({ ...form, discountText: e.target.value })}
              placeholder="10% off"
            />
          </label>
          <label className="text-sm sm:col-span-2">
            {t('offers.message')}
            <textarea
              required
              className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              rows={3}
              value={form.message}
              onChange={(e) => setForm({ ...form, message: e.target.value })}
            />
            <span className="text-xs text-muted-foreground">{t('offers.messageHint')}</span>
          </label>
          <label className="text-sm">
            {t('offers.coupon')}
            <select
              className="mt-1 flex h-10 w-full rounded-md border border-input bg-background px-2 text-sm"
              value={form.couponId}
              onChange={(e) => setForm({ ...form, couponId: e.target.value })}
            >
              <option value="">{t('offers.noCoupon')}</option>
              {(coupons.data?.items ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code}
                </option>
              ))}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="text-sm">
              {t('offers.starts')}
              <Input
                type="date"
                required
                value={form.startsAt}
                onChange={(e) => setForm({ ...form, startsAt: e.target.value })}
              />
            </label>
            <label className="text-sm">
              {t('offers.ends')}
              <Input
                type="date"
                required
                value={form.endsAt}
                onChange={(e) => setForm({ ...form, endsAt: e.target.value })}
              />
            </label>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={form.isPublished}
              onChange={(e) => setForm({ ...form, isPublished: e.target.checked })}
            />
            {t('offers.publish')}
          </label>
          <div className="flex gap-2 sm:justify-end">
            {editing && (
              <Button type="button" variant="outline" onClick={() => setEditing(null)}>
                ✕
              </Button>
            )}
            <Button type="submit" disabled={save.isPending}>
              {editing ? t('offers.save') : t('offers.create')}
            </Button>
          </div>
        </form>

        {offers.isLoading ? (
          <p className="text-sm text-muted-foreground">…</p>
        ) : !offers.data?.items.length ? (
          <p className="text-sm text-muted-foreground">{t('offers.empty')}</p>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {offers.data.items.map((o) => (
              <div
                key={o.id}
                className={`min-w-0 rounded-lg border p-4 ${selectedId === o.id ? 'border-primary' : ''}`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{o.title}</span>
                  <span
                    className={`rounded px-2 py-0.5 text-xs ${
                      o.status === 'ACTIVE'
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200'
                        : o.status === 'ENDED'
                          ? 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200'
                          : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200'
                    }`}
                  >
                    {statusLabel(o)}
                  </span>
                </div>
                <p className="mt-1 text-sm text-muted-foreground">
                  {o.discountText ?? ''}
                  {o.couponCode ? ` · ${o.couponCode}` : ''}
                </p>
                <p className="text-xs text-muted-foreground">
                  {formatDhakaDate(o.startsAt)} –{' '}
                  {formatDhakaDate(o.endsAt)}
                </p>
                <p className="mt-1 text-sm">
                  {o.sentCount}/{o.audienceCount} {t('offers.sentProgress')}
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => setSelectedId(o.id)}>
                    {t('offers.broadcast')}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setEditing(o);
                      setForm({
                        title: o.title,
                        discountText: o.discountText ?? '',
                        message: o.message,
                        couponId: o.couponId ?? '',
                        startsAt: o.startsAt.slice(0, 10),
                        endsAt: o.endsAt.slice(0, 10),
                        isPublished: o.isPublished,
                      });
                    }}
                  >
                    {t('offers.edit')}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => remove.mutate(o.id)}>
                    {t('offers.delete')}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}

        {selectedId && (
          <section className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-medium">{t('offers.broadcast')}</h2>
              {audience.data && (
                <span className="text-sm text-muted-foreground">
                  {audience.data.progress.sent}/{audience.data.progress.total}{' '}
                  {t('offers.sentProgress')}
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {filters.map((f) => (
                <Button
                  key={f.value}
                  size="sm"
                  variant={filter === f.value ? 'default' : 'outline'}
                  onClick={() => setFilter(f.value)}
                >
                  {f.label}
                </Button>
              ))}
            </div>
            {audience.isLoading ? (
              <p className="text-sm text-muted-foreground">…</p>
            ) : !audience.data?.items.length ? (
              <p className="text-sm text-muted-foreground">{t('offers.noCustomers')}</p>
            ) : (
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full min-w-[640px] text-sm">
                  <tbody>
                    {audience.data.items.map((item) => {
                      const link = whatsAppLink(item.phone, item.message);
                      return (
                        <tr key={item.id} className="border-b last:border-0">
                          <td className="p-3">
                            <div className="font-medium">{item.name}</div>
                            <div className="text-muted-foreground">{item.phone}</div>
                          </td>
                          <td className="max-w-[320px] p-3 text-muted-foreground">
                            <span className="line-clamp-2">{item.message}</span>
                          </td>
                          <td className="p-3">
                            {item.sent ? (
                              <span className="rounded bg-emerald-100 px-2 py-0.5 text-xs text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
                                {t('offers.sent')}
                              </span>
                            ) : null}
                          </td>
                          <td className="p-3">
                            <div className="flex flex-wrap justify-end gap-2">
                              {link && (
                                <Button
                                  size="sm"
                                  onClick={() => {
                                    window.open(link, '_blank', 'noopener');
                                    markSent.mutate(item.id);
                                  }}
                                >
                                  <MessageCircle className="mr-1 h-4 w-4" aria-hidden />
                                  {t('offers.whatsapp')}
                                </Button>
                              )}
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={async () => {
                                  await navigator.clipboard.writeText(item.message);
                                  setNotice(t('offers.copied'));
                                }}
                              >
                                {t('offers.copy')}
                              </Button>
                              {!item.sent && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => markSent.mutate(item.id)}
                                >
                                  {t('offers.markSent')}
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}
      </div>
    </AppShell>
  );
}
