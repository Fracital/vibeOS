import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
	resolve(spec, ctx, next) {
		if (spec.startsWith('.') && !/\.[a-z]+$/.test(spec)) return next(spec + '.ts', ctx);
		return next(spec, ctx);
	},
});

const {
	bitmapGlyphToRaster,
	decodeBase64,
	decodeVfnt,
	finishOutline,
	outlineBounds,
	rasterizeOutline,
} = await import('./fontEngine.ts');

const {
	DEFAULT_FONT_WASM_URL,
	FONT_WASM_FLAG,
	getFontWasmExports,
	initFontWasmFromBytes,
	isFontWasmEnabled,
	resetFontWasmForTest,
} = await import('./fontWasm.ts');

const coreBundle = await import('./fonts/core.ts');
const classicBundle = await import('./fonts/classic.ts');

const wasmPath = new URL('../../public/vibedos-wasm/vibe-font.wasm', import.meta.url);
const wasmBytes = readFileSync(wasmPath);

function makeOutline(pts, ends) {
	const xs = new Float32Array(pts.length);
	const ys = new Float32Array(pts.length);
	const on = new Uint8Array(pts.length);
	for (let i = 0; i < pts.length; i++) {
		xs[i] = pts[i][0];
		ys[i] = pts[i][1];
		on[i] = pts[i][2];
	}
	return finishOutline(xs, ys, on, new Uint16Array(ends));
}

function assertRasterEqual(got, want, label) {
	assert.equal(got.w, want.w, `${label}: w`);
	assert.equal(got.h, want.h, `${label}: h`);
	assert.equal(got.left, want.left, `${label}: left`);
	assert.equal(got.top, want.top, `${label}: top`);
	assert.equal(got.alpha.length, want.alpha.length, `${label}: alpha.length`);
	for (let i = 0; i < got.alpha.length; i++) {
		if (got.alpha[i] !== want.alpha[i]) {
			assert.fail(
				`${label}: alpha mismatch at idx ${i} (x=${i % got.w}, y=${Math.floor(i / got.w)}): wasm=${got.alpha[i]} ts=${want.alpha[i]}`,
			);
		}
	}
}

async function runWithTsAndWasm(fn) {
	resetFontWasmForTest();
	const tsResult = fn();
	await initFontWasmFromBytes(wasmBytes);
	const wasmResult = fn();
	return { tsResult, wasmResult };
}

test('vibe-font.wasm has zero external imports and expected metadata', async () => {
	const mod = await WebAssembly.compile(wasmBytes);
	const imports = WebAssembly.Module.imports(mod);
	assert.equal(imports.length, 0, `expected 0 imports, got ${JSON.stringify(imports)}`);
	assert.equal(DEFAULT_FONT_WASM_URL, '/vibedos-wasm/vibe-font.wasm');

	resetFontWasmForTest();
	const ex = await initFontWasmFromBytes(wasmBytes);
	assert.equal(ex.font_get_version(), 1);
	assert.ok(ex.font_max_points() >= 4096);
	assert.ok(ex.font_max_contours() >= 256);
	assert.ok(ex.font_max_pixels() >= 65536);
	console.log(`[vibe-font.wasm] size=${wasmBytes.byteLength} bytes, imports=0`);
});

test('feature flag defaults ON and respects localStorage opt-out', async () => {
	resetFontWasmForTest();
	assert.equal(isFontWasmEnabled(), true);
	await initFontWasmFromBytes(wasmBytes);
	assert.ok(getFontWasmExports() !== null);

	const prevLocalStorage = globalThis.localStorage;
	const store = new Map();
	globalThis.localStorage = {
		getItem: (k) => (store.has(k) ? store.get(k) : null),
		setItem: (k, v) => store.set(k, String(v)),
		removeItem: (k) => store.delete(k),
	};
	try {
		assert.equal(isFontWasmEnabled(), true);
		store.set(FONT_WASM_FLAG, '0');
		assert.equal(isFontWasmEnabled(), false);
		assert.equal(getFontWasmExports(), null);
		store.set(FONT_WASM_FLAG, '1');
		assert.equal(isFontWasmEnabled(), true);
		assert.ok(getFontWasmExports() !== null);
	} finally {
		if (prevLocalStorage === undefined) delete globalThis.localStorage;
		else globalThis.localStorage = prevLocalStorage;
	}
});

