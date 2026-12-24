# ShopMaster — Implementation Plan

**Product:** Commercial multi-tenant SaaS for managing different types of shops in Bangladesh
(grocery/mudi, pharmacy, fashion, electronics/mobile, hardware, cosmetics, general retail).
**Status:** Plan prepared 2026-12-24. No ShopMaster code exists yet; nothing has been built or deployed.
**Rule:** The stack below is locked. It will not be changed without the owner's explicit approval.
Anything not in the locked list (e.g. monorepo tooling, error tracking) is flagged as a decision in §14.

---

## 1. Locked technology stack

| Layer           | Locked choice                                                                                                                              |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Frontend        | Next.js (App Router), TypeScript, Tailwind CSS, shadcn/ui                                                                                  |
| Backend         | NestJS, TypeScript, REST API                                                                                                               |
| Database        | PostgreSQL with Prisma ORM                                                                                                                 |
| Cache           | Redis                                                                                                                                      |
| Background jobs | BullMQ, separate worker process                                                                                                            |
| Auth            | NestJS Passport, secure JWT access tokens + refresh-token rotation                                                                         |
| Frontend state  | Zustand (client state) + TanStack Query (server state)                                                                                     |
| Validation      | Zod (frontend), class-validator (backend)                                                                                                  |
| Offline POS     | IndexedDB + Dexie.js + Service Workers                                                                                                     |
| Storage         | S3-compatible object storage                                                                                                               |
| Testing         | Vitest, Jest, Playwright                                                                                                                   |
| Deployment      | Frontend: Vercel · Backend: Railway / Render / VPS · DB: managed PostgreSQL · Redis: managed Redis · Worker: separate long-running service |
| Architecture    | Modular monolith · Multi-tenant SaaS · API-first · RBAC · Secure tenant data isolation                                                     |

---

## 2. Muse environment inspection (2026-12-24)

| Item                        | Finding                                                                                                                                               |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| OS / shell                  | Linux VM, bash, root user, home `/home/hatch` (persists across restarts; anything outside `~` is ephemeral)                                           |
| Node.js                     | **v24.22.1**                                                                                                                                          |
| npm                         | **10.9.4** (registry reachable, ping OK)                                                                                                              |
| Bun                         | 1.4.4 available (not part of locked stack — will not be used for ShopMaster runtime)                                                                  |
| pnpm / yarn / corepack      | **Not installed** — pnpm can be installed via npm when scaffolding starts                                                                             |
| Git                         | 2.43.0                                                                                                                                                |
| Python                      | 3.12.3 (tooling only)                                                                                                                                 |
| Docker / Podman             | **Not available** — no local containers in this environment                                                                                           |
| PostgreSQL / Redis binaries | **Not installed locally**                                                                                                                             |
| Disk / RAM / CPU            | ~149 GB free disk, ~7.8 GB RAM, 4 vCPU visible (shared cell)                                                                                          |
| Internet                    | Available (npm registry, web)                                                                                                                         |
| Vercel                      | Connector already connected (used for Protein Organic) — reusable for ShopMaster frontend                                                             |
| Existing code in workspace  | `~/workspace/protein-organic-vercel/` (Next.js 14 site, live) + Muse artifact version. **No ShopMaster code, folders, or references exist anywhere.** |

### Consequences for development here

1. **Preserve existing code:** Protein Organic stays completely untouched. ShopMaster gets a fresh
   directory: `~/workspace/shopmaster/`. No shared code, no shared deployment.
2. **No Docker** means local Postgres/Redis via containers is impossible in this VM. Development will use
   **managed dev services** (e.g. Neon/Supabase free Postgres + Upstash free Redis — final pick in §14),
   while the repo still ships a `docker-compose.yml` so the owner/any developer can run Postgres+Redis
   locally on their own machine. Same Prisma schema and env vars either way.
3. **Long-running processes** (NestJS API, BullMQ worker) can run in this VM for development/testing,
   but the VM is not production hosting. Production follows §12.
4. Node 24 is newer than typical LTS targets; we will pin `engines` and CI to an LTS line (Node 22)
   for deployment compatibility while developing on 24 — verify no Node-24-only APIs are used.

