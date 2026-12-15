#!/usr/bin/env node
// Interactive & Parity Automated Sweep Suite for vibeOS
// Closes all 6 blind spots from static collage sweeps:
//   1. Interactive Pointer & Input Verification (desktop icon drag, TaskMgr resize,
//      Calculator History, Explorer submenu hover-bleed, full catalog launch)
//   2. Per-Edition Boot Sound & Audio Scheme Audit (winSystemAudio.ts + manifest.json + WAV headers)
//   3. Wallpaper Full-Height & Aspect-Ratio Cutoff Check (800x600, 1024x768, 1280x720, 1280x900)
//   4. Full-Resolution 1:1 Text Artifacting & Icon Audit (fringe pixels + real icon sprites)
//   5. Data Authenticity & Full Catalog Completeness Check (no "Recent images", full .exe exposure)
//   6. Structured JSON report (/tmp/vibeos-interactive-parity-sweep.json) + PASS/FAIL table + exit code
//
// Usage:
//   node tooling/sweep-interactive-and-parity.mjs [--out=/tmp/vibeos-interactive-parity-sweep.json] [--json]

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const VIBEBOX_BIN = '/home/dev/.local/bin/vibebox';
const WASM_PATH = path.join(REPO_ROOT, 'public', 'vibedos-wasm', 'vibe-core.wasm');
const SOUNDS_ROOT = path.join(REPO_ROOT, 'public', 'sounds', 'windows-real');
const SOUNDS_MANIFEST_PATH = path.join(SOUNDS_ROOT, 'manifest.json');
const ICONS_ROOT = path.join(REPO_ROOT, 'public', 'icons', 'windows-real');
const DEFAULT_REPORT_PATH = '/tmp/vibeos-interactive-parity-sweep.json';

function parseArgs(argv) {
	const opts = {
		outPath: DEFAULT_REPORT_PATH,
		jsonOnly: false,
	};
	for (const arg of argv) {
		if (arg.startsWith('--out=')) {
			opts.outPath = arg.slice('--out='.length);
		} else if (arg === '--json') {
			opts.jsonOnly = true;
		}
	}
	return opts;
}

// ---------------------------------------------------------------------------
// Minimal Pure-JS PNG Decoder (8-bit RGB, RGBA, Grayscale, Gray+Alpha, Indexed)
// ---------------------------------------------------------------------------

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function paethPredictor(a, b, c) {
	const p = a + b - c;
	const pa = Math.abs(p - a);
	const pb = Math.abs(p - b);
	const pc = Math.abs(p - c);
	if (pa <= pb && pa <= pc) return a;
	if (pb <= pc) return b;
	return c;
}

function decodePng(filePath) {
	const buf = fs.readFileSync(filePath);
	if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) {
		throw new Error(`Invalid PNG signature: ${filePath}`);
	}
	let width = 0;
	let height = 0;
	let bitDepth = 0;
	let colorType = -1;
	let palette = null;
	let trns = null;
	const idatChunks = [];

	let off = 8;
	while (off + 8 <= buf.length) {
		const len = buf.readUInt32BE(off);
		const type = buf.toString('ascii', off + 4, off + 8);
		const dataStart = off + 8;
		const dataEnd = dataStart + len;
		if (dataEnd > buf.length) break;

		if (type === 'IHDR') {
			width = buf.readUInt32BE(dataStart);
			height = buf.readUInt32BE(dataStart + 4);
			bitDepth = buf[dataStart + 8];
			colorType = buf[dataStart + 9];
		} else if (type === 'PLTE') {
			palette = buf.subarray(dataStart, dataEnd);
		} else if (type === 'tRNS') {
			trns = buf.subarray(dataStart, dataEnd);
		} else if (type === 'IDAT') {
			idatChunks.push(buf.subarray(dataStart, dataEnd));
		} else if (type === 'IEND') {
			break;
		}
		off = dataEnd + 4;
	}

	if (width <= 0 || height <= 0 || bitDepth !== 8) {
		throw new Error(`Unsupported PNG (${width}x${height}, bpp=${bitDepth}, ct=${colorType}): ${filePath}`);
	}

	const raw = zlib.inflateSync(Buffer.concat(idatChunks));
	const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
	const stride = width * bpp;
	const recon = Buffer.alloc(height * stride);

	for (let y = 0; y < height; y++) {
		const filter = raw[y * (stride + 1)];
		const rowIn = y * (stride + 1) + 1;
		const rowOut = y * stride;
		const prevOut = (y - 1) * stride;

		for (let x = 0; x < stride; x++) {
			const xVal = raw[rowIn + x];
			const a = x >= bpp ? recon[rowOut + x - bpp] : 0;
			const b = y > 0 ? recon[prevOut + x] : 0;
			const c = y > 0 && x >= bpp ? recon[prevOut + x - bpp] : 0;
			let v = xVal;
			if (filter === 1) v = (xVal + a) & 0xff;
			else if (filter === 2) v = (xVal + b) & 0xff;
			else if (filter === 3) v = (xVal + ((a + b) >> 1)) & 0xff;
			else if (filter === 4) v = (xVal + paethPredictor(a, b, c)) & 0xff;
			recon[rowOut + x] = v;
		}
	}

	const rgba = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const dst = (y * width + x) * 4;
			const src = y * stride + x * bpp;
			if (colorType === 6) {
				rgba[dst] = recon[src];
				rgba[dst + 1] = recon[src + 1];
				rgba[dst + 2] = recon[src + 2];
				rgba[dst + 3] = recon[src + 3];
			} else if (colorType === 2) {
				rgba[dst] = recon[src];
				rgba[dst + 1] = recon[src + 1];
				rgba[dst + 2] = recon[src + 2];
				rgba[dst + 3] = 255;
			} else if (colorType === 4) {
				rgba[dst] = recon[src];
				rgba[dst + 1] = recon[src];
				rgba[dst + 2] = recon[src];
				rgba[dst + 3] = recon[src + 1];
			} else if (colorType === 0) {
				rgba[dst] = recon[src];
				rgba[dst + 1] = recon[src];
				rgba[dst + 2] = recon[src];
				rgba[dst + 3] = 255;
			} else if (colorType === 3 && palette) {
				const idx = recon[src];
				rgba[dst] = palette[idx * 3] ?? 0;
				rgba[dst + 1] = palette[idx * 3 + 1] ?? 0;
				rgba[dst + 2] = palette[idx * 3 + 2] ?? 0;
				rgba[dst + 3] = trns && idx < trns.length ? trns[idx] : 255;
			}
		}
	}
	return { width, height, rgba };
}

// ---------------------------------------------------------------------------
// WASM Harness for vibe-core.wasm (NativeWinWasm)
// ---------------------------------------------------------------------------

let cachedWasmModule = null;

function createWasmSession(editionName, width, height) {
	if (!cachedWasmModule) {
		const bytes = fs.readFileSync(WASM_PATH);
		cachedWasmModule = new WebAssembly.Module(bytes);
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
		return ex.vibe_native_win_mouse(handle, Math.round(x), Math.round(y), buttons);
	}

	function key(scancode, pressed) {
		return ex.vibe_native_win_key(handle, scancode, pressed ? 1 : 0);
	}

	function tapKey(scancode, shift = false) {
		if (shift) key(0x2a, true);
		key(scancode, true);
		key(scancode, false);
		if (shift) key(0x2a, false);
	}

	function tick(dtMs = 16) {
		fakeNowMs += dtMs;
		return ex.vibe_native_win_tick(handle, dtMs);
	}

	function launch(cmd) {
		const b = encoder.encode(cmd);
		const p = ex.vibe_alloc(b.length);
		new Uint8Array(ex.memory.buffer, p, b.length).set(b);
		return ex.vibe_native_win_launch(handle, p, b.length);
	}

	function takeHostLaunch() {
		if (typeof ex.vibe_native_win_take_host_launch !== 'function') return null;
		const cap = 256;
		const p = ex.vibe_alloc(cap);
		const len = ex.vibe_native_win_take_host_launch(handle, p, cap);
		if (!len) return null;
		return decoder.decode(new Uint8Array(ex.memory.buffer, p, len));
	}

	function destroy() {
		ex.vibe_native_win_destroy(handle);
	}

	return { getStatus, renderCopy, mouse, key, tapKey, tick, launch, takeHostLaunch, destroy };
}

// ---------------------------------------------------------------------------
// Pixel Comparison & Analysis Helpers
// ---------------------------------------------------------------------------

function diffRegion(a, b, x0, y0, w, h, threshold = 8) {
	const x1 = Math.max(0, Math.floor(x0));
	const y1 = Math.max(0, Math.floor(y0));
	const x2 = Math.min(a.width, b.width, Math.floor(x0 + w));
	const y2 = Math.min(a.height, b.height, Math.floor(y0 + h));
	let changed = 0;
	let total = 0;
	for (let y = y1; y < y2; y++) {
		for (let x = x1; x < x2; x++) {
			const idx = (y * a.width + x) * 4;
			const dr = Math.abs(a.rgba[idx] - b.rgba[idx]);
			const dg = Math.abs(a.rgba[idx + 1] - b.rgba[idx + 1]);
			const db = Math.abs(a.rgba[idx + 2] - b.rgba[idx + 2]);
			total++;
			if (dr > threshold || dg > threshold || db > threshold) {
				changed++;
			}
		}
	}
	return { changed, total, ratio: total > 0 ? changed / total : 0 };
}

