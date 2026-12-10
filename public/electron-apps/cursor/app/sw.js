// Service Worker for serving unpacked official Cursor 3.33.38 Desktop files
// from CacheStorage under /electron-apps/cursor/app/.
const DESKTOP_CACHE = 'vibeos-cursor-desktop-3.33.38-v2';
const APP_PREFIX = '/electron-apps/cursor/app/';
const PASSTHROUGH = new Set([APP_PREFIX + 'sw.js']);

self.addEventListener('install', () => {
	self.skipWaiting();
});

self.addEventListener('activate', (event) => {
	event.waitUntil(
		caches
			.keys()
			.then((keys) =>
				Promise.all(
					keys
						.filter((k) => k.startsWith('vibeos-cursor-desktop-') && k !== DESKTOP_CACHE)
						.map((k) => caches.delete(k))
				)
			)
			.then(() => self.clients.claim())
	);
});

self.addEventListener('message', (event) => {
	if (event.data && event.data.type === 'vibeos-sw-ping' && event.ports && event.ports[0]) {
		event.ports[0].postMessage({ ok: true, version: 'vibeos-cursor-sw' });
	}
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
	// Stub tas-client (A/B experimentation telemetry) so Cursor does not spam failed module loads.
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

	// Bridge @xterm/xterm load directly to vibeOS's bundled @xterm/xterm Terminal constructor.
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

	// Bridge @xterm/addon-* modules so terminal init never 404s or throws on missing addon APIs.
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
		if (addonSlug === 'unicode11') {
			return makeJsResponse(
				[
					'(function(){',
					'  function wcwidth(cp){',
					'    if (cp === 0 || (cp >= 0x0300 && cp <= 0x036f)) return 0;',
					'    if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;',
					'    if ((cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||',
					'        (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) ||',
					'        (cp >= 0xfe10 && cp <= 0xfe19) || (cp >= 0xfe30 && cp <= 0xfe6f) ||',
					'        (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) ||',
					'        (cp >= 0x1f300 && cp <= 0x1f9ff) || (cp >= 0x20000 && cp <= 0x3fffd)) return 2;',
					'    return 1;',
					'  }',
					'  var provider = {',
					'    version: "11",',
					'    wcwidth: wcwidth,',
					'    charProperties: function(cp){ return (wcwidth(cp) & 3) << 1; }',
					'  };',
					'  class Unicode11Addon {',
					'    activate(terminal){',
					'      try { if (terminal && terminal.unicode && typeof terminal.unicode.register === "function") terminal.unicode.register(provider); } catch {}',
					'    }',
					'    dispose(){}',
					'  }',
					'  if (typeof define === "function" && define.amd) {',
					'    define(["exports"], function(exports){ exports.Unicode11Addon = Unicode11Addon; });',
					'  } else if (typeof module === "object" && module && module.exports) {',
					'    module.exports = { Unicode11Addon: Unicode11Addon };',
					'  }',
					'})();',
				].join('\n')
			);
		}
		if (addonSlug === 'search') {
			return makeJsResponse(
				[
					'(function(){',
					'  var Base = null;',
					'  try { Base = window.parent && window.parent.__vibeosXterm && window.parent.__vibeosXterm.SearchAddon; } catch {}',
					'  var noopEvent = function(){ return { dispose: function(){} }; };',
					'  class SearchAddonWrapper {',
					'    constructor(opts){',
					'      this._inner = Base ? new Base(opts) : null;',
					'      this.onDidChangeResults = (this._inner && typeof this._inner.onDidChangeResults === "function") ? this._inner.onDidChangeResults.bind(this._inner) : noopEvent;',
					'      this.onBeforeSearch = (this._inner && typeof this._inner.onBeforeSearch === "function") ? this._inner.onBeforeSearch.bind(this._inner) : noopEvent;',
					'      this.onAfterSearch = (this._inner && typeof this._inner.onAfterSearch === "function") ? this._inner.onAfterSearch.bind(this._inner) : noopEvent;',
					'    }',
					'    activate(t){ if (this._inner && this._inner.activate) this._inner.activate(t); }',
					'    dispose(){ if (this._inner && this._inner.dispose) this._inner.dispose(); }',
					'    findNext(term, opts){ return this._inner && this._inner.findNext ? this._inner.findNext(term, opts) : false; }',
					'    findPrevious(term, opts){ return this._inner && this._inner.findPrevious ? this._inner.findPrevious(term, opts) : false; }',
					'    clearDecorations(){ if (this._inner && this._inner.clearDecorations) this._inner.clearDecorations(); }',
					'    clearActiveDecoration(){ if (this._inner && this._inner.clearActiveDecoration) this._inner.clearActiveDecoration(); }',
					'  }',
					'  if (typeof define === "function" && define.amd) {',
					'    define(["exports"], function(exports){ exports.SearchAddon = SearchAddonWrapper; });',
					'  } else if (typeof module === "object" && module && module.exports) {',
					'    module.exports = { SearchAddon: SearchAddonWrapper };',
					'  }',
					'})();',
				].join('\n')
			);
		}
		if (addonSlug === 'webgl') {
			return makeJsResponse(
				[
					'(function(){',
					'  class WebglAddon {',
					'    activate(){ throw new Error("WebGL renderer disabled in vibeOS; using DOM renderer"); }',
					'    onContextLoss(){ return { dispose(){} }; }',
					'    clearTextureAtlas(){}',
					'    dispose(){}',
					'  }',
					'  if (typeof define === "function" && define.amd) {',
					'    define(["exports"], function(exports){ exports.WebglAddon = WebglAddon; });',
					'  } else if (typeof module === "object" && module && module.exports) {',
					'    module.exports = { WebglAddon: WebglAddon };',
					'  }',
					'})();',
				].join('\n')
			);
		}
		return makeJsResponse(
			[
				'(function(){',
				'  class NoopAddon { constructor(){ this.progress = { state: 0, value: 0 }; } activate(){} dispose(){} onChange(){ return { dispose(){} }; } }',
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

	if (pathname.endsWith('/out/vs/workbench/workbench.glass.main.js')) {
		hit = await desktopCache.match(APP_PREFIX + 'out/vs/workbench/workbench.desktop.main.js');
		if (hit) return hit;
	}
	if (pathname.endsWith('/out/vs/workbench/workbench.glass.main.css')) {
		hit = await desktopCache.match(APP_PREFIX + 'out/vs/workbench/workbench.desktop.main.css');
		if (hit) return hit;
	}
	if (
		/\/(lockup-horizontal(?:-cursor)?-(?:dark|light)|grok-build-wordmark)\.png$/i.test(pathname)
	) {
		hit = await desktopCache.match(APP_PREFIX + 'out/vs/glass/browser/media/grok-build-wordmark.png');
		if (hit) return hit;
	}
	if (/\/cursor_blame_logo\.svg$/i.test(pathname)) {
		hit = await desktopCache.match(
			APP_PREFIX + 'extensions/theme-defaults/fileicons/images/cursor_mini.svg'
		);
		if (hit) return hit;
	}

	return undefined;
}

function injectPreloadIntoHtml(html, token) {
	// Relax CSP only for the injected preload hook, cursor-byok network bridge, and importmap.
	let out = html.replace(/require-trusted-types-for\s+'script'\s*;?/gi, '');
	out = out.replace(/(script-src\s+[^;]*)/i, (match) => {
		if (match.includes("'unsafe-inline'")) return match;
		return match + " 'unsafe-inline'";
	});
	const importMap =
		'<script type="importmap">{"imports":{"vscode-file://vscode-app/opt/cursor/resources/app.asar/out/vs/workbench/workbench.desktop.main.js":"/electron-apps/cursor/app/out/vs/workbench/workbench.desktop.main.js","vscode-file://vscode-app/opt/cursor/resources/app.asar/out/vs/workbench/workbench.glass.main.js":"/electron-apps/cursor/app/out/vs/workbench/workbench.desktop.main.js","vscode-file://vscode-app/opt/cursor/resources/app.asar/":"/electron-apps/cursor/app/"}}</script>';
	const fontStyle =
		'<style>html,body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,Roboto,Ubuntu,"Helvetica Neue",Arial,sans-serif;-webkit-font-smoothing:antialiased;}@font-face{font-family:"JetBrains Mono";font-display:swap;src:url("/electron-apps/cursor/app/out/media/jetbrains-mono-regular.ttf") format("truetype");}</style>';
	const byokScript =
		'<script>(function(){try{var fn=window.parent&&window.parent.__vibeosInstallCursorNetHooks;if(typeof fn==="function")fn(window);}catch(e){console.error("[vibeos/cursor-byok]",e);}})();</script>';
	const hookScript = token
		? '<script>(function(){try{var p=window.parent&&window.parent.__vibeosElectronPreloads;var f=p&&p[' +
			JSON.stringify(String(token)) +
			'];if(typeof f==="function")f(window);}catch(e){console.error("[vibeos/electron-preload]",e);}})();</script>'
		: '';
	const shortcutGuardScript =
		'<script>(function(){function s(e){var k=e.key;if(!k)return false;if(k==="F1"||k==="F3"||k==="F5")return !e.altKey;if(!(e.ctrlKey||e.metaKey)||e.altKey)return false;var l=k.toLowerCase();if(l==="c"||l==="v"||l==="x"||l==="a"||l==="z"||l==="y")return false;if(e.shiftKey)return l==="p"||l==="f"||l==="s";return l==="s"||l==="o"||l==="p"||l==="f"||l==="g"||l==="h"||l==="k"||l==="l";}function h(e){if(!e.defaultPrevented&&s(e))e.preventDefault();}function b(){window.removeEventListener("keydown",h,false);window.addEventListener("keydown",h,false);}b();window.addEventListener("load",function(){b();setTimeout(b,1500);});})();</script>';
	// Run preload hook first so browserWindow.ts wraps fetch/wispFetch, then install cursor-byok
	// on top so Cursor API hosts (fetch, XHR, WebSocket) are intercepted before wispFetch.
	const injected = importMap + fontStyle + hookScript + byokScript + shortcutGuardScript;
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
	if (url.pathname === APP_PREFIX + '__vibeos_sw_ping__') {
		event.respondWith(
			new Response('vibeos-cursor-sw', {
				status: 200,
				statusText: 'OK',
				headers: {
					'Content-Type': 'text/plain; charset=utf-8',
					'Cache-Control': 'no-store',
					'X-VibeOS-Cursor-SW': '1',
					'Cross-Origin-Resource-Policy': 'same-origin',
					'Cross-Origin-Embedder-Policy': 'credentialless',
					'Cross-Origin-Opener-Policy': 'same-origin',
				},
			})
		);
		return;
	}
	if (PASSTHROUGH.has(url.pathname)) return;

	event.respondWith(
		matchFromCaches(url.pathname)
			.then(async (cached) => {
				if (cached) {
					const preloadToken = url.searchParams.get('vibeosPreload');
					const contentType = cached.headers.get('Content-Type') || '';
					const isHtml = contentType.includes('text/html') || url.pathname.endsWith('.html');
					if (isHtml) {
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
				const synthetic = matchSyntheticModule(url.pathname);
				if (synthetic) return synthetic;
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
			.catch(
				(err) =>
					new Response('Cursor Service Worker error: ' + (err && err.message ? err.message : String(err)), {
						status: 500,
						statusText: 'Service Worker Error',
						headers: {
							'Content-Type': 'text/plain; charset=utf-8',
							'Cross-Origin-Resource-Policy': 'same-origin',
							'Cross-Origin-Embedder-Policy': 'credentialless',
						},
					})
			)
	);
});
