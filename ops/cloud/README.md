# Cloud deploy (paper only)

Needs: one small Ubuntu VM (2 GB RAM is enough) with Docker + compose, a public IP, and a domain (A record -> VM IP).
Firewall: allow 22 (your IP only), 80, 443. Do NOT publish 5432 or 8080.

1. `git clone` the repo on the VM, `cd ops/cloud`.
2. `cp .env.example .env && chmod 600 .env`; fill DOMAIN, DB_PASSWORD, DASH_PASS_SHA256.
3. `cp ../collector.env.template collector.env`; remove its DATABASE_URL line (compose injects it). Keep public endpoints only.
4. `docker compose up -d --build`. The collector backfills 1d history on first start (needs hours for full 730d; the paper tick needs >=150 daily bars).
5. Seed paper state: `docker compose run --rm paper ../../node_modules/.bin/tsx src/cli.ts init --capital=10000000 --state=/data/paper-state.json`
   or copy the existing file into the `paperdata` volume to continue the current account.
6. Open `https://<DOMAIN>` and log in. Check `docker compose ps` (all healthy) and `docker compose logs paper`.

Caveat: Indodax returned HTTP 403 from the local VM earlier for history_v2; some cloud IP ranges may be blocked too.
Pick a provider and verify with `curl -s -o /dev/null -w '%{http_code}' https://indodax.com/api/summaries` before relying on it. Do not bypass blocks.
