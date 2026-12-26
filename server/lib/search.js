import { pipeline } from 'node:stream/promises';
import { Writable } from 'node:stream';
// Web search and page reading, with an SSRF guard (the server may live on a phone inside your LAN).
import dns from 'node:dns/promises';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { cfg } from '../config.js';
import { stripHtml, clip } from './text.js';

const ALLOW_PRIVATE = () => process.env.CAIRN_TEST_ALLOW_PRIVATE === '1';

export function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    if (l === '::1' || l === '::') return true;
    if (l.startsWith('::ffff:')) return isPrivateIp(l.slice(7));
    return /^f[cd]/.test(l) || /^fe[89ab]/.test(l);
  }
  return true;
}

async function resolveSafe(host) {
  if (net.isIP(host)) { if (isPrivateIp(host) && !ALLOW_PRIVATE()) throw new Error('blocked address'); return { address: host, family: net.isIP(host) }; }
  const list = await dns.lookup(host, { all: true, verbatim: true });
  if (!list.length) throw new Error('host not found');
  if (!ALLOW_PRIVATE() && list.some(a => isPrivateIp(a.address))) throw new Error('blocked address');
  return list[0];
}

/** GET with redirects, DNS pinning, size/time limits and transparent decompression. */
export async function safeFetch(url, { maxBytes = 1_500_000, timeout = 12_000, headers = {}, method = 'GET', body = null, redirects = 4 } = {}) {
  let u = new URL(url);
  for (let hop = 0; hop <= redirects; hop++) {
    if (!/^https?:$/.test(u.protocol)) throw new Error('unsupported protocol');
    const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
    if (![80, 443, 8080, 8443].includes(port) && !ALLOW_PRIVATE()) throw new Error('port not allowed');
    const addr = await resolveSafe(u.hostname.replace(/^\[|\]$/g, ''));
    const mod = u.protocol === 'https:' ? https : http;
    const res = await new Promise((resolve, reject) => {
      const req = mod.request({
        protocol: u.protocol, hostname: u.hostname.replace(/^\[|\]$/g, ''), port, path: u.pathname + u.search, method, timeout,
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; CairnBot/1.0; +https://localhost)', 'Accept-Encoding': 'gzip, deflate, br', Accept: '*/*', ...headers },
        agent:false, lookup: (_h, opts, cb) => opts?.all ? cb(null,[addr]) : cb(null,addr.address,addr.family)
      }, resolve);
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });
    if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
      res.destroy();
      const next = new URL(res.headers.location,u);
      if (next.origin !== u.origin && (body || Object.keys(headers).length)) throw new Error('Cross-origin redirect refused');
      u = next;
      continue;
    }
    const enc = String(res.headers['content-encoding'] || '').toLowerCase();
    const transforms = [];
    for (const coding of enc.split(',').map(x=>x.trim()).reverse()) {
      if (!coding || coding==='identity') continue;
      if (transforms.length>=2 || !['gzip','deflate','br'].includes(coding)) { res.destroy(); throw new Error('Unsupported compression'); }
      transforms.push(coding==='gzip'?zlib.createGunzip():coding==='deflate'?zlib.createInflate():zlib.createBrotliDecompress());
    }
    const chunks = [];
    let size = 0;
    await pipeline(res,...transforms,new Writable({write(chunk,_,cb) {
      size+=chunk.length;
      if (size>maxBytes) return cb(new Error('Page size limit exceeded'));
      chunks.push(chunk); cb();
    }}),{signal:AbortSignal.timeout(timeout)});
    return { status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks), url: u.href };
  }
  throw new Error('too many redirects');
}

// ───────────── search backends ─────────────
const jsonFetch = async (url, opts = {}) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(15_000), ...opts });
  if (!r.ok) throw new Error(`${new URL(url).host} ${r.status}`);
  return r.json();
};

