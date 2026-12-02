// Disk guard for small free hosts. MAX_DATA_MB caps the size of DATA_DIR: once it is reached the server stops taking new
// uploads and new sign-ups (people who are already in can keep chatting) instead of filling the disk and failing at random.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { cfg } from '../config.js';
import { HttpError } from './http.js';

const TTL_MS = 30_000;
let cache = { at: 0, bytes: 0 };
let pending = null;

async function walk(dir) {
  let total = 0;
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += await walk(p);
    else if (e.isFile()) { try { total += (await fsp.stat(p)).size; } catch { /* removed meanwhile */ } }
  }
  return total;
}

/** Bytes used by DATA_DIR. Measured at most every 30 s and topped up by noteWrite() in between. */
export async function dataBytes() {
  if (Date.now() - cache.at < TTL_MS) return cache.bytes;
  pending ||= walk(cfg.dataDir).then((n) => { cache = { at: Date.now(), bytes: n }; return n; }).finally(() => { pending = null; });
  return pending;
}

/** Tell the guard about bytes just written, so it does not wait for the next measurement. */
export function noteWrite(bytes) { if (bytes > 0) cache.bytes += bytes; }

/** Throws "server_full" when MAX_DATA_MB is set and the data directory has reached it. */
export async function ensureRoom() {
  if (cfg.maxDataBytes > 0 && (await dataBytes()) >= cfg.maxDataBytes) {
    throw new HttpError(507, 'server_full', 'The server has no free space right now. Please try again later.');
  }
}
