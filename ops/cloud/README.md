# Cloud deploy (paper only)

Needs: one small Ubuntu VM (2 GB RAM is enough) with Docker + compose, a public IP, and a domain (A record -> VM IP).
Firewall: allow 22 (your IP only), 80, 443. Do NOT publish 5432 or 8080.

1. `git clone` the repo on the VM, `cd ops/cloud`.
2. `cp .env.example .env && chmod 600 .env`; fill DOMAIN, DB_PASSWORD, DASH_PASS_SHA256.
3. `cp ../collector.env.template collector.env`; remove its DATABASE_URL line (compose injects it). Keep public endpoints only.
4. `docker compose up -d --build`. The collector backfills 1d history on first start (needs hours for full 730d; the paper tick needs >=150 daily bars).
5. Seed paper state: `docker compose run --rm paper ../../node_modules/.bin/tsx src/cli.ts init --capital=10000000 --state=/data/paper-state.json`
   or copy the existing file into the `paperdata` volume to continue the current account.
6. Database migrations (first deploy and after a schema change, e.g. `md_funding_rates`):
   `docker compose run --rm collector node packages/data-collector/dist/migrate.js`
7. Open `https://<DOMAIN>` and sign in on the login page (`DASH_USER` + the password; the session lasts 7 days, renewed while in use; Keluar in the header signs out; 5 wrong passwords lock that address for 10 minutes; changing the password signs everyone out). Scripts can still use HTTP Basic (`curl -u`). Check `docker compose ps` (all healthy) and `docker compose logs paper`.

## CI/CD (GitHub Actions)

- **CI** (`.github/workflows/ci.yml`), on every push to main and every pull request: typecheck, the test suite, and a
  build of each Docker image (collector, paper/dashboard, caddy). No secrets needed.
- **Deploy** (`.github/workflows/deploy.yml`), after CI passes on a push to main, or by hand (Actions -> Deploy to
  VPS -> Run workflow, `services` = `auto` or e.g. `paper dashboard`): copies the commit to `/opt/algo`, then
  `deploy.sh` rebuilds only the services whose files changed since `/opt/algo/.deployed-sha` (`deploy-plan.sh`
  decides; schema changes under `drizzle/` also run the migrations), restarts them, waits until they are healthy
  and records the commit. Only statuses are printed: on a public repository the Actions log is public.
- Deploy needs the secrets `VPS_HOST`, `VPS_PORT`, `VPS_USER`, `VPS_SSH_KEY` and `VPS_KNOWN_HOSTS`
  (`ssh-keyscan -p <port> <host>`), as repository secrets or in the environment `production` (where GitHub can also
  require an approval before each deploy). Without them the run only says which are missing.

Caveat: Indodax returned HTTP 403 from the local VM earlier for history_v2; some cloud IP ranges may be blocked too.
Pick a provider and verify with `curl -s -o /dev/null -w '%{http_code}' https://indodax.com/api/summaries` before relying on it. Do not bypass blocks.

## Second paper lane: momentum vote

The paper daemon runs two independent simulated accounts in the same container:
- **V2 momentum** (`/data/paper-state.json`, decides ~00:05 UTC) on the live-collected pairs (`PAPER_V2_UNIVERSE`).
- **Momentum vote** (`/data/vote-state.json`, created with `PAPER_VOTE_CAPITAL` on first start, decides from
  `PAPER_VOTE_MINUTE` past 00:00 UTC). It ranks the whole Indodax IDR market point-in-time, so it needs the
  collector's daily whole-market pass (`MARKETDATA_WIDE_DAILY=true`, starts 00:10 UTC, ~15 min). Until at least
  `PAPER_VOTE_MIN_PAIRS` (150) pairs have the decision bar it waits; after `PAPER_VOTE_FORCE_HOUR` (06 UTC) it runs
  with entries halted so trailing-stop exits still happen.
