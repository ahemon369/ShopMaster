'use client';

import {
  BUSINESS_CATEGORIES,
  DEFAULT_LOYALTY_CATEGORY_RATES,
  EMI_TENURES,
  LOYALTY_CATEGORY_KEYS,
} from '@shopmaster/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import QRCode from 'react-qr-code';
import { z } from 'zod';
import { AppShell } from '@/components/app-shell';
import { CouponsSettings } from '@/components/coupons-settings';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, validateLogoFile, type BusinessProfile, type EmiBankConfig } from '@/lib/api';
import { useLang } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';

const selectClass =
  'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

const schema = z.object({
  name: z.string().min(2, 'Business name is required'),
  businessTypeCode: z.string().min(1),
  logoUrl: z.string().url('Logo must be a valid URL').optional().or(z.literal('')),
  phone: z
    .string()
    .regex(/^\+?[0-9]{8,15}$/, 'Phone must be 8-15 digits')
    .optional()
    .or(z.literal('')),
  email: z.string().email('Enter a valid email').optional().or(z.literal('')),
  currency: z.enum(['BDT', 'QAR']),
  crNo: z.string().max(60),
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
  loyaltyCategoryRates: z.record(z.string(), z.coerce.number().min(0).max(1000)),
  loyaltyPointValuePoisha: z.coerce.number().int().min(1).max(100000),
  dailySummaryEmail: z.boolean(),
  autoGenerateRent: z.boolean(),
  lateFeePercent: z.coerce.number().min(0).max(100),
  lateFeeFlatAmount: z.coerce.number().min(0).max(100000000),
  lateFeeGraceDays: z.coerce.number().int().min(0).max(90),
  emiEnabled: z.boolean(),
  emiMinAmount: z.coerce.number().min(0).max(100000000),
  emiBanks: z.array(
    z.object({
      name: z.string().min(1).max(80),
      tenures: z.array(z.number()).min(1),
      annualRatePercent: z.coerce.number().min(0).max(100),
      processingFeePercent: z.coerce.number().min(0).max(100),
      merchantDiscountPercent: z.coerce.number().min(0).max(100),
    }),
  ),
  catalogEnabled: z.boolean(),
  catalogSlug: z
    .string()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug: lowercase letters/digits/hyphens')
    .min(3)
    .max(60),
  features: z.record(z.string(), z.boolean()),
});

const FEATURE_LABELS: Record<string, string> = {
  'pharmacy.batchExpiry': 'settings.featurePharmacy',
  'clothing.variants': 'settings.featureClothing',
  'grocery.weightUnits': 'settings.featureGrocery',
  'restaurant.tables': 'settings.featureRestaurantTables',
  'restaurant.kitchen': 'settings.featureRestaurantKitchen',
  'electronics.serialWarranty': 'settings.featureElectronics',
};

type FormState = z.infer<typeof schema>;

function toForm(profile: BusinessProfile): FormState {
  return {
    name: profile.name,
    businessTypeCode: profile.businessType?.code ?? 'OTHER',
    logoUrl: profile.logoUrl ?? '',
    phone: profile.phone ?? '',
    email: profile.email ?? '',
    currency: profile.settings.currency === 'QAR' ? 'QAR' : 'BDT',
    crNo: profile.settings.crNo ?? '',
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
    loyaltyCategoryRates: {
      ...DEFAULT_LOYALTY_CATEGORY_RATES,
      ...(profile.settings.loyaltyCategoryRates ?? {}),
    },
    loyaltyPointValuePoisha: profile.settings.loyaltyPointValuePoisha ?? 100,
    dailySummaryEmail: profile.settings.dailySummaryEmail ?? true,
    autoGenerateRent: profile.settings.autoGenerateRent ?? true,
    lateFeePercent: profile.settings.lateFeePercent ?? 0,
    lateFeeFlatAmount: profile.settings.lateFeeFlatAmount ?? 0,
    lateFeeGraceDays: profile.settings.lateFeeGraceDays ?? 5,
    emiEnabled: profile.settings.emiEnabled ?? true,
    emiMinAmount: profile.settings.emiMinAmount ?? 5000,
    emiBanks: (profile.settings.emiBanks ?? []).map((b) => ({ ...b, tenures: [...b.tenures] })),
    catalogEnabled: profile.catalogEnabled ?? true,
    catalogSlug: profile.catalogSlug ?? profile.slug,
    features: { ...(profile.features ?? {}) },
  };
}

