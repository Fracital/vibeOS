#!/usr/bin/env node
// Real Roblox Studio (RobloxStudioBeta.exe) performance profiler for vibeOS X86HleKernel.
// Loads the exact chunked HLE1 menu snapshot used by https://roblox.in.net/studiowin
// and measures boot/resume, idle FPS, mouse move/click event-to-pixel latency,
// window resize end-to-end cost, and HLE/GDI hot spots.
//
// Usage:
//   /home/dev/.local/opt/node/bin/node --experimental-transform-types tooling/studio-perf-profile.mjs [--jit=eager|interp-only] [--json=path]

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
const { X86HleKernel, getInteractiveBootConfig } = await import('../src/nt/x86hle/runner.ts');
const { createDefaultWinNetTransport } = await import('../src/nt/x86hle/winNet.ts');
const { decodeHleSnapshot, restoreX86HleSnapshot } = await import('../src/nt/x86hle/hleSnapshot.ts');
const {
	getSurfaceWasmStats,
	initSurfaceWasmFromBytesSync,
	resetSurfaceWasmStats,
	setSurfaceWasmEnabled,
} = await import('../src/nt/x86hle/surfaceWasm.ts');

const arg = (name, def) => {
	const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.slice(name.length + 3) : def;
};

const jitTiering = arg('jit', 'eager');
const surfaceWasmMode = arg('surface-wasm', 'on');
const jsonOut = arg('json', '');
const manifestPath = arg(
	'manifest',
	'public/app-bundles/roblox-studio/menu-snapshot/studio-menu.manifest.json',
);

