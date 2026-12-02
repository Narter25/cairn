#!/usr/bin/env node
// Cairn doctor: проверяет настройку сервера и подсказывает, что поправить.
//
//   npm run doctor                          проверка без выхода в сеть (файлы, ключи, права, почта, голос)
//   npm run doctor -- --online              + опрос API провайдеров: ключи рабочие, ID моделей из config/models.json существуют,
//                                             Fish Audio отвечает, поиск работает, SMTP-сервер доступен
//   npm run doctor -- --probe               + по одному настоящему короткому запросу к каждой модели (тратит бесплатные лимиты!)
//   npm run doctor -- --mail you@mail.com   отправить тестовое письмо
//
// Ничего не меняет и не печатает ключи целиком. Код выхода 1, если есть критические проблемы.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import tls from 'node:tls';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : null; };

if (flag('help') || flag('h')) {
  console.log(`Cairn doctor

  npm run doctor                          проверка без выхода в сеть
  npm run doctor -- --online              + проверка ключей и ID моделей у провайдеров, Fish Audio, поиска, SMTP
  npm run doctor -- --probe               + по одному реальному запросу к каждой модели (расходует лимиты)
  npm run doctor -- --mail you@mail.com   отправить тестовое письмо`);
  process.exit(0);
}
const PROBE = flag('probe');
const ONLINE = flag('online') || PROBE;
const MAIL_TO = opt('mail');

// ───────────── вывод ─────────────
const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const green = paint(32), red = paint(31), yellow = paint(33), dim = paint(2), bold = paint(1);
let nOk = 0, nWarn = 0, nFail = 0;
const todo = [];
const row = (mark, color, text, detail) => console.log(`  ${color(mark)} ${text}${detail ? dim(`  ${detail}`) : ''}`);
const ok = (text, detail) => { nOk++; row('✓', green, text, detail); };
const warn = (text, detail, fix) => { nWarn++; row('!', yellow, text, detail); if (fix) todo.push(fix); };
const bad = (text, detail, fix) => { nFail++; row('✗', red, text, detail); if (fix) todo.push(fix); };
const note = (text) => console.log(`  ${dim(`· ${text}`)}`);
const head = (text) => console.log(`\n${bold(text)}`);
const plural = (n, one, few, many) => { const a = Math.abs(n) % 100, b = a % 10; return a > 10 && a < 20 ? many : b === 1 ? one : b > 1 && b < 5 ? few : many; };
const seconds = (ms) => `${(ms / 1000).toFixed(1)} с`;
const errText = (e) => (e?.cause?.code || e?.code || e?.name === 'TimeoutError' ? (e.name === 'TimeoutError' ? 'таймаут' : (e.cause?.code || e.code)) : String(e?.message || e)).toString().slice(0, 120);

// ───────────── конфигурация ─────────────
let C;
try { C = await import('../server/config.js'); }
catch (e) {
  console.error(red(`\nНе удалось прочитать конфигурацию: ${e.message}`));
  console.error('Проверьте синтаксис JSON в config/*.json (или config/*.local.json) и файл .env.\n');
  process.exit(2);
}
const { cfg, ROOT, providers, modelsConfig, providerKeys, misshapenKeys, envConflicts, providerBase, maskKey, brand } = C;
const models = modelsConfig.models.filter((m) => m.enabled !== false);

console.log(`${bold(`${brand.assistant} · ${brand.company}`)} — проверка настройки${ONLINE ? ' (с выходом в сеть)' : ''}`);

// ───────────── 1. окружение ─────────────
head('Окружение');
const major = Number(process.versions.node.split('.')[0]);
if (major >= 20) ok(`Node.js ${process.versions.node}`);
else bad(`Node.js ${process.versions.node}: нужна версия 20 или новее`, '', 'Обновите Node.js: в Termux `pkg upgrade nodejs`.');
const termux = String(process.env.PREFIX || '').includes('com.termux');
note(`${termux ? 'Termux · ' : ''}${os.platform()} ${os.arch()}, ОЗУ ${(os.totalmem() / 2 ** 30).toFixed(1)} ГБ`);

