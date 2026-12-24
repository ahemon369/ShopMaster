# Frontend deployment — Vercel (Next.js)

Actual staging setup (live since 2026-12-24): project **`shopmaster-web`**,
production **https://shopmaster-web.vercel.app**, linked to GitHub repo
`ahemon369/ShopMaster`, production branch `main`. Push to `main` auto-deploys.

## Project settings (as configured)

| Setting | Value |
| --- | --- |
| Root Directory | `apps/web` |
| Framework | Next.js |
| Node.js | 22.x |
| Install command | from `apps/web/vercel.json`: `cd ../.. && pnpm install --frozen-lockfile` |
| Build command | from `apps/web/vercel.json`: `cd ../.. && pnpm build:web` (builds `@shopmaster/shared` first) |
| Source files outside root | enabled (monorepo workspace) |

Do not override install/build commands in the dashboard — `vercel.json` is the
source of truth so local and Vercel builds match.

## Environment variables

Only ONE variable belongs on Vercel (see ENVIRONMENT.md for the full matrix):

```
NEXT_PUBLIC_API_URL=https://shopmaster-api-production.up.railway.app/api/v1
```

Targets: Production + Preview. This value is baked into the browser bundle at
build time, so changing it requires a redeploy. **No secrets ever go on
Vercel** — anything `NEXT_PUBLIC_*` is public by design. JWT secrets, database
URLs and gateway credentials live only on Railway.

## Recreating the project from scratch

1. Vercel → Add New → Project → Import `ahemon369/ShopMaster`
   (grant the Vercel GitHub App access to that repo only).
   Note: the dashboard import may ask for an emailed identity-verification
   code before connecting GitHub; complete it in the browser.
2. Project name `shopmaster-web`, Root Directory `apps/web`.
3. Add `NEXT_PUBLIC_API_URL` (above) before the first deploy, or redeploy after.
4. Deploy; verify `https://<domain>/` and `/login` return 200 and the page
   title mentions ShopMaster.
5. Set the API's `WEB_ORIGIN` + `PUBLIC_WEB_URL` on Railway to the exact
   Vercel origin (no trailing slash) and redeploy the API — CORS and the
   refresh-cookie Origin check are locked to it.

## Custom domain + HTTPS (production)

1. Decide/buy the domain (e.g. `app.shopmaster.com.bd`). Vercel → project →
   Settings → Domains → Add. Follow the DNS instructions (CNAME to
   `cname.vercel-dns.com`, or A record for apex). HTTPS certificates are
   issued/renewed automatically by Vercel once DNS verifies.
2. Update Railway API variables: `WEB_ORIGIN=https://app.<domain>` and
   `PUBLIC_WEB_URL=https://app.<domain>` (comma-separate during transition:
   `WEB_ORIGIN=https://app.<domain>,https://shopmaster-web.vercel.app`),
   redeploy API + worker.
3. Update gateway callback/return URLs with SSLCommerz/bKash/Nagad if the API
   domain also changes (see BACKEND.md).
4. Re-run `scripts/verify-production.mjs` with the new `WEB_URL`.

## Preview deployments & protection

Preview deployments (non-`main` branches/PRs) sit behind Vercel SSO
protection by default; production `.vercel.app` domain is public. Preview
builds use the Preview `NEXT_PUBLIC_API_URL` — point it at staging API, never
at a production API with real customer data unless intended.

## Rollback

Vercel → project → Deployments → previous READY deployment → **Instant
Rollback** (promotes it to production). Details: ROLLBACK.md.
