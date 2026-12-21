#!/bin/sh
# Database dump (custom format, verified readable) + the paper account state files. Keeps the newest 3 dumps and 14
# state archives. These stay ON the VPS disk: they protect against a bad deploy or corruption, not against losing the VPS.
set -eu
D=${BACKUPS:-/backups}
DATA=${DATA:-/data}
ts=$(date -u +%Y%m%d-%H%M)
fail() { echo "$1" > "$D/backup.failed"; rm -f "$D/db-$ts.dump.tmp"; echo "backup failed: $1"; exit 1; }

pg_dump -h "${PGHOST:-db}" -U algo -Fc algo_trading > "$D/db-$ts.dump.tmp" || fail "pg_dump gagal"
pg_restore -l "$D/db-$ts.dump.tmp" > /dev/null || fail "berkas cadangan tidak terbaca"
mv "$D/db-$ts.dump.tmp" "$D/db-$ts.dump"

files=""
for f in paper-state.json vote-state.json vote4h-state.json dip-state.json; do [ -f "$DATA/$f" ] && files="$files $f"; done
# shellcheck disable=SC2086
[ -n "$files" ] && tar czf "$D/state-$ts.tgz" -C "$DATA" $files

ls -t "$D"/db-*.dump 2> /dev/null | tail -n +4 | while read -r f; do rm -f "$f"; done
ls -t "$D"/state-*.tgz 2> /dev/null | tail -n +15 | while read -r f; do rm -f "$f"; done
rm -f "$D/backup.failed"
echo "backup ok: db-$ts.dump $(du -h "$D/db-$ts.dump" | cut -f1)"