- Dashboard (Indonesian): `/` Strategi V2, `/vote` Strategi Vote (old `/?lane=vote` redirects), `/charts` daily candles with the vote signals (plus watched pairs from `PAPER_CHART_WATCH`, default `hart_idr`, charted but never traded), `/system` health, event log and settings. Pause / Run tick / Close all act on both lanes.
- Live shadow mode (read-only): with `INDODAX_API_KEY` and `INDODAX_API_SECRET` in `.env` (a TAPI v2 key from indodax.com/trade_api, view permission only; read via `GET api.indodax.com/api/v2/account` and `/openOrders`), the paper service reads the real account every 5 min (`/data/live-account.json`) and, after each decision, logs the order the live venue would send for the real balance (`/data/live-shadow.jsonl`, same fraction of equity, exchange step/minimum, free balance). The client only sends GET requests to those read paths, so nothing is sent. A rejected key is not retried until `docker compose up -d paper`; /system flags a key that can withdraw. `/system` shows the account under "Akun Indodax asli". One read by hand: `docker compose exec paper ../../node_modules/.bin/tsx src/cli.ts live-check`. Remove the two lines and `docker compose up -d paper` to switch it off.
- One-off dry decision: `docker compose exec paper ../../node_modules/.bin/tsx src/cli.ts vote-tick --dry --state=/data/vote-state.json`.

## Trusted HTTPS behind a shared public IP (in use: sslip.io + provider Domain forwarding)

The provider forwards ports 80/443 of the shared IP to this VPS for every name added under VPS details -> Domain.
Live setup: name `217-217-46-181.sslip.io` (resolves to the IP by itself, no DNS account), added in the panel;
`.env` has `DOMAIN=217-217-46-181.sslip.io`, `CADDYFILE=Caddyfile.sslip`, `PUBLIC_IP=217.217.46.181`. Caddy gets the
Let's Encrypt certificate (TLS-ALPN-01) and renews it itself. Dashboard: `https://217-217-46-181.sslip.io` (also
`:8443`); the raw IP `https://217.217.46.181:8443` stays as a self-signed fallback. Previous `.env`: `.env.bak-20261210-ip`.

## Alternative: DNS-01 via DuckDNS (if the panel's Domain forwarding is not available)

This VPS has a shared public IP: ports 80/443 of 217.217.46.181 belong to the provider, only forwarded ports
(8443 for the dashboard) reach us, so the usual HTTP/TLS challenges cannot work. `Caddyfile.duckdns` gets a
Let's Encrypt certificate through a DNS TXT record instead:
1. duckdns.org: create the subdomain and set its IP to the server's public IP (not your home IP).
2. `.env`: `DOMAIN=<name>.duckdns.org`, `CADDYFILE=Caddyfile.duckdns`, `DUCKDNS_TOKEN=<token>` (chmod 600).
3. `docker compose build caddy && docker compose up -d caddy`, then open `https://<name>.duckdns.org:8443`.
Renewal is automatic. The raw IP URL then stops matching the certificate (use the name).

## Alerts and backups (`housekeeping` service)

One small container (the same `postgres:16-alpine` image as the database, scripts in `ops/cloud/housekeeping/`):
- **Daily summary of the "Biaya nyata" report** (after 02:00 UTC = 09:00 WIB): one line with the verdict (is the paper
  account's assumed slippage enough?), sent like an alert (log, plus Telegram when configured). Source: `reality-summary.txt`,
  rewritten hourly by the paper program.
- **Health pass every 5 minutes**: the paper program stopped reporting (15 min), a lane's last decision failed, the
  database is unreachable, no new Indodax candles for 3 hours (collector stopped), disk over 85%, no database backup in
  30 hours. A problem is announced when it is still there on the next pass (no noise around a deploy restart), and its
  recovery once. Alerts always go to `docker compose logs housekeeping`; they also go to **Telegram** when
  `ALERT_TELEGRAM_TOKEN` (from @BotFather) and `ALERT_TELEGRAM_CHAT_ID` are set in `.env` (then `docker compose up -d housekeeping`).
  Messages carry plain-language problem texts only, never keys or balances.
- **Daily backup** after 03:15 UTC (and at the first start if none exists): `pg_dump` of the whole database (checked
  with `pg_restore -l`) and a tarball of the paper account state files, in the `backups` volume. Keeps the newest 3
  dumps and 14 state archives. **They live on the same VPS disk**: they protect against a bad deploy or corruption,
  not against losing the VPS. Copy them elsewhere if that matters to you:
  `docker cp "$(docker compose ps -q housekeeping)":/backups/. ./backups-copy/`.
- Restore a dump: `docker compose exec -T db pg_restore -U algo -d algo_trading --clean --if-exists < db-YYYYMMDD-HHMM.dump`
  (copy it into the db container's stdin from the volume; stop the collector and paper first).

