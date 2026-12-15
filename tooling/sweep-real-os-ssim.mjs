#!/usr/bin/env node
// Real-OS Screenshot SSIM & Visual Parity Diff Sweep for vibeOS
// Captures fresh headless screenshots across Windows editions via vibebox (--engine=native),
// computes structural similarity (SSIM), luminance/contrast/edge-sharpness metrics, and
// per-region fidelity assertions (taskbar height & color signature, Start button/orb presence,
// full-height wallpaper non-black check, crisp text edge contrast, and SSIM against real-OS
// reference PNGs discovered on disk).
//
// Zero external dependencies (Node built-ins only).
//
// Usage:
//   node tooling/sweep-real-os-ssim.mjs [--out=/tmp/vibeos-real-os-ssim.json] [--editions=winxp,win7] [--apps|--no-apps] [--apps-editions=win95,winxp,win7,win10,win11] [--json] [--keep-pngs]

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const VIBEBOX_BIN = '/home/dev/.local/bin/vibebox';
const DEFAULT_OUT_PATH = '/tmp/vibeos-real-os-ssim.json';
const BRAIN_REF_DIR = '/home/dev/.gemini/antigravity/brain/d02e8dfa-ffb7-4737-905a-0b3ab7206e65';

function parseArgs(argv) {
	const opts = {
		outPath: DEFAULT_OUT_PATH,
		editionsFilter: null,
		appsEditionsFilter: null,
		runApps: true,
		jsonOnly: false,
		keepPngs: false,
		forceWidth: null,
		forceHeight: null,
	};
	for (const arg of argv) {
		if (arg.startsWith('--out=')) {
			opts.outPath = arg.slice('--out='.length);
		} else if (arg.startsWith('--editions=')) {
			opts.editionsFilter = new Set(
				arg
					.slice('--editions='.length)
					.split(',')
					.map((s) => s.trim())
					.filter(Boolean)
			);
		} else if (arg.startsWith('--apps-editions=')) {
			opts.appsEditionsFilter = new Set(
				arg
					.slice('--apps-editions='.length)
					.split(',')
					.map((s) => s.trim())
					.filter(Boolean)
			);
		} else if (arg === '--apps') {
			opts.runApps = true;
		} else if (arg === '--no-apps') {
			opts.runApps = false;
		} else if (arg.startsWith('--size=')) {
			const m = /^(\d+)x(\d+)$/i.exec(arg.slice('--size='.length));
			if (m) {
				opts.forceWidth = Number(m[1]);
				opts.forceHeight = Number(m[2]);
			}
		} else if (arg === '--json') {
			opts.jsonOnly = true;
		} else if (arg === '--keep-pngs') {
			opts.keepPngs = true;
		}
	}
	return opts;
}

// ---------------------------------------------------------------------------
// Edition Matrix & Per-Region Fidelity Profiles
// ---------------------------------------------------------------------------

const EDITIONS = [
	{
		id: 'win31',
		preset: 'win31',
		label: 'Windows 3.1',
		hasTaskbar: false,
		expectedTaskbarH: 0,
		startAlign: 'none',
		defaultW: 1024,
		defaultH: 768,
		checkTaskbarColor: null,
	},
	{
		id: 'win95',
		preset: 'win95',
		label: 'Windows 95',
		hasTaskbar: true,
		expectedTaskbarH: 28,
		startAlign: 'left',
		defaultW: 1024,
		defaultH: 768,
		taskbarSignatureName: 'classic-silver',
		checkTaskbarColor: ([r, g, b]) =>
			r >= 165 && r <= 225 && g >= 165 && g <= 225 && b >= 165 && b <= 225 && Math.max(Math.abs(r - g), Math.abs(g - b)) <= 22,
	},
	{
		id: 'win98',
		preset: 'win98',
		label: 'Windows 98',
		hasTaskbar: true,
		expectedTaskbarH: 28,
		startAlign: 'left',
		defaultW: 640,
		defaultH: 480,
		taskbarSignatureName: 'classic-silver',
		checkTaskbarColor: ([r, g, b]) =>
			r >= 165 && r <= 225 && g >= 165 && g <= 225 && b >= 165 && b <= 225 && Math.max(Math.abs(r - g), Math.abs(g - b)) <= 22,
	},
	{
		id: 'win2k',
		preset: 'win2k',
		label: 'Windows 2000',
		hasTaskbar: true,
		expectedTaskbarH: 28,
		startAlign: 'left',
		defaultW: 640,
		defaultH: 480,
		taskbarSignatureName: 'classic-silver',
		checkTaskbarColor: ([r, g, b]) =>
			r >= 165 && r <= 225 && g >= 165 && g <= 225 && b >= 165 && b <= 225 && Math.max(Math.abs(r - g), Math.abs(g - b)) <= 22,
	},
	{
		id: 'winxp',
		preset: 'winxp',
		label: 'Windows XP',
		hasTaskbar: true,
		expectedTaskbarH: 30,
		startAlign: 'left',
		defaultW: 800,
		defaultH: 600,
		taskbarSignatureName: 'luna-blue-or-xp-classic',
		checkTaskbarColor: ([r, g, b]) => {
			const isLunaBlue = b >= 140 && b > r + 60 && b > g + 40;
			const isXpClassic =
				r >= 185 && r <= 230 && g >= 180 && g <= 225 && b >= 175 && b <= 218 && Math.abs(r - g) <= 15 && r >= b - 5;
			return isLunaBlue || isXpClassic;
		},
		checkStartColor: ([r, g, b]) => {
			const isLunaGreen = g > r + 15 && g > b + 10;
			const isXpClassic =
				r >= 160 && r <= 220 && g >= 155 && g <= 215 && b >= 145 && b <= 205 && Math.abs(r - g) <= 15;
			return isLunaGreen || isXpClassic;
		},
	},
	{
		id: 'win7',
		preset: 'tiny7',
		label: 'Windows 7',
		hasTaskbar: true,
		expectedTaskbarH: 40,
		startAlign: 'left',
		defaultW: 800,
		defaultH: 600,
		taskbarSignatureName: 'aero-glass-blue',
		checkTaskbarColor: ([r, g, b]) => b >= 65 && b > r + 18 && b <= 235,
	},
	{
		id: 'win81',
		preset: 'tiny81',
		label: 'Windows 8.1',
		hasTaskbar: true,
		expectedTaskbarH: 40,
		startAlign: 'left',
		defaultW: 1024,
		defaultH: 768,
		taskbarSignatureName: 'metro-dark-slate',
		checkTaskbarColor: ([r, g, b]) => {
			const luma = 0.299 * r + 0.587 * g + 0.114 * b;
			return luma >= 12 && luma <= 145;
		},
	},
	{
		id: 'win10',
		preset: 'tiny10',
		label: 'Windows 10',
		hasTaskbar: true,
		expectedTaskbarH: 40,
		startAlign: 'left',
		defaultW: 1024,
		defaultH: 768,
		taskbarSignatureName: 'fluent-dark',
		checkTaskbarColor: ([r, g, b]) => {
			const luma = 0.299 * r + 0.587 * g + 0.114 * b;
			return luma >= 10 && luma <= 135;
		},
	},
	{
		id: 'win11',
		preset: 'tiny11',
		label: 'Windows 11',
		hasTaskbar: true,
		expectedTaskbarH: 48,
		startAlign: 'center',
		defaultW: 1024,
		defaultH: 768,
		taskbarSignatureName: 'mica-light',
		checkTaskbarColor: ([r, g, b]) => r >= 185 && g >= 185 && b >= 185,
	},
];

