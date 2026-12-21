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

const gfx = await import('./winGraphics.ts');
const gfxWasm = await import('./winGraphicsWasm.ts');

const wasmPath = fileURLToPath(new URL('../../../public/vibedos-wasm/vibe-gfx.wasm', import.meta.url));
const wasmBytes = readFileSync(wasmPath);

function f32BitsArray(arr) {
	return new Uint32Array(arr.buffer, arr.byteOffset, arr.length);
}

function makeTarget(width, height, overrides = {}) {
	return {
		width,
		height,
		rgba: new Uint8Array(width * height * 4),
		depth: new Float32Array(width * height).fill(1.0),
		viewportX: 0,
		viewportY: 0,
		viewportW: width,
		viewportH: height,
		scissorEnabled: false,
		scissorX: 0,
		scissorY: 0,
		scissorW: width,
		scissorH: height,
		depthTest: false,
		depthMask: true,
		depthFunc: gfx.GL_LESS,
		blendEnabled: false,
		blendSrc: gfx.GL_SRC_ALPHA,
		blendDst: gfx.GL_ONE_MINUS_SRC_ALPHA,
		cullEnabled: false,
		cullMode: gfx.GL_BACK,
		frontFace: gfx.GL_CCW,
		texture: null,
		...overrides,
	};
}

function cloneTarget(t) {
	return {
		...t,
		rgba: new Uint8Array(t.rgba),
		depth: new Float32Array(t.depth),
	};
}

function fillBgPattern(target) {
	for (let y = 0; y < target.height; y++) {
		for (let x = 0; x < target.width; x++) {
			const i = (y * target.width + x) * 4;
			target.rgba[i] = (x * 17 + y * 31) & 0xff;
			target.rgba[i + 1] = (x * 53 + y * 13) & 0xff;
			target.rgba[i + 2] = (x * 29 + y * 71) & 0xff;
			target.rgba[i + 3] = ((x + y) * 19) & 0xff;
			target.depth[y * target.width + x] = 0.25 + 0.5 * ((x + y) / (target.width + target.height));
		}
	}
}

function makeTexture(width, height, wrapS, wrapT) {
	const data = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const i = (y * width + x) * 4;
			data[i] = (x * 61 + y * 19 + 30) & 0xff;
			data[i + 1] = (x * 23 + y * 83 + 10) & 0xff;
			data[i + 2] = (x * 97 + y * 41 + 50) & 0xff;
			data[i + 3] = 200 + ((x + y) * 13) % 56;
		}
	}
	return { width, height, data, minFilter: gfx.GL_NEAREST, magFilter: gfx.GL_NEAREST, wrapS, wrapT };
}

function compareMat4(label, tsFn, wasmFn) {
	gfxWasm.setWinGraphicsWasmEnabled(false);
	const ts = tsFn();
	gfxWasm.setWinGraphicsWasmEnabled(true);
	const wasm = wasmFn();
	gfxWasm.setWinGraphicsWasmEnabled(false);
	assert.ok(wasm !== null, `${label}: wasm returned null`);
	assert.deepEqual(f32BitsArray(wasm), f32BitsArray(ts), `${label}: mat4 bit mismatch`);
}

function compareTriangle(label, setup, v0, v1, v2) {
	const tTs = setup();
	const tWasm = cloneTarget(tTs);

	gfxWasm.setWinGraphicsWasmEnabled(false);
	gfx.rasterizeTriangleScreen(tTs, v0, v1, v2);

	gfxWasm.setWinGraphicsWasmEnabled(true);
	gfx.rasterizeTriangleScreen(tWasm, v0, v1, v2);
	gfxWasm.setWinGraphicsWasmEnabled(false);

	assert.deepEqual(tWasm.rgba, tTs.rgba, `${label}: rgba mismatch`);
	assert.deepEqual(f32BitsArray(tWasm.depth), f32BitsArray(tTs.depth), `${label}: depth bit mismatch`);
}

function compareLine(label, setup, v0, v1) {
	const tTs = setup();
	const tWasm = cloneTarget(tTs);

	gfxWasm.setWinGraphicsWasmEnabled(false);
	gfx.rasterizeLineScreen(tTs, v0, v1);

	gfxWasm.setWinGraphicsWasmEnabled(true);
	gfx.rasterizeLineScreen(tWasm, v0, v1);
	gfxWasm.setWinGraphicsWasmEnabled(false);

	assert.deepEqual(tWasm.rgba, tTs.rgba, `${label}: rgba mismatch`);
	assert.deepEqual(f32BitsArray(tWasm.depth), f32BitsArray(tTs.depth), `${label}: depth bit mismatch`);
}

function compareD2d(label, setup, runFn) {
	const rtTs = setup();
	const rtWasm = { ...rtTs, rgba: new Uint8Array(rtTs.rgba) };

	gfxWasm.setWinGraphicsWasmEnabled(false);
	runFn(rtTs);

	gfxWasm.setWinGraphicsWasmEnabled(true);
	runFn(rtWasm);
	gfxWasm.setWinGraphicsWasmEnabled(false);

	assert.deepEqual(rtWasm.rgba, rtTs.rgba, `${label}: rgba mismatch`);
}