test('outlineBounds exact parity on synthetic outlines and affine transforms', async () => {
	const outlines = [
		makeOutline(
			[
				[-120, -250, 1],
				[840, -250, 1],
				[840, 1420, 1],
				[-120, 1420, 1],
			],
			[3],
		),
		makeOutline(
			[
				[0, 0, 0],
				[500, 1200, 0],
				[1000, 0, 0],
				[700, 300, 1],
				[300, 300, 1],
			],
			[4],
		),
	];
	const transforms = [
		{ xx: 1, xy: 0, yx: 0, yy: 1 },
		{ xx: 1.15, xy: 0.25, yx: 0, yy: 1 },
		{ xx: 0.8660254, xy: -0.5, yx: 0.5, yy: 0.8660254 },
		{ xx: -1, xy: 0.35, yx: -0.2, yy: 0.9 },
	];
	const scales = [0.006, 0.015, 0.048];

	for (let oi = 0; oi < outlines.length; oi++) {
		for (let ti = 0; ti < transforms.length; ti++) {
			for (const scale of scales) {
				const { tsResult, wasmResult } = await runWithTsAndWasm(() =>
					outlineBounds(outlines[oi], scale, transforms[ti]),
				);
				assert.deepEqual(wasmResult, tsResult, `outline=${oi} tf=${ti} scale=${scale}`);
			}
		}
	}
});

test('rasterizeOutline exact parity on straight, curved, all-off-curve, hole, and dropout contours', async () => {
	// 1. Hollow box (outer CW, inner CCW hole)
	const hollowBox = makeOutline(
		[
			[100, 100, 1],
			[100, 1300, 1],
			[1100, 1300, 1],
			[1100, 100, 1],
			[350, 350, 1],
			[850, 350, 1],
			[850, 1050, 1],
			[350, 1050, 1],
		],
		[3, 7],
	);

	// 2. All-off-curve oval (exercises first < 0 implied midpoint start)
	const allOffOval = makeOutline(
		[
			[500, 0, 0],
			[1000, 0, 0],
			[1000, 700, 0],
			[1000, 1400, 0],
			[500, 1400, 0],
			[0, 1400, 0],
			[0, 700, 0],
			[0, 0, 0],
		],
		[7],
	);

	// 3. Thin stems (exercises horizontal and vertical mono dropout control)
	const thinCross = makeOutline(
		[
			[480, 0, 1],
			[515, 0, 1],
			[515, 1000, 1],
			[480, 1000, 1],
			[0, 480, 1],
			[1000, 480, 1],
			[1000, 515, 1],
			[0, 515, 1],
		],
		[3, 7],
	);

	// 4. Mixed on-curve / off-curve S-shape
	const sCurve = makeOutline(
		[
			[100, 200, 1],
			[500, 0, 0],
			[900, 200, 1],
			[950, 550, 0],
			[500, 700, 0],
			[150, 900, 0],
			[200, 1250, 1],
			[600, 1450, 0],
			[950, 1200, 1],
			[800, 1050, 1],
			[550, 1200, 0],
			[350, 1100, 1],
			[300, 900, 0],
			[600, 750, 0],
			[800, 450, 0],
			[700, 250, 1],
			[450, 180, 0],
			[250, 320, 1],
		],
		[17],
	);

	const cases = [
		['hollowBox', hollowBox],
		['allOffOval', allOffOval],
		['thinCross', thinCross],
		['sCurve', sCurve],
	];
	const transforms = [
		{ xx: 1, xy: 0, yx: 0, yy: 1 },
		{ xx: 1, xy: 0.25, yx: 0, yy: 1 },
		{ xx: 0.92, xy: -0.38, yx: 0.38, yy: 0.92 },
	];

	for (const [name, outline] of cases) {
		for (const scale of [0.008, 0.016, 0.036]) {
			for (const tf of transforms) {
				for (const mono of [false, true]) {
					for (const embolden of [0, 1, 2]) {
						const { tsResult, wasmResult } = await runWithTsAndWasm(() =>
							rasterizeOutline(outline, scale, tf, mono, embolden),
						);
						assertRasterEqual(
							wasmResult,
							tsResult,
							`${name} scale=${scale} mono=${mono} embolden=${embolden}`,
						);
					}
				}
			}
		}
	}
});

