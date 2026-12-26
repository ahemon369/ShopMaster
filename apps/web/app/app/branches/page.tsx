'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { z } from 'zod';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type Branch } from '@/lib/api';
import { useLang } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';

const branchSchema = z.object({
  name: z.string().min(2, 'Branch name is required'),
  code: z
    .string()
    .transform((v) => v.trim().toUpperCase())
    .refine((v) => /^[A-Z0-9_-]{2,20}$/.test(v), 'Code: 2-20 letters/digits/_/-'),
  address: z.string().max(255).optional(),
  phone: z.string().max(20).optional(),
});

/** Branch management (Phase 5): create, edit, deactivate (soft). */
export default function BranchesPage() {
  const { t } = useLang();
  const ready = useProtected();
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ name: '', code: '', address: '', phone: '' });
  const [editing, setEditing] = useState<Branch | null>(null);
  const [error, setError] = useState<string | null>(null);

  const branches = useQuery({ queryKey: ['branches'], queryFn: api.branches, enabled: ready });

  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: ['branches'] });
    await queryClient.invalidateQueries({ queryKey: ['me'] });
    await queryClient.invalidateQueries({ queryKey: ['businesses'] });
  };

  const create = useMutation({
    mutationFn: () =>
      api.createBranch({
        ...branchSchema.parse(form),
        address: form.address || undefined,
        phone: form.phone || undefined,
      }),
    onSuccess: async () => {
      setForm({ name: '', code: '', address: '', phone: '' });
      setError(null);
      await invalidate();
    },
    onError: (err) => setError((err as Error).message),
  });

  const update = useMutation({
    mutationFn: (branch: Branch) =>
      api.updateBranch(branch.id, {
        name: branch.name,
        address: branch.address ?? '',
        phone: branch.phone ?? '',
      }),
    onSuccess: async () => {
      setEditing(null);
      setError(null);
      await invalidate();
    },
    onError: (err) => setError((err as Error).message),
  });

  const deactivate = useMutation({
    mutationFn: (id: string) => api.deactivateBranch(id),
    onSuccess: invalidate,
    onError: (err) => setError((err as Error).message),
  });

  function onCreate(event: FormEvent) {
    event.preventDefault();
    const parsed = branchSchema.safeParse(form);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? t('branches.checkForm'));
      return;
    }
    create.mutate();
  }

  return (
    <AppShell>
      <section className="rounded-lg border bg-card p-5">
        <h1 className="text-lg font-semibold">{t('nav.branches')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('branches.subtitle')}</p>

        {error && (
          <p
            role="alert"
            className="mt-4 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {error}
          </p>
        )}

        <ul className="mt-5 divide-y">
          {(branches.data ?? []).map((branch) => (
            <li key={branch.id} className="py-4">
              {editing?.id === branch.id ? (
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="space-y-1">
                    <Label htmlFor={`name-${branch.id}`}>{t('common.name')}</Label>
                    <Input
                      id={`name-${branch.id}`}
                      value={editing.name}
                      onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={`address-${branch.id}`}>{t('common.address')}</Label>
                    <Input
                      id={`address-${branch.id}`}
                      value={editing.address ?? ''}
                      onChange={(e) => setEditing({ ...editing, address: e.target.value })}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={`phone-${branch.id}`}>{t('common.phone')}</Label>
                    <Input
                      id={`phone-${branch.id}`}
                      value={editing.phone ?? ''}
                      onChange={(e) => setEditing({ ...editing, phone: e.target.value })}
                    />
                  </div>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      onClick={() => update.mutate(editing)}
                      disabled={update.isPending}
                    >
                      {t('branches.save')}
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setEditing(null)}>
                      {t('branches.cancel')}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="font-medium">
                      {branch.name}
                      {branch.isMain && (
                        <span className="ml-2 rounded-full bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary">
                          {t('branches.main')}
                        </span>
                      )}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {t('branches.codeLabel')} {branch.code}
                      {branch.address ? ` · ${branch.address}` : ''}
                      {branch.phone ? ` · ${branch.phone}` : ''}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" onClick={() => setEditing(branch)}>
                      {t('branches.edit')}
                    </Button>
                    {!branch.isMain && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => deactivate.mutate(branch.id)}
                        disabled={deactivate.isPending}
                      >
                        {t('branches.deactivate')}
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </li>
          ))}
          {branches.isLoading && (
            <li className="py-4 text-sm text-muted-foreground">{t('branches.loading')}</li>
          )}
          {branches.isError && (
            <li className="py-4 text-sm text-destructive">{(branches.error as Error).message}</li>
          )}
        </ul>
      </section>

      <section className="rounded-lg border bg-card p-5">
        <h2 className="font-semibold">{t('branches.addTitle')}</h2>
        <form onSubmit={onCreate} className="mt-4 grid gap-4 sm:grid-cols-2" noValidate>
          <div className="space-y-2">
            <Label htmlFor="new-name">{t('branches.branchName')}</Label>
            <Input
              id="new-name"
              placeholder={t('branches.branchNamePh')}
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="new-code">{t('branches.codeUnique')}</Label>
            <Input
              id="new-code"
              placeholder="UTTARA"
              value={form.code}
              onChange={(e) => setForm((f) => ({ ...f, code: e.target.value.toUpperCase() }))}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="new-address">{t('branches.addressOptional')}</Label>
            <Input
              id="new-address"
              value={form.address}
              onChange={(e) => setForm((f) => ({ ...f, address: e.target.value }))}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="new-phone">{t('branches.phoneOptional')}</Label>
            <Input
              id="new-phone"
              value={form.phone}
              onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
            />
          </div>
          <div>
            <Button type="submit" disabled={create.isPending}>
              {create.isPending ? t('branches.adding') : t('branches.add')}
            </Button>
          </div>
        </form>
      </section>
    </AppShell>
  );
}
