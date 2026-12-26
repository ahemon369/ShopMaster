'use client';

import { formatBDT } from '@shopmaster/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { api } from '@/lib/api';
import { useLang, type I18nKey } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { useSessionStore } from '@/stores/session';

const BUCKETS: { value: string; labelKey: I18nKey }[] = [
  { value: 'expired', labelKey: 'expiry.expired' },
  { value: '7', labelKey: 'expiry.within7' },
  { value: '30', labelKey: 'expiry.within30' },
  { value: '90', labelKey: 'expiry.within90' },
  { value: 'all', labelKey: 'expiry.all' },
];

export default function ExpiryPage() {
  const { t } = useLang();
  const ready = useProtected();
  const branchId = useSessionStore((s) => s.branchId);
  const [bucket, setBucket] = useState('90');
  const q = useQuery({
    queryKey: ['expiry', branchId ?? 'all', bucket],
    queryFn: () => api.expiryAlertList({ branchId: branchId ?? undefined, bucket }),
    enabled: ready,
  });
  const sum = q.data?.summary;
  const cards = sum
    ? [
        { label: t('expiry.expiredValue'), value: formatBDT(sum.expired.valueAtCostPoisha), sub: `${sum.expired.batches} ${t('expiry.batches')} · ${sum.expired.units} ${t('expiry.units')}`, tone: 'text-red-600 dark:text-red-400' },
        { label: t('expiry.expiring30Value'), value: formatBDT(sum.within30.valueAtCostPoisha), sub: `${sum.within30.batches} ${t('expiry.batches')} · ${sum.within30.units} ${t('expiry.units')}`, tone: 'text-amber-600 dark:text-amber-400' },
        { label: t('expiry.within90'), value: String(sum.within90.batches), sub: `${sum.within90.units} ${t('expiry.units')} · ${formatBDT(sum.within90.valueAtCostPoisha)}`, tone: '' },
        { label: t('expiry.all'), value: String(sum.tracked.batches), sub: `${sum.tracked.units} ${t('expiry.units')}`, tone: '' },
      ]
    : [];
  return (
    <AppShell>
      <h1 className="text-2xl font-semibold tracking-tight">{t('expiry.title')}</h1>
      <p className="mt-1 text-sm text-muted-foreground">{t('expiry.subtitle')}</p>
      <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {cards.map((c) => (
          <div key={c.label} className="rounded-xl border bg-card p-4">
            <p className="text-xs text-muted-foreground">{c.label}</p>
            <p className={`mt-1 text-xl font-semibold ${c.tone}`}>{c.value}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{c.sub}</p>
          </div>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap gap-1 rounded-xl border bg-card p-1" role="tablist">
        {BUCKETS.map((b) => (
          <button key={b.value} type="button" onClick={() => setBucket(b.value)}
            className={`min-h-10 rounded-lg px-3 py-2 text-sm font-medium ${bucket === b.value ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}>
            {t(b.labelKey)}
          </button>
        ))}
      </div>
      {q.isError ? <p className="mt-4 text-sm text-destructive">{(q.error as Error).message}</p> : null}
      <div className="mt-4 overflow-x-auto rounded-xl border bg-card">
        <table className="w-full min-w-[640px] text-sm">
          <thead><tr className="border-b text-left text-xs text-muted-foreground">
            <th className="px-4 py-3">{t('expiry.product')}</th><th className="px-4 py-3">{t('expiry.batch')}</th>
            <th className="px-4 py-3">{t('expiry.branch')}</th><th className="px-4 py-3 text-right">{t('expiry.qty')}</th>
            <th className="px-4 py-3">{t('expiry.expiryDate')}</th><th className="px-4 py-3">{t('expiry.daysLeft')}</th>
            <th className="px-4 py-3 text-right">{t('expiry.value')}</th>
          </tr></thead>
          <tbody>
            {q.data?.items.map((i) => (
              <tr key={i.id} className="border-b last:border-0">
                <td className="px-4 py-3"><span className="font-medium">{i.productName}</span>
                  {i.variantName ? <span className="text-muted-foreground"> ({i.variantName})</span> : null}
                  {i.sku ? <span className="block text-xs text-muted-foreground">{i.sku}</span> : null}</td>
                <td className="px-4 py-3">{i.batchNo}</td>
                <td className="px-4 py-3">{i.branchName ?? i.warehouseName ?? '—'}</td>
                <td className="px-4 py-3 text-right">{i.quantity}</td>
                <td className="px-4 py-3">{i.expiryDate}</td>
                <td className="px-4 py-3"><span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${i.daysLeft < 0 ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300' : i.daysLeft <= 30 ? 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300' : 'bg-muted'}`}>
                  {i.daysLeft < 0 ? `${t('expiry.expiredBadge')} (${Math.abs(i.daysLeft)} ${t('expiry.daysSuffix')})` : i.daysLeft === 0 ? t('expiry.todayBadge') : `${i.daysLeft} ${t('expiry.daysSuffix')}`}
                </span></td>
                <td className="px-4 py-3 text-right">{formatBDT(i.valueAtCostPoisha)}</td>
              </tr>
            ))}
            {q.data && q.data.items.length === 0 ? (
              <tr><td colSpan={7} className="px-4 py-8 text-center text-muted-foreground">{t('expiry.empty')}</td></tr>
            ) : null}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-xs text-muted-foreground">{t('expiry.hint')}</p>
    </AppShell>
  );
}
