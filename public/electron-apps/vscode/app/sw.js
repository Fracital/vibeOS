// Service Worker for serving unpacked VS Code 1.149.0 Web Workbench files
// from CacheStorage under /electron-apps/vscode/app/.
const CACHE_NAME = 'vibeos-vscode-1.149.0';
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

self.addEventListener('fetch', (event) => {
	const req = event.request;
	if (req.method !== 'GET') return;

	const url = new URL(req.url);
	if (url.origin !== self.location.origin) return;
	if (!url.pathname.startsWith(APP_PREFIX)) return;
	if (PASSTHROUGH.has(url.pathname)) return;

	event.respondWith(
		caches.open(CACHE_NAME).then(async (cache) => {
			// Match by pathname so VS Code query params (?vscode-coi=2, etc.) hit the cache.
			const cached = await cache.match(url.pathname);
			if (cached) {
				if (!cached.headers.has('Cross-Origin-Resource-Policy')) {
					const headers = new Headers(cached.headers);
					headers.set('Cross-Origin-Resource-Policy', 'same-origin');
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
				},
			});
		})
	);
});
