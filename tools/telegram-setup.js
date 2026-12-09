#!/usr/bin/env node
// Cairn: настройка платёжного Telegram-бота одной командой. Запускать на сервере (там, где лежит рабочий .env сайта):
//
//   ssh -t alwaysdata 'cd cairn && node tools/telegram-setup.js'        первая настройка (токен спросит скрыто)
//   ssh -t alwaysdata 'cd cairn && node tools/telegram-setup.js --check'  проверка: бот, webhook, ответ сайта
//   node tools/telegram-setup.js --webhook-only                          только заново привязать webhook (сменился адрес сайта)
//
// Что делает: проверяет токен у Telegram, находит ваш Telegram ID (вы нажимаете Start у бота), создаёт секрет webhook,
// записывает TELEGRAM_* в .env (права 600, остальные строки не трогает), привязывает webhook к PUBLIC_URL и выставляет
// профиль бота: имя, описание, «Что умеет этот бот?», команды и иконку (тексты и иконка лежат в docs/telegram/).
// Токен и секрет нигде не печатаются. После настройки перезапустите сайт: .env читается только при запуске.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENV_FILE = process.env.CAIRN_ENV_FILE || path.join(ROOT, '.env');
const API = (process.env.CAIRN_TEST_TELEGRAM_BASE || 'https://api.telegram.org').replace(/\/+$/, '');
const args = process.argv.slice(2);
const has = (f) => args.includes(`--${f}`);
const yes = has('yes') || has('y');

if (has('help') || has('h')) {
  console.log(`Cairn: настройка платёжного Telegram-бота

  node tools/telegram-setup.js              настроить (токен спросит скрыто)
  node tools/telegram-setup.js --check      проверить бота, webhook и ответ сайта
  node tools/telegram-setup.js --webhook-only   заново привязать webhook (сменился адрес сайта)
  --no-profile    не менять имя, описание, команды и иконку бота
  --yes           не задавать вопросов (токен берётся из TELEGRAM_SETUP_TOKEN, ваш ID из TELEGRAM_SETUP_ADMIN_ID)`);
  process.exit(0);
}

const out = (s = '') => console.log(s);
const ok = (s) => out(`  ✓ ${s}`);
const warn = (s) => out(`  ! ${s}`);
const die = (s) => { console.error(`\n✗ ${s}\n`); process.exit(1); };

// ───────────── .env: читаем и меняем только нужные строки ─────────────
function readEnv() {
  if (!fs.existsSync(ENV_FILE)) return { lines: [], map: {} };
  const lines = fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/);
  const map = {};
  for (const l of lines) { const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(l); if (m && !l.trim().startsWith('#')) map[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2'); }
  return { lines, map };
}
function writeEnv(lines, values) {
  const done = new Set();
  const next = lines.map((l) => {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(l);
    if (m && m[1] in values && !l.trim().startsWith('#')) { done.add(m[1]); return `${m[1]}=${values[m[1]]}`; }
    return l;
  });
  while (next.length && next.at(-1) === '') next.pop();
  const missing = Object.keys(values).filter((k) => !done.has(k));
  if (missing.length) { next.push('', '# Платные тарифы за звёзды Telegram (tools/telegram-setup.js, docs/BILLING.md)'); for (const k of missing) next.push(`${k}=${values[k]}`); }
  const tmp = `${ENV_FILE}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${next.join('\n')}\n`, { mode: 0o600 });
  fs.renameSync(tmp, ENV_FILE);
  try { fs.chmodSync(ENV_FILE, 0o600); } catch { /* not every file system has modes */ }
}

