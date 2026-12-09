// Stages real upstream OpenCode Desktop v2.5.0 (anomalyco/opencode) renderer assets
// into public/electron-apps/opencode/ as a single gzipped ASAR archive plus Service
// Worker, boot shim, icon, LICENSE, and SOURCE metadata.
import { execFileSync } from 'node:child_process';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	openSync,
	readSync,
	closeSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const OPENCODE_VERSION = '2.5.0';
const OPENCODE_DEB_URL = `https://github.com/anomalyco/opencode/releases/download/v${OPENCODE_VERSION}/opencode-desktop-linux-amd64.deb`;

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outDir = join(root, 'public', 'electron-apps', 'opencode');
const outAppDir = join(outDir, 'app');
const outRendererGz = join(outDir, 'renderer.asar.gz');
const outOldFakeAsar = join(outDir, 'app.asar');
const outIcon = join(outDir, 'icon.png');
const outSource = join(outDir, 'SOURCE');
const outLicense = join(outDir, 'LICENSE');

const SKIP_WASM_RE = /(docx_edit_bg|pptx_wasm_bg|docx_parse_bg|xlsx_wasm_bg).*\.wasm$/;

function findExtractedDebRoot() {
	const candidates = [
		process.env.OPENCODE_DEB_DIR,
		'/home/dev/.gemini/antigravity/brain/d02e8dfa-ffb7-4737-905a-0b3ab7206e65/scratch/opencode-deb/extracted',
		join(root, '.parity', 'opencode-deb', 'extracted'),
	].filter(Boolean);
	for (const dir of candidates) {
		if (existsSync(join(dir, 'opt', 'OpenCode', 'resources', 'app.asar'))) {
			return dir;
		}
	}
	const fallbackDir = join(root, '.parity', 'opencode-deb');
	const debPath = join(fallbackDir, 'opencode.deb');
	const extracted = join(fallbackDir, 'extracted');
	mkdirSync(extracted, { recursive: true });
	if (!existsSync(debPath)) {
		console.log(`[stage-opencode] Downloading ${OPENCODE_DEB_URL}...`);
		execFileSync('curl', ['-fL', '-o', debPath, OPENCODE_DEB_URL], { stdio: 'inherit' });
	}
	console.log(`[stage-opencode] Extracting ${debPath}...`);
	execFileSync('dpkg-deb', ['-x', debPath, extracted], { stdio: 'inherit' });
	return extracted;
}

function readAsarHeader(asarPath) {
	const fd = openSync(asarPath, 'r');
	const hdr = Buffer.alloc(16);
	readSync(fd, hdr, 0, 16, 0);
	const headerSize = hdr.readUInt32LE(4);
	const jsonLen = hdr.readUInt32LE(12);
	const jbuf = Buffer.alloc(jsonLen);
	readSync(fd, jbuf, 0, jsonLen, 16);
	const tree = JSON.parse(jbuf.toString('utf8'));
	const baseOffset = 8 + headerSize;
	return { fd, tree, baseOffset };
}

function readAsarEntry(fd, baseOffset, entry) {
	const size = entry.size || 0;
	const buf = Buffer.alloc(size);
	if (size > 0) {
		readSync(fd, buf, 0, size, baseOffset + Number.parseInt(String(entry.offset || '0'), 10));
	}
	return buf;
}

function buildAsarBuffer(entries) {
	// entries: Array<{ path: string, data: Buffer }>
	const rootNode = { files: {} };
	const dataChunks = [];
	let offset = 0;

	for (const item of entries) {
		const parts = item.path.split('/').filter(Boolean);
		let node = rootNode;
		for (let i = 0; i < parts.length - 1; i++) {
			const seg = parts[i];
			if (!node.files[seg]) node.files[seg] = { files: {} };
			node = node.files[seg];
		}
		const leaf = parts[parts.length - 1];
		node.files[leaf] = {
			size: item.data.length,
			offset: String(offset),
		};
		dataChunks.push(item.data);
		offset += item.data.length;
	}

	const headerJson = Buffer.from(JSON.stringify(rootNode), 'utf8');
	const jsonPad = (4 - (headerJson.length % 4)) % 4;
	const headerBuf = Buffer.concat([headerJson, Buffer.alloc(jsonPad)]);
	const headerPickle = Buffer.alloc(16);
	headerPickle.writeUInt32LE(4, 0);
	headerPickle.writeUInt32LE(headerBuf.length + 8, 4);
	headerPickle.writeUInt32LE(headerBuf.length + 4, 8);
	headerPickle.writeUInt32LE(headerJson.length, 12);

	return Buffer.concat([headerPickle, headerBuf, ...dataChunks]);
}

