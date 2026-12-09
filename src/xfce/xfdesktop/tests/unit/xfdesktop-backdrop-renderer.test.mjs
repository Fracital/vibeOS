import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createSolid, generateCanvas, gdkCairoSurfaceCreateFromPixbuf, gdkPixbufComposite, GdkPixbufLoader, xfdesktopBackdropRender } from '../../backdrop/xfdesktop-backdrop-renderer.ts';
import { XfdesktopBackdropMedia, XfdesktopBackdropMediaKind } from '../../backdrop/xfdesktop-backdrop-media.ts';
import { backdropSurfaceImageData } from '../../backdrop/view.ts';
import { ColorStyle, ImageStyle, G_IO_ERROR, G_IO_ERROR_CANCELLED } from '../../backdrop/types.ts';

// Expectations come from a host oracle: the reference renderer's functions
// built against GdkPixbuf 2.42 and cairo 1.18 with Emscripten musl rand_r
// (oracle/render-oracle.c in the backdrop scratch tree). Each case is
// [color style, color pair, image style, png, width, height, cairo format,
// callback width, callback height, sha256 prefix of the RGBA surface bytes].
const fixture = JSON.parse(readFileSync('src/xfce/xfdesktop/tests/unit/xfdesktop-backdrop-renderer.fixture.json', 'utf8'));
const files = new Map(Object.entries(fixture.pngs).map(([name, b64]) => ['/oracle/' + name, new Uint8Array(Buffer.from(b64, 'base64'))]));
const io = { fs: { readFile: async path => { const bytes = files.get(path); if (!bytes) throw Object.assign(Error('No such file'), { gioDomain: 'g-io-error-quark', gioCode: 1 }); return bytes; } } };

function render(colorStyle, c1, c2, imageStyle, file, w, h, signal = new AbortController().signal) {
	return new Promise(resolve => xfdesktopBackdropRender(signal, colorStyle, c1, c2, imageStyle, file, w, h,
		(bmedia, width, height, error, data) => resolve({ bmedia, width, height, error, data }), 'user-data', io));
}

test('renderer output matches the GdkPixbuf and cairo oracle byte for byte', async () => {
	let pixels = 0;
	for (const [cs, ci, is, image, w, h, format, cw, ch, sha] of fixture.cases) {
		const [c1, c2] = fixture.colors[ci];
		const result = await render(cs, c1, c2, is, '/oracle/' + image, w, h);
		const surface = result.bmedia.getImageSurface();
		const label = JSON.stringify([cs, ci, is, image, w, h]);
		assert.equal(surface.format, format, label);
		assert.deepEqual([result.width, result.height], [cw, ch], label);
		assert.equal(createHash('sha256').update(surface.data).digest('hex').slice(0, 24), sha, label);
		assert.equal(result.data, 'user-data');
		pixels += w * h;
	}
	assert.equal(fixture.cases.length, 450);
	assert.equal(pixels, 24600);
});

test('create_solid quantizes through cairo shorts and unpremultiplies like gdk_pixbuf_get_from_surface', () => {
	assert.deepEqual([...createSolid([0.2, 0.4, 0.6, 1], 1, 1).data], [51, 102, 153, 255]);
	// oracle surface bytes after the gdk_cairo_surface_create_from_pixbuf round trip
	const surface = color => [...gdkCairoSurfaceCreateFromPixbuf(createSolid(color, 1, 1)).data];
	assert.deepEqual(surface([0.5, 0.4, 0.6, 0.5]), [64, 51, 76, 128]);
	assert.deepEqual(surface([1.3, -0.2, 0.5, 0.1]), [25, 0, 12, 25]);
	assert.deepEqual([...generateCanvas(ColorStyle.Transparent, [1, 0, 0, 1], [0, 0, 0, 1], 1, 1).data], [0, 0, 0, 0]);
	const gradient = generateCanvas(ColorStyle.HorizGradient, [0, 0, 0, 1], [1, 1, 1, 1], 3, 1);
	assert.equal(gradient.hasAlpha, false);
	assert.equal(gdkCairoSurfaceCreateFromPixbuf(gradient).format, 'rgb24');
	assert.deepEqual([...gdkCairoSurfaceCreateFromPixbuf({ width: 1, height: 1, hasAlpha: true, data: Uint8Array.of(200, 100, 50, 128) }).data], [100, 50, 25, 128]);
});

test('composite keeps the g_return_if_fail bounds and rejects the unreachable rotated scale', () => {
	const dest = createSolid([0, 0, 0, 1], 2, 2);
	const src = { width: 1, height: 1, hasAlpha: false, data: Uint8Array.of(9, 8, 7, 255) };
	const errors = [];
	const original = console.error;
	console.error = message => errors.push(message);
	try {
		gdkPixbufComposite(src, dest, 1, 0, 2, 1, 0, 0, 1, 1, 'nearest', 255);
	} finally {
		console.error = original;
	}
	assert.match(errors[0], /dest_x >= 0 && dest_x \+ dest_width <= dest->width/);
	assert.deepEqual([...dest.data.subarray(0, 4)], [0, 0, 0, 255]);
	assert.throws(() => gdkPixbufComposite(src, dest, 0, 0, 1, 1, 0, 0, 2, 2, 'bilinear', 255), /not translated/);
});

