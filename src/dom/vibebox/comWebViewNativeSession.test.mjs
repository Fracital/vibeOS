import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.')) {
			const parentDir = context.parentURL ? dirname(fileURLToPath(context.parentURL)) : process.cwd();
			if (specifier.endsWith('.js')) {
				const tsPath = resolve(parentDir, specifier.slice(0, -3) + '.ts');
				if (existsSync(tsPath)) {
					return next(specifier.slice(0, -3) + '.ts', context);
				}
			}
			if (!/\.[a-z]+$/i.test(specifier)) {
				const tsPath = resolve(parentDir, specifier + '.ts');
				if (existsSync(tsPath)) {
					return next(specifier + '.ts', context);
				}
				const indexTsPath = resolve(parentDir, specifier, 'index.ts');
				if (existsSync(indexTsPath)) {
					return next(specifier + '/index.ts', context);
				}
			}
		}
		return next(specifier, context);
	},
	load(url, context, next) {
		if (url.split('?')[0].endsWith('.css')) {
			return { format: 'module', shortCircuit: true, source: 'export default "";' };
		}
		return next(url, context);
	},
});

if (typeof globalThis.location === 'undefined') {
	globalThis.location = {
		href: 'http://localhost:4321/',
		origin: 'http://localhost:4321',
		protocol: 'http:',
		hostname: 'localhost',
		port: '4321',
		search: '',
		pathname: '/',
	};
}
if (typeof globalThis.window === 'undefined') {
	globalThis.window = globalThis;
}
if (typeof globalThis.self === 'undefined') {
	globalThis.self = globalThis;
}
if (typeof globalThis.window.addEventListener !== 'function') {
	globalThis.window.addEventListener = () => {};
	globalThis.window.removeEventListener = () => {};
}
if (typeof globalThis.localStorage === 'undefined') {
	const store = new Map();
	globalThis.localStorage = {
		getItem: (k) => (store.has(k) ? store.get(k) : null),
		setItem: (k, v) => {
			store.set(String(k), String(v));
		},
		removeItem: (k) => {
			store.delete(k);
		},
		clear: () => {
			store.clear();
		},
	};
}

const { vibeBoxStore } = await import('./model.ts');
const { VibeNativeWinSession } = await import('./vibeNativeWinSession.ts');

test('VibeNativeWinSession routes iexplore.exe, claude, antigravity, vscode, and supermium to ComWebViewHost with 0 x86 emulator spawns', () => {
	const xp = vibeBoxStore.getVms().find((vm) => vm.presetKey === 'vibedos-winxp');
	assert.ok(xp, 'expected vibedos-winxp preset');

	const session = new VibeNativeWinSession(xp);
	const created = [];
	const navigated = [];
	const closed = [];

	session.attachComWebViewHost({
		onCreate(viewId, kind, hwnd, rect) {
			created.push({ viewId, kind, hwnd, rect });
		},
		onNavigate(viewId, targetUrl, proxiedUrl) {
			navigated.push({ viewId, targetUrl, proxiedUrl });
		},
		onClose(viewId) {
			closed.push(viewId);
		},
	});

	assert.ok(session.getComWebViewRegistry(), 'expected registerWebViewComShims to initialize registry');

	const apps = [
		{ cmd: 'iexplore.exe', expectedKind: 'webbrowser2', expectedHost: 'google.com' },
		{ cmd: 'claude', expectedKind: 'webview2', expectedHost: 'claude.ai' },
		{ cmd: 'antigravity', expectedKind: 'webview2', expectedHost: 'antigravity.google' },
		{ cmd: 'vscode', expectedKind: 'webview2', expectedHost: 'vscode.dev' },
		{ cmd: 'supermium', expectedKind: 'supermium', expectedHost: 'google.com' },
	];

	for (const app of apps) {
		const route = session.resolveAppRoute(app.cmd);
		assert.equal(route.mode, 'wasm', `expected ${app.cmd} to route to wasm`);

		// Verify co-executor refuses to spawn an x86 worker for this app.
		session.getExeCoExecutor().handleEvent({ type: 'open', winId: 100 + created.length, exe: app.cmd });
		assert.equal(
			session.getExeCoExecutor().getActiveSessions().size,
			0,
			`expected 0 x86 emulator spawns for ${app.cmd}`
		);

		const mounted = session.mountComWebViewForApp(app.cmd);
		assert.ok(mounted, `expected ${app.cmd} to mount a live ComWebView frame`);
		assert.equal(mounted.kind, app.expectedKind);
		assert.ok(mounted.url.includes(app.expectedHost), `unexpected url ${mounted.url}`);
		assert.ok(
			mounted.proxiedUrl.startsWith('/scripts/stomp/process/'),
			`expected Stomp proxy URL, got ${mounted.proxiedUrl}`
		);
	}

	assert.equal(created.length, 5);
	assert.equal(navigated.length, 5);
	assert.equal(session.getMountedWebViews().length, 5);

	// Non-WebView native WASM app does not mount a WebView and still spawns 0 x86 emulators.
	assert.equal(session.mountComWebViewForApp('notepad.exe'), null);
	session.getExeCoExecutor().handleEvent({ type: 'open', winId: 999, exe: 'notepad.exe' });
	assert.equal(session.getExeCoExecutor().getActiveSessions().size, 0);

	session.closeAllComWebViews();
	assert.equal(closed.length, 5);
	assert.equal(session.getMountedWebViews().length, 0);
});
