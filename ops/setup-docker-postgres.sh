#!/usr/bin/env bash
# Run inside the trading_engine VM (Ubuntu 24.04) as a user with sudo.
# Installs Docker from the official apt repo and starts a NEW Postgres 16 container.
# Refuses to touch an existing container named algo-pg.
set -euo pipefail

if command -v docker >/dev/null 2>&1 && sudo docker ps -a --format '{{.Names}}' | grep -qx algo-pg; then
  echo "Container algo-pg already exists. Remove it yourself if you really want a fresh one." >&2
  exit 1
fi

if ! command -v docker >/dev/null 2>&1; then
  sudo apt-get update
  sudo apt-get install -y ca-certificates curl openssl
  sudo install -m 0755 -d /etc/apt/keyrings
  sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  sudo chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
    | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
  sudo apt-get update
  sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  sudo systemctl enable --now docker
fi

PGPASS="$(openssl rand -hex 16)"
sudo docker volume create algo_pg_data >/dev/null
sudo docker run -d --name algo-pg --restart unless-stopped \
  -e POSTGRES_USER=algo \
  -e POSTGRES_PASSWORD="$PGPASS" \
  -e POSTGRES_DB=algo_trading \
  -p 5432:5432 \
  -v algo_pg_data:/var/lib/postgresql/data \
  postgres:16 >/dev/null

for _ in $(seq 1 30); do
  sudo docker exec algo-pg pg_isready -U algo -d algo_trading >/dev/null 2>&1 && break
  sleep 1
done
sudo docker exec algo-pg pg_isready -U algo -d algo_trading

VM_IP="$(ip -4 route get 1.1.1.1 | awk '{for (i=1;i<=NF;i++) if ($i=="src") {print $(i+1); exit}}')"
umask 077
echo "postgres://algo:${PGPASS}@${VM_IP}:5432/algo_trading" > "$HOME/.algo_database_url"
echo
echo "Postgres is up. DATABASE_URL saved to $HOME/.algo_database_url (mode 600). Print it with:"
echo "  cat ~/.algo_database_url"
