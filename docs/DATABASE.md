# ShopMaster Database Design

PostgreSQL + Prisma ORM. Schema source of truth:
[`packages/db/prisma/schema.prisma`](../packages/db/prisma/schema.prisma);
migrations in `packages/db/prisma/migrations/`. This document covers the
complete domain schema (Phase 3, migration
`20261224050137_phase3_complete_schema`) built on top of the Phase 0–2
tenancy/auth/catalog tables **without renaming or breaking them**.

## Name mapping (requested model → actual Prisma model)

Existing Phase 0–2 names are preserved because API code, tests and the
tenant-scoped client already depend on them. Nothing was renamed.

| Requested        | Prisma model       | Notes                                              |
| ---------------- | ------------------ | -------------------------------------------------- |
| User             | `User`             | Global login identity (not tenant-owned)           |
| Business         | `Tenant`           | The shop business; SaaS tenant root                |
| BusinessType     | `BusinessType`     | Platform lookup, seeded; `Tenant.businessTypeId`   |
| Branch           | `Branch`           | Outlet; stock/sales are branch-scoped              |
| Membership       | `Membership`       | User ↔ Tenant with one Role                        |
| Role             | `Role`             | Tenant-scoped, seeded per tenant                   |
| Permission       | `Permission`       | Global catalog (+ `RolePermission` join)           |
| Product          | `Product`          | Prices in integer poisha (see Money)               |
| ProductCategory  | `Category`         | Optional parent tree                               |
| ProductVariant   | `ProductVariant`   | Size/colour/pack; optional price overrides         |
| Brand            | `Brand`            | Tenant-scoped                                      |
| Unit             | `Unit`             | pcs/kg/litre/… seeded per tenant                   |
| Warehouse        | `Warehouse`        | Optional branch link; bulk stock                   |
| StockTransaction | `StockMovement`    | Append-only ledger (+ `BranchStock` cache)         |
| Customer         | `Customer`         | Baki/credit balance fields                         |
| Supplier         | `Supplier`         | Payable balance fields                             |
| Sale             | `Sale`             | Offline-POS `idempotencyKey`                       |
| SaleItem         | `SaleItem`         | Price/cost snapshots, `returnedQuantity` (Phase 7) |
| Purchase         | `Purchase`         | Supplier purchase / goods receipt                  |
| PurchaseItem     | `PurchaseItem`     | Batch/expiry fields for pharmacy                   |
| PurchaseReturn   | `PurchaseReturn`   | Phase 9 return header                              |
| Payment          | `Payment`          | IN/OUT, cash/bKash/Nagad/Rocket/card/bank/credit   |
| Expense          | `Expense`          | Categorised shop expenses                          |
| Employee         | `Employee`         | Staff record, optional login `User` link           |
| Subscription     | `Subscription`     | Tenant's SaaS subscription                         |
| SubscriptionPlan | `SubscriptionPlan` | Platform catalog, seeded (no `tenantId`)           |
| Invoice          | `Invoice`          | Sale invoice or subscription billing invoice       |
| Notification     | `Notification`     | In-app/email/SMS/push                              |
| AuditLog         | `AuditLog`         | Append-only; `tenantId` null = platform action     |

Supporting models not in the request list: `RolePermission`,
`MembershipBranch` (branch assignment), `RefreshToken` + `AuthToken`
(auth; Phase 4 added `User.emailVerifiedAt`, `RefreshToken.lastUsedAt`,
and hashed single-use verification/reset tokens — Super Admin is
`User.isPlatformAdmin`, operator-set only),
`BranchStock` (per-branch quantity cache), `WarehouseStock`
(per-warehouse quantity cache).

## ER diagram

Key attributes only (full columns in `schema.prisma`). `Tenant` = Business,
`Category` = ProductCategory, `StockMovement` = StockTransaction.

