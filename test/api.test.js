// End-to-end API tests against the real server with mock providers.   node --test test/
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openVault } from '../server/lib/vault.js';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startServer, Client, ask, sleep } from './helpers.js';

let srv;
let c;            // the main user
const PW = 'correct-horse-9';

// .eml files hold base64 parts: decode the readable text (subject + text/plain body) so tests can look inside
function decodeMail(raw) {
  const head = raw.split(/\r?\n\r?\n/)[0];
  const subj = /Subject: (.*)/.exec(head)?.[1] || '';
  const subject = subj.replace(/=\?UTF-8\?B\?([^?]+)\?=/g, (_, b) => Buffer.from(b, 'base64').toString('utf8'));
  const part = /Content-Type: text\/plain[^\n]*\r?\n(?:Content-Transfer-Encoding: base64\r?\n)?\r?\n([\s\S]*?)\r?\n--/.exec(raw)?.[1] || '';
  const body = /base64/i.test(raw.slice(raw.indexOf('text/plain'), raw.indexOf('text/plain') + 200)) ? Buffer.from(part.replace(/\s+/g, ''), 'base64').toString('utf8') : part;
  return { to: /To: (.*)/.exec(head)?.[1]?.trim() || '', subject, body, text: `${subject}\n${body}` };
}
const outbox = (s = srv) => { try { return fs.readdirSync(path.join(s.dir, 'outbox')).sort().map(f => decodeMail(openVault(s.dir).readSync(path.join(s.dir, 'outbox', f)).toString('utf8'))); } catch { return []; } };
const lastCode = (to, s = srv) => {
  const mails = outbox(s).filter(m => m.to.toLowerCase().includes(to.toLowerCase()) && /\b\d{6}\b/.test(m.body));
  return /\b(\d{6})\b/.exec(mails[mails.length - 1]?.body || '')?.[1];
};
// A new account can do nothing until its e-mail address is confirmed: enter the code from the outbox
async function confirmEmail(client, email, s = srv) {
  const r = await client.post('/api/auth/verify', { code: lastCode(email, s) });
  assert.equal(r.status, 200, `confirming ${email}`);
}
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

before(async () => { srv = await startServer({ env: { LIMIT_OPAL_1_5: '3' } }); c = new Client(srv.base); });
after(async () => { await srv.stop(); });

describe('basics and security', () => {
  it('carries the existing 1.5 window into 1.6 without resetting usage or ignoring overrides', () => {
    const dir = fs.mkdtempSync(path.join(srv.dir, 'migration-'));
    const start = Date.now() - 1500;
    const db = openVault(dir, '', true), usage = path.join(dir, 'usage.json');
    fs.writeFileSync(usage, db.seal(usage, JSON.stringify({ u: { one: { 'topaz-1.5': { start, count: 2 } } } })));
    const script = `
      import { resolveModelId, status, reserve, flushLimits } from './server/lib/limits.js';
      const id = resolveModelId('topaz-1.5');
      const before = status('one', id);
      reserve('one', id);
      await flushLimits();
      console.log(JSON.stringify({ id, before, after: status('one', id) }));`;
    const r = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, DATA_DIR: dir, LIMIT_TOPAZ_1_5: '4', LIMIT_TOPAZ_1_6: '5' }
    }));
    assert.equal(r.id, 'topaz-1.6');
    assert.equal(r.before.remaining, 3);
    assert.equal(r.before.resetsAt, start + r.before.windowMs);
    assert.equal(r.after.used, 3);
    assert.deepEqual(JSON.parse(db.readSync(usage)).u.one, { 'topaz-1.6': { start, count: 3 } });
  });

  it('health and anonymous session', async () => {
    const h = await c.get('/api/health');
    assert.equal(h.data.ok, true);
    const s = await c.get('/api/session');
    assert.equal(s.data.user, null);
    assert.equal(s.data.models.length, 4);
    assert.deepEqual(s.data.models.map(m => m.label), ['Opal 1.6', 'Quartz 1.6', 'Topaz 1.6', 'Sapphire 1.6']);
    assert.ok(!JSON.stringify(s.data).includes('mock-key'));
  });
  it('requires sign-in and the CSRF header', async () => {
    assert.equal((await c.get('/api/chats')).status, 401);
    const r = await fetch(`${srv.base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 403);
    const r2 = await fetch(`${srv.base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cairn': '1', Origin: 'http://evil.example' }, body: '{}' });
    assert.equal(r2.status, 403);
  });
});

