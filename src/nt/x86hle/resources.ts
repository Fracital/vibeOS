// PE32 .rsrc 3-level Resource Directory Table parser, 16-bit NE resource table parser,
// dialog DLU helpers, and decoders for RT_BITMAP, RT_ICON/RT_GROUP_ICON (DIB and PNG),
// RT_CURSOR/RT_GROUP_CURSOR, RT_MENU, RT_DIALOG, RT_STRING, RT_ACCELERATOR,
// RT_VERSION, and RT_FONT/RT_FONTDIR.

import type { PeImageInfo } from '../types';
import type { GuestMemory } from './memory';
import { wasmDecodeCursorPayload, wasmDecodeIconPayload } from './icoWasm';

export const IMAGE_DIRECTORY_ENTRY_RESOURCE = 2;

export const RT_CURSOR = 1;
export const RT_BITMAP = 2;
export const RT_ICON = 3;
export const RT_MENU = 4;
export const RT_DIALOG = 5;
export const RT_STRING = 6;
export const RT_FONTDIR = 7;
export const RT_FONT = 8;
export const RT_ACCELERATOR = 9;
export const RT_RCDATA = 10;
export const RT_MESSAGETABLE = 11;
export const RT_GROUP_CURSOR = 12;
export const RT_GROUP_ICON = 14;
export const RT_VERSION = 16;
export const RT_MANIFEST = 24;

const BI_RGB = 0;
const BI_RLE8 = 1;
const BI_RLE4 = 2;
const BI_BITFIELDS = 3;

const MF_POPUP = 0x0010;
const MF_END = 0x0080;
const MF_SEPARATOR = 0x0800;

const MFR_POPUP = 0x0001;
const MFR_END = 0x0080;
const MFT_SEPARATOR = 0x0000_0800;

const DS_SETFONT = 0x0000_0040;
const DS_SHELLFONT = 0x0000_0048;

const PREDEFINED_DIALOG_CLASSES: Record<number, string> = {
	0x0080: 'BUTTON',
	0x0081: 'EDIT',
	0x0082: 'STATIC',
	0x0083: 'LISTBOX',
	0x0084: 'SCROLLBAR',
	0x0085: 'COMBOBOX',
};

export interface ResourceData {
	dataRva: number;
	size: number;
	data: Uint8Array;
}

export interface ResourceListing {
	type: number | string;
	name: number | string;
	lang: number;
	size: number;
}

export interface DecodedBitmap {
	width: number;
	height: number;
	rgba: Uint8ClampedArray;
	format?: 'rgba' | 'png';
	pngBytes?: Uint8Array;
}

export interface DecodedCursor {
	hotspotX: number;
	hotspotY: number;
	width: number;
	height: number;
	rgba: Uint8ClampedArray;
	format: 'rgba' | 'png';
	pngBytes?: Uint8Array;
}

export interface ParsedFixedFileInfo {
	signature: number;
	strucVersion: number;
	fileVersionMS: number;
	fileVersionLS: number;
	productVersionMS: number;
	productVersionLS: number;
	fileVersion: string;
	productVersion: string;
	fileFlagsMask: number;
	fileFlags: number;
	fileOS: number;
	fileType: number;
	fileSubtype: number;
}

export interface ParsedVersionInfo {
	fixedFileInfo: ParsedFixedFileInfo | null;
	fileVersion: string;
	productVersion: string;
	fileFlags: number;
	fileOS: number;
	fileType: number;
	strings: Record<string, string>;
	stringTables: Record<string, Record<string, string>>;
}

export interface ParsedFontResource {
	id: number | string;
	lang: number;
	dfVersion: number;
	dfSize: number;
	dfPoints: number;
	dfWeight: number;
	dfItalic: boolean;
	dfCharSet: number;
	dfPixWidth: number;
	dfPixHeight: number;
	dfAvgWidth: number;
	dfMaxWidth: number;
	dfFaceOffset: number;
	dfFace: string;
	data: Uint8Array;
}

export interface NeResourceEntry {
	type: number | string;
	id: number | string;
	offset: number;
	length: number;
	flags: number;
	data: Uint8Array;
}

export interface NeResourceTable {
	neOffset: number;
	resourceTableOffset: number;
	alignShift: number;
	entries: NeResourceEntry[];
	findResource(type: number | string, id: number | string): NeResourceEntry | null;
	getByType(type: number | string): NeResourceEntry[];
}

export interface DialogFontSpec {
	faceName?: string;
	pointSize?: number;
	lfHeight?: number;
	dpi?: number;
}

export interface DialogBaseUnits {
	baseX: number;
	baseY: number;
}

export interface ParsedMenuItem {
	id: number;
	text: string;
	flags: number;
	isPopup: boolean;
	isSeparator: boolean;
	children: ParsedMenuItem[];
}

export interface ParsedMenuTemplate {
	isExtended: boolean;
	items: ParsedMenuItem[];
}

export interface ParsedDialogControl {
	id: number;
	className: string;
	title: string;
	x: number;
	y: number;
	width: number;
	height: number;
	style: number;
	exStyle: number;
	helpId: number;
}

export interface ParsedDialogTemplate {
	isExtended: boolean;
	title: string;
	className: string;
	menuName: string | number | null;
	x: number;
	y: number;
	width: number;
	height: number;
	style: number;
	exStyle: number;
	helpId: number;
	fontName: string;
	fontSize: number;
	controls: ParsedDialogControl[];
}

export interface ParsedAccelerator {
	fVirt: number;
	key: number;
	cmd: number;
}

interface InternalResourceEntry {
	type: number | string;
	name: number | string;
	lang: number;
	dataRva: number;
	size: number;
	codePage: number;
}

interface SzOrOrdResult {
	kind: 'empty' | 'ordinal' | 'string';
	ordinal: number;
	text: string;
	nextOffset: number;
}

function align4(offset: number): number {
	return (offset + 3) & ~3;
}

function readUtf16Z(view: DataView, offset: number): { text: string; nextOffset: number } {
	let out = '';
	let pos = offset;
	while (pos + 2 <= view.byteLength) {
		const ch = view.getUint16(pos, true);
		pos += 2;
		if (ch === 0) break;
		out += String.fromCharCode(ch);
	}
	return { text: out, nextOffset: pos };
}

function readSzOrOrd(view: DataView, offset: number): SzOrOrdResult {
	if (offset + 2 > view.byteLength) {
		return { kind: 'empty', ordinal: 0, text: '', nextOffset: offset };
	}
	const first = view.getUint16(offset, true);
	if (first === 0x0000) {
		return { kind: 'empty', ordinal: 0, text: '', nextOffset: offset + 2 };
	}
	if (first === 0xffff) {
		const ord = offset + 4 <= view.byteLength ? view.getUint16(offset + 2, true) : 0;
		return { kind: 'ordinal', ordinal: ord, text: `#${ord}`, nextOffset: offset + 4 };
	}
	const { text, nextOffset } = readUtf16Z(view, offset);
	return { kind: 'string', ordinal: 0, text, nextOffset };
}

function maskShiftAndScale(value: number, mask: number): number {
	if (mask === 0) return 0;
	let m = mask >>> 0;
	let shift = 0;
	while ((m & 1) === 0) {
		m >>>= 1;
		shift++;
	}
	const maxVal = m;
	if (maxVal === 0) return 0;
	const extracted = (value & mask) >>> shift;
	return Math.round((extracted * 255) / maxVal);
}

interface DibDecodeInternal {
	bitmap: DecodedBitmap;
	topDown: boolean;
	bitCount: number;
	hasExplicitAlpha: boolean;
	andMaskOffset: number;
}

