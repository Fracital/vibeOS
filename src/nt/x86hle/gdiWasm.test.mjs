import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const gdi = await import('./gdi.ts');
const gdiWasm = await import('./gdiWasm.ts');

const wasmPath = fileURLToPath(new URL('../../../public/vibedos-wasm/vibe-gdi.wasm', import.meta.url));
const wasmBytes = readFileSync(wasmPath);

function r(left, top, right, bottom) {
	return { left, top, right, bottom };
}

function rectsToBytes(rects) {
	const buf = new Int32Array(rects.length * 4);
	for (let i = 0; i < rects.length; i++) {
		buf[i * 4] = rects[i].left | 0;
		buf[i * 4 + 1] = rects[i].top | 0;
		buf[i * 4 + 2] = rects[i].right | 0;
		buf[i * 4 + 3] = rects[i].bottom | 0;
	}
	return new Uint8Array(buf.buffer);
}

function extractRegionRects(engine, hrgn) {
	const obj = engine.objects.get(hrgn >>> 0);
	return obj && obj.kind === 'region' ? obj.rects : [];
}

function compareCombine(label, src1, src2, mode) {
	const engTs = new gdi.GdiEngine();
	const engWasm = new gdi.GdiEngine();

	const makeRgn = (eng, rects) => {
		if (rects.length === 0) return eng.createRectRgn(0, 0, 0, 0);
		let acc = eng.createRectRgn(rects[0].left, rects[0].top, rects[0].right, rects[0].bottom);
		for (let i = 1; i < rects.length; i++) {
			const next = eng.createRectRgn(rects[i].left, rects[i].top, rects[i].right, rects[i].bottom);
			eng.combineRgn(acc, acc, next, gdi.RGN_OR);
			eng.deleteObject(next);
		}
		return acc;
	};

	// Always build fixtures on TS path so both engines start from identical region objects.
	gdiWasm.setGdiWasmEnabled(false);
	const ts1 = makeRgn(engTs, src1);
	const ts2 = makeRgn(engTs, src2);
	const tsDst = engTs.createRectRgn(0, 0, 0, 0);
	const w1 = makeRgn(engWasm, src1);
	const w2 = makeRgn(engWasm, src2);
	const wDst = engWasm.createRectRgn(0, 0, 0, 0);

	const resTs = engTs.combineRgn(tsDst, ts1, ts2, mode);

	gdiWasm.setGdiWasmEnabled(true);
	const resWasm = engWasm.combineRgn(wDst, w1, w2, mode);
	gdiWasm.setGdiWasmEnabled(false);

	assert.equal(resWasm, resTs, `${label}: complexity return mismatch`);
	const rectsTs = extractRegionRects(engTs, tsDst);
	const rectsWasm = extractRegionRects(engWasm, wDst);
	assert.deepEqual(rectsWasm, rectsTs, `${label}: rect list mismatch`);
	assert.deepEqual(rectsToBytes(rectsWasm), rectsToBytes(rectsTs), `${label}: rect byte mismatch`);
}

function compareDirectCombine(label, src1, src2, mode) {
	// Reference: call via GdiEngine with invalid rects directly injected into region object.
	const engTs = new gdi.GdiEngine();
	const engWasm = new gdi.GdiEngine();

	const ts1 = engTs.createRectRgn(0, 0, 0, 0);
	const ts2 = engTs.createRectRgn(0, 0, 0, 0);
	const tsDst = engTs.createRectRgn(0, 0, 0, 0);
	engTs.objects.get(ts1).rects = src1.map((x) => ({ ...x }));
	engTs.objects.get(ts2).rects = src2.map((x) => ({ ...x }));

	const w1 = engWasm.createRectRgn(0, 0, 0, 0);
	const w2 = engWasm.createRectRgn(0, 0, 0, 0);
	const wDst = engWasm.createRectRgn(0, 0, 0, 0);
	engWasm.objects.get(w1).rects = src1.map((x) => ({ ...x }));
	engWasm.objects.get(w2).rects = src2.map((x) => ({ ...x }));

	gdiWasm.setGdiWasmEnabled(false);
	const resTs = engTs.combineRgn(tsDst, ts1, ts2, mode);

	gdiWasm.setGdiWasmEnabled(true);
	const resWasm = engWasm.combineRgn(wDst, w1, w2, mode);
	gdiWasm.setGdiWasmEnabled(false);

	assert.equal(resWasm, resTs, `${label}: complexity mismatch`);
	const rectsTs = extractRegionRects(engTs, tsDst);
	const rectsWasm = extractRegionRects(engWasm, wDst);
	assert.deepEqual(rectsToBytes(rectsWasm), rectsToBytes(rectsTs), `${label}: rect byte mismatch`);

	// Also verify direct wrapper output matches byte-for-byte.
	gdiWasm.setGdiWasmEnabled(true);
	const direct = gdiWasm.wasmGdiCombineRectSets(src1, src2, mode);
	gdiWasm.setGdiWasmEnabled(false);
	assert.deepEqual(rectsToBytes(direct), rectsToBytes(rectsTs), `${label}: direct wrapper mismatch`);
}

