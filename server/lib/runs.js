// Background generation runs. A run keeps going on the server when the browser tab is closed or the
// phone sleeps; any number of listeners can attach (and re-attach) over Server-Sent Events, the project
// changes are applied atomically, the reply is stored in the chat, and the user is notified when they
// are away. This file also holds the chat-level actions that start runs (send / edit / regenerate / continue).
import { cfg, brand } from '../config.js';
import { rid } from './store.js';
import { HttpError, bad, notFound } from './http.js';
import * as limits from './limits.js';
import * as billing from './billing.js';
import * as chats from './chats.js';
import * as files from './files.js';
import * as push from './push.js';
import * as auth from './auth.js';
import { planTurn, queryFrom } from './plan.js';
import { route, complete, LlmError, anyEngineConfigured } from './llm.js';
import { webSearch, readPage, formatSources, domainOf } from './search.js';
import { getProject } from './project.js';
import { parseReply, joinText } from '../../web/js/shared/protocol.js';
import { prepare, makeBuilder, markersToPlain } from './context.js';
import { estimateTokens, clip } from './text.js';

const runs = new Map();            // runId -> run
const byChat = new Map();          // "uid/chatId" -> runId
const userSubs = new Map();        // uid -> Set<res>   (sidebar / quota / run-state stream)
const presence = new Map();        // uid -> { at, visible, chatId }
const ckey = (uid, chatId) => `${uid}/${chatId}`;
const MAX_TEXT = 120_000;