// ───────────── Telegram ─────────────
let TOKEN = '';
async function call(method, body = {}) {
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  let res;
  try {
    res = await fetch(`${API}/bot${TOKEN}/${method}`, { method: 'POST', headers: isForm ? undefined : { 'Content-Type': 'application/json' }, body: isForm ? body : JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  } catch (e) { throw new Error(`нет связи с Telegram (${e.cause?.code || e.name})`); }
  let j = null; try { j = await res.json(); } catch { /* not JSON */ }
  if (!res.ok || !j?.ok) throw new Error(j?.description || `ответ ${res.status}`);
  return j.result;
}

// ───────────── вопросы ─────────────
function ask(question, { secret = false } = {}) {
  return new Promise((resolve) => {
    if (!secret || !process.stdin.isTTY) {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      rl.question(question, (a) => { rl.close(); resolve(a.trim()); });
      return;
    }
    process.stdout.write(question);
    const stdin = process.stdin;
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
    let buf = '';
    const onData = (chunk) => {
      for (const c of chunk) {
        if (c === '\r' || c === '\n') { stdin.setRawMode(false); stdin.pause(); stdin.off('data', onData); process.stdout.write('\n'); return resolve(buf.trim()); }
        if (c === '\u0003') { process.stdout.write('\n'); process.exit(130); }
        if (c === '\u007f' || c === '\b') buf = buf.slice(0, -1); else buf += c;
      }
    };
    stdin.on('data', onData);
  });
}

// ───────────── шаги ─────────────
const publicUrl = (env) => {
  const raw = (process.env.PUBLIC_URL || env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (!/^https:\/\/[^/\s]+\.[^/\s]+$/i.test(raw) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(raw)) return '';
  return raw;
};

async function findOwnerId() {
  try { await call('deleteWebhook', { drop_pending_updates: false }); } catch { /* none set yet */ }
  const updates = await call('getUpdates', { timeout: 0, allowed_updates: ['message'] });
  const mine = updates.filter((u) => u.message?.chat?.type === 'private' && u.message.from && !u.message.from.is_bot);
  return mine.length ? String(mine.at(-1).message.from.id) : '';
}

async function setProfile(profile) {
  const steps = [
    ['имя бота', () => call('setMyName', { name: profile.name })],
    ['«Что умеет этот бот?» (описание)', () => call('setMyDescription', { description: profile.description })],
    ['короткое описание (About)', () => call('setMyShortDescription', { short_description: profile.about })],
    ['команды', () => call('setMyCommands', { commands: profile.commands })]
  ];
  for (const [what, fn] of steps) {
    try { await fn(); ok(what); } catch (e) { warn(`${what}: не удалось (${e.message}). Это можно задать вручную в @BotFather: docs/BILLING.md, раздел «Профиль бота»`); }
  }
  const iconPath = path.join(ROOT, 'docs', 'telegram', profile.icon || 'bot-icon.jpg');
  try {
    const fd = new FormData();
    fd.append('photo', JSON.stringify({ type: 'static', photo: 'attach://icon' }));
    fd.append('icon', new Blob([fs.readFileSync(iconPath)], { type: 'image/jpeg' }), 'icon.jpg');
    await call('setMyProfilePhoto', fd);
    ok('иконка бота');
  } catch (e) { warn(`иконка: не удалось (${e.message}). Задайте вручную: @BotFather → /setuserpic → файл docs/telegram/bot-icon.png`); }
}

async function check(env) {
  TOKEN = env.TELEGRAM_BOT_TOKEN || '';
  out('Проверка платёжного бота\n');
  const need = ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_BOT_USERNAME', 'TELEGRAM_WEBHOOK_SECRET'];
  const lacking = need.filter((k) => !env[k]);
  if (lacking.length) die(`В .env не хватает: ${lacking.join(', ')}. Запустите настройку: node tools/telegram-setup.js`);
  ok('.env: токен, имя бота и секрет заданы');
  if (!env.TELEGRAM_ADMIN_ID) warn('TELEGRAM_ADMIN_ID не задан: вопросы по платежам и команды владельца (/grant, /refund) работать не будут');
  let me;
  try { me = await call('getMe'); ok(`Telegram знает бота @${me.username}`); } catch (e) { die(`Telegram не принял токен: ${e.message}`); }
  if (me.username.toLowerCase() !== env.TELEGRAM_BOT_USERNAME.toLowerCase()) warn(`TELEGRAM_BOT_USERNAME в .env (${env.TELEGRAM_BOT_USERNAME}) не совпадает с настоящим именем бота (${me.username})`);
  const base = publicUrl(env);
  const want = base ? `${base}/api/telegram/webhook` : '';
  try {
    const w = await call('getWebhookInfo');
    if (!w.url) warn('webhook не привязан: node tools/telegram-setup.js --webhook-only');
    else if (want && w.url !== want) warn(`webhook смотрит не туда (${new URL(w.url).host}); нужен ${new URL(want).host}: node tools/telegram-setup.js --webhook-only`);
    else ok(`webhook привязан (${new URL(w.url).host})`);
    if (w.last_error_message) warn(`последняя ошибка доставки Telegram → сайт: «${w.last_error_message}»${w.last_error_date ? `, ${new Date(w.last_error_date * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC` : ''}`);
    if (w.pending_update_count) warn(`в очереди Telegram ждут ${w.pending_update_count} необработанных событий`);
    else ok('очередь Telegram пуста');
  } catch (e) { warn(`getWebhookInfo: ${e.message}`); }
  if (want) {
    try {
      const r = await fetch(want, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(15_000) });
      if (r.status === 401) ok('сайт принимает запросы Telegram (без секрета отвечает 401, как и должен)');
      else if (r.status === 404) warn('сайт ответил 404: платные тарифы на сервере выключены или работает старая версия. Перезапустите сайт после обновления.');
      else warn(`сайт ответил неожиданно: ${r.status}`);
    } catch (e) { warn(`сайт по адресу ${base} не отвечает (${e.cause?.code || e.name})`); }
  } else warn('PUBLIC_URL не задан в .env: не с чем сверить webhook');
  out('\nГотово.');
}

async function main() {
  const { lines, map: env } = readEnv();
  if (has('check')) return check(env);

  const base = publicUrl(env);
  if (!base) die('В .env не задан PUBLIC_URL (адрес сайта вида https://имя.alwaysdata.net). Добавьте его и запустите команду снова.');
  const profile = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'telegram', 'profile.json'), 'utf8'));

  out('Настройка платёжного Telegram-бота\n');
  TOKEN = (!has('new-token') && env.TELEGRAM_BOT_TOKEN) || process.env.TELEGRAM_SETUP_TOKEN || '';
  if (!TOKEN) {
    if (yes) die('Токен не задан: переменная TELEGRAM_SETUP_TOKEN пуста.');
    out('Токен бота выдаёт @BotFather после /newbot (вид 123456789:AA…). Он вводится скрыто и нигде не печатается.');
    TOKEN = await ask('Токен бота: ', { secret: true });
  }
  if (!/^\d{5,}:[\w-]{20,}$/.test(TOKEN)) die('Это не похоже на токен бота. Он выглядит как 123456789:AAH… (цифры, двоеточие, буквы).');
  let me;
  try { me = await call('getMe'); } catch (e) { die(`Telegram не принял токен: ${e.message}`); }
  if (!me.is_bot || !/bot$/i.test(me.username || '')) die('Токен принадлежит не боту.');
  ok(`бот найден: @${me.username}`);

  const values = {
    TELEGRAM_BOT_TOKEN: TOKEN,
    TELEGRAM_BOT_USERNAME: me.username,
    TELEGRAM_WEBHOOK_SECRET: env.TELEGRAM_WEBHOOK_SECRET && !has('new-secret') ? env.TELEGRAM_WEBHOOK_SECRET : crypto.randomBytes(32).toString('base64url')
  };

  if (!has('webhook-only') || !env.TELEGRAM_ADMIN_ID) {
    let admin = env.TELEGRAM_ADMIN_ID || process.env.TELEGRAM_SETUP_ADMIN_ID || '';
    if (!admin && !yes) {
      out('\nЧтобы вопросы по платежам и возвраты приходили вам, боту нужен ваш Telegram ID.');
      out(`Откройте @${me.username} в Telegram, нажмите Start (или отправьте любое сообщение). Потом нажмите Enter здесь.`);
      await ask('Enter, когда нажали Start (или Enter без этого, чтобы пропустить): ');
      try { admin = await findOwnerId(); } catch (e) { warn(`не удалось прочитать сообщения бота: ${e.message}`); }
      if (admin) {
        const a = await ask(`Найден ваш Telegram ID: ${admin}. Это вы? [Д/н] `);
        if (/^(н|n|no|нет)/i.test(a)) admin = '';
      } else warn('Сообщение боту не найдено. Можно настроить позже: добавьте TELEGRAM_ADMIN_ID=ваш_id в .env.');
    }
    if (admin) { if (!/^\d{3,15}$/.test(admin)) die('TELEGRAM_ADMIN_ID должен состоять только из цифр.'); values.TELEGRAM_ADMIN_ID = admin; ok('ваш Telegram ID сохранён'); }
  }

  writeEnv(lines, values);
  ok(`настройки записаны в ${path.basename(ENV_FILE)} (права 600)`);

  try {
    await call('setWebhook', { url: `${base}/api/telegram/webhook`, secret_token: values.TELEGRAM_WEBHOOK_SECRET, allowed_updates: ['message', 'callback_query', 'pre_checkout_query'], max_connections: 5, drop_pending_updates: false });
    ok(`webhook привязан к ${new URL(base).host}`);
  } catch (e) { die(`Telegram не принял webhook: ${e.message}. Адрес должен быть доступен из интернета по https.`); }

  if (!has('no-profile') && !has('webhook-only')) { out('\nПрофиль бота (на английском):'); await setProfile(profile); }

  out(`\nГотово. Осталось:
  1. Перезапустить сайт в панели alwaysdata (Web → Sites → кнопка перезапуска): настройки читаются при запуске.
  2. Проверить: node tools/telegram-setup.js --check
До перезапуска платные тарифы остаются выключенными: все модели доступны бесплатно.`);
}

main().catch((e) => die(e.message));
