'use client';

import { useQuery } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { api, type BillingCycle } from '@/lib/api';
import { featureLabels, formatMoney, moneyValue, planLimitLines } from '@/lib/billing-format';

/** Landing pricing from the public GET /billing/plans endpoint. */
export function PricingSection() {
  const [cycle, setCycle] = useState<BillingCycle>('MONTHLY');
  const plans = useQuery({
    queryKey: ['billing-plans'],
    queryFn: api.billingPlans,
    retry: 1,
    staleTime: 5 * 60_000,
  });
  const sorted = [...(plans.data ?? [])]
    .filter((plan) => plan.isActive !== false)
    .sort((a, b) => a.sortOrder - b.sortOrder);
  const popularIndex =
    sorted.findIndex((plan) => /pro|growth|popular/i.test(plan.code)) >= 0
      ? sorted.findIndex((plan) => /pro|growth|popular/i.test(plan.code))
      : Math.floor(sorted.length / 2);

  return (
    <section id="pricing" className="w-full py-16">
      <div className="text-center">
        <h2 className="text-3xl font-bold tracking-tight">Simple pricing for every shop</h2>
        <p className="mx-auto mt-2 max-w-xl text-muted-foreground">
          Start with a free trial, upgrade when your shop grows. Pay monthly or yearly with
          SSLCommerz, bKash or Nagad — cancel anytime.
        </p>
        <div
          className="mt-6 inline-flex rounded-lg border p-0.5"
          role="group"
          aria-label="Billing cycle"
        >
          {(['MONTHLY', 'ANNUAL'] as BillingCycle[]).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={cycle === value}
              onClick={() => setCycle(value)}
              className={`rounded-md px-4 py-1.5 text-sm font-medium transition-colors ${
                cycle === value
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {value === 'MONTHLY' ? 'Monthly' : 'Yearly'}
            </button>
          ))}
        </div>
      </div>

      {plans.isLoading && (
        <div className="mt-10 grid gap-4 md:grid-cols-3" aria-label="Loading pricing">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-72 animate-pulse rounded-xl border bg-card" />
          ))}
        </div>
      )}
      {(plans.isError || (plans.data && sorted.length === 0)) && (
        <div className="mx-auto mt-10 max-w-md rounded-xl border bg-card p-6 text-center">
          <p className="text-sm text-muted-foreground">
            Pricing is unavailable right now. Create your shop and start the free trial — plans are
            shown inside under Billing.
          </p>
          <Button asChild className="mt-4">
            <Link href="/register">Start free trial</Link>
          </Button>
        </div>
      )}

      {sorted.length > 0 && (
        <div className="mt-10 grid items-stretch gap-4 text-left md:grid-cols-2 xl:grid-cols-3">
          {sorted.map((plan, index) => {
            const price = cycle === 'ANNUAL' ? plan.priceYearly : plan.priceMonthly;
            const popular = index === popularIndex && sorted.length > 1;
            const yearlySaving = moneyValue(plan.priceMonthly) * 12 - moneyValue(plan.priceYearly);
            return (
              <article
                key={plan.id}
                className={`relative flex flex-col rounded-xl border bg-card p-6 ${
                  popular ? 'border-primary shadow-lg ring-1 ring-primary' : ''
                }`}
              >
                {popular && (
                  <span className="absolute -top-3 left-6 rounded-full bg-primary px-2.5 py-0.5 text-xs font-semibold text-primary-foreground">
                    Most popular
                  </span>
                )}
                <h3 className="text-lg font-semibold">{plan.name}</h3>
                {plan.description && (
                  <p className="mt-1 text-sm text-muted-foreground">{plan.description}</p>
                )}
                <p className="mt-4">
                  <span className="text-4xl font-bold">{formatMoney(price)}</span>
                  <span className="text-sm text-muted-foreground">
                    {' '}
                    / {cycle === 'ANNUAL' ? 'year' : 'month'}
                  </span>
                </p>
                {cycle === 'ANNUAL' && moneyValue(plan.priceYearly) > 0 && (
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    ≈ {formatMoney(moneyValue(plan.priceYearly) / 12)}/month
                    {yearlySaving > 0 && ` · save ${formatMoney(yearlySaving)} a year`}
                  </p>
                )}
                {plan.trialDays > 0 && (
                  <p className="mt-1 text-xs font-medium text-primary">
                    {plan.trialDays}-day free trial included
                  </p>
                )}
                <ul className="mt-5 flex-1 space-y-2 text-sm">
                  {[...planLimitLines(plan.limits, plan.code), ...featureLabels(plan.features)].map(
                    (line) => (
                      <li key={line} className="flex gap-2">
                        <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
                        <span>{line}</span>
                      </li>
                    ),
                  )}
                </ul>
                <Button asChild className="mt-6 w-full" variant={popular ? 'default' : 'outline'}>
                  <Link href="/register">
                    {plan.trialDays > 0 ? 'Start free trial' : `Choose ${plan.name}`}
                  </Link>
                </Button>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
