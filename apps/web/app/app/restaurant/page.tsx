'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, ChefHat, Plus, ReceiptText, Split, UtensilsCrossed } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { AppShell } from '@/components/app-shell';
import { ModuleChecking, ModuleNotEnabled, useModuleEnabled } from '@/components/module-not-enabled';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type RestaurantOrder } from '@/lib/api';
import { useLang } from '@/lib/i18n';
import { useSessionStore } from '@/stores/session';
import { formatDhakaDateTime, formatDhakaTime } from '../../../lib/datetime';

const selectClass =
  'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const NEXT_ITEM: Record<string, string> = {
  PENDING: 'PREPARING',
  PREPARING: 'READY',
  READY: 'SERVED',
};
const KITCHEN_COLUMNS = ['PENDING', 'PREPARING', 'READY'] as const;
const PAY_METHODS = ['CASH', 'BKASH', 'NAGAD', 'ROCKET', 'CARD', 'BANK'] as const;
const RES_NEXT: Record<string, string[]> = {
  BOOKED: ['SEATED', 'CANCELLED', 'NO_SHOW'],
  SEATED: ['COMPLETED', 'CANCELLED'],
};

/**
 * Phase 11 restaurant: tables, dine-in / takeaway orders, kitchen board,
 * and billing through the shared POS sales service (real Sale + invoice +
 * stock deduction, table freed). Menu = products flagged isMenuItem.
 */
