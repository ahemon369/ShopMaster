# Environment variables — full matrix

Secrets live only in platform secret settings (Railway variables, Vercel env)
or a local gitignored `.env`. **Never** commit them, paste them in chat/docs,
or expose them to the frontend. The app validates env at boot
(`packages/config/src/env.ts`, Zod) and refuses to start on invalid/unsafe
production config instead of failing open at request time.

## Per-service matrix

| Variable | Railway API | Railway worker | Vercel web | Local |
| --- | :-: | :-: | :-: | :-: |
| `NODE_ENV=production` | ✓ | ✓ | — | development |
| `APP_ENV` staging/production | ✓ | ✓ | — | production (default) |
| `DATABASE_URL` (Neon pooled) | ✓ | ✓ | ✗ never | ✓ |
| `DIRECT_URL` (Neon direct) | ✓ | (same set) | ✗ never | ✓ |
| `REDIS_URL` (Upstash `rediss://`) | ✓ | ✓ | ✗ never | ✓ |
| `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` | ✓ shared | ✓ shared | ✗ never | ✓ |
| `WEB_ORIGIN` exact web origin | ✓ | ✓ | — | http://localhost:3100 |
| `PUBLIC_API_URL` / `PUBLIC_WEB_URL` | ✓ | ✓ | — | localhost |
| `TRUST_PROXY_HOPS=1` | ✓ | ✓ | — | 0 |
| `EMAIL_VERIFICATION_REQUIRED` | ✓ | ✓ | — | false |
| `SMTP_HOST/PORT/USER/PASS/FROM` | when provisioned | ✓ | ✗ | optional |
| Gateway credentials (below) | when provisioned | ✓ | ✗ never | optional |
| `S3_*` storage (below) | when provisioned | — | ✗ never | optional |
| `NEXT_PUBLIC_API_URL` | — | — | ✓ only var | ✓ |
| `PORT` | injected | — | — | 4000 |
| `ALLOW_DEV_TOKENS` | ✗ refused in prod | ✗ | — | dev only |

## NODE_ENV vs APP_ENV (Phase 16)

`NODE_ENV=production` turns hardening on (Secure cookie, secret strength
checks, Swagger off, dev tokens refused) and is used on **both** staging and
production. `APP_ENV` says which deployment it is and gates gateway
credentials at boot:

| APP_ENV | Sandbox credentials | Live credentials | No credentials |
| --- | --- | --- | --- |
| `production` (default, fail-closed) | **boot refused** | allowed | boots, checkout 503 |
| `staging` | allowed (sandbox testing) | **boot refused** | boots, checkout 503 |

Staging must set `APP_ENV=staging` explicitly; forgetting it defaults to
production behaviour. Never set `APP_ENV=staging` on real production.

## Secret generation & rotation

- JWT secrets: ≥32 chars, different from each other, placeholder words
  (`change/example/placeholder/dev-secret`) refused. Generate with
  `openssl rand -base64 48` or Railway shared variable `${{secret(64)}}`
  (staging does this). Rotating JWT secrets logs everyone out (refresh
  tokens die) — schedule it, don't surprise users.
- Database/Redis/R2/SMTP/gateway secrets: rotate at the provider, update
  Railway variables, redeploy API + worker, verify `/health/ready`.
- Frontend bundle check (Phase 16): the web build contains only
  `NEXT_PUBLIC_API_URL` from env; grep the build output for
  `JWT|SECRET|DATABASE_URL` before release if in doubt — expected: no values.

## Storage (Cloudflare R2, S3-compatible) — Phase 16

Provision: Cloudflare dashboard → R2 → create bucket (e.g.
`shopmaster-staging`, later `shopmaster-prod`) → Manage R2 API Tokens →
token scoped to that bucket, Object Read & Write. Then set on Railway API:

```
S3_ENDPOINT=https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com
S3_REGION=auto
S3_BUCKET=shopmaster-staging
S3_ACCESS_KEY_ID=<token access key>
S3_SECRET_ACCESS_KEY=<token secret>
S3_PUBLIC_BASE_URL=https://<public bucket domain or custom CDN domain>
R2_ACCOUNT_ID=<account id>   # informational
```

- Without these, `POST /uploads/presign` returns `503 STORAGE_NOT_CONFIGURED`
  and the web UI falls back to pasting an image URL — never a fake upload.
- Uploads are presigned PUTs (5 min) to tenant-prefixed keys
  `tenants/{tenantId}/{purpose}/{uuid}.{ext}`; content-type + exact size are
  signed, purposes/permission/size caps enforced server-side.
- Bucket CORS must allow browser PUT from the web origin, e.g.
  `[{"AllowedOrigins":["https://shopmaster-web.vercel.app"],"AllowedMethods":["PUT"],"AllowedHeaders":["content-type","content-length"],"MaxAgeSeconds":300}]`
  (add the production domain when it exists).
- Product images/logos need public read: enable the bucket's public
  `r2.dev` subdomain or attach a custom domain, and set `S3_PUBLIC_BASE_URL`
  to it. Keep invoice/document objects in the same bucket only if public
  read is acceptable for them — otherwise use a second private bucket later.

## SMTP & gateways

SMTP (`SMTP_HOST` etc.): without it, mail is recorded but not delivered and
production never returns dev tokens — password reset/verification email
requires real SMTP before launch. Gateway variables and sandbox/live rules:
`docs/PAYMENTS.md` + the APP_ENV matrix above.
