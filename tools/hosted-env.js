#!/usr/bin/env node
// Cairn hosted-env: превращает ваш рабочий .env (с ключами) в .env для сервера на хостинге. Руками править ничего не нужно.
//
//   node tools/hosted-env.js ~/cairn/.env https://имя.alwaysdata.net
//   node tools/hosted-env.js ~/cairn/.env https://имя.alwaysdata.net --out ~/hosted.env --max-data-mb 600 --max-upload-mb 5
//
// Что меняется: PUBLIC_URL (адрес сайта), TRUST_PROXY=1 (перед сервером стоит прокси хостинга), MAX_DATA_MB и MAX_UPLOAD_MB
// (дисковые ограничения бесплатного тарифа), TERMUX_NOTIFY=0. Что убирается: HOST, PORT, IP, DATA_DIR, TLS_CERT, TLS_KEY
// (адрес и порт назначает хостинг, данные лежат внутри папки проекта, HTTPS обеспечивает хостинг).
// Всё остальное (ключи, почта, голос) переносится строка в строку. Исходный файл не меняется.
//
// Результат по умолчанию кладётся рядом с исходным файлом под именем .env.hosted (права 600; Git его игнорирует).
// Ключи не печатаются никогда: сообщения содержат только имена настроек.
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : null; };
const positional = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));

if (!positional.length || args.includes('--help') || args.includes('-h')) {
  console.log(`Cairn hosted-env: .env для хостинга из вашего рабочего .env

  node tools/hosted-env.js ПУТЬ/К/.env https://имя.alwaysdata.net [--out ФАЙЛ] [--max-data-mb 600] [--max-upload-mb 5]

Результат по умолчанию: .env.hosted рядом с исходным файлом. Ключи не печатаются.`);
  process.exit(positional.length ? 0 : 2);
}
const fail = (msg) => { console.error(`✗ ${msg}`); process.exit(2); };

const [source, rawUrl] = positional;
if (!rawUrl) fail('Не указан адрес сайта. Пример: node tools/hosted-env.js ~/cairn/.env https://имя.alwaysdata.net');
if (!fs.existsSync(source)) fail(`Файл не найден: ${source}`);

let origin;
try {
  const u = new URL(/^[a-z]+:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
  if (u.protocol !== 'https:') throw new Error('https');
  if (u.username || u.password || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) throw new Error('shape');
  if (!u.hostname.includes('.')) throw new Error('host');
  origin = u.origin;
} catch { fail('Адрес сайта должен быть вида https://имя.alwaysdata.net (только https, без пути, логина и пароля).'); }

const num = (name, dflt) => {
  const v = opt(name);
  if (v === null) return dflt;
  if (!/^\d{1,5}$/.test(v)) fail(`--${name} — целое число мегабайт, например ${dflt}`);
  return v;
};
const SET = {
  PUBLIC_URL: origin,
  TRUST_PROXY: '1',
  MAX_DATA_MB: num('max-data-mb', '600'),
  MAX_UPLOAD_MB: num('max-upload-mb', '5'),
  TERMUX_NOTIFY: '0'
};
const DROP = new Set(['HOST', 'PORT', 'IP', 'DATA_DIR', 'DATA_KEY_FILE', 'BACKUP_KEY_FILE', 'TLS_CERT', 'TLS_KEY']);

const out = path.resolve(opt('out') || path.join(path.dirname(path.resolve(source)), '.env.hosted'));
if (out === path.resolve(source)) fail('Результат нельзя записывать поверх исходного файла: укажите другой --out.');

const NAME = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;
const written = new Set(), replaced = new Set(), dropped = new Set(), added = [];
const lines = [];
const original = fs.readFileSync(source, 'utf8').replace(/^﻿/, '').split(/\r?\n/);
if (original[original.length - 1] === '') original.pop();

for (const line of original) {
  const m = NAME.exec(line);
  if (!m || line.trim().startsWith('#')) { lines.push(line); continue; }
  const name = m[1];
  if (Object.hasOwn(SET, name)) {
    if (!written.has(name)) { lines.push(`${name}=${SET[name]}`); written.add(name); replaced.add(name); }  // первая строка заменена, повторы выбрасываем
    continue;
  }
  if (DROP.has(name)) { dropped.add(name); continue; }
  lines.push(line);
}
for (const name of Object.keys(SET)) if (!written.has(name)) added.push(name);
if (added.length) {
  lines.push('', '# ── Хостинг (добавлено tools/hosted-env.js) ──');
  for (const name of added) lines.push(`${name}=${SET[name]}`);
}
const text = [
  '# Создано tools/hosted-env.js из локального .env. Содержит секреты: не публиковать, не пересылать, не показывать.',
  ...lines
].join('\n') + '\n';

fs.writeFileSync(out, text, { mode: 0o600 });
fs.chmodSync(out, 0o600);

// ───────────── отчёт: только имена ─────────────
const keyNames = [], emptyKeys = [];
let transport = '', smtpHost = false;
for (const line of lines) {
  const m = NAME.exec(line);
  if (!m || line.trim().startsWith('#')) continue;
  let v = m[2].trim();
  v = /^(["'])(.*)\1/.test(v) ? v.replace(/^(["'])(.*)\1.*$/, '$2') : v.replace(/\s+#.*$/, '');
  if (/(^|_)API_KEY$/.test(m[1])) (v ? keyNames : emptyKeys).push(m[1]);
  if (m[1] === 'MAIL_TRANSPORT') transport = v.toLowerCase();
  if (m[1] === 'SMTP_HOST' && v) smtpHost = true;
}
console.error(`✓ Готово: ${out} (права 600)`);
console.error(`  заменено: ${[...replaced].join(', ') || '—'}${added.length ? `; добавлено: ${added.join(', ')}` : ''}`);
console.error(`  убрано: ${[...dropped].join(', ') || '—'}`);
console.error(`  ключей с значением: ${keyNames.length}${keyNames.length ? ` (${keyNames.join(', ')})` : ''}`);
if (!keyNames.length) console.error('  ! В исходном файле нет ни одного ключа: серверу будет нечем отвечать. Проверьте, тот ли файл вы указали.');
if ((transport === 'smtp' || transport === '') && smtpHost) console.error('  ! Почта идёт через SMTP. На хостинге исходящие SMTP-соединения могут быть закрыты: после запуска проверьте командой «npm run doctor -- --mail ваш@адрес». Запасной вариант: MAIL_TRANSPORT=brevo (docs/HOSTING.md).');
if (!smtpHost && !/^(brevo|resend|file)$/.test(transport)) console.error('  ! Почта не настроена: без неё никто не сможет подтвердить регистрацию (docs/HOSTING.md, раздел «Почта»).');
