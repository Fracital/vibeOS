#!/usr/bin/env node
// Pure-Node fixer for opaque-corner PNG icon cutouts flagged by
// tooling/audit-all-apps-irregularities.mjs.
//
// Scans public/icons/windows-real/{win31..win11,apps} (or explicit PNG paths),
// identifies icons with a solid opaque uniform border/corner background, and
// applies 4-connected corner flood-fill transparency in place.
//
// Usage:
//   node tooling/fix-opaque-icon-cutouts.mjs [--dry-run] [--tolerance=20] [file1.png ...]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const ICONS_ROOT = path.join(REPO_ROOT, 'public', 'icons', 'windows-real');

const SCAN_SUBDIRS = [
	'win31',
	'win95',
	'win98',
	'winme',
	'winnt4',
	'win2k',
	'winxp',
	'win7',
	'win81',
	'win10',
	'win11',
	'apps',
];

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Precompute CRC32 table for PNG chunk encoding.
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
	let c = n;
	for (let k = 0; k < 8; k++) {
		c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : (c >>> 1) >>> 0;
	}
	CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
	let c = 0xffffffff;
	for (let i = 0; i < buf.length; i++) {
		c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
	}
	return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
	const typeBuf = Buffer.from(type, 'ascii');
	const lenBuf = Buffer.alloc(4);
	lenBuf.writeUInt32BE(data.length, 0);
	const crcInput = Buffer.concat([typeBuf, data]);
	const crcBuf = Buffer.alloc(4);
	crcBuf.writeUInt32BE(crc32(crcInput), 0);
	return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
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

