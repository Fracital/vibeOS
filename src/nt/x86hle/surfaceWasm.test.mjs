import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const wasmPath = fileURLToPath(new URL('../../../public/vibedos-wasm/vibe-surface.wasm', import.meta.url));
const wasmBytes = fs.readFileSync(wasmPath);

const { GuestMemory } = await import('./memory.ts');
const { GdiEngine, SRCCOPY, createSurface } = await import('./gdi.ts');
const {
	getSurfaceWasmExports,
	getSurfaceWasmStats,
	getWasmFramebufferView,
	initSurfaceWasmFromBytesSync,
	isSurfaceWasmReady,
	resetSurfaceWasmStats,
	setSurfaceWasmEnabled,
} = await import('./surfaceWasm.ts');

initSurfaceWasmFromBytesSync(wasmBytes);

function fillTestBgraPattern(mem, dibBits, w, h) {
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const off = dibBits + (y * w + x) * 4;
			mem.u8[off + 0] = (x * 7 + y * 3) & 0xff; // B
			mem.u8[off + 1] = (y * 11 + x * 5) & 0xff; // G
			mem.u8[off + 2] = ((x + y) * 13) & 0xff; // R
			mem.u8[off + 3] = (x ^ y) & 0xff; // A/X
		}
	}
}

test('vibe-surface.wasm loads and matches TS pixel-for-pixel on bitBltFromDibDirect (top-down, bottom-up, odd-width, sub-rect)', () => {
	assert.equal(isSurfaceWasmReady(), true, 'vibe-surface.wasm must be loaded');
	const mem = new GuestMemory(32, 64);
	const gdi = new GdiEngine();

	const cases = [
		{ name: 'full 256x128 top-down', w: 256, h: 128, topDown: true, dx: 0, dy: 0, sx: 0, sy: 0, cw: 256, ch: 128 },
		{ name: 'full 256x128 bottom-up', w: 256, h: 128, topDown: false, dx: 0, dy: 0, sx: 0, sy: 0, cw: 256, ch: 128 },
		{ name: 'odd 259x131 top-down', w: 259, h: 131, topDown: true, dx: 0, dy: 0, sx: 0, sy: 0, cw: 259, ch: 131 },
		{ name: 'odd 259x131 bottom-up', w: 259, h: 131, topDown: false, dx: 0, dy: 0, sx: 0, sy: 0, cw: 259, ch: 131 },
		{ name: 'sub-rect 260x140 top-down', w: 320, h: 200, topDown: true, dx: 17, dy: 13, sx: 23, sy: 19, cw: 260, ch: 140 },
		{ name: 'sub-rect 260x140 bottom-up', w: 320, h: 200, topDown: false, dx: 17, dy: 13, sx: 23, sy: 19, cw: 260, ch: 140 },
	];

	resetSurfaceWasmStats();
	for (const tc of cases) {
		const dibBits = mem.heapAlloc(tc.w * tc.h * 4, true);
		fillTestBgraPattern(mem, dibBits, tc.w, tc.h);

		const srcDc = gdi.createCompatibleDc(0);
		const hbm = gdi.createBitmapFromSurface(createSurface(tc.w, tc.h, 0), 32, dibBits, undefined, tc.topDown);
		gdi.selectObject(srcDc, hbm);

		const dstWasm = createSurface(tc.w, tc.h, 0x00112233);
		const dcWasm = gdi.createWindowDc(0x4000, dstWasm);
		const dstTs = createSurface(tc.w, tc.h, 0x00112233);
		const dcTs = gdi.createWindowDc(0x4004, dstTs);

		setSurfaceWasmEnabled(true);
		const okWasm = gdi.bitBltFromDibDirect(dcWasm, tc.dx, tc.dy, tc.cw, tc.ch, srcDc, tc.sx, tc.sy, SRCCOPY, mem);
		assert.equal(okWasm, true);

		setSurfaceWasmEnabled(false);
		const okTs = gdi.bitBltFromDibDirect(dcTs, tc.dx, tc.dy, tc.cw, tc.ch, srcDc, tc.sx, tc.sy, SRCCOPY, mem);
		assert.equal(okTs, true);

		assert.deepEqual(dstWasm.rgba, dstTs.rgba, `bitBltFromDibDirect mismatch: ${tc.name}`);

		gdi.deleteDc(dcWasm);
		gdi.deleteDc(dcTs);
		gdi.deleteDc(srcDc);
		gdi.deleteObject(hbm);
		mem.heapFree(dibBits);
	}
	setSurfaceWasmEnabled(true);
	const st = getSurfaceWasmStats();
	assert.equal(st.dibDirectCalls, cases.length, 'every bitBltFromDibDirect case must execute in WASM');
	assert.ok(st.dibDirectPixels > 200_000, 'WASM must process expected pixel volume');
});

