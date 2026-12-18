// Streaming archive of authenticated records. File names live inside the ciphertext.
// Recovery re-encrypts into a new private directory without needing the original storage key.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { createGzip, createGunzip } from 'node:zlib';
import { recovery } from './key-recovery.js';
import { cfg } from '../server/config.js';
import { openVault, encrypted, defaultKey, prepareKeyPath, generateDefaultKey, loadKey, inside, encryptStream, decryptStream, generateKey } from '../server/lib/vault.js';

const DOMAIN = 'backup/v1';
const invalid = () => new Error('Неверный формат или неполная резервная копия.');
const roots = new Set(['users.json', 'usage.json', 'billing.json', 'shares.json', 'push.json', 'secret.key', 'chats', 'projects', 'avatars', 'uploads']);
const allowed = name => roots.has(name.split('/')[0]) && name.split('/').every(s => /^[a-zA-Z0-9_.-]+$/.test(s) && s !== '.' && s !== '..');

async function* entries(root, relative = '') {
  for (const ent of await fsp.readdir(path.join(root, relative), { withFileTypes: true })) {
    if ((!relative && !roots.has(ent.name)) || ent.name.endsWith('.tmp')) continue;
    const name = relative ? relative + '/' + ent.name : ent.name;
    if (!allowed(name) || ent.isSymbolicLink()) throw invalid();
    if (ent.isDirectory()) yield* entries(root, name);
    else if (ent.isFile()) yield name;
    else throw invalid();
  }
}

// N = UTF-8 name, D = a piece of this file, E = end of file. Each payload has a uint32 length.
function frame(type, bytes = Buffer.alloc(0)) {
  const head = Buffer.alloc(5);
  head[0] = type.charCodeAt(0);
  head.writeUInt32BE(bytes.length, 1);
  return Buffer.concat([head, bytes]);
}
async function* pack(root, db) {
  if (!fs.existsSync(path.join(root, 'secret.key'))) throw new Error('Не найден secret.key в папке данных.');
  for await (const name of entries(root)) {
    const file = path.join(root, name);
    yield frame('N', Buffer.from(name));
    const input = db ? db.stream(file) : fs.createReadStream(file);
    for await (const bytes of input) if (bytes.length) yield frame('D', bytes);
    yield frame('E');
  }
}

async function* frames(source) {
  let buf = Buffer.alloc(0);
  for await (const chunk of source) {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 5) {
      const length = buf.readUInt32BE(1);
      if (length > 65536) throw invalid();
      if (buf.length < length + 5) break;
      yield { type: String.fromCharCode(buf[0]), bytes: buf.subarray(5, 5 + length) };
      buf = buf.subarray(5 + length);
    }
  }
  if (buf.length) throw invalid();
}

async function unpack(input, target, db) {
  const iter = frames(input);
  async function* contents() {
    for (;;) {
      const { value, done } = await iter.next();
      if (done) throw invalid();
      if (value.type === 'E' && !value.bytes.length) return;
      if (value.type !== 'D') throw invalid();
      yield value.bytes;
    }
  }
  for await (const { type, bytes } of iter) {
    const name = bytes.toString('utf8');
    if (type !== 'N' || !allowed(name)) throw invalid();
    const file = path.join(target, name);
    await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await pipeline(db.encrypt(file, contents()), fs.createWriteStream(file, { flags: 'wx', mode: 0o600 }));
  }
  if (!/^[\da-f]{64}$/i.test(db.readSync(path.join(target, 'secret.key')).toString().trim())) throw invalid();
  if (fs.existsSync(path.join(target, 'users.json'))) {
    const users = JSON.parse(db.readSync(path.join(target, 'users.json')).toString());
    if (!users.users || typeof users.users !== 'object') throw invalid();
  }
}

