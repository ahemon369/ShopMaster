import { Store } from 'lucide-react';
import Link from 'next/link';
import { PricingSection } from '@/components/pricing-section';
import { Button } from '@/components/ui/button';

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-6xl flex-col items-center px-6">
      <section className="flex flex-col items-center gap-6 pt-24 text-center">
        <div className="flex items-center gap-3">
          <Store className="h-10 w-10 text-primary" aria-hidden />
          <h1 className="text-4xl font-bold tracking-tight">ShopMaster</h1>
        </div>
        <p className="max-w-2xl text-lg text-muted-foreground">
          Shop management for Bangladesh — POS, inventory, customer baki ledger and reports for
          grocery, pharmacy, fashion, electronics and general shops. Works offline, syncs when the
          internet returns.
        </p>
        <div className="flex gap-3">
          <Button asChild>
            <Link href="/register">Create your shop</Link>
          </Button>
          <Button variant="outline" asChild>
            <Link href="/login">Login</Link>
          </Button>
        </div>
      </section>
      <PricingSection />
      <footer className="w-full border-t py-6 text-center text-sm text-muted-foreground">
        ShopMaster — POS, inventory and baki ledger for Bangladeshi shops.
      </footer>
    </main>
  );
}
