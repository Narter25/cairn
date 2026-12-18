// E-mail delivery without dependencies: a small SMTP client (STARTTLS / implicit TLS) plus
// HTTPS transports for Resend and Brevo, and a file transport for development.
import net from 'node:net';
import tls from 'node:tls';
import os from 'node:os';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { vault } from './vault.js';
import { cfg, brand } from '../config.js';

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const wrap76 = (s) => s.replace(/(.{76})/g, '$1\r\n');
const encHeader = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);

function parseAddress(s) {
  const m = /^\s*(?:"?([^"<]*?)"?\s*)?<([^>]+)>\s*$/.exec(s);
  if (m) return { name: (m[1] || '').trim(), email: m[2].trim() };
  return { name: '', email: s.trim() };
}
const fmtAddress = ({ name, email }) => (name ? `${encHeader(name)} <${email}>` : email);

export function buildMime({ from, to, subject, text, html }) {
  const f = parseAddress(from);
  const t = parseAddress(to);
  const boundary = `=_cairn_${crypto.randomBytes(8).toString('hex')}`;
  const domain = (f.email.split('@')[1] || 'localhost').replace(/[^a-z0-9.-]/gi, '');
  const head = [
    `From: ${fmtAddress(f)}`,
    `To: ${fmtAddress(t)}`,
    `Subject: ${encHeader(subject)}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${crypto.randomBytes(12).toString('hex')}@${domain}>`,
    'MIME-Version: 1.0',
    'X-Auto-Response-Suppress: All',
    `Content-Type: multipart/alternative; boundary="${boundary}"`
  ].join('\r\n');
  const part = (type, body) => `--${boundary}\r\nContent-Type: ${type}; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap76(b64(body))}\r\n`;
  return `${head}\r\n\r\n${part('text/plain', text)}${html ? part('text/html', html) : ''}--${boundary}--\r\n`;
}

// ───────────── SMTP ─────────────
class SmtpConn {
  constructor(socket) {
    this.sock = socket;
    this.buf = '';
    this.waiters = [];
    this.error = null;
    this._bind(socket);
  }
  _bind(socket) {
    this.sock = socket;
    socket.setEncoding('utf8');
    socket.on('data', d => { this.buf += d; this._drain(); });
    socket.on('error', e => { this.error = e; this._fail(e); });
    socket.on('close', () => { if (!this.error) { this.error = new Error('SMTP connection closed'); this._fail(this.error); } });
  }
  _fail(e) { for (const w of this.waiters.splice(0)) w.reject(e); }
  _drain() {
    for (;;) {
      const lines = this.buf.split('\r\n');
      if (lines.length < 2) return;
      // find a complete reply: lines "NNN-..." continue, "NNN ..." ends it
      let end = -1;
      for (let i = 0; i < lines.length - 1; i++) {
        if (/^\d{3} /.test(lines[i]) || /^\d{3}$/.test(lines[i])) { end = i; break; }
      }
      if (end < 0) return;
      const reply = lines.slice(0, end + 1);
      this.buf = lines.slice(end + 1).join('\r\n');
      const w = this.waiters.shift();
      if (w) w.resolve({ code: Number(reply[end].slice(0, 3)), lines: reply.map(l => l.slice(4)) });
    }
  }
  read(timeout = 20000) {
    return new Promise((resolve, reject) => {
      if (this.error) return reject(this.error);
      const w = { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } };
      const t = setTimeout(() => { const i = this.waiters.indexOf(w); if (i >= 0) this.waiters.splice(i, 1); reject(new Error('SMTP timeout')); }, timeout);
      this.waiters.push(w);
      this._drain();
    });
  }
  async cmd(line, expect) {
    this.sock.write(line + '\r\n');
    const r = await this.read();
    if (expect && !expect.includes(r.code)) throw new Error(`SMTP ${line.split(' ')[0]} failed: ${r.code} ${r.lines.join(' ')}`);
    return r;
  }
}

