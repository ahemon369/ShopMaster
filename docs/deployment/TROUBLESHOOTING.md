# Production troubleshooting

First moves for any incident: `node scripts/verify-production.mjs` (read-only,
13 checks), Railway API logs, Railway worker logs, Vercel deployment logs,
Neon/Upstash status. Note what changed last (push? variable? provider?).

## Build failures

- **Hundreds of TypeScript errors, Prisma types are `{}`** — Prisma client was
  not generated before compile. Build command must start with
  `cd packages/db && ./node_modules/.bin/prisma generate && cd ../.. && pnpm --filter @shopmaster/api... build`
  (mirrored in `railway.api.json`; same for worker). This was the first
  staging deploy failure.
- **`Cannot find module '/app/packages/config/dist/index.js'` at boot** —
  workspace packages not built. The `pnpm --filter @shopmaster/api...` form
  (trailing `...`) builds dependencies first; plain `--filter @shopmaster/api`
  does not. Same lesson for web: `pnpm build:web` builds `@shopmaster/shared`.
- **Vercel build can't find workspace files** — Root Directory must be
  `apps/web` with source files outside root enabled; install/build commands
  come from `apps/web/vercel.json` (`cd ../.. && ...`). Don't override them.
- **Lockfile mismatch** — installs use `--frozen-lockfile`; commit
  `pnpm-lock.yaml` with every dependency change.

## Boot failures (env guard refusals are intentional)

API exits immediately with `Invalid environment configuration: ...` — read the
named variable. Common: weak/placeholder JWT secret (<32 chars or contains
change/example/placeholder), access == refresh secret, `WEB_ORIGIN` not
https, missing `DATABASE_URL`/`REDIS_URL`, `ALLOW_DEV_TOKENS=true`, gateway
credential/APP_ENV mismatch (sandbox creds with `APP_ENV=production`, or live
creds with `APP_ENV=staging` — see ENVIRONMENT.md matrix). Fix the variable;
never weaken the guard to get a deploy through.

## CORS / login works locally, fails in browser

- `WEB_ORIGIN` must be the exact web origin (scheme + host, no trailing
  slash, comma-separated for multiple). Verify with the script's CORS checks.
- Refresh cookie: cross-site web/API domains rely on SameSite=Lax + Origin
  check; if web and API move to unrelated domains and refresh breaks, check
  cookie attributes in devtools and that requests send `credentials: include`.
  Same registrable domain (app./api.) avoids most cookie friction.
- `NEXT_PUBLIC_API_URL` is build-time: after changing it, redeploy Vercel.

## Database

- **Connection errors / timeouts** — check Neon status + compute wake-up
  (free tier scales to zero; first query can be slow). Confirm pooled URL has
  `pgbouncer=true&connection_limit=10` and no `channel_binding=require`;
  direct URL only for migrations. API returns 503 `DATABASE_UNAVAILABLE`
  (not 500) when the DB is down — that is the designed behaviour.
- **Too many connections** — lower `connection_limit`, count processes
  (API + worker + pre-deploy + local tools), upgrade Neon plan if sustained.
- **Migration failed in pre-deploy** — old version keeps serving. Read the
  pre-deploy log, fix forward with a corrective migration (ROLLBACK.md).
  Never `migrate dev`/`db push` against staging/production.

## Redis / worker

- Jobs not running: worker service online? Same `REDIS_URL` as API? Upstash
  eviction must be **disabled** (`noeviction`); an evicting Redis silently
  drops BullMQ jobs. `rediss://` (TLS) URL required, not the REST URL/token.
- Redis outage: API stays up (rate limiting fails open, readiness shows
  `redis: error`); queued jobs resume when Redis returns.

## Uploads (R2)

- `503 STORAGE_NOT_CONFIGURED` — S3_* variables missing on Railway API
  (ENVIRONMENT.md §Storage). UI falls back to image-URL paste.
- Browser PUT fails with CORS error — bucket CORS must allow PUT +
  `content-type`/`content-length` from the exact web origin.
- `SignatureDoesNotMatch` — browser sent different Content-Type/Length than
  presigned; the web client sends the signed headers verbatim. Clock skew
  also breaks signatures (5-minute expiry).

## Payments

- Checkout `503 GATEWAY_NOT_CONFIGURED` — merchant credentials not set
  (expected until provisioned; never fake-paid). Sandbox testing needs
  `APP_ENV=staging` + sandbox credentials + `*_IS_SANDBOX=true`.
- Paid but plan not active — settlement is server-verified only; check API
  logs for IPN/validation failures and `docs/PAYMENTS.md`. Replaying a
  verified callback is idempotent (`alreadyProcessed`).

## Where logs live

Railway service → Deployments → View Logs (build, pre-deploy, runtime);
Vercel project → Deployments → build logs + Runtime Logs; Neon → Monitoring;
Upstash → Metrics. API log lines carry correlation ids; audit log in-app
covers sensitive tenant actions. Secrets are never logged — if you see one,
rotate it and treat it as an incident.
