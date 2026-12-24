import { env } from './env';
import { useSessionStore } from '@/stores/session';

export interface AuthResponse {
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  user: { id: string; email: string; fullName: string };
  tenant: { id: string; name: string; slug: string; shopType: string; status: string };
  role: string;
  permissions: string[];
}

export interface MeResponse {
  user: { id: string; email: string; fullName: string; phone: string | null };
  tenant: AuthResponse['tenant'];
  role: string;
  permissions: string[];
  branches: { id: string; name: string; code: string; isMain: boolean }[];
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit = {}, auth = false): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('Content-Type', 'application/json');
  if (auth) {
    const token = useSessionStore.getState().accessToken;
    if (token) headers.set('Authorization', `Bearer ${token}`);
  }
  const res = await fetch(`${env.NEXT_PUBLIC_API_URL}${path}`, {
    ...init,
    headers,
    credentials: 'include', // refresh-token httpOnly cookie
  });
  const body = (await res.json().catch(() => null)) as
    T | { error?: { message?: string; details?: string[] } } | null;
  if (!res.ok) {
    const err = (body as { error?: { message?: string; details?: string[] } } | null)?.error;
    throw new ApiError(
      err?.details?.join(', ') || err?.message || `Request failed (${res.status})`,
      res.status,
    );
  }
  return body as T;
}

function storeSession(auth: AuthResponse): AuthResponse {
  useSessionStore.getState().setSession(auth.accessToken, auth.tenant.id);
  return auth;
}

export const api = {
  register: (input: {
    shopName: string;
    shopType: string;
    ownerName: string;
    email: string;
    phone?: string;
    password: string;
  }) =>
    request<AuthResponse>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(input),
    }).then(storeSession),

  login: (input: { email: string; password: string }) =>
    request<AuthResponse>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(input),
    }).then(storeSession),

  /** Refresh-on-load: exchange the httpOnly cookie for a fresh access token. */
  refresh: () =>
    request<AuthResponse>('/auth/refresh', { method: 'POST', body: '{}' }).then(storeSession),

  logout: async () => {
    try {
      await request('/auth/logout', { method: 'POST', body: '{}' }, true);
    } finally {
      useSessionStore.getState().clearSession();
    }
  },

  me: () => request<MeResponse>('/auth/me', { method: 'GET' }, true),

  branches: () => request<MeResponse['branches']>('/branches', { method: 'GET' }, true),
};
