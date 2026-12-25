#!/bin/sh
# Daily logical backup: pg_dump (custom format) -> private R2 bucket.
# Runs as a Railway cron service (railway.backup.json), 20:30 UTC = 02:30 Asia/Dhaka.
# Required env: DIRECT_URL, S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID,
#               S3_SECRET_ACCESS_KEY. Optional: S3_REGION (default auto),
#               BACKUP_RETENTION_DAYS (default 30).
# The bucket MUST be private (no public r2.dev / custom domain): a dump is the
# whole database. Never point this at the public product-image bucket.
set -eu

: "${DIRECT_URL:?DIRECT_URL is required}"
: "${S3_ENDPOINT:?S3_ENDPOINT is required}"
: "${S3_BUCKET:?S3_BUCKET is required}"
: "${S3_ACCESS_KEY_ID:?S3_ACCESS_KEY_ID is required}"
: "${S3_SECRET_ACCESS_KEY:?S3_SECRET_ACCESS_KEY is required}"

export AWS_ACCESS_KEY_ID="$S3_ACCESS_KEY_ID"
export AWS_SECRET_ACCESS_KEY="$S3_SECRET_ACCESS_KEY"
export AWS_DEFAULT_REGION="${S3_REGION:-auto}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-30}"

STAMP="$(date -u +%Y%m%d-%H%M%S)"
FILE="shopmaster-${STAMP}.dump"
TMPDIR_WORK="$(mktemp -d)"
trap 'rm -rf "$TMPDIR_WORK"' EXIT
DUMP_PATH="${TMPDIR_WORK}/${FILE}"

echo "[backup] pg_dump starting ${STAMP} UTC"
# --no-owner/--no-privileges: restore cleanly into any Neon branch/role.
pg_dump "$DIRECT_URL" --format=custom --no-owner --no-privileges --file="$DUMP_PATH"

SIZE="$(stat -c %s "$DUMP_PATH")"
if [ "$SIZE" -lt 10240 ]; then
  echo "[backup] ERROR: dump suspiciously small (${SIZE} bytes), refusing upload" >&2
  exit 1
fi
# Sanity: the archive table of contents must be readable before we trust it.
pg_restore --list "$DUMP_PATH" > /dev/null
sha256sum "$DUMP_PATH" | awk '{print $1}' > "${DUMP_PATH}.sha256"

echo "[backup] uploading ${FILE} (${SIZE} bytes) to s3://${S3_BUCKET}/backups/"
aws s3 cp "$DUMP_PATH" "s3://${S3_BUCKET}/backups/${FILE}" --endpoint-url "$S3_ENDPOINT" --only-show-errors
aws s3 cp "${DUMP_PATH}.sha256" "s3://${S3_BUCKET}/backups/${FILE}.sha256" --endpoint-url "$S3_ENDPOINT" --only-show-errors

# Retention: delete dumps (and checksums) older than RETENTION_DAYS.
CUTOFF="$(date -u -d "@$(( $(date -u +%s) - RETENTION_DAYS * 86400 ))" +%Y-%m-%dT%H:%M:%SZ)"
OLD_KEYS="$(aws s3api list-objects-v2 --bucket "$S3_BUCKET" --prefix "backups/" \
  --endpoint-url "$S3_ENDPOINT" \
  --query "Contents[?LastModified<'${CUTOFF}'].Key" --output text || true)"
if [ -n "$OLD_KEYS" ] && [ "$OLD_KEYS" != "None" ]; then
  for key in $OLD_KEYS; do
    echo "[backup] retention delete ${key} (older than ${RETENTION_DAYS}d)"
    aws s3 rm "s3://${S3_BUCKET}/${key}" --endpoint-url "$S3_ENDPOINT" --only-show-errors
  done
fi

echo "[backup] done ${FILE} (${SIZE} bytes) sha256=$(cat "${DUMP_PATH}.sha256")"
