'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageCircle, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type FacebookOrderResult, type OrderRequest } from '@/lib/api';
import { formatMoney } from '@/lib/billing-format';
import { formatDhakaDateTime } from '@/lib/datetime';
import { useLang, type I18nKey } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { whatsAppLink } from '@/lib/whatsapp';
import { useSessionStore } from '@/stores/session';

const selectClass =
  'flex h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-base sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

interface Line {
  name: string;
  quantity: string;
  unitPrice: string;
  productId: string; // '' = custom line
  matches: { productId: string; name: string; salePrice: string; score: number }[];
}

const emptyLine = (): Line => ({
  name: '',
  quantity: '1',
  unitPrice: '',
  productId: '',
  matches: [],
});

export default function FacebookOrdersPage() {
  const ready = useProtected();
  const { t } = useLang();
  const queryClient = useQueryClient();
  const shellBranchId = useSessionStore((s) => s.branchId);

  const [rawText, setRawText] = useState('');
  const [source, setSource] = useState<'FACEBOOK' | 'MANUAL'>('FACEBOOK');
  const [branchId, setBranchId] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerAddress, setCustomerAddress] = useState('');
  const [lines, setLines] = useState<Line[]>([emptyLine()]);
  const [mode, setMode] = useState<'ORDER_REQUEST' | 'QUOTATION' | 'INVOICE'>('INVOICE');
  const [withDelivery, setWithDelivery] = useState(true);
  const [deliveryCharge, setDeliveryCharge] = useState('60');
  const [advance, setAdvance] = useState('');
  const [advanceMethod, setAdvanceMethod] = useState('BKASH');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const branches = useQuery({
    queryKey: ['branches'],
    queryFn: () => api.branches(),
    enabled: ready,
  });
  useEffect(() => {
    if (!branchId && branches.data?.length) {
      const preferred =
        branches.data.find((b) => b.id === shellBranchId) ??
        branches.data.find((b) => b.isMain) ??
        branches.data[0];
      if (preferred) setBranchId(preferred.id);
    }
  }, [branches.data, branchId, shellBranchId]);

  const history = useQuery({
    queryKey: ['facebook-orders'],
    queryFn: () => api.facebookOrders(),
    enabled: ready,
  });

  const parse = useMutation({
    mutationFn: () => api.parseFacebookOrder(rawText),
    onSuccess: (parsed) => {
      setError(null);
      setSource('FACEBOOK');
      if (parsed.customerName) setCustomerName(parsed.customerName);
      if (parsed.customerPhone) setCustomerPhone(parsed.customerPhone);
      if (parsed.address) setCustomerAddress(parsed.address);
      if (parsed.deliveryChargeHint != null) setDeliveryCharge(String(parsed.deliveryChargeHint));
      setLines(
        parsed.items.length
          ? parsed.items.map((item) => {
              const suggested = item.matches.find((m) => m.productId === item.suggestedProductId);
              return {
                name: suggested ? suggested.name : item.name,
                quantity: String(item.quantity),
                unitPrice: suggested
                  ? suggested.salePrice
                  : item.unitPriceHint != null
                    ? String(item.unitPriceHint)
                    : '',
                productId: item.suggestedProductId ?? '',
                matches: item.matches,
              };
            })
          : [emptyLine()],
      );
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'Parse failed'),
  });

  const describeResult = (result: FacebookOrderResult) => {
    if (result.sale)
      return `${t('fb.createdInvoice')}: ${result.sale.invoiceNo} · ${t('fb.total')} ${formatMoney(result.sale.totalAmount)}`;
    if (result.quotation)
      return `${t('fb.createdQuotation')}: ${result.quotation.number} · ${t('fb.total')} ${formatMoney(result.quotation.totalAmount)}`;
    return `${t('fb.createdRequest')}: ${result.order.number}`;
  };

  const create = useMutation({
    mutationFn: () =>
      api.createFacebookOrder({
        branchId,
        source,
        rawText: rawText.trim() || undefined,
        customerName: customerName.trim(),
        customerPhone: customerPhone.trim(),
        customerAddress: customerAddress.trim() || undefined,
        mode,
        items: lines
          .filter((l) => l.name.trim())
          .map((l) => ({
            productId: l.productId || undefined,
            name: l.name.trim(),
            quantity: Math.max(1, Number(l.quantity) || 1),
            unitPrice: l.productId ? undefined : Number(l.unitPrice) || undefined,
          })),
        delivery: withDelivery ? { charge: Number(deliveryCharge) || 0 } : undefined,
        advance:
          mode === 'INVOICE' && Number(advance) > 0
            ? { amount: Number(advance), method: advanceMethod }
            : undefined,
      }),
    onSuccess: (result) => {
      setError(null);
      setNotice(describeResult(result));
      setRawText('');
      setLines([emptyLine()]);
      queryClient.invalidateQueries({ queryKey: ['facebook-orders'] });
      queryClient.invalidateQueries({ queryKey: ['order-requests'] });
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'Failed'),
  });

  const convert = useMutation({
    mutationFn: ({ id, nextMode }: { id: string; nextMode: 'QUOTATION' | 'INVOICE' }) =>
      api.convertFacebookOrder(id, {
        branchId,
        mode: nextMode,
        delivery: withDelivery ? { charge: Number(deliveryCharge) || 0 } : undefined,
      }),
    onSuccess: (result) => {
      setError(null);
      setNotice(describeResult(result));
      queryClient.invalidateQueries({ queryKey: ['facebook-orders'] });
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'Failed'),
  });

  const total =
    lines.reduce((sum, l) => sum + (Number(l.quantity) || 0) * (Number(l.unitPrice) || 0), 0) +
    (withDelivery ? Number(deliveryCharge) || 0 : 0);

  const updateLine = (index: number, patch: Partial<Line>) =>
    setLines((prev) => prev.map((l, i) => (i === index ? { ...l, ...patch } : l)));

  const canConfirm =
    branchId &&
    customerName.trim() &&
    customerPhone.trim() &&
    lines.some((l) => l.name.trim()) &&
    (!withDelivery || customerAddress.trim());

  return (
    <AppShell>
      <section className="rounded-lg border bg-card p-5">
        <h1 className="text-lg font-semibold">{t('fb.title')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('fb.subtitle')}</p>
        {notice && (
          <p className="mt-3 rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
            {notice}
          </p>
        )}
        {error && (
          <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">
            {error}
          </p>
        )}

        <div className="mt-4">
          <Label htmlFor="fb-raw">{t('fb.pasteLabel')}</Label>
          <textarea
            id="fb-raw"
            className="mt-1 min-h-32 w-full rounded-md border border-input bg-background px-3 py-2 text-base sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            placeholder={t('fb.pastePlaceholder')}
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
          />
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={!rawText.trim() || parse.isPending}
              onClick={() => parse.mutate()}
            >
              {t('fb.parse')}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setSource('MANUAL');
                setRawText('');
                setLines([emptyLine()]);
              }}
            >
              {t('fb.manual')}
            </Button>
          </div>
        </div>

        <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <Label htmlFor="fb-name">{t('fb.customerName')}</Label>
            <Input
              id="fb-name"
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="fb-phone">{t('fb.customerPhone')}</Label>
            <Input
              id="fb-phone"
              inputMode="tel"
              value={customerPhone}
              onChange={(e) => setCustomerPhone(e.target.value)}
            />
          </div>
          <div className="sm:col-span-2">
            <Label htmlFor="fb-address">{t('fb.customerAddress')}</Label>
            <Input
              id="fb-address"
              value={customerAddress}
              onChange={(e) => setCustomerAddress(e.target.value)}
            />
          </div>
        </div>

        <h2 className="mt-5 text-sm font-semibold">{t('fb.items')}</h2>
        <div className="mt-2 space-y-3">
          {lines.map((line, index) => (
            <div key={index} className="rounded-md border p-3">
              <div className="grid gap-2 sm:grid-cols-[1fr_90px_130px_auto]">
                <Input
                  aria-label={t('fb.productName')}
                  placeholder={t('fb.productName')}
                  value={line.name}
                  onChange={(e) => updateLine(index, { name: e.target.value })}
                />
                <Input
                  aria-label={t('fb.qty')}
                  inputMode="numeric"
                  value={line.quantity}
                  onChange={(e) => updateLine(index, { quantity: e.target.value })}
                />
                <Input
                  aria-label={t('fb.unitPrice')}
                  inputMode="decimal"
                  placeholder={t('fb.unitPrice')}
                  value={line.unitPrice}
                  disabled={Boolean(line.productId)}
                  onChange={(e) => updateLine(index, { unitPrice: e.target.value })}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t('fb.remove')}
                  onClick={() => setLines((prev) => prev.filter((_, i) => i !== index))}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <select
                  className={`${selectClass} sm:w-72`}
                  value={line.productId}
                  onChange={(e) => {
                    const match = line.matches.find((m) => m.productId === e.target.value);
                    updateLine(index, {
                      productId: e.target.value,
                      ...(match ? { name: match.name, unitPrice: match.salePrice } : {}),
                    });
                  }}
                >
                  <option value="">{t('fb.custom')}</option>
                  {line.matches.map((m) => (
                    <option key={m.productId} value={m.productId}>
                      {m.name} — {formatMoney(m.salePrice)} ({m.score}%)
                    </option>
                  ))}
                </select>
                <span className="text-xs text-muted-foreground">
                  {line.productId ? t('fb.matched') : t('fb.noMatch')}
                </span>
              </div>
            </div>
          ))}
        </div>
        <Button
          type="button"
          variant="outline"
          className="mt-2"
          onClick={() => setLines((prev) => [...prev, emptyLine()])}
        >
          <Plus className="mr-1 h-4 w-4" /> {t('fb.addItem')}
        </Button>

        <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <Label htmlFor="fb-branch">{t('fb.branch')}</Label>
            <select
              id="fb-branch"
              className={selectClass}
              value={branchId}
              onChange={(e) => setBranchId(e.target.value)}
            >
              {(branches.data ?? []).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="fb-mode">{t('fb.mode')}</Label>
            <select
              id="fb-mode"
              className={selectClass}
              value={mode}
              onChange={(e) => setMode(e.target.value as typeof mode)}
            >
              <option value="INVOICE">{t('fb.mode.INVOICE')}</option>
              <option value="QUOTATION">{t('fb.mode.QUOTATION')}</option>
              <option value="ORDER_REQUEST">{t('fb.mode.ORDER_REQUEST')}</option>
            </select>
          </div>
          <div>
            <Label htmlFor="fb-charge">{t('fb.deliveryCharge')}</Label>
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                className="h-5 w-5 shrink-0"
                checked={withDelivery}
                onChange={(e) => setWithDelivery(e.target.checked)}
                aria-label={t('fb.withDelivery')}
              />
              <Input
                id="fb-charge"
                inputMode="decimal"
                disabled={!withDelivery}
                value={deliveryCharge}
                onChange={(e) => setDeliveryCharge(e.target.value)}
              />
            </div>
          </div>
          {mode === 'INVOICE' && (
            <div>
              <Label htmlFor="fb-advance">{t('fb.advance')}</Label>
              <div className="flex gap-2">
                <Input
                  id="fb-advance"
                  inputMode="decimal"
                  value={advance}
                  onChange={(e) => setAdvance(e.target.value)}
                />
                <select
                  className={selectClass}
                  aria-label={t('fb.advanceMethod')}
                  value={advanceMethod}
                  onChange={(e) => setAdvanceMethod(e.target.value)}
                >
                  {['BKASH', 'NAGAD', 'ROCKET', 'CASH', 'CARD', 'BANK'].map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-3">
          <Button
            type="button"
            disabled={!canConfirm || create.isPending}
            onClick={() => create.mutate()}
          >
            {t('fb.confirm')}
          </Button>
          <span className="text-sm font-medium">
            {t('fb.total')}: {formatMoney(total)}
          </span>
        </div>
      </section>

      <section className="mt-5 rounded-lg border bg-card p-5">
        <h2 className="text-base font-semibold">{t('fb.history')}</h2>
        {!history.data?.items.length ? (
          <p className="mt-2 text-sm text-muted-foreground">{t('fb.empty')}</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="py-2 pr-3 font-medium">#</th>
                  <th className="py-2 pr-3 font-medium">{t('fb.customerName')}</th>
                  <th className="py-2 pr-3 font-medium">{t('fb.items')}</th>
                  <th className="py-2 pr-3 font-medium">{t('fb.total')}</th>
                  <th className="py-2 pr-3 font-medium">Status</th>
                  <th className="py-2 font-medium" />
                </tr>
              </thead>
              <tbody>
                {history.data.items.map((order: OrderRequest) => {
                  const wa = whatsAppLink(
                    order.customerPhone,
                    `Hello ${order.customerName}, your order ${order.number}`,
                  );
                  return (
                    <tr key={order.id} className="border-b align-top">
                      <td className="py-2 pr-3">
                        {order.number}
                        <div className="text-xs text-muted-foreground">
                          {t(`fb.source.${order.source ?? 'FACEBOOK'}` as I18nKey)} ·{' '}
                          {formatDhakaDateTime(order.createdAt)}
                        </div>
                      </td>
                      <td className="py-2 pr-3">
                        {order.customerName}
                        <div className="text-xs text-muted-foreground">{order.customerPhone}</div>
                        {order.customerAddress && (
                          <div className="text-xs text-muted-foreground">
                            {order.customerAddress}
                          </div>
                        )}
                      </td>
                      <td className="py-2 pr-3">
                        {order.items.map((i) => (
                          <div key={i.id}>
                            {i.productName} × {i.quantity}
                            {i.custom && (
                              <span className="ml-1 rounded bg-amber-100 px-1 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-200">
                                {t('fb.custom')}
                              </span>
                            )}
                          </div>
                        ))}
                      </td>
                      <td className="py-2 pr-3">{formatMoney(order.totalAmount)}</td>
                      <td className="py-2 pr-3">
                        {t(`orderRequests.status.${order.status}` as I18nKey)}
                      </td>
                      <td className="py-2">
                        <div className="flex flex-wrap gap-1">
                          {wa && (
                            <Button asChild variant="ghost" size="sm">
                              <a href={wa} target="_blank" rel="noreferrer">
                                <MessageCircle className="h-4 w-4" />
                              </a>
                            </Button>
                          )}
                          {order.status !== 'CONVERTED' && order.status !== 'CANCELLED' && (
                            <>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={!branchId || convert.isPending}
                                onClick={() =>
                                  convert.mutate({ id: order.id, nextMode: 'INVOICE' })
                                }
                              >
                                {t('fb.convertInvoice')}
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={!branchId || convert.isPending}
                                onClick={() =>
                                  convert.mutate({ id: order.id, nextMode: 'QUOTATION' })
                                }
                              >
                                {t('fb.convertQuotation')}
                              </Button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </AppShell>
  );
}
