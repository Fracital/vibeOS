#!/usr/bin/env node
// Option B (Node headless): loads menu-snapshot into X86HleKernel with the new
// headless WGL state recorder in winGraphics.ts, performs real guest OAuth
// against https://roblox.in.net, waits for RobloxStudioBeta.exe to compile
// its real GLSL startup shaders (0x4b, 0x4c, 0x4d, 0x4e, 0x73, 0x80, 0xb6 +
// ~450 total), and saves:
//   1) /home/dev/.cache/vibeos-roblox-studio/auth-snapshot-v21-hle2/ (HLE2)
//   2) /home/dev/.cache/vibeos-roblox-studio/auth-snapshot-v21-hle2/captured-wgl-state.json
//
// Preserves auth-snapshot-v20-hle2 untouched. Never uses npm/npx.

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

const { NtKernel } = await import('../../src/nt/ntoskrnl.ts');
const { X86HleKernel } = await import('../../src/nt/x86hle/runner.ts');
const { createDefaultWinNetTransport } = await import('../../src/nt/x86hle/winNet.ts');
const {
	HLE2_SNAPSHOT_VERSION,
	decodeHleSnapshot,
	encodeHle2Snapshot,
	restoreX86HleSnapshot,
	saveX86HleSnapshot,
} = await import('../../src/nt/x86hle/hleSnapshot.ts');
const { deliverRobloxStudioAuthCallback } = await import('../../src/nt/x86hle/robloxAuthPipe.ts');
const {
	enableStudioDefaultDockLayoutFlags,
	enableStudioLocalCoreScriptsFlag,
} = await import('../../src/nt/x86hle/robloxDockLayout.ts');

