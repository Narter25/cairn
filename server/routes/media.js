import {stageDownload,getDownload} from '../lib/downloads.js';
import {topicName,disposition} from '../lib/names.js';
import {formats,makeDocument} from '../lib/documents.js';
import {runIsolated,sandboxLanguages} from '../lib/checks.js';
import {callMcp} from '../lib/mcp.js';
import {semanticAvailable} from '../lib/retrieval.js';
// Files, project (code view / edits / versions / zip / import), sandboxed preview, voice, health.
import crypto from 'node:crypto';
import * as auth from '../lib/auth.js';
import * as chats from '../lib/chats.js';
import * as runs from '../lib/runs.js';
import * as files from '../lib/files.js';
import * as voice from '../lib/voice.js';
import * as limits from '../lib/limits.js';
import * as billing from '../lib/billing.js';
import { getProject, injectShim } from '../lib/project.js';
import { engineStatus } from '../lib/llm.js';
import { searchBackends } from '../lib/search.js';
import { mailConfigured } from '../lib/mail.js';
import { dataBytes } from '../lib/disk.js';
import { cfg, providers, providerKeys } from '../config.js';
import { json, send, readJson, readBody, notFound, bad, HttpError, rateLimitOrThrow, sendFileRanged, mimeFor, forbidden } from '../lib/http.js';
import { lineDiff, normPath, countLines, langOf } from '../../web/js/shared/protocol.js';
import { APP_VERSION } from './account.js';

const SANDBOX = 'sandbox allow-scripts allow-pointer-lock';
const INLINE_OK = /^(image\/(png|jpe?g|webp|gif|svg\+xml)|video\/|audio\/|application\/pdf)/;

// ───────────── preview tokens (the sandboxed frame has no cookies, so the URL carries a signed capability) ─────────────
function previewToken(uid, chatId) {
  const payload = Buffer.from(`${uid}.${chatId}.${chats.chatDoc(uid,chatId).data.branch || 'main'}.${Date.now() + 12 * 3600_000}`).toString('base64url');
  return `${payload}.${crypto.createHmac('sha256', auth.serverSecret).update(payload).digest('base64url').slice(0, 22)}`;
}
function resolvePreview(token) {
  if (token.startsWith('s_')) { const s = chats.findShare(token.slice(2)); return s && !s.snapshot ? { uid: s.uid, id: s.id } : null; }
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const want = crypto.createHmac('sha256', auth.serverSecret).update(payload).digest('base64url').slice(0, 22);
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  const [uid, id, branch, exp] = Buffer.from(payload, 'base64url').toString().split('.');
  if (!uid || !id || !(Number(exp)>Date.now()) || !chats.getMeta(uid,id) || branch!==(chats.chatDoc(uid,id).data.branch || 'main')) return null;
  return { uid, id };
}

function pickEntry(p) {
  if (p.files['index.html']) return 'index.html';
  const html = Object.keys(p.files).filter(f => /\.html?$/i.test(f)).sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
  return html[0] || null;
}

