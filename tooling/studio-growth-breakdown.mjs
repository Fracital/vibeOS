#!/usr/bin/env node
// Measures exact guest instruction counts and per-DLL/per-export EIP hotspots
// across Roblox Studio growth and shrink resizes (1024x708 -> 1280x760 ->
// 1440x900 -> 1600x1000 -> 1280x760).
//
// Usage:
//   /home/dev/.local/opt/node/bin/node --experimental-transform-types tooling/studio-growth-breakdown.mjs [--json=path]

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
const { X86HleKernel, getInteractiveBootConfig } = await import('../src/nt/x86hle/runner.ts');
const { createDefaultWinNetTransport } = await import('../src/nt/x86hle/winNet.ts');
const { decodeHleSnapshot, restoreX86HleSnapshot } = await import('../src/nt/x86hle/hleSnapshot.ts');

const arg = (name, def) => {
	const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.slice(name.length + 3) : def;
};
const jsonOut = arg('json', '');
const manifestPath = arg(
	'manifest',
	'public/app-bundles/roblox-studio/menu-snapshot/studio-menu.manifest.json',
);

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
			for (const part of parts) { cur += '/' + part; dirs.add(cur); }
		},
		async readdir() { return []; },
		async readFileBytes(p) {
			const b = files.get(norm(p));
			if (!b) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
			return new Uint8Array(b);
		},
		async readFile(p) { return new TextDecoder().decode(await this.readFileBytes(p)); },
		async writeFileBytes(p, d) { files.set(norm(p), new Uint8Array(d)); },
		async writeFile(p, s) { files.set(norm(p), new TextEncoder().encode(String(s))); },
		async rm(p) { files.delete(norm(p)); dirs.delete(norm(p)); },
		async rename(a, b) { files.set(norm(b), files.get(norm(a))); files.delete(norm(a)); },
	};
}

function loadChunkedSnapshot(mPath) {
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
	for (const p of parts) { combined.set(p, off); off += p.byteLength; }
	return decodeHleSnapshot(combined);
}

const snap = loadChunkedSnapshot(manifestPath);
const nt = new NtKernel(createMemoryFs());
await nt.init();

let fbCount = 0;
let fbBytes = 0;
let lastFbHwnd = 0;
let lastFbW = 0;
let lastFbH = 0;

const k = new X86HleKernel({
	kernel: nt,
	commandLine: '"C:\\RobloxStudio\\RobloxStudioBeta.exe"',
	pid: 1000,
	compatProfile: 'win10',
	jitTiering: 'eager',
	memoryMb: 256,
	maxMemoryMb: 1024,
	netTransport: createDefaultWinNetTransport(),
	callbacks: {
		onFramebufferUpdate(hwnd, width, height, rgba) {
			fbCount++;
			fbBytes += rgba.byteLength;
			lastFbHwnd = hwnd;
			lastFbW = width;
			lastFbH = height;
		},
	},
});

restoreX86HleSnapshot(k, snap, { queueActivation: true, emitCallbacks: false });

// Build sorted module + export table for fast EIP attribution
const moduleRanges = [];
for (const mod of k.moduleLoader.getLoadedModules?.() ?? []) {
	const base = mod.loadBase >>> 0;
	const size = (mod.info?.sizeOfImage ?? mod.sizeOfImage ?? 0) >>> 0;
	const sortedExports = [];
	if (mod.exports?.byName) {
		for (const [name, addr] of mod.exports.byName.entries()) {
			sortedExports.push({ addr: addr >>> 0, name });
		}
		sortedExports.sort((a, b) => a.addr - b.addr);
	}
	moduleRanges.push({
		name: mod.name || mod.exports?.dllName || `mod_0x${base.toString(16)}`,
		base,
		end: (base + size) >>> 0,
		exports: sortedExports,
	});
}
if (k.loadedImage) {
	const base = k.loadedImage.loadBase >>> 0;
	const size = (k.loadedImage.sizeOfImage ?? 0) >>> 0;
	if (!moduleRanges.some((m) => m.base === base)) {
		moduleRanges.push({ name: 'RobloxStudioBeta.exe', base, end: (base + size) >>> 0, exports: [] });
	}
}
moduleRanges.sort((a, b) => a.base - b.base);

