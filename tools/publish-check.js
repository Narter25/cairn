#!/usr/bin/env node
// Cairn publish-check: проверка перед публикацией на GitHub и перед выпуском APK.
// Ищет то, чего не должно быть ни в публичном репозитории, ни в приложении: файлы .env, хранилища ключей подписи,
// содержимое папки data/, строки, похожие на ключи API, и личные адреса электронной почты.
//
//   npm run check:publish                            проверить проект (в git-репозитории — то, что попадёт в коммит)
//   node tools/publish-check.js --dir ПАПКА          проверить любую папку (сборка на GitHub так проверяет распакованный APK)
//   node tools/publish-check.js --env ~/cairn/.env   + искать в проверяемых файлах ТОЧНЫЕ значения ваших настоящих ключей и адресов
//                                                      из рабочего .env (самая надёжная проверка: она не зависит от формата ключа)
//
// Печатает только «файл:строка — какое правило сработало». Сами значения не печатаются никогда, поэтому вывод
// безопасно показывать и копировать. Код выхода 1, если что-то найдено; 2 — если запуск неверный.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(HERE, '..');
const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : null; };

if (flag('help') || flag('h') || args.includes('-h')) {
  console.log(`Cairn publish-check: проверка перед публикацией

  npm run check:publish                            проверить проект
  node tools/publish-check.js --dir ПАПКА          проверить любую папку (например, распакованный APK)
  node tools/publish-check.js --env ПУТЬ/К/.env    + искать точные значения ваших настоящих ключей из этого файла

Печатает «файл:строка — правило», но не сами значения. Код выхода 1, если что-то найдено.`);
  process.exit(0);
}
for (const f of ['dir', 'env']) {
  if (flag(f) && !opt(f)) { console.error(`--${f} требует значение. См. --help.`); process.exit(2); }
}
const DIR = opt('dir') ? path.resolve(opt('dir')) : PROJECT;
const ENV_FILE = opt('env') ? path.resolve(opt('env')) : null;
if (!fs.existsSync(DIR) || !fs.statSync(DIR).isDirectory()) { console.error(`Папка не найдена: ${DIR}`); process.exit(2); }
if (ENV_FILE && !fs.existsSync(ENV_FILE)) { console.error(`Файл не найден: ${ENV_FILE}`); process.exit(2); }

const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const green = paint(32), red = paint(31), dim = paint(2), bold = paint(1);

// ───────────── что проверяем ─────────────
// В git-репозитории — файлы, которые git сохранит в коммит (отслеживаемые и новые, но не игнорируемые);
// в обычной папке или при --dir — все файлы, кроме node_modules и .git.
function listFiles() {
  if (!opt('dir') && fs.existsSync(path.join(DIR, '.git'))) {
    try {
      const out = execFileSync('git', ['-C', DIR, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { maxBuffer: 256 << 20, stdio: ['ignore', 'pipe', 'ignore'] });
      const files = out.toString('utf8').split('\0').filter(Boolean).filter((p) => { try { fs.lstatSync(path.join(DIR, p)); return true; } catch { return false; } });
      return { files, via: 'git' };
    } catch { /* git недоступен: проверяем всё подряд */ }
  }
  const files = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full); else files.push(path.relative(DIR, full));
    }
  };
  walk(DIR);
  return { files, via: 'папка' };
}

