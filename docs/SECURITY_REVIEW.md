# ShopMaster — Security & Quality Review (Phase 15)

Date: 2026-12-24 · Scope: full monorepo at Phase 14 (`3070942`) + Phase 15 fixes.
Method: code sweep (tenant scoping, guards, raw SQL, DTO bounds, logging),
live probes against the running local API/web, new security integration
suite, dependency/index/test inventory audit, local benchmark.

## Production-readiness verdict

**NOT production-ready yet.** The application code is in good shape
(179 tests green, tenant isolation + RBAC + payment-callback verification
all test-proven), but launch blockers remain outside the code:

1. No cloud deployment exists (Neon/Upstash/Railway/Vercel credentials
   still needed); nothing has run behind real TLS/a real proxy.
2. Payment gateways have never completed a real sandbox transaction
   (merchant accounts needed) — verification logic is mock-proven only.
3. No SMTP, so email verification/reset/invitation mail cannot deliver.
4. No backups/restore drill, monitoring/alerting, or error tracking.
5. No independent penetration test; no browser/device QA pass
   (Playwright chromium could not download in the build VM; e2e specs
   exist but have not executed).
6. `pnpm audit` could not run (managed registry blocks the audit
   endpoint) — dependency CVEs are **unknown**, not clean. Run
   OSV-Scanner/Dependabot against `pnpm-lock.yaml` before launch.
7. PostgreSQL RLS is still deferred (app-layer tenant scoping only).

## Findings fixed in Phase 15

