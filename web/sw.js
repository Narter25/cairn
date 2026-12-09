/* Cairn service worker: the app shell kept on the device (so a repeat start needs no network round trips and the app opens
   offline), and push notifications. API calls, event streams and project previews are never cached or touched.

   The five lines marked below are rewritten by the server every time it sends this file (server/lib/shell.js). BUILD changes
   whenever any script, style or page changes, so a release always arrives as one complete, consistent set of files. */
const BUILD = 'dev';                       // @build
const STATIC = 'dev';                      // @static
const APP_FILES = ['/'];                   // @app-files
const STATIC_FILES = [];                   // @static-files
const APP = `cairn-app-${BUILD}`;          // pages, scripts, styles: replaced by every release
const FILES = `cairn-files-${STATIC}`;     // fonts and icons: kept until they themselves change

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const app = await caches.open(APP);
    // `reload` skips the browser's own cache: the set must be exactly what the server has now
    const results = await Promise.allSettled(APP_FILES.map((u) => app.add(new Request(u, { cache: 'reload' }))));
    if (results.some((r) => r.status === 'rejected')) { await caches.delete(APP); throw new Error('the app files could not all be downloaded'); }   // the old version stays in charge
    const files = await caches.open(FILES);
    await Promise.allSettled(STATIC_FILES.map(async (u) => { if (!(await files.match(u))) await files.add(u); }));
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) {
      const old = (k.startsWith('cairn-app-') && k !== APP) || (k.startsWith('cairn-files-') && k !== FILES) || k.startsWith('cairn-shell-');
      if (old) await caches.delete(k);
    }
    await self.clients.claim();
  })());
});

// A waiting version takes over only when the page says so (pwa.js does it when the app is out of sight): a page that is still
// open must not suddenly receive scripts from a newer release.
self.addEventListener('message', (e) => { if (e.data?.type === 'skip-waiting') self.skipWaiting(); });

async function fromCache(req, name) {
  const cache = await caches.open(name);
  const hit = await cache.match(req, { ignoreSearch: true });
  if (hit) return hit;
  const res = await fetch(req);                       // not part of the build (a new file): fetch it and remember it
  if (res.ok && res.type === 'basic') cache.put(req, res.clone());
  return res;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/preview/') || url.pathname === '/sw.js') return;
  if (req.mode === 'navigate') { e.respondWith(fromCache(new Request('/'), APP).catch(() => fetch(req))); return; }          // every deep link opens the cached shell
  if (/^\/(fonts|icons)\//.test(url.pathname)) e.respondWith(fromCache(req, FILES));
  else if (/^\/(js|css)\//.test(url.pathname) || /\.(svg|webmanifest)$/.test(url.pathname)) e.respondWith(fromCache(req, APP));
});

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (d.tag !== 'test' && wins.some((w) => w.visibilityState === 'visible' && w.focused)) return;   // the person is looking at the app: the page gives its own cue
    await self.registration.showNotification(d.title || 'Cairn', {
      body: d.body || '', tag: d.tag || 'cairn', icon: '/icons/icon-192.png', badge: '/icons/badge-96.png', data: { url: d.url || '/' }, renotify: !!d.tag && d.tag !== 'test'
    });
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) { if ('focus' in w) { await w.focus(); w.postMessage({ type: 'open', url }); return; } }
    await self.clients.openWindow(url);
  })());
});
