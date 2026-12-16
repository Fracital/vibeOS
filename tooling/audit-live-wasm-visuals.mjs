#!/usr/bin/env node
// Live Browser-Pipeline Visual Verification Harness for public/vibedos-wasm/vibe-core.wasm.
// Pure Node.js ESM (zero external dependencies: node:fs, node:path, node:url, node:zlib).
//
// Runs three gates:
//   Gate 1: TS vs Rust MSSTYLES_PART_* ABI parity
//   Gate 2: Real Icon & Wallpaper Asset Quality Audit (public/icons/windows-real/...)
//   Gate 3: Full Browser-Pipeline vibe-core.wasm rendering & interaction audit across
//           modern editions (winxp, win7, win81, win10, win11) and classic editions
//           (win31, win95, win98, win2k) at 1024x640 with real TrueType font atlases,
//           real JPG wallpapers, open apps (File Explorer, Taskbar Settings, Calculator,
//           Notepad, MSPaint, Task Manager, Command Prompt, Browser / Edge, Control Panel,
//           Settings / Display, WordPad, Registry Editor, Minesweeper, Solitaire,
//           Character Map, Volume Mixer, System Information, WinVer, Services,
//           Disk Management), and Win11 taskbar grouping check.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const TS_SESSION_PATH = path.join(REPO_ROOT, 'src', 'dom', 'vibebox', 'vibeNativeWinSession.ts');
const RUST_NATIVE_WIN_PATH = path.join(REPO_ROOT, 'rust', 'crates', 'vibe-wasm', 'src', 'native_win.rs');
const WASM_PATH = path.join(REPO_ROOT, 'public', 'vibedos-wasm', 'vibe-core.wasm');
const PUBLIC_DIR = path.join(REPO_ROOT, 'public');
const FONTS_ROOT = path.join(PUBLIC_DIR, 'fonts', 'win');
const ICONS_ROOT = path.join(PUBLIC_DIR, 'icons', 'windows-real');
const WALLPAPERS_ROOT = path.join(ICONS_ROOT, 'wallpapers');
const MSSTYLES_MANIFEST_PATH = path.join(ICONS_ROOT, 'msstyles', 'manifest.json');
const OUT_DIR = '/tmp/vibeos-live-audit';

const REQUIRED_WALLPAPERS = [
	'winxp-bliss.jpg',
	'win7-img0.jpg',
	'win81-img0.jpg',
	'win10-img0.jpg',
	'win11-img0.jpg',
];
const MIN_WALLPAPER_BYTES = 20 * 1024;

const WIDTH = 1024;
const HEIGHT = 640;

const EDITIONS = [
	{
		slug: 'winxp',
		label: 'WinXP',
		editionId: 6,
		wallpaperFile: 'winxp-bliss.jpg',
		taskbarHeight: 30,
		startRect: { x: 0, y: HEIGHT - 30, w: 99, h: 30 },
		startClick: { x: 49, y: HEIGHT - 15 },
		icon0Click: { x: 36, y: 40 },
		emptyTaskbarClick: { x: 700, y: HEIGHT - 15 },
	},
	{
		slug: 'win7',
		label: 'Win7',
		editionId: 8,
		wallpaperFile: 'win7-img0.jpg',
		taskbarHeight: 40,
		startRect: { x: 2, y: HEIGHT - 42, w: 54, h: 42 },
		startClick: { x: 27, y: HEIGHT - 20 },
		icon0Click: { x: 36, y: 40 },
		emptyTaskbarClick: { x: 700, y: HEIGHT - 20 },
	},
	{
		slug: 'win81',
		label: 'Win8.1',
		editionId: 10,
		wallpaperFile: 'win81-img0.jpg',
		taskbarHeight: 40,
		startRect: { x: 0, y: HEIGHT - 40, w: 44, h: 40 },
		startClick: { x: 22, y: HEIGHT - 20 },
		icon0Click: { x: 36, y: 40 },
		emptyTaskbarClick: { x: 700, y: HEIGHT - 20 },
	},
	{
		slug: 'win10',
		label: 'Win10',
		editionId: 11,
		wallpaperFile: 'win10-img0.jpg',
		taskbarHeight: 40,
		startRect: { x: 0, y: HEIGHT - 40, w: 48, h: 40 },
		startClick: { x: 24, y: HEIGHT - 20 },
		icon0Click: { x: 36, y: 40 },
		emptyTaskbarClick: { x: 700, y: HEIGHT - 20 },
	},
	{
		slug: 'win11',
		label: 'Win11',
		editionId: 12,
		wallpaperFile: 'win11-img0.jpg',
		taskbarHeight: 48,
		// 3 system slots + 3 pinned apps = 6 slots * 40 + 5 * 4 = 260px centered in 1024px -> x=382
		startRect: { x: 382, y: HEIGHT - 48 + 4, w: 40, h: 40 },
		startClick: { x: 402, y: HEIGHT - 24 },
		icon0Click: { x: 36, y: 40 },
		emptyTaskbarClick: { x: 180, y: HEIGHT - 24 },
	},
];

const CLASSIC_EDITIONS = [
	{
		slug: 'win31',
		label: 'Win3.1',
		editionId: 0,
		taskbarHeight: 0,
		isProgman: true,
		progmanMenuClick: { x: 84, y: 80 },
		explorerCmd: 'winfile.exe',
	},
	{
		slug: 'win95',
		label: 'Win95',
		editionId: 1,
		taskbarHeight: 28,
		isProgman: false,
		startClick: { x: 28, y: HEIGHT - 14 },
		explorerCmd: 'explorer.exe',
	},
	{
		slug: 'win98',
		label: 'Win98',
		editionId: 2,
		taskbarHeight: 28,
		isProgman: false,
		startClick: { x: 28, y: HEIGHT - 14 },
		explorerCmd: 'explorer.exe',
	},
	{
		slug: 'win2k',
		label: 'Win2k',
		editionId: 5,
		taskbarHeight: 28,
		isProgman: false,
		startClick: { x: 28, y: HEIGHT - 14 },
		explorerCmd: 'explorer.exe',
	},
];

// ---------------------------------------------------------------------------
// Pure-JS PNG Decoder & Encoder (node:zlib only)
// ---------------------------------------------------------------------------

const CRC32_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) {
			c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
		}
		table[n] = c >>> 0;
	}
	return table;
})();

function crc32(buf) {
	let c = 0xffffffff;
	for (let i = 0; i < buf.length; i++) {
		c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
	}
	return (c ^ 0xffffffff) >>> 0;
}

function paethPredictor(a, b, c) {
	const p = a + b - c;
	const pa = Math.abs(p - a);
	const pb = Math.abs(p - b);
	const pc = Math.abs(p - c);
	if (pa <= pb && pa <= pc) return a;
	if (pb <= pc) return b;
	return c;
}

function decodePngBuffer(buf, sourceLabel = '<buffer>') {
	if (
		buf.length < 33 ||
		buf[0] !== 0x89 ||
		buf[1] !== 0x50 ||
		buf[2] !== 0x4e ||
		buf[3] !== 0x47 ||
		buf[4] !== 0x0d ||
		buf[5] !== 0x0a ||
		buf[6] !== 0x1a ||
		buf[7] !== 0x0a
	) {
		throw new Error(`Invalid PNG signature: ${sourceLabel}`);
	}

	let width = 0;
	let height = 0;
	let bitDepth = 8;
	let colorType = 6;
	let interlace = 0;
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
			interlace = buf[dataStart + 12];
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

	if (width <= 0 || height <= 0) {
		throw new Error(`Invalid PNG dimensions (${width}x${height}): ${sourceLabel}`);
	}
	if (interlace !== 0) {
		throw new Error(`Interlaced PNG not supported: ${sourceLabel}`);
	}

	const raw = zlib.inflateSync(Buffer.concat(idatChunks));
	const channels =
		colorType === 6 ? 4 :
		colorType === 2 ? 3 :
		colorType === 4 ? 2 :
		1;
	const bitsPerPixel = channels * bitDepth;
	const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8));
	const stride = Math.ceil((width * bitsPerPixel) / 8);
	const recon = Buffer.alloc(height * stride);

	for (let y = 0; y < height; y++) {
		const rowOffset = y * (stride + 1);
		const filter = raw[rowOffset];
		const srcRow = rowOffset + 1;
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
	if (bitDepth === 8) {
		if (colorType === 6) {
			rgba.set(recon.subarray(0, width * height * 4));
		} else if (colorType === 2) {
			const tR = trns && trns.length >= 6 ? trns.readUInt16BE(0) : -1;
			const tG = trns && trns.length >= 6 ? trns.readUInt16BE(2) : -1;
			const tB = trns && trns.length >= 6 ? trns.readUInt16BE(4) : -1;
			for (let y = 0; y < height; y++) {
				for (let x = 0; x < width; x++) {
					const s = y * stride + x * 3;
					const d = (y * width + x) * 4;
					const r = recon[s];
					const g = recon[s + 1];
					const b = recon[s + 2];
					rgba[d] = r;
					rgba[d + 1] = g;
					rgba[d + 2] = b;
					rgba[d + 3] = (r === tR && g === tG && b === tB) ? 0 : 255;
				}
			}
		} else if (colorType === 3 && palette) {
			for (let y = 0; y < height; y++) {
				for (let x = 0; x < width; x++) {
					const idx = recon[y * stride + x];
					const d = (y * width + x) * 4;
					rgba[d] = palette[idx * 3] ?? 0;
					rgba[d + 1] = palette[idx * 3 + 1] ?? 0;
					rgba[d + 2] = palette[idx * 3 + 2] ?? 0;
					rgba[d + 3] = trns && idx < trns.length ? trns[idx] : 255;
				}
			}
		} else if (colorType === 4) {
			for (let y = 0; y < height; y++) {
				for (let x = 0; x < width; x++) {
					const s = y * stride + x * 2;
					const d = (y * width + x) * 4;
					const v = recon[s];
					rgba[d] = v;
					rgba[d + 1] = v;
					rgba[d + 2] = v;
					rgba[d + 3] = recon[s + 1];
				}
			}
		} else if (colorType === 0) {
			const tV = trns && trns.length >= 2 ? trns.readUInt16BE(0) : -1;
			for (let y = 0; y < height; y++) {
				for (let x = 0; x < width; x++) {
					const v = recon[y * stride + x];
					const d = (y * width + x) * 4;
					rgba[d] = v;
					rgba[d + 1] = v;
					rgba[d + 2] = v;
					rgba[d + 3] = v === tV ? 0 : 255;
				}
			}
		} else {
			throw new Error(`Unsupported 8-bit PNG colorType=${colorType}: ${sourceLabel}`);
		}
	} else if (bitDepth === 16) {
		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				const d = (y * width + x) * 4;
				const s = y * stride + x * channels * 2;
				if (colorType === 6) {
					rgba[d] = recon[s];
					rgba[d + 1] = recon[s + 2];
					rgba[d + 2] = recon[s + 4];
					rgba[d + 3] = recon[s + 6];
				} else if (colorType === 2) {
					rgba[d] = recon[s];
					rgba[d + 1] = recon[s + 2];
					rgba[d + 2] = recon[s + 4];
					rgba[d + 3] = 255;
				} else if (colorType === 4) {
					const v = recon[s];
					rgba[d] = v;
					rgba[d + 1] = v;
					rgba[d + 2] = v;
					rgba[d + 3] = recon[s + 2];
				} else {
					const v = recon[s];
					rgba[d] = v;
					rgba[d + 1] = v;
					rgba[d + 2] = v;
					rgba[d + 3] = 255;
				}
			}
		}
	} else if ((bitDepth === 1 || bitDepth === 2 || bitDepth === 4) && (colorType === 3 || colorType === 0)) {
		const mask = (1 << bitDepth) - 1;
		const maxVal = mask;
		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				const bitPos = x * bitDepth;
				const byteVal = recon[y * stride + (bitPos >> 3)];
				const shift = 8 - bitDepth - (bitPos & 7);
				const idx = (byteVal >> shift) & mask;
				const d = (y * width + x) * 4;
				if (colorType === 3 && palette) {
					rgba[d] = palette[idx * 3] ?? 0;
					rgba[d + 1] = palette[idx * 3 + 1] ?? 0;
					rgba[d + 2] = palette[idx * 3 + 2] ?? 0;
					rgba[d + 3] = trns && idx < trns.length ? trns[idx] : 255;
				} else {
					const v = Math.round((idx * 255) / maxVal);
					rgba[d] = v;
					rgba[d + 1] = v;
					rgba[d + 2] = v;
					rgba[d + 3] = 255;
				}
			}
		}
	} else {
		throw new Error(`Unsupported PNG bitDepth=${bitDepth} colorType=${colorType}: ${sourceLabel}`);
	}

	return { width, height, rgba };
}

function decodePngFile(filePath) {
	return decodePngBuffer(fs.readFileSync(filePath), filePath);
}

function decodeJpgWallpaperRgba(filePath, width, height) {
	const expectedBytes = width * height * 4;
	const maxBuffer = expectedBytes + 1024 * 1024;
	try {
		const pyScript = [
			'import sys',
			'from PIL import Image',
			'img = Image.open(sys.argv[1]).convert("RGBA").resize((int(sys.argv[2]), int(sys.argv[3])), Image.Resampling.LANCZOS)',
			'sys.stdout.buffer.write(img.tobytes())',
		].join('; ');
		const raw = execFileSync('python3', ['-c', pyScript, filePath, String(width), String(height)], {
			maxBuffer,
			stdio: ['ignore', 'pipe', 'pipe'],
		});
		if (raw.length === expectedBytes) {
			return { width, height, rgba: new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) };
		}
	} catch {
		// Fall back to ffmpeg if python3/PIL is unavailable.
	}
	const raw = execFileSync(
		'ffmpeg',
		[
			'-v',
			'error',
			'-i',
			filePath,
			'-vf',
			`scale=${width}:${height}:flags=lanczos`,
			'-f',
			'rawvideo',
			'-pix_fmt',
			'rgba',
			'-',
		],
		{
			maxBuffer,
			stdio: ['ignore', 'pipe', 'pipe'],
		}
	);
	if (raw.length !== expectedBytes) {
		throw new Error(`Decoded wallpaper ${filePath} size ${raw.length} != expected ${expectedBytes}`);
	}
	return { width, height, rgba: new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) };
}

function makePngChunk(type, data) {
	const typeBuf = Buffer.from(type, 'ascii');
	const lenBuf = Buffer.alloc(4);
	lenBuf.writeUInt32BE(data.length, 0);
	const crcInput = Buffer.concat([typeBuf, data]);
	const crcBuf = Buffer.alloc(4);
	crcBuf.writeUInt32BE(crc32(crcInput), 0);
	return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
	const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8; // bit depth
	ihdr[9] = 6; // RGBA
	ihdr[10] = 0;
	ihdr[11] = 0;
	ihdr[12] = 0;

	const stride = width * 4;
	const raw = Buffer.alloc(height * (stride + 1));
	for (let y = 0; y < height; y++) {
		raw[y * (stride + 1)] = 0; // filter None
		const srcStart = y * stride;
		raw.set(rgba.subarray(srcStart, srcStart + stride), y * (stride + 1) + 1);
	}
	const compressed = zlib.deflateSync(raw, { level: 6 });

	return Buffer.concat([
		sig,
		makePngChunk('IHDR', ihdr),
		makePngChunk('IDAT', compressed),
		makePngChunk('IEND', Buffer.alloc(0)),
	]);
}

function writePng(filePath, img) {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, encodePng(img.width, img.height, img.rgba));
}

// ---------------------------------------------------------------------------
// Image Manipulation & Minimal Bitmap Font (for collage labels)
// ---------------------------------------------------------------------------

