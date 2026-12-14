#!/usr/bin/env node
// Automated side-by-side visual parity diff:
//   Real Windows reference | vibeDOS Native (--engine=native) | Red Pixel-Diff Heatmap
// Computes per-edition and core-app SSIM %, MAE %, luminance/contrast/structure %,
// Sobel edge-shape similarity %, and region-by-region scores (top-left desktop icons,
// center desktop, bottom taskbar, Start button, tray area).
//
// Usage:
//   node tooling/paired-app-diff.mjs
//     [--out=/tmp/paired-app-diffs]
//     [--only=win2k,winxp,tiny7,tiny81,tiny10,tiny11]
//     [--no-apps]
//     [--threshold=24]
//     [--vibebox=/home/dev/.local/bin/vibebox]

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';

const REPO_ROOT = resolve(new URL('..', import.meta.url).pathname);
const PARITY_DIR = join(REPO_ROOT, '.parity');
const BRAIN_REF_DIR = '/home/dev/.gemini/antigravity/brain/d02e8dfa-ffb7-4737-905a-0b3ab7206e65';
const BRAIN_SCRATCH_REF_DIR = '/home/dev/.gemini/antigravity/brain/bdcab356-7f28-4388-ac0f-36923680d148/scratch';

const argv = process.argv.slice(2);
const getArg = (name, fallback) => {
	const prefix = `--${name}=`;
	const hit = argv.find((a) => a.startsWith(prefix));
	return hit ? hit.slice(prefix.length) : fallback;
};
const hasFlag = (name) => argv.includes(`--${name}`);

const OUT_DIR = resolve(getArg('out', '/tmp/paired-app-diffs'));
const REFS_CACHE_DIR = join(OUT_DIR, 'refs');
const ONLY_SET = getArg('only', '')
	? new Set(getArg('only', '').split(',').map((s) => s.trim()).filter(Boolean))
	: null;
const INCLUDE_APPS = !hasFlag('no-apps');
const DIFF_THRESHOLD = Number(getArg('threshold', '24'));
const VIBEBOX_BIN = getArg('vibebox', existsSync('/home/dev/.local/bin/vibebox') ? '/home/dev/.local/bin/vibebox' : 'vibebox');

// ---------------------------------------------------------------------------
// Self-contained PNG decoder (color types 0, 2, 3, 4, 6; 8-bit) and RGBA encoder
// ---------------------------------------------------------------------------

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
	let c = n;
	for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
	return c >>> 0;
});

function crc32(buf) {
	let c = 0xffffffff;
	for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
	const out = Buffer.alloc(12 + data.length);
	out.writeUInt32BE(data.length, 0);
	out.write(type, 4, 'ascii');
	data.copy(out, 8);
	out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
	return out;
}

function encodePng(rgba, width, height) {
	const stride = width * 4 + 1;
	const raw = Buffer.alloc(stride * height);
	for (let y = 0; y < height; y++) {
		raw[y * stride] = 0;
		Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * stride + 1);
	}
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8; // bit depth
	ihdr[9] = 6; // RGBA
	ihdr[10] = 0;
	ihdr[11] = 0;
	ihdr[12] = 0;
	return Buffer.concat([
		PNG_SIG,
		pngChunk('IHDR', ihdr),
		pngChunk('IDAT', deflateSync(raw, { level: 6 })),
		pngChunk('IEND', Buffer.alloc(0)),
	]);
}

function paethPredictor(a, b, c) {
	const p = a + b - c;
	const pa = Math.abs(p - a);
	const pb = Math.abs(p - b);
	const pc = Math.abs(p - c);
	if (pa <= pb && pa <= pc) return a;
	if (pb <= pc) return b;
	return c;
}

