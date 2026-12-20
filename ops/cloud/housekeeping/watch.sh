#!/bin/sh
# One health pass. A problem is announced only when it is still there on the next pass (no flapping alerts around a
# deploy restart), and a recovery is announced once. State: $STATE, lines "key|text|passes".
OPS=${OPS:-/ops}
. "$OPS/lib.sh"
STATE=${STATE:-/backups/watch.state}
HB=${HB:-/data/heartbeat.json}
BACKUPS=${BACKUPS:-/backups}
cur=$(mktemp)
add() { printf '%s|%s\n' "$1" "$2" >> "$cur"; }

# 1) the paper program reports every ~15 s
if [ -r "$HB" ]; then
  at=$(grep -o '"at":[0-9]*' "$HB" | head -1 | cut -d: -f2)
  age=$((($(now_ms) - ${at:-0}) / 60000))
  [ "$age" -gt 15 ] && add paper_silent "Program paper tidak melapor sejak ${age} menit."
  grep -q '"result":"error"' "$HB" && add paper_error "Keputusan strategi paper terakhir gagal (lihat halaman Sistem di dashboard)."
else
  add paper_silent "Berkas laporan program paper tidak ditemukan."
fi

# 2) database reachable, and the collector is still writing candles
mins=$(PGCONNECT_TIMEOUT=10 psql -h "${PGHOST:-db}" -U algo -d algo_trading -tAc \
  "select coalesce(((extract(epoch from now())*1000 - max(open_time))/60000)::bigint, 99999) from md_candles where exchange='indodax' and interval='1h'" 2> /dev/null) || mins=""
if [ -z "$mins" ]; then add db_down "Database tidak bisa dibaca."
elif [ "$mins" -gt 180 ]; then add collector_stale "Data pasar Indodax terakhir masuk $((mins / 60)) jam lalu; collector mungkin berhenti."; fi

# 3) disk
used=$(df -P "$BACKUPS" 2> /dev/null | awk 'NR==2{gsub("%","",$5);print $5}')
[ -n "$used" ] && [ "$used" -gt 85 ] && add disk_full "Disk VPS terpakai ${used}%."

# 4) backups: the newest database dump must be under 30 hours old, and the last attempt must not have failed
if [ -f "$BACKUPS/backup.failed" ]; then add backup_failed "Cadangan database gagal: $(head -c 120 "$BACKUPS/backup.failed")"
elif ! find "$BACKUPS" -maxdepth 1 -name 'db-*.dump' -mmin -1800 2> /dev/null | grep -q .; then add backup_old "Belum ada cadangan database dalam 30 jam terakhir."; fi

# diff against the previous pass
next=$(mktemp)
while IFS='|' read -r key text; do
  [ -n "$key" ] || continue
  passes=$(grep "^$key|" "$STATE" 2> /dev/null | tail -1 | awk -F'|' '{print $NF}')
  passes=$((${passes:-0} + 1))
  printf '%s|%s|%s\n' "$key" "$text" "$passes" >> "$next"
  [ "$passes" -eq 2 ] && notify "PERINGATAN: $text"
done < "$cur"
if [ -f "$STATE" ]; then
  while IFS='|' read -r key text passes; do
    [ -n "$key" ] || continue
    grep -q "^$key|" "$next" 2> /dev/null && continue
    [ "${passes:-0}" -ge 2 ] && notify "PULIH: $text"
  done < "$STATE"
fi
mv "$next" "$STATE"
rm -f "$cur"
