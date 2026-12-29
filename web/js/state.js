// Application state + a tiny event bus. No framework: views read `S`, subscribe with on(), and change
// state only through the functions below so that every view hears about it.
import { api, onUnauthorized, userStream, startPresence, stopPresence } from './api.js';
import { setLang, errorText, getLang } from './i18n.js';
import { store, toast } from './ui.js';

// ───────────── event bus ─────────────
const bus = new Map();
/** on('chats', fn) → unsubscribe. Events: user, settings, models, quota, chats, chat:<id>, runs, run, route, stream, signed-in, signed-out, tick, sidebar */
export function on(event, fn) {
  let set = bus.get(event);
  if (!set) bus.set(event, (set = new Set()));
  set.add(fn);
  return () => set.delete(fn);
}
export function emit(event, data) {
  for (const fn of [...(bus.get(event) || [])]) { try { fn(data); } catch (e) { console.error(`[bus:${event}]`, e); } }
}

// ───────────── state ─────────────
export const S = {
  ready: false,
  app: { version: '', assistant: 'Cairn', company: 'Fieldstone Labs', tagline: '' },
  user: null,                 // public user (see docs/API.md) or null when signed out
  models: [],                 // [{ id, family, name, version, label, tier, mohs, tagline, about, efforts, defaultEffort, limit, vision, configured }]
  previousModels: [],
  defaultModel: 'quartz-1.8',
  windowHours: 5,
  quota: {},                  // modelId → { model, limit, used, remaining, resetsAt, windowMs }
  features: { tts: false, asr: false, mail: false, registration: true, minAge: 13, maxUploadMb: 25, push: true },
  billing: { enabled: false },   // paid plans: { enabled, bot, plans, families, active, locked, sub, owner } (see docs/API.md)
  vapidKey: null,
  chats: [],                  // sidebar list, pinned first then newest first
  chatsLoaded: false,
  runs: new Map(),            // chatId → runId for runs that are active on the server right now
  stream: 'open',             // 'open' | 'down' (account event stream)
  codeMail: null,             // what became of the confirmation e-mail sent at sign-up: 'sent' | 'failed' | 'limit' | 'off' | null
  route: { name: 'home' },    // { name: 'home' } | { name: 'chat', id } | { name: 'artifacts' } | { name: 'shared', token }
  sidebarOpen: false,
  openProject: null           // one-shot intent: id of the chat whose project panel the chat view opens (on the preview tab) when it mounts
};

export const DEFAULT_SETTINGS = {
  lang: 'en', theme: 'auto', glass: true, chatBackground: true, voiceId: null, voiceName: null, voiceSpeed: 1, notifyPush: true, notifySound: true,
  model: 'quartz-1.8', effort: 'auto', autoSearch: true, perf: 'auto', voiceAutoSend: true, enterSends: 'auto', replyFont: 'serif'
};

export const settings = () => ({ ...DEFAULT_SETTINGS, ...(S.user?.settings || {}) });
export const setting = (key) => settings()[key];

export function reportError(e, { fallback } = {}) {
  if (e?.name === 'AbortError') return;
  toast(errorText(e) || fallback || '', { type: 'error', ms: 5200 });
}

// ───────────── appearance (theme, Liquid Glass, performance mode, language) ─────────────
const lowEndDevice = () => {
  try {
    if (matchMedia('(prefers-reduced-transparency: reduce)').matches) return true;
    if (navigator.deviceMemory && navigator.deviceMemory <= 2) return true;
    if (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 2) return true;
  } catch { /* ignore */ }
  return store.get('cairn.slow', false) === true;       // set by the frame-rate watch below
};

