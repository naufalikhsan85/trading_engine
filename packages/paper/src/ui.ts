/**
 * Shared look of the paper monitor: page shell, navigation, formatting helpers and the stylesheet. Everything is
 * server-rendered and works without script; the live pages add one small refresh script (nonce'd).
 *
 * Design notes: cool "paper" page with ink-blue accent; one memorable element per page (the decision trail on the
 * strategy pages); sections separated by space and hairlines instead of a card per block; Indonesian, plain words,
 * sentence case; numbers in id-ID format, times in WIB first; tables collapse into labelled rows on phones.
 */

export const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

/** Rp1.234.567 (rounded), with a leading minus for losses. */
export const idr = (v: string | number): string => {
  const n = Number(v);
  return `${n < 0 ? '-' : ''}Rp${Math.abs(Math.round(n)).toLocaleString('id-ID')}`;
};
/** Signed rupiah: +Rp1.000 / -Rp1.000. */
export const sidr = (v: number): string => `${v > 0 ? '+' : ''}${idr(v)}`;
/** 12,3% (id-ID decimal comma). */
export const pct = (v: number, d = 1): string => `${(v * 100).toLocaleString('id-ID', { minimumFractionDigits: d, maximumFractionDigits: d })}%`;
export const spct = (v: number | null, d = 1): string => (v === null ? '–' : `${v > 0 ? '+' : ''}${pct(v, d)}`);
export const num = (v: number | null, d = 0): string => (v === null ? '–' : v.toLocaleString('id-ID', { maximumFractionDigits: d }));
/** Price of a coin in IDR: few decimals for cheap coins. */
export const price = (v: number): string => (Math.abs(v) >= 100 ? idr(v) : `Rp${Number(v.toPrecision(4)).toLocaleString('id-ID', { maximumFractionDigits: 8 })}`);
export const tone = (v: number | null): string => (v === null || v === 0 ? '' : v > 0 ? 'up' : 'down');

const WIB = 'Asia/Jakarta';
/** 11 Des 2026, 14.37 WIB */
export const wib = (ms: number): string => `${new Intl.DateTimeFormat('id-ID', { timeZone: WIB, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(ms))} WIB`;
/** 11 Des 14.37 (short, WIB) */
export const wibShort = (ms: number): string => new Intl.DateTimeFormat('id-ID', { timeZone: WIB, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(ms));
/** A daily bar date ("2026-12-10") as "10 Des 2026". */
export const barDate = (iso: string | null | undefined): string => {
  if (!iso) return '–';
  const t = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(t) ? new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(t)) : iso;
};
export const ago = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return 'baru saja';
  if (s < 5400) return `${Math.round(s / 60)} menit lalu`;
  if (s < 129600) return `${Math.round(s / 3600)} jam lalu`;
  return `${Math.round(s / 86400)} hari lalu`;
};
/** "btc_idr" -> "BTC" */
export const coin = (sym: string): string => sym.replace(/_idr$/i, '').toUpperCase();

export type Tone = 'good' | 'bad' | 'warn' | 'plain';
export const badge = (text: string, t: Tone = 'plain'): string => `<span class="badge ${t}">${esc(text)}</span>`;

/**
 * Table that becomes labelled rows on phones. `cols[i].num` right-aligns numbers; the first column is the row's
 * title on phones. Cell HTML must already be escaped.
 */
