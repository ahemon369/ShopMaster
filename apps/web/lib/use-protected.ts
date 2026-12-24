'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from './api';
import { useSessionStore } from '@/stores/session';

/**
 * Refresh-on-load guard for protected /app pages: the access token lives in
 * memory only, so exchange the httpOnly refresh cookie for a fresh token;
 * if that fails, send the user to /login. Returns true once authenticated.
 */
export function useProtected(): boolean {
  const router = useRouter();
  const accessToken = useSessionStore((s) => s.accessToken);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (accessToken) {
      setReady(true);
      return;
    }
    let cancelled = false;
    api
      .refresh()
      .then(() => {
        if (!cancelled) setReady(true);
      })
      .catch(() => {
        if (!cancelled) router.replace('/login');
      });
    return () => {
      cancelled = true;
    };
  }, [accessToken, router]);

  return ready && Boolean(accessToken);
}