const surfaceWasmPath = 'public/vibedos-wasm/vibe-surface.wasm';
let surfaceWasmLoaded = false;
if (surfaceWasmMode !== 'off' && fs.existsSync(surfaceWasmPath)) {
	initSurfaceWasmFromBytesSync(fs.readFileSync(surfaceWasmPath));
	setSurfaceWasmEnabled(true);
	surfaceWasmLoaded = true;
} else {
	setSurfaceWasmEnabled(false);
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
			if (dirs.has(np)) return { type: 'dir', isDirectory: () => true, isFile: () => false, size: 0, mtime: 0 };
			const b = files.get(np);
			if (b) return { type: 'file', isDirectory: () => false, isFile: () => true, size: b.byteLength, mtime: 0 };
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

function loadChunkedSnapshot(mPath) {
	const t0 = performance.now();
	const manifest = JSON.parse(fs.readFileSync(mPath, 'utf8'));
	const baseDir = path.dirname(mPath);
	const parts = [];
	let totalLen = 0;
	for (const chunk of manifest.chunks) {
		const gz = fs.readFileSync(path.join(baseDir, chunk.name));
		const raw = manifest.chunkedCodec === 'gzip-per-chunk' ? zlib.gunzipSync(gz) : gz;
		parts.push(raw);
		totalLen += raw.byteLength;
	}
	const combined = new Uint8Array(totalLen);
	let off = 0;
	for (const p of parts) {
		combined.set(p, off);
		off += p.byteLength;
	}
	const decompressMs = performance.now() - t0;
	const t1 = performance.now();
	const snap = decodeHleSnapshot(combined);
	const decodeMs = performance.now() - t1;
	return { snap, decompressMs, decodeMs, rawBytes: totalLen };
}

let peakRssBytes = process.memoryUsage().rss;
function sampleRss() {
	const r = process.memoryUsage().rss;
	if (r > peakRssBytes) peakRssBytes = r;
}

const { snap, decompressMs, decodeMs, rawBytes } = loadChunkedSnapshot(manifestPath);
sampleRss();

const nt = new NtKernel(createMemoryFs());
await nt.init();

const fbEvents = [];
const treeEvents = [];
let fbPhaseStart = 0;
let treePhaseStart = 0;

const k = new X86HleKernel({
	kernel: nt,
	commandLine: '"C:\\RobloxStudio\\RobloxStudioBeta.exe"',
	pid: 1000,
	compatProfile: 'win10',
	jitTiering,
	memoryMb: 256,
	maxMemoryMb: 1024,
	netTransport: createDefaultWinNetTransport(),
	callbacks: {
		onWindowTreeUpdate(tree) {
			treeEvents.push({
				t: performance.now(),
				insns: k.cpu.instructionCount,
				windows: tree.windows.length,
			});
		},
		onFramebufferUpdate(hwnd, width, height, rgba) {
			fbEvents.push({
				t: performance.now(),
				insns: k.cpu.instructionCount,
				hwnd,
				width,
				height,
				bytes: rgba.byteLength,
			});
		},
	},
});

// Phase-scoped profiling counters
const createPhaseCounters = () => ({
	apiStats: new Map(), // name -> { calls, totalMs, maxMs }
	gdiSyncDibCalls: 0,
	gdiSyncDibMs: 0,
	gdiSyncDibPixels: 0,
	gdiBitBltCalls: 0,
	gdiBitBltMs: 0,
	gdiBitBltPixels: 0,
	ulwiCalls: 0,
	ulwiTotalMs: 0,
	ulwiFullRectCalls: 0,
	ulwiDirtyRectCalls: 0,
	ulwiDirtyAreaRatioSum: 0,
	emitFbCalls: 0,
	emitTreeCalls: 0,
});

let counters = createPhaseCounters();
function recordApi(name, dtMs) {
	let s = counters.apiStats.get(name);
	if (!s) {
		s = { calls: 0, totalMs: 0, maxMs: 0 };
		counters.apiStats.set(name, s);
	}
	s.calls++;
	s.totalMs += dtMs;
	if (dtMs > s.maxMs) s.maxMs = dtMs;
}

// Instrument GDI syncDibSectionBitmap & bitBlt
const origSyncDib = k.win32.gdi.syncDibSectionBitmap.bind(k.win32.gdi);
k.win32.gdi.syncDibSectionBitmap = function (hbm, mem, dc, ...rest) {
	const t0 = performance.now();
	const res = origSyncDib(hbm, mem, dc, ...rest);
	const dt = performance.now() - t0;
	if (res) {
		counters.gdiSyncDibCalls++;
		counters.gdiSyncDibMs += dt;
		const obj = k.win32.gdi.getObject?.(hbm);
		if (obj && obj.surface) {
			counters.gdiSyncDibPixels += obj.surface.width * obj.surface.height;
		}
	}
	return res;
};

const origBitBlt = k.win32.gdi.bitBlt.bind(k.win32.gdi);
k.win32.gdi.bitBlt = function (hdcDst, dx, dy, cx, cy, hdcSrc, sx, sy, rop) {
	const t0 = performance.now();
	const res = origBitBlt(hdcDst, dx, dy, cx, cy, hdcSrc, sx, sy, rop);
	const dt = performance.now() - t0;
	counters.gdiBitBltCalls++;
	counters.gdiBitBltMs += dt;
	counters.gdiBitBltPixels += Math.max(0, cx | 0) * Math.max(0, cy | 0);
	return res;
};
if (typeof k.win32.gdi.bitBltFromDibDirect === 'function') {
	const origDirect = k.win32.gdi.bitBltFromDibDirect.bind(k.win32.gdi);
	k.win32.gdi.bitBltFromDibDirect = function (hdcDst, dx, dy, cx, cy, hdcSrc, sx, sy, rop, mem) {
		const t0 = performance.now();
		const res = origDirect(hdcDst, dx, dy, cx, cy, hdcSrc, sx, sy, rop, mem);
		const dt = performance.now() - t0;
		if (res !== null) {
			counters.gdiBitBltCalls++;
			counters.gdiBitBltMs += dt;
			counters.gdiBitBltPixels += Math.max(0, cx | 0) * Math.max(0, cy | 0);
		}
		return res;
	};
}

// Instrument HLE dispatch (both async and sync)
const origDispatch = k.win32.dispatch.bind(k.win32);
k.win32.dispatch = async function (cpu, thunkAddr) {
	const entry = k.imports.resolve(thunkAddr);
	const name = entry ? `${entry.dllName}!${entry.funcName}` : `thunk_0x${thunkAddr.toString(16)}`;
	let ulwiMeta = null;
	if (entry && entry.funcName === 'UpdateLayeredWindowIndirect') {
		const esp = cpu.regs[4] >>> 0;
		const hwnd = k.mem.readU32(esp + 4);
		const info = k.mem.readU32(esp + 8);
		if (info !== 0) {
			const psize = k.mem.readU32(info + 12);
			const prcDirty = k.mem.readU32(info + 36);
			let w = psize ? k.mem.readI32(psize) : 0;
			let h = psize ? k.mem.readI32(psize + 4) : 0;
			if (w <= 0 || h <= 0) {
				const win = k.win32.getWindow(hwnd);
				if (win) {
					w = win.width;
					h = win.height;
				}
			}
			let dirtyW = w;
			let dirtyH = h;
			let hasDirty = false;
			if (prcDirty !== 0) {
				const l = k.mem.readI32(prcDirty);
				const t = k.mem.readI32(prcDirty + 4);
				const r = k.mem.readI32(prcDirty + 8);
				const b = k.mem.readI32(prcDirty + 12);
				if (r > l && b > t) {
					dirtyW = r - l;
					dirtyH = b - t;
					hasDirty = true;
				}
			}
			ulwiMeta = { w, h, dirtyW, dirtyH, hasDirty };
		}
	}
	const t0 = performance.now();
	const ret = await origDispatch(cpu, thunkAddr);
	const dt = performance.now() - t0;
	recordApi(name, dt);
	if (ulwiMeta) {
		counters.ulwiCalls++;
		counters.ulwiTotalMs += dt;
		const fullArea = Math.max(1, ulwiMeta.w * ulwiMeta.h);
		const dirtyArea = ulwiMeta.dirtyW * ulwiMeta.dirtyH;
		if (ulwiMeta.hasDirty && dirtyArea < fullArea) {
			counters.ulwiDirtyRectCalls++;
		} else {
			counters.ulwiFullRectCalls++;
		}
		counters.ulwiDirtyAreaRatioSum += dirtyArea / fullArea;
	}
	return ret;
};

const origTrySync = k.win32.tryDispatchSync.bind(k.win32);
k.win32.tryDispatchSync = function (cpu, thunkAddr) {
	const entry = k.imports.resolve(thunkAddr);
	const t0 = performance.now();
	const ok = origTrySync(cpu, thunkAddr);
	if (ok) {
		const dt = performance.now() - t0;
		const name = entry ? `${entry.dllName}!${entry.funcName}` : `thunk_0x${thunkAddr.toString(16)}`;
		recordApi(name, dt);
	}
	return ok;
};

function summarizeCounters(c, fbSlice, treeSlice) {
	const topByMs = [...c.apiStats.entries()]
		.sort((a, b) => b[1].totalMs - a[1].totalMs)
		.slice(0, 12)
		.map(([name, s]) => ({
			name,
			calls: s.calls,
			totalMs: Number(s.totalMs.toFixed(2)),
			avgMs: Number((s.totalMs / Math.max(1, s.calls)).toFixed(3)),
			maxMs: Number(s.maxMs.toFixed(2)),
		}));
	const topByCalls = [...c.apiStats.entries()]
		.sort((a, b) => b[1].calls - a[1].calls)
		.slice(0, 10)
		.map(([name, s]) => ({
			name,
			calls: s.calls,
			totalMs: Number(s.totalMs.toFixed(2)),
		}));
	return {
		fbUpdates: fbSlice.length,
		fbHwnds: [...new Set(fbSlice.map((e) => `0x${e.hwnd.toString(16)}(${e.width}x${e.height})`))],
		fbTotalMB: Number((fbSlice.reduce((a, e) => a + e.bytes, 0) / (1024 * 1024)).toFixed(2)),
		treeUpdates: treeSlice.length,
		gdiSyncDibCalls: c.gdiSyncDibCalls,
		gdiSyncDibMs: Number(c.gdiSyncDibMs.toFixed(2)),
		gdiSyncDibMPix: Number((c.gdiSyncDibPixels / 1e6).toFixed(2)),
		gdiBitBltCalls: c.gdiBitBltCalls,
		gdiBitBltMs: Number(c.gdiBitBltMs.toFixed(2)),
		gdiBitBltMPix: Number((c.gdiBitBltPixels / 1e6).toFixed(2)),
		ulwiCalls: c.ulwiCalls,
		ulwiTotalMs: Number(c.ulwiTotalMs.toFixed(2)),
		ulwiFullRectCalls: c.ulwiFullRectCalls,
		ulwiDirtyRectCalls: c.ulwiDirtyRectCalls,
		ulwiAvgDirtyRatio: c.ulwiCalls > 0 ? Number((c.ulwiDirtyAreaRatioSum / c.ulwiCalls).toFixed(3)) : null,
		surfaceWasm: getSurfaceWasmStats(),
		topByMs,
		topByCalls,
	};
}

function resetPhase() {
	counters = createPhaseCounters();
	fbPhaseStart = fbEvents.length;
	treePhaseStart = treeEvents.length;
	resetSurfaceWasmStats();
}

const bootConfig = getInteractiveBootConfig(60 * 1024 * 1024);

// ---- PHASE 1: Boot / Restore + First Paint ----
resetPhase();
const tRestore0 = performance.now();
restoreX86HleSnapshot(k, snap, { queueActivation: true, emitCallbacks: false });
const restoreMs = performance.now() - tRestore0;
const insnsAfterRestore = k.cpu.instructionCount;

const tFirstPaint0 = performance.now();
let bootFrames = 0;
let firstPaintMs = null;
let firstPaintInsns = null;
while (bootFrames < 60 && performance.now() - tFirstPaint0 < 4000) {
	await k.runFrame(bootConfig.maxInstructionsPerFrame, bootConfig.maxWallMs);
	bootFrames++;
	if (firstPaintMs === null && fbEvents.length > fbPhaseStart) {
		firstPaintMs = performance.now() - tFirstPaint0;
		firstPaintInsns = k.cpu.instructionCount - insnsAfterRestore;
	}
	if (k.win32.waitingForMessage && bootFrames >= 3) break;
}
const bootSettleMs = performance.now() - tFirstPaint0;
const bootSettleInsns = k.cpu.instructionCount - insnsAfterRestore;
const phase1 = {
	decompressMs: Number(decompressMs.toFixed(1)),
	decodeMs: Number(decodeMs.toFixed(1)),
	restoreMs: Number(restoreMs.toFixed(1)),
	rawSnapshotMB: Number((rawBytes / (1024 * 1024)).toFixed(1)),
	bootFrames,
	firstPaintMs: firstPaintMs !== null ? Number(firstPaintMs.toFixed(1)) : null,
	firstPaintInsns,
	bootSettleMs: Number(bootSettleMs.toFixed(1)),
	bootSettleInsns,
	windows: k.getWindowTreeSnapshot().windows.map((w) => ({
		hwnd: `0x${w.hwnd.toString(16)}`,
		cls: w.className,
		visible: w.visible,
		size: `${w.clientRect.right - w.clientRect.left}x${w.clientRect.bottom - w.clientRect.top}`,
		children: w.children.length,
	})),
	profile: summarizeCounters(counters, fbEvents.slice(fbPhaseStart), treeEvents.slice(treePhaseStart)),
};
sampleRss();

// ---- PHASE 2: Idle Steady State (60 interactive frames, 14ms wall budget) ----
resetPhase();
const idleStartInsns = k.cpu.instructionCount;
const idleFrameTimes = [];
let idleWaitingFrames = 0;
const tIdle0 = performance.now();
for (let i = 0; i < 60; i++) {
	const tf0 = performance.now();
	await k.runFrame(bootConfig.maxInstructionsPerFrame, bootConfig.maxWallMs);
	const tf = performance.now() - tf0;
	idleFrameTimes.push(tf);
	if (k.win32.waitingForMessage) idleWaitingFrames++;
	if (performance.now() - tIdle0 > 4000) break;
}
const idleTotalMs = performance.now() - tIdle0;
const idleInsns = k.cpu.instructionCount - idleStartInsns;
const sortedIdle = [...idleFrameTimes].sort((a, b) => a - b);
const phase2 = {
	frames: idleFrameTimes.length,
	totalMs: Number(idleTotalMs.toFixed(1)),
	avgFrameMs: Number((idleTotalMs / Math.max(1, idleFrameTimes.length)).toFixed(2)),
	p50FrameMs: Number((sortedIdle[Math.floor(sortedIdle.length * 0.5)] ?? 0).toFixed(2)),
	p95FrameMs: Number((sortedIdle[Math.floor(sortedIdle.length * 0.95)] ?? 0).toFixed(2)),
	maxFrameMs: Number((sortedIdle[sortedIdle.length - 1] ?? 0).toFixed(2)),
	sustainedFps: Number((1000 / Math.max(0.01, idleTotalMs / Math.max(1, idleFrameTimes.length))).toFixed(1)),
	waitingFrames: idleWaitingFrames,
	insns: idleInsns,
	mips: Number(((idleInsns / 1e6) / Math.max(0.001, idleTotalMs / 1000)).toFixed(2)),
	profile: summarizeCounters(counters, fbEvents.slice(fbPhaseStart), treeEvents.slice(treePhaseStart)),
};
sampleRss();

// ---- PHASE 3: Mouse Move Event-to-Pixel + Burst ----
async function measureMouseMove(hwnd, x, y) {
	resetPhase();
	const startInsns = k.cpu.instructionCount;
	const t0 = performance.now();
	k.injectMouseEvent(hwnd, 'move', x, y, 0);
	let drainedMs = null;
	let drainedInsns = null;
	let pixelMs = null;
	let pixelInsns = null;
	let frames = 0;
	while (frames < 30 && performance.now() - t0 < 2000) {
		await k.runFrame(bootConfig.maxInstructionsPerFrame, bootConfig.maxWallMs);
		frames++;
		if (drainedMs === null && k.win32.messageQueue.length === 0) {
			drainedMs = performance.now() - t0;
			drainedInsns = k.cpu.instructionCount - startInsns;
		}
		if (pixelMs === null && fbEvents.length > fbPhaseStart) {
			pixelMs = performance.now() - t0;
			pixelInsns = k.cpu.instructionCount - startInsns;
		}
		if (k.win32.waitingForMessage && drainedMs !== null) break;
	}
	return {
		hwnd: `0x${hwnd.toString(16)}`,
		pos: `${x},${y}`,
		frames,
		drainedMs: drainedMs !== null ? Number(drainedMs.toFixed(2)) : null,
		drainedInsns,
		pixelMs: pixelMs !== null ? Number(pixelMs.toFixed(2)) : null,
		pixelInsns,
		totalMs: Number((performance.now() - t0).toFixed(2)),
		totalInsns: k.cpu.instructionCount - startInsns,
		profile: summarizeCounters(counters, fbEvents.slice(fbPhaseStart), treeEvents.slice(treePhaseStart)),
	};
}

const moveQQuick = await measureMouseMove(0x10074, 320, 240);
const moveLogin = await measureMouseMove(0x10078, 220, 260);

// Rapid 20-event mouse move burst (simulating 120Hz mouse sweep across 0x10074)
resetPhase();
const burstStartInsns = k.cpu.instructionCount;
const tBurst0 = performance.now();
for (let i = 0; i < 20; i++) {
	k.injectMouseEvent(0x10074, 'move', 100 + i * 15, 180 + i * 4, 0);
}
const queuedAfterBurst = k.win32.messageQueue.length;
let burstFrames = 0;
while (burstFrames < 80 && performance.now() - tBurst0 < 4000) {
	await k.runFrame(bootConfig.maxInstructionsPerFrame, bootConfig.maxWallMs);
	burstFrames++;
	if (k.win32.waitingForMessage && k.win32.messageQueue.length === 0) break;
}
const burstMs = performance.now() - tBurst0;
const burstInsns = k.cpu.instructionCount - burstStartInsns;
const moveBurst = {
	injected: 20,
	queuedAfterBurst,
	frames: burstFrames,
	totalMs: Number(burstMs.toFixed(2)),
	totalInsns: burstInsns,
	remainingQueue: k.win32.messageQueue.length,
	profile: summarizeCounters(counters, fbEvents.slice(fbPhaseStart), treeEvents.slice(treePhaseStart)),
};
sampleRss();

// ---- PHASE 4: Mouse Click Event-to-Pixel ----
resetPhase();
const clickStartInsns = k.cpu.instructionCount;
const tClick0 = performance.now();
k.injectMouseEvent(0x10074, 'ldown', 200, 200, 1);
k.injectMouseEvent(0x10074, 'lup', 200, 200, 0);
let clickDrainedMs = null;
let clickPixelMs = null;
let clickPixelInsns = null;
let clickFrames = 0;
while (clickFrames < 40 && performance.now() - tClick0 < 3000) {
	await k.runFrame(bootConfig.maxInstructionsPerFrame, bootConfig.maxWallMs);
	clickFrames++;
	if (clickDrainedMs === null && k.win32.messageQueue.length === 0) {
		clickDrainedMs = performance.now() - tClick0;
	}
	if (clickPixelMs === null && fbEvents.length > fbPhaseStart) {
		clickPixelMs = performance.now() - tClick0;
		clickPixelInsns = k.cpu.instructionCount - clickStartInsns;
	}
	if (k.win32.waitingForMessage && clickDrainedMs !== null) break;
}
const phase4 = {
	hwnd: '0x10074',
	frames: clickFrames,
	drainedMs: clickDrainedMs !== null ? Number(clickDrainedMs.toFixed(2)) : null,
	pixelMs: clickPixelMs !== null ? Number(clickPixelMs.toFixed(2)) : null,
	pixelInsns: clickPixelInsns,
	totalMs: Number((performance.now() - tClick0).toFixed(2)),
	totalInsns: k.cpu.instructionCount - clickStartInsns,
	profile: summarizeCounters(counters, fbEvents.slice(fbPhaseStart), treeEvents.slice(treePhaseStart)),
};
sampleRss();

// ---- PHASE 5: Window Resize End-to-End ----
async function measureResize(targetW, targetH) {
	resetPhase();
	const startInsns = k.cpu.instructionCount;
	const t0 = performance.now();
	await k.resizePrimaryWindow(targetW, targetH);
	const resizeCallMs = performance.now() - t0;
	const resizeCallInsns = k.cpu.instructionCount - startInsns;
	let frames = 0;
	let firstPaintAfterResizeMs = null;
	let firstPaintAfterResizeInsns = null;
	let idleStreak = 0;
	while (frames < 120 && performance.now() - t0 < 8000) {
		await k.runFrame(bootConfig.maxInstructionsPerFrame, bootConfig.maxWallMs);
		frames++;
		if (firstPaintAfterResizeMs === null && fbEvents.length > fbPhaseStart) {
			firstPaintAfterResizeMs = performance.now() - t0;
			firstPaintAfterResizeInsns = k.cpu.instructionCount - startInsns;
		}
		if (k.win32.waitingForMessage) {
			idleStreak++;
			if (idleStreak >= 3) break;
		} else {
			idleStreak = 0;
		}
	}
	const totalMs = performance.now() - t0;
	const totalInsns = k.cpu.instructionCount - startInsns;
	const mainFb = k.getWindowFramebuffer(0x10024);
	const qmlFb = k.getWindowFramebuffer(0x10074);
	return {
		target: `${targetW}x${targetH}`,
		resizeCallMs: Number(resizeCallMs.toFixed(2)),
		resizeCallInsns,
		firstPaintMs: firstPaintAfterResizeMs !== null ? Number(firstPaintAfterResizeMs.toFixed(2)) : null,
		firstPaintInsns: firstPaintAfterResizeInsns,
		settleFrames: frames,
		totalMs: Number(totalMs.toFixed(2)),
		totalInsns,
		mips: Number(((totalInsns / 1e6) / Math.max(0.001, totalMs / 1000)).toFixed(2)),
		finalMainFb: mainFb ? `${mainFb.width}x${mainFb.height}` : null,
		finalQmlFb: qmlFb ? `${qmlFb.width}x${qmlFb.height}` : null,
		profile: summarizeCounters(counters, fbEvents.slice(fbPhaseStart), treeEvents.slice(treePhaseStart)),
	};
}

const resize1 = await measureResize(1280, 760);
sampleRss();
const resize2 = await measureResize(1440, 900);
sampleRss();

const report = {
	jitTiering,
	surfaceWasmLoaded,
	peakRssMB: Number((peakRssBytes / (1024 * 1024)).toFixed(1)),
	phase1_boot: phase1,
	phase2_idle: phase2,
	phase3_mouse: { moveQQuick, moveLogin, moveBurst },
	phase4_click: phase4,
	phase5_resize: { resize1, resize2 },
};

if (jsonOut) {
	fs.mkdirSync(path.dirname(jsonOut), { recursive: true });
	fs.writeFileSync(jsonOut, JSON.stringify(report, null, 2));
}

console.log(JSON.stringify(report, null, 2));
