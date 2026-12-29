// Central configuration: .env loading + typed settings + JSON config files.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Names (never values) whose source is easy to get wrong, for the start-up banner and `npm run doctor`:
//   shadowed   - set in the environment (an `export` in the shell or in ~/.bashrc) and, with another value, in the file: the environment wins.
//   duplicated - written more than once in the file with different values: the first line wins.
const envNotes = { shadowed: new Set(), duplicated: new Set() };

function loadEnvFile(file) {
  let txt;
  try { txt = fs.readFileSync(file, 'utf8'); } catch { return false; }
  const seen = new Map(); // name -> value of its first line in this file
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1).replace(/\\n/g, '\n');
    else v = v.replace(/\s+#.*$/, '');
    if (seen.has(m[1])) { if (seen.get(m[1]) !== v) envNotes.duplicated.add(m[1]); continue; }
    seen.set(m[1], v);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
    else if (v !== '' && process.env[m[1]] !== v) envNotes.shadowed.add(m[1]);
  }
  return true;
}
loadEnvFile(process.env.CAIRN_ENV_FILE || path.join(ROOT, '.env'));

/** Settings whose value does not come from where the file suggests: { shadowed: [names], duplicated: [names] }. Values are never returned. */
export function envConflicts() { return { shadowed: [...envNotes.shadowed], duplicated: [...envNotes.duplicated] }; }

const env = process.env;
const num = (k, d) => { const n = Number(env[k]); return Number.isFinite(n) && env[k] !== '' && env[k] != null ? n : d; };
const str = (k, d = '') => (env[k] != null && env[k] !== '' ? String(env[k]) : d);
const bool = (k, d = false) => (env[k] == null || env[k] === '' ? d : /^(1|true|yes|on)$/i.test(env[k]));
// An API key is plain printable ASCII. Anything else (a Russian placeholder, text with spaces, an invisible character copied
// from a web page) can never be sent in an HTTP header, so such a value is treated as "not set" and reported at start-up
// and by `npm run doctor` instead of failing later with a confusing network error.
const keyShaped = (s) => /^[\x21-\x7e]+$/.test(s);
const keyStr = (k) => { const v = str(k).trim(); return keyShaped(v) ? v : ''; };

function readJson(name) {
  const file = path.join(ROOT, 'config', name);
  const local = path.join(ROOT, 'config', name.replace(/\.json$/, '.local.json'));
  const f = fs.existsSync(local) ? local : file; // *.local.json overrides, so updates never clobber your edits
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}

const dataDir = path.resolve(ROOT, str('DATA_DIR', './data'));
const keyFile = k => str(k) ? path.resolve(ROOT, str(k)) : '';
const captcha = str('CAPTCHA_MODE', 'auto');
if (!['auto', 'always', 'off'].includes(captcha)) throw new Error('CAPTCHA_MODE must be auto, always or off');
const publicUrlSet = Boolean(str('PUBLIC_URL'));
const publicUrl = str('PUBLIC_URL', `http://localhost:${num('PORT', 8787)}`).replace(/\/+$/, '');
// How many reverse proxies / tunnels stand in front of Cairn and may be believed about X-Forwarded-* (0 = none, 1 = one tunnel or proxy).
const proxyRaw = str('TRUST_PROXY');
const proxyHops = /^\d{1,2}$/.test(proxyRaw) ? Number(proxyRaw) : /^(true|yes|on)$/i.test(proxyRaw) ? 1 : 0;