function sv(sx, sy, z, invW, r, g, b, a = 1, u = 0, v = 0) {
	return { sx, sy, z, invW, r, g, b, a, u, v };
}

test('vibe-gfx.wasm instantiates with zero imports and flag defaults to true (opt-out supported)', async () => {
	assert.equal(gfxWasm.isWinGraphicsWasmEnabled(), true);
	const t0 = performance.now();
	const mod = await WebAssembly.compile(wasmBytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);
	await gfxWasm.initWinGraphicsWasmFromBytes(wasmBytes);
	const loadMs = performance.now() - t0;
	assert.equal(gfxWasm.isWinGraphicsWasmReady(), true);
	// Default ON returns live exports
	assert.ok(gfxWasm.getWinGraphicsWasmExports() !== null);
	// Explicit opt-out via globalThis
	globalThis.__VIBE_GFX_WASM__ = false;
	assert.equal(gfxWasm.isWinGraphicsWasmEnabled(), false);
	assert.equal(gfxWasm.getWinGraphicsWasmExports(), null);
	// Explicit opt-in overrides setter false
	gfxWasm.setWinGraphicsWasmEnabled(false);
	globalThis.__VIBE_GFX_WASM__ = true;
	assert.equal(gfxWasm.isWinGraphicsWasmEnabled(), true);
	assert.ok(gfxWasm.getWinGraphicsWasmExports() !== null);
	delete globalThis.__VIBE_GFX_WASM__;
	assert.equal(gfxWasm.isWinGraphicsWasmEnabled(), false);
	gfxWasm.setWinGraphicsWasmEnabled(true);
	assert.equal(gfxWasm.isWinGraphicsWasmEnabled(), true);
	console.log(`# vibe-gfx.wasm size=${wasmBytes.byteLength}B loadMs=${loadMs.toFixed(2)}`);
});

// Cases 1-10: mat4 parity (bit-exact f32)
test('mat4Identity bit-exact parity', () => {
	compareMat4('identity', () => gfx.mat4Identity(), () => gfxWasm.wasmMat4Identity());
});

test('mat4Translate bit-exact parity', () => {
	compareMat4('translate', () => gfx.mat4Translate(12.5, -3.25, 99.75), () => gfxWasm.wasmMat4Translate(12.5, -3.25, 99.75));
});

test('mat4Scale bit-exact parity', () => {
	compareMat4('scale', () => gfx.mat4Scale(2.5, -0.5, 4.125), () => gfxWasm.wasmMat4Scale(2.5, -0.5, 4.125));
});

test('mat4Ortho standard and degenerate zero-span parity', () => {
	compareMat4('ortho', () => gfx.mat4Ortho(-10, 10, -5, 15, 0.1, 100), () => gfxWasm.wasmMat4Ortho(-10, 10, -5, 15, 0.1, 100));
	compareMat4('ortho-zero', () => gfx.mat4Ortho(5, 5, 2, 2, 1, 1), () => gfxWasm.wasmMat4Ortho(5, 5, 2, 2, 1, 1));
});

test('mat4Frustum bit-exact parity', () => {
	compareMat4('frustum', () => gfx.mat4Frustum(-1.6, 1.6, -1.0, 1.0, 0.5, 50.0), () => gfxWasm.wasmMat4Frustum(-1.6, 1.6, -1.0, 1.0, 0.5, 50.0));
});

test('mat4Rotate arbitrary axis and zero axis parity', () => {
	compareMat4('rotate-arb', () => gfx.mat4Rotate(37.5, 1, 2, -3), () => gfxWasm.wasmMat4Rotate(37.5, 1, 2, -3));
	compareMat4('rotate-zero', () => gfx.mat4Rotate(45, 0, 0, 0), () => gfxWasm.wasmMat4Rotate(45, 0, 0, 0));
});

test('mat4Rotate 90 degrees around Y parity', () => {
	compareMat4('rotate-y90', () => gfx.mat4Rotate(90, 0, 1, 0), () => gfxWasm.wasmMat4Rotate(90, 0, 1, 0));
});

test('mat4LookAt bit-exact parity', () => {
	compareMat4(
		'lookAt',
		() => gfx.mat4LookAt(3, 4, 5, 0, 0, 0, 0, 1, 0),
		() => gfxWasm.wasmMat4LookAt(3, 4, 5, 0, 0, 0, 0, 1, 0),
	);
});

test('mat4Multiply chained MVP parity', () => {
	const proj = gfx.mat4Frustum(-1, 1, -1, 1, 1, 100);
	const view = gfx.mat4LookAt(2, 3, 6, 0, 0, 0, 0, 1, 0);
	const model = gfx.mat4Translate(1, -2, 0.5);
	compareMat4('mul-pv', () => gfx.mat4Multiply(proj, view), () => gfxWasm.wasmMat4Multiply(proj, view));
	const pv = gfx.mat4Multiply(proj, view);
	compareMat4('mul-pvm', () => gfx.mat4Multiply(pv, model), () => gfxWasm.wasmMat4Multiply(pv, model));
});