```mermaid
erDiagram
    BusinessType ||--o{ Tenant : "classifies"
    Tenant ||--o{ Branch : "has"
    Tenant ||--o{ Membership : "has"
    Tenant ||--o{ Role : "has"
    User ||--o{ Membership : "joins via"
    Role ||--o{ Membership : "assigned to"
    Role ||--o{ RolePermission : "grants"
    Permission ||--o{ RolePermission : "granted by"
    Membership ||--o{ MembershipBranch : "scoped to"
    Branch ||--o{ MembershipBranch : "allows"
    User ||--o{ RefreshToken : "owns"
    Tenant ||--o{ AuditLog : "audited in"
    User ||--o{ AuditLog : "acts in"

    Tenant ||--o{ Category : "has"
    Category ||--o{ Category : "parent of"
    Category ||--o{ Product : "contains"
    Tenant ||--o{ Brand : "has"
    Brand ||--o{ Product : "brands"
    Tenant ||--o{ Unit : "has"
    Unit ||--o{ Product : "measures"
    Tenant ||--o{ Product : "has"
    Product ||--o{ ProductVariant : "varies as"
    Branch ||--o{ BranchStock : "stocks"
    Product ||--o{ BranchStock : "stocked as"
    Branch ||--o{ StockMovement : "ledger for"
    Product ||--o{ StockMovement : "ledger for"
    Tenant ||--o{ Warehouse : "has"
    Branch |o--o{ Warehouse : "hosts"
    Warehouse ||--o{ WarehouseStock : "stocks"
    Product ||--o{ WarehouseStock : "stocked as"

    Tenant ||--o{ Customer : "has"
    Tenant ||--o{ Supplier : "has"
    Branch ||--o{ Sale : "sells at"
    Customer |o--o{ Sale : "buys in"
    Membership |o--o{ Sale : "cashier of"
    Sale ||--|{ SaleItem : "contains"
    Product ||--o{ SaleItem : "sold as"
    ProductVariant |o--o{ SaleItem : "sold as"
    Supplier |o--o{ Purchase : "supplies"
    Branch |o--o{ Purchase : "receives at"
    Warehouse |o--o{ Purchase : "receives at"
    Purchase ||--|{ PurchaseItem : "contains"
    Product ||--o{ PurchaseItem : "bought as"
    ProductVariant |o--o{ PurchaseItem : "bought as"
    Sale |o--o{ Payment : "paid by"
    Purchase |o--o{ Payment : "paid by"
    Customer |o--o{ Payment : "pays"
    Supplier |o--o{ Payment : "paid to"
    Expense |o--o{ Payment : "settled by"
    Tenant ||--o{ Expense : "has"
    Branch |o--o{ Expense : "incurred at"
    Tenant ||--o{ Employee : "employs"
    Branch |o--o{ Employee : "works at"
    User |o--o{ Employee : "login for"

    SubscriptionPlan ||--o{ Subscription : "subscribed as"
    Tenant ||--o{ Subscription : "subscribes"
    Subscription |o--o{ Invoice : "billed by"
    Sale |o--|| Invoice : "invoiced as"
    Tenant ||--o{ Invoice : "has"
    Tenant ||--o{ Notification : "has"
    User |o--o{ Notification : "notified"

    Tenant {
        string id PK
        string name
        string slug UK
        enum shopType
        string businessTypeId FK
        enum status
        string timezone
        string currency
    }
    BusinessType {
        string id PK
        string code UK
        string name
        json featureFlags
    }
    User {
        string id PK
        string email UK
        string phone UK
        string passwordHash
        string fullName
    }
    Branch {
        string id PK
        string tenantId FK
        string code "unique per tenant"
        boolean isMain
        datetime deletedAt
    }
    Membership {
        string id PK
        string tenantId FK
        string userId FK
        string roleId FK
        enum status
    }
    Role {
        string id PK
        string tenantId FK
        string slug "unique per tenant"
    }
    Permission {
        string id PK
        string key UK
    }
    Category {
        string id PK
        string tenantId FK
        string parentId FK
        string name "unique per tenant"
        datetime deletedAt
    }
    Brand {
        string id PK
        string tenantId FK
        string name "unique per tenant"
        datetime deletedAt
    }
    Unit {
        string id PK
        string tenantId FK
        string shortCode "unique per tenant"
    }
    Product {
        string id PK
        string tenantId FK
        string categoryId FK
        string brandId FK
        string unitId FK
        string sku "unique per tenant"
        string barcode "unique per tenant"
        int costPricePoisha
        int salePricePoisha
        boolean trackStock
        int reorderLevel
        datetime deletedAt
    }
    ProductVariant {
        string id PK
        string tenantId FK
        string productId FK
        string sku "unique per tenant"
        string barcode "unique per tenant"
        decimal salePrice "nullable override"
        json attributes
        datetime deletedAt
    }
    Warehouse {
        string id PK
        string tenantId FK
        string branchId FK
        string code "unique per tenant"
        datetime deletedAt
    }
    BranchStock {
        string id PK
        string tenantId FK
        string branchId FK
        string productId FK
        int quantity
    }
    WarehouseStock {
        string id PK
        string tenantId FK
        string warehouseId FK
        string productId FK
        int quantity
    }
    StockMovement {
        string id PK
        string tenantId FK
        string branchId FK
        string productId FK
        enum type
        int quantityDelta
        int balanceAfter
        string referenceType
        string referenceId
    }
    Customer {
        string id PK
        string tenantId FK
        string phone "unique per tenant"
        decimal creditLimit
        decimal currentBalance "baki receivable"
        datetime deletedAt
    }
    Supplier {
        string id PK
        string tenantId FK
        string phone "unique per tenant"
        decimal currentBalance "payable"
        datetime deletedAt
    }
    Sale {
        string id PK
        string tenantId FK
        string branchId FK
        string customerId FK
        string cashierMembershipId FK
        string invoiceNo "unique per tenant"
        string idempotencyKey "unique per tenant"
        enum status
        enum paymentStatus
        decimal totalAmount
        decimal paidAmount
        decimal dueAmount
        datetime soldAt
        datetime deletedAt
    }
    SaleItem {
        string id PK
        string tenantId FK
        string saleId FK
        string productId FK
        string variantId FK
        int quantity
        decimal unitPrice "snapshot"
        decimal costPrice "snapshot"
        decimal lineTotal
    }
    Purchase {
        string id PK
        string tenantId FK
        string supplierId FK
        string branchId FK
        string warehouseId FK
        string purchaseNo "unique per tenant"
        enum status
        enum paymentStatus
        decimal totalAmount
        decimal dueAmount
        datetime purchasedAt
        datetime deletedAt
    }
    PurchaseItem {
        string id PK
        string tenantId FK
        string purchaseId FK
        string productId FK
        string variantId FK
        int quantity
        int receivedQuantity
        decimal unitCost
        decimal lineTotal
        string batchNo
        datetime expiryDate
    }
    Payment {
        string id PK
        string tenantId FK
        enum direction
        enum method
        decimal amount
        string saleId FK
        string purchaseId FK
        string customerId FK
        string supplierId FK
        string expenseId FK
        datetime paidAt
    }
    Expense {
        string id PK
        string tenantId FK
        string branchId FK
        enum category
        decimal amount
        datetime expenseDate
        datetime deletedAt
    }
    Employee {
        string id PK
        string tenantId FK
        string branchId FK
        string userId FK
        string phone "unique per tenant"
        decimal salary
        datetime deletedAt
    }
    SubscriptionPlan {
        string id PK
        string code UK
        decimal priceMonthly
        decimal priceYearly
        int trialDays
        json limits
        json features
    }
    Subscription {
        string id PK
        string tenantId FK
        string planId FK
        enum status
        datetime currentPeriodEnd
        datetime trialEndsAt
    }
    Invoice {
        string id PK
        string tenantId FK
        string saleId FK "unique"
        string subscriptionId FK
        string invoiceNo "unique per tenant"
        enum status
        decimal totalAmount
        decimal dueAmount
        datetime issuedAt
    }
    Notification {
        string id PK
        string tenantId FK
        string userId FK
        string type
        enum severity
        enum channel
        enum status
        string entityType
        string entityId
        string dedupeKey
        string recipientKey
        datetime readAt
    }
    NotificationPreference {
        string id PK
        string tenantId FK
        string userId FK
        string recipientKey
        string type
        boolean inAppEnabled
        boolean emailEnabled
    }
    AuditLog {
        string id PK
        string tenantId FK "nullable = platform"
        string actorUserId FK
        string action
        string entityType
        string entityId
        json metadata
    }
```

