#!/usr/bin/env node
// Pack X11 Xcursor themes into a single gzipped binary archive:
//   [4 bytes uint32LE headerLen][UTF-8 JSON header][deduplicated PNG payload]
// Usage: node tooling/pack-cursors.mjs

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { deflateSync, gzipSync } from 'node:zlib';

const TARGET_NOMINAL_SIZE = 32;
const OUTPUT_PATH = resolve('public/themes/cursors.pack.gz');

const THEME_SOURCES = [
	{ id: 'Adwaita', dir: '/usr/share/icons/Adwaita', fallbackName: 'Adwaita' },
	{ id: 'Kittydog-Crystal-cursors', dir: '/home/dev/.icons/Kittydog-Crystal-cursors', fallbackName: 'Kittydog Crystal' },
	{ id: 'Lily-Nekosenin', dir: '/home/dev/.icons/Lily-Nekosenin', fallbackName: 'Lily Nekosenin' },
	{ id: 'Sweet-cursors', dir: '/home/dev/.icons/Sweet-cursors', fallbackName: 'Sweet-cursors' },
	{ id: 'WhiteSur-cursors', dir: '/home/dev/.icons/WhiteSur-cursors', fallbackName: 'WhiteSur Cursors' },
];

// Standard CSS cursor roles mapped to candidate Xcursor filenames in priority order.
const ROLE_CANDIDATES = {
	default: ['default', 'left_ptr', 'arrow', 'top_left_arrow'],
	pointer: ['pointer', 'hand2', 'hand1', 'pointing_hand'],
	text: ['text', 'xterm', 'ibeam'],
	wait: ['wait', 'watch'],
	progress: ['progress', 'left_ptr_watch', 'half-busy'],
	help: ['help', 'question_arrow', 'left_ptr_help', 'whats_this'],
	crosshair: ['crosshair', 'cross', 'tcross'],
	move: ['move', 'fleur', 'all-scroll', 'size_all'],
	'all-scroll': ['all-scroll', 'fleur', 'move'],
	grab: ['grab', 'openhand', 'hand1'],
	grabbing: ['grabbing', 'closedhand', 'dnd-move'],
	'not-allowed': ['not-allowed', 'not_allowed', 'crossed_circle', 'forbidden', 'circle'],
	'no-drop': ['no-drop', 'no_drop', 'dnd-no-drop', 'dnd_no_drop', 'not-allowed', 'crossed_circle'],
	copy: ['copy', 'dnd-copy'],
	'ew-resize': ['ew-resize', 'sb_h_double_arrow', 'h_double_arrow', 'size_hor'],
	'ns-resize': ['ns-resize', 'sb_v_double_arrow', 'v_double_arrow', 'size_ver'],
	'nwse-resize': ['nwse-resize', 'bd_double_arrow', 'size_fdiag', 'bottom_right_corner'],
	'nesw-resize': ['nesw-resize', 'fd_double_arrow', 'size_bdiag', 'bottom_left_corner'],
	'col-resize': ['col-resize', 'split_h', 'sb_h_double_arrow'],
	'row-resize': ['row-resize', 'split_v', 'sb_v_double_arrow'],
	'zoom-in': ['zoom-in'],
	'zoom-out': ['zoom-out'],
};

// Exact preview_cursors[] order from xfce4-settings/dialogs/mouse-settings/main.c.
const PREVIEW_CURSORS = [
	'left_ptr',
	'watch',
	'left_ptr_watch',
	'hand2',
	'question_arrow',
	'sb_h_double_arrow',
	'sb_v_double_arrow',
	'bottom_left_corner',
	'bottom_right_corner',
	'fleur',
	'pirate',
	'cross',
	'X_cursor',
	'right_ptr',
	'right_side',
	'sb_right_arrow',
	'sb_right_tee',
	'base_arrow_down',
	'base_arrow_up',
	'bottom_side',
	'bottom_tee',
	'center_ptr',
	'circle',
	'dot_box_mask',
	'draped_box',
	'left_side',
	'left_tee',
	'll_angle',
	'top_side',
	'top_tee',
];

