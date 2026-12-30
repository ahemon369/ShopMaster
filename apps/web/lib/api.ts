import { env } from './env';
import { asList, asPagedList } from './list-response';
import {
  clearCachedSession,
  loadCachedSession,
  saveCachedSession,
  toCachedSessionProfile,
} from './offline/cached-session';
import type { PosSnapshot, PosSnapshotUnchanged } from './offline/types';

export type { PosSnapshot } from './offline/types';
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
  tenant: {
    id: string;
    name: string;
    slug: string;
    shopType: string;
    status: string;
    businessType: { code: string; name: string } | null;
    logoUrl: string | null;
  };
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

let refreshInFlight: Promise<AuthResponse> | null = null;
function refreshOnce(): Promise<AuthResponse> {
  refreshInFlight ??= request<AuthResponse>('/auth/refresh', {
    method: 'POST',
    body: '{}',
  })
    .then(storeSession)
    .catch((err: unknown) => {
      if (err instanceof ApiError && err.status === 401) clearCachedSession();
      throw err;
    })
    .finally(() => {
      refreshInFlight = null;
    });
  return refreshInFlight;
}

async function request<T>(
  path: string,
  init: RequestInit = {},
  auth = false,
  retried = false,
): Promise<T> {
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
    // Access token expired mid-session (e.g. POS offline-catalog refresh):
    // rotate via refresh cookie once and retry once instead of surfacing
    // a transient "Unauthorized".
    if (auth && !retried && res.status === 401 && !path.startsWith('/auth/')) {
      await refreshOnce();
      return request<T>(path, init, auth, true);
    }
    const err = (body as { error?: { message?: string; details?: string[] } } | null)?.error;
    throw new ApiError(
      err?.details?.join(', ') || err?.message || `Request failed (${res.status})`,
      res.status,
    );
  }
  return body as T;
}

/** Authenticated CSV download: fetch as blob (token never goes in a URL),
 * then trigger a browser download. Filename from Content-Disposition. */
async function downloadCsv(path: string, fallbackName: string): Promise<void> {
  const token = useSessionStore.getState().accessToken;
  const res = await fetch(`${env.NEXT_PUBLIC_API_URL}${path}`, {
    method: 'GET',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    credentials: 'include',
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as {
      error?: { message?: string; details?: string[] };
    } | null;
    throw new ApiError(
      body?.error?.details?.join(', ') || body?.error?.message || `Download failed (${res.status})`,
      res.status,
    );
  }
  const disposition = res.headers.get('content-disposition') ?? '';
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition);
  const filename = match?.[1] ? decodeURIComponent(match[1]) : fallbackName;
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/** Multipart CSV import — no manual Content-Type, the browser sets the boundary. */
async function importProductsCsv(file: File, mode: 'skip' | 'update'): Promise<ImportReport> {
  const token = useSessionStore.getState().accessToken;
  const form = new FormData();
  form.append('file', file);
  const res = await fetch(`${env.NEXT_PUBLIC_API_URL}/products/import?mode=${mode}`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    credentials: 'include',
    body: form,
  });
  const body = (await res.json().catch(() => null)) as
    ImportReport | { error?: { message?: string; details?: string[] } } | null;
  if (!res.ok) {
    const err = (body as { error?: { message?: string; details?: string[] } } | null)?.error;
    throw new ApiError(
      err?.details?.join(', ') || err?.message || `Import failed (${res.status})`,
      res.status,
    );
  }
  return body as ImportReport;
}

function storeSession(auth: AuthResponse): AuthResponse {
  // A cached profile belonging to a different user/business (login as
  // someone else, business switch) must not survive into the new session:
  // drop it until the next /auth/me saves the fresh one. Same user+business
  // (plain refresh/revalidation) keeps it as the offline fallback.
  const cached = loadCachedSession();
  if (cached && (cached.user.id !== auth.user.id || cached.tenant.id !== auth.tenant.id)) {
    clearCachedSession();
  }
  useSessionStore.getState().setSession(auth.accessToken, auth.tenant.id);
  return auth;
}

/** Logo upload limits mirror the API business-logo rule (uploads.service). */
export const LOGO_MAX_BYTES = 5 * 1024 * 1024;
export const LOGO_CONTENT_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

/** Returns an error message, or null when the file is an acceptable logo. */
export function validateLogoFile(file: { type: string; size: number }): string | null {
  if (!(LOGO_CONTENT_TYPES as readonly string[]).includes(file.type)) {
    return 'Logo must be a JPG, PNG or WebP image';
  }
  if (!Number.isInteger(file.size) || file.size <= 0) return 'Logo file is empty';
  if (file.size > LOGO_MAX_BYTES) return 'Logo must be 5MB or smaller';
  return null;
}

/** Rental document limits mirror the API rental-doc rule (uploads.service). */
export const RENTAL_DOC_MAX_BYTES = 10 * 1024 * 1024;
export const RENTAL_DOC_CONTENT_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
] as const;

/** Returns an error message, or null when the file is an acceptable
 * tenant document (Qatar ID / contract / cheque copy). */
export function validateRentalDocumentFile(file: { type: string; size: number }): string | null {
  if (!(RENTAL_DOC_CONTENT_TYPES as readonly string[]).includes(file.type)) {
    return 'Document must be a JPG, PNG, WebP image or PDF';
  }
  if (!Number.isInteger(file.size) || file.size <= 0) return 'Document file is empty';
  if (file.size > RENTAL_DOC_MAX_BYTES) return 'Document must be 10MB or smaller';
  return null;
}

async function uploadImage(
  file: File,
  purpose: 'product-image' | 'business-logo',
): Promise<string> {
  const presign = await request<{
    uploadUrl: string;
    objectKey: string;
    publicUrl?: string;
    requiredHeaders: Record<string, string>;
  }>(
    '/uploads/presign',
    {
      method: 'POST',
      body: JSON.stringify({ purpose, contentType: file.type, sizeBytes: file.size }),
    },
    true,
  );
  const put = await fetch(presign.uploadUrl, {
    method: 'PUT',
    headers: presign.requiredHeaders,
    body: file,
  });
  if (!put.ok) throw new ApiError(`Image upload failed (${put.status})`, put.status);
  // Prefer the public CDN URL; without one the object key URL only works
  // if the bucket itself is public — the server documents this.
  return presign.publicUrl ?? presign.uploadUrl.split('?')[0] ?? presign.objectKey;
}

/** Rental-doc upload: presign (rental.manage) -> PUT to R2 -> URL + key
 * for the RentalDocument record. */
async function uploadRentalDocumentFile(file: File): Promise<{ fileUrl: string; fileKey: string }> {
  const invalid = validateRentalDocumentFile(file);
  if (invalid) throw new ApiError(invalid, 400);
  const presign = await request<{
    uploadUrl: string;
    objectKey: string;
    publicUrl?: string;
    requiredHeaders: Record<string, string>;
  }>(
    '/uploads/presign',
    {
      method: 'POST',
      body: JSON.stringify({
        purpose: 'rental-doc',
        contentType: file.type,
        sizeBytes: file.size,
      }),
    },
    true,
  );
  const put = await fetch(presign.uploadUrl, {
    method: 'PUT',
    headers: presign.requiredHeaders,
    body: file,
  });
  if (!put.ok) throw new ApiError(`Document upload failed (${put.status})`, put.status);
  return {
    fileUrl: presign.publicUrl ?? presign.uploadUrl.split('?')[0] ?? presign.objectKey,
    fileKey: presign.objectKey,
  };
}

