'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import { useProtected } from '@/lib/use-protected';

const categorySchema = z.object({
  name: z.string().min(1, 'Category name is required').max(120),
  parentId: z.string().optional(),
});

const selectClass =
  'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export default function CategoriesPage() {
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
    onError: (err) => setError(err instanceof Error ? err.message : 'Could not create category'),
  });

  const archiveCategory = useMutation({
    mutationFn: api.archiveCategory,
    onSuccess: invalidate,
    onError: (err) => setError(err instanceof Error ? err.message : 'Archive failed'),
  });

  function onCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const parsed = categorySchema.safeParse({
      name: form.get('name'),
      parentId: form.get('parentId') || undefined,
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check the form');
      return;
    }
    createCategory.mutate(parsed.data, { onSuccess: () => event.currentTarget.reset() });
  }

  if (!ready) {
    return (
      <main className="flex min-h-screen items-center justify-center text-sm text-muted-foreground">
        Loading categories…
      </main>
    );
  }

  const byId = new Map((categories.data ?? []).map((c) => [c.id, c.name]));

  return (
    <div className="min-h-screen">
      <header className="border-b">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between px-4 sm:px-6">
          <div className="flex items-center gap-3">
            <Button variant="ghost" size="sm" asChild>
              <Link href="/app">
                <ArrowLeft className="mr-1 h-4 w-4" aria-hidden /> Overview
              </Link>
            </Button>
            <h1 className="text-lg font-semibold">Categories</h1>
          </div>
          <Link
            href="/app/products"
            className="text-sm text-muted-foreground hover:text-foreground"
          >
            Products &amp; stock
          </Link>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl space-y-6 px-4 py-8 sm:px-6">
        {error && (
          <p className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            {error}
          </p>
        )}

        <section className="rounded-lg border bg-card p-5">
          <h2 className="font-semibold">Add category</h2>
          <form onSubmit={onCreate} className="mt-4 grid gap-4 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="name">Name *</Label>
              <Input id="name" name="name" placeholder="Rice & Grains" required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="parentId">Parent category</Label>
              <select id="parentId" name="parentId" className={selectClass} defaultValue="">
                <option value="">None (top level)</option>
                {(categories.data ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-end">
              <Button type="submit" disabled={createCategory.isPending}>
                {createCategory.isPending ? 'Adding…' : 'Add category'}
              </Button>
            </div>
          </form>
        </section>

        <section className="rounded-lg border bg-card p-5">
          <h2 className="font-semibold">Your categories</h2>
          {categories.isLoading && <p className="mt-3 text-sm text-muted-foreground">Loading…</p>}
          {categories.data && categories.data.length === 0 && (
            <p className="mt-3 text-sm text-muted-foreground">
              No categories yet. Add one above — for example Rice &amp; Grains, Drinks, Snacks.
            </p>
          )}
          <ul className="mt-3 divide-y">
            {(categories.data ?? []).map((c) => (
              <li key={c.id} className="flex items-center justify-between py-3">
                <div>
                  <p className="font-medium">{c.name}</p>
                  {c.parentId && (
                    <p className="text-xs text-muted-foreground">
                      Under {byId.get(c.parentId) ?? '—'}
                    </p>
                  )}
                </div>
                <Button variant="ghost" size="sm" onClick={() => archiveCategory.mutate(c.id)}>
                  Archive
                </Button>
              </li>
            ))}
          </ul>
        </section>
      </main>
    </div>
  );
}