export async function smtpSend({ host, port, secure = 'starttls', user, pass, from, to, subject, text, html, rejectUnauthorized = true }) {
  const f = parseAddress(from);
  const t = parseAddress(to);
  const helo = (os.hostname() || 'localhost').replace(/[^a-z0-9.-]/gi, '') || 'localhost';
  const connect = () => new Promise((resolve, reject) => {
    const opts = { host, port, servername: host, rejectUnauthorized };
    const s = secure === 'ssl' ? tls.connect(opts) : net.connect({ host, port });
    const to = setTimeout(() => { s.destroy(); reject(new Error('SMTP connect timeout')); }, 20000);
    s.once(secure === 'ssl' ? 'secureConnect' : 'connect', () => { clearTimeout(to); resolve(s); });
    s.once('error', e => { clearTimeout(to); reject(e); });
  });
  const raw = await connect();
  const c = new SmtpConn(raw);
  try {
    let r = await c.read();
    if (r.code !== 220) throw new Error(`SMTP greeting: ${r.code} ${r.lines.join(' ')}`);
    r = await c.cmd(`EHLO ${helo}`, [250]);
    if (secure === 'starttls') {
      await c.cmd('STARTTLS', [220]);
      raw.removeAllListeners('data'); raw.removeAllListeners('error'); raw.removeAllListeners('close');
      const secured = tls.connect({ socket: raw, servername: host, rejectUnauthorized });
      await new Promise((res, rej) => { secured.once('secureConnect', res); secured.once('error', rej); });
      c.buf = ''; c.error = null; c._bind(secured);
      r = await c.cmd(`EHLO ${helo}`, [250]);
    }
    if (user) {
      const caps = r.lines.join(' ').toUpperCase();
      if (/AUTH[^\n]*PLAIN/.test(caps) || !/AUTH/.test(caps)) {
        const ar = await c.cmd(`AUTH PLAIN ${Buffer.from(`\0${user}\0${pass}`).toString('base64')}`);
        if (ar.code !== 235) throw new Error(`SMTP auth failed: ${ar.code} ${ar.lines.join(' ')}`);
      } else {
        await c.cmd('AUTH LOGIN', [334]);
        await c.cmd(b64(user), [334]);
        const ar = await c.cmd(b64(pass));
        if (ar.code !== 235) throw new Error(`SMTP auth failed: ${ar.code} ${ar.lines.join(' ')}`);
      }
    }
    await c.cmd(`MAIL FROM:<${f.email}>`, [250]);
    await c.cmd(`RCPT TO:<${t.email}>`, [250, 251]);
    await c.cmd('DATA', [354]);
    const mime = buildMime({ from, to, subject, text, html }).replace(/^\./gm, '..');
    c.sock.write(mime + '.\r\n');
    const done = await c.read(30000);
    if (done.code !== 250) throw new Error(`SMTP DATA rejected: ${done.code} ${done.lines.join(' ')}`);
    try { c.sock.write('QUIT\r\n'); } catch { /* ignore */ }
    return { ok: true, id: done.lines.join(' ') };
  } finally {
    try { c.sock.destroy(); } catch { /* ignore */ }
  }
}