export const cfg = {
  root: ROOT,
  port: num('PORT', 8787),
  host: str('HOST', str('IP', '127.0.0.1')), // some hosts (alwaysdata) hand the address to listen on over as IP
  publicUrl,
  publicUrlSet,
  secureCookies: /^https:/i.test(publicUrl) || proxyHops > 0,
  trustProxy: proxyHops > 0,
  proxyHops,
  tls: { cert: str('TLS_CERT'), key: str('TLS_KEY') },
  dataDir,
  dataKeyFile: keyFile('DATA_KEY_FILE'),
  backupKeyFile: keyFile('BACKUP_KEY_FILE'),
  captcha,
  registration: str('REGISTRATION', 'open'),
  minAge: num('MIN_AGE', 13),
  sessionDays: num('SESSION_DAYS', 90),
  maxUploadBytes: Math.round(num('MAX_UPLOAD_MB', 25) * 1024 * 1024),
  // Optional cap on the whole data directory, for small free hosts (e.g. a 100 MB account). 0 = no cap. See lib/disk.js.
  maxDataBytes: Math.round(Math.max(0, num('MAX_DATA_MB', 0)) * 1024 * 1024),
  fish: {
    key: keyStr('FISH_API_KEY'),
    ttsModel: str('FISH_TTS_MODEL', 's2.1-pro-free'),
    asrModel: str('FISH_ASR_MODEL', 'transcribe-1-pro'),
    base: str('FISH_BASE_URL', 'https://api.fish.audio')
  },
  asrOrder: str('ASR_PROVIDER', 'groq,fish').split(',').map(s => s.trim()).filter(Boolean),
  search: {
    tavily: keyStr('TAVILY_API_KEY'),
    brave: keyStr('BRAVE_API_KEY'),
    serper: keyStr('SERPER_API_KEY'),
    searxng: str('SEARXNG_URL').replace(/\/+$/, '')
  },
  mail: {
    transport: str('MAIL_TRANSPORT', 'smtp'),
    host: str('SMTP_HOST'),
    port: num('SMTP_PORT', 587),
    secure: str('SMTP_SECURE', 'starttls'),
    user: str('SMTP_USER'),
    pass: str('SMTP_PASS'),
    from: str('MAIL_FROM', 'Cairn <no-reply@localhost>'),
    resendKey: keyStr('RESEND_API_KEY'),
    brevoKey: keyStr('BREVO_API_KEY'),
    // Volume control for a public server: e-mails per UTC day (0 = no cap) and when to send the "new sign-in" notice.
    dailyLimit: Math.max(0, Math.floor(num('MAIL_DAILY_LIMIT', 0))),
    loginNotice: /^(always|new|off)$/i.test(str('LOGIN_NOTICE')) ? str('LOGIN_NOTICE').toLowerCase() : 'new'
  },
  vapidSubject: str('VAPID_SUBJECT', 'mailto:admin@localhost'),
  termuxNotify: bool('TERMUX_NOTIFY'),
  // Paid plans (Topaz, Sapphire) are sold for Telegram Stars through a bot. All three of the first values are needed; with any of them
  // missing the paywall is off and every model stays free. docs/BILLING.md has the whole story.
  telegram: {
    token: keyStr('TELEGRAM_BOT_TOKEN'),                          // from @BotFather: 123456789:AA…
    username: str('TELEGRAM_BOT_USERNAME').replace(/^@/, ''),     // the bot's @name, without the @
    webhookSecret: keyStr('TELEGRAM_WEBHOOK_SECRET'),             // Telegram sends it with every update; anything else is refused
    adminId: str('TELEGRAM_ADMIN_ID').replace(/\D/g, ''),         // your own numeric Telegram id: payment questions and /grant, /refund reach only you
    recurring: bool('BILLING_RECURRING', true)                    // the monthly plans renew by themselves (a Telegram Stars subscription)
  },
  // test hooks (never needed in production)
  testing: {
    providerBase: str('CAIRN_TEST_PROVIDER_BASE'),   // redirect every LLM provider to a mock server
    fishBase: str('CAIRN_TEST_FISH_BASE'),
    telegramBase: str('CAIRN_TEST_TELEGRAM_BASE'),             // redirect the Telegram Bot API to a mock server
    fastLimits: bool('CAIRN_TEST_FAST')
  }
};

export const providers = readJson('providers.json');
// A local override copied without optIn must not implicitly enable the relay.
if (providers.nixory) providers.nixory.optIn = true;
export const modelsConfig = readJson('models.json');
// Existing local configurations only opt into the archive by listing the versions they want.
export const generationProfiles = Array.isArray(modelsConfig.previousGenerations) && modelsConfig.previousGenerations.length
  ? readJson('generations.json').models : [];
export const voicesConfig = readJson('voices.json');
export const plansConfig = readJson('plans.json');

export const brand = modelsConfig.brand;
export const WINDOW_MS = (cfg.testing.fastLimits ? 0.02 : modelsConfig.windowHours) * 3600 * 1000;

export function providerKeys(name) {
  const p = providers[name];
  if (!p) return [];
  return str(p.keyEnv).split(',').map(s => s.trim()).filter(s => s && keyShaped(s));
}

/** Key variables that are set but hold something that cannot be a key (see keyShaped): [{ env, length }]. Values are never returned. */
export function misshapenKeys() {
  const names = new Set([...Object.values(providers).map(p => p.keyEnv), 'FISH_API_KEY', 'TAVILY_API_KEY', 'BRAVE_API_KEY', 'SERPER_API_KEY', 'RESEND_API_KEY', 'BREVO_API_KEY']);
  const out = [];
  for (const name of names) {
    const raw = str(name).trim();
    if (raw && raw.split(',').map(s => s.trim()).filter(Boolean).some(s => !keyShaped(s))) out.push({ env: name, length: raw.length });
  }
  return out;
}

export function providerBase(name) {
  if (cfg.testing.providerBase) return `${cfg.testing.providerBase}/${name}`;
  return providers[name].baseUrl.replace(/\/+$/, '');
}

export function maskKey(k) {
  if (!k) return '(not set)';
  return k.length <= 10 ? '***' : `${k.slice(0, 4)}…${k.slice(-3)}`;
}

// Secrets never leave the server. Text that comes back from a provider or from the network stack (error bodies, URLs in
// messages) goes through redact() before it is logged or shown, so even a provider that echoes the key in its error cannot leak it.
const SECRET_NAME = /(API_KEY|_KEY|_PASS|PASSWORD|SECRET|TOKEN)$/i;
const secretValues = [...new Set(Object.entries(env)
  .filter(([k, v]) => v && SECRET_NAME.test(k) && k !== 'TLS_KEY')
  .flatMap(([, v]) => String(v).split(',').map(s => s.trim()).filter(s => s.length >= 8)))]
  .sort((a, b) => b.length - a.length);
const KEY_SHAPES = /\b(?:gsk_|nvapi-|sk-or-v1-|sk-|tvly-|AIza|xkeysib-|xsmtpsib-|re_)[A-Za-z0-9_\-*.]{6,}/g;
export function redact(text) {
  let s = String(text ?? '');
  for (const v of secretValues) if (s.includes(v)) s = s.split(v).join('[hidden]');
  return s
    .replace(KEY_SHAPES, '[hidden]')
    .replace(/(\bBearer\s+)[A-Za-z0-9._~+\/=-]{12,}/gi, '$1[hidden]')
    .replace(/([?&](?:api[_-]?key|key|token|access_token)=)[^&\s"']{6,}/gi, '$1[hidden]');
}
