import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Runs the real watch.sh / backup.sh with stub psql, pg_dump, wget, df on PATH (no database, no network).
const OPS = path.resolve(__dirname, '../ops/cloud/housekeeping').replace(/\\/g, '/');
const hasSh = (() => { try { execFileSync('sh', ['-c', 'true']); return true; } catch { return false; } })();

function sandbox(opts: { hbAgeMin?: number; hbError?: boolean; psql?: string; diskPct?: number; backupAgeFresh?: boolean; failedBackup?: boolean }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(dir, 'backups'));
  const stub = (name: string, body: string) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  stub('psql', opts.psql === 'fail' ? 'exit 1' : `echo ${opts.psql ?? 5}`);
  stub('wget', `echo "$@" >> "${dir.replace(/\\/g, '/')}/wget.log"`);
  stub('df', `echo Filesystem 1 1 1 ${opts.diskPct ?? 20}% /; echo x 1 1 1 ${opts.diskPct ?? 20}% /`);
  const hb = path.join(dir, 'heartbeat.json');
  fs.writeFileSync(hb, JSON.stringify({ at: Date.now() - (opts.hbAgeMin ?? 0) * 60_000, result: opts.hbError ? 'error' : 'ok' }));
  if (opts.backupAgeFresh !== false) fs.writeFileSync(path.join(dir, 'backups', 'db-20260101-0315.dump'), 'x');
  if (opts.failedBackup) fs.writeFileSync(path.join(dir, 'backups', 'backup.failed'), 'pg_dump gagal');
  const run = () =>
    execFileSync('sh', [`${OPS}/watch.sh`], {
      env: { ...process.env, PATH: `${bin.replace(/\\/g, '/')}:${process.env.PATH}`, OPS, STATE: `${dir}/backups/watch.state`.replace(/\\/g, '/'), HB: hb.replace(/\\/g, '/'), BACKUPS: `${dir}/backups`.replace(/\\/g, '/'), ALERT_TELEGRAM_TOKEN: 'tok', ALERT_TELEGRAM_CHAT_ID: '42' },
      encoding: 'utf8',
    });
  return { dir, run, sent: () => (fs.existsSync(path.join(dir, 'wget.log')) ? fs.readFileSync(path.join(dir, 'wget.log'), 'utf8') : '') };
}

describe.skipIf(!hasSh)('housekeeping watch.sh', { timeout: 120_000 }, () => {
  it('a healthy system sends nothing', () => {
    const s = sandbox({});
    s.run();
    s.run();
    expect(s.sent()).toBe('');
  });
  it('announces a problem only when it persists for a second pass, then once, then its recovery', () => {
    const s = sandbox({ hbAgeMin: 40 });
    s.run();
    expect(s.sent()).toBe(''); // first sighting: could be a restart
    s.run();
    expect(s.sent()).toContain('Program%20paper%20tidak%20melapor');
    expect(s.sent()).toContain('chat_id=42');
    s.run();
    expect(s.sent().match(/PERINGATAN/g)).toHaveLength(1); // not repeated
    fs.writeFileSync(path.join(s.dir, 'heartbeat.json'), JSON.stringify({ at: Date.now(), result: 'ok' }));
    s.run();
    expect(s.sent()).toContain('PULIH');
  });
  it('flags a stopped collector, an unreachable database, a full disk, a failed or missing backup and a failed decision', () => {
    for (const [opts, text] of [
      [{ psql: '400' }, 'collector%20mungkin%20berhenti'],
      [{ psql: 'fail' }, 'Database%20tidak%20bisa%20dibaca'],
      [{ diskPct: 91 }, 'Disk%20VPS%20terpakai%2091%25'],
      [{ failedBackup: true }, 'Cadangan%20database%20gagal'],
      [{ backupAgeFresh: false }, 'Belum%20ada%20cadangan'],
      [{ hbError: true }, 'Keputusan%20strategi%20paper%20terakhir%20gagal'],
    ] as const) {
      const s = sandbox(opts);
      s.run();
      s.run();
      expect(s.sent(), JSON.stringify(opts)).toContain(text);
    }
  });
  it('without Telegram settings it still runs and only logs', () => {
    const s = sandbox({ hbAgeMin: 40 });
    const env = { ...process.env, PATH: `${path.join(s.dir, 'bin').replace(/\\/g, '/')}:${process.env.PATH}`, OPS, STATE: `${s.dir}/backups/watch.state`.replace(/\\/g, '/'), HB: `${s.dir}/heartbeat.json`.replace(/\\/g, '/'), BACKUPS: `${s.dir}/backups`.replace(/\\/g, '/'), ALERT_TELEGRAM_TOKEN: '', ALERT_TELEGRAM_CHAT_ID: '' };
    execFileSync('sh', [`${OPS}/watch.sh`], { env, encoding: 'utf8' });
    const out = execFileSync('sh', [`${OPS}/watch.sh`], { env, encoding: 'utf8' });
    expect(out).toContain('alert: PERINGATAN');
    expect(s.sent()).toBe('');
  });
});

describe.skipIf(!hasSh)('housekeeping digest.sh', { timeout: 120_000 }, () => {
  const run = (summary: string | null, ageMin = 0) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-dg-'));
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'wget'), `#!/bin/sh\necho "$@" >> "${dir.replace(/\\/g, '/')}/wget.log"\n`, { mode: 0o755 });
    const file = path.join(dir, 'reality-summary.txt');
    if (summary !== null) {
      fs.writeFileSync(file, summary);
      const t = new Date(Date.now() - ageMin * 60_000);
      fs.utimesSync(file, t, t);
    }
    const out = execFileSync('sh', [`${OPS}/digest.sh`], {
      env: { ...process.env, PATH: `${bin.replace(/\\/g, '/')}:${process.env.PATH}`, OPS, SUMMARY: file.replace(/\\/g, '/'), ALERT_TELEGRAM_TOKEN: 'tok', ALERT_TELEGRAM_CHAT_ID: '42' },
      encoding: 'utf8',
    });
    const sent = fs.existsSync(path.join(dir, 'wget.log')) ? fs.readFileSync(path.join(dir, 'wget.log'), 'utf8') : '';
    return { out, sent };
  };
  it('sends the fresh summary', () => {
    const r = run('Asumsi biaya cukup. Terukur 3 koin.');
    expect(r.out).toContain('Biaya nyata: Asumsi biaya cukup');
    expect(r.sent).toContain('Asumsi%20biaya%20cukup');
  });
  it('says so when the summary is missing or stale instead of staying silent', () => {
    expect(run(null).out).toContain('belum tersedia');
    expect(run('lama', 600).out).toContain('belum tersedia');
  });
});
