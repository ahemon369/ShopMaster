'use client';

import { useQuery } from '@tanstack/react-query';
import { Megaphone } from 'lucide-react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { useLang } from '@/lib/i18n';
import { formatDhakaDate } from '../lib/datetime';

/** Active season/Eid offer banner (dashboard + POS). Renders nothing when none. */
export function OfferBanner() {
  const { t } = useLang();
  const offers = useQuery({
    queryKey: ['active-offers'],
    queryFn: () => api.activeOffers(),
    staleTime: 60_000,
  });
  const items = offers.data?.items ?? [];
  if (items.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
      <Megaphone className="h-4 w-4 shrink-0" aria-hidden />
      {items.map((o) => (
        <span key={o.id} className="min-w-0">
          <strong>{o.title}</strong>
          {o.discountText ? ` — ${o.discountText}` : ''}
          {o.couponCode ? ` · ${o.couponCode}` : ''}
          {` · ${t('offers.bannerEnds')} ${formatDhakaDate(o.endsAt)}`}
        </span>
      ))}
      <Link href="/app/offers" className="ml-auto shrink-0 font-medium underline">
        {t('nav.offers')}
      </Link>
    </div>
  );
}