## Model reference

| Model                 | Tenant-owned      | Soft delete              | Key uniques / indexes                                                                               |
| --------------------- | ----------------- | ------------------------ | --------------------------------------------------------------------------------------------------- |
| `Tenant` (Business)   | root              | status lifecycle         | `slug` unique; `status`, `businessTypeId` idx                                                       |
| `BusinessType`        | platform          | `isActive`               | `code` unique                                                                                       |
| `User`                | platform identity | —                        | `email`, `phone` unique                                                                             |
| `Branch`              | yes               | `deletedAt`              | `(tenantId, code)` unique; `(tenantId, deletedAt)`                                                  |
| `Membership`          | yes               | status                   | `(tenantId, userId)` unique                                                                         |
| `Role` / `Permission` | yes / platform    | —                        | `(tenantId, slug)` / `key` unique                                                                   |
| `Category`            | yes               | `isActive` + `deletedAt` | `(tenantId, name)` unique                                                                           |
| `Brand`               | yes               | `isActive` + `deletedAt` | `(tenantId, name)` unique                                                                           |
| `Unit`                | yes               | —                        | `(tenantId, shortCode)` unique                                                                      |
| `Product`             | yes               | `isActive` + `deletedAt` | `(tenantId, sku)`, `(tenantId, barcode)` unique                                                     |
| `ProductVariant`      | yes               | `isActive` + `deletedAt` | `(tenantId, sku)`, `(tenantId, barcode)` unique                                                     |
| `Warehouse`           | yes               | `isActive` + `deletedAt` | `(tenantId, code)` unique                                                                           |
| `BranchStock`         | yes               | —                        | `(branchId, productId)` unique                                                                      |
| `WarehouseStock`      | yes               | —                        | `(warehouseId, productId)` unique                                                                   |
| `StockMovement`       | yes               | never (append-only)      | `(tenantId, branchId, productId, createdAt)`                                                        |
| `Customer`            | yes               | `isActive` + `deletedAt` | `(tenantId, phone)` unique                                                                          |
| `Supplier`            | yes               | `isActive` + `deletedAt` | `(tenantId, phone)` unique                                                                          |
| `Sale`                | yes               | `deletedAt`              | `(tenantId, invoiceNo)`, `(tenantId, idempotencyKey)` unique; branch/status/customer/device + `soldAt` idx |
| `SaleItem`            | yes               | — (follows Sale)         | `(tenantId, saleId)`, `(tenantId, productId)`                                                       |
| `Purchase`            | yes               | `deletedAt`              | `(tenantId, purchaseNo)` unique; supplier/branch/status + date idx                                  |
| `PurchaseItem`        | yes               | — (follows Purchase)     | `(tenantId, purchaseId)`, `(tenantId, productId)`                                                   |
| `Payment`             | yes               | — (ledger-like)          | `(tenantId, paidAt)`, direction/method, sale/purchase/customer/supplier idx                         |
| `Expense`             | yes               | `deletedAt`              | `(tenantId, category, expenseDate)`, branch + date                                                  |
| `Employee`            | yes               | `isActive` + `deletedAt` | `(tenantId, phone)` unique                                                                          |
| `SubscriptionPlan`    | platform          | `isActive`               | `code` unique                                                                                       |
| `Subscription`        | yes               | status lifecycle         | `(tenantId, status)`, `(status, currentPeriodEnd)`                                                  |
| `Invoice`             | yes               | status (`VOID`)          | `(tenantId, invoiceNo)` unique, `saleId` unique                                                     |
| `Notification`        | yes               | status lifecycle         | `(tenantId, recipientKey, dedupeKey)` unique; `(tenantId, userId, status, createdAt)`              |
| `NotificationPreference` | yes            | —                        | `(tenantId, recipientKey, type)` unique                                                             |
| `AuditLog`            | yes (nullable)    | never (append-only)      | `(tenantId, createdAt)`, `(actorUserId, createdAt)`                                                 |

