#!/usr/bin/env bash
# Runs on the trading_engine VM. PAPER ONLY (no exchange keys, no real orders).
# Usage: paper-vm.sh build | prepare | start | stop | logs [n] | status | tick-dry | dash-prepare | dash-start | dash-stop | dash-logs
set -euo pipefail

ROOT="$HOME/algorithmic_trading"
BUILD="$ROOT/build"
PDIR="$ROOT/paper"
IMAGE="algo-paper:latest"
NET="algo-net"
UIDGID="$(id -u):$(id -g)"

case "${1:-}" in
  build)
    cd "$BUILD"
    docker build -f packages/paper/Dockerfile -t "$IMAGE" .
    ;;
  prepare)
    mkdir -p "$PDIR/data" "$PDIR/ctl"
    if [ ! -f "$PDIR/.env" ]; then
      umask 077
      grep '^DATABASE_URL=' "$ROOT/collector/.env" > "$PDIR/.env"
      echo "created $PDIR/.env (DATABASE_URL only; no exchange keys)"
    else
      echo "$PDIR/.env already exists, left untouched"
    fi
    ;;
  start)
    if docker ps -a --format '{{.Names}}' | grep -qx algo-paper; then docker rm -f algo-paper >/dev/null; fi
    docker run -d --name algo-paper --restart unless-stopped --network "$NET" \
      --env-file "$PDIR/.env" --user "$UIDGID" \
      -v "$PDIR/data:/data" -v "$PDIR/ctl:/ctl" \
      --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges \
      --memory 768m --pids-limit 128 \
      --log-opt max-size=10m --log-opt max-file=3 \
      "$IMAGE"
    ;;
  stop) docker stop algo-paper ;;
  logs) docker logs --tail "${2:-80}" algo-paper ;;
  status)
    docker ps -a --filter name=algo-paper --format '{{.Names}} | {{.Image}} | {{.Status}}'
    cat "$PDIR/data/heartbeat.json" 2>/dev/null || echo "no heartbeat yet"; echo
    ;;
  tick-dry)
    docker run --rm --network "$NET" --env-file "$PDIR/.env" --user "$UIDGID" -v "$PDIR/data:/data" \
      --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges "$IMAGE" \
      ../../node_modules/.bin/tsx src/cli.ts tick --dry --state=/data/paper-state.json
    ;;
  dash-prepare)
    # Creates login credentials ONCE. The password is written only to a 600 file on the VM, never printed.
    if [ -f "$PDIR/dashboard.env" ]; then echo "dashboard.env exists, left untouched"; exit 0; fi
    umask 077
    PW="$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-20)"
    printf 'user: ops
password: %s
' "$PW" > "$PDIR/dashboard.credentials"
    printf 'DASH_USER=ops
DASH_PASS_SHA256=%s
' "$(printf '%s' "$PW" | sha256sum | cut -d' ' -f1)" > "$PDIR/dashboard.env"
    echo "created $PDIR/dashboard.credentials (read it on the VM) and dashboard.env"
    ;;
  dash-start)
    if docker ps -a --format '{{.Names}}' | grep -qx algo-dashboard; then docker rm -f algo-dashboard >/dev/null; fi
    docker run -d --name algo-dashboard --restart unless-stopped --network "$NET"       -p 8080:8080 --env-file "$PDIR/dashboard.env" -e PORT=8080 --user "$UIDGID"       -v "$PDIR/data:/data:ro" -v "$PDIR/ctl:/ctl"       --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges       --memory 256m --pids-limit 64       --log-opt max-size=10m --log-opt max-file=3       "$IMAGE" ../../node_modules/.bin/tsx src/cli.ts serve
    ;;
  dash-stop) docker stop algo-dashboard ;;
  dash-logs) docker logs --tail "${2:-50}" algo-dashboard ;;
  *)
    echo "usage: $0 build|prepare|start|stop|logs [n]|status|tick-dry" >&2
    exit 2
    ;;
esac
