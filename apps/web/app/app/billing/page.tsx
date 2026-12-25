'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CalendarClock, Check, CreditCard } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { api, type BillingCycle, type BillingGateway, type BillingPlan } from '@/lib/api';
import {
  daysUntil,
  featureLabels,
  formatDate,
  formatMoney,
  isUnlimited,
  limitLabel,
  moneyValue,
  planLimitLines,
  statusBadgeClass,
} from '@/lib/billing-format';
import { useProtected } from '@/lib/use-protected';

const GATEWAYS: { value: BillingGateway; label: string }[] = [
  { value: 'SSLCOMMERZ', label: 'SSLCommerz (card / mobile banking)' },
  { value: 'BKASH', label: 'bKash' },
  { value: 'NAGAD', label: 'Nagad' },
];

const selectClass =
  'flex h-9 rounded-md border border-input bg-background px-2 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

function UsageBar({ label, used, limit }: { label: string; used: number; limit: number | null }) {
  const unlimited = isUnlimited(limit);
  const percent = unlimited || !limit ? 0 : Math.min(100, Math.round((used / limit) * 100));
  const barClass =
    percent >= 100 ? 'bg-destructive' : percent >= 80 ? 'bg-amber-500' : 'bg-primary';
  return (
    <div>
      <div className="flex items-baseline justify-between text-sm">
        <span className="font-medium">{label}</span>
        <span className="text-muted-foreground">
          {used} / {limitLabel(limit)}
          {!unlimited && limit ? ` (${percent}%)` : ''}
        </span>
      </div>
      <div
        className="mt-1.5 h-2 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-valuenow={unlimited ? undefined : percent}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={`${label} usage`}
      >
        <div
          className={`h-full rounded-full transition-all ${unlimited ? 'bg-primary/40' : barClass}`}
          style={{ width: unlimited ? '100%' : `${percent}%` }}
        />
      </div>
      {!unlimited && limit != null && used >= limit && (
        <p className="mt-1 text-xs text-destructive">
          Limit reached — upgrade your plan to add more {label.toLowerCase()}.
        </p>
      )}
    </div>
  );
}