---

## 3. Architecture

```
                        ┌────────────────────────────────────────────┐
   Browser / PWA  ────► │  Next.js App Router (Vercel)               │
   (owner, manager,     │  - Marketing site + tenant app + POS       │
    cashier; POS works  │  - Zustand + TanStack Query, Zod           │
    offline via Dexie)  │  - Service Worker (app shell only)         │
                        └──────────────────┬─────────────────────────┘
                                           │ HTTPS REST /api/v1
                        ┌──────────────────▼─────────────────────────┐
                        │  NestJS API (Railway/Render/VPS)           │
                        │  Modular monolith, Passport JWT + RBAC     │
                        │  Tenant context on every request           │
                        └───┬──────────────┬──────────────┬──────────┘
                            │              │              │
                    ┌───────▼──────┐ ┌─────▼─────┐ ┌──────▼───────────────┐
                    │ PostgreSQL   │ │  Redis    │ │ S3-compatible        │
                    │ (Prisma,     │ │ cache +   │ │ storage (product     │
                    │  RLS-ready)  │ │ BullMQ    │ │ images, invoices,    │
                    └───────▲──────┘ └─────┬─────┘ │ exports)             │
                            │              │       └──────────────────────┘
                        ┌───┴──────────────▼─────────────────────────┐
                        │  Worker (same codebase, worker entrypoint) │
                        │  BullMQ processors: reports, SMS/email,    │
                        │  imports, backups, subscription dunning    │
                        └────────────────────────────────────────────┘
```

Key decisions inside the locked architecture:

- **Modular monolith:** one NestJS codebase, strict module boundaries (§6). Modules communicate via
  service interfaces/events inside the process, never by reaching into another module's tables directly.
  This keeps one deployable (×2 entrypoints: API + worker) while preserving a future extraction path.
- **API-first:** the REST API is the product surface. Web app, future mobile app, and any partner
  integration all consume the same versioned API. OpenAPI (Swagger) generated from NestJS decorators.
- **Worker = same repo, separate process:** `apps/api` (HTTP) and `apps/worker` (BullMQ)
  (BullMQ processors, no HTTP). Deployed as two services from one build; scales independently.

---

## 4. Multi-tenancy & data isolation (the critical design)

**Model: shared database, shared schema, `tenantId` on every tenant-owned row** — the standard,
cost-effective model for SME SaaS at this scale, hardened in layers:

