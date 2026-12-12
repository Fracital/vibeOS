#!/usr/bin/env node
// Behaviour sweep for every program in the vibeOS Win32 HLE catalog.
//
// Boots each target headless in Node (one forked process per target, so a guest
// that spins inside a synchronous HLE handler cannot stall the sweep), drives a
// short scripted interaction, and records what a user would see go wrong:
//   boot: time to first window, title, size, non-blank pixels, PNG
//   menus: WM_INITMENU + WM_INITMENUPOPUP for every top-level menu
//   about: the first "About" menu command, the dialog it opens and its PNG
//   open: the first "Open" menu command and whether a file dialog was requested
//   resize: the primary window grown by 160x100, then a PNG
// plus every MessageBox text with the HLE calls just before it, each
// [win32-fallback] line, crashes (OOB, missing opcode, unimplemented import),
// and the DLLs the loader could not find.
//
// The PNGs show what the guest painted into its GDI surfaces. Standard controls
// (BUTTON, EDIT, STATIC, list views and friends) are drawn by htmlRenderer.ts in
// the browser, not into a surface, so they appear here as outlined boxes with
// their class and text (magenta outline) instead of their real look.
//
// Usage:
//   node tooling/sweep-win32-catalog.mjs [--apps=a,b] [--versions=best|all] [--jobs=4] [--budget-ms=15000]
//     [--out=<dir>] [--src-root=<dir>] [--cache=~/.cache/vibeos-win32-sweep]
//     [--compare=<previous results.json>] [--hives]
// Writes <out>/results.json, <out>/png/<id>-{boot,about,resize}.png and
// <out>/grid.png (every boot PNG in one contact sheet), and prints a summary.

import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, loadavg } from 'node:os';
import { join, resolve } from 'node:path';
import { brotliDecompressSync, deflateSync, gunzipSync } from 'node:zlib';

const repoRoot = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const argValue = (name, fallback) => {
	const hit = args.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.slice(name.length + 3) : fallback;
};
const expandHome = (p) => p.replace(/^~/, homedir());
// let, not const: a forked child gets both from its payload, not from argv
let srcRoot = resolve(expandHome(argValue('src-root', repoRoot)));
let cacheDir = resolve(expandHome(argValue('cache', join(homedir(), '.cache/vibeos-win32-sweep'))));
let withHives = args.includes('--hives');

// --- shared: disk-cached fetch ----------------------------------------------------

function installCachedFetch() {
	const realFetch = globalThis.fetch.bind(globalThis);
	mkdirSync(join(cacheDir, 'http'), { recursive: true });
	globalThis.fetch = async (input, init) => {
		const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
		if (url.startsWith('/')) {
			const local = join(repoRoot, 'public', decodeURIComponent(url.split('?')[0]));
			if (existsSync(local)) return new Response(readFileSync(local), { status: 200 });
			return new Response(null, { status: 404 });
		}
		if (!/^https?:/.test(url)) return realFetch(input, init);
		const key = createHash('sha256').update(url).digest('hex');
		const bodyPath = join(cacheDir, 'http', key);
		const missPath = `${bodyPath}.404`;
		if (existsSync(bodyPath)) return new Response(readFileSync(bodyPath), { status: 200 });
		if (existsSync(missPath)) return new Response(null, { status: 404 });
		const res = await realFetch(url, { signal: init?.signal });
		if (res.status === 404) {
			writeFileSync(missPath, '');
			return new Response(null, { status: 404 });
		}
		if (!res.ok) return res;
		const bytes = new Uint8Array(await res.arrayBuffer());
		writeFileSync(bodyPath, bytes);
		return new Response(bytes, { status: 200 });
	};
}

// --- targets ----------------------------------------------------------------------

const OS_PREFERENCE = ['win2k', 'winxp', 'win98', 'winme', 'winnt4', 'win95', 'win7', 'win81', 'win10', 'win11', 'winnt351', 'winnt31'];
const WRAPPER_ENTRYPOINTS = new Set(['write.exe', 'dw15.exe', 'logagent.exe', 'migrate.exe', 'wmlaunch.exe', 'infinst.exe']);
const COMPAT_PROFILES = new Set(['win95', 'win98', 'winme', 'winnt4', 'win2k', 'winxp', 'win7', 'win81', 'win10', 'win11']);

function isWin32Version(v) {
	// programs only: resource packs (AppxSignature.p7x), cursor sets and module folders are data
	return (v.arch === 'x86' || v.arch === 'pe32' || v.arch === 'x64') && /\.(exe|com|scr)$/i.test(v.entrypoint || '');
}

function rankVersion(v) {
	const base = (v.entrypoint || '').split(/[\\/]/).pop().toLowerCase();
	const os = OS_PREFERENCE.indexOf(v.osId);
	return (WRAPPER_ENTRYPOINTS.has(base) ? 100 : 0) + (os === -1 ? 99 : os) + (v.arch === 'x64' ? 50 : 0);
}

// the same pick win32Runner makes for a launcher click: the best ranked Win32 version
// (--versions=all: every Win32 version, one target per era, ids appId@versionId)
function enumerateTargets(onlyApps, allVersions) {
	const index = JSON.parse(brotliDecompressSync(readFileSync(join(repoRoot, 'public/catalogs/apps-index.json.br'))).toString('utf8'));
	const targets = [];
	for (const [appId, entry] of Object.entries(index.apps)) {
		if (onlyApps && !onlyApps.has(appId)) continue;
		const versions = (entry.versions || []).filter(isWin32Version);
		if (versions.length === 0) continue;
		const sorted = [...versions].sort((a, b) => rankVersion(a) - rankVersion(b));
		for (const v of allVersions ? sorted : sorted.slice(0, 1)) {
			const id = allVersions ? `${appId}@${v.versionId}` : appId;
			targets.push({ kind: 'portable', id, appId, displayName: entry.displayName, versionId: v.versionId, osId: v.osId, arch: v.arch, entrypoint: v.entrypoint });
		}
	}
	const bundled = [{ id: 'game-doom-win32', dir: 'doom', exe: 'doom.exe', extra: [['freedoom1.wad.gz', 'freedoom1.wad']], args: ['-iwad', 'C:\\doom\\freedoom1.wad'] }];
	for (const b of bundled) {
		if (onlyApps && !onlyApps.has(b.id)) continue;
		if (!existsSync(join(repoRoot, 'public/win32-games', b.dir, b.exe))) continue;
		targets.push({ kind: 'bundled', id: b.id, appId: b.id, displayName: b.exe, osId: 'win2k', arch: 'x86', ...b });
	}
	return targets;
}

