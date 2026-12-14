#!/usr/bin/env node
// Start Menu & Desktop Icon Font Parity Auditor
// Pure Node.js + zlib (zero external dependencies).
// Captures live `vibebox run --engine=native` frames across win2k, winxp, tiny7,
// tiny10, tiny11, compares desktop icon labels and Start Menu item labels against
// real emulated Windows baseline PNGs in /tmp/real-emu-baselines/ and canonical
// Windows typography specs, and writes /tmp/vibeos-tree-audit/font-parity-audit.json.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

const VIBEBOX_BIN = "/home/dev/.local/bin/vibebox";
const BASELINE_DIR = "/tmp/real-emu-baselines";
const OUT_DIR = "/tmp/vibeos-tree-audit";
const OUT_JSON = path.join(OUT_DIR, "font-parity-audit.json");
const FONTS_CACHE_DIR = path.join(os.homedir(), ".cache", "vibebox", "fonts");

// ---------------------------------------------------------------------------
// Minimal Pure-JS PNG Decoder (8-bit RGB, RGBA, Grayscale, Indexed)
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
	if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) {
		throw new Error(`Invalid PNG header: ${filePath}`);
	}
	let width = 0;
	let height = 0;
	let bitDepth = 8;
	let colorType = 6;
	let palette = null;
	const idatChunks = [];

	let off = 8;
	while (off + 8 <= buf.length) {
		const len = buf.readUInt32BE(off);
		const type = buf.toString("ascii", off + 4, off + 8);
		const dataStart = off + 8;
		const dataEnd = dataStart + len;
		if (dataEnd > buf.length) break;

		if (type === "IHDR") {
			width = buf.readUInt32BE(dataStart);
			height = buf.readUInt32BE(dataStart + 4);
			bitDepth = buf[dataStart + 8];
			colorType = buf[dataStart + 9];
		} else if (type === "PLTE") {
			palette = buf.subarray(dataStart, dataEnd);
		} else if (type === "IDAT") {
			idatChunks.push(buf.subarray(dataStart, dataEnd));
		} else if (type === "IEND") {
			break;
		}
		off = dataEnd + 4;
	}

	if (width <= 0 || height <= 0 || bitDepth !== 8) {
		throw new Error(`Unsupported PNG (${width}x${height} bpp=${bitDepth} ct=${colorType}): ${filePath}`);
	}

	const raw = zlib.inflateSync(Buffer.concat(idatChunks));
	const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
	const stride = width * bpp;
	const recon = Buffer.alloc(height * stride);

	for (let y = 0; y < height; y++) {
		const filter = raw[y * (stride + 1)];
		const srcRow = y * (stride + 1) + 1;
		const dstRow = y * stride;
		const prevRow = (y - 1) * stride;

		for (let i = 0; i < stride; i++) {
			const x = raw[srcRow + i];
			const a = i >= bpp ? recon[dstRow + i - bpp] : 0;
			const b = y > 0 ? recon[prevRow + i] : 0;
			const c = i >= bpp && y > 0 ? recon[prevRow + i - bpp] : 0;
			let val = x;
			if (filter === 1) val = (x + a) & 0xff;
			else if (filter === 2) val = (x + b) & 0xff;
			else if (filter === 3) val = (x + ((a + b) >> 1)) & 0xff;
			else if (filter === 4) val = (x + paethPredictor(a, b, c)) & 0xff;
			recon[dstRow + i] = val;
		}
	}

	const rgba = new Uint8Array(width * height * 4);
	if (colorType === 6) {
		rgba.set(recon);
	} else if (colorType === 2) {
		for (let i = 0, j = 0; i < recon.length; i += 3, j += 4) {
			rgba[j] = recon[i];
			rgba[j + 1] = recon[i + 1];
			rgba[j + 2] = recon[i + 2];
			rgba[j + 3] = 255;
		}
	} else if (colorType === 3 && palette) {
		for (let i = 0, j = 0; i < recon.length; i++, j += 4) {
			const idx = recon[i] * 3;
			rgba[j] = palette[idx] || 0;
			rgba[j + 1] = palette[idx + 1] || 0;
			rgba[j + 2] = palette[idx + 2] || 0;
			rgba[j + 3] = 255;
		}
	} else if (colorType === 0) {
		for (let i = 0, j = 0; i < recon.length; i++, j += 4) {
			const v = recon[i];
			rgba[j] = v;
			rgba[j + 1] = v;
			rgba[j + 2] = v;
			rgba[j + 3] = 255;
		}
	} else if (colorType === 4) {
		for (let i = 0, j = 0; i < recon.length; i += 2, j += 4) {
			const v = recon[i];
			rgba[j] = v;
			rgba[j + 1] = v;
			rgba[j + 2] = v;
			rgba[j + 3] = recon[i + 1];
		}
	}

	return { width, height, rgba };
}

function getPx(img, x, y) {
	const cx = Math.max(0, Math.min(img.width - 1, x | 0));
	const cy = Math.max(0, Math.min(img.height - 1, y | 0));
	const o = (cy * img.width + cx) * 4;
	return [img.rgba[o], img.rgba[o + 1], img.rgba[o + 2]];
}

