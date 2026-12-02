// Tiny persistence layer: JSON documents with atomic, debounced writes. No native modules,
// so it runs anywhere Node runs (including Termux). Suitable for personal / small-team use.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const open = new Set();

async function atomicWrite(file, content) {
  await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  await fsp.writeFile(tmp, content, { mode: 0o600 });
  await fsp.rename(tmp, file);
}

export class Doc {
  constructor(file, data) {
    this.file = file;
    this.data = data;
    this._timer = null;
    this._dirty = false;
    this._chain = Promise.resolve();
  }
  save(delay = 300) {
    this._dirty = true;
    if (this._timer) return;
    this._timer = setTimeout(() => { this._timer = null; this.flush(); }, delay);
    this._timer.unref?.();
  }
  flush() {
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    if (!this._dirty) return this._chain;
    this._dirty = false;
    const json = JSON.stringify(this.data);
    this._chain = this._chain
      .then(() => atomicWrite(this.file, json))
      .catch(err => console.error(`[store] write failed for ${this.file}: ${err.message}`));
    return this._chain;
  }
  close() { const p = this.flush(); open.delete(this); return p; }
}

export function openDoc(file, init = {}) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') {
      try { fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`); } catch { /* ignore */ }
      console.error(`[store] ${file} unreadable (${e.message}); starting fresh and keeping a .corrupt copy`);
    }
    data = structuredClone(init);
  }
  const doc = new Doc(file, data);
  open.add(doc);
  return doc;
}

export function readJsonSafe(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

export async function writeJson(file, data) { await atomicWrite(file, JSON.stringify(data)); }
export async function writeFileAtomic(file, buf) { await atomicWrite(file, buf); }

export async function flushAll() {
  await Promise.all([...open].map(d => d.flush()));
}

/** LRU cache of lazily opened docs (used for per-chat files). */
export class DocCache {
  constructor(max = 200) { this.max = max; this.map = new Map(); }
  get(file, init) {
    let d = this.map.get(file);
    if (d) { this.map.delete(file); this.map.set(file, d); return d; }
    d = openDoc(file, init);
    this.map.set(file, d);
    this._evict();
    return d;
  }
  has(file) { return this.map.has(file); }
  drop(file) {
    const d = this.map.get(file);
    if (d) { d.close(); this.map.delete(file); }
  }
  /** Forget a doc WITHOUT writing it (the file is about to be deleted). */
  discard(file) {
    const d = this.map.get(file);
    if (!d) return;
    d._dirty = false;
    if (d._timer) { clearTimeout(d._timer); d._timer = null; }
    d.save = () => {}; d.flush = () => d._chain;      // late writers (e.g. a run that was still finishing) can no longer resurrect the file
    open.delete(d);
    this.map.delete(file);
  }
  _evict() {
    if (this.map.size <= this.max) return;
    for (const [k, d] of this.map) {
      if (this.map.size <= this.max) break;
      if (d._dirty || d._timer) continue;
      d.close();
      this.map.delete(k);
    }
  }
}

export const rid = (bytes = 9) => crypto.randomBytes(bytes).toString('base64url');
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
