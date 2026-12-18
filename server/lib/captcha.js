// First-party CAPTCHA. No external scripts, tracking cookies or IP forwarding.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { deflateSync } from 'node:zlib';
import { crc32 } from './zip.js';
import { HttpError, bad, clientIp, parseCookies, setCookie, rateLimitPeek, rateLimitOrThrow } from './http.js';
import { cfg } from '../config.js';

const glyphs = [
  '01110/10001/10001/10001/10001/10001/01110', '00100/01100/00100/00100/00100/00100/01110',
  '01110/10001/00001/00010/00100/01000/11111', '11110/00001/00001/01110/00001/00001/11110',
  '00010/00110/01010/10010/11111/00010/00010', '11111/10000/10000/11110/00001/00001/11110',
  '00110/01000/10000/11110/10001/10001/01110', '11111/00001/00010/00100/00100/01000/01000',
  '01110/10001/10001/01110/10001/10001/01110', '01110/10001/10001/01111/00001/00010/01100'
];
function pngChunk(name, data) {
  const bytes = Buffer.concat([Buffer.from(name), data]);
  const buf = Buffer.alloc(12 + data.length);
  buf.writeUInt32BE(data.length);
  bytes.copy(buf, 4);
  buf.writeUInt32BE(crc32(bytes) >>> 0, buf.length - 4);
  return buf;
}
function render(answer) {
  const w = 230, h = 64, stride = w + 1;
  const pixels = Buffer.alloc(stride * h, 248);
  for (let y = 0; y < h; y++) pixels[y * stride] = 0;
  const dot = (x, y, v) => {
    x = Math.round(x); y = Math.round(y);
    if (x >= 0 && x < w && y >= 0 && y < h) pixels[y * stride + x + 1] = v;
  };
  // Keep the foreground intact. Vary the glyph geometry instead of crossing out strokes.
  for (let j = 0; j < 5; j++) {
    const phase = crypto.randomInt(100);
    for (let x = 0; x < w; x++) dot(x, 12 + j * 10 + Math.sin(phase + x / 21) * 9, 155);
  }
  for (let n = 0; n < 360; n++) dot(crypto.randomInt(w), crypto.randomInt(h), 150);
  for (let i = 0; i < 6; i++) {
    const cx = 22 + 37 * i + crypto.randomInt(-1, 2), cy = crypto.randomInt(27, 38);
    const sx = crypto.randomInt(49, 56) / 10, sy = crypto.randomInt(50, 60) / 10;
    const skew = crypto.randomInt(-13, 14) / 100, phase = crypto.randomInt(7);
    const tilt = crypto.randomInt(-12, 13) / 100;
    const rows = glyphs[answer[i]].split('/');
    for (let y = -24; y <= 24; y++) for (let x = -18; x <= 18; x++) {
      const row = Math.floor(3.5 + (y + tilt * x) / sy);
      const col = Math.floor(2.5 + (x + skew * y + 1.4 * Math.sin(phase + y / 7)) / sx);
      if (rows[row]?.[col] === '1') dot(cx + x, cy + y, 34);
    }
  }
  const info = Buffer.alloc(13);
  info.writeUInt32BE(w); info.writeUInt32BE(h, 4); info[8] = 8;
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), pngChunk('IHDR', info),
    pngChunk('IDAT', deflateSync(pixels)), pngChunk('IEND', Buffer.alloc(0))]);
  return 'data:image/png;base64,' + png.toString('base64');
}

// Two local eSpeak NG recordings, digits 0–9 in one-second slots (12 kHz, mono, unsigned PCM8).
// Vary timing and pitch without masking consonants or sending the answer as text.
const samples = 12000;
const voices = new Map(['ru', 'en'].map(lang =>
  [lang, fs.readFileSync(new URL(`../assets/captcha-${lang}.wav`, import.meta.url))]));
function speech(digits, lang) {
  const voice = voices.get(lang) || voices.get('en');
  const chunks = [Buffer.from(voice.subarray(0, 44)), Buffer.alloc(1600, 128)];
  for (const digit of digits) {
    const start = 44 + Number(digit) * samples;
    const source = voice.subarray(start, start + samples);
    let end = samples;
    while (end && source[end - 1] === 128) end--;
    const speed = crypto.randomInt(94, 107) / 100;
    const clip = Buffer.alloc(Math.ceil(end / speed));
    const gain = crypto.randomInt(88, 106) / 100;
    for (let i = 0; i < clip.length; i++) {
      const t = i * speed, k = Math.floor(t);
      const value = source[k] + (source[k + 1] - source[k]) * (t - k);
      clip[i] = Math.round(128 + (value - 128) * gain);
    }
    chunks.push(clip, Buffer.alloc(crypto.randomInt(3600, 5500), 128));
  }
  const wav = Buffer.concat(chunks);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.writeUInt32LE(wav.length - 44, 40);
  return wav.toString('base64');
}

const pending = new Map(), macKey = crypto.randomBytes(32);
const sign = (id, value) => crypto.createHmac('sha256', macKey).update(id + ':' + value).digest();
const validFor = 3 * 60000;
// A fresh browser receives a short-lived first-party cookie. No identifier goes to a third party.
export function captchaClient(req, res) {
  let token = parseCookies(req).cairn_captcha;
  if (!/^[\w-]{32}$/.test(token || '')) {
    if (!res) return '';
    token = crypto.randomBytes(24).toString('base64url');
  }
  if (res) setCookie(res, 'cairn_captcha', token, { maxAge: 600, sameSite: 'Strict' });
  return sign(clientIp(req), token).toString('hex');
}
export function issueCaptcha(client, purpose, lang) {
  if (!['register', 'forgot', 'login'].includes(purpose)) throw bad('bad_purpose', 'Invalid CAPTCHA purpose');
  if (rateLimitPeek(`captcha-fail:${client}`) >= 5)
    rateLimitOrThrow(`captcha-fail:${client}`, 5, 120000);
  const id = crypto.randomBytes(18).toString('base64url');
  const digits = String(crypto.randomInt(1000000)).padStart(6, '0');
  const now = Date.now();
  for (const [key, item] of pending)
    if (item.expires <= now || (item.client === client && item.purpose === purpose)) pending.delete(key);
  if (pending.size >= 4096) pending.delete(pending.keys().next().value);
  pending.set(id, { client, purpose, expires: now + validFor, hash: sign(id, digits) });
  return { id, image: render(digits), audio: speech(digits, lang) };
}
export function checkCaptcha(client, purpose, response, suspicious = false) {
  if (cfg.captcha === 'off' || (purpose === 'login' && cfg.captcha === 'auto' && !suspicious)) return;
  const id = response?.id, item = pending.get(id);
  if (!client || !item || item.client !== client || item.purpose !== purpose || item.expires <= Date.now())
    throw new HttpError(403, 'captcha_required', 'Complete the CAPTCHA');
  pending.delete(id);
  if (typeof response.answer !== 'string' || !/^\d{6}$/.test(response.answer) ||
      !crypto.timingSafeEqual(item.hash, sign(id, response.answer))) {
    rateLimitOrThrow(`captcha-fail:${client}`, 5, 120000);
    throw new HttpError(403, 'captcha_invalid', 'Incorrect CAPTCHA');
  }
}
