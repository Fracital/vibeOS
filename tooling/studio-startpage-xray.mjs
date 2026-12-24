#!/usr/bin/env node
// Deep X-ray diagnostic for post-login Roblox Studio Start Page rendering.
// Mounts stage files into nt.fs, drives automatic OAuth login, injects Qt scenegraph
// logging env vars, traces post-login Win32/Qt calls, and dumps window states + PNGs.
//
// Usage: /home/dev/.local/opt/node/bin/node --experimental-transform-types tooling/studio-startpage-xray.mjs [--ms=25000]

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
const { deliverRobloxStudioAuthCallback } = await import('../src/nt/x86hle/robloxAuthPipe.ts');

const STAGE_DIR = '/home/dev/.cache/vibeos-roblox-studio/stage';
const SNAP_DIR = 'public/app-bundles/roblox-studio/menu-snapshot';
const durationMs = Number((process.argv.find((a) => a.startsWith('--ms=')) || '--ms=25000').slice(5));

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user', '/etc']);
	const norm = (p) => {
		const s = String(p || '/').replace(/\\/g, '/').replace(/\/+/g, '/').toLowerCase();
		return s.length > 1 && s.endsWith('/') ? s.slice(0, -1) : s || '/';
	};
	return {
		async exists(p) {
			const np = norm(p);
			return dirs.has(np) || files.has(np);
		},
		async isDirectory(p) {
			return dirs.has(norm(p));
		},
		async stat(p) {
			const np = norm(p);
			if (dirs.has(np)) return { type: 'dir', isDirectory: true, isFile: false, size: 0, mtime: 0 };
			const b = files.get(np);
			if (b) return { type: 'file', isDirectory: false, isFile: true, size: b.byteLength, mtime: 0 };
			throw Object.assign(new Error(`ENOENT: ${np}`), { code: 'ENOENT' });
		},
		async mkdir(p) {
			const parts = norm(p).split('/').filter(Boolean);
			let cur = '';
			for (const part of parts) {
				cur += '/' + part;
				dirs.add(cur);
			}
		},
		async readdir(p) {
			const np = norm(p);
			const prefix = np === '/' ? '/' : np + '/';
			const out = new Set();
			for (const d of dirs) {
				if (d.startsWith(prefix)) {
					const rest = d.slice(prefix.length);
					if (rest && !rest.includes('/')) out.add(rest);
				}
			}
			for (const f of files.keys()) {
				if (f.startsWith(prefix)) {
					const rest = f.slice(prefix.length);
					if (rest && !rest.includes('/')) out.add(rest);
				}
			}
			return [...out];
		},
		async readFileBytes(p) {
			const b = files.get(norm(p));
			if (!b) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
			return new Uint8Array(b);
		},
		async readFile(p) {
			return new TextDecoder().decode(await this.readFileBytes(p));
		},
		async writeFileBytes(p, data) {
			const np = norm(p);
			const idx = np.lastIndexOf('/');
			if (idx > 0) await this.mkdir(np.slice(0, idx));
			files.set(np, new Uint8Array(data));
		},
		async writeFile(p, text) {
			await this.writeFileBytes(p, new TextEncoder().encode(String(text)));
		},
		async unlink(p) {
			files.delete(norm(p));
		},
		async rmdir(p) {
			dirs.delete(norm(p));
		},
		async rename(a, b) {
			const na = norm(a);
			const nb = norm(b);
			const data = files.get(na);
			if (data) {
				files.set(nb, data);
				files.delete(na);
			}
		},
	};
}

async function mountStageDir(nt, cwdPosix) {
	let count = 0;
	const addFile = async (diskPath, relDest) => {
		if (!fs.existsSync(diskPath)) return;
		const posixPath = /^[A-Za-z]:[\\/]/.test(relDest)
			? nt.objectManager.windowsToPosix(relDest)
			: `${cwdPosix}/${relDest.replace(/\\/g, '/').replace(/^\/+/, '')}`;
		await nt.fs.writeFileBytes(posixPath, fs.readFileSync(diskPath));
		count++;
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
	for (const f of [
		'AppSettings.xml',
		'GlobalSettings_13.xml',
		'RobloxStudioRibbon.xml',
		'ReflectionMetadata.xml',
	]) {
		await addFile(path.join(STAGE_DIR, f), f);
	}
	await addFile(
		path.join(STAGE_DIR, 'GlobalSettings_13.xml'),
		'C:\\Users\\user\\AppData\\Local\\Roblox\\GlobalSettings_13.xml',
	);
	for (const d of ['Qml', 'ssl', 'Places', 'Plugins', 'ClientSettings', 'ApplicationConfig', 'content', 'PlatformContent']) {
		await addDir(d);
	}
	return count;
}

const manifest = JSON.parse(fs.readFileSync(SNAP_DIR + '/studio-menu.manifest.json', 'utf8'));
const chunks = manifest.chunks.map((c) => zlib.gunzipSync(fs.readFileSync(SNAP_DIR + '/' + c.name)));
const raw = Buffer.concat(chunks);
const snap = decodeHleSnapshot(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));