const REPRESENTATIVE_APPS = [
	{ id: 'explorer', cmd: 'explorer.exe', label: 'Explorer' },
	{ id: 'notepad', cmd: 'notepad.exe', label: 'Notepad' },
	{ id: 'calc', cmd: 'calc.exe', label: 'Calculator' },
	{ id: 'mspaint', cmd: 'mspaint.exe', label: 'Paint' },
	{ id: 'taskmgr', cmd: 'taskmgr.exe', label: 'Task Manager' },
	{ id: 'control', cmd: 'control.exe', label: 'Control Panel' },
	{ id: 'regedit', cmd: 'regedit.exe', label: 'Registry Editor' },
	{ id: 'cmd', cmd: 'cmd.exe', label: 'Command Prompt', allowDarkClient: true },
	{ id: 'wordpad', cmd: 'wordpad.exe', label: 'WordPad' },
	{ id: 'winmine', cmd: 'winmine.exe', label: 'Minesweeper' },
	{ id: 'charmap', cmd: 'charmap.exe', label: 'Character Map' },
	{ id: 'msinfo32', cmd: 'msinfo32.exe', label: 'System Information' },
	{ id: 'sol', cmd: 'sol.exe', label: 'Solitaire' },
	{ id: 'osk', cmd: 'osk.exe', label: 'On-Screen Keyboard' },
	{ id: 'winver', cmd: 'winver.exe', label: 'About Windows' },
	{ id: 'freecell', cmd: 'freecell.exe', label: 'FreeCell' },
	{ id: 'dxdiag', cmd: 'dxdiag.exe', label: 'DirectX Diagnostic Tool' },
	{ id: 'sndvol32', cmd: 'sndvol32.exe', label: 'Volume Control' },
	{ id: 'services', cmd: 'services.msc', label: 'Services' },
	{ id: 'snippingtool', cmd: 'snippingtool.exe', label: 'Snipping Tool' },
	{ id: 'diskmgmt', cmd: 'diskmgmt.msc', label: 'Disk Management' },
	{ id: 'spider', cmd: 'spider.exe', label: 'Spider Solitaire' },
	{ id: 'mplay32', cmd: 'mplay32.exe', label: 'Media Player' },
	{ id: 'msconfig', cmd: 'msconfig.exe', label: 'System Configuration' },
	{ id: 'eventvwr', cmd: 'eventvwr.msc', label: 'Event Viewer' },
	{ id: 'perfmon', cmd: 'perfmon.exe', label: 'Performance Monitor' },
];

const APP_CAPTURE_DEFAULT_W = 1024;
const APP_CAPTURE_DEFAULT_H = 768;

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

function resizeRgbaBilinear(img, dstW, dstH) {
	if (img.width === dstW && img.height === dstH) return img;
	const out = new Uint8Array(dstW * dstH * 4);
	const xRatio = img.width / dstW;
	const yRatio = img.height / dstH;
	for (let y = 0; y < dstH; y++) {
		const sy = (y + 0.5) * yRatio - 0.5;
		const y0 = Math.max(0, Math.min(img.height - 1, Math.floor(sy)));
		const y1 = Math.max(0, Math.min(img.height - 1, y0 + 1));
		const fy = Math.max(0, sy - y0);
		for (let x = 0; x < dstW; x++) {
			const sx = (x + 0.5) * xRatio - 0.5;
			const x0 = Math.max(0, Math.min(img.width - 1, Math.floor(sx)));
			const x1 = Math.max(0, Math.min(img.width - 1, x0 + 1));
			const fx = Math.max(0, sx - x0);

			const i00 = (y0 * img.width + x0) * 4;
			const i10 = (y0 * img.width + x1) * 4;
			const i01 = (y1 * img.width + x0) * 4;
			const i11 = (y1 * img.width + x1) * 4;
			const dst = (y * dstW + x) * 4;

			for (let c = 0; c < 4; c++) {
				const top = img.rgba[i00 + c] * (1 - fx) + img.rgba[i10 + c] * fx;
				const bot = img.rgba[i01 + c] * (1 - fx) + img.rgba[i11 + c] * fx;
				out[dst + c] = Math.round(top * (1 - fy) + bot * fy);
			}
		}
	}
	return { width: dstW, height: dstH, rgba: out };
}

// ---------------------------------------------------------------------------
// Image Metrics: Luma, Contrast, Edge Sharpness, SSIM, PSNR, MAE
// ---------------------------------------------------------------------------

