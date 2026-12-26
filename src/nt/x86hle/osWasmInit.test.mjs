import assert from 'node:assert/strict';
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
const surfaceWasm = await import('./surfaceWasm.ts');
const gfxWasm = await import('./winGraphicsWasm.ts');
const crtNumWasm = await import('../crt/crtNumWasm.ts');
const crtString = await import('../crt/crtString.ts');
const osWasmInit = await import('./osWasmInit.ts');
const wasmManifest = await import('./wasmManifest.ts');

const wasmDir = new URL('../../../public/vibedos-wasm/', import.meta.url);
const wasmFiles = {
	'/vibedos-wasm/vibe-ddraw.wasm': readFileSync(fileURLToPath(new URL('vibe-ddraw.wasm', wasmDir))),
	'/vibedos-wasm/vibe-gdi.wasm': readFileSync(fileURLToPath(new URL('vibe-gdi.wasm', wasmDir))),
	'/vibedos-wasm/vibe-surface.wasm': readFileSync(fileURLToPath(new URL('vibe-surface.wasm', wasmDir))),
	'/vibedos-wasm/vibe-gfx.wasm': readFileSync(fileURLToPath(new URL('vibe-gfx.wasm', wasmDir))),
	'/vibedos-wasm/vibe-crt-num.wasm': readFileSync(fileURLToPath(new URL('vibe-crt-num.wasm', wasmDir))),
	'/vibedos-wasm/vibe-regf.wasm': readFileSync(fileURLToPath(new URL('vibe-regf.wasm', wasmDir))),
	'/vibedos-wasm/vibe-pe.wasm': readFileSync(fileURLToPath(new URL('vibe-pe.wasm', wasmDir))),
	'/vibedos-wasm/vibe-creg.wasm': readFileSync(fileURLToPath(new URL('vibe-creg.wasm', wasmDir))),
	'/vibedos-wasm/vibe-registry.wasm': readFileSync(fileURLToPath(new URL('vibe-registry.wasm', wasmDir))),
	'/vibedos-wasm/vibe-vkmap.wasm': readFileSync(fileURLToPath(new URL('vibe-vkmap.wasm', wasmDir))),
	'/vibedos-wasm/vibe-pngenc.wasm': readFileSync(fileURLToPath(new URL('vibe-pngenc.wasm', wasmDir))),
	'/vibedos-wasm/vibe-winmine.wasm': readFileSync(fileURLToPath(new URL('vibe-winmine.wasm', wasmDir))),
	'/vibedos-wasm/vibe-freecell.wasm': readFileSync(fileURLToPath(new URL('vibe-freecell.wasm', wasmDir))),
	'/vibedos-wasm/vibe-sol.wasm': readFileSync(fileURLToPath(new URL('vibe-sol.wasm', wasmDir))),
	'/vibedos-wasm/vibe-calc.wasm': readFileSync(fileURLToPath(new URL('vibe-calc.wasm', wasmDir))),
	'/vibedos-wasm/vibe-dwm.wasm': readFileSync(fileURLToPath(new URL('vibe-dwm.wasm', wasmDir))),
	'/vibedos-wasm/vibe-font.wasm': readFileSync(fileURLToPath(new URL('vibe-font.wasm', wasmDir))),
	'/vibedos-wasm/vibe-ne.wasm': readFileSync(fileURLToPath(new URL('vibe-ne.wasm', wasmDir))),
	'/vibedos-wasm/vibe-ico.wasm': readFileSync(fileURLToPath(new URL('vibe-ico.wasm', wasmDir))),
	'/vibedos-wasm/vibe-cfb.wasm': readFileSync(fileURLToPath(new URL('vibe-cfb.wasm', wasmDir))),
	'/vibedos-wasm/vibe-iexplore.wasm': readFileSync(fileURLToPath(new URL('vibe-iexplore.wasm', wasmDir))),
	'/vibedos-wasm/vibe-win31.wasm': readFileSync(fileURLToPath(new URL('vibe-win31.wasm', wasmDir))),
	'/vibedos-wasm/vibe-win31-apps.wasm': readFileSync(fileURLToPath(new URL('vibe-win31-apps.wasm', wasmDir))),
	'/vibedos-wasm/vibe-win31-drivers.wasm': readFileSync(fileURLToPath(new URL('vibe-win31-drivers.wasm', wasmDir))),
	'/vibedos-wasm/vibe-win95-shell.wasm': readFileSync(fileURLToPath(new URL('vibe-win95-shell.wasm', wasmDir))),
	'/vibedos-wasm/vibe-crypto.wasm': readFileSync(fileURLToPath(new URL('vibe-crypto.wasm', wasmDir))),
	'/vibedos-wasm/vibe-audio-dsp.wasm': readFileSync(fileURLToPath(new URL('vibe-audio-dsp.wasm', wasmDir))),
	'/vibedos-wasm/vibe-metafile.wasm': readFileSync(fileURLToPath(new URL('vibe-metafile.wasm', wasmDir))),
	'/vibedos-wasm/vibe-desktop.wasm': readFileSync(fileURLToPath(new URL('vibe-desktop.wasm', wasmDir))),
	'/vibedos-wasm/vibe-shell.wasm': readFileSync(fileURLToPath(new URL('vibe-shell.wasm', wasmDir))),
	'/vibedos-wasm/vibe-stdio.wasm': readFileSync(fileURLToPath(new URL('vibe-stdio.wasm', wasmDir))),
	'/vibedos-wasm/vibe-moviemk.wasm': readFileSync(fileURLToPath(new URL('vibe-moviemk.wasm', wasmDir))),
	'/vibedos-wasm/vibe-wmplayer.wasm': readFileSync(fileURLToPath(new URL('vibe-wmplayer.wasm', wasmDir))),
	'/vibedos-wasm/vibe-html-tok.wasm': readFileSync(fileURLToPath(new URL('vibe-html-tok.wasm', wasmDir))),
	'/vibedos-wasm/vibe-fs.wasm': readFileSync(fileURLToPath(new URL('vibe-fs.wasm', wasmDir))),
	'/vibedos-wasm/vibe-ntobj.wasm': readFileSync(fileURLToPath(new URL('vibe-ntobj.wasm', wasmDir))),
	'/vibedos-wasm/vibe-winnet.wasm': readFileSync(fileURLToPath(new URL('vibe-winnet.wasm', wasmDir))),
	'/vibedos-wasm/vibe-win16.wasm': readFileSync(fileURLToPath(new URL('vibe-win16.wasm', wasmDir))),
	'/vibedos-wasm/vibe-jvm.wasm': readFileSync(fileURLToPath(new URL('vibe-jvm.wasm', wasmDir))),
	'/vibedos-wasm/vibe-webview2.wasm': readFileSync(fileURLToPath(new URL('vibe-webview2.wasm', wasmDir))),
	'/vibedos-wasm/msdos-wasm-asm.wasm': readFileSync(fileURLToPath(new URL('msdos-wasm-asm.wasm', wasmDir))),
	'/vibedos-wasm/vibe-dos330.wasm': readFileSync(fileURLToPath(new URL('vibe-dos330.wasm', wasmDir))),
	'/vibedos-wasm/vibe-dos60.wasm': readFileSync(fileURLToPath(new URL('vibe-dos60.wasm', wasmDir))),
	'/vibedos-wasm/vibe-dos-utils.wasm': readFileSync(fileURLToPath(new URL('vibe-dos-utils.wasm', wasmDir))),
	'/vibedos-wasm/vibe-nt35.wasm': readFileSync(fileURLToPath(new URL('vibe-nt35.wasm', wasmDir))),
	'/vibedos-wasm/vibe-win2k.wasm': readFileSync(fileURLToPath(new URL('vibe-win2k.wasm', wasmDir))),
	'/vibedos-wasm/vibe-nt-admin.wasm': readFileSync(fileURLToPath(new URL('vibe-nt-admin.wasm', wasmDir))),
	'/vibedos-wasm/vibe-wince.wasm': readFileSync(fileURLToPath(new URL('vibe-wince.wasm', wasmDir))),
	'/vibedos-wasm/vibe-wince-apps.wasm': readFileSync(fileURLToPath(new URL('vibe-wince-apps.wasm', wasmDir))),
	'/vibedos-wasm/vibe-win10.wasm': readFileSync(fileURLToPath(new URL('vibe-win10.wasm', wasmDir))),
};

