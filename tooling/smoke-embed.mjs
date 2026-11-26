// Real Chromium verification of the desktop embedded in a host page (src/dom/embed.ts,
// docs/EMBED.md). The script bundles src/dom/embed.ts as a host does (one ES module defining
// __VIBEOS_EMBED__, its stylesheets' root-relative urls rebased next to embed.css), serves it
// under a neutral directory with vibeOS's static files beside it, and drives a minimal host page
// whose BrowserHost lends the browser plain iframe tabs and a fetch passthrough:
//
//   node tooling/smoke-embed.mjs
//
// It starts its own headless Chromium with a fresh profile under /tmp/vbembed-* and a server on
// VIBEOS_EMBED_PORT (default 4460), and stops both and deletes the profile and the bundle when
// it ends. VIBEOS_EMBED_CDP_PORT (default 9465) is the Chromium's debugging port and
// VIBEOS_CHROMIUM its binary. The bundler is esbuild when the repository resolves it, else the
// one named by VIBEOS_EMBED_ESBUILD (an esbuild package directory, such as a host's), else
// Vite's library build, which the repository has. VIBEOS_SCREENSHOT_DIR (default the OS temp
// dir's vibeos-smoke-shots) gets embed-*.png.
import assert from 'node:assert/strict';
import { buildCommits } from './build-commits.mjs';
import { spawn } from 'node:child_process';
import { createReadStream, mkdtempSync, rmSync } from 'node:fs';
import { mkdir, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const serverPort = Number(process.env.VIBEOS_EMBED_PORT ?? 4460);
const cdpPort = Number(process.env.VIBEOS_EMBED_CDP_PORT ?? 9465);
if (cdpPort === 9357) throw new Error('VIBEOS_EMBED_CDP_PORT must not be 9357');
const chromium = process.env.VIBEOS_CHROMIUM ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
const shotDir = process.env.VIBEOS_SCREENSHOT_DIR ?? join(tmpdir(), 'vibeos-smoke-shots');
const origin = `http://127.0.0.1:${serverPort}`;
// the neutral directory the host serves the bundle from, as powerMouse does
const base = '/a1b2c3d4/';
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

// vibeOS's static files next to embed.js: the host's list (powerMouse scripts/vibeos.mjs) and
// the directories the desktop reads since (docs/EMBED.md)
const staticFiles = [
	['tango', 'tango'],
	['appfiles', 'appfiles'],
	['public/cursors', 'cursors'],
	['public/icons', 'icons'],
	['public/stomp-bookmarks', 'stomp-bookmarks'],
	['public/licenses', 'licenses'],
	['public/fonts', 'fonts'],
	['LICENSE.md', 'LICENSE.md'],
	['themes', 'themes'],
	['public/dusk', 'dusk'],
	['public/wasm-apps', 'wasm-apps'],
];

// a stylesheet's root-relative url names a file next to embed.css; another site's stylesheet
// is left out (powerMouse's vibeos-rebase plugin)
const rebaseCss = (text) =>
	text
		.replace(/@import\s+url\(\s*['"]?https?:[^)]*\)\s*;/g, '')
		.replace(/url\(\s*(['"]?)\/(?!\/)/g, 'url($1./');

const scratch = mkdtempSync(join(tmpdir(), 'vbembed-bundle-'));
const out = join(scratch, 'bundle');
const profile = mkdtempSync('/tmp/vbembed-');
let chrome = null;
let server = null;
let bundler = '';

async function loadEsbuild() {
	const require = createRequire(join(repo, 'package.json'));
	try {
		return { esbuild: require('esbuild'), name: 'esbuild (repository)' };
	} catch {
		// not a dependency of this repository
	}
	const named = process.env.VIBEOS_EMBED_ESBUILD;
	if (named) return { esbuild: createRequire(join(resolve(named), 'package.json'))(resolve(named)), name: `esbuild (${named})` };
	return null;
}

async function bundle() {
	await mkdir(out, { recursive: true });
	const found = await loadEsbuild();
	if (found) {
		const { esbuild, name } = found;
		const rebased = {
			name: 'vibeos-rebase',
			setup(builder) {
				builder.onResolve({ filter: /^\/[^/]/ }, ({ path, kind }) =>
					kind === 'url-token' ? { path: `.${path}`, external: true } : undefined);
				builder.onLoad({ filter: /\.css$/ }, async ({ path }) => ({
					contents: (await readFile(path, 'utf8')).replace(/@import\s+url\(\s*['"]?https?:[^)]*\)\s*;/g, ''),
					loader: 'css',
				}));
			},
		};
		await esbuild.build({
			entryPoints: { embed: join(repo, 'src/dom/embed.ts') },
			bundle: true,
			format: 'esm',
			target: 'es2022',
			minify: true,
			outdir: out,
			define: { __VIBEOS_EMBED__: 'true', __VIBEOS_COMMITS__: JSON.stringify(buildCommits(repo)) },
			tsconfigRaw: {},
			plugins: [rebased],
			logLevel: 'warning',
		});
		bundler = `${name} ${esbuild.version}`;
	} else {
		const { build, version } = await import(join(repo, 'node_modules/vite/dist/node/index.js'));
		await build({
			configFile: false,
			root: repo,
			publicDir: false,
			logLevel: 'error',
			mode: 'production',
			define: { __VIBEOS_EMBED__: 'true', __VIBEOS_COMMITS__: JSON.stringify(buildCommits(repo)) },
			build: {
				outDir: out,
				emptyOutDir: true,
				copyPublicDir: false,
				target: 'es2022',
				minify: true,
				lib: {
					entry: join(repo, 'src/dom/embed.ts'),
					formats: ['es'],
					fileName: () => 'embed.js',
					cssFileName: 'embed',
				},
			},
		});
		for (const name of await readdir(out))
			if (name.endsWith('.css')) await writeFile(join(out, name), rebaseCss(await readFile(join(out, name), 'utf8')));
		bundler = `Vite ${version} library build`;
	}
	const css = (await readdir(out)).filter((name) => name.endsWith('.css'));
	assert.ok(css.includes('embed.css'), 'the bundle has no embed.css: ' + css.join(', '));
	for (const [from, to] of staticFiles) await symlink(join(repo, from), join(out, to));
}

const types = {
	'.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html; charset=utf-8',
	'.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png', '.svg': 'image/svg+xml',
	'.gif': 'image/gif', '.jpg': 'image/jpeg', '.cur': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain',
	'.md': 'text/markdown', '.map': 'application/json',
};

// the host page: plain iframe tabs in #frames, a fetch passthrough, the bundle's module
const hostPage = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Embed smoke host</title><link rel="icon" href="data:,">
<style>
html, body { margin: 0; height: 100%; font-family: serif; background: #222; }
#frames { position: fixed; inset: 0; }
#frames > iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; visibility: hidden; }
#frames > iframe.shown { visibility: visible; }
/* a host without moveBefore keeps its frames and lays them over the desktop (powerMouse's
   body.vibeos-overlay) */
body.overlay #frames { z-index: 10; pointer-events: none; }
body.overlay #frames > iframe { pointer-events: auto; }
</style></head>
<body><div id="frames"></div>
<script type="module">
const frames = document.getElementById('frames');
// ?overlay: a browser without the atomic move, as vibeOS sees it
const overlay = new URLSearchParams(location.search).has('overlay');
if (overlay) {
	delete Element.prototype.moveBefore;
	document.body.classList.add('overlay');
}
const tabs = [];
const log = { created: [], closed: [], activated: [], returned: [], menus: 0, left: 0, fetched: [] };
const watchers = new WeakMap();
const changed = (tab) => { for (const callback of [...(watchers.get(tab) ?? [])]) callback(); };
let desktop = null;
const makeTab = (url) => {
	const element = document.createElement('iframe');
	element.src = url;
	frames.append(element);
	let title = url;
	let loading = true;
	element.addEventListener('load', () => {
		loading = false;
		try { title = element.contentDocument.title || url; } catch {}
		changed(tab);
	});
	const tab = {
		get element() { return element; },
		url: () => { try { return element.contentWindow.location.href; } catch { return url; } },
		title: () => title,
		icon: () => null,
		loading: () => loading,
		canGoBack: () => false,
		canGoForward: () => false,
		navigate: (next) => { element.src = next; },
		back: () => {},
		forward: () => {},
		reload: () => element.contentWindow.location.reload(),
		stop: () => {},
		close: () => {
			const at = tabs.indexOf(tab);
			if (at >= 0) tabs.splice(at, 1);
			log.closed.push(url);
			element.remove();
			changed(tab);
		},
		closed: () => !tabs.includes(tab),
		watch: (callback) => {
			const set = watchers.get(tab) ?? new Set();
			watchers.set(tab, set);
			set.add(callback);
			return () => set.delete(callback);
		},
	};
	tabs.push(tab);
	return tab;
};
const host = {
	leaveLabel: 'Smoke host',
	leave: () => { log.left++; desktop.hide(); },
	controller: () => new Promise(() => {}),
	createTab: (url) => { log.created.push(url); return makeTab(url); },
	activate: (tab) => { log.activated.push(tabs.indexOf(tab)); },
	returnTab: (tab) => {
		log.returned.push(tabs.indexOf(tab));
		if (!overlay && tab.element.parentNode !== frames) frames.moveBefore(tab.element, null);
	},
	openMenu: () => { log.menus++; },
	fetch: (url, init) => { log.fetched.push(url); return fetch(url, init); },
	relay: null,
};
const sheet = document.createElement('link');
sheet.rel = 'stylesheet';
sheet.href = '${base}embed.css';
const styled = new Promise((done, fail) => { sheet.onload = done; sheet.onerror = () => fail(new Error('embed.css did not load')); });
document.head.append(sheet);
const [module] = await Promise.all([import('${base}embed.js'), styled]);
await Promise.all([400, 600, 700].map((weight) => document.fonts.load(weight + ' 16px "Open Sans"')));
window.smoke = { tabs, log, makeTab, frames, module, host };
desktop = module.mountDesktop(host);
window.smoke.desktop = desktop;
</script></body></html>`;

// a host tab: a page with a marker, tall enough to scroll
const tabPage = (n) => `<!doctype html><html><head><meta charset="utf-8"><title>Host tab ${n}</title></head>
<body style="margin:0;font:16px serif"><h1>Host tab ${n}</h1><div style="height:5000px;background:linear-gradient(#fff,#9cf)"></div>
<script>window.loads = (window.loads || 0) + 1;</script></body></html>`;

function serve() {
	server = createServer(async (request, response) => {
		const url = new URL(request.url, origin);
		const headers = {
			'Cross-Origin-Opener-Policy': 'same-origin',
			'Cross-Origin-Embedder-Policy': 'require-corp',
			'Cross-Origin-Resource-Policy': 'same-origin',
			'Cache-Control': 'no-store',
		};
		try {
			if (url.pathname === '/') {
				response.writeHead(200, { ...headers, 'Content-Type': types['.html'] });
				response.end(hostPage);
				return;
			}
			if (url.pathname === '/tab.html') {
				response.writeHead(200, { ...headers, 'Content-Type': types['.html'] });
				response.end(tabPage(Number(url.searchParams.get('n')) || 0));
				return;
			}
			if (url.pathname.startsWith(base)) {
				const path = normalize(join(out, decodeURIComponent(url.pathname.slice(base.length))));
				if (path !== out && !path.startsWith(out + sep)) throw new Error('outside');
				const info = await stat(path);
				if (info.isFile()) {
					response.writeHead(200, { ...headers, 'Content-Type': types[extname(path)] ?? 'application/octet-stream', 'Content-Length': info.size });
					createReadStream(path).pipe(response);
					return;
				}
			}
		} catch {
			// a missing file is a 404
		}
		response.writeHead(404, headers);
		response.end('not found');
	});
	return new Promise((done, fail) => {
		server.once('error', fail);
		server.listen(serverPort, '127.0.0.1', done);
	});
}

async function startChromium() {
	chrome = spawn(chromium, [
		'--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`,
		'--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1600,1000', 'about:blank',
	], { stdio: 'ignore' });
	for (let i = 0; i < 100; i++) {
		try {
			const version = await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json();
			if (version.Browser) return version.Browser;
		} catch {
			// not listening yet
		}
		await pause(100);
	}
	throw new Error('Chromium did not start');
}

const problems = [];
const requests = [];
let ws = null;
let nextId = 1;
const pending = new Map();
const send = (method, params = {}) => {
	const id = nextId++;
	return new Promise((done, fail) => {
		const timer = setTimeout(() => { pending.delete(id); fail(new Error('CDP timeout: ' + method)); }, 30000);
		pending.set(id, { done: (value) => { clearTimeout(timer); done(value); }, fail: (error) => { clearTimeout(timer); fail(error); } });
		ws.send(JSON.stringify({ id, method, params }));
	});
};
const evaluate = async (expression) => {
	const answer = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
	if (answer.exceptionDetails) throw new Error(answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text);
	return answer.result.value;
};
const eventually = async (expression, test, label, timeout = 15000) => {
	const end = Date.now() + timeout;
	let last;
	while (Date.now() < end) {
		last = await evaluate(expression);
		if (test(last)) return last;
		await pause(100);
	}
	throw new Error(`Timed out: ${label} (last ${JSON.stringify(last)})`);
};
const mouse = (type, x, y, pressed = false) => send('Input.dispatchMouseEvent', {
	type, x: Math.round(x), y: Math.round(y),
	button: type === 'mousePressed' || type === 'mouseReleased' || pressed ? 'left' : 'none',
	buttons: pressed ? 1 : 0, ...(type === 'mousePressed' || type === 'mouseReleased' ? { clickCount: 1 } : {}),
});
const shot = async (name) => {
	await mkdir(shotDir, { recursive: true });
	const image = await send('Page.captureScreenshot', { format: 'png' });
	await writeFile(join(shotDir, `embed-${name}.png`), Buffer.from(image.data, 'base64'));
};

const results = [];
const check = async (name, run) => {
	const detail = await run();
	results.push({ name, ...(detail === undefined ? {} : { detail }) });
	console.log(`PASS ${name}${detail === undefined ? '' : ' ' + JSON.stringify(detail)}`);
};

// what the page knows of the windows: per browser window, its z order, bounds, state and the
// host tabs (by index in smoke.tabs) its panels hold, in strip order
const windowsState = `(() => {
	const { tabs } = window.smoke;
	return [...document.querySelectorAll('#vibeos-root .vo-window:has(.vibe-browser)')].map((win) => {
		const strip = [...win.querySelectorAll('.vibe-browser-tab')];
		strip.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
		return {
			id: win.dataset.windowId ?? null,
			z: Number(win.style.zIndex) || 0,
			hidden: win.hidden,
			inert: win.inert,
			bounds: [win.offsetLeft, win.offsetTop, win.offsetWidth, win.offsetHeight],
			tabs: strip.map((button) => {
				const panel = document.getElementById(button.getAttribute('aria-controls'));
				const frame = panel?.querySelector('iframe');
				return tabs.findIndex((tab) => tab.element === frame);
			}),
			selected: strip.findIndex((button) => button.getAttribute('aria-selected') === 'true'),
		};
	}).sort((a, b) => a.z - b.z);
})()`;
// the frames' documents: still the same ones (marker), never reloaded, scroll kept
const framesState = `window.smoke.tabs.map((tab) => {
	try {
		const view = tab.element.contentWindow;
		return { marker: view.marker ?? null, loads: view.loads, scroll: Math.round(view.scrollY), inHost: tab.element.parentNode === window.smoke.frames };
	} catch (error) { return { error: String(error) }; }
})`;

try {
	await bundle();
	await serve();
	const browserVersion = await startChromium();
	const target = await (await fetch(`http://127.0.0.1:${cdpPort}/json/new?about:blank`, { method: 'PUT' })).json();
	ws = new WebSocket(target.webSocketDebuggerUrl);
	await new Promise((done, fail) => { ws.addEventListener('open', done, { once: true }); ws.addEventListener('error', fail, { once: true }); });
	ws.addEventListener('message', ({ data }) => {
		const message = JSON.parse(data);
		if (message.method === 'Runtime.exceptionThrown')
			problems.push('exception: ' + (message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text));
		if (message.method === 'Runtime.consoleAPICalled' && (message.params.type === 'error' || message.params.type === 'assert'))
			problems.push('console.error: ' + message.params.args.map((arg) => arg.description ?? arg.value).join(' '));
		if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error')
			problems.push(`log: ${message.params.entry.text} ${message.params.entry.url ?? ''}`);
		if (message.method === 'Network.requestWillBeSent') requests.push(message.params.request.url);
		if (message.method === 'Network.loadingFailed' && !message.params.canceled)
			problems.push(`load failed: ${message.params.errorText} ${message.params.requestId}`);
		if (!message.id) return;
		const operation = pending.get(message.id);
		if (!operation) return;
		pending.delete(message.id);
		if (message.error) operation.fail(new Error(JSON.stringify(message.error)));
		else operation.done(message.result);
	});
	await send('Page.enable');
	await send('Runtime.enable');
	await send('Log.enable');
	await send('Network.enable');
	await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
	console.log(`bundled with ${bundler}, ${browserVersion}`);

	await check('The host page mounts the desktop from its bundle, hidden, with no welcome window', async () => {
		await send('Page.navigate', { url: origin + '/' });
		await eventually('!!window.smoke?.desktop', Boolean, 'mountDesktop');
		const state = await evaluate(`({
			booted: document.getElementById('vibeos-root')?.dataset.booted,
			hidden: document.getElementById('vibeos-root')?.hidden,
			shown: window.smoke.desktop.shown(),
			windows: document.querySelectorAll('#vibeos-root .vo-window').length,
			atomic: typeof Element.prototype.moveBefore === 'function',
			isolated: crossOriginIsolated,
		})`);
		assert.deepEqual(state, { booted: 'true', hidden: true, shown: false, windows: 0, atomic: true, isolated: true });
	});

	await check('show(tabs) opens one browser window per host tab, with the host\'s live frame inside', async () => {
		await evaluate(`(() => {
			for (let n = 1; n <= 3; n++) window.smoke.makeTab('/tab.html?n=' + n);
		})()`);
		await eventually(`window.smoke.tabs.every((tab) => tab.element.contentWindow?.loads === 1)`, Boolean, 'host tabs load');
		await evaluate(`(() => {
			window.smoke.tabs.forEach((tab, i) => { tab.element.contentWindow.marker = 'tab ' + (i + 1); });
			window.smoke.tabs[0].element.contentWindow.scrollTo(0, 500);
			window.smoke.tabs[1].element.contentWindow.scrollTo(0, 700);
			const { tabs } = window.smoke;
			window.smoke.desktop.show(tabs, tabs[1]);
		})()`);
		const windows = await eventually(windowsState, (list) => list.length === 3 && list.every((win) => win.tabs.length === 1 && win.tabs[0] >= 0), 'three windows');
		const frames = await evaluate(framesState);
		frames.forEach((frame, i) => {
			assert.equal(frame.marker, `tab ${i + 1}`, `tab ${i + 1}'s document was replaced`);
			assert.equal(frame.loads, 1, `tab ${i + 1} reloaded`);
			assert.equal(frame.inHost, false, `tab ${i + 1}'s frame is still in the host`);
		});
		assert.equal(frames[0].scroll, 500);
		assert.equal(frames[1].scroll, 700);
		assert.deepEqual(windows.map((win) => win.tabs[0]).sort(), [0, 1, 2]);
		assert.equal(windows.at(-1).tabs[0], 1, 'the focused tab\'s window is not on top');
		const placed = await evaluate(`window.smoke.tabs.every((tab) => tab.element.parentNode.classList.contains('vibe-browser-panel'))`);
		assert.equal(placed, true);
		await shot('shown');
		return { windows: windows.map((win) => ({ tabs: win.tabs, bounds: win.bounds })) };
	});

	await check('The embedded desktop keeps the legacy shell and never starts a native session', async () => {
		const state = await evaluate(`(() => {
			const visible = (node) => {
				if (!node || node.hidden) return false;
				const style = getComputedStyle(node);
				return style.display !== 'none' && style.visibility !== 'hidden' && node.getClientRects().length > 0;
			};
			return {
				panels: [...document.querySelectorAll('#vibeos-root .vo-panel')].filter(visible).length,
				applications: visible(document.querySelector('#vibeos-root .vo-applications')),
				sessions: [...document.querySelectorAll('iframe')].filter((frame) => {
					try { return !!frame.contentWindow.vibeosSession; } catch { return false; }
				}).length,
				nativeApps: window.vibeosApps.list().filter((app) => app.id.startsWith('native-')).map((app) => app.id),
				nativeRequests: performance.getEntriesByType('resource').filter((entry) => new URL(entry.name).pathname.startsWith('/native/')).map((entry) => entry.name),
			};
		})()`);
		assert.ok(state.panels > 0 && state.applications, JSON.stringify(state));
		assert.equal(state.sessions, 0, 'an embedded desktop starts no native session');
		assert.deepEqual(state.nativeApps, [], 'an embedded desktop has no native applications');
		assert.deepEqual(state.nativeRequests, [], 'an embedded desktop requests no native runtime');
	});

	await check('adopt(tab) puts a tab the host opened in the window on top, live', async () => {
		await evaluate(`window.smoke.makeTab('/tab.html?n=4')`);
		await eventually(`window.smoke.tabs[3].element.contentWindow?.loads === 1`, Boolean, 'tab 4 load');
		await evaluate(`(() => {
			const view = window.smoke.tabs[3].element.contentWindow;
			view.marker = 'tab 4';
			view.scrollTo(0, 300);
			window.smoke.desktop.adopt(window.smoke.tabs[3]);
		})()`);
		const windows = await eventually(windowsState, (list) => list.at(-1).tabs.includes(3), 'adopted tab in the top window');
		assert.deepEqual(windows.at(-1).tabs, [1, 3]);
		const frame = (await evaluate(framesState))[3];
		assert.deepEqual(frame, { marker: 'tab 4', loads: 1, scroll: 300, inHost: false });
	});

	await check('runKey(\'newTab\') opens a tab in the top window, and its first address is a new host tab', async () => {
		await evaluate(`window.smoke.desktop.runKey('newTab')`);
		await eventually(windowsState, (list) => list.at(-1).tabs.length === 3 && list.at(-1).tabs[2] === -1, 'new tab');
		await evaluate(`(() => {
			const win = [...document.querySelectorAll('#vibeos-root .vo-window:has(.vibe-browser)')].sort((a, b) => Number(b.style.zIndex) - Number(a.style.zIndex))[0];
			const address = win.querySelector('.vibe-browser-address');
			address.value = '${origin}/tab.html?n=5';
			win.querySelector('.vibe-browser-toolbar').requestSubmit();
		})()`);
		await eventually(`window.smoke.tabs[4]?.element.contentWindow?.loads === 1`, Boolean, 'host tab 5');
		const log = await evaluate('window.smoke.log.created');
		assert.deepEqual(log, [`${origin}/tab.html?n=5`]);
		const windows = await eventually(windowsState, (list) => list.at(-1).tabs.includes(4), 'tab 5 in its window');
		assert.deepEqual(windows.at(-1).tabs, [1, 3, 4]);
		await evaluate(`window.smoke.tabs[4].element.contentWindow.marker = 'tab 5'`);
	});

	await check('A host tab dragged out of its strip and back keeps its document, and the host keeps the tab', async () => {
		const start = await evaluate(`(() => {
			const panel = window.smoke.tabs[3].element.parentNode;
			const button = document.querySelector('[aria-controls="' + panel.id + '"]');
			const box = button.getBoundingClientRect();
			return { x: box.left + box.width / 2, y: box.top + box.height / 2, window: button.closest('.vo-window').dataset.windowId };
		})()`);
		await mouse('mouseMoved', start.x, start.y);
		await mouse('mousePressed', start.x, start.y, true);
		try {
			await mouse('mouseMoved', start.x + 18, start.y + 100, true);
			await eventually(windowsState, (list) => list.length === 4, 'tear-off window');
			await pause(60);
			await mouse('mouseMoved', start.x + 60, start.y + 330, true);
			await pause(60);
		} finally {
			await mouse('mouseReleased', start.x + 60, start.y + 330);
		}
		await pause(200);
		let windows = await evaluate(windowsState);
		const detached = windows.find((win) => win.tabs.includes(3));
		assert.notEqual(detached.id, start.window, 'the tab stayed in its window');
		assert.deepEqual(detached.tabs, [3]);
		let frame = (await evaluate(framesState))[3];
		assert.deepEqual(frame, { marker: 'tab 4', loads: 1, scroll: 300, inHost: false });
		const back = await evaluate(`(() => {
			const root = document.querySelector('[data-window-id="${detached.id}"]');
			const list = root.querySelector('.vibe-browser-tablist').getBoundingClientRect();
			const last = [...root.querySelectorAll('.vibe-browser-tab')].at(-1).getBoundingClientRect();
			const strip = document.querySelector('[data-window-id="${start.window}"] .vibe-browser-tabstrip').getBoundingClientRect();
			return { x: Math.min(list.right - 10, last.right + 45), y: list.top + list.height / 2, toX: strip.left + strip.width / 2, toY: strip.top + strip.height / 2 };
		})()`);
		await mouse('mouseMoved', back.x, back.y);
		await mouse('mousePressed', back.x, back.y, true);
		try {
			await mouse('mouseMoved', (back.x + back.toX) / 2, (back.y + back.toY) / 2, true);
			await pause(60);
			await mouse('mouseMoved', back.toX, back.toY, true);
			await pause(80);
		} finally {
			await mouse('mouseReleased', back.toX, back.toY);
		}
		windows = await eventually(windowsState, (list) => list.length === 3, 'merge');
		const merged = windows.find((win) => win.id === start.window);
		assert.ok(merged.tabs.includes(3), 'the tab did not come back: ' + JSON.stringify(merged));
		assert.equal(merged.tabs.length, 3);
		frame = (await evaluate(framesState))[3];
		assert.deepEqual(frame, { marker: 'tab 4', loads: 1, scroll: 300, inHost: false });
		const log = await evaluate('window.smoke.log');
		assert.deepEqual(log.closed, [], 'the host was told to close a tab');
		assert.equal(await evaluate('window.smoke.tabs.length'), 5);
		return { window: merged.tabs };
	});

	await check('A minimized window is laid out but unseen and inert, its frame keeps its scroll, and it restores', async () => {
		const id = await evaluate(`window.smoke.tabs[0].element.closest('.vo-window').dataset.windowId`);
		await evaluate(`document.querySelector('[data-window-id="${id}"] [aria-label="Minimize window"]').click()`);
		const minimized = await eventually(`(() => {
			const win = document.querySelector('[data-window-id="${id}"]');
			const frame = window.smoke.tabs[0].element;
			const box = frame.getBoundingClientRect();
			return { hidden: win.hidden, inert: win.inert, visibility: getComputedStyle(win).visibility,
				display: getComputedStyle(win).display, frameWidth: Math.round(box.width), frameHeight: Math.round(box.height),
				scroll: Math.round(frame.contentWindow.scrollY), marker: frame.contentWindow.marker };
		})()`, (state) => state.hidden, 'minimize');
		assert.equal(minimized.inert, true);
		assert.equal(minimized.visibility, 'hidden');
		assert.notEqual(minimized.display, 'none');
		assert.ok(minimized.frameWidth > 0 && minimized.frameHeight > 0, 'the minimized frame lost its layout box');
		assert.equal(minimized.scroll, 500);
		assert.equal(minimized.marker, 'tab 1');
		await pause(300);
		// the tasklist restores it: one browser window is its button, more are a
		// group whose popup lists them by title
		const count = await eventually(`document.querySelector('.vo-tasklist-button[data-app-id="browser"]')?.dataset.count`, Boolean, 'tasklist button');
		await evaluate(`document.querySelector('.vo-tasklist-button[data-app-id="browser"]').click()`);
		if (count !== '1') {
			const title = await evaluate(`document.querySelector('[data-window-id="${id}"] .vo-window-title').textContent.trim()`);
			await eventually(`[...document.querySelectorAll('.vo-panel-popup-item')].some((node) => node.textContent.trim() === ${JSON.stringify(title)})`, Boolean, 'tasklist group popup');
			await evaluate(`[...document.querySelectorAll('.vo-panel-popup-item')].find((node) => node.textContent.trim() === ${JSON.stringify(title)}).click()`);
		}
		const restored = await eventually(`(() => {
			const win = document.querySelector('[data-window-id="${id}"]');
			const frame = window.smoke.tabs[0].element;
			return { hidden: win.hidden, inert: win.inert, visibility: getComputedStyle(win).visibility, scroll: Math.round(frame.contentWindow.scrollY) };
		})()`, (state) => !state.hidden, 'restore');
		assert.deepEqual(restored, { hidden: false, inert: false, visibility: 'visible', scroll: 500 });
	});

	let kept = null;
	await check('hide() returns the tabs in window order, their frames back in the host, live', async () => {
		// move the window on top first, by its strip, so its bounds are its own
		const strip = await evaluate(`(() => {
			const win = [...document.querySelectorAll('#vibeos-root .vo-window:has(.vibe-browser)')].sort((a, b) => Number(b.style.zIndex) - Number(a.style.zIndex))[0];
			const list = win.querySelector('.vibe-browser-tablist').getBoundingClientRect();
			const last = [...win.querySelectorAll('.vibe-browser-tab')].at(-1).getBoundingClientRect();
			return { x: Math.min(list.right - 10, last.right + 45), y: list.top + list.height / 2 };
		})()`);
		await mouse('mouseMoved', strip.x, strip.y);
		await mouse('mousePressed', strip.x, strip.y, true);
		try {
			for (let step = 1; step <= 5; step++) {
				await mouse('mouseMoved', strip.x + step * 30, strip.y + step * 40, true);
				await pause(30);
			}
		} finally {
			await mouse('mouseReleased', strip.x + 150, strip.y + 200);
		}
		await pause(200);
		const before = await evaluate(windowsState);
		assert.equal(before.length, 3);
		const expected = before.flatMap((win) => win.tabs);
		const focus = before.at(-1).tabs[before.at(-1).selected];
		await shot('before-hide');
		const result = await evaluate(`(() => {
			const { tabs, focus } = window.smoke.desktop.hide();
			window.smoke.hidden = { tabs, focus };
			return { order: tabs.map((tab) => window.smoke.tabs.indexOf(tab)), focus: window.smoke.tabs.indexOf(focus),
				rootHidden: document.getElementById('vibeos-root').hidden, shown: window.smoke.desktop.shown(),
				windows: document.querySelectorAll('#vibeos-root .vo-window').length };
		})()`);
		assert.deepEqual(result.order, expected);
		assert.equal(result.focus, focus);
		assert.equal(result.rootHidden, true);
		assert.equal(result.shown, false);
		const frames = await evaluate(framesState);
		frames.forEach((frame, i) => {
			assert.equal(frame.inHost, true, `tab ${i + 1}'s frame is not back in the host`);
			assert.equal(frame.marker, `tab ${i + 1}`, `tab ${i + 1}'s document was replaced`);
			assert.equal(frame.loads, 1, `tab ${i + 1} reloaded`);
		});
		assert.equal(frames[0].scroll, 500);
		assert.equal(frames[1].scroll, 700);
		assert.deepEqual(await evaluate('window.smoke.log.closed'), []);
		kept = before;
		return { order: result.order, focus: result.focus };
	});

	await check('show() again puts each tab back in its window, at its bounds', async () => {
		await evaluate(`window.smoke.desktop.show(window.smoke.hidden.tabs, window.smoke.hidden.focus)`);
		const after = await eventually(windowsState, (list) => list.length === kept.length, 'windows again');
		const byTabs = (list) => Object.fromEntries(list.map((win) => [win.tabs.join(','), win.bounds]));
		assert.deepEqual(Object.keys(byTabs(after)).sort(), Object.keys(byTabs(kept)).sort(), 'the windows hold other tabs');
		for (const [key, bounds] of Object.entries(byTabs(kept)))
			bounds.forEach((value, i) => assert.ok(Math.abs(byTabs(after)[key][i] - value) <= 1, `window ${key}: ${byTabs(after)[key]} instead of ${bounds}`));
		assert.equal(after.at(-1).tabs[after.at(-1).selected], kept.at(-1).tabs[kept.at(-1).selected], 'another window is on top');
		const frames = await evaluate(framesState);
		frames.forEach((frame, i) => assert.equal(frame.marker, `tab ${i + 1}`));
		assert.ok(frames.every((frame) => frame.loads === 1 && !frame.inHost));
		await shot('shown-again');
		return { windows: after.map((win) => ({ tabs: win.tabs, bounds: win.bounds })) };
	});

	await check('The panel\'s leave button is the host\'s way back', async () => {
		const button = await evaluate(`(() => {
			const button = document.querySelector('#vibeos-root .vo-panel .vo-leave');
			const box = button?.getBoundingClientRect();
			return button && { text: button.textContent, width: Math.round(box.width), height: Math.round(box.height),
				after: button.previousElementSibling?.classList.contains('vo-applications') ?? false };
		})()`);
		assert.ok(button && button.text === 'Smoke host' && button.width > 0 && button.height > 0, JSON.stringify(button));
		assert.equal(button.after, true, 'the leave button is not next to the applications menu');
		await evaluate(`document.querySelector('#vibeos-root .vo-panel .vo-leave').click()`);
		const state = await evaluate(`({ left: window.smoke.log.left, shown: window.smoke.desktop.shown(), inHost: window.smoke.tabs.every((tab) => tab.element.parentNode === window.smoke.frames) })`);
		assert.deepEqual(state, { left: 1, shown: false, inHost: true });
	});

	await check('Fonts load from the bundle directory, never from another site', async () => {
		const fonts = await evaluate(`({
			loaded: [...document.fonts].filter((face) => face.status === 'loaded').map((face) => face.family.replace(/"/g, '') + ' ' + face.weight),
			check: document.fonts.check('600 13px "Open Sans"'),
			files: performance.getEntriesByType('resource').map((entry) => entry.name).filter((name) => /\\.woff2?$/.test(name)),
		})`);
		assert.ok(fonts.check, 'Open Sans is not available');
		assert.ok(fonts.files.length > 0, 'no font file was loaded');
		assert.ok(fonts.files.every((name) => name.startsWith(`${origin}${base}fonts/`)), fonts.files.join(', '));
		const foreign = requests.filter((url) => !url.startsWith(origin) && !/^(data|blob|about):/.test(url));
		assert.deepEqual(foreign, [], 'requests to other sites');
		return { files: fonts.files.map((name) => name.slice(origin.length)), loaded: fonts.loaded };
	});

	// the host's frames stay where it keeps them, each laid over its window's panel
	const overlayState = `(() => {
		const { tabs, frames } = window.smoke;
		return tabs.map((tab) => {
			const frame = tab.element.getBoundingClientRect();
			let marker = null;
			try { marker = tab.element.contentWindow.marker ?? null; } catch {}
			return {
				inHost: tab.element.parentNode === frames,
				position: tab.element.style.position,
				visibility: tab.element.style.visibility,
				frame: [frame.left, frame.top, frame.width, frame.height].map(Math.round),
				marker,
				loads: tab.element.contentWindow?.loads,
			};
		});
	})()`;
	// which visible panel a host tab lies over: the selected panel of the window whose tab it is
	const panelOf = (index) => `(() => {
		const tab = window.smoke.tabs[${index}];
		for (const win of document.querySelectorAll('#vibeos-root .vo-window:has(.vibe-browser)')) {
			for (const button of win.querySelectorAll('.vibe-browser-tab')) {
				if (button.title !== tab.title()) continue;
				const panel = document.getElementById(button.getAttribute('aria-controls'));
				const box = panel.getBoundingClientRect();
				return { window: win.dataset.windowId, selected: button.getAttribute('aria-selected') === 'true', panel: [box.left, box.top, box.width, box.height].map(Math.round) };
			}
		}
		return null;
	})()`;
	await check('Without moveBefore, show() lays each host frame over its window and leaves it in the host', async () => {
		await send('Page.navigate', { url: origin + '/?overlay=1' });
		await eventually('!!window.smoke?.desktop && typeof Element.prototype.moveBefore === "undefined"', Boolean, 'overlay host');
		await evaluate(`(() => { for (let n = 1; n <= 3; n++) window.smoke.makeTab('/tab.html?n=' + n); })()`);
		await eventually(`window.smoke.tabs.every((tab) => tab.element.contentWindow?.loads === 1 && tab.title().startsWith('Host tab'))`, Boolean, 'overlay tabs load');
		await evaluate(`(() => {
			window.smoke.tabs.forEach((tab, i) => { tab.element.contentWindow.marker = 'tab ' + (i + 1); });
			window.smoke.tabs[0].element.contentWindow.scrollTo(0, 400);
			window.smoke.desktop.show(window.smoke.tabs.slice(0, 2), window.smoke.tabs[0]);
			window.smoke.desktop.adopt(window.smoke.tabs[2]);
		})()`);
		await eventually(windowsState, (list) => list.length === 2, 'two windows');
		await pause(300);
		const frames = await evaluate(overlayState);
		frames.forEach((frame, i) => {
			assert.equal(frame.inHost, true, `tab ${i + 1}'s frame left the host`);
			assert.equal(frame.position, 'fixed', `tab ${i + 1}'s frame is not laid over its panel`);
			assert.equal(frame.marker, `tab ${i + 1}`);
			assert.equal(frame.loads, 1);
		});
		// tab 3 was adopted into tab 1's window (on top), and is its selected tab
		const top = await evaluate(panelOf(2));
		assert.equal(top.selected, true);
		frames[2].frame.forEach((value, i) => assert.ok(Math.abs(value - top.panel[i]) <= 1, `tab 3's frame ${frames[2].frame} is not over its panel ${top.panel}`));
		assert.equal(frames[2].visibility, 'visible');
		// tab 1 is in the same window, not selected: hidden; tab 2's window is beneath: covered
		assert.equal(frames[0].visibility, 'hidden');
		assert.equal(frames[1].visibility, 'hidden');
		await shot('overlay');
	});

	await check('Without moveBefore, a host tab dragged to its own window is laid over the new window', async () => {
		const start = await evaluate(`(() => {
			const button = [...document.querySelectorAll('#vibeos-root .vibe-browser-tab')].find((node) => node.title === window.smoke.tabs[2].title());
			const box = button.getBoundingClientRect();
			return { x: box.left + box.width / 2, y: box.top + box.height / 2, window: button.closest('.vo-window').dataset.windowId };
		})()`);
		await mouse('mouseMoved', start.x, start.y);
		await mouse('mousePressed', start.x, start.y, true);
		try {
			await mouse('mouseMoved', start.x + 18, start.y + 100, true);
			await eventually(windowsState, (list) => list.length === 3, 'tear-off window');
			await pause(60);
			await mouse('mouseMoved', start.x + 80, start.y + 300, true);
			await pause(60);
		} finally {
			await mouse('mouseReleased', start.x + 80, start.y + 300);
		}
		await pause(300);
		const where = await evaluate(panelOf(2));
		assert.notEqual(where.window, start.window);
		const frames = await evaluate(overlayState);
		assert.equal(frames[2].inHost, true);
		assert.equal(frames[2].marker, 'tab 3');
		assert.equal(frames[2].loads, 1);
		assert.equal(frames[2].visibility, 'visible');
		frames[2].frame.forEach((value, i) => assert.ok(Math.abs(value - where.panel[i]) <= 1, `tab 3's frame ${frames[2].frame} is not over its new panel ${where.panel}`));
		// tab 1 is its window's only tab again, and selected: shown where nothing covers it
		const first = await evaluate(panelOf(0));
		assert.equal(first.selected, true);
		assert.deepEqual(await evaluate('window.smoke.log.closed'), []);
	});

	await check('Without moveBefore, hide() hands the frames back as the host keeps them', async () => {
		const result = await evaluate(`(() => {
			const { tabs } = window.smoke.desktop.hide();
			return tabs.map((tab) => window.smoke.tabs.indexOf(tab));
		})()`);
		assert.deepEqual([...result].sort(), [0, 1, 2]);
		const frames = await evaluate(overlayState);
		frames.forEach((frame, i) => {
			assert.equal(frame.inHost, true);
			assert.equal(frame.position, '', `tab ${i + 1}'s frame keeps the overlay's style`);
			assert.equal(frame.visibility, '');
			assert.equal(frame.marker, `tab ${i + 1}`);
			assert.equal(frame.loads, 1);
		});
		assert.equal(await evaluate(`Math.round(window.smoke.tabs[0].element.contentWindow.scrollY)`), 400);
		assert.equal(await evaluate(`window.smoke.tabs.some((tab) => tab.element.inert)`), false);
		assert.deepEqual(await evaluate('window.smoke.log.closed'), []);
	});

	await check('No console errors, exceptions or failed loads', async () => {
		await pause(500);
		assert.deepEqual(problems, []);
		const bundled = requests.filter((url) => url.startsWith(origin + base));
		return { requests: requests.length, bundleFiles: bundled.length, kernel: bundled.some((url) => url.endsWith('/dusk/loader.js')) };
	});
	console.log(`embed smoke: ${results.length} PASS`);
} catch (error) {
	console.error('FAIL', error instanceof Error ? error.stack : error);
	if (problems.length) console.error('page problems:', problems);
	try { await shot('failure'); } catch { /* no page */ }
	process.exitCode = 1;
} finally {
	try { ws?.close(); } catch { /* closed */ }
	chrome?.kill('SIGTERM');
	server?.close();
	await pause(300);
	rmSync(profile, { recursive: true, force: true });
	rmSync(scratch, { recursive: true, force: true });
}
