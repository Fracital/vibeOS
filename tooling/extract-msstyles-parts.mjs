#!/usr/bin/env node
// Locate and extract authentic Windows .msstyles 9-slice theme bitmaps and
// SIZINGMARGINS metadata from local Windows caches and theme directories into
// public/icons/windows-real/msstyles/ + manifest.json.
//
// Supported sources (checked in order, zero procedural graphics):
//   1. PE .msstyles binaries (luna.msstyles, lunar.msstyles, aero.msstyles)
//      in /home/dev/.cache/vibebox/rsrc/, /home/dev/.cache/vibeos-vpack/,
//      public/icons/windows-real/, or --extra-dir <path>.
//      Parses PE .rsrc (CMAP + VARIANT + IMAGE/STREAM PNGs for Vista+, and
//      BITMAP DIB + TEXTFILE INI for XP v1 .msstyles).
//   2. Authentic pre-extracted Windows 7 Aero Start orb and DWM caption sprites
//      in public/icons/windows-real/win7-aero/.
//   3. Authentic pre-extracted .msstyles 9-slice control atlases in
//      themes/msstyles/{winxp,win7,win81,win10,win11}/.
//
// Usage:
//   node tooling/extract-msstyles-parts.mjs [--out <dir>] [--extra-dir <dir>]

import { createHash } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, relative, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const HOME = homedir();

const DEFAULT_OUT_DIR = join(REPO_ROOT, 'public/icons/windows-real/msstyles');
const CACHE_VPACK_DIR = join(HOME, '.cache/vibeos-vpack');
const CACHE_VIBEBOX_DIR = join(HOME, '.cache/vibebox');
const CACHE_RSRC_DIR = join(CACHE_VIBEBOX_DIR, 'rsrc');
const WINDOWS_REAL_DIR = join(REPO_ROOT, 'public/icons/windows-real');
const WIN7_AERO_DIR = join(WINDOWS_REAL_DIR, 'win7-aero');
const THEMES_MSSTYLES_DIR = join(REPO_ROOT, 'themes/msstyles');

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Standard CRC32 table used only when converting authentic XP BITMAP DIB
// resources into lossless PNG files.
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
	let c = i;
	for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
	CRC_TABLE[i] = c >>> 0;
}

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
	const crcBuf = Buffer.alloc(4);
	crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
	return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodeRgbaPng(width, height, rgba) {
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8;
	ihdr[9] = 6;
	const stride = width * 4;
	const raw = Buffer.alloc((stride + 1) * height);
	for (let y = 0; y < height; y++) {
		raw[y * (stride + 1)] = 0;
		rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
	}
	const idat = deflateSync(raw, { level: 9 });
	return Buffer.concat([
		PNG_SIG,
		pngChunk('IHDR', ihdr),
		pngChunk('IDAT', idat),
		pngChunk('IEND', Buffer.alloc(0)),
	]);
}

function readPngInfo(buf) {
	if (!Buffer.isBuffer(buf) || buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIG)) {
		return null;
	}
	if (buf.subarray(12, 16).toString('ascii') !== 'IHDR') {
		return null;
	}
	const width = buf.readUInt32BE(16);
	const height = buf.readUInt32BE(20);
	const bitDepth = buf[24];
	const colorType = buf[25];
	if (width <= 0 || height <= 0) return null;
	return { width, height, bitDepth, colorType };
}

function sha256Hex(buf) {
	return createHash('sha256').update(buf).digest('hex');
}

// Convert a Windows RT_BITMAP DIB payload (BITMAPINFOHEADER + pixels, no
// 14-byte BITMAPFILEHEADER) from an XP v1 .msstyles into a lossless RGBA PNG.
function dibToPng(dib) {
	if (dib.length < 40) return null;
	const hdrSize = dib.readUInt32LE(0);
	if (hdrSize < 40 || hdrSize > dib.length) return null;
	const width = dib.readInt32LE(4);
	const rawHeight = dib.readInt32LE(8);
	const height = Math.abs(rawHeight);
	const topDown = rawHeight < 0;
	const bpp = dib.readUInt16LE(14);
	const compression = dib.readUInt32LE(16);
	if (width <= 0 || height <= 0 || (compression !== 0 && compression !== 3)) {
		return null;
	}
	if (bpp !== 24 && bpp !== 32) return null;
	const pixelOff = hdrSize + (compression === 3 && hdrSize === 40 ? 12 : 0);
	const rowStride = Math.floor((width * bpp + 31) / 32) * 4;
	if (pixelOff + rowStride * height > dib.length) return null;

	const rgba = Buffer.alloc(width * height * 4);
	for (let y = 0; y < height; y++) {
		const srcY = topDown ? y : (height - 1 - y);
		const srcRow = pixelOff + srcY * rowStride;
		const dstRow = y * width * 4;
		for (let x = 0; x < width; x++) {
			const si = srcRow + x * (bpp / 8);
			const di = dstRow + x * 4;
			const b = dib[si];
			const g = dib[si + 1];
			const r = dib[si + 2];
			let a = bpp === 32 ? dib[si + 3] : 255;
			// XP 24-bit theme bitmaps use magic pink (255, 0, 255) for transparency.
			if (bpp === 24 && r === 255 && g === 0 && b === 255) {
				a = 0;
			}
			rgba[di] = r;
			rgba[di + 1] = g;
			rgba[di + 2] = b;
			rgba[di + 3] = a;
		}
	}
	return encodeRgbaPng(width, height, rgba);
}

