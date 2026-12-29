'use client';

import { formatBDT } from '@shopmaster/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { api, type InventoryInsightRow } from '@/lib/api';
import { useLang, type I18nKey } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { useSessionStore } from '@/stores/session';

type Tab = 'dead' | 'reorder' | 'fast';
const DEAD_WINDOWS = [30, 60, 90];

export default function InventoryInsightsPage() {
  const { t } = useLang();
  const ready = useProtected();
  const queryClient = useQueryClient();
  const branchId = useSessionStore((s) => s.branchId);
  const [tab, setTab] = useState<Tab>('dead');
  const [deadDays, setDeadDays] = useState(60);
  const [leadDays, setLeadDays] = useState(7);
  const [safetyDays, setSafetyDays] = useState(3);
  const [coverDays, setCoverDays] = useState(14);
  const [draftMsg, setDraftMsg] = useState<string | null>(null);
  const params = {
    branchId: branchId ?? undefined,
    deadDays,
    leadDays,
    safetyDays,
    coverDays,
  };
  const q = useQuery({
    queryKey: ['inventory-insights', branchId ?? 'all', deadDays, leadDays, safetyDays, coverDays],
    queryFn: () => api.inventoryInsights(params),
    enabled: ready,
  });
  const download = useMutation({
    mutationFn: (type: 'dead' | 'reorder') => api.exportInsightsCsv(type, params),
  });
  // Reorder rows grouped by known supplier -> one purchase draft each,
  // using the existing purchases flow (status DRAFT, nothing received).
  const supplierGroups = useMemo(() => {
    const groups = new Map<
      string,
      { supplierId: string; supplierName: string; rows: InventoryInsightRow[] }
    >();
    for (const r of q.data?.reorder ?? []) {
      if (!r.supplierId) continue;
      const g = groups.get(r.supplierId) ?? {
        supplierId: r.supplierId,
        supplierName: r.supplierName ?? '',
        rows: [],
      };
      g.rows.push(r);
      groups.set(r.supplierId, g);
    }
    return [...groups.values()];
  }, [q.data]);
  const createDraft = useMutation({
    mutationFn: (group: (typeof supplierGroups)[number]) =>
      api.createPurchase({
        supplierId: group.supplierId,
        branchId: branchId ?? q.data?.mainBranchId ?? undefined,
        status: 'DRAFT',
        note: 'Reorder suggestion (dead stock & reorder insights)',
        items: group.rows.map((r) => ({
          productId: r.productId,
          variantId: r.variantId ?? undefined,
          quantity: r.suggestedQty,
          unitCost:
            r.lastUnitCostPoisha !== null ? r.lastUnitCostPoisha / 100 : r.costPricePoisha / 100,
        })),
      }),
    onSuccess: (purchase, group) => {
      setDraftMsg(
        `${t('insights.draftCreated')}: ${group.supplierName} · ${purchase.purchaseNo ?? purchase.id}`,
      );
      void queryClient.invalidateQueries({ queryKey: ['purchases'] });
    },
  });

  const sum = q.data?.summary;
  const cards = sum
    ? [
        {
          label: t('insights.deadValue'),
          value: formatBDT(sum.deadStockValuePoisha),
          sub: `${sum.deadUnits} ${t('insights.units')}`,
          tone: 'text-red-600 dark:text-red-400',
        },
        {
          label: t('insights.deadSkus'),
          value: String(sum.deadSkus),
          sub: `${deadDays} ${t('insights.days')}`,
          tone: '',
        },
        {
          label: t('insights.reorderCount'),
          value: String(sum.reorderCount),
          sub: `${leadDays}+${safetyDays} ${t('insights.days')}`,
          tone: 'text-amber-600 dark:text-amber-400',
        },
        {
          label: t('insights.reorderCost'),
          value: formatBDT(sum.estimatedReorderCostPoisha),
          sub: `${coverDays} ${t('insights.days')}`,
          tone: '',
        },
      ]
    : [];
  const suggestionKey = (s: InventoryInsightRow['suggestion']): I18nKey =>
    s === 'CLEARANCE'
      ? 'insights.suggestClearance'
      : s === 'DISCOUNT'
        ? 'insights.suggestDiscount'
        : 'insights.suggestPromote';
  const productCell = (r: InventoryInsightRow) => (
    <td className="px-4 py-3">
      <span className="font-medium">{r.productName}</span>
      {r.variantName ? <span className="text-muted-foreground"> ({r.variantName})</span> : null}
      <span className="block text-xs text-muted-foreground">
        {[r.sku, r.categoryName].filter(Boolean).join(' · ')}
      </span>
    </td>
  );
  const numberInput = (
    label: string,
    value: number,
    set: (n: number) => void,
    min: number,
    max: number,
  ) => (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <input
        type="number"
        min={min}
        max={max}
        value={value}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (Number.isFinite(n)) set(Math.min(max, Math.max(min, Math.trunc(n))));
        }}
        className="min-h-10 w-20 rounded-lg border bg-background px-2 py-1.5 text-base sm:text-sm"
      />
    </label>
  );

  return (
    <AppShell>
      <h1 className="text-2xl font-semibold tracking-tight">{t('insights.title')}</h1>
      <p className="mt-1 text-sm text-muted-foreground">{t('insights.subtitle')}</p>
      <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {cards.map((c) => (
          <div key={c.label} className="rounded-xl border bg-card p-4">
            <p className="text-xs text-muted-foreground">{c.label}</p>
            <p className={`mt-1 text-xl font-semibold ${c.tone}`}>{c.value}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{c.sub}</p>
          </div>
        ))}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border bg-card p-3">
        <div className="flex flex-wrap gap-1" role="tablist" aria-label={t('insights.noSaleDays')}>
          {DEAD_WINDOWS.map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => setDeadDays(d)}
              className={`min-h-10 rounded-lg px-3 py-2 text-sm font-medium ${deadDays === d ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}
            >
              {t('insights.noSaleDays')} {d} {t('insights.days')}
            </button>
          ))}
        </div>
        {numberInput(t('insights.leadDays'), leadDays, setLeadDays, 1, 60)}
        {numberInput(t('insights.safetyDays'), safetyDays, setSafetyDays, 0, 30)}
        {numberInput(t('insights.coverDays'), coverDays, setCoverDays, 1, 90)}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-1 rounded-xl border bg-card p-1" role="tablist">
          {(
            [
              ['dead', 'insights.deadTab'],
              ['reorder', 'insights.reorderTab'],
              ['fast', 'insights.fastTab'],
            ] as [Tab, I18nKey][]
          ).map(([value, labelKey]) => (
            <button
              key={value}
              type="button"
              onClick={() => setTab(value)}
              className={`min-h-10 rounded-lg px-3 py-2 text-sm font-medium ${tab === value ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}
            >
              {t(labelKey)}
            </button>
          ))}
        </div>
        {tab !== 'fast' ? (
          <button
            type="button"
            disabled={download.isPending}
            onClick={() => download.mutate(tab)}
            className="min-h-10 rounded-lg border bg-card px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-50"
          >
            {t('insights.exportCsv')}
          </button>
        ) : null}
      </div>

      {q.isError ? (
        <p className="mt-4 text-sm text-destructive">{(q.error as Error).message}</p>
      ) : null}
      {draftMsg ? (
        <p className="mt-4 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
          {draftMsg}{' '}
          <Link href="/app/purchases" className="font-medium underline">
            {t('nav.purchases')}
          </Link>
        </p>
      ) : null}
      {createDraft.isError ? (
        <p className="mt-4 text-sm text-destructive">{(createDraft.error as Error).message}</p>
      ) : null}

      {tab === 'reorder' && supplierGroups.length > 0 ? (
        <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border bg-card p-3">
          <span className="text-sm text-muted-foreground">
            {t('insights.draftDestination')}: {branchId ? '' : (q.data?.mainBranchName ?? '')}
          </span>
          {supplierGroups.map((g) => (
            <button
              key={g.supplierId}
              type="button"
              disabled={createDraft.isPending}
              onClick={() => createDraft.mutate(g)}
              className="min-h-10 rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
            >
              {t('insights.createDraft')} · {g.supplierName} ({g.rows.length})
            </button>
          ))}
        </div>
      ) : null}
      {tab === 'reorder' && (q.data?.reorder ?? []).some((r) => !r.supplierId) ? (
        <p className="mt-3 text-xs text-muted-foreground">{t('insights.noSupplierHint')}</p>
      ) : null}

      <div className="mt-4 overflow-x-auto rounded-xl border bg-card">
        {tab === 'dead' ? (
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="border-b text-left text-xs text-muted-foreground">
                <th className="px-4 py-3">{t('insights.product')}</th>
                <th className="px-4 py-3 text-right">{t('insights.stock')}</th>
                <th className="px-4 py-3">{t('insights.lastSale')}</th>
                <th className="px-4 py-3 text-right">{t('insights.idleDays')}</th>
                <th className="px-4 py-3 text-right">{t('insights.value')}</th>
                <th className="px-4 py-3">{t('insights.suggestion')}</th>
              </tr>
            </thead>
            <tbody>
              {q.data?.deadStock.map((r) => (
                <tr key={`${r.productId}|${r.variantId ?? ''}`} className="border-b last:border-0">
                  {productCell(r)}
                  <td className="px-4 py-3 text-right">{r.stock}</td>
                  <td className="px-4 py-3">{r.lastSaleDate ?? t('insights.neverSold')}</td>
                  <td className="px-4 py-3 text-right">{r.daysSinceLastSale ?? r.ageDays}</td>
                  <td className="px-4 py-3 text-right">{formatBDT(r.deadValuePoisha)}</td>
                  <td className="px-4 py-3">
                    <span
                      className={`rounded-full px-2.5 py-1 text-xs font-semibold ${r.suggestion === 'CLEARANCE' ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300' : r.suggestion === 'DISCOUNT' ? 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300' : 'bg-muted'}`}
                    >
                      {t(suggestionKey(r.suggestion))}
                    </span>
                  </td>
                </tr>
              ))}
              {q.data && q.data.deadStock.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-muted-foreground">
                    {t('insights.emptyDead')}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        ) : (
          <table className="w-full min-w-[760px] text-sm">
            <thead>
              <tr className="border-b text-left text-xs text-muted-foreground">
                <th className="px-4 py-3">{t('insights.product')}</th>
                <th className="px-4 py-3 text-right">{t('insights.stock')}</th>
                <th className="px-4 py-3 text-right">{t('insights.sold30')}</th>
                <th className="px-4 py-3 text-right">{t('insights.velocity')}</th>
                <th className="px-4 py-3 text-right">{t('insights.daysLeft')}</th>
                <th className="px-4 py-3 text-right">{t('insights.reorderPoint')}</th>
                <th className="px-4 py-3 text-right">{t('insights.suggestedQty')}</th>
                <th className="px-4 py-3">{t('insights.supplier')}</th>
                <th className="px-4 py-3 text-right">{t('insights.estCost')}</th>
              </tr>
            </thead>
            <tbody>
              {(tab === 'reorder' ? q.data?.reorder : q.data?.fastMovers)?.map((r) => (
                <tr key={`${r.productId}|${r.variantId ?? ''}`} className="border-b last:border-0">
                  {productCell(r)}
                  <td className="px-4 py-3 text-right">{r.stock}</td>
                  <td className="px-4 py-3 text-right">{r.soldLast30Days}</td>
                  <td className="px-4 py-3 text-right">{r.velocityPerDay}</td>
                  <td className="px-4 py-3 text-right">
                    <span
                      className={`rounded-full px-2.5 py-1 text-xs font-semibold ${r.daysOfStockLeft !== null && r.daysOfStockLeft <= leadDays ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300' : r.needsReorder ? 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300' : 'bg-muted'}`}
                    >
                      {r.daysOfStockLeft ?? '—'}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right">{r.reorderPoint}</td>
                  <td className="px-4 py-3 text-right font-medium">
                    {r.needsReorder ? r.suggestedQty : '—'}
                  </td>
                  <td className="px-4 py-3">{r.supplierName ?? t('insights.unknownSupplier')}</td>
                  <td className="px-4 py-3 text-right">
                    {r.needsReorder ? formatBDT(r.estimatedReorderCostPoisha) : '—'}
                  </td>
                </tr>
              ))}
              {q.data && (tab === 'reorder' ? q.data.reorder : q.data.fastMovers).length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-8 text-center text-muted-foreground">
                    {tab === 'reorder' ? t('insights.emptyReorder') : t('insights.emptyFast')}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        )}
      </div>
      <p className="mt-3 text-xs text-muted-foreground">{t('insights.hint')}</p>
    </AppShell>
  );
}