function parseIndexTheme(dir, fallbackName) {
	const indexPath = join(dir, 'index.theme');
	let name = fallbackName;
	let comment = '';
	if (!existsSync(indexPath)) return { name, comment };
	const text = readFileSync(indexPath, 'utf8');
	let inSection = false;
	for (const rawLine of text.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith('#')) continue;
		if (line.startsWith('[')) {
			inSection = line === '[Icon Theme]';
			continue;
		}
		if (!inSection) continue;
		const eq = line.indexOf('=');
		if (eq < 1) continue;
		const key = line.slice(0, eq).trim();
		const value = line.slice(eq + 1).trim();
		if (key === 'Name' && value) name = value;
		if (key === 'Comment') comment = value;
	}
	return { name, comment };
}

function readXcursorFrame(filePath, targetNominal) {
	const buf = readFileSync(filePath);
	if (buf.length < 16 || buf.readUInt32LE(0) !== 0x72756358) {
		throw new Error(`Invalid Xcursor magic in ${filePath}`);
	}
	const headerSize = buf.readUInt32LE(4);
	const tocCount = buf.readUInt32LE(12);
	if (headerSize < 16 || headerSize + tocCount * 12 > buf.length) {
		throw new Error(`Invalid Xcursor TOC in ${filePath}`);
	}
	let bestOffset = -1;
	let bestDistance = Infinity;
	for (let i = 0; i < tocCount; i++) {
		const entry = headerSize + i * 12;
		const type = buf.readUInt32LE(entry);
		if (type !== 0xfffd0002) continue;
		const nominal = buf.readUInt32LE(entry + 4);
		const dist = Math.abs(nominal - targetNominal);
		// Strictly less so we keep the first frame of an animated cursor at the best size.
		if (dist < bestDistance) {
			bestDistance = dist;
			bestOffset = buf.readUInt32LE(entry + 8);
		}
	}
	if (bestOffset < 0 || bestOffset + 36 > buf.length) {
		throw new Error(`No image chunk in ${filePath}`);
	}
	const chunkHeader = buf.readUInt32LE(bestOffset);
	const width = buf.readUInt32LE(bestOffset + 16);
	const height = buf.readUInt32LE(bestOffset + 20);
	const xhot = buf.readUInt32LE(bestOffset + 24);
	const yhot = buf.readUInt32LE(bestOffset + 28);
	const pixelStart = bestOffset + chunkHeader;
	if (!width || !height || width > 256 || height > 256 || pixelStart + width * height * 4 > buf.length) {
		throw new Error(`Invalid image chunk dimensions in ${filePath}`);
	}
	const rgba = Buffer.allocUnsafe(width * height * 4);
	for (let i = 0; i < rgba.length; i += 4) {
		const b = buf[pixelStart + i];
		const g = buf[pixelStart + i + 1];
		const r = buf[pixelStart + i + 2];
		const a = buf[pixelStart + i + 3];
		if (a === 0) {
			rgba[i] = 0;
			rgba[i + 1] = 0;
			rgba[i + 2] = 0;
			rgba[i + 3] = 0;
		} else if (a === 255) {
			rgba[i] = r;
			rgba[i + 1] = g;
			rgba[i + 2] = b;
			rgba[i + 3] = 255;
		} else {
			// Xcursor pixels use premultiplied alpha; convert to straight RGBA for PNG.
			rgba[i] = Math.min(255, Math.round((r * 255) / a));
			rgba[i + 1] = Math.min(255, Math.round((g * 255) / a));
			rgba[i + 2] = Math.min(255, Math.round((b * 255) / a));
			rgba[i + 3] = a;
		}
	}
	return {
		width,
		height,
		xhot: Math.min(width - 1, xhot),
		yhot: Math.min(height - 1, yhot),
		rgba,
	};
}

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
	let c = n;
	for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	CRC_TABLE[n] = c >>> 0;
}

function pngChunk(type, data) {
	const out = Buffer.allocUnsafe(12 + data.length);
	out.writeUInt32BE(data.length, 0);
	out.write(type, 4, 4, 'ascii');
	data.copy(out, 8);
	let crc = 0xffffffff;
	for (let i = 4; i < 8 + data.length; i++) {
		crc = CRC_TABLE[(crc ^ out[i]) & 0xff] ^ (crc >>> 8);
	}
	out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 8 + data.length);
	return out;
}

