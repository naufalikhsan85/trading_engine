#!/bin/sh
# Daily one-line summary of the "Biaya nyata" report (real order-book cost vs the paper account's assumed slippage).
# The paper daemon rewrites reality-summary.txt every hour; this sends it through notify (Telegram when configured,
# otherwise the container log). Read only: it only reads that file.
OPS=${OPS:-/ops}
. "$OPS/lib.sh"
SUMMARY=${SUMMARY:-/data/reality-summary.txt}
MAXAGE=${MAXAGE:-180} # minutes: older than this means the paper daemon stopped writing it
if [ -n "$(find "$SUMMARY" -mmin -"$MAXAGE" 2> /dev/null)" ]; then
  notify "Biaya nyata: $(tr '\n' ' ' < "$SUMMARY")"
else
  notify "Biaya nyata: laporan belum tersedia atau sudah lebih dari ${MAXAGE} menit tidak diperbarui."
fi