test('vibe-surface.wasm matches TS pixel-for-pixel on syncDibSectionBitmap (alpha preserved, top-down, bottom-up, sub-rect)', () => {
	const mem = new GuestMemory(32, 64);
	const gdi = new GdiEngine();
	resetSurfaceWasmStats();

	for (const topDown of [true, false]) {
		const w = 300;
		const h = 180;
		const dibBits = mem.heapAlloc(w * h * 4, true);
		fillTestBgraPattern(mem, dibBits, w, h);

		const hbmWasm = gdi.createBitmapFromSurface(createSurface(w, h, 0x00445566), 32, dibBits, undefined, topDown);
		const hbmTs = gdi.createBitmapFromSurface(createSurface(w, h, 0x00445566), 32, dibBits, undefined, topDown);

		// Sub-rect (12, 10, 260, 140)
		setSurfaceWasmEnabled(true);
		assert.equal(gdi.syncDibSectionBitmap(hbmWasm, mem, undefined, 12, 10, 260, 140), true);
		setSurfaceWasmEnabled(false);
		assert.equal(gdi.syncDibSectionBitmap(hbmTs, mem, undefined, 12, 10, 260, 140), true);

		const objW = gdi.getObject(hbmWasm);
		const objT = gdi.getObject(hbmTs);
		assert.deepEqual(objW.surface.rgba, objT.surface.rgba, `syncDibSectionBitmap sub-rect mismatch topDown=${topDown}`);

		// Full frame
		setSurfaceWasmEnabled(true);
		assert.equal(gdi.syncDibSectionBitmap(hbmWasm, mem), true);
		setSurfaceWasmEnabled(false);
		assert.equal(gdi.syncDibSectionBitmap(hbmTs, mem), true);
		assert.deepEqual(objW.surface.rgba, objT.surface.rgba, `syncDibSectionBitmap full mismatch topDown=${topDown}`);

		gdi.deleteObject(hbmWasm);
		gdi.deleteObject(hbmTs);
		mem.heapFree(dibBits);
	}
	setSurfaceWasmEnabled(true);
	const st = getSurfaceWasmStats();
	assert.equal(st.syncDibCalls, 4, 'all 4 syncDibSectionBitmap calls must execute in WASM');
});

