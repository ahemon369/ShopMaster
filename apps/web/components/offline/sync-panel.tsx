'use client';

import { formatBDT } from '@shopmaster/shared';
import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';
import {
  discardEntry,
  enqueueSale,
  getDeviceId,
  listOutbox,
  newUuid,
  registerBackgroundSync,
  updateOutboxEntry,
  type OutboxEntry,
} from '@/lib/offline/db';
import { OUTBOX_CHANGED_EVENT, notifyOutboxChanged } from '@/lib/offline/events';
import { syncOutbox } from '@/lib/offline/sync';
import { useLang } from '@/lib/i18n';
import { enqueueReturn } from '@/lib/offline/db';
import type { SnapshotProduct } from '@/lib/offline/types';
import { OfflineReturnForm } from './offline-return-form';
import { useSessionStore } from '@/stores/session';

function ageLabel(createdAt: number): string {
  const mins = Math.max(0, Math.floor((Date.now() - createdAt) / 60_000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

const STATUS_STYLE: Record<OutboxEntry['status'], string> = {
  PENDING: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200',
  SYNCING: 'border-sky-300 bg-sky-50 text-sky-900 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-200',
  CONFLICT: 'border-destructive/40 bg-destructive/10 text-destructive',
  FAILED: 'border-destructive/40 bg-destructive/10 text-destructive',
  SYNCED: 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200',
  DISCARDED: 'border-border bg-muted text-muted-foreground',
};

type Mode = 'edit' | 'force' | 'discard' | null;

/**
 * POS sync panel (Phase 14): every queued offline sale for this
 * business+branch with status/age/total/items, manual retry (always
 * available), and conflict resolution — edit quantities (superseding
 * entry), force-sync with reason (server permission decides), or explicit
 * discard with a typed reason (kept in the log, never hard-deleted).
 */
export function SyncPanel({
  tenantId,
  branchId,
  userId,
  productNames,
  snapshotProducts,
  onSynced,
}: {
  tenantId: string;
  branchId: string;
  userId: string;
  productNames?: Map<string, string>;
  snapshotProducts?: SnapshotProduct[];
  onSynced?: () => void;
}) {
  const { t } = useLang();
  const [entries, setEntries] = useState<OutboxEntry[]>([]);
  const [showLog, setShowLog] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [mode, setMode] = useState<{ key: string; mode: Mode }>({ key: '', mode: null });
  const [reason, setReason] = useState('');
  // Cached-session mode: entries can be reviewed/resolved offline, but
  // nothing syncs until the session is revalidated with a fresh token.
  const cachedSession = useSessionStore((s) => s.cachedSession);
  const [editQty, setEditQty] = useState<Record<number, string>>({});

  const refresh = useCallback(async () => {
    if (!tenantId || !branchId) return;
    try {
      const rows = await listOutbox({ tenantId, branchId });
      setEntries(rows.sort((a, b) => b.createdAt - a.createdAt));
    } catch {
      // IndexedDB unavailable — panel stays empty, online POS unaffected.
    }
  }, [tenantId, branchId]);

  useEffect(() => {
    void refresh();
    const interval = setInterval(() => void refresh(), 15_000);
    const onChanged = () => void refresh();
    window.addEventListener(OUTBOX_CHANGED_EVENT, onChanged);
    window.addEventListener('focus', onChanged);
    return () => {
      clearInterval(interval);
      window.removeEventListener(OUTBOX_CHANGED_EVENT, onChanged);
      window.removeEventListener('focus', onChanged);
    };
  }, [refresh]);

  const runSync = useCallback(
    async (onlyKeys?: string[]) => {
      const session = useSessionStore.getState();
      if (session.cachedSession || !session.accessToken || !navigator.onLine) {
        setMessage(
          'Offline — cached session: sales stay safely queued on this device and sync ' +
            'automatically once you reconnect and your session is revalidated.',
        );
        return;
      }
      setBusy(onlyKeys?.[0] ?? 'all');
      setMessage(null);
      try {
        const summary = await syncOutbox({
          tenantId,
          branchId,
          onlyKeys,
          getToken: () => useSessionStore.getState().accessToken,
          refreshToken: async () => (await api.refresh()).accessToken,
        });
        const parts: string[] = [];
        if (summary.synced) parts.push(`${summary.synced} synced`);
        if (summary.duplicates) parts.push(`${summary.duplicates} already on server`);
        if (summary.conflicts) parts.push(`${summary.conflicts} conflict(s) — review below`);
        if (summary.rejected) parts.push(`${summary.rejected} rejected — see error below`);
        if (summary.networkError) parts.push(`Still offline / server unreachable (${summary.networkError})`);
        if (summary.authError) parts.push(summary.authError);
        if (!parts.length) parts.push('Nothing to sync');
        setMessage(parts.join(' · '));
        if (summary.synced || summary.duplicates) onSynced?.();
      } catch (err) {
        setMessage(err instanceof Error ? err.message : 'Sync failed');
      } finally {
        setBusy(null);
        await refresh();
        notifyOutboxChanged();
      }
    },
    [tenantId, branchId, onSynced, refresh],
  );

  async function forceSync(entry: OutboxEntry) {
    if (!reason.trim()) {
      setMessage('Type a reason to force-sync (oversell) this sale.');
      return;
    }
    setBusy(entry.idempotencyKey);
    try {
      await updateOutboxEntry(entry.idempotencyKey, {
        status: 'PENDING',
        forceOversell: true,
        forceReason: reason.trim(),
      });
      setMode({ key: '', mode: null });
      setReason('');
      await runSync([entry.idempotencyKey]);
    } finally {
      setBusy(null);
      await refresh();
      notifyOutboxChanged();
    }
  }

  async function saveEditedQuantities(entry: OutboxEntry) {
    if (entry.kind === 'RETURN' && entry.returnPayload) {
      const items = entry.returnPayload.items
        .map((item, i) => ({ ...item, quantity: Math.floor(Number(editQty[i] ?? item.quantity) || 0) }))
        .filter((i) => i.quantity > 0);
      if (!items.length) { setMessage('At least one item must keep a quantity above zero — or discard.'); return; }
      setBusy(entry.idempotencyKey);
      try {
        const replacement = await enqueueReturn({
          tenantId, branchId, userId, deviceId: await getDeviceId(),
          returnPayload: { ...entry.returnPayload, items },
          supersedesKey: entry.idempotencyKey,
          itemSummary: `${entry.itemSummary} (quantities edited)`,
        });
        await discardEntry(entry.idempotencyKey, 'superseded');
        setMode({ key: '', mode: null });
        await registerBackgroundSync(); await refresh(); notifyOutboxChanged();
        await runSync([replacement.idempotencyKey]);
      } catch (err) {
        setMessage(err instanceof Error ? err.message : 'Could not save edited return');
      } finally { setBusy(null); await refresh(); notifyOutboxChanged(); }
      return;
    }
    const items = entry.payload.items
      .map((item, i) => {
        const qty = Number(editQty[i] ?? item.quantityDecimal ?? item.quantity ?? 0);
        return { item, qty };
      })
      .filter(({ qty }) => Number.isFinite(qty) && qty > 0)
      .map(({ item, qty }) => ({
        ...item,
        ...(item.quantityDecimal !== undefined
          ? { quantityDecimal: qty, quantity: undefined }
          : { quantity: Math.floor(qty), quantityDecimal: undefined }),
        ...(item.serialNos ? { serialNos: item.serialNos.slice(0, Math.floor(qty)) } : {}),
      }));
    if (items.length === 0) {
      setMessage('At least one item must keep a quantity above zero — or discard the sale.');
      return;
    }
    setBusy(entry.idempotencyKey);
    try {
      const deviceId = await getDeviceId();
      const replacementKey = newUuid();
      const replacement = await enqueueSale({
        tenantId,
        branchId,
        userId,
        deviceId,
        idempotencyKey: replacementKey,
        payload: { ...entry.payload, items, idempotencyKey: replacementKey },
        supersedesKey: entry.idempotencyKey,
        itemSummary: `${entry.itemSummary} (quantities edited)`,
      });
      // Only after the replacement is safely queued is the old entry
      // marked DISCARDED (kept in the log with reason 'superseded').
      await discardEntry(entry.idempotencyKey, 'superseded');
      setMode({ key: '', mode: null });
      await registerBackgroundSync();
      await refresh();
      notifyOutboxChanged();
      await runSync([replacement.idempotencyKey]);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Could not save edited sale');
    } finally {
      setBusy(null);
      await refresh();
      notifyOutboxChanged();
    }
  }

  async function discard(entry: OutboxEntry) {
    if (!reason.trim()) {
      setMessage('Type a reason to discard this offline sale.');
      return;
    }
    if (
      !window.confirm(
        `Discard this offline sale (${entry.itemSummary})? It will NOT be sent to the server. The entry stays in the log with your reason.`,
      )
    ) {
      return;
    }
    setBusy(entry.idempotencyKey);
    try {
      await discardEntry(entry.idempotencyKey, reason.trim());
      setMode({ key: '', mode: null });
      setReason('');
      setMessage('Offline sale discarded (kept in log below).');
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Discard failed');
    } finally {
      setBusy(null);
      await refresh();
      notifyOutboxChanged();
    }
  }

  const active = entries.filter((e) => e.status !== 'SYNCED' && e.status !== 'DISCARDED');
  const log = entries.filter((e) => e.status === 'SYNCED' || e.status === 'DISCARDED');
  const visible = showLog ? entries : active;

  return (
    <section className="min-w-0 space-y-3 rounded-xl border bg-card p-4" aria-label="Offline sync queue">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold">{t('offlineReturn.queueTitle')}</h2>
        <span className="text-xs text-muted-foreground">
          {active.length} waiting · {log.length} in log
        </span>
        <span className="ml-auto flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setShowLog((v) => !v)}
          >
            {showLog ? 'Hide log' : 'Show synced/discarded log'}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={busy !== null || cachedSession}
            title={cachedSession ? 'Available after your session is revalidated' : undefined}
            onClick={() => void runSync()}
          >
            <RefreshCw className={`mr-1 h-4 w-4 ${busy === 'all' ? 'animate-spin' : ''}`} aria-hidden />
            Retry all / Sync now
          </Button>
        </span>
      </div>
      {message ? <p className="text-sm text-muted-foreground" role="status">{message}</p> : null}
      <OfflineReturnForm tenantId={tenantId} branchId={branchId} userId={userId} products={snapshotProducts} />
      {visible.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No offline sales waiting. Sales completed without internet will queue here and sync
          automatically when the connection returns.
        </p>
      ) : (
        <ul className="divide-y">
          {visible.map((entry) => {
            const isMode = (m: Mode) => mode.key === entry.idempotencyKey && mode.mode === m;
            const openMode = (m: Mode) => {
              setReason('');
              if (m === 'edit') {
                setEditQty(
                  Object.fromEntries(
                    (entry.kind === 'RETURN'
                      ? (entry.returnPayload?.items ?? []).map((item) => ({ quantity: item.quantity, quantityDecimal: undefined }))
                      : entry.payload.items
                    ).map((item, i) => [
                      i,
                      String(item.quantityDecimal ?? item.quantity ?? 0),
                    ]),
                  ),
                );
              }
              setMode(isMode(m) ? { key: '', mode: null } : { key: entry.idempotencyKey, mode: m });
            };
            const resolvable = entry.status === 'CONFLICT' || entry.status === 'FAILED';
            return (
              <li key={entry.idempotencyKey} className="space-y-2 py-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${STATUS_STYLE[entry.status]}`}
                  >
                    {entry.status}
                  </span>
                  {entry.kind === 'RETURN' ? (
                    <span className="rounded-full border border-violet-300 bg-violet-50 px-2 py-0.5 text-[11px] font-semibold text-violet-900 dark:border-violet-900 dark:bg-violet-950/40 dark:text-violet-200">
                      {t('offlineReturn.returnBadge')}
                    </span>
                  ) : null}
                  <span className="font-medium">{entry.itemSummary}</span>
                  <span className="text-xs text-muted-foreground">
                    ref {entry.idempotencyKey.slice(0, 8)} · {ageLabel(entry.createdAt)} · attempts{' '}
                    {entry.attempts}
                  </span>
                  <span className="ml-auto font-semibold">
                    {entry.totalPoisha !== undefined ? formatBDT(entry.totalPoisha) : '—'}
                  </span>
                </div>
                {entry.invoiceNo ? (
                  <p className="text-xs text-muted-foreground">Invoice {entry.invoiceNo}</p>
                ) : null}
                {entry.supersedesKey ? (
                  <p className="text-xs text-muted-foreground">
                    Replaces ref {entry.supersedesKey.slice(0, 8)}
                  </p>
                ) : null}
                {entry.discardReason ? (
                  <p className="text-xs text-muted-foreground">
                    Discard reason: {entry.discardReason}
                  </p>
                ) : null}
                {entry.lastError && entry.status !== 'SYNCED' ? (
                  <p className="text-xs text-destructive">
                    {entry.errorCode ? `[${entry.errorCode}] ` : ''}
                    {entry.lastError}
                  </p>
                ) : null}
                {entry.conflictDetails?.length ? (
                  <ul className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs">
                    {entry.conflictDetails.map((c) => (
                      <li key={c.productId}>
                        <strong>{c.productName}</strong>: requested {c.requested}, available{' '}
                        {c.available}
                      </li>
                    ))}
                  </ul>
                ) : null}

                {entry.status !== 'SYNCED' && entry.status !== 'DISCARDED' ? (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy !== null || cachedSession}
                      title={
                        cachedSession ? 'Available after your session is revalidated' : undefined
                      }
                      onClick={() => void runSync([entry.idempotencyKey])}
                    >
                      Retry
                    </Button>
                    {resolvable ? (
                      <>
                        <Button type="button" size="sm" variant="outline" onClick={() => openMode('edit')}>
                          {entry.kind === 'RETURN' ? t('offlineReturn.editQty') : 'Edit quantities'}
                        </Button>
                        {entry.kind !== 'RETURN' ? (
                          <Button type="button" size="sm" variant="outline" onClick={() => openMode('force')}>
                            Force sync (oversell)
                          </Button>
                        ) : null}
                      </>
                    ) : null}
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="text-destructive"
                      onClick={() => openMode('discard')}
                    >
                      Discard…
                    </Button>
                  </div>
                ) : null}

                {isMode('edit') ? (
                  <div className="space-y-2 rounded-lg border p-3">
                    <p className="text-xs text-muted-foreground">
                      Set quantities to what is actually available (0 removes the line). Saving
                      queues a replacement sale and marks this one discarded as
                      &ldquo;superseded&rdquo;. Recorded payments stay as entered — the server
                      recomputes the total, so any difference becomes due/change.
                    </p>
                    {(entry.kind === 'RETURN'
                      ? (entry.returnPayload?.items ?? []).map((item) => ({
                          productId: item.productId ?? item.saleItemId ?? '',
                          name: item.productName,
                          quantityDecimal: undefined as number | undefined,
                          displayUnit: undefined as string | undefined,
                        }))
                      : entry.payload.items.map((item) => ({ ...item, name: undefined as string | undefined }))
                    ).map((item, i) => (
                      <label key={i} className="flex items-center gap-2 text-xs">
                        <span className="min-w-40 flex-1">
                          {item.name ?? productNames?.get(item.productId) ?? `Product ${item.productId.slice(0, 8)}`}
                          {item.quantityDecimal !== undefined
                            ? ` (${item.displayUnit ?? 'kg'})`
                            : ''}
                        </span>
                        <Input
                          value={editQty[i] ?? ''}
                          inputMode="decimal"
                          aria-label={`New quantity for line ${i + 1}`}
                          className="h-8 w-24"
                          onChange={(e) =>
                            setEditQty((prev) => ({ ...prev, [i]: e.target.value }))
                          }
                        />
                      </label>
                    ))}
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy !== null}
                      onClick={() => void saveEditedQuantities(entry)}
                    >
                      {entry.kind === 'RETURN' ? t('offlineReturn.saveEdited') : 'Save edited sale & sync'}
                    </Button>
                  </div>
                ) : null}

                {isMode('force') ? (
                  <div className="flex flex-wrap gap-2 rounded-lg border p-3">
                    <Input
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="Reason for overselling (required, audited)"
                      aria-label="Force-sync reason"
                      className="min-w-56 flex-1"
                    />
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy !== null || !reason.trim()}
                      onClick={() => void forceSync(entry)}
                    >
                      Force sync
                    </Button>
                    <p className="w-full text-xs text-muted-foreground">
                      The server checks your permission — without it this will be rejected and the
                      error shown here.
                    </p>
                  </div>
                ) : null}

                {isMode('discard') ? (
                  <div className="flex flex-wrap gap-2 rounded-lg border p-3">
                    <Input
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="Reason for discarding (required, kept in log)"
                      aria-label="Discard reason"
                      className="min-w-56 flex-1"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      disabled={busy !== null || !reason.trim()}
                      onClick={() => void discard(entry)}
                    >
                      Discard sale
                    </Button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