const nt = new NtKernel(createMemoryFs());
await nt.init();
const cwdPosix = nt.objectManager.windowsToPosix('C:\\RobloxStudio').replace(/\/+$/, '');
const mounted = await mountStageDir(nt, cwdPosix);
console.log(`Mounted ${mounted} staged files into ${cwdPosix}`);

const framebuffers = new Map();

const k = new X86HleKernel({
	kernel: nt,
	jitTiering: 'interp-only',
	memoryMb: 256,
	maxMemoryMb: 1024,
	netTransport: createDefaultWinNetTransport(),
	callbacks: {
		onFramebufferUpdate(hwnd, width, height, rgba) {
			framebuffers.set(hwnd, { width, height, rgba: new Uint8Array(rgba) });
			if (loggedIn) {
				let nonWhite = 0;
				for (let i = 0; i < rgba.length; i += 64) {
					if (rgba[i + 3] > 0 && (rgba[i] < 245 || rgba[i + 1] < 245 || rgba[i + 2] < 245)) nonWhite++;
				}
				console.log(`[FB] hwnd=0x${hwnd.toString(16)} ${width}x${height} nonWhite=${nonWhite}`);
			}
		},
		onStdout(text) {
			for (const line of text.split(/\r?\n/)) {
				if (line.trim()) console.log('[STDOUT]', line);
			}
		},
		onStderr(text) {
			for (const line of text.split(/\r?\n/)) {
				if (line.trim()) console.log('[STDERR]', line);
			}
		},
		onShellExecute(req) {
			console.log('[ShellExecute]', req.file?.slice(0, 120));
			if (/oauth\/v1\/authorize/i.test(req.file || '')) {
				const parsed = new URL(req.file);
				const authzUrl = `${parsed.origin}/oauth/v1/authorizations`;
				fetch(authzUrl, {
					method: 'POST',
					headers: { 'Content-Type': 'text/plain' },
					body: JSON.stringify(Object.fromEntries(parsed.searchParams)),
					redirect: 'manual',
				})
					.then(async (res) => {
						const loc = res.headers.get('location') || (await res.json().catch(() => null))?.location || '';
						console.log('[OAuth POST]', res.status, loc ? loc.slice(0, 90) : '<empty>');
						if (loc) {
							const d = deliverRobloxStudioAuthCallback(k, loc);
							console.log('[OAuth deliver]', d);
						}
					})
					.catch((e) => console.error('[OAuth err]', e));
			}
			return true;
		},
		onMessageBox(ev) {
			console.log('[MessageBox]', ev);
			return 1;
		},
	},
});

restoreX86HleSnapshot(k, snap, { queueActivation: true, emitCallbacks: false });

console.log('Snapshot env:', Object.fromEntries(k.win32.env.entries()));
// Inject Qt scene graph / QML diagnostic logging env vars before StartPage loads
k.win32.env.set('QSG_INFO', '1');
k.win32.env.set('QT_LOGGING_RULES', 'qt.scenegraph.*=true;qt.quick.*=true;qt.qml.import=false;qt.qpa.gl=true');
k.win32.env.delete('QT_QUICK_BACKEND');
k.win32.env.delete('QSG_RHI_PREFER_SOFTWARE_RENDERER');
k.win32.env.set('QT_OPENGL', 'angle');

let loggedIn = false;
const origDispatch = k.win32.dispatch.bind(k.win32);
const apiCounts = new Map();

k.win32.dispatch = async function (cpu, thunkAddr) {
	const entry = k.imports.resolve(thunkAddr);
	if (entry) {
		const fn = entry.funcName;
		const dll = entry.dllName.toLowerCase();
		if (fn === 'OutputDebugStringA' || fn === 'OutputDebugStringW') {
			const a0 = k.mem.readU32(cpu.regs[4] + 4);
			if (a0) {
				const s = (fn.endsWith('W') ? k.mem.readWString(a0) : k.mem.readCString(a0)).trim();
				if (s) {
					console.log(`[DBG tid=${k.threads.getCurrentTid()}] ${s}`);
					if (s.includes('Logged in User GUID')) loggedIn = true;
				}
			}
		} else if (loggedIn) {
			if (
				/^(LoadLibrary|CreateWindowEx|ShowWindow|DestroyWindow|wgl|D3D|CreateDXGI|ChoosePixelFormat|SetPixelFormat|SwapBuffers|GetEnvironmentVariable|UpdateLayeredWindow|CreateFileW)/i.test(fn) ||
				/opengl32|d3d11|dxgi|d3d9|libegl|libgles/i.test(dll)
			) {
				const key = `${dll}!${fn}`;
				apiCounts.set(key, (apiCounts.get(key) || 0) + 1);
				const a0 = k.mem.readU32(cpu.regs[4] + 4);
				const a1 = k.mem.readU32(cpu.regs[4] + 8);
				let detail = '';
				if (fn === 'CreateFileW' && a0) {
					const p = k.mem.readWString(a0);
					if (!/\.(qml|dll|rbxl|xml)|qmldir/i.test(p)) return origDispatch(cpu, thunkAddr);
					detail = ` "${p}"`;
				} else if (/^LoadLibrary/i.test(fn) && a0) {
					detail = ' "' + (fn.endsWith('W') ? k.mem.readWString(a0) : k.mem.readCString(a0)) + '"';
				} else if (/^GetEnvironmentVariable/i.test(fn) && a0) {
					const name = fn.endsWith('W') ? k.mem.readWString(a0) : k.mem.readCString(a0);
					if (!/QT_|QSG_|QML_|ROBLOX|OPENGL|ANGLE|D3D/i.test(name)) {
						return origDispatch(cpu, thunkAddr);
					}
					detail = ` "${name}"`;
				} else if (/^CreateWindowEx/i.test(fn)) {
					const a2 = k.mem.readU32(cpu.regs[4] + 12);
					const cls = a1 > 0xffff ? (fn.endsWith('W') ? k.mem.readWString(a1) : k.mem.readCString(a1)) : `#${a1}`;
					const title = a2 > 0xffff ? (fn.endsWith('W') ? k.mem.readWString(a2) : k.mem.readCString(a2)) : '';
					detail = ` cls="${cls}" title="${title}"`;
				} else if (fn === 'ShowWindow') {
					detail = ` hwnd=0x${a0.toString(16)} cmd=${a1}`;
				}
				const ret = await origDispatch(cpu, thunkAddr);
				console.log(`  [API tid=${k.threads.getCurrentTid()}] ${key}(0x${a0.toString(16)}, 0x${a1.toString(16)})${detail} => eax=0x${(cpu.regs[0] >>> 0).toString(16)}`);
				return ret;
			}
		}
	}
	return origDispatch(cpu, thunkAddr);
};

