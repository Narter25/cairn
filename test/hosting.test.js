// Running as a public server on a small free host: no secret ever leaves the server (even when a provider repeats the key in
// its error message), and the optional data cap (MAX_DATA_MB) protects a 100 MB disk.   node --test test/hosting.test.js
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import { openVault } from '../server/lib/vault.js';
import os from 'node:os';
import path from 'node:path';
import { ROOT, freePort, Client, ask } from './helpers.js';
import { startMocks } from './mock-servers.js';

const PW = 'correct-horse-9';
const MARK = 'LEAKTEST';
const PREFIX = ['AIza', 'gsk_', 'nvapi-', 'sk-or-v1-', 'mist', 'sk-', 'csk-'];
const PROVIDERS = ['GEMINI', 'GROQ', 'NVIDIA', 'OPENROUTER', 'MISTRAL', 'DEEPSEEK', 'CEREBRAS'];
// every secret carries the marker, so one search over everything the server says is enough
const SECRETS = {
  ...Object.fromEntries(PROVIDERS.map((p, i) => [`${p}_API_KEY`, `${PREFIX[i]}${MARK}${i}abcdefghijklmnopqrstuvwxyz`])),
  FISH_API_KEY: `fish${MARK}0123456789abcdef`, TAVILY_API_KEY: `tvly-${MARK}0123456789abcdef`, BREVO_API_KEY: `xkeysib-${MARK}0123456789abcdef`, SMTP_PASS: `${MARK}-smtp-password-1`
};

