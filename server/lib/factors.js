// RFC 6238, SHA-1 (wide authenticator compatibility), 6 digits, 30 seconds.
import crypto from 'node:crypto';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(bytes) {
  let bits = 0, acc = 0, out = '';
  for (const byte of bytes) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) { bits -= 5; out += alphabet[(acc >>> bits) & 31]; }
  }
  return out; // 20-byte keys have no padding
}
export function totp(key, counter) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(counter));
  const digest = crypto.createHmac('sha1', key).update(b).digest();
  return String((digest.readUInt32BE(digest[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}
const hash = (code) => crypto.createHash('sha256').update(code).digest('hex');
export function enrollment() {
  const key = crypto.randomBytes(20);
  const codes = Array.from({ length: 8 }, () => crypto.randomBytes(10).toString('hex'));
  return {
    publicSetup: { secret: base32(key), recoveryCodes: codes.map(c => c.match(/.{5}/g).join('-')) },
    factor: { key: key.toString('hex'), last: -1, recovery: codes.map(hash) }
  };
}
// Check and consume synchronously so concurrent requests cannot redeem the same code.
export function consumeFactor(factor, code, allowRecovery = true, now = Date.now()) {
  if (typeof code !== 'string') return false;
  code = code.replace(/[\s-]/g, '').toLowerCase();
  if (allowRecovery && /^[a-f0-9]{20}$/.test(code)) {
    const index = factor.recovery.indexOf(hash(code));
    if (index < 0) return false;
    factor.recovery.splice(index, 1);
    return true;
  }
  if (!/^\d{6}$/.test(code)) return false;
  const step = Math.floor(now / 30000);
  for (const counter of [step, step - 1, step + 1]) {
    if (counter <= factor.last) continue;
    const expected = totp(Buffer.from(factor.key, 'hex'), counter);
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(code))) {
      factor.last = counter;
      return true;
    }
  }
  return false;
}
