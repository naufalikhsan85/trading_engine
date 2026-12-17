# @algo/paper — manual paper runs

Paper only: reads market data (DB + public Indodax depth), simulates fills, places NO real orders, holds NO keys.
Fees used are legacy values (buy 0.2111%, sell 0.4211%), UNVERIFIED — confirm before trusting paper PnL.

Run from the repo root, one decision per UTC day (after the daily candle closes, i.e. after 00:05 UTC):

```powershell
npm run paper -w @algo/paper -- init --capital=10000000 --state=E:\amm_project\paper_data\paper-state.json
npm run paper -w @algo/paper -- tick --dry --state=E:\amm_project\paper_data\paper-state.json --env=E:\amm_project\packages\data-collector\.env --db-host=192.168.229.171
npm run paper -w @algo/paper -- tick --state=E:\amm_project\paper_data\paper-state.json --env=E:\amm_project\packages\data-collector\.env --db-host=192.168.229.171
npm run paper -w @algo/paper -- report --state=E:\amm_project\paper_data\paper-state.json
```

- `init` once. `tick --dry` previews without saving; `tick` saves. A second `tick` for the same bar does nothing.
- Needs the trading_engine VM running (DB `algo-pg`). The state file is the whole account: back it up, never edit it.
- Read the warnings in the tick output: stale data, missing books or a failed reconcile block new buys by design.