const SW_SOURCE = `// Service Worker for serving unpacked OpenCode Desktop v${OPENCODE_VERSION} renderer files
// from CacheStorage under /electron-apps/opencode/app/.
const CACHE_NAME = 'vibeos-opencode-${OPENCODE_VERSION}';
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
`;

function buildBootHtml(mainJsRel, preloadRuntimeRel, mainCssRel) {
	return `<!doctype html>
<html lang="en" style="background-color: var(--background-base, #080808)">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title data-sm>OpenCode</title>
    <link rel="icon" type="image/png" href="./favicon-96x96-v3.png" sizes="96x96" />
    <link rel="icon" type="image/svg+xml" href="./favicon-v3.svg" />
    <meta name="theme-color" content="#080808" />
    <script>
      (function () {
        var params = new URLSearchParams(location.search);
        var sessionId = params.get('session') || '';
        var host = null;
        try {
          host = window.parent && window.parent.__vibeosOpenCodeHosts && window.parent.__vibeosOpenCodeHosts.get(sessionId);
        } catch (_) {}

        // Theme preload (default dark oc-2)
        var themeId = localStorage.getItem('opencode-theme-id') || 'oc-2';
        var scheme = localStorage.getItem('opencode-color-scheme') || 'dark';
        var isDark = scheme === 'dark' || (scheme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
        var mode = isDark ? 'dark' : 'light';
        var bg = isDark ? '#080808' : '#fafafa';
        document.documentElement.dataset.theme = themeId;
        document.documentElement.dataset.colorScheme = mode;
        document.documentElement.style.backgroundColor = bg;

        // Expose Electron desktop preload contract expected by OpenCode v${OPENCODE_VERSION}
        var windowId = (host && host.windowId) || ('opencode-' + (sessionId || '1'));
        window.electron = {
          windowID: windowId,
          bootstrap: {
            id: windowId,
            firstLaunchPending: false,
            packaged: true,
          },
          storageSnapshot: Promise.resolve((host && host.getInitialStorage) ? host.getInitialStorage() : {}),
          plugins: Promise.resolve([]),
          getPathForFile: function (file) {
            return (file && (file.path || file.name)) || '';
          },
        };

        // Intercept fetch() for OpenCode local server API (/api/...) and route to vibeOS shim
        var origFetch = window.fetch.bind(window);
        window.fetch = function (input, init) {
          try {
            var urlStr = typeof input === 'string' ? input : (input && input.url) || String(input);
            var parsed = new URL(urlStr, location.href);
            if (host && typeof host.handleApiFetch === 'function') {
              var p = parsed.pathname;
              if (p.startsWith('/__opencode_api/') || p.startsWith('/api/')) {
                var apiPath = p.startsWith('/__opencode_api/') ? p.slice('/__opencode_api'.length) : p;
                return host.handleApiFetch(apiPath + parsed.search, init, input);
              }
            }
          } catch (_) {}
          return origFetch(input, init);
        };

        // Connect Effect-RPC desktop MessagePort once the renderer registers its message listener
        if (host && typeof host.attachRpcPort === 'function') {
          var channel = new MessageChannel();
          host.attachRpcPort(channel.port1);
          var delivered = false;
          function deliverPort() {
            if (delivered) return;
            delivered = true;
            window.postMessage('desktop-rpc-port', '*', [channel.port2]);
          }
          // Deliver right after main module attaches window 'message' listener
          var origAdd = window.addEventListener.bind(window);
          window.addEventListener = function (type, listener, options) {
            var res = origAdd(type, listener, options);
            if (type === 'message' && !delivered) {
              setTimeout(deliverPort, 0);
            }
            return res;
          };
          setTimeout(deliverPort, 150);
        }
      })();
    </script>
    <script type="module" crossorigin src="./${mainJsRel}"></script>
    ${preloadRuntimeRel ? `<link rel="modulepreload" crossorigin href="./${preloadRuntimeRel}">` : ''}
    ${mainCssRel ? `<link rel="stylesheet" crossorigin href="./${mainCssRel}">` : ''}
  </head>
  <body class="antialiased overscroll-none text-12-regular overflow-hidden">
    <noscript>You need to enable JavaScript to run this app.</noscript>
    <div id="root" class="flex flex-col h-dvh"></div>
  </body>
</html>
`;
}

