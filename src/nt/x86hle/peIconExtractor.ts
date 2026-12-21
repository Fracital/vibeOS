// Extracts the primary application icon from a PE32/PE32+ binary (.exe or .dll)
// via the .rsrc directory table (RT_GROUP_ICON = 14, RT_ICON = 3) and renders it
// as an RGBA buffer or PNG data URL with an optional subtle DOS corner badge.
// NE modules (Windows 3.x) go through the NE resource table, and
// extractWinIconGroups returns every icon group of a module for asset extraction.

import { isPeBinary, parsePeImage, rvaToFileOffset } from '../pe';
import { NeResourceTypeId, isNeBinary, parseNeImage, type NeImage } from '../win16/neLoader';
import type { PeImageInfo, PeSection } from '../types';
import type { GuestMemory } from './memory';
import {
	IMAGE_DIRECTORY_ENTRY_RESOURCE,
	RT_BITMAP,
	RT_GROUP_ICON,
	RT_ICON,
	ResourceTable,
	decodeDibToRgba,
	type DecodedBitmap,
} from './resources';
import { wasmDecodeIconDibWithMask } from './icoWasm';

export interface PeIconExtractOptions {
	// Draws a subtle bottom-right DOS pill badge over the extracted icon.
	dosBadge?: boolean;
	// Target square output size in pixels for the rendered data URL (default: native icon size, clamped to 32..64 when badged).
	size?: number;
}

export interface ExtractedPeIcon {
	kind: 'rgba' | 'png';
	width: number;
	height: number;
	bitCount: number;
	rgba?: Uint8ClampedArray;
	pngBytes?: Uint8Array;
}

interface GroupIconCandidate {
	width: number;
	height: number;
	bitCount: number;
	colorCount: number;
	id: number;
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function isPngBytes(data: Uint8Array): boolean {
	if (data.byteLength < 24) return false;
	for (let i = 0; i < PNG_MAGIC.length; i++) {
		if (data[i] !== PNG_MAGIC[i]) return false;
	}
	return true;
}

function readPngDimensions(data: Uint8Array): { width: number; height: number } | null {
	if (!isPngBytes(data)) return null;
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const width = view.getUint32(16, false);
	const height = view.getUint32(20, false);
	if (width === 0 || height === 0 || width > 1024 || height > 1024) return null;
	return { width, height };
}

// Lightweight read-only adapter so ResourceTable can traverse .rsrc directly
// on raw PE bytes without allocating a 16 MiB GuestMemory WebAssembly arena.
class PeBufferMemory {
	readonly byteLength: number;
	private readonly bytes: Uint8Array;
	private readonly view: DataView;
	private readonly sections: readonly PeSection[];

	constructor(bytes: Uint8Array, info: PeImageInfo) {
		this.bytes = bytes;
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		this.sections = info.sections;
		const rsrcDir = info.dataDirectories[IMAGE_DIRECTORY_ENTRY_RESOURCE];
		const rsrcEnd = rsrcDir ? (rsrcDir.virtualAddress + rsrcDir.size) >>> 0 : 0;
		this.byteLength = Math.max(info.sizeOfImage, rsrcEnd, bytes.byteLength);
	}

	// ResourceTable checks every directory and data entry with isMapped first; without
	// it the constructor threw and every PE icon lookup returned null
	isMapped(rva: number, length: number): boolean {
		const off = rvaToFileOffset(rva >>> 0, this.sections);
		return off !== null && off + Math.max(0, length) <= this.bytes.byteLength;
	}

	readU16(rva: number): number {
		const off = rvaToFileOffset(rva >>> 0, this.sections);
		if (off === null || off + 2 > this.bytes.byteLength) return 0;
		return this.view.getUint16(off, true);
	}

	readU32(rva: number): number {
		const off = rvaToFileOffset(rva >>> 0, this.sections);
		if (off === null || off + 4 > this.bytes.byteLength) return 0;
		return this.view.getUint32(off, true);
	}