let loadMs = 0;

test('vibe-gdi.wasm instantiates with zero imports and flag defaults to true (opt-out supported)', async () => {
	assert.equal(gdiWasm.isGdiWasmEnabled(), true);
	gdiWasm.setGdiWasmEnabled(false);
	assert.equal(gdiWasm.isGdiWasmEnabled(), false);
	assert.equal(gdiWasm.wasmGdiCombineRectSets([r(0, 0, 1, 1)], [], gdi.RGN_COPY), undefined);
	gdiWasm.setGdiWasmEnabled(true);
	const t0 = performance.now();
	const mod = await WebAssembly.compile(wasmBytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);
	await gdiWasm.initGdiWasmFromBytes(wasmBytes);
	loadMs = performance.now() - t0;
	assert.equal(gdiWasm.isGdiWasmReady(), true);
	assert.ok(loadMs >= 0);
	console.log(`vibe-gdi.wasm size=${wasmBytes.byteLength}B loadMs=${loadMs.toFixed(2)}`);
});

test('globalThis.__VIBE_GDI_WASM__ flag toggles delegation', () => {
	const g = globalThis;
	const prev = g.__VIBE_GDI_WASM__;
	try {
		gdiWasm.setGdiWasmEnabled(false);
		g.__VIBE_GDI_WASM__ = false;
		assert.equal(gdiWasm.isGdiWasmEnabled(), false);
		assert.equal(gdiWasm.getGdiWasmExports(), null);
		g.__VIBE_GDI_WASM__ = true;
		assert.equal(gdiWasm.isGdiWasmEnabled(), true);
		assert.notEqual(gdiWasm.getGdiWasmExports(), null);
	} finally {
		if (prev === undefined) delete g.__VIBE_GDI_WASM__;
		else g.__VIBE_GDI_WASM__ = prev;
	}
});

// Cases 1-5: basic overlapping squares across all 5 combine modes
for (const [name, mode] of [
	['RGN_AND', gdi.RGN_AND],
	['RGN_OR', gdi.RGN_OR],
	['RGN_XOR', gdi.RGN_XOR],
	['RGN_DIFF', gdi.RGN_DIFF],
	['RGN_COPY', gdi.RGN_COPY],
]) {
	test(`combineRectSets parity: overlapping squares ${name}`, () => {
		compareCombine(`overlap-${name}`, [r(0, 0, 10, 10)], [r(5, 5, 15, 15)], mode);
	});
}

// Cases 6-9: disjoint rects
for (const [name, mode] of [
	['RGN_AND', gdi.RGN_AND],
	['RGN_OR', gdi.RGN_OR],
	['RGN_XOR', gdi.RGN_XOR],
	['RGN_DIFF', gdi.RGN_DIFF],
]) {
	test(`combineRectSets parity: disjoint rects ${name}`, () => {
		compareCombine(`disjoint-${name}`, [r(0, 0, 10, 10)], [r(20, 20, 30, 30)], mode);
	});
}

// Cases 10-12: identical rects
test('combineRectSets parity: identical rects RGN_AND', () => {
	compareCombine('same-and', [r(4, 4, 20, 20)], [r(4, 4, 20, 20)], gdi.RGN_AND);
});