const loop = k.stepLoop({
	maxInstructionsPerFrame: 2_000_000,
	maxWallMs: 250,
	frameIntervalMs: 1,
	onError: (e) => console.error('[LOOP ERR]', e),
	onExit: (r) => console.log('[LOOP EXIT]', r.exitCode, r.reason),
});

await new Promise((r) => setTimeout(r, 800));
console.log('Clicking Login via Browser on popup 0x10078 at (183, 121)');
k.injectMouseEvent(0x10078, 'move', 183, 121, 0);
k.injectMouseEvent(0x10078, 'ldown', 183, 121, 1);
await new Promise((r) => setTimeout(r, 120));
k.injectMouseEvent(0x10078, 'lup', 183, 121, 0);

const t0 = Date.now();
const hb = setInterval(() => {
	const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
	console.log(`[HB ${elapsed}s] insns=${k.cpu.instructionCount} tid=${k.threads.getCurrentTid()} eip=0x${(k.cpu.eip >>> 0).toString(16)} fbs=${framebuffers.size}`);
}, 5000);

await new Promise((r) => setTimeout(r, durationMs));
clearInterval(hb);
loop.stop();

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

fs.mkdirSync('.studio-verify', { recursive: true });
const tree = k.getWindowTreeSnapshot();
console.log('\n=== ALL WINDOWS (RECURSIVE) ===');
function dumpWin(w, depth = 0) {
	const fb = k.getWindowFramebuffer(w.hwnd) || framebuffers.get(w.hwnd);
	let nonWhite = -1;
	if (fb && fb.width > 0 && fb.height > 0) {
		nonWhite = 0;
		for (let i = 0; i < fb.rgba.length; i += 16) {
			if (fb.rgba[i + 3] > 0 && (fb.rgba[i] < 245 || fb.rgba[i + 1] < 245 || fb.rgba[i + 2] < 245)) {
				nonWhite++;
			}
		}
		const outPath = `.studio-verify/xray-0x${w.hwnd.toString(16)}.png`;
		fs.writeFileSync(outPath, encodeRgbaPng(fb.width, fb.height, fb.rgba));
	}
	const indent = '  '.repeat(depth + 1);
	console.log(
		`${indent}hwnd=0x${w.hwnd.toString(16)} vis=${w.visible} parent=0x${w.parentHwnd.toString(16)} cls="${w.className}" text="${w.text}" rect=(${w.rect.left},${w.rect.top},${w.rect.right - w.rect.left}x${w.rect.bottom - w.rect.top}) fb=${fb ? `${fb.width}x${fb.height}` : 'none'} nonWhite=${nonWhite}`,
	);
	for (const c of w.children || []) dumpWin(c, depth + 1);
}
for (const w of tree.windows) dumpWin(w, 0);

try {
	const saved = saveX86HleSnapshot(k);
	const encoded = encodeHleSnapshot(saved);
	fs.writeFileSync('.studio-verify/startpage-live.hle1', encoded);
	console.log(`Saved .studio-verify/startpage-live.hle1 (${(encoded.byteLength / (1024 * 1024)).toFixed(1)} MB)`);
} catch (err) {
	console.error('Failed to save snapshot:', err);
}

console.log('\n=== TOP POST-LOGIN API CALLS ===');
const sorted = [...apiCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40);
for (const [key, count] of sorted) {
	console.log(`  ${count.toString().padStart(6)} ${key}`);
}
console.log('Total instructions:', k.cpu.instructionCount);
process.exit(0);
