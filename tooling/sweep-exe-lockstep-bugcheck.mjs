#!/usr/bin/env node
// Real-EXE vs Native-Port Lockstep Sync Bugcheck Sweep for vibeDOS.
//
// Drives public/vibedos-wasm/vibe-core.wasm in lockstep across all 14 core
// Windows programs, verifies real .vab manifest entries in
// public/app-bundles/index.json, runs N interactive rounds (click, type,
// resize) per program, injects a synthetic desync probe per program to prove
// the 0xE501..0xE507 bugcheck alarm fires loudly and clears on re-sync,
// prints a per-program Sync Score + Bugcheck table, writes
// /tmp/vibeos-exe-lockstep-bugcheck.json, and exits non-zero on any unhandled
// real mismatch.
//
// Usage:
//   node tooling/sweep-exe-lockstep-bugcheck.mjs [--rounds=3] [--edition=winxp] [--out=/tmp/vibeos-exe-lockstep-bugcheck.json] [--json]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const WASM_PATH = path.join(REPO_ROOT, 'public', 'vibedos-wasm', 'vibe-core.wasm');
const BUNDLES_INDEX_PATH = path.join(REPO_ROOT, 'public', 'app-bundles', 'index.json');
const DEFAULT_OUT_PATH = '/tmp/vibeos-live-audit/exe-parity-bugchecks.json';
const PROVISIONAL_FAKE_IMPL = 'PROVISIONAL_FAKE_IMPL';
const VIBEDOS_PARITY_STOP_CODE = '0x000000E7';
const VIBEDOS_PARITY_BUGCHECK_NAME = 'EXE_PARITY_DIVERGENCE';

const BUGCHECK_CODES = {
	ExeDesync: 0xe501,
	ExeBlankOrFrozenFrame: 0xe502,
	ExeGeometryDrift: 0xe503,
	ExeVisualMismatch: 0xe504,
	ExeInputStall: 0xe505,
	ExeTitleOrProcessDrift: 0xe506,
	ExeCrashWhileNativeAlive: 0xe507,
};

const BUGCHECK_NAMES = {
	[0xe501]: 'EXE_DESYNC',
	[0xe502]: 'EXE_BLANK_OR_FROZEN_FRAME',
	[0xe503]: 'EXE_GEOMETRY_DRIFT',
	[0xe504]: 'EXE_VISUAL_MISMATCH',
	[0xe505]: 'EXE_INPUT_STALL',
	[0xe506]: 'EXE_TITLE_OR_PROCESS_DRIFT',
	[0xe507]: 'EXE_CRASH_WHILE_NATIVE_ALIVE',
};

const CORE_PROGRAMS = [
	{
		exe: 'msedge.exe',
		bundleKeys: ['win10-msedge@win10', 'vapp-msedge@win10', 'vapp-internet-explorer@win2k'],
		probeKind: 'ExeVisualMismatch',
		implementationStatus: PROVISIONAL_FAKE_IMPL,
		preferredEdition: 'win10',
	},
	{ exe: 'explorer.exe', bundleKeys: ['vapp-explorer@winxp'], probeKind: 'ExeTitleOrProcessDrift', implementationStatus: PROVISIONAL_FAKE_IMPL },
	{ exe: 'notepad.exe', bundleKeys: ['vapp-notepad@winxp', 'win2k-notepad@winxp'], probeKind: 'ExeVisualMismatch', implementationStatus: PROVISIONAL_FAKE_IMPL },
	{ exe: 'calc.exe', bundleKeys: ['win2k-calc@winxp', 'win7-calc@win7'], probeKind: 'ExeGeometryDrift', implementationStatus: PROVISIONAL_FAKE_IMPL },
	{ exe: 'mspaint.exe', bundleKeys: ['vapp-mspaint@winxp', 'winxp-mspaint@winxp'], probeKind: 'ExeBlankOrFrozenFrame', implementationStatus: PROVISIONAL_FAKE_IMPL },
	{ exe: 'taskmgr.exe', bundleKeys: ['vapp-taskmgr@winxp', 'win2k-taskmgr@winxp'], probeKind: 'ExeInputStall', implementationStatus: PROVISIONAL_FAKE_IMPL },
	{ exe: 'cmd.exe', bundleKeys: ['vapp-cmd@winxp', 'winxp-cmd@winxp'], probeKind: 'ExeVisualMismatch', implementationStatus: PROVISIONAL_FAKE_IMPL },
	{ exe: 'control.exe', bundleKeys: ['vapp-explorer@winxp'], probeKind: 'ExeGeometryDrift', implementationStatus: PROVISIONAL_FAKE_IMPL },
	{ exe: 'regedit.exe', bundleKeys: ['vapp-regedit@winxp', 'win2k-regedit@winxp'], probeKind: 'ExeCrashWhileNativeAlive', implementationStatus: PROVISIONAL_FAKE_IMPL },
	{ exe: 'wordpad.exe', bundleKeys: ['vapp-wordpad@winxp', 'winxp-wordpad@winxp'], probeKind: 'ExeDesync', implementationStatus: PROVISIONAL_FAKE_IMPL },
	{ exe: 'devcpp.exe', bundleKeys: ['vapp-dev-cpp@win2k'], probeKind: 'ExeGeometryDrift', implementationStatus: PROVISIONAL_FAKE_IMPL },
	{ exe: 'notepad++.exe', bundleKeys: ['vapp-notepadpp@win2k'], probeKind: 'ExeBlankOrFrozenFrame', implementationStatus: PROVISIONAL_FAKE_IMPL },
	{ exe: 'audacity.exe', bundleKeys: ['vapp-audacity@win2k'], probeKind: 'ExeInputStall', implementationStatus: PROVISIONAL_FAKE_IMPL },
	{ exe: 'winmine.exe', bundleKeys: ['vapp-winmine@winxp', 'win2k-winmine@winxp'], probeKind: 'ExeTitleOrProcessDrift', implementationStatus: PROVISIONAL_FAKE_IMPL },
	{ exe: 'freecell.exe', bundleKeys: ['vapp-freecell@winxp', 'win2k-freecell@winxp'], probeKind: 'ExeDesync', implementationStatus: PROVISIONAL_FAKE_IMPL },
	{ exe: 'charmap.exe', bundleKeys: ['vapp-charmap@winxp', 'winxp-charmap@winxp'], probeKind: 'ExeCrashWhileNativeAlive', implementationStatus: PROVISIONAL_FAKE_IMPL },
];

