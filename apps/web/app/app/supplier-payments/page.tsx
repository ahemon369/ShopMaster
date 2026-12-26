'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageCircle, Phone } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { taka } from '@/components/receipt';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api, type SupplierScheduleItem } from '@/lib/api';
import { useLang } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { whatsAppLink } from '@/lib/whatsapp';

export default function SupplierPaymentsPage() {
  const ready = useProtected();
  const { t, lang } = useLang();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, { date: string; note: string }>>({});

  const data = useQuery({
    queryKey: ['supplier-payments', filter],
    queryFn: () => api.supplierPaymentSchedule(filter || undefined),
    enabled: ready,
  });

  const save = useMutation({
    mutationFn: (item: SupplierScheduleItem) => {
      const draft = drafts[item.supplierId] ?? {
        date: item.promisedPaymentDate ?? '',
        note: item.promisedPaymentNote ?? '',
      };
      return api.updateSupplierPromise(item.supplierId, {
        promisedPaymentDate: draft.date || null,
        promisedPaymentNote: draft.note.trim() || null,
      });
    },
    onSuccess: () => {
      setNotice(t('spay.saved'));
      setError(null);
      queryClient.invalidateQueries({ queryKey: ['supplier-payments'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (e: Error) => setError(e.message),
  });

  const message = (item: SupplierScheduleItem) =>
    lang === 'bn'
      ? `আসসালামু আলাইকুম ${item.name}, আপনার বাকি ${taka(item.dueAmount)} আমরা ${item.effectiveDueDate} তারিখে পরিশোধ করবো ইনশাআল্লাহ। ধন্যবাদ!`
      : `Assalamu alaikum ${item.name}, we will pay your due ${taka(item.dueAmount)} by ${item.effectiveDueDate} in shaa Allah. Thank you!`;

  const summary = data.data?.summary;
  const cards = [
    { label: t('spay.totalDue'), value: summary ? taka(summary.totalDue) : '—' },
    { label: t('spay.suppliersWithDue'), value: summary ? String(summary.suppliersWithDue) : '—' },
    {
      label: t('spay.overdue'),
      value: summary ? `${taka(summary.overdueAmount)} (${summary.overdueCount})` : '—',
    },
    {
      label: t('spay.dueThisWeek'),
      value: summary ? `${taka(summary.dueThisWeekAmount)} (${summary.dueThisWeekCount})` : '—',
    },
  ];
  const filters = [
    { value: '', label: t('spay.filterAll') },
    { value: 'overdue', label: t('spay.filterOverdue') },
    { value: '7', label: t('spay.filter7') },
    { value: '30', label: t('spay.filter30') },
  ];

  return (
    <AppShell>
      <div className="space-y-4 p-4 sm:p-6">
        <div>
          <h1 className="text-xl font-semibold">{t('spay.title')}</h1>
          <p className="text-sm text-muted-foreground">{t('spay.subtitle')}</p>
        </div>
        {notice && <p className="text-sm text-emerald-600">{notice}</p>}
        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {cards.map((c) => (
            <div key={c.label} className="min-w-0 rounded-lg border p-4">
              <p className="text-sm text-muted-foreground">{c.label}</p>
              <p className="truncate text-lg font-semibold">{c.value}</p>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          {filters.map((f) => (
            <Button
              key={f.value}
              type="button"
              size="sm"
              variant={filter === f.value ? 'default' : 'outline'}
              onClick={() => setFilter(f.value)}
            >
              {f.label}
            </Button>
          ))}
        </div>
        {data.isLoading ? (
          <p className="text-sm text-muted-foreground">…</p>
        ) : !data.data?.items.length ? (
          <p className="text-sm text-muted-foreground">{t('spay.empty')}</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full min-w-[900px] text-sm">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="p-3">{t('spay.supplier')}</th>
                  <th className="p-3">{t('spay.amount')}</th>
                  <th className="p-3">{t('spay.oldestPurchase')}</th>
                  <th className="p-3">{t('spay.dueDate')}</th>
                  <th className="p-3">{t('spay.promised')}</th>
                  <th className="p-3" />
                </tr>
              </thead>
              <tbody>
                {data.data.items.map((item) => {
                  const link = whatsAppLink(item.phone, message(item));
                  const draft = drafts[item.supplierId] ?? {
                    date: item.promisedPaymentDate ?? '',
                    note: item.promisedPaymentNote ?? '',
                  };
                  const setDraft = (patch: Partial<typeof draft>) =>
                    setDrafts((d) => ({ ...d, [item.supplierId]: { ...draft, ...patch } }));
                  return (
                    <tr key={item.supplierId} className="border-b last:border-0">
                      <td className="p-3">
                        <div className="font-medium">{item.name}</div>
                        <div className="text-muted-foreground">
                          {item.contactPerson ? `${item.contactPerson} · ` : ''}
                          {item.phone ?? t('spay.noPhone')}
                        </div>
                        <div className="text-muted-foreground">
                          {t('spay.lastPayment')}: {item.lastPaymentDate ?? '—'}
                        </div>
                      </td>
                      <td className="p-3 font-medium">{taka(item.dueAmount)}</td>
                      <td className="p-3">
                        {item.oldestPurchaseNo ?? t('spay.opening')}
                        <div className="text-muted-foreground">
                          {item.oldestPurchaseDate} · {item.ageDays} {t('spay.days')}
                        </div>
                      </td>
                      <td className="p-3">
                        <span
                          className={
                            item.daysUntilDue < 0
                              ? 'rounded bg-red-100 px-2 py-0.5 text-red-800 dark:bg-red-950 dark:text-red-200'
                              : item.daysUntilDue <= 7
                                ? 'rounded bg-amber-100 px-2 py-0.5 text-amber-800 dark:bg-amber-950 dark:text-amber-200'
                                : ''
                          }
                        >
                          {item.effectiveDueDate}
                          {item.daysUntilDue < 0
                            ? ` · ${t('spay.overdueBadge')} ${Math.abs(item.daysUntilDue)} ${t('spay.days')}`
                            : ` · ${t('spay.dueIn')} ${item.daysUntilDue} ${t('spay.days')}`}
                        </span>
                      </td>
                      <td className="p-3">
                        <div className="flex min-w-[220px] flex-col gap-1">
                          <Input
                            type="date"
                            aria-label={t('spay.promised')}
                            value={draft.date}
                            onChange={(e) => setDraft({ date: e.target.value })}
                          />
                          <div className="flex gap-1">
                            <Input
                              aria-label={t('spay.note')}
                              placeholder={t('spay.note')}
                              value={draft.note}
                              onChange={(e) => setDraft({ note: e.target.value })}
                            />
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={save.isPending}
                              onClick={() => save.mutate(item)}
                            >
                              {t('spay.save')}
                            </Button>
                          </div>
                        </div>
                      </td>
                      <td className="p-3">
                        <div className="flex flex-wrap gap-2">
                          <Button type="button" size="sm" asChild>
                            <Link href={`/app/suppliers?supplier=${item.supplierId}`}>
                              {t('spay.payNow')}
                            </Link>
                          </Button>
                          {link && (
                            <Button type="button" size="sm" variant="outline" asChild>
                              <a href={link} target="_blank" rel="noreferrer">
                                <MessageCircle className="mr-1 h-4 w-4" />
                                {t('spay.whatsapp')}
                              </a>
                            </Button>
                          )}
                          {item.phone && (
                            <Button type="button" size="sm" variant="outline" asChild>
                              <a href={`tel:${item.phone}`}>
                                <Phone className="mr-1 h-4 w-4" />
                                {t('spay.call')}
                              </a>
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
      </div>
    </AppShell>
  );
}
