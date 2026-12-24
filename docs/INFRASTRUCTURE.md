# ShopMaster — Infrastructure & Integration Runbook (Phase 0.5)

> **Update (Phase 16, 2026-12-24): cloud staging is live** — Vercel web
> https://shopmaster-web.vercel.app, Railway API + worker (Singapore), Neon
> PostgreSQL, Upstash Redis. Current deployment guides live in
> [`docs/deployment/`](deployment/) (VERCEL, BACKEND, DATABASE, ENVIRONMENT,
> ROLLBACK, TROUBLESHOOTING, CICD). This file is kept as the original
> Phase 0.5 runbook/history.

Target topology (no production deploy yet):

| Piece                      | Provider      | Service name (suggested)                            |
| -------------------------- | ------------- | --------------------------------------------------- |
| Web (`apps/web`)           | Vercel        | `shopmaster-web`                                    |
| API (`apps/api` HTTP)      | Railway       | `shopmaster-api`                                    |
| Worker (`apps/api` BullMQ) | Railway       | `shopmaster-worker`                                 |
| PostgreSQL                 | Neon          | project `shopmaster`, branch `dev` (+ `main` later) |
| Redis                      | Upstash       | `shopmaster-dev`                                    |
| Object storage             | Cloudflare R2 | bucket `shopmaster-dev` (Phase 2)                   |
| Source + CI                | GitHub        | private repo `shopmaster`                           |

Secrets rule: real credentials live only in each platform's secret settings
and in a local gitignored `.env`. Never in git, chat, or docs. Templates:
root `.env.example`, `apps/api/.env.example`, `apps/web/.env.example`,
`packages/db/.env.example`.

---

## 1. GitHub

State: local git repo initialized, `.gitignore` excludes `.env*` (except
`*.env.example`), keys/certs, `node_modules`, build output, `.vercel/`,
`.railway/`. Initial commit prepared locally.

Owner steps:

1. Authorize Muse's GitHub connection (link provided in chat), then select
   the repository Muse may access.
2. Create an **empty private** repository named `shopmaster` (no README/
   .gitignore/license — the local repo already has them), or tell Muse the
   existing repo URL.
3. Confirm the git author name/email for commits (initial commit uses a
   placeholder identity that can be amended before first push).

Then Muse adds the remote and pushes `main`; CI (`.github/workflows/ci.yml`)
runs automatically. Branch protection (require CI) can be enabled in
GitHub → Settings → Branches after the first push.

## 2. Neon PostgreSQL (development)

Owner steps:

1. Create a Neon project `shopmaster` (region closest to Bangladesh users,
   e.g. Singapore `ap-southeast-1` if offered).
2. Use branch `dev` for development (create it from `main`; keep `main`
   untouched until production).
3. From the Neon dashboard copy **both** connection strings for the `dev`
   branch/database:
   - **Pooled** (host contains `-pooler`) → `DATABASE_URL`
     Append `&pgbouncer=true&connection_limit=10` if not present.
   - **Direct** (host without `-pooler`) → `DIRECT_URL`
     Both must keep `sslmode=require`.
4. Provide them through secure environment settings (local `.env` via secure
   entry, Railway variables) — not in chat.

Why two URLs: the app uses the pooled URL (many short-lived connections);
Prisma migrations need a direct connection. Schema is already configured
(`url` + `directUrl` in `packages/db/prisma/schema.prisma`), and the initial
migration is committed at
`packages/db/prisma/migrations/20261224000000_init/`.

Apply to the **development database only**:

```bash
cp .env.example .env   # fill DATABASE_URL (pooled) + DIRECT_URL (direct)
pnpm install
pnpm build:packages
pnpm db:deploy         # prisma migrate deploy — applies committed migrations
pnpm verify:infra -- --write-test
```

`verify:infra` proves SELECT, table reachability, and write persistence
(insert → read → delete on `AuditLog`). Never run `db:migrate`
(`migrate dev`) against a shared/production database.

## 3. Upstash Redis + BullMQ

Owner steps:

1. Create an Upstash Redis database `shopmaster-dev` (region near the
   Railway/Neon region; TLS enabled by default).
2. Copy the **Redis connection URL** (`rediss://default:...@...upstash.io:6379`)
   → `REDIS_URL`. (Not the REST URL/token — BullMQ needs the TCP/TLS URL.)
3. Ensure eviction policy is `noeviction` (BullMQ requirement; Upstash
   default is suitable — do not enable allkeys-lru on this database).

Code is already BullMQ/Upstash-compatible (`apps/api/src/common/redis.ts`):
`maxRetriesPerRequest: null`, `enableReadyCheck: false`, TLS via `rediss://`,
capped reconnect backoff, error handlers so Redis outages degrade instead of
crashing API/worker.

Verify a real background job:

```bash
pnpm dev:worker        # terminal 1 — worker connects to Upstash
pnpm verify:infra      # terminal 2 — PING + enqueue ping job + waits for completion
```

API readiness (DB + Redis) is exposed at `GET /api/v1/health/ready`
(liveness stays `GET /api/v1/health`).

