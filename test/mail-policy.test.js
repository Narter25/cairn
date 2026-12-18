// Rules for keys and e-mail that matter once the server is public.   node --test test/
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openVault } from '../server/lib/vault.js';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { startServer, Client, sleep } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PW = 'correct-horse-9';

/** Runs a snippet in a fresh process whose configuration comes only from `env` (never from a real .env); the last stdout line is JSON. */
function run(env, code) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-cfg-'));
  try {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
      cwd: ROOT, encoding: 'utf8', timeout: 30_000,
      env: { PATH: process.env.PATH, HOME: dir, CAIRN_ENV_FILE: path.join(dir, 'none.env'), DATA_DIR: path.join(dir, 'data'), ...env }
    });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout.trim().split('\n').pop());
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

describe('a value that is not a key', () => {
  it('is ignored, reported by name and length only, and never reaches a request', () => {
    const r = run({ GROQ_API_KEY: 'вставить', TAVILY_API_KEY: 'tvly 123', GEMINI_API_KEY: 'AQ.Abcdefghij0123456789', FISH_API_KEY: 'fish-key-123' }, `
      const c = await import('./server/config.js');
      console.log(JSON.stringify({ groq: c.providerKeys('groq'), google: c.providerKeys('google'), tavily: c.cfg.search.tavily, fish: c.cfg.fish.key, bad: c.misshapenKeys() }));`);
    assert.deepEqual(r.groq, []);
    assert.deepEqual(r.google, ['AQ.Abcdefghij0123456789']);
    assert.equal(r.tavily, '');
    assert.equal(r.fish, 'fish-key-123');
    assert.deepEqual(r.bad.map(x => x.env).sort(), ['GROQ_API_KEY', 'TAVILY_API_KEY']);
    assert.deepEqual(r.bad.find(x => x.env === 'GROQ_API_KEY'), { env: 'GROQ_API_KEY', length: 8 });
    assert.ok(!JSON.stringify(r.bad).includes('вставить'), 'the value itself must not be reported');
  });
  it('keeps the good keys of a comma-separated list', () => {
    const r = run({ GROQ_API_KEY: 'gsk_aaaaaaaaaaaaaaaa, ключ ,gsk_bbbbbbbbbbbbbbbb' }, `
      const c = await import('./server/config.js');
      console.log(JSON.stringify({ keys: c.providerKeys('groq'), bad: c.misshapenKeys().map(x => x.env) }));`);
    assert.deepEqual(r.keys, ['gsk_aaaaaaaaaaaaaaaa', 'gsk_bbbbbbbbbbbbbbbb']);
    assert.deepEqual(r.bad, ['GROQ_API_KEY']);
  });
});

describe('when e-mail counts as configured', () => {
  const probe = (env) => run({ MAIL_TRANSPORT: 'smtp', ...env }, `const m = await import('./server/lib/mail.js'); console.log(JSON.stringify(m.mailConfigured()));`);
  it('is not with nothing set, nor with the template\'s public host and no login', () => {
    assert.equal(probe({}), false);
    assert.equal(probe({ SMTP_HOST: 'smtp-relay.brevo.com' }), false);
  });
  it('is with a host, a login and a password', () => {
    assert.equal(probe({ SMTP_HOST: 'smtp.gmail.com', SMTP_USER: 'me@gmail.com', SMTP_PASS: 'abcdefghijklmnop' }), true);
  });
  it('is for a relay on this machine or the local network that needs no login', () => {
    assert.equal(probe({ SMTP_HOST: '127.0.0.1' }), true);
    assert.equal(probe({ SMTP_HOST: '192.168.1.5' }), true);
    assert.equal(probe({ SMTP_HOST: 'mail.example.com' }), false);
  });
});