// --- PNG and drawing --------------------------------------------------------------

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
	const out = Buffer.alloc(12 + data.length);
	out.writeUInt32BE(data.length, 0);
	out.write(type, 4, 'ascii');
	Buffer.from(data.buffer, data.byteOffset, data.byteLength).copy(out, 8);
	out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
	return out;
}
function encodePng(width, height, rgba) {
	const stride = width * 4;
	const raw = Buffer.alloc((stride + 1) * height);
	for (let y = 0; y < height; y++) Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8;
	ihdr[9] = 6;
	return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw, { level: 6 })), pngChunk('IEND', new Uint8Array(0))]);
}

// 5x7 glyphs for labels only (titles, placeholder control text), never for app content
const GLYPHS = (() => {
	const src = {
		'0': '0e1113151911', '1': '040c0404040e', '2': '0e1101060810', '3': '1f01020e0111', '4': '02060a121f02', '5': '1f101e010111',
		'6': '0608101e1111', '7': '1f0102040808', '8': '0e11110e1111', '9': '0e11110f0102', 'A': '0e11111f1111', 'B': '1e11111e1111',
		'C': '0e1110101011', 'D': '1c1211111112', 'E': '1f10101e1010', 'F': '1f10101e1010', 'G': '0e1110171111', 'H': '1111111f1111',
		'I': '0e0404040404', 'J': '070202020212', 'K': '111214181412', 'L': '101010101010', 'M': '111b15151111', 'N': '111119151311',
		'O': '0e1111111111', 'P': '1e11111e1010', 'Q': '0e1111111512', 'R': '1e11111e1412', 'S': '0f10100e0101', 'T': '1f0404040404',
		'U': '111111111111', 'V': '11111111110a', 'W': '111111151515', 'X': '11110a040a11', 'Y': '11110a040404', 'Z': '1f0102040810',
		'.': '000000000000', ',': '000000000004', ':': '000400000400', '-': '0000001f0000', '_': '000000000000', '(': '020408080804',
		')': '080402020204', '/': '010204081000', '!': '040404040400', '?': '0e1101060400', '\'': '040400000000', '&': '0c1214081512',
		'+': '0004041f0404', '=': '00001f001f00', '#': '0a1f0a0a1f0a', '%': '181902040813', '[': '0e0808080808', ']': '0e0202020202',
	};
	const last = { 'A': 0x11, 'B': 0x1e, 'C': 0x0e, 'D': 0x1c, 'E': 0x1f, 'F': 0x10, 'G': 0x0f, 'H': 0x11, 'I': 0x0e, 'J': 0x0c, 'K': 0x11, 'L': 0x1f,
		'M': 0x11, 'N': 0x11, 'O': 0x0e, 'P': 0x10, 'Q': 0x0d, 'R': 0x11, 'S': 0x1e, 'T': 0x04, 'U': 0x0e, 'V': 0x04, 'W': 0x0a, 'X': 0x11, 'Y': 0x04,
		'Z': 0x1f, '0': 0x0e, '1': 0x0e, '2': 0x1f, '3': 0x0e, '4': 0x02, '5': 0x0e, '6': 0x0e, '7': 0x08, '8': 0x0e, '9': 0x0c, '.': 0x04, ',': 0x08,
		'_': 0x1f, '(': 0x02, ')': 0x08, '!': 0x04, '?': 0x04, '&': 0x0d, '[': 0x0e, ']': 0x0e, '%': 0x03 };
	const out = {};
	for (const [ch, hex] of Object.entries(src)) {
		const rows = [];
		for (let i = 0; i < 12; i += 2) rows.push(parseInt(hex.slice(i, i + 2), 16));
		rows.push(last[ch] ?? 0);
		out[ch] = rows;
	}
	return out;
})();

class Canvas {
	constructor(w, h, fill = [255, 255, 255]) {
		this.w = Math.max(1, Math.min(4096, Math.round(w)));
		this.h = Math.max(1, Math.min(8192, Math.round(h)));
		this.px = new Uint8Array(this.w * this.h * 4);
		this.rect(0, 0, this.w, this.h, fill);
	}
	rect(x, y, w, h, [r, g, b]) {
		const x0 = Math.max(0, Math.round(x)), y0 = Math.max(0, Math.round(y));
		const x1 = Math.min(this.w, Math.round(x + w)), y1 = Math.min(this.h, Math.round(y + h));
		for (let yy = y0; yy < y1; yy++) {
			let i = (yy * this.w + x0) * 4;
			for (let xx = x0; xx < x1; xx++) {
				this.px[i++] = r; this.px[i++] = g; this.px[i++] = b; this.px[i++] = 255;
			}
		}
	}
	frame(x, y, w, h, color) {
		this.rect(x, y, w, 1, color);
		this.rect(x, y + h - 1, w, 1, color);
		this.rect(x, y, 1, h, color);
		this.rect(x + w - 1, y, 1, h, color);
	}
	text(str, x, y, color, maxW = 1e9) {
		let cx = Math.round(x);
		for (const raw of String(str ?? '').replace(/[&\r\n\t]/g, (c) => (c === '&' ? '' : ' '))) {
			if (cx + 5 > x + maxW) break;
			const g = GLYPHS[raw.toUpperCase()];
			if (g) {
				for (let row = 0; row < 7; row++) for (let col = 0; col < 5; col++) {
					if ((g[row] >> (4 - col)) & 1) this.rect(cx + col, y + row, 1, 1, color);
				}
			}
			cx += 6;
		}
	}
	blit(src, sw, sh, dx, dy, clipW = sw, clipH = sh) {
		const w = Math.min(sw, clipW), h = Math.min(sh, clipH);
		for (let y = 0; y < h; y++) {
			const ty = dy + y;
			if (ty < 0 || ty >= this.h) continue;
			for (let x = 0; x < w; x++) {
				const tx = dx + x;
				if (tx < 0 || tx >= this.w) continue;
				const si = (y * sw + x) * 4, di = (ty * this.w + tx) * 4;
				this.px[di] = src[si]; this.px[di + 1] = src[si + 1]; this.px[di + 2] = src[si + 2]; this.px[di + 3] = 255;
			}
		}
	}
	blitScaled(src, sw, sh, dx, dy, dw, dh) {
		for (let y = 0; y < dh; y++) {
			const sy = Math.min(sh - 1, Math.floor((y * sh) / dh));
			for (let x = 0; x < dw; x++) {
				const sx = Math.min(sw - 1, Math.floor((x * sw) / dw));
				const si = (sy * sw + sx) * 4, di = ((dy + y) * this.w + dx + x) * 4;
				if (dy + y >= this.h || dx + x >= this.w) continue;
				this.px[di] = src[si]; this.px[di + 1] = src[si + 1]; this.px[di + 2] = src[si + 2]; this.px[di + 3] = 255;
			}
		}
	}
	png() {
		return encodePng(this.w, this.h, this.px);
	}
}