// Parse PE32 / PE32+ .rsrc section into a 3-level resource tree.
function parsePeResources(buf) {
	if (buf.length < 0x40 || buf.readUInt16LE(0) !== 0x5a4d) {
		throw new Error('Not a valid MZ/PE file');
	}
	const peOff = buf.readUInt32LE(0x3c);
	if (peOff + 24 > buf.length || buf.readUInt32LE(peOff) !== 0x00004550) {
		throw new Error('Missing PE signature');
	}
	const numSections = buf.readUInt16LE(peOff + 6);
	const optSize = buf.readUInt16LE(peOff + 20);
	const secOff = peOff + 24 + optSize;
	const sections = [];
	for (let i = 0; i < numSections; i++) {
		const o = secOff + i * 40;
		if (o + 40 > buf.length) break;
		sections.push({
			name: buf.subarray(o, o + 8).toString('ascii').replace(/\0+$/, ''),
			vSize: buf.readUInt32LE(o + 8),
			vAddr: buf.readUInt32LE(o + 12),
			rawSize: buf.readUInt32LE(o + 16),
			rawPtr: buf.readUInt32LE(o + 20),
		});
	}
	const rsrc = sections.find((s) => s.name === '.rsrc');
	if (!rsrc) {
		throw new Error('PE file has no .rsrc section');
	}
	const rvaToOff = (rva) => {
		for (const s of sections) {
			const span = Math.max(s.vSize, s.rawSize);
			if (rva >= s.vAddr && rva < s.vAddr + span) {
				return s.rawPtr + (rva - s.vAddr);
			}
		}
		return -1;
	};
	const readU16Name = (relOff) => {
		const abs = rsrc.rawPtr + relOff;
		if (abs + 2 > buf.length) return '';
		const len = buf.readUInt16LE(abs);
		return buf.subarray(abs + 2, abs + 2 + len * 2).toString('utf16le');
	};
	const walkDir = (relOff, depth = 0) => {
		if (depth > 4) return [];
		const base = rsrc.rawPtr + relOff;
		if (base + 16 > buf.length) return [];
		const named = buf.readUInt16LE(base + 12);
		const ided = buf.readUInt16LE(base + 14);
		const entries = [];
		for (let i = 0; i < named + ided; i++) {
			const eo = base + 16 + i * 8;
			if (eo + 8 > buf.length) break;
			const nameOrId = buf.readUInt32LE(eo);
			const dataOrSub = buf.readUInt32LE(eo + 4);
			const key = (nameOrId & 0x80000000)
				? readU16Name(nameOrId & 0x7fffffff)
				: nameOrId;
			if (dataOrSub & 0x80000000) {
				entries.push({ key, children: walkDir(dataOrSub & 0x7fffffff, depth + 1) });
			} else {
				const doff = rsrc.rawPtr + dataOrSub;
				if (doff + 16 > buf.length) continue;
				const dataRva = buf.readUInt32LE(doff);
				const size = buf.readUInt32LE(doff + 4);
				const fileOff = rvaToOff(dataRva);
				if (fileOff >= 0 && fileOff + size <= buf.length) {
					entries.push({ key, fileOff, size, data: buf.subarray(fileOff, fileOff + size) });
				}
			}
		}
		return entries;
	};
	return walkDir(0);
}

function indexResourcesByType(tree) {
	const byType = new Map();
	for (const typeNode of tree) {
		const map = new Map();
		for (const item of typeNode.children || []) {
			const leaf = (item.children && item.children[0]) || item;
			if (leaf && leaf.data) {
				map.set(item.key, leaf.data);
			}
		}
		byType.set(typeNode.key, map);
	}
	return byType;
}

