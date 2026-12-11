// Lossless PNG encoder for VM framebuffer previews. Writes the frame at the guest's own
// resolution (no scaling) as 8-bit RGB, picking a PNG filter per row: previews of 800x600 and
// 1024x768 desktops are mostly flat runs, so Sub or Up rows compress several times smaller than
// filter 0 at the same deflate level.

import zlib from 'node:zlib';

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let i = 0; i < 256; i++) {
		let c = i;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[i] = c >>> 0;
	}
	return table;
})();

function crc32(buf) {
	let c = 0xffffffff;
	for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
	const typeBuf = Buffer.from(type, 'ascii');
	const len = Buffer.alloc(4);
	len.writeUInt32BE(data.length, 0);
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
	return Buffer.concat([len, typeBuf, data, crc]);
}

function paeth(a, b, c) {
	const p = a + b - c;
	const pa = Math.abs(p - a);
	const pb = Math.abs(p - b);
	const pc = Math.abs(p - c);
	if (pa <= pb && pa <= pc) return a;
	return pb <= pc ? b : c;
}

// frame: { width, height, rgba } with rgba holding width * height * 4 bytes
export function encodePreviewPng(frame) {
	const w = frame.width;
	const h = frame.height;
	const rgba = frame.rgba;
	if (!(w > 0 && h > 0) || rgba.length < w * h * 4) {
		throw new Error(`encodePreviewPng: bad frame ${w}x${h} with ${rgba.length} bytes`);
	}
	const rowBytes = w * 3;
	const prev = Buffer.alloc(rowBytes);
	const cur = Buffer.alloc(rowBytes);
	const cand = [Buffer.alloc(rowBytes), Buffer.alloc(rowBytes), Buffer.alloc(rowBytes), Buffer.alloc(rowBytes), Buffer.alloc(rowBytes)];
	const raw = Buffer.alloc(h * (1 + rowBytes));
	for (let y = 0; y < h; y++) {
		const src = y * w * 4;
		for (let x = 0; x < w; x++) {
			cur[x * 3] = rgba[src + x * 4];
			cur[x * 3 + 1] = rgba[src + x * 4 + 1];
			cur[x * 3 + 2] = rgba[src + x * 4 + 2];
		}
		let best = 0;
		let bestCost = Infinity;
		for (let f = 0; f < 5; f++) {
			const out = cand[f];
			let cost = 0;
			for (let i = 0; i < rowBytes; i++) {
				const a = i >= 3 ? cur[i - 3] : 0;
				const b = prev[i];
				const c = i >= 3 ? prev[i - 3] : 0;
				let pred = 0;
				if (f === 1) pred = a;
				else if (f === 2) pred = b;
				else if (f === 3) pred = (a + b) >> 1;
				else if (f === 4) pred = paeth(a, b, c);
				const v = (cur[i] - pred) & 0xff;
				out[i] = v;
				cost += v < 128 ? v : 256 - v;
			}
			if (cost < bestCost) {
				bestCost = cost;
				best = f;
			}
		}
		const off = y * (1 + rowBytes);
		raw[off] = best;
		cand[best].copy(raw, off + 1);
		cur.copy(prev);
	}
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(w, 0);
	ihdr.writeUInt32BE(h, 4);
	ihdr[8] = 8;
	ihdr[9] = 2;
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk('IHDR', ihdr),
		chunk('IDAT', zlib.deflateSync(raw, { level: 9, memLevel: 9 })),
		chunk('IEND', Buffer.alloc(0)),
	]);
}