// ───────────── server-sent events ─────────────
function sse(res, event, data, id) {
  try { res.write(`${id != null ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch { /* closed */ }
}
function sseOpen(req, res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 1500\n\n');
  req.socket.setKeepAlive?.(true);
  req.socket.setNoDelay?.(true);
}
setInterval(() => {
  const ping = (res) => { try { res.write(': ping\n\n'); } catch { /* closed */ } };
  for (const set of userSubs.values()) for (const r of set) ping(r);
  for (const run of runs.values()) for (const r of run.subs) ping(r);
}, 15_000).unref();

export function emitUser(uid, event, data) { const set = userSubs.get(uid); if (set) for (const r of set) sse(r, event, data); }
const emitChat = (uid, meta) => emitUser(uid, 'chat', chats.publicChat(meta));
export const emitChatDeleted = (uid, id) => emitUser(uid, 'chat-deleted', { id });
export const emitChatUpdated = (uid, meta) => emitChat(uid, meta);
const emitQuota = (uid, modelId) => emitUser(uid, 'quota', limits.status(uid, modelId));

export function userStream(req, res, uid) {
  sseOpen(req, res);
  const set = userSubs.get(uid) || new Set();
  userSubs.set(uid, set);
  set.add(res);
  sse(res, 'hello', { running: [...runs.values()].filter(r => r.uid === uid && !r.finished).map(r => ({ chatId: r.chatId, runId: r.id })), quota: limits.allStatus(uid) });
  req.on('close', () => { set.delete(res); if (!set.size) userSubs.delete(uid); });
}

// ───────────── presence (decides whether to send a notification) ─────────────
export function setPresence(uid, { visible = true, chatId = null } = {}) { presence.set(uid, { at: Date.now(), visible: !!visible, chatId }); }
const isAway = (uid) => { const p = presence.get(uid); return !p || !p.visible || Date.now() - p.at > 45_000; };
const isWatching = (uid, chatId) => { const p = presence.get(uid); return !!p && p.visible && Date.now() - p.at <= 45_000 && p.chatId === chatId; };

// ───────────── run object ─────────────
export const getRun = (id) => runs.get(id) || null;
export const activeRunId = (uid, chatId) => byChat.get(ckey(uid, chatId)) || null;

function newRun(uid, chatId, msgId, mode, o, charged) {
  const run = {
    id: rid(9), uid, chatId, msgId, mode, o, charged, startedAt: Date.now(), status: 'running', seq: 0, phase: 'queued',
    base: '', raw: '', reasoning: '', reasonStart: 0, reasoningMs: 0, sources: [], route: null, plan: null, query: '',
    subs: new Set(), ctrl: new AbortController(), pend: { text: '', reasoning: '' }, timer: null,
    finished: false, gotOutput: false, final: null, doc: null, meta: null, assistant: null, project: null, projectBefore: 0, display: ''
  };
  runs.set(run.id, run);
  byChat.set(ckey(uid, chatId), run.id);
  return run;
}

function emit(run, type, data) { run.seq++; for (const res of run.subs) sse(res, type, data, run.seq); }
function setPhase(run, phase, detail) { if (run.phase === phase && detail === undefined) return; run.phase = phase; emit(run, 'phase', { phase, detail }); }
function queue(run, kind, d) { run.pend[kind] += d; if (!run.timer) run.timer = setTimeout(() => flush(run), 40); }
function flush(run) {
  if (run.timer) { clearTimeout(run.timer); run.timer = null; }
  for (const k of ['reasoning', 'text']) if (run.pend[k]) { emit(run, k, { d: run.pend[k] }); run.pend[k] = ''; }
}
const snapshot = (run) => ({
  seq: run.seq, runId: run.id, chatId: run.chatId, msgId: run.msgId, status: run.status, phase: run.phase, base: run.base, raw: run.raw,
  reasoning: run.reasoning, reasoningMs: run.reasoningMs || (run.reasonStart ? Date.now() - run.reasonStart : 0), sources: run.sources, query: run.query,
  route: run.route, effort: run.plan?.effort || run.o.effort, search: run.plan?.search ? { mode: run.plan.search.mode, reason: run.plan.search.reason } : null,
  projectMode: !!run.plan?.projectMode, startedAt: run.startedAt, model: run.o.modelId
});

export function subscribeRun(req, res, run) {
  sseOpen(req, res);
  flush(run);
  sse(res, 'snapshot', snapshot(run), run.seq);
  if (run.finished) { sse(res, 'done', run.final, run.seq); res.end(); return; }
  run.subs.add(res);
  req.on('close', () => run.subs.delete(res));
}

// ───────────── small helpers ─────────────
function fallbackTitle(text, atts) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (t) return t.length > 48 ? `${t.slice(0, 46).trim()}…` : t;
  return atts?.[0]?.name?.slice(0, 48) || 'New chat';
}
function cheapModel() { return limits.models.find(anyEngineConfigured) || limits.models[0]; }
function parseOpts(user, meta, body) {
  const modelId = limits.resolveModelId(body.model || meta.model || user.settings?.model);
  const model = limits.modelById(modelId);
  billing.assertModelAccess(user, modelId);        // Topaz and Sapphire need a paid plan (a no-op while the bot is not set up)
  let effort = body.effort || meta.effort || user.settings?.effort || 'auto';
  if (!model.efforts.includes(effort)) effort = 'auto';
  return {
    modelId, model, effort, voice: !!body.voice,
    tz: typeof body.tz === 'string' && body.tz.length < 64 ? body.tz : 'UTC',
    autoSearch: typeof body.autoSearch === 'boolean' ? body.autoSearch : user.settings?.autoSearch !== false
  };
}
function ensureIdle(uid, chatId) { if (byChat.has(ckey(uid, chatId))) throw new HttpError(409, 'busy', 'This chat is still working on the previous message'); }
async function loadMetas(uid, ids) {
  const out = [];
  // A single video may contain twelve frames, an audio track and the original.
  if (ids.length > 60) throw bad('too_many_parts', 'Too many attachment parts. Send fewer files at once.');
  for (const id of ids) {
    const m = await files.getMeta(uid, id);
    if (!m) throw bad('bad_attachment', 'An attached file is no longer available. Attach it again.');
    out.push(m);
  }
  if (new Set(out.map(m => m.group && ['image', 'video', 'audio'].includes(m.kind) ? `group:${m.group}` : m.id)).size > 20)
    throw bad('too_many_parts', 'Too many files. Send fewer files at once.');
  return out;
}
const cleanText = (t) => (typeof t === 'string' ? t.replace(/\r\n/g, '\n') : '');

/** Dropping messages that changed the project rolls the project back to what it was before them. */
async function rollback(uid, chatId, dropped) {
  const first = dropped.find(m => m.project?.changed);
  if (!first) return;
  const p = getProject(uid, chatId);
  const before = first.project.before;
  if (Number.isInteger(before) && p.version > before) await p.restore(before, null);
}

// ───────────── actions that start runs ─────────────
function startFresh(user, meta, doc, userMsg, o, mode, charged = true) {
  const assistant = { id: rid(6), role: 'assistant', at: Date.now(), text: '', status: 'running', model: o.modelId, effort: o.effort };
  doc.data.messages.push(assistant);
  const run = newRun(user.id, meta.id, assistant.id, mode, o, charged);
  Object.assign(meta, { updatedAt: Date.now(), model: o.modelId, effort: o.effort, running: run.id, count: doc.data.messages.length, unread: false });
  if (!meta.title) meta.title = fallbackTitle(userMsg.text, userMsg.attachments);
  chats.saveIndex(user.id);
  doc.save();
  emitChat(user.id, meta);
  emitUser(user.id, 'run', { chatId: meta.id, runId: run.id, status: 'started' });
  if (charged) emitQuota(user.id, o.modelId);
  setImmediate(() => execute(run).catch(e => console.error('[run] crashed', e)));
  return { userMessage: userMsg, assistant, runId: run.id, quota: limits.status(user.id, o.modelId), chat: chats.publicChat(meta) };
}

export async function send(user, chatId, body = {}) {
  const meta = chats.getMeta(user.id, chatId);
  if (!meta) throw notFound('Chat not found');
  ensureIdle(user.id, chatId);
  const text = cleanText(body.text);
  if (text.length > MAX_TEXT) throw new HttpError(413, 'too_large', 'The message is too long');
  const ids = Array.isArray(body.attachments) ? body.attachments.filter(x => typeof x === 'string') : [];
  if (!text.trim() && !ids.length) throw bad('empty', 'Write a message or attach a file');
  const metas = await loadMetas(user.id, ids);
  const o = parseOpts(user, meta, body);
  limits.reserve(user.id, o.modelId);
  const doc = chats.chatDoc(user.id, chatId);
  const userMsg = { id: rid(6), role: 'user', at: Date.now(), text, attachments: metas.map(files.publicMeta) };
  if (o.voice) userMsg.voice = true;
  doc.data.messages.push(userMsg);
  return startFresh(user, meta, doc, userMsg, o, 'send');
}

export async function edit(user, chatId, msgId, body = {}) {
  const meta = chats.getMeta(user.id, chatId);
  if (!meta) throw notFound('Chat not found');
  ensureIdle(user.id, chatId);
  const doc = chats.chatDoc(user.id, chatId);
  const i = doc.data.messages.findIndex(m => m.id === msgId && m.role === 'user');
  if (i < 0) throw notFound('Message not found');
  const text = cleanText(body.text);
  if (text.length > MAX_TEXT) throw new HttpError(413, 'too_large', 'The message is too long');
  const keep = doc.data.messages[i].attachments || [];
  const metas = Array.isArray(body.attachments) ? await loadMetas(user.id, body.attachments.filter(x => typeof x === 'string')) : null;
  const atts = metas ? metas.map(files.publicMeta) : keep;
  if (!text.trim() && !atts.length) throw bad('empty', 'Write a message or attach a file');
  const o = parseOpts(user, meta, body);
  limits.reserve(user.id, o.modelId);
  try {
    const dropped = doc.data.messages.splice(i + 1);
    await rollback(user.id, chatId, dropped);
  } catch (e) { limits.refund(user.id, o.modelId); throw e; }
  const um = doc.data.messages[i];
  Object.assign(um, { text, attachments: atts, edited: true, editedAt: Date.now() });
  if (doc.data.summaryUpTo > i) { doc.data.summary = ''; doc.data.summaryUpTo = 0; }
  return startFresh(user, meta, doc, um, o, 'edit');
}

export async function regenerate(user, chatId, body = {}) {
  const meta = chats.getMeta(user.id, chatId);
  if (!meta) throw notFound('Chat not found');
  ensureIdle(user.id, chatId);
  const doc = chats.chatDoc(user.id, chatId);
  const msgs = doc.data.messages;
  const last = msgs[msgs.length - 1];
  const prev = msgs[msgs.length - 2];
  if (!last || last.role !== 'assistant' || last.status === 'running' || !prev || prev.role !== 'user') throw bad('nothing_to_regenerate', 'There is no reply to regenerate');
  const o = parseOpts(user, meta, body);
  limits.reserve(user.id, o.modelId);
  try { const dropped = msgs.splice(msgs.length - 1); await rollback(user.id, chatId, dropped); } catch (e) { limits.refund(user.id, o.modelId); throw e; }
  if (doc.data.summaryUpTo > msgs.length - 1) { doc.data.summary = ''; doc.data.summaryUpTo = 0; }
  return startFresh(user, meta, doc, prev, o, 'regenerate');
}

export async function continueReply(user, chatId) {
  const meta = chats.getMeta(user.id, chatId);
  if (!meta) throw notFound('Chat not found');
  ensureIdle(user.id, chatId);
  const doc = chats.chatDoc(user.id, chatId);
  const msgs = doc.data.messages;
  const last = msgs[msgs.length - 1];
  const prev = msgs[msgs.length - 2];
  if (!last || last.role !== 'assistant' || last.status === 'running' || !prev || prev.role !== 'user') throw bad('nothing_to_continue', 'There is nothing to continue');
  const o = parseOpts(user, meta, { model: last.model, effort: last.effort });
  Object.assign(last, { status: 'running', error: null });
  const run = newRun(user.id, chatId, last.id, 'continue', o, false);
  run.base = last.text || '';
  Object.assign(meta, { running: run.id, updatedAt: Date.now(), unread: false });
  chats.saveIndex(user.id);
  doc.save();
  emitChat(user.id, meta);
  emitUser(user.id, 'run', { chatId, runId: run.id, status: 'started' });
  setImmediate(() => execute(run).catch(e => console.error('[run] crashed', e)));
  return { assistant: last, runId: run.id, chat: chats.publicChat(meta) };
}

/** Stop whatever is running in a chat and wait (briefly) until it has wound down; used before deleting it. */
export async function abortChat(uid, chatId) {
  const id = byChat.get(ckey(uid, chatId));
  const run = id && runs.get(id);
  if (!run) return;
  run.ctrl.abort();
  const t0 = Date.now();
  while (!run.finished && Date.now() - t0 < 6000) await new Promise(r => setTimeout(r, 60));
}

export function stop(user, runId) {
  const run = runs.get(runId);
  if (!run || run.uid !== user.id) throw notFound('Run not found');
  if (!run.finished) run.ctrl.abort();
  return { ok: true };
}

// ───────────── web search for a message ─────────────
const sig = (run, ms) => AbortSignal.any([run.ctrl.signal, AbortSignal.timeout(ms)]);

async function searchQuery(run, text, history) {
  if (!history.length && text.length <= 240) return queryFrom(text) || text.slice(0, 200);
  try {
    const recent = history.slice(-4).map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${clip(markersToPlain(m.text || ''), 300)}`).join('\n');
    const q = await complete({
      model: cheapModel(), maxTokens: 40, temperature: 0, signal: sig(run, 7000),
      system: 'Turn the user\'s latest message into one standalone web search query (max 12 words), using the conversation for context. Output only the query, in the language best suited for searching.',
      user: `${recent}\nUser: ${clip(text, 800)}`
    });
    const c = q.split('\n')[0].replace(/^["'`]+|["'`]+$/g, '').trim();
    if (c.length >= 3) return c.slice(0, 200);
  } catch { /* fall through */ }
  return queryFrom(text) || text.slice(0, 200);
}

async function needsSearch(run, text) {
  try {
    const out = await complete({
      model: cheapModel(), maxTokens: 20, temperature: 0, signal: sig(run, 6000),
      system: 'Decide whether answering the message needs fresh or verifiable facts from the web (news, prices, versions, people in office, recent events, documentation that may have changed). Answer with exactly YES or NO.',
      user: clip(text, 800)
    });
    return /^\s*yes/i.test(out);
  } catch { return false; }
}

async function doSearch(run, plan, text, history) {
  const s = plan.search;
  if (s.mode === 'off') return null;
  if (s.mode === 'maybe' && !(await needsSearch(run, text))) return null;
  setPhase(run, 'searching');
  const items = [];
  const seen = new Set();
  const add = (it) => { if (it.url && !seen.has(it.url)) { seen.add(it.url); items.push(it); } };
  if (s.urls.length) {
    setPhase(run, 'reading');
    const pages = await Promise.allSettled(s.urls.slice(0, 3).map(u => readPage(u, { maxChars: 7000 })));
    pages.forEach((p, i) => { if (p.status === 'fulfilled') add({ title: p.value.title, url: p.value.url, text: p.value.text }); else add({ title: s.urls[i], url: s.urls[i], text: `(could not be opened: ${p.reason?.message || 'error'})`, failed: true }); });
  }
  if (s.mode === 'yes' || s.mode === 'maybe') {
    run.query = await searchQuery(run, text, history);
    emit(run, 'status', { phase: 'searching', query: run.query });
    try {
      const r = await Promise.race([webSearch(run.query, { max: 6 }), new Promise((_, rej) => setTimeout(() => rej(new Error('search timed out')), 18_000))]);
      setPhase(run, 'reading');
      const top = r.results.slice(0, 3);
      const pages = await Promise.allSettled(top.map(x => Promise.race([readPage(x.url, { maxChars: 4200 }), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 9000))])));
      r.results.forEach((x, i) => {
        const p = i < 3 ? pages[i] : null;
        add({ title: x.title, url: x.url, snippet: x.snippet, text: p?.status === 'fulfilled' && p.value.text.length > 300 ? p.value.text : x.snippet });
      });
    } catch (e) { run.searchError = e.message; }
  }
  if (!items.length) {
    return /^(explicit|fresh)$/.test(s.reason) ? { block: '<web_results>\n(The web search failed or returned nothing. Answer from your own knowledge and say plainly that you could not check current sources.)\n</web_results>', sources: [] } : null;
  }
  items.forEach((it, i) => { it.n = i + 1; });
  const sources = items.map(i => ({ n: i.n, title: (i.title || domainOf(i.url)).slice(0, 140), url: i.url, domain: domainOf(i.url) }));
  return { block: formatSources(items), sources };
}

