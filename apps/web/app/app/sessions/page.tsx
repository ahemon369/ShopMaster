'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MonitorSmartphone } from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { useProtected } from '@/lib/use-protected';

function formatDate(value: string | null): string {
  if (!value) return '—';
  return new Date(value).toLocaleString('en-GB', { timeZone: 'Asia/Dhaka' });
}

export default function SessionsPage() {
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
    return (
      <main className="flex min-h-screen items-center justify-center text-sm text-muted-foreground">
        Loading sessions…
      </main>
    );
  }

  return (
    <div className="min-h-screen">
      <header className="border-b">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between px-4 sm:px-6">
          <div className="flex items-center gap-3">
            <MonitorSmartphone className="h-7 w-7 text-primary" aria-hidden />
            <p className="font-semibold">Sessions &amp; devices</p>
          </div>
          <Link href="/app" className="text-sm text-primary underline-offset-4 hover:underline">
            Back to overview
          </Link>
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl space-y-6 px-4 py-8 sm:px-6">
        <section className="rounded-lg border bg-card p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-semibold">Signed-in devices</h2>
              <p className="text-sm text-muted-foreground">
                Each login is a session. Revoking signs that device out immediately.
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => revokeOthers.mutate()}
              disabled={revokeOthers.isPending}
            >
              Sign out all other devices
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
                    {s.deviceLabel ?? 'Browser session'}
                    {s.isCurrent && (
                      <span className="ml-2 rounded-full bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary">
                        This device
                      </span>
                    )}
                  </p>
                  <p className="truncate text-sm text-muted-foreground">
                    {s.userAgent ?? 'Unknown device'}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    IP {s.ipAddress ?? '—'} · signed in {formatDate(s.createdAt)} · last used{' '}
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
                    Revoke
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {(sessions.data ?? []).length === 0 && (
            <p className="mt-4 text-sm text-muted-foreground">No active sessions found.</p>
          )}
        </section>
      </main>
    </div>
  );
}