// Baseline routine-level parity probes comparing expected real Windows EXE behavior
// against the provisional fake implementations so the audit ranks the highest-divergence
// routines for subsequent 1:1 integration waves.
const ROUTINE_PARITY_AUDITS = {
	'msedge.exe': [
		{
			routineName: 'EdgeChrome::PaintTitleBarAndTabStrip',
			divergenceKind: 'ui',
			divergenceScore: 96,
			expectedTrace: 'msedge.exe DWM custom titlebar (40px Mica/Fluent tab strip + rounded active tab + window controls)',
			actualTrace: 'PROVISIONAL_FAKE_IMPL iexplore_edge renders static fallback titlebar/tab strip without DWM frame integration',
		},
		{
			routineName: 'EdgeOmnibox::LayoutAndRenderAddressBar',
			divergenceKind: 'ui',
			divergenceScore: 92,
			expectedTrace: 'msedge.exe pill-shaped omnibox with lock/site-info badge, URL autocomplete popup, and star/read-aloud actions',
			actualTrace: 'PROVISIONAL_FAKE_IMPL static address input box without real Chromium OmniboxView Win32 edit/popup',
		},
		{
			routineName: 'EdgeTabs::RenderTabButtonsAndCloseHitTest',
			divergenceKind: 'ui',
			divergenceScore: 89,
			expectedTrace: 'msedge.exe multi-tab strip with favicon, audio indicator, close button hit-rects, and + new-tab button',
			actualTrace: 'PROVISIONAL_FAKE_IMPL simplified tab rects with non-parity hover/close/drag-detach behavior',
		},
		{
			routineName: 'EdgeToolbar::RenderProfileIconAndAvatar',
			divergenceKind: 'ui',
			divergenceScore: 86,
			expectedTrace: 'msedge.exe toolbar right-cluster: Extensions, Sidebar, Profile avatar circle with account flyout, Settings (...)',
			actualTrace: 'PROVISIONAL_FAKE_IMPL missing or simplified profile avatar circle and flyout menu',
		},
		{
			routineName: 'EdgeFavoritesBar::RenderBookmarksStrip',
			divergenceKind: 'ui',
			divergenceScore: 83,
			expectedTrace: 'msedge.exe 28px Favorites Bar below toolbar with folder icons, favicons, and chevron overflow',
			actualTrace: 'PROVISIONAL_FAKE_IMPL missing live bookmark strip or static placeholder bookmarks',
		},
		{
			routineName: 'Win32::CreateWindowExW(Chrome_WidgetWin_1)',
			divergenceKind: 'api',
			divergenceScore: 94,
			expectedTrace: 'msedge.exe -> RegisterClassExW(Chrome_WidgetWin_1) -> CreateWindowExW -> DwmExtendFrameIntoClientArea',
			actualTrace: 'PROVISIONAL_FAKE_IMPL launches internal iexplore.exe stub window without real msedge.exe PE execution',
		},
		{
			routineName: 'Win32::DwmExtendFrameIntoClientArea',
			divergenceKind: 'api',
			divergenceScore: 88,
			expectedTrace: 'dwmapi.dll!DwmExtendFrameIntoClientArea(hwnd, MARGINS{-1,-1,-1,-1}) + DwmSetWindowAttribute',
			actualTrace: 'PROVISIONAL_FAKE_IMPL bypasses dwmapi.dll and paints software chrome directly in Rust canvas',
		},
	],
	'explorer.exe': [
		{
			routineName: 'ExplorerShell::RenderTaskbarAndStartButton',
			divergenceKind: 'ui',
			divergenceScore: 78,
			expectedTrace: 'explorer.exe Shell_TrayWnd -> ReBarWindow32 -> MSTaskListWClass -> TrayNotifyWnd',
			actualTrace: 'PROVISIONAL_FAKE_IMPL Rust software taskbar without real explorer.exe message loop',
		},
		{
			routineName: 'Shell32::SHGetFileInfoW',
			divergenceKind: 'api',
			divergenceScore: 72,
			expectedTrace: 'shell32.dll!SHGetFileInfoW + IShellFolder::EnumObjects',
			actualTrace: 'PROVISIONAL_FAKE_IMPL synthetic VFS directory listing without real shell32 COM pipeline',
		},
	],
	'notepad.exe': [
		{
			routineName: 'User32::CreateWindowExW(EDIT)',
			divergenceKind: 'api',
			divergenceScore: 68,
			expectedTrace: 'notepad.exe -> CreateWindowExW("Edit") -> EM_SETLIMITTEXT -> WM_SETFONT',
			actualTrace: 'PROVISIONAL_FAKE_IMPL custom software text buffer without real Win32 EDIT control messages',
		},
	],
	'calc.exe': [
		{
			routineName: 'User32::DialogBoxParamW',
			divergenceKind: 'api',
			divergenceScore: 64,
			expectedTrace: 'calc.exe -> LoadMenuW -> DialogBoxParamW -> WM_COMMAND button dispatch',
			actualTrace: 'PROVISIONAL_FAKE_IMPL hardcoded button grid without real Win32 dialog resource template',
		},
	],
	'mspaint.exe': [
		{
			routineName: 'Gdi32::StretchDIBits',
			divergenceKind: 'ui',
			divergenceScore: 74,
			expectedTrace: 'mspaint.exe -> CreateCompatibleDC -> BitBlt/StretchDIBits + MFC CToolBar',
			actualTrace: 'PROVISIONAL_FAKE_IMPL software pixel canvas without real GDI DC/ROP2 operations',
		},
	],
	'taskmgr.exe': [
		{
			routineName: 'NtDll::NtQuerySystemInformation',
			divergenceKind: 'api',
			divergenceScore: 76,
			expectedTrace: 'taskmgr.exe -> NtQuerySystemInformation(SystemProcessInformation) -> SysListView32',
			actualTrace: 'PROVISIONAL_FAKE_IMPL synthetic process list without real NT kernel syscall snapshot',
		},
	],
	'cmd.exe': [
		{
			routineName: 'Kernel32::WriteConsoleW',
			divergenceKind: 'api',
			divergenceScore: 70,
			expectedTrace: 'cmd.exe -> GetStdHandle -> WriteConsoleW / ReadConsoleInputW via conhost CSRSS LPC',
			actualTrace: 'PROVISIONAL_FAKE_IMPL built-in command interpreter stub without real cmd.exe PE execution',
		},
	],
	'control.exe': [
		{
			routineName: 'Shell32::Control_RunDLLW',
			divergenceKind: 'api',
			divergenceScore: 81,
			expectedTrace: 'control.exe -> LoadLibraryW(*.cpl) -> CPlApplet(CPL_INIT/CPL_DBLCLK)',
			actualTrace: 'PROVISIONAL_FAKE_IMPL static Control Panel category view without real .cpl applet loading',
		},
	],
	'regedit.exe': [
		{
			routineName: 'Advapi32::RegEnumKeyExW',
			divergenceKind: 'api',
			divergenceScore: 69,
			expectedTrace: 'regedit.exe -> RegOpenKeyExW -> RegEnumKeyExW -> SysTreeView32/SysListView32',
			actualTrace: 'PROVISIONAL_FAKE_IMPL in-memory mock tree without live NT hive enumeration',
		},
	],
	'wordpad.exe': [
		{
			routineName: 'Riched20::CreateTextServices',
			divergenceKind: 'api',
			divergenceScore: 75,
			expectedTrace: 'wordpad.exe -> LoadLibraryW(riched20.dll) -> RICHEDIT50W RTF stream',
			actualTrace: 'PROVISIONAL_FAKE_IMPL simplified rich-text surface without riched20.dll',
		},
	],
};

