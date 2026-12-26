// Chat storage: one index per user (the sidebar list) + one document per chat (its messages),
// plus the table of share links. Everything lives under data/chats/<userId>/.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { cfg } from '../config.js';
import { openDoc, DocCache, rid } from './store.js';

const metaDocs = new Map();                         // uid -> Doc { chats: { id: meta } }
const chatDocs = new DocCache(60);
let shares;
const sharesDoc = () => shares ??= openDoc(path.join(cfg.dataDir, 'shares.json'), { t: {} });

const dir = (uid) => path.join(cfg.dataDir, 'chats', uid);
const chatFile = (uid, id) => path.join(dir(uid), `${id}.json`);
const index = (uid) => {
  let d = metaDocs.get(uid);
  if (!d) { d = openDoc(path.join(dir(uid), 'index.json'), { chats: {} }); metaDocs.set(uid, d); }
  return d;
};
export const validId = (id) => /^[A-Za-z0-9_-]{6,24}$/.test(String(id));

/** The shape the browser sees in the sidebar. */
export const publicChat = (m) => ({
  id: m.id, title: m.title, createdAt: m.createdAt, updatedAt: m.updatedAt, pinned: !!m.pinned, model: m.model, effort: m.effort,
  workspace:m.workspace || "", temporary:!!m.temporary, expires:m.expires, project: !!m.project, running: !!m.running, unread: !!m.unread, shared: !!m.share, count: m.count || 0
});

export function listChats(uid) {
  return Object.values(index(uid).data.chats).sort((a, b) => {
    if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
    if (a.pinned) return (b.pinnedAt || 0) - (a.pinnedAt || 0);
    return b.updatedAt - a.updatedAt;
  });
}
export const getMeta = (uid, id) => (validId(id) && Object.hasOwn(index(uid).data.chats,id) ? index(uid).data.chats[id] : null);

export function createChat(uid, { title = '', model = null, effort = null, workspace = "", temporary = false } = {}) {
  const now = Date.now();
  const meta = {
    id: rid(8), title: String(title).slice(0, 120), createdAt: now, updatedAt: now, pinned: false, pinnedAt: 0,
    model, effort, workspace:temporary ? "" : workspace, temporary, expires:temporary ? now + 86400000 : null, auto: !title, project: false, running: null, unread: false, share: null, count: 0
  };
  index(uid).data.chats[meta.id] = meta;
  index(uid).save();
  return meta;
}

export const chatDoc = (uid, id) => chatDocs.get(chatFile(uid, id), { messages: [], summary: '', summaryUpTo: 0 });
export const syncIndex = uid => index(uid).flush({strict:true});
// Change only the next-turn selection, leaving timestamps, branches, summaries,
// historical messages and the project files untouched.
export async function upgradeIndex(uid, moves) {
  const doc = index(uid);
  let chats;
  for (const [id,meta] of Object.entries(doc.data.chats)) {
    const model = moves.get(meta.model);
    if (!model) continue;
    chats ||= {...doc.data.chats};
    chats[id] = {...meta,model};
  }
  if (chats) await doc.replace({...doc.data,chats});
}
export const saveIndex = (uid) => index(uid).save();
export function touch(uid, id, patch = {}) {
  const m = getMeta(uid, id);
  if (!m) return null;
  Object.assign(m, patch);
  if (patch.updatedAt === undefined) m.updatedAt = Date.now();
  index(uid).save();
  return m;
}

export async function deleteChat(uid, id) {
  const meta = getMeta(uid, id);
  if (!meta) return false;
  delete index(uid).data.chats[id];
  index(uid).save();
  try { await syncIndex(uid); } catch (e) { index(uid).data.chats[id] = meta; index(uid).save(); throw e; }
  if (meta.share) { delete sharesDoc().data.t[meta.share]; sharesDoc().save(); }
  await chatDocs.discard(chatFile(uid,id));
  await fsp.rm(chatFile(uid,id), {force:true});
  return true;
}

export async function deleteUserChats(uid) {
  for (const m of Object.values(index(uid).data.chats)) {
    if (m.share) delete sharesDoc().data.t[m.share];
    await chatDocs.discard(chatFile(uid, m.id));
  }
  sharesDoc().save();
  index(uid).data.chats = {};
  index(uid).save();
  await fsp.rm(dir(uid), { recursive: true, force: true });
  metaDocs.delete(uid);
}

