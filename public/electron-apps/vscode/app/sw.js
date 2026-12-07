// Service Worker for serving unpacked VS Code 1.149.0 Desktop & Web files
// from CacheStorage under /electron-apps/vscode/app/.
const DESKTOP_CACHE = 'vibeos-vscode-desktop-1.149.0';
const WEB_CACHE = 'vibeos-vscode-1.149.0';
const APP_PREFIX = '/electron-apps/vscode/app/';
const PASSTHROUGH = new Set([
	APP_PREFIX,
	APP_PREFIX + 'index.html',
	APP_PREFIX + 'boot.js',
	APP_PREFIX + 'sw.js',
]);

self.addEventListener('install', () => {
	self.skipWaiting();
});

self.addEventListener('activate', (event) => {
	event.waitUntil(self.clients.claim());
});

async function matchFromCaches(pathname) {
	const desktopCache = await caches.open(DESKTOP_CACHE);
	let hit = await desktopCache.match(pathname);
	if (hit) return hit;

	if (pathname.includes('/node_modules.asar.unpacked/')) {
		hit = await desktopCache.match(pathname.replace('/node_modules.asar.unpacked/', '/node_modules/'));
		if (hit) return hit;
	} else if (pathname.includes('/node_modules.asar/')) {
		hit = await desktopCache.match(pathname.replace('/node_modules.asar/', '/node_modules/'));
		if (hit) return hit;
	}

	const webCache = await caches.open(WEB_CACHE);
	return await webCache.match(pathname);
}

function injectPreloadIntoHtml(html, token) {
	// Relax CSP only for the injected preload hook and importmap on ?vibeosPreload= loads.
	let out = html.replace(/require-trusted-types-for\s+'script'\s*;?/gi, '');
	out = out.replace(/(script-src\s+[^;]*)/i, (match) => {
		if (match.includes("'unsafe-inline'")) return match;
		return match + " 'unsafe-inline'";
	});
	const safeToken = JSON.stringify(String(token));
	const importMap =
		'<script type="importmap">{"imports":{"vscode-file://vscode-app/opt/vscode/resources/app.asar/out/vs/workbench/workbench.desktop.main.js":"/electron-apps/vscode/app/out/vs/workbench/workbench.desktop.main.js","vscode-file://vscode-app/opt/vscode/resources/app.asar/":"/electron-apps/vscode/app/"}}</script>';
	const hookScript =
		'<script>(function(){try{var p=window.parent&&window.parent.__vibeosElectronPreloads;var f=p&&p[' +
		safeToken +
		'];if(typeof f==="function")f(window);}catch(e){console.error("[vibeos/electron-preload]",e);}})();</script>';
	const injected = importMap + hookScript;
	if (/<head(?:\s[^>]*)?>/i.test(out)) {
		return out.replace(/<head(?:\s[^>]*)?>/i, (m) => m + injected);
	}
	return injected + out;
}

self.addEventListener('fetch', (event) => {
	const req = event.request;
	if (req.method !== 'GET') return;

	const url = new URL(req.url);
	if (url.origin !== self.location.origin) return;
	if (!url.pathname.startsWith(APP_PREFIX)) return;
	if (PASSTHROUGH.has(url.pathname)) return;

	event.respondWith(
		matchFromCaches(url.pathname).then(async (cached) => {
			if (cached) {
				const preloadToken = url.searchParams.get('vibeosPreload');
				const contentType = cached.headers.get('Content-Type') || '';
				const isHtml = contentType.includes('text/html') || url.pathname.endsWith('.html');
				if (preloadToken && isHtml) {
					const rawHtml = await cached.text();
					const injectedHtml = injectPreloadIntoHtml(rawHtml, preloadToken);
					const headers = new Headers(cached.headers);
					headers.set('Content-Type', 'text/html; charset=utf-8');
					headers.set('Cross-Origin-Resource-Policy', 'same-origin');
					headers.set('Cross-Origin-Embedder-Policy', 'credentialless');
					headers.set('Cross-Origin-Opener-Policy', 'same-origin');
					headers.delete('Content-Length');
					return new Response(injectedHtml, {
						status: cached.status,
						statusText: cached.statusText,
						headers,
					});
				}
				if (
					!cached.headers.has('Cross-Origin-Resource-Policy') ||
					(isHtml && !cached.headers.has('Cross-Origin-Embedder-Policy'))
				) {
					const headers = new Headers(cached.headers);
					headers.set('Cross-Origin-Resource-Policy', 'same-origin');
					if (isHtml) {
						headers.set('Cross-Origin-Embedder-Policy', 'credentialless');
						headers.set('Cross-Origin-Opener-Policy', 'same-origin');
					}
					return new Response(cached.body, {
						status: cached.status,
						statusText: cached.statusText,
						headers,
					});
				}
				return cached;
			}
			// Return a real 404 for uncached bundle paths (e.g. optional .nls.json files)
			// instead of falling through to the SPA index.html fallback.
			return new Response('Not Found', {
				status: 404,
				statusText: 'Not Found',
				headers: {
					'Content-Type': 'text/plain; charset=utf-8',
					'Cross-Origin-Resource-Policy': 'same-origin',
					'Cross-Origin-Embedder-Policy': 'credentialless',
				},
			});
		})
	);
});
