'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Banknote,
  Bell,
  Briefcase,
  Building2,
  Calculator,
  Check,
  ChevronDown,
  ClipboardList,
  CreditCard,
  AlertTriangle,
  ChevronsLeft,
  ChevronsRight,
  FileText,
  FolderTree,
  HandCoins,
  Home,
  Landmark,
  BellRing,
  CalendarClock,
  ChartColumn,
  LayoutDashboard,
  LogOut,
  Menu,
  Megaphone,
  MonitorSmartphone,
  Moon,
  Package,
  Plus,
  ReceiptText,
  Repeat,
  Settings,
  ShieldCheck,
  Pill,
  ScanBarcode,
  ShoppingCart,
  Store,
  Globe,
  Gift,
  MessageCircle,
  Bike,
  UtensilsCrossed,
  Truck,
  Sun,
  Users,
  Warehouse,
  Wrench,
  WifiOff,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ROLE_LABELS } from '@shopmaster/shared';
import { SyncBadge } from '@/components/offline/sync-badge';
import { Button } from '@/components/ui/button';
import { ApiError, api } from '@/lib/api';
import { formatNotificationText } from '@/lib/billing-format';
import {
  REVALIDATE_SESSION_EVENT,
  cachedProfileToMe,
  isNetworkLikeError,
  loadCachedSession,
  updateCachedSessionSelectedBranch,
} from '@/lib/offline/cached-session';
import { outboxCounts } from '@/lib/offline/db';
import { useLang, type I18nKey } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { useSessionStore } from '@/stores/session';

const selectClass =
  'h-9 w-auto min-w-0 max-w-[8.5rem] shrink truncate rounded-md border border-input bg-background px-2 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:max-w-[11rem] xl:max-w-[14rem]';

