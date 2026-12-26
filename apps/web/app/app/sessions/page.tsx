'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { useLang } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';

function formatDate(value: string | null): string {
  if (!value) return '—';
  return new Date(value).toLocaleString('en-GB', { timeZone: 'Asia/Dhaka' });
}

export default function SessionsPage() {
  const { t } = useLang();
  const ready = useProtected();
  const queryClient = useQueryClient();
  const sessions = useQuery({
    queryKey: ['sessions'],
    queryFn: api.sessions,
    enabled: ready,
  });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['sessions'] });
  const revoke = useMutation({ mutationFn: api.revokeSession, onSuccess: invalidate });
  const revokeOthers = useMutation({
    mutationFn: api.revokeOtherSessions,
    onSuccess: invalidate,
  });

  if (!ready || sessions.isLoading) {
    // Inside the shell so nav/topbar stay put while sessions load
    // (AppShell shows its own loading state until auth is ready).
    return (
      <AppShell>
        <p className="py-10 text-center text-sm text-muted-foreground">{t('sessions.loading')}</p>
      </AppShell>
    );
  }

  return (
    <AppShell>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{t('sessions.title')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('sessions.subtitle')}</p>
      </div>
        <section className="rounded-lg border bg-card p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-semibold">{t('sessions.signedInDevices')}</h2>
              <p className="text-sm text-muted-foreground">{t('sessions.subtitle')}</p>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => revokeOthers.mutate()}
              disabled={revokeOthers.isPending}
            >
              {t('sessions.signOutOthers')}
            </Button>
          </div>
          {sessions.isError && (
            <p
              role="alert"
              className="mt-4 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              {(sessions.error as Error).message}
            </p>
          )}
          <ul className="mt-4 divide-y">
            {(sessions.data ?? []).map((s) => (
              <li
                key={s.familyId}
                className="flex flex-wrap items-center justify-between gap-3 py-4"
              >
                <div className="min-w-0">
                  <p className="font-medium">
                    {s.deviceLabel ?? t('sessions.browserSession')}
                    {s.isCurrent && (
                      <span className="ml-2 rounded-full bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary">
                        {t('sessions.thisDevice')}
                      </span>
                    )}
                  </p>
                  <p className="truncate text-sm text-muted-foreground">
                    {s.userAgent ?? t('sessions.unknownDevice')}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    IP {s.ipAddress ?? '—'} · {t('sessions.signedIn')} {formatDate(s.createdAt)} ·{' '}
                    {t('sessions.lastUsed')}{' '}
                    {formatDate(s.lastUsedAt)}
                  </p>
                </div>
                {!s.isCurrent && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => revoke.mutate(s.familyId)}
                    disabled={revoke.isPending}
                  >
                    {t('sessions.revoke')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {(sessions.data ?? []).length === 0 && (
            <p className="mt-4 text-sm text-muted-foreground">{t('sessions.empty')}</p>
          )}
        </section>
    </AppShell>
  );
}
