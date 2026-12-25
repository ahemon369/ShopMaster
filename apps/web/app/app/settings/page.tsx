'use client';

import { BUSINESS_CATEGORIES } from '@shopmaster/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type BusinessProfile } from '@/lib/api';
import { useProtected } from '@/lib/use-protected';

const selectClass =
  'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

const schema = z.object({
  name: z.string().min(2, 'Business name is required'),
  businessTypeCode: z.string().min(1),
  logoUrl: z.string().url('Logo must be a valid URL').optional().or(z.literal('')),
  phone: z
    .string()
    .regex(/^\+?[0-9]{10,15}$/, 'Phone must be 10-15 digits')
    .optional()
    .or(z.literal('')),
  email: z.string().email('Enter a valid email').optional().or(z.literal('')),
  addressLine: z.string().max(255),
  city: z.string().max(80),
  district: z.string().max(80),
  invoicePrefix: z.string().regex(/^[A-Za-z0-9-]{1,12}$/, 'Prefix: 1-12 letters/digits/-'),
  purchasePrefix: z.string().regex(/^[A-Za-z0-9-]{1,12}$/, 'Prefix: 1-12 letters/digits/-'),
  taxRatePercent: z.coerce.number().min(0).max(100),
  receiptFooter: z.string().max(255),
  timezone: z.string().min(1).max(64),
  lowStockAlerts: z.boolean(),
  allowNegativeStock: z.boolean(),
  cashOpeningBalance: z.coerce.number().min(0).max(999999999),
  allowExpiredSale: z.boolean(),
  loyaltyEnabled: z.boolean(),
  loyaltyEarnPer100Taka: z.coerce.number().int().min(0).max(1000),
  loyaltyPointValuePoisha: z.coerce.number().int().min(1).max(100000),
  features: z.record(z.string(), z.boolean()),
});

const FEATURE_LABELS: Record<string, string> = {
  'pharmacy.batchExpiry': 'Pharmacy — batch & expiry (FEFO)',
  'clothing.variants': 'Clothing — size/color variant matrix',
  'grocery.weightUnits': 'Grocery — weight / unit conversion',
  'restaurant.tables': 'Restaurant — tables & orders',
  'restaurant.kitchen': 'Restaurant — kitchen board',
  'electronics.serialWarranty': 'Electronics — serial / IMEI & warranty',
};

type FormState = z.infer<typeof schema>;

function toForm(profile: BusinessProfile): FormState {
  return {
    name: profile.name,
    businessTypeCode: profile.businessType?.code ?? 'OTHER',
    logoUrl: profile.logoUrl ?? '',
    phone: profile.phone ?? '',
    email: profile.email ?? '',
    addressLine: profile.addressLine ?? '',
    city: profile.city ?? '',
    district: profile.district ?? '',
    invoicePrefix: profile.settings.invoicePrefix,
    purchasePrefix: profile.settings.purchasePrefix ?? 'PO',
    taxRatePercent: profile.settings.taxRatePercent,
    receiptFooter: profile.settings.receiptFooter,
    timezone: profile.settings.timezone,
    lowStockAlerts: profile.settings.lowStockAlerts,
    allowNegativeStock: profile.settings.allowNegativeStock ?? false,
    cashOpeningBalance: profile.settings.cashOpeningBalance ?? 0,
    allowExpiredSale: profile.settings.allowExpiredSale ?? false,
    loyaltyEnabled: profile.settings.loyaltyEnabled ?? true,
    loyaltyEarnPer100Taka: profile.settings.loyaltyEarnPer100Taka ?? 1,
    loyaltyPointValuePoisha: profile.settings.loyaltyPointValuePoisha ?? 100,
    features: { ...(profile.features ?? {}) },
  };
}

/** Business profile + settings (Phase 5). Saving requires
 * tenant.settings.manage on the API; other roles see the API error. */
