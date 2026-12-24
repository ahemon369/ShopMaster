'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { Building2, LogOut, Store, UserRound } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { useSessionStore } from '@/stores/session';

/**
 * Protected app shell (Phase 1). Access token lives in memory only, so on
 * page load we exchange the httpOnly refresh cookie for a fresh token
 * (refresh-on-load); if that fails, the user is sent to /login.
 */
export default function AppShellPage() {
  const router = useRouter();
  const accessToken = useSessionStore((s) => s.accessToken);
  const [bootstrapped, setBootstrapped] = useState(false);

  useEffect(() => {
    if (accessToken) {
      setBootstrapped(true);
      return;
    }
    let cancelled = false;
    api
      .refresh()
      .then(() => {
        if (!cancelled) setBootstrapped(true);
      })
      .catch(() => {
        if (!cancelled) router.replace('/login');
      });
    return () => {
      cancelled = true;
    };
  }, [accessToken, router]);

  const me = useQuery({
    queryKey: ['me'],
    queryFn: api.me,
    enabled: bootstrapped && Boolean(accessToken),
  });

  const resend = useMutation({ mutationFn: () => api.resendVerification(me.data!.user.email) });
  const logout = useMutation({
    mutationFn: api.logout,
    onSettled: () => router.replace('/login'),
  });

  if (!bootstrapped || me.isLoading) {
    return (
      <main className="flex min-h-screen items-center justify-center text-sm text-muted-foreground">
        Loading your shop…
      </main>
    );
  }

  if (me.isError || !me.data) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-4 px-6 text-center">
        <p className="text-sm text-destructive">Could not load your shop. Please login again.</p>
        <Button onClick={() => router.replace('/login')}>Go to login</Button>
      </main>
    );
  }

  const { user, tenant, role, branches } = me.data;

  return (
    <div className="min-h-screen">
      <header className="border-b">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between px-4 sm:px-6">
          <div className="flex items-center gap-3">
            <Store className="h-7 w-7 text-primary" aria-hidden />
            <div className="leading-tight">
              <p className="font-semibold">{tenant.name}</p>
              <p className="text-xs text-muted-foreground">
                {tenant.shopType} · {tenant.status}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <div className="hidden text-right leading-tight sm:block">
              <p className="text-sm font-medium">{user.fullName}</p>
              <p className="text-xs text-muted-foreground">
                {user.email} · {role}
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => logout.mutate()}
              disabled={logout.isPending}
            >
              <LogOut className="mr-2 h-4 w-4" aria-hidden />
              Logout
            </Button>
          </div>
        </div>
      </header>

      <nav className="border-b bg-muted/40">
        <div className="mx-auto flex w-full max-w-6xl gap-1 px-4 py-2 sm:px-6">
          <span className="rounded-md bg-background px-3 py-1.5 text-sm font-medium shadow-sm">
            Overview
          </span>
          <Link
            href="/app/products"
            className="rounded-md px-3 py-1.5 text-sm text-muted-foreground hover:bg-background hover:text-foreground"
          >
            Products &amp; stock
          </Link>
          <Link
            href="/app/sessions"
            className="rounded-md px-3 py-1.5 text-sm text-muted-foreground hover:bg-background hover:text-foreground"
          >
            Sessions
          </Link>
          <Link
            href="/app/categories"
            className="rounded-md px-3 py-1.5 text-sm text-muted-foreground hover:bg-background hover:text-foreground"
          >
            Categories
          </Link>
        </div>
      </nav>

      <main className="mx-auto w-full max-w-6xl space-y-6 px-4 py-8 sm:px-6">
        {!user.emailVerified && (
          <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950/40">
            <p className="text-sm">
              <span className="font-medium">Verify your email.</span> We sent a link to {user.email}
              . Verification keeps account recovery secure.
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => resend.mutate()}
              disabled={resend.isPending || resend.isSuccess}
            >
              {resend.isSuccess
                ? 'Link sent'
                : resend.isPending
                  ? 'Sending…'
                  : 'Resend verification'}
            </Button>
          </section>
        )}
        <section className="grid gap-4 sm:grid-cols-3">
          <div className="rounded-lg border bg-card p-5">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Store className="h-4 w-4" aria-hidden /> Shop
            </div>
            <p className="mt-2 text-lg font-semibold">{tenant.name}</p>
            <p className="text-sm text-muted-foreground">/{tenant.slug}</p>
          </div>
          <div className="rounded-lg border bg-card p-5">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <UserRound className="h-4 w-4" aria-hidden /> Signed in as
            </div>
            <p className="mt-2 text-lg font-semibold">{user.fullName}</p>
            <p className="text-sm text-muted-foreground">Role: {role}</p>
          </div>
          <div className="rounded-lg border bg-card p-5">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Building2 className="h-4 w-4" aria-hidden /> Branches
            </div>
            <p className="mt-2 text-lg font-semibold">{branches.length}</p>
            <p className="text-sm text-muted-foreground">
              {branches.map((b) => b.name).join(', ')}
            </p>
          </div>
        </section>

        <section className="rounded-lg border bg-card p-5">
          <h2 className="font-semibold">Your branches</h2>
          <ul className="mt-3 divide-y">
            {branches.map((branch) => (
              <li key={branch.id} className="flex items-center justify-between py-3">
                <div>
                  <p className="font-medium">{branch.name}</p>
                  <p className="text-sm text-muted-foreground">Code: {branch.code}</p>
                </div>
                {branch.isMain && (
                  <span className="rounded-full bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary">
                    Main
                  </span>
                )}
              </li>
            ))}
          </ul>
          <p className="mt-4 text-sm text-muted-foreground">
            Catalog and inventory are live: add products and manage stock from Products & stock. POS
            and reports arrive in the next phases.
          </p>
        </section>
      </main>
    </div>
  );
}
