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
  roles: () => request<RoleInfo[]>('/roles', { method: 'GET' }, true),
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
      `/dashboard/low-stock?limit=${limit}${branchId ? `&branchId=${branchId}` : ''}`,
      { method: 'GET' },
      true,
    ),
  notifications: (page = 1, pageSize = 20) =>
    request<NotificationsResponse>(
      `/notifications?page=${page}&pageSize=${pageSize}`,
      { method: 'GET' },
      true,
    ),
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
  if (params.branchId) qs.set('branchId', params.branchId);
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
    totalExpenses: string;
    cogs: string;
    netProfit: string;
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
  title: string;
  body: string | null;
  status: string;
  metadata: Record<string, unknown> | null;
  readAt: string | null;
  createdAt: string;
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
  currency: string;
  timezone: string;
  invoicePrefix: string;
  taxRatePercent: number;
  receiptFooter: string;
  lowStockAlerts: boolean;
}

export interface BusinessProfile {
  id: string;
  name: string;
  slug: string;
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
>;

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
