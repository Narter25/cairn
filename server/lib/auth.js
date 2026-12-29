// Accounts, sessions, password recovery, e-mail confirmation, profile.
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { consumeFactor, enrollment } from './factors.js';
import { captchaClient, checkCaptcha } from './captcha.js';
import { vault } from './vault.js';
import { cfg } from '../config.js';
import { openDoc, rid, sha256 } from './store.js';
import { bad, HttpError, parseCookies, setCookie, clientIp } from './http.js';
import { queueMail, sendCodeNow, template, mailConfigured } from './mail.js';

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
export const COOKIE = 'cairn_sid';

import {clearDownloads} from './downloads.js';
const usersDoc = openDoc(path.join(cfg.dataDir, 'users.json'), { users: {} });
const sessionsDoc = openDoc(path.join(cfg.dataDir, 'sessions.json'), { s: {} });
const challengeDoc = openDoc(path.join(cfg.dataDir, 'challenges.json'), { c: {} });

fs.mkdirSync(cfg.dataDir, { recursive: true, mode: 0o700 });
// A folder that already existed (made by hand, by `npm run doctor`, by an older run) keeps its old, possibly wider mode: close it to other users.
try { if (fs.statSync(cfg.dataDir).mode & 0o077) fs.chmodSync(cfg.dataDir, 0o700); } catch { /* shared storage without Unix permissions: nothing to tighten */ }
let secret;
{
  const f = path.join(cfg.dataDir, 'secret.key');
  try { secret = vault().readSync(f).toString('utf8').trim(); }
  catch (e) {
    if (e.code !== 'ENOENT') throw e;
    if (Object.keys(usersDoc.data.users).length) throw new Error('Cairn: missing secret.key in an existing account store. Restore the original file.');
    secret = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(f, vault().seal(f, secret), { mode: 0o600, flag: 'wx' });
  }
}
export const serverSecret = secret;

const byName = new Map();
const byEmail = new Map();
function reindex() {
  byName.clear(); byEmail.clear();
  for (const u of Object.values(usersDoc.data.users)) {
    byName.set(u.username.toLowerCase(), u.id);
    if (u.email) byEmail.set(u.email.toLowerCase(), u.id);
  }
}
reindex();

const deleteHooks = [];
export const onUserDeleted = (fn) => deleteHooks.push(fn);

export const DEFAULT_SETTINGS = {
  lang: 'en', theme: 'auto', glass: true, chatBackground: true, voiceId: null, voiceName: null, voiceSpeed: 1,
  notifyPush: true, notifySound: true, model: 'quartz-1.8', effort: 'auto', autoSearch: true,
  perf: 'auto', voiceAutoSend: true, enterSends: 'auto', replyFont: 'serif'
};
const SETTING_RULES = {
  lang: (v) => ['en', 'ru'].includes(v),
  theme: (v) => ['auto', 'light', 'dark'].includes(v),
  glass: (v) => typeof v === 'boolean',
  chatBackground: (v) => typeof v === 'boolean',
  voiceId: (v) => v === null || (typeof v === 'string' && /^[A-Za-z0-9_-]{4,80}$/.test(v)),
  voiceName: (v) => v === null || (typeof v === 'string' && v.length <= 80),
  voiceSpeed: (v) => typeof v === 'number' && v >= 0.6 && v <= 1.6,
  notifyPush: (v) => typeof v === 'boolean',
  notifySound: (v) => typeof v === 'boolean',
  model: (v) => typeof v === 'string' && /^[a-z0-9_.-]{2,32}$/.test(v),
  effort: (v) => ['auto', 'low', 'medium', 'high', 'max'].includes(v),
  autoSearch: (v) => typeof v === 'boolean',
  instructions:v=>typeof v==='string' && v.length<=3000,
  memory:v=>typeof v==='string' && v.length<=6000,
  providers:v=>v===null || (Array.isArray(v)&&v.length<=30&&v.every(x=>typeof x==='string'&&/^[a-z0-9_-]{1,40}$/.test(x))),
  strict:v=>typeof v==='boolean',research:v=>typeof v==='boolean',semantic:v=>typeof v==='boolean',autoTest:v=>typeof v==='boolean',
  perf: (v) => ['auto', 'on', 'off'].includes(v),                 // on = reduced effects (no blur), off = full effects
  interimVoice:v=>typeof v==='boolean',
  voiceAutoSend: (v) => typeof v === 'boolean',                    // send a voice message right after it was transcribed
  enterSends: (v) => ['auto', 'on', 'off'].includes(v),            // Enter sends (auto = on desktop, off on touch screens)
  replyFont: (v) => ['serif', 'sans'].includes(v)                  // typeface of the assistant's replies
};

