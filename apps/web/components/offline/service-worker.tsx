'use client';

import { useEffect } from 'react';

/**
 * Registers /sw.js (Phase 14 offline POS shell).
 * Production only by default — a caching SW fights Next.js HMR in dev —
 * unless NEXT_PUBLIC_ENABLE_SW=1. Fully guarded: unsupported browsers,
 * insecure contexts and registration failures are silent no-ops, so the
 * app behaves exactly as before where service workers are unavailable.
 */
export function ServiceWorkerRegistration() {
  useEffect(() => {
    try {
      const enabled =
        process.env.NODE_ENV === 'production' ||
        process.env.NEXT_PUBLIC_ENABLE_SW === '1';
      if (!enabled) return;
      if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
        // Registration failed (e.g. private mode) — online POS still works.
      });
    } catch {
      // Never let SW setup break the app.
    }
  }, []);
  return null;
}
