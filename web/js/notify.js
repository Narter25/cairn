// Notifications: Web Push through the service worker, a soft chime and a title marker while the page is in the background.
// Push needs a secure context (HTTPS, or localhost). Everything here degrades quietly when it is not available.
import { toast } from './ui.js';
import { t, register } from './i18n.js';
import { api } from './api.js';
import { S, on, setting, chatById, navigate } from './state.js';

register({
  en: { 'notify.ready': 'Reply ready: {title}', 'notify.ready_plain': 'Reply ready', 'notify.blocked': 'Notifications are blocked for this site. Allow them in the browser settings.', 'notify.no_key': 'Push is not set up on the server.', 'notify.test_body': 'This is a test notification.' },
  ru: { 'notify.ready': 'Ответ готов: {title}', 'notify.ready_plain': 'Ответ готов', 'notify.blocked': 'Уведомления для этого сайта заблокированы. Разрешите их в настройках браузера.', 'notify.no_key': 'Push-уведомления не настроены на сервере.', 'notify.test_body': 'Это тестовое уведомление.' }
});

// ── the Android app ──
// An Android web view has no Web Push, so the app shell shows the notification instead. The page tells it with one console line
// ("cairn:…", read only from our own scripts); the shell shows it while the app is in the background. Shells older than 1.1.0 cannot.
const appVersion = /CairnApp\/(\d+)\.(\d+)/.exec(navigator.userAgent);
export const inApp = Boolean(appVersion);
export const appCanNotify = inApp && (Number(appVersion[1]) > 1 || Number(appVersion[2]) >= 1);
const signal = (line) => { try { console.info(`cairn:${line}`); } catch { /* ignore */ } };
const inBackground = () => document.visibilityState === 'hidden' || window.__cairnBg === true;
const notifyApp = (body) => signal(`reply:${JSON.stringify({ t: 'Cairn', b: String(body).slice(0, 140) })}`);
const askApp = () => { if (appCanNotify && setting('notifyPush') !== false) signal('notify:ask'); };

const localError = (message) => Object.assign(new Error(message), { local: message });
let subscribed = false;

export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
/** 'unsupported' | 'insecure' | 'blocked' | 'on' | 'off' (call refreshPushState() first to learn about an existing subscription). */
export function pushState() {
  if (inApp) return appCanNotify ? (subscribed ? 'on' : 'off') : 'app_old';
  if (!window.isSecureContext) return 'insecure';
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  return subscribed ? 'on' : 'off';
}
async function registration() {
  if (!('serviceWorker' in navigator)) return null;
  const reg = await navigator.serviceWorker.getRegistration('/') || await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  return reg.active ? reg : navigator.serviceWorker.ready;
}
export async function refreshPushState() {
  if (inApp) { subscribed = setting('notifyPush') !== false; return pushState(); }
  try { const reg = pushSupported() && window.isSecureContext ? await registration() : null; subscribed = !!(await reg?.pushManager?.getSubscription()); } catch { subscribed = false; }
  return pushState();
}
const b64ToBytes = (s) => { const p = '='.repeat((4 - (s.length % 4)) % 4); const raw = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(raw, (c) => c.charCodeAt(0)); };

/** Ask for permission, subscribe and tell the server. Throws an Error with `.local` (a readable message) on failure. */
export async function enablePush() {
  if (inApp) { signal('notify:ask!'); subscribed = true; return true; }      // the app asks Android for its permission
  if (!window.isSecureContext) throw localError(t('notify.blocked'));
  if (!pushSupported()) throw localError(t('notify.blocked'));
  const perm = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
  if (perm !== 'granted') throw localError(t('notify.blocked'));
  const reg = await registration();
  const { key } = await api.get('/api/push/key');
  if (!key) throw localError(t('notify.no_key'));
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
  await api.post('/api/push/subscribe', { subscription: sub.toJSON() });
  subscribed = true;
  return true;
}
export async function disablePush() {
  if (inApp) { signal('notify:clear'); subscribed = false; return; }
  try {
    const reg = await registration(); const sub = await reg?.pushManager?.getSubscription();
    if (sub) { await api.post('/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe().catch(() => {}); }
  } catch { /* ignore */ }
  subscribed = false;
}
export function sendTestPush() {
  if (inApp) { setTimeout(() => notifyApp(t('notify.test_body')), 5000); return Promise.resolve({ app: true }); }   // time to switch to another app
  return api.post('/api/push/test');
}

// ── in-page cues ──
let actx = null;
export function primeChime() {
  if (setting('notifySound') === false) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) { actx ||= new AC(); actx.resume?.().catch(() => {}); }
  } catch { /* sound is optional */ }
}

export function timerAlert(text) {
  toast(text, { ms: 9000 });
  if (setting('notifySound') !== false) chime();
  if (!inBackground()) return;
  markTitle();
  if (setting('notifyPush') === false) return;
  if (appCanNotify) notifyApp(text);
  else if (pushSupported() && Notification.permission === 'granted') {
    registration().then(reg => reg?.showNotification('Cairn', { body: text, tag: 'cairn-timer', icon: '/icons/icon-192.png' })).catch(() => {});
  }
}

function chime() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
    actx ||= new AC(); actx.resume?.();
    const now = actx.currentTime;
    [[659.25, 0], [880, 0.13]].forEach(([f, at]) => {
      const o = actx.createOscillator(); const g = actx.createGain();
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, now + at); g.gain.exponentialRampToValueAtTime(0.07, now + at + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, now + at + 0.34);
      o.connect(g); g.connect(actx.destination); o.start(now + at); o.stop(now + at + 0.4);
    });
  } catch { /* ignore */ }
}
const MARK = '● ';
const markTitle = () => { if (!document.title.startsWith(MARK)) document.title = MARK + document.title; };
const clearMark = () => { if (document.visibilityState === 'visible' && document.title.startsWith(MARK)) document.title = document.title.slice(MARK.length); };

function onRun(d = {}) {
  if (d.status !== 'finished') return;
  const hidden = inBackground();
  const open = S.route?.name === 'chat' && S.route.id === d.chatId;
  if (open && !hidden) return;                                        // the person is reading it right now
  const title = chatById(d.chatId)?.title;
  const text = title ? t('notify.ready', { title }) : t('notify.ready_plain');
  if (hidden) {
    markTitle();
    if (appCanNotify && setting('notifyPush') !== false && d.ok !== false) notifyApp(text);
  } else toast(text, { type: d.ok === false ? 'error' : 'success' });
  if (setting('notifySound') !== false && d.ok !== false) chime();
}

async function syncSubscription() {
  try {
    if (!pushSupported() || !window.isSecureContext) return;
    const state = await refreshPushState();
    if (setting('notifyPush') === false) { if (state === 'on') await disablePush(); return; }
    const reg = await registration(); const sub = await reg.pushManager.getSubscription();
    if (sub) api.post('/api/push/subscribe', { subscription: sub.toJSON() }).catch(() => {});          // keep the server's copy fresh
    else if (Notification.permission === 'granted') enablePush().catch(() => {});                        // came back after the subscription expired
  } catch { /* ignore */ }
}

export function initNotifications() {
  if (inApp) { on('signed-in', askApp); if (S.user) askApp(); }
  if (!inApp && 'serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.ready.then(syncSubscription).catch(() => {});             // pwa.js registers the worker
    navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.type === 'open' && typeof e.data.url === 'string' && e.data.url.startsWith('/')) navigate(e.data.url); });
  }
  on('run', onRun);
  document.addEventListener('visibilitychange', clearMark);
  addEventListener('focus', clearMark);
}
