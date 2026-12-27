'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCheck, Play } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { api, type AppNotification, type NotificationPreferenceItem } from '@/lib/api';
import { unreadNotificationTotal } from '@/lib/list-response';
import { formatNotificationText } from '@/lib/billing-format';
import { useLang, type I18nKey } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';

const TYPE_LABEL_KEYS: Record<string, I18nKey> = {
  LOW_STOCK: 'notifications.typeLowStock',
  PRODUCT_EXPIRY: 'notifications.typeProductExpiry',
  CUSTOMER_DUE: 'notifications.typeCustomerDue',
  SUPPLIER_DUE: 'notifications.typeSupplierDue',
  SUBSCRIPTION_EXPIRY: 'notifications.typeSubscriptionExpiry',
  PAYMENT_RECEIVED: 'notifications.typePaymentReceived',
  EMPLOYEE_ACTIVITY: 'notifications.typeEmployeeActivity',
};

const SEVERITY_LABEL_KEYS: Record<string, I18nKey> = {
  INFO: 'notifications.severityInfo',
  WARNING: 'notifications.severityWarning',
  CRITICAL: 'notifications.severityCritical',
};

const SEVERITY_CLASS: Record<string, string> = {
  INFO: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200',
  WARNING: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
  CRITICAL: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200',
};

function deepLink(n: AppNotification): string | null {
  switch (n.entityType) {
    case 'Product':
      return n.type === 'PRODUCT_EXPIRY' ? '/app/pharmacy' : '/app/inventory';
    case 'Customer':
      return '/app/customers';
    case 'Supplier':
      return '/app/suppliers';
    case 'Sale':
      return '/app/sales';
    case 'Subscription':
    case 'BillingPayment':
      return '/app/billing';
    case 'Employee':
    case 'SalaryPayment':
    case 'Attendance':
      return '/app/employees';
    case 'Invitation':
      return '/app/members';
    case 'Purchase':
      return '/app/purchases';
    default:
      if (n.type === 'LOW_STOCK') return '/app/inventory';
      if (n.type === 'CUSTOMER_DUE') return '/app/customers';
      if (n.type === 'SUPPLIER_DUE') return '/app/suppliers';
      if (n.type === 'SUBSCRIPTION_EXPIRY') return '/app/billing';
      if (n.type === 'PRODUCT_EXPIRY') return '/app/pharmacy';
      return null;
  }
}

const selectClass =
  'flex h-9 rounded-md border border-input bg-background px-2 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

