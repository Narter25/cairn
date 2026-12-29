#!/usr/bin/env node
// Cairn server: static web client + JSON/SSE API. Zero npm dependencies (Node >= 20).
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { cfg, ROOT, brand, providers, providerKeys, misshapenKeys, envConflicts, modelsConfig } from './config.js';
import { Router, serveStatic, send, json, sendError, assertSameOrigin, notFound, unauthorized, HttpError } from './lib/http.js';
import * as auth from './lib/auth.js';
import * as chats from './lib/chats.js';
import * as runs from './lib/runs.js';
import * as files from './lib/files.js';
import * as push from './lib/push.js';
import * as limits from './lib/limits.js';
import * as voice from './lib/voice.js';
import { deleteUserProjects } from './lib/project.js';
import { flushAll } from './lib/store.js';
import { gcUploads } from './lib/maintenance.js';
import { mailConfigured } from './lib/mail.js';
import { searchBackends } from './lib/search.js';
import * as account from './routes/account.js';
import * as chatRoutes from './routes/chats.js';
import * as media from './routes/media.js';
import * as billingRoutes from './routes/billing.js';
import * as billing from './lib/billing.js';
import * as bot from './lib/bot.js';
import { serviceWorkerSource } from './lib/shell.js';

const WEB = path.join(ROOT, 'web');

// ───────────── routes ─────────────
const router = new Router();
account.register(router);
chatRoutes.register(router);
media.register(router);
billingRoutes.register(router);

// deleting an account removes everything that belongs to it
auth.onUserDeleted(async (uid) => {
  for (const c of chats.listChats(uid)) await runs.abortChat(uid, c.id);
  await chats.deleteUserChats(uid);
  await deleteUserProjects(uid);
  await files.removeUserFiles(uid);
  limits.dropUser(uid);
  push.dropUserPush(uid);
  await billing.dropUser(uid);
});

async function handleApi(req, res, url) {
  const method = req.method === 'HEAD' ? 'GET' : req.method;
  const m = router.match(method, url.pathname);
  if (!m) throw notFound('Unknown endpoint');
  const mode = m.route.opts.auth || 'required';
  if (!url.pathname.startsWith('/preview/') && m.route.opts.csrf !== false) assertSameOrigin(req);     // csrf: false is only for the Telegram webhook, which proves itself with a secret
  let session = null;
  if (mode !== 'none') {
    session = auth.sessionFromReq(req);
    if (!session && mode === 'required') throw unauthorized();
    // E-mail confirmation is mandatory: until the address is confirmed an account can only confirm it, change it, sign out or be deleted
    // (the routes marked `unverified: true`). Every route added later is closed to unconfirmed accounts unless it says otherwise.
    if (session && mode === 'required' && !session.user.emailVerified && !m.route.opts.unverified) throw new HttpError(403, 'email_unverified', 'Confirm your e-mail address to use your account');
  }
  await m.route.handler(req, res, { params: m.params, url, query: url.searchParams, user: session?.user || null, session });
}

async function handleStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'method_not_allowed', 'Method not allowed');
  if (url.pathname === '/sw.js') {                              // the worker is sent with the id of the current build written into it (lib/shell.js)
    const body = serviceWorkerSource(WEB);
    return send(res, 200, req.method === 'HEAD' ? null : body, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/' });
  }
  const p = url.pathname === '/' ? '/index.html' : url.pathname;
  const served = await serveStatic(req, res, WEB, p);
  if (served !== false) return;
  // deep links (/c/<chat>, /s/<share>) open the single-page app
  if (!/\.[A-Za-z0-9]{1,8}$/.test(p) && /text\/html|\*\/\*/.test(req.headers.accept || '*/*')) {
    if ((await serveStatic(req, res, WEB, '/index.html')) !== false) return;
  }
  send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
}

async function handle(req, res) {
  let url;
  try { url = new URL(req.url, 'http://local'); } catch { return send(res, 400, 'Bad request'); }
  try {
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/preview/')) await handleApi(req, res, url);
    else await handleStatic(req, res, url);
  } catch (e) {
    if (res.headersSent) { try { res.end(); } catch { /* ignore */ } if (!(e instanceof HttpError)) console.error('[error]', e); return; }
    sendError(res, e);
  }
}

