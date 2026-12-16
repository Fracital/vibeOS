#!/usr/bin/env node
// Exhaustive 1st-party WASM EXE + 3rd-party Electron/VAB UI Call Probe.
// Pure Node.js ESM (zero external dependencies: node:fs, node:path, node:url, node:zlib, node:child_process).
//
// Boots public/vibedos-wasm/vibe-core.wasm with real PNG icons and assets across
// WinXP, Win7, Win8.1, Win10, and Win11, launches every 1st-party Windows EXE,
// exercises menu bar items, toolbar/ribbon/tab controls, sidebar items, client
// interactive areas, keyboard input, window move, and window resize, and verifies:
//   (a) zero WASM traps/panics,
//   (b) window remains visible with non-blank opaque client pixels,
//   (c) measurable pixel/state response per probed UI control (flagging dead controls),
//   (d) full inventory and integrity check of all 3rd-party Electron and VAB apps.
//
// Writes structured JSON report to /tmp/vibeos-live-audit/all-apps-ui-probe.json
// and prints a concise per-app summary table.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const WASM_PATH = path.join(REPO_ROOT, 'public', 'vibedos-wasm', 'vibe-core.wasm');
const ICONS_ROOT = path.join(REPO_ROOT, 'public', 'icons', 'windows-real');
const WALLPAPERS_ROOT = path.join(ICONS_ROOT, 'wallpapers');
const BUNDLES_INDEX_PATH = path.join(REPO_ROOT, 'public', 'app-bundles', 'index.json');
const OUT_DIR = '/tmp/vibeos-live-audit';
const OUT_JSON = path.join(OUT_DIR, 'all-apps-ui-probe.json');

const WIDTH = 1024;
const HEIGHT = 640;

const EDITIONS = [
	{ slug: 'winxp', label: 'WinXP', editionId: 6, titlebarH: 26, wallpaper: 'winxp-bliss.jpg' },
	{ slug: 'win7', label: 'Win7', editionId: 8, titlebarH: 28, wallpaper: 'win7-img0.jpg' },
	{ slug: 'win81', label: 'Win8.1', editionId: 10, titlebarH: 28, wallpaper: 'win81-img0.jpg' },
	{ slug: 'win10', label: 'Win10', editionId: 11, titlebarH: 30, wallpaper: 'win10-img0.jpg' },
	{ slug: 'win11', label: 'Win11', editionId: 12, titlebarH: 32, wallpaper: 'win11-img0.jpg' },
];