function plain(res, status, msg) {
  send(res, status, `<!doctype html><meta charset="utf-8"><body style="font:15px system-ui;padding:2rem;color:#555">${msg}</body>`, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': SANDBOX, 'Cache-Control': 'no-store' });
}

function servePreview(req, res, token, rawPath, search = '') {
  const t = resolvePreview(token);
  if (!t) return plain(res, 403, 'This preview link has expired. Reopen the preview in the app.');
  const p = getProject(t.uid, t.id);
  if (p.empty) return plain(res, 404, 'The project has no files yet.');
  let rel = rawPath ? normPath(rawPath) : null;
  if (rawPath && !rel) return plain(res, 400, 'Bad path');
  if (!rel) rel = pickEntry(p);
  if (rel && !p.files[rel] && p.files[`${rel}/index.html`]) rel = `${rel}/index.html`;
  if (!rel || !p.files[rel]) {
    if (rel === 'favicon.ico') return send(res, 204, null);
    return plain(res, 404, `File not found: ${(rel || '').replace(/[<>&]/g, '')}`);
  }
  const type = mimeFor(rel);
  const headers = { 'Content-Type': type, 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin' };
  const isDoc = /^text\/html|image\/svg/.test(type);
  if (isDoc) headers['Content-Security-Policy'] = `${SANDBOX}; frame-ancestors 'self'; default-src 'none'; script-src 'self' 'unsafe-inline' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'none'; form-action 'none'; base-uri 'none'`;
  const f = p.files[rel];
  if (/^text\/html/.test(type)) return send(res, 200, req.method === 'HEAD' ? null : injectShim(f.c), headers);
  send(res, 200, req.method === 'HEAD' ? null : (f.b ? Buffer.from(f.c, 'base64') : Buffer.from(f.c, 'utf8')), headers);
  void search;
}

export function register(R) {
  R.get('/api/capabilities',(req,res,c)=>json(res,200,{formats,sandboxLanguages,semanticAvailable,ocr:files.tools.ocr}));
  R.post('/api/documents',async(req,res,c)=>{
    rateLimitOrThrow('documents:'+c.user.id,12,60000);
    const {format,body,fileId,chatId,delivery,title}=await readJson(req,700000);
    const chat=chatId ? chats.getMeta(c.user.id,chatId) : null;
    if (chatId && (!chat || chat.deleting)) throw notFound('Chat not found');
    let src;
    if (fileId) {
      const m=await files.getMeta(c.user.id,fileId);
      if (!m || m.size>12000000 || !m.name.toLowerCase().endsWith('.'+format)) throw bad('bad_document','Check source file');
      src=await files.readBuffer(c.user.id,m.id);
    }
    const result=await makeDocument(format,body,src);
    const name=topicName(chat?.title || title || body.split('\n')[0].slice(0,100))+'.'+format;
    if (delivery==='link') {
      const file=stageDownload(c.session.hash,name,result);
      return json(res,201,file,{'Cache-Control':'no-store'});
    }
    send(res,200,result.data,{'Content-Type':result.mime,'Content-Disposition':disposition(name),'Cache-Control':'no-store'});
  });
  R.get('/api/documents/:ticket',(req,res,c)=>{
    const file=getDownload(c.session.hash,c.params.ticket);
    if (!file) throw notFound('Download expired or unavailable');
    send(res,200,file.data,{'Content-Type':file.mime,'Content-Disposition':disposition(file.name),
      'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});
  });
  R.post('/api/tools/:name',async(req,res,c)=>{
    if (c.user.role!=='owner') throw forbidden('Owner only');
    rateLimitOrThrow('tools:'+c.user.id,12,60000);
    const input=await readJson(req,200000);
    if (c.params.name==='execute') {
      if (!sandboxLanguages.includes(input.language)) throw bad('runtime_unavailable','Isolated runtime unavailable');
      return json(res,200,await runIsolated(input.language,input.source,AbortSignal.timeout(14000)));
    }
    json(res,200,await callMcp(c.params.name,input));
  });
  // ───────────── uploads ─────────────
  R.post('/api/files', async (req, res, c) => {
    rateLimitOrThrow(`up:${c.user.id}`, 100, 600_000, 'Too many uploads. Try again in a few minutes.');
    const q = c.query;
    const at = q.has('at') ? Number(q.get('at')) : null;
    const meta = await files.saveUpload(c.user.id, req, {
      name: q.get('name') || 'file', mime: q.get('mime') || String(req.headers['content-type'] || ''), transcribe: q.get('transcribe') === '1',
      lang: (q.get('lang') || '').slice(0, 5), group: q.get('group') || '', at: Number.isFinite(at) ? at : null, label: q.get('label') || ''
    });
    json(res, 201, { file: files.publicMeta(meta) });
  });

  R.get('/api/files/:id', async (req, res, c) => {
    const meta = await files.getMeta(c.user.id, c.params.id);
    if (!meta) throw notFound('File not found');
    const inline = c.query.get('download') !== '1' && INLINE_OK.test(meta.mime) && !(meta.mime === 'image/svg+xml' && c.query.get('as') !== 'img');
    await sendFileRanged(req, res, files.filePath(c.user.id, meta.id), {
      size: meta.size, type: INLINE_OK.test(meta.mime) ? meta.mime : 'application/octet-stream', filename: meta.name, inline,
      headers: meta.mime === 'application/pdf' ? {} : { 'Content-Security-Policy': "default-src 'none'; sandbox" }
    });
  });
  R.get('/api/files/:id/text', async (req, res, c) => {
    const meta = await files.getMeta(c.user.id, c.params.id);
    if (!meta) throw notFound('File not found');
    const t = await files.readText(c.user.id, meta.id);
    json(res, 200, { text: t.slice(0, 200_000), truncated: t.length > 200_000 || !!meta.truncated, chars: t.length });
  });
  R.delete('/api/files/:id', async (req, res, c) => { if (chats.attachmentIds(c.user.id).has(c.params.id)) throw new HttpError(409,'in_use','This file is in use'); await files.removeFile(c.user.id, c.params.id); json(res, 200, { ok: true }); });

  // ───────────── project ─────────────
  const proj = (c, write = false) => {
    const meta = chats.getMeta(c.user.id, c.params.id);
    if (!meta || meta.deleting) throw notFound('Chat not found');
    if (write && runs.busy(c.user.id, meta.id)) throw new HttpError(409, 'busy', 'Wait until the assistant finishes writing');
    return { meta, p: getProject(c.user.id, meta.id) };
  };
  const syncMeta = (c, meta, p) => { const has = !p.empty; if (meta.project !== has) { meta.project = has; chats.saveIndex(c.user.id); } runs.emitChatUpdated(c.user.id, meta); };
  const fileInfo = (path, f) => ({ path, size: f.size, binary: !!f.b, lines: f.b ? 0 : countLines(f.c), lang: langOf(path) });

  R.get('/api/chats/:id/project', (req, res, c) => {
    const { p } = proj(c);
    json(res, 200, { ...p.summary(), entry: pickEntry(p) });
  });

  R.get('/api/chats/:id/project/file', async (req, res, c) => {
    const { p } = proj(c);
    const path = normPath(c.query.get('path') || '');
    if (!path) throw bad('bad_path', 'Invalid path');
    const branch=chats.chatDoc(c.user.id,c.params.id).data.branch || 'main';
    if (c.query.has('branch') && c.query.get('branch')!==branch)
      throw new HttpError(409,'project_changed','The active branch changed');
    const v = c.query.has('v') ? Number(c.query.get('v')) : p.version;
    const snap = v === p.version ? p.files : await p.snapshot(v);
    const f = snap?.[path];
    if (!f) throw notFound('File not found');
    if (c.query.get('raw') === '1' || c.query.get('download') === '1') {
      const buf = f.b ? Buffer.from(f.c, 'base64') : Buffer.from(f.c, 'utf8');
      const dl = c.query.get('download') === '1';
      return send(res, 200, buf, {
        'Content-Type': dl ? 'application/octet-stream' : mimeFor(path), 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; sandbox",
        'Content-Disposition': disposition(path.split('/').pop(), !dl)
      });
    }
    json(res, 200, { ...fileInfo(path, f), content: f.b ? null : f.c, version:v,branch });
  });

  R.put('/api/chats/:id/project/file', async (req, res, c) => {
    const b = await readJson(req, 3_000_000);
    const {meta,p}=proj(c,true);
    const branch=chats.chatDoc(c.user.id,meta.id).data.branch || 'main';
    if ((b.branch!=null && b.branch!==branch) || (b.version!=null && b.version!==p.version))
      throw new HttpError(409,'stale_file','The file or branch changed. Your draft was preserved.');
    if (typeof b.content !== 'string') throw bad('bad_content', 'Missing file content');
    try { await p.setFile(String(b.path || ''), b.content.replace(/\r\n/g, '\n')); } catch (e) { throw bad('bad_file', e.message); }
    syncMeta(c, meta, p);
    json(res, 200, { version: p.version, files: p.list() });
  });

  R.delete('/api/chats/:id/project/file', async (req, res, c) => {
    const { meta, p } = proj(c, true);
    const path = normPath(c.query.get('path') || '');
    if (!path) throw bad('bad_path', 'Invalid path');
    const r = await p.applyOps([{ type: 'delete', path, index: 0 }]);
    if (r.results[0]?.status === 'failed') throw notFound(r.results[0].info);
    syncMeta(c, meta, p);
    json(res, 200, { version: p.version, files: p.list() });
  });

  R.post('/api/chats/:id/project/move', async (req, res, c) => {
    const b = await readJson(req, 2_000);
    const { meta, p } = proj(c, true);
    const r = await p.applyOps([{ type: 'move', from: normPath(b.from || ''), to: normPath(b.to || ''), index: 0 }]);
    if (r.results[0]?.status === 'failed') throw bad('move_failed', r.results[0].info);
    syncMeta(c, meta, p);
    json(res, 200, { version: p.version, files: p.list() });
  });

  R.post('/api/chats/:id/project/restore', async (req, res, c) => {
    const input=await readJson(req,1000);
    const v = Number(input.version);
    const { meta, p } = proj(c, true);
    // An inline undo is allowed only for a contiguous batch by that reply,
    // in the same branch, at the exact revision the user saw.
    if (input.messageId !== undefined) {
      const d=chats.chatDoc(c.user.id,meta.id).data;
      const m=d.messages.find(x=>x.role==='assistant' && x.id===input.messageId);
      const h=p.d.history.filter(row=>row.v>v);
      if (input.branch!==(d.branch || 'main') || !m?.project?.changed || m.project.before!==v ||
          m.project.after!==p.version || input.expected!==p.version || !h.length ||
          h.length!==p.version-v || h.some(row=>row.msgId!==m.id))
        throw new HttpError(409,'project_changed','The project changed. Open History to compare versions.');
    }
    if (!Number.isInteger(v) || v < 0) throw bad('bad_version', 'Invalid version');
    try { await p.restore(v); } catch (e) {
      if (e.message==='Version not found') throw notFound(e.message);
      if (e.message.startsWith('Project changed')) throw new HttpError(409,'project_changed',e.message);
      throw e;
    }
    syncMeta(c, meta, p);
    json(res, 200, { ...p.summary(), entry: pickEntry(p) });
  });

  // changed files between two versions; with ?path= also the line-by-line diff of that file
  R.get('/api/chats/:id/project/diff', async (req, res, c) => {
    const { p } = proj(c);
    const to = c.query.has('to') ? Number(c.query.get('to')) : p.version;
    const from = c.query.has('from') ? Number(c.query.get('from')) : Math.max(0, to - 1);
    const [a, b] = [(await p.snapshot(from)) || {}, (await p.snapshot(to)) || {}];
    const path = c.query.get('path');
    if (path) {
      const x = a[path]; const y = b[path];
      if (!x && !y) throw notFound('File not found in these versions');
      if ((x && x.b) || (y && y.b)) return json(res, 200, { path, binary: true });
      const d = lineDiff(x ? x.c : '', y ? y.c : '', { maxCells: 800_000 });
      return json(res, 200, { path, ops: d.ops, added: d.added, removed: d.removed });
    }
    const out = [];
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (a[k] && b[k] && a[k].c === b[k].c) continue;
      const d = a[k]?.b || b[k]?.b ? { added: 0, removed: 0 } : lineDiff(a[k] ? a[k].c : '', b[k] ? b[k].c : '', { maxCells: 400_000 });
      out.push({ path: k, op: !a[k] ? 'create' : !b[k] ? 'delete' : 'update', added: d.added, removed: d.removed });
    }
    json(res, 200, { from, to, files: out.sort((m, n) => m.path.localeCompare(n.path)) });
  });

  R.get('/api/chats/:id/project.zip', (req, res, c) => {
    const { meta, p } = proj(c);
    if (p.empty) throw notFound('The project is empty');
    const name = topicName(meta.title,'project') + '.zip';
    send(res, 200, p.zipBuffer(), { 'Content-Type': 'application/zip', 'Content-Disposition': disposition(name), 'Cache-Control': 'no-store' });
  });

  R.post('/api/chats/:id/project/import', async (req, res, c) => {
    const b = await readJson(req, 1_000);
    const fm = await files.getMeta(c.user.id, String(b.fileId || ''));
    if (!fm || fm.kind !== 'archive') throw bad('bad_file', 'Attach a ZIP archive first');
    const buf=await files.readBuffer(c.user.id,fm.id);
    const {meta,p}=proj(c,true);
    let r;
    try { r = await p.importZip(buf,fm.name); } catch (e) { throw bad('bad_archive', `Could not read the archive: ${e.message}`); }
    syncMeta(c, meta, p);
    json(res, 200, { ...r, version: p.version, files: p.list(), entry: pickEntry(p) });
  });

  R.post('/api/chats/:id/preview-token', (req, res, c) => {
    const { p } = proj(c);
    const token = previewToken(c.user.id, c.params.id);
    json(res, 200, { token, url: `/preview/${token}/`, entry: pickEntry(p), version: p.version });
  });

  // The preview itself. No cookies: the signed token in the URL is the capability. Served with a CSP
  // sandbox so project code runs in an opaque origin and can never touch the app or its session.
  R.get('/preview/:token/:path*', (req, res, c) => servePreview(req, res, c.params.token, c.params.path), { auth: 'none' });
  R.get('/preview/:token', (req, res, c) => {
    if (!c.url.pathname.endsWith('/')) { res.writeHead(302, { Location: `${c.url.pathname}/${c.url.search}` }); return res.end(); }
    servePreview(req, res, c.params.token, '');
  }, { auth: 'none' });

  // ───────────── voice ─────────────
  R.get('/api/voices', async (req, res) => {
    const { available, voices } = await voice.listVoices();
    json(res, 200, { available, voices });
  });

  R.post('/api/tts', async (req, res, c) => {
    rateLimitOrThrow(`tts:${c.user.id}`, 90, 60_000, 'Too many speech requests');
    const b = await readJson(req, 20_000);
    const voiceId = b.voiceId ?? c.user.settings?.voiceId ?? null;
    if (voiceId && !/^[A-Za-z0-9_-]{4,80}$/.test(voiceId)) throw bad('bad_voice', 'Invalid voice');
    const r = await voice.synthesize({ text: String(b.text || ''), voiceId, speed: Number(b.speed) || c.user.settings?.voiceSpeed || 1 });
    send(res, 200, r.buffer, { 'Content-Type': r.mime, 'Cache-Control': 'private, max-age=86400', 'X-Cache': r.cached ? 'hit' : 'miss' });
  });

  R.post('/api/asr', async (req, res, c) => {
    rateLimitOrThrow(`asr:${c.user.id}`, 40, 60_000, 'Too many recognition requests');
    const buf = await readBody(req, 24 * 1024 * 1024);
    if (buf.length < 800) throw bad('too_short', 'The recording is too short');
    const { text, language } = await voice.transcribe(buf, { mime: String(req.headers['content-type'] || ''), lang: (c.query.get('lang') || '').slice(0, 5) });
    json(res, 200, { text, language });
  });

  // ───────────── health ─────────────
  R.get('/api/health', (req, res) => json(res, 200, { ok: true, name: 'cairn', version: APP_VERSION, time: new Date().toISOString(), uptime: Math.round(process.uptime()) }), { auth: 'none' });

  // detailed diagnostics: owner only (also available offline as `npm run doctor`)
  R.get('/api/health/full', async (req, res, c) => {
    if (c.user.role !== 'owner') throw forbidden('Owner only');
    json(res, 200, {
      ok: true, version: APP_VERSION, node: process.version, uptime: Math.round(process.uptime()), memoryMb: Math.round(process.memoryUsage().rss / 1048576),
      data: { usedMb: Math.round((await dataBytes()) / 1048576), maxMb: Math.round(cfg.maxDataBytes / 1048576) },
      mail: { configured: mailConfigured(), transport: cfg.mail.transport }, tts: voice.ttsAvailable(), asr: voice.asrAvailable(), search: searchBackends().map(([n]) => n),
      tools: files.tools, providers: Object.fromEntries(Object.entries(providers).map(([k, v]) => [k, { label: v.label, keys: providerKeys(k).length }])),
      models: limits.models.map(m => ({ id: m.id, engines: engineStatus(m) })),
      billing: { enabled: billing.enabled(), bot: billing.enabled() ? cfg.telegram.username : null, adminSet: Boolean(cfg.telegram.adminId), ...(billing.enabled() ? billing.stats() : {}) }
    });
  });
}