// ───────────── правила ─────────────
// 1) Файлы, которых здесь быть не должно, по имени.
const NAME_RULES = [
  [/(^|\/)\.cairn-v1$/, () => true, 'папка с зашифрованными данными Cairn'],
  [/(^|\/)\.env(\.[^/]*)?$/, (p) => !/(^|\/)\.env\.example$/.test(p), 'файл с настройками и ключами (.env)'],
  [/\.(jks|keystore|p12|pfx|pem|key|ppk)$/i, () => true, 'файл с ключами или сертификатом'],
  [/(^|\/)id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/, () => true, 'ключ SSH'],
  [/(^|\/)local\.properties$/, () => true, 'local.properties (локальные пути и пароли сборки)'],
  [/(^|\/)config\/[^/]*\.local\.json$/, () => true, 'локальный файл настроек (*.local.json)'],
  [/(^|\/)(\.npmrc|\.netrc|\.git-credentials|credentials\.json|secrets?\.(json|ya?ml|env|txt))$/i, () => true, 'файл с учётными данными'],
  [/^data(-[A-Za-z0-9_]+)?\/(?!\.gitkeep$)/, () => true, 'содержимое папки с данными пользователей (data/)'],
  [/\.cairn-(rollback|staging)-[^/]+\//, () => true, 'рабочие данные при миграции'],
  [/^certs\//, () => true, 'содержимое папки certs/'],
  [/\.(log|tar\.gz|tgz|cairn-keys|cairn-migrating|cairn-backup(?:\..+\.tmp)?)$/i, () => true, 'журнал или архив'],
  [/(^|\/)\.gradle\//, () => true, 'кэш Gradle'],
  [/^android\/(app\/)?build\//, () => true, 'результаты сборки Android'], // только в корне проекта: в самом APK лежит служебный META-INF/com/android/build/…
  [/\.(apk|aab)$/i, () => true, 'готовый APK/AAB (его место — в релизах GitHub, не в репозитории)']
];

// 2) Строки, похожие на ключи. Длины взяты по настоящим форматам; заглушки вроде gsk_xxxxxxxx… и короткие тестовые значения не срабатывают.
const SHAPES = [
  ['похоже на ключ Groq', /\bgsk_[A-Za-z0-9]{40,}/g],
  ['похоже на ключ Google AI', /\bAIza[0-9A-Za-z_-]{35}/g],
  ['похоже на ключ NVIDIA', /\bnvapi-[A-Za-z0-9_-]{40,}/g],
  ['похоже на ключ вида sk-… (OpenAI, DeepSeek, OpenRouter, Anthropic)', /\bsk-[A-Za-z0-9_-]{30,}/g],
  ['похоже на ключ Cerebras', /\bcsk-[A-Za-z0-9]{40,}/g],
  ['похоже на ключ Brevo', /\bxkeysib-[A-Za-z0-9-]{40,}/g],
  ['похоже на ключ Resend', /\bre_[A-Za-z0-9]{6,}_[A-Za-z0-9]{20,}/g],
  ['похоже на ключ Tavily', /\btvly-[A-Za-z0-9-]{28,}/g],
  ['похоже на ключ Brave Search', /\bBSA[A-Za-z0-9_-]{25,}/g],
  ['похоже на токен Hugging Face', /\bhf_[A-Za-z0-9]{30,}/g],
  ['похоже на токен GitHub', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{50,})/g],
  ['похоже на токен Slack', /\bxox[abprs]-[A-Za-z0-9-]{20,}/g],
  ['похоже на ключ доступа AWS', /\bAKIA[0-9A-Z]{16}\b/g],
  ['похоже на токен JWT', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g],
  ['закрытый ключ (PEM)', /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g],
  ['логин и пароль, вписанные прямо в веб-адрес', /\bhttps?:\/\/[^\s/:@"'<>]+:[^\s/@"'<>]+@[^\s"'<>]+/g]
];
const FAKE_RUN = /(.)\1{7,}/; // xxxxxxxx, aaaaaaaa, 00000000 — заглушка, а не ключ

// 3) Адреса электронной почты: допустимы только заведомо вымышленные.
const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.([A-Za-z]{2,}))/g;
const FILE_EXT_AS_TLD = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'css', 'js', 'mjs', 'json', 'ico', 'woff', 'woff2', 'ttf', 'otf', 'html', 'md', 'txt']);
const FAKE_MAIL_DOMAINS = /^(example\.(com|org|net)|mail\.com|your-domain\.com|localhost|(users\.)?noreply\.github\.com)$/i;
const FAKE_GMAIL_NAMES = new Set(['you', 'me', 'your.name', 'yourname', 'username', 'user', 'name', 'cairn']);
function realLookingEmail(local, domain, tld) {
  if (FILE_EXT_AS_TLD.has(tld.toLowerCase())) return false;
  if (FAKE_MAIL_DOMAINS.test(domain) || /\.(test|invalid|example)$/i.test(domain)) return false;
  if (/^gmail\.com$/i.test(domain) && FAKE_GMAIL_NAMES.has(local.toLowerCase())) return false;
  return true;
}

