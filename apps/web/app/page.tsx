import { formatBDT } from '@shopmaster/shared';
import { Store } from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col items-center justify-center gap-6 px-6 text-center">
      <div className="flex items-center gap-3">
        <Store className="h-10 w-10 text-primary" aria-hidden />
        <h1 className="text-4xl font-bold tracking-tight">ShopMaster</h1>
      </div>
      <p className="text-lg text-muted-foreground">
        Shop management for Bangladesh — POS, inventory, customer baki ledger and reports for
        grocery, pharmacy, fashion, electronics and general shops. Works offline, syncs when the
        internet returns.
      </p>
      <p className="text-sm text-muted-foreground">
        Example money formatting:{' '}
        <span className="font-medium text-foreground">{formatBDT(123456)}</span>
      </p>
      <div className="flex gap-3">
        <Button asChild>
          <Link href="/register">Create your shop</Link>
        </Button>
        <Button variant="outline" asChild>
          <Link href="/login">Login</Link>
        </Button>
      </div>
    </main>
  );
}
