'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LogOut, Plus, Store } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { useProtected } from '@/lib/use-protected';
import { useSessionStore } from '@/stores/session';

const selectClass =
  'flex h-9 rounded-md border border-input bg-background px-2 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

const NAV = [
  { href: '/app', label: 'Overview' },
  { href: '/app/products', label: 'Products & stock' },
  { href: '/app/categories', label: 'Categories' },
  { href: '/app/branches', label: 'Branches' },
  { href: '/app/members', label: 'Members' },
  { href: '/app/settings', label: 'Settings' },
  { href: '/app/sessions', label: 'Sessions' },
];

/**
 * Shared protected shell (Phase 5): business switcher (server verifies
 * membership and issues a new access token), branch switcher (selection
 * only — API re-validates branch assignment), nav and logout.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const ready = useProtected();
  const router = useRouter();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const branchId = useSessionStore((s) => s.branchId);
  const setBranch = useSessionStore((s) => s.setBranch);

  const me = useQuery({ queryKey: ['me'], queryFn: api.me, enabled: ready });
  const businesses = useQuery({
    queryKey: ['businesses'],
    queryFn: api.businesses,
    enabled: ready,
  });

  const switchBusiness = useMutation({
    mutationFn: (tenantId: string) => api.switchBusiness(tenantId),
    onSuccess: async () => {
      // Tenant context changed: every tenant-scoped cache is stale.
      await queryClient.invalidateQueries();
      router.refresh();
    },
  });
  const logout = useMutation({
    mutationFn: api.logout,
    onSettled: () => router.replace('/login'),
  });
  const resend = useMutation({
    mutationFn: () => api.resendVerification(me.data!.user.email),
  });

  if (!ready || me.isLoading) {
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
  const selectedBranch = branches.find((b) => b.id === branchId)?.id ?? branches[0]?.id ?? '';

  return (
    <div className="min-h-screen">
      <header className="border-b">
        <div className="mx-auto flex min-h-16 w-full max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-2 sm:px-6">
          <div className="flex items-center gap-3">
            {tenant.logoUrl ? (
              <img src={tenant.logoUrl} alt="" className="h-9 w-9 rounded-md object-cover" />
            ) : (
              <Store className="h-7 w-7 text-primary" aria-hidden />
            )}
            <div className="leading-tight">
              <p className="font-semibold">{tenant.name}</p>
              <p className="text-xs text-muted-foreground">
                {tenant.businessType?.name ?? tenant.shopType} · {tenant.status} · {role}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor="business-switcher">
              Switch business
            </label>
            <select
              id="business-switcher"
              className={selectClass}
              value={tenant.id}
              disabled={switchBusiness.isPending || !businesses.data}
              onChange={(e) => {
                if (e.target.value !== tenant.id) switchBusiness.mutate(e.target.value);
              }}
            >
              {(businesses.data ?? []).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.roleLabel})
                </option>
              ))}
              {!businesses.data && <option value={tenant.id}>{tenant.name}</option>}
            </select>
            <Button asChild variant="outline" size="sm">
              <Link href="/onboarding">
                <Plus className="mr-1 h-4 w-4" aria-hidden /> Create business
              </Link>
            </Button>

            <label className="sr-only" htmlFor="branch-switcher">
              Switch branch
            </label>
            <select
              id="branch-switcher"
              className={selectClass}
              value={selectedBranch}
              onChange={(e) => setBranch(e.target.value)}
            >
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                  {b.isMain ? ' (main)' : ''}
                </option>
              ))}
            </select>

            <div className="hidden text-right leading-tight lg:block">
              <p className="text-sm font-medium">{user.fullName}</p>
              <p className="text-xs text-muted-foreground">{user.email}</p>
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
        {switchBusiness.isError && (
          <p
            role="alert"
            className="mx-auto w-full max-w-6xl px-4 pb-2 text-sm text-destructive sm:px-6"
          >
            {(switchBusiness.error as Error).message}
          </p>
        )}
      </header>

      <nav className="border-b bg-muted/40">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap gap-1 px-4 py-2 sm:px-6">
          {NAV.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={
                pathname === item.href
                  ? 'rounded-md bg-background px-3 py-1.5 text-sm font-medium shadow-sm'
                  : 'rounded-md px-3 py-1.5 text-sm text-muted-foreground hover:bg-background hover:text-foreground'
              }
            >
              {item.label}
            </Link>
          ))}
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
        {children}
      </main>
    </div>
  );
}