function main() {
	const extractedRoot = findExtractedDebRoot();
	const upstreamAsar = join(extractedRoot, 'opt', 'OpenCode', 'resources', 'app.asar');
	const upstreamIcon = join(extractedRoot, 'usr', 'share', 'icons', 'hicolor', '128x128', 'apps', 'ai.opencode.png');

	mkdirSync(outAppDir, { recursive: true });

	// Remove old fake 23 KB app.asar if present
	if (existsSync(outOldFakeAsar)) {
		rmSync(outOldFakeAsar, { force: true });
		console.log(`[stage-opencode] Removed old fake ${outOldFakeAsar}`);
	}

	const { fd, tree, baseOffset } = readAsarHeader(upstreamAsar);
	const rendererNode = tree.files?.out?.files?.renderer;
	if (!rendererNode || !rendererNode.files) {
		closeSync(fd);
		throw new Error('Upstream OpenCode app.asar missing out/renderer/');
	}

	const entries = [];
	let rawBytes = 0;
	let indexHtmlText = '';

	function walk(node, prefix) {
		for (const [name, child] of Object.entries(node.files || {})) {
			const rel = prefix ? `${prefix}/${name}` : name;
			if (child.files) {
				walk(child, rel);
			} else {
				if (rel.endsWith('.map') || SKIP_WASM_RE.test(rel)) continue;
				const data = readAsarEntry(fd, baseOffset, child);
				if (rel === 'index.html') {
					indexHtmlText = data.toString('utf8');
				}
				entries.push({ path: rel, data });
				rawBytes += data.length;
			}
		}
	}

	walk(rendererNode, '');
	closeSync(fd);

	const mainJsMatch = /src="\.\/(assets\/main-[^"]+\.js)"/.exec(indexHtmlText);
	const runtimeMatch = /href="\.\/(assets\/rolldown-runtime-[^"]+\.js)"/.exec(indexHtmlText);
	const mainCssMatch = /href="\.\/(assets\/main-[^"]+\.css)"/.exec(indexHtmlText);
	if (!mainJsMatch) {
		throw new Error('Could not locate main-*.js entry in upstream OpenCode index.html');
	}

	const asarBuf = buildAsarBuffer(entries);
	const gzBuf = gzipSync(asarBuf, { level: 9 });
	writeFileSync(outRendererGz, gzBuf);

	writeFileSync(join(outAppDir, 'sw.js'), SW_SOURCE, 'utf8');
	writeFileSync(
		join(outAppDir, 'boot.html'),
		buildBootHtml(mainJsMatch[1], runtimeMatch?.[1] ?? '', mainCssMatch?.[1] ?? ''),
		'utf8'
	);

	if (existsSync(upstreamIcon)) {
		copyFileSync(upstreamIcon, outIcon);
	}

	writeFileSync(
		outSource,
		[
			`Upstream: anomalyco/opencode v${OPENCODE_VERSION}`,
			`Package: ${OPENCODE_DEB_URL}`,
			`Staged: out/renderer/ (${entries.length} files, ${(rawBytes / 1048576).toFixed(2)} MiB raw, ${(gzBuf.length / 1048576).toFixed(2)} MiB gzipped ASAR)`,
			'Excluded: *.map source maps and office document editor *.wasm bundles to stay under Cloudflare Pages 25 MiB per-file limit.',
			'License: MIT',
		].join('\n') + '\n',
		'utf8'
	);

	writeFileSync(
		outLicense,
		`OpenCode Desktop v${OPENCODE_VERSION} (https://github.com/anomalyco/opencode)\nLicensed under the MIT License.\n`,
		'utf8'
	);

	const gzSizeMiB = statSync(outRendererGz).size / 1048576;
	console.log(
		`[stage-opencode] Staged OpenCode Desktop v${OPENCODE_VERSION}: ${entries.length} files -> renderer.asar.gz (${gzSizeMiB.toFixed(2)} MiB)`
	);
	if (gzSizeMiB >= 25) {
		throw new Error(`renderer.asar.gz exceeds Cloudflare Pages 25 MiB limit (${gzSizeMiB.toFixed(2)} MiB)`);
	}
}

main();
