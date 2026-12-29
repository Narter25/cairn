// Chat routes: list / create / rename / pin / delete, messages and runs (send, edit, regenerate, continue,
// stop, live events), sharing, export, presence and the per-user event stream.
import * as chats from '../lib/chats.js';
import * as runs from '../lib/runs.js';
import * as files from '../lib/files.js';
import * as push from '../lib/push.js';
import { getProject, deleteProject, projectExists } from '../lib/project.js';
import { cfg, brand } from '../config.js';
import { json, send, readJson, notFound, bad, HttpError, rateLimitOrThrow, requestOrigin } from '../lib/http.js';
import { markersToPlain } from '../lib/context.js';
import { disposition } from '../lib/names.js';

const need = (c) => {
  const meta = chats.getMeta(c.user.id, c.params.id);
  if (!meta) throw notFound('Chat not found');
  return meta;
};

export async function removeChat(uid, id) {
  const meta = chats.getMeta(uid,id);
  if (!meta || meta.deleting) throw notFound('Chat not found');
  meta.deleting = true;
  try {
    await runs.abortChat(uid,id);
    await chats.deleteChat(uid,id);
    await deleteProject(uid,id);
    // Shared attachments are collected only after the grace period.
  } finally { delete meta.deleting; }
  runs.emitChatDeleted(uid, id);
}