| #   | Severity | Finding                                                                                                                                                                                           | Fix                                                                                                                                                                                                          |
| --- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F1  | High     | Redis outage hung request handlers indefinitely: rate-limit/health clients used BullMQ connection options (offline queue + unlimited retries), so "fail-open" never engaged — observed live twice | `failFast` Redis clients (no offline queue, 1s connect/command timeout) for rate-limit + health; health waits for `ready` before ping                                                                        |
| F2  | High     | No security headers on API or web; `X-Powered-By: Express` exposed                                                                                                                                | API: nosniff/DENY/no-referrer/CORP/Permissions-Policy, strict CSP `default-src 'none'` for JSON API, HSTS in prod, powered-by off. Web: CSP + same header set via `next.config.ts`, `poweredByHeader: false` |
| F3  | Medium   | CSV formula injection: exported cells starting `= + - @` executed in spreadsheets                                                                                                                 | `csvEscape` prefixes string cells with `'`; numbers untouched; regression test                                                                                                                               |
| F4  | Medium   | Production could boot with missing/weak JWT secrets (min 16, optional), no DB/Redis, http origins, or the `.env.example` placeholder secrets (long enough to pass length checks)                  | Env `superRefine`: production requires DATABASE_URL/REDIS_URL, JWT secrets ≥32 chars, distinct, non-placeholder, https-only WEB_ORIGIN                                                                       |
| F5  | Medium   | No global API throttling; expensive endpoints (export/import/reports/snapshot/run-checks/callbacks) unthrottled                                                                                   | Redis fixed-window global guard: 3000/min/IP global, 120/min/IP expensive paths, health exempt, fail-open documented; env-tunable                                                                            |
| F6  | Medium   | CSRF: cookie-authenticated `POST /auth/refresh` relied on SameSite=Lax only                                                                                                                       | Origin/Referer allowlist check when present (stops same-site subdomain abuse); Bearer endpoints documented CSRF-immune                                                                                       |
| F7  | Medium   | Oversized/malformed JSON returned 500; body limits implicit                                                                                                                                       | Explicit limits (JSON 2MB, urlencoded 100KB); filter maps body-parser errors to 413/400                                                                                                                      |
| F8  | Medium   | Swagger published full API map in any environment                                                                                                                                                 | Disabled in production unless `ENABLE_SWAGGER=true`                                                                                                                                                          |
| F9  | Low      | SSLCommerz `verify_sign` compared with `===` (timing)                                                                                                                                             | `timingSafeEqual`                                                                                                                                                                                            |
| F10 | Low      | Audit metadata could persist secrets if a caller passed them                                                                                                                                      | Recursive redaction of password/token/secret/cookie/api-key keys in `PrismaService.audit`                                                                                                                    |
| F11 | Low      | CSV import accepted binary payloads; product price fields had no upper bound (DB int overflow → 500)                                                                                              | NUL-byte sniff rejection (10MB + 5000-row caps already existed); `@Max(2_000_000_000)` on poisha price fields                                                                                                |
| F12 | Low      | Public plans/business-types ran seed upsert writes on every unauthenticated request                                                                                                               | 60s in-process TTL cache; plan edits invalidate                                                                                                                                                              |
| F14 | High | `NODE_ENV` defaulted to development: a prod deploy forgetting it would leak dev reset/verify/invite tokens in API responses, drop Secure cookie, skip secret checks | Default `production` (fail closed); dev tokens additionally require explicit `ALLOW_DEV_TOKENS=true`, refused in production |
| F15 | High | Gateway `*_IS_SANDBOX` defaulted true: live credentials + forgotten flag = fake sandbox money activates real plans | Production boot refused when gateway credentials present with sandbox=true |
| F16 | High | Payment settle was check-then-act: concurrent IPN+success could both activate and extend subscription twice | Atomic CAS claim (`status != PAID` → PAID) inside the activation transaction; concurrent-callback regression test |
| F17 | High | Platform-disabled user could re-mint access tokens indefinitely via switch-business (no disabled check) | Central disabled check in `issueAccessToken` (covers switch/invite/login); regression test |
| F18 | Medium | Refresh/reset/invitation consumption races (concurrent same-token use) | CAS claims on refresh rotation, auth-token consume, invitation accept |
| F19 | Medium | Unauthenticated SSLCommerz fail callback flipped payments to FAILED + tranId oracle (32-bit random) | Fail callback settles nothing, uniform response; tranId now 128-bit random; callback tranId taken only from gateway verification response; gateway + currency BDT binding enforced in settle |
| F20 | Medium | Dashboard profit/COGS/expenses visible to cashier/employee (`dashboard.view` only); reports P&L open to manager/viewer | Profit fields null without `accounting.view`/`report.profit.view`; P&L report requires `report.profit.view`; PermissionsGuard merges class+handler permissions |
| F21 | Medium | Stock-ledger lock SELECTs lacked tenantId; restaurant order `customerId` stored unvalidated; tenant extension passed unknown ops unscoped and allowed tenantId in update data | Tenant filter in all 4 lock selects; customer validated tenant-scoped; extension deny-by-default + strips tenantId from update data |
| F22 | Medium | Login limit per IP+email only; INCR+EXPIRE non-atomic (permanent lockout key possible) | Per-account counter (25/15min) + atomic Lua window for all limiters |
| F23 | Low | Billing invoices/payments readable by any employee; gateway HTTP no timeout; JWT alg unpinned; logout required valid access token; password >72 bytes silently truncated by bcrypt | Owner/admin gate on billing reads; 15s gateway fetch timeout; HS256 pinned sign+verify; logout via refresh cookie + Origin check; password max 72 |
| F13 | Low      | `req.ip` behind a proxy would be the proxy (rate limits/audit wrong) or spoofable if trust-proxy blindly on                                                                                       | `TRUST_PROXY_HOPS` env (default 0), set 1 behind Railway/Render                                                                                                                                              |

## Verified OK (evidence)

- **Tenant isolation**: tenant context only from JWT/membership; new IDOR
  matrix test (tenant B GET/PATCH/DELETE on A's product/customer/supplier/
  employee/bank-ledger/sale/branch → 403/404, resource untouched);
  client-supplied `tenantId` rejected/ignored. All 45 tenant models have
  a tenant-leading index/unique.
- **Auth**: bcrypt hashing, 15-min access JWT, rotating hashed refresh
  tokens with reuse family-revocation, httpOnly/SameSite=Lax/Secure-in-prod
  cookie, 32-byte reset/verify tokens (hashed, single-use, expiry),
  generic forgot/resend/login errors, login rate limit 5/15min,
  disabled-user + suspended-tenant enforcement, session revocation.
- **Authorization**: every non-public controller guarded; public
  inventory is health, billing plans, business-types, auth entry points,
  gateway callbacks — asserted by test (14 protected paths → 401/403
  anonymous; platform endpoints 403 for tenant owner).
- **Injection**: no `$queryRawUnsafe` with interpolated user input (the
  3 uses in notifications are `$1`-parameterized); all other raw SQL is
  Prisma tagged-template parameterized. Stored XSS payload is served as
  inert JSON with nosniff; React escaping everywhere except one static
  theme script in `layout.tsx`. Image/logo URLs restricted to http(s)
  (`javascript:`/`data:` rejected, tested). No server-side fetch of
  user-controlled URLs (gateway HTTP targets are fixed provider hosts).