// ───────────── HTTPS transports ─────────────
async function resendSend({ from, to, subject, text, html }) {
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.mail.resendKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: [to], subject, text, html }),
    signal: AbortSignal.timeout(20000)
  });
  if (!r.ok) throw new Error(`Resend ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return { ok: true };
}
async function brevoSend({ from, to, subject, text, html }) {
  const f = parseAddress(from);
  const r = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': cfg.mail.brevoKey, 'Content-Type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ sender: { name: f.name || undefined, email: f.email }, to: [{ email: parseAddress(to).email }], subject, textContent: text, htmlContent: html }),
    signal: AbortSignal.timeout(20000)
  });
  if (!r.ok) throw new Error(`Brevo ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return { ok: true };
}
async function fileSend(msg) {
  const storage = vault();
  const dir = path.join(cfg.dataDir, 'outbox');
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  const name = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}.eml`;
  const file = path.join(dir, name);
  await fsp.writeFile(file, storage.seal(file, buildMime(msg)), { mode: 0o600 });
  console.warn(`[mail] DEV transport: wrote ${name} to data/outbox (nothing was actually sent)`);
  return { ok: true, file: name };
}

// A relay without a login is believable only on this machine or the local network (e.g. a local Postfix); a public SMTP host
// with an empty login (the untouched template) cannot send anything.
const localHost = (h) => /^(localhost|127(\.\d+){3}|10(\.\d+){3}|192\.168(\.\d+){2}|172\.(1[6-9]|2\d|3[01])(\.\d+){2}|\[?::1\]?)$/i.test(h);

export function mailConfigured() {
  const m = cfg.mail;
  if (m.transport === 'file') return true;
  if (m.transport === 'resend') return !!m.resendKey;
  if (m.transport === 'brevo') return !!m.brevoKey;
  return !!(m.host && m.user && m.pass) || (!!m.host && !m.user && localHost(m.host));
}

export async function sendMail({ to, subject, text, html }) {
  const msg = { from: cfg.mail.from, to, subject, text, html };
  const m = cfg.mail;
  if (m.transport === 'file') return fileSend(msg);
  if (m.transport === 'resend') return resendSend(msg);
  if (m.transport === 'brevo') return brevoSend(msg);
  return smtpSend({ host: m.host, port: m.port, secure: m.secure, user: m.user, pass: m.pass, ...msg, rejectUnauthorized: !cfg.testing.providerBase });
}

// ───────────── volume guard ─────────────
// On a public server this is what keeps the provider's quota for the mails people are waiting for, and what stops the server
// from being used to flood a stranger's mailbox. verify/reset are codes; every other kind is a notice and is dropped first.
const CODES = new Set(['verify', 'reset']);
const PER_ADDRESS_PER_HOUR = 6;
const budget = { day: '', sent: 0, dropped: 0 };
const recent = new Map();                    // address → times of mails sent to it within the last hour
const warnedAt = new Map();                  // reason → when it was last logged (at most one log line per reason per minute)

function admit(msg) {
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  if (budget.day !== day) { budget.day = day; budget.sent = 0; budget.dropped = 0; }
  const cap = cfg.mail.dailyLimit;
  const isCode = CODES.has(msg.kind);
  if (cap > 0 && budget.sent >= (isCode ? cap : Math.floor(cap * 0.7))) return `daily cap of ${cap} reached${isCode ? '' : ' (notices stop at 70% so that codes still go out)'}`;
  const to = String(msg.to).trim().toLowerCase();
  const times = (recent.get(to) || []).filter((t) => now - t < 3600_000);
  if (times.length >= PER_ADDRESS_PER_HOUR) return `more than ${PER_ADDRESS_PER_HOUR} e-mails to one address within an hour`;
  times.push(now); recent.set(to, times);
  if (recent.size > 5000) for (const [k, v] of recent) if (!v.some((t) => now - t < 3600_000)) recent.delete(k);
  budget.sent++;
  return null;
}
/** Today's counters, for diagnostics. */
export const mailBudget = () => ({ ...budget, cap: cfg.mail.dailyLimit });

// Fire-and-forget queue with retries so sign-in is never slowed down by SMTP.
const queue = [];
let running = false;
/** msg: { to, subject, text, html, kind? }. Returns false when the volume guard refused the mail. */
export function queueMail(msg, tries = 3) {
  const why = admit(msg);
  if (why) { refuse(msg, why); return false; }
  queue.push({ msg, tries, attempt: 0 });
  pump();
  return true;
}
function refuse(msg, why) {
  budget.dropped++;
  const now = Date.now();
  if (now - (warnedAt.get(why) || 0) > 60_000) { warnedAt.set(why, now); console.warn(`[mail] not sent to ${msg.to} (${msg.kind || 'mail'}): ${why}`); }
}
/**
 * Sends a one-time code right now and reports what happened: { ok: true } or { ok: false, reason: 'off' | 'limit' | 'failed' }. Never throws.
 * Unlike queueMail there are no background retries: a code that arrives late would already be void once the person pressed "send again".
 */
export async function sendCodeNow(msg) {
  if (!mailConfigured()) return { ok: false, reason: 'off' };
  const why = admit(msg);
  if (why) { refuse(msg, why); return { ok: false, reason: 'limit' }; }
  let timer;
  try {
    await Promise.race([sendMail(msg), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('no answer from the mail server within 30 s')), 30_000); })]);
    return { ok: true };
  } catch (e) {
    console.error(`[mail] send to ${msg.to} failed: ${e.message}`);
    return { ok: false, reason: 'failed' };
  } finally { clearTimeout(timer); }
}
async function pump() {
  if (running) return;
  running = true;
  while (queue.length) {
    const job = queue.shift();
    try {
      await sendMail(job.msg);
    } catch (e) {
      job.attempt++;
      console.error(`[mail] send to ${job.msg.to} failed (attempt ${job.attempt}): ${e.message}`);
      if (job.attempt < job.tries) setTimeout(() => { queue.push(job); pump(); }, 5000 * 2 ** job.attempt).unref();
    }
  }
  running = false;
}

// ───────────── templates ─────────────
const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const L = {
  en: {
    resetSubject: 'Your Cairn password reset code',
    resetBody: (n, code, min) => [`Hi ${n},`, `Use this code to reset your password: ${code}`, `It expires in ${min} minutes. If you didn't ask for it, you can ignore this email: your password stays unchanged.`],
    verifySubject: 'Confirm your e-mail for Cairn',
    verifyBody: (n, code, min) => [`Hi ${n},`, `Your confirmation code is: ${code}`, `It expires in ${min} minutes.`],
    loginSubject: 'New sign-in to your Cairn account',
    loginBody: (n, when, ip, ua) => [`Hi ${n},`, `Your account was just signed in to.`, `Time: ${when}`, `Device: ${ua}`, `IP address: ${ip}`, `If this was you, nothing to do. If not, reset your password right away and use "Sign out everywhere" in Settings.`],
    pwSubject: 'Your Cairn password was changed',
    pwBody: (n) => [`Hi ${n},`, 'Your password was just changed and all other sessions were signed out.', "If this wasn't you, reset your password immediately."],
    emailSubject: 'Your Cairn e-mail address was changed',
    emailBody: (n, e) => [`Hi ${n},`, `The e-mail address of your account was changed to ${e}.`, "If this wasn't you, contact the administrator."],
    foot: 'Sent by Cairn · Fieldstone Labs'
  },
  ru: {
    resetSubject: 'Код для сброса пароля Cairn',
    resetBody: (n, code, min) => [`Здравствуйте, ${n}!`, `Код для сброса пароля: ${code}`, `Он действует ${min} минут. Если вы не запрашивали сброс, просто проигнорируйте письмо: пароль останется прежним.`],
    verifySubject: 'Подтвердите почту для Cairn',
    verifyBody: (n, code, min) => [`Здравствуйте, ${n}!`, `Ваш код подтверждения: ${code}`, `Он действует ${min} минут.`],
    loginSubject: 'Новый вход в аккаунт Cairn',
    loginBody: (n, when, ip, ua) => [`Здравствуйте, ${n}!`, 'В ваш аккаунт только что выполнен вход.', `Время: ${when}`, `Устройство: ${ua}`, `IP-адрес: ${ip}`, 'Если это были вы, ничего делать не нужно. Если нет, срочно сбросьте пароль и выберите «Выйти везде» в настройках.'],
    pwSubject: 'Пароль Cairn изменён',
    pwBody: (n) => [`Здравствуйте, ${n}!`, 'Ваш пароль только что был изменён, остальные сессии завершены.', 'Если это были не вы, немедленно сбросьте пароль.'],
    emailSubject: 'Адрес почты в Cairn изменён',
    emailBody: (n, e) => [`Здравствуйте, ${n}!`, `Адрес электронной почты аккаунта изменён на ${e}.`, 'Если это были не вы, свяжитесь с администратором.'],
    foot: 'Письмо отправлено Cairn · Fieldstone Labs'
  }
};

