#!/usr/bin/env node
// Real-EXE Primary Execution & Surface Replacement Verifier.
// Pure Node.js ESM (zero external dependencies: node:fs, node:path, node:url).
//
// Boots public/vibedos-wasm/vibe-core.wasm, opens all 17 core Windows EXEs,
// and verifies:
//   1. vibe_native_win_poll_exe_events emits a real 'open' launch event for each app.
//   2. resolveExeBundle finds a real PE .vab bundle in public/app-bundles/index.json
//      and on disk (flagging any missing real PE).
//   3. vibe_native_win_set_exe_surface accepts both RGBA (a=255) and GDI RGBX (a=0,
//      non-zero RGB) frames, marks the window as having a live EXE surface, and
//      blits the real EXE pixels into the rendered framebuffer.
//   4. Subsequent menu-bar clicks, client clicks, and keyboard input forward directly
//      to vibe_native_win_poll_exe_events ('pointer' and 'key' events) instead of
//      being hijacked by fake recomp handlers.
//
// Writes structured JSON report to /tmp/vibeos-live-audit/real-exe-primary-report.json
// and prints a crisp per-app coverage table.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const WASM_PATH = path.join(REPO_ROOT, 'public', 'vibedos-wasm', 'vibe-core.wasm');
const BUNDLES_DIR = path.join(REPO_ROOT, 'public', 'app-bundles');
const BUNDLES_INDEX_PATH = path.join(BUNDLES_DIR, 'index.json');
const OUT_DIR = '/tmp/vibeos-live-audit';
const OUT_JSON = path.join(OUT_DIR, 'real-exe-primary-report.json');

const WIDTH = 1024;
const HEIGHT = 640;

const EDITIONS = [
	{ slug: 'winxp', label: 'WinXP', editionId: 6, titlebarH: 26 },
	{ slug: 'win7', label: 'Win7', editionId: 8, titlebarH: 28 },
	{ slug: 'win81', label: 'Win8.1', editionId: 10, titlebarH: 28 },
	{ slug: 'win10', label: 'Win10', editionId: 11, titlebarH: 30 },
	{ slug: 'win11', label: 'Win11', editionId: 12, titlebarH: 32 },
];

const RUST_PORT_PRIMARY_SHELL_EXES = new Set(['dwm.exe']);

function isRustPortPrimaryExe(exe) {
	const base = String(exe || '')
		.trim()
		.toLowerCase()
		.replace(/^.*[/\\]/, '');
	return RUST_PORT_PRIMARY_SHELL_EXES.has(base) || RUST_PORT_PRIMARY_SHELL_EXES.has(`${base}.exe`);
}

const CORE_EXES = [
	'notepad.exe',
	'calc.exe',
	'mspaint.exe',
	'wordpad.exe',
	'regedit.exe',
	'winmine.exe',
	'sol.exe',
	'charmap.exe',
	'sndvol32.exe',
	'taskmgr.exe',
	'explorer.exe',
	'control.exe',
	'winver.exe',
	'msinfo32.exe',
	'dxdiag.exe',
	'iexplore.exe',
	'cmd.exe',
];