// Parse Vista/7/8/10/11 MSSTYLES v2 CMAP + VARIANT tables.
// Every VARIANT record begins with a 32-byte header:
//   +0  propId   (TMT_* property id)
//   +4  typeId   (TMT_* value type)
//   +8  classId  (index into CMAP UTF-16LE string list)
//   +12 partId
//   +16 stateId
//   +20 resId    (non-zero when referencing an external IMAGE/STRING resource;
//                 in that case the record has no inline payload)
//   +24 reserved
//   +28 size     (inline payload byte count when resId === 0, padded to 8 bytes)
function parseMsstylesV2Variant(byType) {
	const cmapMap = byType.get('CMAP');
	const variantMap = byType.get('VARIANT');
	if (!cmapMap || !variantMap) return null;

	const cmapBuf = cmapMap.values().next().value;
	const variantBuf = variantMap.get('NORMAL') || variantMap.values().next().value;
	if (!cmapBuf || !variantBuf) return null;

	const classes = cmapBuf.toString('utf16le').split('\0').filter(Boolean);
	const parts = new Map();
	let off = 0;
	let recordCount = 0;

	while (off + 32 <= variantBuf.length) {
		const propId = variantBuf.readUInt32LE(off);
		const classId = variantBuf.readUInt32LE(off + 8);
		const partId = variantBuf.readUInt32LE(off + 12);
		const stateId = variantBuf.readUInt32LE(off + 16);
		const resId = variantBuf.readUInt32LE(off + 20);
		const size = variantBuf.readUInt32LE(off + 28);

		const className = classes[classId] || `class_${classId}`;
		const key = `${className}#${partId}#${stateId}`;
		let rec = parts.get(key);
		if (!rec) {
			rec = { className, partId, stateId };
			parts.set(key, rec);
		}

		if (resId !== 0) {
			if (propId === 3001) rec.imageFile = resId;
			else if (propId === 3002 && !rec.imageFile) rec.imageFile = resId;
			else if (propId === 3003 && !rec.imageFile) rec.imageFile = resId;
			off += 32;
		} else {
			const payload = variantBuf.subarray(off + 32, off + 32 + size);
			if (propId === 3601 && size === 16) {
				rec.sizingMargins = [
					payload.readInt32LE(0),
					payload.readInt32LE(4),
					payload.readInt32LE(8),
					payload.readInt32LE(12),
				];
			} else if (propId === 3602 && size === 16) {
				rec.contentMargins = [
					payload.readInt32LE(0),
					payload.readInt32LE(4),
					payload.readInt32LE(8),
					payload.readInt32LE(12),
				];
			} else if (propId === 2401 && size >= 4) {
				rec.imageCount = payload.readInt32LE(0);
			} else if (propId === 4011 && size >= 4) {
				rec.imageLayout = payload.readInt32LE(0) === 1 ? 'horizontal' : 'vertical';
			} else if (propId === 4012 && size >= 4) {
				const st = payload.readInt32LE(0);
				rec.sizingType = st === 0 ? 'truesize' : (st === 1 ? 'stretch' : 'tile');
			}
			off += 32 + ((size + 7) & ~7);
		}
		recordCount++;
	}

	return {
		format: 'msstyles-v2',
		classCount: classes.length,
		recordCount,
		exactStreamMatch: off === variantBuf.length,
		parts,
	};
}