// ───────────── prompts for follow-up passes ─────────────
const CONTINUE_PROMPT = 'Your previous reply was cut off. Continue exactly where it stopped, without repeating anything or starting over. Files marked created, updated or edited were saved already. If a file was cut off, send that file again in full (or only the missing parts as <cairn_edit>).';
const repairPrompt = (fails) => `Some of your file operations could not be applied:\n${fails.map(f => `- ${f.path}: ${f.info}`).join('\n')}\nThe <project> block shows the current state of every file. Send only the corrected operations (use <cairn_edit> with SEARCH text copied exactly from the current file, or the complete file with <cairn_file>). Do not repeat operations that succeeded. Answer with one short sentence and the corrected operations.`;

// ───────────── executing a run ─────────────
async function execute(run) {
  const { uid, chatId } = run;
  try {
    const user = auth.getUser(uid);
    if (!user) throw new Error('account no longer exists');
    const doc = chats.chatDoc(uid, chatId);
    const meta = chats.getMeta(uid, chatId);
    if (!meta) throw new Error('chat no longer exists');
    const msgs = doc.data.messages;
    const ai = msgs.findIndex(m => m.id === run.msgId);
    const assistant = msgs[ai];
    const userMsg = msgs[ai - 1];
    const history = msgs.slice(0, Math.max(0, ai - 1));
    const model = limits.modelById(run.o.modelId);
    const project = getProject(uid, chatId);
    Object.assign(run, { doc, meta, assistant, project, projectBefore: project.version, prevProject: run.mode === 'continue' ? assistant.project : null, display: run.base });

    const metas = [];
    for (const a of userMsg.attachments || []) { const m = await files.getMeta(uid, a.id); if (m) metas.push(m); }
    const plan = planTurn({ text: userMsg.text, model, effort: run.o.effort, hasProject: !project.empty, attachKinds: metas.map(m => m.kind), historyLen: history.length, autoSearch: run.o.autoSearch });
    const previous = history.findLast(m => m.role === 'user');
    const followUp = !metas.length && (userMsg.text.length < 300 || /image|screenshot|frame|picture|photo|video|картин|скрин|фото|кадр|видео|изображени/i.test(userMsg.text));
    plan.needsVision = [...metas, ...(followUp ? previous?.attachments || [] : [])].some(m => (m.kind === 'image' && !/svg/.test(m.mime)) || (Array.isArray(m.pages) ? m.pages.length : m.pages) > 0);
    if (run.o.voice) {
      plan.projectMode = false; plan.expectLong = false; plan.maxTokens = Math.min(plan.maxTokens, 900);
      if ((plan.effort === 'high' || plan.effort === 'max') && model.efforts.includes('medium')) plan.effort = 'medium';
    }
    if (run.mode === 'continue') { plan.search = { mode: 'off', reason: 'continue', urls: [] }; plan.expectLong = true; plan.projectMode = plan.projectMode || !project.empty; }
    run.plan = plan;
    Object.assign(assistant, { effort: plan.effort, search: { mode: plan.search.mode, reason: plan.search.reason } });
    emit(run, 'plan', { effort: plan.effort, search: plan.search.mode, projectMode: plan.projectMode });
    if (run.ctrl.signal.aborted) throw new LlmError('aborted', { kind: 'aborted' });

    let searchBlock = '';
    const found = await doSearch(run, plan, userMsg.text, history).catch(() => null);
    if (found) { searchBlock = found.block; run.sources = found.sources; if (found.sources.length) emit(run, 'sources', { items: found.sources, query: run.query }); }
    if (run.ctrl.signal.aborted) throw new LlmError('aborted', { kind: 'aborted' });

    setPhase(run, 'preparing');
    const prep = await prepare({ uid, current: metas, history, followUp });
    const base = { user, model, plan, tz: run.o.tz, history, text: userMsg.text, prep, project, searchBlock, summary: doc.data.summary, voice: run.o.voice };
    let extraTurns = run.mode === 'continue'
      ? [{ role: 'assistant', content: markersToPlain(assistant.text || '') || '(empty)' }, { role: 'user', content: CONTINUE_PROMPT }]
      : [];

    const hooks = {
      onRoute: (r) => { run.route = { provider: r.provider, model: r.model, label: r.label }; emit(run, 'route', run.route); setPhase(run, 'thinking'); },
      onReasoning: (d) => { run.gotOutput = true; if (!run.reasonStart) run.reasonStart = Date.now(); run.reasoning += d; queue(run, 'reasoning', d); setPhase(run, 'reasoning'); },
      onText: (d) => { run.gotOutput = true; if (run.reasonStart && !run.reasoningMs) run.reasoningMs = Date.now() - run.reasonStart; run.raw += d; queue(run, 'text', d); setPhase(run, 'writing'); }
    };

    let result = null;
    for (let pass = 0; pass < 3; pass++) {
      run.raw = '';
      if (pass > 0) emit(run, 'pass', { base: run.base });
      if (run.reasoning && pass > 0) { run.reasoning += '\n\n'; }
      result = await route({ model, plan, build: makeBuilder({ ...base, extraTurns }), signal: run.ctrl.signal, hooks, patience: 25_000 });
      flush(run);
      const parsed = parseReply(result.text, { allowFences: plan.projectMode });
      let results = null;
      if (parsed.ops.length) { setPhase(run, 'applying'); results = (await project.applyOps(parsed.ops, { msgId: assistant.id })).results; }
      const shown = parseReply(result.text, { allowFences: plan.projectMode, results }).display;
      run.display = joinText(run.display, shown);
      run.raw = '';
      const fails = results ? parsed.ops.map(op => ({ path: op.path || op.from || '?', ...(results[op.index] || {}) })).filter(r => r.status === 'failed' && !/cut off/.test(r.info || '')) : [];
      if (fails.length && pass < 2 && result.finish !== 'length' && !run.ctrl.signal.aborted) {
        extraTurns = [{ role: 'assistant', content: markersToPlain(run.display) }, { role: 'user', content: repairPrompt(fails) }];
        run.base = run.display;
        setPhase(run, 'repairing');
        continue;
      }
      break;
    }
    const truncated = result.finish === 'length' || /⟦cairn\|failed\|[^|]*\|cut off⟧/.test(run.display);
    Object.assign(assistant, {
      text: run.display, status: 'done', error: null, truncated, finish: result.finish, route: result.route, usage: result.usage || null,
      reasoning: run.reasoning, reasoningMs: run.reasoningMs, sources: run.sources, ms: Date.now() - run.startedAt
    });
    finishRun(run);
  } catch (e) {
    await failRun(run, e);
  }
}

