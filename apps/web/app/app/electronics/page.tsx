'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ScanBarcode, ShieldCheck, ShieldOff } from 'lucide-react';
import { useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { ModuleChecking, ModuleNotEnabled, useModuleEnabled } from '@/components/module-not-enabled';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type WarrantyClaim } from '@/lib/api';
import { useLang } from '@/lib/i18n';

const selectClass =
  'flex h-10 rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const STATUSES = ['', 'IN_STOCK', 'SOLD', 'RETURNED', 'DAMAGED', 'CLAIMED'];

/**
 * Phase 11 electronics: serial / IMEI registry + warranty lookup.
 * Serials enter via purchase receiving, stock-in or opening stock;
 * POS requires the serial at sale and stamps warranty expiry.
 */
export default function ElectronicsPage() {
  const { t } = useLang();
  const moduleState = useModuleEnabled('electronics.serialWarranty');
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const serials = useQuery({
    queryKey: ['serials', search, status],
    queryFn: () => api.serials(search || undefined, status || undefined),
    enabled: moduleState.enabled,
  });
  const update = useMutation({
    mutationFn: (input: { id: string; status: string }) => api.updateSerial(input.id, input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['serials'] }),
  });
  // Display-only labels; the raw enum values sent to the API stay unchanged.
  const statusLabel = (s: string): string =>
    s === 'IN_STOCK'
      ? t('electronics.statusInStock')
      : s === 'SOLD'
        ? t('electronics.statusSold')
        : s === 'RETURNED'
          ? t('electronics.statusReturned')
          : s === 'DAMAGED'
            ? t('electronics.statusDamaged')
            : s === 'CLAIMED'
              ? t('electronics.statusClaimed')
              : s;

  if (moduleState.off) return <ModuleNotEnabled titleKey="nav.electronics" />;
  if (moduleState.checking) return <ModuleChecking />;

  return (
    <AppShell>
      <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-6">
        <header>
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <ScanBarcode className="h-5 w-5" aria-hidden /> {t('nav.electronics')}
          </h1>
          <p className="text-sm text-muted-foreground">{t('electronics.subtitle')}</p>
        </header>

        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-56 flex-1">
            <Label htmlFor="serial-search">{t('electronics.serialImei')}</Label>
            <Input
              id="serial-search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="e.g. 356938035643809"
            />
          </div>
          <div>
            <Label htmlFor="serial-status">{t('common.status')}</Label>
            <select
              id="serial-status"
              className={selectClass}
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s ? statusLabel(s) : t('sales.allStatuses')}
                </option>
              ))}
            </select>
          </div>
        </div>
        {update.isError && (
          <p className="text-sm text-destructive">{(update.error as Error).message}</p>
        )}

        <section className="overflow-x-auto rounded-xl border bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-xs text-muted-foreground">
                <th className="p-3">{t('electronics.serialImei')}</th>
                <th className="p-3">{t('common.product')}</th>
                <th className="p-3">{t('common.status')}</th>
                <th className="p-3">{t('electronics.sale')}</th>
                <th className="p-3">{t('electronics.warranty')}</th>
                <th className="p-3 text-right">{t('electronics.action')}</th>
              </tr>
            </thead>
            <tbody>
              {(serials.data?.items ?? []).map((unit) => (
                <tr key={unit.id} className="border-b last:border-0">
                  <td className="p-3 font-mono text-xs">{unit.serialNo}</td>
                  <td className="p-3">
                    <p className="font-medium">{unit.product.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {unit.branch?.name ?? '—'} · {unit.warrantyMonths}{' '}
                      {t('electronics.monthsWarranty')}
                    </p>
                  </td>
                  <td className="p-3">
                    <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium">
                      {statusLabel(unit.status)}
                    </span>
                  </td>
                  <td className="p-3 text-muted-foreground">
                    {unit.sale
                      ? `${unit.sale.invoiceNo} · ${unit.sale.soldAt.slice(0, 10)}`
                      : t('electronics.notSold')}
                  </td>
                  <td className="p-3">
                    {unit.status === 'SOLD' ? (
                      unit.underWarranty ? (
                        <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                          <ShieldCheck className="h-4 w-4" aria-hidden />
                          {unit.warrantyRemainingDays} {t('electronics.daysLeft')}
                          {unit.warrantyExpiresAt
                            ? ` (${t('electronics.till')} ${unit.warrantyExpiresAt.slice(0, 10)})`
                            : ''}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-destructive">
                          <ShieldOff className="h-4 w-4" aria-hidden /> {t('electronics.expired')}
                        </span>
                      )
                    ) : (
                      <span className="text-muted-foreground">{t('electronics.startsAtSale')}</span>
                    )}
                  </td>
                  <td className="p-3 text-right">
                    {unit.status === 'SOLD' && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={update.isPending}
                        onClick={() => update.mutate({ id: unit.id, status: 'CLAIMED' })}
                      >
                        {t('electronics.markClaimed')}
                      </Button>
                    )}
                    {unit.status === 'IN_STOCK' && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={update.isPending}
                        onClick={() => update.mutate({ id: unit.id, status: 'DAMAGED' })}
                      >
                        {t('electronics.markDamaged')}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
              {!serials.isLoading && (serials.data?.items.length ?? 0) === 0 && (
                <tr>
                  <td colSpan={6} className="p-6 text-center text-muted-foreground">
                    {t('electronics.empty')}
                  </td>
                </tr>
              )}
              {serials.isLoading && (
                <tr>
                  <td colSpan={6} className="p-6 text-center text-muted-foreground">
                    {t('electronics.loading')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </section>

        <WarrantyClaimsSection />
      </div>
    </AppShell>
  );
}

const CLAIM_STATUSES = ['RECEIVED', 'IN_SERVICE', 'READY', 'DELIVERED', 'REJECTED'];
const CLAIM_NEXT: Record<string, string[]> = {
  RECEIVED: ['IN_SERVICE', 'REJECTED'],
  IN_SERVICE: ['READY', 'REJECTED'],
  READY: ['DELIVERED'],
  DELIVERED: [],
  REJECTED: [],
};

/** Warranty claim tracking: receive -> in service -> ready -> delivered. */
function WarrantyClaimsSection() {
  const { t } = useLang();
  const queryClient = useQueryClient();
  const [claimSearch, setClaimSearch] = useState('');
  const [claimStatus, setClaimStatus] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [form, setForm] = useState({
    serialNo: '',
    productName: '',
    customerName: '',
    customerPhone: '',
    issue: '',
    expectedAt: '',
    serviceCost: '',
  });
  const claims = useQuery({
    queryKey: ['warranty-claims', claimSearch, claimStatus],
    queryFn: () =>
      api.warrantyClaims({
        search: claimSearch || undefined,
        status: claimStatus || undefined,
        pageSize: 100,
      }),
  });
  // Serial lookup autofill: exact match fills product/customer snapshots.
  const lookup = useQuery({
    queryKey: ['serial-lookup', form.serialNo],
    queryFn: () => api.serials(form.serialNo),
    enabled: showForm && form.serialNo.trim().length >= 3,
  });
  const matched = lookup.data?.items.find(
    (u) => u.serialNo.toLowerCase() === form.serialNo.trim().toLowerCase(),
  );
  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['warranty-claims'] });
    queryClient.invalidateQueries({ queryKey: ['serials'] });
  };
  const create = useMutation({
    mutationFn: () =>
      api.createWarrantyClaim({
        serialNo: form.serialNo.trim() || undefined,
        productName: form.productName.trim() || matched?.product.name || undefined,
        customerName: form.customerName.trim() || undefined,
        customerPhone: form.customerPhone.trim() || undefined,
        issue: form.issue.trim(),
        expectedAt: form.expectedAt ? new Date(form.expectedAt).toISOString() : undefined,
        serviceCost: form.serviceCost ? Number(form.serviceCost) : undefined,
      }),
    onSuccess: () => {
      invalidate();
      setShowForm(false);
      setForm({
        serialNo: '',
        productName: '',
        customerName: '',
        customerPhone: '',
        issue: '',
        expectedAt: '',
        serviceCost: '',
      });
    },
  });
  const setStatus = useMutation({
    mutationFn: (input: { id: string; status: string }) =>
      api.updateWarrantyClaimStatus(input.id, { status: input.status }),
    onSuccess: invalidate,
  });

  const claimStatusLabel = (status: string): string =>
    status === 'RECEIVED'
      ? t('warranty.statusReceived')
      : status === 'IN_SERVICE'
        ? t('warranty.statusInService')
        : status === 'READY'
          ? t('warranty.statusReady')
          : status === 'DELIVERED'
            ? t('warranty.statusDelivered')
            : status === 'REJECTED'
              ? t('warranty.statusRejected')
              : status;

  const field = (
    label: string,
    key: keyof typeof form,
    props: { type?: string; placeholder?: string } = {},
  ) => (
    <div>
      <Label htmlFor={`claim-${key}`}>{label}</Label>
      <Input
        id={`claim-${key}`}
        type={props.type ?? 'text'}
        placeholder={props.placeholder}
        value={form[key]}
        onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
      />
    </div>
  );

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <ShieldCheck className="h-5 w-5" aria-hidden /> {t('warranty.title')}
          </h2>
          <p className="text-sm text-muted-foreground">{t('warranty.subtitle')}</p>
        </div>
        <Button onClick={() => setShowForm((v) => !v)}>{t('warranty.newClaim')}</Button>
      </header>

      {showForm && (
        <form
          className="grid gap-3 rounded-xl border bg-card p-4 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <div>
            {field(t('electronics.serialImei'), 'serialNo')}
            <p className="mt-1 text-xs text-muted-foreground">
              {form.serialNo.trim().length >= 3
                ? matched
                  ? `${t('warranty.serialMatched')}: ${matched.product.name}${
                      matched.warrantyExpiresAt
                        ? ` · ${t('warranty.warrantyTill')} ${matched.warrantyExpiresAt.slice(0, 10)}`
                        : ''
                    }`
                  : lookup.isLoading
                    ? t('warranty.loading')
                    : t('warranty.serialNotMatched')
                : t('warranty.serialHint')}
            </p>
          </div>
          {field(t('warranty.product'), 'productName', {
            placeholder: matched?.product.name,
          })}
          {field(t('warranty.customerName'), 'customerName')}
          {field(t('warranty.customerPhone'), 'customerPhone')}
          {field(t('warranty.issue'), 'issue')}
          {field(t('warranty.expectedAt'), 'expectedAt', { type: 'date' })}
          {field(t('warranty.serviceCost'), 'serviceCost', { type: 'number' })}
          <div className="flex items-end">
            <Button type="submit" disabled={create.isPending || !form.issue.trim()}>
              {create.isPending ? t('warranty.creating') : t('warranty.create')}
            </Button>
          </div>
          {create.isError && (
            <p className="text-sm text-destructive sm:col-span-2">
              {(create.error as Error).message}
            </p>
          )}
        </form>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-56 flex-1">
          <Input
            value={claimSearch}
            onChange={(e) => setClaimSearch(e.target.value)}
            placeholder={t('warranty.searchPlaceholder')}
            aria-label={t('warranty.searchPlaceholder')}
          />
        </div>
        <select
          className={selectClass}
          value={claimStatus}
          onChange={(e) => setClaimStatus(e.target.value)}
          aria-label={t('common.status')}
        >
          <option value="">{t('warranty.allStatuses')}</option>
          {CLAIM_STATUSES.map((status) => (
            <option key={status} value={status}>
              {claimStatusLabel(status)}
              {claims.data?.counts?.[status] ? ` (${claims.data.counts[status]})` : ''}
            </option>
          ))}
        </select>
      </div>
      {setStatus.isError && (
        <p className="text-sm text-destructive">{(setStatus.error as Error).message}</p>
      )}

      <div className="overflow-x-auto rounded-xl border bg-card">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left text-xs text-muted-foreground">
              <th className="p-3">{t('warranty.claimNo')}</th>
              <th className="p-3">{t('warranty.product')}</th>
              <th className="p-3">{t('common.customer')}</th>
              <th className="p-3">{t('common.status')}</th>
              <th className="p-3">{t('electronics.warranty')}</th>
              <th className="p-3">{t('warranty.receivedAt')}</th>
              <th className="p-3 text-right">{t('electronics.action')}</th>
            </tr>
          </thead>
          <tbody>
            {(claims.data?.items ?? []).map((claim) => (
              <ClaimRow
                key={claim.id}
                claim={claim}
                expanded={expanded === claim.id}
                onToggle={() => setExpanded((v) => (v === claim.id ? null : claim.id))}
                statusLabel={claimStatusLabel}
                onStatus={(status) => setStatus.mutate({ id: claim.id, status })}
                statusPending={setStatus.isPending}
                onSaved={invalidate}
              />
            ))}
            {!claims.isLoading && (claims.data?.items.length ?? 0) === 0 && (
              <tr>
                <td colSpan={7} className="p-6 text-center text-muted-foreground">
                  {t('warranty.empty')}
                </td>
              </tr>
            )}
            {claims.isLoading && (
              <tr>
                <td colSpan={7} className="p-6 text-center text-muted-foreground">
                  {t('warranty.loading')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function ClaimRow(props: {
  claim: WarrantyClaim;
  expanded: boolean;
  onToggle: () => void;
  statusLabel: (status: string) => string;
  onStatus: (status: string) => void;
  statusPending: boolean;
  onSaved: () => void;
}) {
  const { t } = useLang();
  const { claim } = props;
  const [notes, setNotes] = useState(claim.resolutionNotes ?? '');
  const [cost, setCost] = useState(claim.serviceCost);
  const [expectedAt, setExpectedAt] = useState(claim.expectedAt?.slice(0, 10) ?? '');
  const save = useMutation({
    mutationFn: () =>
      api.updateWarrantyClaim(claim.id, {
        resolutionNotes: notes,
        serviceCost: Number(cost) || 0,
        expectedAt: expectedAt ? new Date(expectedAt).toISOString() : undefined,
      }),
    onSuccess: props.onSaved,
  });
  const terminal = claim.status === 'DELIVERED' || claim.status === 'REJECTED';
  return (
    <>
      <tr className="border-b last:border-0">
        <td className="p-3 font-mono text-xs">{claim.claimNo}</td>
        <td className="p-3">
          <p className="font-medium">{claim.productName}</p>
          <p className="font-mono text-xs text-muted-foreground">{claim.serialNo ?? '—'}</p>
        </td>
        <td className="p-3">
          <p>{claim.customerName}</p>
          <p className="text-xs text-muted-foreground">{claim.customerPhone ?? '—'}</p>
        </td>
        <td className="p-3">
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium">
            {props.statusLabel(claim.status)}
          </span>
        </td>
        <td className="p-3">
          {claim.inWarranty ? (
            <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
              <ShieldCheck className="h-4 w-4" aria-hidden /> {t('warranty.inWarranty')}
              {claim.warrantyExpiresAt
                ? ` (${t('electronics.till')} ${claim.warrantyExpiresAt.slice(0, 10)})`
                : ''}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-destructive">
              <ShieldOff className="h-4 w-4" aria-hidden /> {t('warranty.outOfWarranty')}
            </span>
          )}
        </td>
        <td className="p-3 text-muted-foreground">{claim.receivedAt.slice(0, 10)}</td>
        <td className="p-3">
          <div className="flex flex-wrap justify-end gap-1">
            {(CLAIM_NEXT[claim.status] ?? []).map((next) => (
              <Button
                key={next}
                size="sm"
                variant={next === 'REJECTED' ? 'ghost' : 'outline'}
                disabled={props.statusPending}
                onClick={() => props.onStatus(next)}
              >
                {props.statusLabel(next)}
              </Button>
            ))}
            <Button size="sm" variant="ghost" onClick={props.onToggle}>
              {t('warranty.details')}
            </Button>
          </div>
        </td>
      </tr>
      {props.expanded && (
        <tr className="border-b bg-muted/30 last:border-0">
          <td colSpan={7} className="p-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <p className="text-sm">
                <span className="font-medium">{t('warranty.issue')}:</span> {claim.issue}
              </p>
              <p className="text-sm text-muted-foreground">
                {claim.branch?.name ?? '—'} · {t('warranty.serviceCost')}: ৳{claim.serviceCost}
                {claim.expectedAt
                  ? ` · ${t('warranty.expectedAt')}: ${claim.expectedAt.slice(0, 10)}`
                  : ''}
                {claim.resolvedAt
                  ? ` · ${t('warranty.resolvedAt')}: ${claim.resolvedAt.slice(0, 10)}`
                  : ''}
              </p>
              {!terminal && (
                <>
                  <div>
                    <Label htmlFor={`notes-${claim.id}`}>{t('warranty.resolutionNotes')}</Label>
                    <Input
                      id={`notes-${claim.id}`}
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <Label htmlFor={`cost-${claim.id}`}>{t('warranty.serviceCost')}</Label>
                      <Input
                        id={`cost-${claim.id}`}
                        type="number"
                        value={cost}
                        onChange={(e) => setCost(e.target.value)}
                      />
                    </div>
                    <div>
                      <Label htmlFor={`expected-${claim.id}`}>{t('warranty.expectedAt')}</Label>
                      <Input
                        id={`expected-${claim.id}`}
                        type="date"
                        value={expectedAt}
                        onChange={(e) => setExpectedAt(e.target.value)}
                      />
                    </div>
                  </div>
                  <div>
                    <Button size="sm" disabled={save.isPending} onClick={() => save.mutate()}>
                      {save.isPending ? t('warranty.saving') : t('warranty.save')}
                    </Button>
                    {save.isError && (
                      <span className="ml-2 text-sm text-destructive">
                        {(save.error as Error).message}
                      </span>
                    )}
                  </div>
                </>
              )}
              {terminal && claim.resolutionNotes && (
                <p className="text-sm">
                  <span className="font-medium">{t('warranty.resolutionNotes')}:</span>{' '}
                  {claim.resolutionNotes}
                </p>
              )}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
