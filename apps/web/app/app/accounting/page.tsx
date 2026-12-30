'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Calculator } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { AppShell } from '@/components/app-shell';
import { useBusiness } from '@/lib/use-business';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type BookEntry } from '@/lib/api';
import { useLang } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { useSessionStore } from '@/stores/session';

const selectClass =
  'flex h-10 rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const METHODS = ['CASH', 'BANK', 'BKASH', 'NAGAD', 'CARD'] as const;

type Tab = 'overview' | 'expenses' | 'income' | 'cashbook' | 'bank' | 'ar-ap';
const TABS = [
  { id: 'overview', labelKey: 'accounting.tabOverview' },
  { id: 'expenses', labelKey: 'accounting.tabExpenses' },
  { id: 'income', labelKey: 'accounting.tabIncome' },
  { id: 'cashbook', labelKey: 'accounting.tabCashbook' },
  { id: 'bank', labelKey: 'accounting.tabBank' },
  { id: 'ar-ap', labelKey: 'accounting.tabArAp' },
] as const satisfies readonly { id: Tab; labelKey: string }[];

function SectionError({ message, retry }: { message: string; retry: () => void }) {
  const { t } = useLang();
  return (
    <p className="text-sm text-destructive">
      {message}{' '}
      <button type="button" className="underline" onClick={retry}>
        {t('accounting.retry')}
      </button>
    </p>
  );
}

