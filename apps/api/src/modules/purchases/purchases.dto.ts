import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

/**
 * Phase 9 purchase/supplier contracts. Money inputs are taka numbers with
 * at most 2dp; the server converts to integer poisha and recomputes every
 * total from item quantity × unitCost — client totals are never accepted
 * (there is deliberately no total field in these DTOs).
 */
export const SUPPLIER_PAYMENT_METHODS = [
  'CASH',
  'CARD',
  'BANK',
  'BKASH',
  'NAGAD',
  'ROCKET',
] as const;
export type SupplierPaymentMethod = (typeof SUPPLIER_PAYMENT_METHODS)[number];

export class CreateSupplierDto {
  @ApiProperty({ example: 'Rahim Traders' })
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  name!: string;

  @ApiPropertyOptional({ example: 'Md. Rahim Uddin' })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  contactPerson?: string;

  @ApiPropertyOptional({
    example: '+8801712345678',
    description: 'Unique per business when present',
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  phone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  @MaxLength(190)
  email?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  address?: string;

  @ApiPropertyOptional({ description: 'Trade licence number' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  tradeLicense?: string;

  @ApiPropertyOptional({ description: 'TIN / BIN' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  tin?: string;

  @ApiPropertyOptional({
    example: 5000,
    description: 'Opening payable balance in taka (positive = shop already owes supplier)',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100000000)
  openingBalance?: number;
}

export class UpdateSupplierDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(160)
  contactPerson?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(32)
  phone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  @MaxLength(190)
  email?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  address?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  tradeLicense?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  tin?: string;

  @ApiPropertyOptional({ description: 'false archives the supplier (history kept)' })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateSupplierPromiseDto {
  @ApiPropertyOptional({ description: 'Promised payment date YYYY-MM-DD, null clears', nullable: true })
  @ValidateIf((o) => o.promisedPaymentDate !== null)
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  promisedPaymentDate?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @ValidateIf((o) => o.promisedPaymentNote !== null)
  @IsOptional()
  @IsString()
  @MaxLength(300)
  promisedPaymentNote?: string | null;
}

export class ListSuppliersQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @ApiPropertyOptional({ default: 50, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize = 50;
}

export class PurchaseItemInputDto {
  @ApiProperty()
  @IsString()
  productId!: string;

  @ApiPropertyOptional({ description: 'Variant of the product (variant-level stock)' })
  @IsOptional()
  @IsString()
  variantId?: string;

  @ApiPropertyOptional({ example: 10, description: 'Ordered quantity (base units for weight products)' })
  @IsOptional() @IsInt() @Min(1) @Max(1000000) quantity?: number;

  @ApiPropertyOptional({ example: 2, description: 'Phase 11 weight quantity in display unit (2 = 2 kg)' })
  @IsOptional() @IsNumber({ maxDecimalPlaces: 4 }) @Min(0.0001) quantityDecimal?: number;

  @ApiPropertyOptional({ example: 'kg' }) @IsOptional() @IsString() @MaxLength(20) displayUnit?: string;

  @ApiPropertyOptional({ type: [String], description: 'Phase 11 serial/IMEI list for receiveImmediately' })
  @IsOptional() @IsArray() @ArrayMaxSize(1000) @IsString({ each: true }) serialNos?: string[];

  @ApiProperty({
    example: 450.5,
    description: 'Unit cost in taka. Omit to snapshot the product/variant cost price.',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100000000)
  unitCost?: number;

  @ApiPropertyOptional({ example: 5, description: 'Line discount percent' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  discountPercent?: number;

  @ApiPropertyOptional({ description: 'Batch/lot number (pharmacy etc.)' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  batchNo?: string;

  @ApiPropertyOptional({ example: '2027-06-30', description: 'Expiry date YYYY-MM-DD' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  expiryDate?: string;
}

export class CreatePurchaseDto {
  @ApiProperty()
  @IsString()
  supplierId!: string;

  @ApiPropertyOptional({ description: 'Destination branch (exactly one of branchId/warehouseId)' })
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({
    description: 'Destination warehouse (exactly one of branchId/warehouseId)',
  })
  @IsOptional()
  @IsString()
  warehouseId?: string;

  @ApiProperty({ type: [PurchaseItemInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => PurchaseItemInputDto)
  items!: PurchaseItemInputDto[];

  @ApiPropertyOptional({ enum: ['DRAFT', 'ORDERED'], default: 'ORDERED' })
  @IsOptional()
  @IsEnum(['DRAFT', 'ORDERED'])
  status?: 'DRAFT' | 'ORDERED';

  @ApiPropertyOptional({
    default: false,
    description:
      'Direct purchase invoice: create + receive all goods in one transaction (status RECEIVED, stock updated, payable recognised).',
  })
  @IsOptional()
  @IsBoolean()
  receiveImmediately?: boolean;

  @ApiPropertyOptional({
    default: false,
    description: 'On receive, update product/variant cost price to the purchase unit cost.',
  })
  @IsOptional()
  @IsBoolean()
  updateCostPrice?: boolean;

  @ApiPropertyOptional({ description: 'Invoice-level discount percent (XOR discountAmount)' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  discountPercent?: number;

  @ApiPropertyOptional({ description: 'Invoice-level discount in taka (XOR discountPercent)' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100000000)
  discountAmount?: number;

  @ApiPropertyOptional({
    description: 'VAT/tax percent; defaults to business settings taxRatePercent',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  taxRatePercent?: number;

  @ApiPropertyOptional({ description: "Supplier's own invoice/chalan number" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  supplierInvoiceNo?: string;

  @ApiPropertyOptional({
    example: '2026-12-20',
    description:
      'Purchase/order date YYYY-MM-DD (Dhaka); defaults today. Backdating allowed for reports/aging.',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  purchasedAt?: string;

  @ApiPropertyOptional({ example: '2026-12-28', description: 'Expected delivery date YYYY-MM-DD' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  expectedDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class UpdatePurchaseDto {
  @ApiPropertyOptional({ description: 'Draft only: replace all items' })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => PurchaseItemInputDto)
  items?: PurchaseItemInputDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  supplierId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  warehouseId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  discountPercent?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100000000)
  discountAmount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  taxRatePercent?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  supplierInvoiceNo?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  expectedDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class ListPurchasesQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  supplierId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  warehouseId?: string;

  @ApiPropertyOptional({
    enum: ['DRAFT', 'ORDERED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED'],
  })
  @IsOptional()
  @IsEnum(['DRAFT', 'ORDERED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED'])
  status?: string;

  @ApiPropertyOptional({ enum: ['UNPAID', 'PARTIALLY_PAID', 'PAID'] })
  @IsOptional()
  @IsEnum(['UNPAID', 'PARTIALLY_PAID', 'PAID'])
  paymentStatus?: string;

  @ApiPropertyOptional({ example: '2026-12-01', description: 'Dhaka date from, inclusive' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-31', description: 'Dhaka date to, inclusive' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @ApiPropertyOptional({ default: 50, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize = 50;
}

export class ReceiveItemInputDto {
  @ApiProperty()
  @IsString()
  purchaseItemId!: string;

  @ApiProperty({ example: 5, description: 'Base units received (grams/ml for weight products)' })
  @IsInt()
  @Min(1)
  @Max(1000000)
  quantity!: number;

  @ApiPropertyOptional({ description: 'Phase 11 batch override for this receipt' })
  @IsOptional() @IsString() @MaxLength(80) batchNo?: string;

  @ApiPropertyOptional({ example: '2027-06-30' })
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) expiryDate?: string;

  @ApiPropertyOptional({ type: [String], description: 'Phase 11 serial/IMEI list (serial-tracked)' })
  @IsOptional() @IsArray() @ArrayMaxSize(1000) @IsString({ each: true }) serialNos?: string[];
}

export class ReceivePurchaseDto {
  @ApiProperty({
    type: [ReceiveItemInputDto],
    description: 'Omit/empty to receive everything still outstanding.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => ReceiveItemInputDto)
  items?: ReceiveItemInputDto[];

  @ApiPropertyOptional({
    default: false,
    description: 'Update product/variant cost price to the purchase unit cost for received lines.',
  })
  @IsOptional()
  @IsBoolean()
  updateCostPrice?: boolean;
}

export class ReturnItemInputDto {
  @ApiProperty()
  @IsString()
  purchaseItemId!: string;

  @ApiProperty({ example: 2 })
  @IsInt()
  @Min(1)
  @Max(1000000)
  quantity!: number;
}

export class CreatePurchaseReturnDto {
  @ApiProperty({ type: [ReturnItemInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => ReturnItemInputDto)
  items!: ReturnItemInputDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @ApiPropertyOptional({
    enum: SUPPLIER_PAYMENT_METHODS,
    description:
      'If the purchase was already paid beyond the reduced due, refund the excess via this method (Payment IN). Omit to keep the excess as supplier advance credit.',
  })
  @IsOptional()
  @IsEnum(SUPPLIER_PAYMENT_METHODS)
  refundMethod?: SupplierPaymentMethod;

  @ApiPropertyOptional({ description: 'Refund reference (bKash trx id, bank ref…)' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  reference?: string;

  @ApiPropertyOptional({ description: 'Phase 10: bank account to credit; refundMethod must be BANK' })
  @IsOptional()
  @IsString()
  bankAccountId?: string;
}

export class SupplierPaymentDto {
  @ApiProperty({ example: 10000, description: 'Amount paid to supplier, taka' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100000000)
  amount!: number;

  @ApiPropertyOptional({ enum: SUPPLIER_PAYMENT_METHODS, default: 'CASH' })
  @IsOptional()
  @IsEnum(SUPPLIER_PAYMENT_METHODS)
  method?: SupplierPaymentMethod;

  @ApiPropertyOptional({ description: 'bKash/Nagad trx id, bank reference, cheque no…' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  reference?: string;

  @ApiPropertyOptional({
    description:
      'Allocate to this purchase first (supplier endpoint). Remainder goes oldest-due-first; anything left is advance credit.',
  })
  @IsOptional()
  @IsString()
  purchaseId?: string;

  @ApiPropertyOptional({ description: 'Phase 10: bank account to debit; method must be BANK' })
  @IsOptional()
  @IsString()
  bankAccountId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class PurchaseReportQueryDto {
  @ApiPropertyOptional({
    example: '2026-12-01',
    description: 'Dhaka date from (default: 30 days ago)',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from?: string;

  @ApiPropertyOptional({
    example: '2026-12-31',
    description: 'Dhaka date to, inclusive (default today)',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to?: string;

  @ApiPropertyOptional({ description: 'Phase 13: limit to one branch destination' })
  @IsOptional()
  @IsString()
  branchId?: string;
}
