'use client';

import { useQuery } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { formatMoneyAmount, normalizeCurrency } from '@shopmaster/shared';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { useLang } from '@/lib/i18n';

/**
 * Public tenant portal (/tenant-portal/[token]) — no login. The owner
 * shares a private hashed-token link per lease; the tenant sees due,
 * invoices, receipts and lease summary. Never Qatar ID/NID.
 */
export default function TenantPortalPage() {
  const params = useParams<{ token: string }>();
  const { t, lang, setLang } = useLang();
  const portal = useQuery({
    queryKey: ['tenant-portal', params.token],
    queryFn: () => api.publicRentalPortal(params.token),
    retry: false,
  });
  const data = portal.data;
  const currency = normalizeCurrency(data?.currency);
  const money = (value: string | number) => formatMoneyAmount(value, currency);
  const property = data?.lease.unit?.property;
  const address = property
    ? [
        property.area,
        property.address,
        property.buildingNo ? `Building ${property.buildingNo}` : null,
        property.zone ? `Zone ${property.zone}` : null,
        property.street ? `Street ${property.street}` : null,
      ]
        .filter(Boolean)
        .join(', ')
    : '';

  return (
    <main className="mx-auto min-h-dvh w-full max-w-2xl space-y-4 p-4">
      <header className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          {data?.company.logoUrl ? (
            <img
              src={data.company.logoUrl}
              alt=""
              className="h-12 w-12 rounded-lg object-contain"
            />
          ) : null}
          <div>
            <h1 className="text-lg font-bold">{data?.company.name || t('portal.title')}</h1>
            <p className="text-sm text-muted-foreground">{t('portal.title')}</p>
          </div>
        </div>
        <Button size="sm" variant="outline" onClick={() => setLang(lang === 'bn' ? 'en' : 'bn')}>
          {lang === 'bn' ? 'English' : 'বাংলা'}
        </Button>
      </header>

      {portal.isLoading ? (
        <p className="text-sm text-muted-foreground">{t('portal.loading')}</p>
      ) : portal.isError || !data ? (
        <div className="rounded-xl border p-4 text-sm">{t('portal.invalid')}</div>
      ) : (
        <>
          <section className="rounded-xl border p-4">
            <h2 className="font-semibold">{data.tenantName}</h2>
            <p className="text-sm text-muted-foreground">
              {property?.name}
              {data.lease.unit ? ` · ${data.lease.unit.name}` : ''}
              {address ? ` · ${address}` : ''}
            </p>
            <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
              <div>
                <dt className="text-muted-foreground">{t('portal.totalDue')}</dt>
                <dd className="text-lg font-bold">{money(data.summary.totalDue)}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t('portal.totalPaid')}</dt>
                <dd className="text-lg font-semibold">{money(data.summary.totalPaid)}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t('portal.monthlyRent')}</dt>
                <dd className="font-medium">
                  {money(data.lease.monthlyRent)}
                  {data.lease.kahramaaIncluded ? ' · Kahramaa' : ''}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t('portal.nextDue')}</dt>
                <dd className="font-medium">{data.summary.nextDueDate ?? '—'}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t('portal.leasePeriod')}</dt>
                <dd className="font-medium">
                  {data.lease.startDate ?? '—'} → {data.lease.endDate ?? '…'}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t('portal.depositBalance')}</dt>
                <dd className="font-medium">{money(data.lease.depositBalance)}</dd>
              </div>
            </dl>
          </section>

          <section className="rounded-xl border p-4">
            <h2 className="font-semibold">{t('portal.invoices')}</h2>
            {data.invoices.length === 0 ? (
              <p className="mt-2 text-sm text-muted-foreground">{t('portal.noInvoices')}</p>
            ) : (
              <ul className="mt-2 divide-y text-sm">
                {data.invoices.map((inv) => (
                  <li key={inv.id} className="space-y-1 py-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{inv.number}</span>
                      <span className="text-muted-foreground">
                        {inv.period} · {inv.dueDate ?? ''}
                      </span>
                      <span className="ml-auto font-semibold">{money(inv.totalAmount)}</span>
                    </div>
                    <div className="flex flex-wrap gap-3 text-muted-foreground">
                      <span>
                        {t('portal.paid')}: {money(inv.paidAmount)}
                      </span>
                      <span>
                        {t('portal.due')}: {money(inv.dueAmount)}
                      </span>
                      <span>{inv.status}</span>
                    </div>
                    {(inv.charges ?? []).filter((c) => !c.waivedAt).length > 0 ? (
                      <ul className="text-muted-foreground">
                        {(inv.charges ?? [])
                          .filter((c) => !c.waivedAt)
                          .map((c, i) => (
                            <li key={i}>
                              {c.label || c.type}: {money(c.amount)}
                            </li>
                          ))}
                      </ul>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="rounded-xl border p-4">
            <h2 className="font-semibold">{t('portal.receipts')}</h2>
            {data.receipts.length === 0 ? (
              <p className="mt-2 text-sm text-muted-foreground">{t('portal.noReceipts')}</p>
            ) : (
              <ul className="mt-2 divide-y text-sm">
                {data.receipts.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-2 py-2">
                    <span className="font-medium">{r.invoiceNumber}</span>
                    <span className="text-muted-foreground">
                      {r.period} · {r.method} · {new Date(r.paidAt).toLocaleDateString()}
                      {r.reference ? ` · ${r.reference}` : ''}
                    </span>
                    <span className="ml-auto font-semibold">{money(r.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <footer className="pb-4 text-center text-xs text-muted-foreground">
            {[
              data.company.phone,
              data.company.email,
              data.company.crNo ? `CR ${data.company.crNo}` : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </footer>
        </>
      )}
    </main>
  );
}
