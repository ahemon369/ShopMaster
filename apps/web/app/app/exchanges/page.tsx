'use client';

import { useQuery } from '@tanstack/react-query';
import { Repeat } from 'lucide-react';
import { useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { taka } from '@/components/receipt';
import { Input } from '@/components/ui/input';
import { api, type ExchangeRegisterItem } from '@/lib/api';
import { formatDhakaDateTime } from '@/lib/datetime';
import { useLang, type I18nKey } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { useSessionStore } from '@/stores/session';

const selectClass =
  'flex h-10 min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

const STATUSES = ['IN_STOCK', 'RESOLD', 'RECORD_ONLY', 'REVERSED'] as const;

function statusClass(status: ExchangeRegisterItem['resaleStatus']): string {
  switch (status) {
    case 'IN_STOCK':
      return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200';
    case 'RESOLD':
      return 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200';
    case 'REVERSED':
      return 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200';
    default:
      return 'bg-muted text-muted-foreground';
  }
}

export default function ExchangesPage() {
  const ready = useProtected();
  const { t } = useLang();
  const shellBranchId = useSessionStore((s) => s.branchId);
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');

  const query = useQuery({
    queryKey: ['exchanges', statusFilter, search, shellBranchId],
    queryFn: () =>
      api.exchanges({
        status: statusFilter || undefined,
        search: search.trim() || undefined,
        branchId: shellBranchId || undefined,
      }),
    enabled: ready,
  });
  const items = query.data?.items ?? [];
  const summary = query.data?.summary;

  return (
    <AppShell>
      <div className="space-y-4">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <Repeat className="h-5 w-5" aria-hidden /> {t('exchanges.title')}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">{t('exchanges.subtitle')}</p>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-xl border bg-card p-4">
            <p className="text-xs text-muted-foreground">{t('exchanges.summaryCount')}</p>
            <p className="mt-1 text-2xl font-bold">{summary?.count ?? '—'}</p>
          </div>
          <div className="rounded-xl border bg-card p-4">
            <p className="text-xs text-muted-foreground">{t('exchanges.summaryValue')}</p>
            <p className="mt-1 text-2xl font-bold">{summary ? taka(summary.totalValue) : '—'}</p>
          </div>
          <div className="rounded-xl border bg-card p-4">
            <p className="text-xs text-muted-foreground">
              {t('exchanges.inStockValue')} ({summary?.inStockCount ?? 0})
            </p>
            <p className="mt-1 text-2xl font-bold">{summary ? taka(summary.inStockValue) : '—'}</p>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('exchanges.searchPh')}
            aria-label={t('common.search')}
            className="min-w-0 flex-1 sm:max-w-sm"
          />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className={selectClass}
            aria-label={t('exchanges.allStatuses')}
          >
            <option value="">{t('exchanges.allStatuses')}</option>
            {STATUSES.map((status) => (
              <option key={status} value={status}>
                {t(`exchanges.status.${status}` as I18nKey)}
              </option>
            ))}
          </select>
        </div>

        {query.isLoading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : query.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {t('exchanges.loadError')}
          </p>
        ) : items.length === 0 ? (
          <p className="rounded-lg border border-dashed px-3 py-8 text-center text-sm text-muted-foreground">
            {t('exchanges.empty')}
          </p>
        ) : (
          <div className="overflow-x-auto rounded-xl border bg-card">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th className="px-3 py-2 font-medium">{t('exchanges.item')}</th>
                  <th className="px-3 py-2 font-medium">{t('exchanges.value')}</th>
                  <th className="px-3 py-2 font-medium">{t('exchanges.invoice')}</th>
                  <th className="px-3 py-2 font-medium">{t('common.customer')}</th>
                  <th className="px-3 py-2 font-medium">{t('exchanges.stockProduct')}</th>
                  <th className="px-3 py-2 font-medium">{t('common.date')}</th>
                  <th className="px-3 py-2 font-medium">{t('exchanges.allStatuses')}</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {items.map((item) => (
                  <tr key={item.id}>
                    <td className="px-3 py-2">
                      <span className="block font-medium">{item.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {[item.brand, item.model, item.imeiSerial, item.condition]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </td>
                    <td className="px-3 py-2 font-semibold">{taka(item.exchangeValue)}</td>
                    <td className="px-3 py-2">{item.sale.invoiceNo}</td>
                    <td className="px-3 py-2">
                      {item.customer ? item.customer.name : '—'}
                      {item.customer?.phone ? (
                        <span className="block text-xs text-muted-foreground">
                          {item.customer.phone}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-3 py-2">
                      {item.product ? (
                        <>
                          {item.product.name}
                          {item.product.sku ? (
                            <span className="block text-xs text-muted-foreground">
                              {item.product.sku}
                            </span>
                          ) : null}
                        </>
                      ) : (
                        <span className="text-muted-foreground">{t('exchanges.recordOnly')}</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {formatDhakaDateTime(item.createdAt)}
                      <span className="block text-xs">{item.branch.name}</span>
                    </td>
                    <td className="px-3 py-2">
                      <span
                        className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${statusClass(item.resaleStatus)}`}
                      >
                        {t(`exchanges.status.${item.resaleStatus}` as I18nKey)}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </AppShell>
  );
}
