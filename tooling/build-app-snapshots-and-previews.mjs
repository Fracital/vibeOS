#!/usr/bin/env node
// Headless Win32 HLE warm snapshot (.vsnap.br) and PNG preview catalog builder.
// Boots portable .vapp.br apps in Node.js until their first painted window or
// idle message loop, renders a real PNG screenshot (compositing real GDI RGBA
// surfaces + classic Win2k chrome/controls), writes .vsnap.br memory/heap/UI
// snapshots, and builds app-previews.json.br.

import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { registerHooks } from 'node:module';
import { brotliCompressSync, brotliDecompressSync, constants as zlibConst, deflateSync, inflateSync } from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const repoRoot = resolve(import.meta.dirname, '..');
const { NtKernel } = await import(join(repoRoot, 'src/nt/ntoskrnl.ts'));
const { ensureCatalogBinary } = await import(join(repoRoot, 'src/nt/prefixManager.ts'));
const { installPortableAppPackage } = await import(join(repoRoot, 'src/nt/appPackageManager.ts'));
const { X86HleKernel } = await import(join(repoRoot, 'src/nt/x86hle/runner.ts'));
const { HLE_OVERRIDE_DLLS } = await import(join(repoRoot, 'src/nt/x86hle/peLoader.ts'));
const { selectPrimaryWin32Window } = await import(join(repoRoot, 'src/nt/x86hle/win32Hle.ts'));
const {
	APP_PREVIEW_BASE_URL,
	APP_SNAPSHOT_BASE_URL,
	captureAppSnapshot,
} = await import(join(repoRoot, 'src/nt/x86hle/appSnapshot.ts'));

const FLAGSHIP_APPS = [
	'calc',
	'notepad',
	'winmine',
	'sol',
	'freecell',
	'spider',
	'mshearts',
	'charmap',
	'winver',
	'regedit',
	'taskmgr',
	'mspaint',
	'wordpad',
	'sndvol32',
	'sndrec32',
	'mplay32',
	'pinball',
	'skifree',
	'notepadpp',
	'winamp',
	'everything',
	'winrar',
	'foxit',
	'cavestory',
	'hover',
	'nethack',
	'xaos',
	'milkytracker',
	'blender',
	'audacity',
	'vlc',
	'gimp',
	'inkscape',
	'idafree',
	'superpi',
	'fasm',
	'winzip',
	'dev-cpp',
	'atomicftp',
	'atomicweb',
	'jasspa',
	'pce',
	'plus',
	'explorer',
];

const COMPANION_BASE_URL = 'https://pages.eli.gift/vibedos/catalogs/companions/';
const COMPANION_DLLS = ['mfc42u.dll', 'getuname.dll', 'cards.dll'];
const companionCache = new Map();

async function loadCompanionDlls(outDir) {
	const compDir = join(outDir, 'companions');
	mkdirSync(compDir, { recursive: true });
	for (const dll of COMPANION_DLLS) {
		if (companionCache.has(dll)) continue;
		const localPath = join(compDir, dll);
		if (existsSync(localPath)) {
			companionCache.set(dll, new Uint8Array(readFileSync(localPath)));
			continue;
		}
		try {
			const res = await fetch(`${COMPANION_BASE_URL}${encodeURIComponent(dll)}.br`);
			if (res.ok) {
				const br = new Uint8Array(await res.arrayBuffer());
				const raw = new Uint8Array(brotliDecompressSync(br));
				writeFileSync(localPath, raw);
				companionCache.set(dll, raw);
			}
		} catch {
			// Companion optional
		}
	}
}

const OS_PREFERENCE = [
	'win2k',
	'winxp',
	'win98',
	'winme',
	'winnt4',
	'win95',
	'win7',
	'win81',
	'win10',
	'winnt351',
	'winnt31',
	'win31',
];

const WRAPPER_ENTRYPOINTS = new Set([
	'write.exe',
	'dw15.exe',
	'logagent.exe',
	'migrate.exe',
	'wmlaunch.exe',
	'infinst.exe',
]);

function selectBestX86Version(versions) {
	const cands = (versions || []).filter(
		(v) =>
			(v.arch === 'x86' || v.arch === 'pe32') &&
			!/\.(dll|cpl)$/i.test(v.entrypoint || ''),
	);
	if (cands.length === 0) return null;
	cands.sort((a, b) => {
		const aBase = (a.entrypoint || '').split(/[\\/]/).pop().toLowerCase();
		const bBase = (b.entrypoint || '').split(/[\\/]/).pop().toLowerCase();
		const aWrap = WRAPPER_ENTRYPOINTS.has(aBase) ? 1 : 0;
		const bWrap = WRAPPER_ENTRYPOINTS.has(bBase) ? 1 : 0;
		if (aWrap !== bWrap) return aWrap - bWrap;
		const ia = OS_PREFERENCE.indexOf(a.osId);
		const ib = OS_PREFERENCE.indexOf(b.osId);
		return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
	});
	return cands[0];
}

const enc = new TextEncoder();
const dec = new TextDecoder();

// Crisp 5x7 ASCII bitmap font for PNG chrome/control text rendering.
const FONT_5X7 = {
	' ': [0, 0, 0, 0, 0, 0, 0],
	'!': [4, 4, 4, 4, 4, 0, 4],
	'"': [10, 10, 0, 0, 0, 0, 0],
	'#': [10, 31, 10, 10, 31, 10, 0],
	'$': [4, 15, 20, 14, 5, 30, 4],
	'%': [24, 25, 2, 4, 8, 19, 3],
	'&': [12, 18, 20, 8, 21, 18, 13],
	"'": [4, 4, 0, 0, 0, 0, 0],
	'(': [2, 4, 8, 8, 8, 4, 2],
	')': [8, 4, 2, 2, 2, 4, 8],
	'*': [0, 4, 21, 14, 21, 4, 0],
	'+': [0, 4, 4, 31, 4, 4, 0],
	',': [0, 0, 0, 0, 0, 4, 8],
	'-': [0, 0, 0, 31, 0, 0, 0],
	'.': [0, 0, 0, 0, 0, 4, 0],
	'/': [1, 2, 4, 8, 16, 0, 0],
	'0': [14, 17, 19, 21, 25, 17, 14],
	'1': [4, 12, 4, 4, 4, 4, 14],
	'2': [14, 17, 1, 6, 8, 16, 31],
	'3': [31, 1, 2, 14, 1, 17, 14],
	'4': [2, 6, 10, 18, 31, 2, 2],
	'5': [31, 16, 30, 1, 1, 17, 14],
	'6': [6, 8, 16, 30, 17, 17, 14],
	'7': [31, 1, 2, 4, 8, 8, 8],
	'8': [14, 17, 17, 14, 17, 17, 14],
	'9': [14, 17, 17, 15, 1, 2, 12],
	':': [0, 4, 0, 0, 0, 4, 0],
	';': [0, 4, 0, 0, 0, 4, 8],
	'<': [2, 4, 8, 16, 8, 4, 2],
	'=': [0, 0, 31, 0, 31, 0, 0],
	'>': [8, 4, 2, 1, 2, 4, 8],
	'?': [14, 17, 1, 6, 4, 0, 4],
	'@': [14, 17, 23, 21, 23, 16, 14],
	'A': [14, 17, 17, 31, 17, 17, 17],
	'B': [30, 17, 17, 30, 17, 17, 30],
	'C': [14, 17, 16, 16, 16, 17, 14],
	'D': [28, 18, 17, 17, 17, 18, 28],
	'E': [31, 16, 16, 30, 16, 16, 31],
	'F': [31, 16, 16, 30, 16, 16, 16],
	'G': [14, 17, 16, 23, 17, 17, 15],
	'H': [17, 17, 17, 31, 17, 17, 17],
	'I': [14, 4, 4, 4, 4, 4, 14],
	'J': [7, 2, 2, 2, 2, 18, 12],
	'K': [17, 18, 20, 24, 20, 18, 17],
	'L': [16, 16, 16, 16, 16, 16, 31],
	'M': [17, 27, 21, 21, 17, 17, 17],
	'N': [17, 17, 25, 21, 19, 17, 17],
	'O': [14, 17, 17, 17, 17, 17, 14],
	'P': [30, 17, 17, 30, 16, 16, 16],
	'Q': [14, 17, 17, 17, 21, 18, 13],
	'R': [30, 17, 17, 30, 20, 18, 17],
	'S': [15, 16, 16, 14, 1, 1, 30],
	'T': [31, 4, 4, 4, 4, 4, 4],
	'U': [17, 17, 17, 17, 17, 17, 14],
	'V': [17, 17, 17, 17, 17, 10, 4],
	'W': [17, 17, 17, 21, 21, 27, 17],
	'X': [17, 17, 10, 4, 10, 17, 17],
	'Y': [17, 17, 10, 4, 4, 4, 4],
	'Z': [31, 1, 2, 4, 8, 16, 31],
	'[': [14, 8, 8, 8, 8, 8, 14],
	'\\': [16, 8, 4, 2, 1, 0, 0],
	']': [14, 2, 2, 2, 2, 2, 14],
	'_': [0, 0, 0, 0, 0, 0, 31],
	'|': [4, 4, 4, 4, 4, 4, 4],
	'a': [0, 0, 14, 1, 15, 17, 15],
	'b': [16, 16, 22, 25, 17, 17, 30],
	'c': [0, 0, 14, 16, 16, 17, 14],
	'd': [1, 1, 13, 19, 17, 17, 15],
	'e': [0, 0, 14, 17, 31, 16, 14],
	'f': [6, 9, 8, 28, 8, 8, 8],
	'g': [0, 0, 15, 17, 15, 1, 14],
	'h': [16, 16, 22, 25, 17, 17, 17],
	'i': [4, 0, 12, 4, 4, 4, 14],
	'j': [2, 0, 6, 2, 2, 18, 12],
	'k': [16, 16, 18, 20, 24, 20, 18],
	'l': [12, 4, 4, 4, 4, 4, 14],
	'm': [0, 0, 26, 21, 21, 17, 17],
	'n': [0, 0, 22, 25, 17, 17, 17],
	'o': [0, 0, 14, 17, 17, 17, 14],
	'p': [0, 0, 30, 17, 30, 16, 16],
	'q': [0, 0, 13, 19, 15, 1, 1],
	'r': [0, 0, 22, 25, 16, 16, 16],
	's': [0, 0, 14, 16, 14, 1, 30],
	't': [8, 8, 28, 8, 8, 9, 6],
	'u': [0, 0, 17, 17, 17, 19, 13],
	'v': [0, 0, 17, 17, 17, 10, 4],
	'w': [0, 0, 17, 17, 21, 21, 10],
	'x': [0, 0, 17, 10, 4, 10, 17],
	'y': [0, 0, 17, 17, 15, 1, 14],
	'z': [0, 0, 31, 2, 4, 8, 31],
};

