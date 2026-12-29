import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

export const PAYMENT_METHODS = [
  'CASH',
  'CARD',
  'BANK',
  'BKASH',
  'NAGAD',
  'ROCKET',
  'CREDIT',
] as const;
export type PaymentMethodInput = (typeof PAYMENT_METHODS)[number];

/**
 * POS tender methods: money + CREDIT (baki declaration) + stored value.
 * GIFT_CARD entries must carry giftCardCode; WALLET spends the selected
 * customer's wallet. Stored-value tenders create no Payment row (money
 * was collected at issue/top-up) — see common/stored-value.
 */
export const SALE_TENDER_METHODS = [...PAYMENT_METHODS, 'GIFT_CARD', 'WALLET'] as const;
export type SaleTenderMethodInput = (typeof SALE_TENDER_METHODS)[number];

/**
 * POS contracts (Phase 7). Money inputs are taka numbers with at most 2dp;
 * the server converts to integer poisha and recomputes EVERYTHING from
 * database prices — client-sent prices/totals are never trusted (there is
 * deliberately no price/total field in these DTOs).
 */
export class SaleItemInputDto {
  @ApiProperty()
  @IsString()
  productId!: string;

  @ApiPropertyOptional({ description: 'Variant of the product (price override if set)' })
  @IsOptional()
  @IsString()
  variantId?: string;

