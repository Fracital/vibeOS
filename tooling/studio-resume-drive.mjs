#!/usr/bin/env node
// Resume from .studio-verify/startpage-live.hle1 (already authenticated!) in <1s,
// let StartPage.qml settle, inspect framebuffers, and drive Studio UI actions
// (settle, click-file, ctrl-n, ctrl-o, open-crossroads).
//
// Usage: /home/dev/.local/opt/node/bin/node --experimental-transform-types tooling/studio-resume-drive.mjs [--action=settle|click-file|ctrl-n|ctrl-o] [--ms=30000] [--snap=.studio-verify/startpage-live.hle1] [--save=.studio-verify/out.hle1]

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

const STAGE_DIR = '/home/dev/.cache/vibeos-roblox-studio/stage';
const arg = (name, def) => {
	const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.slice(name.length + 3) : def;
};
const action = arg('action', 'settle');
const durationMs = Number(arg('ms', '30000'));
const snapPath = arg('snap', '.studio-verify/startpage-live.hle1');
const savePath = arg('save', '');
const outPrefix = arg('out', `.studio-verify/drive-${action}`);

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
	for (const d of ['Qml', 'ssl', 'Places', 'Plugins', 'ClientSettings', 'ApplicationConfig', 'content', 'PlatformContent', 'shaders', 'BuiltInPlugins', 'BuiltInStandalonePlugins', 'ExtraContent']) {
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
		if (fb && fb.width > 0 && fb.height > 0) {
			// Skip all-white/all-zero empty containers so children or parent show properly,
			// unless it's a leaf or has non-white pixels.
			let nonWhite = 0;
			for (let i = 0; i < fb.rgba.length; i += 64) {
				if (fb.rgba[i + 3] > 0 && (fb.rgba[i] < 250 || fb.rgba[i + 1] < 250 || fb.rgba[i + 2] < 250)) {
					nonWhite++;
					break;
				}
			}
			if (nonWhite > 0) {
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
		}
		for (const c of w.children || []) blitChild(c, cx, cy);
	}
	for (const c of rootWin.children || []) blitChild(c, 0, 0);
	return { width: W, height: H, rgba: out };
}

