import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyIconState, pixbufSurface, rasterIconUrl, decodeIconRaster } from '../../icon-raster.ts';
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