const LOCKSTEP_FALLBACKS = {
	'msedge.exe': ['win10-msedge@win10', 'vapp-msedge@win10', 'vapp-internet-explorer@win2k'],
	'iexplore.exe': ['vapp-internet-explorer@win2k', 'winxp-iexplore@winxp'],
	'explorer.exe': ['vapp-explorer@winxp'],
	'notepad.exe': ['win10-notepad@win10', 'win7-notepad@win7', 'vapp-notepad@winxp', 'win2k-notepad@winxp'],
	'calc.exe': ['win7-calc@win7', 'win2k-calc@winxp'],
	'mspaint.exe': ['vapp-mspaint@winxp', 'winxp-mspaint@winxp'],
	'taskmgr.exe': ['vapp-taskmgr@winxp', 'win2k-taskmgr@winxp'],
	'cmd.exe': ['win10-cmd@win10', 'win7-cmd@win7', 'vapp-cmd@winxp', 'winxp-cmd@winxp'],
	'control.exe': ['vapp-explorer@winxp'],
	'regedit.exe': ['vapp-regedit@winxp', 'win2k-regedit@winxp'],
	'wordpad.exe': ['vapp-wordpad@winxp', 'winxp-wordpad@winxp'],
	'winmine.exe': ['vapp-winmine@winxp', 'win2k-winmine@winxp'],
	'sol.exe': ['vapp-sol@winxp', 'win2k-sol@winxp'],
	'charmap.exe': ['vapp-charmap@winxp', 'winxp-charmap@winxp'],
	'sndvol32.exe': ['vapp-sndvol32@winxp', 'winxp-sndvol32@winxp'],
	'winver.exe': ['vapp-winver@winxp', 'winxp-winver@winxp'],
	'msinfo32.exe': ['vapp-msinfo32@winxp', 'winxp-msinfo32@winxp'],
	'dxdiag.exe': ['vapp-dxdiag@winxp', 'winxp-dxdiag@winxp'],
	'powershell.exe': ['win11-powershell@win11'],
	'snippingtool.exe': ['win7-snippingtool@win7'],
	'osk.exe': ['winxp-osk@winxp'],
	'mplay32.exe': ['winxp-mplay32@winxp'],
	'spider.exe': ['vapp-spider@winxp', 'winxp-spider@winxp'],
	'freecell.exe': ['vapp-freecell@winxp', 'win2k-freecell@winxp'],
};

const SC_KEY_A = 0x1e;

// ---------------------------------------------------------------------------
// Bundle Resolution (mirrors src/dom/vibebox/vibeExeCoExecutor.ts)
// ---------------------------------------------------------------------------

function normalizeEditionSlug(ed) {
	const s = String(ed || 'winxp').toLowerCase().replace(/[^a-z0-9]/g, '');
	if (s.includes('11')) return 'win11';
	if (s.includes('10')) return 'win10';
	if (s.includes('81') || s.includes('8')) return 'win81';
	if (s.includes('7')) return 'win7';
	if (s.includes('vista')) return 'vista';
	if (s.includes('2000') || s.includes('2k')) return 'win2k';
	return 'winxp';
}

function buildEditionFallbackList(edition) {
	const norm = normalizeEditionSlug(edition);
	const order = [norm, 'win10', 'win7', 'winxp', 'win2k', 'win98', 'win95'];
	return [...new Set(order)];
}

function extractExeBaseAndStem(raw) {
	const cleaned = String(raw || '').trim().replace(/^"+|"+$/g, '');
	const base = cleaned.split(/[\\/]/).pop() || '';
	const exeName = base.toLowerCase();
	const stem = exeName.endsWith('.exe') ? exeName.slice(0, -4) : exeName;
	return { exeName, stem };
}

