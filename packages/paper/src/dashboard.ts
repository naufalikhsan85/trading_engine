import { renderHealth, renderHistory, renderLogSettings, renderMaker, renderMarket } from './panels.js';
import type { HealthSnapshot, MarketSnapshot } from './panels.js';
import type { MakerReport } from './maker/run.js';
import type { AckFile, ControlFile } from './control.js';
import type { PaperState, TickReport } from './state.js';

const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
const idr = (v: string | number): string => `Rp${Number(v).toLocaleString('id-ID', { maximumFractionDigits: 0 })}`;
const pct = (v: number, d = 1): string => `${(v * 100).toFixed(d)}%`;
const fmt = (ms: number, tz: string, style: 'short' | 'time' = 'short'): string =>
  new Intl.DateTimeFormat('en-GB', style === 'time' ? { timeZone: tz, timeStyle: 'short' } : { timeZone: tz, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms));
const ago = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return `${s}s ago`;
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
};
const DAY = 86_400_000;

/** Live health numbers the server passes in; absent in the static snapshot. */
export interface LiveInfo {
  control: ControlFile;
  ack: ControlFileAck;
  heartbeat: { at?: number; result?: string; error?: string; universe?: number; newestBar?: string | null } | null;
  disk: { totalBytes: number; freeBytes: number } | null;
  nonce: string;
  extras?: { market: MarketSnapshot | null; health: HealthSnapshot | null; maker: MakerReport | null; events: string[] };
}
type ControlFileAck = AckFile;