function decodeDibInternal(data: Uint8Array, isIconXorMask: boolean): DibDecodeInternal | null {
	if (data.byteLength < 12) return null;
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const biSize = view.getUint32(0, true);
	if (biSize < 12 || biSize > data.byteLength) return null;

	let width: number;
	let rawHeight: number;
	let bitCount: number;
	let compression: number;
	let clrUsed: number;
	let paletteEntrySize: number;

	if (biSize === 12) {
		// OS/2 BITMAPCOREHEADER
		width = view.getUint16(4, true);
		rawHeight = view.getUint16(6, true);
		bitCount = view.getUint16(10, true);
		compression = BI_RGB;
		clrUsed = 0;
		paletteEntrySize = 3;
	} else {
		if (data.byteLength < 40) return null;
		width = view.getInt32(4, true);
		rawHeight = view.getInt32(8, true);
		bitCount = view.getUint16(14, true);
		compression = view.getUint32(16, true);
		clrUsed = view.getUint32(32, true);
		paletteEntrySize = 4;
	}

	const absWidth = Math.abs(width);
	const topDown = rawHeight < 0;
	let height = Math.abs(rawHeight);
	if (isIconXorMask && height >= 2) {
		height = Math.floor(height / 2);
	}

	if (absWidth === 0 || height === 0 || absWidth > 16384 || height > 16384) {
		return null;
	}

	let rMask = 0x7c00;
	let gMask = 0x03e0;
	let bMask = 0x001f;
	let paletteOffset = biSize;

	if (compression === BI_BITFIELDS && biSize === 40 && biSize + 12 <= data.byteLength) {
		rMask = view.getUint32(biSize, true);
		gMask = view.getUint32(biSize + 4, true);
		bMask = view.getUint32(biSize + 8, true);
		paletteOffset = biSize + 12;
	} else if (compression === BI_BITFIELDS && biSize >= 52) {
		rMask = view.getUint32(40, true);
		gMask = view.getUint32(44, true);
		bMask = view.getUint32(48, true);
	}

	let paletteCount = 0;
	if (bitCount <= 8) {
		paletteCount = clrUsed > 0 ? Math.min(clrUsed, 256) : 1 << bitCount;
	} else if (clrUsed > 0) {
		paletteCount = Math.min(clrUsed, 256);
	}

	const palette = new Uint8Array(256 * 4);
	for (let i = 0; i < paletteCount; i++) {
		const off = paletteOffset + i * paletteEntrySize;
		if (off + paletteEntrySize > data.byteLength) break;
		palette[i * 4 + 0] = data[off + 2]; // R
		palette[i * 4 + 1] = data[off + 1]; // G
		palette[i * 4 + 2] = data[off + 0]; // B
		palette[i * 4 + 3] = 255;
	}

	const pixelOffset = paletteOffset + paletteCount * paletteEntrySize;
	const rgba = new Uint8ClampedArray(absWidth * height * 4);
	let hasExplicitAlpha = false;

	const writePalettePixel = (x: number, y: number, idx: number): void => {
		if (x < 0 || x >= absWidth || y < 0 || y >= height) return;
		const outY = topDown ? y : height - 1 - y;
		const dst = (outY * absWidth + x) * 4;
		const p = (idx & 0xff) * 4;
		rgba[dst + 0] = palette[p + 0];
		rgba[dst + 1] = palette[p + 1];
		rgba[dst + 2] = palette[p + 2];
		rgba[dst + 3] = 255;
	};

	if (compression === BI_RLE8 && bitCount === 8) {
		let pos = pixelOffset;
		let x = 0;
		let y = 0;
		while (pos + 2 <= data.byteLength && y < height) {
			const count = data[pos++];
			const val = data[pos++];
			if (count > 0) {
				for (let i = 0; i < count; i++) {
					writePalettePixel(x++, y, val);
				}
			} else if (val === 0) {
				x = 0;
				y++;
			} else if (val === 1) {
				break;
			} else if (val === 2) {
				if (pos + 2 > data.byteLength) break;
				x += data[pos++];
				y += data[pos++];
			} else {
				const literalCount = val;
				for (let i = 0; i < literalCount && pos < data.byteLength; i++) {
					writePalettePixel(x++, y, data[pos++]);
				}
				if ((literalCount & 1) !== 0 && pos < data.byteLength) {
					pos++;
				}
			}
		}
		return {
			bitmap: { width: absWidth, height, rgba },
			topDown,
			bitCount,
			hasExplicitAlpha: false,
			andMaskOffset: pos,
		};
	}

	if (compression === BI_RLE4 && bitCount === 4) {
		let pos = pixelOffset;
		let x = 0;
		let y = 0;
		while (pos + 2 <= data.byteLength && y < height) {
			const count = data[pos++];
			const val = data[pos++];
			if (count > 0) {
				const hi = (val >>> 4) & 0x0f;
				const lo = val & 0x0f;
				for (let i = 0; i < count; i++) {
					writePalettePixel(x++, y, (i & 1) === 0 ? hi : lo);
				}
			} else if (val === 0) {
				x = 0;
				y++;
			} else if (val === 1) {
				break;
			} else if (val === 2) {
				if (pos + 2 > data.byteLength) break;
				x += data[pos++];
				y += data[pos++];
			} else {
				const literalCount = val;
				const byteCount = Math.ceil(literalCount / 2);
				for (let i = 0; i < literalCount; i++) {
					const bIdx = pos + (i >>> 1);
					if (bIdx >= data.byteLength) break;
					const b = data[bIdx];
					const nibble = (i & 1) === 0 ? (b >>> 4) & 0x0f : b & 0x0f;
					writePalettePixel(x++, y, nibble);
				}
				pos += byteCount;
				if ((byteCount & 1) !== 0 && pos < data.byteLength) {
					pos++;
				}
			}
		}
		return {
			bitmap: { width: absWidth, height, rgba },
			topDown,
			bitCount,
			hasExplicitAlpha: false,
			andMaskOffset: pos,
		};
	}

	if (compression !== BI_RGB && compression !== BI_BITFIELDS) {
		return null;
	}

	const rowStride = Math.floor((absWidth * bitCount + 31) / 32) * 4;

	for (let y = 0; y < height; y++) {
		const rowOff = pixelOffset + y * rowStride;
		if (rowOff >= data.byteLength) break;
		const outY = topDown ? y : height - 1 - y;

		if (bitCount === 1) {
			for (let x = 0; x < absWidth; x++) {
				const bOff = rowOff + (x >>> 3);
				if (bOff >= data.byteLength) break;
				const idx = (data[bOff] >>> (7 - (x & 7))) & 1;
				const dst = (outY * absWidth + x) * 4;
				const p = idx * 4;
				rgba[dst + 0] = palette[p + 0];
				rgba[dst + 1] = palette[p + 1];
				rgba[dst + 2] = palette[p + 2];
				rgba[dst + 3] = 255;
			}
		} else if (bitCount === 4) {
			for (let x = 0; x < absWidth; x++) {
				const bOff = rowOff + (x >>> 1);
				if (bOff >= data.byteLength) break;
				const b = data[bOff];
				const idx = (x & 1) === 0 ? (b >>> 4) & 0x0f : b & 0x0f;
				const dst = (outY * absWidth + x) * 4;
				const p = idx * 4;
				rgba[dst + 0] = palette[p + 0];
				rgba[dst + 1] = palette[p + 1];
				rgba[dst + 2] = palette[p + 2];
				rgba[dst + 3] = 255;
			}
		} else if (bitCount === 8) {
			for (let x = 0; x < absWidth; x++) {
				const bOff = rowOff + x;
				if (bOff >= data.byteLength) break;
				const p = data[bOff] * 4;
				const dst = (outY * absWidth + x) * 4;
				rgba[dst + 0] = palette[p + 0];
				rgba[dst + 1] = palette[p + 1];
				rgba[dst + 2] = palette[p + 2];
				rgba[dst + 3] = 255;
			}
		} else if (bitCount === 16) {
			for (let x = 0; x < absWidth; x++) {
				const bOff = rowOff + x * 2;
				if (bOff + 2 > data.byteLength) break;
				const v = view.getUint16(bOff, true);
				const dst = (outY * absWidth + x) * 4;
				if (compression === BI_BITFIELDS) {
					rgba[dst + 0] = maskShiftAndScale(v, rMask);
					rgba[dst + 1] = maskShiftAndScale(v, gMask);
					rgba[dst + 2] = maskShiftAndScale(v, bMask);
				} else {
					const r5 = (v >>> 10) & 0x1f;
					const g5 = (v >>> 5) & 0x1f;
					const b5 = v & 0x1f;
					rgba[dst + 0] = (r5 << 3) | (r5 >>> 2);
					rgba[dst + 1] = (g5 << 3) | (g5 >>> 2);
					rgba[dst + 2] = (b5 << 3) | (b5 >>> 2);
				}
				rgba[dst + 3] = 255;
			}
		} else if (bitCount === 24) {
			for (let x = 0; x < absWidth; x++) {
				const bOff = rowOff + x * 3;
				if (bOff + 3 > data.byteLength) break;
				const dst = (outY * absWidth + x) * 4;
				rgba[dst + 0] = data[bOff + 2];
				rgba[dst + 1] = data[bOff + 1];
				rgba[dst + 2] = data[bOff + 0];
				rgba[dst + 3] = 255;
			}
		} else if (bitCount === 32) {
			for (let x = 0; x < absWidth; x++) {
				const bOff = rowOff + x * 4;
				if (bOff + 4 > data.byteLength) break;
				const dst = (outY * absWidth + x) * 4;
				if (compression === BI_BITFIELDS) {
					const v = view.getUint32(bOff, true);
					rgba[dst + 0] = maskShiftAndScale(v, rMask);
					rgba[dst + 1] = maskShiftAndScale(v, gMask);
					rgba[dst + 2] = maskShiftAndScale(v, bMask);
					rgba[dst + 3] = 255;
				} else {
					rgba[dst + 0] = data[bOff + 2];
					rgba[dst + 1] = data[bOff + 1];
					rgba[dst + 2] = data[bOff + 0];
					const a = data[bOff + 3];
					if (a !== 0) hasExplicitAlpha = true;
					rgba[dst + 3] = a;
				}
			}
		} else {
			return null;
		}
	}

	// Standard Windows 32-bit BI_RGB DIBs leave the 4th byte as 0 (opaque BGRX).
	if (bitCount === 32 && compression === BI_RGB && !hasExplicitAlpha) {
		for (let i = 3; i < rgba.length; i += 4) {
			rgba[i] = 255;
		}
	}

	return {
		bitmap: { width: absWidth, height, rgba },
		topDown,
		bitCount,
		hasExplicitAlpha,
		andMaskOffset: pixelOffset + rowStride * height,
	};
}

