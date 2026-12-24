# ShopMaster

Commercial multi-tenant SaaS for managing different types of shops in Bangladesh
(grocery, pharmacy, fashion, electronics, hardware, cosmetics, general retail):
POS (offline-first), inventory, purchasing, customer baki/credit ledger, expenses,
reports, and subscription billing.

**Plan & locked stack:** see [`docs/IMPLEMENTATION_PLAN.md`](docs/IMPLEMENTATION_PLAN.md).
**Database design + ER diagram:** [`docs/DATABASE.md`](docs/DATABASE.md).
The stack must not change without owner approval. Version pins: [`docs/adr/0001`](docs/adr/0001-locked-stack-and-versions.md).

## Stack

- **Frontend:** Next.js (App Router), TypeScript, Tailwind CSS, shadcn/ui — Vercel
- **Backend:** NestJS, TypeScript, REST API (`/api/v1`) — Railway / Render / VPS
- **Database:** PostgreSQL + Prisma · **Cache/queues:** Redis + BullMQ (separate worker process)
- **Auth:** Passport, JWT access tokens + refresh-token rotation · **RBAC** with branch scoping
- **Frontend state:** Zustand + TanStack Query · **Validation:** Zod (web), class-validator (api)
- **Offline POS:** IndexedDB + Dexie.js + Service Workers · **Storage:** S3-compatible
- **Testing:** Vitest, Jest, Playwright

## Repository layout

```
apps/web          Next.js app (marketing, dashboard, POS)
apps/api          NestJS modular monolith (HTTP REST API, Swagger at /api/docs)
apps/worker       NestJS + BullMQ background worker (separate process)
packages/db       Prisma schema, migrations, client
packages/shared   Enums, permission catalog, money utils (integer poisha)
packages/config   Env validation + Redis connection factory (api + worker)
e2e               Playwright tests
docs              Implementation plan + ADRs
```

## Getting started

Requirements: Node.js >= 22.9, pnpm >= 10, Docker (for local Postgres/Redis)
or managed Neon + Upstash dev services.

```bash
pnpm install
cp .env.example .env        # defaults match docker-compose; adjust if using Neon/Upstash
docker compose up -d        # local PostgreSQL :5432 + Redis :6379
pnpm build:packages         # shared + config + Prisma client
pnpm db:deploy              # apply committed migrations to the dev database
pnpm dev                    # web http://localhost:3000 + api http://localhost:4000
pnpm dev:worker             # BullMQ worker (separate terminal)
pnpm verify:infra -- --write-test   # DB query/write + Redis PING + real BullMQ job
```

No Docker (e.g. Muse VM)? Point `DATABASE_URL`/`DIRECT_URL`/`REDIS_URL` in
`.env` at Neon (pooled + direct) and Upstash (`rediss://`) — everything else
is identical. See [`docs/INFRASTRUCTURE.md`](docs/INFRASTRUCTURE.md).
Never commit real secrets; `.env` is gitignored.

- Web: http://localhost:3000 (responsive landing; dashboard/POS in later phases)
- API health: `GET http://localhost:4000/api/v1/health`
- API readiness (DB + Redis): `GET http://localhost:4000/api/v1/health/ready`
- Swagger/OpenAPI docs: http://localhost:4000/api/docs

## Verify

```bash
pnpm lint
pnpm typecheck
pnpm test           # Vitest (web/shared) + Jest (api)
pnpm build          # packages -> api -> web, topological order
pnpm test:e2e       # Playwright (first run: pnpm exec playwright install)
```

CI (`.github/workflows/ci.yml`) runs schema validation, lint, typecheck, unit
tests and build against ephemeral Postgres + Redis on every push/PR.

## Conventions that matter

- **Tenant isolation:** `tenantId` comes only from the JWT; every tenant table
  carries it, uniques/indexes lead with it. Cross-tenant tests are merge-blocking
  (from Phase 1).