  @ApiPropertyOptional({
    example: 2,
    description: 'Integer quantity (base units for weight products if quantityDecimal absent)',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000000)
  quantity?: number;

  @ApiPropertyOptional({
    example: 0.5,
    description: 'Phase 11 weight quantity in display unit (0.5 = 0.5 kg)',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.0001)
  @Max(100000)
  quantityDecimal?: number;

  @ApiPropertyOptional({
    example: 'kg',
    description: 'Display unit for quantityDecimal (kg/litre/dozen/g/ml/pcs)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  displayUnit?: string;

  @ApiPropertyOptional({
    type: [String],
    description: 'Phase 11 serial/IMEI list (required for trackSerial products)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @IsString({ each: true })
  serialNos?: string[];

  @ApiPropertyOptional({
    enum: ['RETAIL', 'WHOLESALE'],
    default: 'RETAIL',
    description:
      'Phase 8: WHOLESALE prices from variant wholesale ?? product wholesale ?? retail and requires sale.discount permission',
  })
  @IsOptional()
  @IsEnum(['RETAIL', 'WHOLESALE'])
  priceType?: 'RETAIL' | 'WHOLESALE';

  @ApiPropertyOptional({
    example: 10,
    description: 'Line discount percent 0-100 (requires sale.discount permission)',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  discountPercent?: number;
}

export class SalePaymentInputDto {
  @ApiProperty({ enum: SALE_TENDER_METHODS })
  @IsEnum(SALE_TENDER_METHODS)
  method!: SaleTenderMethodInput;

  @ApiProperty({
    example: 500,
    description:
      'Taka tendered. CREDIT declares the baki/due portion (must equal the computed due) and is not recorded as money received.',
  })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  amount!: number;

  @ApiPropertyOptional({ description: 'bKash/Nagad TrxID, card slip, bank reference…' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  reference?: string;

  @ApiPropertyOptional({
    description: 'Phase 10: tracked bank account to credit; method must be BANK',
  })
  @IsOptional()
  @IsString()
  bankAccountId?: string;

  @ApiPropertyOptional({
    example: 'GC-ABCD-EFGH',
    description: 'Full gift-card code; required when method is GIFT_CARD',
  })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  giftCardCode?: string;
}

/**
 * Exchange / trade-in line: the customer gives an old product toward this
 * purchase. exchangeValue is the agreed value in taka, taken as
 * payment-in-kind (included in paidAmount, due computed after it, no
 * Payment row). Total exchange value may not exceed the sale total
 * (422; excess is never converted to customer credit). addToStock
 * (default true) puts the used unit into branch stock (+1 EXCHANGE_IN):
 * linked to productId when given, otherwise an auto-created "(Used)"
 * product with cost = exchange value and sale price = resalePrice
 * (default: exchange value; owner can reprice later). Setting an
 * exchange value requires the sale.discount permission (negotiated
 * value, same class as a discount).
 */
export class SaleExchangeInputDto {
  @ApiProperty({ example: 'Samsung Galaxy A52' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name!: string;

  @ApiPropertyOptional({ example: 'Samsung' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  brand?: string;

  @ApiPropertyOptional({ example: 'Galaxy A52 128GB' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  model?: string;

  @ApiPropertyOptional({ description: 'IMEI / serial of the traded-in unit' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  imeiSerial?: string;

  @ApiPropertyOptional({ example: 'Good — battery 85%, minor scratches' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  condition?: string;

  @ApiProperty({ example: 8000, description: 'Agreed exchange value in taka' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  exchangeValue!: number;

  @ApiPropertyOptional({
    default: true,
    description: 'Add the used unit to branch stock; false = record only',
  })
  @IsOptional()
  @IsBoolean()
  addToStock?: boolean;

  @ApiPropertyOptional({
    description: 'Link the used unit to this existing product instead of auto-creating one',
  })
  @IsOptional()
  @IsString()
  productId?: string;

  @ApiPropertyOptional({
    example: 10500,
    description: 'Suggested resale price (taka) for the auto-created used product',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  resalePrice?: number;
}

/**
 * Home delivery at POS (Step 7): charge is added on top of taxable +
 * VAT into the sale total (Sale.deliveryChargeAmount; not part of the
 * commission/loyalty base). A Delivery row is created in the same
 * transaction with codAmount = sale due (collect on delivery). A due
 * (COD) sale still requires a linked customer (baki rule).
 */
export class SaleDeliveryInputDto {
  @ApiProperty({ example: 60, description: 'Delivery charge in taka, added to the sale total' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100000000)
  charge!: number;

  @ApiPropertyOptional({ description: 'Defaults to the linked customer name' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  customerName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(30)
  customerPhone?: string;

  @ApiProperty({ example: 'House 12, Road 5, Dhanmondi' })
  @IsString()
  @MaxLength(500)
  address!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  area?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string;

  @ApiPropertyOptional({ description: 'Rider (employee id), optional' })
  @IsOptional()
  @IsString()
  riderEmployeeId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  riderName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(30)
  riderPhone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  scheduledAt?: string;

  @ApiPropertyOptional({ example: '4pm-6pm' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  timeSlot?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

/**
 * Bank/card EMI at POS (Step 10): record-keeping + calculation ONLY —
 * no bank API, no approval is requested or faked. The cashier picks a
 * bank configured in Settings + tenure + financed amount; rate/fee/MDR
 * always come from server-side settings (never the client). The EMI
 * amount counts into paidAmount (Sale.emiAmount, no Payment row); the
 * customer repays the BANK monthly, and the bank's settlement to the
 * shop is tracked on the EmiPlan register. Customer required.
 */
export class SaleEmiInputDto {
  @ApiProperty({ example: 'Example Bank', description: 'Must match a bank configured in Settings' })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  bankName!: string;

  @ApiProperty({
    example: 12,
    description: 'Tenure months: 3/6/9/12/18/24/36, must be offered by the bank',
  })
  @IsIn([3, 6, 9, 12, 18, 24, 36])
  tenureMonths!: number;

  @ApiProperty({
    example: 50000,
    description: 'Financed amount in taka (down payment is a normal tender)',
  })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100000000)
  amount!: number;

  @ApiPropertyOptional({
    description: 'Card last 4 / bank approval reference (never full card number)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  cardReference?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class CreateSaleDto {
  @ApiProperty({ description: 'Branch the sale happens at (access re-validated server-side)' })
  @IsString()
  branchId!: string;

  @ApiPropertyOptional({ description: 'Required when any amount stays due (baki)' })
  @IsOptional()
  @IsString()
  customerId?: string;

  @ApiPropertyOptional({
    description:
      'Salesperson (employee) earning commission on this sale. Omit = employee linked to the cashier login (if any); null = explicitly no salesperson.',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  salespersonEmployeeId?: string | null;

  @ApiProperty({ type: [SaleItemInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => SaleItemInputDto)
  items!: SaleItemInputDto[];

  @ApiPropertyOptional({
    example: 5,
    description: 'Invoice discount percent (mutually exclusive with invoiceDiscountAmount)',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  invoiceDiscountPercent?: number;

  @ApiPropertyOptional({ example: 50, description: 'Invoice discount amount in taka' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  invoiceDiscountAmount?: number;

  @ApiPropertyOptional({
    example: 20,
    description: 'Loyalty points to redeem as discount (customer required; capped server-side)',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000000)
  loyaltyPointsToRedeem?: number;

  @ApiPropertyOptional({
    example: 'EID10',
    description:
      'Coupon/discount code; server recomputes the discount from the coupon terms (client amount never trusted)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  couponCode?: string;

  @ApiPropertyOptional({
    example: 5,
    description: 'VAT/tax percent override; defaults to business settings taxRatePercent',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  taxRatePercent?: number;

  @ApiProperty({
    type: [SalePaymentInputDto],
    description: 'Split/partial payments; may be [] only for a fully-due sale with a customer',
  })
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => SalePaymentInputDto)
  payments!: SalePaymentInputDto[];

  @ApiPropertyOptional({
    type: [SaleExchangeInputDto],
    description:
      'Exchange / trade-in items taken as payment-in-kind; total value capped at the sale total',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => SaleExchangeInputDto)
  exchanges?: SaleExchangeInputDto[];

  @ApiPropertyOptional({
    type: SaleDeliveryInputDto,
    description: 'Home delivery: charge added to total, Delivery created with COD = due',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => SaleDeliveryInputDto)
  delivery?: SaleDeliveryInputDto;

  @ApiPropertyOptional({
    type: SaleEmiInputDto,
    description: 'Bank/card EMI portion (record-keeping only; customer required)',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => SaleEmiInputDto)
  emi?: SaleEmiInputDto;

  @ApiPropertyOptional({
    description:
      'Duplicate-sale prevention key (UUID per checkout attempt). May also be sent as the Idempotency-Key header. Required.',
  })
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  idempotencyKey?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ListSalesQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  customerId?: string;

  @ApiPropertyOptional({
    enum: ['DRAFT', 'COMPLETED', 'CANCELLED', 'RETURNED', 'PARTIALLY_RETURNED'],
  })
  @IsOptional()
  @IsEnum(['DRAFT', 'COMPLETED', 'CANCELLED', 'RETURNED', 'PARTIALLY_RETURNED'])
  status?: string;

  @ApiPropertyOptional({ description: 'Invoice number search (contains, case-insensitive)' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  search?: string;

  @ApiPropertyOptional({ description: 'Inclusive ISO date/datetime lower bound on soldAt' })
  @IsOptional()
  @IsString()
  from?: string;

  @ApiPropertyOptional({ description: 'Inclusive ISO date/datetime upper bound on soldAt' })
  @IsOptional()
  @IsString()
  to?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize = 20;
}

export class ListExchangesQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({ enum: ['IN_STOCK', 'RECORD_ONLY', 'REVERSED', 'RESOLD'] })
  @IsOptional()
  @IsEnum(['IN_STOCK', 'RECORD_ONLY', 'REVERSED', 'RESOLD'])
  status?: 'IN_STOCK' | 'RECORD_ONLY' | 'REVERSED' | 'RESOLD';

  @ApiPropertyOptional({ description: 'Search name / brand / model / IMEI / invoice no' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @ApiPropertyOptional({ default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize = 50;
}

export class ReturnItemInputDto {
  @ApiPropertyOptional({
    description: 'Sale line id (online return); offline returns may use productId instead',
  })
  @IsOptional()
  @IsString()
  saleItemId?: string;

  @ApiPropertyOptional({
    description: 'Offline return: resolve the sale line by product (+variant)',
  })
  @IsOptional()
  @IsString()
  productId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  variantId?: string;

  @ApiProperty({ example: 1 })
  @IsInt()
  @Min(1)
  quantity!: number;
}

export class CreateReturnDto {
  @ApiProperty({ type: [ReturnItemInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ReturnItemInputDto)
  items!: ReturnItemInputDto[];

  @ApiPropertyOptional({
    enum: [...PAYMENT_METHODS, 'WALLET'],
    default: 'CASH',
    description:
      'How the refundable part is paid out (CREDIT not allowed). WALLET credits the customer wallet instead of money out (customer required).',
  })
  @IsOptional()
  @IsEnum([...PAYMENT_METHODS, 'WALLET'])
  refundMethod?: PaymentMethodInput | 'WALLET';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @ApiPropertyOptional({
    description: 'Phase 10: bank account to debit; refundMethod must be BANK',
  })
  @IsOptional()
  @IsString()
  bankAccountId?: string;
}

export class PosProductsQueryDto {
  @ApiProperty({ description: 'Branch whose stock is shown / validated' })
  @IsString()
  branchId!: string;

  @ApiPropertyOptional({ description: 'Name/SKU/barcode search; exact barcode wins first' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @ApiPropertyOptional({ default: 20, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit = 20;
}

/**
 * Phase 14 offline POS contracts.
 *
 * Snapshot: GET /pos/snapshot?branchId=&since=<snapshotVersion>. `since`
 * is the snapshotVersion from the client's cached snapshot; when it still
 * matches the server's current version the response is the lightweight
 * { unchanged: true, branchId, serverTime, snapshotVersion, settings }
 * (no products/customers) so the device keeps its cache. Any other value
 * (or none) returns the full snapshot with unchanged: false. The version
 * is an optimistic change token (hash of row counts / max updatedAt /
 * stock sums / relevant settings), not a content hash — see
 * offline-pos.service.ts.
 */
export class PosSnapshotQueryDto {
  @ApiProperty({ description: 'Branch the snapshot stock belongs to (access validated)' })
  @IsString()
  branchId!: string;

  @ApiPropertyOptional({
    description:
      'snapshotVersion of the cached snapshot; exact match returns { unchanged: true } without products/customers',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  since?: string;
}

/**
 * One offline-captured sale in a sync batch. Fields are deliberately
 * loosely typed at the batch level: each item is validated individually
 * by the sync service so ONE malformed entry yields a per-item REJECTED
 * result instead of failing the whole batch with a 400. `sale` is the
 * exact CreateSaleDto payload (its idempotencyKey, when present, must
 * equal the outer idempotencyKey).
 */
export class SyncSaleItemDto {
  @ApiProperty({ description: 'Client UUID; the idempotency key for this sale (8-128 chars)' })
  @IsOptional()
  idempotencyKey?: string;

  @ApiProperty({
    example: '2026-12-24T10:15:00.000Z',
    description:
      'ISO time the sale completed on-device; becomes soldAt. >5 min in the future or >30 days old is REJECTED per item.',
  })
  @IsOptional()
  clientCreatedAt?: string;

  @ApiPropertyOptional({
    description:
      'idempotencyKey of the conflicted entry this sale replaces (recorded on the Sale + audit)',
  })
  @IsOptional()
  supersedesKey?: string;

  @ApiPropertyOptional({
    description:
      'Force past the negative-stock block. Manager-class only: role OWNER/ADMIN/MANAGER + sale.discount permission, and forceReason is required; otherwise the item is REJECTED.',
  })
  @IsOptional()
  forceOversell?: boolean;

  @ApiPropertyOptional({
    description: 'Why overselling was forced; required with forceOversell, audit-logged',
  })
  @IsOptional()
  forceReason?: string;

  @ApiProperty({ type: CreateSaleDto, description: 'The create-sale payload captured offline' })
  @IsOptional()
  sale?: CreateSaleDto;
}

export class SyncReturnPayloadDto {
  @ApiPropertyOptional({ description: 'Original sale id when known (cached sale)' })
  @IsOptional()
  @IsString()
  saleId?: string;
  @ApiPropertyOptional({ description: 'Manual invoice reference when sale id unknown offline' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  invoiceNo?: string;
  @ApiProperty({ type: [ReturnItemInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ReturnItemInputDto)
  items!: ReturnItemInputDto[];
  @ApiPropertyOptional({ enum: PAYMENT_METHODS, default: 'CASH' })
  @IsOptional()
  @IsEnum(PAYMENT_METHODS)
  refundMethod?: PaymentMethodInput;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) reason?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() bankAccountId?: string;
}

/** One offline-captured return; loosely typed like SyncSaleItemDto. */
export class SyncReturnItemDto {
  @ApiProperty({ description: 'Client UUID; idempotency key for this return (8-128 chars)' })
  @IsOptional()
  idempotencyKey?: string;
  @ApiProperty({ example: '2026-12-26T10:15:00.000Z' })
  @IsOptional()
  clientCreatedAt?: string;
  @ApiPropertyOptional() @IsOptional() supersedesKey?: string;
  @ApiProperty({ type: SyncReturnPayloadDto })
  @IsOptional()
  return?: SyncReturnPayloadDto;
}

export class SyncSalesDto {
  @ApiProperty({ description: 'Stable per-device id (recorded on each synced Sale + audit)' })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  deviceId!: string;

  @ApiProperty({
    type: [SyncSaleItemDto],
    description:
      'Offline sales, processed sequentially in array order, each in its own transaction. Max 50 per batch. Response is always 200 { results: [...] } when the batch itself is well-formed; per-item outcomes carry SYNCED/DUPLICATE/CONFLICT/REJECTED.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => SyncSaleItemDto)
  sales?: SyncSaleItemDto[];

  @ApiPropertyOptional({
    type: [SyncReturnItemDto],
    description:
      'Offline returns, processed after sales sequentially. Requires sale.refund permission per item. Conflicts (over-return/voided/already returned/unknown invoice) return CONFLICT for review, never dropped.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => SyncReturnItemDto)
  returns?: SyncReturnItemDto[];
}

export class CreateCustomerDto {
  @ApiProperty({ example: 'Rahim Uddin' })
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  name!: string;

  @ApiPropertyOptional({ example: '01712345678', description: 'Unique per business when present' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  phone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(160)
  email?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  address?: string;

  @ApiPropertyOptional({
    example: 5000,
    description: 'Baki credit limit in taka; 0 = no limit set',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  creditLimit?: number;

  @ApiPropertyOptional({ description: 'Phase 10 CRM group id (VIP/Wholesale/...)' })
  @IsOptional()
  @IsString()
  groupId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  area?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  city?: string;

  @ApiPropertyOptional({ example: '1990-05-17', description: 'Birthday YYYY-MM-DD' })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  birthday?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @ApiPropertyOptional({
    example: 1000,
    description: 'Opening baki balance owed at creation (becomes current balance)',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  openingBalance?: number;

  @ApiPropertyOptional({
    enum: ['RETAIL', 'WHOLESALE'],
    default: 'RETAIL',
    description: 'WHOLESALE = auto wholesale prices at POS',
  })
  @IsOptional()
  @IsEnum(['RETAIL', 'WHOLESALE'])
  priceTier?: 'RETAIL' | 'WHOLESALE';

  @ApiPropertyOptional({ example: 5, description: 'Personal POS discount percent 0-100' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  discountPercent?: number;
}

export class UpdateCustomerDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  name?: string;

  @ApiPropertyOptional({ description: 'Empty string clears' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  phone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(160)
  email?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  address?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  area?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  city?: string;

  @ApiPropertyOptional({ description: 'YYYY-MM-DD; empty string clears' })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  birthday?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @ApiPropertyOptional({ description: 'Empty string removes from group' })
  @IsOptional()
  @IsString()
  groupId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  creditLimit?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ enum: ['RETAIL', 'WHOLESALE'] })
  @IsOptional()
  @IsEnum(['RETAIL', 'WHOLESALE'])
  priceTier?: 'RETAIL' | 'WHOLESALE';

  @ApiPropertyOptional({ description: 'Personal POS discount percent 0-100' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  discountPercent?: number;
}

export class CreateCustomerGroupDto {
  @ApiProperty({ example: 'VIP' })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @ApiPropertyOptional({
    example: 5,
    description:
      'Auto POS invoice discount percent for group members (when no explicit invoice discount)',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  discountPercent?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class UpdateCustomerGroupDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  discountPercent?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class ListCustomersQueryDto {
  @ApiPropertyOptional({ description: 'Name/phone search' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @ApiPropertyOptional({ description: 'Phase 10: filter by customer group' })
  @IsOptional()
  @IsString()
  groupId?: string;

  @ApiPropertyOptional({ description: 'Phase 10: only customers with outstanding baki due' })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  dueOnly?: boolean;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize = 20;
}

export class CollectDueDto {
  @ApiProperty({ example: 500, description: 'Taka collected against the customer baki balance' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount!: number;

  @ApiPropertyOptional({ enum: PAYMENT_METHODS, default: 'CASH' })
  @IsOptional()
  @IsEnum(PAYMENT_METHODS)
  method?: PaymentMethodInput;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  reference?: string;

  @ApiPropertyOptional({ description: 'Phase 10: bank account to credit; method must be BANK' })
  @IsOptional()
  @IsString()
  bankAccountId?: string;
}