export const api = {
  register: (input: {
    shopName: string;
    businessTypeCode: string;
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

  /**
   * Refresh-on-load: exchange the httpOnly cookie for a fresh access token.
   * A definitive 401 means the session is gone, so the offline cached
   * profile is cleared too (outbox untouched); a network failure keeps it
   * for the cached-session fallback.
   */
  refresh: () => refreshOnce(),

  logout: async () => {
    try {
      await request('/auth/logout', { method: 'POST', body: '{}' }, true);
    } finally {
      // Explicit logout clears the cached profile even when the request
      // itself fails offline. The Dexie outbox is never deleted here —
      // unsynced sales stay on-device for the next sign-in to sync.
      clearCachedSession();
      useSessionStore.getState().clearSession();
    }
  },

  /** Every successful /auth/me refreshes the non-sensitive cached profile
   * (no tokens/passwords/phone) used by the offline cold-reload fallback. */
  me: () =>
    request<MeResponse>('/auth/me', { method: 'GET' }, true).then((me) => {
      saveCachedSession(toCachedSessionProfile(me, useSessionStore.getState().branchId));
      return me;
    }),

  branches: () => request<Branch[]>('/branches', { method: 'GET' }, true),
  createBranch: (input: { name: string; code: string; address?: string; phone?: string }) =>
    request<Branch>('/branches', { method: 'POST', body: JSON.stringify(input) }, true),
  updateBranch: (
    id: string,
    input: { name?: string; code?: string; address?: string; phone?: string; isActive?: boolean },
  ) => request<Branch>(`/branches/${id}`, { method: 'PATCH', body: JSON.stringify(input) }, true),
  deactivateBranch: (id: string) => request<Branch>(`/branches/${id}`, { method: 'DELETE' }, true),

  // ------------------------------------------- Phase 5 multi-tenant businesses
  businessTypes: () => request<BusinessType[]>('/business-types', { method: 'GET' }),
  businesses: () => request<BusinessSummary[]>('/businesses', { method: 'GET' }, true),
  createBusiness: (input: CreateBusinessInput) =>
    request<BusinessProfile>('/businesses', { method: 'POST', body: JSON.stringify(input) }, true),
  switchBusiness: (tenantId: string) =>
    request<AuthResponse>(
      '/auth/switch-business',
      {
        method: 'POST',
        body: JSON.stringify({ tenantId }),
      },
      true,
    ).then(storeSession),
  currentBusiness: () => request<BusinessProfile>('/businesses/current', { method: 'GET' }, true),
  updateBusiness: (input: UpdateBusinessInput) =>
    request<BusinessProfile>(
      '/businesses/current',
      {
        method: 'PATCH',
        body: JSON.stringify(input),
      },
      true,
    ),

  members: () => request<Member[]>('/members', { method: 'GET' }, true),
  updateMember: (
    membershipId: string,
    input: { roleId?: string; branchIds?: string[]; status?: 'ACTIVE' | 'DISABLED' },
  ) =>
    request<Member>(
      `/members/${membershipId}`,
      {
        method: 'PATCH',
        body: JSON.stringify(input),
      },
      true,
    ),
  // Bare array today; asList also accepts { items } so the invite/member
  // role dropdowns never silently render empty on a shape drift.
  roles: () =>
    request<unknown>('/roles', { method: 'GET' }, true).then((body) => asList<RoleInfo>(body)),
  createRole: (input: { name: string; permissions: string[] }) =>
    request<RoleInfo>('/roles', { method: 'POST', body: JSON.stringify(input) }, true),
  updateRole: (id: string, input: { name?: string; permissions?: string[] }) =>
    request<RoleInfo>(`/roles/${id}`, { method: 'PATCH', body: JSON.stringify(input) }, true),
  deleteRole: (id: string) =>
    request<{ deleted: boolean }>(`/roles/${id}`, { method: 'DELETE' }, true),
  invitations: () => request<Invitation[]>('/members/invitations', { method: 'GET' }, true),
  inviteMember: (input: { email: string; roleId: string; branchIds?: string[] }) =>
    request<Invitation & { devInvitationToken?: string }>(
      '/members/invitations',
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
      true,
    ),
  revokeInvitation: (id: string) =>
    request(`/members/invitations/${id}`, { method: 'DELETE' }, true),
  acceptInvitation: (input: { token: string; name?: string; password?: string; phone?: string }) =>
    request<AuthResponse>(
      '/auth/accept-invitation',
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
      true,
    ).then(storeSession),

  // ---------------------------------------------------------- Phase 2 catalog
  categories: () => request<Category[]>('/categories', { method: 'GET' }, true),
  createCategory: (input: { name: string; parentId?: string }) =>
    request<Category>('/categories', { method: 'POST', body: JSON.stringify(input) }, true),
  archiveCategory: (id: string) => request(`/categories/${id}`, { method: 'DELETE' }, true),

  units: () => request<Unit[]>('/units', { method: 'GET' }, true),

  products: (params: { search?: string; categoryId?: string; brandId?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.search) qs.set('search', params.search);
    if (params.categoryId) qs.set('categoryId', params.categoryId);
    if (params.brandId) qs.set('brandId', params.brandId);
    qs.set('pageSize', '100');
    return request<{ items: Product[]; total: number }>(
      `/products?${qs.toString()}`,
      { method: 'GET' },
      true,
    );
  },
  createProduct: (input: CreateProductInput) =>
    request<Product>('/products', { method: 'POST', body: JSON.stringify(input) }, true),

  // Phase 16 — direct-to-R2 presigned uploads. The file goes browser -> R2;
  // the API only signs. 503 STORAGE_NOT_CONFIGURED surfaces as ApiError with
  // a paste-a-URL hint from the server.
  uploadsStatus: () => request<{ configured: boolean }>('/uploads/status', { method: 'GET' }, true),
  uploadProductImage: (file: File): Promise<string> => uploadImage(file, 'product-image'),
  uploadBusinessLogo: (file: File): Promise<string> => {
    const invalid = validateLogoFile(file);
    if (invalid) return Promise.reject(new ApiError(invalid, 400));
    return uploadImage(file, 'business-logo');
  },
  archiveProduct: (id: string) => request(`/products/${id}`, { method: 'DELETE' }, true),

  inventory: (branchId?: string) =>
    request<InventoryResponse>(
      `/inventory${branchId ? `?branchId=${branchId}` : ''}`,
      { method: 'GET' },
      true,
    ),
  expiryAlertList: (params: { branchId?: string; bucket?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.branchId) qs.set('branchId', params.branchId);
    if (params.bucket) qs.set('bucket', params.bucket);
    const suffix = qs.toString() ? `?${qs}` : '';
    return request<ExpiryAlertsResponse>(`/inventory/expiry${suffix}`, { method: 'GET' }, true);
  },
  inventoryInsights: (
    params: {
      branchId?: string;
      deadDays?: number;
      leadDays?: number;
      safetyDays?: number;
      coverDays?: number;
    } = {},
  ) => {
    const qs = new URLSearchParams();
    if (params.branchId) qs.set('branchId', params.branchId);
    if (params.deadDays) qs.set('deadDays', String(params.deadDays));
    if (params.leadDays) qs.set('leadDays', String(params.leadDays));
    if (params.safetyDays !== undefined) qs.set('safetyDays', String(params.safetyDays));
    if (params.coverDays) qs.set('coverDays', String(params.coverDays));
    const suffix = qs.toString() ? `?${qs}` : '';
    return request<InventoryInsightsResponse>(
      `/inventory/insights${suffix}`,
      { method: 'GET' },
      true,
    );
  },
  exportInsightsCsv: (
    type: 'dead' | 'reorder',
    params: {
      branchId?: string;
      deadDays?: number;
      leadDays?: number;
      safetyDays?: number;
      coverDays?: number;
    } = {},
  ) => {
    const qs = new URLSearchParams({ type });
    if (params.branchId) qs.set('branchId', params.branchId);
    if (params.deadDays) qs.set('deadDays', String(params.deadDays));
    if (params.leadDays) qs.set('leadDays', String(params.leadDays));
    if (params.safetyDays !== undefined) qs.set('safetyDays', String(params.safetyDays));
    if (params.coverDays) qs.set('coverDays', String(params.coverDays));
    return downloadCsv(`/inventory/insights/export.csv?${qs}`, `inventory-insights-${type}.csv`);
  },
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

  // ---------------------------------------------------- Phase 6 dashboard
  dashboardSummary: (params: DashboardParams) =>
    request<DashboardSummary>(`/dashboard/summary?${dashboardQs(params)}`, { method: 'GET' }, true),
  salesAnalytics: (params: DashboardParams) =>
    request<SalesAnalytics>(
      `/dashboard/sales-analytics?${dashboardQs(params)}`,
      { method: 'GET' },
      true,
    ),
  topProducts: (params: DashboardParams & { limit?: number }) =>
    request<TopProducts>(
      `/dashboard/top-products?${dashboardQs(params)}&limit=${params.limit ?? 5}`,
      { method: 'GET' },
      true,
    ),
  paymentStatistics: (params: DashboardParams) =>
    request<PaymentStatistics>(
      `/dashboard/payment-statistics?${dashboardQs(params)}`,
      { method: 'GET' },
      true,
    ),
  recentTransactions: (params: DashboardParams & { limit?: number }) =>
    request<RecentTransactions>(
      `/dashboard/recent-transactions?${dashboardQs(params)}&limit=${params.limit ?? 10}`,
      { method: 'GET' },
      true,
    ),
  dashboardLowStock: (branchId?: string | null, limit = 10) =>
    request<DashboardLowStock>(
      `/dashboard/low-stock?limit=${limit}${branchId && branchId !== 'all' ? `&branchId=${branchId}` : ''}`,
      { method: 'GET' },
      true,
    ),
  notifications: (
    page = 1,
    pageSize = 20,
    filters: { type?: string; severity?: string; unreadOnly?: boolean } = {},
  ) => {
    const qs = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (filters.type) qs.set('type', filters.type);
    if (filters.severity) qs.set('severity', filters.severity);
    if (filters.unreadOnly) qs.set('unreadOnly', 'true');
    return request<Partial<NotificationsResponse>>(
      `/notifications?${qs.toString()}`,
      { method: 'GET' },
      true,
    ).then((body) => {
      const items = asList<AppNotification>(body);
      return {
        items,
        total: typeof body?.total === 'number' ? body.total : items.length,
        // Never let a missing count disable "Mark all read" while unread
        // rows are on screen.
        unreadCount:
          typeof body?.unreadCount === 'number'
            ? body.unreadCount
            : items.filter((n) => n.status === 'UNREAD').length,
        page: typeof body?.page === 'number' ? body.page : page,
        pageSize: typeof body?.pageSize === 'number' ? body.pageSize : pageSize,
      } satisfies NotificationsResponse;
    });
  },
  notificationPreferences: () =>
    request<NotificationPreferences>('/notifications/preferences', { method: 'GET' }, true),
  updateNotificationPreferences: (
    scope: 'mine' | 'tenant',
    preferences: { type: string; inAppEnabled: boolean; emailEnabled: boolean }[],
  ) =>
    request<NotificationPreferences>(
      '/notifications/preferences',
      { method: 'PATCH', body: JSON.stringify({ scope, preferences }) },
      true,
    ),
  sendDailySummaryTest: () =>
    request<{
      tenantId: string;
      date: string;
      status: string;
      recipients: string[];
    }>('/notifications/daily-summary/test', { method: 'POST', body: '{}' }, true),
  runNotificationChecks: () =>
    request<{ tenantsChecked: number; created: number; byType: Record<string, number> }>(
      '/notifications/run-checks',
      { method: 'POST', body: '{}' },
      true,
    ),

  // ------------------------------------------------- Phase 13 reports
  report: (name: string, params: ReportParams) =>
    request<ReportTable>(`/reports/${name}?${reportQs(params)}`, { method: 'GET' }, true),
  downloadReport: (name: string, params: ReportParams, format: 'csv' | 'pdf') =>
    downloadCsv(`/reports/${name}?${reportQs(params, format)}`, `${name}.${format}`),
  unreadNotificationCount: () =>
    request<{ unreadCount: number }>('/notifications/unread-count', { method: 'GET' }, true),
  markNotificationRead: (id: string) =>
    request<{ ok: true }>(`/notifications/${id}/read`, { method: 'PATCH', body: '{}' }, true),
  markAllNotificationsRead: () =>
    request<{ ok: true; updated: number }>(
      '/notifications/read-all',
      { method: 'POST', body: '{}' },
      true,
    ),

  // ------------------------------------------------------ Phase 7 POS/billing
  posProducts: (branchId: string, search?: string) => {
    const qs = new URLSearchParams({ branchId, limit: '20' });
    if (search) qs.set('search', search);
    return request<{ branchId: string; items: PosProduct[] }>(
      `/pos/products?${qs.toString()}`,
      { method: 'GET' },
      true,
    );
  },
  createSale: (input: CreateSaleInput) =>
    request<SaleDetail>('/sales', { method: 'POST', body: JSON.stringify(input) }, true),
  coupons: () => request<{ items: Coupon[] }>('/coupons', { method: 'GET' }, true),
  createCoupon: (input: CouponInput) =>
    request<Coupon>('/coupons', { method: 'POST', body: JSON.stringify(input) }, true),
  updateCoupon: (id: string, input: Partial<CouponInput>) =>
    request<Coupon>(`/coupons/${id}`, { method: 'PATCH', body: JSON.stringify(input) }, true),
  deleteCoupon: (id: string) => request<{ ok: true }>(`/coupons/${id}`, { method: 'DELETE' }, true),
  offers: () => request<{ items: OfferCampaign[] }>('/offers', { method: 'GET' }, true),
  activeOffers: () => request<{ items: ActiveOffer[] }>('/offers/active', { method: 'GET' }, true),
  createOffer: (input: OfferInput) =>
    request<OfferCampaign>('/offers', { method: 'POST', body: JSON.stringify(input) }, true),
  updateOffer: (id: string, input: Partial<OfferInput>) =>
    request<OfferCampaign>(`/offers/${id}`, { method: 'PATCH', body: JSON.stringify(input) }, true),
  deleteOffer: (id: string) => request<{ ok: true }>(`/offers/${id}`, { method: 'DELETE' }, true),
  offerAudience: (id: string, filter = 'all') =>
    request<OfferAudience>(`/offers/${id}/audience?filter=${filter}`, { method: 'GET' }, true),
  markOfferSent: (id: string, customerId: string) =>
    request<{ ok: true; sentCount: number; alreadySent: boolean }>(
      `/offers/${id}/sends`,
      { method: 'POST', body: JSON.stringify({ customerId }) },
      true,
    ),
  validateCoupon: (code: string, subtotal: number) =>
    request<CouponValidation>(
      '/coupons/validate',
      { method: 'POST', body: JSON.stringify({ code, subtotal }) },
      true,
    ),
  /** Phase 14: full catalog/customer snapshot cached in IndexedDB for offline POS. */
  posSnapshot: (branchId: string, since?: string | number) =>
    request<PosSnapshot | PosSnapshotUnchanged>(
      `/pos/snapshot?branchId=${encodeURIComponent(branchId)}${
        since !== undefined ? `&since=${encodeURIComponent(String(since))}` : ''
      }`,
      { method: 'GET' },
      true,
    ),
  sales: (
    params: {
      search?: string;
      status?: string;
      branchId?: string;
      from?: string;
      to?: string;
      page?: number;
      pageSize?: number;
    } = {},
  ) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, String(v));
    return request<{ items: SaleListItem[]; total: number; page: number; pageSize: number }>(
      `/sales?${qs.toString()}`,
      { method: 'GET' },
      true,
    );
  },
  sale: (id: string) => request<SaleDetail>(`/sales/${id}`, { method: 'GET' }, true),
  returnSale: (
    id: string,
    input: {
      items: { saleItemId: string; quantity: number }[];
      refundMethod?: string;
      reason?: string;
    },
  ) =>
    request<{ returnId: string; sale: SaleDetail }>(
      `/sales/${id}/returns`,
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  voidSale: (id: string) =>
    request<SaleDetail>(`/sales/${id}/void`, { method: 'POST', body: '{}' }, true),
  exchanges: (
    params: { status?: string; branchId?: string; search?: string; page?: number } = {},
  ) => {
    const qs = new URLSearchParams({ pageSize: '50' });
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, String(v));
    return request<ExchangeRegister>(`/sales/exchanges?${qs.toString()}`, { method: 'GET' }, true);
  },
  quotations: (params: { status?: string; branchId?: string; search?: string } = {}) => {
    const qs = new URLSearchParams({ pageSize: '50' });
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    return request<{ items: Quotation[]; total: number }>(
      `/quotations?${qs.toString()}`,
      { method: 'GET' },
      true,
    );
  },
  quotation: (id: string) => request<Quotation>(`/quotations/${id}`, { method: 'GET' }, true),
  createQuotation: (input: QuotationInput) =>
    request<Quotation>('/quotations', { method: 'POST', body: JSON.stringify(input) }, true),
  updateQuotation: (id: string, input: QuotationInput) =>
    request<Quotation>(`/quotations/${id}`, { method: 'PATCH', body: JSON.stringify(input) }, true),
  setQuotationStatus: (id: string, status: string) =>
    request<Quotation>(
      `/quotations/${id}/status`,
      { method: 'PATCH', body: JSON.stringify({ status }) },
      true,
    ),
  deleteQuotation: (id: string) =>
    request<{ ok: true }>(`/quotations/${id}`, { method: 'DELETE' }, true),
  convertQuotation: (id: string, input: { payments?: { method: string; amount: number }[] } = {}) =>
    request<{ quotation: Quotation; sale: SaleDetail }>(
      `/quotations/${id}/convert`,
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  challans: (params: { status?: string; branchId?: string; search?: string } = {}) => {
    const qs = new URLSearchParams({ pageSize: '50' });
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    return request<{ items: DeliveryChallan[]; total: number }>(
      `/challans?${qs.toString()}`,
      { method: 'GET' },
      true,
    );
  },
  challan: (id: string) => request<DeliveryChallan>(`/challans/${id}`, { method: 'GET' }, true),
  createChallan: (input: ChallanInput) =>
    request<DeliveryChallan>('/challans', { method: 'POST', body: JSON.stringify(input) }, true),
  updateChallan: (id: string, input: ChallanInput) =>
    request<DeliveryChallan>(
      `/challans/${id}`,
      { method: 'PATCH', body: JSON.stringify(input) },
      true,
    ),
  setChallanStatus: (id: string, status: string, receivedBy?: string) =>
    request<DeliveryChallan>(
      `/challans/${id}/status`,
      { method: 'PATCH', body: JSON.stringify({ status, receivedBy }) },
      true,
    ),
  deleteChallan: (id: string) =>
    request<{ ok: true }>(`/challans/${id}`, { method: 'DELETE' }, true),
  serviceJobs: (params: { status?: string; branchId?: string; search?: string } = {}) => {
    const qs = new URLSearchParams({ pageSize: '50' });
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    return request<{ items: ServiceJob[]; total: number }>(
      `/service-jobs?${qs.toString()}`,
      { method: 'GET' },
      true,
    );
  },
  serviceJobSummary: (branchId?: string) =>
    request<ServiceJobSummary>(
      `/service-jobs/summary${branchId ? `?branchId=${encodeURIComponent(branchId)}` : ''}`,
      { method: 'GET' },
      true,
    ),
  serviceJob: (id: string) => request<ServiceJob>(`/service-jobs/${id}`, { method: 'GET' }, true),
  createServiceJob: (input: ServiceJobInput) =>
    request<ServiceJob>('/service-jobs', { method: 'POST', body: JSON.stringify(input) }, true),
  updateServiceJob: (id: string, input: Partial<ServiceJobInput>) =>
    request<ServiceJob>(
      `/service-jobs/${id}`,
      { method: 'PATCH', body: JSON.stringify(input) },
      true,
    ),
  setServiceJobStatus: (
    id: string,
    input: {
      status: string;
      finalCost?: number;
      partsCost?: number;
      diagnosis?: string;
      deliveredTo?: string;
      paymentAmount?: number;
      paymentMethod?: string;
    },
  ) =>
    request<ServiceJob>(
      `/service-jobs/${id}/status`,
      { method: 'PATCH', body: JSON.stringify(input) },
      true,
    ),
  collectServiceJobPayment: (
    id: string,
    input: { amount: number; method?: string; note?: string },
  ) =>
    request<ServiceJob>(
      `/service-jobs/${id}/payments`,
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  deleteServiceJob: (id: string) =>
    request<{ ok: true }>(`/service-jobs/${id}`, { method: 'DELETE' }, true),

  deliveries: (params: { status?: string; branchId?: string; search?: string } = {}) => {
    const qs = new URLSearchParams({ pageSize: '50' });
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    return request<{ items: Delivery[]; total: number }>(
      `/deliveries?${qs.toString()}`,
      { method: 'GET' },
      true,
    );
  },
  deliverySummary: (branchId?: string) =>
    request<DeliverySummary>(
      `/deliveries/summary${branchId ? `?branchId=${encodeURIComponent(branchId)}` : ''}`,
      { method: 'GET' },
      true,
    ),
  deliverySettlements: (branchId?: string) =>
    request<DeliverySettlements>(
      `/deliveries/settlements${branchId ? `?branchId=${encodeURIComponent(branchId)}` : ''}`,
      { method: 'GET' },
      true,
    ),
  settleDeliveryCod: (deliveryIds: string[]) =>
    request<{ ok: true; settled: number; total: string }>(
      '/deliveries/settlements',
      { method: 'POST', body: JSON.stringify({ deliveryIds }) },
      true,
    ),
  delivery: (id: string) => request<Delivery>(`/deliveries/${id}`, { method: 'GET' }, true),
  createDelivery: (input: DeliveryInput) =>
    request<Delivery>('/deliveries', { method: 'POST', body: JSON.stringify(input) }, true),
  updateDelivery: (id: string, input: Partial<DeliveryInput>) =>
    request<Delivery>(`/deliveries/${id}`, { method: 'PATCH', body: JSON.stringify(input) }, true),
  setDeliveryStatus: (
    id: string,
    input: {
      status: string;
      riderEmployeeId?: string;
      riderName?: string;
      riderPhone?: string;
      proofNote?: string;
      failureReason?: string;
      codCollectedAmount?: number;
      codMethod?: string;
    },
  ) =>
    request<Delivery>(
      `/deliveries/${id}/status`,
      { method: 'PATCH', body: JSON.stringify(input) },
      true,
    ),
  collectDeliveryCod: (id: string, input: { amount: number; method?: string }) =>
    request<Delivery>(
      `/deliveries/${id}/cod`,
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  deleteDelivery: (id: string) =>
    request<{ ok: true }>(`/deliveries/${id}`, { method: 'DELETE' }, true),

  emiPlans: (params: { settlementStatus?: string; branchId?: string; search?: string } = {}) => {
    const qs = new URLSearchParams({ pageSize: '50' });
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    return request<{ items: EmiPlan[]; total: number }>(
      `/emi-plans?${qs.toString()}`,
      { method: 'GET' },
      true,
    );
  },
  emiSummary: (branchId?: string) =>
    request<EmiSummary>(
      `/emi-plans/summary${branchId ? `?branchId=${encodeURIComponent(branchId)}` : ''}`,
      { method: 'GET' },
      true,
    ),
  emiPlan: (id: string) => request<EmiPlan>(`/emi-plans/${id}`, { method: 'GET' }, true),
  emiSettlement: (
    id: string,
    input: { action: 'RECEIVED' | 'PENDING'; amount?: number; reference?: string },
  ) =>
    request<EmiPlan>(
      `/emi-plans/${id}/settlement`,
      { method: 'PATCH', body: JSON.stringify(input) },
      true,
    ),

  // ------------------------------------------------ Home Rent plan
  rentalSummary: (period?: string) =>
    request<RentalSummary>(
      `/rental/summary${period ? `?period=${encodeURIComponent(period)}` : ''}`,
      { method: 'GET' },
      true,
    ),
  rentalProfitReport: (params: { from?: string; to?: string; propertyId?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.from) qs.set('from', params.from);
    if (params.to) qs.set('to', params.to);
    if (params.propertyId) qs.set('propertyId', params.propertyId);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<RentalProfitReport>(`/rental/profit-report${suffix}`, { method: 'GET' }, true);
  },
  exportRentalProfitCsv: (params: { from?: string; to?: string; propertyId?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.from) qs.set('from', params.from);
    if (params.to) qs.set('to', params.to);
    if (params.propertyId) qs.set('propertyId', params.propertyId);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return downloadCsv(`/rental/profit-report/export.csv${suffix}`, 'home-rent-profit.csv');
  },
  rentalReminders: (filter?: string) =>
    request<RentalReminders>(
      `/rental/reminders${filter ? `?filter=${encodeURIComponent(filter)}` : ''}`,
      { method: 'GET' },
      true,
    ),
  markRentalReminders: (leaseIds: string[]) =>
    request<{ markedCount: number; skipped: string[]; createdAt: string }>(
      '/rental/reminders/mark',
      { method: 'POST', body: JSON.stringify({ leaseIds, channel: 'WHATSAPP' }) },
      true,
    ),
  rentalProperties: () =>
    request<{ items: RentalProperty[] }>('/rental/properties', { method: 'GET' }, true),
  createRentalProperty: (input: {
    name: string;
    address?: string;
    buildingNo?: string;
    zone?: string;
    street?: string;
    eleNo?: string;
    area?: string;
    note?: string;
  }) =>
    request<RentalProperty>(
      '/rental/properties',
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  deleteRentalProperty: (id: string) =>
    request<{ ok: true }>(`/rental/properties/${id}`, { method: 'DELETE' }, true),
  rentalUnits: (propertyId?: string) =>
    request<{ items: RentalUnit[] }>(
      `/rental/units${propertyId ? `?propertyId=${encodeURIComponent(propertyId)}` : ''}`,
      { method: 'GET' },
      true,
    ),
  createRentalUnit: (input: {
    propertyId: string;
    name: string;
    floor?: string;
    propertyType?: string;
    monthlyRent: number;
    status?: 'VACANT' | 'MAINTENANCE';
    note?: string;
  }) => request<RentalUnit>('/rental/units', { method: 'POST', body: JSON.stringify(input) }, true),
  deleteRentalUnit: (id: string) =>
    request<{ ok: true }>(`/rental/units/${id}`, { method: 'DELETE' }, true),
  rentalTenants: () =>
    request<{ items: RentalTenant[] }>('/rental/tenants', { method: 'GET' }, true),
  createRentalTenant: (input: {
    name: string;
    phone: string;
    nid?: string;
    address?: string;
    note?: string;
  }) =>
    request<RentalTenant>('/rental/tenants', { method: 'POST', body: JSON.stringify(input) }, true),
  deleteRentalTenant: (id: string) =>
    request<{ ok: true }>(`/rental/tenants/${id}`, { method: 'DELETE' }, true),
  rentalDocuments: (
    params: { rentalTenantId?: string; leaseId?: string; propertyId?: string; type?: string } = {},
  ) => {
    const qs = new URLSearchParams();
    if (params.rentalTenantId) qs.set('rentalTenantId', params.rentalTenantId);
    if (params.leaseId) qs.set('leaseId', params.leaseId);
    if (params.propertyId) qs.set('propertyId', params.propertyId);
    if (params.type) qs.set('type', params.type);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{ items: RentalDocument[] }>(
      `/rental/documents${suffix}`,
      { method: 'GET' },
      true,
    );
  },
  /** Upload file to R2 (rental-doc purpose) then save the document record. */
  uploadRentalDocument: async (input: {
    file: File;
    rentalTenantId?: string;
    leaseId?: string;
    propertyId?: string;
    type: RentalDocumentType;
    name?: string;
    note?: string;
  }): Promise<RentalDocument> => {
    const { fileUrl, fileKey } = await uploadRentalDocumentFile(input.file);
    return request<RentalDocument>(
      '/rental/documents',
      {
        method: 'POST',
        body: JSON.stringify({
          ...(input.rentalTenantId ? { rentalTenantId: input.rentalTenantId } : {}),
          ...(input.leaseId ? { leaseId: input.leaseId } : {}),
          ...(input.propertyId ? { propertyId: input.propertyId } : {}),
          type: input.type,
          name: input.name?.trim() || input.file.name,
          fileUrl,
          fileKey,
          contentType: input.file.type,
          sizeBytes: input.file.size,
          ...(input.note?.trim() ? { note: input.note.trim() } : {}),
        }),
      },
      true,
    );
  },
  updateRentalDocument: (
    id: string,
    input: { name?: string; type?: RentalDocumentType; note?: string },
  ) =>
    request<RentalDocument>(
      `/rental/documents/${id}`,
      { method: 'PATCH', body: JSON.stringify(input) },
      true,
    ),
  deleteRentalDocument: (id: string) =>
    request<{ ok: true }>(`/rental/documents/${id}`, { method: 'DELETE' }, true),
  rentCheques: (params: { status?: string; rentalTenantId?: string; leaseId?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.status) qs.set('status', params.status);
    if (params.rentalTenantId) qs.set('rentalTenantId', params.rentalTenantId);
    if (params.leaseId) qs.set('leaseId', params.leaseId);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{ items: RentCheque[]; summary: RentChequeSummary }>(
      `/rental/cheques${suffix}`,
      { method: 'GET' },
      true,
    );
  },
  createRentCheque: (input: {
    rentalTenantId?: string;
    leaseId?: string;
    rentInvoiceId?: string;
    bankName: string;
    chequeNo: string;
    amount: number;
    dueDate: string;
    note?: string;
  }) =>
    request<RentCheque>('/rental/cheques', { method: 'POST', body: JSON.stringify(input) }, true),
  updateRentCheque: (
    id: string,
    input: {
      bankName?: string;
      chequeNo?: string;
      amount?: number;
      dueDate?: string;
      note?: string;
    },
  ) =>
    request<RentCheque>(
      `/rental/cheques/${id}`,
      { method: 'PATCH', body: JSON.stringify(input) },
      true,
    ),
  setRentChequeStatus: (id: string, status: RentChequeStatus, collectInvoice?: boolean) =>
    request<RentCheque>(
      `/rental/cheques/${id}/status`,
      { method: 'POST', body: JSON.stringify({ status, collectInvoice }) },
      true,
    ),
  deleteRentCheque: (id: string) =>
    request<{ ok: true }>(`/rental/cheques/${id}`, { method: 'DELETE' }, true),
  rentalLeases: (status?: string) =>
    request<{ items: RentalLease[] }>(
      `/rental/leases${status ? `?status=${encodeURIComponent(status)}` : ''}`,
      { method: 'GET' },
      true,
    ),
  createRentalLease: (input: {
    unitId: string;
    rentalTenantId: string;
    startDate: string;
    endDate?: string;
    monthlyRent?: number;
    dueDay?: number;
    advanceAmount?: number;
    securityDepositAmount?: number;
    kahramaaIncluded?: boolean;
    annualIncreasePercent?: number;
    nextIncreaseDate?: string;
    note?: string;
  }) =>
    request<RentalLease & { currentMonthInvoice: { id: string; number: string } | null }>(
      '/rental/leases',
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  updateRentalLease: (
    id: string,
    input: {
      startDate?: string;
      endDate?: string;
      monthlyRent?: number;
      dueDay?: number;
      advanceAmount?: number;
      securityDepositAmount?: number;
      kahramaaIncluded?: boolean;
      annualIncreasePercent?: number;
      nextIncreaseDate?: string;
    },
  ) =>
    request<RentalLease>(
      `/rental/leases/${id}`,
      { method: 'PATCH', body: JSON.stringify(input) },
      true,
    ),
  rentalLeaseContract: (id: string) =>
    request<RentalLeaseContract>(`/rental/leases/${id}/contract`, { method: 'GET' }, true),
  renewRentalLease: (
    id: string,
    input: {
      monthlyRent?: number;
      startDate?: string;
      endDate?: string;
      dueDay?: number;
      advanceAmount?: number;
      securityDepositAmount?: number;
      kahramaaIncluded?: boolean;
      annualIncreasePercent?: number;
      nextIncreaseDate?: string;
    } = {},
  ) =>
    request<RentalLease & { renewedFromLeaseId: string }>(
      `/rental/leases/${id}/renew`,
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  rentalLeaseDeposit: (id: string) =>
    request<RentalLeaseDeposit>(`/rental/leases/${id}/deposit`, { method: 'GET' }, true),
  createRentalDepositTransaction: (
    id: string,
    input: {
      type: RentalDepositTransactionType;
      amount: number;
      method?: 'CASH' | 'BANK';
      rentInvoiceId?: string;
      bankAccountId?: string;
      reference?: string;
      note?: string;
    },
  ) =>
    request<RentalLeaseDeposit & { transaction: RentalDepositTransaction | null }>(
      `/rental/leases/${id}/deposit-transactions`,
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  endRentalLease: (id: string, input: { endDate?: string } = {}) =>
    request<RentalLease>(
      `/rental/leases/${id}/end`,
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  rentalPortalLinkStatus: (leaseId: string) =>
    request<RentalPortalLinkStatus>(
      `/rental/leases/${leaseId}/portal-link`,
      { method: 'GET' },
      true,
    ),
  generateRentalPortalLink: (leaseId: string) =>
    request<RentalPortalLinkGenerated>(
      `/rental/leases/${leaseId}/portal-link`,
      { method: 'POST', body: '{}' },
      true,
    ),
  revokeRentalPortalLink: (leaseId: string) =>
    request<RentalPortalLinkStatus>(
      `/rental/leases/${leaseId}/portal-link`,
      { method: 'DELETE' },
      true,
    ),
  publicRentalPortal: (token: string) =>
    request<PublicRentalPortal>(`/public/rental-portal/${encodeURIComponent(token)}`, {
      method: 'GET',
    }),
  generateRentInvoices: (period: string) =>
    request<{
      period: string;
      leases: number;
      created: number;
      skipped: number;
      numbers: string[];
    }>('/rental/invoices/generate', { method: 'POST', body: JSON.stringify({ period }) }, true),
  rentInvoices: (
    params: { status?: string; period?: string; dueOnly?: boolean; search?: string } = {},
  ) => {
    const qs = new URLSearchParams({ pageSize: '100' });
    if (params.status) qs.set('status', params.status);
    if (params.period) qs.set('period', params.period);
    if (params.dueOnly) qs.set('dueOnly', 'true');
    if (params.search) qs.set('search', params.search);
    return request<{
      items: RentInvoice[];
      total: number;
      currency?: string;
      company?: RentalCompany;
    }>(`/rental/invoices?${qs.toString()}`, { method: 'GET' }, true);
  },
  rentInvoice: (id: string) =>
    request<RentInvoice>(`/rental/invoices/${id}`, { method: 'GET' }, true),
  addRentCharge: (
    id: string,
    input: {
      type: 'GAS' | 'WATER' | 'ELECTRICITY' | 'KAHRAMAA' | 'OTHER';
      label?: string;
      amount: number;
    },
  ) =>
    request<RentInvoice>(
      `/rental/invoices/${id}/charges`,
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  waiveRentLateFee: (id: string, note?: string) =>
    request<RentInvoice>(
      `/rental/invoices/${id}/late-fee/waive`,
      { method: 'POST', body: JSON.stringify(note ? { note } : {}) },
      true,
    ),
  collectRent: (id: string, input: { amount: number; method?: string; reference?: string }) =>
    request<RentInvoice>(
      `/rental/invoices/${id}/payments`,
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  voidRentInvoice: (id: string) =>
    request<RentInvoice>(`/rental/invoices/${id}/void`, { method: 'POST', body: '{}' }, true),
  rentalMaintenance: (propertyId?: string) =>
    request<{ items: RentalMaintenance[] }>(
      `/rental/maintenance${propertyId ? `?propertyId=${encodeURIComponent(propertyId)}` : ''}`,
      { method: 'GET' },
      true,
    ),
  createRentalMaintenance: (input: {
    propertyId: string;
    unitId?: string;
    title: string;
    amount: number;
    method?: string;
    expenseDate?: string;
    note?: string;
  }) =>
    request<RentalMaintenance>(
      '/rental/maintenance',
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),

  giftCards: (params: { status?: string; branchId?: string; search?: string } = {}) => {
    const qs = new URLSearchParams({ pageSize: '50' });
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    return request<GiftCardList>(`/gift-cards?${qs.toString()}`, { method: 'GET' }, true);
  },
  giftCard: (id: string) => request<GiftCard>(`/gift-cards/${id}`, { method: 'GET' }, true),
  issueGiftCard: (input: IssueGiftCardInput) =>
    request<GiftCard & { code: string }>(
      '/gift-cards',
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  lookupGiftCard: (code: string) =>
    request<GiftCardLookup>(
      '/gift-cards/lookup',
      { method: 'POST', body: JSON.stringify({ code }) },
      true,
    ),
  voidGiftCard: (
    id: string,
    input: { method?: string; reference?: string; bankAccountId?: string; reason?: string },
  ) =>
    request<GiftCard>(
      `/gift-cards/${id}/void`,
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  customerWallet: (customerId: string) =>
    request<CustomerWallet>(`/customers/${customerId}/wallet`, { method: 'GET' }, true),
  walletTopUp: (
    customerId: string,
    input: { amount: number; method?: string; reference?: string; note?: string },
  ) =>
    request<CustomerWallet>(
      `/customers/${customerId}/wallet/top-up`,
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  walletRefund: (
    customerId: string,
    input: { amount: number; method?: string; reference?: string; note?: string },
  ) =>
    request<CustomerWallet>(
      `/customers/${customerId}/wallet/refund`,
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),

  publicCatalog: (slug: string) =>
    request<PublicCatalog>(`/public/catalog/${encodeURIComponent(slug)}`, { method: 'GET' }),
  createOrderRequest: (
    slug: string,
    input: {
      customerName: string;
      customerPhone: string;
      note?: string;
      items: { productId: string; quantity: number }[];
    },
  ) =>
    request<OrderRequest>(`/public/catalog/${encodeURIComponent(slug)}/order-requests`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  orderRequests: (params: { status?: string; search?: string } = {}) => {
    const qs = new URLSearchParams({ pageSize: '50' });
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    return request<{ items: OrderRequest[]; total: number; newCount: number }>(
      `/order-requests?${qs.toString()}`,
      { method: 'GET' },
      true,
    );
  },
  setOrderRequestStatus: (id: string, status: string) =>
    request<OrderRequest>(
      `/order-requests/${id}/status`,
      { method: 'PATCH', body: JSON.stringify({ status }) },
      true,
    ),

  parseFacebookOrder: (text: string) =>
    request<ParsedFacebookOrder>(
      '/facebook-orders/parse',
      { method: 'POST', body: JSON.stringify({ text }) },
      true,
    ),
  facebookOrders: (params: { status?: string; search?: string } = {}) => {
    const qs = new URLSearchParams({ pageSize: '50' });
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    return request<{ items: OrderRequest[]; total: number }>(
      `/facebook-orders?${qs.toString()}`,
      { method: 'GET' },
      true,
    );
  },
  createFacebookOrder: (input: FacebookOrderInput) =>
    request<FacebookOrderResult>(
      '/facebook-orders',
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  convertFacebookOrder: (
    id: string,
    input: {
      branchId: string;
      mode: 'QUOTATION' | 'INVOICE';
      delivery?: FacebookOrderInput['delivery'];
    },
  ) =>
    request<FacebookOrderResult>(
      `/facebook-orders/${id}/convert`,
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),

  customers: (search?: string, opts?: { groupId?: string; dueOnly?: boolean }) => {
    const qs = new URLSearchParams({ pageSize: '50' });
    if (search) qs.set('search', search);
    if (opts?.groupId) qs.set('groupId', opts.groupId);
    if (opts?.dueOnly) qs.set('dueOnly', 'true');
    return request<{ items: Customer[]; total: number }>(
      `/customers?${qs.toString()}`,
      { method: 'GET' },
      true,
    );
  },
  createCustomer: (input: CreateCustomerInput) =>
    request<Customer>('/customers', { method: 'POST', body: JSON.stringify(input) }, true),
  updateCustomer: (id: string, input: Partial<CreateCustomerInput> & { isActive?: boolean }) =>
    request<CustomerDetail>(
      `/customers/${id}`,
      { method: 'PATCH', body: JSON.stringify(input) },
      true,
    ),
  customerLedger: (id: string) =>
    request<CustomerLedger>(`/customers/${id}/ledger`, { method: 'GET' }, true),
  customerGroups: () =>
    request<{ items: CustomerGroup[] }>('/customer-groups', { method: 'GET' }, true),
  createCustomerGroup: (input: { name: string; discountPercent?: number; note?: string }) =>
    request<CustomerGroup>(
      '/customer-groups',
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  updateCustomerGroup: (
    id: string,
    input: { name?: string; discountPercent?: number; note?: string; isActive?: boolean },
  ) =>
    request<CustomerGroup>(
      `/customer-groups/${id}`,
      { method: 'PATCH', body: JSON.stringify(input) },
      true,
    ),
  archiveCustomerGroup: (id: string) =>
    request<CustomerGroup>(`/customer-groups/${id}`, { method: 'DELETE' }, true),
  customer: (id: string) => request<CustomerDetail>(`/customers/${id}`, { method: 'GET' }, true),
  collectDue: (
    id: string,
    input: { amount: number; method?: string; reference?: string; bankAccountId?: string },
  ) =>
    request<{
      customer: CustomerDetail;
      allocations: {
        saleId: string;
        invoiceNo: string;
        amount: string;
        loyaltyPointsAwarded?: number;
      }[];
      loyaltyPointsAwarded?: number;
    }>(`/customers/${id}/payments`, { method: 'POST', body: JSON.stringify(input) }, true),
  dueReminders: (filter?: string) =>
    request<DueRemindersResponse>(
      `/customers/due-reminders${filter ? `?filter=${filter}` : ''}`,
      { method: 'GET' },
      true,
    ),
  markDueReminded: (id: string) =>
    request<{ id: string }>(
      `/customers/${id}/due-reminders`,
      { method: 'POST', body: JSON.stringify({ channel: 'WHATSAPP' }) },
      true,
    ),

  installments: (params: { status?: string; branchId?: string; search?: string } = {}) => {
    const qs = new URLSearchParams({ pageSize: '50' });
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    return request<InstallmentsResponse>(`/installments?${qs.toString()}`, { method: 'GET' }, true);
  },
  installment: (id: string) =>
    request<InstallmentPlan>(`/installments/${id}`, { method: 'GET' }, true),
  installmentEligibleSales: (search?: string) =>
    request<{ items: EligibleSale[] }>(
      `/installments/eligible-sales${search ? `?search=${encodeURIComponent(search)}` : ''}`,
      { method: 'GET' },
      true,
    ),
  createInstallment: (input: {
    saleId: string;
    months: number;
    startDate: string;
    note?: string;
  }) =>
    request<InstallmentPlan>(
      '/installments',
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  payInstallment: (
    id: string,
    input: { amount: number; method?: string; reference?: string; bankAccountId?: string },
  ) =>
    request<{
      plan: InstallmentPlan;
      paymentId: string;
      allocations: { sequence: number; amount: string }[];
      loyaltyPointsAwarded: number;
    }>(`/installments/${id}/payments`, { method: 'POST', body: JSON.stringify(input) }, true),
  cancelInstallment: (id: string) =>
    request<InstallmentPlan>(`/installments/${id}/cancel`, { method: 'POST', body: '{}' }, true),

  // ------------------------------------- Phase 8 brands/variants/inventory
  brands: () => request<Brand[]>('/brands', { method: 'GET' }, true),
  createBrand: (input: { name: string; description?: string }) =>
    request<Brand>('/brands', { method: 'POST', body: JSON.stringify(input) }, true),
  updateBrand: (id: string, input: { name?: string; description?: string; isActive?: boolean }) =>
    request<Brand>(`/brands/${id}`, { method: 'PATCH', body: JSON.stringify(input) }, true),
  archiveBrand: (id: string) => request(`/brands/${id}`, { method: 'DELETE' }, true),

  updateProduct: (id: string, input: Partial<CreateProductInput> & { isActive?: boolean }) =>
    request<Product>(`/products/${id}`, { method: 'PATCH', body: JSON.stringify(input) }, true),

  productVariants: (productId: string) =>
    request<ProductVariant[] | { items: ProductVariant[] }>(
      `/products/${productId}/variants`,
      { method: 'GET' },
      true,
    ).then((r) => (Array.isArray(r) ? r : (r.items ?? []))),
  createVariant: (productId: string, input: VariantInput) =>
    request<ProductVariant>(
      `/products/${productId}/variants`,
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  updateVariant: (productId: string, variantId: string, input: Partial<VariantInput>) =>
    request<ProductVariant>(
      `/products/${productId}/variants/${variantId}`,
      { method: 'PATCH', body: JSON.stringify(input) },
      true,
    ),
  archiveVariant: (productId: string, variantId: string) =>
    request(`/products/${productId}/variants/${variantId}`, { method: 'DELETE' }, true),

  warehouses: () =>
    request<Warehouse[] | { items: Warehouse[] }>('/warehouses', { method: 'GET' }, true).then(
      (r) => (Array.isArray(r) ? r : (r.items ?? [])),
    ),
  createWarehouse: (input: { name: string; code?: string; address?: string; phone?: string }) =>
    request<Warehouse>('/warehouses', { method: 'POST', body: JSON.stringify(input) }, true),
  updateWarehouse: (
    id: string,
    input: { name?: string; code?: string; address?: string; phone?: string; isActive?: boolean },
  ) =>
    request<Warehouse>(`/warehouses/${id}`, { method: 'PATCH', body: JSON.stringify(input) }, true),
  archiveWarehouse: (id: string) => request(`/warehouses/${id}`, { method: 'DELETE' }, true),

  warehouseInventory: (warehouseId: string) =>
    request<WarehouseInventoryResponse>(
      `/inventory/warehouse?warehouseId=${encodeURIComponent(warehouseId)}`,
      { method: 'GET' },
      true,
    ),

  stockIn: (input: StockMovementInput & { branchId: string }) =>
    request('/inventory/stock-in', { method: 'POST', body: JSON.stringify(input) }, true),
  stockOut: (input: StockMovementInput & { branchId: string }) =>
    request('/inventory/stock-out', { method: 'POST', body: JSON.stringify(input) }, true),
  warehouseStockIn: (input: StockMovementInput & { warehouseId: string }) =>
    request('/inventory/warehouse-stock-in', { method: 'POST', body: JSON.stringify(input) }, true),
  warehouseStockOut: (input: StockMovementInput & { warehouseId: string }) =>
    request(
      '/inventory/warehouse-stock-out',
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),

  transfers: () =>
    request<StockTransfer[] | { items: StockTransfer[]; total?: number }>(
      '/inventory/transfers',
      { method: 'GET' },
      true,
    ).then((r) => (Array.isArray(r) ? r : (r.items ?? []))),
  createTransfer: (input: CreateTransferInput) =>
    request<StockTransfer>(
      '/inventory/transfers',
      {
        method: 'POST',
        // Backend enum is uppercase BRANCH|WAREHOUSE; UI uses lowercase.
        body: JSON.stringify({
          ...input,
          from: { type: input.from.type.toUpperCase(), id: input.from.id },
          to: { type: input.to.type.toUpperCase(), id: input.to.id },
        }),
      },
      true,
    ),

  inventoryValuation: (params: { branchId?: string; warehouseId?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.branchId) qs.set('branchId', params.branchId);
    if (params.warehouseId) qs.set('warehouseId', params.warehouseId);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<InventoryValuation>(`/inventory/valuation${suffix}`, { method: 'GET' }, true);
  },

  stockMovements: (params: MovementParams = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params))
      if (v !== undefined && v !== '') qs.set(k, String(v));
    return request<MovementsResponse>(
      `/inventory/movements?${qs.toString()}`,
      { method: 'GET' },
      true,
    );
  },

  exportProductsCsv: () => downloadCsv('/products/export.csv', 'products.csv'),
  exportInventoryCsv: () => downloadCsv('/inventory/export.csv', 'inventory.csv'),
  downloadImportTemplate: () =>
    downloadCsv('/products/import-template.csv', 'products-import-template.csv'),
  importProductsCsv,
  // ------------------------------------- Phase 9 suppliers / purchases
  suppliers: (search?: string) => {
    const qs = new URLSearchParams({ pageSize: '100' });
    if (search) qs.set('search', search);
    return request<unknown>(`/suppliers?${qs.toString()}`, { method: 'GET' }, true).then((body) =>
      asPagedList<Supplier>(body),
    );
  },
  createSupplier: (input: CreateSupplierInput) =>
    request<Supplier>('/suppliers', { method: 'POST', body: JSON.stringify(input) }, true),
  supplierPaymentSchedule: (filter?: string) =>
    request<SupplierScheduleResponse>(
      `/suppliers/payment-schedule${filter ? `?filter=${filter}` : ''}`,
      { method: 'GET' },
      true,
    ),
  updateSupplierPromise: (
    id: string,
    input: { promisedPaymentDate?: string | null; promisedPaymentNote?: string | null },
  ) =>
    request<Supplier>(
      `/suppliers/${id}/promise`,
      { method: 'PATCH', body: JSON.stringify(input) },
      true,
    ),
  supplier: (id: string) => request<SupplierDetail>(`/suppliers/${id}`, { method: 'GET' }, true),
  updateSupplier: (id: string, input: Partial<CreateSupplierInput> & { isActive?: boolean }) =>
    request<Supplier>(`/suppliers/${id}`, { method: 'PATCH', body: JSON.stringify(input) }, true),
  archiveSupplier: (id: string) =>
    request<Supplier>(`/suppliers/${id}`, { method: 'DELETE' }, true),
  paySupplier: (
    id: string,
    input: {
      amount: number;
      method?: string;
      reference?: string;
      purchaseId?: string;
      note?: string;
    },
  ) =>
    request<SupplierPaymentResult>(
      `/suppliers/${id}/payments`,
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  supplierPayments: (id: string) =>
    request<{ items: SupplierPayment[] }>(`/suppliers/${id}/payments`, { method: 'GET' }, true),

  purchases: (params: PurchaseListParams = {}) => {
    const qs = new URLSearchParams({ pageSize: '50' });
    for (const [k, v] of Object.entries(params))
      if (v !== undefined && v !== '') qs.set(k, String(v));
    return request<PurchaseListResponse>(`/purchases?${qs.toString()}`, { method: 'GET' }, true);
  },
  createPurchase: (input: CreatePurchaseInput) =>
    request<PurchaseDetail>('/purchases', { method: 'POST', body: JSON.stringify(input) }, true),
  purchase: (id: string) => request<PurchaseDetail>(`/purchases/${id}`, { method: 'GET' }, true),
  updatePurchaseDraft: (id: string, input: Partial<CreatePurchaseInput>) =>
    request<PurchaseDetail>(
      `/purchases/${id}`,
      { method: 'PATCH', body: JSON.stringify(input) },
      true,
    ),
  deletePurchaseDraft: (id: string) => request(`/purchases/${id}`, { method: 'DELETE' }, true),
  orderPurchase: (id: string) =>
    request<PurchaseDetail>(`/purchases/${id}/order`, { method: 'POST', body: '{}' }, true),
  cancelPurchase: (id: string) =>
    request<PurchaseDetail>(`/purchases/${id}/cancel`, { method: 'POST', body: '{}' }, true),
  receivePurchase: (
    id: string,
    input: { items?: { purchaseItemId: string; quantity: number }[]; updateCostPrice?: boolean },
  ) =>
    request<PurchaseDetail>(
      `/purchases/${id}/receive`,
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  returnPurchase: (
    id: string,
    input: {
      items: { purchaseItemId: string; quantity: number }[];
      reason?: string;
      refundMethod?: string;
      reference?: string;
    },
  ) =>
    request<{ purchase: PurchaseDetail; return: PurchaseReturnResult }>(
      `/purchases/${id}/returns`,
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  payPurchase: (
    id: string,
    input: { amount: number; method?: string; reference?: string; note?: string },
  ) =>
    request<SupplierPaymentResult & { purchase: PurchaseDetail }>(
      `/purchases/${id}/payments`,
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  purchaseReport: (params: { from?: string; to?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.from) qs.set('from', params.from);
    if (params.to) qs.set('to', params.to);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<PurchaseReport>(`/purchases/reports/summary${suffix}`, { method: 'GET' }, true);
  },

  // ------------------------------------- Phase 10 accounting / employees
  expenseCategories: () =>
    request<{ items: ExpenseCategory[] }>(
      '/accounting/expense-categories',
      { method: 'GET' },
      true,
    ),
  createExpenseCategory: (input: { name: string }) =>
    request<ExpenseCategory>(
      '/accounting/expense-categories',
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  archiveExpenseCategory: (id: string) =>
    request<ExpenseCategory>(`/accounting/expense-categories/${id}`, { method: 'DELETE' }, true),
  expenses: (params: Record<string, string | undefined> = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    return request<{ items: ExpenseEntry[]; total: number; postedTotal: string }>(
      `/accounting/expenses?${qs.toString()}`,
      { method: 'GET' },
      true,
    );
  },
  createExpense: (input: ExpenseInput) =>
    request<ExpenseEntry>(
      '/accounting/expenses',
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  updateExpense: (id: string, input: Partial<ExpenseInput>) =>
    request<ExpenseEntry>(
      `/accounting/expenses/${id}`,
      { method: 'PATCH', body: JSON.stringify(input) },
      true,
    ),
  voidExpense: (id: string, reason?: string) =>
    request<ExpenseEntry>(
      `/accounting/expenses/${id}/void`,
      { method: 'POST', body: JSON.stringify({ reason }) },
      true,
    ),
  incomeEntries: (params: Record<string, string | undefined> = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    return request<{ items: IncomeEntry[]; total: number; postedTotal: string }>(
      `/accounting/income?${qs.toString()}`,
      { method: 'GET' },
      true,
    );
  },
  createIncome: (input: IncomeInput) =>
    request<IncomeEntry>(
      '/accounting/income',
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  voidIncome: (id: string, reason?: string) =>
    request<IncomeEntry>(
      `/accounting/income/${id}/void`,
      { method: 'POST', body: JSON.stringify({ reason }) },
      true,
    ),
  bankAccounts: () =>
    request<{ items: BankAccount[] }>('/accounting/bank-accounts', { method: 'GET' }, true),
  createBankAccount: (input: {
    name: string;
    bankName: string;
    accountNumber: string;
    branchName?: string;
    openingBalance?: number;
  }) =>
    request<BankAccount>(
      '/accounting/bank-accounts',
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  archiveBankAccount: (id: string) =>
    request<BankAccount>(`/accounting/bank-accounts/${id}`, { method: 'DELETE' }, true),
  bankLedger: (id: string, params: { from?: string; to?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.from) qs.set('from', params.from);
    if (params.to) qs.set('to', params.to);
    return request<BankLedger>(
      `/accounting/bank-accounts/${id}/ledger?${qs.toString()}`,
      { method: 'GET' },
      true,
    );
  },
  cashbook: (params: { from?: string; to?: string; branchId?: string } = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    return request<Cashbook>(`/accounting/cashbook?${qs.toString()}`, { method: 'GET' }, true);
  },
  receivables: () => request<Receivables>('/accounting/receivables', { method: 'GET' }, true),
  payables: () => request<Payables>('/accounting/payables', { method: 'GET' }, true),
  profitLoss: (params: { from?: string; to?: string; branchId?: string } = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    return request<ProfitLoss>(`/accounting/profit-loss?${qs.toString()}`, { method: 'GET' }, true);
  },
  dayClosingPreview: (params: { date?: string; branchId?: string; openingCash?: string } = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    return request<DayClosingPreview>(
      `/accounting/day-closing/preview?${qs.toString()}`,
      { method: 'GET' },
      true,
    );
  },
  dayClosings: (params: { branchId?: string; limit?: string } = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    return request<{ items: DayClosing[] }>(
      `/accounting/day-closing?${qs.toString()}`,
      { method: 'GET' },
      true,
    );
  },
  closeDay: (input: {
    date?: string;
    branchId?: string;
    openingCash: number;
    countedCash: number;
    note?: string;
  }) =>
    request<DayClosing>(
      '/accounting/day-closing',
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  reopenDayClosing: (id: string) =>
    request<{ reopened: boolean; id: string }>(
      `/accounting/day-closing/${id}`,
      { method: 'DELETE' },
      true,
    ),
  financialSummary: () =>
    request<FinancialSummary>('/accounting/financial-summary', { method: 'GET' }, true),
  activityLogs: (params: Record<string, string | undefined> = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    return request<{ items: ActivityLogEntry[]; total: number }>(
      `/activity-logs?${qs.toString()}`,
      { method: 'GET' },
      true,
    );
  },

  employees: (params: Record<string, string | undefined> = {}) => {
    const qs = new URLSearchParams({ pageSize: '100' });
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    return request<{ items: Employee[]; total: number }>(
      `/employees?${qs.toString()}`,
      { method: 'GET' },
      true,
    );
  },
  createEmployee: (input: EmployeeInput) =>
    request<Employee>('/employees', { method: 'POST', body: JSON.stringify(input) }, true),
  updateEmployee: (id: string, input: Partial<EmployeeInput> & { isActive?: boolean }) =>
    request<Employee>(`/employees/${id}`, { method: 'PATCH', body: JSON.stringify(input) }, true),
  archiveEmployee: (id: string) =>
    request<{ id: string; archived: boolean }>(`/employees/${id}`, { method: 'DELETE' }, true),
  myEmployee: () => request<MyEmployee>('/employees/me', { method: 'GET' }, true),
  attendance: (params: { date?: string; branchId?: string } = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    return request<AttendanceBoard>(`/attendance?${qs.toString()}`, { method: 'GET' }, true);
  },
  markAttendance: (input: {
    date?: string;
    entries: { employeeId: string; status: string; note?: string }[];
  }) =>
    request<AttendanceBoard>(
      '/attendance/mark',
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  checkIn: (input: { employeeId?: string } = {}) =>
    request<AttendanceRecord>(
      '/attendance/check-in',
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  checkOut: (input: { employeeId?: string } = {}) =>
    request<AttendanceRecord>(
      '/attendance/check-out',
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  employeeAttendance: (id: string, month?: string) =>
    request<EmployeeAttendance>(
      `/employees/${id}/attendance${month ? `?month=${month}` : ''}`,
      { method: 'GET' },
      true,
    ),
  salaryHistory: (id: string) =>
    request<{ employee: { id: string; name: string }; items: SalaryEntry[] }>(
      `/employees/${id}/salary-payments`,
      { method: 'GET' },
      true,
    ),
  paySalary: (id: string, input: SalaryInput) =>
    request<SalaryEntry>(
      `/employees/${id}/salary-payments`,
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  voidSalary: (id: string, reason?: string) =>
    request<SalaryEntry>(
      `/salary-payments/${id}/void`,
      { method: 'POST', body: JSON.stringify({ reason }) },
      true,
    ),
  payroll: (month?: string) =>
    request<Payroll>(
      `/employees/payroll${month ? `?month=${month}` : ''}`,
      { method: 'GET' },
      true,
    ),
  salespeople: (branchId?: string) =>
    request<{ items: Salesperson[] }>(
      `/employees/salespeople${branchId ? `?branchId=${encodeURIComponent(branchId)}` : ''}`,
      { method: 'GET' },
      true,
    ),
  commissionReport: (month?: string) =>
    request<CommissionReport>(
      `/employees/commission${month ? `?month=${month}` : ''}`,
      { method: 'GET' },
      true,
    ),
  commissionDetail: (id: string, month?: string) =>
    request<CommissionDetail>(
      `/employees/${id}/commission${month ? `?month=${month}` : ''}`,
      { method: 'GET' },
      true,
    ),
  payCommission: (
    id: string,
    input: {
      periodMonth: string;
      amount?: number;
      method?: string;
      bankAccountId?: string;
      note?: string;
    },
  ) =>
    request<CommissionPayout>(
      `/employees/${id}/commission-payouts`,
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  voidCommissionPayout: (id: string, reason?: string) =>
    request<CommissionPayout>(
      `/commission-payouts/${id}/void`,
      { method: 'POST', body: JSON.stringify({ reason }) },
      true,
    ),
  employeeActivity: (id: string) =>
    request<{ items: ActivityLogEntry[]; total: number; note?: string }>(
      `/employees/${id}/activity`,
      { method: 'GET' },
      true,
    ),
  // ------------------------------------- Phase 11 specialized modules
  currentFeatures: () =>
    request<{
      businessType: { code: string; name: string } | null;
      planCode: string | null;
      features: Record<string, boolean>;
      allowExpiredSale: boolean;
    }>('/businesses/current/features', { method: 'GET' }, true),
  pharmacyBatches: (branchId?: string) =>
    request<{ items: StockBatch[] }>(
      `/pharmacy/batches${branchId ? `?branchId=${branchId}` : ''}`,
      { method: 'GET' },
      true,
    ),
  expiryAlerts: (days = 30, branchId?: string) =>
    request<ExpiryAlerts>(
      `/pharmacy/expiry-alerts?days=${days}${branchId ? `&branchId=${branchId}` : ''}`,
      { method: 'GET' },
      true,
    ),
  bulkVariants: (
    productId: string,
    input: { sizes: string[]; colors: string[]; skuPrefix?: string; salePricePoisha?: number },
  ) =>
    request<{ createdCount: number; skipped: number }>(
      `/products/${productId}/variants/bulk`,
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  variantMatrix: (productId: string, branchId?: string) =>
    request<VariantMatrix>(
      `/products/${productId}/variant-matrix${branchId ? `?branchId=${branchId}` : ''}`,
      { method: 'GET' },
      true,
    ),
  serials: (search?: string, status?: string) => {
    const qs = new URLSearchParams();
    if (search) qs.set('search', search);
    if (status) qs.set('status', status);
    return request<{ items: SerialUnit[] }>(`/electronics/serials?${qs}`, { method: 'GET' }, true);
  },
  updateSerial: (id: string, input: { status?: string; note?: string }) =>
    request<SerialUnit>(
      `/electronics/serials/${id}`,
      { method: 'PATCH', body: JSON.stringify(input) },
      true,
    ),
  warrantyClaims: (params?: {
    status?: string;
    search?: string;
    page?: number;
    pageSize?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.search) qs.set('search', params.search);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    return request<WarrantyClaimList>(`/warranty-claims?${qs}`, { method: 'GET' }, true);
  },
  createWarrantyClaim: (input: {
    serialNo?: string;
    productName?: string;
    customerId?: string;
    customerName?: string;
    customerPhone?: string;
    issue: string;
    branchId?: string;
    expectedAt?: string;
    serviceCost?: number;
  }) =>
    request<WarrantyClaim>(
      '/warranty-claims',
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  updateWarrantyClaimStatus: (id: string, input: { status: string; resolutionNotes?: string }) =>
    request<WarrantyClaim>(
      `/warranty-claims/${id}/status`,
      { method: 'PATCH', body: JSON.stringify(input) },
      true,
    ),
  updateWarrantyClaim: (
    id: string,
    input: { resolutionNotes?: string; serviceCost?: number; expectedAt?: string },
  ) =>
    request<WarrantyClaim>(
      `/warranty-claims/${id}`,
      { method: 'PATCH', body: JSON.stringify(input) },
      true,
    ),
  restaurantTables: (branchId?: string) =>
    request<{ items: RestaurantTable[] }>(
      `/restaurant/tables${branchId ? `?branchId=${branchId}` : ''}`,
      { method: 'GET' },
      true,
    ),
  createRestaurantTable: (input: {
    branchId: string;
    name: string;
    code: string;
    seats?: number;
  }) =>
    request<RestaurantTable>(
      '/restaurant/tables',
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  updateRestaurantTable: (
    id: string,
    input: { name?: string; seats?: number; status?: string; isActive?: boolean },
  ) =>
    request<RestaurantTable>(
      `/restaurant/tables/${id}`,
      { method: 'PATCH', body: JSON.stringify(input) },
      true,
    ),
  restaurantOrders: (branchId?: string, status?: string) => {
    const qs = new URLSearchParams();
    if (branchId) qs.set('branchId', branchId);
    if (status) qs.set('status', status);
    return request<{ items: RestaurantOrder[] }>(
      `/restaurant/orders?${qs}`,
      { method: 'GET' },
      true,
    );
  },
  createRestaurantOrder: (input: {
    branchId: string;
    type: 'DINE_IN' | 'TAKEAWAY';
    tableId?: string;
    customerName?: string;
    items: {
      productId: string;
      variantId?: string;
      quantity: number;
      note?: string;
      station?: string;
    }[];
  }) =>
    request<RestaurantOrder>(
      '/restaurant/orders',
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  addRestaurantOrderItems: (
    id: string,
    items: { productId: string; variantId?: string; quantity: number; note?: string }[],
  ) =>
    request<RestaurantOrder>(
      `/restaurant/orders/${id}/items`,
      { method: 'POST', body: JSON.stringify({ items }) },
      true,
    ),
  restaurantKitchen: (branchId?: string) =>
    request<{ items: RestaurantOrder[]; counts: Record<string, number> }>(
      `/restaurant/kitchen${branchId ? `?branchId=${branchId}` : ''}`,
      { method: 'GET' },
      true,
    ),
  updateRestaurantItemStatus: (orderId: string, itemId: string, status: string) =>
    request<RestaurantOrder>(
      `/restaurant/orders/${orderId}/items/${itemId}/status`,
      { method: 'PATCH', body: JSON.stringify({ status }) },
      true,
    ),
  updateRestaurantOrderStatus: (id: string, status: string) =>
    request<RestaurantOrder>(
      `/restaurant/orders/${id}/status`,
      { method: 'PATCH', body: JSON.stringify({ status }) },
      true,
    ),
  billRestaurantOrder: (
    id: string,
    input: {
      payments: { method: string; amount: number; reference?: string; giftCardCode?: string }[];
      customerId?: string;
    },
  ) =>
    request<{ order: RestaurantOrder; sale: SaleDetail; replayed: boolean }>(
      `/restaurant/orders/${id}/bill`,
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  splitRestaurantOrder: (id: string, shares: number) =>
    request<RestaurantSplitView>(
      `/restaurant/orders/${id}/split`,
      { method: 'POST', body: JSON.stringify({ shares }) },
      true,
    ),
  payRestaurantSplitShare: (orderId: string, shareId: string, method: string) =>
    request<RestaurantSplitView>(
      `/restaurant/orders/${orderId}/split/${shareId}/pay`,
      { method: 'POST', body: JSON.stringify({ method }) },
      true,
    ),
  restaurantReservations: (branchId?: string, date?: string) => {
    const qs = new URLSearchParams();
    if (branchId) qs.set('branchId', branchId);
    if (date) qs.set('date', date);
    return request<{ items: RestaurantReservation[] }>(
      `/restaurant/reservations?${qs}`,
      { method: 'GET' },
      true,
    );
  },
  createRestaurantReservation: (input: {
    branchId: string;
    tableId?: string;
    customerName: string;
    customerPhone?: string;
    partySize?: number;
    reservedAt: string;
    durationMinutes?: number;
    notes?: string;
  }) =>
    request<RestaurantReservation>(
      '/restaurant/reservations',
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  updateRestaurantReservationStatus: (id: string, status: string) =>
    request<RestaurantReservation>(
      `/restaurant/reservations/${id}/status`,
      { method: 'PATCH', body: JSON.stringify({ status }) },
      true,
    ),
  menuProducts: () =>
    request<{ items: Product[]; total: number }>(
      '/products?menuOnly=true&pageSize=100',
      { method: 'GET' },
      true,
    ),

  // ------------------------------------- Phase 12 billing / subscription
  // Plans are public (landing pricing); auth=true only attaches the token
  // when one exists, so the same call works logged-out and in /app/billing.
  billingPlans: () =>
    request<unknown>('/billing/plans', { method: 'GET' }, true).then((body) =>
      asList<BillingPlan>(body),
    ),
  billingSubscription: () =>
    request<BillingSubscriptionResponse>('/billing/subscription', { method: 'GET' }, true),
  changePlan: (input: { planCode: string; cycle: BillingCycle }) =>
    request<ChangePlanResponse>(
      '/billing/change-plan',
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  renewSubscription: (input: { cycle?: BillingCycle } = {}) =>
    request<RenewResponse>('/billing/renew', { method: 'POST', body: JSON.stringify(input) }, true),
  cancelSubscription: () =>
    request<BillingSubscription>('/billing/cancel', { method: 'POST', body: '{}' }, true),
  billingCheckout: (input: { planCode: string; cycle: BillingCycle; gateway: BillingGateway }) =>
    request<BillingCheckoutResponse>(
      '/billing/checkout',
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  billingInvoices: () => request<BillingInvoice[]>('/billing/invoices', { method: 'GET' }, true),
  billingPayments: () => request<BillingPayment[]>('/billing/payments', { method: 'GET' }, true),

  // ------------------------------------- Phase 12 platform (super admin)
  platformOverview: () => request<PlatformOverview>('/platform/overview', { method: 'GET' }, true),
  platformAnalytics: (months = 12) =>
    request<PlatformAnalytics>(`/platform/analytics?months=${months}`, { method: 'GET' }, true),
  platformBusinesses: (
    params: { search?: string; status?: string; page?: number; pageSize?: number } = {},
  ) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, String(v));
    return request<PlatformBusinessesResponse>(
      `/platform/businesses?${qs.toString()}`,
      { method: 'GET' },
      true,
    );
  },
  platformSuspendBusiness: (id: string) =>
    request(`/platform/businesses/${id}/suspend`, { method: 'POST', body: '{}' }, true),
  platformReactivateBusiness: (id: string) =>
    request(`/platform/businesses/${id}/reactivate`, { method: 'POST', body: '{}' }, true),
  platformExtendTrial: (id: string, days: number) =>
    request(
      `/platform/businesses/${id}/extend-trial`,
      { method: 'POST', body: JSON.stringify({ days }) },
      true,
    ),
  platformGrantPlan: (
    id: string,
    input: { planCode: string; cycle: BillingCycle; months?: number },
  ) =>
    request(
      `/platform/businesses/${id}/grant-plan`,
      { method: 'POST', body: JSON.stringify(input) },
      true,
    ),
  platformPlans: () =>
    request<unknown>('/platform/plans', { method: 'GET' }, true).then((body) =>
      asList<BillingPlan>(body),
    ),
  platformCreatePlan: (input: PlatformPlanInput) =>
    request<BillingPlan>('/platform/plans', { method: 'POST', body: JSON.stringify(input) }, true),
  platformUpdatePlan: (id: string, input: Partial<PlatformPlanInput>) =>
    request<BillingPlan>(
      `/platform/plans/${id}`,
      { method: 'PATCH', body: JSON.stringify(input) },
      true,
    ),
  platformDeletePlan: (id: string) => request(`/platform/plans/${id}`, { method: 'DELETE' }, true),
  platformUsers: (params: { search?: string; page?: number; pageSize?: number } = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, String(v));
    return request<PlatformUsersResponse>(
      `/platform/users?${qs.toString()}`,
      { method: 'GET' },
      true,
    );
  },
  platformDisableUser: (id: string) =>
    request(`/platform/users/${id}/disable`, { method: 'POST', body: '{}' }, true),
  platformEnableUser: (id: string) =>
    request(`/platform/users/${id}/enable`, { method: 'POST', body: '{}' }, true),
  platformAuditLogs: (params: { page?: number; pageSize?: number; action?: string } = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, String(v));
    return request<PlatformAuditLogsResponse>(
      `/platform/audit-logs?${qs.toString()}`,
      { method: 'GET' },
      true,
    );
  },
};

export type DashboardPreset = 'today' | 'yesterday' | 'last7' | 'last30' | 'custom';

export interface DashboardParams {
  preset: DashboardPreset;
  from?: string;
  to?: string;
  branchId?: string | null;
}

function dashboardQs(params: DashboardParams): string {
  const qs = new URLSearchParams({ preset: params.preset });
  if (params.preset === 'custom' && params.from && params.to) {
    qs.set('from', params.from);
    qs.set('to', params.to);
  }
  // 'all' is the all-branches selector, never a branch id to send.
  if (params.branchId && params.branchId !== 'all') qs.set('branchId', params.branchId);
  return qs.toString();
}

export interface DashboardRange {
  preset: DashboardPreset;
  from: string;
  to: string;
  timezone: string;
  startUtc: string;
  endUtc: string;
  branchId: string | null;
}

/** Money fields are taka strings with 2dp, e.g. "1234.50" (see README Phase 6). */
export interface DashboardSummary {
  range: DashboardRange;
  metrics: {
    totalSales: string;
    totalRevenue: string;
    collectedAmount: string;
    // Null when the role lacks accounting/profit permission (Phase 15).
    totalExpenses: string | null;
    cogs: string | null;
    netProfit: string | null;
    totalOrders: number;
    totalProducts: number;
    lowStockCount: number;
  };
  deltas: {
    totalSales: number | null;
    totalRevenue: number | null;
    totalExpenses: number | null;
    netProfit: number | null;
    totalOrders: number | null;
  };
}

export interface SalesAnalytics {
  range: DashboardRange;
  bucket: 'day' | 'week';
  points: {
    date: string;
    salesTotal: string;
    revenueTotal: string;
    orders: number;
    expenses: string;
  }[];
}

export interface TopProducts {
  range: DashboardRange;
  items: {
    productId: string;
    name: string;
    sku: string | null;
    unitShortCode: string | null;
    quantitySold: number;
    revenue: string;
  }[];
}

export interface PaymentStatistics {
  range: DashboardRange;
  totalIn: string;
  totalOut: string;
  outCount: number;
  items: { method: string; amount: string; count: number; sharePercent: number }[];
}

export interface RecentTransactions {
  range: DashboardRange;
  items: {
    id: string;
    type: 'SALE' | 'PAYMENT_IN' | 'PAYMENT_OUT' | 'EXPENSE';
    label: string;
    amount: string;
    at: string;
    branch: { id: string; name: string } | null;
    meta: string | null;
  }[];
}

export interface DashboardLowStock {
  branchId: string | null;
  count: number;
  items: {
    productId: string;
    name: string;
    sku: string | null;
    reorderLevel: number;
    quantity: number;
    branch: { id: string; name: string };
  }[];
}

export interface AppNotification {
  id: string;
  type: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  title: string;
  body: string | null;
  status: string;
  entityType: string | null;
  entityId: string | null;
  metadata: Record<string, unknown> | null;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationPreferenceItem {
  type: string;
  inAppEnabled: boolean;
  emailEnabled: boolean;
  isSet: boolean;
}
export interface NotificationPreferences {
  types: string[];
  mine: NotificationPreferenceItem[];
  tenantDefaults: NotificationPreferenceItem[];
  smtpConfigured: boolean;
  note: string;
}

export interface ReportTable {
  report: string;
  title: string;
  range: { from: string; to: string; timezone: string; branchId: string | null };
  summary: Record<string, string | number | null>;
  columns: { key: string; label: string }[];
  rows: Record<string, string | number | null>[];
  extra?: Record<string, unknown>;
  notes?: string;
}
export interface ReportParams {
  preset?: string;
  from?: string;
  to?: string;
  branchId?: string | null;
  granularity?: string;
  type?: string;
  page?: number;
  pageSize?: number;
}
export function reportQs(params: ReportParams, format?: string): string {
  const qs = new URLSearchParams();
  if (params.preset) qs.set('preset', params.preset);
  if (params.from) qs.set('from', params.from);
  if (params.to) qs.set('to', params.to);
  if (params.branchId) qs.set('branchId', params.branchId);
  if (params.granularity) qs.set('granularity', params.granularity);
  if (params.type) qs.set('type', params.type);
  if (params.page) qs.set('page', String(params.page));
  if (params.pageSize) qs.set('pageSize', String(params.pageSize));
  if (format) qs.set('format', format);
  return qs.toString();
}

export interface NotificationsResponse {
  items: AppNotification[];
  total: number;
  unreadCount: number;
  page: number;
  pageSize: number;
}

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
  brandId?: string | null;
  unitId: string;
  costPricePoisha: number;
  salePricePoisha: number;
  wholesalePricePoisha?: number | null;
  imageUrl?: string | null;
  images?: string[] | null;
  trackStock: boolean;
  reorderLevel: number;
  genericName?: string | null;
  strength?: string | null;
  dosageForm?: string | null;
  trackBatchExpiry?: boolean;
  sellByWeight?: boolean;
  baseUnitCode?: string | null;
  displayUnitCode?: string | null;
  isMenuItem?: boolean;
  menuAvailable?: boolean;
  trackSerial?: boolean;
  warrantyMonths?: number;
  isActive: boolean;
  category: { id: string; name: string } | null;
  brand?: { id: string; name: string } | null;
  unit: { id: string; name: string; shortCode: string };
}

export interface CreateProductInput {
  name: string;
  categoryId?: string;
  brandId?: string;
  unitId: string;
  sku?: string;
  barcode?: string;
  costPricePoisha: number;
  salePricePoisha: number;
  wholesalePricePoisha?: number;
  imageUrl?: string;
  images?: string[];
  reorderLevel: number;
  branchId?: string;
  openingQuantity?: number;
  genericName?: string;
  strength?: string;
  dosageForm?: string;
  trackBatchExpiry?: boolean;
  sellByWeight?: boolean;
  baseUnitCode?: string;
  displayUnitCode?: string;
  isMenuItem?: boolean;
  menuAvailable?: boolean;
  trackSerial?: boolean;
  warrantyMonths?: number;
  openingBatchNo?: string;
  openingExpiryDate?: string;
  openingSerialNos?: string[];
}

export interface InventoryItem {
  productId: string;
  name: string;
  productName?: string | null;
  sku: string | null;
  barcode?: string | null;
  unitShortCode: string;
  reorderLevel: number;
  branchId?: string;
  warehouseId?: string;
  variantId?: string | null;
  variantName?: string | null;
  size?: string | null;
  color?: string | null;
  quantity: number;
  lowStock: boolean;
  costPricePoisha?: number | null;
  salePricePoisha?: number | null;
  imageUrl?: string | null;
}

export interface InventoryResponse {
  branch: { id: string; name: string; code: string };
  items: InventoryItem[];
}

export interface Branch {
  id: string;
  name: string;
  code: string;
  address: string | null;
  phone: string | null;
  isMain: boolean;
  isActive: boolean;
  createdAt: string;
}

export interface BusinessType {
  id: string | null;
  code: string;
  name: string;
  description: string;
  featureFlags: Record<string, boolean>;
}

export interface BusinessSettings {
  /** BDT default; QAR changes rental/settings display only. */
  currency: 'BDT' | 'QAR' | string;
  /** Qatar company CR no. (rental contract header/footer). */
  crNo?: string;
  timezone: string;
  invoicePrefix: string;
  purchasePrefix?: string;
  taxRatePercent: number;
  receiptFooter: string;
  lowStockAlerts: boolean;
  /** Phase 8: allow POS/stock-out to take quantity below zero. */
  allowNegativeStock?: boolean;
  /** Phase 10: cash in drawer before ShopMaster tracking (taka). */
  cashOpeningBalance?: number;
  features?: Record<string, boolean>;
  allowExpiredSale?: boolean;
  loyaltyEnabled?: boolean;
  loyaltyEarnPer100Taka?: number;
  loyaltyPointValuePoisha?: number;
  loyaltyCategoryRates?: Record<string, number>;
  /** Owner daily summary email 08:00 Asia/Dhaka (default true). */
  dailySummaryEmail?: boolean;
  autoGenerateRent?: boolean;
  lateFeePercent?: number;
  lateFeeFlatAmount?: number;
  lateFeeGraceDays?: number;
  /** Bank/card EMI at POS (Step 10, record-keeping only). */
  emiEnabled?: boolean;
  emiMinAmount?: number;
  emiBanks?: EmiBankConfig[];
}

export interface EmiBankConfig {
  name: string;
  tenures: number[];
  annualRatePercent: number;
  processingFeePercent: number;
  merchantDiscountPercent: number;
}

export interface BusinessProfile {
  id: string;
  name: string;
  slug: string;
  catalogSlug: string;
  catalogEnabled: boolean;
  status: string;
  shopType: string;
  businessType: { code: string; name: string } | null;
  logoUrl: string | null;
  phone: string | null;
  email: string | null;
  addressLine: string | null;
  city: string | null;
  district: string | null;
  settings: BusinessSettings;
  features?: Record<string, boolean>;
  role?: string;
}

export interface BusinessSummary {
  id: string;
  name: string;
  slug: string;
  status: string;
  logoUrl: string | null;
  businessType: { code: string; name: string } | null;
  membershipId: string;
  role: string;
  roleLabel: string;
  branchCount: number;
  isCurrent: boolean;
}

export interface CreateBusinessInput {
  name: string;
  businessTypeCode: string;
  branchName?: string;
  branchAddress?: string;
  branchPhone?: string;
  logoUrl?: string;
  phone?: string;
  email?: string;
  addressLine?: string;
  city?: string;
  district?: string;
  settings?: Partial<BusinessSettings>;
}

export type UpdateBusinessInput = Partial<
  Omit<CreateBusinessInput, 'branchName' | 'branchAddress' | 'branchPhone'>
> & { catalogSlug?: string; catalogEnabled?: boolean };

export interface PublicCatalogProduct {
  id: string;
  name: string;
  description: string | null;
  price: string;
  imageUrl: string | null;
  categoryId: string | null;
  categoryName: string | null;
  brandName: string | null;
  unit: string | null;
  sellByWeight: boolean;
  inStock: boolean;
}

export interface PublicCatalog {
  shop: {
    name: string;
    slug: string;
    logoUrl: string | null;
    phone: string | null;
    addressLine: string | null;
    city: string | null;
    district: string | null;
  };
  categories: { id: string; name: string }[];
  products: PublicCatalogProduct[];
}

export interface OrderRequest {
  id: string;
  number: string;
  status: 'NEW' | 'CONTACTED' | 'CONVERTED' | 'CANCELLED';
  source?: 'CATALOG' | 'FACEBOOK' | 'MANUAL';
  customerId?: string | null;
  customerName: string;
  customerPhone: string;
  customerAddress?: string | null;
  rawText?: string | null;
  note: string | null;
  totalAmount: string;
  convertedSaleId?: string | null;
  convertedQuotationId?: string | null;
  createdAt: string;
  updatedAt: string;
  items: {
    id: string;
    productId: string | null;
    custom?: boolean;
    productName: string;
    unitPrice: string;
    quantity: number;
    lineTotal: string;
  }[];
}

export interface ParsedFacebookOrder {
  customerName: string | null;
  customerPhone: string | null;
  address: string | null;
  deliveryChargeHint: number | null;
  totalHint: number | null;
  items: {
    name: string;
    quantity: number;
    unitPriceHint: number | null;
    suggestedProductId: string | null;
    matches: {
      productId: string;
      name: string;
      brand: string | null;
      salePrice: string;
      score: number;
      confident: boolean;
    }[];
  }[];
}

export interface FacebookOrderInput {
  branchId: string;
  source?: 'FACEBOOK' | 'MANUAL';
  rawText?: string;
  customerName: string;
  customerPhone: string;
  customerAddress?: string;
  note?: string;
  mode: 'ORDER_REQUEST' | 'QUOTATION' | 'INVOICE';
  items: { productId?: string; name: string; quantity: number; unitPrice?: number }[];
  delivery?: {
    charge: number;
    area?: string;
    city?: string;
    riderName?: string;
    riderPhone?: string;
    timeSlot?: string;
  };
  advance?: { amount: number; method: string; reference?: string };
}

export interface FacebookOrderResult {
  order: OrderRequest;
  customerCreated?: boolean;
  sale?: { id: string; invoiceNo: string; totalAmount: string; dueAmount: string };
  quotation?: { id: string; number: string; totalAmount: string };
  delivery?: { id: string; number: string };
}

export interface Member {
  membershipId: string;
  status: string;
  isActive: boolean;
  roleId: string;
  role: string;
  roleLabel: string;
  user: { id: string; email: string; fullName: string; phone: string | null };
  branchIds: string[];
  branches: { id: string; name: string; code: string }[];
  createdAt: string;
}

export interface RoleInfo {
  id: string;
  name: string;
  slug: string;
  label: string;
  isSystem: boolean;
  permissions: string[];
  memberCount: number;
}

export interface Invitation {
  id: string;
  email: string;
  roleId: string;
  role: string;
  roleLabel: string;
  branchIds: string[];
  status: string;
  expiresAt: string;
  createdAt?: string;
}

// -------------------------------------------------------- Phase 7 POS types
/** Money fields are taka strings with 2dp (server Decimal serialization). */
export interface PosProductVariant {
  variantId: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  salePrice: string;
  wholesalePrice?: string | null;
  wholesalePricePoisha?: number | null;
  salePricePoisha?: number | null;
}
export interface PosProduct {
  productId: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  category: { id: string; name: string } | null;
  unitShortCode: string;
  salePricePoisha: number;
  salePrice: string;
  wholesalePricePoisha?: number | null;
  wholesalePrice?: string | null;
  imageUrl?: string | null;
  images?: string[] | null;
  trackStock: boolean;
  genericName?: string | null;
  strength?: string | null;
  dosageForm?: string | null;
  trackBatchExpiry?: boolean;
  nearestExpiry?: string | null;
  nearestBatchNo?: string | null;
  sellByWeight?: boolean;
  baseUnitCode?: string | null;
  displayUnitCode?: string | null;
  isMenuItem?: boolean;
  menuAvailable?: boolean;
  trackSerial?: boolean;
  warrantyMonths?: number;
  reorderLevel: number;
  stockQuantity: number | null;
  exactMatch: boolean;
  variants: PosProductVariant[];
}

export interface CreateSaleInput {
  branchId: string;
  customerId?: string;
  /** Salesperson earning commission; omit = linked employee, null = none. */
  salespersonEmployeeId?: string | null;
  items: {
    productId: string;
    variantId?: string;
    quantity?: number;
    quantityDecimal?: number;
    displayUnit?: string;
    serialNos?: string[];
    discountPercent?: number;
    priceType?: 'RETAIL' | 'WHOLESALE';
  }[];
  invoiceDiscountPercent?: number;
  invoiceDiscountAmount?: number;
  loyaltyPointsToRedeem?: number;
  couponCode?: string;
  taxRatePercent?: number;
  payments: { method: string; amount: number; reference?: string }[];
  exchanges?: SaleExchangeInput[];
  /** Home delivery: charge added to total, Delivery created with COD = due. */
  delivery?: SaleDeliveryInput;
  /** Bank/card EMI portion (record-keeping only; customer required). */
  emi?: SaleEmiInput;
  idempotencyKey: string;
  note?: string;
}

export interface SaleDeliveryInput {
  charge: number;
  customerName?: string;
  customerPhone?: string;
  address: string;
  area?: string;
  city?: string;
  riderEmployeeId?: string;
  riderName?: string;
  riderPhone?: string;
  scheduledAt?: string;
  timeSlot?: string;
  note?: string;
}

export interface SaleEmiInput {
  bankName: string;
  tenureMonths: number;
  amount: number;
  cardReference?: string;
  note?: string;
}

export interface EmiScheduleRow {
  sequence: number;
  dueDate: string;
  amount: string;
  principal: string;
  interest: string;
  fee: string;
  balanceAfter: string;
}

export interface EmiPlan {
  id: string;
  branchId: string;
  saleId: string;
  customerId: string | null;
  number: string;
  bankName: string;
  tenureMonths: number;
  annualRatePercent: number;
  processingFeePercent: number;
  merchantDiscountPercent: number;
  principalAmount: string;
  monthlyEmiAmount: string;
  totalInterestAmount: string;
  processingFeeAmount: string;
  totalPayableAmount: string;
  merchantDiscountAmount: string;
  settlementExpectedAmount: string;
  settlementStatus: 'PENDING' | 'RECEIVED' | 'CANCELLED';
  settlementReceivedAmount: string | null;
  settlementReference: string | null;
  settlementReceivedAt: string | null;
  cardReference: string | null;
  schedule: EmiScheduleRow[];
  note: string | null;
  createdAt: string;
  branch?: { id: string; name: string; code: string };
  customer?: { id: string; name: string; phone: string | null } | null;
  sale?: {
    id: string;
    invoiceNo: string;
    status: string;
    totalAmount: string;
    paidAmount: string;
    dueAmount: string;
    soldAt: string;
  };
  payments?: {
    id: string;
    direction: string;
    method: string;
    amount: string;
    reference: string | null;
    note: string | null;
    paidAt: string;
  }[];
  business?: {
    id: string;
    name: string;
    logoUrl: string | null;
    phone: string | null;
    email: string | null;
    addressLine: string | null;
    city: string | null;
    district: string | null;
  } | null;
}

export interface EmiSummary {
  pendingCount: number;
  pendingSettlement: string;
  receivedCount: number;
  receivedSettlement: string;
  cancelledCount: number;
  financedTotal: string;
}

// ------------------------------------------------------ Home Rent plan
export interface RentalCompany {
  name: string;
  logoUrl: string | null;
  crNo: string | null;
  phone: string | null;
  email: string | null;
}
export interface RentalPropertyRef {
  id: string;
  name: string;
  address?: string | null;
  buildingNo?: string | null;
  zone?: string | null;
  street?: string | null;
  eleNo?: string | null;
  area?: string | null;
  branchId?: string | null;
}
export interface RentalSummary {
  currency?: string;
  company?: RentalCompany;
  period: string;
  properties: number;
  units: number;
  vacantUnits: number;
  occupiedUnits: number;
  occupancyPercent: number;
  activeLeases: number;
  monthInvoices: number;
  monthBilled: string;
  monthInvoicePaid: string;
  monthDue: string;
  collectedThisMonth: string;
  totalDue: string;
  dueInvoices: number;
  maintenanceThisMonth: string;
  maintenanceCount: number;
  expiringLeases?: ExpiringLease[];
  expiringCounts?: { expired: number; within30: number; within60: number; within90: number };
}
export interface ExpiringLease {
  leaseId: string;
  unitId: string;
  unitName: string;
  propertyName: string;
  tenantName: string;
  tenantPhone: string;
  startDate: string | null;
  endDate: string;
  daysLeft: number;
  bucket: 0 | 30 | 60 | 90;
  monthlyRent: string;
}
export interface RentalProfitRow {
  billed: string;
  collected: string;
  due: string;
  maintenance: string;
  net: string;
  collectionRatePercent: number;
  invoiceCount: number;
  paymentCount: number;
  maintenanceCount: number;
}
export interface RentalProfitUnit extends RentalProfitRow {
  unitId: string;
  unitName: string;
  status: 'VACANT' | 'OCCUPIED' | 'MAINTENANCE';
  monthlyRent: string;
}
export interface RentalProfitProperty extends RentalProfitRow {
  propertyId: string;
  propertyName: string;
  area: string | null;
  units: RentalProfitUnit[];
}
export interface RentalProfitReport {
  currency?: string;
  company?: RentalCompany;
  from: string;
  to: string;
  totals: RentalProfitRow;
  properties: RentalProfitProperty[];
}

/** Bulk WhatsApp rent-due reminder row (Step 10): one per due lease,
 * message ready for owner one-tap wa.me — never auto-sent. */
export interface RentalReminderItem {
  leaseId: string;
  rentalTenantId: string | null;
  tenantName: string;
  phone: string | null;
  unitName: string | null;
  propertyName: string | null;
  unitLabel: string | null;
  dueAmount: string;
  invoiceCount: number;
  invoices: {
    id: string;
    number: string;
    period: string;
    periodLabel: string;
    dueAmount: string;
    dueDate: string | null;
    status: string;
  }[];
  periods: string[];
  oldestDueDate: string;
  ageDays: number;
  reminderCount: number;
  lastRemindedAt: string | null;
  message: string;
}
export interface RentalReminders {
  currency?: string;
  company?: RentalCompany;
  summary: {
    totalDue: string;
    leasesWithDue: number;
    overdueDue: string;
    leasesOverdue: number;
    due30Plus: string;
    leases30Plus: number;
  };
  items: RentalReminderItem[];
}
export interface RentalProperty {
  id: string;
  branchId: string | null;
  name: string;
  address: string | null;
  buildingNo: string | null;
  zone: string | null;
  street: string | null;
  eleNo: string | null;
  area: string | null;
  note: string | null;
  units?: RentalUnit[];
}
export interface RentalUnit {
  id: string;
  propertyId: string;
  property?: RentalPropertyRef;
  name: string;
  floor: string | null;
  propertyType: string | null;
  monthlyRent: string;
  status: 'VACANT' | 'OCCUPIED' | 'MAINTENANCE';
  note: string | null;
  activeLease?: {
    id: string;
    rentalTenant: { id: string; name: string; phone: string };
    monthlyRent: string;
    kahramaaIncluded?: boolean;
    startDate: string | null;
    endDate: string | null;
  } | null;
}
export interface RentalTenant {
  id: string;
  name: string;
  phone: string;
  nidMasked: string | null;
  address: string | null;
  note: string | null;
  activeLeases?: number;
}
export type RentalDocumentType = 'QATAR_ID' | 'CONTRACT' | 'CHEQUE' | 'OTHER';
export interface RentalDocument {
  id: string;
  rentalTenantId: string | null;
  leaseId: string | null;
  propertyId: string | null;
  type: RentalDocumentType;
  name: string;
  fileUrl: string;
  fileKey: string | null;
  contentType: string | null;
  sizeBytes: number | null;
  note: string | null;
  rentalTenant: { id: string; name: string; phone: string } | null;
  lease: {
    id: string;
    status: string;
    startDate: string | null;
    endDate: string | null;
    unit: { id: string; name: string } | null;
  } | null;
  property: { id: string; name: string } | null;
  createdAt: string;
  updatedAt: string;
}

export type RentChequeStatus = 'PENDING' | 'DEPOSITED' | 'CLEARED' | 'BOUNCED' | 'CANCELLED';
export interface RentCheque {
  id: string;
  rentalTenantId: string | null;
  leaseId: string | null;
  rentInvoiceId: string | null;
  bankName: string;
  chequeNo: string;
  amount: string;
  dueDate: string | null;
  status: RentChequeStatus;
  depositedAt: string | null;
  clearedAt: string | null;
  bouncedAt: string | null;
  paymentId: string | null;
  note: string | null;
  rentalTenant: { id: string; name: string; phone: string } | null;
  lease: { id: string; status: string; unit: { id: string; name: string } | null } | null;
  rentInvoice: { id: string; number: string; status: string; dueAmount: string } | null;
  createdAt: string;
  updatedAt: string;
}
export interface RentChequeSummary {
  pendingCount: number;
  pendingAmount: string;
  depositedAmount: string;
  dueSoonCount: number;
  dueSoonAmount: string;
  overdueCount: number;
  bouncedCount: number;
  bouncedAmount: string;
  clearedAmount: string;
}
export interface RentalLease {
  id: string;
  unitId: string;
  rentalTenantId: string;
  unit?: {
    id: string;
    name: string;
    floor: string | null;
    propertyType: string | null;
    status: string;
    property?: RentalPropertyRef;
  };
  rentalTenant?: { id: string; name: string; phone: string };
  startDate: string | null;
  endDate: string | null;
  monthlyRent: string;
  dueDay: number;
  advanceAmount: string;
  securityDepositAmount: string;
  depositSettledAmount?: string;
  depositBalance?: string;
  depositTransactions?: RentalDepositTransaction[];
  kahramaaIncluded: boolean;
  annualIncreasePercent?: number;
  nextIncreaseDate?: string | null;
  status: 'ACTIVE' | 'ENDED' | 'CANCELLED';
  note: string | null;
}
export type RentalDepositTransactionType = 'REFUND' | 'ADJUSTMENT' | 'DEDUCTION' | 'TRANSFER';
export interface RentalDepositTransaction {
  id: string;
  leaseId: string;
  type: RentalDepositTransactionType;
  amount: string;
  method: string;
  rentInvoiceId: string | null;
  rentInvoice: { id: string; number: string; status: string } | null;
  paymentId: string | null;
  reference: string | null;
  note: string | null;
  createdAt: string;
}
export interface RentalLeaseDeposit {
  leaseId: string;
  status: string;
  securityDepositAmount: string;
  refundedAmount: string;
  adjustedAmount: string;
  deductedAmount: string;
  transferredAmount: string;
  settledAmount: string;
  depositBalance: string;
  transactions: RentalDepositTransaction[];
}
export interface RentInvoice {
  currency?: string;
  company?: RentalCompany;
  id: string;
  leaseId: string;
  number: string;
  period: string;
  dueDate: string | null;
  rentAmount: string;
  utilityAmount: string;
  totalAmount: string;
  paidAmount: string;
  dueAmount: string;
  status: 'UNPAID' | 'PARTIAL' | 'PAID' | 'VOID';
  lateFeeAmount?: string;
  lateFeeWaived?: boolean;
  charges?: {
    id: string;
    type: string;
    label: string | null;
    amount: string;
    waivedAt?: string | null;
    waivedNote?: string | null;
  }[];
  payments?: {
    id: string;
    direction: string;
    method: string;
    amount: string;
    reference: string | null;
    paidAt: string;
  }[];
  lease?: {
    id: string;
    monthlyRent: string;
    dueDay: number;
    kahramaaIncluded?: boolean;
    startDate?: string | null;
    endDate?: string | null;
    securityDepositAmount?: string;
    unit?: {
      id: string;
      name: string;
      floor: string | null;
      propertyType: string | null;
      property?: RentalPropertyRef;
    };
    rentalTenant?: { id: string; name: string; phone: string };
  };
}
export interface RentalMaintenance {
  id: string;
  propertyId: string;
  property?: { id: string; name: string };
  unitId: string | null;
  unit?: { id: string; name: string } | null;
  expenseId: string | null;
  title: string;
  amount: string;
  expenseDate: string;
  note: string | null;
}

/** Tenancy contract print data; rentalTenant.nid is the FULL Qatar
 * ID/NID (contract print only — masked everywhere else). */
export interface RentalLeaseContract {
  currency: string;
  company: RentalCompany;
  leaseId: string;
  status: string;
  contractDate: string | null;
  startDate: string | null;
  endDate: string | null;
  monthlyRent: string;
  advanceAmount: string;
  securityDepositAmount: string;
  kahramaaIncluded: boolean;
  dueDay: number;
  property: RentalProperty;
  unit: { id: string; name: string; floor: string | null; propertyType: string | null };
  rentalTenant: {
    id: string;
    name: string;
    phone: string;
    nid: string | null;
    nidMasked: string | null;
    address: string | null;
  };
}

export interface RentalPortalLinkStatus {
  leaseId: string;
  active: boolean;
  createdAt: string | null;
  updatedAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
}
export interface RentalPortalLinkGenerated extends RentalPortalLinkStatus {
  /** Raw token — shown once; only its hash is stored server-side. */
  token: string;
  path: string;
}
/** Public tenant portal payload (allow-list; never Qatar ID/NID). */
export interface PublicRentalPortal {
  currency: string;
  company: RentalCompany;
  tenantName: string;
  lease: {
    status: string;
    startDate: string | null;
    endDate: string | null;
    monthlyRent: string;
    dueDay: number;
    kahramaaIncluded: boolean;
    advanceAmount: string;
    securityDepositAmount: string;
    depositBalance: string;
    unit: {
      name: string;
      floor: string | null;
      propertyType: string | null;
      property?: RentalPropertyRef;
    } | null;
  };
  summary: {
    totalDue: string;
    totalPaid: string;
    unpaidInvoices: number;
    nextDueDate: string | null;
  };
  invoices: RentInvoice[];
  receipts: {
    id: string;
    invoiceId: string;
    invoiceNumber: string;
    period: string;
    method: string;
    amount: string;
    reference: string | null;
    paidAt: string;
  }[];
}

export interface SaleExchangeInput {
  name: string;
  brand?: string;
  model?: string;
  imeiSerial?: string;
  condition?: string;
  exchangeValue: number;
  addToStock?: boolean;
  productId?: string;
  resalePrice?: number;
}

export interface SaleExchange {
  id: string;
  saleId: string;
  branchId: string;
  customerId: string | null;
  productId: string | null;
  autoCreatedProduct: boolean;
  name: string;
  brand: string | null;
  model: string | null;
  imeiSerial: string | null;
  condition: string | null;
  exchangeValue: string;
  addToStock: boolean;
  status: 'IN_STOCK' | 'RECORD_ONLY' | 'REVERSED';
  reversedAt: string | null;
  createdAt: string;
}

export interface ExchangeRegisterItem extends SaleExchange {
  resaleStatus: 'IN_STOCK' | 'RESOLD' | 'RECORD_ONLY' | 'REVERSED' | 'OUT_OF_STOCK';
  sale: { id: string; invoiceNo: string; soldAt: string };
  customer: { id: string; name: string; phone: string | null } | null;
  branch: { id: string; name: string };
  product: { id: string; name: string; sku: string | null } | null;
}

export interface ExchangeRegister {
  items: ExchangeRegisterItem[];
  total: number;
  page: number;
  pageSize: number;
  summary: {
    count: number;
    totalValue: string;
    inStockCount: number;
    inStockValue: string;
  };
}

export interface OfferCampaign {
  id: string;
  title: string;
  message: string;
  discountText: string | null;
  couponId: string | null;
  couponCode: string | null;
  startsAt: string;
  endsAt: string;
  isPublished: boolean;
  status: 'DRAFT' | 'ACTIVE' | 'ENDED';
  upcoming: boolean;
  sentCount: number;
  audienceCount: number;
  createdAt: string;
  updatedAt: string;
}
export interface OfferInput {
  title: string;
  message: string;
  discountText?: string;
  couponId?: string | null;
  startsAt: string;
  endsAt: string;
  isPublished?: boolean;
}
export interface ActiveOffer {
  id: string;
  title: string;
  discountText: string | null;
  couponCode: string | null;
  endsAt: string;
}
export interface OfferAudienceItem {
  id: string;
  name: string;
  phone: string | null;
  loyaltyPoints: number;
  due: string;
  priceTier: string;
  sent: boolean;
  sentAt: string | null;
  message: string;
}
export interface OfferAudience {
  offer: OfferCampaign;
  shopName: string;
  items: OfferAudienceItem[];
  progress: { sent: number; total: number };
}
export interface Coupon {
  id: string;
  code: string;
  description: string | null;
  type: 'PERCENT' | 'FIXED';
  value: string;
  minSubtotal: string | null;
  maxDiscount: string | null;
  startsAt: string | null;
  endsAt: string | null;
  usageLimit: number | null;
  usedCount: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}
export interface CouponInput {
  code: string;
  description?: string;
  type: 'PERCENT' | 'FIXED';
  value: number;
  minSubtotal?: number | null;
  maxDiscount?: number | null;
  startsAt?: string | null;
  endsAt?: string | null;
  usageLimit?: number | null;
  active?: boolean;
}
export interface CouponValidation {
  valid: true;
  code: string;
  description: string | null;
  type: 'PERCENT' | 'FIXED';
  value: string;
  minSubtotal: string | null;
  maxDiscount: string | null;
  startsAt: string | null;
  endsAt: string | null;
  usageLimit: number | null;
  usedCount: number;
  active: boolean;
  subtotal: string;
  discountAmount: string;
  discountPoisha: number;
}

export interface SaleItemDetail {
  id: string;
  productId: string;
  variantId: string | null;
  productName: string;
  quantity: number;
  returnedQuantity: number;
  unitPrice: string;
  costPrice: string;
  discountAmount: string;
  lineTotal: string;
}
export interface StoredValueEntry {
  id: string;
  type: string;
  amount: string;
  balanceAfter: string;
  saleId: string | null;
  note: string | null;
  codeMasked?: string | null;
  createdAt: string;
}
export interface GiftCard {
  id: string;
  branchId: string | null;
  customerId: string | null;
  codeMasked: string;
  codeLast4: string;
  initialAmount: string;
  balance: string;
  status: 'ACTIVE' | 'REDEEMED' | 'EXPIRED' | 'VOID';
  issuedToName: string | null;
  issuedToPhone: string | null;
  note: string | null;
  expiresAt: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
  branch?: { id: string; name: string; code: string } | null;
  customer?: { id: string; name: string; phone: string | null } | null;
  entries?: StoredValueEntry[];
  payments?: SalePaymentDetail[];
}
export interface GiftCardList {
  items: GiftCard[];
  total: number;
  page: number;
  pageSize: number;
  summary: {
    outstandingBalance: string;
    activeCards: number;
    redeemedCards: number;
    voidCards: number;
  };
}
export interface IssueGiftCardInput {
  branchId?: string;
  customerId?: string;
  amount: number;
  method?: string;
  reference?: string;
  bankAccountId?: string;
  issuedToName?: string;
  issuedToPhone?: string;
  expiresAt?: string;
  note?: string;
}
export interface GiftCardLookup {
  id: string;
  codeMasked: string;
  balance: string;
  initialAmount: string;
  status: 'ACTIVE' | 'REDEEMED' | 'EXPIRED' | 'VOID';
  expiresAt: string | null;
  issuedToName: string | null;
}
export interface CustomerWallet {
  customerId: string;
  customerName: string;
  customerPhone: string | null;
  balance: string;
  entries: StoredValueEntry[];
}
export interface SalePaymentDetail {
  id: string;
  direction: 'IN' | 'OUT';
  method: string;
  amount: string;
  reference: string | null;
  note: string | null;
  paidAt: string;
}
export interface SaleDetail {
  id: string;
  invoiceNo: string;
  status: string;
  paymentStatus: string;
  branchId: string;
  customerId: string | null;
  subtotal: string;
  discountAmount: string;
  taxAmount: string;
  taxRatePercent: number;
  totalAmount: string;
  paidAmount: string;
  dueAmount: string;
  changeAmount: string;
  returnedAmount: string;
  loyaltyPointsEarned?: number;
  loyaltyPointsRedeemed?: number;
  loyaltyDiscountAmount?: string;
  couponId?: string | null;
  couponCode?: string | null;
  couponDiscountAmount?: string;
  exchangeAmount?: string;
  exchanges?: SaleExchange[];
  giftCardAmount?: string;
  walletAmount?: string;
  deliveryChargeAmount?: string;
  emiAmount?: string;
  emiPlan?: EmiPlan | null;
  deliveries?: Delivery[];
  giftCardEntries?: StoredValueEntry[];
  walletEntries?: StoredValueEntry[];
  salespersonEmployeeId?: string | null;
  salesperson?: { id: string; name: string; designation: string | null } | null;
  commissionRatePercent?: number | null;
  commissionBaseAmount?: string;
  commissionAmount?: string;
  commissionClawedAmount?: string;
  note: string | null;
  soldAt: string;
  idempotentReplay?: boolean;
  items: SaleItemDetail[];
  payments: SalePaymentDetail[];
  customer: {
    id: string;
    name: string;
    phone: string | null;
    address: string | null;
    currentBalance: string;
  } | null;
  branch: { id: string; name: string; code: string; address: string | null; phone: string | null };
  invoice: {
    invoiceNo: string;
    status: string;
    totalAmount: string;
    paidAmount: string;
    dueAmount: string;
  } | null;
  returns: {
    id: string;
    amount: string;
    dueReduced: string;
    refundAmount: string;
    refundMethod: string | null;
    reason: string | null;
    createdAt: string;
    items: { saleItemId: string; productName: string; quantity: number; amount: string }[];
  }[];
  cashier: { id: string; user: { fullName: string } } | null;
  business: {
    id: string;
    name: string;
    logoUrl: string | null;
    phone: string | null;
    email: string | null;
    addressLine: string | null;
    city: string | null;
    district: string | null;
    settings: BusinessSettings;
  };
}
export interface SaleListItem {
  id: string;
  invoiceNo: string;
  status: string;
  paymentStatus: string;
  subtotal: string;
  discountAmount: string;
  taxAmount: string;
  totalAmount: string;
  paidAmount: string;
  dueAmount: string;
  soldAt: string;
  customer: { id: string; name: string; phone: string | null } | null;
  branch: { id: string; name: string; code: string };
  salesperson?: { id: string; name: string; designation: string | null } | null;
  commissionAmount?: string;
  commissionClawedAmount?: string;
  _count?: { items: number };
}

export interface QuotationItem {
  id: string;
  productId: string | null;
  variantId: string | null;
  name: string;
  quantity: number;
  unitPrice: string;
  discountAmount: string;
  lineTotal: string;
}
export interface Quotation {
  id: string;
  branchId: string;
  customerId: string | null;
  customerName: string | null;
  customerPhone: string | null;
  number: string;
  status: string;
  validUntil: string | null;
  subtotal: string;
  discountAmount: string;
  taxRatePercent: number;
  taxAmount: string;
  totalAmount: string;
  note: string | null;
  convertedSaleId: string | null;
  createdAt: string;
  items: QuotationItem[];
  branch: { id: string; name: string; code: string; address: string | null; phone: string | null };
  customer: { id: string; name: string; phone: string | null; address: string | null } | null;
  convertedSale: { id: string; invoiceNo: string; totalAmount: string; dueAmount: string } | null;
  business?: {
    id: string;
    name: string;
    logoUrl: string | null;
    phone: string | null;
    email: string | null;
    addressLine: string | null;
    city: string | null;
    district: string | null;
  };
}
export interface QuotationInput {
  branchId: string;
  customerId?: string;
  customerName?: string;
  customerPhone?: string;
  status?: string;
  validUntil?: string;
  items: {
    productId?: string;
    variantId?: string;
    name?: string;
    quantity: number;
    unitPrice?: number;
    discountAmount?: number;
  }[];
  discountAmount?: number;
  taxRatePercent?: number;
  note?: string;
}

export interface DeliveryChallanItem {
  id: string;
  productId: string | null;
  variantId: string | null;
  name: string;
  quantity: number;
  unitLabel: string | null;
}
export interface DeliveryChallan {
  id: string;
  branchId: string;
  customerId: string | null;
  customerName: string | null;
  customerPhone: string | null;
  saleId: string | null;
  number: string;
  status: string;
  deliveryAddress: string | null;
  vehicle: string | null;
  driverName: string | null;
  driverPhone: string | null;
  note: string | null;
  dispatchedAt: string | null;
  deliveredAt: string | null;
  returnedAt: string | null;
  receivedBy: string | null;
  totalQuantity?: number;
  createdAt: string;
  items: DeliveryChallanItem[];
  branch: { id: string; name: string; code: string; address: string | null; phone: string | null };
  customer: { id: string; name: string; phone: string | null; address: string | null } | null;
  sale: { id: string; invoiceNo: string; totalAmount: string; dueAmount: string } | null;
  business?: {
    id: string;
    name: string;
    logoUrl: string | null;
    phone: string | null;
    email: string | null;
    addressLine: string | null;
    city: string | null;
    district: string | null;
  };
}
export interface ChallanInput {
  branchId?: string;
  customerId?: string;
  customerName?: string;
  customerPhone?: string;
  saleId?: string;
  status?: string;
  deliveryAddress?: string;
  vehicle?: string;
  driverName?: string;
  driverPhone?: string;
  items?: {
    productId?: string;
    variantId?: string;
    name?: string;
    quantity: number;
    unitLabel?: string;
  }[];
  note?: string;
}

export interface ServiceJobPayment {
  id: string;
  direction: 'IN' | 'OUT';
  method: string;
  amount: string;
  reference: string | null;
  note: string | null;
  paidAt: string;
}
export interface ServiceJob {
  id: string;
  branchId: string;
  customerId: string | null;
  technicianId: string | null;
  number: string;
  status: string;
  customerName: string;
  customerPhone: string | null;
  device: string;
  brand: string | null;
  model: string | null;
  imeiSerial: string | null;
  problem: string;
  accessories: string | null;
  diagnosis: string | null;
  estimatedCost: string;
  finalCost: string | null;
  partsCost: string;
  paidAmount: string;
  billAmount: string;
  balanceDue: string;
  profit: string | null;
  isOverdue: boolean;
  promisedAt: string | null;
  receivedAt: string;
  readyAt: string | null;
  deliveredAt: string | null;
  deliveredTo: string | null;
  note: string | null;
  createdAt: string;
  branch: { id: string; name: string; code: string; address: string | null; phone: string | null };
  customer: { id: string; name: string; phone: string | null } | null;
  technician: { id: string; name: string; phone: string | null; designation: string | null } | null;
  payments: ServiceJobPayment[];
  business?: DeliveryChallan['business'];
}
export interface ServiceJobInput {
  branchId?: string;
  customerId?: string;
  customerName?: string;
  customerPhone?: string;
  device?: string;
  brand?: string;
  model?: string;
  imeiSerial?: string;
  problem?: string;
  accessories?: string;
  diagnosis?: string;
  technicianId?: string;
  estimatedCost?: number;
  advanceAmount?: number;
  advanceMethod?: string;
  finalCost?: number;
  partsCost?: number;
  promisedAt?: string;
  note?: string;
}
export interface ServiceJobSummary {
  ready: number;
  overdue: number;
  inProgress: number;
  balanceDue: string;
}

export interface DeliveryPayment {
  id: string;
  direction: string;
  method: string;
  amount: string;
  saleId: string | null;
  reference: string | null;
  note: string | null;
  paidAt: string;
}

export interface Delivery {
  id: string;
  branchId: string;
  saleId: string | null;
  orderRequestId: string | null;
  customerId: string | null;
  riderEmployeeId: string | null;
  number: string;
  status: string;
  customerName: string;
  customerPhone: string | null;
  address: string;
  area: string | null;
  city: string | null;
  itemsNote: string | null;
  deliveryCharge: string;
  codAmount: string;
  codCollectedAmount: string;
  codPendingAmount: string;
  codUnsettledAmount: string;
  codMethod: string | null;
  codCollectedAt: string | null;
  codSettledAt: string | null;
  riderName: string | null;
  riderPhone: string | null;
  scheduledAt: string | null;
  timeSlot: string | null;
  note: string | null;
  proofNote: string | null;
  failureReason: string | null;
  deliveredAt: string | null;
  createdAt: string;
  branch: { id: string; name: string; code: string; address: string | null; phone: string | null };
  customer: { id: string; name: string; phone: string | null } | null;
  rider: { id: string; name: string; phone: string | null; designation: string | null } | null;
  sale: {
    id: string;
    invoiceNo: string;
    totalAmount: string;
    paidAmount: string;
    dueAmount: string;
    deliveryChargeAmount: string;
    status: string;
  } | null;
  orderRequest: { id: string; number: string; totalAmount: string; status: string } | null;
  payments: DeliveryPayment[];
  business?: DeliveryChallan['business'];
}

export interface DeliveryInput {
  branchId: string;
  saleId?: string;
  orderRequestId?: string;
  customerId?: string;
  customerName?: string;
  customerPhone?: string;
  address: string;
  area?: string;
  city?: string;
  itemsNote?: string;
  deliveryCharge?: number;
  codAmount?: number;
  riderEmployeeId?: string;
  riderName?: string;
  riderPhone?: string;
  scheduledAt?: string;
  timeSlot?: string;
  note?: string;
}

export interface DeliverySummary {
  pending: number;
  onTheWay: number;
  codPending: string;
  codUnsettled: string;
}

export interface DeliverySettlements {
  riders: {
    riderKey: string;
    riderEmployeeId: string | null;
    riderName: string;
    riderPhone: string | null;
    deliveries: Delivery[];
    totalUnsettled: string;
  }[];
  totalUnsettled: string;
}

export interface InstallmentScheduleRow {
  id: string;
  sequence: number;
  dueDate: string;
  amount: string;
  paidAmount: string;
  remainingAmount: string;
  status: 'PENDING' | 'PARTIAL' | 'PAID' | 'OVERDUE';
  overdueDays: number;
  paidAt: string | null;
}
export interface InstallmentPlan {
  id: string;
  branchId: string;
  saleId: string;
  customerId: string;
  status: 'ACTIVE' | 'COMPLETED' | 'CANCELLED';
  totalAmount: string;
  downPaymentAmount: string;
  financedAmount: string;
  months: number;
  monthlyAmount: string;
  startDate: string;
  note: string | null;
  paidAmount: string;
  remainingAmount: string;
  overdueAmount: string;
  overdueCount: number;
  nextDueDate: string | null;
  nextDueAmount: string | null;
  createdAt: string;
  sale: {
    id: string;
    invoiceNo: string;
    totalAmount: string;
    paidAmount: string;
    dueAmount: string;
    soldAt: string;
  } | null;
  customer: { id: string; name: string; phone: string | null } | null;
  branch: { id: string; name: string; code: string } | null;
  schedule: InstallmentScheduleRow[];
}
export interface InstallmentsResponse {
  items: InstallmentPlan[];
  total: number;
  summary: {
    activePlans: number;
    overduePlans: number;
    overdueAmount: string;
    outstandingAmount: string;
  };
}
export interface EligibleSale {
  id: string;
  invoiceNo: string;
  branchId: string;
  branchName: string;
  customerId: string | null;
  customerName: string | null;
  customerPhone: string | null;
  totalAmount: string;
  paidAmount: string;
  dueAmount: string;
  soldAt: string;
  soldDate: string;
}

export interface CustomerGroup {
  id: string;
  name: string;
  discountPercent: number;
  note: string | null;
  isActive: boolean;
  customerCount?: number;
}
export interface CreateCustomerInput {
  name: string;
  phone?: string;
  email?: string;
  address?: string;
  area?: string;
  city?: string;
  birthday?: string;
  note?: string;
  groupId?: string;
  creditLimit?: number;
  openingBalance?: number;
  priceTier?: 'RETAIL' | 'WHOLESALE';
  discountPercent?: number;
}
export interface DueReminderItem {
  customerId: string;
  name: string;
  phone: string | null;
  dueAmount: string;
  oldestInvoiceNo: string | null;
  oldestInvoiceDate: string;
  ageDays: number;
  lastPaymentDate: string | null;
  reminderCount: number;
  lastRemindedAt: string | null;
}
export interface DueRemindersResponse {
  shopName: string;
  summary: {
    totalDue: string;
    customersWithDue: number;
    due30Plus: string;
    customers30Plus: number;
  };
  items: DueReminderItem[];
}
export interface Customer {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  area?: string | null;
  city?: string | null;
  birthday?: string | null;
  note?: string | null;
  groupId?: string | null;
  group?: { id: string; name: string; discountPercent: number; isActive: boolean } | null;
  creditLimit: string;
  openingBalance?: string;
  currentBalance: string;
  loyaltyPoints?: number;
  walletBalance?: string;
  priceTier?: 'RETAIL' | 'WHOLESALE';
  discountPercent?: number;
  isActive: boolean;
  createdAt: string;
}
export interface CustomerDetail extends Customer {
  totals: {
    orders: number;
    totalPurchased: string;
    totalReturned: string;
    totalPaid: string;
    totalRefunded: string;
    dueAmount: string;
    lastPurchaseAt: string | null;
    lastInvoiceNo: string | null;
  };
  recentSales: SaleListItem[];
  recentPayments: SalePaymentDetail[];
}
export interface CustomerLedger {
  customer: Customer;
  entries: {
    id: string;
    type: 'OPENING' | 'SALE' | 'RETURN' | 'PAYMENT' | 'REFUND';
    at: string;
    date: string;
    label: string;
    debit: string;
    credit: string;
    runningBalance: string;
  }[];
  computedBalance: string;
  currentBalance: string;
  reconciles: boolean;
}

// ------------------------------------------------ Phase 8 inventory types
export interface Brand {
  id: string;
  name: string;
  description?: string | null;
  isActive?: boolean;
  _count?: { products: number };
}

export interface ProductVariant {
  id: string;
  productId: string;
  name: string;
  size?: string | null;
  color?: string | null;
  sku?: string | null;
  barcode?: string | null;
  salePricePoisha?: number | null;
  costPricePoisha?: number | null;
  wholesalePricePoisha?: number | null;
  reorderLevel?: number;
  isActive?: boolean;
}

export interface VariantInput {
  name: string;
  size?: string;
  color?: string;
  sku?: string;
  barcode?: string;
  salePricePoisha?: number;
  costPricePoisha?: number;
  wholesalePricePoisha?: number;
  reorderLevel?: number;
  isActive?: boolean;
}

export interface Warehouse {
  id: string;
  name: string;
  code?: string | null;
  address?: string | null;
  phone?: string | null;
  isActive?: boolean;
  createdAt?: string;
}

export interface WarehouseInventoryResponse {
  warehouse?: { id: string; name: string; code?: string | null };
  items: InventoryItem[];
}

export interface StockMovementInput {
  productId: string;
  variantId?: string;
  quantity: number;
  reason?: string;
}

export type LocationRef = { type: 'branch' | 'warehouse'; id: string };

export interface CreateTransferInput {
  from: LocationRef;
  to: LocationRef;
  items: { productId: string; variantId?: string; quantity: number }[];
  note?: string;
}

/** Transfer list shape is read defensively (nested from/to or flat fields). */
export interface StockTransfer {
  id: string;
  status?: string;
  note?: string | null;
  createdAt?: string;
  from?: { type?: string; id?: string; name?: string } | null;
  to?: { type?: string; id?: string; name?: string } | null;
  fromType?: string;
  fromId?: string;
  fromName?: string | null;
  toType?: string;
  toId?: string;
  toName?: string | null;
  items?: {
    productId: string;
    variantId?: string | null;
    productName?: string;
    name?: string;
    variantName?: string | null;
    quantity: number;
  }[];
}

export interface ValuationGroup {
  id?: string;
  name?: string;
  categoryId?: string | null;
  categoryName?: string | null;
  locationId?: string;
  locationName?: string;
  locationType?: string;
  type?: string;
  totalCostPoisha?: number;
  totalRetailPoisha?: number;
  potentialMarginPoisha?: number;
  totalUnits?: number;
  itemCount?: number;
}

export interface InventoryValuation {
  totalCostPoisha: number;
  totalRetailPoisha: number;
  potentialMarginPoisha: number;
  totalUnits: number;
  itemCount: number;
  byCategory?: ValuationGroup[];
  byLocation?: ValuationGroup[];
}

export interface MovementParams {
  type?: string;
  productId?: string;
  branchId?: string;
  warehouseId?: string;
  from?: string;
  to?: string;
  search?: string;
  page?: number;
  pageSize?: number;
}

/** Movement rows are read defensively (flat or nested product/location). */
export interface StockMovement {
  id: string;
  type: string;
  productId?: string;
  productName?: string | null;
  name?: string | null;
  product?: { id: string; name: string; sku?: string | null } | null;
  variantId?: string | null;
  variantName?: string | null;
  variant?: { id: string; name: string } | null;
  quantity?: number;
  quantityDelta?: number;
  balanceAfter?: number | null;
  reason?: string | null;
  note?: string | null;
  branchId?: string | null;
  warehouseId?: string | null;
  branch?: { id: string; name: string } | null;
  warehouse?: { id: string; name: string } | null;
  createdAt: string;
}

export interface MovementsResponse {
  items: StockMovement[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ImportReport {
  created: number;
  updated: number;
  skipped: number;
  errors: { row: number; message: string }[];
}

// ------------------------------------------------ Phase 9 supplier/purchase types
export interface Supplier {
  id: string;
  name: string;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  tradeLicense: string | null;
  tin: string | null;
  openingBalance: string;
  currentBalance: string;
  dueAmount: string;
  advanceAmount: string;
  promisedPaymentDate?: string | null;
  promisedPaymentNote?: string | null;
  isActive: boolean;
  createdAt: string;
}
export interface SupplierScheduleItem {
  supplierId: string;
  name: string;
  phone: string | null;
  contactPerson: string | null;
  dueAmount: string;
  oldestPurchaseNo: string | null;
  oldestPurchaseDate: string;
  ageDays: number;
  promisedPaymentDate: string | null;
  promisedPaymentNote: string | null;
  effectiveDueDate: string;
  daysUntilDue: number;
  bucket: 'overdue' | 'due7' | 'due30' | 'later';
  lastPaymentDate: string | null;
}
export interface SupplierScheduleResponse {
  summary: {
    totalDue: string;
    suppliersWithDue: number;
    overdueAmount: string;
    overdueCount: number;
    dueThisWeekAmount: string;
    dueThisWeekCount: number;
  };
  items: SupplierScheduleItem[];
}
export interface CreateSupplierInput {
  name: string;
  contactPerson?: string;
  phone?: string;
  email?: string;
  address?: string;
  tradeLicense?: string;
  tin?: string;
  openingBalance?: number;
}
export interface SupplierPayment {
  id: string;
  direction: 'IN' | 'OUT';
  method: string;
  amount: string;
  reference: string | null;
  note: string | null;
  paidAt: string;
  purchase?: { id: string; purchaseNo: string } | null;
}
export interface SupplierDetail extends Supplier {
  totals: {
    purchaseCount: number;
    totalReceivedValue: string;
    totalPaidAllocated: string;
    totalDue: string;
  };
  recentPurchases: PurchaseListItem[];
  recentPayments: SupplierPayment[];
}
export interface SupplierPaymentResult {
  supplier: Supplier;
  allocations: { purchaseId: string; purchaseNo: string; amount: string }[];
  advanceAmount: string;
  paymentId: string;
}
export interface PurchaseItemDetail {
  id: string;
  productId: string;
  variantId: string | null;
  productName: string;
  quantity: number;
  receivedQuantity: number;
  returnedQuantity: number;
  outstandingQuantity: number;
  returnableQuantity: number;
  unitCost: string;
  discountAmount: string;
  lineTotal: string;
  batchNo: string | null;
  expiryDate: string | null;
}
export interface PurchaseListItem {
  id: string;
  purchaseNo: string;
  supplierInvoiceNo: string | null;
  status: string;
  paymentStatus: string;
  subtotal: string;
  discountAmount: string;
  taxAmount: string;
  totalAmount: string;
  receivedValue: string;
  returnedAmount: string;
  recognisedValue: string;
  paidAmount: string;
  dueAmount: string;
  purchasedAt: string;
  expectedDate: string | null;
  receivedAt: string | null;
  note: string | null;
  supplier: { id: string; name: string; phone: string | null } | null;
  branch: { id: string; name: string; code: string } | null;
  warehouse: { id: string; name: string; code: string } | null;
  _count?: { items: number };
}
export interface PurchaseDetail extends PurchaseListItem {
  supplier: Supplier | null;
  items: PurchaseItemDetail[];
  payments: SupplierPayment[];
  returns: {
    id: string;
    amount: string;
    dueReduced: string;
    refundAmount: string;
    refundMethod: string | null;
    reason: string | null;
    createdAt: string;
  }[];
}
export interface PurchaseListParams {
  search?: string;
  supplierId?: string;
  branchId?: string;
  warehouseId?: string;
  status?: string;
  paymentStatus?: string;
  from?: string;
  to?: string;
}
export interface PurchaseListResponse {
  items: PurchaseListItem[];
  total: number;
  page: number;
  pageSize: number;
  sums: { totalAmount: string; recognisedValue: string; dueAmount: string };
}
export interface CreatePurchaseInput {
  supplierId: string;
  branchId?: string;
  warehouseId?: string;
  items: {
    productId: string;
    variantId?: string;
    quantity: number;
    unitCost?: number;
    discountPercent?: number;
    batchNo?: string;
    expiryDate?: string;
  }[];
  status?: 'DRAFT' | 'ORDERED';
  receiveImmediately?: boolean;
  updateCostPrice?: boolean;
  discountPercent?: number;
  discountAmount?: number;
  taxRatePercent?: number;
  supplierInvoiceNo?: string;
  purchasedAt?: string;
  expectedDate?: string;
  note?: string;
}
export interface PurchaseReturnResult {
  returnId: string;
  amount: string;
  dueReduced: string;
  refundAmount: string;
  advanceCredit: string;
}
export interface PurchaseReport {
  range: { from: string; to: string; timezone: string };
  summary: {
    orders: number;
    orderedValue: string;
    purchasedValue: string;
    paidAmount: string;
    returnsValue: string;
    returnsCount: number;
    dueInRange: string;
    totalPayable: string;
    totalAdvance: string;
  };
  bySupplier: {
    supplierId: string;
    supplierName: string;
    orders: number;
    purchasedValue: string;
    dueAmount: string;
    currentBalance: string;
  }[];
  byProduct: { productId: string; productName: string; quantity: number; value: string }[];
  aging: { bucket: string; label: string; amount: string; count: number }[];
}

// ------------------------------------------------ Phase 10 accounting / HR types
export interface ExpenseCategory {
  id: string;
  name: string;
  isSystem: boolean;
  isActive: boolean;
  sortOrder: number;
}
export interface ExpenseInput {
  title: string;
  amount: number;
  categoryId?: string;
  category?: string;
  branchId?: string;
  paymentMethod?: string;
  bankAccountId?: string;
  expenseDate?: string;
  note?: string;
  attachmentUrl?: string;
}
export interface ExpenseEntry {
  id: string;
  title: string;
  amount: string;
  category: string;
  categoryId: string | null;
  categoryName: string;
  branchId: string | null;
  branch: { id: string; name: string; code: string } | null;
  paymentMethod: string;
  bankAccountId: string | null;
  bankAccount: { id: string; name: string; bankName: string } | null;
  note: string | null;
  attachmentUrl: string | null;
  expenseDate: string;
  status: 'POSTED' | 'VOID';
  voidReason: string | null;
  createdAt: string;
}
export interface IncomeInput {
  source: string;
  title?: string;
  amount: number;
  method?: string;
  bankAccountId?: string;
  branchId?: string;
  incomeDate?: string;
  note?: string;
}
export interface IncomeEntry {
  id: string;
  source: string;
  title: string | null;
  amount: string;
  method: string;
  bankAccountId: string | null;
  bankAccount: { id: string; name: string; bankName: string } | null;
  branchId: string | null;
  branch: { id: string; name: string; code: string } | null;
  note: string | null;
  incomeDate: string;
  status: 'POSTED' | 'VOID';
  voidReason: string | null;
  createdAt: string;
}
export interface BankAccount {
  id: string;
  name: string;
  bankName: string;
  accountNumberMasked: string;
  branchName: string | null;
  isActive: boolean;
  openingBalance?: string;
  currentBalance?: string;
}
export interface BookEntry {
  id: string;
  source: 'PAYMENT' | 'EXPENSE' | 'INCOME';
  direction: 'IN' | 'OUT';
  amount: string;
  at: string;
  date: string;
  label: string;
  reference: string | null;
  branchId: string | null;
  runningBalance: string;
}

export interface DayClosingFigures {
  openingCash: string;
  expectedCash: string;
  cashSales: string;
  cashDueCollections: string;
  otherCashIn: string;
  cashExpenses: string;
  cashRefunds: string;
  cashPayouts: string;
  cardTotal: string;
  mobileTotal: string;
  bankTotal: string;
  totalSales: string;
  orders: number;
  expenses: string;
}
export interface DayClosing extends DayClosingFigures {
  id: string;
  branchId: string;
  branch: { id: string; name: string; code: string } | null;
  businessDate: string;
  countedCash: string;
  difference: string;
  note: string | null;
  closedBy: { id: string; name: string | null } | null;
  closedAt: string;
}
export interface DayClosingPreview extends DayClosingFigures {
  date: string;
  timezone: string;
  branch: { id: string; name: string; code: string };
  openingSource: 'input' | 'previousClosing' | 'zero';
  existingClosing: DayClosing | null;
}

export interface Cashbook {
  range: { from: string; to: string; timezone: string };
  branchId: string | null;
  openingBalance: string;
  totalIn: string;
  totalOut: string;
  closingBalance: string;
  truncated: boolean;
  dailyTotals: { date: string; totalIn: string; totalOut: string; net: string }[];
  entries: BookEntry[];
}
export interface BankLedger {
  account: BankAccount;
  range: { from: string; to: string; timezone: string };
  openingBalance: string;
  totalIn: string;
  totalOut: string;
  closingBalance: string;
  entries: BookEntry[];
}
export interface AgingBucket {
  bucket: string;
  label: string;
  amount: string;
  count: number;
}
export interface Receivables {
  totalReceivable: string;
  customerCount: number;
  aging: AgingBucket[];
  items: {
    customerId: string;
    name: string;
    phone: string | null;
    group: { id: string; name: string } | null;
    dueAmount: string;
    creditLimit: string;
    oldestDueAt: string | null;
    ageDays: number;
    bucket: string;
  }[];
}
export interface Payables {
  totalPayable: string;
  totalAdvance: string;
  supplierCount: number;
  aging: AgingBucket[];
  items: {
    supplierId: string;
    name: string;
    phone: string | null;
    payableAmount: string;
    advanceAmount: string;
    oldestDueAt: string | null;
    ageDays: number | null;
    bucket: string | null;
  }[];
}
export interface ProfitLossSide {
  orders: number;
  grossSales: string;
  discounts: string;
  taxCollected: string;
  revenue: string;
  cogs: string;
  grossProfit: string;
  totalExpenses: string;
  expensesByCategory: { category: string; amount: string; count: number }[];
  otherIncome: string;
  otherIncomeBySource: { source: string; amount: string }[];
  returnsValue: string;
  returnsCount: number;
  netProfit: string;
}
export interface ProfitLoss {
  range: { from: string; to: string; timezone: string };
  branchId: string | null;
  current: ProfitLossSide;
  previous: ProfitLossSide;
  deltas: Record<string, number | null>;
  notes: string;
}
export interface FinancialSummary {
  asOf: string;
  cashOpeningBalance: string;
  cashBalance: string;
  bankBalance: string;
  bankAccountCount: number;
  receivables: string;
  receivableCustomerCount: number;
  payables: string;
  payableSupplierCount: number;
  supplierAdvance: string;
  inventoryValueAtCost: string;
  netPosition: string;
  formula: string;
}
export interface ActivityLogEntry {
  id: string;
  action: string;
  entityType: string | null;
  entityId: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  actor: { id: string; fullName: string; email: string } | null;
}
export interface EmployeeInput {
  name: string;
  phone?: string;
  email?: string;
  designation?: string;
  department?: string;
  branchId?: string;
  membershipId?: string;
  address?: string;
  nid?: string;
  salary?: number;
  salaryType?: 'MONTHLY' | 'DAILY';
  commissionRatePercent?: number;
  commissionCategoryRates?: Record<string, number>;
  joinedAt?: string;
}
export interface Employee {
  id: string;
  branchId: string | null;
  branch: { id: string; name: string; code: string } | null;
  userId: string | null;
  membershipId: string | null;
  membership: {
    id: string;
    status: string;
    role: { id: string; name: string; slug: string } | null;
    user: { id: string; fullName: string; email: string } | null;
  } | null;
  name: string;
  phone: string | null;
  email: string | null;
  designation: string | null;
  department: string | null;
  address: string | null;
  nidMasked: string | null;
  salary: string | null;
  salaryType: 'MONTHLY' | 'DAILY';
  commissionRatePercent: number | null;
  commissionCategoryRates: Record<string, number> | null;
  joinedAt: string | null;
  isActive: boolean;
}
export interface AttendanceRecord {
  id: string | null;
  employeeId: string;
  employee?: { id: string; name: string; designation: string | null; branchId: string | null };
  date: string;
  status: 'PRESENT' | 'ABSENT' | 'LATE' | 'HALF_DAY' | 'LEAVE' | null;
  checkInAt: string | null;
  checkOutAt: string | null;
  note: string | null;
}
export interface AttendanceBoard {
  date: string;
  counts: Record<string, number>;
  items: AttendanceRecord[];
}
export interface EmployeeAttendance {
  employee: { id: string; name: string };
  month: string;
  counts: Record<string, number>;
  recordedDays: number;
  items: AttendanceRecord[];
}
export interface SalaryInput {
  periodMonth: string;
  type?: 'SALARY' | 'ADVANCE' | 'BONUS' | 'DEDUCTION';
  amount: number;
  method?: string;
  bankAccountId?: string;
  paidAt?: string;
  note?: string;
}
export interface SalaryEntry {
  id: string;
  employeeId: string;
  employee?: { id: string; name: string; designation: string | null };
  periodMonth: string;
  type: string;
  amount: string;
  method: string;
  bankAccountId: string | null;
  bankAccount: { id: string; name: string; bankName: string } | null;
  expenseId: string | null;
  paymentId: string | null;
  paidAt: string;
  paidDate: string;
  note: string | null;
  status: 'POSTED' | 'VOID';
  voidReason: string | null;
}
export interface Payroll {
  month: string;
  totals: {
    expectedPayable: string;
    cashPaid: string;
    deductions: string;
    remaining: string;
    commissionEarned: string;
    commissionPaid: string;
    commissionUnpaid: string;
  };
  formula: string;
  items: {
    employeeId: string;
    name: string;
    designation: string | null;
    department: string | null;
    branch: { id: string; name: string; code: string } | null;
    salaryType: string;
    salary: string;
    attendance: Record<string, number>;
    expectedPayable: string;
    cashPaid: string;
    deductions: string;
    remaining: string;
    commissionRatePercent: number;
    commissionSalesCount: number;
    commissionEarned: string;
    commissionPaid: string;
    commissionUnpaid: string;
  }[];
}
export interface MyEmployee {
  employee: Employee;
  currentMonth: string;
  attendance: EmployeeAttendance;
  salaryHistory: SalaryEntry[];
  commission: CommissionRow | null;
}

export interface Salesperson {
  id: string;
  name: string;
  designation: string | null;
  branchId: string | null;
  isSelf: boolean;
}

export interface CommissionRow {
  employeeId: string;
  name: string;
  designation: string | null;
  branch: { id: string; name: string; code: string } | null;
  isActive: boolean;
  commissionRatePercent: number;
  salesCount: number;
  grossSalesTotal: string;
  returnedTotal: string;
  netSalesTotal: string;
  commissionBase: string;
  commissionEarned: string;
  commissionPaid: string;
  commissionUnpaid: string;
}

export interface CommissionReport {
  month: string;
  formula: string;
  totals: {
    salesCount: number;
    netSalesTotal: string;
    commissionEarned: string;
    commissionPaid: string;
    commissionUnpaid: string;
  };
  items: CommissionRow[];
}

export interface CommissionPayout {
  id: string;
  employeeId: string;
  employee?: { id: string; name: string; designation: string | null };
  periodMonth: string;
  amount: string;
  method: string;
  bankAccountId: string | null;
  bankAccount: { id: string; name: string; bankName: string } | null;
  expenseId: string | null;
  paymentId: string | null;
  paidAt: string;
  paidDate: string;
  note: string | null;
  status: 'POSTED' | 'VOID';
  voidReason: string | null;
}

export interface CommissionDetail {
  employee: { id: string; name: string; designation: string | null };
  month: string;
  summary: CommissionRow | null;
  payouts: CommissionPayout[];
  sales: {
    id: string;
    invoiceNo: string;
    soldAt: string;
    soldDate: string;
    status: string;
    totalAmount: string;
    returnedAmount: string;
    commissionRatePercent: number | null;
    commissionBase: string;
    commissionAmount: string;
    commissionClawed: string;
    commissionEarned: string;
  }[];
}

// ------------------------------------------------ Phase 11 specialized types
export interface StockBatch {
  id: string;
  productId: string;
  variantId: string | null;
  branchId: string | null;
  warehouseId: string | null;
  batchNo: string;
  expiryDate: string | null;
  quantity: number;
  costPrice: string | null;
  expired: boolean;
  daysToExpiry: number | null;
  product: {
    id: string;
    name: string;
    genericName: string | null;
    strength: string | null;
    dosageForm: string | null;
    brand: { name: string } | null;
  };
  branch: { id: string; name: string } | null;
  warehouse: { id: string; name: string } | null;
}
export interface ExpiryAlerts {
  days: number;
  expiredCount: number;
  expiringCount: number;
  totalValueAtCost: string;
  items: (StockBatch & { valueAtCost: string })[];
}
export interface VariantMatrix {
  product: { id: string; name: string };
  branchId: string | null;
  sizes: string[];
  colors: string[];
  variants: {
    id: string;
    name: string;
    sku: string | null;
    size: string | null;
    color: string | null;
    quantity: number;
    salePricePoisha: number | null;
    isActive: boolean;
  }[];
}
export interface SerialUnit {
  id: string;
  productId: string;
  branchId: string | null;
  serialNo: string;
  status: string;
  warrantyMonths: number;
  warrantyExpiresAt: string | null;
  soldAt: string | null;
  note: string | null;
  product: { id: string; name: string; warrantyMonths: number };
  branch: { id: string; name: string } | null;
  sale: { id: string; invoiceNo: string; soldAt: string } | null;
  warrantyRemainingDays: number | null;
  underWarranty: boolean;
}

export interface WarrantyClaim {
  id: string;
  branchId: string | null;
  serialUnitId: string | null;
  customerId: string | null;
  claimNo: string;
  productName: string;
  serialNo: string | null;
  customerName: string;
  customerPhone: string | null;
  issue: string;
  status: string;
  inWarranty: boolean;
  inWarrantyNow: boolean;
  warrantyExpiresAt: string | null;
  receivedAt: string;
  expectedAt: string | null;
  resolvedAt: string | null;
  resolutionNotes: string | null;
  serviceCost: string;
  branch: { id: string; name: string } | null;
  customer: { id: string; name: string; phone: string | null } | null;
}
export interface WarrantyClaimList {
  items: WarrantyClaim[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  counts: Record<string, number>;
}
export interface RestaurantTable {
  id: string;
  branchId: string;
  name: string;
  code: string;
  seats: number;
  status: 'AVAILABLE' | 'OCCUPIED' | 'RESERVED';
  isActive: boolean;
}
export interface RestaurantOrderItem {
  id: string;
  productId: string;
  variantId: string | null;
  productName: string;
  quantity: number;
  unitPrice: string;
  note: string | null;
  station: string | null;
  status: string;
  createdAt: string;
}
export interface RestaurantOrder {
  id: string;
  branchId: string;
  tableId: string | null;
  type: 'DINE_IN' | 'TAKEAWAY';
  status: string;
  customerName: string | null;
  customerPhone: string | null;
  note: string | null;
  saleId: string | null;
  total: string;
  createdAt: string;
  table: RestaurantTable | null;
  items: RestaurantOrderItem[];
  splitShares?: RestaurantSplitShare[];
}

export interface RestaurantSplitShare {
  id: string;
  orderId: string;
  shareIndex: number;
  amount: string;
  status: 'UNPAID' | 'PAID';
  method: string | null;
  reference: string | null;
  paidAt: string | null;
}

export interface RestaurantSplitView {
  order: RestaurantOrder;
  split: {
    shares: RestaurantSplitShare[];
    total: string;
    paid: string;
    remaining: string;
    paidCount: number;
    shareCount: number;
    complete: boolean;
  };
}

export interface RestaurantReservation {
  id: string;
  branchId: string;
  tableId: string | null;
  customerName: string;
  customerPhone: string | null;
  partySize: number;
  reservedAt: string;
  durationMinutes: number;
  status: 'BOOKED' | 'SEATED' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW';
  notes: string | null;
  table: { id: string; name: string; code: string } | null;
}

// ---------------------------------------- Phase 12 billing / platform types
export type BillingCycle = 'MONTHLY' | 'ANNUAL';
export type BillingGateway = 'SSLCOMMERZ' | 'BKASH' | 'NAGAD';
/** Taka amount; backend Decimal fields serialize as strings ("499.00"). */
export type MoneyAmount = string | number;

export interface PlanLimits {
  maxBranches: number | null;
  maxUsers: number | null;
  maxProducts: number | null;
  maxWarehouses: number | null;
}

export interface BillingPlan {
  id: string;
  code: string;
  name: string;
  description: string | null;
  priceMonthly: MoneyAmount;
  priceYearly: MoneyAmount;
  trialDays: number;
  limits: PlanLimits;
  features: string[] | Record<string, unknown> | null;
  sortOrder: number;
  isActive?: boolean;
}

export interface BillingSubscription {
  id: string;
  status: string;
  billingCycle: BillingCycle | string;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  trialEndsAt: string | null;
  cancelAtPeriodEnd: boolean;
  pendingPlan: { code: string; name: string } | null;
  plan: BillingPlan;
}

export interface BillingUsage {
  branches: number;
  users: number;
  products: number;
  warehouses: number;
  rentalProperties?: number;
  rentalUnits?: number;
}

export interface BillingSubscriptionResponse {
  subscription: BillingSubscription | null;
  usage: BillingUsage;
  limits: PlanLimits;
  graceEndsAt: string | null;
  tenantStatus: string;
}

export interface ChangePlanResponse {
  action: 'UPGRADE' | 'DOWNGRADE_SCHEDULED' | 'UNCHANGED';
  amountDue: MoneyAmount;
  subscription: BillingSubscription;
  message: string;
}

export interface RenewResponse {
  amountDue: MoneyAmount;
  planCode?: string;
  cycle?: BillingCycle;
  subscription: BillingSubscription;
}

export interface BillingCheckoutResponse {
  paymentId: string;
  redirectUrl: string;
  gateway: BillingGateway | string;
  amount: MoneyAmount;
}

/** Invoice/payment rows: field names beyond id/status/amount may vary. */
export interface BillingInvoice {
  id: string;
  invoiceNo?: string | null;
  number?: string | null;
  reference?: string | null;
  amount?: MoneyAmount;
  total?: MoneyAmount;
  totalAmount?: MoneyAmount;
  status: string;
  planCode?: string | null;
  billingCycle?: string | null;
  periodStart?: string | null;
  periodEnd?: string | null;
  issuedAt?: string | null;
  dueAt?: string | null;
  paidAt?: string | null;
  createdAt: string;
}

export interface BillingPayment {
  id: string;
  reference?: string | null;
  transactionId?: string | null;
  tranId?: string | null;
  gatewayTxnId?: string | null;
  gateway?: string | null;
  method?: string | null;
  amount: MoneyAmount;
  status: string;
  invoiceId?: string | null;
  paidAt?: string | null;
  createdAt: string;
}

export interface PlatformOverview {
  businesses: { total: number; active: number; suspended: number; trial: number };
  subscriptions: {
    active: number;
    trial: number;
    pastDue: number;
    expired: number;
    cancelled: number;
    byPlan: { planCode: string; count: number }[];
  };
  revenue: { totalCollected: MoneyAmount; mrr: MoneyAmount };
  trialsExpiringSoon: number;
  newBusinesses30d: number;
}

export interface PlatformAnalytics {
  months: { month: string; revenue: MoneyAmount; newBusinesses: number; cancellations: number }[];
  planDistribution: { planCode: string; count: number }[];
}

export interface PlatformBusiness {
  id: string;
  name: string;
  slug: string;
  status: string;
  createdAt: string;
  owner: { email: string; fullName: string } | null;
  plan: { code: string; name: string } | null;
  subscriptionStatus: string | null;
  usage: Partial<BillingUsage> | Record<string, number> | null;
}

export interface PlatformBusinessesResponse {
  items: PlatformBusiness[];
  total: number;
  page: number;
  pageSize: number;
}

export interface PlatformPlanInput {
  code: string;
  name: string;
  description?: string;
  priceMonthly: number;
  priceYearly: number;
  trialDays: number;
  limits: PlanLimits;
  features?: Record<string, unknown>;
  sortOrder: number;
  isActive?: boolean;
}

export interface PlatformUser {
  id: string;
  email: string;
  fullName: string;
  emailVerified: boolean;
  isPlatformAdmin: boolean;
  disabledAt: string | null;
  businesses: number | { id: string; name: string }[];
  createdAt: string;
}

export interface PlatformUsersResponse {
  items: PlatformUser[];
  total: number;
  page?: number;
  pageSize?: number;
}

export interface PlatformAuditLog {
  id: string;
  action: string;
  actor?: { email?: string; fullName?: string } | null;
  user?: { email?: string; fullName?: string } | null;
  actorEmail?: string | null;
  tenant?: { id: string; name: string } | null;
  tenantId?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  metadata?: Record<string, unknown> | null;
  details?: Record<string, unknown> | string | null;
  createdAt: string;
}

export interface PlatformAuditLogsResponse {
  items: PlatformAuditLog[];
  total: number;
  page?: number;
  pageSize?: number;
}

export interface ExpiryBucketSummary {
  batches: number;
  units: number;
  valueAtCostPoisha: number;
}
export interface ExpiryAlertItem {
  id: string;
  productId: string;
  productName: string;
  sku: string | null;
  barcode: string | null;
  variantName: string | null;
  batchNo: string;
  branchId: string | null;
  branchName: string | null;
  warehouseName: string | null;
  quantity: number;
  expiryDate: string;
  daysLeft: number;
  unitCostPoisha: number;
  valueAtCostPoisha: number;
  bucket: string;
}
export interface ExpiryAlertsResponse {
  bucket: string;
  today: string;
  count: number;
  items: ExpiryAlertItem[];
  summary: {
    expired: ExpiryBucketSummary;
    within7: ExpiryBucketSummary;
    within30: ExpiryBucketSummary;
    within90: ExpiryBucketSummary;
    tracked: ExpiryBucketSummary;
  };
}

export interface InventoryInsightRow {
  productId: string;
  variantId: string | null;
  productName: string;
  variantName: string | null;
  sku: string | null;
  barcode: string | null;
  categoryName: string | null;
  unitShortCode: string;
  stock: number;
  reorderLevel: number;
  costPricePoisha: number;
  salePricePoisha: number;
  soldLast30Days: number;
  lastSaleDate: string | null;
  daysSinceLastSale: number | null;
  ageDays: number;
  supplierId: string | null;
  supplierName: string | null;
  lastUnitCostPoisha: number | null;
  velocityPerDay: number;
  daysOfStockLeft: number | null;
  reorderPoint: number;
  needsReorder: boolean;
  suggestedQty: number;
  estimatedReorderCostPoisha: number;
  dead: boolean;
  deadValuePoisha: number;
  suggestion: 'PROMOTE' | 'DISCOUNT' | 'CLEARANCE' | null;
}
export interface InventoryInsightsResponse {
  branchId: string | null;
  mainBranchId: string | null;
  mainBranchName: string | null;
  today: string;
  params: { deadDays: number; leadDays: number; safetyDays: number; coverDays: number };
  summary: {
    deadStockValuePoisha: number;
    deadSkus: number;
    deadUnits: number;
    reorderCount: number;
    estimatedReorderCostPoisha: number;
  };
  deadStock: InventoryInsightRow[];
  reorder: InventoryInsightRow[];
  fastMovers: InventoryInsightRow[];
}