// ───────────── start-up report ─────────────
function report() {
  const ok = (b) => (b ? '✓' : '✗');
  const lines = [];
  lines.push(`\n${brand.assistant} by ${brand.company}  —  http${cfg.tls.cert ? 's' : ''}://${cfg.host}:${cfg.port}   (public address: ${cfg.publicUrl})`);
  const provs = Object.entries(providers).map(([k, v]) => `${v.label || k} ${ok(providerKeys(k).length)}`);
  lines.push(`Providers : ${provs.join('   ')}`);
  for (const m of limits.models) {
    const live = m.chain.filter(e => providerKeys(e.provider).length);
    lines.push(`  ${limits.displayName(m).padEnd(12)} ${ok(live.length)} ${live.length ? `${live.length}/${m.chain.length} engines usable (limit ${limits.limitFor(m.id)} msgs / ${modelsConfig.windowHours} h)` : 'no provider key for this model yet'}`);
  }
  lines.push(`E-mail    : ${ok(mailConfigured())} ${mailConfigured() ? cfg.mail.transport : 'NOT configured: password recovery and sign-in notices will not work'}`);
  lines.push(`Voice     : speech ${ok(voice.ttsAvailable())} (Fish Audio)   recognition ${ok(voice.asrAvailable())}`);
  lines.push(`Search    : ${searchBackends().map(([n]) => n).join(', ')}`);
  lines.push(`Billing   : ${billing.enabled() ? `✓ Telegram Stars via @${cfg.telegram.username} (plans: ${billing.plans.map(p => p.name).join(', ')}; owner chat ${cfg.telegram.adminId ? 'set' : 'NOT set'})` : '✗ off: every model is free (set TELEGRAM_BOT_TOKEN, TELEGRAM_BOT_USERNAME and TELEGRAM_WEBHOOK_SECRET to sell plans, docs/BILLING.md)'}`);
  lines.push(`Tools     : pdftotext ${ok(files.tools.pdftotext)}   pdftoppm ${ok(files.tools.pdftoppm)}   termux-notify ${ok(push.termuxAvailable())}`);
  lines.push(`Data      : ${cfg.dataDir}`);
  for (const x of misshapenKeys()) lines.push(`WARNING   : ${x.env} is set but is not a key (spaces or non-Latin characters, e.g. a placeholder). It is ignored: put the real key in .env or clear the line.`);
  const conflicts = envConflicts();
  if (conflicts.shadowed.length) lines.push(`WARNING   : ${conflicts.shadowed.join(', ')} ${conflicts.shadowed.length > 1 ? 'are' : 'is'} also in .env, but the value already in the environment (an export in the shell or ~/.bashrc) is used, not the file's. To use .env: unset ${conflicts.shadowed.join(' ')}   (docs/TROUBLESHOOTING.md)`);
  if (conflicts.duplicated.length) lines.push(`WARNING   : ${conflicts.duplicated.join(', ')} ${conflicts.duplicated.length > 1 ? 'appear' : 'appears'} more than once in .env with different values; only the first line counts. Delete the extra lines.`);
  if (cfg.host !== '127.0.0.1' && cfg.host !== 'localhost' && !cfg.tls.cert && !/^https:/.test(cfg.publicUrl)) lines.push('WARNING   : the server is reachable from the network without HTTPS. Put a TLS tunnel/proxy in front (docs/TERMUX.md).');
  if (!limits.models.some(anyConfigured)) lines.push('WARNING   : no model has a provider key. Copy .env.example to .env and add keys (docs/PROVIDERS.md), then run: npm run doctor');
  console.log(lines.join('\n') + '\n');
}
const anyConfigured = (m) => m.chain.some(e => providerKeys(e.provider).length);

// ───────────── boot ─────────────
await limits.flushLimits();
await auth.upgradeSelections17(limits.models, chats.upgradeIndex);
await auth.upgradeDefaults18(limits.models);
const recovered = runs.recover();
if (recovered) await limits.flushLimits();
async function expire() {
  chats.expireShares();
  for (const {id:uid} of auth.allUsers()) for (const c of chats.listChats(uid))
    if (c.temporary && c.expires <= Date.now()) await chatRoutes.removeChat(uid,c.id);
}
await expire();
setInterval(()=>expire().catch(e=>console.warn(e.message)),60000).unref();
if (recovered) console.log(`[boot] ${recovered} interrupted run(s) were marked as stopped`);

const handler = (req, res) => { handle(req, res); };
const server = cfg.tls.cert && cfg.tls.key
  ? https.createServer({ cert: fs.readFileSync(cfg.tls.cert), key: fs.readFileSync(cfg.tls.key) }, handler)
  : http.createServer(handler);
server.requestTimeout = 15 * 60_000;
server.headersTimeout = 30_000;
server.keepAliveTimeout = 65_000;
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`\nPort ${cfg.port} is already in use. Another copy of the server may be running (try: pkill -f "node server/index.js"), or change PORT in .env.\n`);
  else console.error(e);
  process.exit(1);
});
server.listen(cfg.port, cfg.host, () => { report(); });

// payments the webhook could not deliver (the host was asleep, a request was lost) are found in Telegram's own list
if (billing.enabled()) {
  setTimeout(() => billing.reconcileIfStale().then(async (r) => {
    for (const x of r.results || []) await bot.announce(x, x.order?.tg, x.chargeId);
    if (r.credited) console.log(`[billing] ${r.credited} payment(s) found at Telegram and credited`);
  }).catch((e) => console.warn(`[billing] catch-up skipped: ${e.message}`)), 8_000).unref();
}

const gc = () => gcUploads().then(n => { if (n) console.log(`[gc] removed ${n} unused upload(s)`); }).catch(() => {});
setTimeout(gc, 5 * 60_000).unref();
setInterval(gc, 24 * 3600_000).unref();

// ───────────── shutdown ─────────────
let closing = false;
async function shutdown(sig) {
  if (closing) return;
  closing = true;
  console.log(`\n[${sig}] shutting down…`);
  server.close();
  await runs.shutdown(4000);
  await flushAll();
  await auth.flushAuth();
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (e) => console.error('[unhandled]', e));
process.on('uncaughtException', (e) => { console.error('[uncaught]', e); });
