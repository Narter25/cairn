// tools/hosted-env.js turns the working .env into one for a free host. It has to keep every key as it was, change only what a host needs,
// and never print a secret.   node --test test/hosted-env.test.js
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './helpers.js';

const SCRIPT = path.join(ROOT, 'tools', 'hosted-env.js');
const made = [];
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

const GROQ = 'gsk_UNIQUEMARKER1234567890abcdefghijklmnop';
const MISTRAL = 'MARKERmistral0123456789abcdefghijkl';
const PASS = 'p@ss word # with hash';
const SOURCE = [
  '# my local settings',
  'PORT=8787',
  'HOST=127.0.0.1',
  'PUBLIC_URL=http://localhost:8787',
  'TRUST_PROXY=0',
  'export GROQ_API_KEY=' + GROQ,
  `MISTRAL_API_KEY="${MISTRAL}"   # second key`,
  'GEMINI_API_KEY=',
  'MAX_UPLOAD_MB=25',
  'MAX_UPLOAD_MB=30',
  'DATA_DIR=/data/data/com.termux/files/home/cairn-data',
  'TLS_CERT=./certs/cert.pem',
  'TERMUX_NOTIFY=1',
  'MAIL_TRANSPORT=smtp',
  'SMTP_HOST=smtp.gmail.com',
  `SMTP_PASS="${PASS}"`,
  ''
].join('\n');

function setup(text = SOURCE) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-he-'));
  made.push(dir);
  const src = path.join(dir, '.env');
  fs.writeFileSync(src, text);
  return { dir, src, out: path.join(dir, '.env.hosted') };
}
const run = (...args) => { const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr, stdout: r.stdout, stderr: r.stderr }; };
const parse = (text) => Object.fromEntries(text.split('\n').filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));

describe('hosted-env', () => {
  it('sets what a host needs, drops what it assigns itself, and keeps every key as it was', () => {
    const { src, out } = setup();
    const r = run(src, 'https://cairn-demo.alwaysdata.net/');
    assert.equal(r.code, 0, r.out);
    const text = fs.readFileSync(out, 'utf8');
    const env = parse(text);
    assert.equal(env.PUBLIC_URL, 'https://cairn-demo.alwaysdata.net');
    assert.equal(env.TRUST_PROXY, '1');
    assert.equal(env.MAX_DATA_MB, '600');
    assert.equal(env.MAX_UPLOAD_MB, '5');
    assert.equal(env.TERMUX_NOTIFY, '0');
    for (const gone of ['PORT', 'HOST', 'DATA_DIR', 'TLS_CERT']) assert.ok(!(gone in env), `${gone} should be gone`);
    assert.equal((text.match(/^MAX_UPLOAD_MB=/gm) || []).length, 1, 'the duplicate line must be dropped');
    assert.ok(text.includes('export GROQ_API_KEY=' + GROQ), 'a key line must be copied as it was');
    assert.ok(text.includes(`MISTRAL_API_KEY="${MISTRAL}"   # second key`));
    assert.ok(text.includes(`SMTP_PASS="${PASS}"`));
    assert.ok(text.includes('# my local settings'));
    assert.ok(/^# ── Хостинг/m.test(text), 'missing settings are added in their own block');
    assert.equal(fs.statSync(out).mode & 0o777, 0o600);
  });

  it('prints names and counts, never a key', () => {
    const { src } = setup();
    const r = run(src, 'https://cairn-demo.alwaysdata.net');
    assert.equal(r.stdout, '', 'nothing but the report, and the report goes to stderr');
    for (const secret of [GROQ, MISTRAL, PASS, 'UNIQUEMARKER', 'MARKERmistral']) assert.ok(!r.out.includes(secret), `the report repeated a secret: ${secret.slice(0, 6)}…`);
    assert.match(r.out, /GROQ_API_KEY/);
    assert.match(r.out, /ключей с значением: 2/);
    assert.match(r.out, /SMTP/, 'the mail warning is expected for smtp');
  });

  it('the server reads the result the way a host needs it', () => {
    const { src, out } = setup();
    assert.equal(run(src, 'cairn-demo.alwaysdata.net').code, 0);
    const probe = execFileSync(process.execPath, ['--input-type=module', '-e',
      `import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'server/config.js')).href)}).then((m) => console.log(JSON.stringify({ host: m.cfg.host, port: m.cfg.port, url: m.cfg.publicUrl, proxy: m.cfg.trustProxy, secure: m.cfg.secureCookies, cap: m.cfg.maxDataBytes, up: m.cfg.maxUploadBytes, groq: m.providerKeys ? 'has' : '' })))`],
    { env: { PATH: process.env.PATH, CAIRN_ENV_FILE: out, IP: '10.9.8.7', PORT: '8123' }, encoding: 'utf8' });
    const c = JSON.parse(probe);
    assert.equal(c.host, '10.9.8.7');
    assert.equal(c.port, 8123);
    assert.equal(c.url, 'https://cairn-demo.alwaysdata.net');
    assert.equal(c.proxy, true);
    assert.equal(c.secure, true);
    assert.equal(c.cap, 600 * 1024 * 1024);
    assert.equal(c.up, 5 * 1024 * 1024);
  });

  it('honours --out, --max-data-mb and --max-upload-mb, and never overwrites the source', () => {
    const { dir, src } = setup();
    const out = path.join(dir, 'custom.env');
    assert.equal(run(src, 'https://x.example.net', '--out', out, '--max-data-mb', '40', '--max-upload-mb', '2').code, 0);
    const env = parse(fs.readFileSync(out, 'utf8'));
    assert.equal(env.MAX_DATA_MB, '40');
    assert.equal(env.MAX_UPLOAD_MB, '2');
    assert.equal(fs.readFileSync(src, 'utf8'), SOURCE, 'the source file must stay untouched');
    const same = run(src, 'https://x.example.net', '--out', src);
    assert.equal(same.code, 2);
    assert.equal(fs.readFileSync(src, 'utf8'), SOURCE);
  });

  it('refuses addresses a public server cannot use', () => {
    const { src, out } = setup();
    for (const bad of ['http://x.example.net', ['https://user:pw', 'x.example.net'].join('@'), 'https://x.example.net/app', 'https://localhost', 'ftp://x.example.net']) {
      const r = run(src, bad);
      assert.equal(r.code, 2, `${bad} should be refused`);
      assert.ok(!fs.existsSync(out), 'nothing may be written for a refused address');
    }
    assert.equal(run(src).code, 2);
    assert.equal(run('/nonexistent/.env', 'https://x.example.net').code, 2);
    assert.equal(run(src, 'https://x.example.net', '--max-data-mb', 'lots').code, 2);
  });

  it('warns when the file holds no keys at all', () => {
    const { src } = setup('PORT=8787\nGROQ_API_KEY=\n');
    const r = run(src, 'https://x.example.net');
    assert.equal(r.code, 0);
    assert.match(r.out, /нет ни одного ключа/);
  });
});
