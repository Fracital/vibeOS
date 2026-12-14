#!/usr/bin/env node
// Real-OS-vs-Recomp Side-by-Side Live App Diff Runner.
//
// Runs real emulated Windows OS sessions via `vibebox capture-ui` (Rust engine)
// alongside the native vibeDOS engine (`vibebox run --engine=native`), captures
// matched app screenshots, computes per-app visual parity diagnostics, writes
// side-by-side comparison PNGs (Real OS | vibeDOS Native | Diff Heatmap), and
// emits a ranked JSON gap report at /tmp/real-os-vs-recomp-diff/report.json.
//
// Usage:
//   node tooling/diff-real-os-vs-recomp-apps.mjs
//     [--presets=winxp,tiny7,win2k,tiny11]
//     [--apps=explorer,notepad,calc,taskmgr,mspaint]
//     [--out=/tmp/real-os-vs-recomp-diff]
//     [--vibebox=/home/dev/.local/bin/vibebox]
//     [--per-app-timeout-ms=13000]
//     [--native-timeout-ms=8000]
//     [--budget-ms=36000]
//     [--concurrency=3]

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';

const DEFAULT_PRESETS = ['winxp', 'tiny7', 'win2k', 'tiny11'];
const DEFAULT_APPS = ['explorer', 'notepad', 'calc', 'taskmgr', 'mspaint'];
const DEFAULT_OUT_DIR = '/tmp/real-os-vs-recomp-diff';
const DEFAULT_VIBEBOX = '/home/dev/.local/bin/vibebox';

const APP_SPECS = {
	explorer: { exe: 'explorer.exe', short: 'explorer', searchQuery: 'explorer' },
	notepad: { exe: 'notepad.exe', short: 'notepad', searchQuery: 'notepad' },
	calc: { exe: 'calc.exe', short: 'calc', searchQuery: 'calculator' },
	taskmgr: { exe: 'taskmgr.exe', short: 'taskmgr', searchQuery: 'task manager' },
	mspaint: { exe: 'mspaint.exe', short: 'mspaint', searchQuery: 'paint' },
};

const EDITION_META = {
	win2k: { label: 'Windows 2000', taskbarH: 28, titlebarH: 22, heavy: false },
	winxp: { label: 'Windows XP', taskbarH: 30, titlebarH: 30, heavy: false },
	tiny7: { label: 'Windows 7 (Tiny 7)', taskbarH: 36, titlebarH: 30, heavy: true },
	tiny11: { label: 'Windows 11 (Tiny 11)', taskbarH: 48, titlebarH: 32, heavy: true },
};

function parseArgs(argv) {
	const get = (name, fallback) => {
		const prefix = `--${name}=`;
		const hit = argv.find((a) => a.startsWith(prefix));
		return hit ? hit.slice(prefix.length) : fallback;
	};
	const expandHome = (p) => (p ? resolve(p.replace(/^~/, homedir())) : p);

	const presetsRaw = get('presets', DEFAULT_PRESETS.join(','));
	const appsRaw = get('apps', DEFAULT_APPS.join(','));
	const presets = presetsRaw
		.split(',')
		.map((s) => s.trim().toLowerCase())
		.filter(Boolean);
	const apps = appsRaw
		.split(',')
		.map((s) => s.trim().toLowerCase().replace(/\.exe$/i, ''))
		.filter(Boolean);

	return {
		presets,
		apps,
		outDir: expandHome(get('out', process.env.OUT_DIR || DEFAULT_OUT_DIR)),
		vibeboxBin: get('vibebox', process.env.VIBEBOX_BIN || DEFAULT_VIBEBOX),
		perAppTimeoutMs: Math.max(4000, Number(get('per-app-timeout-ms', '12000')) || 12000),
		nativeTimeoutMs: Math.max(3000, Number(get('native-timeout-ms', '8000')) || 8000),
		budgetMs: Math.max(10000, Number(get('budget-ms', '37000')) || 37000),
		concurrency: Math.max(1, Math.min(5, Number(get('concurrency', '4')) || 4)),
	};
}

function resolveVibeboxBin(explicit) {
	if (explicit && existsSync(explicit)) return explicit;
	const localBin = join(homedir(), '.local', 'bin', 'vibebox');
	if (existsSync(localBin)) return localBin;
	return explicit || 'vibebox';
}

function round2(v) {
	return Math.round(v * 100) / 100;
}

function round3(v) {
	return Math.round(v * 1000) / 1000;
}

function round4(v) {
	return Math.round(v * 10000) / 10000;
}

function pad(str, len, right = false) {
	const s = String(str);
	if (s.length >= len) return s.slice(0, len);
	return right ? s.padStart(len) : s.padEnd(len);
}

// ---------------------------------------------------------------------------
// Preset discovery via `vibebox list`
// ---------------------------------------------------------------------------

function discoverPresets(vibeboxBin) {
	const res = spawnSync(vibeboxBin, ['list'], {
		encoding: 'utf8',
		timeout: 10000,
	});
	if (res.error) {
		throw new Error(`Failed to execute ${vibeboxBin} list: ${res.error.message}`);
	}
	if (res.status !== 0) {
		throw new Error(`${vibeboxBin} list exited with status ${res.status}: ${res.stderr || res.stdout}`);
	}

	const presets = new Map();
	for (const line of (res.stdout || '').split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith('preset')) continue;
		const match = /^([a-z0-9_-]+)\s+(.+?)\s+(remote|[0-9.]+\s+MB)\s+(.+)$/i.exec(trimmed);
		if (!match) continue;
		const id = match[1].toLowerCase();
		const system = match[2].trim();
		const state = match[3].trim();
		const disk = match[4].trim();
		presets.set(id, {
			id,
			system,
			state,
			disk,
			isLocal: state.toLowerCase() !== 'remote',
		});
	}
	return presets;
}

// ---------------------------------------------------------------------------
// Pure-Node PNG decoder and encoder (RGBA, using node:zlib)
// ---------------------------------------------------------------------------

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function decodePng(filePath) {
	const buffer = readFileSync(filePath);
	if (buffer.length < 24 || !buffer.subarray(0, 8).equals(PNG_SIG)) {
		throw new Error(`Invalid PNG signature in ${filePath}`);
	}

	let offset = 8;
	let width = 0;
	let height = 0;
	let bitDepth = 0;
	let colorType = 0;
	let palette = null;
	let trns = null;
	const idatChunks = [];

	while (offset + 12 <= buffer.length) {
		const length = buffer.readUInt32BE(offset);
		const type = buffer.toString('ascii', offset + 4, offset + 8);
		const data = buffer.subarray(offset + 8, offset + 8 + length);
		if (type === 'IHDR') {
			width = data.readUInt32BE(0);
			height = data.readUInt32BE(4);
			bitDepth = data[8];
			colorType = data[9];
			if (bitDepth !== 8 || data[12] !== 0) {
				throw new Error(`Unsupported PNG format in ${filePath} (bitDepth=${bitDepth}, interlace=${data[12]})`);
			}
		} else if (type === 'PLTE') {
			palette = data;
		} else if (type === 'tRNS') {
			trns = data;
		} else if (type === 'IDAT') {
			idatChunks.push(data);
		} else if (type === 'IEND') {
			break;
		}
		offset += 12 + length;
	}

	let bpp = 0;
	if (colorType === 0) bpp = 1;
	else if (colorType === 2) bpp = 3;
	else if (colorType === 3) bpp = 1;
	else if (colorType === 4) bpp = 2;
	else if (colorType === 6) bpp = 4;
	else throw new Error(`Unsupported PNG colorType=${colorType} in ${filePath}`);

	const raw = inflateSync(Buffer.concat(idatChunks));
	const stride = width * bpp;
	const out = new Uint8Array(width * height * 4);
	const prev = new Uint8Array(stride);
	const line = new Uint8Array(stride);

	for (let y = 0; y < height; y++) {
		const rowStart = y * (stride + 1);
		const filter = raw[rowStart];
		for (let x = 0; x < stride; x++) {
			const a = x >= bpp ? line[x - bpp] : 0;
			const b = prev[x];
			const c = x >= bpp ? prev[x - bpp] : 0;
			let val = raw[rowStart + 1 + x];
			if (filter === 1) val += a;
			else if (filter === 2) val += b;
			else if (filter === 3) val += (a + b) >> 1;
			else if (filter === 4) {
				const p = a + b - c;
				const pa = Math.abs(p - a);
				const pb = Math.abs(p - b);
				const pc = Math.abs(p - c);
				val += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
			}
			line[x] = val & 0xff;
		}

		for (let x = 0; x < width; x++) {
			const dst = (y * width + x) * 4;
			if (colorType === 6) {
				const s = x * 4;
				out[dst] = line[s];
				out[dst + 1] = line[s + 1];
				out[dst + 2] = line[s + 2];
				out[dst + 3] = line[s + 3];
			} else if (colorType === 2) {
				const s = x * 3;
				out[dst] = line[s];
				out[dst + 1] = line[s + 1];
				out[dst + 2] = line[s + 2];
				out[dst + 3] = 255;
			} else if (colorType === 0) {
				const g = line[x];
				out[dst] = g;
				out[dst + 1] = g;
				out[dst + 2] = g;
				out[dst + 3] = 255;
			} else if (colorType === 4) {
				const s = x * 2;
				const g = line[s];
				out[dst] = g;
				out[dst + 1] = g;
				out[dst + 2] = g;
				out[dst + 3] = line[s + 1];
			} else if (colorType === 3) {
				const idx = line[x];
				out[dst] = palette ? palette[idx * 3] : 0;
				out[dst + 1] = palette ? palette[idx * 3 + 1] : 0;
				out[dst + 2] = palette ? palette[idx * 3 + 2] : 0;
				out[dst + 3] = trns && idx < trns.length ? trns[idx] : 255;
			}
		}
		prev.set(line);
	}

	return { width, height, data: out };
}

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) {
			c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
		table[n] = c >>> 0;
	}
	return table;
})();