function rectStats(img, x0, y0, w, h) {
	const x1 = Math.max(0, Math.floor(x0));
	const y1 = Math.max(0, Math.floor(y0));
	const x2 = Math.min(img.width, Math.floor(x0 + w));
	const y2 = Math.min(img.height, Math.floor(y0 + h));
	const colors = new Set();
	let sum = 0;
	let sumSq = 0;
	let count = 0;
	let opaque = 0;
	for (let y = y1; y < y2; y++) {
		for (let x = x1; x < x2; x++) {
			const idx = (y * img.width + x) * 4;
			const r = img.rgba[idx];
			const g = img.rgba[idx + 1];
			const b = img.rgba[idx + 2];
			const a = img.rgba[idx + 3];
			if (a > 16) {
				opaque++;
				colors.add(((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2));
			}
			const luma = 0.299 * r + 0.587 * g + 0.114 * b;
			sum += luma;
			sumSq += luma * luma;
			count++;
		}
	}
	const mean = count > 0 ? sum / count : 0;
	const variance = count > 0 ? Math.max(0, sumSq / count - mean * mean) : 0;
	return {
		count,
		opaque,
		distinctColors: colors.size,
		lumaMean: Number(mean.toFixed(2)),
		lumaStddev: Number(Math.sqrt(variance).toFixed(2)),
	};
}

// ---------------------------------------------------------------------------
// Check Recorder
// ---------------------------------------------------------------------------

const checks = [];

function record(section, id, name, passed, details, evidence = null) {
	checks.push({
		section,
		id,
		name,
		status: passed ? 'PASS' : 'FAIL',
		passed: Boolean(passed),
		details,
		evidence,
	});
}

// ---------------------------------------------------------------------------
// SECTION 1: Interactive Pointer & Input Verification
// ---------------------------------------------------------------------------

function runSection1Interactive() {
	const SECTION = '1. Interactive Pointer & Input';

	// 1a. Desktop Icon Drag Test (> 10px drag must NOT launch any app)
	try {
		const dragFailures = [];
		for (const ed of ['win11', 'win10', 'win7']) {
			const s = createWasmSession(ed, 1280, 720);
			s.renderCopy();
			const before = s.getStatus();
			const startX = 40;
			const startY = 44;

			// Press down on desktop icon 0, drag 48px right and 24px down, then release
			s.mouse(startX, startY, 1);
			s.tick(16);
			s.mouse(startX + 12, startY + 6, 1);
			s.tick(16);
			s.mouse(startX + 28, startY + 14, 1);
			s.tick(16);
			s.mouse(startX + 48, startY + 24, 1);
			s.tick(16);
			s.mouse(startX + 48, startY + 24, 0);
			s.tick(16);
			s.renderCopy();

			const after1 = s.getStatus();
			const hostLaunch1 = s.takeHostLaunch();

			// Also do a second drag immediately (within double-click window 600ms) on icon 1
			const start2Y = 130;
			s.mouse(startX, start2Y, 1);
			s.tick(16);
			s.mouse(startX + 20, start2Y + 12, 1);
			s.tick(16);
			s.mouse(startX + 44, start2Y + 20, 1);
			s.tick(16);
			s.mouse(startX + 44, start2Y + 20, 0);
			s.tick(16);
			const after2 = s.getStatus();
			const hostLaunch2 = s.takeHostLaunch();

			if (before.desktopIconCount <= 0) {
				dragFailures.push(`${ed}: desktopIconCount=${before.desktopIconCount}`);
			}
			if (after1.windows.length > 0 || hostLaunch1) {
				dragFailures.push(
					`${ed}: first >10px icon drag launched app (windows=${after1.windows.length}, host=${hostLaunch1})`,
				);
			}
			if (after2.windows.length > 0 || hostLaunch2) {
				dragFailures.push(
					`${ed}: second >10px icon drag launched app (windows=${after2.windows.length}, host=${hostLaunch2})`,
				);
			}
			s.destroy();
		}
		record(
			SECTION,
			'1a-desktop-icon-drag',
			'Desktop icon drag >10px launches no app',
			dragFailures.length === 0,
			dragFailures.length === 0
				? 'Dragged desktop icons 48px on win11/win10/win7; 0 windows or host launches triggered'
				: dragFailures.join('; '),
			{ failures: dragFailures },
		);
	} catch (err) {
		record(SECTION, '1a-desktop-icon-drag', 'Desktop icon drag >10px launches no app', false, String(err));
	}

	// 1b. Task Manager Resize Test (resizable == true and border drag changes width/height)
	try {
		const s = createWasmSession('win11', 1280, 720);
		s.launch('taskmgr.exe');
		s.tick(16);
		s.renderCopy();
		const st0 = s.getStatus();
		const win0 = st0.windows.find((w) => w.app === 'taskmgr');
		if (!win0) {
			record(SECTION, '1b-taskmgr-resize', 'Task Manager resizable & border drag', false, 'Task Manager did not open');
		} else {
			const hasResizableField = Object.prototype.hasOwnProperty.call(win0, 'resizable');
			const resizableFlagOk = hasResizableField ? win0.resizable === true : false;

			// Drag bottom-right border corner outward by (+80, +60)
			const edgeX = win0.x + win0.width - 2;
			const edgeY = win0.y + win0.height - 2;
			s.mouse(edgeX, edgeY, 0);
			s.tick(16);
			s.mouse(edgeX, edgeY, 1);
			s.tick(16);
			s.mouse(edgeX + 40, edgeY + 30, 1);
			s.tick(16);
			s.mouse(edgeX + 80, edgeY + 60, 1);
			s.tick(16);
			s.mouse(edgeX + 80, edgeY + 60, 0);
			s.tick(16);
			s.renderCopy();

			const st1 = s.getStatus();
			const win1 = st1.windows.find((w) => w.id === win0.id);
			const widthChanged = win1 ? win1.width > win0.width + 10 : false;
			const heightChanged = win1 ? win1.height > win0.height + 10 : false;
			const passed = resizableFlagOk && widthChanged && heightChanged;
			record(
				SECTION,
				'1b-taskmgr-resize',
				'Task Manager resizable & border drag',
				passed,
				`resizable=${hasResizableField ? win0.resizable : 'missing'}, before=${win0.width}x${win0.height}, after=${win1 ? `${win1.width}x${win1.height}` : 'missing'}`,
				{ before: win0, after: win1, hasResizableField, resizableFlagOk, widthChanged, heightChanged },
			);
		}
		s.destroy();
	} catch (err) {
		record(SECTION, '1b-taskmgr-resize', 'Task Manager resizable & border drag', false, String(err));
	}

	// 1c. Calculator History Test (12 + 34 =, click History button, check panel opens + no 5x7 fallback glyphs)
	try {
		const s = createWasmSession('win11', 1280, 720);
		s.launch('calc.exe');
		s.tick(16);
		const frameBeforeCalc = s.renderCopy();
		const st0 = s.getStatus();
		const calcWin = st0.windows.find((w) => w.app === 'calc');
		if (!calcWin) {
			record(SECTION, '1c-calc-history', 'Calculator 12+34= & History panel (no 5x7 fallback)', false, 'Calculator did not open');
		} else {
			// Compute 12 + 34 = using PS/2 scancodes: '1'=0x02, '2'=0x03, Numpad '+'=0x4E, '3'=0x04, '4'=0x05, Enter=0x1C
			s.tapKey(0x02); // 1
			s.tapKey(0x03); // 2
			s.tapKey(0x4e); // +
			s.tapKey(0x04); // 3
			s.tapKey(0x05); // 4
			s.tapKey(0x1c); // =
			s.tick(16);
			const frameAfterEq = s.renderCopy();
			const eqDiff = diffRegion(frameBeforeCalc, frameAfterEq, calcWin.x, calcWin.y, calcWin.width, calcWin.height);

			// Click History button in top-right of Win11 Calculator client area (below titlebar ~32px)
			const histBtnX = calcWin.x + calcWin.width - 24;
			const histBtnY = calcWin.y + 48;
			s.mouse(histBtnX, histBtnY, 1);
			s.tick(16);
			s.mouse(histBtnX, histBtnY, 0);
			s.tick(16);
			const frameAfterHist = s.renderCopy();

			// Check if lower keypad/history drawer region changed when clicking History
			const histRegionDiff = diffRegion(
				frameAfterEq,
				frameAfterHist,
				calcWin.x + 4,
				calcWin.y + 80,
				calcWin.width - 8,
				calcWin.height - 88,
			);

			// Check source of ported/calc/ui.rs and native_win.rs for History button wiring & 5x7 fallback
			const calcUiPath = path.join(REPO_ROOT, 'rust', 'crates', 'vibe-win', 'src', 'ported', 'calc', 'ui.rs');
			const calcUiSrc = fs.existsSync(calcUiPath) ? fs.readFileSync(calcUiPath, 'utf8') : '';
			const has5x7FallbackInUi = /draw_text_5x7|5x7 fallback|fallback_5x7/i.test(calcUiSrc);
			const historyPanelOpened = histRegionDiff.changed > 200;

			const passed = eqDiff.changed > 20 && historyPanelOpened && !has5x7FallbackInUi;
			record(
				SECTION,
				'1c-calc-history',
				'Calculator 12+34= & History panel (no 5x7 fallback)',
				passed,
				`eqDiffPx=${eqDiff.changed}, historyPanelDiffPx=${histRegionDiff.changed} (${historyPanelOpened ? 'opened' : 'NOT opened'}), calcUi5x7Fallback=${has5x7FallbackInUi}`,
				{
					calcBounds: { x: calcWin.x, y: calcWin.y, width: calcWin.width, height: calcWin.height },
					clickPoint: { x: histBtnX, y: histBtnY },
					eqChangedPx: eqDiff.changed,
					histChangedPx: histRegionDiff.changed,
					historyPanelOpened,
					has5x7FallbackInUi,
				},
			);
		}
		s.destroy();
	} catch (err) {
		record(SECTION, '1c-calc-history', 'Calculator 12+34= & History panel (no 5x7 fallback)', false, String(err));
	}

	// 1d. Explorer Submenu Hover-Bleed Test
	try {
		const s = createWasmSession('win11', 1280, 720);
		s.launch('explorer.exe');
		s.tick(16);
		s.renderCopy();
		const st0 = s.getStatus();
		const expWin = st0.windows.find((w) => w.app === 'explorer');
		if (!expWin) {
			record(SECTION, '1d-explorer-submenu-hover', 'Explorer submenu hover does not bleed to underlying rows', false, 'Explorer did not open');
		} else {
			// Right-click inside Explorer content area to open context menu
			const rcX = expWin.x + 260;
			const rcY = expWin.y + 190;
			s.mouse(rcX, rcY, 2);
			s.tick(16);
			s.mouse(rcX, rcY, 0);
			s.tick(16);
			const stMenu = s.getStatus();
			const frameMenuOpen = s.renderCopy();

			if (!stMenu.contextMenuOpen || !Array.isArray(stMenu.popupRects) || stMenu.popupRects.length === 0) {
				record(
					SECTION,
					'1d-explorer-submenu-hover',
					'Explorer submenu hover does not bleed to underlying rows',
					false,
					`Explorer context menu did not open (contextMenuOpen=${stMenu.contextMenuOpen}, popupRects=${JSON.stringify(stMenu.popupRects)})`,
				);
			} else {
				const pr = stMenu.popupRects[0];
				const px = pr.x ?? pr[0] ?? rcX;
				const py = pr.y ?? pr[1] ?? rcY;
				const pw = pr.w ?? pr.width ?? pr[2] ?? 180;
				const ph = pr.h ?? pr.height ?? pr[3] ?? 200;

				// Hover over item inside the context menu (y = py + 54, which overlaps an Explorer list row)
				const hoverX = px + Math.floor(pw / 2);
				const hoverY = py + Math.min(54, Math.floor(ph / 2));
				s.mouse(hoverX, hoverY, 0);
				s.tick(16);
				const frameMenuHover = s.renderCopy();

				// Check the Explorer list row strip at the SAME y coordinate (hoverY) OUTSIDE the popup rect
				// (to the right of the popup, still inside Explorer's client area).
				// If hover bleeds through the popup to Explorer's listview, the entire row outside the popup highlights!
				const probeX = px + pw + 8;
				const probeW = Math.max(0, expWin.x + expWin.width - 24 - probeX);
				const probeY = Math.max(expWin.y + 110, hoverY - 10);
				const probeH = 22;

				const bleedDiff =
					probeW > 16
						? diffRegion(frameMenuOpen, frameMenuHover, probeX, probeY, probeW, probeH, 6)
						: { changed: 0, total: 0, ratio: 0 };

				// Also check left of popup if inside Explorer list area
				const leftProbeX = expWin.x + 180;
				const leftProbeW = Math.max(0, px - 8 - leftProbeX);
				const leftBleedDiff =
					leftProbeW > 16
						? diffRegion(frameMenuOpen, frameMenuHover, leftProbeX, probeY, leftProbeW, probeH, 6)
						: { changed: 0, total: 0, ratio: 0 };

				const totalBleedPx = bleedDiff.changed + leftBleedDiff.changed;
				const passed = totalBleedPx === 0;
				record(
					SECTION,
					'1d-explorer-submenu-hover',
					'Explorer submenu hover does not bleed to underlying rows',
					passed,
					passed
						? `Hovered context menu at (${hoverX},${hoverY}); 0 hover-bleed pixels outside popup rect`
						: `Hover bled to underlying Explorer row outside popup (${totalBleedPx} changed px: right=${bleedDiff.changed}, left=${leftBleedDiff.changed})`,
					{ popupRect: { x: px, y: py, w: pw, h: ph }, hoverPoint: { x: hoverX, y: hoverY }, bleedDiff, leftBleedDiff },
				);
			}
		}
		s.destroy();
	} catch (err) {
		record(SECTION, '1d-explorer-submenu-hover', 'Explorer submenu hover does not bleed to underlying rows', false, String(err));
	}

	// 1e. Full Catalog Launch Test (every .exe / app in Windows catalog opens a real window, not cmd fallback)
	try {
		const catalogApps = [
			{ cmd: 'devcpp.exe', expectNotCmd: true },
			{ cmd: 'notepad++.exe', expectNotCmd: true },
			{ cmd: 'audacity.exe', expectNotCmd: true },
			{ cmd: 'mspaint.exe', expectNotCmd: true },
			{ cmd: 'calc.exe', expectNotCmd: true },
			{ cmd: 'taskmgr.exe', expectNotCmd: true },
			{ cmd: 'explorer.exe', expectNotCmd: true },
			{ cmd: 'msedge.exe', expectNotCmd: true },
			{ cmd: 'desk.cpl', expectNotCmd: true },
			{ cmd: 'control.exe', expectNotCmd: true },
			{ cmd: 'regedit.exe', expectNotCmd: true },
			{ cmd: 'eventvwr.exe', expectNotCmd: true },
			{ cmd: 'services.msc', expectNotCmd: true },
			{ cmd: 'diskmgmt.msc', expectNotCmd: true },
			{ cmd: 'charmap.exe', expectNotCmd: true },
			{ cmd: 'cmd.exe', expectNotCmd: false },
			{ cmd: 'powershell.exe', expectNotCmd: true },
			{ cmd: 'wordpad.exe', expectNotCmd: true },
			{ cmd: 'notepad.exe', expectNotCmd: true },
			{ cmd: 'winmine.exe', expectNotCmd: true },
			{ cmd: 'freecell.exe', expectNotCmd: true },
			{ cmd: 'sol.exe', expectNotCmd: true },
			{ cmd: 'spider.exe', expectNotCmd: true },
			{ cmd: 'mshearts.exe', expectNotCmd: true },
			{ cmd: 'sndvol32.exe', expectNotCmd: true },
			{ cmd: 'osk.exe', expectNotCmd: true },
			{ cmd: 'mplay32.exe', expectNotCmd: true },
			{ cmd: 'winver.exe', expectNotCmd: true },
			{ cmd: 'msinfo32.exe', expectNotCmd: true },
			{ cmd: 'helppane.exe', expectNotCmd: true },
		];

		const results = [];
		const failedApps = [];
		for (const item of catalogApps) {
			const s = createWasmSession('win11', 1280, 720);
			const rc = s.launch(item.cmd);
			s.tick(16);
			const st = s.getStatus();
			const hostLaunch = s.takeHostLaunch();
			const win = st.windows[0] ?? null;
			const fellBackToCmd = item.expectNotCmd && win && (win.app === 'cmd' || win.exe === 'cmd.exe');
			const openedWindow = Boolean(win) && !fellBackToCmd;
			const ok = rc >= 0 && openedWindow;
			results.push({
				cmd: item.cmd,
				rc,
				openedWindow,
				fellBackToCmd: Boolean(fellBackToCmd),
				hostLaunch,
				windowApp: win?.app ?? null,
				windowExe: win?.exe ?? null,
				windowTitle: win?.title ?? null,
			});
			if (!ok) {
				const reason = fellBackToCmd
					? 'fell back to cmd.exe'
					: hostLaunch
						? `delegated to hostLaunch(${hostLaunch}) without opening native window`
						: `no window opened (rc=${rc})`;
				failedApps.push(`${item.cmd}: ${reason}`);
			}
			s.destroy();
		}

		record(
			SECTION,
			'1e-full-catalog-launch',
			`Full catalog launch (${catalogApps.length} Windows apps)`,
			failedApps.length === 0,
			failedApps.length === 0
				? `All ${catalogApps.length}/${catalogApps.length} catalog apps launched native windows without fallback`
				: `${catalogApps.length - failedApps.length}/${catalogApps.length} passed; failed: ${failedApps.join(' | ')}`,
			{ total: catalogApps.length, failedCount: failedApps.length, results },
		);
	} catch (err) {
		record(SECTION, '1e-full-catalog-launch', 'Full catalog launch', false, String(err));
	}

	// 1f. Desktop Marquee Drag & Launch Selection Clear
	try {
		const marqueeFailures = [];
		const editionEvidence = [];
		for (const ed of ['win11', 'win10', 'win7']) {
			const s = createWasmSession(ed, 1280, 720);
			const frameClean = s.renderCopy();

			// Drag marquee rectangle on empty desktop area (far from left icon column)
			s.mouse(360, 120, 1);
			s.tick(16);
			s.mouse(460, 190, 1);
			s.tick(16);
			s.mouse(560, 260, 1);
			s.tick(16);
			const frameDragging = s.renderCopy();
			const marqueeDiff = diffRegion(frameClean, frameDragging, 355, 115, 210, 150, 4);

			// Release marquee drag: must not launch any window or host app, and marquee overlay must clear
			s.mouse(560, 260, 0);
			s.tick(16);
			const frameReleased = s.renderCopy();
			const stAfterDrag = s.getStatus();
			const hostLaunchAfterDrag = s.takeHostLaunch();
			const releaseResidual = diffRegion(frameClean, frameReleased, 355, 115, 210, 150, 4);

			// Select desktop icon 0 via single click, move pointer off the icon so hover does not mask selection,
			// verify selection highlight renders, then launch an app and verify launching clears desktop selection.
			s.mouse(40, 44, 1);
			s.tick(16);
			s.mouse(40, 44, 0);
			s.tick(16);
			s.mouse(300, 300, 0);
			s.tick(16);
			const frameSelected = s.renderCopy();
			const iconSelectedDiff = diffRegion(frameClean, frameSelected, 4, 4, 96, 92, 4);

			const rc = s.launch('notepad.exe');
			s.tick(16);
			const stAfterLaunch = s.getStatus();
			const notepadWin = stAfterLaunch.windows.find((w) => w.app === 'notepad');
			const frameAfterLaunch = s.renderCopy();

			// Check icon 0 region is unobstructed and restored to unselected desktop pixels
			const iconObstructed = notepadWin ? notepadWin.x < 100 && notepadWin.y < 96 : true;
			const iconAfterLaunchDiff = iconObstructed
				? { changed: -1, total: 0, ratio: 0 }
				: diffRegion(frameClean, frameAfterLaunch, 4, 4, 96, 92, 4);

			editionEvidence.push({
				edition: ed,
				marqueeDrawPx: marqueeDiff.changed,
				releaseResidualPx: releaseResidual.changed,
				windowsAfterDrag: stAfterDrag.windows.length,
				hostLaunchAfterDrag,
				iconSelectedPx: iconSelectedDiff.changed,
				launchRc: rc,
				iconObstructed,
				iconAfterLaunchPx: iconAfterLaunchDiff.changed,
			});

			if (marqueeDiff.changed <= 100) {
				marqueeFailures.push(`${ed}: marquee drag drew too few pixels (${marqueeDiff.changed})`);
			}
			if (stAfterDrag.windows.length > 0 || hostLaunchAfterDrag) {
				marqueeFailures.push(
					`${ed}: empty-desktop marquee drag launched app (windows=${stAfterDrag.windows.length}, host=${hostLaunchAfterDrag})`,
				);
			}
			if (releaseResidual.changed > 0) {
				marqueeFailures.push(`${ed}: marquee overlay did not clear on mouse-up (${releaseResidual.changed} residual px)`);
			}
			if (iconSelectedDiff.changed <= 20) {
				marqueeFailures.push(`${ed}: clicking desktop icon 0 did not highlight selection (${iconSelectedDiff.changed} px)`);
			}
			if (rc < 0 || !notepadWin) {
				marqueeFailures.push(`${ed}: notepad.exe failed to launch (rc=${rc})`);
			} else if (!iconObstructed && iconAfterLaunchDiff.changed > 0) {
				marqueeFailures.push(
					`${ed}: launching app did not clear desktop icon selection (${iconAfterLaunchDiff.changed} px still highlighted)`,
				);
			}
			s.destroy();
		}

		record(
			SECTION,
			'1f-desktop-marquee-and-launch-clear',
			'Desktop marquee drag draws selection, no launch, app launch clears',
			marqueeFailures.length === 0,
			marqueeFailures.length === 0
				? 'Marquee drag drew selection and cleared cleanly on win11/win10/win7 with 0 stray launches; app launch cleared icon selection'
				: marqueeFailures.join('; '),
			{ editions: editionEvidence, failures: marqueeFailures },
		);
	} catch (err) {
		record(
			SECTION,
			'1f-desktop-marquee-and-launch-clear',
			'Desktop marquee drag draws selection, no launch, app launch clears',
			false,
			String(err),
		);
	}

	// 1g. Screen Snip Overlay (Win+Shift+S / Escape) & PrintScreen (0xE0 0x37)
	try {
		const snipFailures = [];
		const editionEvidence = [];
		const W = 1280;
		const H = 720;
		// Probe the right-side desktop region so Win key Start menu toggle on winxp does not overlap
		const probeX = 640;
		const probeY = 120;
		const probeW = 560;
		const probeH = 440;

		for (const ed of ['win11', 'win10', 'winxp']) {
			const s = createWasmSession(ed, W, H);
			const frameClean = s.renderCopy();
			const cleanStats = rectStats(frameClean, probeX, probeY, probeW, probeH);

			// Exercise PrintScreen (0xE0 0x37 make and break) on clean desktop and verify no crash or corruption
			s.key(0xe0, true);
			s.key(0x37, true);
			s.tick(16);
			s.key(0xe0, true);
			s.key(0x37, false);
			s.tick(16);
			const frameAfterPrtSc = s.renderCopy();
			const prtScDimsOk =
				frameAfterPrtSc.width === W &&
				frameAfterPrtSc.height === H &&
				frameAfterPrtSc.rgba.length === W * H * 4;
			const prtScDiff = diffRegion(frameClean, frameAfterPrtSc, 0, 0, W, H, 2);
			const stAfterPrtSc = s.getStatus();

			// Press Win+Shift+S (0x5B + 0x2A + 0x1F)
			s.key(0x5b, true);
			s.key(0x2a, true);
			s.key(0x1f, true);
			s.tick(16);
			s.key(0x1f, false);
			s.key(0x2a, false);
			s.key(0x5b, false);
			s.tick(16);
			const frameAfterSnip = s.renderCopy();
			const snipStats = rectStats(frameAfterSnip, probeX, probeY, probeW, probeH);
			const snipRegionDiff = diffRegion(frameClean, frameAfterSnip, probeX, probeY, probeW, probeH, 4);
			const lumaDarkenDelta = Number((cleanStats.lumaMean - snipStats.lumaMean).toFixed(2));
			const stAfterSnip = s.getStatus();

			// Dismiss with Escape (0x01)
			s.tapKey(0x01);
			s.tick(16);
			const frameAfterEsc = s.renderCopy();
			const escRestoreDiff = diffRegion(frameClean, frameAfterEsc, 0, 0, W, H, 2);

			editionEvidence.push({
				edition: ed,
				cleanLuma: cleanStats.lumaMean,
				snipLuma: snipStats.lumaMean,
				lumaDarkenDelta,
				snipChangedRatio: Number(snipRegionDiff.ratio.toFixed(4)),
				escResidualPx: escRestoreDiff.changed,
				windowsAfterSnip: stAfterSnip.windows.length,
				prtScDimsOk,
				prtScChangedPx: prtScDiff.changed,
				windowsAfterPrtSc: stAfterPrtSc.windows.length,
			});

			if (ed === 'win11' || ed === 'win10') {
				if (lumaDarkenDelta < 15 || snipRegionDiff.ratio < 0.8) {
					snipFailures.push(
						`${ed}: Win+Shift+S did not open dimmed Screen Snip overlay (lumaDarkenDelta=${lumaDarkenDelta}, changedRatio=${snipRegionDiff.ratio.toFixed(3)})`,
					);
				}
				if (escRestoreDiff.changed > 0) {
					snipFailures.push(
						`${ed}: Escape did not cleanly dismiss Screen Snip overlay (${escRestoreDiff.changed} residual px)`,
					);
				}
			} else {
				// winxp: Win+Shift+S must stay historically inactive (zero scrim darken change)
				if (Math.abs(lumaDarkenDelta) > 0.01 || snipRegionDiff.changed > 0) {
					snipFailures.push(
						`${ed}: Win+Shift+S unexpectedly altered desktop scrim (lumaDarkenDelta=${lumaDarkenDelta}, changedPx=${snipRegionDiff.changed})`,
					);
				}
				if (stAfterSnip.windows.length > 0) {
					snipFailures.push(`${ed}: Win+Shift+S unexpectedly opened ${stAfterSnip.windows.length} window(s)`);
				}
			}

			if (!prtScDimsOk || prtScDiff.changed > 0) {
				snipFailures.push(
					`${ed}: PrintScreen (0xE0 0x37) corrupted framebuffer (dimsOk=${prtScDimsOk}, changedPx=${prtScDiff.changed})`,
				);
			}
			s.destroy();
		}

		record(
			SECTION,
			'1g-screen-snip-and-print-screen',
			'Screen Snip overlay (Win+Shift+S/Esc) & PrintScreen',
			snipFailures.length === 0,
			snipFailures.length === 0
				? 'Win+Shift+S dimmed overlay opened & Esc restored on win11/win10, inactive on winxp; PrintScreen clean on all 3'
				: snipFailures.join('; '),
			{ editions: editionEvidence, failures: snipFailures },
		);
	} catch (err) {
		record(
			SECTION,
			'1g-screen-snip-and-print-screen',
			'Screen Snip overlay (Win+Shift+S/Esc) & PrintScreen',
			false,
			String(err),
		);
	}

	// 1h. Tray Overflow Flyout (^ chevron click + Escape dismiss) across win11, win7, and winxp
	try {
		const trayFailures = [];
		const editionEvidence = [];
		const W = 1280;
		const H = 720;
		// Exact tray chevron centers for pinned wall-clock time at 1280x720 (from native_win.rs tray_metrics):
		// win11 (tb_h=48, right_pad=16, icon_w=20, chev_w=18), win7 (tb_h=40, right_pad=24, icon_w=20, chev_w=18),
		// winxp (tb_h=30, right_pad=16, icon_w=18, chev_w=15).
		const editions = [
			{ id: 'win11', tbH: 48, rightPad: 16, iconW: 20, chevW: 18, expectFlyout: true },
			{ id: 'win7', tbH: 40, rightPad: 24, iconW: 20, chevW: 18, expectFlyout: true },
			{ id: 'winxp', tbH: 30, rightPad: 16, iconW: 18, chevW: 15, expectFlyout: false },
		];

		for (const cfg of editions) {
			const s = createWasmSession(cfg.id, W, H);
			const frameClean = s.renderCopy();
			const tbY = H - cfg.tbH;
			// Fallback glyph_8x12 width for "12:00 AM" is 50px -> clock_w = max(50 + 12, 52) = 62px.
			const clockW = 62;
			const clockX = W - cfg.rightPad - clockW;
			const volX = clockX - cfg.iconW - 2;
			const netX = volX - cfg.iconW - 2;
			const chevX = netX - cfg.chevW - 2;
			const clickX = chevX + Math.floor(cfg.chevW / 2);
			const clickY = tbY + Math.floor(cfg.tbH / 2);

			// Click the tray ^ chevron
			s.mouse(clickX, clickY, 1);
			s.tick(16);
			s.mouse(clickX, clickY, 0);
			s.tick(16);
			const frameAfterClick = s.renderCopy();

			// Measure pixel diff strictly above the taskbar in the right-hand flyout zone
			const probeX = Math.max(0, W - 360);
			const probeY = Math.max(0, tbY - 260);
			const probeW = W - probeX;
			const probeH = tbY - probeY;
			const flyoutDiff = diffRegion(frameClean, frameAfterClick, probeX, probeY, probeW, probeH, 6);

			// Dismiss with Escape (0x01)
			s.tapKey(0x01);
			s.tick(16);
			const frameAfterEsc = s.renderCopy();
			const escResidual = diffRegion(frameClean, frameAfterEsc, probeX, probeY, probeW, probeH, 6);

			editionEvidence.push({
				edition: cfg.id,
				clickPoint: { x: clickX, y: clickY },
				probeRect: { x: probeX, y: probeY, w: probeW, h: probeH },
				flyoutDiffPx: flyoutDiff.changed,
				escResidualPx: escResidual.changed,
			});

			if (cfg.expectFlyout) {
				if (flyoutDiff.changed < 200) {
					trayFailures.push(
						`${cfg.id}: clicking tray ^ chevron at (${clickX},${clickY}) did not open overflow flyout above taskbar (diffPx=${flyoutDiff.changed})`,
					);
				}
				if (escResidual.changed > 0) {
					trayFailures.push(
						`${cfg.id}: Escape did not cleanly dismiss tray overflow flyout (${escResidual.changed} residual px above taskbar)`,
					);
				}
			} else {
				if (flyoutDiff.changed > 0) {
					trayFailures.push(
						`${cfg.id}: clicking tray chevron area unexpectedly opened modern overflow flyout (${flyoutDiff.changed} changed px above taskbar)`,
					);
				}
			}
			s.destroy();
		}

		record(
			SECTION,
			'1h-tray-overflow-flyout-and-notifications',
			'Tray overflow flyout (^ chevron open/Esc dismiss, winxp clean)',
			trayFailures.length === 0,
			trayFailures.length === 0
				? 'Tray ^ chevron opened overflow flyout above taskbar and Esc dismissed cleanly on win11/win7; winxp stayed historically free of modern overflow flyout'
				: trayFailures.join('; '),
			{ editions: editionEvidence, failures: trayFailures },
		);
	} catch (err) {
		record(
			SECTION,
			'1h-tray-overflow-flyout-and-notifications',
			'Tray overflow flyout (^ chevron open/Esc dismiss, winxp clean)',
			false,
			String(err),
		);
	}

	// 1i. Clipboard History (Win+V) & Emoji Picker (Win+.) Flyouts across win11, win10, win7, and winxp
	try {
		const flyoutFailures = [];
		const editionEvidence = [];
		const W = 1280;
		const H = 720;
		const editions = [
			{ id: 'win11', tbH: 48, expectModernFlyouts: true },
			{ id: 'win10', tbH: 40, expectModernFlyouts: true },
			{ id: 'win7', tbH: 40, expectModernFlyouts: false },
			{ id: 'winxp', tbH: 30, expectModernFlyouts: false },
		];

		for (const cfg of editions) {
			const s = createWasmSession(cfg.id, W, H);
			const frameClean = s.renderCopy();
			const workH = H - cfg.tbH;
			// Probe the bottom-right desktop flyout zone (340x376 / 340x320 panels anchored at right edge above taskbar),
			// clear of the left-side Start menu if Win key toggles it on legacy editions.
			const probeX = W - 400;
			const probeY = Math.max(0, workH - 420);
			const probeW = 400;
			const probeH = workH - probeY;

			// 1) Win+V (0x5B + 0x2F): Clipboard History flyout
			s.key(0x5b, true);
			s.key(0x2f, true);
			s.tick(16);
			s.key(0x2f, false);
			s.key(0x5b, false);
			s.tick(16);
			const frameAfterClip = s.renderCopy();
			const clipDiff = diffRegion(frameClean, frameAfterClip, probeX, probeY, probeW, probeH, 6);

			// Dismiss with Escape (0x01)
			s.tapKey(0x01);
			s.tick(16);
			const frameAfterClipEsc = s.renderCopy();
			const clipEscResidual = diffRegion(frameClean, frameAfterClipEsc, 0, 0, W, H, 2);

			// 2) Win+. (0x5B + 0x34): Emoji & Symbols Picker flyout
			s.key(0x5b, true);
			s.key(0x34, true);
			s.tick(16);
			s.key(0x34, false);
			s.key(0x5b, false);
			s.tick(16);
			const frameAfterEmoji = s.renderCopy();
			const emojiDiff = diffRegion(frameClean, frameAfterEmoji, probeX, probeY, probeW, probeH, 6);

			// Dismiss with Escape (0x01)
			s.tapKey(0x01);
			s.tick(16);
			const frameAfterEmojiEsc = s.renderCopy();
			const emojiEscResidual = diffRegion(frameClean, frameAfterEmojiEsc, 0, 0, W, H, 2);

			editionEvidence.push({
				edition: cfg.id,
				probeRect: { x: probeX, y: probeY, w: probeW, h: probeH },
				clipDiffPx: clipDiff.changed,
				clipEscResidualPx: clipEscResidual.changed,
				emojiDiffPx: emojiDiff.changed,
				emojiEscResidualPx: emojiEscResidual.changed,
			});

			if (cfg.expectModernFlyouts) {
				if (clipDiff.changed < 500) {
					flyoutFailures.push(
						`${cfg.id}: Win+V did not open Clipboard History flyout (diffPx=${clipDiff.changed})`,
					);
				}
				if (clipEscResidual.changed > 0) {
					flyoutFailures.push(
						`${cfg.id}: Escape did not cleanly dismiss Clipboard History flyout (${clipEscResidual.changed} residual px)`,
					);
				}
				if (emojiDiff.changed < 500) {
					flyoutFailures.push(
						`${cfg.id}: Win+. did not open Emoji & Symbols Picker flyout (diffPx=${emojiDiff.changed})`,
					);
				}
				if (emojiEscResidual.changed > 0) {
					flyoutFailures.push(
						`${cfg.id}: Escape did not cleanly dismiss Emoji & Symbols Picker flyout (${emojiEscResidual.changed} residual px)`,
					);
				}
			} else {
				if (clipDiff.changed > 0) {
					flyoutFailures.push(
						`${cfg.id}: Win+V unexpectedly altered flyout zone on legacy edition (${clipDiff.changed} changed px)`,
					);
				}
				if (emojiDiff.changed > 0) {
					flyoutFailures.push(
						`${cfg.id}: Win+. unexpectedly altered flyout zone on legacy edition (${emojiDiff.changed} changed px)`,
					);
				}
			}
			s.destroy();
		}

		record(
			SECTION,
			'1i-clipboard-history-and-emoji-picker',
			'Clipboard History (Win+V) & Emoji Picker (Win+.) flyouts + Esc dismiss',
			flyoutFailures.length === 0,
			flyoutFailures.length === 0
				? 'Win+V and Win+. opened flyouts and Esc restored 0 residual px on win11/win10; win7/winxp stayed historically clean (0 changed px)'
				: flyoutFailures.join('; '),
			{ editions: editionEvidence, failures: flyoutFailures },
		);
	} catch (err) {
		record(
			SECTION,
			'1i-clipboard-history-and-emoji-picker',
			'Clipboard History (Win+V) & Emoji Picker (Win+.) flyouts + Esc dismiss',
			false,
			String(err),
		);
	}

	// 1j. Titlebar double-click maximize/restore & top-edge Aero Snap gating (Win11 vs WinXP)
	try {
		const snapIssues = [];
		const snapEvidence = {};
		const snapEditions = [
			{ id: 'win11', taskbarH: 48, expectAeroSnap: true },
			{ id: 'winxp', taskbarH: 30, expectAeroSnap: false },
		];

		for (const cfg of snapEditions) {
			const W = 1280;
			const H = 720;
			const expectedWorkH = H - cfg.taskbarH;
			const s = createWasmSession(cfg.id, W, H);
			s.launch('notepad.exe');
			s.tick(16);

			const st0 = s.getStatus();
			const w0 = st0.windows.find((w) => w.app === 'notepad');
			if (!w0) {
				snapIssues.push(`${cfg.id}: notepad.exe did not open`);
				s.destroy();
				continue;
			}
			const initBounds = { x: w0.x, y: w0.y, width: w0.width, height: w0.height, maximized: Boolean(w0.maximized) };
			if (w0.maximized) {
				snapIssues.push(`${cfg.id}: notepad.exe opened unexpectedly maximized`);
			}
			const frameInit = s.renderCopy();

			// Step 1: Double-click titlebar -> maximizes to full work area.
			const tbX = w0.x + Math.floor(w0.width / 2);
			const tbY = w0.y + 12;
			s.mouse(tbX, tbY, 1);
			s.tick(16);
			s.mouse(tbX, tbY, 0);
			s.tick(40);
			s.mouse(tbX, tbY, 1);
			s.tick(16);
			s.mouse(tbX, tbY, 0);
			for (let i = 0; i < 20; i++) s.tick(16);

			const stMax = s.getStatus();
			const frameMax = s.renderCopy();
			const wMax = stMax.windows.find((w) => w.id === w0.id);
			const maxBounds = wMax
				? { x: wMax.x, y: wMax.y, width: wMax.width, height: wMax.height, maximized: Boolean(wMax.maximized) }
				: null;
			// Verify both status.maximized and rendered pixels spanning the full work area (top-left, right edge, bottom work edge).
			const maxTopLeftDiff = diffRegion(frameInit, frameMax, 0, 0, 100, 100, 6).changed;
			const maxRightEdgeDiff = diffRegion(frameInit, frameMax, W - 100, 0, 100, expectedWorkH, 6).changed;
			const maxBottomWorkDiff = diffRegion(frameInit, frameMax, 0, expectedWorkH - 40, W, 40, 6).changed;
			if (!wMax || !wMax.maximized || maxTopLeftDiff < 500 || maxRightEdgeDiff < 500 || maxBottomWorkDiff < 500) {
				snapIssues.push(
					`${cfg.id}: titlebar double-click did not maximize to ${W}x${expectedWorkH} (bounds=${JSON.stringify(maxBounds)}, diffTL=${maxTopLeftDiff}, diffR=${maxRightEdgeDiff}, diffB=${maxBottomWorkDiff})`,
				);
			}

			// Step 2: Double-click titlebar again -> restores original bounds.
			const maxTbX = Math.floor(W / 2);
			const maxTbY = 12;
			s.mouse(maxTbX, maxTbY, 1);
			s.tick(16);
			s.mouse(maxTbX, maxTbY, 0);
			s.tick(40);
			s.mouse(maxTbX, maxTbY, 1);
			s.tick(16);
			s.mouse(maxTbX, maxTbY, 0);
			for (let i = 0; i < 20; i++) s.tick(16);

			const stRestored = s.getStatus();
			const frameRestored = s.renderCopy();
			const wRestored = stRestored.windows.find((w) => w.id === w0.id);
			const restoredBounds = wRestored
				? {
						x: wRestored.x,
						y: wRestored.y,
						width: wRestored.width,
						height: wRestored.height,
						maximized: Boolean(wRestored.maximized),
					}
				: null;
			const restoredRightEdgeDiff = diffRegion(frameInit, frameRestored, W - 100, 0, 100, expectedWorkH, 6).changed;
			if (
				!wRestored ||
				wRestored.maximized ||
				wRestored.width !== initBounds.width ||
				wRestored.height !== initBounds.height ||
				restoredRightEdgeDiff > 0
			) {
				snapIssues.push(
					`${cfg.id}: second titlebar double-click did not restore to ${initBounds.width}x${initBounds.height} (got ${JSON.stringify(restoredBounds)}, rightEdgeResidual=${restoredRightEdgeDiff})`,
				);
			}

			// Step 3: Drag titlebar to top edge (y <= 1) -> Aero-Snaps on win11, stays un-maximized on winxp.
			s.tick(500);
			const dragStartX = (wRestored?.x ?? initBounds.x) + Math.floor((wRestored?.width ?? initBounds.width) / 2);
			const dragStartY = (wRestored?.y ?? initBounds.y) + 12;
			s.mouse(dragStartX, dragStartY, 1);
			s.tick(16);
			s.mouse(dragStartX, 40, 1);
			s.tick(16);
			s.mouse(Math.floor(W / 2), 0, 1);
			s.tick(16);
			s.mouse(Math.floor(W / 2), 0, 0);
			s.tick(16);

			const stSnap = s.getStatus();
			const frameSnap = s.renderCopy();
			const wSnap = stSnap.windows.find((w) => w.id === w0.id);
			const snapBounds = wSnap
				? { x: wSnap.x, y: wSnap.y, width: wSnap.width, height: wSnap.height, maximized: Boolean(wSnap.maximized) }
				: null;
			const snapRightEdgeDiff = diffRegion(frameRestored, frameSnap, W - 100, 0, 100, expectedWorkH, 6).changed;
			const snapBottomWorkDiff = diffRegion(frameRestored, frameSnap, 0, expectedWorkH - 40, W, 40, 6).changed;

			if (cfg.expectAeroSnap) {
				if (!wSnap || !wSnap.maximized || snapRightEdgeDiff < 500 || snapBottomWorkDiff < 500) {
					snapIssues.push(
						`${cfg.id}: dragging titlebar to top edge (y<=1) did not Aero-Snap to maximized ${W}x${expectedWorkH} (got ${JSON.stringify(snapBounds)}, diffR=${snapRightEdgeDiff}, diffB=${snapBottomWorkDiff})`,
					);
				}
			} else {
				if (
					!wSnap ||
					wSnap.maximized ||
					wSnap.width !== initBounds.width ||
					wSnap.height !== initBounds.height ||
					snapRightEdgeDiff > 0
				) {
					snapIssues.push(
						`${cfg.id}: dragging titlebar to top edge unexpectedly maximized historical edition (got ${JSON.stringify(snapBounds)}, diffR=${snapRightEdgeDiff})`,
					);
				}
			}

			snapEvidence[cfg.id] = {
				expectedWorkH,
				initBounds,
				maxBounds,
				maxPixelDiffs: { topLeft: maxTopLeftDiff, rightEdge: maxRightEdgeDiff, bottomWork: maxBottomWorkDiff },
				restoredBounds,
				restoredRightEdgeDiff,
				snapBounds,
				snapPixelDiffs: { rightEdge: snapRightEdgeDiff, bottomWork: snapBottomWorkDiff },
			};
			s.destroy();
		}

		record(
			SECTION,
			'1j-window-resize-dblclick-and-aero-snap',
			'Titlebar double-click maximize/restore & top-edge Aero Snap gating',
			snapIssues.length === 0,
			snapIssues.length === 0
				? 'Titlebar double-click maximized and restored notepad.exe on win11/winxp; top-edge drag (y<=1) Aero-Snapped on win11 and stayed un-maximized on winxp'
				: snapIssues.join('; '),
			snapEvidence,
		);
	} catch (err) {
		record(
			SECTION,
			'1j-window-resize-dblclick-and-aero-snap',
			'Titlebar double-click maximize/restore & top-edge Aero Snap gating',
			false,
			String(err),
		);
	}
}

// ---------------------------------------------------------------------------
// SECTION 2: Per-Edition Boot Sound & Audio Scheme Audit
// ---------------------------------------------------------------------------

function verifyWavFile(absPath) {
	if (!fs.existsSync(absPath)) {
		return { ok: false, reason: 'file missing' };
	}
	const buf = fs.readFileSync(absPath);
	if (buf.length < 44) {
		return { ok: false, reason: `too small (${buf.length} bytes)` };
	}
	const riff = buf.toString('ascii', 0, 4);
	const wave = buf.toString('ascii', 8, 12);
	if (riff !== 'RIFF' || wave !== 'WAVE') {
		return { ok: false, reason: `invalid header (${riff}/${wave})` };
	}
	// Walk chunks to confirm fmt and data chunks exist
	let off = 12;
	let hasFmt = false;
	let hasData = false;
	let dataBytes = 0;
	while (off + 8 <= buf.length) {
		const id = buf.toString('ascii', off, off + 4);
		const size = buf.readUInt32LE(off + 4);
		if (id === 'fmt ') hasFmt = true;
		if (id === 'data') {
			hasData = true;
			dataBytes = size;
		}
		off += 8 + size + (size & 1);
	}
	if (!hasFmt || !hasData || dataBytes === 0) {
		return { ok: false, reason: `missing fmt/data chunk (fmt=${hasFmt}, data=${hasData}, dataBytes=${dataBytes})` };
	}
	return { ok: true, bytes: buf.length, dataBytes };
}

async function runSection2Audio() {
	const SECTION = '2. Boot Sound & Audio Scheme Audit';

	try {
		const audioModUrl = pathToFileURL(path.join(REPO_ROOT, 'src', 'dom', 'vibebox', 'winSystemAudio.ts')).href;
		const audioMod = await import(audioModUrl);
		const manifest = JSON.parse(fs.readFileSync(SOUNDS_MANIFEST_PATH, 'utf8'));

		const allEditions = [
			'win31',
			'win95',
			'win98',
			'winme',
			'winnt4',
			'win2k',
			'winxp',
			'win7',
			'win81',
			'win10',
			'win11',
			'tiny7',
			'tiny81',
			'tiny10',
			'tiny11',
		];

		// Historically accurate startup rules:
		// - win31: win31/tada.wav
		// - win95: win95/startup.wav
		// - win98: win98/startup.wav
		// - winme: winme/* or win2k/logon.wav (WinMe shipped with Win2000's exact logon sound)
		// - winnt4: winnt4/logon.wav
		// - win2k: win2k/logon.wav
		// - winxp: MUST be winxp/* (Windows XP Startup.wav is distinct from Win2k!)
		// - win7 / tiny7: win7/startup.wav
		// - win81 / tiny81: null (authentic default silence) or win81/*
		// - win10 / tiny10: null (authentic default silence) or win10/*
		// - win11 / tiny11: win11/startup.wav
		const expectedStartupRules = {
			win31: (u) => u === '/sounds/windows-real/win31/tada.wav',
			win95: (u) => u === '/sounds/windows-real/win95/startup.wav',
			win98: (u) => u === '/sounds/windows-real/win98/startup.wav',
			winme: (u) => u === '/sounds/windows-real/win2k/logon.wav' || (typeof u === 'string' && u.startsWith('/sounds/windows-real/winme/')),
			winnt4: (u) => u === '/sounds/windows-real/winnt4/logon.wav',
			win2k: (u) => u === '/sounds/windows-real/win2k/logon.wav',
			winxp: (u) => typeof u === 'string' && u.startsWith('/sounds/windows-real/winxp/'),
			win7: (u) => u === '/sounds/windows-real/win7/startup.wav',
			tiny7: (u) => u === '/sounds/windows-real/win7/startup.wav',
			win81: (u) => u === null || (typeof u === 'string' && u.startsWith('/sounds/windows-real/win81/')),
			tiny81: (u) => u === null || (typeof u === 'string' && u.startsWith('/sounds/windows-real/win81/')),
			win10: (u) => u === null || (typeof u === 'string' && u.startsWith('/sounds/windows-real/win10/')),
			tiny10: (u) => u === null || (typeof u === 'string' && u.startsWith('/sounds/windows-real/win10/')),
			win11: (u) => u === '/sounds/windows-real/win11/startup.wav',
			tiny11: (u) => u === '/sounds/windows-real/win11/startup.wav',
		};

		const expectedCanonical = {
			win31: 'win31',
			win95: 'win95',
			win98: 'win98',
			winme: 'winme',
			winnt4: 'winnt4',
			win2k: 'win2k',
			winxp: 'winxp',
			win7: 'win7',
			win81: 'win81',
			win10: 'win10',
			win11: 'win11',
			tiny7: 'win7',
			tiny81: 'win81',
			tiny10: 'win10',
			tiny11: 'win11',
		};

		const soundEvents = [
			'startup',
			'shutdown',
			'logon',
			'logoff',
			'default',
			'ding',
			'exclamation',
			'critical',
			'error',
			'asterisk',
			'notify',
			'balloon',
			'menuPopup',
			'navClick',
			'recycle',
			'hardwareInsert',
			'hardwareRemove',
			'deviceConnect',
			'deviceDisconnect',
			'uac',
			'maximize',
			'minimize',
		];

		const startupErrors = [];
		const manifestDrift = [];
		const referencedUrls = new Set();
		const editionMapSummary = {};

		for (const ed of allEditions) {
			const norm = audioMod.normalizeWinAudioEdition(ed);
			if (norm !== expectedCanonical[ed]) {
				startupErrors.push(`${ed}: normalizeWinAudioEdition returned '${norm}', expected '${expectedCanonical[ed]}'`);
			}
			const startupUrl = audioMod.getWinSoundUrl(ed, 'startup');
			const logonUrl = audioMod.getWinSoundUrl(ed, 'logon');
			editionMapSummary[ed] = { normalized: norm, startup: startupUrl, logon: logonUrl };

			if (!expectedStartupRules[ed](startupUrl)) {
				startupErrors.push(`${ed}: startup mapped to '${startupUrl}' (wrong edition boot chime)`);
			}

			// Collect all referenced URLs and check manifest parity for canonical editions
			const manifestEd = manifest.editions?.[norm] ?? {};
			for (const ev of soundEvents) {
				const url = audioMod.getWinSoundUrl(ed, ev);
				if (url) referencedUrls.add(url);
				if (ed === norm) {
					const mUrl = manifestEd[ev] ?? null;
					if ((url ?? null) !== mUrl) {
						manifestDrift.push(`${ed}.${ev}: code='${url}' vs manifest='${mUrl}'`);
					}
				}
			}
		}

		record(
			SECTION,
			'2a-edition-boot-chimes',
			'All 15 editions/aliases map to historically accurate boot chimes',
			startupErrors.length === 0,
			startupErrors.length === 0
				? 'All 11 canonical editions + tiny7/81/10/11 map to authentic startup/silence schemes'
				: startupErrors.join('; '),
			{ editionMapSummary, errors: startupErrors },
		);

		record(
			SECTION,
			'2b-audio-manifest-parity',
			'winSystemAudio.ts matches public/sounds/windows-real/manifest.json',
			manifestDrift.length === 0,
			manifestDrift.length === 0
				? 'All 11 edition event tables match manifest.json 1:1'
				: `${manifestDrift.length} mismatches: ${manifestDrift.slice(0, 6).join('; ')}`,
			{ driftCount: manifestDrift.length, drift: manifestDrift },
		);

		// Verify every referenced WAV file exists and has valid RIFF/WAVE header
		for (const rel of Object.keys(manifest.files ?? {})) {
			referencedUrls.add(`/sounds/windows-real/${rel}`);
		}
		const wavErrors = [];
		let checkedWavs = 0;
		for (const url of [...referencedUrls].sort()) {
			const rel = url.replace(/^\/sounds\/windows-real\//, '');
			const abs = path.join(SOUNDS_ROOT, rel);
			checkedWavs++;
			const res = verifyWavFile(abs);
			if (!res.ok) {
				wavErrors.push(`${rel}: ${res.reason}`);
			}
		}
		record(
			SECTION,
			'2c-wav-riff-integrity',
			`All referenced WAV files exist with valid RIFF/WAVE headers (${checkedWavs} files)`,
			wavErrors.length === 0,
			wavErrors.length === 0
				? `Verified ${checkedWavs}/${checkedWavs} .wav files on disk (valid RIFF/WAVE + fmt + data)`
				: wavErrors.join('; '),
			{ checkedWavs, errors: wavErrors },
		);
	} catch (err) {
		record(SECTION, '2-audio-audit', 'Audio scheme audit', false, String(err));
	}
}

// ---------------------------------------------------------------------------
// SECTION 3: Wallpaper Full-Height & Aspect-Ratio Cutoff Check
// ---------------------------------------------------------------------------

function runVibeboxCapture(preset, width, height, outPng, extraSteps = []) {
	const args = [
		'run',
		'--engine=native',
		preset,
		'--resize',
		`${width}x${height}`,
		'--frames',
		'2',
		...extraSteps,
		'--png',
		outPng,
	];
	const res = spawnSync(VIBEBOX_BIN, args, {
		cwd: REPO_ROOT,
		encoding: 'utf8',
		timeout: 30000,
	});
	if (res.status !== 0 || !fs.existsSync(outPng)) {
		throw new Error(`vibebox capture failed (${preset} ${width}x${height}): status=${res.status} stderr=${res.stderr}`);
	}
	return decodePng(outPng);
}

function analyzeWallpaperCutoff(img, taskbarHeight) {
	const desktopH = img.height - taskbarHeight;
	// Sample upper wallpaper variance (avoiding left column of desktop icons)
	const safeX = Math.min(260, Math.floor(img.width * 0.35));
	const safeW = img.width - safeX - 8;
	const upperStats = rectStats(img, safeX, 40, safeW, Math.max(40, Math.floor(desktopH * 0.45)));

	// Inspect bottom 40 rows of desktop area (just above taskbar) for black or flat solid cutoff
	let blackRows = 0;
	let maxConsecBlack = 0;
	let flatRows = 0;
	let maxConsecFlat = 0;
	let curBlack = 0;
	let curFlat = 0;

	const startRow = Math.max(0, desktopH - 40);
	for (let y = startRow; y < desktopH - 1; y++) {
		let darkPx = 0;
		let sum = 0;
		let sumSq = 0;
		let n = 0;
		for (let x = safeX; x < img.width - 4; x++) {
			const idx = (y * img.width + x) * 4;
			const r = img.rgba[idx];
			const g = img.rgba[idx + 1];
			const b = img.rgba[idx + 2];
			if (r < 8 && g < 8 && b < 8) darkPx++;
			const l = 0.299 * r + 0.587 * g + 0.114 * b;
			sum += l;
			sumSq += l * l;
			n++;
		}
		const mean = sum / Math.max(1, n);
		const stddev = Math.sqrt(Math.max(0, sumSq / Math.max(1, n) - mean * mean));
		if (darkPx / Math.max(1, n) > 0.85) {
			blackRows++;
			curBlack++;
			if (curBlack > maxConsecBlack) maxConsecBlack = curBlack;
		} else {
			curBlack = 0;
		}
		if (stddev < 0.35 && upperStats.lumaStddev > 5.0) {
			flatRows++;
			curFlat++;
			if (curFlat > maxConsecFlat) maxConsecFlat = curFlat;
		} else {
			curFlat = 0;
		}
	}

	// Inspect right edge 16px strip for horizontal cutoff
	let rightBlackCols = 0;
	for (let x = img.width - 16; x < img.width; x++) {
		let darkPx = 0;
		for (let y = 20; y < desktopH - 4; y++) {
			const idx = (y * img.width + x) * 4;
			if (img.rgba[idx] < 8 && img.rgba[idx + 1] < 8 && img.rgba[idx + 2] < 8) darkPx++;
		}
		if (darkPx / Math.max(1, desktopH - 24) > 0.85) rightBlackCols++;
	}

	const ok = maxConsecBlack < 4 && maxConsecFlat < 12 && rightBlackCols < 4;
	return {
		ok,
		upperLumaStddev: upperStats.lumaStddev,
		blackRows,
		maxConsecBlack,
		flatRows,
		maxConsecFlat,
		rightBlackCols,
	};
}

function runSection3Wallpaper(tmpDir) {
	const SECTION = '3. Wallpaper Full-Height & Aspect Ratio';
	const viewports = [
		[800, 600],
		[1024, 768],
		[1280, 720],
		[1280, 900],
	];
	const targets = [
		{ preset: 'tiny11', taskbarH: 48 },
		{ preset: 'tiny7', taskbarH: 40 },
		{ preset: 'winxp', taskbarH: 30 },
	];

	const failures = [];
	const matrix = [];

	for (const { preset, taskbarH } of targets) {
		for (const [w, h] of viewports) {
			const outPng = path.join(tmpDir, `wp-${preset}-${w}x${h}.png`);
			try {
				const img = runVibeboxCapture(preset, w, h, outPng);
				const res = analyzeWallpaperCutoff(img, taskbarH);
				matrix.push({ preset, viewport: `${w}x${h}`, ...res });
				if (!res.ok) {
					failures.push(
						`${preset}@${w}x${h} (blackRows=${res.maxConsecBlack}, flatRows=${res.maxConsecFlat}, rightBlack=${res.rightBlackCols})`,
					);
				}
			} catch (err) {
				failures.push(`${preset}@${w}x${h}: ${err.message}`);
				matrix.push({ preset, viewport: `${w}x${h}`, ok: false, error: err.message });
			}
		}
	}

	record(
		SECTION,
		'3a-wallpaper-full-height',
		`Wallpaper fills full viewport across ${viewports.length} aspect ratios x ${targets.length} editions`,
		failures.length === 0,
		failures.length === 0
			? `All ${matrix.length}/${matrix.length} captures (800x600, 1024x768, 1280x720, 1280x900) fill full height with zero cutoff strips`
			: `Cutoff detected: ${failures.join('; ')}`,
		{ matrix },
	);
}

// ---------------------------------------------------------------------------
// SECTION 4: Full-Resolution 1:1 Text Artifacting & Icon Audit
// ---------------------------------------------------------------------------

function detectTextFringeArtifacts(img, x0, y0, w, h) {
	const x1 = Math.max(1, Math.floor(x0));
	const y1 = Math.max(1, Math.floor(y0));
	const x2 = Math.min(img.width - 2, Math.floor(x0 + w));
	const y2 = Math.min(img.height - 2, Math.floor(y0 + h));

	// Detect strong RGB chromatic fringe spikes (typical of broken subpixel alpha compositing)
	// and isolated 1px horizontal/vertical stray spikes next to neutral text.
	let chromaFringePx = 0;
	let straySpikePx = 0;
	for (let y = y1; y < y2; y++) {
		for (let x = x1; x < x2; x++) {
			const idx = (y * img.width + x) * 4;
			const r = img.rgba[idx];
			const g = img.rgba[idx + 1];
			const b = img.rgba[idx + 2];
			const maxC = Math.max(r, g, b);
			const minC = Math.min(r, g, b);
			const chroma = maxC - minC;

			// Check neighbors for neutral text background
			const lIdx = idx - 4;
			const rIdx = idx + 4;
			const lChroma = Math.max(img.rgba[lIdx], img.rgba[lIdx + 1], img.rgba[lIdx + 2]) - Math.min(img.rgba[lIdx], img.rgba[lIdx + 1], img.rgba[lIdx + 2]);
			const rChroma = Math.max(img.rgba[rIdx], img.rgba[rIdx + 1], img.rgba[rIdx + 2]) - Math.min(img.rgba[rIdx], img.rgba[rIdx + 1], img.rgba[rIdx + 2]);

			if (chroma > 110 && lChroma < 20 && rChroma < 20) {
				chromaFringePx++;
			}

			// Isolated 1px horizontal/vertical spike (pixel differs drastically from all 4 cardinal neighbors)
			const luma = 0.299 * r + 0.587 * g + 0.114 * b;
			const n1 = (y - 1) * img.width * 4 + x * 4;
			const n2 = (y + 1) * img.width * 4 + x * 4;
			const n3 = idx - 4;
			const n4 = idx + 4;
			const l1 = 0.299 * img.rgba[n1] + 0.587 * img.rgba[n1 + 1] + 0.114 * img.rgba[n1 + 2];
			const l2 = 0.299 * img.rgba[n2] + 0.587 * img.rgba[n2 + 1] + 0.114 * img.rgba[n2 + 2];
			const l3 = 0.299 * img.rgba[n3] + 0.587 * img.rgba[n3 + 1] + 0.114 * img.rgba[n3 + 2];
			const l4 = 0.299 * img.rgba[n4] + 0.587 * img.rgba[n4 + 1] + 0.114 * img.rgba[n4 + 2];
			const avgN = (l1 + l2 + l3 + l4) * 0.25;
			const maxNeighborSpread = Math.max(Math.abs(l1 - l2), Math.abs(l3 - l4));
			if (Math.abs(luma - avgN) > 95 && maxNeighborSpread < 12) {
				straySpikePx++;
			}
		}
	}
	return { chromaFringePx, straySpikePx };
}

function runSection4TextAndIcons(tmpDir) {
	const SECTION = '4. 1:1 Text Artifacting & Icon Audit';

	// 4a. 1:1 Unscaled Text Fringe Audit on Taskbar Clock & Start Menu
	try {
		const outPng = path.join(tmpDir, 'text-audit-tiny11-1280x720.png');
		// Open Start Menu by clicking centered Win11 Start button (around x=530..580; or press Win key via vibe-core.wasm)
		// Capture clean desktop first for taskbar clock + desktop icon labels
		const desktopImg = runVibeboxCapture('tiny11', 1280, 720, outPng);

		// Taskbar clock region (bottom-right of 1280x720, y=676..718, x=1160..1265)
		const clockFringe = detectTextFringeArtifacts(desktopImg, 1160, 676, 105, 42);
		// Desktop icon label region (first column labels, x=8..80, y=56..420)
		const labelFringe = detectTextFringeArtifacts(desktopImg, 8, 56, 72, 360);

		// Also inspect Start Menu 1:1 via vibe-core.wasm (pressing Win key 0x5B or clicking Start)
		const s = createWasmSession('win11', 1280, 720);
		// Click Start button or press Left Win key
		s.tapKey(0xe05b);
		s.tick(16);
		let st = s.getStatus();
		if (!st.startOpen) {
			// Click bottom-left/center Start button fallback
			s.mouse(556, 696, 1);
			s.tick(16);
			s.mouse(556, 696, 0);
			s.tick(16);
			st = s.getStatus();
		}
		const startFrame = s.renderCopy();
		const startFringe = detectTextFringeArtifacts(startFrame, 360, 140, 560, 480);
		s.destroy();

		const totalChroma = clockFringe.chromaFringePx + labelFringe.chromaFringePx + startFringe.chromaFringePx;
		const totalSpikes = clockFringe.straySpikePx + startFringe.straySpikePx;
		const passed = totalChroma <= 12 && totalSpikes <= 25;
		record(
			SECTION,
			'4a-1to1-text-fringe',
			'1:1 unscaled text free of stray horizontal/vertical fringe artifacts',
			passed,
			`chromaFringePx=${totalChroma} (clock=${clockFringe.chromaFringePx}, labels=${labelFringe.chromaFringePx}, start=${startFringe.chromaFringePx}), straySpikes=${totalSpikes}`,
			{ clockFringe, labelFringe, startFringe },
		);
	} catch (err) {
		record(SECTION, '4a-1to1-text-fringe', '1:1 unscaled text fringe audit', false, String(err));
	}

	// 4b. Task Manager & Start Menu Icon Sprite Integrity Audit
	try {
		const eras = ['win11', 'win10', 'win7', 'winxp'];
		const requiredIcons = ['taskmgr.png', 'explorer.png', 'calc.png', 'notepad.png', 'cmd.png', 'control-panel.png'];
		const iconIssues = [];
		let checkedIcons = 0;

		for (const era of eras) {
			for (const file of requiredIcons) {
				const abs = path.join(ICONS_ROOT, era, file);
				checkedIcons++;
				if (!fs.existsSync(abs)) {
					iconIssues.push(`${era}/${file}: missing`);
					continue;
				}
				const img = decodePng(abs);
				const st = rectStats(img, 0, 0, img.width, img.height);
				if (img.width < 16 || img.height < 16) {
					iconIssues.push(`${era}/${file}: tiny (${img.width}x${img.height})`);
				} else if (st.opaque < 32) {
					iconIssues.push(`${era}/${file}: nearly transparent (opaque=${st.opaque})`);
				} else if (st.distinctColors < 2 || st.lumaStddev < 4.0) {
					iconIssues.push(`${era}/${file}: flat placeholder block (colors=${st.distinctColors}, stddev=${st.lumaStddev})`);
				}
			}
		}

		// Also verify rendered taskbar icons in 1:1 tiny11 capture are non-flat sprites
		const tbPng = path.join(tmpDir, 'wp-tiny11-1280x720.png');
		let taskbarIconStats = null;
		if (fs.existsSync(tbPng)) {
			const img = decodePng(tbPng);
			// Center taskbar icon band on Win11 1280x720 (y=680..712, x=480..800)
			taskbarIconStats = rectStats(img, 480, 680, 320, 32);
			if (taskbarIconStats.distinctColors < 12 || taskbarIconStats.lumaStddev < 8.0) {
				iconIssues.push(
					`tiny11 rendered taskbar icon band looks blank/flat (colors=${taskbarIconStats.distinctColors}, stddev=${taskbarIconStats.lumaStddev})`,
				);
			}
		}

		record(
			SECTION,
			'4b-icon-sprites',
			`Task Manager & Start Menu icon sprites valid across ${eras.length} eras (${checkedIcons} sprites)`,
			iconIssues.length === 0,
			iconIssues.length === 0
				? `All ${checkedIcons}/${checkedIcons} icon sprites + rendered taskbar icons verified non-corrupt`
				: iconIssues.join('; '),
			{ checkedIcons, taskbarIconStats, issues: iconIssues },
		);
	} catch (err) {
		record(SECTION, '4b-icon-sprites', 'Task Manager & Start Menu icon sprites audit', false, String(err));
	}
}

// ---------------------------------------------------------------------------
// SECTION 5: Data Authenticity & Full Catalog Completeness Check
// ---------------------------------------------------------------------------

function collectRustFiles(dirOrFile) {
	if (!fs.existsSync(dirOrFile)) return [];
	const st = fs.statSync(dirOrFile);
	if (st.isFile()) return [dirOrFile];
	const out = [];
	for (const ent of fs.readdirSync(dirOrFile, { withFileTypes: true })) {
		const full = path.join(dirOrFile, ent.name);
		if (ent.isDirectory()) out.push(...collectRustFiles(full));
		else if (ent.name.endsWith('.rs')) out.push(full);
	}
	return out;
}

function runSection5DataAndCatalog() {
	const SECTION = '5. Data Authenticity & Catalog Completeness';

	// 5a. Assert real wallpaper-backed recent_wallpapers in display_personalization/state.rs
	//     (referencing real files in public/icons/windows-real/wallpapers/, no invented Clouds)
	//     AND zero invented placeholder recent image names across mspaint_win7, uwp_photos,
	//     native_win.rs, and native_win_engine.rs.
	try {
		const issues = [];
		const statePath = path.join(
			REPO_ROOT,
			'rust',
			'crates',
			'vibe-win',
			'src',
			'ported',
			'display_personalization',
			'state.rs',
		);
		const stateSrc = fs.readFileSync(statePath, 'utf8');
		const wallpapersDir = path.join(ICONS_ROOT, 'wallpapers');

		// Map WallpaperSpec ids to their authentic files in public/icons/windows-real/wallpapers/
		const realWallpaperFilesById = {
			win11_bloom: 'win11-img0.jpg',
			win10_hero: 'win10-img0.jpg',
			win81_lines: 'win81-img0.jpg',
			win7_harmony: 'win7-img0.jpg',
			bliss: 'winxp-bliss.jpg',
		};

		// Extract ordered WALLPAPERS ids from state.rs
		const wpBlockMatch = stateSrc.match(/pub const WALLPAPERS:\s*\[WallpaperSpec;\s*\d+\]\s*=\s*\[([\s\S]*?)\n\];/);
		const wallpaperIds = [];
		if (!wpBlockMatch) {
			issues.push('display_personalization/state.rs: WALLPAPERS table not found');
		} else {
			for (const m of wpBlockMatch[1].matchAll(/id:\s*"([^"]+)"/g)) {
				wallpaperIds.push(m[1]);
			}
		}

		// Extract FLUENT_RECENT_WALLPAPERS indices
		const recentConstMatch = stateSrc.match(/pub const FLUENT_RECENT_WALLPAPERS:\s*\[usize;\s*\d+\]\s*=\s*\[([^\]]+)\];/);
		const recentIndices = [];
		if (!recentConstMatch) {
			issues.push('display_personalization/state.rs: FLUENT_RECENT_WALLPAPERS not found');
		} else {
			for (const tok of recentConstMatch[1].split(',')) {
				const trimmed = tok.trim();
				if (trimmed.length > 0) {
					recentIndices.push(Number.parseInt(trimmed, 10));
				}
			}
		}

		if (!/pub recent_wallpapers:\s*Vec<usize>/.test(stateSrc)) {
			issues.push('display_personalization/state.rs: DisplayPersonalizationState.recent_wallpapers field missing');
		}

		const verifiedWallpapers = [];
		if (recentIndices.length === 0) {
			issues.push('display_personalization/state.rs: FLUENT_RECENT_WALLPAPERS is empty');
		} else {
			for (const idx of recentIndices) {
				const wpId = wallpaperIds[idx];
				if (!wpId) {
					issues.push(`FLUENT_RECENT_WALLPAPERS index ${idx} out of bounds (WALLPAPERS len=${wallpaperIds.length})`);
					continue;
				}
				if (wpId === 'clouds') {
					issues.push(`FLUENT_RECENT_WALLPAPERS includes invented/procedural Clouds (index ${idx})`);
					continue;
				}
				const file = realWallpaperFilesById[wpId];
				if (!file) {
					issues.push(`FLUENT_RECENT_WALLPAPERS index ${idx} ('${wpId}') is not mapped to a real wallpaper file`);
					continue;
				}
				const abs = path.join(wallpapersDir, file);
				if (!fs.existsSync(abs) || fs.statSync(abs).size === 0) {
					issues.push(`real wallpaper asset missing or empty: public/icons/windows-real/wallpapers/${file}`);
					continue;
				}
				verifiedWallpapers.push(`${wpId}->${file}`);
			}
		}

		// Scan mspaint_win7.rs, uwp_photos.rs, native_win.rs, native_win_engine.rs for invented placeholder image names
		const placeholderTargets = [
			path.join(REPO_ROOT, 'rust', 'crates', 'vibe-win', 'src', 'recomp', 'modern', 'mspaint_win7.rs'),
			path.join(REPO_ROOT, 'rust', 'crates', 'vibe-win', 'src', 'recomp', 'modern', 'uwp_photos.rs'),
			path.join(REPO_ROOT, 'rust', 'crates', 'vibe-wasm', 'src', 'native_win.rs'),
			path.join(REPO_ROOT, 'rust', 'crates', 'vibe-box', 'src', 'native_win_engine.rs'),
		];
		const inventedImageRe =
			/\b(Sample\.png|Diagram\.bmp|Vacation\.jpg|Beach\.jpg|Sunset\.jpg|Family\.jpg|Mountain\.jpg|Sketch\.png|Drawing\.bmp|Photo1\.jpg|Image1\.png)\b/i;
		const placeholderHits = [];
		for (const target of placeholderTargets) {
			for (const file of collectRustFiles(target)) {
				const lines = fs.readFileSync(file, 'utf8').split('\n');
				let inTests = false;
				for (let i = 0; i < lines.length; i++) {
					const trimmed = lines[i].trim();
					if (trimmed.startsWith('#[cfg(test)]')) {
						inTests = true;
					}
					if (inTests || trimmed.startsWith('//') || trimmed.startsWith('assert')) continue;
					if (inventedImageRe.test(lines[i])) {
						placeholderHits.push(`${path.relative(REPO_ROOT, file)}:${i + 1}: ${trimmed}`);
					}
				}
			}
		}
		if (placeholderHits.length > 0) {
			issues.push(`Found ${placeholderHits.length} invented placeholder image name(s): ${placeholderHits.join(' | ')}`);
		}

		record(
			SECTION,
			'5a-no-invented-recent-images',
			'Real recent_wallpapers & zero invented placeholder image names',
			issues.length === 0,
			issues.length === 0
				? `Verified ${verifiedWallpapers.length} real recent_wallpapers (${verifiedWallpapers.join(', ')}) and 0 invented placeholder images`
				: issues.join('; '),
			{ verifiedWallpapers, placeholderHits, issues },
		);
	} catch (err) {
		record(SECTION, '5a-no-invented-recent-images', 'Real recent_wallpapers & zero invented placeholder image names', false, String(err));
	}

	// 5b. Assert full Windows .exe catalog is exposed in Start Menu / Taskbar / Desktop in native_win.rs and native_win_engine.rs
	try {
		const nativeWinSrc = fs.readFileSync(path.join(REPO_ROOT, 'rust', 'crates', 'vibe-wasm', 'src', 'native_win.rs'), 'utf8');
		const nativeEngSrc = fs.readFileSync(path.join(REPO_ROOT, 'rust', 'crates', 'vibe-box', 'src', 'native_win_engine.rs'), 'utf8');

		const requiredCatalogExes = [
			{ id: 'devcpp', pattern: /devcpp|dev-cpp/i },
			{ id: 'notepad++', pattern: /notepadpp|notepad\+\+/i },
			{ id: 'audacity', pattern: /audacity/i },
			{ id: 'mspaint', pattern: /mspaint/i },
			{ id: 'calc', pattern: /calc\.exe|WasmAppKind::Calculator|NativeAppKind::Calculator/i },
			{ id: 'taskmgr', pattern: /taskmgr/i },
			{ id: 'explorer', pattern: /explorer\.exe/i },
			{ id: 'msedge', pattern: /msedge/i },
			{ id: 'control', pattern: /control\.exe/i },
			{ id: 'regedit', pattern: /regedit/i },
			{ id: 'eventvwr', pattern: /eventvwr/i },
			{ id: 'services', pattern: /services\.msc/i },
			{ id: 'diskmgmt', pattern: /diskmgmt/i },
			{ id: 'charmap', pattern: /charmap/i },
			{ id: 'cmd', pattern: /cmd\.exe/i },
			{ id: 'powershell', pattern: /powershell/i },
			{ id: 'wordpad', pattern: /wordpad/i },
			{ id: 'winmine', pattern: /winmine/i },
			{ id: 'freecell', pattern: /freecell/i },
		];

		const missingWasm = [];
		const missingEngine = [];
		for (const app of requiredCatalogExes) {
			if (!app.pattern.test(nativeWinSrc)) missingWasm.push(app.id);
			if (!app.pattern.test(nativeEngSrc)) missingEngine.push(app.id);
		}

		const passed = missingWasm.length === 0 && missingEngine.length === 0;
		record(
			SECTION,
			'5b-full-catalog-exposure',
			`Full Windows .exe catalog exposed in native_win.rs & native_win_engine.rs (${requiredCatalogExes.length} apps)`,
			passed,
			passed
				? `All ${requiredCatalogExes.length}/${requiredCatalogExes.length} catalog apps wired in both native_win.rs and native_win_engine.rs`
				: `missing in native_win.rs: [${missingWasm.join(', ')}]; missing in native_win_engine.rs: [${missingEngine.join(', ')}]`,
			{ missingWasm, missingEngine },
		);
	} catch (err) {
		record(SECTION, '5b-full-catalog-exposure', 'Full Windows .exe catalog exposure', false, String(err));
	}

	// 5c. Win11 Snap Layouts gating (Win+Z / Maximize hover) & Taskbar Jump Lists / Classic System Menu
	try {
		const issues = [];
		const evidence = { snapLayouts: {}, taskbarMenus: {} };

		// Part 1: Snap Layouts must open on Win11 via Win+Z and Maximize hover, and NEVER on Win10/WinXP.
		for (const ed of ['win11', 'win10', 'winxp']) {
			const s = createWasmSession(ed, 1280, 720);
			s.launch('notepad.exe');
			s.tick(16);
			const frameBefore = s.renderCopy();
			const st0 = s.getStatus();
			const win = st0.windows.find((w) => w.app === 'notepad');
			if (!win) {
				issues.push(`${ed}: notepad.exe did not open for Snap Layouts test`);
				s.destroy();
				continue;
			}

			// Trigger Win+Z (Left Win = 0xE05B, Z = 0x2C). On Win11, Win+Z closes any Start menu
			// opened on Win keydown and opens the Snap Layouts flyout (startOpen=false, popupRects=1).
			// On Win10/WinXP, Win+Z is unhandled so no non-Start Snap Layouts popup may appear.
			s.key(0xe05b, true);
			s.key(0x2c, true);
			s.key(0x2c, false);
			s.tick(16);
			const stWinZ = s.getStatus();
			const frameWinZ = s.renderCopy();
			const rawPopupCount = Array.isArray(stWinZ.popupRects) ? stWinZ.popupRects.length : 0;
			const winZPopupCount = Math.max(0, rawPopupCount - (stWinZ.startOpen ? 1 : 0));
			const winZPixelDiff = diffRegion(frameBefore, frameWinZ, 0, 0, 1280, 672, 6).changed;
			s.key(0xe05b, false);
			s.tick(16);

			// Dismiss with Escape (closes Snap Layouts on Win11 or Start menu on non-Win11)
			s.tapKey(0x01);
			s.tick(16);
			const stAfterEsc = s.getStatus();
			const escPopupCount = Array.isArray(stAfterEsc.popupRects) ? stAfterEsc.popupRects.length : 0;

			// Hover over Maximize caption button
			const maxBtnX = ed === 'winxp' ? win.x + win.width - 36 : win.x + win.width - 69;
			const maxBtnY = ed === 'winxp' ? win.y + 14 : win.y + 16;
			s.mouse(maxBtnX, maxBtnY, 0);
			s.tick(16);
			const stHover = s.getStatus();
			const hoverPopupCount = Array.isArray(stHover.popupRects) ? stHover.popupRects.length : 0;

			evidence.snapLayouts[ed] = {
				startOpenAfterWinZ: Boolean(stWinZ.startOpen),
				rawPopupCount,
				winZPopupCount,
				winZPixelDiff,
				escPopupCount,
				hoverPopupCount,
				maxBtnProbe: { x: maxBtnX, y: maxBtnY },
			};

			if (ed === 'win11') {
				if (stWinZ.startOpen || winZPopupCount === 0 || winZPixelDiff <= 50) {
					issues.push(
						`win11: Win+Z did not open Snap Layouts flyout (startOpen=${stWinZ.startOpen}, popups=${winZPopupCount}, diffPx=${winZPixelDiff})`,
					);
				}
				if (escPopupCount !== 0) {
					issues.push(`win11: Escape did not close Snap Layouts flyout (popups=${escPopupCount})`);
				}
				if (hoverPopupCount === 0) {
					issues.push(`win11: hovering Maximize button at (${maxBtnX},${maxBtnY}) did not open Snap Layouts flyout`);
				}
			} else {
				if (winZPopupCount > 0) {
					issues.push(`${ed}: Win+Z opened unexpected popup (Snap Layouts must be Win11-only; popups=${winZPopupCount})`);
				}
				if (hoverPopupCount > 0) {
					issues.push(`${ed}: Maximize hover opened unexpected popup (Snap Layouts must be Win11-only; popups=${hoverPopupCount})`);
				}
			}
			s.destroy();
		}

		// Part 2: Taskbar Jump Lists (Win11/Win10) and Classic System Menu (WinXP)
		const menuTargets = [
			{ ed: 'win11', kind: 'jump-list', probeX: 640, probeY: 696 },
			{ ed: 'win10', kind: 'jump-list', probeX: 390, probeY: 700 },
			{ ed: 'winxp', kind: 'system-menu', probeX: 250, probeY: 705 },
		];
		for (const t of menuTargets) {
			const s = createWasmSession(t.ed, 1280, 720);
			s.launch('notepad.exe');
			s.tick(16);
			const frameBeforeMenu = s.renderCopy();

			// Right-click taskbar button (or Alt+Space fallback check verified separately)
			s.mouse(t.probeX, t.probeY, 2);
			s.tick(16);
			s.mouse(t.probeX, t.probeY, 0);
			s.tick(16);
			const stMenu = s.getStatus();
			const frameMenu = s.renderCopy();
			const popupRects = Array.isArray(stMenu.popupRects) ? stMenu.popupRects : [];
			const menuDiffPx = diffRegion(frameBeforeMenu, frameMenu, 0, 0, 1280, 720, 6).changed;

			// Dismiss with Escape
			s.tapKey(0x01);
			s.tick(16);
			const stClosed = s.getStatus();

			evidence.taskbarMenus[t.ed] = {
				kind: t.kind,
				probe: { x: t.probeX, y: t.probeY },
				contextMenuOpen: Boolean(stMenu.contextMenuOpen),
				popupCount: popupRects.length,
				menuDiffPx,
				closedAfterEsc: !stClosed.contextMenuOpen,
			};

			if (!stMenu.contextMenuOpen || popupRects.length === 0 || menuDiffPx <= 50) {
				issues.push(
					`${t.ed}: taskbar right-click (${t.kind}) did not open menu (open=${stMenu.contextMenuOpen}, popups=${popupRects.length}, diffPx=${menuDiffPx})`,
				);
			}
			if (stClosed.contextMenuOpen) {
				issues.push(`${t.ed}: Escape did not dismiss taskbar ${t.kind}`);
			}
			s.destroy();
		}

		// Verify source-level gating in native_win.rs (edition_uses_jump_lists + supports_snap_layouts)
		const nativeWinSrc = fs.readFileSync(path.join(REPO_ROOT, 'rust', 'crates', 'vibe-wasm', 'src', 'native_win.rs'), 'utf8');
		const hasJumpListGate = /fn edition_uses_jump_lists\(edition:\s*WindowsEdition\)\s*->\s*bool/.test(nativeWinSrc);
		const hasSnapLayoutsGate = /supports_snap_layouts\(\)/.test(nativeWinSrc);
		const hasOpenSystemMenu = /fn open_system_menu\(/.test(nativeWinSrc);
		if (!hasJumpListGate || !hasSnapLayoutsGate || !hasOpenSystemMenu) {
			issues.push(
				`native_win.rs gating check failed (jumpListGate=${hasJumpListGate}, snapLayoutsGate=${hasSnapLayoutsGate}, openSystemMenu=${hasOpenSystemMenu})`,
			);
		}

		record(
			SECTION,
			'5c-win11-snap-layouts-and-jump-lists',
			'Win11-only Snap Layouts (Win+Z/hover) & Jump Lists / System Menu',
			issues.length === 0,
			issues.length === 0
				? 'Snap Layouts opened on win11 (Win+Z & Maximize hover) and stayed gated off on win10/winxp; Jump Lists (win11/win10) and Classic System Menu (winxp) opened and dismissed cleanly'
				: issues.join('; '),
			evidence,
		);
	} catch (err) {
		record(
			SECTION,
			'5c-win11-snap-layouts-and-jump-lists',
			'Win11-only Snap Layouts (Win+Z/hover) & Jump Lists / System Menu',
			false,
			String(err),
		);
	}
}

// ---------------------------------------------------------------------------
// Main Runner & Reporting
// ---------------------------------------------------------------------------

function padRight(str, len) {
	const s = String(str);
	return s.length >= len ? s.slice(0, len) : s + ' '.repeat(len - s.length);
}

function printTable(report) {
	const colId = 30;
	const colStatus = 8;
	const colName = 56;
	const sep = '+' + '-'.repeat(colId + 2) + '+' + '-'.repeat(colStatus + 2) + '+' + '-'.repeat(colName + 2) + '+';

	console.log('\nvibeOS Interactive & Parity Sweep Results');
	console.log(sep);
	console.log(`| ${padRight('Check ID', colId)} | ${padRight('Status', colStatus)} | ${padRight('Check', colName)} |`);
	console.log(sep);
	for (const c of report.checks) {
		console.log(`| ${padRight(c.id, colId)} | ${padRight(c.status, colStatus)} | ${padRight(c.name, colName)} |`);
	}
	console.log(sep);
	console.log(
		`Summary: ${report.summary.passed}/${report.summary.total} PASSED, ${report.summary.failed} FAILED (${report.summary.passRate}%)`,
	);
	console.log(`Report:  ${report.reportPath}\n`);

	const failed = report.checks.filter((c) => !c.passed);
	if (failed.length > 0) {
		console.log('Failure details:');
		for (const f of failed) {
			console.log(`  [FAIL] ${f.id}: ${f.details}`);
		}
		console.log('');
	}
}

async function main() {
	const opts = parseArgs(process.argv.slice(2));
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibeos-sweep-'));
	const startedAt = new Date().toISOString();
	const t0 = performance.now();

	try {
		runSection1Interactive();
		await runSection2Audio();
		runSection3Wallpaper(tmpDir);
		runSection4TextAndIcons(tmpDir);
		runSection5DataAndCatalog();
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}

	const durationMs = Math.round(performance.now() - t0);
	const passedCount = checks.filter((c) => c.passed).length;
	const failedCount = checks.length - passedCount;
	const report = {
		schemaVersion: 1,
		startedAt,
		durationMs,
		reportPath: opts.outPath,
		summary: {
			total: checks.length,
			passed: passedCount,
			failed: failedCount,
			passRate: checks.length > 0 ? Number(((passedCount / checks.length) * 100).toFixed(1)) : 0,
		},
		checks,
	};

	fs.writeFileSync(opts.outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');

	if (opts.jsonOnly) {
		console.log(JSON.stringify(report, null, 2));
	} else {
		printTable(report);
	}

	process.exit(failedCount === 0 ? 0 : 1);
}

main().catch((err) => {
	console.error('Fatal sweep error:', err);
	process.exit(2);
});