test('mat4TransformVec4 parity', () => {
	const m = gfx.mat4Multiply(gfx.mat4Translate(5, -2, 3), gfx.mat4Rotate(33, 0, 0, 1));
	gfxWasm.setWinGraphicsWasmEnabled(false);
	const ts = gfx.mat4TransformVec4(m, 1.25, -2.5, 3.75, 1.0);
	gfxWasm.setWinGraphicsWasmEnabled(true);
	const wasm = gfxWasm.wasmMat4TransformVec4(m, 1.25, -2.5, 3.75, 1.0);
	gfxWasm.setWinGraphicsWasmEnabled(false);
	assert.deepEqual(wasm, ts);
});

// Cases 11-22: rasterizeTriangleScreen byte-for-byte parity
test('triangle: basic interpolated RGB CCW', () => {
	compareTriangle(
		'tri-basic',
		() => makeTarget(24, 24),
		sv(2, 2, 0.5, 1, 1, 0, 0),
		sv(20, 4, 0.5, 1, 0, 1, 0),
		sv(10, 21, 0.5, 1, 0, 0, 1),
	);
});

test('triangle: perspective-correct interpolation with varying invW', () => {
	compareTriangle(
		'tri-persp',
		() => makeTarget(24, 24),
		sv(1, 3, 0.2, 0.5, 1, 0.2, 0.1, 1, 0, 0),
		sv(22, 1, 0.8, 0.125, 0.1, 1, 0.3, 1, 1, 0),
		sv(12, 22, 0.4, 0.25, 0.2, 0.3, 1, 1, 0.5, 1),
	);
});

test('triangle: clockwise winding flipped cleanly', () => {
	compareTriangle(
		'tri-cw',
		() => makeTarget(20, 20),
		sv(2, 2, 0.3, 1, 1, 1, 0),
		sv(10, 18, 0.6, 1, 0, 1, 1),
		sv(18, 3, 0.4, 1, 1, 0, 1),
	);
});

test('triangle: degenerate collinear triangle writes nothing', () => {
	compareTriangle(
		'tri-degen',
		() => {
			const t = makeTarget(16, 16);
			fillBgPattern(t);
			return t;
		},
		sv(2, 2, 0.5, 1, 1, 0, 0),
		sv(8, 8, 0.5, 1, 0, 1, 0),
		sv(14, 14, 0.5, 1, 0, 0, 1),
	);
});

test('triangle: backface culling GL_BACK with GL_CCW', () => {
	compareTriangle(
		'tri-cull-back',
		() => makeTarget(16, 16, { cullEnabled: true, cullMode: gfx.GL_BACK, frontFace: gfx.GL_CCW }),
		sv(2, 2, 0.5, 1, 1, 0, 0),
		sv(14, 2, 0.5, 1, 0, 1, 0),
		sv(8, 14, 0.5, 1, 0, 0, 1),
	);
});

test('triangle: frontface culling GL_FRONT with GL_CCW', () => {
	compareTriangle(
		'tri-cull-front',
		() => makeTarget(16, 16, { cullEnabled: true, cullMode: gfx.GL_FRONT, frontFace: gfx.GL_CCW }),
		sv(2, 2, 0.5, 1, 1, 0, 0),
		sv(8, 14, 0.5, 1, 0, 1, 0),
		sv(14, 2, 0.5, 1, 0, 0, 1),
	);
});

test('triangle: scissor test clipping (OpenGL bottom-left origin)', () => {
	compareTriangle(
		'tri-scissor',
		() => makeTarget(20, 20, { scissorEnabled: true, scissorX: 4, scissorY: 3, scissorW: 10, scissorH: 8 }),
		sv(0, 0, 0.5, 1, 1, 0.2, 0.2),
		sv(19, 2, 0.5, 1, 0.2, 1, 0.2),
		sv(10, 19, 0.5, 1, 0.2, 0.2, 1),
	);
});

test('triangle: depth test GL_LESS with depthMask true', () => {
	compareTriangle(
		'tri-depth-less',
		() => {
			const t = makeTarget(20, 20, { depthTest: true, depthMask: true, depthFunc: gfx.GL_LESS });
			fillBgPattern(t);
			return t;
		},
		sv(1, 1, 0.1, 1, 1, 0, 0),
		sv(19, 1, 0.9, 1, 0, 1, 0),
		sv(10, 19, 0.4, 1, 0, 0, 1),
	);
});

test('triangle: depth test GL_GREATER with depthMask false', () => {
	compareTriangle(
		'tri-depth-greater-nomask',
		() => {
			const t = makeTarget(20, 20, { depthTest: true, depthMask: false, depthFunc: gfx.GL_GREATER });
			fillBgPattern(t);
			return t;
		},
		sv(1, 1, 0.1, 1, 1, 0, 0),
		sv(19, 1, 0.9, 1, 0, 1, 0),
		sv(10, 19, 0.4, 1, 0, 0, 1),
	);
});