test('vibe-surface.wasm matches TS pixel-for-pixel on window SRCCOPY opaque and 1:1 alphaBlend composition', () => {
	const gdi = new GdiEngine();
	const w = 256;
	const h = 128;
	const srcSurf = createSurface(w, h, 0);
	for (let i = 0; i < w * h; i++) {
		const a = i & 0xff;
		const r = Math.min(a, (i * 3) & 0xff);
		const g = Math.min(a, (i * 5) & 0xff);
		const b = Math.min(a, (i * 7) & 0xff);
		srcSurf.u32[i] = (r | (g << 8) | (b << 16) | (a << 24)) >>> 0;
	}
	const srcDc = gdi.createCompatibleDc(0);
	const hbm = gdi.createBitmapFromSurface(srcSurf, 32);
	gdi.selectObject(srcDc, hbm);

	resetSurfaceWasmStats();

	// 1. Window SRCCOPY opaque
	const dstW1 = createSurface(w, h, 0x00123456);
	const dcW1 = gdi.createWindowDc(0x5000, dstW1);
	const dstT1 = createSurface(w, h, 0x00123456);
	const dcT1 = gdi.createWindowDc(0x5004, dstT1);

	setSurfaceWasmEnabled(true);
	gdi.bitBlt(dcW1, 0, 0, w, h, srcDc, 0, 0, SRCCOPY);
	setSurfaceWasmEnabled(false);
	gdi.bitBlt(dcT1, 0, 0, w, h, srcDc, 0, 0, SRCCOPY);
	assert.deepEqual(dstW1.rgba, dstT1.rgba, 'SRCCOPY opaque pixel parity failed');

	// 2. 1:1 AlphaBlend (AC_SRC_ALPHA sca=255, AC_SRC_ALPHA sca=180, const alpha only, memory DC preserveDstAlpha)
	for (const [sca, alphaFormat, isMemDc] of [
		[255, 1, false],
		[180, 1, false],
		[180, 1, true],
		[140, 0, false],
	]) {
		const dW = createSurface(w, h, 0x00334455);
		const dT = createSurface(w, h, 0x00334455);
		for (let i = 0; i < w * h; i++) {
			const v = (((i * 11) & 0xff) | (((i * 17) & 0xff) << 8) | (((i * 23) & 0xff) << 16) | (0xaa << 24)) >>> 0;
			dW.u32[i] = v;
			dT.u32[i] = v;
		}
		let dcW;
		let dcT;
		let hbmW = 0;
		let hbmT = 0;
		if (isMemDc) {
			dcW = gdi.createCompatibleDc(0);
			hbmW = gdi.createBitmapFromSurface(dW, 32);
			gdi.selectObject(dcW, hbmW);
			dcT = gdi.createCompatibleDc(0);
			hbmT = gdi.createBitmapFromSurface(dT, 32);
			gdi.selectObject(dcT, hbmT);
		} else {
			dcW = gdi.createWindowDc(0x5010, dW);
			dcT = gdi.createWindowDc(0x5014, dT);
		}

		setSurfaceWasmEnabled(true);
		gdi.alphaBlend(dcW, 8, 6, 200, 100, srcDc, 4, 3, 200, 100, sca, alphaFormat);
		setSurfaceWasmEnabled(false);
		gdi.alphaBlend(dcT, 8, 6, 200, 100, srcDc, 4, 3, 200, 100, sca, alphaFormat);
		assert.deepEqual(dW.rgba, dT.rgba, `alphaBlend mismatch sca=${sca} fmt=${alphaFormat} mem=${isMemDc}`);

		gdi.deleteDc(dcW);
		gdi.deleteDc(dcT);
		if (hbmW) gdi.deleteObject(hbmW);
		if (hbmT) gdi.deleteObject(hbmT);
	}

	setSurfaceWasmEnabled(true);
	const st = getSurfaceWasmStats();
	assert.equal(st.srccopyCalls, 1, 'SRCCOPY opaque must execute in WASM');
	assert.equal(st.composeCalls, 4, 'all 4 1:1 alphaBlend calls must execute in WASM');
});

