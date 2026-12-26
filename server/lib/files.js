import {chunks,retrieve} from './retrieval.js';
// Uploads: storage, type detection and text extraction (code, text, PDF, Office, OpenDocument, EPUB, ZIP, audio).
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { spawnSync, execFile } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { vault } from './vault.js';
import { cfg } from '../config.js';
import { readZip } from './zip.js';
import { decodeText, stripHtml } from './text.js';
import { rid,writeFileAtomic } from './store.js';
import { HttpError, bad } from './http.js';
import { ensureRoom, noteWrite } from './disk.js';
import { isTextBuffer } from './project.js';
import * as voice from './voice.js';

const have = (cmd, args = ['-v']) => { const r = spawnSync(cmd, args, { stdio: 'ignore' }); return !r.error; };
export const tools = { ocr:process.env.CAIRN_OCR==='1' && have('tesseract',['--version']), pdftotext: have('pdftotext'), pdftoppm: have('pdftoppm') };

export const MAX_TEXT = 600_000;
const dirOf = (uid) => path.join(cfg.dataDir, 'uploads', uid);
const binPath = (uid, id) => path.join(dirOf(uid), id);

const EXT_KIND = {};
const add = (kind, list) => list.split(' ').forEach(e => { EXT_KIND[e] = kind; });
add('image', 'png jpg jpeg gif webp bmp avif heic heif tif tiff ico');
add('video', 'mp4 webm mov mkv avi m4v ogv 3gp');
add('audio', 'mp3 wav m4a aac ogg oga opus flac weba amr');
add('document', 'pdf docx doc odt rtf epub pptx odp');
add('table', 'xlsx xls ods csv tsv');
add('archive', 'zip');
add('code', 'js mjs cjs jsx ts tsx vue svelte py rb go rs java kt kts swift c h cpp cc hpp cs php sh bash zsh fish ps1 bat cmd sql graphql gql proto lua dart r jl pl scala clj ex exs erl hs ml nim zig html htm css scss sass less xml svg json jsonl yaml yml toml ini cfg conf env gradle cmake make mk dockerfile tf hcl vim lock gitignore editorconfig');
add('text', 'txt md markdown rst log tex bib srt vtt nfo adoc org');