test('triangle: alpha blending GL_SRC_ALPHA / GL_ONE_MINUS_SRC_ALPHA', () => {
	compareTriangle(
		'tri-blend-alpha',
		() => {
			const t = makeTarget(20, 20, {
				blendEnabled: true,
				blendSrc: gfx.GL_SRC_ALPHA,
				blendDst: gfx.GL_ONE_MINUS_SRC_ALPHA,
			});
			fillBgPattern(t);
			return t;
		},
		sv(1, 1, 0.5, 1, 1, 0.2, 0.1, 0.25),
		sv(19, 2, 0.5, 1, 0.1, 1, 0.3, 0.75),
		sv(10, 18, 0.5, 1, 0.2, 0.3, 1, 0.5),
	);
});

test('triangle: additive blending GL_ONE / GL_ONE', () => {
	compareTriangle(
		'tri-blend-add',
		() => {
			const t = makeTarget(16, 16, { blendEnabled: true, blendSrc: gfx.GL_ONE, blendDst: gfx.GL_ONE });
			fillBgPattern(t);
			return t;
		},
		sv(1, 1, 0.5, 1, 0.6, 0.3, 0.1, 0.5),
		sv(15, 1, 0.5, 1, 0.2, 0.7, 0.4, 0.5),
		sv(8, 15, 0.5, 1, 0.3, 0.2, 0.8, 0.5),
	);
});

test('triangle: textured with GL_REPEAT and GL_CLAMP_TO_EDGE', () => {
	compareTriangle(
		'tri-tex-repeat',
		() => makeTarget(24, 24, { texture: makeTexture(4, 4, gfx.GL_REPEAT, gfx.GL_CLAMP_TO_EDGE) }),
		sv(1, 1, 0.3, 1, 1, 1, 1, 1, -0.5, -0.2),
		sv(22, 3, 0.6, 0.5, 0.8, 0.9, 1, 1, 1.8, 0.4),
		sv(12, 22, 0.5, 0.75, 1, 0.8, 0.7, 1, 0.7, 1.6),
	);
});

test('triangle: clipped outside viewport bounds', () => {
	compareTriangle(
		'tri-oob',
		() => makeTarget(16, 16),
		sv(-10, -5, 0.5, 1, 1, 0, 0),
		sv(25, 2, 0.5, 1, 0, 1, 0),
		sv(8, 25, 0.5, 1, 0, 0, 1),
	);
});

// Cases 23-26: rasterizeLineScreen parity
test('line: horizontal and vertical lines', () => {
	compareLine('line-h', () => makeTarget(16, 16), sv(1, 5, 0.2, 1, 1, 0, 0), sv(14, 5, 0.8, 1, 0, 1, 0));
	compareLine('line-v', () => makeTarget(16, 16), sv(7, 1, 0.3, 1, 0, 0, 1), sv(7, 14, 0.7, 1, 1, 1, 0));
});

test('line: diagonal with depth test and alpha blend', () => {
	compareLine(
		'line-diag-depth-blend',
		() => {
			const t = makeTarget(20, 20, {
				depthTest: true,
				depthMask: true,
				depthFunc: gfx.GL_LEQUAL,
				blendEnabled: true,
				blendSrc: gfx.GL_SRC_ALPHA,
				blendDst: gfx.GL_ONE_MINUS_SRC_ALPHA,
			});
			fillBgPattern(t);
			return t;
		},
		sv(0.6, 1.4, 0.1, 1, 1, 0.3, 0.2, 0.8),
		sv(18.7, 17.3, 0.9, 1, 0.1, 0.8, 1, 0.4),
	);
});

test('line: negative coordinates exercise Math.round parity', () => {
	compareLine('line-neg-round', () => makeTarget(12, 12), sv(-0.5, -0.5, 0.5, 1, 1, 0.5, 0), sv(10.5, 6.5, 0.5, 1, 0, 0.5, 1));
});

// Cases 27-32: D2D blend, fillRect, drawLine parity
test('d2dBlendPixel: opaque, translucent, zero alpha, and out-of-bounds', () => {
	compareD2d(
		'd2d-blend-cases',
		() => {
			const t = makeTarget(8, 8);
			fillBgPattern(t);
			return t;
		},
		(rt) => {
			gfx.d2dBlendPixel(rt.rgba, rt.width, rt.height, 1, 1, 0.9, 0.1, 0.2, 1.0);
			gfx.d2dBlendPixel(rt.rgba, rt.width, rt.height, 2, 3, 0.2, 0.8, 0.4, 0.35);
			gfx.d2dBlendPixel(rt.rgba, rt.width, rt.height, 3, 3, 1.0, 1.0, 1.0, 0.0);
			gfx.d2dBlendPixel(rt.rgba, rt.width, rt.height, -1, 2, 1.0, 0.0, 0.0, 1.0);
			gfx.d2dBlendPixel(rt.rgba, rt.width, rt.height, 8, 8, 0.0, 1.0, 0.0, 1.0);
			gfx.d2dBlendPixel(rt.rgba, rt.width, rt.height, 4, 4, 1.5, -0.2, 0.5, 0.6);
		},
	);
});