- **Money:** catalog prices are integer poisha; transactional models
  (sale/purchase/payment/…) use `Decimal(14,2)` BDT. Exact conversion and
  rationale: [`docs/DATABASE.md`](docs/DATABASE.md#money-convention).
  Never JS floats for money.
- **Time:** UTC in DB, `Asia/Dhaka` business dates.
- **API:** versioned `/api/v1`, DTO validation whitelist, idempotency keys on
  sales/payments/sync.

## Troubleshooting

- **Prisma engine download fails with `ECONNRESET`** (seen in the Muse VM,
  whose egress proxy resets Prisma's Node downloader): download the engine
  files with `curl` from `https://binaries.prisma.sh/all_commits/<enginesHash>/debian-openssl-3.0.x/`
  (`schema-engine.gz`, `libquery_engine.so.node.gz`) into
  `node_modules/.pnpm/@prisma+engines@*/node_modules/@prisma/engines/`
  (renamed with the `-debian-openssl-3.0.x` suffix) and copy
  `libquery_engine-debian-openssl-3.0.x.so.node` into the `prisma` package
  folder too. Normal developer machines / CI do not need this.

## Phase 1 — auth, tenancy, RBAC

Endpoints (Swagger: http://localhost:4000/api/docs):

| Method | Path                    | Auth                     | Notes                                                                                 |
| ------ | ----------------------- | ------------------------ | ------------------------------------------------------------------------------------- |
| POST   | `/api/v1/auth/register` | public                   | Creates tenant + owner + default branch + seeded roles/permissions in one transaction |
| POST   | `/api/v1/auth/login`    | public                   | Passport local; returns 15-min access JWT, sets httpOnly refresh cookie               |
| POST   | `/api/v1/auth/refresh`  | refresh cookie           | Rotates refresh token; reuse of a rotated token revokes the whole family              |
| POST   | `/api/v1/auth/logout`   | Bearer                   | Revokes refresh token, clears cookie                                                  |
| GET    | `/api/v1/auth/me`       | Bearer                   | User, tenant, role, permissions, branches                                             |
| GET    | `/api/v1/branches`      | Bearer                   | My tenant's branches (branch-assignment scoped)                                       |
| POST   | `/api/v1/branches`      | Bearer + `branch.manage` | Create branch                                                                         |
| GET    | `/api/v1/members`       | Bearer + `user.manage`   | List tenant members                                                                   |

Rules: tenant context comes **only** from the JWT; tenant-owned models are
accessed through the tenant-scoped Prisma client (`tenantScopedClient` in
`packages/db`), which force-injects `tenantId` and rejects bare-id
findUnique/update/delete. Access tokens live in web memory only (Zustand);
the refresh token is an httpOnly cookie, stored hashed (SHA-256) in DB.
Passwords are bcrypt-hashed (12 rounds). PostgreSQL RLS is deferred with a
documented TODO in `packages/db/src/index.ts` (needs a non-owner DB role +
pooler strategy per environment); isolation is enforced by the scoped
client + cross-tenant integration tests meanwhile.

Web: `/register`, `/login`, protected `/app` shell (refresh-on-load via cookie).

Manual test:

```bash
# register a shop (saves refresh cookie to cookies.txt)
curl -s -c cookies.txt -X POST http://localhost:4000/api/v1/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"shopName":"Rahim General Store","shopType":"GROCERY","ownerName":"Abdur Rahim","email":"owner@rahim.example","password":"a-strong-password"}'
# use the returned accessToken:
curl -s http://localhost:4000/api/v1/auth/me -H "Authorization: Bearer <accessToken>"
curl -s http://localhost:4000/api/v1/branches -H "Authorization: Bearer <accessToken>"
# rotate refresh token:
curl -s -b cookies.txt -c cookies.txt -X POST http://localhost:4000/api/v1/auth/refresh
```

Integration tests (`apps/api/src/modules/auth/auth.integration.spec.ts`) run
against the local DB when a root `.env` exists (skipped in CI): register,
duplicate email, two-tenant isolation, login, refresh rotation + reuse
revocation, RBAC deny + branch scoping for a cashier, logout, audit events.
Created test tenants/users are cleaned up afterwards.

## Phase 2 — catalog & inventory

Models: `Category` (optional parent), `Unit` (defaults pcs/kg/g/litre/ml/
packet/dozen seeded at registration; pre-Phase-2 tenants get them via lazy
seed on first catalog access), `Product`, `BranchStock` (cached quantity per
branch), `StockMovement` (**append-only ledger** — never updated/deleted;
corrections are new `ADJUSTMENT_IN`/`ADJUSTMENT_OUT` rows). Invariant:
`BranchStock.quantity == SUM(movement deltas) == last balanceAfter`, enforced
by row-locked transactions and covered by an integration test. Prices are
integer **poisha** (`costPricePoisha`, `salePricePoisha`); the web UI takes
taka input and converts with `parseTakaToPoisha`.

| Method | Path                            | Permission         | Notes                                                            |
| ------ | ------------------------------- | ------------------ | ---------------------------------------------------------------- |
| GET    | `/api/v1/categories`            | `product.view`     | Active categories                                                |
| POST   | `/api/v1/categories`            | `product.create`   | Unique name per tenant; optional `parentId`                      |
| PATCH  | `/api/v1/categories/:id`        | `product.update`   |                                                                  |
| DELETE | `/api/v1/categories/:id`        | `product.delete`   | Soft archive                                                     |
| GET    | `/api/v1/units`                 | `product.view`     | Default units seeded                                             |
| POST   | `/api/v1/units`                 | `product.create`   | Unique `shortCode` per tenant                                    |
| GET    | `/api/v1/products`              | `product.view`     | `search` (name/SKU/barcode), `categoryId`, `page`, `pageSize`    |
| GET    | `/api/v1/products/:id`          | `product.view`     | Includes per-branch stock                                        |
| POST   | `/api/v1/products`              | `product.create`   | Optional `branchId`+`openingQuantity` writes `OPENING` movement  |
| PATCH  | `/api/v1/products/:id`          | `product.update`   | SKU/barcode unique per tenant (409 on clash)                     |
| DELETE | `/api/v1/products/:id`          | `product.delete`   | Soft archive; ledger preserved                                   |
| GET    | `/api/v1/inventory?branchId=`   | `inventory.view`   | Defaults to main branch; `lowStock` flag per row                 |
| GET    | `/api/v1/inventory/low-stock`   | `inventory.view`   | Quantity ≤ `reorderLevel`                                        |
| POST   | `/api/v1/inventory/adjustments` | `inventory.adjust` | Signed `quantityDelta` + required `reason`; negative stock → 422 |
| GET    | `/api/v1/inventory/movements`   | `inventory.view`   | Ledger, paginated, filter `productId`/`branchId`                 |

Web: `/app/products` (search, branch stock, low-stock badge, add product with
taka prices, inline stock adjustment), `/app/categories`.

Manual test: login → **Products & stock** → add a category (Categories page),
then a product with opening stock → adjust stock with a reason → quantity and
low-stock badge update. Via API: register, `GET /units`, `POST /categories`,
`POST /products` with `openingQuantity`, `POST /inventory/adjustments`,
`GET /inventory`, `GET /inventory/movements` (Swagger: `/api/docs`).

Deferred from the full Phase 2 plan: VAT fields, CSV import, product images
(needs R2), stock transfers, batch/expiry — they land in later iterations
without changing the ledger contract. (Variant/brand tables arrived with the
Phase 3 schema; their API/UI land with POS/catalog iterations.)

## Phase 3 — complete database schema

Full PostgreSQL/Prisma domain schema on top of Phase 0–2 (no renames:
`Tenant` = Business, `Category` = ProductCategory, `StockMovement` =
StockTransaction). Added `BusinessType`, `Brand`, `ProductVariant`,
`Warehouse` + `WarehouseStock`, `Customer`, `Supplier`, `Sale`/`SaleItem`,
`Purchase`/`PurchaseItem`, `Payment`, `Expense`, `Employee`,
`SubscriptionPlan`/`Subscription`, `Invoice`, `Notification`, plus
`deletedAt` soft-delete columns and `Product.brandId` /
`Tenant.businessTypeId`. Every business row carries `tenantId` (registered
in `TENANT_OWNED_MODELS`); per-tenant uniques/indexes, FK delete rules,
branch-level inventory, `Decimal(14,2)` money on transactional models,
UTC timestamps. ER diagram (Mermaid), model reference, money/tenancy rules:
[`docs/DATABASE.md`](docs/DATABASE.md).

```bash
pnpm db:deploy   # apply migrations (incl. phase3_complete_schema)
pnpm db:seed     # idempotent: 8 business types + FREE/BASIC/PRO plans
```

Schema-only phase: no new API endpoints; POS/purchasing/baki services build
on these tables next.

## Phase 4 — complete authentication

Builds on Phase 1 (register/login/refresh rotation/reuse detection/logout,
bcrypt password hashing, httpOnly refresh cookie, RBAC guards). Added:

- **Email verification** — token (SHA-256 hashed in `AuthToken`, 24h, single-use)
  issued at registration; `POST /auth/verify-email`,
  `POST /auth/resend-verification` (generic response). `/auth/me` exposes
  `emailVerified`. Login is not blocked by default; set
  `EMAIL_VERIFICATION_REQUIRED=true` to enforce (403 until verified).
- **Forgot/reset password** — `POST /auth/forgot-password` (generic 200, no
  account enumeration), `POST /auth/reset-password` (1h single-use token;
  revokes **all** refresh sessions). Web pages: `/forgot-password`,
  `/reset-password`, `/verify-email`.
- **Session management** — `GET /auth/sessions` (device/UA/IP/last-used,
  current flagged), `DELETE /auth/sessions/:familyId`,
  `POST /auth/sessions/revoke-others`; web page `/app/sessions`.
  `RefreshToken` gained `lastUsedAt` (UA/IP were already captured).
- **Login rate limiting** — Redis fixed window per IP+email: default
  5 failed logins / 15 min → `429` with retry hint; success clears the
  counter. Register/forgot/resend/reset/verify are per-IP capped
  (default 100 / 15 min). Knobs: `AUTH_LOGIN_MAX_FAILURES`,
  `AUTH_LOGIN_WINDOW_SECONDS`, `AUTH_RATE_LIMIT_MAX`,
  `AUTH_RATE_LIMIT_WINDOW_SECONDS`. **Fail-open** if Redis is down (logged):
  a Redis outage must not lock every shop out of login.
- **Mail** — set `SMTP_HOST/PORT/USER/PASS/FROM` for real email (nodemailer).
  Without SMTP, mail is recorded as an `EMAIL` Notification row + log line,
  and **non-production** API responses include a clearly named dev field
  (`devEmailVerificationToken` / `devPasswordResetToken`) so flows are
  testable locally. Dev fields and raw tokens never appear in production
  responses/logs. Production must configure SMTP.
- **Roles** — internal codes unchanged; UI labels map as: `OWNER` = Business
  Owner, `MANAGER` = Branch Manager, `CASHIER` = Cashier,
  `INVENTORY_OFFICER` = Inventory Manager, `ACCOUNTANT` = Accountant,
  `EMPLOYEE` = Employee (new, minimal `dashboard.view` only; seeded at
  registration, lazy-seeded for older tenants on first members list),
  `ADMIN`/`VIEWER` retained. **Super Admin** is platform-level:
  `User.isPlatformAdmin`, exposed as the `isSuperAdmin` JWT claim and
  enforced by `SuperAdminGuard` (proof endpoint `GET /auth/super-admin-check`).
  No API can grant it — an operator sets it directly in the DB, e.g.
  `UPDATE "User" SET "isPlatformAdmin"=true WHERE email='you@example.com';`

Manual test: register → use `devEmailVerificationToken` (dev) or the emailed
link at `/verify-email?token=…` → login → `/app/sessions` shows the device →
logout/login again → `/forgot-password` → reset link → old sessions die,
login with the new password. Swagger: `/api/docs` (auth tag).

Deferred: MFA/2FA, social login, real SMTP delivery verification (needs
provider credentials). (Invite flow landed in Phase 5.)

## Phase 5 — multi-tenant businesses, switching, invitations, settings

One user can own/belong to **multiple businesses** (tenants), each with its
own branches, roles, members and data. Security model:

- **Tenant context only from verified membership.** The access JWT carries
  `tenantId`/`membershipId`/`role`/`permissions`, minted only after a DB
  membership lookup (login, refresh, switch, invitation accept). Client-sent
  tenant ids are never trusted for data access; every tenant-owned query
  goes through the tenant-scoped Prisma client, and branch-scoped endpoints
  additionally enforce `MembershipBranch` assignment (empty assignment =
  all branches; OWNER/ADMIN always all).
- **Business switching** — `GET /businesses` lists my memberships;
  `POST /auth/switch-business {tenantId}` verifies an ACTIVE membership
  server-side and returns a new access token for that business (403, no
  token, for non-members). The refresh cookie is user-level; switching
  re-points its stored tenant so refresh-on-load restores the switched
  business. Login still lands in the earliest membership.
- **Categories** — exactly 11: Grocery, Pharmacy, Clothing, Electronics,
  Cosmetics, Restaurant, Mobile Shop, Super Shop, Hardware, Book Shop,
  Other (`GET /business-types`, public; seeded with feature flags).
  Registration accepts `businessTypeCode` (preferred) or legacy `shopType`;
  `Tenant.shopType` enum is kept in sync for Phase 1 compatibility.
- **Create business** — `POST /businesses` (authenticated) provisions tenant
  - main branch + seeded roles/units + OWNER membership in one transaction
    (shared provisioning code with registration). Web: `/onboarding` wizard
    (name → category → branch → profile → review), then auto-switch.
- **Profile & settings** — `GET/PATCH /businesses/current`
  (PATCH needs `tenant.settings.manage`): name, category, logo URL (empty
  clears; **file upload/R2 deferred**), phone, email, address/city/district,
  and validated settings keys only — `currency` (BDT), `timezone`,
  `invoicePrefix`, `taxRatePercent`, `receiptFooter`, `lowStockAlerts` —
  merged over defaults. Unknown settings keys are rejected.
- **Branches** — `GET /branches`, `POST /branches`, `GET/PATCH/DELETE
/branches/:id` (write needs `branch.manage`). DELETE is a soft
  deactivate (`isActive=false`, `deletedAt` set; history preserved);
  `PATCH {isActive:true}` reactivates. Main branch and last active branch
  cannot be deactivated. Web: `/app/branches`; header branch switcher
  stores only the selected branch id — the API re-validates assignment.
- **Employee invitations** — `POST /members/invitations` (`user.manage`;
  role + branches must belong to my tenant; only an OWNER can invite an
  OWNER), `GET /members/invitations`, `DELETE /members/invitations/:id`.
  Token is SHA-256 hashed, 7-day expiry; re-inviting the same email revokes
  the previous pending invite (resend semantics). Accept via
  `POST /auth/accept-invitation` / web `/accept-invitation?token=…`:
  new email creates an account (name+password, email treated as verified);
  existing email must be signed in as that user **or** supply its current
  password — the token alone cannot attach a membership to someone else's
  account. Accept creates/reactivates the membership with the invited role
  - branch assignment and returns a session for that business. Invitation
    email uses the Phase 4 MailService (SMTP env for real delivery;
    `devInvitationToken` response field outside production).
- **Role/permission assignment** — `GET /roles`, `GET /members`,
  `PATCH /members/:membershipId {roleId?, branchIds?, status?}`
  (`user.manage`). Protections: role/branches/target must be in my tenant;
  only an OWNER can grant OWNER; last active OWNER cannot be demoted or
  disabled; you cannot change your own role or disable yourself.
  Web: `/app/members`, `/app/settings`.

Manual test: login → header **Create business** → wizard (e.g. Pharmacy) →
lands in the new business → header switcher back to the first → Members →
invite a cashier email with one branch → open the dev accept link
(`/accept-invitation?token=<devInvitationToken>`) in a private window →
set name/password → cashier sees only the assigned branch → Settings →
change invoice prefix/tax → save. Swagger: `/api/docs` (businesses,
branches, members, roles, auth tags).

Deferred: logo file upload (S3/R2) — URL only for now; real invitation
email delivery verification (needs SMTP credentials); custom role creation
(roles are seeded per tenant, permissions editable in DB); tenant
subdomains.

## Phase 6 — dashboard with real analytics

Premium SaaS shell (collapsible sidebar, mobile drawer, topbar with business
switcher + branch selector incl. "All branches", notifications bell, profile
menu, light/dark mode persisted in `localStorage` key `shopmaster.theme`,
applied pre-paint to avoid flash) and a dashboard at `/app` whose **every
widget is a live PostgreSQL aggregate** — there are no hardcoded/demo
statistics; a new shop shows honest zeros and empty states. Each widget has
loading, error-with-retry and empty states. Date filters: Today, Yesterday,
Last 7 days, Last 30 days, Custom range (max 366 days).

Endpoints (all `dashboard.view`, tenant from JWT, optional `branchId`
validated against branch assignment; query `preset=today|yesterday|last7|last30|custom&from=YYYY-MM-DD&to=YYYY-MM-DD&branchId=`):

- `GET /dashboard/summary` — KPI metrics + % deltas vs the immediately
  preceding period of equal length (`null` when the previous value is 0).
- `GET /dashboard/sales-analytics` — zero-filled daily series (sales,
  revenue, orders, expenses); ranges over 62 days bucket into consecutive
  7-day buckets labelled by bucket start.
- `GET /dashboard/top-products?limit=5` — by quantity sold, with revenue.
- `GET /dashboard/payment-statistics` — payments received grouped by method
  (cash/bKash/Nagad/Rocket/card/bank/credit) with share %, plus total paid out.
- `GET /dashboard/recent-transactions?limit=10` — merged sales + payments +
  expenses, newest first.
- `GET /dashboard/low-stock?limit=10` — tracked products at/below reorder
  level per allowed branch (missing stock row counts as 0).
- `GET /notifications`, `GET /notifications/unread-count`,
  `PATCH /notifications/:id/read`, `POST /notifications/read-all` — in-app
  notifications, tenant-wide or targeted at the caller. Real events only:
  a stock adjustment that crosses a product down through its reorder level
  creates a `LOW_STOCK` notification; nothing is generated speculatively.

**Metric definitions.** Counted sales: `COMPLETED` or `PARTIALLY_RETURNED`,
not soft-deleted (draft/cancelled/fully-returned excluded everywhere).

| Metric         | Definition                                                                                                        |
| -------------- | ----------------------------------------------------------------------------------------------------------------- |
| Total Sales    | `SUM(Sale.subtotal)` — gross, before discount                                                                     |
| Total Revenue  | `SUM(Sale.totalAmount)` — net of discount, incl. tax                                                              |
| Collected      | `SUM(Payment.amount)` where direction `IN`                                                                        |
| Total Expenses | `SUM(Expense.amount)` (branch-less overhead counts in all-branches view, excluded when one branch is singled out) |
| Net Profit     | Total Revenue − COGS − Total Expenses, COGS = `SUM(SaleItem.quantity × costPrice)`                                |
| Total Orders   | Count of counted sales                                                                                            |
| Total Products | Active products (not date-filtered)                                                                               |

**Dates & money.** Ranges are Asia/Dhaka business days converted to UTC
instants (a sale at 00:30 Dhaka counts that Dhaka day). Money in dashboard
responses is a taka string with 2dp (`"1234.50"`); counts are numbers.
Payments have no branch column, so branch-filtered payment figures attribute
through the linked sale.

`dashboard.view` is now granted by default to Manager, Cashier, Inventory
Manager, Accountant and Viewer as well as Owner/Admin/Employee (data
migration `20261224060000_phase6_dashboard_permission_grants` backfills
existing tenants' system roles; no schema change).

Manual test: login → Dashboard shows zeros for a fresh shop → add products
with opening stock (low-stock alert appears when at/below reorder level;
adjusting stock down through the level creates a bell notification) →
switch date presets/custom range and branch selector → toggle dark mode in
the topbar → resize to mobile for the drawer menu. Swagger: `/api/docs`
(dashboard, notifications tags).

Deferred: POS/sale creation UI (sales rows arrive with the POS phase;
dashboard already aggregates them), notification preferences, chart export.

## Phase 7 — POS & billing

Production-oriented point of sale at `/app/pos`, sales history at
`/app/sales`, customers/baki at `/app/customers`. Every sale is ONE
database transaction; the server recomputes all money from database prices
in integer poisha (client prices/totals are never accepted) and stores
Decimal(14,2) taka.

**Endpoints** (Swagger tags `pos`, `sales`, `customers`):
`GET /pos/products?branchId=&search=` (exact barcode/SKU first, branch
stock), `POST /sales`, `GET /sales` (date/status/branch/customer/invoice
filters), `GET /sales/:id` (receipt payload incl. business profile),
`POST /sales/:id/returns`, `POST /sales/:id/void`,
`GET/POST /customers`, `GET /customers/:id`,
`POST /customers/:id/payments` (collect baki).

**Create-sale contract.** Items: `{productId, variantId?, quantity,
discountPercent?}` (line discount is a percent). Invoice discount:
`invoiceDiscountPercent` XOR `invoiceDiscountAmount` (taka). VAT:
`taxRatePercent` override, else business settings `taxRatePercent`.
Payments: `[{method: CASH|CARD|BANK|BKASH|NAGAD|ROCKET|CREDIT, amount,
reference?}]` — split and partial allowed; card/bank/bKash/Nagad are
_recorded_ payments (no gateway charge yet). Formulas:
`subtotal = Σ qty×unitPrice`; `discount = line discounts + invoice
discount`; `tax = round((subtotal − discount) × rate%)`;
`total = subtotal − discount + tax` (Phase 6 dashboard definitions).
Overpay is allowed only in cash — excess is `changeAmount`, never recorded
as a payment. A `CREDIT` entry declares the baki portion (must equal the
computed due) and is not money received. Any due requires a customer
(walk-ins pay in full); customer credit limit is enforced when set.
Discounts require `sale.discount` (cashier+ by default); returns require
`sale.refund`, voids `sale.void` (owner/admin/manager by default —
migration `20261224055547_phase7_pos_billing` backfills existing tenants).

**Stock & invoice numbering.** Tracked stock is deducted atomically per
branch (row locks in product-id order, `SALE` ledger movement with
`balanceAfter`, low-stock notification on crossing reorder level);
insufficient stock at that branch rolls the whole sale back with 422 —
stock in another branch never counts. Invoice numbers are
`<invoicePrefix>-000001` from a per-tenant counter row incremented under
`SELECT … FOR UPDATE` inside the sale transaction: concurrent checkouts
cannot collide and rolled-back sales leave no gaps. An `Invoice` row is
created with every sale.

**Duplicate-sale prevention.** `Idempotency-Key` header (or
`idempotencyKey` body field) is required — one UUID per checkout attempt.
Replaying the same key + payload returns the original sale with 200 and
`idempotentReplay: true` (stock/payments applied once); the same key with
a different payload is 409. The POS UI generates the key per cart and
reuses it on retry.

**Returns, refunds, void.** `POST /sales/:id/returns` restocks
(`RETURN_IN` ledger) and refunds proportionally:
`(returnedQty/soldQty) × lineTotal × total/(subtotal − discount)` — the
customer gets back what they effectively paid, including invoice-discount
and VAT share. Settlement order: outstanding due is reduced first
(customer baki down), the remainder is paid out as a Payment OUT in
`refundMethod` (default CASH). Over-return is 422; status becomes
`PARTIALLY_RETURNED`/`RETURNED`. Void (completed sales only) restocks
everything, reverses received payments as Payment OUT rows, removes the
due from the customer balance and voids the invoice. Baki collection
allocates oldest-due-first, updating each sale/invoice; over-collection
(advance) is rejected so balances never go negative.

**POS UI & receipts.** Keyboard-first: search autofocus, barcode scanners
work as keyboards (scan + Enter adds the exact barcode), ↑/↓ + Enter to
pick, quantity +/−/direct input, line discount %, invoice discount, VAT
from settings (editable), customer search + quick-create, split payment
panel with due/change, Ctrl+Enter completes, Esc clears the cart (with
confirm). The POS requires one concrete branch (shell selector, else main
branch). After checkout — and via Reprint in sales history — receipts
render as **58mm / 80mm thermal** or **A4 invoice** (business
logo/profile/address, items, discounts, VAT, payments, due, receipt
footer) and print through a print-only CSS area at physical width.

Manual test: login → POS → scan/type a product, Enter → adjust qty and
discount → pick a customer → split cash + bKash leaving a due → Ctrl+Enter
→ receipt modal (try 58mm/80mm/A4 + Print) → Sales history shows the
invoice → return one item (due reduced first) → Customers shows the baki
balance → collect it → Dashboard totals move.

Deferred: camera barcode scanning (keyboard-wedge scanners work today),
offline POS sync (idempotency keys are already the sync contract), card /
bKash / Nagad gateway charging (recording only), receipt printer
auto-detection (browser print dialog chooses the printer).

## Phase 8 — Inventory & product management (backend)

Brands, product variants with their own stock, warehouses, stock in/out,
atomic transfers, wholesale POS pricing, stock valuation, CSV
import/export and product images by URL. Migration
`20261224062112_phase8_inventory`.

**Stock identity.** Stock is keyed by (location, product, variant):
`variantId = null` is the product-level row, a set variant is that
variant's own row — in `BranchStock`, `WarehouseStock` and the
`StockMovement` ledger alike. A variant sale/adjustment/transfer touches
ONLY the variant row and vice versa; returns/voids restock the exact
identity sold. The ledger invariant `quantity == SUM(deltas) ==
last balanceAfter` holds per identity. Uniqueness uses raw-SQL partial
unique indexes (`(branchId, productId) WHERE variantId IS NULL` and
`(branchId, productId, variantId) WHERE variantId IS NOT NULL`, same for
warehouses) because a plain unique cannot stop duplicate NULL-variant
rows; the shared `applyStockDelta` helper
(`apps/api/src/common/stock-ledger.ts`) does INSERT … ON CONFLICT
DO NOTHING + `SELECT … FOR UPDATE` inside the caller's transaction.
Warehouse movements set `warehouseId` with `branchId = null`.

**Endpoints** (all `/api/v1`, JWT + permission-guarded):
`GET/POST /brands`, `PATCH/DELETE /brands/:id` (archive; product
create/update accept `brandId`, list filters `?brandId=`, product
responses include `brand`); `GET/POST /products/:id/variants`,
`PATCH/DELETE /products/:id/variants/:variantId` (fields
`name?/size/color/sku/barcode/salePricePoisha?/costPricePoisha?/
wholesalePricePoisha?/reorderLevel/isActive/attributes` — size/color live
in `attributes`, name auto-derives `"Size / Color"`, poisha overrides are
authoritative and the legacy Decimal columns stay synced);
`POST /products/:id/image-url` (http(s) validated, sets `imageUrl`,
appends to `images` gallery; product DTOs also accept
`wholesalePricePoisha/imageUrl/images`); `GET /inventory?branchId=`
(product row first, then one row per active variant with
`variantId/variantName/size/color` + own quantity/prices/reorder level);
`POST /inventory/adjustments` (now `variantId?`),
`POST /inventory/stock-in|stock-out`,
`POST /inventory/warehouse-stock-in|warehouse-stock-out`
(`{branchId|warehouseId, productId, variantId?, quantity, reason?,
referenceType?, referenceId?}` → `STOCK_IN`/`STOCK_OUT` movements);
`GET/POST/PATCH/DELETE /warehouses`, `GET /inventory/warehouse?warehouseId=`;
`POST /inventory/transfers` (`{from:{type:BRANCH|WAREHOUSE,id},
to:{...}, items:[{productId,variantId?,quantity}], note?}` —
`inventory.transfer`, branch-access checked, same location 400,
insufficient source stock rolls back everything, `TRANSFER_OUT/IN`
movements with `referenceType=STOCK_TRANSFER`), `GET /inventory/transfers`,
`GET /inventory/transfers/:id`; `GET /inventory/valuation?branchId=|warehouseId=`
(neither = all locations) → `{totalCostPoisha, totalRetailPoisha,
potentialMarginPoisha, totalUnits, itemCount, byCategory[], byLocation[]}`
(variant cost/retail override wins over product); `GET /inventory/movements`
filters `type/branchId/warehouseId/variantId/productId/from/to/search`
(product name/SKU + variant SKU/name), includes product/branch/warehouse/
variant + size/color — branch-restricted users see only their branches'
movements (warehouse movements hidden). Permissions reuse
`product.*` / `inventory.view|adjust|transfer` (cashier is denied
adjust/stock-in-out/transfer/warehouse mutations).

**Wholesale POS.** Sale items accept `priceType: RETAIL|WHOLESALE`
(stored on `SaleItem.priceType`). Wholesale unit price = variant
wholesale ?? product wholesale ?? retail; any wholesale line requires
`sale.discount` (403 otherwise, checked in the service). POS product
lookup now returns per-variant `stockQuantity`, `salePrice(Poisha)`,
`wholesalePrice(Poisha)`, size/color, plus product wholesale + brand +
image.

**Negative stock.** Business setting `allowNegativeStock` (default
`false`, in `DEFAULT_BUSINESS_SETTINGS`, validated in the settings DTO).
When false, adjustments, stock-out, transfers and POS sales that would
drive a balance below zero fail 422 and write nothing; when true they
may go negative.

**CSV.** `GET /products/export.csv`, `GET /products/import-template.csv`,
`GET /inventory/export.csv` (`?branchId=`/`?warehouseId=`, omit = all
visible locations) — `text/csv` attachments. `POST /products/import?mode=skip|update`
(multipart field `file`, `product.create`, max 5000 rows, 10MB) with
columns `name,sku,barcode,category,brand,unit,costPrice,salePrice,
wholesalePrice,reorderLevel,trackStock,description,imageUrl,
openingStock,branchCode`; prices are taka decimals → poisha;
category/brand/unit auto-create (unit by lower-cased shortCode);
duplicate by SKU then barcode → skip or update (non-empty cells only);
opening stock applies on create only (`branchCode` must match a tenant
branch, `OPENING` ledger); response `{created, updated, skipped, total,
errors:[{row, message}]}` (header = row 1). Product export writes
`openingStock` = current total across branches and `branchCode` only
when stock sits in exactly one branch, so export → import into a fresh
shop restores stock. CSV parsing is hand-rolled (quoted fields/CRLF/BOM);
multer comes via `@nestjs/platform-express` (no extra dependency).

Manual test: login → create brand + product with wholesale price → add
XL/Red variant → adjust variant stock (product row unchanged) → create
warehouse, stock-in, transfer warehouse → branch → POS sell variant at
wholesale → valuation totals → export products/inventory CSV → import
the template with a new row (skip then update mode) → movement history
filters. Swagger: `/api/docs` (brands, products, inventory, warehouses).

Deferred: image file upload / R2 (URL only), barcode label printing,
batch/expiry lots, transfer approval workflow (transfers complete
atomically). Purchase receiving into branch/warehouse shipped in Phase 9.

## Phase 9 — Purchase & supplier management

Workflow: **create purchase → select supplier → add products → receive
goods → stock updates → record payment → supplier balance updates.** All
multi-row writes are PostgreSQL transactions; money is integer poisha
server-side, stored as Decimal taka (client totals are never accepted).

**Status model:** `DRAFT → ORDERED → PARTIALLY_RECEIVED → RECEIVED`
(or `CANCELLED` while nothing is received). `receiveImmediately: true`
creates a direct purchase invoice and receives everything in one
transaction. Purchase numbers are sequential per business
(`PO-000001`, prefix from settings `purchasePrefix`) via the locked
`TenantCounter`, so concurrent purchases never collide and rollbacks
leave no gaps. Destination is exactly one branch **or** warehouse, fixed
at creation; receiving/returns are variant-aware and write `PURCHASE` /
`PURCHASE_RETURN` stock-ledger movements. `updateCostPrice: true` on
receive updates the product/variant cost price to the purchase unit cost
(default off, so costs never change by surprise).

**Accrual / due formulas** (payable recognised as goods arrive):

```
subtotal       = Σ orderedQty × unitCost
discountAmount = line discounts + invoice discount
tax            = round((subtotal − discount) × taxRate%)
totalAmount    = subtotal − discount + tax
receivedNet    = Σ receivedQty×unitCost − proportional line discount
receivedValue  = round(receivedNet × total / Σ lineTotal)   // invoice
                 discount + tax allocated proportionally; full receipt
                 recognises totalAmount exactly
recognised     = receivedValue − returnedAmount (same proportional rule)
dueAmount      = max(recognised − paidAmount, 0)
supplier balance = opening + Σ recognised − Σ(payments OUT − refunds IN)
                 // positive = shop owes supplier, negative = advance
```

**Payments & advance:** partial payments are normal
(cash/card/bank/bKash/Nagad/Rocket recording). A supplier payment
allocates **oldest due first** (an explicit `purchaseId` is served
first); paying one purchase allocates fully to it. Anything beyond
current due is **advance credit** (negative balance, no cap) and is
automatically allocated when later goods are received. **Returns**
settle in order: due reduction first, then the excess is either refunded
(`refundMethod` → Payment IN from supplier) or kept as advance credit.
Over-receiving / over-returning is rejected (422) with full rollback;
return stock-out honours the `allowNegativeStock` setting.

**Accounting connection:** receiving increases inventory asset + supplier
payable; paying records Payment OUT. Purchases are **not** expenses —
dashboard profit already charges COGS at sale time, so expensing
purchases would double-count (Phase 6 formula unchanged, covered by a
test). Supplier cash-out appears in dashboard payment statistics (OUT).

**API** (Swagger `/api/docs`): `GET/POST /suppliers`, `GET/PATCH/DELETE
/suppliers/:id`, `POST/GET /suppliers/:id/payments`, `POST/GET
/purchases`, `GET/PATCH/DELETE /purchases/:id`, `POST
/purchases/:id/order|cancel|receive|returns|payments`,
`GET /purchases/reports/summary?from&to` (Dhaka dates: purchased/paid/
returns/due totals, top suppliers, top products, payable aging buckets
current/1–30/31–60/61–90/90+). Permissions: `purchase.view/create/
receive/return/pay`, `supplier.manage` (manager all; inventory officer
view/receive/return + supplier manage; accountant view/pay + supplier
manage; cashier none).

**Web:** `/app/suppliers` (profiles, due/advance badges, detail with
purchases/payments + pay form), `/app/purchases` (report cards, aging,
filters, create form with supplier quick-create + product search +
live totals, draft/order/receive-now), `/app/purchases/:id` (partial
receive, returns with refund/advance choice, payment, history).

**Manual test:** Suppliers → add supplier → Purchases → New purchase →
add products → _Create + receive goods now_ → detail page shows due →
record partial payment → return an item → supplier balance and report
cards update. Or partial flow: create order → receive half → pay → receive
rest → due reflects only recognised value at each step.

Deferred: supplier ledger-entry table (balance cache + Payment rows for
now), purchase approval workflow, debit-note PDF, batch/expiry lot stock
(fields captured on items), weighted-average costing (latest-cost flag
only).

## Phase 10 — Accounting, CRM & employee management

Money stays poisha-exact server-side, stored as Decimal taka. **Audit
rule:** posted financial records are never hard-deleted. Expenses, other
income and salary entries carry `status POSTED | VOID`; voiding (with a
reason) excludes them from every report and reverses bank-balance
effects, and every create/edit/void writes an audit-log row. Editing an
expense/income is allowed with audit; a salary-linked expense cannot be
edited/voided directly (422) — void the salary entry instead, which
voids its expense and posts a reversal payment.

**Expenses & other income:** `ExpenseCategory` per business (seeded
Rent/Salary/Utility/Transport/Marketing/Maintenance/Other at
registration, lazily for older businesses; custom categories allowed,
archive instead of delete). `Expense` gained `categoryId` (legacy
`category` string kept in sync), `paymentMethod`, `bankAccountId`,
`attachmentUrl`, `status`. `IncomeEntry` records non-sales income
(service charge, scrap sale, …); sales revenue stays in `Sale`.

**Bank accounts:** `BankAccount` (masked account number in API output,
`openingBalance` + cached `currentBalance`). `Payment`, `Expense` and
`IncomeEntry` gained nullable `bankAccountId`. Rule: a `bankAccountId`
is only accepted with method `BANK`; `BANK` without an account is
legacy recording and moves no tracked balance. When an account is
chosen, its balance is updated in the same transaction with a row lock
(sale/baki collection/purchase-return refund/income credit it;
expense/supplier payment/salary/sale-return refund/sale-void debit it;
voids and edits reverse exactly).

**Cashbook / bank book** (`GET /accounting/cashbook`,
`GET /accounting/bank-accounts/:id/ledger`, Dhaka dates, running
balance, daily totals; entry list capped at 2000, totals cover all):

```
cashbook entries = Payment CASH (in/out)
                 + POSTED cash Expenses with NO Payment row
                   (salary expenses have a Payment row — counted there,
                    never twice)
                 + POSTED cash IncomeEntry
opening (range)  = settings.cashOpeningBalance + net cash before range
closing          = opening + Σ in − Σ out
bank book        = same shape per account (BANK rows with that
                   bankAccountId); opening = account openingBalance
                   + net before range; full-range closing equals the
                   cached currentBalance
```

Set `cashOpeningBalance` in Settings (cash in the drawer before
tracking started; default 0).

**Profit & Loss** (`GET /accounting/profit-loss?from&to&branchId`,
previous equal-length period + deltas) uses the exact dashboard
definitions, so the two reconcile for the same range (tested):

```
revenue     = Σ Sale.totalAmount (COMPLETED/PARTIALLY_RETURNED)
COGS        = Σ SaleItem.quantity × costPrice (same sales)
grossProfit = revenue − COGS
netProfit   = grossProfit − Σ POSTED expenses + Σ POSTED other income
```

Returns value is shown for information only — fully returned sales are
already excluded from revenue, so subtracting returns again would
double-count. Dashboard net profit = P&L net − other income.
Purchases remain non-expenses (Phase 9). **Financial summary**
(`GET /accounting/financial-summary`): cash balance (opening setting +
all-time cash net), bank balances, receivables, payables, supplier
advance, inventory at cost (branch + warehouse stock, variant cost
override chain), and
`netPosition = cash + bank + receivables + supplierAdvance + inventory − payables`.
**AR/AP** (`/accounting/receivables|payables`): balances > 0 with aging
buckets current/1–30/31–60/61–90/90+ by oldest due sale/purchase;
opening-balance-only dues bucket as current; supplier advance listed
separately.

**CRM:** `CustomerGroup` (name unique per business, `discountPercent`)
+ customer profile fields (group, area, city, birthday, note, opening
due). List filters: search/group/due-only. Profile totals (orders,
purchased, returned, paid, refunded, due, last purchase) and
**customer ledger** (`GET /customers/:id/ledger`):

```
balance = opening + Σ sale totals (COMPLETED/PARTIALLY_RETURNED/RETURNED)
        − Σ returns − Σ payments IN + Σ refunds OUT
        (payments of CANCELLED sales excluded)
```

The ledger returns `computedBalance`, `currentBalance` and
`reconciles` — they must match (tested). **Group discount:** at POS, a
customer in an active group with `discountPercent > 0` gets that
percent as the invoice discount automatically **only when no explicit
invoice discount is sent** (an explicit `0` overrides the group). It
does not need `sale.discount` — the owner configured it on the group;
manual discounts still do.

**Employees:** profiles (designation, department, branch, phone/email,
address, NID stored but only ever returned masked, salary +
`MONTHLY|DAILY`, joined date, optional link to a login
membership — role changes stay on the Phase 5 members endpoint with
its last-owner protections). Salary is serialized only for
`salary.manage`/`employee.manage` holders or the employee themselves
(`GET /employees/me`); managers with `employee.view` see `salary: null`.
**Attendance:** one row per employee per Dhaka date
(PRESENT/ABSENT/LATE/HALF_DAY/LEAVE), bulk mark, self/manager
check-in/out (check-in implies PRESENT unless ABSENT/LEAVE was marked;
check-out never downgrades status), day board + monthly counts.
**Salary:** entries `SALARY/ADVANCE/BONUS/DEDUCTION` per period month
(partial/multiple entries allowed — no unique month lock). Cash types
atomically create `SalaryPayment` + Salary-category `Expense` +
`Payment OUT` (cashbook/P&L/bank effects included); `DEDUCTION` is
non-cash. Void reverses all three. **Payroll**
(`GET /employees/payroll?month=YYYY-MM`) is a computed suggestion;
recorded entries are authoritative:

```
MONTHLY expected = salary − round(salary/30 × absentDays)
                        − round(salary/60 × halfDays)   (floor 0;
                        LATE/LEAVE not deducted)
DAILY expected   = rate × (present + late + 0.5 × halfDays)
remaining        = expected − cash paid (salary+advance+bonus)
                        − deductions
```

**Activity logs:** `GET /activity-logs` (tenant-scoped audit trail,
filters actor/action-prefix/date range, pagination; `audit.view`) and
`GET /employees/:id/activity` via the linked membership.

**Permissions added** (migration backfills existing businesses):

| Permission | Owner/Admin | Manager | Accountant | Cashier/others |
|---|---|---|---|---|
| `expense.view` (existing) | ✓ | ✓ | ✓ | — |
| `expense.manage` | ✓ | ✓ | ✓ | — |
| `income.manage` | ✓ | ✓ | ✓ | — |
| `accounting.view` (P&L/cashbook/AR/AP/summary/bank ledger) | ✓ | — | ✓ | — |
| `bank.manage` | ✓ | — | ✓ | — |
| `customer.group.manage` | ✓ | ✓ | ✓ | — |
| `employee.view` | ✓ | ✓ | ✓ | — |
| `employee.manage` | ✓ | — | — | — |
| `attendance.manage` | ✓ | ✓ | — | — |
| `salary.manage` (payroll + salary privacy) | ✓ | — | ✓ | — |
| `audit.view` (existing) | ✓ | — | — | — |

Bank-account list needs `expense.manage` (so expense/income/salary
forms can pick an account) but balances are only serialized with
`accounting.view`/`bank.manage`. Attendance board/monthly needs
`attendance.manage` or `employee.view`; self check-in/out needs only a
linked employee profile.

**API** (Swagger `/api/docs`): `/accounting/expense-categories`,
`/accounting/expenses` (+`/:id/void`), `/accounting/income`
(+`/:id/void`), `/accounting/bank-accounts` (+`/:id/ledger`),
`/accounting/cashbook|receivables|payables|profit-loss|financial-summary`,
`/customer-groups`, `PATCH /customers/:id`, `GET /customers/:id/ledger`,
`/employees` (+`/me`, `/payroll`, `/:id/attendance`,
`/:id/salary-payments`, `/:id/activity`), `/salary-payments/:id/void`,
`/attendance` (+`/mark|check-in|check-out`), `/activity-logs`.
Sale payments, returns, baki collection, supplier payments and
purchase-return refunds accept `bankAccountId`.

**Web:** `/app/accounting` (summary cards, P&L + category breakdown,
expenses/categories, income, cashbook, bank accounts + ledger, AR/AP),
`/app/customers` enhanced (groups CRUD/filter, due-only, profile with
totals/history/ledger/collect incl. bank account), `/app/employees`
(profiles + login link, attendance board + monthly, payroll + salary
pay/history/void, activity logs), Settings cash opening balance.

**Manual test:** Accounting → add bank account (opening ৳10,000) →
Expenses → rent cash + utility via bank → Income → service charge →
Cashbook shows running balance → Overview P&L matches dashboard for
today → Customers → create VIP group 10% → assign customer → POS sale
for that customer shows 10% invoice discount → customer profile ledger
reconciles → Employees → add employee + salary → Attendance mark today
→ Payroll pay partial salary cash → expense appears in Accounting and
cashbook drops → void it from salary history and balances restore.

Deferred: double-entry journal/ledger accounts, VAT return reports,
bank reconciliation import, payslip PDF, leave management/approval,
overtime rules, biometric attendance, customer loyalty points,
attachment upload (URL only until R2 credentials), POS bank-account
picker in the checkout UI (API supports `bankAccountId`; web pickers
exist on expense/income/salary/baki-collection forms).

## Phase 11 — specialized business-category modules

All modules are **configurable by business type** and reuse the shared
inventory + sales services — there is no parallel stock or billing logic.
Specialized rows (`StockBatch`, `SerialUnit`, `RestaurantTable`,
`RestaurantOrder`, `RestaurantOrderItem`) carry `tenantId`, are in
`TENANT_OWNED_MODELS`, and are covered by cross-tenant isolation tests.

**Feature configuration.** Keys (shared `FEATURE_KEYS`):
`pharmacy.batchExpiry`, `clothing.variants`, `grocery.weightUnits`,
`restaurant.tables`, `restaurant.kitchen`, `electronics.serialWarranty`.
Resolution order: category defaults (`CATEGORY_FEATURES`, e.g. PHARMACY →
batchExpiry, RESTAURANT → tables+kitchen, SUPER_SHOP → batchExpiry +
weightUnits) → BusinessType `featureFlags` (legacy flag names mapped) →
tenant override `settings.features {key: boolean}` (validated DTO, merged
nestedly). `GET /businesses/current/features` returns the resolved map;
business profile also embeds `features`. Specialized endpoints carry
`@RequireFeature(...)` + `FeatureGuard`: a business without the feature
gets **403 `FEATURE_NOT_ENABLED`**. Web nav and product-form sections are
conditional on the same map; Settings → Specialized modules toggles
overrides. Generic variant CRUD (Phase 8) stays available to every shop —
only the clothing bulk/matrix endpoints + UI are feature-gated.

**Pharmacy.** Product gains `genericName` (searchable), `strength`,
`dosageForm`; manufacturer reuses `Brand`. `Product.trackBatchExpiry`
turns on the lot layer: `StockBatch` (product/variant, branch XOR
warehouse, `batchNo`, `expiryDate`, quantity, cost) sits over the normal
branch/warehouse stock totals — for batch-tracked products at a location,
Σ batch quantities = location stock (legacy unbatched stock is treated as
a null-batch remainder). Batches are created/incremented by purchase
receiving, stock-in (`batchNo`/`expiryDate`) and opening stock
(`openingBatchNo`/`openingExpiryDate`). POS/stock-out deduct **FEFO**
(earliest expiry first, no-expiry last, row-locked) inside the sale
transaction; `SaleItem.batchAllocations` snapshots the lots taken.
**Expired batches are blocked** (422 when only expired stock remains)
unless `settings.allowExpiredSale=true` (default false, Settings toggle
with warning). Returns/voids restock the original lots first; unknown
remainder goes to an `UNKNOWN` no-expiry batch. `GET /pharmacy/batches`
(FEFO list) and `GET /pharmacy/expiry-alerts?days=30` (expired + expiring
counts and value at cost) power `/app/pharmacy`; POS shows generic name
and nearest-expiry warning. No worker notification job yet — alerts are
API/page based.

**Clothing.** Phase 8 variants (size/color, own SKU/barcode/prices/stock)
plus `POST /products/:id/variants/bulk {sizes[], colors[], skuPrefix?,
salePricePoisha?, costPricePoisha?}` — creates the size×color grid with
SKU `PREFIX-SIZE-COLOR`, **idempotently skipping** existing combos/SKUs —
and `GET /products/:id/variant-matrix?branchId=` (sizes, colors, per-cell
SKU/stock/price). Products page shows the bulk form + stock matrix when
the feature is on; POS variant picker is unchanged.

**Grocery weight / unit conversion.** Shared conversion table
(`packages/shared/src/specialized.ts`, unit-tested): kg=1000g,
litre=1000ml, dozen=12pcs (+ gram/ml/pc aliases); `Unit.baseUnitId` +
`factorToBase` allow custom units. `Product.sellByWeight` +
`baseUnitCode` (g/ml/pcs) + `displayUnitCode` (kg/litre/dozen): **stock
is integer base units** (grams/ml/pieces in the existing quantity
columns), prices are **per display unit** (per kg). POS/purchase accept
`quantityDecimal` + `displayUnit` (e.g. `0.5 kg` → 500 base units;
conversion rounds to the nearest whole base unit). Line total =
`round(pricePerKgPoisha × kg)` — poisha-exact; `SaleItem.quantity` stays
base qty with `displayQuantity`/`displayUnit`/`costTotalPoisha` snapshots
(dashboard/P&L COGS uses `costTotalPoisha` so grams are never multiplied
by per-kg cost). Purchase `quantityDecimal: 2, unitCost: 40` = 2kg at
৳40/kg → 2000g, ৳80. Non-weight products are unchanged (integer qty).
POS qty input is decimal for weight lines and stock shows `1.5 kg (1500 g)`.

**Restaurant.** `RestaurantTable` (unique code per branch, seats,
AVAILABLE/OCCUPIED/RESERVED), `RestaurantOrder` (DINE_IN with table /
TAKEAWAY without, OPEN→PREPARING→READY→SERVED→BILLED or CANCELLED,
customer name/phone, note, `saleId` when billed) and
`RestaurantOrderItem` (menu product/variant, qty, unit-price snapshot,
note, kitchen station, PENDING→PREPARING→READY→SERVED/CANCELLED; status
never moves backward). Menu = products with `isMenuItem` + `menuAvailable`
(category = menu section). Endpoints: tables CRUD (DELETE deactivates),
`POST/GET /restaurant/orders`, `POST /restaurant/orders/:id/items`,
item/order status PATCH (validated transitions; order status derives
from items), `GET /restaurant/kitchen` (active queue + counts, needs
`restaurant.kitchen`), and `POST /restaurant/orders/:id/bill {payments,
customerId?}` which **calls the shared `SalesService.create`** — real
Sale, sequential invoice, stock deduction, payments/due — then marks the
order BILLED, frees the table, and is replay-safe (re-bill returns the
same sale; idempotency key `restaurant-order-<id>`). Occupied tables
reject a second dine-in order; cancelling frees the table. Permissions
`restaurant.view/manage/order/kitchen/bill` (Manager: all; Cashier:
view/order/bill; Employee/waiter+kitchen: view/order/kitchen; billing
also needs `sale.create`). Web `/app/restaurant`: tables grid, order
create with menu picker, kitchen board columns with advance buttons,
active orders with bill & pay; receipt reprints from Sales.

**Electronics.** `Product.trackSerial` + `warrantyMonths` default.
`SerialUnit` (serial/IMEI unique per tenant, product/variant, branch,
status IN_STOCK/SOLD/RETURNED/DAMAGED/CLAIMED, purchase/sale provenance,
warranty snapshot/expiry, soldAt). Serials enter via opening stock
(`openingSerialNos`), stock-in or purchase receiving (`serialNos[]`,
count must equal quantity; duplicates → 409). POS items for serial
products must send `serialNos[]` (exact count, IN_STOCK at that branch,
else 422); sale marks units SOLD with `warrantyExpiresAt = soldAt +
warrantyMonths`; sales return/void reactivates them to IN_STOCK
(provenance kept). Purchase return marks in-stock units RETURNED.
`GET /electronics/serials?search=&status=` is the warranty lookup
(product, sale invoice/date, remaining days, under-warranty flag);
`PATCH /electronics/serials/:id` sets DAMAGED/CLAIMED etc. (a SOLD unit
cannot be manually returned to stock — use sales return). Web
`/app/electronics` search + status actions; POS asks serials per line.

**Manual test:** register a Pharmacy → product Paracetamol (generic,
500mg, batch tracking on, opening batch EARLY expiring soon) → stock-in
another batch LATE → POS sell across both → Batches page shows FEFO
deduction → try selling an expired-only batch (blocked) → Expiry alerts
count it. Grocery: rice sell-by-weight, opening 2000 (g), price ৳60/kg →
POS 0.5 kg = ৳30, stock 1.5 kg. Restaurant: add table + menu burger →
dine-in order ×2 → kitchen advance to READY → Bill & pay ৳500 → invoice
in Sales, table AVAILABLE. Electronics: phone track-serial, opening
serials → POS without serial fails → with IMEI succeeds → Serials page
shows SOLD + warranty days. Clothing: bulk S,M × Red,Blue twice →
second run creates 0. Settings: toggle a module off → nav item hides and
its API returns 403.

Deferred: batch-aware transfers/adjustments and warehouse batch
stock-out (branch FEFO is complete; warehouse batches are received and
listed), serial-aware transfers/stock-out, expiry notification worker
job, kitchen display auto-refresh beyond polling, table reservations UI
(status exists), weight pricing at variant level, restaurant split
billing / service charge, warranty claim workflow beyond CLAIMED status.

## Phase 12 — SaaS subscription, Super Admin & BD payment gateways

**Plans** (BDT placeholders, annual = 10× monthly; edit via Super Admin or
seed): Starter ৳299/mo (1 branch, 3 users, 1,000 products, 0 warehouses),
Basic ৳499 (2/10/5,000/1), Business ৳999 (10/50/50,000/5, all specialized
modules), Enterprise ৳2,999 (unlimited). Phase 3 FREE/PRO rows are
deactivated; existing subscriptions were remapped FREE→Starter,
PRO→Business, and pre-Phase-12 tenants without a subscription were
backfilled ACTIVE Business for 30 days so enforcement never locks anyone
out without warning. New registrations start a **14-day Business trial**
(all modules evaluable).

**Lifecycle.** `GET /billing/plans` (public), `GET /billing/subscription`
(plan/status/period/trial/usage vs limits/grace), `POST
/billing/change-plan`, `/billing/renew`, `/billing/cancel`,
`/billing/checkout`, `GET /billing/invoices`, `GET /billing/payments`.
Billing mutations are owner/admin only. Upgrade charge is prorated:
`newCyclePrice − currentCyclePrice × remainingDays/periodDays` (trial
credit 0) and the plan switches **only after verified payment**, keeping
the period end. Downgrade is scheduled (`pendingPlan`) for period end and
applies when renewed on the new plan; usage above new limits is warned,
existing data stays, further creation is blocked. Cancel sets
`cancelAtPeriodEnd` (access until period end). Past period end:
`PAST_DUE` for a 3-day grace, then `EXPIRED` — expired/cancelled tenants
are **read-only** (writes `402 SUBSCRIPTION_EXPIRED`, GETs and billing
allowed). Expiry transitions run lazily on reads/guard and daily via the
worker BullMQ `billing` queue (02:00 Asia/Dhaka). Renewal extends from
`max(now, currentPeriodEnd)` for active subscriptions.

**Limits & features.** Branch/product/warehouse creation and member
invites check plan limits → `403 PLAN_LIMIT_EXCEEDED` with
limit/current. Resolved specialized features are now
category ∩ **plan features** ∩ settings override — a settings override
cannot enable a module the plan excludes (e.g. Starter has no
restaurant/electronics; Basic adds pharmacy).

**Gateways — never fake a payment.** SSLCommerz, bKash PGW and Nagad are
implemented against their official APIs with server-side verification
(SSLCommerz validation API + IPN `verify_sign` hash; bKash
execute+query; Nagad RSA sensitiveData + verify API). Browser callbacks
alone never activate; amount/currency mismatch or bad hash marks the
payment `FAILED` with an audit log; verified replays are idempotent.
Without merchant credentials checkout returns
`503 GATEWAY_NOT_CONFIGURED` and creates nothing. Full env matrix,
sandbox account steps and callback URLs: [`docs/PAYMENTS.md`](docs/PAYMENTS.md).

**Super Admin** (`User.isPlatformAdmin`, `SuperAdminGuard` on every
`/platform/*` route; non-admins get 403): `GET /platform/overview`
(businesses, subscriptions by plan/status, total collected, **MRR** =
Σ active monthly price + annual/12, trials expiring, new 30d),
`GET /platform/analytics?months=` (monthly revenue/new/cancellations +
plan distribution), businesses list/detail, suspend/reactivate
(suspended tenant: all API blocked except auth/me, billing and
current-business reads), extend-trial, grant-plan (comped, audited, no
fake payment row), manual payment recording (`manual=true`, audited),
plan CRUD, users list + disable/enable (disabled users cannot log in;
sessions revoked), global audit logs. Web: `/app/billing` (plan/usage/
comparison/checkout/history), `/admin` panel (super admin only), landing
pricing from `/billing/plans`, shell expired/suspended banner.

**Manual test:** register → Billing shows Business trial + usage →
checkout with Nagad (unconfigured) → honest 503, nothing activates →
make yourself super admin in DB (`User.isPlatformAdmin=true`), re-login →
`/admin` overview/MRR → grant Starter to your business → second branch
creation 403 plan limit, restaurant API 403 → grant Business back →
suspend another business → its API 403 `TENANT_SUSPENDED`, billing read
still works → reactivate. With sandbox credentials in `.env`, checkout
via SSLCommerz/bKash/Nagad and confirm activation only after the
verified callback; replay the callback — period must not extend twice.

Deferred: real sandbox/production gateway runs (need merchant accounts —
see `docs/PAYMENTS.md`), refunds via gateway APIs (status field exists),
dunning emails, coupons, usage-based billing, per-seat pricing.

## Phase 13 — notifications & reporting

**Notifications.** Types: `LOW_STOCK`, `PRODUCT_EXPIRY`, `CUSTOMER_DUE`,
`SUPPLIER_DUE`, `SUBSCRIPTION_EXPIRY`, `PAYMENT_RECEIVED`,
`EMPLOYEE_ACTIVITY`, each with severity INFO/WARNING/CRITICAL,
`entityType/entityId` deep links, metadata, and a dedupe key unique per
`(tenantId, recipientKey, dedupeKey)`. One shared core
(`packages/db/src/notifications.ts`) serves the API and the worker, so
event and scheduled notifications behave identically.

- *Immediate events* (preference-aware, failure-isolated from the main
  flow): POS payment received, baki collection, verified subscription
  payment, supplier refund received; salary paid (owner/admin only),
  attendance marked absent, invitation accepted; low-stock crossing
  (deduped per product/branch/day).
- *Scheduled checks* (BullMQ repeatable jobs in the worker, stable job
  ids): daily digest **08:00 Asia/Dhaka** — low-stock digest (count + top
  items, one notification, not per product), product expiry (expired /
  ≤7d / ≤30d batches), customer due aged >7d (critical >30d), supplier
  due aged >7d, subscription expiry, yesterday's absentees — plus an
  **hourly** subscription-expiry check (7/3/1-day thresholds, past due,
  expired). Dedupe keys include the Dhaka date bucket, so reruns the same
  day create nothing. `POST /notifications/run-checks` (owner/admin, own
  tenant only) runs the same logic manually.
- *Preferences:* `GET/PATCH /notifications/preferences` — per-user
  override over shop defaults (owner/admin set defaults); default in-app
  on, email off. Email is sent only when the preference enables it **and**
  SMTP is configured; SENT is recorded only after real delivery, FAILED
  on SMTP error, and without SMTP nothing is marked sent (legacy
  auth-email records are FAILED too).
- *API/UI:* `GET /notifications?type&severity&unreadOnly` (bell endpoints
  unchanged), unread count, mark one/all read; web `/app/notifications`
  center with filters, severity badges, deep links, preference toggles,
  run-checks button; bell dropdown links to it.

**Reports** (`report.view` permission — owner/admin/manager/accountant/
viewer; cashiers denied; export additionally needs `report.export`).
Every report takes Dhaka date presets (`today/yesterday/last7/last30`)
or `custom&from&to`, plus a validated `branchId` (restricted members only
see assigned branches), and returns one uniform table
`{summary, columns, rows, extra, notes}` that the web page, CSV and PDF
all render from — same numbers everywhere. All figures are real
database aggregates; definitions reuse the dashboard/accounting/
inventory/purchase services instead of forking formulas.

- `GET /reports/sales?granularity=daily|monthly|yearly` — Dhaka buckets
  (zero-filled) of sales (subtotal), revenue (totalAmount), orders, COGS
  (`costTotalPoisha` preferred), gross profit + totals + previous-period
  comparison. Counted sales: COMPLETED/PARTIALLY_RETURNED. Defaults when
  no range is sent: monthly = last 12 months, yearly = last 5 years.
  Range caps: daily ≤366d, monthly ≤36 months, yearly ≤10 years.
- `GET /reports/profit-loss` — accounting P&L (revenue − COGS − expenses
  + other income = net) current vs previous + expense categories.
- `GET /reports/inventory-valuation` — Phase 8 valuation by category +
  location (current snapshot; date range does not apply).
- `GET /reports/stock-movement?type&branchId` — append-only ledger list
  (paginated), full-range in/out quantity + value at current cost, by
  type, top moved products.
- `GET /reports/purchases` — Phase 9 summary (received value − returns),
  by supplier/product/status, payable aging.
- `GET /reports/customers` — top 100 by purchased value, paid/current
  due, new customers in period, group breakdown, due aging.
- `GET /reports/suppliers` — purchased/paid in range/current payable
  (positive = shop owes), aging.
- `GET /reports/employees` — attendance counts, salary paid
  (SALARY+ADVANCE+BONUS cash; DEDUCTION shown separately), sales by
  cashier membership, audit activity count.

**Export & print.** Every report supports `?format=csv` (UTF-8 BOM for
Excel/Bangla, taka 2dp, filename `report-from-to-to.csv`) and
`?format=pdf` (server-generated with pdfkit 0.15 — pinned for CJS/Jest
compatibility; A4 portrait/landscape by column count, business name,
title, range, summary, table with TOTAL row, page numbers, generated-at
Dhaka). PDF limitation: built-in Helvetica has no Bengali/৳ glyphs, so
PDFs use English labels and `Tk` amounts (non-ASCII text is replaced);
CSV and the web page keep full Unicode. Row exports are capped at 5,000
rows. Web `/app/reports` has the report picker, filters, summary cards,
sales chart, table, authenticated CSV/PDF download, and a print button
(print CSS shows only the report card).

**Manual test:** register → create a product with reorder level above
its stock, a customer with old baki, a supplier with old payable → open
Notifications → *Run checks now* → low-stock/customer-due/supplier-due
digests appear once; run again → nothing new → disable Low stock in
preferences, delete the digest, re-run → it stays gone → collect baki →
PAYMENT_RECEIVED arrives → Reports → Sales monthly + Profit and loss →
download CSV (opens in Excel with Bangla intact) and PDF → Print preview
shows only the report.

Deferred: SMS/push channels (enum exists, no provider), per-event email
templates/digest batching, scheduled report emailing, Bengali PDF font
embedding, async export jobs for >5,000-row exports.

## Phase 14 — offline-first POS

**Architecture.** While online, the POS caches a branch snapshot
(`GET /pos/snapshot?branchId=&since=`, `sale.create` permission,
branch access validated, tenant from JWT): active products with
retail/wholesale prices, variants, branch stock, weight/batch/serial
flags, customers (balance, credit limit, group discount) and the
settings that affect pricing (tax rate, invoice prefix, currency,
allow-negative-stock). Caps: 10,000 products / 5,000 customers with
`truncated` flags. `since=<snapshotVersion>` returns
`{unchanged:true}` when nothing feeding the snapshot changed. The
snapshot and the sales **outbox** live in IndexedDB via Dexie
(`apps/web/lib/offline/`), scoped by tenant + branch + user, with a
persisted per-device UUID. No tokens or passwords are ever stored in
IndexedDB/localStorage; the access token stays memory-only and the
refresh token stays in its httpOnly cookie. A non-sensitive cached
session profile (names/role/branches only) lets a cold offline reload
render the shell + POS in "Offline — cached session" mode; the server
revalidates on reconnect and enforces everything at sync time.

**Offline selling.** With no connectivity (or the API unreachable) the
POS searches the snapshot (exact barcode/SKU first), builds the cart
from cached prices (variants, weight quantities, wholesale supported;
serial lines need serials entered; batch FEFO is decided at sync and
the UI says so), picks cached customers (quick-create is disabled
offline), and completes the sale into the outbox with a client UUID
idempotency key. The provisional receipt is marked
**OFFLINE — PENDING SYNC** with a local reference (first 8 chars of
the UUID) — never a fake invoice number. If an online checkout fails
network-wise mid-flight, the same cart + idempotency key is queued to
the outbox instead of being lost.

**Sync.** `POST /sales/sync` takes batches of ≤50 offline sales
(`deviceId` + per-sale `idempotencyKey`, `clientCreatedAt`,
`supersedesKey?`, `forceOversell?`/`forceReason?`, and the normal
create-sale payload), processes them sequentially, each in its own
transaction through the shared sales service, and returns per-item
`SYNCED | DUPLICATE | CONFLICT | REJECTED` with sale id / invoice
number / structured conflict details. One bad item never blocks the
batch. Rules:

- *Duplicates:* same key + identical payload → `DUPLICATE` with the
  original sale/invoice, stock deducted once; same key + different
  payload → `REJECTED` (`IDEMPOTENCY_PAYLOAD_MISMATCH`, 409).
- *Timestamps:* `soldAt = clientCreatedAt`; >5 minutes in the future
  or >30 days old → `REJECTED` with reason.
- *Stock conflicts:* insufficient stock at sync → `CONFLICT` with every
  short line `{product, requested, available}`; no sale is created and
  no invoice number is consumed. The client keeps the sale for human
  review: retry as-is after restocking, edit quantities (new
  idempotency key + `supersedesKey` link, audited), or **force-sync**
  with a reason — force requires OWNER/ADMIN/MANAGER **and**
  `sale.discount`, bypasses the negative-stock/batch-shortfall block
  (expired lots and serial validation still apply) and is audited
  (`sale.offline_sync.force`). Every sync outcome is audited.
- *Guards:* auth, subscription and plan guards behave exactly like
  online `POST /sales` (expired subscription blocks the batch 402;
  snapshot GET stays available read-only). A 401 makes the client
  refresh once and retry; entries stay queued meanwhile.
- *Never silently discarded:* pending/conflict/failed entries are
  never auto-deleted, survive logout and business switching (the UI
  warns and keeps other businesses' queues on-device, syncing only
  under that business's session), and only SYNCED entries older than
  7 days are pruned. Discard is an explicit action requiring a typed
  reason; the discarded row stays in the local log.

**Service worker & background sync.** `public/sw.js` (versioned cache)
serves the app shell/static assets stale-while-revalidate with an
offline navigation fallback to the cached POS shell; it never caches
`/api/`, auth responses, cross-origin or non-GET requests. It
registers in production (or `NEXT_PUBLIC_ENABLE_SW=1` for dev testing).
Background Sync (where supported) uses the `shopmaster-pos-sync` tag:
the worker cannot call the API itself (the token is page-memory only),
so it messages open clients to run the sync engine. The engine also
runs on the `online` event, app/POS load, manual retry, and with
exponential backoff + jitter (60s cap) after failures. Sync status is
visible as a shell badge (pending/conflict/failed counts, other-
business warning) and a POS sync panel with per-entry retry and
conflict resolution. A web app manifest makes the POS installable.

**Manual offline test:** log in online → open POS once (snapshot +
session cache populate; note the snapshot age bar) → DevTools →
Network → *Offline* → reload `/app/pos` → cached-session banner,
search/sell from snapshot, complete sale → provisional OFFLINE receipt,
badge shows 1 pending → try Sync (fails, entry stays) → Network →
*Online* → sale syncs automatically, panel shows SYNCED with the real
invoice number → sell more than stock offline → sync → CONFLICT with
requested/available → restock or edit quantity or force-sync as
manager with a reason → resolved. Also verify: offline logout keeps
the outbox; discard asks for a reason and keeps the log entry.

Deferred: real-device/browser offline click-through (build + unit/API
tests here), batch selection on-device (FEFO at sync), offline
customer quick-create, offline returns, push notifications.

## Status

Phase 0 (foundation scaffold) complete and verified 2026-12-24: install,
lint, typecheck (all 4 packages), unit tests (Vitest + Jest), production
build (web + api + worker), Prisma schema validation, and runtime smoke
checks (`GET /api/v1/health`, web home page) all pass.

Phase 0.5 (infrastructure preparation) prepared 2026-12-24: hardened
`.gitignore` + secret scan, initial commit on `main`, pooled/direct Neon
URLs in Prisma schema, committed initial migration, Upstash/BullMQ-compatible
Redis options with graceful failure handling, `/api/v1/health/ready`
readiness probe, `pnpm verify:infra` (DB query + write round-trip + Redis
PING + real BullMQ job), complete `.env.example` templates, API/worker
Dockerfile, Railway config-as-code (`railway.api.json`,
`railway.worker.json`), Vercel config (`apps/web/vercel.json`), and the
full runbook in [`docs/INFRASTRUCTURE.md`](docs/INFRASTRUCTURE.md).
Awaiting owner accounts/credentials (GitHub, Neon, Upstash) to run live
migration + verification. No production deployment. Phase 1 starts only
after infrastructure verification passes.

Monorepo structure finalized 2026-12-24 per owner spec: `apps/web`,
`apps/api`, `apps/worker`, `packages/shared`, `packages/config`
(plus `packages/db` for Prisma schema/migrations/client). API gained
Swagger (`/api/docs`), URI versioning (`/api/v1`), structured request
logging with correlation ids, and a consistent error envelope.
Full local stack verified end-to-end in the Muse VM (embedded
PostgreSQL + locally compiled Redis, since Docker/apt are unavailable
there): migration applied, `verify:infra --write-test` green including a
real BullMQ job completed by the worker, `/api/v1/health/ready` reporting
database+redis `ok`, web serving HTTP 200. Canonical local setup remains
`docker compose up -d` on a developer machine.

Phase 1 (tenancy, auth, RBAC) implemented and verified locally 2026-12-24:
tenant provisioning transaction, Passport local+JWT, refresh rotation with
reuse detection, RBAC + branch scoping, tenant-scoped Prisma client, audit
log, branches/members endpoints, web login/register/app shell. Lint,
typecheck, tests (incl. cross-tenant isolation) and production build green.

Phase 10 (accounting, CRM, employee management) implemented and verified
locally 2026-12-24: expense categories/expenses/other income with
soft-void audit, bank accounts with transactional balances, cashbook +
bank book, AR/AP aging, P&L reconciling with the dashboard, financial
summary, customer groups with POS group discount + reconciling customer
ledger, employee profiles with salary privacy, attendance, salary/
payroll with expense+payment posting, activity logs. Migration
`20261224080000_phase10_accounting_crm_employees` applied locally;
95 tests green (86 prior + 9 Phase 10 integration).

Phase 11 (specialized modules) implemented and verified locally
2026-12-24: feature-flag resolution + guard, pharmacy batch/FEFO/expiry,
clothing bulk matrix, grocery weight conversion, restaurant
tables/orders/kitchen/billing via shared sales service, electronics
serial/IMEI + warranty. Migration
`20261224090000_phase11_specialized_modules` applied locally.

Phase 12 (SaaS subscription, Super Admin, BD gateways) implemented and
verified locally 2026-12-24: Starter/Basic/Business/Enterprise plans,
Business trial on registration, prorated upgrade/scheduled downgrade/
renewal/cancel, grace+expiry read-only enforcement, plan limits and
plan-feature intersection, SSLCommerz/bKash/Nagad official-API clients
with server-side callback verification (mocked-HTTP integration tests;
unconfigured gateway 503, never fake-paid), Super Admin
overview/MRR/analytics/businesses/plans/users/audit, billing + admin web
UI, landing pricing. Migration
`20261224100000_phase12_subscription_super_admin_gateways` applied
locally; 114 tests green (105 prior + 9 Phase 12 integration).

Phase 13 (notifications & reporting) implemented and verified locally
2026-12-24: shared notification core (7 types, severity, dedupe,
preferences, honest email), event hooks (payment/salary/attendance/
invitation/low-stock), BullMQ daily 08:00 Asia/Dhaka digest + hourly
subscription check, notification center UI; reports module (sales
daily/monthly/yearly, P&L, valuation, stock movement, purchases,
customers, suppliers, employees) with branch/Dhaka filters, CSV (UTF-8
BOM) + server PDF export and printable web page. Migration
`20261224110000_phase13_notifications_reports` applied locally;
126 tests green (114 prior + 12 Phase 13 integration).

Phase 14 (offline-first POS) implemented and verified locally
2026-12-24: branch snapshot API (versioned, since/unchanged), batch
sales sync with per-item SYNCED/DUPLICATE/CONFLICT/REJECTED, structured
stock conflicts, manager force-oversell with reason + audit, supersede
resolution, Dexie IndexedDB snapshot+outbox (never auto-discards
unsynced sales), service worker app-shell cache + Background Sync
wake-up, cached-session offline reload, sync engine with
backoff/401-refresh/manual retry, sync badge/panel with conflict
resolution, provisional offline receipt (no fake invoice number).
Migration `20261224120000_phase14_offline_pos` applied locally;
164 tests green (126 prior + 9 backend offline integration + 29 web
offline/cached-session unit tests).

Phase 15 (security & quality review) completed 2026-12-24: full audit in
[`docs/SECURITY_REVIEW.md`](docs/SECURITY_REVIEW.md) — **not yet
production-ready** (cloud deploy, gateway sandbox verification, SMTP,
backups/monitoring, dependency audit and pen test still outstanding).
Fixes: Redis fail-fast clients (outage no longer hangs requests),
API+web security headers/CSP, CSV formula-injection sanitization,
production env hardening (weak/placeholder JWT secrets refuse boot),
global + expensive-endpoint throttling, CSRF Origin check on refresh,
body-size limits with proper 413s, Swagger off in production,
timing-safe gateway hash compare, audit-metadata secret redaction,
binary-upload rejection, price bounds, public reference-data caching,
hot-path index migration `20261224130000_phase15_security_perf_indexes`.
New 13-test security integration suite (IDOR matrix, headers, CORS,
CSRF, validation, CSV/XSS, payload, throttle, disabled-user switch);
independent audit follow-up fixes: fail-closed NODE_ENV + explicit
dev-token opt-in, sandbox-credential boot refusal, atomic payment
settle/refresh/reset CAS, dashboard profit permission gate, gateway
binding, 128-bit tranIds; 179 tests green.

Full implementation review completed 2026-12-24 (no new module): live
114-check API smoke across grocery/pharmacy/restaurant/electronics demo
businesses, restart persistence, IDOR/permission probes, 182 tests green.
One critical resilience fix (DB outage now returns 503
DATABASE_UNAVAILABLE instead of 500). Detailed per-area verdicts and
remaining issues: [`docs/REVIEW_REPORT.md`](docs/REVIEW_REPORT.md).
Awaiting approval before the next phase.

## Phase 16 — production deployment preparation (staging live, production not yet)

Cloud **staging is live** (2026-12-24): web
https://shopmaster-web.vercel.app (Vercel `shopmaster-web`, root `apps/web`),
API https://shopmaster-api-production.up.railway.app + BullMQ worker
(Railway `shopmaster`, Singapore), Neon PostgreSQL (Singapore, migrations +
seed via pre-deploy), Upstash Redis (Singapore, TLS, noeviction). Push to
`main` auto-deploys all three. **This is not production**: no custom domain,
SMTP, gateway merchant credentials, R2 bucket, paid Railway plan,
backups/monitoring yet — see status table below.

Phase 16 code: `APP_ENV` (staging|production, default production) gateway
credential guard — staging may test sandbox credentials, production refuses
them, staging refuses live credentials; S3-compatible (Cloudflare R2)
presigned uploads (`POST /uploads/presign`, tenant-prefixed keys, purpose
permissions, type/size caps, 503 `STORAGE_NOT_CONFIGURED` until `S3_*` env
set) + product-form upload button with URL-paste fallback;
`scripts/verify-production.mjs` (read-only 13 checks; `--smoke` opt-in
creates a disposable tenant). Guides: [`docs/deployment/`](docs/deployment/)
(VERCEL, BACKEND, DATABASE, ENVIRONMENT, ROLLBACK, TROUBLESHOOTING, CICD).

| Production item | Status |
| --- | --- |
| Web on Vercel + GitHub auto-deploy | ✅ staging live |
| API + worker long-running (Railway) | ✅ staging live (trial plan) |
| Managed PostgreSQL + migrations | ✅ Neon staging |
| Managed Redis | ✅ Upstash staging |
| HTTPS (provider domains) | ✅ |
| CORS exact origin, secure cookies, env validation | ✅ verified |
| CI (lint/typecheck/test/build) | ✅; E2E job + branch protection pending owner |
| Custom domain | ⏳ owner decision/purchase |
| SMTP (reset/verify email) | ⏳ credentials needed |
| Payment gateways sandbox → live | ⏳ merchant accounts needed |
| R2 bucket + token (uploads) | ⏳ code ready, bucket/token needed |
| DB backups/PITR + restore drill | ⏳ Neon paid plan or pg_dump schedule |
| Monitoring/alerting | ⏳ uptime check to configure |
| Railway paid plan | ⏳ trial expires ~30 days from 2026-12-24 |
