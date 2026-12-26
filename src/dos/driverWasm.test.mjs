import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { performance } from 'node:perf_hooks';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	buildDriverWasmBytes,
	createDriverWasm,
	getDriverWasm,
	setDriverWasmEnabled,
} = await import('./driverWasm.ts');
const {
	BochsSvga,
	VBE_DISPI_ENABLED,
	VBE_DISPI_INDEX_BPP,
	VBE_DISPI_INDEX_ENABLE,
	VBE_DISPI_INDEX_VIRT_WIDTH,
	VBE_DISPI_INDEX_XRES,
	VBE_DISPI_INDEX_X_OFFSET,
	VBE_DISPI_INDEX_YRES,
	VBE_DISPI_INDEX_Y_OFFSET,
	VBE_DISPI_IOPORT_DATA,
	VBE_DISPI_IOPORT_INDEX,
	VBE_DISPI_LFB_ENABLED,
} = await import('./svga.ts');
const { DosMemory } = await import('./memory.ts');
const { VgaController } = await import('./vga.ts');

function xorshift32(seed) {
	let s = seed >>> 0;
	return () => {
		s ^= s << 13;
		s ^= s >>> 17;
		s ^= s << 5;
		return s >>> 0;
	};
}

function fillPseudoRandom(u8, seed) {
	const rng = xorshift32(seed);
	for (let i = 0; i < u8.length; i++) {
		u8[i] = rng() & 0xFF;
	}
}

function jsSvgaBlit32(src32, dst32, count) {
	for (let i = 0; i < count; i++) {
		const px = src32[i];
		dst32[i] = (0xFF000000 | ((px & 0xFF) << 16) | (px & 0xFF00) | ((px >>> 16) & 0xFF)) >>> 0;
	}
}

function jsSvgaBlit24(src8, dst32, count) {
	for (let i = 0; i < count; i++) {
		const off = i * 3;
		dst32[i] = (0xFF000000 | (src8[off] << 16) | (src8[off + 1] << 8) | src8[off + 2]) >>> 0;
	}
}

function jsSvgaBlit16(src8, dst32, count) {
	for (let i = 0; i < count; i++) {
		const off = i * 2;
		const px = src8[off] | (src8[off + 1] << 8);
		const r5 = (px >> 11) & 0x1F;
		const g6 = (px >> 5) & 0x3F;
		const b5 = px & 0x1F;
		const r = (r5 << 3) | (r5 >> 2);
		const g = (g6 << 2) | (g6 >> 4);
		const b = (b5 << 3) | (b5 >> 2);
		dst32[i] = (0xFF000000 | (b << 16) | (g << 8) | r) >>> 0;
	}
}

function jsVgaBlitPlanar4(p0, p1, p2, p3, pal16, dst32, byteCount) {
	let dst = 0;
	for (let i = 0; i < byteCount; i++) {
		const b0 = p0[i];
		const b1 = p1[i];
		const b2 = p2[i];
		const b3 = p3[i];
		for (let bit = 7; bit >= 0; bit--) {
			const colorIdx =
				((b0 >> bit) & 1) |
				(((b1 >> bit) & 1) << 1) |
				(((b2 >> bit) & 1) << 2) |
				(((b3 >> bit) & 1) << 3);
			dst32[dst++] = pal16[colorIdx];
		}
	}
}

function jsVgaBlitPal8(src8, pal256, dst32, count) {
	for (let i = 0; i < count; i++) {
		dst32[i] = pal256[src8[i]];
	}
}

function setSvgaMode(svga, width, height, bpp) {
	const writeReg = (idx, val) => {
		svga.out16(VBE_DISPI_IOPORT_INDEX, idx);
		svga.out16(VBE_DISPI_IOPORT_DATA, val);
	};
	writeReg(VBE_DISPI_INDEX_ENABLE, 0);
	writeReg(VBE_DISPI_INDEX_XRES, width);
	writeReg(VBE_DISPI_INDEX_YRES, height);
	writeReg(VBE_DISPI_INDEX_BPP, bpp);
	writeReg(VBE_DISPI_INDEX_ENABLE, VBE_DISPI_ENABLED | VBE_DISPI_LFB_ENABLED);
}