test('combineRectSets parity: identical rects RGN_XOR yields NULLREGION', () => {
	compareCombine('same-xor', [r(4, 4, 20, 20)], [r(4, 4, 20, 20)], gdi.RGN_XOR);
});

test('combineRectSets parity: identical rects RGN_DIFF yields NULLREGION', () => {
	compareCombine('same-diff', [r(4, 4, 20, 20)], [r(4, 4, 20, 20)], gdi.RGN_DIFF);
});

// Cases 13-15: hole punching & vertical band coalescing
test('combineRectSets parity: center hole punch RGN_DIFF', () => {
	compareCombine('hole-diff', [r(0, 0, 40, 40)], [r(10, 10, 30, 30)], gdi.RGN_DIFF);
});

test('combineRectSets parity: adjacent horizontal rects coalesce under RGN_OR', () => {
	compareCombine('adj-h-or', [r(0, 0, 10, 10)], [r(10, 0, 20, 10)], gdi.RGN_OR);
});

test('combineRectSets parity: adjacent vertical rects coalesce under RGN_OR', () => {
	compareCombine('adj-v-or', [r(0, 0, 10, 10)], [r(0, 10, 10, 20)], gdi.RGN_OR);
});

// Cases 16-18: empty & degenerate/invalid inputs
test('combineRectSets parity: empty src1 and src2', () => {
	compareDirectCombine('empty-both', [], [], gdi.RGN_OR);
});

test('combineRectSets parity: filters invalid rects on RGN_COPY', () => {
	compareDirectCombine(
		'invalid-copy',
		[r(10, 10, 10, 20), r(5, 5, 15, 15), r(20, 10, 10, 20), r(1, 2, 3, 4)],
		[r(0, 0, 100, 100)],
		gdi.RGN_COPY,
	);
});

test('combineRectSets parity: unknown mode returns empty set', () => {
	gdiWasm.setGdiWasmEnabled(true);
	assert.deepEqual(gdiWasm.wasmGdiCombineRectSets([r(0, 0, 10, 10)], [r(5, 5, 15, 15)], 99), []);
	gdiWasm.setGdiWasmEnabled(false);
});

// Cases 19-21: negative coordinates and extreme i32 values
test('combineRectSets parity: negative coordinates across quadrants', () => {
	compareCombine(
		'neg-quad',
		[r(-50, -30, 10, 20), r(-10, -10, 40, 40)],
		[r(-20, -40, 5, 15)],
		gdi.RGN_XOR,
	);
});

test('combineRectSets parity: extreme i32 bounds without overflow', () => {
	compareDirectCombine(
		'extreme-i32',
		[r(-2147483648, -10, 2147483647, 10)],
		[r(-100, -5, 100, 5)],
		gdi.RGN_AND,
	);
});

test('combineRectSets parity: checkerboard grid forces output buffer growth', () => {
	const a = [];
	const b = [];
	for (let y = 0; y < 8; y++) {
		for (let x = 0; x < 8; x++) {
			if ((x + y) % 2 === 0) a.push(r(x * 10, y * 10, x * 10 + 10, y * 10 + 10));
			else b.push(r(x * 10, y * 10, x * 10 + 10, y * 10 + 10));
		}
	}
	compareDirectCombine('checker-xor', a, b, gdi.RGN_XOR);
	compareDirectCombine('checker-or', a, b, gdi.RGN_OR);
});

// Cases 22-24: overlapping unsorted multi-rect inputs
test('combineRectSets parity: unsorted overlapping intervals merge identically', () => {
	compareDirectCombine(
		'unsorted-merge',
		[r(30, 0, 50, 10), r(0, 0, 20, 10), r(15, 0, 35, 10)],
		[r(10, 0, 40, 10)],
		gdi.RGN_DIFF,
	);
});

test('combineRectSets parity: staircase window occlusion RGN_DIFF', () => {
	const screen = [r(0, 0, 800, 600)];
	const windows = [
		r(50, 40, 400, 320),
		r(200, 150, 600, 500),
		r(300, 100, 550, 250),
	];
	compareDirectCombine('staircase-diff', screen, windows, gdi.RGN_DIFF);
});

