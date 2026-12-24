'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Truck } from 'lucide-react';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { AppShell } from '@/components/app-shell';
import { taka } from '@/components/receipt';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type Supplier } from '@/lib/api';
import { useProtected } from '@/lib/use-protected';

const selectClass =
  'flex h-10 rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const METHODS = ['CASH', 'BANK', 'BKASH', 'NAGAD', 'CARD', 'ROCKET'];

export default function SuppliersPage() {
  const ready = useProtected();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Supplier | null>(null);
  const [form, setForm] = useState({
    name: '',
    contactPerson: '',
    phone: '',
    email: '',
    address: '',
    tradeLicense: '',
    tin: '',
    openingBalance: '',
  });
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('CASH');
  const [payReference, setPayReference] = useState('');

  const suppliers = useQuery({
    queryKey: ['suppliers', search],
    queryFn: () => api.suppliers(search || undefined),
    enabled: ready,
  });
  const detail = useQuery({
    queryKey: ['supplier', selectedId],
    queryFn: () => api.supplier(selectedId!),
    enabled: ready && !!selectedId,
  });

  const invalidate = () => {
    for (const key of [['suppliers'], ['supplier'], ['purchases'], ['dashboard']]) {
      queryClient.invalidateQueries({ queryKey: key });
    }
  };
  const fail = (err: Error) => setError(err.message);

  const save = useMutation({
    mutationFn: () => {
      const input = {
        name: form.name.trim(),
        contactPerson: form.contactPerson.trim() || undefined,
        phone: form.phone.trim() || undefined,
        email: form.email.trim() || undefined,
        address: form.address.trim() || undefined,
        tradeLicense: form.tradeLicense.trim() || undefined,
        tin: form.tin.trim() || undefined,
      };
      return editing
        ? api.updateSupplier(editing.id, input)
        : api.createSupplier({
            ...input,
            openingBalance: form.openingBalance ? Number(form.openingBalance) : undefined,
          });
    },
    onSuccess: (supplier) => {
      setError(null);
      setNotice(
        editing ? `Supplier ${supplier.name} updated.` : `Supplier ${supplier.name} added.`,
      );
      setEditing(null);
      setForm({
        name: '',
        contactPerson: '',
        phone: '',
        email: '',
        address: '',
        tradeLicense: '',
        tin: '',
        openingBalance: '',
      });
      invalidate();
    },
    onError: fail,
  });

  const archive = useMutation({
    mutationFn: (id: string) => api.archiveSupplier(id),
    onSuccess: () => {
      setNotice('Supplier archived. Purchase history and balance are kept.');
      invalidate();
    },
    onError: fail,
  });

  const pay = useMutation({
    mutationFn: () =>
      api.paySupplier(selectedId!, {
        amount: Number(payAmount),
        method: payMethod,
        reference: payReference.trim() || undefined,
      }),
    onSuccess: (res) => {
      setError(null);
      setPayAmount('');
      setPayReference('');
      setNotice(
        `Paid ${res.supplier.name}. Balance now ${taka(res.supplier.currentBalance)}` +
          (res.allocations.length
            ? ` (applied to ${res.allocations.map((a) => a.purchaseNo).join(', ')})`
            : '') +
          (Number(res.advanceAmount) > 0 ? ` · advance ${taka(res.advanceAmount)}` : ''),
      );
      invalidate();
    },
    onError: fail,
  });

  function startEdit(supplier: Supplier) {
    setEditing(supplier);
    setForm({
      name: supplier.name,
      contactPerson: supplier.contactPerson ?? '',
      phone: supplier.phone ?? '',
      email: supplier.email ?? '',
      address: supplier.address ?? '',
      tradeLicense: supplier.tradeLicense ?? '',
      tin: supplier.tin ?? '',
      openingBalance: '',
    });
  }

  function onSave(e: FormEvent) {
    e.preventDefault();
    if (form.name.trim()) save.mutate();
  }

  const field = (
    label: string,
    key: keyof typeof form,
    props: { placeholder?: string; inputMode?: 'decimal' } = {},
  ) => (
    <div className="min-w-40 flex-1 space-y-1">
      <Label htmlFor={`supplier-${key}`}>{label}</Label>
      <Input
        id={`supplier-${key}`}
        value={form[key]}
        placeholder={props.placeholder}
        inputMode={props.inputMode}
        onChange={(e) => setForm((prev) => ({ ...prev, [key]: e.target.value }))}
      />
    </div>
  );

  return (
    <AppShell>
      <div className="space-y-4">
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <Truck className="h-5 w-5" aria-hidden /> Suppliers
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

        <form onSubmit={onSave} className="space-y-3 rounded-xl border bg-card p-4">
          <p className="text-sm font-medium">{editing ? `Edit ${editing.name}` : 'Add supplier'}</p>
          <div className="flex flex-wrap items-end gap-2">
            {field('Name *', 'name')}
            {field('Contact person', 'contactPerson')}
            {field('Phone', 'phone', { placeholder: '017…' })}
            {field('Email', 'email')}
          </div>
          <div className="flex flex-wrap items-end gap-2">
            {field('Address', 'address')}
            {field('Trade licence', 'tradeLicense')}
            {field('TIN / BIN', 'tin')}
            {!editing ? field('Opening due (৳)', 'openingBalance', { inputMode: 'decimal' }) : null}
            <Button type="submit" disabled={save.isPending || !form.name.trim()}>
              {editing ? 'Save changes' : 'Add supplier'}
            </Button>
            {editing ? (
              <Button type="button" variant="outline" onClick={() => setEditing(null)}>
                Cancel
              </Button>
            ) : null}
          </div>
        </form>

        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search name / phone / contact…"
          className="max-w-sm"
          aria-label="Search suppliers"
        />

        <section className="rounded-xl border bg-card p-4">
          {suppliers.isLoading ? (
            <p className="text-sm text-muted-foreground">Loading suppliers…</p>
          ) : suppliers.isError ? (
            <p className="text-sm text-destructive">
              Could not load suppliers.{' '}
              <button type="button" className="underline" onClick={() => suppliers.refetch()}>
                Retry
              </button>
            </p>
          ) : !suppliers.data || suppliers.data.items.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              No suppliers yet. Add one above, then create a purchase order.
            </p>
          ) : (
            <ul className="divide-y">
              {suppliers.data.items.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
                  <button
                    type="button"
                    className="min-w-52 flex-1 text-left"
                    onClick={() => setSelectedId(selectedId === s.id ? null : s.id)}
                  >
                    <span className="block font-medium">
                      {s.name}
                      {!s.isActive ? (
                        <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                          archived
                        </span>
                      ) : null}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {[s.contactPerson, s.phone, s.address].filter(Boolean).join(' · ') ||
                        'no contact details'}
                    </span>
                  </button>
                  {Number(s.dueAmount) > 0 ? (
                    <span className="font-bold text-destructive">Due {taka(s.dueAmount)}</span>
                  ) : Number(s.advanceAmount) > 0 ? (
                    <span className="font-medium text-emerald-600 dark:text-emerald-400">
                      Advance {taka(s.advanceAmount)}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">Settled</span>
                  )}
                  <Button size="sm" variant="outline" onClick={() => startEdit(s)}>
                    Edit
                  </Button>
                  {s.isActive ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={archive.isPending}
                      onClick={() => archive.mutate(s.id)}
                    >
                      Archive
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>

        {selectedId ? (
          <section className="space-y-4 rounded-xl border bg-card p-4">
            {detail.isLoading ? (
              <p className="text-sm text-muted-foreground">Loading supplier detail…</p>
            ) : detail.isError || !detail.data ? (
              <p className="text-sm text-destructive">
                Could not load supplier detail.{' '}
                <button type="button" className="underline" onClick={() => detail.refetch()}>
                  Retry
                </button>
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-4">
                  <h2 className="text-base font-semibold">{detail.data.name}</h2>
                  <span className="text-sm text-muted-foreground">
                    Purchases {detail.data.totals.purchaseCount} · Received{' '}
                    {taka(detail.data.totals.totalReceivedValue)} · Paid (allocated){' '}
                    {taka(detail.data.totals.totalPaidAllocated)} · Due{' '}
                    {taka(detail.data.totals.totalDue)}
                  </span>
                </div>
                <form
                  className="flex flex-wrap items-end gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (Number(payAmount) > 0) pay.mutate();
                  }}
                >
                  <div className="space-y-1">
                    <Label htmlFor="pay-amount">Pay supplier (৳)</Label>
                    <Input
                      id="pay-amount"
                      value={payAmount}
                      inputMode="decimal"
                      placeholder="Amount"
                      className="w-36"
                      onChange={(e) => setPayAmount(e.target.value)}
                    />
                  </div>
                  <select
                    value={payMethod}
                    onChange={(e) => setPayMethod(e.target.value)}
                    className={selectClass}
                    aria-label="Payment method"
                  >
                    {METHODS.map((m) => (
                      <option key={m} value={m}>
                        {m === 'BKASH' ? 'bKash' : m.charAt(0) + m.slice(1).toLowerCase()}
                      </option>
                    ))}
                  </select>
                  <div className="space-y-1">
                    <Label htmlFor="pay-reference">Reference</Label>
                    <Input
                      id="pay-reference"
                      value={payReference}
                      placeholder="Trx id / cheque no"
                      onChange={(e) => setPayReference(e.target.value)}
                    />
                  </div>
                  <Button type="submit" disabled={pay.isPending || !(Number(payAmount) > 0)}>
                    Record payment
                  </Button>
                  <p className="w-full text-xs text-muted-foreground">
                    Allocates oldest due first; paying more than the due becomes advance credit and
                    is auto-applied when the next goods are received.
                  </p>
                </form>
                <div className="grid gap-4 md:grid-cols-2">
                  <div>
                    <h3 className="mb-2 text-sm font-medium">Recent purchases</h3>
                    {detail.data.recentPurchases.length === 0 ? (
                      <p className="text-sm text-muted-foreground">No purchases yet.</p>
                    ) : (
                      <ul className="divide-y text-sm">
                        {detail.data.recentPurchases.map((p) => (
                          <li key={p.id} className="flex items-center gap-2 py-2">
                            <Link
                              href={`/app/purchases/${p.id}`}
                              className="font-medium underline-offset-2 hover:underline"
                            >
                              {p.purchaseNo}
                            </Link>
                            <span className="rounded bg-muted px-1.5 py-0.5 text-xs">
                              {p.status.replaceAll('_', ' ')}
                            </span>
                            <span className="ml-auto">
                              {taka(p.recognisedValue)}
                              {Number(p.dueAmount) > 0 ? (
                                <span className="text-destructive"> · due {taka(p.dueAmount)}</span>
                              ) : null}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <div>
                    <h3 className="mb-2 text-sm font-medium">Recent payments</h3>
                    {detail.data.recentPayments.length === 0 ? (
                      <p className="text-sm text-muted-foreground">No payments yet.</p>
                    ) : (
                      <ul className="divide-y text-sm">
                        {detail.data.recentPayments.map((p) => (
                          <li key={p.id} className="flex items-center gap-2 py-2">
                            <span>
                              {p.direction === 'OUT' ? 'Paid' : 'Refund'} · {p.method}
                              {p.reference ? ` · ${p.reference}` : ''}
                            </span>
                            <span className="ml-auto font-medium">
                              {p.direction === 'OUT' ? '−' : '+'}
                              {taka(p.amount)}
                            </span>
                            <span className="text-xs text-muted-foreground">
                              {new Date(p.paidAt).toLocaleDateString()}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              </>
            )}
          </section>
        ) : null}
      </div>
    </AppShell>
  );
}