test('bitmapGlyphToRaster exact parity across widths, scales, embolden, and italic shear', async () => {
	const glyphs = [
		{ advance: 0, w: 0, h: 0, left: 0, top: 0, bits: new Uint8Array(0) },
		{ advance: 6, w: 5, h: 7, left: 1, top: 7, bits: new Uint8Array([0x70, 0x88, 0x88, 0xf8, 0x88, 0x88, 0x88]) },
		{ advance: 9, w: 8, h: 8, left: 0, top: 8, bits: new Uint8Array([0xff, 0x81, 0xbd, 0xa5, 0xa5, 0xbd, 0x81, 0xff]) },
		{
			advance: 14,
			w: 13,
			h: 6,
			left: -1,
			top: 5,
			bits: new Uint8Array([0xf0, 0x18, 0x88, 0x20, 0x77, 0xe0, 0x11, 0x40, 0xaa, 0xa8, 0xff, 0xf8]),
		},
	];

	for (let gi = 0; gi < glyphs.length; gi++) {
		for (const scale of [1, 2, 3]) {
			for (const embolden of [0, 1, 2]) {
				for (const shear of [0, 0.2, 0.35]) {
					const { tsResult, wasmResult } = await runWithTsAndWasm(() =>
						bitmapGlyphToRaster(glyphs[gi], scale, embolden, shear),
					);
					assertRasterEqual(
						wasmResult,
						tsResult,
						`bitmap=${gi} scale=${scale} embolden=${embolden} shear=${shear}`,
					);
				}
			}
		}
	}
});

test('exact byte-for-byte parity on real bundled TrueType outlines (core.ts)', async () => {
	const faces = decodeVfnt(decodeBase64(coreBundle.VFNT_DATA));
	assert.ok(faces.length > 0, 'expected bundled outline faces');

	const sampleChars = 'ABCEFGHIJKLMNOPQRSTUVWXYZabcdefgijmopqswxyz0123456789@#$%&?';
	let checked = 0;

	for (const face of faces.slice(0, 3)) {
		const upem = face.metrics.upem;
		for (let i = 0; i < sampleChars.length; i++) {
			const gid = face.glyphIndex(sampleChars.charCodeAt(i));
			if (gid === 0) continue;
			const outline = face.outline(gid);
			if (!outline) continue;
			for (const ppem of [11, 18, 36]) {
				const scale = ppem / upem;
				const tf = i % 3 === 0 ? { xx: 1, xy: 0.21, yx: 0, yy: 1 } : { xx: 1, xy: 0, yx: 0, yy: 1 };
				const mono = (i + ppem) % 2 === 0;
				const embolden = i % 5 === 0 ? 1 : 0;

				const { tsResult: tsB, wasmResult: wasmB } = await runWithTsAndWasm(() =>
					outlineBounds(outline, scale, tf),
				);
				assert.deepEqual(wasmB, tsB, `${face.id} gid=${gid} ppem=${ppem} bounds`);

				const { tsResult: tsR, wasmResult: wasmR } = await runWithTsAndWasm(() =>
					rasterizeOutline(outline, scale, tf, mono, embolden),
				);
				assertRasterEqual(wasmR, tsR, `${face.id} gid=${gid} ppem=${ppem} mono=${mono} emb=${embolden}`);
				checked++;
			}
		}
	}
	assert.ok(checked > 100, `expected >100 real outline checks, got ${checked}`);
	console.log(`[vibe-font.wasm] verified ${checked} real TrueType outline rasterizations byte-for-byte`);
});

