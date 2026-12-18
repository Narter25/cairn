// Isolated local fixtures, with no external providers or real user data.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { Client, startServer, ROOT } from './helpers.js';
import { cfg } from '../server/config.js';
import { issueCaptcha, checkCaptcha } from '../server/lib/captcha.js';
import { totp, consumeFactor } from '../server/lib/factors.js';
import { openVault, generateKey, defaultKey } from '../server/lib/vault.js';

function dir(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-security-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
async function fixture(t, captcha) {
  const app = await startServer({ env: { CAPTCHA_MODE: captcha, LOGIN_NOTICE: 'off' } });
  t.after(() => app.stop());
  return { app, client: new Client(app.base) };
}
function fromBase32(s) {
  const bits = [...s].map(c => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  return Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2)));
}
// The server may still be writing the newest local mail file, so a half-written file
// fails authentication. Retry briefly instead of failing the test on that race.
function mailCode(root) {
  for (let attempt = 0; ; attempt++) {
    try {
      const file = fs.readdirSync(path.join(root, 'outbox')).sort().at(-1);
      const eml = openVault(root).readSync(path.join(root, 'outbox', file)).toString();
      const plain = eml.split('Content-Transfer-Encoding: base64\r\n\r\n')[1].split('\r\n--')[0];
      return Buffer.from(plain, 'base64').toString().match(/\b\d{6}\b/)[0];
    } catch (e) {
      if (attempt >= 40) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}
const credentials = { username: 'testfactor', password: 'a-long-test-password' };
const registration = { ...credentials, birth: '2008-05-04', email: 'testfactor@example.org' };

describe('account protection', () => {
  it('uses the six-digit RFC 6238 vector and consumes a time step once', () => {
    const key = Buffer.from('12345678901234567890');
    const f = { key: key.toString('hex'), last: -1 };
    assert.equal(totp(key, 1), '287082');
    assert.equal(consumeFactor(f, '287082', false, 59000), true);
    assert.equal(consumeFactor(f, '287082', false, 59000), false);
    assert.equal(consumeFactor(f, totp(key, 4), false, 59000), false);
  });

  it('binds a CAPTCHA to its action and client, uses it once and enforces expiry', t => {
    const mode = cfg.captcha;
    cfg.captcha = 'auto'; t.after(() => { cfg.captcha = mode; });
    const random = crypto.randomInt;
    t.mock.method(crypto, 'randomInt', (...args) => args[0] === 1000000 ? 123 : random(...args));
    const { id, image, audio } = issueCaptcha('a', 'register', 'ru');
    const wav = Buffer.from(audio, 'base64');
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
    assert.equal(wav.readUInt32LE(40), wav.length - 44);
    assert.ok(wav.length > 36000 && wav.length < 96000);
    assert.match(image, /^data:image\/png;base64,/);
    const check = (ip, purpose, handle = id) => checkCaptcha(ip, purpose, { id: handle, answer: '000123' });
    assert.throws(() => check('b', 'register'));
    assert.throws(() => check('a', 'forgot'));
    check('a', 'register');
    assert.throws(() => check('a', 'register'));
    const other = issueCaptcha('a', 'forgot');
    const time = Date.now();
    t.mock.method(Date, 'now', () => time + 181000);
    assert.throws(() => check('a', 'forgot', other.id));
  });

  it('requires CAPTCHA on signup, recovery and after three failed sign-ins', async t => {
    const { client: c } = await fixture(t, 'auto');
    assert.equal((await c.post('/api/auth/register', registration)).data.error.code, 'captcha_required');
    assert.equal((await c.post('/api/auth/forgot', { identifier: registration.username })).data.error.code, 'captcha_required');
    const captcha = (await c.post('/api/auth/captcha', { purpose: 'forgot' })).data;
    assert.deepEqual(Object.keys(captcha).sort(), ['audio', 'id', 'image']);
    const attempt = { captcha: { id: captcha.id, answer: 'invalid' } };
    assert.equal((await c.post('/api/auth/forgot', attempt)).data.error.code, 'captcha_invalid');
    assert.equal((await c.post('/api/auth/forgot', attempt)).data.error.code, 'captcha_required');
    for (let i = 0; i < 3; i++) assert.equal((await c.post('/api/auth/login', credentials)).status, 401);
    assert.equal((await c.post('/api/auth/login', credentials)).data.error.code, 'captcha_required');
    assert.match(c.cookie, /^cairn_captcha=/);
  });

  it('can require CAPTCHA from the first sign-in and never returns a secret in session features', async t => {
    const { client: c } = await fixture(t, 'always');
    const session = (await c.get('/api/session')).data;
    assert.equal(session.features.captcha, 'always');
    assert.equal(session.user, null);
    assert.ok(!('dataKeyFile' in session.features) && !('backupKeyFile' in session.features));
    assert.equal((await c.post('/api/auth/login', credentials)).data.error.code, 'captcha_required');
    assert.equal((await c.post('/api/auth/captcha', { purpose: 'unknown' })).status, 400);
    assert.doesNotMatch(c.cookie, /cairn_sid=/);
  });

  it('invalidates refreshed challenges and binds answers to the issuing browser behind a shared IP', async t => {
    const { app, client: c } = await fixture(t, 'auto');
    const other = new Client(app.base);
    const issue = () => c.post('/api/auth/captcha', { purpose: 'forgot', lang: 'ru' });
    const first = await issue(), next = await issue();
    const attempt = (client, id) => client.post('/api/auth/forgot', { captcha: { id, answer: 'invalid' } });
    assert.equal((await attempt(c, first.data.id)).data.error.code, 'captcha_required');
    assert.equal((await attempt(other, next.data.id)).data.error.code, 'captcha_required');
    assert.equal((await attempt(c, next.data.id)).data.error.code, 'captcha_invalid');
    for (let i = 0; i < 4; i++) {
      const current = await issue();
      assert.equal((await attempt(c, current.data.id)).data.error.code, 'captcha_invalid');
    }
    assert.equal((await issue()).status, 429);
  });

  it('keeps uploaded bytes and extracted text encrypted while serving byte ranges', async t => {
    const { app, client: c } = await fixture(t, 'off');
    const { data: { user } } = await c.post('/api/auth/register', registration);
    await c.post('/api/auth/verify', { code: mailCode(app.dir) });
    const text = 'confidential demonstration text '.repeat(4800);
    const upload = await c.call('POST', '/api/files?name=example.txt&mime=text/plain', Buffer.from(text));
    assert.equal(upload.status, 201);
    const id = upload.data.file.id;
    const disk = path.join(app.dir, 'uploads', user.id, id);
    for (const suffix of ['', '.txt', '.json']) {
      const sealed = fs.readFileSync(disk + suffix);
      assert.ok(!sealed.includes('confidential demonstration') && !sealed.includes('example.txt'));
    }
    const response = await c.raw('GET', '/api/files/' + id, null, { Range: 'bytes=65000-67000' });
    assert.equal(response.status, 206);
    assert.equal(await response.text(), text.slice(65000, 67001));
  });

  it('protects setup, revokes old sessions, survives password reset and consumes recovery codes once', async t => {
    const { app, client: c } = await fixture(t, 'off');
    const login = new Client(app.base);
    assert.equal((await c.post('/api/auth/register', registration)).status, 201);
    assert.equal((await c.post('/api/me/2fa/setup', credentials)).status, 403);
    assert.equal((await c.post('/api/auth/verify', { code: mailCode(app.dir) })).status, 200);
    assert.equal((await login.post('/api/auth/login', credentials)).status, 200);
    assert.equal((await c.post('/api/me/2fa/setup', { password: 'wrong' })).status, 403);
    const setup = await c.post('/api/me/2fa/setup', credentials);
    assert.equal(setup.status, 200);
    assert.equal(setup.headers.get('cache-control'), 'no-store');
    const { secret, recoveryCodes } = setup.data;
    const key = fromBase32(secret);
    const code = totp(key, Math.floor(Date.now() / 30000));
    const enable = { action: 'enable', code };
    assert.equal((await login.post('/api/me/2fa', enable)).status, 400);
    assert.equal((await c.post('/api/me/2fa', { ...enable, code: 'bad' })).status, 403);
    const enabled = await c.post('/api/me/2fa', enable);
    assert.equal(enabled.data.user.twoFactor, true);
    assert.ok(!JSON.stringify(enabled.data).includes(secret) && !('factor' in enabled.data.user));
    assert.equal((await login.get('/api/me')).status, 401);
    login.cookie = '';
    assert.equal((await login.post('/api/auth/login', credentials)).data.error.code, 'factor_required');
    assert.equal((await login.post('/api/auth/login', { ...credentials, factor: code })).data.error.code, 'bad_factor');
    assert.equal(login.cookie, '');
    const next = totp(key, Math.floor(Date.now() / 30000) + 1);
    assert.equal((await login.post('/api/auth/login', { ...credentials, factor: next })).status, 200);
    const identifier = credentials.username;
    await c.post('/api/auth/forgot', { identifier });
    let reset;
    for (let i = 0; i < 30; i++) {
      if (fs.readdirSync(path.join(app.dir, 'outbox')).length >= 2) { reset = mailCode(app.dir); break; }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const password = 'new-test-password';
    assert.equal((await c.post('/api/auth/reset', { identifier, code: reset, password })).status, 200);
    const after = new Client(app.base), sign = factor => after.post('/api/auth/login', { username: identifier, password, factor });
    assert.equal((await sign()).data.error.code, 'factor_required');
    assert.equal((await sign(recoveryCodes[0])).status, 200);
    await after.post('/api/auth/logout');
    assert.equal((await sign(recoveryCodes[0])).data.error.code, 'bad_factor');
    assert.equal((await sign(recoveryCodes[1])).status, 200);
    const disable = { action: 'disable', password };
    assert.equal((await after.post('/api/me/2fa', disable)).status, 403);
    assert.equal((await after.post('/api/me/2fa', { ...disable, code: recoveryCodes[2] })).data.user.twoFactor, false);
  });
});

describe('encrypted storage and backups', () => {
  it('authenticates the key, file path, final record and ciphertext, including multi-block ranges', async t => {
    const root = dir(t), data = path.join(root, 'data'), file = path.join(data, 'users.json');
    const db = openVault(data, '', true), msg = crypto.randomBytes(150000);
    const sealed = db.seal(file, msg);
    assert.notDeepEqual(db.seal(file, msg), sealed);
    fs.writeFileSync(file, sealed);
    assert.deepEqual(db.readSync(file), msg);
    const parts = [];
    for await (const part of db.stream(file, { start: 65300, end: 67132, size: msg.length })) parts.push(part);
    assert.deepEqual(Buffer.concat(parts), msg.subarray(65300, 67133));
    const other = path.join(data, 'other');
    fs.copyFileSync(file, other);
    assert.throws(() => db.readSync(other));
    fs.writeFileSync(file, sealed.subarray(0, -1));
    assert.throws(() => db.readSync(file));
    sealed[75] ^= 1; fs.writeFileSync(file, sealed);
    assert.throws(() => db.readSync(file));
    const wrong = path.join(root, 'wrong.key');
    generateKey(wrong);
    assert.throws(() => openVault(data, wrong));
    fs.unlinkSync(defaultKey(data));
    assert.throws(() => openVault(data, '', true));
    assert.equal(fs.existsSync(defaultKey(data)), false);
  });

  it('migrates without replacing originals and restores a protected backup with a fresh storage key', t => {
    const root = dir(t), name = f => path.join(root, f);
    const old = name('old'), data = name('data'), backup = name('copy.cairn-backup'), target = name('restored');
    const key = name('backup.key');
    const cli = (source, k, ...args) => spawnSync(process.execPath, ['tools/admin.js', ...args], {
      cwd: ROOT, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATA_DIR: source, CAIRN_ENV_FILE: '/nonexistent', BACKUP_KEY_FILE: k, PORT: '0' }
    });
    fs.mkdirSync(old);
    const files = { 'users.json': JSON.stringify({ users: { one: { email: registration.email } } }),
      'secret.key': crypto.randomBytes(32).toString('hex'), 'chats/one/test.json': 'private chat',
      'uploads/one/test': crypto.randomBytes(180000) };
    for (const [rel, value] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(old, rel)), { recursive: true });
      fs.writeFileSync(path.join(old, rel), value);
    }
    fs.writeFileSync(path.join(old, 'sessions.json'), '{}');
    assert.throws(() => openVault(old, '', true));
    assert.equal(cli(old, '', 'keygen', key).status, 0);
    const migration = cli(old, key, 'encrypt-data', data);
    assert.equal(migration.status, 0, migration.stderr);
    assert.equal(fs.readFileSync(path.join(old, 'users.json'), 'utf8'), files['users.json']);
    const db = openVault(data);
    for (const [rel, value] of Object.entries(files)) {
      const file = path.join(data, rel);
      assert.deepEqual(db.readSync(file), Buffer.from(value));
      assert.ok(!fs.readFileSync(file).includes(value));
    }
    assert.notEqual(cli(data, '', 'backup', backup).status, 0);
    assert.notEqual(cli(data, defaultKey(data), 'backup', backup).status, 0);
    assert.equal(fs.existsSync(backup), false);
    const saved = cli(data, key, 'backup', backup);
    assert.equal(saved.status, 0, saved.stderr);
    assert.notEqual(cli(data, key, 'backup', backup).status, 0);
    const bytes = fs.readFileSync(backup);
    assert.ok(!bytes.includes(registration.email) && !bytes.includes(files['secret.key']));
    assert.equal(fs.statSync(backup).mode & 0o077, 0);
    const wrong = name('wrong.key');
    generateKey(wrong);
    assert.notEqual(cli(data, wrong, 'restore', backup, target).status, 0);
    assert.equal(fs.existsSync(target), false);
    const restored = cli(data, key, 'restore', backup, target);
    assert.equal(restored.status, 0, restored.stderr);
    assert.ok(!fs.readFileSync(defaultKey(target)).equals(fs.readFileSync(defaultKey(data))));
    const copy = openVault(target);
    for (const [rel, value] of Object.entries(files)) assert.deepEqual(copy.readSync(path.join(target, rel)), Buffer.from(value));
    assert.equal(fs.existsSync(path.join(target, 'sessions.json')), false);
    bytes[100] ^= 1; fs.writeFileSync(backup, bytes);
    assert.notEqual(cli(data, key, 'restore', backup, name('damaged')).status, 0);
    assert.equal(fs.existsSync(name('damaged')), false);
  });
});

