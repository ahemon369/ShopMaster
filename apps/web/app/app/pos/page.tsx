'use client';

import {
  computeEmiPlan,
  evaluateCoupon,
  formatBDT,
  formatPoints,
  loyaltyRedeem,
  parseScaleBarcode,
  parseVoiceCommand,
  rankVoiceMatches,
} from '@shopmaster/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Camera,
  Minus,
  Plus,
  Search,
  ShoppingCart,
  Trash2,
  UserPlus,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { OfferBanner } from '@/components/offer-banner';
import { CameraScannerModal } from '@/components/camera-scanner';
import { ReceiptModal, taka } from '@/components/receipt';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  ProvisionalReceipt,
  type ProvisionalReceiptData,
} from '@/components/offline/provisional-receipt';
import { SyncPanel } from '@/components/offline/sync-panel';
import { VoiceSearchButton } from '@/components/voice-search-button';
import {
  ApiError,
  api,
  type CouponValidation,
  type Customer,
  type PosProduct,
  type SaleDetail,
} from '@/lib/api';
import {
  enqueueSale,
  getDeviceId,
  loadSnapshot,
  newUuid,
  pruneSynced,
  registerBackgroundSync,
  saveSnapshot,
  searchSnapshotProducts,
  type OfflineSalePayload,
  type SnapshotProduct,
  type SnapshotRecord,
} from '@/lib/offline/db';
import { loadCachedSession, updateCachedSessionSelectedBranch } from '@/lib/offline/cached-session';
import { notifyOutboxChanged } from '@/lib/offline/events';
import { syncOutbox } from '@/lib/offline/sync';
import { useLang } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { useSessionStore } from '@/stores/session';

interface CartLine {
  key: string;
  productId: string;
  variantId?: string;
  name: string;
  unitShortCode: string;
  retailPoisha: number;
  /** Falls back to retail when the product/variant has no wholesale price. */
  wholesalePoisha: number;
  imageUrl?: string | null;
  stockQuantity: number | null;
  trackStock: boolean;
  /** Display quantity: decimal kg/litre for weight products, integer otherwise. */
  quantity: number;
  discountPercent: string;
  sellByWeight?: boolean;
  displayUnit?: string;
  baseUnit?: string;
  trackSerial?: boolean;
  serialNos?: string;
  nearestExpiry?: string | null;
  nearestBatchNo?: string | null;
  genericName?: string | null;
}

const baseFactor = (displayUnit?: string) =>
  displayUnit === 'kg' || displayUnit === 'litre' || displayUnit === 'liter' || displayUnit === 'l'
    ? 1000
    : displayUnit === 'dozen'
      ? 12
      : 1;
const stockLabel = (line: {
  stockQuantity: number | null;
  sellByWeight?: boolean;
  displayUnit?: string;
  baseUnit?: string;
}) =>
  line.sellByWeight && line.stockQuantity !== null
    ? `${(line.stockQuantity / baseFactor(line.displayUnit)).toFixed(3).replace(/\.?0+$/, '')} ${line.displayUnit ?? ''} (${line.stockQuantity} ${line.baseUnit ?? ''})`
    : `${line.stockQuantity ?? 0}`;

const METHODS = [
  { key: 'CASH', label: 'Cash' },
  { key: 'BKASH', label: 'bKash' },
  { key: 'NAGAD', label: 'Nagad' },
  { key: 'CARD', label: 'Card' },
  { key: 'BANK', label: 'Bank transfer' },
] as const;

const toPoisha = (value: string): number => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
};
const pct = (base: number, percent: number) => Math.round((base * percent) / 100);

/** Wholesale may arrive as poisha and/or a taka string; 0/missing = use retail. */
function wholesaleOrRetail(
  wholesalePoisha: number | null | undefined,
  wholesaleTaka: string | null | undefined,
  retailPoisha: number,
): number {
  if (wholesalePoisha && wholesalePoisha > 0) return wholesalePoisha;
  const fromTaka = wholesaleTaka ? Math.round(Number(wholesaleTaka) * 100) : 0;
  return fromTaka > 0 ? fromTaka : retailPoisha;
}

/** Adapt a cached snapshot product to the existing POS result/cart shape. */
function snapshotToPosProduct(product: SnapshotProduct, exactMatch: boolean): PosProduct {
  return {
    productId: product.id,
    name: product.name,
    sku: product.sku,
    barcode: product.barcode,
    category: product.categoryName ? { id: '', name: product.categoryName } : null,
    unitShortCode: product.unitShortCode,
    salePricePoisha: product.salePricePoisha,
    salePrice: String(product.salePricePoisha / 100),
    wholesalePricePoisha: product.wholesalePricePoisha,
    imageUrl: product.imageUrl,
    trackStock: product.trackStock,
    genericName: product.genericName,
    trackBatchExpiry: product.trackBatchExpiry,
    sellByWeight: product.sellByWeight,
    baseUnitCode: product.baseUnitShortCode,
    displayUnitCode: product.displayUnitShortCode,
    trackSerial: product.trackSerial,
    warrantyMonths: product.warrantyMonths ?? undefined,
    reorderLevel: 0,
    stockQuantity: product.stockQuantity,
    exactMatch,
    variants: product.variants.map((v) => ({
      variantId: v.id,
      name: v.name,
      sku: v.sku,
      barcode: v.barcode,
      salePrice: String(v.salePricePoisha / 100),
      salePricePoisha: v.salePricePoisha,
      wholesalePricePoisha: v.wholesalePricePoisha,
      // Extra field read by addToCart for variant-level stock display.
      ...({ stockQuantity: v.stockQuantity } as object),
    })),
  };
}

