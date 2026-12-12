// PE32 .rsrc 3-level Resource Directory Table parser and decoders for
// RT_BITMAP, RT_ICON/RT_GROUP_ICON, RT_MENU, RT_DIALOG, RT_STRING, and RT_ACCELERATOR.

import type { PeImageInfo } from '../types';
import type { GuestMemory } from './memory';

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
	return decoded ? decoded.bitmap : null;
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

			// Skip PNG-compressed Vista+ icons (magic 0x89 'P' 'N' 'G').
			if (
				iconRes.data[0] === 0x89 &&
				iconRes.data[1] === 0x50 &&
				iconRes.data[2] === 0x4e &&
				iconRes.data[3] === 0x47
			) {
				continue;
			}

			const decoded = decodeDibInternal(iconRes.data, true);
			if (!decoded) continue;

			const { width, height, rgba } = decoded.bitmap;
			const andStride = Math.floor((width + 31) / 32) * 4;
			const andBase = decoded.andMaskOffset;

			if (!decoded.hasExplicitAlpha && andBase + andStride * height <= iconRes.data.byteLength) {
				for (let y = 0; y < height; y++) {
					const rowOff = andBase + y * andStride;
					const outY = decoded.topDown ? y : height - 1 - y;
					for (let x = 0; x < width; x++) {
						const maskBit = (iconRes.data[rowOff + (x >>> 3)] >>> (7 - (x & 7))) & 1;
						if (maskBit === 1) {
							rgba[(outY * width + x) * 4 + 3] = 0;
						}
					}
				}
			}

			return decoded.bitmap;
		}

		return null;
	}
}