// Curated high-value 9-slice parts to extract directly from MSSTYLES v2 PE
// IMAGE resources. Each entry tries candidate (className, partId) pairs in
// priority order so both Windows 7 and Windows 11 aero.msstyles resolve cleanly.
const CURATED_V2_PARTS = [
	{
		name: 'button-push',
		role: 'push-button',
		candidates: [['Button', 1]],
	},
	{
		name: 'button-radio',
		role: 'radio-button',
		candidates: [['Button', 2]],
	},
	{
		name: 'button-checkbox',
		role: 'checkbox',
		candidates: [['Button', 3]],
	},
	{
		name: 'button-groupbox',
		role: 'groupbox',
		candidates: [['Button', 4]],
	},
	{
		name: 'edit-border',
		role: 'edit-control',
		candidates: [['Edit', 6], ['Edit', 7]],
	},
	{
		name: 'combobox-dropdown',
		role: 'combobox',
		candidates: [['Combobox', 1], ['Combobox', 5]],
	},
	{
		name: 'tab-item',
		role: 'tab-item',
		candidates: [['Tab', 1]],
	},
	{
		name: 'tab-pane',
		role: 'tab-pane',
		candidates: [['Tab', 9]],
	},
	{
		name: 'header-item',
		role: 'listview-header',
		candidates: [['Header', 1]],
	},
	{
		name: 'progress-track',
		role: 'progress-track',
		candidates: [['Progress', 1]],
	},
	{
		name: 'progress-fill',
		role: 'progress-fill',
		candidates: [['Progress', 5], ['Progress', 3]],
	},
	{
		name: 'scrollbar-arrows',
		role: 'scrollbar-arrows',
		candidates: [['ScrollBar', 1]],
	},
	{
		name: 'scrollbar-thumb-horz',
		role: 'scrollbar-thumb-horz',
		candidates: [['ScrollBar', 2]],
	},
	{
		name: 'scrollbar-thumb-vert',
		role: 'scrollbar-thumb-vert',
		candidates: [['ScrollBar', 3]],
	},
	{
		name: 'menu-bar-bg',
		role: 'menu-bar',
		candidates: [['Menu', 7]],
	},
	{
		name: 'menu-bar-item',
		role: 'menu-bar-item',
		candidates: [['Menu', 8]],
	},
	{
		name: 'menu-popup-item',
		role: 'menu-popup-item',
		candidates: [['Menu', 14]],
	},
	{
		name: 'taskbar-bottom',
		role: 'taskbar-strip',
		candidates: [
			['TaskBar2Composited::TaskBar', 1],
			['TaskBarComposited::TaskBar', 1],
			['TaskBar2::TaskBar', 1],
			['TaskBar', 1],
			['TaskBar::Rebar', 1],
		],
	},
	{
		name: 'taskbar-basic-bottom',
		role: 'taskbar-strip-basic',
		candidates: [
			['TaskBar2::TaskBar', 1],
			['TaskBar', 1],
			['TaskBar::Rebar', 2],
		],
	},
	{
		name: 'taskband-item',
		role: 'taskbar-button',
		candidates: [
			['TaskBand2', 5],
			['TaskBand', 2],
			['TaskBar::Toolbar', 1],
		],
	},
	{
		name: 'window-caption',
		role: 'window-caption',
		candidates: [['Window', 1]],
	},
	{
		name: 'window-frame-left',
		role: 'window-frame-left',
		candidates: [['Window', 7]],
	},
	{
		name: 'window-frame-right',
		role: 'window-frame-right',
		candidates: [['Window', 8]],
	},
	{
		name: 'window-frame-bottom',
		role: 'window-frame-bottom',
		candidates: [['Window', 9]],
	},
	{
		name: 'caption-min-strip',
		role: 'caption-button-min',
		candidates: [['Window', 15]],
	},
	{
		name: 'caption-max-strip',
		role: 'caption-button-max',
		candidates: [['Window', 17]],
	},
	{
		name: 'caption-close-strip',
		role: 'caption-button-close',
		candidates: [['Window', 18]],
	},
	{
		name: 'caption-restore-strip',
		role: 'caption-button-restore',
		candidates: [['Window', 21]],
	},
	{
		name: 'startpanel-top',
		role: 'startpanel-top',
		candidates: [['StartPanel', 1], ['StartPanelPriv', 2]],
	},
	{
		name: 'startpanel-programs',
		role: 'startpanel-programs',
		candidates: [['StartPanel', 4], ['StartPanelPriv', 6]],
	},
	{
		name: 'startpanel-places',
		role: 'startpanel-places',
		candidates: [['StartPanel', 6], ['StartPanelPriv', 9]],
	},
];