function encodePng({ width, height, rgba }) {
	const ihdr = Buffer.allocUnsafe(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8; // bit depth
	ihdr[9] = 6; // RGBA
	ihdr[10] = 0;
	ihdr[11] = 0;
	ihdr[12] = 0;

	const stride = width * 4;
	const rows = Buffer.allocUnsafe((stride + 1) * height);
	for (let y = 0; y < height; y++) {
		rows[y * (stride + 1)] = 0; // filter type 0
		rgba.copy(rows, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
	}
	const idat = deflateSync(rows, { level: 9 });
	return Buffer.concat([
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
		pngChunk('IHDR', ihdr),
		pngChunk('IDAT', idat),
		pngChunk('IEND', Buffer.alloc(0)),
	]);
}

const payloadChunks = [];
let payloadOffset = 0;
const dedupByHash = new Map();

function storePng(pngBytes) {
	const hash = createHash('sha256').update(pngBytes).digest('hex');
	const existing = dedupByHash.get(hash);
	if (existing) return existing;
	const slot = [payloadOffset, pngBytes.length];
	payloadChunks.push(pngBytes);
	payloadOffset += pngBytes.length;
	dedupByHash.set(hash, slot);
	return slot;
}

const themes = {};
let totalCursorSlots = 0;

for (const source of THEME_SOURCES) {
	const cursorsDir = join(source.dir, 'cursors');
	if (!existsSync(cursorsDir)) {
		console.warn(`Skipping missing cursor theme: ${source.dir}`);
		continue;
	}
	const meta = parseIndexTheme(source.dir, source.fallbackName);
	const roles = {};
	const preview = [];
	const previewCursors = {};
	const fileCache = new Map();

	const loadFile = (filename) => {
		if (fileCache.has(filename)) return fileCache.get(filename);
		const fullPath = join(cursorsDir, filename);
		if (!existsSync(fullPath)) {
			fileCache.set(filename, null);
			return null;
		}
		try {
			const frame = readXcursorFrame(fullPath, TARGET_NOMINAL_SIZE);
			const png = encodePng(frame);
			const [offset, length] = storePng(png);
			const entry = [offset, length, frame.width, frame.height, frame.xhot, frame.yhot];
			fileCache.set(filename, entry);
			totalCursorSlots++;
			return entry;
		} catch (err) {
			console.warn(`Failed to decode ${fullPath}: ${err.message}`);
			fileCache.set(filename, null);
			return null;
		}
	};

	for (const [role, candidates] of Object.entries(ROLE_CANDIDATES)) {
		for (const candidate of candidates) {
			const entry = loadFile(candidate);
			if (entry) {
				roles[role] = entry;
				break;
			}
		}
	}

	for (const name of PREVIEW_CURSORS) {
		const entry = loadFile(name);
		if (entry) {
			preview.push(name);
			previewCursors[name] = entry;
		}
	}

	themes[source.id] = {
		id: source.id,
		name: meta.name,
		comment: meta.comment,
		roles,
		preview,
		previewCursors,
	};
	console.log(
		`Packed ${source.id} (${meta.name}): ${Object.keys(roles).length} roles, ${preview.length} preview cursors`,
	);
}

const headerJson = JSON.stringify({ version: 1, themes });
const headerBytes = Buffer.from(headerJson, 'utf8');
const lenBuf = Buffer.allocUnsafe(4);
lenBuf.writeUInt32LE(headerBytes.length, 0);
const rawArchive = Buffer.concat([lenBuf, headerBytes, ...payloadChunks]);
const gzipped = gzipSync(rawArchive, { level: 9 });

mkdirSync(dirname(OUTPUT_PATH), { recursive: true });
writeFileSync(OUTPUT_PATH, gzipped);

console.log(
	`Wrote ${OUTPUT_PATH}: ${gzipped.length} bytes gzipped (${rawArchive.length} bytes raw, ${dedupByHash.size} unique PNGs from ${totalCursorSlots} slots)`,
);
