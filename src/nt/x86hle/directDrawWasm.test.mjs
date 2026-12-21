import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

const dd = await import('./directDraw.ts');
const ddWasm = await import('./directDrawWasm.ts');

const wasmPath = fileURLToPath(new URL('../../../public/vibedos-wasm/vibe-ddraw.wasm', import.meta.url));
const wasmBytes = readFileSync(wasmPath);

function fakeMem(bytes) {
	const buf = new ArrayBuffer(bytes);
	return { u8: new Uint8Array(buf), u16: new Uint16Array(buf), u32: new Uint32Array(buf) };
}

function surface(addr, width, height, bpp, palette = null, pitch = null) {
	const pf = dd.ddPixelFormatForBpp(bpp);
	return {
		width,
		height,
		pitch: pitch ?? (((width * pf.bpp + 31) >>> 5) << 2),
		pixelAddr: addr,
		pf,
		palette,
	};
}

function makeTestPalette() {
	const pal = new Uint32Array(256);
	for (let i = 0; i < 256; i++) {
		const r = (i * 37) & 0xff;
		const g = (i * 73) & 0xff;
		const b = (i * 151) & 0xff;
		// PALETTEENTRY layout: R | (G << 8) | (B << 16)
		pal[i] = r | (g << 8) | (b << 16);
	}
	return pal;
}

function fillPattern(mem, surf) {
	const bytes = surf.pf.bpp >>> 3;
	for (let y = 0; y < surf.height; y++) {
		for (let x = 0; x < surf.width; x++) {
			const off = surf.pixelAddr + y * surf.pitch + x * bytes;
			const seed = ((x * 31 + y * 97 + surf.pf.bpp * 13) & 0xff);
			if (bytes === 4) {
				mem.u8[off] = seed;
				mem.u8[off + 1] = (seed * 3) & 0xff;
				mem.u8[off + 2] = (seed * 7) & 0xff;
				mem.u8[off + 3] = 0xaa;
			} else if (bytes === 3) {
				mem.u8[off] = seed;
				mem.u8[off + 1] = (seed * 5) & 0xff;
				mem.u8[off + 2] = (seed * 11) & 0xff;
			} else if (bytes === 2) {
				mem.u8[off] = seed;
				mem.u8[off + 1] = (seed ^ 0x5a) & 0xff;
			} else {
				mem.u8[off] = seed;
			}
		}
	}
}

function compareBlit(label, setup) {
	const memTs = fakeMem(1 << 16);
	const memWasm = fakeMem(1 << 16);
	const { dst, dstRect, src, srcRect, clip, opts } = setup(memTs);
	memWasm.u8.set(memTs.u8);

	ddWasm.setDirectDrawWasmEnabled(false);
	const resTs = dd.ddBlit(memTs, dst, dstRect, src, srcRect, clip, opts);

	ddWasm.setDirectDrawWasmEnabled(true);
	const resWasm = dd.ddBlit(memWasm, dst, dstRect, src, srcRect, clip, opts);
	ddWasm.setDirectDrawWasmEnabled(false);

	assert.deepEqual(resWasm, resTs, `${label}: return rect mismatch`);
	assert.deepEqual(memWasm.u8, memTs.u8, `${label}: memory buffer mismatch`);
}

function compareFill(label, setup) {
	const memTs = fakeMem(1 << 16);
	const memWasm = fakeMem(1 << 16);
	const { dst, rect, raw } = setup(memTs);
	memWasm.u8.set(memTs.u8);

	ddWasm.setDirectDrawWasmEnabled(false);
	const resTs = dd.ddFill(memTs, dst, rect, raw);

	ddWasm.setDirectDrawWasmEnabled(true);
	const resWasm = dd.ddFill(memWasm, dst, rect, raw);
	ddWasm.setDirectDrawWasmEnabled(false);

	assert.deepEqual(resWasm, resTs, `${label}: return rect mismatch`);
	assert.deepEqual(memWasm.u8, memTs.u8, `${label}: memory buffer mismatch`);
}

test('vibe-ddraw.wasm instantiates with zero imports and flag defaults to true (opt-out supported)', async () => {
	assert.equal(ddWasm.isDirectDrawWasmEnabled(), true);
	globalThis.__VIBE_DDRAW_WASM__ = false;
	assert.equal(ddWasm.isDirectDrawWasmEnabled(), false);
	delete globalThis.__VIBE_DDRAW_WASM__;
	assert.equal(ddWasm.isDirectDrawWasmEnabled(), true);
	const mod = await WebAssembly.compile(wasmBytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);
	await ddWasm.initDirectDrawWasmFromBytes(wasmBytes);
	assert.equal(ddWasm.isDirectDrawWasmReady(), true);
});