// ───────────── validation ─────────────
export function validUsername(u) {
  if (typeof u !== 'string' || !/^[A-Za-z0-9_.-]{3,24}$/.test(u)) throw bad('bad_username', 'Username must be 3–24 characters: letters, digits, dot, dash or underscore');
  return u;
}
export function validPassword(p, username = '') {
  if (typeof p !== 'string' || p.length < 8) throw bad('weak_password', 'Password must be at least 8 characters');
  if (p.length > 200) throw bad('weak_password', 'Password is too long');
  if (/^(.)\1+$/.test(p) || p.toLowerCase() === String(username).toLowerCase()) throw bad('weak_password', 'Choose a less predictable password');
  return p;
}
export function validEmail(e) {
  if (typeof e !== 'string' || e.length > 254 || !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/.test(e.trim())) throw bad('bad_email', 'Enter a valid e-mail address');
  return e.trim();
}
export function validBirth(b) {
  if (typeof b !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(b)) throw bad('bad_birth', 'Enter your date of birth');
  const d = new Date(`${b}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== b) throw bad('bad_birth', 'Enter a valid date of birth');
  const now = new Date();
  if (d > now || d.getUTCFullYear() < 1900) throw bad('bad_birth', 'Enter a valid date of birth');
  let age = now.getUTCFullYear() - d.getUTCFullYear();
  const m = now.getUTCMonth() - d.getUTCMonth();
  if (m < 0 || (m === 0 && now.getUTCDate() < d.getUTCDate())) age--;
  if (age < cfg.minAge) throw new HttpError(403, 'too_young', `You must be at least ${cfg.minAge} years old to create an account`);
  return b;
}

// ───────────── passwords ─────────────
async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const h = await scrypt(pw, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${h.toString('base64')}`;
}
async function verifyPassword(pw, stored) {
  const [alg, N, r, p, salt, hash] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const want = Buffer.from(hash, 'base64');
  const got = await scrypt(pw, Buffer.from(salt, 'base64'), want.length, { N: +N, r: +r, p: +p });
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}
const DUMMY = await hashPassword('dummy-password-for-timing');

// ───────────── throttling ─────────────
const fails = new Map();
function throttleKeys(ip, name) { return [`ip:${ip}`, `u:${String(name).toLowerCase()}`]; }
function checkThrottle(keys) {
  const now = Date.now();
  for (const k of keys) {
    const f = fails.get(k);
    if (f && f.until > now) throw new HttpError(429, 'locked', 'Too many failed attempts. Try again later.', { retryAfter: Math.ceil((f.until - now) / 1000) });
  }
}
function recordFail(keys) {
  const now = Date.now();
  for (const k of keys) {
    const f = fails.get(k) || { n: 0, until: 0, last: now };
    if (now - f.last > 3600_000) f.n = 0;
    f.n++; f.last = now;
    if (f.n >= 6) f.until = now + Math.min(15 * 60_000, 30_000 * 2 ** (f.n - 6));
    fails.set(k, f);
  }
}

// ───────────── views ─────────────
export function publicUser(u) {
  return {
    id: u.id, username: u.username, email: u.email, emailVerified: !!u.emailVerified, pendingEmail: u.pendingEmail || null,
    twoFactor: !!u.factor, birth: u.birth, role: u.role, createdAt: u.createdAt, hasAvatar: !!u.avatar, avatarV: u.avatarV || 0,
    settings: { ...DEFAULT_SETTINGS, ...(u.settings || {}) }
  };
}
export const getUser = (id) => usersDoc.data.users[id] || null;
export const findByUsername = (n) => getUser(byName.get(String(n).toLowerCase()));
export const findByEmail = (e) => getUser(byEmail.get(String(e).toLowerCase()));
export const findByIdentifier = (s) => findByUsername(s) || findByEmail(s);
export const allUsers = () => Object.values(usersDoc.data.users);

// Run before accepting requests. Record each enabled family's upgrade only after
// all chat indices have committed. A failed boot is safe to retry. Once committed,
// a manual choice of 1.6 must survive subsequent restarts.
export async function upgradeSelections17(models, upgradeIndex) {
  const done = new Set(usersDoc.data.selectionUpgrades17 || []);
  const moves = new Map();
  for (const m of models) {
    if (m.version === '1.7' && m.family && !done.has(m.family)) {
      moves.set(m.family + '-1.6',m.id);
      done.add(m.family);
    }
  }
  if (!moves.size) return;
  const users = {...usersDoc.data.users};
  for (const user of Object.values(users)) {
    await upgradeIndex(user.id,moves);
    const model = moves.get(user.settings?.model);
    if (model) users[user.id] = {...user,settings:{...user.settings,model}};
  }
  await usersDoc.replace({...usersDoc.data,users,selectionUpgrades17:[...done]});
}

// Upgrade the default for new conversations once. Keep existing chats, historical
// message IDs and subsequent explicit archive choices intact.
export async function upgradeDefaults18(models) {
  const done = new Set(usersDoc.data.selectionUpgrades18 || []);
  const moves = new Map();
  for (const m of models) {
    if (m.version !== '1.8' || !m.family || done.has(m.family)) continue;
    moves.set(m.family + '-1.7',m.id);
    done.add(m.family);
  }
  if (!moves.size) return;
  const users = {...usersDoc.data.users};
  for (const user of Object.values(users)) {
    const model = moves.get(user.settings?.model);
    if (model) users[user.id] = {...user,settings:{...user.settings,model}};
  }
  await usersDoc.replace({...usersDoc.data,users,selectionUpgrades18:[...done]});
}

// ───────────── challenges (codes e-mailed to the user) ─────────────
const CODE_TTL = 15 * 60_000;
function issueCode(key, resendGapMs = 45_000) {
  const now = Date.now();
  const prev = challengeDoc.data.c[key];
  if (prev && now - prev.sentAt < resendGapMs) return null;
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  challengeDoc.data.c[key] = { h: sha256(`${code}:${key}:${secret}`), exp: now + CODE_TTL, tries: 0, sentAt: now };
  challengeDoc.save();
  return code;
}
/** A code that could not be e-mailed is of no use: forget it, so that "send again" works at once instead of after the 45 s pause. */
function dropCode(key) { if (challengeDoc.data.c[key]) { delete challengeDoc.data.c[key]; challengeDoc.save(); } }
function consumeCode(key, code) {
  const c = challengeDoc.data.c[key];
  const now = Date.now();
  if (!c || c.exp < now) throw bad('bad_code', 'The code is invalid or has expired');
  if (c.tries >= 5) { delete challengeDoc.data.c[key]; challengeDoc.save(); throw bad('bad_code', 'Too many attempts. Request a new code.'); }
  const ok = typeof code === 'string' && /^\d{6}$/.test(code.trim()) && crypto.timingSafeEqual(Buffer.from(sha256(`${code.trim()}:${key}:${secret}`)), Buffer.from(c.h));
  if (!ok) { c.tries++; challengeDoc.save(); throw bad('bad_code', 'The code is invalid or has expired'); }
  delete challengeDoc.data.c[key];
  challengeDoc.save();
}
setInterval(() => {
  const now = Date.now(); let ch = false;
  for (const [k, c] of Object.entries(challengeDoc.data.c)) if (c.exp < now - 3600_000) { delete challengeDoc.data.c[k]; ch = true; }
  for (const [k, s] of Object.entries(sessionsDoc.data.s)) if (s.exp < now) { delete sessionsDoc.data.s[k]; ch = true; }
  if (ch) { challengeDoc.save(); sessionsDoc.save(); }
}, 3600_000).unref();

// ───────────── sessions ─────────────
export function describeUA(ua = '') {
  const os = /Windows/i.test(ua) ? 'Windows' : /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iOS/i.test(ua) ? 'iOS' : /Mac OS X|Macintosh/i.test(ua) ? 'macOS' : /Linux/i.test(ua) ? 'Linux' : 'Unknown OS';
  const br = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  return `${br} on ${os}`;
}
export function createSession(req, res, uid) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  sessionsDoc.data.s[sha256(token)] = { uid, createdAt: now, lastSeen: now, exp: now + cfg.sessionDays * 86400_000, ua: describeUA(req.headers['user-agent']), ip: clientIp(req) };
  sessionsDoc.save();
  setCookie(res, COOKIE, token, { maxAge: cfg.sessionDays * 86400 });
  return token;
}
export function sessionFromReq(req) {
  const token = parseCookies(req)[COOKIE];
  if (!token) return null;
  const h = sha256(token);
  const s = sessionsDoc.data.s[h];
  if (!s) return null;
  const now = Date.now();
  if (s.exp < now) { delete sessionsDoc.data.s[h]; sessionsDoc.save(); return null; }
  const user = getUser(s.uid);
  if (!user) return null;
  if (now - s.lastSeen > 6 * 3600_000) { s.lastSeen = now; s.exp = now + cfg.sessionDays * 86400_000; sessionsDoc.save(); }
  return { user, hash: h, token };
}
export function clearSessionCookie(res) { setCookie(res, COOKIE, '', { maxAge: 0 }); }
const streams=new Map();
export function trackStream(req,res) {
  const session=sessionFromReq(req);
  if (!session) { res.end(); return; }
  const key=session.hash;
  const set=streams.get(key) || new Set();
  set.add(res); streams.set(key,set);
  const check=setInterval(()=>{
    const current=sessionsDoc.data.s[key];
    if (!current || current.exp<=Date.now()) res.end();
  },60000);
  check.unref();
  res.once('close',()=>{clearInterval(check); set.delete(res); if(!set.size) streams.delete(key);});
}
export function destroySession(hash) {
  clearDownloads(hash);
  for (const res of streams.get(hash)||[]) res.end();
  streams.delete(hash);
  delete sessionsDoc.data.s[hash]; sessionsDoc.save();
}
export function destroyUserSessions(uid, exceptHash = null) {
  for (const [h, s] of Object.entries(sessionsDoc.data.s)) if (s.uid === uid && h !== exceptHash) destroySession(h);
  sessionsDoc.save();
}
export function listSessions(uid, currentHash) {
  return Object.entries(sessionsDoc.data.s).filter(([, s]) => s.uid === uid)
    .map(([h, s]) => ({ id: h.slice(0, 12), current: h === currentHash, ua: s.ua, ip: s.ip, createdAt: s.createdAt, lastSeen: s.lastSeen }))
    .sort((a, b) => b.lastSeen - a.lastSeen);
}