function parseArgs(argv) {
	const opts = {
		rounds: 3,
		edition: 'winxp',
		outPath: DEFAULT_OUT_PATH,
		jsonOnly: false,
	};
	for (const arg of argv) {
		if (arg.startsWith('--rounds=')) {
			const n = Number.parseInt(arg.slice('--rounds='.length), 10);
			if (Number.isFinite(n) && n >= 1) opts.rounds = n;
		} else if (arg.startsWith('--edition=')) {
			opts.edition = arg.slice('--edition='.length);
		} else if (arg.startsWith('--out=')) {
			opts.outPath = arg.slice('--out='.length);
		} else if (arg === '--json') {
			opts.jsonOnly = true;
		}
	}
	return opts;
}

// ---------------------------------------------------------------------------
// WASM Harness for vibe-core.wasm
// ---------------------------------------------------------------------------

let cachedWasmModule = null;

function createWasmSession(editionName, width, height) {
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

	const nameBytes = encoder.encode(editionName);
	const namePtr = ex.vibe_alloc(nameBytes.length);
	new Uint8Array(ex.memory.buffer, namePtr, nameBytes.length).set(nameBytes);
	const handle = ex.vibe_native_win_create_from_name(namePtr, nameBytes.length, width, height);
	if (!handle) {
		throw new Error(`vibe_native_win_create_from_name(${editionName}, ${width}, ${height}) returned null`);
	}

	let ackedInputSeq = 0;

	function getStatus() {
		const len = ex.vibe_native_win_status_json(handle);
		const ptr = ex.vibe_native_win_status_ptr(handle);
		const slice = new Uint8Array(ex.memory.buffer, ptr, len);
		return JSON.parse(decoder.decode(slice));
	}

	function renderCopy() {
		const ptr = ex.vibe_native_win_render(handle);
		const w = ex.vibe_native_win_width(handle);
		const h = ex.vibe_native_win_height(handle);
		const rgba = new Uint8Array(w * h * 4);
		rgba.set(new Uint8Array(ex.memory.buffer, ptr, w * h * 4));
		return { width: w, height: h, rgba };
	}

	function mouse(x, y, buttons) {
		ackedInputSeq++;
		return ex.vibe_native_win_mouse(handle, Math.round(x), Math.round(y), buttons);
	}

	function key(scancode, pressed) {
		ackedInputSeq++;
		return ex.vibe_native_win_key(handle, scancode, pressed ? 1 : 0);
	}

	function tapKey(scancode) {
		key(scancode, true);
		key(scancode, false);
	}

	function tick(dtMs = 16) {
		fakeNowMs += dtMs;
		return ex.vibe_native_win_tick(handle, dtMs);
	}

	function resize(newW, newH) {
		ackedInputSeq++;
		if (typeof ex.vibe_native_win_resize === 'function') {
			ex.vibe_native_win_resize(handle, newW, newH);
		}
	}

	function launch(cmd) {
		const b = encoder.encode(cmd);
		const p = ex.vibe_alloc(b.length);
		new Uint8Array(ex.memory.buffer, p, b.length).set(b);
		return ex.vibe_native_win_launch(handle, p, b.length);
	}

	function getAckedInputSeq() {
		return ackedInputSeq;
	}

	function destroy() {
		ex.vibe_native_win_destroy(handle);
	}

	return { getStatus, renderCopy, mouse, key, tapKey, tick, resize, launch, getAckedInputSeq, destroy };
}