test('d2dFillRect: reversed and fractional coordinates with alpha', () => {
	compareD2d(
		'd2d-fill-rect',
		() => {
			const t = makeTarget(16, 16);
			fillBgPattern(t);
			return t;
		},
		(rt) => {
			gfx.d2dFillRect(rt, 12.7, 10.2, 2.3, -1.5, { r: 0.8, g: 0.3, b: 0.6, a: 0.7, opacity: 0.5 });
		},
	);
});

test('d2dFillRect: opaque solid fill clipped to bounds', () => {
	compareD2d(
		'd2d-fill-rect-opaque',
		() => makeTarget(12, 12),
		(rt) => {
			gfx.d2dFillRect(rt, -3, 2, 15, 9, { r: 0.25, g: 0.5, b: 0.75, a: 1, opacity: 1 });
		},
	);
});

test('d2dDrawLine: 1px Bresenham diagonal', () => {
	compareD2d(
		'd2d-line-1px',
		() => {
			const t = makeTarget(16, 16);
			fillBgPattern(t);
			return t;
		},
		(rt) => {
			gfx.d2dDrawLine(rt, 1.2, 14.8, 13.7, 2.1, { r: 1, g: 0.6, b: 0.1, a: 0.9, opacity: 0.7 }, 1);
		},
	);
});

test('d2dDrawLine: wide strokeWidth=5 translucent', () => {
	compareD2d(
		'd2d-line-wide',
		() => {
			const t = makeTarget(20, 20);
			fillBgPattern(t);
			return t;
		},
		(rt) => {
			gfx.d2dDrawLine(rt, 3, 3, 16, 14, { r: 0.1, g: 0.4, b: 0.95, a: 0.5, opacity: 0.8 }, 5);
		},
	);
});

// ---------------------------------------------------------------------------
// BMP decoder helpers and byte-for-byte parity tests (WASM vs TS)
// ---------------------------------------------------------------------------
function buildBmp({
	width,
	height,
	bpp,
	compression = 0,
	palette = [],
	masks = null,
	pixels = new Uint8Array(0),
	dibSize = null,
	pixelOffsetOverride = null,
}) {
	const actualDibSize = dibSize ?? (masks && masks.length === 4 ? 56 : 40);
	const extraMasksLen = masks && actualDibSize === 40 ? masks.length * 4 : 0;
	const palEntrySize = actualDibSize === 12 ? 3 : 4;
	const palLen = palette.length * palEntrySize;
	const defaultOffset = 14 + actualDibSize + extraMasksLen + palLen;
	const pixelOffset = pixelOffsetOverride ?? defaultOffset;
	const fileSize = defaultOffset + pixels.length;
	const out = new Uint8Array(fileSize);
	const view = new DataView(out.buffer);
	out[0] = 0x42;
	out[1] = 0x4d;
	view.setUint32(2, fileSize, true);
	view.setUint32(10, pixelOffset, true);
	view.setUint32(14, actualDibSize, true);
	if (actualDibSize === 12) {
		view.setUint16(18, width, true);
		view.setUint16(20, height, true);
		view.setUint16(22, 1, true);
		view.setUint16(24, bpp, true);
	} else if (actualDibSize >= 40) {
		view.setInt32(18, width, true);
		view.setInt32(22, height, true);
		view.setUint16(26, 1, true);
		view.setUint16(28, bpp, true);
		view.setUint32(30, compression, true);
		view.setUint32(46, palette.length, true);
		if (masks) {
			for (let i = 0; i < masks.length; i++) {
				view.setUint32(54 + i * 4, masks[i] >>> 0, true);
			}
		}
	}
	const palStart = 14 + actualDibSize + extraMasksLen;
	for (let i = 0; i < palette.length; i++) {
		const [b, g, r, a = 0] = palette[i];
		const off = palStart + i * palEntrySize;
		out[off] = b;
		out[off + 1] = g;
		out[off + 2] = r;
		if (palEntrySize === 4) out[off + 3] = a;
	}
	if (pixelOffset <= out.length && pixels.length > 0) {
		const copyLen = Math.min(pixels.length, out.length - pixelOffset);
		out.set(pixels.subarray(0, copyLen), pixelOffset);
	}
	return out;
}

function makePalette(count) {
	const pal = [];
	for (let i = 0; i < count; i++) {
		pal.push([(i * 37 + 13) & 0xff, (i * 73 + 51) & 0xff, (i * 19 + 97) & 0xff, 0]);
	}
	return pal;
}