// ───────────── flows ─────────────
function mailTo(user, kind, extra = {}, toEmail = user.email) {
  if (!toEmail || !mailConfigured()) return;   // no mail set up: nothing to send (and no failing retries in the log)
  const lang = user.settings?.lang || 'en';
  queueMail({ to: toEmail, kind, ...template(kind, lang, { name: user.username, ...extra }) });
}

// A confirmation code goes out at once (not through the background queue), so that the answer can say whether the mail really left.
async function mailCode(user, code, toEmail) {
  const lang = user.settings?.lang || 'en';
  return sendCodeNow({ to: toEmail, kind: 'verify', ...template('verify', lang, { name: user.username, code, minutes: CODE_TTL / 60000 }) });
}
const MAIL_ERRORS = {
  off: [503, 'mail_off', 'E-mail is not set up on this server, so no code can be sent'],
  limit: [429, 'mail_limit', 'Too many e-mails were sent just now. Try again in a little while'],
  failed: [502, 'mail_failed', 'The e-mail could not be sent. Check the address and try again']
};
const mailFailure = (r) => new HttpError(...(MAIL_ERRORS[r.reason] || MAIL_ERRORS.failed));

// A long-lived random id in an HttpOnly cookie marks a browser that has signed in to the account before; the server keeps only
// its hash (20 most recent per account). It decides whether a sign-in is "new" (LOGIN_NOTICE=new) and is not used for anything else.
const DEVICE_COOKIE = 'cairn_dev';
function rememberDevice(user, req, res) {
  const cur = parseCookies(req)[DEVICE_COOKIE];
  const id = cur && /^[A-Za-z0-9_-]{20,64}$/.test(cur) ? cur : crypto.randomBytes(18).toString('base64url');
  const h = sha256(`device:${id}`);
  if (!Array.isArray(user.devices)) user.devices = [];
  const known = user.devices.includes(h);
  if (!known) { user.devices.push(h); if (user.devices.length > 20) user.devices.splice(0, user.devices.length - 20); }
  if (id !== cur) setCookie(res, DEVICE_COOKIE, id, { maxAge: 400 * 86400 });
  return known;
}