export function decodePngRgba(buf) {
	if (!Buffer.isBuffer(buf) || buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) {
		throw new Error('Invalid PNG file');
	}

	let offset = 8;
	let width = 0;
	let height = 0;
	let bitDepth = 0;
	let colorType = -1;
	let plte = null;
	let trns = null;
	const idatChunks = [];

	while (offset + 12 <= buf.length) {
		const length = buf.readUInt32BE(offset);
		const type = buf.toString('ascii', offset + 4, offset + 8);
		const dataStart = offset + 8;
		const dataEnd = dataStart + length;
		if (dataEnd + 4 > buf.length) {
			throw new Error(`Truncated PNG chunk ${type}`);
		}
		const data = buf.subarray(dataStart, dataEnd);

		if (type === 'IHDR') {
			width = data.readUInt32BE(0);
			height = data.readUInt32BE(4);
			bitDepth = data[8];
			colorType = data[9];
			if (data[10] !== 0 || data[11] !== 0 || data[12] !== 0) {
				throw new Error('Unsupported PNG compression, filter, or interlace');
			}
		} else if (type === 'PLTE') {
			plte = data;
		} else if (type === 'tRNS') {
			trns = data;
		} else if (type === 'IDAT') {
			idatChunks.push(data);
		} else if (type === 'IEND') {
			break;
		}
		offset = dataEnd + 4;
	}

	const samplesPerPixel =
		colorType === 0 ? 1 :
		colorType === 2 ? 3 :
		colorType === 3 ? 1 :
		colorType === 4 ? 2 :
		colorType === 6 ? 4 : 0;
	if (width === 0 || height === 0 || samplesPerPixel === 0 || idatChunks.length === 0) {
		throw new Error('Incomplete PNG header or image data');
	}

	const raw = zlib.inflateSync(Buffer.concat(idatChunks));
	const bitsPerPixel = samplesPerPixel * bitDepth;
	const stride = Math.ceil((width * bitsPerPixel) / 8);
	const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8));
	const prev = Buffer.alloc(stride);
	const cur = Buffer.alloc(stride);
	const rgba = new Uint8Array(width * height * 4);

	let trnsGray = -1;
	let trnsRgb = null;
	if (colorType === 0 && trns && trns.length >= 2) {
		trnsGray = trns.readUInt16BE(0);
	} else if (colorType === 2 && trns && trns.length >= 6) {
		trnsRgb = [trns.readUInt16BE(0), trns.readUInt16BE(2), trns.readUInt16BE(4)];
	}

	for (let y = 0; y < height; y++) {
		const rowOffset = y * (stride + 1);
		const filter = raw[rowOffset];
		for (let i = 0; i < stride; i++) {
			const x = raw[rowOffset + 1 + i];
			const a = i >= bpp ? cur[i - bpp] : 0;
			const b = prev[i];
			const c = i >= bpp ? prev[i - bpp] : 0;
			let val = x;
			if (filter === 1) val = (x + a) & 0xff;
			else if (filter === 2) val = (x + b) & 0xff;
			else if (filter === 3) val = (x + ((a + b) >> 1)) & 0xff;
			else if (filter === 4) val = (x + paethPredictor(a, b, c)) & 0xff;
			cur[i] = val;
		}

		for (let px = 0; px < width; px++) {
			const outIdx = (y * width + px) * 4;
			if (colorType === 6) {
				if (bitDepth === 8) {
					rgba[outIdx] = cur[px * 4];
					rgba[outIdx + 1] = cur[px * 4 + 1];
					rgba[outIdx + 2] = cur[px * 4 + 2];
					rgba[outIdx + 3] = cur[px * 4 + 3];
				} else {
					rgba[outIdx] = cur[px * 8];
					rgba[outIdx + 1] = cur[px * 8 + 2];
					rgba[outIdx + 2] = cur[px * 8 + 4];
					rgba[outIdx + 3] = cur[px * 8 + 6];
				}
			} else if (colorType === 2) {
				let r;
				let g;
				let b;
				let r16;
				let g16;
				let b16;
				if (bitDepth === 8) {
					r = cur[px * 3];
					g = cur[px * 3 + 1];
					b = cur[px * 3 + 2];
					r16 = r;
					g16 = g;
					b16 = b;
				} else {
					r16 = cur.readUInt16BE(px * 6);
					g16 = cur.readUInt16BE(px * 6 + 2);
					b16 = cur.readUInt16BE(px * 6 + 4);
					r = r16 >> 8;
					g = g16 >> 8;
					b = b16 >> 8;
				}
				const isTrans = trnsRgb && r16 === trnsRgb[0] && g16 === trnsRgb[1] && b16 === trnsRgb[2];
				rgba[outIdx] = r;
				rgba[outIdx + 1] = g;
				rgba[outIdx + 2] = b;
				rgba[outIdx + 3] = isTrans ? 0 : 255;
			} else if (colorType === 3) {
				let idx = 0;
				if (bitDepth === 8) {
					idx = cur[px];
				} else {
					const pixelsPerByte = 8 / bitDepth;
					const byteVal = cur[Math.floor(px / pixelsPerByte)];
					const shift = 8 - bitDepth * ((px % pixelsPerByte) + 1);
					const mask = (1 << bitDepth) - 1;
					idx = (byteVal >> shift) & mask;
				}
				rgba[outIdx] = plte[idx * 3];
				rgba[outIdx + 1] = plte[idx * 3 + 1];
				rgba[outIdx + 2] = plte[idx * 3 + 2];
				rgba[outIdx + 3] = trns && idx < trns.length ? trns[idx] : 255;
			} else if (colorType === 0) {
				let sample = 0;
				let scaled = 0;
				if (bitDepth === 16) {
					sample = cur.readUInt16BE(px * 2);
					scaled = sample >> 8;
				} else if (bitDepth === 8) {
					sample = cur[px];
					scaled = sample;
				} else {
					const pixelsPerByte = 8 / bitDepth;
					const byteVal = cur[Math.floor(px / pixelsPerByte)];
					const shift = 8 - bitDepth * ((px % pixelsPerByte) + 1);
					const mask = (1 << bitDepth) - 1;
					sample = (byteVal >> shift) & mask;
					scaled = Math.round((sample * 255) / mask);
				}
				rgba[outIdx] = scaled;
				rgba[outIdx + 1] = scaled;
				rgba[outIdx + 2] = scaled;
				rgba[outIdx + 3] = sample === trnsGray ? 0 : 255;
			} else if (colorType === 4) {
				const g = bitDepth === 8 ? cur[px * 2] : cur[px * 4];
				const a = bitDepth === 8 ? cur[px * 2 + 1] : cur[px * 4 + 2];
				rgba[outIdx] = g;
				rgba[outIdx + 1] = g;
				rgba[outIdx + 2] = g;
				rgba[outIdx + 3] = a;
			}
		}

		cur.copy(prev);
	}

	return { width, height, data: rgba };
}

