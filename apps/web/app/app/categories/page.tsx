'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { z } from 'zod';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import { useLang } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';

const categorySchema = z.object({
  name: z.string().min(1, 'Category name is required').max(120),
  parentId: z.string().optional(),
});

const selectClass =
  'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export default function CategoriesPage() {
  const { t } = useLang();
  const ready = useProtected();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);

  const categories = useQuery({
    queryKey: ['categories'],
    queryFn: api.categories,
    enabled: ready,
  });

  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ['categories'] });

  const createCategory = useMutation({
    mutationFn: api.createCategory,
    onSuccess: () => {
      setError(null);
      invalidate();
    },
    onError: (err) => setError(err instanceof Error ? err.message : t('categories.couldNotCreate')),
  });

  const archiveCategory = useMutation({
    mutationFn: api.archiveCategory,
    onSuccess: invalidate,
    onError: (err) => setError(err instanceof Error ? err.message : t('categories.archiveFailed')),
  });

  function onCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const parsed = categorySchema.safeParse({
      name: form.get('name'),
      parentId: form.get('parentId') || undefined,
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? t('categories.checkForm'));
      return;
    }
    createCategory.mutate(parsed.data, { onSuccess: () => event.currentTarget.reset() });
  }

  if (!ready) {
    return (
      <main className="flex min-h-screen items-center justify-center text-sm text-muted-foreground">
        {t('categories.loading')}
      </main>
    );
  }

  const byId = new Map((categories.data ?? []).map((c) => [c.id, c.name]));

  return (
    <AppShell>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{t('nav.categories')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('categories.subtitle')}</p>
      </div>
        {error && (
          <p className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            {error}
          </p>
        )}

        <section className="rounded-lg border bg-card p-5">
          <h2 className="font-semibold">{t('categories.add')}</h2>
          <form onSubmit={onCreate} className="mt-4 grid gap-4 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="name">{t('common.name')} *</Label>
              <Input id="name" name="name" placeholder={t('categories.namePh')} required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="parentId">{t('categories.parent')}</Label>
              <select id="parentId" name="parentId" className={selectClass} defaultValue="">
                <option value="">{t('categories.noneTopLevel')}</option>
                {(categories.data ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-end">
              <Button type="submit" disabled={createCategory.isPending}>
                {createCategory.isPending ? t('categories.adding') : t('categories.add')}
              </Button>
            </div>
          </form>
        </section>

        <section className="rounded-lg border bg-card p-5">
          <h2 className="font-semibold">{t('categories.yours')}</h2>
          {categories.isLoading && <p className="mt-3 text-sm text-muted-foreground">{t('categories.loadingList')}</p>}
          {categories.data && categories.data.length === 0 && (
            <p className="mt-3 text-sm text-muted-foreground">
              {t('categories.empty')}
            </p>
          )}
          <ul className="mt-3 divide-y">
            {(categories.data ?? []).map((c) => (
              <li key={c.id} className="flex items-center justify-between py-3">
                <div>
                  <p className="font-medium">{c.name}</p>
                  {c.parentId && (
                    <p className="text-xs text-muted-foreground">
                      {t('categories.under')} {byId.get(c.parentId) ?? '—'}
                    </p>
                  )}
                </div>
                <Button variant="ghost" size="sm" onClick={() => archiveCategory.mutate(c.id)}>
                  {t('categories.archive')}
                </Button>
              </li>
            ))}
          </ul>
        </section>
    </AppShell>
  );
}