// Pure-JS PNG encoder & decoder using Node zlib + CRC32.
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
	let c = n;
	for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	CRC_TABLE[n] = c >>> 0;
}
function crc32(buf) {
	let c = 0xffffffff;
	for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
	const out = new Uint8Array(12 + data.length);
	const dv = new DataView(out.buffer);
	dv.setUint32(0, data.length, false);
	for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
	out.set(data, 8);
	const crcInput = out.subarray(4, 8 + data.length);
	dv.setUint32(8 + data.length, crc32(crcInput), false);
	return out;
}
function encodePngRgba(width, height, rgba) {
	const stride = width * 4;
	const raw = new Uint8Array((stride + 1) * height);
	for (let y = 0; y < height; y++) {
		raw[y * (stride + 1)] = 0;
		raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
	}
	const ihdr = new Uint8Array(13);
	const dv = new DataView(ihdr.buffer);
	dv.setUint32(0, width, false);
	dv.setUint32(4, height, false);
	ihdr[8] = 8;
	ihdr[9] = 6;
	const idat = deflateSync(raw, { level: 6 });
	const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
	const chunks = [sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', new Uint8Array(0))];
	const total = chunks.reduce((s, c) => s + c.length, 0);
	const out = new Uint8Array(total);
	let off = 0;
	for (const c of chunks) {
		out.set(c, off);
		off += c.length;
	}
	return out;
}
function decodePngRgba(pngBytes) {
	const dv = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
	let pos = 8;
	let width = 0;
	let height = 0;
	const idatParts = [];
	while (pos + 8 <= pngBytes.byteLength) {
		const len = dv.getUint32(pos, false);
		const type = String.fromCharCode(pngBytes[pos + 4], pngBytes[pos + 5], pngBytes[pos + 6], pngBytes[pos + 7]);
		const data = pngBytes.subarray(pos + 8, pos + 8 + len);
		if (type === 'IHDR') {
			width = dv.getUint32(pos + 8, false);
			height = dv.getUint32(pos + 12, false);
		} else if (type === 'IDAT') {
			idatParts.push(data);
		} else if (type === 'IEND') {
			break;
		}
		pos += 12 + len;
	}
	const totalIdat = idatParts.reduce((s, p) => s + p.byteLength, 0);
	const combined = new Uint8Array(totalIdat);
	let off = 0;
	for (const p of idatParts) {
		combined.set(p, off);
		off += p.byteLength;
	}
	const raw = new Uint8Array(inflateSync(combined));
	const stride = width * 4;
	const rgba = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++) {
		rgba.set(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), y * stride);
	}
	return { width, height, rgba };
}

class RgbaCanvas {
	constructor(width, height) {
		this.width = Math.max(1, Math.min(2048, Math.round(width)));
		this.height = Math.max(1, Math.min(2048, Math.round(height)));
		this.data = new Uint8Array(this.width * this.height * 4);
	}
	fillRect(x, y, w, h, r, g, b, a = 255) {
		const x0 = Math.max(0, Math.round(x));
		const y0 = Math.max(0, Math.round(y));
		const x1 = Math.min(this.width, Math.round(x + w));
		const y1 = Math.min(this.height, Math.round(y + h));
		for (let py = y0; py < y1; py++) {
			let idx = (py * this.width + x0) * 4;
			for (let px = x0; px < x1; px++) {
				this.data[idx++] = r;
				this.data[idx++] = g;
				this.data[idx++] = b;
				this.data[idx++] = a;
			}
		}
	}
	strokeBevel(x, y, w, h, sunken = false) {
		const tl = sunken ? [128, 128, 128] : [255, 255, 255];
		const br = sunken ? [255, 255, 255] : [64, 64, 64];
		this.fillRect(x, y, w, 1, tl[0], tl[1], tl[2]);
		this.fillRect(x, y, 1, h, tl[0], tl[1], tl[2]);
		this.fillRect(x, y + h - 1, w, 1, br[0], br[1], br[2]);
		this.fillRect(x + w - 1, y, 1, h, br[0], br[1], br[2]);
	}
	drawText(text, x, y, r, g, b, maxW = 9999) {
		const clean = String(text ?? '').replace(/&/g, '').replace(/\r?\n/g, ' ');
		let cx = Math.round(x);
		const cy = Math.round(y);
		for (let i = 0; i < clean.length; i++) {
			if (cx + 6 > x + maxW) break;
			const ch = clean[i];
			const glyph = FONT_5X7[ch] ?? FONT_5X7[ch.toUpperCase()] ?? FONT_5X7[' '];
			for (let row = 0; row < 7; row++) {
				const bits = glyph[row] ?? 0;
				const py = cy + row;
				if (py < 0 || py >= this.height) continue;
				for (let col = 0; col < 5; col++) {
					if ((bits >> (4 - col)) & 1) {
						const px = cx + col;
						if (px >= 0 && px < this.width) {
							const idx = (py * this.width + px) * 4;
							this.data[idx] = r;
							this.data[idx + 1] = g;
							this.data[idx + 2] = b;
							this.data[idx + 3] = 255;
						}
					}
				}
			}
			cx += 6;
		}
	}
	blitRgba(src, srcW, srcH, dstX, dstY, maxW, maxH) {
		const w = Math.min(srcW, maxW, this.width - dstX);
		const h = Math.min(srcH, maxH, this.height - dstY);
		for (let y = 0; y < h; y++) {
			const dy = dstY + y;
			if (dy < 0 || dy >= this.height) continue;
			for (let x = 0; x < w; x++) {
				const dx = dstX + x;
				if (dx < 0 || dx >= this.width) continue;
				const si = (y * srcW + x) * 4;
				const a = src[si + 3];
				if (a === 0) continue;
				const di = (dy * this.width + dx) * 4;
				if (a === 255) {
					this.data[di] = src[si];
					this.data[di + 1] = src[si + 1];
					this.data[di + 2] = src[si + 2];
					this.data[di + 3] = 255;
				} else {
					const inv = 255 - a;
					this.data[di] = (src[si] * a + this.data[di] * inv) >> 8;
					this.data[di + 1] = (src[si + 1] * a + this.data[di + 1] * inv) >> 8;
					this.data[di + 2] = (src[si + 2] * a + this.data[di + 2] * inv) >> 8;
					this.data[di + 3] = 255;
				}
			}
		}
	}
	blitRgbaScaled(src, srcW, srcH, dstX, dstY, dstW, dstH) {
		const x0 = Math.max(0, Math.round(dstX));
		const y0 = Math.max(0, Math.round(dstY));
		const w = Math.max(1, Math.round(dstW));
		const h = Math.max(1, Math.round(dstH));
		for (let y = 0; y < h; y++) {
			const dy = y0 + y;
			if (dy < 0 || dy >= this.height) continue;
			const sy = Math.min(srcH - 1, Math.floor((y * srcH) / h));
			for (let x = 0; x < w; x++) {
				const dx = x0 + x;
				if (dx < 0 || dx >= this.width) continue;
				const sx = Math.min(srcW - 1, Math.floor((x * srcW) / w));
				const si = (sy * srcW + sx) * 4;
				const a = src[si + 3];
				if (a === 0) continue;
				const di = (dy * this.width + dx) * 4;
				this.data[di] = src[si];
				this.data[di + 1] = src[si + 1];
				this.data[di + 2] = src[si + 2];
				this.data[di + 3] = 255;
			}
		}
	}
}

