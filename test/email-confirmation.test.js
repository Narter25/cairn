// Confirming the e-mail address is mandatory, and a code that cannot be sent is reported instead of hidden.   node --test test/
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openVault } from '../server/lib/vault.js';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { startServer, Client, freePort, sleep, ROOT } from './helpers.js';

const PW = 'correct-horse-9';

/** Readable text of a raw mail (the text/plain part is base64 in our messages). */
const textOf = (raw) => {
  const m = /Content-Type: text\/plain[^\r\n]*\r\nContent-Transfer-Encoding: base64\r\n\r\n([\s\S]*?)\r\n--/.exec(raw);
  return m ? Buffer.from(m[1].replace(/\s+/g, ''), 'base64').toString('utf8') : '';
};
const toOf = (raw) => /^To: (.*)$/m.exec(raw)?.[1]?.trim() || '';
const codeOf = (raw) => /\b(\d{6})\b/.exec(textOf(raw))?.[1];
const codeTo = (raws, email) => codeOf(raws.filter((r) => toOf(r).toLowerCase().includes(email.toLowerCase()) && codeOf(r)).at(-1) || '');

/** Starts the real server (no mock providers: none is needed here) with exactly the given mail settings. */
async function startApp(env) {
  const port = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-confirm-'));
  const child = spawn(process.execPath, [path.join(ROOT, 'server/index.js')], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, CAIRN_ENV_FILE: path.join(dir, 'none.env'), DATA_DIR: dir, CAPTCHA_MODE: 'off', PORT: String(port), HOST: '127.0.0.1', PUBLIC_URL: `http://127.0.0.1:${port}`, REGISTRATION: 'open', ...env },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* not yet */ }
    await sleep(100);
    if (i === 79) throw new Error(`server did not start:\n${out}`);
  }
  return { base, dir, output: () => out, async stop() { child.kill('SIGTERM'); await new Promise((r) => child.once('exit', r)); fs.rmSync(dir, { recursive: true, force: true }); } };
}

/** A pretend mail server on this machine: accepts or refuses the login (`authOk`) and keeps every message it is given. */
function fakeSmtp() {
  const state = { authOk: true, mails: [], port: 0 };
  const server = net.createServer((sock) => {
    sock.setEncoding('utf8');
    let buf = ''; let data = false;
    const say = (s) => sock.write(`${s}\r\n`);
    say('220 fake ESMTP');
    sock.on('data', (d) => {
      buf += d;
      for (;;) {
        if (data) {
          const i = buf.indexOf('\r\n.\r\n');
          if (i < 0) return;
          state.mails.push(buf.slice(0, i)); buf = buf.slice(i + 5); data = false; say('250 queued');
          continue;
        }
        const i = buf.indexOf('\r\n');
        if (i < 0) return;
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        const cmd = line.split(' ')[0].toUpperCase();
        if (cmd === 'EHLO') sock.write('250-fake\r\n250 AUTH PLAIN\r\n');
        else if (cmd === 'AUTH') say(state.authOk ? '235 2.7.0 Accepted' : '535 5.7.8 Username and Password not accepted');
        else if (cmd === 'DATA') { say('354 go'); data = true; }
        else if (cmd === 'QUIT') { say('221 bye'); sock.end(); }
        else say('250 OK');
      }
    });
    sock.on('error', () => {});
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => { state.port = server.address().port; state.close = () => new Promise((r) => server.close(r)); resolve(state); }));
}

const BLOCKED = [
  ['GET', '/api/chats'], ['POST', '/api/chats', {}], ['POST', '/api/chats/none/messages', { text: 'hi' }], ['GET', '/api/models'],
  ['GET', '/api/voices'], ['POST', '/api/tts', { text: 'hi' }], ['GET', '/api/stream'], ['POST', '/api/presence', { visible: true }],
  ['GET', '/api/push/key'], ['GET', '/api/me/sessions'], ['PUT', '/api/me/password', { current: PW, next: 'another-pass-1' }], ['GET', '/api/health/full']
];

