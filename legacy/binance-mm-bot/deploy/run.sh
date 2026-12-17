#!/usr/bin/env bash
# Deploy & run binance-mm-bot via plain `docker run` (no compose).
# Usage: run from /opt/binance-mm-bot on the VPS after `docker build -t binance-mm-bot:latest .`
#
# All persistent state (Postgres data/logs, bot env file, bot logs) lives under
# ~/engine_dev so it's easy to find without digging through Docker-managed volumes:
#   engine_dev/postgres/data   -> mm-postgres data directory
#   engine_dev/postgres/logs   -> mm-postgres logs (logging_collector)
#   engine_dev/bot/env/.env    -> mm-bot env file
#   engine_dev/bot/logs         -> mm-bot logs (bot.log, via LOG_DIR)
#   engine_dev/bot/sql          -> init.sql, mounted as docker-entrypoint-initdb.d
set -euo pipefail

NETWORK=mm-net
PG_CONTAINER=mm-postgres
BOT_CONTAINER=mm-bot
ENGINE_DIR="${ENGINE_DIR:-$HOME/engine_dev}"
ENV_FILE="$ENGINE_DIR/bot/env/.env"

docker network inspect "$NETWORK" >/dev/null 2>&1 || docker network create "$NETWORK"

if [ "$(docker ps -aq -f name=^${PG_CONTAINER}$)" ]; then
  docker rm -f "$PG_CONTAINER" >/dev/null
fi
docker run -d \
  --name "$PG_CONTAINER" \
  --network "$NETWORK" \
  --restart unless-stopped \
  --memory 512m \
  -e POSTGRES_USER=admin1 \
  -e POSTGRES_PASSWORD="${POSTGRES_PASSWORD:?set POSTGRES_PASSWORD env var}" \
  -e POSTGRES_DB=trading_data \
  -v "$ENGINE_DIR/postgres/data:/var/lib/postgresql/data" \
  -v "$ENGINE_DIR/postgres/logs:/var/log/postgresql" \
  -v "$ENGINE_DIR/bot/sql:/docker-entrypoint-initdb.d" \
  -p 5432:5432 \
  postgres:16-alpine \
  -c shared_buffers=128MB -c work_mem=8MB -c max_connections=20 \
  -c logging_collector=on -c log_directory=/var/log/postgresql \
  -c log_filename=postgresql-%Y-%m-%d.log -c log_destination=stderr

if [ "$(docker ps -aq -f name=^${BOT_CONTAINER}$)" ]; then
  docker rm -f "$BOT_CONTAINER" >/dev/null
fi
docker run -d \
  --name "$BOT_CONTAINER" \
  --network "$NETWORK" \
  --restart unless-stopped \
  --memory 256m \
  --env-file "$ENV_FILE" \
  -v "$ENGINE_DIR/bot/logs:/app/logs" \
  -p 9090:9090 \
  binance-mm-bot:latest

echo "Started: $PG_CONTAINER, $BOT_CONTAINER on network $NETWORK"