1. **Tenant resolution:** tenant is derived **only** from the authenticated JWT (`tenantId` claim,
   set at login from the user's membership) — never from a client-supplied header/body/query.
   Platform super-admin uses a separate auth realm and explicit, audited tenant impersonation.
2. **Prisma enforcement:** a Prisma client extension injects `tenantId` into every query on
   tenant-scoped models and rejects unscoped queries in development/tests. Developers cannot
   "forget" the filter.
3. **PostgreSQL Row-Level Security (defense in depth):** RLS policies keyed on
   `current_setting('app.tenant_id')`, set per-transaction by the API. Even a buggy query or raw SQL
   cannot cross tenants. (Prisma + RLS needs care with connection pooling — use transaction-scoped
   `SET LOCAL`, direct/pooled connection strategy decided in Phase 1 and covered by isolation tests.)
4. **Schema rules:** every tenant table has `tenantId` FK; unique constraints are composite
   (`@@unique([tenantId, sku])`, `@@unique([tenantId, phone])`); every index on tenant tables
   **leads with `tenantId`**; cross-tenant FK references are impossible via composite FKs where practical.
5. **Cache/queue/storage namespacing:** Redis keys prefixed `t:{tenantId}:…`; BullMQ jobs carry
   `tenantId` and processors re-establish tenant context; S3 keys prefixed `tenants/{tenantId}/…`
   with presigned URLs only, never public buckets.
6. **Isolation tests are a release gate:** automated tests create two tenants and attempt cross-tenant
   read/write/delete on every module's endpoints; CI fails if any succeed. This suite grows with each module.

**Tenant lifecycle:** signup → tenant + owner user + default branch + seeded roles/settings created in
one transaction → trial plan → paid plan / suspended (read-only grace) → cancelled (export window,
then deletion per retention policy). Shop _type_ (grocery/pharmacy/fashion/…) is a tenant attribute
that toggles features (e.g. expiry/batch tracking for pharmacy, size/color variants for fashion)
via a feature-flag table per tenant/plan — one codebase for all shop types.

**Branches:** a tenant (shop business) has 1..n branches/outlets. Users are assigned to branches;
stock, POS sessions, and sales are branch-scoped. RBAC checks role **and** branch assignment.

---

## 5. Repository layout (proposed — tooling decision in §14)

```
shopmaster/
├── apps/
│   ├── web/                  # Next.js App Router (Vercel)
│   │   ├── app/              # (marketing) / (auth) / (app) dashboard / pos
│   │   ├── components/ui/    # shadcn/ui components
│   │   ├── features/         # per-domain UI + TanStack Query hooks
│   │   ├── lib/              # api client, auth, dexie db, sync engine
│   │   └── stores/           # Zustand stores (session, POS cart, UI)
│   └── api/                  # NestJS modular monolith
│       └── src/
│           ├── main.ts       # HTTP entrypoint
│           ├── worker.ts     # BullMQ worker entrypoint
│           ├── common/       # guards, interceptors, filters, decorators, pipes
│           ├── modules/      # §6 domain modules
│           └── infra/        # prisma, redis, queue, storage, mail/sms adapters
├── packages/
│   ├── db/                   # Prisma schema, migrations, seed
│   ├── shared/               # enums, constants, money/date utils, API types (no runtime deps)
│   └── config/               # shared tsconfig / eslint / tailwind preset
├── e2e/                      # Playwright
├── docker-compose.yml        # local Postgres + Redis for developer machines
├── .github/workflows/        # CI: lint, typecheck, unit, integration, e2e, isolation tests
└── docs/                     # this plan, ADRs, API notes
```

Package manager: **pnpm workspaces** (recommended; installable here via npm). Turborepo optional later —
not required at this size; `pnpm -r` scripts suffice. Both are tooling, not stack changes, but still
listed in §14 for approval.

---

## 6. Backend modules (NestJS)

| Module            | Responsibility                                                                                                                | Core entities                                          |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `auth`            | Passport local + JWT strategies, refresh rotation, sessions/devices, password reset, OTP (later)                              | User, RefreshToken (hashed), Session                   |
| `tenancy`         | Tenant signup/provisioning, shop type, feature flags, tenant settings                                                         | Tenant, TenantSettings, FeatureFlag                    |
| `billing`         | Plans, subscriptions, trials, invoices, payment webhooks (bKash/Nagad/SSLCommerz — §14)                                       | Plan, Subscription, Invoice, Payment                   |
| `identity`        | Users, memberships, roles, permissions, branch assignment                                                                     | Membership, Role, Permission, BranchUser               |
| `branches`        | Outlets, warehouses, registers/counters                                                                                       | Branch, Register                                       |
| `catalog`         | Products, variants (size/color), categories, brands, units & unit conversion, barcodes, pricing, VAT class                    | Product, Variant, Category, Brand, Unit, PriceList     |
| `inventory`       | Stock per branch, **stock ledger** (append-only movements), adjustments, transfers, low-stock alerts, batch/expiry (pharmacy) | StockItem, StockMovement, Transfer, Adjustment, Batch  |
| `purchasing`      | Suppliers, purchase orders, goods receipt, purchase returns, supplier payable                                                 | Supplier, PurchaseOrder, GoodsReceipt, SupplierPayment |
| `sales`           | POS sales, orders, quotations, returns/exchanges, discounts, VAT, payments split (cash/bKash/card/credit)                     | Sale, SaleItem, SalePayment, Return                    |
| `customers`       | Customer profiles, **baki/credit ledger**, loyalty (later), customer groups                                                   | Customer, CustomerLedgerEntry                          |
| `expenses`        | Expense categories, branch expenses, petty cash                                                                               | Expense                                                |
| `accounting-lite` | Day book, cash/bank/mobile-banking accounts, receivables/payables summary (not full double-entry in MVP)                      | Account, LedgerEntry                                   |
| `reports`         | Dashboard KPIs, sales/inventory/profit reports, exports (CSV/PDF via worker)                                                  | ReportJob                                              |
| `notifications`   | SMS/email/push adapters, templates, low-stock & dues reminders                                                                | Notification, Template                                 |
| `files`           | Presigned S3 uploads, image processing jobs                                                                                   | FileObject                                             |
| `audit`           | Append-only audit log of sensitive actions (price change, delete, refund, login)                                              | AuditLog                                               |
| `platform`        | Super-admin: tenants, plans, impersonation (audited), system health                                                           | —                                                      |
| `sync`            | Offline POS batch ingestion, idempotency, conflict results (§9)                                                               | SyncBatch, IdempotencyKey                              |

**Cross-cutting rules**

- Money is **integer poisha** (BDT minor unit) in DB and API (`amountPoisha`), formatted only at the
  edge. No floats for money, ever. Quantities use `Decimal` (weighted goods: kg/litre).
- All timestamps UTC in DB; display `Asia/Dhaka`. Business date (for day-close reports) computed in
  tenant timezone.
- Soft delete (`deletedAt`) on master data; hard delete only via platform retention jobs.
- Every mutating endpoint: auth → permission check → tenant/branch scope → DTO validation
  (class-validator, whitelist + forbid unknown) → transaction → audit entry where sensitive.
- API conventions: `/api/v1/…`, cursor/offset pagination with capped page size, consistent error
  envelope `{ error: { code, message, details } }`, `Idempotency-Key` header on POST sales/payments,
  request-id tracing, rate limiting (Redis) on auth + public endpoints.

---

## 7. Authentication & RBAC

**Auth (Passport + JWT):**

- Access token: short-lived (15 min), signed JWT with `sub`, `tenantId`, `membershipId`, role/permission
  version. Kept in memory on the frontend (Zustand), never `localStorage`.
- Refresh token: opaque, **rotated on every use**, stored hashed in DB with device/session metadata,
  delivered as `httpOnly; Secure; SameSite` cookie scoped to the auth path. **Reuse detection:** presenting
  an already-rotated token revokes the whole token family and forces re-login.
- Login throttling + lockout backoff (Redis), bcrypt/argon2 password hashing, password reset via
  signed single-use token (email/SMS), session list + "log out all devices".
- CORS locked to the web origin(s); CSRF posture relies on SameSite cookie + custom header check on
  refresh endpoint. Security headers via Helmet; strict DTO whitelisting against mass assignment.

**RBAC:**

- Permission catalog (e.g. `product.create`, `sale.refund`, `report.profit.view`, `settings.manage`)
  seeded in code; roles are tenant-editable bundles of permissions.
- Default roles: **Owner, Admin, Manager, Cashier, Inventory Officer, Accountant, Viewer** —
  plus branch assignment scoping (a cashier sees only their branch).
- Enforcement: `@RequirePermission()` guard on every endpoint; frontend hides UI by permission but
  **never** relies on it for security. Permission changes bump a version claim so stale tokens refresh.
- Platform super-admin is a separate realm — no tenant role can reach platform endpoints.

---

## 8. Frontend (Next.js App Router)

- **Route groups:** `(marketing)` landing/pricing/signup · `(auth)` login/forgot/reset ·
  `(app)` tenant dashboard · `pos` full-screen POS (installable PWA) · `platform` super-admin.
- **Tenant addressing:** single app domain with tenant from JWT (recommended for MVP);
  `shopname.shopmaster.…` subdomains can be added later without schema change (§14).
- **State:** TanStack Query for all server state (cache keys include tenantId; invalidated on tenant
  switch), Zustand for session, POS cart, and UI state only. No server data duplicated into Zustand.
- **Forms:** react-hook-form + Zod schemas mirroring backend DTOs; shared enums/constants from
  `packages/shared` to prevent drift.
- **UI:** Tailwind + shadcn/ui, dark/light, Bangla + English i18n-ready (strings externalized from
  day one; full Bangla translation can land after MVP), BDT formatting (৳, lakh-style grouping option),
  thermal receipt printing (58/80mm CSS print) + A4 invoice.
- **Performance:** Server Components for marketing/static, client components for app/POS;
  route-level code splitting so POS bundle stays lean for low-end shop PCs/tablets.

---

## 9. Offline POS & sync design

The POS must keep selling through Bangladesh's power/internet cuts. Design:

- **Local store (Dexie/IndexedDB):** cached catalog snapshot (products, prices, barcodes, customers),
  cart state, completed offline sales, and an **outbox** queue. Service Worker caches only the app
  shell/static assets — never API responses containing tenant data.
- **Offline sale flow:** cashier completes sale locally → sale gets a client-generated UUID +
  local sequence → written to Dexie + outbox → receipt prints immediately. Stock shown locally is
  advisory ("last synced").
- **Sync protocol:** when online, client POSTs outbox batches to `/api/v1/sync/sales` with per-sale
  **idempotency keys** (client UUID). Server processes each in a transaction: dedupe by
  `(tenantId, clientSaleId)`, validate prices/permissions at time of sale, decrement stock via ledger,
  record payments/customer credit. Response returns per-item results: `accepted | duplicate | rejected(reason)`.
  Rejected items surface in a manager "sync issues" screen — never silently dropped.
- **Conflict policy:** server is authoritative for stock and money. Offline oversell is accepted as a
  completed sale (goods already left the shop) and flagged as negative-stock for manager review,
  rather than rejecting a real-world transaction. Catalog/price changes are server-wins; POS refreshes
  its snapshot on reconnect and on a schedule.
- **Session expiry offline:** POS keeps a scoped offline grace (device-bound, cashier PIN unlock)
  so an expired access token doesn't stop selling; sync requires fresh auth. Exact grace window is a
  security decision (§14).
- **Register sessions:** open/close counter with opening float, expected vs counted cash (Z-report),
  works offline and syncs like sales.

---

## 10. Background jobs (BullMQ) & Redis use

Queues (all jobs carry `tenantId`; processors set tenant context + RLS):
`reports` (PDF/CSV generation → S3 → notify) · `notifications` (SMS/email sending with provider
retry) · `imports` (product/customer CSV import with row-level error report) · `billing`
(trial-ending, dunning, invoice generation, suspension) · `inventory` (low-stock/expiry scans) ·
`media` (image resize/thumbnail) · `maintenance` (token cleanup, retention/deletion, backups trigger).

Redis also serves: API rate limiting, login throttling, short-lived cache (tenant settings, permission
sets, dashboard aggregates with tenant-prefixed keys + explicit invalidation), and BullMQ transport.
Cache is never the source of truth; the app must run correctly with a cold Redis.

---

## 11. Testing & quality gates

| Layer                      | Tool             | What is covered                                                                                                       |
| -------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------- |
| Unit (frontend + shared)   | Vitest           | Money math, Zod schemas, POS cart logic, sync queue logic                                                             |
| Unit/integration (backend) | Jest             | Services, guards, RBAC matrix, tenant isolation suite (§4), auth rotation/reuse, stock ledger invariants, sync dedupe |
| E2E                        | Playwright       | Signup → setup → product → POS sale (online + offline→sync) → report; cross-tenant access attempts; role restrictions |
| Contract                   | OpenAPI snapshot | Breaking API changes caught in CI                                                                                     |

CI (GitHub Actions) on every PR: install → lint → typecheck → unit → integration (ephemeral
Postgres+Redis services) → build web+api+worker → Playwright smoke. **Tenant-isolation and
money/stock invariant tests are merge-blocking.** Migrations are reviewed like code; seed data
creates a demo tenant per shop type for manual QA.

Security baseline: Helmet, CORS allowlist, rate limits, DTO whitelisting, hashed refresh tokens,
presigned-only storage, secrets only via env/secret manager, dependency audit in CI, audit log on
sensitive actions, regular managed-DB backups + tested restore (§12).

---

## 12. Deployment & environments

| Piece         | Production                                                                | Notes                                                                                                       |
| ------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Web           | **Vercel** (already connected)                                            | Preview deployments per PR; production domain + SSL                                                         |
| API           | Railway **or** Render **or** VPS (decision §14)                           | Docker image from repo; health endpoint; horizontal scale behind LB later                                   |
| Worker        | Same platform, separate service/process                                   | Same image, worker entrypoint; no public port                                                               |
| PostgreSQL    | Managed (Neon / Supabase / Railway / Render PG)                           | Automated backups + PITR where available; connection pooling (PgBouncer/built-in) with RLS strategy from §4 |
| Redis         | Managed (Upstash / Railway / Render)                                      | Persistence on for BullMQ durability                                                                        |
| Storage       | S3-compatible (Cloudflare R2 / AWS S3 / Backblaze B2)                     | Private bucket, presigned URLs, lifecycle rules for exports                                                 |
| Email/SMS     | Provider TBD (§14)                                                        | Transactional email + BD SMS gateway for OTP/dues reminders                                                 |
| Observability | Structured logs (pino), error tracking + uptime checks (provider TBD §14) | Request-id across web→api→worker                                                                            |

Environments: `local` (docker-compose or managed dev DB/Redis) → `staging` (Vercel preview + staging
API/DB, seeded demo tenants) → `production`. Config via env vars only; `.env.example` documents every
variable (`DATABASE_URL`, `REDIS_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `S3_*`, `WEB_ORIGIN`,
payment/SMS keys…). Prisma migrations run as a release step, never auto-run on app boot in production.
Rollback = previous image + backward-compatible migrations (expand/contract pattern).

**Bangladesh specifics baked in:** BDT + poisha integers, Asia/Dhaka business dates, bKash/Nagad as
sale payment methods (manual record in MVP; gateway integration for subscription billing in Phase 6),
customer baki (credit) ledger as a first-class feature, VAT fields on products/invoices with
Mushak-style invoice layout option, Bangla-ready UI, low-bandwidth/offline-first POS, thermal printing.

---

## 13. Phased delivery plan

Estimates are rough single-developer-with-Muse effort ranges, for sequencing — not commitments.
Each phase ends deployed to staging with its tests green; no phase starts by breaking the previous one.

### Phase 0 — Foundation (repo, tooling, CI)

Monorepo scaffold (web/api/packages), TypeScript strict, lint/format, env validation, docker-compose,
GitHub Actions CI, Prisma init + first migration, health endpoints, README + ADR log.
_Accept:_ fresh clone → install → dev servers up → CI green.

### Phase 1 — Tenancy, auth, RBAC core

Tenant signup/provisioning, Passport local+JWT, refresh rotation + reuse detection, sessions,
roles/permissions/guards, branch model, Prisma tenant extension + RLS, isolation test suite,
audit log skeleton, web auth screens + app shell (shadcn layout, sidebar, tenant switcher placeholder).
_Accept:_ two tenants cannot see/touch each other's data in automated tests; login/refresh/logout/
device-revoke flows work end-to-end.

### Phase 2 — Catalog & inventory

Categories/brands/units/products/variants/barcodes/pricing/VAT, CSV import (worker), S3 product
images, stock per branch + append-only ledger, adjustments/transfers, low-stock alerts, batch/expiry
flag for pharmacy-type tenants.
_Accept:_ stock quantity always equals ledger sum (invariant test); import of 1,000 products with
error report works.

### Phase 3 — POS & sales (online first, then offline)

Register sessions, POS UI (barcode search, cart, split payments incl. bKash/Nagad/cash/credit,
discounts, VAT), receipts (thermal + A4), returns/exchanges, customer baki ledger, day-close/Z-report.
Then Dexie offline mode + outbox sync (§9) + service worker + PWA install.
_Accept:_ full sale in <30s at counter; airplane-mode sale syncs exactly once on reconnect
(Playwright offline test); duplicate sync never double-decrements stock.

### Phase 4 — Purchasing, suppliers, expenses

Suppliers, purchase orders → goods receipt → stock-in via ledger, purchase returns, supplier
payables/payments, expense tracking, accounts (cash/bank/mobile) day book.
_Accept:_ purchase-to-stock-to-sale money trail reconciles in reports.

### Phase 5 — Dashboard, reports, notifications

KPI dashboard (today's sales, dues, low stock, profit estimate), sales/inventory/customer-dues
reports, CSV/PDF export via worker, SMS/email notifications (dues reminder, low stock, daily summary).
_Accept:_ report totals match ledger/sales sums on seeded data; exports download via presigned URL.

### Phase 6 — SaaS billing & platform admin

Plans/trials/subscriptions, payment gateway (SSLCommerz and/or bKash — §14), webhooks with signature
verification + idempotency, dunning/suspension/grace, super-admin console (tenants, plans, audited
impersonation, feature flags per plan/shop type).
_Accept:_ trial→paid→past-due→suspended lifecycle fully automated and tested with gateway sandbox.

### Phase 7 — Hardening & launch readiness

Playwright coverage of critical journeys, load sanity check on POS/sync/report endpoints, backup
restore drill, security review pass (headers, rate limits, dependency audit), Bangla translation,
marketing site + pricing + onboarding checklist, production deployment + monitoring/alerts,
data-export & account-deletion flows (trust/compliance).
_Accept:_ launch checklist signed off; restore-from-backup demonstrated on staging.

### Later (post-MVP, same architecture)

Full double-entry accounting, loyalty points, e-commerce storefront per tenant, courier integration
(Pathao/Steadfast), HR/payroll-lite, mobile app on same API, subdomain tenants, advanced analytics.

**MVP cut line:** Phases 0–5 = sellable product for a single-branch shop (multi-branch data model
present from Phase 1). Phase 6 turns it into self-serve SaaS; until then tenants can be onboarded
manually. First target vertical (§14) decides which shop-type features get polish first.

---

## 14. Decisions needed from owner (defaults proposed — work can start on defaults)

1. **Monorepo tooling:** pnpm workspaces (recommended) vs npm workspaces. _Default: pnpm._
2. **Tenancy model:** shared schema + `tenantId` + RLS (§4, recommended) vs schema-per-tenant.
   _Default: shared schema + RLS._
3. **Tenant addressing:** single domain, tenant from login (recommended for MVP) vs subdomains now.
   _Default: single domain._
4. **First shop vertical for MVP polish:** grocery / pharmacy / fashion / electronics / general.
   _Default: general retail + grocery (barcode, weight units, baki)._
5. **Dev database/Redis while building here** (no Docker in this VM): Neon + Upstash free tiers
   (recommended) vs owner-provided managed instances. _Default: Neon + Upstash, owner creates
   accounts or approves Muse to guide setup; credentials via secure entry, never in chat._
6. **Production backend host:** Railway vs Render vs VPS. _Default: Railway (API+worker+Redis in one
   place, simple), revisit at scale._
7. **Subscription payment gateway:** SSLCommerz (cards+bKash+Nagad in one) vs direct bKash PGW.
   _Default: SSLCommerz in Phase 6; manual bKash collection before that._
8. **SMS provider** (OTP, dues reminders): e.g. a BD gateway (Alpha/BulkSMSBD/etc.) — pick in Phase 5.
9. **Offline POS grace:** how long a logged-in POS may keep selling offline before re-auth
   (e.g. 24h / 72h). _Default: 72h with cashier PIN unlock._
10. **Add-ons not in locked stack** (need approval if wanted): Sentry (errors), pino is in-ecosystem
    logging; product analytics. _Default: structured logs only until Phase 7._

---

## 15. Immediate next step (on approval)

Phase 0 scaffold in `~/workspace/shopmaster/`:

1. Install pnpm, init workspace, create `apps/web` (Next.js App Router + Tailwind + shadcn/ui init),
   `apps/api` (NestJS), `packages/db` (Prisma), `packages/shared`, `packages/config`.
2. TypeScript strict + ESLint/Prettier shared config; env validation (Zod) in both apps.
3. `docker-compose.yml` (Postgres 16 + Redis 7) for developer machines + `.env.example`.
4. First Prisma schema slice: Tenant, User, Membership, Role, Permission, Branch, RefreshToken, AuditLog.
5. CI workflow (lint/typecheck/test/build) + README with setup instructions.
6. Verify: install, typecheck, build web+api, run placeholder tests — report results honestly,
   including anything that could not be verified without managed DB/Redis credentials.

Existing Protein Organic code and deployment remain untouched throughout.