function resolveExeBundle(exe, bundleId, edition, index) {
	const bundles = index?.bundles || index;
	if (!bundles || typeof bundles !== 'object') return null;

	const keys = Object.keys(bundles);
	const keyByLower = new Map();
	for (const k of keys) keyByLower.set(k.toLowerCase(), k);

	const { exeName, stem } = extractExeBaseAndStem(exe);

	if (bundleId && String(bundleId).trim()) {
		const trimmed = String(bundleId).trim();
		const exact = bundles[trimmed] ? trimmed : keyByLower.get(trimmed.toLowerCase());
		if (exact && bundles[exact]) {
			return { bundleKey: exact, entry: bundles[exact], via: 'explicit_bundleId' };
		}
	}

	if (!stem) return null;

	const direct = keyByLower.get(String(exe).trim().toLowerCase());
	if (direct && bundles[direct]) {
		return { bundleKey: direct, entry: bundles[direct], via: 'direct_key' };
	}

	const editions = buildEditionFallbackList(edition);
	for (const ed of editions) {
		const exactInbox = keyByLower.get(`${ed}-${stem}@${ed}`);
		if (exactInbox && bundles[exactInbox]) {
			return { bundleKey: exactInbox, entry: bundles[exactInbox], via: 'exact_inbox' };
		}
		const prefixInbox = `${ed}-${stem}@`;
		const crossInbox = keys.find((k) => k.toLowerCase().startsWith(prefixInbox));
		if (crossInbox && bundles[crossInbox]) {
			return { bundleKey: crossInbox, entry: bundles[crossInbox], via: 'cross_inbox' };
		}
		const exactVapp = keyByLower.get(`vapp-${stem}@${ed}`);
		if (exactVapp && bundles[exactVapp]) {
			return { bundleKey: exactVapp, entry: bundles[exactVapp], via: 'exact_vapp' };
		}
	}

	const vappPrefix = `vapp-${stem}@`;
	const anyVapp = keys.find((k) => k.toLowerCase().startsWith(vappPrefix));
	if (anyVapp && bundles[anyVapp]) {
		return { bundleKey: anyVapp, entry: bundles[anyVapp], via: 'any_vapp' };
	}

	const suffixToken = `-${stem}@`;
	const anyInbox = keys.find((k) => {
		const lower = k.toLowerCase();
		return !lower.startsWith('vapp-') && lower.includes(suffixToken);
	});
	if (anyInbox && bundles[anyInbox]) {
		return { bundleKey: anyInbox, entry: bundles[anyInbox], via: 'any_inbox' };
	}

	const fallbacks = LOCKSTEP_FALLBACKS[exeName] || [];
	for (const fb of fallbacks) {
		const fk = keyByLower.get(fb.toLowerCase());
		if (fk && bundles[fk]) {
			return { bundleKey: fk, entry: bundles[fk], via: 'fallback' };
		}
	}

	return null;
}

// ---------------------------------------------------------------------------
// WASM Harness
// ---------------------------------------------------------------------------

let cachedWasmModule = null;