function cropImage(img, x, y, w, h) {
	const x0 = Math.max(0, Math.min(img.width - 1, Math.round(x)));
	const y0 = Math.max(0, Math.min(img.height - 1, Math.round(y)));
	const cw = Math.max(1, Math.min(img.width - x0, Math.round(w)));
	const ch = Math.max(1, Math.min(img.height - y0, Math.round(h)));
	const out = new Uint8Array(cw * ch * 4);
	for (let row = 0; row < ch; row++) {
		const srcOff = ((y0 + row) * img.width + x0) * 4;
		out.set(img.rgba.subarray(srcOff, srcOff + cw * 4), row * cw * 4);
	}
	return { width: cw, height: ch, rgba: out };
}

function scaleNearest(img, factor) {
	const f = Math.max(1, Math.round(factor));
	const w = img.width * f;
	const h = img.height * f;
	const out = new Uint8Array(w * h * 4);
	for (let y = 0; y < h; y++) {
		const sy = Math.floor(y / f);
		for (let x = 0; x < w; x++) {
			const sx = Math.floor(x / f);
			const s = (sy * img.width + sx) * 4;
			const d = (y * w + x) * 4;
			out[d] = img.rgba[s];
			out[d + 1] = img.rgba[s + 1];
			out[d + 2] = img.rgba[s + 2];
			out[d + 3] = img.rgba[s + 3];
		}
	}
	return { width: w, height: h, rgba: out };
}

function resizeBilinear(img, dstW, dstH) {
	const w = Math.max(1, Math.round(dstW));
	const h = Math.max(1, Math.round(dstH));
	if (img.width === w && img.height === h) return img;
	const out = new Uint8Array(w * h * 4);
	const xRatio = img.width / w;
	const yRatio = img.height / h;
	for (let y = 0; y < h; y++) {
		const fy = (y + 0.5) * yRatio - 0.5;
		const y0 = Math.max(0, Math.min(img.height - 1, Math.floor(fy)));
		const y1 = Math.max(0, Math.min(img.height - 1, y0 + 1));
		const wy = Math.max(0, Math.min(1, fy - y0));
		for (let x = 0; x < w; x++) {
			const fx = (x + 0.5) * xRatio - 0.5;
			const x0 = Math.max(0, Math.min(img.width - 1, Math.floor(fx)));
			const x1 = Math.max(0, Math.min(img.width - 1, x0 + 1));
			const wx = Math.max(0, Math.min(1, fx - x0));

			const i00 = (y0 * img.width + x0) * 4;
			const i10 = (y0 * img.width + x1) * 4;
			const i01 = (y1 * img.width + x0) * 4;
			const i11 = (y1 * img.width + x1) * 4;
			const d = (y * w + x) * 4;

			for (let c = 0; c < 4; c++) {
				const top = img.rgba[i00 + c] * (1 - wx) + img.rgba[i10 + c] * wx;
				const bot = img.rgba[i01 + c] * (1 - wx) + img.rgba[i11 + c] * wx;
				out[d + c] = Math.round(top * (1 - wy) + bot * wy);
			}
		}
	}
	return { width: w, height: h, rgba: out };
}

function fillRect(img, x, y, w, h, r, g, b, a = 255) {
	const x0 = Math.max(0, Math.round(x));
	const y0 = Math.max(0, Math.round(y));
	const x1 = Math.min(img.width, Math.round(x + w));
	const y1 = Math.min(img.height, Math.round(y + h));
	for (let py = y0; py < y1; py++) {
		for (let px = x0; px < x1; px++) {
			const d = (py * img.width + px) * 4;
			img.rgba[d] = r;
			img.rgba[d + 1] = g;
			img.rgba[d + 2] = b;
			img.rgba[d + 3] = a;
		}
	}
}

function blitImage(dst, src, dx, dy) {
	for (let y = 0; y < src.height; y++) {
		const ty = dy + y;
		if (ty < 0 || ty >= dst.height) continue;
		for (let x = 0; x < src.width; x++) {
			const tx = dx + x;
			if (tx < 0 || tx >= dst.width) continue;
			const s = (y * src.width + x) * 4;
			const d = (ty * dst.width + tx) * 4;
			dst.rgba[d] = src.rgba[s];
			dst.rgba[d + 1] = src.rgba[s + 1];
			dst.rgba[d + 2] = src.rgba[s + 2];
			dst.rgba[d + 3] = 255;
		}
	}
}

// 5x7 uppercase bitmap glyphs for collage headers
const FONT_5X7 = {
	' ': [0, 0, 0, 0, 0, 0, 0],
	'.': [0, 0, 0, 0, 0, 12, 12],
	'-': [0, 0, 0, 31, 0, 0, 0],
	'/': [1, 2, 4, 8, 16, 0, 0],
	':': [0, 12, 12, 0, 12, 12, 0],
	'(': [2, 4, 8, 8, 8, 4, 2],
	')': [8, 4, 2, 2, 2, 4, 8],
	'0': [14, 17, 19, 21, 25, 17, 14],
	'1': [4, 12, 4, 4, 4, 4, 14],
	'2': [14, 17, 1, 2, 4, 8, 31],
	'3': [30, 1, 1, 14, 1, 1, 30],
	'4': [2, 6, 10, 18, 31, 2, 2],
	'5': [31, 16, 30, 1, 1, 17, 14],
	'6': [14, 16, 30, 17, 17, 17, 14],
	'7': [31, 1, 2, 4, 8, 8, 8],
	'8': [14, 17, 17, 14, 17, 17, 14],
	'9': [14, 17, 17, 15, 1, 1, 14],
	A: [14, 17, 17, 31, 17, 17, 17],
	B: [30, 17, 17, 30, 17, 17, 30],
	C: [14, 17, 16, 16, 16, 17, 14],
	D: [28, 18, 17, 17, 17, 18, 28],
	E: [31, 16, 16, 30, 16, 16, 31],
	F: [31, 16, 16, 30, 16, 16, 16],
	G: [14, 17, 16, 23, 17, 17, 15],
	H: [17, 17, 17, 31, 17, 17, 17],
	I: [14, 4, 4, 4, 4, 4, 14],
	K: [17, 18, 20, 24, 20, 18, 17],
	L: [16, 16, 16, 16, 16, 16, 31],
	M: [17, 27, 21, 21, 17, 17, 17],
	N: [17, 25, 21, 19, 17, 17, 17],
	O: [14, 17, 17, 17, 17, 17, 14],
	P: [30, 17, 17, 30, 16, 16, 16],
	R: [30, 17, 17, 30, 20, 18, 17],
	S: [15, 16, 16, 14, 1, 1, 30],
	T: [31, 4, 4, 4, 4, 4, 4],
	U: [17, 17, 17, 17, 17, 17, 14],
	V: [17, 17, 17, 17, 17, 10, 4],
	W: [17, 17, 17, 21, 21, 27, 17],
	X: [17, 17, 10, 4, 10, 17, 17],
	Y: [17, 17, 10, 4, 4, 4, 4],
};

function drawLabel(img, text, x, y, r = 240, g = 244, b = 250, scale = 2) {
	const up = text.toUpperCase();
	let cx = x;
	for (let i = 0; i < up.length; i++) {
		const glyph = FONT_5X7[up[i]] ?? FONT_5X7[' '];
		for (let row = 0; row < 7; row++) {
			const bits = glyph[row];
			for (let col = 0; col < 5; col++) {
				if ((bits >> (4 - col)) & 1) {
					fillRect(img, cx + col * scale, y + row * scale, scale, scale, r, g, b, 255);
				}
			}
		}
		cx += 6 * scale;
	}
}

// ---------------------------------------------------------------------------
// Gate 1: TS vs Rust MSSTYLES_PART_* ABI Parity
// ---------------------------------------------------------------------------

function parseTsMsstylesConstants(source) {
	const map = new Map();
	const re = /(?:export\s+)?const\s+(MSSTYLES_PART_[A-Z0-9_]+)\s*=\s*(\d+)\s*;/g;
	let m;
	while ((m = re.exec(source)) !== null) {
		map.set(m[1], Number(m[2]));
	}
	return map;
}

function parseRustMsstylesConstants(source) {
	const map = new Map();
	const re = /(?:pub\s+)?const\s+(MSSTYLES_PART_[A-Z0-9_]+)\s*:\s*u32\s*=\s*(\d+)\s*;/g;
	let m;
	while ((m = re.exec(source)) !== null) {
		map.set(m[1], Number(m[2]));
	}
	return map;
}

function resolveFirstKey(map, candidates) {
	for (const name of candidates) {
		if (map.has(name)) {
			return { name, value: map.get(name) };
		}
	}
	return null;
}

function runGate1MsstylesAbi() {
	const tsSrc = fs.readFileSync(TS_SESSION_PATH, 'utf8');
	const rustSrc = fs.readFileSync(RUST_NATIVE_WIN_PATH, 'utf8');
	const tsConsts = parseTsMsstylesConstants(tsSrc);
	const rustConsts = parseRustMsstylesConstants(rustSrc);

	const requiredRoles = [
		{
			role: 'TASKBAR_STRIP',
			tsNames: ['MSSTYLES_PART_TASKBAR_STRIP', 'MSSTYLES_PART_TASKBAR_BG'],
			rustNames: ['MSSTYLES_PART_TASKBAR_STRIP', 'MSSTYLES_PART_TASKBAR_BG'],
		},
		{
			role: 'START_BUTTON_NORMAL',
			tsNames: ['MSSTYLES_PART_START_BUTTON_NORMAL', 'MSSTYLES_PART_START_BUTTON'],
			rustNames: ['MSSTYLES_PART_START_BUTTON_NORMAL', 'MSSTYLES_PART_START_BUTTON'],
		},
		{
			role: 'START_BUTTON_HOT',
			tsNames: ['MSSTYLES_PART_START_BUTTON_HOT', 'MSSTYLES_PART_START_BUTTON_HOVER'],
			rustNames: ['MSSTYLES_PART_START_BUTTON_HOT', 'MSSTYLES_PART_START_BUTTON_HOVER'],
		},
		{
			role: 'START_BUTTON_PRESSED',
			tsNames: ['MSSTYLES_PART_START_BUTTON_PRESSED'],
			rustNames: ['MSSTYLES_PART_START_BUTTON_PRESSED'],
		},
		{
			role: 'PUSH_BUTTON',
			tsNames: ['MSSTYLES_PART_PUSH_BUTTON', 'MSSTYLES_PART_PUSHBUTTON_NORMAL', 'MSSTYLES_PART_PUSH_BUTTON_NORMAL'],
			rustNames: ['MSSTYLES_PART_PUSH_BUTTON', 'MSSTYLES_PART_PUSHBUTTON_NORMAL', 'MSSTYLES_PART_PUSH_BUTTON_NORMAL'],
		},
		{
			role: 'WINDOW_CAPTION',
			tsNames: ['MSSTYLES_PART_WINDOW_CAPTION'],
			rustNames: ['MSSTYLES_PART_WINDOW_CAPTION'],
		},
		{
			role: 'TASKBAND_ITEM',
			tsNames: ['MSSTYLES_PART_TASKBAND_ITEM', 'MSSTYLES_PART_TASKBAND_BTN_NORMAL'],
			rustNames: ['MSSTYLES_PART_TASKBAND_ITEM', 'MSSTYLES_PART_TASKBAND_BTN_NORMAL'],
		},
	];

	const checks = [];
	let allPass = true;

	for (const req of requiredRoles) {
		const tsFound = resolveFirstKey(tsConsts, req.tsNames);
		const rustFound = resolveFirstKey(rustConsts, req.rustNames);
		const pass = Boolean(tsFound && rustFound && tsFound.value === rustFound.value);
		if (!pass) allPass = false;
		checks.push({
			role: req.role,
			tsName: tsFound ? tsFound.name : '<MISSING>',
			tsVal: tsFound ? tsFound.value : null,
			rustName: rustFound ? rustFound.name : '<MISSING>',
			rustVal: rustFound ? rustFound.value : null,
			pass,
		});
	}

	return { pass: allPass, checks, tsConsts, rustConsts };
}

// ---------------------------------------------------------------------------
// Gate 2: Real Icon Asset Quality Audit
// ---------------------------------------------------------------------------

function countDistinctOpaqueColors(rgba) {
	const colors = new Set();
	for (let i = 0; i < rgba.length; i += 4) {
		if (rgba[i + 3] <= 16) continue;
		const key = (rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2];
		colors.add(key);
	}
	return colors.size;
}

function runGate2IconQuality() {
	const dirs = ['winxp', 'win7', 'win81', 'win10', 'win11'];
	const failures = [];
	let totalChecked = 0;

	for (const dir of dirs) {
		const fullDir = path.join(ICONS_ROOT, dir);
		if (!fs.existsSync(fullDir)) {
			failures.push({
				file: `public/icons/windows-real/${dir}`,
				reason: 'directory missing',
				bytes: 0,
				width: 0,
				height: 0,
				colors: 0,
			});
			continue;
		}
		const files = fs.readdirSync(fullDir).filter((f) => {
			if (!f.endsWith('.png')) return false;
			if (f.endsWith('-16.png') || f.endsWith('-tray.png')) return false;
			return true;
		}).sort();

		for (const file of files) {
			totalChecked++;
			const abs = path.join(fullDir, file);
			const rel = `public/icons/windows-real/${dir}/${file}`;
			const stat = fs.statSync(abs);
			const bytes = stat.size;

			let decoded = null;
			let decodeErr = null;
			try {
				decoded = decodePngFile(abs);
			} catch (err) {
				decodeErr = err instanceof Error ? err.message : String(err);
			}

			if (decodeErr || !decoded) {
				failures.push({
					file: rel,
					reason: `PNG decode error: ${decodeErr}`,
					bytes,
					width: 0,
					height: 0,
					colors: 0,
				});
				continue;
			}

			const distinctColors = countDistinctOpaqueColors(decoded.rgba);
			const reasons = [];
			if (bytes < 500) {
				reasons.push(`size ${bytes}B < 500B`);
			}
			if (distinctColors < 6) {
				reasons.push(`distinct colors ${distinctColors} < 6`);
			}
			if (reasons.length > 0) {
				failures.push({
					file: rel,
					reason: reasons.join(', '),
					bytes,
					width: decoded.width,
					height: decoded.height,
					colors: distinctColors,
				});
			}
		}
	}

	let wallpapersChecked = 0;
	for (const wpFile of REQUIRED_WALLPAPERS) {
		wallpapersChecked++;
		const abs = path.join(WALLPAPERS_ROOT, wpFile);
		const rel = `public/icons/windows-real/wallpapers/${wpFile}`;
		if (!fs.existsSync(abs)) {
			failures.push({
				file: rel,
				reason: 'wallpaper file missing',
				bytes: 0,
				width: 0,
				height: 0,
				colors: 0,
			});
			continue;
		}
		const stat = fs.statSync(abs);
		const bytes = stat.size;
		const head = Buffer.alloc(2);
		const fd = fs.openSync(abs, 'r');
		try {
			fs.readSync(fd, head, 0, 2, 0);
		} finally {
			fs.closeSync(fd);
		}
		const reasons = [];
		if (head[0] !== 0xff || head[1] !== 0xd8) {
			reasons.push('invalid JPEG header');
		}
		if (bytes < MIN_WALLPAPER_BYTES) {
			reasons.push(`size ${bytes}B < ${MIN_WALLPAPER_BYTES}B`);
		}
		if (reasons.length > 0) {
			failures.push({
				file: rel,
				reason: reasons.join(', '),
				bytes,
				width: 0,
				height: 0,
				colors: 0,
			});
		}
	}

	return {
		pass: failures.length === 0,
		totalChecked,
		wallpapersChecked,
		failures,
	};
}

