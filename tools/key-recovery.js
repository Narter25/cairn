// The private recovery key belongs on a separate, offline machine. Only the
// public half is needed on the server. No secret is passed on the command line.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from '../server/config.js';
import { defaultKey, inside, loadKey, openVault } from '../server/lib/vault.js';

const label = Buffer.from('Cairn key recovery v1');
const options = key => ({ key, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256', oaepLabel: label });
const write = (file, data) => fs.writeFileSync(file, data, { mode: 0o600, flag: 'wx', flush: true });

function privateDirectory(out, files) {
  fs.mkdirSync(out, { mode: 0o700 });
  try {
    for (const [name, bytes] of Object.entries(files)) write(path.join(out, name), bytes);
  } catch (e) {
    fs.rmSync(out, { recursive: true, force: true });
    throw e;
  }
}
export function recovery(cmd, args, destination) {
  const root = cfg.dataDir;
  const count = { 'recovery-keygen': 1, 'backup-keys': 2, 'recover-keys': 3 }[cmd];
  if (args.length !== count) throw new Error('Проверьте параметры команды в admin help.');
  const out = destination(args.at(-1), root);
  if (inside(fs.realpathSync(cfg.root), out)) throw new Error('Храните ключи вне каталога проекта.');
  if (cmd === 'recovery-keygen') {
    const pair = crypto.generateKeyPairSync('rsa', {
      modulusLength: 3072,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    });
    privateDirectory(out, { 'private.pem': pair.privateKey, 'public.pem': pair.publicKey });
    console.log('На сервер передавайте только public.pem. Храните private.pem отдельно на защищённом носителе.');
  } else if (cmd === 'backup-keys') {
    if (!out.endsWith('.cairn-keys') || !cfg.backupKeyFile)
      throw new Error('Укажите BACKUP_KEY_FILE и новый файл с расширением .cairn-keys.');
    const pem = fs.readFileSync(args[0], 'utf8');
    if (!pem.startsWith('-----BEGIN PUBLIC KEY-----')) throw new Error('Нужен открытый ключ public.pem.');
    const pub = crypto.createPublicKey(pem);
    if (pub.asymmetricKeyType !== 'rsa' || pub.asymmetricKeyDetails.modulusLength < 3072)
      throw new Error('Используйте открытый ключ RSA от recovery-keygen.');
    const file = cfg.dataKeyFile || defaultKey(root);
    openVault(root, file); // authenticate the data key against the live marker
    const data = loadKey(file, root), backup = loadKey(cfg.backupKeyFile, root);
    if (data.equals(backup)) throw new Error('Ключи должны различаться.');
    write(out, crypto.publicEncrypt(options(pub), Buffer.concat([data, backup])));
    console.log('Пакет ключей зашифрован. Перенесите его в отдельное хранилище и проверьте восстановление.');
  } else {
    const st = fs.lstatSync(args[1]);
    if (!st.isFile() || (process.platform !== 'win32' && (st.mode & 0o077)))
      throw new Error('Для private.pem нужны права 600.');
    let keys;
    try {
      keys = crypto.privateDecrypt(options(fs.readFileSync(args[1])), fs.readFileSync(args[0]));
      if (keys.length !== 64 || keys.subarray(0, 32).equals(keys.subarray(32))) throw new Error();
    } catch { throw new Error('Не удалось проверить пакет ключей. Проверьте private.pem и целостность пакета.'); }
    privateDirectory(out, {
      'data.key': keys.subarray(0, 32).toString('hex') + '\n',
      'archive.key': keys.subarray(32).toString('hex') + '\n'
    });
    console.log('Ключи извлечены. Проверьте их на копии данных и архиве до переключения.');
  }
}