export async function register({ username, password, email, birth, lang }, req, res) {
  validUsername(username); validPassword(password, username); validEmail(email); validBirth(birth);
  const isFirst = Object.keys(usersDoc.data.users).length === 0;
  if (!isFirst && cfg.registration === 'closed') throw new HttpError(403, 'registration_closed', 'Registration is closed on this server');
  if (byName.has(username.toLowerCase())) throw new HttpError(409, 'username_taken', 'This username is already taken');
  if (byEmail.has(email.trim().toLowerCase())) throw new HttpError(409, 'email_taken', 'An account with this e-mail already exists');
  const user = {
    id: rid(9), username, email: email.trim(), emailVerified: false, birth, role: isFirst ? 'owner' : 'user',
    pass: await hashPassword(password), createdAt: Date.now(), lastLoginAt: Date.now(),
    settings: { ...DEFAULT_SETTINGS, lang: lang === 'ru' ? 'ru' : 'en' }
  };
  rememberDevice(user, req, res);    // the browser that just signed up is not "new" the next time
  usersDoc.data.users[user.id] = user; usersDoc.save(); reindex();
  const code = issueCode(`verify:${user.id}`, 0);
  const sent = await mailCode(user, code, user.email);
  if (!sent.ok) dropCode(`verify:${user.id}`);
  createSession(req, res, user.id);
  return { user, codeMail: sent.ok ? 'sent' : sent.reason };      // the account exists either way; it stays locked until the address is confirmed
}