// ---------------------------------------------------------------------------
// Browser-Pipeline Icon & MSSTYLES Specs (mirrors vibeNativeWinSession.ts)
// ---------------------------------------------------------------------------

function appIconUrls(appId, preferredSize = 48) {
	const fallbackOrder = {
		16: [16, 24, 32, 48],
		24: [24, 32, 16, 48],
		32: [32, 48, 24, 16],
		48: [48, 32, 24, 16],
	};
	return [
		...fallbackOrder[preferredSize].map((s) => `/icons/windows-real/apps/${appId}-${s}.png`),
		`/icons/windows-real/apps/${appId}.png`,
	];
}

function iconSpecsForEdition(editionId, slug) {
	const p = (dir, file) => `/icons/windows-real/${dir}/${file}`;
	const uniq = (list) => Array.from(new Set(list));
	const standard = (base, classicBase = base) =>
		uniq([p(slug, `${base}.png`), p(slug, `${classicBase}-32.png`), p('win7', `${base}.png`), p('winxp', `${base}.png`)]);

	const specs = [
		{ iconId: 0, name: 'computer', urls: standard('computer') },
		{
			iconId: 1,
			name: 'recycle-bin-empty',
			urls: uniq([p(slug, 'recycle-bin-empty.png'), p(slug, 'recycle-bin-32.png'), p('win7', 'recycle-bin-empty.png'), p('winxp', 'recycle-bin-empty.png')]),
		},
		{
			iconId: 2,
			name: 'cmd',
			urls: uniq([p(slug, 'cmd.png'), p(slug, 'cmd-32.png'), p(slug, 'command-prompt-32.png'), p(slug, 'ms-dos.png'), p('win7', 'cmd.png'), p('winxp', 'cmd.png')]),
		},
		{ iconId: 3, name: 'notepad', urls: standard('notepad') },
		{
			iconId: 4,
			name: 'explorer',
			urls: uniq([p(slug, 'explorer.png'), p(slug, 'explorer-32.png'), p(slug, 'file-manager.png'), p('win7', 'explorer.png'), p('winxp', 'folder.png')]),
		},
		{ iconId: 5, name: 'folder', urls: standard('folder') },
		{ iconId: 6, name: 'control-panel', urls: standard('control-panel') },
		{ iconId: 7, name: 'network', urls: standard('network') },
		{ iconId: 8, name: 'calc', urls: standard('calc') },
		{
			iconId: 9,
			name: 'mspaint',
			urls: uniq([p(slug, 'mspaint.png'), p(slug, 'paint-32.png'), p(slug, 'paintbrush.png'), p('win7', 'mspaint.png'), p('winxp', 'mspaint.png')]),
		},
		{
			iconId: 10,
			name: 'taskmgr',
			urls: uniq([p(slug, 'taskmgr.png'), p(slug, 'taskmgr-32.png'), p('win2k', 'taskmgr-32.png')]),
		},
		{
			iconId: 11,
			name: 'browser',
			urls:
				slug === 'win10' || slug === 'win11'
					? uniq([p(slug, 'browser.png'), p('win11', 'browser.png'), p('win7', 'browser.png')])
					: uniq([p(slug, 'browser.png'), p('win7', 'browser.png'), p(slug, 'iexplore-32.png'), p('win2k', 'iexplore-32.png')]),
		},
		{
			iconId: 12,
			name: 'run',
			urls: uniq([p(slug, 'run.png'), p(slug, 'run-32.png'), p('win2k', 'run-32.png')]),
		},
		{
			iconId: 13,
			name: 'help',
			urls: uniq([p(slug, 'help.png'), p(slug, 'help-32.png'), p('win2k', 'help-32.png')]),
		},
		{
			iconId: 14,
			name: 'search',
			urls: uniq([p(slug, 'search.png'), p('common', 'search.png'), p('win2k', 'find-menu-32.png')]),
		},
		{
			iconId: 15,
			name: 'favorites',
			urls: uniq([p(slug, 'favorites.png'), p(slug, 'favorites-32.png'), p(slug, 'user-folder.png'), p('win7', 'user-folder.png')]),
		},
		{
			iconId: 16,
			name: 'libraries',
			urls: uniq([p(slug, 'libraries.png'), p(slug, 'libraries-32.png'), p(slug, 'user-folder.png'), p('win7', 'user-folder.png'), p(slug, 'folder.png')]),
		},
		{
			iconId: 17,
			name: 'hard-disk',
			urls: uniq([p(slug, 'hard-disk.png'), p(slug, 'hard-disk-16.png'), p('win7', 'hard-disk-16.png'), p('winxp', 'hard-disk-16.png')]),
		},
		{
			iconId: 18,
			name: 'cd-drive',
			urls: uniq([p(slug, 'cd-drive.png'), p(slug, 'cd-drive-32.png'), p(slug, 'cd-drive-16.png'), p('win7', 'cd-drive-16.png')]),
		},
		{
			iconId: 19,
			name: 'floppy',
			urls: uniq([p(slug, 'floppy.png'), p(slug, 'floppy-32.png'), p(slug, 'floppy-16.png'), p('win7', 'floppy-16.png')]),
		},
		{ iconId: 20, name: 'user_avatar', urls: ['/electron-apps/claude/avatar.png'] },
		{ iconId: 21, name: 'start-orb-normal', urls: ['/icons/windows-real/win7-aero/start-orb-normal.png'], maxW: 54, maxH: 54 },
		{ iconId: 22, name: 'start-orb-hover', urls: ['/icons/windows-real/win7-aero/start-orb-hover.png'], maxW: 54, maxH: 54 },
		{ iconId: 23, name: 'start-orb-pressed', urls: ['/icons/windows-real/win7-aero/start-orb-pressed.png'], maxW: 54, maxH: 54 },
		{ iconId: 24, name: 'start-flag', urls: uniq([p(slug, 'start-flag.png'), p('win2k', 'start-flag.png'), p('win95', 'start-flag.png')]), maxW: 48, maxH: 48 },
		...(slug === 'win11' || slug === 'win10' || slug === 'win81' || slug === 'win7' || slug === 'winxp'
			? [
					{
						iconId: 25,
						name: 'about-banner',
						urls:
							slug === 'win11'
								? ['/icons/windows-real/banners/win11-about-banner.png']
								: slug === 'win10'
									? ['/icons/windows-real/banners/win10-about-banner.png']
									: slug === 'win81'
										? ['/icons/windows-real/banners/win81-about-banner.png']
										: slug === 'winxp'
											? ['/icons/windows-xp/winxp-about-banner.png']
											: ['/icons/windows-real/banners/win7-about-banner.png'],
						maxW: 414,
						maxH: 96,
					},
				]
			: []),
		{ iconId: 26, name: 'powershell', urls: ['/icons/windows-real/common/powershell.png'], maxW: 48, maxH: 48 },
		{ iconId: 43, name: 'vscode', urls: ['/electron-apps/vscode/icon.png'], maxW: 48, maxH: 48 },
		{ iconId: 44, name: 'claude', urls: ['/electron-apps/claude/icon.png'], maxW: 48, maxH: 48 },
		{ iconId: 45, name: 'cursor', urls: ['/electron-apps/cursor/icon.png'], maxW: 48, maxH: 48 },
		{ iconId: 46, name: 'opencode', urls: ['/electron-apps/opencode/icon.png'], maxW: 48, maxH: 48 },
		{ iconId: 47, name: 'antigravity', urls: ['/electron-apps/antigravity/icon.png'], maxW: 48, maxH: 48 },
		{ iconId: 48, name: 'vesktop', urls: ['/electron-apps/vesktop/icon.png'], maxW: 48, maxH: 48 },
		{ iconId: 49, name: 'prism-launcher', urls: ['/icons/minecraft-1.12.2.png'], maxW: 48, maxH: 48 },
		{ iconId: 50, name: 'vapp-notepadpp', urls: appIconUrls('vapp-notepadpp', 48), maxW: 48, maxH: 48 },
		{ iconId: 51, name: 'vapp-dev-cpp', urls: appIconUrls('vapp-dev-cpp', 48), maxW: 48, maxH: 48 },
		{ iconId: 52, name: 'vapp-idafree', urls: appIconUrls('vapp-idafree', 48), maxW: 48, maxH: 48 },
	];

	if (editionId === 7 || editionId === 8) {
		specs.push(
			{ iconId: 27, name: 'aero-cap-min-normal', urls: ['/icons/windows-real/win7-aero/caption-min-normal.png'], maxW: 32, maxH: 24 },
			{ iconId: 28, name: 'aero-cap-min-hover', urls: ['/icons/windows-real/win7-aero/caption-min-hover.png'], maxW: 32, maxH: 24 },
			{ iconId: 29, name: 'aero-cap-min-pressed', urls: ['/icons/windows-real/win7-aero/caption-min-pressed.png'], maxW: 32, maxH: 24 },
			{ iconId: 30, name: 'aero-cap-min-inactive', urls: ['/icons/windows-real/win7-aero/caption-min-inactive.png'], maxW: 32, maxH: 24 },
			{ iconId: 31, name: 'aero-cap-max-normal', urls: ['/icons/windows-real/win7-aero/caption-max-normal.png'], maxW: 32, maxH: 24 },
			{ iconId: 32, name: 'aero-cap-max-hover', urls: ['/icons/windows-real/win7-aero/caption-max-hover.png'], maxW: 32, maxH: 24 },
			{ iconId: 33, name: 'aero-cap-max-pressed', urls: ['/icons/windows-real/win7-aero/caption-max-pressed.png'], maxW: 32, maxH: 24 },
			{ iconId: 34, name: 'aero-cap-max-inactive', urls: ['/icons/windows-real/win7-aero/caption-max-inactive.png'], maxW: 32, maxH: 24 },
			{ iconId: 35, name: 'aero-cap-restore-normal', urls: ['/icons/windows-real/win7-aero/caption-restore-normal.png'], maxW: 32, maxH: 24 },
			{ iconId: 36, name: 'aero-cap-restore-hover', urls: ['/icons/windows-real/win7-aero/caption-restore-hover.png'], maxW: 32, maxH: 24 },
			{ iconId: 37, name: 'aero-cap-restore-pressed', urls: ['/icons/windows-real/win7-aero/caption-restore-pressed.png'], maxW: 32, maxH: 24 },
			{ iconId: 38, name: 'aero-cap-restore-inactive', urls: ['/icons/windows-real/win7-aero/caption-restore-inactive.png'], maxW: 32, maxH: 24 },
			{ iconId: 39, name: 'aero-cap-close-normal', urls: ['/icons/windows-real/win7-aero/caption-close-normal.png'], maxW: 48, maxH: 24 },
			{ iconId: 40, name: 'aero-cap-close-hover', urls: ['/icons/windows-real/win7-aero/caption-close-hover.png'], maxW: 48, maxH: 24 },
			{ iconId: 41, name: 'aero-cap-close-pressed', urls: ['/icons/windows-real/win7-aero/caption-close-pressed.png'], maxW: 48, maxH: 24 },
			{ iconId: 42, name: 'aero-cap-close-inactive', urls: ['/icons/windows-real/win7-aero/caption-close-inactive.png'], maxW: 48, maxH: 24 }
		);
	}

	return specs;
}

function msstylesPartSpecsForEdition(editionId, slug, manifest, tsConsts) {
	const theme = manifest.themes?.[slug];
	const aeroTheme = editionId === 7 || editionId === 8 ? manifest.themes?.['win7-aero'] : undefined;
	if (!theme && !aeroTheme) return [];

	const getTsId = (...names) => {
		for (const n of names) {
			if (tsConsts.has(n)) return tsConsts.get(n);
		}
		return null;
	};

	const specs = [];
	const pushPart = (partId, name, part) => {
		if (partId === null || !part || !part.file) return;
		const m = Array.isArray(part.sizingMargins) && part.sizingMargins.length >= 4
			? part.sizingMargins
			: [0, 0, 0, 0];
		specs.push({
			partId,
			name,
			url: `/icons/windows-real/msstyles/${part.file}`,
			width: Math.max(1, Math.round(Number(part.width) || 0)),
			height: Math.max(1, Math.round(Number(part.height) || 0)),
			sizingMargins: [
				Math.max(0, Math.round(Number(m[0]) || 0)),
				Math.max(0, Math.round(Number(m[1]) || 0)),
				Math.max(0, Math.round(Number(m[2]) || 0)),
				Math.max(0, Math.round(Number(m[3]) || 0)),
			],
		});
	};

	const parts = theme?.parts;
	const aeroParts = aeroTheme?.parts;

	pushPart(
		getTsId('MSSTYLES_PART_TASKBAR_STRIP', 'MSSTYLES_PART_TASKBAR_BG'),
		'taskbar-strip',
		parts?.['taskbar-bottom'] ?? parts?.['taskbar-basic-bottom']
	);
	pushPart(
		getTsId('MSSTYLES_PART_START_BUTTON_NORMAL', 'MSSTYLES_PART_START_BUTTON'),
		'start-button',
		aeroParts?.['start-orb-normal'] ?? parts?.['startpanel-top']
	);
	pushPart(
		getTsId('MSSTYLES_PART_START_BUTTON_HOT', 'MSSTYLES_PART_START_BUTTON_HOVER'),
		'start-button-hover',
		aeroParts?.['start-orb-hover']
	);
	pushPart(
		getTsId('MSSTYLES_PART_START_BUTTON_PRESSED'),
		'start-button-pressed',
		aeroParts?.['start-orb-pressed']
	);
	pushPart(
		getTsId('MSSTYLES_PART_PUSH_BUTTON', 'MSSTYLES_PART_PUSHBUTTON_NORMAL', 'MSSTYLES_PART_PUSH_BUTTON_NORMAL'),
		'push-button',
		parts?.['button-push'] ?? parts?.['button-normal']
	);
	pushPart(
		getTsId('MSSTYLES_PART_PUSH_BUTTON_HOVER', 'MSSTYLES_PART_PUSHBUTTON_HOT', 'MSSTYLES_PART_PUSH_BUTTON_HOT'),
		'push-button-hover',
		parts?.['button-hover']
	);
	pushPart(
		getTsId('MSSTYLES_PART_PUSH_BUTTON_PRESSED', 'MSSTYLES_PART_PUSHBUTTON_PRESSED'),
		'push-button-pressed',
		parts?.['button-pressed']
	);
	pushPart(
		getTsId('MSSTYLES_PART_WINDOW_CAPTION'),
		'window-caption',
		parts?.['window-caption']
	);
	pushPart(
		getTsId('MSSTYLES_PART_TASKBAND_ITEM', 'MSSTYLES_PART_TASKBAND_BTN_NORMAL'),
		'taskband-item',
		parts?.['taskband-item']
	);

	return specs;
}

// ---------------------------------------------------------------------------
// Real TrueType Font Atlas Rasterizer (mirrors vibeNativeWinSession.ts)
// ---------------------------------------------------------------------------

const FONT_ATLAS_CHAR_COUNT = 95; // ASCII 0x20..=0x7E
const FONT_ATLAS_VARIANT_REGULAR = 0;
const FONT_ATLAS_VARIANT_BOLD = 1;
const FONT_ATLAS_VARIANT_SMALL = 2;
const FONT_ATLAS_VARIANT_LARGE = 3;

const FALLBACK_SANS_TTF = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf';
const FALLBACK_SANS_BOLD_TTF = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';
const FALLBACK_MONO_TTF = '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf';

function resolveFontFile(preferredName, fallbackPath) {
	const candidate = path.join(FONTS_ROOT, preferredName);
	if (fs.existsSync(candidate)) return candidate;
	return fallbackPath;
}