function createWasmSession(edition) {
	if (!cachedWasmModule) {
		cachedWasmModule = new WebAssembly.Module(fs.readFileSync(WASM_PATH));
	}
	let fakeNowMs = 1000;
	const instance = new WebAssembly.Instance(cachedWasmModule, {
		env: {
			vibe_host_disk_read: () => 0,
			vibe_host_now_ms: () => fakeNowMs,
			vibe_host_wall_ms: () => 1765756800000 + fakeNowMs,
		},
	});
	const ex = instance.exports;
	const encoder = new TextEncoder();
	const decoder = new TextDecoder();

	const handle = ex.vibe_native_win_create(edition.editionId, WIDTH, HEIGHT);
	if (!handle) {
		throw new Error(`vibe_native_win_create(${edition.editionId}) returned null`);
	}

	function getStatus() {
		const len = ex.vibe_native_win_status_json(handle);
		const ptr = ex.vibe_native_win_status_ptr(handle);
		return JSON.parse(decoder.decode(new Uint8Array(ex.memory.buffer, ptr, len)));
	}

	function renderCopy() {
		const ptr = ex.vibe_native_win_render(handle);
		const w = ex.vibe_native_win_width(handle);
		const h = ex.vibe_native_win_height(handle);
		const rgba = new Uint8Array(w * h * 4);
		rgba.set(new Uint8Array(ex.memory.buffer, ptr, w * h * 4));
		return { width: w, height: h, rgba };
	}

	function launch(cmd) {
		const b = encoder.encode(cmd);
		const p = ex.vibe_alloc(b.length);
		new Uint8Array(ex.memory.buffer, p, b.length).set(b);
		const res = ex.vibe_native_win_launch(handle, p, b.length);
		if (typeof ex.vibe_free === 'function') ex.vibe_free(p, b.length);
		return res;
	}

	function pollExeEvents() {
		if (typeof ex.vibe_native_win_poll_exe_events !== 'function') return [];
		const maxLen = 65536;
		const ptr = ex.vibe_alloc(maxLen);
		let raw = '';
		try {
			const n = ex.vibe_native_win_poll_exe_events(handle, ptr, maxLen) | 0;
			if (n > 0) {
				raw = decoder.decode(new Uint8Array(ex.memory.buffer, ptr, Math.min(n, maxLen)));
			}
		} finally {
			if (typeof ex.vibe_free === 'function') ex.vibe_free(ptr, maxLen);
		}
		if (!raw.trim()) return [];
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed : [];
	}

	function setExeSurface(winId, rgba, w, h) {
		if (typeof ex.vibe_native_win_set_exe_surface !== 'function') return -1;
		const ptr = ex.vibe_alloc(rgba.byteLength);
		new Uint8Array(ex.memory.buffer, ptr, rgba.byteLength).set(rgba);
		let rc = 0;
		try {
			rc = ex.vibe_native_win_set_exe_surface(handle, winId, ptr, w, h) | 0;
		} finally {
			if (typeof ex.vibe_free === 'function') ex.vibe_free(ptr, rgba.byteLength);
		}
		return rc;
	}

	function click(x, y) {
		ex.vibe_native_win_mouse(handle, Math.round(x), Math.round(y), 0);
		ex.vibe_native_win_mouse(handle, Math.round(x), Math.round(y), 1);
		ex.vibe_native_win_mouse(handle, Math.round(x), Math.round(y), 0);
	}

	function tapKey(sc) {
		ex.vibe_native_win_key(handle, sc, 1);
		ex.vibe_native_win_key(handle, sc, 0);
	}

	function tick(dtMs = 16) {
		fakeNowMs += dtMs;
		return ex.vibe_native_win_tick(handle, dtMs);
	}

	function destroy() {
		if (typeof ex.vibe_native_win_destroy === 'function') {
			ex.vibe_native_win_destroy(handle);
		}
	}

	return { getStatus, renderCopy, launch, pollExeEvents, setExeSurface, click, tapKey, tick, destroy };
}

function makeTestSurface(w, h, r, g, b, a) {
	const buf = new Uint8Array(w * h * 4);
	for (let i = 0; i < buf.length; i += 4) {
		buf[i] = r;
		buf[i + 1] = g;
		buf[i + 2] = b;
		buf[i + 3] = a;
	}
	return buf;
}

function countColorMatches(frame, win, titlebarH, targetR, targetG, targetB) {
	const x0 = Math.max(0, Math.floor(win.x + 8));
	const y0 = Math.max(0, Math.floor(win.y + titlebarH + 8));
	const x1 = Math.min(frame.width, Math.ceil(win.x + win.width - 8));
	const y1 = Math.min(frame.height, Math.ceil(win.y + win.height - 8));
	let matches = 0;
	let total = 0;
	for (let y = y0; y < y1; y += 4) {
		const row = y * frame.width * 4;
		for (let x = x0; x < x1; x += 4) {
			const i = row + x * 4;
			total++;
			if (
				Math.abs(frame.rgba[i] - targetR) <= 4 &&
				Math.abs(frame.rgba[i + 1] - targetG) <= 4 &&
				Math.abs(frame.rgba[i + 2] - targetB) <= 4 &&
				frame.rgba[i + 3] === 255
			) {
				matches++;
			}
		}
	}
	return { matches, total };
}

// ---------------------------------------------------------------------------
// Per-EXE Verification
// ---------------------------------------------------------------------------