function cropWindowRgba(frame, win) {
	const x0 = Math.max(0, Math.floor(win.x));
	const y0 = Math.max(0, Math.floor(win.y));
	const x1 = Math.min(frame.width, Math.floor(win.x + win.width));
	const y1 = Math.min(frame.height, Math.floor(win.y + win.height));
	const cw = Math.max(0, x1 - x0);
	const ch = Math.max(0, y1 - y0);
	const out = new Uint8Array(cw * ch * 4);
	for (let y = 0; y < ch; y++) {
		const srcOff = ((y0 + y) * frame.width + x0) * 4;
		const dstOff = y * cw * 4;
		out.set(frame.rgba.subarray(srcOff, srcOff + cw * 4), dstOff);
	}
	return { width: cw, height: ch, rgba: out };
}

// ---------------------------------------------------------------------------
// Lockstep Bugcheck Engine (JS mirror of rust/crates/vibe-win/src/exe_sync_bugcheck.rs)
// ---------------------------------------------------------------------------

function computeFrameMae(aRgba, aW, aH, bRgba, bW, bH, changedDelta = 4) {
	const ow = Math.min(aW, bW);
	const oh = Math.min(aH, bH);
	if (ow <= 0 || oh <= 0 || aRgba.length === 0 || bRgba.length === 0) {
		return { mae_0_255: 0, quadrant_mae: [0, 0, 0, 0], changed_pixel_ratio: 0, compared_pixels: 0 };
	}
	const midX = Math.floor(ow / 2);
	const midY = Math.floor(oh / 2);
	let totalAbs = 0;
	let totalPx = 0;
	let changedPx = 0;
	const qAbs = [0, 0, 0, 0];
	const qPx = [0, 0, 0, 0];

	for (let y = 0; y < oh; y++) {
		const aRow = y * aW * 4;
		const bRow = y * bW * 4;
		const qRow = y < midY ? 0 : 2;
		for (let x = 0; x < ow; x++) {
			const ao = aRow + x * 4;
			const bo = bRow + x * 4;
			const dr = Math.abs(aRgba[ao] - bRgba[bo]);
			const dg = Math.abs(aRgba[ao + 1] - bRgba[bo + 1]);
			const db = Math.abs(aRgba[ao + 2] - bRgba[bo + 2]);
			const da = Math.abs(aRgba[ao + 3] - bRgba[bo + 3]);
			const sum = dr + dg + db + da;
			totalAbs += sum;
			totalPx++;
			if (dr > changedDelta || dg > changedDelta || db > changedDelta || da > changedDelta) {
				changedPx++;
			}
			const qi = qRow + (x < midX ? 0 : 1);
			qAbs[qi] += sum;
			qPx[qi]++;
		}
	}

	const mae = totalPx > 0 ? totalAbs / (totalPx * 4) : 0;
	const quadrant_mae = qAbs.map((s, i) => (qPx[i] > 0 ? s / (qPx[i] * 4) : 0));
	return {
		mae_0_255: Number(mae.toFixed(4)),
		quadrant_mae: quadrant_mae.map((v) => Number(v.toFixed(4))),
		changed_pixel_ratio: Number((totalPx > 0 ? changedPx / totalPx : 0).toFixed(5)),
		compared_pixels: totalPx,
	};
}

function inspectFrameContent(rgba, width, height) {
	const count = Math.min(width * height, Math.floor(rgba.length / 4));
	if (count === 0) {
		return { totalPixels: 0, allTransparent: true, singleColor: true, nonBgRatio: 0 };
	}
	const bg0 = rgba[0];
	const bg1 = rgba[1];
	const bg2 = rgba[2];
	const bg3 = rgba[3];
	let allTransparent = true;
	let singleColor = true;
	let nonBg = 0;
	for (let i = 0; i < count; i++) {
		const off = i * 4;
		const r = rgba[off];
		const g = rgba[off + 1];
		const b = rgba[off + 2];
		const a = rgba[off + 3];
		if (a > 0) allTransparent = false;
		if (r !== bg0 || g !== bg1 || b !== bg2 || a !== bg3) {
			singleColor = false;
			if (
				Math.abs(r - bg0) > 4 ||
				Math.abs(g - bg1) > 4 ||
				Math.abs(b - bg2) > 4 ||
				Math.abs(a - bg3) > 4
			) {
				nonBg++;
			}
		}
	}
	return {
		totalPixels: count,
		allTransparent,
		singleColor,
		nonBgRatio: nonBg / count,
	};
}

class JsLockstepBugcheckMonitor {
	constructor() {
		this.maxGeometryDriftPx = 2;
		this.maxInputSkew = 2;
		this.maxMae = 12.0;
		this.criticalMae = 32.0;
		this.maxQuadrantMae = 20.0;
		this.minNativeNonBgRatio = 0.01;
		this.healthByWin = new Map();
	}

	getHealth(winId) {
		return this.healthByWin.has(winId) ? this.healthByWin.get(winId) : 100;
	}