function destination(name, root) {
  if (!name) throw new Error('Укажите новый путь.');
  const file = path.resolve(name);
  const actual = path.join(fs.realpathSync(path.dirname(file)), path.basename(file));
  if (fs.existsSync(actual) || (fs.existsSync(root) && inside(fs.realpathSync(root), actual)))
    throw new Error('Укажите новый путь вне папки данных. Перезапись запрещена.');
  return actual;
}
// Sessions are migrated directly from the stopped server, never from a portable backup.
async function migrateSessions(root, target, db) {
  const source = path.join(root, 'sessions.json');
  if (!fs.existsSync(source)) return;
  if (!fs.lstatSync(source).isFile()) throw invalid();
  const usersFile = path.join(target, 'users.json');
  const users = fs.existsSync(usersFile) ? JSON.parse(db.readSync(usersFile)).users : {};
  const { s = {} } = JSON.parse(await fsp.readFile(source, 'utf8'));
  if (!s || typeof s !== 'object' || Array.isArray(s)) throw invalid();
  const now = Date.now(), sessions = {};
  for (const [hash, entry] of Object.entries(s)) {
    if (!/^[a-f0-9]{64}$/.test(hash) || !entry || typeof entry.uid !== 'string' ||
        !Object.hasOwn(users, entry.uid) || users[entry.uid]?.id !== entry.uid ||
        !Number.isSafeInteger(entry.exp) || entry.exp <= now ||
        !Number.isSafeInteger(entry.createdAt) || !Number.isSafeInteger(entry.lastSeen) ||
        entry.lastSeen < entry.createdAt || entry.lastSeen >= entry.exp) continue;
    sessions[hash] = entry;
  }
  const file = path.join(target, 'sessions.json');
  const bytes = Buffer.from(JSON.stringify({ s: sessions }));
  await fsp.writeFile(file, db.seal(file, bytes), { flag: 'wx', mode: 0o600 });
  if (!(await db.read(file)).equals(bytes)) throw invalid();
}

async function digest(source) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of source) hash.update(chunk);
  return hash.digest();
}
async function checkCopy(root, target, db) {
  for await (const name of entries(root)) {
    const before = await digest(fs.createReadStream(path.join(root, name)));
    const after = await digest(db.stream(path.join(target, name)));
    if (!before.equals(after)) throw invalid();
  }
}

// Offline migration restores the newly written backup first. The lock also
// prevents a crash between the renames from bootstrapping an empty database.
async function migrateInPlace(root, archive, archiveKey) {
  if (!fs.lstatSync(root).isDirectory() || inside(root, cfg.root)) throw invalid();
  const lock = root + '.cairn-migrating';
  const original = root + '.cairn-rollback-' + crypto.randomUUID();
  await fsp.writeFile(lock, original + '\n', { flag: 'wx', mode: 0o600, flush: true });
  let staging, displaced = false;
  try {
    await protect('backup', [archive]);
    staging = await fsp.mkdtemp(root + '.cairn-staging-');
    const storageKey = cfg.dataKeyFile || defaultKey(root);
    if (!cfg.dataKeyFile && !fs.existsSync(storageKey)) generateDefaultKey(root);
    if (archiveKey.equals(loadKey(storageKey, root))) throw new Error('Ключи должны различаться.');
    const db = openVault(staging, storageKey, true);
    await pipeline(decryptStream(archiveKey, DOMAIN, archive), createGunzip(), src => unpack(src, staging, db));
    await checkCopy(root, staging, db);
    await migrateSessions(root, staging, db);
    await fsp.chmod(root, 0o700);
    await fsp.rename(root, original);
    displaced = true;
    try { await fsp.rename(staging, root); }
    catch (e) {
      await fsp.rename(original, root);
      displaced = false;
      throw e;
    }
    displaced = false;
    staging = null;
    console.log('Миграция завершена. DATA_DIR сохранён. Проверьте данные и защитите незашифрованный оригинал', original);
  } finally {
    if (!displaced) await fsp.unlink(lock);
    if (staging && !displaced) await fsp.rm(staging, { recursive: true, force: true });
  }
}