describe('the mail volume guard', () => {
  const guard = (env, calls) => run({ MAIL_TRANSPORT: 'file', ...env }, `
    const m = await import('./server/lib/mail.js');
    const out = ${JSON.stringify(calls)}.map(([kind, to]) => m.queueMail({ to, kind, subject: 's', text: 't', html: '<p>t</p>' }));
    await new Promise((r) => setTimeout(r, 400));
    console.log(JSON.stringify(out));`);
  it('sends at most 6 e-mails an hour to one address', () => {
    const out = guard({}, Array.from({ length: 8 }, () => ['verify', 'victim@example.com']));
    assert.deepEqual(out, [true, true, true, true, true, true, false, false]);
  });
  it('keeps the last 30% of the daily cap for codes: notices stop at 70%', () => {
    const notices = Array.from({ length: 12 }, (_, i) => ['login', `n${i}@example.com`]);
    const codes = Array.from({ length: 4 }, (_, i) => ['verify', `c${i}@example.com`]);
    const out = guard({ MAIL_DAILY_LIMIT: '10' }, [...notices, ...codes]);
    assert.equal(out.slice(0, 12).filter(Boolean).length, 7);            // floor(10 * 0.7)
    assert.equal(out.slice(12).filter(Boolean).length, 3);               // codes go on until the cap itself: 7 + 3 = 10
    assert.equal(out[15], false);
  });
  it('has no cap unless MAIL_DAILY_LIMIT is set', () => {
    const out = guard({}, Array.from({ length: 20 }, (_, i) => ['login', `u${i}@example.com`]));
    assert.ok(out.every(Boolean));
  });
});

// ── through the real server (mock providers, mail written to data/outbox) ──
const mails = (dir) => {
  try {
    return fs.readdirSync(path.join(dir, 'outbox')).map((f) => {
      const raw = openVault(dir).readSync(path.join(dir, 'outbox', f)).toString('utf8');
      const head = raw.split(/\r?\n\r?\n/)[0];
      const subject = (/Subject: (.*)/.exec(head)?.[1] || '').replace(/=\?UTF-8\?B\?([^?]+)\?=/g, (_, b) => Buffer.from(b, 'base64').toString('utf8'));
      return { to: (/To: (.*)/.exec(head)?.[1] || '').trim().toLowerCase(), subject };
    });
  } catch { return []; }
};
const signInNotices = (dir, addr) => mails(dir).filter((m) => m.to.includes(addr) && /sign-in/i.test(m.subject)).length;
const signUp = (c, name) => c.post('/api/auth/register', { username: name, password: PW, email: `${name}@example.com`, birth: '1990-05-17', lang: 'en' });

describe('sign-in notices and address changes on a public server', () => {
  let srv;
  before(async () => { srv = await startServer(); });
  after(async () => { await srv.stop(); });

  it('e-mails a sign-in notice only when a browser signs in to the account for the first time', async () => {
    const mine = new Client(srv.base);
    assert.equal((await signUp(mine, 'dora')).status, 201);
    await mine.post('/api/auth/logout');
    assert.equal((await mine.post('/api/auth/login', { username: 'dora', password: PW })).status, 200);   // the browser that signed up
    await sleep(400);
    assert.equal(signInNotices(srv.dir, 'dora@'), 0);
    const other = new Client(srv.base);                                                                    // a browser the account has not seen
    assert.equal((await other.post('/api/auth/login', { username: 'dora', password: PW })).status, 200);
    await sleep(400);
    assert.equal(signInNotices(srv.dir, 'dora@'), 1);
    await other.post('/api/auth/logout');
    await other.post('/api/auth/login', { username: 'dora', password: PW });                              // known from now on
    await sleep(400);
    assert.equal(signInNotices(srv.dir, 'dora@'), 1);
  });

  it('does not let changing the address be used to mail strangers', async () => {
    const c = new Client(srv.base);
    await signUp(c, 'erin');
    const first = await c.patch('/api/me', { email: 'one@example.com', password: PW });
    assert.equal(first.status, 200);
    assert.equal(first.data.user.pendingEmail, 'one@example.com');
    const second = await c.patch('/api/me', { email: 'two@example.com', password: PW });
    assert.equal(second.status, 429);
    assert.equal(second.data.error.code, 'too_soon');
    await sleep(400);
    assert.equal(mails(srv.dir).filter((m) => m.to.includes('one@')).length, 1);
    assert.equal(mails(srv.dir).filter((m) => m.to.includes('two@')).length, 0);
  });

  it('follows LOGIN_NOTICE=always and LOGIN_NOTICE=off', async () => {
    for (const [mode, expected] of [['always', 1], ['off', 0]]) {
      const s = await startServer({ env: { LOGIN_NOTICE: mode } });
      try {
        const c = new Client(s.base);
        await signUp(c, 'fred');
        await c.post('/api/auth/logout');
        assert.equal((await c.post('/api/auth/login', { username: 'fred', password: PW })).status, 200);   // same browser as the sign-up
        await sleep(400);
        assert.equal(signInNotices(s.dir, 'fred@'), expected, `LOGIN_NOTICE=${mode}`);
      } finally { await s.stop(); }
    }
  });
});
