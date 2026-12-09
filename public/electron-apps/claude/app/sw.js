// Service Worker for serving the official Claude Desktop 3P offline SPA
// (ion-dist.asar) on demand from the host's in-memory ASAR archive via MessagePort.
const APP_PREFIX = '/electron-apps/claude/app/';
const PASSTHROUGH = new Set([
  APP_PREFIX + 'sw.js',
  APP_PREFIX + 'boot.js',
]);
const ROOT_ASSET_PREFIXES = ['/assets/', '/i18n/', '/images/', '/audio/'];
const ROOT_ASSET_FILES = new Set(['/favicon.ico', '/favicon-internal.ico', '/favicon-staging.ico', '/robots.txt']);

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
      entry.resolve({
        buffer: msg.buffer,
        contentType: msg.contentType || 'application/octet-stream',
      });
    } else {
      entry.reject(new Error(msg.error || 'ASAR file not found'));
    }
  };
  port.start();
  port.postMessage({ type: 'vibeos-claude-asar-ack' });
}

function readFromAsar(relPath) {
  if (!asarPort) {
    return Promise.reject(new Error('Claude ASAR MessagePort not attached'));
  }
  const id = nextReqId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingAsar.delete(id);
      reject(new Error('Claude ASAR read timed out: ' + relPath));
    }, 10000);
    pendingAsar.set(id, { resolve, reject, timer });
    try {
      asarPort.postMessage({ type: 'vibeos-claude-asar-read', id, relPath });
    } catch (err) {
      clearTimeout(timer);
      pendingAsar.delete(id);
      rejectAllPending('Claude ASAR MessagePort closed');
      asarPort = null;
      reject(err);
    }
  });
}

function serveIndexHtml(buffer) {
  let html = new TextDecoder('utf-8').decode(buffer);
  const bootTag = '<script src="' + APP_PREFIX + 'boot.js"></script>';
  if (html.includes('<head>')) {
    html = html.replace('<head>', '<head>' + bootTag);
  } else {
    html = bootTag + html;
  }
  return new Response(html, {
    status: 200,
    statusText: 'OK',
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cache-Control': 'no-cache',
    },
  });
}

function resolveAsarRelPath(pathname) {
  if (pathname.startsWith(APP_PREFIX)) {
    const rel = pathname.slice(APP_PREFIX.length);
    return rel || 'index.html';
  }
  if (ROOT_ASSET_FILES.has(pathname)) {
    return pathname.slice(1);
  }
  for (const prefix of ROOT_ASSET_PREFIXES) {
    if (pathname.startsWith(prefix)) {
      return pathname.slice(1);
    }
  }
  return null;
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
    event.ports[0].postMessage({ ok: true, version: 'vibeos-claude-sw-v1', attached: Boolean(asarPort) });
    return;
  }
  if (event.data.type === 'vibeos-claude-asar-port' && event.ports && event.ports[0]) {
    attachAsarPort(event.ports[0]);
  }
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (PASSTHROUGH.has(url.pathname)) return;

  if (url.pathname === '/manifest.json' || url.pathname === APP_PREFIX + 'manifest.json') {
    event.respondWith(
      new Response(
        JSON.stringify({
          name: 'Claude',
          short_name: 'Claude',
          display: 'standalone',
          start_url: '/new',
          theme_color: '#151515',
          background_color: '#151515',
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/manifest+json; charset=utf-8',
            'Cross-Origin-Resource-Policy': 'same-origin',
          },
        }
      )
    );
    return;
  }

  const relPath = resolveAsarRelPath(url.pathname);
  if (!relPath) return;

  event.respondWith((async () => {
    if (!asarPort) {
      return new Response('Claude Desktop archive is not attached yet.', {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }

    try {
      const res = await readFromAsar(relPath);
      if (relPath === 'index.html') {
        return serveIndexHtml(res.buffer);
      }
      return new Response(res.buffer, {
        status: 200,
        statusText: 'OK',
        headers: {
          'Content-Type': res.contentType,
          'Cross-Origin-Resource-Policy': 'same-origin',
          'Cross-Origin-Embedder-Policy': 'credentialless',
          'Cross-Origin-Opener-Policy': 'same-origin',
          'Cache-Control': relPath.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
        },
      });
    } catch (err) {
      // Fallback non-en-US i18n requests to en-US.json so locale loading never fails.
      if (relPath.startsWith('i18n/') && relPath.endsWith('.json')) {
        const fallbackPath = relPath.startsWith('i18n/dynamic/')
          ? 'i18n/dynamic/en-US.json'
          : 'i18n/en-US.json';
        try {
          const fallbackRes = await readFromAsar(fallbackPath);
          return new Response(fallbackRes.buffer, {
            status: 200,
            statusText: 'OK',
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Cross-Origin-Resource-Policy': 'same-origin',
            },
          });
        } catch (_) {}
      }

      // SPA route fallback for navigation requests under APP_PREFIX.
      if (event.request.mode === 'navigate' && url.pathname.startsWith(APP_PREFIX)) {
        try {
          const idxRes = await readFromAsar('index.html');
          return serveIndexHtml(idxRes.buffer);
        } catch (_) {}
      }

      return new Response('Not found in Claude Desktop archive: ' + relPath, {
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
  })());
});