function crc32(buf) {
	let c = 0xffffffff;
	for (let i = 0; i < buf.length; i++) {
		c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
	}
	return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
	const lenBuf = Buffer.alloc(4);
	lenBuf.writeUInt32BE(data.length, 0);
	const typeBuf = Buffer.from(type, 'ascii');
	const crcBuf = Buffer.alloc(4);
	crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
	return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, rgba) {
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8;
	ihdr[9] = 6;
	ihdr[10] = 0;
	ihdr[11] = 0;
	ihdr[12] = 0;

	const stride = width * 4;
	const raw = Buffer.alloc(height * (stride + 1));
	for (let y = 0; y < height; y++) {
		const dst = y * (stride + 1);
		raw[dst] = 0;
		const src = y * stride;
		raw.set(rgba.subarray(src, src + stride), dst + 1);
	}

	const idat = deflateSync(raw, { level: 6 });
	return Buffer.concat([
		PNG_SIG,
		pngChunk('IHDR', ihdr),
		pngChunk('IDAT', idat),
		pngChunk('IEND', Buffer.alloc(0)),
	]);
}

function cropRgba(img, rect) {
	const x0 = Math.max(0, Math.min(img.width - 1, Math.floor(rect[0])));
	const y0 = Math.max(0, Math.min(img.height - 1, Math.floor(rect[1])));
	const w = Math.max(1, Math.min(img.width - x0, Math.floor(rect[2])));
	const h = Math.max(1, Math.min(img.height - y0, Math.floor(rect[3])));
	const out = new Uint8Array(w * h * 4);
	for (let y = 0; y < h; y++) {
		const srcOff = ((y0 + y) * img.width + x0) * 4;
		const dstOff = y * w * 4;
		out.set(img.data.subarray(srcOff, srcOff + w * 4), dstOff);
	}
	return { width: w, height: h, data: out };
}

function resizeBilinear(img, dstW, dstH) {
	if (img.width === dstW && img.height === dstH) return img;
	const out = new Uint8Array(dstW * dstH * 4);
	const scaleX = img.width / dstW;
	const scaleY = img.height / dstH;
	const src = img.data;
	const srcW = img.width;
	const srcH = img.height;

	for (let y = 0; y < dstH; y++) {
		const fy = (y + 0.5) * scaleY - 0.5;
		const y0 = Math.max(0, Math.min(srcH - 1, Math.floor(fy)));
		const y1 = Math.max(0, Math.min(srcH - 1, y0 + 1));
		const wy = Math.max(0, Math.min(1, fy - y0));
		const wy0 = 1 - wy;

		for (let x = 0; x < dstW; x++) {
			const fx = (x + 0.5) * scaleX - 0.5;
			const x0 = Math.max(0, Math.min(srcW - 1, Math.floor(fx)));
			const x1 = Math.max(0, Math.min(srcW - 1, x0 + 1));
			const wx = Math.max(0, Math.min(1, fx - x0));
			const wx0 = 1 - wx;

			const i00 = (y0 * srcW + x0) * 4;
			const i10 = (y0 * srcW + x1) * 4;
			const i01 = (y1 * srcW + x0) * 4;
			const i11 = (y1 * srcW + x1) * 4;
			const dst = (y * dstW + x) * 4;

			for (let c = 0; c < 4; c++) {
				const top = src[i00 + c] * wx0 + src[i10 + c] * wx;
				const bot = src[i01 + c] * wx0 + src[i11 + c] * wx;
				out[dst + c] = Math.round(top * wy0 + bot * wy);
			}
		}
	}
	return { width: dstW, height: dstH, data: out };
}

// ---------------------------------------------------------------------------
// Tiny 5x7 bitmap font for side-by-side PNG headers
// ---------------------------------------------------------------------------

const FONT_5X7 = {
	' ': [0, 0, 0, 0, 0, 0, 0],
	'-': [0, 0, 0, 31, 0, 0, 0],
	'.': [0, 0, 0, 0, 0, 12, 12],
	':': [0, 12, 12, 0, 12, 12, 0],
	'(': [2, 4, 8, 8, 8, 4, 2],
	')': [8, 4, 2, 2, 2, 4, 8],
	'/': [1, 2, 4, 4, 8, 16, 0],
	'%': [25, 26, 4, 4, 11, 19, 0],
	'0': [14, 17, 19, 21, 25, 17, 14],
	'1': [4, 12, 4, 4, 4, 4, 14],
	'2': [14, 17, 1, 6, 8, 16, 31],
	'3': [14, 17, 1, 6, 1, 17, 14],
	'4': [2, 6, 10, 18, 31, 2, 2],
	'5': [31, 16, 30, 1, 1, 17, 14],
	'6': [6, 8, 16, 30, 17, 17, 14],
	'7': [31, 1, 2, 4, 8, 8, 8],
	'8': [14, 17, 17, 14, 17, 17, 14],
	'9': [14, 17, 17, 15, 1, 2, 12],
	A: [14, 17, 17, 31, 17, 17, 17],
	B: [30, 17, 17, 30, 17, 17, 30],
	C: [14, 17, 16, 16, 16, 17, 14],
	D: [28, 18, 17, 17, 17, 18, 28],
	E: [31, 16, 16, 30, 16, 16, 31],
	F: [31, 16, 16, 30, 16, 16, 16],
	G: [14, 17, 16, 23, 17, 17, 15],
	H: [17, 17, 17, 31, 17, 17, 17],
	I: [14, 4, 4, 4, 4, 4, 14],
	J: [7, 2, 2, 2, 2, 18, 12],
	K: [17, 18, 20, 24, 20, 18, 17],
	L: [16, 16, 16, 16, 16, 16, 31],
	M: [17, 27, 21, 21, 17, 17, 17],
	N: [17, 25, 21, 19, 17, 17, 17],
	O: [14, 17, 17, 17, 17, 17, 14],
	P: [30, 17, 17, 30, 16, 16, 16],
	Q: [14, 17, 17, 17, 21, 18, 13],
	R: [30, 17, 17, 30, 20, 18, 17],
	S: [15, 16, 16, 14, 1, 1, 30],
	T: [31, 4, 4, 4, 4, 4, 4],
	U: [17, 17, 17, 17, 17, 17, 14],
	V: [17, 17, 17, 17, 17, 10, 4],
	W: [17, 17, 17, 21, 21, 27, 17],
	X: [17, 17, 10, 4, 10, 17, 17],
	Y: [17, 17, 10, 4, 4, 4, 4],
	Z: [31, 1, 2, 4, 8, 16, 31],
};

function drawTextRgba(rgba, width, height, text, x0, y0, r, g, b) {
	const upper = String(text).toUpperCase();
	let cursorX = x0;
	for (let i = 0; i < upper.length; i++) {
		const glyph = FONT_5X7[upper[i]] || FONT_5X7[' '];
		for (let row = 0; row < 7; row++) {
			const py = y0 + row;
			if (py < 0 || py >= height) continue;
			const bits = glyph[row];
			for (let col = 0; col < 5; col++) {
				if ((bits & (1 << (4 - col))) === 0) continue;
				const px = cursorX + col;
				if (px < 0 || px >= width) continue;
				const o = (py * width + px) * 4;
				rgba[o] = r;
				rgba[o + 1] = g;
				rgba[o + 2] = b;
				rgba[o + 3] = 255;
			}
		}
		cursorX += 6;
		if (cursorX >= width - 4) break;
	}
}

function heatColor(diff0to255) {
	// Smooth perceptual heatmap: dark navy -> cyan -> yellow -> red -> magenta
	const t = Math.max(0, Math.min(1, diff0to255 / 140));
	if (t < 0.25) {
		const u = t / 0.25;
		return [Math.round(12 * (1 - u)), Math.round(24 + 140 * u), Math.round(48 + 180 * u)];
	}
	if (t < 0.5) {
		const u = (t - 0.25) / 0.25;
		return [Math.round(240 * u), Math.round(164 + 80 * u), Math.round(228 * (1 - u))];
	}
	if (t < 0.8) {
		const u = (t - 0.5) / 0.3;
		return [Math.round(240 + 15 * u), Math.round(244 * (1 - u)), Math.round(20 * u)];
	}
	const u = (t - 0.8) / 0.2;
	return [255, Math.round(40 * u), Math.round(20 + 215 * u)];
}

function writeSideBySideComparePng(outPath, emuImg, nativeAligned, edition, app, overallMetrics) {
	const pw = emuImg.width;
	const ph = emuImg.height;
	const gap = 2;
	const headerH = 20;
	const totalW = pw * 3 + gap * 2;
	const totalH = headerH + ph;
	const out = new Uint8Array(totalW * totalH * 4);

	// Dark slate background for header and dividers
	for (let i = 0; i < totalW * totalH; i++) {
		const o = i * 4;
		out[o] = 24;
		out[o + 1] = 28;
		out[o + 2] = 36;
		out[o + 3] = 255;
	}

	// Copy left (Real OS), middle (Native), right (Diff Heatmap)
	for (let y = 0; y < ph; y++) {
		const dstY = headerH + y;
		for (let x = 0; x < pw; x++) {
			const si = (y * pw + x) * 4;
			const ar = emuImg.data[si];
			const ag = emuImg.data[si + 1];
			const ab = emuImg.data[si + 2];
			const br = nativeAligned.data[si];
			const bg = nativeAligned.data[si + 1];
			const bb = nativeAligned.data[si + 2];

			// Left: Real OS
			const d0 = (dstY * totalW + x) * 4;
			out[d0] = ar;
			out[d0 + 1] = ag;
			out[d0 + 2] = ab;
			out[d0 + 3] = 255;

			// Middle: Native vibeDOS
			const d1 = (dstY * totalW + (pw + gap + x)) * 4;
			out[d1] = br;
			out[d1 + 1] = bg;
			out[d1 + 2] = bb;
			out[d1 + 3] = 255;

			// Right: Heatmap
			const diffMag = (Math.abs(ar - br) + Math.abs(ag - bg) + Math.abs(ab - bb)) / 3;
			const [hr, hg, hb] = heatColor(diffMag);
			const d2 = (dstY * totalW + (pw * 2 + gap * 2 + x)) * 4;
			out[d2] = hr;
			out[d2 + 1] = hg;
			out[d2 + 2] = hb;
			out[d2 + 3] = 255;
		}
	}

	// Header labels
	drawTextRgba(out, totalW, totalH, `REAL OS (${edition}/${app})`, 6, 6, 170, 225, 255);
	drawTextRgba(out, totalW, totalH, `VIBEDOS NATIVE`, pw + gap + 6, 6, 170, 255, 190);
	drawTextRgba(
		out,
		totalW,
		totalH,
		`DIFF SSIM:${overallMetrics.ssimPct.toFixed(1)}% MAE:${overallMetrics.maePct.toFixed(1)}%`,
		pw * 2 + gap * 2 + 6,
		6,
		255,
		215,
		140
	);

	writeFileSync(outPath, encodePngRgba(totalW, totalH, out));
}

