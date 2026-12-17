#!/usr/bin/env bash
# Runs on the trading_engine VM. Usage: collector-vm.sh build | prepare | migrate | start | stop | logs | status
# No sudo needed: the user is in the docker group.
set -euo pipefail

ROOT="$HOME/algorithmic_trading"
BUILD="$ROOT/build"
CDIR="$ROOT/collector"
IMAGE="algo-collector:latest"
NET="algo-net"

case "${1:-}" in
  build)
    cd "$BUILD"
    docker build -f packages/data-collector/Dockerfile -t "$IMAGE" .
    ;;
  prepare)
    mkdir -p "$CDIR"
    docker network inspect "$NET" >/dev/null 2>&1 || docker network create "$NET" >/dev/null
    docker inspect -f '{{json .NetworkSettings.Networks}}' algo-pg | grep -q "\"$NET\"" || docker network connect "$NET" algo-pg
    if [ ! -f "$CDIR/.env" ]; then
      umask 077
      PW="$(grep '^POSTGRES_PASSWORD=' "$ROOT/postgres/.env" | cut -d= -f2)"
      sed "s|__DATABASE_URL__|postgres://algo:${PW}@algo-pg:5432/algo_trading|" "$BUILD/ops/collector.env.template" > "$CDIR/.env"
      echo "created $CDIR/.env"
    else
      echo "$CDIR/.env already exists, left untouched"
    fi
    ;;
  migrate)
    docker run --rm --network "$NET" --env-file "$CDIR/.env" "$IMAGE" node packages/data-collector/dist/migrate.js
    ;;
  start)
    if docker ps -a --format '{{.Names}}' | grep -qx algo-collector; then docker rm -f algo-collector >/dev/null; fi
    docker run -d --name algo-collector --restart unless-stopped --network "$NET" \
      --env-file "$CDIR/.env" \
      --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges \
      --memory 1g --pids-limit 256 \
      --log-opt max-size=10m --log-opt max-file=3 \
      "$IMAGE"
    ;;
  stop)
    docker stop algo-collector
    ;;
  logs)
    docker logs --tail "${2:-100}" algo-collector
    ;;
  status)
    docker ps -a --filter name=algo- --format '{{.Names}} | {{.Image}} | {{.Status}}'
    docker exec algo-collector node -e "fetch('http://127.0.0.1:'+process.env.HEALTH_PORT).then(r=>r.text()).then(console.log)" 2>/dev/null || true
    ;;
  *)
    echo "usage: $0 build|prepare|migrate|start|stop|logs [n]|status" >&2
    exit 2
    ;;
esac
