/* Cairn service worker: push notifications and a small offline shell.
   API calls, event streams and project previews are never cached or touched. */
const VERSION = 'v1';
const CACHE = `cairn-shell-${VERSION}`;
const SHELL = ['/', '/favicon.svg', '/manifest.webmanifest', '/icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('cairn-shell-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

async function networkFirst(req, key) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(key || req, res.clone());
    return res;
  } catch {
    return (await cache.match(key || req)) || (await cache.match(req)) || Response.error();
  }
}
async function cacheFirst(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/preview/') || url.pathname === '/sw.js') return;
  if (req.mode === 'navigate') { e.respondWith(networkFirst(req, '/')); return; }               // any deep link falls back to the cached shell
  if (/^\/(fonts|icons)\//.test(url.pathname)) e.respondWith(cacheFirst(req));
  else if (/^\/(js|css)\//.test(url.pathname) || /\.(svg|webmanifest)$/.test(url.pathname)) e.respondWith(networkFirst(req));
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
