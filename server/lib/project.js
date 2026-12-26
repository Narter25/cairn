import { chatDoc, validId } from './chats.js';
// Per-chat virtual project: files, versions, safe application of the assistant's file operations,
// ZIP import/export, and the sandboxed preview shim.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { cfg } from '../config.js';
import { DocCache, readJsonSafe, writeJson } from './store.js';
import { lineDiff, normPath, countLines, langOf } from '../../web/js/shared/protocol.js';
import { readZip, writeZip } from './zip.js';

const MAX_FILES = 400;
const MAX_TEXT_FILE = 1_500_000;
const MAX_BIN_FILE = 3_000_000;
const MAX_TOTAL = 20_000_000;
const KEEP_VERSIONS = 30;

const cache = new DocCache(120);
const BIN_EXT = new Set('png jpg jpeg gif webp avif ico bmp woff woff2 ttf otf eot mp3 wav ogg m4a mp4 webm mov pdf zip gz wasm bin'.split(' '));
const SKIP_DIRS = /(^|\/)(node_modules|\.git|\.svn|\.hg|__pycache__|\.venv|venv|dist|build|\.next|\.cache|\.idea|\.vscode|__MACOSX)(\/|$)/;
const SKIP_FILES = /(^|\/)(\.DS_Store|Thumbs\.db|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock)$/;

const projDir = (uid, chatId) => path.join(cfg.dataDir, 'projects', uid, chatId);

export function isTextBuffer(buf, name = '') {
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (BIN_EXT.has(ext)) return false;
  const n = Math.min(buf.length, 8192);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return false;
  try { new TextDecoder('utf-8', { fatal: true }).decode(buf); return true; } catch { return false; }
}