const ALL_TRUE_STATUS = {
	ddraw: true,
	gdi: true,
	surface: true,
	gfx: true,
	crtNum: true,
	regf: true,
	pe: true,
	creg: true,
	registry: true,
	vkmap: true,
	pngenc: true,
	winmine: true,
	freecell: true,
	sol: true,
	calc: true,
	dwm: true,
	font: true,
	ne: true,
	ico: true,
	cfb: true,
	iexplore: true,
	win31: true,
	win31Apps: true,
	win31Drivers: true,
	win95Shell: true,
	crypto: true,
	audioDsp: true,
	metafile: true,
	desktop: true,
	shell: true,
	stdio: true,
	moviemk: true,
	wmplayer: true,
	htmlTok: true,
	fs: true,
	ntobj: true,
	winnet: true,
	win16: true,
	jvm: true,
	webview2: true,
	msdos: true,
	dos330: true,
	dos60: true,
	dosUtils: true,
	nt35: true,
	win2k: true,
	ntAdmin: true,
	winCe: true,
	winCeApps: true,
	win10: true,
};

const ALL_FALSE_STATUS = {
	ddraw: false,
	gdi: false,
	surface: false,
	gfx: false,
	crtNum: false,
	regf: false,
	pe: false,
	creg: false,
	registry: false,
	vkmap: false,
	pngenc: false,
	winmine: false,
	freecell: false,
	sol: false,
	calc: false,
	dwm: false,
	font: false,
	ne: false,
	ico: false,
	cfb: false,
	iexplore: false,
	win31: false,
	win31Apps: false,
	win31Drivers: false,
	win95Shell: false,
	crypto: false,
	audioDsp: false,
	metafile: false,
	desktop: false,
	shell: false,
	stdio: false,
	moviemk: false,
	wmplayer: false,
	htmlTok: false,
	fs: false,
	ntobj: false,
	winnet: false,
	win16: false,
	jvm: false,
	webview2: false,
	msdos: false,
	dos330: false,
	dos60: false,
	dosUtils: false,
	nt35: false,
	win2k: false,
	ntAdmin: false,
	winCe: false,
	winCeApps: false,
	win10: false,
};