function projectInfo(run) {
  const p = run.project;
  if (!p) return undefined;
  const added = p.version - run.projectBefore;
  const prev = run.prevProject;
  const own = added > 0 ? p.d.history.slice(-added).flatMap(h => h.changes || []) : [];
  const changes = [...(prev?.changes || []), ...own];
  return { before: prev?.before ?? run.projectBefore, after: p.version, changed: !!(prev?.changed) || added > 0, changes };
}

const MSG = {
  en: { ready: 'Your reply is ready', failed: 'The reply could not be completed', stopped: 'Stopped' },
  ru: { ready: 'Ответ готов', failed: 'Не удалось завершить ответ', stopped: 'Остановлено' }
};

const exhaustedLogged = new Map();
/** One readable line (at most one a minute per model) saying why every engine said no: the answer to "why is it busy?" is then in the log. */
function logExhausted(model, details) {
  const t = Date.now();
  if (t - (exhaustedLogged.get(model.id) || 0) < 60_000) return;
  exhaustedLogged.set(model.id, t);
  const why = details.filter(d => d.kind !== 'nokey').map(d => `${d.provider}${d.model ? `/${d.model}` : ''}: ${d.kind}${d.kind === 'cooling' || String(d.kind).startsWith('soft') ? '' : ` (${String(d.message).slice(0, 90)})`}`).join('; ');
  console.warn(`[run] no engine could answer with ${model.id}: ${why || 'no engine has an API key'}`);
}

