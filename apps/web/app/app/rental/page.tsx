'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageCircle, Printer, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { taka } from '@/components/receipt';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type RentInvoice } from '@/lib/api';
import { useLang, type I18nKey } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { whatsAppLink } from '@/lib/whatsapp';

const selectClass =
  'flex h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const cardClass = 'rounded-xl border p-3';

type Tab = 'overview' | 'properties' | 'tenants' | 'rent';

function statusClass(status: string): string {
  switch (status) {
    case 'PAID':
    case 'VACANT':
      return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200';
    case 'PARTIAL':
    case 'OCCUPIED':
      return 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200';
    case 'VOID':
    case 'ENDED':
      return 'bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300';
    default:
      return 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200';
  }
}

function dhakaPeriod(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
  })
    .format(new Date())
    .slice(0, 7);
}
function dhakaToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
}

export default function RentalPage() {
  const ready = useProtected();
  const { t } = useLang();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>('overview');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [period, setPeriod] = useState(dhakaPeriod());
  const [statusFilter, setStatusFilter] = useState('');
  const [dueOnly, setDueOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<RentInvoice | null>(null);

  const summary = useQuery({
    queryKey: ['rental-summary', period],
    queryFn: () => api.rentalSummary(period),
    enabled: ready,
  });
  const properties = useQuery({
    queryKey: ['rental-properties'],
    queryFn: api.rentalProperties,
    enabled: ready,
  });
  const units = useQuery({
    queryKey: ['rental-units'],
    queryFn: () => api.rentalUnits(),
    enabled: ready,
  });
  const tenants = useQuery({
    queryKey: ['rental-tenants'],
    queryFn: api.rentalTenants,
    enabled: ready,
  });
  const leases = useQuery({
    queryKey: ['rental-leases'],
    queryFn: () => api.rentalLeases(),
    enabled: ready,
  });
  const invoices = useQuery({
    queryKey: ['rent-invoices', statusFilter, dueOnly, search],
    queryFn: () =>
      api.rentInvoices({
        ...(statusFilter ? { status: statusFilter } : {}),
        dueOnly,
        ...(search.trim() ? { search: search.trim() } : {}),
      }),
    enabled: ready,
  });
  const maintenance = useQuery({
    queryKey: ['rental-maintenance'],
    queryFn: () => api.rentalMaintenance(),
    enabled: ready,
  });

  const invalidate = () => {
    for (const key of [
      'rental-summary',
      'rental-properties',
      'rental-units',
      'rental-tenants',
      'rental-leases',
      'rent-invoices',
      'rental-maintenance',
    ]) {
      queryClient.invalidateQueries({ queryKey: [key] });
    }
  };
  const done = (message: string) => () => {
    setNotice(message);
    setError(null);
    invalidate();
  };
  const fail = (e: Error) => setError(e.message);
  const mutation = <T,>(fn: (input: T) => Promise<unknown>, message?: string) =>
    useMutation({
      mutationFn: fn,
      onSuccess: done(message ?? t('rental.saved')),
      onError: fail,
    });

  // Forms (simple controlled state per form)
  const [propertyForm, setPropertyForm] = useState({ name: '', address: '' });
  const [unitForm, setUnitForm] = useState({
    propertyId: '',
    name: '',
    floor: '',
    monthlyRent: '',
  });
  const [tenantForm, setTenantForm] = useState({ name: '', phone: '', nid: '', address: '' });
  const [leaseForm, setLeaseForm] = useState({
    unitId: '',
    rentalTenantId: '',
    startDate: dhakaToday(),
    endDate: '',
    monthlyRent: '',
    dueDay: '5',
    advanceAmount: '',
    securityDepositAmount: '',
  });
  const [collectForm, setCollectForm] = useState({ amount: '', method: 'CASH' });
  const [chargeForm, setChargeForm] = useState({
    type: 'ELECTRICITY' as 'GAS' | 'WATER' | 'ELECTRICITY' | 'OTHER',
    amount: '',
    label: '',
  });
  const [maintenanceForm, setMaintenanceForm] = useState({
    propertyId: '',
    unitId: '',
    title: '',
    amount: '',
  });

  const createProperty = mutation(() =>
    api.createRentalProperty({
      name: propertyForm.name,
      ...(propertyForm.address.trim() ? { address: propertyForm.address.trim() } : {}),
    }),
  );
  const createUnit = mutation(() =>
    api.createRentalUnit({
      propertyId: unitForm.propertyId || properties.data?.items[0]?.id || '',
      name: unitForm.name,
      ...(unitForm.floor.trim() ? { floor: unitForm.floor.trim() } : {}),
      monthlyRent: Number(unitForm.monthlyRent) || 0,
    }),
  );
  const createTenant = mutation(() =>
    api.createRentalTenant({
      name: tenantForm.name,
      phone: tenantForm.phone,
      ...(tenantForm.nid.trim() ? { nid: tenantForm.nid.trim() } : {}),
      ...(tenantForm.address.trim() ? { address: tenantForm.address.trim() } : {}),
    }),
  );
  const createLease = mutation(() =>
    api.createRentalLease({
      unitId: leaseForm.unitId,
      rentalTenantId: leaseForm.rentalTenantId,
      startDate: leaseForm.startDate,
      ...(leaseForm.endDate ? { endDate: leaseForm.endDate } : {}),
      ...(leaseForm.monthlyRent ? { monthlyRent: Number(leaseForm.monthlyRent) } : {}),
      dueDay: Number(leaseForm.dueDay) || 5,
      ...(leaseForm.advanceAmount ? { advanceAmount: Number(leaseForm.advanceAmount) } : {}),
      ...(leaseForm.securityDepositAmount
        ? { securityDepositAmount: Number(leaseForm.securityDepositAmount) }
        : {}),
    }),
  );
  const endLease = mutation((id: string) => api.endRentalLease(id));
  const generate = useMutation({
    mutationFn: () => api.generateRentInvoices(period),
    onSuccess: (result) => {
      setNotice(`${t('rental.generated')}: ${result.created} (${result.period})`);
      setError(null);
      invalidate();
    },
    onError: fail,
  });
  const collect = useMutation({
    mutationFn: () =>
      api.collectRent(selected!.id, {
        amount: Number(collectForm.amount),
        method: collectForm.method,
      }),
    onSuccess: (invoice) => {
      setSelected(invoice);
      setCollectForm({ amount: '', method: 'CASH' });
      done(t('rental.saved'))();
    },
    onError: fail,
  });
  const addCharge = useMutation({
    mutationFn: () =>
      api.addRentCharge(selected!.id, {
        type: chargeForm.type,
        amount: Number(chargeForm.amount),
        ...(chargeForm.label.trim() ? { label: chargeForm.label.trim() } : {}),
      }),
    onSuccess: (invoice) => {
      setSelected(invoice);
      setChargeForm({ type: 'ELECTRICITY', amount: '', label: '' });
      done(t('rental.saved'))();
    },
    onError: fail,
  });
  const voidInvoice = mutation((id: string) => api.voidRentInvoice(id));
  const createMaintenance = mutation(() =>
    api.createRentalMaintenance({
      propertyId: maintenanceForm.propertyId || properties.data?.items[0]?.id || '',
      ...(maintenanceForm.unitId ? { unitId: maintenanceForm.unitId } : {}),
      title: maintenanceForm.title,
      amount: Number(maintenanceForm.amount),
    }),
  );
  const remove = mutation((input: { kind: string; id: string }) =>
    input.kind === 'property'
      ? api.deleteRentalProperty(input.id)
      : input.kind === 'unit'
        ? api.deleteRentalUnit(input.id)
        : api.deleteRentalTenant(input.id),
  );

  const unitStatusLabel = (status: string) =>
    status === 'VACANT'
      ? t('rental.statusVacant')
      : status === 'OCCUPIED'
        ? t('rental.statusOccupied')
        : t('rental.statusMaintenance');
  const invoiceStatusLabel = (status: string) =>
    t(`rental.status${status.charAt(0)}${status.slice(1).toLowerCase()}` as I18nKey);

  const openInvoice = async (invoice: RentInvoice) => {
    setSelected(invoice);
    setCollectForm({ amount: invoice.dueAmount, method: 'CASH' });
    try {
      setSelected(await api.rentInvoice(invoice.id));
    } catch {
      // List row already has the figures.
    }
  };

  const printReceipt = (invoice: RentInvoice) => {
    const tenant = invoice.lease?.rentalTenant;
    const unit = invoice.lease?.unit;
    const lines = [
      t('rental.receipt'),
      `${t('rental.invoice')}: ${invoice.number} (${invoice.period})`,
      `${t('rental.tenant')}: ${tenant?.name ?? ''} ${tenant?.phone ?? ''}`,
      `${t('rental.unit')}: ${unit?.property?.name ?? ''} · ${unit?.name ?? ''}`,
      `${t('rental.rent')}: ${taka(invoice.rentAmount)}`,
      ...(invoice.charges ?? []).map((c) => `${c.label || c.type}: ${taka(c.amount)}`),
      `${t('rental.total')}: ${taka(invoice.totalAmount)}`,
      `${t('rental.paid')}: ${taka(invoice.paidAmount)}`,
      `${t('rental.due')}: ${taka(invoice.dueAmount)}`,
    ];
    const win = window.open('', '_blank', 'width=420,height=600');
    if (!win) return;
    win.document.write(
      `<pre style="font-family:monospace;font-size:14px;white-space:pre-wrap">${lines.join('\n')}</pre>`,
    );
    win.document.close();
    win.print();
  };

  const tabs: { id: Tab; labelKey: I18nKey }[] = [
    { id: 'overview', labelKey: 'rental.tabOverview' },
    { id: 'properties', labelKey: 'rental.tabProperties' },
    { id: 'tenants', labelKey: 'rental.tabTenants' },
    { id: 'rent', labelKey: 'rental.tabRent' },
  ];
  const vacantUnits = (units.data?.items ?? []).filter((u) => u.status === 'VACANT');

  return (
    <AppShell>
      <div className="mx-auto w-full max-w-6xl space-y-4 p-4">
        <div>
          <h1 className="text-lg font-semibold">{t('rental.title')}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t('rental.subtitle')}</p>
        </div>
        {notice ? (
          <p className="rounded-md bg-emerald-100 px-3 py-2 text-sm text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100">
            {notice}
          </p>
        ) : null}
        {error ? (
          <p className="rounded-md bg-red-100 px-3 py-2 text-sm text-red-900 dark:bg-red-950 dark:text-red-100">
            {error}
          </p>
        ) : null}

        <div className="flex flex-wrap gap-2">
          {tabs.map((item) => (
            <Button
              key={item.id}
              size="sm"
              variant={tab === item.id ? 'default' : 'outline'}
              onClick={() => setTab(item.id)}
            >
              {t(item.labelKey)}
            </Button>
          ))}
          <div className="ml-auto flex items-center gap-2">
            <Label htmlFor="rental-period">{t('rental.period')}</Label>
            <Input
              id="rental-period"
              type="month"
              className="w-40"
              value={period}
              onChange={(e) => setPeriod(e.target.value)}
            />
          </div>
        </div>

        {tab === 'overview' && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {[
                [t('rental.collectedMonth'), taka(summary.data?.collectedThisMonth ?? 0)],
                [t('rental.totalDue'), taka(summary.data?.totalDue ?? 0)],
                [t('rental.monthBilled'), taka(summary.data?.monthBilled ?? 0)],
                [t('rental.maintenanceMonth'), taka(summary.data?.maintenanceThisMonth ?? 0)],
                [t('rental.vacant'), String(summary.data?.vacantUnits ?? 0)],
                [t('rental.occupied'), String(summary.data?.occupiedUnits ?? 0)],
                [t('rental.occupancy'), `${summary.data?.occupancyPercent ?? 0}%`],
                [t('rental.activeLeases'), String(summary.data?.activeLeases ?? 0)],
              ].map(([label, value]) => (
                <div key={label} className={cardClass}>
                  <p className="text-xs text-muted-foreground">{label}</p>
                  <p className="text-lg font-semibold">{value}</p>
                </div>
              ))}
            </div>
            <div className={cardClass}>
              <h2 className="mb-2 text-sm font-semibold">{t('rental.maintenance')}</h2>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                <select
                  className={selectClass}
                  value={maintenanceForm.propertyId}
                  onChange={(e) =>
                    setMaintenanceForm({ ...maintenanceForm, propertyId: e.target.value })
                  }
                >
                  <option value="">{t('rental.properties')}</option>
                  {(properties.data?.items ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <Input
                  placeholder={t('rental.maintenanceTitle')}
                  value={maintenanceForm.title}
                  onChange={(e) =>
                    setMaintenanceForm({ ...maintenanceForm, title: e.target.value })
                  }
                />
                <Input
                  type="number"
                  min="0"
                  placeholder={t('rental.amount')}
                  value={maintenanceForm.amount}
                  onChange={(e) =>
                    setMaintenanceForm({ ...maintenanceForm, amount: e.target.value })
                  }
                />
                <Button
                  onClick={() => createMaintenance.mutate(undefined)}
                  disabled={!maintenanceForm.title || !maintenanceForm.amount}
                >
                  {t('rental.addMaintenance')}
                </Button>
              </div>
              <ul className="mt-3 space-y-1 text-sm">
                {(maintenance.data?.items ?? []).slice(0, 10).map((m) => (
                  <li key={m.id} className="flex justify-between gap-2">
                    <span>
                      {m.property?.name} · {m.title}
                    </span>
                    <span>{taka(m.amount)}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}

        {tab === 'properties' && (
          <div className="space-y-4">
            <div className="grid gap-3 lg:grid-cols-2">
              <div className={cardClass}>
                <h2 className="mb-2 text-sm font-semibold">{t('rental.addProperty')}</h2>
                <div className="space-y-2">
                  <Input
                    placeholder={t('rental.propertyName')}
                    value={propertyForm.name}
                    onChange={(e) => setPropertyForm({ ...propertyForm, name: e.target.value })}
                  />
                  <Input
                    placeholder={t('rental.address')}
                    value={propertyForm.address}
                    onChange={(e) => setPropertyForm({ ...propertyForm, address: e.target.value })}
                  />
                  <Button
                    onClick={() => createProperty.mutate(undefined)}
                    disabled={!propertyForm.name.trim()}
                  >
                    {t('rental.addProperty')}
                  </Button>
                </div>
              </div>
              <div className={cardClass}>
                <h2 className="mb-2 text-sm font-semibold">{t('rental.addUnit')}</h2>
                <div className="grid gap-2 sm:grid-cols-2">
                  <select
                    className={selectClass}
                    value={unitForm.propertyId}
                    onChange={(e) => setUnitForm({ ...unitForm, propertyId: e.target.value })}
                  >
                    <option value="">{t('rental.properties')}</option>
                    {(properties.data?.items ?? []).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                  <Input
                    placeholder={t('rental.unitName')}
                    value={unitForm.name}
                    onChange={(e) => setUnitForm({ ...unitForm, name: e.target.value })}
                  />
                  <Input
                    placeholder={t('rental.floor')}
                    value={unitForm.floor}
                    onChange={(e) => setUnitForm({ ...unitForm, floor: e.target.value })}
                  />
                  <Input
                    type="number"
                    min="0"
                    placeholder={t('rental.monthlyRent')}
                    value={unitForm.monthlyRent}
                    onChange={(e) => setUnitForm({ ...unitForm, monthlyRent: e.target.value })}
                  />
                </div>
                <Button
                  className="mt-2"
                  onClick={() => createUnit.mutate(undefined)}
                  disabled={!unitForm.name.trim() || !properties.data?.items.length}
                >
                  {t('rental.addUnit')}
                </Button>
              </div>
            </div>
            {(properties.data?.items ?? []).length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('rental.noProperties')}</p>
            ) : (
              (properties.data?.items ?? []).map((property) => (
                <div key={property.id} className={cardClass}>
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <p className="font-semibold">{property.name}</p>
                      {property.address ? (
                        <p className="text-xs text-muted-foreground">{property.address}</p>
                      ) : null}
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => remove.mutate({ kind: 'property', id: property.id })}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </Button>
                  </div>
                  <ul className="mt-2 divide-y text-sm">
                    {(property.units ?? []).map((unit) => (
                      <li key={unit.id} className="flex flex-wrap items-center gap-2 py-2">
                        <span className="font-medium">{unit.name}</span>
                        {unit.floor ? (
                          <span className="text-muted-foreground">{unit.floor}</span>
                        ) : null}
                        <span>{taka(unit.monthlyRent)}</span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-xs ${statusClass(unit.status)}`}
                        >
                          {unitStatusLabel(unit.status)}
                        </span>
                        {unit.activeLease ? (
                          <span className="text-muted-foreground">
                            {unit.activeLease.rentalTenant.name} ·{' '}
                            {unit.activeLease.rentalTenant.phone}
                          </span>
                        ) : null}
                        <Button
                          size="sm"
                          variant="outline"
                          className="ml-auto"
                          onClick={() => remove.mutate({ kind: 'unit', id: unit.id })}
                        >
                          <Trash2 className="h-4 w-4" aria-hidden />
                        </Button>
                      </li>
                    ))}
                    {(property.units ?? []).length === 0 ? (
                      <li className="py-2 text-muted-foreground">{t('rental.noUnits')}</li>
                    ) : null}
                  </ul>
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'tenants' && (
          <div className="space-y-4">
            <div className="grid gap-3 lg:grid-cols-2">
              <div className={cardClass}>
                <h2 className="mb-2 text-sm font-semibold">{t('rental.addTenant')}</h2>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input
                    placeholder={t('rental.tenantName')}
                    value={tenantForm.name}
                    onChange={(e) => setTenantForm({ ...tenantForm, name: e.target.value })}
                  />
                  <Input
                    placeholder={t('rental.phone')}
                    value={tenantForm.phone}
                    onChange={(e) => setTenantForm({ ...tenantForm, phone: e.target.value })}
                  />
                  <Input
                    placeholder={t('rental.nid')}
                    value={tenantForm.nid}
                    onChange={(e) => setTenantForm({ ...tenantForm, nid: e.target.value })}
                  />
                  <Input
                    placeholder={t('rental.address')}
                    value={tenantForm.address}
                    onChange={(e) => setTenantForm({ ...tenantForm, address: e.target.value })}
                  />
                </div>
                <Button
                  className="mt-2"
                  onClick={() => createTenant.mutate(undefined)}
                  disabled={!tenantForm.name.trim() || !tenantForm.phone.trim()}
                >
                  {t('rental.addTenant')}
                </Button>
                <ul className="mt-3 divide-y text-sm">
                  {(tenants.data?.items ?? []).map((tenant) => (
                    <li key={tenant.id} className="flex flex-wrap items-center gap-2 py-2">
                      <span className="font-medium">{tenant.name}</span>
                      <span className="text-muted-foreground">{tenant.phone}</span>
                      {tenant.nidMasked ? (
                        <span className="text-muted-foreground">NID {tenant.nidMasked}</span>
                      ) : null}
                      <Button
                        size="sm"
                        variant="outline"
                        className="ml-auto"
                        onClick={() => remove.mutate({ kind: 'tenant', id: tenant.id })}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </Button>
                    </li>
                  ))}
                  {(tenants.data?.items ?? []).length === 0 ? (
                    <li className="py-2 text-muted-foreground">{t('rental.noTenants')}</li>
                  ) : null}
                </ul>
              </div>
              <div className={cardClass}>
                <h2 className="mb-2 text-sm font-semibold">{t('rental.startLease')}</h2>
                <div className="grid gap-2 sm:grid-cols-2">
                  <select
                    className={selectClass}
                    value={leaseForm.unitId}
                    onChange={(e) => setLeaseForm({ ...leaseForm, unitId: e.target.value })}
                  >
                    <option value="">{t('rental.selectUnit')}</option>
                    {vacantUnits.map((unit) => (
                      <option key={unit.id} value={unit.id}>
                        {unit.property?.name} · {unit.name} · {taka(unit.monthlyRent)}
                      </option>
                    ))}
                  </select>
                  <select
                    className={selectClass}
                    value={leaseForm.rentalTenantId}
                    onChange={(e) => setLeaseForm({ ...leaseForm, rentalTenantId: e.target.value })}
                  >
                    <option value="">{t('rental.selectTenant')}</option>
                    {(tenants.data?.items ?? []).map((tenant) => (
                      <option key={tenant.id} value={tenant.id}>
                        {tenant.name} · {tenant.phone}
                      </option>
                    ))}
                  </select>
                  <div>
                    <Label>{t('rental.startDate')}</Label>
                    <Input
                      type="date"
                      value={leaseForm.startDate}
                      onChange={(e) => setLeaseForm({ ...leaseForm, startDate: e.target.value })}
                    />
                  </div>
                  <div>
                    <Label>{t('rental.endDate')}</Label>
                    <Input
                      type="date"
                      value={leaseForm.endDate}
                      onChange={(e) => setLeaseForm({ ...leaseForm, endDate: e.target.value })}
                    />
                  </div>
                  <Input
                    type="number"
                    min="0"
                    placeholder={t('rental.monthlyRent')}
                    value={leaseForm.monthlyRent}
                    onChange={(e) => setLeaseForm({ ...leaseForm, monthlyRent: e.target.value })}
                  />
                  <Input
                    type="number"
                    min="1"
                    max="31"
                    placeholder={t('rental.dueDay')}
                    value={leaseForm.dueDay}
                    onChange={(e) => setLeaseForm({ ...leaseForm, dueDay: e.target.value })}
                  />
                  <Input
                    type="number"
                    min="0"
                    placeholder={t('rental.advance')}
                    value={leaseForm.advanceAmount}
                    onChange={(e) => setLeaseForm({ ...leaseForm, advanceAmount: e.target.value })}
                  />
                  <Input
                    type="number"
                    min="0"
                    placeholder={t('rental.deposit')}
                    value={leaseForm.securityDepositAmount}
                    onChange={(e) =>
                      setLeaseForm({
                        ...leaseForm,
                        securityDepositAmount: e.target.value,
                      })
                    }
                  />
                </div>
                <Button
                  className="mt-2"
                  onClick={() => createLease.mutate(undefined)}
                  disabled={!leaseForm.unitId || !leaseForm.rentalTenantId}
                >
                  {t('rental.startLease')}
                </Button>
              </div>
            </div>
            <div className={cardClass}>
              <ul className="divide-y text-sm">
                {(leases.data?.items ?? []).map((lease) => (
                  <li key={lease.id} className="flex flex-wrap items-center gap-2 py-2">
                    <span className="font-medium">
                      {lease.unit?.property?.name} · {lease.unit?.name}
                    </span>
                    <span>
                      {lease.rentalTenant?.name} · {lease.rentalTenant?.phone}
                    </span>
                    <span>{taka(lease.monthlyRent)}</span>
                    <span className="text-muted-foreground">
                      {lease.startDate} → {lease.endDate ?? '…'}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs ${statusClass(lease.status)}`}
                    >
                      {lease.status === 'ACTIVE' ? t('rental.leaseActive') : t('rental.leaseEnded')}
                    </span>
                    {lease.status === 'ACTIVE' ? (
                      <Button
                        size="sm"
                        variant="outline"
                        className="ml-auto"
                        onClick={() => endLease.mutate(lease.id)}
                      >
                        {t('rental.endLease')}
                      </Button>
                    ) : null}
                  </li>
                ))}
                {(leases.data?.items ?? []).length === 0 ? (
                  <li className="py-2 text-muted-foreground">{t('rental.noLeases')}</li>
                ) : null}
              </ul>
            </div>
          </div>
        )}

        {tab === 'rent' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={() => generate.mutate()} disabled={generate.isPending}>
                {t('rental.generate')} ({period})
              </Button>
              <select
                className={`${selectClass} w-44`}
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
              >
                <option value="">{t('rental.allStatuses')}</option>
                {['UNPAID', 'PARTIAL', 'PAID', 'VOID'].map((status) => (
                  <option key={status} value={status}>
                    {invoiceStatusLabel(status)}
                  </option>
                ))}
              </select>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={dueOnly}
                  onChange={(e) => setDueOnly(e.target.checked)}
                />
                {t('rental.dueOnly')}
              </label>
              <Input
                className="w-56"
                placeholder={t('rental.search')}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <div className="overflow-x-auto rounded-xl border">
              <table className="w-full min-w-[720px] text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="p-2">{t('rental.invoice')}</th>
                    <th className="p-2">{t('rental.tenant')}</th>
                    <th className="p-2">{t('rental.unit')}</th>
                    <th className="p-2">{t('rental.total')}</th>
                    <th className="p-2">{t('rental.paid')}</th>
                    <th className="p-2">{t('rental.due')}</th>
                    <th className="p-2">{t('rental.dueDate')}</th>
                    <th className="p-2" />
                  </tr>
                </thead>
                <tbody>
                  {(invoices.data?.items ?? []).map((invoice) => {
                    const wa = whatsAppLink(
                      invoice.lease?.rentalTenant?.phone,
                      `${invoice.lease?.rentalTenant?.name ?? ''}, ${invoice.period} rent due ${taka(invoice.dueAmount)} (${invoice.number}). Please pay by ${invoice.dueDate}.`,
                    );
                    return (
                      <tr key={invoice.id} className="border-b last:border-0">
                        <td className="p-2 font-medium">
                          {invoice.number}
                          <span className="block text-xs text-muted-foreground">
                            {invoice.period}
                          </span>
                        </td>
                        <td className="p-2">
                          {invoice.lease?.rentalTenant?.name}
                          <span className="block text-xs text-muted-foreground">
                            {invoice.lease?.rentalTenant?.phone}
                          </span>
                        </td>
                        <td className="p-2">
                          {invoice.lease?.unit?.property?.name} · {invoice.lease?.unit?.name}
                        </td>
                        <td className="p-2">{taka(invoice.totalAmount)}</td>
                        <td className="p-2">{taka(invoice.paidAmount)}</td>
                        <td className="p-2 font-medium">{taka(invoice.dueAmount)}</td>
                        <td className="p-2">{invoice.dueDate}</td>
                        <td className="p-2">
                          <div className="flex items-center gap-1">
                            <span
                              className={`rounded-full px-2 py-0.5 text-xs ${statusClass(invoice.status)}`}
                            >
                              {invoiceStatusLabel(invoice.status)}
                            </span>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => openInvoice(invoice)}
                            >
                              {t('rental.collect')}
                            </Button>
                            {wa && Number(invoice.dueAmount) > 0 ? (
                              <Button size="sm" variant="outline" asChild>
                                <a href={wa} target="_blank" rel="noreferrer">
                                  <MessageCircle className="h-4 w-4" aria-hidden />
                                </a>
                              </Button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {(invoices.data?.items ?? []).length === 0 ? (
                <p className="p-3 text-sm text-muted-foreground">{t('rental.noInvoices')}</p>
              ) : null}
            </div>
          </div>
        )}

        {selected && (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-2 sm:items-center">
            <div className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-xl bg-background p-4 shadow-xl">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="font-semibold">
                    {selected.number} · {selected.period}
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    {selected.lease?.rentalTenant?.name} · {selected.lease?.unit?.property?.name} ·{' '}
                    {selected.lease?.unit?.name}
                  </p>
                </div>
                <Button size="sm" variant="outline" onClick={() => setSelected(null)}>
                  <X className="h-4 w-4" aria-hidden />
                </Button>
              </div>
              <dl className="mt-3 space-y-1 text-sm">
                <div className="flex justify-between">
                  <dt>{t('rental.rent')}</dt>
                  <dd>{taka(selected.rentAmount)}</dd>
                </div>
                {(selected.charges ?? []).map((charge) => (
                  <div key={charge.id} className="flex justify-between">
                    <dt>{charge.label || charge.type}</dt>
                    <dd>{taka(charge.amount)}</dd>
                  </div>
                ))}
                <div className="flex justify-between font-semibold">
                  <dt>{t('rental.total')}</dt>
                  <dd>{taka(selected.totalAmount)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt>{t('rental.paid')}</dt>
                  <dd>{taka(selected.paidAmount)}</dd>
                </div>
                <div className="flex justify-between font-semibold">
                  <dt>{t('rental.due')}</dt>
                  <dd>{taka(selected.dueAmount)}</dd>
                </div>
              </dl>
              {(selected.payments ?? []).length > 0 ? (
                <div className="mt-3">
                  <h3 className="text-sm font-semibold">{t('rental.payments')}</h3>
                  <ul className="text-sm">
                    {(selected.payments ?? []).map((payment) => (
                      <li key={payment.id} className="flex justify-between">
                        <span>
                          {payment.method} ·{' '}
                          {new Date(payment.paidAt).toLocaleDateString('en-GB', {
                            timeZone: 'Asia/Dhaka',
                          })}
                        </span>
                        <span>{taka(payment.amount)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {selected.status !== 'VOID' && (
                <>
                  <div className="mt-4 grid gap-2 sm:grid-cols-3">
                    <Input
                      type="number"
                      min="0"
                      placeholder={t('rental.amount')}
                      value={collectForm.amount}
                      onChange={(e) => setCollectForm({ ...collectForm, amount: e.target.value })}
                    />
                    <select
                      className={selectClass}
                      value={collectForm.method}
                      onChange={(e) => setCollectForm({ ...collectForm, method: e.target.value })}
                    >
                      {['CASH', 'BKASH', 'NAGAD', 'ROCKET', 'CARD', 'BANK'].map((method) => (
                        <option key={method} value={method}>
                          {method}
                        </option>
                      ))}
                    </select>
                    <Button
                      onClick={() => collect.mutate()}
                      disabled={!collectForm.amount || Number(selected.dueAmount) <= 0}
                    >
                      {t('rental.collect')}
                    </Button>
                  </div>
                  <div className="mt-2 grid gap-2 sm:grid-cols-3">
                    <select
                      className={selectClass}
                      value={chargeForm.type}
                      onChange={(e) =>
                        setChargeForm({
                          ...chargeForm,
                          type: e.target.value as typeof chargeForm.type,
                        })
                      }
                    >
                      <option value="GAS">{t('rental.chargeGas')}</option>
                      <option value="WATER">{t('rental.chargeWater')}</option>
                      <option value="ELECTRICITY">{t('rental.chargeElectricity')}</option>
                      <option value="OTHER">{t('rental.chargeOther')}</option>
                    </select>
                    <Input
                      type="number"
                      min="0"
                      placeholder={t('rental.amount')}
                      value={chargeForm.amount}
                      onChange={(e) => setChargeForm({ ...chargeForm, amount: e.target.value })}
                    />
                    <Button
                      variant="outline"
                      onClick={() => addCharge.mutate()}
                      disabled={!chargeForm.amount}
                    >
                      {t('rental.addCharge')}
                    </Button>
                  </div>
                </>
              )}
              <div className="mt-4 flex flex-wrap gap-2">
                <Button variant="outline" onClick={() => printReceipt(selected)}>
                  <Printer className="mr-1 h-4 w-4" aria-hidden />
                  {t('rental.print')} {t('rental.receipt')}
                </Button>
                {selected.status !== 'VOID' && Number(selected.paidAmount) === 0 ? (
                  <Button
                    variant="outline"
                    onClick={() => {
                      voidInvoice.mutate(selected.id);
                      setSelected(null);
                    }}
                  >
                    {t('rental.void')}
                  </Button>
                ) : null}
                <Button variant="outline" onClick={() => setSelected(null)}>
                  {t('rental.close')}
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}