test('combineRectSets parity: intersect/exclude clip rect on DC', () => {
	const runClipSeq = (enableWasm) => {
		gdiWasm.setGdiWasmEnabled(enableWasm);
		const eng = new gdi.GdiEngine();
		const surface = gdi.createSurface(200, 150);
		const hdc = eng.createWindowDc(1, surface);
		eng.excludeClipRect(hdc, 40, 30, 100, 90);
		eng.intersectClipRect(hdc, 20, 20, 160, 120);
		const c = eng.excludeClipRect(hdc, 110, 50, 140, 80);
		const dc = eng.dcs.get(hdc);
		gdiWasm.setGdiWasmEnabled(false);
		return { c, rects: dc.clipRects ?? (dc.clipRect ? [dc.clipRect] : []) };
	};
	const ts = runClipSeq(false);
	const ws = runClipSeq(true);
	assert.equal(ws.c, ts.c);
	assert.deepEqual(rectsToBytes(ws.rects), rectsToBytes(ts.rects));
});

// Cases 25-27: complexity and bounding box helpers
test('wasmGdiRegionComplexity parity for 0, 1, 2, 10', () => {
	gdiWasm.setGdiWasmEnabled(true);
	assert.equal(gdiWasm.wasmGdiRegionComplexity(0), gdi.NULLREGION);
	assert.equal(gdiWasm.wasmGdiRegionComplexity(1), gdi.SIMPLEREGION);
	assert.equal(gdiWasm.wasmGdiRegionComplexity(2), gdi.COMPLEXREGION);
	assert.equal(gdiWasm.wasmGdiRegionComplexity(10), gdi.COMPLEXREGION);
	gdiWasm.setGdiWasmEnabled(false);
});

test('wasmGdiRectsBoundingBox parity for empty, single, and multi-rect sets', () => {
	gdiWasm.setGdiWasmEnabled(true);
	assert.deepEqual(gdiWasm.wasmGdiRectsBoundingBox([]), {
		bbox: r(0, 0, 0, 0),
		complexity: gdi.NULLREGION,
	});
	assert.deepEqual(gdiWasm.wasmGdiRectsBoundingBox([r(10, 20, 30, 40)]), {
		bbox: r(10, 20, 30, 40),
		complexity: gdi.SIMPLEREGION,
	});
	assert.deepEqual(
		gdiWasm.wasmGdiRectsBoundingBox([r(5, 10, 20, 30), r(-3, 2, 12, 50), r(1, 1, 99, 4)]),
		{
			bbox: r(-3, 1, 99, 50),
			complexity: gdi.COMPLEXREGION,
		},
	);
	gdiWasm.setGdiWasmEnabled(false);
});

test('combineRectSets parity: deterministic PRNG fuzz (30 random trials)', () => {
	let seed = 0x12345678;
	const nextU32 = () => {
		seed ^= seed << 13;
		seed ^= seed >>> 17;
		seed ^= seed << 5;
		return seed >>> 0;
	};
	const genRects = (count) => {
		const out = [];
		for (let i = 0; i < count; i++) {
			const x = (nextU32() % 120) - 20;
			const y = (nextU32() % 120) - 20;
			const w = (nextU32() % 40) + 1;
			const h = (nextU32() % 40) + 1;
			out.push(r(x, y, x + w, y + h));
		}
		return out;
	};
	const modes = [gdi.RGN_AND, gdi.RGN_OR, gdi.RGN_XOR, gdi.RGN_DIFF, gdi.RGN_COPY];
	for (let t = 0; t < 30; t++) {
		const a = genRects(nextU32() % 12);
		const b = genRects(nextU32() % 12);
		const mode = modes[nextU32() % modes.length];
		compareDirectCombine(`fuzz-${t}-m${mode}`, a, b, mode);
	}
});

function makeSurfaceDc(engine, w = 128, h = 128) {
	const hdc = engine.createCompatibleDc(0);
	const hbmp = engine.createCompatibleBitmap(hdc, w, h);
	engine.selectObject(hdc, hbmp);
	const surf = engine.objects.get(hbmp >>> 0).surface;
	surf.rgba.fill(0x22);
	return { hdc, hbmp, surf };
}