function describeError(e, run) {
  const model = limits.modelById(run.o.modelId);
  if (e instanceof LlmError && e.kind === 'exhausted') {
    const details = (e.details || []).slice(0, 12).map(d => ({ provider: d.provider, model: d.model, kind: d.kind, message: String(d.message || '').slice(0, 160) }));
    logExhausted(model, details);
    if (!anyEngineConfigured(model)) return { code: 'not_configured', message: 'No API key is configured for this model yet. Add the provider keys to the .env file (see docs/PROVIDERS.md) and restart the server.', details };
    return { code: 'engines_busy', message: 'All providers for this model are busy or over their free limits right now. Try again in a minute or choose another model.', retryAfter: e.retryAfter || 0, details };
  }
  if (e instanceof LlmError) return { code: e.partial ? 'interrupted' : 'provider_error', message: e.partial ? 'The connection to the model was interrupted before the reply was finished.' : e.message };
  return { code: 'internal', message: e.message || 'Unexpected error' };
}

async function failRun(run, e) {
  const aborted = e instanceof LlmError && e.kind === 'aborted';
  if (!aborted && !(e instanceof LlmError)) console.error('[run] failed', e);
  const a = run.assistant || run.doc?.data.messages.find(m => m.id === run.msgId);
  if (!a) { run.finished = true; byChat.delete(ckey(run.uid, run.chatId)); runs.delete(run.id); return; }
  flush(run);
  let display = run.display || run.base || '';
  if (run.raw && run.plan) {          // keep what was already written; complete file blocks are applied
    try {
      const parsed = parseReply(run.raw, { allowFences: run.plan.projectMode });
      let results = null;
      if (parsed.ops.length && run.project) results = (await run.project.applyOps(parsed.ops, { msgId: a.id })).results;
      display = joinText(display, parseReply(run.raw, { allowFences: run.plan.projectMode, results }).display);
    } catch { /* ignore */ }
  }
  const err = aborted ? null : describeError(e, run);
  Object.assign(a, {
    text: display, status: aborted ? 'stopped' : 'error', error: err, reasoning: run.reasoning, reasoningMs: run.reasoningMs || (run.reasonStart ? Date.now() - run.reasonStart : 0),
    sources: run.sources, truncated: !!display && (aborted || err?.code === 'interrupted'), ms: Date.now() - run.startedAt
  });
  if (run.charged && !run.gotOutput) { limits.refund(run.uid, run.o.modelId); emitQuota(run.uid, run.o.modelId); a.refunded = true; }
  finishRun(run);
}