	readBytes(rva: number, length: number): Uint8Array {
		const off = rvaToFileOffset(rva >>> 0, this.sections);
		if (off === null || length <= 0 || off >= this.bytes.byteLength) {
			return new Uint8Array(0);
		}
		const end = Math.min(this.bytes.byteLength, off + length);
		return this.bytes.slice(off, end);
	}
}

function parsePeResourceTable(peBytes: Uint8Array): ResourceTable | null {
	if (!isPeBinary(peBytes)) return null;
	try {
		const info = parsePeImage(peBytes);
		const mem = new PeBufferMemory(peBytes, info) as unknown as GuestMemory;
		return ResourceTable.fromPeImage(mem, 0, info);
	} catch {
		return null;
	}
}

export function decodeIconDibWithMask(data: Uint8Array): { bitmap: DecodedBitmap; bitCount: number } | null {
	const wasmResult = wasmDecodeIconDibWithMask(data);
	if (wasmResult !== undefined) return wasmResult;

	if (data.byteLength < 12) return null;
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const biSize = view.getUint32(0, true);
	if (biSize < 12 || biSize > data.byteLength) return null;

	const isCore = biSize === 12;
	const rawWidth = isCore ? view.getUint16(4, true) : view.getInt32(4, true);
	const rawHeight = isCore ? view.getUint16(6, true) : view.getInt32(8, true);
	const bitCount = isCore ? view.getUint16(10, true) : view.getUint16(14, true);
	const compression = isCore ? 0 : view.getUint32(16, true);
	const clrUsed = isCore || biSize < 36 ? 0 : view.getUint32(32, true);

	const bitmap = decodeDibToRgba(data, true);
	if (!bitmap) return null;

	const { width, height, rgba } = bitmap;
	const topDown = rawHeight < 0;
	const absWidth = Math.abs(rawWidth);
	if (absWidth !== width) return { bitmap, bitCount };

	// Check whether the 32bpp XOR bitmap already carries real alpha values.
	let hasExplicitAlpha = false;
	if (bitCount === 32) {
		for (let i = 3; i < rgba.length; i += 4) {
			if (rgba[i] !== 255) {
				hasExplicitAlpha = true;
				break;
			}
		}
	}

	if (!hasExplicitAlpha) {
		const paletteEntrySize = isCore ? 3 : 4;
		let paletteEntries = 0;
		if (bitCount <= 8) {
			paletteEntries = clrUsed > 0 ? clrUsed : 1 << bitCount;
		} else if (clrUsed > 0) {
			paletteEntries = clrUsed;
		}
		const extraMasks = !isCore && biSize === 40 && compression === 3 ? 12 : 0;
		const pixelOffset = biSize + extraMasks + paletteEntries * paletteEntrySize;
		const xorStride = Math.floor((width * bitCount + 31) / 32) * 4;
		const andBase = pixelOffset + xorStride * height;
		const andStride = Math.floor((width + 31) / 32) * 4;

		if (andBase + andStride * height <= data.byteLength) {
			for (let y = 0; y < height; y++) {
				const rowOff = andBase + y * andStride;
				const outY = topDown ? y : height - 1 - y;
				for (let x = 0; x < width; x++) {
					const maskBit = (data[rowOff + (x >>> 3)] >>> (7 - (x & 7))) & 1;
					if (maskBit === 1) {
						rgba[(outY * width + x) * 4 + 3] = 0;
					}
				}
			}
		}
	}

	return { bitmap, bitCount };
}

function collectPrimaryIconCandidates(table: ResourceTable): {
	candidates: GroupIconCandidate[];
	lang: number | undefined;
} | null {
	const groups = table.listResources().filter((entry) => entry.type === RT_GROUP_ICON);
	if (groups.length === 0) return null;

	// Windows uses the first group icon (lowest numeric ID, or first named entry) as the executable icon.
	groups.sort((a, b) => {
		const aNum = typeof a.name === 'number';
		const bNum = typeof b.name === 'number';
		if (aNum && bNum) return (a.name as number) - (b.name as number);
		if (aNum !== bNum) return aNum ? -1 : 1;
		return String(a.name).localeCompare(String(b.name));
	});

	const primaryGroup = groups[0];
	const groupRes = table.findResource(RT_GROUP_ICON, primaryGroup.name, primaryGroup.lang);
	if (!groupRes || groupRes.data.byteLength < 6) return null;

	const view = new DataView(groupRes.data.buffer, groupRes.data.byteOffset, groupRes.data.byteLength);
	const count = view.getUint16(4, true);
	if (count === 0) return null;

	const candidates: GroupIconCandidate[] = [];
	for (let i = 0; i < count; i++) {
		const off = 6 + i * 14;
		if (off + 14 > view.byteLength) break;
		const width = view.getUint8(off) || 256;
		const height = view.getUint8(off + 1) || 256;
		const colorCount = view.getUint8(off + 2);
		const rawBitCount = view.getUint16(off + 6, true);
		const bitCount = rawBitCount || (colorCount > 0 ? Math.ceil(Math.log2(colorCount)) : 0);
		const id = view.getUint16(off + 12, true);
		candidates.push({ width, height, bitCount, colorCount, id });
	}

	// Prefer highest color depth (32bpp > 24bpp > 8bpp > 4bpp > 1bpp), then most palette
	// colors (so 16-color VGA beats 8-color EGA on Windows NT 3.x), then highest resolution.
	const colorsOf = (c: GroupIconCandidate): number =>
		c.colorCount > 0 ? c.colorCount : 1 << Math.min(c.bitCount, 24);
	candidates.sort((a, b) => {
		if (a.bitCount !== b.bitCount) return b.bitCount - a.bitCount;
		const colorDiff = colorsOf(b) - colorsOf(a);
		if (colorDiff !== 0) return colorDiff;
		const areaDiff = b.width * b.height - a.width * a.height;
		if (areaDiff !== 0) return areaDiff;
		return a.id - b.id;
	});

	return { candidates, lang: primaryGroup.lang || undefined };
}

function extractIconFromTable(
	table: ResourceTable,
	preferRgbaOverPng = false
): ExtractedPeIcon | null {
	const group = collectPrimaryIconCandidates(table);
	if (!group) return null;

	let firstPng: ExtractedPeIcon | null = null;

	for (const cand of group.candidates) {
		const iconRes = table.findResource(RT_ICON, cand.id, group.lang);
		if (!iconRes || iconRes.data.byteLength < 12) continue;

		if (isPngBytes(iconRes.data)) {
			const dims = readPngDimensions(iconRes.data);
			const pngIcon: ExtractedPeIcon = {
				kind: 'png',
				width: dims?.width ?? cand.width,
				height: dims?.height ?? cand.height,
				bitCount: cand.bitCount || 32,
				pngBytes: iconRes.data,
			};
			if (!preferRgbaOverPng) return pngIcon;
			if (!firstPng) firstPng = pngIcon;
			continue;
		}

		const decoded = decodeIconDibWithMask(iconRes.data);
		if (!decoded) continue;

		return {
			kind: 'rgba',
			width: decoded.bitmap.width,
			height: decoded.bitmap.height,
			bitCount: decoded.bitCount || cand.bitCount,
			rgba: decoded.bitmap.rgba,
		};
	}

	return firstPng;
}

export function extractPePrimaryIcon(peBytes: Uint8Array): ExtractedPeIcon | null {
	const table = parsePeResourceTable(peBytes);
	if (!table) return extractNePrimaryIcon(peBytes);
	return extractIconFromTable(table, false);
}

// One RT_ICON image decoded to exact pixels: palette colors are copied as is and
// the AND mask becomes alpha 0, so nothing is scaled, filtered or re-quantized.
export interface WinIconImage {
	width: number;
	height: number;
	bitCount: number;
	// bColorCount from the group directory: Windows 3.x modules carry an 8-color (EGA)
	// and a 16-color (VGA) image at the same size and depth, and VGA picks the latter
	colorCount: number;
	resourceId: number;
	rgba: Uint8ClampedArray;
	// pixels with AND=1 and a non-black XOR color, which invert the screen under them;
	// a PNG cannot express that, so they are written transparent and counted here
	invertedPixels: number;
}

// One RT_GROUP_ICON in resource table order. `index` is the value ExtractIcon and
// Program Manager item records use (the n-th group icon of the module).
export interface WinIconGroup {
	index: number;
	id: number | string;
	images: WinIconImage[];
}

export function decodeWinIconImage(data: Uint8Array, resourceId = 0, colorCount = 0): WinIconImage | null {
	if (data.byteLength < 40 || isPngBytes(data)) return null;
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const biSize = view.getUint32(0, true);
	if (biSize !== 40 && biSize !== 108 && biSize !== 124) return null;
	const width = view.getInt32(4, true);
	const height = Math.floor(view.getInt32(8, true) / 2);
	const bitCount = view.getUint16(14, true);
	const compression = view.getUint32(16, true);
	const clrUsed = view.getUint32(32, true);
	if (width <= 0 || height <= 0 || width > 256 || height > 256) return null;
	const xor = decodeDibToRgba(data, true);
	if (!xor || xor.width !== width || xor.height !== height) return null;
	const rgba = xor.rgba;

	const paletteEntries = bitCount <= 8 ? (clrUsed > 0 ? clrUsed : 1 << bitCount) : clrUsed;
	const extraMasks = biSize === 40 && compression === 3 ? 12 : 0;
	const xorOffset = biSize + extraMasks + paletteEntries * 4;
	const xorStride = Math.floor((width * bitCount + 31) / 32) * 4;
	const andOffset = xorOffset + xorStride * height;
	const andStride = Math.floor((width + 31) / 32) * 4;

	let hasAlpha = false;
	if (bitCount === 32) {
		for (let i = 3; i < rgba.length; i += 4) {
			if (rgba[i] !== 0) {
				hasAlpha = true;
				break;
			}
		}
	}
	let invertedPixels = 0;
	if (hasAlpha) {
		return { width, height, bitCount, colorCount, resourceId, rgba, invertedPixels };
	}
	for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
	if (andOffset + andStride * height > data.byteLength) {
		return { width, height, bitCount, colorCount, resourceId, rgba, invertedPixels };
	}
	for (let y = 0; y < height; y++) {
		const row = andOffset + (height - 1 - y) * andStride;
		for (let x = 0; x < width; x++) {
			if (((data[row + (x >>> 3)] >>> (7 - (x & 7))) & 1) === 0) continue;
			const p = (y * width + x) * 4;
			if (rgba[p] !== 0 || rgba[p + 1] !== 0 || rgba[p + 2] !== 0) invertedPixels++;
			rgba[p] = 0;
			rgba[p + 1] = 0;
			rgba[p + 2] = 0;
			rgba[p + 3] = 0;
		}
	}
	return { width, height, bitCount, colorCount, resourceId, rgba, invertedPixels };
}

function parseGroupIconDir(data: Uint8Array): { id: number; colorCount: number }[] {
	if (data.byteLength < 6) return [];
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const count = view.getUint16(4, true);
	const entries: { id: number; colorCount: number }[] = [];
	for (let i = 0; i < count; i++) {
		const off = 6 + i * 14;
		if (off + 14 > data.byteLength) break;
		entries.push({ id: view.getUint16(off + 12, true), colorCount: view.getUint8(off + 2) });
	}
	return entries;
}

function buildGroups(
	groupList: { id: number | string; data: Uint8Array }[],
	findIcon: (id: number) => Uint8Array | null,
): WinIconGroup[] {
	return groupList.map((g, index) => {
		const images: WinIconImage[] = [];
		for (const entry of parseGroupIconDir(g.data)) {
			const raw = findIcon(entry.id);
			if (!raw) continue;
			const img = decodeWinIconImage(raw, entry.id, entry.colorCount);
			if (img) images.push(img);
		}
		return { index, id: g.id, images };
	});
}

export function extractNeIconGroups(bytes: Uint8Array): WinIconGroup[] {
	if (!isNeBinary(bytes)) return [];
	let image: NeImage;
	try {
		image = parseNeImage(bytes);
	} catch {
		return [];
	}
	const groups = image.resources.find((r) => r.typeId === NeResourceTypeId.RT_GROUP_ICON);
	const icons = image.resources.find((r) => r.typeId === NeResourceTypeId.RT_ICON);
	if (!groups || !icons) return [];
	return buildGroups(groups.entries, (id) => icons.entries.find((e) => e.id === id)?.data ?? null);
}

export function extractPeIconGroups(bytes: Uint8Array): WinIconGroup[] {
	const table = parsePeResourceTable(bytes);
	if (!table) return [];
	const seen = new Set<string>();
	const list: { id: number | string; data: Uint8Array }[] = [];

	// listResources keeps resource directory order (named entries, then ascending ids),
	// which is the enumeration order ExtractIcon indexes into
	for (const entry of table.listResources()) {
		if (entry.type !== RT_GROUP_ICON) continue;
		const key = String(entry.name);
		if (seen.has(key)) continue;
		seen.add(key);
		const res = table.findResource(RT_GROUP_ICON, entry.name);
		if (res) list.push({ id: entry.name, data: res.data });
	}
	return buildGroups(list, (id) => table.findResource(RT_ICON, id)?.data ?? null);
}

// The RT_ICON images of one PE icon group, raw, as ExtractIconEx and PrivateExtractIcons hand
// them to CreateIconFromResourceEx: `index` >= 0 is the n-th group in resource order, a negative
// index names the group by resource id (shell32.dll,-16 is group 16). `count` is the number of
// groups in the module, for an ExtractIconEx index of -1. Null when the module has no such group.
export interface PeIconGroupResource {
	count: number;
	images: { width: number; height: number; bitCount: number; colorCount: number; data: Uint8Array }[];
}

export function findPeIconGroupResource(bytes: Uint8Array, index: number): PeIconGroupResource | null {
	// an .ico file (ICONDIR: reserved 0, type 1) is one group, index 0
	if (bytes.byteLength >= 6 && bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0) {
		if (index !== 0) return { count: 1, images: [] };
		const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		const images: PeIconGroupResource['images'] = [];
		const n = view.getUint16(4, true);
		for (let i = 0; i < n; i++) {
			const off = 6 + i * 16;
			if (off + 16 > bytes.byteLength) break;
			const size = view.getUint32(off + 8, true);
			const at = view.getUint32(off + 12, true);
			if (at + size > bytes.byteLength || size < 12) continue;
			images.push({
				width: bytes[off] || 256,
				height: bytes[off + 1] || 256,
				bitCount: view.getUint16(off + 6, true),
				colorCount: bytes[off + 2],
				data: bytes.subarray(at, at + size),
			});
		}
		return { count: 1, images };
	}
	const table = parsePeResourceTable(bytes);
	if (!table) return null;
	const names: (number | string)[] = [];
	const seen = new Set<string>();
	for (const entry of table.listResources()) {
		if (entry.type !== RT_GROUP_ICON || seen.has(String(entry.name))) continue;
		seen.add(String(entry.name));
		names.push(entry.name);
	}
	const name = index >= 0 ? names[index] : names.find((n) => n === -index);
	if (name === undefined) return { count: names.length, images: [] };
	const grp = table.findResource(RT_GROUP_ICON, name);
	if (!grp || grp.data.byteLength < 6) return { count: names.length, images: [] };
	const view = new DataView(grp.data.buffer, grp.data.byteOffset, grp.data.byteLength);
	const images: PeIconGroupResource['images'] = [];
	const n = view.getUint16(4, true);
	for (let i = 0; i < n; i++) {
		const off = 6 + i * 14;
		if (off + 14 > grp.data.byteLength) break;
		const icon = table.findResource(RT_ICON, view.getUint16(off + 12, true));
		if (!icon) continue;
		images.push({
			width: grp.data[off] || 256,
			height: grp.data[off + 1] || 256,
			bitCount: view.getUint16(off + 6, true),
			colorCount: grp.data[off + 2],
			data: icon.data,
		});
	}
	return { count: names.length, images };
}

// raw data of one resource of a PE module (a visual style's TEXTFILE INI, for one), null when absent
export function findPeResourceData(bytes: Uint8Array, type: number | string, name: number | string): Uint8Array | null {
	return parsePeResourceTable(bytes)?.findResource(type, name)?.data ?? null;
}

// Icon groups of any Windows module, NE (Windows 1.x to 3.x) or PE (9x, NT and later).
export function extractWinIconGroups(bytes: Uint8Array): WinIconGroup[] {
	if (isNeBinary(bytes)) return extractNeIconGroups(bytes);
	return extractPeIconGroups(bytes);
}

// Picks the image Windows would draw for a requested size and color depth: exact size
// first, then the deepest color depth not above `maxBitCount`, then the most colors.
export function pickWinIconImage(group: WinIconGroup, size: number, maxBitCount = 32): WinIconImage | null {
	const sameSize = group.images.filter((i) => i.width === size && i.height === size);
	const pool = sameSize.length > 0 ? sameSize : group.images;
	const fits = pool.filter((i) => i.bitCount <= maxBitCount);
	const colors = (i: WinIconImage): number => (i.colorCount === 0 ? 1 << Math.min(i.bitCount, 24) : i.colorCount);
	const ranked = (fits.length > 0 ? fits : pool)
		.slice()
		.sort((a, b) => b.bitCount - a.bitCount || colors(b) - colors(a));
	return ranked[0] ?? null;
}

// RT_BITMAP resource of an NE or PE module decoded to exact pixels (fully opaque),
// for shell sprites that are bitmaps rather than icons, such as the Start button flag.
export function extractWinBitmap(bytes: Uint8Array, id: number | string): DecodedBitmap | null {
	let data: Uint8Array | null = null;
	if (isNeBinary(bytes)) {
		try {
			const image = parseNeImage(bytes);
			const group = image.resources.find((r) => r.typeId === NeResourceTypeId.RT_BITMAP);
			data = group?.entries.find((e) => e.id === id)?.data ?? null;
		} catch {
			return null;
		}
	} else {
		data = parsePeResourceTable(bytes)?.findResource(RT_BITMAP, id)?.data ?? null;
	}
	if (!data) return null;
	const bitmap = decodeDibToRgba(data, false);
	if (!bitmap) return null;
	for (let i = 3; i < bitmap.rgba.length; i += 4) bitmap.rgba[i] = 255;
	return bitmap;
}

function extractNePrimaryIcon(bytes: Uint8Array): ExtractedPeIcon | null {
	const groups = extractNeIconGroups(bytes);
	const img = groups.length > 0 ? pickWinIconImage(groups[0], 32) : null;
	if (!img) return null;
	return { kind: 'rgba', width: img.width, height: img.height, bitCount: img.bitCount, rgba: img.rgba };
}

function bytesToBase64(bytes: Uint8Array): string {
	let binary = '';
	const chunk = 0x8000;
	for (let i = 0; i < bytes.length; i += chunk) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
	}
	return btoa(binary);
}