export async function protect(cmd, args) {
  const root = cfg.dataDir;
  if (['recovery-keygen', 'backup-keys', 'recover-keys'].includes(cmd)) return recovery(cmd, args, destination);
  if (cmd === 'relocate-key') {
    if (cfg.dataKeyFile) throw new Error('Для явно заданного DATA_KEY_FILE автоматический перенос недоступен.');
    const legacy = root + '.key';
    openVault(root, legacy);
    const target = prepareKeyPath(root);
    const key = loadKey(legacy, root);
    // Publish a complete key, then verify both the new location and the marker before unlinking.
    if (!fs.existsSync(target)) {
      const temp = target + '.' + crypto.randomUUID() + '.key';
      try {
        await fsp.writeFile(temp, key.toString('hex') + '\n', { mode: 0o600, flag: 'wx', flush: true });
        await fsp.link(temp, target);
      } finally { await fsp.rm(temp, { force: true }); }
    }
    if (!key.equals(loadKey(target, root))) throw new Error('Ключи не совпадают. Перенос отменён.');
    openVault(root);
    await fsp.unlink(legacy);
    console.log('Прежний ключ перенесён в закрытый каталог. DATA_KEY_FILE оставьте пустым.');
    return;
  }
  if (cmd === 'migrate' && encrypted(root)) {
    openVault(root, cfg.dataKeyFile);
    console.log('Хранилище уже зашифровано. Проверка ключа пройдена.');
    return;
  }
  if (cmd === 'keygen') {
    const key = destination(args[0], root);
    if (!key.endsWith('.key')) throw new Error('Используйте расширение .key для файла ключа.');
    generateKey(key);
    console.log('Ключ создан. Храните его отдельно от резервных копий и исходников.');
    return;
  }
  const migrate = cmd === 'encrypt-data';
  const restore = cmd === 'restore';
  if (!migrate && !cfg.backupKeyFile) throw new Error('Укажите BACKUP_KEY_FILE. Незашифрованные копии запрещены.');
  const key = cfg.backupKeyFile ? loadKey(cfg.backupKeyFile, root) : null;
  const dataKey = cfg.dataKeyFile || defaultKey(root);
  if (!restore && key && fs.existsSync(dataKey) && key.equals(loadKey(dataKey, root)))
    throw new Error('Для резервных копий нужен отдельный ключ.');
  const old = !restore && encrypted(root) ? openVault(root, cfg.dataKeyFile) : null;
  if (migrate && old) throw new Error('Папка уже зашифрована.');
  if (cmd === 'migrate') {
    if (args.length !== 1) throw new Error('Укажите новый файл .cairn-backup вне папки данных.');
    return migrateInPlace(root, destination(args[0], root), key);
  }
  if (cmd === 'backup') {
    const out = destination(args[0] || `cairn-${Date.now()}.cairn-backup`, root);
    if (!out.endsWith('.cairn-backup')) throw new Error('Используйте расширение .cairn-backup');
    const tmp = `${out}.${crypto.randomUUID()}.tmp`;
    try {
      await pipeline(pack(root, old), createGzip(), src => encryptStream(key, DOMAIN, src),
        fs.createWriteStream(tmp, { flags: 'wx', mode: 0o600 }));
      await fsp.link(tmp, out); // publish only the complete ciphertext, never replace an existing file
    } finally { await fsp.rm(tmp, { force: true }); }
    console.log('Зашифрованная резервная копия сохранена', out);
    return;
  }
  const out = destination(args[restore ? 1 : 0], root);
  const tmp = await fsp.mkdtemp(out + '.partial-');
  const storageKey = cfg.dataKeyFile || defaultKey(out);
  let generated = false;
  try {
    if (!cfg.dataKeyFile) { generateDefaultKey(out); generated = true; }
    if (key && key.equals(loadKey(storageKey, tmp))) throw new Error('Ключи должны различаться.');
    const db = openVault(tmp, storageKey, true);
    if (restore) await pipeline(decryptStream(key, DOMAIN, args[0]), createGunzip(), src => unpack(src, tmp, db));
    else {
      await unpack(pack(root, null), tmp, db);
      await checkCopy(root, tmp, db);
      await migrateSessions(root, tmp, db);
    }
    if (fs.existsSync(out)) throw new Error('Путь уже существует.');
    await fsp.rename(tmp, out);
  } catch (e) {
    if (generated) await fsp.rm(storageKey, { force: true });
    throw e;
  } finally { await fsp.rm(tmp, { recursive: true, force: true }); }
  console.log('Новая зашифрованная папка готова. Для переключения задайте DATA_DIR и перезапустите сервер.', out);
}