function compareBmp(label, bmpBytes, expectNull = false) {
	gfxWasm.setWinGraphicsWasmEnabled(false);
	const ts = gfx.decodeBmpToRgba(bmpBytes);
	gfxWasm.setWinGraphicsWasmEnabled(true);
	const wasm = gfx.decodeBmpToRgba(bmpBytes);
	gfxWasm.setWinGraphicsWasmEnabled(false);

	if (expectNull) {
		assert.equal(ts, null, `${label}: expected TS null`);
		assert.equal(wasm, null, `${label}: expected WASM null`);
		return null;
	}
	assert.ok(ts !== null, `${label}: TS returned null`);
	assert.ok(wasm !== null, `${label}: WASM returned null`);
	assert.equal(wasm.width, ts.width, `${label}: width mismatch`);
	assert.equal(wasm.height, ts.height, `${label}: height mismatch`);
	assert.deepEqual(wasm.rgba, ts.rgba, `${label}: rgba byte mismatch`);
	return wasm;
}

test('bmp: 1bpp BI_RGB bottom-up and top-down parity (odd width)', () => {
	const w = 13;
	const h = 5;
	const stride = (((w * 1 + 31) >>> 5) << 2);
	const pixels = new Uint8Array(stride * h);
	for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 53 + 17) & 0xff;
	const pal = [
		[10, 20, 30, 0],
		[220, 230, 240, 0],
	];
	const bu = compareBmp('bmp-1bpp-bu', buildBmp({ width: w, height: h, bpp: 1, palette: pal, pixels }));
	const td = compareBmp('bmp-1bpp-td', buildBmp({ width: w, height: -h, bpp: 1, palette: pal, pixels }));
	// Top row of bottom-up should equal bottom row of top-down
	assert.deepEqual(bu.rgba.subarray(0, w * 4), td.rgba.subarray((h - 1) * w * 4, h * w * 4));
});

test('bmp: 4bpp BI_RGB bottom-up and top-down parity (odd width)', () => {
	const w = 11;
	const h = 6;
	const stride = (((w * 4 + 31) >>> 5) << 2);
	const pixels = new Uint8Array(stride * h);
	for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 41 + 9) & 0xff;
	const pal = makePalette(16);
	compareBmp('bmp-4bpp-bu', buildBmp({ width: w, height: h, bpp: 4, palette: pal, pixels }));
	compareBmp('bmp-4bpp-td', buildBmp({ width: w, height: -h, bpp: 4, palette: pal, pixels }));
});

test('bmp: 8bpp BI_RGB bottom-up and top-down parity (partial palette)', () => {
	const w = 15;
	const h = 7;
	const stride = (((w * 8 + 31) >>> 5) << 2);
	const pixels = new Uint8Array(stride * h);
	for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 29 + 3) & 0xff;
	const pal = makePalette(128);
	compareBmp('bmp-8bpp-bu', buildBmp({ width: w, height: h, bpp: 8, palette: pal, pixels }));
	compareBmp('bmp-8bpp-td', buildBmp({ width: w, height: -h, bpp: 8, palette: pal, pixels }));
});

test('bmp: 16bpp BI_RGB (X1R5G5B5) bottom-up and top-down parity', () => {
	const w = 9;
	const h = 5;
	const stride = (((w * 16 + 31) >>> 5) << 2);
	const pixels = new Uint8Array(stride * h);
	const dv = new DataView(pixels.buffer);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const r5 = (x * 3 + y) & 0x1f;
			const g5 = (x + y * 5) & 0x1f;
			const b5 = (x * 7 + y * 2) & 0x1f;
			dv.setUint16(y * stride + x * 2, (r5 << 10) | (g5 << 5) | b5, true);
		}
	}
	compareBmp('bmp-16bpp-rgb-bu', buildBmp({ width: w, height: h, bpp: 16, pixels }));
	compareBmp('bmp-16bpp-rgb-td', buildBmp({ width: w, height: -h, bpp: 16, pixels }));
});

test('bmp: 16bpp BI_BITFIELDS (RGB565 and BI_ALPHABITFIELDS RGBA4444) parity', () => {
	const w = 10;
	const h = 4;
	const stride = (((w * 16 + 31) >>> 5) << 2);
	const pixels = new Uint8Array(stride * h);
	for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 67 + 11) & 0xff;
	compareBmp(
		'bmp-16bpp-565',
		buildBmp({ width: w, height: h, bpp: 16, compression: 3, masks: [0xf800, 0x07e0, 0x001f], pixels }),
	);
	compareBmp(
		'bmp-16bpp-4444',
		buildBmp({
			width: w,
			height: -h,
			bpp: 16,
			compression: 6,
			masks: [0x0f00, 0x00f0, 0x000f, 0xf000],
			pixels,
		}),
	);
});

test('bmp: 24bpp BI_RGB bottom-up and top-down parity (padded stride)', () => {
	const w = 13;
	const h = 7;
	const stride = (w * 3 + 3) & ~3;
	const pixels = new Uint8Array(stride * h);
	for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 31 + 7) & 0xff;
	compareBmp('bmp-24bpp-bu', buildBmp({ width: w, height: h, bpp: 24, pixels }));
	compareBmp('bmp-24bpp-td', buildBmp({ width: w, height: -h, bpp: 24, pixels }));
});

