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
  moneyValue,
  statusBadgeClass,
} from '@/lib/billing-format';
import { useLang } from '@/lib/i18n';
import { useBusiness } from '@/lib/use-business';
import { useProtected } from '@/lib/use-protected';

const GATEWAYS = [
  { value: 'SSLCOMMERZ', labelKey: 'billing.sslcommerzLabel' },
  { value: 'BKASH', labelKey: 'billing.bkashLabel' },
  { value: 'NAGAD', labelKey: 'billing.nagadLabel' },
] as const;

const selectClass =
  'flex h-9 rounded-md border border-input bg-background px-2 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

function UsageBar({ label, used, limit }: { label: string; used: number; limit: number | null }) {
  const { t } = useLang();
  const unlimited = isUnlimited(limit);
  const percent = unlimited || !limit ? 0 : Math.min(100, Math.round((used / limit) * 100));
  const barClass =
    percent >= 100 ? 'bg-destructive' : percent >= 80 ? 'bg-amber-500' : 'bg-primary';
  return (
    <div>
      <div className="flex items-baseline justify-between text-sm">
        <span className="font-medium">{label}</span>
        <span className="text-muted-foreground">
          {used} / {unlimited ? t('billing.unlimited') : limit}
          {!unlimited && limit ? ` (${percent}%)` : ''}
        </span>
      </div>
      <div
        className="mt-1.5 h-2 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-valuenow={unlimited ? undefined : percent}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={`${label} ${t('billing.usage').toLowerCase()}`}
      >
        <div
          className={`h-full rounded-full transition-all ${unlimited ? 'bg-primary/40' : barClass}`}
          style={{ width: unlimited ? '100%' : `${percent}%` }}
        />
      </div>
      {!unlimited && limit != null && used >= limit && (
        <p className="mt-1 text-xs text-destructive">
          {t('billing.limitReachedPrefix')} {label.toLowerCase()}
          {t('billing.limitReachedSuffix')}
        </p>
      )}
    </div>
  );
}