function decodePng(buf) {
	if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) {
		throw new Error('Invalid PNG signature');
	}
	let width = 0;
	let height = 0;
	let bitDepth = 0;
	let colorType = 0;
	let palette = null;
	let trns = null;
	const idatParts = [];

	let off = 8;
	while (off + 8 <= buf.length) {
		const len = buf.readUInt32BE(off);
		const type = buf.subarray(off + 4, off + 8).toString('ascii');
		const data = buf.subarray(off + 8, off + 8 + len);
		off += 12 + len;
		if (type === 'IHDR') {
			width = data.readUInt32BE(0);
			height = data.readUInt32BE(4);
			bitDepth = data[8];
			colorType = data[9];
			const interlace = data[12];
			if (bitDepth !== 8) throw new Error(`Unsupported PNG bit depth: ${bitDepth}`);
			if (interlace !== 0) throw new Error('Interlaced PNGs are not supported');
		} else if (type === 'PLTE') {
			palette = data;
		} else if (type === 'tRNS') {
			trns = data;
		} else if (type === 'IDAT') {
			idatParts.push(data);
		} else if (type === 'IEND') {
			break;
		}
	}

	const bppMap = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
	const bpp = bppMap[colorType];
	if (!bpp) throw new Error(`Unsupported PNG color type: ${colorType}`);

	const raw = inflateSync(Buffer.concat(idatParts));
	const rowBytes = width * bpp;
	const recon = new Uint8Array(height * rowBytes);

	for (let y = 0; y < height; y++) {
		const filter = raw[y * (rowBytes + 1)];
		const srcOff = y * (rowBytes + 1) + 1;
		const dstOff = y * rowBytes;
		const prevOff = (y - 1) * rowBytes;

		for (let x = 0; x < rowBytes; x++) {
			const xByte = raw[srcOff + x];
			const a = x >= bpp ? recon[dstOff + x - bpp] : 0;
			const b = y > 0 ? recon[prevOff + x] : 0;
			const c = (x >= bpp && y > 0) ? recon[prevOff + x - bpp] : 0;
			let val;
			if (filter === 0) val = xByte;
			else if (filter === 1) val = (xByte + a) & 0xff;
			else if (filter === 2) val = (xByte + b) & 0xff;
			else if (filter === 3) val = (xByte + ((a + b) >> 1)) & 0xff;
			else if (filter === 4) val = (xByte + paethPredictor(a, b, c)) & 0xff;
			else throw new Error(`Unknown PNG filter type: ${filter}`);
			recon[dstOff + x] = val;
		}
	}

	const rgba = new Uint8Array(width * height * 4);
	if (colorType === 6) {
		rgba.set(recon);
	} else if (colorType === 2) {
		for (let i = 0, j = 0; i < recon.length; i += 3, j += 4) {
			rgba[j] = recon[i];
			rgba[j + 1] = recon[i + 1];
			rgba[j + 2] = recon[i + 2];
			rgba[j + 3] = 255;
		}
	} else if (colorType === 0) {
		for (let i = 0, j = 0; i < recon.length; i++, j += 4) {
			rgba[j] = rgba[j + 1] = rgba[j + 2] = recon[i];
			rgba[j + 3] = 255;
		}
	} else if (colorType === 4) {
		for (let i = 0, j = 0; i < recon.length; i += 2, j += 4) {
			rgba[j] = rgba[j + 1] = rgba[j + 2] = recon[i];
			rgba[j + 3] = recon[i + 1];
		}
	} else if (colorType === 3) {
		if (!palette) throw new Error('Indexed PNG missing PLTE chunk');
		for (let i = 0, j = 0; i < recon.length; i++, j += 4) {
			const idx = recon[i];
			rgba[j] = palette[idx * 3] || 0;
			rgba[j + 1] = palette[idx * 3 + 1] || 0;
			rgba[j + 2] = palette[idx * 3 + 2] || 0;
			rgba[j + 3] = (trns && idx < trns.length) ? trns[idx] : 255;
		}
	}

	return { width, height, data: rgba };
}

function resizeBilinear(img, targetW, targetH) {
	if (img.width === targetW && img.height === targetH) return img;
	const out = new Uint8Array(targetW * targetH * 4);
	const xScale = img.width / targetW;
	const yScale = img.height / targetH;
	for (let y = 0; y < targetH; y++) {
		const sy = (y + 0.5) * yScale - 0.5;
		const y0 = Math.max(0, Math.min(img.height - 1, Math.floor(sy)));
		const y1 = Math.max(0, Math.min(img.height - 1, y0 + 1));
		const fy = Math.max(0, Math.min(1, sy - y0));
		for (let x = 0; x < targetW; x++) {
			const sx = (x + 0.5) * xScale - 0.5;
			const x0 = Math.max(0, Math.min(img.width - 1, Math.floor(sx)));
			const x1 = Math.max(0, Math.min(img.width - 1, x0 + 1));
			const fx = Math.max(0, Math.min(1, sx - x0));
			const o00 = (y0 * img.width + x0) * 4;
			const o10 = (y0 * img.width + x1) * 4;
			const o01 = (y1 * img.width + x0) * 4;
			const o11 = (y1 * img.width + x1) * 4;
			const dst = (y * targetW + x) * 4;
			for (let c = 0; c < 4; c++) {
				const top = img.data[o00 + c] * (1 - fx) + img.data[o10 + c] * fx;
				const bot = img.data[o01 + c] * (1 - fx) + img.data[o11 + c] * fx;
				out[dst + c] = Math.round(top * (1 - fy) + bot * fy);
			}
		}
	}
	return { width: targetW, height: targetH, data: out };
}

