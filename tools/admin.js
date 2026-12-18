#!/usr/bin/env node
// Cairn admin: управление аккаунтами и данными с командной строки (на том же устройстве, где лежит папка data/).
//
//   npm run admin -- users                         список аккаунтов
//   npm run admin -- passwd <имя|e-mail> [пароль]  задать новый пароль (без пароля — сгенерирует) и выйти со всех устройств
//   npm run admin -- verify <имя|e-mail>           пометить e-mail подтверждённым (если почта ещё не настроена)
//   npm run admin -- role <имя|e-mail> owner|user  назначить роль
//   npm run admin -- logout <имя|e-mail>           завершить все сеансы аккаунта
//   npm run admin -- usage [имя|e-mail]            расход лимитов по моделям
//   npm run admin -- reset-limits <имя|e-mail|--all> [id-модели]   обнулить счётчики сообщений
//   npm run admin -- stats                         сводка: аккаунты, чаты, место на диске
//   npm run admin -- backup [файл.cairn-backup]    зашифрованная копия основных данных
//
// Пока сервер запущен, он держит данные в памяти и перезапишет ваши изменения, поэтому команды,
// меняющие данные, просят сначала остановить сервер (флаг --force отключает проверку).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const argv = process.argv.slice(2);
const force = argv.includes('--force');
const all = argv.includes('--all');
const pos = argv.filter((a) => !a.startsWith('--'));
const [cmd, ...rest] = pos;

const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const green = paint(32), red = paint(31), yellow = paint(33), dim = paint(2), bold = paint(1);
const die = (msg, code = 1) => { console.error(red(`\n${msg}\n`)); process.exit(code); };

const HELP = `Cairn admin

  users                                список аккаунтов
  passwd <имя|e-mail> [пароль]         новый пароль (без значения — случайный) и выход со всех устройств
  verify <имя|e-mail>                  считать e-mail подтверждённым
  role <имя|e-mail> owner|user         назначить роль
  logout <имя|e-mail>                  завершить все сеансы аккаунта
  reset-2fa <имя|e-mail> --confirm     отключить 2FA после проверки личности и завершить сеансы
  relocate-key --confirm               перенести прежний соседний ключ в закрытый каталог
  migrate <новая-копия.cairn-backup>   проверить архив и заменить старую папку зашифрованной
  recovery-keygen <новая-папка>        создать пару ключей восстановления на отдельной машине
  backup-keys <public.pem> <файл.cairn-keys>  зашифровать оба рабочих ключа
  recover-keys <пакет> <private.pem> <новая-папка>  извлечь ключи на отдельной машине
  usage [имя|e-mail]                   расход лимитов по моделям
  reset-limits <имя|e-mail|--all> [id] обнулить счётчики сообщений (id — например quartz-1)
  stats                                сводка: аккаунты, чаты, место на диске
  read-mail <имя.eml>                  открыть локальное тестовое письмо
  keygen <новый-файл.key>              новый отдельный ключ, права 600
  encrypt-data <новая-папка>           перенос старых данных с шифрованием
  backup [файл.cairn-backup]           зашифрованная копия с BACKUP_KEY_FILE
  restore <копия> <новая-папка>        восстановление в новую зашифрованную папку

Запускайте так:  npm run admin -- <команда>      Флаг --force недоступен для переноса данных и ключа, а также сброса 2FA.`;

if (!cmd || cmd === 'help' || argv.includes('--help')) { console.log(HELP); process.exit(0); }
const OFFLINE = ['relocate-key', 'migrate', 'encrypt-data', 'reset-2fa'];
const KEY_COMMANDS = ['recovery-keygen', 'backup-keys', 'recover-keys'];
const COMMANDS = [...OFFLINE, ...KEY_COMMANDS, 'users', 'passwd', 'verify', 'role', 'logout', 'usage', 'reset-limits', 'stats', 'backup', 'restore', 'keygen', 'read-mail'];
if (!COMMANDS.includes(cmd)) die(`Неизвестная команда «${cmd}».\n\n${HELP}`);

const { cfg, modelsConfig } = await import('../server/config.js');

