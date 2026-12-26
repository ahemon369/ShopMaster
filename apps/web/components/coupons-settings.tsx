'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type Coupon, type CouponInput } from '@/lib/api';
import { useLang } from '@/lib/i18n';

const selectClass =
  'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

interface FormState {
  code: string;
  description: string;
  type: 'PERCENT' | 'FIXED';
  value: string;
  minSubtotal: string;
  maxDiscount: string;
  startsAt: string;
  endsAt: string;
  usageLimit: string;
  active: boolean;
}

const emptyForm: FormState = {
  code: '',
  description: '',
  type: 'PERCENT',
  value: '',
  minSubtotal: '',
  maxDiscount: '',
  startsAt: '',
  endsAt: '',
  usageLimit: '',
  active: true,
};

const toDateInput = (iso: string | null) => (iso ? iso.slice(0, 10) : '');

function toForm(c: Coupon): FormState {
  return {
    code: c.code,
    description: c.description ?? '',
    type: c.type,
    value: String(Number(c.value)),
    minSubtotal: c.minSubtotal == null ? '' : String(Number(c.minSubtotal)),
    maxDiscount: c.maxDiscount == null ? '' : String(Number(c.maxDiscount)),
    startsAt: toDateInput(c.startsAt),
    endsAt: toDateInput(c.endsAt),
    usageLimit: c.usageLimit == null ? '' : String(c.usageLimit),
    active: c.active,
  };
}

function toInput(form: FormState): CouponInput {
  const numOrNull = (v: string) => (v.trim() === '' ? null : Number(v));
  return {
    code: form.code.trim().toUpperCase(),
    description: form.description.trim(),
    type: form.type,
    value: Number(form.value),
    minSubtotal: numOrNull(form.minSubtotal),
    maxDiscount: numOrNull(form.maxDiscount),
    startsAt: form.startsAt ? new Date(`${form.startsAt}T00:00:00`).toISOString() : null,
    endsAt: form.endsAt ? new Date(`${form.endsAt}T23:59:59`).toISOString() : null,
    usageLimit: form.usageLimit.trim() === '' ? null : Math.floor(Number(form.usageLimit)),
    active: form.active,
  };
}

/** Coupon management (Settings). Create/edit/delete need
 * tenant.settings.manage on the API; other roles see the API error. */