const raw = fs.readFileSync(snapPath);
const snap = decodeHleSnapshot(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
const nt = new NtKernel(createMemoryFs());
await nt.init();
const cwdPosix = nt.objectManager.windowsToPosix('C:\\RobloxStudio').replace(/\/+$/, '');
const mounted = await mountStageDir(nt, cwdPosix);
console.log(`Restoring ${snapPath}, mounted ${mounted} files`);

const k = new X86HleKernel({
	kernel: nt,
	jitTiering: 'interp-only',
	memoryMb: 256,
	maxMemoryMb: 1024,
	netTransport: createDefaultWinNetTransport(),
	callbacks: {
		onFramebufferUpdate(hwnd, width, height, rgba) {
			let nonWhite = 0;
			for (let i = 0; i < rgba.length; i += 64) {
				if (rgba[i + 3] > 0 && (rgba[i] < 245 || rgba[i + 1] < 245 || rgba[i + 2] < 245)) nonWhite++;
			}
			if (nonWhite > 0 || hwnd === 0x10024 || hwnd === 0x10074) {
				console.log(`[FB] hwnd=0x${hwnd.toString(16)} ${width}x${height} nonWhite=${nonWhite}`);
			}
		},
		onMessageBox(ev) {
			console.log('[MessageBox]', ev);
			return 1;
		},
		onFileDialog(req) {
			console.log('[FileDialog]', req);
			return 'C:\\RobloxStudio\\Places\\Crossroads.rbxl';
		},
	},
});

restoreX86HleSnapshot(k, snap, { queueActivation: true, emitCallbacks: false });

const origDispatch = k.win32.dispatch.bind(k.win32);
k.win32.dispatch = async function (cpu, thunkAddr) {
	const entry = k.imports.resolve(thunkAddr);
	if (entry) {
		const fn = entry.funcName;
		if (fn === 'OutputDebugStringA' || fn === 'OutputDebugStringW') {
			const a0 = k.mem.readU32(cpu.regs[4] + 4);
			if (a0) {
				const s = (fn.endsWith('W') ? k.mem.readWString(a0) : k.mem.readCString(a0)).trim();
				if (s) console.log(`[DBG tid=${k.threads.getCurrentTid()}] ${s}`);
			}
		} else if (/^(CreateWindowEx|ShowWindow|GetOpenFileName|UpdateLayeredWindow)/i.test(fn)) {
			const a0 = k.mem.readU32(cpu.regs[4] + 4);
			const a1 = k.mem.readU32(cpu.regs[4] + 8);
			let detail = '';
			if (/^CreateWindowEx/i.test(fn)) {
				const a2 = k.mem.readU32(cpu.regs[4] + 12);
				const cls = a1 > 0xffff ? (fn.endsWith('W') ? k.mem.readWString(a1) : k.mem.readCString(a1)) : `#${a1}`;
				const title = a2 > 0xffff ? (fn.endsWith('W') ? k.mem.readWString(a2) : k.mem.readCString(a2)) : '';
				detail = ` cls="${cls}" title="${title}"`;
			} else if (fn === 'ShowWindow') {
				detail = ` hwnd=0x${a0.toString(16)} cmd=${a1}`;
			}
			const ret = await origDispatch(cpu, thunkAddr);
			console.log(`  [API] ${entry.dllName}!${fn}(0x${a0.toString(16)}, 0x${a1.toString(16)})${detail} => 0x${(cpu.regs[0] >>> 0).toString(16)}`);
			return ret;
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
		console.error(
			`  regs: eip=0x${(k.cpu.eip >>> 0).toString(16)} eax=0x${(r[0] >>> 0).toString(16)} ecx=0x${(r[1] >>> 0).toString(16)} edx=0x${(r[2] >>> 0).toString(16)} ebx=0x${(r[3] >>> 0).toString(16)} esp=0x${(r[4] >>> 0).toString(16)} ebp=0x${(r[5] >>> 0).toString(16)} esi=0x${(r[6] >>> 0).toString(16)} edi=0x${(r[7] >>> 0).toString(16)}`,
		);
		const stack = [];
		for (let i = 0; i < 16; i++) {
			try {
				stack.push('0x' + k.mem.readU32((r[4] + i * 4) >>> 0).toString(16));
			} catch {}
		}
		console.error('  stack:', stack.join(' '));
	},
	onExit: (r) => console.log('[LOOP EXIT]', r.exitCode, r.reason),
});

await new Promise((r) => setTimeout(r, 1000));

if (action === 'click-file' || action === 'open-crossroads' || action === 'file-new') {
	console.log('Clicking FILE at (22, 13) on 0x10024');
	k.injectMouseEvent(0x10024, 'move', 22, 13, 0);
	k.injectMouseEvent(0x10024, 'ldown', 22, 13, 1);
	await new Promise((r) => setTimeout(r, 100));
	k.injectMouseEvent(0x10024, 'lup', 22, 13, 0);
	if (action === 'open-crossroads' || action === 'file-new') {
		// Wait for popup menu 0x1007c to appear and paint
		for (let i = 0; i < 40; i++) {
			await new Promise((r) => setTimeout(r, 400));
			const t = k.getWindowTreeSnapshot();
			const popup = t.windows.find((w) => w.visible && w.className.includes('Popup'));
			if (popup) {
				await new Promise((r) => setTimeout(r, 800));
				const clickY = action === 'file-new' ? 42 : 68;
				console.log(`Clicking ${action} on popup 0x${popup.hwnd.toString(16)} at (100, ${clickY})`);
				k.injectMouseEvent(popup.hwnd, 'move', 100, clickY, 0);
				await new Promise((r) => setTimeout(r, 100));
				k.injectMouseEvent(popup.hwnd, 'ldown', 100, clickY, 1);
				await new Promise((r) => setTimeout(r, 100));
				k.injectMouseEvent(popup.hwnd, 'lup', 100, clickY, 0);
				break;
			}
		}
	}
} else if (action === 'click-open-crossroads') {
	const dlg = 0x10080;
	const click = async (x, y) => {
		k.injectMouseEvent(dlg, 'move', x, y, 0);
		k.injectMouseEvent(dlg, 'ldown', x, y, 1);
		await new Promise((r) => setTimeout(r, 80));
		k.injectMouseEvent(dlg, 'lup', x, y, 0);
	};
	console.log('1. Click places row at (250, 196)');
	await click(250, 196);
	await new Promise((r) => setTimeout(r, 500));
	console.log('2. Click Open at (590, 358) to enter places/');
	await click(590, 358);
	await new Promise((r) => setTimeout(r, 1500));
	console.log('3. Select crossroads.rbxl at (250, 72)');
	await click(250, 72);
	await new Promise((r) => setTimeout(r, 600));
	console.log('4. Click Open at (590, 358) to load crossroads.rbxl');
	await click(590, 358);
} else if (action === 'dblclick-crossroads') {
	const dlg = 0x10080;
	const dblclick = async (x, y) => {
		k.injectMouseEvent(dlg, 'move', x, y, 0);
		k.injectMouseEvent(dlg, 'ldown', x, y, 1);
		await new Promise((r) => setTimeout(r, 40));
		k.injectMouseEvent(dlg, 'lup', x, y, 0);
		await new Promise((r) => setTimeout(r, 60));
		k.injectMouseEvent(dlg, 'dblclick', x, y, 1);
		await new Promise((r) => setTimeout(r, 40));
		k.injectMouseEvent(dlg, 'lup', x, y, 0);
	};
	console.log('Double-clicking places at (250, 196)');
	await dblclick(250, 196);
	await new Promise((r) => setTimeout(r, 1200));
	console.log('Double-clicking crossroads.rbxl at (250, 72)');
	await dblclick(250, 72);
} else if (action === 'open-from-robloxstudio') {
	const dlg = 0x10080;
	const click = async (x, y) => {
		k.injectMouseEvent(dlg, 'move', x, y, 0);
		k.injectMouseEvent(dlg, 'ldown', x, y, 1);
		await new Promise((r) => setTimeout(r, 80));
		k.injectMouseEvent(dlg, 'lup', x, y, 0);
	};
	const typeStr = async (str) => {
		for (const ch of str) {
			k.injectKeyEvent(dlg, 'char', ch.charCodeAt(0), 0);
			await new Promise((r) => setTimeout(r, 25));
		}
	};
	console.log('Step 1: open places dir');
	await click(250, 358);
	await new Promise((r) => setTimeout(r, 250));
	await typeStr('places');
	await new Promise((r) => setTimeout(r, 400));
	await click(590, 358);
	await new Promise((r) => setTimeout(r, 1200));
	console.log('Step 2: open crossroads.rbxl');
	await click(250, 358);
	await new Promise((r) => setTimeout(r, 250));
	await typeStr('crossroads.rbxl');
	await new Promise((r) => setTimeout(r, 400));
	await click(590, 358);
} else if (action === 'submit-crossroads') {
	const dlg = 0x10080;
	const click = async (x, y) => {
		k.injectMouseEvent(dlg, 'move', x, y, 0);
		k.injectMouseEvent(dlg, 'ldown', x, y, 1);
		await new Promise((r) => setTimeout(r, 80));
		k.injectMouseEvent(dlg, 'lup', x, y, 0);
	};
	const typeStr = async (str) => {
		for (const ch of str) {
			k.injectKeyEvent(dlg, 'char', ch.charCodeAt(0), 0);
			await new Promise((r) => setTimeout(r, 25));
		}
	};
	console.log('Step 1: navigate to C:/RobloxStudio/Places');
	await click(250, 358);
	await new Promise((r) => setTimeout(r, 300));
	await typeStr('C:/RobloxStudio/Places');
	await new Promise((r) => setTimeout(r, 600));
	await click(590, 358); // Open dir
	await new Promise((r) => setTimeout(r, 1500));
	console.log('Step 2: open Crossroads.rbxl');
	await click(250, 358);
	await new Promise((r) => setTimeout(r, 300));
	await typeStr('Crossroads.rbxl');
	await new Promise((r) => setTimeout(r, 600));
	await click(590, 358); // Open file
} else if (action === 'ctrl-n') {
	console.log('Sending Ctrl+N to 0x10024');
	k.injectKeyEvent(0x10024, 'down', 0x11, 0x1d); // VK_CONTROL
	k.injectKeyEvent(0x10024, 'down', 0x4e, 0x31); // 'N'
	await new Promise((r) => setTimeout(r, 80));
	k.injectKeyEvent(0x10024, 'up', 0x4e, 0x31);
	k.injectKeyEvent(0x10024, 'up', 0x11, 0x1d);
} else if (action === 'ctrl-o') {
	console.log('Sending Ctrl+O to 0x10024');
	k.injectKeyEvent(0x10024, 'down', 0x11, 0x1d); // VK_CONTROL
	k.injectKeyEvent(0x10024, 'down', 0x4f, 0x18); // 'O'
	await new Promise((r) => setTimeout(r, 80));
	k.injectKeyEvent(0x10024, 'up', 0x4f, 0x18);
	k.injectKeyEvent(0x10024, 'up', 0x11, 0x1d);
}

const t0 = Date.now();
const hb = setInterval(() => {
	console.log(`[HB ${((Date.now() - t0) / 1000).toFixed(1)}s] insns=${k.cpu.instructionCount} tid=${k.threads.getCurrentTid()} eip=0x${(k.cpu.eip >>> 0).toString(16)}`);
}, 5000);

await new Promise((r) => setTimeout(r, durationMs));
clearInterval(hb);
loop.stop();

const tree = k.getWindowTreeSnapshot();
console.log('\n=== VISIBLE WINDOWS ===');
function dump(w, depth = 0) {
	const fb = k.getWindowFramebuffer(w.hwnd);
	let nw = -1;
	if (fb && fb.width > 0 && fb.height > 0) {
		nw = 0;
		for (let i = 0; i < fb.rgba.length; i += 16) {
			if (fb.rgba[i + 3] > 0 && (fb.rgba[i] < 245 || fb.rgba[i + 1] < 245 || fb.rgba[i + 2] < 245)) nw++;
		}
		if (w.visible && nw > 0) {
			fs.writeFileSync(`${outPrefix}-0x${w.hwnd.toString(16)}.png`, encodeRgbaPng(fb.width, fb.height, fb.rgba));
		}
	}
	if (w.visible || depth === 0) {
		console.log(`${'  '.repeat(depth + 1)}hwnd=0x${w.hwnd.toString(16)} vis=${w.visible} cls="${w.className}" text="${w.text}" rect=(${w.rect.left},${w.rect.top},${w.rect.right - w.rect.left}x${w.rect.bottom - w.rect.top}) nw=${nw}`);
	}
	for (const c of w.children || []) dump(c, depth + 1);
}
for (const w of tree.windows) {
	dump(w, 0);
	if (w.hwnd === 0x10024) {
		const comp = compositeWindowTree(k, w);
		if (comp) {
			fs.writeFileSync(`${outPrefix}-composite.png`, encodeRgbaPng(comp.width, comp.height, comp.rgba));
			console.log(`Wrote ${outPrefix}-composite.png (${comp.width}x${comp.height})`);
		}
	}
}

if (savePath) {
	const saved = saveX86HleSnapshot(k);
	const encoded = encodeHleSnapshot(saved);
	fs.writeFileSync(savePath, encoded);
	console.log(`Saved ${savePath} (${(encoded.byteLength / (1024 * 1024)).toFixed(1)} MB)`);
}
process.exit(0);
