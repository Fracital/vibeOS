// Ristretto (Xfce Image Viewer) 1:1 port for vibeOS.
// Implements the GTK3 Arc-Dark UI, image viewport, thumbnail filmstrip,
// slideshow controller, EXIF/dimension header parser, and VFS integration.
import type { DesktopAPI, DesktopWindow } from './types';

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
	void import('./ristretto.css');
}

export const IMAGE_EXTENSIONS = [
	'png',
	'jpg',
	'jpeg',
	'gif',
	'webp',
	'bmp',
	'svg',
	'ico',
	'avif',
] as const;

const MIME_BY_EXT: Record<string, string> = {
	png: 'image/png',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	gif: 'image/gif',
	webp: 'image/webp',
	bmp: 'image/bmp',
	svg: 'image/svg+xml',
	ico: 'image/x-icon',
	avif: 'image/avif',
};

export type RotationDeg = 0 | 90 | 180 | 270;
export type FitMode = 'fit' | 'actual' | 'manual';
export type ThumbPosition = 'left' | 'right' | 'top' | 'bottom';
export type ThumbSize = 'small' | 'normal' | 'large';

export interface RistrettoExifInfo {
	make?: string;
	model?: string;
	orientation?: number;
	dateTime?: string;
	dateTimeOriginal?: string;
	exposureTime?: string;
	fNumber?: string;
	iso?: number;
	focalLength?: string;
	software?: string;
}

export interface ParsedImageMetadata {
	format: string;
	mimeType: string;
	width: number;
	height: number;
	bitDepth?: number;
	exif?: RistrettoExifInfo;
}

export interface RistrettoStat {
	isFile: boolean;
	isDirectory: boolean;
	size: number;
	mtimeMs?: number;
}

export interface RistrettoFsAdapter {
	readdir(path: string): Promise<string[]>;
	stat(path: string): Promise<RistrettoStat>;
	lstat?(path: string): Promise<RistrettoStat>;
	readFile(path: string): Promise<Uint8Array | ArrayBuffer | string>;
	writeFile(path: string, data: Uint8Array | string): Promise<void>;
	unlink?(path: string): Promise<void>;
	mkdir?(path: string): Promise<void>;
}

export interface RistrettoImageEntry {
	path: string;
	name: string;
	mimeType: string;
	size: number;
	mtimeMs: number;
	source: 'vfs' | 'local' | 'url';
	localBlob?: Blob;
	externalUrl?: string;
}

export interface LoadedImageData {
	path: string;
	name: string;
	mimeType: string;
	bytes: Uint8Array;
	size: number;
	mtimeMs: number;
	width: number;
	height: number;
	exif?: RistrettoExifInfo;
}

export interface ZoomPanState {
	scale: number;
	panX: number;
	panY: number;
}

export interface RistrettoPreferences {
	overrideBg: boolean;
	bgColor: string;
	checkerboard: boolean;
	showToolbar: boolean;
	showThumbnailbar: boolean;
	showStatusbar: boolean;
	thumbPosition: ThumbPosition;
	thumbSize: ThumbSize;
	slideshowTimeout: number;
	wrapAround: boolean;
}

export const DEFAULT_PREFERENCES: RistrettoPreferences = {
	overrideBg: false,
	bgColor: '#1c1f26',
	checkerboard: true,
	showToolbar: true,
	showThumbnailbar: true,
	showStatusbar: true,
	thumbPosition: 'left',
	thumbSize: 'normal',
	slideshowTimeout: 5,
	wrapAround: true,
};

const PREFS_STORAGE_KEY = 'vibeos.ristretto.prefs.v1';
export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 20.0;
export const ZOOM_STEP = 1.25;

// Path helpers
export const normalizeVfsPath = (input: string): string => {
	const cleaned = input.replace(/\\/g, '/').trim();
	if (!cleaned || cleaned === '/') return '/';
	const parts = cleaned.split('/');
	const out: string[] = [];
	for (const part of parts) {
		if (!part || part === '.') continue;
		if (part === '..') {
			if (out.length > 0) out.pop();
		} else {
			out.push(part);
		}
	}
	return '/' + out.join('/');
};

export const dirname = (filePath: string): string => {
	const norm = normalizeVfsPath(filePath);
	if (norm === '/') return '/';
	const idx = norm.lastIndexOf('/');
	return idx <= 0 ? '/' : norm.slice(0, idx);
};

export const basename = (filePath: string): string => {
	const norm = normalizeVfsPath(filePath);
	if (norm === '/') return '/';
	const idx = norm.lastIndexOf('/');
	return idx < 0 ? norm : norm.slice(idx + 1);
};

export const joinPath = (dir: string, name: string): string => {
	if (name.startsWith('/')) return normalizeVfsPath(name);
	const base = normalizeVfsPath(dir);
	return base === '/' ? '/' + name : base + '/' + name;
};

export const getFileExtension = (name: string): string => {
	const base = basename(name);
	const dot = base.lastIndexOf('.');
	if (dot <= 0 || dot === base.length - 1) return '';
	return base.slice(dot + 1).toLowerCase();
};

export const isImageFileName = (name: string): boolean => {
	const ext = getFileExtension(name);
	return ext !== '' && Object.hasOwn(MIME_BY_EXT, ext);
};

export const getImageMimeType = (pathOrName: string): string => {
	const ext = getFileExtension(pathOrName);
	return MIME_BY_EXT[ext] ?? 'application/octet-stream';
};

// Natural filename comparison (e.g., img2.png < img10.png)
export const naturalCompare = (a: string, b: string): number => {
	const aTokens = a.match(/(\d+|\D+)/g) ?? [a];
	const bTokens = b.match(/(\d+|\D+)/g) ?? [b];
	const len = Math.min(aTokens.length, bTokens.length);
	for (let i = 0; i < len; i++) {
		const ta = aTokens[i];
		const tb = bTokens[i];
		const aNum = /^\d+$/.test(ta);
		const bNum = /^\d+$/.test(tb);
		if (aNum && bNum) {
			const diff = Number(ta) - Number(tb);
			if (diff !== 0) return diff;
			if (ta.length !== tb.length) return ta.length - tb.length;
		} else {
			const la = ta.toLowerCase();
			const lb = tb.toLowerCase();
			if (la < lb) return -1;
			if (la > lb) return 1;
		}
	}
	if (aTokens.length !== bTokens.length) return aTokens.length - bTokens.length;
	return a < b ? -1 : a > b ? 1 : 0;
};

// Formatting helpers
export const formatFileSize = (bytes: number): string => {
	if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
	if (bytes < 1024) return `${Math.round(bytes)} B`;
	const units = ['KiB', 'MiB', 'GiB', 'TiB'];
	let value = bytes;
	let idx = -1;
	while (value >= 1024 && idx < units.length - 1) {
		value /= 1024;
		idx++;
	}
	return `${value.toFixed(1)} ${units[idx]}`;
};

const gcd = (a: number, b: number): number => {
	let x = Math.abs(Math.round(a));
	let y = Math.abs(Math.round(b));
	while (y !== 0) {
		const t = x % y;
		x = y;
		y = t;
	}
	return x || 1;
};

export const formatAspectRatio = (width: number, height: number): string => {
	if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
		return 'Unknown';
	}
	const divisor = gcd(width, height);
	const rw = Math.round(width / divisor);
	const rh = Math.round(height / divisor);
	const decimal = (width / height).toFixed(2);
	if (rw <= 32 && rh <= 32) return `${rw}:${rh} (${decimal})`;
	return `${decimal}:1`;
};

export const formatDateTime = (ms: number): string => {
	if (!Number.isFinite(ms) || ms <= 0) return 'Unknown';
	try {
		return new Date(ms).toLocaleString();
	} catch {
		return 'Unknown';
	}
};

// Binary image header & EXIF parser
const readUint16 = (view: DataView, offset: number, littleEndian: boolean): number =>
	offset + 2 <= view.byteLength ? view.getUint16(offset, littleEndian) : 0;

const readUint32 = (view: DataView, offset: number, littleEndian: boolean): number =>
	offset + 4 <= view.byteLength ? view.getUint32(offset, littleEndian) : 0;

const readAscii = (bytes: Uint8Array, offset: number, length: number): string => {
	const end = Math.min(bytes.length, offset + length);
	let out = '';
	for (let i = offset; i < end; i++) {
		const c = bytes[i];
		if (c === 0) break;
		out += String.fromCharCode(c);
	}
	return out.trim();
};

const parseExifTiff = (bytes: Uint8Array, tiffStart: number): RistrettoExifInfo | undefined => {
	if (tiffStart + 8 > bytes.length) return undefined;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const byteOrder = readUint16(view, tiffStart, false);
	const le = byteOrder === 0x4949;
	if (!le && byteOrder !== 0x4d4d) return undefined;
	if (readUint16(view, tiffStart + 2, le) !== 0x002a) return undefined;

	const firstIfdOffset = readUint32(view, tiffStart + 4, le);
	const exif: RistrettoExifInfo = {};
	let exifIfdOffset = 0;

	const readStringTag = (type: number, count: number, valueOffsetPos: number): string | undefined => {
		if (type !== 2 || count <= 0) return undefined;
		const strStart = count <= 4 ? valueOffsetPos : tiffStart + readUint32(view, valueOffsetPos, le);
		if (strStart < 0 || strStart >= bytes.length) return undefined;
		const s = readAscii(bytes, strStart, count);
		return s || undefined;
	};

	const readRationalTag = (type: number, valueOffsetPos: number): [number, number] | undefined => {
		if (type !== 5 && type !== 10) return undefined;
		const ratStart = tiffStart + readUint32(view, valueOffsetPos, le);
		if (ratStart + 8 > bytes.length) return undefined;
		const num = type === 10 ? view.getInt32(ratStart, le) : view.getUint32(ratStart, le);
		const den = type === 10 ? view.getInt32(ratStart + 4, le) : view.getUint32(ratStart + 4, le);
		if (den === 0) return undefined;
		return [num, den];
	};

	const readShortTag = (type: number, valueOffsetPos: number): number | undefined => {
		if (type === 3) return readUint16(view, valueOffsetPos, le);
		if (type === 4) return readUint32(view, valueOffsetPos, le);
		return undefined;
	};

	const parseIfd = (ifdPos: number, isExifSub: boolean): void => {
		if (ifdPos < tiffStart || ifdPos + 2 > bytes.length) return;
		const count = readUint16(view, ifdPos, le);
		for (let i = 0; i < count; i++) {
			const entry = ifdPos + 2 + i * 12;
			if (entry + 12 > bytes.length) break;
			const tag = readUint16(view, entry, le);
			const type = readUint16(view, entry + 2, le);
			const cnt = readUint32(view, entry + 4, le);
			const valPos = entry + 8;

			if (!isExifSub) {
				if (tag === 0x010f) exif.make = readStringTag(type, cnt, valPos);
				else if (tag === 0x0110) exif.model = readStringTag(type, cnt, valPos);
				else if (tag === 0x0112) exif.orientation = readShortTag(type, valPos);
				else if (tag === 0x0131) exif.software = readStringTag(type, cnt, valPos);
				else if (tag === 0x0132) exif.dateTime = readStringTag(type, cnt, valPos);
				else if (tag === 0x8769) exifIfdOffset = readUint32(view, valPos, le);
			} else {
				if (tag === 0x9003) exif.dateTimeOriginal = readStringTag(type, cnt, valPos);
				else if (tag === 0x8827) exif.iso = readShortTag(type, valPos);
				else if (tag === 0x829a) {
					const rat = readRationalTag(type, valPos);
					if (rat) {
						const [num, den] = rat;
						exif.exposureTime = num < den && num > 0 ? `1/${Math.round(den / num)} s` : `${(num / den).toFixed(2)} s`;
					}
				} else if (tag === 0x829d) {
					const rat = readRationalTag(type, valPos);
					if (rat) exif.fNumber = `f/${(rat[0] / rat[1]).toFixed(1)}`;
				} else if (tag === 0x920a) {
					const rat = readRationalTag(type, valPos);
					if (rat) exif.focalLength = `${(rat[0] / rat[1]).toFixed(1)} mm`;
				}
			}
		}
	};

	parseIfd(tiffStart + firstIfdOffset, false);
	if (exifIfdOffset > 0) parseIfd(tiffStart + exifIfdOffset, true);

	return Object.keys(exif).length > 0 ? exif : undefined;
};