test('WASM32 driver module compiles synchronously and stays compact', () => {
	const bytes = buildDriverWasmBytes();
	assert.ok(bytes.length > 64 && bytes.length < 2048, `unexpected wasm size: ${bytes.length}`);
	const accel = createDriverWasm(16);
	assert.ok(accel !== null, 'DriverWasmAccelerator failed to instantiate');
	assert.equal(typeof accel.exports.svgaBlit32, 'function');
	assert.equal(typeof accel.exports.svgaBlit16, 'function');
	assert.equal(typeof accel.exports.svgaBlit24, 'function');
	assert.equal(typeof accel.exports.vgaBlitPlanar4, 'function');
	assert.equal(typeof accel.exports.vgaBlitPal8, 'function');
});

test('Bit-for-bit parity: svgaBlit32 (out-of-place, in-place, tail counts)', () => {
	const accel = createDriverWasm(32);
	assert.ok(accel !== null);
	for (const count of [0, 1, 2, 3, 4, 5, 7, 15, 16, 17, 1024]) {
		const src32 = new Uint32Array(count);
		const ref32 = new Uint32Array(count);
		const rng = xorshift32(0x13572468 + count);
		for (let i = 0; i < count; i++) src32[i] = rng();
		jsSvgaBlit32(src32, ref32, count);

		// Out-of-place
		const srcOff = 0;
		const dstOff = 8192;
		accel.u32.set(src32, srcOff >>> 2);
		accel.svgaBlit32(srcOff, dstOff, count);
		const out = accel.u32.subarray(dstOff >>> 2, (dstOff >>> 2) + count);
		assert.deepEqual(Array.from(out), Array.from(ref32), `svgaBlit32 out-of-place count=${count}`);

		// In-place
		accel.u32.set(src32, 0);
		accel.svgaBlit32(0, 0, count);
		const outInPlace = accel.u32.subarray(0, count);
		assert.deepEqual(Array.from(outInPlace), Array.from(ref32), `svgaBlit32 in-place count=${count}`);
	}
});

test('Bit-for-bit parity: svgaBlit16 across all 65,536 RGB565 values', () => {
	const accel = createDriverWasm(32);
	assert.ok(accel !== null);
	const count = 65536;
	const src8 = new Uint8Array(count * 2);
	for (let i = 0; i < count; i++) {
		src8[i * 2] = i & 0xFF;
		src8[i * 2 + 1] = (i >>> 8) & 0xFF;
	}
	const ref32 = new Uint32Array(count);
	jsSvgaBlit16(src8, ref32, count);

	const srcOff = 0;
	const dstOff = 131072;
	accel.ensureCapacity(dstOff + count * 4);
	accel.u8.set(src8, srcOff);
	accel.svgaBlit16(srcOff, dstOff, count);
	const out = accel.u32.subarray(dstOff >>> 2, (dstOff >>> 2) + count);
	for (let i = 0; i < count; i++) {
		assert.equal(out[i], ref32[i], `RGB565 mismatch at 0x${i.toString(16)}`);
	}

	// Verify odd tail counts (1, 2, 3, 5)
	for (const tail of [1, 2, 3, 5]) {
		accel.u8.set(src8.subarray(0, tail * 2), 0);
		accel.svgaBlit16(0, dstOff, tail);
		for (let i = 0; i < tail; i++) {
			assert.equal(accel.u32[(dstOff >>> 2) + i], ref32[i], `svgaBlit16 tail=${tail} idx=${i}`);
		}
	}
});

test('Bit-for-bit parity: svgaBlit24 (BGR24 -> RGBA) including tail counts', () => {
	const accel = createDriverWasm(32);
	assert.ok(accel !== null);
	for (const count of [0, 1, 2, 3, 4, 5, 19, 1024]) {
		const src8 = new Uint8Array(count * 3);
		fillPseudoRandom(src8, 0x24242424 + count);
		const ref32 = new Uint32Array(count);
		jsSvgaBlit24(src8, ref32, count);

		const dstOff = 8192;
		accel.u8.set(src8, 0);
		accel.svgaBlit24(0, dstOff, count);
		const out = accel.u32.subarray(dstOff >>> 2, (dstOff >>> 2) + count);
		assert.deepEqual(Array.from(out), Array.from(ref32), `svgaBlit24 count=${count}`);
	}
});