function getSurfaceRgba(surface) {
	if (!surface || surface.width <= 0 || surface.height <= 0) return null;
	const buf = surface.rgba ?? surface.pixels;
	if (!buf || buf.byteLength < surface.width * surface.height * 4) return null;
	return buf;
}

function surfaceHasVisiblePixels(surface) {
	const p = getSurfaceRgba(surface);
	if (!p) return false;
	const totalPixels = surface.width * surface.height;
	const step = Math.max(1, Math.floor(totalPixels / 2048)) * 4;
	const r0 = p[0], g0 = p[1], b0 = p[2];
	let nonUniform = 0;
	for (let i = 0; i < p.length; i += step) {
		if (p[i + 3] > 0 && (Math.abs(p[i] - r0) > 2 || Math.abs(p[i + 1] - g0) > 2 || Math.abs(p[i + 2] - b0) > 2)) {
			nonUniform++;
			if (nonUniform > 8) return true;
		}
	}
	return false;
}

function collectWindowMetadata(primary) {
	const menuItems = primary?.menu?.items ?? [];
	const hasMenu = menuItems.length > 0;
	let hasStatusBar = false;
	let controlsCount = 0;
	const walk = (node) => {
		if (!node?.children) return;
		for (const c of node.children) {
			if (c.visible) controlsCount++;
			const cls = (c.className || '').toLowerCase();
			if (cls.includes('status')) hasStatusBar = true;
			walk(c);
		}
	};
	walk(primary);
	return { hasMenu, hasStatusBar, controlsCount };
}

function renderChildControl(canvas, winMap, child, originX, originY, scaleX, scaleY, clipRight, clipBottom) {
	if (!child.visible) return;
	const cx = Math.round(originX + child.rect.left * scaleX);
	const cy = Math.round(originY + child.rect.top * scaleY);
	const cw = Math.max(6, Math.round((child.rect.right - child.rect.left) * scaleX));
	const ch = Math.max(6, Math.round((child.rect.bottom - child.rect.top) * scaleY));
	if (cx >= clipRight || cy >= clipBottom || cx + cw <= originX || cy + ch <= originY) return;

	// First check if this child window has its own real GDI surface!
	// For standard Win32 BUTTON controls with text (like Calculator), prefer control
	// rendering unless BS_BITMAP (0x80) or BS_ICON (0x40) is set so button captions are never hidden.
	const cls = (child.className || '').toLowerCase();
	const isTextButton = cls.includes('button') && Boolean(child.text) && (((child.style ?? 0) & 0xc0) === 0);
	const childWin = winMap.get(child.hwnd);
	if (!isTextButton && childWin && surfaceHasVisiblePixels(childWin.surface)) {
		const rgba = getSurfaceRgba(childWin.surface);
		if (scaleX === 1 && scaleY === 1) {
			canvas.blitRgba(rgba, childWin.surface.width, childWin.surface.height, cx, cy, Math.min(cw, clipRight - cx), Math.min(ch, clipBottom - cy));
		} else {
			canvas.blitRgbaScaled(rgba, childWin.surface.width, childWin.surface.height, cx, cy, Math.min(cw, clipRight - cx), Math.min(ch, clipBottom - cy));
		}
	} else {
		if (cls.includes('toolbar')) {
			canvas.fillRect(cx, cy, cw, ch, 212, 208, 200);
			canvas.fillRect(cx, cy + ch - 1, cw, 1, 128, 128, 128);
			const btns = child.toolbarButtons ?? [];
			let bx = cx + 4;
			for (const btn of btns) {
				if (bx + 18 > cx + cw) break;
				if (btn.style & 0x01) {
					canvas.fillRect(bx + 2, cy + 3, 1, Math.max(4, ch - 6), 128, 128, 128);
					canvas.fillRect(bx + 3, cy + 3, 1, Math.max(4, ch - 6), 255, 255, 255);
					bx += 7;
				} else {
					const bw = btn.text ? Math.max(22, btn.text.length * 6 + 8) : 22;
					const bh = Math.max(14, Math.min(ch - 4, 20));
					canvas.fillRect(bx, cy + 2, bw, bh, 212, 208, 200);
					canvas.strokeBevel(bx, cy + 2, bw, bh, false);
					if (btn.text) {
						canvas.drawText(btn.text, bx + 4, cy + Math.floor((bh - 7) / 2) + 2, 0, 0, 0, bw - 6);
					} else {
						canvas.fillRect(bx + 5, cy + 6, Math.min(10, bw - 10), Math.min(10, bh - 8), 58, 110, 165);
					}
					bx += bw + 2;
				}
			}
		} else if (cls.includes('status')) {
			canvas.fillRect(cx, cy, cw, ch, 212, 208, 200);
			canvas.fillRect(cx, cy, cw, 1, 160, 160, 160);
			const parts = child.statusParts && child.statusParts.length > 0 ? child.statusParts : [child.text || 'Ready'];
			const partW = Math.max(30, Math.floor((cw - 4) / parts.length));
			for (let i = 0; i < parts.length; i++) {
				const px = cx + 2 + i * partW;
				const pw = i === parts.length - 1 ? Math.max(10, cx + cw - 2 - px) : partW - 2;
				canvas.strokeBevel(px, cy + 2, pw, Math.max(10, ch - 4), true);
				canvas.drawText(parts[i], px + 4, cy + Math.max(3, Math.floor((ch - 7) / 2)), 0, 0, 0, pw - 8);
			}
		} else if (cls.includes('systabcontrol')) {
			canvas.fillRect(cx, cy, cw, ch, 212, 208, 200);
			const tabItems = child.tabs?.items ?? [];
			const activeIdx = child.tabs?.selectedIndex ?? 0;
			let tx = cx + 2;
			for (let i = 0; i < tabItems.length; i++) {
				const rawTab = tabItems[i];
				const lbl = (typeof rawTab === 'string' ? rawTab : rawTab?.text) || `Tab ${i + 1}`;
				const tw = Math.max(36, lbl.length * 6 + 12);
				if (tx + tw > cx + cw) break;
				const isAct = i === activeIdx;
				canvas.fillRect(tx, cy + (isAct ? 0 : 2), tw, isAct ? 19 : 17, isAct ? 228 : 204, isAct ? 224 : 200, isAct ? 216 : 192);
				canvas.strokeBevel(tx, cy + (isAct ? 0 : 2), tw, isAct ? 19 : 17, false);
				canvas.drawText(lbl, tx + 6, cy + (isAct ? 6 : 7), 0, 0, 0, tw - 8);
				tx += tw + 1;
			}
			if (ch > 22) {
				canvas.strokeBevel(cx, cy + 19, cw, ch - 19, false);
			}
		} else if (cls.includes('listview') || cls.includes('listbox')) {
			canvas.fillRect(cx, cy, cw, ch, 255, 255, 255);
			canvas.strokeBevel(cx, cy, cw, ch, true);
			let rowY = cy + 3;
			const cols = child.listView?.columns ?? [];
			const colWidths = [];
			if (cols.length > 0 && ch > 22) {
				canvas.fillRect(cx + 2, cy + 2, cw - 4, 16, 212, 208, 200);
				let colX = cx + 2;
				for (const col of cols) {
					const colW = Math.max(32, Math.round((col.width || 80) * scaleX));
					if (colX >= cx + cw - 4) break;
					const clampedW = Math.min(colW, cx + cw - 2 - colX);
					colWidths.push({ x: colX, w: clampedW });
					canvas.strokeBevel(colX, cy + 2, clampedW, 16, false);
					canvas.drawText(col.text || '', colX + 4, cy + 6, 0, 0, 0, clampedW - 6);
					colX += clampedW;
				}
				rowY = cy + 20;
			}
			const lvRows = child.listView?.rows ?? [];
			if (lvRows.length > 0) {
				for (let ri = 0; ri < lvRows.length; ri++) {
					if (rowY + 12 > cy + ch - 2) break;
					const cells = lvRows[ri] || [];
					if (colWidths.length > 0) {
						for (let ci = 0; ci < colWidths.length && ci < cells.length; ci++) {
							canvas.drawText(cells[ci] || '', colWidths[ci].x + 4, rowY, 0, 0, 0, colWidths[ci].w - 6);
						}
					} else {
						canvas.drawText(cells.join('  '), cx + 5, rowY, 0, 0, 0, cw - 10);
					}
					rowY += 13;
				}
			} else {
				const listItems = child.listItems || [];
				for (const itemText of listItems) {
					if (rowY + 12 > cy + ch - 2) break;
					canvas.drawText(itemText || '', cx + 5, rowY, 0, 0, 0, cw - 10);
					rowY += 13;
				}
			}
		} else if (cls.includes('treeview')) {
			canvas.fillRect(cx, cy, cw, ch, 255, 255, 255);
			canvas.strokeBevel(cx, cy, cw, ch, true);
			const nodes = child.treeView?.nodes ?? [];
			const parentMap = new Map();
			for (const n of nodes) parentMap.set(n.hItem, n.parentHItem);
			const depthOf = (hItem) => {
				let d = 0;
				let cur = parentMap.get(hItem);
				while (cur && d < 8) { d++; cur = parentMap.get(cur); }
				return d;
			};
			let rowY = cy + 4;
			for (const n of nodes) {
				if (rowY + 12 > cy + ch - 2) break;
				const indent = depthOf(n.hItem) * 12;
				canvas.fillRect(cx + 5 + indent, rowY + 1, 7, 7, 232, 196, 76);
				canvas.drawText(n.text || '', cx + 15 + indent, rowY, 0, 0, 0, cw - 18 - indent);
				rowY += 13;
			}
		} else if (cls.includes('edit') || cls.includes('richedit') || cls.includes('scintilla')) {
			canvas.fillRect(cx, cy, cw, ch, 255, 255, 255);
			canvas.strokeBevel(cx, cy, cw, ch, true);
			if (child.text) {
				const lines = String(child.text).split(/\r?\n/);
				let ly = cy + 4;
				for (const line of lines) {
					if (ly + 9 > cy + ch - 2) break;
					canvas.drawText(line, cx + 4, ly, 0, 0, 0, cw - 8);
					ly += 11;
				}
			}
		} else if (cls.includes('combobox')) {
			canvas.fillRect(cx, cy, cw, Math.min(ch, 20), 255, 255, 255);
			canvas.strokeBevel(cx, cy, cw, Math.min(ch, 20), true);
			const btnW = Math.min(16, Math.max(10, cw - 4));
			canvas.fillRect(cx + cw - btnW - 1, cy + 1, btnW, Math.min(ch, 20) - 2, 212, 208, 200);
			canvas.strokeBevel(cx + cw - btnW - 1, cy + 1, btnW, Math.min(ch, 20) - 2, false);
			canvas.drawText('v', cx + cw - btnW + 4, cy + 6, 0, 0, 0, btnW);
			if (child.text) canvas.drawText(child.text, cx + 4, cy + 6, 0, 0, 0, cw - btnW - 8);
		} else if (cls.includes('button')) {
			const btnType = (child.style ?? 0) & 0x0f;
			if (btnType === 0x07) {
				// BS_GROUPBOX
				canvas.strokeBevel(cx, cy + 5, cw, Math.max(6, ch - 5), true);
				if (child.text) {
					const lblW = Math.min(cw - 12, child.text.length * 6 + 6);
					canvas.fillRect(cx + 8, cy, lblW, 10, 212, 208, 200);
					canvas.drawText(child.text, cx + 10, cy + 1, 0, 0, 0, lblW - 2);
				}
			} else if (btnType === 0x02 || btnType === 0x03 || btnType === 0x04 || btnType === 0x09) {
				// Checkbox / Radio
				canvas.fillRect(cx + 2, cy + Math.max(1, Math.floor((ch - 10) / 2)), 10, 10, 255, 255, 255);
				canvas.strokeBevel(cx + 2, cy + Math.max(1, Math.floor((ch - 10) / 2)), 10, 10, true);
				if (child.text) canvas.drawText(child.text, cx + 16, cy + Math.max(2, Math.floor((ch - 7) / 2)), 0, 0, 0, cw - 18);
			} else {
				canvas.fillRect(cx, cy, cw, ch, 212, 208, 200);
				canvas.strokeBevel(cx, cy, cw, ch, false);
				if (child.text) {
					const txtW = Math.min(cw - 6, child.text.replace(/&/g, '').length * 6);
					const tx = cx + Math.max(3, Math.floor((cw - txtW) / 2));
					canvas.drawText(child.text, tx, cy + Math.max(2, Math.floor((ch - 7) / 2)), 0, 0, 0, cw - 6);
				}
			}
		} else if (cls.includes('progress')) {
			canvas.fillRect(cx, cy, cw, ch, 255, 255, 255);
			canvas.strokeBevel(cx, cy, cw, ch, true);
			const pct = child.progress ? Math.max(0, Math.min(1, (child.progress.pos - child.progress.min) / Math.max(1, child.progress.max - child.progress.min))) : 0;
			const fillW = Math.round((cw - 4) * pct);
			if (fillW > 0) canvas.fillRect(cx + 2, cy + 2, fillW, Math.max(2, ch - 4), 10, 36, 106);
		} else if (cls.includes('trackbar')) {
			canvas.fillRect(cx, cy, cw, ch, 212, 208, 200);
			canvas.fillRect(cx + 4, cy + Math.floor(ch / 2) - 1, Math.max(4, cw - 8), 3, 128, 128, 128);
			canvas.fillRect(cx + Math.floor(cw / 2) - 4, cy + 2, 8, Math.max(6, ch - 4), 212, 208, 200);
			canvas.strokeBevel(cx + Math.floor(cw / 2) - 4, cy + 2, 8, Math.max(6, ch - 4), false);
		} else if (cls.includes('static')) {
			if ((child.exStyle & 0x200) || (child.style & 0x1000)) {
				canvas.strokeBevel(cx, cy, cw, ch, true);
			}
			if (child.text) {
				canvas.drawText(child.text, cx + 2, cy + Math.max(1, Math.floor((ch - 7) / 2)), 0, 0, 0, cw - 4);
			}
		} else if (child.text) {
			canvas.drawText(child.text, cx + 2, cy + 2, 0, 0, 0, cw - 4);
		}
	}

	if (child.children && child.children.length > 0) {
		for (const grand of child.children) {
			renderChildControl(canvas, winMap, grand, cx, cy, scaleX, scaleY, Math.min(clipRight, cx + cw), Math.min(clipBottom, cy + ch));
		}
	}
}