function resetAll() {
	ddWasm.resetDirectDrawWasmForTest();
	gdiWasm.resetGdiWasmForTest();
	surfaceWasm.resetSurfaceWasmForTest();
	gfxWasm.resetWinGraphicsWasmForTest();
	crtNumWasm.resetCrtNumWasmForTest();
	osWasmInit.resetOsWasmInitForTest();
	wasmManifest.resetWasmManifestForTest();
	delete globalThis.__VIBE_DDRAW_WASM__;
	delete globalThis.__VIBE_GDI_WASM__;
	delete globalThis.__VIBE_SURFACE_WASM__;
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

function makeLocalFetch(overrides = {}) {
	return async (url) => {
		const key = String(url);
		if (key in overrides) {
			return overrides[key](key);
		}
		const bytes = wasmFiles[key];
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
		u8,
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
		readCString: (a) => {
			let out = '';
			for (let i = a; u8[i] !== 0; i++) out += String.fromCharCode(u8[i]);
			return out;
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

test('initDirectDrawWasmFromUrl instantiates vibe-ddraw.wasm and exposes usable exports', async () => {
	resetAll();
	await withMockFetch(makeLocalFetch(), async () => {
		const ex = await ddWasm.initDirectDrawWasmFromUrl();
		assert.ok(ex);
		assert.equal(ddWasm.getDirectDrawWasmExports(), ex);
		assert.equal(ddWasm.isDirectDrawWasmReady(), true);
		assert.equal(typeof ex.dd_blit_wasm, 'function');
		const pf = ddWasm.wasmDdPixelFormatForBpp(32);
		assert.deepEqual(pf, { bpp: 32, rMask: 0x00ff0000, gMask: 0x0000ff00, bMask: 0x000000ff });
	});
});

test('initGdiWasmFromUrl instantiates vibe-gdi.wasm and exposes usable exports', async () => {
	resetAll();
	await withMockFetch(makeLocalFetch(), async () => {
		const ex = await gdiWasm.initGdiWasmFromUrl();
		assert.ok(ex);
		assert.equal(gdiWasm.getGdiWasmExports(), ex);
		assert.equal(gdiWasm.isGdiWasmReady(), true);
		assert.equal(typeof ex.gdi_combine_rect_sets_wasm, 'function');
		assert.equal(gdiWasm.wasmGdiRegionComplexity(1), 2);
	});
});

test('initWinGraphicsWasmFromUrl instantiates vibe-gfx.wasm and exposes usable exports', async () => {
	resetAll();
	await withMockFetch(makeLocalFetch(), async () => {
		const ex = await gfxWasm.initWinGraphicsWasmFromUrl();
		assert.ok(ex);
		assert.equal(gfxWasm.getWinGraphicsWasmExports(), ex);
		assert.equal(gfxWasm.isWinGraphicsWasmReady(), true);
		assert.equal(typeof ex.gfx_mat4_identity_wasm, 'function');
		const id = gfxWasm.wasmMat4Identity();
		assert.ok(id);
		assert.equal(id[0], 1);
		assert.equal(id[5], 1);
		assert.equal(id[10], 1);
		assert.equal(id[15], 1);
	});
});

test('initCrtNumWasmFromUrl instantiates vibe-crt-num.wasm and marks ready', async () => {
	resetAll();
	await withMockFetch(makeLocalFetch(), async () => {
		assert.equal(crtNumWasm.isCrtNumWasmReady(), false);
		const ok = await crtNumWasm.initCrtNumWasmFromUrl();
		assert.equal(ok, true);
		assert.equal(crtNumWasm.isCrtNumWasmReady(), true);
	});
});

test('initDirectDrawWasmFromUrl HTTP 404 falls back cleanly and warns once', async () => {
	resetAll();
	const { res, warnings } = await withCapturedWarnings(() =>
		withMockFetch(makeLocalFetch({ '/vibedos-wasm/vibe-ddraw.wasm': async () => ({ ok: false, status: 404 }) }), async () => {
			const r1 = await ddWasm.initDirectDrawWasmFromUrl();
			const r2 = await ddWasm.initDirectDrawWasmFromUrl();
			return [r1, r2];
		}),
	);
	assert.deepEqual(res, [null, null]);
	assert.equal(ddWasm.getDirectDrawWasmExports(), null);
	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /vibe-ddraw\.wasm/);
});

test('initGdiWasmFromUrl fetch error falls back cleanly and warns once', async () => {
	resetAll();
	const { res, warnings } = await withCapturedWarnings(() =>
		withMockFetch(makeLocalFetch({ '/vibedos-wasm/vibe-gdi.wasm': async () => { throw new Error('offline'); } }), async () => {
			const r1 = await gdiWasm.initGdiWasmFromUrl();
			const r2 = await gdiWasm.initGdiWasmFromUrl();
			return [r1, r2];
		}),
	);
	assert.deepEqual(res, [null, null]);
	assert.equal(gdiWasm.getGdiWasmExports(), null);
	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /vibe-gdi\.wasm/);
});

test('initWinGraphicsWasmFromUrl corrupt bytes fall back cleanly and warn once', async () => {
	resetAll();
	const { res, warnings } = await withCapturedWarnings(() =>
		withMockFetch(makeLocalFetch({
			'/vibedos-wasm/vibe-gfx.wasm': async () => ({
				ok: true,
				status: 200,
				async arrayBuffer() { return new Uint8Array([1, 2, 3, 4]).buffer; },
			}),
		}), async () => {
			const r1 = await gfxWasm.initWinGraphicsWasmFromUrl();
			const r2 = await gfxWasm.initWinGraphicsWasmFromUrl();
			return [r1, r2];
		}),
	);
	assert.deepEqual(res, [null, null]);
	assert.equal(gfxWasm.getWinGraphicsWasmExports(), null);
	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /vibe-gfx\.wasm/);
});

test('initCrtNumWasmFromUrl HTTP 500 falls back cleanly and warns once', async () => {
	resetAll();
	const { res, warnings } = await withCapturedWarnings(() =>
		withMockFetch(makeLocalFetch({ '/vibedos-wasm/vibe-crt-num.wasm': async () => ({ ok: false, status: 500 }) }), async () => {
			const r1 = await crtNumWasm.initCrtNumWasmFromUrl();
			const r2 = await crtNumWasm.initCrtNumWasmFromUrl();
			return [r1, r2];
		}),
	);
	assert.deepEqual(res, [false, false]);
	assert.equal(crtNumWasm.isCrtNumWasmReady(), false);
	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /vibe-crt-num\.wasm/);
});