// Cases 1-4: ddPixelFormatForBpp parity
for (const bpp of [8, 15, 16, 24, 32]) {
	test(`pixel format parity for bpp=${bpp}`, () => {
		ddWasm.setDirectDrawWasmEnabled(true);
		assert.deepEqual(ddWasm.wasmDdPixelFormatForBpp(bpp), dd.ddPixelFormatForBpp(bpp));
		ddWasm.setDirectDrawWasmEnabled(false);
	});
}

// Cases 5-9: DdPixelCodec toRgb / fromRgb parity across formats and palettes
test('codec parity: 8bpp grayscale (no palette)', () => {
	const pf = dd.ddPixelFormatForBpp(8);
	const c = new dd.DdPixelCodec(pf, null);
	ddWasm.setDirectDrawWasmEnabled(true);
	for (const v of [0, 17, 128, 255]) {
		assert.equal(ddWasm.wasmDdCodecToRgb(v, pf, null), c.toRgb(v));
	}
	for (const rgb of [0x000000, 0xff0000, 0x00ff00, 0x0000ff, 0x123456, 0xffffff]) {
		assert.equal(ddWasm.wasmDdCodecFromRgb(rgb, pf, null), c.fromRgb(rgb));
	}
	ddWasm.setDirectDrawWasmEnabled(false);
});

test('codec parity: 8bpp with 256-entry palette', () => {
	const pf = dd.ddPixelFormatForBpp(8);
	const pal = makeTestPalette();
	const c = new dd.DdPixelCodec(pf, pal);
	ddWasm.setDirectDrawWasmEnabled(true);
	for (const v of [0, 5, 42, 127, 200, 255]) {
		assert.equal(ddWasm.wasmDdCodecToRgb(v, pf, pal), c.toRgb(v));
	}
	for (const rgb of [0x000000, 0xff0000, 0x00ff00, 0x0000ff, 0xabcdef, 0x557799, 0xffffff]) {
		assert.equal(ddWasm.wasmDdCodecFromRgb(rgb, pf, pal), c.fromRgb(rgb));
	}
	ddWasm.setDirectDrawWasmEnabled(false);
});

test('codec parity: RGB555 (15bpp)', () => {
	const pf = dd.ddPixelFormatForBpp(15);
	const c = new dd.DdPixelCodec(pf, null);
	ddWasm.setDirectDrawWasmEnabled(true);
	for (const v of [0x0000, 0x7c00, 0x03e0, 0x001f, 0x5a5a, 0x7fff, 0xffff]) {
		assert.equal(ddWasm.wasmDdCodecToRgb(v, pf, null), c.toRgb(v));
	}
	for (const rgb of [0x000000, 0xff0000, 0x00ff00, 0x0000ff, 0x123456, 0xf8fcfe, 0xffffff]) {
		assert.equal(ddWasm.wasmDdCodecFromRgb(rgb, pf, null), c.fromRgb(rgb));
	}
	ddWasm.setDirectDrawWasmEnabled(false);
});

test('codec parity: RGB565 (16bpp)', () => {
	const pf = dd.ddPixelFormatForBpp(16);
	const c = new dd.DdPixelCodec(pf, null);
	ddWasm.setDirectDrawWasmEnabled(true);
	for (const v of [0x0000, 0xf800, 0x07e0, 0x001f, 0x1234, 0xabcd, 0xffff]) {
		assert.equal(ddWasm.wasmDdCodecToRgb(v, pf, null), c.toRgb(v));
	}
	for (const rgb of [0x000000, 0xff0000, 0x00ff00, 0x0000ff, 0x224466, 0x808080, 0xffffff]) {
		assert.equal(ddWasm.wasmDdCodecFromRgb(rgb, pf, null), c.fromRgb(rgb));
	}
	ddWasm.setDirectDrawWasmEnabled(false);
});

test('codec parity: 24bpp and 32bpp XRGB and custom BGR mask', () => {
	for (const pf of [
		dd.ddPixelFormatForBpp(24),
		dd.ddPixelFormatForBpp(32),
		{ bpp: 32, rMask: 0x0000ff, gMask: 0x00ff00, bMask: 0xff0000 },
	]) {
		const c = new dd.DdPixelCodec(pf, null);
		ddWasm.setDirectDrawWasmEnabled(true);
		for (const v of [0x00000000, 0xff112233, 0x00ff0000, 0x0000ff00, 0x000000ff, 0xdeadbeef]) {
			assert.equal(ddWasm.wasmDdCodecToRgb(v, pf, null), c.toRgb(v));
		}
		for (const rgb of [0x000000, 0xff0000, 0x00ff00, 0x0000ff, 0x336699, 0xffffff]) {
			assert.equal(ddWasm.wasmDdCodecFromRgb(rgb, pf, null), c.fromRgb(rgb));
		}
		ddWasm.setDirectDrawWasmEnabled(false);
	}
});