function BillingContent() {
  const { t } = useLang();
  const ready = useProtected();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const paymentReturn = searchParams.get('payment') ?? searchParams.get('status');
  const [cycle, setCycle] = useState<BillingCycle>('MONTHLY');
  const [gateway, setGateway] = useState<BillingGateway>('SSLCOMMERZ');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Enum display labels only — API values stay untouched.
  const statusLabel = (status: string): string => {
    switch (status.toUpperCase()) {
      case 'ACTIVE':
        return t('billing.statusActive');
      case 'TRIAL':
        return t('billing.statusTrial');
      case 'TRIALING':
        return t('billing.statusTrialing');
      case 'PAST_DUE':
        return t('billing.statusPastDue');
      case 'CANCELLED':
      case 'CANCELED':
        return t('billing.statusCancelled');
      case 'EXPIRED':
        return t('billing.statusExpired');
      case 'SUSPENDED':
        return t('billing.statusSuspended');
      case 'PENDING':
        return t('billing.statusPending');
      case 'FAILED':
        return t('billing.statusFailed');
      case 'SUCCESS':
        return t('billing.statusSuccess');
      case 'PAID':
        return t('sales.paid');
      case 'COMPLETED':
        return t('sales.completed');
      case 'DRAFT':
        return t('billing.statusDraft');
      case 'OPEN':
        return t('billing.statusOpen');
      case 'REFUNDED':
        return t('billing.statusRefunded');
      case 'PROCESSING':
        return t('billing.statusProcessing');
      case 'INITIATED':
        return t('billing.statusInitiated');
      case 'VOID':
        return t('billing.statusVoid');
      default:
        return status.replace(/_/g, ' ');
    }
  };
  const limitLine = (limit: number | null, singular: string, plural: string): string =>
    `${isUnlimited(limit) ? t('billing.unlimited') : limit} ${limit === 1 ? singular : plural}`;
  // featureLabels() (lib) returns English labels; map the known ones for display.
  const featureLabel = (line: string): string => {
    const known: [string, string][] = [
      ['Pharmacy batch & expiry', t('billing.featurePharmacy')],
      ['Clothing size/color variants', t('billing.featureClothing')],
      ['Grocery weight units', t('billing.featureGrocery')],
      ['Restaurant tables', t('billing.featureRestaurantTables')],
      ['Kitchen display', t('billing.featureKitchen')],
      ['Serial / IMEI & warranty', t('billing.featureSerialWarranty')],
      ['Offline POS', t('billing.featureOfflinePos')],
      ['Home rent management', t('nav.rental')],
      ['Reports', t('billing.featureReports')],
    ];
    for (const [en, translated] of known) {
      if (line === en) return translated;
      if (line.startsWith(`${en}: `)) return `${translated}: ${line.slice(en.length + 2)}`;
    }
    return line;
  };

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
    setError(err instanceof Error ? err.message : t('billing.somethingWrong'));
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
        setNotice(
          `${t('billing.redirectingTo')} ${res.gateway} ${t('billing.toPay')} ${formatMoney(res.amount)}…`,
        );
        window.location.href = res.redirectUrl;
      } else {
        setError(t('billing.noCheckoutLink'));
      }
    },
    onError: (err) =>
      setError(
        `${err instanceof Error ? err.message : t('billing.checkoutFailed')}${t('billing.checkoutRetryHint')}`,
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
            ? t('billing.downgradeScheduled')
            : res.action === 'UNCHANGED'
              ? t('billing.alreadyOnPlan')
              : `${t('billing.planUpdated')}${due > 0 ? ` ${formatMoney(due)}${t('billing.isDueSuffix')}` : ''}`),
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
          ? `${t('billing.renewalAmount')} ${formatMoney(due)}${t('billing.takingToCheckout')}`
          : t('billing.subscriptionRenewed'),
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
      setNotice(t('billing.cancellationScheduledNotice'));
      await invalidate();
    },
    onError,
  });

  const { isHomeRent } = useBusiness();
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
          <CreditCard className="h-5 w-5 text-primary" aria-hidden /> {t('billing.title')}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('billing.subtitle')}</p>
        {!canManageBilling && (
          <p className="mt-2 rounded-lg bg-muted px-3 py-2 text-sm">{t('billing.ownerOnly')}</p>
        )}
      </div>

      {paymentReturn && (
        <p className="rounded-xl border border-emerald-300 bg-emerald-50 p-4 text-sm dark:border-emerald-900 dark:bg-emerald-950/40">
          {t('billing.paymentStatus')} <span className="font-medium">{paymentReturn}</span>
          {t('billing.paymentReturnNote')}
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
        <h2 className="text-base font-semibold">{t('billing.currentPlan')}</h2>
        {subscription.isLoading && (
          <p className="mt-3 text-sm text-muted-foreground">{t('billing.loadingSubscription')}</p>
        )}
        {subscription.isError && (
          <div className="mt-3 text-sm">
            <p className="text-destructive">
              {t('billing.couldNotLoadSubscription')} {(subscription.error as Error).message}
            </p>
            <Button
              size="sm"
              variant="outline"
              className="mt-2"
              onClick={() => subscription.refetch()}
            >
              {t('billing.retry')}
            </Button>
          </div>
        )}
        {data && !sub && (
          <p className="mt-3 text-sm text-muted-foreground">{t('billing.noSubscription')}</p>
        )}
        {sub && (
          <div className="mt-3 space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <p className="text-2xl font-bold">{sub.plan.name}</p>
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${statusBadgeClass(sub.status)}`}
              >
                {statusLabel(sub.status)}
              </span>
              <span className="text-sm text-muted-foreground">
                {formatMoney(
                  String(sub.billingCycle).toUpperCase() === 'ANNUAL'
                    ? sub.plan.priceYearly
                    : sub.plan.priceMonthly,
                )}{' '}
                /{' '}
                {String(sub.billingCycle).toUpperCase() === 'ANNUAL'
                  ? t('billing.year')
                  : t('billing.month')}
              </span>
              {data && !['ACTIVE', 'TRIAL'].includes(data.tenantStatus.toUpperCase()) && (
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${statusBadgeClass(data.tenantStatus)}`}
                >
                  {t('billing.business')} {statusLabel(data.tenantStatus)}
                </span>
              )}
            </div>

            <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <dt className="text-muted-foreground">{t('billing.billingCycle')}</dt>
                <dd className="font-medium">
                  {String(sub.billingCycle).toUpperCase() === 'ANNUAL'
                    ? t('billing.yearly')
                    : t('billing.monthly')}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t('billing.currentPeriod')}</dt>
                <dd className="font-medium">
                  {formatDate(sub.currentPeriodStart)} – {formatDate(sub.currentPeriodEnd)}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t('billing.renewsEnds')}</dt>
                <dd className="font-medium">{formatDate(sub.currentPeriodEnd)}</dd>
              </div>
              {sub.trialEndsAt && sub.status.toUpperCase().includes('TRIAL') && (
                <div>
                  <dt className="text-muted-foreground">{t('billing.trialEnds')}</dt>
                  <dd className="font-medium">
                    {formatDate(sub.trialEndsAt)}
                    {trialDays != null &&
                      (trialDays > 0
                        ? ` (${trialDays} ${trialDays === 1 ? t('billing.dayLeft') : t('billing.daysLeft')})`
                        : ` ${t('billing.ended')}`)}
                  </dd>
                </div>
              )}
            </dl>

            {trialDays != null && trialDays > 0 && sub.status.toUpperCase().includes('TRIAL') && (
              <p className="flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm dark:border-amber-900 dark:bg-amber-950/40">
                <CalendarClock className="h-4 w-4 shrink-0" aria-hidden />
                {t('billing.freeTrial')} {trialDays}{' '}
                {trialDays === 1 ? t('billing.dayLeft') : t('billing.daysLeft')}.{' '}
                {t('billing.payBefore')} {formatDate(sub.trialEndsAt)} {t('billing.keepRunning')}
              </p>
            )}
            {data?.graceEndsAt && sub.status.toUpperCase() === 'PAST_DUE' && (
              <p className="flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm dark:border-amber-900 dark:bg-amber-950/40">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
                {t('billing.paymentOverdue')} {formatDate(data.graceEndsAt)}
                {t('billing.renewToAvoidSuspension')}
              </p>
            )}
            {sub.pendingPlan && (
              <p className="rounded-lg bg-muted px-3 py-2 text-sm">
                {t('billing.switchingTo')}{' '}
                <span className="font-medium">{sub.pendingPlan.name}</span>{' '}
                {t('billing.atNextPeriod')}
              </p>
            )}
            {sub.cancelAtPeriodEnd && (
              <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
                {t('billing.cancellationScheduled')} {formatDate(sub.currentPeriodEnd)}
                {t('billing.renewToKeep')}
              </p>
            )}

            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => renew.mutate()} disabled={busy || !canManageBilling}>
                {renew.isPending
                  ? t('billing.renewing')
                  : `${t('billing.renew')} (${cycle === 'ANNUAL' ? t('billing.yearlyLower') : t('billing.monthlyLower')})`}
              </Button>
              {!sub.cancelAtPeriodEnd && sub.status.toUpperCase() !== 'CANCELLED' && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || !canManageBilling}
                  onClick={() => {
                    if (window.confirm(t('billing.cancelConfirm'))) cancel.mutate();
                  }}
                >
                  {cancel.isPending ? t('billing.cancelling') : t('billing.cancelSubscription')}
                </Button>
              )}
            </div>
          </div>
        )}

        {data && limits && (
          <div className="mt-6 border-t pt-5">
            <h3 className="text-sm font-semibold">{t('billing.usage')}</h3>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <UsageBar
                label={isHomeRent ? t('rental.properties') : t('nav.branches')}
                used={isHomeRent ? (data.usage.rentalProperties ?? data.usage.branches) : data.usage.branches}
                limit={limits.maxBranches}
              />
              <UsageBar
                label={t('billing.users')}
                used={data.usage.users}
                limit={limits.maxUsers}
              />
              {isHomeRent ? (
                <UsageBar
                  label={t('rental.units')}
                  used={data.usage.rentalUnits ?? 0}
                  limit={limits.maxProducts}
                />
              ) : (
                <>
                  <UsageBar
                    label={t('nav.products')}
                    used={data.usage.products}
                    limit={limits.maxProducts}
                  />
                  <UsageBar
                    label={t('billing.warehouses')}
                    used={data.usage.warehouses}
                    limit={limits.maxWarehouses}
                  />
                </>
              )}
            </div>
          </div>
        )}
      </section>

      {/* ------------------------------------------------------ plans */}
      <section className="rounded-xl border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">{t('billing.plans')}</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">{t('billing.plansHint')}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div
              className="flex rounded-lg border p-0.5"
              role="group"
              aria-label={t('billing.billingCycle')}
            >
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
                  {value === 'MONTHLY' ? t('billing.monthly') : t('billing.yearly')}
                </button>
              ))}
            </div>
            <label className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">{t('billing.payWith')}</span>
              <select
                className={selectClass}
                value={gateway}
                onChange={(e) => setGateway(e.target.value as BillingGateway)}
                aria-label={t('billing.paymentGateway')}
              >
                {GATEWAYS.map((g) => (
                  <option key={g.value} value={g.value}>
                    {t(g.labelKey)}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>

        {plans.isLoading && (
          <p className="mt-4 text-sm text-muted-foreground">{t('billing.loadingPlans')}</p>
        )}
        {plans.isError && (
          <div className="mt-4 text-sm">
            <p className="text-destructive">
              {t('billing.couldNotLoadPlans')} {(plans.error as Error).message}
            </p>
            <Button size="sm" variant="outline" className="mt-2" onClick={() => plans.refetch()}>
              {t('billing.retry')}
            </Button>
          </div>
        )}
        {plans.data && sortedPlans.length === 0 && (
          <p className="mt-4 text-sm text-muted-foreground">{t('billing.noPlans')}</p>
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
                      {t('billing.currentPlan')}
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
                    / {cycle === 'ANNUAL' ? t('billing.year') : t('billing.month')}
                  </span>
                </p>
                {monthlyEquivalent != null && (
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    ≈ {formatMoney(monthlyEquivalent)}
                    {t('billing.perMonth')}
                    {yearlySaving > 0 &&
                      ` · ${t('billing.save')} ${formatMoney(yearlySaving)} ${t('billing.aYear')}`}
                  </p>
                )}
                {plan.trialDays > 0 && (
                  <p className="mt-1 text-xs font-medium text-primary">
                    {plan.trialDays}
                    {t('billing.dayFreeTrialSuffix')}
                  </p>
                )}
                <ul className="mt-4 flex-1 space-y-1.5 text-sm">
                  {[
                    ...(plan.code === 'HOME_RENT'
                      ? [
                          limitLine(
                            plan.limits.maxBranches,
                            t('rental.properties'),
                            t('rental.properties'),
                          ),
                          `${isUnlimited(plan.limits.maxUsers) ? t('billing.unlimited') : plan.limits.maxUsers} ${t('billing.usersLower')}`,
                          limitLine(plan.limits.maxProducts, t('rental.units'), t('rental.units')),
                        ]
                      : [
                          limitLine(
                            plan.limits.maxBranches,
                            t('billing.branch'),
                            t('billing.branchesLower'),
                          ),
                          `${isUnlimited(plan.limits.maxUsers) ? t('billing.unlimited') : plan.limits.maxUsers} ${t('billing.usersLower')}`,
                          `${isUnlimited(plan.limits.maxProducts) ? t('billing.unlimited') : plan.limits.maxProducts} ${t('billing.productsLower')}`,
                          limitLine(
                            plan.limits.maxWarehouses,
                            t('billing.warehouse'),
                            t('billing.warehousesLower'),
                          ),
                        ]),
                    ...featureLabels(plan.features).map(featureLabel),
                  ].map((line) => (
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
                          `${t('billing.downgradeConfirmPrefix')} ${plan.name}${t('billing.downgradeConfirmSuffix')}`,
                        )
                      )
                        return;
                      changePlan.mutate(plan);
                    }}
                  >
                    {sameCycle
                      ? t('billing.currentPlan')
                      : isCurrent
                        ? `${t('billing.switchTo')} ${cycle === 'ANNUAL' ? t('billing.yearlyLower') : t('billing.monthlyLower')} ${t('billing.billingSuffix')}`
                        : sub
                          ? isUpgrade
                            ? `${t('billing.upgradeTo')} ${plan.name}`
                            : `${t('billing.downgradeTo')} ${plan.name}`
                          : `${t('billing.choose')} ${plan.name}`}
                  </Button>
                  <Button
                    className="w-full"
                    variant="outline"
                    disabled={busy || moneyValue(price) <= 0 || !canManageBilling}
                    onClick={() => checkout.mutate(plan)}
                  >
                    {checkout.isPending
                      ? t('billing.startingCheckout')
                      : moneyValue(price) <= 0
                        ? t('billing.freePlan')
                        : isCurrent
                          ? t('billing.renewViaGateway')
                          : t('billing.payViaGateway')}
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
          <h2 className="text-base font-semibold">{t('billing.invoices')}</h2>
          {invoices.isLoading && (
            <p className="mt-3 text-sm text-muted-foreground">{t('billing.loadingInvoices')}</p>
          )}
          {invoices.isError && (
            <div className="mt-3 text-sm">
              <p className="text-destructive">
                {t('billing.couldNotLoadInvoices')} {(invoices.error as Error).message}
              </p>
              <Button
                size="sm"
                variant="outline"
                className="mt-2"
                onClick={() => invoices.refetch()}
              >
                {t('billing.retry')}
              </Button>
            </div>
          )}
          {invoices.data && invoices.data.length === 0 && (
            <p className="mt-3 text-sm text-muted-foreground">{t('billing.noInvoices')}</p>
          )}
          {invoices.data && invoices.data.length > 0 && (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b text-xs uppercase tracking-wide text-muted-foreground">
                    <th className="py-2 pr-3 font-medium">{t('sales.invoice')}</th>
                    <th className="py-2 pr-3 font-medium">{t('common.date')}</th>
                    <th className="py-2 pr-3 text-right font-medium">{t('billing.amount')}</th>
                    <th className="py-2 font-medium">{t('common.status')}</th>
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
                          {statusLabel(invoice.status)}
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
          <h2 className="text-base font-semibold">{t('sales.payments')}</h2>
          {payments.isLoading && (
            <p className="mt-3 text-sm text-muted-foreground">{t('billing.loadingPayments')}</p>
          )}
          {payments.isError && (
            <div className="mt-3 text-sm">
              <p className="text-destructive">
                {t('billing.couldNotLoadPayments')} {(payments.error as Error).message}
              </p>
              <Button
                size="sm"
                variant="outline"
                className="mt-2"
                onClick={() => payments.refetch()}
              >
                {t('billing.retry')}
              </Button>
            </div>
          )}
          {payments.data && payments.data.length === 0 && (
            <p className="mt-3 text-sm text-muted-foreground">{t('billing.noPayments')}</p>
          )}
          {payments.data && payments.data.length > 0 && (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b text-xs uppercase tracking-wide text-muted-foreground">
                    <th className="py-2 pr-3 font-medium">{t('billing.gateway')}</th>
                    <th className="py-2 pr-3 font-medium">{t('common.date')}</th>
                    <th className="py-2 pr-3 text-right font-medium">{t('billing.amount')}</th>
                    <th className="py-2 font-medium">{t('common.status')}</th>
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
                          {statusLabel(payment.status)}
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
  const { t } = useLang();
  return (
    <AppShell>
      <Suspense
        fallback={<p className="text-sm text-muted-foreground">{t('billing.loadingBilling')}</p>}
      >
        <BillingContent />
      </Suspense>
    </AppShell>
  );
}
