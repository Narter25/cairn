// tools/telegram-setup.js against a pretend Telegram: it must write the settings, bind the webhook, set the English profile,
// and never print the token or the secret.   node --test test/telegram-setup.test.js
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { freePort } from './helpers.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = '123456789:AAHtestTOKENtestTOKENtestTOKEN_12345';
const profile = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/telegram/profile.json'), 'utf8'));

const log = [];
let server; let port;
before(async () => {
  port = await freePort();
  server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (d) => chunks.push(d));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      if (req.url === '/api/telegram/webhook') { res.writeHead(401); return res.end('{}'); }       // the site answering like the real route does
      const ct = req.headers['content-type'] || '';
      const method = req.url.split('/')[2];
      log.push({ method, token: req.url.split('/')[1], json: ct.includes('json') ? JSON.parse(raw.toString() || '{}') : null, multipart: ct.startsWith('multipart/form-data'), size: raw.length });
      const bad = !req.url.includes(TOKEN);
      let result = true;
      if (method === 'getMe') result = { id: 123456789, is_bot: true, username: 'cairn_test_bot', first_name: 'Cairn Pay' };
      if (method === 'getUpdates') result = [{ update_id: 1, message: { chat: { type: 'private' }, from: { id: 4242, is_bot: false }, text: '/start' } }];
      if (method === 'getWebhookInfo') result = { url: `http://127.0.0.1:${port}/api/telegram/webhook`, pending_update_count: 0 };
      res.writeHead(bad ? 401 : 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(bad ? { ok: false, description: 'Unauthorized' } : { ok: true, result }));
    });
  }).listen(port, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
});
after(() => server.close());