test('Bit-for-bit parity: vgaBlitPlanar4 (4-plane 16-color EGA/VGA)', () => {
	const accel = createDriverWasm(32);
	assert.ok(accel !== null);
	const byteCount = 640 / 8 * 480; // 38400 bytes = 307200 pixels
	const p0 = new Uint8Array(byteCount);
	const p1 = new Uint8Array(byteCount);
	const p2 = new Uint8Array(byteCount);
	const p3 = new Uint8Array(byteCount);
	fillPseudoRandom(p0, 0x101);
	fillPseudoRandom(p1, 0x202);
	fillPseudoRandom(p2, 0x303);
	fillPseudoRandom(p3, 0x404);

	const pal16 = new Uint32Array(16);
	const rng = xorshift32(0xCAFEBABE);
	for (let i = 0; i < 16; i++) pal16[i] = (0xFF000000 | (rng() & 0x00FFFFFF)) >>> 0;

	const ref32 = new Uint32Array(byteCount * 8);
	jsVgaBlitPlanar4(p0, p1, p2, p3, pal16, ref32, byteCount);

	const palOff = 0;
	const p0Off = 64;
	const p1Off = p0Off + byteCount;
	const p2Off = p1Off + byteCount;
	const p3Off = p2Off + byteCount;
	const dstOff = (p3Off + byteCount + 15) & ~15;
	accel.ensureCapacity(dstOff + byteCount * 8 * 4);
	accel.u32.set(pal16, palOff >>> 2);
	accel.u8.set(p0, p0Off);
	accel.u8.set(p1, p1Off);
	accel.u8.set(p2, p2Off);
	accel.u8.set(p3, p3Off);

	accel.vgaBlitPlanar4(p0Off, p1Off, p2Off, p3Off, palOff, dstOff, byteCount);
	const out = accel.u32.subarray(dstOff >>> 2, (dstOff >>> 2) + byteCount * 8);
	for (let i = 0; i < ref32.length; i++) {
		if (out[i] !== ref32[i]) {
			assert.fail(`vgaBlitPlanar4 mismatch at pixel ${i}: got 0x${out[i].toString(16)} expected 0x${ref32[i].toString(16)}`);
		}
	}
});

test('Bit-for-bit parity: vgaBlitPal8 (8-bit indexed palette)', () => {
	const accel = createDriverWasm(32);
	assert.ok(accel !== null);
	const pal256 = new Uint32Array(256);
	const rng = xorshift32(0xDEADBEEF);
	for (let i = 0; i < 256; i++) pal256[i] = (0xFF000000 | (rng() & 0x00FFFFFF)) >>> 0;

	for (const count of [0, 1, 2, 3, 4, 5, 63, 64000]) {
		const src8 = new Uint8Array(count);
		fillPseudoRandom(src8, 0x8888 + count);
		const ref32 = new Uint32Array(count);
		jsVgaBlitPal8(src8, pal256, ref32, count);

		const palOff = 0;
		const srcOff = 1024;
		const dstOff = (srcOff + count + 15) & ~15;
		accel.ensureCapacity(dstOff + count * 4);
		accel.u32.set(pal256, palOff >>> 2);
		accel.u8.set(src8, srcOff);
		accel.vgaBlitPal8(srcOff, palOff, dstOff, count);
		const out = accel.u32.subarray(dstOff >>> 2, (dstOff >>> 2) + count);
		for (let i = 0; i < count; i++) {
			if (out[i] !== ref32[i]) {
				assert.fail(`vgaBlitPal8 mismatch at count=${count} idx=${i}`);
			}
		}
	}
});

