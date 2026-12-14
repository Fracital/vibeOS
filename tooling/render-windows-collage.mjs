#!/usr/bin/env node
/**
 * Render a 3x3 labeled All-Editions Windows Photo Collage PNG driven directly
 * by replays/index.json and live `vibebox run --engine=native` captures.
 *
 * Pure Node.js (zero external npm dependencies): built-in PNG decoder,
 * bilinear downscaler, 5x7 bitmap font renderer, and PNG encoder.
 *
 * Outputs:
 *   /home/dev/.gemini/antigravity/brain/d02e8dfa-ffb7-4737-905a-0b3ab7206e65/windows-all-editions-collage.png
 *   /tmp/windows-all-editions-collage.png
 */

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const INDEX_PATH = path.join(REPO_ROOT, 'replays', 'index.json');

const DEFAULT_OUTPUTS = [
	'/home/dev/.gemini/antigravity/brain/d02e8dfa-ffb7-4737-905a-0b3ab7206e65/windows-all-editions-collage.png',
	'/tmp/windows-all-editions-collage.png',
];

const COLLAGE_EDITIONS = [
	'win31',
	'win95',
	'win98',
	'win2k',
	'winxp',
	'win7',
	'win81',
	'win10',
	'win11',
];

const PRESET_MAP = {
	win31: 'win31',
	win95: 'win95',
	win98: 'win98',
	win2k: 'win2k',
	winxp: 'winxp',
	win7: 'tiny7',
	win81: 'tiny81',
	win10: 'tiny10',
	win11: 'tiny11',
};

const COLS = 3;
const ROWS = 3;
const CELL_IMG_W = 512;
const CELL_IMG_H = 384;
const BANNER_H = 26;
const CELL_W = CELL_IMG_W;
const CELL_H = BANNER_H + CELL_IMG_H;
const HEADER_H = 38;
const PAD = 12;
const GAP = 12;
const CANVAS_W = PAD * 2 + COLS * CELL_W + (COLS - 1) * GAP;
const CANVAS_H = HEADER_H + PAD * 2 + ROWS * CELL_H + (ROWS - 1) * GAP;