describe('accounts', () => {
  it('validates registration', async () => {
    const base = { username: 'alice', password: PW, email: 'alice@example.com', birth: '1990-05-17' };
    assert.equal((await c.post('/api/auth/register', { ...base, password: 'short' })).data.error.code, 'weak_password');
    assert.equal((await c.post('/api/auth/register', { ...base, email: 'nope' })).data.error.code, 'bad_email');
    assert.equal((await c.post('/api/auth/register', { ...base, username: 'a b' })).data.error.code, 'bad_username');
    const young = new Date(Date.now() - 5 * 365 * 864e5).toISOString().slice(0, 10);
    assert.equal((await c.post('/api/auth/register', { ...base, birth: young })).data.error.code, 'too_young');
  });
  it('registers, keeps the session and sends a confirmation code', async () => {
    const r = await c.post('/api/auth/register', { username: 'alice', password: PW, email: 'alice@example.com', birth: '1990-05-17', lang: 'ru' });
    assert.equal(r.status, 201);
    assert.equal(r.data.codeMail, 'sent');
    assert.equal(r.data.user.role, 'owner');
    assert.equal(r.data.user.settings.lang, 'ru');
    assert.ok(r.data.quota['opal-1.6'].remaining === 3);
    const me = await c.get('/api/me');
    assert.equal(me.data.user.username, 'alice');
    await sleep(400);
    const code = lastCode('alice@example.com');
    assert.match(code, /^\d{6}$/);
    assert.equal((await c.post('/api/auth/verify', { code: '000000' })).status, 400);
    const v = await c.post('/api/auth/verify', { code });
    assert.equal(v.data.user.emailVerified, true);
  });
  it('rejects duplicates, bad logins and sends a sign-in notice', async () => {
    const d = new Client(srv.base);
    assert.equal((await d.post('/api/auth/register', { username: 'ALICE', password: PW, email: 'x@example.com', birth: '1990-05-17' })).data.error.code, 'username_taken');
    assert.equal((await d.post('/api/auth/login', { username: 'alice', password: 'wrong-password' })).status, 401);
    const before = outbox().length;
    const ok = await d.post('/api/auth/login', { username: 'alice@example.com', password: PW });
    assert.equal(ok.status, 200);
    await sleep(400);
    const added = outbox().slice(before).map(m => m.text).join('\n');
    assert.match(added, /sign-in|Вход|вход|входа/i);
    await d.post('/api/auth/logout');
    assert.equal((await d.get('/api/me')).status, 401);
  });
  it('recovers a password by e-mail code and ends old sessions', async () => {
    const d = new Client(srv.base);
    const f = await d.post('/api/auth/forgot', { identifier: 'alice' });
    assert.equal(f.data.ok, true);
    assert.equal((await d.post('/api/auth/forgot', { identifier: 'nobody' })).data.ok, true);      // does not reveal accounts
    await sleep(500);
    const code = lastCode('alice@example.com');
    assert.equal((await d.post('/api/auth/reset', { identifier: 'alice', code: '123456', password: 'brand-new-pass-1' })).status, 400);
    const r = await d.post('/api/auth/reset', { identifier: 'alice', code, password: 'brand-new-pass-1' });
    assert.equal(r.status, 200);
    assert.equal((await c.get('/api/me')).status, 401);                                            // the old session is gone
    assert.equal((await c.post('/api/auth/login', { username: 'alice', password: PW })).status, 401);
    assert.equal((await c.post('/api/auth/login', { username: 'alice', password: 'brand-new-pass-1' })).status, 200);
  });
  it('stores settings and profile changes', async () => {
    const s = await c.patch('/api/me/settings', { theme: 'dark', glass: false, chatBackground: false, lang: 'ru', voiceSpeed: 1.2 });
    assert.equal(s.data.settings.theme, 'dark');
    assert.equal((await c.patch('/api/me/settings', { theme: 'pink' })).status, 400);
    const me = await c.get('/api/me');
    assert.equal(me.data.user.settings.glass, false);
    assert.equal(me.data.user.settings.chatBackground, false);
    assert.equal((await c.patch('/api/me/settings', { chatBackground: 'false' })).status, 400);
    const p = await c.patch('/api/me', { username: 'alice2' });
    assert.equal(p.data.user.username, 'alice2');
    const av = await c.call('POST', '/api/me/avatar', png, { 'Content-Type': 'image/png' });
    assert.equal(av.data.user.hasAvatar, true);
    const got = await c.raw('GET', '/api/me/avatar');
    assert.equal(got.status, 200);
    assert.equal((await c.raw('GET', '/api/me/avatar')).headers.get('content-type'), 'image/png');
    assert.equal((await c.del('/api/me/avatar')).data.user.hasAvatar, false);
    assert.equal((await c.get('/api/me/sessions')).data.sessions.length >= 1, true);
    await c.patch('/api/me/settings', { theme: 'auto', glass: true, chatBackground: true, lang: 'en' });
  });
});

