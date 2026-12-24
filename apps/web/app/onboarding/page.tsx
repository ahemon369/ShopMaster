'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Check, Store } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import { useProtected } from '@/lib/use-protected';

const STEPS = ['Business', 'Category', 'Branch', 'Profile', 'Review'] as const;

const schema = z.object({
  name: z.string().min(2, 'Business name is required'),
  businessTypeCode: z.string().min(1, 'Choose a category'),
  branchName: z.string().min(2, 'Branch name is required'),
  branchAddress: z.string().max(255).optional(),
  phone: z
    .string()
    .regex(/^\+?[0-9]{10,15}$/, 'Phone must be 10-15 digits')
    .optional()
    .or(z.literal('')),
  email: z.string().email('Enter a valid email').optional().or(z.literal('')),
  addressLine: z.string().max(255).optional(),
  city: z.string().max(80).optional(),
  district: z.string().max(80).optional(),
  logoUrl: z.string().url('Logo must be a valid URL').optional().or(z.literal('')),
});

/**
 * Business creation wizard (Phase 5) for an additional business. The signed-in
 * user becomes its Business Owner; on success we switch into it (server
 * verifies the new membership) and land on the app shell.
 */
export default function OnboardingPage() {
  const ready = useProtected();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [step, setStep] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    name: '',
    businessTypeCode: 'GROCERY',
    branchName: 'Main Branch',
    branchAddress: '',
    phone: '',
    email: '',
    addressLine: '',
    city: '',
    district: '',
    logoUrl: '',
  });

  const types = useQuery({
    queryKey: ['business-types'],
    queryFn: api.businessTypes,
    enabled: ready,
  });

  const create = useMutation({
    mutationFn: async () => {
      const parsed = schema.parse(form);
      const business = await api.createBusiness({
        name: parsed.name,
        businessTypeCode: parsed.businessTypeCode,
        branchName: parsed.branchName,
        branchAddress: parsed.branchAddress || undefined,
        phone: parsed.phone || undefined,
        email: parsed.email || undefined,
        addressLine: parsed.addressLine || undefined,
        city: parsed.city || undefined,
        district: parsed.district || undefined,
        logoUrl: parsed.logoUrl || undefined,
      });
      await api.switchBusiness(business.id);
      return business;
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      router.push('/app');
    },
    onError: (err) => setError((err as Error).message),
  });

  const update = (key: keyof typeof form, value: string) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  function next() {
    const checks: Record<number, () => string | null> = {
      0: () => (form.name.trim().length >= 2 ? null : 'Business name is required'),
      1: () => (form.businessTypeCode ? null : 'Choose a category'),
      2: () => (form.branchName.trim().length >= 2 ? null : 'Branch name is required'),
      3: () => {
        const parsed = schema.safeParse(form);
        return parsed.success ? null : (parsed.error.issues[0]?.message ?? 'Check the form');
      },
    };
    const problem = checks[step]?.();
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  }

  const selectedType = types.data?.find((t) => t.code === form.businessTypeCode);

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-2xl flex-col justify-center px-6 py-12">
      <div className="mb-6 flex items-center gap-3">
        <Store className="h-8 w-8 text-primary" aria-hidden />
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Create a business</h1>
          <p className="text-sm text-muted-foreground">
            Step {step + 1} of {STEPS.length}: {STEPS[step]}
          </p>
        </div>
      </div>

      <ol className="mb-8 flex flex-wrap gap-2" aria-label="Onboarding progress">
        {STEPS.map((label, i) => (
          <li
            key={label}
            className={
              i === step
                ? 'rounded-full bg-primary px-3 py-1 text-xs font-medium text-primary-foreground'
                : i < step
                  ? 'rounded-full bg-primary/10 px-3 py-1 text-xs font-medium text-primary'
                  : 'rounded-full bg-muted px-3 py-1 text-xs text-muted-foreground'
            }
          >
            {label}
          </li>
        ))}
      </ol>

      <div className="space-y-4">
        {step === 0 && (
          <div className="space-y-2">
            <Label htmlFor="name">Business name</Label>
            <Input
              id="name"
              placeholder="Rahim Pharmacy"
              value={form.name}
              onChange={(e) => update('name', e.target.value)}
              autoFocus
            />
            <p className="text-sm text-muted-foreground">
              You will be the Business Owner of this business. Your existing businesses stay
              untouched — switch between them anytime from the header.
            </p>
          </div>
        )}

        {step === 1 && (
          <div className="grid gap-3 sm:grid-cols-2">
            {(types.data ?? []).map((type) => (
              <button
                key={type.code}
                type="button"
                onClick={() => update('businessTypeCode', type.code)}
                className={
                  form.businessTypeCode === type.code
                    ? 'rounded-lg border-2 border-primary bg-primary/5 p-4 text-left'
                    : 'rounded-lg border p-4 text-left hover:bg-muted/50'
                }
                aria-pressed={form.businessTypeCode === type.code}
              >
                <span className="flex items-center justify-between font-medium">
                  {type.name}
                  {form.businessTypeCode === type.code && (
                    <Check className="h-4 w-4 text-primary" aria-hidden />
                  )}
                </span>
                <span className="mt-1 block text-sm text-muted-foreground">{type.description}</span>
              </button>
            ))}
            {types.isLoading && (
              <p className="text-sm text-muted-foreground">Loading categories…</p>
            )}
          </div>
        )}

        {step === 2 && (
          <>
            <div className="space-y-2">
              <Label htmlFor="branchName">First branch name</Label>
              <Input
                id="branchName"
                value={form.branchName}
                onChange={(e) => update('branchName', e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="branchAddress">Branch address (optional)</Label>
              <Input
                id="branchAddress"
                placeholder="Mirpur 10, Dhaka"
                value={form.branchAddress}
                onChange={(e) => update('branchAddress', e.target.value)}
              />
            </div>
          </>
        )}

        {step === 3 && (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="phone">Business phone (optional)</Label>
                <Input
                  id="phone"
                  type="tel"
                  placeholder="+8801XXXXXXXXX"
                  value={form.phone}
                  onChange={(e) => update('phone', e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="email">Business email (optional)</Label>
                <Input
                  id="email"
                  type="email"
                  value={form.email}
                  onChange={(e) => update('email', e.target.value)}
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="addressLine">Address (optional)</Label>
              <Input
                id="addressLine"
                value={form.addressLine}
                onChange={(e) => update('addressLine', e.target.value)}
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="city">City</Label>
                <Input
                  id="city"
                  value={form.city}
                  onChange={(e) => update('city', e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="district">District</Label>
                <Input
                  id="district"
                  value={form.district}
                  onChange={(e) => update('district', e.target.value)}
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="logoUrl">Logo URL (optional)</Label>
              <Input
                id="logoUrl"
                type="url"
                placeholder="https://example.com/logo.png"
                value={form.logoUrl}
                onChange={(e) => update('logoUrl', e.target.value)}
              />
            </div>
          </>
        )}

        {step === 4 && (
          <dl className="space-y-2 rounded-lg border bg-card p-5 text-sm">
            {[
              ['Business', form.name],
              ['Category', selectedType?.name ?? form.businessTypeCode],
              ['First branch', form.branchName],
              ['Branch address', form.branchAddress || '—'],
              ['Phone', form.phone || '—'],
              ['Email', form.email || '—'],
              [
                'Address',
                [form.addressLine, form.city, form.district].filter(Boolean).join(', ') || '—',
              ],
              ['Logo', form.logoUrl || '—'],
            ].map(([label, value]) => (
              <div key={label} className="flex justify-between gap-4">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="text-right font-medium">{value}</dd>
              </div>
            ))}
          </dl>
        )}

        {error && (
          <p
            role="alert"
            className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {error}
          </p>
        )}

        <div className="flex items-center justify-between pt-2">
          {step > 0 ? (
            <Button variant="outline" onClick={() => setStep((s) => s - 1)}>
              <ArrowLeft className="mr-2 h-4 w-4" aria-hidden /> Back
            </Button>
          ) : (
            <Button asChild variant="ghost">
              <Link href="/app">Cancel</Link>
            </Button>
          )}
          {step < STEPS.length - 1 ? (
            <Button onClick={next}>
              Continue <ArrowRight className="ml-2 h-4 w-4" aria-hidden />
            </Button>
          ) : (
            <Button onClick={() => create.mutate()} disabled={create.isPending}>
              {create.isPending ? 'Creating…' : 'Create business'}
            </Button>
          )}
        </div>
      </div>
    </main>
  );
}
