// Service Worker for serving OpenCode Desktop v2.5.0 renderer files on demand
// from the host's in-memory ASAR archive via MessagePort, with lazy CacheStorage.
const CACHE_NAME = 'vibeos-opencode-2.5.0';
const APP_PREFIX = '/electron-apps/opencode/app/';
const PASSTHROUGH = new Set([
  APP_PREFIX + 'sw.js',
  APP_PREFIX + 'boot.html',
]);

let asarPort = null;
let nextReqId = 1;
const pendingAsar = new Map();

function rejectAllPending(reason) {
  for (const entry of pendingAsar.values()) {
    clearTimeout(entry.timer);
    entry.reject(new Error(reason));
  }
  pendingAsar.clear();
}

function attachAsarPort(port) {
  if (asarPort && asarPort !== port) {
    try {
      asarPort.close();
    } catch (_) {}
  }
  asarPort = port;
  port.onmessage = (ev) => {
    const msg = ev.data;
    if (!msg || typeof msg.id !== 'number') return;
    const entry = pendingAsar.get(msg.id);
    if (!entry) return;
    pendingAsar.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.ok && msg.buffer) {
      entry.resolve({ buffer: msg.buffer, contentType: msg.contentType || 'application/octet-stream' });
    } else {
      entry.reject(new Error(msg.error || 'ASAR file not found'));
    }
  };
  port.start();
  port.postMessage({ type: 'vibeos-opencode-asar-ack' });
}

function readFromAsar(relPath) {
  if (!asarPort) {
    return Promise.reject(new Error('ASAR MessagePort not attached'));
  }
  const id = nextReqId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingAsar.delete(id);
      reject(new Error('ASAR read timed out: ' + relPath));
    }, 8000);
    pendingAsar.set(id, { resolve, reject, timer });
    try {
      asarPort.postMessage({ type: 'vibeos-opencode-asar-read', id, relPath });
    } catch (err) {
      clearTimeout(timer);
      pendingAsar.delete(id);
      rejectAllPending('ASAR MessagePort closed');
      asarPort = null;
      reject(err);
    }
  });
}

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('message', (event) => {
  if (!event.data) return;
  if (event.data.type === 'vibeos-sw-ping' && event.ports && event.ports[0]) {
    event.ports[0].postMessage({ ok: true, version: 'vibeos-opencode-sw-v2' });
    return;
  }
  if (event.data.type === 'vibeos-opencode-asar-port' && event.ports && event.ports[0]) {
    attachAsarPort(event.ports[0]);
  }
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(APP_PREFIX)) return;
  if (PASSTHROUGH.has(url.pathname)) return;

  event.respondWith((async () => {
    const relRaw = url.pathname.slice(APP_PREFIX.length);
    const relPath = relRaw || 'index.html';
    const cacheKey = APP_PREFIX + relPath;

    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(cacheKey);
    if (cached) return cached;

    if (asarPort) {
      try {
        const res = await readFromAsar(relPath);
        const response = new Response(res.buffer, {
          status: 200,
          statusText: 'OK',
          headers: {
            'Content-Type': res.contentType,
            'Cross-Origin-Resource-Policy': 'same-origin',
          },
        });
        event.waitUntil(cache.put(cacheKey, response.clone()).catch(() => {}));
        return response;
      } catch (_) {
        // Fall through to network fetch if missing from ASAR.
      }
    }

    return fetch(event.request);
  })());
});
