// Server-side file encryption. A fresh salt derives a per-write key. Authentication covers
// the relative name, record index and final-record bit, including the empty-file case.
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { cfg } from '../config.js';

const MAGIC = Buffer.from('CAIRN01\n');
const HEAD = MAGIC.length + 16, BLOCK = 65536, TAG = 16, RECORD = BLOCK + TAG;
const MARKER = '.cairn-v1';
const invalid = () => new Error('Cairn: encrypted data could not be authenticated. Check the key and file integrity.');
const header = () => Buffer.concat([MAGIC, crypto.randomBytes(16)]);
function derive(master, name, head) {
  if (head.length !== HEAD || !head.subarray(0, MAGIC.length).equals(MAGIC)) throw invalid();
  return crypto.hkdfSync('sha256', master, head, Buffer.from(name), 32);
}
function record(key, index, last, buf, decrypt = false) {
  const iv = Buffer.alloc(12);
  iv.writeBigUInt64BE(BigInt(index));
  iv[11] = Number(last);
  if (!decrypt) {
    const enc = crypto.createCipheriv('aes-256-gcm', key, iv);
    return Buffer.concat([enc.update(buf), enc.final(), enc.getAuthTag()]);
  }
  if (buf.length < TAG) throw invalid();
  const dec = crypto.createDecipheriv('aes-256-gcm', key, iv);
  dec.setAuthTag(buf.subarray(-TAG));
  try { return Buffer.concat([dec.update(buf.subarray(0, -TAG)), dec.final()]); }
  catch { throw invalid(); }
}
export function encode(master, name, content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content);
  const head = header(), key = derive(master, name, head), out = [head];
  for (let p = 0; p < buf.length || !p; p += BLOCK)
    out.push(record(key, p / BLOCK, p + BLOCK >= buf.length, buf.subarray(p, p + BLOCK)));
  return Buffer.concat(out);
}
export function decode(master, name, buf) {
  const key = derive(master, name, buf.subarray(0, HEAD)), out = [];
  if (buf.length < HEAD + TAG) throw invalid();
  for (let p = HEAD; p < buf.length; p += RECORD)
    out.push(record(key, (p - HEAD) / RECORD, p + RECORD >= buf.length, buf.subarray(p, p + RECORD), true));
  return Buffer.concat(out);
}
export async function* encryptStream(master, name, source) {
  const head = header(), key = derive(master, name, head);
  yield head;
  let index = 0, pending = Buffer.alloc(0);
  for await (const chunk of source) {
    const bytes = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    let offset = 0;
    for (; bytes.length - offset > BLOCK; offset += BLOCK)
      yield record(key, index++, false, bytes.subarray(offset, offset + BLOCK));
    pending = bytes.subarray(offset);
  }
  yield record(key, index, true, pending);
}
async function readAt(fd, pos, len) {
  const buf = Buffer.alloc(len);
  for (let n = 0; n < len;) {
    const { bytesRead } = await fd.read(buf, n, len - n, pos + n);
    if (!bytesRead) throw invalid();
    n += bytesRead;
  }
  return buf;
}
export async function* decryptStream(master, name, file, { start = 0, end, size } = {}) {
  const fd = await fsp.open(file, 'r');
  try {
    const length = (await fd.stat()).size - HEAD;
    const blocks = Math.ceil(length / RECORD), plain = length - TAG * blocks;
    if (length < TAG || (size != null && size !== plain)) throw invalid();
    const key = derive(master, name, await readAt(fd, 0, HEAD));
    for (let i = Math.floor(start / BLOCK); i < blocks && (end == null || i * BLOCK <= end); i++) {
      const buf = await readAt(fd, HEAD + i * RECORD, Math.min(RECORD, length - i * RECORD));
      const data = record(key, i, i === blocks - 1, buf, true);
      yield data.subarray(Math.max(0, start - i * BLOCK), end == null ? data.length : end + 1 - i * BLOCK);
    }
  } finally { await fd.close(); }
}

