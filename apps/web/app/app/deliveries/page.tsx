'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bike, MessageCircle, Plus, Printer, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import QRCode from 'react-qr-code';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type Delivery, type DeliveryInput } from '@/lib/api';
import { formatMoney } from '@/lib/billing-format';
import { formatDhakaDateTime } from '@/lib/datetime';
import { useLang, type I18nKey } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { whatsAppLink } from '@/lib/whatsapp';
import { useSessionStore } from '@/stores/session';

const selectClass =
  'flex h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

const STATUSES = [
  'PENDING',
  'ASSIGNED',
  'PICKED_UP',
  'ON_THE_WAY',
  'DELIVERED',
  'FAILED',
  'RETURNED',
  'CANCELLED',
] as const;
const METHODS = ['CASH', 'BKASH', 'NAGAD', 'ROCKET', 'CARD', 'BANK'] as const;

const NEXT_ACTIONS: Record<string, { status: string; labelKey: I18nKey }[]> = {
  PENDING: [
    { status: 'ASSIGNED', labelKey: 'deliveries.assign' },
    { status: 'PICKED_UP', labelKey: 'deliveries.pickUp' },
    { status: 'CANCELLED', labelKey: 'deliveries.cancel' },
  ],
  ASSIGNED: [
    { status: 'PICKED_UP', labelKey: 'deliveries.pickUp' },
    { status: 'ON_THE_WAY', labelKey: 'deliveries.onTheWay' },
    { status: 'CANCELLED', labelKey: 'deliveries.cancel' },
  ],
  PICKED_UP: [
    { status: 'ON_THE_WAY', labelKey: 'deliveries.onTheWay' },
    { status: 'DELIVERED', labelKey: 'deliveries.deliver' },
    { status: 'FAILED', labelKey: 'deliveries.fail' },
    { status: 'RETURNED', labelKey: 'deliveries.return' },
  ],
  ON_THE_WAY: [
    { status: 'DELIVERED', labelKey: 'deliveries.deliver' },
    { status: 'FAILED', labelKey: 'deliveries.fail' },
    { status: 'RETURNED', labelKey: 'deliveries.return' },
  ],
  FAILED: [
    { status: 'ON_THE_WAY', labelKey: 'deliveries.onTheWay' },
    { status: 'RETURNED', labelKey: 'deliveries.return' },
    { status: 'CANCELLED', labelKey: 'deliveries.cancel' },
  ],
  DELIVERED: [],
  RETURNED: [],
  CANCELLED: [],
};

function statusClass(status: string): string {
  switch (status) {
    case 'DELIVERED':
      return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200';
    case 'ON_THE_WAY':
    case 'PICKED_UP':
      return 'bg-sky-100 text-sky-800 dark:bg-sky-900 dark:text-sky-200';
    case 'ASSIGNED':
      return 'bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200';
    case 'FAILED':
    case 'CANCELLED':
      return 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200';
    case 'RETURNED':
      return 'bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200';
    default:
      return 'bg-muted text-muted-foreground';
  }
}

const num = (v: string) => (v.trim() === '' ? undefined : Number(v));