describe('an account whose e-mail address is not confirmed', () => {
  let srv; let c;
  const inbox = () => { try { return fs.readdirSync(path.join(srv.dir, 'outbox')).sort().map((f) => openVault(srv.dir).readSync(path.join(srv.dir, 'outbox', f)).toString('utf8')); } catch { return []; } };
  before(async () => { srv = await startServer(); c = new Client(srv.base); });
  after(async () => { await srv.stop(); });

  it('may use nothing but the confirmation itself, even when it was opened with somebody else\'s address', async () => {
    const r = await c.post('/api/auth/register', { username: 'mallory', password: PW, email: 'victim@example.com', birth: '1990-05-17' });
    assert.equal(r.status, 201);
    assert.equal(r.data.codeMail, 'sent');
    assert.equal(r.data.user.emailVerified, false);
    const code = codeTo(inbox(), 'victim@example.com');
    assert.match(code, /^\d{6}$/);
    assert.ok(!JSON.stringify(r.data).includes(code), 'the code is only ever e-mailed');
    for (const [method, url, body] of BLOCKED) {
      const x = await c.call(method, url, body);
      assert.equal(x.status, 403, `${method} ${url}`);
      assert.equal(x.data.error.code, 'email_unverified', `${method} ${url}`);
    }
    const file = await c.call('POST', '/api/files?name=a.txt&mime=text/plain', Buffer.from('x'), { 'Content-Type': 'application/octet-stream' });
    assert.equal(file.data.error.code, 'email_unverified');
    assert.equal((await c.get('/api/me')).data.user.emailVerified, false);
    assert.equal((await c.get('/api/session')).data.user.username, 'mallory');
    assert.equal((await c.patch('/api/me/settings', { theme: 'dark' })).status, 200);
  });

  it('stays locked after wrong codes; five misses void the code, and a new one unlocks the account', async () => {
    const good = codeTo(inbox(), 'victim@example.com');
    const wrong = good === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) assert.equal((await c.post('/api/auth/verify', { code: wrong })).data.error.code, 'bad_code');
    assert.equal((await c.post('/api/auth/verify', { code: good })).status, 400);            // too many misses: even the real code is void now
    assert.equal((await c.get('/api/chats')).status, 403);
    assert.equal((await c.post('/api/auth/verify/resend')).status, 200);                      // nothing is pending, so a new code goes out at once
    const fresh = codeTo(inbox(), 'victim@example.com');
    const v = await c.post('/api/auth/verify', { code: fresh });
    assert.equal(v.status, 200);
    assert.equal(v.data.user.emailVerified, true);
    assert.equal((await c.get('/api/chats')).status, 200);
    assert.equal((await c.post('/api/chats', {})).status, 201);
  });

  it('can correct a mistyped address, which then receives the code', async () => {
    const d = new Client(srv.base);
    assert.equal((await d.post('/api/auth/register', { username: 'dave', password: PW, email: 'daev@example.com', birth: '1990-05-17' })).status, 201);
    assert.equal((await d.patch('/api/me', { email: 'dave@example.com', password: 'wrong-password' })).status, 403);
    const p = await d.patch('/api/me', { email: 'dave@example.com', password: PW });
    assert.equal(p.status, 200);
    assert.equal(p.data.user.pendingEmail, 'dave@example.com');
    assert.equal((await d.get('/api/chats')).status, 403);
    const v = await d.post('/api/auth/verify', { code: codeTo(inbox(), 'dave@example.com') });
    assert.equal(v.data.user.email, 'dave@example.com');
    assert.equal(v.data.user.emailVerified, true);
    assert.equal((await d.get('/api/chats')).status, 200);
  });

  it('can still sign out, come back to the same lock, and delete itself', async () => {
    const e = new Client(srv.base);
    await e.post('/api/auth/register', { username: 'erin', password: PW, email: 'erin@example.com', birth: '1990-05-17' });
    assert.equal((await e.post('/api/auth/logout')).status, 200);
    const back = await e.post('/api/auth/login', { username: 'erin', password: PW });
    assert.equal(back.status, 200);
    assert.equal(back.data.user.emailVerified, false);
    assert.equal((await e.get('/api/chats')).status, 403);
    assert.equal((await e.del('/api/me', { password: PW })).status, 200);
    assert.equal((await e.post('/api/auth/login', { username: 'erin', password: PW })).status, 401);
  });
});

describe('a confirmation code that cannot be sent', () => {
  let smtp; let app; let c;
  before(async () => {
    smtp = await fakeSmtp();
    app = await startApp({ MAIL_TRANSPORT: 'smtp', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port), SMTP_SECURE: 'none', SMTP_USER: 'cairn@example.com', SMTP_PASS: 'app-password', MAIL_FROM: 'Cairn <cairn@example.com>' });
    c = new Client(app.base);
  });
  after(async () => { await app.stop(); await smtp.close(); });

  it('is reported as not sent, logged with the reason, and can be sent again at once when the mail server accepts the login', async () => {
    smtp.authOk = false;                                                                      // like Gmail answering 535 to a wrong app password
    const r = await c.post('/api/auth/register', { username: 'frank', password: PW, email: 'frank@example.com', birth: '1990-05-17' });
    assert.equal(r.status, 201);
    assert.equal(r.data.codeMail, 'failed');
    assert.equal(r.data.user.emailVerified, false);
    assert.match(app.output(), /\[mail\] send to frank@example\.com failed: SMTP auth failed: 535/);
    const again = await c.post('/api/auth/verify/resend');
    assert.equal(again.status, 502);
    assert.equal(again.data.error.code, 'mail_failed');
    smtp.authOk = true;
    assert.equal((await c.post('/api/auth/verify/resend')).status, 200);                      // a code that never left does not use up the 45 s pause
    assert.equal(smtp.mails.length, 1);
    assert.equal(toOf(smtp.mails[0]), 'frank@example.com');
    const v = await c.post('/api/auth/verify', { code: codeOf(smtp.mails[0]) });
    assert.equal(v.data.user.emailVerified, true);
    assert.equal((await c.get('/api/chats')).status, 200);
  });
  it('is not retried in the background: a late copy of an old code would only confuse', async () => {
    smtp.authOk = false;
    const before = smtp.mails.length;
    const r = await new Client(app.base).post('/api/auth/register', { username: 'gina', password: PW, email: 'gina@example.com', birth: '1990-05-17' });
    assert.equal(r.data.codeMail, 'failed');
    smtp.authOk = true;
    await sleep(6500);                                                                        // longer than the first background retry would wait
    assert.equal(smtp.mails.length, before);
  });
});

describe('a server without any mail settings', () => {
  let app; let c;
  before(async () => { app = await startApp({}); c = new Client(app.base); });
  after(async () => { await app.stop(); });

  it('says so, instead of pretending that a code was sent, and keeps the account locked', async () => {
    const r = await c.post('/api/auth/register', { username: 'hank', password: PW, email: 'hank@example.com', birth: '1990-05-17' });
    assert.equal(r.status, 201);
    assert.equal(r.data.codeMail, 'off');
    assert.equal(r.data.features.mail, false);
    const again = await c.post('/api/auth/verify/resend');
    assert.equal(again.status, 503);
    assert.equal(again.data.error.code, 'mail_off');
    assert.equal((await c.get('/api/chats')).data.error.code, 'email_unverified');
  });
});