export function decodeDibToRgba(data: Uint8Array, isIconXorMask = false): DecodedBitmap | null {
	const decoded = decodeDibInternal(data, isIconXorMask);
	return decoded ? { ...decoded.bitmap, format: 'rgba' } : null;
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

export function isPngPayload(data: Uint8Array): boolean {
	if (data.byteLength < 24) return false;
	for (let i = 0; i < PNG_MAGIC.length; i++) {
		if (data[i] !== PNG_MAGIC[i]) return false;
	}
	return true;
}

export function decodePngIconPayload(data: Uint8Array): DecodedBitmap | null {
	if (!isPngPayload(data)) return null;
	// Require IHDR chunk right after the 8-byte PNG signature + 4-byte chunk length.
	if (data[12] !== 0x49 || data[13] !== 0x48 || data[14] !== 0x44 || data[15] !== 0x52) {
		return null;
	}
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const width = view.getUint32(16, false);
	const height = view.getUint32(20, false);
	if (width === 0 || height === 0 || width > 16384 || height > 16384) return null;
	return {
		width,
		height,
		rgba: new Uint8ClampedArray(0),
		format: 'png',
		pngBytes: data.slice(),
	};
}

export function decodeIconPayload(data: Uint8Array): DecodedBitmap | null {
	const wasmResult = wasmDecodeIconPayload(data);
	if (wasmResult !== undefined) return wasmResult;

	if (isPngPayload(data)) {
		return decodePngIconPayload(data);
	}
	if (data.byteLength < 12) return null;

	const decoded = decodeDibInternal(data, true);
	if (!decoded) return null;

	const { width, height, rgba } = decoded.bitmap;
	const andStride = Math.floor((width + 31) / 32) * 4;
	const andBase = decoded.andMaskOffset;

	if (!decoded.hasExplicitAlpha && andBase + andStride * height <= data.byteLength) {
		for (let y = 0; y < height; y++) {
			const rowOff = andBase + y * andStride;
			const outY = decoded.topDown ? y : height - 1 - y;
			for (let x = 0; x < width; x++) {
				const maskBit = (data[rowOff + (x >>> 3)] >>> (7 - (x & 7))) & 1;
				if (maskBit === 1) {
					rgba[(outY * width + x) * 4 + 3] = 0;
				}
			}
		}
	}

	return {
		width,
		height,
		rgba,
		format: 'rgba',
	};
}

export function decodeCursorPayload(data: Uint8Array): DecodedCursor | null {
	const wasmResult = wasmDecodeCursorPayload(data);
	if (wasmResult !== undefined) return wasmResult;

	if (data.byteLength < 16) return null;
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const hotspotX = view.getUint16(0, true);
	const hotspotY = view.getUint16(2, true);
	const decoded = decodeIconPayload(data.subarray(4));
	if (!decoded) return null;
	return {
		hotspotX,
		hotspotY,
		width: decoded.width,
		height: decoded.height,
		rgba: decoded.rgba,
		format: decoded.format ?? 'rgba',
		...(decoded.pngBytes ? { pngBytes: decoded.pngBytes } : {}),
	};
}

const VS_FFI_SIGNATURE = 0xfeef04bd;

function formatVersionQuad(ms: number, ls: number): string {
	return `${(ms >>> 16) & 0xffff}.${ms & 0xffff}.${(ls >>> 16) & 0xffff}.${ls & 0xffff}`;
}

function readUtf16Bounded(view: DataView, start: number, end: number): string {
	let out = '';
	let pos = start;
	while (pos + 2 <= end && pos + 2 <= view.byteLength) {
		const ch = view.getUint16(pos, true);
		pos += 2;
		if (ch === 0) break;
		out += String.fromCharCode(ch);
	}
	return out;
}

export function parseVersionInfo(data: Uint8Array): ParsedVersionInfo | null {
	if (data.byteLength < 6) return null;
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);

	const rootLen = view.getUint16(0, true);
	const rootValLen = view.getUint16(2, true);
	const rootType = view.getUint16(4, true);
	if (rootLen < 6) return null;
	const rootEnd = Math.min(view.byteLength, rootLen);

	const rootKey = readUtf16Z(view, 6);
	let pos = align4(rootKey.nextOffset);

	let fixedFileInfo: ParsedFixedFileInfo | null = null;
	const valByteLen = rootType === 1 ? rootValLen * 2 : rootValLen;
	if (valByteLen >= 52 && pos + 52 <= rootEnd) {
		const signature = view.getUint32(pos, true);
		if (signature === VS_FFI_SIGNATURE) {
			const strucVersion = view.getUint32(pos + 4, true);
			const fileVersionMS = view.getUint32(pos + 8, true);
			const fileVersionLS = view.getUint32(pos + 12, true);
			const productVersionMS = view.getUint32(pos + 16, true);
			const productVersionLS = view.getUint32(pos + 20, true);
			const fileFlagsMask = view.getUint32(pos + 24, true);
			const fileFlags = view.getUint32(pos + 28, true);
			const fileOS = view.getUint32(pos + 32, true);
			const fileType = view.getUint32(pos + 36, true);
			const fileSubtype = view.getUint32(pos + 40, true);
			fixedFileInfo = {
				signature,
				strucVersion,
				fileVersionMS,
				fileVersionLS,
				productVersionMS,
				productVersionLS,
				fileVersion: formatVersionQuad(fileVersionMS, fileVersionLS),
				productVersion: formatVersionQuad(productVersionMS, productVersionLS),
				fileFlagsMask,
				fileFlags,
				fileOS,
				fileType,
				fileSubtype,
			};
		}
	}

	pos = align4(pos + valByteLen);

	const stringTables: Record<string, Record<string, string>> = {};

	while (pos + 6 <= rootEnd) {
		const childLen = view.getUint16(pos, true);
		if (childLen < 6) break;
		const childEnd = Math.min(rootEnd, pos + childLen);
		const childValLen = view.getUint16(pos + 2, true);
		const childType = view.getUint16(pos + 4, true);
		const childKey = readUtf16Z(view, pos + 6);
		let childPos = align4(childKey.nextOffset + (childType === 1 ? childValLen * 2 : childValLen));

		if (childKey.text === 'StringFileInfo') {
			while (childPos + 6 <= childEnd) {
				const tblLen = view.getUint16(childPos, true);
				if (tblLen < 6) break;
				const tblEnd = Math.min(childEnd, childPos + tblLen);
				const tblKey = readUtf16Z(view, childPos + 6);
				const table: Record<string, string> = {};
				let strPos = align4(tblKey.nextOffset);

				while (strPos + 6 <= tblEnd) {
					const strLen = view.getUint16(strPos, true);
					if (strLen < 6) break;
					const strEnd = Math.min(tblEnd, strPos + strLen);
					const strValChars = view.getUint16(strPos + 2, true);
					const strKey = readUtf16Z(view, strPos + 6);
					const valStart = align4(strKey.nextOffset);
					const valEnd = strValChars > 0 ? Math.min(strEnd, valStart + strValChars * 2) : valStart;
					const value = valEnd > valStart ? readUtf16Bounded(view, valStart, valEnd) : '';
					if (strKey.text.length > 0) {
						table[strKey.text] = value;
					}
					const nextStrPos = align4(strEnd);
					if (nextStrPos <= strPos) break;
					strPos = nextStrPos;
				}

				if (tblKey.text.length > 0) {
					stringTables[tblKey.text] = table;
				}
				const nextChildPos = align4(tblEnd);
				if (nextChildPos <= childPos) break;
				childPos = nextChildPos;
			}
		}

		const nextPos = align4(childEnd);
		if (nextPos <= pos) break;
		pos = nextPos;
	}

	const tableKeys = Object.keys(stringTables);
	const preferredTableKey =
		tableKeys.find((k) => k.toUpperCase().startsWith('0409')) ?? tableKeys[0];
	const strings: Record<string, string> = preferredTableKey
		? { ...stringTables[preferredTableKey] }
		: {};

	return {
		fixedFileInfo,
		fileVersion: fixedFileInfo?.fileVersion ?? strings.FileVersion ?? '',
		productVersion: fixedFileInfo?.productVersion ?? strings.ProductVersion ?? '',
		fileFlags: fixedFileInfo?.fileFlags ?? 0,
		fileOS: fixedFileInfo?.fileOS ?? 0,
		fileType: fixedFileInfo?.fileType ?? 0,
		strings,
		stringTables,
	};
}