function verifyExeInEdition(edition, exe, bundleIndex) {
	const rustPortPrimary = isRustPortPrimaryExe(exe);
	const res = {
		edition: edition.slug,
		exe,
		rustPortPrimary,
		exeReplacementMode: null,
		windowCreated: false,
		launchEventEmitted: false,
		launchEventExe: null,
		launchEventBundleId: null,
		bundleResolved: false,
		bundleKey: null,
		bundleVia: null,
		bundleFileExists: false,
		rgbaSurfaceAccepted: false,
		rgbaBlitted: false,
		rgbxAlphaZeroAccepted: false,
		rgbxAlphaZeroBlitted: false,
		menuClickForwarded: false,
		clientClickForwarded: false,
		keyEventForwarded: false,
		error: null,
	};

	let session = null;
	try {
		session = createWasmSession(edition);
		session.tick(16);
		session.pollExeEvents(); // drain startup events

		session.launch(exe);
		session.tick(16);

		const st = session.getStatus();
		const wins = Array.isArray(st.windows) ? st.windows : [];
		const win = wins[wins.length - 1] || null;
		if (!win) {
			res.error = 'no_window_created';
			return res;
		}
		res.windowCreated = true;
		res.exeReplacementMode = win.exeReplacementMode || null;

		// 1. Verify poll_exe_events: rust_port_primary shell EXEs (explorer.exe, dwm.exe)
		//    must NOT emit an x86 'open' event; all other core EXEs must emit 'open'.
		const openEvents = session.pollExeEvents();
		const openEv = openEvents.find((ev) => ev && ev.type === 'open' && ev.winId === win.id);
		if (openEv) {
			res.launchEventEmitted = true;
			res.launchEventExe = openEv.exe || null;
			res.launchEventBundleId = openEv.bundleId || null;
		}

		if (rustPortPrimary) {
			if (res.exeReplacementMode !== 'rust_port_primary') {
				res.error = `expected_rust_port_primary_got_${res.exeReplacementMode}`;
			} else if (res.launchEventEmitted) {
				res.error = 'unexpected_x86_open_event_for_rust_port_primary_exe';
			}
			return res;
		}

		// 2. Verify resolveExeBundle finds a real PE .vab bundle on disk.
		const resolved = resolveExeBundle(
			openEv?.exe || exe,
			openEv?.bundleId || win.vabBundleId,
			edition.slug,
			bundleIndex,
		);
		if (resolved) {
			res.bundleResolved = true;
			res.bundleKey = resolved.bundleKey;
			res.bundleVia = resolved.via;
			const urlRel = resolved.entry?.url || resolved.entry?.file || resolved.entry?.vab || '';
			if (urlRel) {
				const cleanRel = String(urlRel).replace(/^\/+/, '');
				const full = cleanRel.startsWith('app-bundles/')
					? path.join(REPO_ROOT, 'public', cleanRel)
					: path.join(BUNDLES_DIR, cleanRel);
				res.bundleFileExists = fs.existsSync(full) && fs.statSync(full).size > 0;
			} else {
				const guessed = path.join(BUNDLES_DIR, `${resolved.bundleKey}.vab`);
				res.bundleFileExists = fs.existsSync(guessed) && fs.statSync(guessed).size > 0;
			}
		}

		// 3. Verify RGBA (a=255) surface upload + live blit.
		const surfW = Math.max(64, Math.min(320, Math.floor((win.width || 320) - 8)));
		const surfH = Math.max(64, Math.min(240, Math.floor((win.height || 240) - edition.titlebarH - 8)));
		const rgbaSurf = makeTestSurface(surfW, surfH, 0x22, 0x99, 0xdd, 0xff);
		session.setExeSurface(win.id, rgbaSurf, surfW, surfH);
		session.tick(16);
		const stAfterRgba = session.getStatus();
		const winAfterRgba = (stAfterRgba.windows || []).find((w) => w.id === win.id) || win;
		res.rgbaSurfaceAccepted = Number(winAfterRgba.exeFramesRendered || 0) >= 1;
		const frameRgba = session.renderCopy();
		const rgbaMatch = countColorMatches(frameRgba, winAfterRgba, edition.titlebarH, 0x22, 0x99, 0xdd);
		res.rgbaBlitted = rgbaMatch.total > 0 && rgbaMatch.matches > rgbaMatch.total * 0.5;

		// 4. Verify GDI RGBX (a=0, non-zero RGB) surface upload + alpha normalization.
		const prevFrames = Number(winAfterRgba.exeFramesRendered || 0);
		const rgbxSurf = makeTestSurface(surfW, surfH, 0xcc, 0x55, 0x11, 0x00);
		session.setExeSurface(win.id, rgbxSurf, surfW, surfH);
		session.tick(16);
		const stAfterRgbx = session.getStatus();
		const winAfterRgbx = (stAfterRgbx.windows || []).find((w) => w.id === win.id) || winAfterRgba;
		res.rgbxAlphaZeroAccepted = Number(winAfterRgbx.exeFramesRendered || 0) > prevFrames;
		const frameRgbx = session.renderCopy();
		const rgbxMatch = countColorMatches(frameRgbx, winAfterRgbx, edition.titlebarH, 0xcc, 0x55, 0x11);
		res.rgbxAlphaZeroBlitted = rgbxMatch.total > 0 && rgbxMatch.matches > rgbxMatch.total * 0.5;

		// 5. Verify menu-bar click, client click, and keyboard events route to poll_exe_events.
		session.pollExeEvents(); // clear queue
		session.click(winAfterRgbx.x + 28, winAfterRgbx.y + edition.titlebarH + 8);
		const menuEvs = session.pollExeEvents();
		res.menuClickForwarded = menuEvs.some((ev) => ev && ev.type === 'pointer' && ev.winId === win.id);

		session.click(
			winAfterRgbx.x + Math.floor(winAfterRgbx.width * 0.5),
			winAfterRgbx.y + edition.titlebarH + Math.floor((winAfterRgbx.height - edition.titlebarH) * 0.5),
		);
		const clientEvs = session.pollExeEvents();
		res.clientClickForwarded = clientEvs.some((ev) => ev && ev.type === 'pointer' && ev.winId === win.id);

		session.tapKey(SC_KEY_A);
		const keyEvs = session.pollExeEvents();
		res.keyEventForwarded = keyEvs.some((ev) => ev && ev.type === 'key' && ev.winId === win.id);
	} catch (err) {
		res.error = String(err && err.message ? err.message : err);
	} finally {
		if (session) {
			try {
				session.destroy();
			} catch {
				// Ignore cleanup errors.
			}
		}
	}
	return res;
}