function renderAppPreviewPng(hle, tree, displayName) {
	const primary = selectPrimaryWin32Window(tree.windows) ?? tree.windows[0];
	const rawW = primary ? Math.max(1, primary.rect.right - primary.rect.left) : 640;
	const rawH = primary ? Math.max(1, primary.rect.bottom - primary.rect.top) : 420;
	const winMap = hle.win32.windows;

	// Find best real GDI surface on primary window or any visible top-level window.
	let bestSurface = primary ? winMap.get(primary.hwnd)?.surface : null;
	if (!surfaceHasVisiblePixels(bestSurface)) {
		for (const w of winMap.values()) {
			if (w.parentHwnd === 0 && surfaceHasVisiblePixels(w.surface)) {
				bestSurface = w.surface;
				break;
			}
		}
	}

	const effW = rawW > 40 ? rawW : (bestSurface?.width > 40 ? bestSurface.width : 480);
	const effH = rawH > 40 ? rawH : (bestSurface?.height > 40 ? bestSurface.height : 360);

	// Preserve exact aspect ratio while capping preview PNGs at 800x600.
	const fitScale = Math.min(1, 800 / Math.max(1, effW), 600 / Math.max(1, effH));
	const width = Math.max(220, Math.round(effW * fitScale));
	const height = Math.max(150, Math.round(effH * fitScale));
	const canvas = new RgbaCanvas(width, height);

	// Classic Win2k window frame background (#d4d0c8)
	canvas.fillRect(0, 0, width, height, 212, 208, 200);
	canvas.strokeBevel(0, 0, width, height, false);
	canvas.strokeBevel(1, 1, width - 2, height - 2, false);

	// Classic navy titlebar (#0a246a -> #a6caf0 horizontal gradient)
	const titleH = 20;
	for (let x = 3; x < width - 3; x++) {
		const t = (x - 3) / Math.max(1, width - 6);
		const r = Math.round(10 + (166 - 10) * t);
		const g = Math.round(36 + (202 - 36) * t);
		const b = Math.round(106 + (240 - 106) * t);
		canvas.fillRect(x, 3, 1, titleH, r, g, b);
	}
	// Classic mini app icon on titlebar left
	canvas.fillRect(6, 6, 12, 12, 236, 233, 216);
	canvas.strokeBevel(6, 6, 12, 12, false);
	canvas.fillRect(7, 7, 10, 3, 10, 36, 106);

	const title = (primary?.text?.trim() || displayName || 'Windows Application').slice(0, 72);
	canvas.drawText(title, 22, 9, 255, 255, 255, width - 78);

	// Titlebar buttons (_, [], X)
	for (let i = 0; i < 3; i++) {
		const bx = width - 52 + i * 16;
		canvas.fillRect(bx, 5, 14, 14, 212, 208, 200);
		canvas.strokeBevel(bx, 5, 14, 14, false);
		canvas.drawText(['_', 'O', 'X'][i], bx + 4, 8, 0, 0, 0);
	}

	let clientTop = 24;
	const menuItems = primary?.menu?.items ?? [];
	if (menuItems.length > 0) {
		canvas.fillRect(3, clientTop, width - 6, 18, 212, 208, 200);
		canvas.fillRect(3, clientTop + 17, width - 6, 1, 128, 128, 128);
		let mx = 8;
		for (const item of menuItems.slice(0, 12)) {
			const lbl = String(item.text ?? '').replace(/&/g, '').trim();
			if (!lbl) continue;
			canvas.drawText(lbl, mx, clientTop + 5, 0, 0, 0, width - mx - 6);
			mx += lbl.length * 6 + 12;
			if (mx > width - 20) break;
		}
		clientTop += 18;
	}

	const clientW = width - 6;
	const clientH = height - clientTop - 3;
	const hasPaintedSurface = surfaceHasVisiblePixels(bestSurface);

	if (hasPaintedSurface) {
		const rgba = getSurfaceRgba(bestSurface);
		if (bestSurface.width <= clientW && bestSurface.height <= clientH && fitScale === 1) {
			canvas.blitRgba(rgba, bestSurface.width, bestSurface.height, 3, clientTop, clientW, clientH);
		} else {
			canvas.blitRgbaScaled(rgba, bestSurface.width, bestSurface.height, 3, clientTop, clientW, clientH);
		}
	} else {
		const children = primary?.children ?? [];
		if (children.length === 0) {
			canvas.fillRect(3, clientTop, clientW, clientH, 255, 255, 255);
			canvas.strokeBevel(3, clientTop, clientW, clientH, true);
		}
	}

	// Composite real visible child controls (and their own GDI surfaces!) on top.
	const children = primary?.children ?? [];
	if (children.length > 0) {
		const clientRectW = primary?.clientRect ? Math.max(1, primary.clientRect.right - primary.clientRect.left) : effW;
		const clientRectH = primary?.clientRect ? Math.max(1, primary.clientRect.bottom - primary.clientRect.top) : effH;
		const scaleX = clientRectW > 40 ? Math.min(1, clientW / clientRectW) : fitScale;
		const scaleY = clientRectH > 40 ? Math.min(1, clientH / clientRectH) : fitScale;
		for (const child of children) {
			renderChildControl(canvas, winMap, child, 3, clientTop, scaleX, scaleY, width - 3, height - 3);
		}
	}

	const meta = collectWindowMetadata(primary);
	return {
		width,
		height,
		realWidth: effW,
		realHeight: effH,
		hasPaintedSurface,
		...meta,
		png: encodePngRgba(width, height, canvas.data),
	};
}

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user', '/etc']);
	function ensureParents(p) {
		const parts = p.split('/').filter(Boolean);
		let cur = '';
		for (let i = 0; i < parts.length - 1; i++) {
			cur += '/' + parts[i];
			dirs.add(cur);
		}
	}
	return {
		async readFile(p) {
			const b = files.get(p);
			if (!b) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
			return dec.decode(b);
		},
		async writeFile(p, d) {
			ensureParents(p);
			files.set(p, enc.encode(d));
		},
		async readFileBytes(p) {
			const b = files.get(p);
			if (!b) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
			return new Uint8Array(b);
		},
		async writeFileBytes(p, d) {
			ensureParents(p);
			files.set(p, new Uint8Array(d));
		},
		async readdir(p) {
			if (!dirs.has(p)) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
			const prefix = p === '/' ? '/' : p + '/';
			const names = new Set();
			for (const d of dirs) if (d !== p && d.startsWith(prefix)) { const s = d.slice(prefix.length).split('/')[0]; if (s) names.add(s); }
			for (const f of files.keys()) if (f.startsWith(prefix)) { const s = f.slice(prefix.length).split('/')[0]; if (s) names.add(s); }
			return [...names];
		},
		async mkdir(p, opts) { if (opts?.recursive) ensureParents(p); dirs.add(p); },
		async rm(p) { files.delete(p); dirs.delete(p); },
		async unlink(p) { files.delete(p); },
		async stat(p) {
			if (dirs.has(p)) return { size: 0, isDirectory: true, isFile: false, mtimeMs: Date.now() };
			const b = files.get(p);
			if (b) return { size: b.byteLength, isDirectory: false, isFile: true, mtimeMs: Date.now() };
			throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
		},
		async exists(p) { return files.has(p) || dirs.has(p); },
	};
}