describe('offline administration', () => {
  function fixture(t) {
    const root = dir(t), data = path.join(root, 'legacy'), key = path.join(root, 'archive.key');
    const file = name => path.join(data, name);
    const cli = (...args) => spawnSync(process.execPath, ['tools/admin.js', ...args], {
      cwd: ROOT, encoding: 'utf8', env: { HOME: root, PATH: process.env.PATH, CAIRN_ENV_FILE: '/nonexistent',
        DATA_DIR: data, BACKUP_KEY_FILE: key, PORT: '0' }
    });
    const run = (...args) => {
      const result = cli(...args);
      assert.equal(result.status, 0, result.stderr);
      return result.stdout;
    };
    fs.mkdirSync(data);
    generateKey(key);
    const users = { a: { id: 'a', username: 'Alice', pass: 'unchanged', factor: { last: 1 }, pendingEmail: 'pending@example.org' },
      b: { id: 'b', username: 'Bob', factor: { last: 2 } } };
    const now = Date.now(), active = { uid: 'a', createdAt: now - 100, lastSeen: now, exp: now + 86400000 };
    const sessions = { ['1'.repeat(64)]: active, ['2'.repeat(64)]: { ...active, uid: 'b' },
      ['3'.repeat(64)]: { ...active, exp: now - 50 }, ['4'.repeat(64)]: { ...active, uid: 'missing' }, invalid: active };
    fs.writeFileSync(file('secret.key'), crypto.randomBytes(32).toString('hex'));
    fs.writeFileSync(file('users.json'), JSON.stringify({ users }));
    fs.writeFileSync(file('sessions.json'), JSON.stringify({ s: sessions }));
    const archive = path.join(root, 'original.cairn-backup');
    const keydir = path.join(root, '.config/cairn/keys');
    const storage = () => path.join(keydir, fs.readdirSync(keydir)[0]);
    const db = () => openVault(data, storage());
    const read = name => JSON.parse(db().readSync(file(name)));
    return { data, key, file, cli, run, archive, root, storage, db, read };
  }
  it('switches in place only after verification, preserving valid sessions without restoring revoked ones', t => {
    const { data, key, file, cli, run, archive, root, storage, read } = fixture(t);
    assert.notEqual(cli('migrate', archive, '--force').status, 0);
    run('migrate', archive);
    assert.equal(fs.existsSync(data + '.key'), false);
    assert.equal(fs.statSync(storage()).mode & 0o077, 0);
    assert.equal(fs.statSync(path.dirname(storage())).mode & 0o077, 0);
    assert.deepEqual(Object.keys(read('sessions.json').s), ['1'.repeat(64), '2'.repeat(64)]);
    assert.equal(fs.readFileSync(file('sessions.json')).includes('lastSeen'), false);
    assert.ok(fs.readdirSync(root).some(n => n.startsWith('legacy.cairn-rollback-')));
    const previous = fs.readFileSync(file('users.json'));
    run('migrate', archive);
    assert.deepEqual(fs.readFileSync(file('users.json')), previous);
    const restored = path.join(root, 'restored');
    run('restore', archive, restored);
    assert.equal(fs.existsSync(path.join(restored, 'sessions.json')), false);
    assert.ok(!fs.readFileSync(key).equals(fs.readFileSync(storage())));
  });

  it('retains the original directory on migration failure and refuses startup during an interrupted swap', t => {
    const { data, file, cli, archive } = fixture(t);
    fs.writeFileSync(file('sessions.json'), '{');
    const before = fs.readFileSync(file('users.json'));
    assert.notEqual(cli('migrate', archive).status, 0);
    assert.deepEqual(fs.readFileSync(file('users.json')), before);
    assert.equal(fs.existsSync(file('.cairn-v1')), false);
    assert.equal(fs.existsSync(data + '.cairn-migrating'), false);
    fs.writeFileSync(data + '.cairn-migrating', 'locked');
    fs.renameSync(data, data + '-old');
    assert.throws(() => openVault(data, '', true), /interrupted/);
    assert.equal(fs.existsSync(data), false);
  });

  it('preserves the original key of an already encrypted installation', t => {
    const root = dir(t), data = path.join(root, 'legacy'), key = data + '.key';
    generateKey(key);
    const old = openVault(data, key, true), file = path.join(data, 'example');
    fs.writeFileSync(file, old.seal(file, 'original'));
    assert.equal(openVault(data).readSync(file).toString(), 'original');
    const move = (...args) => spawnSync(process.execPath, ['tools/admin.js', 'relocate-key', ...args], {
      env: { HOME: process.env.HOME, PATH: process.env.PATH, DATA_DIR: data, PORT: '0', CAIRN_ENV_FILE: '/nonexistent' }
    });
    assert.notEqual(move().status, 0);
    assert.ok(fs.existsSync(key));
    assert.equal(move('--confirm').status, 0);
    assert.equal(fs.existsSync(key), false);
    assert.equal(openVault(data).readSync(file).toString(), 'original');
  });

  it('recovers both working keys offline and rejects a corrupted envelope without overwriting files', t => {
    const { data, key, cli, run, archive, root, storage } = fixture(t);
    run('migrate', archive);
    const pair = path.join(root, 'pair'), out = path.join(root, 'recovered'), box = path.join(root, 'sealed.cairn-keys');
    const priv = path.join(pair, 'private.pem'), pub = path.join(pair, 'public.pem');
    run('recovery-keygen', pair);
    assert.equal(fs.statSync(priv).mode & 0o077, 0);
    assert.notEqual(cli('backup-keys', priv, box).status, 0);
    run('backup-keys', pub, box);
    assert.notEqual(cli('backup-keys', pub, box).status, 0);
    const bytes = fs.readFileSync(box);
    assert.ok(!bytes.includes(fs.readFileSync(key)) && !bytes.includes(fs.readFileSync(storage())));
    run('recover-keys', box, priv, out);
    assert.notEqual(cli('recover-keys', box, priv, out).status, 0);
    assert.deepEqual(fs.readFileSync(path.join(out, 'archive.key')), fs.readFileSync(key));
    assert.deepEqual(fs.readFileSync(path.join(out, 'data.key')), fs.readFileSync(storage()));
    openVault(data, path.join(out, 'data.key'));
    bytes[10] ^= 1;
    fs.writeFileSync(box, bytes);
    const bad = path.join(root, 'bad');
    assert.notEqual(cli('recover-keys', box, priv, bad).status, 0);
    assert.equal(fs.existsSync(bad), false);
  });

  it('requires explicit offline 2FA reset and revokes sessions and outstanding codes only for the target', t => {
    const { run, cli, archive, file, db, read } = fixture(t);
    run('migrate', archive);
    const codes = { 'reset:a': {}, 'emailchg:a': {}, 'verify:a': {}, 'reset:b': {} };
    fs.writeFileSync(file('challenges.json'), db().seal(file('challenges.json'), JSON.stringify({ c: codes })));
    assert.notEqual(cli('reset-2fa', 'Alice').status, 0);
    assert.notEqual(cli('reset-2fa', 'Alice', '--confirm', '--force').status, 0);
    assert.ok(read('users.json').users.a.factor);
    run('reset-2fa', 'Alice', '--confirm');
    const { a, b } = read('users.json').users;
    assert.equal(a.factor, undefined);
    assert.ok(a.factorResetAt && !a.pendingEmail && b.factor);
    assert.equal(a.pass, 'unchanged');
    assert.deepEqual(Object.keys(read('sessions.json').s), ['2'.repeat(64)]);
    assert.deepEqual(Object.keys(read('challenges.json').c), ['reset:b']);
    assert.notEqual(cli('reset-2fa', 'Alice', '--confirm').status, 0);
  });
});
