import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
	buildCssTransform,
	clampPan,
	computeBestFitScale,
	createImageBlob,
	createSlideshowController,
	formatAspectRatio,
	formatFileSize,
	getImageMimeType,
	getRotatedDimensions,
	isImageFileName,
	loadImageFile,
	MAX_ZOOM,
	MIN_ZOOM,
	naturalCompare,
	nextIndex,
	parseImageMetadata,
	prevIndex,
	rotateClockwise,
	rotateCounterClockwise,
	scanImageDirectory,
	toSafeUint8Array,
	zoomAtPoint,
	zoomStep,
} from './ristretto.ts';

function makePngHeader(width, height, bitDepth = 8) {
	const bytes = new Uint8Array(26);
	bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
	const view = new DataView(bytes.buffer);
	view.setUint32(8, 13, false);
	bytes.set([0x49, 0x48, 0x44, 0x52], 12); // IHDR
	view.setUint32(16, width, false);
	view.setUint32(20, height, false);
	bytes[24] = bitDepth;
	return bytes;
}

function makeGifHeader(width, height) {
	const bytes = new Uint8Array(10);
	bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0); // GIF89a
	const view = new DataView(bytes.buffer);
	view.setUint16(6, width, true);
	view.setUint16(8, height, true);
	return bytes;
}

function makeBmpHeader(width, height) {
	const bytes = new Uint8Array(26);
	bytes[0] = 0x42;
	bytes[1] = 0x4d;
	const view = new DataView(bytes.buffer);
	view.setInt32(18, width, true);
	view.setInt32(22, height, true);
	return bytes;
}

function makeWebpVp8x(width, height) {
	const bytes = new Uint8Array(30);
	bytes.set(new TextEncoder().encode('RIFF'), 0);
	bytes.set(new TextEncoder().encode('WEBP'), 8);
	bytes.set(new TextEncoder().encode('VP8X'), 12);
	const wMinus1 = width - 1;
	const hMinus1 = height - 1;
	bytes[24] = wMinus1 & 0xff;
	bytes[25] = (wMinus1 >> 8) & 0xff;
	bytes[26] = (wMinus1 >> 16) & 0xff;
	bytes[27] = hMinus1 & 0xff;
	bytes[28] = (hMinus1 >> 8) & 0xff;
	bytes[29] = (hMinus1 >> 16) & 0xff;
	return bytes;
}

function makeJpegWithExif(width, height) {
	// Build a minimal valid TIFF little-endian EXIF payload with IFD0 + ExifIFD
	const tiff = new Uint8Array(200);
	const tv = new DataView(tiff.buffer);
	// Header: 'II', 42, IFD0 offset = 8
	tiff[0] = 0x49;
	tiff[1] = 0x49;
	tv.setUint16(2, 42, true);
	tv.setUint32(4, 8, true);

	// IFD0 at offset 8: 4 entries (Make, Model, Orientation, ExifIFDPointer)
	const ifd0 = 8;
	tv.setUint16(ifd0, 4, true);
	const writeEntry = (base, index, tag, type, count, value) => {
		const off = base + 2 + index * 12;
		tv.setUint16(off, tag, true);
		tv.setUint16(off + 2, type, true);
		tv.setUint32(off + 4, count, true);
		tv.setUint32(off + 8, value, true);
	};

	const makeStr = 'Fujifilm\0';
	const makeOff = 80;
	tiff.set(new TextEncoder().encode(makeStr), makeOff);

	const modelStr = 'X-T5\0';
	const modelOff = 96;
	tiff.set(new TextEncoder().encode(modelStr), modelOff);

	const exifIfdOff = 112;
	writeEntry(ifd0, 0, 0x010f, 2, makeStr.length, makeOff);
	writeEntry(ifd0, 1, 0x0110, 2, modelStr.length, modelOff);
	writeEntry(ifd0, 2, 0x0112, 3, 1, 6); // Orientation = 6
	writeEntry(ifd0, 3, 0x8769, 4, 1, exifIfdOff);

	// ExifIFD at 112: 3 entries (ISO, ExposureTime, FNumber)
	tv.setUint16(exifIfdOff, 3, true);
	const expOff = 160;
	tv.setUint32(expOff, 1, true);
	tv.setUint32(expOff + 4, 250, true); // 1/250 s

	const fnumOff = 168;
	tv.setUint32(fnumOff, 28, true);
	tv.setUint32(fnumOff + 4, 10, true); // f/2.8

	writeEntry(exifIfdOff, 0, 0x8827, 3, 1, 400); // ISO 400
	writeEntry(exifIfdOff, 1, 0x829a, 5, 1, expOff);
	writeEntry(exifIfdOff, 2, 0x829d, 5, 1, fnumOff);

	// APP1 segment: FF E1 <len> "Exif\0\0" <tiff>
	const app1Len = 2 + 6 + tiff.length;
	// SOF0 segment: FF C0 <len=11> <prec=8> <height:2> <width:2> <comp=3> ...
	const sof0Len = 11;
	const total = 2 + 2 + app1Len + 2 + sof0Len + 2;
	const out = new Uint8Array(total);
	const ov = new DataView(out.buffer);
	let p = 0;
	out[p++] = 0xff;
	out[p++] = 0xd8; // SOI

	out[p++] = 0xff;
	out[p++] = 0xe1; // APP1
	ov.setUint16(p, app1Len, false);
	p += 2;
	out.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], p);
	p += 6;
	out.set(tiff, p);
	p += tiff.length;

	out[p++] = 0xff;
	out[p++] = 0xc0; // SOF0
	ov.setUint16(p, sof0Len, false);
	p += 2;
	out[p++] = 8;
	ov.setUint16(p, height, false);
	p += 2;
	ov.setUint16(p, width, false);
	p += 2;
	p += 4;

	out[p++] = 0xff;
	out[p++] = 0xd9; // EOI
	return out;
}