Nullable unique columns (`sku`, `barcode`, `phone`, `idempotencyKey`, …)
follow PostgreSQL semantics: multiple `NULL`s are allowed, non-null values
must be unique per tenant.

## Tenancy & isolation rules

- Every business-owned row carries `tenantId`; composite uniques include
  `tenantId`; indexes on tenant tables lead with `tenantId`.
- Platform-level tables have no `tenantId`: `BusinessType`,
  `SubscriptionPlan`, `Permission`, `User`, `Tenant` itself.
- Application access goes through `tenantScopedClient(tenantId)`
  (`packages/db/src/index.ts`), where `tenantId` comes **only** from the
  verified JWT. All Phase 3 tenant-owned models are registered in
  `TENANT_OWNED_MODELS`; the extension force-injects `tenantId` and rejects
  bare-id `findUnique`/`update`/`delete` on tenant models.
- Child rows (`SaleItem`, `PurchaseItem`) also carry `tenantId` so scoping
  never depends on a join.
- PostgreSQL RLS remains a documented TODO (needs non-owner role + pooler
  strategy per environment); isolation is enforced by the scoped client +
  cross-tenant integration tests meanwhile.
- Foreign keys: tenant children `ON DELETE CASCADE` from `Tenant`;
  optional references (customer, supplier, brand, category, cashier, …)
  `ON DELETE SET NULL` so history survives; `SaleItem.product` /
  `PurchaseItem.product` restrict deletion of products with history
  (archive via `isActive`/`deletedAt` instead).

## Branch-level inventory

- `BranchStock` is the sellable quantity per branch+product; it is a cache
  whose invariant is `quantity == SUM(StockMovement.quantityDelta) ==
last balanceAfter`, maintained in row-locked transactions (Phase 2).
  Since Phase 8 the identity is (location, product, variant) — see
  "Phase 8 additions" below.
- `StockMovement` (StockTransaction) is the append-only ledger: rows are
  never updated/deleted; corrections are new `ADJUSTMENT_*` rows. Sales
  write `SALE` / `RETURN_IN` movements with `referenceType`/`referenceId`
  pointing at the document.
- `Warehouse` + `WarehouseStock` hold bulk stock separately; transfers
  between any branch/warehouse pair write `TRANSFER_OUT`/`TRANSFER_IN`
  movements (Phase 8).

## Money convention

Two exact representations coexist, deliberately:

- **Phase 2 catalog:** `Product.costPricePoisha` / `salePricePoisha` are
  integer poisha (1 BDT = 100 poisha). Exact, verified, and already used by
  API/web (`parseTakaToPoisha`, `formatBDT` in `@shopmaster/shared`).
  Changing them now would break shipped behaviour for no correctness gain.
- **Phase 3 transactional models:** `Decimal(14,2)` BDT (taka) for
  Sale/Purchase/Payment/Expense/Customer/Supplier/Employee/Subscription/
  Invoice amounts and variant price overrides — as requested, and matching
  how invoices/baki ledgers are presented.

Conversion is exact: `taka = poisha / 100`, `poisha = round(taka * 100)`.
The API layer must convert at the boundary (e.g. POS reads
`salePricePoisha`, writes `SaleItem.unitPrice` as Decimal taka) and must
never use JS floats for money — Prisma `Decimal` / integer poisha only.
Future unification (all-Decimal or all-poisha) is possible in one migration
once POS/purchasing services exist and can be tested against it.

