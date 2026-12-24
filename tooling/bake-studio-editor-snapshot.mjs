#!/usr/bin/env node
// Upgrade our clean, fresh-OAuth authenticated snapshot (studio-auth.manifest.json,
// real GUID A5A73211-44BC-4B3D-B5EB-473F5E47CB48, zero stale outage errors) from
// StartPageLogin ("Logging in...") to State A: OPEN BASEPLATE EDITOR
// (FILE + HOME/MODEL/TEST/VIEW/PLUGINS Ribbon + Collaborate + Roblox v +
// baseplate.rbxlx tab + Explorer/Properties docks + 0x10074 hidden).

import crypto from 'node:crypto';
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
const {
	decodeHleSnapshot,
	encodeHleSnapshot,
	restoreX86HleSnapshot,
	saveX86HleSnapshot,
} = await import('../src/nt/x86hle/hleSnapshot.ts');
const {
	ROBLOX_STUDIO_DOCK_LAYOUT_VAS,
	enableStudioDefaultDockLayoutFlags,
	enableStudioLocalCoreScriptsFlag,
} = await import('../src/nt/x86hle/robloxDockLayout.ts');
const {
	ROBLOX_STUDIO_GRAPHICS_VAS,
	enableStudioOpenGLViewportFlags,
} = await import('../src/nt/x86hle/webgl2Bridge.ts');

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const STAGE_DIR = '/home/dev/.cache/vibeos-roblox-studio/stage';
const AUTH_SNAP_DIR = path.join(ROOT, 'public/app-bundles/roblox-studio/auth-snapshot');
const OUT_PUBLIC_DIR = path.join(ROOT, 'public/app-bundles/roblox-studio/auth-snapshot');
const OUT_DIST_DIR = path.join(ROOT, 'dist/app-bundles/roblox-studio/auth-snapshot');
const ARTIFACTS_DIR = path.join(ROOT, '.studio-e2e-artifacts');
const RAW_CHUNK_SIZE = 24 * 1024 * 1024;

function argValue(name, fallback) {
	const prefix = `--${name}=`;
	const hit = process.argv.find((a) => a.startsWith(prefix));
	return hit ? hit.slice(prefix.length) : fallback;
}

