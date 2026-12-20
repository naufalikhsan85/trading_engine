#!/usr/bin/env bash
# Decides what a deploy must rebuild, from the files changed since the commit the VPS last ran.
#   ops/cloud/deploy-plan.sh <previous deployed sha, or "" if unknown> <sha to deploy>
# Prints shell assignments (SERVICES=..., MIGRATE=0|1, COMPOSE_CHANGED=0|1, CADDY_RESTART=0|1) for
# ops/cloud/deploy.sh. Unknown or missing previous commit: rebuild every application service and migrate.
set -euo pipefail
prev=${1:-}
sha=${2:?usage: deploy-plan.sh <previous sha> <sha>}

collector=0 paper=0 caddy=0 migrate=0 compose=0 caddy_restart=0
if [ -z "$prev" ] || ! git cat-file -e "${prev}^{commit}" 2>/dev/null; then
  collector=1 paper=1 migrate=1 compose=1
else
  while IFS= read -r f; do
    case "$f" in
      package.json | package-lock.json | tsconfig.base.json | .dockerignore | packages/contracts/* | packages/*/package.json)
        collector=1 paper=1 ;;
    esac
    case "$f" in
      packages/data-collector/drizzle/*) collector=1 migrate=1 ;;
      packages/data-collector/*) collector=1 ;;
      packages/strategy/* | packages/executor/* | packages/paper/*) paper=1 ;;
      ops/cloud/caddy/*) caddy=1 ;;
      ops/cloud/Caddyfile*) caddy_restart=1 ;;
      ops/cloud/docker-compose.yml | ops/cloud/housekeeping/*) compose=1 ;;
    esac
  done < <(git diff --name-only "$prev" "$sha")
fi

services=""
[ "$collector" = 1 ] && services="$services collector"
[ "$paper" = 1 ] && services="$services paper dashboard"
[ "$caddy" = 1 ] && services="$services caddy" && caddy_restart=0
echo "SERVICES=\"${services# }\""
echo "MIGRATE=$migrate"
echo "COMPOSE_CHANGED=$compose"
echo "CADDY_RESTART=$caddy_restart"