export default function SettingsPage() {
  const ready = useProtected();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<FormState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const profile = useQuery({
    queryKey: ['business-current'],
    queryFn: api.currentBusiness,
    enabled: ready,
  });

  useEffect(() => {
    if (profile.data && !form) setForm(toForm(profile.data));
  }, [profile.data, form]);

  const save = useMutation({
    mutationFn: (input: FormState) => {
      const resolved = profile.data?.features ?? {};
      const overrides = { ...(profile.data?.settings.features ?? {}) };
      for (const [key, value] of Object.entries(input.features)) {
        if (resolved[key] !== value) overrides[key] = value;
      }
      return api.updateBusiness({
        name: input.name,
        businessTypeCode: input.businessTypeCode,
        logoUrl: input.logoUrl ?? '',
        phone: input.phone || undefined,
        email: input.email || undefined,
        addressLine: input.addressLine,
        city: input.city,
        district: input.district,
        settings: {
          currency: 'BDT',
          timezone: input.timezone,
          invoicePrefix: input.invoicePrefix,
          purchasePrefix: input.purchasePrefix,
          taxRatePercent: input.taxRatePercent,
          receiptFooter: input.receiptFooter,
          lowStockAlerts: input.lowStockAlerts,
          allowNegativeStock: input.allowNegativeStock,
          cashOpeningBalance: input.cashOpeningBalance,
          allowExpiredSale: input.allowExpiredSale,
          loyaltyEnabled: input.loyaltyEnabled,
          loyaltyEarnPer100Taka: input.loyaltyEarnPer100Taka,
          loyaltyPointValuePoisha: input.loyaltyPointValuePoisha,
          features: overrides,
        },
      });
    },
    onSuccess: async (data) => {
      setForm(toForm(data));
      setSaved(true);
      await queryClient.invalidateQueries({ queryKey: ['me'] });
      await queryClient.invalidateQueries({ queryKey: ['businesses'] });
      await queryClient.invalidateQueries({ queryKey: ['business-features'] });
      await queryClient.invalidateQueries({ queryKey: ['business-current'] });
    },
    onError: (err) => setError((err as Error).message),
  });

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!form) return;
    const parsed = schema.safeParse(form);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check the form');
      return;
    }
    setError(null);
    setSaved(false);
    save.mutate(parsed.data);
  }

  const update = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));

  return (
    <AppShell>
      <section className="rounded-lg border bg-card p-5">
        <h1 className="text-lg font-semibold">Business settings</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Profile, address, logo and invoice/tax settings for the current business.
        </p>

        {!form ? (
          <p className="mt-6 text-sm text-muted-foreground">
            {profile.isError ? (profile.error as Error).message : 'Loading settings…'}
          </p>
        ) : (
          <form onSubmit={onSubmit} className="mt-6 space-y-6" noValidate>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="name">Business name</Label>
                <Input
                  id="name"
                  value={form.name}
                  onChange={(e) => update('name', e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="category">Category</Label>
                <select
                  id="category"
                  className={selectClass}
                  value={form.businessTypeCode}
                  onChange={(e) => update('businessTypeCode', e.target.value)}
                >
                  {BUSINESS_CATEGORIES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="logoUrl">Logo URL</Label>
                <Input
                  id="logoUrl"
                  type="url"
                  placeholder="https://example.com/logo.png"
                  value={form.logoUrl}
                  onChange={(e) => update('logoUrl', e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="phone">Phone</Label>
                <Input
                  id="phone"
                  value={form.phone}
                  onChange={(e) => update('phone', e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="email">Business email</Label>
                <Input
                  id="email"
                  type="email"
                  value={form.email}
                  onChange={(e) => update('email', e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="addressLine">Address</Label>
                <Input
                  id="addressLine"
                  value={form.addressLine}
                  onChange={(e) => update('addressLine', e.target.value)}
                />
              </div>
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

            <div className="grid gap-4 border-t pt-6 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="invoicePrefix">Invoice prefix</Label>
                <Input
                  id="invoicePrefix"
                  value={form.invoicePrefix}
                  onChange={(e) => update('invoicePrefix', e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="purchasePrefix">Purchase order prefix</Label>
                <Input
                  id="purchasePrefix"
                  value={form.purchasePrefix}
                  onChange={(e) => update('purchasePrefix', e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="taxRatePercent">Tax / VAT rate (%)</Label>
                <Input
                  id="taxRatePercent"
                  type="number"
                  min={0}
                  max={100}
                  step="0.01"
                  value={form.taxRatePercent}
                  onChange={(e) => update('taxRatePercent', Number(e.target.value))}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="timezone">Timezone</Label>
                <Input
                  id="timezone"
                  value={form.timezone}
                  onChange={(e) => update('timezone', e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="receiptFooter">Receipt footer</Label>
                <Input
                  id="receiptFooter"
                  placeholder="Thank you for shopping with us!"
                  value={form.receiptFooter}
                  onChange={(e) => update('receiptFooter', e.target.value)}
                />
              </div>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={form.lowStockAlerts}
                  onChange={(e) => update('lowStockAlerts', e.target.checked)}
                />
                Low-stock alerts
              </label>
              <div className="rounded-lg border p-3 sm:col-span-2">
                <label className="flex items-center gap-2 text-sm font-medium">
                  <input
                    type="checkbox"
                    checked={form.loyaltyEnabled}
                    onChange={(e) => update('loyaltyEnabled', e.target.checked)}
                  />
                  Loyalty points
                </label>
                <p className="mt-1 pl-6 text-sm text-muted-foreground">
                  Customers earn points on paid sales and redeem them as discount at POS.
                </p>
                <div className="mt-3 grid gap-3 pl-6 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="loyaltyEarnPer100Taka">Points per 100 taka paid</Label>
                    <Input
                      id="loyaltyEarnPer100Taka"
                      type="number"
                      min={0}
                      max={1000}
                      value={form.loyaltyEarnPer100Taka}
                      disabled={!form.loyaltyEnabled}
                      onChange={(e) => update('loyaltyEarnPer100Taka', Number(e.target.value))}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="loyaltyPointValuePoisha">1 point value (poisha, 100 = 1 taka)</Label>
                    <Input
                      id="loyaltyPointValuePoisha"
                      type="number"
                      min={1}
                      max={100000}
                      value={form.loyaltyPointValuePoisha}
                      disabled={!form.loyaltyEnabled}
                      onChange={(e) => update('loyaltyPointValuePoisha', Number(e.target.value))}
                    />
                  </div>
                </div>
              </div>
              <div
                className={`rounded-lg border p-3 sm:col-span-2 ${
                  form.allowNegativeStock
                    ? 'border-amber-300 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/40'
                    : ''
                }`}
              >
                <label className="flex items-center gap-2 text-sm font-medium">
                  <input
                    type="checkbox"
                    checked={form.allowNegativeStock}
                    onChange={(e) => update('allowNegativeStock', e.target.checked)}
                  />
                  Allow negative stock
                </label>
                <p className="mt-1 pl-6 text-sm text-muted-foreground">
                  When on, POS sales and stock-outs can take quantity below zero instead of being
                  blocked — useful when goods arrive before they are entered, but stock reports and
                  valuation can go negative until you stock in. Leave off to block overselling.
                </p>
                {form.allowNegativeStock && (
                  <p className="mt-1 pl-6 text-sm font-medium text-amber-700 dark:text-amber-400">
                    ⚠ Overselling will no longer be blocked at checkout.
                  </p>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="cashOpeningBalance">Cash opening balance (৳)</Label>
                <Input
                  id="cashOpeningBalance"
                  type="number"
                  min={0}
                  step="0.01"
                  value={form.cashOpeningBalance}
                  onChange={(e) => update('cashOpeningBalance', Number(e.target.value))}
                />
                <p className="text-sm text-muted-foreground">
                  Cash that was in the drawer before you started tracking in ShopMaster. The
                  cashbook and financial summary start from this amount.
                </p>
              </div>
              <p className="text-sm text-muted-foreground">Currency: BDT (৳)</p>
            </div>

            <div className="space-y-3 border-t pt-6">
              <h2 className="font-medium">Specialized modules</h2>
              <p className="text-sm text-muted-foreground">
                Defaults come from your business category. Toggling here saves an override for
                this business only; disabled modules are hidden and their APIs return 403.
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                {Object.entries(FEATURE_LABELS).map(([key, label]) => (
                  <label key={key} className="flex items-center gap-2 rounded-lg border p-3 text-sm">
                    <input
                      type="checkbox"
                      checked={Boolean(form.features[key])}
                      onChange={(e) =>
                        update('features', { ...form.features, [key]: e.target.checked })
                      }
                    />
                    {label}
                  </label>
                ))}
              </div>
              <div
                className={`rounded-lg border p-3 ${
                  form.allowExpiredSale
                    ? 'border-amber-300 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/40'
                    : ''
                }`}
              >
                <label className="flex items-center gap-2 text-sm font-medium">
                  <input
                    type="checkbox"
                    checked={form.allowExpiredSale}
                    onChange={(e) => update('allowExpiredSale', e.target.checked)}
                  />
                  Allow selling expired batches (pharmacy)
                </label>
                <p className="mt-1 pl-6 text-sm text-muted-foreground">
                  Off (recommended): POS blocks expired medicine. On: expired batches can be sold
                  FEFO like normal stock.
                </p>
              </div>
            </div>

            {error && (
              <p
                role="alert"
                className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
              >
                {error}
              </p>
            )}
            {saved && !error && (
              <p className="rounded-md bg-primary/10 px-3 py-2 text-sm text-primary">
                Settings saved.
              </p>
            )}
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? 'Saving…' : 'Save settings'}
            </Button>
          </form>
        )}
      </section>
    </AppShell>
  );
}