export function encodePngRgba(width, height, rgba) {
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8; // bit depth
	ihdr[9] = 6; // color type RGBA
	ihdr[10] = 0; // compression
	ihdr[11] = 0; // filter
	ihdr[12] = 0; // interlace

	const stride = width * 4;
	const raw = Buffer.alloc(height * (stride + 1));
	for (let y = 0; y < height; y++) {
		const dst = y * (stride + 1);
		raw[dst] = 0; // filter None
		const src = y * stride;
		for (let i = 0; i < stride; i++) {
			raw[dst + 1 + i] = rgba[src + i];
		}
	}

	const compressed = zlib.deflateSync(raw, { level: 9 });
	return Buffer.concat([
		PNG_SIG,
		makePngChunk('IHDR', ihdr),
		makePngChunk('IDAT', compressed),
		makePngChunk('IEND', Buffer.alloc(0)),
	]);
}

function colorDiff(r1, g1, b1, r2, g2, b2) {
	return Math.max(Math.abs(r1 - r2), Math.abs(g1 - g2), Math.abs(b1 - b2));
}

function getPixel(img, x, y) {
	const i = (y * img.width + x) * 4;
	return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]];
}

// Mirrors the opaque-corner cutout detector in tooling/audit-all-apps-irregularities.mjs.
export function detectOpaqueCornerCutout(img) {
	const c00 = getPixel(img, 0, 0);
	const c10 = getPixel(img, img.width - 1, 0);
	const c01 = getPixel(img, 0, img.height - 1);
	const c11 = getPixel(img, img.width - 1, img.height - 1);
	const cornersOpaque = c00[3] >= 245 && c10[3] >= 245 && c01[3] >= 245 && c11[3] >= 245;
	if (!cornersOpaque) return null;

	const cornersUniform =
		colorDiff(c00[0], c00[1], c00[2], c10[0], c10[1], c10[2]) <= 12 &&
		colorDiff(c00[0], c00[1], c00[2], c01[0], c01[1], c01[2]) <= 12 &&
		colorDiff(c00[0], c00[1], c00[2], c11[0], c11[1], c11[2]) <= 12;
	if (!cornersUniform) return null;

	let borderTotal = 0;
	let borderMatch = 0;
	for (let x = 0; x < img.width; x++) {
		for (const y of [0, img.height - 1]) {
			const p = getPixel(img, x, y);
			borderTotal++;
			if (p[3] >= 245 && colorDiff(p[0], p[1], p[2], c00[0], c00[1], c00[2]) <= 12) {
				borderMatch++;
			}
		}
	}
	for (let y = 1; y < img.height - 1; y++) {
		for (const x of [0, img.width - 1]) {
			const p = getPixel(img, x, y);
			borderTotal++;
			if (p[3] >= 245 && colorDiff(p[0], p[1], p[2], c00[0], c00[1], c00[2]) <= 12) {
				borderMatch++;
			}
		}
	}

	let transparentPixels = 0;
	let nonCornerPixels = 0;
	const totalPixels = img.width * img.height;
	for (let i = 0; i < img.data.length; i += 4) {
		if (img.data[i + 3] < 245) {
			transparentPixels++;
		} else if (colorDiff(img.data[i], img.data[i + 1], img.data[i + 2], c00[0], c00[1], c00[2]) > 20) {
			nonCornerPixels++;
		}
	}

	const borderMatchPct = borderTotal > 0 ? (borderMatch / borderTotal) * 100 : 0;
	const transparentPct = (transparentPixels / totalPixels) * 100;
	if (borderMatchPct >= 75 && transparentPct < 5 && nonCornerPixels > 0) {
		return {
			cornerRgb: [
				Math.round((c00[0] + c10[0] + c01[0] + c11[0]) / 4),
				Math.round((c00[1] + c10[1] + c01[1] + c11[1]) / 4),
				Math.round((c00[2] + c10[2] + c01[2] + c11[2]) / 4),
			],
			borderMatchPct: Number(borderMatchPct.toFixed(1)),
		};
	}
	return null;
}