// All 28 first-party Windows EXEs/CPLs/MSCs to probe across WinXP, Win7, Win8.1, Win10, Win11.
const FIRST_PARTY_APPS = [
	{ id: 'explorer.exe', cmd: () => 'explorer.exe', hasMenu: true, hasToolbar: true, hasSidebar: true },
	{ id: 'notepad.exe', cmd: () => 'notepad.exe', hasMenu: true, hasToolbar: false, hasSidebar: false },
	{ id: 'calc.exe', cmd: () => 'calc.exe', hasMenu: true, hasToolbar: false, hasSidebar: false },
	{ id: 'mspaint.exe', cmd: () => 'mspaint.exe', hasMenu: true, hasToolbar: true, hasSidebar: true },
	{ id: 'taskmgr.exe', cmd: () => 'taskmgr.exe', hasMenu: true, hasToolbar: true, hasSidebar: false },
	{ id: 'cmd.exe', cmd: () => 'cmd.exe', hasMenu: false, hasToolbar: false, hasSidebar: false },
	{
		id: 'msedge.exe/iexplore.exe',
		cmd: (ed) => (ed === 'win10' || ed === 'win11' ? 'msedge.exe' : 'iexplore.exe'),
		hasMenu: false,
		hasToolbar: true,
		hasSidebar: false,
	},
	{ id: 'control.exe', cmd: () => 'control.exe', hasMenu: false, hasToolbar: true, hasSidebar: true },
	{ id: 'desk.cpl', cmd: () => 'desk.cpl', hasMenu: false, hasToolbar: true, hasSidebar: false, modalOkClosesOnEnter: true },
	{ id: 'wordpad.exe', cmd: () => 'wordpad.exe', hasMenu: true, hasToolbar: true, hasSidebar: false },
	{ id: 'regedit.exe', cmd: () => 'regedit.exe', hasMenu: true, hasToolbar: false, hasSidebar: true },
	{ id: 'winmine.exe', cmd: () => 'winmine.exe', hasMenu: true, hasToolbar: false, hasSidebar: false },
	{ id: 'sol.exe', cmd: () => 'sol.exe', hasMenu: true, hasToolbar: false, hasSidebar: false },
	{ id: 'charmap.exe', cmd: () => 'charmap.exe', hasMenu: false, hasToolbar: true, hasSidebar: false },
	{ id: 'sndvol32.exe', cmd: () => 'sndvol32.exe', hasMenu: true, hasToolbar: false, hasSidebar: false },
	{ id: 'msinfo32.exe', cmd: () => 'msinfo32.exe', hasMenu: true, hasToolbar: false, hasSidebar: true },
	{ id: 'winver.exe', cmd: () => 'winver.exe', hasMenu: false, hasToolbar: false, hasSidebar: false, modalOkClosesOnEnter: true },
	{ id: 'services.msc', cmd: () => 'services.msc', hasMenu: true, hasToolbar: true, hasSidebar: true },
	{ id: 'diskmgmt.msc', cmd: () => 'diskmgmt.msc', hasMenu: true, hasToolbar: true, hasSidebar: false },
	{ id: 'eventvwr.msc', cmd: () => 'eventvwr.msc', hasMenu: true, hasToolbar: true, hasSidebar: true },
	{ id: 'perfmon.exe', cmd: () => 'perfmon.exe', hasMenu: true, hasToolbar: true, hasSidebar: true },
	{ id: 'msconfig.exe', cmd: () => 'msconfig.exe', hasMenu: false, hasToolbar: true, hasSidebar: false },
	{ id: 'snippingtool.exe', cmd: () => 'snippingtool.exe', hasMenu: false, hasToolbar: true, hasSidebar: false },
	{ id: 'osk.exe', cmd: () => 'osk.exe', hasMenu: false, hasToolbar: false, hasSidebar: false },
	{ id: 'mplay32.exe', cmd: () => 'mplay32.exe', hasMenu: true, hasToolbar: true, hasSidebar: false },
	{ id: 'spider.exe', cmd: () => 'spider.exe', hasMenu: true, hasToolbar: false, hasSidebar: false },
	{ id: 'freecell.exe', cmd: () => 'freecell.exe', hasMenu: true, hasToolbar: false, hasSidebar: false },
	{ id: 'dxdiag.exe', cmd: () => 'dxdiag.exe', hasMenu: false, hasToolbar: true, hasSidebar: false },
];

// PS/2 set-1 scancodes for keyboard probing.
const SC = {
	ESC: 0x01,
	KEY_1: 0x02,
	KEY_2: 0x03,
	KEY_3: 0x04,
	KEY_5: 0x06,
	PLUS: 0x0d,
	BACKSPACE: 0x0e,
	TAB: 0x0f,
	KEY_A: 0x1e,
	KEY_D: 0x20,
	KEY_I: 0x17,
	KEY_R: 0x13,
	ENTER: 0x1c,
	SPACE: 0x39,
	DOWN: 0x50,
	RIGHT: 0x4d,
};

// ---------------------------------------------------------------------------
// Minimal Pure-JS PNG Decoder (for uploading real Windows PNG icons)
// ---------------------------------------------------------------------------

function paethPredictor(a, b, c) {
	const p = a + b - c;
	const pa = Math.abs(p - a);
	const pb = Math.abs(p - b);
	const pc = Math.abs(p - c);
	if (pa <= pb && pa <= pc) return a;
	if (pb <= pc) return b;
	return c;
}