function createMockVfs(filesMap, dirsMap) {
	return {
		async readdir(path) {
			const list = dirsMap.get(path);
			if (!list) throw new Error(`ENOENT: ${path}`);
			return [...list];
		},
		async stat(path) {
			if (dirsMap.has(path)) {
				return { isFile: false, isDirectory: true, size: 0, mtimeMs: 1700000000000 };
			}
			const entry = filesMap.get(path);
			if (!entry) throw new Error(`ENOENT: ${path}`);
			return {
				isFile: true,
				isDirectory: false,
				size: entry.bytes.byteLength,
				mtimeMs: entry.mtimeMs ?? 1700000000000,
			};
		},
		async readFile(path) {
			const entry = filesMap.get(path);
			if (!entry) throw new Error(`ENOENT: ${path}`);
			return entry.bytes;
		},
		async writeFile(path, data) {
			const bytes = data instanceof Uint8Array ? data : new TextEncoder().encode(data);
			filesMap.set(path, { bytes, mtimeMs: Date.now() });
		},
		async unlink(path) {
			filesMap.delete(path);
		},
	};
}

test('image extension detection, MIME lookup, and natural filename sorting', () => {
	assert.equal(isImageFileName('photo.JPG'), true);
	assert.equal(isImageFileName('diagram.svg'), true);
	assert.equal(isImageFileName('hero.avif'), true);
	assert.equal(isImageFileName('notes.txt'), false);
	assert.equal(isImageFileName('.hidden'), false);
	assert.equal(getImageMimeType('/home/user/pic.webp'), 'image/webp');
	assert.equal(getImageMimeType('icon.ico'), 'image/x-icon');

	const names = ['img10.png', 'img2.png', 'img1.png', 'IMG20.png', 'alpha.jpg'];
	names.sort(naturalCompare);
	assert.deepEqual(names, ['alpha.jpg', 'img1.png', 'img2.png', 'img10.png', 'IMG20.png']);
});

test('scanImageDirectory filters non-images, dotfiles, and directories and sorts naturally', async () => {
	const files = new Map([
		['/home/user/Pictures/photo10.png', { bytes: makePngHeader(1920, 1080), mtimeMs: 1000 }],
		['/home/user/Pictures/photo2.jpg', { bytes: makeJpegWithExif(1200, 800), mtimeMs: 2000 }],
		['/home/user/Pictures/photo1.webp', { bytes: makeWebpVp8x(640, 480), mtimeMs: 3000 }],
		['/home/user/Pictures/.secret.png', { bytes: makePngHeader(10, 10), mtimeMs: 4000 }],
		['/home/user/Pictures/readme.txt', { bytes: new TextEncoder().encode('hello'), mtimeMs: 5000 }],
	]);
	const dirs = new Map([
		[
			'/home/user/Pictures',
			['photo10.png', 'photo2.jpg', 'photo1.webp', '.secret.png', 'readme.txt', 'Subfolder'],
		],
		['/home/user/Pictures/Subfolder', []],
	]);
	const fs = createMockVfs(files, dirs);

	const scanned = await scanImageDirectory(fs, '/home/user/Pictures');
	assert.deepEqual(
		scanned.map((e) => e.name),
		['photo1.webp', 'photo2.jpg', 'photo10.png']
	);
	assert.equal(scanned[0].mimeType, 'image/webp');
	assert.equal(scanned[1].mimeType, 'image/jpeg');
	assert.equal(scanned[2].mimeType, 'image/png');
});