// ───────────── applying edits ─────────────
const ELISION_LINE = /^[ \t]*(?:\/\/|#|\/\*+|<!--|--)[ \t]*(?:\.{3}|…)[^\n]*(?:existing|rest of|remaining|unchanged|same as|previous|omitted|keep|snip|code here)[^\n]*$/im;
const ELISION_BARE = /^[ \t]*(?:\.{3}|…)[ \t]*$/m;
function findElision(p, text) {
  const m = ELISION_LINE.exec(text);
  if (m) return m[0].trim();
  if (!/\.(md|markdown|txt|rst|csv)$/i.test(p)) { const b = ELISION_BARE.exec(text); if (b) return b[0].trim(); }
  return null;
}

const leadWs = (s) => /^[ \t]*/.exec(s)[0];
const normLine = (s) => s.trim().replace(/\s+/g, ' ');

function locate(text, search) {
  const idx = text.indexOf(search);
  if (idx >= 0) {
    if (text.indexOf(search, idx + 1) >= 0) return { error: 'the SEARCH text appears more than once; include more surrounding lines so it is unique' };
    return { start: idx, end: idx + search.length };
  }
  const tl = text.split('\n');
  let sl = search.split('\n');
  while (sl.length && sl[0].trim() === '') sl.shift();
  while (sl.length && sl[sl.length - 1].trim() === '') sl.pop();
  if (!sl.length) return { error: 'empty SEARCH text' };
  const sn = sl.map(normLine);
  const hits = [];
  for (let i = 0; i + sl.length <= tl.length; i++) {
    let ok = true;
    for (let j = 0; j < sl.length; j++) if (normLine(tl[i + j]) !== sn[j]) { ok = false; break; }
    if (ok) hits.push(i);
  }
  if (hits.length === 0) return { error: `the SEARCH text was not found in the file (first line searched: "${sl[0].trim().slice(0, 80)}")` };
  if (hits.length > 1) return { error: 'the SEARCH text matches more than once (ignoring whitespace); include more surrounding lines' };
  const i = hits[0];
  let start = 0;
  for (let k = 0; k < i; k++) start += tl[k].length + 1;
  let end = start;
  for (let k = 0; k < sl.length; k++) end += tl[i + k].length + (k < sl.length - 1 ? 1 : 0);
  return { start, end, fuzzy: true, fileIndent: leadWs(tl[i]), searchIndent: leadWs(sl[0]) };
}

function reindent(text, from, to) {
  if (from === to) return text;
  return text.split('\n').map(l => (l.startsWith(from) ? to + l.slice(from.length) : l)).join('\n');
}

export function applyBlocks(text, blocks) {
  let cur = text;
  for (let i = 0; i < blocks.length; i++) {
    const { search, replace } = blocks[i];
    if (search === '') { cur = cur.length && !cur.endsWith('\n') ? `${cur}\n${replace}` : cur + replace; continue; }
    const r = locate(cur, search);
    if (r.error) return { error: `block ${i + 1}: ${r.error}`, block: i };
    const rep = r.fuzzy ? reindent(replace, r.searchIndent, r.fileIndent) : replace;
    cur = cur.slice(0, r.start) + rep + cur.slice(r.end);
  }
  return { text: cur };
}

// ───────────── the project object ─────────────
export class Project {
  constructor(uid, chatId, doc) { this.uid = uid; this.chatId = chatId; this.doc = doc; }
  get d() { return this.doc.data; }
  get version() { return this.d.version; }
  get files() { return this.d.files; }
  get empty() { return Object.keys(this.d.files).length === 0; }

  list() {
    return Object.entries(this.d.files).map(([p, f]) => ({ path: p, size: f.size, binary: !!f.b, lines: f.b ? 0 : countLines(f.c), lang: langOf(p) }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }
  text(p) { const f = this.d.files[p]; return f && !f.b ? f.c : null; }
  buffer(p) { const f = this.d.files[p]; if (!f) return null; return f.b ? Buffer.from(f.c, 'base64') : Buffer.from(f.c, 'utf8'); }
  totalSize() { return Object.values(this.d.files).reduce((n, f) => n + f.size, 0); }

  summary() {
    return { version: this.d.version, files: this.list(), history: this.d.history.slice(-KEEP_VERSIONS).map(h => ({ v: h.v, at: h.at, msgId: h.msgId, summary: h.summary, changes: h.changes })) };
  }

  async snapshot(v) {
    if (!Number.isSafeInteger(v) || v<0 || v>this.d.version) return null;
    if (v === this.d.version) return this.d.files;
    if (v === 0) return {};
    return readJsonSafe(path.join(path.dirname(this.doc.file), 'versions', `${v}.json`), null);
  }

  async _commit(files, meta, expected = this.version, signal) {
    if (this.doc.busy || this.doc.discarded || expected !== this.version) throw new Error('Project changed. Reload and retry.');
    this.doc.busy = true;
    const version = expected + 1;
    const dir = path.join(path.dirname(this.doc.file),'versions');
    const history = [...this.d.history, { v:version, at:Date.now(), msgId:meta.msgId || null, summary:meta.summary || '',changes:meta.changes || [] }].slice(-KEEP_VERSIONS);
    try {
      signal?.throwIfAborted();
      await writeJson(path.join(dir,`${version}.json`),files);
      signal?.throwIfAborted();
      await this.doc.replace({files,version,history});
      if (version > KEEP_VERSIONS) fsp.rm(path.join(dir,`${version-KEEP_VERSIONS}.json`),{force:true}).catch(()=>{});
    } finally { this.doc.busy = false; }
  }

  async applyOps(ops, { msgId = null, expected = this.version, check, signal } = {}) {
    const work = Object.assign(Object.create(null),this.d.files);
    const results = [];
    const changes = [];
    const stat = (a, b) => { const d = lineDiff(a, b); return { added: d.added, removed: d.removed }; };
    for (const op of ops) {
      const fail = (reason) => results[op.index] = { status: 'failed', info: reason };
      try {
        if (!['file','edit','delete','move'].includes(op.type) || op.complete === false) { fail('invalid or incomplete operation'); continue; }
        if (op.type === 'file') {
          if (!op.path) { fail('invalid path'); continue; }
          if (!op.complete) { fail('the reply was cut off; the file was not applied'); continue; }
          if (op.content.length > MAX_TEXT_FILE) { fail('file is too large'); continue; }
          const el = findElision(op.path, op.content);
          if (el) { fail(`contains a placeholder ("${el.slice(0, 60)}"); send the complete file or use cairn_edit`); continue; }
          const prev = work[op.path];
          if (prev && prev.b) { fail('cannot overwrite a binary file'); continue; }
          if (prev && prev.c === op.content) { results[op.index] = { status: 'unchanged', info: '' }; continue; }
          if (prev && prev.c.length > 1500 && op.content.length < prev.c.length * 0.35 && !op.confirm) {
            fail(`would shrink the file from ${countLines(prev.c)} to ${countLines(op.content)} lines; use cairn_edit for partial changes`); continue;
          }
          if (!prev && Object.keys(work).length >= MAX_FILES) { fail('too many files in the project'); continue; }
          const s = stat(prev ? prev.c : '', op.content);
          work[op.path] = { c: op.content, b: 0, size: Buffer.byteLength(op.content) };
          results[op.index] = { status: prev ? 'updated' : 'created', info: `+${s.added} −${s.removed}` };
          changes.push({ path: op.path, op: prev ? 'update' : 'create', ...s });
        } else if (op.type === 'edit') {
          if (!op.path) { fail('invalid path'); continue; }
          if (!op.complete) { fail('the reply was cut off; the edit was not applied'); continue; }
          if (!op.blocks.length) { fail('no SEARCH/REPLACE blocks found'); continue; }
          let prev = work[op.path];
          if (!prev && op.blocks.every(b => b.search === '')) prev = { c: '', b: 0, size: 0, _new: true };
          if (!prev) { fail('file does not exist'); continue; }
          if (prev.b) { fail('cannot edit a binary file'); continue; }
          let bad = null;
          for (const b of op.blocks) { const el = findElision(op.path, b.replace); if (el) { bad = `a REPLACE block contains a placeholder ("${el.slice(0, 60)}")`; break; } }
          if (bad) { fail(bad); continue; }
          const r = applyBlocks(prev.c, op.blocks);
          if (r.error) { fail(r.error); continue; }
          if (r.text === prev.c) { results[op.index] = { status: 'unchanged', info: '' }; continue; }
          if (r.text.length > MAX_TEXT_FILE) { fail('file would become too large'); continue; }
          const s = stat(prev.c, r.text);
          work[op.path] = { c: r.text, b: 0, size: Buffer.byteLength(r.text) };
          results[op.index] = { status: prev._new ? 'created' : 'edited', info: `+${s.added} −${s.removed}` };
          changes.push({ path: op.path, op: prev._new ? 'create' : 'update', ...s });
        } else if (op.type === 'delete') {
          if (!op.path || !work[op.path]) { fail('file does not exist'); continue; }
          delete work[op.path];
          results[op.index] = { status: 'deleted', info: '' };
          changes.push({ path: op.path, op: 'delete', added: 0, removed: 0 });
        } else if (op.type === 'move') {
          if (!op.from || !op.to) { fail('invalid path'); continue; }
          if (!work[op.from]) { fail('source file does not exist'); continue; }
          if (work[op.to]) { fail('destination already exists'); continue; }
          work[op.to] = work[op.from]; delete work[op.from];
          results[op.index] = { status: 'moved', info: `→ ${op.to}` };
          changes.push({ path: op.from, op: 'move', to: op.to, added: 0, removed: 0 });
        }
      } catch (e) {
        fail(e.message);
      }
    }
    const failed = results.some(x=>x?.status==='failed');
    const reason = failed ? 'Batch rolled back' : changes.length && check ? await check(work,changes) : null;
    if (reason) return {changed:false,version:this.version,results:ops.map((op,i)=>results[i]?.status==='failed' ? results[i] : {status:'failed',info:reason})};
    const total = Object.values(work).reduce((n, f) => n + f.size, 0);
    if (changes.length && total > MAX_TOTAL) {
      for (const op of ops) if (results[op.index] && results[op.index].status !== 'failed') results[op.index] = { status: 'failed', info: 'project would exceed the size limit' };
      return { results, changed: false, version: this.d.version };
    }
    if (changes.length) {
      const created = changes.filter(c => c.op === 'create').length;
      const updated = changes.filter(c => c.op === 'update').length;
      const deleted = changes.filter(c => c.op === 'delete').length;
      const summary = [created && `${created} created`, updated && `${updated} updated`, deleted && `${deleted} deleted`].filter(Boolean).join(', ') || 'moved';
      await this._commit(work, { msgId, summary, changes },expected,signal);
    }
    return { results, changed: changes.length > 0, version: this.d.version };
  }

  async restore(v, msgId = null) {
    const expected = this.version;
    const snap = await this.snapshot(v);
    if (!snap) throw new Error('Version not found');
    await this._commit({ ...snap }, { msgId, summary: `restored v${v}`, changes: [{ path: '*', op: 'restore', added: 0, removed: 0 }] },expected);
  }

  async setFile(p, content) {
    const np = normPath(p);
    if (!np) throw new Error('Invalid path');
    const prev = this.d.files[np];
    if (prev?.b) throw new Error('Binary file');
    if (content.length > MAX_TEXT_FILE) throw new Error('File is too large');
    if (prev && prev.c === content) return;
    const s = lineDiff(prev ? prev.c : '', content);
    await this._commit({ ...this.d.files, [np]: { c: content, b: 0, size: Buffer.byteLength(content) } }, {
      summary: `edited ${np} manually`, changes: [{ path: np, op: prev ? 'update' : 'create', added: s.added, removed: s.removed }]
    });
  }

  /** Import a ZIP archive (replacing files with the same path). Returns {count, skipped}. */
  async importZip(buf, label = 'archive') {
    const entries = readZip(buf).filter(e => !e.isDir);
    let list = entries.map(e => ({ e, p: e.path.replace(/^\.\//, '') })).filter(x => !SKIP_DIRS.test(x.p) && !SKIP_FILES.test(x.p));
    const firstSegs = new Set(list.map(x => x.p.split('/')[0]));
    if (firstSegs.size === 1 && list.every(x => x.p.includes('/'))) list = list.map(x => ({ ...x, p: x.p.split('/').slice(1).join('/') }));
    const work = Object.assign(Object.create(null),this.d.files);
    const changes = [];
    let skipped = 0;
    let total = this.totalSize();
    for (const { e, p } of list) {
      const np = normPath(p);
      if (!np || e.encrypted || Object.keys(work).length >= MAX_FILES) { skipped++; continue; }
      let data;
      try { data = e.read(); } catch { skipped++; continue; }
      const text = isTextBuffer(data, np);
      if ((text && data.length > MAX_TEXT_FILE) || (!text && data.length > MAX_BIN_FILE) || total + data.length > MAX_TOTAL) { skipped++; continue; }
      const entry = text ? { c: data.toString('utf8').replace(/\r\n/g, '\n'), b: 0, size: data.length } : { c: data.toString('base64'), b: 1, size: data.length };
      const prev = work[np];
      if (prev && prev.c === entry.c) continue;
      const s = text ? lineDiff(prev && !prev.b ? prev.c : '', entry.c) : { added: 0, removed: 0 };
      work[np] = entry; total += data.length;
      changes.push({ path: np, op: prev ? 'update' : 'create', added: s.added, removed: s.removed });
    }
    if (changes.length) await this._commit(work, { summary: `imported ${label} (${changes.length} files)`, changes });
    return { count: changes.length, skipped };
  }

  zipBuffer() {
    const files = Object.entries(this.d.files).map(([p, f]) => ({ path: p, data: f.b ? Buffer.from(f.c, 'base64') : Buffer.from(f.c, 'utf8') }));
    return writeZip(files);
  }
}

export function getProject(uid, chatId, branch = chatDoc(uid,chatId).data.branch || 'main') {
  if (branch !== 'main' && !validId(branch)) throw new Error('Invalid branch');
  const file = path.join(projDir(uid, chatId), ...(branch === 'main' ? [] : ['branches',branch]), 'state.json');
  const doc = cache.get(file, { version: 0, files: {}, history: [] });
  return new Project(uid, chatId, doc);
}
export function projectExists(uid, chatId) {
  const p = getProject(uid, chatId);
  return !p.empty || p.version > 0;
}
export async function deleteProject(uid, chatId) {
  for (const file of [...cache.map.keys()]) if (file.startsWith(projDir(uid,chatId)+path.sep)) await cache.discard(file);
  await fsp.rm(projDir(uid, chatId), { recursive: true, force: true });
}
export async function deleteUserProjects(uid) {
  for (const k of [...cache.map.keys()]) if (k.includes(`${path.sep}projects${path.sep}${uid}${path.sep}`)) cache.discard(k);
  await fsp.rm(path.join(cfg.dataDir, 'projects', uid), { recursive: true, force: true });
}

// ───────────── preview ─────────────
const SHIM = `<script>(function(){
try{void window.localStorage}catch(e){var mk=function(){var d={};return{getItem:function(k){return Object.prototype.hasOwnProperty.call(d,k)?d[k]:null},setItem:function(k,v){d[k]=String(v)},removeItem:function(k){delete d[k]},clear:function(){d={}},key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}}};try{Object.defineProperty(window,'localStorage',{value:mk(),configurable:true})}catch(_){}try{Object.defineProperty(window,'sessionStorage',{value:mk(),configurable:true})}catch(_){}}
try{void document.cookie}catch(e){try{Object.defineProperty(document,'cookie',{get:function(){return''},set:function(){},configurable:true})}catch(_){}}
var send=function(l,a){try{parent.postMessage({cairn:'console',level:l,text:Array.prototype.map.call(a,function(x){try{return typeof x==='string'?x:(x&&x.stack)||JSON.stringify(x)}catch(e){return String(x)}}).join(' ')},'*')}catch(e){}};
['log','info','warn','error'].forEach(function(l){var o=console[l];console[l]=function(){send(l,arguments);return o.apply(console,arguments)}});
window.addEventListener('error',function(e){send('error',[(e.message||'Error')+(e.filename?' ('+String(e.filename).split('/').pop()+':'+e.lineno+')':'')])});
window.addEventListener('unhandledrejection',function(e){send('error',['Unhandled promise rejection: '+((e.reason&&e.reason.message)||e.reason)])});
})();</script>`;

export function injectShim(html) {
  let m = /<head[^>]*>/i.exec(html);
  if (m) return html.slice(0, m.index + m[0].length) + SHIM + html.slice(m.index + m[0].length);
  m = /<html[^>]*>/i.exec(html);
  if (m) return html.slice(0, m.index + m[0].length) + SHIM + html.slice(m.index + m[0].length);
  m = /^\s*<!doctype[^>]*>/i.exec(html);
  if (m) return html.slice(0, m.index + m[0].length) + SHIM + html.slice(m.index + m[0].length);
  return SHIM + html;
}