function compareDraw(label, drawFn, w = 128, h = 128) {
	const engTs = new gdi.GdiEngine();
	const engWasm = new gdi.GdiEngine();
	const sTs = makeSurfaceDc(engTs, w, h);
	const sWasm = makeSurfaceDc(engWasm, w, h);

	gdiWasm.setGdiWasmEnabled(false);
	drawFn(engTs, sTs.hdc);

	gdiWasm.setGdiWasmEnabled(true);
	drawFn(engWasm, sWasm.hdc);

	assert.deepEqual(sWasm.surf.rgba, sTs.surf.rgba, `${label}: RGBA mismatch`);
}

test('GDI primitives byte-for-byte parity: hatch fills (6 styles x opaque/transparent)', () => {
	for (let hatch = 0; hatch <= 5; hatch++) {
		for (const bkMode of [gdi.OPAQUE, gdi.TRANSPARENT]) {
			compareDraw(`hatch-${hatch}-bk${bkMode}`, (eng, hdc) => {
				const dc = eng.dcs.get(hdc >>> 0);
				dc.bkMode = bkMode;
				dc.bkColor = 0x0011_2233;
				const br = eng.createHatchBrush(hatch, 0x00ee_ccaa);
				eng.fillRect(hdc, 7, 9, 115, 103, br);
			});
		}
	}
});

test('GDI primitives byte-for-byte parity: Bresenham lineTo and polyline (thin/thick/clipped)', () => {
	compareDraw('lines-thin-thick', (eng, hdc) => {
		const pen1 = eng.createPen(0, 1, 0x00ff_3311);
		eng.selectObject(hdc, pen1);
		eng.moveToEx(hdc, -10, 5);
		eng.lineTo(hdc, 140, 120);
		eng.moveToEx(hdc, 120, 10);
		eng.lineTo(hdc, 10, 110);

		const pen3 = eng.createPen(0, 3, 0x0011_aaee);
		eng.selectObject(hdc, pen3);
		eng.polyline(hdc, [
			{ x: 5, y: 15 },
			{ x: 60, y: 20 },
			{ x: 110, y: 80 },
			{ x: 25, y: 120 },
			{ x: 5, y: 15 },
		]);
	});
});

test('GDI primitives byte-for-byte parity: ellipse and roundRect', () => {
	compareDraw('ellipse-matrix', (eng, hdc) => {
		const br = eng.createSolidBrush(0x0044_88cc);
		const pen = eng.createPen(0, 1, 0x00ff_ee22);
		eng.selectObject(hdc, br);
		eng.selectObject(hdc, pen);
		eng.ellipse(hdc, 10, 10, 90, 75);
		eng.ellipse(hdc, -15, 50, 45, 140);
		eng.ellipse(hdc, 80, 80, 127, 127);
	});

	compareDraw('roundRect-matrix', (eng, hdc) => {
		const br = eng.createSolidBrush(0x0033_9955);
		const pen = eng.createPen(0, 1, 0x00ee_2244);
		eng.selectObject(hdc, br);
		eng.selectObject(hdc, pen);
		eng.roundRect(hdc, 8, 8, 100, 64, 18, 14);
		eng.roundRect(hdc, -10, 70, 60, 135, 24, 24);
		eng.roundRect(hdc, 70, 70, 120, 118, 0, 0);
	});
});

test('GDI primitives byte-for-byte parity: polygon scanline fill (solid, hatched, star, pie/chord)', () => {
	const star = [
		{ x: 64, y: 6 },
		{ x: 78, y: 46 },
		{ x: 120, y: 46 },
		{ x: 86, y: 72 },
		{ x: 98, y: 114 },
		{ x: 64, y: 88 },
		{ x: 30, y: 114 },
		{ x: 42, y: 72 },
		{ x: 8, y: 46 },
		{ x: 50, y: 46 },
	];

	compareDraw('polygon-solid-star', (eng, hdc) => {
		const br = eng.createSolidBrush(0x0022_77dd);
		const pen = eng.createPen(0, 1, 0x00ff_ffff);
		eng.selectObject(hdc, br);
		eng.selectObject(hdc, pen);
		eng.polygon(hdc, star);
	});

	compareDraw('polygon-hatched-star', (eng, hdc) => {
		const dc = eng.dcs.get(hdc >>> 0);
		dc.bkMode = gdi.OPAQUE;
		dc.bkColor = 0x0010_2030;
		const br = eng.createHatchBrush(gdi.HS_DIAGCROSS, 0x00ff_cc00);
		const pen = eng.createPen(0, 1, 0x00aa_00ff);
		eng.selectObject(hdc, br);
		eng.selectObject(hdc, pen);
		eng.polygon(hdc, star);
	});

	compareDraw('pie-and-chord', (eng, hdc) => {
		const br = eng.createSolidBrush(0x0066_bb44);
		const pen = eng.createPen(0, 1, 0x0011_1111);
		eng.selectObject(hdc, br);
		eng.selectObject(hdc, pen);
		eng.pie(hdc, 6, 6, 70, 70, 70, 38, 38, 6);
		eng.chord(hdc, 54, 54, 122, 122, 122, 88, 54, 88);
	});
});