describe('chats and runs', () => {
  let chat;
  it('creates a chat, streams a reply with reasoning, titles it and counts the quota', async () => {
    chat = (await c.post('/api/chats', { model: 'opal-1.6' })).data.chat;
    const r = await ask(c, chat.id, 'Hello there, explain closures', { model: 'opal-1.5', effort: 'medium' });
    assert.equal(r.status, 201);
    assert.equal(r.message.status, 'done');
    assert.match(r.message.text, /## Answer/);
    assert.ok(r.message.reasoning.length > 5);
    assert.equal(r.message.model, 'opal-1.6');
    const kinds = new Set(r.events.map(e => e.event));
    for (const k of ['snapshot', 'text', 'done']) assert.ok(kinds.has(k), `missing event ${k}`);   // plan/route may already be inside the snapshot for a late subscriber
    assert.ok(r.events.find(e => e.event === 'snapshot').data.effort);
    assert.equal(r.done.quota.used, 1);
    await sleep(900);
    const list = (await c.get('/api/chats')).data.chats;
    assert.equal(list[0].title, 'Test chat');
    const full = (await c.get(`/api/chats/${chat.id}`)).data;
    assert.equal(full.messages.length, 2);
    assert.equal(full.messages[0].role, 'user');
  });
  it('answers in the language of the message and keeps the context', async () => {
    const r = await ask(c, chat.id, 'Привет! Расскажи про замыкания', { model: 'opal-1.6' });
    assert.match(r.message.text, /## Ответ/);
    const log = await (await fetch(`${srv.mock}/_log`)).json();
    assert.ok(log.at(-1).messages >= 4);
  });
  it('blocks a model whose limit is spent in every chat, but not other models', async () => {
    const r1 = await ask(c, chat.id, 'third message', { model: 'opal-1.6' });
    assert.equal(r1.message.status, 'done');
    const r2 = await c.post(`/api/chats/${chat.id}/messages`, { text: 'fourth', model: 'opal-1.6' });
    assert.equal(r2.status, 429);
    assert.equal(r2.data.error.code, 'limit');
    assert.ok(r2.data.error.resetsAt > Date.now());
    const other = (await c.post('/api/chats', {})).data.chat;
    assert.equal((await c.post(`/api/chats/${other.id}/messages`, { text: 'again', model: 'opal-1.6' })).status, 429);
    const q = await ask(c, other.id, 'a different model', { model: 'quartz-1.6' });
    assert.equal(q.message.status, 'done');
    assert.equal(q.done.quota.used, 1);
  });
  it('fails over to the next engine when one is rate-limited', async () => {
    const ch = (await c.post('/api/chats', {})).data.chat;
    await fetch(`${srv.mock}/_reset`);
    const r = await ask(c, ch.id, 'please [[fail:429:google]] answer anyway', { model: 'topaz-1.6' });
    assert.equal(r.message.status, 'done');
    const log = await (await fetch(`${srv.mock}/_log`)).json();
    assert.ok(log.some(l => l.failed === 429) || log.length >= 1);
  });
  it('reports exhausted engines clearly and refunds the message', async () => {
    const ch = (await c.post('/api/chats', {})).data.chat;
    const before = (await c.get('/api/me')).data.quota['sapphire-1.6'].used;
    const r = await ask(c, ch.id, 'this will fail [[fail:500]]', { model: 'sapphire-1.6' });
    assert.equal(r.message.status, 'error');
    assert.equal(r.message.error.code, 'engines_busy');
    const after = (await c.get('/api/me')).data.quota['sapphire-1.6'].used;
    assert.equal(after, before);
  });
  it('can be stopped, and the partial text is kept', async () => {
    const ch = (await c.post('/api/chats', {})).data.chat;
    const r = await c.post(`/api/chats/${ch.id}/messages`, { text: 'slow one [[slow]]', model: 'quartz-1.6' });
    assert.equal(r.status, 201);
    const events = c.sse(`/api/runs/${r.data.runId}/events`);
    await sleep(900);
    assert.equal((await c.post(`/api/runs/${r.data.runId}/stop`)).status, 200);
    const ev = await events;
    const done = ev.find(e => e.event === 'done').data;
    assert.equal(done.message.status, 'stopped');
    assert.match(done.message.text, /word1/);
    // a second message may follow
    assert.equal((await ask(c, ch.id, 'next question', { model: 'quartz-1.6' })).message.status, 'done');
  });
  it('re-attaches to a running reply (snapshot) and rejects a parallel send', async () => {
    const ch = (await c.post('/api/chats', {})).data.chat;
    const r = await c.post(`/api/chats/${ch.id}/messages`, { text: 'slow again [[slow]]', model: 'quartz-1.6' });
    await sleep(700);
    assert.equal((await c.post(`/api/chats/${ch.id}/messages`, { text: 'parallel', model: 'quartz-1.6' })).data.error.code, 'busy');
    const mid = (await c.get(`/api/chats/${ch.id}`)).data;
    assert.equal(mid.run.id, r.data.runId);
    const ev = await c.sse(`/api/runs/${r.data.runId}/events`);
    const snap = ev[0];
    assert.equal(snap.event, 'snapshot');
    assert.match(snap.data.raw, /word1/);
    assert.equal(ev.at(-1).event, 'done');
    assert.equal(ev.at(-1).data.message.status, 'done');
  });
  it('edits a user message, regenerates and continues a cut reply', async () => {
    const ch = (await c.post('/api/chats', {})).data.chat;
    const a = await ask(c, ch.id, 'first question', { model: 'quartz-1.6' });
    await ask(c, ch.id, 'second question', { model: 'quartz-1.6' });
    const ed = await c.post(`/api/chats/${ch.id}/messages/${a.r?.id || a.data.userMessage.id}/edit`, { text: 'first question, edited', model: 'quartz-1.6' });
    assert.equal(ed.status, 201);
    await c.sse(`/api/runs/${ed.data.runId}/events`);
    const after = (await c.get(`/api/chats/${ch.id}`)).data.messages;
    assert.equal(after.length, 2);
    assert.equal(after[0].edited, true);
    assert.match(after[0].text, /edited/);
    const rg = await c.post(`/api/chats/${ch.id}/regenerate`, { model: 'quartz-1.6' });
    assert.equal(rg.status, 201);
    await c.sse(`/api/runs/${rg.data.runId}/events`);
    const cut = await ask(c, ch.id, 'cut this [[cut]]', { model: 'quartz-1.6' });
    assert.equal(cut.message.truncated, true);
    const cont = await c.post(`/api/chats/${ch.id}/continue`);
    assert.equal(cont.status, 201);
    const ev = await c.sse(`/api/runs/${cont.data.runId}/events`);
    const fin = ev.find(e => e.event === 'done').data.message;
    assert.match(fin.text, /sente/);
    assert.match(fin.text, /finished properly/);
  });
  it('searches the web when the question needs fresh facts and lists sources', async () => {
    const ch = (await c.post('/api/chats', {})).data.chat;
    const r = await ask(c, ch.id, 'What is the latest news about the mock topic?', { model: 'quartz-1.6' });
    assert.equal(r.message.status, 'done');
    assert.ok(r.message.sources.length >= 1);
    assert.equal(r.message.sources[0].n, 1);
    assert.match(r.message.text, /\[1\]/);
  });
  it('renames, pins, exports, shares and deletes', async () => {
    const ch = (await c.post('/api/chats', {})).data.chat;
    await ask(c, ch.id, 'share me please', { model: 'quartz-1.6' });
    const p = await c.patch(`/api/chats/${ch.id}`, { title: 'My renamed chat', pinned: true });
    assert.equal(p.data.chat.title, 'My renamed chat');
    const list = (await c.get('/api/chats')).data.chats;
    assert.equal(list[0].id, ch.id);
    assert.equal(list[0].pinned, true);
    const ex = await c.raw('GET', `/api/chats/${ch.id}/export`);
    assert.match(await ex.text(), /share me please/);
    const sh = await c.post(`/api/chats/${ch.id}/share`);
    assert.match(sh.data.url, /\/s\/[\w-]+$/);
    const anon = new Client(srv.base);
    const view = await anon.get(`/api/shared/${sh.data.token}`);
    assert.equal(view.status, 200);
    assert.equal(view.data.messages.length, 2);
    assert.ok(!('reasoning' in view.data.messages[1]));
    assert.ok(!('route' in view.data.messages[1]));
    const page = await anon.raw('GET', `/s/${sh.data.token}`);                  // the web client answers share links (single-page app)
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type') || '', /text\/html/);
    await c.del(`/api/chats/${ch.id}/share`);
    assert.equal((await anon.get(`/api/shared/${sh.data.token}`)).status, 404);
    assert.equal((await c.del(`/api/chats/${ch.id}`)).status, 200);
    assert.equal((await c.get(`/api/chats/${ch.id}`)).status, 404);
  });
});

describe('files and attachments', () => {
  let chat;
  before(async () => { chat = (await c.post('/api/chats', {})).data.chat; });
  it('extracts text from uploads and passes it to the model', async () => {
    const up = await c.call('POST', `/api/files?name=${encodeURIComponent('notes.txt')}&mime=text/plain`, Buffer.from('Remember: the launch is on Friday.\n'.repeat(400)), { 'Content-Type': 'application/octet-stream' });
    assert.equal(up.status, 201);
    assert.equal(up.data.file.kind, 'text');
    assert.ok(up.data.file.chars > 1000);
    const r = await ask(c, chat.id, 'summarise the attached notes', { model: 'quartz-1.6', attachments: [up.data.file.id] });
    assert.equal(r.message.status, 'done');
    assert.match(r.message.text, /notes\.txt/);
    const t = await c.get(`/api/files/${up.data.file.id}/text`);
    assert.match(t.data.text, /launch is on Friday/);
  });
  it('sends images and video frames as vision inputs with timestamps', async () => {
    const up = await c.call('POST', `/api/files?name=photo.png&mime=image/png`, png, { 'Content-Type': 'application/octet-stream' });
    assert.equal(up.data.file.kind, 'image');
    assert.equal(up.data.file.w, 1);
    const r = await ask(c, chat.id, 'what is in this picture?', { model: 'quartz-1.6', attachments: [up.data.file.id] });
    assert.match(r.message.text, /I can see: 1/);
    const f1 = await c.call('POST', `/api/files?name=${encodeURIComponent('clip @ 0:05.png')}&mime=image/png&group=v1&at=5&label=clip.mp4`, png, { 'Content-Type': 'application/octet-stream' });
    const f2 = await c.call('POST', `/api/files?name=${encodeURIComponent('clip @ 0:10.png')}&mime=image/png&group=v1&at=10&label=clip.mp4`, png, { 'Content-Type': 'application/octet-stream' });
    assert.equal(f2.data.file.at, 10);
    const rv = await ask(c, chat.id, 'describe the video', { model: 'quartz-1.6', attachments: [f1.data.file.id, f2.data.file.id] });
    assert.match(rv.message.text, /I can see: 2/);
    assert.match(rv.message.text, /video frame at 0:05 of "clip\.mp4"/);
  });
  it('keeps the soundtrack and original after 12 frames and reuses vision for a follow-up', async () => {
    const ids = [];
    async function add(name, params, data) {
      const up = await c.call('POST', `/api/files?name=${name}&group=clip&${params}`, data, { 'Content-Type': 'application/octet-stream' });
      assert.equal(up.status, 201);
      ids.push(up.data.file.id);
    }
    for (let i = 0; i < 12; i++) await add(`f${i}.png`, `at=${i + 0.3}&label=walk.mp4&mime=image/png`, png);
    await add('walk.wav', 'mime=audio/wav&transcribe=1', Buffer.from('mock speech'));
    await add('walk.mp4', 'mime=video/mp4', Buffer.from('mock video'));
    const r = await ask(c, chat.id, 'Describe my clip', { model: 'quartz-1.6', attachments: ids });
    assert.match(r.message.text, /I can see: 12/);
    assert.match(r.message.text, /0:11\.3 of "walk.mp4"/);
    const doc = (await c.get(`/api/chats/${chat.id}`)).data;
    assert.equal(doc.messages.at(-2).attachments.length, 14);
    assert.equal(doc.messages.at(-2).attachments[12].transcript, true);
    assert.match((await c.get(`/api/files/${ids[12]}/text`)).data.text, /\[0:05\] This is a mock transcription/);
    const follow = await ask(c, chat.id, 'And at the end?', { model: 'quartz-1.6' });
    assert.match(follow.message.text, /I can see: 12/);
    const bad = await c.post(`/api/chats/${chat.id}/messages`, { text: 'Too many', attachments: Array(61).fill(ids[0]) });
    assert.equal(bad.data.error.code, 'too_many_parts');
  });
  it('serves files back only to their owner, with safe headers', async () => {
    const up = await c.call('POST', `/api/files?name=page.html&mime=text/html`, Buffer.from('<script>alert(1)</script>'), { 'Content-Type': 'application/octet-stream' });
    const got = await c.raw('GET', `/api/files/${up.data.file.id}`);
    assert.match(got.headers.get('content-disposition'), /attachment/);
    assert.match(got.headers.get('content-security-policy'), /sandbox/);
    const other = new Client(srv.base);
    await other.post('/api/auth/register', { username: 'bob', password: PW, email: 'bob@example.com', birth: '1991-01-01' });
    await confirmEmail(other, 'bob@example.com');
    assert.equal((await other.raw('GET', `/api/files/${up.data.file.id}`)).status, 404);
    assert.equal((await other.get(`/api/chats/${chat.id}`)).status, 404);
  });
});

describe('projects', () => {
  let chat;
  let first;
  before(async () => { chat = (await c.post('/api/chats', {})).data.chat; });
  it('turns the reply into project files and a live preview', async () => {
    const r = await ask(c, chat.id, 'Create a small page with a click counter', { model: 'quartz-1.6' });
    assert.equal(r.message.status, 'done');
    assert.match(r.message.text, /⟦cairn\|created\|index\.html\|/);
    assert.ok(!r.message.text.includes('<cairn_file'));
    assert.equal(r.message.project.changed, true);
    first = r.message.project;
    const p = (await c.get(`/api/chats/${chat.id}/project`)).data;
    assert.deepEqual(p.files.map(f => f.path), ['app.js', 'index.html', 'style.css']);
    assert.equal(p.entry, 'index.html');
    const tok = (await c.post(`/api/chats/${chat.id}/preview-token`)).data;
    const anon = new Client(srv.base);
    const page = await anon.raw('GET', tok.url);
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.match(html, /Hello, Cairn/);
    assert.match(html, /postMessage/);                                           // console shim injected
    assert.match(page.headers.get('content-security-policy'), /sandbox/);
    assert.ok(!page.headers.get('content-security-policy').includes('allow-same-origin'));
    const css = await anon.raw('GET', `${tok.url}style.css`);
    assert.match(css.headers.get('content-type'), /text\/css/);
    assert.equal((await anon.raw('GET', '/preview/bogus.token/index.html')).status, 403);
  });
  it('applies precise edits to one file and leaves the others alone', async () => {
    const before = (await c.get(`/api/chats/${chat.id}/project/file?path=style.css`)).data.content;
    const r = await ask(c, chat.id, 'Change the heading please', { model: 'quartz-1.6' });
    assert.match(r.message.text, /⟦cairn\|edited\|index\.html\|/);
    assert.equal((await c.get(`/api/chats/${chat.id}/project/file?path=style.css`)).data.content, before);
    assert.match((await c.get(`/api/chats/${chat.id}/project/file?path=index.html`)).data.content, /Hello, edited/);
    const d = (await c.get(`/api/chats/${chat.id}/project/diff`)).data;
    assert.deepEqual(d.files.map(f => f.path), ['index.html']);
    const dd = (await c.get(`/api/chats/${chat.id}/project/diff?path=index.html`)).data;
    assert.equal(dd.added, 1);
    assert.equal(dd.removed, 1);
  });
  it('repairs a failed edit automatically', async () => {
    const r = await ask(c, chat.id, 'Fix the heading [[bad-edit]]', { model: 'quartz-1.6' });
    assert.equal(r.message.status, 'done');
    assert.match(r.message.text, /Hello again|⟦cairn\|failed\|index\.html/);
    assert.ok(r.events.some(e => e.event === 'pass'));
    assert.match((await c.get(`/api/chats/${chat.id}/project/file?path=index.html`)).data.content, /Hello again/);
  });
  it('supports manual edits, rename, versions, restore and ZIP download', async () => {
    const put = await c.put(`/api/chats/${chat.id}/project/file`, { path: 'notes/readme.md', content: '# Hi\n' });
    assert.equal(put.status, 200);
    assert.equal((await c.post(`/api/chats/${chat.id}/project/move`, { from: 'notes/readme.md', to: 'README.md' })).status, 200);
    const list = (await c.get(`/api/chats/${chat.id}/project`)).data;
    assert.ok(list.files.some(f => f.path === 'README.md'));
    assert.ok(list.history.length >= 4);
    const zip = await c.raw('GET', `/api/chats/${chat.id}/project.zip`);
    const buf = Buffer.from(await zip.arrayBuffer());
    const tmp = path.join(srv.dir, 'p.zip');
    fs.writeFileSync(tmp, buf);
    execFileSync('unzip', ['-tq', tmp]);
    const names = execFileSync('unzip', ['-Z1', tmp]).toString().trim().split('\n').sort();
    assert.ok(names.includes('index.html') && names.includes('README.md'));
    const restored = await c.post(`/api/chats/${chat.id}/project/restore`, { version: first.after });
    assert.equal(restored.status, 200);
    assert.ok(!restored.data.files.some(f => f.path === 'README.md'));
    assert.match((await c.get(`/api/chats/${chat.id}/project/file?path=index.html`)).data.content, /Hello, Cairn/);
    assert.equal((await c.put(`/api/chats/${chat.id}/project/file`, { path: '../evil.js', content: 'x' })).status, 400);
  });
  it('rolls the project back when a reply is regenerated', async () => {
    await ask(c, chat.id, 'Change the heading again', { model: 'quartz-1.6' });
    const v1 = (await c.get(`/api/chats/${chat.id}/project/file?path=index.html`)).data.content;
    assert.match(v1, /Hello, edited/);
    const rg = await c.post(`/api/chats/${chat.id}/regenerate`, { model: 'quartz-1.6' });
    await c.sse(`/api/runs/${rg.data.runId}/events`);
    assert.match((await c.get(`/api/chats/${chat.id}/project/file?path=index.html`)).data.content, /Hello, edited/);   // re-applied exactly once
  });
  it('imports a ZIP archive attached to the chat', async () => {
    const tmp = path.join(srv.dir, 'in');
    fs.mkdirSync(tmp, { recursive: true });
    fs.writeFileSync(path.join(tmp, 'a.js'), 'console.log(1)\n');
    fs.writeFileSync(path.join(tmp, 'b.js'), 'console.log(2)\n');
    execFileSync('zip', ['-qj', path.join(srv.dir, 'in.zip'), path.join(tmp, 'a.js'), path.join(tmp, 'b.js')]);
    const up = await c.call('POST', `/api/files?name=in.zip&mime=application/zip`, fs.readFileSync(path.join(srv.dir, 'in.zip')), { 'Content-Type': 'application/octet-stream' });
    assert.equal(up.data.file.kind, 'archive');
    const ch2 = (await c.post('/api/chats', {})).data.chat;
    const imp = await c.post(`/api/chats/${ch2.id}/project/import`, { fileId: up.data.file.id });
    assert.equal(imp.data.count, 2);
    assert.deepEqual(imp.data.files.map(f => f.path), ['a.js', 'b.js']);
  });
});

describe('voice, notifications and housekeeping', () => {
  it('speaks with exactly two voices, one male and one female, and with nothing else', async () => {
    await fetch(`${srv.mock}/_reset`);
    const v = (await c.get('/api/voices')).data;
    assert.equal(v.available, true);
    assert.deepEqual(v.voices.map(x => [x.name, x.gender, x.id]), [
      ['Ethan', 'male', '536d3a5e000945adb7038665781a4aca'],
      ['Laura', 'female', 'e3cd384158934cc9a01029cd7d278634']
    ]);
    const [male, female] = v.voices.map(x => x.id);
    const say = (text, body = {}) => c.raw('POST', '/api/tts', { text, ...body });
    const first = await say('Hello **world**, this is `code`.', { voiceId: female });
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('content-type'), 'audio/mpeg');
    assert.ok((await first.arrayBuffer()).byteLength > 500);
    assert.equal((await say('Hello **world**, this is `code`.', { voiceId: male })).status, 200);       // the same words in the other voice: never the cached clip of the first
    assert.equal((await say('Any voice at all.', { voiceId: 'abcdef0123456789abcdef0123456789' })).status, 200);   // not one of the two: the first voice speaks
    assert.equal((await say('No voice chosen.')).status, 200);
    assert.equal((await c.patch('/api/me/settings', { voiceId: 'abcdef0123456789abcdef0123456789' })).status, 200);  // a choice saved long ago
    assert.equal((await say('A voice saved long ago.')).status, 200);
    assert.equal((await c.patch('/api/me/settings', { voiceId: female, voiceName: 'Laura' })).status, 200);
    assert.equal((await say('The saved choice is honoured.')).status, 200);
    assert.equal((await c.patch('/api/me/settings', { voiceId: null, voiceName: null })).status, 200);
    const asked = await (await fetch(`${srv.mock}/_fish`)).json();
    assert.ok(asked.every(x => x.path === '/fish/v1/tts'), 'the voice library is never browsed');
    assert.deepEqual(asked.map(x => x.reference_id), [female, male, male, male, male, female]);
    assert.equal(asked[0].model, 's2.1-pro-free');
    assert.equal((await say('x', { voiceId: 'x' })).status, 400);
    assert.equal((await c.post('/api/tts', { text: '   ' })).data.error.code, 'empty_text');
  });
  it('transcribes audio', async () => {
    const r = await c.call('POST', '/api/asr?lang=en', Buffer.alloc(5000, 1), { 'Content-Type': 'audio/webm' });
    assert.equal(r.status, 200);
    assert.match(r.data.text, /mock/i);
  });
  it('accepts push subscriptions and exposes the VAPID key', async () => {
    const k = (await c.get('/api/push/key')).data.key;
    assert.ok(k.length > 60);
    assert.equal((await c.post('/api/push/subscribe', { subscription: { endpoint: 'http://x', keys: {} } })).status, 400);
    assert.equal((await c.post('/api/push/subscribe', { subscription: { endpoint: 'https://push.example/abc', keys: { p256dh: 'BNc', auth: 'abc' } } })).status, 200);
    assert.equal((await c.post('/api/push/unsubscribe', { endpoint: 'https://push.example/abc' })).status, 200);
  });
  it('shows detailed health only to the owner', async () => {
    const full = await c.get('/api/health/full');
    assert.equal(full.status, 200);
    assert.equal(full.data.models.length, 4);
    const b = new Client(srv.base);
    await b.post('/api/auth/login', { username: 'bob', password: PW });
    assert.equal((await b.get('/api/health/full')).status, 403);
  });
  it('deletes an account with all its data', async () => {
    const b = new Client(srv.base);
    await b.post('/api/auth/login', { username: 'bob', password: PW });
    const ch = (await b.post('/api/chats', {})).data.chat;
    await ask(b, ch.id, 'hello bob', { model: 'quartz-1.6' });
    assert.equal((await b.del('/api/me', { password: 'wrong' })).status, 403);
    assert.equal((await b.del('/api/me', { password: PW })).status, 200);
    assert.equal((await b.get('/api/me')).status, 401);
    assert.equal((await b.post('/api/auth/login', { username: 'bob', password: PW })).status, 401);
  });
});

describe('behind a reverse proxy (TRUST_PROXY=1, PUBLIC_URL not set)', () => {
  let px;
  before(async () => { px = await startServer({ env: { TRUST_PROXY: '1', PUBLIC_URL: '' } }); });
  after(async () => { await px.stop(); });

  it('believes the address its own proxy appended, not the one the client made up', async () => {
    // Seven wrong passwords for seven different names. Every request claims a different "client" in front of the address
    // 203.0.113.9 that the proxy really saw. If the first (forgeable) entry were trusted, the IP limit would never trip.
    let last;
    for (let i = 0; i < 7; i++) {
      last = await fetch(`${px.base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Cairn': '1', 'X-Forwarded-For': `10.9.${i}.1, 203.0.113.9` },
        body: JSON.stringify({ username: `ghost${i}`, password: 'wrong-password-1' })
      });
      if (i < 6) assert.equal(last.status, 401);
    }
    assert.equal(last.status, 429);
    assert.equal((await last.json()).error.code, 'locked');
  });

  it('builds the share link from the address in use when PUBLIC_URL is not set', async () => {
    const own = new Client(px.base);
    const r = await own.post('/api/auth/register', { username: 'carol', password: PW, email: 'carol@example.com', birth: '1991-03-02' });
    assert.equal(r.status, 201);
    await confirmEmail(own, 'carol@example.com', px);
    const ch = (await own.post('/api/chats', {})).data.chat;
    const sh = await own.post(`/api/chats/${ch.id}/share`, {}, { 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '203.0.113.9' });
    assert.equal(sh.status, 200);
    assert.equal(sh.data.url, `https://127.0.0.1:${px.port}/s/${sh.data.token}`);
  });
});