// --- child: boot one target, drive it, record -----------------------------------------

const COMPANION_BASE_URL = 'https://pages.eli.gift/vibedos/catalogs/companions/';
const KNOWN_COMPANIONS = new Set(['mfc42u.dll', 'getuname.dll', 'cards.dll']);

async function loadCompanionDll(name) {
	if (!KNOWN_COMPANIONS.has(name)) return null;
	try {
		const res = await fetch(`${COMPANION_BASE_URL}${encodeURIComponent(name)}.br`);
		if (!res.ok) return null;
		const raw = new Uint8Array(brotliDecompressSync(new Uint8Array(await res.arrayBuffer())));
		return raw.byteLength >= 64 ? raw : null;
	} catch {
		return null;
	}
}

function createMemoryFs() {
	const enc = new TextEncoder();
	const dec = new TextDecoder();
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user', '/etc']);
	const ensureParents = (p) => {
		const parts = p.split('/').filter(Boolean);
		let cur = '';
		for (let i = 0; i < parts.length - 1; i++) {
			cur += '/' + parts[i];
			dirs.add(cur);
		}
	};
	const enoent = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
	return {
		async readFile(p) { const b = files.get(p); if (!b) throw enoent(p); return dec.decode(b); },
		async writeFile(p, d) { ensureParents(p); files.set(p, enc.encode(d)); },
		async readFileBytes(p) { const b = files.get(p); if (!b) throw enoent(p); return new Uint8Array(b); },
		async writeFileBytes(p, d) { ensureParents(p); files.set(p, new Uint8Array(d)); },
		async readdir(p) {
			if (!dirs.has(p)) throw enoent(p);
			const prefix = p === '/' ? '/' : p + '/';
			const names = new Set();
			for (const d of dirs) if (d !== p && d.startsWith(prefix)) { const s = d.slice(prefix.length).split('/')[0]; if (s) names.add(s); }
			for (const f of files.keys()) if (f.startsWith(prefix)) { const s = f.slice(prefix.length).split('/')[0]; if (s) names.add(s); }
			return [...names];
		},
		async mkdir(p, opts) { if (opts?.recursive) ensureParents(p + '/x'); dirs.add(p); },
		async rm(p) { files.delete(p); dirs.delete(p); },
		async unlink(p) { files.delete(p); },
		async rename(a, b) { const v = files.get(a); if (v) { files.delete(a); ensureParents(b); files.set(b, v); } },
		async stat(p) {
			if (dirs.has(p)) return { size: 0, isDirectory: true, isFile: false, mtimeMs: 0 };
			const b = files.get(p);
			if (b) return { size: b.byteLength, isDirectory: false, isFile: true, mtimeMs: 0 };
			throw enoent(p);
		},
		async exists(p) { return files.has(p) || dirs.has(p); },
	};
}