// Cases 10-13: ddFill parity across 8, 16, 24, 32 bpp
test('ddFill parity: 8bpp partial clipped rect', () => {
	compareFill('fill-8bpp', () => ({
		dst: surface(0x200, 10, 6, 8),
		rect: { left: -2, top: 1, right: 8, bottom: 9 },
		raw: 0x5c,
	}));
});

test('ddFill parity: 16bpp full rect', () => {
	compareFill('fill-16bpp', () => ({
		dst: surface(0x200, 8, 5, 16),
		rect: { left: 0, top: 0, right: 8, bottom: 5 },
		raw: 0xf81f,
	}));
});

test('ddFill parity: 24bpp sub-rect', () => {
	compareFill('fill-24bpp', () => ({
		dst: surface(0x200, 7, 5, 24),
		rect: { left: 2, top: 1, right: 6, bottom: 4 },
		raw: 0x123456,
	}));
});

test('ddFill parity: 32bpp out-of-bounds returns null', () => {
	compareFill('fill-32bpp-oob', () => ({
		dst: surface(0x200, 8, 4, 32),
		rect: { left: 10, top: 10, right: 12, bottom: 12 },
		raw: 0xaabbccdd,
	}));
});

// Cases 14-24: ddBlit parity across fast paths, overlaps, color keys, mirrors, stretches, and format conversions
test('ddBlit parity: unscaled 16bpp copy', () => {
	compareBlit('blit-16-unscaled', (mem) => {
		const src = surface(0x100, 8, 6, 16);
		const dst = surface(0x1000, 8, 6, 16);
		fillPattern(mem, src);
		fillPattern(mem, dst);
		return { dst, src, dstRect: { left: 0, top: 0, right: 8, bottom: 6 }, srcRect: { left: 0, top: 0, right: 8, bottom: 6 }, clip: { left: 0, top: 0, right: 8, bottom: 6 } };
	});
});

test('ddBlit parity: unscaled 32bpp copy with src color key range', () => {
	compareBlit('blit-32-srckey-range', (mem) => {
		const src = surface(0x100, 6, 4, 32);
		const dst = surface(0x1000, 8, 6, 32);
		fillPattern(mem, src);
		fillPattern(mem, dst);
		const lo = mem.u32[src.pixelAddr / 4 + 1] & 0xffffff;
		const hi = mem.u32[src.pixelAddr / 4 + 3] & 0xffffff;
		return {
			dst, src,
			dstRect: { left: 1, top: 1, right: 7, bottom: 5 },
			srcRect: { left: 0, top: 0, right: 6, bottom: 4 },
			clip: { left: 0, top: 0, right: 8, bottom: 6 },
			opts: { srcKey: { lo: Math.min(lo, hi), hi: Math.max(lo, hi) } },
		};
	});
});

test('ddBlit parity: self-overlapping 32bpp downward blit (no key)', () => {
	compareBlit('blit-32-self-overlap-down', (mem) => {
		const s = surface(0x400, 8, 8, 32);
		fillPattern(mem, s);
		return {
			dst: s, src: s,
			dstRect: { left: 1, top: 2, right: 6, bottom: 7 },
			srcRect: { left: 0, top: 0, right: 5, bottom: 5 },
			clip: { left: 0, top: 0, right: 8, bottom: 8 },
		};
	});
});

test('ddBlit parity: self-overlapping 16bpp downward blit with src color key', () => {
	compareBlit('blit-16-self-overlap-key', (mem) => {
		const s = surface(0x400, 8, 8, 16);
		fillPattern(mem, s);
		const k = mem.u16[s.pixelAddr / 2 + 2];
		return {
			dst: s, src: s,
			dstRect: { left: 2, top: 1, right: 7, bottom: 6 },
			srcRect: { left: 0, top: 0, right: 5, bottom: 5 },
			clip: { left: 0, top: 0, right: 8, bottom: 8 },
			opts: { srcKey: { lo: k, hi: k } },
		};
	});
});

test('ddBlit parity: 16bpp to 32bpp 2x stretch', () => {
	compareBlit('blit-16-to-32-stretch', (mem) => {
		const src = surface(0x100, 4, 3, 16);
		const dst = surface(0x1000, 8, 6, 32);
		fillPattern(mem, src);
		return {
			dst, src,
			dstRect: { left: 0, top: 0, right: 8, bottom: 6 },
			srcRect: { left: 0, top: 0, right: 4, bottom: 3 },
			clip: { left: 0, top: 0, right: 8, bottom: 6 },
		};
	});
});