function toLumaPlane(img) {
	const n = img.width * img.height;
	const y = new Float32Array(n);
	const rgba = img.rgba;
	for (let i = 0, p = 0; i < n; i++, p += 4) {
		y[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
	}
	return y;
}

function rgbToHex([r, g, b]) {
	return (
		'#' +
		[r, g, b]
			.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'))
			.join('')
	);
}

function rectStats(img, x0, y0, rw, rh) {
	const xStart = Math.max(0, Math.floor(x0));
	const yStart = Math.max(0, Math.floor(y0));
	const xEnd = Math.min(img.width, Math.floor(x0 + rw));
	const yEnd = Math.min(img.height, Math.floor(y0 + rh));
	let rSum = 0;
	let gSum = 0;
	let bSum = 0;
	let lSum = 0;
	let lSqSum = 0;
	let count = 0;

	for (let y = yStart; y < yEnd; y++) {
		for (let x = xStart; x < xEnd; x++) {
			const idx = (y * img.width + x) * 4;
			const r = img.rgba[idx];
			const g = img.rgba[idx + 1];
			const b = img.rgba[idx + 2];
			const l = 0.299 * r + 0.587 * g + 0.114 * b;
			rSum += r;
			gSum += g;
			bSum += b;
			lSum += l;
			lSqSum += l * l;
			count++;
		}
	}
	if (count === 0) {
		return { count: 0, avgRgb: [0, 0, 0], avgHex: '#000000', meanLuma: 0, lumaStddev: 0 };
	}
	const avgRgb = [Math.round(rSum / count), Math.round(gSum / count), Math.round(bSum / count)];
	const meanLuma = lSum / count;
	const lumaStddev = Math.sqrt(Math.max(0, lSqSum / count - meanLuma * meanLuma));
	return {
		count,
		avgRgb,
		avgHex: rgbToHex(avgRgb),
		meanLuma: Number(meanLuma.toFixed(2)),
		lumaStddev: Number(lumaStddev.toFixed(2)),
	};
}

function computeRegionImageMetrics(img, x0, y0, rw, rh) {
	const xStart = Math.max(0, Math.floor(x0));
	const yStart = Math.max(0, Math.floor(y0));
	const xEnd = Math.min(img.width, Math.floor(x0 + rw));
	const yEnd = Math.min(img.height, Math.floor(y0 + rh));
	const regW = xEnd - xStart;
	const regH = yEnd - yStart;
	if (regW < 3 || regH < 3) {
		return {
			meanLuma: 0,
			lumaStddev: 0,
			p02Luma: 0,
			p98Luma: 0,
			dynamicRange: 0,
			sobelMean: 0,
			laplacianVar: 0,
		};
	}

	const luma = new Float32Array(regW * regH);
	const hist = new Uint32Array(256);
	let sum = 0;
	let sumSq = 0;
	const n = regW * regH;

	for (let y = 0; y < regH; y++) {
		const imgRow = (yStart + y) * img.width + xStart;
		const regRow = y * regW;
		for (let x = 0; x < regW; x++) {
			const p = (imgRow + x) * 4;
			const v = 0.299 * img.rgba[p] + 0.587 * img.rgba[p + 1] + 0.114 * img.rgba[p + 2];
			luma[regRow + x] = v;
			sum += v;
			sumSq += v * v;
			hist[Math.max(0, Math.min(255, Math.round(v)))]++;
		}
	}

	const meanLuma = sum / Math.max(1, n);
	const lumaStddev = Math.sqrt(Math.max(0, sumSq / Math.max(1, n) - meanLuma * meanLuma));

	let p02 = 0;
	let p98 = 255;
	let acc = 0;
	const t02 = n * 0.02;
	const t98 = n * 0.98;
	let foundP02 = false;
	for (let b = 0; b < 256; b++) {
		acc += hist[b];
		if (!foundP02 && acc >= t02) {
			p02 = b;
			foundP02 = true;
		}
		if (acc >= t98) {
			p98 = b;
			break;
		}
	}

	let sobelSum = 0;
	let lapSum = 0;
	let lapSqSum = 0;
	let edgeSamples = 0;
	for (let y = 1; y < regH - 1; y++) {
		const rowPrev = (y - 1) * regW;
		const row = y * regW;
		const rowNext = (y + 1) * regW;
		for (let x = 1; x < regW - 1; x++) {
			const tl = luma[rowPrev + x - 1];
			const tc = luma[rowPrev + x];
			const tr = luma[rowPrev + x + 1];
			const ml = luma[row + x - 1];
			const mc = luma[row + x];
			const mr = luma[row + x + 1];
			const bl = luma[rowNext + x - 1];
			const bc = luma[rowNext + x];
			const br = luma[rowNext + x + 1];

			const gx = -tl + tr - 2 * ml + 2 * mr - bl + br;
			const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
			sobelSum += Math.hypot(gx, gy) / 4;

			const lap = tc + bc + ml + mr - 4 * mc;
			lapSum += lap;
			lapSqSum += lap * lap;
			edgeSamples++;
		}
	}
	const sobelMean = sobelSum / Math.max(1, edgeSamples);
	const lapMean = lapSum / Math.max(1, edgeSamples);
	const laplacianVar = Math.max(0, lapSqSum / Math.max(1, edgeSamples) - lapMean * lapMean);

	return {
		meanLuma: Number(meanLuma.toFixed(2)),
		lumaStddev: Number(lumaStddev.toFixed(2)),
		p02Luma: p02,
		p98Luma: p98,
		dynamicRange: p98 - p02,
		sobelMean: Number(sobelMean.toFixed(2)),
		laplacianVar: Number(laplacianVar.toFixed(2)),
	};
}

function computeGlobalImageMetrics(img) {
	return computeRegionImageMetrics(img, 0, 0, img.width, img.height);
}

// Wang et al. (2004) windowed SSIM over a rectangular region of two same-sized RGBA images.
function computeRegionSsim(imgA, imgB, x0, y0, rw, rh, windowSize = 8, step = 4) {
	const C1 = (0.01 * 255) ** 2; // 6.5025
	const C2 = (0.03 * 255) ** 2; // 58.5225

	const xStart = Math.max(0, Math.floor(x0));
	const yStart = Math.max(0, Math.floor(y0));
	const xEnd = Math.min(imgA.width, imgB.width, Math.floor(x0 + rw));
	const yEnd = Math.min(imgA.height, imgB.height, Math.floor(y0 + rh));
	const regW = xEnd - xStart;
	const regH = yEnd - yStart;
	if (regW < 4 || regH < 4) {
		return { lumaSsim: null, rgbSsim: null, psnrDb: null, mae: null, windows: 0 };
	}

	const win = Math.min(windowSize, regW, regH);
	const strideStep = Math.max(1, Math.min(step, win));

	// Precompute luma and channel planes for region
	const lumaA = toLumaPlane(imgA);
	const lumaB = toLumaPlane(imgB);

	let ssimSumY = 0;
	let ssimSumR = 0;
	let ssimSumG = 0;
	let ssimSumB = 0;
	let winCount = 0;
	const invN = 1 / (win * win);

	for (let wy = yStart; wy <= yEnd - win; wy += strideStep) {
		for (let wx = xStart; wx <= xEnd - win; wx += strideStep) {
			let sumYa = 0,
				sumYb = 0,
				sumYa2 = 0,
				sumYb2 = 0,
				sumYab = 0;
			let sumRa = 0,
				sumRb = 0,
				sumRa2 = 0,
				sumRb2 = 0,
				sumRab = 0;
			let sumGa = 0,
				sumGb = 0,
				sumGa2 = 0,
				sumGb2 = 0,
				sumGab = 0;
			let sumBa = 0,
				sumBb = 0,
				sumBa2 = 0,
				sumBb2 = 0,
				sumBab = 0;

			for (let dy = 0; dy < win; dy++) {
				const rowOff = (wy + dy) * imgA.width + wx;
				for (let dx = 0; dx < win; dx++) {
					const idx = rowOff + dx;
					const ya = lumaA[idx];
					const yb = lumaB[idx];
					sumYa += ya;
					sumYb += yb;
					sumYa2 += ya * ya;
					sumYb2 += yb * yb;
					sumYab += ya * yb;

					const p = idx * 4;
					const ra = imgA.rgba[p],
						rb = imgB.rgba[p];
					const ga = imgA.rgba[p + 1],
						gb = imgB.rgba[p + 1];
					const ba = imgA.rgba[p + 2],
						bb = imgB.rgba[p + 2];

					sumRa += ra;
					sumRb += rb;
					sumRa2 += ra * ra;
					sumRb2 += rb * rb;
					sumRab += ra * rb;

					sumGa += ga;
					sumGb += gb;
					sumGa2 += ga * ga;
					sumGb2 += gb * gb;
					sumGab += ga * gb;

					sumBa += ba;
					sumBb += bb;
					sumBa2 += ba * ba;
					sumBb2 += bb * bb;
					sumBab += ba * bb;
				}
			}

			const calcSsim = (sa, sb, sa2, sb2, sab) => {
				const muA = sa * invN;
				const muB = sb * invN;
				const varA = Math.max(0, sa2 * invN - muA * muA);
				const varB = Math.max(0, sb2 * invN - muB * muB);
				const covAB = sab * invN - muA * muB;
				const num = (2 * muA * muB + C1) * (2 * covAB + C2);
				const den = (muA * muA + muB * muB + C1) * (varA + varB + C2);
				return num / den;
			};

			ssimSumY += calcSsim(sumYa, sumYb, sumYa2, sumYb2, sumYab);
			ssimSumR += calcSsim(sumRa, sumRb, sumRa2, sumRb2, sumRab);
			ssimSumG += calcSsim(sumGa, sumGb, sumGa2, sumGb2, sumGab);
			ssimSumB += calcSsim(sumBa, sumBb, sumBa2, sumBb2, sumBab);
			winCount++;
		}
	}

	// Compute exact MSE/PSNR/MAE over region
	let mseSum = 0;
	let maeSum = 0;
	let pxCount = 0;
	for (let y = yStart; y < yEnd; y++) {
		for (let x = xStart; x < xEnd; x++) {
			const p = (y * imgA.width + x) * 4;
			for (let c = 0; c < 3; c++) {
				const d = imgA.rgba[p + c] - imgB.rgba[p + c];
				mseSum += d * d;
				maeSum += Math.abs(d);
			}
			pxCount += 3;
		}
	}
	const mse = mseSum / Math.max(1, pxCount);
	const mae = maeSum / Math.max(1, pxCount);
	const psnrDb = mse <= 1e-9 ? 99.99 : 10 * Math.log10((255 * 255) / mse);

	const lumaSsim = ssimSumY / Math.max(1, winCount);
	const rgbSsim = (ssimSumR + ssimSumG + ssimSumB) / Math.max(1, 3 * winCount);
	return {
		lumaSsim: Number(lumaSsim.toFixed(4)),
		rgbSsim: Number(rgbSsim.toFixed(4)),
		psnrDb: Number(psnrDb.toFixed(2)),
		mae: Number(mae.toFixed(2)),
		windows: winCount,
	};
}

// ---------------------------------------------------------------------------
// Per-Region Fidelity Checks
// ---------------------------------------------------------------------------

function checkTaskbarFidelity(img, edition) {
	if (!edition.hasTaskbar) {
		// Windows 3.1: verify no modern taskbar band at bottom and Program Manager chrome exists
		const bottomBand = rectStats(img, 0, img.height - 32, img.width, 32);
		const aboveBand = rectStats(img, 0, img.height - 64, img.width, 32);
		const bandDelta =
			Math.abs(bottomBand.avgRgb[0] - aboveBand.avgRgb[0]) +
			Math.abs(bottomBand.avgRgb[1] - aboveBand.avgRgb[1]) +
			Math.abs(bottomBand.avgRgb[2] - aboveBand.avgRgb[2]);
		const noModernTaskbar = bandDelta < 45;
		return {
			ok: noModernTaskbar,
			applicable: false,
			mode: 'win31-no-taskbar',
			detectedHeightPx: 0,
			expectedHeightPx: 0,
			avgRgb: bottomBand.avgRgb,
			avgHex: bottomBand.avgHex,
			bottomBandDelta: bandDelta,
		};
	}

	const expH = edition.expectedTaskbarH;
	// Sample horizontal strip in the middle-right of the taskbar (away from Start button & clock)
	const sampleX0 = Math.floor(img.width * 0.25);
	const sampleX1 = Math.floor(img.width * 0.72);
	const sampleW = Math.max(20, sampleX1 - sampleX0);

	// Detect row-to-row boundary transition near H - expectedTaskbarH
	const scanMinY = Math.max(1, img.height - expH - 14);
	const scanMaxY = Math.min(img.height - 4, img.height - Math.max(12, expH - 14));
	let bestBoundaryY = img.height - expH;
	let bestDiff = -1;

	for (let y = scanMinY; y <= scanMaxY; y++) {
		let diffSum = 0;
		for (let x = sampleX0; x < sampleX1; x++) {
			const pAbove = ((y - 1) * img.width + x) * 4;
			const pCur = (y * img.width + x) * 4;
			diffSum +=
				Math.abs(img.rgba[pAbove] - img.rgba[pCur]) +
				Math.abs(img.rgba[pAbove + 1] - img.rgba[pCur + 1]) +
				Math.abs(img.rgba[pAbove + 2] - img.rgba[pCur + 2]);
		}
		const meanDiff = diffSum / sampleW;
		if (meanDiff > bestDiff) {
			bestDiff = meanDiff;
			bestBoundaryY = y;
		}
	}

	const detectedHeightPx = img.height - bestBoundaryY;
	const heightOk = Math.abs(detectedHeightPx - expH) <= 6;

	// Measure taskbar color signature across the inner taskbar strip
	const tbStats = rectStats(img, sampleX0, img.height - expH + 4, sampleW, Math.max(8, expH - 8));
	const colorOk = edition.checkTaskbarColor ? edition.checkTaskbarColor(tbStats.avgRgb) : true;

	// Verify taskbar is visually distinct from desktop strip directly above it
	const desktopAbove = rectStats(img, sampleX0, Math.max(0, img.height - expH - 24), sampleW, 20);
	const separation =
		Math.abs(tbStats.avgRgb[0] - desktopAbove.avgRgb[0]) +
		Math.abs(tbStats.avgRgb[1] - desktopAbove.avgRgb[1]) +
		Math.abs(tbStats.avgRgb[2] - desktopAbove.avgRgb[2]);
	const distinctFromDesktop = separation >= 18 || bestDiff >= 25;

	return {
		ok: heightOk && colorOk && distinctFromDesktop,
		applicable: true,
		detectedHeightPx,
		expectedHeightPx: expH,
		heightOk,
		boundaryEdgeStrength: Number(bestDiff.toFixed(2)),
		avgRgb: tbStats.avgRgb,
		avgHex: tbStats.avgHex,
		signatureName: edition.taskbarSignatureName,
		colorOk,
		desktopSeparation: separation,
		distinctFromDesktop,
	};
}

function regionEdgeEnergy(img, x0, y0, rw, rh) {
	const xStart = Math.max(1, Math.floor(x0));
	const yStart = Math.max(1, Math.floor(y0));
	const xEnd = Math.min(img.width - 1, Math.floor(x0 + rw));
	const yEnd = Math.min(img.height - 1, Math.floor(y0 + rh));
	let gradSum = 0;
	let highContrastEdges = 0;
	let maxContrast = 0;
	let n = 0;

	for (let y = yStart; y < yEnd; y++) {
		for (let x = xStart; x < xEnd; x++) {
			const p = (y * img.width + x) * 4;
			const pr = (y * img.width + x + 1) * 4;
			const pd = ((y + 1) * img.width + x) * 4;
			const l = 0.299 * img.rgba[p] + 0.587 * img.rgba[p + 1] + 0.114 * img.rgba[p + 2];
			const lr = 0.299 * img.rgba[pr] + 0.587 * img.rgba[pr + 1] + 0.114 * img.rgba[pr + 2];
			const ld = 0.299 * img.rgba[pd] + 0.587 * img.rgba[pd + 1] + 0.114 * img.rgba[pd + 2];
			const d = Math.max(Math.abs(l - lr), Math.abs(l - ld));
			gradSum += d;
			if (d >= 45) highContrastEdges++;
			if (d > maxContrast) maxContrast = d;
			n++;
		}
	}
	return {
		meanGrad: Number((gradSum / Math.max(1, n)).toFixed(2)),
		highContrastEdges,
		highContrastRatio: Number((highContrastEdges / Math.max(1, n)).toFixed(4)),
		maxContrast: Number(maxContrast.toFixed(1)),
	};
}

function checkStartPresence(img, edition) {
	if (!edition.hasTaskbar) {
		// Windows 3.1: check Program Manager window chrome presence in center desktop
		const centerEnergy = regionEdgeEnergy(
			img,
			Math.floor(img.width * 0.12),
			Math.floor(img.height * 0.08),
			Math.floor(img.width * 0.76),
			Math.floor(img.height * 0.75)
		);
		const ok = centerEnergy.highContrastEdges >= 40 && centerEnergy.maxContrast >= 60;
		return {
			ok,
			align: 'program-manager',
			avgRgb: null,
			avgHex: null,
			edgeEnergy: centerEnergy,
		};
	}

	const tbH = edition.expectedTaskbarH;
	const y0 = img.height - tbH + 2;
	const rh = Math.max(10, tbH - 4);
	let sx0 = 2;
	let sw = 68;
	let bgRefX = Math.floor(img.width * 0.45);

	if (edition.startAlign === 'center') {
		sx0 = Math.floor(img.width * 0.5) - 130;
		sw = 260;
		bgRefX = 24;
	} else if (edition.id === 'winxp') {
		sx0 = 2;
		sw = 92;
	} else if (edition.id === 'win7') {
		sx0 = 2;
		sw = 46;
	} else if (edition.id === 'win81' || edition.id === 'win10') {
		sx0 = 2;
		sw = 48;
	}

	const startStats = rectStats(img, sx0, y0, sw, rh);
	const startEnergy = regionEdgeEnergy(img, sx0, y0, sw, rh);
	const tbBgStats = rectStats(img, bgRefX, y0, 100, rh);
	const colorDelta =
		Math.abs(startStats.avgRgb[0] - tbBgStats.avgRgb[0]) +
		Math.abs(startStats.avgRgb[1] - tbBgStats.avgRgb[1]) +
		Math.abs(startStats.avgRgb[2] - tbBgStats.avgRgb[2]);

	const hasStructure = startEnergy.highContrastEdges >= 12 || startEnergy.meanGrad >= 4.0 || colorDelta >= 22;
	const colorMatch = edition.checkStartColor ? edition.checkStartColor(startStats.avgRgb) : true;

	return {
		ok: hasStructure && colorMatch,
		align: edition.startAlign,
		rect: { x: sx0, y: y0, w: sw, h: rh },
		avgRgb: startStats.avgRgb,
		avgHex: startStats.avgHex,
		colorDeltaFromTaskbar: colorDelta,
		colorMatch,
		edgeEnergy: startEnergy,
	};
}

function checkWallpaperFidelity(img, edition) {
	const tbH = edition.hasTaskbar ? edition.expectedTaskbarH : 0;
	const desktopH = img.height - tbH;
	const safeX = Math.min(260, Math.floor(img.width * 0.35));
	const safeW = Math.max(32, img.width - safeX - 8);
	const upperStats = rectStats(img, safeX, 32, safeW, Math.max(40, Math.floor(desktopH * 0.45)));

	let blackRows = 0;
	let maxConsecBlack = 0;
	let curBlack = 0;
	const startRow = Math.max(0, desktopH - 40);

	for (let y = startRow; y < desktopH - 1; y++) {
		let darkPx = 0;
		let n = 0;
		for (let x = safeX; x < img.width - 4; x++) {
			const idx = (y * img.width + x) * 4;
			if (img.rgba[idx] < 8 && img.rgba[idx + 1] < 8 && img.rgba[idx + 2] < 8) darkPx++;
			n++;
		}
		if (darkPx / Math.max(1, n) > 0.85) {
			blackRows++;
			curBlack++;
			if (curBlack > maxConsecBlack) maxConsecBlack = curBlack;
		} else {
			curBlack = 0;
		}
	}

	let rightBlackCols = 0;
	for (let x = img.width - 16; x < img.width; x++) {
		let darkPx = 0;
		for (let y = 20; y < desktopH - 4; y++) {
			const idx = (y * img.width + x) * 4;
			if (img.rgba[idx] < 8 && img.rgba[idx + 1] < 8 && img.rgba[idx + 2] < 8) darkPx++;
		}
		if (darkPx / Math.max(1, desktopH - 24) > 0.85) rightBlackCols++;
	}

	const nonBlack = upperStats.meanLuma >= 15;
	const noBottomCutoff = maxConsecBlack < 4;
	const noRightCutoff = rightBlackCols < 4;

	return {
		ok: nonBlack && noBottomCutoff && noRightCutoff,
		nonBlack,
		noBottomCutoff,
		noRightCutoff,
		upperMeanLuma: upperStats.meanLuma,
		upperLumaStddev: upperStats.lumaStddev,
		upperAvgHex: upperStats.avgHex,
		blackRows,
		maxConsecBlack,
		rightBlackCols,
	};
}

function checkTextSharpness(img, edition) {
	// Measure crisp high-contrast glyph edges in desktop icon column + taskbar clock/tray
	const tbH = edition.hasTaskbar ? edition.expectedTaskbarH : 0;
	const desktopH = img.height - tbH;

	const iconCol = regionEdgeEnergy(
		img,
		4,
		8,
		Math.min(180, Math.floor(img.width * 0.25)),
		Math.max(80, desktopH - 16)
	);
	const trayRegion = edition.hasTaskbar
		? regionEdgeEnergy(img, Math.max(0, img.width - 120), img.height - tbH + 2, 118, Math.max(10, tbH - 4))
		: regionEdgeEnergy(
				img,
				Math.floor(img.width * 0.15),
				Math.floor(img.height * 0.1),
				Math.floor(img.width * 0.7),
				Math.floor(img.height * 0.35)
		  );

	const combinedSharpEdges = iconCol.highContrastEdges + trayRegion.highContrastEdges;
	const peakContrast = Math.max(iconCol.maxContrast, trayRegion.maxContrast);
	const ok = combinedSharpEdges >= 30 && peakContrast >= 60;

	return {
		ok,
		combinedSharpEdges,
		peakContrast: Number(peakContrast.toFixed(1)),
		iconCol,
		trayRegion,
	};
}

// ---------------------------------------------------------------------------
// Reference Discovery & vibebox Capture
// ---------------------------------------------------------------------------

function discoverReferencePng(edition) {
	const candidates = [
		path.join(BRAIN_REF_DIR, `real-ref-${edition.preset}.png`),
		path.join(BRAIN_REF_DIR, `real-ref-${edition.id}.png`),
		path.join('/tmp/real-emu-baselines', `${edition.preset}.png`),
		path.join('/tmp/real-emu-baselines', `${edition.id}.png`),
		path.join('/tmp', `real-ref-${edition.preset}.png`),
		path.join('/tmp', `real-ref-${edition.id}.png`),
		path.join('/tmp', `ref-real-${edition.preset}.png`),
		path.join('/tmp', `ref-real-${edition.id}.png`),
		path.join(REPO_ROOT, 'public', 'vibedos-previews', `vibedos-${edition.preset}.png`),
		path.join(REPO_ROOT, 'public', 'vibedos-previews', `vibedos-${edition.id}.png`),
	];

	const seen = new Set();
	let fallbackDark = null;

	for (const p of candidates) {
		if (seen.has(p)) continue;
		seen.add(p);
		if (!fs.existsSync(p)) continue;
		try {
			const img = decodePng(p);
			const metrics = computeGlobalImageMetrics(img);
			if (metrics.meanLuma >= 12) {
				return { path: p, img, metrics, validDesktop: true };
			}
			if (!fallbackDark) {
				fallbackDark = { path: p, img, metrics, validDesktop: false };
			}
		} catch {
			// Skip unreadable PNG
		}
	}
	return fallbackDark;
}

function captureEditionPng(preset, width, height, outPng) {
	const args = [
		'run',
		'--engine=native',
		preset,
		'--resize',
		`${width}x${height}`,
		'--frames',
		'2',
		'--png',
		outPng,
	];
	const t0 = Date.now();
	const res = spawnSync(VIBEBOX_BIN, args, {
		cwd: REPO_ROOT,
		encoding: 'utf8',
		timeout: 30000,
	});
	const captureMs = Date.now() - t0;
	if (res.status !== 0 || !fs.existsSync(outPng)) {
		throw new Error(
			`vibebox capture failed (${preset} ${width}x${height}): status=${res.status} stderr=${(res.stderr || '').trim()}`
		);
	}
	return { img: decodePng(outPng), captureMs };
}

// ---------------------------------------------------------------------------
// Open-App Launch, Capture & Visual Parity Verification
// ---------------------------------------------------------------------------

function buildClickSteps(x, y) {
	return [
		'--abs',
		`${Math.round(x)},${Math.round(y)},1`,
		'--frames',
		'1',
		'--abs',
		`${Math.round(x)},${Math.round(y)},0`,
		'--frames',
		'1',
	];
}

function getStartButtonCoords(edition, width, height) {
	const tbH = edition.expectedTaskbarH;
	const taskbarY = height - tbH;
	if (edition.id === 'win11') {
		const groupW = 408;
		return {
			x: Math.max(12, Math.floor((width - groupW) / 2)) + 20,
			y: taskbarY + Math.floor(tbH / 2),
		};
	}
	return {
		x: 24,
		y: taskbarY + Math.floor(tbH / 2),
	};
}

function buildAppLaunchSteps(edition, width, height, cmd) {
	const start = getStartButtonCoords(edition, width, height);
	const tbH = edition.expectedTaskbarH;
	const taskbarY = height - tbH;
	const workH = Math.max(160, taskbarY);
	const parkCursor = ['--abs', `${width - 10},${Math.max(10, taskbarY - 10)},0`, '--frames', '2'];

	let openRunSteps;
	if (edition.id === 'win7' || edition.id === 'win81' || edition.id === 'win10' || edition.id === 'win11') {
		openRunSteps = [
			...buildClickSteps(start.x, start.y),
			'--type',
			'run\\r',
			'--frames',
			'2',
		];
	} else if (edition.id === 'winxp') {
		const menuH = Math.min(440, Math.max(120, workH - 8));
		const menuY = Math.max(0, taskbarY - menuH);
		openRunSteps = [
			...buildClickSteps(start.x, start.y),
			...buildClickSteps(194 + 40, menuY + 332 + 11),
			'--frames',
			'2',
		];
	} else {
		// Classic Start Menu (win95, win98, win2k)
		const hasWinUpdate = edition.id === 'win98' || edition.id === 'win2k';
		const baseH = hasWinUpdate ? 277 : 238;
		const menuH = Math.min(baseH, Math.max(120, workH - 8));
		const menuY = Math.max(0, taskbarY - menuH);
		const runRowY = menuY + 3 + (hasWinUpdate ? 32 + 7 : 0) + 5 * 32 + 16;
		openRunSteps = [
			...buildClickSteps(start.x, start.y),
			...buildClickSteps(2 + 25 + 60, runRowY),
			'--frames',
			'2',
		];
	}

	return [
		...openRunSteps,
		'--type',
		`${cmd}\\r`,
		'--frames',
		'3',
		...parkCursor,
	];
}

function captureAppPng(edition, cmd, width, height, basePng, appPng) {
	const launchSteps = buildAppLaunchSteps(edition, width, height, cmd);
	const args = [
		'run',
		'--engine=native',
		edition.preset,
		'--resize',
		`${width}x${height}`,
		'--frames',
		'2',
		'--png',
		basePng,
		...launchSteps,
		'--png',
		appPng,
	];
	const t0 = Date.now();
	const res = spawnSync(VIBEBOX_BIN, args, {
		cwd: REPO_ROOT,
		encoding: 'utf8',
		timeout: 30000,
	});
	const captureMs = Date.now() - t0;
	if (res.status !== 0 || !fs.existsSync(basePng) || !fs.existsSync(appPng)) {
		throw new Error(
			`vibebox app capture failed (${edition.preset} ${cmd} ${width}x${height}): status=${res.status} stderr=${(res.stderr || '').trim()}`
		);
	}
	return {
		baseImg: decodePng(basePng),
		appImg: decodePng(appPng),
		captureMs,
	};
}

function checkAppCorruption(appImg, bbox, app = null) {
	const allowDarkClient = Boolean(app && app.allowDarkClient);
	const insetX = bbox.w > 24 ? 4 : 0;
	const insetY = bbox.h > 24 ? 4 : 0;
	const x0 = bbox.x + insetX;
	const y0 = bbox.y + insetY;
	const x1 = bbox.x + bbox.w - insetX;
	const y1 = bbox.y + bbox.h - insetY;
	const totalPx = Math.max(1, (x1 - x0) * (y1 - y0));

	let pureBlackPx = 0;
	let magentaPx = 0;
	for (let y = y0; y < y1; y++) {
		const row = y * appImg.width;
		for (let x = x0; x < x1; x++) {
			const p = (row + x) * 4;
			const r = appImg.rgba[p];
			const g = appImg.rgba[p + 1];
			const b = appImg.rgba[p + 2];
			if (r <= 3 && g <= 3 && b <= 3) pureBlackPx++;
			if (r >= 220 && g <= 35 && b >= 220) magentaPx++;
		}
	}

	// Scan 32x32 tiles inside the window for solid-black or solid-magenta corrupt blocks
	const tile = 32;
	const stride = 16;
	let corruptBlackTiles = 0;
	let corruptMagentaTiles = 0;
	if (x1 - x0 >= tile && y1 - y0 >= tile) {
		for (let ty = y0; ty <= y1 - tile; ty += stride) {
			for (let tx = x0; tx <= x1 - tile; tx += stride) {
				let tb = 0;
				let tm = 0;
				for (let dy = 0; dy < tile; dy++) {
					const row = (ty + dy) * appImg.width + tx;
					for (let dx = 0; dx < tile; dx++) {
						const p = (row + dx) * 4;
						const r = appImg.rgba[p];
						const g = appImg.rgba[p + 1];
						const b = appImg.rgba[p + 2];
						if (r <= 3 && g <= 3 && b <= 3) tb++;
						if (r >= 220 && g <= 35 && b >= 220) tm++;
					}
				}
				const area = tile * tile;
				if (tb / area >= 0.92) corruptBlackTiles++;
				if (tm / area >= 0.92) corruptMagentaTiles++;
			}
		}
	}

	const pureBlackRatio = Number((pureBlackPx / totalPx).toFixed(4));
	const magentaRatio = Number((magentaPx / totalPx).toFixed(4));

	let darkClientCheck = null;
	let blackOk = corruptBlackTiles === 0 && pureBlackRatio < 0.35;
	if (allowDarkClient) {
		// Dark console apps (such as cmd.exe) intentionally render a black client background.
		// Verify the client area below the title bar still renders crisp light prompt text
		// rather than a dead solid-black window.
		const clientX0 = bbox.x + Math.min(8, Math.floor(bbox.w * 0.05));
		const clientY0 = bbox.y + Math.min(34, Math.floor(bbox.h * 0.2));
		const clientW = Math.max(1, bbox.w - Math.min(16, Math.floor(bbox.w * 0.1)));
		const clientH = Math.max(1, bbox.y + bbox.h - 6 - clientY0);
		let brightTextPx = 0;
		for (let y = clientY0; y < clientY0 + clientH; y++) {
			const row = y * appImg.width;
			for (let x = clientX0; x < clientX0 + clientW; x++) {
				const p = (row + x) * 4;
				const luma = 0.299 * appImg.rgba[p] + 0.587 * appImg.rgba[p + 1] + 0.114 * appImg.rgba[p + 2];
				if (luma >= 140) brightTextPx++;
			}
		}
		const clientTextEdge = regionEdgeEnergy(appImg, clientX0, clientY0, clientW, clientH);
		const promptContrastOk =
			brightTextPx >= 20 &&
			clientTextEdge.highContrastEdges >= 30 &&
			clientTextEdge.maxContrast >= 120;
		darkClientCheck = {
			brightTextPx,
			clientHighContrastEdges: clientTextEdge.highContrastEdges,
			clientMaxContrast: clientTextEdge.maxContrast,
			promptContrastOk,
		};
		blackOk = pureBlackRatio < 0.96 && promptContrastOk;
	}

	const ok = corruptMagentaTiles === 0 && magentaRatio < 0.01 && blackOk;

	return {
		ok,
		allowDarkClient,
		pureBlackPx,
		pureBlackRatio,
		magentaPx,
		magentaRatio,
		corruptBlackTiles,
		corruptMagentaTiles,
		darkClientCheck,
	};
}

function analyzeAppCapture(baseImg, appImg, edition, app = null) {
	const w = appImg.width;
	const h = appImg.height;
	const tbH = edition.hasTaskbar ? edition.expectedTaskbarH : 0;
	const workH = Math.max(1, h - tbH);

	let changedPixels = 0;
	const rowCounts = new Uint32Array(workH);
	const colCounts = new Uint32Array(w);

	for (let y = 0; y < workH; y++) {
		const row = y * w;
		for (let x = 0; x < w; x++) {
			const p = (row + x) * 4;
			const diff =
				Math.abs(baseImg.rgba[p] - appImg.rgba[p]) +
				Math.abs(baseImg.rgba[p + 1] - appImg.rgba[p + 1]) +
				Math.abs(baseImg.rgba[p + 2] - appImg.rgba[p + 2]);
			if (diff > 24) {
				changedPixels++;
				rowCounts[y]++;
				colCounts[x]++;
			}
		}
	}

	// Filter out isolated cursor pixels by requiring >= 48 changed pixels per row/column
	const minSpanPx = 48;
	let minX = w;
	let maxX = -1;
	for (let x = 0; x < w; x++) {
		if (colCounts[x] >= minSpanPx) {
			if (x < minX) minX = x;
			if (x > maxX) maxX = x;
		}
	}
	let minY = workH;
	let maxY = -1;
	for (let y = 0; y < workH; y++) {
		if (rowCounts[y] >= minSpanPx) {
			if (y < minY) minY = y;
			if (y > maxY) maxY = y;
		}
	}

	const changedPct = Number(((changedPixels / (w * workH)) * 100).toFixed(2));
	const bbox =
		maxX >= minX && maxY >= minY
			? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 }
			: { x: 0, y: 0, w: 0, h: 0 };

	const desktopDiff = computeRegionSsim(baseImg, appImg, 0, 0, w, workH);
	const diffFromDesktopOk =
		changedPixels >= 5000 &&
		changedPct >= 2.0 &&
		bbox.w >= 140 &&
		bbox.h >= 90 &&
		desktopDiff.lumaSsim !== null &&
		desktopDiff.lumaSsim < 0.985;

	const windowMetrics = computeRegionImageMetrics(appImg, bbox.x, bbox.y, bbox.w, bbox.h);
	const nonBlankOk = windowMetrics.dynamicRange > 20 && windowMetrics.sobelMean > 2.0;

	const textEdge = regionEdgeEnergy(appImg, bbox.x, bbox.y, bbox.w, bbox.h);
	const textContrastOk = textEdge.highContrastEdges >= 40 && textEdge.maxContrast >= 60;

	const corruption = checkAppCorruption(appImg, bbox, app);
	const ok = diffFromDesktopOk && nonBlankOk && textContrastOk && corruption.ok;

	return {
		ok,
		changedPixels,
		changedPct,
		desktopDiffSsim: desktopDiff.lumaSsim,
		bbox,
		windowMetrics,
		textEdge,
		corruption,
		assertions: {
			diffFromDesktopOk,
			nonBlankOk,
			textContrastOk,
			noCorruptRegionsOk: corruption.ok,
		},
	};
}