test('bmp: 32bpp BI_RGB and BI_BITFIELDS (RGBA8888 and 10-10-10-2) parity', () => {
	const w = 8;
	const h = 6;
	const pixels = new Uint8Array(w * h * 4);
	for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 83 + 19) & 0xff;
	compareBmp('bmp-32bpp-rgb-bu', buildBmp({ width: w, height: h, bpp: 32, pixels }));
	compareBmp('bmp-32bpp-rgb-td', buildBmp({ width: w, height: -h, bpp: 32, pixels }));
	compareBmp(
		'bmp-32bpp-bitfields-rgba',
		buildBmp({
			width: w,
			height: h,
			bpp: 32,
			compression: 3,
			masks: [0xff000000, 0x00ff0000, 0x0000ff00, 0x000000ff],
			pixels,
		}),
	);
	compareBmp(
		'bmp-32bpp-bitfields-1010102',
		buildBmp({
			width: w,
			height: -h,
			bpp: 32,
			compression: 3,
			masks: [0x3ff00000, 0x000ffc00, 0x000003ff, 0xc0000000],
			pixels,
		}),
	);
});

test('bmp: BI_RLE8 encoded, absolute (odd+even pad), delta, EOL, EOB parity', () => {
	const pal = makePalette(16);
	const rle8 = new Uint8Array([
		// row 0: encoded run of 3x idx 1, absolute run of 3 bytes (padded by 1 byte), EOL
		3, 1, 0, 3, 2, 3, 4, 0, 0, 0,
		// row 1: delta (+2, +1) -> jumps to (2, 2), absolute run of 4 bytes (no pad), encoded run past width
		0, 2, 2, 1, 0, 4, 5, 6, 7, 8, 5, 9, 0, 1,
	]);
	compareBmp('bmp-rle8-bu', buildBmp({ width: 8, height: 4, bpp: 8, compression: 1, palette: pal, pixels: rle8 }));
	compareBmp('bmp-rle8-td', buildBmp({ width: 8, height: -4, bpp: 8, compression: 1, palette: pal, pixels: rle8 }));
});

test('bmp: BI_RLE4 encoded, absolute (odd+even byte-count pad), delta, EOL, EOB parity', () => {
	const pal = makePalette(16);
	const rle4 = new Uint8Array([
		// row 0: encoded alternating 5 pixels of (1, 2), absolute 3 pixels (2 bytes, even -> 0 pad), EOL
		5, 0x12, 0, 3, 0x34, 0x50, 0, 0,
		// row 1: absolute 5 pixels (3 bytes, odd -> 1 pad byte), delta (+1, +1)
		0, 5, 0x67, 0x89, 0xa0, 0x00, 0, 2, 1, 1,
		// row 2: encoded 6 pixels of (11, 12), EOB
		6, 0xbc, 0, 1,
	]);
	compareBmp('bmp-rle4-bu', buildBmp({ width: 10, height: 4, bpp: 4, compression: 2, palette: pal, pixels: rle4 }));
	compareBmp('bmp-rle4-td', buildBmp({ width: 10, height: -4, bpp: 4, compression: 2, palette: pal, pixels: rle4 }));
});

test('bmp: BITMAPCOREHEADER (12-byte header, 3-byte BGR palette) parity', () => {
	const pal = makePalette(16);
	const w = 6;
	const h = 3;
	const stride8 = (((w * 8 + 31) >>> 5) << 2);
	const pix8 = new Uint8Array(stride8 * h);
	for (let i = 0; i < pix8.length; i++) pix8[i] = i & 0x0f;
	compareBmp('bmp-core-8bpp', buildBmp({ width: w, height: h, bpp: 8, dibSize: 12, palette: pal, pixels: pix8 }));

	const stride24 = (w * 3 + 3) & ~3;
	const pix24 = new Uint8Array(stride24 * h);
	for (let i = 0; i < pix24.length; i++) pix24[i] = (i * 23 + 5) & 0xff;
	compareBmp('bmp-core-24bpp', buildBmp({ width: w, height: h, bpp: 24, dibSize: 12, pixels: pix24 }));
});

test('bmp: truncated pixel data parity', () => {
	const full = buildBmp({ width: 8, height: 8, bpp: 24, pixels: new Uint8Array(8 * 8 * 3).fill(0xab) });
	const truncated = full.subarray(0, 54 + 37);
	compareBmp('bmp-truncated-24bpp', truncated);
});

