#!/bin/sh
# Restore drill: download the latest dump from the private R2 bucket, verify
# its sha256, restore it into a THROWAWAY Neon branch (public schema dropped
# first, so a pass proves the dump alone rebuilds the database), then compare
# row counts against the source. Production is only read (counts), never written.
#
# Required env: MODE=restore-drill, RESTORE_CONFIRM=restore-drill,
#   RESTORE_TARGET_URL (direct URL of a disposable Neon branch, e.g.
#   restore-drill-YYYY-MM-DD), DIRECT_URL (source, read-only counts),
#   S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY.
# After the drill, REMOVE MODE/RESTORE_* variables from the service so the
# daily cron goes back to backup mode.
set -eu

: "${RESTORE_TARGET_URL:?RESTORE_TARGET_URL is required (disposable branch only)}"
: "${DIRECT_URL:?DIRECT_URL is required (source counts)}"
: "${S3_ENDPOINT:?S3_ENDPOINT is required}"
: "${S3_BUCKET:?S3_BUCKET is required}"
: "${S3_ACCESS_KEY_ID:?S3_ACCESS_KEY_ID is required}"
: "${S3_SECRET_ACCESS_KEY:?S3_SECRET_ACCESS_KEY is required}"
if [ "${RESTORE_CONFIRM:-}" != "restore-drill" ]; then
  echo "[drill] ERROR: set RESTORE_CONFIRM=restore-drill to acknowledge target schema drop" >&2
  exit 1
fi
if [ "$RESTORE_TARGET_URL" = "$DIRECT_URL" ]; then
  echo "[drill] ERROR: target equals source DIRECT_URL, refusing" >&2
  exit 1
fi
host_of() { printf '%s' "$1" | sed -E 's#^[a-z]+://[^@]*@([^/:?]+).*#\1#'; }
SRC_HOST="$(host_of "$DIRECT_URL")"
TGT_HOST="$(host_of "$RESTORE_TARGET_URL")"
if [ -z "$TGT_HOST" ] || [ "$SRC_HOST" = "$TGT_HOST" ]; then
  echo "[drill] ERROR: target host must differ from source host (branch endpoint), refusing" >&2
  exit 1
fi
echo "[drill] source host ${SRC_HOST}"
echo "[drill] target host ${TGT_HOST} (disposable branch)"

export AWS_ACCESS_KEY_ID="$S3_ACCESS_KEY_ID"
export AWS_SECRET_ACCESS_KEY="$S3_SECRET_ACCESS_KEY"
export AWS_DEFAULT_REGION="${S3_REGION:-auto}"

LATEST_KEY="$(aws s3api list-objects-v2 --bucket "$S3_BUCKET" --prefix "backups/" \
  --endpoint-url "$S3_ENDPOINT" \
  --query "sort_by(Contents[?ends_with(Key, '.dump')], &LastModified)[-1].Key" --output text)"
if [ -z "$LATEST_KEY" ] || [ "$LATEST_KEY" = "None" ]; then
  echo "[drill] ERROR: no .dump found under backups/ in ${S3_BUCKET}" >&2
  exit 1
fi
echo "[drill] latest dump ${LATEST_KEY}"

TMPDIR_WORK="$(mktemp -d)"
trap 'rm -rf "$TMPDIR_WORK"' EXIT
DUMP_PATH="${TMPDIR_WORK}/restore.dump"
aws s3 cp "s3://${S3_BUCKET}/${LATEST_KEY}" "$DUMP_PATH" --endpoint-url "$S3_ENDPOINT" --only-show-errors
aws s3 cp "s3://${S3_BUCKET}/${LATEST_KEY}.sha256" "${DUMP_PATH}.sha256" --endpoint-url "$S3_ENDPOINT" --only-show-errors
EXPECTED_SHA="$(cat "${DUMP_PATH}.sha256")"
echo "${EXPECTED_SHA}  ${DUMP_PATH}" | sha256sum -c -
echo "[drill] sha256 verified, size $(stat -c %s "$DUMP_PATH") bytes"
pg_restore --list "$DUMP_PATH" > /dev/null

COUNTS_SQL="SELECT 'Tenant', count(*) FROM \"Tenant\"
UNION ALL SELECT 'User', count(*) FROM \"User\"
UNION ALL SELECT 'Product', count(*) FROM \"Product\"
UNION ALL SELECT 'Sale', count(*) FROM \"Sale\"
UNION ALL SELECT 'Payment', count(*) FROM \"Payment\"
UNION ALL SELECT 'Subscription', count(*) FROM \"Subscription\"
UNION ALL SELECT 'Invoice', count(*) FROM \"Invoice\"
UNION ALL SELECT 'BillingPayment', count(*) FROM \"BillingPayment\" ORDER BY 1;"
echo "[drill] source counts:"
psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -t -A -F'=' -c "$COUNTS_SQL" | tee "${TMPDIR_WORK}/source.counts"

echo "[drill] dropping public schema on TARGET branch only"
psql "$RESTORE_TARGET_URL" -v ON_ERROR_STOP=1 -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"
echo "[drill] pg_restore into target"
pg_restore --no-owner --no-privileges --exit-on-error --dbname "$RESTORE_TARGET_URL" "$DUMP_PATH"
echo "[drill] target counts after restore:"
psql "$RESTORE_TARGET_URL" -v ON_ERROR_STOP=1 -t -A -F'=' -c "$COUNTS_SQL" | tee "${TMPDIR_WORK}/target.counts"

# Counts may differ only if source changed after the dump was taken; report
# both and fail only when target is empty/missing tables (psql would error).
if grep -q '^Tenant=0$' "${TMPDIR_WORK}/target.counts"; then
  echo "[drill] ERROR: restored Tenant count is 0" >&2
  exit 1
fi
echo "[drill] PASS restore of ${LATEST_KEY} into disposable branch; compare counts above (source may have newer rows than dump)"