test('End-to-end BochsSvga.renderRgba parity (32/24/16/8bpp, dirty bands, panning)', () => {
	const svga = new BochsSvga(4 * 1024 * 1024);
	fillPseudoRandom(svga.vram, 0x5A5A5A5A);

	for (const bpp of [32, 24, 16, 8]) {
		setSvgaMode(svga, 320, 200, bpp);
		fillPseudoRandom(svga.vram.subarray(0, 320 * 200 * 4), 0x7777 + bpp);

		const jsOut = new Uint8ClampedArray(320 * 200 * 4);
		const wasmOut = new Uint8ClampedArray(320 * 200 * 4);

		// Partial dirty scanline band [40, 120)
		setDriverWasmEnabled(false);
		svga.renderRgba(jsOut, 40, 120);
		setDriverWasmEnabled(true);
		svga.renderRgba(wasmOut, 40, 120);
		assert.deepEqual(wasmOut, jsOut, `BochsSvga dirty band parity failed for ${bpp}bpp`);
		assert.equal(svga.dirty, false);
		assert.equal(svga.dirtyY0, 200);
		assert.equal(svga.dirtyY1, 0);

		// Virtual stride + xOffset/yOffset panning
		svga.out16(VBE_DISPI_IOPORT_INDEX, VBE_DISPI_INDEX_VIRT_WIDTH);
		svga.out16(VBE_DISPI_IOPORT_DATA, 400);
		svga.out16(VBE_DISPI_IOPORT_INDEX, VBE_DISPI_INDEX_X_OFFSET);
		svga.out16(VBE_DISPI_IOPORT_DATA, 12);
		svga.out16(VBE_DISPI_IOPORT_INDEX, VBE_DISPI_INDEX_Y_OFFSET);
		svga.out16(VBE_DISPI_IOPORT_DATA, 5);

		jsOut.fill(0);
		wasmOut.fill(0);
		setDriverWasmEnabled(false);
		svga.renderRgba(jsOut);
		setDriverWasmEnabled(true);
		svga.renderRgba(wasmOut);
		assert.deepEqual(wasmOut, jsOut, `BochsSvga panning parity failed for ${bpp}bpp`);
	}
});

test('End-to-end VgaController.renderRgba parity (Mode 12h planar + wrap, Mode 13h linear + mask)', () => {
	const mem = new DosMemory({ memoryMb: 2 });
	const vga = new VgaController(mem);

	// Mode 12h: 640x480 4-plane planar
	vga.setMode(0x12);
	for (let p = 0; p < 4; p++) {
		fillPseudoRandom(vga.planes[p], 0x9000 + p);
	}
	const jsPlanar = new Uint8ClampedArray(640 * 480 * 4);
	const wasmPlanar = new Uint8ClampedArray(640 * 480 * 4);
	setDriverWasmEnabled(false);
	vga.renderRgba(jsPlanar);
	setDriverWasmEnabled(true);
	vga.renderRgba(wasmPlanar);
	assert.deepEqual(wasmPlanar, jsPlanar, 'VGA Mode 12h planar parity failed');

	// Mode 12h with CRTC startAddr wrapping past 64 KiB
	vga.crtcRegs[0x0C] = 0xE0;
	vga.crtcRegs[0x0D] = 0x10;
	setDriverWasmEnabled(false);
	vga.renderRgba(jsPlanar);
	setDriverWasmEnabled(true);
	vga.renderRgba(wasmPlanar);
	assert.deepEqual(wasmPlanar, jsPlanar, 'VGA Mode 12h wrapped startAddr parity failed');

	// Mode 13h: 320x200 256-color linear with non-trivial dacMask
	vga.setMode(0x13);
	fillPseudoRandom(mem.ram.subarray(0xA0000, 0xA0000 + 64000), 0x13131313);
	vga.out8(0x3C6, 0x7F); // dacMask = 0x7F
	const jsM13 = new Uint8ClampedArray(320 * 200 * 4);
	const wasmM13 = new Uint8ClampedArray(320 * 200 * 4);
	setDriverWasmEnabled(false);
	vga.renderRgba(jsM13);
	setDriverWasmEnabled(true);
	vga.renderRgba(wasmM13);
	assert.deepEqual(wasmM13, jsM13, 'VGA Mode 13h linear parity failed');
});

