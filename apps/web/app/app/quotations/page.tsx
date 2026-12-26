'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, MessageCircle, Plus, Printer, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import QRCode from 'react-qr-code';
import { AppShell } from '@/components/app-shell';
import { taka } from '@/components/receipt';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type Quotation, type QuotationInput } from '@/lib/api';
import { useLang, type I18nKey } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { whatsAppLink } from '@/lib/whatsapp';
import { useSessionStore } from '@/stores/session';

const selectClass =
  'flex h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

const STATUSES = ['DRAFT', 'SENT', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CONVERTED'] as const;

interface Line {
  productId?: string;
  variantId?: string;
  name: string;
  quantity: string;
  unitPrice: string;
  discountAmount: string;
}

const emptyLine = (): Line => ({ name: '', quantity: '1', unitPrice: '', discountAmount: '' });

function statusClass(status: string): string {
  switch (status) {
    case 'ACCEPTED':
      return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200';
    case 'CONVERTED':
      return 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200';
    case 'REJECTED':
    case 'EXPIRED':
      return 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200';
    case 'SENT':
      return 'bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200';
    default:
      return 'bg-muted text-muted-foreground';
  }
}

export default function QuotationsPage() {
  const ready = useProtected();
  const { t } = useLang();
  const queryClient = useQueryClient();
  const shellBranchId = useSessionStore((s) => s.branchId);
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [payNow, setPayNow] = useState('');

  // Form state
  const [branchId, setBranchId] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [validUntil, setValidUntil] = useState('');
  const [discount, setDiscount] = useState('');
  const [taxRate, setTaxRate] = useState('');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<Line[]>([emptyLine()]);
  const [productSearch, setProductSearch] = useState('');

  const branches = useQuery({ queryKey: ['branches'], queryFn: () => api.branches(), enabled: ready });
  useEffect(() => {
    if (!branchId && branches.data?.length) {
      const preferred =
        branches.data.find((b) => b.id === shellBranchId) ??
        branches.data.find((b) => b.isMain) ??
        branches.data[0];
      if (preferred) setBranchId(preferred.id);
    }
  }, [branches.data, branchId, shellBranchId]);

  const list = useQuery({
    queryKey: ['quotations', statusFilter, search],
    queryFn: () =>
      api.quotations({ status: statusFilter || undefined, search: search || undefined }),
    enabled: ready,
  });
  const detail = useQuery({
    queryKey: ['quotation', selectedId],
    queryFn: () => api.quotation(selectedId!),
    enabled: ready && Boolean(selectedId),
  });
  const customers = useQuery({
    queryKey: ['customers-quotation'],
    queryFn: () => api.customers(),
    enabled: ready && showForm,
  });
  const productResults = useQuery({
    queryKey: ['quotation-products', branchId, productSearch],
    queryFn: () => api.posProducts(branchId, productSearch),
    enabled: ready && showForm && Boolean(branchId) && productSearch.trim().length >= 1,
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['quotations'] });
    queryClient.invalidateQueries({ queryKey: ['quotation'] });
  };
  const onError = (e: Error) => setError(e.message);

  const save = useMutation({
    mutationFn: (input: QuotationInput) =>
      editingId ? api.updateQuotation(editingId, input) : api.createQuotation(input),
    onSuccess: (q) => {
      setNotice(`${t('quotations.saved')} ${q.number}`);
      setError(null);
      setShowForm(false);
      setEditingId(null);
      setSelectedId(q.id);
      invalidate();
    },
    onError,
  });
  const setStatus = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) =>
      api.setQuotationStatus(id, status),
    onSuccess: () => {
      setError(null);
      invalidate();
    },
    onError,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteQuotation(id),
    onSuccess: () => {
      setSelectedId(null);
      setError(null);
      invalidate();
    },
    onError,
  });
  const convert = useMutation({
    mutationFn: (id: string) => {
      const amount = Number(payNow || 0);
      return api.convertQuotation(
        id,
        amount > 0 ? { payments: [{ method: 'CASH', amount }] } : {},
      );
    },
    onSuccess: (res) => {
      setNotice(`${t('quotations.converted')} ${res.sale.invoiceNo} · ${taka(res.sale.totalAmount)}`);
      setError(null);
      setPayNow('');
      invalidate();
      queryClient.invalidateQueries({ queryKey: ['sales'] });
    },
    onError,
  });

  const totals = useMemo(() => {
    const subtotal = lines.reduce(
      (s, l) => s + (Number(l.quantity) || 0) * (Number(l.unitPrice) || 0),
      0,
    );
    const lineDiscount = lines.reduce((s, l) => s + (Number(l.discountAmount) || 0), 0);
    const invoiceDiscount = Number(discount) || 0;
    const taxable = Math.max(0, subtotal - lineDiscount - invoiceDiscount);
    const tax = (taxable * (Number(taxRate) || 0)) / 100;
    return { subtotal, discount: lineDiscount + invoiceDiscount, tax, total: taxable + tax };
  }, [lines, discount, taxRate]);

  const startNew = () => {
    setEditingId(null);
    setCustomerId('');
    setCustomerName('');
    setCustomerPhone('');
    setValidUntil(new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10));
    setDiscount('');
    setTaxRate('');
    setNote('');
    setLines([emptyLine()]);
    setProductSearch('');
    setShowForm(true);
  };

  const startEdit = (q: Quotation) => {
    setEditingId(q.id);
    setBranchId(q.branchId);
    setCustomerId(q.customerId ?? '');
    setCustomerName(q.customerId ? '' : (q.customerName ?? ''));
    setCustomerPhone(q.customerId ? '' : (q.customerPhone ?? ''));
    setValidUntil(q.validUntil ? q.validUntil.slice(0, 10) : '');
    setNote(q.note ?? '');
    setTaxRate(String(q.taxRatePercent || ''));
    const lineDiscount = q.items.reduce((s, i) => s + Number(i.discountAmount), 0);
    setDiscount(String(Math.max(0, Number(q.discountAmount) - lineDiscount) || ''));
    setLines(
      q.items.map((i) => ({
        productId: i.productId ?? undefined,
        variantId: i.variantId ?? undefined,
        name: i.name,
        quantity: String(i.quantity),
        unitPrice: String(Number(i.unitPrice)),
        discountAmount: String(Number(i.discountAmount) || ''),
      })),
    );
    setProductSearch('');
    setShowForm(true);
  };

  const submit = () => {
    const items = lines
      .filter((l) => l.name.trim() || l.productId)
      .map((l) => ({
        productId: l.productId,
        variantId: l.variantId,
        name: l.name.trim() || undefined,
        quantity: Number(l.quantity) || 1,
        unitPrice: l.unitPrice === '' ? undefined : Number(l.unitPrice),
        discountAmount: Number(l.discountAmount) || undefined,
      }));
    if (!branchId || items.length === 0) return;
    save.mutate({
      branchId,
      customerId: customerId || undefined,
      customerName: customerId ? undefined : customerName.trim() || undefined,
      customerPhone: customerId ? undefined : customerPhone.trim() || undefined,
      validUntil: validUntil ? new Date(`${validUntil}T23:59:59`).toISOString() : undefined,
      items,
      discountAmount: Number(discount) || undefined,
      taxRatePercent: taxRate === '' ? undefined : Number(taxRate),
      note: note.trim() || undefined,
    });
  };

  const q = detail.data;
  const whatsappText = q
    ? [
        q.business?.name ?? '',
        `${t('quotations.estimate')} ${q.number}`,
        ...q.items.map(
          (i) => `${i.name} × ${i.quantity} = ${taka(i.lineTotal)}`,
        ),
        `${t('quotations.total')}: ${taka(q.totalAmount)}`,
        q.validUntil
          ? `${t('quotations.validity')}: ${new Date(q.validUntil).toLocaleDateString('en-GB')}`
          : '',
      ]
        .filter(Boolean)
        .join('\n')
    : '';
  const waLink = q ? whatsAppLink(q.customerPhone ?? q.customer?.phone, whatsappText) : null;
  const qrPayload = q
    ? [
        q.business?.name ?? '',
        `Quotation: ${q.number}`,
        q.validUntil ? `Valid until: ${new Date(q.validUntil).toLocaleDateString('en-GB')}` : '',
        `Total: ${taka(q.totalAmount)}`,
      ]
        .filter(Boolean)
        .join('\n')
    : '';

  const statusLabel = (status: string) => t(`quotations.status.${status}` as I18nKey);

  return (
    <AppShell>
      <div className="space-y-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3 print:hidden">
          <div>
            <h1 className="flex items-center gap-2 text-xl font-semibold">
              <FileText className="h-5 w-5" /> {t('quotations.title')}
            </h1>
            <p className="text-sm text-muted-foreground">{t('quotations.subtitle')}</p>
          </div>
          <Button onClick={startNew}>
            <Plus className="mr-2 h-4 w-4" /> {t('quotations.new')}
          </Button>
        </div>

        {notice && <p className="text-sm text-emerald-600 print:hidden">{notice}</p>}
        {error && <p className="text-sm text-red-600 print:hidden">{error}</p>}
        {list.isError && (
          <p className="text-sm text-red-600 print:hidden">{t('quotations.loadError')}</p>
        )}

        {showForm && (
          <section className="space-y-3 rounded-xl border bg-card p-4 print:hidden">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold">
                {editingId ? t('quotations.edit') : t('quotations.new')}
              </h2>
              <Button size="sm" variant="ghost" onClick={() => setShowForm(false)}>
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="min-w-0 space-y-1">
                <Label>{t('quotations.branch')}</Label>
                <select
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
              <div className="min-w-0 space-y-1">
                <Label>{t('quotations.customer')}</Label>
                <select
                  className={selectClass}
                  value={customerId}
                  onChange={(e) => setCustomerId(e.target.value)}
                >
                  <option value="">{t('quotations.walkIn')}</option>
                  {(customers.data?.items ?? []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                      {c.phone ? ` (${c.phone})` : ''}
                    </option>
                  ))}
                </select>
              </div>
              {!customerId && (
                <>
                  <div className="min-w-0 space-y-1">
                    <Label>{t('quotations.customerName')}</Label>
                    <Input value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <Label>{t('quotations.customerPhone')}</Label>
                    <Input
                      value={customerPhone}
                      onChange={(e) => setCustomerPhone(e.target.value)}
                      inputMode="tel"
                    />
                  </div>
                </>
              )}
              <div className="min-w-0 space-y-1">
                <Label>{t('quotations.validUntil')}</Label>
                <Input
                  type="date"
                  value={validUntil}
                  onChange={(e) => setValidUntil(e.target.value)}
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label>{t('quotations.addProduct')}</Label>
              <Input
                placeholder={t('quotations.searchProduct')}
                value={productSearch}
                onChange={(e) => setProductSearch(e.target.value)}
              />
              {(productResults.data?.items ?? []).length > 0 && (
                <ul className="max-h-48 divide-y overflow-y-auto rounded-md border">
                  {productResults.data!.items.map((p) => (
                    <li key={p.productId}>
                      <button
                        type="button"
                        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-muted"
                        onClick={() => {
                          setLines((prev) => [
                            ...prev.filter((l) => l.name.trim() || l.productId),
                            {
                              productId: p.productId,
                              name: p.name,
                              quantity: '1',
                              unitPrice: String(Number(p.salePrice)),
                              discountAmount: '',
                            },
                          ]);
                          setProductSearch('');
                        }}
                      >
                        <span className="min-w-0 truncate">{p.name}</span>
                        <span className="shrink-0">{taka(p.salePrice)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="space-y-2">
              {lines.map((line, idx) => (
                <div
                  key={idx}
                  className="grid grid-cols-2 gap-2 rounded-md border p-2 sm:grid-cols-[1fr_5rem_7rem_7rem_2.5rem]"
                >
                  <Input
                    className="col-span-2 sm:col-span-1"
                    placeholder={t('quotations.itemName')}
                    value={line.name}
                    onChange={(e) =>
                      setLines((prev) =>
                        prev.map((l, i) => (i === idx ? { ...l, name: e.target.value } : l)),
                      )
                    }
                  />
                  <Input
                    aria-label={t('quotations.qty')}
                    type="number"
                    min="0"
                    step="any"
                    value={line.quantity}
                    onChange={(e) =>
                      setLines((prev) =>
                        prev.map((l, i) => (i === idx ? { ...l, quantity: e.target.value } : l)),
                      )
                    }
                  />
                  <Input
                    aria-label={t('quotations.unitPrice')}
                    type="number"
                    min="0"
                    step="any"
                    placeholder={t('quotations.unitPrice')}
                    value={line.unitPrice}
                    onChange={(e) =>
                      setLines((prev) =>
                        prev.map((l, i) => (i === idx ? { ...l, unitPrice: e.target.value } : l)),
                      )
                    }
                  />
                  <Input
                    aria-label={t('quotations.lineDiscount')}
                    type="number"
                    min="0"
                    step="any"
                    placeholder={t('quotations.lineDiscount')}
                    value={line.discountAmount}
                    onChange={(e) =>
                      setLines((prev) =>
                        prev.map((l, i) =>
                          i === idx ? { ...l, discountAmount: e.target.value } : l,
                        ),
                      )
                    }
                  />
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={t('quotations.removeLine')}
                    onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              <Button
                size="sm"
                variant="outline"
                onClick={() => setLines((prev) => [...prev, emptyLine()])}
              >
                <Plus className="mr-1 h-4 w-4" /> {t('quotations.addCustom')}
              </Button>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="min-w-0 space-y-1">
                <Label>{t('quotations.discount')} (৳)</Label>
                <Input
                  type="number"
                  min="0"
                  step="any"
                  value={discount}
                  onChange={(e) => setDiscount(e.target.value)}
                />
              </div>
              <div className="min-w-0 space-y-1">
                <Label>{t('quotations.taxRate')}</Label>
                <Input
                  type="number"
                  min="0"
                  step="any"
                  value={taxRate}
                  onChange={(e) => setTaxRate(e.target.value)}
                />
              </div>
              <div className="col-span-2 min-w-0 space-y-1">
                <Label>{t('quotations.note')}</Label>
                <Input value={note} onChange={(e) => setNote(e.target.value)} />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm">
                {t('quotations.subtotal')}: {taka(totals.subtotal)} · {t('quotations.discount')}:{' '}
                {taka(totals.discount)} · {t('quotations.tax')}: {taka(totals.tax)} ·{' '}
                <strong>
                  {t('quotations.total')}: {taka(totals.total)}
                </strong>
              </p>
              <Button onClick={submit} disabled={save.isPending || !branchId}>
                {save.isPending ? t('quotations.saving') : t('quotations.save')}
              </Button>
            </div>
          </section>
        )}

        <section className="space-y-3 print:hidden">
          <div className="flex flex-wrap gap-2">
            <select
              className={`${selectClass} sm:w-48`}
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label={t('quotations.status')}
            >
              <option value="">{t('quotations.allStatuses')}</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {statusLabel(s)}
                </option>
              ))}
            </select>
            <Input
              className="sm:w-64"
              placeholder={`${t('quotations.number')} / ${t('quotations.customer')}`}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="overflow-x-auto rounded-xl border bg-card">
            <table className="w-full min-w-[36rem] text-sm">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="p-3">{t('quotations.number')}</th>
                  <th className="p-3">{t('quotations.customer')}</th>
                  <th className="p-3">{t('quotations.status')}</th>
                  <th className="p-3">{t('quotations.validUntil')}</th>
                  <th className="p-3 text-right">{t('quotations.total')}</th>
                </tr>
              </thead>
              <tbody>
                {(list.data?.items ?? []).map((row) => (
                  <tr
                    key={row.id}
                    className={`cursor-pointer border-b last:border-0 hover:bg-muted/50 ${
                      row.id === selectedId ? 'bg-muted/60' : ''
                    }`}
                    onClick={() => setSelectedId(row.id)}
                  >
                    <td className="whitespace-nowrap p-3 font-medium">{row.number}</td>
                    <td className="p-3">{row.customerName ?? '—'}</td>
                    <td className="p-3">
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusClass(row.status)}`}
                      >
                        {statusLabel(row.status)}
                      </span>
                    </td>
                    <td className="whitespace-nowrap p-3">
                      {row.validUntil
                        ? new Date(row.validUntil).toLocaleDateString('en-GB')
                        : '—'}
                    </td>
                    <td className="p-3 text-right font-medium">{taka(row.totalAmount)}</td>
                  </tr>
                ))}
                {list.data && list.data.items.length === 0 && (
                  <tr>
                    <td colSpan={5} className="p-6 text-center text-muted-foreground">
                      {t('quotations.empty')}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        {q && (
          <section className="space-y-4 rounded-xl border bg-card p-4 sm:p-6">
            <div className="flex flex-wrap gap-2 print:hidden">
              <Button size="sm" variant="outline" onClick={() => window.print()}>
                <Printer className="mr-1 h-4 w-4" /> {t('quotations.print')}
              </Button>
              {waLink && (
                <Button size="sm" variant="outline" asChild>
                  <a href={waLink} target="_blank" rel="noreferrer">
                    <MessageCircle className="mr-1 h-4 w-4" /> {t('quotations.whatsapp')}
                  </a>
                </Button>
              )}
              {q.status !== 'CONVERTED' && (
                <>
                  <Button size="sm" variant="outline" onClick={() => startEdit(q)}>
                    {t('quotations.edit')}
                  </Button>
                  <select
                    className={`${selectClass} h-9 sm:w-44`}
                    value={q.status}
                    aria-label={t('quotations.status')}
                    onChange={(e) => setStatus.mutate({ id: q.id, status: e.target.value })}
                  >
                    {STATUSES.filter((s) => s !== 'CONVERTED').map((s) => (
                      <option key={s} value={s}>
                        {statusLabel(s)}
                      </option>
                    ))}
                  </select>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-red-600"
                    onClick={() => {
                      if (window.confirm(t('quotations.confirmDelete'))) remove.mutate(q.id);
                    }}
                  >
                    <Trash2 className="mr-1 h-4 w-4" /> {t('quotations.delete')}
                  </Button>
                </>
              )}
            </div>

            {q.status !== 'CONVERTED' && q.status !== 'EXPIRED' && q.status !== 'REJECTED' && (
              <div className="flex flex-wrap items-end gap-2 print:hidden">
                <div className="min-w-0 space-y-1">
                  <Label>{t('quotations.payNow')}</Label>
                  <Input
                    type="number"
                    min="0"
                    step="any"
                    className="w-48"
                    value={payNow}
                    onChange={(e) => setPayNow(e.target.value)}
                  />
                </div>
                <Button
                  disabled={convert.isPending}
                  onClick={() => {
                    if (window.confirm(t('quotations.confirmConvert'))) convert.mutate(q.id);
                  }}
                >
                  {t('quotations.convert')}
                </Button>
              </div>
            )}
            {q.convertedSale && (
              <p className="text-sm text-blue-700 print:hidden dark:text-blue-300">
                {t('quotations.converted')} {q.convertedSale.invoiceNo} ·{' '}
                {taka(q.convertedSale.totalAmount)}
              </p>
            )}

            {/* Printable quotation */}
            <div className="mx-auto max-w-2xl space-y-3 bg-white p-4 text-black print:p-0">
              <div className="text-center">
                <p className="text-lg font-bold">{q.business?.name}</p>
                <p className="text-sm">{q.branch.name}</p>
                {[q.business?.addressLine, q.business?.city, q.business?.district]
                  .filter(Boolean)
                  .join(', ') && (
                  <p className="text-sm">
                    {[q.business?.addressLine, q.business?.city, q.business?.district]
                      .filter(Boolean)
                      .join(', ')}
                  </p>
                )}
                {q.business?.phone && <p className="text-sm">Phone: {q.business.phone}</p>}
                <p className="pt-2 font-semibold tracking-wide">{t('quotations.estimate')}</p>
              </div>
              <div className="flex flex-wrap justify-between gap-2 text-sm">
                <span>
                  {t('quotations.number')}: <strong>{q.number}</strong>
                </span>
                <span>{new Date(q.createdAt).toLocaleDateString('en-GB')}</span>
              </div>
              <p className="text-sm">
                {t('quotations.customer')}: {q.customerName ?? '—'}
                {q.customerPhone ? ` (${q.customerPhone})` : ''}
              </p>
              {q.validUntil && (
                <p className="text-sm">
                  {t('quotations.validity')}:{' '}
                  {new Date(q.validUntil).toLocaleDateString('en-GB')}
                </p>
              )}
              <div className="overflow-x-auto">
                <table className="w-full min-w-[28rem] text-sm print:min-w-0">
                  <thead>
                    <tr className="border-y text-left">
                      <th className="py-2 pr-2">{t('quotations.items')}</th>
                      <th className="py-2 pr-2 text-right">{t('quotations.qty')}</th>
                      <th className="py-2 pr-2 text-right">{t('quotations.unitPrice')}</th>
                      <th className="py-2 text-right">{t('quotations.lineTotal')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {q.items.map((i) => (
                      <tr key={i.id} className="border-b last:border-0">
                        <td className="py-2 pr-2">{i.name}</td>
                        <td className="py-2 pr-2 text-right">{i.quantity}</td>
                        <td className="py-2 pr-2 text-right">{taka(i.unitPrice)}</td>
                        <td className="py-2 text-right">{taka(i.lineTotal)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="ml-auto w-56 space-y-1 text-sm">
                <p className="flex justify-between">
                  <span>{t('quotations.subtotal')}</span>
                  <span>{taka(q.subtotal)}</span>
                </p>
                {Number(q.discountAmount) > 0 && (
                  <p className="flex justify-between">
                    <span>{t('quotations.discount')}</span>
                    <span>−{taka(q.discountAmount)}</span>
                  </p>
                )}
                {Number(q.taxAmount) > 0 && (
                  <p className="flex justify-between">
                    <span>
                      {t('quotations.tax')} ({q.taxRatePercent}%)
                    </span>
                    <span>{taka(q.taxAmount)}</span>
                  </p>
                )}
                <p className="flex justify-between border-t pt-1 text-base font-bold">
                  <span>{t('quotations.total')}</span>
                  <span>{taka(q.totalAmount)}</span>
                </p>
              </div>
              {q.note && <p className="text-sm">{q.note}</p>}
              <div className="flex flex-col items-center gap-1 pt-2">
                <QRCode
                  value={qrPayload}
                  size={160}
                  style={{ width: '28mm', height: '28mm' }}
                  aria-label={`Quotation QR ${q.number}`}
                  role="img"
                />
                <p className="text-center text-[10px]">{t('quotations.scanQr')}</p>
              </div>
            </div>
          </section>
        )}
      </div>
    </AppShell>
  );
}