const envFile = process.env.CAIRN_ENV_FILE || path.join(ROOT, '.env');
if (!fs.existsSync(envFile)) warn(`Файл ${path.basename(envFile)} не найден`, envFile, 'Создайте файл настроек: `cp .env.example .env && chmod 600 .env`, затем впишите ключи.');
else {
  ok(`Файл настроек ${path.basename(envFile)} найден`);
  if (process.platform !== 'win32') {
    const mode = fs.statSync(envFile).mode & 0o777;
    if (mode & 0o077) warn(`Файл ${path.basename(envFile)} доступен другим пользователям системы`, `права ${mode.toString(8)}`, 'Ограничьте доступ к ключам: `chmod 600 .env`.');
  }
}
// Значение, уже заданное в окружении (export в оболочке, ~/.bashrc), сильнее файла: правка .env тогда ничего не меняет.
const { shadowed, duplicated } = envConflicts();
if (shadowed.length) warn(`Переменные окружения перекрывают ${path.basename(envFile)}: ${shadowed.join(', ')}`, 'используется значение из окружения, а не из файла', `Уберите их из окружения: \`unset ${shadowed.join(' ')}\` (действует до закрытия сессии) и удалите строки \`export …\` из ~/.bashrc или ~/.profile, иначе при следующем запуске Termux они вернутся. Либо запускайте так: \`env ${shadowed.map((n) => `-u ${n}`).join(' ')} npm start\` (и так же — doctor).`);
if (duplicated.length) warn(`В ${path.basename(envFile)} одно имя записано несколько раз: ${duplicated.join(', ')}`, 'значения разные; действует только первая строка', `Оставьте по одной строке на каждое имя (все строки покажет \`grep -n "${duplicated[0]}=" ${path.basename(envFile)}\`).`);
for (const f of ['providers', 'models', 'voices']) if (fs.existsSync(path.join(ROOT, 'config', `${f}.local.json`))) note(`используется config/${f}.local.json вместо ${f}.json`);

try {
  fs.mkdirSync(cfg.dataDir, { recursive: true, mode: 0o700 });
  const probe = path.join(cfg.dataDir, `.doctor-${process.pid}`);
  fs.writeFileSync(probe, 'ok'); fs.rmSync(probe);
  ok('Папка данных доступна для записи', cfg.dataDir);
} catch (e) { bad('Папка данных недоступна для записи', `${cfg.dataDir}: ${e.code || e.message}`, 'Проверьте DATA_DIR в .env и права на папку.'); }
try {
  const st = fs.statfsSync(cfg.dataDir);
  const freeMb = Math.round((st.bavail * st.bsize) / 2 ** 20);
  if (freeMb < 300) warn(`Мало свободного места: ${freeMb} МБ`, '', 'Освободите место: загрузки и история чатов лежат в папке data/.');
  else ok(`Свободно ${freeMb >= 2048 ? `${(freeMb / 1024).toFixed(1)} ГБ` : `${freeMb} МБ`} на диске`);
} catch { /* statfs недоступен: пропускаем */ }