## Timestamps & soft deletion

- `createdAt` / `updatedAt` on every model (join tables and append-only
  ledgers have `createdAt` only where `updatedAt` is meaningless).
- All timestamps are stored in **UTC**. Prisma `DateTime` maps to
  PostgreSQL `timestamp(3)`; Prisma always writes UTC instants and the app
  must treat values as UTC, converting to `Asia/Dhaka` only for display and
  business-date grouping (`Tenant.timezone`).
- Soft deletion: `deletedAt` on Branch, Category, Brand, Product,
  ProductVariant, Warehouse, Customer, Supplier, Sale, Purchase, Expense,
  Employee. Existing archive flows still use `isActive` (Phase 2 behaviour
  unchanged); service layers adopt `deletedAt` filtering as each module is
  built — query behaviour was **not** silently changed in this phase.
- Append-only tables (`StockMovement`, `AuditLog`, `Payment`) are never
  soft-deleted; corrections are compensating rows.

## Migrations & seed

```bash
pnpm db:migrate     # prisma migrate dev (create + apply, local dev)
pnpm db:deploy      # prisma migrate deploy (apply committed migrations)
pnpm db:seed        # idempotent platform seed (safe to re-run)
pnpm --filter @shopmaster/db db:validate   # schema validation
```

Seed (`packages/db/prisma/seed.ts`, upserts by unique `code`):

