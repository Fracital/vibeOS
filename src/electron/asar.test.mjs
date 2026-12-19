// Unit test for the real Electron ASAR reader, protocol resolver, and boot loader
// against Vencord/Vesktop v1.7.2 app.asar.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseAsar } from './asar.ts';

// Resolve extensionless relative TypeScript imports when running directly under Node.
registerHooks({
	resolve(specifier, context, nextResolve) {
		if (
			(specifier.startsWith('./') || specifier.startsWith('../')) &&
			context.parentURL?.startsWith('file://')
		) {
			const parentDir = path.dirname(fileURLToPath(context.parentURL));
			if (specifier.endsWith('.js')) {
				const jsCandidate = path.resolve(parentDir, specifier);
				if (!fs.existsSync(jsCandidate)) {
					const tsCandidate = path.resolve(parentDir, `${specifier.slice(0, -3)}.ts`);
					if (fs.existsSync(tsCandidate)) {
						return { url: pathToFileURL(tsCandidate).href, shortCircuit: true };
					}
				}
			}
			if (!path.extname(specifier)) {
				const tsCandidate = path.resolve(parentDir, `${specifier}.ts`);
				if (fs.existsSync(tsCandidate)) {
					return { url: pathToFileURL(tsCandidate).href, shortCircuit: true };
				}
				const indexCandidate = path.resolve(parentDir, specifier, 'index.ts');
				if (fs.existsSync(indexCandidate)) {
					return { url: pathToFileURL(indexCandidate).href, shortCircuit: true };
				}
			}
		}
		return nextResolve(specifier, context);
	},
	load(url, context, nextLoad) {
		if (url.split('?')[0].endsWith('.css')) {
			return { format: 'module', source: 'export default "";', shortCircuit: true };
		}
		return nextLoad(url, context);
	},
});

const here = path.dirname(fileURLToPath(import.meta.url));
const asarPath = path.resolve(here, '../../public/electron-apps/vesktop/app.asar');

const raw = fs.readFileSync(asarPath);
const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
const archive = parseAsar(bytes);

// 1. package.json verification
assert.equal(archive.exists('package.json'), true, 'package.json must exist');
const pkg = JSON.parse(archive.readText('package.json'));
assert.equal(pkg.name, 'vesktop', `expected name='vesktop', got '${pkg.name}'`);
assert.equal(pkg.version, '1.7.2', `expected version='1.7.2', got '${pkg.version}'`);
assert.equal(pkg.main, 'dist/js/main.js', `expected main='dist/js/main.js', got '${pkg.main}'`);

// 2. dist/js/main.js verification (> 300KB)
assert.equal(archive.exists('dist/js/main.js'), true, 'dist/js/main.js must exist');
const mainStat = archive.stat('dist/js/main.js');
assert.equal(mainStat.isFile(), true, 'dist/js/main.js must be a file');
assert.ok(mainStat.size > 300_000, `expected dist/js/main.js size > 300KB, got ${mainStat.size}`);
const mainBytes = archive.readFile('dist/js/main.js');
assert.equal(mainBytes.byteLength, mainStat.size, 'readFile byteLength must match stat.size');

// 3. Preload scripts verification (preload.js, splashPreload.js, updaterPreload.js)
for (const preloadFile of ['dist/js/preload.js', 'dist/js/splashPreload.js', 'dist/js/updaterPreload.js']) {
	assert.equal(archive.exists(preloadFile), true, `${preloadFile} must exist`);
	assert.ok(archive.readText(preloadFile).length > 0, `${preloadFile} must be non-empty`);
}
assert.ok(
	archive.readText('dist/js/splashPreload.js').includes('VesktopSplashNative'),
	'splashPreload.js must expose VesktopSplashNative'
);

// 4. static/tray.png PNG header verification
assert.equal(archive.exists('static/tray.png'), true, 'static/tray.png must exist');
const png = archive.readFile('static/tray.png');
const pngMagic = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
for (let i = 0; i < pngMagic.length; i++) {
	assert.equal(png[i], pngMagic[i], `PNG magic byte ${i} mismatch`);
}

// 5. readdir / listFiles / missing path checks
const distJsEntries = archive.readdir('dist/js');
assert.ok(distJsEntries.includes('main.js'), 'readdir(dist/js) must include main.js');
assert.ok(distJsEntries.includes('preload.js'), 'readdir(dist/js) must include preload.js');
assert.ok(distJsEntries.includes('splashPreload.js'), 'readdir(dist/js) must include splashPreload.js');
const allFiles = archive.listFiles();
assert.ok(allFiles.length >= 40, `expected >= 40 files in ASAR, got ${allFiles.length}`);
assert.equal(archive.exists('does/not/exist.txt'), false, 'missing file must return false');
assert.throws(() => archive.readFile('does/not/exist.txt'), /ENOENT/);

// 6. vesktop:// custom protocol asset resolution on static/views/splash.html
const { resolveAsarHtmlAssets, BrowserWindow } = await import('./browserWindow.ts');
const { bootAsarBytes } = await import('./loader.ts');

