import type { PaperState, TickReport } from './state.js';

const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
const idr = (v: string | number): string => `Rp${Number(v).toLocaleString('id-ID', { maximumFractionDigits: 0 })}`;
const pct = (v: string | number, d = 1): string => `${(Number(v) * 100).toFixed(d)}%`;
const fmtTime = (ms: number, tz: string): string =>
  new Intl.DateTimeFormat('en-GB', { timeZone: tz, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms));

function sparkline(points: number[]): string {
  if (points.length < 2) return '<p class="muted">Equity curve appears after the second daily decision.</p>';
  const w = 560;
  const h = 120;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const xy = points.map((v, i) => [(i / (points.length - 1)) * (w - 16) + 8, h - 12 - ((v - min) / span) * (h - 28)] as const);
  const line = xy.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const last = xy[xy.length - 1] as readonly [number, number];
  return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Equity over time, from ${idr(points[0] as number)} to ${idr(points[points.length - 1] as number)}" class="spark">
<polyline points="8,${h - 4} ${line} ${w - 8},${h - 4}" class="area"/><polyline points="${line}" class="line"/><circle cx="${last[0]}" cy="${last[1]}" r="4" class="dot"/></svg>
<div class="range"><span>${idr(min)}</span><span>${idr(max)}</span></div>`;
}

function gauge(label: string, value: number, limit: number, kind: 'min' | 'max'): string {
  const ok = kind === 'min' ? value >= limit : value <= limit;
  return `<div class="gauge"><div class="gh"><span>${esc(label)}</span><b class="${ok ? 'ok' : 'bad'}">${pct(value)}</b></div>
<div class="bar" role="img" aria-label="${esc(label)} ${pct(value)}, limit ${kind === 'min' ? 'at least' : 'at most'} ${pct(limit, 0)}"><i style="width:${Math.min(100, value * 100).toFixed(1)}%" class="${ok ? 'okbg' : 'badbg'}"></i><u style="left:${(limit * 100).toFixed(0)}%"></u></div>
<div class="gl">${kind === 'min' ? 'minimum' : 'maximum'} ${pct(limit, 0)}</div></div>`;
}

/** Static, self-contained HTML snapshot of the paper account (no scripts, no network). */
export function renderDashboard(st: PaperState, nowMs: number): string {
  const reports = st.reports;
  const last: TickReport | undefined = reports[reports.length - 1];
  const decided = reports.filter((r) => !r.skipped);
  const deposits = (st.ledgerEvents as { type: string; idr?: string }[]).filter((e) => e.type === 'deposit').reduce((a, e) => a + Number(e.idr), 0);
  const withdrawals = (st.ledgerEvents as { type: string; idr?: string }[]).filter((e) => e.type === 'withdrawal').reduce((a, e) => a + Number(e.idr), 0);
  const capital = deposits - withdrawals;
  const equity = last ? Number(last.equityIdr) : capital;
  const pnl = equity - capital;
  const lastDecision = decided[decided.length - 1];
  const invested = last?.positions.length ? 'In the market' : 'All cash';
  const statusNote = !lastDecision
    ? 'No decision yet.'
    : lastDecision.tradeable
      ? `Regime ${lastDecision.regime}, macro guard on: the strategy may hold up to its top picks.`
      : `Regime ${lastDecision.regime}${lastDecision.macroOk ? '' : ', BTC below its 100-day average'}: the strategy stays in cash.`;
  const nextAt = lastDecision?.asOf ? Date.parse(`${lastDecision.asOf}T00:05:00Z`) + 2 * 86_400_000 : null;
  const warns = [...new Set(reports.slice(-3).flatMap((r) => r.warnings))];
  const rows = [...reports].reverse().slice(0, 14);
  const curve = decided.map((r) => Number(r.equityIdr));

  const pos = last?.positions.length
    ? `<div class="scroll"><table><thead><tr><th>Pair</th><th class="n">Quantity</th><th class="n">Value</th><th class="n">Stop</th></tr></thead><tbody>${last.positions
        .map((p) => `<tr><td>${esc(p.symbol)}</td><td class="n">${esc(p.qty)}</td><td class="n">${idr(p.valueIdr)}</td><td class="n">${p.stop ? idr(p.stop) : '-'}</td></tr>`)
        .join('')}</tbody></table></div>`
    : '<p class="muted">No open positions.</p>';

  const log = rows.length
    ? `<div class="scroll"><table><thead><tr><th>Bar</th><th>Decision</th><th class="n">Equity</th><th>Orders</th></tr></thead><tbody>${rows
        .map((r) => {
          const dec = r.skipped ? `Skipped (${esc(r.skipped)})` : `${esc(r.regime)} · ${r.tradeable ? 'trade' : 'cash'}${r.target.length ? ` · ${esc(r.target.join(', '))}` : ''}`;
          const acts = r.actions.length ? r.actions.map((a) => `${esc(a.action)} ${esc(a.symbol)} (${esc(a.reason)})`).join('; ') : '-';
          return `<tr><td>${esc(r.asOf ?? '-')}</td><td>${dec}</td><td class="n">${idr(r.equityIdr)}</td><td>${acts}</td></tr>`;
        })
        .join('')}</tbody></table></div>`
    : '<p class="muted">No ticks recorded yet.</p>';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Indodax Paper Monitor</title>
<meta name="claude:search" content="A read-only status page for a simulated (paper) crypto trading account on Indodax, in Indonesian rupiah. It shows equity, cash reserve, crypto allocation, market regime, open positions and a log of daily decisions. Looks like a compact trading operations dashboard that works on phone and desktop. Also called paper trading monitor or portfolio status board.">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans:wght@400;500;600&display=swap">
<style>
:root{
  /* layout: one status banner, key tiles, limit gauges, then holdings and decision log; single column on phones, two columns from 860px */
  --bg:#f4f6f8; --card:#ffffff; --ink:#14202b; --muted:#5b6b7a; --line:#dbe2e8; --accent:#0f6f7c;
  --good:#1a7f4b; --warn:#a15c00; --crit:#b3261e; --good-bg:#e4f4ea; --crit-bg:#fbe9e7;
  --font:'IBM Plex Sans',system-ui,-apple-system,'Segoe UI',sans-serif; --mono:'IBM Plex Mono',ui-monospace,Consolas,monospace;
}
@media (prefers-color-scheme: dark){:root:not([data-theme="light"]){--bg:#0e151b;--card:#16202a;--ink:#e6edf3;--muted:#93a4b3;--line:#273441;--accent:#4cc3d1;--good:#58c98a;--warn:#e0a24a;--crit:#ff8a80;--good-bg:#12301f;--crit-bg:#3a1b19;color-scheme:dark}}
:root[data-theme="dark"]{--bg:#0e151b;--card:#16202a;--ink:#e6edf3;--muted:#93a4b3;--line:#273441;--accent:#4cc3d1;--good:#58c98a;--warn:#e0a24a;--crit:#ff8a80;--good-bg:#12301f;--crit-bg:#3a1b19;color-scheme:dark}
*{box-sizing:border-box}
html,body{margin:0}
body{background:var(--bg);color:var(--ink);font:16px/1.5 var(--font);padding:16px}
main{max-width:980px;margin:0 auto;display:grid;gap:16px}
header{display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;align-items:baseline}
h1{font-size:20px;margin:0;text-wrap:balance}
h2{font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin:0 0 12px;font-weight:600}
.muted{color:var(--muted);margin:0}
.badge{font:500 12px var(--mono);border:1px solid var(--line);border-radius:999px;padding:2px 10px;color:var(--muted)}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px;min-width:0}
.banner{display:flex;gap:12px;align-items:center;border-left:6px solid var(--accent)}
.banner.cash{border-left-color:var(--muted)} .banner.in{border-left-color:var(--good)}
.banner b{font-size:22px;display:block}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}
.tile .v{font:500 22px var(--mono);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.tile .l{color:var(--muted);font-size:13px}
.up{color:var(--good)} .down{color:var(--crit)}
.cols{display:grid;gap:16px}
@media(min-width:860px){.cols{grid-template-columns:1fr 1fr}}
.gauge{margin-bottom:14px}.gauge:last-child{margin-bottom:0}
.gh{display:flex;justify-content:space-between}
.bar{position:relative;height:10px;background:var(--line);border-radius:5px;margin:6px 0 2px}
.bar i{display:block;height:100%;border-radius:5px}
.bar u{position:absolute;top:-4px;bottom:-4px;width:2px;background:var(--ink);text-decoration:none}
.okbg{background:var(--good)}.badbg{background:var(--crit)}.ok{color:var(--good)}.bad{color:var(--crit)}
.gl{color:var(--muted);font-size:12px}
.pill{display:inline-block;font:500 12px var(--mono);padding:2px 10px;border-radius:999px;margin:0 6px 6px 0}
.pill.good{background:var(--good-bg);color:var(--good)}.pill.bad{background:var(--crit-bg);color:var(--crit)}
.scroll{overflow-x:auto}
table{border-collapse:collapse;width:100%;font-size:14px}
th,td{padding:8px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{color:var(--muted);font-weight:600;font-size:12px;white-space:nowrap}
td.n,th.n{text-align:right;font-family:var(--mono);font-variant-numeric:tabular-nums;white-space:nowrap}
.warn{background:var(--crit-bg);border-color:var(--crit)} .warn li{margin:2px 0}
.spark{width:100%;height:auto;display:block}.spark .area{fill:color-mix(in srgb,var(--accent) 14%,transparent);stroke:none}
.spark .line{fill:none;stroke:var(--accent);stroke-width:2}.spark .dot{fill:var(--accent)}
.range{display:flex;justify-content:space-between;font:12px var(--mono);color:var(--muted)}
footer{color:var(--muted);font-size:12px}
</style>
</head>
<body>
<main>
<header><h1>Indodax Paper Monitor</h1><span class="badge">PAPER · simulated, no real orders</span></header>

<section class="card banner ${last?.positions.length ? 'in' : 'cash'}" aria-label="Status">
  <div><b>${invested}</b><span class="muted">${esc(statusNote)}</span></div>
</section>

${warns.length ? `<section class="card warn" aria-label="Warnings"><h2>Needs attention</h2><ul>${warns.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></section>` : ''}

<section class="tiles" aria-label="Key figures">
  <div class="card tile"><div class="l">Equity (net liquidation)</div><div class="v">${idr(equity)}</div></div>
  <div class="card tile"><div class="l">Profit / loss vs deposits</div><div class="v ${pnl >= 0 ? 'up' : 'down'}">${pnl >= 0 ? '+' : ''}${idr(pnl)}</div></div>
  <div class="card tile"><div class="l">Cash</div><div class="v">${idr(last?.cashIdr ?? capital)}</div></div>
  <div class="card tile"><div class="l">Deposited</div><div class="v">${idr(capital)}</div></div>
</section>

<div class="cols">
  <section class="card"><h2>Risk limits</h2>
    ${gauge('IDR reserve', Number(last?.reserveRatio ?? 1), 0.3, 'min')}
    ${gauge('Crypto allocation', Number(last?.cryptoAllocation ?? 0), 0.7, 'max')}
    <div style="margin-top:12px">
      <span class="pill ${last?.reconciled ? 'good' : 'bad'}">${last?.reconciled ? 'ledger = exchange' : 'NOT reconciled'}</span>
      ${lastDecision ? `<span class="pill ${lastDecision.tradeable ? 'good' : 'bad'}">regime ${esc(lastDecision.regime)}</span><span class="pill ${lastDecision.macroOk ? 'good' : 'bad'}">BTC ${lastDecision.macroOk ? 'above' : 'below'} 100d avg</span>` : ''}
    </div>
  </section>
  <section class="card"><h2>Equity</h2>${sparkline(curve)}</section>
</div>

<section class="card"><h2>Open positions</h2>${pos}</section>
<section class="card"><h2>Daily decisions</h2>${log}</section>

<footer>
  Decision bar ${esc(lastDecision?.asOf ?? '-')} (UTC). Updated ${esc(fmtTime(nowMs, 'UTC'))} UTC · ${esc(fmtTime(nowMs, 'Asia/Jakarta'))} WIB.
  ${nextAt ? `Next decision after ${esc(fmtTime(nextAt, 'Asia/Jakarta'))} WIB.` : ''}
  Fee rates are unverified legacy values, so paper profit is indicative only. This page is a snapshot; it changes only when a new one is published.
</footer>
</main>
</body>
</html>
`;
}
