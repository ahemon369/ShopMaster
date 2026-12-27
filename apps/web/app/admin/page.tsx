'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Building2,
  Pencil,
  ShieldCheck,
  Store,
  TrendingUp,
  Users,
  Wallet,
} from 'lucide-react';
import Link from 'next/link';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type BillingCycle, type BillingPlan, type PlatformBusiness } from '@/lib/api';
import {
  featureLabels,
  formatDate,
  formatDateTime,
  formatMoney,
  limitLabel,
  moneyValue,
  statusBadgeClass,
} from '@/lib/billing-format';
import { useProtected } from '@/lib/use-protected';

const selectClass =
  'flex h-9 rounded-md border border-input bg-background px-2 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const PAGE_SIZE = 20;

type Tab = 'overview' | 'businesses' | 'plans' | 'users' | 'audit';
const TABS: { value: Tab; label: string }[] = [
  { value: 'overview', label: 'Overview' },
  { value: 'businesses', label: 'Businesses' },
  { value: 'plans', label: 'Plans' },
  { value: 'users', label: 'Users' },
  { value: 'audit', label: 'Audit logs' },
];

function Kpi({
  label,
  value,
  sub,
  icon,
}: {
  label: string;
  value: ReactNode;
  sub?: string;
  icon: ReactNode;
}) {
  return (
    <div className="rounded-xl border bg-card p-4">
      <div className="flex items-center justify-between">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
        <span className="text-primary">{icon}</span>
      </div>
      <p className="mt-1 text-2xl font-bold">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}

function QueryError({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="mt-3 text-sm">
      <p className="text-destructive">{message}</p>
      <Button size="sm" variant="outline" className="mt-2" onClick={retry}>
        Retry
      </Button>
    </div>
  );
}

function Pagination({
  page,
  total,
  onPage,
}: {
  page: number;
  total: number;
  onPage: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (total <= PAGE_SIZE) return null;
  return (
    <div className="mt-4 flex items-center justify-between text-sm">
      <span className="text-muted-foreground">
        Page {page} of {pages} · {total} total
      </span>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          Previous
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={page >= pages}
          onClick={() => onPage(page + 1)}
        >
          Next
        </Button>
      </div>
    </div>
  );
}

function Badge({ status }: { status: string | null | undefined }) {
  if (!status) return <span className="text-muted-foreground">—</span>;
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusBadgeClass(status)}`}>
      {status.replace(/_/g, ' ')}
    </span>
  );
}

interface PlanForm {
  code: string;
  name: string;
  description: string;
  priceMonthly: string;
  priceYearly: string;
  trialDays: string;
  sortOrder: string;
  maxBranches: string;
  maxUsers: string;
  maxProducts: string;
  maxWarehouses: string;
  features: string;
  isActive: boolean;
}

const EMPTY_PLAN_FORM: PlanForm = {
  code: '',
  name: '',
  description: '',
  priceMonthly: '',
  priceYearly: '',
  trialDays: '14',
  sortOrder: '0',
  maxBranches: '1',
  maxUsers: '3',
  maxProducts: '500',
  maxWarehouses: '0',
  features: '',
  isActive: true,
};

function planToForm(plan: BillingPlan): PlanForm {
  return {
    code: plan.code,
    name: plan.name,
    description: plan.description ?? '',
    priceMonthly: String(moneyValue(plan.priceMonthly)),
    priceYearly: String(moneyValue(plan.priceYearly)),
    trialDays: String(plan.trialDays),
    sortOrder: String(plan.sortOrder),
    maxBranches: String(plan.limits.maxBranches ?? -1),
    maxUsers: String(plan.limits.maxUsers ?? -1),
    maxProducts: String(plan.limits.maxProducts ?? -1),
    maxWarehouses: String(plan.limits.maxWarehouses ?? -1),
    features: Array.isArray(plan.features)
      ? plan.features.join('\n')
      : Object.entries(plan.features ?? {})
          .map(([k, v]) => `${k}: ${String(v)}`)
          .join('\n'),
    isActive: plan.isActive ?? true,
  };
}

export default function AdminPage() {
  const ready = useProtected();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>('overview');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const me = useQuery({ queryKey: ['me'], queryFn: api.me, enabled: ready });
  const isAdmin = Boolean(me.data?.user.isSuperAdmin);
  const enabled = ready && isAdmin;

  const overview = useQuery({
    queryKey: ['platform-overview'],
    queryFn: api.platformOverview,
    enabled: enabled && tab === 'overview',
  });
  const analytics = useQuery({
    queryKey: ['platform-analytics'],
    queryFn: () => api.platformAnalytics(12),
    enabled: enabled && tab === 'overview',
  });

  const [bizSearch, setBizSearch] = useState('');
  const [bizSearchApplied, setBizSearchApplied] = useState('');
  const [bizStatus, setBizStatus] = useState('');
  const [bizPage, setBizPage] = useState(1);
  const businesses = useQuery({
    queryKey: ['platform-businesses', bizSearchApplied, bizStatus, bizPage],
    queryFn: () =>
      api.platformBusinesses({
        search: bizSearchApplied || undefined,
        status: bizStatus || undefined,
        page: bizPage,
        pageSize: PAGE_SIZE,
      }),
    enabled: enabled && tab === 'businesses',
  });

  // Load plans as soon as admin access is confirmed (not only on the
  // Plans/Businesses tabs) so the "Grant plan" dropdown is already
  // populated when the Businesses tab opens.
  const plans = useQuery({
    queryKey: ['platform-plans'],
    queryFn: api.platformPlans,
    enabled,
  });
  const [editingPlan, setEditingPlan] = useState<BillingPlan | null>(null);
  const [planForm, setPlanForm] = useState<PlanForm>(EMPTY_PLAN_FORM);

  const [grantPlanCode, setGrantPlanCode] = useState('');
  const [grantCycle, setGrantCycle] = useState<BillingCycle>('MONTHLY');
  const [grantMonths, setGrantMonths] = useState('1');

  const [userSearch, setUserSearch] = useState('');
  const [userSearchApplied, setUserSearchApplied] = useState('');
  const [userPage, setUserPage] = useState(1);
  const users = useQuery({
    queryKey: ['platform-users', userSearchApplied, userPage],
    queryFn: () =>
      api.platformUsers({
        search: userSearchApplied || undefined,
        page: userPage,
        pageSize: PAGE_SIZE,
      }),
    enabled: enabled && tab === 'users',
  });

  const [auditAction, setAuditAction] = useState('');
  const [auditActionApplied, setAuditActionApplied] = useState('');
  const [auditPage, setAuditPage] = useState(1);
  const auditLogs = useQuery({
    queryKey: ['platform-audit-logs', auditActionApplied, auditPage],
    queryFn: () =>
      api.platformAuditLogs({
        action: auditActionApplied || undefined,
        page: auditPage,
        pageSize: PAGE_SIZE,
      }),
    enabled: enabled && tab === 'audit',
  });

  const onError = (err: unknown) => {
    setNotice(null);
    setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
  };
  const succeed = async (message: string, keys: string[][]) => {
    setError(null);
    setNotice(message);
    for (const queryKey of keys) await queryClient.invalidateQueries({ queryKey });
  };

  const businessAction = useMutation({
    mutationFn: (input: {
      business: PlatformBusiness;
      action: 'suspend' | 'reactivate' | 'extend' | 'grant';
    }) => {
      const { business, action } = input;
      if (action === 'suspend') return api.platformSuspendBusiness(business.id);
      if (action === 'reactivate') return api.platformReactivateBusiness(business.id);
      if (action === 'extend') {
        const raw = window.prompt(`Extend trial for ${business.name} by how many days?`, '14');
        if (raw == null) throw new Error('Cancelled');
        const days = Number.parseInt(raw, 10);
        if (!Number.isFinite(days) || days <= 0)
          throw new Error('Enter a positive number of days.');
        return api.platformExtendTrial(business.id, days);
      }
      if (!grantPlanCode) throw new Error('Choose a plan to grant in the toolbar above first.');
      const months = Number.parseInt(grantMonths, 10);
      return api.platformGrantPlan(business.id, {
        planCode: grantPlanCode,
        cycle: grantCycle,
        months: Number.isFinite(months) && months > 0 ? months : undefined,
      });
    },
    onSuccess: (_res, input) =>
      succeed(
        input.action === 'suspend'
          ? `${input.business.name} suspended.`
          : input.action === 'reactivate'
            ? `${input.business.name} reactivated.`
            : input.action === 'extend'
              ? `Trial extended for ${input.business.name}.`
              : `Plan granted to ${input.business.name}.`,
        [['platform-businesses'], ['platform-overview']],
      ),
    onError: (err) => {
      if (err instanceof Error && err.message === 'Cancelled') return;
      onError(err);
    },
  });

  const savePlan = useMutation({
    mutationFn: () => {
      const num = (value: string, label: string) => {
        const parsed = Number(value);
        if (value.trim() === '' || !Number.isFinite(parsed))
          throw new Error(`${label} must be a number.`);
        return parsed;
      };
      const input = {
        code: planForm.code.trim().toUpperCase(),
        name: planForm.name.trim(),
        description: planForm.description.trim() || undefined,
        priceMonthly: num(planForm.priceMonthly, 'Monthly price'),
        priceYearly: num(planForm.priceYearly, 'Yearly price'),
        trialDays: num(planForm.trialDays, 'Trial days'),
        sortOrder: num(planForm.sortOrder, 'Sort order'),
        limits: {
          maxBranches: num(planForm.maxBranches, 'Max branches'),
          maxUsers: num(planForm.maxUsers, 'Max users'),
          maxProducts: num(planForm.maxProducts, 'Max products'),
          maxWarehouses: num(planForm.maxWarehouses, 'Max warehouses'),
        },
        // Backend stores features as a flag object, e.g.
        // { "pharmacy.batchExpiry": true, reports: "advanced" }.
        features: Object.fromEntries(
          planForm.features
            .split(/\n/)
            .map((line) => line.trim())
            .filter(Boolean)
            .map((line) => {
              const idx = line.indexOf(':');
              if (idx === -1) return [line, true];
              const key = line.slice(0, idx).trim();
              const raw = line.slice(idx + 1).trim();
              const value =
                raw === 'true'
                  ? true
                  : raw === 'false'
                    ? false
                    : raw !== '' && !Number.isNaN(Number(raw))
                      ? Number(raw)
                      : raw;
              return [key, value];
            }),
        ),
        isActive: planForm.isActive,
      };
      if (!input.code || !input.name) throw new Error('Plan code and name are required.');
      if (editingPlan) {
        // UpdatePlanDto has no code field (forbidNonWhitelisted).
        const { code: _code, ...update } = input;
        return api.platformUpdatePlan(editingPlan.id, update);
      }
      return api.platformCreatePlan(input);
    },
    onSuccess: async () => {
      const wasEditing = Boolean(editingPlan);
      setEditingPlan(null);
      setPlanForm(EMPTY_PLAN_FORM);
      await succeed(wasEditing ? 'Plan updated.' : 'Plan created.', [
        ['platform-plans'],
        ['billing-plans'],
      ]);
    },
    onError,
  });

  const deletePlan = useMutation({
    mutationFn: (plan: BillingPlan) => api.platformDeletePlan(plan.id),
    onSuccess: (_res, plan) =>
      succeed(`Plan ${plan.name} deactivated. Existing subscriptions are unaffected.`, [
        ['platform-plans'],
        ['billing-plans'],
      ]),
    onError,
  });

  const userAction = useMutation({
    mutationFn: (input: { id: string; email: string; disable: boolean }) =>
      input.disable ? api.platformDisableUser(input.id) : api.platformEnableUser(input.id),
    onSuccess: (_res, input) =>
      succeed(input.disable ? `${input.email} disabled.` : `${input.email} enabled.`, [
        ['platform-users'],
      ]),
    onError,
  });

  if (!ready || me.isLoading) {
    return (
      <main className="flex min-h-dvh items-center justify-center text-sm text-muted-foreground">
        Loading platform admin…
      </main>
    );
  }
  if (me.isError || !me.data) {
    return (
      <main className="flex min-h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
        <p className="text-sm text-destructive">Could not load your account. Please login again.</p>
        <Button asChild>
          <Link href="/login">Go to login</Link>
        </Button>
      </main>
    );
  }
  if (!isAdmin) {
    return (
      <main className="flex min-h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
        <ShieldCheck className="h-10 w-10 text-muted-foreground" aria-hidden />
        <div>
          <h1 className="text-lg font-semibold">Platform admin only</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Your account ({me.data.user.email}) does not have super-admin access.
          </p>
        </div>
        <Button asChild variant="outline">
          <Link href="/app">Back to your shop</Link>
        </Button>
      </main>
    );
  }

  const ov = overview.data;
  const maxRevenue = Math.max(
    1,
    ...(analytics.data?.months.map((m) => moneyValue(m.revenue)) ?? [0]),
  );
  const maxPlanCount = Math.max(
    1,
    ...(analytics.data?.planDistribution.map((p) => p.count) ?? [0]),
  );
  const sortedPlans = [...(plans.data ?? [])].sort((a, b) => a.sortOrder - b.sortOrder);

  const planField = (
    key: keyof PlanForm,
    label: string,
    props: { type?: string; placeholder?: string; hint?: string } = {},
  ) => (
    <div className="space-y-1">
      <Label htmlFor={`plan-${key}`}>{label}</Label>
      <Input
        id={`plan-${key}`}
        disabled={key === 'code' && Boolean(editingPlan)}
        type={props.type ?? 'text'}
        placeholder={props.placeholder}
        value={String(planForm[key])}
        onChange={(e) => setPlanForm({ ...planForm, [key]: e.target.value })}
      />
      {props.hint && <p className="text-xs text-muted-foreground">{props.hint}</p>}
    </div>
  );

  function onSavePlan(event: FormEvent) {
    event.preventDefault();
    savePlan.mutate();
  }

  return (
    <div className="min-h-dvh bg-muted/30">
      <header className="sticky top-0 z-30 border-b bg-background/85 backdrop-blur">
        <div className="mx-auto flex min-h-16 w-full max-w-7xl flex-wrap items-center gap-3 px-4 py-2 sm:px-6">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Store className="h-5 w-5" aria-hidden />
          </span>
          <div className="leading-tight">
            <p className="font-semibold">ShopMaster Platform</p>
            <p className="text-xs text-muted-foreground">Super admin · {me.data.user.email}</p>
          </div>
          <Button asChild variant="outline" size="sm" className="ml-auto">
            <Link href="/app">
              <ArrowLeft className="h-4 w-4" aria-hidden /> Back to shop
            </Link>
          </Button>
        </div>
        <nav
          className="mx-auto flex w-full max-w-7xl gap-1 overflow-x-auto px-4 pb-2 sm:px-6"
          aria-label="Platform admin"
        >
          {TABS.map((item) => (
            <button
              key={item.value}
              type="button"
              aria-pressed={tab === item.value}
              onClick={() => setTab(item.value)}
              className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
                tab === item.value
                  ? 'bg-primary/10 text-primary'
                  : 'text-muted-foreground hover:bg-accent hover:text-foreground'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </header>

      <main className="mx-auto w-full max-w-7xl space-y-6 px-4 py-6 sm:px-6 sm:py-8">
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

        {/* -------------------------------------------------- overview */}
        {tab === 'overview' && (
          <div className="space-y-6">
            {overview.isLoading && (
              <p className="text-sm text-muted-foreground">Loading platform overview…</p>
            )}
            {overview.isError && (
              <QueryError
                message={`Could not load overview: ${(overview.error as Error).message}`}
                retry={() => overview.refetch()}
              />
            )}
            {ov && (
              <>
                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                  <Kpi
                    label="MRR"
                    value={formatMoney(ov.revenue.mrr)}
                    sub="Monthly recurring revenue"
                    icon={<TrendingUp className="h-4 w-4" aria-hidden />}
                  />
                  <Kpi
                    label="Total collected"
                    value={formatMoney(ov.revenue.totalCollected)}
                    sub="All-time subscription revenue"
                    icon={<Wallet className="h-4 w-4" aria-hidden />}
                  />
                  <Kpi
                    label="Businesses"
                    value={ov.businesses.total}
                    sub={`${ov.businesses.active} not suspended · ${ov.businesses.trial} on trial · ${ov.businesses.suspended} suspended`}
                    icon={<Building2 className="h-4 w-4" aria-hidden />}
                  />
                  <Kpi
                    label="Active subscriptions"
                    value={ov.subscriptions.active}
                    sub={`${ov.subscriptions.trial} on trial · ${ov.subscriptions.pastDue} past due · ${ov.subscriptions.expired} expired · ${ov.subscriptions.cancelled} cancelled`}
                    icon={<Users className="h-4 w-4" aria-hidden />}
                  />
                  <Kpi
                    label="Trials expiring soon"
                    value={ov.trialsExpiringSoon}
                    sub="Follow up before they lapse"
                    icon={<Users className="h-4 w-4" aria-hidden />}
                  />
                  <Kpi
                    label="New businesses (30d)"
                    value={ov.newBusinesses30d}
                    sub="Signups in the last 30 days"
                    icon={<Building2 className="h-4 w-4" aria-hidden />}
                  />
                </div>
                {ov.subscriptions.byPlan.length > 0 && (
                  <section className="rounded-xl border bg-card p-5">
                    <h2 className="text-base font-semibold">Subscriptions by plan</h2>
                    <div className="mt-3 flex flex-wrap gap-2">
                      {ov.subscriptions.byPlan.map((row) => (
                        <span
                          key={row.planCode}
                          className="rounded-full bg-primary/10 px-3 py-1 text-sm font-medium text-primary"
                        >
                          {row.planCode}: {row.count}
                        </span>
                      ))}
                    </div>
                  </section>
                )}
              </>
            )}

            <section className="rounded-xl border bg-card p-5">
              <h2 className="text-base font-semibold">Revenue — last 12 months</h2>
              {analytics.isLoading && (
                <p className="mt-3 text-sm text-muted-foreground">Loading analytics…</p>
              )}
              {analytics.isError && (
                <QueryError
                  message={`Could not load analytics: ${(analytics.error as Error).message}`}
                  retry={() => analytics.refetch()}
                />
              )}
              {analytics.data && analytics.data.months.length === 0 && (
                <p className="mt-3 text-sm text-muted-foreground">No revenue data yet.</p>
              )}
              {analytics.data && analytics.data.months.length > 0 && (
                <>
                  <div className="mt-5 flex h-44 items-end gap-2 overflow-x-auto pb-1">
                    {analytics.data.months.map((month) => (
                      <div
                        key={month.month}
                        className="flex min-w-12 flex-1 flex-col items-center gap-1"
                        title={`${month.month}: ${formatMoney(month.revenue)} · ${month.newBusinesses} new · ${month.cancellations} cancelled`}
                      >
                        <span className="text-[11px] font-medium">
                          {formatMoney(month.revenue)}
                        </span>
                        <div
                          className="w-full max-w-10 rounded-t-md bg-primary"
                          style={{
                            height: `${Math.max(3, (moneyValue(month.revenue) / maxRevenue) * 110)}px`,
                          }}
                        />
                        <span className="whitespace-nowrap text-[11px] text-muted-foreground">
                          {month.month}
                        </span>
                        <span className="whitespace-nowrap text-[11px] text-muted-foreground">
                          +{month.newBusinesses} / −{month.cancellations}
                        </span>
                      </div>
                    ))}
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">
                    Under each month: new businesses / cancellations.
                  </p>
                </>
              )}
              {analytics.data && analytics.data.planDistribution.length > 0 && (
                <div className="mt-6 border-t pt-5">
                  <h3 className="text-sm font-semibold">Plan distribution</h3>
                  <div className="mt-3 space-y-2">
                    {analytics.data.planDistribution.map((row) => (
                      <div key={row.planCode} className="flex items-center gap-3 text-sm">
                        <span className="w-28 shrink-0 truncate font-medium">{row.planCode}</span>
                        <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-muted">
                          <div
                            className="h-full rounded-full bg-primary"
                            style={{ width: `${(row.count / maxPlanCount) * 100}%` }}
                          />
                        </div>
                        <span className="w-10 text-right text-muted-foreground">{row.count}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          </div>
        )}

        {/* ------------------------------------------------ businesses */}
        {tab === 'businesses' && (
          <section className="rounded-xl border bg-card p-5">
            <h2 className="text-base font-semibold">Businesses</h2>
            <form
              className="mt-4 flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                setBizPage(1);
                setBizSearchApplied(bizSearch.trim());
              }}
            >
              <Input
                className="max-w-xs"
                placeholder="Search name, slug or owner email…"
                value={bizSearch}
                onChange={(e) => setBizSearch(e.target.value)}
                aria-label="Search businesses"
              />
              <select
                className={selectClass}
                value={bizStatus}
                aria-label="Business status"
                onChange={(e) => {
                  setBizPage(1);
                  setBizStatus(e.target.value);
                }}
              >
                <option value="">All statuses</option>
                <option value="ACTIVE">Active</option>
                <option value="TRIAL">Trial</option>
                <option value="SUSPENDED">Suspended</option>
                <option value="EXPIRED">Expired</option>
              </select>
              <Button type="submit" size="sm" variant="outline">
                Search
              </Button>
            </form>

            <div className="mt-4 flex flex-wrap items-center gap-2 rounded-lg bg-muted/60 p-3 text-sm">
              <span className="font-medium">Grant plan:</span>
              <select
                className={selectClass}
                value={grantPlanCode}
                aria-label="Plan to grant"
                disabled={plans.isLoading || plans.isError}
                onChange={(e) => setGrantPlanCode(e.target.value)}
              >
                <option value="">{plans.isLoading ? 'Loading plans…' : 'Choose plan…'}</option>
                {sortedPlans.map((plan) => (
                  <option key={plan.id} value={plan.code}>
                    {plan.name} ({plan.code})
                  </option>
                ))}
              </select>
              {plans.isError && (
                <span className="text-sm text-destructive">
                  Could not load plans: {(plans.error as Error).message}{' '}
                  <button type="button" className="underline" onClick={() => plans.refetch()}>
                    Retry
                  </button>
                </span>
              )}
              <select
                className={selectClass}
                value={grantCycle}
                aria-label="Grant billing cycle"
                onChange={(e) => {
                  const cycle = e.target.value as BillingCycle;
                  setGrantCycle(cycle);
                  setGrantMonths(cycle === 'ANNUAL' ? '12' : '1');
                }}
              >
                <option value="MONTHLY">Monthly</option>
                <option value="ANNUAL">Yearly</option>
              </select>
              <label className="flex items-center gap-1.5">
                Months
                <Input
                  className="w-20"
                  type="number"
                  min={1}
                  value={grantMonths}
                  onChange={(e) => setGrantMonths(e.target.value)}
                  aria-label="Grant months"
                />
              </label>
              <span className="text-xs text-muted-foreground">
                Then use “Grant” on a business row.
              </span>
            </div>

            {businesses.isLoading && (
              <p className="mt-4 text-sm text-muted-foreground">Loading businesses…</p>
            )}
            {businesses.isError && (
              <QueryError
                message={`Could not load businesses: ${(businesses.error as Error).message}`}
                retry={() => businesses.refetch()}
              />
            )}
            {businesses.data && businesses.data.items.length === 0 && (
              <p className="mt-4 text-sm text-muted-foreground">No businesses match this search.</p>
            )}
            {businesses.data && businesses.data.items.length > 0 && (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full min-w-[56rem] text-left text-sm">
                  <thead>
                    <tr className="border-b text-xs uppercase tracking-wide text-muted-foreground">
                      <th className="py-2 pr-3 font-medium">Business</th>
                      <th className="py-2 pr-3 font-medium">Owner</th>
                      <th className="py-2 pr-3 font-medium">Plan</th>
                      <th className="py-2 pr-3 font-medium">Status</th>
                      <th className="py-2 pr-3 font-medium">Usage</th>
                      <th className="py-2 pr-3 font-medium">Created</th>
                      <th className="py-2 font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {businesses.data.items.map((business) => (
                      <tr key={business.id} className="border-b align-top last:border-b-0">
                        <td className="py-3 pr-3">
                          <span className="font-medium">{business.name}</span>
                          <span className="block text-xs text-muted-foreground">
                            {business.slug}
                          </span>
                        </td>
                        <td className="py-3 pr-3">
                          {business.owner ? (
                            <>
                              {business.owner.fullName}
                              <span className="block text-xs text-muted-foreground">
                                {business.owner.email}
                              </span>
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="py-3 pr-3">
                          {business.plan ? business.plan.name : '—'}
                          <span className="mt-1 block">
                            <Badge status={business.subscriptionStatus} />
                          </span>
                        </td>
                        <td className="py-3 pr-3">
                          <Badge status={business.status} />
                        </td>
                        <td className="py-3 pr-3 text-xs text-muted-foreground">
                          {business.usage
                            ? Object.entries(business.usage)
                                .map(([k, v]) => `${k}: ${v}`)
                                .join(' · ')
                            : '—'}
                        </td>
                        <td className="py-3 pr-3 text-muted-foreground">
                          {formatDate(business.createdAt)}
                        </td>
                        <td className="py-3">
                          <div className="flex flex-wrap gap-1.5">
                            {business.status.toUpperCase() === 'SUSPENDED' ? (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={businessAction.isPending}
                                onClick={() =>
                                  businessAction.mutate({ business, action: 'reactivate' })
                                }
                              >
                                Reactivate
                              </Button>
                            ) : (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={businessAction.isPending}
                                onClick={() => {
                                  if (
                                    window.confirm(
                                      `Suspend ${business.name}? They lose access until reactivated.`,
                                    )
                                  )
                                    businessAction.mutate({ business, action: 'suspend' });
                                }}
                              >
                                Suspend
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={businessAction.isPending}
                              onClick={() => businessAction.mutate({ business, action: 'extend' })}
                            >
                              Extend trial
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={businessAction.isPending}
                              onClick={() => businessAction.mutate({ business, action: 'grant' })}
                            >
                              Grant
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {businesses.data && (
              <Pagination page={bizPage} total={businesses.data.total} onPage={setBizPage} />
            )}
          </section>
        )}

        {/* ----------------------------------------------------- plans */}
        {tab === 'plans' && (
          <div className="space-y-6">
            <section className="rounded-xl border bg-card p-5">
              <h2 className="text-base font-semibold">Subscription plans</h2>
              {plans.isLoading && (
                <p className="mt-3 text-sm text-muted-foreground">Loading plans…</p>
              )}
              {plans.isError && (
                <QueryError
                  message={`Could not load plans: ${(plans.error as Error).message}`}
                  retry={() => plans.refetch()}
                />
              )}
              {plans.data && sortedPlans.length === 0 && (
                <p className="mt-3 text-sm text-muted-foreground">
                  No plans yet — create the first one below.
                </p>
              )}
              <div className="mt-4 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                {sortedPlans.map((plan) => (
                  <article key={plan.id} className="rounded-xl border p-4">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-semibold">
                        {plan.name}{' '}
                        <span className="text-xs font-normal text-muted-foreground">
                          {plan.code}
                        </span>
                      </h3>
                      {plan.isActive === false && <Badge status="INACTIVE" />}
                    </div>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {formatMoney(plan.priceMonthly)}/month · {formatMoney(plan.priceYearly)}/year
                      · {plan.trialDays}-day trial
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Branches {limitLabel(plan.limits.maxBranches)} · Users{' '}
                      {limitLabel(plan.limits.maxUsers)} · Products{' '}
                      {limitLabel(plan.limits.maxProducts)} · Warehouses{' '}
                      {limitLabel(plan.limits.maxWarehouses)} · Sort {plan.sortOrder}
                    </p>
                    {featureLabels(plan.features).length > 0 && (
                      <p className="mt-2 text-xs text-muted-foreground">
                        {featureLabels(plan.features).join(' · ')}
                      </p>
                    )}
                    <div className="mt-3 flex gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setEditingPlan(plan);
                          setPlanForm(planToForm(plan));
                        }}
                      >
                        <Pencil className="h-3.5 w-3.5" aria-hidden /> Edit
                      </Button>
                      {plan.isActive !== false && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={deletePlan.isPending}
                          onClick={() => {
                            if (
                              window.confirm(
                                `Deactivate ${plan.name}? New customers will not see it; existing subscriptions keep it.`,
                              )
                            )
                              deletePlan.mutate(plan);
                          }}
                        >
                          Deactivate
                        </Button>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            </section>

            <section className="rounded-xl border bg-card p-5">
              <h2 className="text-base font-semibold">
                {editingPlan ? `Edit plan — ${editingPlan.name}` : 'Create plan'}
              </h2>
              <form className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4" onSubmit={onSavePlan}>
                {planField('code', 'Code', {
                  placeholder: 'PRO',
                  hint: editingPlan ? 'Code cannot be changed' : undefined,
                })}
                {planField('name', 'Name', { placeholder: 'Pro' })}
                {planField('priceMonthly', 'Price / month (৳)', { type: 'number' })}
                {planField('priceYearly', 'Price / year (৳)', { type: 'number' })}
                {planField('trialDays', 'Trial days', { type: 'number' })}
                {planField('sortOrder', 'Sort order', { type: 'number' })}
                <div className="space-y-1 sm:col-span-2">
                  <Label htmlFor="plan-description">Description</Label>
                  <Input
                    id="plan-description"
                    value={planForm.description}
                    onChange={(e) => setPlanForm({ ...planForm, description: e.target.value })}
                    placeholder="For growing shops with multiple branches"
                  />
                </div>
                {planField('maxBranches', 'Max branches', {
                  type: 'number',
                  hint: '-1 = unlimited',
                })}
                {planField('maxUsers', 'Max users', { type: 'number', hint: '-1 = unlimited' })}
                {planField('maxProducts', 'Max products', {
                  type: 'number',
                  hint: '-1 = unlimited',
                })}
                {planField('maxWarehouses', 'Max warehouses', {
                  type: 'number',
                  hint: '-1 = unlimited',
                })}
                <div className="space-y-1 sm:col-span-2 lg:col-span-4">
                  <Label htmlFor="plan-features">Features (one per line, key: value)</Label>
                  <textarea
                    id="plan-features"
                    className="min-h-24 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    value={planForm.features}
                    onChange={(e) => setPlanForm({ ...planForm, features: e.target.value })}
                    placeholder={
                      'pharmacy.batchExpiry: true\nrestaurant.tables: false\nreports: advanced'
                    }
                  />
                </div>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-primary"
                    checked={planForm.isActive}
                    onChange={(e) => setPlanForm({ ...planForm, isActive: e.target.checked })}
                  />
                  Active (visible to customers)
                </label>
                <div className="flex gap-2 sm:col-span-2 lg:col-span-3 lg:justify-end">
                  {editingPlan && (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        setEditingPlan(null);
                        setPlanForm(EMPTY_PLAN_FORM);
                      }}
                    >
                      Cancel edit
                    </Button>
                  )}
                  <Button type="submit" disabled={savePlan.isPending}>
                    {savePlan.isPending ? 'Saving…' : editingPlan ? 'Save changes' : 'Create plan'}
                  </Button>
                </div>
              </form>
            </section>
          </div>
        )}

        {/* ----------------------------------------------------- users */}
        {tab === 'users' && (
          <section className="rounded-xl border bg-card p-5">
            <h2 className="text-base font-semibold">Users</h2>
            <form
              className="mt-4 flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                setUserPage(1);
                setUserSearchApplied(userSearch.trim());
              }}
            >
              <Input
                className="max-w-xs"
                placeholder="Search name or email…"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                aria-label="Search users"
              />
              <Button type="submit" size="sm" variant="outline">
                Search
              </Button>
            </form>
            {users.isLoading && (
              <p className="mt-4 text-sm text-muted-foreground">Loading users…</p>
            )}
            {users.isError && (
              <QueryError
                message={`Could not load users: ${(users.error as Error).message}`}
                retry={() => users.refetch()}
              />
            )}
            {users.data && users.data.items.length === 0 && (
              <p className="mt-4 text-sm text-muted-foreground">No users match this search.</p>
            )}
            {users.data && users.data.items.length > 0 && (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full min-w-[44rem] text-left text-sm">
                  <thead>
                    <tr className="border-b text-xs uppercase tracking-wide text-muted-foreground">
                      <th className="py-2 pr-3 font-medium">User</th>
                      <th className="py-2 pr-3 font-medium">Businesses</th>
                      <th className="py-2 pr-3 font-medium">Status</th>
                      <th className="py-2 pr-3 font-medium">Joined</th>
                      <th className="py-2 font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {users.data.items.map((user) => (
                      <tr key={user.id} className="border-b align-top last:border-b-0">
                        <td className="py-3 pr-3">
                          <span className="font-medium">{user.fullName}</span>
                          <span className="block text-xs text-muted-foreground">{user.email}</span>
                          <span className="mt-1 flex flex-wrap gap-1">
                            {user.isPlatformAdmin && (
                              <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                                Platform admin
                              </span>
                            )}
                            <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                              {user.emailVerified ? 'Email verified' : 'Email unverified'}
                            </span>
                          </span>
                        </td>
                        <td className="py-3 pr-3">
                          {Array.isArray(user.businesses)
                            ? user.businesses.length
                            : user.businesses}
                        </td>
                        <td className="py-3 pr-3">
                          {user.disabledAt ? (
                            <>
                              <Badge status="DISABLED" />
                              <span className="block text-xs text-muted-foreground">
                                {formatDate(user.disabledAt)}
                              </span>
                            </>
                          ) : (
                            <Badge status="ACTIVE" />
                          )}
                        </td>
                        <td className="py-3 pr-3 text-muted-foreground">
                          {formatDate(user.createdAt)}
                        </td>
                        <td className="py-3">
                          {user.disabledAt ? (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={userAction.isPending}
                              onClick={() =>
                                userAction.mutate({
                                  id: user.id,
                                  email: user.email,
                                  disable: false,
                                })
                              }
                            >
                              Enable
                            </Button>
                          ) : (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={userAction.isPending || user.isPlatformAdmin}
                              title={
                                user.isPlatformAdmin
                                  ? 'Platform admins cannot be disabled here'
                                  : undefined
                              }
                              onClick={() => {
                                if (
                                  window.confirm(
                                    `Disable ${user.email}? They will not be able to login.`,
                                  )
                                )
                                  userAction.mutate({
                                    id: user.id,
                                    email: user.email,
                                    disable: true,
                                  });
                              }}
                            >
                              Disable
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {users.data && (
              <Pagination page={userPage} total={users.data.total} onPage={setUserPage} />
            )}
          </section>
        )}

        {/* ----------------------------------------------------- audit */}
        {tab === 'audit' && (
          <section className="rounded-xl border bg-card p-5">
            <h2 className="text-base font-semibold">Audit logs</h2>
            <form
              className="mt-4 flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                setAuditPage(1);
                setAuditActionApplied(auditAction.trim());
              }}
            >
              <Input
                className="max-w-xs"
                placeholder="Filter by action, e.g. business.suspend"
                value={auditAction}
                onChange={(e) => setAuditAction(e.target.value)}
                aria-label="Filter audit logs by action"
              />
              <Button type="submit" size="sm" variant="outline">
                Filter
              </Button>
              {auditActionApplied && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setAuditAction('');
                    setAuditActionApplied('');
                    setAuditPage(1);
                  }}
                >
                  Clear
                </Button>
              )}
            </form>
            {auditLogs.isLoading && (
              <p className="mt-4 text-sm text-muted-foreground">Loading audit logs…</p>
            )}
            {auditLogs.isError && (
              <QueryError
                message={`Could not load audit logs: ${(auditLogs.error as Error).message}`}
                retry={() => auditLogs.refetch()}
              />
            )}
            {auditLogs.data && auditLogs.data.items.length === 0 && (
              <p className="mt-4 text-sm text-muted-foreground">No audit entries found.</p>
            )}
            {auditLogs.data && auditLogs.data.items.length > 0 && (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full min-w-[48rem] text-left text-sm">
                  <thead>
                    <tr className="border-b text-xs uppercase tracking-wide text-muted-foreground">
                      <th className="py-2 pr-3 font-medium">When</th>
                      <th className="py-2 pr-3 font-medium">Action</th>
                      <th className="py-2 pr-3 font-medium">Actor</th>
                      <th className="py-2 pr-3 font-medium">Business / target</th>
                      <th className="py-2 font-medium">Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {auditLogs.data.items.map((log) => {
                      const details =
                        typeof log.details === 'string'
                          ? log.details
                          : log.metadata || log.details
                            ? JSON.stringify(log.metadata ?? log.details)
                            : null;
                      return (
                        <tr key={log.id} className="border-b align-top last:border-b-0">
                          <td className="whitespace-nowrap py-3 pr-3 text-muted-foreground">
                            {formatDateTime(log.createdAt)}
                          </td>
                          <td className="py-3 pr-3 font-medium">{log.action}</td>
                          <td className="py-3 pr-3">
                            {log.actor?.email ?? log.user?.email ?? log.actorEmail ?? '—'}
                          </td>
                          <td className="py-3 pr-3">
                            {log.tenant?.name ?? log.tenantId ?? '—'}
                            {(log.entityType || log.targetType || log.entityId || log.targetId) && (
                              <span className="block max-w-[14rem] truncate text-xs text-muted-foreground">
                                {[log.entityType ?? log.targetType, log.entityId ?? log.targetId]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </span>
                            )}
                          </td>
                          <td
                            className="max-w-[20rem] truncate py-3 text-xs text-muted-foreground"
                            title={details ?? undefined}
                          >
                            {details ?? '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {auditLogs.data && (
              <Pagination page={auditPage} total={auditLogs.data.total} onPage={setAuditPage} />
            )}
          </section>
        )}
      </main>
    </div>
  );
}