assert.equal(archive.exists('static/views/splash.html'), true, 'static/views/splash.html must exist');
assert.equal(archive.exists('static/splash.webp'), true, 'static/splash.webp must exist');
const splashHtml = archive.readText('static/views/splash.html');
assert.ok(splashHtml.includes('vesktop://assets/splash'), 'splash.html must reference vesktop://assets/splash');

const resolvedSplashFallback = await resolveAsarHtmlAssets(splashHtml, 'static/views/splash.html', archive);
assert.ok(
	!resolvedSplashFallback.includes('vesktop://assets/splash'),
	'vesktop://assets/splash must be replaced with a data URL'
);
assert.ok(
	resolvedSplashFallback.includes('src="data:image/webp;base64,'),
	'vesktop://assets/splash must inline as image/webp data URL'
);
assert.ok(resolvedSplashFallback.includes('<style>'), 'relative common.css must be inlined as <style>');

// 7. bootAsarBytes with real Vesktop app.asar + protocol handler + preload + DesktopWindow reuse
if (typeof globalThis.window === 'undefined') {
	globalThis.window = globalThis;
}
if (typeof globalThis.document === 'undefined') {
	globalThis.document = {
		createElement(tag) {
			return {
				tagName: tag.toUpperCase(),
				style: {},
				src: '',
				srcdoc: '',
				title: '',
				addEventListener() {},
			};
		},
	};
}

let openWindowCalls = 0;
let closeWindowCalls = 0;
const makeMockDesktopWindow = () => {
	const content = {
		style: {},
		replaceChildren() {},
	};
	return {
		element: {
			style: {},
			dataset: {},
			classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
			isConnected: true,
			parentNode: null,
		},
		content,
		setTitle() {},
		setIcon() {},
		setAppId() {},
		setBounds() {},
		setSize() {},
		setKeepAbove() {},
		focus() {},
		minimize() {},
		toggleMaximize() {},
		isMaximized: () => false,
		close() {
			closeWindowCalls++;
		},
	};
};

const mockApi = {
	openWindow(spec) {
		openWindowCalls++;
		const win = makeMockDesktopWindow();
		spec.render?.(win);
		return win;
	},
	openWebApp() {
		openWindowCalls++;
		return makeMockDesktopWindow();
	},
	openBrowser() {},
	openEmulator() {},
	changeWallpaper() {},
};

const booted = bootAsarBytes(mockApi, bytes, {
	appId: 'vesktop',
	name: 'Vesktop',
});
assert.equal(booted.bootError, null, `expected bootError=null, got ${String(booted.bootError)}`);
assert.equal(booted.manifest.name, 'vesktop');

// Wait one microtask turn so app.whenReady().then(...) registers protocol.handle('vesktop', ...).
await new Promise((r) => setTimeout(r, 20));
assert.equal(
	booted.runtime.protocol.isProtocolHandled('vesktop'),
	true,
	'Vesktop main.js must register vesktop:// protocol handler'
);

const protoSplash = await booted.runtime._resolveProtocolUrl('vesktop://assets/splash');
assert.ok(protoSplash, 'vesktop://assets/splash must resolve via registered protocol handler');
assert.equal(protoSplash.mimeType, 'image/webp', `expected image/webp, got ${protoSplash.mimeType}`);
assert.equal(
	protoSplash.bytes.byteLength,
	archive.stat('static/splash.webp').size,
	'resolved splash bytes must match static/splash.webp size'
);

const resolvedSplashViaHandler = await resolveAsarHtmlAssets(
	splashHtml,
	'static/views/splash.html',
	archive,
	booted.runtime._resolveProtocolUrl
);
assert.ok(
	resolvedSplashViaHandler.includes('src="data:image/webp;base64,'),
	'protocol handler resolution must produce image/webp data URL'
);

// 8. BrowserWindow reuses existing DesktopWindow across mountView calls without closing/reopening
const prevOpenCalls = openWindowCalls;
const prevCloseCalls = closeWindowCalls;
const bw = new BrowserWindow({ api: mockApi, title: 'Reuse Test' });
const win1 = bw.mountView(() => {});
const win2 = bw.mountView(() => {});
assert.strictEqual(win1, win2, 'mountView must reuse existing DesktopWindow instance');
assert.equal(openWindowCalls, prevOpenCalls + 1, 'openWindow should only be called once');
assert.equal(closeWindowCalls, prevCloseCalls, 'DesktopWindow should not be closed on view reuse');
bw.close();

// 9. Real splashPreload.js execution via __vibeosElectronPreloads, contextBridge, ipcRenderer, and cleanup
const splashWin = new booted.runtime.BrowserWindow({
	title: 'Vesktop Splash Test',
	webPreferences: {
		preload: '/opt/vesktop/resources/app.asar/dist/js/splashPreload.js',
	},
});
await splashWin.loadURL('vesktop://static/views/splash.html?fg=%23ffffff&bg=%231e1f22');
const preloadRegistry = globalThis.window.__vibeosElectronPreloads;
assert.ok(preloadRegistry, 'window.__vibeosElectronPreloads must exist');
const preloadTokens = Object.keys(preloadRegistry);
assert.ok(preloadTokens.length >= 1, 'preload hook must be registered for splashWin');
const latestToken = preloadTokens[preloadTokens.length - 1];

