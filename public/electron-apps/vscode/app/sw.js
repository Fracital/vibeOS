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

function makeJsResponse(source) {
	return new Response(source, {
		status: 200,
		statusText: 'OK',
		headers: {
			'Content-Type': 'application/javascript; charset=utf-8',
			'Cross-Origin-Resource-Policy': 'same-origin',
			'Cross-Origin-Embedder-Policy': 'credentialless',
		},
	});
}

function matchSyntheticModule(pathname) {
	// Stub tas-client (A/B experimentation telemetry) so VS Code does not spam failed module loads.
	if (/\/node_modules(?:\.asar(?:\.unpacked)?)?\/tas-client\/dist\/tas-client\.min\.js$/i.test(pathname)) {
		return makeJsResponse(
			[
				'export const TargetPopulation = { Team: "team", Internal: "internal", Insiders: "insider", Public: "public" };',
				'export class ExperimentationService {',
				'  constructor() {',
				'    this.initializePromise = Promise.resolve();',
				'    this.initialFetch = Promise.resolve();',
				'  }',
				'  getTreatmentVariable() { return undefined; }',
				'  async getTreatmentVariableAsync() { return undefined; }',
				'  async isFlightEnabledAsync() { return false; }',
				'  async isCachedFlightEnabled() { return false; }',
				'  dispose() {}',
				'}',
				'export default { ExperimentationService, TargetPopulation };',
			].join('\n')
		);
	}

	// Bridge @xterm/xterm AMD load directly to vibeOS's bundled @xterm/xterm Terminal constructor.
	if (/\/node_modules(?:\.asar(?:\.unpacked)?)?\/@xterm\/xterm\/lib\/xterm\.js$/i.test(pathname)) {
		return makeJsResponse(
			[
				'(function(){',
				'  function getTerminal(){',
				'    try {',
				'      var b = window.parent && window.parent.__vibeosXterm;',
				'      if (b && b.Terminal) {',
				'        if (!b.Terminal.strings) b.Terminal.strings = { promptLabel: "Terminal input", tooMuchOutput: "Too much output to announce" };',
				'        return b.Terminal;',
				'      }',
				'    } catch {}',
				'    class FallbackTerminal {',
				'      static strings = { promptLabel: "Terminal input", tooMuchOutput: "Too much output to announce" };',
				'      constructor() { this.cols = 80; this.rows = 24; this.options = {}; }',
				'      open() {} write() {} writeln() {} resize() {} focus() {} blur() {} clear() {} reset() {} dispose() {}',
				'      loadAddon() {} onData() { return { dispose(){} }; } onResize() { return { dispose(){} }; }',
				'      onTitleChange() { return { dispose(){} }; } onBell() { return { dispose(){} }; }',
				'      attachCustomKeyEventHandler() {}',
				'    }',
				'    return FallbackTerminal;',
				'  }',
				'  var mod = { Terminal: getTerminal() };',
				'  if (typeof define === "function" && define.amd) {',
				'    define(["exports"], function(exports){ exports.Terminal = mod.Terminal; });',
				'  } else if (typeof module === "object" && module && module.exports) {',
				'    module.exports = mod;',
				'  }',
				'})();',
			].join('\n')
		);
	}

	// Bridge @xterm/addon-search and stub optional @xterm/addon-* modules so terminal init never 404s.
	const addonMatch = /\/node_modules(?:\.asar(?:\.unpacked)?)?\/@xterm\/addon-([a-z0-9-]+)\/lib\/addon-[a-z0-9-]+\.js$/i.exec(
		pathname
	);
	if (addonMatch) {
		const addonSlug = addonMatch[1].toLowerCase();
		const className =
			addonSlug
				.split('-')
				.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
				.join('') + 'Addon';
		if (addonSlug === 'search') {
			return makeJsResponse(
				[
					'(function(){',
					'  var Ctor = null;',
					'  try { Ctor = window.parent && window.parent.__vibeosXterm && window.parent.__vibeosXterm.SearchAddon; } catch {}',
					'  if (!Ctor) { Ctor = class SearchAddon { activate(){} dispose(){} findNext(){ return false; } findPrevious(){ return false; } clearDecorations(){} }; }',
					'  if (typeof define === "function" && define.amd) {',
					'    define(["exports"], function(exports){ exports.SearchAddon = Ctor; });',
					'  } else if (typeof module === "object" && module && module.exports) {',
					'    module.exports = { SearchAddon: Ctor };',
					'  }',
					'})();',
				].join('\n')
			);
		}
		return makeJsResponse(
			[
				'(function(){',
				'  class NoopAddon { activate(){} dispose(){} }',
				'  if (typeof define === "function" && define.amd) {',
				'    define(["exports"], function(exports){ exports[' + JSON.stringify(className) + '] = NoopAddon; });',
				'  } else if (typeof module === "object" && module && module.exports) {',
				'    module.exports = { [' + JSON.stringify(className) + ']: NoopAddon };',
				'  }',
				'})();',
			].join('\n')
		);
	}

	return null;
}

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
			const synthetic = matchSyntheticModule(url.pathname);
			if (synthetic) return synthetic;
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
