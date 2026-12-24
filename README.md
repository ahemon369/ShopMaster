# ShopMaster

Commercial multi-tenant SaaS for managing different types of shops in Bangladesh
(grocery, pharmacy, fashion, electronics, hardware, cosmetics, general retail):
POS (offline-first), inventory, purchasing, customer baki/credit ledger, expenses,
reports, and subscription billing.

**Plan & locked stack:** see [`docs/IMPLEMENTATION_PLAN.md`](docs/IMPLEMENTATION_PLAN.md).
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
- **Money:** integer poisha everywhere in DB/API; format only at the edge
  (`formatBDT` in `@shopmaster/shared`).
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