function lum(r, g, b) {
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function rgbDist(a, b) {
	const dr = a[0] - b[0];
	const dg = a[1] - b[1];
	const db = a[2] - b[2];
	return Math.sqrt(dr * dr + dg * dg + db * db);
}

function median(arr) {
	if (!arr.length) return 0;
	const s = [...arr].sort((a, b) => a - b);
	const m = s.length >> 1;
	return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function percentile(arr, p) {
	if (!arr.length) return 0;
	const s = [...arr].sort((a, b) => a - b);
	const idx = Math.max(0, Math.min(s.length - 1, Math.floor((s.length - 1) * p)));
	return s[idx];
}

function round2(n) {
	return Math.round(n * 100) / 100;
}

// ---------------------------------------------------------------------------
// Canonical Windows Typography Specs & Native Engine Layout Metadata
// ---------------------------------------------------------------------------

const EDITION_SPECS = [
	{
		preset: "win2k",
		name: "Windows 2000",
		baselinePng: "win2k.png",
		canonical: {
			fontFamily: "MS Sans Serif 8pt (Classic 1-bit) / Tahoma 8pt",
			expectedFontFiles: ["micross.ttf", "tahoma.ttf"],
			sizePx: 11.0,
			capHeightPx: [7, 9],
			xHeightPx: [5, 6.5],
			pitchToCapRatio: [0.60, 0.85],
			aaMode: "1bit_aliased",
			cleartypeExpected: false,
			desktopShadow: { enabled: false, dx: 0, dy: 0, alpha: 0.0, maxRadiusPx: 0.0 },
			contrastGamma: 1.0,
		},
		nativeCurrent: {
			desktopFontPx: 11.0,
			startMenuFontPx: 11.0,
			gammaLut: 0.68,
			shadowDx: 0,
			shadowDy: 0,
			shadowAlpha: 0.0,
			shadowKernel: "none",
		},
		startClick: [28, 754],
		taskbarHeight: 28,
		desktopGrid: { padLeft: 12, padTop: 10, cellW: 76, cellH: 75, iconSz: 32, gap: 4, opaqueBg: true },
		startMenu: {
			// Classic Start Menu: x=2, w=208, h=238 (or 277) above taskbar (y=740)
			rect: { x: 2, y: 502, w: 208, h: 238 },
			// Rows are computed dynamically from Start Menu diff against desktop
			mode: "classic_list",
		},
	},
	{
		preset: "winxp",
		name: "Windows XP",
		baselinePng: "winxp.png",
		canonical: {
			fontFamily: "Tahoma 8pt",
			expectedFontFiles: ["tahoma.ttf", "tahomabd.ttf"],
			sizePx: 11.0,
			capHeightPx: [8, 9],
			xHeightPx: [5.5, 6.5],
			pitchToCapRatio: [0.60, 0.85],
			aaMode: "1bit_or_cleartype",
			cleartypeExpected: false,
			desktopShadow: { enabled: true, dx: 1, dy: 1, alpha: 0.55, maxRadiusPx: 1.6 },
			contrastGamma: 0.90,
		},
		nativeCurrent: {
			desktopFontPx: 11.0,
			startMenuFontPx: 11.0,
			gammaLut: 0.68,
			shadowDx: 0,
			shadowDy: 1,
			shadowAlpha: 0x48 / 255,
			shadowKernel: "Gaussian3x3",
		},
		startClick: [40, 754],
		taskbarHeight: 30,
		desktopGrid: { padLeft: 12, padTop: 10, cellW: 76, cellH: 86, iconSz: 32, gap: 4, opaqueBg: false },
		startMenu: {
			// Exact blue.ini: 380x440 at (0, 738-440=298)
			rect: { x: 0, y: 298, w: 380, h: 440 },
			mode: "xp_two_col",
			// Left pinned (2 rows: y+72, y+110, h=36) & MFU rows (y+156 + i*34, h=32)
			// Text x starts after 32px icon: menu.x + 44 .. menu.x + 184
			rows: [
				{ label: "Pinned_0", x0: 44, x1: 184, y0: 298 + 72, y1: 298 + 72 + 36, darkText: true },
				{ label: "Pinned_1", x0: 44, x1: 184, y0: 298 + 110, y1: 298 + 110 + 36, darkText: true },
				{ label: "MFU_0", x0: 44, x1: 184, y0: 298 + 156, y1: 298 + 156 + 32, darkText: true },
				{ label: "MFU_1", x0: 44, x1: 184, y0: 298 + 190, y1: 298 + 190 + 32, darkText: true },
				{ label: "MFU_2", x0: 44, x1: 184, y0: 298 + 224, y1: 298 + 224 + 32, darkText: true },
			],
		},
	},
	{
		preset: "tiny7",
		name: "Windows 7",
		baselinePng: "tiny7.png",
		canonical: {
			fontFamily: "Segoe UI 9pt ClearType",
			expectedFontFiles: ["segoeui.ttf", "segoeuib.ttf"],
			sizePx: 12.0,
			capHeightPx: [8, 10],
			xHeightPx: [6, 7],
			pitchToCapRatio: [0.60, 0.85],
			aaMode: "cleartype_rgb",
			cleartypeExpected: true,
			desktopShadow: { enabled: true, dx: 0, dy: 1, alpha: 0.65, maxRadiusPx: 2.0 },
			contrastGamma: 1.0,
		},
		nativeCurrent: {
			desktopFontPx: 12.0,
			startMenuFontPx: 11.5,
			gammaLut: 0.80,
			shadowDx: 0,
			shadowDy: 1,
			shadowAlpha: 0x48 / 255,
			shadowKernel: "Gaussian3x3",
		},
		startClick: [20, 748],
		taskbarHeight: 40,
		desktopGrid: { padLeft: 12, padTop: 10, cellW: 76, cellH: 86, iconSz: 32, gap: 4, opaqueBg: false },
		startMenu: {
			// Win7: w=406, h=444 at (0, 728-444=284)
			rect: { x: 0, y: 284, w: 406, h: 444 },
			mode: "win7_aero",
			// Left column items: start_item_rect = (12, 284+14+i*42, 224, 38), text starts ~x=54..232
			// Right column places: (248, 284+dy, 150, 24), text starts x=256..396 (white on glass)
			rows: [
				{ label: "Left_0", x0: 54, x1: 232, y0: 284 + 14, y1: 284 + 14 + 38, darkText: true },
				{ label: "Left_1", x0: 54, x1: 232, y0: 284 + 56, y1: 284 + 56 + 38, darkText: true },
				{ label: "Left_2", x0: 54, x1: 232, y0: 284 + 98, y1: 284 + 98 + 38, darkText: true },
				{ label: "Left_3", x0: 54, x1: 232, y0: 284 + 140, y1: 284 + 140 + 38, darkText: true },
				{ label: "Right_Documents", x0: 254, x1: 396, y0: 284 + 66, y1: 284 + 66 + 24, darkText: false },
				{ label: "Right_Computer", x0: 254, x1: 396, y0: 284 + 178, y1: 284 + 178 + 24, darkText: false },
			],
		},
	},
	{
		preset: "tiny10",
		name: "Windows 10",
		baselinePng: "tiny10.png",
		canonical: {
			fontFamily: "Segoe UI 9pt ClearType",
			expectedFontFiles: ["segoeui.ttf", "segoeuib.ttf"],
			sizePx: 12.0,
			capHeightPx: [8, 10],
			xHeightPx: [6, 7],
			pitchToCapRatio: [0.60, 0.85],
			aaMode: "cleartype_rgb",
			cleartypeExpected: true,
			desktopShadow: { enabled: true, dx: 0, dy: 1, alpha: 0.60, maxRadiusPx: 2.0 },
			contrastGamma: 1.0,
		},
		nativeCurrent: {
			desktopFontPx: 12.0,
			startMenuFontPx: 12.0,
			gammaLut: 0.80,
			shadowDx: 0,
			shadowDy: 1,
			shadowAlpha: 0x48 / 255,
			shadowKernel: "Gaussian3x3",
		},
		startClick: [20, 748],
		taskbarHeight: 40,
		desktopGrid: { padLeft: 12, padTop: 10, cellW: 76, cellH: 86, iconSz: 32, gap: 4, opaqueBg: false },
		startMenu: {
			// Win10: w=636, h=468 at (0, 728-468=260)
			// win10_alpha_layout: x=54, w=204, header C at y=276 (+22), rows at 298, 334, header F at 370 (+22), row at 392, header N at 428 (+22), row at 450, header P at 486 (+22), row at 508
			rect: { x: 0, y: 260, w: 636, h: 468 },
			mode: "win10_alpha",
			rows: [
				{ label: "AllApps_Calculator", x0: 94, x1: 252, y0: 298, y1: 332, darkText: false },
				{ label: "AllApps_CmdPrompt", x0: 94, x1: 252, y0: 334, y1: 368, darkText: false },
				{ label: "AllApps_FileExplorer", x0: 94, x1: 252, y0: 392, y1: 426, darkText: false },
				{ label: "AllApps_Notepad", x0: 94, x1: 252, y0: 450, y1: 484, darkText: false },
				{ label: "AllApps_Paint", x0: 94, x1: 252, y0: 508, y1: 542, darkText: false },
			],
		},
	},
	{
		preset: "tiny11",
		name: "Windows 11",
		baselinePng: "tiny11.png",
		canonical: {
			fontFamily: "Segoe UI Variable 9pt DirectWrite",
			expectedFontFiles: ["SegUIVar.ttf", "segoeui.ttf"],
			sizePx: 12.0,
			capHeightPx: [8, 10],
			xHeightPx: [6, 7],
			pitchToCapRatio: [0.60, 0.85],
			aaMode: "cleartype_rgb",
			cleartypeExpected: true,
			desktopShadow: { enabled: true, dx: 0, dy: 1, alpha: 0.55, maxRadiusPx: 2.0 },
			contrastGamma: 1.0,
		},
		nativeCurrent: {
			desktopFontPx: 12.0,
			startMenuFontPx: 10.5,
			gammaLut: 0.80,
			shadowDx: 0,
			shadowDy: 1,
			shadowAlpha: 0x98 / 255,
			shadowKernel: "Gaussian3x3",
		},
		// Centered Start button: group_w=408 -> x=308..348, y=724..764
		startClick: [328, 744],
		taskbarHeight: 48,
		desktopGrid: { padLeft: 12, padTop: 10, cellW: 76, cellH: 86, iconSz: 32, gap: 4, opaqueBg: false },
		startMenu: {
			// Win11: w=600, h=532, x=(1024-600)/2=212, y=720-532-10=178
			rect: { x: 212, y: 178, w: 600, h: 532 },
			mode: "win11_mica",
			// Pinned grid cell: cell_w=(600-56)/6=90, x=212+24+col*90, y=178+92+row*68, h=64, label at r.y+42..r.y+58
			// Recommended rows: rec_y=178+344=522, hw=(600-56)/2=272, r=(236, 522, 272, 42), title at r.y+6..r.y+21
			// Footer user: footer=(212, 178+532-52=658, 600, 52), text at x=276..600
			rows: [
				{ label: "Pinned_0", x0: 212 + 24, x1: 212 + 24 + 86, y0: 178 + 92 + 39, y1: 178 + 92 + 59, darkText: true },
				{ label: "Pinned_1", x0: 212 + 24 + 90, x1: 212 + 24 + 176, y0: 178 + 92 + 39, y1: 178 + 92 + 59, darkText: true },
				{ label: "Pinned_2", x0: 212 + 24 + 180, x1: 212 + 24 + 266, y0: 178 + 92 + 39, y1: 178 + 92 + 59, darkText: true },
				{ label: "Pinned_3", x0: 212 + 24 + 270, x1: 212 + 24 + 356, y0: 178 + 92 + 39, y1: 178 + 92 + 59, darkText: true },
				{ label: "Search_Pill", x0: 212 + 60, x1: 212 + 340, y0: 178 + 20, y1: 178 + 54, darkText: true },
				{ label: "Footer_User", x0: 212 + 64, x1: 212 + 240, y0: 178 + 480, y1: 178 + 532, darkText: true },
			],
		},
	},
];

// ---------------------------------------------------------------------------
// Capture Live Native Frames via vibebox
// ---------------------------------------------------------------------------

function runVibebox(args) {
	return new Promise((resolve, reject) => {
		const proc = spawn(VIBEBOX_BIN, args, { stdio: ["ignore", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		proc.stdout.on("data", (d) => (stdout += d.toString()));
		proc.stderr.on("data", (d) => (stderr += d.toString()));
		proc.on("error", reject);
		proc.on("close", (code) => {
			if (code !== 0) reject(new Error(`vibebox exited ${code}: ${stderr || stdout}`));
			else resolve({ stdout, stderr });
		});
	});
}

async function captureEdition(spec, tmpDir) {
	const deskPath = path.join(tmpDir, `${spec.preset}-desk.png`);
	const startPath = path.join(tmpDir, `${spec.preset}-start.png`);
	const t0 = Date.now();
	const [sx, sy] = spec.startClick;
	await runVibebox([
		"run",
		"--engine=native",
		spec.preset,
		"--frames",
		"2",
		"--png",
		deskPath,
		"--abs",
		`${sx},${sy},1`,
		"--frames",
		"1",
		"--abs",
		`${sx},${sy},0`,
		"--frames",
		"15",
		"--png",
		startPath,
	]);
	return { deskPath, startPath, elapsedMs: Date.now() - t0 };
}

// ---------------------------------------------------------------------------
// Typography Measurement Primitives
// ---------------------------------------------------------------------------

/**
 * Analyze a single text line inside a known box [x0, x1) x [y0, y1).
 * Works for both uniform-background Start Menu rows and textured-wallpaper
 * desktop icon labels.
 */
function analyzeTextCrop(img, box, opts = {}) {
	const x0 = Math.max(0, Math.floor(box.x0));
	const x1 = Math.min(img.width, Math.ceil(box.x1));
	const y0 = Math.max(0, Math.floor(box.y0));
	const y1 = Math.min(img.height, Math.ceil(box.y1));
	const w = x1 - x0;
	const h = y1 - y0;
	if (w < 8 || h < 6) return null;

	const darkText = Boolean(opts.darkText);
	const measureShadow = Boolean(opts.measureShadow);

	// 1. Estimate per-(lx, ly) background color (uniform median for menus, vertical linear interp for wallpapers)
	const bgR = new Float32Array(w * h);
	const bgG = new Float32Array(w * h);
	const bgB = new Float32Array(w * h);
	const bgL = new Float32Array(w * h);

	if (opts.uniformBg) {
		const rs = [];
		const gs = [];
		const bs = [];
		for (let x = x0; x < x1; x++) {
			const pTop = getPx(img, x, y0);
			const pBot = getPx(img, x, y1 - 1);
			rs.push(pTop[0], pBot[0]);
			gs.push(pTop[1], pBot[1]);
			bs.push(pTop[2], pBot[2]);
		}
		const mr = median(rs);
		const mg = median(gs);
		const mb = median(bs);
		const ml = lum(mr, mg, mb);
		bgR.fill(mr);
		bgG.fill(mg);
		bgB.fill(mb);
		bgL.fill(ml);
	} else {
		// Textured/gradient wallpaper: linearly interpolate between row just above (y0 - 2) and below (y1 + 1)
		const topRefY = Math.max(0, y0 - 2);
		const botRefY = Math.min(img.height - 1, y1 + 1);
		const spanY = Math.max(1, botRefY - topRefY);
		for (let lx = 0; lx < w; lx++) {
			const x = x0 + lx;
			const pT = getPx(img, x, topRefY);
			const pB = getPx(img, x, botRefY);
			for (let ly = 0; ly < h; ly++) {
				const t = Math.max(0, Math.min(1, (y0 + ly - topRefY) / spanY));
				const idx = ly * w + lx;
				const r = pT[0] + (pB[0] - pT[0]) * t;
				const g = pT[1] + (pB[1] - pT[1]) * t;
				const b = pT[2] + (pB[2] - pT[2]) * t;
				bgR[idx] = r;
				bgG[idx] = g;
				bgB[idx] = b;
				bgL[idx] = lum(r, g, b);
			}
		}
	}

	// 2. Estimate foreground text color from the strongest contrast pixels in the crop
	const fgCandidates = [];
	for (let ly = 0; ly < h; ly++) {
		const y = y0 + ly;
		for (let lx = 0; lx < w; lx++) {
			const idx = ly * w + lx;
			const p = getPx(img, x0 + lx, y);
			const pL = lum(p[0], p[1], p[2]);
			const dL = darkText ? bgL[idx] - pL : pL - bgL[idx];
			if (dL > 38) {
				fgCandidates.push({ dL, r: p[0], g: p[1], b: p[2], l: pL });
			}
		}
	}
	if (fgCandidates.length < 12) return null;

	fgCandidates.sort((a, b) => b.dL - a.dL);
	const topN = Math.max(6, Math.floor(fgCandidates.length * 0.18));
	const topSlice = fgCandidates.slice(0, topN);
	const fgR = median(topSlice.map((c) => c.r));
	const fgG = median(topSlice.map((c) => c.g));
	const fgB = median(topSlice.map((c) => c.b));
	const fgL = lum(fgR, fgG, fgB);

	// 3. Build foreground coverage map cov[ly * w + lx] in [0, 1]
	const cov = new Float32Array(w * h);
	const rowStrongCount = new Int32Array(h);
	let strongInkCount = 0;

	for (let ly = 0; ly < h; ly++) {
		const y = y0 + ly;
		for (let lx = 0; lx < w; lx++) {
			const idx = ly * w + lx;
			const p = getPx(img, x0 + lx, y);
			const pL = lum(p[0], p[1], p[2]);
			const denom = darkText ? bgL[idx] - fgL : fgL - bgL[idx];
			let c = 0;
			if (denom > 25) {
				const num = darkText ? bgL[idx] - pL : pL - bgL[idx];
				c = Math.max(0, Math.min(1, num / denom));
			}
			cov[idx] = c;
			if (c >= 0.42) {
				rowStrongCount[ly]++;
				strongInkCount++;
			}
		}
	}

	if (strongInkCount < 12) return null;

	// 4. Find primary single-line vertical ink span (in case a box has 2 lines, isolate the first line)
	const lineSpans = [];
	let inSpan = false;
	let spanStart = 0;
	for (let ly = 0; ly < h; ly++) {
		if (rowStrongCount[ly] >= 2) {
			if (!inSpan) {
				inSpan = true;
				spanStart = ly;
			}
		} else if (inSpan) {
			if (ly - spanStart >= 4) lineSpans.push([spanStart, ly - 1]);
			inSpan = false;
		}
	}
	if (inSpan && h - spanStart >= 4) lineSpans.push([spanStart, h - 1]);
	if (!lineSpans.length) return null;

	// Pick the primary (widest/densest) text line inside the crop
	lineSpans.sort((a, b) => {
		let sumA = 0;
		for (let y = a[0]; y <= a[1]; y++) sumA += rowStrongCount[y];
		let sumB = 0;
		for (let y = b[0]; y <= b[1]; y++) sumB += rowStrongCount[y];
		return sumB - sumA;
	});
	const [lineY0, lineY1] = lineSpans[0];

	// 5. Compute column-wise top/bottom ink bounds to extract cap height, x-height, baseline
	const colTops = [];
	const colBots = [];
	const colHeights = [];
	const colMaxCov = new Float32Array(w);
	let inkMinX = w;
	let inkMaxX = -1;

	for (let lx = 0; lx < w; lx++) {
		let top = -1;
		let bot = -1;
		let maxC = 0;
		for (let ly = lineY0; ly <= lineY1; ly++) {
			const c = cov[ly * w + lx];
			if (c > maxC) maxC = c;
			if (c >= 0.38) {
				if (top < 0) top = ly;
				bot = ly;
			}
		}
		colMaxCov[lx] = maxC;
		if (top >= 0) {
			colTops.push(top);
			colBots.push(bot);
			colHeights.push(bot - top + 1);
			if (lx < inkMinX) inkMinX = lx;
			if (lx > inkMaxX) inkMaxX = lx;
		}
	}

	if (colTops.length < 6) return null;

	// Baseline = mode of column bottoms (most glyphs rest on the baseline; descenders drop below)
	const botHist = new Map();
	for (const b of colBots) botHist.set(b, (botHist.get(b) || 0) + 1);
	let baselineLy = colBots[0];
	let bestBotCount = -1;
	for (const [b, cnt] of botHist.entries()) {
		if (cnt > bestBotCount) {
			bestBotCount = cnt;
			baselineLy = b;
		}
	}

	// Cap top = 8th percentile of column tops (captures capitals & ascenders without 1-px noise)
	const capTopLy = percentile(colTops, 0.08);
	const capHeightPx = Math.max(1, baselineLy - capTopLy + 1);
	const totalInkHeightPx = lineY1 - lineY0 + 1;

	// X-height = median height of columns sitting on the baseline whose height is 52%..84% of capHeight
	const xCols = [];
	for (let i = 0; i < colTops.length; i++) {
		if (Math.abs(colBots[i] - baselineLy) <= 1) {
			const ch = baselineLy - colTops[i] + 1;
			if (ch >= capHeightPx * 0.52 && ch <= capHeightPx * 0.85) {
				xCols.push(ch);
			}
		}
	}
	const xHeightPx = xCols.length >= 3 ? median(xCols) : round2(capHeightPx * 0.72);

	// 6. Horizontal glyph advance / kerning density
	// Use column vertical ink sum (colSumCov) with threshold 0.48 so gamma-boosted AA
	// tails between letters do not falsely merge adjacent glyphs, and also measure
	// inter-glyph bleed separately.
	const colSumCov = new Float32Array(w);
	for (let lx = inkMinX; lx <= inkMaxX; lx++) {
		let s = 0;
		for (let ly = lineY0; ly <= lineY1; ly++) {
			const c = cov[ly * w + lx];
			if (c >= 0.30) s += c;
		}
		colSumCov[lx] = s;
	}

	const runs = [];
	let inRun = false;
	let runStart = 0;
	for (let lx = inkMinX; lx <= inkMaxX; lx++) {
		// A column is glyph core if maxCov >= 0.50 (or >= 0.42 and not a local valley)
		const isValley =
			lx > inkMinX &&
			lx < inkMaxX &&
			colSumCov[lx] < colSumCov[lx - 1] * 0.52 &&
			colSumCov[lx] < colSumCov[lx + 1] * 0.52 &&
			colMaxCov[lx] < 0.72;
		const active = colMaxCov[lx] >= 0.46 && !isValley;
		if (active) {
			if (!inRun) {
				inRun = true;
				runStart = lx;
			}
		} else if (inRun) {
			runs.push({ x0: runStart, x1: lx - 1, w: lx - runStart, cx: (runStart + lx - 1) * 0.5 });
			inRun = false;
		}
	}
	if (inRun) {
		runs.push({ x0: runStart, x1: inkMaxX, w: inkMaxX - runStart + 1, cx: (runStart + inkMaxX) * 0.5 });
	}

	const pitches = [];
	let wordSpaceCols = 0;
	for (let i = 1; i < runs.length; i++) {
		const gap = runs[i].x0 - runs[i - 1].x1 - 1;
		if (gap >= 3) {
			wordSpaceCols += gap;
		} else {
			pitches.push(runs[i].cx - runs[i - 1].cx);
		}
	}
	const textSpanW = inkMaxX - inkMinX + 1;
	const nonSpaceW = Math.max(1, textSpanW - wordSpaceCols);
	const inkColsTotal = runs.reduce((acc, r) => acc + r.w, 0);
	const inkDutyCycle = inkColsTotal / nonSpaceW;
	const avgGlyphWidthPx = runs.length ? inkColsTotal / runs.length : 0;
	const avgAdvancePx = pitches.length ? pitches.reduce((a, b) => a + b, 0) / pitches.length : avgGlyphWidthPx + 1;
	const pitchToCapRatio = avgAdvancePx / Math.max(1, capHeightPx);

	// 7. Subpixel RGB ClearType asymmetry vs Grayscale vs 1-bit Aliased Binary
	let aaEdgeCount = 0;
	let binaryInkCount = 0;
	let subpixelAsymSum = 0;
	let subpixelSamples = 0;
	const padX0 = Math.max(0, inkMinX - 1);
	const padX1 = Math.min(w - 1, inkMaxX + 1);
	const padY0 = Math.max(0, lineY0 - 1);
	const padY1 = Math.min(h - 1, lineY1 + 1);

	for (let ly = padY0; ly <= padY1; ly++) {
		const y = y0 + ly;
		for (let lx = padX0; lx <= padX1; lx++) {
			const idx = ly * w + lx;
			const c = cov[idx];
			if (c < 0.08) continue;
			if (c > 0.90) {
				binaryInkCount++;
			} else {
				aaEdgeCount++;
				// Only measure RGB subpixel asymmetry on true foreground AA edge pixels
				// with sufficient contrast across all 3 channels (prevents wallpaper chroma noise).
				if (c >= 0.18 && c <= 0.85) {
					const p = getPx(img, x0 + lx, y);
					const dR = fgR - bgR[idx];
					const dG = fgG - bgG[idx];
					const dB = fgB - bgB[idx];
					if (Math.abs(dR) > 55 && Math.abs(dG) > 55 && Math.abs(dB) > 55) {
						const cR = Math.max(0, Math.min(1, (p[0] - bgR[idx]) / dR));
						const cG = Math.max(0, Math.min(1, (p[1] - bgG[idx]) / dG));
						const cB = Math.max(0, Math.min(1, (p[2] - bgB[idx]) / dB));
						const asym = Math.max(Math.abs(cR - cG), Math.abs(cG - cB), Math.abs(cR - cB));
						subpixelAsymSum += asym;
						subpixelSamples++;
					}
				}
			}
		}
	}

	const totalNonBg = binaryInkCount + aaEdgeCount;
	const intermediateAaRatio = totalNonBg > 0 ? aaEdgeCount / totalNonBg : 0;
	const subpixelRgbAsymmetry = subpixelSamples >= 6 ? subpixelAsymSum / subpixelSamples : 0;
	let aaMode = "grayscale_aa";
	if (intermediateAaRatio < 0.14) aaMode = "1bit_aliased";
	else if (subpixelSamples >= 6 && subpixelRgbAsymmetry >= 0.065) aaMode = "cleartype_rgb";

	// 8. Shadow halo radius & opacity (for white-on-wallpaper desktop icon labels)
	let shadowMetrics = null;
	if (measureShadow && !darkText) {
		const dist = new Uint8Array(w * h);
		dist.fill(99);
		for (let ly = 0; ly < h; ly++) {
			for (let lx = 0; lx < w; lx++) {
				if (cov[ly * w + lx] >= 0.50) dist[ly * w + lx] = 0;
			}
		}
		for (let r = 1; r <= 4; r++) {
			for (let ly = 0; ly < h; ly++) {
				for (let lx = 0; lx < w; lx++) {
					if (dist[ly * w + lx] !== 99) continue;
					let near = false;
					if (lx > 0 && dist[ly * w + lx - 1] === r - 1) near = true;
					else if (lx + 1 < w && dist[ly * w + lx + 1] === r - 1) near = true;
					else if (ly > 0 && dist[(ly - 1) * w + lx] === r - 1) near = true;
					else if (ly + 1 < h && dist[(ly + 1) * w + lx] === r - 1) near = true;
					if (near) dist[ly * w + lx] = r;
				}
			}
		}

		const byDist = [[], [], [], [], []];
		const belowRight = [];
		const aboveLeft = [];
		for (let ly = 0; ly < h; ly++) {
			const y = y0 + ly;
			for (let lx = 0; lx < w; lx++) {
				const idx = ly * w + lx;
				const d = dist[idx];
				if (d < 1 || d > 4) continue;
				const p = getPx(img, x0 + lx, y);
				const pL = lum(p[0], p[1], p[2]);
				const bL = bgL[idx];
				if (bL < 24) continue;
				const darken = Math.max(0, (bL - pL) / bL);
				byDist[d].push(darken);
				if (d === 1) {
					const hasFgAbove = ly > 0 && dist[(ly - 1) * w + lx] === 0;
					const hasFgLeft = lx > 0 && dist[ly * w + lx - 1] === 0;
					const hasFgBelow = ly + 1 < h && dist[(ly + 1) * w + lx] === 0;
					const hasFgRight = lx + 1 < w && dist[ly * w + lx + 1] === 0;
					if ((hasFgAbove || hasFgLeft) && !hasFgBelow && !hasFgRight) belowRight.push(darken);
					if ((hasFgBelow || hasFgRight) && !hasFgAbove && !hasFgLeft) aboveLeft.push(darken);
				}
			}
		}

		const p90d1 = percentile(byDist[1], 0.90);
		const p90d2 = percentile(byDist[2], 0.90);
		const p90d3 = percentile(byDist[3], 0.90);
		const p90d4 = percentile(byDist[4], 0.90);
		let radiusPx = 0;
		if (p90d1 >= 0.06) radiusPx = 1;
		if (p90d2 >= 0.06) radiusPx = 2;
		if (p90d3 >= 0.06) radiusPx = 3;
		if (p90d4 >= 0.06) radiusPx = 4;

		const brMean = belowRight.length ? belowRight.reduce((a, b) => a + b, 0) / belowRight.length : 0;
		const alMean = aboveLeft.length ? aboveLeft.reduce((a, b) => a + b, 0) / aboveLeft.length : 0;
		const dirBias = brMean - alMean;

		let diagnosis = "none";
		if (radiusPx === 0) diagnosis = "none";
		else if (radiusPx <= 1 && p90d1 >= 0.18 && dirBias > 0.04) diagnosis = "crisp_1px_drop_shadow";
		else if (radiusPx >= 3 || p90d2 >= 0.24) diagnosis = "muddy_heavy_halo";
		else diagnosis = "soft_gaussian_halo";

		shadowMetrics = {
			haloRadiusPx: radiusPx,
			alphaAt1px: round2(p90d1),
			alphaAt2px: round2(p90d2),
			alphaAt3px: round2(p90d3),
			belowRightMean: round2(brMean),
			aboveLeftMean: round2(alMean),
			directionBias: round2(dirBias),
			diagnosis,
		};
	}

	// 9. Exact vertical centering offset inside the row box
	const rowCenterY = (y0 + y1 - 1) * 0.5;
	const absCapTopY = y0 + capTopLy;
	const absBaselineY = y0 + baselineLy;
	const inkCenterY = (absCapTopY + absBaselineY) * 0.5;
	const verticalCenterOffsetPx = inkCenterY - rowCenterY;

	return {
		capHeightPx: round2(capHeightPx),
		xHeightPx: round2(xHeightPx),
		totalInkHeightPx,
		avgGlyphWidthPx: round2(avgGlyphWidthPx),
		avgAdvancePx: round2(avgAdvancePx),
		inkDutyCycle: round2(inkDutyCycle),
		pitchToCapRatio: round2(pitchToCapRatio),
		intermediateAaRatio: round2(intermediateAaRatio),
		subpixelRgbAsymmetry: round2(subpixelRgbAsymmetry),
		aaMode,
		shadow: shadowMetrics,
		verticalCenterOffsetPx: round2(verticalCenterOffsetPx),
		topPaddingPx: round2(absCapTopY - y0),
		bottomPaddingPx: round2(y1 - 1 - absBaselineY),
		rowHeightPx: h,
		inkSpanW: textSpanW,
		glyphRuns: runs.length,
	};
}

function aggregateMetrics(items) {
	const valid = items.filter(Boolean);
	if (!valid.length) return null;
	const avg = (fn) => round2(valid.reduce((s, x) => s + fn(x), 0) / valid.length);
	const avgIntAa = avg((x) => x.intermediateAaRatio);
	const avgAsym = avg((x) => x.subpixelRgbAsymmetry);
	let dominantAaMode = "grayscale_aa";
	if (avgIntAa < 0.14) dominantAaMode = "1bit_aliased";
	else if (avgAsym >= 0.075) dominantAaMode = "cleartype_rgb";

	const shadows = valid.map((v) => v.shadow).filter(Boolean);
	let shadowAgg = null;
	if (shadows.length) {
		const diagCounts = {};
		for (const s of shadows) diagCounts[s.diagnosis] = (diagCounts[s.diagnosis] || 0) + 1;
		shadowAgg = {
			haloRadiusPx: round2(shadows.reduce((a, s) => a + s.haloRadiusPx, 0) / shadows.length),
			alphaAt1px: round2(shadows.reduce((a, s) => a + s.alphaAt1px, 0) / shadows.length),
			alphaAt2px: round2(shadows.reduce((a, s) => a + s.alphaAt2px, 0) / shadows.length),
			alphaAt3px: round2(shadows.reduce((a, s) => a + s.alphaAt3px, 0) / shadows.length),
			directionBias: round2(shadows.reduce((a, s) => a + s.directionBias, 0) / shadows.length),
			diagnosis: Object.entries(diagCounts).sort((a, b) => b[1] - a[1])[0][0],
		};
	}

	const p2c = avg((x) => x.pitchToCapRatio);
	const duty = avg((x) => x.inkDutyCycle);
	let spacingDiagnosis = "optimal";
	if (duty > 0.86 || p2c < 0.56) spacingDiagnosis = "cramped";
	else if (duty < 0.52 && p2c > 0.95) spacingDiagnosis = "wide";

	return {
		samplesAnalyzed: valid.length,
		capHeightPx: avg((x) => x.capHeightPx),
		xHeightPx: avg((x) => x.xHeightPx),
		totalInkHeightPx: avg((x) => x.totalInkHeightPx),
		avgGlyphWidthPx: avg((x) => x.avgGlyphWidthPx),
		avgAdvancePx: avg((x) => x.avgAdvancePx),
		inkDutyCycle: duty,
		pitchToCapRatio: p2c,
		spacingDiagnosis,
		intermediateAaRatio: avgIntAa,
		subpixelRgbAsymmetry: avgAsym,
		aaMode: dominantAaMode,
		shadow: shadowAgg,
		verticalCenterOffsetPx: avg((x) => x.verticalCenterOffsetPx),
		topPaddingPx: avg((x) => x.topPaddingPx),
		bottomPaddingPx: avg((x) => x.bottomPaddingPx),
	};
}

// ---------------------------------------------------------------------------
// Dynamic Row Discovery for Classic (Win2k) & Win10 Start Menus
// ---------------------------------------------------------------------------

function discoverStartMenuRows(deskImg, startImg, spec) {
	const m = spec.startMenu.rect;
	// Verify Start Menu opened by counting changed pixels inside menu rect
	let diffPx = 0;
	for (let y = m.y; y < m.y + m.h; y += 2) {
		for (let x = m.x; x < m.x + m.w; x += 2) {
			if (rgbDist(getPx(deskImg, x, y), getPx(startImg, x, y)) > 20) diffPx++;
		}
	}

	if (spec.startMenu.rows) {
		return { opened: diffPx > 200, diffPx, rows: spec.startMenu.rows };
	}

	const rows = [];
	if (spec.startMenu.mode === "classic_list") {
		// Win2k Classic Start Menu: 24px blue banner on left, items at x=54..190,
		// gray #D4D0C8 background, black text. Scan vertical bands for text lines.
		const x0 = m.x + 56;
		const x1 = m.x + m.w - 22;
		const rowDarkCounts = [];
		for (let y = m.y + 8; y < m.y + m.h - 8; y++) {
			let dark = 0;
			for (let x = x0; x < x1; x++) {
				const p = getPx(startImg, x, y);
				if (lum(p[0], p[1], p[2]) < 110) dark++;
			}
			rowDarkCounts.push({ y, dark });
		}
		// Group contiguous dark bands into rows and infer 32px item cell height
		let inBand = false;
		let b0 = 0;
		for (let i = 0; i < rowDarkCounts.length; i++) {
			const { y, dark } = rowDarkCounts[i];
			if (dark >= 4) {
				if (!inBand) {
					inBand = true;
					b0 = y;
				}
			} else if (inBand) {
				if (y - b0 >= 5 && y - b0 <= 16) {
					const cy = Math.round((b0 + y - 1) / 2);
					rows.push({
						label: `Classic_${rows.length}`,
						x0,
						x1,
						y0: cy - 12,
						y1: cy + 12,
						darkText: true,
					});
				}
				inBand = false;
			}
		}
	} else if (spec.startMenu.mode === "win10_alpha") {
		// Win10 All Apps list: dark panel (#1C2028), blue 26x26 icon plates at x=60..86,
		// white labels at x=94..250. Locate icon plates vertically to get exact 34px row bounds!
		const plateX = m.x + 68;
		let inPlate = false;
		let p0 = 0;
		for (let y = m.y + 10; y < m.y + m.h - 10; y++) {
			const p = getPx(startImg, plateX, y);
			// #0078D7 plate: strong blue channel, low red
			const isBluePlate = p[2] > 160 && p[1] > 90 && p[0] < 60;
			if (isBluePlate) {
				if (!inPlate) {
					inPlate = true;
					p0 = y;
				}
			} else if (inPlate) {
				if (y - p0 >= 20 && y - p0 <= 30) {
					// Plate is at r.y + 4, height 26 -> row is [p0 - 4, p0 - 4 + 34]
					const ry0 = p0 - 4;
					rows.push({
						label: `AllApps_${rows.length}`,
						x0: m.x + 94,
						x1: m.x + 252,
						y0: ry0,
						y1: ry0 + 34,
						darkText: false,
					});
				}
				inPlate = false;
			}
		}
	}

	return { opened: diffPx > 200, diffPx, rows: rows.slice(0, 6) };
}

// ---------------------------------------------------------------------------
// Desktop Icon Label Extraction (Live Native + Real Emulated Baselines)
// ---------------------------------------------------------------------------

function extractNativeDesktopIconBoxes(spec) {
	const g = spec.desktopGrid;
	const boxes = [];
	// First 4 desktop icons down column 0
	for (let i = 0; i < 4; i++) {
		const cellX = g.padLeft;
		const cellY = g.padTop + i * g.cellH;
		// Label sits below glyph: glyph top is cellY + 4, height iconSz, gap 4
		const labelY0 = cellY + 4 + g.iconSz + g.gap;
		// First line of label is ~14px tall; pad 2px above and below for shadow & bg sampling
		boxes.push({
			label: `Icon_${i}`,
			x0: cellX + 2,
			x1: cellX + g.cellW - 2,
			y0: labelY0 - 1,
			y1: labelY0 + 15,
		});
	}
	return boxes;
}

function discoverRealBaselineDesktopIconBoxes(img, spec) {
	// Scan left column (x = 4..86, y = 40..height-50) for bright white text rows
	// belonging to desktop icon labels (skipping solid icon graphics).
	const maxY = Math.min(img.height - 48, 460);
	const x0 = 4;
	const x1 = Math.min(img.width - 4, 86);
	const whiteRowCounts = new Int32Array(maxY);

	for (let y = 36; y < maxY; y++) {
		let cnt = 0;
		for (let x = x0; x < x1; x++) {
			const p = getPx(img, x, y);
			const l = lum(p[0], p[1], p[2]);
			const sat = Math.max(p[0], p[1], p[2]) - Math.min(p[0], p[1], p[2]);
			if (l > 205 && sat < 45) cnt++;
		}
		whiteRowCounts[y] = cnt;
	}

	// Group contiguous bright bands of height 6..13px (typical 1-line icon label)
	const bands = [];
	let inBand = false;
	let b0 = 0;
	for (let y = 36; y < maxY; y++) {
		if (whiteRowCounts[y] >= 4 && whiteRowCounts[y] <= 55) {
			if (!inBand) {
				inBand = true;
				b0 = y;
			}
		} else if (inBand) {
			const bh = y - b0;
			if (bh >= 6 && bh <= 14) {
				bands.push({ y0: Math.max(0, b0 - 2), y1: Math.min(img.height, y + 2) });
			}
			inBand = false;
		}
	}

	// Keep bands separated by at least 20px (or first line of each icon cell)
	const boxes = [];
	let lastY = -100;
	for (const b of bands) {
		if (b.y0 - lastY >= 24) {
			boxes.push({ label: `BaselineIcon_${boxes.length}`, x0, x1, y0: b.y0, y1: b.y1 });
			lastY = b.y0;
		}
		if (boxes.length >= 4) break;
	}
	return boxes;
}

// ---------------------------------------------------------------------------
// Root Cause & Tuning Recommendation Engine
// ---------------------------------------------------------------------------

function buildTuningAndFindings(spec, nativeDesktop, nativeStart, baselineDesktop, availableFonts) {
	const findings = [];
	const c = spec.canonical;
	const cur = spec.nativeCurrent;

	// Check font file availability
	const missingFonts = c.expectedFontFiles.filter((f) => !availableFonts.has(f));
	if (missingFonts.length > 0) {
		findings.push({
			severity: "medium",
			area: "font_face",
			detail: `Expected font file(s) missing from ~/.cache/vibebox/fonts: ${missingFonts.join(", ")}`,
		});
	}

	// Check AA / ClearType / 1-bit parity
	let recAaMode = c.aaMode;
	let recContrastGamma = c.contrastGamma;
	if (spec.preset === "win2k") {
		if (nativeDesktop && nativeDesktop.aaMode !== "1bit_aliased") {
			findings.push({
				severity: "high",
				area: "aa_mode_1bit",
				detail: `win2k renders ${nativeDesktop.aaMode} (intermediateAaRatio=${nativeDesktop.intermediateAaRatio}) instead of crisp 1-bit aliased binary pixels; draw_text_ft_rgba_slice applies gamma 0.68 grayscale AA even when style.is_aliased() is true`,
			});
		}
		if (nativeStart && nativeStart.aaMode !== "1bit_aliased") {
			findings.push({
				severity: "high",
				area: "start_menu_1bit",
				detail: `win2k Start Menu renders ${nativeStart.aaMode} (intermediateAaRatio=${nativeStart.intermediateAaRatio}) instead of 1-bit binary`,
			});
		}
		recContrastGamma = 1.0; // Threshold at cov >= 128 for true 1-bit
	} else if (c.cleartypeExpected) {
		const deskAsym = nativeDesktop ? nativeDesktop.subpixelRgbAsymmetry : 0;
		const startAsym = nativeStart ? nativeStart.subpixelRgbAsymmetry : 0;
		if (deskAsym < 0.065 || startAsym < 0.065) {
			findings.push({
				severity: "high",
				area: "cleartype_rgb_subpixel",
				detail: `Missing RGB subpixel ClearType (desktop asym=${deskAsym}, startMenu asym=${startAsym}, target >= 0.08); vhc_glyph rasterizes 8-bit grayscale coverage only`,
			});
		}
	}

	// Check cap height & size_px
	const [capMin, capMax] = c.capHeightPx;
	const targetCap = (capMin + capMax) * 0.5;
	let recDesktopSizePx = cur.desktopFontPx;
	let recStartSizePx = cur.startMenuFontPx;

	if (nativeDesktop) {
		if (nativeDesktop.capHeightPx < capMin || nativeDesktop.capHeightPx > capMax) {
			const scale = targetCap / Math.max(1, nativeDesktop.capHeightPx);
			recDesktopSizePx = round2(Math.max(10.0, Math.min(14.0, cur.desktopFontPx * scale)));
			findings.push({
				severity: "medium",
				area: "desktop_cap_height",
				detail: `Desktop icon cap height ${nativeDesktop.capHeightPx}px outside canonical ${capMin}-${capMax}px (current size_px=${cur.desktopFontPx})`,
			});
		}
	}
	if (nativeStart) {
		if (nativeStart.capHeightPx < capMin || nativeStart.capHeightPx > capMax) {
			const scale = targetCap / Math.max(1, nativeStart.capHeightPx);
			recStartSizePx = round2(Math.max(10.0, Math.min(14.0, cur.startMenuFontPx * scale)));
			findings.push({
				severity: "medium",
				area: "start_menu_cap_height",
				detail: `Start Menu cap height ${nativeStart.capHeightPx}px outside canonical ${capMin}-${capMax}px (current size_px=${cur.startMenuFontPx})`,
			});
		} else if (spec.preset === "tiny11" && cur.startMenuFontPx < 11.5) {
			recStartSizePx = 12.0;
			findings.push({
				severity: "medium",
				area: "start_menu_font_size",
				detail: `Win11 Start Menu pinned labels use 10.5px instead of canonical 9pt (12.0px) Segoe UI Variable`,
			});
		} else if (spec.preset === "tiny7" && cur.startMenuFontPx < 12.0) {
			recStartSizePx = 12.0;
		}
	}

	// Check kerning / glyph advance density
	let recLetterSpacingPx = 0.0;
	const checkSpacing = (metrics, label) => {
		if (!metrics) return;
		if (metrics.spacingDiagnosis === "cramped") {
			recLetterSpacingPx = 0.25;
			findings.push({
				severity: "medium",
				area: `${label}_kerning`,
				detail: `${label} glyph spacing cramped (pitchToCap=${metrics.pitchToCapRatio}, duty=${metrics.inkDutyCycle})`,
			});
		} else if (metrics.spacingDiagnosis === "wide") {
			recLetterSpacingPx = -0.25;
			findings.push({
				severity: "medium",
				area: `${label}_kerning`,
				detail: `${label} glyph spacing overly wide (pitchToCap=${metrics.pitchToCapRatio}, duty=${metrics.inkDutyCycle})`,
			});
		}
	};
	checkSpacing(nativeDesktop, "desktop_icons");
	checkSpacing(nativeStart, "start_menu");

	// Check desktop icon shadow halo
	let recShadowDx = c.desktopShadow.dx;
	let recShadowDy = c.desktopShadow.dy;
	let recShadowAlpha = c.desktopShadow.alpha;
	if (nativeDesktop && nativeDesktop.shadow && c.desktopShadow.enabled) {
		const s = nativeDesktop.shadow;
		if (s.haloRadiusPx > c.desktopShadow.maxRadiusPx || s.diagnosis === "muddy_heavy_halo") {
			findings.push({
				severity: "high",
				area: "desktop_shadow_halo",
				detail: `Desktop icon shadow halo too wide/muddy (radius=${s.haloRadiusPx}px, alpha@1px=${s.alphaAt1px}, alpha@2px=${s.alphaAt2px}, bias=${s.directionBias}); target crisp DrawShadowText (${c.desktopShadow.dx},${c.desktopShadow.dy}) radius <= ${c.desktopShadow.maxRadiusPx}px`,
			});
		} else if (s.alphaAt1px < 0.25 && spec.preset !== "win2k") {
			findings.push({
				severity: "low",
				area: "desktop_shadow_weak",
				detail: `Desktop icon shadow weak (alpha@1px=${s.alphaAt1px}, current shadow_alpha=${round2(cur.shadowAlpha)}); real Windows DrawShadowText sits around alpha ${c.desktopShadow.alpha}`,
			});
		}
	}

	// Check Start Menu vertical centering offset
	let recBaselineDeltaY = 0.0;
	if (nativeStart) {
		const vOff = nativeStart.verticalCenterOffsetPx;
		recBaselineDeltaY = round2(-vOff);
		if (Math.abs(vOff) > 1.25) {
			findings.push({
				severity: "medium",
				area: "start_menu_vertical_centering",
				detail: `Start Menu item text vertically off-center by ${vOff > 0 ? "+" : ""}${vOff}px (topPad=${nativeStart.topPaddingPx}px, botPad=${nativeStart.bottomPaddingPx}px); center_text_y centers full asc+desc box instead of visual cap-height center`,
			});
		}
	}

	// Compare against real emulated baseline if available
	let baselineComparison = null;
	if (baselineDesktop && nativeDesktop) {
		baselineComparison = {
			capHeightDeltaPx: round2(nativeDesktop.capHeightPx - baselineDesktop.capHeightPx),
			advanceDeltaPx: round2(nativeDesktop.avgAdvancePx - baselineDesktop.avgAdvancePx),
			subpixelAsymDelta: round2(nativeDesktop.subpixelRgbAsymmetry - baselineDesktop.subpixelRgbAsymmetry),
			baselineAaMode: baselineDesktop.aaMode,
			nativeAaMode: nativeDesktop.aaMode,
			aaModeMatch: baselineDesktop.aaMode === nativeDesktop.aaMode,
		};
	}

	// Compute 0-100 parity score
	let score = 100;
	for (const f of findings) {
		if (f.severity === "high") score -= 18;
		else if (f.severity === "medium") score -= 10;
		else score -= 4;
	}
	score = Math.max(0, Math.min(100, score));

	return {
		parityScore: score,
		findings,
		baselineComparison,
		tuningRecommendation: {
			desktop_icons: {
				size_px: recDesktopSizePx,
				baseline_y_delta_px: 0.0,
				letter_spacing: recLetterSpacingPx,
				shadow_dx: recShadowDx,
				shadow_dy: recShadowDy,
				shadow_alpha: round2(recShadowAlpha),
				shadow_alpha_u8: Math.round(recShadowAlpha * 255),
				contrast_gamma: recContrastGamma,
				aa_mode: recAaMode,
			},
			start_menu: {
				size_px: recStartSizePx,
				baseline_y_delta_px: recBaselineDeltaY,
				letter_spacing: recLetterSpacingPx,
				shadow_dx: spec.preset === "tiny7" ? 0 : 0,
				shadow_dy: spec.preset === "tiny7" ? 1 : 0,
				shadow_alpha: spec.preset === "tiny7" ? 0.45 : 0.0,
				contrast_gamma: recContrastGamma,
				aa_mode: recAaMode,
			},
		},
	};
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
	const tStart = Date.now();
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vibeos-font-audit-"));

	const availableFonts = new Set(
		fs.existsSync(FONTS_CACHE_DIR) ? fs.readdirSync(FONTS_CACHE_DIR) : [],
	);

	// 1. Capture all 5 editions in parallel via vibebox run --engine=native
	const captures = await Promise.all(EDITION_SPECS.map((spec) => captureEdition(spec, tmpDir)));

	const editionReports = {};
	const globalRootCauses = [];

	for (let i = 0; i < EDITION_SPECS.length; i++) {
		const spec = EDITION_SPECS[i];
		const cap = captures[i];
		const deskImg = decodePng(cap.deskPath);
		const startImg = decodePng(cap.startPath);

		// Analyze live native desktop icon labels
		const deskBoxes = extractNativeDesktopIconBoxes(spec);
		const deskItems = deskBoxes.map((b) =>
			analyzeTextCrop(deskImg, b, {
				darkText: false,
				uniformBg: spec.desktopGrid.opaqueBg,
				measureShadow: !spec.desktopGrid.opaqueBg,
			}),
		);
		const nativeDesktop = aggregateMetrics(deskItems);

		// Analyze live native Start Menu item labels
		const smInfo = discoverStartMenuRows(deskImg, startImg, spec);
		const startItems = smInfo.rows.map((r) =>
			analyzeTextCrop(startImg, r, {
				darkText: r.darkText,
				uniformBg: true,
				measureShadow: false,
			}),
		);
		const nativeStart = aggregateMetrics(startItems);

		// Analyze real emulated Windows baseline PNG (if present)
		const baselinePath = path.join(BASELINE_DIR, spec.baselinePng);
		let baselineDesktop = null;
		let baselineMeta = null;
		if (fs.existsSync(baselinePath)) {
			const baseImg = decodePng(baselinePath);
			const baseBoxes = discoverRealBaselineDesktopIconBoxes(baseImg, spec);
			const baseItems = baseBoxes.map((b) =>
				analyzeTextCrop(baseImg, b, {
					darkText: false,
					uniformBg: spec.desktopGrid.opaqueBg,
					measureShadow: !spec.desktopGrid.opaqueBg,
				}),
			);
			baselineDesktop = aggregateMetrics(baseItems);
			baselineMeta = {
				path: baselinePath,
				width: baseImg.width,
				height: baseImg.height,
				detectedIconLabelBands: baseBoxes.length,
			};
		}

		const evalRes = buildTuningAndFindings(
			spec,
			nativeDesktop,
			nativeStart,
			baselineDesktop,
			availableFonts,
		);

		editionReports[spec.preset] = {
			edition: spec.preset,
			name: spec.name,
			captureMs: cap.elapsedMs,
			resolution: `${deskImg.width}x${deskImg.height}`,
			startMenuOpened: smInfo.opened,
			startMenuDiffPx: smInfo.diffPx,
			canonicalSpec: spec.canonical,
			nativeCurrentConfig: spec.nativeCurrent,
			measured: {
				nativeDesktopIcons: nativeDesktop,
				nativeStartMenu: nativeStart,
				realEmuBaselineDesktopIcons: baselineDesktop,
				realEmuBaselineMeta: baselineMeta,
			},
			baselineComparison: evalRes.baselineComparison,
			parityScore: evalRes.parityScore,
			findings: evalRes.findings,
			tuningRecommendation: evalRes.tuningRecommendation,
		};
	}

	// Summarize cross-edition systemic root causes
	const cleartypeEditions = ["tiny7", "tiny10", "tiny11"].filter(
		(e) => (editionReports[e].measured.nativeStartMenu?.subpixelRgbAsymmetry || 0) < 0.065,
	);
	if (cleartypeEditions.length > 0) {
		globalRootCauses.push({
			id: "no_rgb_subpixel_cleartype",
			editions: cleartypeEditions,
			sourceLocation: "rust/crates/vibe-box/src/native_win_engine.rs:3220-3360 (ft_glyph / draw_text_ft_rgba_slice)",
			explanation:
				"vhc_glyph rasterizes 8-bit scalar grayscale coverage only and draw_text_ft_rgba_slice blends the same alpha into R, G, and B. Real Windows 7/10/11 use 3-channel RGB subpixel ClearType (FT_RENDER_MODE_LCD with LCD filter).",
		});
	}

	if (editionReports.win2k.measured.nativeDesktopIcons?.aaMode !== "1bit_aliased") {
		globalRootCauses.push({
			id: "classic_1bit_not_aliased",
			editions: ["win2k"],
			sourceLocation: "rust/crates/vibe-box/src/native_win_engine.rs:3273-3355 (text_gamma_luts / draw_text_ft_rgba_slice)",
			explanation:
				"ClassicRegular (style.is_aliased() == true) still blends grayscale FreeType coverage through gamma 0.68 LUT instead of binary 1-bit thresholding (cov >= 128 -> 255 else 0).",
		});
	}

	const shadowEditions = ["winxp", "tiny7", "tiny10", "tiny11"].filter((e) =>
		editionReports[e].findings.some((f) => f.area.startsWith("desktop_shadow")),
	);
	if (shadowEditions.length > 0) {
		globalRootCauses.push({
			id: "desktop_icon_shadow_override",
			editions: shadowEditions,
			sourceLocation: "rust/crates/vibe-box/src/native_win_engine.rs:13065-13120 (draw_desktop_icons)",
			explanation:
				"draw_desktop_icons ignores dm.shadow from DesktopIconMetrics::for_edition and hardcodes Gaussian3x3 with alpha 0x48 (XP/7/10) or 0x98 + intensity_fp8=320 (Win11), causing either weak drop shadows or wide symmetric halos instead of crisp directional DrawShadowText.",
		});
	}

	const centerOffEditions = Object.keys(editionReports).filter(
		(e) => Math.abs(editionReports[e].measured.nativeStartMenu?.verticalCenterOffsetPx || 0) > 1.25,
	);
	if (centerOffEditions.length > 0) {
		globalRootCauses.push({
			id: "center_text_y_uses_linebox_not_capheight",
			editions: centerOffEditions,
			sourceLocation: "rust/crates/vibe-box/src/native_win_engine.rs:3264-3268 (center_text_y)",
			explanation:
				"center_text_y centers (asc + desc) inside rect.h instead of centering the visual cap-height box (y_cap..y_baseline), shifting Start Menu item text vertically off-center.",
		});
	}

	if (!availableFonts.has("SegUIVar.ttf")) {
		globalRootCauses.push({
			id: "missing_segoe_ui_variable_ttf",
			editions: ["tiny11"],
			sourceLocation: "rust/crates/vibe-box/src/native_win_engine.rs:3052-3063 (resolve_font_path)",
			explanation:
				"SegUIVar.ttf is absent from ~/.cache/vibebox/fonts (and not listed in resolve_font_path), so Windows 11 falls back to segoeui.ttf, and Win11 Start Menu pinned labels render at 10.5px instead of 12.0px (9pt).",
		});
	}

	const avgScore = round2(
		Object.values(editionReports).reduce((s, r) => s + r.parityScore, 0) / EDITION_SPECS.length,
	);

	const report = {
		generatedAt: new Date().toISOString(),
		elapsedMs: Date.now() - tStart,
		vibeboxBin: VIBEBOX_BIN,
		baselineDir: BASELINE_DIR,
		fontsCacheDir: FONTS_CACHE_DIR,
		cachedFonts: [...availableFonts].sort(),
		overallParityScore: avgScore,
		globalRootCauses,
		editions: editionReports,
	};

	fs.mkdirSync(OUT_DIR, { recursive: true });
	fs.writeFileSync(OUT_JSON, JSON.stringify(report, null, 2) + "\n", "utf8");

	// Clean up temp PNGs
	fs.rmSync(tmpDir, { recursive: true, force: true });

	// Print concise terminal scorecard
	console.log("=== Start Menu & Desktop Icon Font Parity Audit ===");
	console.log(`Elapsed: ${report.elapsedMs} ms | Overall Score: ${report.overallParityScore}/100`);
	console.log(`Output:  ${OUT_JSON}\n`);

	for (const ed of EDITION_SPECS.map((s) => s.preset)) {
		const r = editionReports[ed];
		const d = r.measured.nativeDesktopIcons;
		const s = r.measured.nativeStartMenu;
		const b = r.measured.realEmuBaselineDesktopIcons;
		const tD = r.tuningRecommendation.desktop_icons;
		const tS = r.tuningRecommendation.start_menu;

		console.log(`[${ed.toUpperCase()}] Score: ${r.parityScore}/100 | StartMenuOpen: ${r.startMenuOpened} (${r.startMenuDiffPx} diff px)`);
		if (d) {
			console.log(
				`  Desktop Icons : cap=${d.capHeightPx}px x=${d.xHeightPx}px adv=${d.avgAdvancePx}px (p/c=${d.pitchToCapRatio} ${d.spacingDiagnosis}) aa=${d.aaMode} (asym=${d.subpixelRgbAsymmetry}, intAA=${d.intermediateAaRatio})` +
					(d.shadow ? ` shadow=${d.shadow.diagnosis}(r=${d.shadow.haloRadiusPx}px, a1=${d.shadow.alphaAt1px}, a2=${d.shadow.alphaAt2px}, bias=${d.shadow.directionBias})` : ""),
			);
		}
		if (b) {
			console.log(
				`  Real Baseline : cap=${b.capHeightPx}px x=${b.xHeightPx}px adv=${b.avgAdvancePx}px (p/c=${b.pitchToCapRatio}) aa=${b.aaMode} (asym=${b.subpixelRgbAsymmetry}, intAA=${b.intermediateAaRatio})` +
					(b.shadow ? ` shadow=${b.shadow.diagnosis}(r=${b.shadow.haloRadiusPx}px, a1=${b.shadow.alphaAt1px})` : ""),
			);
		}
		if (s) {
			console.log(
				`  Start Menu    : cap=${s.capHeightPx}px x=${s.xHeightPx}px adv=${s.avgAdvancePx}px (p/c=${s.pitchToCapRatio} ${s.spacingDiagnosis}) aa=${s.aaMode} (asym=${s.subpixelRgbAsymmetry}, intAA=${s.intermediateAaRatio}) vCenterOff=${s.verticalCenterOffsetPx >= 0 ? "+" : ""}${s.verticalCenterOffsetPx}px`,
			);
		}
		console.log(
			`  Tune Rec      : desk(size=${tD.size_px}px ls=${tD.letter_spacing} sh=${tD.shadow_dx},${tD.shadow_dy}@${tD.shadow_alpha} gamma=${tD.contrast_gamma} ${tD.aa_mode}) | start(size=${tS.size_px}px dy=${tS.baseline_y_delta_px}px ls=${tS.letter_spacing} ${tS.aa_mode})`,
		);
	}
	console.log(`\nGlobal root causes: ${globalRootCauses.length}`);
	for (const rc of globalRootCauses) {
		console.log(`  - [${rc.id}] (${rc.editions.join(", ")}): ${rc.explanation}`);
	}
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
