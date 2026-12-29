'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageCircle, Search } from 'lucide-react';
import { useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api, type OrderRequest } from '@/lib/api';
import { formatMoney } from '@/lib/billing-format';
import { formatDhakaDateTime } from '@/lib/datetime';
import { useLang, type I18nKey } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { whatsAppLink } from '@/lib/whatsapp';

const STATUSES = ['NEW', 'CONTACTED', 'CONVERTED', 'CANCELLED'] as const;
const selectClass =
  'flex h-10 rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export default function OrderRequestsPage() {
  const { t } = useLang();
  const ready = useProtected();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');

  const list = useQuery({
    queryKey: ['order-requests', status, search],
    queryFn: () => api.orderRequests({ status: status || undefined, search: search || undefined }),
    enabled: ready,
  });

  const setStatusMut = useMutation({
    mutationFn: ({ id, next }: { id: string; next: string }) => api.setOrderRequestStatus(id, next),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['order-requests'] }),
  });

  return (
    <AppShell>
      <section className="rounded-lg border bg-card p-5">
        <h1 className="text-lg font-semibold">
          {t('orderRequests.title')}
          {list.data && list.data.newCount > 0 && (
            <span className="ml-2 rounded-full bg-primary px-2 py-0.5 text-xs text-primary-foreground">
              {list.data.newCount} {t('orderRequests.newBadge')}
            </span>
          )}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('orderRequests.subtitle')}</p>

        <div className="mt-4 flex flex-wrap gap-3">
          <div className="relative min-w-52 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="pl-9"
              placeholder={t('catalog.search')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <select
            className={selectClass}
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            aria-label={t('orderRequests.allStatuses')}
          >
            <option value="">{t('orderRequests.allStatuses')}</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`orderRequests.status.${s}` as I18nKey)}
              </option>
            ))}
          </select>
        </div>

        {list.isError ? (
          <p className="mt-6 text-sm text-destructive">{(list.error as Error).message}</p>
        ) : !list.data || list.data.items.length === 0 ? (
          <p className="mt-6 text-sm text-muted-foreground">{t('orderRequests.empty')}</p>
        ) : (
          <ul className="mt-4 space-y-3">
            {list.data.items.map((r) => (
              <RequestCard
                key={r.id}
                request={r}
                busy={setStatusMut.isPending}
                onStatus={(next) => setStatusMut.mutate({ id: r.id, next })}
              />
            ))}
          </ul>
        )}
      </section>
    </AppShell>
  );
}

function RequestCard({
  request: r,
  busy,
  onStatus,
}: {
  request: OrderRequest;
  busy: boolean;
  onStatus: (next: string) => void;
}) {
  const { t } = useLang();
  const wa = whatsAppLink(
    r.customerPhone,
    `${r.number}: ${r.items.map((i) => `${i.productName} x ${i.quantity}`).join(', ')} = ${formatMoney(r.totalAmount)}`,
  );
  return (
    <li className="rounded-lg border p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-medium">
            {r.number} · {r.customerName}
            <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-xs">
              {t(`orderRequests.status.${r.status}` as I18nKey)}
            </span>
          </p>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {r.customerPhone} · {formatDhakaDateTime(r.createdAt)}
          </p>
          {r.note && <p className="mt-1 text-sm">{r.note}</p>}
        </div>
        <p className="font-semibold">{formatMoney(r.totalAmount)}</p>
      </div>
      <ul className="mt-2 space-y-1 text-sm text-muted-foreground">
        {r.items.map((i) => (
          <li key={i.id} className="flex justify-between gap-2">
            <span className="min-w-0 truncate">
              {i.productName} x {i.quantity}
            </span>
            <span>{formatMoney(i.lineTotal)}</span>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap gap-2">
        {wa && (
          <Button type="button" size="sm" variant="outline" asChild>
            <a href={wa} target="_blank" rel="noreferrer">
              <MessageCircle className="mr-1 h-4 w-4" /> {t('orderRequests.whatsapp')}
            </a>
          </Button>
        )}
        {r.status === 'NEW' && (
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => onStatus('CONTACTED')}>
            {t('orderRequests.markContacted')}
          </Button>
        )}
        {(r.status === 'NEW' || r.status === 'CONTACTED') && (
          <>
            <Button type="button" size="sm" disabled={busy} onClick={() => onStatus('CONVERTED')}>
              {t('orderRequests.markConverted')}
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => onStatus('CANCELLED')}>
              {t('orderRequests.cancel')}
            </Button>
          </>
        )}
      </div>
    </li>
  );
}
