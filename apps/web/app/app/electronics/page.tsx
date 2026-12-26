'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ScanBarcode, ShieldCheck, ShieldOff } from 'lucide-react';
import { useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import { useLang } from '@/lib/i18n';

const selectClass =
  'flex h-10 rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const STATUSES = ['', 'IN_STOCK', 'SOLD', 'RETURNED', 'DAMAGED', 'CLAIMED'];

/**
 * Phase 11 electronics: serial / IMEI registry + warranty lookup.
 * Serials enter via purchase receiving, stock-in or opening stock;
 * POS requires the serial at sale and stamps warranty expiry.
 */
export default function ElectronicsPage() {
  const { t } = useLang();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const serials = useQuery({
    queryKey: ['serials', search, status],
    queryFn: () => api.serials(search || undefined, status || undefined),
  });
  const update = useMutation({
    mutationFn: (input: { id: string; status: string }) => api.updateSerial(input.id, input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['serials'] }),
  });
  // Display-only labels; the raw enum values sent to the API stay unchanged.
  const statusLabel = (s: string): string =>
    s === 'IN_STOCK'
      ? t('electronics.statusInStock')
      : s === 'SOLD'
        ? t('electronics.statusSold')
        : s === 'RETURNED'
          ? t('electronics.statusReturned')
          : s === 'DAMAGED'
            ? t('electronics.statusDamaged')
            : s === 'CLAIMED'
              ? t('electronics.statusClaimed')
              : s;

  return (
    <AppShell>
      <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-6">
        <header>
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <ScanBarcode className="h-5 w-5" aria-hidden /> {t('nav.electronics')}
          </h1>
          <p className="text-sm text-muted-foreground">{t('electronics.subtitle')}</p>
        </header>

        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-56 flex-1">
            <Label htmlFor="serial-search">{t('electronics.serialImei')}</Label>
            <Input
              id="serial-search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="e.g. 356938035643809"
            />
          </div>
          <div>
            <Label htmlFor="serial-status">{t('common.status')}</Label>
            <select
              id="serial-status"
              className={selectClass}
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s ? statusLabel(s) : t('sales.allStatuses')}
                </option>
              ))}
            </select>
          </div>
        </div>
        {update.isError && (
          <p className="text-sm text-destructive">{(update.error as Error).message}</p>
        )}

        <section className="overflow-x-auto rounded-xl border bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-xs text-muted-foreground">
                <th className="p-3">{t('electronics.serialImei')}</th>
                <th className="p-3">{t('common.product')}</th>
                <th className="p-3">{t('common.status')}</th>
                <th className="p-3">{t('electronics.sale')}</th>
                <th className="p-3">{t('electronics.warranty')}</th>
                <th className="p-3 text-right">{t('electronics.action')}</th>
              </tr>
            </thead>
            <tbody>
              {(serials.data?.items ?? []).map((unit) => (
                <tr key={unit.id} className="border-b last:border-0">
                  <td className="p-3 font-mono text-xs">{unit.serialNo}</td>
                  <td className="p-3">
                    <p className="font-medium">{unit.product.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {unit.branch?.name ?? '—'} · {unit.warrantyMonths}{' '}
                      {t('electronics.monthsWarranty')}
                    </p>
                  </td>
                  <td className="p-3">
                    <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium">
                      {statusLabel(unit.status)}
                    </span>
                  </td>
                  <td className="p-3 text-muted-foreground">
                    {unit.sale
                      ? `${unit.sale.invoiceNo} · ${unit.sale.soldAt.slice(0, 10)}`
                      : t('electronics.notSold')}
                  </td>
                  <td className="p-3">
                    {unit.status === 'SOLD' ? (
                      unit.underWarranty ? (
                        <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                          <ShieldCheck className="h-4 w-4" aria-hidden />
                          {unit.warrantyRemainingDays} {t('electronics.daysLeft')}
                          {unit.warrantyExpiresAt
                            ? ` (${t('electronics.till')} ${unit.warrantyExpiresAt.slice(0, 10)})`
                            : ''}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-destructive">
                          <ShieldOff className="h-4 w-4" aria-hidden /> {t('electronics.expired')}
                        </span>
                      )
                    ) : (
                      <span className="text-muted-foreground">{t('electronics.startsAtSale')}</span>
                    )}
                  </td>
                  <td className="p-3 text-right">
                    {unit.status === 'SOLD' && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={update.isPending}
                        onClick={() => update.mutate({ id: unit.id, status: 'CLAIMED' })}
                      >
                        {t('electronics.markClaimed')}
                      </Button>
                    )}
                    {unit.status === 'IN_STOCK' && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={update.isPending}
                        onClick={() => update.mutate({ id: unit.id, status: 'DAMAGED' })}
                      >
                        {t('electronics.markDamaged')}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
              {!serials.isLoading && (serials.data?.items.length ?? 0) === 0 && (
                <tr>
                  <td colSpan={6} className="p-6 text-center text-muted-foreground">
                    {t('electronics.empty')}
                  </td>
                </tr>
              )}
              {serials.isLoading && (
                <tr>
                  <td colSpan={6} className="p-6 text-center text-muted-foreground">
                    {t('electronics.loading')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </section>
      </div>
    </AppShell>
  );
}
