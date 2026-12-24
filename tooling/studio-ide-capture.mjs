#!/usr/bin/env node
// End-to-end headless Node driver for real Roblox Studio:
// 1) Resumes menu-snapshot with background Wasm JIT
// 2) Completes real OAuth named-pipe login
// 3) Captures authenticated Start Page + FILE system menu
// 4) Opens C:\RobloxStudio\Places\Crossroads.rbxl through real FILE -> Open from File...
// 5) Waits for createAndShowIDEDoc to finish painting the real IDE workspace (Ribbon, Explorer, Properties, Output, Viewport, etc.)
// 6) Saves .studio-verify/place-load.png, per-surface PNGs, and a scratch HLE1 snapshot.
//
// Usage: /home/dev/.local/opt/node/bin/node --experimental-transform-types tooling/studio-ide-capture.mjs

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
const OUT_DIR = '.studio-verify';
const SCRATCH_DIR = '/home/dev/.gemini/antigravity/brain/8c3779f7-de9e-4b81-8cb2-05b7362da03e/scratch';

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.mkdirSync(SCRATCH_DIR, { recursive: true });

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
	for (const f of ['AppSettings.xml', 'GlobalSettings_13.xml', 'RobloxStudioRibbon.xml', 'ReflectionMetadata.xml']) {
		await addFile(path.join(STAGE_DIR, f), f);
	}
	await addFile(path.join(STAGE_DIR, 'GlobalSettings_13.xml'), 'C:\\Users\\user\\AppData\\Local\\Roblox\\GlobalSettings_13.xml');
	for (const d of ['Qml', 'ssl', 'Places', 'Plugins', 'ClientSettings', 'ApplicationConfig', 'content', 'PlatformContent', 'shaders']) {
		await addDir(d);
	}
	return count;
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

function compositeWindowTree(k, rootWin) {
	const rootFb = k.getWindowFramebuffer(rootWin.hwnd);
	if (!rootFb || rootFb.width <= 0 || rootFb.height <= 0) return null;
	const W = rootFb.width;
	const H = rootFb.height;
	const out = new Uint8Array(rootFb.rgba);
	function blitChild(w, offX, offY) {
		if (!w.visible) return;
		const cx = offX + w.rect.left;
		const cy = offY + w.rect.top;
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
					if (a === 255) {
						out[di] = fb.rgba[si];
						out[di + 1] = fb.rgba[si + 1];
						out[di + 2] = fb.rgba[si + 2];
						out[di + 3] = 255;
					} else {
						const inv = 255 - a;
						out[di] = (fb.rgba[si] * a + out[di] * inv) >> 8;
						out[di + 1] = (fb.rgba[si + 1] * a + out[di + 1] * inv) >> 8;
						out[di + 2] = (fb.rgba[si + 2] * a + out[di + 2] * inv) >> 8;
						out[di + 3] = 255;
					}
				}
			}
		}
		for (const c of w.children || []) blitChild(c, cx, cy);
	}
	for (const c of rootWin.children || []) blitChild(c, 0, 0);
	return { width: W, height: H, rgba: out };
}

const manifest = JSON.parse(fs.readFileSync(SNAP_DIR + '/studio-menu.manifest.json', 'utf8'));
const chunks = manifest.chunks.map((c) => zlib.gunzipSync(fs.readFileSync(SNAP_DIR + '/' + c.name)));
const raw = Buffer.concat(chunks);
const snap = decodeHleSnapshot(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));

const nt = new NtKernel(createMemoryFs());
await nt.init();
const cwdPosix = nt.objectManager.windowsToPosix('C:\\RobloxStudio').replace(/\/+$/, '');
const mounted = await mountStageDir(nt, cwdPosix);
console.log(`Mounted ${mounted} staged files`);

let sawTopBar = false;
let mainNonWhite = 0;
const dbgLines = [];

