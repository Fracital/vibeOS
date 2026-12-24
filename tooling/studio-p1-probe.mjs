#!/usr/bin/env node
// Priority 1 probe:
// 1) Tests LoadLibraryW("libEGL") -> 0 (ERROR_MOD_NOT_FOUND) on real RobloxStudioBeta.exe
// 2) Logs all LoadLibrary(EGL/GL/D3D) calls, all Qt/FLog OutputDebugString lines, and all outbound
//    hostnames/URLs (getaddrinfo, WinHttp, WinInet, Qt5Network) during post-login StartPage load.
// 3) Forces guest clock advancement past 1 ms so StartPageMain.qml StackViewTransition finishes,
//    then captures .studio-verify/startpage-no-libegl.png.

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
const { decodeHleSnapshot, restoreX86HleSnapshot } = await import('../src/nt/x86hle/hleSnapshot.ts');
const { deliverRobloxStudioAuthCallback } = await import('../src/nt/x86hle/robloxAuthPipe.ts');

const STAGE_DIR = '/home/dev/.cache/vibeos-roblox-studio/stage';
const SNAP_DIR = 'public/app-bundles/roblox-studio/menu-snapshot';
const OUT_DIR = '.studio-verify';
fs.mkdirSync(OUT_DIR, { recursive: true });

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
		async readdir(p) {
			const np = norm(p);
			const prefix = np === '/' ? '/' : np + '/';
			const out = new Set();
			for (const d of dirs) if (d.startsWith(prefix)) { const r = d.slice(prefix.length); if (r && !r.includes('/')) out.add(r); }
			for (const f of files.keys()) if (f.startsWith(prefix)) { const r = f.slice(prefix.length); if (r && !r.includes('/')) out.add(r); }
			return [...out];
		},
		async readFileBytes(p) { const b = files.get(norm(p)); if (!b) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' }); return new Uint8Array(b); },
		async readFile(p) { return new TextDecoder().decode(await this.readFileBytes(p)); },
		async writeFileBytes(p, data) { const np = norm(p); const idx = np.lastIndexOf('/'); if (idx > 0) await this.mkdir(np.slice(0, idx)); files.set(np, new Uint8Array(data)); },
		async writeFile(p, text) { await this.writeFileBytes(p, new TextEncoder().encode(String(text))); },
		async unlink(p) { files.delete(norm(p)); },
		async rmdir(p) { dirs.delete(norm(p)); },
		async rename() {},
	};
}

async function mountStageDir(nt, cwdPosix) {
	const addFile = async (diskPath, relDest) => {
		if (!fs.existsSync(diskPath)) return;
		const posixPath = /^[A-Za-z]:[\\/]/.test(relDest)
			? nt.objectManager.windowsToPosix(relDest)
			: `${cwdPosix}/${relDest.replace(/\\/g, '/').replace(/^\/+/, '')}`;
		await nt.fs.writeFileBytes(posixPath, fs.readFileSync(diskPath));
	};
	const addDir = async (relDir) => {
		const root = path.join(STAGE_DIR, relDir);
		if (!fs.existsSync(root)) return;
		const walk = async (d, prefix) => {
			for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
				const full = path.join(d, entry.name);
				const r = `${prefix}/${entry.name}`;
				if (entry.isDirectory()) await walk(full, r);
				else if (entry.isFile()) await addFile(full, r);
			}
		};
		await walk(root, relDir);
	};
	for (const f of ['AppSettings.xml', 'GlobalSettings_13.xml', 'RobloxStudioRibbon.xml', 'ReflectionMetadata.xml']) {
		await addFile(path.join(STAGE_DIR, f), f);
	}
	await addFile(path.join(STAGE_DIR, 'GlobalSettings_13.xml'), 'C:\\Users\\user\\AppData\\Local\\Roblox\\GlobalSettings_13.xml');
	for (const d of ['Qml', 'ssl', 'Places', 'Plugins', 'ClientSettings', 'ApplicationConfig', 'content', 'PlatformContent', 'shaders']) {
		await addDir(d);
	}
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