async function tavily(q, n) {
  const j = await jsonFetch('https://api.tavily.com/search', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.search.tavily}` }, body: JSON.stringify({ query: q, max_results: n, search_depth: 'basic' }) });
  return (j.results || []).map(r => ({ title: r.title, url: r.url, snippet: r.content }));
}
async function brave(q, n) {
  const j = await jsonFetch(`https://api.search.brave.com/res/v1/web/search?${new URLSearchParams({ q, count: String(n) })}`, { headers: { 'X-Subscription-Token': cfg.search.brave, Accept: 'application/json' } });
  return (j.web?.results || []).map(r => ({ title: r.title, url: r.url, snippet: stripHtml(r.description || '') }));
}
async function serper(q, n) {
  const j = await jsonFetch('https://google.serper.dev/search', { method: 'POST', headers: { 'X-API-KEY': cfg.search.serper, 'Content-Type': 'application/json' }, body: JSON.stringify({ q, num: n }) });
  return (j.organic || []).map(r => ({ title: r.title, url: r.link, snippet: r.snippet }));
}
async function searxng(q, n) {
  const j = await jsonFetch(`${cfg.search.searxng}/search?${new URLSearchParams({ q, format: 'json' })}`);
  return (j.results || []).slice(0, n).map(r => ({ title: r.title, url: r.url, snippet: r.content }));
}
async function ddg(q, n) {
  const r = await safeFetch('https://html.duckduckgo.com/html/', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ q }).toString(), maxBytes: 600_000 });
  if (r.status !== 200) throw new Error(`duckduckgo ${r.status}`);
  const html = r.body.toString('utf8');
  const out = [];
  for (const m of html.matchAll(/<a[^>]+class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<a[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/a>|<div[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/div>)?/g)) {
    let href = m[1].replace(/&amp;/g, '&');
    const u = /[?&]uddg=([^&]+)/.exec(href);
    if (u) href = decodeURIComponent(u[1]); else if (href.startsWith('//')) href = `https:${href}`;
    if (!/^https?:\/\//.test(href) || /duckduckgo\.com\/y\.js/.test(href)) continue;
    out.push({ title: stripHtml(m[2]), url: href, snippet: stripHtml(m[3] || m[4] || '') });
    if (out.length >= n) break;
  }
  if (!out.length) throw new Error('duckduckgo returned no results');
  return out;
}
async function wikipedia(q, n) {
  const lang = /[Ѐ-ӿ]/.test(q) ? 'ru' : 'en';
  const j = await jsonFetch(`https://${lang}.wikipedia.org/w/api.php?${new URLSearchParams({ action: 'query', list: 'search', srsearch: q, format: 'json', srlimit: String(n), utf8: '1', origin: '*' })}`);
  return (j.query?.search || []).map(r => ({ title: r.title, url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(r.title.replace(/ /g, '_'))}`, snippet: stripHtml(r.snippet) }));
}

// test hook: a local JSON endpoint {results:[{title,url,snippet}]} replaces every real backend
async function testBackend(q, n) {
  const j = await jsonFetch(`${process.env.CAIRN_TEST_SEARCH_URL}/search?${new URLSearchParams({ q })}`);
  return (j.results || []).slice(0, n);
}

export function searchBackends() {
  if (process.env.CAIRN_TEST_SEARCH_URL) return [['test', testBackend]];
  const list = [];
  if (cfg.search.tavily) list.push(['tavily', tavily]);
  if (cfg.search.brave) list.push(['brave', brave]);
  if (cfg.search.serper) list.push(['serper', serper]);
  if (cfg.search.searxng) list.push(['searxng', searxng]);
  list.push(['duckduckgo', ddg], ['wikipedia', wikipedia]);
  return list;
}

export async function webSearch(query, { max = 5 } = {}) {
  const errors = [];
  for (const [name, fn] of searchBackends()) {
    try {
      const results = (await fn(query, max)).filter(r => r.url && r.title).slice(0, max);
      if (results.length) return { provider: name, results, skipped: errors };   // skipped: why earlier sources did not answer
      errors.push(`${name}: no results`);
    } catch (e) { errors.push(`${name}: ${e.message}`); }
  }
  const err = new Error(`No search backend answered (${errors.join('; ')})`);
  err.errors = errors;
  throw err;
}

// ───────────── page reading ─────────────
export async function readPage(url, { maxChars = 5000 } = {}) {
  const r = await safeFetch(url, { headers: { Accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.8' }, maxBytes: 1_800_000 });
  if (r.status >= 400) throw new Error(`HTTP ${r.status}`);
  const type = String(r.headers['content-type'] || '').toLowerCase();
  if (/pdf|image|video|audio|zip|octet/.test(type)) throw new Error(`unsupported content (${type.split(';')[0]})`);
  let raw = r.body.toString('utf8');
  let title = '';
  let text;
  if (/html/.test(type) || /^\s*<(!doctype|html)/i.test(raw)) {
    title = stripHtml(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw)?.[1] || '');
    const main = /<(article|main)[\s>][\s\S]*?<\/\1>/i.exec(raw)?.[0];
    const body = (main && main.length > 800 ? main : raw).replace(/<(nav|header|footer|aside|form|button)[\s\S]*?<\/\1>/gi, ' ');
    text = stripHtml(body);
  } else text = raw.trim();
  return { url: r.url, title: title || new URL(r.url).hostname, text: clip(text, maxChars) };
}

export const domainOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };

/** Build the <web_results> block and the source list shown in the UI. */
export function formatSources(items) {
  const lines = ['<web_results>'];
  items.forEach((s, i) => {
    lines.push(`[${i + 1}] ${s.title} — ${s.url}`);
    lines.push(s.text || s.snippet || '');
    lines.push('');
  });
  lines.push('</web_results>');
  return lines.join('\n');
}