function readAsciiZ(data: Uint8Array, offset: number): string {
	if (offset <= 0 || offset >= data.byteLength) return '';
	let out = '';
	for (let i = offset; i < data.byteLength; i++) {
		const b = data[i];
		if (b === 0) break;
		out += String.fromCharCode(b);
	}
	return out;
}

export function parseFntResource(
	data: Uint8Array,
	id: number | string = 0,
	lang = 0,
): ParsedFontResource | null {
	if (data.byteLength < 117) return null;
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const dfVersion = view.getUint16(0, true);
	if (dfVersion === 0) return null;

	const dfSize = view.getUint32(2, true);
	const dfPoints = view.getUint16(68, true);
	const dfItalic = data[80] !== 0;
	const dfWeight = view.getUint16(83, true);
	const dfCharSet = data[85];
	const dfPixWidth = view.getUint16(86, true);
	const dfPixHeight = view.getUint16(88, true);
	const dfAvgWidth = view.getUint16(91, true);
	const dfMaxWidth = view.getUint16(93, true);
	const dfFaceOffset = view.getUint32(105, true);
	const dfFace = readAsciiZ(data, dfFaceOffset);

	return {
		id,
		lang,
		dfVersion,
		dfSize,
		dfPoints,
		dfWeight,
		dfItalic,
		dfCharSet,
		dfPixWidth,
		dfPixHeight,
		dfAvgWidth,
		dfMaxWidth,
		dfFaceOffset,
		dfFace,
		data: data.slice(),
	};
}

function parseFontDirFaceNames(data: Uint8Array): Map<number, string> {
	const faces = new Map<number, string>();
	if (data.byteLength < 2) return faces;
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const count = view.getUint16(0, true);
	let pos = 2;
	for (let i = 0; i < count; i++) {
		// Each DIRENTRY is fontOrdinal (u16) + 113-byte FONTDIRENTRY + szDeviceName\0 + szFaceName\0.
		if (pos + 2 + 113 > data.byteLength) break;
		const ordinal = view.getUint16(pos, true);
		pos += 2 + 113;
		while (pos < data.byteLength && data[pos] !== 0) pos++;
		if (pos < data.byteLength) pos++; // skip NUL after szDeviceName
		let face = '';
		while (pos < data.byteLength && data[pos] !== 0) {
			face += String.fromCharCode(data[pos++]);
		}
		if (pos < data.byteLength) pos++; // skip NUL after szFaceName
		if (face) faces.set(ordinal, face);
	}
	return faces;
}

function readNeLengthPrefixedString(bytes: Uint8Array, offset: number): string {
	if (offset < 0 || offset >= bytes.byteLength) return '';
	const len = bytes[offset];
	if (offset + 1 + len > bytes.byteLength) return '';
	let out = '';
	for (let i = 0; i < len; i++) {
		out += String.fromCharCode(bytes[offset + 1 + i]);
	}
	return out;
}

