// Voice: speech synthesis with Fish Audio (cached on disk), speech recognition (Groq Whisper and/or
// Fish Audio ASR), and the two voices Cairn speaks with (one male, one female: config/voices.json).
import { vault } from './vault.js';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { cfg, voicesConfig, providerKeys, providerBase } from '../config.js';
import { HttpError, bad } from './http.js';

const fishBase = () => (cfg.testing.fishBase || cfg.fish.base).replace(/\/+$/, '');
export const ttsAvailable = () => !!cfg.fish.key;
export const asrAvailable = () => cfg.asrOrder.some(p => (p === 'groq' && providerKeys('groq').length > 0) || (p === 'fish' && !!cfg.fish.key));

// small concurrency gate: Fish's free developer tier allows only a couple of parallel requests
let active = 0;
const waiters = [];
async function gate(fn, max = 2) {
  if (active >= max) await new Promise(r => waiters.push(r));
  active++;
  try { return await fn(); } finally { active--; waiters.shift()?.(); }
}

// ───────────── synthesis ─────────────
const cacheDir = () => path.join(cfg.dataDir, 'tts-cache');
let lastTrim = 0;
async function trimCache() {
  if (Date.now() - lastTrim < 600_000) return;
  lastTrim = Date.now();
  try {
    const names = await fsp.readdir(cacheDir());
    const stats = [];
    let total = 0;
    for (const n of names) { try { const s = await fsp.stat(path.join(cacheDir(), n)); stats.push({ n, t: s.atimeMs || s.mtimeMs, size: s.size }); total += s.size; } catch { /* gone */ } }
    const LIMIT = 300 * 1024 * 1024;
    if (total <= LIMIT) return;
    stats.sort((a, b) => a.t - b.t);
    for (const s of stats) { if (total <= LIMIT * 0.8) break; await fsp.rm(path.join(cacheDir(), s.n), { force: true }); total -= s.size; }
  } catch { /* no cache yet */ }
}

