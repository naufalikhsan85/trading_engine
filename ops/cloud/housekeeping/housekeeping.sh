#!/bin/sh
# Loop: health pass every 5 minutes; one backup a day after 03:15 UTC (and one at the first start if none exists).
OPS=${OPS:-/ops}
. "$OPS/lib.sh"
echo "housekeeping started $(date -u +%FT%TZ); telegram alerts: $([ -n "${ALERT_TELEGRAM_TOKEN:-}" ] && [ -n "${ALERT_TELEGRAM_CHAT_ID:-}" ] && echo on || echo off)"
last_day=""
retry_at=0
while :; do
  sh "$OPS/watch.sh" || echo "watch pass failed"
  day=$(date -u +%Y%m%d)
  hm=$(date -u +%H%M)
  none=$(ls /backups/db-*.dump 2> /dev/null | head -1)
  if [ "$last_day" != "$day" ] && { [ -z "$none" ] || [ "$hm" -ge 315 ]; } && [ "$(date +%s)" -ge "$retry_at" ]; then
    if sh "$OPS/backup.sh"; then last_day=$day; else retry_at=$(($(date +%s) + 3600)); fi
  fi
  sleep 300
done