const JIT_TIERING = argValue('jit', 'eager');
const BODY_PIXEL_THRESHOLD = Number(argValue('body-threshold', '35000'));
const REPORT_PATH = path.resolve(
	ROOT,
	argValue('report', '.studio-e2e-artifacts/bake-studio-editor-report.json'),
);
fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });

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
function countNonWhiteAll(rgba, step = 1) {
	if (!rgba) return 0;
	let n = 0;
	const stride = step * 4;
	for (let i = 0; i < rgba.length; i += stride) {
		if (rgba[i + 3] > 0 && (rgba[i] < 245 || rgba[i + 1] < 245 || rgba[i + 2] < 245)) n++;
	}
	return n;
}
function countLowerBodyNonWhite(width, height, rgba, startY = 260) {
	if (!rgba || width <= 0 || height <= startY) return 0;
	let n = 0;
	for (let y = startY; y < height; y++) {
		const row = y * width * 4;
		for (let x = 0; x < width; x++) {
			const i = row + x * 4;
			if (rgba[i + 3] > 0 && (rgba[i] < 245 || rgba[i + 1] < 245 || rgba[i + 2] < 245)) n++;
		}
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
		if (fb && fb.width > 0 && fb.height > 0 && countNonWhiteAll(fb.rgba, 16) > 0) {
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
			const isRbxAsset = /\/(content|extracontent)\//.test(np);
			if (dirs.has(np)) return { type: 'dir', isDirectory: true, isFile: false, size: 0, mtimeMs: 0 };
			const b = files.get(np);
			if (b) {
				if (isRbxAsset && /translations|datamodelpatch|corescripts\/(starter|connection|loading)/i.test(np)) {
					console.log(`[rbxasset] HIT ${np} (${b.byteLength}B)`);
				}
				return { type: 'file', isDirectory: false, isFile: true, size: b.byteLength, mtimeMs: 0 };
			}
			if (isRbxAsset) {
				console.log(`[rbxasset] MISS ${np}`);
			}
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
	// Stage baseplate.rbxlx both in Places/ and in QFileDialog's default Look in: directory.
	await nt.fs.writeFile(`${cwdPosix}/Places/baseplate.rbxlx`, MINIMAL_RBXLX);
	await nt.fs.writeFile(
		nt.objectManager.windowsToPosix('C:\\Users\\user\\AppData\\Local\\baseplate.rbxlx'),
		MINIMAL_RBXLX,
	);
	// Seed user profile directories and place-IDE-state XML files so guest open does not ENOENT.
	await nt.fs.mkdir(nt.objectManager.windowsToPosix('C:\\Users\\user\\AppData\\Local\\Roblox\\placeidestate'));
	await nt.fs.mkdir(nt.objectManager.windowsToPosix('C:\\Users\\user\\AppData\\Local\\Roblox\\plugins'));
	const SEED_XML = '<roblox version="4"></roblox>\n';
	await nt.fs.writeFile(
		nt.objectManager.windowsToPosix('C:\\Users\\user\\AppData\\Local\\Roblox\\placeidestate\\placeidestate1111311078.xml'),
		SEED_XML,
	);
	await nt.fs.writeFile(
		nt.objectManager.windowsToPosix('C:\\Users\\user\\AppData\\Local\\Roblox\\placeidestate\\placeidestate_2042954939_debuggerdata.xml'),
		SEED_XML,
	);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
	const tStart = Date.now();
	const runtimeBundlePath = path.join(ROOT, 'dist/vibestudio-runtime/vibestudio-runtime.js');
	const runtimeBundleSha256 = fs.existsSync(runtimeBundlePath)
		? crypto.createHash('sha256').update(fs.readFileSync(runtimeBundlePath)).digest('hex')
		: null;

	const prevManifest = JSON.parse(
		fs.readFileSync(path.join(AUTH_SNAP_DIR, 'studio-auth.manifest.json'), 'utf8'),
	);
	const prevRaw = Buffer.concat(
		prevManifest.chunks.map((c) => zlib.gunzipSync(fs.readFileSync(path.join(AUTH_SNAP_DIR, c.name)))),
	);
	const prevSnap = decodeHleSnapshot(
		new Uint8Array(prevRaw.buffer, prevRaw.byteOffset, prevRaw.byteLength),
	);

	const nt = new NtKernel(createMemoryFs());
	await nt.init();
	await mountStageDir(nt, nt.objectManager.windowsToPosix('C:\\RobloxStudio').replace(/\/+$/, ''));

	const dbgLines = [];
	const openStreams = new Set();
	let mainNonWhite = 0;
	let loopErr = null;

	const baseNet = createDefaultWinNetTransport();
	const netTransport = {
		...baseNet,
		openStream: baseNet.openStream
			? (host, port, kind) => {
					const s = baseNet.openStream(host, port, kind);
					openStreams.add(s);
					return s;
				}
			: undefined,
	};
	const countActiveStreams = () => {
		let n = 0;
		for (const s of openStreams) if (!s.closed) n++;
		return n;
	};

	const k = new X86HleKernel({
		kernel: nt,
		compatProfile: 'win10',
		jitTiering: JIT_TIERING,
		memoryMb: 256,
		maxMemoryMb: 1024,
		env: {
			QT_OPENGL: 'angle',
			QSG_RENDER_LOOP: process.env.QSG_RENDER_LOOP || 'threaded',
		},
		netTransport,
		callbacks: {
			onFramebufferUpdate(hwnd, _w, _h, rgba) {
				if (hwnd === 0x10024) mainNonWhite = countNonWhiteAll(rgba, 16);
			},
			onMessageBox(ev) {
				console.log('[bake-editor] MessageBox:', JSON.stringify(ev));
				return 1;
			},
		},
	});
	await k.win32.gdi.fontsReady();
	k.mountedCwdWin = 'C:\\RobloxStudio';
	k.mountedCwdPosix = nt.objectManager.windowsToPosix('C:\\RobloxStudio');
	restoreX86HleSnapshot(k, prevSnap, { queueActivation: true, emitCallbacks: false });
	const fflagBefore = k.mem.readU8(
		ROBLOX_STUDIO_DOCK_LAYOUT_VAS.FFLAG_STUDIO_FIX_DOCS_ADDED_AFTER_RESTORE,
	);
	enableStudioDefaultDockLayoutFlags(k.mem);
	const fflagAfter = k.mem.readU8(
		ROBLOX_STUDIO_DOCK_LAYOUT_VAS.FFLAG_STUDIO_FIX_DOCS_ADDED_AFTER_RESTORE,
	);
	console.log(`[bake-editor] FFlagStudioFixDocsAddedAfterRestore: before=${fflagBefore} after=${fflagAfter}`);
	const corePatchBefore = k.mem.readU8(
		ROBLOX_STUDIO_DOCK_LAYOUT_VAS.FFLAG_LOAD_CORE_SCRIPTS_FROM_PATCH_ONLY,
	);
	enableStudioLocalCoreScriptsFlag(k.mem);
	const corePatchAfter = k.mem.readU8(
		ROBLOX_STUDIO_DOCK_LAYOUT_VAS.FFLAG_LOAD_CORE_SCRIPTS_FROM_PATCH_ONLY,
	);
	console.log(`[bake-editor] FFlagLoadCoreScriptsFromPatchOnly (0x05863b70): before=${corePatchBefore} after=${corePatchAfter}`);
	const gfxModeBefore = k.mem.readU32(ROBLOX_STUDIO_GRAPHICS_VAS.CACHED_GRAPHICS_MODE);
	const glDisableBefore = k.mem.readU8(ROBLOX_STUDIO_GRAPHICS_VAS.FFLAG_DEBUG_GRAPHICS_DISABLE_OPENGL);
	enableStudioOpenGLViewportFlags(k.mem);
	const gfxModeAfter = k.mem.readU32(ROBLOX_STUDIO_GRAPHICS_VAS.CACHED_GRAPHICS_MODE);
	const glDisableAfter = k.mem.readU8(ROBLOX_STUDIO_GRAPHICS_VAS.FFLAG_DEBUG_GRAPHICS_DISABLE_OPENGL);
	console.log(`[bake-editor] OpenGL viewport flags: CACHED_GRAPHICS_MODE ${gfxModeBefore}->${gfxModeAfter}, FFlagDebugGraphicsDisableOpenGL ${glDisableBefore}->${glDisableAfter}`);

	// Capture BAD baseline ("Logging in...") immediately on resume.
	const badPngPath = path.join(ARTIFACTS_DIR, 'bake-bad-logging-in.png');
	const goodCapturedPngPath = path.join(ARTIFACTS_DIR, 'bake-good-captured.png');
	const goodRestoredPngPath = path.join(ARTIFACTS_DIR, 'bake-good-restored.png');
	let badBodyNonWhite = 0;
	const initMain = k.getWindowTreeSnapshot().windows.find((w) => w.hwnd === 0x10024);
	if (initMain) {
		const compBad = compositeWindowTree(k, initMain);
		if (compBad) {
			badBodyNonWhite = countLowerBodyNonWhite(compBad.width, compBad.height, compBad.rgba, 260);
			fs.writeFileSync(badPngPath, encodeRgbaPng(compBad.width, compBad.height, compBad.rgba));
			console.log(`[bake-editor] BAD baseline lower-body nonWhite=${badBodyNonWhite} saved to ${badPngPath}`);
		}
	}

	let swapBuffersCount = 0;
	let mainPeekCount = 0;
	let mainCondWaitCount = 0;
	const origDispatch = k.win32.dispatch.bind(k.win32);
	k.win32.dispatch = async function (cpu, thunkAddr) {
		const entry = k.imports.resolve(thunkAddr);
		if (entry) {
			if (entry.funcName === 'SwapBuffers' || entry.funcName === 'wglSwapBuffers') {
				swapBuffersCount++;
			} else if (
				entry.funcName === 'PeekMessageW' ||
				entry.funcName === 'PeekMessageA' ||
				entry.funcName === 'GetMessageW' ||
				entry.funcName === 'MsgWaitForMultipleObjectsEx'
			) {
				mainPeekCount++;
			} else if (entry.funcName === '_Cnd_wait') {
				const retEip = k.mem.readU32(cpu.regs[4] >>> 0);
				if (retEip >= 0x00bed106 && retEip <= 0x00bed126) {
					mainCondWaitCount++;
				}
			}
		}
		if (entry && (entry.funcName === 'OutputDebugStringA' || entry.funcName === 'OutputDebugStringW')) {
			const a0 = k.mem.readU32(cpu.regs[4] + 4);
			if (a0) {
				const s = (entry.funcName.endsWith('W') ? k.mem.readWString(a0) : k.mem.readCString(a0)).trim();
				if (s) {
					dbgLines.push(s);
					if (/createAndShowIDEDoc|Open Success|showTabWidgets|RobloxIDEDoc|Cannot load|Error/i.test(s)) {
						console.log(`[DBG] ${s.slice(0, 260)}`);
					}
				}
			}
		}
		return origDispatch(cpu, thunkAddr);
	};

	const loop = k.stepLoop({
		maxInstructionsPerFrame: 5_000_000,
		maxWallMs: 400,
		frameIntervalMs: 0,
		onError(e) {
			loopErr = String(e);
			console.error('[bake-editor] LOOP ERR:', e);
		},
	});

	const click = async (hwnd, x, y) => {
		k.injectMouseEvent(hwnd, 'move', x, y, 0);
		k.injectMouseEvent(hwnd, 'ldown', x, y, 1);
		await sleep(80);
		k.injectMouseEvent(hwnd, 'lup', x, y, 0);
	};
	const typeCharsOnly = async (hwnd, str) => {
		for (const ch of str) {
			k.injectKeyEvent(hwnd, 'char', ch.charCodeAt(0), 0);
			await sleep(25);
		}
	};

	await sleep(1500);

	// 1. Open FILE -> Open from File...
	let filePopup = null;
	for (let attempt = 0; attempt < 3 && !filePopup; attempt++) {
		console.log(`[bake-editor] clicking FILE at (22, 13) [attempt ${attempt + 1}]`);
		await click(0x10024, 22, 13);
		for (let i = 0; i < 20; i++) {
			await sleep(400);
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
	console.log(`[bake-editor] clicking Open from File... on 0x${filePopup.hwnd.toString(16)} at (100, 68)`);
	await click(filePopup.hwnd, 100, 68);

	// 2. Wait up to 45s for QFileDialog ("Open Roblox File").
	let openDlg = null;
	for (let i = 0; i < 90; i++) {
		await sleep(500);
		openDlg = k
			.getWindowTreeSnapshot()
			.windows.find((w) => w.visible && /Open Roblox File/i.test(w.text));
		if (openDlg) break;
	}
	if (!openDlg) {
		loop.stop();
		throw new Error('QFileDialog did not appear within 45s');
	}
	console.log(`[bake-editor] QFileDialog appeared: 0x${openDlg.hwnd.toString(16)} "${openDlg.text}"`);
	await sleep(2500);

	// Type baseplate.rbxlx (in default Look in: C:\Users\user\AppData\Local) via WM_CHAR only.
	await click(openDlg.hwnd, 250, 358);
	await sleep(300);
	await typeCharsOnly(openDlg.hwnd, 'baseplate.rbxlx');
	await sleep(500);
	await click(openDlg.hwnd, 590, 358);
	await sleep(800);
	if (k.getWindowTreeSnapshot().windows.some((w) => w.hwnd === openDlg.hwnd && w.visible)) {
		k.injectKeyEvent(openDlg.hwnd, 'down', 0x0d, 0);
		await sleep(60);
		k.injectKeyEvent(openDlg.hwnd, 'up', 0x0d, 0);
	}

	// 3. Wait for baseplate.rbxlx editor to open, paint Ribbon + body, and quiesce sockets.
	let baseplateTitle = '';
	let goodBodyNonWhite = 0;
	let editorPainted = false;
	let prevPeekCount = 0;
	let prevCondWaitCount = 0;
	let capturedGuiEip = 0;
	let capturedGfxMode = 9;
	let capturedSwapBuffers = 0;
	const tOpen0 = Date.now();
	for (let i = 0; i < 60; i++) {
		await sleep(3000);
		const elapsed = (Date.now() - tOpen0) / 1000;
		const wins = k.getWindowTreeSnapshot().windows;
		const mainWin = wins.find((w) => w.hwnd === 0x10024);
		baseplateTitle = mainWin?.text || '';
		const activeStreams = countActiveStreams();
		const netHasActive = typeof k.win32.net?.hasActiveStreams === 'function' ? k.win32.net.hasActiveStreams() : false;
		const qvVis = wins.some((w) => w.hwnd === 0x10074 && w.visible);
		let compLowerNw = 0;
		if (mainWin) {
			const comp = compositeWindowTree(k, mainWin);
			if (comp) compLowerNw = countLowerBodyNonWhite(comp.width, comp.height, comp.rgba, 260);
		}
		const cachedGfxMode = k.mem.readU32(ROBLOX_STUDIO_GRAPHICS_VAS.CACHED_GRAPHICS_MODE);
		const guiEip = k.cpu.eip >>> 0;
		const peekDelta = mainPeekCount - prevPeekCount;
		const condWaitDelta = mainCondWaitCount - prevCondWaitCount;
		prevPeekCount = mainPeekCount;
		prevCondWaitCount = mainCondWaitCount;
		const msgQueueLen = Array.isArray(k.win32.messageQueue) ? k.win32.messageQueue.length : 0;
		const guiInPluginCondWait = (guiEip >= 0x00bed106 && guiEip <= 0x00bed126) || condWaitDelta > 0;
		const guiLoopActive = !guiInPluginCondWait && peekDelta > 0 && msgQueueLen < 500;
		console.log(
			`[bake-editor ${elapsed.toFixed(0)}s] insns=${k.cpu.instructionCount} title="${baseplateTitle}" mainNw16=${mainNonWhite} lowerBodyNw=${compLowerNw} qvVis=${qvVis} gfxMode=${cachedGfxMode} swapBuffers=${swapBuffersCount} guiEip=0x${guiEip.toString(16)} peekDelta=${peekDelta} condWaitDelta=${condWaitDelta} qLen=${msgQueueLen} activeStreams=${activeStreams} netActive=${netHasActive}`,
		);
		if (loopErr) throw new Error(`Guest loop error: ${loopErr}`);
		if (
			dbgLines.some((l) => /showTabWidgets/i.test(l)) &&
			!qvVis &&
			compLowerNw >= 100_000 &&
			cachedGfxMode !== 9 &&
			swapBuffersCount > 0 &&
			guiLoopActive &&
			activeStreams === 0 &&
			!netHasActive
		) {
			await sleep(2500);
			capturedGuiEip = k.cpu.eip >>> 0;
			capturedGfxMode = k.mem.readU32(ROBLOX_STUDIO_GRAPHICS_VAS.CACHED_GRAPHICS_MODE);
			capturedSwapBuffers = swapBuffersCount;
			goodBodyNonWhite = compLowerNw;
			editorPainted = true;
			break;
		}
	}

	const instructionCountAtCapture = k.cpu.instructionCount;
	const activeStreamsAtCapture = countActiveStreams();
	const openElapsedSec = Math.round((Date.now() - tOpen0) / 100) / 10;
	loop.stop();

	if (!editorPainted) {
		throw new Error(
			`Refusing to save snapshot: baseplate editor did not reach painted gate (title="${baseplateTitle}", lowerBodyNw=${goodBodyNonWhite}, threshold=${BODY_PIXEL_THRESHOLD})`,
		);
	}

	const finalTree = k.getWindowTreeSnapshot();
	const mainFinal = finalTree.windows.find((w) => w.hwnd === 0x10024);
	if (mainFinal) {
		const compGood = compositeWindowTree(k, mainFinal);
		if (compGood) {
			goodBodyNonWhite = countLowerBodyNonWhite(compGood.width, compGood.height, compGood.rgba, 260);
			fs.writeFileSync(
				goodCapturedPngPath,
				encodeRgbaPng(compGood.width, compGood.height, compGood.rgba),
			);
		}
	}

	// 4. Save new chunked HLE1 snapshot to public/ and dist/.
	const savedSnap = saveX86HleSnapshot(k, {
		appId: 'roblox-studio',
		stage: 'authenticated',
		codec: 'gzip',
	});
	const uncompressed = encodeHleSnapshot(savedSnap);
	const chunks = [];
	let totalBytes = 0;
	for (let off = 0, idx = 0; off < uncompressed.byteLength; off += RAW_CHUNK_SIZE, idx++) {
		const slice = uncompressed.subarray(off, Math.min(uncompressed.byteLength, off + RAW_CHUNK_SIZE));
		const gz = new Uint8Array(zlib.gzipSync(slice, { level: 6 }));
		const name = `studio-auth.hle1.part${String(idx).padStart(3, '0')}.gz`;
		const sha256 = crypto.createHash('sha256').update(gz).digest('hex');
		chunks.push({
			name,
			bytes: gz,
			byteLength: gz.byteLength,
			rawByteLength: slice.byteLength,
			codec: 'gzip',
			sha256,
		});
		totalBytes += gz.byteLength;
	}

	const manifest = {
		format: 'HLE1',
		version: 1,
		appId: 'roblox-studio',
		stage: 'authenticated',
		targetState: 'open-baseplate-editor',
		codec: 'gzip',
		chunkedCodec: 'gzip-per-chunk',
		bakedAt: new Date().toISOString(),
		runtimeBundleSha256,
		baseUrl: prevManifest.baseUrl,
		authenticatedUser: prevManifest.authenticatedUser,
		loginEvidence: prevManifest.loginEvidence,
		oauthDelivery: prevManifest.oauthDelivery,
		baseplateTitle,
		instructionCountAtCapture,
		openElapsedSec,
		badBodyNonWhite,
		goodBodyNonWhite,
		bodyPixelThreshold: BODY_PIXEL_THRESHOLD,
		activeStreamsAtCapture,
		totalBytes,
		rawBytes: uncompressed.byteLength,
		chunkSize: RAW_CHUNK_SIZE,
		chunks: chunks.map((c) => ({
			name: c.name,
			byteLength: c.byteLength,
			rawByteLength: c.rawByteLength,
			codec: c.codec,
			sha256: c.sha256,
		})),
	};
	const manifestJson = JSON.stringify(manifest, null, 2);
	const manifestSha256 = crypto.createHash('sha256').update(manifestJson).digest('hex');

	for (const outDir of [OUT_PUBLIC_DIR, OUT_DIST_DIR]) {
		fs.mkdirSync(outDir, { recursive: true });
		for (const f of fs.readdirSync(outDir)) {
			if (f.startsWith('studio-auth.hle1.part')) fs.unlinkSync(path.join(outDir, f));
		}
		for (const c of chunks) {
			fs.writeFileSync(path.join(outDir, c.name), c.bytes);
		}
		fs.writeFileSync(path.join(outDir, 'studio-auth.manifest.json'), manifestJson);
	}

	// 5. Verify restore into a fresh X86HleKernel and capture restored PNG.
	const tRestore0 = performance.now();
	const rejoined = Buffer.concat(chunks.map((c) => zlib.gunzipSync(c.bytes)));
	const decoded = decodeHleSnapshot(
		new Uint8Array(rejoined.buffer, rejoined.byteOffset, rejoined.byteLength),
	);
	const freshNt = new NtKernel(createMemoryFs());
	await freshNt.init();
	const freshKernel = new X86HleKernel({
		kernel: freshNt,
		compatProfile: 'win10',
		jitTiering: JIT_TIERING,
		memoryMb: 256,
		maxMemoryMb: 1024,
		netTransport: createDefaultWinNetTransport(),
	});
	await freshKernel.win32.gdi.fontsReady();
	freshKernel.mountedCwdWin = 'C:\\RobloxStudio';
	freshKernel.mountedCwdPosix = freshNt.objectManager.windowsToPosix('C:\\RobloxStudio');
	restoreX86HleSnapshot(freshKernel, decoded, { queueActivation: true, emitCallbacks: false });
	const restoreMs = Math.round((performance.now() - tRestore0) * 100) / 100;
	const restoredTree = freshKernel.getWindowTreeSnapshot();
	const restoredMain = restoredTree.windows.find((w) => w.hwnd === 0x10024);
	const restoredQvVis = restoredTree.windows.some((w) => w.hwnd === 0x10074 && w.visible);
	const restoredLoginVis = restoredTree.windows.some((w) => w.hwnd === 0x10078 && w.visible);
	const restoredTitle = restoredMain?.text || '';
	let restoredBodyNonWhite = 0;
	if (restoredMain) {
		const compRestored = compositeWindowTree(freshKernel, restoredMain);
		if (compRestored) {
			restoredBodyNonWhite = countLowerBodyNonWhite(
				compRestored.width,
				compRestored.height,
				compRestored.rgba,
				260,
			);
			fs.writeFileSync(
				goodRestoredPngPath,
				encodeRgbaPng(compRestored.width, compRestored.height, compRestored.rgba),
			);
		}
	}
	if (restoredQvVis || restoredLoginVis || restoredBodyNonWhite < 100_000) {
		throw new Error(
			`Restore gate failed: title="${restoredTitle}" qvVis=${restoredQvVis} loginVis=${restoredLoginVis} restoredBodyNonWhite=${restoredBodyNonWhite}`,
		);
	}

	const report = {
		ok: true,
		jitTiering: JIT_TIERING,
		targetState: 'open-baseplate-editor',
		runtimeBundleSha256,
		wallSec: Math.round((Date.now() - tStart) / 100) / 10,
		openElapsedSec,
		instructionCountAtCapture,
		activeStreamsAtCapture,
		baseplateTitle,
		badBodyNonWhite,
		goodBodyNonWhite,
		restoredBodyNonWhite,
		bodyPixelThreshold: BODY_PIXEL_THRESHOLD,
		pngPaths: {
			badLoggingIn: badPngPath,
			goodCaptured: goodCapturedPngPath,
			goodRestored: goodRestoredPngPath,
		},
		manifestSha256,
		chunkCount: chunks.length,
		totalCompressedBytes: totalBytes,
		rawBytes: uncompressed.byteLength,
		restoreMs,
		restoredWindowCount: restoredTree.windows.length,
		restoredVisibleWindows: restoredTree.windows
			.filter((w) => w.visible)
			.map((w) => ({ hwnd: '0x' + w.hwnd.toString(16), text: w.text, className: w.className })),
	};
	fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));
	console.log('=== EDITOR RE-BAKE COMPLETE ===');
	console.log(JSON.stringify(report, null, 2));
	process.exit(0);
}

main().catch((err) => {
	console.error('EDITOR RE-BAKE FAILED:', err);
	process.exit(1);
});
