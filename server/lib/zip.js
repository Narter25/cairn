// Minimal ZIP reader/writer (store + deflate). No ZIP64, no encryption: enough for project archives.
import zlib from 'node:zlib';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(d = new Date()) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = (((d.getFullYear() - 1980) & 0x7f) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

/** files: [{path, data:Buffer}] -> Buffer */
export function writeZip(files, date = new Date()) {
  const { time, date: dd } = dosDateTime(date);
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.path, 'utf8');
    const raw = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data);
    const crc = crc32(raw);
    let method = 8;
    let data = raw.length > 64 ? zlib.deflateRawSync(raw, { level: 6 }) : raw;
    if (data === raw || data.length >= raw.length) { method = 0; data = raw; }
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(time, 10); lh.writeUInt16LE(dd, 12); lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    chunks.push(lh, name, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(0x031e, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(method, 10);
    ch.writeUInt16LE(time, 12); ch.writeUInt16LE(dd, 14); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE((0o100644 << 16) >>> 0, 38); ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += lh.length + name.length + data.length;
  }
  const cdSize = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cdSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, ...central, end]);
}

/**
 * readZip(buf, {maxEntries, maxTotal, maxEntry}) -> [{path, size, isDir, read():Buffer}]
 * Throws on malformed or unsupported archives. Entries are lazily inflated.
 */
export function readZip(buf, { maxEntries = 5000, maxTotal = 300 * 1024 * 1024, maxEntry = 100 * 1024 * 1024 } = {}) {
  const min = Math.max(0, buf.length - 65557);
  let eocd = -1;
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a ZIP archive');
  const count = buf.readUInt16LE(eocd + 10);
  let cd = buf.readUInt32LE(eocd + 16);
  if (count > maxEntries) throw new Error(`Archive has too many files (${count})`);
  if (count === 0xffff || cd === 0xffffffff) throw new Error('ZIP64 archives are not supported');
  const out = [];
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (cd + 46 > buf.length || buf.readUInt32LE(cd) !== 0x02014b50) throw new Error('Corrupt ZIP directory');
    const flags = buf.readUInt16LE(cd + 8);
    const method = buf.readUInt16LE(cd + 10);
    const csize = buf.readUInt32LE(cd + 20);
    const checksum=buf.readUInt32LE(cd+16);
    const usize = buf.readUInt32LE(cd + 24);
    const nlen = buf.readUInt16LE(cd + 28);
    const elen = buf.readUInt16LE(cd + 30);
    const clen = buf.readUInt16LE(cd + 32);
    const lho = buf.readUInt32LE(cd + 42);
    const name = buf.toString(flags & 0x0800 ? 'utf8' : 'latin1', cd + 46, cd + 46 + nlen).replace(/\\/g, '/');
    cd += 46 + nlen + elen + clen;
    total += usize;
    if (total > maxTotal || usize > maxEntry) throw new Error('Archive is too large when unpacked');
    const isDir = name.endsWith('/');
    out.push({
      path: name, size: usize, isDir, encrypted: !!(flags & 1),
      read() {
        if (isDir) return Buffer.alloc(0);
        if (flags & 1) throw new Error('Encrypted entry');
        if (buf.readUInt32LE(lho) !== 0x04034b50) throw new Error('Corrupt ZIP entry');
        const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
        const data = buf.subarray(start, start + csize);
        if (method!==0 && method!==8) throw new Error(`Unsupported compression method ${method}`);
        if (data.length!==csize) throw new Error('Truncated ZIP entry');
        const raw=method===0 ? Buffer.from(data) : zlib.inflateRawSync(data,{maxOutputLength:Math.max(usize,1)});
        if (raw.length!==usize || crc32(raw)!==checksum) throw new Error('Corrupt ZIP entry');
        return raw;
      }
    });
  }
  return out;
}