// ───────────── сервер запущен? ─────────────
const MUTATING = [...OFFLINE, 'passwd', 'verify', 'role', 'logout', 'reset-limits'];
async function serverRunning() {
  try {
    const host = ['0.0.0.0', '::'].includes(cfg.host) ? '127.0.0.1' : cfg.host;
    const r = await fetch(`${cfg.tls.cert ? 'https' : 'http'}://${host}:${cfg.port}/api/health`, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch { return false; }
}
if (OFFLINE.includes(cmd) && (force || await serverRunning()))
  die('Сначала остановите сервер. Для этой команды флаг --force недоступен.');
if (cmd === 'relocate-key' && (argv.length !== 2 || !argv.includes('--confirm')))
  die('Сначала проверьте резервную копию ключей. Для переноса используйте relocate-key --confirm.');
if (cmd === 'reset-2fa' && (argv.length !== 3 || rest.length !== 1 || !argv.includes('--confirm') || all))
  die('После проверки личности владельца укажите reset-2fa <имя|e-mail> --confirm.');
if (MUTATING.includes(cmd) && !OFFLINE.includes(cmd) && !force && await serverRunning()) {
  die(`Сервер сейчас запущен (порт ${cfg.port}). Он хранит данные в памяти и перезапишет изменения.\nОстановите его (в Termux: Ctrl+C в сессии сервера или \`pkill -f "node server/index.js"\`), выполните команду и запустите снова.\nЕсли уверены, добавьте --force.`);
}

const fmtDate = (t) => (t ? new Date(t).toISOString().slice(0, 16).replace('T', ' ') : '—');
const pad = (s, n) => { s = String(s); return s.length >= n ? `${s.slice(0, n - 1)}…` : s.padEnd(n); };

// ───────────── резервная копия: без модулей, которые открывают данные ─────────────
if (['backup', 'restore', 'keygen', 'encrypt-data', 'migrate', 'relocate-key', ...KEY_COMMANDS].includes(cmd)) {
  try {
    if (cmd === 'backup' && await serverRunning()) console.log(yellow('Сервер запущен. Для согласованной копии остановите его перед копированием.'));
    const { protect } = await import('./backup.js');
    await protect(cmd, rest);
  } catch (e) { die(e instanceof SyntaxError ? 'Некорректный формат данных. Проверьте исходные файлы.' : e.message); }
  process.exit(0);
}

if (cmd === 'read-mail') {
  if (cfg.mail.transport !== 'file' || !/^\d+-[a-f0-9]+\.eml$/.test(rest[0] || '')) die('Укажите имя письма из outbox в режиме MAIL_TRANSPORT=file.');
  const { openVault } = await import('../server/lib/vault.js');
  const msg = openVault(cfg.dataDir, cfg.dataKeyFile).readSync(path.join(cfg.dataDir, 'outbox', rest[0])).toString();
  const part = /Content-Type: text\/plain[^\r\n]*\r\nContent-Transfer-Encoding: base64\r\n\r\n([\s\S]*?)\r\n--/.exec(msg);
  if (!part) die('Не найден текст письма.');
  console.log(Buffer.from(part[1], 'base64').toString('utf8').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ''));
  process.exit(0);
}

if (cmd === 'reset-2fa' && !fs.existsSync(path.join(cfg.dataDir, 'users.json')))
  die('Проверьте DATA_DIR. Файл аккаунтов не найден.');
const auth = await import('../server/lib/auth.js');
const limits = await import('../server/lib/limits.js');

const find = (q) => {
  if (!q) die('Укажите имя пользователя или e-mail.');
  const u = auth.findByIdentifier(String(q).trim());
  if (!u) die(`Аккаунт «${q}» не найден. Список: npm run admin -- users`);
  return u;
};
const finish = async () => { await auth.flushAuth(); await limits.flushLimits(); process.exit(0); };

// ───────────── команды ─────────────
if (cmd === 'users') {
  const list = auth.allUsers().sort((a, b) => a.createdAt - b.createdAt);
  if (!list.length) { console.log('Аккаунтов пока нет: первый зарегистрированный станет владельцем (owner).'); process.exit(0); }
  console.log(bold(`${pad('Имя', 18)}${pad('E-mail', 32)}${pad('Роль', 8)}${pad('Создан', 18)}Последний вход`));
  for (const u of list) {
    const mail = `${u.email || '—'}${u.email ? (u.emailVerified ? ' ✓' : ' ?') : ''}`;
    console.log(`${pad(u.username, 18)}${pad(mail, 32)}${pad(u.role, 8)}${pad(fmtDate(u.createdAt), 18)}${fmtDate(u.lastLoginAt)}`);
  }
  console.log(dim(`\nВсего: ${list.length}.  ✓ — e-mail подтверждён, ? — ещё нет.  Регистрация: ${cfg.registration}.`));
  process.exit(0);
}

if (cmd === 'passwd') {
  const u = find(rest[0]);
  const given = rest[1];
  const pw = given || `${crypto.randomBytes(9).toString('base64url')}-${crypto.randomInt(10, 99)}`;
  try { await auth.adminSetPassword(u, pw); } catch (e) { die(`Пароль не подошёл: ${e.message}`); }
  console.log(`${green('✓')} Новый пароль для ${bold(u.username)}: ${given ? '(установлен)' : bold(pw)}`);
  console.log(dim('Все сеансы этого аккаунта завершены. Попросите сменить пароль в «Настройки → Безопасность» после входа.'));
  await finish();
}

if (cmd === 'verify') {
  const u = find(rest[0]);
  auth.adminVerifyEmail(u);
  console.log(`${green('✓')} E-mail ${bold(u.email)} отмечен подтверждённым.`);
  await finish();
}

if (cmd === 'role') {
  const u = find(rest[0]);
  const role = rest[1];
  if (!['owner', 'user'].includes(role)) die('Роль: owner или user.');
  if (u.role === 'owner' && role !== 'owner' && auth.allUsers().filter((x) => x.role === 'owner').length < 2) die('Нельзя снять роль с единственного владельца.');
  auth.adminSetRole(u, role);
  console.log(`${green('✓')} ${bold(u.username)} теперь ${role}.`);
  await finish();
}

if (cmd === 'reset-2fa') {
  const u = find(rest[0]);
  if (!u.factor) die('У аккаунта не включена двухфакторная аутентификация.');
  try { await auth.adminResetFactor(u); }
  catch { die('Сброс не завершён. Проверьте доступ к файлам и повторите проверку аккаунта.'); }
  console.log('2FA отключена. Сеансы и коды подтверждения отозваны. Предложите владельцу сразу настроить 2FA заново.');
  process.exit(0);
}

if (cmd === 'logout') {
  const u = find(rest[0]);
  auth.destroyUserSessions(u.id);
  console.log(`${green('✓')} Все сеансы ${bold(u.username)} завершены.`);
  await finish();
}

if (cmd === 'usage') {
  const list = rest[0] ? [find(rest[0])] : auth.allUsers().sort((a, b) => a.createdAt - b.createdAt);
  if (!list.length) { console.log('Аккаунтов пока нет.'); process.exit(0); }
  const ms = limits.models;
  console.log(bold(pad('Аккаунт', 18) + ms.map((m) => pad(limits.displayName(m), 16)).join('')));
  for (const u of list) {
    const st = limits.allStatus(u.id);
    const cells = ms.map((m) => {
      const s = st[m.id];
      if (!s.used) return pad(`0/${s.limit}`, 16);
      const left = s.resetsAt ? Math.max(0, s.resetsAt - Date.now()) : 0;
      const hh = Math.floor(left / 3600_000), mm = Math.floor((left % 3600_000) / 60_000);
      const text = `${s.used}/${s.limit} (${hh}:${String(mm).padStart(2, '0')})`;
      return pad(s.remaining === 0 ? red(text) : text, 16 + (s.remaining === 0 && tty ? 9 : 0));
    }).join('');
    console.log(pad(u.username, 18) + cells);
  }
  console.log(dim(`\nФормат: использовано/лимит (часы:минуты до обновления). Окно — ${modelsConfig.windowHours} ч, считается отдельно для каждой модели и аккаунта.`));
  process.exit(0);
}

if (cmd === 'reset-limits') {
  const model = rest[1] || null;
  if (model && !limits.modelById(model)) die(`Модели «${model}» нет. Доступные: ${limits.models.map((m) => m.id).join(', ')}`);
  const targets = all || rest[0] === 'all' ? auth.allUsers() : [find(rest[0])];
  for (const u of targets) limits.resetUser(u.id, model);
  console.log(`${green('✓')} Счётчики ${model || 'всех моделей'} обнулены: ${targets.map((u) => u.username).join(', ') || '—'}.`);
  await finish();
}

if (cmd === 'stats') {
  const users = auth.allUsers();
  const dirSize = (dir) => {
    let n = 0;
    try { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const f = path.join(dir, e.name); n += e.isDirectory() ? dirSize(f) : fs.statSync(f).size; } } catch { /* нет папки */ }
    return n;
  };
  const count = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).length; } catch { return 0; } };
  const mb = (n) => (n < 1048576 ? `${Math.round(n / 1024)} КБ` : `${(n / 1048576).toFixed(1)} МБ`);
  let chatCount = 0;
  try { for (const u of fs.readdirSync(path.join(cfg.dataDir, 'chats'))) chatCount += fs.readdirSync(path.join(cfg.dataDir, 'chats', u)).filter((f) => f.endsWith('.json') && f !== 'index.json').length; } catch { /* нет чатов */ }
  console.log(`${bold('Данные')}  ${cfg.dataDir}`);
  console.log(`  аккаунтов: ${users.length} (владельцев: ${users.filter((u) => u.role === 'owner').length}), подтверждён e-mail: ${users.filter((u) => u.emailVerified).length}`);
  console.log(`  чатов: ${chatCount}, проектов у ${count(path.join(cfg.dataDir, 'projects'))} аккаунтов`);
  console.log(`  загрузки: ${mb(dirSize(path.join(cfg.dataDir, 'uploads')))}, чаты: ${mb(dirSize(path.join(cfg.dataDir, 'chats')))}, проекты: ${mb(dirSize(path.join(cfg.dataDir, 'projects')))}, кэш озвучки: ${mb(dirSize(path.join(cfg.dataDir, 'tts-cache')))}`);
  console.log(`  всего в папке data: ${bold(mb(dirSize(cfg.dataDir)))}`);
  process.exit(0);
}