function finishRun(run) {
  const { uid, chatId, doc, meta, assistant: a } = run;
  flush(run);
  a.project = projectInfo(run);
  run.status = a.status;
  run.finished = true;
  const watching = isWatching(uid, chatId);
  Object.assign(meta, { running: null, count: doc.data.messages.length, updatedAt: Date.now(), project: run.project ? !run.project.empty : meta.project, unread: !watching });
  chats.saveIndex(uid);
  doc.save(0);
  run.final = { message: a, chat: chats.publicChat(meta), quota: limits.status(uid, run.o.modelId) };
  emit(run, 'done', run.final);
  for (const res of run.subs) { try { res.end(); } catch { /* closed */ } }
  run.subs.clear();
  byChat.delete(ckey(uid, chatId));
  emitChat(uid, meta);
  emitUser(uid, 'run', { chatId, runId: run.id, status: 'finished', ok: a.status === 'done' });
  emitQuota(uid, run.o.modelId);
  if (isAway(uid)) notifyDone(run);
  setTimeout(() => runs.delete(run.id), 90_000).unref();
  if (a.status === 'done') afterRun(run).catch(() => {});
}

function plainPreview(t) {
  return clip(markersToPlain(t || '').replace(/\[(created|updated|edited|deleted|moved|FAILED|unchanged)[^\]]*\]/g, ' ').replace(/```[\s\S]*?```/g, ' ').replace(/[*_#>`~|]+/g, ' ').replace(/\s+/g, ' ').trim(), 140).split('\n')[0];
}
function notifyDone(run) {
  const user = auth.getUser(run.uid);
  if (!user) return;
  const lang = user.settings?.lang === 'ru' ? 'ru' : 'en';
  const a = run.assistant;
  const ok = a.status === 'done';
  const title = run.meta.title || brand.assistant;
  const body = ok ? plainPreview(a.text) || MSG[lang].ready : a.status === 'stopped' ? MSG[lang].stopped : MSG[lang].failed;
  if (user.settings?.notifyPush !== false && push.hasSubscription(run.uid)) {
    push.sendPush(run.uid, { title, body, url: `/c/${run.chatId}`, tag: `chat-${run.chatId}`, ok, silent: user.settings?.notifySound === false }).catch(() => {});
  }
  if (user.role === 'owner') push.termuxNotify(title, body, `${cfg.publicUrl}/c/${run.chatId}`);
}

// ───────────── after a reply: title and rolling summary ─────────────
function cleanTitle(t) {
  const first = String(t || '').split('\n').find(l => l.trim()) || '';
  return first.replace(/^(title|название)\s*[:：]\s*/i, '').replace(/[*_#`"“”«»]+/g, '').replace(/[.!?。]+$/, '').trim().slice(0, 60);
}
async function afterRun(run) {
  const { uid, chatId, meta, doc } = run;
  if (meta.auto && !meta.titled) {
    meta.titled = true;
    const u = doc.data.messages.find(m => m.role === 'user');
    try {
      const t = cleanTitle(await complete({
        model: cheapModel(), maxTokens: 28, temperature: 0.3, signal: AbortSignal.timeout(15_000),
        system: 'Write a short title (2 to 6 words) for this conversation, in the same language as the user\'s message. No quotes, no trailing punctuation. Output only the title.',
        user: `User: ${clip(u?.text || '', 500)}\nAssistant: ${clip(markersToPlain(run.assistant.text || ''), 400)}`
      }));
      if (t.length >= 2 && chats.getMeta(uid, chatId)) { meta.title = t; chats.saveIndex(uid); emitChat(uid, meta); }
    } catch { /* keep the fallback title */ }
  }
  await maybeSummarize(uid, chatId, run).catch(() => {});
}

async function maybeSummarize(uid, chatId, run) {
  const doc = chats.chatDoc(uid, chatId);
  const msgs = doc.data.messages;
  const keep = 6;
  const upTo = msgs.length - keep;
  if (upTo <= (doc.data.summaryUpTo || 0) + 3) return;
  const slice = msgs.slice(doc.data.summaryUpTo || 0, upTo).filter(m => m.text);
  const body = slice.map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${clip(markersToPlain(m.text), 1800)}`).join('\n\n');
  if (estimateTokens(body) < 3500) return;
  const out = await complete({
    model: cheapModel(), maxTokens: 700, temperature: 0.1, signal: AbortSignal.timeout(40_000),
    system: 'You maintain a compact memory of a long conversation. Merge the previous summary with the new messages into one updated summary (max 350 words). Keep: the user\'s goals, constraints and preferences, names, decisions made, facts given, the structure of any project or code (file names, key functions), unresolved questions. Drop pleasantries and repetition. Write in the conversation\'s language. Output only the summary.',
    user: `${doc.data.summary ? `Previous summary:\n${doc.data.summary}\n\n` : ''}New messages:\n${body}`
  });
  if (out && out.length > 40) { doc.data.summary = out; doc.data.summaryUpTo = upTo; doc.save(); }
  void run;
}

// ───────────── lifecycle ─────────────
export function recover() {
  return chats.recoverInterrupted((uid, chatId, msg) => { if (msg.model && limits.modelById(msg.model)) limits.refund(uid, msg.model); });
}
export async function shutdown(waitMs = 4000) {
  for (const run of runs.values()) if (!run.finished) run.ctrl.abort();
  const t0 = Date.now();
  while ([...runs.values()].some(r => !r.finished) && Date.now() - t0 < waitMs) await new Promise(r => setTimeout(r, 100));
}