function fontSmoothingModeForEdition(editionId) {
	if (editionId <= 5 || (editionId >= 13 && editionId <= 15)) return 'aliased-1bit';
	if (editionId <= 7) return 'cleartype-gdi-rgb';
	return 'directwrite-cleartype';
}

function eraFontSpecForEdition(editionId) {
	if (editionId <= 4 || (editionId >= 13 && editionId <= 15)) {
		const regularPath = resolveFontFile('micross.ttf', FALLBACK_SANS_TTF);
		return {
			key: 'micross-11',
			regularPath,
			boldPath: regularPath,
			sizePx: 11,
		};
	}
	if (editionId <= 6) {
		return {
			key: 'tahoma-11',
			regularPath: resolveFontFile('tahoma.ttf', FALLBACK_SANS_TTF),
			boldPath: resolveFontFile('tahomabd.ttf', FALLBACK_SANS_BOLD_TTF),
			sizePx: 11,
		};
	}
	return {
		key: 'segoeui-12',
		regularPath: resolveFontFile('segoeui.ttf', FALLBACK_SANS_TTF),
		boldPath: resolveFontFile('segoeuib.ttf', FALLBACK_SANS_BOLD_TTF),
		sizePx: 12,
	};
}

function eraMonoFontSpecForEdition(editionId) {
	if (editionId <= 6 || (editionId >= 13 && editionId <= 15)) {
		return {
			key: 'lucon-14',
			fontPath: resolveFontFile('lucon.ttf', FALLBACK_MONO_TTF),
			sizePx: 14,
		};
	}
	return {
		key: 'consola-14',
		fontPath: resolveFontFile('consola.ttf', FALLBACK_MONO_TTF),
		sizePx: 14,
	};
}

function fontAtlasVariantSpec(spec, variant) {
	switch (variant) {
		case FONT_ATLAS_VARIANT_BOLD:
			return {
				variant,
				fontPath: spec.boldPath,
				sizePx: spec.sizePx,
				cellW: 16,
				cellH: 16,
				baselineY: 12,
			};
		case FONT_ATLAS_VARIANT_SMALL:
			return {
				variant,
				fontPath: spec.regularPath,
				sizePx: Math.max(9, spec.sizePx - 2),
				cellW: 14,
				cellH: 14,
				baselineY: 11,
			};
		case FONT_ATLAS_VARIANT_LARGE:
			return {
				variant,
				fontPath: spec.boldPath,
				sizePx: 22,
				cellW: 24,
				cellH: 28,
				baselineY: 22,
			};
		case FONT_ATLAS_VARIANT_REGULAR:
		default:
			return {
				variant: FONT_ATLAS_VARIANT_REGULAR,
				fontPath: spec.regularPath,
				sizePx: spec.sizePx,
				cellW: 16,
				cellH: 16,
				baselineY: 12,
			};
	}
}

function thresholdAliased1BitAlphaToRgba(alphaBytes, threshold = 118) {
	const out = new Uint8Array(alphaBytes.length * 4);
	for (let i = 0; i < alphaBytes.length; i++) {
		const on = alphaBytes[i] >= threshold ? 255 : 0;
		const d = i * 4;
		out[d] = on;
		out[d + 1] = on;
		out[d + 2] = on;
		out[d + 3] = on;
	}
	return out;
}

function filterClearType3xAlphaToRgba(alpha3xBytes, widthPx, heightPx, cellW) {
	const out = new Uint8Array(widthPx * heightPx * 4);
	if (widthPx <= 0 || heightPx <= 0) return out;
	const width3x = widthPx * 3;
	const safeCellW = cellW > 0 ? cellW : widthPx;

	for (let y = 0; y < heightPx; y++) {
		const srcRowBase = y * width3x;
		const dstRowBase = y * widthPx * 4;
		for (let x = 0; x < widthPx; x++) {
			const cellStart = Math.floor(x / safeCellW) * safeCellW * 3;
			const cellEnd = Math.min(width3x, cellStart + safeCellW * 3);
			const baseSub = x * 3;
			let covR = 0;
			let covG = 0;
			let covB = 0;
			for (let ch = 0; ch < 3; ch++) {
				const idx = baseSub + ch;
				const sM2 = idx - 2 >= cellStart && idx - 2 < cellEnd ? alpha3xBytes[srcRowBase + idx - 2] : 0;
				const sM1 = idx - 1 >= cellStart && idx - 1 < cellEnd ? alpha3xBytes[srcRowBase + idx - 1] : 0;
				const s0 = idx >= cellStart && idx < cellEnd ? alpha3xBytes[srcRowBase + idx] : 0;
				const sP1 = idx + 1 >= cellStart && idx + 1 < cellEnd ? alpha3xBytes[srcRowBase + idx + 1] : 0;
				const sP2 = idx + 2 >= cellStart && idx + 2 < cellEnd ? alpha3xBytes[srcRowBase + idx + 2] : 0;
				const filtered = Math.min(
					255,
					Math.floor((28 * sM2 + 56 * sM1 + 85 * s0 + 56 * sP1 + 28 * sP2 + 126) / 253)
				);
				if (ch === 0) covR = filtered;
				else if (ch === 1) covG = filtered;
				else covB = filtered;
			}
			const dstIdx = dstRowBase + x * 4;
			out[dstIdx] = covR;
			out[dstIdx + 1] = covG;
			out[dstIdx + 2] = covB;
			out[dstIdx + 3] = Math.max(covR, covG, covB);
		}
	}
	return out;
}

const cachedTrueTypeAtlases = new Map();

function rasterizeTrueTypeAtlas(fontPath, sizePx, cellW, cellH, baselineY, isAliased) {
	const cacheKey = `${fontPath}|${sizePx}|${cellW}x${cellH}|b${baselineY}|a${isAliased ? 1 : 0}`;
	const hit = cachedTrueTypeAtlases.get(cacheKey);
	if (hit) return hit;

	const atlasW = FONT_ATLAS_CHAR_COUNT * cellW;
	const atlasH = cellH;
	const alphaW = isAliased ? atlasW : atlasW * 3;
	const expectedBytes = FONT_ATLAS_CHAR_COUNT + alphaW * atlasH;

	const pyScript = [
		'import math, sys',
		'from PIL import Image, ImageDraw, ImageFont',
		'font_path = sys.argv[1]',
		'size_px = int(sys.argv[2])',
		'cell_w = int(sys.argv[3])',
		'cell_h = int(sys.argv[4])',
		'baseline_y = int(sys.argv[5])',
		'is_aliased = int(sys.argv[6]) != 0',
		'count = 95',
		'font1x = ImageFont.truetype(font_path, size_px)',
		'widths = bytearray(count)',
		'if is_aliased:',
		'    atlas = Image.new("L", (count * cell_w, cell_h), 0)',
		'    for i in range(count):',
		'        ch = chr(32 + i)',
		'        widths[i] = max(3, min(cell_w - 1, math.ceil(font1x.getlength(ch))))',
		'        if i == 0: continue',
		'        cell = Image.new("L", (cell_w, cell_h), 0)',
		'        ImageDraw.Draw(cell).text((0, baseline_y), ch, fill=255, font=font1x, anchor="ls")',
		'        atlas.paste(cell, (i * cell_w, 0))',
		'else:',
		'    font3x = ImageFont.truetype(font_path, size_px * 3)',
		'    atlas = Image.new("L", (count * cell_w * 3, cell_h), 0)',
		'    for i in range(count):',
		'        ch = chr(32 + i)',
		'        widths[i] = max(3, min(cell_w - 1, math.ceil(font1x.getlength(ch))))',
		'        if i == 0: continue',
		'        cell = Image.new("L", (cell_w * 3, cell_h * 3), 0)',
		'        ImageDraw.Draw(cell).text((0, baseline_y * 3), ch, fill=255, font=font3x, anchor="ls")',
		'        cell_1y = cell.resize((cell_w * 3, cell_h), Image.Resampling.BILINEAR)',
		'        atlas.paste(cell_1y, (i * cell_w * 3, 0))',
		'sys.stdout.buffer.write(bytes(widths) + atlas.tobytes())',
	].join('\n');

	const raw = execFileSync(
		'python3',
		[
			'-c',
			pyScript,
			fontPath,
			String(sizePx),
			String(cellW),
			String(cellH),
			String(baselineY),
			isAliased ? '1' : '0',
		],
		{
			maxBuffer: expectedBytes + 1024 * 1024,
			stdio: ['ignore', 'pipe', 'pipe'],
		}
	);

	if (raw.length !== expectedBytes) {
		throw new Error(`Rasterized font atlas ${fontPath} size ${raw.length} != expected ${expectedBytes}`);
	}

	const widths = new Uint8Array(FONT_ATLAS_CHAR_COUNT);
	widths.set(raw.subarray(0, FONT_ATLAS_CHAR_COUNT));
	const alphaBytes = new Uint8Array(raw.buffer, raw.byteOffset + FONT_ATLAS_CHAR_COUNT, alphaW * atlasH);
	const rgba = isAliased
		? thresholdAliased1BitAlphaToRgba(alphaBytes, 118)
		: filterClearType3xAlphaToRgba(alphaBytes, atlasW, atlasH, cellW);

	const result = { atlasW, atlasH, cellW, rgba, widths };
	cachedTrueTypeAtlases.set(cacheKey, result);
	return result;
}

function getFontAtlasesForEdition(editionId) {
	const spec = eraFontSpecForEdition(editionId);
	const monoSpec = eraMonoFontSpecForEdition(editionId);
	const isAliased = fontSmoothingModeForEdition(editionId) === 'aliased-1bit';

	const variants = [
		FONT_ATLAS_VARIANT_REGULAR,
		FONT_ATLAS_VARIANT_BOLD,
		FONT_ATLAS_VARIANT_SMALL,
		FONT_ATLAS_VARIANT_LARGE,
	].map((variant) => {
		const v = fontAtlasVariantSpec(spec, variant);
		const atlas = rasterizeTrueTypeAtlas(v.fontPath, v.sizePx, v.cellW, v.cellH, v.baselineY, isAliased);
		return { variant, atlas };
	});

	const mono = rasterizeTrueTypeAtlas(monoSpec.fontPath, monoSpec.sizePx, 8, 16, 13, isAliased);
	return { variants, mono };
}

// ---------------------------------------------------------------------------
// WASM Session Driver (exact live browser pipeline)
// ---------------------------------------------------------------------------

let cachedWasmModule = null;

