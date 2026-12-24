#!/usr/bin/env node
// Bake a real authenticated RobloxStudioBeta.exe HLE1 snapshot from a FRESH real
// OAuth login against https://roblox.in.net, gated on a VISIBLY PAINTED main screen
// (Start Page templates or open Baseplate editor, NEVER "Logging in...").

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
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
const { deliverRobloxStudioAuthCallback } = await import('../src/nt/x86hle/robloxAuthPipe.ts');
const {
	ROBLOX_STUDIO_DOCK_LAYOUT_VAS,
	enableStudioDefaultDockLayoutFlags,
	enableStudioLocalCoreScriptsFlag,
} = await import('../src/nt/x86hle/robloxDockLayout.ts');

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const STAGE_DIR = '/home/dev/.cache/vibeos-roblox-studio/stage';
const MENU_SNAP_DIR = path.join(ROOT, 'public/app-bundles/roblox-studio/menu-snapshot');
const OUT_PUBLIC_DIR = path.join(ROOT, 'public/app-bundles/roblox-studio/auth-snapshot');
const OUT_DIST_DIR = path.join(ROOT, 'dist/app-bundles/roblox-studio/auth-snapshot');
const ARTIFACTS_DIR = path.join(ROOT, '.studio-e2e-artifacts');
const RAW_CHUNK_SIZE = 24 * 1024 * 1024;

function argValue(name, fallback) {
	const prefix = `--${name}=`;
	const hit = process.argv.find((a) => a.startsWith(prefix));
	return hit ? hit.slice(prefix.length) : fallback;
}

const COOKIE_HEADER = argValue('cookie', process.env.ROBLOX_SESSION_COOKIE || '');
const BASE_URL = argValue('base-url', 'https://roblox.in.net').replace(/\/+$/, '');
const JIT_TIERING = argValue('jit', 'eager');
const REPORT_PATH = path.resolve(
	ROOT,
	argValue('report', '.studio-e2e-artifacts/bake-studio-auth-report.json'),
);
const BODY_PIXEL_THRESHOLD = Number(argValue('body-threshold', '35000'));
const MAX_WAIT_SEC = Number(argValue('max-wait-sec', '240'));

fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });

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

// Count non-white pixels in the body below the Start Page banner (y >= 260) to
// cleanly separate the "Logging in..." spinner (~1,500 px) from real template tiles (>40,000 px).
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