test('loader sniffs the header, emits size-prepared and closes on an unknown format', async () => {
	const loader = new GdkPixbufLoader();
	const events = [];
	loader.connect('size-prepared', (_l, w, h) => { events.push(['size', w, h]); loader.setSize(3, 2); });
	loader.connect('closed', () => events.push(['closed']));
	assert.equal(loader.write(files.get('/oracle/rgb-7x5.png')), true);
	assert.equal(await loader.close(), true);
	assert.deepEqual(events, [['size', 7, 5], ['closed']]);
	assert.deepEqual([loader.getPixbuf().width, loader.getPixbuf().height], [3, 2]);
	const bad = new GdkPixbufLoader();
	let closed = 0;
	bad.connect('closed', () => closed++);
	assert.equal(bad.write(new Uint8Array(5000)), false);
	await bad.close();
	assert.equal(closed, 1);
	assert.equal(bad.getPixbuf(), null);
	assert.equal(bad.error.message, 'Unrecognized image file format');
});

test('missing files and cancellation follow image_data_error', async () => {
	const missing = await render(ColorStyle.Solid, [0.2, 0.4, 0.6, 1], [0, 0, 0, 1], ImageStyle.Zoomed, '/oracle/missing.png', 2, 1);
	assert.equal(missing.error.code, 1);
	assert.deepEqual([missing.width, missing.height], [2, 1]);
	assert.deepEqual([...missing.bmedia.getImageSurface().data.subarray(0, 4)], [51, 102, 153, 255]);
	const controller = new AbortController();
	const pending = render(ColorStyle.Solid, [0.2, 0.4, 0.6, 1], [0, 0, 0, 1], ImageStyle.Zoomed, '/oracle/rgb-7x5.png', 2, 1, controller.signal);
	controller.abort();
	const cancelled = await pending;
	assert.equal(cancelled.bmedia, null);
	assert.deepEqual([cancelled.width, cancelled.height], [-1, -1]);
	assert.ok(cancelled.error.matches(G_IO_ERROR, G_IO_ERROR_CANCELLED));
	const none = await render(ColorStyle.Invalid, [0.2, 0.4, 0.6, 1], [0, 0, 0, 1], ImageStyle.None, null, 1, 1);
	assert.deepEqual([...none.bmedia.getImageSurface().data], [51, 102, 153, 255]);
});

test('backdrop media compares image surfaces by identity', () => {
	const surface = { format: 'rgb24', width: 1, height: 1, data: new Uint8ClampedArray(4) };
	const a = XfdesktopBackdropMedia.newFromImage(surface);
	assert.equal(a.getKind(), XfdesktopBackdropMediaKind.Image);
	assert.equal(XfdesktopBackdropMedia.equal(a, XfdesktopBackdropMedia.newFromImage(surface)), true);
	assert.equal(XfdesktopBackdropMedia.equal(a, XfdesktopBackdropMedia.newFromImage({ ...surface })), false);
	assert.equal(XfdesktopBackdropMedia.equal(null, null), true);
	assert.equal(XfdesktopBackdropMedia.equal(a, null), false);
	a.dispose();
	assert.equal(a.getImageSurface(), null);
});

test('view converts a premultiplied surface region to straight RGBA', () => {
	const surface = { format: 'argb32', width: 2, height: 1, data: Uint8ClampedArray.of(100, 50, 25, 128, 1, 2, 3, 255) };
	assert.deepEqual([...backdropSurfaceImageData(surface, { x: 0, y: 0, width: 2, height: 1 })], [199, 100, 50, 128, 1, 2, 3, 255]);
	assert.deepEqual([...backdropSurfaceImageData(surface, { x: 1, y: 0, width: 2, height: 1 })], [1, 2, 3, 255, 0, 0, 0, 0]);
	assert.deepEqual([...backdropSurfaceImageData({ ...surface, format: 'rgb24' }, { x: 0, y: 0, width: 1, height: 1 })], [100, 50, 25, 255]);
});

test('loader sniffs and decodes JPEG, WebP, and GIF through createImageBitmap + OffscreenCanvas', async () => {
	const origCreateImageBitmap = globalThis.createImageBitmap;
	const origOffscreenCanvas = globalThis.OffscreenCanvas;
	const seenMimes = [];
	globalThis.createImageBitmap = async blob => {
		seenMimes.push(blob.type);
		return { width: 2, height: 1, close() {} };
	};
	globalThis.OffscreenCanvas = class {
		constructor(w, h) { this.width = w; this.height = h; }
		getContext() {
			return {
				drawImage() {},
				getImageData: () => ({ data: new Uint8ClampedArray([10, 20, 30, 255, 40, 50, 60, 255]) }),
			};
		}
	};
	try {
		const samples = [
			['image/jpeg', Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0, 16)],
			['image/webp', Uint8Array.of(0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50)],
			['image/gif', Uint8Array.of(0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0)],
		];
		for (const [mime, bytes] of samples) {
			const loader = new GdkPixbufLoader();
			assert.equal(loader.write(bytes), true, mime);
			assert.equal(await loader.close(), true, mime);
			const pb = loader.getPixbuf();
			assert.ok(pb, mime);
			assert.equal(pb.width, 2, mime);
			assert.equal(pb.height, 1, mime);
			assert.equal(pb.hasAlpha, mime !== 'image/jpeg', mime);
			assert.deepEqual([...pb.data], [10, 20, 30, 255, 40, 50, 60, 255], mime);
		}
		assert.deepEqual(seenMimes, ['image/jpeg', 'image/webp', 'image/gif']);
	} finally {
		globalThis.createImageBitmap = origCreateImageBitmap;
		globalThis.OffscreenCanvas = origOffscreenCanvas;
	}
});
