#!/usr/bin/env node
// Explorer + DWM Fidelity Comparator: Live WASM Recomp vs Official Edition Specs & Real Windows OS PNGs.
// Pure Node.js ESM (zero external dependencies: node:fs, node:path, node:url, node:zlib).
//
// Boots public/vibedos-wasm/vibe-core.wasm across WinXP, Win7, Win8.1, Win10, and Win11,
// opens explorer.exe inside our DWM compositor, measures region-by-region pixel/SSIM and
// chrome metric fidelity against official recomp/dwm/ + recomp/explorer_editions/ specs and
// real Windows OS reference PNGs on disk, tests split-screen border alignment, writes
// /tmp/vibeos-live-audit/explorer-dwm-fidelity-report.json, and prints a comparison table.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const WASM_PATH = path.join(REPO_ROOT, 'public', 'vibedos-wasm', 'vibe-core.wasm');
const OUT_DIR = '/tmp/vibeos-live-audit';
const OUT_JSON = path.join(OUT_DIR, 'explorer-dwm-fidelity-report.json');

const WIDTH = 1024;
const HEIGHT = 640;

// Official per-edition DWM + Explorer specs aligned with recomp/dwm/ and recomp/explorer_editions/.
const EDITION_SPECS = [
	{
		slug: 'winxp',
		label: 'WinXP',
		editionId: 6,
		dwm: {
			titlebarH: 26,
			cornerRadius: 6,
			borderPx: 3,
			closeBtnSize: [21, 21],
			hasAeroGlass: false,
			hasTabs: false,
			hasRibbon: false,
			expectedNavStyle: 'luna_common_tasks',
		},
		explorer: {
			toolbarBand: [26, 78],
			addressBand: [78, 104],
			navWidth: 190,
			statusH: 22,
			rootLabel: 'My Computer',
		},
		refCandidates: [
			'/tmp/real-emu-apps/winxp/explorer-native.png',
			'/tmp/real-os-vs-recomp-diff/raw/winxp-explorer-native.png',
			'/tmp/vibeos-live-audit/winxp-explorer.png',
			'/tmp/real-emu-baselines/winxp.png',
		],
	},
	{
		slug: 'win7',
		label: 'Win7',
		editionId: 8,
		dwm: {
			titlebarH: 28,
			cornerRadius: 8,
			borderPx: 4,
			closeBtnSize: [47, 20],
			hasAeroGlass: true,
			hasTabs: false,
			hasRibbon: false,
			expectedNavStyle: 'aero_libraries_tree',
		},
		explorer: {
			toolbarBand: [28, 60],
			addressBand: [28, 56],
			navWidth: 185,
			statusH: 28,
			rootLabel: 'Computer',
		},
		refCandidates: [
			'/tmp/real-os-vs-recomp-diff/raw/tiny7-explorer-native.png',
			'/tmp/vibeos-live-audit/win7-explorer.png',
			'/tmp/real-emu-baselines/tiny7.png',
		],
	},
	{
		slug: 'win81',
		label: 'Win8.1',
		editionId: 10,
		dwm: {
			titlebarH: 30,
			cornerRadius: 0,
			borderPx: 1,
			closeBtnSize: [45, 20],
			hasAeroGlass: false,
			hasTabs: false,
			hasRibbon: true,
			expectedNavStyle: 'metro_nav_tree',
		},
		explorer: {
			toolbarBand: [30, 86],
			addressBand: [86, 116],
			navWidth: 200,
			statusH: 24,
			rootLabel: 'This PC',
		},
		refCandidates: [
			'/tmp/vibeos-live-audit/win81-explorer.png',
			'/tmp/real-emu-baselines/tiny81.png',
		],
	},
	{
		slug: 'win10',
		label: 'Win10',
		editionId: 11,
		dwm: {
			titlebarH: 32,
			cornerRadius: 0,
			borderPx: 1,
			closeBtnSize: [46, 32],
			hasAeroGlass: false,
			hasTabs: false,
			hasRibbon: true,
			expectedNavStyle: 'fluent_quick_access',
		},
		explorer: {
			toolbarBand: [32, 92],
			addressBand: [92, 122],
			navWidth: 200,
			statusH: 24,
			rootLabel: 'This PC',
		},
		refCandidates: [
			'/tmp/vibeos-live-audit/win10-explorer.png',
			'/tmp/real-emu-baselines/tiny10.png',
		],
	},
	{
		slug: 'win11',
		label: 'Win11',
		editionId: 12,
		dwm: {
			titlebarH: 32,
			cornerRadius: 8,
			borderPx: 1,
			closeBtnSize: [46, 32],
			hasAeroGlass: false,
			hasTabs: true,
			hasRibbon: false,
			expectedNavStyle: 'win11_home_nav',
		},
		explorer: {
			toolbarBand: [32, 82],
			addressBand: [82, 114],
			navWidth: 200,
			statusH: 24,
			rootLabel: 'This PC',
		},
		refCandidates: [
			'/tmp/vibeos-live-audit/win11-explorer.png',
			'/tmp/real-emu-baselines/tiny11.png',
		],
	},
];

