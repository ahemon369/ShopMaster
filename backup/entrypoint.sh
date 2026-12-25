#!/bin/sh
# MODE=restore-drill runs the restore drill once; anything else is the daily backup.
set -eu
if [ "${MODE:-backup}" = "restore-drill" ]; then
  exec /bin/sh /usr/local/bin/restore-drill.sh
fi
exec /bin/sh /usr/local/bin/backup.sh