export function table(cols: { label: string; num?: boolean }[], rows: string[][], empty = 'Belum ada data.'): string {
  if (rows.length === 0) return `<p class="empty">${esc(empty)}</p>`;
  const head = cols.map((c) => `<th${c.num ? ' class="num"' : ''}>${esc(c.label)}</th>`).join('');
  const body = rows
    .map((r) => `<tr>${r.map((cell, i) => `<td${i === 0 ? ' class="lead"' : ''}${cols[i]?.num ? ' class="num"' : ''} data-label="${esc(cols[i]?.label ?? '')}">${cell}</td>`).join('')}</tr>`)
    .join('');
  return `<table class="t"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

export type Page = 'v2' | 'vote' | 'vote4h' | 'dip' | 'charts' | 'reality' | 'system';
export const PAGES: { id: Page; href: string; label: string }[] = [
  { id: 'v2', href: '/', label: 'Strategi V2' },
  { id: 'vote', href: '/vote', label: 'Strategi Vote' },
  { id: 'vote4h', href: '/vote4h', label: 'Uji 4 jam' },
  { id: 'dip', href: '/dip', label: 'Beli turun' },
  { id: 'charts', href: '/charts', label: 'Grafik' },
  { id: 'reality', href: '/reality', label: 'Biaya nyata' },
  { id: 'system', href: '/system', label: 'Sistem' },
];

export function shell(o: { title: string; page: Page; body: string; nav?: boolean; nonce?: string; script?: string; extraCss?: string }): string {
  const nav =
    o.nav === false
      ? ''
      : `<nav class="tabs" aria-label="Halaman">${PAGES.map((p) => `<a href="${p.href}"${p.id === o.page ? ' aria-current="page"' : ''}>${esc(p.label).replace(/^Strategi /, '<span class="lw">Strategi </span>')}</a>`).join('')}</nav>`;
  return `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${esc(o.title)} · Paper trading Indodax</title>
<style>${CSS}${o.extraCss ?? ''}</style>
</head>
<body>
<div class="wrap">
<header class="appbar"><div class="brand">Paper trading Indodax <span class="sim">simulasi</span></div>${nav}${o.nav === false ? '' : '<form class="out" method="post" action="/logout"><button type="submit">Keluar</button></form>'}</header>
<main id="app">${o.body}</main>
</div>
${o.script && o.nonce ? `<script nonce="${esc(o.nonce)}">${o.script}</script>` : ''}
</body>
</html>
`;
}

export const CSS = `
:root{--page:#f3f5f1;--sheet:#fff;--ink:#18202e;--pencil:#5c6676;--rule:#d8ddd4;--shade:#e8ece6;--accent:#2f4bb0;--up:#17764a;--down:#b3262f;--wait:#955d00;--up-bg:#e1f0e7;--down-bg:#f8e2e2;--wait-bg:#f6ead3;
--font:"Segoe UI Variable Text","Segoe UI",system-ui,-apple-system,Roboto,"Helvetica Neue",sans-serif}
@media (prefers-color-scheme:dark){:root{--page:#12161d;--sheet:#1a2029;--ink:#e6e9ee;--pencil:#9aa4b2;--rule:#2b333e;--shade:#232a35;--accent:#9db2ff;--up:#57c78e;--down:#ff8a80;--wait:#e6a94f;--up-bg:#163326;--down-bg:#3b2023;--wait-bg:#3a2d15}}
*{box-sizing:border-box}html,body{margin:0}
body{background:var(--page);color:var(--ink);font:15px/1.55 var(--font);-webkit-text-size-adjust:100%}
a{color:var(--accent)}a:focus-visible,button:focus-visible,summary:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:4px}
.wrap{max-width:940px;margin:0 auto;padding:0 18px 48px}
.appbar{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:4px 24px;border-bottom:1px solid var(--rule);padding-top:14px}
.brand{font-weight:650;font-size:16px;padding:6px 0 12px}.sim{font-weight:500;font-size:12.5px;color:var(--wait);background:var(--wait-bg);border-radius:6px;padding:1px 7px;margin-left:6px;vertical-align:1px}
.tabs{display:flex;gap:2px;overflow-x:auto;scrollbar-width:none;margin-bottom:-1px}
.appbar .tabs{margin-left:auto}
.out{margin:0 0 9px}.out button{font:inherit;font-size:14px;color:var(--pencil);background:none;border:1px solid var(--rule);border-radius:6px;padding:3px 11px;cursor:pointer}
.out button:hover{color:var(--ink);border-color:var(--pencil)}
.tabs a{display:flex;align-items:center;min-height:44px;padding:0 12px;color:var(--pencil);text-decoration:none;font-weight:550;white-space:nowrap;border-bottom:2px solid transparent}
.tabs a:hover{color:var(--ink)}.tabs a[aria-current="page"]{color:var(--ink);border-bottom-color:var(--accent)}
main{display:block}
.hero{padding:28px 0 6px}
.state{font-size:30px;line-height:1.15;font-weight:680;letter-spacing:-.01em;margin:0}
.state.in{color:var(--up)}.state.pause,.state.warn{color:var(--wait)}.state.bad{color:var(--down)}
.why{font-size:17px;margin:8px 0 0;max-width:64ch}ul.why{padding-left:20px}ul.why li{margin:2px 0}
.meta{color:var(--pencil);font-size:14px;margin:8px 0 0;max-width:72ch}
.checks{display:flex;flex-wrap:wrap;gap:6px;margin-top:12px}
.trail{margin-top:18px}.trail ol{display:flex;gap:4px;list-style:none;margin:0;padding:0;align-items:flex-end}
.trail li{width:18px;height:26px;border-radius:4px;background:var(--shade);box-shadow:inset 0 0 0 1px var(--rule)}
.trail li.in{background:var(--up);box-shadow:none}.trail li.skip,.trail li.pause{background:var(--wait);box-shadow:none}.trail li.err{background:var(--down);box-shadow:none}
.trail li:last-child{height:34px}.trail p{margin:6px 0 0;color:var(--pencil);font-size:13px}
section{margin-top:34px}
h2{font-size:18px;line-height:1.3;font-weight:650;margin:0 0 4px}
h2+.note,h2+.lede{margin-top:0}
h3{font-size:15.5px;line-height:1.3;font-weight:650;margin:22px 0 2px}h3+.note{margin-top:0}
.lede{color:var(--pencil);font-size:14px;margin:0 0 12px;max-width:70ch}
.note{color:var(--pencil);font-size:13.5px;margin:10px 0 0;max-width:72ch}
.empty{color:var(--pencil);margin:6px 0 0}
.facts{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));margin:20px 0 0;border-top:1px solid var(--rule);border-bottom:1px solid var(--rule)}
.facts>div{padding:14px 14px 14px 0;min-width:0}.facts>div+div{border-left:1px solid var(--rule);padding-left:16px}
.facts dt{color:var(--pencil);font-size:13.5px}.facts dd{margin:2px 0 0}
.facts .v{display:block;font-size:22px;font-weight:650;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.facts .of{font-size:14px;font-weight:500;color:var(--pencil)}.facts .s{display:block;font-size:13px;color:var(--pencil);margin-top:2px}
.up{color:var(--up)}.down{color:var(--down)}.waitc{color:var(--wait)}
.badge{display:inline-block;font-size:12.5px;line-height:1.5;font-weight:600;padding:1px 8px;border-radius:6px;background:var(--shade);color:var(--pencil);white-space:nowrap}
.badge.good{background:var(--up-bg);color:var(--up)}.badge.bad{background:var(--down-bg);color:var(--down)}.badge.warn{background:var(--wait-bg);color:var(--wait)}
table.t{width:100%;border-collapse:collapse;font-size:14.5px;margin-top:8px}
table.t th{text-align:left;font-weight:600;color:var(--pencil);font-size:13px;padding:8px 12px 8px 0;border-bottom:1px solid var(--rule);white-space:nowrap}
table.t td{padding:10px 12px 10px 0;border-bottom:1px solid var(--rule);vertical-align:top}
table.t td.lead{font-weight:600}
table.t .num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.alert{margin-top:22px;border-left:4px solid var(--down);background:var(--down-bg);padding:12px 16px;border-radius:0 8px 8px 0}
.alert h2{font-size:16px;color:var(--down)}.alert ul{margin:6px 0 0;padding-left:18px}
.panel{background:var(--sheet);border:1px solid var(--rule);border-radius:10px;padding:16px 18px}
details{margin-top:12px}summary{cursor:pointer;color:var(--accent);font-weight:550;min-height:32px;display:flex;align-items:center}
.btns{display:flex;flex-wrap:wrap;gap:10px;margin-top:12px}
.btn{font:600 14.5px var(--font);padding:10px 16px;border-radius:8px;border:1px solid var(--rule);background:var(--sheet);color:var(--ink);cursor:pointer;min-height:44px}
.btn:hover{border-color:var(--accent)}.btn[disabled]{opacity:.55;cursor:default}
.btn.primary{background:var(--accent);color:var(--sheet);border-color:transparent}.btn.danger{color:var(--down);border-color:var(--down)}
.kv{display:grid;grid-template-columns:minmax(120px,max-content) 1fr;gap:8px 20px;margin:8px 0 0}.kv dt{color:var(--pencil)}.kv dd{margin:0;overflow-wrap:anywhere}
.log{list-style:none;margin:8px 0 0;padding:0}.log li{display:grid;grid-template-columns:7.5em 1fr;gap:12px;padding:7px 0;border-bottom:1px solid var(--rule);font-size:14px}.log time{color:var(--pencil);font-variant-numeric:tabular-nums}
.eq{width:100%;height:auto;display:block;margin-top:8px}.eq .base{stroke:var(--pencil);stroke-dasharray:4 4;stroke-width:1}
.eq .line{fill:none;stroke-width:2.2}.eq .line.up{stroke:var(--up)}.eq .line.down{stroke:var(--down)}
.eq .area.up{fill:color-mix(in srgb,var(--up) 12%,transparent)}.eq .area.down{fill:color-mix(in srgb,var(--down) 12%,transparent)}
.eq .dot.up{fill:var(--up)}.eq .dot.down{fill:var(--down)}.eq .ax{font:12px var(--font);fill:var(--pencil)}
dialog{border:1px solid var(--rule);border-radius:12px;background:var(--sheet);color:var(--ink);padding:20px;max-width:400px}dialog::backdrop{background:rgba(10,14,20,.5)}
footer{margin-top:40px;padding-top:14px;border-top:1px solid var(--rule);color:var(--pencil);font-size:13px;max-width:80ch}
@media (max-width:680px){
.wrap{padding:0 14px 40px}.brand{padding-bottom:4px}.out{order:1;margin:0 0 4px auto;align-self:center}.appbar .tabs{order:2}.tabs{width:100%;justify-content:space-between;gap:0}.tabs a{padding:0 4px;font-size:15px}
.state{font-size:26px}.why{font-size:16px}
.facts{grid-template-columns:1fr 1fr}.facts>div:nth-child(3){border-left:0;padding-left:0}.facts>div:nth-child(n+3){border-top:1px solid var(--rule)}
table.t thead{display:none}table.t,table.t tbody,table.t tr,table.t td{display:block}
table.t tr{padding:10px 0;border-bottom:1px solid var(--rule)}
table.t td{display:flex;justify-content:space-between;align-items:baseline;gap:14px;border:0;padding:3px 0;text-align:right}
table.t td::before{content:attr(data-label);color:var(--pencil);font-size:13px;font-weight:400;text-align:left;flex:none}
table.t td.lead{font-size:16px;text-align:left;padding-bottom:4px}table.t td.lead::before{content:none}
.log li{grid-template-columns:1fr;gap:0}
}
@media (max-width:380px){.tabs .lw{display:none}}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
`;