const mockIframeWin = {
	location: { search: '' },
	document: {
		documentElement: {
			style: {
				props: {},
				setProperty(k, v) {
					this.props[k] = v;
				},
			},
			classList: {
				classes: new Set(),
				add(c) {
					this.classes.add(c);
				},
			},
		},
		addEventListener(ev, fn) {
			if (ev === 'DOMContentLoaded') fn();
		},
	},
};
preloadRegistry[latestToken](mockIframeWin);
assert.ok(
	mockIframeWin.VesktopSplashNative && typeof mockIframeWin.VesktopSplashNative.onUpdateMessage === 'function',
	'splashPreload.js must expose VesktopSplashNative.onUpdateMessage on iframeWindow via contextBridge'
);
assert.equal(mockIframeWin.document.documentElement.style.props['--fg'], '#ffffff');
assert.equal(mockIframeWin.document.documentElement.style.props['--bg'], '#1e1f22');

let receivedSplashMsg = null;
mockIframeWin.VesktopSplashNative.onUpdateMessage((msg) => {
	receivedSplashMsg = msg;
});
splashWin.webContents.send('update-splash-message', 'Starting Vesktop...');
assert.equal(receivedSplashMsg, 'Starting Vesktop...', 'webContents.send must reach ipcRenderer.on in preload');

splashWin.close();
assert.equal(
	Object.prototype.hasOwnProperty.call(preloadRegistry, latestToken),
	false,
	'preload hook must be cleaned up on BrowserWindow.close()'
);

// Clean up any booted windows so Node exits cleanly.
for (const win of [...booted.runtime._ownedWindows]) {
	win.destroy();
}

// 10. Wisp/libcurl transport (wispFetch), net.fetch, net.request, http/https shims
const { wispFetch, resetWispTransport, WISP_ENDPOINT, LIBCURL_WASM_PATH } = await import('./wispNet.ts');

const curlCalls = [];
let loadedWasmUrl = null;
let configuredWispUrl = null;
const mockLibcurl = {
	ready: false,
	websocket_url: '',
	async load_wasm(url) {
		loadedWasmUrl = url;
		this.ready = true;
	},
	set_websocket(url) {
		configuredWispUrl = url;
		this.websocket_url = url;
	},
	async fetch(url, init = {}) {
		curlCalls.push({ url, init });
		const method = (init.method || 'GET').toUpperCase();
		if (method === 'HEAD') {
			return new Response(null, {
				status: 200,
				statusText: 'OK',
				headers: { 'x-via': 'wisp-head' },
			});
		}
		if (method === 'POST') {
			const bodyBytes = init.body instanceof Uint8Array ? init.body : new TextEncoder().encode(String(init.body || ''));
			return new Response(bodyBytes, {
				status: 201,
				statusText: 'Created',
				headers: { 'content-type': 'application/octet-stream', 'x-via': 'wisp-post' },
			});
		}
		return new Response(JSON.stringify({ ok: true, url }), {
			status: 200,
			statusText: 'OK',
			headers: { 'content-type': 'application/json', 'x-via': 'wisp-get' },
		});
	},
};

const prevLibcurl = globalThis.libcurl;
globalThis.libcurl = mockLibcurl;
resetWispTransport();

