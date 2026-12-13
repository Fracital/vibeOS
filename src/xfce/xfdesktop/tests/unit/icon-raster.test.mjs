import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyIconState, applySymbolicRecolor, pixbufSurface, rasterIconUrl, decodeIconRaster, scalePixbufTwoStage } from '../../icon-raster.ts';
import { encodePixbufPng } from '../../../../vgtk/theme/pixbufPng.ts';

test('all eight state flag combinations match host Cairo ARGB32, including self masks', () => {
	const fixture = JSON.parse(readFileSync('src/xfce/xfdesktop/tests/unit/fixtures/icon-state-cairo.json', 'utf8'));
	for (const c of fixture.cases) {
		const dest = Uint32Array.from(c.input);
		applyIconState(dest, 8, { insensitive: !!(c.flags & 1), selected: !!(c.flags & 2), prelit: !!(c.flags & 4) }, [.42,.51,.61,.8], [.12,.4,.8,1]);
		assert.deepEqual([...dest], c.expected, 'flags ' + c.flags);
	}
});
test('lucent floors alpha before GDK premultiplication', () => {
	const pix = {width: 2, height: 1, hasAlpha: true, data: Uint8Array.of(200,100,50,129,255,128,0,255)};
	assert.deepEqual([...pixbufSurface(pix, 2, 1, .65)], [0x53412110,0xa5a55300]);
});
test('actual PNG raster encodes physical dimensions and preserves opaque colors', async () => {
	const pix = {width: 2,height: 1,hasAlpha: true,data: Uint8Array.of(200,100,50,255,200,100,50,255)};
	const decoded = await decodeIconRaster(await encodePixbufPng(pix));
	assert.deepEqual(decoded.data,pix.data);
	const url = await rasterIconUrl(decoded,{url:'test',width:2,height:1,deviceScale:2,opacity:1,effects:{insensitive:false,selected:false,prelit:false}},[0,0,0,1],[0,0,0,1]);
	const result = await decodeIconRaster(Buffer.from(url.split(',')[1],'base64'));
	assert.equal(result.width,4); assert.equal(result.height,2);
	assert.deepEqual([...result.data],Array.from({length:8},()=>[200,100,50,255]).flat());
});
test('two-stage thumbnail scaling executes stage1 before final scale', () => {
	const data = new Uint8Array(8 * 4 * 4);
	for (let i = 0; i < 8 * 4; i++) {
		data[i * 4] = 180; data[i * 4 + 1] = 120; data[i * 4 + 2] = 60; data[i * 4 + 3] = 255;
	}
	const src = { width: 8, height: 4, hasAlpha: true, data };
	const out = scalePixbufTwoStage(src, 2, 1, { width: 4, height: 2 });
	assert.equal(out.width, 2);
	assert.equal(out.height, 1);
	assert.equal(out.data[0], 180);
	assert.equal(out.data[3], 255);
});
test('symbolic icon compositing recolors monochrome alpha with theme foreground', () => {
	const dest = Uint32Array.of(0xff000000, 0x00000000);
	applySymbolicRecolor(dest, 2, [0.2, 0.4, 0.8, 1]);
	assert.equal(dest[1], 0);
	assert.equal((dest[0] >>> 24) & 255, 255);
	assert.ok(((dest[0] >>> 16) & 255) > 40 && ((dest[0] >>> 16) & 255) < 60);
	assert.ok((dest[0] & 255) > 195 && (dest[0] & 255) < 215);
});
