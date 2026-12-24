'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChefHat, Plus, ReceiptText, UtensilsCrossed } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type RestaurantOrder } from '@/lib/api';
import { useSessionStore } from '@/stores/session';

const selectClass =
  'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const NEXT_ITEM: Record<string, string> = {
  PENDING: 'PREPARING',
  PREPARING: 'READY',
  READY: 'SERVED',
};
const KITCHEN_COLUMNS = ['PENDING', 'PREPARING', 'READY'] as const;

/**
 * Phase 11 restaurant: tables, dine-in / takeaway orders, kitchen board,
 * and billing through the shared POS sales service (real Sale + invoice +
 * stock deduction, table freed). Menu = products flagged isMenuItem.
 */
export default function RestaurantPage() {
  const queryClient = useQueryClient();
  const branchId = useSessionStore((s) => s.branchId) ?? undefined;
  const [tableForm, setTableForm] = useState({ name: '', code: '', seats: 4 });
  const [orderType, setOrderType] = useState<'DINE_IN' | 'TAKEAWAY'>('DINE_IN');
  const [tableId, setTableId] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [cart, setCart] = useState<Record<string, number>>({});
  const [billAmounts, setBillAmounts] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);

  const tables = useQuery({
    queryKey: ['restaurant-tables', branchId],
    queryFn: () => api.restaurantTables(branchId),
  });
  const orders = useQuery({
    queryKey: ['restaurant-orders', branchId],
    queryFn: () => api.restaurantOrders(branchId),
    refetchInterval: 30_000,
  });
  const menu = useQuery({ queryKey: ['menu-products'], queryFn: api.menuProducts });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['restaurant-tables'] });
    void queryClient.invalidateQueries({ queryKey: ['restaurant-orders'] });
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
      setMessage('Order sent to kitchen.');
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
        `Billed — invoice ${result.sale.invoiceNo}, total ৳${result.sale.totalAmount}. Reprint from Sales.`,
      );
      invalidate();
    },
  });

  const activeOrders = useMemo(
    () => (orders.data?.items ?? []).filter((o) => !['BILLED', 'CANCELLED'].includes(o.status)),
    [orders.data],
  );
  const cartCount = Object.values(cart).reduce((sum, qty) => sum + qty, 0);
  const error =
    createTable.error ?? createOrder.error ?? advanceItem.error ?? bill.error ?? cancelOrder.error;

  function submitTable(event: FormEvent) {
    event.preventDefault();
    if (branchId) createTable.mutate();
  }
  function submitOrder(event: FormEvent) {
    event.preventDefault();
    if (branchId && cartCount > 0) createOrder.mutate();
  }

  return (
    <AppShell>
      <div className="mx-auto max-w-7xl space-y-6 p-4 sm:p-6">
        <header>
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <UtensilsCrossed className="h-5 w-5" aria-hidden /> Restaurant
          </h1>
          <p className="text-sm text-muted-foreground">
            Tables, dine-in &amp; takeaway orders, kitchen queue and billing. Billing creates a real
            POS sale with invoice and stock deduction.
          </p>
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
          <h2 className="font-semibold">Tables</h2>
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
                  {table.code} · {table.seats} seats
                </p>
                <p className="mt-1 text-xs font-medium">{table.status}</p>
              </div>
            ))}
            {!tables.isLoading && (tables.data?.items.length ?? 0) === 0 && (
              <p className="col-span-full text-sm text-muted-foreground">
                No tables yet — add your first table below.
              </p>
            )}
          </div>
          <form onSubmit={submitTable} className="flex flex-wrap items-end gap-3">
            <div>
              <Label htmlFor="table-name">Table name</Label>
              <Input
                id="table-name"
                value={tableForm.name}
                onChange={(e) => setTableForm({ ...tableForm, name: e.target.value })}
                placeholder="Table 1"
                required
              />
            </div>
            <div>
              <Label htmlFor="table-code">Code</Label>
              <Input
                id="table-code"
                value={tableForm.code}
                onChange={(e) => setTableForm({ ...tableForm, code: e.target.value })}
                placeholder="T1"
                required
              />
            </div>
            <div>
              <Label htmlFor="table-seats">Seats</Label>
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
              <Plus className="mr-1 h-4 w-4" aria-hidden /> Add table
            </Button>
          </form>
        </section>

        {/* New order */}
        <section className="space-y-3 rounded-xl border bg-card p-4">
          <h2 className="font-semibold">New order</h2>
          <form onSubmit={submitOrder} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <Label htmlFor="order-type">Type</Label>
                <select
                  id="order-type"
                  className={selectClass}
                  value={orderType}
                  onChange={(e) => setOrderType(e.target.value as 'DINE_IN' | 'TAKEAWAY')}
                >
                  <option value="DINE_IN">Dine-in</option>
                  <option value="TAKEAWAY">Takeaway</option>
                </select>
              </div>
              {orderType === 'DINE_IN' && (
                <div>
                  <Label htmlFor="order-table">Table</Label>
                  <select
                    id="order-table"
                    className={selectClass}
                    value={tableId}
                    onChange={(e) => setTableId(e.target.value)}
                    required
                  >
                    <option value="">Select table…</option>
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
                <Label htmlFor="order-customer">Customer (optional)</Label>
                <Input
                  id="order-customer"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Walk-in"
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
                  No menu items yet. In Products, tick “Menu item” on dishes and keep them
                  available.
                </p>
              )}
            </div>
            <Button type="submit" disabled={createOrder.isPending || cartCount === 0 || !branchId}>
              Send to kitchen ({cartCount} item{cartCount === 1 ? '' : 's'})
            </Button>
          </form>
        </section>

        {/* Kitchen board */}
        <section className="space-y-3">
          <h2 className="flex items-center gap-2 font-semibold">
            <ChefHat className="h-5 w-5" aria-hidden /> Kitchen board
          </h2>
          <div className="grid gap-4 md:grid-cols-3">
            {KITCHEN_COLUMNS.map((column) => (
              <div key={column} className="space-y-2 rounded-xl border bg-card p-3">
                <h3 className="text-sm font-medium text-muted-foreground">{column}</h3>
                {activeOrders.flatMap((order) =>
                  order.items
                    .filter((item) => item.status === column)
                    .map((item) => (
                      <div key={item.id} className="rounded-lg border p-2 text-sm">
                        <p className="font-medium">
                          {item.quantity} × {item.productName}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {order.type === 'DINE_IN' ? (order.table?.name ?? 'Table') : 'Takeaway'}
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
                            Mark {NEXT_ITEM[item.status]}
                          </Button>
                        )}
                      </div>
                    )),
                )}
              </div>
            ))}
          </div>
        </section>

        {/* Active orders + billing */}
        <section className="space-y-3">
          <h2 className="font-semibold">Active orders</h2>
          {activeOrders.length === 0 && (
            <p className="text-sm text-muted-foreground">No active orders.</p>
          )}
          <div className="grid gap-3 lg:grid-cols-2">
            {activeOrders.map((order) => (
              <article key={order.id} className="space-y-3 rounded-xl border bg-card p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-medium">
                      {order.type === 'DINE_IN' ? (order.table?.name ?? 'Dine-in') : 'Takeaway'}
                      {order.customerName ? ` · ${order.customerName}` : ''}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {order.status} · {new Date(order.createdAt).toLocaleTimeString()}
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
                      <span className="text-xs text-muted-foreground">{item.status}</span>
                    </li>
                  ))}
                </ul>
                <div className="flex flex-wrap items-end gap-2">
                  <div>
                    <Label htmlFor={`bill-${order.id}`}>Cash received (৳)</Label>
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
                    <ReceiptText className="mr-1 h-4 w-4" aria-hidden /> Bill &amp; pay
                  </Button>
                  <Button
                    variant="outline"
                    disabled={cancelOrder.isPending}
                    onClick={() => cancelOrder.mutate(order.id)}
                  >
                    Cancel order
                  </Button>
                </div>
              </article>
            ))}
          </div>
        </section>
      </div>
    </AppShell>
  );
}
