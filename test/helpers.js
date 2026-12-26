// Test helpers: start the real server on mock providers, a tiny cookie-keeping HTTP client, SSE reader.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

// Keep all default storage keys, including those of child processes, in a disposable home.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-test-home-'));
process.env.HOME = home;
process.on('exit', () => fs.rmSync(home, { recursive: true, force: true }));

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function freePort() {
  return new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
}

export async function startServer({ env = {}, port = null } = {}) {
  // Two listeners need a free pair. Probe the mock port as well.
  if (!port) {
    for (let attempt=0;attempt<30;attempt++) {
      const first=await freePort();
      if (first>64535) continue;
      const available=await new Promise(resolve=>{
        const socket=net.createServer();
        socket.once('error',()=>resolve(false));
        socket.listen(first+1000,'127.0.0.1',()=>socket.close(()=>resolve(true)));
      });
      if (available) { port=first; break; }
    }
    if (!port) throw new Error('No free test port pair');
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-test-'));
  const child = spawn(process.execPath, [path.join(ROOT, 'tools/dev-mock.js'), String(port), dir], { env: { ...process.env, DATA_KEY_FILE: '', CAPTCHA_MODE: 'off', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(`${base}/api/health`); if (r.ok) break; } catch { /* not yet */ }
    await new Promise(r => setTimeout(r, 100));
    if (i === 79) throw new Error(`server did not start:\n${out}`);
  }
  return {
    base, port, dir, mock: `http://127.0.0.1:${port + 1000}`, output: () => out,
    async stop() { child.kill('SIGTERM'); await new Promise(r => child.once('exit', r)); fs.rmSync(dir, { recursive: true, force: true }); }
  };
}

/** A browser-like client: keeps cookies, always sends the CSRF header, parses JSON. */
export class Client {
  constructor(base) { this.base = base; this.cookie = ''; }
  headers(extra = {}) { return { 'X-Cairn': '1', ...(this.cookie ? { Cookie: this.cookie } : {}), ...extra }; }
  keep(res) {
    const list = res.headers.getSetCookie?.() || [];
    for (const c of list) {
      const [pair] = c.split(';');
      const [k, v] = pair.split('=');
      const jar = Object.fromEntries(this.cookie.split('; ').filter(Boolean).map(p => p.split('=')));
      if (/Max-Age=0/i.test(c) || v === '') delete jar[k]; else jar[k] = v;
      this.cookie = Object.entries(jar).map(([a, b]) => `${a}=${b}`).join('; ');
    }
  }
  async raw(method, url, body, headers = {}) {
    const isBuf = Buffer.isBuffer(body) || body instanceof Uint8Array;
    const res = await fetch(this.base + url, {
      method, headers: this.headers({ ...(body && !isBuf ? { 'Content-Type': 'application/json' } : {}), ...headers }),
      body: body == null ? undefined : isBuf ? body : JSON.stringify(body), redirect: 'manual'
    });
    this.keep(res);
    return res;
  }
  async call(method, url, body, headers) {
    const res = await this.raw(method, url, body, headers);
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  }
  get(u) { return this.call('GET', u); }
  post(u, b, h) { return this.call('POST', u, b ?? {}, h); }
  patch(u, b) { return this.call('PATCH', u, b ?? {}); }
  put(u, b) { return this.call('PUT', u, b ?? {}); }
  del(u, b) { return this.call('DELETE', u, b); }

  /** Read a server-sent-events stream until `until(event)` returns true (or the stream ends). */
  async sse(url, until = (e) => e.event === 'done', { timeout = 20000 } = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    const res = await fetch(this.base + url, { headers: this.headers(), signal: ctrl.signal });
    const events = [];
    const dec = new TextDecoder();
    let buf = '';
    try {
      for await (const chunk of res.body) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = { event: 'message', data: null };
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) ev.event = line.slice(6).trim();
            else if (line.startsWith('data:')) { try { ev.data = JSON.parse(line.slice(5)); } catch { ev.data = line.slice(5); } }
          }
          if (ev.data === null) continue;
          events.push(ev);
          if (until(ev)) { ctrl.abort(); return events; }
        }
      }
    } catch (e) { if (e.name !== 'AbortError') throw e; } finally { clearTimeout(timer); }
    return events;
  }
}

export const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/** Send a message and wait for the finished reply. */
export async function ask(client, chatId, text, extra = {}) {
  const r = await client.post(`/api/chats/${chatId}/messages`, { text, ...extra });
  if (r.status !== 201) return { ...r, failed: true };
  const events = await client.sse(`/api/runs/${r.data.runId}/events`);
  const done = events.find(e => e.event === 'done')?.data;
  return { ...r, events, done, message: done?.message };
}
