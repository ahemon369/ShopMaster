'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCheck, Play } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { api, type AppNotification, type NotificationPreferenceItem } from '@/lib/api';
import { useProtected } from '@/lib/use-protected';

const TYPE_LABELS: Record<string, string> = {
  LOW_STOCK: 'Low stock',
  PRODUCT_EXPIRY: 'Product expiry',
  CUSTOMER_DUE: 'Customer due',
  SUPPLIER_DUE: 'Supplier due',
  SUBSCRIPTION_EXPIRY: 'Subscription expiry',
  PAYMENT_RECEIVED: 'Payment received',
  EMPLOYEE_ACTIVITY: 'Employee activity',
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
  return (
    <div>
      <h3 className="text-sm font-semibold">{title}</h3>
      <div className="mt-2 divide-y rounded-lg border">
        {items.map((item) => (
          <div key={item.type} className="flex flex-wrap items-center gap-4 px-3 py-2 text-sm">
            <span className="min-w-44 font-medium">{TYPE_LABELS[item.type] ?? item.type}</span>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={item.inAppEnabled}
                disabled={disabled}
                onChange={() => onToggle(item, 'inAppEnabled')}
              />
              In-app
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={item.emailEnabled}
                disabled={disabled}
                onChange={() => onToggle(item, 'emailEnabled')}
              />
              Email
            </label>
            {!item.isSet && <span className="text-xs text-muted-foreground">default</span>}
          </div>
        ))}
      </div>
    </div>
  );
}

export default function NotificationsPage() {
  const ready = useProtected();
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

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['notifications-center'] });
    void queryClient.invalidateQueries({ queryKey: ['notifications'] });
    void queryClient.invalidateQueries({ queryKey: ['notification-preferences'] });
  };
  const markRead = useMutation({
    mutationFn: api.markNotificationRead,
    onSuccess: invalidate,
    onError: (e) => setError(e instanceof Error ? e.message : 'Could not mark read'),
  });
  const markAll = useMutation({
    mutationFn: api.markAllNotificationsRead,
    onSuccess: invalidate,
    onError: (e) => setError(e instanceof Error ? e.message : 'Could not mark all read'),
  });
  const runChecks = useMutation({
    mutationFn: api.runNotificationChecks,
    onSuccess: (result) => {
      setNotice(
        result.created
          ? `Checks complete — ${result.created} new notification(s) created.`
          : 'Checks complete — nothing new (today’s digests were already sent).',
      );
      setError(null);
      invalidate();
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'Checks failed'),
  });
  const savePrefs = useMutation({
    mutationFn: (input: {
      scope: 'mine' | 'tenant';
      preferences: { type: string; inAppEnabled: boolean; emailEnabled: boolean }[];
    }) => api.updateNotificationPreferences(input.scope, input.preferences),
    onSuccess: () => {
      setNotice('Preferences saved.');
      setError(null);
      invalidate();
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'Could not save preferences'),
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

  return (
    <AppShell>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold">Notifications</h1>
            <p className="text-sm text-muted-foreground">
              Low stock, expiry, dues, subscription, payments and employee activity. Daily digest
              runs 08:00 (Asia/Dhaka).
            </p>
          </div>
          <div className="flex gap-2">
            {isOwnerAdmin && (
              <Button
                variant="outline"
                onClick={() => runChecks.mutate()}
                disabled={runChecks.isPending}
              >
                <Play className="mr-1.5 h-4 w-4" />
                {runChecks.isPending ? 'Running…' : 'Run checks now'}
              </Button>
            )}
            <Button
              variant="outline"
              onClick={() => markAll.mutate()}
              disabled={markAll.isPending || !list.data?.unreadCount}
            >
              <CheckCheck className="mr-1.5 h-4 w-4" /> Mark all read
            </Button>
          </div>
        </div>

        {notice && <p className="text-sm text-emerald-700 dark:text-emerald-300">{notice}</p>}
        {error && <p className="text-sm text-destructive">{error}</p>}

        <div className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4">
          <label className="space-y-1 text-sm">
            <span className="font-medium">Type</span>
            <select
              className={selectClass}
              value={type}
              onChange={(e) => {
                setType(e.target.value);
                setPage(1);
              }}
            >
              <option value="">All types</option>
              {Object.entries(TYPE_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-medium">Severity</span>
            <select
              className={selectClass}
              value={severity}
              onChange={(e) => {
                setSeverity(e.target.value);
                setPage(1);
              }}
            >
              <option value="">All severities</option>
              <option value="INFO">Info</option>
              <option value="WARNING">Warning</option>
              <option value="CRITICAL">Critical</option>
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
            Unread only
            {list.data ? ` (${list.data.unreadCount})` : ''}
          </label>
        </div>

        <section className="rounded-xl border bg-card">
          {list.isLoading && (
            <div className="space-y-2 p-4" aria-label="Loading notifications">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-14 animate-pulse rounded-lg bg-muted" />
              ))}
            </div>
          )}
          {list.isError && (
            <div className="p-6 text-center">
              <p className="text-destructive">Could not load notifications.</p>
              <Button className="mt-3" variant="outline" onClick={() => list.refetch()}>
                Retry
              </Button>
            </div>
          )}
          {list.data && list.data.items.length === 0 && (
            <p className="p-10 text-center text-sm text-muted-foreground">
              Nothing here — shop events like low stock, dues and payments will appear as they
              happen.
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
                    {n.severity}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">
                      {n.title}
                      <span className="ml-2 text-xs font-normal text-muted-foreground">
                        {TYPE_LABELS[n.type] ?? n.type}
                      </span>
                    </p>
                    {n.body && <p className="mt-0.5 text-sm text-muted-foreground">{n.body}</p>}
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
                        Open
                      </Link>
                    )}
                    {n.status === 'UNREAD' && (
                      <Button
                        variant="outline"
                        className="h-8 px-2.5 text-xs"
                        onClick={() => markRead.mutate(n.id)}
                        disabled={markRead.isPending}
                      >
                        Mark read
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
                Previous
              </Button>
              <span className="text-muted-foreground">
                Page {page} of {totalPages}
              </span>
              <Button
                variant="outline"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                Next
              </Button>
            </div>
          )}
        </section>

        <section className="space-y-4 rounded-xl border bg-card p-4">
          <div>
            <h2 className="font-semibold">Notification preferences</h2>
            <p className="text-sm text-muted-foreground">
              {preferences.data?.note ??
                'In-app is on by default; email is off unless SMTP is configured.'}
              {preferences.data && !preferences.data.smtpConfigured
                ? ' SMTP is not configured, so email stays off in practice — nothing is marked sent.'
                : ''}
            </p>
          </div>
          {preferences.isLoading && <div className="h-24 animate-pulse rounded-lg bg-muted" />}
          {preferences.isError && (
            <p className="text-sm text-destructive">Could not load preferences.</p>
          )}
          {preferences.data && (
            <>
              <PreferenceRows
                title="My preferences"
                items={preferences.data.mine}
                disabled={savePrefs.isPending}
                onToggle={toggle('mine', preferences.data.mine)}
              />
              {isOwnerAdmin && (
                <PreferenceRows
                  title="Shop defaults (all members)"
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
