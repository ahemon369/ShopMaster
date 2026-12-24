import { env } from './env';
import { useSessionStore } from '@/stores/session';

export interface AuthResponse {
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  user: {
    id: string;
    email: string;
    fullName: string;
    emailVerified: boolean;
    isSuperAdmin: boolean;
  };
  tenant: { id: string; name: string; slug: string; shopType: string; status: string };
  role: string;
  permissions: string[];
}

export interface MeResponse {
  user: {
    id: string;
    email: string;
    fullName: string;
    phone: string | null;
    emailVerified: boolean;
    emailVerifiedAt: string | null;
    isSuperAdmin: boolean;
  };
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

  // ---------------------------------------------------------- Phase 2 catalog
  categories: () => request<Category[]>('/categories', { method: 'GET' }, true),
  createCategory: (input: { name: string; parentId?: string }) =>
    request<Category>('/categories', { method: 'POST', body: JSON.stringify(input) }, true),
  archiveCategory: (id: string) => request(`/categories/${id}`, { method: 'DELETE' }, true),

  units: () => request<Unit[]>('/units', { method: 'GET' }, true),

  products: (params: { search?: string; categoryId?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.search) qs.set('search', params.search);
    if (params.categoryId) qs.set('categoryId', params.categoryId);
    qs.set('pageSize', '100');
    return request<{ items: Product[]; total: number }>(
      `/products?${qs.toString()}`,
      { method: 'GET' },
      true,
    );
  },
  createProduct: (input: CreateProductInput) =>
    request<Product>('/products', { method: 'POST', body: JSON.stringify(input) }, true),
  archiveProduct: (id: string) => request(`/products/${id}`, { method: 'DELETE' }, true),

  inventory: (branchId?: string) =>
    request<InventoryResponse>(
      `/inventory${branchId ? `?branchId=${branchId}` : ''}`,
      { method: 'GET' },
      true,
    ),
  adjustStock: (input: {
    branchId: string;
    productId: string;
    quantityDelta: number;
    reason: string;
  }) => request('/inventory/adjustments', { method: 'POST', body: JSON.stringify(input) }, true),
  // ------------------------------------------------- Phase 4 auth completion
  forgotPassword: (email: string) =>
    request<{ ok: true; message: string }>('/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),
  resetPassword: (token: string, newPassword: string) =>
    request<{ ok: true }>('/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ token, newPassword }),
    }),
  verifyEmail: (token: string) =>
    request<{ ok: true }>('/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),
  resendVerification: (email: string) =>
    request<{ ok: true; message: string }>('/auth/resend-verification', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),
  sessions: () => request<SessionInfo[]>('/auth/sessions', { method: 'GET' }, true),
  revokeSession: (familyId: string) =>
    request(`/auth/sessions/${familyId}`, { method: 'DELETE' }, true),
  revokeOtherSessions: () =>
    request<{ ok: true; revoked: number }>(
      '/auth/sessions/revoke-others',
      { method: 'POST', body: '{}' },
      true,
    ),
};

export interface SessionInfo {
  familyId: string;
  deviceLabel: string | null;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
  isCurrent: boolean;
}

export interface Category {
  id: string;
  name: string;
  parentId: string | null;
  sortOrder: number;
  isActive: boolean;
}

export interface Unit {
  id: string;
  name: string;
  shortCode: string;
}

export interface Product {
  id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  categoryId: string | null;
  unitId: string;
  costPricePoisha: number;
  salePricePoisha: number;
  trackStock: boolean;
  reorderLevel: number;
  isActive: boolean;
  category: { id: string; name: string } | null;
  unit: { id: string; name: string; shortCode: string };
}

export interface CreateProductInput {
  name: string;
  categoryId?: string;
  unitId: string;
  sku?: string;
  barcode?: string;
  costPricePoisha: number;
  salePricePoisha: number;
  reorderLevel: number;
  branchId?: string;
  openingQuantity?: number;
}

export interface InventoryItem {
  productId: string;
  name: string;
  sku: string | null;
  unitShortCode: string;
  reorderLevel: number;
  branchId: string;
  quantity: number;
  lowStock: boolean;
}

export interface InventoryResponse {
  branch: { id: string; name: string; code: string };
  items: InventoryItem[];
}
