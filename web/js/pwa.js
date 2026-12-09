// The service worker: registers it and applies updates without ever swapping scripts under a page somebody is reading.
// A new release is downloaded in the background as one complete set (see web/sw.js). It then takes over when the app is out of
// sight (the Android app in the background, a hidden tab); if the app is on screen, a small bar offers "Update" instead.
import { h, button } from './ui.js';
import { register, t } from './i18n.js';

register({
  en: { 'pwa.update': 'A new version of Cairn is ready.', 'pwa.reload': 'Update' },
  ru: { 'pwa.update': 'Доступна новая версия Cairn.', 'pwa.reload': 'Обновить' }
});

let reg = null;
let pill = null;
let hadController = false;
let lastCheck = Date.now();

const hidden = () => document.visibilityState === 'hidden';
function apply() { reg?.waiting?.postMessage({ type: 'skip-waiting' }); }

function offer() {
  if (pill?.isConnected) return;
  pill = h('div', { class: 'update-pill glass strong', role: 'status' }, h('span', null, t('pwa.update')),
    button(t('pwa.reload'), { variant: 'sm primary', onclick: () => { pill.remove(); apply(); } }));
  document.body.append(pill);
}

function waiting() {
  if (!reg?.waiting || !navigator.serviceWorker.controller) return;       // the very first install is not an update
  if (hidden()) apply(); else offer();
}

export function startServiceWorker() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) { hadController = true; return; }                  // the first worker claiming the page: nothing to reload
    location.reload();
  });
  navigator.serviceWorker.register('/sw.js', { scope: '/' }).then((r) => {
    reg = r;
    waiting();
    r.addEventListener('updatefound', () => {
      const w = r.installing;
      w?.addEventListener('statechange', () => { if (w.state === 'installed') waiting(); });
    });
  }).catch(() => { /* no service worker: the app works the same, only without the offline shell */ });
  document.addEventListener('visibilitychange', () => {
    if (hidden()) { if (reg?.waiting) waiting(); return; }
    if (Date.now() - lastCheck > 15 * 60_000) { lastCheck = Date.now(); reg?.update().catch(() => {}); }   // a long-open app looks for a new release now and then
  });
}