// ---------------------------------------------------------------------------
// ASCII Table Formatting
// ---------------------------------------------------------------------------

function formatAsciiTable(headers, rows) {
	const widths = headers.map((h, i) =>
		Math.max(h.length, ...rows.map((r) => String(r[i] ?? '').length))
	);
	const sep = '+' + widths.map((w) => '-'.repeat(w + 2)).join('+') + '+';
	const fmtRow = (cells) =>
		'|' + cells.map((c, i) => ' ' + String(c ?? '').padEnd(widths[i]) + ' ').join('|') + '|';

	const lines = [sep, fmtRow(headers), sep];
	for (const row of rows) {
		lines.push(fmtRow(row));
	}
	lines.push(sep);
	return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Main Sweep
// ---------------------------------------------------------------------------

function main() {
	const opts = parseArgs(process.argv.slice(2));
	if (!fs.existsSync(VIBEBOX_BIN)) {
		console.error(`Error: vibebox binary not found at ${VIBEBOX_BIN}`);
		process.exit(1);
	}

	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibeos-real-os-ssim-'));
	const selectedEditions = opts.editionsFilter
		? EDITIONS.filter((e) => opts.editionsFilter.has(e.id) || opts.editionsFilter.has(e.preset))
		: EDITIONS;

	if (selectedEditions.length === 0) {
		console.error('Error: no matching editions selected.');
		process.exit(1);
	}

	const results = [];
	let criticalFailures = 0;

	for (const edition of selectedEditions) {
		const ref = discoverReferencePng(edition);
		const captureW = opts.forceWidth ?? (ref ? ref.img.width : edition.defaultW);
		const captureH = opts.forceHeight ?? (ref ? ref.img.height : edition.defaultH);
		const outPng = path.join(tmpDir, `${edition.id}.png`);

		let capture;
		try {
			capture = captureEditionPng(edition.preset, captureW, captureH, outPng);
		} catch (err) {
			criticalFailures++;
			results.push({
				edition: edition.id,
				preset: edition.preset,
				label: edition.label,
				ok: false,
				error: String(err.message || err),
			});
			continue;
		}

		const { img, captureMs } = capture;
		const globalMetrics = computeGlobalImageMetrics(img);
		const taskbar = checkTaskbarFidelity(img, edition);
		const startControl = checkStartPresence(img, edition);
		const wallpaper = checkWallpaperFidelity(img, edition);
		const textSharpness = checkTextSharpness(img, edition);

		let referenceComparison = null;
		if (ref) {
			const refImg =
				ref.img.width === img.width && ref.img.height === img.height
					? ref.img
					: resizeRgbaBilinear(ref.img, img.width, img.height);
			const tbH = edition.hasTaskbar ? edition.expectedTaskbarH : 0;
			const full = computeRegionSsim(img, refImg, 0, 0, img.width, img.height);
			const desktop = computeRegionSsim(img, refImg, 0, 0, img.width, img.height - tbH);
			const taskbarSsim = edition.hasTaskbar
				? computeRegionSsim(img, refImg, 0, img.height - tbH, img.width, tbH)
				: null;
			const startSsim =
				edition.hasTaskbar && startControl.rect
					? computeRegionSsim(
							img,
							refImg,
							startControl.rect.x,
							startControl.rect.y,
							startControl.rect.w,
							startControl.rect.h
					  )
					: null;

			referenceComparison = {
				refPath: ref.path,
				refWidth: ref.img.width,
				refHeight: ref.img.height,
				refMeanLuma: ref.metrics.meanLuma,
				validDesktopReference: ref.validDesktop,
				fullSsim: full.lumaSsim,
				fullRgbSsim: full.rgbSsim,
				desktopSsim: desktop.lumaSsim,
				taskbarSsim: taskbarSsim ? taskbarSsim.lumaSsim : null,
				startSsim: startSsim ? startSsim.lumaSsim : null,
				psnrDb: full.psnrDb,
				mae: full.mae,
			};
		}

		// Critical parity assertions: taskbar, start button/orb, wallpaper non-black/cutoff, crisp text
		const assertions = {
			taskbarOk: taskbar.ok,
			startOk: startControl.ok,
			wallpaperOk: wallpaper.ok,
			textSharpnessOk: textSharpness.ok,
		};
		const editionOk =
			assertions.taskbarOk &&
			assertions.startOk &&
			assertions.wallpaperOk &&
			assertions.textSharpnessOk;

		if (!editionOk) criticalFailures++;

		results.push({
			edition: edition.id,
			preset: edition.preset,
			label: edition.label,
			ok: editionOk,
			width: img.width,
			height: img.height,
			captureMs,
			pngPath: opts.keepPngs ? outPng : null,
			assertions,
			globalMetrics,
			taskbar,
			startControl,
			wallpaper,
			textSharpness,
			referenceComparison,
		});
	}

	const appResults = [];
	let appFailures = 0;

	if (opts.runApps) {
		const appPool = selectedEditions.filter((e) => e.hasTaskbar);
		const appEditions = opts.appsEditionsFilter
			? appPool.filter(
					(e) => opts.appsEditionsFilter.has(e.id) || opts.appsEditionsFilter.has(e.preset)
			  )
			: appPool;
		const appW = opts.forceWidth ?? APP_CAPTURE_DEFAULT_W;
		const appH = opts.forceHeight ?? APP_CAPTURE_DEFAULT_H;

		for (const edition of appEditions) {
			for (const app of REPRESENTATIVE_APPS) {
				const basePng = path.join(tmpDir, `app-${edition.id}-${app.id}-base.png`);
				const appPng = path.join(tmpDir, `app-${edition.id}-${app.id}.png`);
				let cap;
				try {
					cap = captureAppPng(edition, app.cmd, appW, appH, basePng, appPng);
				} catch (err) {
					appFailures++;
					appResults.push({
						edition: edition.id,
						preset: edition.preset,
						app: app.id,
						cmd: app.cmd,
						label: app.label,
						ok: false,
						error: String(err.message || err),
					});
					continue;
				}
				const analysis = analyzeAppCapture(cap.baseImg, cap.appImg, edition, app);
				if (!analysis.ok) appFailures++;
				appResults.push({
					edition: edition.id,
					preset: edition.preset,
					app: app.id,
					cmd: app.cmd,
					label: app.label,
					ok: analysis.ok,
					width: cap.appImg.width,
					height: cap.appImg.height,
					captureMs: cap.captureMs,
					pngPath: opts.keepPngs ? appPng : null,
					...analysis,
				});
			}
		}
	}

	if (!opts.keepPngs) {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}

	const validRefEditions = results.filter(
		(r) => r.referenceComparison && r.referenceComparison.validDesktopReference && r.referenceComparison.fullSsim !== null
	);
	const meanFullSsim =
		validRefEditions.length > 0
			? Number(
					(
						validRefEditions.reduce((s, r) => s + r.referenceComparison.fullSsim, 0) /
						validRefEditions.length
					).toFixed(4)
			  )
			: null;

	const report = {
		generatedAt: new Date().toISOString(),
		vibeboxBin: VIBEBOX_BIN,
		totalEditions: results.length,
		passedEditions: results.filter((r) => r.ok).length,
		failedEditions: criticalFailures,
		validReferencesMatched: validRefEditions.length,
		meanValidRefSsim: meanFullSsim,
		editions: results,
		appsEnabled: opts.runApps,
		totalAppChecks: appResults.length,
		passedAppChecks: appResults.filter((r) => r.ok).length,
		failedAppChecks: appFailures,
		apps: appResults,
	};

	fs.writeFileSync(opts.outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');

	if (opts.jsonOnly) {
		process.stdout.write(JSON.stringify(report, null, 2) + '\n');
	} else {
		const headers = [
			'Edition',
			'Preset',
			'Res',
			'Luma/Std',
			'Sobel',
			'Taskbar',
			'Start',
			'Wallp',
			'Text',
			'RefSSIM',
			'TbSSIM',
			'Status',
		];
		const rows = results.map((r) => {
			if (r.error) {
				return [r.edition, r.preset, '-', '-', '-', 'ERR', 'ERR', 'ERR', 'ERR', '-', '-', 'FAIL'];
			}
			const ref = r.referenceComparison;
			let refSsimStr = 'none';
			let tbSsimStr = '-';
			if (ref) {
				refSsimStr = ref.validDesktopReference
					? ref.fullSsim.toFixed(3)
					: `${ref.fullSsim.toFixed(3)}*`;
				if (ref.taskbarSsim !== null) {
					tbSsimStr = ref.validDesktopReference
						? ref.taskbarSsim.toFixed(3)
						: `${ref.taskbarSsim.toFixed(3)}*`;
				}
			}
			const tbLabel = r.taskbar.applicable
				? `${r.taskbar.ok ? 'PASS' : 'FAIL'}(${r.taskbar.detectedHeightPx}px)`
				: r.taskbar.ok
				? 'PASS(n/a)'
				: 'FAIL';

			return [
				r.edition,
				r.preset,
				`${r.width}x${r.height}`,
				`${r.globalMetrics.meanLuma.toFixed(0)}/${r.globalMetrics.lumaStddev.toFixed(0)}`,
				r.globalMetrics.sobelMean.toFixed(1),
				tbLabel,
				r.startControl.ok ? 'PASS' : 'FAIL',
				r.wallpaper.ok ? 'PASS' : 'FAIL',
				r.textSharpness.ok ? 'PASS' : 'FAIL',
				refSsimStr,
				tbSsimStr,
				r.ok ? 'PASS' : 'FAIL',
			];
		});

		console.log('vibeOS Real-OS Screenshot SSIM & Visual Parity Diff Sweep');
		console.log(formatAsciiTable(headers, rows));
		console.log(
			`Summary: ${report.passedEditions}/${report.totalEditions} editions passed | ` +
				`Valid desktop refs matched: ${report.validReferencesMatched} | ` +
				`Mean valid-ref SSIM: ${report.meanValidRefSsim ?? 'n/a'} | ` +
				`Report: ${opts.outPath}`
		);
		if (results.some((r) => r.referenceComparison && !r.referenceComparison.validDesktopReference)) {
			console.log('Note: * marks a dark/blank boot-screen reference PNG on disk (excluded from mean valid-ref SSIM).');
		}

		if (opts.runApps && appResults.length > 0) {
			const appHeaders = [
				'Edition',
				'App',
				'Diff%',
				'DskSSIM',
				'Window',
				'DynRng',
				'Sobel',
				'Text',
				'Clean',
				'Status',
			];
			const appRows = appResults.map((r) => {
				if (r.error) {
					return [r.edition, r.cmd, '-', '-', '-', '-', '-', 'ERR', 'ERR', 'FAIL'];
				}
				return [
					r.edition,
					r.cmd,
					`${r.changedPct.toFixed(1)}%`,
					r.desktopDiffSsim !== null ? r.desktopDiffSsim.toFixed(3) : '-',
					`${r.bbox.w}x${r.bbox.h}`,
					String(r.windowMetrics.dynamicRange),
					r.windowMetrics.sobelMean.toFixed(1),
					r.assertions.textContrastOk ? 'PASS' : 'FAIL',
					r.assertions.noCorruptRegionsOk ? 'PASS' : 'FAIL',
					r.ok ? 'PASS' : 'FAIL',
				];
			});

			console.log('');
			console.log('vibeOS Open-App Visual Parity Sweep');
			console.log(formatAsciiTable(appHeaders, appRows));
			console.log(
				`Apps Summary: ${report.passedAppChecks}/${report.totalAppChecks} app checks passed | ` +
					`Editions: ${new Set(appResults.map((r) => r.edition)).size} | ` +
					`Apps per edition: ${REPRESENTATIVE_APPS.length}`
			);
		}
	}

	process.exit(criticalFailures > 0 || appFailures > 0 ? 1 : 0);
}

main();
