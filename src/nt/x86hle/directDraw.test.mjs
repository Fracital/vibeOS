import assert from 'node:assert/strict';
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

const { ddBlit, ddFill, ddPixelFormatForBpp, DdPixelCodec } = await import('./directDraw.ts');

function fakeMem(bytes) {
	const buf = new ArrayBuffer(bytes);
	return { u8: new Uint8Array(buf), u16: new Uint16Array(buf), u32: new Uint32Array(buf) };
}

function surface(addr, width, height, bpp) {
	const pf = ddPixelFormatForBpp(bpp);
	return { width, height, pitch: ((width * pf.bpp + 31) >>> 5) << 2, pixelAddr: addr, pf, palette: null };
}

test('565 codec round-trips primaries and expands 5/6-bit channels to full range', () => {
	const c = new DdPixelCodec(ddPixelFormatForBpp(16), null);
	assert.equal(c.fromRgb(0xff0000), 0xf800);
	assert.equal(c.fromRgb(0x00ff00), 0x07e0);
	assert.equal(c.toRgb(0xffff), 0xffffff);
	assert.equal(c.toRgb(0xf800), 0xff0000);
});

test('keyed unscaled 16 bpp blit skips key pixels and clips at the destination edge', () => {
	const mem = fakeMem(1 << 16);
	const src = surface(0x100, 4, 2, 16);
	const dst = surface(0x1000, 4, 4, 16);
	const s16 = (x, y) => (src.pixelAddr + y * src.pitch) / 2 + x;
	const d16 = (x, y) => (dst.pixelAddr + y * dst.pitch) / 2 + x;
	[1, 0, 3, 4, 5, 6, 0, 8].forEach((v, i) => (mem.u16[s16(i % 4, i >> 2)] = v));
	ddFill(mem, dst, { left: 0, top: 0, right: 4, bottom: 4 }, 0x7777);
	const changed = ddBlit(mem, dst, { left: 2, top: 1, right: 6, bottom: 3 }, src, { left: 0, top: 0, right: 4, bottom: 2 }, { left: 0, top: 0, right: 4, bottom: 4 }, { srcKey: { lo: 0, hi: 0 } });
	assert.deepEqual(changed, { left: 2, top: 1, right: 4, bottom: 3 });
	assert.equal(mem.u16[d16(2, 1)], 1);
	assert.equal(mem.u16[d16(3, 1)], 0x7777, 'key colour 0 leaves the destination');
	assert.equal(mem.u16[d16(2, 2)], 5);
	assert.equal(mem.u16[d16(1, 1)], 0x7777, 'nothing left of the destination rect');
});

test('2x stretch with format conversion from 16 to 32 bpp samples nearest pixels', () => {
	const mem = fakeMem(1 << 16);
	const src = surface(0x100, 2, 1, 16);
	const dst = surface(0x1000, 4, 2, 32);
	mem.u16[src.pixelAddr / 2] = 0xf800;
	mem.u16[src.pixelAddr / 2 + 1] = 0x001f;
	ddBlit(mem, dst, { left: 0, top: 0, right: 4, bottom: 2 }, src, { left: 0, top: 0, right: 2, bottom: 1 }, { left: 0, top: 0, right: 4, bottom: 2 });
	const px = (x, y) => mem.u32[(dst.pixelAddr + y * dst.pitch) / 4 + x] & 0xffffff;
	assert.deepEqual([px(0, 0), px(1, 0), px(2, 0), px(3, 1)], [0xff0000, 0xff0000, 0x0000ff, 0x0000ff]);
});

test('mirrored blit reverses the source row', () => {
	const mem = fakeMem(1 << 16);
	const src = surface(0x100, 3, 1, 32);
	const dst = surface(0x1000, 3, 1, 32);
	mem.u32.set([1, 2, 3], src.pixelAddr / 4);
	ddBlit(mem, dst, { left: 0, top: 0, right: 3, bottom: 1 }, src, { left: 0, top: 0, right: 3, bottom: 1 }, { left: 0, top: 0, right: 3, bottom: 1 }, { mirrorX: true });
	assert.deepEqual([...mem.u32.subarray(dst.pixelAddr / 4, dst.pixelAddr / 4 + 3)], [3, 2, 1]);
});
