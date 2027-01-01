#!/bin/bash
# Hourly logical backup, 48 kept. Installed on the server as /etc/cron.d/golden-hour-backup.
set -euo pipefail
umask 077
dir=/var/backups/golden-hour
mkdir -p "$dir"
out="$dir/golden_hour-$(date -u +%Y%m%dT%H%M%SZ).dump"
trap 'rm -f "$out.tmp"' EXIT
docker exec -u postgres golden-hour-postgres pg_dump -Fc golden_hour > "$out.tmp"
mv "$out.tmp" "$out"
ls -1t "$dir"/*.dump | tail -n +49 | xargs -r rm --
