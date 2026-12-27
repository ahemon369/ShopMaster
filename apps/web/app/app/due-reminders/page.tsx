'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageCircle } from 'lucide-react';
import { useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { taka } from '@/components/receipt';
import { Button } from '@/components/ui/button';
import { api, type DueReminderItem } from '@/lib/api';
import { useLang } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { whatsAppLink } from '@/lib/whatsapp';
import { formatDhakaDate } from '../../../lib/datetime';

export default function DueRemindersPage() {
  const ready = useProtected();
  const { t, lang } = useLang();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const data = useQuery({
    queryKey: ['due-reminders', filter],
    queryFn: () => api.dueReminders(filter || undefined),
    enabled: ready,
  });

  const mark = useMutation({
    mutationFn: (id: string) => api.markDueReminded(id),
    onSuccess: () => {
      setNotice(t('due.marked'));
      queryClient.invalidateQueries({ queryKey: ['due-reminders'] });
    },
    onError: (e: Error) => setError(e.message),
  });

  const message = (item: DueReminderItem) => {
    const shop = data.data?.shopName;
    const inv = item.oldestInvoiceNo ? ` (${item.oldestInvoiceNo}, ${item.oldestInvoiceDate})` : '';
    return lang === 'bn'
      ? `আসসালামু আলাইকুম ${item.name}, ${shop ? `${shop} থেকে ` : ''}আপনার বাকি ${taka(item.dueAmount)}${inv}। সময় করে পরিশোধ করলে উপকৃত হবো। ধন্যবাদ!`
      : `Assalamu alaikum ${item.name}, your due at ${shop ?? 'our shop'} is ${taka(item.dueAmount)}${inv}. Please pay at your convenience. Thank you!`;
  };

  const summary = data.data?.summary;
  const cards = [
    { label: t('due.totalDue'), value: summary ? taka(summary.totalDue) : '—' },
    { label: t('due.customersWithDue'), value: summary ? String(summary.customersWithDue) : '—' },
    {
      label: t('due.due30Plus'),
      value: summary ? `${taka(summary.due30Plus)} (${summary.customers30Plus})` : '—',
    },
  ];
  const filters = [
    { value: '', label: t('due.filterAll') },
    { value: '7', label: t('due.filter7') },
    { value: '30', label: t('due.filter30') },
  ];

  return (
    <AppShell>
      <div className="space-y-4 p-4 sm:p-6">
        <div>
          <h1 className="text-xl font-semibold">{t('due.title')}</h1>
          <p className="text-sm text-muted-foreground">{t('due.subtitle')}</p>
        </div>
        {notice && <p className="text-sm text-emerald-600">{notice}</p>}
        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {cards.map((c) => (
            <div key={c.label} className="rounded-lg border p-4">
              <p className="text-sm text-muted-foreground">{c.label}</p>
              <p className="text-lg font-semibold">{c.value}</p>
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
          <p className="text-sm text-muted-foreground">{t('due.empty')}</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="p-3">{t('due.customer')}</th>
                  <th className="p-3">{t('due.amount')}</th>
                  <th className="p-3">{t('due.oldestInvoice')}</th>
                  <th className="p-3">{t('due.age')}</th>
                  <th className="p-3">{t('due.lastPayment')}</th>
                  <th className="p-3">{t('due.reminders')}</th>
                  <th className="p-3" />
                </tr>
              </thead>
              <tbody>
                {data.data.items.map((item) => {
                  const link = whatsAppLink(item.phone, message(item));
                  return (
                    <tr key={item.customerId} className="border-b last:border-0">
                      <td className="p-3">
                        <div className="font-medium">{item.name}</div>
                        <div className="text-muted-foreground">{item.phone ?? t('due.noPhone')}</div>
                      </td>
                      <td className="p-3 font-medium">{taka(item.dueAmount)}</td>
                      <td className="p-3">
                        {item.oldestInvoiceNo ?? t('due.opening')}
                        <div className="text-muted-foreground">{item.oldestInvoiceDate}</div>
                      </td>
                      <td className="p-3">
                        <span
                          className={
                            item.ageDays >= 30
                              ? 'rounded bg-red-100 px-2 py-0.5 text-red-800 dark:bg-red-950 dark:text-red-200'
                              : item.ageDays >= 7
                                ? 'rounded bg-amber-100 px-2 py-0.5 text-amber-800 dark:bg-amber-950 dark:text-amber-200'
                                : ''
                          }
                        >
                          {item.ageDays} {t('due.days')}
                        </span>
                      </td>
                      <td className="p-3">{item.lastPaymentDate ?? '—'}</td>
                      <td className="p-3">
                        {item.reminderCount}
                        <div className="text-muted-foreground">
                          {item.lastRemindedAt
                            ? formatDhakaDate(item.lastRemindedAt)
                            : t('due.never')}
                        </div>
                      </td>
                      <td className="p-3">
                        <div className="flex flex-wrap gap-2">
                          {link ? (
                            <Button type="button" size="sm" asChild>
                              <a
                                href={link}
                                target="_blank"
                                rel="noreferrer"
                                onClick={() => mark.mutate(item.customerId)}
                              >
                                <MessageCircle className="mr-1 h-4 w-4" />
                                {t('due.whatsapp')}
                              </a>
                            </Button>
                          ) : (
                            <Button type="button" size="sm" variant="outline" disabled>
                              {t('due.noPhone')}
                            </Button>
                          )}
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={mark.isPending}
                            onClick={() => mark.mutate(item.customerId)}
                          >
                            {t('due.markReminded')}
                          </Button>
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