test('Benchmark: 1024x768x32 SVGA and 640x480 Planar VGA (JS vs WASM32)', () => {
	const accel = getDriverWasm();
	assert.ok(accel !== null);

	// 1. 1024x768x32 SVGA (786,432 pixels = 3.00 MiB per frame)
	const svgaW = 1024;
	const svgaH = 768;
	const svgaPixels = svgaW * svgaH;
	const svgaFrameBytes = svgaPixels * 4;
	const svga = new BochsSvga(16 * 1024 * 1024);
	setSvgaMode(svga, svgaW, svgaH, 32);
	fillPseudoRandom(svga.vram.subarray(0, svgaFrameBytes), 0xABCDEF01);
	const svgaTarget = new Uint8ClampedArray(svgaFrameBytes);

	// Direct arena setup for raw kernel measurement
	accel.ensureCapacity(svgaFrameBytes * 2);
	const svgaSrc32 = new Uint32Array(svga.vram.buffer, 0, svgaPixels);
	const svgaDst32 = new Uint32Array(svgaPixels);
	accel.u32.set(svgaSrc32, 0);

	// Warmup
	for (let i = 0; i < 10; i++) {
		jsSvgaBlit32(svgaSrc32, svgaDst32, svgaPixels);
		accel.svgaBlit32(0, svgaFrameBytes, svgaPixels);
		setDriverWasmEnabled(false);
		svga.renderRgba(svgaTarget);
		setDriverWasmEnabled(true);
		svga.renderRgba(svgaTarget);
	}

	const svgaIters = 80;
	let jsSvgaKernelMs = 0;
	let wasmSvgaKernelMs = 0;
	let jsSvgaE2eMs = 0;
	let wasmSvgaE2eMs = 0;

	// Paired rotated rounds to minimize host load bias
	for (let round = 0; round < 4; round++) {
		const n = svgaIters / 4;
		if ((round & 1) === 0) {
			let t0 = performance.now();
			for (let i = 0; i < n; i++) jsSvgaBlit32(svgaSrc32, svgaDst32, svgaPixels);
			jsSvgaKernelMs += performance.now() - t0;

			t0 = performance.now();
			for (let i = 0; i < n; i++) accel.svgaBlit32(0, svgaFrameBytes, svgaPixels);
			wasmSvgaKernelMs += performance.now() - t0;

			setDriverWasmEnabled(false);
			t0 = performance.now();
			for (let i = 0; i < n; i++) svga.renderRgba(svgaTarget);
			jsSvgaE2eMs += performance.now() - t0;

			setDriverWasmEnabled(true);
			t0 = performance.now();
			for (let i = 0; i < n; i++) svga.renderRgba(svgaTarget);
			wasmSvgaE2eMs += performance.now() - t0;
		} else {
			let t0 = performance.now();
			for (let i = 0; i < n; i++) accel.svgaBlit32(0, svgaFrameBytes, svgaPixels);
			wasmSvgaKernelMs += performance.now() - t0;

			t0 = performance.now();
			for (let i = 0; i < n; i++) jsSvgaBlit32(svgaSrc32, svgaDst32, svgaPixels);
			jsSvgaKernelMs += performance.now() - t0;

			setDriverWasmEnabled(true);
			t0 = performance.now();
			for (let i = 0; i < n; i++) svga.renderRgba(svgaTarget);
			wasmSvgaE2eMs += performance.now() - t0;

			setDriverWasmEnabled(false);
			t0 = performance.now();
			for (let i = 0; i < n; i++) svga.renderRgba(svgaTarget);
			jsSvgaE2eMs += performance.now() - t0;
		}
	}

	// 2. 640x480 4-plane Planar VGA (38,400 plane bytes -> 307,200 RGBA pixels = 1.2288 MB out)
	const mem = new DosMemory({ memoryMb: 2 });
	const vga = new VgaController(mem);
	vga.setMode(0x12);
	for (let p = 0; p < 4; p++) fillPseudoRandom(vga.planes[p], 0x5555 + p);
	const vgaTarget = new Uint8ClampedArray(640 * 480 * 4);
	const vgaByteCount = (640 / 8) * 480;
	const vgaFrameBytes = 640 * 480 * 4;
	const pal16 = new Uint32Array(16);
	for (let i = 0; i < 16; i++) pal16[i] = (0xFF000000 | (i * 0x111111)) >>> 0;
	const vgaDst32 = new Uint32Array(640 * 480);

	const p0Off = 64;
	const p1Off = p0Off + vgaByteCount;
	const p2Off = p1Off + vgaByteCount;
	const p3Off = p2Off + vgaByteCount;
	const dstOff = (p3Off + vgaByteCount + 15) & ~15;
	accel.ensureCapacity(dstOff + vgaFrameBytes);
	accel.u32.set(pal16, 0);
	accel.u8.set(vga.planes[0].subarray(0, vgaByteCount), p0Off);
	accel.u8.set(vga.planes[1].subarray(0, vgaByteCount), p1Off);
	accel.u8.set(vga.planes[2].subarray(0, vgaByteCount), p2Off);
	accel.u8.set(vga.planes[3].subarray(0, vgaByteCount), p3Off);

	// Warmup
	for (let i = 0; i < 10; i++) {
		jsVgaBlitPlanar4(vga.planes[0], vga.planes[1], vga.planes[2], vga.planes[3], pal16, vgaDst32, vgaByteCount);
		accel.vgaBlitPlanar4(p0Off, p1Off, p2Off, p3Off, 0, dstOff, vgaByteCount);
		setDriverWasmEnabled(false);
		vga.renderRgba(vgaTarget);
		setDriverWasmEnabled(true);
		vga.renderRgba(vgaTarget);
	}

	const vgaIters = 120;
	const vgaRounds = 6;
	let jsVgaKernelMs = 0;
	let wasmVgaKernelMs = 0;
	const jsVgaE2eRounds = [];
	const wasmVgaE2eRounds = [];

	for (let round = 0; round < vgaRounds; round++) {
		const n = vgaIters / vgaRounds;
		if ((round & 1) === 0) {
			let t0 = performance.now();
			for (let i = 0; i < n; i++) {
				jsVgaBlitPlanar4(vga.planes[0], vga.planes[1], vga.planes[2], vga.planes[3], pal16, vgaDst32, vgaByteCount);
			}
			jsVgaKernelMs += performance.now() - t0;

			t0 = performance.now();
			for (let i = 0; i < n; i++) accel.vgaBlitPlanar4(p0Off, p1Off, p2Off, p3Off, 0, dstOff, vgaByteCount);
			wasmVgaKernelMs += performance.now() - t0;

			setDriverWasmEnabled(false);
			t0 = performance.now();
			for (let i = 0; i < n; i++) {
				vga.paletteGen++;
				vga.renderRgba(vgaTarget);
			}
			jsVgaE2eRounds.push(performance.now() - t0);

			setDriverWasmEnabled(true);
			t0 = performance.now();
			for (let i = 0; i < n; i++) {
				vga.paletteGen++;
				vga.renderRgba(vgaTarget);
			}
			wasmVgaE2eRounds.push(performance.now() - t0);
		} else {
			let t0 = performance.now();
			for (let i = 0; i < n; i++) accel.vgaBlitPlanar4(p0Off, p1Off, p2Off, p3Off, 0, dstOff, vgaByteCount);
			wasmVgaKernelMs += performance.now() - t0;

			t0 = performance.now();
			for (let i = 0; i < n; i++) {
				jsVgaBlitPlanar4(vga.planes[0], vga.planes[1], vga.planes[2], vga.planes[3], pal16, vgaDst32, vgaByteCount);
			}
			jsVgaKernelMs += performance.now() - t0;

			setDriverWasmEnabled(true);
			t0 = performance.now();
			for (let i = 0; i < n; i++) {
				vga.paletteGen++;
				vga.renderRgba(vgaTarget);
			}
			wasmVgaE2eRounds.push(performance.now() - t0);

			setDriverWasmEnabled(false);
			t0 = performance.now();
			for (let i = 0; i < n; i++) {
				vga.paletteGen++;
				vga.renderRgba(vgaTarget);
			}
			jsVgaE2eRounds.push(performance.now() - t0);
		}
	}

	setDriverWasmEnabled(true);

	const jsVgaE2eMs = jsVgaE2eRounds.reduce((a, b) => a + b, 0);
	const wasmVgaE2eMs = wasmVgaE2eRounds.reduce((a, b) => a + b, 0);
	const jsVgaE2eBestMs = Math.min(...jsVgaE2eRounds);
	const wasmVgaE2eBestMs = Math.min(...wasmVgaE2eRounds);

	const mbPerSec = (bytes, iters, ms) => (bytes * iters) / (1024 * 1024) / (ms / 1000);
	const svgaJsKMs = jsSvgaKernelMs / svgaIters;
	const svgaWasmKMs = wasmSvgaKernelMs / svgaIters;
	const svgaJsEMs = jsSvgaE2eMs / svgaIters;
	const svgaWasmEMs = wasmSvgaE2eMs / svgaIters;

	const vgaJsKMs = jsVgaKernelMs / vgaIters;
	const vgaWasmKMs = wasmVgaKernelMs / vgaIters;
	const vgaJsEMs = jsVgaE2eMs / vgaIters;
	const vgaWasmEMs = wasmVgaE2eMs / vgaIters;

	console.log(
		`[driverWasm bench] SVGA 1024x768x32 kernel: JS ${svgaJsKMs.toFixed(3)} ms/frame (${mbPerSec(svgaFrameBytes, svgaIters, jsSvgaKernelMs).toFixed(0)} MiB/s) vs WASM32 ${svgaWasmKMs.toFixed(3)} ms/frame (${mbPerSec(svgaFrameBytes, svgaIters, wasmSvgaKernelMs).toFixed(0)} MiB/s) -> ${(svgaJsKMs / svgaWasmKMs).toFixed(2)}x`,
	);
	console.log(
		`[driverWasm bench] SVGA 1024x768x32 renderRgba: JS ${svgaJsEMs.toFixed(3)} ms/frame (${mbPerSec(svgaFrameBytes, svgaIters, jsSvgaE2eMs).toFixed(0)} MiB/s) vs WASM32 ${svgaWasmEMs.toFixed(3)} ms/frame (${mbPerSec(svgaFrameBytes, svgaIters, wasmSvgaE2eMs).toFixed(0)} MiB/s) -> ${(svgaJsEMs / svgaWasmEMs).toFixed(2)}x`,
	);
	console.log(
		`[driverWasm bench] VGA 640x480 planar kernel: JS ${vgaJsKMs.toFixed(3)} ms/frame (${mbPerSec(vgaFrameBytes, vgaIters, jsVgaKernelMs).toFixed(0)} MiB/s) vs WASM32 ${vgaWasmKMs.toFixed(3)} ms/frame (${mbPerSec(vgaFrameBytes, vgaIters, wasmVgaKernelMs).toFixed(0)} MiB/s) -> ${(vgaJsKMs / vgaWasmKMs).toFixed(2)}x`,
	);
	console.log(
		`[driverWasm bench] VGA 640x480 planar renderRgba: JS ${vgaJsEMs.toFixed(3)} ms/frame (best round ${jsVgaE2eBestMs.toFixed(2)}ms) vs WASM32 ${vgaWasmEMs.toFixed(3)} ms/frame (best round ${wasmVgaE2eBestMs.toFixed(2)}ms) -> ${(jsVgaE2eBestMs / wasmVgaE2eBestMs).toFixed(2)}x`,
	);

	assert.ok(wasmSvgaKernelMs > 0 && wasmVgaKernelMs > 0);
	assert.ok(
		wasmVgaE2eBestMs < jsVgaE2eBestMs,
		`Expected WASM32 planar VGA renderRgba best round (${wasmVgaE2eBestMs.toFixed(2)}ms) to beat JS best round (${jsVgaE2eBestMs.toFixed(2)}ms)`,
	);
});

