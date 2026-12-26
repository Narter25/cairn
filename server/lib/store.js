// Tiny persistence layer: JSON documents with atomic, debounced writes. No native modules,
// so it runs anywhere Node runs (including Termux). Suitable for personal / small-team use.
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { vault } from './vault.js';

const open = new Set();

async function atomicWrite(file, content) {
  await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  try {
    const handle = await fsp.open(tmp, 'wx', 0o600);
    try { await handle.writeFile(vault().seal(file, content)); await handle.sync(); }
    finally { await handle.close(); }
    await fsp.rename(tmp, file);
    // Directory fsync is unavailable on some Android filesystems.
    try {
      const dir = await fsp.open(path.dirname(file), 'r');
      try { await dir.sync(); } finally { await dir.close(); }
    } catch { /* the rename has already committed */ }
  } catch (e) { await fsp.rm(tmp, { force:true }).catch(()=>{}); throw e; }
}

export class Doc {
  constructor(file, data) {
    this.file = file;
    this.data = data;
    this._timer = null;
    this._dirty = false;
    this._chain = this._write = Promise.resolve();
    this.pending = this.retries = 0;
  }
  save(delay = 300) {
    this._dirty = true;
    if (this._timer) return;
    this._timer = setTimeout(() => { this._timer = null; this.flush(); }, delay);
    this._timer.unref?.();
  }
  flush({ strict = false } = {}) {
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    if (!this._dirty) return strict ? this._write : this._chain;
    this._dirty = false;
    const json = JSON.stringify(this.data);
    this.pending++;
    const write = this._write = this._chain.then(() => atomicWrite(this.file, json))
      .then(() => { this.retries = 0; }).finally(() => { this.pending--; });
    this._chain = write.catch(err => {
      if (this._write === write && !this.discarded) this.save(Math.min(30000, 200 * 2 ** Math.min(this.retries++, 8)));
      console.error(`[store] write failed for ${this.file}: ${err.message}`);
    });
    return strict ? write : this._chain;
  }
  // Only publish staged data after an atomic rename.
  async replace(next) {
    if (this.discarded || this.replacing) throw new Error('Document unavailable or busy');
    this.replacing = true;
    try {
      await this.flush({ strict:true });
      if (this.discarded) throw new Error('Document deleted');
      const write = this._chain.then(() => atomicWrite(this.file, JSON.stringify(next)));
      this._chain = write.catch(()=>{});
      await write;
      this.data = next;
    } finally { this.replacing = false; }
  }
  close() { const p = this.flush(); open.delete(this); return p; }
}

export function openDoc(file, init = {}) {
  const db = vault();
  let data;
  try {
    data = JSON.parse(db.readSync(file).toString('utf8'));
  } catch (e) {
    // Never initialise over unauthenticated or damaged data.
    if (e.code !== 'ENOENT') throw e;
    data = structuredClone(init);
  }
  const doc = new Doc(file, data);
  open.add(doc);
  return doc;
}

export function readJsonSafe(file, fallback = null) {
  try { return JSON.parse(vault().readSync(file).toString('utf8')); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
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
    d.discarded = true;
    d._dirty = false;
    if (d._timer) { clearTimeout(d._timer); d._timer = null; }
    d.save = () => {}; d.flush = () => d._chain;      // late writers (e.g. a run that was still finishing) can no longer resurrect the file
    open.delete(d);
    this.map.delete(file);
    return d._chain;
  }
  _evict() {
    if (this.map.size <= this.max) return;
    for (const [k, d] of this.map) {
      if (this.map.size <= this.max) break;
      if (d._dirty || d._timer || d.pending || d.replacing || d.pinned || d.busy) continue;
      d.close();
      this.map.delete(k);
    }
  }
}

export const rid = (bytes = 9) => crypto.randomBytes(bytes).toString('base64url');
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