export default function RestaurantPage() {
  const { t } = useLang();
  const moduleState = useModuleEnabled('restaurant.tables');
  const queryClient = useQueryClient();
  // Enum display labels only — API values stay untouched.
  const statusLabel = (status: string): string => {
    switch (status.toUpperCase()) {
      case 'AVAILABLE':
        return t('restaurant.statusAvailable');
      case 'OCCUPIED':
        return t('restaurant.statusOccupied');
      case 'RESERVED':
        return t('restaurant.statusReserved');
      case 'PENDING':
        return t('restaurant.statusPending');
      case 'PREPARING':
        return t('restaurant.statusPreparing');
      case 'READY':
        return t('restaurant.statusReady');
      case 'SERVED':
        return t('restaurant.statusServed');
      case 'BILLED':
        return t('restaurant.statusBilled');
      case 'CANCELLED':
      case 'CANCELED':
        return t('restaurant.statusCancelled');
      case 'OPEN':
        return t('restaurant.statusOpen');
      case 'CONFIRMED':
        return t('restaurant.statusConfirmed');
      case 'COMPLETED':
        return t('sales.completed');
      default:
        return status;
    }
  };
  const branchId = useSessionStore((s) => s.branchId) ?? undefined;
  const [tableForm, setTableForm] = useState({ name: '', code: '', seats: 4 });
  const [orderType, setOrderType] = useState<'DINE_IN' | 'TAKEAWAY'>('DINE_IN');
  const [tableId, setTableId] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [cart, setCart] = useState<Record<string, number>>({});
  const [billAmounts, setBillAmounts] = useState<Record<string, string>>({});
  const [splitCounts, setSplitCounts] = useState<Record<string, number>>({});
  const [shareMethods, setShareMethods] = useState<Record<string, string>>({});
  const [resDate, setResDate] = useState(() =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date()),
  );
  const [resForm, setResForm] = useState({
    customerName: '',
    customerPhone: '',
    partySize: 2,
    tableId: '',
    reservedAt: '',
    durationMinutes: 90,
    notes: '',
  });
  const [message, setMessage] = useState<string | null>(null);

  const tables = useQuery({
    queryKey: ['restaurant-tables', branchId],
    queryFn: () => api.restaurantTables(branchId),
    enabled: moduleState.enabled,
  });
  const orders = useQuery({
    queryKey: ['restaurant-orders', branchId],
    queryFn: () => api.restaurantOrders(branchId),
    refetchInterval: 30_000,
    enabled: moduleState.enabled,
  });
  const menu = useQuery({
    queryKey: ['menu-products'],
    queryFn: api.menuProducts,
    enabled: moduleState.enabled,
  });
  const reservations = useQuery({
    queryKey: ['restaurant-reservations', branchId, resDate],
    queryFn: () => api.restaurantReservations(branchId, resDate),
    enabled: moduleState.enabled,
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['restaurant-tables'] });
    void queryClient.invalidateQueries({ queryKey: ['restaurant-orders'] });
    void queryClient.invalidateQueries({ queryKey: ['restaurant-reservations'] });
  };
  const createTable = useMutation({
    mutationFn: () =>
      api.createRestaurantTable({
        branchId: branchId!,
        name: tableForm.name,
        code: tableForm.code,
        seats: tableForm.seats,
      }),
    onSuccess: () => {
      setTableForm({ name: '', code: '', seats: 4 });
      invalidate();
    },
  });
  const createOrder = useMutation({
    mutationFn: () =>
      api.createRestaurantOrder({
        branchId: branchId!,
        type: orderType,
        tableId: orderType === 'DINE_IN' ? tableId || undefined : undefined,
        customerName: customerName || undefined,
        items: Object.entries(cart)
          .filter(([, qty]) => qty > 0)
          .map(([productId, quantity]) => ({ productId, quantity })),
      }),
    onSuccess: () => {
      setCart({});
      setCustomerName('');
      setMessage(t('restaurant.orderSentToKitchen'));
      invalidate();
    },
  });
  const advanceItem = useMutation({
    mutationFn: (input: { orderId: string; itemId: string; status: string }) =>
      api.updateRestaurantItemStatus(input.orderId, input.itemId, input.status),
    onSuccess: invalidate,
  });
  const cancelOrder = useMutation({
    mutationFn: (id: string) => api.updateRestaurantOrderStatus(id, 'CANCELLED'),
    onSuccess: invalidate,
  });
  const bill = useMutation({
    mutationFn: (order: RestaurantOrder) =>
      api.billRestaurantOrder(order.id, {
        payments: [{ method: 'CASH', amount: Number(billAmounts[order.id] ?? order.total) || 0 }],
      }),
    onSuccess: (result) => {
      setMessage(
        `${t('restaurant.billedPrefix')} ${result.sale.invoiceNo}${t('restaurant.billedTotalMid')} ৳${result.sale.totalAmount}${t('restaurant.billedSuffix')}`,
      );
      invalidate();
    },
  });

  const splitBill = useMutation({
    mutationFn: (order: RestaurantOrder) =>
      api.splitRestaurantOrder(order.id, splitCounts[order.id] ?? 2),
    onSuccess: invalidate,
  });
  const payShare = useMutation({
    mutationFn: (input: { orderId: string; shareId: string }) =>
      api.payRestaurantSplitShare(input.orderId, input.shareId, shareMethods[input.shareId] ?? 'CASH'),
    onSuccess: (result) => {
      if (result.split.complete) setMessage(t('restaurant.splitComplete'));
      invalidate();
    },
  });
  const createReservation = useMutation({
    mutationFn: () =>
      api.createRestaurantReservation({
        branchId: branchId!,
        tableId: resForm.tableId || undefined,
        customerName: resForm.customerName,
        customerPhone: resForm.customerPhone || undefined,
        partySize: resForm.partySize,
        reservedAt: new Date(resForm.reservedAt).toISOString(),
        durationMinutes: resForm.durationMinutes,
        notes: resForm.notes || undefined,
      }),
    onSuccess: () => {
      setResForm({ ...resForm, customerName: '', customerPhone: '', notes: '' });
      invalidate();
    },
  });
  const reservationStatus = useMutation({
    mutationFn: (input: { id: string; status: string }) =>
      api.updateRestaurantReservationStatus(input.id, input.status),
    onSuccess: invalidate,
  });

  const activeOrders = useMemo(
    () => (orders.data?.items ?? []).filter((o) => !['BILLED', 'CANCELLED'].includes(o.status)),
    [orders.data],
  );
  const cartCount = Object.values(cart).reduce((sum, qty) => sum + qty, 0);
  const error =
    createTable.error ??
    createOrder.error ??
    advanceItem.error ??
    bill.error ??
    cancelOrder.error ??
    splitBill.error ??
    payShare.error ??
    createReservation.error ??
    reservationStatus.error;

  function submitTable(event: FormEvent) {
    event.preventDefault();
    if (branchId) createTable.mutate();
  }
  function submitReservation(event: FormEvent) {
    event.preventDefault();
    if (branchId && resForm.customerName && resForm.reservedAt) createReservation.mutate();
  }
  const reservationLabel = (status: string): string => {
    switch (status) {
      case 'BOOKED':
        return t('restaurant.resBooked');
      case 'SEATED':
        return t('restaurant.resSeated');
      case 'COMPLETED':
        return t('restaurant.resCompleted');
      case 'CANCELLED':
        return t('restaurant.resCancelled');
      case 'NO_SHOW':
        return t('restaurant.resNoShow');
      default:
        return status;
    }
  };
  function submitOrder(event: FormEvent) {
    event.preventDefault();
    if (branchId && cartCount > 0) createOrder.mutate();
  }

  if (moduleState.off) return <ModuleNotEnabled titleKey="nav.restaurant" />;
  if (moduleState.checking) return <ModuleChecking />;

  return (
    <AppShell>
      <div className="mx-auto max-w-7xl space-y-6 p-4 sm:p-6">
        <header>
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <UtensilsCrossed className="h-5 w-5" aria-hidden /> {t('nav.restaurant')}
          </h1>
          <p className="text-sm text-muted-foreground">{t('restaurant.subtitle')}</p>
        </header>
        {message && (
          <p className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm">
            {message}
          </p>
        )}
        {error && (
          <p className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
            {(error as Error).message}
          </p>
        )}

        {/* Tables */}
        <section className="space-y-3">
          <h2 className="font-semibold">{t('restaurant.tables')}</h2>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
            {(tables.data?.items ?? []).map((table) => (
              <div
                key={table.id}
                className={`rounded-xl border p-3 ${
                  table.status === 'OCCUPIED'
                    ? 'border-amber-500/50 bg-amber-500/10'
                    : table.status === 'RESERVED'
                      ? 'border-sky-500/50 bg-sky-500/10'
                      : 'bg-card'
                }`}
              >
                <p className="font-medium">{table.name}</p>
                <p className="text-xs text-muted-foreground">
                  {table.code} · {table.seats} {t('restaurant.seatsSuffix')}
                </p>
                <p className="mt-1 text-xs font-medium">
                  {statusLabel(table.status).toUpperCase()}
                </p>
              </div>
            ))}
            {!tables.isLoading && (tables.data?.items.length ?? 0) === 0 && (
              <p className="col-span-full text-sm text-muted-foreground">
                {t('restaurant.noTables')}
              </p>
            )}
          </div>
          <form onSubmit={submitTable} className="flex flex-wrap items-end gap-3">
            <div>
              <Label htmlFor="table-name">{t('restaurant.tableName')}</Label>
              <Input
                id="table-name"
                value={tableForm.name}
                onChange={(e) => setTableForm({ ...tableForm, name: e.target.value })}
                placeholder={t('restaurant.tableNamePh')}
                required
              />
            </div>
            <div>
              <Label htmlFor="table-code">{t('restaurant.code')}</Label>
              <Input
                id="table-code"
                value={tableForm.code}
                onChange={(e) => setTableForm({ ...tableForm, code: e.target.value })}
                placeholder="T1"
                required
              />
            </div>
            <div>
              <Label htmlFor="table-seats">{t('restaurant.seats')}</Label>
              <Input
                id="table-seats"
                type="number"
                min={1}
                value={tableForm.seats}
                onChange={(e) => setTableForm({ ...tableForm, seats: Number(e.target.value) || 1 })}
                className="w-24"
              />
            </div>
            <Button type="submit" disabled={createTable.isPending || !branchId}>
              <Plus className="mr-1 h-4 w-4" aria-hidden /> {t('restaurant.addTable')}
            </Button>
          </form>
        </section>

        {/* New order */}
        <section className="space-y-3 rounded-xl border bg-card p-4">
          <h2 className="font-semibold">{t('restaurant.newOrder')}</h2>
          <form onSubmit={submitOrder} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <Label htmlFor="order-type">{t('restaurant.type')}</Label>
                <select
                  id="order-type"
                  className={selectClass}
                  value={orderType}
                  onChange={(e) => setOrderType(e.target.value as 'DINE_IN' | 'TAKEAWAY')}
                >
                  <option value="DINE_IN">{t('restaurant.dineIn')}</option>
                  <option value="TAKEAWAY">{t('restaurant.takeaway')}</option>
                </select>
              </div>
              {orderType === 'DINE_IN' && (
                <div>
                  <Label htmlFor="order-table">{t('restaurant.table')}</Label>
                  <select
                    id="order-table"
                    className={selectClass}
                    value={tableId}
                    onChange={(e) => setTableId(e.target.value)}
                    required
                  >
                    <option value="">{t('restaurant.selectTable')}</option>
                    {(tables.data?.items ?? [])
                      .filter((t) => t.status === 'AVAILABLE')
                      .map((table) => (
                        <option key={table.id} value={table.id}>
                          {table.name} ({table.code})
                        </option>
                      ))}
                  </select>
                </div>
              )}
              <div>
                <Label htmlFor="order-customer">{t('restaurant.customerOptional')}</Label>
                <Input
                  id="order-customer"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder={t('restaurant.walkIn')}
                />
              </div>
            </div>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {(menu.data?.items ?? []).map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 rounded-lg border p-3"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{item.name}</p>
                    <p className="text-xs text-muted-foreground">
                      ৳{(item.salePricePoisha / 100).toFixed(2)}
                      {item.category ? ` · ${item.category.name}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        setCart({ ...cart, [item.id]: Math.max(0, (cart[item.id] ?? 0) - 1) })
                      }
                    >
                      −
                    </Button>
                    <span className="w-6 text-center text-sm">{cart[item.id] ?? 0}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setCart({ ...cart, [item.id]: (cart[item.id] ?? 0) + 1 })}
                    >
                      +
                    </Button>
                  </div>
                </div>
              ))}
              {!menu.isLoading && (menu.data?.items.length ?? 0) === 0 && (
                <p className="col-span-full text-sm text-muted-foreground">
                  {t('restaurant.noMenuItems')}
                </p>
              )}
            </div>
            <Button type="submit" disabled={createOrder.isPending || cartCount === 0 || !branchId}>
              {t('restaurant.sendToKitchen')} ({cartCount}{' '}
              {cartCount === 1 ? t('restaurant.item') : t('restaurant.items')})
            </Button>
          </form>
        </section>

        {/* Kitchen board */}
        <section className="space-y-3">
          <h2 className="flex items-center gap-2 font-semibold">
            <ChefHat className="h-5 w-5" aria-hidden /> {t('restaurant.kitchenBoard')}
          </h2>
          <div className="grid gap-4 md:grid-cols-3">
            {KITCHEN_COLUMNS.map((column) => (
              <div key={column} className="space-y-2 rounded-xl border bg-card p-3">
                <h3 className="text-sm font-medium text-muted-foreground">
                  {statusLabel(column).toUpperCase()}
                </h3>
                {activeOrders.flatMap((order) =>
                  order.items
                    .filter((item) => item.status === column)
                    .map((item) => (
                      <div key={item.id} className="rounded-lg border p-2 text-sm">
                        <p className="font-medium">
                          {item.quantity} × {item.productName}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {order.type === 'DINE_IN'
                            ? (order.table?.name ?? t('restaurant.table'))
                            : t('restaurant.takeaway')}
                          {item.station ? ` · ${item.station}` : ''}
                          {item.note ? ` · ${item.note}` : ''}
                        </p>
                        {NEXT_ITEM[item.status] && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="mt-2"
                            disabled={advanceItem.isPending}
                            onClick={() =>
                              advanceItem.mutate({
                                orderId: order.id,
                                itemId: item.id,
                                status: NEXT_ITEM[item.status]!,
                              })
                            }
                          >
                            {t('restaurant.mark')}{' '}
                            {statusLabel(NEXT_ITEM[item.status]!).toUpperCase()}
                          </Button>
                        )}
                      </div>
                    )),
                )}
              </div>
            ))}
          </div>
        </section>


        {/* Reservations */}
        <section className="space-y-3 rounded-xl border bg-card p-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h2 className="flex items-center gap-2 font-semibold">
              <CalendarClock className="h-5 w-5" aria-hidden /> {t('restaurant.reservations')}
            </h2>
            <div>
              <Label htmlFor="res-date">{t('restaurant.reservationDate')}</Label>
              <Input
                id="res-date"
                type="date"
                value={resDate}
                onChange={(e) => setResDate(e.target.value)}
                className="w-44"
              />
            </div>
          </div>
          <div className="space-y-2">
            {(reservations.data?.items ?? []).map((res) => (
              <div
                key={res.id}
                className="flex flex-wrap items-center gap-2 rounded-lg border p-3 text-sm"
              >
                <div className="min-w-40 flex-1">
                  <p className="font-medium">
                    {res.customerName}
                    {res.customerPhone ? ` · ${res.customerPhone}` : ''}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {formatDhakaDateTime(res.reservedAt)} · {res.partySize}{' '}
                    {t('restaurant.guestsSuffix')}
                    {res.table ? ` · ${res.table.name} (${res.table.code})` : ''}
                    {res.notes ? ` · ${res.notes}` : ''}
                  </p>
                </div>
                <span className="text-xs font-medium">
                  {reservationLabel(res.status).toUpperCase()}
                </span>
                {(RES_NEXT[res.status] ?? []).map((next) => (
                  <Button
                    key={next}
                    size="sm"
                    variant="outline"
                    disabled={reservationStatus.isPending}
                    onClick={() => reservationStatus.mutate({ id: res.id, status: next })}
                  >
                    {next === 'SEATED'
                      ? t('restaurant.seat')
                      : next === 'COMPLETED'
                        ? t('restaurant.complete')
                        : next === 'NO_SHOW'
                          ? t('restaurant.noShow')
                          : t('restaurant.cancel')}
                  </Button>
                ))}
              </div>
            ))}
            {!reservations.isLoading && (reservations.data?.items.length ?? 0) === 0 && (
              <p className="text-sm text-muted-foreground">{t('restaurant.noReservations')}</p>
            )}
          </div>
          <form onSubmit={submitReservation} className="grid gap-3 sm:grid-cols-3 lg:grid-cols-4">
            <div>
              <Label htmlFor="res-name">{t('restaurant.guestName')}</Label>
              <Input
                id="res-name"
                value={resForm.customerName}
                onChange={(e) => setResForm({ ...resForm, customerName: e.target.value })}
                required
              />
            </div>
            <div>
              <Label htmlFor="res-phone">{t('restaurant.guestPhone')}</Label>
              <Input
                id="res-phone"
                value={resForm.customerPhone}
                onChange={(e) => setResForm({ ...resForm, customerPhone: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="res-table">{t('restaurant.table')}</Label>
              <select
                id="res-table"
                className={selectClass}
                value={resForm.tableId}
                onChange={(e) => setResForm({ ...resForm, tableId: e.target.value })}
              >
                <option value="">{t('restaurant.anyTable')}</option>
                {(tables.data?.items ?? []).map((table) => (
                  <option key={table.id} value={table.id}>
                    {table.name} ({table.code})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor="res-party">{t('restaurant.partySize')}</Label>
              <Input
                id="res-party"
                type="number"
                min={1}
                max={100}
                value={resForm.partySize}
                onChange={(e) =>
                  setResForm({ ...resForm, partySize: Number(e.target.value) || 1 })
                }
              />
            </div>
            <div>
              <Label htmlFor="res-at">{t('restaurant.reservedAt')}</Label>
              <Input
                id="res-at"
                type="datetime-local"
                value={resForm.reservedAt}
                onChange={(e) => setResForm({ ...resForm, reservedAt: e.target.value })}
                required
              />
            </div>
            <div>
              <Label htmlFor="res-duration">{t('restaurant.duration')}</Label>
              <Input
                id="res-duration"
                type="number"
                min={15}
                max={720}
                step={15}
                value={resForm.durationMinutes}
                onChange={(e) =>
                  setResForm({ ...resForm, durationMinutes: Number(e.target.value) || 90 })
                }
              />
            </div>
            <div>
              <Label htmlFor="res-notes">{t('restaurant.notesOptional')}</Label>
              <Input
                id="res-notes"
                value={resForm.notes}
                onChange={(e) => setResForm({ ...resForm, notes: e.target.value })}
              />
            </div>
            <div className="flex items-end">
              <Button type="submit" disabled={createReservation.isPending || !branchId}>
                <Plus className="mr-1 h-4 w-4" aria-hidden /> {t('restaurant.bookTable')}
              </Button>
            </div>
          </form>
        </section>

        {/* Active orders + billing */}
        <section className="space-y-3">
          <h2 className="font-semibold">{t('restaurant.activeOrders')}</h2>
          {activeOrders.length === 0 && (
            <p className="text-sm text-muted-foreground">{t('restaurant.noActiveOrders')}</p>
          )}
          <div className="grid gap-3 lg:grid-cols-2">
            {activeOrders.map((order) => (
              <article key={order.id} className="space-y-3 rounded-xl border bg-card p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-medium">
                      {order.type === 'DINE_IN'
                        ? (order.table?.name ?? t('restaurant.dineIn'))
                        : t('restaurant.takeaway')}
                      {order.customerName ? ` · ${order.customerName}` : ''}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {statusLabel(order.status).toUpperCase()} ·{' '}
                      {formatDhakaTime(order.createdAt)}
                    </p>
                  </div>
                  <p className="font-semibold">৳{order.total}</p>
                </div>
                <ul className="space-y-1 text-sm">
                  {order.items.map((item) => (
                    <li key={item.id} className="flex justify-between gap-2">
                      <span>
                        {item.quantity} × {item.productName}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {statusLabel(item.status).toUpperCase()}
                      </span>
                    </li>
                  ))}
                </ul>
                <div className="flex flex-wrap items-end gap-2">
                  <div>
                    <Label htmlFor={`bill-${order.id}`}>{t('restaurant.cashReceived')}</Label>
                    <Input
                      id={`bill-${order.id}`}
                      type="number"
                      min={0}
                      step="0.01"
                      value={billAmounts[order.id] ?? order.total}
                      onChange={(e) =>
                        setBillAmounts({ ...billAmounts, [order.id]: e.target.value })
                      }
                      className="w-36"
                    />
                  </div>
                  <Button disabled={bill.isPending} onClick={() => bill.mutate(order)}>
                    <ReceiptText className="mr-1 h-4 w-4" aria-hidden />{' '}
                    {t('restaurant.billAndPay')}
                  </Button>
                  <Button
                    variant="outline"
                    disabled={cancelOrder.isPending}
                    onClick={() => cancelOrder.mutate(order.id)}
                  >
                    {t('restaurant.cancelOrder')}
                  </Button>
                </div>

                {/* Split billing */}
                <div className="space-y-2 rounded-lg border border-dashed p-3">
                  <p className="flex items-center gap-1 text-sm font-medium">
                    <Split className="h-4 w-4" aria-hidden /> {t('restaurant.splitBill')}
                  </p>
                  {(order.splitShares?.length ?? 0) === 0 ? (
                    <div className="flex flex-wrap items-end gap-2">
                      <div>
                        <Label htmlFor={`split-${order.id}`}>{t('restaurant.shares')}</Label>
                        <select
                          id={`split-${order.id}`}
                          className={selectClass}
                          value={splitCounts[order.id] ?? 2}
                          onChange={(e) =>
                            setSplitCounts({ ...splitCounts, [order.id]: Number(e.target.value) })
                          }
                        >
                          {[2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
                            <option key={n} value={n}>
                              {n} × ৳{(Number(order.total) / n).toFixed(2)}
                            </option>
                          ))}
                        </select>
                      </div>
                      <Button
                        variant="outline"
                        disabled={splitBill.isPending}
                        onClick={() => splitBill.mutate(order)}
                      >
                        {t('restaurant.split')}
                      </Button>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <p className="text-xs text-muted-foreground">
                        {order.splitShares!.filter((sh) => sh.status === 'PAID').length}/
                        {order.splitShares!.length} {t('restaurant.splitProgress')} · ৳
                        {order.splitShares!
                          .filter((sh) => sh.status !== 'PAID')
                          .reduce((sum, sh) => sum + Number(sh.amount), 0)
                          .toFixed(2)}{' '}
                        {t('restaurant.splitRemaining')}
                      </p>
                      {order.splitShares!.map((share) => (
                        <div key={share.id} className="flex flex-wrap items-center gap-2 text-sm">
                          <span className="min-w-28 flex-1">
                            {t('restaurant.share')} {share.shareIndex + 1} · ৳{share.amount}
                          </span>
                          {share.status === 'PAID' ? (
                            <span className="text-xs font-medium text-emerald-600">
                              {t('restaurant.paid')}
                              {share.method ? ` · ${share.method}` : ''}
                            </span>
                          ) : (
                            <>
                              <select
                                aria-label={`${t('restaurant.share')} ${share.shareIndex + 1}`}
                                className="flex h-9 rounded-md border border-input bg-background px-2 py-1 text-sm"
                                value={shareMethods[share.id] ?? 'CASH'}
                                onChange={(e) =>
                                  setShareMethods({ ...shareMethods, [share.id]: e.target.value })
                                }
                              >
                                {PAY_METHODS.map((m) => (
                                  <option key={m} value={m}>
                                    {m}
                                  </option>
                                ))}
                              </select>
                              <Button
                                size="sm"
                                disabled={payShare.isPending}
                                onClick={() =>
                                  payShare.mutate({ orderId: order.id, shareId: share.id })
                                }
                              >
                                {t('restaurant.payShare')} ৳{share.amount}
                              </Button>
                            </>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </article>
            ))}
          </div>
        </section>
      </div>
    </AppShell>
  );
}
