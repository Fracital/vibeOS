import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

registerHooks({
	resolve(spec, ctx, next) {
		if (spec.startsWith('.') && !/\.[a-z]+$/.test(spec)) return next(spec + '.ts', ctx);
		return next(spec, ctx);
	},
});

const ddWasm = await import('./directDrawWasm.ts');
const gdiWasm = await import('./gdiWasm.ts');
const gfxWasm = await import('./winGraphicsWasm.ts');
const crtNumWasm = await import('../crt/crtNumWasm.ts');
const crtString = await import('../crt/crtString.ts');
const osWasmInit = await import('./osWasmInit.ts');
const wasmManifest = await import('./wasmManifest.ts');
const explorerLoader = await import('../explorer/wasmExplorerLoader.ts');
const { buildWasmManifest } = await import('../../../tooling/build-wasm-manifest.mjs');

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const wasmDirUrl = new URL('../../../public/vibedos-wasm/', import.meta.url);
const manifestDiskPath = fileURLToPath(new URL('manifest.json', wasmDirUrl));

const OS_WASM_KEYS = Object.keys(osWasmInit.OS_WASM_PATHS).filter((k) => k !== 'explorer');
const ALL_TRUE_STATUS = Object.fromEntries(OS_WASM_KEYS.map((k) => [k, true]));
const REQUIRED_WIN_ERA_KEYS = [
	'win31', 'win31Apps', 'win31Drivers', 'win16', 'ne', 'iexplore',
	'dos330', 'dos60', 'dosUtils',
	'nt35', 'win2k', 'ntAdmin',
	'winCe', 'winCeApps', 'win10',
];
const CORE_WASM_PATHS = [
	'/vibedos-wasm/vibe-ddraw.wasm',
	'/vibedos-wasm/vibe-gdi.wasm',
	'/vibedos-wasm/vibe-gfx.wasm',
	'/vibedos-wasm/vibe-crt-num.wasm',
];

