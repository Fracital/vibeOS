import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import {
	FORCE_X86_EMULATION_FLAG,
	listCompiledXpWasmApps,
	normalizeXpExeName,
	resolveXpAppRoute,
} from './xpWasmAppRouter.ts';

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

const REQUIRED_NATIVE_WASM_APPS = [
	'explorer.exe',
	'iexplore.exe',
	'notepad.exe',
	'calc.exe',
	'mspaint.exe',
	'cmd.exe',
	'taskmgr.exe',
	'regedit.exe',
	'charmap.exe',
	'winver.exe',
	'clipbrd.exe',
	'sndvol32.exe',
	'mplay32.exe',
	'winmine.exe',
	'freecell.exe',
	'sol.exe',
	'spider.exe',
	'mshearts.exe',
	'wordpad.exe',
	'dxdiag.exe',
	'sndrec32.exe',
	'magnify.exe',
	'osk.exe',
];

const REQUIRED_WEBVIEW_APPS = ['claude', 'antigravity', 'vscode', 'supermium'];

test('all 23+ compiled Windows XP apps route to zero-emulation WASM with real .wasm files on disk', () => {
	assert.ok(listCompiledXpWasmApps().length >= 27, 'expected at least 27 routed XP/WebView apps');
	for (const exe of REQUIRED_NATIVE_WASM_APPS) {
		const route = resolveXpAppRoute(exe);
		assert.equal(route.mode, 'wasm', `expected ${exe} to route to wasm`);
		assert.equal(route.kind, 'native-wasm');
		assert.equal(route.runtime, 'vibe-wasm');
		const diskPath = resolve(process.cwd(), 'public', route.moduleUrl.replace(/^\//, ''));
		assert.ok(existsSync(diskPath), `missing compiled WASM module on disk for ${exe}: ${diskPath}`);
	}

	// Path/case/argument normalization works cleanly.
	const fullPathRoute = resolveXpAppRoute('"C:\\WINDOWS\\system32\\NOTEPAD.EXE" readme.txt');
	assert.equal(fullPathRoute.mode, 'wasm');
	assert.equal(fullPathRoute.exe, 'notepad.exe');
	assert.equal(fullPathRoute.moduleUrl, '/vibedos-wasm/vibe-notepad.wasm');
	assert.equal(normalizeXpExeName('calc'), 'calc.exe');
});

test('modern WebView apps route to ComWebViewDomHost + V8Js2WasmRuntime without x86 emulation', () => {
	for (const app of REQUIRED_WEBVIEW_APPS) {
		const route = resolveXpAppRoute(app);
		assert.equal(route.mode, 'wasm', `expected ${app} to route to webview-wasm`);
		assert.equal(route.kind, 'webview-wasm');
		assert.equal(route.runtime, 'ComWebViewDomHost+V8Js2WasmRuntime');
	}
});

test('unported third-party EXEs fall back to emulate with no-wasm-port, and forceX86Emulation overrides all', () => {
	const thirdParty = resolveXpAppRoute('C:\\Program Files\\CustomVendor\\mystery_tool.exe');
	assert.deepEqual(thirdParty, {
		mode: 'emulate',
		exe: 'mystery_tool.exe',
		reason: 'no-wasm-port',
	});

	localStorage.setItem(FORCE_X86_EMULATION_FLAG, '1');
	try {
		const forced = resolveXpAppRoute('notepad.exe');
		assert.deepEqual(forced, {
			mode: 'emulate',
			exe: 'notepad.exe',
			reason: 'forced-x86-emulation',
		});
	} finally {
		localStorage.removeItem(FORCE_X86_EMULATION_FLAG);
	}
});