function main() {
	if (!fs.existsSync(WASM_PATH)) {
		console.error(`Missing WASM binary: ${WASM_PATH}`);
		process.exit(1);
	}
	const bundleIndex = fs.existsSync(BUNDLES_INDEX_PATH)
		? JSON.parse(fs.readFileSync(BUNDLES_INDEX_PATH, 'utf8'))
		: { bundles: {} };

	const t0 = Date.now();
	const details = [];
	for (const edition of EDITIONS) {
		for (const exe of CORE_EXES) {
			details.push(verifyExeInEdition(edition, exe, bundleIndex));
		}
	}
	const elapsedMs = Date.now() - t0;

	const perExe = CORE_EXES.map((exe) => {
		const rows = details.filter((r) => r.exe === exe);
		const n = rows.length;
		const rustPortPrimary = isRustPortPrimaryExe(exe);
		const sampleBundle = rustPortPrimary
			? 'RUST_1TO1_PORT'
			: rows.find((r) => r.bundleKey)?.bundleKey || 'MISSING';
		return {
			exe,
			mode: rustPortPrimary ? 'rust_port_primary' : 'real_exe_primary',
			editions: n,
			launchEvents: rows.filter((r) => r.launchEventEmitted).length,
			bundleResolved: rows.filter((r) => r.bundleResolved).length,
			bundleOnDisk: rows.filter((r) => r.bundleFileExists).length,
			sampleBundle,
			rgbaAccepted: rows.filter((r) => r.rgbaSurfaceAccepted).length,
			rgbaBlitted: rows.filter((r) => r.rgbaBlitted).length,
			rgbxAccepted: rows.filter((r) => r.rgbxAlphaZeroAccepted).length,
			rgbxBlitted: rows.filter((r) => r.rgbxAlphaZeroBlitted).length,
			menuFwd: rows.filter((r) => r.menuClickForwarded).length,
			clientFwd: rows.filter((r) => r.clientClickForwarded).length,
			keyFwd: rows.filter((r) => r.keyEventForwarded).length,
		};
	});

	const report = {
		generatedAt: new Date().toISOString(),
		wasmPath: path.relative(REPO_ROOT, WASM_PATH),
		elapsedMs,
		editions: EDITIONS.map((e) => e.slug),
		totals: {
			pairs: details.length,
			launchEvents: details.filter((r) => r.launchEventEmitted).length,
			bundleResolved: details.filter((r) => r.bundleResolved).length,
			bundleOnDisk: details.filter((r) => r.bundleFileExists).length,
			rgbaAccepted: details.filter((r) => r.rgbaSurfaceAccepted).length,
			rgbaBlitted: details.filter((r) => r.rgbaBlitted).length,
			rgbxAccepted: details.filter((r) => r.rgbxAlphaZeroAccepted).length,
			rgbxBlitted: details.filter((r) => r.rgbxAlphaZeroBlitted).length,
			menuFwd: details.filter((r) => r.menuClickForwarded).length,
			clientFwd: details.filter((r) => r.clientClickForwarded).length,
			keyFwd: details.filter((r) => r.keyEventForwarded).length,
		},
		perExe,
		details,
	};

	fs.mkdirSync(OUT_DIR, { recursive: true });
	fs.writeFileSync(OUT_JSON, JSON.stringify(report, null, 2));

	console.log('=== Real-EXE Primary Execution & Surface Replacement Report (5 Editions x 17 Core EXEs) ===');
	console.log(
		`${'EXE'.padEnd(15)} ${'MODE'.padEnd(18)} ${'OPEN'.padEnd(6)} ${'VAB'.padEnd(6)} ${'RGBA'.padEnd(6)} ${'RGBX0'.padEnd(6)} ${'MENU'.padEnd(6)} ${'CLICK'.padEnd(6)} ${'KEY'.padEnd(6)} BUNDLE_KEY`,
	);
	for (const row of perExe) {
		console.log(
			`${row.exe.padEnd(15)} ${row.mode.padEnd(18)} ${`${row.launchEvents}/${row.editions}`.padEnd(6)} ${`${row.bundleOnDisk}/${row.editions}`.padEnd(6)} ${`${row.rgbaBlitted}/${row.editions}`.padEnd(6)} ${`${row.rgbxBlitted}/${row.editions}`.padEnd(6)} ${`${row.menuFwd}/${row.editions}`.padEnd(6)} ${`${row.clientFwd}/${row.editions}`.padEnd(6)} ${`${row.keyFwd}/${row.editions}`.padEnd(6)} ${row.sampleBundle}`,
		);
	}
	console.log('');
	console.log(
		`Totals (${elapsedMs}ms): open=${report.totals.launchEvents}/${report.totals.pairs}, vabOnDisk=${report.totals.bundleOnDisk}/${report.totals.pairs}, rgbaBlit=${report.totals.rgbaBlitted}/${report.totals.pairs}, rgbxAlpha0Blit=${report.totals.rgbxBlitted}/${report.totals.pairs}, menuFwd=${report.totals.menuFwd}/${report.totals.pairs}, clientFwd=${report.totals.clientFwd}/${report.totals.pairs}, keyFwd=${report.totals.keyFwd}/${report.totals.pairs}.`,
	);
	console.log(`Report written to ${OUT_JSON}`);
}

main();