test('Planar VGA LUT recovers cleanly after overlapping arena blit and external memory.grow()', () => {
	const accel = createDriverWasm(32);
	assert.ok(accel !== null);
	const byteCount = 80;
	const p0 = new Uint8Array(0x10000);
	const p1 = new Uint8Array(0x10000);
	const p2 = new Uint8Array(0x10000);
	const p3 = new Uint8Array(0x10000);
	fillPseudoRandom(p0, 0x111);
	fillPseudoRandom(p1, 0x222);
	fillPseudoRandom(p2, 0x333);
	fillPseudoRandom(p3, 0x444);

	const pal16 = new Uint32Array(16);
	for (let i = 0; i < 16; i++) pal16[i] = (0xFF000000 | (i * 0x0F1113)) >>> 0;

	const ref32 = new Uint32Array(byteCount * 8);
	jsVgaBlitPlanar4(p0, p1, p2, p3, pal16, ref32, byteCount);

	const out32 = new Uint32Array(byteCount * 8);
	accel.blitVgaPlanar4Frame([p0, p1, p2, p3], 0, byteCount, pal16, out32);
	assert.deepEqual(Array.from(out32), Array.from(ref32), 'initial blitVgaPlanar4Frame mismatch');

	// Overwrite the top of the arena (where SPREAD/pal2 LUT resides) via svgaBlit32 wrapper.
	const topLutOff = (accel.memory.buffer.byteLength - 3072) & ~15;
	accel.u32.fill(0x12345678, 0, 1024);
	accel.svgaBlit32(0, topLutOff, 768);

	out32.fill(0);
	accel.blitVgaPlanar4Frame([p0, p1, p2, p3], 0, byteCount, pal16, out32);
	assert.deepEqual(Array.from(out32), Array.from(ref32), 'LUT was corrupted by overlapping svgaBlit32');

	// Simulate an external memory.grow() detaching the cached ArrayBuffer.
	accel.memory.grow(1);
	out32.fill(0);
	accel.blitVgaPlanar4Frame([p0, p1, p2, p3], 0, byteCount, pal16, out32);
	assert.deepEqual(Array.from(out32), Array.from(ref32), 'LUT failed to recover after external memory.grow()');
});
