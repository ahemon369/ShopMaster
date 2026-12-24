# CI/CD

## Current pipeline (live)

- **GitHub Actions** `.github/workflows/ci.yml` (added by the repo owner;
  the Muse GitHub App cannot push workflow files, so changes to it are
  applied manually by the owner): on push to `main` and on pull requests —
  checkout → pnpm + Node 22 → `pnpm install --frozen-lockfile` → Prisma
  schema validate → `pnpm lint` → `pnpm typecheck` → `pnpm test` (ephemeral
  Postgres 16 + Redis 7 services; DB integration suites run against them or
  auto-skip where designed) → `pnpm build`. Verified against root
  `package.json` scripts in Phase 16 — every command exists.
- **Auto-deploy on push to `main`**: Railway rebuilds/redeploys
  `shopmaster-api` (pre-deploy: migrate + seed) and `shopmaster-worker`;
  Vercel rebuilds/redeploys `shopmaster-web` production. There is no manual
  deploy step and no separate staging branch — `main` IS staging today.
  Consequence: never push untested code to `main`; CI runs in parallel with
  deploys, it does not gate them (see branch protection below).
- **Post-deploy verification**: `scripts/verify-production.mjs` read-only
  (13 checks) against the live URLs after every significant deploy.

## Recommended hardening (owner applies)

1. **Branch protection** on `main`: require PR + CI `verify` job green +
   up-to-date branch before merge; disable force-push. This makes CI gate
   deploys instead of racing them. (GitHub → Settings → Branches.)
2. **E2E job**: Playwright specs exist (`e2e/`) but have never run in CI
   (browser download timed out in the dev VM). Add after the build step:

   ```yaml
       - name: Install Playwright chromium
         run: pnpm exec playwright install --with-deps chromium
       - name: E2E smoke
         run: pnpm test:e2e
   ```

   with the API/web started against the CI Postgres/Redis services
   (`DATABASE_URL`/`REDIS_URL` already in the job env; run
   `pnpm db:deploy && pnpm db:seed`, start API + web, wait on
   `/api/v1/health/ready`, then Playwright).
3. **Deploy notifications**: Railway/Vercel → Slack/email on failed deploy.
4. **Uptime check**: external monitor hitting `/api/v1/health/ready` +
   web `/login` every minute with alerting (not just provider dashboards).
5. When production splits from staging: separate Railway environment +
   Neon branch + Vercel environment, deploy production from a `release`
   branch or tag after staging verification — never straight from `main`.
