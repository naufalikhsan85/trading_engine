import { LANES, SKIP, withLive, type LiveInfo } from './dashboard.js';
import { healthSplit, renderHealth, renderLog, renderMaker, renderSettings } from './panels.js';
import type { LiveSnapshot, ShadowOrder } from './live.js';
import type { PaperState } from './state.js';
import { ago, badge, barDate, coin, esc, idr, num, pct, price, shell, table, wibShort } from './ui.js';
import type { Tone } from './ui.js';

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
  const acct = live.extras?.account ?? null;
  if (live.heartbeat?.live?.mode === 'shadow' && acct) {
    if (!acct.ok) out.push({ level: 'bad', text: `Akun Indodax asli tidak terbaca: ${liveError(acct.error?.code ?? '', acct.error?.message ?? '')}.` });
    else if (now - acct.at > 15 * 60_000) out.push({ level: 'warn', text: `Akun Indodax asli terakhir terbaca ${ago(now - acct.at)}.` });
    const f = acct.keyFlags ?? {};
    if (Object.entries(f).some(([k, v]) => v && /withdraw/i.test(k))) out.push({ level: 'bad', text: 'Kunci API Indodax punya izin penarikan dana. Hapus kunci itu dan buat yang baru tanpa izin penarikan.' });
    if (acct.clockDriftMs !== null && Math.abs(acct.clockDriftMs) > 2_000) out.push({ level: 'warn', text: `Jam server selisih ${num(Math.abs(acct.clockDriftMs) / 1000, 1)} detik dengan jam bursa; permintaan bisa ditolak.` });
  }
  const d = live.disk;
  if (d && 1 - d.freeBytes / d.totalBytes > 0.8) out.push({ level: 'bad', text: `Disk hampir penuh: ${pct(1 - d.freeBytes / d.totalBytes, 0)} terpakai.` });
  return out.sort((a, b) => (a.level === b.level ? 0 : a.level === 'bad' ? -1 : 1));
}

/** Exchange error codes in plain words (the raw message is kept for anything unknown). */
export function liveError(code: string, message: string): string {
  if (code === 'access_denied') return 'akses ditolak bursa (izin kunci kurang, API dimatikan, atau bukan kunci TAPI v2)';
  if (code === 'timestamp_out_of_window') return 'jam server berbeda terlalu jauh dengan jam bursa';
  if (code === 'bad_sign') return 'kunci rahasia (secret) tidak cocok dengan kunci API';
  if (code === 'invalid_credentials') return 'kunci API ditolak bursa (salah, dihapus, atau izinnya kurang)';
  if (code === 'http_403') return 'akses diblokir bursa (HTTP 403)';
  if (code === 'too_many_requests' || code === 'http_429') return 'terlalu banyak permintaan, bursa membatasi sementara';
  if (code === 'network') return 'tidak bisa menghubungi bursa (jaringan)';
  return `${code}${message ? `: ${message.slice(0, 120)}` : ''}`;
}

const VERDICT: Record<ShadowOrder['verdict'], [string, Tone]> = {
  would_send: ['Akan dikirim', 'good'],
  below_minimum: ['Di bawah minimum bursa', 'warn'],
  insufficient_idr: ['Saldo IDR kurang', 'bad'],
  insufficient_coin: ['Koin tidak ada di akun', 'warn'],
  no_account_data: ['Akun tidak terbaca', 'bad'],
  no_market_rules: ['Aturan pasar tidak diketahui', 'bad'],
};
const LANE_NAME = { v2: 'V2', vote: 'Vote' } as const;

/** What the key may do, in words, from the exchange's can* flags. */
export function keyRights(f: Record<string, boolean>): string {
  const withdraw = Object.entries(f).some(([k, v]) => v && /withdraw/i.test(k));
  const trade = f.canTrade === true;
  return `Izin kunci di bursa: lihat${trade ? ', trading' : ''}${withdraw ? ', PENARIKAN DANA' : ''}${withdraw ? '.' : ', tanpa penarikan dana.'}`;
}

