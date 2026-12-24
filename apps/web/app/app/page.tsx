'use client';

import { useQuery } from '@tanstack/react-query';
import { Building2, Store, UserRound } from 'lucide-react';
import Link from 'next/link';
import { AppShell } from '@/components/app-shell';
import { api } from '@/lib/api';
import { useProtected } from '@/lib/use-protected';

/** Protected overview (Phase 5 shell: business + branch switchers in header). */
export default function AppShellPage() {
  const ready = useProtected();
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, enabled: ready });
  const businesses = useQuery({
    queryKey: ['businesses'],
    queryFn: api.businesses,
    enabled: ready,
  });

  return (
    <AppShell>
      {me.data && (
        <>
          <section className="grid gap-4 sm:grid-cols-3">
            <div className="rounded-lg border bg-card p-5">
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Store className="h-4 w-4" aria-hidden /> Business
              </div>
              <p className="mt-2 text-lg font-semibold">{me.data.tenant.name}</p>
              <p className="text-sm text-muted-foreground">
                {me.data.tenant.businessType?.name ?? me.data.tenant.shopType} · /
                {me.data.tenant.slug}
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                You belong to {businesses.data?.length ?? 1} business
                {(businesses.data?.length ?? 1) === 1 ? '' : 'es'} — switch from the header or{' '}
                <Link href="/onboarding" className="font-medium text-primary hover:underline">
                  create another
                </Link>
                .
              </p>
            </div>
            <div className="rounded-lg border bg-card p-5">
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <UserRound className="h-4 w-4" aria-hidden /> Signed in as
              </div>
              <p className="mt-2 text-lg font-semibold">{me.data.user.fullName}</p>
              <p className="text-sm text-muted-foreground">Role: {me.data.role}</p>
            </div>
            <div className="rounded-lg border bg-card p-5">
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Building2 className="h-4 w-4" aria-hidden /> Branches
              </div>
              <p className="mt-2 text-lg font-semibold">{me.data.branches.length}</p>
              <p className="text-sm text-muted-foreground">
                {me.data.branches.map((b) => b.name).join(', ')}
              </p>
            </div>
          </section>

          <section className="rounded-lg border bg-card p-5">
            <h2 className="font-semibold">Your branches</h2>
            <ul className="mt-3 divide-y">
              {me.data.branches.map((branch) => (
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
              Manage branches, invite employees and edit business settings from the tabs above.
              Catalog and inventory live under Products &amp; stock.
            </p>
          </section>
        </>
      )}
    </AppShell>
  );
}
