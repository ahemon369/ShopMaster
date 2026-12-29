/**
 * Shared delivery-row creation inside a caller transaction (POS sale
 * checkout + deliveries module). Numbers are DL-000001 per tenant via
 * the TenantCounter row lock, same pattern as JC/OR numbers.
 */
export interface DeliveryCreateInput {
  branchId: string;
  saleId?: string | null;
  orderRequestId?: string | null;
  customerId?: string | null;
  riderEmployeeId?: string | null;
  riderName?: string | null;
  riderPhone?: string | null;
  customerName: string;
  customerPhone?: string | null;
  address: string;
  area?: string | null;
  city?: string | null;
  itemsNote?: string | null;
  deliveryChargePoisha: number;
  codAmountPoisha: number;
  scheduledAt?: Date | null;
  timeSlot?: string | null;
  note?: string | null;
}

const dec = (poisha: number): string => (poisha / 100).toFixed(2);

export async function createDeliveryInTx(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tx: any,
  tenantId: string,
  createdByMembershipId: string,
  input: DeliveryCreateInput,
): Promise<{ id: string; number: string }> {
  await tx.$executeRaw`
    INSERT INTO "TenantCounter" ("id","tenantId","key","value","createdAt","updatedAt")
    VALUES (gen_random_uuid()::text, ${tenantId}, 'DELIVERY', 0, now(), now())
    ON CONFLICT ("tenantId","key") DO NOTHING`;
  const rows = await tx.$queryRaw<{ id: string; value: number }[]>`
    SELECT "id","value" FROM "TenantCounter"
    WHERE "tenantId" = ${tenantId} AND "key" = 'DELIVERY' FOR UPDATE`;
  const counter = rows[0]!;
  let next = counter.value;
  let number = '';
  for (;;) {
    next += 1;
    number = `DL-${String(next).padStart(6, '0')}`;
    const clash = await tx.delivery.findFirst({
      where: { tenantId, number },
      select: { id: true },
    });
    if (!clash) break;
  }
  await tx.tenantCounter.update({ where: { id: counter.id }, data: { value: next } });
  const hasRider = Boolean(input.riderEmployeeId || input.riderName?.trim());
  const delivery = await tx.delivery.create({
    data: {
      tenantId,
      branchId: input.branchId,
      saleId: input.saleId ?? null,
      orderRequestId: input.orderRequestId ?? null,
      customerId: input.customerId ?? null,
      riderEmployeeId: input.riderEmployeeId ?? null,
      number,
      status: hasRider ? 'ASSIGNED' : 'PENDING',
      assignedAt: hasRider ? new Date() : null,
      customerName: input.customerName,
      customerPhone: input.customerPhone ?? null,
      address: input.address,
      area: input.area ?? null,
      city: input.city ?? null,
      itemsNote: input.itemsNote ?? null,
      deliveryCharge: dec(input.deliveryChargePoisha),
      codAmount: dec(input.codAmountPoisha),
      riderName: input.riderName?.trim() || null,
      riderPhone: input.riderPhone?.trim() || null,
      scheduledAt: input.scheduledAt ?? null,
      timeSlot: input.timeSlot?.trim() || null,
      note: input.note?.trim() || null,
      createdByMembershipId,
    },
    select: { id: true, number: true },
  });
  return delivery;
}