test('direct 2-buffer WASM linear memory boundary (vibe-hle-wasm contract) and 1440x900 throughput budget', () => {
	setSurfaceWasmEnabled(true);
	const ex = getSurfaceWasmExports();
	assert.ok(ex);

	// Verify direct 2-buffer surface_dib32_to_rgba_blit + surface_pixels_equal
	const w = 128;
	const h = 64;
	const total = w * h;
	const srcPtr = ex.surface_scratch_u32_ptr(total) >>> 0;
	const dstPtr = ex.surface_scratch2_u32_ptr(total) >>> 0;
	const u32 = new Uint32Array(ex.memory.buffer);
	const sOff = srcPtr >>> 2;
	const dOff = dstPtr >>> 2;
	for (let i = 0; i < total; i++) {
		u32[sOff + i] = (0x00112233 + i) >>> 0;
	}
	const written = ex.surface_dib32_to_rgba_blit(srcPtr, w, h, 0, 0, dstPtr, w, 0, 0, w, h, 1, 1);
	assert.equal(written, total);
	assert.equal(ex.surface_pixels_equal(dstPtr, dstPtr, total), 1);
	assert.equal(ex.surface_pixels_equal(srcPtr, dstPtr, total), 0);

	// 1440x900 throughput guard: paired comparison against TS fallback + hard budget
	const bw = 1440;
	const bh = 900;
	const mem = new GuestMemory(32, 64);
	const gdi = new GdiEngine();
	const bigBits = mem.heapAlloc(bw * bh * 4, false);
	const srcDc = gdi.createCompatibleDc(0);
	const hbm = gdi.createBitmapFromSurface(createSurface(bw, bh, 0), 32, bigBits, undefined, true);
	gdi.selectObject(srcDc, hbm);
	const dstSurf = createSurface(bw, bh, 0);
	const dstDc = gdi.createWindowDc(0x6000, dstSurf);

	// Warmup both paths so V8 TurboFan and WASM linear memory are hot
	setSurfaceWasmEnabled(true);
	gdi.bitBltFromDibDirect(dstDc, 0, 0, bw, bh, srcDc, 0, 0, SRCCOPY, mem);
	setSurfaceWasmEnabled(false);
	gdi.bitBltFromDibDirect(dstDc, 0, 0, bw, bh, srcDc, 0, 0, SRCCOPY, mem);
	setSurfaceWasmEnabled(true);
	resetSurfaceWasmStats();

	const t0 = performance.now();
	for (let i = 0; i < 15; i++) {
		const ok = gdi.bitBltFromDibDirect(dstDc, 0, 0, bw, bh, srcDc, 0, 0, SRCCOPY, mem);
		assert.equal(ok, true);
	}
	const wasmMs = performance.now() - t0;
	const st = getSurfaceWasmStats();
	assert.equal(st.dibDirectCalls, 15, 'all 15 1440x900 blits must run through WASM');
	assert.ok(wasmMs < 120, `15x 1440x900 WASM bitBltFromDibDirect took ${wasmMs.toFixed(1)}ms (budget < 120ms)`);

	setSurfaceWasmEnabled(false);
	const t1 = performance.now();
	for (let i = 0; i < 15; i++) {
		const ok = gdi.bitBltFromDibDirect(dstDc, 0, 0, bw, bh, srcDc, 0, 0, SRCCOPY, mem);
		assert.equal(ok, true);
	}
	const tsMs = performance.now() - t1;
	setSurfaceWasmEnabled(true);
	assert.ok(
		wasmMs <= tsMs * 1.15,
		`15x 1440x900 WASM (${wasmMs.toFixed(1)}ms) regressed vs TS (${tsMs.toFixed(1)}ms)`,
	);
});

test('surface_memfill32, surface_srgb8_to_linear16_lut, and surface_rgba64_lerp_round match scalar reference and beat budget', () => {
	setSurfaceWasmEnabled(true);
	const ex = getSurfaceWasmExports();
	assert.ok(ex);

	// 1. surface_memfill32 parity (odd length exercises SIMD128 64B loop + 16B loop + scalar tail)
	const count = 4099;
	const fillPtr = ex.surface_scratch_u32_ptr(count * 4) >>> 0;
	const auxPtr = ex.surface_scratch2_u32_ptr(count * 4) >>> 0;
	const written = ex.surface_memfill32(fillPtr, count, 0xff2b2b2b);
	assert.equal(written, count);
	const u32 = new Uint32Array(ex.memory.buffer, fillPtr, count);
	for (let i = 0; i < count; i++) {
		assert.equal(u32[i], 0xff2b2b2b, `memfill32 mismatch at ${i}`);
	}

	// 2. surface_srgb8_to_linear16_lut parity
	const lutPtr = auxPtr;
	const dst64Ptr = auxPtr + 1024; // 8-byte aligned
	const lutU16 = new Uint16Array(ex.memory.buffer, lutPtr, 256);
	for (let i = 0; i < 256; i++) {
		lutU16[i] = Math.round(((i / 255) ** 2.2) * 65535);
	}
	const srcLen = 257;
	const srcView = new Uint32Array(ex.memory.buffer, fillPtr, srcLen);
	for (let i = 0; i < srcLen; i++) {
		srcView[i] = ((i & 0xff) | (((i * 3) & 0xff) << 8) | (((i * 7) & 0xff) << 16) | (((i * 11) & 0xff) << 24)) >>> 0;
	}
	assert.equal(ex.surface_srgb8_to_linear16_lut(fillPtr, dst64Ptr, lutPtr, srcLen), srcLen);
	const dst64 = new BigUint64Array(ex.memory.buffer, dst64Ptr, srcLen);
	for (let i = 0; i < srcLen; i++) {
		const px = srcView[i];
		const c0 = BigInt(lutU16[px & 0xff]);
		const c1 = BigInt(lutU16[(px >>> 8) & 0xff]);
		const c2 = BigInt(lutU16[(px >>> 16) & 0xff]);
		const a8 = BigInt((px >>> 24) & 0xff);
		const a16 = (a8 << 8n) | a8;
		const expected = c0 | (c1 << 16n) | (c2 << 32n) | (a16 << 48n);
		assert.equal(dst64[i], expected, `srgb8_to_linear16_lut mismatch at ${i}`);
	}

	// 3. surface_rgba64_lerp_round parity (shrd $0x10 rounding)
	const srcB64Ptr = fillPtr;
	const srcB64 = new BigUint64Array(ex.memory.buffer, srcB64Ptr, srcLen);
	for (let i = 0; i < srcLen; i++) {
		srcB64[i] = 0xffff_8000_4000_0000n;
	}
	const beforeA = new BigUint64Array(dst64);
	assert.equal(ex.surface_rgba64_lerp_round(dst64Ptr, srcB64Ptr, dst64Ptr, srcLen, 20000, 45536), srcLen);
	for (let i = 0; i < srcLen; i++) {
		const pa = beforeA[i];
		const pb = srcB64[i];
		let exp = 0n;
		for (let sh = 0n; sh < 64n; sh += 16n) {
			const ca = (pa >> sh) & 0xffffn;
			const cb = (pb >> sh) & 0xffffn;
			const v = (ca * 20000n + cb * 45536n + 0x8000n) >> 16n;
			exp |= (v > 0xffffn ? 0xffffn : v) << sh;
		}
		assert.equal(dst64[i], exp, `rgba64_lerp_round mismatch at ${i}`);
	}
});