function extractFromMsstylesV2Pe(msstylesPath, edition, outDir) {
	const buf = readFileSync(msstylesPath);
	const tree = parsePeResources(buf);
	const byType = indexResourcesByType(tree);
	const v2 = parseMsstylesV2Variant(byType);
	const imageMap = byType.get('IMAGE') || new Map();
	const streamMap = byType.get('STREAM') || new Map();

	if (!v2 || imageMap.size === 0) {
		return null;
	}

	const edDir = join(outDir, edition);
	mkdirSync(edDir, { recursive: true });

	const extracted = {};
	for (const spec of CURATED_V2_PARTS) {
		let matched = null;
		for (const [className, partId] of spec.candidates) {
			const rec = v2.parts.get(`${className}#${partId}#0`);
			if (rec && rec.imageFile && imageMap.has(rec.imageFile)) {
				matched = rec;
				break;
			}
		}
		if (!matched) continue;

		const pngBuf = imageMap.get(matched.imageFile);
		const info = readPngInfo(pngBuf);
		if (!info) continue;

		const fileName = `${spec.name}.png`;
		const destPath = join(edDir, fileName);
		writeFileSync(destPath, pngBuf);

		const imageCount = matched.imageCount || 1;
		const imageLayout = matched.imageLayout || 'vertical';
		const frameWidth = imageLayout === 'horizontal'
			? Math.floor(info.width / imageCount)
			: info.width;
		const frameHeight = imageLayout === 'vertical'
			? Math.floor(info.height / imageCount)
			: info.height;

		extracted[spec.name] = {
			file: `${edition}/${fileName}`,
			role: spec.role,
			sourceType: 'pe-rsrc-image',
			msstylesClass: matched.className,
			partId: matched.partId,
			stateId: matched.stateId,
			resourceType: 'IMAGE',
			resourceId: matched.imageFile,
			width: info.width,
			height: info.height,
			frameWidth,
			frameHeight,
			imageCount,
			imageLayout,
			sizingType: matched.sizingType || 'stretch',
			sizingMargins: matched.sizingMargins || [0, 0, 0, 0],
			contentMargins: matched.contentMargins || [0, 0, 0, 0],
			bytes: pngBuf.length,
			sha256: sha256Hex(pngBuf),
		};
	}

	// Also record STREAM PNG atlas metadata without duplicating large multi-MB atlases
	// unless small; here we record their resource IDs and dimensions for reference.
	const streams = [];
	for (const [id, data] of streamMap.entries()) {
		const info = readPngInfo(data);
		if (info) {
			streams.push({
				resourceId: id,
				width: info.width,
				height: info.height,
				bytes: data.length,
				sha256: sha256Hex(data),
			});
		}
	}

	return {
		edition,
		sourcePath: msstylesPath,
		sourceSha256: sha256Hex(buf),
		format: v2.format,
		classCount: v2.classCount,
		variantRecords: v2.recordCount,
		exactVariantMatch: v2.exactStreamMatch,
		totalImageResources: imageMap.size,
		streams,
		partCount: Object.keys(extracted).length,
		parts: extracted,
	};
}

// Parse XP MSSTYLES v1 (luna.msstyles / lunar.msstyles): TEXTFILE INI + RT_BITMAP (type 2).
function extractFromMsstylesV1Pe(msstylesPath, edition, outDir) {
	const buf = readFileSync(msstylesPath);
	const tree = parsePeResources(buf);
	const byType = indexResourcesByType(tree);
	const bmpMap = byType.get(2); // RT_BITMAP
	const textMap = byType.get('TEXTFILE');
	if (!bmpMap || bmpMap.size === 0 || !textMap || textMap.size === 0) {
		return null;
	}

	const iniBuf = textMap.values().next().value;
	const iniText = iniBuf.toString('utf16le');
	const sections = new Map();
	let cur = null;
	for (const rawLine of iniText.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith(';')) continue;
		if (line.startsWith('[') && line.endsWith(']')) {
			cur = line.slice(1, -1).toLowerCase();
			if (!sections.has(cur)) sections.set(cur, {});
		} else if (cur) {
			const eq = line.indexOf('=');
			if (eq > 0) {
				const k = line.slice(0, eq).trim().toLowerCase();
				const v = line.slice(eq + 1).trim();
				sections.get(cur)[k] = v;
			}
		}
	}

	const parseMargins = (val) => {
		if (!val) return [0, 0, 0, 0];
		const nums = val.split(',').map((s) => parseInt(s.trim(), 10));
		return nums.length === 4 && nums.every(Number.isFinite) ? nums : [0, 0, 0, 0];
	};

	const wantedSections = [
		['button.pushbutton', 'button-push', 'push-button'],
		['start::button', 'start-button', 'start-button'],
		['taskbar.backgroundbottom', 'taskbar-bottom', 'taskbar-strip'],
		['taskband.toolbar.button', 'taskband-item', 'taskbar-button'],
		['window.caption', 'window-caption', 'window-caption'],
		['window.closebutton', 'caption-close-strip', 'caption-button-close'],
		['window.minbutton', 'caption-min-strip', 'caption-button-min'],
		['window.maxbutton', 'caption-max-strip', 'caption-button-max'],
		['window.restorebutton', 'caption-restore-strip', 'caption-button-restore'],
	];

	const edDir = join(outDir, edition);
	mkdirSync(edDir, { recursive: true });
	const extracted = {};

	for (const [secName, outName, role] of wantedSections) {
		const props = sections.get(secName);
		if (!props || !props.imagefile) continue;
		const bmpKey = props.imagefile.replace(/[\\/]/g, '_').replace(/\./g, '_').toUpperCase();
		let dib = bmpMap.get(bmpKey);
		if (!dib) {
			for (const [k, v] of bmpMap.entries()) {
				if (String(k).toUpperCase().endsWith(bmpKey)) {
					dib = v;
					break;
				}
			}
		}
		if (!dib) continue;
		const pngBuf = dibToPng(dib);
		if (!pngBuf) continue;
		const info = readPngInfo(pngBuf);
		if (!info) continue;

		const fileName = `${outName}.png`;
		writeFileSync(join(edDir, fileName), pngBuf);
		const imageCount = parseInt(props.imagecount || '1', 10) || 1;
		const imageLayout = (props.imagelayout || '').toLowerCase() === 'horizontal'
			? 'horizontal'
			: 'vertical';

		extracted[outName] = {
			file: `${edition}/${fileName}`,
			role,
			sourceType: 'pe-rsrc-bitmap',
			msstylesSection: secName,
			resourceType: 'BITMAP',
			resourceId: bmpKey,
			width: info.width,
			height: info.height,
			frameWidth: imageLayout === 'horizontal' ? Math.floor(info.width / imageCount) : info.width,
			frameHeight: imageLayout === 'vertical' ? Math.floor(info.height / imageCount) : info.height,
			imageCount,
			imageLayout,
			sizingType: (props.sizingtype || 'stretch').toLowerCase(),
			sizingMargins: parseMargins(props.sizingmargins),
			contentMargins: parseMargins(props.contentmargins),
			bytes: pngBuf.length,
			sha256: sha256Hex(pngBuf),
		};
	}

	return {
		edition,
		sourcePath: msstylesPath,
		sourceSha256: sha256Hex(buf),
		format: 'msstyles-v1',
		totalBitmapResources: bmpMap.size,
		partCount: Object.keys(extracted).length,
		parts: extracted,
	};
}

