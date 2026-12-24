#!/usr/bin/env node
// Side-by-side MIPS and framebuffer benchmark for real Roblox Studio (RobloxStudioBeta.exe):
// compares the TypeScript-hosted X86HleKernel (`--engine=ts`, jit=eager) against
// the Rust wasm32-unknown-unknown engine (`--engine=wasm`, public/vibedos-wasm/vibe-hle.wasm)
// on the identical chunked HLE1 menu snapshot workload used by tooling/studio-perf-profile.mjs.
//
// Usage:
//   /home/dev/.local/opt/node/bin/node --experimental-transform-types tooling/studio-wasm-perf-profile.mjs [--engine=wasm|ts] [--manifest=path] [--json=path]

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
const { WasmHleEngine, instantiateVibeHleWasmFromBytes } = await import('../src/nt/x86hle/wasmHleEngine.ts');

const arg = (name, def) => {
	const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.slice(name.length + 3) : def;
};

const engineMode = arg('engine', 'wasm');
const jitTiering = arg('jit', 'eager');
const jsonOut = arg('json', '');
const manifestPath = arg(
	'manifest',
	'public/app-bundles/roblox-studio/menu-snapshot/studio-menu.manifest.json',
);
const wasmPath = arg('wasm', 'public/vibedos-wasm/vibe-hle.wasm');

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user', '/etc']);
	const norm = (p) => {
		const s = String(p || '/').replace(/\\/g, '/').replace(/\/+/g, '/').toLowerCase();
		return s.length > 1 && s.endsWith('/') ? s.slice(0, -1) : s || '/';
	};
	return {
		async exists(p) { return dirs.has(norm(p)) || files.has(norm(p)); },
		async isDirectory(p) { return dirs.has(norm(p)); },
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
		async readFile(p) { return new TextDecoder().decode(await this.readFileBytes(p)); },
		async writeFileBytes(p, data) {
			const np = norm(p);
			const idx = np.lastIndexOf('/');
			if (idx > 0) await this.mkdir(np.slice(0, idx));
			files.set(np, new Uint8Array(data));
		},
		async writeFile(p, text) { await this.writeFileBytes(p, new TextEncoder().encode(String(text))); },
		async rm(p) { files.delete(norm(p)); dirs.delete(norm(p)); },
		async rename(a, b) {
			const data = files.get(norm(a));
			if (data) { files.set(norm(b), data); files.delete(norm(a)); }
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
let wasmEngine = null;
let wasmFbZeroCopyCount = 0;

const k = new X86HleKernel({
	kernel: nt,
	commandLine: '"C:\\RobloxStudio\\RobloxStudioBeta.exe"',
	pid: 1000,
	compatProfile: 'win10',
	jitTiering: engineMode === 'wasm' ? 'interp-only' : jitTiering,
	memoryMb: 256,
	maxMemoryMb: 1024,
	netTransport: createDefaultWinNetTransport(),
	callbacks: {
		onFramebufferUpdate(hwnd, width, height, rgba) {
			if (wasmEngine && rgba.buffer === wasmEngine.exports.memory.buffer) {
				wasmFbZeroCopyCount++;
			}
			fbEvents.push({
				t: performance.now(),
				insns: k.cpu.instructionCount,
				hwnd,
				width,
				height,
				bytes: rgba.byteLength,
				nonZeroSample: rgba.length >= 4 ? (rgba[0] | rgba[1] | rgba[2] | rgba[3]) : 0,
			});
		},
	},
});

if (engineMode === 'wasm') {
	const wasmBytes = fs.readFileSync(wasmPath);
	const ex = await instantiateVibeHleWasmFromBytes(wasmBytes);
	wasmEngine = new WasmHleEngine(ex, 320, 1024);
	wasmEngine.attachToKernel(k, { registerFastHle: true });
}

let jsHleCalls = 0;
const origDispatch = k.win32.dispatch.bind(k.win32);
k.win32.dispatch = async function (cpu, thunkAddr) {
	jsHleCalls++;
	return origDispatch(cpu, thunkAddr);
};
const origTrySync = k.win32.tryDispatchSync.bind(k.win32);
k.win32.tryDispatchSync = function (cpu, thunkAddr) {
	const ok = origTrySync(cpu, thunkAddr);
	if (ok) jsHleCalls++;
	return ok;
};

const bootConfig = getInteractiveBootConfig(60 * 1024 * 1024);

// ---- PHASE 1: Boot / Restore + First Paint ----
const tRestore0 = performance.now();
restoreX86HleSnapshot(k, snap, { queueActivation: true, emitCallbacks: false });
if (wasmEngine) {
	wasmEngine.invalidateCode();
	wasmEngine.registerFastThunksFromRegistry(k.imports);
}
const restoreMs = performance.now() - tRestore0;
const insnsAfterRestore = k.cpu.instructionCount;
const hleAfterRestore = jsHleCalls;
const fastAfterRestore = wasmEngine ? wasmEngine.totalFastHleHits : 0;

const tFirstPaint0 = performance.now();
let bootFrames = 0;
let firstPaintMs = null;
while (bootFrames < 60 && performance.now() - tFirstPaint0 < 4000) {
	await k.runFrame(bootConfig.maxInstructionsPerFrame, bootConfig.maxWallMs);
	bootFrames++;
	if (firstPaintMs === null && fbEvents.length > 0) {
		firstPaintMs = performance.now() - tFirstPaint0;
	}
	if (k.win32.waitingForMessage && bootFrames >= 3) break;
}
const bootSettleMs = performance.now() - tFirstPaint0;
const bootSettleInsns = k.cpu.instructionCount - insnsAfterRestore;
const bootJsHle = jsHleCalls - hleAfterRestore;
const bootFastHle = (wasmEngine ? wasmEngine.totalFastHleHits : 0) - fastAfterRestore;
sampleRss();

// ---- PHASE 2: Idle Steady State (60 frames) ----
const idleStartInsns = k.cpu.instructionCount;
const idleStartHle = jsHleCalls;
const idleStartFast = wasmEngine ? wasmEngine.totalFastHleHits : 0;
const tIdle0 = performance.now();
let idleFrames = 0;
for (let i = 0; i < 60; i++) {
	await k.runFrame(bootConfig.maxInstructionsPerFrame, bootConfig.maxWallMs);
	idleFrames++;
	if (performance.now() - tIdle0 > 4000) break;
}
const idleTotalMs = performance.now() - tIdle0;
const idleInsns = k.cpu.instructionCount - idleStartInsns;
const idleMips = Number(((idleInsns / 1e6) / Math.max(0.001, idleTotalMs / 1000)).toFixed(2));
const idleJsHle = jsHleCalls - idleStartHle;
const idleFastHle = (wasmEngine ? wasmEngine.totalFastHleHits : 0) - idleStartFast;
sampleRss();

// ---- PHASE 5: Window Resize (1280x760 and 1440x900) ----
async function measureResize(targetW, targetH) {
	const startInsns = k.cpu.instructionCount;
	const startHle = jsHleCalls;
	const startFast = wasmEngine ? wasmEngine.totalFastHleHits : 0;
	const startFb = fbEvents.length;
	const t0 = performance.now();
	await k.resizePrimaryWindow(targetW, targetH);
	let frames = 0;
	let idleStreak = 0;
	while (frames < 120 && performance.now() - t0 < 8000) {
		await k.runFrame(bootConfig.maxInstructionsPerFrame, bootConfig.maxWallMs);
		frames++;
		if (k.win32.waitingForMessage) {
			idleStreak++;
			if (idleStreak >= 3) break;
		} else {
			idleStreak = 0;
		}
	}
	const totalMs = performance.now() - t0;
	const totalInsns = k.cpu.instructionCount - startInsns;
	const dJsHle = jsHleCalls - startHle;
	const dFastHle = (wasmEngine ? wasmEngine.totalFastHleHits : 0) - startFast;
	const mainFb = k.getWindowFramebuffer(0x10024);
	const qmlFb = k.getWindowFramebuffer(0x10074);
	return {
		target: `${targetW}x${targetH}`,
		frames,
		totalMs: Number(totalMs.toFixed(1)),
		totalInsns,
		mips: Number(((totalInsns / 1e6) / Math.max(0.001, totalMs / 1000)).toFixed(2)),
		jsHleCalls: dJsHle,
		fastWasmHleCalls: dFastHle,
		hlePerKInsn: Number((((dJsHle + dFastHle) * 1000) / Math.max(1, totalInsns)).toFixed(3)),
		fbUpdates: fbEvents.length - startFb,
		finalMainFb: mainFb ? `${mainFb.width}x${mainFb.height}` : null,
		finalQmlFb: qmlFb ? `${qmlFb.width}x${qmlFb.height}` : null,
	};
}

const resize1 = await measureResize(1280, 760);
sampleRss();
const resize2 = await measureResize(1440, 900);
sampleRss();

const tree = k.getWindowTreeSnapshot();
const wasmFbView = wasmEngine ? wasmEngine.getFramebufferView() : null;

const report = {
	engine: engineMode,
	jitTiering: engineMode === 'wasm' ? 'vibe-hle-wasm (vibe-cpu)' : jitTiering,
	peakRssMB: Number((peakRssBytes / (1024 * 1024)).toFixed(1)),
	windowsTotal: tree.windows.length,
	windowsVisible: tree.windows.filter((w) => w.visible).length,
	wasmFbZeroCopyCount,
	wasmFbFinal: wasmFbView
		? { width: wasmFbView.width, height: wasmFbView.height, ptr: wasmFbView.ptr, byteLen: wasmFbView.byteLen }
		: null,
	wasmStats: wasmEngine
		? {
				totalBursts: wasmEngine.totalBursts,
				totalWasmInsns: wasmEngine.totalWasmInsns,
				totalFastHleHits: wasmEngine.totalFastHleHits,
				totalJsHleExits: wasmEngine.totalJsHleExits,
				totalFaultExits: wasmEngine.totalFaultExits,
				totalFbUpdates: wasmEngine.totalFbUpdates,
				totalBulkFillCalls: wasmEngine.totalBulkFillCalls,
				totalBulkFillPixels: wasmEngine.totalBulkFillPixels,
		  }
		: null,
	phase1_boot: {
		decompressMs: Number(decompressMs.toFixed(1)),
		decodeMs: Number(decodeMs.toFixed(1)),
		restoreMs: Number(restoreMs.toFixed(1)),
		rawSnapshotMB: Number((rawBytes / (1024 * 1024)).toFixed(1)),
		bootFrames,
		firstPaintMs: firstPaintMs !== null ? Number(firstPaintMs.toFixed(1)) : null,
		bootSettleMs: Number(bootSettleMs.toFixed(1)),
		bootSettleInsns,
		bootMips: Number(((bootSettleInsns / 1e6) / Math.max(0.001, bootSettleMs / 1000)).toFixed(2)),
		jsHleCalls: bootJsHle,
		fastWasmHleCalls: bootFastHle,
	},
	phase2_idle: {
		frames: idleFrames,
		totalMs: Number(idleTotalMs.toFixed(1)),
		insns: idleInsns,
		mips: idleMips,
		jsHleCalls: idleJsHle,
		fastWasmHleCalls: idleFastHle,
	},
	phase5_resize: { resize1, resize2 },
};

if (wasmEngine) {
	wasmEngine.destroy();
}

if (jsonOut) {
	fs.mkdirSync(path.dirname(jsonOut), { recursive: true });
	fs.writeFileSync(jsonOut, JSON.stringify(report, null, 2));
}

console.log(JSON.stringify(report, null, 2));
