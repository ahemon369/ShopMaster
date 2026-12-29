'use client';

import { formatPoints } from '@shopmaster/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Users, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { AppShell } from '@/components/app-shell';
import { taka } from '@/components/receipt';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import { useLang, type I18nKey } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { whatsAppLink } from '@/lib/whatsapp';
import { formatDhakaDateTime, formatDhakaDate } from '../../../lib/datetime';

const selectClass =
  'flex h-10 rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export default function CustomersPage() {
  const ready = useProtected();
  const { t } = useLang();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [groupFilter, setGroupFilter] = useState('');
  const [dueOnly, setDueOnly] = useState(false);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [area, setArea] = useState('');
  const [city, setCity] = useState('');
  const [groupId, setGroupId] = useState('');
  const [priceTier, setPriceTier] = useState<'RETAIL' | 'WHOLESALE'>('RETAIL');
  const [discountPercent, setDiscountPercent] = useState('');
  const [creditLimit, setCreditLimit] = useState('');
  const [openingBalance, setOpeningBalance] = useState('');
  const [collectAmount, setCollectAmount] = useState<Record<string, string>>({});
  const [collectMethod, setCollectMethod] = useState<Record<string, string>>({});
  const [collectBankId, setCollectBankId] = useState<Record<string, string>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [groupName, setGroupName] = useState('');
  const [groupDiscount, setGroupDiscount] = useState('');
  const [walletAmount, setWalletAmount] = useState('');
  const [walletMethod, setWalletMethod] = useState('CASH');
  const [walletReference, setWalletReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const customers = useQuery({
    queryKey: ['customers', search, groupFilter, dueOnly],
    queryFn: () =>
      api.customers(search || undefined, {
        groupId: groupFilter || undefined,
        dueOnly: dueOnly || undefined,
      }),
    enabled: ready,
  });
  const groups = useQuery({
    queryKey: ['customer-groups'],
    queryFn: () => api.customerGroups(),
    enabled: ready,
  });
  const bankAccounts = useQuery({
    queryKey: ['accounting', 'bank-accounts'],
    queryFn: () => api.bankAccounts(),
    enabled: ready,
  });
  const detail = useQuery({
    queryKey: ['customer', selectedId],
    queryFn: () => api.customer(selectedId as string),
    enabled: ready && Boolean(selectedId),
  });
  const wallet = useQuery({
    queryKey: ['customer-wallet', selectedId],
    queryFn: () => api.customerWallet(selectedId as string),
    enabled: ready && Boolean(selectedId),
  });
  const ledger = useQuery({
    queryKey: ['customer-ledger', selectedId],
    queryFn: () => api.customerLedger(selectedId as string),
    enabled: ready && Boolean(selectedId),
  });

  const invalidate = () => {
    for (const key of [
      ['customers'],
      ['customer'],
      ['customer-ledger'],
      ['customer-wallet'],
      ['customer-groups'],
      ['sales'],
      ['dashboard'],
      ['accounting'],
    ]) {
      queryClient.invalidateQueries({ queryKey: key });
    }
  };
  const fail = (err: Error) => setError(err.message);

  const create = useMutation({
    mutationFn: () =>
      api.createCustomer({
        name: name.trim(),
        phone: phone.trim() || undefined,
        address: address.trim() || undefined,
        area: area.trim() || undefined,
        city: city.trim() || undefined,
        groupId: groupId || undefined,
        priceTier,
        discountPercent: discountPercent ? Number(discountPercent) : undefined,
        creditLimit: creditLimit ? Number(creditLimit) : undefined,
        openingBalance: openingBalance ? Number(openingBalance) : undefined,
      }),
    onSuccess: (customer) => {
      setName('');
      setPhone('');
      setAddress('');
      setArea('');
      setCity('');
      setGroupId('');
      setPriceTier('RETAIL');
      setDiscountPercent('');
      setCreditLimit('');
      setOpeningBalance('');
      setError(null);
      setNotice(`Customer ${customer.name} added.`);
      invalidate();
    },
    onError: fail,
  });

  const collect = useMutation({
    mutationFn: (customerId: string) =>
      api.collectDue(customerId, {
        amount: Number(collectAmount[customerId]),
        method: collectMethod[customerId] ?? 'CASH',
        bankAccountId:
          (collectMethod[customerId] ?? 'CASH') === 'BANK' && collectBankId[customerId]
            ? collectBankId[customerId]
            : undefined,
      }),
    onSuccess: (res) => {
      setError(null);
      setNotice(
        `Collected from ${res.customer.name}. Balance now ${taka(res.customer.currentBalance)}` +
          (res.allocations.length
            ? ` (applied to ${res.allocations.map((a) => a.invoiceNo).join(', ')})`
            : '') +
          (res.loyaltyPointsAwarded ? ` · +${res.loyaltyPointsAwarded} loyalty points` : ''),
      );
      invalidate();
    },
    onError: fail,
  });

  const createGroup = useMutation({
    mutationFn: () =>
      api.createCustomerGroup({
        name: groupName.trim(),
        discountPercent: groupDiscount ? Number(groupDiscount) : undefined,
      }),
    onSuccess: (group) => {
      setGroupName('');
      setGroupDiscount('');
      setError(null);
      setNotice(
        `Group ${group.name} created${group.discountPercent ? ` with ${group.discountPercent}% POS discount` : ''}.`,
      );
      invalidate();
    },
    onError: fail,
  });
  const archiveGroup = useMutation({
    mutationFn: (id: string) => api.archiveCustomerGroup(id),
    onSuccess: () => invalidate(),
    onError: fail,
  });
  const assignTier = useMutation({
    mutationFn: (input: { customerId: string; priceTier: 'RETAIL' | 'WHOLESALE' }) =>
      api.updateCustomer(input.customerId, { priceTier: input.priceTier }),
    onSuccess: () => {
      setNotice('Customer price type updated.');
      invalidate();
    },
    onError: fail,
  });
  const assignGroup = useMutation({
    mutationFn: (input: { customerId: string; groupId?: string }) =>
      api.updateCustomer(input.customerId, { groupId: input.groupId }),
    onSuccess: () => {
      setNotice('Customer group updated.');
      invalidate();
    },
    onError: fail,
  });

  const walletTopUp = useMutation({
    mutationFn: () =>
      api.walletTopUp(selectedId as string, {
        amount: Number(walletAmount),
        method: walletMethod,
        reference: walletReference.trim() || undefined,
      }),
    onSuccess: () => {
      setWalletAmount('');
      setWalletReference('');
      setError(null);
      invalidate();
    },
    onError: fail,
  });
  const walletRefund = useMutation({
    mutationFn: () =>
      api.walletRefund(selectedId as string, {
        amount: Number(walletAmount),
        method: walletMethod,
        reference: walletReference.trim() || undefined,
      }),
    onSuccess: () => {
      setWalletAmount('');
      setWalletReference('');
      setError(null);
      invalidate();
    },
    onError: fail,
  });

  function onCreate(e: FormEvent) {
    e.preventDefault();
    if (name.trim()) create.mutate();
  }

  const activeGroups = (groups.data?.items ?? []).filter((g) => g.isActive);
  const bankOptions = (bankAccounts.data?.items ?? []).filter((b) => b.isActive);

  return (
    <AppShell>
      <div className="space-y-4">
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <Users className="h-5 w-5" aria-hidden /> {t('customers.title')}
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
            <Label htmlFor="customer-name">{t('common.name')}</Label>
            <Input
              id="customer-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="customer-phone">{t('common.phone')}</Label>
            <Input
              id="customer-phone"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="017…"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="customer-group">{t('common.group')}</Label>
            <select
              id="customer-group"
              className={selectClass}
              value={groupId}
              onChange={(e) => setGroupId(e.target.value)}
            >
              <option value="">{t('common.noGroup')}</option>
              {activeGroups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                  {g.discountPercent ? ` (${g.discountPercent}% off)` : ''}
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-40 flex-1 space-y-1">
            <Label htmlFor="customer-address">{t('common.address')}</Label>
            <Input
              id="customer-address"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="customer-area">{t('common.area')}</Label>
            <Input
              id="customer-area"
              value={area}
              onChange={(e) => setArea(e.target.value)}
              className="w-32"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="customer-city">{t('common.city')}</Label>
            <Input
              id="customer-city"
              value={city}
              onChange={(e) => setCity(e.target.value)}
              className="w-32"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="customer-tier">{t('customers.priceTier')}</Label>
            <select
              id="customer-tier"
              className={selectClass}
              value={priceTier}
              onChange={(e) => setPriceTier(e.target.value as 'RETAIL' | 'WHOLESALE')}
            >
              <option value="RETAIL">{t('customers.retail')}</option>
              <option value="WHOLESALE">{t('customers.wholesale')}</option>
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="customer-discount">{t('customers.discountPercent')}</Label>
            <Input
              id="customer-discount"
              value={discountPercent}
              inputMode="decimal"
              placeholder="0"
              onChange={(e) => setDiscountPercent(e.target.value)}
              className="w-28"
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
              className="w-32"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="customer-opening">Opening due (৳)</Label>
            <Input
              id="customer-opening"
              value={openingBalance}
              inputMode="decimal"
              placeholder="0"
              onChange={(e) => setOpeningBalance(e.target.value)}
              className="w-32"
            />
          </div>
          <Button type="submit" disabled={create.isPending || !name.trim()}>
            Add customer
          </Button>
        </form>

        <section className="rounded-xl border bg-card p-4">
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1">
              <Label htmlFor="group-name">Customer group</Label>
              <Input
                id="group-name"
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                placeholder="e.g. VIP, Wholesale"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="group-discount">POS discount %</Label>
              <Input
                id="group-discount"
                value={groupDiscount}
                inputMode="decimal"
                placeholder="0"
                onChange={(e) => setGroupDiscount(e.target.value)}
                className="w-28"
              />
            </div>
            <Button
              type="button"
              variant="outline"
              disabled={!groupName.trim() || createGroup.isPending}
              onClick={() => createGroup.mutate()}
            >
              Add group
            </Button>
            <p className="w-full text-xs text-muted-foreground">
              Group discount auto-applies at POS when the customer is selected and no manual invoice
              discount is entered.
            </p>
          </div>
          {groups.isError ? (
            <p className="mt-2 text-sm text-destructive">Could not load customer groups.</p>
          ) : activeGroups.length > 0 ? (
            <ul className="mt-3 flex flex-wrap gap-2 text-sm">
              {activeGroups.map((g) => (
                <li key={g.id} className="flex items-center gap-2 rounded-full border px-3 py-1">
                  <span className="font-medium">{g.name}</span>
                  {g.discountPercent ? (
                    <span className="text-muted-foreground">{g.discountPercent}% off</span>
                  ) : null}
                  <span className="text-xs text-muted-foreground">
                    {g.customerCount ?? 0} customers
                  </span>
                  <button
                    type="button"
                    aria-label={`Archive group ${g.name}`}
                    className="text-muted-foreground hover:text-destructive"
                    disabled={archiveGroup.isPending}
                    onClick={() => archiveGroup.mutate(g.id)}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('customers.searchPh')}
            className="max-w-sm"
            aria-label="Search customers"
          />
          <select
            className={`${selectClass} h-10`}
            aria-label="Filter by group"
            value={groupFilter}
            onChange={(e) => setGroupFilter(e.target.value)}
          >
            <option value="">{t('common.allGroups')}</option>
            {activeGroups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={dueOnly}
              onChange={(e) => setDueOnly(e.target.checked)}
              className="h-4 w-4"
            />
            {t('customers.dueOnly')}
          </label>
        </div>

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
              No customers match. Add one above, or quick-create from the POS during a sale.
            </p>
          ) : (
            <ul className="divide-y">
              {customers.data.items.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
                  <span className="min-w-52 flex-1">
                    <button
                      type="button"
                      className="block text-left font-medium underline-offset-2 hover:underline"
                      onClick={() => setSelectedId(selectedId === c.id ? null : c.id)}
                    >
                      {c.name}
                    </button>
                    <span className="block text-xs text-muted-foreground">
                      {c.phone ?? 'no phone'}
                      {c.priceTier === 'WHOLESALE' ? ` · ${t('customers.wholesaleBadge')}` : ''}
                      {c.discountPercent ? ` · -${c.discountPercent}%` : ''}
                      {c.group
                        ? ` · ${c.group.name}${c.group.discountPercent ? ` (${c.group.discountPercent}% off)` : ''}`
                        : ''}
                      {[c.area, c.city].filter(Boolean).length
                        ? ` · ${[c.area, c.city].filter(Boolean).join(', ')}`
                        : c.address
                          ? ` · ${c.address}`
                          : ''}
                      {Number(c.creditLimit) > 0 ? ` · limit ${taka(c.creditLimit)}` : ''}
                    </span>
                  </span>
                  <select
                    className={`${selectClass} h-9`}
                    aria-label={`${t('customers.priceTier')} — ${c.name}`}
                    value={c.priceTier ?? 'RETAIL'}
                    disabled={assignTier.isPending}
                    onChange={(e) =>
                      assignTier.mutate({
                        customerId: c.id,
                        priceTier: e.target.value as 'RETAIL' | 'WHOLESALE',
                      })
                    }
                  >
                    <option value="RETAIL">{t('customers.retail')}</option>
                    <option value="WHOLESALE">{t('customers.wholesale')}</option>
                  </select>
                  <select
                    className={`${selectClass} h-9`}
                    aria-label={`Group for ${c.name}`}
                    value={c.groupId ?? ''}
                    disabled={assignGroup.isPending}
                    onChange={(e) =>
                      assignGroup.mutate({ customerId: c.id, groupId: e.target.value || undefined })
                    }
                  >
                    <option value="">{t('common.noGroup')}</option>
                    {activeGroups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                  <span
                    className={
                      Number(c.currentBalance) > 0
                        ? 'font-bold text-destructive'
                        : 'text-muted-foreground'
                    }
                  >
                    Due {taka(c.currentBalance)}
                  </span>
                  <span className="text-muted-foreground">
                    ★ {formatPoints(c.loyaltyPoints ?? 0)} pts
                  </span>
                  {Number(c.walletBalance ?? 0) > 0 ? (
                    <span className="font-medium text-emerald-700 dark:text-emerald-300">
                      {t('wallet.balance')} {taka(c.walletBalance ?? 0)}
                    </span>
                  ) : null}
                  {Number(c.currentBalance) > 0 &&
                  whatsAppLink(
                    c.phone,
                    `Assalamu alaikum ${c.name}, apnar baki ${taka(c.currentBalance)}. Somoy kore porishodh korle upokrito hobo. Dhonnobad!`,
                  ) ? (
                    <Button type="button" size="sm" variant="outline" asChild>
                      <a
                        href={whatsAppLink(
                          c.phone,
                          `Assalamu alaikum ${c.name}, apnar baki ${taka(c.currentBalance)}. Somoy kore porishodh korle upokrito hobo. Dhonnobad!`,
                        )!}
                        target="_blank"
                        rel="noreferrer"
                      >
                        WhatsApp reminder
                      </a>
                    </Button>
                  ) : null}
                  {Number(c.currentBalance) > 0 ? (
                    <span className="flex flex-wrap items-center gap-2">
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
                        <option value="CASH">{t('common.cash')}</option>
                        <option value="BKASH">bKash</option>
                        <option value="NAGAD">Nagad</option>
                        <option value="CARD">{t('common.card')}</option>
                        <option value="BANK">{t('common.bank')}</option>
                      </select>
                      {(collectMethod[c.id] ?? 'CASH') === 'BANK' && bankOptions.length > 0 ? (
                        <select
                          value={collectBankId[c.id] ?? ''}
                          onChange={(e) =>
                            setCollectBankId((prev) => ({ ...prev, [c.id]: e.target.value }))
                          }
                          className={`${selectClass} h-9`}
                          aria-label="Bank account for collection"
                        >
                          <option value="">Bank (not tracked)</option>
                          {bankOptions.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.name}
                            </option>
                          ))}
                        </select>
                      ) : null}
                      <Button
                        type="button"
                        size="sm"
                        disabled={collect.isPending || !(Number(collectAmount[c.id]) > 0)}
                        onClick={() => collect.mutate(c.id)}
                      >
                        {t('customers.collect')}
                      </Button>
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>

        {selectedId ? (
          <section className="rounded-xl border bg-card p-4">
            <div className="mb-3 flex items-start gap-2">
              <h2 className="flex-1 font-semibold">
                {detail.data ? detail.data.name : 'Customer profile'}
                {detail.data?.group ? (
                  <span className="ml-2 text-sm font-normal text-muted-foreground">
                    {detail.data.group.name}
                    {detail.data.group.discountPercent
                      ? ` · ${detail.data.group.discountPercent}% POS discount`
                      : ''}
                  </span>
                ) : null}
              </h2>
              <Button type="button" size="sm" variant="outline" onClick={() => setSelectedId(null)}>
                Close
              </Button>
            </div>
            {detail.isLoading ? (
              <p className="text-sm text-muted-foreground">Loading profile…</p>
            ) : detail.isError ? (
              <p className="text-sm text-destructive">Could not load customer profile.</p>
            ) : detail.data ? (
              <>
                <div className="grid gap-3 text-sm sm:grid-cols-3 lg:grid-cols-6">
                  {(
                    [
                      ['Orders', String(detail.data.totals.orders)],
                      ['Total purchased', taka(detail.data.totals.totalPurchased)],
                      ['Total paid', taka(detail.data.totals.totalPaid)],
                      ['Returned', taka(detail.data.totals.totalReturned)],
                      ['Due now', taka(detail.data.currentBalance)],
                      [
                        'Last purchase',
                        detail.data.totals.lastPurchaseAt
                          ? formatDhakaDate(detail.data.totals.lastPurchaseAt)
                          : '—',
                      ],
                    ] as [string, string][]
                  ).map(([label, value]) => (
                    <div key={label} className="rounded-lg border p-3">
                      <p className="text-xs text-muted-foreground">{label}</p>
                      <p className="mt-0.5 font-semibold">{value}</p>
                    </div>
                  ))}
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  {[
                    detail.data.phone,
                    detail.data.email,
                    detail.data.address,
                    detail.data.area,
                    detail.data.city,
                  ]
                    .filter(Boolean)
                    .join(' · ') || 'No contact details'}
                  {detail.data.birthday ? ` · Birthday ${detail.data.birthday}` : ''}
                  {detail.data.note ? ` · ${detail.data.note}` : ''}
                </p>

                <h3 className="mb-1 mt-4 font-medium">{t('customers.purchaseHistory')}</h3>
                {detail.data.recentSales.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No purchases yet.</p>
                ) : (
                  <ul className="divide-y text-sm">
                    {detail.data.recentSales.map((s) => (
                      <li key={s.id} className="flex flex-wrap items-center gap-3 py-2">
                        <span className="min-w-44 flex-1">
                          <span className="block font-medium">{s.invoiceNo}</span>
                          <span className="block text-xs text-muted-foreground">
                            {formatDhakaDateTime(s.soldAt)} · {s._count?.items ?? 0} items · {s.status}
                          </span>
                        </span>
                        <span>Total {taka(s.totalAmount)}</span>
                        <span className="text-muted-foreground">Paid {taka(s.paidAmount)}</span>
                        <span
                          className={
                            Number(s.dueAmount) > 0
                              ? 'font-semibold text-destructive'
                              : 'text-muted-foreground'
                          }
                        >
                          Due {taka(s.dueAmount)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}

                <h3 className="mb-1 mt-4 font-medium">{t('wallet.title')}</h3>
                <p className="text-sm">
                  {t('wallet.balance')}:{' '}
                  <strong>{taka(wallet.data?.balance ?? detail.data.walletBalance ?? 0)}</strong>
                </p>
                <p className="text-xs text-muted-foreground">{t('wallet.hint')}</p>
                <div className="mt-2 flex flex-wrap items-end gap-2">
                  <div className="space-y-1">
                    <Label htmlFor="wallet-amount">{t('wallet.amount')}</Label>
                    <Input
                      id="wallet-amount"
                      value={walletAmount}
                      inputMode="decimal"
                      placeholder="500"
                      className="w-32"
                      onChange={(e) => setWalletAmount(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="wallet-method">{t('wallet.method')}</Label>
                    <select
                      id="wallet-method"
                      className={selectClass}
                      value={walletMethod}
                      onChange={(e) => setWalletMethod(e.target.value)}
                    >
                      <option value="CASH">{t('common.cash')}</option>
                      <option value="BKASH">bKash</option>
                      <option value="NAGAD">Nagad</option>
                      <option value="CARD">{t('common.card')}</option>
                      <option value="BANK">{t('common.bank')}</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="wallet-ref">{t('wallet.reference')}</Label>
                    <Input
                      id="wallet-ref"
                      value={walletReference}
                      className="w-40"
                      onChange={(e) => setWalletReference(e.target.value)}
                    />
                  </div>
                  <Button
                    type="button"
                    className="min-h-11"
                    disabled={!(Number(walletAmount) > 0) || walletTopUp.isPending}
                    onClick={() => walletTopUp.mutate()}
                  >
                    {t('wallet.topUp')}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    disabled={
                      !(Number(walletAmount) > 0) ||
                      Number(walletAmount) > Number(wallet.data?.balance ?? 0) ||
                      walletRefund.isPending
                    }
                    onClick={() => walletRefund.mutate()}
                  >
                    {t('wallet.refundOut')}
                  </Button>
                </div>
                {wallet.isLoading ? (
                  <p className="mt-2 text-sm text-muted-foreground">Loading…</p>
                ) : wallet.data && wallet.data.entries.length > 0 ? (
                  <ul className="mt-2 divide-y text-sm">
                    {wallet.data.entries.map((entry) => (
                      <li key={entry.id} className="flex flex-wrap justify-between gap-2 py-2">
                        <span>
                          {t(`wallet.entry.${entry.type}` as I18nKey)}
                          <span className="block text-xs text-muted-foreground">
                            {formatDhakaDateTime(entry.createdAt)}
                            {entry.note ? ` · ${entry.note}` : ''}
                          </span>
                        </span>
                        <span className="text-right">
                          <span className="font-semibold">{taka(entry.amount)}</span>
                          <span className="block text-xs text-muted-foreground">
                            {t('wallet.balance')}: {taka(entry.balanceAfter)}
                          </span>
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2 text-sm text-muted-foreground">{t('wallet.empty')}</p>
                )}

                <h3 className="mb-1 mt-4 font-medium">{t('customers.ledger')}</h3>
                {ledger.isLoading ? (
                  <p className="text-sm text-muted-foreground">Loading ledger…</p>
                ) : ledger.isError ? (
                  <p className="text-sm text-destructive">Could not load ledger.</p>
                ) : ledger.data ? (
                  <>
                    {ledger.data.entries.length === 0 ? (
                      <p className="text-sm text-muted-foreground">No ledger entries yet.</p>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-sm">
                          <thead>
                            <tr className="border-b text-xs text-muted-foreground">
                              <th className="py-2 pr-2 font-medium">{t('common.date')}</th>
                              <th className="py-2 pr-2 font-medium">Particulars</th>
                              <th className="py-2 pr-2 text-right font-medium">Debit (due +)</th>
                              <th className="py-2 pr-2 text-right font-medium">Credit (due −)</th>
                              <th className="py-2 text-right font-medium">
                                {t('customers.balanceDue')}
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y">
                            {ledger.data.entries.map((e) => (
                              <tr key={e.id}>
                                <td className="whitespace-nowrap py-2 pr-2">{e.date}</td>
                                <td className="py-2 pr-2">{e.label}</td>
                                <td className="py-2 pr-2 text-right">
                                  {Number(e.debit) > 0 ? taka(e.debit) : '—'}
                                </td>
                                <td className="py-2 pr-2 text-right">
                                  {Number(e.credit) > 0 ? taka(e.credit) : '—'}
                                </td>
                                <td className="py-2 text-right font-medium">
                                  {taka(e.runningBalance)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                    <p className="mt-2 text-xs text-muted-foreground">
                      Ledger balance {taka(ledger.data.computedBalance)} · Customer due{' '}
                      {taka(ledger.data.currentBalance)} ·{' '}
                      {ledger.data.reconciles ? 'Reconciles' : 'Does not reconcile — check entries'}
                    </p>
                  </>
                ) : null}
              </>
            ) : null}
          </section>
        ) : null}
      </div>
    </AppShell>
  );
}