try {
	const ghRes = await wispFetch('https://github.com/Vendicated/Vencord/releases/latest');
	assert.equal(loadedWasmUrl, LIBCURL_WASM_PATH, 'ensureWispTransport must load libcurl.wasm');
	assert.equal(configuredWispUrl, WISP_ENDPOINT, 'ensureWispTransport must set wss://holywisp.fracit.al/');
	assert.equal(ghRes.status, 200);
	assert.equal(ghRes.headers.get('x-via'), 'wisp-get');
	const ghJson = await ghRes.json();
	assert.equal(ghJson.ok, true);

	// HEAD request must succeed with null body
	const headRes = await wispFetch('https://api.github.com/repos/Vendicated/Vencord', { method: 'HEAD' });
	assert.equal(headRes.status, 200);
	assert.equal(headRes.headers.get('x-via'), 'wisp-head');

	// POST request with binary body
	const payload = new Uint8Array([1, 2, 3, 4]);
	const postRes = await wispFetch('https://discord.com/api/v9/test', {
		method: 'POST',
		headers: { 'X-Test': '1' },
		body: payload,
	});
	assert.equal(postRes.status, 201);
	const echoed = new Uint8Array(await postRes.arrayBuffer());
	assert.deepEqual([...echoed], [1, 2, 3, 4]);

	// AbortSignal rejection
	const ac = new AbortController();
	ac.abort();
	await assert.rejects(() => wispFetch('https://github.com/aborted', { signal: ac.signal }), /aborted/i);

	// Electron net.fetch: file:// resolves ASAR, https:// routes through Wisp
	const asarPkgRes = await booted.runtime.net.fetch('file:///opt/vesktop/resources/app.asar/package.json');
	assert.equal(asarPkgRes.status, 200);
	const asarPkgJson = await asarPkgRes.json();
	assert.equal(asarPkgJson.name, 'vesktop');

	const netGhRes = await booted.runtime.net.fetch('https://github.com/Vendicated/Vencord');
	assert.equal(netGhRes.status, 200);
	assert.equal(netGhRes.headers.get('x-via'), 'wisp-get');

	// Electron net.request: full ClientRequest EventEmitter over Wisp
	const netReqResult = await new Promise((resolve, reject) => {
		const req = booted.runtime.net.request({
			method: 'POST',
			url: 'https://api.github.com/echo',
		});
		req.setHeader('Content-Type', 'text/plain');
		assert.equal(req.getHeader('content-type'), 'text/plain');
		req.on('error', reject);
		req.on('response', (res) => {
			const chunks = [];
			res.on('data', (c) => chunks.push(c));
			res.on('end', () => {
				resolve({
					statusCode: res.statusCode,
					via: res.headers['x-via'],
					body: Buffer.concat(chunks).toString('utf8'),
				});
			});
		});
		req.write('hello-wisp');
		req.end();
	});
	assert.equal(netReqResult.statusCode, 201);
	assert.equal(netReqResult.via, 'wisp-post');
	assert.equal(netReqResult.body, 'hello-wisp');

	// Node shims https.get over Wisp
	const httpsMod = booted.shims.resolveBuiltin('https');
	const httpsResult = await new Promise((resolve, reject) => {
		const req = httpsMod.get('https://api.github.com/repos/Vencord/Vesktop', (res) => {
			const chunks = [];
			res.on('data', (c) => chunks.push(c));
			res.on('end', () => {
				resolve({
					statusCode: res.statusCode,
					body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
				});
			});
		});
		req.on('error', reject);
	});
	assert.equal(httpsResult.statusCode, 200);
	assert.equal(httpsResult.body.ok, true);
} finally {
	globalThis.libcurl = prevLibcurl;
	resetWispTransport();
}

// 11. Expanded Electron API coverage checks
assert.equal(booted.runtime.app.getName(), 'Vesktop');
assert.equal(booted.runtime.app.requestSingleInstanceLock(), true);
assert.equal(booted.runtime.app.hasSingleInstanceLock(), true);
booted.runtime.app.releaseSingleInstanceLock();
assert.equal(booted.runtime.app.hasSingleInstanceLock(), false);
assert.ok(Array.isArray(booted.runtime.app.getPreferredSystemLanguages()));
assert.ok(booted.runtime.app.dock && typeof booted.runtime.app.dock.setBadge === 'function');
const gpuInfo = await booted.runtime.app.getGPUInfo('basic');
assert.ok(gpuInfo && typeof gpuInfo === 'object');

// Session cookies + preloads
await booted.runtime.session.defaultSession.cookies.set({
	url: 'https://discord.com',
	name: 'token',
	value: 'abc',
});
const gotCookies = await booted.runtime.session.defaultSession.cookies.get({ name: 'token' });
assert.equal(gotCookies.length, 1);
assert.equal(gotCookies[0].value, 'abc');
booted.runtime.session.defaultSession.setPreloads(['/opt/vesktop/preload.js']);
assert.deepEqual(booted.runtime.session.defaultSession.getPreloads(), ['/opt/vesktop/preload.js']);

// nativeImage PNG IHDR size parsing from real Vesktop static/tray.png
const trayImg = booted.runtime.nativeImage.createFromPath('/opt/vesktop/resources/app.asar/static/tray.png');
assert.equal(trayImg.isEmpty(), false);
const traySize = trayImg.getSize();
assert.ok(traySize.width > 0 && traySize.height > 0, `expected real PNG dimensions, got ${JSON.stringify(traySize)}`);

// MessageChannelMain
const mc = new booted.runtime.MessageChannelMain();
const mcMsg = await new Promise((resolve) => {
	mc.port2.on('message', (ev) => resolve(ev.data));
	mc.port1.postMessage({ hello: 'electron' });
});
assert.deepEqual(mcMsg, { hello: 'electron' });
mc.port1.close();
mc.port2.close();

// Tray, Menu, powerMonitor, crashReporter, webFrame, webUtils, contentTracing, View, BaseWindow
const menu = booted.runtime.Menu.buildFromTemplate([
	{ id: 'open', label: 'Open Vesktop' },
	{ type: 'separator' },
	{ label: 'Sub', submenu: [{ id: 'sub1', label: 'Nested' }] },
]);
assert.ok(menu.getMenuItemById('sub1'), 'Menu.getMenuItemById must search submenus');
const tray = new booted.runtime.Tray(trayImg);
tray.setToolTip('Vesktop');
tray.setContextMenu(menu);
assert.equal(tray.isDestroyed(), false);
tray.destroy();
assert.equal(tray.isDestroyed(), true);

