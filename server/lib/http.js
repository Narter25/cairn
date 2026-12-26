// Minimal HTTP toolkit: router, body parsing, cookies, static files, security headers, rate limiting.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { vault } from './vault.js';
import { pipeline } from 'node:stream/promises';
import { cfg, redact } from '../config.js';

export class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(redact(message || code));
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}
export const bad = (code, msg, extra) => new HttpError(400, code, msg, extra);
export const unauthorized = (msg = 'Sign in required') => new HttpError(401, 'unauthorized', msg);
export const forbidden = (msg = 'Forbidden') => new HttpError(403, 'forbidden', msg);
export const notFound = (msg = 'Not found') => new HttpError(404, 'not_found', msg);

export const MIME = {
  html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8', webmanifest: 'application/manifest+json', svg: 'image/svg+xml', png: 'image/png',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon', avif: 'image/avif',
  txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8', csv: 'text/csv; charset=utf-8', xml: 'application/xml; charset=utf-8',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg',
  opus: 'audio/ogg', m4a: 'audio/mp4', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', pdf: 'application/pdf',
  zip: 'application/zip', wasm: 'application/wasm', map: 'application/json'
};
export const mimeFor = (name) => MIME[(name.split('.').pop() || '').toLowerCase()] || 'application/octet-stream';

// ───────────── responses ─────────────
const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin'
};

export function appCsp() {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob: https:",
    "connect-src 'self'",
    "frame-src 'self' blob:",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'self'"
  ].join('; ');
}

export function send(res, status, body, headers = {}) {
  if (res.headersSent) return;
  const buf = body == null ? Buffer.alloc(0) : Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  res.writeHead(status, { ...BASE_HEADERS, 'Content-Length': buf.length, ...headers });
  res.end(buf);
}

export function json(res, status, obj, headers = {}) {
  send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
}

export function sendError(res, err) {
  if (err instanceof HttpError) {
    // Upstream speech errors can include internal model identifiers and response bodies.
    const message = err.code?.startsWith('tts_') ? 'Speech playback is unavailable.'
      : err.code?.startsWith('asr_') ? 'Speech recognition is unavailable.' : err.message;
    return json(res, err.status, { error: { code: err.code, message, ...err.extra } });
  }
  console.error('[error]', err);
  return json(res, 500, { error: { code: 'internal', message: 'Internal server error' } });
}

// ───────────── request parsing ─────────────
export async function readBody(req, limit = 2 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, 'too_large', 'Request body too large');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

export async function readJson(req, limit = 2 * 1024 * 1024) {
  const buf = await readBody(req, limit);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch { throw bad('bad_json', 'Invalid JSON body'); }
}

export function parseCookies(req) {
  const out = {};
  const h = req.headers.cookie;
  if (!h) return out;
  for (const part of h.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* skip */ }
  }
  return out;
}

export function setCookie(res, name, value, opts = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', `SameSite=${opts.sameSite || 'Lax'}`];
  if (opts.maxAge != null) parts.push(`Max-Age=${Math.floor(opts.maxAge)}`);
  if (cfg.secureCookies) parts.push('Secure');
  const prev = res.getHeader('Set-Cookie');
  const list = prev ? (Array.isArray(prev) ? prev : [prev]) : [];
  list.push(parts.join('; '));
  res.setHeader('Set-Cookie', list);
}

/** What our own proxy wrote into a forwarded header. With N trusted proxies in front of us that is the Nth entry from the right:
 *  everything to its left can be forged by the client, so the first entry must never be believed. */
function forwarded(req, name) {
  const raw = req.headers[name];
  if (!cfg.trustProxy || !raw) return '';
  const parts = String(raw).split(',').map((s) => s.trim()).filter(Boolean);
  return parts[Math.max(0, parts.length - cfg.proxyHops)] || '';
}

export function clientIp(req) {
  return (forwarded(req, 'x-forwarded-for') || req.socket.remoteAddress || '').replace(/^::ffff:/, '');
}

export function requestOrigin(req) {
  const proto = forwarded(req, 'x-forwarded-proto') || (req.socket.encrypted ? 'https' : 'http');
  return `${proto}://${req.headers.host}`;
}

/** CSRF defence for state-changing requests: custom header + same-origin check. */
export function assertSameOrigin(req) {
  const m = req.method;
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return;
  if (req.headers['x-cairn'] !== '1') throw forbidden('Missing X-Cairn header');
  const origin = req.headers.origin;
  if (origin) {
    let host;
    try { host = new URL(origin).host; } catch { throw forbidden('Bad origin'); }
    if (host !== req.headers.host) throw forbidden('Cross-origin request blocked');
  }
}