function createLiveWasmSession(editionId, width, height) {
	if (!cachedWasmModule) {
		const wasmBytes = fs.readFileSync(WASM_PATH);
		cachedWasmModule = new WebAssembly.Module(wasmBytes);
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
	const decoder = new TextDecoder();

	const handle = ex.vibe_native_win_create(editionId, width, height);
	if (!handle) {
		throw new Error(`vibe_native_win_create(${editionId}, ${width}, ${height}) returned null`);
	}

	if (typeof ex.vibe_native_win_set_clock === 'function') {
		ex.vibe_native_win_set_clock(handle, 2026, 12, 15, 12, 0);
	}

	const encoder = new TextEncoder();

	function uploadWallpaperRgba(img) {
		if (typeof ex.vibe_native_win_set_wallpaper_rgba !== 'function') return false;
		const len = img.rgba.byteLength;
		if (len === 0) return false;
		const ptr = ex.vibe_alloc(len);
		if (!ptr) return false;
		try {
			new Uint8Array(ex.memory.buffer, ptr, len).set(img.rgba);
			ex.vibe_native_win_set_wallpaper_rgba(handle, ptr, img.width, img.height);
			return true;
		} finally {
			ex.vibe_free(ptr, len);
		}
	}

	function launch(cmd) {
		if (typeof ex.vibe_native_win_launch !== 'function') return 0;
		const bytes = encoder.encode(cmd);
		const ptr = ex.vibe_alloc(bytes.length);
		if (!ptr) return 0;
		try {
			new Uint8Array(ex.memory.buffer, ptr, bytes.length).set(bytes);
			return ex.vibe_native_win_launch(handle, ptr, bytes.length);
		} finally {
			ex.vibe_free(ptr, bytes.length);
		}
	}

	function uploadIconRgba(iconId, img) {
		if (typeof ex.vibe_native_win_set_icon_rgba !== 'function') return false;
		const len = img.rgba.byteLength;
		if (len === 0) return false;
		const ptr = ex.vibe_alloc(len);
		if (!ptr) return false;
		try {
			new Uint8Array(ex.memory.buffer, ptr, len).set(img.rgba);
			ex.vibe_native_win_set_icon_rgba(handle, iconId, ptr, img.width, img.height);
			return true;
		} finally {
			ex.vibe_free(ptr, len);
		}
	}

	function uploadMsstylesPartRgba(partId, img, margins) {
		if (typeof ex.vibe_native_win_set_msstyles_part_rgba !== 'function') return false;
		const len = img.rgba.byteLength;
		if (len === 0) return false;
		const ptr = ex.vibe_alloc(len);
		if (!ptr) return false;
		try {
			new Uint8Array(ex.memory.buffer, ptr, len).set(img.rgba);
			const [ml, mr, mt, mb] = margins;
			ex.vibe_native_win_set_msstyles_part_rgba(handle, partId, ptr, img.width, img.height, ml, mr, mt, mb);
			return true;
		} finally {
			ex.vibe_free(ptr, len);
		}
	}

	function uploadFontAtlasRgba(atlas) {
		if (typeof ex.vibe_native_win_set_font_atlas_rgba !== 'function') return false;
		if (!atlas || atlas.rgba.byteLength === 0 || atlas.widths.byteLength !== FONT_ATLAS_CHAR_COUNT) return false;
		const rgbaLen = atlas.rgba.byteLength;
		const widthsLen = atlas.widths.byteLength;
		const rgbaPtr = ex.vibe_alloc(rgbaLen);
		if (!rgbaPtr) return false;
		const widthsPtr = ex.vibe_alloc(widthsLen);
		if (!widthsPtr) {
			ex.vibe_free(rgbaPtr, rgbaLen);
			return false;
		}
		try {
			new Uint8Array(ex.memory.buffer, rgbaPtr, rgbaLen).set(atlas.rgba);
			new Uint8Array(ex.memory.buffer, widthsPtr, widthsLen).set(atlas.widths);
			return ex.vibe_native_win_set_font_atlas_rgba(handle, rgbaPtr, atlas.atlasW, atlas.atlasH, widthsPtr) === 0;
		} finally {
			ex.vibe_free(widthsPtr, widthsLen);
			ex.vibe_free(rgbaPtr, rgbaLen);
		}
	}

	function uploadFontAtlasVariantRgba(variant, atlas) {
		if (typeof ex.vibe_native_win_set_font_atlas_variant_rgba !== 'function') return false;
		if (!atlas || atlas.rgba.byteLength === 0 || atlas.widths.byteLength !== FONT_ATLAS_CHAR_COUNT) return false;
		const rgbaLen = atlas.rgba.byteLength;
		const widthsLen = atlas.widths.byteLength;
		const rgbaPtr = ex.vibe_alloc(rgbaLen);
		if (!rgbaPtr) return false;
		const widthsPtr = ex.vibe_alloc(widthsLen);
		if (!widthsPtr) {
			ex.vibe_free(rgbaPtr, rgbaLen);
			return false;
		}
		try {
			new Uint8Array(ex.memory.buffer, rgbaPtr, rgbaLen).set(atlas.rgba);
			new Uint8Array(ex.memory.buffer, widthsPtr, widthsLen).set(atlas.widths);
			return (
				ex.vibe_native_win_set_font_atlas_variant_rgba(
					handle,
					variant,
					rgbaPtr,
					atlas.atlasW,
					atlas.atlasH,
					widthsPtr
				) === 0
			);
		} finally {
			ex.vibe_free(widthsPtr, widthsLen);
			ex.vibe_free(rgbaPtr, rgbaLen);
		}
	}

	function uploadMonoFontAtlasRgba(atlas) {
		if (typeof ex.vibe_native_win_set_mono_font_atlas_rgba !== 'function') return false;
		if (!atlas || atlas.rgba.byteLength === 0 || atlas.cellW <= 0) return false;
		const rgbaLen = atlas.rgba.byteLength;
		const rgbaPtr = ex.vibe_alloc(rgbaLen);
		if (!rgbaPtr) return false;
		try {
			new Uint8Array(ex.memory.buffer, rgbaPtr, rgbaLen).set(atlas.rgba);
			return (
				ex.vibe_native_win_set_mono_font_atlas_rgba(handle, rgbaPtr, atlas.atlasW, atlas.atlasH, atlas.cellW) === 0
			);
		} finally {
			ex.vibe_free(rgbaPtr, rgbaLen);
		}
	}

	function renderCopy() {
		const ptr = ex.vibe_native_win_render(handle);
		const w = ex.vibe_native_win_width(handle);
		const h = ex.vibe_native_win_height(handle);
		const rgba = new Uint8Array(w * h * 4);
		rgba.set(new Uint8Array(ex.memory.buffer, ptr, w * h * 4));
		return { width: w, height: h, rgba };
	}

	function getStatus() {
		const len = ex.vibe_native_win_status_json(handle);
		const ptr = ex.vibe_native_win_status_ptr(handle);
		const slice = new Uint8Array(ex.memory.buffer, ptr, len);
		return JSON.parse(decoder.decode(slice));
	}

	function mouse(x, y, buttons) {
		return ex.vibe_native_win_mouse(handle, Math.round(x), Math.round(y), buttons);
	}

	function key(scancode, pressed) {
		return ex.vibe_native_win_key(handle, scancode, pressed ? 1 : 0);
	}

	function tick(dtMs = 16) {
		fakeNowMs += dtMs;
		return ex.vibe_native_win_tick(handle, dtMs);
	}

	function settle(frames = 20, dtMs = 20) {
		for (let i = 0; i < frames; i++) {
			tick(dtMs);
		}
	}

	function click(x, y, buttonMask = 1) {
		mouse(x, y, 0);
		tick(16);
		mouse(x, y, buttonMask);
		tick(16);
		mouse(x, y, 0);
		settle(16, 20);
	}

	function destroy() {
		ex.vibe_native_win_destroy(handle);
	}

	return {
		uploadWallpaperRgba,
		launch,
		uploadIconRgba,
		uploadMsstylesPartRgba,
		uploadFontAtlasRgba,
		uploadFontAtlasVariantRgba,
		uploadMonoFontAtlasRgba,
		renderCopy,
		getStatus,
		mouse,
		key,
		tick,
		settle,
		click,
		destroy,
	};
}

function loadPublicPng(urlPath, maxW, maxH) {
	const rel = urlPath.startsWith('/') ? urlPath.slice(1) : urlPath;
	const abs = path.join(PUBLIC_DIR, rel);
	if (!fs.existsSync(abs)) return null;
	try {
		const decoded = decodePngFile(abs);
		if (maxW && maxH && (decoded.width > maxW || decoded.height > maxH)) {
			const scale = Math.min(maxW / decoded.width, maxH / decoded.height);
			return resizeBilinear(
				decoded,
				Math.max(1, Math.round(decoded.width * scale)),
				Math.max(1, Math.round(decoded.height * scale))
			);
		}
		return decoded;
	} catch {
		return null;
	}
}

// ---------------------------------------------------------------------------
// Visual & Behavioral Assertions
// ---------------------------------------------------------------------------

function diffFramesPct(a, b) {
	const total = a.width * a.height;
	let changed = 0;
	for (let i = 0; i < a.rgba.length; i += 4) {
		if (
			Math.abs(a.rgba[i] - b.rgba[i]) > 6 ||
			Math.abs(a.rgba[i + 1] - b.rgba[i + 1]) > 6 ||
			Math.abs(a.rgba[i + 2] - b.rgba[i + 2]) > 6
		) {
			changed++;
		}
	}
	return (changed * 100) / Math.max(1, total);
}

function analyzeStartButton(img, edition) {
	const r = edition.startRect;
	const crop = cropImage(img, r.x, r.y, r.w, r.h);
	const total = crop.width * crop.height;

	let greyCount = 0;
	let greenCount = 0;
	let blueCyanCount = 0;
	let brightWhiteCount = 0;
	let lumaSum = 0;
	let lumaSqSum = 0;
	const colorBuckets = new Set();

	for (let i = 0; i < crop.rgba.length; i += 4) {
		const red = crop.rgba[i];
		const grn = crop.rgba[i + 1];
		const blu = crop.rgba[i + 2];
		const maxC = Math.max(red, grn, blu);
		const minC = Math.min(red, grn, blu);
		const sat = maxC - minC;
		const luma = 0.299 * red + 0.587 * grn + 0.114 * blu;

		lumaSum += luma;
		lumaSqSum += luma * luma;
		colorBuckets.add(((red >> 4) << 8) | ((grn >> 4) << 4) | (blu >> 4));

		if (sat <= 12 && luma >= 120 && luma <= 225) {
			greyCount++;
		}
		if (grn > red + 20 && grn > blu + 20 && grn >= 80) {
			greenCount++;
		}
		if (blu > red + 18 && blu >= 95) {
			blueCyanCount++;
		}
		if (red >= 210 && grn >= 210 && blu >= 210) {
			brightWhiteCount++;
		}
	}

	const meanLuma = lumaSum / Math.max(1, total);
	const lumaStd = Math.sqrt(Math.max(0, lumaSqSum / Math.max(1, total) - meanLuma * meanLuma));
	const greyPct = (greyCount * 100) / Math.max(1, total);
	const greenPct = (greenCount * 100) / Math.max(1, total);
	const blueCyanPct = (blueCyanCount * 100) / Math.max(1, total);
	const whitePct = (brightWhiteCount * 100) / Math.max(1, total);

	// Detect flat grey push-button overwrite (e.g. broken MSSTYLES_PART_START_BUTTON ABI)
	const isFlatGrey = greyPct > 70 && greenPct < 2 && blueCyanPct < 2;

	let eraPass = false;
	let detail = '';

	if (edition.slug === 'winxp') {
		eraPass = !isFlatGrey && greenPct >= 25;
		detail = `green=${greenPct.toFixed(1)}% grey=${greyPct.toFixed(1)}% std=${lumaStd.toFixed(1)}`;
	} else if (edition.slug === 'win7') {
		eraPass = !isFlatGrey && blueCyanPct >= 10 && colorBuckets.size >= 8;
		detail = `blueCyan=${blueCyanPct.toFixed(1)}% grey=${greyPct.toFixed(1)}% buckets=${colorBuckets.size}`;
	} else if (edition.slug === 'win81') {
		eraPass = !isFlatGrey && (whitePct >= 2 || blueCyanPct >= 2) && lumaStd >= 14;
		detail = `white=${whitePct.toFixed(1)}% blue=${blueCyanPct.toFixed(1)}% grey=${greyPct.toFixed(1)}% std=${lumaStd.toFixed(1)}`;
	} else if (edition.slug === 'win10') {
		eraPass = !isFlatGrey && (whitePct >= 2 || blueCyanPct >= 2) && lumaStd >= 14;
		detail = `white=${whitePct.toFixed(1)}% blue=${blueCyanPct.toFixed(1)}% grey=${greyPct.toFixed(1)}% std=${lumaStd.toFixed(1)}`;
	} else if (edition.slug === 'win11') {
		eraPass = !isFlatGrey && blueCyanPct >= 4 && lumaStd >= 12;
		detail = `blue=${blueCyanPct.toFixed(1)}% grey=${greyPct.toFixed(1)}% std=${lumaStd.toFixed(1)}`;
	}

	return {
		pass: eraPass,
		isFlatGrey,
		detail,
	};
}

function checkStartMenuContent(desktopImg, startImg, status) {
	const diffPct = diffFramesPct(desktopImg, startImg);
	const popups = Array.isArray(status.popupRects) ? status.popupRects : [];
	let contentVariance = 0;

	if (popups.length > 0) {
		const p = popups[0];
		const crop = cropImage(startImg, p.x, p.y, p.width, p.height);
		const total = crop.width * crop.height;
		let sum = 0;
		let sq = 0;
		for (let i = 0; i < crop.rgba.length; i += 4) {
			const l = 0.299 * crop.rgba[i] + 0.587 * crop.rgba[i + 1] + 0.114 * crop.rgba[i + 2];
			sum += l;
			sq += l * l;
		}
		const mean = sum / Math.max(1, total);
		contentVariance = Math.sqrt(Math.max(0, sq / Math.max(1, total) - mean * mean));
	}

	const pass = Boolean(status.startOpen) && diffPct >= 1.0 && contentVariance >= 8.0;
	return {
		pass,
		detail: `startOpen=${Boolean(status.startOpen)} diff=${diffPct.toFixed(1)}% std=${contentVariance.toFixed(1)}`,
	};
}

function analyzeWindowClientArea(desktopImg, appImg, win, options = {}) {
	const isDarkTerminal = Boolean(options.isDarkTerminal);
	if (!win || win.minimized) {
		return {
			pass: false,
			detail: 'window missing or minimized',
		};
	}
	const wx = Math.round(Number(win.x) || 0);
	const wy = Math.round(Number(win.y) || 0);
	const ww = Math.round(Number(win.width) || 0);
	const wh = Math.round(Number(win.height) || 0);
	if (ww < 150 || wh < 120) {
		return {
			pass: false,
			detail: `bounds too small (${ww}x${wh})`,
		};
	}

	const insetX = Math.min(10, Math.floor(ww / 12));
	const titleBarH = Math.min(34, Math.floor(wh / 5));
	const insetBottom = Math.min(10, Math.floor(wh / 12));
	const cx = Math.max(0, Math.min(appImg.width - 1, wx + insetX));
	const cy = Math.max(0, Math.min(appImg.height - 1, wy + titleBarH));
	const cw = Math.max(1, Math.min(appImg.width - cx, ww - insetX * 2));
	const ch = Math.max(1, Math.min(appImg.height - cy, wh - titleBarH - insetBottom));

	const clientApp = cropImage(appImg, cx, cy, cw, ch);
	const clientDesktop = cropImage(desktopImg, cx, cy, cw, ch);
	const diffPct = diffFramesPct(clientDesktop, clientApp);

	const total = clientApp.width * clientApp.height;
	let lumaSum = 0;
	let lumaSqSum = 0;
	let alphaBad = 0;
	let magentaCount = 0;
	let blackCount = 0;
	let brightTextCount = 0;
	let extremeJumpCount = 0;
	const colorBuckets = new Set();

	for (let y = 0; y < clientApp.height; y++) {
		for (let x = 0; x < clientApp.width; x++) {
			const i = (y * clientApp.width + x) * 4;
			const r = clientApp.rgba[i];
			const g = clientApp.rgba[i + 1];
			const b = clientApp.rgba[i + 2];
			const a = clientApp.rgba[i + 3];
			if (a < 250) alphaBad++;
			if (r >= 240 && g <= 15 && b >= 240) magentaCount++;
			if (r <= 4 && g <= 4 && b <= 4) blackCount++;

			const luma = 0.299 * r + 0.587 * g + 0.114 * b;
			if (luma >= 80) brightTextCount++;
			lumaSum += luma;
			lumaSqSum += luma * luma;
			colorBuckets.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));

			if (x + 1 < clientApp.width) {
				const j = i + 4;
				const dr = Math.abs(r - clientApp.rgba[j]);
				const dg = Math.abs(g - clientApp.rgba[j + 1]);
				const db = Math.abs(b - clientApp.rgba[j + 2]);
				if (dr > 90 && dg > 90 && db > 90) {
					extremeJumpCount++;
				}
			}
		}
	}

	const meanLuma = lumaSum / Math.max(1, total);
	const lumaStd = Math.sqrt(Math.max(0, lumaSqSum / Math.max(1, total) - meanLuma * meanLuma));
	const magentaPct = (magentaCount * 100) / Math.max(1, total);
	const blackPct = (blackCount * 100) / Math.max(1, total);
	const noisePct = (extremeJumpCount * 100) / Math.max(1, total);

	const pass = isDarkTerminal
		? diffPct >= 50.0 &&
			lumaStd >= 4.0 &&
			colorBuckets.size >= 2 &&
			alphaBad === 0 &&
			magentaPct < 1.0 &&
			blackPct < 99.5 &&
			brightTextCount >= 40 &&
			noisePct < 35.0
		: diffPct >= 50.0 &&
			lumaStd >= 8.0 &&
			colorBuckets.size >= 6 &&
			alphaBad === 0 &&
			magentaPct < 1.0 &&
			blackPct < 85.0 &&
			noisePct < 35.0;

	const extra = isDarkTerminal ? ` bright=${brightTextCount} black=${blackPct.toFixed(1)}%` : '';
	return {
		pass,
		detail: `rect=${ww}x${wh} diff=${diffPct.toFixed(1)}% std=${lumaStd.toFixed(1)} buckets=${colorBuckets.size} badA=${alphaBad} mag=${magentaPct.toFixed(2)}% noise=${noisePct.toFixed(1)}%${extra}`,
	};
}

function analyzeFullFrameHealth(img) {
	const total = img.width * img.height;
	let lumaSum = 0;
	let lumaSqSum = 0;
	let alphaBad = 0;
	let magentaCount = 0;
	let extremeJumpCount = 0;
	const colorBuckets = new Set();

	for (let y = 0; y < img.height; y++) {
		for (let x = 0; x < img.width; x++) {
			const i = (y * img.width + x) * 4;
			const r = img.rgba[i];
			const g = img.rgba[i + 1];
			const b = img.rgba[i + 2];
			const a = img.rgba[i + 3];
			if (a < 250) alphaBad++;
			if (r >= 240 && g <= 15 && b >= 240) magentaCount++;

			const luma = 0.299 * r + 0.587 * g + 0.114 * b;
			lumaSum += luma;
			lumaSqSum += luma * luma;
			colorBuckets.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));

			if (x + 1 < img.width) {
				const j = i + 4;
				const dr = Math.abs(r - img.rgba[j]);
				const dg = Math.abs(g - img.rgba[j + 1]);
				const db = Math.abs(b - img.rgba[j + 2]);
				if (dr > 90 && dg > 90 && db > 90) {
					extremeJumpCount++;
				}
			}
		}
	}

	const meanLuma = lumaSum / Math.max(1, total);
	const lumaStd = Math.sqrt(Math.max(0, lumaSqSum / Math.max(1, total) - meanLuma * meanLuma));
	const magentaPct = (magentaCount * 100) / Math.max(1, total);
	const noisePct = (extremeJumpCount * 100) / Math.max(1, total);

	const pass =
		lumaStd >= 8.0 &&
		colorBuckets.size >= 4 &&
		alphaBad === 0 &&
		magentaPct < 1.0 &&
		noisePct < 35.0;

	return {
		pass,
		detail: `std=${lumaStd.toFixed(1)} buckets=${colorBuckets.size} badA=${alphaBad} mag=${magentaPct.toFixed(2)}% noise=${noisePct.toFixed(1)}%`,
	};
}

// ---------------------------------------------------------------------------
// Collage Builders
// ---------------------------------------------------------------------------