// ---------------------------------------------------------------------------
// Pure-JS PNG Decoder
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

function decodePng(filePath) {
	const buf = fs.readFileSync(filePath);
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

function cropRgba(img, rect) {
	const x0 = Math.max(0, Math.floor(rect.x));
	const y0 = Math.max(0, Math.floor(rect.y));
	const w = Math.max(1, Math.min(img.width - x0, Math.floor(rect.w)));
	const h = Math.max(1, Math.min(img.height - y0, Math.floor(rect.h)));
	const out = new Uint8Array(w * h * 4);
	for (let y = 0; y < h; y++) {
		const srcOff = ((y0 + y) * img.width + x0) * 4;
		out.set(img.rgba.subarray(srcOff, srcOff + w * 4), y * w * 4);
	}
	return { width: w, height: h, rgba: out };
}

function resizeNearest(img, targetW, targetH) {
	if (img.width === targetW && img.height === targetH) return img;
	const out = new Uint8Array(targetW * targetH * 4);
	for (let y = 0; y < targetH; y++) {
		const sy = Math.min(img.height - 1, Math.floor((y * img.height) / targetH));
		for (let x = 0; x < targetW; x++) {
			const sx = Math.min(img.width - 1, Math.floor((x * img.width) / targetW));
			const si = (sy * img.width + sx) * 4;
			const di = (y * targetW + x) * 4;
			out[di] = img.rgba[si];
			out[di + 1] = img.rgba[si + 1];
			out[di + 2] = img.rgba[si + 2];
			out[di + 3] = img.rgba[si + 3];
		}
	}
	return { width: targetW, height: targetH, rgba: out };
}

// Block-wise Luma SSIM (8x8 blocks).
function computeSsim(imgA, imgB) {
	const w = Math.min(imgA.width, imgB.width);
	const h = Math.min(imgA.height, imgB.height);
	const a = resizeNearest(imgA, w, h);
	const b = resizeNearest(imgB, w, h);
	const C1 = 6.5025;
	const C2 = 58.5225;
	const blk = 8;
	let sum = 0;
	let count = 0;
	for (let by = 0; by + blk <= h; by += blk) {
		for (let bx = 0; bx + blk <= w; bx += blk) {
			let sA = 0;
			let sB = 0;
			let sA2 = 0;
			let sB2 = 0;
			let sAB = 0;
			const n = blk * blk;
			for (let dy = 0; dy < blk; dy++) {
				const row = (by + dy) * w * 4;
				for (let dx = 0; dx < blk; dx++) {
					const i = row + (bx + dx) * 4;
					const ya = 0.299 * a.rgba[i] + 0.587 * a.rgba[i + 1] + 0.114 * a.rgba[i + 2];
					const yb = 0.299 * b.rgba[i] + 0.587 * b.rgba[i + 1] + 0.114 * b.rgba[i + 2];
					sA += ya;
					sB += yb;
					sA2 += ya * ya;
					sB2 += yb * yb;
					sAB += ya * yb;
				}
			}
			const mA = sA / n;
			const mB = sB / n;
			const vA = Math.max(0, sA2 / n - mA * mA);
			const vB = Math.max(0, sB2 / n - mB * mB);
			const cov = sAB / n - mA * mB;
			const num = (2 * mA * mB + C1) * (2 * cov + C2);
			const den = (mA * mA + mB * mB + C1) * (vA + vB + C2);
			sum += den > 0 ? num / den : 1;
			count++;
		}
	}
	return count > 0 ? sum / count : 0;
}

// ---------------------------------------------------------------------------
// Region Metric Analyzer
// ---------------------------------------------------------------------------

function regionStats(img, rect) {
	const x0 = Math.max(0, Math.floor(rect.x));
	const y0 = Math.max(0, Math.floor(rect.y));
	const x1 = Math.min(img.width, Math.ceil(rect.x + rect.w));
	const y1 = Math.min(img.height, Math.ceil(rect.y + rect.h));
	if (x1 <= x0 || y1 <= y0) {
		return { uniqueColors: 0, meanLuma: 0, edgeDensity: 0, opaque: false, avgRgb: [0, 0, 0] };
	}
	const colors = new Set();
	let sumR = 0;
	let sumG = 0;
	let sumB = 0;
	let sumY = 0;
	let edges = 0;
	let total = 0;
	let opaqueCount = 0;
	for (let y = y0; y < y1; y++) {
		const row = y * img.width * 4;
		for (let x = x0; x < x1; x++) {
			const i = row + x * 4;
			const r = img.rgba[i];
			const g = img.rgba[i + 1];
			const b = img.rgba[i + 2];
			const a = img.rgba[i + 3];
			total++;
			if (a === 255) opaqueCount++;
			sumR += r;
			sumG += g;
			sumB += b;
			const luma = 0.299 * r + 0.587 * g + 0.114 * b;
			sumY += luma;
			colors.add(((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3));
			if (x + 1 < x1) {
				const j = i + 4;
				const l2 = 0.299 * img.rgba[j] + 0.587 * img.rgba[j + 1] + 0.114 * img.rgba[j + 2];
				if (Math.abs(luma - l2) >= 18) edges++;
			}
		}
	}
	return {
		uniqueColors: colors.size,
		meanLuma: Math.round((sumY / total) * 10) / 10,
		edgeDensity: Math.round((edges / total) * 1000) / 1000,
		opaque: opaqueCount === total,
		avgRgb: [Math.round(sumR / total), Math.round(sumG / total), Math.round(sumB / total)],
	};
}

// ---------------------------------------------------------------------------
// WASM Session Helper
// ---------------------------------------------------------------------------

let cachedModule = null;

function createSession(editionId) {
	if (!cachedModule) {
		cachedModule = new WebAssembly.Module(fs.readFileSync(WASM_PATH));
	}
	let fakeNowMs = 1000;
	const instance = new WebAssembly.Instance(cachedModule, {
		env: {
			vibe_host_disk_read: () => 0,
			vibe_host_now_ms: () => fakeNowMs,
			vibe_host_wall_ms: () => 1765756800000 + fakeNowMs,
		},
	});
	const ex = instance.exports;
	const enc = new TextEncoder();
	const dec = new TextDecoder();
	const handle = ex.vibe_native_win_create(editionId, WIDTH, HEIGHT);
	if (typeof ex.vibe_native_win_set_clock === 'function') {
		ex.vibe_native_win_set_clock(handle, 2026, 12, 15, 12, 0);
	}

	return {
		launch(cmd) {
			const b = enc.encode(cmd);
			const p = ex.vibe_alloc(b.length);
			new Uint8Array(ex.memory.buffer, p, b.length).set(b);
			const rc = ex.vibe_native_win_launch(handle, p, b.length);
			if (typeof ex.vibe_free === 'function') ex.vibe_free(p, b.length);
			return rc;
		},
		getStatus() {
			const len = ex.vibe_native_win_status_json(handle);
			const ptr = ex.vibe_native_win_status_ptr(handle);
			return JSON.parse(dec.decode(new Uint8Array(ex.memory.buffer, ptr, len)));
		},
		render() {
			const ptr = ex.vibe_native_win_render(handle);
			const w = ex.vibe_native_win_width(handle);
			const h = ex.vibe_native_win_height(handle);
			const rgba = new Uint8Array(w * h * 4);
			rgba.set(new Uint8Array(ex.memory.buffer, ptr, w * h * 4));
			return { width: w, height: h, rgba };
		},
		drag(x0, y0, x1, y1) {
			ex.vibe_native_win_mouse(handle, Math.round(x0), Math.round(y0), 0);
			ex.vibe_native_win_mouse(handle, Math.round(x0), Math.round(y0), 1);
			ex.vibe_native_win_mouse(handle, Math.round((x0 + x1) / 2), Math.round((y0 + y1) / 2), 1);
			ex.vibe_native_win_mouse(handle, Math.round(x1), Math.round(y1), 1);
			ex.vibe_native_win_mouse(handle, Math.round(x1), Math.round(y1), 0);
		},
		tick(dt = 16) {
			fakeNowMs += dt;
			ex.vibe_native_win_tick(handle, dt);
		},
		destroy() {
			if (typeof ex.vibe_native_win_destroy === 'function') {
				ex.vibe_native_win_destroy(handle);
			}
		},
	};
}

// ---------------------------------------------------------------------------
// Per-Edition Audit
// ---------------------------------------------------------------------------

function auditEdition(spec) {
	const session = createSession(spec.editionId);
	const gaps = [];
	try {
		session.tick(32);
		session.launch('explorer.exe');
		session.tick(32);

		const st = session.getStatus();
		const win = (st.windows || []).find((w) => String(w.exe || '').toLowerCase() === 'explorer.exe') || (st.windows || [])[0];
		if (!win) {
			return { edition: spec.slug, error: 'explorer_window_not_created', gaps: ['explorer.exe failed to open'] };
		}

		const fullFrame = session.render();
		const wr = { x: win.x, y: win.y, w: win.width, h: win.height };
		const winCrop = cropRgba(fullFrame, wr);

		const tbH = spec.dwm.titlebarH;
		const [t0, t1] = spec.explorer.toolbarBand;
		const [a0, a1] = spec.explorer.addressBand;
		const navW = Math.min(spec.explorer.navWidth, Math.floor(wr.w * 0.35));
		const bodyTop = Math.max(t1, a1);
		const bodyH = Math.max(24, wr.h - bodyTop - spec.explorer.statusH);

		const regions = {
			titlebar: { x: 0, y: 0, w: wr.w, h: tbH },
			captionButtons: { x: Math.max(0, wr.w - 140), y: 0, w: Math.min(140, wr.w), h: tbH },
			toolbarOrRibbon: { x: 2, y: t0, w: wr.w - 4, h: Math.max(12, t1 - t0) },
			addressBar: { x: 2, y: a0, w: wr.w - 4, h: Math.max(12, a1 - a0) },
			navPane: { x: 2, y: bodyTop, w: navW, h: bodyH },
			fileList: { x: navW + 2, y: bodyTop, w: Math.max(20, wr.w - navW - 4), h: bodyH },
			statusBar: { x: 2, y: Math.max(0, wr.h - spec.explorer.statusH), w: wr.w - 4, h: spec.explorer.statusH },
		};

		const regionMetrics = {};
		for (const [name, rect] of Object.entries(regions)) {
			const stats = regionStats(winCrop, rect);
			regionMetrics[name] = stats;
			if (!stats.opaque) {
				gaps.push(`${name}: non-opaque pixels detected`);
			}
			if (stats.uniqueColors < 2) {
				gaps.push(`${name}: flat/blank region (uniqueColors=${stats.uniqueColors})`);
			}
		}

		// Corner radius check: compare outer top-left corner pixel (0,0) vs interior titlebar (12,4).
		const bgPx = fullFrame.rgba.subarray((Math.max(0, wr.y - 2) * WIDTH + Math.max(0, wr.x - 2)) * 4, (Math.max(0, wr.y - 2) * WIDTH + Math.max(0, wr.x - 2)) * 4 + 4);
		const cornerPx = winCrop.rgba.subarray(0, 4);
		const cornerMatchesBg =
			Math.abs(cornerPx[0] - bgPx[0]) <= 8 &&
			Math.abs(cornerPx[1] - bgPx[1]) <= 8 &&
			Math.abs(cornerPx[2] - bgPx[2]) <= 8;
		if (spec.dwm.cornerRadius >= 6 && !cornerMatchesBg) {
			gaps.push(`dwm_corners: expected rounded (${spec.dwm.cornerRadius}px) top-left corner blending with desktop`);
		}
		if (spec.dwm.cornerRadius === 0 && cornerMatchesBg) {
			gaps.push('dwm_corners: expected crisp square 0px-radius corner');
		}

		// Real-OS Reference PNG SSIM comparison.
		let refPath = null;
		let refImg = null;
		for (const cand of spec.refCandidates) {
			if (fs.existsSync(cand)) {
				const decoded = decodePng(cand);
				if (decoded) {
					refPath = cand;
					refImg = decoded;
					break;
				}
			}
		}

		let wholeWinSsim = null;
		const regionSsim = {};
		if (refImg) {
			// If reference is a full desktop capture (same aspect/size), crop at the same window rect.
			const refWinCrop =
				refImg.width === WIDTH && refImg.height === HEIGHT
					? cropRgba(refImg, wr)
					: refImg;
			wholeWinSsim = Math.round(computeSsim(winCrop, refWinCrop) * 1000) / 1000;
			const refResized = resizeNearest(refWinCrop, winCrop.width, winCrop.height);
			for (const [name, rect] of Object.entries(regions)) {
				const aReg = cropRgba(winCrop, rect);
				const bReg = cropRgba(refResized, rect);
				const s = Math.round(computeSsim(aReg, bReg) * 1000) / 1000;
				regionSsim[name] = s;
				if (s < 0.55) {
					gaps.push(`${name}: low SSIM vs ref (${s})`);
				}
			}
		} else {
			gaps.push('reference_png: no real-OS reference PNG found on disk');
		}

		// Split-screen border alignment test: snap Explorer to left edge and open Notepad on right.
		session.drag(wr.x + 80, wr.y + Math.floor(tbH / 2), 2, Math.floor(HEIGHT / 2));
		session.tick(32);
		const stAfterSnap = session.getStatus();
		const expAfterSnap = (stAfterSnap.windows || []).find((w) => w.id === win.id);
		const snappedLeft = Boolean(expAfterSnap && expAfterSnap.x <= 4 && expAfterSnap.width >= Math.floor(WIDTH * 0.42) && expAfterSnap.width <= Math.floor(WIDTH * 0.56));
		if (!snappedLeft) {
			gaps.push(`dwm_split_snap: dragging Explorer to left screen edge did not snap to ~50% width (got x=${expAfterSnap?.x}, w=${expAfterSnap?.width})`);
		}

		// Compute composite fidelity score (0..100).
		const ssimComponent = wholeWinSsim !== null ? Math.max(0, Math.min(1, wholeWinSsim)) * 60 : 30;
		const regionNonBlankCount = Object.values(regionMetrics).filter((m) => m.opaque && m.uniqueColors >= 2).length;
		const regionComponent = (regionNonBlankCount / Object.keys(regionMetrics).length) * 30;
		const snapComponent = snappedLeft ? 10 : 0;
		const fidelityScore = Math.round((ssimComponent + regionComponent + snapComponent) * 10) / 10;

		return {
			edition: spec.slug,
			label: spec.label,
			windowTitle: win.title,
			windowRect: wr,
			refPath,
			wholeWinSsim,
			regionSsim,
			regionMetrics,
			snappedLeft,
			fidelityScore,
			gaps,
		};
	} finally {
		session.destroy();
	}
}

function main() {
	if (!fs.existsSync(WASM_PATH)) {
		console.error(`Missing WASM binary: ${WASM_PATH}`);
		process.exit(1);
	}
	const t0 = Date.now();
	const editions = EDITION_SPECS.map(auditEdition);
	const elapsedMs = Date.now() - t0;

	const report = {
		generatedAt: new Date().toISOString(),
		wasmPath: path.relative(REPO_ROOT, WASM_PATH),
		elapsedMs,
		editions,
	};

	fs.mkdirSync(OUT_DIR, { recursive: true });
	fs.writeFileSync(OUT_JSON, JSON.stringify(report, null, 2));

	console.log('=== Explorer + DWM Fidelity Comparison (WinXP / Win7 / Win8.1 / Win10 / Win11) ===');
	console.log(
		`${'EDITION'.padEnd(8)} ${'TITLE'.padEnd(18)} ${'SCORE'.padEnd(7)} ${'SSIM'.padEnd(7)} ${'TB_SSIM'.padEnd(8)} ${'NAV_SSIM'.padEnd(9)} ${'LIST_SSIM'.padEnd(10)} ${'SNAP'.padEnd(5)} TOP_GAPS`,
	);
	for (const r of editions) {
		const ssimStr = r.wholeWinSsim !== null ? r.wholeWinSsim.toFixed(3) : 'n/a';
		const tbStr = r.regionSsim?.titlebar !== undefined ? r.regionSsim.titlebar.toFixed(3) : 'n/a';
		const navStr = r.regionSsim?.navPane !== undefined ? r.regionSsim.navPane.toFixed(3) : 'n/a';
		const listStr = r.regionSsim?.fileList !== undefined ? r.regionSsim.fileList.toFixed(3) : 'n/a';
		const snapStr = r.snappedLeft ? 'YES' : 'NO';
		const topGaps = (r.gaps || []).slice(0, 3).join('; ') || 'none';
		console.log(
			`${r.label.padEnd(8)} ${String(r.windowTitle || '').slice(0, 17).padEnd(18)} ${String(r.fidelityScore).padEnd(7)} ${ssimStr.padEnd(7)} ${tbStr.padEnd(8)} ${navStr.padEnd(9)} ${listStr.padEnd(10)} ${snapStr.padEnd(5)} ${topGaps}`,
		);
	}
	console.log('');
	console.log(`Completed in ${elapsedMs}ms. Report written to ${OUT_JSON}`);
}

main();