// A setup belongs to one verified session. The secret and recovery codes are shown only at setup.
const setups = new Map(), changing = new Set();
setInterval(() => {
  for (const [hash, entry] of setups) if (entry.expires <= Date.now()) setups.delete(hash);
}, 60000).unref();
const badFactor = () => new HttpError(403, 'bad_factor', 'Incorrect, expired or already used code');
async function requireCurrentPassword(user, password, hash) {
  const stored = user.pass;
  if (!await verifyPassword(String(password || ''), stored) || user.pass !== stored || sessionsDoc.data.s[hash]?.uid !== user.id)
    throw new HttpError(403, 'bad_credentials', 'Current password is wrong');
}
export async function setupFactor(user, hash, password) {
  await requireCurrentPassword(user, password, hash);
  if (changing.has(user.id) || user.factor) throw bad('factor_enabled', 'Two-factor authentication is already enabled');
  const { factor, publicSetup } = enrollment();
  setups.set(hash, { factor, pass: user.pass, expires: Date.now() + 600000, tries: 0 });
  return publicSetup;
}
export async function changeFactor(user, hash, { action, password, code }) {
  if (changing.has(user.id)) throw badFactor();
  const previous = user.factor;
  if (action === 'enable') {
    const setup = setups.get(hash);
    if (previous || sessionsDoc.data.s[hash]?.uid !== user.id || !setup || setup.expires <= Date.now() || setup.pass !== user.pass || ++setup.tries > 5)
      throw bad('setup_expired', 'Start setup again');
    if (!consumeFactor(setup.factor, code, false)) throw badFactor();
    setups.delete(hash);
    user.factor = setup.factor;
  } else if (action === 'disable') {
    await requireCurrentPassword(user, password, hash);
    if (changing.has(user.id) || !previous || previous !== user.factor || !consumeFactor(previous, code)) throw badFactor();
    delete user.factor;
  } else throw bad('bad_action', 'Invalid action');
  changing.add(user.id);
  destroyUserSessions(user.id, hash);
  usersDoc.save();
  try {
    await Promise.all([sessionsDoc.flush({ strict: true }), usersDoc.flush({ strict: true })]);
  } catch (e) {
    user.factor = previous;
    usersDoc.save();
    throw e;
  } finally { changing.delete(user.id); }
}

