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
