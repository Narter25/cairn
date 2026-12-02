// Notifications when a long task finishes while the user is away:
//   * Web Push (VAPID + RFC 8291 aes128gcm), implemented with node:crypto only
//   * optional Android notification through Termux:API (owner account)
import crypto from 'node:crypto';
import path from 'node:path';
import https from 'node:https';
import { execFile, spawnSync } from 'node:child_process';
import { cfg } from '../config.js';
import { openDoc } from './store.js';

const doc = openDoc(path.join(cfg.dataDir, 'push.json'), { vapid: null, subs: {} });
const b64u = (b) => Buffer.from(b).toString('base64url');

function ensureVapid() {
  if (doc.data.vapid) return doc.data.vapid;
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
  doc.data.vapid = { pub: b64u(pub), priv: privateKey.export({ format: 'pem', type: 'pkcs8' }) };
  doc.save(0);
  return doc.data.vapid;
}
export const vapidPublicKey = () => ensureVapid().pub;

function vapidAuth(endpoint) {
  const v = ensureVapid();
  const aud = new URL(endpoint).origin;
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: cfg.vapidSubject }));
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${body}`), { key: v.priv, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${v.pub}`;
}

/** RFC 8291 payload encryption. Exported for tests. */
export function encryptPayload(payload, p256dh, auth, { asKeys = null, salt = crypto.randomBytes(16) } = {}) {
  const ua = Buffer.from(p256dh, 'base64url');
  const authSecret = Buffer.from(auth, 'base64url');
  const ecdh = asKeys || crypto.createECDH('prime256v1');
  if (!asKeys) ecdh.generateKeys();
  const asPub = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(ua);
  const prkKey = crypto.hkdfSync('sha256', shared, authSecret, Buffer.concat([Buffer.from('WebPush: info\0'), ua, asPub]), 32);
  const cek = Buffer.from(crypto.hkdfSync('sha256', Buffer.from(prkKey), salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', Buffer.from(prkKey), salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const data = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPub.length]), asPub, data]);
}

export function subscribe(uid, sub, ua = '') {
  if (!sub?.endpoint || !sub.keys?.p256dh || !sub.keys?.auth) throw new Error('Invalid subscription');
  if (!/^https:\/\//.test(sub.endpoint)) throw new Error('Invalid endpoint');
  const list = (doc.data.subs[uid] ||= []);
  const i = list.findIndex(s => s.endpoint === sub.endpoint);
  const rec = { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, ua: ua.slice(0, 120), at: Date.now() };
  if (i >= 0) list[i] = rec; else list.push(rec);
  if (list.length > 8) list.shift();
  doc.save();
}
export function unsubscribe(uid, endpoint) {
  doc.data.subs[uid] = (doc.data.subs[uid] || []).filter(s => s.endpoint !== endpoint);
  doc.save();
}
export const hasSubscription = (uid) => (doc.data.subs[uid] || []).length > 0;
export function dropUserPush(uid) { delete doc.data.subs[uid]; doc.save(); }

function post(endpoint, headers, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(endpoint);
    const req = https.request({ method: 'POST', hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search, headers: { ...headers, 'Content-Length': body.length }, timeout: 15000 }, res => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

export async function sendPush(uid, message) {
  const list = doc.data.subs[uid] || [];
  const payload = JSON.stringify(message);
  let sent = 0;
  for (const s of [...list]) {
    try {
      const body = encryptPayload(payload, s.keys.p256dh, s.keys.auth);
      const code = await post(cfg.testing.providerBase ? process.env.CAIRN_TEST_PUSH_URL || s.endpoint : s.endpoint, {
        Authorization: vapidAuth(s.endpoint), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'normal'
      }, body);
      if (code === 404 || code === 410) unsubscribe(uid, s.endpoint);
      else if (code >= 200 && code < 300) sent++;
    } catch (e) { console.warn(`[push] ${e.message}`); }
  }
  return sent;
}

// Termux:API notification (best effort)
let termuxOk = null;
export function termuxAvailable() {
  if (termuxOk == null) termuxOk = !spawnSync('termux-notification', ['--help'], { stdio: 'ignore' }).error;
  return termuxOk;
}
export function termuxNotify(title, content, url) {
  if (!cfg.termuxNotify || !termuxAvailable()) return false;
  const args = ['--id', 'cairn-done', '--title', title, '--content', content, '--priority', 'high'];
  if (url) args.push('--action', `termux-open-url ${url}`);
  execFile('termux-notification', args, { timeout: 8000 }, () => {});
  return true;
}