export async function login({ username, password, factor, captcha }, req, res) {
  const ip = clientIp(req);
  const name = typeof username === 'string' ? username.trim() : '';
  const user = findByIdentifier(name);
  const keys = throttleKeys(ip, user ? user.id : name);
  checkThrottle(keys);
  checkCaptcha(captchaClient(req), 'login', captcha, keys.some(k => {
    const f = fails.get(k);
    return f && f.n >= 3 && Date.now() - f.last < 3600000;
  }));
  const stored = user ? user.pass : DUMMY;
  const ok = await verifyPassword(String(password || ''), stored);
  if (!user || !ok || stored !== user.pass || getUser(user.id) !== user) {
    recordFail(keys); throw new HttpError(401, 'bad_credentials', 'Wrong username or password');
  }
  if (changing.has(user.id)) throw badFactor();
  const active = user.factor;
  if (active) {
    if (!factor) throw new HttpError(403, 'factor_required', 'Enter an authenticator or recovery code');
    if (!consumeFactor(user.factor, factor)) { recordFail(keys); throw badFactor(); }
    usersDoc.save();
    await usersDoc.flush({ strict: true });
    if (changing.has(user.id) || user.factor !== active || stored !== user.pass || getUser(user.id) !== user) throw badFactor();
  }
  for (const k of keys) fails.delete(k);
  user.lastLoginAt = Date.now();
  const known = rememberDevice(user, req, res);
  usersDoc.save();
  createSession(req, res, user.id);
  const notice = cfg.mail.loginNotice;      // always | new (default: only a browser that never signed in to this account) | off
  if (notice === 'always' || (notice === 'new' && !known)) mailTo(user, 'login', { when: new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC', ip: ip || 'unknown', ua: describeUA(req.headers['user-agent']) });
  return user;
}

export async function startReset(identifier) {
  const user = typeof identifier === 'string' && identifier.trim() ? findByIdentifier(identifier.trim()) : null;
  if (!user || !user.email) return { mailReady: mailConfigured() };
  const code = issueCode(`reset:${user.id}`);
  if (code) mailTo(user, 'reset', { code, minutes: CODE_TTL / 60000 });
  return { mailReady: mailConfigured() };
}

export async function finishReset({ identifier, code, password }) {
  const user = typeof identifier === 'string' ? findByIdentifier(identifier.trim()) : null;
  if (!user) throw bad('bad_code', 'The code is invalid or has expired');
  validPassword(password, user.username);
  consumeCode(`reset:${user.id}`, code);
  user.pass = await hashPassword(password);
  user.emailVerified = true; // the code proved control of the mailbox
  usersDoc.save();
  destroyUserSessions(user.id);
  for (const k of throttleKeys('', user.id)) fails.delete(k);
  mailTo(user, 'password');
}

export async function changePassword(user, current, next, keepHash) {
  if (!(await verifyPassword(String(current || ''), user.pass))) throw new HttpError(403, 'bad_credentials', 'Current password is wrong');
  validPassword(next, user.username);
  user.pass = await hashPassword(next); usersDoc.save();
  destroyUserSessions(user.id, keepHash);
  mailTo(user, 'password');
}

export async function resendVerification(user) {
  if (user.emailVerified && !user.pendingEmail) return;
  const target = user.pendingEmail || user.email;
  const key = user.pendingEmail ? `emailchg:${user.id}` : `verify:${user.id}`;
  const code = issueCode(key);
  if (!code) throw new HttpError(429, 'too_soon', 'Please wait a minute before requesting another code');
  const sent = await mailCode(user, code, target);
  if (!sent.ok) { dropCode(key); throw mailFailure(sent); }
}

export function confirmEmailCode(user, code) {
  if (user.pendingEmail) {
    consumeCode(`emailchg:${user.id}`, code);
    const old = user.email;
    byEmail.delete(old.toLowerCase());
    user.email = user.pendingEmail; user.pendingEmail = null; user.emailVerified = true;
    usersDoc.save(); reindex();
    mailTo(user, 'email', { email: user.email }, old);
  } else {
    consumeCode(`verify:${user.id}`, code);
    user.emailVerified = true; usersDoc.save();
  }
}

export async function updateProfile(user, patch) {
  if (patch.username != null && patch.username !== user.username) {
    validUsername(patch.username);
    const other = byName.get(patch.username.toLowerCase());
    if (other && other !== user.id) throw new HttpError(409, 'username_taken', 'This username is already taken');
    user.username = patch.username;
  }
  if (patch.birth != null && patch.birth !== user.birth) user.birth = validBirth(patch.birth);
  if (patch.email != null && patch.email.trim().toLowerCase() !== user.email.toLowerCase()) {
    validEmail(patch.email);
    if (!(await verifyPassword(String(patch.password || ''), user.pass))) throw new HttpError(403, 'bad_credentials', 'Enter your current password to change the e-mail address');
    const other = byEmail.get(patch.email.trim().toLowerCase());
    if (other && other !== user.id) throw new HttpError(409, 'email_taken', 'An account with this e-mail already exists');
    const code = issueCode(`emailchg:${user.id}`);    // one code per 45 s: changing the address must not be a way to mail strangers
    if (!code) throw new HttpError(429, 'too_soon', 'Please wait a minute before changing the e-mail address again');
    const sent = await mailCode(user, code, patch.email.trim());
    if (!sent.ok) { dropCode(`emailchg:${user.id}`); throw mailFailure(sent); }
    user.pendingEmail = patch.email.trim();
  }
  usersDoc.save(); reindex();
  return user;
}

export function updateSettings(user, patch) {
  user.settings = { ...DEFAULT_SETTINGS, ...(user.settings || {}) };
  for (const [k, v] of Object.entries(patch || {})) {
    const rule = Object.hasOwn(SETTING_RULES,k) && SETTING_RULES[k];
    if (!rule) continue;
    if (!rule(v)) throw bad('bad_setting', `Invalid value for ${k}`);
    user.settings[k] = v;
  }
  usersDoc.save();
  return user.settings;
}

// avatars
const avatarDir = () => path.join(cfg.dataDir, 'avatars');
function sniffImage(buf) {
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8) return 'jpg';
  if (buf.length > 12 && buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return 'webp';
  return null;
}
export async function setAvatar(user, buf) {
  const ext = sniffImage(buf);
  if (!ext) throw bad('bad_image', 'Use a PNG, JPEG or WebP image');
  if (buf.length > 700 * 1024) throw new HttpError(413, 'too_large', 'Avatar is too large');
  await fsp.mkdir(avatarDir(), { recursive: true, mode: 0o700 });
  if (user.avatar) await fsp.rm(path.join(avatarDir(), user.avatar), { force: true });
  user.avatar = `${user.id}.${ext}`; user.avatarV = (user.avatarV || 0) + 1;
  const file = path.join(avatarDir(), user.avatar);
  await fsp.writeFile(file, vault().seal(file, buf), { mode: 0o600 });
  usersDoc.save();
}
export async function removeAvatar(user) {
  if (user.avatar) await fsp.rm(path.join(avatarDir(), user.avatar), { force: true });
  user.avatar = null; usersDoc.save();
}
export const avatarPath = (user) => (user.avatar ? path.join(avatarDir(), user.avatar) : null);

export async function deleteUser(user, password) {
  if (!(await verifyPassword(String(password || ''), user.pass))) throw new HttpError(403, 'bad_credentials', 'Password is wrong');
  const id = user.id;
  destroyUserSessions(id);
  await removeAvatar(user);
  for (const fn of deleteHooks) { try { await fn(id); } catch (e) { console.error('[auth] delete hook failed', e.message); } }
  delete usersDoc.data.users[id]; usersDoc.save(); reindex();
}

// CLI helpers
export async function adminSetPassword(user, pw) { validPassword(pw, user.username); user.pass = await hashPassword(pw); usersDoc.save(); destroyUserSessions(user.id); }
// Offline CLI only. Persist revocation before relaxing the login requirement.
export async function adminResetFactor(user) {
  destroyUserSessions(user.id);
  for (const kind of ['reset', 'emailchg', 'verify']) dropCode(`${kind}:${user.id}`);
  await Promise.all([sessionsDoc.flush({ strict: true }), challengeDoc.flush({ strict: true })]);
  user.pendingEmail = null;
  delete user.factor;
  user.factorResetAt = Date.now();
  usersDoc.save();
  await usersDoc.flush({ strict: true });
}
export function adminSetRole(user, role) { user.role = role; usersDoc.save(); }
/** Trust the e-mail address without a code (used by tools/admin.js when mail is not set up yet); applies a pending change too. */
export function adminVerifyEmail(user) {
  if (user.pendingEmail) { user.email = user.pendingEmail; user.pendingEmail = null; }
  user.emailVerified = true; usersDoc.save(); reindex();
}
export const flushAuth = () => Promise.all([usersDoc,sessionsDoc,challengeDoc].map(d=>d.flush({strict:true})));