const k = new X86HleKernel({
	kernel: nt,
	jitTiering: 'interp-only',
	memoryMb: 256,
	maxMemoryMb: 1024,
	netTransport: createDefaultWinNetTransport(),
	callbacks: {
		onFramebufferUpdate(hwnd, width, height, rgba) {
			if (hwnd === 0x10024) {
				mainNonWhite = countNonWhite(rgba);
				if (mainNonWhite > 500 && !sawTopBar) {
					sawTopBar = true;
					console.log(`[EVENT] Main window 0x10024 painted! nonWhite=${mainNonWhite}`);
				}
			}
		},
		onShellExecute(req) {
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
						if (loc) {
							const d = deliverRobloxStudioAuthCallback(k, loc);
							console.log('[OAuth deliver]', d.delivered, d.bytesWritten);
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

const origDispatch = k.win32.dispatch.bind(k.win32);
k.win32.dispatch = async function (cpu, thunkAddr) {
	const entry = k.imports.resolve(thunkAddr);
	if (entry && (entry.funcName === 'OutputDebugStringA' || entry.funcName === 'OutputDebugStringW')) {
		const a0 = k.mem.readU32(cpu.regs[4] + 4);
		if (a0) {
			const s = (entry.funcName.endsWith('W') ? k.mem.readWString(a0) : k.mem.readCString(a0)).trim();
			if (s) {
				dbgLines.push(s);
				console.log(`[DBG] ${s.slice(0, 180)}`);
			}
		}
	}
	return origDispatch(cpu, thunkAddr);
};

const loop = k.stepLoop({
	maxInstructionsPerFrame: 2_000_000,
	maxWallMs: 250,
	frameIntervalMs: 1,
	onError: (e) => {
		console.error('[LOOP ERR]', e);
		const r = k.cpu.regs;
		console.error(`  eip=0x${(k.cpu.eip >>> 0).toString(16)} esp=0x${(r[4] >>> 0).toString(16)}`);
	},
	onExit: (r) => console.log('[LOOP EXIT]', r.exitCode, r.reason),
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const click = async (hwnd, x, y) => {
	k.injectMouseEvent(hwnd, 'move', x, y, 0);
	k.injectMouseEvent(hwnd, 'ldown', x, y, 1);
	await sleep(80);
	k.injectMouseEvent(hwnd, 'lup', x, y, 0);
};
const typeStr = async (hwnd, str) => {
	for (const ch of str) {
		k.injectKeyEvent(hwnd, 'char', ch.charCodeAt(0), 0);
		await sleep(25);
	}
};

// Step 1: OAuth login
await sleep(800);
console.log('Step 1: Clicking Login via Browser on 0x10078');
await click(0x10078, 183, 121);

// Step 2: Wait for authenticated top bar (0x10024 nonWhite > 500)
const tStart = Date.now();
for (let i = 0; i < 65 && !sawTopBar; i++) {
	await sleep(3000);
	const elapsed = (Date.now() - tStart) / 1000;
	console.log(`[wait auth ${elapsed.toFixed(0)}s] insns=${k.cpu.instructionCount} mainNw=${mainNonWhite}`);
	if (elapsed > 20 && !dbgLines.some((l) => l.includes('Logged in User GUID'))) {
		console.error('OAuth token exchange stalled (>20s without Logged in User GUID)');
		process.exit(2);
	}
}
if (!sawTopBar) {
	console.error('Timed out waiting for authenticated top bar');
	process.exit(1);
}
await sleep(3000);
try {
	const sAuth = saveX86HleSnapshot(k);
	fs.writeFileSync(`${SCRATCH_DIR}/auth.hle1`, encodeHleSnapshot(sAuth));
	console.log('Saved scratch/auth.hle1');
} catch {}

// Capture authenticated Start Page
{
	const tree = k.getWindowTreeSnapshot();
	const mainWin = tree.windows.find((w) => w.hwnd === 0x10024);
	if (mainWin) {
		const comp = compositeWindowTree(k, mainWin);
		if (comp) fs.writeFileSync(`${OUT_DIR}/layout-start-page-auth.png`, encodeRgbaPng(comp.width, comp.height, comp.rgba));
		const fb24 = k.getWindowFramebuffer(0x10024);
		if (fb24) fs.writeFileSync(`${OUT_DIR}/layout-topbar-0x10024.png`, encodeRgbaPng(fb24.width, fb24.height, fb24.rgba));
	}
}

// Step 3: Click FILE -> capture File system menu
console.log('Step 3: Clicking FILE at (22, 13)');
await click(0x10024, 22, 13);
let filePopup = null;
for (let i = 0; i < 30; i++) {
	await sleep(500);
	const t = k.getWindowTreeSnapshot();
	filePopup = t.windows.find((w) => w.visible && w.className.includes('Popup'));
	if (filePopup) break;
}
if (filePopup) {
	await sleep(1000);
	const pfb = k.getWindowFramebuffer(filePopup.hwnd);
	if (pfb) {
		fs.writeFileSync(`${OUT_DIR}/layout-file-menu.png`, encodeRgbaPng(pfb.width, pfb.height, pfb.rgba));
		console.log(`Captured layout-file-menu.png (${pfb.width}x${pfb.height})`);
	}
	// Step 4: Click Open from File... at (100, 68)
	console.log('Step 4: Clicking Open from File...');
	await click(filePopup.hwnd, 100, 68);
}

// Wait for Open Roblox File dialog
let openDlg = null;
for (let i = 0; i < 40; i++) {
	await sleep(500);
	const t = k.getWindowTreeSnapshot();
	openDlg = t.windows.find((w) => w.visible && /Open Roblox File/i.test(w.text));
	if (openDlg) break;
}
if (!openDlg) {
	console.error('Open Roblox File dialog did not appear');
	process.exit(1);
}
await sleep(1000);
console.log(`Step 5: Navigating Open dialog 0x${openDlg.hwnd.toString(16)} to C:/RobloxStudio/Places/Crossroads.rbxl`);
await click(openDlg.hwnd, 250, 358);
await sleep(300);
await typeStr(openDlg.hwnd, 'C:/RobloxStudio/Places');
await sleep(500);
await click(openDlg.hwnd, 590, 358);
await sleep(1500);
// Now inside C:\robloxstudio or C:\robloxstudio\places; select places if still in C:\robloxstudio, or open crossroads.rbxl
await click(openDlg.hwnd, 250, 196); // places row in C:\robloxstudio
await sleep(400);
await click(openDlg.hwnd, 590, 358); // enter places/
await sleep(1500);
await click(openDlg.hwnd, 250, 72); // crossroads.rbxl
await sleep(400);
await click(openDlg.hwnd, 590, 358); // Open!

// Wait up to 360s for IDE workspace to finish loading and painting (mainNonWhite > 4000 or idle after createAndShowIDEDoc)
const tLoad = Date.now();
let lastInsns = k.cpu.instructionCount;
let idleTicks = 0;
for (let i = 0; i < 72; i++) {
	await sleep(5000);
	const cur = k.cpu.instructionCount;
	const delta = cur - lastInsns;
	lastInsns = cur;
	const eip = k.cpu.eip >>> 0;
	console.log(`[load ${((Date.now() - tLoad) / 1000).toFixed(0)}s] insns=${cur} (+${(delta / 1e6).toFixed(1)}M) eip=0x${eip.toString(16)} mainNw=${mainNonWhite}`);
	if (eip === 0xf10003e0 && mainNonWhite > 2000) {
		idleTicks++;
		if (idleTicks >= 2) break;
	} else {
		idleTicks = 0;
	}
}

loop.stop();

// Dump ALL visible windows and composite
const tree = k.getWindowTreeSnapshot();
const winReport = [];
function dump(w, depth = 0) {
	const fb = k.getWindowFramebuffer(w.hwnd);
	const nw = fb && fb.width > 0 && fb.height > 0 ? countNonWhite(fb.rgba) : -1;
	if (w.visible && fb && fb.width > 0 && fb.height > 0 && nw > 0) {
		fs.writeFileSync(`${OUT_DIR}/ide-0x${w.hwnd.toString(16)}.png`, encodeRgbaPng(fb.width, fb.height, fb.rgba));
	}
	if (w.visible || depth === 0) {
		const info = {
			hwnd: '0x' + w.hwnd.toString(16),
			vis: w.visible,
			cls: w.className,
			text: w.text,
			rect: { x: w.rect.left, y: w.rect.top, w: w.rect.right - w.rect.left, h: w.rect.bottom - w.rect.top },
			nw,
			depth,
		};
		winReport.push(info);
		console.log(`${'  '.repeat(depth + 1)}${info.hwnd} vis=${info.vis} cls="${info.cls}" text="${info.text}" rect=(${info.rect.x},${info.rect.y},${info.rect.w}x${info.rect.h}) nw=${info.nw}`);
	}
	for (const c of w.children || []) dump(c, depth + 1);
}
for (const w of tree.windows) {
	dump(w, 0);
	if (w.hwnd === 0x10024) {
		const comp = compositeWindowTree(k, w);
		if (comp) {
			fs.writeFileSync(`${OUT_DIR}/place-load.png`, encodeRgbaPng(comp.width, comp.height, comp.rgba));
			console.log(`Wrote ${OUT_DIR}/place-load.png (${comp.width}x${comp.height})`);
		}
	}
}

fs.writeFileSync(`${OUT_DIR}/ide-capture-report.json`, JSON.stringify({ windows: winReport, dbgLines: dbgLines.slice(-80) }, null, 2));
const saved = saveX86HleSnapshot(k);
fs.writeFileSync(`${SCRATCH_DIR}/ide-crossroads.hle1`, encodeHleSnapshot(saved));
console.log('Saved scratch/ide-crossroads.hle1 and .studio-verify/ide-capture-report.json');
process.exit(0);