assert.equal(booted.runtime.powerMonitor.getSystemIdleState(60), 'active');
assert.equal(booted.runtime.webUtils.getPathForFile({ path: '/tmp/a.txt' }), '/tmp/a.txt');
booted.runtime.crashReporter.addExtraParameter('app', 'vesktop');
assert.equal(booted.runtime.crashReporter.getParameters().app, 'vesktop');
const view = new booted.runtime.View();
view.setBounds({ x: 0, y: 0, width: 400, height: 300 });
assert.equal(view.getBounds().width, 400);

// 12. Systemwide native module shims + Node ESM/module/v8/perf_hooks/string_decoder shims
const { registerPtyBackend } = await import('./nativeModuleShims.ts');
const { transformEsmToCjs } = await import('./loader.ts');

// node-pty default + custom hookable backend
const nodePty = booted.shims.resolveBuiltin('node-pty');
assert.ok(nodePty && typeof nodePty.spawn === 'function', 'node-pty shim must resolve systemwide');
const pty = nodePty.spawn('/bin/sh', [], { cols: 100, rows: 30 });
assert.equal(pty.cols, 100);
assert.equal(pty.rows, 30);
let ptyEcho = '';
const ptyDisp = pty.onData((d) => {
	ptyEcho += d;
});
pty.write('ls -la\n');
assert.equal(ptyEcho, 'ls -la\n');
pty.resize(120, 40);
assert.equal(pty.cols, 120);
assert.equal(pty.rows, 40);
ptyDisp.dispose();
pty.kill();

let customBackendCalled = false;
registerPtyBackend((file, _args, opts) => {
	customBackendCalled = true;
	return {
		pid: 9999,
		cols: opts.cols ?? 80,
		rows: opts.rows ?? 24,
		process: file,
		handleFlowControl: false,
		onData: () => ({ dispose() {} }),
		onExit: () => ({ dispose() {} }),
		write() {},
		resize() {},
		clear() {},
		kill() {},
		pause() {},
		resume() {},
		on() { return this; },
		removeListener() { return this; },
	};
});
try {
	const hookedPty = nodePty.spawn('/bin/bash', [], { cols: 90, rows: 25 });
	assert.equal(customBackendCalled, true, 'node-pty must delegate to registered PTY backend');
	assert.equal(hookedPty.pid, 9999);
} finally {
	registerPtyBackend(null);
}

// @vscode/sqlite3 CRUD on ItemTable + PRAGMA
const vscodeSqlite = booted.shims.resolveBuiltin('@vscode/sqlite3');
assert.ok(vscodeSqlite && typeof vscodeSqlite.Database === 'function');
const sqliteResult = await new Promise((resolve, reject) => {
	const db = new vscodeSqlite.Database(':memory:', vscodeSqlite.OPEN_READWRITE | vscodeSqlite.OPEN_CREATE, (err) => {
		if (err) return reject(err);
		db.exec('CREATE TABLE IF NOT EXISTS ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)', (e1) => {
			if (e1) return reject(e1);
			db.run('INSERT OR REPLACE INTO ItemTable (key, value) VALUES (?, ?)', ['theme', 'dark-plus'], (e2) => {
				if (e2) return reject(e2);
				db.run('INSERT OR REPLACE INTO ItemTable (key, value) VALUES (?, ?)', ['fontSize', '14'], (e3) => {
					if (e3) return reject(e3);
					db.all('SELECT key, value FROM ItemTable ORDER BY key ASC', (e4, rows) => {
						if (e4) return reject(e4);
						db.get('SELECT value FROM ItemTable WHERE key = ?', ['theme'], (e5, one) => {
							if (e5) return reject(e5);
							db.run('DELETE FROM ItemTable WHERE key = ?', ['fontSize'], (e6) => {
								if (e6) return reject(e6);
								db.all('SELECT key FROM ItemTable', (e7, afterDel) => {
									if (e7) return reject(e7);
									db.close(() => resolve({ rows, one, afterDel }));
								});
							});
						});
					});
				});
			});
		});
	});
});
assert.equal(sqliteResult.rows.length, 2);
assert.equal(sqliteResult.one.value, 'dark-plus');
assert.equal(sqliteResult.afterDel.length, 1);

// better-sqlite3 synchronous CRUD
const BetterSqlite3 = booted.shims.resolveBuiltin('better-sqlite3');
const bdb = new BetterSqlite3(':memory:');
bdb.exec('CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT)');
bdb.prepare('INSERT OR REPLACE INTO ItemTable (key, value) VALUES (?, ?)').run('k1', 'v1');
assert.equal(bdb.prepare('SELECT value FROM ItemTable WHERE key = ?').get('k1').value, 'v1');
assert.equal(bdb.pragma('journal_mode', { simple: true }), 'wal');
bdb.close();

// @vscode/spdlog, @parcel/watcher, chokidar, native-keymap, @vscode/deviceid, keytar, electron-store, vsda, ripgrep
const spdlog = booted.shims.resolveBuiltin('@vscode/spdlog');
const logger = await spdlog.createAsyncRotatingLogger('test', '/tmp/test.log', 1024, 2);
logger.info('hello');
logger.flush();

const watcher = booted.shims.resolveBuiltin('@parcel/watcher');
const sub = await watcher.subscribe('/tmp', () => {});
await sub.unsubscribe();