function resolveSymbol(eip) {
	const addr = eip >>> 0;
	for (const m of moduleRanges) {
		if (addr >= m.base && addr < m.end) {
			let sym = `${m.name}+0x${(addr - m.base).toString(16)}`;
			if (m.exports.length > 0) {
				let lo = 0;
				let hi = m.exports.length - 1;
				let best = -1;
				while (lo <= hi) {
					const mid = (lo + hi) >>> 1;
					if (m.exports[mid].addr <= addr) {
						best = mid;
						lo = mid + 1;
					} else {
						hi = mid - 1;
					}
				}
				if (best >= 0 && addr - m.exports[best].addr < 0x10000) {
					sym = `${m.name}!${m.exports[best].name}`;
				}
			}
			return { mod: m.name, sym };
		}
	}
	return { mod: 'unknown', sym: `0x${addr.toString(16)}` };
}

// Wrap cpu.stepBurst to attribute burst instructions to starting EIP symbol
let samplingActive = false;
let modInsns = new Map();
let symInsns = new Map();
let sampledTotal = 0;

const origStepBurst = k.cpu.stepBurst.bind(k.cpu);
k.cpu.stepBurst = function (maxSteps, onSyncHle) {
	const eip0 = k.cpu.eip >>> 0;
	const n = origStepBurst(maxSteps, onSyncHle);
	if (samplingActive && n > 0) {
		const { mod, sym } = resolveSymbol(eip0);
		modInsns.set(mod, (modInsns.get(mod) ?? 0) + n);
		symInsns.set(sym, (symInsns.get(sym) ?? 0) + n);
		sampledTotal += n;
	}
	return n;
};

let bitBltCalls = 0;
let bitBltMs = 0;
const origDirect = k.win32.gdi.bitBltFromDibDirect.bind(k.win32.gdi);
k.win32.gdi.bitBltFromDibDirect = function (...args) {
	const t0 = performance.now();
	const r = origDirect(...args);
	if (r !== null) {
		bitBltCalls++;
		bitBltMs += performance.now() - t0;
	}
	return r;
};
const origBitBlt = k.win32.gdi.bitBlt.bind(k.win32.gdi);
k.win32.gdi.bitBlt = function (...args) {
	const t0 = performance.now();
	const r = origBitBlt(...args);
	bitBltCalls++;
	bitBltMs += performance.now() - t0;
	return r;
};

// Warm up 10 frames before resizing
const bootConfig = getInteractiveBootConfig(60 * 1024 * 1024);
for (let i = 0; i < 10; i++) {
	await k.runFrame(bootConfig.maxInstructionsPerFrame, 25);
}

async function runResizeStep(label, w, h) {
	modInsns = new Map();
	symInsns = new Map();
	sampledTotal = 0;
	fbCount = 0;
	fbBytes = 0;
	bitBltCalls = 0;
	bitBltMs = 0;

	// Also wrap WasmJitCache.tryExecuteBurst once promoted
	if (k.jit && !k.jit.__wrappedForSampling) {
		const origTryBurst = k.jit.tryExecuteBurst.bind(k.jit);
		k.jit.tryExecuteBurst = function (cpu, maxInsns, stopAt, onSync) {
			const eip0 = cpu.eip >>> 0;
			const n = origTryBurst(cpu, maxInsns, stopAt, onSync);
			if (samplingActive && n > 0) {
				const { mod, sym } = resolveSymbol(eip0);
				modInsns.set(mod, (modInsns.get(mod) ?? 0) + n);
				symInsns.set(sym, (symInsns.get(sym) ?? 0) + n);
				sampledTotal += n;
			}
			return n;
		};
		k.jit.__wrappedForSampling = true;
	}

	const startInsns = k.cpu.instructionCount;
	const t0 = performance.now();
	samplingActive = true;
	await k.resizePrimaryWindow(w, h);

	// Run until QQuickView (0x10074) has painted at the new size + 5 quiet frames (or 15s cap)
	let frames = 0;
	let quietFrames = 0;
	let lastQmlBitBltFrame = -1;
	let prevBitBlts = bitBltCalls;
	while (frames < 300 && performance.now() - t0 < 15_000) {
		await k.runFrame(bootConfig.maxInstructionsPerFrame, 50);
		frames++;
		if (bitBltCalls > prevBitBlts) {
			prevBitBlts = bitBltCalls;
			lastQmlBitBltFrame = frames;
			quietFrames = 0;
		} else {
			quietFrames++;
		}
		const qml = k.getWindowFramebuffer(0x10074);
		if (qml && qml.width >= w - 6 && qml.height >= h - 10 && lastQmlBitBltFrame > 0 && quietFrames >= 6) {
			break;
		}
	}
	samplingActive = false;
	const totalMs = performance.now() - t0;
	const totalInsns = k.cpu.instructionCount - startInsns;
	const denom = Math.max(1, sampledTotal);

	const byModule = [...modInsns.entries()]
		.sort((a, b) => b[1] - a[1])
		.slice(0, 10)
		.map(([mod, insns]) => ({
			mod,
			insns,
			pct: Number(((insns * 100) / denom).toFixed(1)),
		}));
	const topSymbols = [...symInsns.entries()]
		.sort((a, b) => b[1] - a[1])
		.slice(0, 15)
		.map(([sym, insns]) => ({
			sym,
			insns,
			pct: Number(((insns * 100) / denom).toFixed(1)),
		}));

	const byCategoryMap = new Map();
	for (const [sym, insns] of symInsns.entries()) {
		const cat = classifySymbol(sym);
		byCategoryMap.set(cat, (byCategoryMap.get(cat) ?? 0) + insns);
	}
	const byCategory = [...byCategoryMap.entries()]
		.sort((a, b) => b[1] - a[1])
		.map(([category, insns]) => ({
			category,
			insns,
			pctOfSampled: Number(((insns * 100) / denom).toFixed(1)),
		}));

	const qml = k.getWindowFramebuffer(0x10074);
	return {
		label,
		target: `${w}x${h}`,
		pixels: w * h,
		finalQml: qml ? `${qml.width}x${qml.height}` : null,
		frames,
		totalMs: Number(totalMs.toFixed(1)),
		totalInsns,
		mips: Number(((totalInsns / 1e6) / Math.max(0.001, totalMs / 1000)).toFixed(2)),
		insnsPerPixel: Number((totalInsns / (w * h)).toFixed(2)),
		fbUpdates: fbCount,
		fbTotalMB: Number((fbBytes / (1024 * 1024)).toFixed(2)),
		bitBltCalls,
		bitBltMs: Number(bitBltMs.toFixed(2)),
		sampledCoveragePct: Number(((sampledTotal * 100) / Math.max(1, totalInsns)).toFixed(1)),
		byCategory,
		byModule,
		topSymbols,
	};
}