// ---------------------------------------------------------------------------
// Color science and perceptual metrics (SSIM, MAE, Delta-E, Crispness, Font)
// ---------------------------------------------------------------------------

function rgbToHex(r, g, b) {
	const h = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
	return `#${h(r)}${h(g)}${h(b)}`;
}

const SRGB_TO_LIN = new Float64Array(256);
for (let i = 0; i < 256; i++) {
	const s = i / 255;
	SRGB_TO_LIN[i] = s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function rgbToLabFast(r, g, b) {
	const rl = SRGB_TO_LIN[r & 255];
	const gl = SRGB_TO_LIN[g & 255];
	const bl = SRGB_TO_LIN[b & 255];

	const x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047;
	const y = rl * 0.2126729 + gl * 0.7151522 + bl * 0.0721750;
	const z = (rl * 0.0193339 + gl * 0.1191920 + bl * 0.9503041) / 1.08883;

	const fx = x > 0.008856 ? Math.cbrt(x) : 7.787 * x + 16 / 116;
	const fy = y > 0.008856 ? Math.cbrt(y) : 7.787 * y + 16 / 116;
	const fz = z > 0.008856 ? Math.cbrt(z) : 7.787 * z + 16 / 116;
	return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function clampRegion(rect, width, height) {
	const x = Math.max(0, Math.min(width - 1, Math.floor(rect.x)));
	const y = Math.max(0, Math.min(height - 1, Math.floor(rect.y)));
	const w = Math.max(1, Math.min(width - x, Math.floor(rect.w)));
	const h = Math.max(1, Math.min(height - y, Math.floor(rect.h)));
	return { x, y, w, h };
}

function computeRegionMetrics(imgA, imgB, rawRect) {
	const rect = clampRegion(rawRect, imgA.width, imgA.height);
	const { x: rx, y: ry, w: rw, h: rh } = rect;
	const strideW = imgA.width;
	const a = imgA.data;
	const b = imgB.data;
	const n = rw * rh;

	const lumA = new Float64Array(n);
	const lumB = new Float64Array(n);
	let sumAbs = 0;
	let sumSq = 0;
	let sumDeltaE = 0;
	let deltaESamples = 0;
	let diffOver16 = 0;
	let rA = 0;
	let gA = 0;
	let bA = 0;
	let rB = 0;
	let gB = 0;
	let bB = 0;

	// Subsample Delta-E slightly on huge regions while keeping exact pixel precision on normal apps.
	const deStride = n > 120000 ? 2 : 1;

	for (let dy = 0; dy < rh; dy++) {
		const rowOffset = (ry + dy) * strideW + rx;
		const localRow = dy * rw;
		for (let dx = 0; dx < rw; dx++) {
			const idx = (rowOffset + dx) * 4;
			const ar = a[idx];
			const ag = a[idx + 1];
			const ab = a[idx + 2];
			const br = b[idx];
			const bg = b[idx + 1];
			const bb = b[idx + 2];

			const dr = Math.abs(ar - br);
			const dg = Math.abs(ag - bg);
			const db = Math.abs(ab - bb);
			sumAbs += dr + dg + db;
			sumSq += dr * dr + dg * dg + db * db;
			if (Math.max(dr, dg, db) > 16) diffOver16++;

			rA += ar;
			gA += ag;
			bA += ab;
			rB += br;
			gB += bg;
			bB += bb;

			lumA[localRow + dx] = 0.299 * ar + 0.587 * ag + 0.114 * ab;
			lumB[localRow + dx] = 0.299 * br + 0.587 * bg + 0.114 * bb;

			if (deStride === 1 || ((dx + dy) & 1) === 0) {
				const [l1, a1, b1] = rgbToLabFast(ar, ag, ab);
				const [l2, a2, b2] = rgbToLabFast(br, bg, bb);
				const dl = l1 - l2;
				const da = a1 - a2;
				const db2 = b1 - b2;
				sumDeltaE += Math.sqrt(dl * dl + da * da + db2 * db2);
				deltaESamples++;
			}
		}
	}

	// 8x8 windowed Rec. 601 luma SSIM
	const C1 = 6.5025;
	const C2 = 58.5225;
	const win = 8;
	const stepY = rh < win ? rh : win;
	const stepX = rw < win ? rw : win;
	let ssimSum = 0;
	let winCount = 0;

	for (let wy = 0; wy < rh; wy += stepY) {
		const bh = Math.min(stepY, rh - wy);
		if (bh < 2 && rh >= 2) continue;
		for (let wx = 0; wx < rw; wx += stepX) {
			const bw = Math.min(stepX, rw - wx);
			if (bw < 2 && rw >= 2) continue;
			const count = bw * bh;
			let meanA = 0;
			let meanB = 0;
			for (let iy = 0; iy < bh; iy++) {
				const off = (wy + iy) * rw + wx;
				for (let ix = 0; ix < bw; ix++) {
					meanA += lumA[off + ix];
					meanB += lumB[off + ix];
				}
			}
			meanA /= count;
			meanB /= count;

			let varA = 0;
			let varB = 0;
			let cov = 0;
			for (let iy = 0; iy < bh; iy++) {
				const off = (wy + iy) * rw + wx;
				for (let ix = 0; ix < bw; ix++) {
					const da = lumA[off + ix] - meanA;
					const db = lumB[off + ix] - meanB;
					varA += da * da;
					varB += db * db;
					cov += da * db;
				}
			}
			const denom = count > 1 ? count - 1 : 1;
			varA /= denom;
			varB /= denom;
			cov /= denom;

			const num = (2 * meanA * meanB + C1) * (2 * cov + C2);
			const den = (meanA * meanA + meanB * meanB + C1) * (varA + varB + C2);
			ssimSum += den > 0 ? num / den : 1;
			winCount++;
		}
	}

	const ssim = winCount > 0 ? ssimSum / winCount : 0;
	const maeRaw = sumAbs / Math.max(1, n * 3);
	const maePct = (maeRaw / 255) * 100;
	const mse = sumSq / Math.max(1, n * 3);
	const psnrDb = mse > 0 ? 10 * Math.log10((255 * 255) / mse) : 99.99;
	const meanPixelDeltaE = deltaESamples > 0 ? sumDeltaE / deltaESamples : 0;
	const [ml1, ma1, mb1] = rgbToLabFast(Math.round(rA / n), Math.round(gA / n), Math.round(bA / n));
	const [ml2, ma2, mb2] = rgbToLabFast(Math.round(rB / n), Math.round(gB / n), Math.round(bB / n));
	const meanColorDeltaE = Math.sqrt((ml1 - ml2) ** 2 + (ma1 - ma2) ** 2 + (mb1 - mb2) ** 2);

	return {
		rect,
		ssim: round4(ssim),
		ssimPct: round2(ssim * 100),
		maePct: round2(maePct),
		maeRaw: round2(maeRaw),
		deltaE: round2(meanPixelDeltaE),
		meanColorDeltaE: round2(meanColorDeltaE),
		psnrDb: round2(psnrDb),
		diffPixelsOver16Pct: round2((diffOver16 / Math.max(1, n)) * 100),
		emuMeanHex: rgbToHex(rA / n, gA / n, bA / n),
		nativeMeanHex: rgbToHex(rB / n, gB / n, bB / n),
	};
}

function buildLumaPlane(img) {
	const n = img.width * img.height;
	const luma = new Float32Array(n);
	const d = img.data;
	for (let i = 0; i < n; i++) {
		const o = i * 4;
		luma[i] = 0.299 * d[o] + 0.587 * d[o + 1] + 0.114 * d[o + 2];
	}
	return luma;
}

// Measures edge gradient sharpness along window chrome borders and titlebar seam.
function measureBorderCrispness(img, luma, titlebarH) {
	const w = img.width;
	const h = img.height;
	if (w < 12 || h < 12) return { edgeSharpness: 0, strongEdgeRatio: 0 };

	let gradSum = 0;
	let strongCount = 0;
	let sampleCount = 0;

	const sampleGrad = (x, y) => {
		if (x <= 0 || x >= w - 1 || y <= 0 || y >= h - 1) return;
		const idx = y * w + x;
		const gx = Math.abs(luma[idx + 1] - luma[idx - 1]) * 0.5;
		const gy = Math.abs(luma[idx + w] - luma[idx - w]) * 0.5;
		const g = Math.sqrt(gx * gx + gy * gy);
		gradSum += g;
		if (g >= 20) strongCount++;
		sampleCount++;
	};

	const band = 4;
	// Top and bottom chrome strips + titlebar bottom seam
	for (let x = 1; x < w - 1; x++) {
		for (let dy = 1; dy <= band; dy++) {
			sampleGrad(x, dy);
			sampleGrad(x, h - 1 - dy);
		}
		if (titlebarH > 4 && titlebarH < h - 4) {
			for (let dy = -2; dy <= 2; dy++) {
				sampleGrad(x, titlebarH + dy);
			}
		}
	}
	// Left and right chrome borders
	for (let y = band + 1; y < h - band - 1; y++) {
		for (let dx = 1; dx <= band; dx++) {
			sampleGrad(dx, y);
			sampleGrad(w - 1 - dx, y);
		}
	}

	return {
		edgeSharpness: sampleCount > 0 ? round2(gradSum / sampleCount) : 0,
		strongEdgeRatio: sampleCount > 0 ? round4(strongCount / sampleCount) : 0,
	};
}

// Estimates dominant background luminance (histogram mode in 4-unit bins) + mean luminance.
function measureBackgroundLuminance(img, luma, rect) {
	const r = clampRegion(rect, img.width, img.height);
	const bins = new Int32Array(64);
	const binR = new Float64Array(64);
	const binG = new Float64Array(64);
	const binB = new Float64Array(64);
	let sumL = 0;
	let count = 0;

	for (let dy = 0; dy < r.h; dy++) {
		const row = (r.y + dy) * img.width + r.x;
		for (let dx = 0; dx < r.w; dx++) {
			const idx = row + dx;
			const l = luma[idx];
			const bin = Math.max(0, Math.min(63, Math.floor(l / 4)));
			bins[bin]++;
			const o = idx * 4;
			binR[bin] += img.data[o];
			binG[bin] += img.data[o + 1];
			binB[bin] += img.data[o + 2];
			sumL += l;
			count++;
		}
	}

	let bestBin = 0;
	for (let i = 1; i < 64; i++) {
		if (bins[i] > bins[bestBin]) bestBin = i;
	}
	const bc = Math.max(1, bins[bestBin]);
	const domR = binR[bestBin] / bc;
	const domG = binG[bestBin] / bc;
	const domB = binB[bestBin] / bc;
	const dominantLuma = 0.299 * domR + 0.587 * domG + 0.114 * domB;

	return {
		dominantLuma: round2(dominantLuma),
		meanLuma: round2(sumL / Math.max(1, count)),
		dominantHex: rgbToHex(domR, domG, domB),
		dominantCoveragePct: round2((bins[bestBin] / Math.max(1, count)) * 100),
	};
}

// High-frequency text/stroke contrast estimator.
// Detects thin 1-2px stroke pixels (high 1px Laplacian + strong local contrast)
// and computes sharpness index + stroke contrast to distinguish crisp ClearType/1-bit
// text from soft/blurry rendering.
function measureTextContrast(img, luma, rect) {
	const r = clampRegion(rect, img.width, img.height);
	const w = img.width;
	const h = img.height;
	const lapValues = [];
	let strokeContrastSum = 0;
	let strokePixels = 0;
	let sampled = 0;

	const y0 = Math.max(1, r.y);
	const y1 = Math.min(h - 2, r.y + r.h - 1);
	const x0 = Math.max(1, r.x);
	const x1 = Math.min(w - 2, r.x + r.w - 1);

	for (let y = y0; y <= y1; y++) {
		const row = y * w;
		for (let x = x0; x <= x1; x++) {
			const idx = row + x;
			const c = luma[idx];
			const l = luma[idx - 1];
			const ri = luma[idx + 1];
			const u = luma[idx - w];
			const d = luma[idx + w];

			const maxStep = Math.max(Math.abs(c - l), Math.abs(c - ri), Math.abs(c - u), Math.abs(c - d));
			const lap = Math.abs(4 * c - (l + ri + u + d)) * 0.25;
			sampled++;

			if (maxStep >= 24) {
				lapValues.push(lap);
				// Thin stroke check: opposite neighbors bracket the center pixel or form a 1-2px ridge
				const horizRidge = (c - l) * (c - ri) > 0 && Math.abs(c - (l + ri) * 0.5) >= 18;
				const vertRidge = (c - u) * (c - d) > 0 && Math.abs(c - (u + d) * 0.5) >= 18;
				if (horizRidge || vertRidge) {
					strokeContrastSum += maxStep;
					strokePixels++;
				}
			}
		}
	}

	if (lapValues.length === 0) {
		return {
			sharpnessIndex: 0,
			strokeContrast: 0,
			strokeDensityPct: 0,
			highFreqPixelCount: 0,
		};
	}

	lapValues.sort((a, b) => a - b);
	// Mean of top 25% high-frequency Laplacian responses captures peak text crispness
	const topStart = Math.floor(lapValues.length * 0.75);
	let topSum = 0;
	for (let i = topStart; i < lapValues.length; i++) topSum += lapValues[i];
	const sharpnessIndex = topSum / Math.max(1, lapValues.length - topStart);
	const strokeContrast = strokePixels > 0 ? strokeContrastSum / strokePixels : sharpnessIndex;

	return {
		sharpnessIndex: round2(sharpnessIndex),
		strokeContrast: round2(strokeContrast),
		strokeDensityPct: round3((strokePixels / Math.max(1, sampled)) * 100),
		highFreqPixelCount: lapValues.length,
	};
}

// ---------------------------------------------------------------------------
// Window diff extraction and visual control-count estimation
// ---------------------------------------------------------------------------

function taskbarHeightForPreset(preset) {
	return EDITION_META[preset]?.taskbarH ?? 30;
}

function titlebarHeightForPreset(preset, winH) {
	const base = EDITION_META[preset]?.titlebarH ?? 28;
	return Math.max(14, Math.min(base, Math.floor(winH * 0.3)));
}

function extractWindowRect(baseImg, appImg, preset) {
	const w = Math.min(baseImg.width, appImg.width);
	const h = Math.min(baseImg.height, appImg.height);
	const workH = Math.max(32, h - taskbarHeightForPreset(preset));

	const rowCounts = new Int32Array(workH);
	const colCounts = new Int32Array(w);
	let changedPixels = 0;

	for (let y = 0; y < workH; y++) {
		const rowA = y * baseImg.width * 4;
		const rowB = y * appImg.width * 4;
		for (let x = 0; x < w; x++) {
			const ia = rowA + x * 4;
			const ib = rowB + x * 4;
			const diff =
				Math.abs(baseImg.data[ia] - appImg.data[ib]) +
				Math.abs(baseImg.data[ia + 1] - appImg.data[ib + 1]) +
				Math.abs(baseImg.data[ia + 2] - appImg.data[ib + 2]);
			if (diff > 24) {
				rowCounts[y]++;
				colCounts[x]++;
				changedPixels++;
			}
		}
	}

	if (changedPixels < 600) {
		return { rect: null, changedPixels };
	}

	const minSpan = 12;
	let minY = -1;
	let maxY = -1;
	for (let y = 0; y < workH; y++) {
		if (rowCounts[y] >= minSpan) {
			if (minY === -1) minY = y;
			maxY = y;
		}
	}
	let minX = -1;
	let maxX = -1;
	for (let x = 0; x < w; x++) {
		if (colCounts[x] >= minSpan) {
			if (minX === -1) minX = x;
			maxX = x;
		}
	}

	if (minX < 0 || minY < 0 || maxX - minX < 32 || maxY - minY < 32) {
		return { rect: null, changedPixels };
	}

	return {
		rect: [minX, minY, maxX - minX + 1, maxY - minY + 1],
		changedPixels,
	};
}

function estimateControlCount(img, luma) {
	const w = img.width;
	const h = img.height;
	if (w < 40 || h < 40) {
		return { total: 0, captionButtons: 0, clientControls: 0, horizontalDividers: 0, verticalDividers: 0 };
	}

	const capY0 = Math.min(4, h - 1);
	const capY1 = Math.min(26, h);
	const capX0 = Math.max(0, Math.floor(w * 0.65));
	let captionButtons = 0;
	let inButton = false;
	let runW = 0;
	for (let x = capX0; x < w - 3; x++) {
		let colEdges = 0;
		for (let y = capY0 + 1; y < capY1 - 1; y++) {
			const gx = Math.abs(luma[y * w + x] - luma[y * w + x - 1]);
			const gy = Math.abs(luma[y * w + x] - luma[(y - 1) * w + x]);
			if (gx > 22 || gy > 22) colEdges++;
		}
		if (colEdges >= 3) {
			if (!inButton) {
				inButton = true;
				runW = 1;
			} else {
				runW++;
			}
		} else {
			if (inButton && runW >= 10 && runW <= 48) captionButtons++;
			inButton = false;
			runW = 0;
		}
	}
	if (inButton && runW >= 10 && runW <= 48) captionButtons++;
	captionButtons = Math.min(4, captionButtons);

	const clientY0 = Math.min(28, h - 1);
	const clientY1 = Math.max(clientY0 + 1, h - 4);
	const clientX0 = 4;
	const clientX1 = Math.max(clientX0 + 1, w - 4);
	const clientW = clientX1 - clientX0;
	const clientH = clientY1 - clientY0;

	let horizontalDividers = 0;
	let lastHDiv = -10;
	for (let y = clientY0 + 1; y < clientY1 - 1; y++) {
		let strong = 0;
		for (let x = clientX0; x < clientX1; x++) {
			if (Math.abs(luma[y * w + x] - luma[(y - 1) * w + x]) > 20) strong++;
		}
		if (strong > clientW * 0.55 && y - lastHDiv >= 8) {
			horizontalDividers++;
			lastHDiv = y;
		}
	}

	let verticalDividers = 0;
	let lastVDiv = -10;
	for (let x = clientX0 + 1; x < clientX1 - 1; x++) {
		let strong = 0;
		for (let y = clientY0; y < clientY1; y++) {
			if (Math.abs(luma[y * w + x] - luma[y * w + x - 1]) > 20) strong++;
		}
		if (strong > clientH * 0.45 && x - lastVDiv >= 8) {
			verticalDividers++;
			lastVDiv = x;
		}
	}

	const cell = 4;
	const gw = Math.max(1, Math.floor(clientW / cell));
	const gh = Math.max(1, Math.floor(clientH / cell));
	const edgeGrid = new Uint8Array(gw * gh);

	for (let gy = 0; gy < gh; gy++) {
		for (let gx = 0; gx < gw; gx++) {
			let hEdge = 0;
			let vEdge = 0;
			const py0 = clientY0 + gy * cell;
			const px0 = clientX0 + gx * cell;
			for (let dy = 0; dy < cell; dy++) {
				const py = py0 + dy;
				if (py <= 0 || py >= h - 1) continue;
				for (let dx = 0; dx < cell; dx++) {
					const px = px0 + dx;
					if (px <= 0 || px >= w - 1) continue;
					const idx = py * w + px;
					if (Math.abs(luma[idx] - luma[idx - w]) > 24) hEdge++;
					if (Math.abs(luma[idx] - luma[idx - 1]) > 24) vEdge++;
				}
			}
			if (hEdge >= 3 || vEdge >= 3) edgeGrid[gy * gw + gx] = 1;
		}
	}

	const visited = new Uint8Array(gw * gh);
	const queue = new Int32Array(gw * gh);
	let clientControls = 0;

	for (let gy = 0; gy < gh; gy++) {
		for (let gx = 0; gx < gw; gx++) {
			const start = gy * gw + gx;
			if (visited[start] || edgeGrid[start] !== 0) continue;
			let head = 0;
			let tail = 0;
			queue[tail++] = start;
			visited[start] = 1;

			let minX = gx;
			let maxX = gx;
			let minY = gy;
			let maxY = gy;
			let area = 0;
			let borderTouches = 0;
			let touchesEdge = 0;

			while (head < tail) {
				const cur = queue[head++];
				const cx = cur % gw;
				const cy = (cur - cx) / gw;
				area++;
				if (cx < minX) minX = cx;
				if (cx > maxX) maxX = cx;
				if (cy < minY) minY = cy;
				if (cy > maxY) maxY = cy;
				if (cx === 0 || cy === 0 || cx === gw - 1 || cy === gh - 1) borderTouches++;

				const nbrs = [
					cx > 0 ? cur - 1 : -1,
					cx + 1 < gw ? cur + 1 : -1,
					cy > 0 ? cur - gw : -1,
					cy + 1 < gh ? cur + gw : -1,
				];
				for (const nb of nbrs) {
					if (nb < 0) continue;
					if (edgeGrid[nb] === 1) {
						touchesEdge++;
					} else if (!visited[nb]) {
						visited[nb] = 1;
						queue[tail++] = nb;
					}
				}
			}

			const bwPx = (maxX - minX + 1) * cell;
			const bhPx = (maxY - minY + 1) * cell;
			const bboxArea = (maxX - minX + 1) * (maxY - minY + 1);
			const fillRatio = area / Math.max(1, bboxArea);
			const isWindowBackdrop = borderTouches > (gw + gh) * 0.4 && bwPx > clientW * 0.85 && bhPx > clientH * 0.85;
			if (!isWindowBackdrop && bwPx >= 12 && bhPx >= 12 && touchesEdge >= 4 && fillRatio >= 0.45) {
				clientControls++;
			}
		}
	}

	return {
		total: captionButtons + clientControls,
		captionButtons,
		clientControls,
		horizontalDividers,
		verticalDividers,
	};
}

function computeRectIou(a, b) {
	if (!a || !b) return 0;
	const ix = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
	const iy = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
	const inter = ix * iy;
	const union = a[2] * a[3] + b[2] * b[3] - inter;
	return union > 0 ? round4(inter / union) : 0;
}

function compareGeometry(emuRect, nativeRect) {
	if (!emuRect || !nativeRect) return null;
	const emuAspect = emuRect[2] / Math.max(1, emuRect[3]);
	const natAspect = nativeRect[2] / Math.max(1, nativeRect[3]);
	return {
		emuRect,
		nativeRect,
		widthDelta: nativeRect[2] - emuRect[2],
		heightDelta: nativeRect[3] - emuRect[3],
		widthRatio: round4(nativeRect[2] / Math.max(1, emuRect[2])),
		heightRatio: round4(nativeRect[3] / Math.max(1, emuRect[3])),
		areaRatio: round4((nativeRect[2] * nativeRect[3]) / Math.max(1, emuRect[2] * emuRect[3])),
		emuAspectRatio: round4(emuAspect),
		nativeAspectRatio: round4(natAspect),
		aspectRatioDelta: round4(natAspect - emuAspect),
		screenIou: computeRectIou(emuRect, nativeRect),
	};
}

// ---------------------------------------------------------------------------
// Native engine launch steps
// ---------------------------------------------------------------------------

function buildNativeLaunchSteps(preset, appId, width, height) {
	const spec = APP_SPECS[appId] || { exe: appId, short: appId, searchQuery: appId };
	const th = taskbarHeightForPreset(preset);
	const taskbarY = height - th;

	const click = (x, y) => [
		'--abs', `${Math.round(x)},${Math.round(y)},1`,
		'--frames', '1',
		'--abs', `${Math.round(x)},${Math.round(y)},0`,
		'--frames', '1',
	];

	if (preset === 'tiny7' || preset === 'tiny11') {
		let startX = 24;
		let startY = taskbarY + Math.floor(th / 2);
		if (preset === 'tiny11') {
			const groupW = 408;
			startX = Math.max(12, Math.floor((width - groupW) / 2)) + 20;
			startY = taskbarY + 24;
		}
		return [
			...click(startX, startY),
			'--type', `${spec.searchQuery}\\r`,
			'--frames', '3',
		];
	}

	if (preset === 'winxp') {
		const startX = 40;
		const startY = taskbarY + 15;
		const menuH = Math.min(440, Math.max(120, taskbarY - 8));
		const menuY = Math.max(0, taskbarY - menuH);
		const runX = 250;
		const runY = menuY + 332 + 11;
		return [
			...click(startX, startY),
			...click(runX, runY),
			'--type', `${spec.short}\\r`,
			'--frames', '3',
		];
	}

	// Classic Start Menu (win2k)
	const menuH = Math.min(277, Math.max(120, taskbarY - 8));
	const menuY = Math.max(0, taskbarY - menuH);
	const runX = 80;
	const runY = menuY + 3 + 39 + 160 + 16;
	return [
		...click(28, taskbarY + 15),
		...click(runX, runY),
		'--type', `${spec.short}\\r`,
		'--frames', '3',
	];
}

// ---------------------------------------------------------------------------
// Fast bounded real-OS capture via `vibebox capture-ui` with early stop
// ---------------------------------------------------------------------------

function runRealEmuSingleApp(vibeboxBin, preset, app, rawDir, timeoutMs) {
	return new Promise((resolveDone) => {
		mkdirSync(rawDir, { recursive: true });
		const t0 = Date.now();
		const winPngPath = join(rawDir, 'apps', app, 'window_normal.png');
		const idlePngPath = join(rawDir, 'apps', 'desktop_idle.png');
		const manifestPath = join(rawDir, 'apps', app, 'manifest.json');

		const child = spawn(vibeboxBin, ['capture-ui', preset, '--apps', app, '--out', rawDir], {
			stdio: ['ignore', 'pipe', 'pipe'],
		});

		let stdout = '';
		let stderr = '';
		let settled = false;
		let earlyStopped = false;
		let timedOut = false;
		let parsedRect = null;
		let parsedChanged = 0;

		const finish = (exitCode) => {
			if (settled) return;
			settled = true;
			clearInterval(pollTimer);
			clearTimeout(killTimer);

			let windowRect = parsedRect;
			let changedPixels = parsedChanged;
			if (!windowRect && existsSync(manifestPath)) {
				try {
					const m = JSON.parse(readFileSync(manifestPath, 'utf8'));
					if (Array.isArray(m.window_rect)) windowRect = m.window_rect;
					if (typeof m.window_changed_pixels === 'number') changedPixels = m.window_changed_pixels;
				} catch {
					// Ignore partial manifest when stopped early
				}
			}

			const captured = existsSync(winPngPath) && safeFileSize(winPngPath) > 100;
			let desktopSize = null;
			if (existsSync(idlePngPath) && safeFileSize(idlePngPath) > 100) {
				try {
					const d = decodePng(idlePngPath);
					desktopSize = [d.width, d.height];
				} catch {
					desktopSize = null;
				}
			}

			resolveDone({
				preset,
				app,
				captured,
				pngPath: captured ? winPngPath : null,
				desktopIdlePath: existsSync(idlePngPath) ? idlePngPath : null,
				desktopSize,
				windowRect,
				changedPixels,
				elapsedMs: Date.now() - t0,
				earlyStopped,
				timedOut,
				exitCode,
				error: captured
					? null
					: timedOut
						? `Timed out after ${timeoutMs}ms`
						: (stderr || stdout || `exit ${exitCode}`).trim().slice(0, 240),
			});
		};

		child.stdout.on('data', (chunk) => {
			const text = chunk.toString('utf8');
			stdout += text;
			const rectMatch = /window_normal rect=\((\d+),\s*(\d+),\s*(\d+)x(\d+)\)\s+changed=(\d+)/.exec(text);
			if (rectMatch) {
				parsedRect = [
					Number(rectMatch[1]),
					Number(rectMatch[2]),
					Number(rectMatch[3]),
					Number(rectMatch[4]),
				];
				parsedChanged = Number(rectMatch[5]);
			}
		});
		child.stderr.on('data', (chunk) => {
			stderr += chunk.toString('utf8');
		});

		// Once window_normal.png is written and flushed, stop capture-ui early so we
		// skip secondary menu/hover sweeps and keep total runtime under 45 seconds.
		let sawPngAt = 0;
		const pollTimer = setInterval(() => {
			if (settled) return;
			if (existsSync(winPngPath) && safeFileSize(winPngPath) > 100) {
				if (sawPngAt === 0) {
					sawPngAt = Date.now();
				} else if (Date.now() - sawPngAt >= 200) {
					earlyStopped = true;
					try {
						child.kill('SIGTERM');
					} catch {
						// Ignore
					}
					setTimeout(() => {
						if (!settled) {
							try {
								child.kill('SIGKILL');
							} catch {
								// Ignore
							}
							finish(0);
						}
					}, 300);
				}
			}
		}, 150);

		const killTimer = setTimeout(() => {
			if (settled) return;
			timedOut = true;
			try {
				child.kill('SIGTERM');
			} catch {
				// Ignore
			}
			setTimeout(() => {
				if (!settled) {
					try {
						child.kill('SIGKILL');
					} catch {
						// Ignore
					}
					finish(-1);
				}
			}, 300);
		}, timeoutMs);

		child.on('error', (err) => {
			stderr += ` ${err.message}`;
			finish(-1);
		});
		child.on('close', (code) => {
			finish(code ?? -1);
		});
	});
}

function safeFileSize(p) {
	try {
		return statSync(p).size;
	} catch {
		return 0;
	}
}

async function runEmuCapturesBounded(vibeboxBin, tasks, opts) {
	const results = new Map();
	const startAll = Date.now();
	const queue = [...tasks];
	let activeCount = 0;
	let activeHeavy = 0;

	return new Promise((resolveAll) => {
		const pump = () => {
			if (queue.length === 0 && activeCount === 0) {
				resolveAll(results);
				return;
			}
			const elapsed = Date.now() - startAll;
			const remainingBudget = opts.budgetMs - elapsed;
			if (remainingBudget <= 1500) {
				while (queue.length > 0) {
					const t = queue.shift();
					results.set(`${t.preset}:${t.app}`, {
						preset: t.preset,
						app: t.app,
						captured: false,
						pngPath: null,
						desktopIdlePath: null,
						desktopSize: null,
						windowRect: null,
						changedPixels: 0,
						elapsedMs: 0,
						earlyStopped: false,
						timedOut: true,
						exitCode: -1,
						error: `Skipped: global capture budget (${opts.budgetMs}ms) reached`,
					});
				}
				if (activeCount === 0) resolveAll(results);
				return;
			}

			while (activeCount < opts.concurrency && queue.length > 0) {
				// Avoid running more than one heavy preset (tiny7/tiny11) concurrently to stay under 4G RAM.
				const idx = queue.findIndex((t) => !(EDITION_META[t.preset]?.heavy && activeHeavy >= 1));
				if (idx < 0) break;
				const task = queue.splice(idx, 1)[0];
				const isHeavy = Boolean(EDITION_META[task.preset]?.heavy);
				const effectiveTimeout = Math.max(
					3500,
					Math.min(isHeavy ? Math.max(opts.perAppTimeoutMs, 16000) : opts.perAppTimeoutMs, remainingBudget)
				);

				activeCount++;
				if (isHeavy) activeHeavy++;

				runRealEmuSingleApp(vibeboxBin, task.preset, task.app, task.rawDir, effectiveTimeout).then((res) => {
					results.set(`${task.preset}:${task.app}`, res);
					activeCount--;
					if (isHeavy) activeHeavy--;
					pump();
				});
			}
		};

		pump();
	});
}

// ---------------------------------------------------------------------------
// Native engine capture (fast, ~250ms per app)
// ---------------------------------------------------------------------------

function captureNativeApp(vibeboxBin, preset, app, outDir, desktopWidth, desktopHeight, nativeIdleImg, timeoutMs) {
	const t0 = Date.now();
	const fullPng = join(outDir, 'raw', `${preset}-${app}-native-full.png`);
	const croppedPng = join(outDir, 'raw', `${preset}-${app}-native.png`);
	mkdirSync(join(outDir, 'raw'), { recursive: true });

	const steps = buildNativeLaunchSteps(preset, app, desktopWidth, desktopHeight);
	const args = [
		'run',
		'--engine=native',
		preset,
		'--resize',
		`${desktopWidth}x${desktopHeight}`,
		'--frames',
		'2',
		...steps,
		'--png',
		fullPng,
	];

	const res = spawnSync(vibeboxBin, args, {
		encoding: 'utf8',
		timeout: timeoutMs,
	});

	if (res.status !== 0 || !existsSync(fullPng)) {
		return {
			captured: false,
			pngPath: null,
			fullPngPath: null,
			windowRect: null,
			changedPixels: 0,
			elapsedMs: Date.now() - t0,
			error: (res.stderr || res.stdout || res.error?.message || 'native app run failed').trim().slice(0, 240),
		};
	}

	const appImg = decodePng(fullPng);
	const { rect, changedPixels } = extractWindowRect(nativeIdleImg, appImg, preset);
	if (!rect) {
		return {
			captured: false,
			pngPath: null,
			fullPngPath: fullPng,
			windowRect: null,
			changedPixels,
			elapsedMs: Date.now() - t0,
			error: 'No app window diff detected against native desktop_idle',
		};
	}

	const cropped = cropRgba(appImg, rect);
	writeFileSync(croppedPng, encodePngRgba(cropped.width, cropped.height, cropped.data));

	return {
		captured: true,
		pngPath: croppedPng,
		fullPngPath: fullPng,
		windowRect: rect,
		changedPixels,
		elapsedMs: Date.now() - t0,
		error: null,
	};
}

function captureNativeDesktopIdle(vibeboxBin, preset, outDir, width, height, timeoutMs) {
	const idlePng = join(outDir, 'raw', `${preset}-desktop-native.png`);
	mkdirSync(join(outDir, 'raw'), { recursive: true });
	const res = spawnSync(
		vibeboxBin,
		['run', '--engine=native', preset, '--resize', `${width}x${height}`, '--frames', '2', '--png', idlePng],
		{ encoding: 'utf8', timeout: timeoutMs }
	);
	if (res.status !== 0 || !existsSync(idlePng)) {
		return { img: null, path: null, error: (res.stderr || res.stdout || res.error?.message || 'failed').trim().slice(0, 240) };
	}
	return { img: decodePng(idlePng), path: idlePng, error: null };
}

// ---------------------------------------------------------------------------
// Per-app parity diagnostics & gap ranking
// ---------------------------------------------------------------------------

function analyzeAppPair(preset, app, emuCap, natCap, outDir) {
	const emuImg = decodePng(emuCap.pngPath);
	const natImgRaw = decodePng(natCap.pngPath);
	const resizedNative = emuImg.width !== natImgRaw.width || emuImg.height !== natImgRaw.height;
	const natAligned = resizedNative ? resizeBilinear(natImgRaw, emuImg.width, emuImg.height) : natImgRaw;

	const w = emuImg.width;
	const h = emuImg.height;
	const titlebarH = titlebarHeightForPreset(preset, h);
	const border = Math.min(4, Math.floor(Math.min(w, h) * 0.05));

	const emuLuma = buildLumaPlane(emuImg);
	const natLuma = buildLumaPlane(natAligned);
	const natRawLuma = resizedNative ? buildLumaPlane(natImgRaw) : natLuma;

	// 1. Overall metrics
	const overall = computeRegionMetrics(emuImg, natAligned, { x: 0, y: 0, w, h });

	// 2. Titlebar / Window Chrome SSIM & Border Crispness
	const titlebarMetrics = computeRegionMetrics(emuImg, natAligned, { x: 0, y: 0, w, h: titlebarH });
	const emuBorder = measureBorderCrispness(emuImg, emuLuma, titlebarH);
	const natBorder = measureBorderCrispness(natImgRaw, natRawLuma, titlebarHeightForPreset(preset, natImgRaw.height));
	const borderCrispnessRatio =
		emuBorder.edgeSharpness > 0.5 ? round3(natBorder.edgeSharpness / emuBorder.edgeSharpness) : 1;

	// 3. Client Area SSIM & Background Luminance Delta
	const clientRect = {
		x: border,
		y: titlebarH,
		w: Math.max(4, w - border * 2),
		h: Math.max(4, h - titlebarH - border),
	};
	const clientMetrics = computeRegionMetrics(emuImg, natAligned, clientRect);
	const emuBg = measureBackgroundLuminance(emuImg, emuLuma, clientRect);
	const natBg = measureBackgroundLuminance(natAligned, natLuma, clientRect);
	const bgLumaDelta = round2(natBg.dominantLuma - emuBg.dominantLuma);
	const bgLumaAbsDelta = round2(Math.abs(bgLumaDelta));

	// 4. Text / Font Contrast (computed on native raw resolution to avoid bilinear blur bias)
	const emuTextFull = measureTextContrast(emuImg, emuLuma, { x: 2, y: 2, w: w - 4, h: h - 4 });
	const natTextFull = measureTextContrast(natImgRaw, natRawLuma, {
		x: 2,
		y: 2,
		w: Math.max(4, natImgRaw.width - 4),
		h: Math.max(4, natImgRaw.height - 4),
	});
	const fontSharpnessRatio =
		emuTextFull.sharpnessIndex > 0.5
			? round3(natTextFull.sharpnessIndex / emuTextFull.sharpnessIndex)
			: 1;
	const strokeContrastRatio =
		emuTextFull.strokeContrast > 0.5
			? round3(natTextFull.strokeContrast / emuTextFull.strokeContrast)
			: 1;

	// 5. Layout / Control Count & Geometry
	const emuControls = estimateControlCount(emuImg, emuLuma);
	const natControls = estimateControlCount(natImgRaw, natRawLuma);
	const controlDelta = natControls.total - emuControls.total;
	const controlRatio = round3((natControls.total + 1) / (emuControls.total + 1));

	const emuRect = emuCap.windowRect || [0, 0, emuImg.width, emuImg.height];
	const natRect = natCap.windowRect || [0, 0, natImgRaw.width, natImgRaw.height];
	const geometry = compareGeometry(emuRect, natRect);

	// Mismatch flags and concrete ranked gaps
	const flags = [];
	const gaps = [];

	const addGap = (code, severity, score, summary, detail, metrics) => {
		flags.push(code);
		gaps.push({
			edition: preset,
			app,
			code,
			severity,
			score: round2(score),
			summary,
			detail,
			metrics,
		});
	};

	if (geometry && (geometry.widthRatio < 0.8 || geometry.widthRatio > 1.25 || geometry.heightRatio < 0.8 || geometry.heightRatio > 1.25)) {
		const sizeErr = Math.max(Math.abs(1 - geometry.widthRatio), Math.abs(1 - geometry.heightRatio));
		addGap(
			'WINDOW_SIZE_MISMATCH',
			sizeErr > 0.45 ? 'critical' : 'high',
			Math.min(100, 45 + sizeErr * 60),
			`Window size mismatch (emu ${emuRect[2]}x${emuRect[3]} vs nat ${natRect[2]}x${natRect[3]})`,
			`Native window dimensions differ by widthRatio=${geometry.widthRatio}, heightRatio=${geometry.heightRatio}, areaRatio=${geometry.areaRatio}`,
			{ emuSize: [emuRect[2], emuRect[3]], nativeSize: [natRect[2], natRect[3]], widthRatio: geometry.widthRatio, heightRatio: geometry.heightRatio }
		);
	}

	if (geometry && Math.abs(geometry.aspectRatioDelta) > 0.25) {
		addGap(
			'ASPECT_RATIO_MISMATCH',
			Math.abs(geometry.aspectRatioDelta) > 0.5 ? 'high' : 'medium',
			Math.min(95, 35 + Math.abs(geometry.aspectRatioDelta) * 55),
			`Aspect ratio mismatch (emu ${geometry.emuAspectRatio} vs nat ${geometry.nativeAspectRatio})`,
			`Aspect ratio delta is ${geometry.aspectRatioDelta}`,
			{ emuAspectRatio: geometry.emuAspectRatio, nativeAspectRatio: geometry.nativeAspectRatio }
		);
	}

	if (titlebarMetrics.ssimPct < 65 || titlebarMetrics.deltaE > 20) {
		const tbScore = Math.min(100, (100 - titlebarMetrics.ssimPct) * 0.7 + titlebarMetrics.deltaE * 0.9);
		addGap(
			'TITLEBAR_CHROME_GAP',
			tbScore >= 65 ? 'critical' : tbScore >= 45 ? 'high' : 'medium',
			tbScore,
			`Titlebar chrome divergence (SSIM ${titlebarMetrics.ssimPct}%, dE ${titlebarMetrics.deltaE})`,
			`Titlebar mean color emu ${titlebarMetrics.emuMeanHex} vs native ${titlebarMetrics.nativeMeanHex}, MAE ${titlebarMetrics.maePct}%`,
			{ ssimPct: titlebarMetrics.ssimPct, maePct: titlebarMetrics.maePct, deltaE: titlebarMetrics.deltaE, emuMeanHex: titlebarMetrics.emuMeanHex, nativeMeanHex: titlebarMetrics.nativeMeanHex }
		);
	}

	if (borderCrispnessRatio < 0.75 || borderCrispnessRatio > 1.35) {
		const isSoft = borderCrispnessRatio < 0.75;
		const dist = Math.abs(1 - borderCrispnessRatio);
		addGap(
			isSoft ? 'SOFT_CHROME_BORDERS' : 'HARSH_CHROME_BORDERS',
			dist > 0.45 ? 'high' : 'medium',
			Math.min(90, 30 + dist * 75),
			`${isSoft ? 'Soft/blurry' : 'Overly harsh'} chrome borders (ratio ${borderCrispnessRatio}x)`,
			`Border edge gradient sharpness emu=${emuBorder.edgeSharpness} vs native=${natBorder.edgeSharpness}`,
			{ emuEdgeSharpness: emuBorder.edgeSharpness, nativeEdgeSharpness: natBorder.edgeSharpness, borderCrispnessRatio }
		);
	}

	if (clientMetrics.ssimPct < 60 || clientMetrics.deltaE > 22) {
		const cScore = Math.min(100, (100 - clientMetrics.ssimPct) * 0.75 + clientMetrics.deltaE * 0.8);
		addGap(
			'CLIENT_AREA_GAP',
			cScore >= 68 ? 'critical' : cScore >= 48 ? 'high' : 'medium',
			cScore,
			`Client area visual divergence (SSIM ${clientMetrics.ssimPct}%, MAE ${clientMetrics.maePct}%)`,
			`Client region mean color emu ${clientMetrics.emuMeanHex} vs native ${clientMetrics.nativeMeanHex}, dE ${clientMetrics.deltaE}`,
			{ ssimPct: clientMetrics.ssimPct, maePct: clientMetrics.maePct, deltaE: clientMetrics.deltaE }
		);
	}

	if (bgLumaAbsDelta > 15) {
		addGap(
			'CLIENT_BG_LUMA_GAP',
			bgLumaAbsDelta > 45 ? 'high' : 'medium',
			Math.min(95, 25 + bgLumaAbsDelta * 0.9),
			`Client background luminance delta ${bgLumaDelta > 0 ? '+' : ''}${bgLumaDelta} (${emuBg.dominantHex} vs ${natBg.dominantHex})`,
			`Dominant client background luma emu=${emuBg.dominantLuma} vs native=${natBg.dominantLuma}`,
			{ emuBgLuma: emuBg.dominantLuma, nativeBgLuma: natBg.dominantLuma, bgLumaDelta, emuBgHex: emuBg.dominantHex, nativeBgHex: natBg.dominantHex }
		);
	}

	if (fontSharpnessRatio < 0.72 || fontSharpnessRatio > 1.45) {
		const blurry = fontSharpnessRatio < 0.72;
		const dist = Math.abs(1 - fontSharpnessRatio);
		addGap(
			blurry ? 'BLURRY_TEXT_CONTRAST' : 'OVERSHARP_TEXT_CONTRAST',
			dist > 0.45 ? 'high' : 'medium',
			Math.min(90, 28 + dist * 70),
			`${blurry ? 'Blurry/low-contrast' : 'Oversharp'} text strokes (sharpness ${fontSharpnessRatio}x)`,
			`High-frequency sharpness index emu=${emuTextFull.sharpnessIndex} vs native=${natTextFull.sharpnessIndex}, strokeContrast emu=${emuTextFull.strokeContrast} vs native=${natTextFull.strokeContrast}`,
			{ fontSharpnessRatio, strokeContrastRatio, emuSharpness: emuTextFull.sharpnessIndex, nativeSharpness: natTextFull.sharpnessIndex }
		);
	}

	if (Math.abs(controlDelta) >= 3 && (controlRatio < 0.75 || controlRatio > 1.33)) {
		const dist = Math.abs(1 - controlRatio);
		addGap(
			'CONTROL_COUNT_MISMATCH',
			Math.abs(controlDelta) >= 8 ? 'high' : 'medium',
			Math.min(92, 30 + dist * 60 + Math.abs(controlDelta) * 1.5),
			`Control count mismatch (emu ${emuControls.total} vs nat ${natControls.total})`,
			`Detected client controls emu=${emuControls.clientControls} vs native=${natControls.clientControls}, captionButtons emu=${emuControls.captionButtons} vs native=${natControls.captionButtons}`,
			{ emuControls: emuControls.total, nativeControls: natControls.total, delta: controlDelta, ratio: controlRatio }
		);
	}

	if (emuControls.captionButtons !== natControls.captionButtons) {
		addGap(
			'CAPTION_BUTTONS_MISMATCH',
			'low',
			22 + Math.abs(emuControls.captionButtons - natControls.captionButtons) * 8,
			`Caption button count mismatch (emu ${emuControls.captionButtons} vs nat ${natControls.captionButtons})`,
			`Detected titlebar caption buttons differ between real OS and native chrome`,
			{ emuCaptionButtons: emuControls.captionButtons, nativeCaptionButtons: natControls.captionButtons }
		);
	}

	gaps.sort((a, b) => b.score - a.score);

	// Write side-by-side comparison PNG
	const comparePngPath = join(outDir, `${preset}-${app}-compare.png`);
	writeSideBySideComparePng(comparePngPath, emuImg, natAligned, preset, app, overall);

	return {
		edition: preset,
		app,
		exe: APP_SPECS[app]?.exe || `${app}.exe`,
		status: 'compared',
		comparePngPath,
		emuPngPath: emuCap.pngPath,
		nativePngPath: natCap.pngPath,
		emuCaptureMs: emuCap.elapsedMs,
		nativeCaptureMs: natCap.elapsedMs,
		comparedSize: [w, h],
		resizedNative,
		overall,
		titlebar: {
			...titlebarMetrics,
			emuEdgeSharpness: emuBorder.edgeSharpness,
			nativeEdgeSharpness: natBorder.edgeSharpness,
			borderCrispnessRatio,
		},
		clientArea: {
			...clientMetrics,
			emuBgLuma: emuBg.dominantLuma,
			nativeBgLuma: natBg.dominantLuma,
			bgLumaDelta,
			bgLumaAbsDelta,
			emuBgHex: emuBg.dominantHex,
			nativeBgHex: natBg.dominantHex,
		},
		textContrast: {
			emuSharpnessIndex: emuTextFull.sharpnessIndex,
			nativeSharpnessIndex: natTextFull.sharpnessIndex,
			fontSharpnessRatio,
			emuStrokeContrast: emuTextFull.strokeContrast,
			nativeStrokeContrast: natTextFull.strokeContrast,
			strokeContrastRatio,
			emuStrokeDensityPct: emuTextFull.strokeDensityPct,
			nativeStrokeDensityPct: natTextFull.strokeDensityPct,
		},
		layout: {
			geometry,
			emuControls,
			nativeControls: natControls,
			controlDelta,
			controlRatio,
			mismatchFlags: flags,
		},
		topGap: gaps[0] ? { code: gaps[0].code, severity: gaps[0].severity, score: gaps[0].score, summary: gaps[0].summary } : null,
		gaps,
	};
}

// ---------------------------------------------------------------------------
// Main orchestration
// ---------------------------------------------------------------------------

async function main() {
	const wallT0 = Date.now();
	const opts = parseArgs(process.argv.slice(2));
	const vibeboxBin = resolveVibeboxBin(opts.vibeboxBin);
	mkdirSync(opts.outDir, { recursive: true });

	const discovered = discoverPresets(vibeboxBin);
	const availablePresets = [];
	const skippedPresets = [];

	for (const preset of opts.presets) {
		const meta = discovered.get(preset);
		if (!meta) {
			skippedPresets.push({ edition: preset, reason: 'Preset not found in vibebox list' });
		} else if (!meta.isLocal) {
			skippedPresets.push({ edition: preset, reason: `Preset state is ${meta.state} (not cached locally)` });
		} else {
			availablePresets.push(preset);
		}
	}

	// Build real-OS capture task list across available presets.
	// Schedule faster apps (notepad, calc, taskmgr, mspaint) ahead of explorer so
	// bounded runs maximize captured pairs within the <45s wall-clock budget.
	const appPriority = (a) => (a === 'explorer' ? 1 : 0);
	const orderedApps = [...opts.apps].sort((a, b) => appPriority(a) - appPriority(b));
	const emuTasks = [];
	for (const app of orderedApps) {
		for (const preset of availablePresets) {
			emuTasks.push({
				preset,
				app,
				rawDir: join(opts.outDir, 'raw', 'emu', `${preset}-${app}`),
			});
		}
	}

	console.log('=== Real-OS vs Recomp Side-by-Side Live App Diff Runner ===');
	console.log(`Vibebox:  ${vibeboxBin}`);
	console.log(`Out dir:  ${opts.outDir}`);
	console.log(`Presets:  ${availablePresets.join(', ') || 'none'} (skipped: ${skippedPresets.map((s) => `${s.edition}:${s.reason}`).join('; ') || 'none'})`);
	console.log(`Apps:     ${opts.apps.join(', ')}`);
	console.log(`Budget:   per-app ${opts.perAppTimeoutMs}ms, emu-budget ${opts.budgetMs}ms, concurrency ${opts.concurrency}`);
	console.log('');

	// Phase 1: Real emulated Windows app captures (bounded parallel)
	const emuPhaseT0 = Date.now();
	const emuResults = await runEmuCapturesBounded(vibeboxBin, emuTasks, opts);
	const emuPhaseMs = Date.now() - emuPhaseT0;

	// Determine desktop size per preset from any captured desktop_idle.png (fallback 800x600 / 640x480)
	const desktopSizes = new Map();
	for (const preset of availablePresets) {
		let size = preset === 'win2k' ? [640, 480] : [800, 600];
		for (const app of opts.apps) {
			const r = emuResults.get(`${preset}:${app}`);
			if (r?.desktopSize) {
				size = r.desktopSize;
				break;
			}
		}
		desktopSizes.set(preset, size);
	}

	// Phase 2: Native vibeDOS engine captures (~250ms per app)
	const natPhaseT0 = Date.now();
	const nativeIdleMap = new Map();
	const nativeResults = new Map();

	for (const preset of availablePresets) {
		const [dw, dh] = desktopSizes.get(preset);
		const idle = captureNativeDesktopIdle(vibeboxBin, preset, opts.outDir, dw, dh, opts.nativeTimeoutMs);
		nativeIdleMap.set(preset, idle);
		for (const app of opts.apps) {
			if (!idle.img) {
				nativeResults.set(`${preset}:${app}`, {
					captured: false,
					pngPath: null,
					windowRect: null,
					changedPixels: 0,
					elapsedMs: 0,
					error: `Native desktop_idle failed: ${idle.error}`,
				});
				continue;
			}
			const natCap = captureNativeApp(
				vibeboxBin,
				preset,
				app,
				opts.outDir,
				dw,
				dh,
				idle.img,
				opts.nativeTimeoutMs
			);
			nativeResults.set(`${preset}:${app}`, natCap);
		}
	}
	const natPhaseMs = Date.now() - natPhaseT0;

	// Phase 3: Compute diagnostics, write side-by-side PNGs, rank gaps
	const pairs = [];
	const allGaps = [];

	for (const preset of opts.presets) {
		const skipped = skippedPresets.find((s) => s.edition === preset);
		if (skipped) {
			for (const app of opts.apps) {
				pairs.push({
					edition: preset,
					app,
					exe: APP_SPECS[app]?.exe || `${app}.exe`,
					status: 'skipped_preset',
					reason: skipped.reason,
					comparePngPath: null,
					overall: null,
					titlebar: null,
					clientArea: null,
					textContrast: null,
					layout: null,
					topGap: null,
					gaps: [],
				});
			}
			continue;
		}

		for (const app of opts.apps) {
			const key = `${preset}:${app}`;
			const emuCap = emuResults.get(key);
			const natCap = nativeResults.get(key);

			if (!emuCap?.captured || !natCap?.captured) {
				const reasonParts = [];
				if (!emuCap?.captured) reasonParts.push(`emu: ${emuCap?.error || 'no window captured'}`);
				if (!natCap?.captured) reasonParts.push(`native: ${natCap?.error || 'no window captured'}`);
				pairs.push({
					edition: preset,
					app,
					exe: APP_SPECS[app]?.exe || `${app}.exe`,
					status: !emuCap?.captured && !natCap?.captured ? 'both_missing' : !emuCap?.captured ? 'emu_missing' : 'native_missing',
					reason: reasonParts.join(' | '),
					emuCaptureMs: emuCap?.elapsedMs || 0,
					nativeCaptureMs: natCap?.elapsedMs || 0,
					emuPngPath: emuCap?.pngPath || null,
					nativePngPath: natCap?.pngPath || null,
					comparePngPath: null,
					overall: null,
					titlebar: null,
					clientArea: null,
					textContrast: null,
					layout: null,
					topGap: null,
					gaps: [],
				});
				continue;
			}

			const diag = analyzeAppPair(preset, app, emuCap, natCap, opts.outDir);
			pairs.push(diag);
			allGaps.push(...diag.gaps);
		}
	}

	allGaps.sort((a, b) => b.score - a.score);

	// Console summary table
	const header = [
		pad('Edition', 7),
		pad('App', 8),
		pad('Status', 11),
		pad('SSIM%', 6, true),
		pad('MAE%', 6, true),
		pad('dE', 5, true),
		pad('TB%', 6, true),
		pad('Cli%', 6, true),
		pad('FontR', 6, true),
		pad('Ctrl', 7, true),
		'Top Gap',
	].join('  ');
	console.log(header);
	console.log('-'.repeat(header.length + 34));

	for (const p of pairs) {
		if (p.status !== 'compared') {
			console.log(
				[
					pad(p.edition, 7),
					pad(p.app, 8),
					pad(p.status, 11),
					pad('-', 6, true),
					pad('-', 6, true),
					pad('-', 5, true),
					pad('-', 6, true),
					pad('-', 6, true),
					pad('-', 6, true),
					pad('-', 7, true),
					(p.reason || '').slice(0, 56),
				].join('  ')
			);
			continue;
		}
		const ctrlStr = `${p.layout.emuControls.total}/${p.layout.nativeControls.total}`;
		const topStr = p.topGap ? `${p.topGap.code} (${p.topGap.summary})` : 'none';
		console.log(
			[
				pad(p.edition, 7),
				pad(p.app, 8),
				pad('ok', 11),
				pad(p.overall.ssimPct.toFixed(1), 6, true),
				pad(p.overall.maePct.toFixed(1), 6, true),
				pad(p.overall.deltaE.toFixed(1), 5, true),
				pad(p.titlebar.ssimPct.toFixed(1), 6, true),
				pad(p.clientArea.ssimPct.toFixed(1), 6, true),
				pad(`${p.textContrast.fontSharpnessRatio.toFixed(2)}x`, 6, true),
				pad(ctrlStr, 7, true),
				topStr.slice(0, 62),
			].join('  ')
		);
	}

	const compared = pairs.filter((p) => p.status === 'compared');
	const avg = (arr) => (arr.length ? round2(arr.reduce((s, v) => s + v, 0) / arr.length) : null);

	const totalWallMs = Date.now() - wallT0;
	const report = {
		generatedAt: new Date().toISOString(),
		vibeboxBin,
		outDir: opts.outDir,
		requestedPresets: opts.presets,
		availablePresets,
		skippedPresets,
		requestedApps: opts.apps,
		timings: {
			emuPhaseMs,
			nativePhaseMs: natPhaseMs,
			totalWallMs,
		},
		summary: {
			totalSlots: pairs.length,
			comparedPairs: compared.length,
			emuCaptured: Array.from(emuResults.values()).filter((r) => r.captured).length,
			nativeCaptured: Array.from(nativeResults.values()).filter((r) => r.captured).length,
			meanOverallSsimPct: avg(compared.map((p) => p.overall.ssimPct)),
			meanOverallMaePct: avg(compared.map((p) => p.overall.maePct)),
			meanOverallDeltaE: avg(compared.map((p) => p.overall.deltaE)),
			meanTitlebarSsimPct: avg(compared.map((p) => p.titlebar.ssimPct)),
			meanClientAreaSsimPct: avg(compared.map((p) => p.clientArea.ssimPct)),
			meanFontSharpnessRatio: avg(compared.map((p) => p.textContrast.fontSharpnessRatio)),
			meanBorderCrispnessRatio: avg(compared.map((p) => p.titlebar.borderCrispnessRatio)),
			totalGapsFlagged: allGaps.length,
		},
		rankedGaps: allGaps.slice(0, 30),
		pairs,
	};

	const reportPath = join(opts.outDir, 'report.json');
	writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');

	console.log('');
	console.log(`Compared ${compared.length}/${pairs.length} pairs in ${(totalWallMs / 1000).toFixed(2)}s (emu ${(emuPhaseMs / 1000).toFixed(2)}s, native ${(natPhaseMs / 1000).toFixed(2)}s)`);
	if (compared.length > 0) {
		console.log(
			`Means: SSIM ${report.summary.meanOverallSsimPct}% | MAE ${report.summary.meanOverallMaePct}% | dE ${report.summary.meanOverallDeltaE} | TB SSIM ${report.summary.meanTitlebarSsimPct}% | Client SSIM ${report.summary.meanClientAreaSsimPct}% | FontR ${report.summary.meanFontSharpnessRatio}x`
		);
	}
	if (allGaps.length > 0) {
		console.log('');
		console.log('Top Ranked Rendering Gaps:');
		for (const g of allGaps.slice(0, 10)) {
			console.log(`  [${g.severity.toUpperCase()} ${g.score.toFixed(1)}] ${g.edition}/${g.app} ${g.code}: ${g.summary}`);
		}
	}
	console.log('');
	console.log(`Wrote JSON report: ${reportPath}`);
}

main().catch((err) => {
	console.error(`[diff-real-os-vs-recomp-apps] fatal: ${err.stack || err.message}`);
	process.exit(1);
});