/** Applies theme / glass / perf / language from the user's settings (or the remembered ones when signed out). */
export function applyAppearance() {
  const root = document.documentElement;
  const s = S.user ? settings() : { ...DEFAULT_SETTINGS, lang: store.get('cairn.lang', 'en'), theme: store.get('cairn.theme', 'auto'), glass: store.get('cairn.glass', true), perf: store.get('cairn.perf', 'auto'), replyFont: store.get('cairn.font', 'serif') };
  if (S.user) { store.set('cairn.lang', s.lang); store.set('cairn.theme', s.theme); store.set('cairn.glass', s.glass); store.set('cairn.perf', s.perf); store.set('cairn.font', s.replyFont); }
  if (s.theme === 'light' || s.theme === 'dark') root.dataset.theme = s.theme; else delete root.dataset.theme;
  root.dataset.chatBackground = s.chatBackground === false ? 'off' : 'on';
  root.dataset.glass = s.glass === false ? 'off' : 'on';
  if (s.replyFont === 'sans') root.dataset.font = 'sans'; else delete root.dataset.font;
  if (s.perf === 'on' || (s.perf === 'auto' && lowEndDevice())) root.dataset.perf = 'low'; else delete root.dataset.perf;
  setLang(s.lang === 'ru' ? 'ru' : 'en');
  requestAnimationFrame(syncThemeColor);
}
const IN_APP = /CairnApp\//.test(navigator.userAgent);
let barTheme = '';
function syncThemeColor() {
  let m = document.querySelector('meta[name="theme-color"]:not([media])');
  if (!m) { m = document.createElement('meta'); m.name = 'theme-color'; document.head.append(m); }
  document.querySelectorAll('meta[name="theme-color"][media]').forEach(x => x.remove());
  const bg = getComputedStyle(document.body).backgroundColor || '#F5F6F8';
  m.content = bg;
  if (IN_APP) {                                       // the Android app draws its status/navigation bar icons dark or light to match
    const [r, g, b] = (bg.match(/[\d.]+/g) || [245, 246, 248]).map(Number);
    const mode = 0.299 * r + 0.587 * g + 0.114 * b > 150 ? 'light' : 'dark';
    if (mode !== barTheme) { barTheme = mode; try { console.info(`cairn:theme:${mode}`); } catch { /* ignore */ } }
  }
}
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => requestAnimationFrame(syncThemeColor));

/**
 * In "auto" performance mode the app measures its own frame rate for a few seconds after start (the logo and
 * the sign-in glass are animating then). A phone that cannot keep ~40 fps switches to reduced effects and
 * remembers it; the user can still force full effects in Settings → Appearance.
 */
export function watchFramerate() {
  if (store.get('cairn.slow', null) !== null || document.documentElement.dataset.perf === 'low') return;
  const dts = []; let last = 0; const t0 = performance.now();
  const step = (now) => {
    if (document.visibilityState !== 'visible') { last = 0; return requestAnimationFrame(step); }
    if (last) dts.push(now - last);
    last = now;
    if (now - t0 < 3500) return requestAnimationFrame(step);
    dts.sort((a, b) => a - b);
    const med = dts[Math.floor(dts.length / 2)] || 16;
    const slow = dts.length > 40 && med > 26;
    store.set('cairn.slow', slow);
    if (slow && settings().perf === 'auto') applyAppearance();
  };
  requestAnimationFrame(step);
}

// ───────────── payload from the server ─────────────
/** Applies the response of /api/session, /api/me, login and register. */
export function applyPayload(p) {
  if (p.app) S.app = { ...S.app, ...p.app };
  if ('user' in p) S.user = p.user;
  if (p.models) { S.models = p.models; S.previousModels = p.previousModels || []; }
  if (p.defaultModel) S.defaultModel = p.defaultModel;
  if (p.windowHours) S.windowHours = p.windowHours;
  if (p.quota !== undefined) S.quota = p.quota || {};
  if (p.features) S.features = { ...S.features, ...p.features };
  if (p.billing) S.billing = p.billing;
  if ('vapidKey' in p) S.vapidKey = p.vapidKey;
  applyAppearance();
  emit('user', S.user); emit('models', S.models); emit('quota', S.quota); emit('billing', S.billing);
}
export function setBilling(b) { S.billing = b?.enabled ? b : { enabled: false }; emit('billing', S.billing); }
/** Responses shaped { user } (profile, avatar, e-mail confirmation). */
export function mergeUser(user) { S.user = user; applyAppearance(); emit('user', S.user); }

let saveTimer=0, pendingSettings={}, waiters=[], saveChain=Promise.resolve();
/** Optimistic: the change is visible at once, saved after a short pause. Returns a promise for the save. */
export function updateSettings(patch) {
  if (S.user) S.user = { ...S.user, settings: { ...settings(), ...patch } };
  else for (const [k, v] of Object.entries(patch)) store.set(`cairn.${k}`, v);
  applyAppearance();
  emit('settings', patch);
  if (!S.user) return Promise.resolve();
  pendingSettings = { ...pendingSettings, ...patch };
  clearTimeout(saveTimer);
  const uid=S.user.id;
  const result=new Promise(resolve=>waiters.push(resolve));
  saveTimer=setTimeout(()=>{
    const body=pendingSettings, group=waiters;
    pendingSettings={}; waiters=[];
    saveChain=saveChain.then(async()=>{
      if (S.user?.id!==uid) return;
      try {
        const grantsOptional = Array.isArray(body.providers) &&
          S.features?.channels?.some(c=>c.optIn && body.providers.includes(c.id));
        const r=await api.patch('/api/me/settings',grantsOptional ? {...body,confirmOptional:true} : body);
        if (S.user?.id===uid && r.models && !('providers' in pendingSettings)) {
          S.models = r.models; S.previousModels = r.previousModels || [];
          emit('models',S.models);
        }
        if (S.user?.id===uid && !Object.keys(pendingSettings).length) S.user={...S.user,settings:{...S.user.settings,...r.settings}};
      } catch(e) { if (S.user?.id===uid) reportError(e); }
    }).finally(()=>group.forEach(fn=>fn()));
  },250);
  return result;
}