- 11 canonical `BusinessType` categories (Phase 5: GROCERY, PHARMACY,
  CLOTHING, ELECTRONICS, COSMETICS, RESTAURANT, MOBILE_SHOP, SUPER_SHOP,
  HARDWARE, BOOK_SHOP, OTHER) with feature flags; legacy GENERAL/FASHION
  lookup rows are deactivated by the seed. (Previously: 8 rows matching
  the `ShopType` enum (GENERAL, GROCERY,
  PHARMACY, FASHION, ELECTRONICS, HARDWARE, COSMETICS, OTHER) with feature
  flags (e.g. pharmacy `batchExpiry`, fashion `variants`); also backfills
  `Tenant.businessTypeId` from the legacy `shopType` enum.
- 3 `SubscriptionPlan` rows: `FREE` (trial, ৳0), `BASIC` (৳499/mo,
  ৳4,990/yr), `PRO` (৳999/mo, ৳9,990/yr) with `limits`/`features` JSON.
  Prices are launch placeholders — adjust before billing goes live.

Migration history: `20261224000000_init` (tenancy/auth/RBAC),
`20261224045138_phase2_catalog_inventory`,
`20261224050137_phase3_complete_schema` (18 new tables, `deletedAt`/
`brandId`/`businessTypeId` columns, 49 FKs, per-tenant uniques/indexes).

## Deferred / not in schema yet

- Batch/expiry stock lots (fields exist on `PurchaseItem`; lot-level stock
  table lands with pharmacy inventory), serial/IMEI tracking,
  customer/supplier ledger entry tables (balances are cached columns
  until baki/payable modules post `Payment` rows against them), tax/VAT
  rate tables (amounts stored per document), file attachments (S3 keys),
  platform admin/billing provider fields (SSLCommerz etc. in billing phase).

## Phase 5 additions (multi-tenant businesses)

Migration `20261224052756_phase5_multi_tenant_businesses_invitations`:

- `Tenant` profile fields: `logoUrl` (URL string; upload/R2 deferred),
  `phone`, `email`, `addressLine`, `city`, `district`, and `settings` JSON
  (validated keys only at the API boundary: currency/timezone/invoicePrefix/
  taxRatePercent/receiptFooter/lowStockAlerts, merged over
  `DEFAULT_BUSINESS_SETTINGS` in `@shopmaster/shared`).
- `Branch.isActive` — deactivation is soft (`isActive=false` + `deletedAt`);
  main/last-active branch deactivation is blocked in the service layer.
- `Invitation` (tenant-owned, in `TENANT_OWNED_MODELS`): `email`, `roleId`
  FK, `branchIds` JSON array (re-validated at accept), `tokenHash` unique
  (SHA-256; raw token only in the email link), `status`
  PENDING/ACCEPTED/EXPIRED/REVOKED, `invitedByMembershipId` scalar (history
  survives membership removal), `expiresAt` (7 days), `acceptedAt`,
  `acceptedByUserId`. Indexes lead with `tenantId`
  (`[tenantId,status,createdAt]`, `[tenantId,email,status]`). A new pending
  invite for the same tenant+email revokes the previous one (resend).
- Business categories: `BusinessType` seed now holds the 11 canonical
  categories; `Tenant.businessTypeId` is the source of truth and the legacy
  `Tenant.shopType` enum is kept in sync via
  `LEGACY_SHOP_TYPE_BY_CATEGORY` (e.g. CLOTHING→FASHION,
  MOBILE_SHOP→ELECTRONICS, RESTAURANT/SUPER_SHOP/BOOK_SHOP→GENERAL).
- Multiple businesses per user need no schema change: `Membership`
  (unique `[tenantId,userId]`) already models it. Switching re-verifies
  membership server-side before minting a JWT for the target tenant;
  `RefreshToken.tenantId` is re-pointed on switch so refresh restores the
  active business.

## Phase 7 additions (POS & billing)

Migration `20261224055547_phase7_pos_billing` adds:

- `TenantCounter` — per-tenant monotonic counters (`key = 'INVOICE'`),
  unique `(tenantId, key)`, incremented under `SELECT … FOR UPDATE`
  inside the sale transaction so invoice numbers
  (`<invoicePrefix>-000001`) never collide and rollbacks leave no gaps.
- `SaleReturn` — one accepted return event: total `amount`, `dueReduced`
  (applied to sale due / customer baki first), `refundAmount` paid out via
  a Payment OUT row, `refundMethod`, reason and a JSON snapshot of the
  returned lines. Tenant-owned, indexed `(tenantId, saleId, createdAt)`.
- `Sale.idempotencyPayloadHash` — SHA-256 of the canonical create-sale
  payload; same `(tenantId, idempotencyKey)` with a different hash is a
  409, identical replay returns the original sale.
- `Sale.taxRatePercent`, `Sale.changeAmount` (cash change, never a
  payment), `Sale.returnedAmount` (cumulative return value) and
  `SaleItem.returnedQuantity` (returnable = quantity − returnedQuantity).

Both new tables are in `TENANT_OWNED_MODELS`. Stock effects of sales,
returns and voids are ordinary append-only `StockMovement` rows
(`SALE` / `RETURN_IN`) so `BranchStock.quantity` always equals the ledger
sum. See README Phase 7 for formulas and settlement order.

## Phase 8 additions (inventory & product management)

Migration `20261224062112_phase8_inventory`:

- **Variant-level stock.** `variantId` (nullable FK) added to
  `BranchStock`, `WarehouseStock` and `StockMovement`; `StockMovement`
  also gains `warehouseId` and `branchId` becomes nullable — exactly one
  of branch/warehouse is set per movement. Stock identity is
  (location, product, variant): null variant = product-level row/ledger,
  set variant = that variant's own. Variant operations never touch the
  product-level row or sibling variants; the ledger invariant
  (`quantity == SUM(deltas) == last balanceAfter`) holds per identity.
- **Partial unique indexes** (raw SQL in the migration) replace the old
  `@@unique([branchId, productId])` / `@@unique([warehouseId, productId])`:
  `(branchId, productId) WHERE variantId IS NULL` +
  `(branchId, productId, variantId) WHERE variantId IS NOT NULL` (same for
  warehouse). A plain unique including `variantId` cannot prevent
  duplicate product-level rows because Postgres treats NULLs as distinct.
  Prisma schema keeps plain `@@index`es; services find-or-create via
  INSERT … ON CONFLICT (partial predicate) DO NOTHING + row lock
  (`apps/api/src/common/stock-ledger.ts`).
- `StockMovementType` gains `STOCK_IN` / `STOCK_OUT` (explicit stock
  in/out at branch or warehouse, distinct from signed adjustments).
- `StockTransfer` + `StockTransferItem` (tenant-owned, in
  `TENANT_OWNED_MODELS`): `fromType/toType` (`BRANCH|WAREHOUSE` enum) +
  scalar `fromId/toId` (history survives location archival; both sides
  tenant-validated in the service), `status`, `note`,
  `createdByMembershipId` scalar. Ledger rows carry
  `referenceType='STOCK_TRANSFER'`, `referenceId`=transfer id. A transfer
  is one transaction — insufficient source stock rolls back everything.
- `Product.wholesalePricePoisha` (nullable int), `imageUrl`, `images`
  (JSON gallery). `ProductVariant` gains exact poisha overrides
  (`salePricePoisha`/`costPricePoisha`/`wholesalePricePoisha`, backfilled
  from the Decimal columns in the migration) plus `wholesalePrice`
  Decimal; poisha is authoritative, Decimal columns stay synced
  (poisha / 100). Variant size/color live in `attributes` JSON.
- `SaleItem.priceType` (`RETAIL|WHOLESALE`, default RETAIL). Wholesale
  price chain: variant wholesale ?? product wholesale ?? retail;
  wholesale lines require the `sale.discount` permission.
- Business setting `allowNegativeStock` (default false) in
  `Tenant.settings` / `DEFAULT_BUSINESS_SETTINGS`: when false, adjust /
  stock-out / transfer / POS reject below-zero balances with 422.

## Phase 9 — purchase & supplier notes

Migration `20261224074000_phase9_purchase_supplier` adds:
`PurchaseStatus.PARTIALLY_RECEIVED`, `StockMovementType.PURCHASE_RETURN`,
`Supplier.tradeLicense/tin`, `Purchase.expectedDate/taxRatePercent/
receivedValue/returnedAmount`, `PurchaseItem.returnedQuantity`, the
`PurchaseReturn` table, and `purchase.return`/`purchase.pay` permission
grants for existing tenants' system roles.

Accrual invariant: `Purchase.dueAmount = max(receivedValue -
returnedAmount - paidAmount, 0)` where received/returned values are the
proportional (invoice-discount + tax allocated) value of goods received /
sent back — see README "Phase 9" for the exact formulas.
`Supplier.currentBalance = openingBalance + Σ recognised − Σ(payments
OUT − refunds IN)`; negative means advance paid. Unallocated advance is
derived as `Σ payments net − Σ Purchase.paidAmount` and auto-allocated
on goods receiving. Purchases are not expenses (COGS is charged at sale
time), so dashboard profit never double-counts purchasing.

## Phase 10 — accounting, CRM & employee notes

Migration `20261224080000_phase10_accounting_crm_employees` adds tables
`ExpenseCategory`, `IncomeEntry`, `BankAccount`, `CustomerGroup`,
`Attendance`, `SalaryPayment`; enums `FinancialEntryStatus`
(POSTED/VOID), `AttendanceStatus`, `SalaryEntryType`, `SalaryType`;
columns `Expense.categoryId/paymentMethod/bankAccountId/attachmentUrl/
status/voidedAt/voidReason`, `Payment.bankAccountId`,
`Customer.groupId/area/city/birthday/note`,
`Employee.membershipId/department/address/nid/salaryType`; and the nine
Phase 10 permissions with role grants for existing tenants. The legacy
expense-category enum type is renamed `LegacyExpenseCategory` in
PostgreSQL because a table and a type cannot share the name
`ExpenseCategory`; the Prisma enum keeps the `@@map` so existing
`Expense.category` values are untouched and stay synced from the
category name.

Invariants: `BankAccount.currentBalance = openingBalance + Σ tracked
BANK movements` (maintained transactionally with row locks; BANK rows
without `bankAccountId` are untracked legacy recording).
`Customer.currentBalance` reconciles with the customer-ledger formula
in README Phase 10. `Attendance` is unique per `(employeeId, date)`
(Dhaka business date stored as date). `SalaryPayment` cash entries
reference their generated `Expense` + `Payment`; voiding flips all to
VOID/reversal rather than deleting. `Employee.membershipId` is unique
(one login ↔ one employee profile) and must belong to the same tenant.

## Phase 11 — specialized module notes

Migration `20261224090000_phase11_specialized_modules` adds tables
`StockBatch`, `SerialUnit`, `RestaurantTable`, `RestaurantOrder`,
`RestaurantOrderItem`; enums `SerialStatus`, `RestaurantTableStatus`,
`RestaurantOrderType`, `RestaurantOrderStatus`,
`RestaurantOrderItemStatus`; columns
`Product.genericName/strength/dosageForm/trackBatchExpiry/sellByWeight/
baseUnitCode/displayUnitCode/isMenuItem/menuAvailable/trackSerial/
warrantyMonths`, `Unit.baseUnitId/factorToBase` (custom conversion),
`SaleItem.displayQuantity/displayUnit/costTotalPoisha/batchAllocations/
serialNos`, `PurchaseItem.displayQuantity/displayUnit`,
`StockMovement.batchId` (provenance); and the five `restaurant.*`
permissions with role grants for existing tenants.

Invariants: for a batch-tracked product at a branch, Σ `StockBatch.quantity`
equals `BranchStock.quantity` for that product/variant (unbatched legacy
stock is the null-batch remainder; FEFO deduction and returns maintain
the lots inside the sale transaction). Weight products store stock and
`SaleItem.quantity` in integer base units (g/ml/pcs) with the display
quantity/unit and exact `costTotalPoisha` snapshotted — COGS reporting
prefers `costTotalPoisha`. `SerialUnit.serialNo` is unique per tenant;
a unit is SOLD only with `saleId/saleItemId/soldAt/warrantyExpiresAt`
set, and returns flip it back to IN_STOCK keeping provenance.
`RestaurantOrder.saleId` is set exactly when status becomes BILLED and
points at the shared-service Sale (invoice/stock/payments live there,
never duplicated); table code is unique per `(tenantId, branchId)`.
Feature resolution (category → BusinessType flags → tenant
`settings.features` override) is application-level; no feature table.


## Phase 12 — subscription / super-admin notes

Migration `20261224100000_phase12_subscription_super_admin_gateways` adds
`BillingPayment` (tenant-owned; `tranId` unique idempotency key, gateway,
amount/currency, status PENDING/PAID/FAILED/REFUNDED, period snapshot,
`manual` + `recordedByUserId` for Super Admin manual collections,
`rawResponse` verification payload), `Subscription.cancelAtPeriodEnd/
pendingPlanId/pendingCycle`, billing fields on `Invoice`
(`planCode/billingCycle/gateway/periodStart/periodEnd`, statuses
PENDING/FAILED/REFUNDED added), and `User.disabledAt`. It seeds
Starter/Basic/Business/Enterprise plans (annual = 10× monthly, limits
`maxBranches/maxUsers/maxProducts/maxWarehouses`, -1 = unlimited),
deactivates FREE/PRO (subscriptions remapped FREE→Starter, PRO→Business),
and backfills tenants without a subscription as ACTIVE Business +30 days.
Tenant suspension reuses `Tenant.status=SUSPENDED`. A `BillingPayment`
becomes PAID only via server-side gateway verification or audited manual
recording; MRR is computed from ACTIVE subscriptions (annual price/12),
revenue from PAID billing payments. See `docs/PAYMENTS.md`.

## Phase 13 — notification / reporting notes

Migration `20261224110000_phase13_notifications_reports` extends
`Notification` with `severity` (`NotificationSeverity` INFO/WARNING/
CRITICAL), `entityType/entityId` (deep-link target), `dedupeKey`,
`recipientKey` (`userId` or the literal `tenant`) and a unique
`(tenantId, recipientKey, dedupeKey)` constraint — scheduled digests use
date-bucketed dedupe keys (`low-stock-digest:YYYY-MM-DD`, …) and
`INSERT ... ON CONFLICT DO NOTHING`, so reruns never duplicate and never
abort a surrounding sale/stock transaction. It adds
`NotificationPreference` (tenant-owned; `recipientKey` = userId for a
personal override or `tenant` for shop defaults, unique
`(tenantId, recipientKey, type)`, `inAppEnabled` default true,
`emailEnabled` default false) and the `report.view` permission
(backfilled to owner/admin/manager/accountant/viewer system roles;
cashiers do not get it). Notification types: `LOW_STOCK`,
`PRODUCT_EXPIRY`, `CUSTOMER_DUE`, `SUPPLIER_DUE`, `SUBSCRIPTION_EXPIRY`,
`PAYMENT_RECEIVED`, `EMPLOYEE_ACTIVITY` (plus legacy auth types).
Channel/status: IN_APP rows are UNREAD/READ; EMAIL rows are SENT only
when SMTP actually delivered, otherwise FAILED — without SMTP no email
row is created for Phase 13 notifications and legacy auth-email records
are FAILED, never fake-SENT. Reports add no tables: they aggregate the
existing Sale/Purchase/StockMovement/Attendance/SalaryPayment ledgers
with Dhaka-date bucketing (see README Phase 13 for definitions).

## Phase 14 — offline POS notes

Migration `20261224120000_phase14_offline_pos` adds three nullable columns
to `Sale` (no new tables; `TENANT_OWNED_MODELS` unchanged) plus index
`(tenantId, deviceId)`:

- `Sale.deviceId` — stable per-device id that captured the sale offline.
- `Sale.clientCreatedAt` — on-device completion time; the same instant is
  stored as `soldAt`, so dashboard/report date bucketing reflects when
  the sale actually happened, not when it synced.
- `Sale.supersedesKey` — idempotency key of the conflicted outbox entry
  this sale replaces (after a stock CONFLICT the client edits quantities
  and resubmits under a NEW key; the superseded key never created a sale).

Online sales leave all three null. Offline replay
(`POST /api/v1/sales/sync`, max 50/batch, sequential) goes through the
same `SalesService.create` transaction as online POS, so invoice
sequence, stock ledger, credit limits and the
`(tenantId, idempotencyKey)` unique + payload-hash rules are identical:
identical replay = DUPLICATE (original sale, no double stock), same key
with a different payload = REJECTED 409-code, insufficient stock =
CONFLICT with structured `conflictDetails` and no sale row, entries
>5 min in the future or >30 days old = REJECTED. `forceOversell`
(manager/owner role + `sale.discount` + reason) bypasses the
negative-stock block for that sale only and writes a
`sale.offline_sync.force` audit row inside the sale transaction; every
sync outcome is audit-logged (`sale.offline_sync`,
`sale.offline_sync.conflict`, `sale.offline_sync.rejected`). The global
subscription guard blocks the whole sync batch with 402 on an
expired/cancelled subscription, exactly like an online sale write.

`GET /api/v1/pos/snapshot?branchId=` serves the offline catalog:
active products (cap 10,000) with product-level branch stock and
per-variant stock, resolved wholesale poisha, active customers
(cap 5,000) with baki balance/credit limit/group discount, and POS
settings. `snapshotVersion` is an optimistic change token (hash of
counts/max `updatedAt`/sums of the feeding tables + branch stock +
settings, computed before rows are fetched); sending it back as
`?since=` returns `{ unchanged: true }` without products/customers when
nothing changed.
