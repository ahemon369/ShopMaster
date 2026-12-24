# Rollback procedure

Principle: roll back the smallest piece that fixes the incident, verify with
`scripts/verify-production.mjs`, then fix forward in git. Never edit code or
variables on the server without committing the same change to the repo.

## Frontend (Vercel) — seconds

Project `shopmaster-web` → Deployments → last known-good READY deployment →
**Instant Rollback**. The production domain immediately serves that build.
Then revert/fix the bad commit on `main` (a push auto-deploys again, so do
not leave `main` broken).

## API / worker (Railway) — minutes

Service → Deployments → previous successful deployment → **Redeploy**
(Railway rebuilds/redeploys that exact commit with current variables).
Roll back API and worker to the same commit to keep queue payloads compatible.
If the bad deploy came from a variable change, fix the variable first, then
redeploy — redeploying with bad variables just fails again. Check
`/api/v1/health/ready` and worker logs after.

## Database migrations — forward-only, expand/contract

Prisma migrations are **not** auto-reversed. Policy:

1. Migrations are written expand/contract (add nullable columns/tables first;
   backfill; only drop/constrain in a later release), so the previous app
   version runs safely against the new schema. App rollback therefore does
   not need a schema rollback in the normal case.
2. If a migration itself corrupts/fails mid-deploy: stop, do not hand-edit
   `_prisma_migrations` casually. Options in order:
   a. Fix forward with a new corrective migration (preferred).
   b. Neon point-in-time branch restore (DATABASE.md drill) into a new
      branch, verify, repoint Railway `DATABASE_URL`/`DIRECT_URL`, redeploy.
      Data written after the restore point is lost — communicate that.
   c. `pg_restore` from the latest logical dump (same data-loss caveat).
3. Pre-deploy runs `migrate deploy` + idempotent seed on every API deploy;
   a failed pre-deploy blocks the new version and keeps the old one serving.

## Variables / secrets rollback

Railway keeps variable history per service (Variables → history/undo where
available); otherwise re-enter the previous value from the provider dashboard.
JWT secret rollback = everyone logs in again; database credential rollback is
impossible after provider-side rotation — roll forward with the new value.

## Full incident sequence

1. Confirm scope: `verify-production.mjs` read-only + Railway/Vercel status.
2. Roll back web (instant) and/or API+worker (redeploy previous) as needed.
3. Verify health/ready, login page, one POS read path.
4. Announce status to affected shops; note any data-loss window if DB restore
   was used.
5. Fix forward: revert commit or hotfix → CI green → push → watch auto-deploy
   → verify again. Write up cause + prevention in the ops log.