test('exact byte-for-byte parity on real bundled bitmap strikes (classic.ts)', async () => {
	const faces = decodeVfnt(decodeBase64(classicBundle.VFNT_DATA));
	let checked = 0;

	for (const face of faces) {
		if (face.kind !== 'bitmap' || face.strikes.length === 0) continue;
		const strike = face.strikes[0];
		let count = 0;
		for (const [gid, g] of strike.glyphs) {
			if (count++ >= 24) break;
			const scale = (count % 2) + 1;
			const embolden = count % 3 === 0 ? 1 : 0;
			const shear = count % 4 === 0 ? 0.25 : 0;
			const { tsResult, wasmResult } = await runWithTsAndWasm(() =>
				bitmapGlyphToRaster(g, scale, embolden, shear),
			);
			assertRasterEqual(wasmResult, tsResult, `${face.id} strike=${strike.ppem} gid=${gid}`);
			checked++;
		}
	}
	assert.ok(checked > 50, `expected >50 real bitmap strike checks, got ${checked}`);
	console.log(`[vibe-font.wasm] verified ${checked} real bitmap strike rasterizations byte-for-byte`);
});

test('microbenchmark: WASM vs TS glyph rasterization', async () => {
	const faces = decodeVfnt(decodeBase64(coreBundle.VFNT_DATA));
	const face = faces[0];
	const upem = face.metrics.upem;
	const chars = 'The quick brown fox jumps over the lazy dog 0123456789 @#$%&';
	const outlines = [];
	for (let i = 0; i < chars.length; i++) {
		const gid = face.glyphIndex(chars.charCodeAt(i));
		const o = gid ? face.outline(gid) : null;
		if (o) outlines.push(o);
	}
	assert.ok(outlines.length > 20);

	const classicFaces = decodeVfnt(decodeBase64(classicBundle.VFNT_DATA));
	const bitmaps = [];
	for (const f of classicFaces) {
		if (f.kind === 'bitmap' && f.strikes.length > 0) {
			for (const g of f.strikes[0].glyphs.values()) {
				if (g.w > 0 && g.h > 0) bitmaps.push(g);
				if (bitmaps.length >= 64) break;
			}
		}
		if (bitmaps.length >= 64) break;
	}

	const tfId = { xx: 1, xy: 0, yx: 0, yy: 1 };
	const scale32 = 32 / upem;
	const scale64 = 64 / upem;

	const bench = (label, rounds, fn) => {
		// warmup
		for (let i = 0; i < 3; i++) fn();
		const t0 = performance.now();
		for (let i = 0; i < rounds; i++) fn();
		return performance.now() - t0;
	};

	const runAA32 = () => {
		let sum = 0;
		for (let i = 0; i < outlines.length; i++) {
			sum += rasterizeOutline(outlines[i], scale32, tfId, false, 0).alpha.length;
		}
		return sum;
	};

	const runMono64 = () => {
		let sum = 0;
		for (let i = 0; i < outlines.length; i++) {
			sum += rasterizeOutline(outlines[i], scale64, tfId, true, 1).alpha.length;
		}
		return sum;
	};

	const runBitmap = () => {
		let sum = 0;
		for (let i = 0; i < bitmaps.length; i++) {
			sum += bitmapGlyphToRaster(bitmaps[i], 2, 1, 0.25).alpha.length;
		}
		return sum;
	};

	// TS baseline
	resetFontWasmForTest();
	const tsAA32 = bench('ts-aa32', 40, runAA32);
	const tsMono64 = bench('ts-mono64', 20, runMono64);
	const tsBitmap = bench('ts-bitmap', 150, runBitmap);

	// WASM path
	await initFontWasmFromBytes(wasmBytes);
	const wasmAA32 = bench('wasm-aa32', 40, runAA32);
	const wasmMono64 = bench('wasm-mono64', 20, runMono64);
	const wasmBitmap = bench('wasm-bitmap', 150, runBitmap);

	console.log(
		`[bench] rasterizeOutline AA 32px: TS=${tsAA32.toFixed(2)}ms WASM=${wasmAA32.toFixed(2)}ms (${(tsAA32 / wasmAA32).toFixed(2)}x)`,
	);
	console.log(
		`[bench] rasterizeOutline Mono+Dropout+Bold 64px: TS=${tsMono64.toFixed(2)}ms WASM=${wasmMono64.toFixed(2)}ms (${(tsMono64 / wasmMono64).toFixed(2)}x)`,
	);
	console.log(
		`[bench] bitmapGlyphToRaster 2x+Bold+Italic: TS=${tsBitmap.toFixed(2)}ms WASM=${wasmBitmap.toFixed(2)}ms (${(tsBitmap / wasmBitmap).toFixed(2)}x)`,
	);
});