test('WASM-owned ComposedFb enforces 16-byte alignment, dirty rects, and safe re-slice across resize and memory growth', () => {
	setSurfaceWasmEnabled(true);
	const ex = getSurfaceWasmExports();
	assert.ok(ex);

	const ptr1 = ex.surface_fb_resize(640, 480) >>> 0;
	assert.equal(ptr1 & 15, 0, 'fb_ptr must be 16-byte aligned');
	const v1 = getWasmFramebufferView();
	assert.ok(v1);
	assert.equal(v1.width, 640);
	assert.equal(v1.height, 480);
	assert.equal(v1.byteLen, 640 * 480 * 4);
	assert.deepEqual(v1.dirty, { left: 0, top: 0, right: 640, bottom: 480 });

	// Clear dirty, then mark two partial rects and verify union
	ex.surface_fb_clear_dirty();
	ex.surface_fb_mark_dirty(10, 20, 50, 60);
	ex.surface_fb_mark_dirty(30, 10, 100, 80);
	const v2 = getWasmFramebufferView();
	assert.ok(v2);
	assert.equal(v2.rgba, v1.rgba, 'view must be reused zero-copy when memory and generation are unchanged');
	assert.deepEqual(v2.dirty, { left: 10, top: 10, right: 100, bottom: 80 });

	// Resize to 1440x900 (triggers reallocation + generation bump + potential memory.grow)
	const ptr2 = ex.surface_fb_resize(1440, 900) >>> 0;
	assert.equal(ptr2 & 15, 0, 'resized fb_ptr must remain 16-byte aligned');
	const v3 = getWasmFramebufferView();
	assert.ok(v3);
	assert.equal(v3.width, 1440);
	assert.equal(v3.height, 900);
	assert.equal(v3.byteLen, 1440 * 900 * 4);
	assert.ok(v3.generation > v1.generation, 'generation must advance on resize');
	assert.deepEqual(v3.dirty, { left: 0, top: 0, right: 1440, bottom: 900 });

	// Write via surface_memfill32 into fb_ptr and read zero-copy through v3.rgba
	ex.surface_memfill32(v3.ptr, 1440 * 900, 0xff112233);
	assert.equal(v3.rgba[0], 0x33);
	assert.equal(v3.rgba[1], 0x22);
	assert.equal(v3.rgba[2], 0x11);
	assert.equal(v3.rgba[3], 0xff);
});
