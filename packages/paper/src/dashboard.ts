import { renderHistory, renderMarket } from './panels.js';
import type { HealthSnapshot, MarketSnapshot } from './panels.js';
import type { LiveSnapshot } from './live.js';
import type { MakerReport } from './maker/run.js';
import type { AckFile, ControlFile } from './control.js';
import type { PaperState, TickReport } from './state.js';
import { ago, badge, barDate, coin, esc, idr, pct, sidr, shell, table, tone, wib } from './ui.js';

export { CSS } from './ui.js';

const DAY = 86_400_000;

/** Live numbers the server passes in; absent in the static snapshot (which then has no controls and no script). */
export interface LiveInfo {
  control: ControlFile;
  ack: AckFile;
  heartbeat: {
    at?: number;
    result?: string;
    error?: string;
    universe?: number;
    newestBar?: string | null;
    vote?: { result?: string; error?: string; lastAsOf?: number | null };
    live?: { mode: 'shadow' | 'off'; ok?: boolean | null; at?: number | null; error?: string | null };
  } | null;
  disk: { totalBytes: number; freeBytes: number } | null;
  nonce: string;
  extras?: { market: MarketSnapshot | null; health: HealthSnapshot | null; maker: MakerReport | null; events: string[]; account?: LiveSnapshot | null };
}

/** Which paper account a page shows: the V2 momentum account or the momentum-vote account. */
export type Lane = 'v2' | 'vote' | 'vote4h' | 'dip';
export const LANES: Record<Lane, { name: string; about: string; file: string; decideAt: string; maxPositions: number; csv: string }> = {
  v2: {
    name: 'Strategi V2',
    about: 'Rotasi momentum: memegang paling banyak 3 koin terkuat dari 10 koin paling likuid, hanya saat tren BTC naik.',
    file: 'paper-state.json',
    decideAt: '00:05',
    maxPositions: 3,
    csv: '/export/fills.csv',
  },
  vote: {
    name: 'Strategi Vote',
    about: 'Voting momentum: membeli koin likuid dengan minimal 3 dari 6 sinyal momentum, hanya saat BTC di atas rata-rata 50 dan 200 hari.',
    file: 'vote-state.json',
    decideAt: '00:45',
    maxPositions: 10,
    csv: '/export/fills.csv?lane=vote',
  },
  dip: {
    name: 'Beli turun',
    about: 'Eksperimen paper: strategi Vote yang sama, tetapi hanya membeli koin yang sudah turun minimal 5% dari harga tertinggi 60 hari (tidak mengejar koin yang sudah naik jauh). Akun simulasi sendiri, dibandingkan dengan Strategi Vote.',
    file: 'dip-state.json',
    decideAt: '00:55',
    maxPositions: 10,
    csv: '/export/fills.csv?lane=dip',
  },
  vote4h: {
    name: 'Uji 4 jam',
    about: 'Eksperimen paper: strategi Vote yang sama, tetapi memutuskan tiap 4 jam memakai candle 24 jam bergulir. Berjalan di akun simulasi sendiri untuk dibandingkan dengan Strategi Vote harian.',
    file: 'vote4h-state.json',
    decideAt: '00:20',
    maxPositions: 10,
    csv: '/export/fills.csv?lane=vote4h',
  },
};

const REGIME: Record<string, string> = { BULL: 'naik', BEAR: 'turun', SIDEWAYS: 'mendatar', on: 'naik', off: 'turun' };
const regimeWord = (r: string | null | undefined): string => (r ? (REGIME[r] ?? r.toLowerCase()) : '–');

/** Why a daily decision was skipped, in plain words. */
export const SKIP: Record<string, string> = {
  no_benchmark_data: 'data BTC hari itu belum ada, dicoba lagi tiap 30 menit',
  stale_bars: 'data harian belum yang terbaru',
  already_ran_for_bar: 'hari ini sudah diputuskan',
  wide_data_incomplete: 'data seluruh pasar belum lengkap',
  partial_data_exits_only: 'data pasar belum lengkap, hanya penjualan yang dijalankan',
};
const skipText = (s: string): string => SKIP[s] ?? s;

