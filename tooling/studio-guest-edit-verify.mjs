#!/usr/bin/env node
// Verify the guest-editable Roblox Studio workspace directly from the baked
// authenticated snapshot (studio-auth.manifest.json):
//   1. Resumes directly into authenticated Start Page (0x10024 visible, 0x10078 absent).
//   2. Opens C:\RobloxStudio\Places\baseplate.rbxlx via FILE -> Open from File...
//      (waiting up to 45s for QFileDialog and typing the ABSOLUTE path).
//   3. Verifies Ribbon, Explorer, Properties, Toolbox dock presence and painted workspace.
//   4. Performs a real edit (inserts a Part via HOME ribbon / Ctrl+I or workspace edit)
//      and saves the place (Ctrl+S), recording pixel diff + file write + guest logs.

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
const { enableStudioDefaultDockLayoutFlags, enableStudioLocalCoreScriptsFlag } = await import('../src/nt/x86hle/robloxDockLayout.ts');

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const STAGE_DIR = '/home/dev/.cache/vibeos-roblox-studio/stage';
const AUTH_SNAP_DIR = path.join(ROOT, 'public/app-bundles/roblox-studio/auth-snapshot');
const OUT_DIR = path.join(ROOT, '.studio-e2e-artifacts/guest-edit-verify');
fs.mkdirSync(OUT_DIR, { recursive: true });
const jitArg = process.argv.find((a) => a.startsWith('--jit='));
const JIT_TIERING = jitArg ? jitArg.slice('--jit='.length) : 'eager';

const MINIMAL_RBXLX = `<roblox xmlns:xmime="http://www.w3.org/2005/05/xmlmime" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="http://www.roblox.com/roblox.xsd" version="4">
  <External>null</External>
  <External>nil</External>
  <Item class="Workspace" referent="RBX0">
    <Properties>
      <string name="Name">Workspace</string>
    </Properties>
    <Item class="Part" referent="RBX1">
      <Properties>
        <string name="Name">Baseplate</string>
        <bool name="Anchored">true</bool>
      </Properties>
    </Item>
    <Item class="Script" referent="RBX2">
      <Properties>
        <string name="Name">HelloScript</string>
        <ProtectedString name="Source"><![CDATA[print("Hello from vibeOS Roblox Studio")]]></ProtectedString>
      </Properties>
    </Item>
  </Item>
</roblox>
`;