/** Business profile + settings (Phase 5). Saving requires
 * tenant.settings.manage on the API; other roles see the API error. */
export default function SettingsPage() {
  const { t } = useLang();
  const ready = useProtected();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<FormState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [summaryMsg, setSummaryMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [logoMsg, setLogoMsg] = useState<string | null>(null);
  const [logoError, setLogoError] = useState<string | null>(null);

  const sendTestSummary = useMutation({
    mutationFn: api.sendDailySummaryTest,
    onSuccess: (result) => {
      setSummaryMsg(
        result.status === 'sent'
          ? t('settings.testSummarySent')
          : result.status === 'not_configured'
            ? t('settings.testSummaryNotConfigured')
            : result.status === 'skipped_no_owner'
              ? t('settings.testSummaryNoOwner')
              : t('settings.testSummaryFailed'),
      );
    },
    onError: (err) => setSummaryMsg((err as Error).message),
  });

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
        catalogSlug: input.catalogSlug,
        catalogEnabled: input.catalogEnabled,
        addressLine: input.addressLine,
        city: input.city,
        district: input.district,
        settings: {
          currency: input.currency,
          crNo: input.crNo.trim(),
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
          loyaltyCategoryRates: input.loyaltyCategoryRates,
          loyaltyPointValuePoisha: input.loyaltyPointValuePoisha,
          dailySummaryEmail: input.dailySummaryEmail,
          autoGenerateRent: input.autoGenerateRent,
          lateFeePercent: input.lateFeePercent,
          lateFeeFlatAmount: input.lateFeeFlatAmount,
          lateFeeGraceDays: input.lateFeeGraceDays,
          emiEnabled: input.emiEnabled,
          emiMinAmount: input.emiMinAmount,
          emiBanks: input.emiBanks,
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

  const isHomeRent = form?.businessTypeCode === 'HOME_RENT';
  const update = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));

  async function onPickLogo(file: File | undefined) {
    if (!file) return;
    setLogoMsg(null);
    const invalid = validateLogoFile(file);
    if (invalid) {
      setLogoError(invalid);
      return;
    }
    setUploadingLogo(true);
    setLogoError(null);
    try {
      // Direct-to-R2 presigned upload (business-logo purpose); the returned
      // public URL fills the field — Save settings persists it.
      update('logoUrl', await api.uploadBusinessLogo(file));
      setSaved(false);
      setLogoMsg(t('settings.logoUploaded'));
    } catch (err) {
      // Includes 503 STORAGE_NOT_CONFIGURED — URL paste keeps working.
      setLogoError(err instanceof Error ? err.message : t('settings.logoUploadFailed'));
    } finally {
      setUploadingLogo(false);
    }
  }

  return (
    <AppShell>
      <section className="mx-auto w-full max-w-5xl rounded-lg border bg-card p-5">
        <h1 className="text-lg font-semibold">{t('settings.title')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('settings.subtitle')}</p>

        {!form ? (
          <p className="mt-6 text-sm text-muted-foreground">
            {profile.isError ? (profile.error as Error).message : t('settings.loading')}
          </p>
        ) : (
          <form onSubmit={onSubmit} className="mt-6 space-y-6" noValidate>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="name">{t('settings.businessName')}</Label>
                <Input
                  id="name"
                  value={form.name}
                  onChange={(e) => update('name', e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="category">{t('common.category')}</Label>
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
                <Label htmlFor="logoUrl">{t('settings.logoUrl')}</Label>
                <div className="flex items-center gap-2">
                  {form.logoUrl?.trim() && (
                    <img
                      src={form.logoUrl.trim()}
                      alt={t('settings.logoPreview')}
                      className="h-10 w-10 shrink-0 rounded-md border object-contain"
                    />
                  )}
                  <Input
                    id="logoUrl"
                    type="url"
                    placeholder="https://example.com/logo.png"
                    value={form.logoUrl}
                    onChange={(e) => update('logoUrl', e.target.value)}
                  />
                  <label className="inline-flex h-10 shrink-0 cursor-pointer items-center rounded-md border border-input bg-background px-3 text-sm hover:bg-accent">
                    {uploadingLogo ? t('settings.logoUploading') : t('settings.logoUpload')}
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="hidden"
                      disabled={uploadingLogo}
                      onChange={(e) => {
                        void onPickLogo(e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                  </label>
                </div>
                <p className="text-xs text-muted-foreground">{t('settings.logoHint')}</p>
                {logoMsg && <p className="text-sm text-primary">{logoMsg}</p>}
                {logoError && <p className="text-sm text-destructive">{logoError}</p>}
              </div>
              <div className="space-y-2">
                <Label htmlFor="phone">{t('common.phone')}</Label>
                <Input
                  id="phone"
                  value={form.phone}
                  onChange={(e) => update('phone', e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="email">{t('settings.businessEmail')}</Label>
                <Input
                  id="email"
                  type="email"
                  value={form.email}
                  onChange={(e) => update('email', e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="crNo">{t('settings.crNo')}</Label>
                <Input
                  id="crNo"
                  value={form.crNo}
                  onChange={(e) => update('crNo', e.target.value)}
                />
                <p className="text-sm text-muted-foreground">{t('settings.crNoHint')}</p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="addressLine">{t('common.address')}</Label>
                <Input
                  id="addressLine"
                  value={form.addressLine}
                  onChange={(e) => update('addressLine', e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="city">{t('common.city')}</Label>
                <Input
                  id="city"
                  value={form.city}
                  onChange={(e) => update('city', e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="district">{t('settings.district')}</Label>
                <Input
                  id="district"
                  value={form.district}
                  onChange={(e) => update('district', e.target.value)}
                />
              </div>
            </div>

            <div className="grid gap-4 border-t pt-6 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="invoicePrefix">{t('settings.invoicePrefix')}</Label>
                <Input
                  id="invoicePrefix"
                  value={form.invoicePrefix}
                  onChange={(e) => update('invoicePrefix', e.target.value)}
                />
              </div>
              <div className={`space-y-2${isHomeRent ? ' hidden' : ''}`}>
                <Label htmlFor="purchasePrefix">{t('settings.purchasePrefix')}</Label>
                <Input
                  id="purchasePrefix"
                  value={form.purchasePrefix}
                  onChange={(e) => update('purchasePrefix', e.target.value)}
                />
              </div>
              <div className={`space-y-2${isHomeRent ? ' hidden' : ''}`}>
                <Label htmlFor="taxRatePercent">{t('settings.taxRate')}</Label>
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
                <Label htmlFor="timezone">{t('settings.timezone')}</Label>
                <select
                  id="timezone"
                  className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                  value={form.timezone === 'Asia/Qatar' ? 'Asia/Qatar' : 'Asia/Dhaka'}
                  onChange={(e) => update('timezone', e.target.value)}
                >
                  <option value="Asia/Dhaka">Asia/Dhaka (Bangladesh)</option>
                  <option value="Asia/Qatar">Asia/Qatar (Qatar)</option>
                </select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="receiptFooter">{t('settings.receiptFooter')}</Label>
                <Input
                  id="receiptFooter"
                  placeholder={t('settings.receiptFooterPh')}
                  value={form.receiptFooter}
                  onChange={(e) => update('receiptFooter', e.target.value)}
                />
              </div>
              <label className={`flex items-center gap-2 text-sm${isHomeRent ? ' hidden' : ''}`}>
                <input
                  type="checkbox"
                  checked={form.lowStockAlerts}
                  onChange={(e) => update('lowStockAlerts', e.target.checked)}
                />
                {t('settings.lowStockAlerts')}
              </label>
              <div className={`rounded-lg border p-3 sm:col-span-2${isHomeRent ? ' hidden' : ''}`}>
                <label className="flex items-center gap-2 text-sm font-medium">
                  <input
                    type="checkbox"
                    checked={form.loyaltyEnabled}
                    onChange={(e) => update('loyaltyEnabled', e.target.checked)}
                  />
                  {t('pos.loyalty')}
                </label>
                <p className="mt-1 pl-6 text-sm text-muted-foreground">
                  {t('settings.loyaltyDesc')}
                </p>
                <p className="mt-3 pl-6 text-sm font-medium">{t('settings.loyaltyRatesTitle')}</p>
                <div className="mt-2 grid gap-3 pl-6 sm:grid-cols-2">
                  {LOYALTY_CATEGORY_KEYS.map((key) => (
                    <div className="space-y-2" key={key}>
                      <Label htmlFor={`loyalty-rate-${key}`}>
                        {t(`settings.loyaltyRate${key[0]!.toUpperCase()}${key.slice(1)}` as never)}
                      </Label>
                      <Input
                        id={`loyalty-rate-${key}`}
                        type="number"
                        min={0}
                        max={1000}
                        step="0.5"
                        value={form.loyaltyCategoryRates[key] ?? 0}
                        disabled={!form.loyaltyEnabled}
                        onChange={(e) =>
                          update('loyaltyCategoryRates', {
                            ...form.loyaltyCategoryRates,
                            [key]: Number(e.target.value),
                          })
                        }
                      />
                    </div>
                  ))}
                  <div className="space-y-2">
                    <Label htmlFor="loyaltyPointValuePoisha">{t('settings.pointValue')}</Label>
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
              <div className="rounded-lg border p-3 sm:col-span-2">
                <label className="flex items-center gap-2 text-sm font-medium">
                  <input
                    type="checkbox"
                    checked={form.dailySummaryEmail}
                    onChange={(e) => update('dailySummaryEmail', e.target.checked)}
                  />
                  {t('settings.dailySummaryEmail')}
                </label>
                <p className="mt-1 pl-6 text-sm text-muted-foreground">
                  {t('settings.dailySummaryEmailDesc').replace('(Asia/Dhaka)', `(${form.timezone})`)}
                </p>
                <label className="mt-3 flex items-center gap-2 text-sm font-medium">
                  <input
                    type="checkbox"
                    checked={form.autoGenerateRent}
                    onChange={(e) => update('autoGenerateRent', e.target.checked)}
                  />
                  {t('settings.autoGenerateRent')}
                </label>
                <p className="mt-1 pl-6 text-sm text-muted-foreground">
                  {t('settings.autoGenerateRentDesc')}
                </p>
                <p className="mt-3 pl-6 text-sm font-medium">{t('settings.lateFee')}</p>
                <p className="mt-1 pl-6 text-sm text-muted-foreground">
                  {t('settings.lateFeeDesc')}
                </p>
                <div className="mt-2 grid gap-3 pl-6 sm:grid-cols-3">
                  <div>
                    <Label htmlFor="lateFeePercent">{t('settings.lateFeePercent')}</Label>
                    <Input
                      id="lateFeePercent"
                      type="number"
                      min={0}
                      max={100}
                      step="0.01"
                      value={form.lateFeePercent}
                      onChange={(e) => update('lateFeePercent', Number(e.target.value))}
                    />
                  </div>
                  <div>
                    <Label htmlFor="lateFeeFlatAmount">{t('settings.lateFeeFlat')}</Label>
                    <Input
                      id="lateFeeFlatAmount"
                      type="number"
                      min={0}
                      step="0.01"
                      value={form.lateFeeFlatAmount}
                      onChange={(e) => update('lateFeeFlatAmount', Number(e.target.value))}
                    />
                  </div>
                  <div>
                    <Label htmlFor="lateFeeGraceDays">{t('settings.lateFeeGrace')}</Label>
                    <Input
                      id="lateFeeGraceDays"
                      type="number"
                      min={0}
                      max={90}
                      value={form.lateFeeGraceDays}
                      onChange={(e) => update('lateFeeGraceDays', Number(e.target.value))}
                    />
                  </div>
                </div>
                <div className="mt-3 flex items-center gap-3 pl-6">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={sendTestSummary.isPending}
                    onClick={() => {
                      setSummaryMsg(null);
                      sendTestSummary.mutate();
                    }}
                  >
                    {sendTestSummary.isPending
                      ? t('settings.sendingTestSummary')
                      : t('settings.sendTestSummary')}
                  </Button>
                  {summaryMsg && <p className="text-sm text-muted-foreground">{summaryMsg}</p>}
                </div>
              </div>
              <div
                className={`rounded-lg border p-3 sm:col-span-2 ${isHomeRent ? 'hidden' : ''} ${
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
                  {t('settings.allowNegativeStock')}
                </label>
                <p className="mt-1 pl-6 text-sm text-muted-foreground">
                  {t('settings.allowNegativeStockDesc')}
                </p>
                {form.allowNegativeStock && (
                  <p className="mt-1 pl-6 text-sm font-medium text-amber-700 dark:text-amber-400">
                    {t('settings.oversellingWarning')}
                  </p>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="cashOpeningBalance">{form.currency === 'QAR' ? t('settings.cashOpeningBalance').replace(/\(৳\)/g, '(QAR)').replace(/৳/g, 'QAR') : t('settings.cashOpeningBalance')}</Label>
                <Input
                  id="cashOpeningBalance"
                  type="number"
                  min={0}
                  step="0.01"
                  value={form.cashOpeningBalance}
                  onChange={(e) => update('cashOpeningBalance', Number(e.target.value))}
                />
                <p className="text-sm text-muted-foreground">{t('settings.cashOpeningDesc')}</p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="currency">{t('settings.currency')}</Label>
                <select
                  id="currency"
                  className={selectClass}
                  value={form.currency}
                  onChange={(e) => update('currency', e.target.value as 'BDT' | 'QAR')}
                >
                  <option value="BDT">{t('settings.currencyBdt')}</option>
                  <option value="QAR">{t('settings.currencyQar')}</option>
                </select>
                <p className="text-sm text-muted-foreground">{t('settings.currencyHint')}</p>
              </div>
            </div>

            <div className={`space-y-3 border-t pt-6${isHomeRent ? ' hidden' : ''}`}>
              <h2 className="font-medium">{t('catalog.title')}</h2>
              <p className="text-sm text-muted-foreground">{t('catalog.subtitle')}</p>
              <label className="flex items-center gap-2 text-sm font-medium">
                <input
                  type="checkbox"
                  checked={form.catalogEnabled}
                  onChange={(e) => update('catalogEnabled', e.target.checked)}
                />
                {t('catalog.enabled')}
              </label>
              <div className="grid items-start gap-4 sm:grid-cols-[1fr_auto]">
                <div className="space-y-2">
                  <Label htmlFor="catalogSlug">{t('catalog.slug')}</Label>
                  <Input
                    id="catalogSlug"
                    value={form.catalogSlug}
                    onChange={(e) =>
                      update('catalogSlug', e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))
                    }
                  />
                  <p className="text-sm text-muted-foreground">{t('catalog.slugHint')}</p>
                  <p className="break-all text-sm">
                    {typeof window !== 'undefined'
                      ? `${window.location.origin}/shop/${form.catalogSlug}`
                      : `/shop/${form.catalogSlug}`}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={async () => {
                        await navigator.clipboard.writeText(
                          `${window.location.origin}/shop/${form.catalogSlug}`,
                        );
                        setCopied(true);
                      }}
                    >
                      {copied ? t('catalog.copied') : t('catalog.copyLink')}
                    </Button>
                    <Button type="button" variant="outline" size="sm" asChild>
                      <a href={`/shop/${form.catalogSlug}`} target="_blank" rel="noreferrer">
                        {t('catalog.open')}
                      </a>
                    </Button>
                  </div>
                </div>
                <div className="rounded-lg border bg-white p-2">
                  <QRCode
                    value={
                      typeof window !== 'undefined'
                        ? `${window.location.origin}/shop/${form.catalogSlug}`
                        : `/shop/${form.catalogSlug}`
                    }
                    size={112}
                  />
                </div>
              </div>
            </div>

            <div className={`space-y-3 border-t pt-6${isHomeRent ? ' hidden' : ''}`}>
              <h2 className="font-medium">{t('settings.emi')}</h2>
              <p className="text-sm text-muted-foreground">{t('settings.emiHint')}</p>
              <label className="flex items-center gap-2 text-sm font-medium">
                <input
                  type="checkbox"
                  checked={form.emiEnabled}
                  onChange={(e) => update('emiEnabled', e.target.checked)}
                />
                {t('settings.emiEnabled')}
              </label>
              <div className="max-w-xs space-y-2">
                <Label htmlFor="emiMinAmount">{t('settings.emiMinAmount')}</Label>
                <Input
                  id="emiMinAmount"
                  type="number"
                  min={0}
                  step="0.01"
                  value={form.emiMinAmount}
                  onChange={(e) => update('emiMinAmount', Number(e.target.value))}
                />
              </div>
              {form.emiBanks.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('settings.emiNoBanks')}</p>
              ) : null}
              {form.emiBanks.map((bank, index) => {
                const patchBank = (patch: Partial<EmiBankConfig>) =>
                  update(
                    'emiBanks',
                    form.emiBanks.map((b, i) => (i === index ? { ...b, ...patch } : b)),
                  );
                return (
                  <div key={index} className="space-y-3 rounded-lg border p-3">
                    <div className="flex flex-wrap items-end gap-2">
                      <div className="min-w-0 flex-1 basis-48 space-y-1">
                        <Label>{t('settings.emiBankName')}</Label>
                        <Input
                          value={bank.name}
                          onChange={(e) => patchBank({ name: e.target.value })}
                        />
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          update(
                            'emiBanks',
                            form.emiBanks.filter((_, i) => i !== index),
                          )
                        }
                      >
                        {t('settings.emiRemoveBank')}
                      </Button>
                    </div>
                    <div className="space-y-1">
                      <Label>{t('settings.emiTenures')}</Label>
                      <div className="flex flex-wrap gap-3">
                        {EMI_TENURES.map((tenure) => (
                          <label key={tenure} className="flex items-center gap-1 text-sm">
                            <input
                              type="checkbox"
                              checked={bank.tenures.includes(tenure)}
                              onChange={(e) =>
                                patchBank({
                                  tenures: e.target.checked
                                    ? [...bank.tenures, tenure].sort((a, b) => a - b)
                                    : bank.tenures.filter((x) => x !== tenure),
                                })
                              }
                            />
                            {tenure}
                          </label>
                        ))}
                      </div>
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      <div className="space-y-1">
                        <Label>{t('settings.emiRate')}</Label>
                        <Input
                          type="number"
                          min={0}
                          max={100}
                          step="0.01"
                          value={bank.annualRatePercent}
                          onChange={(e) => patchBank({ annualRatePercent: Number(e.target.value) })}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label>{t('settings.emiFee')}</Label>
                        <Input
                          type="number"
                          min={0}
                          max={100}
                          step="0.01"
                          value={bank.processingFeePercent}
                          onChange={(e) =>
                            patchBank({ processingFeePercent: Number(e.target.value) })
                          }
                        />
                      </div>
                      <div className="space-y-1">
                        <Label>{t('settings.emiMdr')}</Label>
                        <Input
                          type="number"
                          min={0}
                          max={100}
                          step="0.01"
                          value={bank.merchantDiscountPercent}
                          onChange={(e) =>
                            patchBank({ merchantDiscountPercent: Number(e.target.value) })
                          }
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  update('emiBanks', [
                    ...form.emiBanks,
                    {
                      name: '',
                      tenures: [3, 6, 12],
                      annualRatePercent: 0,
                      processingFeePercent: 0,
                      merchantDiscountPercent: 0,
                    },
                  ])
                }
              >
                {t('settings.emiAddBank')}
              </Button>
            </div>

            <div className={`space-y-3 border-t pt-6${isHomeRent ? ' hidden' : ''}`}>
              <h2 className="font-medium">{t('settings.specializedModules')}</h2>
              <p className="text-sm text-muted-foreground">{t('settings.specializedDesc')}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {Object.entries(FEATURE_LABELS).map(([key, label]) => (
                  <label
                    key={key}
                    className="flex items-center gap-2 rounded-lg border p-3 text-sm"
                  >
                    <input
                      type="checkbox"
                      checked={Boolean(form.features[key])}
                      onChange={(e) =>
                        update('features', { ...form.features, [key]: e.target.checked })
                      }
                    />
                    {t(label as never)}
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
                  {t('settings.allowExpiredSale')}
                </label>
                <p className="mt-1 pl-6 text-sm text-muted-foreground">
                  {t('settings.allowExpiredSaleDesc')}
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
                {t('settings.saved')}
              </p>
            )}
            <div className="sticky bottom-0 z-10 -mx-5 flex items-center justify-end gap-3 border-t bg-card/95 px-5 py-3 backdrop-blur">
              <Button type="submit" disabled={save.isPending}>
                {save.isPending ? t('settings.saving') : t('settings.save')}
              </Button>
            </div>
          </form>
        )}
      </section>
      {form && !isHomeRent ? (
        <div className="mx-auto w-full max-w-5xl">
          <CouponsSettings />
        </div>
      ) : null}
    </AppShell>
  );
}
