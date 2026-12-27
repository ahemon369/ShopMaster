'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Printer, Trash2, Truck, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import QRCode from 'react-qr-code';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type ChallanInput, type DeliveryChallan } from '@/lib/api';
import { useLang, type I18nKey } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { useSessionStore } from '@/stores/session';
import { formatDhakaDate } from '../../../lib/datetime';

const selectClass =
  'flex h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

const STATUSES = ['DRAFT', 'DISPATCHED', 'DELIVERED', 'RETURNED', 'CANCELLED'] as const;

interface Line {
  productId?: string;
  variantId?: string;
  name: string;
  quantity: string;
  unitLabel: string;
}

const emptyLine = (): Line => ({ name: '', quantity: '1', unitLabel: '' });

function statusClass(status: string): string {
  switch (status) {
    case 'DELIVERED':
      return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200';
    case 'DISPATCHED':
      return 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200';
    case 'RETURNED':
    case 'CANCELLED':
      return 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200';
    default:
      return 'bg-muted text-muted-foreground';
  }
}

export default function ChallansPage() {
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
  const [receivedBy, setReceivedBy] = useState('');

  // Form state
  const [branchId, setBranchId] = useState('');
  const [saleId, setSaleId] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [vehicle, setVehicle] = useState('');
  const [driverName, setDriverName] = useState('');
  const [driverPhone, setDriverPhone] = useState('');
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
    queryKey: ['challans', statusFilter, search],
    queryFn: () => api.challans({ status: statusFilter || undefined, search: search || undefined }),
    enabled: ready,
  });
  const detail = useQuery({
    queryKey: ['challan', selectedId],
    queryFn: () => api.challan(selectedId!),
    enabled: ready && Boolean(selectedId),
  });
  const customers = useQuery({
    queryKey: ['customers-challan'],
    queryFn: () => api.customers(),
    enabled: ready && showForm,
  });
  const recentSales = useQuery({
    queryKey: ['sales-challan'],
    queryFn: () => api.sales({ pageSize: 50 }),
    enabled: ready && showForm,
  });
  const productResults = useQuery({
    queryKey: ['challan-products', branchId, productSearch],
    queryFn: () => api.posProducts(branchId, productSearch),
    enabled: ready && showForm && Boolean(branchId) && productSearch.trim().length >= 1,
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['challans'] });
    queryClient.invalidateQueries({ queryKey: ['challan'] });
  };
  const onError = (e: Error) => setError(e.message);

  const save = useMutation({
    mutationFn: (input: ChallanInput) =>
      editingId ? api.updateChallan(editingId, input) : api.createChallan(input),
    onSuccess: (c) => {
      setNotice(`${t('challans.saved')} ${c.number}`);
      setError(null);
      setShowForm(false);
      setEditingId(null);
      setSelectedId(c.id);
      invalidate();
    },
    onError,
  });
  const setStatus = useMutation({
    mutationFn: ({ id, status, receivedBy: rb }: { id: string; status: string; receivedBy?: string }) =>
      api.setChallanStatus(id, status, rb),
    onSuccess: () => {
      setError(null);
      setReceivedBy('');
      invalidate();
    },
    onError,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteChallan(id),
    onSuccess: () => {
      setSelectedId(null);
      setError(null);
      invalidate();
    },
    onError,
  });

  /** Picking an invoice prefills lines/customer/address from the sale. */
  const pickSale = async (id: string) => {
    setSaleId(id);
    if (!id) return;
    try {
      const sale = await api.sale(id);
      setBranchId(sale.branchId);
      setCustomerId(sale.customerId ?? '');
      if (sale.customer) setDeliveryAddress(sale.customer.address ?? '');
      setLines(
        sale.items.map((i) => ({
          productId: i.productId,
          variantId: i.variantId ?? undefined,
          name: i.productName,
          quantity: String(i.quantity),
          unitLabel: '',
        })),
      );
    } catch (e) {
      onError(e as Error);
    }
  };

  const startNew = () => {
    setEditingId(null);
    setSaleId('');
    setCustomerId('');
    setCustomerName('');
    setCustomerPhone('');
    setDeliveryAddress('');
    setVehicle('');
    setDriverName('');
    setDriverPhone('');
    setNote('');
    setLines([emptyLine()]);
    setProductSearch('');
    setShowForm(true);
  };

  const startEdit = (c: DeliveryChallan) => {
    setEditingId(c.id);
    setBranchId(c.branchId);
    setSaleId(c.saleId ?? '');
    setCustomerId(c.customerId ?? '');
    setCustomerName(c.customerId ? '' : (c.customerName ?? ''));
    setCustomerPhone(c.customerId ? '' : (c.customerPhone ?? ''));
    setDeliveryAddress(c.deliveryAddress ?? '');
    setVehicle(c.vehicle ?? '');
    setDriverName(c.driverName ?? '');
    setDriverPhone(c.driverPhone ?? '');
    setNote(c.note ?? '');
    setLines(
      c.items.map((i) => ({
        productId: i.productId ?? undefined,
        variantId: i.variantId ?? undefined,
        name: i.name,
        quantity: String(i.quantity),
        unitLabel: i.unitLabel ?? '',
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
        unitLabel: l.unitLabel.trim() || undefined,
      }));
    if (!branchId || items.length === 0) return;
    save.mutate({
      branchId,
      saleId: saleId || undefined,
      customerId: customerId || undefined,
      customerName: customerId ? undefined : customerName.trim() || undefined,
      customerPhone: customerId ? undefined : customerPhone.trim() || undefined,
      deliveryAddress: deliveryAddress.trim() || undefined,
      vehicle: vehicle.trim() || undefined,
      driverName: driverName.trim() || undefined,
      driverPhone: driverPhone.trim() || undefined,
      items,
      note: note.trim() || undefined,
    });
  };

  const c = detail.data;
  const qrPayload = c
    ? [
        c.business?.name ?? '',
        `Challan: ${c.number}`,
        c.sale ? `Invoice: ${c.sale.invoiceNo}` : '',
        `Customer: ${c.customerName ?? ''}`,
        `Items: ${c.items.length}, Total qty: ${c.totalQuantity ?? ''}`,
        `Status: ${c.status}`,
      ]
        .filter(Boolean)
        .join('\n')
    : '';

  const statusLabel = (status: string) => t(`challans.status.${status}` as I18nKey);

  return (
    <AppShell>
      <div className="space-y-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3 print:hidden">
          <div>
            <h1 className="flex items-center gap-2 text-xl font-semibold">
              <Truck className="h-5 w-5" /> {t('challans.title')}
            </h1>
            <p className="text-sm text-muted-foreground">{t('challans.subtitle')}</p>
          </div>
          <Button onClick={startNew}>
            <Plus className="mr-2 h-4 w-4" /> {t('challans.new')}
          </Button>
        </div>

        {notice && <p className="text-sm text-emerald-600 print:hidden">{notice}</p>}
        {error && <p className="text-sm text-red-600 print:hidden">{error}</p>}
        {list.isError && <p className="text-sm text-red-600 print:hidden">{t('challans.loadError')}</p>}

        {showForm && (
          <section className="space-y-3 rounded-xl border bg-card p-4 print:hidden">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold">{editingId ? t('challans.edit') : t('challans.new')}</h2>
              <Button size="sm" variant="ghost" onClick={() => setShowForm(false)}>
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="min-w-0 space-y-1">
                <Label>{t('challans.fromSale')}</Label>
                <select
                  className={selectClass}
                  value={saleId}
                  onChange={(e) => void pickSale(e.target.value)}
                >
                  <option value="">{t('challans.noSale')}</option>
                  {(recentSales.data?.items ?? []).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.invoiceNo}
                      {s.customer ? ` — ${s.customer.name}` : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div className="min-w-0 space-y-1">
                <Label>{t('challans.branch')}</Label>
                <select className={selectClass} value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                  {(branches.data ?? []).map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="min-w-0 space-y-1">
                <Label>{t('challans.customer')}</Label>
                <select className={selectClass} value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
                  <option value="">{t('challans.walkIn')}</option>
                  {(customers.data?.items ?? []).map((cust) => (
                    <option key={cust.id} value={cust.id}>
                      {cust.name}
                      {cust.phone ? ` (${cust.phone})` : ''}
                    </option>
                  ))}
                </select>
              </div>
              {!customerId && (
                <>
                  <div className="min-w-0 space-y-1">
                    <Label>{t('challans.customerName')}</Label>
                    <Input value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <Label>{t('challans.customerPhone')}</Label>
                    <Input value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} inputMode="tel" />
                  </div>
                </>
              )}
              <div className="min-w-0 space-y-1 sm:col-span-2">
                <Label>{t('challans.deliveryAddress')}</Label>
                <Input value={deliveryAddress} onChange={(e) => setDeliveryAddress(e.target.value)} />
              </div>
              <div className="min-w-0 space-y-1">
                <Label>{t('challans.vehicle')}</Label>
                <Input value={vehicle} onChange={(e) => setVehicle(e.target.value)} />
              </div>
              <div className="min-w-0 space-y-1">
                <Label>{t('challans.driverName')}</Label>
                <Input value={driverName} onChange={(e) => setDriverName(e.target.value)} />
              </div>
              <div className="min-w-0 space-y-1">
                <Label>{t('challans.driverPhone')}</Label>
                <Input value={driverPhone} onChange={(e) => setDriverPhone(e.target.value)} inputMode="tel" />
              </div>
              <div className="min-w-0 space-y-1 sm:col-span-2">
                <Label>{t('challans.note')}</Label>
                <Input value={note} onChange={(e) => setNote(e.target.value)} />
              </div>
            </div>

            <div className="space-y-2">
              <Label>{t('challans.addProduct')}</Label>
              <Input
                placeholder={t('challans.searchProduct')}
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
                              unitLabel: p.unitShortCode ?? '',
                            },
                          ]);
                          setProductSearch('');
                        }}
                      >
                        <span className="min-w-0 truncate">{p.name}</span>
                        <span className="shrink-0 text-muted-foreground">{p.unitShortCode}</span>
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
                  className="grid grid-cols-2 gap-2 rounded-md border p-2 sm:grid-cols-[1fr_6rem_6rem_2.5rem]"
                >
                  <Input
                    className="col-span-2 sm:col-span-1"
                    placeholder={t('challans.itemName')}
                    value={line.name}
                    onChange={(e) =>
                      setLines((prev) => prev.map((l, i) => (i === idx ? { ...l, name: e.target.value } : l)))
                    }
                  />
                  <Input
                    aria-label={t('challans.qty')}
                    type="number"
                    min="0"
                    step="any"
                    value={line.quantity}
                    onChange={(e) =>
                      setLines((prev) => prev.map((l, i) => (i === idx ? { ...l, quantity: e.target.value } : l)))
                    }
                  />
                  <Input
                    aria-label={t('challans.unit')}
                    placeholder={t('challans.unit')}
                    value={line.unitLabel}
                    onChange={(e) =>
                      setLines((prev) => prev.map((l, i) => (i === idx ? { ...l, unitLabel: e.target.value } : l)))
                    }
                  />
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={t('challans.removeLine')}
                    onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              <Button size="sm" variant="outline" onClick={() => setLines((prev) => [...prev, emptyLine()])}>
                <Plus className="mr-1 h-4 w-4" /> {t('challans.addCustom')}
              </Button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm">
                {t('challans.totalQty')}:{' '}
                <strong>{lines.reduce((s, l) => s + (Number(l.quantity) || 0), 0)}</strong>
              </p>
              <Button onClick={submit} disabled={save.isPending || !branchId}>
                {save.isPending ? t('challans.saving') : t('challans.save')}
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
              aria-label={t('challans.status')}
            >
              <option value="">{t('challans.allStatuses')}</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {statusLabel(s)}
                </option>
              ))}
            </select>
            <Input
              className="sm:w-64"
              placeholder={`${t('challans.number')} / ${t('challans.customer')}`}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="overflow-x-auto rounded-xl border bg-card">
            <table className="w-full min-w-[40rem] text-sm">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="p-3">{t('challans.number')}</th>
                  <th className="p-3">{t('challans.customer')}</th>
                  <th className="p-3">{t('challans.linkedInvoice')}</th>
                  <th className="p-3">{t('challans.status')}</th>
                  <th className="p-3 text-right">{t('challans.totalQty')}</th>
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
                    <td className="whitespace-nowrap p-3">{row.sale?.invoiceNo ?? '—'}</td>
                    <td className="p-3">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusClass(row.status)}`}>
                        {statusLabel(row.status)}
                      </span>
                    </td>
                    <td className="p-3 text-right font-medium">{row.totalQuantity ?? '—'}</td>
                  </tr>
                ))}
                {list.data && list.data.items.length === 0 && (
                  <tr>
                    <td colSpan={5} className="p-6 text-center text-muted-foreground">
                      {t('challans.empty')}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        {c && (
          <section className="space-y-4 rounded-xl border bg-card p-4 sm:p-6">
            <div className="flex flex-wrap items-end gap-2 print:hidden">
              <Button size="sm" variant="outline" onClick={() => window.print()}>
                <Printer className="mr-1 h-4 w-4" /> {t('challans.print')}
              </Button>
              {c.status === 'DRAFT' && (
                <>
                  <Button size="sm" variant="outline" onClick={() => startEdit(c)}>
                    {t('challans.edit')}
                  </Button>
                  <Button size="sm" onClick={() => setStatus.mutate({ id: c.id, status: 'DISPATCHED' })}>
                    {t('challans.dispatch')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setStatus.mutate({ id: c.id, status: 'CANCELLED' })}>
                    {t('challans.cancel')}
                  </Button>
                </>
              )}
              {c.status === 'DISPATCHED' && (
                <>
                  <div className="min-w-0 space-y-1">
                    <Label>{t('challans.receivedBy')}</Label>
                    <Input
                      className="w-52"
                      value={receivedBy}
                      onChange={(e) => setReceivedBy(e.target.value)}
                    />
                  </div>
                  <Button
                    size="sm"
                    onClick={() =>
                      setStatus.mutate({ id: c.id, status: 'DELIVERED', receivedBy: receivedBy.trim() || undefined })
                    }
                  >
                    {t('challans.markDelivered')}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setStatus.mutate({ id: c.id, status: 'RETURNED' })}>
                    {t('challans.markReturned')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setStatus.mutate({ id: c.id, status: 'CANCELLED' })}>
                    {t('challans.cancel')}
                  </Button>
                </>
              )}
              {c.status === 'DELIVERED' && (
                <Button size="sm" variant="outline" onClick={() => setStatus.mutate({ id: c.id, status: 'RETURNED' })}>
                  {t('challans.markReturned')}
                </Button>
              )}
              {(c.status === 'DRAFT' || c.status === 'CANCELLED') && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-red-600"
                  onClick={() => {
                    if (window.confirm(t('challans.confirmDelete'))) remove.mutate(c.id);
                  }}
                >
                  <Trash2 className="mr-1 h-4 w-4" /> {t('challans.delete')}
                </Button>
              )}
            </div>

            {/* Printable challan */}
            <div className="mx-auto max-w-2xl space-y-3 bg-white p-4 text-black print:p-0">
              <div className="text-center">
                <p className="text-lg font-bold">{c.business?.name}</p>
                <p className="text-sm">{c.branch.name}</p>
                {[c.business?.addressLine, c.business?.city, c.business?.district].filter(Boolean).join(', ') && (
                  <p className="text-sm">
                    {[c.business?.addressLine, c.business?.city, c.business?.district].filter(Boolean).join(', ')}
                  </p>
                )}
                {c.business?.phone && <p className="text-sm">Phone: {c.business.phone}</p>}
                <p className="pt-2 font-semibold tracking-wide">{t('challans.deliveryNote')}</p>
              </div>
              <div className="flex flex-wrap justify-between gap-2 text-sm">
                <span>
                  {t('challans.number')}: <strong>{c.number}</strong>
                </span>
                <span>{formatDhakaDate(c.createdAt)}</span>
              </div>
              <div className="space-y-1 text-sm">
                <p>
                  {t('challans.customer')}: {c.customerName ?? '—'}
                  {c.customerPhone ? ` (${c.customerPhone})` : ''}
                </p>
                {c.deliveryAddress && (
                  <p>
                    {t('challans.deliveryAddress')}: {c.deliveryAddress}
                  </p>
                )}
                {c.sale && (
                  <p>
                    {t('challans.linkedInvoice')}: {c.sale.invoiceNo}
                  </p>
                )}
                {(c.vehicle || c.driverName) && (
                  <p>
                    {c.vehicle ? `${t('challans.vehicle')}: ${c.vehicle}` : ''}
                    {c.vehicle && c.driverName ? ' · ' : ''}
                    {c.driverName
                      ? `${t('challans.driver')}: ${c.driverName}${c.driverPhone ? ` (${c.driverPhone})` : ''}`
                      : ''}
                  </p>
                )}
                <p>
                  {t('challans.status')}: {statusLabel(c.status)}
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[24rem] text-sm print:min-w-0">
                  <thead>
                    <tr className="border-y text-left">
                      <th className="py-2 pr-2">#</th>
                      <th className="py-2 pr-2">{t('challans.items')}</th>
                      <th className="py-2 pr-2 text-right">{t('challans.qty')}</th>
                      <th className="py-2 text-right">{t('challans.unit')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {c.items.map((i, idx) => (
                      <tr key={i.id} className="border-b last:border-0">
                        <td className="py-2 pr-2">{idx + 1}</td>
                        <td className="py-2 pr-2">{i.name}</td>
                        <td className="py-2 pr-2 text-right">{i.quantity}</td>
                        <td className="py-2 text-right">{i.unitLabel ?? '—'}</td>
                      </tr>
                    ))}
                    <tr className="font-bold">
                      <td className="py-2 pr-2" colSpan={2}>
                        {t('challans.totalQty')}
                      </td>
                      <td className="py-2 pr-2 text-right">{c.totalQuantity ?? '—'}</td>
                      <td />
                    </tr>
                  </tbody>
                </table>
              </div>
              {c.note && <p className="text-sm">{c.note}</p>}
              <div className="flex flex-col items-center gap-1 pt-2">
                <QRCode
                  value={qrPayload}
                  size={160}
                  style={{ width: '28mm', height: '28mm' }}
                  aria-label={`Challan QR ${c.number}`}
                  role="img"
                />
                <p className="text-center text-[10px]">{t('challans.scanQr')}</p>
              </div>
              <div className="grid grid-cols-3 gap-4 pt-10 text-center text-sm">
                <div>
                  <div className="border-t border-black pt-1">{t('challans.preparedBy')}</div>
                </div>
                <div>
                  <div className="border-t border-black pt-1">
                    {t('challans.driver')}
                    {c.driverName ? `: ${c.driverName}` : ''}
                  </div>
                </div>
                <div>
                  <div className="border-t border-black pt-1">
                    {t('challans.receivedBy')}
                    {c.receivedBy ? `: ${c.receivedBy}` : ''}
                  </div>
                </div>
              </div>
            </div>
          </section>
        )}
      </div>
    </AppShell>
  );
}
