'use client';

import { useQuery } from '@tanstack/react-query';
import { Puzzle } from 'lucide-react';
import Link from 'next/link';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { useLang, type I18nKey } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';

/**
 * Specialized-module gate for direct URLs (pharmacy / restaurant /
 * electronics). Nav already hides these pages when the feature is off,
 * but a bookmarked/typed URL must show a friendly "not enabled" state
 * instead of firing module APIs that error (e.g. pharmacy expiry alerts).
 *
 * `enabled` gates the page's data queries: true only when the feature is
 * on — or when the features lookup itself failed, so a transient error
 * never locks a shop out of a module it actually has (the module API
 * remains the authority). `off` is true only on a definite "false".
 */
export function useModuleEnabled(feature: string): {
  checking: boolean;
  enabled: boolean;
  off: boolean;
} {
  const ready = useProtected();
  const featureFlags = useQuery({
    queryKey: ['business-features'],
    queryFn: api.currentFeatures,
    enabled: ready,
  });
  const off = featureFlags.data !== undefined && !featureFlags.data.features[feature];
  return {
    checking: !ready || (featureFlags.isLoading && !featureFlags.data),
    enabled: featureFlags.isError || Boolean(featureFlags.data?.features[feature]),
    off,
  };
}

export function ModuleChecking() {
  const { t } = useLang();
  return (
    <AppShell>
      <p className="py-10 text-center text-sm text-muted-foreground">{t('module.checking')}</p>
    </AppShell>
  );
}

export function ModuleNotEnabled({ titleKey }: { titleKey: I18nKey }) {
  const { t } = useLang();
  return (
    <AppShell>
      <div className="mx-auto max-w-xl py-10">
        <section className="rounded-2xl border bg-card p-8 text-center shadow-sm">
          <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <Puzzle className="h-6 w-6" aria-hidden />
          </span>
          <h1 className="mt-4 text-xl font-semibold">
            {t(titleKey)} — {t('module.notEnabledTitle')}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">{t('module.notEnabledBody')}</p>
          <Button asChild className="mt-5">
            <Link href="/app/settings">{t('module.openSettings')}</Link>
          </Button>
        </section>
      </div>
    </AppShell>
  );
}