export function generateKey(file) {
  fs.writeFileSync(file, crypto.randomBytes(32).toString('hex') + '\n', { flag: 'wx', mode: 0o600 });
}
export function inside(root, file) {
  const rel = path.relative(root, file);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}
export function loadKey(file, dir) {
  const st = fs.lstatSync(file);
  if (!st.isFile() || (process.platform !== 'win32' && (st.mode & 0o077)) || inside(fs.existsSync(dir) ? fs.realpathSync(dir) : dir, fs.realpathSync(file)))
    throw new Error('Cairn: keep the key outside DATA_DIR, in a private regular file (chmod 600).');
  const hex = fs.readFileSync(file, 'utf8').trim();
  if (!/^[\da-f]{64}$/i.test(hex)) throw new Error('Cairn: expected a 32-byte key encoded as 64 hex digits.');
  return Buffer.from(hex, 'hex');
}
// Existing vaults keep their original key until the operator explicitly moves it.
function privateKeyPath(dir) {
  const name = crypto.createHash('sha256').update(path.resolve(dir)).digest('hex');
  return path.join(os.homedir(), '.config', 'cairn', 'keys', name + '.key');
}
export function defaultKey(dir) {
  const file = privateKeyPath(dir);
  const legacy = path.resolve(dir) + '.key';
  return encrypted(dir) && !fs.existsSync(file) && fs.existsSync(legacy) ? legacy : file;
}
export function prepareKeyPath(dir) {
  const file = privateKeyPath(dir), folder = path.dirname(file);
  if (inside(dir, file) || inside(cfg.root, file)) throw new Error('Cairn: configure DATA_KEY_FILE outside DATA_DIR and the project.');
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(folder);
  if (!stat.isDirectory() || inside(fs.realpathSync(cfg.root), fs.realpathSync(folder)) || (process.platform !== 'win32' && (stat.mode & 0o077)) ||
      (fs.existsSync(dir) && inside(fs.realpathSync(dir), fs.realpathSync(folder))))
    throw new Error('Cairn: use a private key directory outside DATA_DIR (chmod 700).');
  return file;
}
export function generateDefaultKey(dir) {
  generateKey(prepareKeyPath(dir));
}
export const encrypted = dir => fs.existsSync(path.join(dir, MARKER));
export function openVault(dir, keyFile = '', create = false) {
  if (fs.existsSync(dir + '.cairn-migrating'))
    throw new Error('Cairn: offline migration in progress or interrupted. Check the original directory before restarting.');
  const marker = path.join(dir, MARKER);
  if (create) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const fresh = !encrypted(dir);
  if (fresh && (!create || fs.readdirSync(dir).some(f => !['.gitkeep', 'server.log'].includes(f) && !f.endsWith('.env'))))
    throw new Error('Cairn: data directory has no encryption marker. Stop the server and run npm run admin -- migrate <new.cairn-backup>.');
  const file = path.resolve(keyFile || defaultKey(dir));
  if (fresh && !keyFile && !fs.existsSync(file)) generateDefaultKey(dir);
  if (!fs.existsSync(file)) throw new Error('Cairn: missing data key. Restore the original key or check DATA_KEY_FILE.');
  const key = loadKey(file, dir);
  const check = crypto.createHmac('sha256', key).update('Cairn storage v1').digest();
  if (fresh) fs.writeFileSync(marker, check, { flag: 'wx', mode: 0o600 });
  else if (!fs.readFileSync(marker).equals(check)) throw invalid();
  const name = f => {
    if (!inside(dir, f)) throw new Error('Cairn: invalid data path');
    return 'data/' + path.relative(dir, f).split(path.sep).join('/');
  };
  return {
    seal: (f, data) => encode(key, name(f), data),
    readSync: f => decode(key, name(f), fs.readFileSync(f)),
    read: async f => decode(key, name(f), await fsp.readFile(f)),
    encrypt: (f, source) => encryptStream(key, name(f), source),
    stream: (f, range) => decryptStream(key, name(f), f, range)
  };
}
let current;
export const vault = () => current ??= openVault(cfg.dataDir, cfg.dataKeyFile, true);