export function parseNeResources(bytes: Uint8Array): NeResourceTable | null {
	if (bytes.byteLength < 0x40) return null;
	if (bytes[0] !== 0x4d || bytes[1] !== 0x5a) return null; // 'MZ'

	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const neOffset = view.getUint32(0x3c, true);
	if (neOffset < 0x40 || neOffset + 0x40 > bytes.byteLength) return null;
	if (bytes[neOffset] !== 0x4e || bytes[neOffset + 1] !== 0x45) return null; // 'NE'

	const neRsrcTab = view.getUint16(neOffset + 0x24, true);
	const neResTab = view.getUint16(neOffset + 0x26, true);
	const resourceTableOffset = neOffset + neRsrcTab;

	const entries: NeResourceEntry[] = [];
	const buildTable = (alignShift: number): NeResourceTable => ({
		neOffset,
		resourceTableOffset,
		alignShift,
		entries,
		findResource(type: number | string, id: number | string): NeResourceEntry | null {
			const normType = normalizeResourceKey(type);
			const normId = normalizeResourceKey(id);
			for (const entry of entries) {
				const typeMatch =
					typeof entry.type === 'number' && typeof normType === 'number'
						? (entry.type >>> 0) === (normType >>> 0)
						: typeof entry.type === 'string' && typeof normType === 'string'
							? entry.type.toUpperCase() === normType.toUpperCase()
							: false;
				if (!typeMatch) continue;
				const idMatch =
					typeof entry.id === 'number' && typeof normId === 'number'
						? (entry.id >>> 0) === (normId >>> 0)
						: typeof entry.id === 'string' && typeof normId === 'string'
							? entry.id.toUpperCase() === normId.toUpperCase()
							: false;
				if (idMatch) return entry;
			}
			return null;
		},
		getByType(type: number | string): NeResourceEntry[] {
			const normType = normalizeResourceKey(type);
			return entries.filter((entry) =>
				typeof entry.type === 'number' && typeof normType === 'number'
					? (entry.type >>> 0) === (normType >>> 0)
					: typeof entry.type === 'string' && typeof normType === 'string'
						? entry.type.toUpperCase() === normType.toUpperCase()
						: false,
			);
		},
	});

	if (neRsrcTab === 0 || neRsrcTab === neResTab) {
		return buildTable(0);
	}
	if (resourceTableOffset + 2 > bytes.byteLength) return null;

	const tableEnd =
		neResTab > neRsrcTab
			? Math.min(bytes.byteLength, neOffset + neResTab)
			: bytes.byteLength;

	const alignShift = view.getUint16(resourceTableOffset, true);
	if (alignShift > 30) return null;
	const shiftMult = 2 ** alignShift;

	let pos = resourceTableOffset + 2;
	while (pos + 2 <= tableEnd) {
		const rtTypeID = view.getUint16(pos, true);
		if (rtTypeID === 0) break;
		if (pos + 8 > tableEnd) break;
		const rtResourceCount = view.getUint16(pos + 2, true);
		pos += 8; // rtTypeID (2) + rtResourceCount (2) + rtReserved (4)

		const typeKey: number | string =
			(rtTypeID & 0x8000) !== 0
				? rtTypeID & 0x7fff
				: readNeLengthPrefixedString(bytes, resourceTableOffset + rtTypeID);

		for (let i = 0; i < rtResourceCount; i++) {
			if (pos + 12 > tableEnd) break;
			const rnOffset = view.getUint16(pos, true);
			const rnLength = view.getUint16(pos + 2, true);
			const rnFlags = view.getUint16(pos + 4, true);
			const rnID = view.getUint16(pos + 6, true);
			pos += 12;

			const idKey: number | string =
				(rnID & 0x8000) !== 0
					? rnID & 0x7fff
					: readNeLengthPrefixedString(bytes, resourceTableOffset + rnID);

			const offset = rnOffset * shiftMult;
			const length = rnLength * shiftMult;
			const data =
				offset < bytes.byteLength
					? bytes.subarray(offset, Math.min(bytes.byteLength, offset + length))
					: new Uint8Array(0);

			entries.push({
				type: typeKey,
				id: idKey,
				offset,
				length,
				flags: rnFlags,
				data,
			});
		}
	}

	return buildTable(alignShift);
}

// Authentic Win32 MulDiv rounding half away from zero.
export function mulDiv(nNumber: number, nNumerator: number, nDenominator: number): number {
	if (nDenominator === 0) return -1;
	const prod = nNumber * nNumerator;
	const absDen = Math.abs(nDenominator);
	const sign = (prod < 0) !== (nDenominator < 0) ? -1 : 1;
	return (sign * Math.floor((Math.abs(prod) + Math.floor(absDen / 2)) / absDen)) | 0;
}

interface DialogFontMetricProfile {
	refPt: number;
	baseX: number;
	baseY: number;
}

const DIALOG_FONT_METRICS: Record<string, DialogFontMetricProfile> = {
	'system': { refPt: 10, baseX: 8, baseY: 16 },
	'ms shell dlg': { refPt: 8, baseX: 6, baseY: 13 },
	'ms sans serif': { refPt: 8, baseX: 6, baseY: 13 },
	'microsoft sans serif': { refPt: 8, baseX: 6, baseY: 13 },
	'ms shell dlg 2': { refPt: 8, baseX: 6, baseY: 13 },
	'tahoma': { refPt: 8, baseX: 6, baseY: 13 },
	'segoe ui': { refPt: 9, baseX: 7, baseY: 15 },
	'arial': { refPt: 8, baseX: 6, baseY: 14 },
	'helvetica': { refPt: 8, baseX: 6, baseY: 14 },
	'verdana': { refPt: 8, baseX: 6, baseY: 14 },
	'courier new': { refPt: 9, baseX: 7, baseY: 15 },
	'consolas': { refPt: 9, baseX: 7, baseY: 15 },
	'fixedsys': { refPt: 9, baseX: 8, baseY: 15 },
	'lucida console': { refPt: 9, baseX: 7, baseY: 15 },
};

export function computeDialogBaseUnits(spec?: DialogFontSpec | null): DialogBaseUnits {
	const rawName = (spec?.faceName ?? '').trim().toLowerCase();
	const dpi = spec?.dpi && spec.dpi > 0 ? spec.dpi : 96;

	// A dialog without DS_SETFONT or an explicit font uses the System bitmap font (8x16).
	const hasExplicitSize =
		(spec?.pointSize !== undefined && spec.pointSize > 0) ||
		(spec?.lfHeight !== undefined && spec.lfHeight !== 0);
	if (!rawName && !hasExplicitSize) {
		return {
			baseX: Math.max(1, Math.round((8 * dpi) / 96)),
			baseY: Math.max(1, Math.round((16 * dpi) / 96)),
		};
	}

	const profile = DIALOG_FONT_METRICS[rawName] ?? DIALOG_FONT_METRICS['ms shell dlg'];

	let effectivePt = profile.refPt;
	if (spec?.pointSize !== undefined && spec.pointSize > 0) {
		effectivePt = spec.pointSize;
	} else if (spec?.lfHeight !== undefined && spec.lfHeight !== 0) {
		// In Win32 LOGFONT, negative lfHeight = -MulDiv(pt, dpi, 72); round to nearest integer pt
		// so standard 96-DPI heights (-11 -> 8pt, -12 -> 9pt, -16 -> 12pt) hit exact table entries.
		const absPx = Math.abs(spec.lfHeight);
		effectivePt = Math.max(1, Math.round((absPx * 72) / dpi));
	}

	const scale = (effectivePt / profile.refPt) * (dpi / 96);
	return {
		baseX: Math.max(1, Math.round(profile.baseX * scale)),
		baseY: Math.max(1, Math.round(profile.baseY * scale)),
	};
}

export function mapDialogRect(
	rect: { left: number; top: number; right: number; bottom: number },
	spec?: DialogFontSpec | null,
): { left: number; top: number; right: number; bottom: number } {
	const { baseX, baseY } = computeDialogBaseUnits(spec);
	return {
		left: mulDiv(rect.left, baseX, 4),
		top: mulDiv(rect.top, baseY, 8),
		right: mulDiv(rect.right, baseX, 4),
		bottom: mulDiv(rect.bottom, baseY, 8),
	};
}

function parseStandardMenuList(
	view: DataView,
	startOffset: number,
	depth: number,
): { items: ParsedMenuItem[]; nextOffset: number } {
	const items: ParsedMenuItem[] = [];
	let pos = startOffset;
	if (depth > 16) return { items, nextOffset: pos };

	while (pos + 2 <= view.byteLength) {
		const flags = view.getUint16(pos, true);
		pos += 2;

		const isPopup = (flags & MF_POPUP) !== 0;
		let id = 0;
		if (!isPopup) {
			if (pos + 2 > view.byteLength) break;
			id = view.getUint16(pos, true);
			pos += 2;
		}

		const str = readUtf16Z(view, pos);
		pos = str.nextOffset;

		const isSeparator = !isPopup && ((flags & MF_SEPARATOR) !== 0 || (id === 0 && str.text === ''));
		let children: ParsedMenuItem[] = [];
		if (isPopup) {
			const childRes = parseStandardMenuList(view, pos, depth + 1);
			children = childRes.items;
			pos = childRes.nextOffset;
		}

		items.push({
			id,
			text: str.text,
			flags,
			isPopup,
			isSeparator,
			children,
		});

		if ((flags & MF_END) !== 0) break;
	}

	return { items, nextOffset: pos };
}

