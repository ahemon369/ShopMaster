'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Users } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { AppShell } from '@/components/app-shell';
import { taka } from '@/components/receipt';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import { useProtected } from '@/lib/use-protected';

const selectClass =
  'flex h-10 rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export default function CustomersPage() {
  const ready = useProtected();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [creditLimit, setCreditLimit] = useState('');
  const [collectAmount, setCollectAmount] = useState<Record<string, string>>({});
  const [collectMethod, setCollectMethod] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const customers = useQuery({
    queryKey: ['customers', search],
    queryFn: () => api.customers(search || undefined),
    enabled: ready,
  });

  const invalidate = () => {
    for (const key of [['customers'], ['sales'], ['dashboard']]) {
      queryClient.invalidateQueries({ queryKey: key });
    }
  };

  const create = useMutation({
    mutationFn: () =>
      api.createCustomer({
        name: name.trim(),
        phone: phone.trim() || undefined,
        address: address.trim() || undefined,
        creditLimit: creditLimit ? Number(creditLimit) : undefined,
      }),
    onSuccess: (customer) => {
      setName('');
      setPhone('');
      setAddress('');
      setCreditLimit('');
      setError(null);
      setNotice(`Customer ${customer.name} added.`);
      invalidate();
    },
    onError: (err: Error) => setError(err.message),
  });

  const collect = useMutation({
    mutationFn: (customerId: string) =>
      api.collectDue(customerId, {
        amount: Number(collectAmount[customerId]),
        method: collectMethod[customerId] ?? 'CASH',
      }),
    onSuccess: (res) => {
      setError(null);
      setNotice(
        `Collected from ${res.customer.name}. Balance now ${taka(res.customer.currentBalance)}` +
          (res.allocations.length
            ? ` (applied to ${res.allocations.map((a) => a.invoiceNo).join(', ')})`
            : ''),
      );
      invalidate();
    },
    onError: (err: Error) => setError(err.message),
  });

  function onCreate(e: FormEvent) {
    e.preventDefault();
    if (name.trim()) create.mutate();
  }

  return (
    <AppShell>
      <div className="space-y-4">
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <Users className="h-5 w-5" aria-hidden /> Customers &amp; baki
        </h1>
        {error ? (
          <p
            role="alert"
            className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {error}
          </p>
        ) : null}
        {notice ? (
          <p className="rounded-lg border border-primary/40 bg-primary/10 px-3 py-2 text-sm">
            {notice}
          </p>
        ) : null}

        <form
          onSubmit={onCreate}
          className="flex flex-wrap items-end gap-2 rounded-xl border bg-card p-4"
        >
          <div className="min-w-48 flex-1 space-y-1">
            <Label htmlFor="customer-name">Name</Label>
            <Input
              id="customer-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="customer-phone">Phone</Label>
            <Input
              id="customer-phone"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="017…"
            />
          </div>
          <div className="min-w-48 flex-1 space-y-1">
            <Label htmlFor="customer-address">Address</Label>
            <Input
              id="customer-address"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="customer-limit">Credit limit (৳)</Label>
            <Input
              id="customer-limit"
              value={creditLimit}
              inputMode="decimal"
              placeholder="0 = no limit"
              onChange={(e) => setCreditLimit(e.target.value)}
            />
          </div>
          <Button type="submit" disabled={create.isPending || !name.trim()}>
            Add customer
          </Button>
        </form>

        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search name / phone…"
          className="max-w-sm"
          aria-label="Search customers"
        />

        <section className="rounded-xl border bg-card p-4">
          {customers.isLoading ? (
            <p className="text-sm text-muted-foreground">Loading customers…</p>
          ) : customers.isError ? (
            <p className="text-sm text-destructive">
              Could not load customers.{' '}
              <button type="button" className="underline" onClick={() => customers.refetch()}>
                Retry
              </button>
            </p>
          ) : !customers.data || customers.data.items.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              No customers yet. Add one above, or quick-create from the POS during a sale.
            </p>
          ) : (
            <ul className="divide-y">
              {customers.data.items.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
                  <span className="min-w-52 flex-1">
                    <span className="block font-medium">{c.name}</span>
                    <span className="block text-xs text-muted-foreground">
                      {c.phone ?? 'no phone'}
                      {c.address ? ` · ${c.address}` : ''}
                      {Number(c.creditLimit) > 0 ? ` · limit ${taka(c.creditLimit)}` : ''}
                    </span>
                  </span>
                  <span
                    className={
                      Number(c.currentBalance) > 0
                        ? 'font-bold text-destructive'
                        : 'text-muted-foreground'
                    }
                  >
                    Due {taka(c.currentBalance)}
                  </span>
                  {Number(c.currentBalance) > 0 ? (
                    <span className="flex items-center gap-2">
                      <Input
                        value={collectAmount[c.id] ?? ''}
                        inputMode="decimal"
                        placeholder="Amount"
                        aria-label={`Collect amount from ${c.name}`}
                        className="h-9 w-28"
                        onChange={(e) =>
                          setCollectAmount((prev) => ({ ...prev, [c.id]: e.target.value }))
                        }
                      />
                      <select
                        value={collectMethod[c.id] ?? 'CASH'}
                        onChange={(e) =>
                          setCollectMethod((prev) => ({ ...prev, [c.id]: e.target.value }))
                        }
                        className={`${selectClass} h-9`}
                        aria-label="Collection method"
                      >
                        <option value="CASH">Cash</option>
                        <option value="BKASH">bKash</option>
                        <option value="NAGAD">Nagad</option>
                        <option value="CARD">Card</option>
                        <option value="BANK">Bank</option>
                      </select>
                      <Button
                        size="sm"
                        disabled={collect.isPending || !(Number(collectAmount[c.id]) > 0)}
                        onClick={() => collect.mutate(c.id)}
                      >
                        Collect
                      </Button>
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </AppShell>
  );
}