export const parseImageMetadata = (bytes: Uint8Array, fallbackMime = 'application/octet-stream'): ParsedImageMetadata => {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

	// PNG: 89 50 4E 47 0D 0A 1A 0A + IHDR
	if (
		bytes.length >= 26 &&
		bytes[0] === 0x89 &&
		bytes[1] === 0x50 &&
		bytes[2] === 0x4e &&
		bytes[3] === 0x47
	) {
		return {
			format: 'PNG',
			mimeType: 'image/png',
			width: readUint32(view, 16, false),
			height: readUint32(view, 20, false),
			bitDepth: bytes[24],
		};
	}

	// GIF: GIF87a / GIF89a
	if (
		bytes.length >= 10 &&
		bytes[0] === 0x47 &&
		bytes[1] === 0x49 &&
		bytes[2] === 0x46 &&
		bytes[3] === 0x38
	) {
		return {
			format: 'GIF',
			mimeType: 'image/gif',
			width: readUint16(view, 6, true),
			height: readUint16(view, 8, true),
		};
	}

	// BMP: BM
	if (bytes.length >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
		const width = Math.abs(view.getInt32(18, true));
		const height = Math.abs(view.getInt32(22, true));
		return {
			format: 'BMP',
			mimeType: 'image/bmp',
			width,
			height,
		};
	}

	// WebP: RIFF....WEBP
	if (
		bytes.length >= 30 &&
		readAscii(bytes, 0, 4) === 'RIFF' &&
		readAscii(bytes, 8, 4) === 'WEBP'
	) {
		const chunk = readAscii(bytes, 12, 4);
		let width = 0;
		let height = 0;
		if (chunk === 'VP8X' && bytes.length >= 30) {
			width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
			height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
		} else if (chunk === 'VP8L' && bytes.length >= 25 && bytes[20] === 0x2f) {
			const bits = readUint32(view, 21, true);
			width = (bits & 0x3fff) + 1;
			height = ((bits >> 14) & 0x3fff) + 1;
		} else if (chunk === 'VP8 ' && bytes.length >= 30) {
			width = readUint16(view, 26, true) & 0x3fff;
			height = readUint16(view, 28, true) & 0x3fff;
		}
		return {
			format: 'WebP',
			mimeType: 'image/webp',
			width,
			height,
		};
	}

	// ICO: 00 00 01 00
	if (
		bytes.length >= 22 &&
		bytes[0] === 0 &&
		bytes[1] === 0 &&
		bytes[2] === 1 &&
		bytes[3] === 0
	) {
		const count = readUint16(view, 4, true);
		let bestW = 0;
		let bestH = 0;
		for (let i = 0; i < count; i++) {
			const off = 6 + i * 16;
			if (off + 16 > bytes.length) break;
			const w = bytes[off] === 0 ? 256 : bytes[off];
			const h = bytes[off + 1] === 0 ? 256 : bytes[off + 1];
			if (w * h > bestW * bestH) {
				bestW = w;
				bestH = h;
			}
		}
		return {
			format: 'ICO',
			mimeType: 'image/x-icon',
			width: bestW,
			height: bestH,
		};
	}

	// JPEG: FF D8
	if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
		let offset = 2;
		let width = 0;
		let height = 0;
		let exif: RistrettoExifInfo | undefined;

		while (offset + 4 <= bytes.length) {
			if (bytes[offset] !== 0xff) {
				offset++;
				continue;
			}
			while (offset < bytes.length && bytes[offset] === 0xff) offset++;
			if (offset >= bytes.length) break;
			const marker = bytes[offset++];
			if (marker === 0xd9 || marker === 0xda) break;
			if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
			if (offset + 2 > bytes.length) break;
			const segLen = readUint16(view, offset, false);
			if (segLen < 2 || offset + segLen > bytes.length) break;

			// APP1 Exif
			if (marker === 0xe1 && segLen >= 10 && readAscii(bytes, offset + 2, 4) === 'Exif') {
				exif = parseExifTiff(bytes, offset + 8) ?? exif;
			}

			// SOF0, SOF1, SOF2, SOF3
			if (
				(marker === 0xc0 || marker === 0xc1 || marker === 0xc2 || marker === 0xc3) &&
				segLen >= 7
			) {
				height = readUint16(view, offset + 3, false);
				width = readUint16(view, offset + 5, false);
			}
			offset += segLen;
		}
		return {
			format: 'JPEG',
			mimeType: 'image/jpeg',
			width,
			height,
			exif,
		};
	}

	// AVIF: ISO BMFF ftyp box with avif/avis/mif1 + ispe
	if (bytes.length >= 16 && readAscii(bytes, 4, 4) === 'ftyp') {
		const brand = readAscii(bytes, 8, 4);
		if (brand === 'avif' || brand === 'avis' || brand === 'mif1') {
			let width = 0;
			let height = 0;
			for (let i = 12; i + 16 <= bytes.length; i++) {
				if (
					bytes[i] === 0x69 &&
					bytes[i + 1] === 0x73 &&
					bytes[i + 2] === 0x70 &&
					bytes[i + 3] === 0x65
				) {
					width = readUint32(view, i + 8, false);
					height = readUint32(view, i + 12, false);
					break;
				}
			}
			return {
				format: 'AVIF',
				mimeType: 'image/avif',
				width,
				height,
			};
		}
	}

	// SVG: XML/svg header
	const head = readAscii(bytes, 0, Math.min(bytes.length, 1024));
	if (head.includes('<svg') || fallbackMime === 'image/svg+xml') {
		const wMatch = /\bwidth\s*=\s*["']\s*([0-9.]+)/i.exec(head);
		const hMatch = /\bheight\s*=\s*["']\s*([0-9.]+)/i.exec(head);
		let width = wMatch ? Math.round(parseFloat(wMatch[1])) : 0;
		let height = hMatch ? Math.round(parseFloat(hMatch[1])) : 0;
		if ((!width || !height) && /viewBox/i.test(head)) {
			const vb = /viewBox\s*=\s*["']\s*[-0-9.]+\s+[-0-9.]+\s+([0-9.]+)\s+([0-9.]+)/i.exec(head);
			if (vb) {
				width = width || Math.round(parseFloat(vb[1]));
				height = height || Math.round(parseFloat(vb[2]));
			}
		}
		return {
			format: 'SVG',
			mimeType: 'image/svg+xml',
			width,
			height,
		};
	}

	return {
		format: 'Image',
		mimeType: fallbackMime,
		width: 0,
		height: 0,
	};
};

// Zoom / fit / rotate / flip / pan math
export const getRotatedDimensions = (
	width: number,
	height: number,
	rotation: RotationDeg
): { width: number; height: number } => {
	if (rotation === 90 || rotation === 270) {
		return { width: height, height: width };
	}
	return { width, height };
};

export const clampZoom = (scale: number): number =>
	Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale));

export const computeBestFitScale = (
	imgWidth: number,
	imgHeight: number,
	viewWidth: number,
	viewHeight: number,
	rotation: RotationDeg = 0,
	allowUpscale = false
): number => {
	if (imgWidth <= 0 || imgHeight <= 0 || viewWidth <= 0 || viewHeight <= 0) return 1;
	const rotated = getRotatedDimensions(imgWidth, imgHeight, rotation);
	const raw = Math.min(viewWidth / rotated.width, viewHeight / rotated.height);
	const capped = allowUpscale ? raw : Math.min(1, raw);
	return clampZoom(capped);
};

export const zoomStep = (currentScale: number, direction: 'in' | 'out'): number => {
	const next = direction === 'in' ? currentScale * ZOOM_STEP : currentScale / ZOOM_STEP;
	return clampZoom(next);
};

export const zoomAtPoint = (
	state: ZoomPanState,
	nextScaleRaw: number,
	cursorX: number,
	cursorY: number,
	viewWidth: number,
	viewHeight: number
): ZoomPanState => {
	const nextScale = clampZoom(nextScaleRaw);
	if (state.scale <= 0 || nextScale === state.scale) {
		return { scale: nextScale, panX: state.panX, panY: state.panY };
	}
	const ratio = nextScale / state.scale;
	const dx = cursorX - viewWidth / 2;
	const dy = cursorY - viewHeight / 2;
	return {
		scale: nextScale,
		panX: dx - (dx - state.panX) * ratio,
		panY: dy - (dy - state.panY) * ratio,
	};
};

export const clampPan = (
	panX: number,
	panY: number,
	imgWidth: number,
	imgHeight: number,
	scale: number,
	rotation: RotationDeg,
	viewWidth: number,
	viewHeight: number
): { panX: number; panY: number } => {
	const rotated = getRotatedDimensions(imgWidth, imgHeight, rotation);
	const scaledW = rotated.width * scale;
	const scaledH = rotated.height * scale;
	const maxPanX = Math.max(0, (scaledW - viewWidth) / 2);
	const maxPanY = Math.max(0, (scaledH - viewHeight) / 2);
	return {
		panX: maxPanX === 0 ? 0 : Math.min(maxPanX, Math.max(-maxPanX, panX)),
		panY: maxPanY === 0 ? 0 : Math.min(maxPanY, Math.max(-maxPanY, panY)),
	};
};

export const rotateClockwise = (rotation: RotationDeg): RotationDeg =>
	(((rotation + 90) % 360) as RotationDeg);

export const rotateCounterClockwise = (rotation: RotationDeg): RotationDeg =>
	(((rotation + 270) % 360) as RotationDeg);

export const buildCssTransform = (
	panX: number,
	panY: number,
	scale: number,
	rotation: RotationDeg,
	flipH: boolean,
	flipV: boolean
): string => {
	const sx = flipH ? -1 : 1;
	const sy = flipV ? -1 : 1;
	return `translate(${panX.toFixed(2)}px, ${panY.toFixed(2)}px) scale(${scale.toFixed(4)}) rotate(${rotation}deg) scale(${sx}, ${sy})`;
};

// Navigation & Slideshow state
export const nextIndex = (current: number, count: number, wrapAround: boolean): number => {
	if (count <= 0) return -1;
	if (current < 0) return 0;
	if (current + 1 < count) return current + 1;
	return wrapAround ? 0 : count - 1;
};

export const prevIndex = (current: number, count: number, wrapAround: boolean): number => {
	if (count <= 0) return -1;
	if (current < 0) return count - 1;
	if (current - 1 >= 0) return current - 1;
	return wrapAround ? count - 1 : 0;
};

export interface SlideshowController {
	isPlaying(): boolean;
	getTimeoutSeconds(): number;
	setTimeoutSeconds(seconds: number): void;
	start(): void;
	pause(): void;
	toggle(): boolean;
	dispose(): void;
}

export const createSlideshowController = (
	onAdvance: () => void,
	initialTimeoutSeconds = 5,
	onStateChange?: (playing: boolean) => void
): SlideshowController => {
	let playing = false;
	let timeoutSeconds = Math.max(1, Math.min(60, Math.round(initialTimeoutSeconds)));
	let timer: ReturnType<typeof setInterval> | null = null;

	const clearTimer = (): void => {
		if (timer !== null) {
			clearInterval(timer);
			timer = null;
		}
	};

	const schedule = (): void => {
		clearTimer();
		timer = setInterval(() => {
			if (!playing) return;
			onAdvance();
		}, timeoutSeconds * 1000);
	};

	const start = (): void => {
		if (playing) return;
		playing = true;
		schedule();
		onStateChange?.(true);
	};

	const pause = (): void => {
		if (!playing) return;
		playing = false;
		clearTimer();
		onStateChange?.(false);
	};

	return {
		isPlaying: () => playing,
		getTimeoutSeconds: () => timeoutSeconds,
		setTimeoutSeconds: (seconds: number) => {
			timeoutSeconds = Math.max(1, Math.min(60, Math.round(seconds)));
			if (playing) schedule();
		},
		start,
		pause,
		toggle: () => {
			if (playing) pause();
			else start();
			return playing;
		},
		dispose: () => {
			playing = false;
			clearTimer();
		},
	};
};

// VFS scanning and file loading
const toUint8Array = (raw: Uint8Array | ArrayBuffer | string): Uint8Array => {
	if (raw instanceof Uint8Array) return raw;
	if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
	return new TextEncoder().encode(raw);
};

export const scanImageDirectory = async (
	fs: RistrettoFsAdapter,
	dirPath: string
): Promise<RistrettoImageEntry[]> => {
	const normDir = normalizeVfsPath(dirPath);
	let names: string[];
	try {
		names = await fs.readdir(normDir);
	} catch {
		return [];
	}

	const entries: RistrettoImageEntry[] = [];
	for (const name of names) {
		if (!name || name.startsWith('.') || !isImageFileName(name)) continue;
		const fullPath = joinPath(normDir, name);
		try {
			const st = fs.lstat ? await fs.lstat(fullPath) : await fs.stat(fullPath);
			if (!st.isFile) continue;
			entries.push({
				path: fullPath,
				name,
				mimeType: getImageMimeType(name),
				size: st.size || 0,
				mtimeMs: st.mtimeMs ?? 0,
				source: 'vfs',
			});
		} catch {
			// skip unreadable entries
		}
	}

	entries.sort((a, b) => naturalCompare(a.name, b.name));
	return entries;
};

export const loadImageFile = async (
	fs: RistrettoFsAdapter,
	filePath: string
): Promise<LoadedImageData> => {
	const normPath = normalizeVfsPath(filePath);
	const raw = await fs.readFile(normPath);
	const bytes = toUint8Array(raw);
	let size = bytes.byteLength;
	let mtimeMs = 0;
	try {
		const st = await fs.stat(normPath);
		size = st.size || bytes.byteLength;
		mtimeMs = st.mtimeMs ?? 0;
	} catch {
		// stat may not be available on virtual paths
	}
	const name = basename(normPath);
	const fallbackMime = getImageMimeType(name);
	const meta = parseImageMetadata(bytes, fallbackMime);
	return {
		path: normPath,
		name,
		mimeType: meta.mimeType || fallbackMime,
		bytes,
		size,
		mtimeMs,
		width: meta.width,
		height: meta.height,
		exif: meta.exif,
	};
};

