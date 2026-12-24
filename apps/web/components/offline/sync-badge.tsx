'use client';

import { AlertTriangle, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { outboxCounts, type OutboxCounts } from '@/lib/offline/db';
import { OUTBOX_CHANGED_EVENT, notifyOutboxChanged } from '@/lib/offline/events';
import { syncOutbox } from '@/lib/offline/sync';
import { useSessionStore } from '@/stores/session';

/**
 * Shell sync badge (Phase 14): pending/conflict/failed counts for the
 * current business, plus a warning when unsynced sales belong to ANOTHER
 * business on this device (they are kept, never deleted — switch back to
 * that business to sync them). Also owns the global sync triggers:
 * browser `online`, service-worker Background Sync message, and mount.
 */
export function SyncBadge({ tenantId }: { tenantId: string }) {
  const [counts, setCounts] = useState<OutboxCounts | null>(null);
  const [syncing, setSyncing] = useState(false);
  const tenantRef = useRef(tenantId);
  tenantRef.current = tenantId;
  // Re-run the mount sync trigger when revalidation lands a fresh token
  // (cachedSession flips off) — that is the moment queued sales may sync.
  const accessToken = useSessionStore((s) => s.accessToken);
  const cachedSession = useSessionStore((s) => s.cachedSession);

  const refreshCounts = useCallback(async () => {
    try {
      setCounts(await outboxCounts(tenantRef.current));
    } catch {
      // IndexedDB unavailable (private mode etc.) — badge just stays hidden.
    }
  }, []);

  const runSync = useCallback(async () => {
    // Sync only when online with a revalidated token; in cached-session
    // mode the badge still shows counts, sales just wait in the outbox.
    const session = useSessionStore.getState();
    if (session.cachedSession || !session.accessToken || !navigator.onLine) {
      await refreshCounts();
      return;
    }
    setSyncing(true);
    try {
      await syncOutbox({
        tenantId: tenantRef.current,
        getToken: () => useSessionStore.getState().accessToken,
        refreshToken: async () => (await api.refresh()).accessToken,
      });
    } catch {
      // syncOutbox records per-entry errors; nothing to surface here.
    } finally {
      setSyncing(false);
      await refreshCounts();
      notifyOutboxChanged();
    }
  }, [refreshCounts]);

  useEffect(() => {
    void refreshCounts();
    // POS-load / shell-load trigger: try to flush anything queued.
    void runSync();
    const interval = setInterval(() => void refreshCounts(), 15_000);
    const onFocus = () => void refreshCounts();
    const onOnline = () => void runSync();
    const onOutboxChanged = () => void refreshCounts();
    const onSwMessage = (event: MessageEvent) => {
      if ((event.data as { type?: string } | null)?.type === 'POS_SYNC_REQUEST') {
        void runSync();
      }
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onOnline);
    window.addEventListener(OUTBOX_CHANGED_EVENT, onOutboxChanged);
    navigator.serviceWorker?.addEventListener('message', onSwMessage);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onOnline);
      window.removeEventListener(OUTBOX_CHANGED_EVENT, onOutboxChanged);
      navigator.serviceWorker?.removeEventListener('message', onSwMessage);
    };
  }, [refreshCounts, runSync, tenantId, accessToken, cachedSession]);

  if (!counts) return null;
  const { pending, conflict, failed, otherTenantUnsynced } = counts;
  if (pending + conflict + failed + otherTenantUnsynced === 0) return null;

  const parts: string[] = [];
  if (pending) parts.push(`${pending} pending`);
  if (conflict) parts.push(`${conflict} conflict`);
  if (failed) parts.push(`${failed} failed`);
  if (otherTenantUnsynced) parts.push(`${otherTenantUnsynced} in another business`);

  return (
    <Link
      href="/app/pos"
      title={
        otherTenantUnsynced
          ? 'Unsynced offline sales from another business are kept on this device. Switch to that business and open POS to sync them — they are never deleted automatically.'
          : 'Offline sales waiting to sync — open POS to review'
      }
      className={`flex items-center gap-1.5 rounded-md border px-2 py-1.5 text-xs font-medium ${
        conflict || failed
          ? 'border-destructive/40 bg-destructive/10 text-destructive'
          : 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200'
      }`}
    >
      {conflict || failed ? (
        <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
      ) : (
        <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} aria-hidden />
      )}
      <span className="hidden sm:inline">Offline sync: {parts.join(' · ')}</span>
      <span className="sm:hidden">{pending + conflict + failed + otherTenantUnsynced}</span>
    </Link>
  );
}