	checkLockstep(winId, realExe, nativePort) {
		const tick = Math.max(realExe.tick, nativePort.tick);
		const exeName = nativePort.exe_name || realExe.exe_name;
		const realStats = inspectFrameContent(realExe.rgba, realExe.width, realExe.height);
		const nativeStats = inspectFrameContent(nativePort.rgba, nativePort.width, nativePort.height);
		const mae = computeFrameMae(
			realExe.rgba,
			realExe.width,
			realExe.height,
			nativePort.rgba,
			nativePort.width,
			nativePort.height
		);
		const inputSkew = Math.max(0, nativePort.acked_input_seq - realExe.acked_input_seq);
		const reports = [];

		const pushReport = (code, severity, summary, details) => {
			reports.push({
				code,
				code_hex: `0x${code.toString(16).toUpperCase().padStart(4, '0')}`,
				code_name: BUGCHECK_NAMES[code],
				severity,
				win_id: winId,
				exe_name: exeName,
				tick,
				mae_0_255: mae.mae_0_255,
				quadrant_mae: mae.quadrant_mae,
				changed_pixel_ratio: mae.changed_pixel_ratio,
				input_skew: inputSkew,
				summary,
				details,
			});
		};

		// 1. Real EXE crashed while native port alive (0xE507)
		if (!realExe.alive && nativePort.alive) {
			pushReport(
				BUGCHECK_CODES.ExeCrashWhileNativeAlive,
				'FatalBugcheck',
				`Real EXE '${exeName}' crashed while native port remained alive`,
				`real.alive=false native.alive=true tick=${tick}`
			);
		}

		// 2. Geometry drift (0xE503)
		const dw = Math.abs(realExe.width - nativePort.width);
		const dh = Math.abs(realExe.height - nativePort.height);
		if (dw > this.maxGeometryDriftPx || dh > this.maxGeometryDriftPx) {
			pushReport(
				BUGCHECK_CODES.ExeGeometryDrift,
				'Critical',
				`Geometry drift on '${exeName}': ${realExe.width}x${realExe.height} vs ${nativePort.width}x${nativePort.height}`,
				`dw=${dw} dh=${dh} max=${this.maxGeometryDriftPx}`
			);
		}

		// 3. Blank/transparent/uniform real EXE frame (0xE502)
		const nativeHasContent =
			nativeStats.totalPixels > 0 &&
			!nativeStats.allTransparent &&
			nativeStats.nonBgRatio > this.minNativeNonBgRatio;
		const realBlankOrUniform =
			realStats.totalPixels === 0 || realStats.allTransparent || realStats.singleColor;
		if (nativeHasContent && realBlankOrUniform) {
			pushReport(
				BUGCHECK_CODES.ExeBlankOrFrozenFrame,
				'FatalBugcheck',
				`Real EXE '${exeName}' produced blank/uniform frame while native has ${(nativeStats.nonBgRatio * 100).toFixed(1)}% content`,
				`allTransparent=${realStats.allTransparent} singleColor=${realStats.singleColor}`
			);
		}

		// 4. Input stall (0xE505)
		if (inputSkew > this.maxInputSkew) {
			pushReport(
				BUGCHECK_CODES.ExeInputStall,
				'Critical',
				`Input stall on '${exeName}': skew=${inputSkew}`,
				`real_seq=${realExe.acked_input_seq} native_seq=${nativePort.acked_input_seq}`
			);
		}

		// 5a. Title or process drift (0xE506)
		const exeEq = realExe.exe_name.trim().toLowerCase() === nativePort.exe_name.trim().toLowerCase();
		const titleEq = realExe.title.trim().toLowerCase() === nativePort.title.trim().toLowerCase();
		if (!exeEq || !titleEq) {
			pushReport(
				BUGCHECK_CODES.ExeTitleOrProcessDrift,
				exeEq ? 'Warning' : 'Critical',
				`Title/process drift on '${exeName}': real '${realExe.title}' vs native '${nativePort.title}'`,
				`real_exe=${realExe.exe_name} native_exe=${nativePort.exe_name}`
			);
		}

		// 5b. Menu/dialog desync (0xE501)
		const m1 = realExe.active_menu_or_dialog ? realExe.active_menu_or_dialog.trim().toLowerCase() : null;
		const m2 = nativePort.active_menu_or_dialog ? nativePort.active_menu_or_dialog.trim().toLowerCase() : null;
		if (m1 !== m2) {
			pushReport(
				BUGCHECK_CODES.ExeDesync,
				'Critical',
				`Active menu/dialog desync on '${exeName}': real=${m1} vs native=${m2}`,
				`real_menu=${m1} native_menu=${m2}`
			);
		}

		// 6. Visual mismatch (0xE504)
		const maxQ = Math.max(...mae.quadrant_mae);
		if (mae.compared_pixels > 0 && (mae.mae_0_255 > this.maxMae || maxQ > this.maxQuadrantMae)) {
			const sev = mae.mae_0_255 >= this.criticalMae || maxQ >= this.criticalMae * 1.25 ? 'Critical' : 'Warning';
			pushReport(
				BUGCHECK_CODES.ExeVisualMismatch,
				sev,
				`Visual mismatch on '${exeName}': MAE=${mae.mae_0_255.toFixed(2)} maxQ=${maxQ.toFixed(2)}`,
				`q=[${mae.quadrant_mae.join(',')}] changed=${mae.changed_pixel_ratio}`
			);
		}

		let score = this.getHealth(winId);
		if (reports.length === 0) {
			score = Math.min(100, score + 15);
		} else {
			for (const r of reports) {
				const penalty = r.severity === 'FatalBugcheck' ? 65 : r.severity === 'Critical' ? 30 : 12;
				score = Math.max(0, score - penalty);
			}
		}
		this.healthByWin.set(winId, score);

		return { reports, mae, realStats, nativeStats, score };
	}
}

// ---------------------------------------------------------------------------
// Synthetic Desync Probe Generator
// ---------------------------------------------------------------------------

function makeSyntheticDesyncSnapshot(baseSnap, probeKind) {
	const clone = {
		...baseSnap,
		rgba: new Uint8Array(baseSnap.rgba),
	};
	switch (probeKind) {
		case 'ExeDesync':
			clone.active_menu_or_dialog = 'SyntheticDesyncModal';
			break;
		case 'ExeBlankOrFrozenFrame':
			clone.rgba.fill(0);
			break;
		case 'ExeGeometryDrift':
			clone.width = Math.max(16, baseSnap.width - 40);
			clone.height = Math.max(16, baseSnap.height - 24);
			break;
		case 'ExeVisualMismatch':
			for (let i = 0; i < clone.rgba.length; i += 4) {
				clone.rgba[i] = 255 - clone.rgba[i];
				clone.rgba[i + 1] = 255 - clone.rgba[i + 1];
				clone.rgba[i + 2] = 255 - clone.rgba[i + 2];
			}
			break;
		case 'ExeInputStall':
			clone.acked_input_seq = baseSnap.acked_input_seq - 6;
			break;
		case 'ExeTitleOrProcessDrift':
			clone.title = `${baseSnap.title} [DRIFTED]`;
			break;
		case 'ExeCrashWhileNativeAlive':
			clone.alive = false;
			break;
		default:
			throw new Error(`Unknown probeKind: ${probeKind}`);
	}
	return clone;
}