function parseExtendedMenuList(
	view: DataView,
	startOffset: number,
	depth: number,
): { items: ParsedMenuItem[]; nextOffset: number } {
	const items: ParsedMenuItem[] = [];
	let pos = align4(startOffset);
	if (depth > 16) return { items, nextOffset: pos };

	while (pos + 14 <= view.byteLength) {
		const dwType = view.getUint32(pos, true);
		const dwState = view.getUint32(pos + 4, true);
		const uId = view.getUint32(pos + 8, true);
		const bResInfo = view.getUint16(pos + 12, true);
		pos += 14;

		const str = readUtf16Z(view, pos);
		pos = align4(str.nextOffset);

		const isPopup = (bResInfo & MFR_POPUP) !== 0;
		const isSeparator = !isPopup && ((dwType & MFT_SEPARATOR) !== 0 || (uId === 0 && str.text === ''));
		let children: ParsedMenuItem[] = [];
		if (isPopup) {
			if (pos + 4 <= view.byteLength) {
				pos += 4; // dwHelpId
			}
			const childRes = parseExtendedMenuList(view, pos, depth + 1);
			children = childRes.items;
			pos = childRes.nextOffset;
		}

		const flags = (dwType | dwState | (isPopup ? MF_POPUP : 0) | (isSeparator ? MF_SEPARATOR : 0)) >>> 0;
		items.push({
			id: uId,
			text: str.text,
			flags,
			isPopup,
			isSeparator,
			children,
		});

		if ((bResInfo & MFR_END) !== 0) break;
	}

	return { items, nextOffset: pos };
}

function resolveDialogClass(res: SzOrOrdResult): string {
	if (res.kind === 'ordinal') {
		return PREDEFINED_DIALOG_CLASSES[res.ordinal] ?? `#${res.ordinal}`;
	}
	return res.text;
}

function normalizeResourceKey(key: number | string): number | string {
	if (typeof key === 'number') return key >>> 0;
	if (key.startsWith('#')) {
		const parsed = Number.parseInt(key.slice(1), 10);
		if (Number.isFinite(parsed) && String(parsed) === key.slice(1)) {
			return parsed >>> 0;
		}
	}
	return key.toUpperCase();
}

export function parseDialogTemplate(data: Uint8Array): ParsedDialogTemplate | null {
	if (data.byteLength < 18) return null;

	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const isExtended = view.getUint16(0, true) === 1 && view.getUint16(2, true) === 0xffff;

	let helpId = 0;
	let style = 0;
	let exStyle = 0;
	let itemCount = 0;
	let x = 0;
	let y = 0;
	let width = 0;
	let height = 0;
	let pos = 0;

	if (isExtended) {
		if (view.byteLength < 26) return null;
		helpId = view.getUint32(4, true);
		exStyle = view.getUint32(8, true);
		style = view.getUint32(12, true);
		itemCount = view.getUint16(16, true);
		x = view.getInt16(18, true);
		y = view.getInt16(20, true);
		width = view.getInt16(22, true);
		height = view.getInt16(24, true);
		pos = 26;
	} else {
		style = view.getUint32(0, true);
		exStyle = view.getUint32(4, true);
		itemCount = view.getUint16(8, true);
		x = view.getInt16(10, true);
		y = view.getInt16(12, true);
		width = view.getInt16(14, true);
		height = view.getInt16(16, true);
		pos = 18;
	}

	const menuRes = readSzOrOrd(view, pos);
	pos = menuRes.nextOffset;
	const menuName: string | number | null =
		menuRes.kind === 'empty'
			? null
			: menuRes.kind === 'ordinal'
				? menuRes.ordinal
				: menuRes.text;

	const classRes = readSzOrOrd(view, pos);
	pos = classRes.nextOffset;
	const className = resolveDialogClass(classRes);

	const titleRes = readUtf16Z(view, pos);
	pos = titleRes.nextOffset;

	let fontSize = 0;
	let fontName = '';
	if ((style & DS_SETFONT) !== 0 || (style & DS_SHELLFONT) === DS_SHELLFONT) {
		if (pos + 2 <= view.byteLength) {
			fontSize = view.getUint16(pos, true);
			pos += 2;
			if (isExtended && pos + 4 <= view.byteLength) {
				// weight (u16), italic (u8), charset (u8)
				pos += 4;
			}
			const fontRes = readUtf16Z(view, pos);
			fontName = fontRes.text;
			pos = fontRes.nextOffset;
		}
	}

	const controls: ParsedDialogControl[] = [];
	for (let i = 0; i < itemCount; i++) {
		pos = align4(pos);
		let ctrlHelpId = 0;
		let ctrlExStyle = 0;
		let ctrlStyle = 0;
		let cx = 0;
		let cy = 0;
		let cw = 0;
		let ch = 0;
		let ctrlId = 0;

		if (isExtended) {
			if (pos + 24 > view.byteLength) break;
			ctrlHelpId = view.getUint32(pos, true);
			ctrlExStyle = view.getUint32(pos + 4, true);
			ctrlStyle = view.getUint32(pos + 8, true);
			cx = view.getInt16(pos + 12, true);
			cy = view.getInt16(pos + 14, true);
			cw = view.getInt16(pos + 16, true);
			ch = view.getInt16(pos + 18, true);
			ctrlId = view.getUint32(pos + 20, true);
			pos += 24;
		} else {
			if (pos + 18 > view.byteLength) break;
			ctrlStyle = view.getUint32(pos, true);
			ctrlExStyle = view.getUint32(pos + 4, true);
			cx = view.getInt16(pos + 8, true);
			cy = view.getInt16(pos + 10, true);
			cw = view.getInt16(pos + 12, true);
			ch = view.getInt16(pos + 14, true);
			ctrlId = view.getUint16(pos + 16, true);
			pos += 18;
		}

		const ctrlClassRes = readSzOrOrd(view, pos);
		pos = ctrlClassRes.nextOffset;
		const ctrlTitleRes = readSzOrOrd(view, pos);
		pos = ctrlTitleRes.nextOffset;

		if (pos + 2 <= view.byteLength) {
			const extraCount = view.getUint16(pos, true);
			pos += 2 + extraCount;
		}

		controls.push({
			id: ctrlId,
			className: resolveDialogClass(ctrlClassRes),
			title: ctrlTitleRes.text,
			x: cx,
			y: cy,
			width: cw,
			height: ch,
			style: ctrlStyle,
			exStyle: ctrlExStyle,
			helpId: ctrlHelpId,
		});
	}

	return {
		isExtended,
		title: titleRes.text,
		className,
		menuName,
		x,
		y,
		width,
		height,
		style,
		exStyle,
		helpId,
		fontName,
		fontSize,
		controls,
	};
}

export class ResourceTable {
	private readonly mem: GuestMemory;
	private readonly imageBase: number;
	private readonly rsrcRva: number;
	private readonly rsrcSize: number;
	private readonly entries: InternalResourceEntry[] = [];

	constructor(mem: GuestMemory, imageBase: number, rsrcRva: number, rsrcSize: number) {
		this.mem = mem;
		this.imageBase = imageBase >>> 0;
		this.rsrcRva = rsrcRva >>> 0;
		this.rsrcSize = rsrcSize >>> 0;

		if (this.rsrcRva > 0 && this.rsrcSize >= 16) {
			this.parseDirectory(0, 0, null, null, new Set<number>());
		}
	}

	static fromPeImage(mem: GuestMemory, imageBase: number, info: PeImageInfo): ResourceTable | null {
		const dir = info.dataDirectories[IMAGE_DIRECTORY_ENTRY_RESOURCE];
		if (!dir || dir.virtualAddress === 0 || dir.size < 16) {
			return null;
		}
		return new ResourceTable(mem, imageBase, dir.virtualAddress, dir.size);
	}