test('ddBlit parity: 32bpp to 16bpp shrink with mirrorX and mirrorY', () => {
	compareBlit('blit-32-to-16-shrink-mirror', (mem) => {
		const src = surface(0x100, 8, 6, 32);
		const dst = surface(0x1000, 5, 4, 16);
		fillPattern(mem, src);
		return {
			dst, src,
			dstRect: { left: 0, top: 0, right: 5, bottom: 4 },
			srcRect: { left: 0, top: 0, right: 8, bottom: 6 },
			clip: { left: 0, top: 0, right: 5, bottom: 4 },
			opts: { mirrorX: true, mirrorY: true },
		};
	});
});

test('ddBlit parity: 8bpp paletted to 32bpp conversion', () => {
	compareBlit('blit-8pal-to-32', (mem) => {
		const pal = makeTestPalette();
		const src = surface(0x100, 6, 4, 8, pal);
		const dst = surface(0x1000, 6, 4, 32);
		fillPattern(mem, src);
		return {
			dst, src,
			dstRect: { left: 0, top: 0, right: 6, bottom: 4 },
			srcRect: { left: 0, top: 0, right: 6, bottom: 4 },
			clip: { left: 0, top: 0, right: 6, bottom: 4 },
		};
	});
});

test('ddBlit parity: 32bpp to 8bpp paletted conversion', () => {
	compareBlit('blit-32-to-8pal', (mem) => {
		const pal = makeTestPalette();
		const src = surface(0x100, 4, 3, 32);
		const dst = surface(0x1000, 4, 3, 8, pal);
		fillPattern(mem, src);
		return {
			dst, src,
			dstRect: { left: 0, top: 0, right: 4, bottom: 3 },
			srcRect: { left: 0, top: 0, right: 4, bottom: 3 },
			clip: { left: 0, top: 0, right: 4, bottom: 3 },
		};
	});
});

test('ddBlit parity: 24bpp unscaled copy with dest color key', () => {
	compareBlit('blit-24-destkey', (mem) => {
		const src = surface(0x100, 5, 4, 24);
		const dst = surface(0x1000, 5, 4, 24);
		fillPattern(mem, src);
		dd.ddFill(mem, dst, { left: 0, top: 0, right: 5, bottom: 4 }, 0x112233);
		dd.ddFill(mem, dst, { left: 1, top: 1, right: 4, bottom: 3 }, 0x445566);
		return {
			dst, src,
			dstRect: { left: 0, top: 0, right: 5, bottom: 4 },
			srcRect: { left: 0, top: 0, right: 5, bottom: 4 },
			clip: { left: 0, top: 0, right: 5, bottom: 4 },
			opts: { destKey: { lo: 0x445566, hi: 0x445566 } },
		};
	});
});

test('ddBlit parity: clip rect smaller than dstRect with negative src offset', () => {
	compareBlit('blit-clip-neg-src', (mem) => {
		const src = surface(0x100, 4, 4, 32);
		const dst = surface(0x1000, 8, 8, 32);
		fillPattern(mem, src);
		fillPattern(mem, dst);
		return {
			dst, src,
			dstRect: { left: 1, top: 1, right: 7, bottom: 7 },
			srcRect: { left: -1, top: -1, right: 5, bottom: 5 },
			clip: { left: 2, top: 2, right: 6, bottom: 6 },
		};
	});
});

test('ddBlit parity: empty/degenerate rects return null', () => {
	compareBlit('blit-degenerate', (mem) => {
		const src = surface(0x100, 4, 4, 32);
		const dst = surface(0x1000, 4, 4, 32);
		fillPattern(mem, src);
		return {
			dst, src,
			dstRect: { left: 2, top: 2, right: 2, bottom: 4 },
			srcRect: { left: 0, top: 0, right: 4, bottom: 4 },
			clip: { left: 0, top: 0, right: 4, bottom: 4 },
		};
	});
});

test('ddBlit parity: unaligned 16bpp surface address falls back to byte path', () => {
	compareBlit('blit-16-unaligned', (mem) => {
		const src = surface(0x101, 4, 3, 16, null, 9);
		const dst = surface(0x1003, 4, 3, 16, null, 9);
		fillPattern(mem, src);
		fillPattern(mem, dst);
		return {
			dst, src,
			dstRect: { left: 0, top: 0, right: 4, bottom: 3 },
			srcRect: { left: 0, top: 0, right: 4, bottom: 3 },
			clip: { left: 0, top: 0, right: 4, bottom: 3 },
		};
	});
});
