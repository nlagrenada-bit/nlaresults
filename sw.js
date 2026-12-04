// sw.js - offline shell and result alerts (Web Push).
const VERSION = 'sn-v4.1.3';
const SHELL = [
  '/', '/index.html', '/css/app.css', '/js/config.js', '/js/app.js', '/js/core.js', '/js/data.js',
  '/js/engine.mjs', '/js/account.js', '/js/sponsors.js', '/js/predict-worker.mjs', '/js/vendor/supabase.js',
  '/assets/icons/icon-192.png', '/assets/icons/favicon-32.png', '/manifest.webmanifest',
  '/assets/fonts/big-shoulders-display-latin-800-normal.woff2',
  '/assets/fonts/big-shoulders-display-latin-900-normal.woff2',
  '/assets/fonts/atkinson-hyperlegible-latin-400-normal.woff2',
  '/assets/fonts/atkinson-hyperlegible-latin-700-normal.woff2',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Same-origin only. Pages and code: network first (always fresh), cache as backup.
// The big archive file: cache first, refreshed in the background.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/admin')) return;

  if (url.pathname.startsWith('/data/')) {
    e.respondWith(caches.open(VERSION).then(async (c) => {
      const hit = await c.match(e.request);
      const net = fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; }).catch(() => hit);
      return hit || net;
    }));
    return;
  }
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request).then(m => m || caches.match('/index.html'))));
});

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Spicy Numbers: new result', {
    body: d.body || 'A new result has been posted.',
    icon: '/assets/icons/icon-192.png',
    badge: '/assets/icons/icon-192.png',
    tag: d.tag || 'result',
    renotify: true,
    data: { url: d.url || '/#/results' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const target = new URL(e.notification.data?.url || '/#/results', self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const w of list) if (w.url.startsWith(self.location.origin)) { w.navigate(target); return w.focus(); }
    return self.clients.openWindow(target);
  }));
});
