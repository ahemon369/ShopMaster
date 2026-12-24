'use client';

import { useQueryClient } from '@tanstack/react-query';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ApiError, api } from './api';
import {
  REVALIDATE_SESSION_EVENT,
  clearCachedSession,
  decideSessionFallback,
  loadCachedSession,
} from './offline/cached-session';
import { useSessionStore } from '@/stores/session';

/**
 * Refresh-on-load guard for protected /app pages: the access token lives in
 * memory only, so exchange the httpOnly refresh cookie for a fresh token;
 * if that fails, send the user to /login. Returns true once authenticated.
 *
 * Phase 14 follow-up (cold offline reload): if the refresh fails because
 * of the network (offline / gateway — NOT a 401) and a non-sensitive
 * cached profile exists (saved on the last successful /auth/me), enter
 * cached-session mode instead of bouncing to /login: the shell + POS
 * render from cache with a banner, sales queue in the outbox, and sync
 * stays gated. When connectivity returns (online event, 30s retry, or the
 * banner's retry button) the session is revalidated via refresh + me;
 * success replaces the cache and invalidates queries, a 401 clears the
 * cache and redirects to /login (outbox kept). Cached fallback is scoped
 * to /app routes — /admin and /onboarding keep the old login redirect.
 */

// AppShell and the page both call useProtected; dedupe the refresh /
// revalidation so concurrent mounts share one attempt (refresh rotates).
let refreshInFlight: Promise<unknown> | null = null;
function refreshOnce(): Promise<unknown> {
  refreshInFlight ??= api.refresh().finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

let revalidateInFlight: Promise<void> | null = null;
let lastRevalidateAt = 0;
const REVALIDATE_COOLDOWN_MS = 10_000;

export function useProtected(): boolean {
  const router = useRouter();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const accessToken = useSessionStore((s) => s.accessToken);
  const cachedSession = useSessionStore((s) => s.cachedSession);
  const [ready, setReady] = useState(false);

  const inApp = pathname === '/app' || (pathname?.startsWith('/app/') ?? false);

  // Initial gate: token already in memory, already in cached mode (only
  // counts inside /app), or refresh-on-load with cached-profile fallback
  // on network failure.
  useEffect(() => {
    if (accessToken || (cachedSession && inApp)) {
      setReady(true);
      return;
    }
    let cancelled = false;
    refreshOnce()
      .then(() => {
        if (!cancelled) setReady(true);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const cached = loadCachedSession();
        if (inApp && cached && decideSessionFallback(err, cached) === 'use-cached') {
          useSessionStore.getState().activateCachedSession(cached);
          setReady(true);
          return;
        }
        // 401 (api.refresh already cleared the cache) or no usable cache:
        // preserve the original behaviour.
        router.replace('/login');
      });
    return () => {
      cancelled = true;
    };
  }, [accessToken, cachedSession, inApp, router]);

  // Revalidation while in cached-session mode.
  useEffect(() => {
    if (!cachedSession) return;

    const revalidate = (force = false) => {
      if (revalidateInFlight) return;
      if (!force && Date.now() - lastRevalidateAt < REVALIDATE_COOLDOWN_MS) return;
      lastRevalidateAt = Date.now();
      revalidateInFlight = (async () => {
        try {
          await refreshOnce(); // setSession clears cachedSession on success
          await api.me(); // replaces the cached profile with fresh data
          await queryClient.invalidateQueries();
        } catch (err) {
          if (err instanceof ApiError && err.status === 401) {
            // Session definitively gone (expired/revoked): drop the cached
            // profile and go to login. The Dexie outbox is kept as-is.
            clearCachedSession();
            useSessionStore.getState().clearSession();
            router.replace('/login');
            return;
          }
          // Still unreachable (or refresh landed but me flaked): if a token
          // arrived, the shell's me query + its error fallback take over;
          // otherwise stay in cached mode and retry on the next trigger.
          if (useSessionStore.getState().accessToken) {
            await queryClient.invalidateQueries();
          }
        } finally {
          revalidateInFlight = null;
        }
      })();
    };

    const onOnline = () => revalidate(true);
    const onRetryRequest = () => revalidate(true);
    window.addEventListener('online', onOnline);
    window.addEventListener(REVALIDATE_SESSION_EVENT, onRetryRequest);
    // API may come back without an online event (server restart, captive
    // portal cleared): retry periodically while cached. Cooldown above
    // keeps this from hammering when several hook instances are mounted.
    const interval = setInterval(() => {
      if (navigator.onLine) revalidate();
    }, 30_000);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener(REVALIDATE_SESSION_EVENT, onRetryRequest);
      clearInterval(interval);
    };
  }, [cachedSession, queryClient, router]);

  return ready && Boolean(accessToken || (cachedSession && inApp));
}