test('initOsWasmModules initializes all 50 WASM modules in parallel', async () => {
	resetAll();
	await withMockFetch(makeLocalFetch(), async () => {
		const status = await osWasmInit.initOsWasmModules();
		assert.deepEqual(status, ALL_TRUE_STATUS);
		assert.ok(ddWasm.getDirectDrawWasmExports());
		assert.ok(gdiWasm.getGdiWasmExports());
		assert.ok(surfaceWasm.getSurfaceWasmExports());
		assert.ok(gfxWasm.getWinGraphicsWasmExports());
		assert.equal(crtNumWasm.isCrtNumWasmReady(), true);
	});
});

test('initOsWasmModules tolerates a missing module without breaking others', async () => {
	resetAll();
	const { res: status, warnings } = await withCapturedWarnings(() =>
		withMockFetch(makeLocalFetch({ '/vibedos-wasm/vibe-gdi.wasm': async () => ({ ok: false, status: 404 }) }), () =>
			osWasmInit.initOsWasmModules(),
		),
	);
	assert.deepEqual(status, { ...ALL_TRUE_STATUS, gdi: false });
	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /vibe-gdi\.wasm/);
});

test('ensureOsWasmModulesInitialized caches boot promise and avoids duplicate fetches', async () => {
	resetAll();
	let fetchCount = 0;
	const baseFetch = makeLocalFetch();
	await withMockFetch(async (url) => {
		fetchCount++;
		return baseFetch(url);
	}, async () => {
		const s1 = await osWasmInit.ensureOsWasmModulesInitialized();
		const s2 = await osWasmInit.ensureOsWasmModulesInitialized();
		assert.deepEqual(s1, ALL_TRUE_STATUS);
		assert.deepEqual(s2, s1);
		// 1 manifest lookup + 5 reset WASM module fetches (the rest stay cached across calls).
		// Subsequent ensureOsWasmModulesInitialized() call adds 0 fetches.
		assert.equal(fetchCount, 6);
	});
});