// 4-connected BFS flood fill starting from the four corners, clearing pixels
// whose RGB matches the corner background within tolerance.
export function floodFillCornerTransparency(img, cornerRgb, tolerance = 20) {
	const { width, height, data } = img;
	const out = new Uint8Array(data);
	const visited = new Uint8Array(width * height);
	const queue = [];

	const enqueue = (x, y) => {
		if (x < 0 || x >= width || y < 0 || y >= height) return;
		const pos = y * width + x;
		if (visited[pos]) return;
		const idx = pos * 4;
		if (out[idx + 3] === 0) {
			visited[pos] = 1;
			return;
		}
		if (colorDiff(out[idx], out[idx + 1], out[idx + 2], cornerRgb[0], cornerRgb[1], cornerRgb[2]) <= tolerance) {
			visited[pos] = 1;
			queue.push(pos);
		}
	};

	enqueue(0, 0);
	enqueue(width - 1, 0);
	enqueue(0, height - 1);
	enqueue(width - 1, height - 1);

	let cleared = 0;
	let head = 0;
	while (head < queue.length) {
		const pos = queue[head++];
		const idx = pos * 4;
		out[idx] = 0;
		out[idx + 1] = 0;
		out[idx + 2] = 0;
		out[idx + 3] = 0;
		cleared++;

		const x = pos % width;
		const y = (pos - x) / width;
		enqueue(x - 1, y);
		enqueue(x + 1, y);
		enqueue(x, y - 1);
		enqueue(x, y + 1);
	}

	return { data: out, cleared };
}

function collectCandidatePngs(explicitPaths) {
	if (explicitPaths.length > 0) {
		return explicitPaths.map((p) => path.resolve(process.cwd(), p));
	}
	const files = [];
	for (const sub of SCAN_SUBDIRS) {
		const dir = path.join(ICONS_ROOT, sub);
		if (!fs.existsSync(dir)) continue;
		const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
		for (const ent of entries) {
			if (ent.isFile() && ent.name.toLowerCase().endsWith('.png')) {
				files.push(path.join(dir, ent.name));
			}
		}
	}
	return files;
}

function parseArgs(argv) {
	const opts = {
		dryRun: false,
		tolerance: 20,
		files: [],
	};
	for (const arg of argv) {
		if (arg === '--dry-run') {
			opts.dryRun = true;
		} else if (arg.startsWith('--tolerance=')) {
			const n = Number(arg.slice('--tolerance='.length));
			if (!Number.isFinite(n) || n < 0 || n > 255) {
				throw new Error(`Invalid tolerance: ${arg}`);
			}
			opts.tolerance = n;
		} else if (!arg.startsWith('-')) {
			opts.files.push(arg);
		}
	}
	return opts;
}

function main() {
	const opts = parseArgs(process.argv.slice(2));
	const candidates = collectCandidatePngs(opts.files);
	let fixedCount = 0;

	for (const fullPath of candidates) {
		const relPath = path.relative(REPO_ROOT, fullPath);
		const buf = fs.readFileSync(fullPath);
		const img = decodePngRgba(buf);
		const cutout = detectOpaqueCornerCutout(img);
		if (!cutout) continue;

		const { data, cleared } = floodFillCornerTransparency(img, cutout.cornerRgb, opts.tolerance);
		const totalPixels = img.width * img.height;
		const clearedPct = ((cleared / totalPixels) * 100).toFixed(1);

		if (cleared === 0) {
			console.log(`SKIP ${relPath}: flood fill cleared 0 pixels`);
			continue;
		}

		if (!opts.dryRun) {
			const encoded = encodePngRgba(img.width, img.height, data);
			fs.writeFileSync(fullPath, encoded);
		}

		fixedCount++;
		const verb = opts.dryRun ? 'WOULD FIX' : 'FIXED';
		console.log(
			`${verb} ${relPath} (${img.width}x${img.height}, bg=rgb(${cutout.cornerRgb.join(',')}), cleared=${cleared}/${totalPixels} [${clearedPct}%])`
		);
	}

	console.log(
		`Done: scanned ${candidates.length} PNGs, ${opts.dryRun ? 'would fix' : 'fixed'} ${fixedCount} opaque-corner cutouts.`
	);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
	main();
}