function classifySymbol(sym) {
	const s = sym.toLowerCase();
	if (/scale_image|fetchtransformed|drawimage|drawpixmap|qimage::smoothscaled|qimage::scaled|qt_scale/.test(s)) {
		return 'banner_artwork_rescale';
	}
	if (/comp_func|blend|memfill|rasterpaintengine|spandata|fetchuntransformed|qt_fetch|qdrawhelper|qpaintengine/.test(s)) {
		return 'alpha_compositing';
	}
	if (/fontengine|glyph|drawtext|qtext|freetype|harfbuzz|statictext/.test(s)) {
		return 'glyph_rasterization';
	}
	if (/qsg|qquick|layout|geometry|resize|qwidget|qml|qv4|anchor|positioner/.test(s)) {
		return 'layout_recenter';
	}
	return 'everything_else';
}

function linearFit(points) {
	const n = points.length;
	if (n < 2) return null;
	let sx = 0, sy = 0, sxx = 0, sxy = 0;
	for (const { x, y } of points) {
		sx += x;
		sy += y;
		sxx += x * x;
		sxy += x * y;
	}
	const denom = n * sxx - sx * sx;
	if (denom === 0) return null;
	const slope = (n * sxy - sx * sy) / denom;
	const intercept = (sy - slope * sx) / n;
	const meanY = sy / n;
	let ssTot = 0, ssRes = 0;
	for (const { x, y } of points) {
		const pred = slope * x + intercept;
		ssTot += (y - meanY) ** 2;
		ssRes += (y - pred) ** 2;
	}
	const r2 = ssTot > 0 ? 1 - ssRes / ssTot : 1;
	return {
		slopeInsnsPerPixel: Number(slope.toFixed(2)),
		interceptInsns: Math.round(intercept),
		r2: Number(r2.toFixed(4)),
	};
}

const steps = [];
steps.push(await runResizeStep('grow_1024_to_1280', 1280, 760));
steps.push(await runResizeStep('grow_1280_to_1440', 1440, 900));
steps.push(await runResizeStep('grow_1440_to_1600', 1600, 1000));
steps.push(await runResizeStep('shrink_1600_to_1280', 1280, 760));

const growthLinearFit = linearFit(
	steps.slice(0, 3).map((st) => ({ x: st.pixels, y: st.totalInsns })),
);

const report = {
	loadavg: os.loadavg().map((v) => Number(v.toFixed(2))),
	peakRssMB: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1)),
	growthLinearFit,
	steps,
};
if (jsonOut) {
	fs.mkdirSync(path.dirname(jsonOut), { recursive: true });
	fs.writeFileSync(jsonOut, JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report, null, 2));