test('crtString dispatches strtol and strtod through installed WASM implementation', async () => {
	resetAll();
	let parseIntCalls = 0;
	let parseFloatCalls = 0;
	const realImpl = crtNumWasm.createCrtNumWasm(wasmFiles['/vibedos-wasm/vibe-crt-num.wasm']);
	crtString.setCrtNumWasm({
		parseInt(b, base, signed, bits) {
			parseIntCalls++;
			return realImpl.parseInt(b, base, signed, bits);
		},
		parseFloat(b) {
			parseFloatCalls++;
			return realImpl.parseFloat(b);
		},
	});

	const mem = makeFakeMem(4096);
	const strIntPtr = 512;
	const strFltPtr = 560;
	const endPtr = 600;
	mem.writeCString(strIntPtr, '  -0x2a!');
	mem.writeCString(strFltPtr, '3.25e2px');
	const esp = 1024;
	const cpu = makeFakeCpu(esp, [strIntPtr, endPtr, 0]);
	cpu.readArgs(mem);
	const ctx = {
		mem,
		setErrno() {},
		getErrno() { return 0; },
	};

	assert.equal(crtString.dispatchCrtString(ctx, cpu, 'strtol'), true);
	assert.equal(cpu.eax | 0, -42);
	assert.equal(mem.readU32(endPtr), strIntPtr + 7);
	assert.equal(parseIntCalls, 1);

	const cpu2 = makeFakeCpu(esp, [strFltPtr, endPtr]);
	cpu2.readArgs(mem);
	assert.equal(crtString.dispatchCrtString(ctx, cpu2, 'strtod'), true);
	assert.equal(cpu2.getF64(), 325);
	assert.equal(mem.readU32(endPtr), strFltPtr + 6);
	assert.equal(parseFloatCalls, 1);

	crtString.setCrtNumWasm(null);
});