// Preferences persistence
export const loadPreferences = (): RistrettoPreferences => {
	if (typeof localStorage === 'undefined') return { ...DEFAULT_PREFERENCES };
	try {
		const raw = localStorage.getItem(PREFS_STORAGE_KEY);
		if (!raw) return { ...DEFAULT_PREFERENCES };
		const parsed = JSON.parse(raw) as Partial<RistrettoPreferences>;
		return {
			overrideBg: typeof parsed.overrideBg === 'boolean' ? parsed.overrideBg : DEFAULT_PREFERENCES.overrideBg,
			bgColor: typeof parsed.bgColor === 'string' && /^#[0-9a-f]{6}$/i.test(parsed.bgColor) ? parsed.bgColor : DEFAULT_PREFERENCES.bgColor,
			checkerboard: typeof parsed.checkerboard === 'boolean' ? parsed.checkerboard : DEFAULT_PREFERENCES.checkerboard,
			showToolbar: typeof parsed.showToolbar === 'boolean' ? parsed.showToolbar : DEFAULT_PREFERENCES.showToolbar,
			showThumbnailbar: typeof parsed.showThumbnailbar === 'boolean' ? parsed.showThumbnailbar : DEFAULT_PREFERENCES.showThumbnailbar,
			showStatusbar: typeof parsed.showStatusbar === 'boolean' ? parsed.showStatusbar : DEFAULT_PREFERENCES.showStatusbar,
			thumbPosition:
				parsed.thumbPosition === 'left' ||
				parsed.thumbPosition === 'right' ||
				parsed.thumbPosition === 'top' ||
				parsed.thumbPosition === 'bottom'
					? parsed.thumbPosition
					: DEFAULT_PREFERENCES.thumbPosition,
			thumbSize:
				parsed.thumbSize === 'small' ||
				parsed.thumbSize === 'normal' ||
				parsed.thumbSize === 'large'
					? parsed.thumbSize
					: DEFAULT_PREFERENCES.thumbSize,
			slideshowTimeout:
				typeof parsed.slideshowTimeout === 'number' && parsed.slideshowTimeout >= 1 && parsed.slideshowTimeout <= 60
					? Math.round(parsed.slideshowTimeout)
					: DEFAULT_PREFERENCES.slideshowTimeout,
			wrapAround: typeof parsed.wrapAround === 'boolean' ? parsed.wrapAround : DEFAULT_PREFERENCES.wrapAround,
		};
	} catch {
		return { ...DEFAULT_PREFERENCES };
	}
};

export const savePreferences = (prefs: RistrettoPreferences): void => {
	if (typeof localStorage === 'undefined') return;
	try {
		localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
	} catch {
		// ignore storage errors
	}
};

// DOM helpers and symbolic icons
const el = <K extends keyof HTMLElementTagNameMap>(
	tag: K,
	className = '',
	text = ''
): HTMLElementTagNameMap[K] => {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text) node.textContent = text;
	return node;
};

const svgIcon = (paths: string, size = 16): SVGSVGElement => {
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('width', String(size));
	svg.setAttribute('height', String(size));
	svg.setAttribute('viewBox', '0 0 16 16');
	svg.setAttribute('fill', 'currentColor');
	svg.setAttribute('aria-hidden', 'true');
	svg.innerHTML = paths;
	return svg;
};

const ICONS = {
	open: '<path d="M1.5 3A1.5 1.5 0 0 1 3 1.5h3.1l1.4 1.5H13A1.5 1.5 0 0 1 14.5 4.5v1H3.4a1.5 1.5 0 0 0-1.45 1.12L1.5 8.2V3zm1.9 3.7h11.3l-1.5 6.1A1.5 1.5 0 0 1 11.75 14H2.5a1 1 0 0 1-.97-1.24l1.4-5.4a.8.8 0 0 1 .47-.66z"/>',
	save: '<path d="M2.5 2A1.5 1.5 0 0 0 1 3.5v9A1.5 1.5 0 0 0 2.5 14h11a1.5 1.5 0 0 0 1.5-1.5V5.1L11.9 2H2.5zm2 1.5h5v3h-5v-3zm-1 6h9v3h-9v-3z"/>',
	trash: '<path d="M6 1.5h4l.7 1.5H14v1.4H2V3h3.3L6 1.5zM3.2 5.4h9.6l-.7 8.1a1.3 1.3 0 0 1-1.3 1.2H5.2a1.3 1.3 0 0 1-1.3-1.2l-.7-8.1zm3 1.8v5.5h1.2V7.2H6.2zm2.4 0v5.5h1.2V7.2H8.6z"/>',
	prev: '<path d="M10.5 2.5L4.5 8l6 5.5V2.5z"/>',
	next: '<path d="M5.5 2.5L11.5 8l-6 5.5V2.5z"/>',
	play: '<path d="M4 2.5L13 8l-9 5.5V2.5z"/>',
	pause: '<rect x="3.5" y="2.5" width="3.2" height="11" rx="0.6"/><rect x="9.3" y="2.5" width="3.2" height="11" rx="0.6"/>',
	rotateLeft: '<path d="M7.8 2.2A5.8 5.8 0 1 1 2.2 9.4h1.6A4.3 4.3 0 1 0 7.8 3.7V6L4.2 3.1 7.8.2v2z"/>',
	rotateRight: '<path d="M8.2 2.2A5.8 5.8 0 1 0 13.8 9.4h-1.6A4.3 4.3 0 1 1 8.2 3.7V6l3.6-2.9L8.2.2v2z"/>',
	zoomIn: '<path d="M6.8 1.8a5 5 0 1 0 3.04 8.97l3.2 3.2 1.13-1.13-3.2-3.2A5 5 0 0 0 6.8 1.8zm0 1.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7zM6.1 4.6v1.5H4.6v1.4h1.5V9h1.4V7.5H9V6.1H7.5V4.6H6.1z"/>',
	zoomOut: '<path d="M6.8 1.8a5 5 0 1 0 3.04 8.97l3.2 3.2 1.13-1.13-3.2-3.2A5 5 0 0 0 6.8 1.8zm0 1.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7zM4.6 6.1v1.4H9V6.1H4.6z"/>',
	zoom100: '<path d="M2 3h12v10H2V3zm1.4 1.4v7.2h9.2V4.4H3.4zm1.5 1.3h1.4v4.6H5.1V6.8h-.8V5.7h.6zm2.5 1h1.2v1.2H7.4V6.7zm0 2.1h1.2V10H7.4V8.8zm2.3-3.1h1.4v4.6H9.9V6.8h-.8V5.7h.6z"/>',
	zoomFit: '<path d="M2 2h4.2v1.5H3.5v2.7H2V2zm7.8 0H14v4.2h-1.5V3.5H9.8V2zM2 9.8h1.5v2.7h2.7V14H2V9.8zm10.5 0H14V14H9.8v-1.5h2.7V9.8z"/>',
	fullscreen: '<path d="M2 2h4.5v1.6H3.6v2.9H2V2zm7.5 0H14v4.5h-1.6V3.6H9.5V2zM2 9.5h1.6v2.9h2.9V14H2V9.5zm10.4 0H14V14H9.5v-1.6h2.9V9.5z"/>',
	image: '<path d="M2.5 2.5h11a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zm.5 1.5v7.2l2.6-2.8 2 2.1 2.7-3.1L13 10.7V4H3zm2.6 1.2a1.1 1.1 0 1 1 0 2.2 1.1 1.1 0 0 1 0-2.2z"/>',
	folder: '<path d="M1.5 3.2A1.2 1.2 0 0 1 2.7 2h3.5l1.3 1.4h5.8a1.2 1.2 0 0 1 1.2 1.2v7.7a1.2 1.2 0 0 1-1.2 1.2H2.7a1.2 1.2 0 0 1-1.2-1.2V3.2z"/>',
	close: '<path d="M4.2 3.2L8 7l3.8-3.8 1 1L9 8l3.8 3.8-1 1L8 9l-3.8 3.8-1-1L7 8 3.2 4.2l1-1z"/>',
} as const;

// Menubar builder with submenu support (GTK3 Arc-Dark)
interface MenuItemSpec {
	label: string;
	accel?: string;
	kind?: 'check' | 'radio';
	checked?: boolean;
	disabled?: boolean;
	action?: () => void;
	submenu?: MenuRowSpec[];
}

type MenuRowSpec = MenuItemSpec | 'separator';

interface MenuBarSpec {
	label: string;
	rows: () => MenuRowSpec[];
}

const buildMnemonicLabel = (text: string): { node: HTMLElement; mnemonic: string | null } => {
	const span = el('span');
	const idx = text.indexOf('_');
	if (idx < 0 || idx === text.length - 1) {
		span.textContent = text;
		return { node: span, mnemonic: null };
	}
	const key = text[idx + 1];
	const u = el('span', 'vo-rst-mnemonic', key);
	span.append(text.slice(0, idx), u, text.slice(idx + 2));
	return { node: span, mnemonic: key.toLowerCase() };
};

interface MenubarHandle {
	element: HTMLElement;
	close(): void;
	isOpen(): boolean;
	dispose(): void;
}

const createRistrettoMenubar = (menus: MenuBarSpec[]): MenubarHandle => {
	const bar = el('nav', 'vo-rst-menubar');
	bar.setAttribute('role', 'menubar');

	const heads = menus.map((menu) => {
		const btn = el('button', 'vo-rst-menu-head');
		btn.type = 'button';
		btn.setAttribute('role', 'menuitem');
		btn.setAttribute('aria-haspopup', 'menu');
		btn.setAttribute('aria-expanded', 'false');
		const { node, mnemonic } = buildMnemonicLabel(menu.label);
		btn.append(node);
		bar.append(btn);
		return { btn, menu, mnemonic };
	});

	let activeIndex = -1;
	let grab: HTMLElement | null = null;
	let popup: HTMLElement | null = null;
	let subPopup: HTMLElement | null = null;

	const closeSub = (): void => {
		if (subPopup) {
			subPopup.remove();
			subPopup = null;
		}
	};

	const close = (): void => {
		closeSub();
		if (popup) {
			popup.remove();
			popup = null;
		}
		if (grab) {
			grab.remove();
			grab = null;
		}
		if (activeIndex >= 0 && heads[activeIndex]) {
			heads[activeIndex].btn.classList.remove('vo-open');
			heads[activeIndex].btn.setAttribute('aria-expanded', 'false');
		}
		activeIndex = -1;
		bar.classList.remove('vo-mnemonics');
		window.removeEventListener('keydown', onMenuKeydown, true);
		window.removeEventListener('blur', close);
		window.removeEventListener('resize', close);
	};

	const renderPopupRows = (rows: MenuRowSpec[], isSub: boolean): HTMLElement => {
		const menuEl = el('div', 'vo-rst-popup');
		menuEl.setAttribute('role', 'menu');
		const hasIndicator = rows.some((r) => r !== 'separator' && r.kind != null);

		for (const row of rows) {
			if (row === 'separator') {
				menuEl.append(el('div', 'vo-rst-menu-sep'));
				continue;
			}
			const item = el('div', 'vo-rst-menu-item');
			item.setAttribute('role', row.kind === 'check' ? 'menuitemcheckbox' : row.kind === 'radio' ? 'menuitemradio' : 'menuitem');
			if (row.disabled) item.setAttribute('aria-disabled', 'true');
			if (row.kind) item.setAttribute('aria-checked', String(!!row.checked));

			if (hasIndicator) {
				const ind = el('span', 'vo-rst-menu-indicator');
				if (row.kind === 'check' && row.checked) ind.textContent = '\u2713';
				else if (row.kind === 'radio' && row.checked) ind.textContent = '\u25cf';
				item.append(ind);
			}

			const { node: label } = buildMnemonicLabel(row.label);
			label.className = 'vo-rst-menu-label';
			item.append(label);

			if (row.accel) {
				item.append(el('span', 'vo-rst-menu-accel', row.accel));
			}
			if (row.submenu && row.submenu.length > 0) {
				item.append(el('span', 'vo-rst-menu-arrow', '\u25b8'));
			}

			item.addEventListener('pointerenter', () => {
				if (!isSub) {
					closeSub();
					if (row.submenu && !row.disabled) {
						subPopup = renderPopupRows(row.submenu, true);
						document.body.append(subPopup);
						const rect = item.getBoundingClientRect();
						const subRect = subPopup.getBoundingClientRect();
						let left = rect.right - 2;
						if (left + subRect.width > window.innerWidth - 4) {
							left = Math.max(4, rect.left - subRect.width + 2);
						}
						let top = rect.top - 4;
						if (top + subRect.height > window.innerHeight - 4) {
							top = Math.max(4, window.innerHeight - subRect.height - 4);
						}
						subPopup.style.left = `${left}px`;
						subPopup.style.top = `${top}px`;
					}
				}
			});

			item.addEventListener('click', (event) => {
				event.stopPropagation();
				if (row.disabled || row.submenu) return;
				close();
				row.action?.();
			});

			menuEl.append(item);
		}
		return menuEl;
	};

	const openMenu = (index: number): void => {
		if (activeIndex === index) {
			close();
			return;
		}
		close();
		activeIndex = index;
		const head = heads[index];
		head.btn.classList.add('vo-open');
		head.btn.setAttribute('aria-expanded', 'true');

		grab = el('div', 'vo-rst-menu-grab');
		grab.addEventListener('pointerdown', (event) => {
			event.preventDefault();
			close();
		});
		document.body.append(grab);

		popup = renderPopupRows(head.menu.rows(), false);
		document.body.append(popup);

		const rect = head.btn.getBoundingClientRect();
		const popRect = popup.getBoundingClientRect();
		const left = Math.min(rect.left, Math.max(4, window.innerWidth - popRect.width - 4));
		const top = Math.min(rect.bottom, Math.max(4, window.innerHeight - popRect.height - 4));
		popup.style.left = `${left}px`;
		popup.style.top = `${top}px`;

		window.addEventListener('keydown', onMenuKeydown, true);
		window.addEventListener('blur', close);
		window.addEventListener('resize', close);
	};

	const onMenuKeydown = (event: KeyboardEvent): void => {
		if (activeIndex < 0) return;
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			close();
		} else if (event.key === 'ArrowRight') {
			event.preventDefault();
			event.stopPropagation();
			openMenu((activeIndex + 1) % heads.length);
		} else if (event.key === 'ArrowLeft') {
			event.preventDefault();
			event.stopPropagation();
			openMenu((activeIndex - 1 + heads.length) % heads.length);
		}
	};

	heads.forEach((head, idx) => {
		head.btn.addEventListener('pointerdown', (event) => {
			if (event.button !== 0) return;
			event.preventDefault();
			openMenu(idx);
		});
		head.btn.addEventListener('pointerenter', () => {
			if (activeIndex >= 0 && activeIndex !== idx) {
				openMenu(idx);
			}
		});
	});

	return {
		element: bar,
		close,
		isOpen: () => activeIndex >= 0,
		dispose: close,
	};
};

