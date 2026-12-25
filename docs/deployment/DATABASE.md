# Database setup — Neon PostgreSQL

Actual staging setup: Neon project **`shopmaster`**, region **AWS Asia
Pacific 1 (Singapore) `ap-southeast-1`**, PostgreSQL 18, database `neondb`,
free plan. Schema: Prisma (`packages/db/prisma/schema.prisma`), 15 migrations
applied via the Railway API pre-deploy command, seed applied (11 business
types, subscription plans).

## Connection strings (two, both secret)

| Variable | Which string | Used by |
| --- | --- | --- |
| `DATABASE_URL` | **Pooled** (host contains `-pooler`) | running API + worker |
| `DIRECT_URL` | **Direct** (no `-pooler`) | Prisma migrations/introspection only |

Pooled URL adjustments that staging needed: remove `channel_binding=require`
if present, append `&pgbouncer=true&connection_limit=10`. Keep
`sslmode=require` on both (secure connections; never disable TLS).
`pgbouncer=true` tells Prisma the pooler is in transaction mode (no prepared
statements). `connection_limit=10` per process keeps API + worker + pre-deploy
inside Neon free-tier connection caps — raise deliberately on paid plans.

Credentials live only in Railway variables / local gitignored `.env`. Never in
git, chat, docs, or the frontend bundle. Rotate in Neon → Roles if leaked,
then update Railway variables and redeploy.

## Migrations (production rules)

- Deploy path: Railway API **pre-deploy command**
  `cd packages/db && ./node_modules/.bin/prisma migrate deploy && node prisma/seed.ts`
  runs before the new API version starts. Seed is idempotent (upserts).
- `prisma migrate deploy` only ever applies committed migrations. **Never**
  run `prisma migrate dev` / `db push` against staging or production.
- New migration workflow: change schema locally → `pnpm db:migrate` locally →
  review generated SQL → commit → CI validates → push `main` → pre-deploy
  applies it. Worker service has no pre-deploy (no double migration).
- Write migrations expand/contract style (add nullable → backfill → constrain
  in a later release) so the previous app version can run against the new
  schema during rollout and rollback stays possible (ROLLBACK.md).

## Backups

Current state (verified 2026-12-25): Neon Free plan history/PITR window is
**6 hours** (the free maximum; up to 30 days on paid plans). A manual snapshot
branch `backup-2026-12-25` was forked from `production` (expires never;
production remains default). Restoring beyond the 6-hour window means pointing
the app at the backup branch, promoting it (Set as default), or copying data
back — the Neon UI has no in-place restore into the parent from a branch.
Scheduled snapshots are a paid feature. Daily logical backup (proven 2026-12-25, first dump 236,281 bytes): Railway
cron service `shopmaster-backup` (`backup/Dockerfile` + `backup/backup.sh`)
runs `pg_dump` (custom format, pg_dump 18) at 20:30 UTC / 02:30 Asia/Dhaka
into the **private** R2 bucket `shopmaster-backups` under `backups/` with a
`.sha256` sidecar, 30-day retention. Railway config-as-code is deprecated and
was not honored for this service — builder (Dockerfile, path
`/backup/Dockerfile`) and cron schedule (`30 20 * * *` UTC) live in Railway UI
settings; `railway.backup.json` is documentation for recreating it. Never dump into the
public product-image bucket. Restore: download the `.dump`, verify sha256,
`pg_restore --clean --if-exists --no-owner --dbname "$DIRECT_URL" <file>`
into a branch first, verify, then promote. Uptime monitoring: web + API
health/ready checked every 5 minutes, alert after 2 consecutive failures and
on recovery. Before real customers, also do at least one of:

1. **Neon paid plan** with longer PITR/history retention (recommended), and
   test a branch restore (below).
2. **Scheduled `pg_dump`** (e.g. GitHub Actions cron or Railway cron service)
   using `DIRECT_URL`, uploaded to R2/S3 with lifecycle expiry:
   `pg_dump "$DIRECT_URL" --format=custom --file=shopmaster-$(date +%F).dump`
   Restore: `pg_restore --clean --if-exists --dbname "$DIRECT_URL" <file>`.
   Store dumps encrypted, in a different provider/account than Neon.

Backup rule: an untested backup is not a backup. Run the restore drill
quarterly and after any plan change. Drill procedure: create a disposable Neon
branch, set `MODE=restore-drill`, `RESTORE_CONFIRM=restore-drill` and
`RESTORE_TARGET_URL` (branch direct URL) on `shopmaster-backup`, deploy, Run
now, check `[drill] PASS` + count match in logs, then delete the three
variables and redeploy. First drill passed 2026-12-25 (counts matched source
exactly); the script refuses a target host equal to the source host.

## Restore drill (Neon branch)

1. Neon console → project `shopmaster` → Branches → create branch from a
   point in time (or restore the production branch to a timestamp — this is
   destructive; prefer branching first).
2. Point a throwaway API instance (or local `.env`) at the branch's pooled
   URL; run `scripts/verify-production.mjs` read-only checks + spot-check
   row counts (tenants, sales, payments) against expectations.
3. Only after verification, promote: either update Railway `DATABASE_URL`/
   `DIRECT_URL` to the restored branch and redeploy, or restore in place.
4. Record drill date/result in the ops log.

## Redis (Upstash)

Database `shopmaster-staging`, Singapore, TLS (`rediss://`), eviction
**disabled** (`noeviction` — BullMQ requirement; never enable allkeys-lru on
the jobs database). The URL is a secret: Railway variables only. Redis loss
degrades rate limiting (fail-open) and queues; it never loses sales data
(PostgreSQL is the source of truth, offline POS outbox is on-device).
