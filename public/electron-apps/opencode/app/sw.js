// Service Worker for serving unpacked OpenCode Desktop v2.5.0 renderer files
// from CacheStorage under /electron-apps/opencode/app/.
const CACHE_NAME = 'vibeos-opencode-2.5.0';
const APP_PREFIX = '/electron-apps/opencode/app/';
const PASSTHROUGH = new Set([
  APP_PREFIX + 'sw.js',
  APP_PREFIX + 'boot.html',
]);

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'vibeos-sw-ping' && event.ports && event.ports[0]) {
    event.ports[0].postMessage({ ok: true, version: 'vibeos-opencode-sw' });
  }
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(APP_PREFIX)) return;
  if (PASSTHROUGH.has(url.pathname)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    let cached = await cache.match(url.pathname);
    if (!cached && (url.pathname === APP_PREFIX || url.pathname === APP_PREFIX + 'index.html')) {
      cached = await cache.match(APP_PREFIX + 'index.html');
    }
    if (cached) return cached;
    return fetch(event.request);
  })());
});