async function warmAndSnapshotApp(appId, indexEntry, outDir) {
	const x86Ver = selectBestX86Version(indexEntry.versions);
	if (!x86Ver) return { appId, status: 'skip-non-x86' };

	const fs = createMemoryFs();
	const ntKernel = new NtKernel(fs);
	await ntKernel.init();

	const installResult = await installPortableAppPackage(appId, x86Ver.osId, ntKernel.fs, ntKernel.registry, {
		versionId: x86Ver.versionId,
		prefixPath: ntKernel.objectManager.prefix,
		decompressBrotli: (b) => new Uint8Array(brotliDecompressSync(b)),
	});

	const exeBytes = await ntKernel.fs.readFileBytes(installResult.entrypointVfsPath);
	const exeBasename = installResult.entrypointWinPath.split('\\').pop() || `${appId}.exe`;
	const lastBs = installResult.entrypointWinPath.lastIndexOf('\\');
	const cwdWin = lastBs > 2 ? installResult.entrypointWinPath.slice(0, lastBs) : 'C:\\';
	const cwdPosix = ntKernel.objectManager.windowsToPosix(cwdWin).replace(/\/+$/, '');

	const bundleFiles = { [exeBasename]: exeBytes };
	const presentDlls = new Set();
	for (const writtenPath of installResult.filesWritten) {
		if (!/\.(dll|bpl|ocx|fmt|drv|cpl|asi|flt|plg|wll|qts)$/i.test(writtenPath)) continue;
		const dllBase = writtenPath.split('/').pop().toLowerCase();
		if (HLE_OVERRIDE_DLLS.has(dllBase)) continue;
		const relKey = writtenPath.startsWith(`${cwdPosix}/`)
			? writtenPath.slice(cwdPosix.length + 1)
			: writtenPath.split('/').pop();
		bundleFiles[relKey] = await ntKernel.fs.readFileBytes(writtenPath);
		presentDlls.add(dllBase);
	}

	// Provide native companion DLLs (mfc42u.dll, getuname.dll, cards.dll) in VFS + bundle.
	for (const [dllName, dllBytes] of companionCache.entries()) {
		const winSys = ntKernel.objectManager.windowsToPosix(`C:\\WINDOWS\\system32\\${dllName}`);
		const ntSys = ntKernel.objectManager.windowsToPosix(`C:\\WINNT\\system32\\${dllName}`);
		await ntKernel.fs.writeFileBytes(winSys, dllBytes);
		await ntKernel.fs.writeFileBytes(ntSys, dllBytes);
		if (!presentDlls.has(dllName)) {
			bundleFiles[dllName] = dllBytes;
		}
	}

	const msgBoxes = [];
	const compatProfile = ['win95', 'win98', 'winme', 'winnt4', 'win2k', 'winxp', 'win7', 'win81', 'win10', 'win11'].includes(x86Ver.osId)
		? x86Ver.osId
		: 'win2k';

	const hle = new X86HleKernel({
		kernel: ntKernel,
		commandLine: `"${installResult.entrypointWinPath}"`,
		compatProfile,
		memoryMb: 64,
		maxMemoryMb: 256,
		callbacks: {
			onMessageBox: (ev) => {
				msgBoxes.push(ev);
				return 1;
			},
		},
	});

	await hle.loadBundle({
		exeName: exeBasename,
		files: bundleFiles,
		cwd: cwdWin,
	});

	const startMs = Date.now();
	let totalInsns = 0;
	let crashed = null;
	let reachedIdle = false;
	let extraPaintFrames = 0;
	for (let frame = 0; frame < 95; frame++) {
		if (Date.now() - startMs > 9000) break;
		try {
			const res = await hle.runFrame(2_000_000, 400);
			totalInsns += res.instructions;
			const tree = hle.getWindowTreeSnapshot();
			const hasVisibleTop = tree.windows.some((w) => w.visible && w.parentHwnd === 0);
			if (hle.win32.waitingForMessage && hasVisibleTop) {
				reachedIdle = true;
				extraPaintFrames++;
				// Pump a few extra frames after reaching idle so WM_PAINT / timers finish rendering.
				if (extraPaintFrames >= 5) break;
			}
			if (res.exited || res.halted) break;
		} catch (err) {
			crashed = err instanceof Error ? err.message : String(err);
			break;
		}
	}

	const tree = hle.getWindowTreeSnapshot();
	const hasAnyWindow = tree.windows.some((w) => w.parentHwnd === 0);
	if (!hasAnyWindow) {
		return {
			appId,
			status: crashed ? 'crash-no-window' : 'no-window',
			error: crashed,
			instructions: totalInsns,
			msgBoxes: msgBoxes.length,
		};
	}

	const preview = renderAppPreviewPng(hle, tree, indexEntry.displayName);
	const previewPath = join(outDir, 'previews', `${appId}.png`);
	writeFileSync(previewPath, preview.png);

	const previewUrl = `${APP_PREVIEW_BASE_URL}/${encodeURIComponent(appId)}.png`;
	let snapshotUrl;
	let snapshotBytes;

	const primaryForDom = selectPrimaryWin32Window(tree.windows) ?? tree.windows[0];
	const domPreview = extractDomPreview(tree, primaryForDom, preview.hasPaintedSurface);

	if (!crashed) {
		const { bytes: snapRaw, header } = captureAppSnapshot(hle, {
			appId,
			osId: x86Ver.osId,
			versionId: x86Ver.versionId,
			previewUrl,
			instructionsWarmed: totalInsns,
		});
		const snapBr = new Uint8Array(
			brotliCompressSync(snapRaw, {
				params: { [zlibConst.BROTLI_PARAM_QUALITY]: 6 },
			}),
		);
		const snapPath = join(outDir, 'snapshots', `${appId}.vsnap.br`);
		writeFileSync(snapPath, snapBr);
		snapshotUrl = `${APP_SNAPSHOT_BASE_URL}/${encodeURIComponent(appId)}.vsnap.br`;
		snapshotBytes = snapBr.byteLength;
		const state = reachedIdle ? 'warm-idle' : 'warm-window';

		return {
			appId,
			status: state,
			painted: preview.hasPaintedSurface,
			entry: {
				appId,
				displayName: indexEntry.displayName,
				osId: x86Ver.osId,
				versionId: x86Ver.versionId,
				title: header.windowTitle,
				windowTitles: header.windowTitles,
				width: preview.realWidth,
				height: preview.realHeight,
				geometry: { width: preview.realWidth, height: preview.realHeight },
				hasMenu: preview.hasMenu,
				hasStatusBar: preview.hasStatusBar,
				controlsCount: preview.controlsCount,
				hwndCount: header.hwndCount,
				surfaceCount: header.surfaceCount,
				previewUrl,
				domPreview,
				vsnapUrl: snapshotUrl,
				snapshotUrl,
				snapshotBytes,
				state,
				instructionsWarmed: totalInsns,
			},
			previewBytes: preview.png.byteLength,
			snapshotBytes,
			msgBoxes: msgBoxes.length,
		};
	}

	const primary = selectPrimaryWin32Window(tree.windows) ?? tree.windows[0];
	const titles = tree.windows
		.filter((w) => w.parentHwnd === 0 && w.text.trim().length > 0)
		.map((w) => w.text.trim());
	return {
		appId,
		status: 'preview-only',
		painted: preview.hasPaintedSurface,
		error: crashed,
		entry: {
			appId,
			displayName: indexEntry.displayName,
			osId: x86Ver.osId,
			versionId: x86Ver.versionId,
			title: primary?.text?.trim() || indexEntry.displayName,
			windowTitles: titles,
			width: preview.realWidth,
			height: preview.realHeight,
			geometry: { width: preview.realWidth, height: preview.realHeight },
			hasMenu: preview.hasMenu,
			hasStatusBar: preview.hasStatusBar,
			controlsCount: preview.controlsCount,
			hwndCount: tree.windows.length,
			surfaceCount: preview.hasPaintedSurface ? 1 : 0,
			previewUrl,
			domPreview,
			state: 'preview-only',
			instructionsWarmed: totalInsns,
		},
		previewBytes: preview.png.byteLength,
		msgBoxes: msgBoxes.length,
	};
}

