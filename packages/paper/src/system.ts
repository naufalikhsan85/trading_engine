import { LANES, SKIP, withLive, type LiveInfo } from './dashboard.js';
import { healthSplit, renderHealth, renderLog, renderMaker, renderSettings } from './panels.js';
import type { PaperState } from './state.js';
import { ago, barDate, esc, pct, shell } from './ui.js';

const DAY = 86_400_000;

interface Problem {
  level: 'bad' | 'warn';
  text: string;
}

/** Everything that would make the operator look closer, worst first. */
export function systemProblems(now: number, live: LiveInfo, v2: PaperState | null, vote: PaperState | null): Problem[] {
  const out: Problem[] = [];
  const hb = live.heartbeat;
  const age = hb?.at ? now - hb.at : null;
  if (age === null) out.push({ level: 'bad', text: 'Program paper belum pernah melapor.' });
  else if (age > 5 * 60_000) out.push({ level: 'bad', text: `Program paper tidak melapor sejak ${ago(age)}.` });
  if (hb?.result === 'error') out.push({ level: 'bad', text: `Keputusan Strategi V2 terakhir gagal${hb.error ? `: ${hb.error.slice(0, 140)}` : '.'}` });
  if (hb?.vote?.result === 'error') out.push({ level: 'bad', text: `Keputusan Strategi Vote terakhir gagal${hb.vote.error ? `: ${hb.vote.error.slice(0, 140)}` : '.'}` });
  for (const [name, st] of [
    [LANES.v2.name, v2],
    [LANES.vote.name, vote],
  ] as const) {
    const last = st?.lastAsOf ?? null;
    // The bar of day D is decided early on D+1 (UTC); older than two days means a day was missed.
    if (last !== null && now - last > 2 * DAY + 3 * 3_600_000) out.push({ level: 'warn', text: `${name} belum memutuskan sejak penutupan ${barDate(new Date(last).toISOString().slice(0, 10))}.` });
    const r = st?.reports[st.reports.length - 1];
    if (r && !r.reconciled) out.push({ level: 'bad', text: `${name}: catatan saldo tidak cocok dengan bursa simulasi.` });
  }
  const h = live.extras?.health;
  if (h) {
    const { live: lv, stale } = healthSplit(h);
    if (lv.length === 0) out.push({ level: 'bad', text: 'Tidak ada koin yang mendapat harga baru dalam 6 jam terakhir.' });
    else if (stale.length > 0) out.push({ level: 'warn', text: `Data ${stale.length} koin yang dipantau langsung terlambat.` });
  }
  const d = live.disk;
  if (d && 1 - d.freeBytes / d.totalBytes > 0.8) out.push({ level: 'bad', text: `Disk hampir penuh: ${pct(1 - d.freeBytes / d.totalBytes, 0)} terpakai.` });
  return out.sort((a, b) => (a.level === b.level ? 0 : a.level === 'bad' ? -1 : 1));
}

const RESULT: Record<string, string> = { ok: 'selesai', error: 'gagal', starting: 'baru mulai', ...SKIP };

export function renderSystemBody(now: number, live: LiveInfo, v2: PaperState | null, vote: PaperState | null): string {
  const probs = systemProblems(now, live, v2, vote);
  const worst = probs[0]?.level ?? null;
  const title = worst === null ? 'Semua berjalan normal' : worst === 'bad' ? 'Ada masalah' : 'Perlu dicek';
  const cls = worst === null ? 'in' : worst === 'bad' ? 'bad' : 'warn';
  const hb = live.heartbeat;
  const age = hb?.at ? now - hb.at : null;
  const lane = (st: PaperState | null, result: string | undefined): string => {
    const last = st?.lastAsOf ?? null;
    const r = st?.reports[st.reports.length - 1];
    const sub = result === 'error' ? 'keputusan terakhir gagal' : r ? (r.skipped ? `dilewati: ${RESULT[r.skipped] ?? r.skipped}` : `diputuskan ${ago(now - r.at)}`) : 'belum ada keputusan';
    return `<span class="v">${last === null ? '–' : esc(barDate(new Date(last).toISOString().slice(0, 10)))}</span><span class="s">penutupan terakhir, ${esc(sub)}</span>`;
  };
  const d = live.disk;
  const facts = `<dl class="facts">
<div><dt>Program paper</dt><dd><span class="v">${age === null ? '–' : age < 5 * 60_000 ? 'Aktif' : 'Diam'}</span><span class="s">${age === null ? 'belum melapor' : `melapor ${ago(age)}`}</span></dd></div>
<div><dt>Strategi V2</dt><dd>${lane(v2, hb?.result)}</dd></div>
<div><dt>Strategi Vote</dt><dd>${lane(vote, hb?.vote?.result)}</dd></div>
<div><dt>Disk server</dt><dd><span class="v">${d ? pct(1 - d.freeBytes / d.totalBytes, 0) : '–'}</span><span class="s">${d ? `terpakai, ${(d.freeBytes / 1e9).toLocaleString('id-ID', { maximumFractionDigits: 1 })} GB bebas` : 'tidak terbaca'}</span></dd></div>
</dl>`;
  const x = live.extras;
  return `
<section class="hero" aria-label="Status sistem">
<p class="state ${cls}">${esc(title)}</p>
${probs.length ? `<ul class="why">${probs.map((p) => `<li class="${p.level === 'bad' ? 'down' : 'waitc'}">${esc(p.text)}</li>`).join('')}</ul>` : '<p class="why">Program paper melapor rutin, kedua strategi memutuskan tepat waktu, dan data pasar mengalir.</p>'}
</section>
${facts}
${x ? renderHealth(x.health, hb, now) : ''}
${x ? renderLog(x.events) : ''}
${x ? renderMaker(x.maker) : ''}
${renderSettings({ reserve: '30%', alloc: '70%' }, { buy: '0,2111%', sell: '0,4211%' })}
<footer>Halaman dibuat ${esc(new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(now)))} WIB dan diperbarui otomatis tiap 30 detik.</footer>`;
}

export function renderSystemPage(now: number, live: LiveInfo, v2: PaperState | null, vote: PaperState | null): string {
  return withLive(shell({ title: 'Sistem', page: 'system', body: renderSystemBody(now, live, v2, vote) }), live.nonce, 'system');
}
