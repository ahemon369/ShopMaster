# Daily pg_dump -> R2 backup job (Railway cron service, railway.backup.json).
# postgres:18-alpine pins pg_dump 18 to match the Neon PostgreSQL 18 server;
# pg_dump older than the server refuses to dump.
FROM postgres:18-alpine
RUN apk add --no-cache aws-cli coreutils
COPY backup/backup.sh /usr/local/bin/backup.sh
COPY backup/restore-drill.sh /usr/local/bin/restore-drill.sh
COPY backup/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/backup.sh /usr/local/bin/restore-drill.sh /usr/local/bin/entrypoint.sh
# postgres image entrypoint would try to init a database; run the job directly.
# Default MODE=backup (daily cron); MODE=restore-drill runs the drill once.
ENTRYPOINT ["/bin/sh", "/usr/local/bin/entrypoint.sh"]