function buildShowcaseContactSheet(outDir, catalog, showcasePath) {
	const preferred = [
		'pinball',
		'mspaint',
		'sol',
		'winmine',
		'audacity',
		'xaos',
		'plus',
		'dxdiag',
		'freecell',
		'charmap',
		'taskmgr',
		'superpi',
		'winver',
		'winrar',
		'foxit',
		'notepadpp',
	];
	const picked = [];
	for (const id of preferred) {
		if (picked.length >= 16) break;
		const p = join(outDir, 'previews', `${id}.png`);
		if (catalog.entries[id] && existsSync(p)) {
			picked.push(id);
		}
	}
	for (const id of Object.keys(catalog.entries)) {
		if (picked.length >= 16) break;
		if (picked.includes(id)) continue;
		const p = join(outDir, 'previews', `${id}.png`);
		if (existsSync(p)) picked.push(id);
	}
	if (picked.length === 0) return;

	const cols = 4;
	const rows = Math.ceil(picked.length / cols);
	const tileW = 320;
	const tileH = 220;
	const labelH = 22;
	const pad = 14;
	const headerH = 38;
	const sheetW = pad + cols * (tileW + pad);
	const sheetH = headerH + pad + rows * (tileH + labelH + pad);
	const sheet = new RgbaCanvas(sheetW, sheetH);

	// Classic Win2k teal desktop backdrop (#008080)
	sheet.fillRect(0, 0, sheetW, sheetH, 16, 42, 68);
	sheet.fillRect(0, 0, sheetW, headerH, 10, 36, 106);
	sheet.drawText(`vibeOS Live Win32 HLE Apps Showcase (${picked.length} real rendered windows)`, 14, 15, 255, 255, 255, sheetW - 28);

	for (let i = 0; i < picked.length; i++) {
		const id = picked[i];
		const entry = catalog.entries[id];
		const col = i % cols;
		const row = Math.floor(i / cols);
		const x = pad + col * (tileW + pad);
		const y = headerH + pad + row * (tileH + labelH + pad);

		sheet.fillRect(x - 2, y - 2, tileW + 4, tileH + labelH + 4, 30, 56, 84);
		sheet.strokeBevel(x - 2, y - 2, tileW + 4, tileH + labelH + 4, false);

		const pngBytes = new Uint8Array(readFileSync(join(outDir, 'previews', `${id}.png`)));
		const decoded = decodePngRgba(pngBytes);
		// Letterbox-fit preserving exact aspect ratio inside tileW x tileH
		sheet.fillRect(x, y, tileW, tileH, 0, 128, 128);
		const scale = Math.min(tileW / decoded.width, tileH / decoded.height);
		const dw = Math.max(1, Math.round(decoded.width * scale));
		const dh = Math.max(1, Math.round(decoded.height * scale));
		const dx = x + Math.floor((tileW - dw) / 2);
		const dy = y + Math.floor((tileH - dh) / 2);
		sheet.blitRgbaScaled(decoded.rgba, decoded.width, decoded.height, dx, dy, dw, dh);

		// Caption bar
		sheet.fillRect(x, y + tileH, tileW, labelH, 24, 34, 48);
		const tag = entry.vsnapUrl ? '[VSNAP]' : '[PNG]';
		const label = `${entry.displayName} (${entry.width}x${entry.height}) ${tag}`;
		sheet.drawText(label, x + 6, y + tileH + 7, 235, 242, 255, tileW - 12);
	}

	writeFileSync(showcasePath, encodePngRgba(sheetW, sheetH, sheet.data));
	console.log(`Showcase contact sheet (${picked.length} tiles, ${sheetW}x${sheetH}) -> ${showcasePath}`);
}

const SYSTEM_CATALOG_APPS = [
	{ id: 'wordpad', displayName: 'WordPad', exe: 'wordpad.exe', profiles: ['winxp', 'win2k'], companions: ['mfc42u.dll'] },
	{ id: 'osk', displayName: 'On-Screen Keyboard', exe: 'osk.exe', profiles: ['win2k', 'winxp'] },
	{ id: 'clipbrd', displayName: 'ClipBook Viewer', exe: 'clipbrd.exe', profiles: ['winxp', 'win2k'] },
	{ id: 'clock', displayName: 'Clock', exe: 'clock.exe', profiles: ['winnt4', 'win2k', 'winxp'] },
	{ id: 'winfile', displayName: 'File Manager', exe: 'winfile.exe', profiles: ['winnt4', 'win2k'] },
	{ id: 'progman', displayName: 'Program Manager', exe: 'progman.exe', profiles: ['winnt4', 'win2k', 'winxp'] },
	{ id: 'cardfile', displayName: 'Cardfile', exe: 'cardfile.exe', profiles: ['winnt351', 'winnt31'] },
	{ id: 'cleanmgr', displayName: 'Disk Cleanup', exe: 'cleanmgr.exe', profiles: ['win2k', 'winxp'] },
	{ id: 'cmd', displayName: 'Command Prompt', exe: 'cmd.exe', profiles: ['win2k', 'winxp'], console: true },
];