	private readResourceDirString(offset: number): string {
		const base = (this.imageBase + this.rsrcRva + offset) >>> 0;
		if (offset + 2 > this.rsrcSize || !this.mem.isMapped(base, 2)) {
			return '';
		}
		const charLen = this.mem.readU16(base);
		const byteLen = charLen * 2;
		if (!this.mem.isMapped(base + 2, byteLen)) {
			return '';
		}
		let out = '';
		for (let i = 0; i < charLen; i++) {
			out += String.fromCharCode(this.mem.readU16(base + 2 + i * 2));
		}
		return out;
	}

	private parseDirectory(
		dirOffset: number,
		depth: number,
		typeKey: number | string | null,
		nameKey: number | string | null,
		visited: Set<number>,
	): void {
		if (depth > 3 || visited.has(dirOffset)) return;
		if (dirOffset + 16 > this.rsrcSize) return;

		const dirAddr = (this.imageBase + this.rsrcRva + dirOffset) >>> 0;
		if (!this.mem.isMapped(dirAddr, 16)) return;

		visited.add(dirOffset);

		const numNamed = this.mem.readU16(dirAddr + 12);
		const numId = this.mem.readU16(dirAddr + 14);
		const total = Math.min(numNamed + numId, 4096);

		for (let i = 0; i < total; i++) {
			const entryOff = dirOffset + 16 + i * 8;
			if (entryOff + 8 > this.rsrcSize) break;
			const entryAddr = (this.imageBase + this.rsrcRva + entryOff) >>> 0;
			if (!this.mem.isMapped(entryAddr, 8)) break;

			const nameOrId = this.mem.readU32(entryAddr);
			const dataOrSub = this.mem.readU32(entryAddr + 4);

			let key: number | string;
			if ((nameOrId & 0x8000_0000) !== 0) {
				key = this.readResourceDirString(nameOrId & 0x7fff_ffff);
			} else {
				key = nameOrId >>> 0;
			}

			const isSubdir = (dataOrSub & 0x8000_0000) !== 0;
			const targetOffset = dataOrSub & 0x7fff_ffff;

			if (isSubdir && depth < 2) {
				if (depth === 0) {
					this.parseDirectory(targetOffset, 1, key, null, visited);
				} else {
					this.parseDirectory(targetOffset, 2, typeKey, key, visited);
				}
			} else if (!isSubdir) {
				if (targetOffset + 16 > this.rsrcSize) continue;
				const dataEntryAddr = (this.imageBase + this.rsrcRva + targetOffset) >>> 0;
				if (!this.mem.isMapped(dataEntryAddr, 16)) continue;

				const dataRva = this.mem.readU32(dataEntryAddr + 0);
				const size = this.mem.readU32(dataEntryAddr + 4);
				const codePage = this.mem.readU32(dataEntryAddr + 8);

				const resolvedType = depth === 0 ? key : (typeKey ?? 0);
				const resolvedName = depth === 1 ? key : (nameKey ?? 0);
				const resolvedLang = depth >= 2 && typeof key === 'number' ? key : 0;

				this.entries.push({
					type: resolvedType,
					name: resolvedName,
					lang: resolvedLang,
					dataRva,
					size,
					codePage,
				});
			}
		}

		visited.delete(dirOffset);
	}

	private matchesKey(entryKey: number | string, queryKey: number | string): boolean {
		if (typeof entryKey === 'number' && typeof queryKey === 'number') {
			return (entryKey >>> 0) === (queryKey >>> 0);
		}
		if (typeof entryKey === 'string' && typeof queryKey === 'string') {
			return entryKey.toUpperCase() === queryKey.toUpperCase();
		}
		return false;
	}

	findResource(type: number | string, name: number | string, lang?: number): ResourceData | null {
		const normType = normalizeResourceKey(type);
		const normName = normalizeResourceKey(name);

		const matches: InternalResourceEntry[] = [];
		for (const entry of this.entries) {
			if (this.matchesKey(entry.type, normType) && this.matchesKey(entry.name, normName)) {
				matches.push(entry);
			}
		}
		if (matches.length === 0) return null;

		let chosen: InternalResourceEntry | undefined;
		if (lang !== undefined && lang !== 0) {
			chosen = matches.find((e) => e.lang === lang);
			if (!chosen) return null;
		} else {
			chosen =
				matches.find((e) => e.lang === 0x0409) ??
				matches.find((e) => e.lang === 0) ??
				matches[0];
		}

		const absAddr = (this.imageBase + chosen.dataRva) >>> 0;
		if (!this.mem.isMapped(absAddr, chosen.size)) {
			return null;
		}

		return {
			dataRva: chosen.dataRva,
			size: chosen.size,
			data: this.mem.readBytes(absAddr, chosen.size),
		};
	}

	listResources(): ResourceListing[] {
		return this.entries.map((e) => ({
			type: e.type,
			name: e.name,
			lang: e.lang,
			size: e.size,
		}));
	}

	loadString(id: number, lang?: number): string | null {
		const uid = id >>> 0;
		const blockId = Math.floor(uid / 16) + 1;
		const indexInBlock = uid % 16;

		const res = this.findResource(RT_STRING, blockId, lang);
		if (!res || res.data.byteLength < 2) return null;

		const view = new DataView(res.data.buffer, res.data.byteOffset, res.data.byteLength);
		let pos = 0;

		for (let i = 0; i < 16; i++) {
			if (pos + 2 > view.byteLength) return null;
			const charLen = view.getUint16(pos, true);
			pos += 2;
			const byteLen = charLen * 2;
			if (pos + byteLen > view.byteLength) return null;

			if (i === indexInBlock) {
				if (charLen === 0) return null;
				let out = '';
				for (let c = 0; c < charLen; c++) {
					out += String.fromCharCode(view.getUint16(pos + c * 2, true));
				}
				return out;
			}
			pos += byteLen;
		}

		return null;
	}

	loadMessage(messageId: number, lang?: number): string | null {
		const id = messageId >>> 0;
		const res = this.findResource(RT_MESSAGETABLE, 1, lang);
		if (!res || res.data.byteLength < 4) return null;

		const view = new DataView(res.data.buffer, res.data.byteOffset, res.data.byteLength);
		const numBlocks = view.getUint32(0, true);
		for (let b = 0; b < numBlocks; b++) {
			const blockOff = 4 + b * 12;
			if (blockOff + 12 > view.byteLength) break;
			const lowId = view.getUint32(blockOff, true);
			const highId = view.getUint32(blockOff + 4, true);
			if (id < lowId || id > highId) continue;

			let entryOff = view.getUint32(blockOff + 8, true);
			const targetIndex = id - lowId;
			for (let idx = 0; idx <= targetIndex; idx++) {
				if (entryOff + 4 > view.byteLength) return null;
				const entryLen = view.getUint16(entryOff, true);
				const flags = view.getUint16(entryOff + 2, true);
				if (entryLen < 4 || entryOff + entryLen > view.byteLength) return null;
				if (idx === targetIndex) {
					const payloadStart = entryOff + 4;
					const payloadLen = entryLen - 4;
					if ((flags & 0x0001) !== 0) {
						// MESSAGE_RESOURCE_UNICODE (UTF-16LE)
						let out = '';
						for (let pos = 0; pos + 1 < payloadLen; pos += 2) {
							const ch = view.getUint16(payloadStart + pos, true);
							if (ch === 0) break;
							out += String.fromCharCode(ch);
						}
						return out;
					}
					let out = '';
					for (let pos = 0; pos < payloadLen; pos++) {
						const ch = view.getUint8(payloadStart + pos);
						if (ch === 0) break;
						out += String.fromCharCode(ch);
					}
					return out;
				}
				entryOff += entryLen;
			}
			return null;
		}
		return null;
	}

	loadBitmap(nameOrId: number | string, lang?: number): DecodedBitmap | null {
		const res = this.findResource(RT_BITMAP, nameOrId, lang);
		if (!res) return null;
		return decodeDibToRgba(res.data, false);
	}