function buildCollageGrid(rows, colTitles, getRowImages) {
	const cellW = 512;
	const cellH = 320;
	const headerH = 26;
	const pad = 6;
	const cols = colTitles.length;

	const totalW = pad + cols * (cellW + pad);
	const totalH = pad + rows.length * (headerH + cellH + pad);
	const canvas = {
		width: totalW,
		height: totalH,
		rgba: new Uint8Array(totalW * totalH * 4),
	};
	fillRect(canvas, 0, 0, totalW, totalH, 18, 22, 30, 255);

	for (let r = 0; r < rows.length; r++) {
		const row = rows[r];
		const rowY = pad + r * (headerH + cellH + pad);
		const imgs = getRowImages(row);

		for (let c = 0; c < cols; c++) {
			const cellX = pad + c * (cellW + pad);
			fillRect(canvas, cellX, rowY, cellW, headerH, 32, 39, 52, 255);
			drawLabel(canvas, `${row.label} - ${colTitles[c]}`, cellX + 8, rowY + 6, 235, 240, 250, 2);
			const scaled = resizeBilinear(imgs[c], cellW, cellH);
			blitImage(canvas, scaled, cellX, rowY + headerH);
		}
	}

	return canvas;
}

function buildCollage(rows) {
	return buildCollageGrid(
		rows,
		['DESKTOP', 'START', 'RCLICK / PROPERTIES'],
		(row) => [row.desktopImg, row.startImg, row.propsImg]
	);
}

function buildAppsCollage(rows) {
	return buildCollageGrid(
		rows,
		['FILE EXPLORER (THIS PC)', 'TASKBAR SETTINGS', 'CALCULATOR', 'NOTEPAD'],
		(row) => [row.explorerImg, row.tbSettingsImg, row.calcImg, row.notepadImg]
	);
}

function buildApps2Collage(rows) {
	return buildCollageGrid(
		rows,
		['MSPAINT', 'TASK MANAGER', 'COMMAND PROMPT', 'BROWSER / EDGE'],
		(row) => [row.mspaintImg, row.taskmgrImg, row.cmdImg, row.browserImg]
	);
}

function buildApps3Collage(rows) {
	return buildCollageGrid(
		rows,
		['CONTROL PANEL', 'SETTINGS / DISPLAY', 'WORDPAD', 'REGEDIT'],
		(row) => [row.controlImg, row.deskImg, row.wordpadImg, row.regeditImg]
	);
}

function buildApps4Collage(rows) {
	return buildCollageGrid(
		rows,
		['MINESWEEPER', 'SOLITAIRE', 'CHARMAP', 'VOLUME MIXER'],
		(row) => [row.winmineImg, row.solImg, row.charmapImg, row.sndvolImg]
	);
}

function buildApps5Collage(rows) {
	return buildCollageGrid(
		rows,
		['SYSTEM INFO', 'WINVER', 'SERVICES', 'DISK MGMT'],
		(row) => [row.msinfo32Img, row.winverImg, row.servicesImg, row.diskmgmtImg]
	);
}

function buildClassicCollage(rows) {
	return buildCollageGrid(
		rows,
		['DESKTOP', 'START / PROGMAN', 'EXPLORER / WINFILE'],
		(row) => [row.desktopImg, row.startImg, row.explorerImg]
	);
}

function createPopulatedSession(ed, wpImg, decodedIcons, decodedParts) {
	const session = createLiveWasmSession(ed.editionId, WIDTH, HEIGHT);
	const fontAtlases = getFontAtlasesForEdition(ed.editionId);
	let fontAtlasesUploaded = 0;
	for (const item of fontAtlases.variants) {
		let ok = false;
		if (item.variant === FONT_ATLAS_VARIANT_REGULAR) {
			ok = session.uploadFontAtlasRgba(item.atlas) || ok;
		}
		ok = session.uploadFontAtlasVariantRgba(item.variant, item.atlas) || ok;
		if (ok) fontAtlasesUploaded++;
	}
	if (fontAtlases.mono && session.uploadMonoFontAtlasRgba(fontAtlases.mono)) {
		fontAtlasesUploaded++;
	}

	const wallpaperUploaded = wpImg ? session.uploadWallpaperRgba(wpImg) : false;
	let iconsUploaded = 0;
	for (const item of decodedIcons) {
		if (session.uploadIconRgba(item.iconId, item.img)) {
			iconsUploaded++;
		}
	}
	let partsUploaded = 0;
	for (const item of decodedParts) {
		if (session.uploadMsstylesPartRgba(item.partId, item.img, item.sizingMargins)) {
			partsUploaded++;
		}
	}
	session.settle(8, 16);
	return { session, fontAtlasesUploaded, wallpaperUploaded, iconsUploaded, partsUploaded };
}

// ---------------------------------------------------------------------------
// Gate 3: Full Browser-Pipeline WASM Audit
// ---------------------------------------------------------------------------