function extractDomPreview(tree, primary, hasPaintedSurface) {
	const menuItems = (primary?.menu?.items ?? [])
		.map((item) => String(item?.text ?? '').replace(/&/g, '').trim())
		.filter(Boolean)
		.slice(0, 12);
	const clientRect = primary?.clientRect ?? primary?.rect;
	const clientW = clientRect ? Math.max(1, clientRect.right - clientRect.left) : 0;
	const clientH = clientRect ? Math.max(1, clientRect.bottom - clientRect.top) : 0;
	let statusText = '';
	const controls = [];
	for (const child of (primary?.children ?? []).slice(0, 80)) {
		if (!child.visible) continue;
		const cls = String(child.className ?? '').trim();
		const text = String(child.text ?? '').replace(/&/g, '').trim().slice(0, 80);
		const x = Math.round(child.rect?.left ?? 0);
		const y = Math.round(child.rect?.top ?? 0);
		const w = Math.max(1, Math.round((child.rect?.right ?? 0) - (child.rect?.left ?? 0)));
		const h = Math.max(1, Math.round((child.rect?.bottom ?? 0) - (child.rect?.top ?? 0)));
		if (/statusbar/i.test(cls)) {
			if (text) statusText = text;
			continue;
		}
		controls.push({ cls, text, x, y, w, h });
	}
	return {
		menuItems: menuItems.length > 0 ? menuItems : undefined,
		statusText: statusText || undefined,
		clientW: clientW || undefined,
		clientH: clientH || undefined,
		hasPaintedSurface: Boolean(hasPaintedSurface),
		controls: controls.length > 0 ? controls : undefined,
	};
}

function renderConsolePreviewPng(hle, fallbackTitle) {
	const width = 640;
	const height = 400;
	const canvas = new RgbaCanvas(width, height);
	canvas.fillRect(0, 0, width, height, 212, 208, 200);
	canvas.strokeBevel(0, 0, width, height, false);
	canvas.fillRect(3, 3, width - 6, 21, 10, 36, 106);
	const snap = hle.win32?.conhost?.getSnapshot?.();
	const title = (snap?.title && String(snap.title).trim()) || fallbackTitle || 'Command Prompt';
	canvas.drawText(title, 9, 10, 255, 255, 255, width - 60);
	// Classic black console client area below the 24px titlebar/bevel.
	canvas.fillRect(3, 24, width - 6, height - 27, 0, 0, 0);
	const lines = [];
	if (snap && Array.isArray(snap.rows)) {
		for (const row of snap.rows) {
			const text = typeof row === 'string' ? row : Array.isArray(row) ? row.map((c) => c?.ch ?? ' ').join('') : '';
			lines.push(text.replace(/\s+$/, ''));
		}
	} else if (snap && typeof snap.text === 'string') {
		lines.push(...snap.text.split('\n'));
	}
	const nonEmpty = lines.some((l) => l.trim().length > 0);
	const drawLines = nonEmpty
		? lines.slice(0, 28)
		: ['Microsoft Windows 2000 [Version 5.00.2195]', '(C) Copyright 1985-2000 Microsoft Corp.', '', 'C:\\WINNT\\system32>'];
	let cy = 32;
	for (const line of drawLines) {
		if (cy + 10 > height - 6) break;
		if (line.length > 0) {
			canvas.drawText(line, 10, cy, 192, 192, 192, width - 20);
		}
		cy += 12;
	}
	return {
		width,
		height,
		realWidth: width,
		realHeight: height,
		title,
		consoleLines: drawLines,
		hasPaintedSurface: true,
		hasMenu: false,
		hasStatusBar: false,
		controlsCount: 0,
		png: encodePngRgba(width, height, canvas.data),
	};
}

async function warmSystemCatalogApp(spec, publicPreviewsDir) {
	let resolvedProfile = null;
	let bin = null;
	for (const p of spec.profiles) {
		const probeFs = createMemoryFs();
		try {
			const candidate = await ensureCatalogBinary(p, spec.exe, probeFs, { preferArch: 'x86' });
			if (candidate && candidate.resolved.entry.arch === 'x86') {
				resolvedProfile = p;
				bin = candidate;
				break;
			}
		} catch {
			// Try next OS profile.
		}
	}
	if (!bin || !resolvedProfile) {
		return { appId: spec.id, status: 'not-found', error: `not in ${spec.profiles.join(',')}` };
	}

	const fs = createMemoryFs();
	const ntKernel = new NtKernel(fs);
	await ntKernel.init();

	const bundleFiles = { [spec.exe]: bin.bytes };
	for (const dllName of spec.companions ?? []) {
		const dllBytes = companionCache.get(dllName.toLowerCase());
		if (dllBytes) {
			bundleFiles[dllName] = dllBytes;
			const winSys = ntKernel.objectManager.windowsToPosix(`C:\\WINDOWS\\system32\\${dllName}`);
			const ntSys = ntKernel.objectManager.windowsToPosix(`C:\\WINNT\\system32\\${dllName}`);
			await ntKernel.fs.writeFileBytes(winSys, dllBytes);
			await ntKernel.fs.writeFileBytes(ntSys, dllBytes);
		}
	}

	const compatProfile = ['win95', 'win98', 'winme', 'winnt4', 'win2k', 'winxp', 'win7', 'win81', 'win10', 'win11'].includes(resolvedProfile)
		? resolvedProfile
		: 'win2k';
	const hle = new X86HleKernel({
		kernel: ntKernel,
		commandLine: spec.exe,
		compatProfile,
		memoryMb: 64,
		maxMemoryMb: 256,
		callbacks: { onMessageBox: () => 1 },
	});

	await hle.loadBundle({
		exeName: spec.exe,
		files: bundleFiles,
		cwd: resolvedProfile === 'win2k' ? 'C:\\WINNT\\system32' : 'C:\\WINDOWS\\system32',
	});

	const startMs = Date.now();
	let totalInsns = 0;
	let crashed = null;
	let reachedIdle = false;
	let extraPaintFrames = 0;
	for (let frame = 0; frame < 40; frame++) {
		if (Date.now() - startMs > 4500) break;
		try {
			const res = await hle.runFrame(1_500_000, 250);
			totalInsns += res.instructions;
			const tree = hle.getWindowTreeSnapshot();
			const hasVisibleTop = tree.windows.some((w) => w.visible && w.parentHwnd === 0);
			if (hle.win32.waitingForMessage && hasVisibleTop) {
				reachedIdle = true;
				extraPaintFrames++;
				if (extraPaintFrames >= 4) break;
			}
			if (spec.console && totalInsns > 50_000 && hle.win32.waitingForConsoleInput) {
				reachedIdle = true;
				break;
			}
			if (res.exited || res.halted) break;
		} catch (err) {
			crashed = err instanceof Error ? err.message : String(err);
			break;
		}
	}

	const tree = hle.getWindowTreeSnapshot();
	const isConsole = Boolean(spec.console || hle.loadedImage?.info.subsystem === 3);
	const hasAnyWindow = tree.windows.some((w) => w.parentHwnd === 0);
	if (!isConsole && !hasAnyWindow) {
		return { appId: spec.id, status: crashed ? 'crash-no-window' : 'no-window', error: crashed };
	}

	const preview = isConsole
		? renderConsolePreviewPng(hle, spec.displayName)
		: renderAppPreviewPng(hle, tree, spec.displayName);
	mkdirSync(publicPreviewsDir, { recursive: true });
	const previewPath = join(publicPreviewsDir, `${spec.id}.png`);
	writeFileSync(previewPath, preview.png);
	const previewUrl = `/catalogs/previews/${encodeURIComponent(spec.id)}.png`;

	const primary = selectPrimaryWin32Window(tree.windows) ?? tree.windows[0];
	const titles = isConsole
		? [preview.title]
		: tree.windows.filter((w) => w.parentHwnd === 0 && w.text.trim().length > 0).map((w) => w.text.trim());
	const title = isConsole ? preview.title : primary?.text?.trim() || spec.displayName;
	const domPreview = isConsole
		? { consoleLines: preview.consoleLines, clientW: preview.realWidth, clientH: preview.realHeight, hasPaintedSurface: false }
		: extractDomPreview(tree, primary, preview.hasPaintedSurface);

	return {
		appId: spec.id,
		status: crashed ? 'preview-only' : reachedIdle ? 'warm-idle' : 'warm-window',
		painted: preview.hasPaintedSurface,
		previewBytes: preview.png.byteLength,
		entry: {
			appId: spec.id,
			displayName: spec.displayName,
			osId: resolvedProfile,
			versionId: resolvedProfile,
			title,
			windowTitles: titles,
			width: preview.realWidth,
			height: preview.realHeight,
			geometry: { width: preview.realWidth, height: preview.realHeight },
			hasMenu: preview.hasMenu,
			hasStatusBar: preview.hasStatusBar,
			controlsCount: preview.controlsCount,
			hwndCount: isConsole ? 1 : tree.windows.length,
			surfaceCount: preview.hasPaintedSurface ? 1 : 0,
			previewUrl,
			domPreview,
			state: 'preview-only',
			instructionsWarmed: totalInsns,
		},
	};
}