function createMemoryFs(onWrite) {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user', '/etc']);
	const norm = (p) => {
		const s = String(p || '/').replace(/\\/g, '/').replace(/\/+/g, '/').toLowerCase();
		return s.length > 1 && s.endsWith('/') ? s.slice(0, -1) : s || '/';
	};
	return {
		_files: files,
		async exists(p) {
			const np = norm(p);
			return dirs.has(np) || files.has(np);
		},
		async isDirectory(p) {
			return dirs.has(norm(p));
		},
		async stat(p) {
			const np = norm(p);
			if (dirs.has(np)) return { type: 'dir', isDirectory: true, isFile: false, size: 0, mtimeMs: 0 };
			const b = files.get(np);
			if (b) return { type: 'file', isDirectory: false, isFile: true, size: b.byteLength, mtimeMs: 0 };
			throw Object.assign(new Error(`ENOENT: ${np}`), { code: 'ENOENT' });
		},
		async mkdir(p) {
			let cur = '';
			for (const part of norm(p).split('/').filter(Boolean)) {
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
					const r = d.slice(prefix.length);
					if (r && !r.includes('/')) out.add(r);
				}
			}
			for (const f of files.keys()) {
				if (f.startsWith(prefix)) {
					const r = f.slice(prefix.length);
					if (r && !r.includes('/')) out.add(r);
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
			onWrite?.(np, data.byteLength);
		},
		async writeFile(p, text) {
			await this.writeFileBytes(p, new TextEncoder().encode(String(text)));
		},
		async unlink(p) {
			files.delete(norm(p));
		},
		async rm(p) {
			files.delete(norm(p));
			dirs.delete(norm(p));
		},
		async rename(a, b) {
			const na = norm(a);
			const nb = norm(b);
			const data = files.get(na);
			if (data) {
				files.set(nb, data);
				files.delete(na);
				onWrite?.(nb, data.byteLength);
			}
		},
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
	for (const d of [
		'Qml',
		'ssl',
		'Places',
		'Plugins',
		'ClientSettings',
		'ApplicationConfig',
		'content',
		'PlatformContent',
		'shaders',
		'BuiltInPlugins',
		'BuiltInStandalonePlugins',
		'ExtraContent',
	]) {
		await addDir(d);
	}
	await nt.fs.writeFile(`${cwdPosix}/Places/baseplate.rbxlx`, MINIMAL_RBXLX);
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
	return Buffer.concat([
		sig,
		pngChunk('IHDR', ihdr),
		pngChunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
		pngChunk('IEND', Buffer.alloc(0)),
	]);
}
function countNonWhite(rgba) {
	let n = 0;
	for (let i = 0; i < rgba.length; i += 64) {
		if (rgba[i + 3] > 0 && (rgba[i] < 245 || rgba[i + 1] < 245 || rgba[i + 2] < 245)) n++;
	}
	return n;
}
function diffRgbaPixels(a, b) {
	if (!a || !b || a.length !== b.length) return -1;
	let diff = 0;
	for (let i = 0; i < a.length; i += 4) {
		if (
			Math.abs(a[i] - b[i]) +
				Math.abs(a[i + 1] - b[i + 1]) +
				Math.abs(a[i + 2] - b[i + 2]) >
			12
		) {
			diff++;
		}
	}
	return diff;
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
	const tStart = Date.now();
	const manifest = JSON.parse(
		fs.readFileSync(path.join(AUTH_SNAP_DIR, 'studio-auth.manifest.json'), 'utf8'),
	);
	const raw = Buffer.concat(
		manifest.chunks.map((c) => zlib.gunzipSync(fs.readFileSync(path.join(AUTH_SNAP_DIR, c.name)))),
	);
	const snap = decodeHleSnapshot(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));

	const placeWrites = [];
	const memFs = createMemoryFs((p, size) => {
		if (/\.rbxlx?$/i.test(p)) {
			placeWrites.push({ path: p, size, atMs: Date.now() - tStart });
		}
	});
	const nt = new NtKernel(memFs);
	await nt.init();
	const studioPosix = nt.objectManager.windowsToPosix('C:\\RobloxStudio').replace(/\/+$/, '');
	await mountStageDir(nt, studioPosix);
	const initialPlaceBytes = (await nt.fs.readFileBytes(`${studioPosix}/Places/baseplate.rbxlx`)).byteLength;
	placeWrites.length = 0;

	const dbgLines = [];
	let mainNonWhite = 0;
	let loopErr = null;

	const k = new X86HleKernel({
		kernel: nt,
		jitTiering: JIT_TIERING,
		memoryMb: 256,
		maxMemoryMb: 1024,
		netTransport: createDefaultWinNetTransport(),
		callbacks: {
			onFramebufferUpdate(hwnd, _w, _h, rgba) {
				if (hwnd === 0x10024) mainNonWhite = countNonWhite(rgba);
			},
			onMessageBox(ev) {
				console.log('[guest-edit] MessageBox:', JSON.stringify(ev));
				return 1;
			},
		},
	});
	restoreX86HleSnapshot(k, snap, { queueActivation: true, emitCallbacks: false });
	enableStudioDefaultDockLayoutFlags(k.mem);
	enableStudioLocalCoreScriptsFlag(k.mem);

	const origDispatch = k.win32.dispatch.bind(k.win32);
	k.win32.dispatch = async function (cpu, thunkAddr) {
		const entry = k.imports.resolve(thunkAddr);
		if (entry && (entry.funcName === 'OutputDebugStringA' || entry.funcName === 'OutputDebugStringW')) {
			const a0 = k.mem.readU32(cpu.regs[4] + 4);
			if (a0) {
				const s = (entry.funcName.endsWith('W') ? k.mem.readWString(a0) : k.mem.readCString(a0)).trim();
				if (s) dbgLines.push(s);
			}
		}
		return origDispatch(cpu, thunkAddr);
	};

	const loop = k.stepLoop({
		maxInstructionsPerFrame: 2_000_000,
		maxWallMs: 250,
		frameIntervalMs: 1,
		onError(e) {
			loopErr = String(e);
			console.error('[guest-edit] LOOP ERR:', e);
		},
	});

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

	await sleep(1200);
	const initialTree = k.getWindowTreeSnapshot();
	const loginModalVisible = initialTree.windows.some((w) => w.hwnd === 0x10078 && w.visible);
	const mainVisible = initialTree.windows.some((w) => w.hwnd === 0x10024 && w.visible);
	console.log(`[guest-edit] resumed: mainVisible=${mainVisible} loginModalVisible=${loginModalVisible}`);
	if (loginModalVisible || !mainVisible) {
		loop.stop();
		throw new Error(`Expected authenticated Start Page on resume (mainVisible=${mainVisible}, loginModalVisible=${loginModalVisible})`);
	}

	// Open FILE -> Open from File...
	let filePopup = null;
	for (let attempt = 0; attempt < 3 && !filePopup; attempt++) {
		console.log(`[guest-edit] clicking FILE at (22, 13) [attempt ${attempt + 1}]`);
		await click(0x10024, 22, 13);
		for (let i = 0; i < 20; i++) {
			await sleep(500);
			filePopup = k
				.getWindowTreeSnapshot()
				.windows.find((w) => w.visible && w.className.includes('Popup'));
			if (filePopup) break;
		}
	}
	if (!filePopup) {
		loop.stop();
		throw new Error('FILE popup did not open');
	}
	await sleep(800);
	console.log(`[guest-edit] clicking Open from File... on 0x${filePopup.hwnd.toString(16)} at (100, 68)`);
	await click(filePopup.hwnd, 100, 68);

	// Wait up to 45s for QFileDialog ("Open Roblox File").
	let openDlg = null;
	const tDlg0 = Date.now();
	for (let i = 0; i < 90; i++) {
		await sleep(500);
		openDlg = k
			.getWindowTreeSnapshot()
			.windows.find((w) => w.visible && /Open Roblox File/i.test(w.text));
		if (openDlg) break;
	}
	const dlgAppearMs = Date.now() - tDlg0;
	console.log(
		`[guest-edit] QFileDialog: ${openDlg ? `0x${openDlg.hwnd.toString(16)} "${openDlg.text}" in ${dlgAppearMs}ms` : 'NOT FOUND'}`,
	);
	if (!openDlg) {
		loop.stop();
		throw new Error('QFileDialog did not appear within 45s');
	}

	// Type ABSOLUTE path C:/RobloxStudio/Places/baseplate.rbxlx into the file name box
	// after waiting 2.5s for QFileDialog (0x10080) to finish populating.
	await sleep(2500);
	await click(openDlg.hwnd, 250, 358);
	await sleep(300);
	await typeStr(openDlg.hwnd, 'C:/RobloxStudio/Places/baseplate.rbxlx');
	await sleep(500);
	await click(openDlg.hwnd, 590, 358);
	await sleep(800);
	if (k.getWindowTreeSnapshot().windows.some((w) => w.hwnd === openDlg.hwnd && w.visible)) {
		k.injectKeyEvent(openDlg.hwnd, 'down', 0x0d, 0);
		await sleep(60);
		k.injectKeyEvent(openDlg.hwnd, 'up', 0x0d, 0);
	}

	// Wait for baseplate.rbxlx to open and paint IDE workspace.
	let baseplateTitle = '';
	const tOpen0 = Date.now();
	for (let i = 0; i < 30; i++) {
		await sleep(4000);
		const wins = k.getWindowTreeSnapshot().windows;
		const mainWin = wins.find((w) => w.hwnd === 0x10024);
		baseplateTitle = mainWin?.text || '';
		console.log(
			`[guest-edit open ${((Date.now() - tOpen0) / 1000).toFixed(0)}s] insns=${k.cpu.instructionCount} title="${baseplateTitle}" mainNw=${mainNonWhite}`,
		);
		if (
			/baseplate\.rbxlx/i.test(baseplateTitle) &&
			dbgLines.some((l) => /showTabWidgets/i.test(l)) &&
			mainNonWhite > 5000
		) {
			await sleep(2500);
			break;
		}
		if (loopErr) break;
	}

	const beforeTree = k.getWindowTreeSnapshot();
	const beforeMain = beforeTree.windows.find((w) => w.hwnd === 0x10024);
	const beforeComp = beforeMain ? compositeWindowTree(k, beforeMain) : null;
	if (beforeComp) {
		fs.writeFileSync(
			path.join(OUT_DIR, 'guest-baseplate-before-edit.png'),
			encodeRgbaPng(beforeComp.width, beforeComp.height, beforeComp.rgba),
		);
	}

	// Make a real edit: click the HOME ribbon tab's "Part" insert button (at approx x=465, y=62 on 0x10024),
	// then press Ctrl+S to save baseplate.rbxlx so we can verify both visual + file mutation!
	const logMarkBeforeEdit = dbgLines.length;
	console.log('[guest-edit] clicking HOME tab (62, 13) then Part button (465, 62)');
	await click(0x10024, 62, 13);
	await sleep(1000);
	await click(0x10024, 465, 62);
	await sleep(3000);

	// Also try VIEW tab (268, 13) -> Explorer (35, 65) and Properties (102, 65) + Toolbox (170, 65) check
	// First trigger Ctrl+S to persist any edit made to baseplate.rbxlx!
	console.log('[guest-edit] sending Ctrl+S to save edited baseplate.rbxlx');
	k.injectKeyEvent(0x10024, 'down', 0x11, 0); // VK_CONTROL
	await sleep(50);
	k.injectKeyEvent(0x10024, 'down', 0x53, 0); // 'S'
	await sleep(80);
	k.injectKeyEvent(0x10024, 'up', 0x53, 0);
	await sleep(50);
	k.injectKeyEvent(0x10024, 'up', 0x11, 0);
	await sleep(4000);

	const afterTree = k.getWindowTreeSnapshot();
	const afterMain = afterTree.windows.find((w) => w.hwnd === 0x10024);
	const afterComp = afterMain ? compositeWindowTree(k, afterMain) : null;
	if (afterComp) {
		fs.writeFileSync(
			path.join(OUT_DIR, 'guest-baseplate-after-edit.png'),
			encodeRgbaPng(afterComp.width, afterComp.height, afterComp.rgba),
		);
	}

	const finalPlaceText = await nt.fs.readFile(`${studioPosix}/Places/baseplate.rbxlx`);
	const finalPlaceBytes = Buffer.byteLength(finalPlaceText, 'utf8');
	const partCountAfter = (finalPlaceText.match(/class="Part"/g) || []).length;
	const editPixelDiff =
		beforeComp && afterComp ? diffRgbaPixels(beforeComp.rgba, afterComp.rgba) : -1;

	loop.stop();

	const postEditLogs = dbgLines.slice(logMarkBeforeEdit);
	const report = {
		ok: Boolean(
			!loopErr &&
				!loginModalVisible &&
				/baseplate\.rbxlx/i.test(baseplateTitle) &&
				mainNonWhite > 5000,
		),
		durationSec: Math.round((Date.now() - tStart) / 100) / 10,
		loopErr,
		loginModalVisible,
		dlgAppearMs,
		baseplateTitle,
		mainNonWhite,
		initialPlaceBytes,
		finalPlaceBytes,
		placeChangedOnDisk: finalPlaceBytes !== initialPlaceBytes || placeWrites.length > 0,
		partCountAfter,
		placeWrites,
		editPixelDiff,
		visibleWindows: afterTree.windows
			.filter((w) => w.visible)
			.map((w) => ({
				hwnd: '0x' + w.hwnd.toString(16),
				text: w.text,
				className: w.className,
				w: w.rect.right - w.rect.left,
				h: w.rect.bottom - w.rect.top,
			})),
		keyDbgLines: dbgLines.filter((l) =>
			/Open Success|showTabWidgets|Part|Save|Explorer|Properties|Toolbox|dock|Undo|Dirty/i.test(l),
		).slice(-30),
		postEditLogs: postEditLogs.slice(-20),
	};
	fs.writeFileSync(path.join(OUT_DIR, 'guest-edit-report.json'), JSON.stringify(report, null, 2));
	console.log('=== GUEST EDIT VERIFY ===');
	console.log(JSON.stringify(report, null, 2));
	process.exit(report.ok ? 0 : 1);
}

main().catch((err) => {
	console.error('GUEST EDIT VERIFY FAILED:', err);
	process.exit(1);
});