// ───────────── models and quota ─────────────
export const modelById = (id) => S.models.find(m => m.id === id) || S.previousModels.find(m => m.id === id) || null;
export function modelLabel(id) {
  const old = /^(opal|quartz|topaz|sapphire)-(1(?:\.[567])?)$/.exec(id);
  return modelById(id)?.label || (old ? old[1][0].toUpperCase() + old[1].slice(1) + ' ' + old[2] : id ? 'Cairn' : '');
}
/** A model that needs a paid plan this account has not got (always false while the server has no payment bot). */
export const modelLocked = (m) => Boolean(m && S.billing?.enabled && S.billing.locked?.[m.family || m.id]);
/** The cheapest plan that opens a model family, or null. */
export const planForFamily = (family) => (S.billing?.plans || []).filter(p => p.unlocks.includes(family)).sort((a, b) => a.prices.month - b.prices.month)[0] || null;
export function setQuota(q) {
  if (!q || !q.model) return;
  const family = modelById(q.model)?.family;
  const quota = { ...S.quota, [q.model]: q };
  if (family) for (const m of [...S.models, ...S.previousModels]) {
    if (m.family === family) quota[m.id] = { ...q, model: m.id };
  }
  S.quota = quota;
  emit('quota', S.quota);
}
/** What the UI shows for a model: handles a window that has already ended (the server refreshes lazily). */
export function quotaView(modelId, now = Date.now()) {
  const q = S.quota[modelId];
  const limit = q?.limit ?? modelById(modelId)?.limit ?? 0;
  if (!q || (q.resetsAt && now >= q.resetsAt)) return { limit, used: 0, remaining: limit, resetsAt: null, blocked: limit <= 0 };
  return { limit, used: q.used, remaining: q.remaining, resetsAt: q.resetsAt, blocked: q.remaining <= 0 };
}
/** The model for the next message: the chat's own, else the user's default. */
export function currentModelId(chat) {
  const id = chat?.model || settings().model || S.defaultModel;
  if (modelById(id)) return id;
  // Old chats and saved preferences follow the family when its version is retired.
  const family = id?.replace(/-[\d.]+$/, '');
  const active = S.models.filter(m => m.family === family)
    .sort((a, b) => b.version.localeCompare(a.version, 'en', { numeric: true }))[0];
  return active?.id || (modelById(S.defaultModel) ? S.defaultModel : S.models[0]?.id);
}
export function currentEffort(modelId, chat) {
  const m = modelById(modelId);
  const e = chat?.effort || settings().effort || 'auto';
  return m?.efforts?.includes(e) ? e : 'auto';
}

// ───────────── chat list ─────────────
const rank = (a, b) => (!!a.pinned !== !!b.pinned ? (a.pinned ? -1 : 1) : b.updatedAt - a.updatedAt);
export const chatById = (id) => S.chats.find(c => c.id === id) || null;

export function setChats(list) {
  S.chats = [...list].sort(rank);
  S.chatsLoaded = true;
  for (const c of S.chats) trackRun(c);
  emit('chats');
}
export function upsertChat(c) {
  const i = S.chats.findIndex(x => x.id === c.id);
  if (i < 0) S.chats.push(c); else S.chats[i] = { ...S.chats[i], ...c };
  S.chats.sort(rank);
  trackRun(c);
  emit('chats', { id: c.id });
  emit(`chat:${c.id}`, chatById(c.id));
}
export function removeChat(id) {
  S.chats = S.chats.filter(c => c.id !== id);
  S.runs.delete(id);
  emit('chats', { id, removed: true });
  emit(`chat:${id}`, null);
  emit('runs');
  if (S.route.name === 'chat' && S.route.id === id) navigate('/', { replace: true });
}
function trackRun(c) {
  if (!c.running && S.runs.has(c.id)) { S.runs.delete(c.id); emit('runs'); }
}
export async function refreshChats() {
  const r = await api.get('/api/chats');
  setChats(r.chats);
}
export const isRunning = (chatId) => S.runs.has(chatId) || !!chatById(chatId)?.running;
export const runIdOf = (chatId) => S.runs.get(chatId) || null;

