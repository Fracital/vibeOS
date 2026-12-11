#!/usr/bin/env node
// Headless Win32 HLE warm snapshot (.vsnap.br) and PNG preview catalog builder.
// Boots portable .vapp.br apps in Node.js until their first painted window or
// idle message loop, renders a real PNG screenshot (compositing GDI RGBA
// surfaces + classic Win2k chrome/controls), writes .vsnap.br memory/heap/UI
// snapshots, and builds app-previews.json.br.

import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { registerHooks } from 'node:module';
import { brotliCompressSync, brotliDecompressSync, constants as zlibConst, deflateSync } from 'node:zlib';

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
	'atomicftp',
	'atomicweb',
	'jasspa',
	'pce',
];

const enc = new TextEncoder();
const dec = new TextDecoder();

// Minimal 5x7 ASCII bitmap font for crisp PNG chrome/control text rendering.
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

// Pure-JS PNG encoder using Node zlib deflateSync + CRC32.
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
		raw[y * (stride + 1)] = 0; // filter None
		raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
	}
	const ihdr = new Uint8Array(13);
	const dv = new DataView(ihdr.buffer);
	dv.setUint32(0, width, false);
	dv.setUint32(4, height, false);
	ihdr[8] = 8; // bit depth
	ihdr[9] = 6; // RGBA
	ihdr[10] = 0;
	ihdr[11] = 0;
	ihdr[12] = 0;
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

class RgbaCanvas {
	constructor(width, height) {
		this.width = Math.max(1, Math.min(800, Math.round(width)));
		this.height = Math.max(1, Math.min(600, Math.round(height)));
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
				this.data[di] = src[si];
				this.data[di + 1] = src[si + 1];
				this.data[di + 2] = src[si + 2];
				this.data[di + 3] = 255;
			}
		}
	}
}

function surfaceHasVisiblePixels(surface) {
	if (!surface || !surface.pixels || surface.width <= 0 || surface.height <= 0) return false;
	const p = surface.pixels;
	const step = Math.max(4, Math.floor(p.length / 4096) * 4);
	let nonUniform = 0;
	const r0 = p[0], g0 = p[1], b0 = p[2];
	for (let i = 0; i < p.length; i += step) {
		if (p[i + 3] > 0 && (p[i] !== r0 || p[i + 1] !== g0 || p[i + 2] !== b0)) {
			nonUniform++;
			if (nonUniform > 6) return true;
		}
	}
	return false;
}