async function startApp(extra = {}) {
  const port = await freePort();
  const mockPort = await freePort();
  const mock = await startMocks(mockPort);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-host-'));
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME, CAIRN_ENV_FILE: '/nonexistent', DATA_DIR: dir, CAPTCHA_MODE: 'off', PORT: String(port), HOST: '127.0.0.1', PUBLIC_URL: `http://127.0.0.1:${port}`,
    MAIL_TRANSPORT: 'file', MAIL_FROM: 'Cairn <no-reply@localhost>', REGISTRATION: 'open',
    CAIRN_TEST_PROVIDER_BASE: `http://127.0.0.1:${mockPort}`, CAIRN_TEST_FISH_BASE: `http://127.0.0.1:${mockPort}/fish`, ...SECRETS, ...extra
  };
  const child = spawn(process.execPath, [path.join(ROOT, 'server/index.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* not yet */ }
    if (i > 80) throw new Error(`server did not start:\n${out}`);
    await new Promise(r => setTimeout(r, 100));
  }
  return {
    base, dir, output: () => out,
    async stop() { child.kill('SIGTERM'); await new Promise(r => child.once('exit', r)); await new Promise(r => mock.close(r)); fs.rmSync(dir, { recursive: true, force: true }); }
  };
}

// the e-mail with the confirmation code lands in <data>/outbox as an .eml file
const codeFor = (srv, to) => {
  const dirName = path.join(srv.dir, 'outbox');
  const mails = fs.readdirSync(dirName).sort().map(f => openVault(srv.dir).readSync(path.join(dirName, f)).toString('utf8')).filter(raw => raw.toLowerCase().includes(`to: ${to.toLowerCase()}`) || raw.toLowerCase().includes(`<${to.toLowerCase()}>`));
  const decoded = mails.map((raw) => {
    const i = raw.indexOf('text/plain');
    const part = /\r?\n\r?\n([\s\S]*?)\r?\n--/.exec(raw.slice(i))?.[1] || '';
    return /base64/i.test(raw.slice(i, i + 200)) ? Buffer.from(part.replace(/\s+/g, ''), 'base64').toString('utf8') : part;
  });
  return /\b(\d{6})\b/.exec(decoded[decoded.length - 1] || '')?.[1];
};
async function signUp(srv, username) {
  const c = new Client(srv.base);
  const email = `${username}@example.com`;
  const r = await c.post('/api/auth/register', { username, password: PW, email, birth: '1990-05-17' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal((await c.post('/api/auth/verify', { code: codeFor(srv, email) })).status, 200);
  return c;
}

describe('secrets stay on the server', () => {
  let srv;
  before(async () => { srv = await startApp(); });
  after(async () => { await srv.stop(); });

  it('a provider that repeats the key in its error message never gets it to a client, the API or the log', async () => {
    const c = await signUp(srv, 'owner1');
    const chat = (await c.post('/api/chats', { model: 'opal-1.5' })).data.chat;
    const r = await ask(c, chat.id, 'hello [[echo-key]]', { model: 'opal-1.5' });
    const seen = [JSON.stringify(r.events), JSON.stringify(r.data)];
    for (const u of ['/api/session', '/api/models', '/api/chats', `/api/chats/${chat.id}`, '/api/health/full', '/api/health', '/api/me']) seen.push(JSON.stringify((await c.get(u)).data));
    for (const u of ['/', '/index.html', '/js/main.js']) seen.push(await (await fetch(srv.base + u)).text());
    const everything = `${seen.join('\n')}\n${srv.output()}`;
    assert.match(everything, /Incorrect API key provided/, 'the provider text should have been relayed, otherwise this test proves nothing');
    assert.match(everything, /\[hidden\]/, 'the key should have been replaced');
    assert.ok(!everything.includes(MARK), 'a key leaked');
  });

  it('the owner diagnostics say which services are set, never how their keys start or end', async () => {
    const c = new Client(srv.base);
    assert.equal((await c.post('/api/auth/login', { username: 'owner1', password: PW })).status, 200);
    const full = await c.get('/api/health/full');
    assert.equal(full.status, 200);
    const text = JSON.stringify(full.data);
    assert.ok(full.data.providers.groq.keys >= 1);
    assert.ok(!/gsk_|AIza|nvapi|sk-or|tvly|xkeysib|…/.test(text), text);
    assert.ok(full.data.models.every(m => m.engines.every(e => !('key' in e))));
  });

  it('redact() hides configured secrets, bearer tokens, key=… parameters and masked key shapes', async () => {
    Object.assign(process.env, { CAIRN_ENV_FILE: '/nonexistent', GROQ_API_KEY: `gsk_${MARK}unitvalue0123456789` });
    const { redact } = await import('../server/config.js');
    assert.ok(!redact(`bad key gsk_${MARK}unitvalue0123456789 sorry`).includes(MARK));
    assert.equal(redact('Authorization: Bearer abcdefghijklmnop1234'), 'Authorization: Bearer [hidden]');
    assert.equal(redact('GET https://x.example/y?alt=sse&key=AbCdEfGhIjKlMnOp&z=1'), 'GET https://x.example/y?alt=sse&key=[hidden]&z=1');
    assert.ok(!redact('Incorrect API key provided: sk-abc123***xyz789').includes('abc123'));
    const plain = 'The task is skipped: rate limit reached, risk-free retry in 2s (kiosk-mode, re_try)';
    assert.equal(redact(plain), plain);
  });
});

describe('data cap for small free hosts (MAX_DATA_MB)', () => {
  let srv;
  before(async () => { srv = await startApp({ MAX_DATA_MB: '1' }); });
  after(async () => { await srv.stop(); });

  it('stops new uploads and sign-ups once the data directory is full, while people who are in keep chatting', async () => {
    const c = await signUp(srv, 'ann');
    const blob = Buffer.alloc(600 * 1024, 'a');
    const upload = (n) => c.call('POST', `/api/files?name=${n}.txt&mime=text/plain`, blob, { 'Content-Type': 'application/octet-stream' });
    assert.equal((await upload('one')).status, 201);
    assert.equal((await upload('two')).status, 201);
    const third = await upload('three');
    assert.equal(third.status, 507);
    assert.equal(third.data.error.code, 'server_full');
    const late = await new Client(srv.base).post('/api/auth/register', { username: 'late', password: PW, email: 'late@example.com', birth: '1990-05-17' });
    assert.equal(late.status, 507);
    assert.equal(late.data.error.code, 'server_full');
    const chat = (await c.post('/api/chats', {})).data.chat;
    const r = await ask(c, chat.id, 'Hello there');
    assert.equal(r.message.status, 'done');
    const full = await c.get('/api/health/full');
    assert.equal(full.data.data.maxMb, 1);
    assert.ok(full.data.data.usedMb >= 1);
  });
});

describe('no cap by default', () => {
  let srv;
  before(async () => { srv = await startApp(); });
  after(async () => { await srv.stop(); });
  it('MAX_DATA_MB unset means uploads and sign-ups are never refused for space', async () => {
    const c = await signUp(srv, 'bea');
    const blob = Buffer.alloc(300 * 1024, 'b');
    for (const n of ['a', 'b', 'c']) assert.equal((await c.call('POST', `/api/files?name=${n}.txt&mime=text/plain`, blob, { 'Content-Type': 'application/octet-stream' })).status, 201);
    assert.equal((await c.get('/api/health/full')).data.data.maxMb, 0);
  });
});

describe('where the server listens', () => {
  // a fresh process per case: config.js reads the environment once, when it is first imported
  const listensOn = (env) => execFileSync(process.execPath, ['--input-type=module', '-e',
    `import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'server/config.js')).href)}).then((m) => console.log(m.cfg.host + ':' + m.cfg.port))`],
  { env: { PATH: process.env.PATH, CAIRN_ENV_FILE: '/nonexistent', ...env }, encoding: 'utf8' }).trim();

  it('uses the address and port a host hands over (HOST or IP, and PORT); HOST wins when both are set; local only by default', () => {
    assert.equal(listensOn({}), '127.0.0.1:8787');
    assert.equal(listensOn({ IP: '10.1.2.3', PORT: '8100' }), '10.1.2.3:8100');
    assert.equal(listensOn({ HOST: '0.0.0.0', PORT: '8100' }), '0.0.0.0:8100');
    assert.equal(listensOn({ IP: '10.1.2.3', HOST: '0.0.0.0' }), '0.0.0.0:8787');
    assert.equal(listensOn({ IP: '' }), '127.0.0.1:8787');
  });
});