// 5x7 ASCII bitmap font (each glyph is 7 rows of 5-bit patterns).
const FONT_5X7 = {
	' ': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
	'!': [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
	'#': [0x0a, 0x0a, 0x1f, 0x0a, 0x1f, 0x0a, 0x0a],
	'%': [0x18, 0x19, 0x02, 0x04, 0x08, 0x13, 0x03],
	'(': [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
	')': [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
	'+': [0x00, 0x04, 0x04, 0x1f, 0x04, 0x04, 0x00],
	',': [0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x08],
	'-': [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
	'.': [0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x0c],
	'/': [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
	':': [0x00, 0x0c, 0x0c, 0x00, 0x0c, 0x0c, 0x00],
	'|': [0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
	'[': [0x0e, 0x08, 0x08, 0x08, 0x08, 0x08, 0x0e],
	']': [0x0e, 0x02, 0x02, 0x02, 0x02, 0x02, 0x0e],
	'_': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1f],
	'0': [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
	'1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
	'2': [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f],
	'3': [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
	'4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
	'5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
	'6': [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
	'7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
	'8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
	'9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
	A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
	B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
	C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
	D: [0x1c, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1c],
	E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
	F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
	G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
	H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
	I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
	J: [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c],
	K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
	L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
	M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
	N: [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
	O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
	P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
	Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
	R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
	S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
	T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
	U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
	V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
	W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
	X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
	Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
	Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
	a: [0x00, 0x00, 0x0e, 0x01, 0x0f, 0x11, 0x0f],
	b: [0x10, 0x10, 0x1e, 0x11, 0x11, 0x11, 0x1e],
	c: [0x00, 0x00, 0x0f, 0x10, 0x10, 0x10, 0x0f],
	d: [0x01, 0x01, 0x0f, 0x11, 0x11, 0x11, 0x0f],
	e: [0x00, 0x00, 0x0e, 0x11, 0x1f, 0x10, 0x0e],
	f: [0x06, 0x08, 0x1e, 0x08, 0x08, 0x08, 0x08],
	g: [0x00, 0x0f, 0x11, 0x11, 0x0f, 0x01, 0x0e],
	h: [0x10, 0x10, 0x1e, 0x11, 0x11, 0x11, 0x11],
	i: [0x04, 0x00, 0x0c, 0x04, 0x04, 0x04, 0x0e],
	j: [0x02, 0x00, 0x06, 0x02, 0x02, 0x12, 0x0c],
	k: [0x10, 0x10, 0x12, 0x14, 0x18, 0x14, 0x12],
	l: [0x0c, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
	m: [0x00, 0x00, 0x1a, 0x15, 0x15, 0x11, 0x11],
	n: [0x00, 0x00, 0x1e, 0x11, 0x11, 0x11, 0x11],
	o: [0x00, 0x00, 0x0e, 0x11, 0x11, 0x11, 0x0e],
	p: [0x00, 0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10],
	q: [0x00, 0x0f, 0x11, 0x11, 0x0f, 0x01, 0x01],
	r: [0x00, 0x00, 0x16, 0x19, 0x10, 0x10, 0x10],
	s: [0x00, 0x00, 0x0f, 0x10, 0x0e, 0x01, 0x1e],
	t: [0x08, 0x08, 0x1e, 0x08, 0x08, 0x09, 0x06],
	u: [0x00, 0x00, 0x11, 0x11, 0x11, 0x13, 0x0d],
	v: [0x00, 0x00, 0x11, 0x11, 0x11, 0x0a, 0x04],
	w: [0x00, 0x00, 0x11, 0x11, 0x15, 0x15, 0x0a],
	x: [0x00, 0x00, 0x11, 0x0a, 0x04, 0x0a, 0x11],
	y: [0x00, 0x11, 0x11, 0x11, 0x0f, 0x01, 0x0e],
	z: [0x00, 0x00, 0x1f, 0x02, 0x04, 0x08, 0x1f],
};

function resolveVibeboxBin() {
	const localBin = path.join(os.homedir(), '.local', 'bin', 'vibebox');
	if (fs.existsSync(localBin)) return localBin;
	return 'vibebox';
}

function sha256File(filePath) {
	const buf = fs.readFileSync(filePath);
	return crypto.createHash('sha256').update(buf).digest('hex');
}

function verifyEditionReplay(entry) {
	const files = entry.files || {};
	const bootMeta = files['boot-sequence.replay.json'];
	const interMeta = files['interactive-session.replay.json'];
	if (!bootMeta || !interMeta) return { ok: false, label: 'REPLAY MISSING' };
	if (!fs.existsSync(bootMeta.path) || !fs.existsSync(interMeta.path)) {
		return { ok: false, label: 'REPLAY MISSING' };
	}
	const bootOk = sha256File(bootMeta.path) === bootMeta.sha256;
	const interOk = sha256File(interMeta.path) === interMeta.sha256;
	const scenCount = entry.interactive?.scenarios?.length ?? 0;
	if (bootOk && interOk) {
		return { ok: true, label: `REPLAY PASS (${scenCount})` };
	}
	return { ok: false, label: 'REPLAY MISMATCH' };
}

function decodePng(buffer) {
	if (
		buffer.length < 24 ||
		buffer[0] !== 0x89 ||
		buffer[1] !== 0x50 ||
		buffer[2] !== 0x4e ||
		buffer[3] !== 0x47
	) {
		throw new Error('Invalid PNG signature');
	}
	let offset = 8;
	let width = 0;
	let height = 0;
	let bitDepth = 0;
	let colorType = 0;
	let palette = null;
	let trns = null;
	const idatChunks = [];

	while (offset + 8 <= buffer.length) {
		const length = buffer.readUInt32BE(offset);
		const type = buffer.toString('ascii', offset + 4, offset + 8);
		const data = buffer.subarray(offset + 8, offset + 8 + length);
		if (type === 'IHDR') {
			width = data.readUInt32BE(0);
			height = data.readUInt32BE(4);
			bitDepth = data[8];
			colorType = data[9];
			if (bitDepth !== 8) {
				throw new Error(`Unsupported PNG bit depth: ${bitDepth}`);
			}
			if (data[12] !== 0) {
				throw new Error(`Unsupported interlaced PNG: ${data[12]}`);
			}
		} else if (type === 'PLTE') {
			palette = data;
		} else if (type === 'tRNS') {
			trns = data;
		} else if (type === 'IDAT') {
			idatChunks.push(data);
		} else if (type === 'IEND') {
			break;
		}
		offset += 12 + length;
	}

	let bpp = 0;
	if (colorType === 0) bpp = 1;
	else if (colorType === 2) bpp = 3;
	else if (colorType === 3) bpp = 1;
	else if (colorType === 4) bpp = 2;
	else if (colorType === 6) bpp = 4;
	else throw new Error(`Unsupported PNG color type: ${colorType}`);

	const raw = inflateSync(Buffer.concat(idatChunks));
	const stride = width * bpp;
	const out = new Uint8Array(width * height * 4);
	const prev = new Uint8Array(stride);
	const line = new Uint8Array(stride);

	for (let y = 0; y < height; y++) {
		const rowStart = y * (stride + 1);
		const filter = raw[rowStart];
		for (let x = 0; x < stride; x++) {
			const a = x >= bpp ? line[x - bpp] : 0;
			const b = prev[x];
			const c = x >= bpp ? prev[x - bpp] : 0;
			let val = raw[rowStart + 1 + x];
			if (filter === 1) val += a;
			else if (filter === 2) val += b;
			else if (filter === 3) val += (a + b) >> 1;
			else if (filter === 4) {
				const p = a + b - c;
				const pa = Math.abs(p - a);
				const pb = Math.abs(p - b);
				const pc = Math.abs(p - c);
				val += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
			}
			line[x] = val & 0xff;
		}

		for (let x = 0; x < width; x++) {
			const dst = (y * width + x) * 4;
			if (colorType === 6) {
				const s = x * 4;
				out[dst] = line[s];
				out[dst + 1] = line[s + 1];
				out[dst + 2] = line[s + 2];
				out[dst + 3] = line[s + 3];
			} else if (colorType === 2) {
				const s = x * 3;
				out[dst] = line[s];
				out[dst + 1] = line[s + 1];
				out[dst + 2] = line[s + 2];
				out[dst + 3] = 255;
			} else if (colorType === 0) {
				const g = line[x];
				out[dst] = g;
				out[dst + 1] = g;
				out[dst + 2] = g;
				out[dst + 3] = 255;
			} else if (colorType === 4) {
				const s = x * 2;
				const g = line[s];
				out[dst] = g;
				out[dst + 1] = g;
				out[dst + 2] = g;
				out[dst + 3] = line[s + 1];
			} else if (colorType === 3) {
				const idx = line[x];
				out[dst] = palette ? palette[idx * 3] : 0;
				out[dst + 1] = palette ? palette[idx * 3 + 1] : 0;
				out[dst + 2] = palette ? palette[idx * 3 + 2] : 0;
				out[dst + 3] = trns && idx < trns.length ? trns[idx] : 255;
			}
		}
		prev.set(line);
	}

	return { width, height, data: out };
}

function resizeBilinear(img, dstW, dstH) {
	if (img.width === dstW && img.height === dstH) return img;
	const out = new Uint8Array(dstW * dstH * 4);
	const scaleX = img.width / dstW;
	const scaleY = img.height / dstH;
	const src = img.data;
	const srcW = img.width;
	const srcH = img.height;

	for (let y = 0; y < dstH; y++) {
		const fy = (y + 0.5) * scaleY - 0.5;
		const y0 = Math.max(0, Math.min(srcH - 1, Math.floor(fy)));
		const y1 = Math.max(0, Math.min(srcH - 1, y0 + 1));
		const wy = Math.max(0, Math.min(1, fy - y0));
		const wy0 = 1 - wy;

		for (let x = 0; x < dstW; x++) {
			const fx = (x + 0.5) * scaleX - 0.5;
			const x0 = Math.max(0, Math.min(srcW - 1, Math.floor(fx)));
			const x1 = Math.max(0, Math.min(srcW - 1, x0 + 1));
			const wx = Math.max(0, Math.min(1, fx - x0));
			const wx0 = 1 - wx;

			const i00 = (y0 * srcW + x0) * 4;
			const i10 = (y0 * srcW + x1) * 4;
			const i01 = (y1 * srcW + x0) * 4;
			const i11 = (y1 * srcW + x1) * 4;
			const dst = (y * dstW + x) * 4;

			for (let c = 0; c < 4; c++) {
				const top = src[i00 + c] * wx0 + src[i10 + c] * wx;
				const bot = src[i01 + c] * wx0 + src[i11 + c] * wx;
				out[dst + c] = Math.round(top * wy0 + bot * wy);
			}
		}
	}
	return { width: dstW, height: dstH, data: out };
}

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) {
			c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
		table[n] = c >>> 0;
	}
	return table;
})();

function crc32(buf) {
	let c = 0xffffffff;
	for (let i = 0; i < buf.length; i++) {
		c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
	}
	return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
	const typeBuf = Buffer.from(type, 'ascii');
	const lenBuf = Buffer.alloc(4);
	lenBuf.writeUInt32BE(data.length, 0);
	const crcInput = Buffer.concat([typeBuf, data]);
	const crcBuf = Buffer.alloc(4);
	crcBuf.writeUInt32BE(crc32(crcInput), 0);
	return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
	const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8; // bit depth
	ihdr[9] = 6; // RGBA
	ihdr[10] = 0;
	ihdr[11] = 0;
	ihdr[12] = 0;

	const stride = width * 4;
	const raw = Buffer.alloc((stride + 1) * height);
	for (let y = 0; y < height; y++) {
		const rowOffset = y * (stride + 1);
		raw[rowOffset] = 0; // None filter
		const srcStart = y * stride;
		raw.set(rgba.subarray(srcStart, srcStart + stride), rowOffset + 1);
	}

	const compressed = deflateSync(raw, { level: 6 });
	return Buffer.concat([
		sig,
		pngChunk('IHDR', ihdr),
		pngChunk('IDAT', compressed),
		pngChunk('IEND', Buffer.alloc(0)),
	]);
}

function parseHexColor(hex) {
	const clean = String(hex || '#3b82f6').replace(/^#/, '');
	const num = Number.parseInt(clean.slice(0, 6), 16);
	if (!Number.isFinite(num)) return [59, 130, 246, 255];
	return [(num >> 16) & 0xff, (num >> 8) & 0xff, num & 0xff, 255];
}

function fillRect(canvas, cw, ch, x, y, w, h, rgba) {
	const x0 = Math.max(0, Math.floor(x));
	const y0 = Math.max(0, Math.floor(y));
	const x1 = Math.min(cw, Math.floor(x + w));
	const y1 = Math.min(ch, Math.floor(y + h));
	const [r, g, b, a] = rgba;
	for (let py = y0; py < y1; py++) {
		let idx = (py * cw + x0) * 4;
		for (let px = x0; px < x1; px++) {
			canvas[idx] = r;
			canvas[idx + 1] = g;
			canvas[idx + 2] = b;
			canvas[idx + 3] = a;
			idx += 4;
		}
	}
}

function strokeRect(canvas, cw, ch, x, y, w, h, rgba) {
	fillRect(canvas, cw, ch, x, y, w, 1, rgba);
	fillRect(canvas, cw, ch, x, y + h - 1, w, 1, rgba);
	fillRect(canvas, cw, ch, x, y, 1, h, rgba);
	fillRect(canvas, cw, ch, x + w - 1, y, 1, h, rgba);
}

function blitImage(canvas, cw, ch, img, dstX, dstY) {
	const src = img.data;
	for (let y = 0; y < img.height; y++) {
		const ty = dstY + y;
		if (ty < 0 || ty >= ch) continue;
		for (let x = 0; x < img.width; x++) {
			const tx = dstX + x;
			if (tx < 0 || tx >= cw) continue;
			const sIdx = (y * img.width + x) * 4;
			const dIdx = (ty * cw + tx) * 4;
			canvas[dIdx] = src[sIdx];
			canvas[dIdx + 1] = src[sIdx + 1];
			canvas[dIdx + 2] = src[sIdx + 2];
			canvas[dIdx + 3] = 255;
		}
	}
}

function drawText(canvas, cw, ch, text, x, y, rgba, scale = 1) {
	const str = String(text);
	const [r, g, b, a] = rgba;
	let cursorX = Math.floor(x);
	const baseY = Math.floor(y);
	for (let i = 0; i < str.length; i++) {
		const chKey = str[i];
		const glyph = FONT_5X7[chKey] || FONT_5X7[chKey.toUpperCase()] || FONT_5X7[' '];
		for (let row = 0; row < 7; row++) {
			const bits = glyph[row];
			for (let col = 0; col < 5; col++) {
				if ((bits & (1 << (4 - col))) !== 0) {
					for (let sy = 0; sy < scale; sy++) {
						const py = baseY + row * scale + sy;
						if (py < 0 || py >= ch) continue;
						for (let sx = 0; sx < scale; sx++) {
							const px = cursorX + col * scale + sx;
							if (px < 0 || px >= cw) continue;
							const idx = (py * cw + px) * 4;
							canvas[idx] = r;
							canvas[idx + 1] = g;
							canvas[idx + 2] = b;
							canvas[idx + 3] = a;
						}
					}
				}
			}
		}
		cursorX += 6 * scale;
	}
	return cursorX;
}

function measureTextWidth(text, scale = 1) {
	return Math.max(0, String(text).length * 6 * scale - scale);
}

function captureEditionPng(vibeboxBin, preset, outPng) {
	const res = spawnSync(
		vibeboxBin,
		['run', '--engine=native', preset, '--frames', '2', '--png', outPng],
		{
			cwd: REPO_ROOT,
			encoding: 'utf8',
			timeout: 30000,
		},
	);
	if (res.status !== 0 || !fs.existsSync(outPng)) {
		throw new Error(
			`Failed to capture native preset "${preset}" (exit ${res.status}): ${(res.stderr || res.stdout || '').trim()}`,
		);
	}
	return fs.readFileSync(outPng);
}

function main() {
	if (!fs.existsSync(INDEX_PATH)) {
		console.error(`Missing ${INDEX_PATH}. Run node tooling/generate-windows-replays.mjs --all first.`);
		process.exit(1);
	}

	const index = JSON.parse(fs.readFileSync(INDEX_PATH, 'utf8'));
	const editionMap = new Map((index.editions || []).map((e) => [e.edition, e]));
	const vibeboxBin = resolveVibeboxBin();

	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibeos-collage-'));
	const canvas = new Uint8Array(CANVAS_W * CANVAS_H * 4);
	// Background fill
	fillRect(canvas, CANVAS_W, CANVAS_H, 0, 0, CANVAS_W, CANVAS_H, [11, 14, 20, 255]);
	// Top collage header bar
	fillRect(canvas, CANVAS_W, CANVAS_H, 0, 0, CANVAS_W, HEADER_H, [18, 24, 36, 255]);
	fillRect(canvas, CANVAS_W, CANVAS_H, 0, HEADER_H - 1, CANVAS_W, 1, [45, 58, 82, 255]);

	drawText(
		canvas,
		CANVAS_W,
		CANVAS_H,
		'vibeOS All-Editions Windows Collage (3x3)',
		PAD,
		12,
		[240, 246, 255, 255],
		2,
	);
	const rightSubtitle = `9 Native Desktops | Driven by replays/index.json | ${CANVAS_W}x${CANVAS_H}`;
	drawText(
		canvas,
		CANVAS_W,
		CANVAS_H,
		rightSubtitle,
		CANVAS_W - PAD - measureTextWidth(rightSubtitle, 1),
		16,
		[156, 178, 206, 255],
		1,
	);

	const rendered = [];
	try {
		for (let i = 0; i < COLLAGE_EDITIONS.length; i++) {
			const edId = COLLAGE_EDITIONS[i];
			const entry = editionMap.get(edId);
			if (!entry) {
				throw new Error(`Edition "${edId}" not found in ${INDEX_PATH}`);
			}
			const preset = PRESET_MAP[edId];
			if (!preset) {
				throw new Error(`No vibebox preset mapped for edition "${edId}"`);
			}

			const rawPngPath = path.join(tmpDir, `${edId}.png`);
			const rawPngBuf = captureEditionPng(vibeboxBin, preset, rawPngPath);
			const decoded = decodePng(rawPngBuf);
			const scaled = resizeBilinear(decoded, CELL_IMG_W, CELL_IMG_H);

			const col = i % COLS;
			const row = Math.floor(i / COLS);
			const cellX = PAD + col * (CELL_W + GAP);
			const cellY = HEADER_H + PAD + row * (CELL_H + GAP);

			// Top label banner (26px)
			fillRect(canvas, CANVAS_W, CANVAS_H, cellX, cellY, CELL_W, BANNER_H, [20, 26, 38, 255]);
			const accentHex = entry.wallpaperPreview?.previewPalette?.[0] || '#3b82f6';
			fillRect(canvas, CANVAS_W, CANVAS_H, cellX, cellY, 4, BANNER_H, parseHexColor(accentHex));

			const replayStatus = verifyEditionReplay(entry);
			const fontMode = entry.fontSmoothingMode || 'Unknown';
			const leftTitle = `${entry.name} (Build ${entry.build})`;
			const rightMeta = `${fontMode} | ${replayStatus.label}`;

			drawText(canvas, CANVAS_W, CANVAS_H, leftTitle, cellX + 10, cellY + 4, [242, 246, 252, 255], 1);
			const statusColor = replayStatus.ok ? [110, 231, 183, 255] : [248, 113, 113, 255];
			drawText(
				canvas,
				CANVAS_W,
				CANVAS_H,
				rightMeta,
				cellX + CELL_W - 8 - measureTextWidth(rightMeta, 1),
				cellY + 4,
				statusColor,
				1,
			);

			const wpName = entry.wallpaperPreview?.name || entry.themeName;
			const subLine = `Preset: ${preset} | Theme: ${entry.themeName} | WP: ${wpName}`;
			drawText(canvas, CANVAS_W, CANVAS_H, subLine, cellX + 10, cellY + 15, [154, 174, 198, 255], 1);

			// Blit scaled desktop capture below banner
			blitImage(canvas, CANVAS_W, CANVAS_H, scaled, cellX, cellY + BANNER_H);

			// Crisp 1px cell border
			strokeRect(canvas, CANVAS_W, CANVAS_H, cellX, cellY, CELL_W, CELL_H, [48, 60, 82, 255]);

			rendered.push({
				edition: edId,
				preset,
				name: entry.name,
				build: entry.build,
				fontSmoothingMode: fontMode,
				replayStatus: replayStatus.label,
				sourceSize: `${decoded.width}x${decoded.height}`,
			});
		}
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}

	const collagePng = encodePng(CANVAS_W, CANVAS_H, canvas);
	for (const outPath of DEFAULT_OUTPUTS) {
		fs.mkdirSync(path.dirname(outPath), { recursive: true });
		fs.writeFileSync(outPath, collagePng);
	}

	console.log(
		JSON.stringify(
			{
				ok: true,
				dimensions: `${CANVAS_W}x${CANVAS_H}`,
				bytes: collagePng.length,
				outputs: DEFAULT_OUTPUTS,
				editionsRendered: rendered.map((r) => r.edition),
				details: rendered,
			},
			null,
			2,
		),
	);
}

main();