function decodePng(buf) {
	if (buf.length < 33 || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) {
		return null;
	}
	let width = 0;
	let height = 0;
	let bitDepth = 8;
	let colorType = 6;
	const idatParts = [];
	let off = 8;
	while (off + 12 <= buf.length) {
		const len = buf.readUInt32BE(off);
		const type = buf.toString('ascii', off + 4, off + 8);
		const dataStart = off + 8;
		const dataEnd = dataStart + len;
		if (dataEnd + 4 > buf.length) break;
		if (type === 'IHDR') {
			width = buf.readUInt32BE(dataStart);
			height = buf.readUInt32BE(dataStart + 4);
			bitDepth = buf[dataStart + 8];
			colorType = buf[dataStart + 9];
		} else if (type === 'IDAT') {
			idatParts.push(buf.subarray(dataStart, dataEnd));
		} else if (type === 'IEND') {
			break;
		}
		off = dataEnd + 4;
	}
	if (!width || !height || bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
		return null;
	}
	const bpp = colorType === 6 ? 4 : 3;
	const raw = zlib.inflateSync(Buffer.concat(idatParts));
	const stride = width * bpp;
	const recon = new Uint8Array(height * stride);
	for (let y = 0; y < height; y++) {
		const f = raw[y * (stride + 1)];
		const srcRow = y * (stride + 1) + 1;
		const dstRow = y * stride;
		for (let x = 0; x < stride; x++) {
			const xVal = raw[srcRow + x];
			const a = x >= bpp ? recon[dstRow + x - bpp] : 0;
			const b = y > 0 ? recon[dstRow - stride + x] : 0;
			const c = y > 0 && x >= bpp ? recon[dstRow - stride + x - bpp] : 0;
			let val = xVal;
			if (f === 1) val = (xVal + a) & 0xff;
			else if (f === 2) val = (xVal + b) & 0xff;
			else if (f === 3) val = (xVal + ((a + b) >> 1)) & 0xff;
			else if (f === 4) val = (xVal + paethPredictor(a, b, c)) & 0xff;
			recon[dstRow + x] = val;
		}
	}
	const rgba = new Uint8Array(width * height * 4);
	if (bpp === 4) {
		rgba.set(recon);
	} else {
		for (let i = 0, j = 0; i < recon.length; i += 3, j += 4) {
			rgba[j] = recon[i];
			rgba[j + 1] = recon[i + 1];
			rgba[j + 2] = recon[i + 2];
			rgba[j + 3] = 255;
		}
	}
	return { width, height, rgba };
}

// ---------------------------------------------------------------------------
// WASM Session Wrapper
// ---------------------------------------------------------------------------

let cachedWasmModule = null;
const cachedIcons = new Map();

