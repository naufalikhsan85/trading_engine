import { CSS, esc } from './ui.js';

/** Where to go after signing in: only a local path, never another site or the login routes themselves. */
export function safeNext(n: string | null | undefined): string {
  if (!n || n.length > 200 || !/^\/(?![/\\])[A-Za-z0-9/_?=&.%-]*$/.test(n)) return '/';
  if (/^\/log(in|out)\b/.test(n)) return '/';
  return n;
}

const LOGIN_CSS = `
.login{max-width:380px;margin:56px 0 0}
.login h1{font-size:28px;line-height:1.2;font-weight:650;margin:0 0 6px}
.login .lede{margin:0 0 26px}
.login label{display:block;font-weight:600;font-size:14.5px;margin:18px 0 6px}
.login input{display:block;width:100%;box-sizing:border-box;font:inherit;font-size:16px;color:var(--ink);background:var(--sheet);border:1px solid var(--rule);border-radius:6px;padding:10px 12px}
.login input:hover{border-color:var(--pencil)}
.login input:focus-visible{outline:2px solid var(--accent);outline-offset:1px;border-color:var(--accent)}
.login button{margin-top:26px;width:100%;font:inherit;font-size:16px;font-weight:650;color:var(--page);background:var(--accent);border:0;border-radius:6px;padding:11px 16px;cursor:pointer}
.login button:hover{filter:brightness(1.08)}
.login button:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
.login .msg{margin:0 0 4px;padding:10px 12px;border-radius:6px;font-size:14.5px}
.login .msg.bad{background:var(--down-bg);color:var(--down)}
.login .msg.info{background:var(--up-bg);color:var(--up)}
.login .note{margin-top:22px}
@media (max-width:680px){.login{margin-top:32px}.login h1{font-size:24px}}
`;

/** The sign-in page. No script: the form posts to /login. */
export function renderLoginPage(o: { next: string; user?: string; error?: string; info?: string }): string {
  const msg = o.error ? `<p class="msg bad" role="alert">${esc(o.error)}</p>` : o.info ? `<p class="msg info" role="status">${esc(o.info)}</p>` : '';
  return `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex">
<title>Masuk · Paper trading Indodax</title>
<style>${CSS}${LOGIN_CSS}</style>
</head>
<body>
<div class="wrap">
<header class="appbar"><div class="brand">Paper trading Indodax <span class="sim">simulasi</span></div></header>
<main class="login">
<h1>Masuk</h1>
<p class="lede">Untuk memantau akun simulasi dan akun Indodax Anda dalam mode bayangan.</p>
${msg}
<form method="post" action="/login">
<input type="hidden" name="next" value="${esc(safeNext(o.next))}">
<label for="user">Nama pengguna</label>
<input id="user" name="user" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required value="${esc(o.user ?? '')}"${o.user ? '' : ' autofocus'}>
<label for="pass">Kata sandi</label>
<input id="pass" name="pass" type="password" autocomplete="current-password" required${o.user ? ' autofocus' : ''}>
<button type="submit">Masuk</button>
</form>
<p class="note">Anda tetap masuk selama 7 hari di perangkat ini. Tekan Keluar di bagian atas dasbor untuk mengakhirinya lebih cepat.</p>
</main>
</div>
</body>
</html>
`;
}