// ───────────── router ─────────────
export class Router {
  constructor() { this.routes = []; }
  add(method, pattern, handler, opts = {}) {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/\/:([A-Za-z_]+)(\*)?/g, (_, k, star) => { keys.push(k); return star ? '/(.+)' : '/([^/]+)'; }) + '/?$');
    this.routes.push({ method, re, keys, handler, opts });
    return this;
  }
  get(p, h, o) { return this.add('GET', p, h, o); }
  post(p, h, o) { return this.add('POST', p, h, o); }
  put(p, h, o) { return this.add('PUT', p, h, o); }
  patch(p, h, o) { return this.add('PATCH', p, h, o); }
  delete(p, h, o) { return this.add('DELETE', p, h, o); }
  match(method, pathname) {
    for (const r of this.routes) {
      if (r.method !== method) continue;
      const m = r.re.exec(pathname);
      if (!m) continue;
      const params = {};
      r.keys.forEach((k, i) => { try { params[k] = decodeURIComponent(m[i + 1]); } catch { params[k] = m[i + 1]; } });
      return { route: r, params };
    }
    return null;
  }
}

// ───────────── rate limiting ─────────────
const buckets = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (b.reset < now) buckets.delete(k);
}, 60_000).unref();

/** Returns seconds to wait, or 0 if the call is allowed. */
export function rateLimit(key, max, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.reset < now) { b = { n: 0, reset: now + windowMs }; buckets.set(key, b); }
  b.n++;
  return b.n > max ? Math.ceil((b.reset - now) / 1000) : 0;
}
export function rateLimitOrThrow(key, max, windowMs, msg = 'Too many requests, slow down') {
  const wait = rateLimit(key, max, windowMs);
  if (wait) throw new HttpError(429, 'rate_limited', msg, { retryAfter: wait });
}
export function rateLimitPeek(key) { const b = buckets.get(key); return b && b.reset > Date.now() ? b.n : 0; }
export function rateLimitReset(key) { buckets.delete(key); }

// ───────────── static files ─────────────
const staticCache = new Map(); // file -> {mtimeMs,size,etag,raw,gzip}

export async function serveStatic(req, res, root, rel, { immutable = false } = {}) {
  let p = path.normalize(decodeURIComponent(rel)).replace(/^([/\\])+/, '');
  if (p.split(path.sep).includes('..')) return send(res, 400, 'Bad path');
  const file = path.join(root, p);
  if (!file.startsWith(root)) return send(res, 400, 'Bad path');
  let st;
  try { st = await fsp.stat(file); } catch { return false; }
  if (st.isDirectory()) return false;
  const type = mimeFor(file);
  const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  const headers = {
    'Content-Type': type,
    ETag: etag,
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    ...(type.startsWith('text/html') ? { 'Content-Security-Policy': appCsp(), 'X-Frame-Options': 'SAMEORIGIN' } : {})
  };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ...BASE_HEADERS, ETag: etag }); res.end(); return true; }
  const compressible = /^(text\/|application\/(json|javascript|manifest\+json|xml)|image\/svg)/.test(type);
  const ae = String(req.headers['accept-encoding'] || '');
  if (compressible && st.size > 800 && /\bgzip\b/.test(ae)) {
    let c = staticCache.get(file);
    if (!c || c.etag !== etag) {
      const raw = await fsp.readFile(file);
      c = { etag, gzip: zlib.gzipSync(raw, { level: 6 }) };
      staticCache.set(file, c);
    }
    send(res, 200, req.method === 'HEAD' ? null : c.gzip, { ...headers, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding', 'Content-Length': c.gzip.length });
    return true;
  }
  res.writeHead(200, { ...BASE_HEADERS, ...headers, 'Content-Length': st.size });
  if (req.method === 'HEAD') { res.end(); return true; }
  fs.createReadStream(file).pipe(res);
  return true;
}

/** Stream a file with Range support (audio/video playback needs it). */
export async function sendFileRanged(req, res, file, { type, filename, size, inline = true, headers = {} } = {}) {
  try { await fsp.access(file); } catch { throw notFound(); }
  const range = req.headers.range;
  const base = {
    'Content-Type': type || mimeFor(file),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=3600',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(filename || path.basename(file))}`,
    ...headers
  };
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    if (m) {
      let start = m[1] === '' ? Math.max(0, size - Number(m[2])) : Number(m[1]);
      let end = m[1] !== '' && m[2] !== '' ? Number(m[2]) : size - 1;
      if (start >= size || end >= size || start > end) { res.writeHead(416, { ...BASE_HEADERS, 'Content-Range': `bytes */${size}` }); return res.end(); }
      res.writeHead(206, { ...BASE_HEADERS, ...base, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
      if (req.method === 'HEAD') return res.end();
      return pipeline(vault().stream(file, { start, end, size }), res);
    }
  }
  res.writeHead(200, { ...BASE_HEADERS, ...base, 'Content-Length': size });
  if (req.method === 'HEAD') return res.end();
  return pipeline(vault().stream(file, { size }), res);
}
