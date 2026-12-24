# Backend deployment — Railway (API + worker)

Actual staging setup (live since 2026-12-24): Railway project **`shopmaster`**,
region **Southeast Asia (Singapore)**, two services from GitHub repo
`ahemon369/ShopMaster`. Push to `main` auto-deploys both. Currently on the
Railway trial ($5 / 30 days); production needs the Hobby plan ($5/mo) or
higher — trial expiry stops the services.

| | `shopmaster-api` | `shopmaster-worker` |
| --- | --- | --- |
| Config-as-code | `railway.api.json` | `railway.worker.json` |
| Builder | Railpack | Railpack |
| Build command | `cd packages/db && ./node_modules/.bin/prisma generate && cd ../.. && pnpm --filter @shopmaster/api... build` | same with `@shopmaster/worker...` |
| Start command | `node apps/api/dist/main.js` | `node apps/worker/dist/main.js` |
| Pre-deploy | `cd packages/db && ./node_modules/.bin/prisma migrate deploy && node prisma/seed.ts` | none (never migrate twice) |
| Public domain | https://shopmaster-api-production.up.railway.app | none — worker is never public |
| Healthcheck | `/api/v1/health` | none (no HTTP port) |

Why the build command looks like that (learned the hard way on first deploy):
Prisma client must be generated before TypeScript compiles (otherwise ~400
type errors), and workspace dependency packages (`@shopmaster/shared`,
`@shopmaster/config`, `@shopmaster/db`) must be built before the API starts
(otherwise `Cannot find module .../packages/config/dist/index.js`). The
`pnpm --filter @shopmaster/api...` form builds dependencies in order.
`apps/api/Dockerfile` remains as an alternative image build (repo-root
context) but Railway staging uses Railpack + the commands above, mirrored in
the two `railway.*.json` files so config-as-code re-apply cannot revert them.

## Variables

Identical set on both services — full matrix in ENVIRONMENT.md. JWT secrets
are Railway **shared project variables** (`${{secret(64)}}` generated,
referenced as `${{shared.JWT_ACCESS_SECRET}}`) so API and worker always match.
`PUBLIC_API_URL` references `${{shopmaster-api.RAILWAY_PUBLIC_DOMAIN}}`.
Never set `PORT` (Railway injects it). `TRUST_PROXY_HOPS=1` (Railway proxy).
`APP_ENV=staging` on staging, `APP_ENV=production` only on real production.

## HTTPS, CORS, cookies, health, logs

- HTTPS is terminated by Railway's edge; the app listens on plain HTTP behind
  it. Custom API domain: service → Settings → Networking → Custom Domain,
  add the CNAME Railway shows; certificate is automatic. Then update
  `PUBLIC_API_URL`, Vercel `NEXT_PUBLIC_API_URL`, and gateway callback URLs.
- CORS is locked to `WEB_ORIGIN` (exact origin, credentials enabled) — see
  ENVIRONMENT.md. Foreign origins get no `Access-Control-Allow-Origin`.
- Refresh cookie: httpOnly, Secure in production, SameSite=Lax, plus an
  Origin check on refresh/logout (CSRF defence). Access token is memory-only
  in the web app, never localStorage.
- Health: `GET /api/v1/health` (liveness, Railway healthcheck) and
  `GET /api/v1/health/ready` (real DB + Redis probes; degraded, never throws).
- Logs: Railway service → Deployments → View Logs (build + runtime, including
  pre-deploy migration output). API logs are structured with correlation ids;
  secrets/tokens are redacted from audit metadata and never logged.
- Swagger (`/api/docs`) is disabled when `NODE_ENV=production` unless
  `ENABLE_SWAGGER=true` is set deliberately — keep it off in production.

## Worker rule

BullMQ workers (notifications digest, subscription checks, billing jobs) run
only in `shopmaster-worker`, a separate long-running service. Never run
persistent workers inside Vercel serverless functions. The worker needs the
same `DATABASE_URL`/`REDIS_URL`/JWT variables as the API and no public domain.

## Alternatives: Render / VPS

- **Render**: two services (Web Service + Background Worker) from the same
  repo, build/start commands identical to the table above, pre-deploy command
  as the web service's pre-deploy hook, health check path `/api/v1/health`.
  Set the same variables; `TRUST_PROXY_HOPS=1`.
- **VPS**: Docker Compose with the repo `apps/api/Dockerfile` (build context =
  repo root) for API + worker containers behind Caddy/Nginx for HTTPS, managed
  Neon/Upstash still recommended. You own OS patching, restarts, log rotation
  and backups — only choose this with an operator.

## Production differences from staging

Paid Railway plan; `APP_ENV=production`; custom domains for web + API;
live gateway credentials (sandbox refused by boot guard); SMTP configured;
R2 bucket + token; Neon backups/PITR plan (DATABASE.md); uptime monitoring +
alerts on `/health/ready`; branch protection requiring CI (CICD.md).