function BillingContent() {
  const ready = useProtected();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const paymentReturn = searchParams.get('payment') ?? searchParams.get('status');
  const [cycle, setCycle] = useState<BillingCycle>('MONTHLY');
  const [gateway, setGateway] = useState<BillingGateway>('SSLCOMMERZ');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const subscription = useQuery({
    queryKey: ['billing-subscription'],
    queryFn: api.billingSubscription,
    enabled: ready,
  });
  const plans = useQuery({
    queryKey: ['billing-plans'],
    queryFn: api.billingPlans,
    enabled: ready,
  });
  const invoices = useQuery({
    queryKey: ['billing-invoices'],
    queryFn: api.billingInvoices,
    enabled: ready,
  });
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, enabled: ready });
  const payments = useQuery({
    queryKey: ['billing-payments'],
    queryFn: api.billingPayments,
    enabled: ready,
  });

  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: ['billing-subscription'] });
    await queryClient.invalidateQueries({ queryKey: ['billing-invoices'] });
    await queryClient.invalidateQueries({ queryKey: ['billing-payments'] });
    await queryClient.invalidateQueries({ queryKey: ['me'] });
  };
  const onError = (err: unknown) => {
    setNotice(null);
    setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
  };

  // Checkout is the paying step: change-plan/renew only quote the amount
  // due, the plan actually changes after verified gateway payment. So an
  // upgrade/renew with an amount due chains straight into checkout.
  const checkout = useMutation({
    mutationFn: (plan: Pick<BillingPlan, 'code'>) =>
      api.billingCheckout({ planCode: plan.code, cycle, gateway }),
    onSuccess: (res) => {
      if (res.redirectUrl && /^https?:\/\//i.test(res.redirectUrl)) {
        setError(null);
        setNotice(`Redirecting to ${res.gateway} to pay ${formatMoney(res.amount)}…`);
        window.location.href = res.redirectUrl;
      } else {
        setError('The payment gateway did not return a checkout link. Please try again.');
      }
    },
    onError: (err) =>
      setError(
        `${err instanceof Error ? err.message : 'Checkout failed.'} You can pick another gateway above and use “Pay via gateway” on the plan.`,
      ),
  });

  const changePlan = useMutation({
    mutationFn: (plan: BillingPlan) => api.changePlan({ planCode: plan.code, cycle }),
    onSuccess: async (res, plan) => {
      setError(null);
      const due = moneyValue(res.amountDue);
      setNotice(
        res.message ||
          (res.action === 'DOWNGRADE_SCHEDULED'
            ? 'Downgrade scheduled — it takes effect at the next billing period.'
            : res.action === 'UNCHANGED'
              ? 'You are already on this plan.'
              : `Plan updated.${due > 0 ? ` ${formatMoney(due)} is due.` : ''}`),
      );
      await invalidate();
      if (res.action === 'UPGRADE' && due > 0) checkout.mutate(plan);
    },
    onError,
  });

  const renew = useMutation({
    mutationFn: () => api.renewSubscription({ cycle }),
    onSuccess: async (res) => {
      setError(null);
      const due = moneyValue(res.amountDue);
      setNotice(
        due > 0
          ? `Renewal amount ${formatMoney(due)} — taking you to checkout to complete payment.`
          : 'Subscription renewed.',
      );
      await invalidate();
      const planCode = res.planCode ?? subscription.data?.subscription?.plan.code;
      if (due > 0 && planCode) checkout.mutate({ code: planCode });
    },
    onError,
  });

  const cancel = useMutation({
    mutationFn: api.cancelSubscription,
    onSuccess: async () => {
      setError(null);
      setNotice('Cancellation scheduled — your shop stays active until the current period ends.');
      await invalidate();
    },
    onError,
  });

  const busy = changePlan.isPending || renew.isPending || cancel.isPending || checkout.isPending;
  // Backend restricts billing changes to the business owner; unknown role
  // (me not loaded yet) stays enabled and the API remains the authority.
  const canManageBilling = !me.data || me.data.role === 'OWNER';
  const data = subscription.data;
  const sub = data?.subscription ?? null;
  const limits = data?.limits ?? sub?.plan.limits;
  const trialDays = daysUntil(sub?.trialEndsAt);
  const sortedPlans = [...(plans.data ?? [])].sort((a, b) => a.sortOrder - b.sortOrder);
  const currentPrice = sub
    ? moneyValue(cycle === 'ANNUAL' ? sub.plan.priceYearly : sub.plan.priceMonthly)
    : 0;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <CreditCard className="h-5 w-5 text-primary" aria-hidden /> Billing &amp; subscription
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Your ShopMaster plan, usage against plan limits, and payment history. Pay with SSLCommerz,
          bKash or Nagad.
        </p>
        {!canManageBilling && (
          <p className="mt-2 rounded-lg bg-muted px-3 py-2 text-sm">
            Only the business owner can change the plan or make payments. You can view the current
            plan, usage and history here.
          </p>
        )}
      </div>

      {paymentReturn && (
        <p className="rounded-xl border border-emerald-300 bg-emerald-50 p-4 text-sm dark:border-emerald-900 dark:bg-emerald-950/40">
          Payment status: <span className="font-medium">{paymentReturn}</span>. If you just paid,
          your subscription below updates once the gateway confirms — refresh in a moment if it
          still shows the old status.
        </p>
      )}
      {notice && (
        <p
          role="status"
          className="rounded-xl border border-emerald-300 bg-emerald-50 p-4 text-sm dark:border-emerald-900 dark:bg-emerald-950/40"
        >
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-xl bg-destructive/10 p-4 text-sm text-destructive">
          {error}
        </p>
      )}

      {/* ------------------------------------------------ current plan */}
      <section className="rounded-xl border bg-card p-5">
        <h2 className="text-base font-semibold">Current plan</h2>
        {subscription.isLoading && (
          <p className="mt-3 text-sm text-muted-foreground">Loading your subscription…</p>
        )}
        {subscription.isError && (
          <div className="mt-3 text-sm">
            <p className="text-destructive">
              Could not load your subscription: {(subscription.error as Error).message}
            </p>
            <Button
              size="sm"
              variant="outline"
              className="mt-2"
              onClick={() => subscription.refetch()}
            >
              Retry
            </Button>
          </div>
        )}
        {data && !sub && (
          <p className="mt-3 text-sm text-muted-foreground">
            No subscription yet for this business. Choose a plan below to get started — every plan
            starts with a free trial.
          </p>
        )}
        {sub && (
          <div className="mt-3 space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <p className="text-2xl font-bold">{sub.plan.name}</p>
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${statusBadgeClass(sub.status)}`}
              >
                {sub.status.replace(/_/g, ' ')}
              </span>
              <span className="text-sm text-muted-foreground">
                {formatMoney(
                  String(sub.billingCycle).toUpperCase() === 'ANNUAL'
                    ? sub.plan.priceYearly
                    : sub.plan.priceMonthly,
                )}{' '}
                / {String(sub.billingCycle).toUpperCase() === 'ANNUAL' ? 'year' : 'month'}
              </span>
              {data && !['ACTIVE', 'TRIAL'].includes(data.tenantStatus.toUpperCase()) && (
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${statusBadgeClass(data.tenantStatus)}`}
                >
                  Business: {data.tenantStatus.replace(/_/g, ' ')}
                </span>
              )}
            </div>

            <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <dt className="text-muted-foreground">Billing cycle</dt>
                <dd className="font-medium">
                  {String(sub.billingCycle).toUpperCase() === 'ANNUAL' ? 'Yearly' : 'Monthly'}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Current period</dt>
                <dd className="font-medium">
                  {formatDate(sub.currentPeriodStart)} – {formatDate(sub.currentPeriodEnd)}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Renews / ends</dt>
                <dd className="font-medium">{formatDate(sub.currentPeriodEnd)}</dd>
              </div>
              {sub.trialEndsAt && sub.status.toUpperCase().includes('TRIAL') && (
                <div>
                  <dt className="text-muted-foreground">Trial ends</dt>
                  <dd className="font-medium">
                    {formatDate(sub.trialEndsAt)}
                    {trialDays != null &&
                      (trialDays > 0
                        ? ` (${trialDays} day${trialDays === 1 ? '' : 's'} left)`
                        : ' (ended)')}
                  </dd>
                </div>
              )}
            </dl>

            {trialDays != null && trialDays > 0 && sub.status.toUpperCase().includes('TRIAL') && (
              <p className="flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm dark:border-amber-900 dark:bg-amber-950/40">
                <CalendarClock className="h-4 w-4 shrink-0" aria-hidden />
                Free trial — {trialDays} day{trialDays === 1 ? '' : 's'} left. Pay before{' '}
                {formatDate(sub.trialEndsAt)} to keep your shop running without interruption.
              </p>
            )}
            {data?.graceEndsAt && sub.status.toUpperCase() === 'PAST_DUE' && (
              <p className="flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm dark:border-amber-900 dark:bg-amber-950/40">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
                Payment overdue — grace period ends {formatDate(data.graceEndsAt)}. Renew now to
                avoid suspension.
              </p>
            )}
            {sub.pendingPlan && (
              <p className="rounded-lg bg-muted px-3 py-2 text-sm">
                Switching to <span className="font-medium">{sub.pendingPlan.name}</span> at the next
                billing period.
              </p>
            )}
            {sub.cancelAtPeriodEnd && (
              <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
                Cancellation scheduled — access ends {formatDate(sub.currentPeriodEnd)}. Renew to
                keep your subscription.
              </p>
            )}

            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => renew.mutate()} disabled={busy || !canManageBilling}>
                {renew.isPending
                  ? 'Renewing…'
                  : `Renew (${cycle === 'ANNUAL' ? 'yearly' : 'monthly'})`}
              </Button>
              {!sub.cancelAtPeriodEnd && sub.status.toUpperCase() !== 'CANCELLED' && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || !canManageBilling}
                  onClick={() => {
                    if (
                      window.confirm(
                        'Cancel your subscription? Your shop stays active until the current period ends.',
                      )
                    )
                      cancel.mutate();
                  }}
                >
                  {cancel.isPending ? 'Cancelling…' : 'Cancel subscription'}
                </Button>
              )}
            </div>
          </div>
        )}

        {data && limits && (
          <div className="mt-6 border-t pt-5">
            <h3 className="text-sm font-semibold">Usage</h3>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <UsageBar label="Branches" used={data.usage.branches} limit={limits.maxBranches} />
              <UsageBar label="Users" used={data.usage.users} limit={limits.maxUsers} />
              <UsageBar label="Products" used={data.usage.products} limit={limits.maxProducts} />
              <UsageBar
                label="Warehouses"
                used={data.usage.warehouses}
                limit={limits.maxWarehouses}
              />
            </div>
          </div>
        )}
      </section>

      {/* ------------------------------------------------------ plans */}
      <section className="rounded-xl border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">Plans</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              Upgrades apply immediately (prorated amount due). Downgrades take effect next period.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex rounded-lg border p-0.5" role="group" aria-label="Billing cycle">
              {(['MONTHLY', 'ANNUAL'] as BillingCycle[]).map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={cycle === value}
                  onClick={() => setCycle(value)}
                  className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                    cycle === value
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {value === 'MONTHLY' ? 'Monthly' : 'Yearly'}
                </button>
              ))}
            </div>
            <label className="flex items-center gap-2 text-sm">
              <span className="text-muted-foreground">Pay with</span>
              <select
                className={selectClass}
                value={gateway}
                onChange={(e) => setGateway(e.target.value as BillingGateway)}
                aria-label="Payment gateway"
              >
                {GATEWAYS.map((g) => (
                  <option key={g.value} value={g.value}>
                    {g.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>

        {plans.isLoading && <p className="mt-4 text-sm text-muted-foreground">Loading plans…</p>}
        {plans.isError && (
          <div className="mt-4 text-sm">
            <p className="text-destructive">
              Could not load plans: {(plans.error as Error).message}
            </p>
            <Button size="sm" variant="outline" className="mt-2" onClick={() => plans.refetch()}>
              Retry
            </Button>
          </div>
        )}
        {plans.data && sortedPlans.length === 0 && (
          <p className="mt-4 text-sm text-muted-foreground">
            No plans are available right now. Please check back later or contact support.
          </p>
        )}

        <div className="mt-5 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {sortedPlans.map((plan) => {
            const price = cycle === 'ANNUAL' ? plan.priceYearly : plan.priceMonthly;
            const isCurrent = sub?.plan.code === plan.code;
            const sameCycle = isCurrent && String(sub.billingCycle).toUpperCase() === cycle;
            const isUpgrade = !isCurrent && moneyValue(price) > currentPrice;
            const monthlyEquivalent =
              cycle === 'ANNUAL' && moneyValue(plan.priceYearly) > 0
                ? moneyValue(plan.priceYearly) / 12
                : null;
            const yearlySaving = moneyValue(plan.priceMonthly) * 12 - moneyValue(plan.priceYearly);
            return (
              <article
                key={plan.id}
                className={`flex flex-col rounded-xl border p-5 ${
                  isCurrent ? 'border-primary ring-1 ring-primary' : ''
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-semibold">{plan.name}</h3>
                  {isCurrent && (
                    <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                      Current plan
                    </span>
                  )}
                </div>
                {plan.description && (
                  <p className="mt-1 text-sm text-muted-foreground">{plan.description}</p>
                )}
                <p className="mt-3">
                  <span className="text-3xl font-bold">{formatMoney(price)}</span>
                  <span className="text-sm text-muted-foreground">
                    {' '}
                    / {cycle === 'ANNUAL' ? 'year' : 'month'}
                  </span>
                </p>
                {monthlyEquivalent != null && (
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    ≈ {formatMoney(monthlyEquivalent)}/month
                    {yearlySaving > 0 && ` · save ${formatMoney(yearlySaving)} a year`}
                  </p>
                )}
                {plan.trialDays > 0 && (
                  <p className="mt-1 text-xs font-medium text-primary">
                    {plan.trialDays}-day free trial
                  </p>
                )}
                <ul className="mt-4 flex-1 space-y-1.5 text-sm">
                  {[...planLimitLines(plan.limits), ...featureLabels(plan.features)].map((line) => (
                    <li key={line} className="flex gap-2">
                      <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
                      <span>{line}</span>
                    </li>
                  ))}
                </ul>
                <div className="mt-5 space-y-2">
                  <Button
                    className="w-full"
                    variant={isCurrent ? 'secondary' : 'default'}
                    disabled={busy || sameCycle || !canManageBilling}
                    onClick={() => {
                      if (
                        !isUpgrade &&
                        !isCurrent &&
                        sub &&
                        !window.confirm(
                          `Downgrade to ${plan.name}? It takes effect at the next billing period, and usage above the new limits may be blocked.`,
                        )
                      )
                        return;
                      changePlan.mutate(plan);
                    }}
                  >
                    {sameCycle
                      ? 'Current plan'
                      : isCurrent
                        ? `Switch to ${cycle === 'ANNUAL' ? 'yearly' : 'monthly'} billing`
                        : sub
                          ? isUpgrade
                            ? `Upgrade to ${plan.name}`
                            : `Downgrade to ${plan.name}`
                          : `Choose ${plan.name}`}
                  </Button>
                  <Button
                    className="w-full"
                    variant="outline"
                    disabled={busy || moneyValue(price) <= 0 || !canManageBilling}
                    onClick={() => checkout.mutate(plan)}
                  >
                    {checkout.isPending
                      ? 'Starting checkout…'
                      : moneyValue(price) <= 0
                        ? 'Free plan'
                        : isCurrent
                          ? 'Renew via gateway'
                          : 'Pay via gateway'}
                  </Button>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* ---------------------------------------------------- history */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-xl border bg-card p-5">
          <h2 className="text-base font-semibold">Invoices</h2>
          {invoices.isLoading && (
            <p className="mt-3 text-sm text-muted-foreground">Loading invoices…</p>
          )}
          {invoices.isError && (
            <div className="mt-3 text-sm">
              <p className="text-destructive">
                Could not load invoices: {(invoices.error as Error).message}
              </p>
              <Button
                size="sm"
                variant="outline"
                className="mt-2"
                onClick={() => invoices.refetch()}
              >
                Retry
              </Button>
            </div>
          )}
          {invoices.data && invoices.data.length === 0 && (
            <p className="mt-3 text-sm text-muted-foreground">
              No invoices yet. Your first invoice appears after you choose a paid plan.
            </p>
          )}
          {invoices.data && invoices.data.length > 0 && (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b text-xs uppercase tracking-wide text-muted-foreground">
                    <th className="py-2 pr-3 font-medium">Invoice</th>
                    <th className="py-2 pr-3 font-medium">Date</th>
                    <th className="py-2 pr-3 text-right font-medium">Amount</th>
                    <th className="py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {invoices.data.map((invoice) => (
                    <tr key={invoice.id} className="border-b last:border-b-0">
                      <td className="py-2.5 pr-3 font-medium">
                        {invoice.invoiceNo ??
                          invoice.number ??
                          invoice.reference ??
                          invoice.id.slice(0, 8)}
                        {invoice.planCode && (
                          <span className="block text-xs font-normal text-muted-foreground">
                            {invoice.planCode}
                            {invoice.billingCycle ? ` · ${invoice.billingCycle}` : ''}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 pr-3 text-muted-foreground">
                        {formatDate(invoice.issuedAt ?? invoice.createdAt)}
                      </td>
                      <td className="py-2.5 pr-3 text-right font-medium">
                        {formatMoney(invoice.amount ?? invoice.totalAmount ?? invoice.total)}
                      </td>
                      <td className="py-2.5">
                        <span
                          className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusBadgeClass(invoice.status)}`}
                        >
                          {invoice.status.replace(/_/g, ' ')}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="rounded-xl border bg-card p-5">
          <h2 className="text-base font-semibold">Payments</h2>
          {payments.isLoading && (
            <p className="mt-3 text-sm text-muted-foreground">Loading payments…</p>
          )}
          {payments.isError && (
            <div className="mt-3 text-sm">
              <p className="text-destructive">
                Could not load payments: {(payments.error as Error).message}
              </p>
              <Button
                size="sm"
                variant="outline"
                className="mt-2"
                onClick={() => payments.refetch()}
              >
                Retry
              </Button>
            </div>
          )}
          {payments.data && payments.data.length === 0 && (
            <p className="mt-3 text-sm text-muted-foreground">
              No payments yet. Gateway payments (SSLCommerz, bKash, Nagad) will appear here.
            </p>
          )}
          {payments.data && payments.data.length > 0 && (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b text-xs uppercase tracking-wide text-muted-foreground">
                    <th className="py-2 pr-3 font-medium">Gateway</th>
                    <th className="py-2 pr-3 font-medium">Date</th>
                    <th className="py-2 pr-3 text-right font-medium">Amount</th>
                    <th className="py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {payments.data.map((payment) => (
                    <tr key={payment.id} className="border-b last:border-b-0">
                      <td className="py-2.5 pr-3 font-medium">
                        {payment.gateway ?? payment.method ?? '—'}
                        {(payment.tranId ?? payment.transactionId ?? payment.reference) && (
                          <span className="block max-w-[12rem] truncate text-xs font-normal text-muted-foreground">
                            {payment.tranId ?? payment.transactionId ?? payment.reference}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 pr-3 text-muted-foreground">
                        {formatDate(payment.paidAt ?? payment.createdAt)}
                      </td>
                      <td className="py-2.5 pr-3 text-right font-medium">
                        {formatMoney(payment.amount)}
                      </td>
                      <td className="py-2.5">
                        <span
                          className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusBadgeClass(payment.status)}`}
                        >
                          {payment.status.replace(/_/g, ' ')}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

export default function BillingPage() {
  return (
    <AppShell>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading billing…</p>}>
        <BillingContent />
      </Suspense>
    </AppShell>
  );
}