// ───────────── 2. сеть и доступ ─────────────
head('Сеть и доступ');
const loopback = ['127.0.0.1', 'localhost', '::1'].includes(cfg.host);
const publicHost = (() => { try { return new URL(cfg.publicUrl).hostname; } catch { return ''; } })();
const publicLocal = ['localhost', '127.0.0.1', '::1'].includes(publicHost);
const https = /^https:/i.test(cfg.publicUrl) || !!(cfg.tls.cert && cfg.tls.key);
note(`слушает ${cfg.tls.cert ? 'https' : 'http'}://${cfg.host}:${cfg.port}, адрес для людей: ${cfg.publicUrl}`);
if (loopback) ok('Сервер слушает только это устройство (127.0.0.1)', 'безопасно; для доступа с других устройств см. docs/TERMUX.md');
else if (!https) warn(`Сервер слушает сеть (${cfg.host}) без HTTPS`, '', 'Не открывайте порт в сеть без шифрования: поставьте туннель/прокси с HTTPS (docs/TERMUX.md) или верните HOST=127.0.0.1.');
else ok(`Сервер слушает сеть (${cfg.host}), HTTPS включён`);
if (!https && !publicLocal) warn('PUBLIC_URL без HTTPS', cfg.publicUrl, 'Микрофон, push-уведомления и установка приложения работают только по HTTPS (или на localhost). Настройте HTTPS и обновите PUBLIC_URL.');
else if (publicLocal) note('на localhost микрофон и уведомления работают и без HTTPS; для доступа с другого устройства нужен HTTPS');
if (cfg.trustProxy && !loopback) warn('TRUST_PROXY=1 при открытом HOST', '', 'Включайте TRUST_PROXY только за прокси/туннелем; иначе заголовок X-Forwarded-For можно подделать.');
if (cfg.registration === 'closed') ok('Регистрация закрыта', 'новые аккаунты не создаются; чтобы добавить человека, временно верните REGISTRATION=open и перезапустите сервер');
else note('регистрация открыта: любой, кто достанет до адреса, может создать аккаунт (REGISTRATION=closed закрывает её после вашего аккаунта)');

// ───────────── 3. провайдеры и модели ─────────────
head('Ключи провайдеров');
const keyed = new Set();
const misshaped = new Map(misshapenKeys().map((x) => [x.env, x]));
const notAKey = (x) => `значение из ${x.length} симв. содержит пробелы или не-латинские символы (например, русские буквы или невидимый символ после копирования)${shadowed.includes(x.env) ? '; оно взято из окружения, а не из .env' : ''}`;
// Если имя задано в окружении, правка .env ничего не изменит, поэтому совет другой.
const unsetFix = (name) => `${name} задана в окружении и перекрывает .env, поэтому правка файла не поможет: выполните \`unset ${name}\` и удалите \`export ${name}=…\` из ~/.bashrc или ~/.profile.`;
for (const [name, p] of Object.entries(providers)) {
  const keys = providerKeys(name);
  const wrong = misshaped.get(p.keyEnv);
  if (wrong) bad(`${p.label || name}: ${p.keyEnv} — это не ключ`, notAKey(wrong), shadowed.includes(p.keyEnv) ? unsetFix(p.keyEnv) : `Впишите настоящий ключ (${p.signup}) латиницей, без пробелов, или оставьте строку пустой: ${p.keyEnv}=. Пока значение неверное, Cairn его игнорирует.`);
  if (keys.length) { keyed.add(name); ok(`${p.label || name}`, `${keys.length > 1 ? `${keys.length} ключей: ` : ''}${keys.map(maskKey).join(', ')}`); }
  else if (!wrong) note(`${p.label || name}: ключа нет (${p.keyEnv}). Получить: ${p.signup}`);
}
const providerEnvs = new Set(Object.values(providers).map((p) => p.keyEnv));
for (const x of misshaped.values()) if (!providerEnvs.has(x.env)) bad(`${x.env} — это не ключ`, notAKey(x), shadowed.includes(x.env) ? unsetFix(x.env) : `Впишите настоящий ключ латиницей, без пробелов, или оставьте строку пустой: ${x.env}=. Пока значение неверное, Cairn его игнорирует.`);
if (!keyed.size) bad('Нет ни одного ключа провайдера', '', 'Впишите хотя бы 2–3 ключа в .env (docs/PROVIDERS.md): без них модели не отвечают.');