export default function DeliveriesPage() {
  const ready = useProtected();
  const { t } = useLang();
  const queryClient = useQueryClient();
  const shellBranchId = useSessionStore((s) => s.branchId);
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [branchId, setBranchId] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [address, setAddress] = useState('');
  const [area, setArea] = useState('');
  const [city, setCity] = useState('');
  const [itemsNote, setItemsNote] = useState('');
  const [charge, setCharge] = useState('');
  const [codAmount, setCodAmount] = useState('');
  const [riderEmployeeId, setRiderEmployeeId] = useState('');
  const [riderName, setRiderName] = useState('');
  const [riderPhone, setRiderPhone] = useState('');
  const [scheduledAt, setScheduledAt] = useState('');
  const [timeSlot, setTimeSlot] = useState('');
  const [note, setNote] = useState('');

  const [codCollect, setCodCollect] = useState('');
  const [codMethod, setCodMethod] = useState('CASH');
  const [proofNote, setProofNote] = useState('');
  const [failureReason, setFailureReason] = useState('');
  const [assignRiderId, setAssignRiderId] = useState('');
  const [assignRiderName, setAssignRiderName] = useState('');
  const [assignRiderPhone, setAssignRiderPhone] = useState('');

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

  const list = useQuery({
    queryKey: ['deliveries', statusFilter, search],
    queryFn: () =>
      api.deliveries({ status: statusFilter || undefined, search: search || undefined }),
    enabled: ready,
  });
  const summary = useQuery({
    queryKey: ['deliveries-summary'],
    queryFn: () => api.deliverySummary(),
    enabled: ready,
  });
  const settlements = useQuery({
    queryKey: ['delivery-settlements'],
    queryFn: () => api.deliverySettlements(),
    enabled: ready,
  });
  const detail = useQuery({
    queryKey: ['delivery', selectedId],
    queryFn: () => api.delivery(selectedId!),
    enabled: ready && Boolean(selectedId),
  });
  const employees = useQuery({
    queryKey: ['employees-delivery'],
    queryFn: () => api.employees({ status: 'ACTIVE' }),
    enabled: ready,
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['deliveries'] });
    queryClient.invalidateQueries({ queryKey: ['delivery'] });
    queryClient.invalidateQueries({ queryKey: ['deliveries-summary'] });
    queryClient.invalidateQueries({ queryKey: ['delivery-settlements'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard', 'deliveries'] });
  };
  const onError = (e: Error) => setError(e.message);

  const create = useMutation({
    mutationFn: (input: DeliveryInput) => api.createDelivery(input),
    onSuccess: (d) => {
      setNotice(`${t('deliveries.title')} ${d.number}`);
      setError(null);
      setShowForm(false);
      setSelectedId(d.id);
      invalidate();
    },
    onError,
  });
  const setStatus = useMutation({
    mutationFn: (input: Parameters<typeof api.setDeliveryStatus>[1]) =>
      api.setDeliveryStatus(selectedId!, input),
    onSuccess: () => {
      setError(null);
      setCodCollect('');
      invalidate();
    },
    onError,
  });
  const collect = useMutation({
    mutationFn: () =>
      api.collectDeliveryCod(selectedId!, { amount: Number(codCollect), method: codMethod }),
    onSuccess: () => {
      setError(null);
      setCodCollect('');
      invalidate();
    },
    onError,
  });
  const settle = useMutation({
    mutationFn: (ids: string[]) => api.settleDeliveryCod(ids),
    onSuccess: () => {
      setError(null);
      invalidate();
    },
    onError,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteDelivery(id),
    onSuccess: () => {
      setSelectedId(null);
      invalidate();
    },
    onError,
  });

  const d: Delivery | undefined = detail.data;
  const customerWa = d
    ? whatsAppLink(
        d.customerPhone,
        `Assalamu alaikum ${d.customerName}, your delivery ${d.number} from ${d.business?.name ?? 'our shop'} is ${d.status.replaceAll('_', ' ').toLowerCase()}.${Number(d.codPendingAmount) > 0 ? ` COD to pay: ${formatMoney(d.codPendingAmount)}.` : ''}`,
      )
    : null;
  const riderWa = d
    ? whatsAppLink(
        d.riderPhone,
        `Delivery ${d.number}: ${d.customerName}, ${d.customerPhone ?? ''}, ${d.address}${d.area ? `, ${d.area}` : ''}. COD: ${formatMoney(d.codPendingAmount)}.${d.itemsNote ? ` ${d.itemsNote}` : ''}`,
      )
    : null;

  const submitCreate = () => {
    create.mutate({
      branchId,
      customerName: customerName.trim() || undefined,
      customerPhone: customerPhone.trim() || undefined,
      address: address.trim(),
      area: area.trim() || undefined,
      city: city.trim() || undefined,
      itemsNote: itemsNote.trim() || undefined,
      deliveryCharge: num(charge),
      codAmount: num(codAmount),
      riderEmployeeId: riderEmployeeId || undefined,
      riderName: riderName.trim() || undefined,
      riderPhone: riderPhone.trim() || undefined,
      scheduledAt: scheduledAt ? new Date(scheduledAt).toISOString() : undefined,
      timeSlot: timeSlot.trim() || undefined,
      note: note.trim() || undefined,
    });
  };

  const doStatus = (status: string) => {
    setStatus.mutate({
      status,
      ...(status === 'ASSIGNED'
        ? {
            riderEmployeeId: assignRiderId || undefined,
            riderName: assignRiderName.trim() || undefined,
            riderPhone: assignRiderPhone.trim() || undefined,
          }
        : {}),
      ...(status === 'DELIVERED'
        ? {
            proofNote: proofNote.trim() || undefined,
            codCollectedAmount: num(codCollect),
            codMethod,
          }
        : {}),
      ...(status === 'FAILED' ? { failureReason: failureReason.trim() || undefined } : {}),
    });
  };

  return (
    <AppShell>
      <div className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3 print:hidden">
          <div>
            <h1 className="flex items-center gap-2 text-xl font-semibold">
              <Bike className="h-5 w-5" /> {t('deliveries.title')}
            </h1>
            <p className="text-sm text-muted-foreground">{t('deliveries.subtitle')}</p>
          </div>
          <Button onClick={() => setShowForm((v) => !v)}>
            {showForm ? <X className="mr-1 h-4 w-4" /> : <Plus className="mr-1 h-4 w-4" />}
            {t('deliveries.new')}
          </Button>
        </div>
        {notice && <p className="text-sm text-emerald-600 print:hidden">{notice}</p>}
        {error && <p className="text-sm text-red-600 print:hidden">{error}</p>}
        {list.isError && (
          <p className="text-sm text-red-600 print:hidden">{t('deliveries.loadError')}</p>
        )}

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 print:hidden">
          {[
            [t('deliveries.summaryPending'), String(summary.data?.pending ?? 0)],
            [t('deliveries.summaryOnWay'), String(summary.data?.onTheWay ?? 0)],
            [t('dash.codPending'), formatMoney(summary.data?.codPending ?? '0')],
            [t('dash.codUnsettled'), formatMoney(summary.data?.codUnsettled ?? '0')],
          ].map(([label, value]) => (
            <div key={label} className="rounded-xl border bg-card p-4">
              <p className="text-xs text-muted-foreground">{label}</p>
              <p className="mt-1 text-lg font-semibold">{value}</p>
            </div>
          ))}
        </div>

        {showForm && (
          <section className="space-y-3 rounded-xl border bg-card p-4 print:hidden">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <div className="space-y-1">
                <Label>{t('deliveries.customerName')}</Label>
                <Input value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label>{t('deliveries.customerPhone')}</Label>
                <Input value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} />
              </div>
              <div className="space-y-1 sm:col-span-2">
                <Label>{t('deliveries.address')}</Label>
                <Input value={address} onChange={(e) => setAddress(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label>{t('deliveries.area')}</Label>
                <Input value={area} onChange={(e) => setArea(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label>{t('deliveries.city')}</Label>
                <Input value={city} onChange={(e) => setCity(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label>{t('deliveries.itemsNote')}</Label>
                <Input value={itemsNote} onChange={(e) => setItemsNote(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label>{t('deliveries.charge')}</Label>
                <Input
                  type="number"
                  min="0"
                  value={charge}
                  onChange={(e) => setCharge(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label>{t('deliveries.codAmount')}</Label>
                <Input
                  type="number"
                  min="0"
                  value={codAmount}
                  onChange={(e) => setCodAmount(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label>{t('deliveries.riderEmployee')}</Label>
                <select
                  className={selectClass}
                  value={riderEmployeeId}
                  onChange={(e) => setRiderEmployeeId(e.target.value)}
                >
                  <option value="">{t('deliveries.noRider')}</option>
                  {(employees.data?.items ?? []).map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label>{t('deliveries.riderName')}</Label>
                <Input value={riderName} onChange={(e) => setRiderName(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label>{t('deliveries.riderPhone')}</Label>
                <Input value={riderPhone} onChange={(e) => setRiderPhone(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label>{t('deliveries.scheduledAt')}</Label>
                <Input
                  type="datetime-local"
                  value={scheduledAt}
                  onChange={(e) => setScheduledAt(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label>{t('deliveries.timeSlot')}</Label>
                <Input value={timeSlot} onChange={(e) => setTimeSlot(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label>{t('deliveries.note')}</Label>
                <Input value={note} onChange={(e) => setNote(e.target.value)} />
              </div>
            </div>
            <Button
              onClick={submitCreate}
              disabled={create.isPending || !branchId || !address.trim() || !customerName.trim()}
            >
              {t('deliveries.create')}
            </Button>
          </section>
        )}

        <section className="space-y-3 rounded-xl border bg-card p-4 print:hidden">
          <h2 className="font-semibold">{t('deliveries.settlements')}</h2>
          <p className="text-sm text-muted-foreground">{t('deliveries.settlementsHint')}</p>
          {(settlements.data?.riders.length ?? 0) === 0 ? (
            <p className="text-sm text-muted-foreground">{t('deliveries.noUnsettled')}</p>
          ) : (
            <ul className="divide-y">
              {settlements.data!.riders.map((r) => (
                <li key={r.riderKey} className="flex flex-wrap items-center gap-2 py-2.5 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{r.riderName}</span>
                    <span className="block text-xs text-muted-foreground">
                      {r.deliveries.map((x) => x.number).join(', ')}
                      {r.riderPhone ? ` · ${r.riderPhone}` : ''}
                    </span>
                  </span>
                  <span className="font-semibold">{formatMoney(r.totalUnsettled)}</span>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={settle.isPending}
                    onClick={() => settle.mutate(r.deliveries.map((x) => x.id))}
                  >
                    {t('deliveries.settleAll')}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="flex flex-wrap gap-2 print:hidden">
          <Input
            className="min-w-52 flex-1"
            placeholder={t('deliveries.searchPh')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select
            className={`${selectClass} w-auto`}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="">{t('deliveries.allStatuses')}</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`deliveries.status.${s}` as I18nKey)}
              </option>
            ))}
          </select>
        </div>

        <section className="overflow-x-auto rounded-xl border bg-card print:hidden">
          <table className="w-full min-w-[760px] text-sm">
            <thead>
              <tr className="border-b text-left text-xs text-muted-foreground">
                <th className="p-3">{t('deliveries.number')}</th>
                <th className="p-3">{t('deliveries.customer')}</th>
                <th className="p-3">{t('deliveries.rider')}</th>
                <th className="p-3">{t('deliveries.cod')}</th>
                <th className="p-3">{t('deliveries.scheduled')}</th>
                <th className="p-3">{t('deliveries.allStatuses')}</th>
              </tr>
            </thead>
            <tbody>
              {(list.data?.items ?? []).map((row) => (
                <tr
                  key={row.id}
                  className={`cursor-pointer border-b last:border-0 hover:bg-muted/50 ${selectedId === row.id ? 'bg-muted/60' : ''}`}
                  onClick={() => setSelectedId(row.id)}
                >
                  <td className="p-3 font-medium">
                    {row.number}
                    {row.sale && (
                      <span className="block text-xs text-muted-foreground">
                        {row.sale.invoiceNo}
                      </span>
                    )}
                    {row.orderRequest && (
                      <span className="block text-xs text-muted-foreground">
                        {row.orderRequest.number}
                      </span>
                    )}
                  </td>
                  <td className="p-3">
                    {row.customerName}
                    <span className="block text-xs text-muted-foreground">
                      {row.customerPhone ?? ''} {row.area ? `· ${row.area}` : ''}
                    </span>
                  </td>
                  <td className="p-3">{row.riderName ?? '—'}</td>
                  <td className="p-3">
                    {formatMoney(row.codAmount)}
                    <span className="block text-xs text-muted-foreground">
                      {t('deliveries.collected')} {formatMoney(row.codCollectedAmount)}
                    </span>
                  </td>
                  <td className="p-3">
                    {row.scheduledAt ? formatDhakaDateTime(row.scheduledAt) : '—'}
                    {row.timeSlot && (
                      <span className="block text-xs text-muted-foreground">{row.timeSlot}</span>
                    )}
                  </td>
                  <td className="p-3">
                    <span
                      className={`rounded-full px-2.5 py-1 text-xs font-semibold ${statusClass(row.status)}`}
                    >
                      {t(`deliveries.status.${row.status}` as I18nKey)}
                    </span>
                  </td>
                </tr>
              ))}
              {(list.data?.items.length ?? 0) === 0 && !list.isLoading && (
                <tr>
                  <td colSpan={6} className="p-4 text-muted-foreground">
                    {t('deliveries.empty')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </section>

        {d && (
          <section className="space-y-4 rounded-xl border bg-card p-4">
            <div className="flex flex-wrap items-start justify-between gap-3 print:hidden">
              <div>
                <h2 className="text-lg font-semibold">
                  {d.number} · {d.customerName}
                </h2>
                <p className="text-sm text-muted-foreground">
                  {d.address}
                  {d.area ? `, ${d.area}` : ''}
                  {d.city ? `, ${d.city}` : ''}
                  {d.customerPhone ? ` · ${d.customerPhone}` : ''}
                </p>
                <p className="text-sm text-muted-foreground">
                  {t('deliveries.charge')}: {formatMoney(d.deliveryCharge)} · {t('deliveries.cod')}:{' '}
                  {formatMoney(d.codAmount)} · {t('deliveries.collected')}:{' '}
                  {formatMoney(d.codCollectedAmount)} · {t('deliveries.pendingCod')}:{' '}
                  {formatMoney(d.codPendingAmount)}
                  {Number(d.codUnsettledAmount) > 0
                    ? ` · ${t('deliveries.unsettled')}: ${formatMoney(d.codUnsettledAmount)}`
                    : ''}
                </p>
                {d.itemsNote && <p className="text-sm">{d.itemsNote}</p>}
                {d.sale && (
                  <p className="text-sm text-muted-foreground">
                    {d.sale.invoiceNo} · {formatMoney(d.sale.totalAmount)}
                  </p>
                )}
              </div>
              <span
                className={`rounded-full px-2.5 py-1 text-xs font-semibold ${statusClass(d.status)}`}
              >
                {t(`deliveries.status.${d.status}` as I18nKey)}
              </span>
            </div>

            <div className="flex flex-wrap items-end gap-2 print:hidden">
              {(NEXT_ACTIONS[d.status] ?? []).map((a) => (
                <Button
                  key={a.status}
                  size="sm"
                  variant={a.status === 'DELIVERED' ? 'default' : 'outline'}
                  disabled={setStatus.isPending}
                  onClick={() => doStatus(a.status)}
                >
                  {t(a.labelKey)}
                </Button>
              ))}
              <Button size="sm" variant="outline" onClick={() => window.print()}>
                <Printer className="mr-1 h-4 w-4" /> {t('deliveries.printLabel')}
              </Button>
              {customerWa && (
                <Button size="sm" variant="outline" asChild>
                  <a href={customerWa} target="_blank" rel="noreferrer">
                    <MessageCircle className="mr-1 h-4 w-4" /> {t('deliveries.whatsappCustomer')}
                  </a>
                </Button>
              )}
              {riderWa && (
                <Button size="sm" variant="outline" asChild>
                  <a href={riderWa} target="_blank" rel="noreferrer">
                    <MessageCircle className="mr-1 h-4 w-4" /> {t('deliveries.whatsappRider')}
                  </a>
                </Button>
              )}
              {['PENDING', 'CANCELLED', 'FAILED'].includes(d.status) &&
                Number(d.codCollectedAmount) === 0 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate(d.id)}
                  >
                    <Trash2 className="mr-1 h-4 w-4" /> {t('deliveries.delete')}
                  </Button>
                )}
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 print:hidden">
              <div className="space-y-1">
                <Label>{t('deliveries.riderEmployee')}</Label>
                <select
                  className={selectClass}
                  value={assignRiderId}
                  onChange={(e) => setAssignRiderId(e.target.value)}
                >
                  <option value="">{t('deliveries.noRider')}</option>
                  {(employees.data?.items ?? []).map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label>{t('deliveries.riderName')}</Label>
                <Input
                  value={assignRiderName}
                  onChange={(e) => setAssignRiderName(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label>{t('deliveries.riderPhone')}</Label>
                <Input
                  value={assignRiderPhone}
                  onChange={(e) => setAssignRiderPhone(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label>{t('deliveries.codCollectAmount')}</Label>
                <Input
                  type="number"
                  min="0"
                  value={codCollect}
                  placeholder={d.codPendingAmount}
                  onChange={(e) => setCodCollect(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label>{t('deliveries.codMethod')}</Label>
                <select
                  className={selectClass}
                  value={codMethod}
                  onChange={(e) => setCodMethod(e.target.value)}
                >
                  {METHODS.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label>{t('deliveries.proofNote')}</Label>
                <Input value={proofNote} onChange={(e) => setProofNote(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label>{t('deliveries.failureReason')}</Label>
                <Input value={failureReason} onChange={(e) => setFailureReason(e.target.value)} />
              </div>
              <div className="flex items-end">
                <Button
                  variant="outline"
                  disabled={collect.isPending || !codCollect || Number(codCollect) <= 0}
                  onClick={() => collect.mutate()}
                >
                  {t('deliveries.collectCod')}
                </Button>
              </div>
            </div>

            {/* Printable delivery label */}
            <div className="hidden print:block">
              <div className="max-w-md space-y-2 border-2 border-black p-4 text-black">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-lg font-bold">{d.business?.name ?? ''}</p>
                    <p className="text-sm">{d.business?.phone ?? ''}</p>
                    <p className="text-sm font-semibold">{d.number}</p>
                    {d.sale && <p className="text-sm">{d.sale.invoiceNo}</p>}
                  </div>
                  <QRCode
                    value={`${d.number}|${d.customerName}|${d.customerPhone ?? ''}|COD ${d.codPendingAmount}`}
                    size={96}
                  />
                </div>
                <p className="text-xs uppercase">{t('deliveries.labelTo')}</p>
                <p className="text-xl font-bold">{d.customerName}</p>
                <p className="text-base">{d.customerPhone ?? ''}</p>
                <p className="text-base">
                  {d.address}
                  {d.area ? `, ${d.area}` : ''}
                  {d.city ? `, ${d.city}` : ''}
                </p>
                {d.itemsNote && <p className="text-sm">{d.itemsNote}</p>}
                {Number(d.codPendingAmount) > 0 && (
                  <p className="border border-black p-2 text-center text-xl font-bold">
                    {t('deliveries.labelCod')}: {formatMoney(d.codPendingAmount)}
                  </p>
                )}
                <p className="text-sm">
                  {t('deliveries.rider')}: {d.riderName ?? ''} {d.riderPhone ?? ''}
                </p>
              </div>
            </div>
          </section>
        )}
      </div>
    </AppShell>
  );
}