/** The real Indodax account, read-only, plus the orders the live venue would have sent (shadow mode). */
export function renderAccount(a: LiveSnapshot | null, mode: 'shadow' | 'off', now: number): string {
  const head = '<h2>Akun Indodax asli</h2>';
  if (mode !== 'shadow' || !a) {
    return `<section>${head}<p class="note">${
      mode === 'shadow'
        ? 'Mode bayangan aktif, menunggu pembacaan pertama akun.'
        : 'Belum terhubung. Setelah kunci API dengan izin lihat saja dipasang di server, halaman ini menampilkan saldo asli dan order yang akan dikirim, tanpa mengirim order apa pun.'
    }</p></section>`;
  }
  const state = a.ok
    ? `Terhubung, hanya membaca. Terakhir dibaca ${esc(ago(now - a.at))}.${a.keyFlags ? ` ${esc(keyRights(a.keyFlags))}` : ''}`
    : `Gagal membaca: ${esc(liveError(a.error?.code ?? '', a.error?.message ?? ''))}.${
        a.stopped
          ? ' Program berhenti mencoba sampai kunci di server diperbaiki dan layanan paper dinyalakan ulang.'
          : a.retryAt
            ? ` Dicoba lagi ${esc(wibShort(a.retryAt))} WIB.`
            : ''
      }${a.lastOkAt ? ` Angka di bawah dari pembacaan ${esc(ago(now - a.lastOkAt))}.` : ''}`;
  const idrFree = a.idr ? Number(a.idr.free) : null;
  const idrHold = a.idr ? Number(a.idr.hold) : null;
  const facts = `<dl class="facts">
<div><dt>Nilai akun</dt><dd><span class="v">${a.equityIdr === null ? '–' : esc(idr(a.equityIdr))}</span><span class="s">${a.unpriced.length ? `tanpa ${esc(a.unpriced.map((x) => x.toUpperCase()).join(', '))} (tak ada harga)` : 'IDR + semua koin'}</span></dd></div>
<div><dt>IDR bebas</dt><dd><span class="v">${idrFree === null ? '–' : esc(idr(idrFree))}</span><span class="s">${idrHold ? `${esc(idr(idrHold))} tertahan di order` : 'tidak ada yang tertahan'}</span></dd></div>
<div><dt>Order terbuka</dt><dd><span class="v">${a.openOrders.length}</span><span class="s">di bursa sekarang</span></dd></div>
<div><dt>Selisih jam</dt><dd><span class="v">${a.clockDriftMs === null ? '–' : `${esc(num(a.clockDriftMs / 1000, 1))} dtk`}</span><span class="s">server dibanding bursa</span></dd></div>
</dl>`;
  const coins = table(
    [{ label: 'Koin' }, { label: 'Jumlah', num: true }, { label: 'Tertahan', num: true }, { label: 'Harga', num: true }, { label: 'Nilai', num: true }],
    a.assets.map((x) => [esc(x.asset.toUpperCase()), esc(num(Number(x.free), 8)), Number(x.hold) ? esc(num(Number(x.hold), 8)) : '–', x.priceIdr ? esc(price(Number(x.priceIdr))) : '–', x.valueIdr ? esc(idr(x.valueIdr)) : '–']),
    'Tidak ada koin di akun.',
  );
  const open = a.openOrders.length
    ? `<h3>Order terbuka di bursa</h3>${table(
        [{ label: 'Pasangan' }, { label: 'Arah' }, { label: 'Harga', num: true }, { label: 'Sisa', num: true }, { label: 'Dibuat' }, { label: 'ID klien' }],
        a.openOrders.map((o) => [esc(coin(o.pair)), o.side === 'buy' ? 'Beli' : 'Jual', esc(price(Number(o.price))), `${esc(num(Number(o.remain), 8))} ${esc(o.unit.toUpperCase())}`, esc(wibShort(o.submitTime)), esc(o.clientOrderId ?? '–')]),
      )}`
    : '';
  const shadow = table(
    [{ label: 'Waktu' }, { label: 'Strategi' }, { label: 'Order' }, { label: 'Harga batas', num: true }, { label: 'Nilai', num: true }, { label: 'Hasil' }],
    a.shadow.map((o) => {
      const [label, t] = VERDICT[o.verdict];
      return [esc(wibShort(o.at)), LANE_NAME[o.lane], `${o.side === 'buy' ? 'Beli' : 'Jual'} ${esc(num(Number(o.realQty), 8))} ${esc(coin(o.symbol))}`, esc(price(Number(o.limitPrice))), esc(idr(o.realNotionalIdr)), badge(label, t)];
    }),
    'Belum ada. Muncul setelah strategi membeli atau menjual di akun simulasi.',
  );
  const lanes = a.lanes.map((l) => LANE_NAME[l]).join(' dan ') || 'tidak ada';
  return `<section>${head}
<p class="note">${state} Mode bayangan: program tidak bisa mengirim atau membatalkan order.</p>
${facts}
${coins}
${open}
<h3>Order yang akan dikirim (mode bayangan)</h3>
<p class="note">Setiap order Strategi ${esc(lanes)} di akun simulasi diterjemahkan ke ukuran akun asli (porsi modal yang sama), dicek terhadap minimum bursa dan saldo, lalu hanya dicatat.</p>
${shadow}
</section>`;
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
${renderAccount(x?.account ?? null, hb?.live?.mode ?? 'off', now)}
${x ? renderHealth(x.health, hb, now) : ''}
${x ? renderLog(x.events) : ''}
${x ? renderMaker(x.maker) : ''}
${renderSettings({ reserve: '30%', alloc: '70%' }, { buy: '0,2111%', sell: '0,4211%' })}
<footer>Halaman dibuat ${esc(new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(now)))} WIB dan diperbarui otomatis tiap 30 detik.</footer>`;
}

export function renderSystemPage(now: number, live: LiveInfo, v2: PaperState | null, vote: PaperState | null): string {
  return withLive(shell({ title: 'Sistem', page: 'system', body: renderSystemBody(now, live, v2, vote) }), live.nonce, 'system');
}