const keymap = booted.shims.resolveBuiltin('native-keymap');
assert.equal(keymap.getCurrentKeyboardLayout().id, 'us');
assert.equal(keymap.getKeyMap().KeyA.value, 'a');

const deviceIdMod = booted.shims.resolveBuiltin('@vscode/deviceid');
const devId1 = await deviceIdMod.getDeviceId();
const devId2 = await deviceIdMod.getDeviceId();
assert.ok(devId1.length > 10);
assert.equal(devId1, devId2, 'getDeviceId must return stable UUID');

const keytar = booted.shims.resolveBuiltin('keytar');
await keytar.setPassword('vscode.github', 'user1', 'secret-tok');
assert.equal(await keytar.getPassword('vscode.github', 'user1'), 'secret-tok');
assert.equal((await keytar.findCredentials('vscode.github')).length, 1);
assert.equal(await keytar.deletePassword('vscode.github', 'user1'), true);
assert.equal(await keytar.getPassword('vscode.github', 'user1'), null);

const ElectronStore = booted.shims.resolveBuiltin('electron-store');
const store = new ElectronStore({ name: 'test-store', defaults: { a: 1 } });
store.set('nested.val', 'ok');
assert.equal(store.get('nested.val'), 'ok');
assert.equal(store.get('a'), 1);

const vsda = booted.shims.resolveBuiltin('vsda');
assert.equal(new vsda.validator().validate('x'), 'ok');
assert.equal(booted.shims.resolveBuiltin('@vscode/ripgrep-universal').rgPath, '/usr/bin/rg');
assert.equal(booted.shims.resolveBuiltin('native-is-elevated')(), false);

// node:module, node:v8, node:perf_hooks, string_decoder, original-fs
const nodeModule = booted.shims.resolveBuiltin('node:module');
assert.equal(typeof nodeModule.createRequire, 'function');
assert.equal(typeof nodeModule.enableCompileCache, 'function');
const createdReq = nodeModule.createRequire('file:///opt/vesktop/resources/app.asar/dist/js/main.js');
assert.ok(createdReq('node:v8').getHeapStatistics().heap_size_limit > 0);
assert.equal(typeof booted.shims.resolveBuiltin('node:perf_hooks').performance.now, 'function');
const { StringDecoder } = booted.shims.resolveBuiltin('string_decoder');
const sd = new StringDecoder('utf8');
assert.equal(sd.write(new TextEncoder().encode('hello')) + sd.end(), 'hello');
assert.strictEqual(booted.shims.resolveBuiltin('original-fs'), booted.shims.fs);

// transformEsmToCjs checks
const transformed = transformEsmToCjs(
	'import*as fs from"fs";import{app as a}from"electron";const d=import.meta.dirname;async function go(){return await import("./mainImpl.js");}'
);
assert.ok(transformed.includes('var fs=__esm_require("fs")'));
assert.ok(transformed.includes('var{app:a}=__esm_require("electron")'));
assert.ok(transformed.includes('__import_meta.dirname'));
assert.ok(transformed.includes('__dynamic_import("./mainImpl.js")'));

// BrowserWindow additionalArguments + webContents.postMessage MessagePort forwarding
const portWin = new booted.runtime.BrowserWindow({
	title: 'Port & Args Test',
	webPreferences: {
		preload: '/opt/vesktop/resources/app.asar/dist/js/splashPreload.js',
		additionalArguments: ['--vscode-window-config=vscode:test-123'],
	},
});
assert.deepEqual(portWin.webPreferences.additionalArguments, ['--vscode-window-config=vscode:test-123']);
const portMc = new booted.runtime.MessageChannelMain();
let gotPortEvent = null;
booted.runtime.ipcRenderer.on('vscode:port-channel', (_ev, msg, ports) => {
	gotPortEvent = { msg, ports };
});
portWin.webContents.postMessage('vscode:port-channel', { hello: 'port' }, [portMc.port2]);
assert.ok(gotPortEvent && gotPortEvent.msg.hello === 'port' && gotPortEvent.ports.length === 1);
portMc.port1.close();
portMc.port2.close();
portWin.destroy();

// clipboard.has / readBuffer / writeBuffer / readFindText / writeFindText
booted.runtime.clipboard.clear();
assert.equal(booted.runtime.clipboard.has('text/plain'), false);
booted.runtime.clipboard.writeText('hello vibeOS');
assert.equal(booted.runtime.clipboard.has('text/plain'), true);
booted.runtime.clipboard.writeBuffer('vscode/custom', new Uint8Array([1, 2, 3]));
assert.equal(booted.runtime.clipboard.has('vscode/custom'), true);
assert.deepEqual([...booted.runtime.clipboard.readBuffer('vscode/custom')], [1, 2, 3]);
booted.runtime.clipboard.writeFindText('needle');
assert.equal(booted.runtime.clipboard.readFindText(), 'needle');