test('parseImageMetadata extracts dimensions and EXIF across formats', () => {
	const png = parseImageMetadata(makePngHeader(1920, 1080, 8));
	assert.equal(png.format, 'PNG');
	assert.equal(png.width, 1920);
	assert.equal(png.height, 1080);
	assert.equal(png.bitDepth, 8);

	const gif = parseImageMetadata(makeGifHeader(320, 240));
	assert.equal(gif.format, 'GIF');
	assert.equal(gif.width, 320);
	assert.equal(gif.height, 240);

	const bmp = parseImageMetadata(makeBmpHeader(800, -600));
	assert.equal(bmp.format, 'BMP');
	assert.equal(bmp.width, 800);
	assert.equal(bmp.height, 600);

	const webp = parseImageMetadata(makeWebpVp8x(1280, 720));
	assert.equal(webp.format, 'WebP');
	assert.equal(webp.width, 1280);
	assert.equal(webp.height, 720);

	const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 256"></svg>');
	const svg = parseImageMetadata(svgBytes, 'image/svg+xml');
	assert.equal(svg.format, 'SVG');
	assert.equal(svg.width, 512);
	assert.equal(svg.height, 256);

	const jpeg = parseImageMetadata(makeJpegWithExif(4000, 3000));
	assert.equal(jpeg.format, 'JPEG');
	assert.equal(jpeg.width, 4000);
	assert.equal(jpeg.height, 3000);
	assert.ok(jpeg.exif);
	assert.equal(jpeg.exif.make, 'Fujifilm');
	assert.equal(jpeg.exif.model, 'X-T5');
	assert.equal(jpeg.exif.orientation, 6);
	assert.equal(jpeg.exif.iso, 400);
	assert.equal(jpeg.exif.exposureTime, '1/250 s');
	assert.equal(jpeg.exif.fNumber, 'f/2.8');
});

test('zoom, fit, pan, rotate, flip, and aspect ratio math', () => {
	assert.deepEqual(getRotatedDimensions(1920, 1080, 0), { width: 1920, height: 1080 });
	assert.deepEqual(getRotatedDimensions(1920, 1080, 90), { width: 1080, height: 1920 });
	assert.deepEqual(getRotatedDimensions(1920, 1080, 270), { width: 1080, height: 1920 });

	// Best fit scales down large images without upscaling small ones by default
	assert.equal(computeBestFitScale(2000, 1000, 1000, 1000, 0), 0.5);
	assert.equal(computeBestFitScale(2000, 1000, 1000, 1000, 90), 0.5);
	assert.equal(computeBestFitScale(400, 300, 1000, 1000, 0, false), 1);
	assert.equal(computeBestFitScale(400, 300, 800, 600, 0, true), 2);

	// Zoom step clamping
	assert.equal(zoomStep(1, 'in'), 1.25);
	assert.equal(zoomStep(1, 'out'), 0.8);
	assert.equal(zoomStep(MAX_ZOOM, 'in'), MAX_ZOOM);
	assert.equal(zoomStep(MIN_ZOOM, 'out'), MIN_ZOOM);

	// Cursor-centered zoom keeps the point under cursor stationary
	const zoomed = zoomAtPoint({ scale: 1, panX: 0, panY: 0 }, 2, 600, 400, 800, 600);
	assert.equal(zoomed.scale, 2);
	assert.equal(zoomed.panX, -200);
	assert.equal(zoomed.panY, -100);

	// Pan clamping centers when smaller than viewport and bounds when larger
	assert.deepEqual(clampPan(50, -30, 400, 300, 1, 0, 800, 600), { panX: 0, panY: 0 });
	assert.deepEqual(clampPan(500, -500, 1000, 800, 1, 0, 800, 600), { panX: 100, panY: -100 });

	// Rotation cycling & CSS transform
	assert.equal(rotateClockwise(270), 0);
	assert.equal(rotateCounterClockwise(0), 270);
	assert.equal(
		buildCssTransform(12.5, -4, 1.5, 90, true, false),
		'translate(12.50px, -4.00px) scale(1.5000) rotate(90deg) scale(-1, 1)'
	);

	// Formatting
	assert.equal(formatAspectRatio(1920, 1080), '16:9 (1.78)');
	assert.equal(formatAspectRatio(800, 600), '4:3 (1.33)');
	assert.equal(formatFileSize(512), '512 B');
	assert.equal(formatFileSize(251187), '245.3 KiB');
});

