// gdk-pixbuf 2.42 savers for the screenshot pixbuf. A screen capture is an
// RGB pixbuf with no alpha (gdk_pixbuf_get_from_window on the root), so PNG
// is colour type 2 unless a pixel is translucent; BMP follows io-bmp.c.
const crcTable = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
})();
function crc32(bytes: Uint8Array): number {
	let c = 0xffffffff;
	for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array): Uint8Array {
	const out = new Uint8Array(12 + data.length), view = new DataView(out.buffer);
	view.setUint32(0, data.length);
	for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
	out.set(data, 8);
	view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
	return out;
}
export function hasTranslucency(rgba: Uint8ClampedArray): boolean {
	for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) return true;
	return false;
}
// deflate: a zlib stream compressor (CompressionStream('deflate') in the page)
export async function encodePng(rgba: Uint8ClampedArray, width: number, height: number, deflate: (raw: Uint8Array) => Promise<Uint8Array>): Promise<Uint8Array> {
	const alpha = hasTranslucency(rgba), channels = alpha ? 4 : 3, stride = width * channels + 1;
	const raw = new Uint8Array(stride * height);
	for (let y = 0; y < height; y++) {
		raw[y * stride] = 0;
		for (let x = 0; x < width; x++) {
			const from = (y * width + x) * 4, to = y * stride + 1 + x * channels;
			raw[to] = rgba[from]; raw[to + 1] = rgba[from + 1]; raw[to + 2] = rgba[from + 2];
			if (alpha) raw[to + 3] = rgba[from + 3];
		}
	}
	const ihdr = new Uint8Array(13), view = new DataView(ihdr.buffer);
	view.setUint32(0, width); view.setUint32(4, height);
	ihdr.set([8, alpha ? 6 : 2, 0, 0, 0], 8);
	const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', await deflate(raw)), chunk('IEND', new Uint8Array())];
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const part of parts) { out.set(part, at); at += part.length; }
	return out;
}
// io-bmp.c gdk_pixbuf__bmp_image_save_to_callback: 24-bit BI_RGB, bottom-up,
// alpha dropped without compositing.
export function encodeBmp(rgba: Uint8ClampedArray, width: number, height: number): Uint8Array {
	const stride = (width * 3 + 3) & ~3, size = stride * height;
	const out = new Uint8Array(54 + size), view = new DataView(out.buffer);
	out.set([66, 77]); view.setUint32(2, size + 54, true); view.setUint32(10, 54, true);
	view.setUint32(14, 40, true); view.setUint32(18, width, true); view.setUint32(22, height, true);
	view.setUint16(26, 1, true); view.setUint16(28, 24, true); view.setUint32(34, size, true);
	for (let y = 0; y < height; y++) {
		const src = (height - 1 - y) * width * 4, dst = 54 + y * stride;
		for (let x = 0; x < width; x++) {
			out[dst + x * 3] = rgba[src + x * 4 + 2];
			out[dst + x * 3 + 1] = rgba[src + x * 4 + 1];
			out[dst + x * 3 + 2] = rgba[src + x * 4];
		}
	}
	return out;
}