const manifest = JSON.parse(fs.readFileSync(SNAP_DIR + '/studio-menu.manifest.json', 'utf8'));
const raw = Buffer.concat(manifest.chunks.map((c) => zlib.gunzipSync(fs.readFileSync(SNAP_DIR + '/' + c.name))));
const snap = decodeHleSnapshot(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
const nt = new NtKernel(createMemoryFs());
await nt.init();
await mountStageDir(nt, nt.objectManager.windowsToPosix('C:\\RobloxStudio').replace(/\/+$/, ''));

const seenHosts = new Set();
const baseNet = createDefaultWinNetTransport();
const net = {
	...baseNet,
	openStream(host, port, kind) {
		const key = `${kind}://${host}:${port}`;
		if (!seenHosts.has(key)) {
			seenHosts.add(key);
			console.log(`[NET STREAM] ${key}`);
		}
		return baseNet.openStream(host, port, kind);
	},
	fetch(req) {
		console.log(`[NET FETCH] ${req.method || 'GET'} ${req.url}`);
		return baseNet.fetch(req);
	},
};

let sawTopBar = false;
const k = new X86HleKernel({
	kernel: nt,
	jitTiering: 'interp-only',
	memoryMb: 256,
	maxMemoryMb: 1024,
	netTransport: net,
	callbacks: {
		onFramebufferUpdate(hwnd, width, height, rgba) {
			if (hwnd === 0x10024 && countNonWhite(rgba) > 500 && !sawTopBar) {
				sawTopBar = true;
				console.log(`[FB] 0x10024 painted topbar`);
			}
			if (hwnd === 0x10074 && sawTopBar) {
				console.log(`[FB] 0x10074 ${width}x${height} nonWhite=${countNonWhite(rgba)}`);
			}
		},
		onShellExecute(req) {
			if (/oauth\/v1\/authorize/i.test(req.file || '')) {
				const parsed = new URL(req.file);
				fetch(`${parsed.origin}/oauth/v1/authorizations`, {
					method: 'POST',
					headers: { 'Content-Type': 'text/plain' },
					body: JSON.stringify(Object.fromEntries(parsed.searchParams)),
					redirect: 'manual',
				})
					.then(async (res) => {
						const loc = res.headers.get('location') || (await res.json().catch(() => null))?.location || '';
						if (loc) deliverRobloxStudioAuthCallback(k, loc);
					})
					.catch((e) => console.error('[OAuth err]', e));
			}
			return true;
		},
		onMessageBox: () => 1,
	},
});
restoreX86HleSnapshot(k, snap, { queueActivation: true, emitCallbacks: false });

const origDispatch = k.win32.dispatch.bind(k.win32);
const seenHttpUrls = new Set();
k.win32.dispatch = async function (cpu, thunkAddr) {
	const entry = k.imports.resolve(thunkAddr);
	if (entry) {
		const fn = entry.funcName;
		if (fn === 'OutputDebugStringA' || fn === 'OutputDebugStringW') {
			const a0 = k.mem.readU32(cpu.regs[4] + 4);
			if (a0) {
				const s = (fn.endsWith('W') ? k.mem.readWString(a0) : k.mem.readCString(a0)).trim();
				if (s) console.log(`[DBG] ${s.slice(0, 220)}`);
			}
		} else if (/^LoadLibrary/i.test(fn)) {
			const a0 = k.mem.readU32(cpu.regs[4] + 4);
			const name = a0 ? (fn.endsWith('W') ? k.mem.readWString(a0) : k.mem.readCString(a0)) : '';
			const ret = await origDispatch(cpu, thunkAddr);
			if (/egl|gles|opengl|d3d|angle|vulkan|mesa|swift/i.test(name)) {
				console.log(`[LOADLIB] ${fn}("${name}") => eax=0x${(cpu.regs[0] >>> 0).toString(16)} lastErr=${k.mem.getLastError()}`);
			}
			return ret;
		} else if (/^(WinHttpOpenRequest|HttpOpenRequest|InternetOpenUrl)/i.test(fn)) {
			const a1 = k.mem.readU32(cpu.regs[4] + 8);
			const a2 = k.mem.readU32(cpu.regs[4] + 12);
			const p = a2 ? (fn.endsWith('W') ? k.mem.readWString(a2) : k.mem.readCString(a2)) : (a1 ? (fn.endsWith('W') ? k.mem.readWString(a1) : k.mem.readCString(a1)) : '');
			if (p && !seenHttpUrls.has(p)) {
				seenHttpUrls.add(p);
				console.log(`[HTTP] ${fn} "${p}"`);
			}
		} else if (fn === 'getaddrinfo' || fn === 'GetAddrInfoW') {
			const a0 = k.mem.readU32(cpu.regs[4] + 4);
			if (a0) {
				const h = fn.endsWith('W') ? k.mem.readWString(a0) : k.mem.readCString(a0);
				if (!seenHosts.has('dns:' + h)) {
					seenHosts.add('dns:' + h);
					console.log(`[DNS] ${h}`);
				}
			}
		}
	}
	return origDispatch(cpu, thunkAddr);
};

const loop = k.stepLoop({
	maxInstructionsPerFrame: 2_000_000,
	maxWallMs: 250,
	frameIntervalMs: 1,
	onError: (e) => console.error('[ERR]', e),
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(800);
k.injectMouseEvent(0x10078, 'move', 183, 121, 0);
k.injectMouseEvent(0x10078, 'ldown', 183, 121, 1);
await sleep(80);
k.injectMouseEvent(0x10078, 'lup', 183, 121, 0);

const t0 = Date.now();
for (let i = 0; i < 60 && !sawTopBar; i++) {
	await sleep(3000);
	console.log(`[wait ${((Date.now() - t0) / 1000).toFixed(0)}s] insns=${k.cpu.instructionCount}`);
}
// Wait 20s more for all StartPage HTTP requests and QQuickView repaint
await sleep(20000);
loop.stop();

const fb74 = k.getWindowFramebuffer(0x10074);
if (fb74) {
	fs.writeFileSync(`${OUT_DIR}/startpage-no-libegl.png`, encodeRgbaPng(fb74.width, fb74.height, fb74.rgba));
	console.log(`Saved ${OUT_DIR}/startpage-no-libegl.png (${fb74.width}x${fb74.height}, nw=${countNonWhite(fb74.rgba)})`);
}
process.exit(0);