export function CouponsSettings() {
  const { t } = useLang();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<FormState>(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const coupons = useQuery({ queryKey: ['coupons'], queryFn: api.coupons });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['coupons'] });

  const save = useMutation({
    mutationFn: (input: CouponInput) =>
      editingId ? api.updateCoupon(editingId, input) : api.createCoupon(input),
    onSuccess: async () => {
      setForm(emptyForm);
      setEditingId(null);
      setError(null);
      await invalidate();
    },
    onError: (err) => setError((err as Error).message),
  });
  const toggleActive = useMutation({
    mutationFn: (c: Coupon) => api.updateCoupon(c.id, { active: !c.active }),
    onSuccess: invalidate,
    onError: (err) => setError((err as Error).message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteCoupon(id),
    onSuccess: invalidate,
    onError: (err) => setError((err as Error).message),
  });

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    save.mutate(toInput(form));
  }

  const update = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  return (
    <section className="mt-6 rounded-lg border bg-card p-5">
      <h2 className="text-lg font-semibold">{t('settings.coupons')}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{t('settings.couponsDesc')}</p>

      <form onSubmit={onSubmit} className="mt-5 grid gap-4 sm:grid-cols-3" noValidate>
        <div className="space-y-2">
          <Label htmlFor="coupon-code">{t('settings.couponCode')}</Label>
          <Input
            id="coupon-code"
            value={form.code}
            placeholder="EID10"
            required
            className="uppercase"
            onChange={(e) => update('code', e.target.value.toUpperCase())}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="coupon-type">{t('settings.couponType')}</Label>
          <select
            id="coupon-type"
            className={selectClass}
            value={form.type}
            onChange={(e) => update('type', e.target.value as FormState['type'])}
          >
            <option value="PERCENT">{t('settings.couponPercent')}</option>
            <option value="FIXED">{t('settings.couponFixed')}</option>
          </select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="coupon-value">
            {t('settings.couponValue')} ({form.type === 'PERCENT' ? '%' : '৳'})
          </Label>
          <Input
            id="coupon-value"
            type="number"
            min={0}
            max={form.type === 'PERCENT' ? 100 : undefined}
            step="0.01"
            required
            value={form.value}
            onChange={(e) => update('value', e.target.value)}
          />
        </div>
        <div className="space-y-2 sm:col-span-3">
          <Label htmlFor="coupon-description">{t('settings.couponDescription')}</Label>
          <Input
            id="coupon-description"
            value={form.description}
            placeholder={t('settings.couponOptional')}
            onChange={(e) => update('description', e.target.value)}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="coupon-min">{t('settings.couponMinSubtotal')}</Label>
          <Input
            id="coupon-min"
            type="number"
            min={0}
            step="0.01"
            placeholder={t('settings.couponOptional')}
            value={form.minSubtotal}
            onChange={(e) => update('minSubtotal', e.target.value)}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="coupon-max">{t('settings.couponMaxDiscount')}</Label>
          <Input
            id="coupon-max"
            type="number"
            min={0}
            step="0.01"
            placeholder={t('settings.couponOptional')}
            value={form.maxDiscount}
            onChange={(e) => update('maxDiscount', e.target.value)}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="coupon-limit">{t('settings.couponUsageLimit')}</Label>
          <Input
            id="coupon-limit"
            type="number"
            min={1}
            step="1"
            placeholder={t('settings.couponOptional')}
            value={form.usageLimit}
            onChange={(e) => update('usageLimit', e.target.value)}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="coupon-starts">{t('settings.couponStartsAt')}</Label>
          <Input
            id="coupon-starts"
            type="date"
            value={form.startsAt}
            onChange={(e) => update('startsAt', e.target.value)}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="coupon-ends">{t('settings.couponEndsAt')}</Label>
          <Input
            id="coupon-ends"
            type="date"
            value={form.endsAt}
            onChange={(e) => update('endsAt', e.target.value)}
          />
        </div>
        <label className="flex items-center gap-2 self-end pb-2 text-sm">
          <input
            type="checkbox"
            checked={form.active}
            onChange={(e) => update('active', e.target.checked)}
          />
          {t('settings.couponActive')}
        </label>
        <div className="flex gap-2 sm:col-span-3">
          <Button type="submit" disabled={save.isPending}>
            {editingId ? t('settings.couponSave') : t('settings.couponAdd')}
          </Button>
          {editingId ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setEditingId(null);
                setForm(emptyForm);
              }}
            >
              {t('settings.couponCancel')}
            </Button>
          ) : null}
        </div>
      </form>

      {error && (
        <p
          role="alert"
          className="mt-4 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {error}
        </p>
      )}

      <div className="mt-6">
        {coupons.isLoading ? (
          <p className="text-sm text-muted-foreground">{t('settings.couponLoading')}</p>
        ) : coupons.isError ? (
          <p className="text-sm text-destructive">{(coupons.error as Error).message}</p>
        ) : (coupons.data?.items.length ?? 0) === 0 ? (
          <p className="text-sm text-muted-foreground">{t('settings.couponEmpty')}</p>
        ) : (
          <ul className="divide-y">
            {coupons.data!.items.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
                <span className="font-mono font-semibold">{c.code}</span>
                <span>
                  {c.type === 'PERCENT' ? `${Number(c.value)}%` : `৳${Number(c.value)}`}
                  {c.maxDiscount ? ` (max ৳${Number(c.maxDiscount)})` : ''}
                  {c.minSubtotal ? ` · min ৳${Number(c.minSubtotal)}` : ''}
                </span>
                <span className="text-muted-foreground">
                  {t('settings.couponUsed')}: {c.usedCount}
                  {c.usageLimit != null ? ` / ${c.usageLimit}` : ''}
                  {c.endsAt ? ` · ${t('settings.couponEndsAt')} ${c.endsAt.slice(0, 10)}` : ''}
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-xs ${
                    c.active ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'
                  }`}
                >
                  {c.active ? t('settings.couponActive') : t('settings.couponInactive')}
                </span>
                {c.description ? (
                  <span className="w-full text-muted-foreground">{c.description}</span>
                ) : null}
                <span className="ml-auto flex gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setEditingId(c.id);
                      setForm(toForm(c));
                      setError(null);
                    }}
                  >
                    {t('settings.couponEdit')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={toggleActive.isPending}
                    onClick={() => toggleActive.mutate(c)}
                  >
                    {c.active ? t('settings.couponDeactivate') : t('settings.couponActivate')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate(c.id)}
                  >
                    {t('settings.couponDelete')}
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