// ───────────── navigation (History API; the server falls back to index.html for /c/<id> and /s/<token>) ─────────────
export function parseRoute(path = location.pathname) {
  let m;
  if ((m = /^\/c\/([A-Za-z0-9_-]+)\/?$/.exec(path))) return { name: 'chat', id: m[1] };
  if ((m = /^\/s\/([A-Za-z0-9_-]+)\/?$/.exec(path))) return { name: 'shared', token: m[1] };
  if (/^\/artifacts\/?$/.test(path)) return { name: 'artifacts' };
  return { name: 'home' };
}
/** The Artifacts screen asks for a chat's project to be opened; the chat view takes the request once, when it mounts (it only hears 'project:open' after that). */
export function openProjectOf(chatId) { S.openProject = chatId; }
export function takeProjectIntent(chatId) {
  const hit = S.openProject === chatId;
  S.openProject = null;
  return hit;
}
export function navigate(path, { replace = false } = {}) {
  if (path !== location.pathname + location.search) history[replace ? 'replaceState' : 'pushState']({}, '', path);
  S.route = parseRoute(location.pathname);
  emit('route', S.route);
}
addEventListener('popstate', () => { S.route = parseRoute(location.pathname); emit('route', S.route); });
export function setSidebar(open) { S.sidebarOpen = !!open; document.documentElement.classList.toggle('sidebar-open', S.sidebarOpen); emit('sidebar', S.sidebarOpen); }

// ───────────── live account stream ─────────────
let streamHandle = null;
function connectStream() {
  streamHandle?.close();
  streamHandle = userStream({
    hello: (d) => { S.runs = new Map((d.running || []).map(r => [r.chatId, r.runId])); if (d.quota) { S.quota = d.quota; emit('quota', S.quota); } emit('runs'); },
    chat: (c) => upsertChat(c),
    'chat-deleted': ({ id }) => removeChat(id),
    run: (d) => {
      if (d.status === 'started') S.runs.set(d.chatId, d.runId); else S.runs.delete(d.chatId);
      emit('runs'); emit('run', d);
    },
    quota: (q) => setQuota(q),
    billing: (b) => setBilling(b),
    state: (s) => { S.stream = s === 'down' ? 'down' : 'open'; emit('stream', S.stream); if (s === 'reopened') refreshChats().catch(() => {}); }
  });
}

// ───────────── session lifecycle ─────────────
const minute = setInterval(() => emit('tick', Date.now()), 30_000); void minute;
let live = false;
/** The event stream, presence and chat list belong to an account with a confirmed e-mail address; the server refuses them to any other. */
function startLive() {
  if (live || !S.user || !S.user.emailVerified) return;
  live = true;
  connectStream();
  startPresence();
  refreshChats().catch(reportError);
}
function afterSignIn() {
  startLive();
  emit('signed-in', S.user);
}
/** The address was confirmed (the code was accepted): the account is unlocked, so open the app. */
export function emailConfirmed(user) { S.codeMail = null; mergeUser(user); afterSignIn(); }
function afterSignOut(expired = false) {
  clearTimeout(saveTimer); pendingSettings={}; waiters.splice(0).forEach(fn=>fn());
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith('cairn.draft.')) localStorage.removeItem(key);
    delete window.__cairnEarly;
    navigator.serviceWorker?.getRegistration()?.then(reg=>reg?.getNotifications?.()).then(items=>items?.forEach(n=>n.close())).catch(()=>{});
  } catch { /* storage disabled */ }
  live = false; S.codeMail = null;
  streamHandle?.close(); streamHandle = null;
  stopPresence();
  S.chats = []; S.chatsLoaded = false; S.runs = new Map(); S.quota = {}; S.billing = { enabled: false };
  setSidebar(false);
  emit('chats'); emit('runs');
  emit('signed-out', { expired });
}
onUnauthorized(() => { if (S.user) { S.user = null; applyAppearance(); afterSignOut(true); } });

/** First call at start-up. Resolves when the session state is known (signed in or not). */
export async function boot() {
  S.route = parseRoute();
  applyAppearance();
  try { applyPayload(await api.get('/api/session', { silent401: true })); }
  catch (e) { if (e.code !== 'network') throw e; }
  S.ready = true;
  // A list fetched before sign-in or verification belongs to an anonymous or locked session.
  if (!S.user?.emailVerified && window.__cairnEarly) delete window.__cairnEarly['/api/chats'];
  if (S.user) afterSignIn();
  watchFramerate();
  return S.user;
}
export async function signIn(username, password, factor, captcha) {
  applyPayload(await api.post('/api/auth/login', { username, password, factor, captcha }));
  afterSignIn();
}
export async function signUp({ username, password, email, birth, captcha }) {
  const r = await api.post('/api/auth/register', { username, password, email, birth, captcha, lang: getLang() });
  applyPayload(r);
  S.codeMail = r.codeMail || null;
  afterSignIn();
}
export async function signOut() {
  try { await (await import('./notify.js')).disablePush(); } catch { /* push not supported */ }
  try { await api.post('/api/auth/logout'); }
  catch(e) { if (e.status!==401) { reportError(e); return; } }
  S.user = null;
  applyAppearance();
  afterSignOut(false);
  navigate('/', { replace: true });
}