test('bmp: malformed inputs return null in both WASM and TS', () => {
	compareBmp('bmp-empty', new Uint8Array(0), true);
	compareBmp('bmp-short', new Uint8Array([0x42, 0x4d, 0, 0]), true);
	compareBmp('bmp-bad-magic', new Uint8Array(64).fill(0x89), true);
	compareBmp('bmp-bad-dib-size', buildBmp({ width: 4, height: 4, bpp: 24, dibSize: 20 }), true);
	compareBmp('bmp-zero-width', buildBmp({ width: 0, height: 4, bpp: 24 }), true);
	compareBmp('bmp-neg-width', buildBmp({ width: -4, height: 4, bpp: 24 }), true);
	compareBmp('bmp-zero-height', buildBmp({ width: 4, height: 0, bpp: 24 }), true);
	compareBmp('bmp-i32min-height', buildBmp({ width: 4, height: -2147483648, bpp: 24 }), true);
	compareBmp('bmp-bad-bpp', buildBmp({ width: 4, height: 4, bpp: 12 }), true);
	compareBmp('bmp-bad-compression', buildBmp({ width: 4, height: 4, bpp: 24, compression: 99 }), true);
	compareBmp('bmp-rle8-wrong-bpp', buildBmp({ width: 4, height: 4, bpp: 24, compression: 1 }), true);
	compareBmp('bmp-rle4-wrong-bpp', buildBmp({ width: 4, height: 4, bpp: 8, compression: 2 }), true);
	compareBmp('bmp-bitfields-wrong-bpp', buildBmp({ width: 4, height: 4, bpp: 24, compression: 3 }), true);
	compareBmp('bmp-offset-past-eof', buildBmp({ width: 4, height: 4, bpp: 24, pixelOffsetOverride: 99999 }), true);
});

test('bmp: WASM vs TS microbenchmark (512x512 24bpp, 32bpp, 8bpp, 16bpp RGB565, RLE8)', () => {
	const w = 512;
	const h = 512;
	const pal256 = makePalette(256);

	const pix24 = new Uint8Array(w * 3 * h);
	for (let i = 0; i < pix24.length; i++) pix24[i] = (i * 131 + 7) & 0xff;
	const bmp24 = buildBmp({ width: w, height: h, bpp: 24, pixels: pix24 });

	const pix32 = new Uint8Array(w * 4 * h);
	for (let i = 0; i < pix32.length; i++) pix32[i] = (i * 97 + 3) & 0xff;
	const bmp32 = buildBmp({ width: w, height: h, bpp: 32, pixels: pix32 });

	const pix8 = new Uint8Array(w * h);
	for (let i = 0; i < pix8.length; i++) pix8[i] = (i * 29 + 11) & 0xff;
	const bmp8 = buildBmp({ width: w, height: h, bpp: 8, palette: pal256, pixels: pix8 });

	const pix16 = new Uint8Array(w * 2 * h);
	for (let i = 0; i < pix16.length; i++) pix16[i] = (i * 53 + 17) & 0xff;
	const bmp565 = buildBmp({
		width: w,
		height: h,
		bpp: 16,
		compression: 3,
		masks: [0xf800, 0x07e0, 0x001f],
		pixels: pix16,
	});

	// 512x512 RLE8: 64 runs of 8 pixels per row
	const rle8Data = [];
	for (let y = 0; y < h; y++) {
		for (let r = 0; r < 64; r++) {
			rle8Data.push(8, (y + r * 3) & 0xff);
		}
		rle8Data.push(0, 0);
	}
	rle8Data.push(0, 1);
	const bmpRle8 = buildBmp({
		width: w,
		height: h,
		bpp: 8,
		compression: 1,
		palette: pal256,
		pixels: new Uint8Array(rle8Data),
	});

	const cases = [
		{ name: '512x512-24bpp', bytes: bmp24, iters: 40 },
		{ name: '512x512-32bpp', bytes: bmp32, iters: 40 },
		{ name: '512x512-8bpp', bytes: bmp8, iters: 40 },
		{ name: '512x512-16bpp-565', bytes: bmp565, iters: 40 },
		{ name: '512x512-RLE8', bytes: bmpRle8, iters: 40 },
	];

	for (const c of cases) {
		// Verify parity first
		const res = compareBmp(`bench-${c.name}`, c.bytes);
		assert.equal(res.width, w);
		assert.equal(res.height, h);

		// Warmup
		gfxWasm.setWinGraphicsWasmEnabled(false);
		for (let i = 0; i < 5; i++) gfx.decodeBmpToRgba(c.bytes);
		gfxWasm.setWinGraphicsWasmEnabled(true);
		for (let i = 0; i < 5; i++) gfx.decodeBmpToRgba(c.bytes);

		// Measure TS
		gfxWasm.setWinGraphicsWasmEnabled(false);
		const t0 = performance.now();
		for (let i = 0; i < c.iters; i++) gfx.decodeBmpToRgba(c.bytes);
		const tsMs = (performance.now() - t0) / c.iters;

		// Measure WASM
		gfxWasm.setWinGraphicsWasmEnabled(true);
		const t1 = performance.now();
		for (let i = 0; i < c.iters; i++) gfx.decodeBmpToRgba(c.bytes);
		const wasmMs = (performance.now() - t1) / c.iters;

		const speedup = tsMs / wasmMs;
		console.log(
			`# bench ${c.name}: ts=${tsMs.toFixed(3)}ms wasm=${wasmMs.toFixed(3)}ms speedup=${speedup.toFixed(2)}x`,
		);
	}
	gfxWasm.setWinGraphicsWasmEnabled(true);
});