// MessagePortMain queuing before listener attachment
const queuedMc = new booted.runtime.MessageChannelMain();
queuedMc.port1.postMessage({ queued: 42 });
await new Promise((r) => setTimeout(r, 10));
const receivedQueued = await new Promise((resolve) => {
	queuedMc.port2.on('message', (ev) => resolve(ev.data));
	queuedMc.port2.start();
});
assert.deepEqual(receivedQueued, { queued: 42 });
queuedMc.port1.close();
queuedMc.port2.close();

// utilityProcess.fork custom handler delegation
const { registerUtilityProcessHandler } = await import('./runtime.ts');
let customForkSeen = null;
const unregisterUtility = registerUtilityProcessHandler((modulePath, _args, options, pid) => {
	customForkSeen = { modulePath, serviceName: options.serviceName, pid };
	const EventsMod = booted.shims.resolveBuiltin('events');
	const fake = Object.assign(new EventsMod.EventEmitter(), {
		pid,
		postMessage: () => undefined,
		kill: () => true,
	});
	return fake;
});
try {
	const uproc = booted.runtime.utilityProcess.fork('/opt/vscode/bootstrap-fork.js', [], {
		serviceName: 'ptyHost-test',
	});
	assert.ok(customForkSeen && customForkSeen.serviceName === 'ptyHost-test' && uproc.pid === customForkSeen.pid);
} finally {
	unregisterUtility();
}

// ptyHost utilityProcess IPC protocol: initialize, logger.getRegisteredLoggers, heartbeat, ptyHostWindow
const { createVscodePtyHostHandler, encodeIpcMessage, decodeIpcMessage } = await import('./ptyHost.ts');
const unregisterPtyHost = registerUtilityProcessHandler(createVscodePtyHostHandler());
try {
	const ptyProc = booted.runtime.utilityProcess.fork('/opt/vscode/bootstrap-fork.js', [], {
		serviceName: 'ptyHost-1',
		env: { VSCODE_ESM_ENTRYPOINT: 'vs/platform/terminal/node/ptyHostMain' },
	});
	const mainMc = new booted.runtime.MessageChannelMain();
	const winMc = new booted.runtime.MessageChannelMain();
	ptyProc.postMessage(undefined, [mainMc.port2]);
	ptyProc.postMessage(undefined, [winMc.port2]);

	const makeClient = (port) => {
		const queue = [];
		const waiters = [];
		port.on('message', (ev) => {
			const msg = decodeIpcMessage(ev.data);
			if (waiters.length > 0) {
				waiters.shift()(msg);
			} else {
				queue.push(msg);
			}
		});
		port.start();
		const nextMsg = () =>
			queue.length > 0
				? Promise.resolve(queue.shift())
				: new Promise((resolve) => waiters.push(resolve));
		return {
			send: (header, body) => port.postMessage(encodeIpcMessage(header, body)),
			nextMsg,
		};
	};

	const mainClient = makeClient(mainMc.port1);
	const winClient = makeClient(winMc.port1);

	// Handshake: client sends context string, server responds with [200]
	mainClient.send('ptyHost', undefined);
	const mainInit = await mainClient.nextMsg();
	assert.deepEqual(mainInit.header, [200]);

	winClient.send('window:1', undefined);
	const winInit = await winClient.nextMsg();
	assert.deepEqual(winInit.header, [200]);

	// logger.getRegisteredLoggers must return an iterable array (fixes TypeError: t is not iterable)
	mainClient.send([100, 1, 'logger', 'getRegisteredLoggers'], undefined);
	const loggersResp = await mainClient.nextMsg();
	assert.deepEqual(loggersResp.header, [201, 1]);
	assert.deepEqual(loggersResp.body, []);

	// heartbeat.onBeat fires on subscribe
	mainClient.send([102, 2, 'heartbeat', 'onBeat'], undefined);
	const beatEvt = await mainClient.nextMsg();
	assert.deepEqual(beatEvt.header, [204, 2]);

	// ptyHostWindow direct proxy: getDefaultSystemShell, getProfiles, createProcess, shutdown
	winClient.send([100, 10, 'ptyHostWindow', 'getDefaultSystemShell'], undefined);
	const shellResp = await winClient.nextMsg();
	assert.deepEqual(shellResp.header, [201, 10]);
	assert.equal(shellResp.body, '/bin/dsh');

	winClient.send([100, 11, 'ptyHostWindow', 'getProfiles'], undefined);
	const profResp = await winClient.nextMsg();
	assert.deepEqual(profResp.header, [201, 11]);
	assert.ok(Array.isArray(profResp.body) && profResp.body.length >= 1 && profResp.body[0].path === '/bin/dsh');

	winClient.send([102, 12, 'ptyHostWindow', 'onProcessExit'], undefined);
	winClient.send([100, 13, 'ptyHostWindow', 'createProcess'], [
		{ executable: '/bin/bash', args: ['--init-file', '/tmp/si.sh', '-l'], cwd: '/home/user' },
		'/home/user',
		80,
		24,
		'11',
	]);
	const createResp = await winClient.nextMsg();
	assert.deepEqual(createResp.header, [201, 13]);
	assert.equal(createResp.body, 1);

	winClient.send([100, 14, 'ptyHostWindow', 'shutdown'], [1, true]);
	const shutdownMsgs = [await winClient.nextMsg(), await winClient.nextMsg()];
	const exitEvt = shutdownMsgs.find((m) => Array.isArray(m.header) && m.header[0] === 204 && m.header[1] === 12);
	const shutdownOk = shutdownMsgs.find((m) => Array.isArray(m.header) && m.header[0] === 201 && m.header[1] === 14);
	assert.ok(exitEvt && exitEvt.body && exitEvt.body.id === 1);
	assert.ok(shutdownOk);

	ptyProc.kill();
	mainMc.port1.close();
	mainMc.port2.close();
	winMc.port1.close();
	winMc.port2.close();
} finally {
	unregisterPtyHost();
}

