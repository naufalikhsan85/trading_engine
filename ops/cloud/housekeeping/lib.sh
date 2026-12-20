# Shared helpers for the housekeeping scripts (POSIX sh / busybox: runs in the postgres:16-alpine image).

now_ms() { echo $(($(date +%s) * 1000)); }

urlenc() { printf '%s' "$1" | sed -e 's/%/%25/g' -e 's/&/%26/g' -e 's/+/%2B/g' -e 's/#/%23/g' -e 's/ /%20/g'; }

# Alert: always logged; sent to Telegram only when ALERT_TELEGRAM_TOKEN and ALERT_TELEGRAM_CHAT_ID are set in .env.
# The message never contains secrets (only plain-language problem texts). The token is never logged.
notify() {
  echo "$(date -u +%FT%TZ) alert: $1"
  [ -n "${ALERT_TELEGRAM_TOKEN:-}" ] && [ -n "${ALERT_TELEGRAM_CHAT_ID:-}" ] || return 0
  wget -q -T 20 -O /dev/null --post-data "chat_id=${ALERT_TELEGRAM_CHAT_ID}&text=$(urlenc "Trading engine: $1")" \
    "https://api.telegram.org/bot${ALERT_TELEGRAM_TOKEN}/sendMessage" || echo "$(date -u +%FT%TZ) telegram send failed"
}