head('Модели');
for (const m of models) {
  const live = m.chain.filter((e) => keyed.has(e.provider));
  const providersLive = [...new Set(live.map((e) => e.provider))];
  const label = (id) => providers[id]?.label || id;
  const name = `${m.name} ${m.version}`.padEnd(11);
  const isDefault = m.id === modelsConfig.defaultModel;
  // Channels listed before the first one that has a key are the model's preferred engines: without their keys a fallback answers.
  const firstLive = m.chain.findIndex((e) => keyed.has(e.provider));
  const better = [...new Set(m.chain.slice(0, Math.max(0, firstLive)).map((e) => e.provider))].map(label);
  const betterText = better.length ? `${better.slice(0, 3).join(', ')}${better.length > 3 ? '…' : ''}` : '';
  const detail = `лимит ${m.limit} сообщ. за ${modelsConfig.windowHours} ч; запасных каналов: ${Math.max(0, live.length - 1)}${betterText ? `; основные каналы (${betterText}) без ключей` : ''}`;
  if (!live.length) {
    const needed = [...new Set(m.chain.map((e) => label(e.provider)))].join(', ');
    (isDefault ? bad : warn)(`${name} недоступна: нет ключей`, `нужен хотя бы один из: ${needed}`, keyed.size ? `Для ${m.name} ${m.version} добавьте ключ одного из провайдеров: ${needed}.` : '');
  } else if (providersLive.length === 1) warn(`${name} работает через одного провайдера (${label(providersLive[0])})`, detail, `Добавьте ключ второго провайдера для ${m.name} ${m.version}, чтобы при лимитах или сбое ответ шёл по запасному пути.${betterText ? ` Лучше всего — ${betterText}: это основные движки модели.` : ''}`);
  else ok(`${name} готова`, `${providersLive.length} ${plural(providersLive.length, 'провайдер', 'провайдера', 'провайдеров')}; ${detail}`);
}
if (!models.some((m) => m.id === modelsConfig.defaultModel)) bad(`defaultModel «${modelsConfig.defaultModel}» не найдена в models.json`, '', 'Исправьте "defaultModel" в config/models.json.');
for (const m of models) {
  if (!m.efforts?.includes(m.defaultEffort || 'auto')) warn(`${m.id}: defaultEffort не входит в efforts`, '', `Проверьте config/models.json для ${m.id}.`);
  for (const e of m.chain) if (!providers[e.provider]) bad(`${m.id}: неизвестный провайдер «${e.provider}»`, '', `Добавьте провайдера ${e.provider} в config/providers.json или уберите его из цепочки ${m.id}.`);
}

