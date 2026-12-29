'use client';

import { Printer, X } from 'lucide-react';
import { taka } from '@/components/receipt';
import { Button } from '@/components/ui/button';
import type { CommissionPayout, SalaryEntry } from '@/lib/api';

/**
 * Printable employee payslip for one salary month. Earnings = SALARY /
 * BONUS / ADVANCE entries, deductions = DEDUCTION entries (POSTED only).
 * Printing uses #payslip-print + @media print CSS in globals.css.
 */
export function PayslipModal({
  employeeName,
  designation,
  month,
  entries,
  commission,
  shopName,
  onClose,
}: {
  employeeName: string;
  designation?: string | null;
  month: string;
  entries: SalaryEntry[];
  /** Staff commission for the same month (earned/paid/unpaid + payouts). */
  commission?: {
    earned: string;
    paid: string;
    unpaid: string;
    salesCount: number;
    payouts: CommissionPayout[];
  } | null;
  shopName?: string;
  onClose: () => void;
}) {
  const posted = entries.filter((e) => e.periodMonth === month && e.status === 'POSTED');
  const earnings = posted.filter((e) => e.type !== 'DEDUCTION');
  const deductions = posted.filter((e) => e.type === 'DEDUCTION');
  const commissionPayouts = (commission?.payouts ?? []).filter(
    (p) => p.periodMonth === month && p.status === 'POSTED',
  );
  const commissionPaidTotal = commissionPayouts.reduce((s, p) => s + Number(p.amount), 0);
  const totalEarnings =
    earnings.reduce((s, e) => s + Number(e.amount), 0) + commissionPaidTotal;
  const totalDeductions = deductions.reduce((s, e) => s + Number(e.amount), 0);
  const net = totalEarnings - totalDeductions;
  const hasAnything = posted.length > 0 || commissionPayouts.length > 0;
  const monthLabel = new Date(`${month}-01T00:00:00`).toLocaleDateString('en-GB', {
    month: 'long',
    year: 'numeric',
  });

  const row = (e: SalaryEntry) => (
    <tr key={e.id} className="border-b last:border-0">
      <td className="py-1.5 pr-3">
        {e.type}
        {e.note ? <span className="block text-xs text-neutral-500">{e.note}</span> : null}
      </td>
      <td className="py-1.5 pr-3 text-neutral-600">
        {e.paidDate} · {e.method}
        {e.bankAccount ? ` · ${e.bankAccount.name}` : ''}
      </td>
      <td className="py-1.5 text-right font-medium">{taka(e.amount)}</td>
    </tr>
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Payslip for ${employeeName}, ${monthLabel}`}
    >
      <div className="w-full max-w-2xl rounded-xl bg-background p-4 shadow-xl">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <p className="mr-auto font-semibold">
            Payslip — {employeeName} · {monthLabel}
          </p>
          <Button size="sm" onClick={() => window.print()} disabled={!hasAnything}>
            <Printer className="mr-1 h-4 w-4" aria-hidden /> Print payslip
          </Button>
          <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close payslip">
            <X className="h-4 w-4" aria-hidden />
          </Button>
        </div>

        <div className="rounded-lg border bg-neutral-200 p-3 dark:bg-neutral-800">
          <div id="payslip-print" className="mx-auto max-w-xl bg-white p-6 text-black">
            <div className="border-b pb-3 text-center">
              {shopName ? <p className="text-lg font-bold">{shopName}</p> : null}
              <p className="text-sm font-semibold uppercase tracking-wide">Salary payslip</p>
              <p className="text-xs text-neutral-600">{monthLabel}</p>
            </div>
            <div className="flex flex-wrap justify-between gap-2 py-3 text-sm">
              <p>
                <span className="text-neutral-500">Employee:</span>{' '}
                <span className="font-semibold">{employeeName}</span>
                {designation ? <span className="text-neutral-600"> · {designation}</span> : null}
              </p>
              <p>
                <span className="text-neutral-500">Period:</span> {month}
              </p>
            </div>

            {!hasAnything ? (
              <p className="py-6 text-center text-sm text-neutral-600">
                No salary entries for {monthLabel} yet. Record a salary payment first.
              </p>
            ) : (
              <>
                {earnings.length > 0 || commissionPayouts.length > 0 ? (
                  <>
                    <h3 className="mt-2 text-sm font-semibold">Earnings</h3>
                    <table className="w-full text-sm">
                      <tbody>
                        {earnings.map(row)}
                        {commissionPayouts.map((p) => (
                          <tr key={p.id} className="border-b last:border-0">
                            <td className="py-1.5 pr-3">
                              COMMISSION
                              {p.note ? (
                                <span className="block text-xs text-neutral-500">{p.note}</span>
                              ) : null}
                            </td>
                            <td className="py-1.5 pr-3 text-neutral-600">
                              {p.paidDate} · {p.method}
                              {p.bankAccount ? ` · ${p.bankAccount.name}` : ''}
                            </td>
                            <td className="py-1.5 text-right font-medium">{taka(p.amount)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </>
                ) : null}
                {deductions.length > 0 ? (
                  <>
                    <h3 className="mt-3 text-sm font-semibold">Deductions</h3>
                    <table className="w-full text-sm">
                      <tbody>{deductions.map(row)}</tbody>
                    </table>
                  </>
                ) : null}
                <dl className="mt-4 space-y-1 border-t pt-3 text-sm">
                  <div className="flex justify-between">
                    <dt>Total earnings</dt>
                    <dd className="font-medium">{taka(totalEarnings)}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>Total deductions</dt>
                    <dd className="font-medium">{taka(totalDeductions)}</dd>
                  </div>
                  {commission ? (
                    <div className="flex justify-between text-neutral-600">
                      <dt>
                        Commission earned ({commission.salesCount} sales) · unpaid{' '}
                        {taka(commission.unpaid)}
                      </dt>
                      <dd>{taka(commission.earned)}</dd>
                    </div>
                  ) : null}
                  <div className="flex justify-between border-t pt-2 text-base font-bold">
                    <dt>Net pay</dt>
                    <dd>{taka(net)}</dd>
                  </div>
                </dl>
                <div className="mt-10 flex justify-between text-xs text-neutral-600">
                  <p className="border-t border-neutral-400 pt-1">Employee signature</p>
                  <p className="border-t border-neutral-400 pt-1">Authorized signature</p>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