test('global and localStorage opt-out flags disable URL init for every OS WASM module', async () => {
	resetAll();
	globalThis.__VIBE_DDRAW_WASM__ = false;
	globalThis.__VIBE_GDI_WASM__ = false;
	globalThis.__VIBE_SURFACE_WASM__ = false;
	globalThis.__VIBE_GFX_WASM__ = false;
	globalThis.VIBE_CRT_NUM_WASM = false;
	const origLS = globalThis.localStorage;
	const disabledFlags = new Set([
		'vibebox.regfWasm',
		'vibebox.peWasm',
		'vibebox.cregWasm',
		'vibebox.registryWasm',
		'vibebox.vkmapWasm',
		'vibebox.pngencWasm',
		'vibebox.winmineWasm',
		'vibebox.freecellWasm',
		'vibebox.solWasm',
		'vibebox.calcWasm',
		'vibebox.dwmWasm',
		'vibebox.fontWasm',
		'vibebox.neWasm',
		'vibebox.icoWasm',
		'vibebox.cfbWasm',
		'vibebox.iexploreWasm',
		'vibebox.win31Wasm',
		'vibebox.win31AppsWasm',
		'vibebox.win31DriversWasm',
		'vibebox.win95ShellWasm',
		'vibebox.cryptoWasm',
		'vibebox.audioDspWasm',
		'vibebox.metafileWasm',
		'vibebox.desktopWasm',
		'vibebox.shellWasm',
		'vibebox.stdioWasm',
		'vibebox.moviemkWasm',
		'vibebox.wmplayerWasm',
		'vibebox.htmlTokWasm',
		'vibebox.fsWasm',
		'vibebox.ntobjWasm',
		'vibebox.winnetWasm',
		'vibebox.win16Wasm',
		'vibebox.jvmWasm',
		'vibebox.webview2Wasm',
		'vibebox.msdosWasm',
		'vibebox.dos330Wasm',
		'vibebox.dos60Wasm',
		'vibebox.dosUtilsWasm',
		'vibebox.nt35Wasm',
		'vibebox.win2kWasm',
		'vibebox.ntAdminWasm',
		'vibebox.winCeWasm',
		'vibebox.winCeAppsWasm',
		'vibebox.win10Wasm',
	]);
	globalThis.localStorage = { getItem: (k) => (disabledFlags.has(k) ? '0' : null) };
	let fetchCount = 0;
	try {
		await withMockFetch(async () => {
			fetchCount++;
			throw new Error('fetch should not be called when opted out');
		}, async () => {
			const status = await osWasmInit.initOsWasmModules();
			assert.deepEqual(status, ALL_FALSE_STATUS);
			assert.equal(fetchCount, 0);
		});
	} finally {
		if (origLS === undefined) {
			delete globalThis.localStorage;
		} else {
			globalThis.localStorage = origLS;
		}
	}
});
