'use client';

import { useMutation } from '@tanstack/react-query';
import { Store } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';

const schema = z.object({
  name: z.string().max(120).optional(),
  password: z.string().min(8, 'Password must be at least 8 characters'),
  phone: z
    .string()
    .regex(/^\+?[0-9]{10,15}$/, 'Phone must be 10-15 digits')
    .optional()
    .or(z.literal('')),
});

/**
 * Accept an employee invitation (Phase 5). New email: name + new password
 * creates the account. Existing email: enter that account's current password
 * (or sign in first, then open the link again).
 */
function AcceptInvitationForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const token = searchParams.get('token') ?? '';
  const [form, setForm] = useState({ name: '', password: '', phone: '' });
  const [fieldError, setFieldError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: () =>
      api.acceptInvitation({
        token,
        name: form.name.trim() || undefined,
        password: form.password,
        phone: form.phone || undefined,
      }),
    onSuccess: () => router.push('/app'),
  });

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    const parsed = schema.safeParse(form);
    if (!parsed.success) {
      setFieldError(parsed.error.issues[0]?.message ?? 'Check the form');
      return;
    }
    setFieldError(null);
    mutation.mutate();
  }

  if (!token) {
    return (
      <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
        This invitation link is missing its token. Ask the business owner to invite you again.
      </p>
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate>
      <div className="space-y-2">
        <Label htmlFor="name">Your name (new account)</Label>
        <Input
          id="name"
          autoComplete="name"
          value={form.name}
          onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="password">Password</Label>
        <Input
          id="password"
          type="password"
          autoComplete="new-password"
          placeholder="At least 8 characters"
          value={form.password}
          onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
          required
        />
        <p className="text-sm text-muted-foreground">
          New to ShopMaster? Choose a password. Already have an account with the invited email?
          Enter its current password to confirm it is you.
        </p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="phone">Phone (optional)</Label>
        <Input
          id="phone"
          type="tel"
          placeholder="+8801XXXXXXXXX"
          value={form.phone}
          onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
        />
      </div>
      {(fieldError || mutation.isError) && (
        <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {fieldError ?? (mutation.error as Error).message}
        </p>
      )}
      <Button type="submit" className="w-full" disabled={mutation.isPending}>
        {mutation.isPending ? 'Joining…' : 'Accept invitation'}
      </Button>
    </form>
  );
}

export default function AcceptInvitationPage() {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center px-6 py-12">
      <div className="mb-8 flex items-center gap-3">
        <Store className="h-8 w-8 text-primary" aria-hidden />
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Join the business</h1>
          <p className="text-sm text-muted-foreground">Accept your ShopMaster invitation</p>
        </div>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading invitation…</p>}>
        <AcceptInvitationForm />
      </Suspense>
      <p className="mt-6 text-center text-sm text-muted-foreground">
        Already a member?{' '}
        <Link href="/login" className="font-medium text-primary underline-offset-4 hover:underline">
          Login
        </Link>
      </p>
    </main>
  );
}
