'use client';

import { useMutation } from '@tanstack/react-query';
import { Store } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';

function VerifyEmailInner() {
  const token = useSearchParams().get('token') ?? '';
  const mutation = useMutation({ mutationFn: () => api.verifyEmail(token) });
  const started = useRef(false);

  useEffect(() => {
    if (token && !started.current) {
      started.current = true;
      mutation.mutate();
    }
  }, [token]);

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center px-6 py-12">
      <div className="mb-8 flex items-center gap-3">
        <Store className="h-8 w-8 text-primary" aria-hidden />
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Email verification</h1>
          <p className="text-sm text-muted-foreground">Confirming your ShopMaster account</p>
        </div>
      </div>
      {!token ? (
        <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
          This verification link is missing its token. Login and use “Resend verification”.
        </p>
      ) : mutation.isPending || mutation.isIdle ? (
        <p className="text-sm text-muted-foreground">Verifying…</p>
      ) : mutation.isSuccess ? (
        <div className="space-y-4">
          <p role="status" className="rounded-md bg-primary/10 px-3 py-2 text-sm text-primary">
            Email verified. Your account is fully active.
          </p>
          <Button asChild className="w-full">
            <Link href="/app">Open your shop</Link>
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          <p
            role="alert"
            className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {(mutation.error as Error).message}
          </p>
          <Button asChild className="w-full" variant="outline">
            <Link href="/login">Login to resend verification</Link>
          </Button>
        </div>
      )}
    </main>
  );
}

export default function VerifyEmailPage() {
  return (
    <Suspense>
      <VerifyEmailInner />
    </Suspense>
  );
}