type NavItem = {
  href: string;
  label: string;
  labelKey: I18nKey;
  icon: typeof LayoutDashboard;
  feature?: string;
  /** Home Rent module item (category HOME_RENT or plan HOME_RENT). */
  rental?: boolean;
  /** Shown for both shop and Home Rent tenants. */
  common?: boolean;
};
const NAV: NavItem[] = [
  { href: '/app', label: 'Dashboard', labelKey: 'nav.dashboard', icon: LayoutDashboard },
  { href: '/app/rental', label: 'Home Rent', labelKey: 'nav.rental', icon: Home, rental: true },
  { href: '/app/rental/contract-generator', label: 'Contract Generator', labelKey: 'nav.contractGen', icon: FileText, rental: true },
  { href: '/app/pos', label: 'POS', labelKey: 'nav.pos', icon: ShoppingCart },
  { href: '/app/sales', label: 'Sales', labelKey: 'nav.sales', icon: ReceiptText },
  { href: '/app/quotations', label: 'Quotations', labelKey: 'nav.quotations', icon: FileText },
  { href: '/app/offers', label: 'Offers', labelKey: 'nav.offers', icon: Megaphone },
  { href: '/app/challans', label: 'Challans', labelKey: 'nav.challans', icon: Truck },
  { href: '/app/service-jobs', label: 'Service jobs', labelKey: 'nav.serviceJobs', icon: Wrench },
  {
    href: '/app/order-requests',
    label: 'Online orders',
    labelKey: 'nav.orderRequests',
    icon: Globe,
  },
  {
    href: '/app/facebook-orders',
    label: 'Facebook orders',
    labelKey: 'nav.facebookOrders',
    icon: MessageCircle,
  },
  { href: '/app/exchanges', label: 'Exchange / trade-in', labelKey: 'nav.exchanges', icon: Repeat },
  { href: '/app/gift-cards', label: 'Gift cards & wallet', labelKey: 'nav.giftCards', icon: Gift },
  { href: '/app/deliveries', label: 'Deliveries', labelKey: 'nav.deliveries', icon: Bike },
  { href: '/app/customers', label: 'Customers & baki', labelKey: 'nav.customers', icon: HandCoins },
  {
    href: '/app/due-reminders',
    label: 'Baki reminders',
    labelKey: 'nav.dueReminders',
    icon: BellRing,
  },
  {
    href: '/app/installments',
    label: 'Installments (kisti)',
    labelKey: 'nav.installments',
    icon: CalendarClock,
  },
  { href: '/app/emi', label: 'Bank EMI', labelKey: 'nav.emi', icon: Landmark },
  { href: '/app/purchases', label: 'Purchases', labelKey: 'nav.purchases', icon: ClipboardList },
  { href: '/app/suppliers', label: 'Suppliers', labelKey: 'nav.suppliers', icon: Truck },
  {
    href: '/app/supplier-payments',
    label: 'Supplier payments',
    labelKey: 'nav.supplierPayments',
    icon: CalendarClock,
  },
  {
    href: '/app/accounting',
    label: 'Accounting',
    labelKey: 'nav.accounting',
    icon: Calculator,
    common: true,
  },
  {
    href: '/app/day-closing',
    label: 'Day closing',
    labelKey: 'nav.dayClosing',
    icon: Banknote,
    common: true,
  },
  {
    href: '/app/reports',
    label: 'Reports',
    labelKey: 'nav.reports',
    icon: ChartColumn,
    common: true,
  },
  {
    href: '/app/notifications',
    label: 'Notifications',
    labelKey: 'nav.notifications',
    icon: BellRing,
    common: true,
  },
  { href: '/app/products', label: 'Products', labelKey: 'nav.products', icon: Package },
  { href: '/app/inventory', label: 'Inventory', labelKey: 'nav.inventory', icon: Warehouse },
  { href: '/app/expiry', label: 'Expiry alerts', labelKey: 'nav.expiry', icon: CalendarClock },
  {
    href: '/app/inventory-insights',
    label: 'Dead stock & reorder',
    labelKey: 'nav.insights',
    icon: ChartColumn,
  },
  { href: '/app/categories', label: 'Categories', labelKey: 'nav.categories', icon: FolderTree },
  {
    href: '/app/restaurant',
    label: 'Restaurant',
    labelKey: 'nav.restaurant',
    icon: UtensilsCrossed,
    feature: 'restaurant.tables',
  },
  {
    href: '/app/pharmacy',
    label: 'Batches & expiry',
    labelKey: 'nav.pharmacy',
    icon: Pill,
    feature: 'pharmacy.batchExpiry',
  },
  {
    href: '/app/electronics',
    label: 'Serials & warranty',
    labelKey: 'nav.electronics',
    icon: ScanBarcode,
    feature: 'electronics.serialWarranty',
  },
  {
    href: '/app/branches',
    label: 'Branches',
    labelKey: 'nav.branches',
    icon: Building2,
    common: true,
  },
  {
    href: '/app/employees',
    label: 'Employees',
    labelKey: 'nav.employees',
    icon: Briefcase,
    common: true,
  },
  { href: '/app/members', label: 'Members', labelKey: 'nav.members', icon: Users, common: true },
  {
    href: '/app/settings',
    label: 'Settings',
    labelKey: 'nav.settings',
    icon: Settings,
    common: true,
  },
  {
    href: '/app/billing',
    label: 'Billing',
    labelKey: 'nav.billing',
    icon: CreditCard,
    common: true,
  },
  {
    href: '/app/sessions',
    label: 'Sessions',
    labelKey: 'nav.sessions',
    icon: MonitorSmartphone,
    common: true,
  },
];

function useTheme() {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    setDark(document.documentElement.classList.contains('dark'));
  }, []);
  const toggle = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle('dark', next);
    try {
      window.localStorage.setItem('shopmaster.theme', next ? 'dark' : 'light');
    } catch {
      // storage unavailable — theme still applies for this session
    }
  };
  return { dark, toggle };
}