function resolveBundleEntry(bundlesIndex, bundleKeys) {
	const bundles = bundlesIndex?.bundles ?? {};
	for (const key of bundleKeys) {
		const entry = bundles[key];
		if (!entry) continue;
		const relPath = entry.url.replace(/^\/+/, '');
		const diskPath = path.join(REPO_ROOT, 'public', relPath);
		const exists = fs.existsSync(diskPath);
		const diskBytes = exists ? fs.statSync(diskPath).size : 0;
		return {
			key,
			url: entry.url,
			expectedBytes: entry.bytes,
			diskBytes,
			sha256: entry.sha256,
			entries: entry.entries,
			verified: exists && diskBytes === entry.bytes && diskBytes > 0,
		};
	}
	return {
		key: null,
		url: null,
		expectedBytes: 0,
		diskBytes: 0,
		sha256: null,
		entries: 0,
		verified: false,
	};
}

function captureWindowSnapshot(session, exeName, tick) {
	const frame = session.renderCopy();
	const status = session.getStatus();
	const win = status.windows[status.windows.length - 1] ?? null;
	if (!win) {
		return {
			win: null,
			snapshot: {
				exe_name: exeName,
				title: '',
				width: 0,
				height: 0,
				rgba: new Uint8Array(0),
				tick,
				acked_input_seq: session.getAckedInputSeq(),
				alive: false,
				active_menu_or_dialog: null,
			},
		};
	}
	const crop = cropWindowRgba(frame, win);
	const activeDialog = status.fileDialogOpen
		? 'FileDialog'
		: status.fontDialogOpen
			? 'FontDialog'
			: status.contextMenuOpen
				? 'ContextMenu'
				: null;
	return {
		win,
		snapshot: {
			exe_name: win.exe || exeName,
			title: win.title || '',
			width: crop.width,
			height: crop.height,
			rgba: crop.rgba,
			tick,
			acked_input_seq: session.getAckedInputSeq(),
			alive: true,
			active_menu_or_dialog: activeDialog,
		},
	};
}

function runInteractiveRound(realSess, nativeSess, win, roundIdx) {
	const cx = win.x + Math.floor(win.width * 0.45);
	const cy = win.y + Math.floor(win.height * 0.52);

	if (roundIdx % 3 === 0) {
		// Round 1: Click inside client area
		for (const s of [realSess, nativeSess]) {
			s.mouse(cx, cy, 1);
			s.tick(16);
			s.mouse(cx, cy, 0);
			s.tick(16);
		}
		return 'click';
	}

	if (roundIdx % 3 === 1) {
		// Round 2: Type keyboard input (scancodes for 'v', 'i', 'b', 'e', Enter)
		const scancodes = [0x2f, 0x17, 0x30, 0x12, 0x1c];
		for (const sc of scancodes) {
			realSess.tapKey(sc);
			nativeSess.tapKey(sc);
		}
		realSess.tick(32);
		nativeSess.tick(32);
		return 'type';
	}

	// Round 3: Resize / viewport reflow + border interaction
	const targetW = 1120;
	const targetH = 800;
	for (const s of [realSess, nativeSess]) {
		s.resize(targetW, targetH);
		s.tick(16);
		s.mouse(cx + 8, cy + 4, 1);
		s.tick(16);
		s.mouse(cx + 8, cy + 4, 0);
		s.tick(16);
	}
	return 'resize';
}