function snapshotAgeLabel(cachedAt: number): string {
  const mins = Math.max(0, Math.floor((Date.now() - cachedAt) / 60_000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export default function PosPage() {
  const ready = useProtected();
  const { t } = useLang();
  const queryClient = useQueryClient();
  const shellBranchId = useSessionStore((s) => s.branchId);
  const setBranch = useSessionStore((s) => s.setBranch);
  // Cached-session mode (cold offline reload): no valid token, tenant /
  // user / branches come from the cached profile, sales queue offline,
  // and API/sync stay gated until the session is revalidated.
  const cachedSession = useSessionStore((s) => s.cachedSession);
  const [branchId, setBranchId] = useState<string>('');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [showScanner, setShowScanner] = useState(false);
  const [pendingScan, setPendingScan] = useState<string | null>(null);
  const [pendingVoice, setPendingVoice] = useState<{
    query: string;
    quantity: number;
    unit: 'pcs' | 'kg' | 'g' | null;
  } | null>(null);
  const [pendingScaleGrams, setPendingScaleGrams] = useState<number | null>(null);
  const [weightPrompt, setWeightPrompt] = useState<{
    product: PosProduct;
    variantId?: string;
    grams: string;
  } | null>(null);
  const [highlight, setHighlight] = useState(0);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [priceType, setPriceType] = useState<'RETAIL' | 'WHOLESALE'>('RETAIL');
  const [invoiceDiscount, setInvoiceDiscount] = useState('');
  const [loyaltyInput, setLoyaltyInput] = useState('');
  const [couponInput, setCouponInput] = useState('');
  const [appliedCoupon, setAppliedCoupon] = useState<CouponValidation | null>(null);
  const [couponError, setCouponError] = useState<string | null>(null);
  const [couponApplying, setCouponApplying] = useState(false);
  const [taxRate, setTaxRate] = useState<string>('');
  const [customer, setCustomer] = useState<Customer | null>(null);
  // Salesperson for commission: '' = auto (employee linked to my login),
  // 'none' = explicitly nobody, otherwise an employee id. Kept across
  // sales (same salesman all day) — clearCart deliberately leaves it.
  const [salespersonChoice, setSalespersonChoice] = useState('');
  // Wholesale-tier customer select korlei wholesale price auto; cashier
  // toggle diye override korte pare (server permission check kore).
  useEffect(() => {
    setPriceType(customer?.priceTier === 'WHOLESALE' ? 'WHOLESALE' : 'RETAIL');
  }, [customer?.id, customer?.priceTier]);
  const [customerSearch, setCustomerSearch] = useState('');
  const [newCustomerName, setNewCustomerName] = useState('');
  const [newCustomerPhone, setNewCustomerPhone] = useState('');
  const [showNewCustomer, setShowNewCustomer] = useState(false);
  const [payments, setPayments] = useState<Record<string, string>>({ CASH: '' });
  // Exchange / trade-in rows (old product taken as payment-in-kind).
  const [exchanges, setExchanges] = useState<
    {
      name: string;
      brand: string;
      model: string;
      imeiSerial: string;
      condition: string;
      value: string;
      resalePrice: string;
      addToStock: boolean;
    }[]
  >([]);
  // Gift card tender rows (code + amount; balance checked server-side,
  // lookup only previews). Wallet tender spends the selected customer's
  // stored balance. Both are online-only like exchange.
  const [giftCards, setGiftCards] = useState<
    { code: string; amount: string; balance: number | null; checking: boolean }[]
  >([]);
  const [walletAmount, setWalletAmount] = useState('');
  // Home delivery (Step 7): charge added to total, Delivery row created
  // server-side in the sale transaction with COD = due. Online-only.
  const [homeDelivery, setHomeDelivery] = useState(false);
  const [deliveryCharge, setDeliveryCharge] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [deliveryArea, setDeliveryArea] = useState('');
  const [deliveryPhone, setDeliveryPhone] = useState('');
  const [deliveryRiderId, setDeliveryRiderId] = useState('');
  const [deliveryTimeSlot, setDeliveryTimeSlot] = useState('');
  // Bank/card EMI (Step 10): bank owes the shop the financed amount;
  // customer repays the bank. Terms come from Settings, verified
  // server-side — online-only like stored value.
  const [emiOn, setEmiOn] = useState(false);
  const [emiBankName, setEmiBankName] = useState('');
  const [emiTenure, setEmiTenure] = useState(12);
  const [emiAmount, setEmiAmount] = useState('');
  const [emiCardRef, setEmiCardRef] = useState('');
  const [references, setReferences] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<SaleDetail | null>(null);
  // Phase 14 offline POS state.
  const [online, setOnline] = useState(true);
  const [snapshot, setSnapshot] = useState<SnapshotRecord | null>(null);
  const [snapshotMsg, setSnapshotMsg] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [provisional, setProvisional] = useState<ProvisionalReceiptData | null>(null);
  const [completingOffline, setCompletingOffline] = useState(false);
  const lastPayloadRef = useRef<OfflineSalePayload | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const idempotencyRef = useRef<string | null>(null);

  const me = useQuery({
    queryKey: ['me'],
    queryFn: api.me,
    enabled: ready && !cachedSession,
  });
  const business = useQuery({
    queryKey: ['businesses', 'current'],
    queryFn: api.currentBusiness,
    enabled: ready && !cachedSession,
  });

  const cachedProfile = useMemo(
    () => (cachedSession ? loadCachedSession() : null),
    [cachedSession],
  );
  // In cached-session mode these come from the cached profile, which is
  // what lets the outbox enqueue (tenant/branch/user) work fully offline.
  const tenantId = me.data?.tenant.id ?? cachedProfile?.tenant.id ?? '';
  const userId = me.data?.user.id ?? cachedProfile?.user.id ?? '';
  const branches = me.data?.branches ?? cachedProfile?.branches ?? [];

  // Connectivity: browser online/offline events (snapshot/health below
  // refine this — a failed product fetch also flips us to offline mode).
  useEffect(() => {
    setOnline(navigator.onLine);
    const goOnline = () => setOnline(true);
    const goOffline = () => setOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  const snapshotRef = useRef<SnapshotRecord | null>(null);
  snapshotRef.current = snapshot;
  const refreshSnapshot = useCallback(async () => {
    if (!tenantId || !branchId || !userId) return;
    // Cached-session mode has no valid token yet — never call the API
    // until revalidation lands (the cached snapshot is used as-is).
    const session = useSessionStore.getState();
    if (session.cachedSession || !session.accessToken) return;
    try {
      const cached = snapshotRef.current;
      const since =
        cached && cached.tenantId === tenantId && cached.branchId === branchId
          ? cached.snapshotVersion
          : undefined;
      const data = await api.posSnapshot(branchId, since);
      if (data.unchanged && cached) {
        // Server confirmed the cached catalog is current — just re-stamp it.
        const record = await saveSnapshot({ tenantId, branchId, userId, data: cached.data });
        setSnapshot(record);
        setSnapshotMsg(null);
        return;
      }
      if (data.unchanged) return; // no cache to keep; next refresh fetches full
      const record = await saveSnapshot({ tenantId, branchId, userId, data });
      setSnapshot(record);
      setSnapshotMsg(
        data.truncated?.products || data.truncated?.customers
          ? 'Catalog too large to cache fully — some products/customers may be missing offline.'
          : null,
      );
    } catch (err) {
      // Snapshot endpoint unreachable (offline / not deployed yet): keep
      // using the cached copy and say so — never block the POS.
      setSnapshotMsg(
        err instanceof Error
          ? `Could not refresh offline catalog: ${err.message}`
          : 'Could not refresh offline catalog',
      );
    }
  }, [tenantId, branchId, userId]);

  const syncNow = useCallback(async () => {
    if (!tenantId) return;
    // Sync only when online with a refreshed (revalidated) token: in
    // cached-session mode queued sales simply wait in the outbox.
    const session = useSessionStore.getState();
    if (session.cachedSession || !session.accessToken || !navigator.onLine) return;
    const summary = await syncOutbox({
      tenantId,
      branchId: branchId || undefined,
      getToken: () => useSessionStore.getState().accessToken,
      refreshToken: async () => (await api.refresh()).accessToken,
    }).catch(() => null);
    notifyOutboxChanged();
    if (summary && (summary.synced || summary.duplicates)) {
      // Stock/customers changed on the server — refresh catalog + lists.
      void refreshSnapshot();
      for (const key of [
        ['dashboard'],
        ['pos-products'],
        ['sales'],
        ['customers'],
        ['inventory'],
      ]) {
        queryClient.invalidateQueries({ queryKey: key });
      }
    }
  }, [tenantId, branchId, refreshSnapshot, queryClient]);

  // On POS load: show cached snapshot instantly, refresh it if online,
  // prune old SYNCED log rows, and flush the outbox (sync trigger).
  useEffect(() => {
    if (!tenantId || !branchId) return;
    let cancelled = false;
    void (async () => {
      try {
        const cached = await loadSnapshot(tenantId, branchId);
        if (!cancelled && cached) setSnapshot(cached);
        await pruneSynced();
      } catch {
        // IndexedDB unavailable — online POS still works.
      }
      if (navigator.onLine) {
        await refreshSnapshot();
        await syncNow();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tenantId, branchId]);

  // Reconnect + Background Sync wake-up triggers. cachedSession in deps:
  // when revalidation clears it (token refreshed) while already online,
  // flush the outbox + refresh the snapshot without waiting for another
  // online event.
  useEffect(() => {
    if (!online || !tenantId || cachedSession) return;
    void refreshSnapshot();
    void syncNow();
  }, [online, tenantId, cachedSession]);
  useEffect(() => {
    const onSwMessage = (event: MessageEvent) => {
      if ((event.data as { type?: string } | null)?.type === 'POS_SYNC_REQUEST') {
        void syncNow();
      }
    };
    navigator.serviceWorker?.addEventListener('message', onSwMessage);
    return () => navigator.serviceWorker?.removeEventListener('message', onSwMessage);
  }, [syncNow]);

  // POS needs one concrete branch: shell selection, else main branch.
  // `branches` falls back to the cached profile in cached-session mode,
  // so offline enqueue always has a concrete tenant branch.
  useEffect(() => {
    if (branches.length === 0) return;
    const chosen =
      branches.find((b) => b.id === shellBranchId) ?? branches.find((b) => b.isMain) ?? branches[0];
    if (chosen && chosen.id !== branchId) {
      setBranchId(chosen.id);
      if (!shellBranchId) {
        setBranch(chosen.id);
        if (tenantId) updateCachedSessionSelectedBranch(chosen.id, tenantId);
      }
    }
  }, [branches, shellBranchId, tenantId]);

  useEffect(() => {
    if (business.data && taxRate === '') {
      setTaxRate(String(business.data.settings.taxRatePercent));
    }
  }, [business.data, taxRate]);

  useEffect(() => {
    if (snapshot && taxRate === '') {
      setTaxRate(String(snapshot.data.settings.taxRatePercent));
    }
  }, [snapshot, taxRate]);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 200);
    return () => clearTimeout(t);
  }, [search]);

  const results = useQuery({
    queryKey: ['pos-products', branchId, debouncedSearch],
    queryFn: () => api.posProducts(branchId, debouncedSearch || undefined),
    enabled: ready && !!branchId && !cachedSession,
  });
  // Cached-session mode is offline mode even if the browser reports a
  // connection (API unreachable / session not yet revalidated): catalog
  // from snapshot, checkout enqueues instead of POSTing without a token.
  const offlineMode = !online || cachedSession || results.isError;
  const items = useMemo<PosProduct[]>(() => {
    if (offlineMode && snapshot) {
      return searchSnapshotProducts(snapshot.data.products, debouncedSearch).map(
        ({ product, exactMatch }) => snapshotToPosProduct(product, exactMatch),
      );
    }
    return results.data?.items ?? [];
  }, [offlineMode, snapshot, debouncedSearch, results.data]);
  useEffect(() => setHighlight(0), [debouncedSearch, branchId]);

  const customerResults = useQuery({
    queryKey: ['customers', customerSearch],
    queryFn: () => api.customers(customerSearch || undefined),
    enabled: ready && online && !cachedSession && customerSearch.trim().length >= 2 && !customer,
  });
  const salespeople = useQuery({
    queryKey: ['salespeople', branchId],
    queryFn: () => api.salespeople(branchId || undefined),
    enabled: ready && online && !cachedSession && Boolean(branchId),
  });
  const offlineCustomers = useMemo<Customer[]>(() => {
    if (!offlineMode || !snapshot || customer || customerSearch.trim().length < 1) return [];
    const q = customerSearch.trim().toLowerCase();
    return snapshot.data.customers
      .filter(
        (c) => c.name.toLowerCase().includes(q) || (c.phone ?? '').includes(customerSearch.trim()),
      )
      .slice(0, 20)
      .map((c) => ({
        id: c.id,
        name: c.name,
        phone: c.phone,
        email: null,
        address: null,
        group:
          c.groupDiscountPercent && c.groupDiscountPercent > 0
            ? { id: '', name: 'Group', discountPercent: c.groupDiscountPercent, isActive: true }
            : null,
        priceTier: c.priceTier ?? 'RETAIL',
        creditLimit: String(c.creditLimit ?? 0),
        currentBalance: String(c.currentBalance),
        isActive: true,
        createdAt: '',
      }));
  }, [offlineMode, snapshot, customer, customerSearch]);
  const customerItems = offlineMode ? offlineCustomers : (customerResults.data?.items ?? []);

  const unitPrice = (line: CartLine) =>
    priceType === 'WHOLESALE' ? line.wholesalePoisha : line.retailPoisha;

  const totals = useMemo(() => {
    const price = (l: CartLine) => (priceType === 'WHOLESALE' ? l.wholesalePoisha : l.retailPoisha);
    const subtotal = cart.reduce((s, l) => s + Math.round(price(l) * l.quantity), 0);
    const lineDiscount = cart.reduce(
      (s, l) => s + pct(Math.round(price(l) * l.quantity), Number(l.discountPercent) || 0),
      0,
    );
    // Coupon first (on subtotal, capped by remainder after line
    // discounts), then manual invoice discount + loyalty on what is
    // left — mirrors the server order exactly.
    const couponEval = appliedCoupon
      ? evaluateCoupon(
          {
            type: appliedCoupon.type,
            valuePercent: Number(appliedCoupon.value),
            valuePoisha: Math.round(Number(appliedCoupon.value) * 100),
            minSubtotalPoisha:
              appliedCoupon.minSubtotal == null
                ? null
                : Math.round(Number(appliedCoupon.minSubtotal) * 100),
            maxDiscountPoisha:
              appliedCoupon.maxDiscount == null
                ? null
                : Math.round(Number(appliedCoupon.maxDiscount) * 100),
            startsAt: appliedCoupon.startsAt,
            endsAt: appliedCoupon.endsAt,
            usageLimit: appliedCoupon.usageLimit,
            usedCount: appliedCoupon.usedCount,
            active: appliedCoupon.active,
          },
          subtotal,
        )
      : null;
    const couponDiscount = couponEval?.ok
      ? Math.min(couponEval.discountPoisha, subtotal - lineDiscount)
      : 0;
    const invoiceDisc = Math.min(
      toPoisha(invoiceDiscount),
      subtotal - lineDiscount - couponDiscount,
    );
    const loyaltySettings = {
      loyaltyEnabled: business.data?.settings.loyaltyEnabled ?? true,
      loyaltyEarnPer100Taka: business.data?.settings.loyaltyEarnPer100Taka ?? 1,
      loyaltyPointValuePoisha: business.data?.settings.loyaltyPointValuePoisha ?? 100,
    };
    const loyalty = customer
      ? loyaltyRedeem(
          Number(loyaltyInput) || 0,
          customer.loyaltyPoints ?? 0,
          subtotal - lineDiscount - couponDiscount - invoiceDisc,
          loyaltySettings,
        )
      : { points: 0, discountPoisha: 0 };
    const discount = lineDiscount + couponDiscount + invoiceDisc + loyalty.discountPoisha;
    const taxable = subtotal - discount;
    const tax = pct(taxable, Number(taxRate) || 0);
    const deliveryChargeTotal = homeDelivery ? toPoisha(deliveryCharge) : 0;
    const total = taxable + tax + deliveryChargeTotal;
    // Exchange is payment-in-kind: money only covers total - exchange,
    // paid includes the exchange value, due is after exchange. Mirrors
    // the server cap (exchange > total is rejected there and flagged here).
    const exchangeTotal = exchanges.reduce((s, e) => s + toPoisha(e.value), 0);
    // Stored value (gift card + wallet) is a tender like exchange: money
    // only covers what is left, paid includes it, due is after it.
    const giftTotal = giftCards.reduce((s, g) => s + toPoisha(g.amount), 0);
    const walletTotal = customer ? toPoisha(walletAmount) : 0;
    const storedTotal = giftTotal + walletTotal;
    const emiTotal = emiOn ? toPoisha(emiAmount) : 0;
    const tendered = METHODS.reduce((s, m) => s + toPoisha(payments[m.key] ?? ''), 0);
    const paidMoney = Math.min(
      tendered,
      Math.max(0, total - exchangeTotal - storedTotal - emiTotal),
    );
    const paid = paidMoney + exchangeTotal + storedTotal + emiTotal;
    const emiBanks = business.data?.settings.emiBanks ?? [];
    const emiBank = emiBanks.find((b) => b.name === emiBankName);
    const emiMinPoisha = Math.round((business.data?.settings.emiMinAmount ?? 5000) * 100);
    return {
      exchangeTotal,
      giftTotal,
      walletTotal,
      storedTotal,
      emiTotal,
      emiIncomplete: emiOn && (!emiBank || !emiBank.tenures.includes(emiTenure) || emiTotal <= 0),
      emiBelowMin: emiOn && emiTotal > 0 && emiTotal < emiMinPoisha,
      emiNeedsCustomer: emiOn && !customer,
      exchangeOverTotal: exchangeTotal + storedTotal + emiTotal > total,
      exchangeIncomplete: exchanges.some((e) => !e.name.trim() || toPoisha(e.value) <= 0),
      giftIncomplete: giftCards.some((g) => !g.code.trim() || toPoisha(g.amount) <= 0),
      giftExceedsBalance: giftCards.some(
        (g) => g.balance != null && toPoisha(g.amount) > Math.round(g.balance * 100),
      ),
      walletExceedsBalance:
        customer != null && walletTotal > Math.round(Number(customer.walletBalance ?? 0) * 100),
      payableAfterExchange: Math.max(0, total - exchangeTotal - storedTotal - emiTotal),
      subtotal,
      lineDiscount,
      couponDiscount,
      couponValid: couponEval ? couponEval.ok : true,
      invoiceDisc,
      loyaltyPoints: loyalty.points,
      loyaltyDiscount: loyalty.discountPoisha,
      discount,
      taxable,
      tax,
      deliveryChargeTotal,
      total,
      tendered,
      paid,
      due: Math.max(0, total - paid),
      change: tendered - paidMoney,
    };
  }, [
    cart,
    invoiceDiscount,
    loyaltyInput,
    appliedCoupon,
    customer,
    business.data,
    taxRate,
    payments,
    priceType,
    exchanges,
    giftCards,
    walletAmount,
    homeDelivery,
    deliveryCharge,
    emiOn,
    emiAmount,
    emiBankName,
    emiTenure,
  ]);

  const emiBanks = business.data?.settings.emiBanks ?? [];
  const emiEnabled = business.data?.settings.emiEnabled ?? true;
  const emiBank = emiBanks.find((b) => b.name === emiBankName);
  const emiPreview =
    emiOn && emiBank && totals.emiTotal > 0 && emiBank.tenures.includes(emiTenure)
      ? (() => {
          try {
            return computeEmiPlan({
              principalPoisha: totals.emiTotal,
              tenureMonths: emiTenure,
              annualRatePercent: emiBank.annualRatePercent,
              processingFeePercent: emiBank.processingFeePercent,
              merchantDiscountPercent: emiBank.merchantDiscountPercent,
              startDate: new Date().toISOString().slice(0, 10),
            });
          } catch {
            return null;
          }
        })()
      : null;

  function addToCart(product: PosProduct, variantId?: string, quantityOverride?: number) {
    if (product.sellByWeight && quantityOverride === undefined) {
      setWeightPrompt({ product, variantId, grams: '500' });
      return;
    }
    const variant = product.variants.find((v) => v.variantId === variantId);
    const key = `${product.productId}:${variantId ?? ''}`;
    const retailPoisha = variant
      ? (variant.salePricePoisha ?? Math.round(Number(variant.salePrice) * 100))
      : product.salePricePoisha;
    const wholesalePoisha = variant
      ? wholesaleOrRetail(variant.wholesalePricePoisha, variant.wholesalePrice, retailPoisha)
      : wholesaleOrRetail(product.wholesalePricePoisha, product.wholesalePrice, retailPoisha);
    setCart((prev) => {
      const existing = prev.find((l) => l.key === key);
      if (existing) {
        return prev.map((l) =>
          l.key === key
            ? {
                ...l,
                quantity: +(l.quantity + (quantityOverride ?? (l.sellByWeight ? 0.25 : 1))).toFixed(
                  3,
                ),
              }
            : l,
        );
      }
      return [
        ...prev,
        {
          key,
          productId: product.productId,
          variantId,
          name: variant ? `${product.name} (${variant.name})` : product.name,
          unitShortCode: product.unitShortCode,
          retailPoisha,
          wholesalePoisha,
          imageUrl: product.imageUrl ?? product.images?.[0] ?? null,
          stockQuantity:
            (variant as { stockQuantity?: number | null } | undefined)?.stockQuantity ??
            product.stockQuantity,
          trackStock: product.trackStock,
          quantity: quantityOverride ?? 1,
          discountPercent: '',
          sellByWeight: product.sellByWeight,
          displayUnit: product.displayUnitCode ?? undefined,
          baseUnit: product.baseUnitCode ?? undefined,
          trackSerial: product.trackSerial,
          serialNos: '',
          nearestExpiry: product.nearestExpiry,
          nearestBatchNo: product.nearestBatchNo,
          genericName: product.genericName,
        },
      ];
    });
    setSearch('');
    searchRef.current?.focus();
  }

  function onSearchKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlight((h) => Math.min(h + 1, Math.max(items.length - 1, 0)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlight((h) => Math.max(h - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      // Barcode scanners send the code + Enter: exact match wins.
      const scale = parseScaleBarcode(search.trim());
      if (scale) {
        handleScan(search.trim());
        return;
      }
      const exact = items.find((i) => i.exactMatch);
      const chosen = exact ?? items[highlight] ?? items[0];
      if (chosen) addToCart(chosen);
    } else if (e.key === 'Escape' && !search && cart.length > 0) {
      if (window.confirm('Clear the whole cart?')) clearCart();
    }
  }

  /** Camera scan: search the code, auto-add exact match when results land. */
  function handleScan(code: string) {
    setShowScanner(false);
    setError(null);
    const scale = parseScaleBarcode(code);
    if (scale) {
      setSearch(scale.itemCode);
      setDebouncedSearch(scale.itemCode);
      setPendingScaleGrams(scale.weightGrams);
      setPendingScan(scale.itemCode);
      return;
    }
    setSearch(code);
    setDebouncedSearch(code);
    setPendingScan(code);
  }

  /** Voice: "দুইটা আইফোন যোগ করো" / "add two iphone" / plain product name. */
  function handleVoiceTranscript(transcript: string) {
    const command = parseVoiceCommand(transcript);
    setError(null);
    if (command.action === 'clear') {
      if (cart.length > 0 && window.confirm(t('voice.clearConfirm'))) clearCart();
      return;
    }
    if (!command.query) {
      setNotice(t('voice.noMatch').replace('{query}', transcript));
      return;
    }
    setNotice(t('voice.heard').replace('{text}', transcript));
    setSearch(command.query);
    setDebouncedSearch(command.query);
    // Plain spoken name only fills/highlights search; explicit add auto-adds
    // the best match once results for the spoken query land.
    setPendingVoice(
      command.action === 'add'
        ? { query: command.query, quantity: command.quantity, unit: command.unit }
        : null,
    );
  }

  useEffect(() => {
    if (!pendingVoice) return;
    const settled =
      debouncedSearch === pendingVoice.query &&
      !results.isFetching &&
      (offlineMode ? Boolean(snapshot) : Boolean(results.data));
    if (!settled) return;
    const ranked = rankVoiceMatches(
      pendingVoice.query,
      items.map((item) => ({
        ...item,
        brand: item.category?.name ?? null,
      })),
    );
    const best = ranked[0];
    setPendingVoice(null);
    if (!best) {
      setNotice(t('voice.noMatch').replace('{query}', pendingVoice.query));
      return;
    }
    if (!best.confident && items.length > 1) {
      const idx = items.findIndex((i) => i.productId === best.item.productId);
      if (idx >= 0) setHighlight(idx);
      setNotice(t('voice.pickMatch').replace('{query}', pendingVoice.query));
      return;
    }
    const product = items.find((i) => i.productId === best.item.productId) ?? best.item;
    let quantity: number | undefined;
    if (product.sellByWeight) {
      quantity =
        pendingVoice.unit === 'g'
          ? pendingVoice.quantity / 1000
          : pendingVoice.unit === 'kg'
            ? pendingVoice.quantity
            : undefined; // spoken pieces for a weight product: ask weight
    } else {
      quantity =
        pendingVoice.unit === 'g' || pendingVoice.unit === 'kg' ? 1 : pendingVoice.quantity;
    }
    addToCart(product, undefined, quantity);
    setNotice(
      t('voice.added')
        .replace('{name}', product.name)
        .replace('{qty}', String(quantity ?? pendingVoice.quantity)),
    );
    // addToCart is recreated each render; deps below cover the state it reads.
  }, [
    pendingVoice,
    items,
    debouncedSearch,
    results.isFetching,
    results.data,
    offlineMode,
    snapshot,
  ]);

  useEffect(() => {
    if (!pendingScan) return;
    const exact =
      items.find((i) => i.exactMatch) ??
      items.find((i) => i.barcode === pendingScan || i.sku === pendingScan) ??
      items.find((i) => i.variants.some((v) => v.barcode === pendingScan || v.sku === pendingScan));
    if (exact) {
      const variant = exact.variants.find(
        (v) => v.barcode === pendingScan || v.sku === pendingScan,
      );
      setPendingScan(null);
      addToCart(
        exact,
        variant?.variantId,
        pendingScaleGrams ? pendingScaleGrams / 1000 : undefined,
      );
      setPendingScaleGrams(null);
      return;
    }
    const settled =
      debouncedSearch === pendingScan &&
      !results.isFetching &&
      (offlineMode ? Boolean(snapshot) : Boolean(results.data));
    if (settled) {
      setPendingScan(null);
      if (items.length === 1 && items[0]) {
        addToCart(items[0], undefined, pendingScaleGrams ? pendingScaleGrams / 1000 : undefined);
        setPendingScaleGrams(null);
      } else {
        setError(
          `No product found for barcode ${pendingScan}. Check the code, or add the product with this barcode/SKU first.`,
        );
      }
    }
    // addToCart is recreated each render; deps below cover the state it reads.
  }, [
    pendingScan,
    items,
    debouncedSearch,
    results.isFetching,
    results.data,
    offlineMode,
    snapshot,
  ]);

  function clearCart() {
    setCart([]);
    setPriceType('RETAIL');
    setInvoiceDiscount('');
    setLoyaltyInput('');
    setCouponInput('');
    setAppliedCoupon(null);
    setCouponError(null);
    setPayments({ CASH: '' });
    setExchanges([]);
    setGiftCards([]);
    setWalletAmount('');
    setHomeDelivery(false);
    setDeliveryCharge('');
    setDeliveryAddress('');
    setDeliveryArea('');
    setDeliveryPhone('');
    setDeliveryRiderId('');
    setDeliveryTimeSlot('');
    setEmiOn(false);
    setEmiBankName('');
    setEmiTenure(12);
    setEmiAmount('');
    setEmiCardRef('');
    setReferences({});
    setCustomer(null);
    setCustomerSearch('');
    setError(null);
    idempotencyRef.current = null;
    searchRef.current?.focus();
  }

  async function applyCoupon() {
    const code = couponInput.trim();
    if (!code) return;
    setCouponError(null);
    setCouponApplying(true);
    try {
      const result = await api.validateCoupon(code, totals.subtotal / 100);
      setAppliedCoupon(result);
      setCouponInput(result.code);
    } catch (err) {
      setAppliedCoupon(null);
      setCouponError(err instanceof Error ? err.message : 'Coupon could not be verified');
    } finally {
      setCouponApplying(false);
    }
  }

  function removeCoupon() {
    setAppliedCoupon(null);
    setCouponInput('');
    setCouponError(null);
  }

  const createCustomer = useMutation({
    mutationFn: () =>
      api.createCustomer({
        name: newCustomerName.trim(),
        phone: newCustomerPhone.trim() || undefined,
      }),
    onSuccess: (created) => {
      setCustomer(created);
      setShowNewCustomer(false);
      setNewCustomerName('');
      setNewCustomerPhone('');
      queryClient.invalidateQueries({ queryKey: ['customers'] });
    },
    onError: (err: Error) => setError(err.message),
  });

  /** Exact create-sale payload; identical online, offline-queued, or synced. */
  function buildSalePayload(): OfflineSalePayload {
    if (!idempotencyRef.current) idempotencyRef.current = newUuid();
    const paymentEntries = METHODS.filter((m) => toPoisha(payments[m.key] ?? '') > 0).map((m) => ({
      method: m.key as string,
      amount: toPoisha(payments[m.key] ?? '') / 100,
      reference: references[m.key]?.trim() || undefined,
    }));
    for (const g of giftCards) {
      if (toPoisha(g.amount) > 0 && g.code.trim()) {
        paymentEntries.push({
          method: 'GIFT_CARD',
          amount: toPoisha(g.amount) / 100,
          reference: undefined,
          giftCardCode: g.code.trim().toUpperCase(),
        } as (typeof paymentEntries)[number] & { giftCardCode: string });
      }
    }
    if (customer && toPoisha(walletAmount) > 0) {
      paymentEntries.push({
        method: 'WALLET',
        amount: toPoisha(walletAmount) / 100,
        reference: undefined,
      });
    }
    if (totals.due > 0) {
      paymentEntries.push({ method: 'CREDIT', amount: totals.due / 100, reference: undefined });
    }
    return {
      branchId,
      customerId: customer?.id,
      salespersonEmployeeId:
        salespersonChoice === ''
          ? undefined
          : salespersonChoice === 'none'
            ? null
            : salespersonChoice,
      items: cart.map((l) => ({
        productId: l.productId,
        variantId: l.variantId,
        ...(l.sellByWeight
          ? { quantityDecimal: l.quantity, displayUnit: l.displayUnit }
          : { quantity: l.quantity }),
        ...(l.trackSerial
          ? {
              serialNos: (l.serialNos ?? '')
                .split(/[\n,]+/)
                .map((x) => x.trim())
                .filter(Boolean),
            }
          : {}),
        discountPercent: Number(l.discountPercent) || undefined,
        priceType,
      })),
      invoiceDiscountAmount:
        toPoisha(invoiceDiscount) > 0 ? toPoisha(invoiceDiscount) / 100 : undefined,
      loyaltyPointsToRedeem: totals.loyaltyPoints > 0 ? totals.loyaltyPoints : undefined,
      couponCode: appliedCoupon && totals.couponValid ? appliedCoupon.code : undefined,
      exchanges:
        exchanges.length > 0
          ? exchanges.map((e) => ({
              name: e.name.trim(),
              brand: e.brand.trim() || undefined,
              model: e.model.trim() || undefined,
              imeiSerial: e.imeiSerial.trim() || undefined,
              condition: e.condition.trim() || undefined,
              exchangeValue: toPoisha(e.value) / 100,
              addToStock: e.addToStock,
              resalePrice: toPoisha(e.resalePrice) > 0 ? toPoisha(e.resalePrice) / 100 : undefined,
            }))
          : undefined,
      taxRatePercent: taxRate === '' ? undefined : Number(taxRate),
      delivery: homeDelivery
        ? {
            charge: toPoisha(deliveryCharge) / 100,
            customerName: customer?.name,
            customerPhone: deliveryPhone.trim() || customer?.phone || undefined,
            address: deliveryAddress.trim(),
            area: deliveryArea.trim() || undefined,
            riderEmployeeId: deliveryRiderId || undefined,
            timeSlot: deliveryTimeSlot.trim() || undefined,
          }
        : undefined,
      emi:
        emiOn && emiBankName && toPoisha(emiAmount) > 0
          ? {
              bankName: emiBankName,
              tenureMonths: emiTenure,
              amount: toPoisha(emiAmount) / 100,
              cardReference: emiCardRef.trim() || undefined,
            }
          : undefined,
      payments: paymentEntries,
      idempotencyKey: idempotencyRef.current,
    };
  }

  /**
   * Offline serial rule (kept simple, documented in the UI): serial-tracked
   * lines may only be queued when exactly one serial per unit is entered.
   * Batch/expiry FEFO is applied by the server at sync time.
   */
  function serialProblem(): string | null {
    for (const line of cart) {
      if (!line.trackSerial) continue;
      const serials = (line.serialNos ?? '')
        .split(/[\n,]+/)
        .map((x) => x.trim())
        .filter(Boolean);
      if (serials.length !== Math.floor(line.quantity)) {
        return `${line.name}: enter exactly ${Math.floor(line.quantity)} serial/IMEI number(s) before completing offline (got ${serials.length}).`;
      }
    }
    return null;
  }

  async function enqueueOffline(payload: OfflineSalePayload, reason: string) {
    if (!tenantId || !userId) {
      setError('Session not loaded yet — cannot queue offline sale safely.');
      return;
    }
    const problem = serialProblem();
    if (problem) {
      setError(problem);
      return;
    }
    setCompletingOffline(true);
    try {
      const deviceId = await getDeviceId();
      const itemSummary = `${cart.length} item(s): ${cart
        .map((l) => `${l.name} x${l.quantity}`)
        .join(', ')}`.slice(0, 160);
      const receiptData: ProvisionalReceiptData = {
        localRef: payload.idempotencyKey.slice(0, 8),
        createdAt: new Date().toISOString(),
        customerName: customer?.name ?? null,
        lines: cart.map((l) => {
          const gross = Math.round(unitPrice(l) * l.quantity);
          return {
            name: l.name,
            quantity: l.quantity,
            unitLabel: l.sellByWeight ? (l.displayUnit ?? 'kg') : l.unitShortCode,
            lineTotalPoisha: gross - pct(gross, Number(l.discountPercent) || 0),
          };
        }),
        totalPoisha: totals.total,
        exchangeLines: exchanges.map((e) => ({
          name: e.name.trim(),
          valuePoisha: toPoisha(e.value),
        })),
        paidPoisha: totals.paid,
        duePoisha: totals.due,
        changePoisha: totals.change,
      };
      await enqueueSale({
        tenantId,
        branchId,
        userId,
        deviceId,
        payload,
        totalPoisha: totals.total,
        itemSummary,
      });
      await registerBackgroundSync();
      notifyOutboxChanged();
      setProvisional(receiptData);
      clearCart();
      setNotice(
        `${reason} Sale saved on this device (ref ${receiptData.localRef}) and will sync automatically when internet returns. No invoice number yet — the server assigns it on sync.`,
      );
    } catch (err) {
      // Cart is NOT cleared on failure — the cashier loses nothing.
      setError(
        err instanceof Error
          ? `Could not save offline sale: ${err.message}. Cart kept — try again.`
          : 'Could not save offline sale. Cart kept — try again.',
      );
    } finally {
      setCompletingOffline(false);
    }
  }

  const checkout = useMutation({
    mutationFn: () => {
      const payload = buildSalePayload();
      lastPayloadRef.current = payload;
      return api.createSale(payload);
    },
    onSuccess: (sale) => {
      setReceipt(sale);
      clearCart();
      for (const key of [
        ['dashboard'],
        ['pos-products'],
        ['products'],
        ['inventory'],
        ['sales'],
        ['customers'],
        ['exchanges'],
        ['deliveries'],
        ['gift-cards'],
        ['emi-plans'],
        ['emi-summary'],
        ['customer-wallet'],
        ['notifications'],
      ]) {
        queryClient.invalidateQueries({ queryKey: key });
      }
      void refreshSnapshot();
    },
    onError: (err: Error) => {
      // Network failure (fetch TypeError) or gateway 502/503/504: the sale
      // may or may not have landed. Queue it with the SAME idempotency key
      // — sync returns DUPLICATE if it did — instead of losing the cart.
      const networkFailure = !(err instanceof ApiError) || [502, 503, 504].includes(err.status);
      if (networkFailure && lastPayloadRef.current) {
        void enqueueOffline(lastPayloadRef.current, 'Connection lost during checkout.');
        return;
      }
      // Keep the same idempotency key on failure: a retry can never double-post.
      setError(err.message);
    },
  });

  function completeSale() {
    setError(null);
    setNotice(null);
    if (totals.exchangeOverTotal) {
      setError(t('pos.exchangeOverTotal'));
      return;
    }
    if (totals.exchangeIncomplete) {
      setError(t('pos.exchangeIncomplete'));
      return;
    }
    if (totals.giftIncomplete || totals.giftExceedsBalance) {
      setError(t('pos.giftCardIncomplete'));
      return;
    }
    if (totals.walletExceedsBalance) {
      setError(t('pos.walletExceeds'));
      return;
    }
    if (
      (giftCards.length > 0 || (customer && toPoisha(walletAmount) > 0)) &&
      (offlineMode || !navigator.onLine)
    ) {
      // Stored-value balances are verified + locked server-side.
      setError(t('pos.storedValueOffline'));
      return;
    }
    if (totals.emiIncomplete) {
      setError(t('pos.emiIncomplete'));
      return;
    }
    if (totals.emiBelowMin) {
      setError(t('pos.emiBelowMin'));
      return;
    }
    if (totals.emiNeedsCustomer) {
      setError(t('pos.emiCustomerRequired'));
      return;
    }
    if (emiOn && (offlineMode || !navigator.onLine)) {
      // EMI terms are verified from Settings server-side.
      setError(t('pos.emiOffline'));
      return;
    }
    if (homeDelivery && !deliveryAddress.trim()) {
      setError(t('pos.deliveryAddressRequired'));
      return;
    }
    if (homeDelivery && (offlineMode || !navigator.onLine)) {
      setError(t('pos.deliveryOffline'));
      return;
    }
    if (exchanges.length > 0 && (offlineMode || !navigator.onLine)) {
      // Exchange stock-in is verified server-side; don't queue it offline.
      // (A sale that loses connection mid-checkout still queues with its
      // exchange rows and the server applies them at sync.)
      setError(t('pos.exchangeOffline'));
      return;
    }
    if (offlineMode || !navigator.onLine) {
      void enqueueOffline(buildSalePayload(), 'You are offline.');
      return;
    }
    checkout.mutate();
  }
  const completeSaleRef = useRef(completeSale);
  completeSaleRef.current = completeSale;

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key === 'Enter' && cart.length > 0 && !checkout.isPending) {
        e.preventDefault();
        completeSaleRef.current();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [cart.length, checkout]);

  useEffect(() => {
    searchRef.current?.focus();
  }, [ready, branchId]);

  const branchName = branches.find((b) => b.id === branchId)?.name;

  return (
    <AppShell>
      <div className="space-y-4">
        <OfferBanner />
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <ShoppingCart className="h-5 w-5" aria-hidden /> POS
          </h1>
          <span className="text-sm text-muted-foreground">
            Branch: <strong className="text-foreground">{branchName ?? '—'}</strong>
            {!shellBranchId && branches.length > 1
              ? ' (select a branch in the top bar to change)'
              : ''}
          </span>
          <span className="ml-auto hidden text-xs text-muted-foreground md:block">
            Scan/type + Enter to add · ↑↓ select · Ctrl+Enter complete sale · Esc clear cart
          </span>
        </div>

        {error ? (
          <p
            role="alert"
            className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {error}
          </p>
        ) : null}
        {notice ? (
          <p
            role="status"
            className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
          >
            {notice}
          </p>
        ) : null}

        {/* Phase 14: connectivity + offline catalog status */}
        <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-card px-3 py-2 text-sm">
          <span
            className={`flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-semibold ${
              offlineMode
                ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200'
                : 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200'
            }`}
          >
            {offlineMode ? (
              <WifiOff className="h-3.5 w-3.5" aria-hidden />
            ) : (
              <Wifi className="h-3.5 w-3.5" aria-hidden />
            )}
            {offlineMode ? 'Offline mode — sales queue on this device' : 'Online'}
          </span>
          <span className="text-xs text-muted-foreground">
            {snapshot
              ? `Offline catalog: ${snapshot.data.products.length} products, ${snapshot.data.customers.length} customers · cached ${snapshotAgeLabel(snapshot.cachedAt)} (${new Date(snapshot.cachedAt).toLocaleString('en-GB', { timeZone: 'Asia/Dhaka' })})`
              : 'Offline catalog: not cached yet — connect once to download it for offline use.'}
          </span>
          {snapshot && Date.now() - snapshot.cachedAt > 4 * 60 * 60 * 1000 ? (
            <span className="text-xs font-semibold text-amber-700 dark:text-amber-300">
              Stale catalog — prices/stock may have changed since it was cached.
            </span>
          ) : null}
          {snapshotMsg ? (
            <span className="text-xs text-muted-foreground">{snapshotMsg}</span>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="ml-auto"
            disabled={!online || cachedSession}
            title={
              cachedSession
                ? 'Available after your session is revalidated'
                : online
                  ? 'Re-download products/customers for offline use'
                  : 'Needs internet'
            }
            onClick={() => void refreshSnapshot()}
          >
            Refresh offline catalog
          </Button>
          {offlineMode ? (
            <p className="w-full text-xs text-muted-foreground">
              Serial/IMEI items: enter exactly one serial per unit or the sale cannot be queued.
              Batch/expiry (FEFO) is applied by the server when the sale syncs — check the expiry
              date on the shelf before selling.
            </p>
          ) : null}
        </div>

        <div className="grid min-w-0 gap-4 xl:grid-cols-[1.2fr_1fr]">
          {/* ------------------------------------------------ search + cart */}
          <section className="min-w-0 space-y-3 rounded-xl border bg-card p-4">
            <div className="flex flex-wrap items-center gap-3">
              <div
                className="flex rounded-lg border p-0.5"
                role="group"
                aria-label="Price type for this sale"
              >
                {(['RETAIL', 'WHOLESALE'] as const).map((type) => (
                  <button
                    key={type}
                    type="button"
                    aria-pressed={priceType === type}
                    onClick={() => {
                      setPriceType(type);
                      searchRef.current?.focus();
                    }}
                    className={`rounded-md px-4 py-1.5 text-sm font-medium transition-colors ${
                      priceType === type
                        ? 'bg-primary text-primary-foreground'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {type === 'RETAIL' ? t('pos.retail') : t('pos.wholesale')}
                  </button>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                {priceType === 'WHOLESALE' ? t('pos.wholesaleNote') : t('pos.retailNote')}
                {customer?.priceTier === 'WHOLESALE' ? ` · ${t('pos.wholesaleCustomer')}` : ''}
              </p>
            </div>
            <div className="flex gap-2">
              <div className="relative min-w-0 flex-1">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden
                />
                <Input
                  ref={searchRef}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={onSearchKeyDown}
                  placeholder={t('pos.searchPh')}
                  className="h-11 pl-9 text-base"
                  aria-label="Product search or barcode"
                />
              </div>
              <VoiceSearchButton onTranscript={handleVoiceTranscript} className="shrink-0" />
              <Button
                type="button"
                variant="outline"
                className="h-11 shrink-0"
                onClick={() => setShowScanner(true)}
                aria-label="Scan barcode with camera"
              >
                <Camera className="mr-1 h-4 w-4" aria-hidden /> Scan
              </Button>
            </div>
            {pendingScan ? (
              <p className="text-sm text-muted-foreground">Looking up barcode {pendingScan}…</p>
            ) : null}
            {results.isLoading && !offlineMode ? (
              <p className="text-sm text-muted-foreground">Loading products…</p>
            ) : offlineMode && !snapshot ? (
              <p className="text-sm text-destructive">
                Offline and no cached catalog on this device yet. Connect to the internet once so
                products/customers download, then offline POS will work.{' '}
                <button type="button" className="underline" onClick={() => results.refetch()}>
                  Retry
                </button>
              </p>
            ) : items.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {offlineMode
                  ? 'No cached products match this search.'
                  : 'No products match. Add products from Products & stock first.'}
              </p>
            ) : (
              <ul
                className="max-h-64 divide-y overflow-y-auto rounded-lg border"
                aria-label="Search results"
              >
                {items.map((product, idx) => (
                  <li key={product.productId} className={idx === highlight ? 'bg-accent' : ''}>
                    <button
                      type="button"
                      className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-accent"
                      onClick={() => addToCart(product)}
                      onMouseEnter={() => setHighlight(idx)}
                    >
                      {(product.imageUrl || product.images?.[0]) && (
                        <img
                          src={product.imageUrl ?? product.images?.[0]}
                          alt=""
                          className="h-10 w-10 shrink-0 rounded-md border object-cover"
                        />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{product.name}</span>
                        <span className="block text-xs text-muted-foreground">
                          {product.sku ?? product.barcode ?? ''} · {product.unitShortCode}
                          {product.genericName ? ` · ${product.genericName}` : ''}
                          {product.trackStock
                            ? ` · stock ${stockLabel({ stockQuantity: product.stockQuantity, sellByWeight: product.sellByWeight, displayUnit: product.displayUnitCode ?? undefined, baseUnit: product.baseUnitCode ?? undefined })}`
                            : ' · no stock tracking'}
                          {product.sellByWeight
                            ? ` · price per ${product.displayUnitCode ?? 'kg'}`
                            : ''}
                          {product.trackSerial ? ' · serial required' : ''}
                          {product.nearestExpiry
                            ? ` · nearest expiry ${product.nearestExpiry.slice(0, 10)}${product.nearestBatchNo ? ` (${product.nearestBatchNo})` : ''}`
                            : ''}
                        </span>
                      </span>
                      <span className="font-semibold">
                        {formatBDT(
                          priceType === 'WHOLESALE'
                            ? wholesaleOrRetail(
                                product.wholesalePricePoisha,
                                product.wholesalePrice,
                                product.salePricePoisha,
                              )
                            : product.salePricePoisha,
                        )}
                      </span>
                    </button>
                    {product.variants.length > 0 ? (
                      <div className="flex flex-wrap gap-1 px-3 pb-2">
                        {product.variants.map((v) => (
                          <button
                            key={v.variantId}
                            type="button"
                            className="rounded-full border px-2 py-0.5 text-xs hover:bg-accent"
                            onClick={() => addToCart(product, v.variantId)}
                          >
                            {v.name} ·{' '}
                            {formatBDT(
                              priceType === 'WHOLESALE'
                                ? wholesaleOrRetail(
                                    v.wholesalePricePoisha,
                                    v.wholesalePrice,
                                    v.salePricePoisha ?? Math.round(Number(v.salePrice) * 100),
                                  )
                                : (v.salePricePoisha ?? Math.round(Number(v.salePrice) * 100)),
                            )}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}

            {cart.length === 0 ? (
              <p className="rounded-lg border border-dashed px-3 py-8 text-center text-sm text-muted-foreground">
                Cart is empty — scan a barcode or press Enter on a search result.
              </p>
            ) : (
              <ul className="divide-y" aria-label="Cart">
                {cart.map((line) => {
                  const overStock =
                    line.trackStock &&
                    line.stockQuantity !== null &&
                    line.quantity * (line.sellByWeight ? baseFactor(line.displayUnit) : 1) >
                      line.stockQuantity;
                  const gross = Math.round(unitPrice(line) * line.quantity);
                  const lineTotal = gross - pct(gross, Number(line.discountPercent) || 0);
                  const expirySoon =
                    line.nearestExpiry &&
                    new Date(line.nearestExpiry).getTime() - Date.now() < 30 * 86_400_000;
                  return (
                    <li key={line.key} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                      {line.imageUrl && (
                        <img
                          src={line.imageUrl}
                          alt=""
                          className="h-9 w-9 shrink-0 rounded-md border object-cover"
                        />
                      )}
                      <span className="min-w-40 flex-1">
                        <span className="block font-medium">{line.name}</span>
                        <span
                          className={`block text-xs ${overStock ? 'font-semibold text-destructive' : 'text-muted-foreground'}`}
                        >
                          {formatBDT(unitPrice(line))} /{' '}
                          {line.sellByWeight ? (line.displayUnit ?? 'kg') : line.unitShortCode}
                          {priceType === 'WHOLESALE' ? ' · wholesale' : ''}
                          {line.trackStock ? ` · stock ${stockLabel(line)}` : ''}
                          {overStock ? ' · exceeds stock!' : ''}
                          {line.genericName ? ` · ${line.genericName}` : ''}
                          {line.nearestExpiry
                            ? ` · expiry ${line.nearestExpiry.slice(0, 10)}${expirySoon ? ' — expiring soon!' : ''}`
                            : ''}
                        </span>
                      </span>
                      <span className="flex items-center gap-1">
                        <Button
                          size="icon"
                          variant="outline"
                          className="h-8 w-8"
                          aria-label="Decrease quantity"
                          onClick={() =>
                            setCart((prev) =>
                              prev.map((l) =>
                                l.key === line.key
                                  ? {
                                      ...l,
                                      quantity: Math.max(
                                        line.sellByWeight ? 0.001 : 1,
                                        +(l.quantity - (line.sellByWeight ? 0.25 : 1)).toFixed(3),
                                      ),
                                    }
                                  : l,
                              ),
                            )
                          }
                        >
                          <Minus className="h-3.5 w-3.5" aria-hidden />
                        </Button>
                        <Input
                          value={line.quantity}
                          inputMode="decimal"
                          step={line.sellByWeight ? '0.001' : '1'}
                          aria-label={`Quantity for ${line.name}${line.sellByWeight ? ` in ${line.displayUnit ?? 'kg'}` : ''}`}
                          className="h-8 w-20 text-center"
                          onChange={(e) => {
                            const raw = Number(e.target.value);
                            const qty = line.sellByWeight
                              ? Math.max(0.001, Number.isFinite(raw) && raw > 0 ? raw : 0.001)
                              : Math.max(1, Math.floor(raw || 1));
                            setCart((prev) =>
                              prev.map((l) => (l.key === line.key ? { ...l, quantity: qty } : l)),
                            );
                          }}
                        />
                        <Button
                          size="icon"
                          variant="outline"
                          className="h-8 w-8"
                          aria-label="Increase quantity"
                          onClick={() =>
                            setCart((prev) =>
                              prev.map((l) =>
                                l.key === line.key
                                  ? {
                                      ...l,
                                      quantity: +(l.quantity + (l.sellByWeight ? 0.25 : 1)).toFixed(
                                        3,
                                      ),
                                    }
                                  : l,
                              ),
                            )
                          }
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden />
                        </Button>
                      </span>
                      <label className="flex items-center gap-1 text-xs text-muted-foreground">
                        Disc %
                        <Input
                          value={line.discountPercent}
                          inputMode="decimal"
                          aria-label={`Discount percent for ${line.name}`}
                          className="h-8 w-16"
                          placeholder="0"
                          onChange={(e) =>
                            setCart((prev) =>
                              prev.map((l) =>
                                l.key === line.key ? { ...l, discountPercent: e.target.value } : l,
                              ),
                            )
                          }
                        />
                      </label>
                      <span className="w-24 text-right font-semibold">{formatBDT(lineTotal)}</span>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-8 w-8"
                        aria-label={`Remove ${line.name}`}
                        onClick={() => setCart((prev) => prev.filter((l) => l.key !== line.key))}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </Button>
                      {line.trackSerial && (
                        <label className="flex w-full items-center gap-2 text-xs text-muted-foreground">
                          Serial / IMEI (one per unit, comma separated) *
                          <Input
                            value={line.serialNos ?? ''}
                            aria-label={`Serial numbers for ${line.name}`}
                            className="h-8 flex-1"
                            placeholder="356938035643809"
                            onChange={(e) =>
                              setCart((prev) =>
                                prev.map((l) =>
                                  l.key === line.key ? { ...l, serialNos: e.target.value } : l,
                                ),
                              )
                            }
                          />
                        </label>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* --------------------------------------------- customer + payment */}
          <section className="min-w-0 space-y-4 rounded-xl border bg-card p-4">
            <div className="space-y-2">
              <Label>{t('pos.customer')}</Label>
              {customer ? (
                <div className="flex items-center gap-2 rounded-lg border px-3 py-2 text-sm">
                  <span className="flex-1">
                    <strong>{customer.name}</strong>
                    {customer.priceTier === 'WHOLESALE' ? (
                      <span className="ml-1 rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                        {t('customers.wholesaleBadge')}
                      </span>
                    ) : null}
                    {customer.phone ? ` · ${customer.phone}` : ''} · balance{' '}
                    {taka(customer.currentBalance)}
                  </span>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-7 w-7"
                    aria-label="Clear customer"
                    onClick={() => setCustomer(null)}
                  >
                    <X className="h-4 w-4" aria-hidden />
                  </Button>
                </div>
              ) : (
                <>
                  <div className="flex gap-2">
                    <Input
                      value={customerSearch}
                      onChange={(e) => setCustomerSearch(e.target.value)}
                      placeholder="Search customer name / phone…"
                      aria-label="Customer search"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      disabled={offlineMode}
                      title={
                        offlineMode
                          ? 'New customers cannot be created offline — pick a cached customer or sell as walk-in'
                          : undefined
                      }
                      onClick={() => setShowNewCustomer((v) => !v)}
                    >
                      <UserPlus className="mr-1 h-4 w-4" aria-hidden /> New
                    </Button>
                  </div>
                  {offlineMode ? (
                    <p className="text-xs text-muted-foreground">
                      Offline: customers come from the cached catalog (balance/credit as of last
                      sync). Creating a new customer needs internet.
                    </p>
                  ) : null}
                  {customerItems.length > 0 ? (
                    <ul className="divide-y rounded-lg border text-sm">
                      {customerItems.map((c) => (
                        <li key={c.id}>
                          <button
                            type="button"
                            className="flex w-full justify-between px-3 py-2 text-left hover:bg-accent"
                            onClick={() => {
                              setCustomer(c);
                              setCustomerSearch('');
                            }}
                          >
                            <span>
                              {c.name} {c.phone ? `· ${c.phone}` : ''}
                            </span>
                            <span className="text-muted-foreground">
                              due {taka(c.currentBalance)}
                              {offlineMode && Number(c.creditLimit) > 0
                                ? ` · credit limit ${taka(c.creditLimit)}`
                                : ''}
                              {c.priceTier === 'WHOLESALE'
                                ? ` · ${t('customers.wholesaleBadge')}`
                                : ''}
                              {c.group && c.group.discountPercent > 0
                                ? ` · group -${c.group.discountPercent}%`
                                : ''}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {showNewCustomer ? (
                    <div className="flex flex-wrap gap-2">
                      <Input
                        value={newCustomerName}
                        onChange={(e) => setNewCustomerName(e.target.value)}
                        placeholder="Customer name"
                        className="min-w-40 flex-1"
                        aria-label="New customer name"
                      />
                      <Input
                        value={newCustomerPhone}
                        onChange={(e) => setNewCustomerPhone(e.target.value)}
                        placeholder="Phone"
                        className="w-36"
                        aria-label="New customer phone"
                      />
                      <Button
                        type="button"
                        disabled={!newCustomerName.trim() || createCustomer.isPending}
                        onClick={() => createCustomer.mutate()}
                      >
                        {t('pos.addCustomer')}
                      </Button>
                    </div>
                  ) : null}
                </>
              )}
            </div>

            <div className="space-y-1">
              <Label htmlFor="salesperson">{t('pos.salesperson')}</Label>
              <select
                id="salesperson"
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                value={salespersonChoice}
                onChange={(e) => setSalespersonChoice(e.target.value)}
              >
                <option value="">{t('pos.salespersonAuto')}</option>
                <option value="none">{t('pos.salespersonNone')}</option>
                {(salespeople.data?.items ?? []).map((sp) => (
                  <option key={sp.id} value={sp.id}>
                    {sp.name}
                    {sp.designation ? ` · ${sp.designation}` : ''}
                  </option>
                ))}
                {salespersonChoice &&
                salespersonChoice !== 'none' &&
                !(salespeople.data?.items ?? []).some((sp) => sp.id === salespersonChoice) ? (
                  <option value={salespersonChoice}>{salespersonChoice}</option>
                ) : null}
              </select>
              {offlineMode ? (
                <p className="text-xs text-muted-foreground">{t('pos.salespersonOffline')}</p>
              ) : null}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label htmlFor="invoice-discount">{t('pos.invoiceDiscount')}</Label>
                <Input
                  id="invoice-discount"
                  value={invoiceDiscount}
                  inputMode="decimal"
                  placeholder="0"
                  onChange={(e) => setInvoiceDiscount(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="loyalty-redeem">
                  {t('pos.loyalty')}
                  {customer ? ` (balance ${formatPoints(customer.loyaltyPoints ?? 0)})` : ''}
                </Label>
                <Input
                  id="loyalty-redeem"
                  value={loyaltyInput}
                  inputMode="decimal"
                  placeholder={customer ? 'Points to redeem' : 'Select customer first'}
                  disabled={!customer}
                  onChange={(e) => setLoyaltyInput(e.target.value.replace(/[^\d.]/g, ''))}
                />
                {totals.loyaltyDiscount > 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {formatPoints(totals.loyaltyPoints)} points = -
                    {formatBDT(totals.loyaltyDiscount)}
                  </p>
                ) : null}
              </div>
              <div className="space-y-1">
                <Label htmlFor="tax-rate">{t('pos.vat')}</Label>
                <Input
                  id="tax-rate"
                  value={taxRate}
                  inputMode="decimal"
                  placeholder="0"
                  onChange={(e) => setTaxRate(e.target.value)}
                />
              </div>
            </div>

            <div className="space-y-1">
              <Label htmlFor="coupon-code">{t('pos.coupon')}</Label>
              <div className="flex gap-2">
                <Input
                  id="coupon-code"
                  value={couponInput}
                  placeholder={t('pos.couponPh')}
                  disabled={offlineMode || Boolean(appliedCoupon)}
                  onChange={(e) => setCouponInput(e.target.value.toUpperCase())}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void applyCoupon();
                    }
                  }}
                  className="uppercase"
                />
                {appliedCoupon ? (
                  <Button type="button" variant="outline" onClick={removeCoupon}>
                    {t('pos.couponRemove')}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={
                      offlineMode || couponApplying || !couponInput.trim() || cart.length === 0
                    }
                    onClick={() => void applyCoupon()}
                  >
                    {t('pos.couponApply')}
                  </Button>
                )}
              </div>
              {offlineMode ? (
                <p className="text-xs text-muted-foreground">{t('pos.couponOffline')}</p>
              ) : null}
              {appliedCoupon && totals.couponValid ? (
                <p className="text-xs text-muted-foreground">
                  {t('pos.couponApplied')}: {appliedCoupon.code} = -
                  {formatBDT(totals.couponDiscount)}
                </p>
              ) : null}
              {appliedCoupon && !totals.couponValid ? (
                <p className="text-xs text-destructive">{t('pos.couponInvalidNow')}</p>
              ) : null}
              {couponError ? <p className="text-xs text-destructive">{couponError}</p> : null}
            </div>

            <div className="space-y-2 rounded-lg border border-dashed p-3">
              <div className="flex flex-wrap items-center gap-2">
                <Label>{t('pos.exchange')}</Label>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="ml-auto"
                  disabled={offlineMode || exchanges.length >= 10}
                  title={offlineMode ? t('pos.exchangeOffline') : undefined}
                  onClick={() =>
                    setExchanges((prev) => [
                      ...prev,
                      {
                        name: '',
                        brand: '',
                        model: '',
                        imeiSerial: '',
                        condition: '',
                        value: '',
                        resalePrice: '',
                        addToStock: true,
                      },
                    ])
                  }
                >
                  <Plus className="mr-1 h-4 w-4" aria-hidden /> {t('pos.exchangeAdd')}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">{t('pos.exchangeHint')}</p>
              {offlineMode && exchanges.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t('pos.exchangeOffline')}</p>
              ) : null}
              {exchanges.map((e, idx) => {
                const set = (patch: Partial<typeof e>) =>
                  setExchanges((prev) =>
                    prev.map((row, i) => (i === idx ? { ...row, ...patch } : row)),
                  );
                return (
                  <div key={idx} className="space-y-2 rounded-md border bg-background p-2">
                    <div className="flex gap-2">
                      <Input
                        value={e.name}
                        placeholder={t('pos.exchangeName')}
                        aria-label={t('pos.exchangeName')}
                        className="min-w-0 flex-1"
                        onChange={(ev) => set({ name: ev.target.value })}
                      />
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="h-9 w-9 shrink-0"
                        aria-label={t('pos.exchangeRemove')}
                        onClick={() => setExchanges((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </Button>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <Input
                        value={e.brand}
                        placeholder={t('pos.exchangeBrand')}
                        aria-label={t('pos.exchangeBrand')}
                        onChange={(ev) => set({ brand: ev.target.value })}
                      />
                      <Input
                        value={e.model}
                        placeholder={t('pos.exchangeModel')}
                        aria-label={t('pos.exchangeModel')}
                        onChange={(ev) => set({ model: ev.target.value })}
                      />
                      <Input
                        value={e.imeiSerial}
                        placeholder={t('pos.exchangeImei')}
                        aria-label={t('pos.exchangeImei')}
                        onChange={(ev) => set({ imeiSerial: ev.target.value })}
                      />
                      <Input
                        value={e.condition}
                        placeholder={t('pos.exchangeCondition')}
                        aria-label={t('pos.exchangeCondition')}
                        onChange={(ev) => set({ condition: ev.target.value })}
                      />
                      <Input
                        value={e.value}
                        inputMode="decimal"
                        placeholder={t('pos.exchangeValue')}
                        aria-label={t('pos.exchangeValue')}
                        onChange={(ev) => set({ value: ev.target.value })}
                      />
                      <Input
                        value={e.resalePrice}
                        inputMode="decimal"
                        placeholder={t('pos.exchangeResale')}
                        aria-label={t('pos.exchangeResale')}
                        disabled={!e.addToStock}
                        onChange={(ev) => set({ resalePrice: ev.target.value })}
                      />
                    </div>
                    <label className="flex min-h-10 items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={e.addToStock}
                        className="h-4 w-4"
                        onChange={(ev) => set({ addToStock: ev.target.checked })}
                      />
                      {t('pos.exchangeAddToStock')}
                    </label>
                  </div>
                );
              })}
              {totals.exchangeOverTotal ? (
                <p className="text-xs font-semibold text-destructive">
                  {t('pos.exchangeOverTotal')}
                </p>
              ) : null}
              {totals.exchangeIncomplete ? (
                <p className="text-xs text-destructive">{t('pos.exchangeIncomplete')}</p>
              ) : null}
            </div>

            <div className="space-y-2 rounded-lg border border-dashed p-3">
              <div className="flex flex-wrap items-center gap-2">
                <Label>{t('pos.giftCard')}</Label>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="ml-auto"
                  disabled={offlineMode || giftCards.length >= 10}
                  title={offlineMode ? t('pos.storedValueOffline') : undefined}
                  onClick={() =>
                    setGiftCards((prev) => [
                      ...prev,
                      { code: '', amount: '', balance: null, checking: false },
                    ])
                  }
                >
                  <Plus className="mr-1 h-4 w-4" aria-hidden /> {t('pos.giftCardAdd')}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">{t('pos.giftCardHint')}</p>
              {offlineMode && giftCards.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t('pos.storedValueOffline')}</p>
              ) : null}
              {giftCards.map((g, idx) => {
                const set = (patch: Partial<typeof g>) =>
                  setGiftCards((prev) =>
                    prev.map((row, i) => (i === idx ? { ...row, ...patch } : row)),
                  );
                return (
                  <div key={idx} className="space-y-2 rounded-md border bg-background p-2">
                    <div className="flex gap-2">
                      <Input
                        value={g.code}
                        placeholder={t('pos.giftCardCode')}
                        aria-label={t('pos.giftCardCode')}
                        className="min-w-0 flex-1 uppercase"
                        onChange={(ev) =>
                          set({ code: ev.target.value.toUpperCase(), balance: null })
                        }
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="min-h-10 shrink-0"
                        disabled={!g.code.trim() || g.checking || offlineMode}
                        onClick={async () => {
                          set({ checking: true });
                          try {
                            const result = await api.lookupGiftCard(g.code.trim());
                            set({
                              checking: false,
                              balance: Number(result.balance),
                              amount:
                                g.amount ||
                                String(
                                  Math.min(
                                    Number(result.balance),
                                    Math.max(
                                      0,
                                      (totals.total - totals.exchangeTotal - totals.storedTotal) /
                                        100,
                                    ),
                                  ),
                                ),
                            });
                            if (result.status !== 'ACTIVE') {
                              setError(`${result.codeMasked}: ${result.status.toLowerCase()}`);
                            }
                          } catch (err) {
                            set({ checking: false });
                            setError(
                              err instanceof Error ? err.message : t('pos.giftCardIncomplete'),
                            );
                          }
                        }}
                      >
                        {t('pos.giftCardCheck')}
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="h-10 w-10 shrink-0"
                        aria-label={t('pos.giftCardRemove')}
                        onClick={() => setGiftCards((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </Button>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        value={g.amount}
                        inputMode="decimal"
                        placeholder={t('pos.giftCardAmount')}
                        aria-label={t('pos.giftCardAmount')}
                        className="w-36"
                        onChange={(ev) => set({ amount: ev.target.value })}
                      />
                      {g.balance != null ? (
                        <span className="text-xs text-muted-foreground">
                          {t('pos.giftCardBalance')}: {formatBDT(Math.round(g.balance * 100))}
                        </span>
                      ) : null}
                    </div>
                  </div>
                );
              })}
              {totals.giftIncomplete ? (
                <p className="text-xs text-destructive">{t('pos.giftCardIncomplete')}</p>
              ) : null}
              {totals.giftExceedsBalance ? (
                <p className="text-xs font-semibold text-destructive">{t('pos.giftCardExceeds')}</p>
              ) : null}
              {customer ? (
                <div className="flex flex-wrap items-center gap-2 border-t pt-2">
                  <span className="text-sm">
                    {t('pos.wallet')}
                    <span className="block text-xs text-muted-foreground">
                      {t('pos.walletBalance')}:{' '}
                      {formatBDT(Math.round(Number(customer.walletBalance ?? 0) * 100))}
                    </span>
                  </span>
                  <Input
                    value={walletAmount}
                    inputMode="decimal"
                    placeholder="0"
                    aria-label={t('pos.walletAmount')}
                    className="w-32"
                    disabled={offlineMode || Number(customer.walletBalance ?? 0) <= 0}
                    onChange={(ev) => setWalletAmount(ev.target.value)}
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="min-h-10"
                    disabled={offlineMode || Number(customer.walletBalance ?? 0) <= 0}
                    onClick={() =>
                      setWalletAmount(
                        String(
                          Math.min(
                            Number(customer.walletBalance ?? 0),
                            Math.max(
                              0,
                              (totals.total - totals.exchangeTotal - totals.storedTotal) / 100 +
                                toPoisha(walletAmount) / 100,
                            ),
                          ),
                        ),
                      )
                    }
                  >
                    {t('pos.walletUseAll')}
                  </Button>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">{t('pos.walletSelectCustomer')}</p>
              )}
              {totals.walletExceedsBalance ? (
                <p className="text-xs font-semibold text-destructive">{t('pos.walletExceeds')}</p>
              ) : null}
            </div>

            <div className="space-y-2 rounded-lg border p-3">
              <label className="flex min-h-10 items-center gap-2 text-sm font-medium">
                <input
                  type="checkbox"
                  className="h-4 w-4"
                  checked={homeDelivery}
                  onChange={(e) => {
                    setHomeDelivery(e.target.checked);
                    if (e.target.checked && customer?.address && !deliveryAddress) {
                      setDeliveryAddress(customer.address);
                    }
                    if (e.target.checked && customer?.phone && !deliveryPhone) {
                      setDeliveryPhone(customer.phone);
                    }
                  }}
                />
                {t('pos.homeDelivery')}
              </label>
              {homeDelivery ? (
                <div className="grid gap-2 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label>{t('pos.deliveryCharge')}</Label>
                    <Input
                      type="number"
                      min="0"
                      value={deliveryCharge}
                      onChange={(e) => setDeliveryCharge(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>{t('pos.deliveryPhone')}</Label>
                    <Input
                      value={deliveryPhone}
                      onChange={(e) => setDeliveryPhone(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1 sm:col-span-2">
                    <Label>{t('pos.deliveryAddress')}</Label>
                    <Input
                      value={deliveryAddress}
                      onChange={(e) => setDeliveryAddress(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>{t('pos.deliveryArea')}</Label>
                    <Input value={deliveryArea} onChange={(e) => setDeliveryArea(e.target.value)} />
                  </div>
                  <div className="space-y-1">
                    <Label>{t('pos.deliveryTimeSlot')}</Label>
                    <Input
                      value={deliveryTimeSlot}
                      onChange={(e) => setDeliveryTimeSlot(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1 sm:col-span-2">
                    <Label>{t('pos.deliveryRider')}</Label>
                    <select
                      className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                      value={deliveryRiderId}
                      onChange={(e) => setDeliveryRiderId(e.target.value)}
                    >
                      <option value="">{t('pos.deliveryNoRider')}</option>
                      {(salespeople.data?.items ?? []).map((sp) => (
                        <option key={sp.id} value={sp.id}>
                          {sp.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <p className="text-xs text-muted-foreground sm:col-span-2">
                    {t('pos.deliveryCodHint')}
                  </p>
                </div>
              ) : null}
            </div>

            {emiEnabled ? (
              <div className="space-y-2 rounded-lg border border-dashed p-3">
                <label className="flex min-h-10 items-center gap-2 text-sm font-medium">
                  <input
                    type="checkbox"
                    className="h-4 w-4"
                    checked={emiOn}
                    disabled={offlineMode}
                    onChange={(e) => {
                      setEmiOn(e.target.checked);
                      if (e.target.checked) {
                        const firstBank = emiBanks[0];
                        if (!emiBankName && firstBank) {
                          setEmiBankName(firstBank.name);
                          setEmiTenure(firstBank.tenures[0] ?? 12);
                        }
                        if (!emiAmount) {
                          setEmiAmount(
                            String(
                              Math.max(
                                0,
                                (totals.total - totals.exchangeTotal - totals.storedTotal) / 100,
                              ),
                            ),
                          );
                        }
                      }
                    }}
                  />
                  {t('pos.emi')}
                </label>
                <p className="text-xs text-muted-foreground">{t('pos.emiHint')}</p>
                {offlineMode ? (
                  <p className="text-xs text-muted-foreground">{t('pos.emiOffline')}</p>
                ) : null}
                {emiOn && emiBanks.length === 0 ? (
                  <p className="text-xs font-medium text-amber-700 dark:text-amber-400">
                    {t('pos.emiNoBanks')}
                  </p>
                ) : null}
                {emiOn && emiBanks.length > 0 ? (
                  <div className="space-y-2">
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div className="space-y-1">
                        <Label>{t('pos.emiBank')}</Label>
                        <select
                          className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                          value={emiBankName}
                          onChange={(e) => {
                            setEmiBankName(e.target.value);
                            const bank = emiBanks.find((b) => b.name === e.target.value);
                            if (bank && !bank.tenures.includes(emiTenure)) {
                              setEmiTenure(bank.tenures[0] ?? 12);
                            }
                          }}
                        >
                          <option value="">{t('pos.emiSelectBank')}</option>
                          {emiBanks.map((bank) => (
                            <option key={bank.name} value={bank.name}>
                              {bank.name} ({bank.annualRatePercent}%)
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="space-y-1">
                        <Label>{t('pos.emiTenure')}</Label>
                        <select
                          className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                          value={emiTenure}
                          disabled={!emiBank}
                          onChange={(e) => setEmiTenure(Number(e.target.value))}
                        >
                          {(emiBank?.tenures ?? []).map((tenure) => (
                            <option key={tenure} value={tenure}>
                              {tenure} {t('pos.emiMonths')}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="space-y-1">
                        <Label>{t('pos.emiAmount')}</Label>
                        <Input
                          value={emiAmount}
                          inputMode="decimal"
                          placeholder="0"
                          onChange={(e) => setEmiAmount(e.target.value)}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label>{t('pos.emiCardRef')}</Label>
                        <Input
                          value={emiCardRef}
                          maxLength={60}
                          onChange={(e) => setEmiCardRef(e.target.value)}
                        />
                      </div>
                    </div>
                    <p className="text-xs text-muted-foreground">{t('pos.emiDownPaymentHint')}</p>
                    {emiPreview ? (
                      <dl className="space-y-1 rounded-md border bg-background p-2 text-sm">
                        <div className="flex justify-between font-semibold">
                          <dt>{t('pos.emiMonthly')}</dt>
                          <dd>{formatBDT(emiPreview.monthlyEmiPoisha)}</dd>
                        </div>
                        <div className="flex justify-between">
                          <dt>{t('pos.emiInterest')}</dt>
                          <dd>{formatBDT(emiPreview.totalInterestPoisha)}</dd>
                        </div>
                        {emiPreview.processingFeePoisha > 0 ? (
                          <div className="flex justify-between">
                            <dt>{t('pos.emiFee')}</dt>
                            <dd>{formatBDT(emiPreview.processingFeePoisha)}</dd>
                          </div>
                        ) : null}
                        <div className="flex justify-between">
                          <dt>{t('pos.emiTotalPayable')}</dt>
                          <dd>{formatBDT(emiPreview.totalPayablePoisha)}</dd>
                        </div>
                        <div className="flex justify-between text-muted-foreground">
                          <dt>{t('pos.emiSettlement')}</dt>
                          <dd>{formatBDT(emiPreview.settlementExpectedPoisha)}</dd>
                        </div>
                      </dl>
                    ) : null}
                    {totals.emiNeedsCustomer ? (
                      <p className="text-xs font-semibold text-destructive">
                        {t('pos.emiCustomerRequired')}
                      </p>
                    ) : null}
                    {totals.emiBelowMin ? (
                      <p className="text-xs font-semibold text-destructive">
                        {t('pos.emiBelowMin')}
                      </p>
                    ) : null}
                    {totals.emiIncomplete && emiBanks.length > 0 ? (
                      <p className="text-xs text-destructive">{t('pos.emiIncomplete')}</p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}

            <dl className="space-y-1 text-sm">
              <div className="flex justify-between">
                <dt>{t('pos.subtotal')}</dt>
                <dd>{formatBDT(totals.subtotal)}</dd>
              </div>
              {totals.discount > 0 ? (
                <div className="flex justify-between">
                  <dt>{t('pos.discount')}</dt>
                  <dd>-{formatBDT(totals.discount)}</dd>
                </div>
              ) : null}
              {appliedCoupon && totals.couponDiscount > 0 ? (
                <div className="flex justify-between text-muted-foreground">
                  <dt>
                    {t('pos.coupon')} ({appliedCoupon.code})
                  </dt>
                  <dd>-{formatBDT(totals.couponDiscount)}</dd>
                </div>
              ) : null}
              {totals.tax > 0 ? (
                <div className="flex justify-between">
                  <dt>VAT ({taxRate || 0}%)</dt>
                  <dd>{formatBDT(totals.tax)}</dd>
                </div>
              ) : null}
              {totals.deliveryChargeTotal > 0 ? (
                <div className="flex justify-between">
                  <dt>{t('pos.deliveryCharge')}</dt>
                  <dd>{formatBDT(totals.deliveryChargeTotal)}</dd>
                </div>
              ) : null}
              <div className="flex justify-between border-t pt-2 text-lg font-bold">
                <dt>{t('pos.total')}</dt>
                <dd>{formatBDT(totals.total)}</dd>
              </div>
              {totals.exchangeTotal > 0 || totals.storedTotal > 0 || totals.emiTotal > 0 ? (
                <>
                  {totals.exchangeTotal > 0 ? (
                    <div className="flex justify-between">
                      <dt>{t('pos.exchangeTotal')}</dt>
                      <dd>-{formatBDT(totals.exchangeTotal)}</dd>
                    </div>
                  ) : null}
                  {totals.giftTotal > 0 ? (
                    <div className="flex justify-between">
                      <dt>{t('pos.giftCardTotal')}</dt>
                      <dd>-{formatBDT(totals.giftTotal)}</dd>
                    </div>
                  ) : null}
                  {totals.walletTotal > 0 ? (
                    <div className="flex justify-between">
                      <dt>{t('pos.walletTotal')}</dt>
                      <dd>-{formatBDT(totals.walletTotal)}</dd>
                    </div>
                  ) : null}
                  {totals.emiTotal > 0 ? (
                    <div className="flex justify-between">
                      <dt>
                        {t('pos.emiTotal')}
                        {emiBankName ? ` (${emiBankName} · ${emiTenure})` : ''}
                      </dt>
                      <dd>-{formatBDT(totals.emiTotal)}</dd>
                    </div>
                  ) : null}
                  <div className="flex justify-between font-semibold">
                    <dt>{t('pos.exchangePayable')}</dt>
                    <dd>{formatBDT(totals.payableAfterExchange)}</dd>
                  </div>
                </>
              ) : null}
            </dl>

            <div className="space-y-2">
              <Label>{t('pos.payment')}</Label>
              {METHODS.map((method) => (
                <div key={method.key} className="flex gap-2">
                  <span className="flex w-28 items-center text-sm">{method.label}</span>
                  <Input
                    value={payments[method.key] ?? ''}
                    inputMode="decimal"
                    placeholder="0"
                    aria-label={`${method.label} amount`}
                    className="w-32"
                    onChange={(e) =>
                      setPayments((prev) => ({ ...prev, [method.key]: e.target.value }))
                    }
                  />
                  {method.key !== 'CASH' ? (
                    <Input
                      value={references[method.key] ?? ''}
                      placeholder="Reference / TrxID"
                      aria-label={`${method.label} reference`}
                      className="flex-1"
                      onChange={(e) =>
                        setReferences((prev) => ({ ...prev, [method.key]: e.target.value }))
                      }
                    />
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="self-center"
                      disabled={totals.total === 0}
                      onClick={() =>
                        setPayments((prev) => ({
                          ...prev,
                          CASH: String(
                            (totals.payableAfterExchange -
                              METHODS.filter((m) => m.key !== 'CASH').reduce(
                                (s, m) => s + toPoisha(prev[m.key] ?? ''),
                                0,
                              )) /
                              100,
                          ),
                        }))
                      }
                    >
                      Exact cash
                    </Button>
                  )}
                </div>
              ))}
              <dl className="space-y-1 pt-1 text-sm">
                <div className="flex justify-between">
                  <dt>{t('pos.tendered')}</dt>
                  <dd>{formatBDT(totals.tendered)}</dd>
                </div>
                {totals.change > 0 ? (
                  <div className="flex justify-between font-semibold">
                    <dt>{t('pos.change')}</dt>
                    <dd>{formatBDT(totals.change)}</dd>
                  </div>
                ) : null}
                {totals.due > 0 ? (
                  <div
                    className={`flex justify-between font-semibold ${customer ? '' : 'text-destructive'}`}
                  >
                    <dt>
                      {t('pos.due')}
                      {customer ? ` — ${customer.name}` : ' — select a customer!'}
                    </dt>
                    <dd>{formatBDT(totals.due)}</dd>
                  </div>
                ) : null}
              </dl>
            </div>

            <div className="flex gap-2">
              <Button
                className="h-12 min-w-0 flex-1 whitespace-normal text-base leading-tight"
                disabled={
                  cart.length === 0 ||
                  !branchId ||
                  checkout.isPending ||
                  completingOffline ||
                  totals.exchangeOverTotal ||
                  totals.exchangeIncomplete ||
                  totals.giftIncomplete ||
                  totals.giftExceedsBalance ||
                  totals.walletExceedsBalance ||
                  totals.emiIncomplete ||
                  totals.emiBelowMin ||
                  totals.emiNeedsCustomer ||
                  (totals.due > 0 && !customer)
                }
                onClick={completeSale}
              >
                {checkout.isPending || completingOffline
                  ? 'Completing…'
                  : offlineMode
                    ? `Save offline sale · ${formatBDT(totals.total)} (Ctrl+Enter)`
                    : `${t('pos.completeSale')} · ${formatBDT(totals.total)} (Ctrl+Enter)`}
              </Button>
              <Button
                variant="outline"
                className="h-12"
                disabled={cart.length === 0}
                onClick={() => {
                  if (window.confirm('Clear the whole cart?')) clearCart();
                }}
              >
                Clear
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              Card / bank / bKash / Nagad are recorded payments (no gateway charge yet). Server
              recomputes all prices, discounts, VAT and stock — preview above mirrors it.
            </p>
          </section>
        </div>
      </div>
      <SyncPanel
        tenantId={tenantId}
        branchId={branchId}
        userId={userId}
        productNames={
          snapshot ? new Map(snapshot.data.products.map((prod) => [prod.id, prod.name])) : undefined
        }
        snapshotProducts={snapshot?.data.products}
        onSynced={() => {
          void refreshSnapshot();
          queryClient.invalidateQueries({ queryKey: ['pos-products'] });
          queryClient.invalidateQueries({ queryKey: ['sales'] });
          queryClient.invalidateQueries({ queryKey: ['customers'] });
        }}
      />
      {weightPrompt ? (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-label={t('pos.weightTitle')}
        >
          <div className="w-full max-w-sm rounded-xl bg-background p-4 shadow-xl">
            <h2 className="text-base font-semibold">{weightPrompt.product.name}</h2>
            <p className="text-sm text-muted-foreground">
              {formatBDT(
                priceType === 'WHOLESALE'
                  ? (weightPrompt.product.wholesalePricePoisha ??
                      weightPrompt.product.salePricePoisha)
                  : weightPrompt.product.salePricePoisha,
              )}{' '}
              / {weightPrompt.product.displayUnitCode ?? 'kg'}
            </p>
            <div className="mt-3 grid grid-cols-4 gap-2">
              {[250, 500, 750, 1000].map((g) => (
                <Button
                  key={g}
                  type="button"
                  variant={weightPrompt.grams === String(g) ? 'default' : 'outline'}
                  className="h-11 px-1"
                  onClick={() => setWeightPrompt({ ...weightPrompt, grams: String(g) })}
                >
                  {g === 1000 ? '1 kg' : `${g}g`}
                </Button>
              ))}
            </div>
            <div className="mt-3 space-y-1.5">
              <Label htmlFor="weightGrams">{t('pos.weightGrams')}</Label>
              <Input
                id="weightGrams"
                type="number"
                inputMode="numeric"
                min="1"
                step="1"
                value={weightPrompt.grams}
                onChange={(e) => setWeightPrompt({ ...weightPrompt, grams: e.target.value })}
                className="h-11 text-base"
              />
            </div>
            <p className="mt-2 text-sm font-medium">
              {t('pos.weightTotal')}:{' '}
              {formatBDT(
                Math.round(
                  ((priceType === 'WHOLESALE'
                    ? (weightPrompt.product.wholesalePricePoisha ??
                      weightPrompt.product.salePricePoisha)
                    : weightPrompt.product.salePricePoisha) *
                    (Number(weightPrompt.grams) || 0)) /
                    1000,
                ),
              )}
            </p>
            <div className="mt-4 flex gap-2">
              <Button
                type="button"
                variant="outline"
                className="h-11 flex-1"
                onClick={() => setWeightPrompt(null)}
              >
                {t('common.cancel')}
              </Button>
              <Button
                type="button"
                className="h-11 flex-1"
                disabled={!(Number(weightPrompt.grams) > 0)}
                onClick={() => {
                  addToCart(
                    weightPrompt.product,
                    weightPrompt.variantId,
                    Number(weightPrompt.grams) / 1000,
                  );
                  setWeightPrompt(null);
                }}
              >
                {t('pos.weightAdd')}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
      {showScanner ? (
        <CameraScannerModal onScan={handleScan} onClose={() => setShowScanner(false)} />
      ) : null}
      {receipt ? <ReceiptModal sale={receipt} onClose={() => setReceipt(null)} /> : null}
      {provisional ? (
        <ProvisionalReceipt data={provisional} onClose={() => setProvisional(null)} />
      ) : null}
    </AppShell>
  );
}