function chart(points: { v: number; t: number }[], base: number): string {
  if (points.length < 2) return '<p class="muted">The equity curve appears after the second recorded day.</p>';
  const w = 640;
  const h = 170;
  const padT = 14;
  const padB = 22;
  const vals = points.map((p) => p.v);
  const lo = Math.min(...vals, base);
  const hi = Math.max(...vals, base);
  const span = hi - lo || 1;
  const x = (i: number): number => 8 + (i / (points.length - 1)) * (w - 16);
  const y = (v: number): number => padT + (1 - (v - lo) / span) * (h - padT - padB);
  const line = points.map((p, i) => `${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
  const last = points[points.length - 1] as { v: number; t: number };
  const up = last.v >= base;
  return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Equity from ${idr(points[0]!.v)} to ${idr(last.v)}" class="chart">
<line x1="8" x2="${w - 8}" y1="${y(base).toFixed(1)}" y2="${y(base).toFixed(1)}" class="base"/>
<polygon points="8,${h - padB} ${line} ${w - 8},${h - padB}" class="area ${up ? 'up' : 'down'}"/>
<polyline points="${line}" class="line ${up ? 'up' : 'down'}"/>
<circle cx="${x(points.length - 1).toFixed(1)}" cy="${y(last.v).toFixed(1)}" r="4" class="dot ${up ? 'up' : 'down'}"/>
<text x="8" y="${h - 6}" class="ax">${esc(fmt(points[0]!.t, 'UTC').split(',')[0] ?? '')}</text>
<text x="${w - 8}" y="${h - 6}" text-anchor="end" class="ax">${esc(fmt(last.t, 'UTC').split(',')[0] ?? '')}</text>
<text x="${w - 8}" y="${padT - 3}" text-anchor="end" class="ax">${esc(idr(hi))}</text>
</svg>`;
}

function gauge(label: string, value: number, limit: number, kind: 'min' | 'max', hint: string): string {
  const ok = kind === 'min' ? value >= limit : value <= limit;
  return `<div class="gauge"><div class="gh"><span>${esc(label)}</span><b class="${ok ? 'ok' : 'bad'}">${pct(value)}</b></div>
<div class="bar" role="img" aria-label="${esc(label)} ${pct(value)}; ${esc(hint)}"><i style="width:${Math.min(100, value * 100).toFixed(1)}%" class="${ok ? 'okbg' : 'badbg'}"></i><u style="left:${(limit * 100).toFixed(0)}%"></u></div>
<div class="gl">${esc(hint)}</div></div>`;
}

const pill = (text: string, kind: 'good' | 'bad' | 'warn' | 'neutral'): string => `<span class="pill ${kind}">${esc(text)}</span>`;

/** Which paper lane a page shows: the V2 momentum account or the momentum-vote account. */
export type Lane = 'v2' | 'vote';
export const LANES: Record<Lane, { name: string; file: string; decideAt: string; maxPositions: number }> = {
  v2: { name: 'V2 momentum', file: 'paper-state.json', decideAt: '00:05', maxPositions: 3 },
  vote: { name: 'Momentum vote', file: 'vote-state.json', decideAt: '00:45', maxPositions: 10 },
};

/** The page body (what the live page refreshes in place). */
export function renderBody(st: PaperState, now: number, live?: LiveInfo, lane: Lane = 'v2'): string {
  const L = LANES[lane];
  const isVote = lane === 'vote';
  const reports = st.reports;
  const last: TickReport | undefined = reports[reports.length - 1];
  const decided = reports.filter((r) => !r.skipped);
  const lastDecision = decided[decided.length - 1];
  const events = st.ledgerEvents as { type: string; idr?: string }[];
  const capital = events.filter((e) => e.type === 'deposit').reduce((a, e) => a + Number(e.idr), 0) - events.filter((e) => e.type === 'withdrawal').reduce((a, e) => a + Number(e.idr), 0);
  const equity = last ? Number(last.equityIdr) : capital;
  const pnl = equity - capital;
  const series = reports.map((r) => ({ v: Number(r.equityIdr), t: r.at }));
  let peak = capital;
  let maxDd = 0;
  for (const p of series) {
    peak = Math.max(peak, p.v);
    maxDd = Math.max(maxDd, peak > 0 ? (peak - p.v) / peak : 0);
  }
  const curDd = peak > 0 ? Math.max(0, (peak - equity) / peak) : 0;
  const paused = live?.control.paused ?? last?.paused ?? false;
  const inMarket = (last?.positions.length ?? 0) > 0;

  // ---- status banner
  let state: 'cash' | 'in' | 'paused';
  let title: string;
  let note: string;
  if (paused) {
    state = 'paused';
    title = 'New entries paused';
    note = 'Exits and stop-losses still run. Resume to let the strategy open positions again.';
  } else if (!lastDecision) {
    state = 'cash';
    title = 'Waiting for the first decision';
    note = isVote
      ? 'The strategy decides once per UTC day, after the collector has stored the whole market (from about 00:45 UTC).'
      : 'The strategy decides once per UTC day, shortly after 00:05.';
  } else if (inMarket) {
    state = 'in';
    title = `In the market (${last?.positions.length} position${last?.positions.length === 1 ? '' : 's'})`;
    note = isVote
      ? 'Each position is held until its daily close falls 3 ATR below its highest close since entry, or for at most 60 days.'
      : `Regime ${lastDecision.regime}; the strategy holds its top-ranked pairs until the regime, rank or stop says exit.`;
  } else {
    state = 'cash';
    title = 'All cash';
    note = isVote
      ? lastDecision.tradeable
        ? 'BTC is above its 50- and 200-day averages, but no liquid pair had 3 of 6 momentum votes without a funding or volume-surge flag.'
        : 'BTC is below its 50- or 200-day average: no new entries.'
      : lastDecision.tradeable
        ? `Regime ${lastDecision.regime}, macro guard on, but nothing qualified or fit the risk limits.`
        : `Regime ${lastDecision.regime}${lastDecision.macroOk ? '' : ', BTC below its 100-day average'}: the strategy stays out of the market.`;
  }

  const nextAt = lastDecision?.asOf ? Date.parse(`${lastDecision.asOf}T${L.decideAt}:00Z`) + 2 * DAY : null;
  const warns = [...new Set(reports.slice(-3).flatMap((r) => r.warnings))];

  // ---- monitoring chips
  const hb = live?.heartbeat ?? null;
  const hbAge = hb?.at ? now - hb.at : null;
  const daemonOk = hbAge !== null && hbAge < 5 * 60_000 && hb?.result !== 'error' && hb?.result !== 'no_state';
  const chips = [
    pill('PAPER · no real orders', 'neutral'),
    last ? pill(last.reconciled ? 'ledger = exchange' : 'NOT reconciled', last.reconciled ? 'good' : 'bad') : '',
    lastDecision ? pill(isVote ? `BTC ${lastDecision.regime === 'on' ? 'above' : 'below'} 50d avg` : `regime ${lastDecision.regime}`, (isVote ? lastDecision.regime === 'on' : lastDecision.tradeable) ? 'good' : 'warn') : '',
    lastDecision ? pill(`BTC ${lastDecision.macroOk ? 'above' : 'below'} ${isVote ? 200 : 100}d avg`, lastDecision.macroOk ? 'good' : 'warn') : '',
    live ? pill(daemonOk ? 'daemon alive' : hbAge === null ? 'daemon: no heartbeat' : 'daemon stale', daemonOk ? 'good' : 'bad') : '',
  ].join('');

  // ---- positions
  const positions = last?.positions.length
    ? `<div class="scroll"><table><thead><tr><th>Pair</th><th class="n">Quantity</th><th class="n">Value</th><th class="n">Stop</th><th class="n">To stop</th></tr></thead><tbody>${last.positions
        .map((p) => {
          const px = Number(p.qty) > 0 ? Number(p.valueIdr) / Number(p.qty) : 0;
          const dist = p.stop && px > 0 ? (px - Number(p.stop)) / px : null;
          return `<tr><td><b>${esc(p.symbol)}</b></td><td class="n">${esc(p.qty)}</td><td class="n">${idr(p.valueIdr)}</td><td class="n">${p.stop ? idr(p.stop) : '-'}</td><td class="n ${dist !== null && dist < 0.03 ? 'bad' : ''}">${dist === null ? '-' : pct(dist)}</td></tr>`;
        })
        .join('')}</tbody></table></div>`
    : '<p class="muted">No open positions.</p>';

  // ---- candidates
  const vt = lastDecision?.vote;
  const fpct = (x: number | null): string => (x === null ? '-' : `${(x * 100).toFixed(3)}%`);
  const voteCands = vt?.universe.length
    ? `<div class="scroll"><table><thead><tr><th>Pair</th><th class="n">Votes</th><th class="n">Funding/day</th><th class="n">Vol surge</th><th>Status</th></tr></thead><tbody>${vt.universe
        .map((u) => {
          const tags = [
            lastDecision!.target.includes(u.symbol) ? pill('entry', 'good') : '',
            u.crowded ? pill('crowded funding', 'warn') : '',
            u.surging ? pill('volume surge', 'warn') : '',
            !u.crowded && !u.surging && !lastDecision!.target.includes(u.symbol) && u.votes >= 3 && lastDecision!.tradeable ? pill('held / full', 'neutral') : '',
          ].join('');
          return `<tr><td><b>${esc(u.symbol)}</b></td><td class="n">${esc(u.votes)}/6</td><td class="n">${esc(fpct(u.funding14d))}</td><td class="n">${u.surge === null ? '-' : esc(u.surge.toFixed(2))}</td><td>${tags || '<span class="muted">-</span>'}</td></tr>`;
        })
        .join('')}</tbody></table></div><p class="hint">The 10 most liquid IDR pairs (30-day turnover). Votes: RSI&gt;60, 20-day high, above SMA20, MACD&gt;signal, above upper Bollinger band, 12-day momentum. Entry needs 3 votes while BTC is above its 50- and 200-day averages. Skipped: top third of Binance funding (crowded longs) or of 7d/90d volume (attention spike). ${esc(vt.coverage)}</p>`
    : `<p class="muted">No candidates yet.</p>`;
  const cands = isVote
    ? voteCands
    : lastDecision?.ranked.length
    ? `<ol class="rank">${lastDecision.ranked.map((r) => `<li><b>${esc(r.symbol)}</b><span class="n">${r.rs > 0 ? '+' : ''}${esc(r.rs)}</span>${lastDecision.target.includes(r.symbol) ? pill('target', 'good') : ''}</li>`).join('')}</ol><p class="hint">Relative strength vs BTC over the lookback window. "Target" = selected after the risk filters.</p>`
    : `<p class="muted">${lastDecision?.tradeable === false ? 'No ranking while the regime is off.' : 'No candidates yet.'}</p>`;

  // ---- orders & decisions
  const orderRows = [...reports].reverse().flatMap((r) => r.actions.map((a) => ({ r, a }))).slice(0, 12);
  const orders = orderRows.length
    ? `<div class="scroll"><table><thead><tr><th>When</th><th>Pair</th><th>Action</th><th>Reason</th><th class="n">Qty</th><th>Status</th></tr></thead><tbody>${orderRows
        .map(({ r, a }) => `<tr><td>${esc(r.asOf ?? fmt(r.at, 'UTC').split(',')[0])}</td><td>${esc(a.symbol)}</td><td>${esc(a.action)}</td><td>${esc(a.reason)}</td><td class="n">${esc(a.qty ?? '-')}</td><td>${esc(a.status ?? '-')}</td></tr>`)
        .join('')}</tbody></table></div>`
    : '<p class="muted">No orders yet.</p>';
  const log = reports.length
    ? `<div class="scroll"><table><thead><tr><th>Bar</th><th>Decision</th><th class="n">Equity</th><th>Notes</th></tr></thead><tbody>${[...reports]
        .reverse()
        .slice(0, 12)
        .map((r) => {
          const dec = r.skipped ? `Skipped (${esc(r.skipped)})` : `${esc(r.regime)} · ${r.tradeable ? 'trade' : 'cash'}${r.target.length ? ` · ${esc(r.target.join(', '))}` : ''}${r.paused ? ' · paused' : ''}`;
          return `<tr><td>${esc(r.asOf ?? '-')}</td><td>${dec}</td><td class="n">${idr(r.equityIdr)}</td><td>${r.warnings.length ? `<span class="bad">${r.warnings.length} warning${r.warnings.length > 1 ? 's' : ''}</span>` : '<span class="muted">-</span>'}</td></tr>`;
        })
        .join('')}</tbody></table></div>`
    : '<p class="muted">No ticks recorded yet.</p>';

  // ---- system health (live only)
  let system = '';
  if (live) {
    const disk = live.disk;
    const used = disk ? 1 - disk.freeBytes / disk.totalBytes : null;
    const rows: [string, string, string][] = [
      ['Daemon', hbAge === null ? 'no heartbeat' : `${hb?.result ?? '-'} · ${ago(hbAge)}`, daemonOk ? 'good' : 'bad'],
      ['Last tick', last ? `${esc(last.skipped ? `skipped (${last.skipped})` : 'decided')} · ${ago(now - last.at)}` : '-', last && !last.skipped ? 'good' : 'warn'],
      ['Next decision', nextAt ? `after ${fmt(nextAt, 'Asia/Jakarta')} WIB` : '-', 'neutral'],
      ['Market data', hb?.newestBar ? `newest daily bar ${hb.newestBar} · ${hb.universe ?? '?'} pairs` : '-', hb?.newestBar ? 'good' : 'warn'],
      ['Disk', disk && used !== null ? `${pct(used, 0)} used · ${(disk.freeBytes / 1e9).toFixed(1)} GB free` : 'n/a', used !== null && used > 0.8 ? 'bad' : 'good'],
    ];
    if (hb?.error) rows.push(['Last error', hb.error.slice(0, 160), 'bad']);
    system = `<section class="card"><h2>System</h2><dl class="kv">${rows.map(([k, v, c]) => `<dt>${esc(k)}</dt><dd class="${c === 'bad' ? 'bad' : c === 'good' ? 'ok' : ''}">${esc(v)}</dd>`).join('')}</dl></section>`;
  }

  // ---- control (live only)
  let control = '';
  if (live) {
    const c = live.control;
    const a = live.ack;
    const pendTick = c.tickRequestId !== null && c.tickRequestId !== a.handledTick;
    const pendFlat = c.flattenRequestId !== null && c.flattenRequestId !== a.handledFlatten;
    control = `<section class="card control"><h2>Control <span class="tag">paper only</span></h2>
<p class="hint">These actions only affect the simulated account. Nothing here can send a real order.</p>
<div class="btns">
  ${paused ? '<button class="btn primary" data-action="resume">Resume entries</button>' : '<button class="btn" data-action="pause" data-confirm="Pause new entries? Exits and stops keep working.">Pause entries</button>'}
  <button class="btn" data-action="tick"${pendTick ? ' disabled' : ''}>${pendTick ? 'Tick requested…' : 'Run tick now'}</button>
  <button class="btn danger" data-action="flatten" data-confirm="Close ALL open paper positions at the current bids and pause new entries?"${pendFlat ? ' disabled' : ''}>${pendFlat ? 'Closing…' : 'Close all positions'}</button>
</div>
<p id="ctl-msg" class="hint" role="status" aria-live="polite">${a.last ? `Last control result: ${esc(a.last.kind)} · ${esc(a.last.result)} · ${ago(now - a.last.at)}` : ''}</p>
${c.log.length ? `<details><summary>Control history</summary><ul class="hist">${[...c.log].reverse().slice(0, 8).map((l) => `<li>${esc(l.action)} · ${esc(l.by)} · ${esc(fmt(l.at, 'Asia/Jakarta'))} WIB</li>`).join('')}</ul></details>` : ''}
</section>`;
  }

  const alloc = Number(last?.cryptoAllocation ?? 0);
  const reserve = Number(last?.reserveRatio ?? 1);

  return `
<section class="card banner ${state}" aria-label="Status"><div><b>${esc(title)}</b><span class="muted">${esc(note)}</span></div><div class="chips">${chips}</div></section>
${warns.length ? `<section class="card warn" aria-label="Warnings"><h2>Needs attention</h2><ul>${warns.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></section>` : ''}
<section class="tiles" aria-label="Key figures">
  <div class="card tile"><div class="l">Equity</div><div class="v">${idr(equity)}</div><div class="s ${pnl >= 0 ? 'up' : 'down'}">${pnl >= 0 ? '+' : ''}${idr(pnl)} · ${capital > 0 ? `${pnl >= 0 ? '+' : ''}${pct(pnl / capital, 2)}` : '-'}</div></div>
  <div class="card tile"><div class="l">Cash</div><div class="v">${idr(last?.cashIdr ?? capital)}</div><div class="s muted">deposited ${idr(capital)}</div></div>
  <div class="card tile"><div class="l">Drawdown</div><div class="v ${curDd > 0.05 ? 'down' : ''}">${pct(curDd)}</div><div class="s muted">max ${pct(maxDd)}</div></div>
  <div class="card tile"><div class="l">Positions</div><div class="v">${last?.positions.length ?? 0}</div><div class="s muted">max ${esc(L.maxPositions)} at once</div></div>
</section>
${control}
<div class="cols">
  <section class="card"><h2>Equity</h2>${chart(series, capital)}</section>
  <section class="card"><h2>Risk limits</h2>
    ${gauge('IDR reserve', reserve, 0.3, 'min', 'must stay at or above 30%')}
    ${gauge('Crypto allocation', alloc, 0.7, 'max', 'must stay at or below 70%')}
  </section>
</div>
<div class="cols">
  <section class="card"><h2>Open positions</h2>${positions}</section>
  <section class="card"><h2>Today's candidates</h2>${cands}</section>
</div>
${system}
${live?.extras ? renderMarket(live.extras.market) : ''}
${live?.extras ? renderHealth(live.extras.health, live.heartbeat, now) : ''}
<section class="card"><h2>Orders</h2>${orders}</section>
<section class="card"><h2>Daily decisions</h2>${log}</section>
${renderHistory(st, isVote ? '/export/fills.csv?lane=vote' : '/export/fills.csv')}
${live?.extras ? renderMaker(live.extras.maker) : ''}
${live?.extras ? renderLogSettings(live.extras.events, { reserve: '30%', alloc: '70%' }, { buy: '0.2111%', sell: '0.4211%' }) : ''}
<footer>${esc(L.name)} lane · decision bar ${esc(lastDecision?.asOf ?? '-')} (UTC) · page built ${esc(fmt(now, 'UTC'))} UTC / ${esc(fmt(now, 'Asia/Jakarta'))} WIB. Fee rates are unverified legacy values, so profit is indicative only.</footer>`;
}

export const CSS = `
:root{--bg:#f3f5f8;--card:#fff;--ink:#121c26;--muted:#5d6c7b;--line:#dce3ea;--accent:#0e6c79;--good:#17794a;--warn:#9a5b00;--crit:#b3261e;--good-bg:#e3f3ea;--warn-bg:#fcefd6;--crit-bg:#fbe8e6;--font:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;--mono:ui-monospace,"SF Mono",Consolas,monospace}
@media (prefers-color-scheme: dark){:root:not([data-theme="light"]){--bg:#0b1118;--card:#131c26;--ink:#e6edf3;--muted:#8fa1b2;--line:#25323f;--accent:#4cc3d1;--good:#58c98a;--warn:#e0a24a;--crit:#ff8a80;--good-bg:#12301f;--warn-bg:#35280f;--crit-bg:#3a1b19;color-scheme:dark}}
:root[data-theme="dark"]{--bg:#0b1118;--card:#131c26;--ink:#e6edf3;--muted:#8fa1b2;--line:#25323f;--accent:#4cc3d1;--good:#58c98a;--warn:#e0a24a;--crit:#ff8a80;--good-bg:#12301f;--warn-bg:#35280f;--crit-bg:#3a1b19;color-scheme:dark}
*{box-sizing:border-box}html,body{margin:0}
body{background:var(--bg);color:var(--ink);font:15px/1.5 var(--font);padding:16px}
main{max-width:1040px;margin:0 auto;display:grid;grid-template-columns:minmax(0,1fr);gap:14px}
#app{display:grid;grid-template-columns:minmax(0,1fr);gap:14px;min-width:0}
header.top{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px}
h1{font-size:19px;margin:0}h2{font-size:12px;letter-spacing:.07em;text-transform:uppercase;color:var(--muted);margin:0 0 12px;font-weight:650;display:flex;gap:8px;align-items:center}
.muted{color:var(--muted)}.hint{color:var(--muted);font-size:13px;margin:8px 0 0}.ok{color:var(--good)}.bad{color:var(--crit)}.up{color:var(--good)}.down{color:var(--crit)}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;min-width:0}
.tag{font:600 11px var(--mono);border:1px solid var(--line);border-radius:999px;padding:1px 8px;text-transform:none;letter-spacing:0}
.banner{display:flex;flex-wrap:wrap;gap:12px;justify-content:space-between;align-items:center;border-left:6px solid var(--muted)}
.banner.in{border-left-color:var(--good)}.banner.paused{border-left-color:var(--warn)}.banner b{font-size:20px;display:block}
.chips{display:flex;flex-wrap:wrap;gap:6px;min-width:0}.banner>div{min-width:0}.pill{font:500 12px var(--mono);padding:2px 10px;border-radius:999px;border:1px solid var(--line);color:var(--muted)}
.pill.good{background:var(--good-bg);color:var(--good);border-color:transparent}.pill.bad{background:var(--crit-bg);color:var(--crit);border-color:transparent}.pill.warn{background:var(--warn-bg);color:var(--warn);border-color:transparent}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px}
.tile .l{color:var(--muted);font-size:13px}.tile .v{font:600 22px var(--mono);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}.tile .s{font-size:13px}
.cols{display:grid;gap:14px;grid-template-columns:minmax(0,1fr)}@media(min-width:860px){.cols{grid-template-columns:minmax(0,1.4fr) minmax(0,1fr)}}
.gauge{margin-bottom:14px}.gauge:last-child{margin-bottom:0}.gh{display:flex;justify-content:space-between}
.bar{position:relative;height:10px;background:var(--line);border-radius:5px;margin:6px 0 2px}.bar i{display:block;height:100%;border-radius:5px}
.bar u{position:absolute;top:-4px;bottom:-4px;width:2px;background:var(--ink);text-decoration:none}.okbg{background:var(--good)}.badbg{background:var(--crit)}.gl{color:var(--muted);font-size:12px}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:14px}
th,td{padding:8px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}th{color:var(--muted);font-weight:600;font-size:12px;white-space:nowrap}
td.n,th.n,.n{text-align:right;font-family:var(--mono);font-variant-numeric:tabular-nums;white-space:nowrap}
.warn{background:var(--crit-bg);border-color:var(--crit)}.warn li{margin:2px 0}
.chart{width:100%;height:auto;display:block}.chart .base{stroke:var(--muted);stroke-dasharray:4 4;stroke-width:1}
.chart .line{fill:none;stroke-width:2}.chart .line.up{stroke:var(--good)}.chart .line.down{stroke:var(--crit)}
.chart .area.up{fill:color-mix(in srgb,var(--good) 14%,transparent)}.chart .area.down{fill:color-mix(in srgb,var(--crit) 14%,transparent)}
.chart .dot.up{fill:var(--good)}.chart .dot.down{fill:var(--crit)}.chart .ax{font:11px var(--mono);fill:var(--muted)}
.rank{list-style:none;margin:0;padding:0}.rank li{display:flex;gap:10px;align-items:center;padding:6px 0;border-bottom:1px solid var(--line)}.rank li .n{margin-left:auto}
.kv{display:grid;grid-template-columns:max-content 1fr;gap:6px 16px;margin:0}.kv dt{color:var(--muted)}.kv dd{margin:0;overflow-wrap:anywhere}
.btns{display:flex;flex-wrap:wrap;gap:8px}.btn{font:600 14px var(--font);padding:10px 16px;border-radius:9px;border:1px solid var(--line);background:var(--card);color:var(--ink);cursor:pointer;min-height:44px}
.btn:hover{border-color:var(--accent)}.btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}.btn[disabled]{opacity:.5;cursor:default}
.btn.primary{background:var(--accent);color:#04161a;border-color:transparent}.btn.danger{color:var(--crit);border-color:var(--crit)}
.hist{margin:8px 0 0;padding-left:18px;color:var(--muted);font-size:13px}details summary{cursor:pointer;color:var(--muted);font-size:13px;margin-top:10px}
dialog{border:1px solid var(--line);border-radius:12px;background:var(--card);color:var(--ink);padding:20px;max-width:380px}dialog::backdrop{background:rgba(0,0,0,.5)}
footer{color:var(--muted);font-size:12px}
.lanes{display:flex;flex-wrap:wrap;gap:6px}.lanes a{padding:6px 12px;border:1px solid var(--line);border-radius:999px;color:var(--ink);text-decoration:none;font-size:14px;min-height:36px;display:inline-flex;align-items:center}
.lanes a[aria-current="page"]{background:var(--accent);color:var(--card);border-color:transparent}
@media(max-width:520px){body{padding:10px}.banner b{font-size:18px}.tile .v{font-size:17px}}
`;

const SCRIPT = `
const app=document.getElementById('app');const dlg=document.getElementById('confirm');
async function refresh(){try{const r=await fetch('/fragment'+location.search,{credentials:'same-origin'});if(r.ok&&!dlg.open)app.innerHTML=await r.text()}catch(e){}}
async function act(action){const m=document.getElementById('ctl-msg');if(m)m.textContent='Sending…';
try{const r=await fetch('/api/control',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Paper-Control':'1'},body:JSON.stringify({action})});
const j=await r.json().catch(()=>({}));await refresh();const m2=document.getElementById('ctl-msg');if(m2)m2.textContent=r.ok?'Request sent. The daemon picks it up within about 15 seconds.':('Failed: '+(j.error||r.status))}catch(e){if(m)m.textContent='Network error'}}
app.addEventListener('click',e=>{const b=e.target.closest('button[data-action]');if(!b||b.disabled)return;const a=b.dataset.action,c=b.dataset.confirm;
if(!c){act(a);return}document.getElementById('confirm-text').textContent=c;dlg.returnValue='';dlg.dataset.action=a;dlg.showModal()});
dlg.addEventListener('close',()=>{if(dlg.returnValue==='ok')act(dlg.dataset.action)});
setInterval(refresh,30000);
`;

/** Full HTML document. `live` adds the control and system panels plus auto-refresh; without it the page is a static, script-free snapshot. */
export function renderDashboard(st: PaperState, now: number, live?: LiveInfo, lane: Lane = 'v2'): string {
  const nav = live
    ? `<nav class="lanes" aria-label="Paper lanes">${(Object.keys(LANES) as Lane[]).map((k) => `<a href="${k === 'v2' ? '/' : `/?lane=${k}`}"${k === lane ? ' aria-current="page"' : ''}>${esc(LANES[k].name)}</a>`).join('')}<a href="/charts">Charts</a></nav>`
    : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Indodax Paper Monitor</title>
<meta name="claude:search" content="Monitoring and control page for a simulated (paper) crypto trading account on Indodax in Indonesian rupiah. It shows equity, drawdown, risk limits, positions, candidates, orders and system health, and lets the operator pause entries, run a tick or close paper positions. Works on phone and desktop.">
<style>${CSS}</style>
</head>
<body>
<main>
<header class="top"><h1>Indodax Paper Monitor · ${esc(LANES[lane].name)}</h1>${nav}<span class="tag">PAPER</span></header>
<div id="app">${renderBody(st, now, live, lane)}</div>
</main>
${live ? `<dialog id="confirm"><form method="dialog"><p id="confirm-text"></p><div class="btns"><button class="btn" value="cancel">Cancel</button><button class="btn danger" value="ok">Confirm</button></div></form></dialog>
<script nonce="${esc(live.nonce)}">${SCRIPT}</script>` : ''}
</body>
</html>
`;
}