function runGate3LiveWasm(tsConsts) {
	fs.mkdirSync(OUT_DIR, { recursive: true });
	const manifest = fs.existsSync(MSSTYLES_MANIFEST_PATH)
		? JSON.parse(fs.readFileSync(MSSTYLES_MANIFEST_PATH, 'utf8'))
		: { themes: {} };

	const editionResults = [];
	const collageRows = [];
	const appsCollageRows = [];
	const apps2CollageRows = [];
	const apps3CollageRows = [];
	const apps4CollageRows = [];
	const apps5CollageRows = [];
	const generatedFiles = [];

	for (const ed of EDITIONS) {
		// Decode real edition JPG wallpaper, icons, and msstyles parts once per edition
		const wpPath = path.join(WALLPAPERS_ROOT, ed.wallpaperFile);
		const wpImg = decodeJpgWallpaperRgba(wpPath, WIDTH, HEIGHT);

		const iconSpecs = iconSpecsForEdition(ed.editionId, ed.slug);
		const decodedIcons = [];
		for (const spec of iconSpecs) {
			for (const url of spec.urls) {
				const decoded = loadPublicPng(url, spec.maxW ?? 48, spec.maxH ?? 48);
				if (decoded) {
					decodedIcons.push({ iconId: spec.iconId, img: decoded });
					break;
				}
			}
		}

		const partSpecs = msstylesPartSpecsForEdition(ed.editionId, ed.slug, manifest, tsConsts);
		const decodedParts = [];
		for (const spec of partSpecs) {
			const decoded = loadPublicPng(spec.url, spec.width, spec.height);
			if (decoded) {
				decodedParts.push({
					partId: spec.partId,
					img: decoded,
					sizingMargins: spec.sizingMargins,
				});
			}
		}

		const { session, fontAtlasesUploaded, wallpaperUploaded, iconsUploaded, partsUploaded } = createPopulatedSession(
			ed,
			wpImg,
			decodedIcons,
			decodedParts
		);
		try {
			// Capture desktop
			const desktopImg = session.renderCopy();
			const desktopPath = path.join(OUT_DIR, `${ed.slug}-desktop.png`);
			writePng(desktopPath, desktopImg);
			generatedFiles.push(desktopPath);

			// Capture 2x magnified taskbar + Start button zoom
			const tbCropH = Math.min(HEIGHT, ed.taskbarHeight + 16);
			const taskbarCrop = cropImage(desktopImg, 0, HEIGHT - tbCropH, WIDTH, tbCropH);
			const taskbarZoom = scaleNearest(taskbarCrop, 2);
			const taskbarZoomPath = path.join(OUT_DIR, `${ed.slug}-taskbar-zoom.png`);
			writePng(taskbarZoomPath, taskbarZoom);
			generatedFiles.push(taskbarZoomPath);

			// Assertion 3a: Start button visual check
			const startBtnCheck = analyzeStartButton(desktopImg, ed);

			// Assertion 3b: Click Start button center
			session.click(ed.startClick.x, ed.startClick.y, 1);
			const startStatus = session.getStatus();
			const startImg = session.renderCopy();
			const startPath = path.join(OUT_DIR, `${ed.slug}-start.png`);
			writePng(startPath, startImg);
			generatedFiles.push(startPath);

			const startClickCheck = checkStartMenuContent(desktopImg, startImg, startStatus);

			// Dismiss Start menu before right-click test
			if (startStatus.startOpen) {
				session.key(0x01, true); // Escape
				session.key(0x01, false);
				session.settle(16, 20);
				if (session.getStatus().startOpen) {
					session.click(ed.startClick.x, ed.startClick.y, 1);
				}
			}

			// Assertion 3c: Right-click desktop icon 0 -> context menu -> click Properties
			const beforePropsWindows = (session.getStatus().windows ?? []).length;
			session.click(ed.icon0Click.x, ed.icon0Click.y, 2);
			const rclickStatus = session.getStatus();
			const rclickImg = session.renderCopy();
			const rclickPath = path.join(OUT_DIR, `${ed.slug}-rclick-icon.png`);
			writePng(rclickPath, rclickImg);
			generatedFiles.push(rclickPath);

			const rclickOpen = Boolean(rclickStatus.contextMenuOpen);
			const popupRects = Array.isArray(rclickStatus.popupRects) ? rclickStatus.popupRects : [];
			let propsOpened = false;
			let propsWindowTitle = '';

			if (rclickOpen && popupRects.length > 0) {
				const menuRect = popupRects[popupRects.length - 1];
				const clickX = Math.max(0, Math.min(WIDTH - 1, menuRect.x + Math.floor(menuRect.width / 2)));
				// Find the actual bottom edge of the rendered context menu along clickX
				// (modern Win10/Win11 menus are taller than classic ContextMenuState::rect).
				let renderedBottom = menuRect.y + menuRect.height;
				const searchBottom = Math.min(HEIGHT - ed.taskbarHeight - 2, menuRect.y + 320);
				for (let y = menuRect.y; y < searchBottom; y++) {
					const idx = (y * WIDTH + clickX) * 4;
					const dr = Math.abs(rclickImg.rgba[idx] - desktopImg.rgba[idx]);
					const dg = Math.abs(rclickImg.rgba[idx + 1] - desktopImg.rgba[idx + 1]);
					const db = Math.abs(rclickImg.rgba[idx + 2] - desktopImg.rgba[idx + 2]);
					if (dr + dg + db > 24) {
						renderedBottom = y;
					}
				}
				const clickY = Math.max(menuRect.y + 8, renderedBottom - 16);
				session.click(clickX, clickY, 1);
				const afterPropsStatus = session.getStatus();
				const afterWins = Array.isArray(afterPropsStatus.windows) ? afterPropsStatus.windows : [];
				if (afterWins.length > beforePropsWindows) {
					const newest = afterWins[afterWins.length - 1];
					propsWindowTitle = `${newest.title ?? ''} (${newest.app ?? ''})`;
					const lower = `${newest.title ?? ''} ${newest.app ?? ''}`.toLowerCase();
					propsOpened =
						lower.includes('propert') ||
						lower.includes('personaliz') ||
						lower.includes('display') ||
						lower.includes('system') ||
						lower.includes('settings');
				}
			}

			const propsImg = session.renderCopy();
			const propsPath = path.join(OUT_DIR, `${ed.slug}-properties.png`);
			writePng(propsPath, propsImg);
			generatedFiles.push(propsPath);

			const propsCheck = {
				pass: rclickOpen && propsOpened,
				detail: `menuOpen=${rclickOpen} propsOpened=${propsOpened}${propsWindowTitle ? ` win="${propsWindowTitle}"` : ''}`,
			};

			// Assertion 3d: Right-click empty taskbar -> click Taskbar settings / Properties
			// Runs on a clean populated session so the screenshot and client-area check have no overlap.
			let tbMenuOpen = false;
			let tbSettingsOpened = false;
			let tbSettingsTitle = '';
			let tbSettingsImg = desktopImg;
			let tbClientCheck = { pass: false, detail: 'not opened' };
			let tbInteractive = false;
			let tbInteractDiffPct = 0;
			const tbRun = createPopulatedSession(ed, wpImg, decodedIcons, decodedParts);
			try {
				const tbSession = tbRun.session;
				const beforeTbWindows = (tbSession.getStatus().windows ?? []).length;
				const beforeTbImg = tbSession.renderCopy();
				tbSession.click(ed.emptyTaskbarClick.x, ed.emptyTaskbarClick.y, 2);
				const tbRclickStatus = tbSession.getStatus();
				const tbRclickImg = tbSession.renderCopy();
				tbMenuOpen = Boolean(tbRclickStatus.contextMenuOpen);
				const tbPopupRects = Array.isArray(tbRclickStatus.popupRects) ? tbRclickStatus.popupRects : [];
				let tbWin = null;

				if (tbMenuOpen && tbPopupRects.length > 0) {
					const menuRect = tbPopupRects[tbPopupRects.length - 1];
					const clickX = Math.max(0, Math.min(WIDTH - 1, menuRect.x + Math.floor(menuRect.width / 2)));
					let renderedBottom = menuRect.y + menuRect.height;
					const searchBottom = HEIGHT - ed.taskbarHeight - 1;
					for (let y = Math.max(0, menuRect.y); y < searchBottom; y++) {
						const idx = (y * WIDTH + clickX) * 4;
						const dr = Math.abs(tbRclickImg.rgba[idx] - beforeTbImg.rgba[idx]);
						const dg = Math.abs(tbRclickImg.rgba[idx + 1] - beforeTbImg.rgba[idx + 1]);
						const db = Math.abs(tbRclickImg.rgba[idx + 2] - beforeTbImg.rgba[idx + 2]);
						if (dr + dg + db > 24) {
							renderedBottom = y;
						}
					}
					const clickY = Math.max(menuRect.y + 8, renderedBottom - 16);
					tbSession.click(clickX, clickY, 1);
					const afterTbStatus = tbSession.getStatus();
					const afterTbWins = Array.isArray(afterTbStatus.windows) ? afterTbStatus.windows : [];
					if (afterTbWins.length > beforeTbWindows) {
						tbWin = afterTbWins[afterTbWins.length - 1];
						const winTitle = String(tbWin.title ?? '');
						const winApp = String(tbWin.app ?? '');
						tbSettingsTitle = `${winTitle} (${winApp})`;
						const lower = `${winTitle} ${winApp}`.toLowerCase();
						const isDisplay = lower.includes('display') || winApp === 'display_properties';
						tbSettingsOpened = lower.includes('taskbar') && !isDisplay;
					}
				}

				tbSettingsImg = tbSession.renderCopy();
				const tbSettingsPath = path.join(OUT_DIR, `${ed.slug}-taskbar-settings.png`);
				writePng(tbSettingsPath, tbSettingsImg);
				generatedFiles.push(tbSettingsPath);

				if (tbWin) {
					tbClientCheck = analyzeWindowClientArea(desktopImg, tbSettingsImg, tbWin);
					// Verify interactive settings window responds cleanly to clicking a control inside its client area
					const probePoints = [
						{ x: tbWin.x + Math.round(tbWin.width * 0.25), y: tbWin.y + Math.min(tbWin.height - 48, 120) },
						{ x: tbWin.x + Math.round(tbWin.width * 0.78), y: tbWin.y + Math.min(tbWin.height - 48, 130) },
						{ x: tbWin.x + Math.round(tbWin.width * 0.20), y: tbWin.y + Math.min(tbWin.height - 48, 95) },
						{ x: tbWin.x + Math.round(tbWin.width * 0.85), y: tbWin.y + Math.min(tbWin.height - 48, 175) },
					];
					const beforeWinCrop = cropImage(tbSettingsImg, tbWin.x, tbWin.y, tbWin.width, tbWin.height);
					for (const pt of probePoints) {
						tbSession.click(pt.x, pt.y, 1);
						const afterClickWins = tbSession.getStatus().windows ?? [];
						const stillOpen = afterClickWins.some((w) => w.id === tbWin.id);
						if (!stillOpen) {
							tbInteractive = false;
							break;
						}
						const afterClickImg = tbSession.renderCopy();
						const afterWinCrop = cropImage(afterClickImg, tbWin.x, tbWin.y, tbWin.width, tbWin.height);
						const delta = diffFramesPct(beforeWinCrop, afterWinCrop);
						if (delta > tbInteractDiffPct) {
							tbInteractDiffPct = delta;
						}
						if (delta >= 0.01) {
							tbInteractive = true;
							break;
						}
					}
				}
			} finally {
				tbRun.session.destroy();
			}

			const taskbarSettingsCheck = {
				pass: tbMenuOpen && tbSettingsOpened && tbClientCheck.pass && tbInteractive,
				detail: `menuOpen=${tbMenuOpen} opened=${tbSettingsOpened} interactive=${tbInteractive}(${tbInteractDiffPct.toFixed(2)}%) ${tbClientCheck.detail}${tbSettingsTitle ? ` win="${tbSettingsTitle}"` : ''}`,
			};

			// Assertion 3e: File Explorer (This PC) opens cleanly with non-blank client area and zero corruption
			let explorerOpened = false;
			let explorerTitle = '';
			let explorerImg = desktopImg;
			let explorerClientCheck = { pass: false, detail: 'not opened' };
			const expRun = createPopulatedSession(ed, wpImg, decodedIcons, decodedParts);
			try {
				const expSession = expRun.session;
				expSession.launch('explorer.exe');
				expSession.settle(16, 16);
				const expStatus = expSession.getStatus();
				const expWins = Array.isArray(expStatus.windows) ? expStatus.windows : [];
				explorerImg = expSession.renderCopy();
				const expPath = path.join(OUT_DIR, `${ed.slug}-explorer.png`);
				writePng(expPath, explorerImg);
				generatedFiles.push(expPath);

				if (expWins.length > 0) {
					const expWin = expWins[expWins.length - 1];
					const winTitle = String(expWin.title ?? '');
					const winApp = String(expWin.app ?? '');
					explorerTitle = `${winTitle} (${winApp})`;
					const lower = `${winTitle} ${winApp}`.toLowerCase();
					explorerOpened =
						lower.includes('explorer') ||
						lower.includes('this pc') ||
						lower.includes('computer') ||
						lower.includes('file');
					explorerClientCheck = analyzeWindowClientArea(desktopImg, explorerImg, expWin);
				}
			} finally {
				expRun.session.destroy();
			}

			const explorerCheck = {
				pass: explorerOpened && explorerClientCheck.pass,
				detail: `opened=${explorerOpened} ${explorerClientCheck.detail}${explorerTitle ? ` win="${explorerTitle}"` : ''}`,
			};

			// Capture Calculator (calc.exe) and Notepad (notepad.exe) on clean populated sessions for apps-collage.png
			let calcImg = desktopImg;
			const calcRun = createPopulatedSession(ed, wpImg, decodedIcons, decodedParts);
			try {
				calcRun.session.launch('calc.exe');
				calcRun.session.settle(16, 16);
				calcImg = calcRun.session.renderCopy();
				const calcPath = path.join(OUT_DIR, `${ed.slug}-calc.png`);
				writePng(calcPath, calcImg);
				generatedFiles.push(calcPath);
			} finally {
				calcRun.session.destroy();
			}

			let notepadImg = desktopImg;
			const notepadRun = createPopulatedSession(ed, wpImg, decodedIcons, decodedParts);
			try {
				notepadRun.session.launch('notepad.exe');
				notepadRun.session.settle(16, 16);
				notepadImg = notepadRun.session.renderCopy();
				const notepadPath = path.join(OUT_DIR, `${ed.slug}-notepad.png`);
				writePng(notepadPath, notepadImg);
				generatedFiles.push(notepadPath);
			} finally {
				notepadRun.session.destroy();
			}

			// Assertion 3g: Additional flagship apps (MSPaint, Task Manager, Command Prompt, Browser / Edge)
			// on clean populated sessions for apps2-collage.png with client-area health verification.
			const auditCleanApp = (cmd, fileSuffix, matchFn, analysisOpts = {}) => {
				let opened = false;
				let title = '';
				let img = desktopImg;
				let clientCheck = { pass: false, detail: 'not opened' };
				const appRun = createPopulatedSession(ed, wpImg, decodedIcons, decodedParts);
				try {
					const appSession = appRun.session;
					appSession.launch(cmd);
					appSession.settle(16, 16);
					const appStatus = appSession.getStatus();
					const appWins = Array.isArray(appStatus.windows) ? appStatus.windows : [];
					img = appSession.renderCopy();
					const outPath = path.join(OUT_DIR, `${ed.slug}-${fileSuffix}.png`);
					writePng(outPath, img);
					generatedFiles.push(outPath);

					if (appWins.length > 0) {
						const appWin = appWins[appWins.length - 1];
						const winTitle = String(appWin.title ?? '');
						const winApp = String(appWin.app ?? '');
						title = `${winTitle} (${winApp})`;
						opened = matchFn(winTitle.toLowerCase(), winApp.toLowerCase());
						clientCheck = analyzeWindowClientArea(desktopImg, img, appWin, analysisOpts);
					}
				} finally {
					appRun.session.destroy();
				}
				return {
					img,
					check: {
						pass: opened && clientCheck.pass,
						detail: `opened=${opened} ${clientCheck.detail}${title ? ` win="${title}"` : ''}`,
					},
				};
			};

			const mspaintRes = auditCleanApp(
				'mspaint.exe',
				'mspaint',
				(t, a) => a === 'paint' || a.includes('mspaint') || t.includes('paint')
			);
			const taskmgrRes = auditCleanApp(
				'taskmgr.exe',
				'taskmgr',
				(t, a) => a === 'taskmgr' || t.includes('task manager')
			);
			const cmdRes = auditCleanApp(
				'cmd.exe',
				'cmd',
				(t, a) => a === 'cmd' || t.includes('command prompt') || t.includes('cmd'),
				{ isDarkTerminal: true }
			);
			const browserRes = auditCleanApp(
				'iexplore.exe',
				'browser',
				(t, a) =>
					a === 'iexplore' ||
					a.includes('edge') ||
					a.includes('browser') ||
					t.includes('internet explorer') ||
					t.includes('edge') ||
					t.includes('browser')
			);

			// Assertion 3h: Additional inbox apps (Control Panel, Settings / Display, WordPad, Registry Editor)
			// on clean populated sessions for apps3-collage.png with client-area health verification.
			const controlRes = auditCleanApp(
				'control.exe',
				'control',
				(t, a) =>
					a.includes('control') ||
					a === 'settings' ||
					t.includes('control panel') ||
					t.includes('settings')
			);
			const deskRes = auditCleanApp(
				'desk.cpl',
				'desk',
				(t, a) =>
					a.includes('display') ||
					a.includes('desk') ||
					a === 'settings' ||
					a.includes('personaliz') ||
					t.includes('display') ||
					t.includes('settings') ||
					t.includes('personaliz')
			);
			const wordpadRes = auditCleanApp(
				'wordpad.exe',
				'wordpad',
				(t, a) => a.includes('wordpad') || t.includes('wordpad') || t.includes('document')
			);
			const regeditRes = auditCleanApp(
				'regedit.exe',
				'regedit',
				(t, a) => a.includes('regedit') || t.includes('registry editor') || t.includes('regedit')
			);

			// Assertion 3i: Additional flagship inbox apps (Minesweeper, Solitaire, Character Map, Volume Mixer)
			// on clean populated sessions for apps4-collage.png with client-area health verification.
			const winmineRes = auditCleanApp(
				'winmine.exe',
				'winmine',
				(t, a) =>
					a.includes('winmine') ||
					a.includes('minesweeper') ||
					t.includes('minesweeper') ||
					t.includes('winmine')
			);
			const solRes = auditCleanApp(
				'sol.exe',
				'sol',
				(t, a) => a === 'sol' || a.includes('solitaire') || t.includes('solitaire')
			);
			const charmapRes = auditCleanApp(
				'charmap.exe',
				'charmap',
				(t, a) => a.includes('charmap') || t.includes('character map') || t.includes('charmap')
			);
			const sndvolRes = auditCleanApp(
				'sndvol32.exe',
				'sndvol',
				(t, a) =>
					a.includes('sndvol') ||
					a.includes('volume') ||
					a.includes('sound') ||
					t.includes('volume') ||
					t.includes('sound') ||
					t.includes('mixer')
			);

			// Assertion 3j: Additional flagship system utilities (System Information, WinVer, Services, Disk Management)
			// on clean populated sessions for apps5-collage.png with client-area health verification.
			const msinfo32Res = auditCleanApp(
				'msinfo32.exe',
				'msinfo32',
				(t, a) =>
					a.includes('msinfo') ||
					a.includes('systeminfo') ||
					t.includes('system information') ||
					t.includes('msinfo')
			);
			const winverRes = auditCleanApp(
				'winver.exe',
				'winver',
				(t, a) => a.includes('winver') || t.includes('about windows') || t.includes('winver')
			);
			const servicesRes = auditCleanApp(
				'services.msc',
				'services',
				(t, a) => a.includes('services') || t.includes('services')
			);
			const diskmgmtRes = auditCleanApp(
				'diskmgmt.msc',
				'diskmgmt',
				(t, a) =>
					a.includes('diskmgmt') ||
					t.includes('disk management') ||
					t.includes('diskmgmt')
			);

			// Assertion 3f (Win11): Launching 2 Notepad windows groups cleanly without duplicating taskbar slots
			let taskbarGroupingCheck = null;
			if (ed.slug === 'win11') {
				const grpRun = createPopulatedSession(ed, wpImg, decodedIcons, decodedParts);
				const grpSession = grpRun.session;
				try {
					grpSession.launch('notepad.exe');
					grpSession.settle(12, 16);
					const oneWinImg = grpSession.renderCopy();

					grpSession.launch('notepad.exe');
					grpSession.settle(12, 16);
					const twoWinStatus = grpSession.getStatus();
					const twoWinImg = grpSession.renderCopy();

					const notepadCount = (twoWinStatus.windows ?? []).filter(
						(w) => String(w.app ?? '').toLowerCase() === 'notepad'
					).length;

					// 7 slots centered in 1024px occupy x=360..664; 8 duplicated slots would expand into x=338..356 and x=668..686.
					const tb1 = cropImage(oneWinImg, 0, HEIGHT - ed.taskbarHeight, WIDTH, ed.taskbarHeight);
					const tb2 = cropImage(twoWinImg, 0, HEIGHT - ed.taskbarHeight, WIDTH, ed.taskbarHeight);
					const left1 = cropImage(oneWinImg, 338, HEIGHT - 44, 18, 40);
					const left2 = cropImage(twoWinImg, 338, HEIGHT - 44, 18, 40);
					const right1 = cropImage(oneWinImg, 668, HEIGHT - 44, 18, 40);
					const right2 = cropImage(twoWinImg, 668, HEIGHT - 44, 18, 40);

					const tbDiffPct = diffFramesPct(tb1, tb2);
					const leftEdgeDiffPct = diffFramesPct(left1, left2);
					const rightEdgeDiffPct = diffFramesPct(right1, right2);
					const groupedCleanly =
						notepadCount === 2 &&
						leftEdgeDiffPct < 2.0 &&
						rightEdgeDiffPct < 2.0 &&
						tbDiffPct < 5.0;

					const grpZoomPath = path.join(OUT_DIR, 'win11-taskbar-grouping.png');
					writePng(grpZoomPath, scaleNearest(tb2, 2));
					generatedFiles.push(grpZoomPath);

					taskbarGroupingCheck = {
						pass: groupedCleanly,
						detail: `notepads=${notepadCount} tbDiff=${tbDiffPct.toFixed(1)}% leftEdge=${leftEdgeDiffPct.toFixed(1)}% rightEdge=${rightEdgeDiffPct.toFixed(1)}%`,
					};
				} finally {
					grpSession.destroy();
				}
			}

			const editionPass =
				fontAtlasesUploaded > 0 &&
				wallpaperUploaded &&
				startBtnCheck.pass &&
				startClickCheck.pass &&
				propsCheck.pass &&
				taskbarSettingsCheck.pass &&
				explorerCheck.pass &&
				mspaintRes.check.pass &&
				taskmgrRes.check.pass &&
				cmdRes.check.pass &&
				browserRes.check.pass &&
				controlRes.check.pass &&
				deskRes.check.pass &&
				wordpadRes.check.pass &&
				regeditRes.check.pass &&
				winmineRes.check.pass &&
				solRes.check.pass &&
				charmapRes.check.pass &&
				sndvolRes.check.pass &&
				msinfo32Res.check.pass &&
				winverRes.check.pass &&
				servicesRes.check.pass &&
				diskmgmtRes.check.pass &&
				(taskbarGroupingCheck ? taskbarGroupingCheck.pass : true);
			editionResults.push({
				slug: ed.slug,
				label: ed.label,
				fontAtlasesUploaded,
				wallpaperUploaded,
				iconsUploaded,
				partsUploaded,
				startBtnCheck,
				startClickCheck,
				propsCheck,
				taskbarSettingsCheck,
				explorerCheck,
				mspaintCheck: mspaintRes.check,
				taskmgrCheck: taskmgrRes.check,
				cmdCheck: cmdRes.check,
				browserCheck: browserRes.check,
				controlCheck: controlRes.check,
				deskCheck: deskRes.check,
				wordpadCheck: wordpadRes.check,
				regeditCheck: regeditRes.check,
				winmineCheck: winmineRes.check,
				solCheck: solRes.check,
				charmapCheck: charmapRes.check,
				sndvolCheck: sndvolRes.check,
				msinfo32Check: msinfo32Res.check,
				winverCheck: winverRes.check,
				servicesCheck: servicesRes.check,
				diskmgmtCheck: diskmgmtRes.check,
				taskbarGroupingCheck,
				pass: editionPass,
			});

			collageRows.push({
				label: ed.label,
				desktopImg,
				startImg,
				propsImg: propsOpened ? propsImg : rclickImg,
			});

			appsCollageRows.push({
				label: ed.label,
				explorerImg,
				tbSettingsImg,
				calcImg,
				notepadImg,
			});

			apps2CollageRows.push({
				label: ed.label,
				mspaintImg: mspaintRes.img,
				taskmgrImg: taskmgrRes.img,
				cmdImg: cmdRes.img,
				browserImg: browserRes.img,
			});

			apps3CollageRows.push({
				label: ed.label,
				controlImg: controlRes.img,
				deskImg: deskRes.img,
				wordpadImg: wordpadRes.img,
				regeditImg: regeditRes.img,
			});

			apps4CollageRows.push({
				label: ed.label,
				winmineImg: winmineRes.img,
				solImg: solRes.img,
				charmapImg: charmapRes.img,
				sndvolImg: sndvolRes.img,
			});

			apps5CollageRows.push({
				label: ed.label,
				msinfo32Img: msinfo32Res.img,
				winverImg: winverRes.img,
				servicesImg: servicesRes.img,
				diskmgmtImg: diskmgmtRes.img,
			});
		} finally {
			session.destroy();
		}
	}

	// Classic Editions Visual Audit (win31, win95, win98, win2k)
	const classicResults = [];
	const classicCollageRows = [];

	for (const ed of CLASSIC_EDITIONS) {
		const iconSpecs = iconSpecsForEdition(ed.editionId, ed.slug);
		const decodedIcons = [];
		for (const spec of iconSpecs) {
			for (const url of spec.urls) {
				const decoded = loadPublicPng(url, spec.maxW ?? 48, spec.maxH ?? 48);
				if (decoded) {
					decodedIcons.push({ iconId: spec.iconId, img: decoded });
					break;
				}
			}
		}

		const { session, fontAtlasesUploaded, iconsUploaded } = createPopulatedSession(
			ed,
			null,
			decodedIcons,
			[]
		);
		try {
			const desktopStatus = session.getStatus();
			const desktopImg = session.renderCopy();
			const desktopPath = path.join(OUT_DIR, `${ed.slug}-desktop.png`);
			writePng(desktopPath, desktopImg);
			generatedFiles.push(desktopPath);

			const desktopHealth = analyzeFullFrameHealth(desktopImg);

			// Column 2: Start menu (win95/win98/win2k) or Program Manager menu (win31)
			let startImg = desktopImg;
			let startProgmanCheck = { pass: false, detail: 'not tested' };
			if (ed.isProgman) {
				const initWins = Array.isArray(desktopStatus.windows) ? desktopStatus.windows : [];
				const progmanWin = initWins.find(
					(w) =>
						String(w.app ?? '').toLowerCase() === 'progman' ||
						String(w.title ?? '').toLowerCase().includes('program manager')
				);
				session.click(ed.progmanMenuClick.x, ed.progmanMenuClick.y, 1);
				const menuStatus = session.getStatus();
				startImg = session.renderCopy();
				const popups = Array.isArray(menuStatus.popupRects) ? menuStatus.popupRects : [];
				const diffPct = diffFramesPct(desktopImg, startImg);
				const menuHealth = analyzeFullFrameHealth(startImg);
				const pass = Boolean(progmanWin) && popups.length > 0 && diffPct >= 0.5 && menuHealth.pass;
				startProgmanCheck = {
					pass,
					detail: `progman=${Boolean(progmanWin)} popups=${popups.length} diff=${diffPct.toFixed(1)}% ${menuHealth.detail}`,
				};
			} else {
				session.click(ed.startClick.x, ed.startClick.y, 1);
				const startStatus = session.getStatus();
				startImg = session.renderCopy();
				const startMenuCheck = checkStartMenuContent(desktopImg, startImg, startStatus);
				const startHealth = analyzeFullFrameHealth(startImg);
				startProgmanCheck = {
					pass: startMenuCheck.pass && startHealth.pass,
					detail: `${startMenuCheck.detail} ${startHealth.detail}`,
				};
			}
			const startPath = path.join(OUT_DIR, `${ed.slug}-start.png`);
			writePng(startPath, startImg);
			generatedFiles.push(startPath);

			// Column 3: Explorer / WinFile on a clean populated session
			let explorerOpened = false;
			let explorerTitle = '';
			let explorerImg = desktopImg;
			let explorerClientCheck = { pass: false, detail: 'not opened' };
			let explorerHealth = { pass: false, detail: 'not rendered' };
			const expRun = createPopulatedSession(ed, null, decodedIcons, []);
			try {
				const expSession = expRun.session;
				expSession.launch(ed.explorerCmd);
				expSession.settle(16, 16);
				const expStatus = expSession.getStatus();
				const expWins = Array.isArray(expStatus.windows) ? expStatus.windows : [];
				explorerImg = expSession.renderCopy();
				const expPath = path.join(OUT_DIR, `${ed.slug}-explorer.png`);
				writePng(expPath, explorerImg);
				generatedFiles.push(expPath);
				explorerHealth = analyzeFullFrameHealth(explorerImg);

				if (expWins.length > 0) {
					const expWin = expWins[expWins.length - 1];
					const winTitle = String(expWin.title ?? '');
					const winApp = String(expWin.app ?? '');
					explorerTitle = `${winTitle} (${winApp})`;
					const lower = `${winTitle} ${winApp}`.toLowerCase();
					explorerOpened =
						lower.includes('explorer') ||
						lower.includes('computer') ||
						lower.includes('file manager') ||
						lower.includes('file');
					explorerClientCheck = analyzeWindowClientArea(desktopImg, explorerImg, expWin);
				}
			} finally {
				expRun.session.destroy();
			}

			const explorerCheck = {
				pass: explorerOpened && explorerClientCheck.pass && explorerHealth.pass,
				detail: `opened=${explorerOpened} ${explorerClientCheck.detail}${explorerTitle ? ` win="${explorerTitle}"` : ''}`,
			};

			const classicPass =
				fontAtlasesUploaded > 0 &&
				iconsUploaded > 0 &&
				desktopHealth.pass &&
				startProgmanCheck.pass &&
				explorerCheck.pass;

			classicResults.push({
				slug: ed.slug,
				label: ed.label,
				fontAtlasesUploaded,
				iconsUploaded,
				desktopHealth,
				startProgmanCheck,
				explorerCheck,
				pass: classicPass,
			});

			classicCollageRows.push({
				label: ed.label,
				desktopImg,
				startImg,
				explorerImg,
			});
		} finally {
			session.destroy();
		}
	}

	const collageImg = buildCollage(collageRows);
	const collagePath = path.join(OUT_DIR, 'collage.png');
	writePng(collagePath, collageImg);
	generatedFiles.push(collagePath);

	const appsCollageImg = buildAppsCollage(appsCollageRows);
	const appsCollagePath = path.join(OUT_DIR, 'apps-collage.png');
	writePng(appsCollagePath, appsCollageImg);
	generatedFiles.push(appsCollagePath);

	const apps2CollageImg = buildApps2Collage(apps2CollageRows);
	const apps2CollagePath = path.join(OUT_DIR, 'apps2-collage.png');
	writePng(apps2CollagePath, apps2CollageImg);
	generatedFiles.push(apps2CollagePath);

	const apps3CollageImg = buildApps3Collage(apps3CollageRows);
	const apps3CollagePath = path.join(OUT_DIR, 'apps3-collage.png');
	writePng(apps3CollagePath, apps3CollageImg);
	generatedFiles.push(apps3CollagePath);

	const apps4CollageImg = buildApps4Collage(apps4CollageRows);
	const apps4CollagePath = path.join(OUT_DIR, 'apps4-collage.png');
	writePng(apps4CollagePath, apps4CollageImg);
	generatedFiles.push(apps4CollagePath);

	const apps5CollageImg = buildApps5Collage(apps5CollageRows);
	const apps5CollagePath = path.join(OUT_DIR, 'apps5-collage.png');
	writePng(apps5CollagePath, apps5CollageImg);
	generatedFiles.push(apps5CollagePath);

	const classicCollageImg = buildClassicCollage(classicCollageRows);
	const classicCollagePath = path.join(OUT_DIR, 'classic-collage.png');
	writePng(classicCollagePath, classicCollageImg);
	generatedFiles.push(classicCollagePath);

	return {
		pass: editionResults.every((r) => r.pass) && classicResults.every((r) => r.pass),
		editionResults,
		classicResults,
		generatedFiles,
		collagePath,
		appsCollagePath,
		apps2CollagePath,
		apps3CollagePath,
		apps4CollagePath,
		apps5CollagePath,
		classicCollagePath,
	};
}