// Stage and verify authentic Windows 7 Aero DWM caption buttons, Start orb, and
// glass reflection PNGs from public/icons/windows-real/win7-aero/.
function stageWin7AeroSprites(outDir) {
	if (!existsSync(WIN7_AERO_DIR)) return null;
	const files = readdirSync(WIN7_AERO_DIR).filter((f) => f.endsWith('.png')).sort();
	if (files.length === 0) return null;

	const edDir = join(outDir, 'win7-aero');
	mkdirSync(edDir, { recursive: true });

	const parts = {};
	for (const fileName of files) {
		const srcPath = join(WIN7_AERO_DIR, fileName);
		const buf = readFileSync(srcPath);
		const info = readPngInfo(buf);
		if (!info) continue;

		writeFileSync(join(edDir, fileName), buf);
		const stem = fileName.replace(/\.png$/i, '');

		let role = 'win7-aero-sprite';
		let sizingMargins = [0, 0, 0, 0];
		if (stem.startsWith('start-orb-')) {
			role = 'start-orb';
			sizingMargins = [0, 0, 0, 0];
		} else if (stem.startsWith('caption-close-')) {
			role = 'caption-button-close';
			sizingMargins = [2, 2, 2, 2];
		} else if (stem.startsWith('caption-min-')) {
			role = 'caption-button-min';
			sizingMargins = [2, 2, 2, 2];
		} else if (stem.startsWith('caption-max-')) {
			role = 'caption-button-max';
			sizingMargins = [2, 2, 2, 2];
		} else if (stem.startsWith('caption-restore-')) {
			role = 'caption-button-restore';
			sizingMargins = [2, 2, 2, 2];
		} else if (stem === 'aero-reflection') {
			role = 'dwm-glass-reflection';
			sizingMargins = [0, 0, 0, 0];
		}

		parts[stem] = {
			file: `win7-aero/${fileName}`,
			role,
			sourceType: 'staged-authentic-png',
			originPath: relative(REPO_ROOT, srcPath),
			width: info.width,
			height: info.height,
			frameWidth: info.width,
			frameHeight: info.height,
			imageCount: 1,
			imageLayout: 'single',
			sizingType: sizingMargins.some((m) => m > 0) ? 'stretch' : 'truesize',
			sizingMargins,
			contentMargins: [0, 0, 0, 0],
			bytes: buf.length,
			sha256: sha256Hex(buf),
		};
	}

	return {
		edition: 'win7-aero',
		sourcePath: relative(REPO_ROOT, WIN7_AERO_DIR),
		format: 'authentic-dwm-sprites',
		partCount: Object.keys(parts).length,
		parts,
	};
}