// ───────────── sharing ─────────────
export function setShare(uid, id, {snapshot = false, days = 7, ids} = {}) {
  const m = getMeta(uid, id);
  if (!m) return null;
  if (m.share) delete sharesDoc().data.t[m.share];
  m.share = rid(14);
  const at = Date.now(), expires = at + Math.max(1, Math.min(30,Number(days) || 7)) * 86400000;
  const entry = { uid,id,at,expires,branch:chatDoc(uid,id).data.branch || 'main' };
  if (snapshot || Array.isArray(ids)) {
    const messages = chatDoc(uid,id).data.messages.filter(x => x.status !== 'running' && (!Array.isArray(ids) || ids.includes(x.id)));
    entry.snapshot = { title:Array.isArray(ids) ? 'Cairn' : m.title, updatedAt:at, messages:structuredClone(messages.map(sharedMessage)),project:null };
  }
  sharesDoc().data.t[m.share] = entry;
  sharesDoc().save(); index(uid).save();
  return m.share;
}
export function clearShare(uid, id) {
  const m = getMeta(uid, id);
  if (!m || !m.share) return;
  delete sharesDoc().data.t[m.share]; sharesDoc().save();
  m.share = null; index(uid).save();
}
export function findShare(token) {
  const s = sharesDoc().data.t[String(token)];
  if (!s || (s.expires || s.at + 7 * 86400000) <= Date.now()) return null;
  const meta = getMeta(s.uid, s.id);
  if (!meta || meta.share !== token || (!s.snapshot && (s.branch || 'main') !== (chatDoc(s.uid,s.id).data.branch || 'main'))) return null;
  return { ...s, meta };
}

// ───────────── messages ─────────────
/** What a read-only viewer of a shared chat may see (no engine details, reasoning or usage). */
export function sharedMessage(m) {
  const out = { id: m.id, role: m.role, at: m.at, text: m.text || '', status: m.status };
  if (m.role === 'user') out.attachments = (m.attachments || []).filter(a => !a.group).map(a => ({ name: a.name, kind: a.kind, size: a.size }));
  if (m.sources?.length) out.sources = m.sources;
  return out;
}

/** Crash recovery: runs that were in flight when the server stopped are marked as interrupted. */
export function recoverInterrupted(onFound) {
  let root;
  try { root = fs.readdirSync(path.join(cfg.dataDir, 'chats'), { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name); } catch { return 0; }
  let n = 0;
  for (const uid of root) {
    const meta = index(uid).data.chats;
    for (const m of Object.values(meta)) {
      if (!m.running && !m.recover) continue;
      const doc = chatDoc(uid, m.id);
      const last = doc.data.messages[doc.data.messages.length - 1];
      if (last && last.role === 'assistant' && last.status === 'running') {
        last.status = 'error';
        last.error = { code: 'interrupted', message: 'The server restarted while this reply was being written.' };
        last.truncated = !!last.text;
        if (!last.text && last.charge && !last.refunded) { onFound?.(uid,m.id,last); last.refunded = true; }
        doc.save(0);
      }
      if (m.pendingCharge && last?.charge !== m.pendingCharge) onFound?.(uid,m.id,{charge:m.pendingCharge,model:m.model});
      m.count = doc.data.messages.length;
      m.pendingCharge = m.running = m.recover = null;
      n++;
    }
    index(uid).save(0);
  }
  return n;
}

export const syncShares = () => sharesDoc().flush({strict:true});
export function expireShares() {
  for (const [token,entry] of Object.entries(sharesDoc().data.t)) {
    if ((entry.expires || entry.at + 7 * 86400000) > Date.now()) continue;
    if (getMeta(entry.uid, entry.id)?.share === token) clearShare(entry.uid,entry.id);
    else { delete sharesDoc().data.t[token]; sharesDoc().save(); }
  }
}
export function archived({messages,summary,summaryUpTo,branch='main'}) {
  return {messages,summary,summaryUpTo,branch,at:Date.now()};
}
export const branchList = d => (d.branches || []).map(b => ({id:b.branch,at:b.at,count:b.messages.length,
  label:b.messages.findLast(m=>m.role==='user')?.text?.slice(0,100) || '…'}));
// Old branches can still have route identifiers and upstream error bodies. Never send
// these to browsers. Keep the limits, failover warning and actual file coverage.
export function visibleRoute(route) {
  if (!route) return route;
  const { fallback, capped, maxTokens, reduced, budget, attempt, ms } = route;
  return { fallback, capped, maxTokens, reduced, budget, attempt, ms };
}
export function visibleMessage({reasoning,charge,requestId,...m}) {
  if (m.route) m.route = visibleRoute(m.route);
  if (m.error && ['provider_error','engines_busy','not_configured','internal','interrupted'].includes(m.error.code)) {
    const { code, retryAfter } = m.error;
    m.error = { code, retryAfter, message: 'Could not complete the request. Please try again.' };
  }
  return m;
}
export function* threads(uid) {
  for (const meta of listChats(uid)) {
    const doc = chatDoc(uid,meta.id).data;
    for (const thread of [doc,...(doc.branches || [])]) yield {meta,thread};
  }
}
export function attachmentIds(uid) {
  const ids = new Set();
  for (const {thread} of threads(uid)) for (const m of thread.messages)
    for (const a of m.attachments || []) ids.add(a.id);
  return ids;
}
export function searchHistory(uid,query) {
  const q = String(query || '').trim().toLowerCase().slice(0,200);
  const hits = [];
  if (q) for (const {meta,thread} of threads(uid)) {
    if (meta.temporary) continue;
    for (const m of thread.messages) {
      const at = (m.text || '').toLowerCase().indexOf(q);
      if (at < 0) continue;
      hits.push({id:meta.id,title:meta.title,mid:m.id,branch:thread.branch || 'main',text:m.text.slice(Math.max(0,at-45),at+100)});
      if (hits.length >= 100) return hits;
    }
  }
  return hits;
}
