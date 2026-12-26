'use client';

import { useQuery } from '@tanstack/react-query';
import { Pill, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { ModuleChecking, ModuleNotEnabled, useModuleEnabled } from '@/components/module-not-enabled';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import { useLang } from '@/lib/i18n';
import { useSessionStore } from '@/stores/session';

/**
 * Phase 11 pharmacy: batch lots (FEFO order) + expiry alerts.
 * Batches are created from purchase receiving / stock-in / opening stock;
 * POS deducts earliest expiry first and blocks expired lots by default.
 */
export default function PharmacyPage() {
  const { t } = useLang();
  const moduleState = useModuleEnabled('pharmacy.batchExpiry');
  const branchId = useSessionStore((s) => s.branchId) ?? undefined;
  const [days, setDays] = useState(30);
  const batches = useQuery({
    queryKey: ['pharmacy-batches', branchId],
    queryFn: () => api.pharmacyBatches(branchId),
    enabled: moduleState.enabled,
  });
  const alerts = useQuery({
    queryKey: ['expiry-alerts', days, branchId],
    queryFn: () => api.expiryAlerts(days, branchId),
    enabled: moduleState.enabled,
  });

  if (moduleState.off) return <ModuleNotEnabled titleKey="nav.pharmacy" />;
  if (moduleState.checking) return <ModuleChecking />;

  return (
    <AppShell>
      <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-6">
        <header>
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <Pill className="h-5 w-5" aria-hidden /> {t('nav.pharmacy')}
          </h1>
          <p className="text-sm text-muted-foreground">{t('pharmacy.subtitle')}</p>
        </header>

        <section className="grid gap-4 sm:grid-cols-3">
          <div className="rounded-xl border bg-card p-4">
            <p className="text-xs text-muted-foreground">{t('pharmacy.expiredBatches')}</p>
            <p className="text-2xl font-semibold text-destructive">
              {alerts.data?.expiredCount ?? '—'}
            </p>
          </div>
          <div className="rounded-xl border bg-card p-4">
            <p className="text-xs text-muted-foreground">
              {t('pharmacy.expiringWithin')} {days} {t('pharmacy.days')}
            </p>
            <p className="text-2xl font-semibold">{alerts.data?.expiringCount ?? '—'}</p>
          </div>
          <div className="rounded-xl border bg-card p-4">
            <p className="text-xs text-muted-foreground">{t('pharmacy.valueAtCost')}</p>
            <p className="text-2xl font-semibold">৳{alerts.data?.totalValueAtCost ?? '—'}</p>
          </div>
        </section>

        <div className="flex items-end gap-3">
          <div>
            <Label htmlFor="days">{t('pharmacy.alertWindow')}</Label>
            <Input
              id="days"
              type="number"
              min={1}
              max={3650}
              value={days}
              onChange={(e) => setDays(Math.max(1, Number(e.target.value) || 30))}
              className="w-32"
            />
          </div>
          {alerts.isError && (
            <p className="text-sm text-destructive">{t('pharmacy.couldNotLoadAlerts')}</p>
          )}
        </div>

        <section className="overflow-x-auto rounded-xl border bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-xs text-muted-foreground">
                <th className="p-3">{t('pharmacy.medicine')}</th>
                <th className="p-3">{t('pharmacy.batch')}</th>
                <th className="p-3">{t('pharmacy.expiry')}</th>
                <th className="p-3">{t('common.status')}</th>
                <th className="p-3 text-right">{t('pharmacy.qty')}</th>
                <th className="p-3">{t('pharmacy.location')}</th>
              </tr>
            </thead>
            <tbody>
              {(batches.data?.items ?? []).map((batch) => (
                <tr key={batch.id} className="border-b last:border-0">
                  <td className="p-3">
                    <p className="font-medium">{batch.product.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {[batch.product.genericName, batch.product.strength, batch.product.dosageForm]
                        .filter(Boolean)
                        .join(' · ') || '—'}
                      {batch.product.brand ? ` · ${batch.product.brand.name}` : ''}
                    </p>
                  </td>
                  <td className="p-3 font-mono text-xs">{batch.batchNo}</td>
                  <td className="p-3">
                    {batch.expiryDate?.slice(0, 10) ?? t('pharmacy.noExpiry')}
                  </td>
                  <td className="p-3">
                    {batch.expired ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive">
                        <TriangleAlert className="h-3 w-3" aria-hidden /> {t('pharmacy.expired')}
                      </span>
                    ) : batch.daysToExpiry !== null && batch.daysToExpiry <= days ? (
                      <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-400">
                        {batch.daysToExpiry} {t('pharmacy.daysLeft')}
                      </span>
                    ) : (
                      <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                        {t('pharmacy.ok')}
                      </span>
                    )}
                  </td>
                  <td className="p-3 text-right font-medium">{batch.quantity}</td>
                  <td className="p-3 text-muted-foreground">
                    {batch.branch?.name ?? batch.warehouse?.name ?? '—'}
                  </td>
                </tr>
              ))}
              {!batches.isLoading && (batches.data?.items.length ?? 0) === 0 && (
                <tr>
                  <td colSpan={6} className="p-6 text-center text-muted-foreground">
                    {t('pharmacy.empty')}
                  </td>
                </tr>
              )}
              {batches.isLoading && (
                <tr>
                  <td colSpan={6} className="p-6 text-center text-muted-foreground">
                    {t('pharmacy.loading')}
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