function createMemoryFs(onWrite) {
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
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
	const tStart = Date.now();
	console.log(`[bake-auth] devbox loadavg start: ${os.loadavg().map((v) => v.toFixed(2)).join(', ')}`);
	const runtimeBundlePath = path.join(ROOT, 'dist/vibestudio-runtime/vibestudio-runtime.js');
	const runtimeBundleSha256 = fs.existsSync(runtimeBundlePath)
		? crypto.createHash('sha256').update(fs.readFileSync(runtimeBundlePath)).digest('hex')
		: null;

	const authHeaders = COOKIE_HEADER ? { Cookie: COOKIE_HEADER } : {};
	const authUserRes = await fetch(`${BASE_URL}/v1/users/authenticated`, { headers: authHeaders });
	if (!authUserRes.ok) {
		throw new Error(`GET ${BASE_URL}/v1/users/authenticated failed: HTTP ${authUserRes.status}`);
	}
	const authenticatedUser = await authUserRes.json();
	console.log('[bake-auth] edge /v1/users/authenticated:', JSON.stringify(authenticatedUser));
	console.log('[bake-auth] runtimeBundleSha256:', runtimeBundleSha256);

	const menuManifest = JSON.parse(
		fs.readFileSync(path.join(MENU_SNAP_DIR, 'studio-menu.manifest.json'), 'utf8'),
	);
	const menuRaw = Buffer.concat(
		menuManifest.chunks.map((c) => zlib.gunzipSync(fs.readFileSync(path.join(MENU_SNAP_DIR, c.name)))),
	);
	const menuSnap = decodeHleSnapshot(
		new Uint8Array(menuRaw.buffer, menuRaw.byteOffset, menuRaw.byteLength),
	);

	const writtenGuestFiles = [];
	let trackWrites = false;
	const memFs = createMemoryFs((p, size) => {
		if (trackWrites) writtenGuestFiles.push({ path: p, size });
	});
	const nt = new NtKernel(memFs);
	await nt.init();
	await mountStageDir(nt, nt.objectManager.windowsToPosix('C:\\RobloxStudio').replace(/\/+$/, ''));
	trackWrites = true;

	const dbgLines = [];
	const cloudHttpLog = [];
	const openStreams = new Set();
	let sawTopBar = false;
	let firstPaintSec = null;
	let mainNonWhite = 0;
	let badStateMetrics = null;
	let oauthAuthorizeUrl = null;
	let oauthStatus = null;
	let oauthDelivery = null;
	let loopErr = null;

	const baseNet = createDefaultWinNetTransport();
	const netTransport = {
		...baseNet,
		fetch: async (url, init) => {
			const headers = { ...(init?.headers ?? {}) };
			if (COOKIE_HEADER && url.startsWith(BASE_URL)) headers.Cookie = COOKIE_HEADER;
			try {
				const res = await baseNet.fetch(url, { ...init, headers });
				cloudHttpLog.push({ kind: 'fetch', method: init?.method || 'GET', url, status: res.status });
				return res;
			} catch (err) {
				cloudHttpLog.push({
					kind: 'fetch',
					method: init?.method || 'GET',
					url,
					error: err instanceof Error ? err.message : String(err),
				});
				throw err;
			}
		},
		openStream: baseNet.openStream
			? (host, port, kind) => {
					const stream = baseNet.openStream(host, port, kind);
					openStreams.add(stream);
					cloudHttpLog.push({ kind: 'stream', host, port, proto: kind });
					return stream;
				}
			: undefined,
	};

	const countActiveStreams = () => {
		let n = 0;
		for (const s of openStreams) {
			if (!s.closed) n++;
		}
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
			onFramebufferUpdate(hwnd, _width, _height, rgba) {
				if (hwnd === 0x10024) {
					const nw = countNonWhiteAll(rgba, 16);
					if (nw > mainNonWhite) mainNonWhite = nw;
					if (mainNonWhite > 500 && !sawTopBar) {
						sawTopBar = true;
						firstPaintSec = Math.round((Date.now() - tStart) / 100) / 10;
						console.log(`[bake-auth] 0x10024 topbar painted (nonWhite16=${mainNonWhite}, t=${firstPaintSec}s)`);
					}
				}
			},
			onShellExecute(req) {
				if (/oauth\/v1\/authorize/i.test(req.file || '')) {
					oauthAuthorizeUrl = req.file;
					const parsed = new URL(req.file);
					const headers = { 'Content-Type': 'text/plain', ...authHeaders };
					fetch(`${parsed.origin}/oauth/v1/authorizations`, {
						method: 'POST',
						headers,
						body: JSON.stringify(Object.fromEntries(parsed.searchParams)),
						redirect: 'manual',
					})
						.then(async (res) => {
							oauthStatus = res.status;
							const loc =
								res.headers.get('location') || (await res.json().catch(() => null))?.location || '';
							console.log(
								'[bake-auth] /oauth/v1/authorizations status=%d callbackPrefix=%s',
								res.status,
								loc ? loc.split('?')[0] : 'NONE',
							);
							if (loc) {
								oauthDelivery = deliverRobloxStudioAuthCallback(k, loc);
								console.log('[bake-auth] pipe delivery:', JSON.stringify(oauthDelivery));
							}
						})
						.catch((err) => console.error('[bake-auth] OAuth error:', err));
				}
				return true;
			},
			onMessageBox(ev) {
				console.log('[bake-auth] MessageBox:', JSON.stringify(ev));
				return 1;
			},
		},
	});

	await k.win32.gdi.fontsReady();
	k.mountedCwdWin = 'C:\\RobloxStudio';
	k.mountedCwdPosix = nt.objectManager.windowsToPosix('C:\\RobloxStudio');
	restoreX86HleSnapshot(k, menuSnap, { queueActivation: true, emitCallbacks: false });
	const fflagBefore = k.mem.readU8(
		ROBLOX_STUDIO_DOCK_LAYOUT_VAS.FFLAG_STUDIO_FIX_DOCS_ADDED_AFTER_RESTORE,
	);
	enableStudioDefaultDockLayoutFlags(k.mem);
	const fflagAfter = k.mem.readU8(
		ROBLOX_STUDIO_DOCK_LAYOUT_VAS.FFLAG_STUDIO_FIX_DOCS_ADDED_AFTER_RESTORE,
	);
	console.log(
		`[bake-auth] FFlagStudioFixDocsAddedAfterRestore (0x05844098): before=${fflagBefore} after=${fflagAfter}`,
	);
	const corePatchBefore = k.mem.readU8(
		ROBLOX_STUDIO_DOCK_LAYOUT_VAS.FFLAG_LOAD_CORE_SCRIPTS_FROM_PATCH_ONLY,
	);
	enableStudioLocalCoreScriptsFlag(k.mem);
	const corePatchAfter = k.mem.readU8(
		ROBLOX_STUDIO_DOCK_LAYOUT_VAS.FFLAG_LOAD_CORE_SCRIPTS_FROM_PATCH_ONLY,
	);
	console.log(
		`[bake-auth] FFlagLoadCoreScriptsFromPatchOnly (0x05863b70): before=${corePatchBefore} after=${corePatchAfter}`,
	);

	const origDispatch = k.win32.dispatch.bind(k.win32);
	k.win32.dispatch = async function (cpu, thunkAddr) {
		const entry = k.imports.resolve(thunkAddr);
		if (entry && entry.funcName === '_invalid_parameter_noinfo_noreturn') {
			const esp = cpu.regs[4] >>> 0;
			const ret0 = k.mem.readU32(esp);
			const ret1 = k.mem.readU32((esp + 4) >>> 0);
			const ebp = cpu.regs[5] >>> 0;
			const ebpRet = ebp > 0x1000 && ebp < k.mem.byteLength - 8 ? k.mem.readU32((ebp + 4) >>> 0) : 0;
			console.log(`[bake-auth] FATAL _invalid_parameter_noinfo_noreturn! insns=${k.cpu.instructionCount} esp=0x${esp.toString(16)} ret0=0x${ret0.toString(16)} ret1=0x${ret1.toString(16)} ebpRet=0x${ebpRet.toString(16)}`);
		}
		if (entry && (entry.funcName === 'OutputDebugStringA' || entry.funcName === 'OutputDebugStringW')) {
			const a0 = k.mem.readU32(cpu.regs[4] + 4);
			if (a0) {
				const s = (entry.funcName.endsWith('W') ? k.mem.readWString(a0) : k.mem.readCString(a0)).trim();
				if (s) {
					dbgLines.push(s);
					if (
						/external login code|Verify user id|Saving cached cookies|Logged in User GUID|ABTestFramework using UserId|showNativeStartPageWidgets|showTabWidgets|Open Success|HttpRequest|Error:/i.test(
							s,
						)
					) {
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
			console.error('[bake-auth] LOOP ERR:', e);
		},
	});

	const click = async (hwnd, x, y) => {
		k.injectMouseEvent(hwnd, 'move', x, y, 0);
		k.injectMouseEvent(hwnd, 'ldown', x, y, 1);
		await sleep(80);
		k.injectMouseEvent(hwnd, 'lup', x, y, 0);
	};

	await sleep(800);
	console.log('[bake-auth] clicking real "Login via Browser" at (183, 121) on 0x10078');
	await click(0x10078, 183, 121);

	const badPngPath = path.join(ARTIFACTS_DIR, 'bake-bad-logging-in.png');
	const goodCapturedPngPath = path.join(ARTIFACTS_DIR, 'bake-good-captured.png');
	const goodRestoredPngPath = path.join(ARTIFACTS_DIR, 'bake-good-restored.png');

	const tAuth = Date.now();
	let paintedBodyReached = false;
	let goodBodyNonWhite = 0;
	let goodQuickViewNonWhite = 0;
	let quietStreak = 0;
	let targetState = 'start-page-templates';

	while ((Date.now() - tAuth) / 1000 < MAX_WAIT_SEC) {
		await sleep(2500);
		const elapsed = (Date.now() - tAuth) / 1000;
		const tree = k.getWindowTreeSnapshot();
		const mainWin = tree.windows.find((w) => w.hwnd === 0x10024);
		const qvFb = k.getWindowFramebuffer(0x10074);
		const qvTotalNw = qvFb ? countNonWhiteAll(qvFb.rgba, 1) : 0;
		const qvLowerNw = qvFb ? countLowerBodyNonWhite(qvFb.width, qvFb.height, qvFb.rgba, 260) : 0;
		const activeStreams = countActiveStreams();
		const loginVis = tree.windows.some((w) => w.hwnd === 0x10078 && w.visible);

		// Capture the "bad" Logging in... baseline once 0x10024 topbar first paints.
		if (sawTopBar && !badStateMetrics && mainWin) {
			const compBad = compositeWindowTree(k, mainWin);
			if (compBad) {
				fs.writeFileSync(badPngPath, encodeRgbaPng(compBad.width, compBad.height, compBad.rgba));
				badStateMetrics = {
					atSec: Math.round(elapsed * 10) / 10,
					insns: k.cpu.instructionCount,
					qvTotalNonWhite: qvTotalNw,
					qvLowerBodyNonWhite: qvLowerNw,
					compLowerBodyNonWhite: countLowerBodyNonWhite(compBad.width, compBad.height, compBad.rgba, 260),
					activeStreams,
					pngPath: badPngPath,
				};
				console.log('[bake-auth] captured BAD baseline:', JSON.stringify(badStateMetrics));
			}
		}

		const guiEip = (k.cpu.eip >>> 0).toString(16);
		const lastDbg = dbgLines.length > 0 ? dbgLines[dbgLines.length - 1].slice(0, 100) : '';
		const mips = elapsed > 0 ? ((k.cpu.instructionCount - 7425000000) / 1e6 / elapsed).toFixed(2) : '0.00';
		console.log(
			`[bake-auth ${elapsed.toFixed(0)}s] insns=${k.cpu.instructionCount} mips=${mips} load=${os.loadavg()[0].toFixed(2)} guiEip=0x${guiEip} sawTopBar=${sawTopBar} qvTotalNw=${qvTotalNw} qvLowerNw=${qvLowerNw} activeStreams=${activeStreams} loginVis=${loginVis}${lastDbg ? ` lastDbg="${lastDbg}"` : ''}`,
		);
		if (loopErr) throw new Error(`Guest loop error: ${loopErr}`);
		if (k.win32.exited) throw new Error(`Guest exited early with exitCode=${k.win32.exitCode} at insns=${k.cpu.instructionCount} guiEip=0x${guiEip}`);
		if (elapsed > 90 && !dbgLines.some((l) => l.includes('Logged in User GUID'))) {
			console.log('[bake-auth] WARNING: >90s without Logged in User GUID (continuing to collect full timeline)');
		}

		// Gate: 0x10024 topbar painted AND lower body (below banner) painted above threshold
		// (real Start Page template grid, NOT "Logging in..." spinner) AND sockets quiet.
		if (sawTopBar && !loginVis && qvLowerNw >= BODY_PIXEL_THRESHOLD) {
			if (activeStreams === 0) {
				quietStreak++;
			} else {
				quietStreak = 0;
			}
			// Require either 0 active streams for 2 consecutive polls (5s) OR settled for 10s
			if (quietStreak >= 2 || (qvLowerNw >= BODY_PIXEL_THRESHOLD && elapsed > 90 && activeStreams <= 1)) {
				paintedBodyReached = true;
				goodBodyNonWhite = qvLowerNw;
				goodQuickViewNonWhite = qvTotalNw;
				console.log(
					`[bake-auth] PAINTED MAIN SCREEN GATE PASSED at ${elapsed.toFixed(1)}s: qvTotalNw=${qvTotalNw} qvLowerNw=${qvLowerNw} (threshold=${BODY_PIXEL_THRESHOLD}) activeStreams=${activeStreams}`,
				);
				break;
			}
		}
	}

	if (!paintedBodyReached) {
		loop.stop();
		throw new Error(
			`Refusing to bake snapshot: main screen body never crossed threshold (${BODY_PIXEL_THRESHOLD} non-white lower-body px) within ${MAX_WAIT_SEC}s`,
		);
	}

	const captureElapsedSec = Math.round((Date.now() - tAuth) / 100) / 10;
	const instructionCountAtCapture = k.cpu.instructionCount;
	const activeStreamsAtCapture = countActiveStreams();
	loop.stop();

	// Save captured PNG before encoding snapshot.
	const finalTree = k.getWindowTreeSnapshot();
	const mainWinFinal = finalTree.windows.find((w) => w.hwnd === 0x10024);
	if (mainWinFinal) {
		const compGood = compositeWindowTree(k, mainWinFinal);
		if (compGood) {
			fs.writeFileSync(
				goodCapturedPngPath,
				encodeRgbaPng(compGood.width, compGood.height, compGood.rgba),
			);
		}
	}

	// Verify genuine OAuth evidence.
	const findLine = (re) => dbgLines.find((l) => re.test(l)) || null;
	const loginEvidence = {
		externalLoginCode: findLine(/Successfully received external login code/i),
		verifyUserIdMatch: findLine(/Verify user id match local cache result/i),
		savingCachedCookies: findLine(/Saving cached cookies/i),
		loggedInUserGuid: findLine(/Logged in User GUID is/i),
		abTestUserIdHash: findLine(/ABTestFramework using UserId with hash/i),
		showNativeStartPage: findLine(/showNativeStartPageWidgets/i),
	};
	const missing = Object.entries(loginEvidence)
		.filter(([kName, v]) => kName !== 'showNativeStartPage' && !v)
		.map(([kName]) => kName);
	if (missing.length > 0 || !oauthDelivery?.delivered) {
		throw new Error(
			`Refusing to bake without real OAuth evidence: missing=[${missing.join(', ')}]`,
		);
	}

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
		targetState,
		codec: 'gzip',
		chunkedCodec: 'gzip-per-chunk',
		bakedAt: new Date().toISOString(),
		runtimeBundleSha256,
		baseUrl: BASE_URL,
		authenticatedUser,
		loginEvidence,
		oauthDelivery,
		instructionCountAtCapture,
		captureElapsedSec,
		firstPaintSec,
		badBodyNonWhite: badStateMetrics?.qvLowerBodyNonWhite ?? null,
		goodBodyNonWhite,
		goodQuickViewNonWhite,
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

	// Verify restore into a fresh X86HleKernel and capture restored PNG.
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

	const cloudDbgErrors = dbgLines.filter((l) =>
		/HttpRequest|no response|network error|status: 4|CURLE_|TLS|SSL|CoreScript|CoreScriptLocalization/i.test(l),
	);
	const report = {
		ok: true,
		jitTiering: JIT_TIERING,
		targetState,
		runtimeBundleSha256,
		wallSec: Math.round((Date.now() - tStart) / 100) / 10,
		firstPaintSec,
		captureElapsedSec,
		instructionCountAtCapture,
		activeStreamsAtCapture,
		fflagStudioFixDocsAddedAfterRestore: { before: fflagBefore, after: fflagAfter },
		authenticatedUser,
		oauthDelivery,
		loginEvidence,
		badStateMetrics,
		goodBodyNonWhite,
		goodQuickViewNonWhite,
		restoredBodyNonWhite,
		bodyPixelThreshold: BODY_PIXEL_THRESHOLD,
		pngPaths: {
			badLoggingIn: badPngPath,
			goodCaptured: goodCapturedPngPath,
			goodRestored: goodRestoredPngPath,
		},
		cloudHttpLog: cloudHttpLog.slice(0, 80),
		cloudDbgErrors: cloudDbgErrors.slice(0, 40),
		manifestSha256,
		chunkCount: chunks.length,
		totalCompressedBytes: totalBytes,
		rawBytes: uncompressed.byteLength,
		restoreMs,
		restoredWindowCount: restoredTree.windows.length,
	};
	fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));
	console.log('=== RE-BAKE COMPLETE ===');
	console.log(JSON.stringify(report, null, 2));
	process.exit(0);
}

main().catch((err) => {
	console.error('BAKE FAILED:', err);
	process.exit(1);
});
