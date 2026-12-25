# Daily pg_dump -> R2 backup job (Railway cron service, railway.backup.json).
# postgres:18-alpine pins pg_dump 18 to match the Neon PostgreSQL 18 server;
# pg_dump older than the server refuses to dump.
FROM postgres:18-alpine
RUN apk add --no-cache aws-cli coreutils
COPY backup/backup.sh /usr/local/bin/backup.sh
RUN chmod +x /usr/local/bin/backup.sh
# postgres image entrypoint would try to init a database; run the job directly.
ENTRYPOINT ["/bin/sh", "/usr/local/bin/backup.sh"]
