'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageCircle, Plus, Printer, Trash2, Wrench, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import QRCode from 'react-qr-code';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type ServiceJob, type ServiceJobInput } from '@/lib/api';
import { formatMoney } from '@/lib/billing-format';
import { formatDhakaDate, formatDhakaDateTime } from '@/lib/datetime';
import { useLang, type I18nKey } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { whatsAppLink } from '@/lib/whatsapp';
import { useSessionStore } from '@/stores/session';

const selectClass =
  'flex h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

const STATUSES = [
  'RECEIVED',
  'DIAGNOSING',
  'REPAIRING',
  'READY',
  'DELIVERED',
  'CANCELLED',
] as const;
const METHODS = ['CASH', 'BKASH', 'NAGAD', 'ROCKET', 'CARD', 'BANK'] as const;

function statusClass(status: string): string {
  switch (status) {
    case 'READY':
      return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200';
    case 'DELIVERED':
      return 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200';
    case 'REPAIRING':
    case 'DIAGNOSING':
      return 'bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200';
    case 'CANCELLED':
      return 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200';
    default:
      return 'bg-muted text-muted-foreground';
  }
}

const num = (v: string) => (v.trim() === '' ? undefined : Number(v));

export default function ServiceJobsPage() {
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

  // Form state
  const [branchId, setBranchId] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [device, setDevice] = useState('');
  const [brand, setBrand] = useState('');
  const [model, setModel] = useState('');
  const [imeiSerial, setImeiSerial] = useState('');
  const [problem, setProblem] = useState('');
  const [accessories, setAccessories] = useState('');
  const [diagnosis, setDiagnosis] = useState('');
  const [technicianId, setTechnicianId] = useState('');
  const [estimatedCost, setEstimatedCost] = useState('');
  const [advanceAmount, setAdvanceAmount] = useState('');
  const [advanceMethod, setAdvanceMethod] = useState('CASH');
  const [finalCost, setFinalCost] = useState('');
  const [partsCost, setPartsCost] = useState('');
  const [promisedAt, setPromisedAt] = useState('');
  const [note, setNote] = useState('');

  // Detail actions
  const [collectAmount, setCollectAmount] = useState('');
  const [collectMethod, setCollectMethod] = useState('CASH');
  const [deliveredTo, setDeliveredTo] = useState('');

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
    queryKey: ['service-jobs', statusFilter, search],
    queryFn: () =>
      api.serviceJobs({ status: statusFilter || undefined, search: search || undefined }),
    enabled: ready,
  });
  const detail = useQuery({
    queryKey: ['service-job', selectedId],
    queryFn: () => api.serviceJob(selectedId!),
    enabled: ready && Boolean(selectedId),
  });
  const customers = useQuery({
    queryKey: ['customers-service'],
    queryFn: () => api.customers(),
    enabled: ready && showForm,
  });
  const employees = useQuery({
    queryKey: ['employees-service'],
    queryFn: () => api.employees({ status: 'ACTIVE' }),
    enabled: ready && showForm,
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['service-jobs'] });
    queryClient.invalidateQueries({ queryKey: ['service-job'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard', 'service-jobs'] });
  };
  const onError = (e: Error) => setError(e.message);

  const save = useMutation({
    mutationFn: (input: ServiceJobInput) =>
      editingId ? api.updateServiceJob(editingId, input) : api.createServiceJob(input),
    onSuccess: (j) => {
      setNotice(`${t('serviceJobs.saved')} ${j.number}`);
      setError(null);
      setShowForm(false);
      setEditingId(null);
      setSelectedId(j.id);
      invalidate();
    },
    onError,
  });
  const setStatus = useMutation({
    mutationFn: (input: Parameters<typeof api.setServiceJobStatus>[1]) =>
      api.setServiceJobStatus(selectedId!, input),
    onSuccess: () => {
      setError(null);
      setCollectAmount('');
      setDeliveredTo('');
      invalidate();
    },
    onError,
  });
  const collect = useMutation({
    mutationFn: () =>
      api.collectServiceJobPayment(selectedId!, {
        amount: Number(collectAmount),
        method: collectMethod,
      }),
    onSuccess: () => {
      setError(null);
      setCollectAmount('');
      invalidate();
    },
    onError,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteServiceJob(id),
    onSuccess: () => {
      setSelectedId(null);
      setError(null);
      invalidate();
    },
    onError,
  });

  const startNew = () => {
    setEditingId(null);
    setCustomerId('');
    setCustomerName('');
    setCustomerPhone('');
    setDevice('');
    setBrand('');
    setModel('');
    setImeiSerial('');
    setProblem('');
    setAccessories('');
    setDiagnosis('');
    setTechnicianId('');
    setEstimatedCost('');
    setAdvanceAmount('');
    setAdvanceMethod('CASH');
    setFinalCost('');
    setPartsCost('');
    setPromisedAt('');
    setNote('');
    setShowForm(true);
  };

  const startEdit = (j: ServiceJob) => {
    setEditingId(j.id);
    setBranchId(j.branchId);
    setCustomerId(j.customerId ?? '');
    setCustomerName(j.customerId ? '' : j.customerName);
    setCustomerPhone(j.customerId ? '' : (j.customerPhone ?? ''));
    setDevice(j.device);
    setBrand(j.brand ?? '');
    setModel(j.model ?? '');
    setImeiSerial(j.imeiSerial ?? '');
    setProblem(j.problem);
    setAccessories(j.accessories ?? '');
    setDiagnosis(j.diagnosis ?? '');
    setTechnicianId(j.technicianId ?? '');
    setEstimatedCost(String(Number(j.estimatedCost) || ''));
    setAdvanceAmount('');
    setFinalCost(j.finalCost ? String(Number(j.finalCost)) : '');
    setPartsCost(String(Number(j.partsCost) || ''));
    setPromisedAt(j.promisedAt ? j.promisedAt.slice(0, 10) : '');
    setNote(j.note ?? '');
    setShowForm(true);
  };

  const submit = () => {
    if (!device.trim() || !problem.trim()) return;
    if (!editingId && !branchId) return;
    save.mutate({
      branchId: editingId ? undefined : branchId,
      customerId: editingId ? undefined : customerId || undefined,
      customerName: customerId && !editingId ? undefined : customerName.trim() || undefined,
      customerPhone: customerId && !editingId ? undefined : customerPhone.trim() || undefined,
      device: device.trim(),
      brand: brand.trim() || undefined,
      model: model.trim() || undefined,
      imeiSerial: imeiSerial.trim() || undefined,
      problem: problem.trim(),
      accessories: accessories.trim() || undefined,
      diagnosis: diagnosis.trim() || undefined,
      technicianId: technicianId || (editingId ? '' : undefined),
      estimatedCost: num(estimatedCost),
      advanceAmount: editingId ? undefined : num(advanceAmount),
      advanceMethod: editingId ? undefined : advanceMethod,
      finalCost: num(finalCost),
      partsCost: num(partsCost),
      promisedAt: promisedAt ? new Date(`${promisedAt}T23:59:59+06:00`).toISOString() : undefined,
      note: note.trim() || undefined,
    });
  };

  const j = detail.data;
  const statusLabel = (status: string) => t(`serviceJobs.status.${status}` as I18nKey);
  const qrPayload = j
    ? [
        j.business?.name ?? '',
        `Job: ${j.number}`,
        `Customer: ${j.customerName}${j.customerPhone ? ` (${j.customerPhone})` : ''}`,
        `Device: ${[j.brand, j.model, j.device].filter(Boolean).join(' ')}`,
        j.imeiSerial ? `IMEI/Serial: ${j.imeiSerial}` : '',
        `Status: ${j.status}`,
        `Bill: ${formatMoney(j.billAmount)}, Paid: ${formatMoney(j.paidAmount)}, Due: ${formatMoney(j.balanceDue)}`,
      ]
        .filter(Boolean)
        .join('\n')
    : '';
  const waText = j
    ? `${j.business?.name ?? ''}: ${j.number} ${[j.brand, j.model, j.device].filter(Boolean).join(' ')} — ${t('serviceJobs.waStatus')}: ${statusLabel(j.status)}${j.status === 'READY' ? ` (${t('serviceJobs.waReady')})` : ''}. ${t('serviceJobs.waBalance')}: ${formatMoney(j.balanceDue)}`
    : '';
  const waLink = j ? whatsAppLink(j.customerPhone, waText) : null;

  const field = (label: string, node: React.ReactNode, span = false) => (
    <div className={`min-w-0 space-y-1 ${span ? 'sm:col-span-2' : ''}`}>
      <Label>{label}</Label>
      {node}
    </div>
  );

  return (
    <AppShell>
      <div className="space-y-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3 print:hidden">
          <div>
            <h1 className="flex items-center gap-2 text-xl font-semibold">
              <Wrench className="h-5 w-5" /> {t('serviceJobs.title')}
            </h1>
            <p className="text-sm text-muted-foreground">{t('serviceJobs.subtitle')}</p>
          </div>
          <Button onClick={startNew}>
            <Plus className="mr-2 h-4 w-4" /> {t('serviceJobs.new')}
          </Button>
        </div>

        {notice && <p className="text-sm text-emerald-600 print:hidden">{notice}</p>}
        {error && <p className="text-sm text-red-600 print:hidden">{error}</p>}
        {list.isError && (
          <p className="text-sm text-red-600 print:hidden">{t('serviceJobs.loadError')}</p>
        )}

        {showForm && (
          <section className="space-y-3 rounded-xl border bg-card p-4 print:hidden">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold">
                {editingId ? t('serviceJobs.edit') : t('serviceJobs.new')}
              </h2>
              <Button size="sm" variant="ghost" onClick={() => setShowForm(false)}>
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {!editingId &&
                field(
                  t('serviceJobs.branch'),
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
                  </select>,
                )}
              {!editingId &&
                field(
                  t('serviceJobs.customer'),
                  <select
                    className={selectClass}
                    value={customerId}
                    onChange={(e) => setCustomerId(e.target.value)}
                  >
                    <option value="">{t('serviceJobs.walkIn')}</option>
                    {(customers.data?.items ?? []).map((cust) => (
                      <option key={cust.id} value={cust.id}>
                        {cust.name}
                        {cust.phone ? ` (${cust.phone})` : ''}
                      </option>
                    ))}
                  </select>,
                )}
              {(!customerId || editingId) && (
                <>
                  {field(
                    t('serviceJobs.customerName'),
                    <Input
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                    />,
                  )}
                  {field(
                    t('serviceJobs.customerPhone'),
                    <Input
                      value={customerPhone}
                      onChange={(e) => setCustomerPhone(e.target.value)}
                      inputMode="tel"
                    />,
                  )}
                </>
              )}
              {field(
                t('serviceJobs.device'),
                <Input
                  value={device}
                  onChange={(e) => setDevice(e.target.value)}
                  placeholder="Smartphone / Laptop / TV"
                />,
              )}
              {field(
                t('serviceJobs.brand'),
                <Input value={brand} onChange={(e) => setBrand(e.target.value)} />,
              )}
              {field(
                t('serviceJobs.model'),
                <Input value={model} onChange={(e) => setModel(e.target.value)} />,
              )}
              {field(
                t('serviceJobs.imeiSerial'),
                <Input value={imeiSerial} onChange={(e) => setImeiSerial(e.target.value)} />,
              )}
              {field(
                t('serviceJobs.problem'),
                <Input value={problem} onChange={(e) => setProblem(e.target.value)} />,
                true,
              )}
              {field(
                t('serviceJobs.accessories'),
                <Input value={accessories} onChange={(e) => setAccessories(e.target.value)} />,
              )}
              {field(
                t('serviceJobs.technician'),
                <select
                  className={selectClass}
                  value={technicianId}
                  onChange={(e) => setTechnicianId(e.target.value)}
                >
                  <option value="">{t('serviceJobs.noTechnician')}</option>
                  {(employees.data?.items ?? []).map((emp) => (
                    <option key={emp.id} value={emp.id}>
                      {emp.name}
                    </option>
                  ))}
                </select>,
              )}
              {field(
                t('serviceJobs.estimatedCost'),
                <Input
                  type="number"
                  min="0"
                  step="any"
                  value={estimatedCost}
                  onChange={(e) => setEstimatedCost(e.target.value)}
                />,
              )}
              {!editingId && (
                <>
                  {field(
                    t('serviceJobs.advance'),
                    <Input
                      type="number"
                      min="0"
                      step="any"
                      value={advanceAmount}
                      onChange={(e) => setAdvanceAmount(e.target.value)}
                    />,
                  )}
                  {field(
                    t('serviceJobs.advanceMethod'),
                    <select
                      className={selectClass}
                      value={advanceMethod}
                      onChange={(e) => setAdvanceMethod(e.target.value)}
                    >
                      {METHODS.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>,
                  )}
                </>
              )}
              {editingId && (
                <>
                  {field(
                    t('serviceJobs.finalCost'),
                    <Input
                      type="number"
                      min="0"
                      step="any"
                      value={finalCost}
                      onChange={(e) => setFinalCost(e.target.value)}
                    />,
                  )}
                  {field(
                    t('serviceJobs.partsCost'),
                    <Input
                      type="number"
                      min="0"
                      step="any"
                      value={partsCost}
                      onChange={(e) => setPartsCost(e.target.value)}
                    />,
                  )}
                  {field(
                    t('serviceJobs.diagnosis'),
                    <Input value={diagnosis} onChange={(e) => setDiagnosis(e.target.value)} />,
                    true,
                  )}
                </>
              )}
              {field(
                t('serviceJobs.promisedAt'),
                <Input
                  type="date"
                  value={promisedAt}
                  onChange={(e) => setPromisedAt(e.target.value)}
                />,
              )}
              {field(
                t('serviceJobs.note'),
                <Input value={note} onChange={(e) => setNote(e.target.value)} />,
              )}
            </div>
            <div className="flex justify-end">
              <Button
                onClick={submit}
                disabled={save.isPending || !device.trim() || !problem.trim()}
              >
                {save.isPending ? t('serviceJobs.saving') : t('serviceJobs.save')}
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
              aria-label={t('serviceJobs.status')}
            >
              <option value="">{t('serviceJobs.allStatuses')}</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {statusLabel(s)}
                </option>
              ))}
            </select>
            <Input
              className="sm:w-64"
              placeholder={`${t('serviceJobs.number')} / ${t('serviceJobs.customerPhone')} / IMEI`}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="overflow-x-auto rounded-xl border bg-card">
            <table className="w-full min-w-[44rem] text-sm">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="p-3">{t('serviceJobs.number')}</th>
                  <th className="p-3">{t('serviceJobs.customer')}</th>
                  <th className="p-3">{t('serviceJobs.device')}</th>
                  <th className="p-3">{t('serviceJobs.status')}</th>
                  <th className="p-3">{t('serviceJobs.promisedAt')}</th>
                  <th className="p-3 text-right">{t('serviceJobs.balanceDue')}</th>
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
                    <td className="p-3">
                      {row.customerName}
                      {row.customerPhone ? (
                        <span className="block text-xs text-muted-foreground">
                          {row.customerPhone}
                        </span>
                      ) : null}
                    </td>
                    <td className="p-3">
                      {[row.brand, row.model, row.device].filter(Boolean).join(' ')}
                    </td>
                    <td className="p-3">
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusClass(row.status)}`}
                      >
                        {statusLabel(row.status)}
                      </span>
                      {row.isOverdue && (
                        <span className="ml-1 rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-800 dark:bg-red-900 dark:text-red-200">
                          {t('serviceJobs.overdue')}
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap p-3">
                      {row.promisedAt ? formatDhakaDate(row.promisedAt) : '—'}
                    </td>
                    <td className="p-3 text-right font-medium">{formatMoney(row.balanceDue)}</td>
                  </tr>
                ))}
                {list.data && list.data.items.length === 0 && (
                  <tr>
                    <td colSpan={6} className="p-6 text-center text-muted-foreground">
                      {t('serviceJobs.empty')}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        {j && (
          <section className="space-y-4 rounded-xl border bg-card p-4 sm:p-6">
            <div className="flex flex-wrap items-end gap-2 print:hidden">
              <Button size="sm" variant="outline" onClick={() => window.print()}>
                <Printer className="mr-1 h-4 w-4" /> {t('serviceJobs.print')}
              </Button>
              {waLink && (
                <Button size="sm" variant="outline" asChild>
                  <a href={waLink} target="_blank" rel="noreferrer">
                    <MessageCircle className="mr-1 h-4 w-4" /> {t('serviceJobs.whatsapp')}
                  </a>
                </Button>
              )}
              {j.status !== 'DELIVERED' && j.status !== 'CANCELLED' && (
                <Button size="sm" variant="outline" onClick={() => startEdit(j)}>
                  {t('serviceJobs.edit')}
                </Button>
              )}
              {j.status === 'RECEIVED' && (
                <Button size="sm" onClick={() => setStatus.mutate({ status: 'DIAGNOSING' })}>
                  {t('serviceJobs.markDiagnosing')}
                </Button>
              )}
              {(j.status === 'RECEIVED' || j.status === 'DIAGNOSING') && (
                <Button size="sm" onClick={() => setStatus.mutate({ status: 'REPAIRING' })}>
                  {t('serviceJobs.markRepairing')}
                </Button>
              )}
              {['RECEIVED', 'DIAGNOSING', 'REPAIRING'].includes(j.status) && (
                <Button size="sm" onClick={() => setStatus.mutate({ status: 'READY' })}>
                  {t('serviceJobs.markReady')}
                </Button>
              )}
              {j.status === 'READY' && (
                <>
                  <div className="min-w-0 space-y-1">
                    <Label>{t('serviceJobs.deliveredTo')}</Label>
                    <Input
                      className="w-44"
                      value={deliveredTo}
                      onChange={(e) => setDeliveredTo(e.target.value)}
                    />
                  </div>
                  <Button
                    size="sm"
                    onClick={() =>
                      setStatus.mutate({
                        status: 'DELIVERED',
                        deliveredTo: deliveredTo.trim() || undefined,
                        paymentAmount: num(collectAmount),
                        paymentMethod: collectMethod,
                      })
                    }
                  >
                    {t('serviceJobs.markDelivered')}
                  </Button>
                </>
              )}
              {j.status !== 'DELIVERED' && j.status !== 'CANCELLED' && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    if (window.confirm(t('serviceJobs.confirmCancel')))
                      setStatus.mutate({ status: 'CANCELLED' });
                  }}
                >
                  {t('serviceJobs.cancel')}
                </Button>
              )}
              {(j.status === 'CANCELLED' ||
                (j.status !== 'DELIVERED' && Number(j.paidAmount) === 0)) && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-red-600"
                  onClick={() => {
                    if (window.confirm(t('serviceJobs.confirmDelete'))) remove.mutate(j.id);
                  }}
                >
                  <Trash2 className="mr-1 h-4 w-4" /> {t('serviceJobs.delete')}
                </Button>
              )}
            </div>

            {j.status !== 'CANCELLED' && Number(j.balanceDue) > 0 && (
              <div className="flex flex-wrap items-end gap-2 print:hidden">
                <div className="min-w-0 space-y-1">
                  <Label>{t('serviceJobs.collectAmount')}</Label>
                  <Input
                    className="w-36"
                    type="number"
                    min="0"
                    step="any"
                    placeholder={String(Number(j.balanceDue))}
                    value={collectAmount}
                    onChange={(e) => setCollectAmount(e.target.value)}
                  />
                </div>
                <div className="min-w-0 space-y-1">
                  <Label>{t('serviceJobs.method')}</Label>
                  <select
                    className={`${selectClass} w-32`}
                    value={collectMethod}
                    onChange={(e) => setCollectMethod(e.target.value)}
                  >
                    {METHODS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={collect.isPending || !(Number(collectAmount) > 0)}
                  onClick={() => collect.mutate()}
                >
                  {t('serviceJobs.collect')}
                </Button>
              </div>
            )}

            {/* Printable job card */}
            <div className="mx-auto max-w-2xl space-y-3 bg-white p-4 text-black print:p-0">
              <div className="text-center">
                <p className="text-lg font-bold">{j.business?.name}</p>
                <p className="text-sm">{j.branch.name}</p>
                {[j.business?.addressLine, j.business?.city, j.business?.district]
                  .filter(Boolean)
                  .join(', ') && (
                  <p className="text-sm">
                    {[j.business?.addressLine, j.business?.city, j.business?.district]
                      .filter(Boolean)
                      .join(', ')}
                  </p>
                )}
                {j.business?.phone && <p className="text-sm">Phone: {j.business.phone}</p>}
                <p className="pt-2 font-semibold tracking-wide">{t('serviceJobs.jobCard')}</p>
              </div>
              <div className="flex flex-wrap justify-between gap-2 text-sm">
                <span>
                  {t('serviceJobs.number')}: <strong>{j.number}</strong>
                </span>
                <span>
                  {t('serviceJobs.receivedAt')}: {formatDhakaDateTime(j.receivedAt)}
                </span>
              </div>
              <div className="space-y-1 text-sm">
                <p>
                  {t('serviceJobs.customer')}: {j.customerName}
                  {j.customerPhone ? ` (${j.customerPhone})` : ''}
                </p>
                <p>
                  {t('serviceJobs.device')}:{' '}
                  {[j.brand, j.model, j.device].filter(Boolean).join(' ')}
                  {j.imeiSerial ? ` · IMEI/Serial: ${j.imeiSerial}` : ''}
                </p>
                <p>
                  {t('serviceJobs.problem')}: {j.problem}
                </p>
                {j.accessories && (
                  <p>
                    {t('serviceJobs.accessories')}: {j.accessories}
                  </p>
                )}
                {j.diagnosis && (
                  <p>
                    {t('serviceJobs.diagnosis')}: {j.diagnosis}
                  </p>
                )}
                {j.technician && (
                  <p>
                    {t('serviceJobs.technician')}: {j.technician.name}
                  </p>
                )}
                <p>
                  {t('serviceJobs.status')}: {statusLabel(j.status)}
                  {j.promisedAt
                    ? ` · ${t('serviceJobs.promisedAt')}: ${formatDhakaDate(j.promisedAt)}`
                    : ''}
                </p>
              </div>
              <table className="w-full text-sm">
                <tbody>
                  <tr className="border-y">
                    <td className="py-2">{t('serviceJobs.estimatedCost')}</td>
                    <td className="py-2 text-right">{formatMoney(j.estimatedCost)}</td>
                  </tr>
                  {j.finalCost && (
                    <tr className="border-b">
                      <td className="py-2">{t('serviceJobs.finalCost')}</td>
                      <td className="py-2 text-right">{formatMoney(j.finalCost)}</td>
                    </tr>
                  )}
                  <tr className="border-b">
                    <td className="py-2">{t('serviceJobs.paid')}</td>
                    <td className="py-2 text-right">{formatMoney(j.paidAmount)}</td>
                  </tr>
                  <tr className="border-b font-bold">
                    <td className="py-2">{t('serviceJobs.balanceDue')}</td>
                    <td className="py-2 text-right">{formatMoney(j.balanceDue)}</td>
                  </tr>
                </tbody>
              </table>
              {j.payments.length > 0 && (
                <div className="space-y-1 text-sm">
                  <p className="font-semibold">{t('serviceJobs.payments')}</p>
                  {j.payments.map((p) => (
                    <p key={p.id} className="flex justify-between gap-2">
                      <span>
                        {formatDhakaDateTime(p.paidAt)} · {p.method}
                        {p.direction === 'OUT' ? ` · ${t('serviceJobs.refund')}` : ''}
                      </span>
                      <span>
                        {p.direction === 'OUT' ? '−' : ''}
                        {formatMoney(p.amount)}
                      </span>
                    </p>
                  ))}
                </div>
              )}
              {j.note && <p className="text-sm">{j.note}</p>}
              <div className="flex flex-col items-center gap-1 pt-2">
                <QRCode
                  value={qrPayload}
                  size={160}
                  style={{ width: '28mm', height: '28mm' }}
                  aria-label={`Job card QR ${j.number}`}
                  role="img"
                />
                <p className="text-center text-[10px]">{t('serviceJobs.scanQr')}</p>
              </div>
              <div className="grid grid-cols-2 gap-4 pt-10 text-center text-sm">
                <div>
                  <div className="border-t border-black pt-1">
                    {t('serviceJobs.customerSignature')}
                  </div>
                </div>
                <div>
                  <div className="border-t border-black pt-1">{t('serviceJobs.shopSignature')}</div>
                </div>
              </div>
            </div>
          </section>
        )}
      </div>
    </AppShell>
  );
}