test('GDI primitives microbenchmark: WASM vs TS', () => {
	const w = 512;
	const h = 256;
	const engTs = new gdi.GdiEngine();
	const engWasm = new gdi.GdiEngine();
	const sTs = makeSurfaceDc(engTs, w, h);
	const sWasm = makeSurfaceDc(engWasm, w, h);

	const hatchTs = engTs.createHatchBrush(gdi.HS_DIAGCROSS, 0x00ff_8800);
	const hatchWasm = engWasm.createHatchBrush(gdi.HS_DIAGCROSS, 0x00ff_8800);
	const solidTs = engTs.createSolidBrush(0x0033_66cc);
	const solidWasm = engWasm.createSolidBrush(0x0033_66cc);
	const penTs = engTs.createPen(0, 1, 0x00ff_ffff);
	const penWasm = engWasm.createPen(0, 1, 0x00ff_ffff);

	engTs.selectObject(sTs.hdc, solidTs);
	engTs.selectObject(sTs.hdc, penTs);
	engWasm.selectObject(sWasm.hdc, solidWasm);
	engWasm.selectObject(sWasm.hdc, penWasm);

	const bench = (name, iters, fnTs, fnWasm) => {
		gdiWasm.setGdiWasmEnabled(false);
		for (let i = 0; i < 5; i++) fnTs();
		const t0 = performance.now();
		for (let i = 0; i < iters; i++) fnTs();
		const tsMs = performance.now() - t0;

		gdiWasm.setGdiWasmEnabled(true);
		for (let i = 0; i < 5; i++) fnWasm();
		const t1 = performance.now();
		for (let i = 0; i < iters; i++) fnWasm();
		const wasmMs = performance.now() - t1;

		console.log(
			`[vibe-gdi.wasm bench] ${name} (${iters}x): TS=${tsMs.toFixed(2)}ms WASM=${wasmMs.toFixed(2)}ms speedup=${(tsMs / wasmMs).toFixed(2)}x`,
		);
	};

	bench(
		'ellipse 480x220',
		40,
		() => engTs.ellipse(sTs.hdc, 16, 16, 496, 236),
		() => engWasm.ellipse(sWasm.hdc, 16, 16, 496, 236),
	);
	bench(
		'roundRect 480x220',
		40,
		() => engTs.roundRect(sTs.hdc, 16, 16, 496, 236, 48, 48),
		() => engWasm.roundRect(sWasm.hdc, 16, 16, 496, 236, 48, 48),
	);
	bench(
		'hatchFillRect 480x220',
		60,
		() => engTs.fillRect(sTs.hdc, 16, 16, 496, 236, hatchTs),
		() => engWasm.fillRect(sWasm.hdc, 16, 16, 496, 236, hatchWasm),
	);

	const poly = [
		{ x: 256, y: 10 },
		{ x: 490, y: 90 },
		{ x: 410, y: 240 },
		{ x: 256, y: 160 },
		{ x: 102, y: 240 },
		{ x: 22, y: 90 },
	];
	bench(
		'polygon 6-vtx 470x230',
		60,
		() => engTs.polygon(sTs.hdc, poly),
		() => engWasm.polygon(sWasm.hdc, poly),
	);

	assert.deepEqual(sWasm.surf.rgba, sTs.surf.rgba);
});