// 4) Присваивания вида ИМЯ_КЛЮЧА=значение в конфигурационных файлах: значение должно быть пустым или заглушкой.
const CONFIG_LIKE = /^(\.env\.example$|android\/|\.github\/|config\/|deploy\/)/;
const SECRET_NAME = /(API[_-]?KEY|SECRET|TOKEN|PASS(WORD|WD)?\b|PASS_|PRIVATE[_-]?KEY|ACCESS[_-]?KEY)/i;
const ASSIGN = /([A-Za-z_][A-Za-z0-9_.-]*)["']?\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,;#}]*)/g;
function isPlaceholder(raw) {
  const v = raw.trim().replace(/^["'`]|["'`,;]+$/g, '').trim();
  if (!v) return true;
  if (/^[$<{%[(]/.test(v)) return true;                                  // ${VAR}, ${{ secrets.X }}, <ключ>, [..]
  if (/process\.env|\bsecrets\.|\bvars\.|getenv|\$\{/.test(v)) return true;
  if (/^(x+|\*+|\.{2,}|…+|-+|_+|none|null|nil|undefined|true|false|yes|no|on|off|changeme|change-me|ключ|секрет|вставить.*|your[-_ ].*|example.*)$/i.test(v)) return true;
  return FAKE_RUN.test(v);
}

// 5) .gitignore должен закрывать самое опасное, чтобы «git add .» не подхватил это случайно.
const MUST_IGNORE = ['.env', 'data/', '*.jks', '*.keystore', '*.p12', 'local.properties'];

// ───────────── точные значения из рабочего .env ─────────────
function secretsFrom(file) {
  const out = []; // { name, value }
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(raw);
    if (!m) continue;
    let val = m[2].trim();
    const q = /^(["'])(.*?)\1/.exec(val);
    val = q ? q[2] : val.replace(/\s+#.*$/, '');
    if (SECRET_NAME.test(m[1]) || /^SMTP_USER$/i.test(m[1])) {
      for (const item of val.split(',').map((s) => s.trim())) if (item.length >= 8 && !isPlaceholder(item)) out.push({ name: m[1], value: item });
    }
    for (const e of val.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || []) {
      if (e.length >= 6 && !/@(example\.(com|org|net)|localhost)$/i.test(e)) out.push({ name: `${m[1]} (адрес почты)`, value: e });
    }
  }
  return out;
}

// ───────────── проверка ─────────────
const findings = [];
const add = (file, line, rule) => { if (!findings.some((f) => f.file === file && f.line === line && f.rule === rule)) findings.push({ file, line, rule }); };
const lineAt = (text, idx) => { let n = 1; for (let i = text.indexOf('\n'); i !== -1 && i < idx; i = text.indexOf('\n', i + 1)) n++; return n; };

const { files: listed, via } = listFiles();
const files = listed.map((p) => p.split(path.sep).join('/')).sort();
const exact = ENV_FILE ? secretsFrom(ENV_FILE) : [];
const envResolved = ENV_FILE;

for (const rel of files) {
  const full = path.join(DIR, rel);
  for (const [re, applies, what] of NAME_RULES) if (re.test(rel) && applies(rel)) { add(rel, 0, what); break; }
  let st;
  try { st = fs.lstatSync(full); } catch { continue; }
  if (st.isSymbolicLink()) { add(rel, 0, 'символическая ссылка (в репозитории им не место)'); continue; }
  if (!st.isFile() || st.size > 64 * 1024 * 1024) continue;
  if (envResolved && path.resolve(full) === envResolved) continue;

  const buf = fs.readFileSync(full);
  const text = buf.toString('latin1');
  const binary = buf.subarray(0, 8000).includes(0);

  for (const [rule, re] of SHAPES) {
    re.lastIndex = 0;
    for (let m; (m = re.exec(text));) if (!FAKE_RUN.test(m[0])) add(rel, lineAt(text, m.index), rule);
  }

  if (!binary) {
    const utf = buf.toString('utf8');
    EMAIL.lastIndex = 0;
    for (let m; (m = EMAIL.exec(utf));) {
      const local = m[0].slice(0, m[0].length - m[1].length - 1);
      if (realLookingEmail(local, m[1], m[2])) add(rel, lineAt(utf, m.index), 'похоже на настоящий адрес электронной почты');
    }
    if (CONFIG_LIKE.test(rel)) {
      utf.split('\n').forEach((line, i) => {
        ASSIGN.lastIndex = 0;
        for (let m; (m = ASSIGN.exec(line));) if (SECRET_NAME.test(m[1]) && !isPlaceholder(m[2])) add(rel, i + 1, `у «${m[1]}» стоит значение: здесь оно должно быть пустым`);
      });
    }
  }

  for (const { name, value } of exact) {
    for (const enc of ['utf8', 'utf16le']) {
      const at = buf.indexOf(Buffer.from(value, enc));
      if (at >= 0) { add(rel, lineAt(text, at), `точное значение из вашего .env: ${name}`); break; }
    }
  }
}

if (!opt('dir')) {
  const ignoreFile = path.join(DIR, '.gitignore');
  const have = new Set(fs.existsSync(ignoreFile) ? fs.readFileSync(ignoreFile, 'utf8').split(/\r?\n/).map((s) => s.trim()) : []);
  for (const pat of MUST_IGNORE) if (!have.has(pat)) add('.gitignore', 0, `нет строки «${pat}»`);
}

// ───────────── итог ─────────────
findings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
if (!findings.length) {
  console.log(`${green('✓')} publish-check: проверено файлов: ${files.length} (${via}${ENV_FILE ? ', + значения из вашего .env' : ''}). Ничего лишнего не найдено.`);
  process.exit(0);
}
console.log(`${red('✗')} publish-check: найдено проблем: ${bold(findings.length)} (проверено файлов: ${files.length}). Значения не показываются: откройте указанное место и уберите лишнее.\n`);
for (const f of findings) console.log(`  ${f.file}${f.line ? `:${f.line}` : ''}  ${dim('—')}  ${f.rule}`);
if (findings.some((f) => /\.env|данными пользователей|ключами или сертификатом/.test(f.rule))) {
  console.log(`\n${dim('Похоже, это рабочая папка. Публиковать нужно из чистой копии без .env и data/ — см. docs/ANDROID.md, раздел «Публикация на GitHub».')}`);
}
process.exit(1);