function wrapHtml(lines, foot, codeLine) {
  const body = lines.map(l => {
    if (codeLine && l.includes(codeLine)) return `<p style="margin:16px 0;font-size:15px">${esc(l).replace(esc(codeLine), `<span style="display:inline-block;font:600 26px/1.2 ui-monospace,Menlo,Consolas,monospace;letter-spacing:6px;background:#FFF3D6;color:#7A4A00;padding:10px 16px;border-radius:10px">${esc(codeLine)}</span>`)}</p>`;
    return `<p style="margin:12px 0;font-size:15px;line-height:1.55">${esc(l)}</p>`;
  }).join('');
  return `<!doctype html><html><body style="margin:0;background:#F4F5F7;padding:24px;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#15171A"><div style="max-width:480px;margin:0 auto;background:#fff;border-radius:16px;padding:28px;border:1px solid #E2E5EA"><div style="font-weight:700;font-size:18px;letter-spacing:-.01em;margin-bottom:8px">● ${esc(brand.assistant)}</div>${body}<hr style="border:none;border-top:1px solid #E2E5EA;margin:22px 0 12px"><div style="font-size:12px;color:#5C636D">${esc(foot)}</div></div></body></html>`;
}

export function template(kind, lang, p) {
  const t = L[lang === 'ru' ? 'ru' : 'en'];
  let subject, lines, code = null;
  switch (kind) {
    case 'reset': subject = t.resetSubject; lines = t.resetBody(p.name, p.code, p.minutes); code = p.code; break;
    case 'verify': subject = t.verifySubject; lines = t.verifyBody(p.name, p.code, p.minutes); code = p.code; break;
    case 'login': subject = t.loginSubject; lines = t.loginBody(p.name, p.when, p.ip, p.ua); break;
    case 'password': subject = t.pwSubject; lines = t.pwBody(p.name); break;
    case 'email': subject = t.emailSubject; lines = t.emailBody(p.name, p.email); break;
    default: throw new Error('unknown mail template');
  }
  return { subject, text: lines.join('\n\n') + `\n\n— ${t.foot}`, html: wrapHtml(lines, t.foot, code) };
}