function crashCause(message) {
	const m = /Unimplemented (?:Win32 HLE import )?([\w.-]+)!([\w@#?$]+)/.exec(message);
	if (m) return { kind: 'missing-import', fn: `${m[1].toLowerCase()}!${m[2]}` };
	if (/Unknown HLE thunk/.test(message)) return { kind: 'bad-thunk' };
	if (/opcode|Unsupported instruction|#UD|invalid instruction/i.test(message)) return { kind: 'missing-opcode' };
	if (/out of bounds|memory access|page fault|access violation|unmapped/i.test(message)) return { kind: 'oob' };
	if (/Maximum call stack|stack overflow/i.test(message)) return { kind: 'js-stack-overflow' };
	return { kind: 'error' };
}

const DLG_CLASS = '#32770';
const cleanMenuText = (t) => String(t ?? '').replace(/&/g, '').split('\t')[0].trim();

function* walkMenuItems(items, depth = 0) {
	for (const it of items ?? []) {
		yield { it, depth };
		if (it.subItems) yield* walkMenuItems(it.subItems, depth + 1);
	}
}

function surfaceStats(surface) {
	if (!surface || surface.width <= 0 || surface.height <= 0 || !surface.rgba) return { nonBlankPct: 0, blackPct: 0, greyPct: 0 };
	const p = surface.rgba;
	const total = surface.width * surface.height;
	const step = Math.max(1, Math.floor(total / 20000));
	const counts = new Map();
	let n = 0, black = 0, grey = 0;
	for (let i = 0; i < total; i += step) {
		const o = i * 4;
		const key = (p[o] << 16) | (p[o + 1] << 8) | p[o + 2];
		counts.set(key, (counts.get(key) ?? 0) + 1);
		if (key === 0) black++;
		if (key === 0xc0c0c0 || key === 0xd4d0c8 || key === 0x808080 || key === 0xece9d8 || key === 0xf0f0f0) grey++;
		n++;
	}
	let mode = 0;
	for (const v of counts.values()) mode = Math.max(mode, v);
	return { nonBlankPct: +((100 * (n - mode)) / n).toFixed(1), blackPct: +((100 * black) / n).toFixed(1), greyPct: +((100 * grey) / n).toFixed(1) };
}

function renderWindowPng(hle, snap) {
	if (!snap) return null;
	const winMap = new Map(hle.win32.getAllWindows().map((w) => [w.hwnd, w]));
	const cr = snap.clientRect ?? { left: 0, top: 0, right: snap.rect.right - snap.rect.left, bottom: snap.rect.bottom - snap.rect.top };
	const cw = Math.max(1, Math.min(1600, cr.right - cr.left));
	const ch = Math.max(1, Math.min(1200, cr.bottom - cr.top));
	const menuItems = (snap.menu?.items ?? []).map((i) => cleanMenuText(i.text)).filter(Boolean);
	const headH = 14 + (menuItems.length ? 12 : 0);
	const c = new Canvas(Math.max(cw, 160), ch + headH, [255, 255, 255]);
	c.rect(0, 0, c.w, 14, [10, 36, 106]);
	c.text(`${snap.text || '(untitled)'}  [${snap.className}]`, 3, 4, [255, 255, 255], c.w - 6);
	if (menuItems.length) {
		c.rect(0, 14, c.w, 12, [212, 208, 200]);
		c.text(menuItems.join('  '), 3, 16, [0, 0, 0], c.w - 6);
	}
	const drawWin = (s, ox, oy, depth) => {
		const gw = winMap.get(s.hwnd);
		const w = Math.min(1600, s.rect.right - s.rect.left);
		const h = Math.min(1200, s.rect.bottom - s.rect.top);
		const surf = gw?.surface;
		const st = surfaceStats(surf);
		if (surf && st.nonBlankPct > 0.05 || (surf && depth === 0)) {
			c.blit(surf.rgba, surf.width, surf.height, ox, oy, depth === 0 ? cw : w, depth === 0 ? ch : h);
		} else if (depth > 0) {
			c.frame(ox, oy, Math.max(2, w), Math.max(2, h), [220, 0, 200]);
			const label = s.text ? s.text : s.className;
			c.text(label, ox + 2, oy + 2, [80, 0, 80], Math.max(6, w - 4));
		}
		for (const k of s.children ?? []) {
			if (!k.visible) continue;
			drawWin(k, ox + k.rect.left, oy + k.rect.top, depth + 1);
		}
	};
	drawWin(snap, 0, headH, 0);
	c.headH = headH;
	return c;
}

// pixel stats of the composite client area (the frame's own surface is often one flat colour
// under child windows, so the composite is what the user sees)
function canvasStats(c) {
	if (!c) return { nonBlankPct: 0, blackPct: 0, greyPct: 0 };
	const rgba = c.px.subarray(c.headH * c.w * 4);
	return surfaceStats({ width: c.w, height: c.h - c.headH, rgba });
}

async function runChild(target, budgetMs, outDir) {
	const { registerHooks } = await import('node:module');
	registerHooks({
		resolve(specifier, context, next) {
			if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) return next(specifier + '.ts', context);
			return next(specifier, context);
		},
	});
	installCachedFetch();
	const fallbacks = [];
	const errors = [];
	const quiet = () => {};
	console.warn = (...a) => {
		const s = a.map(String).join(' ');
		if (s.startsWith('[win32-fallback]')) fallbacks.push(s.slice(17));
	};
	console.error = (...a) => {
		const s = a.map((x) => (x instanceof Error ? x.message : String(x))).join(' ').slice(0, 200);
		if (errors.length < 30 && !errors.includes(s)) errors.push(s);
	};
	const comActivations = [];
	console.log = quiet;
	// [com-inproc] lines name every CLSID an app activated and the HRESULT it got
	console.info = (...a) => {
		const s = a.map(String).join(' ');
		if (s.startsWith('[com-inproc]') && comActivations.length < 40) comActivations.push(s.slice(13));
	};
	console.debug = quiet;

	const { NtKernel } = await import(join(srcRoot, 'src/nt/ntoskrnl.ts'));
	const { installPortableAppPackage } = await import(join(srcRoot, 'src/nt/appPackageManager.ts'));
	const { ensureCatalogBinary, loadPrefixHivesIntoRegistry, provisionWindowsPrefix } = await import(join(srcRoot, 'src/nt/prefixManager.ts'));
	const { X86HleKernel } = await import(join(srcRoot, 'src/nt/x86hle/runner.ts'));
	const { HLE_OVERRIDE_DLLS } = await import(join(srcRoot, 'src/nt/x86hle/peLoader.ts'));
	const { selectPrimaryWin32Window } = await import(join(srcRoot, 'src/nt/x86hle/win32Hle.ts'));
	const { resolveApiSetDll } = await import(join(srcRoot, 'src/nt/x86hle/modernWin32Dlls.ts'));
	// same cross-era lookup for redistributables (mfc42.dll and friends) as win32Runner, when the tree has it
	const { redistributableFallbackProfiles } = await import(join(srcRoot, 'src/nt/x86hle/importPrefetch.ts')).catch(() => ({}));

	const r = { id: target.id, appId: target.appId, osId: target.osId, arch: target.arch, status: 'unknown', phases: {} };
	const t0 = performance.now();
	const fs = createMemoryFs();
	const ntKernel = new NtKernel(fs);
	await ntKernel.init();
	const compatProfile = COMPAT_PROFILES.has(target.osId) ? target.osId : 'win2k';
	// the era's real registry hives, as initNtKernelForProfile in win32Runner loads them: apps
	// take other paths when the keys a real install has are present
	// --hives: provision the era prefix first, as a launch after a desktop boot sees it; without
	// it the fresh memory FS has no hives directory and the registry holds only the defaults
	if (withHives) {
		const tH = performance.now();
		await provisionWindowsPrefix(compatProfile, fs).catch((err) => errors.push(`provision: ${err?.message ?? err}`));
		r.provisionMs = Math.round(performance.now() - tH);
	}
	const hiveRes = await loadPrefixHivesIntoRegistry(compatProfile, ntKernel.registry, fs).catch((err) => errors.push(`hives: ${err?.message ?? err}`));
	r.hiveKeys = hiveRes?.keysMounted ?? 0;
	const bundleFiles = {};
	const dllVfsMap = new Map();
	let exeBasename, cwdWin, commandLine, bundleArgs;
	try {
		if (target.kind === 'portable') {
			const install = await installPortableAppPackage(target.appId, target.osId, ntKernel.fs, ntKernel.registry, {
				versionId: target.versionId,
				prefixPath: ntKernel.objectManager.prefix,
				decompressBrotli: (b) => new Uint8Array(brotliDecompressSync(b)),
			});
			exeBasename = install.entrypointWinPath.split('\\').pop() || `${target.appId}.exe`;
			const lastBs = install.entrypointWinPath.lastIndexOf('\\');
			cwdWin = lastBs > 2 ? install.entrypointWinPath.slice(0, lastBs) : 'C:\\';
			const cwdPosix = ntKernel.objectManager.windowsToPosix(cwdWin).replace(/\/+$/, '');
			bundleFiles[exeBasename] = await ntKernel.fs.readFileBytes(install.entrypointVfsPath);
			for (const p of install.filesWritten) {
				if (!/\.(dll|bpl|ocx|fmt|drv|cpl|asi|flt|plg|wll|qts)$/i.test(p)) continue;
				const base = p.split('/').pop().toLowerCase();
				if (HLE_OVERRIDE_DLLS.has(base)) continue;
				dllVfsMap.set(base, p);
				bundleFiles[p.startsWith(`${cwdPosix}/`) ? p.slice(cwdPosix.length + 1) : p.split('/').pop()] = await ntKernel.fs.readFileBytes(p);
			}
			commandLine = `"${install.entrypointWinPath}"`;
		} else {
			const dir = join(repoRoot, 'public/win32-games', target.dir);
			exeBasename = target.exe;
			bundleFiles[target.exe] = new Uint8Array(readFileSync(join(dir, target.exe)));
			for (const [src, name] of target.extra ?? []) {
				const raw = readFileSync(join(dir, src));
				bundleFiles[name] = new Uint8Array(src.endsWith('.gz') ? gunzipSync(raw) : raw);
			}
			cwdWin = `C:\\${target.dir}`;
			commandLine = target.exe;
			bundleArgs = target.args;
		}
	} catch (err) {
		r.status = 'install-fail';
		r.error = String(err?.message ?? err).slice(0, 240);
		return r;
	}

	let phase = 'boot';
	const recent = [];
	const msgBoxes = [];
	const fileDialogs = [];
	const dllMisses = [];
	let shellExecs = 0;
	const hle = new X86HleKernel({
		kernel: ntKernel,
		commandLine,
		compatProfile,
		memoryMb: 64,
		maxMemoryMb: Number(process.env.SWEEP_MAX_MB ?? 192), // win32Runner launches catalog apps with 192
		resolveDllBytes: async (dllName) => {
			const lower = dllName.replace(/^.*[/\\]/, '').toLowerCase();
			if (KNOWN_COMPANIONS.has(lower)) {
				const c = await loadCompanionDll(lower);
				if (c) return c;
			}
			const localPath = dllVfsMap.get(lower) ?? dllVfsMap.get(`${lower}.dll`);
			if (localPath) {
				try {
					return await ntKernel.fs.readFileBytes(localPath);
				} catch {
					// fall through to the OS catalog, as win32Runner does
				}
			}
			for (const profile of [compatProfile, ...(redistributableFallbackProfiles?.(compatProfile, lower) ?? [])]) {
				try {
					const bin = await ensureCatalogBinary(profile, dllName, ntKernel.fs, { preferArch: 'x86' });
					if (bin && bin.resolved.entry.arch === 'x86' && bin.bytes.byteLength >= 64) return bin.bytes;
				} catch {
					// counted below as a miss
				}
			}
			const companion = await loadCompanionDll(lower);
			if (companion) return companion;
			dllMisses.push(lower);
			return null;
		},
		callbacks: {
			onMessageBox: (ev) => {
				msgBoxes.push({ phase, caption: String(ev?.caption ?? '').slice(0, 120), text: String(ev?.text ?? '').slice(0, 400), type: ev?.type ?? 0, before: recent.slice(-14) });
				return 1;
			},
			onFileDialog: (req) => {
				fileDialogs.push({ phase, kind: req?.kind ?? req?.mode ?? 'open', title: req?.title ?? '', filter: String(req?.filter ?? '').slice(0, 120) });
				return null;
			},
			onFontDialog: () => null,
			onColorDialog: () => null,
			onShellExecute: () => {
				shellExecs++;
				return true;
			},
		},
	});

	// ring buffer of the last HLE calls with their EAX, so a MessageBox or crash can be
	// traced to the API that returned something real Windows would not
	const w = hle.win32;
	const nameCache = new Map();
	const nameFor = (thunk) => {
		let n = nameCache.get(thunk);
		if (n) return n;
		const e = w.imports.resolve(thunk) ?? ((thunk & 3) !== 0 ? w.imports.resolve((thunk & ~3) >>> 0) : undefined);
		n = e ? `${resolveApiSetDll(e.dllName.replace(/^.*[/\\]/, '')).toLowerCase().replace(/\.dll$/, '')}!${e.funcName}` : `?0x${(thunk >>> 0).toString(16)}`;
		nameCache.set(thunk, n);
		return n;
	};
	const push = (cpu, thunk) => {
		// the x64 CPU keeps its registers as BigInt
		const raw = cpu.regs?.[0] ?? 0;
		const v = typeof raw === 'bigint' ? raw : BigInt(raw >>> 0);
		const entry = `${nameFor(thunk)}=${v >= 0x10000n ? '0x' + v.toString(16) : v}`;
		recent.push(entry);
		// SWEEP_API=<regex> also logs every matching call, with the phase, into r.trace
		if (apiTrace && apiTrace.test(entry) && r.trace.length < 400) r.trace.push(`${phase} ${entry}`);
		if (recent.length > 80) recent.shift();
	};
	const apiTrace = process.env.SWEEP_API ? new RegExp(process.env.SWEEP_API) : null;
	// SWEEP_TRACE=virtualAlloc,heapAlloc logs those GuestMemory calls (args and result) into r.trace
	r.trace = [];
	for (const m of (process.env.SWEEP_TRACE ?? '').split(',').filter(Boolean)) {
		const orig = hle.mem[m]?.bind(hle.mem);
		if (!orig) continue;
		hle.mem[m] = (...a) => {
			const res = orig(...a);
			if (r.trace.length >= 400) r.trace.splice(100, 1);
			r.trace.push(`${m}(${a.map((x) => (typeof x === 'number' ? '0x' + (x >>> 0).toString(16) : String(x))).join(',')})=0x${(Number(res) >>> 0).toString(16)}`);
			return res;
		};
	}
	const origSync = w.tryDispatchSync.bind(w);
	w.tryDispatchSync = (cpu, thunk) => {
		const ok = origSync(cpu, thunk);
		if (ok) push(cpu, thunk);
		return ok;
	};
	const origDispatch = w.dispatch.bind(w);
	w.dispatch = (cpu, thunk) => {
		if (nameFor(thunk).includes('!ShellExecute')) shellExecs++;
		const res = origDispatch(cpu, thunk);
		if (res && typeof res.then === 'function') return res.then((v) => { push(cpu, thunk); return v; });
		push(cpu, thunk);
		return res;
	};

	try {
		await hle.loadBundle({ exeName: exeBasename, files: bundleFiles, cwd: cwdWin, args: bundleArgs });
	} catch (err) {
		const msg = String(err?.message ?? err);
		r.status = /Invalid DOS magic/.test(msg) ? 'not-pe' : 'load-fail';
		r.error = msg.slice(0, 300);
		r.cause = crashCause(msg);
		finish();
		return r;
	}
	const isConsole = hle.loadedImage?.info?.subsystem === 3;
	r.console = isConsole;

	// top-level means not WS_CHILD: the HLE stores an owned popup's owner (a dialog box's parent
	// window) in parentHwnd, so parentHwnd === 0 alone missed every modal About box
	const topWindows = () => w.getWindowTreeSnapshot().windows.filter((s) => s.visible && (s.parentHwnd === 0 || (s.style & 0x4000_0000) === 0));
	const primaryWin = () => selectPrimaryWin32Window(w.getWindowTreeSnapshot().windows) ?? null;
	let crashed = null;
	let exited = false;

	// runs frames until idle with a visible window, exit, crash or the time limit
	const pump = async (limitMs, { stopWhenIdle = true, minMs = 0 } = {}) => {
		const t = performance.now();
		let idle = 0;
		while (performance.now() - t < limitMs && !crashed && !exited) {
			try {
				const res = await hle.runFrame(4_000_000, 60);
				hle.tickTimers?.();
				if (res.exited || res.halted) {
					exited = true;
					r.exitCode = res.exitCode;
					break;
				}
				const vis = topWindows().length > 0;
				if (stopWhenIdle && performance.now() - t >= minMs && ((w.waitingForMessage && vis) || (isConsole && w.waitingForConsoleInput))) {
					if (++idle >= 3) break;
				}
			} catch (err) {
				crashed = { phase, message: String(err?.message ?? err).slice(0, 300), before: recent.slice(-10), stack: String(err?.stack ?? '').split('\n').slice(1, 6).map((l) => l.trim().replace(/^at /, '').replace(/\(.*\/src\//, '(')) };
				break;
			}
		}
	};

	// boot
	const tRun = performance.now();
	let firstWindowAt = null;
	while (performance.now() - tRun < budgetMs && !crashed && !exited) {
		await pump(250, { stopWhenIdle: false });
		if (firstWindowAt === null && (topWindows().length > 0 || (isConsole && (w.waitingForConsoleInput || (w.stdout?.length ?? 0) > 0)))) firstWindowAt = performance.now();
		if (firstWindowAt !== null && ((w.waitingForMessage && topWindows().length > 0) || (isConsole && w.waitingForConsoleInput))) {
			await pump(600, { stopWhenIdle: false });
			break;
		}
		if (firstWindowAt !== null && performance.now() - firstWindowAt > 4000) break;
	}
	if (firstWindowAt !== null) r.ttfwMs = Math.round(firstWindowAt - t0);
	r.bootMs = Math.round(performance.now() - t0);
	r.idleAtBoot = Boolean(w.waitingForMessage);

	const describe = (s) => s && { title: s.text, className: s.className, w: s.rect.right - s.rect.left, h: s.rect.bottom - s.rect.top };
	// writes the PNG and returns its path with the composite's pixel stats
	const savePng = (snap, suffix) => {
		try {
			const c = renderWindowPng(hle, snap);
			if (!c) return {};
			const file = join(outDir, 'png', `${target.id.replace(/[^\w@.-]/g, '_')}-${suffix}.png`);
			writeFileSync(file, c.png());
			return { png: file, ...canvasStats(c) };
		} catch (err) {
			errors.push(`png ${suffix}: ${err?.message ?? err}`);
			return {};
		}
	};
	const dialogTexts = (s) => {
		const out = [];
		const walk = (n) => {
			for (const k of n.children ?? []) {
				if (k.visible && k.text && k.text.trim()) out.push(k.text.trim().slice(0, 160));
				walk(k);
			}
		};
		walk(s);
		return out.slice(0, 12);
	};

	let primary = primaryWin();
	if (primary) {
		const shot = savePng(primary, 'boot');
		r.png = shot.png;
		r.window = { ...describe(primary), nonBlankPct: shot.nonBlankPct ?? 0, blackPct: shot.blackPct ?? 0, greyPct: shot.greyPct ?? 0, topLevel: topWindows().map(describe).slice(0, 6) };
	}
	const bootDialogs = topWindows().filter((s) => s.className === DLG_CLASS && s.hwnd !== primary?.hwnd);
	if (bootDialogs.length) r.bootDialogs = bootDialogs.map((s) => ({ title: s.text, texts: dialogTexts(s) }));

	const step = async (name, fn) => {
		if (crashed || exited || !primaryWin()) return;
		phase = name;
		const t = performance.now();
		try {
			const info = await fn();
			r.phases[name] = { ms: Math.round(performance.now() - t), ...(info ?? {}) };
		} catch (err) {
			crashed = crashed ?? { phase: name, message: String(err?.message ?? err).slice(0, 300), before: recent.slice(-10) };
		}
		if (crashed && crashed.phase === name) r.phases[name] = { ...(r.phases[name] ?? {}), crashed: true };
	};

	const closeDialogs = async (keep) => {
		for (let i = 0; i < 3; i++) {
			const extra = topWindows().filter((s) => !keep.has(s.hwnd));
			if (extra.length === 0) return;
			for (const d of extra) {
				hle.injectCommand(d.hwnd, i === 0 ? 2 : 1);
				if (i === 2) hle.injectClose(d.hwnd);
			}
			await pump(800, { minMs: 100 });
		}
	};

	const runMenuCommand = async (re, label) => {
		primary = primaryWin();
		const items = primary?.menu?.items ?? [];
		let hit = null;
		for (const { it } of walkMenuItems(items)) {
			if (!it.subItems?.length && it.id > 0 && re.test(cleanMenuText(it.text))) {
				hit = it;
				break;
			}
		}
		if (!hit) return { found: false };
		const before = new Set(topWindows().map((s) => s.hwnd));
		const beforeAll = new Set(w.getWindowTreeSnapshot().windows.map((s) => s.hwnd));
		const mb0 = msgBoxes.length, fd0 = fileDialogs.length;
		hle.injectCommand(primary.hwnd, hit.id);
		await pump(2500, { minMs: 300 });
		const fresh = topWindows().filter((s) => !before.has(s.hwnd));
		const info = { found: true, item: cleanMenuText(hit.text), id: hit.id, msgBoxes: msgBoxes.length - mb0, fileDialogs: fileDialogs.length - fd0 };
		// what the command did when nothing visible came of it, to trace the class to an API
		if (!fresh.length && info.msgBoxes === 0 && info.fileDialogs === 0) {
			info.calls = recent.slice(-24);
			// windows the command created that are not visible top-level ones (hidden, or parented)
			info.hiddenNew = w.getWindowTreeSnapshot().windows.filter((s) => !beforeAll.has(s.hwnd)).slice(0, 6).map((s) => ({ cls: s.className, title: s.title, parent: s.parentHwnd, visible: s.visible }));
		}
		if (fresh.length) {
			const d = fresh[0];
			const shot = savePng(d, label);
			info.window = { ...describe(d), nonBlankPct: shot.nonBlankPct, texts: dialogTexts(d) };
			info.png = shot.png;
		}
		await closeDialogs(before);
		return info;
	};

	await step('menus', async () => {
		primary = primaryWin();
		const menu = primary?.menu;
		if (!menu?.items?.length) return { count: 0 };
		let opened = 0;
		for (let i = 0; i < menu.items.length && i < 12; i++) {
			const it = menu.items[i];
			if (!it.subMenu) continue;
			await w.handleMenuOpen(primary.hwnd, menu.hmenu, it.subMenu, i);
			await pump(300, { minMs: 30 });
			opened++;
			if (crashed || exited) break;
		}
		return { count: menu.items.length, opened, labels: menu.items.map((x) => cleanMenuText(x.text)).slice(0, 12) };
	});
	await step('about', () => runMenuCommand(/^about\b|\babout\b/i, 'about'));
	await step('open', () => runMenuCommand(/^open(\b|\.\.\.)|^open$/i, 'open'));
	await step('resize', async () => {
		primary = primaryWin();
		const ww = primary.rect.right - primary.rect.left, hh = primary.rect.bottom - primary.rect.top;
		await hle.resizeWindow(primary.hwnd, ww + 160, hh + 100);
		await pump(1200, { minMs: 200 });
		const after = primaryWin();
		const info = { from: [ww, hh], to: after ? [after.rect.right - after.rect.left, after.rect.bottom - after.rect.top] : null };
		if (after) Object.assign(info, savePng(after, 'resize'));
		return info;
	});
	// close the app the way the title bar X does: errors on the way out (saving settings,
	// closing registry keys) only show up here
	const exitedBeforeClose = exited;
	await step('close', async () => {
		primary = primaryWin();
		const mb0 = msgBoxes.length;
		hle.injectClose(primary.hwnd);
		await pump(2500, { stopWhenIdle: false });
		return { exited, msgBoxes: msgBoxes.length - mb0, windowsLeft: topWindows().length };
	});

	r.runMs = Math.round(performance.now() - tRun);
	if (crashed) {
		r.status = firstWindowAt !== null ? 'crash-after-window' : 'crash';
		r.crash = crashed;
		r.cause = crashCause(crashed.message);
	} else if (firstWindowAt !== null) {
		r.status = isConsole ? 'console' : exitedBeforeClose ? 'window-then-exit' : 'window';
	} else if (exited && shellExecs > 0) {
		r.status = 'delegated';
	} else if (exited) {
		r.status = 'exit-no-window';
		r.lastCalls = recent.slice(-40);
	} else if (w.waitingForMessage) {
		r.status = 'idle-no-window';
		r.lastCalls = recent.slice(-40);
	} else {
		r.status = 'stuck';
		r.stuckAt = recent.slice(-10);
	}
	finish();
	return r;

	function finish() {
		r.msgBoxes = msgBoxes.slice(0, 12);
		r.fileDialogs = fileDialogs.slice(0, 6);
		r.fallbacks = [...new Set(fallbacks)];
		r.com = comActivations;
		r.errors = errors.slice(0, 20);
		r.dllMisses = [...new Set(dllMisses)];
		// every export the guest bound to an HLE thunk (all loaded modules), for the import
		// count column of the gap table
		r.hleImports = w.imports.list().map((e) => `${resolveApiSetDll(e.dllName.replace(/^.*[/\\]/, '')).toLowerCase().replace(/\.dll$/, '')}!${e.ordinal !== null && !e.funcName ? `Ordinal#${e.ordinal}` : e.funcName}`);
	}
}

// satellite resource DLLs (mfc42loc.dll, k-meleonen-.dll, vcl60.en-u) are looked up with
// LoadLibrary and their absence is normal on an English install
const RESOURCE_PROBE_DLL = /(loc\.dll|en-\.dll|\.en-u|\.en-us)$/i;

// --- parent: schedule, aggregate, report ------------------------------------------------

function classify(r) {
	const classes = [];
	if (r.status === 'install-fail' || r.status === 'load-fail' || r.status === 'not-pe') classes.push(`load:${r.cause?.kind ?? r.status}`);
	if (r.cause) classes.push(`crash:${r.cause.kind}${r.cause.fn ? ':' + r.cause.fn : ''}`);
	if (r.status === 'timeout') classes.push('hang:timeout');
	if (r.status === 'stuck') classes.push('hang:stuck');
	if (r.status === 'idle-no-window' || r.status === 'exit-no-window') classes.push(`nowindow:${r.status}`);
	for (const m of r.msgBoxes ?? []) classes.push(`msgbox:${m.phase}`);
	if (r.window && r.window.nonBlankPct < 0.5 && !r.console) classes.push('visual:blank');
	if (r.window && r.window.blackPct > 60) classes.push('visual:black');
	if (r.phases?.about?.found && !r.phases.about.window && !r.phases.about.msgBoxes) classes.push('about:nothing-opened');
	if (r.phases?.open?.found && !r.phases.open.fileDialogs && !r.phases.open.window) classes.push('open:no-file-dialog');
	if (r.dllMisses?.some((d) => !RESOURCE_PROBE_DLL.test(d))) classes.push('load:dll-miss');
	return classes;
}

function isClean(r) {
	return ['window', 'console'].includes(r.status) && !(r.msgBoxes?.length) && !(r.window && r.window.nonBlankPct < 0.5 && !r.console);
}

function bucket(r) {
	if (['crash', 'crash-after-window', 'timeout', 'load-fail', 'install-fail', 'not-pe', 'stuck'].includes(r.status)) return 'crashing';
	if (r.msgBoxes?.length) return 'error-dialogs';
	if (!r.window && !r.console) return 'no-window';
	if (r.window && r.window.nonBlankPct < 0.5 && !r.console) return 'blank';
	return 'clean';
}

function decodePngRgba(buf) {
	let pos = 8, w = 0, h = 0;
	const idat = [];
	while (pos < buf.length) {
		const len = buf.readUInt32BE(pos);
		const type = buf.toString('ascii', pos + 4, pos + 8);
		if (type === 'IHDR') { w = buf.readUInt32BE(pos + 8); h = buf.readUInt32BE(pos + 12); }
		else if (type === 'IDAT') idat.push(buf.subarray(pos + 8, pos + 8 + len));
		else if (type === 'IEND') break;
		pos += 12 + len;
	}
	const raw = require_inflate(Buffer.concat(idat));
	const out = new Uint8Array(w * h * 4);
	for (let y = 0; y < h; y++) out.set(raw.subarray(y * (w * 4 + 1) + 1, (y + 1) * (w * 4 + 1)), y * w * 4);
	return { w, h, rgba: out };
}
let require_inflate;

async function buildGrid(results, outDir) {
	const { inflateSync } = await import('node:zlib');
	require_inflate = (b) => new Uint8Array(inflateSync(b));
	const tw = 320, th = 240, lab = 22, cols = 8;
	const rows = Math.ceil(results.length / cols);
	const c = new Canvas(cols * tw, rows * (th + lab), [40, 40, 40]);
	results.forEach((r, i) => {
		const x = (i % cols) * tw, y = Math.floor(i / cols) * (th + lab);
		const b = bucket(r);
		const color = { clean: [40, 140, 60], 'error-dialogs': [200, 140, 0], crashing: [190, 30, 30], blank: [110, 110, 110], 'no-window': [80, 80, 160] }[b];
		c.rect(x, y + th, tw, lab, color);
		c.text(r.id, x + 3, y + th + 3, [255, 255, 255], tw - 6);
		c.text(`${r.status} ${r.window ? r.window.w + 'X' + r.window.h : ''} ${r.ttfwMs != null ? (r.ttfwMs / 1000).toFixed(1) + 'S' : ''}`, x + 3, y + th + 12, [255, 255, 255], tw - 6);
		if (!r.png || !existsSync(r.png)) return;
		try {
			const img = decodePngRgba(readFileSync(r.png));
			const s = Math.min(1, (tw - 4) / img.w, (th - 4) / img.h);
			c.blitScaled(img.rgba, img.w, img.h, x + 2, y + 2, Math.max(1, Math.round(img.w * s)), Math.max(1, Math.round(img.h * s)));
		} catch {
			// unreadable PNG: the tile keeps its label
		}
	});
	const file = join(outDir, 'grid.png');
	writeFileSync(file, c.png());
	return file;
}

async function main() {
	const childArg = args.find((a) => a.startsWith('--child='));
	if (childArg) {
		const payload = JSON.parse(Buffer.from(childArg.slice(8), 'base64').toString('utf8'));
		const { target, budgetMs, outDir } = payload;
		srcRoot = payload.srcRoot;
		cacheDir = payload.cacheDir;
		withHives = Boolean(payload.withHives);
		process.on('unhandledRejection', () => {});
		const r = await runChild(target, budgetMs, outDir);
		process.send(r, () => process.exit(0));
		return;
	}
	const onlyApps = argValue('apps', '') ? new Set(argValue('apps', '').split(',')) : null;
	const jobs = Number(argValue('jobs', '4'));
	const budgetMs = Number(argValue('budget-ms', '15000'));
	const outDir = resolve(expandHome(argValue('out', join(repoRoot, '.parity/win32-sweep'))));
	mkdirSync(join(outDir, 'png'), { recursive: true });
	const targets = enumerateTargets(onlyApps, argValue('versions', 'best') === 'all');
	const load0 = loadavg()[0];
	process.stderr.write(`sweep: ${targets.length} targets, ${jobs} jobs, budget ${budgetMs} ms, load ${load0.toFixed(1)}\n`);
	const results = [];
	let next = 0;
	const t0 = Date.now();
	const runOne = (target) =>
		new Promise((done) => {
			const payload = Buffer.from(JSON.stringify({ target, budgetMs, outDir, srcRoot, cacheDir, withHives })).toString('base64');
			const child = fork(import.meta.filename, [`--child=${payload}`], { execArgv: ['--max-old-space-size=4096', '--disable-warning=ExperimentalWarning'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
			let result = null;
			let stderr = '';
			child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
			child.on('message', (m) => { result = m; });
			const killer = setTimeout(() => child.kill('SIGKILL'), budgetMs + 45_000);
			child.on('exit', (code, sig) => {
				clearTimeout(killer);
				done(result ?? { id: target.id, appId: target.appId, osId: target.osId, status: sig === 'SIGKILL' ? 'timeout' : 'child-died', error: stderr.slice(-400), exitCode: code });
			});
		});
	await Promise.all(
		Array.from({ length: Math.min(jobs, targets.length) }, async () => {
			while (next < targets.length) {
				const t = targets[next++];
				const r = await runOne(t);
				r.classes = classify(r);
				r.bucket = bucket(r);
				results.push(r);
				process.stderr.write(`[${results.length}/${targets.length}] ${t.id}: ${r.bucket} ${r.status}${r.msgBoxes?.length ? ' msgbox="' + r.msgBoxes[0].text.slice(0, 80).replace(/\s+/g, ' ') + '"' : ''}${r.crash ? ' ' + r.crash.message.slice(0, 100) : ''}\n`);
			}
		}),
	);
	results.sort((a, b) => a.id.localeCompare(b.id));
	const summary = { at: new Date().toISOString(), wallMs: Date.now() - t0, loadStart: load0, loadEnd: loadavg()[0], buckets: {}, classes: {} };
	for (const r of results) {
		summary.buckets[r.bucket] = (summary.buckets[r.bucket] ?? 0) + 1;
		for (const c of new Set(r.classes)) (summary.classes[c] ??= []).push(r.id);
	}
	// gap table: each HLE import with the number of targets that bind it, and the targets whose
	// call to it ended in a catalog fallback instead of a handler
	const imports = new Map();
	for (const r of results) {
		for (const k of new Set(r.hleImports ?? [])) {
			const e = imports.get(k) ?? { importedBy: 0, fellBack: [] };
			e.importedBy++;
			imports.set(k, e);
		}
		for (const f of r.fallbacks ?? []) {
			const m = /^\[win32-fallback\] ([\w.-]+!\S+?)(?:@\d+)? \(([\w-]+)/.exec(f) ?? /^([\w.-]+!\S+?)(?:@\d+)? \(([\w-]+)/.exec(f);
			if (!m) continue;
			const e = imports.get(m[1]) ?? { importedBy: 0, fellBack: [] };
			e.category = m[2];
			if (!e.fellBack.includes(r.appId)) e.fellBack.push(r.appId);
			imports.set(m[1], e);
		}
	}
	summary.gaps = [...imports].filter(([, e]) => e.fellBack.length > 0 && !/^noop-/.test(e.category ?? '')).sort((a, b) => b[1].fellBack.length - a[1].fellBack.length || b[1].importedBy - a[1].importedBy).map(([k, e]) => ({ api: k, ...e }));
	summary.importCount = imports.size;
	writeFileSync(join(outDir, 'results.json'), JSON.stringify({ summary, results }, null, 1));
	const grid = await buildGrid(results, outDir);
	console.log(`\n${results.length} targets in ${(summary.wallMs / 1000).toFixed(0)} s (load ${load0.toFixed(1)} -> ${summary.loadEnd.toFixed(1)})`);
	console.log(Object.entries(summary.buckets).map(([k, v]) => `${k}=${v}`).join('  '));
	console.log('\nclasses:');
	for (const [c, ids] of Object.entries(summary.classes).sort((a, b) => b[1].length - a[1].length)) console.log(`  ${String(ids.length).padStart(3)}  ${c}  ${ids.slice(0, 8).join(',')}${ids.length > 8 ? ',...' : ''}`);
	console.log(`\nfallback gaps (${summary.gaps.length} of ${summary.importCount} bound imports, noop fallbacks left out):`);
	for (const g of summary.gaps.slice(0, 40)) console.log(`  ${String(g.fellBack.length).padStart(3)} apps  ${String(g.importedBy).padStart(3)} bind  ${g.api} (${g.category})`);
	const cmp = argValue('compare', '');
	if (cmp && existsSync(cmp)) {
		const prev = new Map(JSON.parse(readFileSync(cmp, 'utf8')).results.map((r) => [r.id, r]));
		console.log('\nchanged:');
		for (const r of results) {
			const p = prev.get(r.id);
			if (p && p.bucket !== r.bucket) console.log(`  ${r.id}: ${p.bucket} -> ${r.bucket}`);
		}
	}
	console.log(`\nresults: ${join(outDir, 'results.json')}\ngrid: ${grid}`);
}

await main();
