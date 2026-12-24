#!/usr/bin/env node
// Resumes scratch/ide-open.hle1 (<1s) and captures MODEL, TEST, PLUGINS, and VIEW ribbon tabs,
// saving scratch/ide-view-tab.hle1 so we can click Explorer, Properties, Output, Command Bar,
// Asset Manager, Toolbox, etc. on the VIEW tab.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { NtKernel } = await import('../src/nt/ntoskrnl.ts');
const { X86HleKernel } = await import('../src/nt/x86hle/runner.ts');
const { createDefaultWinNetTransport } = await import('../src/nt/x86hle/winNet.ts');
const { decodeHleSnapshot, restoreX86HleSnapshot, saveX86HleSnapshot, encodeHleSnapshot } = await import('../src/nt/x86hle/hleSnapshot.ts');

const OUT_DIR = '.studio-verify';
const SCRATCH_DIR = '/home/dev/.gemini/antigravity/brain/8c3779f7-de9e-4b81-8cb2-05b7362da03e/scratch';

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user', '/etc']);
	const norm = (p) => {
		const s = String(p || '/').replace(/\\/g, '/').replace(/\/+/g, '/').toLowerCase();
		return s.length > 1 && s.endsWith('/') ? s.slice(0, -1) : s || '/';
	};
	return {
		async exists(p) { const np = norm(p); return dirs.has(np) || files.has(np); },
		async isDirectory(p) { return dirs.has(norm(p)); },
		async stat(p) {
			const np = norm(p);
			if (dirs.has(np)) return { type: 'dir', isDirectory: true, isFile: false, size: 0, mtime: 0 };
			const b = files.get(np);
			if (b) return { type: 'file', isDirectory: false, isFile: true, size: b.byteLength, mtime: 0 };
			throw Object.assign(new Error(`ENOENT: ${np}`), { code: 'ENOENT' });
		},
		async mkdir(p) { let cur = ''; for (const part of norm(p).split('/').filter(Boolean)) { cur += '/' + part; dirs.add(cur); } },
		async readdir() { return []; },
		async readFileBytes(p) { const b = files.get(norm(p)); if (!b) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' }); return new Uint8Array(b); },
		async readFile(p) { return new TextDecoder().decode(await this.readFileBytes(p)); },
		async writeFileBytes(p, data) { const np = norm(p); const idx = np.lastIndexOf('/'); if (idx > 0) await this.mkdir(np.slice(0, idx)); files.set(np, new Uint8Array(data)); },
		async writeFile(p, text) { await this.writeFileBytes(p, new TextEncoder().encode(String(text))); },
		async unlink(p) { files.delete(norm(p)); },
		async rmdir(p) { dirs.delete(norm(p)); },
		async rename() {},
	};
}

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
	let c = i;
	for (let b = 0; b < 8; b++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	CRC_TABLE[i] = c >>> 0;
}
function crc32(buf) {
	let c = 0xffffffff;
	for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
	const t = Buffer.from(type, 'ascii');
	const len = Buffer.alloc(4);
	len.writeUInt32BE(data.length, 0);
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
	return Buffer.concat([len, t, data, crc]);
}
function encodeRgbaPng(width, height, rgba) {
	const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8;
	ihdr[9] = 6;
	const stride = width * 4;
	const raw = Buffer.alloc((stride + 1) * height);
	for (let y = 0; y < height; y++) {
		raw[y * (stride + 1)] = 0;
		raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
	}
	return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw, { level: 6 })), pngChunk('IEND', Buffer.alloc(0))]);
}
function countNonWhite(rgba) {
	let n = 0;
	for (let i = 0; i < rgba.length; i += 64) {
		if (rgba[i + 3] > 0 && (rgba[i] < 245 || rgba[i + 1] < 245 || rgba[i + 2] < 245)) n++;
	}
	return n;
}
function compositeMain(k) {
	const rootWin = k.getWindowTreeSnapshot().windows.find((w) => w.hwnd === 0x10024);
	if (!rootWin) return null;
	const rootFb = k.getWindowFramebuffer(rootWin.hwnd);
	if (!rootFb) return null;
	const W = rootFb.width, H = rootFb.height;
	const out = new Uint8Array(rootFb.rgba);
	function blitChild(w, offX, offY) {
		if (!w.visible) return;
		const cx = offX + w.rect.left, cy = offY + w.rect.top;
		const fb = k.getWindowFramebuffer(w.hwnd);
		if (fb && fb.width > 0 && fb.height > 0 && countNonWhite(fb.rgba) > 0) {
			for (let y = 0; y < fb.height; y++) {
				const dy = cy + y;
				if (dy < 0 || dy >= H) continue;
				for (let x = 0; x < fb.width; x++) {
					const dx = cx + x;
					if (dx < 0 || dx >= W) continue;
					const si = (y * fb.width + x) * 4;
					const a = fb.rgba[si + 3];
					if (a === 0) continue;
					const di = (dy * W + dx) * 4;
					out[di] = fb.rgba[si]; out[di + 1] = fb.rgba[si + 1]; out[di + 2] = fb.rgba[si + 2]; out[di + 3] = 255;
				}
			}
		}
		for (const c of w.children || []) blitChild(c, cx, cy);
	}
	for (const c of rootWin.children || []) blitChild(c, 0, 0);
	return { width: W, height: H, rgba: out };
}

const raw = fs.readFileSync(`${SCRATCH_DIR}/ide-open.hle1`);
const snap = decodeHleSnapshot(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
const nt = new NtKernel(createMemoryFs());
await nt.init();

const k = new X86HleKernel({
	kernel: nt,
	compatProfile: 'win10',
	jitTiering: 'interp-only',
	memoryMb: 256,
	maxMemoryMb: 1024,
	netTransport: createDefaultWinNetTransport(),
	callbacks: { onMessageBox: () => 1 },
});
await k.win32.gdi.fontsReady();
restoreX86HleSnapshot(k, snap, { queueActivation: true, emitCallbacks: false });

const loop = k.stepLoop({
	maxInstructionsPerFrame: 2_000_000,
	maxWallMs: 250,
	frameIntervalMs: 1,
	onError: (e) => console.error('[ERR]', e),
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const click = async (hwnd, x, y) => {
	k.injectMouseEvent(hwnd, 'move', x, y, 0);
	k.injectMouseEvent(hwnd, 'ldown', x, y, 1);
	await sleep(80);
	k.injectMouseEvent(hwnd, 'lup', x, y, 0);
};

// Wait for idle first
for (let i = 0; i < 15; i++) {
	await sleep(1000);
	if ((k.cpu.eip >>> 0) === 0xf10003e0) break;
}

const tabs = [
	['ribbon-model', 315, 13],
	['ribbon-test', 375, 13],
	['ribbon-plugins', 495, 13],
	['ribbon-view', 432, 13],
];

for (const [name, x, y] of tabs) {
	console.log(`Clicking ${name} at (${x}, ${y})`);
	await click(0x10024, x, y);
	await sleep(4500);
	const comp = compositeMain(k);
	if (comp) {
		fs.writeFileSync(`${OUT_DIR}/layout-${name}.png`, encodeRgbaPng(comp.width, comp.height, comp.rgba));
		console.log(`Saved ${OUT_DIR}/layout-${name}.png`);
	}
}

loop.stop();
fs.writeFileSync(`${SCRATCH_DIR}/ide-view-tab.hle1`, encodeHleSnapshot(saveX86HleSnapshot(k)));
console.log('Saved scratch/ide-view-tab.hle1');
process.exit(0);