- **Validation**: global whitelist + forbid-unknown DTO pipe; numeric
  bounds on quantity/discount/tax/prices; pagination caps (pageSize
  ≤200); date-range caps in dashboard/reports.
- **Payment callbacks**: SSLCommerz hash + validation-API, bKash
  execute+query, Nagad RSA verify; activation only on verified
  amount/currency/tran match; replay idempotent; mismatch/bad-hash →
  FAILED, no activation (Phase 12 tests). Unconfigured gateway → 503,
  never a fake success.
- **Secrets**: `.env` untracked and never in git history; examples hold
  placeholders/empties only; no credential patterns in tree; logs carry
  method/path/status/correlation-id only (no bodies/tokens).
- **Dockerfile**: multi-stage, non-root `USER node`, frozen lockfile,
  `.dockerignore` excludes `.env`. Gaps below.

## Performance

- Indexes: hot paths already strong (Sale/StockMovement/Payment).
  Phase 15 migration `20261224130000` adds AuditLog entity/action,
  StockMovement reference, Membership.roleId, BillingPayment
  invoice/gatewayTxn, Notification entity, Sale cashier + paymentStatus
  composite. EXPLAIN confirms new indexes used (Sale list seq-scans on
  the tiny local table — planner is correct at that size).
- Local benchmark (single VM, demo tenant, n=50, **local only**):
  health p95 2.6ms, dashboard summary p95 33ms, POS search p95 19ms,
  products list p95 16ms, monthly sales report p95 10ms, plans (cached)
  p95 4ms. Not a load test; no concurrency/soak evidence.
- Caching: public reference data cached (above). Dashboard/reports
  deliberately uncached — tenant+range correctness over speed until
  real traffic data exists.
- Background jobs: BullMQ repeatables with stable ids (daily digest,
  hourly subscription, daily billing expiry); notification dedupe keys
  make reruns no-ops. No DLQ/alerting on failed jobs yet (open item).

## Testing inventory

179 tests green (was 164): api 136 (incl. new 13-test security suite),
web 30, shared 8, config 4 (incl. production-env hardening), worker 1.
Lint 0 errors (38 pre-existing `any` warnings), typecheck + production
build green, migration applied + `prisma validate` clean.

Gaps: **e2e never executed** (chromium download blocked in VM; specs
expanded to 4 journeys, CI has no e2e job); zero web component tests;
worker billing/notification processors untested directly; no coverage
measurement/thresholds; packages/db has no tests.

## Remaining risks / incomplete features (consolidated)

Security/ops: RLS deferred; dependency CVE status unknown (audit
blocked); CSP `script-src 'unsafe-inline'` on web (nonce CSP needs
middleware); rate limiting fail-open on Redis outage (availability
trade-off, auth counters included); Dockerfile ships devDependencies +
sources (no prune), no HEALTHCHECK/tini, unpinned base digest;
no backups/monitoring/error-tracking/WAF; gateway refund APIs,
dunning emails; SMTP/R2/gateway merchant credentials outstanding.

Product deferrals from prior phases: camera barcode, offline returns,
batch-aware transfers, serial-aware transfers, expiry notification
worker job (alerts API exists), restaurant split billing/service charge,
warranty claim workflow, double-entry journal, VAT returns, payslip
PDF, leave approval, loyalty points, image upload (URL only), async
CSV import, weighted-average costing, debit-note PDF, purchase approval
workflow, SMS/push notifications, Bengali PDF font, scheduled report
email, MFA/social login, custom role creation, tenant subdomains.

## Pre-launch checklist (minimum)

1. Cloud staging deploy (Neon/Upstash/Railway/Vercel) + TLS + TRUST_PROXY_HOPS=1.
2. SSLCommerz sandbox end-to-end payment; then bKash/Nagad merchant onboarding.
3. SMTP configured; verify/reset/invitation mail delivered.
4. Dependency audit (OSV/Dependabot) + fix critical/high.
5. DB backups + restore drill; uptime/error monitoring; job-failure alerts.
6. Playwright e2e in CI against full stack; real-device POS/offline QA.
7. Independent pen test; consider RLS as defense-in-depth.