// ---------------------------------------------------------------------------
// Main Entry & Reporting
// ---------------------------------------------------------------------------

function padRight(str, len) {
	const s = String(str);
	return s.length >= len ? s : s + ' '.repeat(len - s.length);
}

function main() {
	console.log('=== vibeOS Live WASM Visual Audit ===');
	console.log(`WASM: ${WASM_PATH}`);
	console.log(`Out:  ${OUT_DIR}`);
	console.log('');

	// Gate 1
	const gate1 = runGate1MsstylesAbi();
	console.log(`[Gate 1] TS vs Rust MSSTYLES_PART_* ABI Parity: ${gate1.pass ? 'PASS' : 'FAIL'}`);
	console.log(
		`  ${padRight('ROLE', 22)} ${padRight('TS CONSTANT', 38)} ${padRight('RUST CONSTANT', 38)} STATUS`
	);
	for (const c of gate1.checks) {
		const tsCol = c.tsVal === null ? c.tsName : `${c.tsName}=${c.tsVal}`;
		const rsCol = c.rustVal === null ? c.rustName : `${c.rustName}=${c.rustVal}`;
		console.log(
			`  ${padRight(c.role, 22)} ${padRight(tsCol, 38)} ${padRight(rsCol, 38)} ${c.pass ? 'PASS' : 'FAIL'}`
		);
	}
	console.log('');

	// Gate 2
	const gate2 = runGate2IconQuality();
	console.log(
		`[Gate 2] Real Icon & Wallpaper Asset Quality Audit (${gate2.totalChecked} icons, ${gate2.wallpapersChecked} wallpapers checked, ${gate2.failures.length} failed): ${gate2.pass ? 'PASS' : 'FAIL'}`
	);
	for (const f of gate2.failures) {
		console.log(
			`  FAIL  ${padRight(f.file, 52)} ${f.width}x${f.height}  ${f.bytes}B  colors=${f.colors}  (${f.reason})`
		);
	}
	console.log('');

	// Gate 3
	const gate3 = runGate3LiveWasm(gate1.tsConsts);
	console.log(`[Gate 3] Live Browser-Pipeline vibe-core.wasm Audit: ${gate3.pass ? 'PASS' : 'FAIL'}`);
	console.log(
		`  ${padRight('EDITION', 9)} ${padRight('ASSETS', 21)} ${padRight('START BTN', 11)} ${padRight('START CLICK', 13)} ${padRight('RCLICK->PROPS', 15)} ${padRight('TB SETTINGS', 13)} ${padRight('EXPLORER', 10)} OVERALL`
	);
	for (const r of gate3.editionResults) {
		const assets = `f=${r.fontAtlasesUploaded} w=${r.wallpaperUploaded ? 1 : 0} i=${r.iconsUploaded} m=${r.partsUploaded}`;
		console.log(
			`  ${padRight(r.label, 9)} ${padRight(assets, 21)} ${padRight(r.startBtnCheck.pass ? 'PASS' : 'FAIL', 11)} ${padRight(r.startClickCheck.pass ? 'PASS' : 'FAIL', 13)} ${padRight(r.propsCheck.pass ? 'PASS' : 'FAIL', 15)} ${padRight(r.taskbarSettingsCheck.pass ? 'PASS' : 'FAIL', 13)} ${padRight(r.explorerCheck.pass ? 'PASS' : 'FAIL', 10)} ${r.pass ? 'PASS' : 'FAIL'}`
		);
		console.log(`           startBtn:        ${r.startBtnCheck.detail}`);
		console.log(`           startClick:      ${r.startClickCheck.detail}`);
		console.log(`           rclickProp:      ${r.propsCheck.detail}`);
		console.log(`           taskbarSettings: ${r.taskbarSettingsCheck.detail}`);
		console.log(`           explorer:        ${r.explorerCheck.detail}`);
		console.log(`           mspaint:         ${r.mspaintCheck.pass ? 'PASS' : 'FAIL'} (${r.mspaintCheck.detail})`);
		console.log(`           taskmgr:         ${r.taskmgrCheck.pass ? 'PASS' : 'FAIL'} (${r.taskmgrCheck.detail})`);
		console.log(`           cmd:             ${r.cmdCheck.pass ? 'PASS' : 'FAIL'} (${r.cmdCheck.detail})`);
		console.log(`           browser:         ${r.browserCheck.pass ? 'PASS' : 'FAIL'} (${r.browserCheck.detail})`);
		console.log(`           control:         ${r.controlCheck.pass ? 'PASS' : 'FAIL'} (${r.controlCheck.detail})`);
		console.log(`           desk:            ${r.deskCheck.pass ? 'PASS' : 'FAIL'} (${r.deskCheck.detail})`);
		console.log(`           wordpad:         ${r.wordpadCheck.pass ? 'PASS' : 'FAIL'} (${r.wordpadCheck.detail})`);
		console.log(`           regedit:         ${r.regeditCheck.pass ? 'PASS' : 'FAIL'} (${r.regeditCheck.detail})`);
		console.log(`           winmine:         ${r.winmineCheck.pass ? 'PASS' : 'FAIL'} (${r.winmineCheck.detail})`);
		console.log(`           sol:             ${r.solCheck.pass ? 'PASS' : 'FAIL'} (${r.solCheck.detail})`);
		console.log(`           charmap:         ${r.charmapCheck.pass ? 'PASS' : 'FAIL'} (${r.charmapCheck.detail})`);
		console.log(`           sndvol:          ${r.sndvolCheck.pass ? 'PASS' : 'FAIL'} (${r.sndvolCheck.detail})`);
		console.log(`           msinfo32:        ${r.msinfo32Check.pass ? 'PASS' : 'FAIL'} (${r.msinfo32Check.detail})`);
		console.log(`           winver:          ${r.winverCheck.pass ? 'PASS' : 'FAIL'} (${r.winverCheck.detail})`);
		console.log(`           services:        ${r.servicesCheck.pass ? 'PASS' : 'FAIL'} (${r.servicesCheck.detail})`);
		console.log(`           diskmgmt:        ${r.diskmgmtCheck.pass ? 'PASS' : 'FAIL'} (${r.diskmgmtCheck.detail})`);
		if (r.taskbarGroupingCheck) {
			console.log(`           taskbarGrouping: ${r.taskbarGroupingCheck.pass ? 'PASS' : 'FAIL'} (${r.taskbarGroupingCheck.detail})`);
		}
	}
	console.log('');
	console.log('  Classic Editions (win31, win95, win98, win2k):');
	console.log(
		`  ${padRight('EDITION', 9)} ${padRight('ASSETS', 14)} ${padRight('DESKTOP', 10)} ${padRight('START/PROGMAN', 15)} ${padRight('EXPLORER/WF', 13)} OVERALL`
	);
	for (const r of gate3.classicResults) {
		const assets = `f=${r.fontAtlasesUploaded} i=${r.iconsUploaded}`;
		console.log(
			`  ${padRight(r.label, 9)} ${padRight(assets, 14)} ${padRight(r.desktopHealth.pass ? 'PASS' : 'FAIL', 10)} ${padRight(r.startProgmanCheck.pass ? 'PASS' : 'FAIL', 15)} ${padRight(r.explorerCheck.pass ? 'PASS' : 'FAIL', 13)} ${r.pass ? 'PASS' : 'FAIL'}`
		);
		console.log(`           desktop:         ${r.desktopHealth.detail}`);
		console.log(`           start/progman:   ${r.startProgmanCheck.detail}`);
		console.log(`           explorer/wf:     ${r.explorerCheck.detail}`);
	}
	console.log('');

	console.log(`Generated ${gate3.generatedFiles.length} PNGs in ${OUT_DIR}`);
	console.log(`Collage:         ${gate3.collagePath}`);
	console.log(`Apps Collage:    ${gate3.appsCollagePath}`);
	console.log(`Apps2 Collage:   ${gate3.apps2CollagePath}`);
	console.log(`Apps3 Collage:   ${gate3.apps3CollagePath}`);
	console.log(`Apps4 Collage:   ${gate3.apps4CollagePath}`);
	console.log(`Apps5 Collage:   ${gate3.apps5CollagePath}`);
	console.log(`Classic Collage: ${gate3.classicCollagePath}`);
	console.log('');

	const overallPass = gate1.pass && gate2.pass && gate3.pass;
	console.log('=== SUMMARY ===');
	console.log(`  Gate 1 (MSSTYLES ABI):   ${gate1.pass ? 'PASS' : 'FAIL'}`);
	console.log(`  Gate 2 (Icon Quality):   ${gate2.pass ? 'PASS' : 'FAIL'}`);
	console.log(`  Gate 3 (Live WASM UI):   ${gate3.pass ? 'PASS' : 'FAIL'}`);
	console.log(`  OVERALL:                 ${overallPass ? 'PASS' : 'FAIL'}`);

	process.exit(overallPass ? 0 : 1);
}

main();