const STAGE_DIR = '/home/dev/.cache/vibeos-roblox-studio/stage';
const MENU_SNAP_DIR = '/home/dev/.cache/vibeos-roblox-studio/menu-snapshot';
const OUT_DIR = '/home/dev/.cache/vibeos-roblox-studio/auth-snapshot-v21-hle2';
const BASE_URL = (process.env.BAKE_BASE_URL || 'https://roblox.in.net').replace(/\/+$/, '');
const MAX_WAIT_SEC = Number(process.env.MAX_WAIT_SEC || 240);
const TARGET_SHADER_IDS = [0x4b, 0x4c, 0x4d, 0x4e, 0x73, 0x80, 0xb6];
const CHUNK_SIZE = 24 * 1024 * 1024;
const GZIP_LEVEL = 6;
const QWIN_PRIV_B1_ADDR = 0x0ed6cdb0 + 0xb1;

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/']);
	const norm = (p) => ('/' + String(p).replace(/\\/g, '/')).replace(/\/+/g, '/').replace(/\/$/, '') || '/';
	return {
		async exists(p) { const n = norm(p); return files.has(n) || dirs.has(n); },
		async stat(p) {
			const n = norm(p);
			if (files.has(n)) return { type: 'file', isFile: true, isDirectory: false, size: files.get(n).byteLength, mtimeMs: 0 };
			if (dirs.has(n)) return { type: 'dir', isFile: false, isDirectory: true, size: 0, mtimeMs: 0 };
			throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
		},
		async mkdir(p) {
			const parts = norm(p).split('/').filter(Boolean);
			let cur = '';
			for (const part of parts) { cur += '/' + part; dirs.add(cur); }
		},
		async readdir(p) {
			const n = norm(p);
			const prefix = n === '/' ? '/' : n + '/';
			const out = new Set();
			for (const k of [...files.keys(), ...dirs.values()]) {
				if (k.startsWith(prefix) && k !== n) {
					const rest = k.slice(prefix.length);
					const slash = rest.indexOf('/');
					out.add(slash >= 0 ? rest.slice(0, slash) : rest);
				}
			}
			return [...out];
		},
		async readFileBytes(p) {
			const b = files.get(norm(p));
			if (!b) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
			return new Uint8Array(b);
		},
		async readFile(p) { return new TextDecoder().decode(await this.readFileBytes(p)); },
		async writeFileBytes(p, data) {
			const np = norm(p);
			const idx = np.lastIndexOf('/');
			if (idx > 0) await this.mkdir(np.slice(0, idx));
			files.set(np, new Uint8Array(data));
		},
		async writeFile(p, text) { await this.writeFileBytes(p, new TextEncoder().encode(String(text))); },
		async unlink(p) { files.delete(norm(p)); },
		async rm(p) { files.delete(norm(p)); dirs.delete(norm(p)); },
		async rename(a, b) {
			const na = norm(a), nb = norm(b);
			const d = files.get(na);
			if (d) { files.set(nb, d); files.delete(na); }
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
	for (const f of ['AppSettings.xml', 'GlobalSettings_13.xml', 'RobloxStudioRibbon.xml', 'ReflectionMetadata.xml']) {
		await addFile(path.join(STAGE_DIR, f), f);
	}
	await addFile(
		path.join(STAGE_DIR, 'GlobalSettings_13.xml'),
		'C:\\Users\\user\\AppData\\Local\\Roblox\\GlobalSettings_13.xml',
	);
	for (const d of ['Qml', 'ssl', 'Places', 'Plugins', 'ClientSettings', 'ApplicationConfig', 'content', 'PlatformContent', 'shaders', 'BuiltInPlugins', 'BuiltInStandalonePlugins', 'ExtraContent']) {
		await addDir(d);
	}
}

async function main() {
	const t0 = Date.now();
	const authUserRes = await fetch(`${BASE_URL}/v1/users/authenticated`);
	if (!authUserRes.ok) throw new Error(`auth user HTTP ${authUserRes.status}`);
	console.log('[rebake-v21-node] authenticatedUser:', await authUserRes.text());

	const menuManifest = JSON.parse(fs.readFileSync(path.join(MENU_SNAP_DIR, 'studio-menu.manifest.json'), 'utf8'));
	const menuRaw = Buffer.concat(
		menuManifest.chunks.map((c) => zlib.gunzipSync(fs.readFileSync(path.join(MENU_SNAP_DIR, c.name)))),
	);
	const menuSnap = decodeHleSnapshot(new Uint8Array(menuRaw.buffer, menuRaw.byteOffset, menuRaw.byteLength));

	const memFs = createMemoryFs();
	const nt = new NtKernel(memFs);
	await nt.init();
	await mountStageDir(nt, nt.objectManager.windowsToPosix('C:\\RobloxStudio').replace(/\/+$/, ''));

	const baseNet = createDefaultWinNetTransport();
	const netTransport = {
		...baseNet,
		fetch: async (url, init) => {
			try {
				const res = await baseNet.fetch(url, init);
				if (/auth|login|client|version|oauth|setting/i.test(url) || res.status >= 400) {
					console.log(`[rebake-v21-node NET] ${init?.method || 'GET'} ${url.slice(0, 120)} -> ${res.status}`);
				}
				return res;
			} catch (err) {
				console.log(`[rebake-v21-node NET_ERR] ${url.slice(0, 120)} -> ${err?.message || err}`);
				throw err;
			}
		},
		openStream: baseNet.openStream
			? (host, port, kind) => {
				console.log(`[rebake-v21-node STREAM] ${kind} ${host}:${port}`);
				return baseNet.openStream(host, port, kind);
			}
			: undefined,
	};
	let oauthDone = false;
	let oauthDelivery = null;
	let lastShaderCount = -1;

	const k = new X86HleKernel({
		kernel: nt,
		compatProfile: 'win10',
		jitTiering: 'eager',
		memoryMb: 256,
		maxMemoryMb: 1536,
		env: {
			QT_OPENGL: 'angle',
			QSG_RENDER_LOOP: process.env.QSG_RENDER_LOOP || 'threaded',
		},
		netTransport,
		callbacks: {
			onShellExecute(req) {
				console.log(`[rebake-v21-node] onShellExecute: file=${req.file} params=${req.parameters || ''}`);
				if (/oauth\/v1\/authorize/i.test(req.file || '')) {
					const parsed = new URL(req.file);
					console.log('[rebake-v21-node] onShellExecute OAuth:', parsed.origin + parsed.pathname);
					fetch(`${parsed.origin}/oauth/v1/authorizations`, {
						method: 'POST',
						headers: { 'Content-Type': 'text/plain' },
						body: JSON.stringify(Object.fromEntries(parsed.searchParams)),
						redirect: 'manual',
					})
						.then(async (res) => {
							const loc = res.headers.get('location') || (await res.json().catch(() => null))?.location || '';
							console.log(`[rebake-v21-node] /oauth/v1/authorizations status=${res.status} loc=${loc ? loc.split('?')[0] : 'NONE'}`);
							if (loc) {
								oauthDelivery = deliverRobloxStudioAuthCallback(k, loc);
								oauthDone = true;
								console.log('[rebake-v21-node] pipe delivery:', JSON.stringify(oauthDelivery));
							}
						})
						.catch((err) => console.error('[rebake-v21-node] OAuth error:', err));
				}
				return true;
			},
			onMessageBox(ev) {
				console.log('[rebake-v21-node] MessageBox:', JSON.stringify(ev));
				return 1;
			},
		},
	});

	await k.win32.gdi.fontsReady();
	k.mountedCwdWin = 'C:\\RobloxStudio';
	k.mountedCwdPosix = nt.objectManager.windowsToPosix('C:\\RobloxStudio');
	restoreX86HleSnapshot(k, menuSnap, { queueActivation: true, emitCallbacks: false });
	enableStudioDefaultDockLayoutFlags(k.mem);
	if (typeof enableStudioLocalCoreScriptsFlag === 'function') {
		try { enableStudioLocalCoreScriptsFlag(k.mem); } catch {}
	}
	const dbgLines = [];
	const origDispatch = k.win32.dispatch.bind(k.win32);
	k.win32.dispatch = async function (cpu, thunkAddr) {
		const entry = k.imports.resolve(thunkAddr);
		if (entry && (entry.funcName === 'OutputDebugStringA' || entry.funcName === 'OutputDebugStringW')) {
			const a0 = k.mem.readU32(cpu.regs[4] + 4);
			if (a0) {
				const s = (entry.funcName.endsWith('W') ? k.mem.readWString(a0) : k.mem.readCString(a0)).trim();
				if (s) {
					dbgLines.push(s);
					if (/fail|err|connect|auth|login|shader|gl|http|url|open|start|unable|network|winhttp|curl|mainwindow|studio version|logged in|verify|cookie|creating context/i.test(s)) {
						console.log(`[DBG] ${s.slice(0, 240)}`);
					}
				}
			}
		}
		return origDispatch(cpu, thunkAddr);
	};

	// Click Login button on 0x10078 (same coordinates and timing as bake-studio-auth-snapshot.mjs)
	const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
	const click = async (hwnd, x, y) => {
		k.injectMouseEvent(hwnd, 'move', x, y, 0);
		k.injectMouseEvent(hwnd, 'ldown', x, y, 1);
		for (let i = 0; i < 4; i++) await k.runFrame(4_000_000, 14);
		k.injectMouseEvent(hwnd, 'lup', x, y, 0);
	};
	let clickedLoginCount = 0;
	let lastClickInsns = 0;
	let settleFrames = 0;
	let prevInsns = k.cpu.instructionCount;
	let lastLogAt = Date.now();
	for (let f = 0; f < 50000 && !k.win32.exited; f++) {
		const elapsed = (Date.now() - t0) / 1000;
		if (elapsed > MAX_WAIT_SEC) {
			console.log(`[rebake-v21-node] reached MAX_WAIT_SEC=${MAX_WAIT_SEC}s`);
			break;
		}
		if (!oauthDone && (clickedLoginCount === 0 || (clickedLoginCount < 3 && k.cpu.instructionCount - lastClickInsns > 2_000_000_000))) {
			const tree = k.getWindowTreeSnapshot();
			const loginWin = tree.windows.find((w) => w.hwnd === 0x10078 && w.visible);
			if (loginWin && f >= 5) {
				clickedLoginCount++;
				lastClickInsns = k.cpu.instructionCount;
				console.log(`[rebake-v21-node ${elapsed.toFixed(1)}s] clicking Login button on 0x10078 (183, 121) [attempt=${clickedLoginCount} insns=${lastClickInsns}]`);
				await click(0x10078, 183, 121);
			}
		}
		await k.runFrame(12_000_000, 14);
		const curInsns = k.cpu.instructionCount;
		if (curInsns - prevInsns < 50_000) await sleep(10);
		prevInsns = curInsns;
		const wgl = k.win32.graphics?.exportWglState?.();
		const sc = wgl?.shaders?.length || 0;
		const now = Date.now();
		if (sc !== lastShaderCount || now - lastLogAt >= 10000) {
			lastLogAt = now;
			lastShaderCount = sc;
			const ids = new Set((wgl?.shaders || []).map((s) => s.id));
			const missing = TARGET_SHADER_IDS.filter((id) => !ids.has(id)).map((id) => '0x' + id.toString(16));
			const ctxCount = wgl?.contexts?.length || 0;
			const wins = k.getWindowTreeSnapshot().windows.map((w) => '0x' + (w.hwnd >>> 0).toString(16) + ':' + (w.visible ? 'V' : 'H')).join(',');
			console.log(`[rebake-v21-node ${elapsed.toFixed(1)}s] f=${f} insns=${curInsns} oauth=${oauthDone} ctx=${ctxCount} shaders=${sc} progs=${wgl?.programs?.length || 0} vaos=${wgl?.vaos?.length || 0} wins=[${wins}] missing=${JSON.stringify(missing)}`);
		}
		if (sc > 0) {
			const ids = new Set((wgl?.shaders || []).map((s) => s.id));
			const missing = TARGET_SHADER_IDS.filter((id) => !ids.has(id));
			if (missing.length === 0 && sc >= 440) {
				settleFrames++;
				if (settleFrames >= 10) {
					console.log(`[rebake-v21-node ${elapsed.toFixed(1)}s] ALL ${sc} shaders + all 7 targets captured! Settled!`);
					break;
				}
			}
		}
	}

	const wglState = k.win32.graphics?.exportWglState?.();
	const shaders = wglState?.shaders || [];
	const ids = new Set(shaders.map((s) => s.id));
	const missingTargets = TARGET_SHADER_IDS.filter((id) => !ids.has(id)).map((id) => '0x' + id.toString(16));
	if (shaders.length === 0 || missingTargets.length > 0) {
		console.log(`[rebake-v21-node] WARNING: incomplete wglState (shaders=${shaders.length}, missing=${JSON.stringify(missingTargets)})`);
		if (process.env.ALLOW_INCOMPLETE !== '1') {
			fs.mkdirSync(OUT_DIR, { recursive: true });
			const wglPath = path.join(OUT_DIR, 'captured-wgl-state.json');
			fs.writeFileSync(wglPath, JSON.stringify(wglState));
			console.log(JSON.stringify({
				ok: false,
				reason: 'incomplete_wgl_state',
				wallSec: Math.round((Date.now() - t0) / 1000),
				oauthDone,
				insns: k.cpu.instructionCount,
				wglContextCount: wglState?.contexts?.length || 0,
				wglShaderCount: shaders.length,
				wglProgramCount: wglState?.programs?.length || 0,
				wglTargetMissing: missingTargets,
				lastDbg: dbgLines.slice(-15),
			}, null, 2));
			process.exit(2);
		}
	}
	const targetDetails = TARGET_SHADER_IDS.map((id) => {
		const s = shaders.find((x) => x.id === id);
		return {
			id: '0x' + id.toString(16),
			present: !!s,
			type: s ? '0x' + (s.type >>> 0).toString(16) : null,
			compiled: s?.compiled ?? null,
			hasVersion150: typeof s?.source === 'string' && s.source.includes('#version 150'),
			srcLen: typeof s?.source === 'string' ? s.source.length : 0,
		};
	});

	fs.mkdirSync(OUT_DIR, { recursive: true });
	const wglPath = path.join(OUT_DIR, 'captured-wgl-state.json');
	fs.writeFileSync(wglPath, JSON.stringify(wglState));
	console.log(`[rebake-v21-node] saved ${wglPath} (${fs.statSync(wglPath).size} B)`);

	// Clear stale b1 updateRequestPending if present
	try { k.mem.writeU8(QWIN_PRIV_B1_ADDR, 0); } catch {}

	// Save full HLE2 snapshot
	const snap = saveX86HleSnapshot(k, {
		appId: 'roblox-studio',
		stage: 'authenticated-sidebar-only',
		instructionsWarmed: k.cpu.instructionCount,
	});
	const rawBytes = encodeHle2Snapshot(snap);
	const basePrefix = 'studio-auth-sidebar-only';
	const manifestName = `${basePrefix}.manifest.json`;
	for (const existing of fs.readdirSync(OUT_DIR)) {
		if (existing.startsWith(basePrefix) || existing === manifestName) {
			fs.unlinkSync(path.join(OUT_DIR, existing));
		}
	}

	const chunksMeta = [];
	let totalGz = 0;
	let chunkIdx = 0;
	for (let off = 0; off < rawBytes.byteLength; off += CHUNK_SIZE) {
		const slice = rawBytes.subarray(off, Math.min(off + CHUNK_SIZE, rawBytes.byteLength));
		const name = `${basePrefix}.hle2.part${String(chunkIdx).padStart(3, '0')}.gz`;
		const gz = zlib.gzipSync(slice, { level: GZIP_LEVEL });
		fs.writeFileSync(path.join(OUT_DIR, name), gz);
		chunksMeta.push({
			name,
			byteLength: gz.byteLength,
			rawByteLength: slice.byteLength,
			codec: 'gzip',
			sha256: crypto.createHash('sha256').update(gz).digest('hex'),
		});
		totalGz += gz.byteLength;
		chunkIdx++;
	}

	const manifest = {
		format: 'HLE2',
		version: HLE2_SNAPSHOT_VERSION,
		appId: 'roblox-studio',
		stage: 'authenticated-sidebar-only',
		targetState: 'start-page-software-sidebar-only',
		qsgBackendMode: 'angle',
		codec: 'gzip',
		chunkedCodec: 'gzip-per-chunk',
		bakedAt: new Date().toISOString(),
		repackedFrom: 'menu-snapshot-node-wgl-capture',
		baseUrl: BASE_URL,
		wglShaderCount: shaders.length,
		wglProgramCount: wglState?.programs?.length || 0,
		wglVaoCount: wglState?.vaos?.length || 0,
		wglTargetMissing: TARGET_SHADER_IDS.filter((id) => !ids.has(id)).map((id) => '0x' + id.toString(16)),
		wglTargetDetails: targetDetails,
		totalBytes: totalGz,
		rawBytes: rawBytes.byteLength,
		chunkSize: CHUNK_SIZE,
		chunks: chunksMeta,
	};
	fs.writeFileSync(path.join(OUT_DIR, manifestName), JSON.stringify(manifest, null, 2) + '\n');

	console.log(JSON.stringify({
		ok: true,
		outDir: OUT_DIR,
		wallSec: Math.round((Date.now() - t0) / 1000),
		oauthDone,
		wglShaderCount: manifest.wglShaderCount,
		wglProgramCount: manifest.wglProgramCount,
		wglVaoCount: manifest.wglVaoCount,
		wglTargetMissing: manifest.wglTargetMissing,
		wglTargetDetails: manifest.wglTargetDetails,
		totalBytes: totalGz,
		rawBytes: rawBytes.byteLength,
		chunks: chunksMeta.length,
	}, null, 2));
	process.exit(0);
}

main().catch((err) => {
	console.error('[rebake-v21-node] FAILED:', err);
	process.exit(1);
});