	loadMenu(nameOrId: number | string, lang?: number): ParsedMenuTemplate | null {
		const res = this.findResource(RT_MENU, nameOrId, lang);
		if (!res || res.data.byteLength < 4) return null;

		const view = new DataView(res.data.buffer, res.data.byteOffset, res.data.byteLength);
		const version = view.getUint16(0, true);
		const offset = view.getUint16(2, true);

		if (version === 1) {
			const start = 4 + offset;
			const { items } = parseExtendedMenuList(view, start, 0);
			return { isExtended: true, items };
		}

		if (version === 0) {
			const start = 4 + offset;
			const { items } = parseStandardMenuList(view, start, 0);
			return { isExtended: false, items };
		}

		return null;
	}

	loadDialog(nameOrId: number | string, lang?: number): ParsedDialogTemplate | null {
		const res = this.findResource(RT_DIALOG, nameOrId, lang);
		if (!res) return null;
		return parseDialogTemplate(res.data);
	}

	loadAccelerators(nameOrId: number | string, lang?: number): ParsedAccelerator[] {
		const res = this.findResource(RT_ACCELERATOR, nameOrId, lang);
		if (!res || res.data.byteLength < 8) return [];

		const view = new DataView(res.data.buffer, res.data.byteOffset, res.data.byteLength);
		const out: ParsedAccelerator[] = [];
		let pos = 0;

		while (pos + 8 <= view.byteLength) {
			const fFlags = view.getUint16(pos, true);
			const key = view.getUint16(pos + 2, true);
			const cmd = view.getUint16(pos + 4, true);
			pos += 8;

			out.push({
				fVirt: fFlags & 0x7f,
				key,
				cmd,
			});

			if ((fFlags & 0x80) !== 0) break;
		}

		return out;
	}

	loadIcon(nameOrId: number | string, lang?: number): DecodedBitmap | null {
		const groupRes = this.findResource(RT_GROUP_ICON, nameOrId, lang);
		if (!groupRes || groupRes.data.byteLength < 6) return null;

		const view = new DataView(
			groupRes.data.buffer,
			groupRes.data.byteOffset,
			groupRes.data.byteLength,
		);
		const count = view.getUint16(4, true);
		if (count === 0) return null;

		interface IconCandidate {
			width: number;
			height: number;
			bitCount: number;
			colorCount: number;
			id: number;
		}

		const candidates: IconCandidate[] = [];
		for (let i = 0; i < count; i++) {
			const off = 6 + i * 14;
			if (off + 14 > view.byteLength) break;
			const w = view.getUint8(off) || 256;
			const h = view.getUint8(off + 1) || 256;
			const colorCount = view.getUint8(off + 2);
			const rawBitCount = view.getUint16(off + 6, true);
			const bitCount = rawBitCount || (colorCount > 0 ? Math.ceil(Math.log2(colorCount)) : 0);
			const id = view.getUint16(off + 12, true);
			candidates.push({ width: w, height: h, bitCount, colorCount, id });
		}

		// Prefer 32x32 with highest color depth and palette count, otherwise largest non-PNG DIB up to 64x64.
		const colorsOf = (c: IconCandidate): number =>
			c.colorCount > 0 ? c.colorCount : 1 << Math.min(c.bitCount, 24);
		candidates.sort((a, b) => {
			const aPref = a.width === 32 && a.height === 32 ? 1 : 0;
			const bPref = b.width === 32 && b.height === 32 ? 1 : 0;
			if (aPref !== bPref) return bPref - aPref;
			if (a.bitCount !== b.bitCount) return b.bitCount - a.bitCount;
			const colorDiff = colorsOf(b) - colorsOf(a);
			if (colorDiff !== 0) return colorDiff;
			return b.width * b.height - a.width * a.height;
		});

		for (const cand of candidates) {
			const iconRes = this.findResource(RT_ICON, cand.id, lang);
			if (!iconRes || iconRes.data.byteLength < 12) continue;

			const decoded = decodeIconPayload(iconRes.data);
			if (decoded) return decoded;
		}

		return null;
	}

	loadCursorResource(nameOrId: number | string, lang?: number): DecodedCursor | null {
		const groupRes = this.findResource(RT_GROUP_CURSOR, nameOrId, lang);
		if (groupRes && groupRes.data.byteLength >= 6) {
			const view = new DataView(
				groupRes.data.buffer,
				groupRes.data.byteOffset,
				groupRes.data.byteLength,
			);
			const count = view.getUint16(4, true);

			interface CursorCandidate {
				width: number;
				height: number;
				bitCount: number;
				id: number;
			}

			const candidates: CursorCandidate[] = [];
			for (let i = 0; i < count; i++) {
				const off = 6 + i * 14;
				if (off + 14 > view.byteLength) break;
				const width = view.getUint16(off, true);
				const height = view.getUint16(off + 2, true);
				const bitCount = view.getUint16(off + 6, true);
				const id = view.getUint16(off + 12, true);
				candidates.push({ width, height, bitCount, id });
			}

			candidates.sort((a, b) => {
				const aPref = a.width === 32 && (a.height === 32 || a.height === 64) ? 1 : 0;
				const bPref = b.width === 32 && (b.height === 32 || b.height === 64) ? 1 : 0;
				if (aPref !== bPref) return bPref - aPref;
				if (a.bitCount !== b.bitCount) return b.bitCount - a.bitCount;
				return b.width * b.height - a.width * a.height;
			});

			for (const cand of candidates) {
				const curRes = this.findResource(RT_CURSOR, cand.id, lang);
				if (!curRes) continue;
				const decoded = decodeCursorPayload(curRes.data);
				if (decoded) return decoded;
			}
		}

		// Direct RT_CURSOR lookup fallback when caller passes a cursor resource ID directly.
		const directRes = this.findResource(RT_CURSOR, nameOrId, lang);
		if (!directRes) return null;
		return decodeCursorPayload(directRes.data);
	}

	loadVersionInfo(nameOrId?: number | string, lang?: number): ParsedVersionInfo | null {
		let res =
			nameOrId !== undefined
				? this.findResource(RT_VERSION, nameOrId, lang)
				: this.findResource(RT_VERSION, 1, lang);
		if (!res && nameOrId === undefined) {
			const firstVersion = this.entries.find((e) => e.type === RT_VERSION);
			if (firstVersion) {
				res = this.findResource(RT_VERSION, firstVersion.name, lang);
			}
		}
		if (!res) return null;
		return parseVersionInfo(res.data);
	}

	loadFontResources(lang?: number): ParsedFontResource[] {
		const fontDirFaces = new Map<number, string>();
		for (const entry of this.entries) {
			if (entry.type !== RT_FONTDIR) continue;
			if (lang !== undefined && lang !== 0 && entry.lang !== lang) continue;
			const dirRes = this.findResource(RT_FONTDIR, entry.name, lang);
			if (!dirRes) continue;
			for (const [ord, face] of parseFontDirFaceNames(dirRes.data)) {
				if (!fontDirFaces.has(ord)) fontDirFaces.set(ord, face);
			}
		}

		const seenIds = new Set<string>();
		const out: ParsedFontResource[] = [];
		for (const entry of this.entries) {
			if (entry.type !== RT_FONT) continue;
			if (lang !== undefined && lang !== 0 && entry.lang !== lang) continue;
			const key = `${typeof entry.name}:${String(entry.name)}`;
			if (seenIds.has(key)) continue;
			seenIds.add(key);

			const res = this.findResource(RT_FONT, entry.name, lang);
			if (!res) continue;
			const parsed = parseFntResource(res.data, entry.name, entry.lang);
			if (!parsed) continue;
			if (!parsed.dfFace && typeof entry.name === 'number') {
				const dirFace = fontDirFaces.get(entry.name);
				if (dirFace) parsed.dfFace = dirFace;
			}
			out.push(parsed);
		}
		return out;
	}
}