const run = (env, ...args) => new Promise((resolve) => {
  const p = spawn(process.execPath, [path.join(ROOT, 'tools/telegram-setup.js'), ...args], { env: { ...process.env, CAIRN_TEST_TELEGRAM_BASE: `http://127.0.0.1:${port}`, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = ''; let stderr = '';
  p.stdout.on('data', (d) => { stdout += d; }); p.stderr.on('data', (d) => { stderr += d; });
  p.on('close', (code) => resolve({ code, stdout, stderr }));
});

describe('tools/telegram-setup.js', () => {
  it('has English profile texts inside Telegram\'s limits', () => {
    assert.ok(profile.name.length <= 64 && profile.about.length <= 120 && profile.description.length <= 512);
    for (const c of profile.commands) assert.ok(/^[a-z0-9_]{1,32}$/.test(c.command) && c.description.length <= 256);
    for (const u of profile.usernames) assert.ok(/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(u) && /bot$/i.test(u), `${u} is a valid bot username`);
    assert.ok(!/[\u0400-\u04FF]/.test(JSON.stringify(profile)), 'no Russian in the bot texts: they are English by design');
    assert.ok(fs.existsSync(path.join(ROOT, 'docs/telegram', profile.icon)));
  });

  it('sets everything up and keeps the secrets out of the output', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-setup-'));
    const envFile = path.join(dir, '.env');
    fs.writeFileSync(envFile, '# my settings\nPUBLIC_URL=https://example.alwaysdata.net\nGEMINI_API_KEY=keep-me\nPORT=9999\n');
    log.length = 0;
    const r = await run({ CAIRN_ENV_FILE: envFile, TELEGRAM_SETUP_TOKEN: TOKEN, TELEGRAM_SETUP_ADMIN_ID: '4242' }, '--yes');
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const env = fs.readFileSync(envFile, 'utf8');
    assert.match(env, /^# my settings$/m);
    assert.match(env, /^GEMINI_API_KEY=keep-me$/m);
    assert.match(env, /^PORT=9999$/m);
    assert.match(env, new RegExp(`^TELEGRAM_BOT_TOKEN=${TOKEN}$`, 'm'));
    assert.match(env, /^TELEGRAM_BOT_USERNAME=cairn_test_bot$/m);
    assert.match(env, /^TELEGRAM_ADMIN_ID=4242$/m);
    const secret = /^TELEGRAM_WEBHOOK_SECRET=(\S+)$/m.exec(env)?.[1];
    assert.ok(secret && secret.length >= 32);
    if (process.platform !== 'win32') assert.equal(fs.statSync(envFile).mode & 0o777, 0o600);
    assert.ok(!r.stdout.includes(TOKEN) && !r.stdout.includes(secret) && !r.stderr.includes(TOKEN), 'neither the token nor the secret is printed');

    const hook = log.find(c => c.method === 'setWebhook').json;
    assert.equal(hook.url, 'https://example.alwaysdata.net/api/telegram/webhook');
    assert.equal(hook.secret_token, secret);
    assert.ok(hook.allowed_updates.includes('pre_checkout_query') && hook.allowed_updates.includes('callback_query'));
    assert.equal(log.find(c => c.method === 'setMyName').json.name, profile.name);
    assert.equal(log.find(c => c.method === 'setMyDescription').json.description, profile.description);
    assert.equal(log.find(c => c.method === 'setMyShortDescription').json.short_description, profile.about);
    assert.deepEqual(log.find(c => c.method === 'setMyCommands').json.commands, profile.commands);
    const photo = log.find(c => c.method === 'setMyProfilePhoto');
    assert.ok(photo.multipart && photo.size > 10_000, 'the icon is uploaded');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('finds the owner\'s Telegram id from the Start message when it is not given', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-setup-'));
    const envFile = path.join(dir, '.env');
    fs.writeFileSync(envFile, 'PUBLIC_URL=https://example.alwaysdata.net\n');
    const r = await new Promise((resolve) => {
      const p = spawn(process.execPath, [path.join(ROOT, 'tools/telegram-setup.js'), '--no-profile'], { env: { ...process.env, CAIRN_TEST_TELEGRAM_BASE: `http://127.0.0.1:${port}`, CAIRN_ENV_FILE: envFile, TELEGRAM_SETUP_TOKEN: TOKEN }, stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = ''; p.stdout.on('data', (d) => { stdout += d; }); p.stderr.on('data', (d) => { stdout += d; });
      p.on('close', (code) => resolve({ code, stdout }));
      let step = 0;                    // answer each question when it appears, not on a timer (a slow phone starts the script late)
      p.stdout.on('data', () => {
        if (step === 0 && stdout.includes('Enter, когда нажали Start')) { step = 1; p.stdin.write('\n'); }          // "I pressed Start"
        else if (step === 1 && stdout.includes('Это вы?')) { step = 2; p.stdin.end('\n'); }                          // "yes, that is me"
      });
    });
    assert.equal(r.code, 0, r.stdout);
    assert.match(fs.readFileSync(envFile, 'utf8'), /^TELEGRAM_ADMIN_ID=4242$/m);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('refuses a wrong token and changes nothing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-setup-'));
    const envFile = path.join(dir, '.env');
    fs.writeFileSync(envFile, 'PUBLIC_URL=https://example.alwaysdata.net\n');
    const r = await run({ CAIRN_ENV_FILE: envFile, TELEGRAM_SETUP_TOKEN: '999999999:AAHwrongWRONGwrongWRONGwrongWRONG12' }, '--yes');
    assert.notEqual(r.code, 0);
    assert.match(r.stderr, /не принял токен/);
    assert.equal(fs.readFileSync(envFile, 'utf8'), 'PUBLIC_URL=https://example.alwaysdata.net\n');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('--check reports a healthy setup', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-setup-'));
    const envFile = path.join(dir, '.env');
    fs.writeFileSync(envFile, `PUBLIC_URL=http://127.0.0.1:${port}\nTELEGRAM_BOT_TOKEN=${TOKEN}\nTELEGRAM_BOT_USERNAME=cairn_test_bot\nTELEGRAM_WEBHOOK_SECRET=abcdefghijklmnopqrstuvwxyz0123456789\nTELEGRAM_ADMIN_ID=4242\n`);
    const r = await run({ CAIRN_ENV_FILE: envFile }, '--check');
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /webhook привязан/);
    assert.match(r.stdout, /сайт принимает запросы Telegram/);
    assert.ok(!r.stdout.includes(TOKEN));
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