// Stage key 9-slice control sprites from themes/msstyles/<edition>/atlas.json
// for editions whose raw .msstyles PE binary is not unpacked locally (e.g.
// winxp lunar.msstyles, win81 aero.msstyles, win10 aero.msstyles).
const ATLAS_CONTROL_KEYS = [
	['button-normal', 'push-button-normal'],
	['button-hover', 'push-button-hover'],
	['button-pressed', 'push-button-pressed'],
	['button-disabled', 'push-button-disabled'],
	['button-default', 'push-button-default'],
	['checkbox-unchecked-normal', 'checkbox-unchecked'],
	['checkbox-checked-normal', 'checkbox-checked'],
	['radio-unchecked-normal', 'radio-unchecked'],
	['radio-checked-normal', 'radio-checked'],
	['tab-normal', 'tab-item-normal'],
	['tab-hover', 'tab-item-hover'],
	['tab-selected', 'tab-item-selected'],
	['tab-pane', 'tab-pane'],
	['scrollbar-thumb-vert-normal', 'scrollbar-thumb-vert'],
	['scrollbar-thumb-horz-normal', 'scrollbar-thumb-horz'],
	['scrollbar-track-vert', 'scrollbar-track-vert'],
	['menu-bar-bg', 'menu-bar'],
	['menu-popup-item-hover', 'menu-popup-item-hover'],
];

function stagePreExtractedAtlas(edition, outDir) {
	const srcDir = join(THEMES_MSSTYLES_DIR, edition);
	const atlasPath = join(srcDir, 'atlas.json');
	if (!existsSync(atlasPath)) return null;

	const atlas = JSON.parse(readFileSync(atlasPath, 'utf8'));
	const edDir = join(outDir, edition);
	mkdirSync(edDir, { recursive: true });

	const parts = {};
	for (const [key, role] of ATLAS_CONTROL_KEYS) {
		const sp = atlas.sprites?.[key];
		if (!sp || !sp.file) continue;
		const srcPng = join(srcDir, sp.file);
		if (!existsSync(srcPng)) continue;
		const buf = readFileSync(srcPng);
		const info = readPngInfo(buf);
		if (!info) continue;

		writeFileSync(join(edDir, sp.file), buf);
		parts[key] = {
			file: `${edition}/${sp.file}`,
			role,
			sourceType: 'staged-msstyles-atlas',
			originPath: relative(REPO_ROOT, srcPng),
			resourceId: sp.resourceId ?? null,
			width: info.width,
			height: info.height,
			frameWidth: info.width,
			frameHeight: info.height,
			imageCount: 1,
			imageLayout: 'single',
			sizingType: 'stretch',
			sizingMargins: Array.isArray(sp.sizingMargins) ? sp.sizingMargins : [0, 0, 0, 0],
			contentMargins: Array.isArray(sp.contentMargins) ? sp.contentMargins : [0, 0, 0, 0],
			bytes: buf.length,
			sha256: sha256Hex(buf),
		};
	}

	return {
		edition,
		sourcePath: relative(REPO_ROOT, srcDir),
		upstreamSource: atlas.source || null,
		format: 'msstyles-atlas',
		colors: atlas.colors || {},
		partCount: Object.keys(parts).length,
		parts,
	};
}

function findMsstylesFiles(searchDirs) {
	const found = [];
	const seen = new Set();
	const walk = (dir, depth) => {
		if (depth > 4 || !existsSync(dir)) return;
		let entries;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const ent of entries) {
			const full = join(dir, ent.name);
			if (ent.isDirectory()) {
				walk(full, depth + 1);
			} else if (ent.isFile() && ent.name.toLowerCase().endsWith('.msstyles')) {
				const abs = resolve(full);
				if (!seen.has(abs)) {
					seen.add(abs);
					found.push(abs);
				}
			}
		}
	};
	for (const d of searchDirs) walk(d, 0);
	return found.sort();
}

function inferEditionFromPath(filePath) {
	const lower = filePath.toLowerCase();
	if (lower.includes('luna')) return 'winxp';
	if (lower.includes('winxp') || lower.includes('/xp/')) return 'winxp';
	if (lower.includes('win7') || lower.includes('tiny7')) return 'win7';
	if (lower.includes('win81') || lower.includes('tiny81')) return 'win81';
	if (lower.includes('win10') || lower.includes('tiny10')) return 'win10';
	if (lower.includes('win11') || lower.includes('tiny11')) return 'win11';
	return basename(filePath, '.msstyles').toLowerCase();
}

