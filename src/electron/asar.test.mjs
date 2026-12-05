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
			!path.extname(specifier) &&
			context.parentURL?.startsWith('file://')
		) {
			const parentDir = path.dirname(fileURLToPath(context.parentURL));
			const tsCandidate = path.resolve(parentDir, `${specifier}.ts`);
			if (fs.existsSync(tsCandidate)) {
				return { url: pathToFileURL(tsCandidate).href, shortCircuit: true };
			}
		}
		return nextResolve(specifier, context);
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
		element: { style: {}, isConnected: true, parentNode: null },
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

console.log(
	`PASS: parsed & booted vesktop@${pkg.version} app.asar (${allFiles.length} files, main.js=${mainStat.size} bytes, tray.png=${png.byteLength} bytes, splash.webp=${protoSplash.bytes.byteLength} bytes)`
);