async function main() {
	const args = process.argv.slice(2);
	const doUpload = args.includes('--upload');
	const systemOnly = args.includes('--system-only');
	const outArg = args.find((a) => a.startsWith('--out='));
	const appsArg = args.find((a) => a.startsWith('--apps='));
	const showcaseArg = args.find((a) => a.startsWith('--showcase='));
	const outDir = outArg ? resolve(outArg.slice('--out='.length)) : '/tmp/vibeos-app-snapshots';
	const publicPreviewsDir = join(repoRoot, 'public/catalogs/previews');
	const publicCatalogDest = join(repoRoot, 'public/catalogs/app-previews.json.br');

	mkdirSync(join(outDir, 'previews'), { recursive: true });
	mkdirSync(join(outDir, 'snapshots'), { recursive: true });

	await loadCompanionDlls(outDir);

	if (systemOnly) {
		const existing = existsSync(publicCatalogDest)
			? JSON.parse(brotliDecompressSync(readFileSync(publicCatalogDest)).toString('utf8'))
			: { schemaVersion: 2, generatedAt: new Date().toISOString(), entries: {} };
		let added = 0;
		for (const spec of SYSTEM_CATALOG_APPS) {
			try {
				const res = await warmSystemCatalogApp(spec, publicPreviewsDir);
				if (res.entry) {
					existing.entries[spec.id] = res.entry;
					added++;
					console.log(
						`  [sys:${res.status}${res.painted ? ':GDI' : ''}] ${spec.id} (${res.entry.osId}): title="${res.entry.title}" ${res.entry.width}x${res.entry.height} png=${res.previewBytes}B -> ${res.entry.previewUrl}`,
					);
				} else {
					console.log(`  [sys:${res.status}] ${spec.id}: ${res.error ?? 'no window'}`);
				}
			} catch (err) {
				console.log(`  [sys:error] ${spec.id}: ${err instanceof Error ? err.message : String(err)}`);
			}
		}
		// Enrich flagship native-control apps with crisp domPreview metadata while preserving
		// their existing PNG previewUrl and warm .vsnap.br snapshotUrl.
		const NATIVE_DOM_ENRICH = [
			{ id: 'calc', exe: 'calc.exe', profiles: ['win2k', 'winxp'] },
			{ id: 'notepad', exe: 'notepad.exe', profiles: ['win2k', 'winxp'] },
			{ id: 'taskmgr', exe: 'taskmgr.exe', profiles: ['win2k', 'winxp'] },
			{ id: 'regedit', exe: 'regedit.exe', profiles: ['win2k', 'winxp'] },
			{ id: 'charmap', exe: 'charmap.exe', profiles: ['win2k', 'winxp'], companions: ['getuname.dll'] },
			{ id: 'winver', exe: 'winver.exe', profiles: ['win2k', 'winxp'] },
		];
		let enriched = 0;
		for (const spec of NATIVE_DOM_ENRICH) {
			if (!existing.entries[spec.id]) continue;
			try {
				const res = await warmSystemCatalogApp({ ...spec, displayName: existing.entries[spec.id].displayName }, join(outDir, 'previews'));
				if (res.entry?.domPreview) {
					existing.entries[spec.id].domPreview = res.entry.domPreview;
					enriched++;
					console.log(
						`  [dom-enrich] ${spec.id}: menu=${res.entry.domPreview.menuItems?.length ?? 0} ctrls=${res.entry.domPreview.controls?.length ?? 0}`,
					);
				}
			} catch {
				// Keep existing entry untouched if enrichment fails.
			}
		}
		existing.generatedAt = new Date().toISOString();
		const catalogJson = JSON.stringify(existing);
		const catalogBr = brotliCompressSync(Buffer.from(catalogJson, 'utf8'), {
			params: { [zlibConst.BROTLI_PARAM_QUALITY]: 9 },
		});
		writeFileSync(publicCatalogDest, catalogBr);
		console.log(`\nSystem pass done: ${added} system previews written to ${publicPreviewsDir}, ${enriched} native-control entries enriched with domPreview, merged into ${publicCatalogDest} (${Object.keys(existing.entries).length} total entries, ${catalogBr.byteLength}B)`);
		return;
	}

	const indexBrPath = join(repoRoot, 'public/catalogs/apps-index.json.br');
	const index = JSON.parse(brotliDecompressSync(readFileSync(indexBrPath)).toString('utf8'));
	const flagshipSet = new Set(FLAGSHIP_APPS);
	const allIndexApps = [
		...FLAGSHIP_APPS.filter((id) => Boolean(index.apps[id])),
		...Object.keys(index.apps).filter((id) => !flagshipSet.has(id)),
	];
	const targetApps = appsArg
		? appsArg.slice('--apps='.length).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
		: allIndexApps;

	console.log(`Building previews & warm snapshots for ${targetApps.length} apps into ${outDir}...`);

	const catalog = {
		schemaVersion: 2,
		generatedAt: new Date().toISOString(),
		entries: {},
	};

	let warmCount = 0;
	let previewCount = 0;
	let paintedCount = 0;

	for (const appId of targetApps) {
		const indexEntry = index.apps[appId];
		if (!indexEntry) {
			console.log(`  [skip] ${appId}: not in apps-index.json.br`);
			continue;
		}
		try {
			const res = await warmAndSnapshotApp(appId, indexEntry, outDir);
			if (res.entry) {
				catalog.entries[appId] = res.entry;
				previewCount++;
				if (res.entry.vsnapUrl) warmCount++;
				if (res.painted) paintedCount++;
				console.log(
					`  [${res.status}${res.painted ? ':GDI' : ''}] ${appId} (${res.entry.osId}): title="${res.entry.title}" ${res.entry.width}x${res.entry.height} hwnds=${res.entry.hwndCount} surfs=${res.entry.surfaceCount} ctrls=${res.entry.controlsCount} png=${res.previewBytes}B` +
						(res.snapshotBytes ? ` vsnap.br=${(res.snapshotBytes / 1024).toFixed(1)}KB` : '') +
						` insns=${res.entry.instructionsWarmed}`,
				);
			} else {
				console.log(`  [${res.status}] ${appId}: ${res.error ?? 'no window'}`);
			}
		} catch (err) {
			console.log(`  [error] ${appId}: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	// Only overwrite public/catalogs/app-previews.json.br when building the full catalog.
	if (!appsArg) {
		const catalogJson = JSON.stringify(catalog);
		const catalogBr = brotliCompressSync(Buffer.from(catalogJson, 'utf8'), {
			params: { [zlibConst.BROTLI_PARAM_QUALITY]: 9 },
		});
		writeFileSync(join(outDir, 'app-previews.json'), catalogJson);
		writeFileSync(join(outDir, 'app-previews.json.br'), catalogBr);

		const publicCatalogDest = join(repoRoot, 'public/catalogs/app-previews.json.br');
		writeFileSync(publicCatalogDest, catalogBr);

		console.log(
			`\nDone: ${previewCount} PNG previews (${paintedCount} with real GDI surfaces), ${warmCount} warm .vsnap.br snapshots, app-previews.json.br (${catalogBr.byteLength}B) -> ${publicCatalogDest}`,
		);
	} else {
		console.log(
			`\nSubset done: ${previewCount} PNG previews (${paintedCount} with real GDI surfaces), ${warmCount} warm .vsnap.br snapshots.`,
		);
	}

	if (showcaseArg) {
		buildShowcaseContactSheet(outDir, catalog, resolve(showcaseArg.slice('--showcase='.length)));
	}

	if (doUpload && !appsArg) {
		console.log('Uploading previews, snapshots, and app-previews.json.br to edge...');
		execFileSync('ssh', ['edge', 'mkdir -p /srv/static/pages.eli.gift/vibedos/catalogs/apps/previews /srv/static/pages.eli.gift/vibedos/catalogs/apps/snapshots'], {
			stdio: 'inherit',
		});
		execFileSync(
			'rsync',
			[
				'-av',
				`${join(outDir, 'previews')}/`,
				'edge:/srv/static/pages.eli.gift/vibedos/catalogs/apps/previews/',
			],
			{ stdio: 'inherit' },
		);
		execFileSync(
			'rsync',
			[
				'-av',
				`${join(outDir, 'snapshots')}/`,
				'edge:/srv/static/pages.eli.gift/vibedos/catalogs/apps/snapshots/',
			],
			{ stdio: 'inherit' },
		);
		execFileSync(
			'scp',
			[
				join(outDir, 'app-previews.json.br'),
				join(outDir, 'app-previews.json'),
				'edge:/srv/static/pages.eli.gift/vibedos/catalogs/apps/',
			],
			{ stdio: 'inherit' },
		);
		console.log('Upload complete.');
	}
}

await main();