function equityChart(points: { v: number; t: number }[], base: number): string {
  if (points.length < 2) return '<p class="empty">Grafik muncul setelah hari kedua tercatat.</p>';
  const w = 880;
  const h = 200;
  const padT = 16;
  const padB = 26;
  const vals = points.map((p) => p.v);
  const lo = Math.min(...vals, base);
  const hi = Math.max(...vals, base);
  const span = hi - lo || Math.max(1, hi * 0.001);
  const x = (i: number): number => 8 + (i / (points.length - 1)) * (w - 16);
  const y = (v: number): number => padT + (1 - (v - lo) / span) * (h - padT - padB);
  const line = points.map((p, i) => `${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
  const last = points[points.length - 1]!;
  const up = last.v >= base;
  const d = (t: number): string => new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short' }).format(new Date(t));
  return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Nilai akun dari ${idr(points[0]!.v)} menjadi ${idr(last.v)}" class="eq">
<line x1="8" x2="${w - 8}" y1="${y(base).toFixed(1)}" y2="${y(base).toFixed(1)}" class="base"/>
<polygon points="8,${h - padB} ${line} ${w - 8},${h - padB}" class="area ${up ? 'up' : 'down'}"/>
<polyline points="${line}" class="line ${up ? 'up' : 'down'}"/>
<circle cx="${x(points.length - 1).toFixed(1)}" cy="${y(last.v).toFixed(1)}" r="4.5" class="dot ${up ? 'up' : 'down'}"/>
<text x="8" y="${h - 6}" class="ax">${esc(d(points[0]!.t))}</text>
<text x="${w - 8}" y="${h - 6}" text-anchor="end" class="ax">${esc(d(last.t))}</text>
<text x="${w - 8}" y="${padT - 4}" text-anchor="end" class="ax">${esc(idr(hi))}</text>
</svg>`;
}

/** The last daily decisions as a strip of blocks (oldest left): cash, in the market, skipped/paused. */
function decisionTrail(reports: TickReport[]): string {
  const last = meaningful(reports).slice(-14);
  if (last.length === 0) return '';
  const items = last
    .map((r) => {
      const k = r.skipped ? 'skip' : r.paused ? 'pause' : r.positions.length > 0 ? 'in' : 'cash';
      const what = r.skipped ? `dilewati: ${skipText(r.skipped)}` : `${r.positions.length > 0 ? `di pasar, ${r.positions.length} posisi` : 'tunai'}${r.paused ? ', pembelian dijeda' : ''}`;
      const label = `${when(r)}: ${what}, nilai akun ${idr(r.equityIdr)}`;
      return `<li class="${k}" title="${esc(label)}" aria-label="${esc(label)}"></li>`;
    })
    .join('');
  return `<div class="trail"><ol>${items}</ol><p>Jejak ${last.length} keputusan harian terakhir, terbaru di kanan. Hijau: memegang koin. Abu-abu: tunai. Kuning: dilewati atau dijeda.</p></div>`;
}

/** Decided days, plus the newest report when it was a skip (older skips were retried and are noise here). */
const meaningful = (reports: TickReport[]): TickReport[] => reports.filter((r, i) => !r.skipped || i === reports.length - 1);
const when = (r: TickReport): string => (r.asOf ? barDate(r.asOf) : wib(r.at).replace(/, .*/, ''));

const WARN: [RegExp, (m: RegExpMatchArray) => string][] = [
  [/^no order book for (\S+)$/, (m) => `Buku order ${coin(m[1]!)} tidak terbaca.`],
  [/^(post-trade )?reconcile: (.*)$/, (m) => `Catatan saldo tidak cocok dengan bursa simulasi${m[1] ? ' setelah transaksi' : ''}: ${m[2]}`],
  [/^day-start equity taken with degraded valuation: (.*)$/, (m) => `Nilai awal hari dihitung dengan harga yang tidak lengkap (${m[1]}).`],
  [/^exit (\S+) \((\w+)\) postponed: no fresh book$/, (m) => `Penjualan ${coin(m[1]!)} ditunda: buku order tidak terbaru.`],
  [/^exit (\S+) \((\w+)\) impossible: .*$/, (m) => `${coin(m[1]!)} tidak bisa dijual: nilainya di bawah minimum bursa.`],
  [/^entries blocked: ledger\/exchange not reconciled$/, () => 'Pembelian diblokir karena catatan saldo tidak cocok.'],
  [/^skip (\S+): no fresh book$/, (m) => `${coin(m[1]!)} dilewati: buku order tidak terbaru.`],
  [/^skip (\S+): no exchange metadata$/, (m) => `${coin(m[1]!)} dilewati: aturan pasar bursa tidak ada.`],
  [/^skip (\S+): no signal$/, (m) => `${coin(m[1]!)} dilewati: tidak ada sinyal.`],
  [/^(\S+): no entry record, trailing stop starts from today$/, (m) => `${coin(m[1]!)}: catatan pembelian tidak ada, batas jual dihitung mulai hari ini.`],
  [/^(\S+): no usable bars, exit rule cannot be evaluated$/, (m) => `${coin(m[1]!)}: tidak ada candle yang bisa dipakai, aturan jual tidak bisa dicek.`],
  [/^funding\/volume filters inactive for (\d+) of the liquid pairs \(no Binance data\)$/, (m) => `Filter funding dan volume tidak berlaku untuk ${m[1]} koin likuid karena tidak ada data Binance.`],
  [/^data incomplete after (\d+):00 UTC \(.*\): entries halted, exits still run$/, (m) => `Data seluruh pasar belum lengkap sampai pukul ${m[1]}.00 UTC: pembelian ditahan, penjualan tetap berjalan.`],
  [/^flatten (\S+) postponed: no fresh book$/, (m) => `Penutupan ${coin(m[1]!)} ditunda: buku order tidak terbaru.`],
  [/^flatten (\S+) impossible: .*$/, (m) => `${coin(m[1]!)} tidak bisa ditutup: nilainya di bawah minimum bursa.`],
];
/** A strategy warning in plain Indonesian (unknown ones are shown as they are). */
export function warningText(w: string): string {
  for (const [re, f] of WARN) {
    const m = w.match(re);
    if (m) return f(m);
  }
  return w;
}

const ACTION: Record<string, string> = { buy: 'Beli', sell: 'Jual', buy_rejected: 'Beli ditolak', buy_skipped: 'Beli dilewati' };

/** The page body (what the live page refreshes in place). */
export function renderBody(st: PaperState, now: number, live?: LiveInfo, lane: Lane = 'v2'): string {
  const L = LANES[lane];
  const isVote = lane === 'vote' || lane === 'vote4h' || lane === 'dip';
  const is4h = lane === 'vote4h';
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
  const nPos = last?.positions.length ?? 0;

  // ---- status
  let cls: 'cash' | 'in' | 'pause';
  let title: string;
  let why: string;
  if (paused) {
    cls = 'pause';
    title = 'Pembelian dijeda';
    why = 'Operator menghentikan pembelian baru. Penjualan dan stop tetap berjalan. Tekan "Lanjutkan pembelian" di bawah untuk mengaktifkan lagi.';
  } else if (!lastDecision) {
    cls = 'cash';
    title = 'Menunggu keputusan pertama';
    why = is4h ? 'Strategi memutuskan tiap 4 jam, sekitar 20 menit setelah candle 4 jam tutup.' : isVote ? 'Strategi memutuskan sekali sehari setelah data seluruh pasar tersimpan, mulai sekitar 07.45 WIB.' : 'Strategi memutuskan sekali sehari, sekitar 07.05 WIB.';
  } else if (nPos > 0) {
    cls = 'in';
    title = `Di pasar, ${nPos} posisi`;
    why = isVote
      ? 'Setiap koin dijual bila harga penutupan harian turun 3×ATR di bawah penutupan tertinggi sejak dibeli, atau setelah 60 hari.'
      : `Tren BTC ${regimeWord(lastDecision.regime)}. Koin dipegang sampai tren, peringkat, atau stop menyuruh keluar.`;
  } else {
    cls = 'cash';
    title = 'Semua tunai';
    why = isVote
      ? lastDecision.tradeable
        ? 'BTC di atas rata-rata 50 dan 200 hari, tapi tidak ada koin likuid dengan minimal 3 dari 6 sinyal yang lolos filter funding dan volume.'
        : 'BTC di bawah rata-rata 50 atau 200 harinya, jadi strategi tidak membeli. Modal tetap tunai sampai tren BTC naik.'
      : lastDecision.tradeable
        ? 'Tren BTC naik, tapi tidak ada koin yang memenuhi syarat atau muat dalam batas risiko.'
        : `Tren BTC ${regimeWord(lastDecision.regime)}${lastDecision.macroOk ? '' : ' dan BTC di bawah rata-rata 100 harinya'}, jadi strategi tidak masuk pasar.`;
  }
  const nextAt = lastDecision?.asOf && !is4h ? Date.parse(`${lastDecision.asOf}T${L.decideAt}:00Z`) + 2 * DAY : null;
  const meta = is4h
    ? 'Keputusan diambil tiap 4 jam memakai candle 24 jam bergulir, jadi tanggal keputusan tidak ditampilkan.'
    : lastDecision
    ? `Keputusan terakhir memakai harga penutupan ${barDate(lastDecision.asOf)}.${nextAt ? ` Keputusan berikutnya sekitar ${wib(nextAt)}.` : ''}`
    : '';

  // ---- quick checks (live)
  const hb = live?.heartbeat ?? null;
  const hbAge = hb?.at ? now - hb.at : null;
  const daemonOk = hbAge !== null && hbAge < 5 * 60_000 && hb?.result !== 'error' && hb?.result !== 'no_state';
  const checks = [
    live ? badge(daemonOk ? `Program aktif, ${ago(hbAge ?? 0)}` : hbAge === null ? 'Program belum melapor' : `Program diam sejak ${ago(hbAge)}`, daemonOk ? 'good' : 'bad') : '',
    last ? badge(last.reconciled ? 'Catatan saldo cocok' : 'Catatan saldo TIDAK cocok', last.reconciled ? 'good' : 'bad') : '',
    lastDecision ? badge(isVote ? `BTC ${lastDecision.macroOk ? 'di atas' : 'di bawah'} rata-rata 200 hari` : `BTC ${lastDecision.macroOk ? 'di atas' : 'di bawah'} rata-rata 100 hari`, lastDecision.macroOk ? 'good' : 'warn') : '',
    isVote && lastDecision ? badge(`BTC ${lastDecision.regime === 'on' ? 'di atas' : 'di bawah'} rata-rata 50 hari`, lastDecision.regime === 'on' ? 'good' : 'warn') : '',
  ].join('');

  // Only the latest report: older warnings were about days that are already settled.
  const warns = [...new Set((last?.warnings ?? []).map(warningText))];

  // ---- key figures
  const alloc = Number(last?.cryptoAllocation ?? 0);
  const reserve = Number(last?.reserveRatio ?? 1);
  const facts = `<dl class="facts">
<div><dt>Nilai akun</dt><dd><span class="v">${idr(equity)}</span><span class="s ${tone(pnl)}">${sidr(pnl)}${capital > 0 ? ` (${pnl >= 0 ? '+' : ''}${pct(pnl / capital, 2)})` : ''} dari modal</span></dd></div>
<div><dt>Uang tunai</dt><dd><span class="v">${idr(last?.cashIdr ?? capital)}</span><span class="s${reserve < 0.3 ? ' down' : ''}">cadangan ${pct(reserve)} (minimal 30%)</span></dd></div>
<div><dt>Turun dari puncak</dt><dd><span class="v${curDd > 0.05 ? ' down' : ''}">${pct(curDd)}</span><span class="s">terdalam ${pct(maxDd)}</span></dd></div>
<div><dt>Posisi terbuka</dt><dd><span class="v">${nPos} <span class="of">dari ${L.maxPositions}</span></span><span class="s${alloc > 0.7 ? ' down' : ''}">porsi kripto ${pct(alloc)} (maksimal 70%)</span></dd></div>
</dl>`;

  // ---- positions
  const positions = table(
    [{ label: 'Koin' }, { label: 'Jumlah', num: true }, { label: 'Nilai', num: true }, { label: 'Batas jual (stop)', num: true }, { label: 'Jarak ke stop', num: true }],
    (last?.positions ?? []).map((p) => {
      const px = Number(p.qty) > 0 ? Number(p.valueIdr) / Number(p.qty) : 0;
      const dist = p.stop && Number(p.stop) > 0 && px > 0 ? (px - Number(p.stop)) / px : null;
      return [esc(coin(p.symbol)), esc(Number(p.qty).toLocaleString('id-ID', { maximumFractionDigits: 8 })), idr(p.valueIdr), p.stop && Number(p.stop) > 0 ? idr(p.stop) : '–', dist === null ? '–' : `<span class="${dist < 0.03 ? 'down' : ''}">${pct(dist)}</span>`];
    }),
    'Tidak ada koin yang dipegang.',
  );

  // ---- latest decision
  let decision: string;
  if (isVote) {
    const vt = lastDecision?.vote;
    const rows = (vt?.universe ?? []).map((u) => {
      const tags: string[] = [];
      if (lastDecision!.target.includes(u.symbol) || lastDecision!.actions.some((a) => a.symbol === u.symbol && a.action === 'buy')) tags.push(badge('Dibeli', 'good'));
      if (u.crowded) tags.push(badge('Funding terlalu ramai', 'warn'));
      if (u.surging) tags.push(badge('Volume melonjak', 'warn'));
      if (!tags.length && u.votes >= 3) tags.push(badge(lastDecision!.tradeable ? 'Penuh atau sudah dipegang' : 'Menunggu tren BTC', 'warn'));
      return [
        `<a href="/charts#${esc(u.symbol)}">${esc(coin(u.symbol))}</a>`,
        `<span class="${u.votes >= 3 ? 'up' : ''}">${u.votes} dari 6</span>`,
        u.funding14d === null ? '–' : `${(u.funding14d * 100).toLocaleString('id-ID', { minimumFractionDigits: 3, maximumFractionDigits: 3 })}%`,
        u.surge === null ? '–' : u.surge.toLocaleString('id-ID', { maximumFractionDigits: 2 }),
        tags.join(' ') || '<span class="empty">–</span>',
      ];
    });
    decision = `<section><h2>Keputusan terakhir</h2><p class="lede">10 koin IDR paling likuid pada penutupan ${barDate(lastDecision?.asOf)}. <a href="/charts">Lihat grafiknya</a>.</p>
${table([{ label: 'Koin' }, { label: 'Sinyal', num: true }, { label: 'Funding per hari', num: true }, { label: 'Lonjakan volume', num: true }, { label: 'Keterangan' }], rows, 'Belum ada keputusan.')}
<p class="note">Enam sinyal: RSI di atas 60, tembus harga tertinggi 20 hari, di atas rata-rata 20 hari, MACD di atas garis sinyal, di atas pita Bollinger atas, dan naik dalam 12 hari. Koin dilewati bila funding futures Binance atau lonjakan volumenya masuk sepertiga teratas, karena itu tanda pasar terlalu ramai.</p></section>`;
  } else if (live?.extras) {
    decision = renderMarket(live.extras.market);
  } else {
    decision = `<section><h2>Keputusan terakhir</h2>${table(
      [{ label: 'Koin' }, { label: 'Kekuatan vs BTC', num: true }, { label: 'Keterangan' }],
      (lastDecision?.ranked ?? []).map((r) => [esc(coin(r.symbol)), `${r.rs > 0 ? '+' : ''}${esc(r.rs)}`, lastDecision!.target.includes(r.symbol) ? badge('Dipilih', 'good') : '–']),
      lastDecision?.tradeable === false ? 'Tidak ada peringkat selama tren BTC turun.' : 'Belum ada kandidat.',
    )}</section>`;
  }

  // ---- orders and daily decisions
  const orderRows = [...reports].reverse().flatMap((r) => r.actions.map((a) => ({ r, a }))).slice(0, 12);
  const orders = table(
    [{ label: 'Tanggal' }, { label: 'Koin' }, { label: 'Aksi' }, { label: 'Alasan' }, { label: 'Jumlah', num: true }, { label: 'Status' }],
    orderRows.map(({ r, a }) => [esc(when(r)), esc(coin(a.symbol)), esc(ACTION[a.action] ?? a.action), esc(a.reason), esc(a.qty ?? '–'), esc(a.status ?? '–')]),
    'Belum ada order.',
  );
  const days = table(
    [{ label: 'Penutupan' }, { label: 'Keputusan' }, { label: 'Nilai akun', num: true }, { label: 'Catatan' }],
    meaningful(reports)
      .reverse()
      .slice(0, 14)
      .map((r) => [
        esc(when(r)),
        r.skipped ? `<span class="waitc">Dilewati: ${esc(skipText(r.skipped))}</span>` : `${r.positions.length ? `Di pasar (${esc(r.positions.map((p) => coin(p.symbol)).join(', '))})` : 'Tunai'}${r.paused ? ', dijeda' : ''}`,
        idr(r.equityIdr),
        r.warnings.length ? `<span class="down">${r.warnings.length} peringatan</span>` : '–',
      ]),
    'Belum ada keputusan.',
  );

  // ---- control (live only)
  let control = '';
  if (live) {
    const c = live.control;
    const a = live.ack;
    const pendTick = c.tickRequestId !== null && c.tickRequestId !== a.handledTick;
    const pendFlat = c.flattenRequestId !== null && c.flattenRequestId !== a.handledFlatten;
    const KIND: Record<string, string> = { tick: 'Jalankan keputusan', flatten: 'Tutup semua posisi', pause: 'Jeda', resume: 'Lanjutkan' };
    control = `<section class="panel" aria-labelledby="ctl-h"><h2 id="ctl-h">Kontrol akun simulasi</h2>
<p class="lede">Berlaku untuk kedua strategi. Tidak ada tombol di sini yang bisa mengirim order sungguhan.</p>
<div class="btns">
  ${paused ? '<button class="btn primary" data-action="resume">Lanjutkan pembelian</button>' : '<button class="btn" data-action="pause" data-confirm="Jeda pembelian baru di kedua strategi? Penjualan dan stop tetap berjalan.">Jeda pembelian baru</button>'}
  <button class="btn" data-action="tick"${pendTick ? ' disabled' : ''}>${pendTick ? 'Keputusan diminta…' : 'Jalankan keputusan sekarang'}</button>
  <button class="btn danger" data-action="flatten" data-confirm="Jual SEMUA koin simulasi di kedua strategi pada harga beli terbaik sekarang, lalu jeda pembelian baru?"${pendFlat ? ' disabled' : ''}>${pendFlat ? 'Sedang menutup…' : 'Tutup semua posisi'}</button>
</div>
<p id="ctl-msg" class="note" role="status" aria-live="polite">${a.last ? `Hasil terakhir: ${esc(KIND[a.last.kind] ?? a.last.kind)}, ${esc(a.last.result)} (${ago(now - a.last.at)}).` : ''}</p>
${c.log.length ? `<details><summary>Riwayat kontrol</summary><ul class="log">${[...c.log].reverse().slice(0, 8).map((l) => `<li><time>${esc(wib(l.at).replace(' WIB', ''))}</time><span>${esc(KIND[l.action] ?? l.action)} oleh ${esc(l.by)}</span></li>`).join('')}</ul></details>` : ''}
</section>`;
  }

  return `
<section class="hero" aria-label="Status">
<p class="state ${cls}">${esc(title)}</p>
<p class="why">${esc(why)}</p>
${meta ? `<p class="meta">${esc(meta)}</p>` : ''}
${checks ? `<div class="checks">${checks}</div>` : ''}
${decisionTrail(reports)}
</section>
${warns.length ? `<section class="alert" aria-label="Perlu perhatian"><h2>Perlu perhatian</h2><ul>${warns.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></section>` : ''}
${facts}
<section><h2>Nilai akun</h2><p class="lede">Garis putus-putus adalah modal awal ${idr(capital)}.</p>${equityChart(series, capital)}</section>
<section><h2>Posisi terbuka</h2>${positions}</section>
${decision}
<section><h2>Keputusan harian</h2>${days}</section>
<section><h2>Order</h2>${orders}</section>
${renderHistory(st, L.csv)}
${control}
<footer>${esc(L.name)}: ${esc(L.about)} Akun ini simulasi (paper); biaya Indodax yang dipakai belum diverifikasi, jadi laba-rugi hanya perkiraan. Data memakai penutupan harian UTC (07.00 WIB). Halaman dibuat ${esc(wib(now))}.</footer>`;
}

const SCRIPT = `
const app=document.getElementById('app');const dlg=document.getElementById('confirm');
const frag='/fragment?page='+(document.body.dataset.page||'v2');
const relogin=()=>{location.href='/login?next='+encodeURIComponent(location.pathname)};
async function refresh(){try{const r=await fetch(frag,{credentials:'same-origin'});if(r.status===401){relogin();return}if(r.ok&&!dlg.open)app.innerHTML=await r.text()}catch(e){}}
async function act(action){const m=document.getElementById('ctl-msg');if(m)m.textContent='Mengirim…';
try{const r=await fetch('/api/control',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Paper-Control':'1'},body:JSON.stringify({action})});
if(r.status===401){relogin();return}const j=await r.json().catch(()=>({}));await refresh();const m2=document.getElementById('ctl-msg');if(m2)m2.textContent=r.ok?'Permintaan terkirim. Program memprosesnya dalam sekitar 15 detik.':('Gagal: '+(j.error||r.status))}catch(e){if(m)m.textContent='Koneksi gagal, coba lagi.'}}
app.addEventListener('click',e=>{const b=e.target.closest('button[data-action]');if(!b||b.disabled)return;const a=b.dataset.action,c=b.dataset.confirm;
if(!c){act(a);return}document.getElementById('confirm-text').textContent=c;dlg.returnValue='';dlg.dataset.action=a;dlg.showModal()});
dlg.addEventListener('close',()=>{if(dlg.returnValue==='ok')act(dlg.dataset.action)});
setInterval(refresh,30000);
`;

const DIALOG = `<dialog id="confirm"><form method="dialog"><p id="confirm-text"></p><div class="btns"><button class="btn" value="cancel">Batal</button><button class="btn danger" value="ok">Ya, lanjutkan</button></div></form></dialog>`;

/** Full HTML document. `live` adds controls and auto-refresh; without it the page is a static, script-free snapshot. */
export function renderDashboard(st: PaperState, now: number, live?: LiveInfo, lane: Lane = 'v2'): string {
  const body = renderBody(st, now, live, lane);
  return withLive(shell({ title: LANES[lane].name, page: lane, body, nav: Boolean(live) }), live?.nonce, lane);
}

/** Adds the refresh script, the confirm dialog and the page id to a live page. */
export function withLive(html: string, nonce: string | undefined, page: string): string {
  if (!nonce) return html;
  return html
    .replace('<body>', `<body data-page="${esc(page)}">`)
    .replace('</body>', `${DIALOG}\n<script nonce="${esc(nonce)}">${SCRIPT}</script>\n</body>`);
}