// 13. @sysce/stomp WASM rewriter integration (fallback + live core.wasm SourceMap v3 + CJS/ESM passes)
const {
	initElectronRewriterSync,
	isElectronRewriterReady,
	prewarmElectronRewriter,
	resetElectronRewriter,
	rewriteElectronModule,
} = await import('./rewriter.ts');

resetElectronRewriter();
assert.equal(isElectronRewriterReady(), false, 'rewriter must start unloaded after reset');
assert.equal(await prewarmElectronRewriter(), false, 'prewarm must gracefully return false without browser location');
const fallbackOut = rewriteElectronModule('const a = 1;', {
	filename: '/opt/app/fallback.js',
	isModule: false,
});
assert.equal(fallbackOut, 'const a = 1;\n//# sourceURL=/opt/app/fallback.js');

const stompRewriterMod = await import('../../scripts/stomp/rewriter.mjs');
const stompWasmBytes = fs.readFileSync(path.resolve(here, '../../scripts/stomp/core.wasm'));
initElectronRewriterSync(stompRewriterMod, stompWasmBytes);
try {
	assert.equal(isElectronRewriterReady(), true, 'rewriter must report ready after sync init');

	// Wrapped CJS: pass.cjs=false preserves require, attaches inline SourceMap v3 + sourceURL
	const cjsOut = rewriteElectronModule('const fs = require("fs");\nmodule.exports = fs;', {
		filename: '/opt/app/cjs.js',
		isModule: false,
		wrappedCjs: true,
	});
	assert.ok(cjsOut.includes('require("fs")'), 'wrapped CJS must keep direct require binding');
	assert.ok(
		cjsOut.includes('//# sourceMappingURL=data:application/json;charset=utf-8;base64,'),
		'CJS rewrite must emit inline SourceMap v3'
	);
	assert.ok(cjsOut.endsWith('\n//# sourceURL=/opt/app/cjs.js'), 'CJS rewrite must end with sourceURL');
	const mapMatch = cjsOut.match(/sourceMappingURL=data:application\/json;charset=utf-8;base64,([A-Za-z0-9+/=]+)/);
	assert.ok(mapMatch, 'inline source map base64 payload must be present');
	const parsedMap = JSON.parse(Buffer.from(mapMatch[1], 'base64').toString('utf8'));
	assert.equal(parsedMap.version, 3);
	assert.equal(parsedMap.sourceRoot, 'electron://app');
	assert.deepEqual(parsedMap.sources, ['/opt/app/cjs.js']);

	// Standalone ESM-with-require: pass.cjs=true (with lexical shadowing), pass.importMeta=true, pass.imports=true
	const esmOut = rewriteElectronModule(
		'import fs from "fs";\nconst u = import.meta.url;\nconst p = require("path");\nfunction f(require) { return require("local"); }\nexport default { fs, u, p, f };',
		{
			filename: '/opt/app/mod.mjs',
			isModule: true,
			apiName: '__electron_rt',
			resolveImport: (spec) => (spec === 'fs' ? 'node:fs' : spec),
		}
	);
	assert.ok(esmOut.includes('from "node:fs"'), 'ESM bare import must route through resolveImport');
	assert.ok(
		esmOut.includes('__electron_rt.meta("file:///opt/app/mod.mjs").url'),
		'import.meta.url must rewrite to virtual file:// path'
	);
	assert.ok(esmOut.includes('__electron_rt.require("path")'), 'unwrapped ESM require must rewrite via apiName');
	assert.ok(
		esmOut.includes('function f(require) { return require("local"); }'),
		'lexically shadowed require must not be rewritten'
	);
	assert.ok(
		esmOut.includes('//# sourceMappingURL=data:application/json;charset=utf-8;base64,'),
		'ESM rewrite must emit inline SourceMap v3'
	);
	assert.ok(esmOut.endsWith('\n//# sourceURL=/opt/app/mod.mjs'), 'ESM rewrite must end with sourceURL');
} finally {
	resetElectronRewriter();
}

console.log(
	`PASS: parsed & booted vesktop@${pkg.version} app.asar (${allFiles.length} files, main.js=${mainStat.size} bytes, tray.png=${png.byteLength} bytes ${traySize.width}x${traySize.height}, splash.webp=${protoSplash.bytes.byteLength} bytes, wispCalls=${curlCalls.length}) + systemwide native shims & ESM checks`
);