function loadSampleIcons() {
	if (cachedIcons.size > 0) return cachedIcons;
	const iconFiles = [
		[0, path.join(ICONS_ROOT, 'winxp', 'computer.png')],
		[1, path.join(ICONS_ROOT, 'winxp', 'folder.png')],
		[2, path.join(ICONS_ROOT, 'winxp', 'notepad.png')],
		[3, path.join(ICONS_ROOT, 'winxp', 'calc.png')],
	];
	for (const [id, fp] of iconFiles) {
		if (fs.existsSync(fp)) {
			try {
				const decoded = decodePng(fs.readFileSync(fp));
				if (decoded) cachedIcons.set(id, decoded);
			} catch {
				// Ignore optional icon decode issues.
			}
		}
	}
	return cachedIcons;
}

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
	if (typeof ex.vibe_native_win_set_clock === 'function') {
		ex.vibe_native_win_set_clock(handle, 2026, 12, 15, 12, 0);
	}

	// Upload real icons if available.
	if (typeof ex.vibe_native_win_set_icon_rgba === 'function') {
		for (const [iconId, img] of loadSampleIcons()) {
			const ptr = ex.vibe_alloc(img.rgba.length);
			if (ptr) {
				new Uint8Array(ex.memory.buffer, ptr, img.rgba.length).set(img.rgba);
				ex.vibe_native_win_set_icon_rgba(handle, iconId, ptr, img.width, img.height);
				if (typeof ex.vibe_free === 'function') ex.vibe_free(ptr, img.rgba.length);
			}
		}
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

	function launch(cmd) {
		const b = encoder.encode(cmd);
		const p = ex.vibe_alloc(b.length);
		new Uint8Array(ex.memory.buffer, p, b.length).set(b);
		const res = ex.vibe_native_win_launch(handle, p, b.length);
		if (typeof ex.vibe_free === 'function') ex.vibe_free(p, b.length);
		return res;
	}

	function mouse(x, y, buttons) {
		return ex.vibe_native_win_mouse(handle, Math.round(x), Math.round(y), buttons);
	}

	function click(x, y) {
		mouse(x, y, 0);
		mouse(x, y, 1);
		mouse(x, y, 0);
	}

	function drag(x0, y0, x1, y1) {
		mouse(x0, y0, 0);
		mouse(x0, y0, 1);
		mouse(Math.round((x0 + x1) / 2), Math.round((y0 + y1) / 2), 1);
		mouse(x1, y1, 1);
		mouse(x1, y1, 0);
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

	return { getStatus, renderCopy, launch, mouse, click, drag, tapKey, tick, destroy };
}

// ---------------------------------------------------------------------------
// Framebuffer Analysis Helpers
// ---------------------------------------------------------------------------

function diffRegionPixels(before, after, rect) {
	const x0 = Math.max(0, Math.floor(rect.x));
	const y0 = Math.max(0, Math.floor(rect.y));
	const x1 = Math.min(before.width, Math.ceil(rect.x + rect.w));
	const y1 = Math.min(before.height, Math.ceil(rect.y + rect.h));
	let changed = 0;
	for (let y = y0; y < y1; y++) {
		const row = y * before.width * 4;
		for (let x = x0; x < x1; x++) {
			const i = row + x * 4;
			if (
				before.rgba[i] !== after.rgba[i] ||
				before.rgba[i + 1] !== after.rgba[i + 1] ||
				before.rgba[i + 2] !== after.rgba[i + 2]
			) {
				changed++;
			}
		}
	}
	return changed;
}

function winRect(w) {
	return {
		x: Number(w.x ?? 0),
		y: Number(w.y ?? 0),
		w: Number(w.width ?? w.w ?? 0),
		h: Number(w.height ?? w.h ?? 0),
	};
}

function inspectClientRegion(frame, win, titlebarH) {
	const wr = winRect(win);
	const x0 = Math.max(0, Math.floor(wr.x + 4));
	const y0 = Math.max(0, Math.floor(wr.y + titlebarH + 4));
	const x1 = Math.min(frame.width, Math.ceil(wr.x + wr.w - 4));
	const y1 = Math.min(frame.height, Math.ceil(wr.y + wr.h - 4));
	if (x1 <= x0 || y1 <= y0) {
		return { opaque: false, nonBlank: false, uniqueColors: 0, sampled: 0 };
	}
	const colors = new Set();
	let sampled = 0;
	let opaqueCount = 0;
	const stepX = Math.max(1, Math.floor((x1 - x0) / 36));
	const stepY = Math.max(1, Math.floor((y1 - y0) / 28));
	for (let y = y0; y < y1; y += stepY) {
		const row = y * frame.width * 4;
		for (let x = x0; x < x1; x += stepX) {
			const i = row + x * 4;
			const r = frame.rgba[i];
			const g = frame.rgba[i + 1];
			const b = frame.rgba[i + 2];
			const a = frame.rgba[i + 3];
			sampled++;
			if (a === 255) opaqueCount++;
			colors.add(((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2));
		}
	}
	return {
		opaque: sampled > 0 && opaqueCount === sampled,
		nonBlank: colors.size >= 2,
		uniqueColors: colors.size,
		sampled,
	};
}

function findTopWindow(status, prevIds) {
	const wins = Array.isArray(status?.windows) ? status.windows : [];
	if (wins.length === 0) return null;
	// Prefer newly opened window not in prevIds.
	for (let i = wins.length - 1; i >= 0; i--) {
		const w = wins[i];
		if (!prevIds.has(w.id)) return w;
	}
	return wins[wins.length - 1];
}

function findWindowById(status, id) {
	const wins = Array.isArray(status?.windows) ? status.windows : [];
	return wins.find((w) => w.id === id) || null;
}

// ---------------------------------------------------------------------------
// Per-App Probe Runner
// ---------------------------------------------------------------------------

function probeAppInEdition(edition, appSpec) {
	const cmd = appSpec.cmd(edition.slug);
	const result = {
		edition: edition.slug,
		app: appSpec.id,
		cmd,
		launched: false,
		trapped: false,
		trapError: null,
		windowVisible: false,
		clientOpaque: false,
		clientNonBlank: false,
		uniqueColors: 0,
		probesTotal: 0,
		probesResponsive: 0,
		deadControls: [],
		details: [],
	};

	let session = null;
	try {
		session = createWasmSession(edition);
		session.tick(32);
		const beforeLaunchStatus = session.getStatus();
		const prevIds = new Set((beforeLaunchStatus.windows || []).map((w) => w.id));
		const beforeLaunchFrame = session.renderCopy();

		session.launch(cmd);
		session.tick(32);
		const afterLaunchStatus = session.getStatus();
		const afterLaunchFrame = session.renderCopy();

		const win = findTopWindow(afterLaunchStatus, prevIds);
		if (!win) {
			result.deadControls.push('launch:no_window_created');
			return result;
		}
		result.launched = true;
		const wr0 = winRect(win);
		result.windowVisible = !win.minimized && wr0.w > 20 && wr0.h > 20;

		const launchDiff = diffRegionPixels(beforeLaunchFrame, afterLaunchFrame, {
			x: 0,
			y: 0,
			w: WIDTH,
			h: HEIGHT,
		});
		const clientCheck = inspectClientRegion(afterLaunchFrame, win, edition.titlebarH);
		result.clientOpaque = clientCheck.opaque;
		result.clientNonBlank = clientCheck.nonBlank;
		result.uniqueColors = clientCheck.uniqueColors;
		result.details.push({
			step: 'launch',
			winId: win.id,
			title: win.title,
			resizable: Boolean(win.resizable),
			rect: wr0,
			pixelDiff: launchDiff,
			uniqueColors: clientCheck.uniqueColors,
		});

		const fullRect = { x: 0, y: 0, w: WIDTH, h: HEIGHT };

		const runProbe = (name, fn) => {
			result.probesTotal++;
			const stBefore = session.getStatus();
			const frBefore = session.renderCopy();
			fn(findWindowById(stBefore, win.id) || win);
			session.tick(16);
			const stAfter = session.getStatus();
			const frAfter = session.renderCopy();
			const wNow = findWindowById(stAfter, win.id);
			const diff = diffRegionPixels(frBefore, frAfter, fullRect);
			const statusChanged = JSON.stringify(stBefore) !== JSON.stringify(stAfter);
			const responsive = diff > 0 || statusChanged;
			if (responsive) {
				result.probesResponsive++;
			} else {
				result.deadControls.push(name);
			}
			if (wNow) {
				const cCheck = inspectClientRegion(frAfter, wNow, edition.titlebarH);
				if (!cCheck.opaque) result.clientOpaque = false;
				if (!cCheck.nonBlank) result.clientNonBlank = false;
			}
			result.details.push({ step: name, pixelDiff: diff, statusChanged, responsive });
		};

		// 1. Menu bar clicks (if applicable)
		if (appSpec.hasMenu) {
			runProbe('menu_bar_click_1', (w) => {
				const r = winRect(w);
				session.click(r.x + 24, r.y + edition.titlebarH + 10);
			});
			runProbe('menu_bar_escape', () => {
				session.tapKey(SC.ESC);
			});
			runProbe('menu_bar_click_2', (w) => {
				const r = winRect(w);
				session.click(r.x + 68, r.y + edition.titlebarH + 10);
			});
			session.tapKey(SC.ESC);
			session.tick(16);
		}

		// 2. Toolbar / ribbon / tab strip controls
		if (appSpec.hasToolbar) {
			runProbe('toolbar_or_tab_1', (w) => {
				const r = winRect(w);
				session.click(r.x + Math.min(95, Math.floor(r.w * 0.28)), r.y + edition.titlebarH + 34);
			});
			runProbe('toolbar_or_tab_2', (w) => {
				const r = winRect(w);
				session.click(r.x + Math.min(185, Math.floor(r.w * 0.55)), r.y + edition.titlebarH + 34);
			});
		}

		// 3. Sidebar / nav items
		if (appSpec.hasSidebar) {
			runProbe('sidebar_item_1', (w) => {
				const r = winRect(w);
				session.click(r.x + 42, r.y + edition.titlebarH + Math.min(90, Math.floor(r.h * 0.35)));
			});
			runProbe('sidebar_item_2', (w) => {
				const r = winRect(w);
				session.click(r.x + 42, r.y + edition.titlebarH + Math.min(130, Math.floor(r.h * 0.52)));
			});
		}

		// 4. Client interactive area clicks
		runProbe('client_click_center', (w) => {
			const r = winRect(w);
			session.click(r.x + Math.floor(r.w * 0.5), r.y + edition.titlebarH + Math.floor((r.h - edition.titlebarH) * 0.55));
		});
		runProbe('client_click_lower', (w) => {
			const r = winRect(w);
			session.click(r.x + Math.floor(r.w * 0.65), r.y + edition.titlebarH + Math.floor((r.h - edition.titlebarH) * 0.72));
		});

		// 5. Window move via title bar drag (before keyboard Enter so modal OK dialogs stay open)
		runProbe('window_move', (w) => {
			const r = winRect(w);
			const tx = r.x + Math.min(80, Math.floor(r.w * 0.35));
			const ty = r.y + Math.floor(edition.titlebarH / 2);
			session.drag(tx, ty, Math.min(WIDTH - 80, tx + 28), Math.min(HEIGHT - 80, ty + 18));
		});

		// 6. Window resize via bottom-right corner drag (only if window is resizable)
		if (win.resizable !== false) {
			runProbe('window_resize', (w) => {
				const r = winRect(w);
				const rx = r.x + r.w - 2;
				const ry = r.y + r.h - 2;
				session.drag(rx, ry, Math.min(WIDTH - 10, rx + 24), Math.min(HEIGHT - 56, ry + 18));
			});
		}

		// 7. Keyboard input (digits, letters, Enter, Tab, Arrow)
		runProbe('keyboard_input', () => {
			session.tapKey(SC.KEY_1);
			session.tapKey(SC.KEY_2);
			session.tapKey(SC.KEY_A);
			session.tapKey(SC.ENTER);
			session.tapKey(SC.TAB);
			session.tapKey(SC.DOWN);
		});

		// Verify window is still alive and visible at the end (unless modal OK dialog closed on Enter).
		const finalStatus = session.getStatus();
		const finalWin = findWindowById(finalStatus, win.id);
		const finalR = finalWin ? winRect(finalWin) : { w: 0, h: 0 };
		if (!finalWin) {
			if (!appSpec.modalOkClosesOnEnter) {
				result.windowVisible = false;
				result.deadControls.push('final:window_disappeared');
			}
		} else if (finalWin.minimized || finalR.w <= 20 || finalR.h <= 20) {
			result.windowVisible = false;
			result.deadControls.push('final:window_disappeared');
		}
	} catch (err) {
		result.trapped = true;
		result.trapError = String(err && err.message ? err.message : err);
	} finally {
		if (session) {
			try {
				session.destroy();
			} catch {
				// Ignore cleanup errors.
			}
		}
	}

	return result;
}

// ---------------------------------------------------------------------------
// 3rd-Party Electron & VAB App Inventory + Verification
// ---------------------------------------------------------------------------

function auditThirdPartyApps() {
	const results = [];

	const electronSpecs = [
		{
			id: 'vscode',
			launcher: 'src/electron/vscodeLauncher.ts',
			dir: 'public/electron-apps/vscode',
			requiredFiles: ['icon.png', 'LICENSE', 'SOURCE', 'app/boot.js', 'app/index.html', 'app/sw.js'],
			jsToCheck: ['public/electron-apps/vscode/app/boot.js', 'public/electron-apps/vscode/app/sw.js'],
		},
		{
			id: 'cursor',
			launcher: 'src/electron/cursorLauncher.ts',
			dir: 'public/electron-apps/cursor',
			requiredFiles: ['icon.png', 'LICENSE', 'SOURCE', 'bundle-manifest.json', 'desktop.asar.gz', 'app/sw.js'],
			jsToCheck: ['public/electron-apps/cursor/app/sw.js'],
		},
		{
			id: 'opencode',
			launcher: 'src/electron/opencodeLauncher.ts',
			dir: 'public/electron-apps/opencode',
			requiredFiles: ['icon.png', 'LICENSE', 'SOURCE', 'renderer.asar.gz', 'app/boot.html', 'app/sw.js'],
			jsToCheck: ['public/electron-apps/opencode/app/sw.js'],
		},
		{
			id: 'antigravity',
			launcher: 'src/electron/antigravityLauncher.ts',
			dir: 'public/electron-apps/antigravity',
			requiredFiles: ['icon.png', 'LICENSE', 'SOURCE', 'app.asar', 'jetski-web.zip', 'app/boot.js', 'app/sw.js'],
			jsToCheck: ['public/electron-apps/antigravity/app/boot.js', 'public/electron-apps/antigravity/app/sw.js'],
		},
		{
			id: 'claude',
			launcher: 'src/electron/claudeDesktopShim.ts',
			dir: 'public/electron-apps/claude',
			requiredFiles: ['icon.png', 'avatar.png', 'LICENSE', 'SOURCE', 'ion-manifest.json', 'app/boot.js', 'app/sw.js'],
			jsToCheck: ['public/electron-apps/claude/app/boot.js', 'public/electron-apps/claude/app/sw.js'],
		},
		{
			id: 'vesktop',
			launcher: 'src/electron/loader.ts',
			dir: 'public/electron-apps/vesktop',
			requiredFiles: ['icon.png', 'LICENSE', 'SOURCE', 'app.asar'],
			jsToCheck: [],
		},
	];

	for (const spec of electronSpecs) {
		const missing = [];
		const syntaxErrors = [];
		if (!fs.existsSync(path.join(REPO_ROOT, spec.launcher))) {
			missing.push(spec.launcher);
		}
		for (const rel of spec.requiredFiles) {
			const full = path.join(REPO_ROOT, spec.dir, rel);
			if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
				missing.push(`${spec.dir}/${rel}`);
			}
		}
		for (const jsRel of spec.jsToCheck) {
			const full = path.join(REPO_ROOT, jsRel);
			if (fs.existsSync(full)) {
				try {
					execFileSync(process.execPath, ['--check', full], { stdio: 'pipe' });
				} catch (e) {
					syntaxErrors.push(`${jsRel}: ${e.stderr ? e.stderr.toString().trim() : e.message}`);
				}
			}
		}
		results.push({
			id: spec.id,
			kind: 'electron',
			ok: missing.length === 0 && syntaxErrors.length === 0,
			missing,
			syntaxErrors,
		});
	}

	// Prism Launcher / Minecraft 1.12.2
	const prismFiles = ['src/dom/mcLauncher.ts', 'src/dom/javaRunner.ts'];
	const prismMissing = prismFiles.filter((f) => !fs.existsSync(path.join(REPO_ROOT, f)));
	results.push({
		id: 'prism-launcher',
		kind: 'mc-launcher',
		ok: prismMissing.length === 0,
		missing: prismMissing,
		syntaxErrors: [],
	});

	// VAB 3rd-party native/recomp app bundles
	let bundlesIndex = {};
	if (fs.existsSync(BUNDLES_INDEX_PATH)) {
		const parsed = JSON.parse(fs.readFileSync(BUNDLES_INDEX_PATH, 'utf8'));
		bundlesIndex = parsed.bundles || parsed;
	}
	const vabSpecs = [
		{ id: 'vapp-notepadpp', key: 'vapp-notepadpp@win2k' },
		{ id: 'vapp-dev-cpp', key: 'vapp-dev-cpp@win2k' },
		{ id: 'vapp-idafree', key: 'vapp-idafree@win2k' },
		{ id: 'audacity', key: 'vapp-audacity@win2k' },
	];
	for (const spec of vabSpecs) {
		const entry = bundlesIndex[spec.key];
		const missing = [];
		if (!entry) {
			missing.push(`index.json:${spec.key}`);
		} else if (entry.file) {
			const vabPath = path.join(REPO_ROOT, 'public', 'app-bundles', entry.file);
			if (!fs.existsSync(vabPath) || fs.statSync(vabPath).size === 0) {
				missing.push(`public/app-bundles/${entry.file}`);
			}
		}
		results.push({
			id: spec.id,
			kind: 'vab',
			bundleKey: spec.key,
			ok: missing.length === 0,
			missing,
			syntaxErrors: [],
		});
	}

	return results;
}

// ---------------------------------------------------------------------------
// Main Entrypoint
// ---------------------------------------------------------------------------

function main() {
	if (!fs.existsSync(WASM_PATH)) {
		console.error(`Missing WASM binary: ${WASM_PATH}`);
		process.exit(1);
	}

	const wallpaperAudit = EDITIONS.map((ed) => {
		const wpPath = path.join(WALLPAPERS_ROOT, ed.wallpaper);
		const exists = fs.existsSync(wpPath);
		const bytes = exists ? fs.statSync(wpPath).size : 0;
		return { edition: ed.slug, file: ed.wallpaper, exists, bytes };
	});

	const firstPartyResults = [];
	const t0 = Date.now();
	for (const edition of EDITIONS) {
		for (const appSpec of FIRST_PARTY_APPS) {
			firstPartyResults.push(probeAppInEdition(edition, appSpec));
		}
	}
	const elapsedMs = Date.now() - t0;

	const thirdPartyResults = auditThirdPartyApps();

	// Aggregate per-app summary across all 5 editions.
	const perAppSummary = FIRST_PARTY_APPS.map((appSpec) => {
		const rows = firstPartyResults.filter((r) => r.app === appSpec.id);
		const launchedCount = rows.filter((r) => r.launched).length;
		const trapCount = rows.filter((r) => r.trapped).length;
		const visibleCount = rows.filter((r) => r.windowVisible).length;
		const opaqueCount = rows.filter((r) => r.clientOpaque).length;
		const nonBlankCount = rows.filter((r) => r.clientNonBlank).length;
		const probesTotal = rows.reduce((s, r) => s + r.probesTotal, 0);
		const probesResponsive = rows.reduce((s, r) => s + r.probesResponsive, 0);
		const deadControls = [...new Set(rows.flatMap((r) => r.deadControls))];
		return {
			app: appSpec.id,
			editions: rows.length,
			launchedCount,
			trapCount,
			visibleCount,
			opaqueCount,
			nonBlankCount,
			probesResponsive,
			probesTotal,
			deadControls,
		};
	});

	const report = {
		generatedAt: new Date().toISOString(),
		wasmPath: path.relative(REPO_ROOT, WASM_PATH),
		elapsedMs,
		editions: EDITIONS.map((e) => e.slug),
		wallpapers: wallpaperAudit,
		totals: {
			firstPartyPairs: firstPartyResults.length,
			launched: firstPartyResults.filter((r) => r.launched).length,
			traps: firstPartyResults.filter((r) => r.trapped).length,
			visible: firstPartyResults.filter((r) => r.windowVisible).length,
			opaque: firstPartyResults.filter((r) => r.clientOpaque).length,
			nonBlank: firstPartyResults.filter((r) => r.clientNonBlank).length,
			probesTotal: firstPartyResults.reduce((s, r) => s + r.probesTotal, 0),
			probesResponsive: firstPartyResults.reduce((s, r) => s + r.probesResponsive, 0),
			thirdPartyTotal: thirdPartyResults.length,
			thirdPartyOk: thirdPartyResults.filter((r) => r.ok).length,
		},
		perAppSummary,
		thirdParty: thirdPartyResults,
		firstPartyDetails: firstPartyResults,
	};

	fs.mkdirSync(OUT_DIR, { recursive: true });
	fs.writeFileSync(OUT_JSON, JSON.stringify(report, null, 2));

	// Print crisp per-app table.
	console.log('=== 1st-Party Windows EXE UI Call Probe (WinXP / Win7 / Win8.1 / Win10 / Win11) ===');
	console.log(
		`${'APP'.padEnd(24)} ${'LAUNCH'.padEnd(7)} ${'VIS'.padEnd(5)} ${'OPQ'.padEnd(5)} ${'NONBLK'.padEnd(7)} ${'TRAPS'.padEnd(6)} ${'UI_RESP'.padEnd(10)} DEAD_CONTROLS`,
	);
	for (const row of perAppSummary) {
		const deadStr = row.deadControls.length === 0 ? 'none' : row.deadControls.slice(0, 4).join(', ');
		console.log(
			`${row.app.padEnd(24)} ${`${row.launchedCount}/${row.editions}`.padEnd(7)} ${`${row.visibleCount}/${row.editions}`.padEnd(5)} ${`${row.opaqueCount}/${row.editions}`.padEnd(5)} ${`${row.nonBlankCount}/${row.editions}`.padEnd(7)} ${String(row.trapCount).padEnd(6)} ${`${row.probesResponsive}/${row.probesTotal}`.padEnd(10)} ${deadStr}`,
		);
	}
	console.log('');
	console.log('=== 3rd-Party Electron / Prism / VAB App Inventory ===');
	for (const tp of thirdPartyResults) {
		const status = tp.ok ? 'PASS' : `FAIL (${[...tp.missing, ...tp.syntaxErrors].join('; ')})`;
		console.log(`  ${tp.id.padEnd(18)} [${tp.kind.padEnd(11)}] ${status}`);
	}
	console.log('');
	console.log(
		`Summary: ${report.totals.launched}/${report.totals.firstPartyPairs} launched, ${report.totals.traps} traps, ${report.totals.visible}/${report.totals.firstPartyPairs} visible, ${report.totals.nonBlank}/${report.totals.firstPartyPairs} non-blank, ${report.totals.probesResponsive}/${report.totals.probesTotal} responsive UI probes, ${report.totals.thirdPartyOk}/${report.totals.thirdPartyTotal} 3rd-party OK (${elapsedMs}ms).`,
	);
	console.log(`Report written to ${OUT_JSON}`);
}

main();