// ---------------------------------------------------------------------------
// Compact 5x7 bitmap font for 3-panel header labels
// ---------------------------------------------------------------------------

const FONT_5X7 = {
	' ': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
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
	'A': [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
	'B': [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
	'C': [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
	'D': [0x1c, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1c],
	'E': [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
	'F': [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
	'G': [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
	'H': [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
	'I': [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
	'J': [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c],
	'K': [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
	'L': [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
	'M': [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
	'N': [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
	'O': [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
	'P': [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
	'Q': [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
	'R': [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
	'S': [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
	'T': [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
	'U': [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
	'V': [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
	'W': [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
	'X': [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
	'Y': [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
	'Z': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
	'-': [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
	'.': [0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x0c],
	':': [0x00, 0x0c, 0x0c, 0x00, 0x0c, 0x0c, 0x00],
	'|': [0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
	'%': [0x18, 0x19, 0x02, 0x04, 0x08, 0x13, 0x03],
	'(': [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
	')': [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
	'/': [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
};

function drawText(rgba, width, height, text, x0, y0, r, g, b, scale = 2) {
	const up = text.toUpperCase();
	let cx = x0;
	for (let i = 0; i < up.length; i++) {
		const glyph = FONT_5X7[up[i]] || FONT_5X7[' '];
		for (let gy = 0; gy < 7; gy++) {
			const rowBits = glyph[gy];
			for (let gx = 0; gx < 5; gx++) {
				if ((rowBits & (1 << (4 - gx))) === 0) continue;
				for (let sy = 0; sy < scale; sy++) {
					const py = y0 + gy * scale + sy;
					if (py < 0 || py >= height) continue;
					for (let sx = 0; sx < scale; sx++) {
						const px = cx + gx * scale + sx;
						if (px < 0 || px >= width) continue;
						const o = (py * width + px) * 4;
						rgba[o] = r;
						rgba[o + 1] = g;
						rgba[o + 2] = b;
						rgba[o + 3] = 255;
					}
				}
			}
		}
		cx += 6 * scale;
	}
}

// ---------------------------------------------------------------------------
// Image similarity metrics: SSIM, luminance, contrast, structure, MAE, Sobel
// ---------------------------------------------------------------------------

function toLuma(rgba, width, height) {
	const luma = new Float32Array(width * height);
	for (let i = 0, o = 0; i < luma.length; i++, o += 4) {
		luma[i] = rgba[o] * 0.299 + rgba[o + 1] * 0.587 + rgba[o + 2] * 0.114;
	}
	return luma;
}

function computeRegionMetrics(refRgba, natRgba, refLuma, natLuma, imgW, imgH, rect, threshold) {
	const x0 = Math.max(0, Math.min(imgW - 1, Math.floor(rect.x)));
	const y0 = Math.max(0, Math.min(imgH - 1, Math.floor(rect.y)));
	const x1 = Math.max(x0 + 1, Math.min(imgW, Math.floor(rect.x + rect.w)));
	const y1 = Math.max(y0 + 1, Math.min(imgH, Math.floor(rect.y + rect.h)));
	const rw = x1 - x0;
	const rh = y1 - y0;
	const nPixels = rw * rh;

	// MAE and thresholded diff share
	let absSum = 0;
	let overThresh = 0;
	for (let y = y0; y < y1; y++) {
		let off = (y * imgW + x0) * 4;
		for (let x = x0; x < x1; x++, off += 4) {
			const dr = Math.abs(refRgba[off] - natRgba[off]);
			const dg = Math.abs(refRgba[off + 1] - natRgba[off + 1]);
			const db = Math.abs(refRgba[off + 2] - natRgba[off + 2]);
			absSum += dr + dg + db;
			const maxD = dr > dg ? (dr > db ? dr : db) : (dg > db ? dg : db);
			if (maxD > threshold) overThresh++;
		}
	}
	const maeRaw = absSum / (nPixels * 3);
	const maePct = (maeRaw / 255) * 100;
	const overThresholdPct = (overThresh / nPixels) * 100;

	// Windowed SSIM (8x8 blocks, step 4 for overlapping coverage) with Wang et al. 2004 decomposition
	const C1 = (0.01 * 255) ** 2; // 6.5025
	const C2 = (0.03 * 255) ** 2; // 58.5225
	const C3 = C2 / 2;            // 29.26125
	const win = Math.min(8, rw, rh);
	const step = Math.max(1, Math.floor(win / 2));

	let ssimSum = 0;
	let lumSum = 0;
	let conSum = 0;
	let strSum = 0;
	let winCount = 0;

	for (let wy = y0; wy <= y1 - win; wy += step) {
		for (let wx = x0; wx <= x1 - win; wx += step) {
			let sumX = 0;
			let sumY = 0;
			let sumX2 = 0;
			let sumY2 = 0;
			let sumXY = 0;
			const count = win * win;

			for (let dy = 0; dy < win; dy++) {
				const row = (wy + dy) * imgW + wx;
				for (let dx = 0; dx < win; dx++) {
					const lx = refLuma[row + dx];
					const ly = natLuma[row + dx];
					sumX += lx;
					sumY += ly;
					sumX2 += lx * lx;
					sumY2 += ly * ly;
					sumXY += lx * ly;
				}
			}

			const muX = sumX / count;
			const muY = sumY / count;
			const varX = Math.max(0, sumX2 / count - muX * muX);
			const varY = Math.max(0, sumY2 / count - muY * muY);
			const covXY = sumXY / count - muX * muY;
			const sigX = Math.sqrt(varX);
			const sigY = Math.sqrt(varY);

			const lum = (2 * muX * muY + C1) / (muX * muX + muY * muY + C1);
			const con = (2 * sigX * sigY + C2) / (varX + varY + C2);
			const str = (covXY + C3) / (sigX * sigY + C3);
			const ssim = lum * con * str;

			lumSum += lum;
			conSum += con;
			strSum += str;
			ssimSum += ssim;
			winCount++;
		}
	}

	const denom = Math.max(1, winCount);
	const ssimPct = (ssimSum / denom) * 100;
	const luminancePct = (lumSum / denom) * 100;
	const contrastPct = (conSum / denom) * 100;
	const structurePct = (strSum / denom) * 100;

	// Sobel gradient-magnitude cosine similarity (edge/shape metric)
	let dotEdge = 0;
	let normRef = 0;
	let normNat = 0;
	const ex0 = Math.max(1, x0);
	const ey0 = Math.max(1, y0);
	const ex1 = Math.min(imgW - 1, x1);
	const ey1 = Math.min(imgH - 1, y1);
	for (let y = ey0; y < ey1; y++) {
		const rPrev = (y - 1) * imgW;
		const rCurr = y * imgW;
		const rNext = (y + 1) * imgW;
		for (let x = ex0; x < ex1; x++) {
			const gxA = -refLuma[rPrev + x - 1] + refLuma[rPrev + x + 1]
				- 2 * refLuma[rCurr + x - 1] + 2 * refLuma[rCurr + x + 1]
				- refLuma[rNext + x - 1] + refLuma[rNext + x + 1];
			const gyA = -refLuma[rPrev + x - 1] - 2 * refLuma[rPrev + x] - refLuma[rPrev + x + 1]
				+ refLuma[rNext + x - 1] + 2 * refLuma[rNext + x] + refLuma[rNext + x + 1];
			const gxB = -natLuma[rPrev + x - 1] + natLuma[rPrev + x + 1]
				- 2 * natLuma[rCurr + x - 1] + 2 * natLuma[rCurr + x + 1]
				- natLuma[rNext + x - 1] + natLuma[rNext + x + 1];
			const gyB = -natLuma[rPrev + x - 1] - 2 * natLuma[rPrev + x] - natLuma[rPrev + x + 1]
				+ natLuma[rNext + x - 1] + 2 * natLuma[rNext + x] + natLuma[rNext + x + 1];
			const magA = Math.hypot(gxA, gyA);
			const magB = Math.hypot(gxB, gyB);
			dotEdge += magA * magB;
			normRef += magA * magA;
			normNat += magB * magB;
		}
	}
	const edgeDenom = Math.sqrt(normRef) * Math.sqrt(normNat);
	const edgeShapePct = edgeDenom > 1e-6 ? (dotEdge / edgeDenom) * 100 : 100;

	return {
		rect: { x: x0, y: y0, w: rw, h: rh },
		ssimPct: +ssimPct.toFixed(2),
		maePct: +maePct.toFixed(2),
		maeRaw: +maeRaw.toFixed(2),
		luminancePct: +luminancePct.toFixed(2),
		contrastPct: +contrastPct.toFixed(2),
		structurePct: +structurePct.toFixed(2),
		edgeShapePct: +edgeShapePct.toFixed(2),
		overThresholdPct: +overThresholdPct.toFixed(2),
	};
}

function buildHeatmap(refRgba, natRgba, width, height) {
	const out = new Uint8Array(width * height * 4);
	for (let i = 0, o = 0; i < width * height; i++, o += 4) {
		const dr = Math.abs(refRgba[o] - natRgba[o]);
		const dg = Math.abs(refRgba[o + 1] - natRgba[o + 1]);
		const db = Math.abs(refRgba[o + 2] - natRgba[o + 2]);
		const maxD = dr > dg ? (dr > db ? dr : db) : (dg > db ? dg : db);
		const meanD = (dr + dg + db) / 3;
		const baseGray = Math.round((refRgba[o] * 0.299 + refRgba[o + 1] * 0.587 + refRgba[o + 2] * 0.114) * 0.30 + 28);

		if (maxD <= 8) {
			out[o] = baseGray;
			out[o + 1] = baseGray;
			out[o + 2] = baseGray;
		} else {
			// Intensity-scaled red heatmap: dark crimson -> vivid red -> hot orange/yellow for severe diffs
			const t = Math.min(1, meanD / 140);
			const r = Math.min(255, Math.round(baseGray * (1 - t) + 255 * Math.min(1, 0.35 + t * 0.85)));
			const g = Math.min(255, Math.round(t > 0.65 ? (t - 0.65) * 420 : baseGray * (1 - t) * 0.4));
			const b = Math.min(255, Math.round(baseGray * (1 - t) * 0.35));
			out[o] = r;
			out[o + 1] = g;
			out[o + 2] = b;
		}
		out[o + 3] = 255;
	}
	return out;
}

function buildThreePanelPng(refImg, natImg, heatmapRgba, labelLeft, labelMid, labelRight) {
	const w = refImg.width;
	const h = refImg.height;
	const sep = 4;
	const headerH = 28;
	const totalW = w * 3 + sep * 2;
	const totalH = h + headerH;
	const canvas = new Uint8Array(totalW * totalH * 4);

	// Fill dark slate background for header and vertical dividers
	for (let i = 0; i < totalW * totalH; i++) {
		const o = i * 4;
		canvas[o] = 22;
		canvas[o + 1] = 24;
		canvas[o + 2] = 30;
		canvas[o + 3] = 255;
	}

	const blitPanel = (srcRgba, panelX) => {
		for (let y = 0; y < h; y++) {
			const srcOff = y * w * 4;
			const dstOff = ((y + headerH) * totalW + panelX) * 4;
			canvas.set(srcRgba.subarray(srcOff, srcOff + w * 4), dstOff);
		}
	};

	blitPanel(refImg.data, 0);
	blitPanel(natImg.data, w + sep);
	blitPanel(heatmapRgba, (w + sep) * 2);

	drawText(canvas, totalW, totalH, labelLeft, 8, 7, 220, 235, 255, 2);
	drawText(canvas, totalW, totalH, labelMid, w + sep + 8, 7, 170, 255, 190, 2);
	drawText(canvas, totalW, totalH, labelRight, (w + sep) * 2 + 8, 7, 255, 145, 145, 2);

	return encodePng(canvas, totalW, totalH);
}

// ---------------------------------------------------------------------------
// Region geometry per edition
// ---------------------------------------------------------------------------

function getRegions(edition, w, h) {
	const taskbarHeights = {
		win2k: 28,
		winxp: 30,
		tiny7: 40,
		tiny81: 40,
		tiny10: 40,
		tiny11: 48,
	};
	const tbH = taskbarHeights[edition] || 40;
	const tbY = Math.max(0, h - tbH);

	const startRect = edition === 'tiny11'
		? { x: Math.round(w * 0.36), y: tbY, w: Math.round(w * 0.28), h: tbH }
		: { x: 0, y: tbY, w: Math.min(120, Math.round(w * 0.15)), h: tbH };

	const trayW = Math.min(180, Math.round(w * 0.22));

	return {
		topLeftIcons: {
			x: 0,
			y: 0,
			w: Math.round(w * 0.22),
			h: Math.round(tbY * 0.62),
		},
		centerDesktop: {
			x: Math.round(w * 0.22),
			y: Math.round(tbY * 0.08),
			w: Math.round(w * 0.66),
			h: Math.round(tbY * 0.84),
		},
		bottomTaskbar: {
			x: 0,
			y: tbY,
			w,
			h: tbH,
		},
		startButton: startRect,
		trayArea: {
			x: Math.max(0, w - trayW),
			y: tbY,
			w: trayW,
			h: tbH,
		},
	};
}

// ---------------------------------------------------------------------------
// Targets: 6 Windows editions + optional core-app captures
// ---------------------------------------------------------------------------

const EDITION_TARGETS = [
	{
		id: 'win2k',
		edition: 'win2k',
		kind: 'desktop',
		label: 'Windows 2000',
		refCandidates: [
			join(PARITY_DIR, 'real-ref-win2k.png'),
			join(BRAIN_REF_DIR, 'real-ref-win2k.png'),
			join(REFS_CACHE_DIR, 'real-ref-win2k.png'),
		],
		rustFallback: true,
		nativeSteps: [],
	},
	{
		id: 'winxp',
		edition: 'winxp',
		kind: 'desktop',
		label: 'Windows XP',
		refCandidates: [
			join(PARITY_DIR, 'real-ref-winxp.png'),
			join(BRAIN_REF_DIR, 'real-ref-winxp.png'),
			join(REFS_CACHE_DIR, 'real-ref-winxp.png'),
		],
		rustFallback: true,
		nativeSteps: [],
	},
	{
		id: 'tiny7',
		edition: 'tiny7',
		kind: 'desktop',
		label: 'Windows 7 (Tiny 7)',
		refCandidates: [
			join(PARITY_DIR, 'real-ref-tiny7.png'),
			join(BRAIN_REF_DIR, 'real-ref-tiny7.png'),
			join(BRAIN_REF_DIR, 'win7-real-desktop-verified.png'),
			join(REFS_CACHE_DIR, 'real-ref-tiny7.png'),
		],
		rustFallback: true,
		nativeSteps: [],
	},
	{
		id: 'tiny81',
		edition: 'tiny81',
		kind: 'desktop',
		label: 'Windows 8.1 (Tiny 8.1)',
		refCandidates: [
			join(PARITY_DIR, 'real-ref-tiny81.png'),
			join(BRAIN_REF_DIR, 'real-ref-tiny81.png'),
			join(BRAIN_SCRATCH_REF_DIR, 'tiny81.png'),
			join(REFS_CACHE_DIR, 'real-ref-tiny81.png'),
		],
		rustFallback: false,
		nativeSteps: [],
	},
	{
		id: 'tiny10',
		edition: 'tiny10',
		kind: 'desktop',
		label: 'Windows 10 (Tiny 10)',
		refCandidates: [
			join(PARITY_DIR, 'real-ref-tiny10.png'),
			join(BRAIN_REF_DIR, 'real-ref-tiny10.png'),
			join(BRAIN_SCRATCH_REF_DIR, 'tiny10.png'),
			join(REFS_CACHE_DIR, 'real-ref-tiny10.png'),
		],
		rustFallback: true,
		nativeSteps: [],
	},
	{
		id: 'tiny11',
		edition: 'tiny11',
		kind: 'desktop',
		label: 'Windows 11 (Tiny 11)',
		refCandidates: [
			join(PARITY_DIR, 'real-ref-tiny11.png'),
			join(BRAIN_REF_DIR, 'real-ref-tiny11.png'),
			join(BRAIN_SCRATCH_REF_DIR, 'tiny11.png'),
			join(REFS_CACHE_DIR, 'real-ref-tiny11.png'),
		],
		rustFallback: false,
		nativeSteps: [],
	},
];

const CORE_APP_TARGETS = [
	{
		id: 'tiny10-start',
		edition: 'tiny10',
		kind: 'app',
		label: 'Windows 10 Start Menu',
		refCandidates: [
			join(PARITY_DIR, 'real-ref-tiny10-start.png'),
			join(BRAIN_REF_DIR, 'real-ref-tiny10-start.png'),
			join(BRAIN_SCRATCH_REF_DIR, 'tiny10_start.png'),
		],
		rustFallback: false,
		nativeStepsForSize: (_w, h) => ['--abs', `20,${h - 18},1`, '--frames', '1', '--abs', `20,${h - 18},0`, '--frames', '3'],
	},
	{
		id: 'tiny81-start',
		edition: 'tiny81',
		kind: 'app',
		label: 'Windows 8.1 Start',
		refCandidates: [
			join(PARITY_DIR, 'real-ref-tiny81-start.png'),
			join(BRAIN_REF_DIR, 'real-ref-tiny81-start.png'),
			join(BRAIN_SCRATCH_REF_DIR, 'tiny81_start.png'),
		],
		rustFallback: false,
		nativeStepsForSize: (_w, h) => ['--abs', `20,${h - 18},1`, '--frames', '1', '--abs', `20,${h - 18},0`, '--frames', '3'],
	},
];

function resolveReference(target) {
	for (const candidate of target.refCandidates) {
		if (existsSync(candidate)) {
			return { path: candidate, source: 'existing-ref' };
		}
	}
	if (!target.rustFallback) return null;

	mkdirSync(REFS_CACHE_DIR, { recursive: true });
	const cachedPath = join(REFS_CACHE_DIR, `real-ref-${target.id}.png`);
	execFileSync(VIBEBOX_BIN, [
		'run',
		'--engine=rust',
		target.edition,
		'--frames',
		'1',
		'--png',
		cachedPath,
	], {
		cwd: REPO_ROOT,
		stdio: ['ignore', 'pipe', 'pipe'],
		timeout: 60000,
	});
	return { path: cachedPath, source: 'live-rust-boot' };
}

function captureNative(target, width, height, outPngPath) {
	const extraSteps = target.nativeStepsForSize
		? target.nativeStepsForSize(width, height)
		: (target.nativeSteps || []);
	const args = [
		'run',
		'--engine=native',
		target.edition,
		'--resize',
		`${width}x${height}`,
		'--frames',
		'2',
		...extraSteps,
		'--png',
		outPngPath,
	];
	const t0 = performance.now();
	execFileSync(VIBEBOX_BIN, args, {
		cwd: REPO_ROOT,
		stdio: ['ignore', 'pipe', 'pipe'],
		timeout: 30000,
	});
	return +(performance.now() - t0).toFixed(1);
}

// ---------------------------------------------------------------------------
// Main runner
// ---------------------------------------------------------------------------

function pad(str, len, right = false) {
	const s = String(str);
	if (s.length >= len) return s;
	return right ? ' '.repeat(len - s.length) + s : s + ' '.repeat(len - s.length);
}

function fmtPct(v) {
	return `${v.toFixed(1)}%`;
}

function main() {
	mkdirSync(OUT_DIR, { recursive: true });

	const allTargets = INCLUDE_APPS
		? [...EDITION_TARGETS, ...CORE_APP_TARGETS]
		: [...EDITION_TARGETS];

	const selected = ONLY_SET
		? allTargets.filter((t) => ONLY_SET.has(t.id) || ONLY_SET.has(t.edition))
		: allTargets;

	if (!selected.length) {
		throw new Error('No targets selected');
	}

	const entries = [];
	const skipped = [];

	for (const target of selected) {
		const ref = resolveReference(target);
		if (!ref) {
			skipped.push({ id: target.id, reason: 'no real-boot reference screenshot found' });
			continue;
		}

		const refImg = decodePng(readFileSync(ref.path));
		const nativePath = join(OUT_DIR, `native-${target.id}.png`);
		const nativeWallMs = captureNative(target, refImg.width, refImg.height, nativePath);
		const rawNatImg = decodePng(readFileSync(nativePath));
		const natImg = resizeBilinear(rawNatImg, refImg.width, refImg.height);

		const refLuma = toLuma(refImg.data, refImg.width, refImg.height);
		const natLuma = toLuma(natImg.data, natImg.width, natImg.height);

		const overall = computeRegionMetrics(
			refImg.data,
			natImg.data,
			refLuma,
			natLuma,
			refImg.width,
			refImg.height,
			{ x: 0, y: 0, w: refImg.width, h: refImg.height },
			DIFF_THRESHOLD,
		);

		const regionDefs = getRegions(target.edition, refImg.width, refImg.height);
		const regions = {};
		for (const [rName, rRect] of Object.entries(regionDefs)) {
			regions[rName] = computeRegionMetrics(
				refImg.data,
				natImg.data,
				refLuma,
				natLuma,
				refImg.width,
				refImg.height,
				rRect,
				DIFF_THRESHOLD,
			);
		}

		const heatmap = buildHeatmap(refImg.data, natImg.data, refImg.width, refImg.height);
		const pairedPath = join(OUT_DIR, `${target.id}-paired.png`);
		const labelLeft = `REAL ${target.id} (${refImg.width}x${refImg.height})`;
		const labelMid = `VIBEDOS NATIVE (${natImg.width}x${natImg.height})`;
		const labelRight = `DIFF HEATMAP SSIM:${overall.ssimPct.toFixed(1)}% MAE:${overall.maePct.toFixed(1)}%`;
		writeFileSync(pairedPath, buildThreePanelPng(refImg, natImg, heatmap, labelLeft, labelMid, labelRight));

		entries.push({
			id: target.id,
			edition: target.edition,
			kind: target.kind,
			label: target.label,
			resolution: `${refImg.width}x${refImg.height}`,
			refPath: ref.path,
			refSource: ref.source,
			nativePath,
			pairedPath,
			nativeWallMs,
			overall,
			regions,
		});
	}

	const desktopEntries = entries.filter((e) => e.kind === 'desktop');
	const avg = (arr, fn) => arr.length ? +(arr.reduce((s, x) => s + fn(x), 0) / arr.length).toFixed(2) : 0;

	const report = {
		generatedAt: new Date().toISOString(),
		outDir: OUT_DIR,
		diffThreshold: DIFF_THRESHOLD,
		vibeboxBin: VIBEBOX_BIN,
		summary: {
			totalTargets: entries.length,
			desktopCount: desktopEntries.length,
			appCount: entries.length - desktopEntries.length,
			meanDesktopSsimPct: avg(desktopEntries, (e) => e.overall.ssimPct),
			meanDesktopMaePct: avg(desktopEntries, (e) => e.overall.maePct),
			meanDesktopContrastPct: avg(desktopEntries, (e) => e.overall.contrastPct),
			meanDesktopStructurePct: avg(desktopEntries, (e) => e.overall.structurePct),
			meanDesktopEdgeShapePct: avg(desktopEntries, (e) => e.overall.edgeShapePct),
		},
		entries,
		skipped,
	};

	const reportPath = join(OUT_DIR, 'report.json');
	writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');

	// Print full scorecard table
	console.log('\nPaired Visual Diff Scorecard (Real Windows Reference vs vibeDOS Native)');
	console.log(`Output directory: ${OUT_DIR}`);
	console.log(`Report JSON:      ${reportPath}\n`);

	const header = [
		pad('Target', 14),
		pad('Size', 9),
		pad('SSIM', 7, true),
		pad('MAE', 7, true),
		pad('Contr', 7, true),
		pad('Shape', 7, true),
		pad('Edge', 7, true),
		pad('Icons', 7, true),
		pad('Center', 7, true),
		pad('Taskbr', 7, true),
		pad('Start', 7, true),
		pad('Tray', 7, true),
		pad('ms', 6, true),
	].join(' | ');
	console.log(header);
	console.log('-'.repeat(header.length));

	for (const e of entries) {
		const row = [
			pad(e.id, 14),
			pad(e.resolution, 9),
			pad(fmtPct(e.overall.ssimPct), 7, true),
			pad(fmtPct(e.overall.maePct), 7, true),
			pad(fmtPct(e.overall.contrastPct), 7, true),
			pad(fmtPct(e.overall.structurePct), 7, true),
			pad(fmtPct(e.overall.edgeShapePct), 7, true),
			pad(fmtPct(e.regions.topLeftIcons.ssimPct), 7, true),
			pad(fmtPct(e.regions.centerDesktop.ssimPct), 7, true),
			pad(fmtPct(e.regions.bottomTaskbar.ssimPct), 7, true),
			pad(fmtPct(e.regions.startButton.ssimPct), 7, true),
			pad(fmtPct(e.regions.trayArea.ssimPct), 7, true),
			pad(e.nativeWallMs.toFixed(0), 6, true),
		].join(' | ');
		console.log(row);
	}

	console.log('-'.repeat(header.length));
	console.log(
		`Desktop Mean (${desktopEntries.length} editions): `
		+ `SSIM ${report.summary.meanDesktopSsimPct.toFixed(2)}% | `
		+ `MAE ${report.summary.meanDesktopMaePct.toFixed(2)}% | `
		+ `Contrast ${report.summary.meanDesktopContrastPct.toFixed(2)}% | `
		+ `Shape ${report.summary.meanDesktopStructurePct.toFixed(2)}% | `
		+ `Edge ${report.summary.meanDesktopEdgeShapePct.toFixed(2)}%`,
	);
	console.log('Region columns show per-region SSIM %. Full per-region MAE/contrast/shape metrics are in report.json.');

	if (skipped.length) {
		console.log('\nSkipped targets:');
		for (const s of skipped) console.log(`  - ${s.id}: ${s.reason}`);
	}
	console.log('');
}

main();