function listCachedWindowsVpacks() {
	if (!existsSync(CACHE_VPACK_DIR)) return [];
	return readdirSync(CACHE_VPACK_DIR)
		.filter((f) => f.endsWith('.vext.br') && /(win|reactos)/i.test(f))
		.sort();
}

function parseCliArgs(argv) {
	let outDir = DEFAULT_OUT_DIR;
	const extraDirs = [];
	for (let i = 2; i < argv.length; i++) {
		if (argv[i] === '--out' && argv[i + 1]) {
			outDir = resolve(argv[++i]);
		} else if (argv[i] === '--extra-dir' && argv[i + 1]) {
			extraDirs.push(resolve(argv[++i]));
		}
	}
	return { outDir, extraDirs };
}

function main() {
	const { outDir, extraDirs } = parseCliArgs(process.argv);
	mkdirSync(outDir, { recursive: true });

	const searchDirs = [
		CACHE_RSRC_DIR,
		CACHE_VPACK_DIR,
		WINDOWS_REAL_DIR,
		...extraDirs,
	];

	const discoveredMsstyles = findMsstylesFiles(searchDirs);
	const cachedVpacks = listCachedWindowsVpacks();
	const themes = {};

	// 1. Extract directly from every discovered PE .msstyles binary.
	for (const msPath of discoveredMsstyles) {
		const edition = inferEditionFromPath(msPath);
		let result = null;
		try {
			result = extractFromMsstylesV2Pe(msPath, edition, outDir);
			if (!result) {
				result = extractFromMsstylesV1Pe(msPath, edition, outDir);
			}
		} catch (err) {
			console.error(`Warning: failed to parse ${msPath}: ${err.message}`);
		}
		if (result && result.partCount > 0) {
			themes[edition] = result;
		}
	}

	// 2. Stage and verify authentic Windows 7 Aero Start orb and DWM caption PNGs.
	const win7Aero = stageWin7AeroSprites(outDir);
	if (win7Aero && win7Aero.partCount > 0) {
		themes['win7-aero'] = win7Aero;
	}

	// 3. Stage pre-extracted authentic .msstyles 9-slice control sprites for any
	//    edition that did not have a raw PE .msstyles file unpacked locally.
	for (const ed of ['winxp', 'win7', 'win81', 'win10', 'win11']) {
		if (themes[ed]) continue;
		const staged = stagePreExtractedAtlas(ed, outDir);
		if (staged && staged.partCount > 0) {
			themes[ed] = staged;
		}
	}

	const totalParts = Object.values(themes).reduce((sum, t) => sum + t.partCount, 0);
	const manifest = {
		schemaVersion: 1,
		generator: 'tooling/extract-msstyles-parts.mjs',
		note: 'Authentic Windows .msstyles 9-slice bitmaps extracted from local PE .rsrc or verified pre-extracted theme sprites; zero procedural graphics.',
		searchLocations: {
			vibeboxRsrc: CACHE_RSRC_DIR,
			vibeosVpack: CACHE_VPACK_DIR,
			windowsRealIcons: relative(REPO_ROOT, WINDOWS_REAL_DIR),
			themesMsstyles: relative(REPO_ROOT, THEMES_MSSTYLES_DIR),
		},
		discoveredPeMsstyles: discoveredMsstyles.map((p) => ({
			path: p,
			bytes: statSync(p).size,
			edition: inferEditionFromPath(p),
		})),
		cachedWindowsVextCount: cachedVpacks.length,
		totalParts,
		themes,
	};

	const manifestPath = join(outDir, 'manifest.json');
	writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

	console.log(`Extracted ${totalParts} authentic .msstyles theme parts into ${relative(REPO_ROOT, outDir)}`);
	console.log(`Discovered PE .msstyles binaries (${discoveredMsstyles.length}):`);
	for (const p of discoveredMsstyles) {
		console.log(`  - ${p}`);
	}
	console.log('Per-theme summary:');
	for (const [ed, data] of Object.entries(themes)) {
		const extra = data.totalImageResources
			? ` (PE .rsrc IMAGE=${data.totalImageResources}, VARIANT=${data.variantRecords}, exact=${data.exactVariantMatch})`
			: '';
		console.log(`  - ${ed}: ${data.partCount} parts [${data.format}]${extra}`);
	}
	console.log(`Manifest written: ${relative(REPO_ROOT, manifestPath)}`);
}

main();
