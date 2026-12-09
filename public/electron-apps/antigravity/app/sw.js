// Service Worker for serving Antigravity 2.0 ("Jetski Web") files on demand
// from /electron-apps/antigravity/jetski-web.zip using an in-memory ZIP index
// and DecompressionStream('deflate-raw') without CacheStorage churn.
const APP_PREFIX = '/electron-apps/antigravity/app/';
const ZIP_URL = '/electron-apps/antigravity/jetski-web.zip';
const PASSTHROUGH = new Set([
  APP_PREFIX + 'sw.js',
  APP_PREFIX + 'boot.js',
]);

const ZIP_CD_MAGIC = 0x02014b50;
const ZIP_LOCAL_MAGIC = 0x04034b50;

let zipStatePromise = null;
const decodedCache = new Map();

function getMimeType(relPath) {
  const lower = relPath.toLowerCase();
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return 'application/javascript; charset=utf-8';
  }
  if (lower.endsWith('.css')) return 'text/css; charset=utf-8';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'text/html; charset=utf-8';
  if (lower.endsWith('.json')) return 'application/json; charset=utf-8';
  if (lower.endsWith('.wasm')) return 'application/wasm';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.ico')) return 'image/x-icon';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.ogg')) return 'audio/ogg';
  if (lower.endsWith('.ttf')) return 'font/ttf';
  if (lower.endsWith('.woff2')) return 'font/woff2';
  if (lower.endsWith('.woff')) return 'font/woff';
  if (lower.endsWith('.txt') || lower.endsWith('.md')) return 'text/plain; charset=utf-8';
  return 'application/octet-stream';
}

function parseZipIndex(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const minPos = Math.max(0, bytes.length - 65557);
  let eocdPos = -1;
  for (let pos = bytes.length - 22; pos >= minPos; pos--) {
    if (
      bytes[pos] === 0x50 &&
      bytes[pos + 1] === 0x4b &&
      bytes[pos + 2] === 0x05 &&
      bytes[pos + 3] === 0x06
    ) {
      const commentLen = view.getUint16(pos + 20, true);
      if (pos + 22 + commentLen === bytes.length) {
        eocdPos = pos;
        break;
      }
    }
  }
  if (eocdPos < 0) {
    throw new Error('Invalid jetski-web.zip: EOCD not found');
  }

  const entryCount = view.getUint16(eocdPos + 10, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);
  const entries = new Map();
  let cursor = cdOffset;

  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== ZIP_CD_MAGIC) {
      throw new Error('Invalid jetski-web.zip: corrupt central directory');
    }
    const method = view.getUint16(cursor + 10, true);
    const compSize = view.getUint32(cursor + 20, true);
    const uncompSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
    entries.set(name, { method, compSize, uncompSize, localHeaderOffset });
    cursor += 46 + nameLen + extraLen + commentLen;
  }

  return { bytes, view, entries };
}

function ensureZipLoaded() {
  if (!zipStatePromise) {
    zipStatePromise = (async () => {
      const res = await fetch(ZIP_URL, { cache: 'force-cache' });
      if (!res.ok) {
        throw new Error('Failed to fetch jetski-web.zip: ' + res.status);
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      return parseZipIndex(bytes);
    })().catch((err) => {
      zipStatePromise = null;
      throw err;
    });
  }
  return zipStatePromise;
}

async function readZipEntry(relPath) {
  const clean = relPath.replace(/^\/+/, '');
  const cached = decodedCache.get(clean);
  if (cached) return cached;

  const { bytes, view, entries } = await ensureZipLoaded();
  const entry = entries.get(clean);
  if (!entry) return null;

  const off = entry.localHeaderOffset;
  if (off + 30 > bytes.length || view.getUint32(off, true) !== ZIP_LOCAL_MAGIC) {
    throw new Error('Invalid local header for ' + clean);
  }
  const nameLen = view.getUint16(off + 26, true);
  const extraLen = view.getUint16(off + 28, true);
  const dataStart = off + 30 + nameLen + extraLen;
  const compressed = bytes.subarray(dataStart, dataStart + entry.compSize);

  let data;
  if (entry.method === 0) {
    data = compressed.slice();
  } else if (entry.method === 8) {
    const ds = new DecompressionStream('deflate-raw');
    const stream = new Blob([compressed]).stream().pipeThrough(ds);
    data = new Uint8Array(await new Response(stream).arrayBuffer());
  } else {
    throw new Error('Unsupported ZIP compression method ' + entry.method + ' for ' + clean);
  }

  let contentType = getMimeType(clean);

  // For index.html, inject our preload/RPC bridge before any script and rewrite
  // root-relative stylesheet/script tags to stay under APP_PREFIX.
  if (clean === 'index.html') {
    let html = new TextDecoder().decode(data);
    html = html
      .replace('<head>', '<head>\n    <script src="' + APP_PREFIX + 'boot.js"></script>')
      .replace('href="/jetbox.css"', 'href="' + APP_PREFIX + 'jetbox.css"')
      .replace('href="/compiled_tailwind.css"', 'href="' + APP_PREFIX + 'compiled_tailwind.css"')
      .replace('src="/prism_bundle.js"', 'src="' + APP_PREFIX + 'prism_bundle.js"')
      .replace('src="/main.js"', 'src="' + APP_PREFIX + 'main.js"');
    data = new TextEncoder().encode(html);
    contentType = 'text/html; charset=utf-8';
  }

  const result = { data, contentType };
  decodedCache.set(clean, result);
  return result;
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
    event.ports[0].postMessage({ ok: true, version: 'vibeos-antigravity-sw-v1' });
    return;
  }
  if (event.data.type === 'vibeos-antigravity-prewarm') {
    const port = event.ports && event.ports[0];
    ensureZipLoaded()
      .then((state) => {
        if (port) port.postMessage({ ok: true, entries: state.entries.size });
      })
      .catch((err) => {
        if (port) port.postMessage({ ok: false, error: String(err) });
      });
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
    try {
      const entry = await readZipEntry(relPath);
      if (entry) {
        return new Response(entry.data, {
          status: 200,
          statusText: 'OK',
          headers: {
            'Content-Type': entry.contentType,
            'Cross-Origin-Resource-Policy': 'same-origin',
            'Cross-Origin-Embedder-Policy': 'credentialless',
            'Cross-Origin-Opener-Policy': 'same-origin',
            'Cache-Control': 'no-cache',
          },
        });
      }
    } catch (err) {
      return new Response('Antigravity SW error: ' + String(err), {
        status: 500,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
    return fetch(event.request);
  })());
});