// Kernel VFS adapter helper (lazy import so unit tests run cleanly in Node)
const getVfsAdapter = async (): Promise<{ fs: RistrettoFsAdapter; home: string } | null> => {
	try {
		const mod = await import('./kernel');
		const kernel = await mod.getKernel();
		return {
			fs: kernel.fs as unknown as RistrettoFsAdapter,
			home: mod.KERNEL_HOME || '/home/user',
		};
	} catch {
		return null;
	}
};

// Exported window launcher
export function openRistrettoWindow(desktop: DesktopAPI, initialPath?: string): DesktopWindow {
	return desktop.openWindow({
		title: 'Image Viewer',
		appId: 'ristretto',
		icon: '/tango/apps/24/xviewer.png',
		width: 900,
		height: 620,
		minWidth: 520,
		minHeight: 380,
		resizable: true,
		render: (win: DesktopWindow) => {
			const root = el('div', 'vo-rst-root');
			root.tabIndex = 0;
			win.content.append(root);

			let destroyed = false;
			let prefs = loadPreferences();
			let entries: RistrettoImageEntry[] = [];
			let currentIndex = -1;
			let currentDir = '/home/user/Pictures';
			let currentLoaded: LoadedImageData | null = null;
			let currentObjectUrl: string | null = null;
			let naturalWidth = 0;
			let naturalHeight = 0;

			// Transform state
			let scale = 1;
			let fitMode: FitMode = 'fit';
			let rotation: RotationDeg = 0;
			let flipH = false;
			let flipV = false;
			let panX = 0;
			let panY = 0;
			let isFullscreen = false;

			// Object URL tracking for thumbnails
			const thumbUrls = new Map<string, string>();
			const thumbButtons = new Map<string, HTMLButtonElement>();
			let activeModal: HTMLElement | null = null;
			let toastTimer: ReturnType<typeof setTimeout> | null = null;
			let loadGeneration = 0;

			const revokeThumbUrls = (): void => {
				for (const url of thumbUrls.values()) {
					URL.revokeObjectURL(url);
				}
				thumbUrls.clear();
			};

			const revokeCurrentUrl = (): void => {
				if (currentObjectUrl) {
					URL.revokeObjectURL(currentObjectUrl);
					currentObjectUrl = null;
				}
			};

			const closeModal = (): void => {
				if (activeModal) {
					activeModal.remove();
					activeModal = null;
					root.focus({ preventScroll: true });
				}
			};

			// Status bar elements
			const statusbar = el('footer', 'vo-rst-statusbar');
			const sbName = el('span', 'vo-rst-sb-name', 'No image loaded');
			const sbDims = el('span', 'vo-rst-sb-cell', '');
			const sbZoom = el('span', 'vo-rst-sb-cell', '');
			const sbSize = el('span', 'vo-rst-sb-cell', '');
			const sbIndex = el('span', 'vo-rst-sb-cell', '');
			statusbar.append(sbName, sbDims, sbZoom, sbSize, sbIndex);

			// Viewport elements
			const workspace = el('div', 'vo-rst-workspace');
			const thumbbar = el('aside', 'vo-rst-thumbbar');
			thumbbar.setAttribute('aria-label', 'Image thumbnails');

			const viewport = el('div', 'vo-rst-viewport');
			const stage = el('div', 'vo-rst-stage');
			const imgWrap = el('div', 'vo-rst-img-wrap');
			const imgEl = el('img', 'vo-rst-image');
			imgEl.alt = '';
			imgEl.draggable = false;
			imgWrap.append(imgEl);
			stage.append(imgWrap);

			const emptyState = el('div', 'vo-rst-empty');
			const emptyIcon = svgIcon(ICONS.image, 48);
			emptyIcon.classList.add('vo-rst-empty-icon');
			const emptyTitle = el('div', 'vo-rst-empty-title', 'No image open');
			const emptyHint = el(
				'div',
				'vo-rst-empty-hint',
				'Open an image from the filesystem or drop image files here.'
			);
			const emptyOpenBtn = el('button', 'vo-rst-btn vo-primary', 'Open Image...');
			emptyOpenBtn.type = 'button';
			emptyState.append(emptyIcon, emptyTitle, emptyHint, emptyOpenBtn);

			const dropOverlay = el('div', 'vo-rst-drop-overlay', 'Drop image files to view');
			dropOverlay.hidden = true;

			const fsPill = el('button', 'vo-rst-fs-pill', 'Leave Fullscreen (Esc)');
			fsPill.type = 'button';
			fsPill.hidden = true;

			const toast = el('div', 'vo-rst-toast');
			toast.hidden = true;

			viewport.append(stage, emptyState, dropOverlay, fsPill, toast);
			workspace.append(thumbbar, viewport);

			const showToast = (msg: string): void => {
				toast.textContent = msg;
				toast.hidden = false;
				if (toastTimer !== null) clearTimeout(toastTimer);
				toastTimer = setTimeout(() => {
					toast.hidden = true;
					toastTimer = null;
				}, 2400);
			};

			// Slideshow controller
			const slideshow = createSlideshowController(
				() => {
					if (entries.length <= 1) {
						slideshow.pause();
						return;
					}
					const next = nextIndex(currentIndex, entries.length, prefs.wrapAround);
					if (next === currentIndex && !prefs.wrapAround) {
						slideshow.pause();
						return;
					}
					void selectIndex(next);
				},
				prefs.slideshowTimeout,
				() => {
					updateControls();
				}
			);

			// Toolbar buttons
			const toolbar = el('div', 'vo-rst-toolbar');
			toolbar.setAttribute('role', 'toolbar');
			toolbar.setAttribute('aria-label', 'Image viewer toolbar');

			const makeTbBtn = (
				iconSvg: string,
				title: string,
				onClick: () => void
			): HTMLButtonElement => {
				const btn = el('button', 'vo-rst-tb-btn');
				btn.type = 'button';
				btn.title = title;
				btn.setAttribute('aria-label', title);
				btn.append(svgIcon(iconSvg, 15));
				btn.addEventListener('click', onClick);
				toolbar.append(btn);
				return btn;
			};

			const addTbSep = (): void => {
				toolbar.append(el('span', 'vo-rst-tb-sep'));
			};

			const applyPreferencesToDom = (): void => {
				toolbar.hidden = !prefs.showToolbar;
				thumbbar.hidden = !prefs.showThumbnailbar || entries.length === 0;
				statusbar.hidden = !prefs.showStatusbar;
				workspace.dataset.thumbPos = prefs.thumbPosition;
				thumbbar.dataset.thumbSize = prefs.thumbSize;
				viewport.style.setProperty(
					'--vo-rst-canvas-bg',
					prefs.overrideBg ? prefs.bgColor : '#232730'
				);
				imgWrap.classList.toggle('vo-checkerboard', prefs.checkerboard);
				slideshow.setTimeoutSeconds(prefs.slideshowTimeout);
				if (fitMode === 'fit' && naturalWidth > 0 && naturalHeight > 0) {
					applyFitMode();
				}
			};

			const getViewportSize = (): { width: number; height: number } => {
				const rect = viewport.getBoundingClientRect();
				return {
					width: Math.max(1, rect.width),
					height: Math.max(1, rect.height),
				};
			};

			const applyTransform = (): void => {
				const hasImg = currentIndex >= 0 && naturalWidth > 0 && naturalHeight > 0;
				imgWrap.hidden = !hasImg;
				emptyState.hidden = hasImg;
				if (!hasImg) {
					viewport.classList.remove('vo-pannable', 'vo-panning');
					updateStatusBar();
					return;
				}
				const { width: vw, height: vh } = getViewportSize();
				const clamped = clampPan(panX, panY, naturalWidth, naturalHeight, scale, rotation, vw, vh);
				panX = clamped.panX;
				panY = clamped.panY;
				imgWrap.style.transform = buildCssTransform(panX, panY, scale, rotation, flipH, flipV);
				imgEl.classList.toggle('vo-pixelated', scale >= 4);

				const rotated = getRotatedDimensions(naturalWidth, naturalHeight, rotation);
				const pannable = rotated.width * scale > vw + 1 || rotated.height * scale > vh + 1;
				viewport.classList.toggle('vo-pannable', pannable);
				updateStatusBar();
			};

			const applyFitMode = (): void => {
				fitMode = 'fit';
				const { width: vw, height: vh } = getViewportSize();
				scale = computeBestFitScale(naturalWidth, naturalHeight, vw, vh, rotation, false);
				panX = 0;
				panY = 0;
				applyTransform();
				updateControls();
			};

			const applyNormalSize = (): void => {
				fitMode = 'actual';
				scale = 1;
				panX = 0;
				panY = 0;
				applyTransform();
				updateControls();
			};

			const applyZoom = (direction: 'in' | 'out'): void => {
				if (currentIndex < 0) return;
				fitMode = 'manual';
				scale = zoomStep(scale, direction);
				applyTransform();
				updateControls();
			};

			const doRotate = (dir: 'cw' | 'ccw'): void => {
				if (currentIndex < 0) return;
				rotation = dir === 'cw' ? rotateClockwise(rotation) : rotateCounterClockwise(rotation);
				if (fitMode === 'fit') applyFitMode();
				else applyTransform();
			};

			const doFlip = (axis: 'h' | 'v'): void => {
				if (currentIndex < 0) return;
				if (axis === 'h') flipH = !flipH;
				else flipV = !flipV;
				applyTransform();
			};

			const toggleFullscreen = (force?: boolean): void => {
				const next = force ?? !isFullscreen;
				if (next === isFullscreen) return;
				isFullscreen = next;
				if (win.toggleFullscreen && win.isFullscreen?.() !== isFullscreen) {
					win.toggleFullscreen();
				}
				root.classList.toggle('vo-rst-fullscreen', isFullscreen);
				fsPill.hidden = !isFullscreen;
				requestAnimationFrame(() => {
					if (fitMode === 'fit') applyFitMode();
					else applyTransform();
				});
				updateControls();
			};

			const updateStatusBar = (): void => {
				const entry = currentIndex >= 0 ? entries[currentIndex] : null;
				if (!entry) {
					sbName.textContent = 'No image loaded';
					sbDims.textContent = '';
					sbZoom.textContent = '';
					sbSize.textContent = '';
					sbIndex.textContent = '';
					win.setTitle('Image Viewer');
					return;
				}
				const dimsText =
					naturalWidth > 0 && naturalHeight > 0 ? `${naturalWidth} x ${naturalHeight}` : '...';
				const zoomText = `${Math.round(scale * 100)}%`;
				const sizeText = formatFileSize(currentLoaded?.size ?? entry.size);
				const idxText = `${currentIndex + 1} / ${entries.length}`;
				sbName.textContent = entry.name;
				sbDims.textContent = dimsText;
				sbZoom.textContent = zoomText;
				sbSize.textContent = sizeText;
				sbIndex.textContent = idxText;
				win.setTitle(`${entry.name} - Image Viewer`);
			};

			// Actions
			const goPrev = (): void => {
				if (entries.length <= 1) return;
				const idx = prevIndex(currentIndex, entries.length, prefs.wrapAround);
				if (idx >= 0 && idx !== currentIndex) void selectIndex(idx);
			};

			const goNext = (): void => {
				if (entries.length <= 1) return;
				const idx = nextIndex(currentIndex, entries.length, prefs.wrapAround);
				if (idx >= 0 && idx !== currentIndex) void selectIndex(idx);
			};

			const goFirst = (): void => {
				if (entries.length > 0 && currentIndex !== 0) void selectIndex(0);
			};

			const goLast = (): void => {
				if (entries.length > 0 && currentIndex !== entries.length - 1) {
					void selectIndex(entries.length - 1);
				}
			};

			const closeCurrentImage = (): void => {
				if (currentIndex < 0) {
					win.close();
					return;
				}
				slideshow.pause();
				revokeCurrentUrl();
				revokeThumbUrls();
				entries = [];
				currentIndex = -1;
				currentLoaded = null;
				naturalWidth = 0;
				naturalHeight = 0;
				imgEl.removeAttribute('src');
				renderThumbnails();
				applyPreferencesToDom();
				applyTransform();
				updateControls();
			};

			// Build rendered PNG blob if image was rotated/flipped, else original bytes
			const getCurrentExportBlob = async (): Promise<Blob | null> => {
				const entry = currentIndex >= 0 ? entries[currentIndex] : null;
				if (!entry) return null;
				const transformed = rotation !== 0 || flipH || flipV;
				if (!transformed && currentLoaded) {
					return new Blob([new Uint8Array(currentLoaded.bytes)], { type: currentLoaded.mimeType });
				}
				if (!transformed && entry.localBlob) {
					return entry.localBlob;
				}
				if (naturalWidth <= 0 || naturalHeight <= 0) return null;
				const rotated = getRotatedDimensions(naturalWidth, naturalHeight, rotation);
				const canvas = document.createElement('canvas');
				canvas.width = rotated.width;
				canvas.height = rotated.height;
				const ctx = canvas.getContext('2d');
				if (!ctx) return null;
				ctx.translate(canvas.width / 2, canvas.height / 2);
				ctx.rotate((rotation * Math.PI) / 180);
				ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
				ctx.drawImage(imgEl, -naturalWidth / 2, -naturalHeight / 2);
				return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
			};

			const copyImageToClipboard = async (): Promise<void> => {
				if (currentIndex < 0) return;
				try {
					const blob = await getCurrentExportBlob();
					if (!blob) throw new Error('No image data');
					if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
						const pngBlob =
							blob.type === 'image/png' ? blob : await getRenderedPngBlob(imgEl, naturalWidth, naturalHeight);
						if (pngBlob) {
							await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
							showToast('Copied image to clipboard');
							return;
						}
					}
					showToast('Clipboard image write unavailable in this browser');
				} catch {
					showToast('Failed to copy image to clipboard');
				}
			};

			const getRenderedPngBlob = async (
				image: HTMLImageElement,
				w: number,
				h: number
			): Promise<Blob | null> => {
				if (w <= 0 || h <= 0) return null;
				const canvas = document.createElement('canvas');
				canvas.width = w;
				canvas.height = h;
				const ctx = canvas.getContext('2d');
				if (!ctx) return null;
				ctx.drawImage(image, 0, 0);
				return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
			};

			const copyPathToClipboard = async (): Promise<void> => {
				const entry = currentIndex >= 0 ? entries[currentIndex] : null;
				if (!entry) return;
				try {
					await navigator.clipboard.writeText(entry.path);
					showToast(`Copied path: ${entry.path}`);
				} catch {
					showToast(entry.path);
				}
			};

			const setAsWallpaper = async (): Promise<void> => {
				const entry = currentIndex >= 0 ? entries[currentIndex] : null;
				if (!entry) return;

				// Check if this is a built-in /wallpapers/... path accepted by DesktopAPI.changeWallpaper
				if (/^\/wallpapers\/[^"\\<>]+$/i.test(entry.path) || /^wallpapers\/[\w-]+\.png$/i.test(entry.path)) {
					desktop.changeWallpaper(entry.path);
					showToast('Desktop wallpaper updated');
					return;
				}

				// For arbitrary VFS or host images, apply directly to live xfdesktop #vo-wallpaper
				const blob = await getCurrentExportBlob();
				if (!blob) {
					showToast('Could not read image for wallpaper');
					return;
				}
				const dataUrl = await new Promise<string>((resolve, reject) => {
					const reader = new FileReader();
					reader.onload = () => resolve(String(reader.result || ''));
					reader.onerror = () => reject(reader.error);
					reader.readAsDataURL(blob);
				});
				const wpEl = document.getElementById('vo-wallpaper');
				if (wpEl) {
					wpEl.style.backgroundImage = `url("${dataUrl}")`;
					wpEl.style.backgroundSize = 'cover';
					wpEl.style.backgroundPosition = 'center';
					wpEl.style.backgroundRepeat = 'no-repeat';
				}
				try {
					const xf = await import('./xfconf');
					xf.xfconf.setProperty('xfdesktop', '/backdrop/screen0/monitor0/workspace0/last-image', entry.path);
				} catch {
					// xfconf only persists built-in paths; live wallpaper is still updated
				}
				showToast(`Set "${entry.name}" as desktop wallpaper`);
			};

			const printCurrentImage = (): void => {
				if (currentIndex < 0 || !imgEl.src) return;
				const frame = document.createElement('iframe');
				frame.style.position = 'fixed';
				frame.style.width = '0';
				frame.style.height = '0';
				frame.style.border = '0';
				document.body.append(frame);
				const doc = frame.contentDocument;
				if (!doc) {
					frame.remove();
					return;
				}
				const safeTitle = (entries[currentIndex]?.name ?? 'Image').replace(/[<>&"]/g, '');
				doc.open();
				doc.write(
					`<!doctype html><html><head><title>${safeTitle}</title><style>body{margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh}img{max-width:100%;max-height:100vh;object-fit:contain}</style></head><body><img src="${imgEl.src}"/></body></html>`
				);
				doc.close();
				setTimeout(() => {
					try {
						frame.contentWindow?.focus();
						frame.contentWindow?.print();
					} finally {
						setTimeout(() => frame.remove(), 500);
					}
				}, 150);
			};

			const openWithThunar = async (): Promise<void> => {
				const entry = currentIndex >= 0 ? entries[currentIndex] : null;
				const targetDir = entry && entry.source === 'vfs' ? dirname(entry.path) : currentDir;
				try {
					const mod = await import('./fileManager');
					mod.openFileManager(desktop, targetDir);
				} catch {
					showToast('File Manager unavailable');
				}
			};

			const openWithBrowser = (): void => {
				const entry = currentIndex >= 0 ? entries[currentIndex] : null;
				if (!entry) return;
				if (entry.externalUrl) {
					desktop.openBrowser(entry.externalUrl);
				} else if (currentObjectUrl) {
					desktop.openBrowser(currentObjectUrl);
				} else {
					showToast('Cannot open this image in browser');
				}
			};

			// Dialog builder helper
			const createModal = (title: string, wide = false): {
				backdrop: HTMLElement;
				body: HTMLElement;
				footer: HTMLElement;
			} => {
				closeModal();
				const backdrop = el('div', 'vo-rst-modal-backdrop');
				const dialog = el('div', wide ? 'vo-rst-dialog vo-wide' : 'vo-rst-dialog');
				const header = el('div', 'vo-rst-dialog-header');
				header.append(el('span', '', title));
				const closeBtn = el('button', 'vo-rst-dialog-close');
				closeBtn.type = 'button';
				closeBtn.title = 'Close';
				closeBtn.append(svgIcon(ICONS.close, 14));
				closeBtn.addEventListener('click', closeModal);
				header.append(closeBtn);
				const body = el('div', 'vo-rst-dialog-body');
				const footer = el('div', 'vo-rst-dialog-footer');
				dialog.append(header, body, footer);
				backdrop.append(dialog);
				backdrop.addEventListener('pointerdown', (e) => {
					if (e.target === backdrop) closeModal();
				});
				root.append(backdrop);
				activeModal = backdrop;
				return { backdrop, body, footer };
			};

			// Properties dialog
			const openPropertiesDialog = (): void => {
				const entry = currentIndex >= 0 ? entries[currentIndex] : null;
				if (!entry) return;
				const { body, footer } = createModal(`Properties - ${entry.name}`);
				const grid = el('div', 'vo-rst-prop-grid');
				const addRow = (k: string, v: string): void => {
					grid.append(el('div', 'vo-rst-prop-key', k), el('div', 'vo-rst-prop-val', v));
				};
				const sizeBytes = currentLoaded?.size ?? entry.size;
				addRow('Filename:', entry.name);
				addRow('Location:', entry.path);
				addRow('MIME Type:', currentLoaded?.mimeType ?? entry.mimeType);
				addRow(
					'Dimensions:',
					naturalWidth > 0 && naturalHeight > 0 ? `${naturalWidth} x ${naturalHeight} pixels` : 'Unknown'
				);
				addRow('Aspect Ratio:', formatAspectRatio(naturalWidth, naturalHeight));
				addRow('File Size:', `${formatFileSize(sizeBytes)} (${sizeBytes.toLocaleString('en-US')} bytes)`);
				addRow('Modified:', formatDateTime(currentLoaded?.mtimeMs ?? entry.mtimeMs));
				body.append(grid);

				const exif = currentLoaded?.exif;
				if (exif && Object.keys(exif).length > 0) {
					body.append(el('div', 'vo-rst-section-title', 'EXIF Metadata'));
					const exifGrid = el('div', 'vo-rst-prop-grid');
					const addExif = (k: string, v?: string | number): void => {
						if (v == null || v === '') return;
						exifGrid.append(el('div', 'vo-rst-prop-key', k), el('div', 'vo-rst-prop-val', String(v)));
					};
					addExif('Camera Make:', exif.make);
					addExif('Camera Model:', exif.model);
					addExif('Date Taken:', exif.dateTimeOriginal ?? exif.dateTime);
					addExif('Exposure Time:', exif.exposureTime);
					addExif('Aperture:', exif.fNumber);
					addExif('ISO:', exif.iso);
					addExif('Focal Length:', exif.focalLength);
					addExif('Orientation:', exif.orientation);
					addExif('Software:', exif.software);
					body.append(exifGrid);
				}

				const closeBtn = el('button', 'vo-rst-btn vo-primary', 'Close');
				closeBtn.type = 'button';
				closeBtn.addEventListener('click', closeModal);
				footer.append(closeBtn);
			};

			// Preferences dialog
			const openPreferencesDialog = (): void => {
				const { body, footer } = createModal('Image Viewer Preferences');

				body.append(el('div', 'vo-rst-section-title', 'Display'));

				const bgRow = el('div', 'vo-rst-pref-row');
				const bgLabel = el('label', 'vo-rst-pref-label');
				const bgCheck = document.createElement('input');
				bgCheck.type = 'checkbox';
				bgCheck.checked = prefs.overrideBg;
				bgLabel.append(bgCheck, document.createTextNode('Override background color'));
				const bgColorInput = document.createElement('input');
				bgColorInput.type = 'color';
				bgColorInput.value = prefs.bgColor;
				bgColorInput.disabled = !prefs.overrideBg;
				bgCheck.addEventListener('change', () => {
					prefs.overrideBg = bgCheck.checked;
					bgColorInput.disabled = !prefs.overrideBg;
					savePreferences(prefs);
					applyPreferencesToDom();
				});
				bgColorInput.addEventListener('input', () => {
					prefs.bgColor = bgColorInput.value;
					savePreferences(prefs);
					applyPreferencesToDom();
				});
				bgRow.append(bgLabel, bgColorInput);
				body.append(bgRow);

				const cbRow = el('div', 'vo-rst-pref-row');
				const cbLabel = el('label', 'vo-rst-pref-label');
				const cbCheck = document.createElement('input');
				cbCheck.type = 'checkbox';
				cbCheck.checked = prefs.checkerboard;
				cbCheck.addEventListener('change', () => {
					prefs.checkerboard = cbCheck.checked;
					savePreferences(prefs);
					applyPreferencesToDom();
				});
				cbLabel.append(cbCheck, document.createTextNode('Show checkerboard behind transparent images'));
				cbRow.append(cbLabel);
				body.append(cbRow);

				body.append(el('div', 'vo-rst-section-title', 'Thumbnailbar'));

				const posRow = el('div', 'vo-rst-pref-row');
				posRow.append(el('span', '', 'Position:'));
				const posSelect = el('select', 'vo-rst-select');
				for (const pos of ['left', 'right', 'top', 'bottom'] as const) {
					const opt = document.createElement('option');
					opt.value = pos;
					opt.textContent = pos.charAt(0).toUpperCase() + pos.slice(1);
					opt.selected = prefs.thumbPosition === pos;
					posSelect.append(opt);
				}
				posSelect.addEventListener('change', () => {
					prefs.thumbPosition = posSelect.value as ThumbPosition;
					savePreferences(prefs);
					applyPreferencesToDom();
				});
				posRow.append(posSelect);
				body.append(posRow);

				const sizeRow = el('div', 'vo-rst-pref-row');
				sizeRow.append(el('span', '', 'Thumbnail size:'));
				const sizeSelect = el('select', 'vo-rst-select');
				for (const sz of ['small', 'normal', 'large'] as const) {
					const opt = document.createElement('option');
					opt.value = sz;
					opt.textContent = sz.charAt(0).toUpperCase() + sz.slice(1);
					opt.selected = prefs.thumbSize === sz;
					sizeSelect.append(opt);
				}
				sizeSelect.addEventListener('change', () => {
					prefs.thumbSize = sizeSelect.value as ThumbSize;
					savePreferences(prefs);
					applyPreferencesToDom();
				});
				sizeRow.append(sizeSelect);
				body.append(sizeRow);

				body.append(el('div', 'vo-rst-section-title', 'Slideshow'));

				const timeoutRow = el('div', 'vo-rst-pref-row');
				timeoutRow.append(el('span', '', 'Timeout (seconds):'));
				const timeoutInput = el('input', 'vo-rst-input');
				timeoutInput.type = 'number';
				timeoutInput.min = '1';
				timeoutInput.max = '60';
				timeoutInput.style.width = '76px';
				timeoutInput.value = String(prefs.slideshowTimeout);
				timeoutInput.addEventListener('change', () => {
					const val = Number(timeoutInput.value);
					if (Number.isFinite(val) && val >= 1 && val <= 60) {
						prefs.slideshowTimeout = Math.round(val);
						savePreferences(prefs);
						applyPreferencesToDom();
					}
				});
				timeoutRow.append(timeoutInput);
				body.append(timeoutRow);

				const wrapRow = el('div', 'vo-rst-pref-row');
				const wrapLabel = el('label', 'vo-rst-pref-label');
				const wrapCheck = document.createElement('input');
				wrapCheck.type = 'checkbox';
				wrapCheck.checked = prefs.wrapAround;
				wrapCheck.addEventListener('change', () => {
					prefs.wrapAround = wrapCheck.checked;
					savePreferences(prefs);
				});
				wrapLabel.append(wrapCheck, document.createTextNode('Wrap around images'));
				wrapRow.append(wrapLabel);
				body.append(wrapRow);

				const closeBtn = el('button', 'vo-rst-btn vo-primary', 'Close');
				closeBtn.type = 'button';
				closeBtn.addEventListener('click', closeModal);
				footer.append(closeBtn);
			};

			// Delete confirmation dialog
			const openDeleteDialog = (): void => {
				const entry = currentIndex >= 0 ? entries[currentIndex] : null;
				if (!entry) return;
				const { body, footer } = createModal('Delete Image');
				body.append(
					el(
						'div',
						'',
						entry.source === 'vfs'
							? `Are you sure you want to permanently delete "${entry.name}" from the filesystem?`
							: `Remove "${entry.name}" from the current session?`
					)
				);
				const cancelBtn = el('button', 'vo-rst-btn', 'Cancel');
				cancelBtn.type = 'button';
				cancelBtn.addEventListener('click', closeModal);
				const delBtn = el('button', 'vo-rst-btn vo-danger', 'Delete');
				delBtn.type = 'button';
				delBtn.addEventListener('click', () => {
					closeModal();
					void performDelete(currentIndex);
				});
				footer.append(cancelBtn, delBtn);
			};

			const performDelete = async (idx: number): Promise<void> => {
				const entry = entries[idx];
				if (!entry) return;
				if (entry.source === 'vfs') {
					const vfs = await getVfsAdapter();
					if (vfs?.fs.unlink) {
						try {
							await vfs.fs.unlink(entry.path);
						} catch {
							showToast(`Could not delete ${entry.name}`);
							return;
						}
					}
				}
				const oldUrl = thumbUrls.get(entry.path);
				if (oldUrl) {
					URL.revokeObjectURL(oldUrl);
					thumbUrls.delete(entry.path);
				}
				entries.splice(idx, 1);
				if (entries.length === 0) {
					closeCurrentImage();
					showToast(`Deleted ${entry.name}`);
					return;
				}
				renderThumbnails();
				const nextIdx = Math.min(idx, entries.length - 1);
				await selectIndex(nextIdx);
				showToast(`Deleted ${entry.name}`);
			};

			// VFS File / Folder Chooser dialog
			const openVfsChooser = async (mode: 'open-file' | 'open-folder' | 'save-copy'): Promise<void> => {
				const vfs = await getVfsAdapter();
				const home = vfs?.home ?? '/home/user';
				let browseDir = currentDir || home;
				let selectedPath: string | null = null;

				const title =
					mode === 'open-file'
						? 'Open Image'
						: mode === 'open-folder'
							? 'Open Folder'
							: 'Save a Copy';
				const { body, footer } = createModal(title, true);

				const pathBar = el('div', 'vo-rst-chooser-bar');
				const upBtn = el('button', 'vo-rst-btn', 'Up');
				upBtn.type = 'button';
				const pathInput = el('input', 'vo-rst-input');
				pathInput.value = browseDir;
				pathBar.append(upBtn, pathInput);
				body.append(pathBar);

				const layout = el('div', 'vo-rst-chooser-layout');
				const places = el('div', 'vo-rst-chooser-places');
				const list = el('div', 'vo-rst-chooser-list');
				layout.append(places, list);
				body.append(layout);

				let saveNameInput: HTMLInputElement | null = null;
				if (mode === 'save-copy') {
					const nameBar = el('div', 'vo-rst-chooser-bar');
					nameBar.append(el('span', '', 'Filename:'));
					saveNameInput = el('input', 'vo-rst-input');
					const curName = entries[currentIndex]?.name ?? 'image.png';
					const dot = curName.lastIndexOf('.');
					saveNameInput.value =
						dot > 0 ? `${curName.slice(0, dot)}-copy${curName.slice(dot)}` : `${curName}-copy.png`;
					nameBar.append(saveNameInput);
					body.append(nameBar);
				}

				const placeDefs = [
					{ label: 'Home', path: home },
					{ label: 'Pictures', path: joinPath(home, 'Pictures') },
					{ label: 'Desktop', path: joinPath(home, 'Desktop') },
					{ label: 'Downloads', path: joinPath(home, 'Downloads') },
					{ label: 'Root (/)', path: '/' },
				];

				const renderPlaces = (): void => {
					places.replaceChildren();
					for (const p of placeDefs) {
						const btn = el('button', 'vo-rst-place-btn', p.label);
						btn.type = 'button';
						btn.classList.toggle('vo-active', normalizeVfsPath(browseDir) === normalizeVfsPath(p.path));
						btn.addEventListener('click', () => void loadDir(p.path));
						places.append(btn);
					}
				};

				const primaryBtn = el(
					'button',
					'vo-rst-btn vo-primary',
					mode === 'save-copy' ? 'Save' : 'Open'
				);
				primaryBtn.type = 'button';

				const loadDir = async (dir: string): Promise<void> => {
					browseDir = normalizeVfsPath(dir);
					pathInput.value = browseDir;
					selectedPath = mode === 'open-folder' ? browseDir : null;
					renderPlaces();
					list.replaceChildren();

					if (!vfs) {
						list.append(el('div', 'vo-rst-chooser-row', 'Filesystem is still booting...'));
						return;
					}

					let names: string[];
					try {
						names = await vfs.fs.readdir(browseDir);
					} catch {
						list.append(el('div', 'vo-rst-chooser-row', `Cannot read ${browseDir}`));
						return;
					}

					const dirs: string[] = [];
					const files: Array<{ name: string; size: number }> = [];
					for (const name of names) {
						if (!name || name.startsWith('.')) continue;
						const full = joinPath(browseDir, name);
						try {
							const st = await vfs.fs.stat(full);
							if (st.isDirectory) dirs.push(name);
							else if (st.isFile && (mode !== 'open-file' || isImageFileName(name))) {
								files.push({ name, size: st.size || 0 });
							}
						} catch {
							// skip unreadable
						}
					}

					dirs.sort(naturalCompare);
					files.sort((a, b) => naturalCompare(a.name, b.name));

					for (const d of dirs) {
						const row = el('div', 'vo-rst-chooser-row');
						const full = joinPath(browseDir, d);
						row.append(
							svgIcon(ICONS.folder, 14),
							el('span', 'vo-rst-chooser-row-name', d),
							el('span', 'vo-rst-chooser-row-meta', 'Folder')
						);
						row.addEventListener('click', () => {
							for (const child of list.children) child.classList.remove('vo-selected');
							row.classList.add('vo-selected');
							if (mode === 'open-folder') selectedPath = full;
						});
						row.addEventListener('dblclick', () => void loadDir(full));
						list.append(row);
					}

					if (mode !== 'open-folder') {
						for (const f of files) {
							const row = el('div', 'vo-rst-chooser-row');
							const full = joinPath(browseDir, f.name);
							row.append(
								svgIcon(ICONS.image, 14),
								el('span', 'vo-rst-chooser-row-name', f.name),
								el('span', 'vo-rst-chooser-row-meta', formatFileSize(f.size))
							);
							row.addEventListener('click', () => {
								for (const child of list.children) child.classList.remove('vo-selected');
								row.classList.add('vo-selected');
								selectedPath = full;
								if (saveNameInput) saveNameInput.value = f.name;
							});
							row.addEventListener('dblclick', () => {
								if (mode === 'open-file') {
									closeModal();
									void openVfsPath(full);
								}
							});
							list.append(row);
						}
					}

					if (dirs.length === 0 && (mode === 'open-folder' || files.length === 0)) {
						list.append(
							el(
								'div',
								'vo-rst-chooser-row',
								mode === 'open-file' ? 'No image files in this folder' : 'Folder is empty'
							)
						);
					}
				};

				upBtn.addEventListener('click', () => void loadDir(dirname(browseDir)));
				pathInput.addEventListener('keydown', (e) => {
					if (e.key === 'Enter') void loadDir(pathInput.value);
				});

				// Extra host OS button (open local file or download copy)
				if (mode === 'open-file') {
					const hostBtn = el('button', 'vo-rst-btn', 'From Host Computer...');
					hostBtn.type = 'button';
					hostBtn.style.marginRight = 'auto';
					hostBtn.addEventListener('click', () => {
						const input = document.createElement('input');
						input.type = 'file';
						input.accept = 'image/*';
						input.multiple = true;
						input.addEventListener('change', () => {
							if (input.files && input.files.length > 0) {
								closeModal();
								void openLocalFiles(Array.from(input.files));
							}
						});
						input.click();
					});
					footer.append(hostBtn);
				} else if (mode === 'save-copy') {
					const dlBtn = el('button', 'vo-rst-btn', 'Download to Host...');
					dlBtn.type = 'button';
					dlBtn.style.marginRight = 'auto';
					dlBtn.addEventListener('click', async () => {
						const blob = await getCurrentExportBlob();
						if (!blob) return;
						const url = URL.createObjectURL(blob);
						const a = document.createElement('a');
						a.href = url;
						a.download = saveNameInput?.value.trim() || entries[currentIndex]?.name || 'image.png';
						a.click();
						setTimeout(() => URL.revokeObjectURL(url), 1000);
						closeModal();
						showToast('Downloaded image copy');
					});
					footer.append(dlBtn);
				}

				const cancelBtn = el('button', 'vo-rst-btn', 'Cancel');
				cancelBtn.type = 'button';
				cancelBtn.addEventListener('click', closeModal);

				primaryBtn.addEventListener('click', async () => {
					if (mode === 'open-file') {
						if (!selectedPath) return;
						closeModal();
						await openVfsPath(selectedPath);
					} else if (mode === 'open-folder') {
						const target = selectedPath || browseDir;
						closeModal();
						await openVfsDirectory(target);
					} else {
						const outName = saveNameInput?.value.trim();
						if (!outName || !vfs) return;
						const target = joinPath(browseDir, outName);
						const blob = await getCurrentExportBlob();
						if (!blob) return;
						const buf = new Uint8Array(await blob.arrayBuffer());
						try {
							await vfs.fs.writeFile(target, buf);
							closeModal();
							showToast(`Saved copy to ${target}`);
							if (normalizeVfsPath(dirname(target)) === normalizeVfsPath(currentDir)) {
								const refreshed = await scanImageDirectory(vfs.fs, currentDir);
								const activePath = entries[currentIndex]?.path;
								entries = refreshed;
								currentIndex = Math.max(0, entries.findIndex((e) => e.path === activePath));
								renderThumbnails();
								updateStatusBar();
							}
						} catch {
							showToast(`Failed to save ${target}`);
						}
					}
				});

				footer.append(cancelBtn, primaryBtn);
				await loadDir(browseDir);
			};

			// Help Contents dialog
			const openContentsDialog = (): void => {
				const { body, footer } = createModal('Ristretto Keyboard Shortcuts');
				const grid = el('div', 'vo-rst-prop-grid');
				const shortcuts: Array<[string, string]> = [
					['Ctrl+O', 'Open image'],
					['Ctrl+S', 'Save a copy'],
					['Alt+Enter', 'Image properties'],
					['Left / PageUp', 'Previous image'],
					['Right / PageDown', 'Next image'],
					['Home / End', 'First / Last image'],
					['F5', 'Play / Pause slideshow'],
					['+ / - / Wheel', 'Zoom in / Zoom out'],
					['Ctrl+0 / Double-click', 'Normal size (100%) / Best fit'],
					['Ctrl+=', 'Best fit'],
					['Ctrl+] / Ctrl+[', 'Rotate clockwise / counter-clockwise'],
					['F11 / Esc', 'Toggle / Leave fullscreen'],
					['Ctrl+C', 'Copy image to clipboard'],
					['Delete', 'Delete current image'],
					['Ctrl+W / Ctrl+Q', 'Close image / Quit'],
				];
				for (const [k, v] of shortcuts) {
					grid.append(el('div', 'vo-rst-prop-key', k), el('div', 'vo-rst-prop-val', v));
				}
				body.append(grid);
				const closeBtn = el('button', 'vo-rst-btn vo-primary', 'Close');
				closeBtn.type = 'button';
				closeBtn.addEventListener('click', closeModal);
				footer.append(closeBtn);
			};

			// About dialog
			const openAboutDialog = (): void => {
				const { body, footer } = createModal('About Ristretto');
				const wrap = el('div', 'vo-rst-about');
				const icon = svgIcon(ICONS.image, 44);
				icon.style.color = '#5294e2';
				wrap.append(
					icon,
					el('div', 'vo-rst-about-title', 'Ristretto Image Viewer'),
					el('div', 'vo-rst-about-version', '0.13.2 (vibeOS GTK3 Arc-Dark port)'),
					el(
						'div',
						'vo-rst-about-desc',
						'Ristretto is a fast and lightweight image viewer for the Xfce desktop environment.'
					),
					el(
						'div',
						'vo-rst-about-copy',
						'Copyright (c) 2006-2026 Xfce Development Team. Licensed under GNU GPL v2.'
					)
				);
				body.append(wrap);
				const closeBtn = el('button', 'vo-rst-btn vo-primary', 'Close');
				closeBtn.type = 'button';
				closeBtn.addEventListener('click', closeModal);
				footer.append(closeBtn);
			};

			// Thumbnail rendering
			const loadThumbnail = async (entry: RistrettoImageEntry, btn: HTMLButtonElement): Promise<void> => {
				let url = thumbUrls.get(entry.path);
				if (!url) {
					if (entry.localBlob) {
						url = URL.createObjectURL(entry.localBlob);
						thumbUrls.set(entry.path, url);
					} else if (entry.externalUrl) {
						url = entry.externalUrl;
					} else if (entry.source === 'vfs') {
						const vfs = await getVfsAdapter();
						if (!vfs || destroyed) return;
						try {
							const raw = await vfs.fs.readFile(entry.path);
							const bytes = toUint8Array(raw);
							url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: entry.mimeType }));
							thumbUrls.set(entry.path, url);
						} catch {
							return;
						}
					}
				}
				if (destroyed || !url) return;
				const img = document.createElement('img');
				img.src = url;
				img.alt = entry.name;
				img.loading = 'lazy';
				btn.replaceChildren(img);
			};

			const renderThumbnails = (): void => {
				thumbbar.replaceChildren();
				thumbButtons.clear();
				thumbbar.hidden = !prefs.showThumbnailbar || entries.length === 0;
				entries.forEach((entry, idx) => {
					const btn = el('button', 'vo-rst-thumb');
					btn.type = 'button';
					btn.title = entry.name;
					btn.classList.toggle('vo-active', idx === currentIndex);
					const placeholder = svgIcon(ICONS.image, 22);
					placeholder.classList.add('vo-rst-thumb-placeholder');
					btn.append(placeholder);
					btn.addEventListener('click', () => void selectIndex(idx));
					thumbbar.append(btn);
					thumbButtons.set(entry.path, btn);
					void loadThumbnail(entry, btn);
				});
			};

			const highlightActiveThumbnail = (): void => {
				const activeEntry = currentIndex >= 0 ? entries[currentIndex] : null;
				for (const [path, btn] of thumbButtons.entries()) {
					const active = activeEntry?.path === path;
					btn.classList.toggle('vo-active', active);
					if (active) {
						btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
					}
				}
			};

			// Load and display image at index
			const selectIndex = async (idx: number): Promise<void> => {
				if (idx < 0 || idx >= entries.length) return;
				const gen = ++loadGeneration;
				currentIndex = idx;
				const entry = entries[idx];
				highlightActiveThumbnail();
				updateControls();

				rotation = 0;
				flipH = false;
				flipV = false;
				fitMode = 'fit';
				panX = 0;
				panY = 0;

				let nextUrl = '';
				let loaded: LoadedImageData | null = null;

				try {
					if (entry.source === 'vfs') {
						const vfs = await getVfsAdapter();
						if (!vfs) throw new Error('VFS unavailable');
						loaded = await loadImageFile(vfs.fs, entry.path);
						if (gen !== loadGeneration || destroyed) return;
						nextUrl = URL.createObjectURL(
							new Blob([new Uint8Array(loaded.bytes)], { type: loaded.mimeType })
						);
					} else if (entry.localBlob) {
						const bytes = new Uint8Array(await entry.localBlob.arrayBuffer());
						if (gen !== loadGeneration || destroyed) return;
						const meta = parseImageMetadata(bytes, entry.mimeType);
						loaded = {
							path: entry.path,
							name: entry.name,
							mimeType: meta.mimeType || entry.mimeType,
							bytes,
							size: entry.size,
							mtimeMs: entry.mtimeMs,
							width: meta.width,
							height: meta.height,
							exif: meta.exif,
						};
						nextUrl = URL.createObjectURL(entry.localBlob);
					} else if (entry.externalUrl) {
						nextUrl = entry.externalUrl;
					}
				} catch {
					if (gen === loadGeneration && !destroyed) {
						showToast(`Failed to load ${entry.name}`);
					}
					return;
				}

				if (gen !== loadGeneration || destroyed) {
					if (nextUrl.startsWith('blob:')) URL.revokeObjectURL(nextUrl);
					return;
				}

				revokeCurrentUrl();
				currentLoaded = loaded;
				if (nextUrl.startsWith('blob:')) currentObjectUrl = nextUrl;

				imgEl.onload = () => {
					if (gen !== loadGeneration || destroyed) return;
					naturalWidth = imgEl.naturalWidth || loaded?.width || 0;
					naturalHeight = imgEl.naturalHeight || loaded?.height || 0;
					imgEl.width = naturalWidth;
					imgEl.height = naturalHeight;
					applyFitMode();
					updateStatusBar();
				};
				imgEl.onerror = () => {
					if (gen !== loadGeneration || destroyed) return;
					showToast(`Unsupported or corrupt image: ${entry.name}`);
				};
				imgEl.src = nextUrl;
				updateStatusBar();
			};

			// Open VFS file or directory
			const openVfsDirectory = async (dirPath: string): Promise<void> => {
				const vfs = await getVfsAdapter();
				if (!vfs) return;
				const normDir = normalizeVfsPath(dirPath);
				currentDir = normDir;
				revokeThumbUrls();
				entries = await scanImageDirectory(vfs.fs, normDir);
				renderThumbnails();
				if (entries.length > 0) {
					await selectIndex(0);
				} else {
					currentIndex = -1;
					currentLoaded = null;
					naturalWidth = 0;
					naturalHeight = 0;
					applyTransform();
					updateControls();
					showToast(`No images found in ${normDir}`);
				}
			};

			const openVfsPath = async (targetPath: string): Promise<void> => {
				if (/^(https?:\/\/|blob:|data:)/i.test(targetPath)) {
					revokeThumbUrls();
					const name = basename(targetPath.split('?')[0]) || 'image';
					entries = [
						{
							path: targetPath,
							name,
							mimeType: getImageMimeType(name),
							size: 0,
							mtimeMs: Date.now(),
							source: 'url',
							externalUrl: targetPath,
						},
					];
					renderThumbnails();
					await selectIndex(0);
					return;
				}

				const vfs = await getVfsAdapter();
				if (!vfs) return;
				const norm = normalizeVfsPath(targetPath);
				try {
					const st = await vfs.fs.stat(norm);
					if (st.isDirectory) {
						await openVfsDirectory(norm);
						return;
					}
				} catch {
					showToast(`File not found: ${norm}`);
					return;
				}

				const parent = dirname(norm);
				currentDir = parent;
				revokeThumbUrls();
				let scanned = await scanImageDirectory(vfs.fs, parent);
				let idx = scanned.findIndex((e) => e.path === norm);
				if (idx < 0) {
					// Include explicitly opened file even if hidden or unusual extension
					try {
						const st = await vfs.fs.stat(norm);
						const entry: RistrettoImageEntry = {
							path: norm,
							name: basename(norm),
							mimeType: getImageMimeType(norm),
							size: st.size || 0,
							mtimeMs: st.mtimeMs ?? 0,
							source: 'vfs',
						};
						scanned = [entry, ...scanned];
						idx = 0;
					} catch {
						return;
					}
				}
				entries = scanned;
				renderThumbnails();
				await selectIndex(idx);
			};

			const openLocalFiles = async (files: File[]): Promise<void> => {
				const imageFiles = files.filter(
					(f) => f.type.startsWith('image/') || isImageFileName(f.name)
				);
				if (imageFiles.length === 0) {
					showToast('No supported image files found');
					return;
				}
				imageFiles.sort((a, b) => naturalCompare(a.name, b.name));
				revokeThumbUrls();
				entries = imageFiles.map((file) => ({
					path: `/local/${file.name}`,
					name: file.name,
					mimeType: file.type || getImageMimeType(file.name),
					size: file.size,
					mtimeMs: file.lastModified,
					source: 'local',
					localBlob: file,
				}));
				renderThumbnails();
				await selectIndex(0);
			};

			// Toolbar assembly (exact Ristretto button groups)
			makeTbBtn(ICONS.open, 'Open (Ctrl+O)', () => void openVfsChooser('open-file'));
			addTbSep();
			const tbSave = makeTbBtn(ICONS.save, 'Save a Copy (Ctrl+S)', () => void openVfsChooser('save-copy'));
			const tbDelete = makeTbBtn(ICONS.trash, 'Delete (Delete)', openDeleteDialog);
			addTbSep();
			const tbPrev = makeTbBtn(ICONS.prev, 'Previous Image (Left)', goPrev);
			const tbNext = makeTbBtn(ICONS.next, 'Next Image (Right)', goNext);
			const tbPlay = makeTbBtn(ICONS.play, 'Play Slideshow (F5)', () => {
				if (entries.length > 1) slideshow.toggle();
			});
			addTbSep();
			const tbRotL = makeTbBtn(ICONS.rotateLeft, 'Rotate Counter-Clockwise (Ctrl+[)', () => doRotate('ccw'));
			const tbRotR = makeTbBtn(ICONS.rotateRight, 'Rotate Clockwise (Ctrl+])', () => doRotate('cw'));
			addTbSep();
			const tbZoomIn = makeTbBtn(ICONS.zoomIn, 'Zoom In (+)', () => applyZoom('in'));
			const tbZoomOut = makeTbBtn(ICONS.zoomOut, 'Zoom Out (-)', () => applyZoom('out'));
			const tbZoom100 = makeTbBtn(ICONS.zoom100, 'Normal Size 1:1 (Ctrl+0)', applyNormalSize);
			const tbZoomFit = makeTbBtn(ICONS.zoomFit, 'Best Fit (Ctrl+=)', applyFitMode);
			addTbSep();
			const tbFullscreen = makeTbBtn(ICONS.fullscreen, 'Fullscreen (F11)', () => toggleFullscreen());

			const updateControls = (): void => {
				const hasImg = currentIndex >= 0;
				const hasMultiple = entries.length > 1;
				tbSave.disabled = !hasImg;
				tbDelete.disabled = !hasImg;
				tbPrev.disabled = !hasMultiple;
				tbNext.disabled = !hasMultiple;
				tbPlay.disabled = !hasMultiple;
				tbRotL.disabled = !hasImg;
				tbRotR.disabled = !hasImg;
				tbZoomIn.disabled = !hasImg;
				tbZoomOut.disabled = !hasImg;
				tbZoom100.disabled = !hasImg;
				tbZoomFit.disabled = !hasImg;

				tbZoom100.classList.toggle('vo-active', hasImg && fitMode === 'actual');
				tbZoomFit.classList.toggle('vo-active', hasImg && fitMode === 'fit');
				tbFullscreen.classList.toggle('vo-active', isFullscreen);

				const playing = slideshow.isPlaying();
				tbPlay.classList.toggle('vo-active', playing);
				tbPlay.title = playing ? 'Pause Slideshow (F5)' : 'Play Slideshow (F5)';
				tbPlay.replaceChildren(svgIcon(playing ? ICONS.pause : ICONS.play, 15));
			};

			// Menubar assembly (File, Edit, View, Go, Help)
			const menubar = createRistrettoMenubar([
				{
					label: '_File',
					rows: () => {
						const hasImg = currentIndex >= 0;
						return [
							{ label: '_Open...', accel: 'Ctrl+O', action: () => void openVfsChooser('open-file') },
							{ label: 'Open _Folder...', action: () => void openVfsChooser('open-folder') },
							{ label: '_Save a Copy...', accel: 'Ctrl+S', disabled: !hasImg, action: () => void openVfsChooser('save-copy') },
							'separator',
							{ label: '_Properties...', accel: 'Alt+Return', disabled: !hasImg, action: openPropertiesDialog },
							{ label: 'P_rint...', accel: 'Ctrl+P', disabled: !hasImg, action: printCurrentImage },
							'separator',
							{ label: '_Close', accel: 'Ctrl+W', action: closeCurrentImage },
							{ label: '_Quit', accel: 'Ctrl+Q', action: () => win.close() },
						];
					},
				},
				{
					label: '_Edit',
					rows: () => {
						const hasImg = currentIndex >= 0;
						return [
							{
								label: 'Open _with',
								disabled: !hasImg,
								submenu: [
									{ label: 'File Manager (Thunar)', action: () => void openWithThunar() },
									{ label: 'Web Browser', action: openWithBrowser },
								],
							},
							'separator',
							{ label: '_Copy Image', accel: 'Ctrl+C', disabled: !hasImg, action: () => void copyImageToClipboard() },
							{ label: 'Copy _Path', disabled: !hasImg, action: () => void copyPathToClipboard() },
							{ label: '_Delete', accel: 'Delete', disabled: !hasImg, action: openDeleteDialog },
							'separator',
							{ label: 'Set as _Wallpaper', disabled: !hasImg, action: () => void setAsWallpaper() },
							'separator',
							{ label: '_Preferences...', action: openPreferencesDialog },
						];
					},
				},
				{
					label: '_View',
					rows: () => {
						const hasImg = currentIndex >= 0;
						const setPos = (pos: ThumbPosition): void => {
							prefs.thumbPosition = pos;
							savePreferences(prefs);
							applyPreferencesToDom();
						};
						return [
							{
								label: 'Show _Toolbar',
								kind: 'check',
								checked: prefs.showToolbar,
								action: () => {
									prefs.showToolbar = !prefs.showToolbar;
									savePreferences(prefs);
									applyPreferencesToDom();
								},
							},
							{
								label: 'Show T_humbnailbar',
								kind: 'check',
								checked: prefs.showThumbnailbar,
								action: () => {
									prefs.showThumbnailbar = !prefs.showThumbnailbar;
									savePreferences(prefs);
									applyPreferencesToDom();
								},
							},
							{
								label: 'Show _Statusbar',
								kind: 'check',
								checked: prefs.showStatusbar,
								action: () => {
									prefs.showStatusbar = !prefs.showStatusbar;
									savePreferences(prefs);
									applyPreferencesToDom();
								},
							},
							{
								label: 'Thumbnailbar _Position',
								submenu: [
									{ label: '_Left', kind: 'radio', checked: prefs.thumbPosition === 'left', action: () => setPos('left') },
									{ label: '_Right', kind: 'radio', checked: prefs.thumbPosition === 'right', action: () => setPos('right') },
									{ label: '_Top', kind: 'radio', checked: prefs.thumbPosition === 'top', action: () => setPos('top') },
									{ label: '_Bottom', kind: 'radio', checked: prefs.thumbPosition === 'bottom', action: () => setPos('bottom') },
								],
							},
							'separator',
							{ label: 'Zoom _In', accel: '+', disabled: !hasImg, action: () => applyZoom('in') },
							{ label: 'Zoom _Out', accel: '-', disabled: !hasImg, action: () => applyZoom('out') },
							{ label: '_Normal Size', accel: 'Ctrl+0', disabled: !hasImg, action: applyNormalSize },
							{ label: '_Best Fit', accel: 'Ctrl+=', disabled: !hasImg, action: applyFitMode },
							'separator',
							{ label: 'Rotate _Clockwise', accel: 'Ctrl+]', disabled: !hasImg, action: () => doRotate('cw') },
							{ label: 'Rotate Counter-Clock_wise', accel: 'Ctrl+[', disabled: !hasImg, action: () => doRotate('ccw') },
							{ label: 'Flip _Horizontally', disabled: !hasImg, action: () => doFlip('h') },
							{ label: 'Flip _Vertically', disabled: !hasImg, action: () => doFlip('v') },
							'separator',
							{
								label: isFullscreen ? '_Leave Fullscreen' : '_Fullscreen',
								accel: isFullscreen ? 'Esc' : 'F11',
								action: () => toggleFullscreen(),
							},
						];
					},
				},
				{
					label: '_Go',
					rows: () => {
						const hasMultiple = entries.length > 1;
						return [
							{ label: '_Back', accel: 'Left', disabled: !hasMultiple, action: goPrev },
							{ label: '_Forward', accel: 'Right', disabled: !hasMultiple, action: goNext },
							{ label: '_First', accel: 'Home', disabled: !hasMultiple, action: goFirst },
							{ label: '_Last', accel: 'End', disabled: !hasMultiple, action: goLast },
							'separator',
							{
								label: slideshow.isPlaying() ? '_Pause Slideshow' : '_Play Slideshow',
								accel: 'F5',
								disabled: !hasMultiple,
								action: () => slideshow.toggle(),
							},
						];
					},
				},
				{
					label: '_Help',
					rows: () => [
						{ label: '_Contents', accel: 'F1', action: openContentsDialog },
						{ label: '_About', action: openAboutDialog },
					],
				},
			]);

			root.append(menubar.element, toolbar, workspace, statusbar);

			// Empty state button and fullscreen exit pill
			emptyOpenBtn.addEventListener('click', () => void openVfsChooser('open-file'));
			fsPill.addEventListener('click', () => toggleFullscreen(false));

			// Mouse-wheel zoom centered on cursor
			viewport.addEventListener(
				'wheel',
				(event) => {
					if (currentIndex < 0) return;
					event.preventDefault();
					const rect = viewport.getBoundingClientRect();
					const cursorX = event.clientX - rect.left;
					const cursorY = event.clientY - rect.top;
					const direction = event.deltaY < 0 ? 'in' : 'out';
					const nextScale = zoomStep(scale, direction);
					fitMode = 'manual';
					const updated = zoomAtPoint(
						{ scale, panX, panY },
						nextScale,
						cursorX,
						cursorY,
						rect.width,
						rect.height
					);
					scale = updated.scale;
					panX = updated.panX;
					panY = updated.panY;
					applyTransform();
					updateControls();
				},
				{ passive: false }
			);

			// Click-and-drag panning
			let dragging = false;
			let dragStartX = 0;
			let dragStartY = 0;
			let dragOriginPanX = 0;
			let dragOriginPanY = 0;

			viewport.addEventListener('pointerdown', (event) => {
				root.focus({ preventScroll: true });
				if (event.button !== 0 || currentIndex < 0) return;
				if (!viewport.classList.contains('vo-pannable')) return;
				dragging = true;
				dragStartX = event.clientX;
				dragStartY = event.clientY;
				dragOriginPanX = panX;
				dragOriginPanY = panY;
				viewport.classList.add('vo-panning');
				viewport.setPointerCapture(event.pointerId);
			});

			viewport.addEventListener('pointermove', (event) => {
				if (!dragging) return;
				panX = dragOriginPanX + (event.clientX - dragStartX);
				panY = dragOriginPanY + (event.clientY - dragStartY);
				applyTransform();
			});

			const stopDragging = (event: PointerEvent): void => {
				if (!dragging) return;
				dragging = false;
				viewport.classList.remove('vo-panning');
				try {
					viewport.releasePointerCapture(event.pointerId);
				} catch {
					// pointer capture already released
				}
			};
			viewport.addEventListener('pointerup', stopDragging);
			viewport.addEventListener('pointercancel', stopDragging);

			// Double-click toggles Best Fit / 1:1
			viewport.addEventListener('dblclick', () => {
				if (currentIndex < 0) return;
				if (fitMode === 'fit') applyNormalSize();
				else applyFitMode();
			});

			// Drag-and-drop image files from host OS
			let dragDepth = 0;
			viewport.addEventListener('dragenter', (event) => {
				if (!event.dataTransfer?.types.includes('Files')) return;
				event.preventDefault();
				dragDepth++;
				dropOverlay.hidden = false;
			});
			viewport.addEventListener('dragover', (event) => {
				if (!event.dataTransfer?.types.includes('Files')) return;
				event.preventDefault();
				if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
			});
			viewport.addEventListener('dragleave', () => {
				dragDepth = Math.max(0, dragDepth - 1);
				if (dragDepth === 0) dropOverlay.hidden = true;
			});
			viewport.addEventListener('drop', (event) => {
				event.preventDefault();
				dragDepth = 0;
				dropOverlay.hidden = true;
				const files = event.dataTransfer?.files;
				if (files && files.length > 0) {
					void openLocalFiles(Array.from(files));
				}
			});

			// Keyboard accelerators
			const onKeydown = (event: KeyboardEvent): void => {
				if (activeModal) {
					if (event.key === 'Escape') {
						event.preventDefault();
						closeModal();
					}
					return;
				}
				if (menubar.isOpen()) return;
				const target = event.target as HTMLElement | null;
				if (
					target &&
					(target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
				) {
					return;
				}

				const ctrl = event.ctrlKey || event.metaKey;
				const key = event.key;

				if (ctrl && key.toLowerCase() === 'o') {
					event.preventDefault();
					void openVfsChooser('open-file');
				} else if (ctrl && key.toLowerCase() === 's') {
					event.preventDefault();
					if (currentIndex >= 0) void openVfsChooser('save-copy');
				} else if (ctrl && key.toLowerCase() === 'p') {
					event.preventDefault();
					printCurrentImage();
				} else if (ctrl && key.toLowerCase() === 'c') {
					event.preventDefault();
					void copyImageToClipboard();
				} else if (ctrl && key.toLowerCase() === 'w') {
					event.preventDefault();
					closeCurrentImage();
				} else if (ctrl && key.toLowerCase() === 'q') {
					event.preventDefault();
					win.close();
				} else if (event.altKey && key === 'Enter') {
					event.preventDefault();
					openPropertiesDialog();
				} else if (ctrl && key === '0') {
					event.preventDefault();
					if (currentIndex >= 0) applyNormalSize();
				} else if (ctrl && (key === '=' || key === '+')) {
					event.preventDefault();
					if (currentIndex >= 0) applyFitMode();
				} else if (ctrl && key === ']') {
					event.preventDefault();
					doRotate('cw');
				} else if (ctrl && key === '[') {
					event.preventDefault();
					doRotate('ccw');
				} else if (!ctrl && (key === '+' || key === '=')) {
					event.preventDefault();
					applyZoom('in');
				} else if (!ctrl && (key === '-' || key === '_')) {
					event.preventDefault();
					applyZoom('out');
				} else if (key === 'ArrowLeft' || key === 'PageUp') {
					event.preventDefault();
					goPrev();
				} else if (key === 'ArrowRight' || key === 'PageDown' || key === ' ') {
					event.preventDefault();
					goNext();
				} else if (key === 'Home') {
					event.preventDefault();
					goFirst();
				} else if (key === 'End') {
					event.preventDefault();
					goLast();
				} else if (key === 'F5') {
					event.preventDefault();
					if (entries.length > 1) slideshow.toggle();
				} else if (key === 'F11') {
					event.preventDefault();
					toggleFullscreen();
				} else if (key === 'Escape' && isFullscreen) {
					event.preventDefault();
					toggleFullscreen(false);
				} else if (key === 'Delete' && currentIndex >= 0) {
					event.preventDefault();
					openDeleteDialog();
				} else if (key === 'F1') {
					event.preventDefault();
					openContentsDialog();
				}
			};
			root.addEventListener('keydown', onKeydown);

			// Keep fit zoom accurate on window resize
			const resizeObserver = new ResizeObserver(() => {
				if (destroyed || currentIndex < 0) return;
				if (fitMode === 'fit') applyFitMode();
				else applyTransform();
			});
			resizeObserver.observe(viewport);

			// Initial state
			applyPreferencesToDom();
			applyTransform();
			updateControls();
			if (initialPath) {
				void openVfsPath(initialPath);
			}

			return () => {
				destroyed = true;
				slideshow.dispose();
				menubar.dispose();
				resizeObserver.disconnect();
				root.removeEventListener('keydown', onKeydown);
				if (toastTimer !== null) clearTimeout(toastTimer);
				closeModal();
				revokeCurrentUrl();
				revokeThumbUrls();
			};
		},
	});
}