// ───────────── 4. почта ─────────────
head('Почта (восстановление пароля и уведомления о входе)');
const mail = await import('../server/lib/mail.js');
const mc = cfg.mail;
if (!mail.mailConfigured()) warn('Почта не настроена', mc.transport === 'smtp' ? (mc.host ? `SMTP_HOST задан (${mc.host}), а SMTP_USER и SMTP_PASS пусты` : 'SMTP_HOST пуст') : `MAIL_TRANSPORT=${mc.transport}, ключа нет`, 'Приложение работает и без почты, но не будут работать восстановление пароля по e-mail и письма о входе (пароль можно сбросить командой `npm run admin -- passwd имя`). Чтобы включить почту: Gmail с «паролем приложения», Resend или Brevo, см. docs/PROVIDERS.md.');
else if (mc.transport === 'file') warn('Почта пишется в файлы (MAIL_TRANSPORT=file)', path.join(cfg.dataDir, 'outbox'), 'Режим file только для проверки: письма никуда не уходят. Настройте SMTP/Resend/Brevo.');
else ok(`Почта настроена: ${mc.transport}`, mc.transport === 'smtp' ? `${mc.host}:${mc.port} (${mc.secure}), от имени ${mc.from}` : `от имени ${mc.from}`);
if (mc.transport === 'smtp' && mc.host && /example\.(com|org)|localhost/i.test(mc.from)) warn('MAIL_FROM выглядит как заглушка', mc.from, 'Укажите в MAIL_FROM адрес отправителя, разрешённый вашим почтовым сервисом, иначе письма уйдут в спам или будут отклонены.');
if (mail.mailConfigured() && mc.transport !== 'file') {
  note(`письма о входе: ${mc.loginNotice === 'new' ? 'только при входе с нового браузера' : mc.loginNotice === 'always' ? 'при каждом входе' : 'выключены'} (LOGIN_NOTICE); суточный лимит писем: ${mc.dailyLimit || 'не задан'} (MAIL_DAILY_LIMIT)`);
  const publicServer = cfg.registration === 'open' && (!/^(localhost|127\.)/.test(publicHost) || !['127.0.0.1', 'localhost'].includes(cfg.host));
  if (publicServer && !mc.dailyLimit) warn('Сервер публичный, а суточный лимит писем не задан', 'MAIL_DAILY_LIMIT=0', 'Задайте MAIL_DAILY_LIMIT чуть ниже суточного лимита почтового сервиса (Resend, бесплатно: 100): тогда коды подтверждения и сброса пароля дойдут, даже когда квота подходит к концу.');
  if (publicServer && /@(gmail|googlemail|yahoo|outlook|hotmail|live|icloud|proton|protonmail)\./i.test(mc.from)) warn('Публичный сервер отправляет почту с адреса бесплатного ящика', mc.from, 'Для публичного сервера нужен адрес на вашем домене (SPF, DKIM, DMARC у почтового сервиса): у личного Gmail лимит около 500 писем в сутки, а Brevo и подобные сервисы отклоняют такие адреса.');
}

// ───────────── 5. голос ─────────────
head('Голос');
const voice = await import('../server/lib/voice.js');
if (voice.ttsAvailable()) ok('Озвучка Fish Audio: ключ задан', `${maskKey(cfg.fish.key)}, модель ${cfg.fish.ttsModel}`);
else warn('Озвучка Fish Audio не настроена', '', 'Добавьте FISH_API_KEY в .env (docs/VOICE.md). Пока ответы читает голос браузера, если он есть.');
if (voice.asrAvailable()) ok('Распознавание речи доступно', `порядок: ${cfg.asrOrder.join(' → ')}`);
else warn('Распознавание речи не настроено', '', 'Для голосовых сообщений и живого диалога нужен GROQ_API_KEY (бесплатный Whisper) или FISH_API_KEY.');
const voices = voice.configuredVoices();
const genderRu = (v) => (v.gender === 'male' ? 'мужской' : 'женский');
if (voices.length === 2 && voices.some((v) => v.gender === 'male') && voices.some((v) => v.gender === 'female')) ok('Голоса: ровно два, мужской и женский', voices.map((v) => `${v.name} (${genderRu(v)})`).join(', '));
else bad('Голоса настроены неверно: нужны ровно два, мужской и женский', voices.length ? voices.map((v) => `${v.name} (${genderRu(v)})`).join(', ') : 'ни одного голоса', 'Откройте config/voices.json (и config/voices.local.json, если он есть: он заменяет voices.json целиком) и приведите к формату из docs/VOICE.md.');

// ───────────── 6. поиск ─────────────
head('Веб-поиск');
const search = await import('../server/lib/search.js');
const backends = search.searchBackends().map(([n]) => n);
ok(`Источники по порядку: ${backends.join(' → ')}`);
if (!cfg.search.tavily && !cfg.search.brave && !cfg.search.serper && !cfg.search.searxng) note('платных ключей нет: используется DuckDuckGo и Википедия; для лучшего качества добавьте TAVILY_API_KEY или BRAVE_API_KEY');

