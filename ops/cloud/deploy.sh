#!/bin/sh
# Runs ON the VPS, after the new source has been unpacked over /opt/algo: rebuilds and restarts the given
# services, waits until they are healthy, then records the deployed commit. Run by .github/workflows/deploy.yml:
#   SERVICES="paper dashboard" MIGRATE=0 COMPOSE_CHANGED=0 CADDY_RESTART=0 SHA=<commit> sh ops/cloud/deploy.sh
# Prints statuses only, never container logs: on a public repository the Actions log is public.
set -eu
ROOT=${ALGO_ROOT:-/opt/algo}
SERVICES=${SERVICES:-}
SHA=${SHA:?SHA is required}

for s in $SERVICES; do
  case "$s" in collector | paper | dashboard | caddy) ;; *) echo "unknown service: $s" >&2; exit 2 ;; esac
done

cd "$ROOT/ops/cloud"
sed -i 's/\r$//' ./*.yml ./Caddyfile* caddy/Dockerfile

if [ -n "$SERVICES" ]; then
  echo "== build: $SERVICES"
  docker compose build $SERVICES
  if [ "${MIGRATE:-0}" = 1 ]; then
    echo "== database migrations"
    docker compose run --rm -T collector node packages/data-collector/dist/migrate.js
  fi
  echo "== restart: $SERVICES"
  docker compose up -d --no-deps $SERVICES
fi
if [ "${COMPOSE_CHANGED:-0}" = 1 ]; then
  echo "== docker-compose.yml changed: apply it to every service"
  docker compose up -d
  # its scripts are bind-mounted: a changed script needs a restart (idempotent, state lives in the volume)
  docker compose restart housekeeping
fi
if [ "${CADDY_RESTART:-0}" = 1 ]; then
  echo "== Caddyfile changed: restart caddy"
  docker compose restart caddy
fi

for s in $SERVICES; do
  i=0
  while :; do
    id=$(docker compose ps -q "$s")
    st=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || echo missing)
    case "$st" in healthy | running) echo "$s: $st"; break ;; esac
    i=$((i + 1))
    if [ "$i" -ge 60 ]; then echo "$s is not healthy after 10 minutes (status: $st)" >&2; exit 1; fi
    sleep 10
  done
done

docker builder prune -af > /dev/null 2>&1 || true
docker image prune -f > /dev/null 2>&1 || true
echo "$SHA" > "$ROOT/.deployed-sha"
echo "== deployed $SHA"
docker compose ps --format '{{.Service}}: {{.Status}}'