export function speechText(s) {
  return String(s || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_~#>|]+/g, ' ')
    .replace(/⟦cairn\|[^⟧]*⟧/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

export async function synthesize({ text, voiceId = null, speed = 1 }) {
  if (!cfg.fish.key) throw new HttpError(503, 'tts_unavailable', 'Fish Audio is not configured on this server');
  const chosen = voiceFor(voiceId);                                  // whatever the client asked for, only one of the two voices is ever requested
  if (!chosen) throw new HttpError(503, 'tts_unavailable', 'No voice is configured (config/voices.json)');
  const clean = speechText(text).slice(0, 1800);
  if (!clean) throw bad('empty_text', 'Nothing to read aloud');
  const sp = Math.min(1.6, Math.max(0.6, Number(speed) || 1));
  const key = crypto.createHash('sha256').update(`${cfg.fish.ttsModel}|${chosen.id}|${sp}|${clean}`).digest('hex').slice(0, 40);
  const file = path.join(cacheDir(), `${key}.mp3`);
  try { const buf = await vault().read(file); fsp.utimes(file, new Date(), new Date()).catch(() => {}); return { buffer: buf, mime: 'audio/mpeg', cached: true }; } catch { /* miss */ }

  const call = (body) => fetch(`${fishBase()}/v1/tts`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.fish.key}`, 'Content-Type': 'application/json', model: cfg.fish.ttsModel },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000)
  });
  const full = { text: clean, format: 'mp3', mp3_bitrate: 128, normalize: true, latency: 'balanced', prosody: { speed: sp, volume: 0 }, reference_id: chosen.id };
  const res = await gate(async () => {
    let r;
    try { r = await call(full); } catch (e) { throw new HttpError(502, 'tts_network', `Could not reach Fish Audio (${e.cause?.code || e.message})`); }
    if (r.status === 400 || r.status === 422) { await r.arrayBuffer().catch(() => {}); try { r = await call({ text: clean, format: 'mp3', reference_id: chosen.id }); } catch (e) { throw new HttpError(502, 'tts_network', e.message); } }
    if (r.status === 429) { await new Promise(s => setTimeout(s, 1500)); try { r = await call(full); } catch (e) { throw new HttpError(502, 'tts_network', e.message); } }
    return r;
  });
  if (!res.ok) {
    const msg = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
    if (res.status === 401 || res.status === 403) throw new HttpError(503, 'tts_auth', 'Fish Audio rejected the API key');
    if (res.status === 402) throw new HttpError(503, 'tts_credit', 'Fish Audio balance is empty');
    if (res.status === 429) throw new HttpError(429, 'tts_busy', 'Fish Audio is busy, try again in a moment');
    throw new HttpError(502, 'tts_failed', `Fish Audio error ${res.status}: ${msg}`);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length < 200) throw new HttpError(502, 'tts_failed', 'Fish Audio returned an empty clip');
  await fsp.mkdir(cacheDir(), { recursive: true, mode: 0o700 });
  fsp.writeFile(file, vault().seal(file, buffer), { mode: 0o600 }).then(trimCache).catch(() => {});
  return { buffer, mime: 'audio/mpeg', cached: false };
}

// ───────────── recognition ─────────────
function extFor(mime = '', name = '') {
  const n = (name.split('.').pop() || '').toLowerCase();
  if (/^(mp3|wav|m4a|mp4|ogg|opus|flac|webm|aac|weba)$/.test(n)) return n === 'weba' ? 'webm' : n;
  if (/webm/.test(mime)) return 'webm';
  if (/ogg|opus/.test(mime)) return 'ogg';
  if (/mp4|m4a|aac/.test(mime)) return 'm4a';
  if (/wav/.test(mime)) return 'wav';
  if (/mpeg|mp3/.test(mime)) return 'mp3';
  return 'webm';
}

// Only timestamp file attachments. Voice commands must receive the plain text.
export function timedTranscript(j) {
  const plain = String(j.text || '').trim();
  if (!Array.isArray(j.segments) || !j.segments.length) return plain;
  const lines = [];
  for (const { start, text } of j.segments) {
    if (!Number.isFinite(start) || start < 0 || typeof text !== 'string') return plain;
    const time = `${Math.floor(start / 60)}:${String(Math.floor(start % 60)).padStart(2, '0')}`;
    if (text.trim()) lines.push(`[${time}] ${text.trim()}`);
  }
  return lines.join('\n') || plain;
}

async function asrGroq(buf, { mime, name, lang, timed }) {
  const key = providerKeys('groq')[0];
  const form = new FormData();
  form.append('file', new Blob([buf], { type: mime || 'audio/webm' }), `audio.${extFor(mime, name)}`);
  form.append('model', process.env.GROQ_ASR_MODEL || 'whisper-large-v3-turbo');
  form.append('response_format', timed ? 'verbose_json' : 'json');
  form.append('temperature', '0');
  if (lang) form.append('language', lang);
  const r = await fetch(`${providerBase('groq')}/audio/transcriptions`, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(90_000) });
  if (!r.ok) throw new Error(`Groq ASR ${r.status}: ${(await r.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160)}`);
  const j = await r.json();
  return { text: timed ? timedTranscript(j) : String(j.text || '').trim(), language: j.language || null, provider: 'groq' };
}

async function asrFish(buf, { mime, name, lang }) {
  const form = new FormData();
  form.append('audio', new Blob([buf], { type: mime || 'audio/webm' }), `audio.${extFor(mime, name)}`);
  form.append('ignore_timestamps', 'true');
  if (lang) form.append('language', lang);
  const headers = { Authorization: `Bearer ${cfg.fish.key}` };
  if (cfg.fish.asrModel) headers.model = cfg.fish.asrModel;
  const r = await fetch(`${fishBase()}/v1/asr`, { method: 'POST', headers, body: form, signal: AbortSignal.timeout(90_000) });
  if (!r.ok) throw new Error(`Fish ASR ${r.status}: ${(await r.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160)}`);
  const j = await r.json();
  return { text: String(j.text || '').trim(), language: j.language || null, provider: 'fish' };
}

export async function transcribe(buf, opts = {}) {
  const errs = [];
  for (const p of cfg.asrOrder) {
    try {
      if (p === 'groq' && providerKeys('groq').length) return await asrGroq(buf, opts);
      if (p === 'fish' && cfg.fish.key) return await asrFish(buf, opts);
    } catch (e) { errs.push(e.message); }
  }
  if (!errs.length) throw new HttpError(503, 'asr_unavailable', 'Speech recognition is not configured (set GROQ_API_KEY or FISH_API_KEY)');
  throw new HttpError(502, 'asr_failed', `Speech recognition failed: ${errs.join(' | ')}`);
}

// ───────────── the two voices ─────────────
/** [{ id, name, gender }] — at most two, from config/voices.json: one male and one female. Nothing is looked up in Fish Audio's library. */
export function configuredVoices() {
  const out = [];
  for (const v of voicesConfig.voices || []) {
    if (out.length < 2 && v && typeof v.reference_id === 'string' && /^[A-Za-z0-9_-]{4,80}$/.test(v.reference_id)) out.push({ id: v.reference_id, name: String(v.name || 'Voice').slice(0, 40), gender: v.gender === 'male' ? 'male' : 'female' });
  }
  return out;
}
/** The voice to speak with: the requested one if it is one of the two, otherwise the first (also for a choice saved before there were only two). */
export const voiceFor = (id) => { const all = configuredVoices(); return all.find(v => v.id === id) || all[0] || null; };

export async function listVoices() {
  const voices = configuredVoices();
  return { available: ttsAvailable() && voices.length > 0, voices, model: ttsAvailable() ? cfg.fish.ttsModel : null };
}