const MIME_KIND = [[/^image\//, 'image'], [/^video\//, 'video'], [/^audio\//, 'audio'], [/pdf$/, 'document'], [/zip$/, 'archive'], [/^text\//, 'text'], [/json|xml|javascript|yaml/, 'code']];

export function kindOf(name, mime = '') {
  const ext = (name.split('.').pop() || '').toLowerCase();
  const base = name.toLowerCase();
  if (EXT_KIND[ext]) return EXT_KIND[ext];
  if (['makefile', 'dockerfile', 'procfile', 'gemfile', 'rakefile', 'license', 'readme'].includes(base)) return base === 'license' || base === 'readme' ? 'text' : 'code';
  for (const [re, k] of MIME_KIND) if (re.test(mime)) return k;
  return 'unknown';
}

export function cleanName(n) {
  const s = String(n || 'file').replace(/[\\/\u0000-\u001f<>:"|?*]+/g, '_').replace(/^\.+/, '').trim();
  return (s || 'file').slice(0, 140);
}

function imageSize(b) {
  try {
    if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
    if (b.length > 10 && b.subarray(0, 3).toString() === 'GIF') return { w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
    if (b[0] === 0xff && b[1] === 0xd8) {
      let i = 2;
      while (i < b.length - 9) {
        if (b[i] !== 0xff) { i++; continue; }
        const m = b[i + 1];
        if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
        i += 2 + b.readUInt16BE(i + 2);
      }
    }
    if (b.length > 30 && b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') {
      const t = b.subarray(12, 16).toString();
      if (t === 'VP8X') return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
      if (t === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
      if (t === 'VP8L') { const v = b.readUInt32LE(21); return { w: (v & 0x3fff) + 1, h: ((v >> 14) & 0x3fff) + 1 }; }
    }
  } catch { /* unknown */ }
  return null;
}

// ───────────── XML helpers ─────────────
const ent = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, '&');
const runs = (xml, tag) => { let o = ''; for (const m of xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>|<w:tab/>|<w:br/>`, 'g'))) o += m[0] === '<w:tab/>' ? '\t' : m[0] === '<w:br/>' ? '\n' : ent(m[1]); return o; };
const entry = (zip, name) => zip.find(e => e.path === name);
const entryText = (zip, name) => { const e = entry(zip, name); return e ? e.read().toString('utf8') : null; };

function docxText(zip) {
  const xml = entryText(zip, 'word/document.xml');
  if (!xml) return '';
  const tables = [];
  const marked = xml.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, (tbl) => {
    const rows = [...tbl.matchAll(/<w:tr[ >][\s\S]*?<\/w:tr>/g)].map(r => [...r[0].matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)].map(c => runs(c[0], 'w:t').replace(/\s+/g, ' ').trim()).join(' | '));
    tables.push(rows.join('\n'));
    return `<w:p><w:r><w:t>\u0002T${tables.length - 1}\u0002</w:t></w:r></w:p>`;
  });
  const lines = [];
  for (const p of marked.split('</w:p>')) {
    const t = runs(p, 'w:t');
    if (!t.trim()) { if (/<w:p[ >]/.test(p)) lines.push(''); continue; }
    const h = /<w:pStyle w:val="(?:Heading|heading|Titre)(\d)"/.exec(p);
    const isTitle = /<w:pStyle w:val="Title"/.test(p);
    const li = /<w:numPr>/.test(p);
    lines.push(h ? `${'#'.repeat(Math.min(6, +h[1]))} ${t}` : isTitle ? `# ${t}` : li ? `- ${t}` : t);
  }
  return lines.join('\n').replace(/\u0002T(\d+)\u0002/g, (_, i) => `\n${tables[+i]}\n`).replace(/\n{3,}/g, '\n\n').trim();
}

function colIndex(ref) { let n = 0; for (const ch of /^[A-Z]+/.exec(ref)?.[0] || 'A') n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; }
export function xlsxText(zip) {
  const shared = [];
  const ss = entryText(zip, 'xl/sharedStrings.xml');
  if (ss) for (const m of ss.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push([...m[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(x => ent(x[1])).join(''));
  const wb = entryText(zip, 'xl/workbook.xml') || '';
  const rels = entryText(zip, 'xl/_rels/workbook.xml.rels') || '';
  const target = {};
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) { const id = /Id="([^"]+)"/.exec(m[0])?.[1]; const t = /Target="([^"]+)"/.exec(m[0])?.[1]; if (id && t) target[id] = t.replace(/^\/?(xl\/)?/, 'xl/'); }
  const sheets = [...wb.matchAll(/<sheet\b[^>]*>/g)].map(m => ({ name: ent(/name="([^"]*)"/.exec(m[0])?.[1] || 'Sheet'), file: target[/r:id="([^"]+)"/.exec(m[0])?.[1]] }));
  const out = [];
  for (const sh of sheets) {
    const xml = sh.file && entryText(zip, sh.file);
    if (!xml) continue;
    out.push(`## Sheet: ${sh.name}`);
    let rows = 0;
    for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      if (++rows > 3000) { out.push('… (more rows not shown)'); break; }
      const cells = [];
      for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = /r="([A-Z]+\d+)"/.exec(c[1])?.[1];
        const t = /t="([^"]+)"/.exec(c[1])?.[1];
        const body = c[2] || '';
        const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        let val = '';
        if (t === 's' && v != null) val = shared[+v] ?? '';
        else if (t === 'inlineStr') val = [...body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(x => ent(x[1])).join('');
        else if (v != null) val = ent(v);
        const f = /<f[^>]*>([\s\S]*?)<\/f>/.exec(body)?.[1];
        if (f) val = `=${ent(f)}${val!==''?' (cached '+val+')':''}`;
        if (val!=='') cells.push(`${ref || '?'}: ${val.replace(/[\t\n]+/g,' ')}`);
      }
      if (cells.some(Boolean)) out.push(cells.join('\t'));
    }
  }
  return out.join('\n');
}

function pptxText(zip) {
  const slides = zip.filter(e => /^ppt\/slides\/slide\d+\.xml$/.test(e.path)).sort((a, b) => +a.path.match(/\d+/)[0] - +b.path.match(/\d+/)[0]);
  const out = [];
  for (const s of slides) {
    const n = s.path.match(/\d+/)[0];
    const xml = s.read().toString('utf8');
    const text = xml.split('</a:p>').map(p => [...p.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map(m => ent(m[1])).join('')).filter(Boolean).join('\n');
    const notesE = entry(zip, `ppt/notesSlides/notesSlide${n}.xml`);
    const notes = notesE ? notesE.read().toString('utf8').split('</a:p>').map(p => [...p.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map(m => ent(m[1])).join('')).filter(Boolean).join('\n') : '';
    out.push(`## Slide ${n}\n${text}${notes ? `\n[Speaker notes]\n${notes}` : ''}`);
  }
  return out.join('\n\n');
}

function odfText(zip) {
  const xml = entryText(zip, 'content.xml');
  if (!xml) return '';
  return ent(xml.replace(/<\/text:(?:p|h)>/g, '\n').replace(/<\/table:table-row>/g, '\n').replace(/<\/table:table-cell>/g, '\t').replace(/<text:tab\/>/g, '\t').replace(/<text:line-break\/>/g, '\n').replace(/<[^>]+>/g, '')).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function epubText(zip) {
  const pages = zip.filter(e => /\.(x?html?)$/i.test(e.path) && !/toc|nav/i.test(e.path)).sort((a, b) => a.path.localeCompare(b.path));
  return pages.map(p => stripHtml(p.read().toString('utf8'))).filter(Boolean).join('\n\n');
}

function rtfText(s) {
  return s.replace(/\\par[d]?/g, '\n').replace(/\\'([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\{\\\*[^{}]*\}/g, '').replace(/\\[a-z]+-?\d* ?/gi, '').replace(/[{}]/g, '').replace(/\n{3,}/g, '\n\n').trim();
}

// ───────────── PDF ─────────────
function pdfString(s) {
  return s.replace(/\\([nrtbf()\\])|\\(\d{1,3})/g, (_, c, oct) => (oct ? String.fromCharCode(parseInt(oct, 8)) : { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }[c] || c));
}
function pdfFallback(buf) {
  const bin = buf.toString('latin1');
  const out = [];
  let pos = 0;
  while (out.length < 4000) {
    const s = bin.indexOf('stream', pos);
    if (s < 0) break;
    let start = s + 6;
    if (bin[start] === '\r') start++;
    if (bin[start] === '\n') start++;
    const e = bin.indexOf('endstream', start);
    if (e < 0) break;
    pos = e + 9;
    let data = buf.subarray(start, e);
    try { data = zlib.inflateSync(data); } catch { /* maybe not compressed */ }
    const txt = data.toString('latin1');
    if (!/\bBT\b/.test(txt)) continue;
    for (const bt of txt.matchAll(/BT([\s\S]*?)ET/g)) {
      let line = '';
      for (const m of bt[1].matchAll(/\[((?:[^\]\\]|\\.)*)\]\s*TJ|\(((?:[^)\\]|\\.)*)\)\s*(?:Tj|'|")|<([0-9A-Fa-f\s]+)>\s*Tj|(T\*|Td|TD)/g)) {
        if (m[1] != null) for (const p of m[1].matchAll(/\(((?:[^)\\]|\\.)*)\)|(-?\d+\.?\d*)/g)) { if (p[1] != null) line += pdfString(p[1]); else if (+p[2] < -200) line += ' '; }
        else if (m[2] != null) line += pdfString(m[2]);
        else if (m[3] != null) { const h = m[3].replace(/\s+/g, ''); const bytes = Buffer.from(h, 'hex'); if (bytes.every(b => b >= 32 && b < 127)) line += bytes.toString('latin1'); }
        else if (m[4]) line += '\n';
      }
      if (line.trim()) out.push(line.replace(/\n+/g, '\n').trim());
    }
  }
  return out.join('\n');
}

// Pipe both directions so Poppler never receives or creates a cleartext file in DATA_DIR.
function poppler(tool, args, buf) {
  return new Promise((resolve, reject) => {
    const child = execFile(tool, args, { timeout: 45_000, maxBuffer: 80 * 1024 * 1024, encoding: 'buffer' },
      (err, stdout) => err ? reject(err) : resolve(stdout));
    child.stdin.on('error', reject);
    child.stdin.end(buf);
  });
}
async function pdfExtract(buf) {
  let text = '';
  let how = 'builtin';
  if (tools.pdftotext) {
    try {
      const stdout = await poppler('pdftotext', ['-layout', '-enc', 'UTF-8', '-', '-'], buf);
      text = stdout.toString('utf8').split('\f').map((p,i)=>p.trim()?`[Page ${i+1}]\n${p}`:'').join('\n\n'); how = 'pdftotext';
    } catch { /* fall back */ }
  }
  if (!text.trim()) { try { text = pdfFallback(buf); } catch { text = ''; } }
  return { text: text.replace(/\f/g, '\n\n').replace(/[ \t]+\n/g, '\n').replace(/\n{4,}/g, '\n\n\n'), how };
}

async function pdfPages(uid, id, buf, maxPages = 12) {
  const names = [];
  if (!tools.pdftoppm) return names;
  for (let n = 1; n <= maxPages; n++) {
    const name = `${id}.pg-${n}.png`, file = path.join(dirOf(uid), name);
    try {
      const png = await poppler('pdftoppm', ['-r', '100', '-f', String(n), '-l', String(n), '-singlefile', '-png', '-'], buf);
      if (!png.length) break;
      await fsp.writeFile(file, vault().seal(file, png), { mode: 0o600 });
      names.push(name);
    } catch { break; }
  }
  return names;
}

// ───────────── archives ─────────────
const ARCHIVE_SKIP = /(^|\/)(node_modules|\.git|__pycache__|\.venv|venv|dist|build|\.next|\.idea|__MACOSX)(\/|$)|\.DS_Store$|package-lock\.json$|yarn\.lock$|pnpm-lock\.yaml$/;
export function archiveText(buf, name) {
  const entries=readZip(buf).filter(e=>!e.isDir);
  const index=[], dependencies=[], names=[];
  let left=16_000_000, textFiles=0,binary=0,skipped=0;
  for (const e of entries) {
    if (e.size>3_000_000 || e.encrypted || e.size>left || index.length>12000) { skipped++; continue; }
    let data;
    try { data=e.read(); } catch { skipped++; continue; }
    if (!isTextBuffer(data,e.path)) { binary++; continue; }
    const t=decodeText(data).replace(/\r\n/g,'\n');
    const file=e.path.replace(/[\r\n]/g,' ').slice(0,400);
    left-=e.size;
    names.push(file); textFiles++;
    const imports=[...new Set(Array.from(t.matchAll(/(?:\bfrom\s+|\bimport\s+|\brequire\(\s*|\bimport\(\s*)['"]([^'"\n]{1,200})['"]/g),m=>m[1]))].slice(0,30);
    if (imports.length) dependencies.push(`${file} → ${imports.join(', ')}`);
    index.push(...chunks(file,t || ' '));
  }
  const coverage={entries:entries.length,textFiles,binary,skipped,chunks:index.length};
  const overview=`Archive ${name}: ${textFiles} text, ${binary} binary, ${skipped} skipped\n${names.join('\n')}\nDependencies\n${dependencies.join('\n')}`;
  return {text:overview.slice(0,MAX_TEXT),textFiles,index,coverage};
}

export async function retrieveFile(uid,meta,query,limit,semantic) {
  const items=JSON.parse((await vault().read(binPath(uid,meta.id)+'.rag')).toString());
  return retrieve(items,query,limit,semantic);
}
async function ocr(buf) {
  if (!tools.ocr) return '';
  try { return (await poppler('tesseract',['stdin','stdout','-l',process.env.CAIRN_OCR_LANG || 'eng'],buf)).toString().trim(); }
  catch { return ''; }
}

// ───────────── ingest ─────────────
const sizeCache = new Map();
async function dirSize(uid) {
  if (sizeCache.has(uid)) return sizeCache.get(uid);
  let n = 0;
  try { for (const f of await fsp.readdir(dirOf(uid))) { try { n += (await fsp.stat(path.join(dirOf(uid), f))).size; } catch { /* gone */ } } } catch { /* none */ }
  sizeCache.set(uid, n);
  return n;
}
const USER_QUOTA = (Number(process.env.MAX_USER_STORAGE_MB) || 1500) * 1024 * 1024;

export async function saveUpload(uid, req, { name, mime, transcribe = false, lang = '', group = '', at = null, label = '' }) {
  vault();
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > cfg.maxUploadBytes) throw new HttpError(413, 'too_large', `File is larger than ${Math.round(cfg.maxUploadBytes / 1048576)} MB`);
  if ((await dirSize(uid)) + declared > USER_QUOTA) throw new HttpError(413, 'storage_full', 'Your file storage is full. Delete old chats to free space.');
  await ensureRoom();
  await fsp.mkdir(dirOf(uid), { recursive: true, mode: 0o700 });
  const id = rid(9);
  const file = binPath(uid, id);
  const hash = crypto.createHash('sha256');
  let size = 0;
  async function* upload() {
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > cfg.maxUploadBytes) throw new HttpError(413, 'too_large', `File is larger than ${Math.round(cfg.maxUploadBytes / 1048576)} MB`);
      hash.update(chunk);
      yield chunk;
    }
  }
  try {
    await pipeline(vault().encrypt(file, upload()), fs.createWriteStream(file, { mode: 0o600, flags: 'wx' }));
  } catch (e) {
    if (e.code !== 'EEXIST') await fsp.rm(file, { force: true });
    req.resume?.();
    throw e;
  }
  if (size === 0) { await fsp.rm(file, { force: true }); throw bad('empty_file', 'The file is empty'); }
  sizeCache.set(uid, (await dirSize(uid)) + size);
  noteWrite(size);
  const meta = { id, name: cleanName(name), mime: mime || 'application/octet-stream', size, sha: hash.digest('hex').slice(0, 16), createdAt: Date.now(), kind: kindOf(name, mime) };
  // parts of one logical attachment (frames and audio of a video share a `group`; frames carry `at` seconds)
  if (group) meta.group = String(group).replace(/[^\w.-]/g, '').slice(0, 40);
  if (Number.isFinite(at) && at !== null) meta.at = Math.max(0, Math.round(at * 10) / 10);
  if (label) meta.label = String(label).slice(0, 120);
  try { await analyze(uid, meta, file, { transcribe, lang }); } catch (e) { meta.note = `Could not read this file (${e.message}).`; }
  await writeFileAtomic(file+'.json',JSON.stringify(meta));
  sizeCache.delete(uid);
  return meta;
}

async function analyze(uid, meta, file, { transcribe, lang }) {
  const id = meta.id;
  let index, text = '';
  const buf = meta.kind === 'video' || (meta.kind === 'audio' && meta.size > 40e6) ? null : await vault().read(file);
  if (meta.kind === 'unknown' && buf) meta.kind = isTextBuffer(buf, meta.name) ? 'text' : 'binary';
  switch (meta.kind) {
    case 'binary': meta.note='Header (hex): '+buf.subarray(0,24).toString('hex'); break;
    case 'image': { if (tools.ocr && !meta.group) { text=await ocr(buf); if (text) meta.how='OCR'; }
      const d = imageSize(buf); if (d) { meta.w = d.w; meta.h = d.h; } if (/\.(heic|heif|tiff?|ico|avif)$/i.test(meta.name)) meta.note = 'This image format may not be understood by the model; JPEG or PNG works best.'; break; }
    case 'text': case 'code': {
      text = decodeText(buf);
      if (/\.rtf$/i.test(meta.name) || /^\{\\rtf/.test(text)) text = rtfText(text);
      if (/\.svg$/i.test(meta.name)) meta.mime = 'image/svg+xml';
      break;
    }
    case 'table': {
      if (/\.(csv|tsv)$/i.test(meta.name)) text = decodeText(buf);
      else if (/\.(xlsx|ods)$/i.test(meta.name)) { const z = readZip(buf); text = /\.ods$/i.test(meta.name) ? odfText(z) : xlsxText(z); }
      else meta.note = 'Legacy .xls files are not supported; save as .xlsx or .csv.';
      break;
    }
    case 'document': {
      if (/\.pdf$/i.test(meta.name)) {
        const r = await pdfExtract(buf);
        text = r.text; meta.how = r.how;
        if (text.replace(/\s+/g, '').length < 200) {
          const pages = await pdfPages(uid, id, buf);
          if (tools.ocr) for (const [i,page] of pages.entries()) {
            const result=await ocr(await vault().read(path.join(dirOf(uid),page)));
            if (result) text+=`\n[OCR page ${i+1}]\n${result}`;
          }
          if (pages.length) { meta.pages = pages; meta.note = 'Scanned PDF: the first pages are sent as images.'; }
          else if (!text.trim()) meta.note = 'No text could be extracted from this PDF (it may be scanned). Install poppler (pdftoppm) on the server to read scanned PDFs.';
        }
      } else if (/\.docx$/i.test(meta.name)) text = docxText(readZip(buf));
      else if (/\.pptx$/i.test(meta.name)) text = pptxText(readZip(buf));
      else if (/\.(odt|odp)$/i.test(meta.name)) text = odfText(readZip(buf));
      else if (/\.epub$/i.test(meta.name)) text = epubText(readZip(buf));
      else if (/\.rtf$/i.test(meta.name)) text = rtfText(decodeText(buf));
      else meta.note = 'Legacy .doc files are not supported; save as .docx or PDF.';
      break;
    }
    case 'archive': {
      const a = archiveText(buf, meta.name);
      text = a.text; meta.importable = a.textFiles >= 2;
      index=a.index; meta.coverage=a.coverage; meta.truncated=!!a.coverage.skipped;
      break;
    }
    case 'audio': {
      if (transcribe !== false && voice.asrAvailable()) {
        if (meta.size > 24 * 1024 * 1024) meta.note = 'Audio is too long to transcribe (limit about 24 MB).';
        else {
          try { const r = await voice.transcribe(buf, { mime: meta.mime, name: meta.name, lang, timed: true }); text = r.text; meta.transcript = !!text; }
          catch (e) { meta.note = `Transcription failed: ${e.message}`; }
        }
      } else if (!voice.asrAvailable()) meta.note = 'Speech recognition is not configured on this server, so this audio cannot be transcribed.';
      break;
    }
    default: break;
  }
  text = text.replace(/\u0000/g, '');
  if (!index && text.length>12000) index=chunks(meta.name,text.slice(0,12000000));
  if (index?.length) {
    const serialized=JSON.stringify(index);
    if (Buffer.byteLength(serialized)+await dirSize(uid)>USER_QUOTA) throw new Error('Insufficient space for full index');
    await writeFileAtomic(file+'.rag',serialized);
    meta.indexed=index.length;
  }
  if (text.length > MAX_TEXT) { text = text.slice(0, MAX_TEXT); meta.truncated = true; }
  if (text) { meta.chars=text.length; await writeFileAtomic(file+'.txt',text); }
}

// ───────────── access ─────────────
export async function getMeta(uid, id) {
  if (!/^[A-Za-z0-9_-]{8,16}$/.test(String(id))) return null;
  try { return JSON.parse((await vault().read(`${binPath(uid, id)}.json`)).toString('utf8')); } catch { return null; }
}
export const filePath = (uid, id) => binPath(uid, id);
export async function readText(uid, id) { try { return (await vault().read(`${binPath(uid, id)}.txt`)).toString('utf8'); } catch { return ''; } }
export async function readBuffer(uid, id) { return vault().read(binPath(uid, id)); }
export async function pageImages(uid, meta) { return (meta.pages || []).map(n => path.join(dirOf(uid), n)); }

export async function removeFile(uid, id) {
  if (!/^[A-Za-z0-9_-]{8,16}$/.test(String(id))) return;
  const dir = dirOf(uid);
  try {
    for (const n of await fsp.readdir(dir)) if (n === id || n.startsWith(`${id}.`)) await fsp.rm(path.join(dir, n), { force: true });
  } catch { /* nothing */ }
  sizeCache.delete(uid);
}
export async function removeUserFiles(uid) { await fsp.rm(dirOf(uid), { recursive: true, force: true }); sizeCache.delete(uid); }

export const publicMeta = (m) => ({ id: m.id, name: m.name, mime: m.mime, size: m.size, kind: m.kind, w: m.w, h: m.h, chars:m.chars, coverage:m.coverage,indexed:m.indexed,truncated: m.truncated, note: m.note, importable: m.importable, transcript: m.transcript, pages: m.pages?.length || 0, group: m.group, at: m.at, label: m.label });