function BookTable({ entries }: { entries: BookEntry[] }) {
  const { t } = useLang();
  const { money: taka } = useBusiness();
  if (entries.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">
        {t('accounting.noMovements')}
      </p>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b text-xs text-muted-foreground">
            <th className="py-2 pr-2 font-medium">{t('common.date')}</th>
            <th className="py-2 pr-2 font-medium">{t('accounting.particulars')}</th>
            <th className="py-2 pr-2 text-right font-medium">{t('accounting.inLabel')}</th>
            <th className="py-2 pr-2 text-right font-medium">{t('accounting.outLabel')}</th>
            <th className="py-2 text-right font-medium">{t('accounting.balance')}</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {entries.map((e) => (
            <tr key={e.id}>
              <td className="whitespace-nowrap py-2 pr-2">{e.date}</td>
              <td className="py-2 pr-2">
                {e.label}
                {e.reference ? (
                  <span className="block text-xs text-muted-foreground">{e.reference}</span>
                ) : null}
              </td>
              <td className="py-2 pr-2 text-right text-emerald-600 dark:text-emerald-400">
                {e.direction === 'IN' ? taka(e.amount) : '—'}
              </td>
              <td className="py-2 pr-2 text-right text-destructive">
                {e.direction === 'OUT' ? taka(e.amount) : '—'}
              </td>
              <td className="py-2 text-right font-medium">{taka(e.runningBalance)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function AccountingPage() {
  const { money: taka, today: businessToday, currencyLabel } = useBusiness();
  const { t } = useLang();
  const methodLabel = (method: string) =>
    method === 'CASH'
      ? t('accounting.methodCash')
      : method === 'BANK'
        ? t('accounting.methodBank')
        : method === 'CARD'
          ? t('accounting.methodCard')
          : method === 'BKASH'
            ? 'bKash'
            : method === 'NAGAD'
              ? 'Nagad'
              : method;
  const ready = useProtected();
  const queryClient = useQueryClient();
  // Attribute new expense/income to the branch selected in the shell.
  // Branch-less rows are shop overhead and are excluded from a
  // single-branch dashboard, which made expenses invisible there
  // (live QA 2026-12-25).
  const shellBranchId = useSessionStore((s) => s.branchId);
  const today = businessToday();
  const [tab, setTab] = useState<Tab>('overview');
  const [from, setFrom] = useState(`${today.slice(0, 8)}01`);
  const [to, setTo] = useState(today);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // expense form
  const [expTitle, setExpTitle] = useState('');
  const [expAmount, setExpAmount] = useState('');
  const [expCategoryId, setExpCategoryId] = useState('');
  const [expMethod, setExpMethod] = useState<string>('CASH');
  const [expBankId, setExpBankId] = useState('');
  const [expDate, setExpDate] = useState(today);
  const [newCategory, setNewCategory] = useState('');
  // income form
  const [incSource, setIncSource] = useState('');
  const [incAmount, setIncAmount] = useState('');
  const [incMethod, setIncMethod] = useState<string>('CASH');
  const [incBankId, setIncBankId] = useState('');
  const [incDate, setIncDate] = useState(today);
  // bank form
  const [bankName, setBankName] = useState('');
  const [bankLabel, setBankLabel] = useState('');
  const [bankNumber, setBankNumber] = useState('');
  const [bankBranch, setBankBranch] = useState('');
  const [bankOpening, setBankOpening] = useState('');
  const [ledgerAccountId, setLedgerAccountId] = useState('');

  const summary = useQuery({
    queryKey: ['accounting', 'summary'],
    queryFn: () => api.financialSummary(),
    enabled: ready && tab === 'overview',
  });
  const pnl = useQuery({
    queryKey: ['accounting', 'pnl', from, to],
    queryFn: () => api.profitLoss({ from, to }),
    enabled: ready && tab === 'overview',
  });
  const categories = useQuery({
    queryKey: ['accounting', 'categories'],
    queryFn: () => api.expenseCategories(),
    enabled: ready && tab === 'expenses',
  });
  const expenses = useQuery({
    queryKey: ['accounting', 'expenses', from, to],
    queryFn: () => api.expenses({ from, to, pageSize: '100' }),
    enabled: ready && tab === 'expenses',
  });
  const income = useQuery({
    queryKey: ['accounting', 'income', from, to],
    queryFn: () => api.incomeEntries({ from, to, pageSize: '100' }),
    enabled: ready && tab === 'income',
  });
  const bankAccounts = useQuery({
    queryKey: ['accounting', 'bank-accounts'],
    queryFn: () => api.bankAccounts(),
    enabled: ready && (tab === 'bank' || tab === 'expenses' || tab === 'income'),
  });
  const cashbook = useQuery({
    queryKey: ['accounting', 'cashbook', from, to],
    queryFn: () => api.cashbook({ from, to }),
    enabled: ready && tab === 'cashbook',
  });
  const bankLedger = useQuery({
    queryKey: ['accounting', 'bank-ledger', ledgerAccountId, from, to],
    queryFn: () => api.bankLedger(ledgerAccountId, { from, to }),
    enabled: ready && tab === 'bank' && Boolean(ledgerAccountId),
  });
  const receivables = useQuery({
    queryKey: ['accounting', 'receivables'],
    queryFn: () => api.receivables(),
    enabled: ready && tab === 'ar-ap',
  });
  const payables = useQuery({
    queryKey: ['accounting', 'payables'],
    queryFn: () => api.payables(),
    enabled: ready && tab === 'ar-ap',
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['accounting'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard'] });
  };
  const fail = (err: Error) => setError(err.message);

  const createExpense = useMutation({
    mutationFn: () =>
      api.createExpense({
        title: expTitle.trim(),
        amount: Number(expAmount),
        categoryId: expCategoryId || undefined,
        paymentMethod: expMethod,
        bankAccountId: expMethod === 'BANK' && expBankId ? expBankId : undefined,
        branchId: shellBranchId ?? undefined,
        expenseDate: expDate,
      }),
    onSuccess: () => {
      setExpTitle('');
      setExpAmount('');
      setError(null);
      setNotice(t('accounting.expenseRecorded'));
      invalidate();
    },
    onError: fail,
  });
  const voidExpense = useMutation({
    mutationFn: (id: string) => api.voidExpense(id, 'Voided from accounting page'),
    onSuccess: () => {
      setNotice(t('accounting.expenseVoided'));
      invalidate();
    },
    onError: fail,
  });
  const createCategory = useMutation({
    mutationFn: () => api.createExpenseCategory({ name: newCategory.trim() }),
    onSuccess: () => {
      setNewCategory('');
      invalidate();
    },
    onError: fail,
  });
  const createIncome = useMutation({
    mutationFn: () =>
      api.createIncome({
        source: incSource.trim(),
        amount: Number(incAmount),
        method: incMethod,
        bankAccountId: incMethod === 'BANK' && incBankId ? incBankId : undefined,
        branchId: shellBranchId ?? undefined,
        incomeDate: incDate,
      }),
    onSuccess: () => {
      setIncSource('');
      setIncAmount('');
      setError(null);
      setNotice(t('accounting.incomeRecorded'));
      invalidate();
    },
    onError: fail,
  });
  const voidIncome = useMutation({
    mutationFn: (id: string) => api.voidIncome(id, 'Voided from accounting page'),
    onSuccess: () => {
      setNotice(t('accounting.incomeVoided'));
      invalidate();
    },
    onError: fail,
  });
  const createBank = useMutation({
    mutationFn: () =>
      api.createBankAccount({
        name: bankLabel.trim(),
        bankName: bankName.trim(),
        accountNumber: bankNumber.trim(),
        branchName: bankBranch.trim() || undefined,
        openingBalance: bankOpening ? Number(bankOpening) : undefined,
      }),
    onSuccess: () => {
      setBankLabel('');
      setBankName('');
      setBankNumber('');
      setBankBranch('');
      setBankOpening('');
      setError(null);
      setNotice(t('accounting.bankAdded'));
      invalidate();
    },
    onError: fail,
  });
  const archiveBank = useMutation({
    mutationFn: (id: string) => api.archiveBankAccount(id),
    onSuccess: () => invalidate(),
    onError: fail,
  });

  function onExpense(e: FormEvent) {
    e.preventDefault();
    if (expTitle.trim() && Number(expAmount) > 0) createExpense.mutate();
  }
  function onIncome(e: FormEvent) {
    e.preventDefault();
    if (incSource.trim() && Number(incAmount) > 0) createIncome.mutate();
  }
  function onBank(e: FormEvent) {
    e.preventDefault();
    if (bankLabel.trim() && bankName.trim() && bankNumber.trim()) createBank.mutate();
  }

  const bankOptions = (bankAccounts.data?.items ?? []).filter((b) => b.isActive);
  const cards = summary.data
    ? [
        { label: t('accounting.cashBalance'), value: summary.data.cashBalance },
        {
          label: `${t('accounting.bankBalance')} (${summary.data.bankAccountCount} ${t('accounting.accountsSuffix')})`,
          value: summary.data.bankBalance,
        },
        {
          label: `${t('accounting.receivableBaki')} (${summary.data.receivableCustomerCount})`,
          value: summary.data.receivables,
        },
        {
          label: `${t('accounting.payableSuppliers')} (${summary.data.payableSupplierCount})`,
          value: summary.data.payables,
        },
        { label: t('accounting.inventoryAtCost'), value: summary.data.inventoryValueAtCost },
        { label: t('accounting.netPosition'), value: summary.data.netPosition },
      ]
    : [];

  return (
    <AppShell>
      <div className="space-y-4">
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <Calculator className="h-5 w-5" aria-hidden /> {t('nav.accounting')}
        </h1>
        {error ? (
          <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {notice ? (
          <p className="rounded-lg border border-primary/40 bg-primary/10 px-3 py-2 text-sm">{notice}</p>
        ) : null}

        <div className="flex flex-wrap items-end gap-2">
          <div className="flex flex-wrap gap-1" role="tablist" aria-label={t('accounting.sectionsAria')}>
            {TABS.map((tabItem) => (
              <Button
                key={tabItem.id}
                type="button"
                size="sm"
                variant={tab === tabItem.id ? 'default' : 'outline'}
                onClick={() => setTab(tabItem.id)}
              >
                {t(tabItem.labelKey)}
              </Button>
            ))}
          </div>
          <span className="ml-auto flex max-w-full flex-wrap items-end gap-2">
            <span className="space-y-1">
              <Label htmlFor="acc-from">{t('accounting.from')}</Label>
              <Input id="acc-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </span>
            <span className="space-y-1">
              <Label htmlFor="acc-to">{t('accounting.to')}</Label>
              <Input id="acc-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
            </span>
          </span>
        </div>

        {tab === 'overview' ? (
          <div className="space-y-4">
            <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {summary.isLoading ? (
                <p className="text-sm text-muted-foreground">{t('accounting.loadingSummary')}</p>
              ) : summary.isError ? (
                <SectionError message={t('accounting.couldNotLoadSummary')} retry={() => summary.refetch()} />
              ) : (
                cards.map((c) => (
                  <div key={c.label} className="rounded-xl border bg-card p-4">
                    <p className="text-xs text-muted-foreground">{c.label}</p>
                    <p className={`mt-1 text-xl font-bold ${Number(c.value) < 0 ? 'text-destructive' : ''}`}>
                      {taka(c.value)}
                    </p>
                  </div>
                ))
              )}
            </section>
            {summary.data ? (
              <p className="text-xs text-muted-foreground">{t('accounting.netPositionFormula')}</p>
            ) : null}

            <section className="rounded-xl border bg-card p-4">
              <h2 className="mb-3 font-semibold">{t('accounting.profitLoss')} ({from} → {to})</h2>
              {pnl.isLoading ? (
                <p className="text-sm text-muted-foreground">{t('accounting.loadingPnl')}</p>
              ) : pnl.isError ? (
                <SectionError message={t('accounting.couldNotLoadPnl')} retry={() => pnl.refetch()} />
              ) : pnl.data ? (
                <div className="grid gap-6 md:grid-cols-2">
                  <dl className="space-y-1 text-sm">
                    {(
                      [
                        [t('accounting.grossSales'), pnl.data.current.grossSales],
                        [t('accounting.discountsGiven'), `-${pnl.data.current.discounts}`],
                        [t('accounting.taxCollected'), pnl.data.current.taxCollected],
                        [t('accounting.revenue'), pnl.data.current.revenue],
                        [t('accounting.cogs'), `-${pnl.data.current.cogs}`],
                        [t('accounting.grossProfit'), pnl.data.current.grossProfit],
                        [t('accounting.tabExpenses'), `-${pnl.data.current.totalExpenses}`],
                        [t('accounting.tabIncome'), pnl.data.current.otherIncome],
                      ] as [string, string][]
                    ).map(([label, value]) => (
                      <div key={label} className="flex justify-between border-b border-dashed py-1">
                        <dt className="text-muted-foreground">{label}</dt>
                        <dd className="font-medium">{taka(value)}</dd>
                      </div>
                    ))}
                    <div className="flex justify-between py-2 text-base font-bold">
                      <dt>{t('accounting.netProfit')}</dt>
                      <dd className={Number(pnl.data.current.netProfit) < 0 ? 'text-destructive' : 'text-emerald-600 dark:text-emerald-400'}>
                        {taka(pnl.data.current.netProfit)}
                      </dd>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {t('accounting.previousPeriodNet')}: {taka(pnl.data.previous.netProfit)} · {t('accounting.orders')}:{' '}
                      {pnl.data.current.orders} · {t('accounting.returnsValueNote')}:{' '}
                      {taka(pnl.data.current.returnsValue)}
                    </p>
                  </dl>
                  <div className="space-y-4 text-sm">
                    <div>
                      <h3 className="mb-1 font-medium">{t('accounting.expensesByCategory')}</h3>
                      {pnl.data.current.expensesByCategory.length === 0 ? (
                        <p className="text-muted-foreground">{t('accounting.noExpensesInRange')}</p>
                      ) : (
                        <ul className="divide-y">
                          {pnl.data.current.expensesByCategory.map((c) => (
                            <li key={c.category} className="flex justify-between py-1">
                              <span>{c.category} <span className="text-xs text-muted-foreground">×{c.count}</span></span>
                              <span className="font-medium">{taka(c.amount)}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <div>
                      <h3 className="mb-1 font-medium">{t('accounting.otherIncomeBySource')}</h3>
                      {pnl.data.current.otherIncomeBySource.length === 0 ? (
                        <p className="text-muted-foreground">{t('accounting.noOtherIncomeInRange')}</p>
                      ) : (
                        <ul className="divide-y">
                          {pnl.data.current.otherIncomeBySource.map((c) => (
                            <li key={c.source} className="flex justify-between py-1">
                              <span>{c.source}</span>
                              <span className="font-medium">{taka(c.amount)}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                </div>
              ) : null}
            </section>
          </div>
        ) : null}

        {tab === 'expenses' ? (
          <div className="space-y-4">
            <form onSubmit={onExpense} className="flex flex-wrap items-end gap-2 rounded-xl border bg-card p-4">
              <div className="min-w-48 flex-1 space-y-1">
                <Label htmlFor="exp-title">{t('accounting.expenseTitle')}</Label>
                <Input id="exp-title" value={expTitle} onChange={(e) => setExpTitle(e.target.value)} required placeholder={t('accounting.expenseTitlePh')} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="exp-amount">{currencyLabel(t('accounting.amountTaka'))}</Label>
                <Input id="exp-amount" value={expAmount} inputMode="decimal" onChange={(e) => setExpAmount(e.target.value)} required className="w-32" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="exp-category">{t('common.category')}</Label>
                <select id="exp-category" className={selectClass} value={expCategoryId} onChange={(e) => setExpCategoryId(e.target.value)}>
                  <option value="">{t('accounting.otherDefault')}</option>
                  {(categories.data?.items ?? []).filter((c) => c.isActive).map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="exp-method">{t('accounting.paidVia')}</Label>
                <select id="exp-method" className={selectClass} value={expMethod} onChange={(e) => setExpMethod(e.target.value)}>
                  {METHODS.map((m) => <option key={m} value={m}>{methodLabel(m)}</option>)}
                </select>
              </div>
              {expMethod === 'BANK' ? (
                <div className="space-y-1">
                  <Label htmlFor="exp-bank">{t('accounting.bankAccount')}</Label>
                  <select id="exp-bank" className={selectClass} value={expBankId} onChange={(e) => setExpBankId(e.target.value)}>
                    <option value="">{t('accounting.notTracked')}</option>
                    {bankOptions.map((b) => (
                      <option key={b.id} value={b.id}>{b.name} · {b.accountNumberMasked}</option>
                    ))}
                  </select>
                </div>
              ) : null}
              <div className="space-y-1">
                <Label htmlFor="exp-date">{t('common.date')}</Label>
                <Input id="exp-date" type="date" value={expDate} onChange={(e) => setExpDate(e.target.value)} />
              </div>
              <Button type="submit" disabled={createExpense.isPending || !expTitle.trim() || !(Number(expAmount) > 0)}>
                {t('accounting.addExpense')}
              </Button>
            </form>

            <section className="rounded-xl border bg-card p-4">
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <h2 className="font-semibold">{t('accounting.tabExpenses')}</h2>
                {expenses.data ? (
                  <span className="text-sm text-muted-foreground">
                    {t('accounting.postedTotalInRange')}: {taka(expenses.data.postedTotal)}
                  </span>
                ) : null}
                <span className="ml-auto flex items-center gap-2">
                  <Input value={newCategory} onChange={(e) => setNewCategory(e.target.value)} placeholder={t('accounting.newCategoryPh')} aria-label={t('accounting.newCategoryAria')} className="h-9 w-40" />
                  <Button type="button" size="sm" variant="outline" disabled={!newCategory.trim() || createCategory.isPending} onClick={() => createCategory.mutate()}>
                    {t('accounting.addCategory')}
                  </Button>
                </span>
              </div>
              {categories.data ? (
                <p className="mb-3 text-xs text-muted-foreground">
                  {t('accounting.categoriesPrefix')}: {categories.data.items.filter((c) => c.isActive).map((c) => c.name).join(' · ')}
                </p>
              ) : null}
              {expenses.isLoading ? (
                <p className="text-sm text-muted-foreground">{t('accounting.loadingExpenses')}</p>
              ) : expenses.isError ? (
                <SectionError message={t('accounting.couldNotLoadExpenses')} retry={() => expenses.refetch()} />
              ) : !expenses.data || expenses.data.items.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">{t('accounting.noExpensesThisRange')}</p>
              ) : (
                <ul className="divide-y text-sm">
                  {expenses.data.items.map((x) => (
                    <li key={x.id} className="flex flex-wrap items-center gap-3 py-2">
                      <span className="min-w-52 flex-1">
                        <span className={`block font-medium ${x.status === 'VOID' ? 'line-through opacity-60' : ''}`}>{x.title}</span>
                        <span className="block text-xs text-muted-foreground">
                          {x.expenseDate} · {x.categoryName} · {methodLabel(x.paymentMethod)}
                          {x.bankAccount ? ` · ${x.bankAccount.name}` : ''}
                          {x.status === 'VOID' ? ` · ${t('accounting.voidBadge')}${x.voidReason ? ` (${x.voidReason})` : ''}` : ''}
                        </span>
                      </span>
                      <span className="font-semibold">{taka(x.amount)}</span>
                      {x.status === 'POSTED' ? (
                        <Button type="button" size="sm" variant="outline" disabled={voidExpense.isPending} onClick={() => voidExpense.mutate(x.id)}>
                          {t('accounting.void')}
                        </Button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        ) : null}

        {tab === 'income' ? (
          <div className="space-y-4">
            <form onSubmit={onIncome} className="flex flex-wrap items-end gap-2 rounded-xl border bg-card p-4">
              <div className="min-w-48 flex-1 space-y-1">
                <Label htmlFor="inc-source">{t('accounting.incomeSource')}</Label>
                <Input id="inc-source" value={incSource} onChange={(e) => setIncSource(e.target.value)} required placeholder={t('accounting.incomeSourcePh')} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="inc-amount">{currencyLabel(t('accounting.amountTaka'))}</Label>
                <Input id="inc-amount" value={incAmount} inputMode="decimal" onChange={(e) => setIncAmount(e.target.value)} required className="w-32" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="inc-method">{t('accounting.receivedVia')}</Label>
                <select id="inc-method" className={selectClass} value={incMethod} onChange={(e) => setIncMethod(e.target.value)}>
                  {METHODS.map((m) => <option key={m} value={m}>{methodLabel(m)}</option>)}
                </select>
              </div>
              {incMethod === 'BANK' ? (
                <div className="space-y-1">
                  <Label htmlFor="inc-bank">{t('accounting.bankAccount')}</Label>
                  <select id="inc-bank" className={selectClass} value={incBankId} onChange={(e) => setIncBankId(e.target.value)}>
                    <option value="">{t('accounting.notTracked')}</option>
                    {bankOptions.map((b) => (
                      <option key={b.id} value={b.id}>{b.name} · {b.accountNumberMasked}</option>
                    ))}
                  </select>
                </div>
              ) : null}
              <div className="space-y-1">
                <Label htmlFor="inc-date">{t('common.date')}</Label>
                <Input id="inc-date" type="date" value={incDate} onChange={(e) => setIncDate(e.target.value)} />
              </div>
              <Button type="submit" disabled={createIncome.isPending || !incSource.trim() || !(Number(incAmount) > 0)}>
                {t('accounting.addIncome')}
              </Button>
            </form>
            <section className="rounded-xl border bg-card p-4">
              <h2 className="mb-2 font-semibold">
                {t('accounting.tabIncome')}{' '}
                {income.data ? (
                  <span className="text-sm font-normal text-muted-foreground">
                    · {t('accounting.postedTotalLower')} {taka(income.data.postedTotal)}
                  </span>
                ) : null}
              </h2>
              {income.isLoading ? (
                <p className="text-sm text-muted-foreground">{t('accounting.loadingIncome')}</p>
              ) : income.isError ? (
                <SectionError message={t('accounting.couldNotLoadIncome')} retry={() => income.refetch()} />
              ) : !income.data || income.data.items.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  {t('accounting.noOtherIncomeThisRange')}
                </p>
              ) : (
                <ul className="divide-y text-sm">
                  {income.data.items.map((x) => (
                    <li key={x.id} className="flex flex-wrap items-center gap-3 py-2">
                      <span className="min-w-52 flex-1">
                        <span className={`block font-medium ${x.status === 'VOID' ? 'line-through opacity-60' : ''}`}>
                          {x.title ?? x.source}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {x.incomeDate} · {x.source} · {methodLabel(x.method)}
                          {x.bankAccount ? ` · ${x.bankAccount.name}` : ''}
                          {x.status === 'VOID' ? ` · ${t('accounting.voidBadge')}` : ''}
                        </span>
                      </span>
                      <span className="font-semibold">{taka(x.amount)}</span>
                      {x.status === 'POSTED' ? (
                        <Button type="button" size="sm" variant="outline" disabled={voidIncome.isPending} onClick={() => voidIncome.mutate(x.id)}>
                          {t('accounting.void')}
                        </Button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        ) : null}

        {tab === 'cashbook' ? (
          <section className="rounded-xl border bg-card p-4">
            <h2 className="mb-1 font-semibold">{t('accounting.tabCashbook')}</h2>
            {cashbook.isLoading ? (
              <p className="text-sm text-muted-foreground">{t('accounting.loadingCashbook')}</p>
            ) : cashbook.isError ? (
              <SectionError message={t('accounting.couldNotLoadCashbook')} retry={() => cashbook.refetch()} />
            ) : cashbook.data ? (
              <>
                <p className="mb-3 text-sm text-muted-foreground">
                  {t('accounting.opening')} {taka(cashbook.data.openingBalance)} · {t('accounting.inLabel')} {taka(cashbook.data.totalIn)} · {t('accounting.outLabel')}{' '}
                  {taka(cashbook.data.totalOut)} · {t('accounting.closing')}{' '}
                  <span className="font-semibold text-foreground">{taka(cashbook.data.closingBalance)}</span>
                  {cashbook.data.truncated ? ` · ${t('accounting.truncatedNote')}` : ''}
                </p>
                <BookTable entries={cashbook.data.entries} />
              </>
            ) : null}
          </section>
        ) : null}

        {tab === 'bank' ? (
          <div className="space-y-4">
            <form onSubmit={onBank} className="flex flex-wrap items-end gap-2 rounded-xl border bg-card p-4">
              <div className="space-y-1">
                <Label htmlFor="bank-label">{t('accounting.accountLabel')}</Label>
                <Input id="bank-label" value={bankLabel} onChange={(e) => setBankLabel(e.target.value)} required placeholder={t('accounting.accountLabelPh')} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="bank-name">{t('accounting.bankName')}</Label>
                <Input id="bank-name" value={bankName} onChange={(e) => setBankName(e.target.value)} required placeholder={t('accounting.bankNamePh')} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="bank-number">{t('accounting.accountNumber')}</Label>
                <Input id="bank-number" value={bankNumber} onChange={(e) => setBankNumber(e.target.value)} required />
              </div>
              <div className="space-y-1">
                <Label htmlFor="bank-branch">{t('accounting.branch')}</Label>
                <Input id="bank-branch" value={bankBranch} onChange={(e) => setBankBranch(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="bank-opening">{currencyLabel(t('accounting.openingBalanceTaka'))}</Label>
                <Input id="bank-opening" value={bankOpening} inputMode="decimal" onChange={(e) => setBankOpening(e.target.value)} className="w-36" />
              </div>
              <Button type="submit" disabled={createBank.isPending}>{t('accounting.addBankAccount')}</Button>
            </form>

            <section className="rounded-xl border bg-card p-4">
              <h2 className="mb-2 font-semibold">{t('accounting.tabBank')}</h2>
              {bankAccounts.isLoading ? (
                <p className="text-sm text-muted-foreground">{t('accounting.loadingBankAccounts')}</p>
              ) : bankAccounts.isError ? (
                <SectionError message={t('accounting.couldNotLoadBankAccounts')} retry={() => bankAccounts.refetch()} />
              ) : !bankAccounts.data || bankAccounts.data.items.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  {t('accounting.noBankAccounts')}
                </p>
              ) : (
                <ul className="divide-y text-sm">
                  {bankAccounts.data.items.map((b) => (
                    <li key={b.id} className="flex flex-wrap items-center gap-3 py-2">
                      <span className="min-w-52 flex-1">
                        <span className="block font-medium">{b.name}{b.isActive ? '' : ` ${t('accounting.archivedSuffix')}`}</span>
                        <span className="block text-xs text-muted-foreground">
                          {b.bankName} · {b.accountNumberMasked}
                          {b.branchName ? ` · ${b.branchName}` : ''}
                        </span>
                      </span>
                      {b.currentBalance !== undefined ? (
                        <span className="font-semibold">{taka(b.currentBalance)}</span>
                      ) : null}
                      <Button type="button" size="sm" variant="outline" onClick={() => setLedgerAccountId(b.id)}>
                        {t('accounting.ledger')}
                      </Button>
                      {b.isActive ? (
                        <Button type="button" size="sm" variant="outline" disabled={archiveBank.isPending} onClick={() => archiveBank.mutate(b.id)}>
                          {t('accounting.archive')}
                        </Button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {ledgerAccountId ? (
              <section className="rounded-xl border bg-card p-4">
                <h2 className="mb-1 font-semibold">{t('accounting.bankBook')}</h2>
                {bankLedger.isLoading ? (
                  <p className="text-sm text-muted-foreground">{t('accounting.loadingLedger')}</p>
                ) : bankLedger.isError ? (
                  <SectionError message={t('accounting.couldNotLoadLedger')} retry={() => bankLedger.refetch()} />
                ) : bankLedger.data ? (
                  <>
                    <p className="mb-3 text-sm text-muted-foreground">
                      {bankLedger.data.account.name} · {t('accounting.opening')} {taka(bankLedger.data.openingBalance)} · {t('accounting.inLabel')}{' '}
                      {taka(bankLedger.data.totalIn)} · {t('accounting.outLabel')} {taka(bankLedger.data.totalOut)} · {t('accounting.closing')}{' '}
                      <span className="font-semibold text-foreground">{taka(bankLedger.data.closingBalance)}</span>
                    </p>
                    <BookTable entries={bankLedger.data.entries} />
                  </>
                ) : null}
              </section>
            ) : null}
          </div>
        ) : null}

        {tab === 'ar-ap' ? (
          <div className="grid gap-4 lg:grid-cols-2">
            <section className="rounded-xl border bg-card p-4">
              <h2 className="mb-2 font-semibold">
                {t('accounting.accountsReceivable')}{' '}
                {receivables.data ? <span className="text-destructive">{taka(receivables.data.totalReceivable)}</span> : null}
              </h2>
              {receivables.isLoading ? (
                <p className="text-sm text-muted-foreground">{t('accounting.loadingReceivables')}</p>
              ) : receivables.isError ? (
                <SectionError message={t('accounting.couldNotLoadReceivables')} retry={() => receivables.refetch()} />
              ) : receivables.data ? (
                <>
                  <p className="mb-2 text-xs text-muted-foreground">
                    {t('accounting.aging')}: {receivables.data.aging.map((a) => `${a.label} ${taka(a.amount)} (${a.count})`).join(' · ')}
                  </p>
                  {receivables.data.items.length === 0 ? (
                    <p className="py-4 text-sm text-muted-foreground">{t('accounting.noCustomerDues')}</p>
                  ) : (
                    <ul className="divide-y text-sm">
                      {receivables.data.items.map((i) => (
                        <li key={i.customerId} className="flex items-center gap-3 py-2">
                          <span className="flex-1">
                            <span className="block font-medium">{i.name}</span>
                            <span className="block text-xs text-muted-foreground">
                              {i.phone ?? ''} {i.group ? `· ${i.group.name}` : ''} · {t('accounting.oldestDue')} {i.ageDays}d ({i.bucket})
                            </span>
                          </span>
                          <span className="font-semibold text-destructive">{taka(i.dueAmount)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              ) : null}
            </section>
            <section className="rounded-xl border bg-card p-4">
              <h2 className="mb-2 font-semibold">
                {t('accounting.accountsPayable')}{' '}
                {payables.data ? <span className="text-destructive">{taka(payables.data.totalPayable)}</span> : null}
              </h2>
              {payables.isLoading ? (
                <p className="text-sm text-muted-foreground">{t('accounting.loadingPayables')}</p>
              ) : payables.isError ? (
                <SectionError message={t('accounting.couldNotLoadPayables')} retry={() => payables.refetch()} />
              ) : payables.data ? (
                <>
                  <p className="mb-2 text-xs text-muted-foreground">
                    {t('accounting.aging')}: {payables.data.aging.map((a) => `${a.label} ${taka(a.amount)} (${a.count})`).join(' · ')}
                    {Number(payables.data.totalAdvance) > 0
                      ? ` · ${t('accounting.advancePaid')} ${taka(payables.data.totalAdvance)}`
                      : ''}
                  </p>
                  {payables.data.items.length === 0 ? (
                    <p className="py-4 text-sm text-muted-foreground">{t('accounting.nothingOwed')}</p>
                  ) : (
                    <ul className="divide-y text-sm">
                      {payables.data.items.map((i) => (
                        <li key={i.supplierId} className="flex items-center gap-3 py-2">
                          <span className="flex-1">
                            <span className="block font-medium">{i.name}</span>
                            <span className="block text-xs text-muted-foreground">
                              {i.phone ?? ''}
                              {i.bucket ? ` · ${t('accounting.oldestDue')} ${i.ageDays ?? 0}d (${i.bucket})` : ` · ${t('accounting.advanceLower')}`}
                            </span>
                          </span>
                          <span className="font-semibold">
                            {Number(i.payableAmount) > 0 ? taka(i.payableAmount) : `${t('accounting.advanceWord')} ${taka(i.advanceAmount)}`}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              ) : null}
            </section>
          </div>
        ) : null}
      </div>
    </AppShell>
  );
}