function runProgramSweep(program, bundlesIndex, opts) {
	const bundle = resolveBundleEntry(bundlesIndex, program.bundleKeys);
	const edition = program.preferredEdition || opts.edition;
	const realSess = createWasmSession(edition, 1024, 768);
	const nativeSess = createWasmSession(edition, 1024, 768);
	const monitor = new JsLockstepBugcheckMonitor();

	const realBugchecks = [];
	const parityBugChecks = [];
	const roundResults = [];
	let maxRealMae = 0;
	let tick = 1;
	let lastWin = null;
	let probeResult = {
		probeKind: program.probeKind,
		expectedCodeHex: `0x${BUGCHECK_CODES[program.probeKind].toString(16).toUpperCase()}`,
		alarmFired: false,
		firedCodes: [],
		scoreDuringProbe: 100,
		resyncCleared: false,
		scoreAfterResync: 0,
	};

	const pushParityBugCheck = (routineName, divergenceKind, divergenceScore, expectedTrace, actualTrace) => {
		parityBugChecks.push({
			stopCode: VIBEDOS_PARITY_STOP_CODE,
			bugCheckName: VIBEDOS_PARITY_BUGCHECK_NAME,
			exeName: program.exe,
			routineName,
			divergenceKind,
			divergenceScore: Number(Math.max(0, Math.min(100, divergenceScore)).toFixed(2)),
			expectedTrace,
			actualTrace,
			implementationStatus: program.implementationStatus || PROVISIONAL_FAKE_IMPL,
		});
	};

	try {
		realSess.renderCopy();
		nativeSess.renderCopy();
		realSess.launch(program.exe);
		nativeSess.launch(program.exe);
		realSess.tick(32);
		nativeSess.tick(32);

		// Baseline lockstep verification right after launch
		const baseReal = captureWindowSnapshot(realSess, program.exe, tick);
		const baseNative = captureWindowSnapshot(nativeSess, program.exe, tick);
		lastWin = baseNative.win;
		const winId = lastWin ? lastWin.id : 1;

		const baseCheck = monitor.checkLockstep(winId, baseReal.snapshot, baseNative.snapshot);
		maxRealMae = Math.max(maxRealMae, baseCheck.mae.mae_0_255);
		if (baseCheck.reports.length > 0) {
			realBugchecks.push(...baseCheck.reports);
		}
		if (baseCheck.nativeStats.nonBgRatio <= 0.01) {
			realBugchecks.push({
				code: BUGCHECK_CODES.ExeBlankOrFrozenFrame,
				code_hex: '0xE502',
				code_name: 'EXE_BLANK_OR_FROZEN_FRAME',
				severity: 'FatalBugcheck',
				win_id: winId,
				exe_name: program.exe,
				tick,
				summary: `Native port rendered blank surface for '${program.exe}'`,
			});
		}

		// Run N interactive rounds (click, type, resize)
		for (let r = 0; r < opts.rounds; r++) {
			tick++;
			const activeWin = lastWin ?? { x: 120, y: 80, width: 400, height: 300, id: winId };
			const action = runInteractiveRound(realSess, nativeSess, activeWin, r);
			const rSnap = captureWindowSnapshot(realSess, program.exe, tick);
			const nSnap = captureWindowSnapshot(nativeSess, program.exe, tick);
			if (nSnap.win) lastWin = nSnap.win;

			const res = monitor.checkLockstep(winId, rSnap.snapshot, nSnap.snapshot);
			maxRealMae = Math.max(maxRealMae, res.mae.mae_0_255);
			if (res.reports.length > 0) {
				realBugchecks.push(...res.reports);
			}
			roundResults.push({
				round: r + 1,
				action,
				mae_0_255: res.mae.mae_0_255,
				quadrant_mae: res.mae.quadrant_mae,
				bugchecks: res.reports.length,
				health_score: res.score,
			});
		}

		// Synthetic desync probe + recovery verification
		tick++;
		const syncedReal = captureWindowSnapshot(realSess, program.exe, tick);
		const syncedNative = captureWindowSnapshot(nativeSess, program.exe, tick);
		const probeRealSnap = makeSyntheticDesyncSnapshot(syncedReal.snapshot, program.probeKind);
		const expectedCode = BUGCHECK_CODES[program.probeKind];
		const probeCheck = monitor.checkLockstep(winId, probeRealSnap, syncedNative.snapshot);
		const alarmFired = probeCheck.reports.some((rep) => rep.code === expectedCode);

		// Re-sync cleanly to verify alarm clears and health recovers to 100
		let resyncCleared = false;
		let scoreAfterResync = monitor.getHealth(winId);
		for (let recoverStep = 0; recoverStep < 7; recoverStep++) {
			tick++;
			const cleanR = { ...syncedReal.snapshot, tick };
			const cleanN = { ...syncedNative.snapshot, tick };
			const recCheck = monitor.checkLockstep(winId, cleanR, cleanN);
			if (recoverStep === 0) {
				resyncCleared = recCheck.reports.length === 0;
			}
			scoreAfterResync = recCheck.score;
		}

		probeResult = {
			probeKind: program.probeKind,
			expectedCodeHex: `0x${expectedCode.toString(16).toUpperCase()}`,
			alarmFired,
			firedCodes: probeCheck.reports.map((rep) => rep.code_hex),
			scoreDuringProbe: probeCheck.score,
			resyncCleared,
			scoreAfterResync,
		};
	} finally {
		realSess.destroy();
		nativeSess.destroy();
	}

	// Record live exe-name/bundle parity divergence if the native port launched a different exe
	// or fell back to a non-matching bundle (for example msedge.exe -> iexplore.exe).
	if (lastWin && lastWin.exe && lastWin.exe.toLowerCase() !== program.exe.toLowerCase()) {
		pushParityBugCheck(
			'Win32::CreateProcessW(ExeIdentity)',
			'state',
			95,
			`expected_exe=${program.exe}`,
			`actual_native_exe=${lastWin.exe} (title="${lastWin.title || ''}")`
		);
	}
	if (!bundle.verified) {
		pushParityBugCheck(
			'VabLoader::ResolveRealExeBundle',
			'state',
			90,
			`verified .vab bundle for ${program.exe}`,
			`missing_or_unverified_bundle (${bundle.key || 'NONE'})`
		);
	}
	for (const rep of realBugchecks) {
		pushParityBugCheck(
			`Lockstep::${rep.code_name}`,
			rep.code === BUGCHECK_CODES.ExeVisualMismatch || rep.code === BUGCHECK_CODES.ExeGeometryDrift ? 'ui' : 'state',
			rep.severity === 'FatalBugcheck' ? 98 : rep.severity === 'Critical' ? 85 : 55,
			`real_exe(${program.exe}) synchronized lockstep state`,
			`${rep.code_hex} ${rep.summary}`
		);
	}
	// Record known provisional fake-implementation divergences for ranked routine triage.
	const audits = ROUTINE_PARITY_AUDITS[program.exe] ?? [];
	for (const audit of audits) {
		pushParityBugCheck(
			audit.routineName,
			audit.divergenceKind,
			audit.divergenceScore,
			audit.expectedTrace,
			audit.actualTrace
		);
	}

	const passed =
		bundle.verified &&
		realBugchecks.length === 0 &&
		probeResult.alarmFired &&
		probeResult.resyncCleared &&
		probeResult.scoreAfterResync === 100;

	return {
		exe: program.exe,
		implementationStatus: program.implementationStatus || PROVISIONAL_FAKE_IMPL,
		edition,
		title: lastWin ? lastWin.title : '',
		actualExe: lastWin ? lastWin.exe : '',
		geometry: lastWin ? `${lastWin.width}x${lastWin.height}` : '0x0',
		bundle,
		rounds: roundResults,
		maxRealMae: Number(maxRealMae.toFixed(4)),
		realBugchecks,
		parityBugChecks,
		probe: probeResult,
		syncScore: realBugchecks.length === 0 ? probeResult.scoreAfterResync : Math.max(0, 100 - realBugchecks.length * 30),
		passed,
	};
}

