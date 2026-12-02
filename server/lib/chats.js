// Chat storage: one index per user (the sidebar list) + one document per chat (its messages),
// plus the table of share links. Everything lives under data/chats/<userId>/.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { cfg } from '../config.js';
import { openDoc, DocCache, rid } from './store.js';

const metaDocs = new Map();                         // uid -> Doc { chats: { id: meta } }
const chatDocs = new DocCache(60);
const sharesDoc = openDoc(path.join(cfg.dataDir, 'shares.json'), { t: {} });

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
  project: !!m.project, running: !!m.running, unread: !!m.unread, shared: !!m.share, count: m.count || 0
});

export function listChats(uid) {
  return Object.values(index(uid).data.chats).sort((a, b) => {
    if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
    if (a.pinned) return (b.pinnedAt || 0) - (a.pinnedAt || 0);
    return b.updatedAt - a.updatedAt;
  });
}
export const getMeta = (uid, id) => (validId(id) ? index(uid).data.chats[id] || null : null);

export function createChat(uid, { title = '', model = null, effort = null } = {}) {
  const now = Date.now();
  const meta = {
    id: rid(8), title: String(title).slice(0, 120), createdAt: now, updatedAt: now, pinned: false, pinnedAt: 0,
    model, effort, auto: !title, project: false, running: null, unread: false, share: null, count: 0
  };
  index(uid).data.chats[meta.id] = meta;
  index(uid).save();
  return meta;
}

export const chatDoc = (uid, id) => chatDocs.get(chatFile(uid, id), { messages: [], summary: '', summaryUpTo: 0 });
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
  if (meta.share) { delete sharesDoc.data.t[meta.share]; sharesDoc.save(); }
  chatDocs.discard(chatFile(uid, id));
  await fsp.rm(chatFile(uid, id), { force: true });
  delete index(uid).data.chats[id];
  index(uid).save();
  return true;
}

export async function deleteUserChats(uid) {
  for (const m of Object.values(index(uid).data.chats)) {
    if (m.share) delete sharesDoc.data.t[m.share];
    chatDocs.discard(chatFile(uid, m.id));
  }
  sharesDoc.save();
  index(uid).data.chats = {};
  index(uid).save();
  await fsp.rm(dir(uid), { recursive: true, force: true });
  metaDocs.delete(uid);
}

// ───────────── sharing ─────────────
export function setShare(uid, id) {
  const m = getMeta(uid, id);
  if (!m) return null;
  if (!m.share) { m.share = rid(14); sharesDoc.data.t[m.share] = { uid, id, at: Date.now() }; sharesDoc.save(); index(uid).save(); }
  return m.share;
}
export function clearShare(uid, id) {
  const m = getMeta(uid, id);
  if (!m || !m.share) return;
  delete sharesDoc.data.t[m.share]; sharesDoc.save();
  m.share = null; index(uid).save();
}
export function findShare(token) {
  const s = sharesDoc.data.t[String(token)];
  if (!s) return null;
  const meta = getMeta(s.uid, s.id);
  return meta ? { uid: s.uid, id: s.id, meta } : null;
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
      if (!m.running) continue;
      const doc = chatDoc(uid, m.id);
      const last = doc.data.messages[doc.data.messages.length - 1];
      if (last && last.role === 'assistant' && last.status === 'running') {
        last.status = 'error';
        last.error = { code: 'interrupted', message: 'The server restarted while this reply was being written.' };
        if (!last.text) onFound?.(uid, m.id, last);
        doc.save(0);
      }
      m.running = null;
      n++;
    }
    index(uid).save(0);
  }
  return n;
}