function PreferenceRows({
  title,
  items,
  onToggle,
  disabled,
}: {
  title: string;
  items: NotificationPreferenceItem[];
  onToggle: (item: NotificationPreferenceItem, field: 'inAppEnabled' | 'emailEnabled') => void;
  disabled: boolean;
}) {
  const { t } = useLang();
  const typeLabel = (type: string): string => {
    const key = TYPE_LABEL_KEYS[type];
    return key ? t(key) : type;
  };
  return (
    <div>
      <h3 className="text-sm font-semibold">{title}</h3>
      <div className="mt-2 divide-y rounded-lg border">
        {items.map((item) => (
          <div key={item.type} className="flex flex-wrap items-center gap-4 px-3 py-2 text-sm">
            <span className="min-w-44 font-medium">{typeLabel(item.type)}</span>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={item.inAppEnabled}
                disabled={disabled}
                onChange={() => onToggle(item, 'inAppEnabled')}
              />
              {t('notifications.inApp')}
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={item.emailEnabled}
                disabled={disabled}
                onChange={() => onToggle(item, 'emailEnabled')}
              />
              {t('notifications.email')}
            </label>
            {!item.isSet && (
              <span className="text-xs text-muted-foreground">{t('notifications.defaultTag')}</span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export default function NotificationsPage() {
  const { t } = useLang();
  const ready = useProtected();
  const typeLabel = (type: string): string => {
    const key = TYPE_LABEL_KEYS[type];
    return key ? t(key) : type;
  };
  const severityLabel = (severity: string): string => {
    const key = SEVERITY_LABEL_KEYS[severity];
    return key ? t(key) : severity;
  };
  const queryClient = useQueryClient();
  const [type, setType] = useState('');
  const [severity, setSeverity] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const me = useQuery({ queryKey: ['me'], queryFn: api.me, enabled: ready });
  const isOwnerAdmin = me.data?.role === 'OWNER' || me.data?.role === 'ADMIN';

  const list = useQuery({
    queryKey: ['notifications-center', page, type, severity, unreadOnly],
    queryFn: () =>
      api.notifications(page, 20, {
        type: type || undefined,
        severity: severity || undefined,
        unreadOnly,
      }),
    enabled: ready,
  });
  const preferences = useQuery({
    queryKey: ['notification-preferences'],
    queryFn: api.notificationPreferences,
    enabled: ready,
  });
  // Same query key as the shell header badge, so the badge count and the
  // "Mark all read" enable state always come from one shared source.
  const unread = useQuery({
    queryKey: ['notifications', 'unread-count'],
    queryFn: api.unreadNotificationCount,
    enabled: ready,
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['notifications-center'] });
    void queryClient.invalidateQueries({ queryKey: ['notifications'] });
    void queryClient.invalidateQueries({ queryKey: ['notification-preferences'] });
  };
  const markRead = useMutation({
    mutationFn: api.markNotificationRead,
    onSuccess: invalidate,
    onError: (e) => setError(e instanceof Error ? e.message : t('notifications.couldNotMarkRead')),
  });
  const markAll = useMutation({
    mutationFn: api.markAllNotificationsRead,
    onSuccess: invalidate,
    onError: (e) =>
      setError(e instanceof Error ? e.message : t('notifications.couldNotMarkAllRead')),
  });
  const runChecks = useMutation({
    mutationFn: api.runNotificationChecks,
    onSuccess: (result) => {
      setNotice(
        result.created
          ? `${t('notifications.checksCompletePrefix')} ${result.created}${t('notifications.newNotificationsSuffix')}`
          : t('notifications.checksNothingNew'),
      );
      setError(null);
      invalidate();
    },
    onError: (e) => setError(e instanceof Error ? e.message : t('notifications.checksFailed')),
  });
  const savePrefs = useMutation({
    mutationFn: (input: {
      scope: 'mine' | 'tenant';
      preferences: { type: string; inAppEnabled: boolean; emailEnabled: boolean }[];
    }) => api.updateNotificationPreferences(input.scope, input.preferences),
    onSuccess: () => {
      setNotice(t('notifications.preferencesSaved'));
      setError(null);
      invalidate();
    },
    onError: (e) =>
      setError(e instanceof Error ? e.message : t('notifications.couldNotSavePreferences')),
  });

  const toggle =
    (scope: 'mine' | 'tenant', items: NotificationPreferenceItem[]) =>
    (item: NotificationPreferenceItem, field: 'inAppEnabled' | 'emailEnabled') => {
      savePrefs.mutate({
        scope,
        preferences: items.map((p) => ({
          type: p.type,
          inAppEnabled: p.type === item.type && field === 'inAppEnabled' ? !p.inAppEnabled : p.inAppEnabled,
          emailEnabled: p.type === item.type && field === 'emailEnabled' ? !p.emailEnabled : p.emailEnabled,
        })),
      });
    };

  const totalPages = list.data ? Math.max(1, Math.ceil(list.data.total / list.data.pageSize)) : 1;
  // Enabled whenever ANY source reports unread (list count, unread-count
  // endpoint behind the header badge, or unread rows on screen) — a stale
  // or failed list response must not leave the button disabled.
  const unreadTotal = unreadNotificationTotal([
    list.data?.unreadCount,
    unread.data?.unreadCount,
    list.data?.items.filter((n) => n.status === 'UNREAD').length,
  ]);

  return (
    <AppShell>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold">{t('common.notifications')}</h1>
            <p className="text-sm text-muted-foreground">{t('notifications.subtitle')}</p>
          </div>
          <div className="flex gap-2">
            {isOwnerAdmin && (
              <Button
                variant="outline"
                onClick={() => runChecks.mutate()}
                disabled={runChecks.isPending}
              >
                <Play className="mr-1.5 h-4 w-4" />
                {runChecks.isPending ? t('notifications.running') : t('notifications.runChecksNow')}
              </Button>
            )}
            <Button
              variant="outline"
              onClick={() => markAll.mutate()}
              disabled={markAll.isPending || unreadTotal === 0}
            >
              <CheckCheck className="mr-1.5 h-4 w-4" /> {t('common.markAllRead')}
            </Button>
          </div>
        </div>

        {notice && <p className="text-sm text-emerald-700 dark:text-emerald-300">{notice}</p>}
        {error && <p className="text-sm text-destructive">{error}</p>}

        <div className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4">
          <label className="space-y-1 text-sm">
            <span className="font-medium">{t('notifications.type')}</span>
            <select
              className={selectClass}
              value={type}
              onChange={(e) => {
                setType(e.target.value);
                setPage(1);
              }}
            >
              <option value="">{t('notifications.allTypes')}</option>
              {Object.entries(TYPE_LABEL_KEYS).map(([value, labelKey]) => (
                <option key={value} value={value}>
                  {t(labelKey)}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-medium">{t('notifications.severity')}</span>
            <select
              className={selectClass}
              value={severity}
              onChange={(e) => {
                setSeverity(e.target.value);
                setPage(1);
              }}
            >
              <option value="">{t('notifications.allSeverities')}</option>
              <option value="INFO">{t('notifications.severityInfo')}</option>
              <option value="WARNING">{t('notifications.severityWarning')}</option>
              <option value="CRITICAL">{t('notifications.severityCritical')}</option>
            </select>
          </label>
          <label className="flex items-center gap-2 pb-2 text-sm">
            <input
              type="checkbox"
              checked={unreadOnly}
              onChange={(e) => {
                setUnreadOnly(e.target.checked);
                setPage(1);
              }}
            />
            {t('notifications.unreadOnly')}
            {list.data || unread.data ? ` (${unreadTotal})` : ''}
          </label>
        </div>

        <section className="rounded-xl border bg-card">
          {list.isLoading && (
            <div className="space-y-2 p-4" aria-label={t('notifications.loadingNotifications')}>
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-14 animate-pulse rounded-lg bg-muted" />
              ))}
            </div>
          )}
          {list.isError && (
            <div className="p-6 text-center">
              <p className="text-destructive">{t('notifications.couldNotLoad')}</p>
              <Button className="mt-3" variant="outline" onClick={() => list.refetch()}>
                {t('notifications.retry')}
              </Button>
            </div>
          )}
          {list.data && list.data.items.length === 0 && (
            <p className="p-10 text-center text-sm text-muted-foreground">
              {t('notifications.empty')}
            </p>
          )}
          <ul className="divide-y">
            {list.data?.items.map((n) => {
              const href = deepLink(n);
              return (
                <li
                  key={n.id}
                  className={`flex flex-wrap items-start gap-3 px-4 py-3 ${
                    n.status === 'UNREAD' ? 'bg-primary/5' : ''
                  }`}
                >
                  <span
                    className={`mt-0.5 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                      SEVERITY_CLASS[n.severity] ?? SEVERITY_CLASS.INFO
                    }`}
                  >
                    {severityLabel(n.severity).toUpperCase()}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">
                      {formatNotificationText(n.title)}
                      <span className="ml-2 text-xs font-normal text-muted-foreground">
                        {typeLabel(n.type)}
                      </span>
                    </p>
                    {n.body && <p className="mt-0.5 text-sm text-muted-foreground">{formatNotificationText(n.body)}</p>}
                    <p className="mt-1 text-xs text-muted-foreground">
                      {new Date(n.createdAt).toLocaleString('en-GB', { timeZone: 'Asia/Dhaka' })}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    {href && (
                      <Link
                        href={href}
                        className="rounded-md border px-2.5 py-1.5 text-xs font-medium hover:bg-accent"
                        onClick={() => n.status === 'UNREAD' && markRead.mutate(n.id)}
                      >
                        {t('notifications.open')}
                      </Link>
                    )}
                    {n.status === 'UNREAD' && (
                      <Button
                        variant="outline"
                        className="h-8 px-2.5 text-xs"
                        onClick={() => markRead.mutate(n.id)}
                        disabled={markRead.isPending}
                      >
                        {t('notifications.markRead')}
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {totalPages > 1 && (
            <div className="flex items-center justify-between border-t px-4 py-3 text-sm">
              <Button
                variant="outline"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                {t('notifications.previous')}
              </Button>
              <span className="text-muted-foreground">
                {t('notifications.page')} {page} {t('notifications.of')} {totalPages}
              </span>
              <Button
                variant="outline"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                {t('notifications.next')}
              </Button>
            </div>
          )}
        </section>

        <section className="space-y-4 rounded-xl border bg-card p-4">
          <div>
            <h2 className="font-semibold">{t('notifications.preferencesTitle')}</h2>
            <p className="text-sm text-muted-foreground">
              {preferences.data?.note ?? t('notifications.preferencesNoteFallback')}
              {preferences.data && !preferences.data.smtpConfigured
                ? t('notifications.smtpNotConfigured')
                : ''}
            </p>
          </div>
          {preferences.isLoading && <div className="h-24 animate-pulse rounded-lg bg-muted" />}
          {preferences.isError && (
            <p className="text-sm text-destructive">{t('notifications.couldNotLoadPreferences')}</p>
          )}
          {preferences.data && (
            <>
              <PreferenceRows
                title={t('notifications.myPreferences')}
                items={preferences.data.mine}
                disabled={savePrefs.isPending}
                onToggle={toggle('mine', preferences.data.mine)}
              />
              {isOwnerAdmin && (
                <PreferenceRows
                  title={t('notifications.shopDefaults')}
                  items={preferences.data.tenantDefaults}
                  disabled={savePrefs.isPending}
                  onToggle={toggle('tenant', preferences.data.tenantDefaults)}
                />
              )}
            </>
          )}
        </section>
      </div>
    </AppShell>
  );
}