export function register(R) {
  // ── list / create ──
  R.get('/api/history',(req,res,c)=>json(res,200,{hits:chats.searchHistory(c.user.id,new URL(req.url,'http://localhost').searchParams.get('q'))}));
  R.post('/api/chats/:id/branches/:branch', async (req,res,c)=>{
    await runs.switchBranch(c.user.id,need(c),c.params.branch);
    json(res,200,{ok:true});
  });
  R.get('/api/chats', (req, res, c) => json(res, 200, { chats: chats.listChats(c.user.id).map(chats.publicChat) }));

  R.post('/api/chats', async (req, res, c) => {
    rateLimitOrThrow(`newchat:${c.user.id}`, 60, 600_000);
    const b = await readJson(req, 5_000);
    const meta = chats.createChat(c.user.id, { workspace:String(b.workspace || '').trim().slice(0,80),temporary:b.temporary===true,title: typeof b.title === 'string' ? b.title.trim() : '', model: typeof b.model === 'string' ? b.model : null, effort: typeof b.effort === 'string' ? b.effort : null });
    await chats.syncIndex(c.user.id);
    json(res, 201, { chat: chats.publicChat(meta) });
  });

  // ── one chat ──
  R.get('/api/chats/:id', (req, res, c) => {
    const meta = need(c);
    const doc = chats.chatDoc(c.user.id, meta.id);
    if (meta.unread) { meta.unread = false; chats.saveIndex(c.user.id); }
    const rid = runs.activeRunId(c.user.id, meta.id);
    const project = meta.project || projectExists(c.user.id, meta.id) ? (() => { const p = getProject(c.user.id, meta.id); return { version: p.version, files: p.list() }; })() : null;
    json(res, 200, { chat: chats.publicChat(meta), branches:chats.branchList(doc.data),branch:doc.data.branch || "main",messages: doc.data.messages.map(chats.visibleMessage), run: rid ? { id: rid } : null, project });
  });

  R.patch('/api/chats/:id', async (req, res, c) => {
    const meta = need(c);
    const b = await readJson(req, 5_000);
    if (b.title !== undefined) {
      const t = String(b.title).replace(/\s+/g, ' ').trim().slice(0, 120);
      if (!t) throw bad('bad_title', 'The name cannot be empty');
      meta.title = t; meta.auto = false; meta.titled = true; meta.manualTitle=true;
    }
    if (!meta.temporary && typeof b.workspace==='string') meta.workspace=b.workspace.trim().slice(0,80);
    if (b.pinned !== undefined) { meta.pinned = !!b.pinned; meta.pinnedAt = meta.pinned ? Date.now() : 0; }
    chats.saveIndex(c.user.id);
    json(res, 200, { chat: chats.publicChat(meta) });
    runs.emitChatUpdated(c.user.id, meta);
  });

  R.delete('/api/chats/:id', async (req, res, c) => {
    need(c);
    await removeChat(c.user.id, c.params.id);
    json(res, 200, { ok: true });
  });

  // ── messages and runs ──
  const msgLimit = (c) => rateLimitOrThrow(`msg:${c.user.id}`, 40, 60_000, 'You are sending messages too quickly');
  R.post('/api/chats/:id/messages', async (req, res, c) => { msgLimit(c); json(res, 201, await runs.send(c.user, c.params.id, await readJson(req, 300_000))); });
  R.post('/api/chats/:id/messages/:mid/edit', async (req, res, c) => { msgLimit(c); json(res, 201, await runs.edit(c.user, c.params.id, c.params.mid, await readJson(req, 300_000))); });
  R.post('/api/chats/:id/regenerate', async (req, res, c) => { msgLimit(c); json(res, 201, await runs.regenerate(c.user, c.params.id, await readJson(req, 10_000))); });
  R.post('/api/chats/:id/continue', async (req, res, c) => { msgLimit(c); json(res, 201, await runs.continueReply(c.user, c.params.id)); });

  R.get('/api/runs/:id/events', (req, res, c) => {
    const run = runs.getRun(c.params.id);
    if (!run || run.uid !== c.user.id) throw notFound('This run is no longer available');
    runs.subscribeRun(req, res, run);
  });
  R.post('/api/runs/:id/stop', (req, res, c) => json(res, 200, runs.stop(c.user, c.params.id)));

  // ── live stream for the sidebar, quota counters and run state across tabs/devices ──
  R.get('/api/stream', (req, res, c) => runs.userStream(req, res, c.user.id));
  R.post('/api/presence', async (req, res, c) => {
    const b = await readJson(req, 1_000);
    runs.setPresence(c.user.id, { visible: b.visible !== false, chatId: typeof b.chatId === 'string' ? b.chatId : null });
    json(res, 200, { ok: true });
  });

  // ── sharing (read-only link) ──
  R.post('/api/chats/:id/share', async (req, res, c) => {
    const meta = need(c);
    if (meta.temporary) throw bad('temporary','Temporary chats cannot be shared');
    const token = chats.setShare(c.user.id,meta.id,await readJson(req,50000));
    await chats.syncShares(); await chats.syncIndex(c.user.id);
    runs.emitChatUpdated(c.user.id, meta);
    // PUBLIC_URL wins when the owner set it (tunnel / domain); otherwise the link points at the address the person is using right now.
    json(res, 200, { token, url: `${cfg.publicUrlSet ? cfg.publicUrl : requestOrigin(req)}/s/${token}` });
  });
  R.delete('/api/chats/:id/share', async (req, res, c) => {
    const meta = need(c);
    chats.clearShare(c.user.id, meta.id);
    await chats.syncShares(); await chats.syncIndex(c.user.id);
    runs.emitChatUpdated(c.user.id, meta);
    json(res, 200, { ok: true });
  });
  R.get('/api/shared/:token', (req, res, c) => {
    const s = chats.findShare(c.params.token);
    if (!s) throw notFound('This link is no longer available');
    if (s.snapshot) {
      const {title,updatedAt,messages} = s.snapshot;
      return json(res,200,{app:brand,chat:{title,updatedAt},messages,project:null},{'Cache-Control':'no-store'});
    }
    const doc = chats.chatDoc(s.uid, s.id);
    const p = s.meta.project ? getProject(s.uid, s.id) : null;
    json(res, 200, {
      app: { assistant: brand.assistant, company: brand.company },
      chat: { title: s.meta.title, updatedAt: s.meta.updatedAt },
      messages: doc.data.messages.filter(m => m.status !== 'running').map(chats.sharedMessage),
      project: p && !p.empty ? { version: p.version, files: p.list() } : null
    }, { 'Cache-Control': 'no-store' });
  }, { auth: 'none' });
  R.get('/api/shared/:token/file', (req, res, c) => {
    const s = chats.findShare(c.params.token);
    if (!s) throw notFound('This link is no longer available');
    if (s.snapshot) throw notFound('No shared files');
    const p = getProject(s.uid, s.id);
    const path = c.query.get('path') || '';
    const text = p.text(path);
    if (text == null) throw notFound('File not found');
    if (c.query.get('download')==='1') {
      return send(res,200,Buffer.from(text),{
        'Content-Type':'application/octet-stream',
        'Content-Disposition':disposition(path.split('/').pop()),
        'Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; sandbox"
      });
    }
    json(res, 200, { path, content: text });
  }, { auth: 'none' });

  // ── export as Markdown ──
  R.get('/api/chats/:id/export', (req, res, c) => {
    const meta = need(c);
    const doc = chats.chatDoc(c.user.id, meta.id);
    const lines = [`# ${meta.title || 'Chat'}`, ''];
    for (const m of doc.data.messages) {
      if (!m.text && !m.attachments?.length) continue;
      lines.push(m.role === 'user' ? '## You' : `## ${brand.assistant}`, '');
      if (m.attachments?.length) lines.push(...m.attachments.filter(a => !a.group).map(a => `*📎 ${a.name}*`), '');
      lines.push(markersToPlain(m.text || ''), '');
    }
    const name = encodeURIComponent((meta.title || 'chat').replace(/[^\p{L}\p{N}._ -]+/gu, '').trim().slice(0, 60) || 'chat');
    send(res, 200, lines.join('\n'), { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': `attachment; filename*=UTF-8''${name}.md`, 'Cache-Control': 'no-store' });
  });

  // ── push subscriptions ──
  R.get('/api/push/key', (req, res) => json(res, 200, { key: push.vapidPublicKey() }));
  R.post('/api/push/subscribe', async (req, res, c) => {
    const b = await readJson(req, 10_000);
    try { push.subscribe(c.user.id, b.subscription, req.headers['user-agent'] || ''); } catch (e) { throw bad('bad_subscription', e.message); }
    json(res, 200, { ok: true });
  });
  R.post('/api/push/unsubscribe', async (req, res, c) => {
    const b = await readJson(req, 5_000);
    if (typeof b.endpoint === 'string') push.unsubscribe(c.user.id, b.endpoint);
    json(res, 200, { ok: true });
  });
  R.post('/api/push/test', async (req, res, c) => {
    rateLimitOrThrow(`pushtest:${c.user.id}`, 6, 600_000);
    const lang = c.user.settings?.lang === 'ru' ? 'ru' : 'en';
    const sent = await push.sendPush(c.user.id, { title: brand.assistant, body: lang === 'ru' ? 'Уведомления работают' : 'Notifications are working', url: '/', tag: 'test', ok: true });
    const termux = c.user.role === 'owner' ? push.termuxNotify(brand.assistant, lang === 'ru' ? 'Уведомления работают' : 'Notifications are working', cfg.publicUrl) : false;
    json(res, 200, { sent, termux });
  });
  void HttpError;
}