function renderAppPreviewPng(hle, tree, displayName) {
	const primary = selectPrimaryWin32Window(tree.windows) ?? tree.windows[0];
	const rawW = primary ? primary.rect.right - primary.rect.left : 640;
	const rawH = primary ? primary.rect.bottom - primary.rect.top : 420;
	const width = Math.max(240, Math.min(640, rawW > 40 ? rawW : 480));
	const height = Math.max(180, Math.min(480, rawH > 40 ? rawH : 360));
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
	const title = (primary?.text?.trim() || displayName || 'Windows Application').slice(0, 64);
	canvas.drawText(title, 8, 9, 255, 255, 255, width - 62);
	// Titlebar buttons (_, [], X)
	for (let i = 0; i < 3; i++) {
		const bx = width - 52 + i * 16;
		canvas.fillRect(bx, 5, 14, 14, 212, 208, 200);
		canvas.strokeBevel(bx, 5, 14, 14, false);
		canvas.drawText(['_', 'O', 'X'][i], bx + 4, 8, 0, 0, 0);
	}

	let clientTop = 24;
	// Menu bar if primary window has menu items
	const menuItems = primary?.menu?.items ?? [];
	if (menuItems.length > 0) {
		canvas.fillRect(3, clientTop, width - 6, 18, 212, 208, 200);
		canvas.fillRect(3, clientTop + 17, width - 6, 1, 128, 128, 128);
		let mx = 8;
		for (const item of menuItems.slice(0, 10)) {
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

	// Check for live GDI RGBA surface on primary window or any visible window
	const winMap = hle.win32.windows;
	let bestSurface = primary ? winMap.get(primary.hwnd)?.surface : null;
	if (!surfaceHasVisiblePixels(bestSurface)) {
		for (const w of winMap.values()) {
			if (surfaceHasVisiblePixels(w.surface)) {
				bestSurface = w.surface;
				break;
			}
		}
	}

	if (surfaceHasVisiblePixels(bestSurface)) {
		canvas.fillRect(3, clientTop, clientW, clientH, 255, 255, 255);
		canvas.blitRgba(bestSurface.pixels, bestSurface.width, bestSurface.height, 3, clientTop, clientW, clientH);
	} else {
		// Render child Win32 controls (BUTTON, EDIT, STATIC, LISTBOX, SysListView32, etc.)
		const children = primary?.children ?? [];
		const scaleX = rawW > 0 ? Math.min(1, clientW / Math.max(1, rawW)) : 1;
		const scaleY = rawH > 0 ? Math.min(1, clientH / Math.max(1, rawH)) : 1;
		if (children.length === 0) {
			canvas.fillRect(3, clientTop, clientW, clientH, 255, 255, 255);
			canvas.strokeBevel(3, clientTop, clientW, clientH, true);
		}
		for (const child of children) {
			if (!child.visible) continue;
			const cx = 3 + Math.round(child.rect.left * scaleX);
			const cy = clientTop + Math.round(child.rect.top * scaleY);
			const cw = Math.max(12, Math.round((child.rect.right - child.rect.left) * scaleX));
			const ch = Math.max(12, Math.round((child.rect.bottom - child.rect.top) * scaleY));
			const cls = (child.className || '').toLowerCase();
			if (cls.includes('edit') || cls.includes('richedit') || cls.includes('listview') || cls.includes('treeview') || cls.includes('listbox')) {
				canvas.fillRect(cx, cy, cw, ch, 255, 255, 255);
				canvas.strokeBevel(cx, cy, cw, ch, true);
				if (child.text) canvas.drawText(child.text, cx + 4, cy + 4, 0, 0, 0, cw - 8);
			} else if (cls.includes('button')) {
				canvas.fillRect(cx, cy, cw, ch, 212, 208, 200);
				canvas.strokeBevel(cx, cy, cw, ch, false);
				if (child.text) canvas.drawText(child.text, cx + 4, cy + Math.max(2, Math.floor((ch - 7) / 2)), 0, 0, 0, cw - 8);
			} else if (cls.includes('status')) {
				canvas.fillRect(cx, cy, cw, ch, 212, 208, 200);
				canvas.strokeBevel(cx, cy, cw, ch, true);
				const stText = child.statusParts?.join(' | ') || child.text || 'Ready';
				canvas.drawText(stText, cx + 4, cy + 4, 0, 0, 0, cw - 8);
			} else if (child.text) {
				canvas.drawText(child.text, cx + 2, cy + 2, 0, 0, 0, cw - 4);
			}
		}
	}

	return {
		width,
		height,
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
			if (dirs.has(p)) return { size: 0, isDirectory: true, isFile: false, mtime: Date.now() };
			const b = files.get(p);
			if (b) return { size: b.byteLength, isDirectory: false, isFile: true, mtime: Date.now() };
			throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
		},
		async exists(p) { return files.has(p) || dirs.has(p); },
	};
}

async function warmAndSnapshotApp(appId, indexEntry, outDir) {
	const x86Ver = [...indexEntry.versions].reverse().find((v) => v.arch === 'x86');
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
	for (const writtenPath of installResult.filesWritten) {
		if (!/\.(dll|bpl|ocx|fmt|drv|cpl|asi|flt|plg|wll|qts)$/i.test(writtenPath)) continue;
		const dllBase = writtenPath.split('/').pop().toLowerCase();
		if (HLE_OVERRIDE_DLLS.has(dllBase)) continue;
		const relKey = writtenPath.startsWith(`${cwdPosix}/`)
			? writtenPath.slice(cwdPosix.length + 1)
			: writtenPath.split('/').pop();
		bundleFiles[relKey] = await ntKernel.fs.readFileBytes(writtenPath);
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
		maxMemoryMb: 192,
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
	for (let frame = 0; frame < 90; frame++) {
		if (Date.now() - startMs > 9000) break;
		try {
			const res = await hle.runFrame(2_000_000, 400);
			totalInsns += res.instructions;
			const tree = hle.getWindowTreeSnapshot();
			const hasVisibleTop = tree.windows.some((w) => w.visible && w.parentHwnd === 0);
			if (hle.win32.waitingForMessage && hasVisibleTop) {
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

	// Render PNG preview screenshot.
	const preview = renderAppPreviewPng(hle, tree, indexEntry.displayName);
	const previewPath = join(outDir, 'previews', `${appId}.png`);
	writeFileSync(previewPath, preview.png);

	const previewUrl = `${APP_PREVIEW_BASE_URL}/${encodeURIComponent(appId)}.png`;
	let snapshotUrl;
	let snapshotBytes;

	// Only write a warm .vsnap.br snapshot if the app reached a clean state without crashing.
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

		return {
			appId,
			status: reachedIdle ? 'warm-idle' : 'warm-window',
			entry: {
				appId,
				displayName: indexEntry.displayName,
				osId: x86Ver.osId,
				versionId: x86Ver.versionId,
				title: header.windowTitle,
				windowTitles: header.windowTitles,
				geometry: { width: header.width, height: header.height },
				hwndCount: header.hwndCount,
				surfaceCount: header.surfaceCount,
				previewUrl,
				snapshotUrl,
				snapshotBytes,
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
		error: crashed,
		entry: {
			appId,
			displayName: indexEntry.displayName,
			osId: x86Ver.osId,
			versionId: x86Ver.versionId,
			title: primary?.text?.trim() || indexEntry.displayName,
			windowTitles: titles,
			geometry: {
				width: Math.max(1, (primary?.rect.right ?? 640) - (primary?.rect.left ?? 0)),
				height: Math.max(1, (primary?.rect.bottom ?? 480) - (primary?.rect.top ?? 0)),
			},
			hwndCount: tree.windows.length,
			surfaceCount: 0,
			previewUrl,
			instructionsWarmed: totalInsns,
		},
		previewBytes: preview.png.byteLength,
		msgBoxes: msgBoxes.length,
	};
}

async function main() {
	const args = process.argv.slice(2);
	const doUpload = args.includes('--upload');
	const outArg = args.find((a) => a.startsWith('--out='));
	const appsArg = args.find((a) => a.startsWith('--apps='));
	const outDir = outArg ? resolve(outArg.slice('--out='.length)) : '/tmp/vibeos-app-snapshots';

	mkdirSync(join(outDir, 'previews'), { recursive: true });
	mkdirSync(join(outDir, 'snapshots'), { recursive: true });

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
		schemaVersion: 1,
		generatedAt: new Date().toISOString(),
		entries: {},
	};

	let warmCount = 0;
	let previewCount = 0;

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
				if (res.entry.snapshotUrl) warmCount++;
				console.log(
					`  [${res.status}] ${appId}: title="${res.entry.title}" hwnds=${res.entry.hwndCount} png=${res.previewBytes}B` +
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

	const catalogJson = JSON.stringify(catalog);
	const catalogBr = brotliCompressSync(Buffer.from(catalogJson, 'utf8'), {
		params: { [zlibConst.BROTLI_PARAM_QUALITY]: 9 },
	});
	writeFileSync(join(outDir, 'app-previews.json'), catalogJson);
	writeFileSync(join(outDir, 'app-previews.json.br'), catalogBr);

	const publicCatalogDest = join(repoRoot, 'public/catalogs/app-previews.json.br');
	writeFileSync(publicCatalogDest, catalogBr);

	console.log(
		`\nDone: ${previewCount} PNG previews, ${warmCount} warm .vsnap.br snapshots, app-previews.json.br (${catalogBr.byteLength}B) -> ${publicCatalogDest}`,
	);

	if (doUpload) {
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
