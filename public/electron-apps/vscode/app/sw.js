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

self.addEventListener('message', (event) => {
	if (event.data && event.data.type === 'vibeos-sw-ping' && event.ports && event.ports[0]) {
		event.ports[0].postMessage({ ok: true, version: 'vibeos-vscode-sw' });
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
		if (addonSlug === 'progress') {
			return makeJsResponse(
				[
					'(function(){',
					'  class ProgressAddon {',
					'    constructor(){ this._progress = { state: 0, value: 0 }; this._listeners = new Set(); }',
					'    get progress(){ return this._progress; }',
					'    set progress(v){ this._progress = v || { state: 0, value: 0 }; for (var fn of [...this._listeners]) { try { fn(this._progress); } catch {} } }',
					'    onChange(fn){ this._listeners.add(fn); var self = this; return { dispose: function(){ self._listeners.delete(fn); } }; }',
					'    activate(){}',
					'    dispose(){ this._listeners.clear(); }',
					'  }',
					'  if (typeof define === "function" && define.amd) {',
					'    define(["exports"], function(exports){ exports.ProgressAddon = ProgressAddon; });',
					'  } else if (typeof module === "object" && module && module.exports) {',
					'    module.exports = { ProgressAddon: ProgressAddon };',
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
		if (addonSlug === 'serialize') {
			return makeJsResponse(
				[
					'(function(){',
					'  class SerializeAddon {',
					'    activate(){}',
					'    serialize(){ return ""; }',
					'    serializeAsHTML(){ return ""; }',
					'    dispose(){}',
					'  }',
					'  if (typeof define === "function" && define.amd) {',
					'    define(["exports"], function(exports){ exports.SerializeAddon = SerializeAddon; });',
					'  } else if (typeof module === "object" && module && module.exports) {',
					'    module.exports = { SerializeAddon: SerializeAddon };',
					'  }',
					'})();',
				].join('\n')
			);
		}
		if (addonSlug === 'image') {
			return makeJsResponse(
				[
					'(function(){',
					'  class ImageAddon {',
					'    activate(){}',
					'    onImageAdded(){ return { dispose(){} }; }',
					'    dispose(){}',
					'  }',
					'  if (typeof define === "function" && define.amd) {',
					'    define(["exports"], function(exports){ exports.ImageAddon = ImageAddon; });',
					'  } else if (typeof module === "object" && module && module.exports) {',
					'    module.exports = { ImageAddon: ImageAddon };',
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
	// Relax CSP for the injected preload hook, importmap, Wisp sockets, and workers on ?vibeosPreload= loads.
	let out = html.replace(/require-trusted-types-for\s+'script'\s*;?/gi, '');
	out = out.replace(/default-src\s+'none'/i, "default-src 'self' data: blob: https: wss: ws:");
	out = out.replace(/(script-src\s+[^;]*)/i, (match) => {
		let next = match;
		if (!next.includes("'unsafe-inline'")) next += " 'unsafe-inline'";
		if (!next.includes('https:')) next += ' https:';
		return next;
	});
	out = out.replace(/(connect-src\s+[^;]*)/i, (match) => {
		let next = match;
		if (!next.includes('wss:')) next += ' wss:';
		if (!next.includes('blob:')) next += ' blob:';
		if (!next.includes('data:')) next += ' data:';
		return next;
	});
	out = out.replace(/(font-src\s+[^;]*)/i, (match) => {
		let next = match;
		if (!next.includes('data:')) next += ' data:';
		if (!next.includes('blob:')) next += ' blob:';
		if (!next.includes('https:')) next += ' https:';
		return next;
	});
	if (!/worker-src\s+/i.test(out)) {
		out = out.replace(/(script-src\s+[^;]*;)/i, "$1 worker-src 'self' blob: data:;");
	}
	const safeToken = JSON.stringify(String(token));
	const importMap =
		'<script type="importmap">{"imports":{"vscode-file://vscode-app/opt/vscode/resources/app.asar/out/vs/workbench/workbench.desktop.main.js":"/electron-apps/vscode/app/out/vs/workbench/workbench.desktop.main.js","vscode-file://vscode-app/opt/vscode/resources/app.asar/":"/electron-apps/vscode/app/"}}</script>';
	const hookScript =
		'<script>(function(){try{var p=window.parent&&window.parent.__vibeosElectronPreloads;var f=p&&p[' +
		safeToken +
		'];if(typeof f==="function")f(window);}catch(e){console.error("[vibeos/electron-preload]",e);}})();</script>';
	const shortcutGuardScript =
		'<script>(function(){function s(e){var k=e.key;if(!k)return false;if(k==="F1"||k==="F3"||k==="F5")return !e.altKey;if(!(e.ctrlKey||e.metaKey)||e.altKey)return false;var l=k.toLowerCase();if(l==="c"||l==="v"||l==="x"||l==="a"||l==="z"||l==="y")return false;if(e.shiftKey)return l==="p"||l==="f"||l==="s";return l==="s"||l==="o"||l==="p"||l==="f"||l==="g"||l==="h"||l==="k"||l==="l";}function h(e){if(!e.defaultPrevented&&s(e))e.preventDefault();}function b(){window.removeEventListener("keydown",h,false);window.addEventListener("keydown",h,false);}b();window.addEventListener("load",function(){b();setTimeout(b,1500);});})();</script>';
	const injected = importMap + hookScript + shortcutGuardScript;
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
			new Response('vibeos-vscode-sw', {
				status: 200,
				statusText: 'OK',
				headers: {
					'Content-Type': 'text/plain; charset=utf-8',
					'Cache-Control': 'no-store',
					'X-VibeOS-VSCode-SW': '1',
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
					if (url.pathname.endsWith('/out/vs/workbench/workbench.desktop.main.js')) {
						const rawJs = await cached.text();
						const target = 'this.restore(i)}),e}';
						const patched = rawJs.includes(target)
							? rawJs.replace(
									target,
									'this.restore(i);try{var _vh=window.parent&&window.parent.__vibeosOnVscodeWorkbenchStartup;if(typeof _vh==="function")_vh(window,t,{ILanguageModelsService:dr,IChatAgentService:Gs,IContextKeyService:le,IChatEntitlementService:Ro,IExtensionManagementService:Cc,IExtensionManagementServerService:yh,IExtensionGalleryService:Ol});}catch(_ve){console.warn("[vibeos/vscode-ai]",_ve);}}),e}'
								)
							: rawJs;
						const headers = new Headers(cached.headers);
						headers.set('Content-Type', 'application/javascript; charset=utf-8');
						headers.set('Cross-Origin-Resource-Policy', 'same-origin');
						headers.set('Cross-Origin-Embedder-Policy', 'credentialless');
						headers.delete('Content-Length');
						return new Response(patched, {
							status: cached.status,
							statusText: cached.statusText,
							headers,
						});
					}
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
			.catch(
				(err) =>
					new Response('VS Code Service Worker error: ' + (err && err.message ? err.message : String(err)), {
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