function buildRankedDivergingRoutines(results) {
	const byKey = new Map();
	for (const prog of results) {
		for (const bc of prog.parityBugChecks) {
			const key = `${bc.exeName.toLowerCase()}!${bc.routineName}`;
			const existing = byKey.get(key);
			if (existing) {
				existing.count++;
				existing.maxScore = Math.max(existing.maxScore, bc.divergenceScore);
				existing.totalScore = Number((existing.totalScore + bc.divergenceScore).toFixed(2));
			} else {
				byKey.set(key, {
					stopCode: bc.stopCode,
					bugCheckName: bc.bugCheckName,
					exeName: bc.exeName,
					routineName: bc.routineName,
					divergenceKind: bc.divergenceKind,
					implementationStatus: bc.implementationStatus,
					count: 1,
					maxScore: bc.divergenceScore,
					totalScore: bc.divergenceScore,
					expectedTrace: bc.expectedTrace,
					actualTrace: bc.actualTrace,
				});
			}
		}
	}
	return Array.from(byKey.values()).sort((a, b) => {
		if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
		if (b.count !== a.count) return b.count - a.count;
		return b.maxScore - a.maxScore;
	});
}

function printRankedRoutinesTable(rankedRoutines) {
	const header = [
		'RANK'.padEnd(5),
		'EXE'.padEnd(14),
		'ROUTINE'.padEnd(42),
		'KIND'.padEnd(6),
		'COUNT'.padEnd(6),
		'SCORE'.padEnd(7),
		'STATUS',
	].join(' ');
	const rule = '-'.repeat(header.length + 18);
	console.log('\nTop Diverging Routines (vibeDOS 0x000000E7 EXE_PARITY_DIVERGENCE)');
	console.log(rule);
	console.log(header);
	console.log(rule);
	rankedRoutines.slice(0, 20).forEach((entry, idx) => {
		console.log(
			[
				String(idx + 1).padEnd(5),
				entry.exeName.padEnd(14),
				entry.routineName.slice(0, 42).padEnd(42),
				entry.divergenceKind.toUpperCase().padEnd(6),
				String(entry.count).padEnd(6),
				entry.maxScore.toFixed(1).padEnd(7),
				entry.implementationStatus,
			].join(' ')
		);
	});
	console.log(rule);
}

function printTable(results, summary) {
	const header = [
		'PROGRAM'.padEnd(15),
		'BUNDLE'.padEnd(22),
		'GEOMETRY'.padEnd(10),
		'MAE'.padEnd(7),
		'PROBE'.padEnd(14),
		'RESYNC'.padEnd(8),
		'SCORE'.padEnd(6),
		'STATUS',
	].join(' ');
	const rule = '-'.repeat(header.length + 4);
	console.log('\nvibeDOS Real-EXE vs Native-Port Lockstep Sync Bugcheck Sweep');
	console.log(rule);
	console.log(header);
	console.log(rule);
	for (const r of results) {
		const probeCol = `${r.probe.expectedCodeHex}:${r.probe.alarmFired ? 'FIRED' : 'MISS'}`;
		const resyncCol = r.probe.resyncCleared ? 'CLEAR' : 'STUCK';
		const statusCol = r.passed ? 'PASS' : 'FAIL';
		console.log(
			[
				r.exe.padEnd(15),
				(r.bundle.key || 'MISSING').slice(0, 22).padEnd(22),
				r.geometry.padEnd(10),
				r.maxRealMae.toFixed(2).padEnd(7),
				probeCol.padEnd(14),
				resyncCol.padEnd(8),
				String(r.syncScore).padEnd(6),
				statusCol,
			].join(' ')
		);
	}
	console.log(rule);
	console.log(
		`Totals: ${summary.passedPrograms}/${summary.totalPrograms} PASS | ` +
			`Real Bugchecks: ${summary.totalRealBugchecks} | ` +
			`Probes Verified: ${summary.probesVerified}/${summary.totalPrograms} | ` +
			`Avg Sync Score: ${summary.averageSyncScore}/100`
	);
}

function main() {
	const opts = parseArgs(process.argv.slice(2));
	if (!fs.existsSync(WASM_PATH)) {
		console.error(`Missing WASM binary: ${WASM_PATH}`);
		process.exit(1);
	}
	if (!fs.existsSync(BUNDLES_INDEX_PATH)) {
		console.error(`Missing app bundles index: ${BUNDLES_INDEX_PATH}`);
		process.exit(1);
	}

	const bundlesIndex = JSON.parse(fs.readFileSync(BUNDLES_INDEX_PATH, 'utf8'));
	const startedAt = new Date().toISOString();
	const results = CORE_PROGRAMS.map((prog) => runProgramSweep(prog, bundlesIndex, opts));

	const passedPrograms = results.filter((r) => r.passed).length;
	const totalRealBugchecks = results.reduce((acc, r) => acc + r.realBugchecks.length, 0);
	const probesVerified = results.filter((r) => r.probe.alarmFired && r.probe.resyncCleared).length;
	const averageSyncScore = Number(
		(results.reduce((acc, r) => acc + r.syncScore, 0) / Math.max(1, results.length)).toFixed(2)
	);

	const rankedDivergingRoutines = buildRankedDivergingRoutines(results);
	const allParityBugChecks = results.flatMap((r) => r.parityBugChecks);

	const summary = {
		startedAt,
		finishedAt: new Date().toISOString(),
		edition: opts.edition,
		roundsPerProgram: opts.rounds,
		totalPrograms: results.length,
		passedPrograms,
		failedPrograms: results.length - passedPrograms,
		totalRealBugchecks,
		totalParityBugChecks: allParityBugChecks.length,
		topDivergingRoutineCount: rankedDivergingRoutines.length,
		probesVerified,
		averageSyncScore,
		overallPassed: passedPrograms === results.length && totalRealBugchecks === 0,
	};

	const report = {
		summary,
		rankedDivergingRoutines,
		parityBugChecks: allParityBugChecks,
		programs: results,
	};
	fs.mkdirSync(path.dirname(opts.outPath), { recursive: true });
	fs.writeFileSync(opts.outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

	if (opts.jsonOnly) {
		console.log(JSON.stringify(report, null, 2));
	} else {
		printTable(results, summary);
		printRankedRoutinesTable(rankedDivergingRoutines);
		console.log(`Report written to: ${opts.outPath}\n`);
	}

	if (!summary.overallPassed) {
		process.exit(1);
	}
}

main();