const wasmBytes = Object.fromEntries(
	Object.values(osWasmInit.OS_WASM_PATHS).map((urlPath) => {
		const file = urlPath.replace(/^\/vibedos-wasm\//, '');
		return [urlPath, readFileSync(fileURLToPath(new URL(file, wasmDirUrl)))];
	}),
);

function sha12(buf) {
	return createHash('sha256').update(buf).digest('hex').slice(0, 12);
}

function resetAll() {
	ddWasm.resetDirectDrawWasmForTest();
	gdiWasm.resetGdiWasmForTest();
	gfxWasm.resetWinGraphicsWasmForTest();
	crtNumWasm.resetCrtNumWasmForTest();
	osWasmInit.resetOsWasmInitForTest();
	wasmManifest.resetWasmManifestForTest();
	explorerLoader.resetExplorerWasmForTest();
	delete globalThis.__VIBE_DDRAW_WASM__;
	delete globalThis.__VIBE_GDI_WASM__;
	delete globalThis.__VIBE_GFX_WASM__;
	delete globalThis.VIBE_CRT_NUM_WASM;
}

async function withMockFetch(handler, fn) {
	const origFetch = globalThis.fetch;
	globalThis.fetch = handler;
	try {
		return await fn();
	} finally {
		globalThis.fetch = origFetch;
	}
}

async function withCapturedWarnings(fn) {
	const origWarn = console.warn;
	const warnings = [];
	console.warn = (...args) => warnings.push(args.join(' '));
	try {
		const res = await fn(warnings);
		return { res, warnings };
	} finally {
		console.warn = origWarn;
	}
}

function makeManifestAndWasmFetch(manifest, seenUrls, overrides = {}) {
	return async (url) => {
		const raw = String(url);
		seenUrls.push(raw);
		if (raw in overrides) return overrides[raw](raw);
		const pathOnly = raw.split('?')[0].split('#')[0];
		if (pathOnly === '/vibedos-wasm/manifest.json') {
			return {
				ok: true,
				status: 200,
				async json() { return manifest; },
			};
		}
		const bytes = wasmBytes[pathOnly];
		if (!bytes) {
			return { ok: false, status: 404, async arrayBuffer() { return new ArrayBuffer(0); } };
		}
		const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
		return { ok: true, status: 200, async arrayBuffer() { return copy; } };
	};
}

function makeFakeMem(size = 4096) {
	const u8 = new Uint8Array(size);
	const dv = new DataView(u8.buffer);
	return {
		readU8: (a) => u8[a >>> 0],
		readU16: (a) => dv.getUint16(a >>> 0, true),
		readU32: (a) => dv.getUint32(a >>> 0, true),
		readI32: (a) => dv.getInt32(a >>> 0, true),
		writeU8: (a, v) => { u8[a >>> 0] = v & 0xff; },
		writeU16: (a, v) => { dv.setUint16(a >>> 0, v & 0xffff, true); },
		writeU32: (a, v) => { dv.setUint32(a >>> 0, v >>> 0, true); },
		writeI32: (a, v) => { dv.setInt32(a >>> 0, v | 0, true); },
		writeCString: (a, s) => {
			for (let i = 0; i < s.length; i++) u8[a + i] = s.charCodeAt(i);
			u8[a + s.length] = 0;
		},
	};
}

function makeFakeCpu(esp, args) {
	const st = { x87: [0] };
	return {
		eax: 0,
		edx: 0,
		esp,
		eip: 0,
		fpuPush(v) { st.x87[0] = v; },
		getF64() { return st.x87[0]; },
		readArgs(mem) {
			for (let i = 0; i < args.length; i++) mem.writeU32(esp + 4 + i * 4, args[i]);
		},
	};
}

test('buildWasmManifest produces sorted 12-hex SHA-256 entries for public/vibedos-wasm', () => {
	const manifest = buildWasmManifest();
	const keys = Object.keys(manifest);
	const sorted = [...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
	assert.deepEqual(keys, sorted);
	for (const [k, bytes] of Object.entries(wasmBytes)) {
		assert.equal(manifest[k], sha12(bytes), `hash mismatch for ${k}`);
		assert.match(manifest[k], /^[0-9a-f]{12}$/);
	}
});

test('public/vibedos-wasm/manifest.json on disk matches buildWasmManifest output', () => {
	const onDisk = JSON.parse(readFileSync(manifestDiskPath, 'utf8'));
	assert.deepEqual(onDisk, buildWasmManifest());
	for (const key of Object.keys(wasmBytes)) {
		assert.ok(key in onDisk, `missing ${key} in manifest.json`);
	}
});

test('resolveVersionedWasmUrl appends ?h=<hash> for manifest entries', () => {
	const manifest = { '/vibedos-wasm/vibe-gdi.wasm': '0da8c75a0fc4' };
	assert.equal(
		wasmManifest.resolveVersionedWasmUrl('/vibedos-wasm/vibe-gdi.wasm', manifest),
		'/vibedos-wasm/vibe-gdi.wasm?h=0da8c75a0fc4',
	);
});

test('resolveVersionedWasmUrl preserves existing query params and fragments', () => {
	const manifest = { '/vibedos-wasm/vibe-gfx.wasm': '0742ebe37c40' };
	assert.equal(
		wasmManifest.resolveVersionedWasmUrl('/vibedos-wasm/vibe-gfx.wasm?v=2&h=old#sec', manifest),
		'/vibedos-wasm/vibe-gfx.wasm?v=2&h=0742ebe37c40#sec',
	);
});

test('resolveVersionedWasmUrl leaves unknown and external URLs unchanged', () => {
	const manifest = { '/vibedos-wasm/vibe-ddraw.wasm': '11e7345e9cb2' };
	assert.equal(
		wasmManifest.resolveVersionedWasmUrl('/vibedos-wasm/unknown.wasm', manifest),
		'/vibedos-wasm/unknown.wasm',
	);
	assert.equal(
		wasmManifest.resolveVersionedWasmUrl('https://cdn.example.com/other/foo.wasm', manifest),
		'https://cdn.example.com/other/foo.wasm',
	);
});

test('loadWasmManifest caches fetch and returns {} on HTTP 404 or network failure', async () => {
	resetAll();
	let calls = 0;
	await withMockFetch(async () => {
		calls++;
		return { ok: false, status: 404 };
	}, async () => {
		const m1 = await wasmManifest.loadWasmManifest();
		const m2 = await wasmManifest.loadWasmManifest();
		assert.deepEqual(m1, {});
		assert.deepEqual(m2, {});
		assert.equal(calls, 1);
	});

	resetAll();
	await withMockFetch(async () => {
		throw new Error('offline');
	}, async () => {
		const m = await wasmManifest.loadWasmManifest();
		assert.deepEqual(m, {});
	});
});

test('initOsWasmModules fetches hashed ?h=<hash> URLs from manifest', async () => {
	resetAll();
	const manifest = buildWasmManifest();
	const seen = [];
	await withMockFetch(makeManifestAndWasmFetch(manifest, seen), async () => {
		const res = await osWasmInit.initOsWasmModules();
		assert.deepEqual(res, ALL_TRUE_STATUS);
	});
	assert.equal(seen[0], '/vibedos-wasm/manifest.json');
	for (const key of OS_WASM_KEYS) {
		const urlPath = osWasmInit.OS_WASM_PATHS[key];
		assert.ok(seen.includes(`${urlPath}?h=${manifest[urlPath]}`), `expected hashed fetch for ${urlPath}, got ${seen.join(', ')}`);
	}
});

test('initOsWasmModules skips manifest fetch when all explicit urls are supplied', async () => {
	resetAll();
	const seen = [];
	const explicitUrls = Object.fromEntries(OS_WASM_KEYS.map((k) => [k, osWasmInit.OS_WASM_PATHS[k]]));
	await withMockFetch(makeManifestAndWasmFetch({}, seen), async () => {
		const res = await osWasmInit.initOsWasmModules({ urls: explicitUrls });
		assert.deepEqual(res, ALL_TRUE_STATUS);
	});
	assert.equal(seen.includes('/vibedos-wasm/manifest.json'), false);
	assert.ok(seen.length >= CORE_WASM_PATHS.length && seen.length <= OS_WASM_KEYS.length);
	for (const urlPath of CORE_WASM_PATHS) {
		assert.ok(seen.includes(urlPath), `expected direct unhashed fetch for ${urlPath}, got ${seen.join(', ')}`);
	}
});

test('ensureOsWasmModulesInitialized deduplicates concurrent callers into one fetch wave', async () => {
	resetAll();
	const manifest = buildWasmManifest();
	const seen = [];
	await withMockFetch(makeManifestAndWasmFetch(manifest, seen), async () => {
		const [a, b, c] = await Promise.all([
			osWasmInit.ensureOsWasmModulesInitialized(),
			osWasmInit.ensureOsWasmModulesInitialized(),
			osWasmInit.ensureOsWasmModulesInitialized(),
		]);
		assert.deepEqual(a, ALL_TRUE_STATUS);
		assert.deepEqual(b, a);
		assert.deepEqual(c, a);
	});
	assert.equal(seen.filter((u) => u === '/vibedos-wasm/manifest.json').length, 1);
	assert.equal(new Set(seen).size, seen.length, `expected no duplicate URLs in a single wave, got ${seen.join(', ')}`);
	assert.ok(seen.length >= 1 + CORE_WASM_PATHS.length && seen.length <= 1 + OS_WASM_KEYS.length);
	for (const urlPath of CORE_WASM_PATHS) {
		assert.ok(seen.includes(`${urlPath}?h=${manifest[urlPath]}`), `expected hashed fetch for ${urlPath}, got ${seen.join(', ')}`);
	}
});

test('warmExplorerWasm preloads vibe-explorer.wasm using hashed manifest URL', async () => {
	resetAll();
	const manifest = buildWasmManifest();
	const seen = [];
	assert.equal(explorerLoader.isExplorerWasmReady(), false);
	await withMockFetch(makeManifestAndWasmFetch(manifest, seen), async () => {
		const ex = await explorerLoader.warmExplorerWasm();
		assert.ok(ex);
		assert.equal(typeof ex.explorer_create, 'function');
		assert.equal(explorerLoader.isExplorerWasmReady(), true);
	});
	assert.ok(seen.includes(`/vibedos-wasm/vibe-explorer.wasm?h=${manifest['/vibedos-wasm/vibe-explorer.wasm']}`));
});

test('warmExplorerWasm and concurrent loadExplorerWasm do not double-fetch', async () => {
	resetAll();
	const manifest = buildWasmManifest();
	const seen = [];
	let explorerFetches = 0;
	const base = makeManifestAndWasmFetch(manifest, seen);
	await withMockFetch(async (url) => {
		if (String(url).startsWith('/vibedos-wasm/vibe-explorer.wasm')) explorerFetches++;
		return base(url);
	}, async () => {
		const [warmed, opened, reopened] = await Promise.all([
			explorerLoader.warmExplorerWasm(),
			explorerLoader.loadExplorerWasm(),
			explorerLoader.loadExplorerWasm(),
		]);
		assert.ok(warmed);
		assert.equal(warmed, opened);
		assert.equal(opened, reopened);
		assert.equal(explorerFetches, 1);
	});
});

test('warmExplorerWasm failure returns null and warns once, and loadExplorerWasm can retry', async () => {
	resetAll();
	const manifest = buildWasmManifest();
	const seen = [];
	let shouldFail = true;
	const base = makeManifestAndWasmFetch(manifest, seen);
	const { res, warnings } = await withCapturedWarnings(() =>
		withMockFetch(async (url) => {
			if (shouldFail && String(url).startsWith('/vibedos-wasm/vibe-explorer.wasm')) {
				return { ok: false, status: 503, async arrayBuffer() { return new ArrayBuffer(0); } };
			}
			return base(url);
		}, async () => {
			const failed = await explorerLoader.warmExplorerWasm();
			shouldFail = false;
			const retried = await explorerLoader.loadExplorerWasm();
			return { failed, retried };
		}),
	);
	assert.equal(res.failed, null);
	assert.ok(res.retried);
	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /vibe-explorer\.wasm/);
});

test('crtString early-call fallback matches WASM results before and after install', async () => {
	resetAll();
	const mem = makeFakeMem(4096);
	const ctx = { mem, setErrno() {}, getErrno() { return 0; } };
	const esp = 1024;
	const strIntPtr = 512;
	const strFltPtr = 560;
	const endPtr = 600;
	mem.writeCString(strIntPtr, '  -0x2a!');
	mem.writeCString(strFltPtr, '3.25e2px');

	// Early call before WASM init resolves uses deterministic TS fallback.
	assert.equal(crtString.isCrtNumWasmInstalled(), false);
	const cpuIntTs = makeFakeCpu(esp, [strIntPtr, endPtr, 0]);
	cpuIntTs.readArgs(mem);
	assert.equal(crtString.dispatchCrtString(ctx, cpuIntTs, 'strtol'), true);
	const tsInt = cpuIntTs.eax | 0;
	const tsIntEnd = mem.readU32(endPtr);

	const cpuFltTs = makeFakeCpu(esp, [strFltPtr, endPtr]);
	cpuFltTs.readArgs(mem);
	assert.equal(crtString.dispatchCrtString(ctx, cpuFltTs, 'strtod'), true);
	const tsFlt = cpuFltTs.getF64();
	const tsFltEnd = mem.readU32(endPtr);

	assert.equal(tsInt, -42);
	assert.equal(tsIntEnd, strIntPtr + 7);
	assert.equal(tsFlt, 325);
	assert.equal(tsFltEnd, strFltPtr + 6);

	// After init, WASM path is installed and returns identical results.
	assert.equal(crtNumWasm.installCrtNumWasm(wasmBytes['/vibedos-wasm/vibe-crt-num.wasm']), true);
	assert.equal(crtString.isCrtNumWasmInstalled(), true);

	const cpuIntWasm = makeFakeCpu(esp, [strIntPtr, endPtr, 0]);
	cpuIntWasm.readArgs(mem);
	assert.equal(crtString.dispatchCrtString(ctx, cpuIntWasm, 'strtol'), true);
	assert.equal(cpuIntWasm.eax | 0, tsInt);
	assert.equal(mem.readU32(endPtr), tsIntEnd);

	const cpuFltWasm = makeFakeCpu(esp, [strFltPtr, endPtr]);
	cpuFltWasm.readArgs(mem);
	assert.equal(crtString.dispatchCrtString(ctx, cpuFltWasm, 'strtod'), true);
	assert.equal(cpuFltWasm.getF64(), tsFlt);
	assert.equal(mem.readU32(endPtr), tsFltEnd);
});

test('main-thread win32Runner and worker hleSessionWorker await OS WASM init at choke point', () => {
	const runnerSrc = readFileSync(`${repoRoot}src/dom/win32Runner.ts`, 'utf8');
	const newCalls = runnerSrc.match(/new\s+X86HleKernel\s*\(/g) ?? [];
	assert.equal(newCalls.length, 1, 'win32Runner.ts must only construct X86HleKernel inside createMainThreadHleKernel');
	assert.match(runnerSrc, /async function createMainThreadHleKernel\([\s\S]*?await ensureOsWasmModulesInitialized\(\);[\s\S]*?return new X86HleKernel\(options\);/);

	const factoryCalls = runnerSrc.match(/await\s+createMainThreadHleKernel\s*\(/g) ?? [];
	assert.equal(factoryCalls.length, 8, 'all 8 main-thread X86HleKernel call sites must go through createMainThreadHleKernel');

	const workerSrc = readFileSync(`${repoRoot}src/nt/x86hle/hleSessionWorker.ts`, 'utf8');
	assert.match(workerSrc, /const osWasmReady = ensureOsWasmModulesInitialized\(\);[\s\S]*?await osWasmReady;[\s\S]*?new X86HleKernel\(/);
});

test('all 50 OS WASM modules (incl. win31, dos330/60, nt35, win2k, ntAdmin, winCe, win10) are wired and present', () => {
	assert.equal(OS_WASM_KEYS.length, 50, `expected 50 boot-initialized OS WASM modules, got ${OS_WASM_KEYS.length}`);
	const manifest = buildWasmManifest();
	for (const key of REQUIRED_WIN_ERA_KEYS) {
		assert.ok(OS_WASM_KEYS.includes(key), `missing ${key} in OS_WASM_PATHS`);
		const urlPath = osWasmInit.OS_WASM_PATHS[key];
		assert.ok(urlPath in manifest, `missing ${urlPath} in manifest`);
		assert.ok(wasmBytes[urlPath].byteLength > 0, `empty wasm binary for ${urlPath}`);
	}
	assert.equal(osWasmInit.OS_WASM_PATHS.win31Apps, '/vibedos-wasm/vibe-win31-apps.wasm');
	assert.equal(osWasmInit.OS_WASM_PATHS.win31Drivers, '/vibedos-wasm/vibe-win31-drivers.wasm');
});

test('vibeNativeWinSession initializes full OS WASM suite and routes app launches across all Windows eras', () => {
	const sessionSrc = readFileSync(`${repoRoot}src/dom/vibebox/vibeNativeWinSession.ts`, 'utf8');
	assert.match(sessionSrc, /import \{ ensureOsWasmModulesInitialized \} from '\.\.\/\.\.\/nt\/x86hle\/osWasmInit';/);
	assert.match(sessionSrc, /import \{ resolveXpAppRoute, type XpAppRoute \} from '\.\/xpWasmAppRouter';/);
	assert.match(sessionSrc, /async start\([\s\S]*?ensureOsWasmModulesInitialized\(\{ resolveUrl: assetUrl \}\);/);
	assert.match(sessionSrc, /private launchNativeCommandSync\(cmd: string\): number \{[\s\S]*?const appRoute = resolveXpAppRoute\(cmd\);/);
	assert.match(sessionSrc, /if \(appRoute\.mode === 'wasm'\) \{[\s\S]*?this\.mountComWebViewForApp\(cmd/);
	assert.match(sessionSrc, /if \(appRoute\.mode === 'emulate'\) \{[\s\S]*?this\.pollExeCoExecEvents\(\);/);

	const eras = [
		'win101', 'win203', 'win30', 'win31',
		'win95', 'win98', 'winme',
		'winnt31', 'winnt351', 'winnt4',
		'win2k', 'winxp', 'win7', 'win81', 'win10', 'win11',
	];
	for (const era of eras) {
		assert.ok(
			new RegExp(`text\\.includes\\('${era === 'winnt31' || era === 'winnt351' ? 'winnt3' : era}'\\)`).test(sessionSrc),
			`expected ${era} to be mapped in nativeWinEditionIdForVm`,
		);
	}
});