/**
 * Premium SaaS shell (Phase 6): collapsible sidebar (drawer on mobile),
 * topbar with business switcher (server verifies membership and issues a
 * new access token), branch selector (selection only — API re-validates),
 * notifications bell backed by the real notifications API, profile menu,
 * and light/dark mode persisted to localStorage.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const ready = useProtected();
  const router = useRouter();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const branchId = useSessionStore((s) => s.branchId);
  const setBranch = useSessionStore((s) => s.setBranch);
  const cachedSession = useSessionStore((s) => s.cachedSession);
  const storeTenantId = useSessionStore((s) => s.tenantId);
  const { dark, toggle: toggleTheme } = useTheme();
  const { lang, setLang, t } = useLang();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [panel, setPanel] = useState<'notifications' | 'profile' | null>(null);

  // Phase 14 follow-up: in cached-session mode (cold offline reload) the
  // shell renders from the non-sensitive cached profile and every API
  // query stays disabled until useProtected revalidates the session.
  const cachedProfile = useMemo(
    () => (cachedSession ? loadCachedSession() : null),
    [cachedSession],
  );
  const cachedMe =
    cachedProfile && (!storeTenantId || cachedProfile.tenant.id === storeTenantId)
      ? cachedProfileToMe(cachedProfile)
      : null;
  const apiReady = ready && !cachedSession;

  const me = useQuery({ queryKey: ['me'], queryFn: api.me, enabled: apiReady });
  const businesses = useQuery({
    queryKey: ['businesses'],
    queryFn: api.businesses,
    enabled: apiReady,
  });
  const features = useQuery({
    queryKey: ['business-features'],
    queryFn: api.currentFeatures,
    enabled: apiReady,
  });
  const unread = useQuery({
    queryKey: ['notifications', 'unread-count'],
    queryFn: api.unreadNotificationCount,
    enabled: apiReady,
    refetchInterval: 60_000,
  });
  // Phase 12: expired/suspended banner. Failure (e.g. billing not yet
  // deployed) must never break the shell, so no retries and errors ignored.
  const billing = useQuery({
    queryKey: ['billing-subscription'],
    queryFn: api.billingSubscription,
    enabled: apiReady,
    retry: false,
    staleTime: 60_000,
  });
  const notifications = useQuery({
    queryKey: ['notifications', 'list'],
    queryFn: () => api.notifications(1, 20),
    enabled: apiReady && panel === 'notifications',
  });

  // Warm-path fallback: token in memory but /auth/me fails on the network
  // with nothing cached in the query cache (e.g. went offline right after
  // login, or revalidation refresh landed but me flaked) — drop into
  // cached-session mode instead of the login error screen. A 401 gets one
  // refresh-and-retry (access token expired in-tab); if the refresh itself
  // 401s the session is gone: cache already cleared by api.refresh, go to
  // login with the outbox kept.
  const me401RetryRef = useRef<{ successAt: number; attempts: number }>({
    successAt: 0,
    attempts: 0,
  });
  const [meAuthFailed, setMeAuthFailed] = useState(false);
  useEffect(() => {
    if (!me.isError || cachedSession) return;
    if (isNetworkLikeError(me.error) && !me.data) {
      const profile = loadCachedSession();
      const currentTenantId = useSessionStore.getState().tenantId;
      if (profile && (!currentTenantId || profile.tenant.id === currentTenantId)) {
        useSessionStore.getState().activateCachedSession(profile);
      }
      return;
    }
    if (me.error instanceof ApiError && me.error.status === 401) {
      const guard = me401RetryRef.current;
      if (guard.successAt !== me.dataUpdatedAt) {
        guard.successAt = me.dataUpdatedAt;
        guard.attempts = 0;
      }
      if (guard.attempts >= 1) {
        // Refresh worked but me still 401s (e.g. membership revoked):
        // fall back to the original error screen instead of stale data.
        setMeAuthFailed(true);
        return;
      }
      guard.attempts += 1;
      api
        .refresh()
        .then(() => queryClient.invalidateQueries({ queryKey: ['me'] }))
        .catch((err: unknown) => {
          if (err instanceof ApiError && err.status === 401) {
            useSessionStore.getState().clearSession();
            router.replace('/login');
          }
        });
    }
  }, [me.isError, me.error, me.data, me.dataUpdatedAt, cachedSession, queryClient, router]);

  // What the shell renders from: live /auth/me normally, the cached
  // profile in cached-session mode.
  const effectiveMe = cachedSession ? cachedMe : me.data;

  const switchBusiness = useMutation({
    mutationFn: (tenantId: string) => api.switchBusiness(tenantId),
    onSuccess: async () => {
      // Tenant context changed: every tenant-scoped cache is stale.
      await queryClient.invalidateQueries();
      router.refresh();
    },
  });
  const logout = useMutation({
    mutationFn: api.logout,
    onSettled: () => router.replace('/login'),
  });
  const resend = useMutation({
    mutationFn: () => api.resendVerification(effectiveMe!.user.email),
  });
  const markRead = useMutation({
    mutationFn: api.markNotificationRead,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['notifications'] }),
  });
  const markAllRead = useMutation({
    mutationFn: api.markAllNotificationsRead,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['notifications'] }),
  });

  // Phase 14: unsynced offline sales are KEPT on this device across logout /
  // business switch (never deleted) — warn so the cashier knows to come back
  // to this business to sync them.
  const confirmDespitePending = async (action: string): Promise<boolean> => {
    try {
      const counts = await outboxCounts(effectiveMe?.tenant.id ?? storeTenantId ?? '');
      const unsynced = counts.pending + counts.conflict + counts.failed;
      if (unsynced === 0) return true;
      return window.confirm(
        `${unsynced} offline sale(s) for this business have not synced yet. ` +
          `They will stay safely on this device — ${action} now and sync them ` +
          `when you are back in this business?`,
      );
    } catch {
      return true; // IndexedDB unavailable — never block logout/switch
    }
  };

  // A persisted branch selection can go stale (branch deleted, or left
  // over from another business on a fresh page load where tenantId was
  // not yet known). The <select> then displays its first option ("All
  // branches") while the store still sends the dead id, and the API
  // 404s "Branch not found". Validate against the caller's branches
  // and fall back to all-branches.
  useEffect(() => {
    if (!branchId || !effectiveMe) return;
    if (!effectiveMe.branches.some((b) => b.id === branchId)) {
      setBranch(null);
      updateCachedSessionSelectedBranch(null, effectiveMe.tenant.id);
    }
  }, [branchId, effectiveMe, setBranch]);

  useEffect(() => {
    setMobileOpen(false);
    setPanel(null);
  }, [pathname]);

  // While the warm-path fallback effect above is about to enter
  // cached-session mode, show loading rather than flashing the error.
  const enteringCachedMode =
    !cachedSession &&
    me.isError &&
    !me.data &&
    isNetworkLikeError(me.error) &&
    (() => {
      const profile = loadCachedSession();
      return profile && (!storeTenantId || profile.tenant.id === storeTenantId);
    })();
  if (!ready || (!cachedSession && me.isLoading) || enteringCachedMode) {
    return (
      <main className="flex min-h-dvh items-center justify-center text-sm text-muted-foreground">
        Loading your shop…
      </main>
    );
  }
  if (!effectiveMe || (meAuthFailed && me.isError && !cachedSession)) {
    return (
      <main className="flex min-h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
        <p className="text-sm text-destructive">Could not load your shop. Please login again.</p>
        <Button onClick={() => router.replace('/login')}>Go to login</Button>
      </main>
    );
  }

  const { user, tenant, role, branches } = effectiveMe;
  const roleLabel = ROLE_LABELS[role] ?? role;
  const unreadCount = unread.data?.unreadCount ?? 0;
  const initials = user.fullName
    .split(/\s+/)
    .map((part) => part[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();

  const sidebar = (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-14 items-center gap-3 border-b px-4 py-2">
        {tenant.logoUrl ? (
          <img src={tenant.logoUrl} alt="" className="h-9 w-9 shrink-0 rounded-lg object-contain" />
        ) : (
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Store className="h-5 w-5" aria-hidden />
          </span>
        )}
        {!collapsed && (
          <div className="min-w-0 leading-tight">
            <p className="line-clamp-2 break-words font-semibold leading-snug">{tenant.name}</p>
            <p className="truncate text-xs text-muted-foreground">
              {tenant.businessType?.name ?? tenant.shopType}
            </p>
          </div>
        )}
        <button
          type="button"
          aria-label="Close menu"
          className="ml-auto rounded-md p-1.5 text-muted-foreground hover:bg-accent lg:hidden"
          onClick={() => setMobileOpen(false)}
        >
          <X className="h-5 w-5" aria-hidden />
        </button>
      </div>

      <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain p-3 pb-6 [scrollbar-color:hsl(var(--border))_transparent] [scrollbar-gutter:stable] [scrollbar-width:thin] [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-border [&::-webkit-scrollbar-track]:bg-transparent" aria-label="Main">
        {NAV.filter((item) => {
          const isHomeRent =
            features.data?.businessType?.code === 'HOME_RENT' ||
            features.data?.planCode === 'HOME_RENT';
          if (isHomeRent) return Boolean(item.rental || item.common);
          if (item.rental) return Boolean(features.data?.features.homeRent);
          return !item.feature || features.data?.features[item.feature];
        }).map((item, _idx, items) => {
          const matches = items.filter((i) =>
            i.href === '/app' ? pathname === '/app' : pathname.startsWith(i.href),
          );
          const active =
            matches.length > 0 &&
            item.href === matches.reduce((a, b) => (b.href.length > a.href.length ? b : a)).href;
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              title={collapsed ? t(item.labelKey) : undefined}
              className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm transition-colors ${
                active
                  ? 'bg-primary/10 font-medium text-primary'
                  : 'text-muted-foreground hover:bg-accent hover:text-foreground'
              } ${collapsed ? 'justify-center px-0' : ''}`}
            >
              <Icon className="h-[18px] w-[18px] shrink-0" aria-hidden />
              {!collapsed && <span className="truncate">{t(item.labelKey)}</span>}
            </Link>
          );
        })}
        {user.isSuperAdmin && (
          <Link
            href="/admin"
            title={collapsed ? t('nav.platformAdmin') : undefined}
            className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm transition-colors ${
              pathname.startsWith('/admin')
                ? 'bg-primary/10 font-medium text-primary'
                : 'text-muted-foreground hover:bg-accent hover:text-foreground'
            } ${collapsed ? 'justify-center px-0' : ''}`}
          >
            <ShieldCheck className="h-[18px] w-[18px] shrink-0" aria-hidden />
            {!collapsed && <span className="truncate">{t('nav.platformAdmin')}</span>}
          </Link>
        )}
      </nav>

      <div className="space-y-2 border-t p-3">
        <Button asChild variant="outline" size="sm" className="w-full">
          <Link href="/onboarding" title={t('nav.createBusiness')}>
            <Plus className="h-4 w-4 shrink-0" aria-hidden />
            {!collapsed && <span className="ml-1">{t('nav.createBusiness')}</span>}
          </Link>
        </Button>
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          className="hidden w-full items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm text-muted-foreground hover:bg-accent hover:text-foreground lg:flex"
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {collapsed ? (
            <ChevronsRight className="h-4 w-4" aria-hidden />
          ) : (
            <>
              <ChevronsLeft className="h-4 w-4" aria-hidden /> {t('nav.collapse')}
            </>
          )}
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-dvh bg-muted/30">
      {/* Desktop sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 hidden border-r bg-sidebar text-sidebar-foreground transition-[width] lg:block ${
          collapsed ? 'w-[4.5rem]' : 'w-64'
        }`}
      >
        {sidebar}
      </aside>
      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            type="button"
            aria-label="Close menu"
            className="absolute inset-0 bg-black/50"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="absolute inset-y-0 left-0 w-[min(18rem,85vw)] bg-sidebar text-sidebar-foreground shadow-xl">
            {sidebar}
          </aside>
        </div>
      )}

      <div className={collapsed ? 'lg:pl-[4.5rem]' : 'lg:pl-64'}>
        <header className="sticky top-0 z-30 border-b bg-background/90 backdrop-blur">
          <div className="flex h-14 flex-nowrap items-center gap-1.5 px-3 sm:gap-2 sm:px-6">
            <button
              type="button"
              aria-label="Open menu"
              className="rounded-md p-2 text-muted-foreground hover:bg-accent lg:hidden"
              onClick={() => setMobileOpen(true)}
            >
              <Menu className="h-5 w-5" aria-hidden />
            </button>
            <div className="hidden min-w-0 max-w-[7rem] shrink leading-tight min-[420px]:block sm:max-w-[9rem] lg:hidden">
              <p className="truncate font-semibold">{tenant.name}</p>
              <p className="truncate text-xs text-muted-foreground">{roleLabel}</p>
            </div>

            <div className="ml-auto flex min-w-0 flex-nowrap items-center gap-1.5 sm:gap-2">
              <label className="sr-only" htmlFor="business-switcher">
                Switch business
              </label>
              <select
                id="business-switcher"
                className={selectClass}
                value={tenant.id}
                disabled={switchBusiness.isPending || !businesses.data}
                onChange={async (e) => {
                  const target = e.target.value;
                  if (target === tenant.id) return;
                  if (await confirmDespitePending('switch business')) {
                    switchBusiness.mutate(target);
                  } else {
                    e.target.value = tenant.id;
                  }
                }}
              >
                {(businesses.data ?? []).map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.roleLabel})
                  </option>
                ))}
                {!businesses.data && <option value={tenant.id}>{tenant.name}</option>}
              </select>

              <label className="sr-only" htmlFor="branch-switcher">
                Switch branch
              </label>
              <select
                id="branch-switcher"
                className={selectClass}
                value={branchId ?? ''}
                onChange={(e) => {
                  const next = e.target.value || null;
                  setBranch(next);
                  // Keep the cached profile's selected branch fresh so a
                  // cold offline reload restores this exact branch.
                  updateCachedSessionSelectedBranch(next, tenant.id);
                }}
              >
                <option value="">{t('common.allBranches')}</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                    {b.isMain ? ' (main)' : ''}
                  </option>
                ))}
              </select>

              <SyncBadge tenantId={tenant.id} />

              <button
                type="button"
                onClick={() => setLang(lang === 'bn' ? 'en' : 'bn')}
                aria-label={t('common.language')}
                title={lang === 'bn' ? 'Switch to English' : 'বাংলায় দেখুন'}
                className="rounded-md border border-input bg-background px-2 py-1.5 text-sm font-semibold text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                {lang === 'bn' ? 'EN' : 'বাং'}
              </button>

              <button
                type="button"
                onClick={toggleTheme}
                aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
                className="rounded-md border border-input bg-background p-2 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                {dark ? (
                  <Sun className="h-4 w-4" aria-hidden />
                ) : (
                  <Moon className="h-4 w-4" aria-hidden />
                )}
              </button>

              <div className="relative">
                <button
                  type="button"
                  aria-label={`Notifications${unreadCount ? ` (${unreadCount} unread)` : ''}`}
                  title={cachedSession ? 'Notifications need a connection' : undefined}
                  disabled={cachedSession}
                  onClick={() => setPanel(panel === 'notifications' ? null : 'notifications')}
                  className="relative rounded-md border border-input bg-background p-2 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
                >
                  <Bell className="h-4 w-4" aria-hidden />
                  {unreadCount > 0 && (
                    <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-destructive px-1 text-[11px] font-semibold text-destructive-foreground">
                      {unreadCount > 99 ? '99+' : unreadCount}
                    </span>
                  )}
                </button>
                {panel === 'notifications' && (
                  <>
                    <button
                      type="button"
                      aria-label="Close notifications"
                      className="fixed inset-0 z-40 cursor-default"
                      onClick={() => setPanel(null)}
                    />
                    <div className="absolute right-0 z-50 mt-2 w-[min(22rem,90vw)] rounded-xl border bg-card shadow-lg">
                      <div className="flex items-center justify-between border-b px-4 py-3">
                        <p className="text-sm font-semibold">{t('common.notifications')}</p>
                        {unreadCount > 0 && (
                          <button
                            type="button"
                            className="text-xs font-medium text-primary hover:underline"
                            onClick={() => markAllRead.mutate()}
                            disabled={markAllRead.isPending}
                          >
                            {t('common.markAllRead')}
                          </button>
                        )}
                      </div>
                      <Link
                        href="/app/notifications"
                        onClick={() => setPanel(null)}
                        className="block border-b px-4 py-2 text-xs font-medium text-primary hover:underline"
                      >
                        View all notifications & preferences
                      </Link>
                      <div className="max-h-96 overflow-y-auto">
                        {notifications.isLoading && (
                          <p className="px-4 py-6 text-center text-sm text-muted-foreground">
                            Loading…
                          </p>
                        )}
                        {notifications.isError && (
                          <div className="px-4 py-6 text-center text-sm">
                            <p className="text-destructive">Could not load notifications.</p>
                            <button
                              type="button"
                              className="mt-2 font-medium text-primary hover:underline"
                              onClick={() => notifications.refetch()}
                            >
                              Retry
                            </button>
                          </div>
                        )}
                        {notifications.data && notifications.data.items.length === 0 && (
                          <p className="px-4 py-6 text-center text-sm text-muted-foreground">
                            No notifications yet. Low-stock and other shop events will appear here.
                          </p>
                        )}
                        {notifications.data?.items.map((n) => (
                          <button
                            key={n.id}
                            type="button"
                            onClick={() => n.status === 'UNREAD' && markRead.mutate(n.id)}
                            className={`block w-full border-b px-4 py-3 text-left last:border-b-0 hover:bg-accent/60 ${
                              n.status === 'UNREAD' ? 'bg-primary/5' : ''
                            }`}
                          >
                            <span className="flex items-start gap-2">
                              {n.status === 'UNREAD' && (
                                <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" />
                              )}
                              <span className="min-w-0">
                                <span className="block truncate text-sm font-medium">
                                  {formatNotificationText(n.title)}
                                </span>
                                {n.body && (
                                  <span className="mt-0.5 block text-xs text-muted-foreground">
                                    {formatNotificationText(n.body)}
                                  </span>
                                )}
                                <span className="mt-1 block text-[11px] text-muted-foreground">
                                  {new Date(n.createdAt).toLocaleString('en-GB', {
                                    timeZone: 'Asia/Dhaka',
                                  })}
                                </span>
                              </span>
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  </>
                )}
              </div>

              <div className="relative">
                <button
                  type="button"
                  aria-label="User profile menu"
                  onClick={() => setPanel(panel === 'profile' ? null : 'profile')}
                  className="flex items-center gap-2 rounded-md border border-input bg-background py-1.5 pl-1.5 pr-2 hover:bg-accent"
                >
                  <span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
                    {initials || '?'}
                  </span>
                  <span className="hidden text-left leading-tight md:block">
                    <span className="block max-w-[10rem] truncate text-sm font-medium">
                      {user.fullName}
                    </span>
                    <span className="block text-xs text-muted-foreground">{roleLabel}</span>
                  </span>
                  <ChevronDown className="h-4 w-4 text-muted-foreground" aria-hidden />
                </button>
                {panel === 'profile' && (
                  <>
                    <button
                      type="button"
                      aria-label="Close profile menu"
                      className="fixed inset-0 z-40 cursor-default"
                      onClick={() => setPanel(null)}
                    />
                    <div className="absolute right-0 z-50 mt-2 w-64 rounded-xl border bg-card shadow-lg">
                      <div className="border-b px-4 py-3">
                        <p className="truncate text-sm font-semibold">{user.fullName}</p>
                        <p className="truncate text-xs text-muted-foreground">{user.email}</p>
                        <p className="mt-1 inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                          <Check className="h-3 w-3" aria-hidden /> {roleLabel} · {tenant.name}
                        </p>
                      </div>
                      <div className="p-2 text-sm">
                        <Link
                          href="/app/settings"
                          className="flex items-center gap-2 rounded-lg px-3 py-2 hover:bg-accent"
                        >
                          <Settings className="h-4 w-4" aria-hidden /> Business settings
                        </Link>
                        <Link
                          href="/app/sessions"
                          className="flex items-center gap-2 rounded-lg px-3 py-2 hover:bg-accent"
                        >
                          <MonitorSmartphone className="h-4 w-4" aria-hidden /> Sessions & devices
                        </Link>
                        <button
                          type="button"
                          onClick={async () => {
                            if (await confirmDespitePending('logout')) logout.mutate();
                          }}
                          disabled={logout.isPending}
                          className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-destructive hover:bg-destructive/10"
                        >
                          <LogOut className="h-4 w-4" aria-hidden /> Logout
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
          {switchBusiness.isError && (
            <p role="alert" className="px-4 pb-2 text-sm text-destructive sm:px-6">
              {(switchBusiness.error as Error).message}
            </p>
          )}
        </header>

        <main className="mx-auto w-full max-w-7xl space-y-6 px-4 py-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-8">
          {cachedSession && (
            <section
              role="status"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950/40"
            >
              <p className="flex items-start gap-2 text-sm">
                <WifiOff className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                <span>
                  <span className="font-medium">Offline — cached session.</span> Showing{' '}
                  {tenant.name} as {user.fullName} from this device&apos;s last sign-in
                  {cachedProfile && cachedProfile.cachedAt > 0
                    ? ` (${new Date(cachedProfile.cachedAt).toLocaleString('en-GB', {
                        timeZone: 'Asia/Dhaka',
                      })})`
                    : ''}
                  . POS sales queue on this device and sync automatically once you reconnect and
                  your session is revalidated.
                </span>
              </p>
              <Button
                size="sm"
                variant="outline"
                onClick={() => window.dispatchEvent(new Event(REVALIDATE_SESSION_EVENT))}
              >
                Retry connection
              </Button>
            </section>
          )}
          {(() => {
            const subStatus = billing.data?.subscription?.status?.toUpperCase();
            const tenantStatus = billing.data?.tenantStatus?.toUpperCase();
            const blocked = ['EXPIRED', 'SUSPENDED', 'PAST_DUE'];
            if (
              pathname === '/app/billing' ||
              (!blocked.includes(subStatus ?? '') && !blocked.includes(tenantStatus ?? ''))
            )
              return null;
            const suspended = subStatus === 'SUSPENDED' || tenantStatus === 'SUSPENDED';
            return (
              <section
                role="alert"
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/10 p-4"
              >
                <p className="flex items-center gap-2 text-sm">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-destructive" aria-hidden />
                  <span>
                    <span className="font-medium">
                      {suspended
                        ? 'This business is suspended.'
                        : subStatus === 'PAST_DUE' || tenantStatus === 'PAST_DUE'
                          ? 'Your subscription payment is overdue.'
                          : 'Your subscription has expired.'}
                    </span>{' '}
                    Renew your plan to restore full access.
                  </span>
                </p>
                <Button size="sm" asChild>
                  <Link href="/app/billing">Manage billing</Link>
                </Button>
              </section>
            );
          })()}
          {!cachedSession && !user.emailVerified && (
            <section className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 dark:border-amber-900 dark:bg-amber-950/40">
              <p className="min-w-0 flex-1 break-words text-sm leading-relaxed">
                <span className="font-medium">Verify your email.</span> We sent a link to{' '}
                {user.email}. Verification keeps account recovery secure.
              </p>
              <Button
                size="sm"
                variant="outline"
                onClick={() => resend.mutate()}
                disabled={resend.isPending || resend.isSuccess}
              >
                {resend.isSuccess
                  ? 'Link sent'
                  : resend.isPending
                    ? 'Sending…'
                    : 'Resend verification'}
              </Button>
            </section>
          )}
          {children}
        </main>
      </div>
    </div>
  );
}