## 4. Railway — API + worker (prepare only, deploy later)

Two services from this repo, same Docker image (`apps/api/Dockerfile`,
build context = repo root):

| Setting           | `shopmaster-api`             | `shopmaster-worker`             |
| ----------------- | ---------------------------- | ------------------------------- |
| Config file       | `railway.api.json`           | `railway.worker.json`           |
| Start command     | `node apps/api/dist/main.js` | `node apps/worker/dist/main.js` |
| Healthcheck       | `/api/v1/health`             | none (no HTTP port)             |
| Public networking | yes (generates domain)       | **no**                          |
| Variables         | see matrix below             | same as API                     |

Owner steps (when ready to deploy staging — not production yet):

1. Create Railway project `shopmaster`, add both services from the GitHub repo.
2. In each service set the config-as-code path (`railway.api.json` /
   `railway.worker.json`) under Settings → Config-as-code.
3. Set variables (matrix below). Railway injects `PORT` for the API.
4. Run migrations as a one-off before first deploy:
   `pnpm db:deploy` with the dev `DIRECT_URL` (or a Railway one-off command).

## 5. Vercel — web (prepare only)

Owner steps:

1. Import the GitHub repo into Vercel as project `shopmaster-web`.
2. **Root Directory:** `apps/web` (install/build commands come from
   `apps/web/vercel.json`, which builds `@shopmaster/shared` first).
3. Environment variable: `NEXT_PUBLIC_API_URL=https://<railway-api-domain>/api/v1`
   (Preview + Production as appropriate). No secrets in the web app.
4. After the web domain exists, set the API's `WEB_ORIGIN` on Railway to that
   exact origin (CORS is locked to it).

The existing Protein Organic Vercel project is separate and untouched.

## 6. Cloudflare R2 (future file storage, Phase 2)

Prepare now, integrate in Phase 2:

1. Create R2 bucket `shopmaster-dev` (private; no public access).
2. Create an R2 API token scoped to that bucket (Object Read & Write).
3. Variables: `R2_ACCOUNT_ID`, `S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com`,
   `S3_REGION=auto`, `S3_BUCKET=shopmaster-dev`, `S3_ACCESS_KEY_ID`,
   `S3_SECRET_ACCESS_KEY`. Uploads will use presigned URLs; object keys are
   tenant-prefixed (`tenants/{tenantId}/...`).

## 7. Environment variable matrix

| Variable                                          | Local `.env` |  Railway api   | Railway worker | Vercel web | Needed from |
| ------------------------------------------------- | :----------: | :------------: | :------------: | :--------: | ----------- |
| `NODE_ENV`                                        |      ✓       |       ✓        |       ✓        |     —      | now         |
| `PORT`                                            |      ✓       |    injected    |       —        |     —      | now         |
| `WEB_ORIGIN`                                      |      ✓       |       ✓        |       ✓        |     —      | now         |
| `DATABASE_URL` (Neon pooled)                      |      ✓       |       ✓        |       ✓        |     —      | Phase 0.5   |
| `DIRECT_URL` (Neon direct)                        |      ✓       | ✓ (migrations) |       —        |     —      | Phase 0.5   |
| `REDIS_URL` (Upstash `rediss://`)                 |      ✓       |       ✓        |       ✓        |     —      | Phase 0.5   |
| `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET`        |      ✓       |       ✓        |       ✓        |     —      | Phase 1     |
| `JWT_ACCESS_TTL_SECONDS` / `JWT_REFRESH_TTL_DAYS` |      ✓       |       ✓        |       ✓        |     —      | Phase 1     |
| `R2_ACCOUNT_ID`, `S3_*`                           |      ✓       |       ✓        |       ✓        |     —      | Phase 2     |
| `NEXT_PUBLIC_API_URL`                             |      ✓       |       —        |       —        |     ✓      | now         |

Generate JWT secrets per environment: `openssl rand -base64 48`
(different values for dev/staging/production; never reuse).

## 8. Verification checklist

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build
pnpm db:deploy                 # dev database only
pnpm dev:worker                # terminal 1
pnpm verify:infra -- --write-test
curl localhost:4000/api/v1/health/ready   # with API running: database/redis "ok"
```

## 9. Remaining blockers (owner action required)

1. **GitHub:** authorize the Muse GitHub connection; create/confirm the
   private `shopmaster` repo; confirm commit author name/email.
2. **Neon:** create project + `dev` branch; provide pooled + direct URLs via
   secure settings.
3. **Upstash:** create Redis database; provide `rediss://` URL via secure settings.
4. **Railway / Vercel / Cloudflare:** accounts/projects as above when ready
   for staging deploy (not production). Vercel is already connected for
   Protein Organic; ShopMaster gets its own project.
5. **Domains (later):** API/web custom domains decide final `WEB_ORIGIN` and
   `NEXT_PUBLIC_API_URL` values.

Phase 1 does not start until items 1–3 are verified end-to-end
(migrations applied to Neon dev, `verify:infra` green including a real
BullMQ job through Upstash).
