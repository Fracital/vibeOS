import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import {
	FORCE_X86_EMULATION_FLAG,
	getEditionWasmModuleUrls,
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
	'msedge.exe',
	'edge.exe',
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
	'wmplayer.exe',
	'moviemk.exe',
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
	'dwm.exe',
	// Windows 3.1 & cross-era classic programs
	'progman.exe',
	'control.exe',
	'winfile.exe',
	'write.exe',
	'calendar.exe',
	'cardfile.exe',
	'clock.exe',
	'winhelp.exe',
	'winhlp32.exe',
	'pifedit.exe',
	'recorder.exe',
	'terminal.exe',
	'sysedit.exe',
	'pbrush.exe',
	'reversi.exe',
	'winchat.exe',
	// NT 3.5 / Win2k / Admin
	'taskman.exe',
	'musrmgr.exe',
	'lusrmgr.exe',
	'windisk.exe',
	'diskmgmt.exe',
	'eventvwr.exe',
	'perfmon.exe',
	'winmsd.exe',
	'msinfo32.exe',
	'regedt32.exe',
	'mmc.exe',
	'ntbackup.exe',
	// Windows CE 3.0..8.0
	'gwes.exe',
	'iesample.exe',
	'pword.exe',
	'pxl.exe',
	'activesync.exe',
	// Windows 10 build 14354
	'shellexperiencehost.exe',
	'startmenuexperiencehost.exe',
	'searchui.exe',
	'applicationframehost.exe',
	'systemsettings.exe',
	'powershell.exe',
	// MS-DOS 3.30 / 6.00
	'command.exe',
	'fdisk.exe',
	'chkdsk.exe',
	'dblspace.exe',
	'memmaker.exe',
	'smartdrv.exe',
	'dosshell.exe',
	'edit.exe',
	'qbasic.exe',
	'defrag.exe',
	'scandisk.exe',
	'mscdex.exe',
];

const REQUIRED_WEBVIEW_APPS = ['claude', 'antigravity', 'vscode', 'code', 'supermium'];

test('all 79 compiled cross-era Windows/CE/DOS apps route to zero-emulation WASM with real .wasm files on disk', () => {
	assert.ok(listCompiledXpWasmApps().length >= 84, 'expected at least 84 routed native/WebView apps');
	for (const exe of REQUIRED_NATIVE_WASM_APPS) {
		const route = resolveXpAppRoute(exe);
		assert.equal(route.mode, 'wasm', `expected ${exe} to route to wasm`);
		assert.equal(route.kind, 'native-wasm');
		assert.equal(route.runtime, 'vibe-wasm');
		const diskPath = resolve(process.cwd(), 'public', route.moduleUrl.replace(/^\//, ''));
		assert.ok(existsSync(diskPath), `missing compiled WASM module on disk for ${exe}: ${diskPath}`);
	}

	// Verify every single registered app (native + webview) points to an existing .wasm file.
	for (const exe of listCompiledXpWasmApps()) {
		const route = resolveXpAppRoute(exe);
		assert.equal(route.mode, 'wasm', `expected registered app ${exe} to route to wasm`);
		const diskPath = resolve(process.cwd(), 'public', route.moduleUrl.replace(/^\//, ''));
		assert.ok(existsSync(diskPath), `missing compiled WASM module on disk for ${exe}: ${diskPath}`);
	}

	// Path/case/argument normalization works cleanly.
	const fullPathRoute = resolveXpAppRoute('"C:\\WINDOWS\\system32\\NOTEPAD.EXE" readme.txt');
	assert.equal(fullPathRoute.mode, 'wasm');
	assert.equal(fullPathRoute.exe, 'notepad.exe');
	assert.equal(fullPathRoute.moduleUrl, '/vibedos-wasm/vibe-notepad.wasm');
	assert.equal(normalizeXpExeName('calc'), 'calc.exe');

	// Verify key Win3.1 and cross-era mappings explicitly.
	assert.equal(resolveXpAppRoute('progman.exe').moduleUrl, '/vibedos-wasm/vibe-win31.wasm');
	assert.equal(resolveXpAppRoute('winfile.exe').moduleUrl, '/vibedos-wasm/vibe-win31-apps.wasm');
	assert.equal(resolveXpAppRoute('pbrush.exe').moduleUrl, '/vibedos-wasm/vibe-mspaint.wasm');
	assert.equal(resolveXpAppRoute('reversi.exe').moduleUrl, '/vibedos-wasm/nt51-reversi.wasm');
	assert.equal(resolveXpAppRoute('winchat.exe').moduleUrl, '/vibedos-wasm/nt51-winchat.wasm');
	assert.equal(resolveXpAppRoute('taskman.exe').moduleUrl, '/vibedos-wasm/vibe-nt35.wasm');
	assert.equal(resolveXpAppRoute('mmc.exe').moduleUrl, '/vibedos-wasm/vibe-nt-admin.wasm');
	assert.equal(resolveXpAppRoute('gwes.exe').moduleUrl, '/vibedos-wasm/vibe-wince.wasm');
	assert.equal(resolveXpAppRoute('pword.exe').moduleUrl, '/vibedos-wasm/vibe-wince-apps.wasm');
	assert.equal(resolveXpAppRoute('powershell.exe').moduleUrl, '/vibedos-wasm/vibe-win10.wasm');
	assert.equal(resolveXpAppRoute('fdisk.exe').moduleUrl, '/vibedos-wasm/vibe-dos330.wasm');
	assert.equal(resolveXpAppRoute('dblspace.exe').moduleUrl, '/vibedos-wasm/vibe-dos60.wasm');
	assert.equal(resolveXpAppRoute('dosshell.exe').moduleUrl, '/vibedos-wasm/vibe-dos-utils.wasm');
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

test('getEditionWasmModuleUrls returns unique existing .wasm URLs for every Windows edition', () => {
	const editions = [
		'win101',
		'win203',
		'win30',
		'win31',
		'win95',
		'win98',
		'winme',
		'winnt31',
		'winnt35',
		'winnt4',
		'win2k',
		'winxp',
		'winxp-x64',
		'tinyvista',
		'tiny7',
		'tiny81',
		'tiny10',
		'tiny11',
		'wince3',
		'wince800',
	];
	for (const edition of editions) {
		const urls = getEditionWasmModuleUrls(edition);
		assert.ok(urls.length > 0, `expected non-empty WASM module list for ${edition}`);
		assert.equal(new Set(urls).size, urls.length, `expected unique WASM URLs for ${edition}`);
		for (const url of urls) {
			assert.ok(url.endsWith('.wasm'), `expected .wasm URL for ${edition}: ${url}`);
			const diskPath = resolve(process.cwd(), 'public', url.replace(/^\//, ''));
			assert.ok(existsSync(diskPath), `missing WASM file for ${edition}: ${diskPath}`);
		}
	}
});
