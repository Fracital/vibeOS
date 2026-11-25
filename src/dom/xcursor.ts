// Xcursor image chunks contain little-endian ARGB pixels. Keep the original
// component values, as in the shipped Kittydog PNG conversion.
export interface CursorImage {
	width: number;
	height: number;
	xhot: number;
	yhot: number;
	rgba: Uint8Array;
}
export function readXcursor(bytes: ArrayBuffer, size: number): CursorImage {
	const data = new DataView(bytes);
	if (data.byteLength < 16 || data.getUint32(0, true) !== 0x72756358)
		throw new Error('Invalid Xcursor header');
	const header = data.getUint32(4, true);
	const count = data.getUint32(12, true);
	if (header < 16 || header + count * 12 > data.byteLength)
		throw new Error('Invalid Xcursor table');
	let offset = -1;
	let distance = Infinity;
	for (let i = 0; i < count; i++) {
		const entry = header + i * 12;
		if (data.getUint32(entry, true) !== 0xfffd0002) continue;
		const delta = Math.abs(data.getUint32(entry + 4, true) - size);
		if (delta < distance) {
			distance = delta;
			offset = data.getUint32(entry + 8, true);
		}
	}
	if (offset < 0 || offset + 36 > data.byteLength) throw new Error('Missing Xcursor image');
	const start = offset + data.getUint32(offset, true);
	const width = data.getUint32(offset + 16, true);
	const height = data.getUint32(offset + 20, true);
	const xhot = data.getUint32(offset + 24, true);
	const yhot = data.getUint32(offset + 28, true);
	if (start < offset + 36 || !width || !height || width > 256 || height > 256 ||
		xhot >= width || yhot >= height || start + width * height * 4 > data.byteLength)
		throw new Error('Invalid Xcursor image');
	const rgba = new Uint8Array(width * height * 4);
	for (let i = 0; i < rgba.length; i += 4) {
		rgba[i] = data.getUint8(start + i + 2);
		rgba[i + 1] = data.getUint8(start + i + 1);
		rgba[i + 2] = data.getUint8(start + i);
		rgba[i + 3] = data.getUint8(start + i + 3);
	}
	return {width, height, xhot, yhot, rgba};
}

export function resizeCursor(image: CursorImage, size: number): CursorImage {
	const {width, height, xhot, yhot, rgba} = image;
	const factor = size / Math.max(width, height);
	const w = Math.max(1, Math.round(width * factor));
	const h = Math.max(1, Math.round(height * factor));
	if (w === width && h === height) return image;
	const result = new Uint8Array(w * h * 4);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const i = (Math.floor(y * height / h) * width + Math.floor(x * width / w)) * 4;
			result.set(rgba.subarray(i, i + 4), (y * w + x) * 4);
		}
	}
	return {
		width: w, height: h, rgba: result,
		xhot: Math.min(w - 1, Math.round(xhot * w / width)),
		yhot: Math.min(h - 1, Math.round(yhot * h / height)),
	};
}

// Encode without a canvas round trip, which would round translucent pixels
// during premultiplication. PNG filter 0 and the browser's zlib stream.
function pngChunk(type: string, data: Uint8Array): Uint8Array {
	const bytes = new Uint8Array(12 + data.length);
	const view = new DataView(bytes.buffer);
	view.setUint32(0, data.length);
	bytes.set(new TextEncoder().encode(type), 4);
	bytes.set(data, 8);
	let crc = 0xffffffff;
	for (const byte of bytes.subarray(4, 8 + data.length)) {
		crc ^= byte;
		for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
	}
	view.setUint32(8 + data.length, (crc ^ 0xffffffff) >>> 0);
	return bytes;
}

export async function cursorPng(image: CursorImage): Promise<string> {
	const {width, height, rgba} = image;
	const header = new Uint8Array(13);
	const view = new DataView(header.buffer);
	view.setUint32(0, width);
	view.setUint32(4, height);
	header[8] = 8;
	header[9] = 6;
	const rows = new Uint8Array((width * 4 + 1) * height);
	for (let y = 0; y < height; y++)
		rows.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
	const compressed = new Uint8Array(await new Response(
		new Blob([rows]).stream().pipeThrough(new CompressionStream('deflate')),
	).arrayBuffer());
	const chunks = [
		Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
		pngChunk('IHDR', header), pngChunk('IDAT', compressed),
		pngChunk('IEND', new Uint8Array()),
	];
	let binary = '';
	for (const chunk of chunks) for (const byte of chunk) binary += String.fromCharCode(byte);
	return 'data:image/png;base64,' + btoa(binary);
}