test('navigation indices and slideshow controller state transitions', () => {
	assert.equal(nextIndex(2, 3, true), 0);
	assert.equal(nextIndex(2, 3, false), 2);
	assert.equal(prevIndex(0, 3, true), 2);
	assert.equal(prevIndex(0, 3, false), 0);
	assert.equal(nextIndex(0, 0, true), -1);

	const states = [];
	let ticks = 0;
	const ctrl = createSlideshowController(
		() => {
			ticks++;
		},
		5,
		(playing) => states.push(playing)
	);
	assert.equal(ctrl.isPlaying(), false);
	assert.equal(ctrl.getTimeoutSeconds(), 5);
	assert.equal(ctrl.toggle(), true);
	assert.equal(ctrl.isPlaying(), true);
	ctrl.setTimeoutSeconds(2);
	assert.equal(ctrl.getTimeoutSeconds(), 2);
	ctrl.pause();
	assert.equal(ctrl.isPlaying(), false);
	assert.deepEqual(states, [true, false]);
	assert.equal(ticks, 0);
	ctrl.dispose();
});

test('loadImageFile reads image bytes, stat metadata, dimensions, and EXIF from VFS', async () => {
	const jpegBytes = makeJpegWithExif(2400, 1600);
	const files = new Map([
		['/home/user/Pictures/sunset.jpg', { bytes: jpegBytes, mtimeMs: 1730000000000 }],
	]);
	const dirs = new Map([['/home/user/Pictures', ['sunset.jpg']]]);
	const fs = createMockVfs(files, dirs);

	const loaded = await loadImageFile(fs, '/home/user/Pictures/sunset.jpg');
	assert.equal(loaded.name, 'sunset.jpg');
	assert.equal(loaded.path, '/home/user/Pictures/sunset.jpg');
	assert.equal(loaded.mimeType, 'image/jpeg');
	assert.equal(loaded.size, jpegBytes.byteLength);
	assert.equal(loaded.mtimeMs, 1730000000000);
	assert.equal(loaded.width, 2400);
	assert.equal(loaded.height, 1600);
	assert.equal(loaded.exif?.make, 'Fujifilm');
	assert.equal(loaded.exif?.iso, 400);
});

test('toSafeUint8Array and createImageBlob copy SharedArrayBuffer-backed bytes into a non-shared Blob', async () => {
	const png = makePngHeader(640, 480);
	const sab = new SharedArrayBuffer(png.byteLength);
	const sharedView = new Uint8Array(sab);
	sharedView.set(png);

	const safe = toSafeUint8Array(sharedView);
	assert.ok(safe.buffer instanceof ArrayBuffer);
	assert.equal(safe.byteLength, png.byteLength);
	assert.deepEqual(Array.from(safe), Array.from(png));

	const blob = createImageBlob(sharedView, 'image/png');
	assert.equal(blob.type, 'image/png');
	assert.equal(blob.size, png.byteLength);
	const roundTrip = new Uint8Array(await blob.arrayBuffer());
	assert.deepEqual(Array.from(roundTrip), Array.from(png));
});

test('loadImageFile preserves raw binary bytes and dimensions for real wallpaper PNG', async () => {
	const diskBytes = new Uint8Array(await readFile(new URL('../../public/wallpapers/vibeOS/SysYA.png', import.meta.url)));
	const wpPath = '/usr/share/backgrounds/xfce/vibeOS/SysYA.png';
	const files = new Map([[wpPath, { bytes: diskBytes, mtimeMs: 1730000000000 }]]);
	const dirs = new Map([['/usr/share/backgrounds/xfce/vibeOS', ['SysYA.png']]]);
	const fs = createMockVfs(files, dirs);

	const loaded = await loadImageFile(fs, wpPath);
	assert.equal(loaded.mimeType, 'image/png');
	assert.equal(loaded.size, diskBytes.byteLength);
	assert.ok(loaded.width > 0 && loaded.height > 0);
	assert.deepEqual(Array.from(loaded.bytes.subarray(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	const blob = createImageBlob(loaded.bytes, loaded.mimeType);
	assert.equal(blob.size, diskBytes.byteLength);
	assert.equal(blob.type, 'image/png');
});