// ───────────── 7. инструменты ─────────────
head('Инструменты в системе');
const have = (cmd) => spawnSync('sh', ['-c', `command -v ${cmd}`], { encoding: 'utf8' }).status === 0;
if (have('pdftotext') && have('pdftoppm')) ok('poppler (pdftotext, pdftoppm): PDF читаются с текстом и страницами-картинками');
else warn('poppler не найден: PDF будут читаться хуже', '', termux ? 'Установите: `pkg install poppler`.' : 'Установите пакет poppler-utils.');
if (cfg.termuxNotify) { if (have('termux-notification')) ok('Termux:API доступен (уведомления Android)'); else warn('TERMUX_NOTIFY=1, но termux-notification не найден', '', 'Установите приложение Termux:API и пакет: `pkg install termux-api`.'); }

// ───────────── 8. сеть: онлайн-проверки ─────────────
const get = async (url, headers = {}, timeout = 20_000) => {
  const t0 = Date.now();
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(timeout) });
  const body = await r.text();
  let json = null; try { json = JSON.parse(body); } catch { /* не JSON */ }
  return { status: r.status, ok: r.ok, json, body, ms: Date.now() - t0 };
};
const authHeaders = (name, key) => ({ Authorization: `Bearer ${key}`, ...(providers[name].headers || {}) });
const idsOf = (j) => {
  const list = Array.isArray(j?.data) ? j.data : Array.isArray(j?.models) ? j.models : [];
  return list.map((x) => String(x.id || x.name || '').replace(/^models\//, '')).filter(Boolean);
};
const similar = (want, have_) => {
  const toks = (s) => new Set(s.toLowerCase().split(/[^a-z0-9.]+/).filter((x) => x.length > 1));
  const w = toks(want);
  return have_.map((id) => ({ id, score: [...toks(id)].filter((x) => w.has(x)).length })).filter((x) => x.score >= 2).sort((a, b) => b.score - a.score).slice(0, 3).map((x) => x.id);
};

if (ONLINE) {
  head('Провайдеры: ключи и ID моделей (онлайн)');
  const names = [...keyed];
  const catalogues = {};
  await Promise.all(names.map(async (name) => {
    const key = providerKeys(name)[0];
    try {
      const r = await get(`${providerBase(name)}/models`, authHeaders(name, key));
      catalogues[name] = { r };
    } catch (e) { catalogues[name] = { err: errText(e) }; }
  }));
  for (const name of names) {
    const label = providers[name].label || name;
    const c = catalogues[name];
    if (c.err) { warn(`${label}: нет связи`, c.err, `Проверьте интернет и доступ к ${new URL(providerBase(name)).host}.`); continue; }
    const { r } = c;
    if (r.status === 401 || r.status === 403) { const env = providers[name].keyEnv; bad(`${label}: ключ отклонён (HTTP ${r.status})`, shadowed.includes(env) ? 'ключ взят из окружения, а не из .env' : '', shadowed.includes(env) ? unsetFix(env) : `Проверьте ключ ${env} в .env: получить новый можно здесь — ${providers[name].signup}`); continue; }
    if (r.status === 429) { warn(`${label}: ключ рабочий, но сейчас лимит запросов`, '', ''); continue; }
    const ids = idsOf(r.json);
    if (!r.ok || !ids.length) { note(`${label}: каталог моделей не отдаётся (HTTP ${r.status}); ID проверить нельзя${PROBE ? '' : ', попробуйте --probe'}`); continue; }
    ok(`${label}: ключ рабочий`, `${ids.length} ${plural(ids.length, 'модель', 'модели', 'моделей')} в каталоге, ответ ${seconds(r.ms)}`);
    const used = new Map();
    for (const m of models) for (const e of m.chain) if (e.provider === name) for (const id of e.models) used.set(id, [...(used.get(id) || []), `${m.name} ${m.version}`]);
    const set = new Set(ids);
    for (const [id, who] of used) {
      if (set.has(id)) continue;
      const alt = similar(id, ids);
      warn(`${label}: модели «${id}» нет в каталоге`, `используется в: ${[...new Set(who)].join(', ')}`, `Замените «${id}» в config/models.json (лучше скопируйте его в models.local.json).${alt.length ? ` Похожие у ${label}: ${alt.join(', ')}.` : ''}`);
      if (alt.length) note(`похожие: ${alt.join(', ')}`);
    }
  }

  if (PROBE) {
    head('Пробные запросы к моделям (по одному на канал)');
    const jobs = [];
    for (const m of models) for (const e of m.chain) if (keyed.has(e.provider)) jobs.push({ m, e, model: e.models[0] });
    const seen = new Set();
    const queue = jobs.filter((j) => { const k = `${j.e.provider}|${j.model}`; if (seen.has(k)) return false; seen.add(k); return true; });
    const byProvider = {};
    for (const j of queue) (byProvider[j.e.provider] ||= []).push(j);
    const lines = [];
    await Promise.all(Object.entries(byProvider).map(async ([name, list]) => {
      for (const j of list) {
        const t0 = Date.now();
        try {
          const r = await fetch(`${providerBase(name)}/chat/completions`, {
            method: 'POST', headers: { ...authHeaders(name, providerKeys(name)[0]), 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: j.model, messages: [{ role: 'user', content: 'Reply with the single word: ok' }], max_tokens: 24, stream: false }),
            signal: AbortSignal.timeout(50_000)
          });
          const text = await r.text(); let jj = null; try { jj = JSON.parse(text); } catch { /* */ }
          const ms = Date.now() - t0;
          if (r.ok && jj?.choices?.length) lines.push({ level: 'ok', text: `${providers[name].label || name} · ${j.model}`, detail: `отвечает за ${seconds(ms)} (${j.m.name} ${j.m.version})` });
          else lines.push({ level: r.status === 429 ? 'warn' : 'bad', text: `${providers[name].label || name} · ${j.model}: HTTP ${r.status}`, detail: String(jj?.error?.message || jj?.message || text).replace(/\s+/g, ' ').slice(0, 140), fix: r.status === 404 ? `Модель «${j.model}» не найдена у ${providers[name].label || name}: замените её в config/models.json.` : null });
        } catch (e) { lines.push({ level: 'warn', text: `${providers[name].label || name} · ${j.model}: ${errText(e)}`, detail: 'нет ответа за 50 с — модель может «зависать» на бесплатном тарифе; Cairn в таком случае переключится на следующий канал' }); }
      }
    }));
    for (const l of lines.sort((a, b) => a.text.localeCompare(b.text))) (l.level === 'ok' ? ok : l.level === 'warn' ? warn : bad)(l.text, l.detail, l.fix);
  }

  head('Голос, поиск и почта (онлайн)');
  if (voice.ttsAvailable()) {
    for (const v of voice.configuredVoices()) {                                  // each of the two voices separately: a wrong id fails only its own line
      try {
        const s0 = Date.now();
        const out = await voice.synthesize({ text: 'Hello from Cairn.', voiceId: v.id, speed: 1 });
        ok(`Fish Audio: голос ${v.name} (${genderRu(v)}) звучит`, `${Math.round(out.buffer.length / 1024)} КБ MP3 за ${seconds(Date.now() - s0)}${out.cached ? ' (из кэша)' : ''}`);
      } catch (e) { bad(`Fish Audio: голос ${v.name} (${genderRu(v)}) не заговорил`, String(e.message || e).slice(0, 160), 'Проверьте ключ FISH_API_KEY и баланс на fish.audio (бесплатные кредиты могли закончиться); если ошибка про сам голос, сверьте его reference_id в config/voices.json со страницей голоса на fish.audio.'); }
    }
  }
  if (cfg.asrOrder.includes('groq') && providerKeys('groq').length) note('распознавание через Groq Whisper проверяется при первом голосовом сообщении (нужен звук)');
  try {
    const t0 = Date.now();
    const found = await search.webSearch('Fieldstone Labs', { max: 2 });
    ok(`Поиск работает через ${found.provider}`, `${found.results.length} рез., ${seconds(Date.now() - t0)}`);
    const skipped = found.skipped || [];
    const configured = skipped.filter((s) => /^(tavily|brave|serper|searxng):/.test(s));
    if (configured.length) warn('Настроенный поисковый источник не ответил', configured.join('; ').slice(0, 200), 'Проверьте TAVILY_API_KEY / BRAVE_API_KEY / SERPER_API_KEY / SEARXNG_URL в .env (латиницей, без пробелов) или очистите строку. Пока поиск идёт через запасные источники.');
    else if (skipped.length) note(`пропущены: ${skipped.join('; ').slice(0, 200)}`);
  } catch (e) { warn('Ни один поисковый источник не ответил', String(e.message).slice(0, 160), 'Добавьте TAVILY_API_KEY или BRAVE_API_KEY, либо проверьте доступ к интернету.'); }
  if (mc.transport === 'smtp' && mc.host) {
    const t0 = Date.now();
    await new Promise((resolve) => {
      const done = (fn) => (...a) => { clearTimeout(timer); fn(...a); resolve(); };
      const sock = (mc.secure === 'ssl' ? tls.connect : net.connect)({ host: mc.host, port: mc.port, servername: mc.host });
      const timer = setTimeout(() => { sock.destroy(); warn(`SMTP ${mc.host}:${mc.port}: нет ответа за 10 с`, '', 'Многие провайдеры блокируют исходящий порт 25; используйте 587 (starttls) или 465 (ssl).'); resolve(); }, 10_000);
      sock.once(mc.secure === 'ssl' ? 'secureConnect' : 'connect', done(() => { ok(`SMTP-сервер ${mc.host}:${mc.port} доступен`, `соединение за ${seconds(Date.now() - t0)}`); sock.destroy(); }));
      sock.once('error', done((e) => warn(`SMTP ${mc.host}:${mc.port}: ${errText(e)}`, '', 'Проверьте SMTP_HOST/SMTP_PORT/SMTP_SECURE и доступ к интернету.')));
    });
  }
}

if (MAIL_TO) {
  head(`Тестовое письмо → ${MAIL_TO}`);
  if (!mail.mailConfigured()) bad('Почта не настроена: отправлять нечем');
  else {
    try {
      const r = await mail.sendMail({ to: MAIL_TO, subject: `${brand.assistant}: тестовое письмо`, text: `Это тестовое письмо от ${brand.assistant} (${brand.company}). Если вы его читаете, восстановление пароля и уведомления о входе будут работать.` });
      ok('Письмо отправлено', r?.file ? `записано в data/outbox/${r.file} (режим file, никуда не уходит)` : 'проверьте входящие и папку «Спам»');
    } catch (e) { bad('Письмо не отправлено', String(e.message || e).slice(0, 200), 'Проверьте логин/пароль SMTP, адрес отправителя MAIL_FROM и порт.'); }
  }
}

// ───────────── итог ─────────────
console.log(`\n${bold('Итог:')} ${green(`${nOk} в порядке`)}, ${nWarn ? yellow(`${nWarn} ${plural(nWarn, 'замечание', 'замечания', 'замечаний')}`) : '0 замечаний'}, ${nFail ? red(`${nFail} ${plural(nFail, 'проблема', 'проблемы', 'проблем')}`) : '0 проблем'}`);
const uniq = [...new Set(todo)];
if (uniq.length) { console.log(`\n${bold('Что сделать:')}`); uniq.forEach((t, i) => console.log(`  ${i + 1}. ${t}`)); }
if (!ONLINE) console.log(`\n${dim('Совет: `npm run doctor -- --online` проверит ключи и ID моделей у самих провайдеров.')}`);
console.log('');
process.exit(nFail ? 1 : 0);