let crc32Table: Uint32Array | null = null;
function getCrc32Table(): Uint32Array {
	if (crc32Table) return crc32Table;
	const table = new Uint32Array(256);
	for (let i = 0; i < 256; i++) {
		let c = i;
		for (let k = 0; k < 8; k++) {
			c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
		table[i] = c >>> 0;
	}
	crc32Table = table;
	return table;
}

function pngCrc32(bytes: Uint8Array, start: number, length: number): number {
	const table = getCrc32Table();
	let crc = 0xffffffff;
	const end = start + length;
	for (let i = start; i < end; i++) {
		crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function pngAdler32(bytes: Uint8Array): number {
	let s1 = 1;
	let s2 = 0;
	for (let i = 0; i < bytes.length; i++) {
		s1 = (s1 + bytes[i]) % 65521;
		s2 = (s2 + s1) % 65521;
	}
	return ((s2 << 16) | s1) >>> 0;
}

// Pure-JS stored-DEFLATE PNG encoder so PE icon extraction works synchronously
// inside Web Workers (like Thunar) and Node.js where document is undefined.
export function encodeRgbaToPngBytes(width: number, height: number, rgba: Uint8ClampedArray): Uint8Array {
	const rowBytes = width * 4;
	const rawLen = height * (1 + rowBytes);
	const raw = new Uint8Array(rawLen);
	for (let y = 0; y < height; y++) {
		const dst = y * (1 + rowBytes);
		raw[dst] = 0; // filter type 0 (None)
		raw.set(rgba.subarray(y * rowBytes, (y + 1) * rowBytes), dst + 1);
	}

	const maxBlock = 65535;
	const blockCount = Math.max(1, Math.ceil(rawLen / maxBlock));
	const zlibLen = 2 + rawLen + blockCount * 5 + 4;
	const zlib = new Uint8Array(zlibLen);
	zlib[0] = 0x78;
	zlib[1] = 0x01;
	let zOff = 2;
	let rOff = 0;
	for (let b = 0; b < blockCount; b++) {
		const len = Math.min(maxBlock, rawLen - rOff);
		const isFinal = b === blockCount - 1 ? 1 : 0;
		const nlen = (~len) & 0xffff;
		zlib[zOff++] = isFinal;
		zlib[zOff++] = len & 0xff;
		zlib[zOff++] = (len >>> 8) & 0xff;
		zlib[zOff++] = nlen & 0xff;
		zlib[zOff++] = (nlen >>> 8) & 0xff;
		if (len > 0) {
			zlib.set(raw.subarray(rOff, rOff + len), zOff);
			zOff += len;
			rOff += len;
		}
	}
	const adler = pngAdler32(raw);
	zlib[zOff++] = (adler >>> 24) & 0xff;
	zlib[zOff++] = (adler >>> 16) & 0xff;
	zlib[zOff++] = (adler >>> 8) & 0xff;
	zlib[zOff++] = adler & 0xff;

	const out = new Uint8Array(8 + (12 + 13) + (12 + zlibLen) + 12);
	const view = new DataView(out.buffer);
	out.set(PNG_MAGIC, 0);
	let off = 8;

	const writeChunk = (type: string, data: Uint8Array | null): void => {
		const len = data ? data.byteLength : 0;
		view.setUint32(off, len, false);
		out[off + 4] = type.charCodeAt(0);
		out[off + 5] = type.charCodeAt(1);
		out[off + 6] = type.charCodeAt(2);
		out[off + 7] = type.charCodeAt(3);
		if (data && len > 0) {
			out.set(data, off + 8);
		}
		const crc = pngCrc32(out, off + 4, 4 + len);
		view.setUint32(off + 8 + len, crc, false);
		off += 12 + len;
	};

	const ihdr = new Uint8Array(13);
	const ihdrView = new DataView(ihdr.buffer);
	ihdrView.setUint32(0, width, false);
	ihdrView.setUint32(4, height, false);
	ihdr[8] = 8; // bit depth
	ihdr[9] = 6; // RGBA
	ihdr[10] = 0; // compression
	ihdr[11] = 0; // filter
	ihdr[12] = 0; // interlace
	writeChunk('IHDR', ihdr);
	writeChunk('IDAT', zlib);
	writeChunk('IEND', null);

	return out;
}

function drawDosBadgeOverlay(ctx: CanvasRenderingContext2D, size: number): void {
	const badgeH = Math.max(9, Math.round(size * 0.3));
	const badgeW = Math.max(20, Math.round(size * 0.62));
	const pad = Math.max(1, Math.round(size * 0.04));
	const x = size - badgeW - pad;
	const y = size - badgeH - pad;
	const radius = Math.max(2, Math.round(badgeH * 0.35));

	ctx.save();
	ctx.beginPath();
	ctx.moveTo(x + radius, y);
	ctx.lineTo(x + badgeW - radius, y);
	ctx.quadraticCurveTo(x + badgeW, y, x + badgeW, y + radius);
	ctx.lineTo(x + badgeW, y + badgeH - radius);
	ctx.quadraticCurveTo(x + badgeW, y + badgeH, x + badgeW - radius, y + badgeH);
	ctx.lineTo(x + radius, y + badgeH);
	ctx.quadraticCurveTo(x, y + badgeH, x, y + badgeH - radius);
	ctx.lineTo(x, y + radius);
	ctx.quadraticCurveTo(x, y, x + radius, y);
	ctx.closePath();

	ctx.fillStyle = 'rgba(18, 34, 64, 0.88)';
	ctx.fill();
	ctx.lineWidth = Math.max(0.75, size * 0.025);
	ctx.strokeStyle = 'rgba(154, 198, 255, 0.85)';
	ctx.stroke();

	const fontSize = Math.max(7, Math.round(badgeH * 0.72));
	ctx.font = `700 ${fontSize}px "Open Sans", "Segoe UI", sans-serif`;
	ctx.fillStyle = '#f2f7ff';
	ctx.textAlign = 'center';
	ctx.textBaseline = 'middle';
	ctx.fillText('DOS', x + badgeW / 2, y + badgeH / 2 + 0.5);
	ctx.restore();
}

function renderRgbaToPngDataUrl(
	width: number,
	height: number,
	rgba: Uint8ClampedArray,
	options?: PeIconExtractOptions
): string | null {
	if (typeof document === 'undefined') {
		const pngBytes = encodeRgbaToPngBytes(width, height, rgba);
		return `data:image/png;base64,${bytesToBase64(pngBytes)}`;
	}

	const srcCanvas = document.createElement('canvas');
	srcCanvas.width = width;
	srcCanvas.height = height;
	const srcCtx = srcCanvas.getContext('2d');
	if (!srcCtx) return null;

	const imgData = srcCtx.createImageData(width, height);
	imgData.data.set(rgba);
	srcCtx.putImageData(imgData, 0, 0);

	const outSize =
		options?.size && options.size > 0
			? Math.round(options.size)
			: options?.dosBadge
				? Math.max(32, Math.min(64, Math.max(width, height)))
				: Math.max(width, height);

	if (outSize === width && outSize === height && !options?.dosBadge) {
		return srcCanvas.toDataURL('image/png');
	}

	const dstCanvas = document.createElement('canvas');
	dstCanvas.width = outSize;
	dstCanvas.height = outSize;
	const dstCtx = dstCanvas.getContext('2d');
	if (!dstCtx) return srcCanvas.toDataURL('image/png');

	dstCtx.imageSmoothingEnabled = outSize < width || outSize > width * 2;
	dstCtx.drawImage(srcCanvas, 0, 0, outSize, outSize);

	if (options?.dosBadge) {
		drawDosBadgeOverlay(dstCtx, outSize);
	}

	return dstCanvas.toDataURL('image/png');
}

export function extractPePrimaryIconDataUrl(
	peBytes: Uint8Array,
	options?: PeIconExtractOptions
): string | null {
	const table = parsePeResourceTable(peBytes);
	if (!table) {
		const ne = extractNePrimaryIcon(peBytes);
		return ne && ne.rgba ? renderRgbaToPngDataUrl(ne.width, ne.height, ne.rgba, options) : null;
	}

	// When a DOS badge is requested synchronously, prefer a DIB candidate so we can
	// composite the badge onto a canvas immediately without async image decoding.
	const extracted = extractIconFromTable(table, Boolean(options?.dosBadge));
	if (!extracted) return null;

	if (extracted.kind === 'rgba' && extracted.rgba) {
		return renderRgbaToPngDataUrl(extracted.width, extracted.height, extracted.rgba, options);
	}

	if (extracted.kind === 'png' && extracted.pngBytes) {
		return `data:image/png;base64,${bytesToBase64(extracted.pngBytes)}`;
	}

	return null;
}

export async function extractPePrimaryIconDataUrlAsync(
	peBytes: Uint8Array,
	options?: PeIconExtractOptions
): Promise<string | null> {
	const extracted = extractPePrimaryIcon(peBytes);
	if (!extracted) return null;

	if (extracted.kind === 'rgba' && extracted.rgba) {
		return renderRgbaToPngDataUrl(extracted.width, extracted.height, extracted.rgba, options);
	}

	if (extracted.kind === 'png' && extracted.pngBytes) {
		const rawDataUrl = `data:image/png;base64,${bytesToBase64(extracted.pngBytes)}`;
		if (!options?.dosBadge || typeof document === 'undefined' || typeof createImageBitmap === 'undefined') {
			return rawDataUrl;
		}
		try {
			const blob = new Blob([extracted.pngBytes as BlobPart], { type: 'image/png' });
			const bitmap = await createImageBitmap(blob);
			const outSize =
				options.size && options.size > 0
					? Math.round(options.size)
					: Math.max(32, Math.min(64, Math.max(bitmap.width, bitmap.height)));
			const canvas = document.createElement('canvas');
			canvas.width = outSize;
			canvas.height = outSize;
			const ctx = canvas.getContext('2d');
			if (!ctx) {
				bitmap.close();
				return rawDataUrl;
			}
			ctx.drawImage(bitmap, 0, 0, outSize, outSize);
			bitmap.close();
			drawDosBadgeOverlay(ctx, outSize);
			return canvas.toDataURL('image/png');
		} catch {
			return rawDataUrl;
		}
	}

	return null;
}
