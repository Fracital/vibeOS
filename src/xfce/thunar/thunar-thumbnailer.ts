// In-browser image thumbnail generator and LRU cache for Thunar.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Replaces the missing org.freedesktop.thumbnails.Thumbnailer1 (tumbler) D-Bus
// service by reading image bytes from the guest VFS, downscaling to 128x128
// WebP/PNG blob URLs, and caching results by URI, mtime and byte size.
import type { FileSystem } from '../../vgtk/platform/types';
import type { ThunarFile } from './thunar-file';
import type { ThunarPreferences } from './thunar-preferences';

export const THUMBNAIL_MAX_DIM = 128;
const DEFAULT_MAX_CACHE_ENTRIES = 256;
const DEFAULT_MAX_CONCURRENCY = 4;
// Safety cap when misc-thumbnail-max-file-size is 0 (Unlimited) so huge files
// do not exhaust browser memory while still covering normal wallpapers and photos.
const UNLIMITED_SAFETY_MAX_BYTES = 32 * 1024 * 1024;
const MAX_SVG_BYTES = 2 * 1024 * 1024;
const MAX_RAW_FALLBACK_BYTES = 512 * 1024;

const IMAGE_EXT_MIME: Readonly<Record<string, string>> = {
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.webp': 'image/webp',
	'.gif': 'image/gif',
	'.svg': 'image/svg+xml',
	'.bmp': 'image/bmp',
	'.ico': 'image/x-icon',
};

const SUPPORTED_IMAGE_MIMES = new Set<string>([
	'image/png',
	'image/jpeg',
	'image/webp',
	'image/gif',
	'image/svg+xml',
	'image/bmp',
	'image/x-icon',
	'image/vnd.microsoft.icon',
]);

export type ThumbnailDecoder = (bytes: Uint8Array, mime: string, maxDim: number) => Promise<string | null>;

export interface ThunarThumbnailerOptions {
	maxEntries?: number;
	maxConcurrency?: number;
	maxDim?: number;
	decode?: ThumbnailDecoder;
}

export function imageMimeForFile(file: Pick<ThunarFile, 'getBasename' | 'getContentType'>): string | null {
	const name = file.getBasename();
	const dot = name.lastIndexOf('.');
	if (dot > 0 && dot < name.length - 1) {
		const mime = IMAGE_EXT_MIME[name.slice(dot).toLowerCase()];
		if (mime) return mime;
	}
	const contentType = file.getContentType();
	if (contentType && SUPPORTED_IMAGE_MIMES.has(contentType)) return contentType;
	return null;
}

export function computeThumbnailDimensions(width: number, height: number, maxDim: number): { width: number; height: number } {
	if (width <= 0 || height <= 0) return { width: maxDim, height: maxDim };
	if (width <= maxDim && height <= maxDim) return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
	const scale = maxDim / Math.max(width, height);
	return {
		width: Math.max(1, Math.round(width * scale)),
		height: Math.max(1, Math.round(height * scale)),
	};
}

export async function decodeBrowserThumbnail(bytes: Uint8Array, mime: string, maxDim = THUMBNAIL_MAX_DIM): Promise<string | null> {
	if (bytes.byteLength === 0) return null;
	if (typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return null;

	// Copy out of any SharedArrayBuffer-backed view because Blob rejects shared buffers.
	const copy = new Uint8Array(bytes.byteLength);
	copy.set(bytes);
	const sourceBlob = new Blob([copy], { type: mime });

	// SVGs render as vectors directly in <img>; createImageBitmap does not decode SVG.
	if (mime === 'image/svg+xml') {
		if (bytes.byteLength > MAX_SVG_BYTES) return null;
		return URL.createObjectURL(sourceBlob);
	}

	if (typeof createImageBitmap === 'function') {
		let bitmap: ImageBitmap | null = null;
		try {
			bitmap = await createImageBitmap(sourceBlob);
			const { width, height } = computeThumbnailDimensions(bitmap.width, bitmap.height, maxDim);
			if (typeof OffscreenCanvas !== 'undefined') {
				const canvas = new OffscreenCanvas(width, height);
				const ctx = canvas.getContext('2d');
				if (ctx) {
					ctx.drawImage(bitmap, 0, 0, width, height);
					let outBlob: Blob | null = null;
					try { outBlob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.82 }); } catch {}
					if (!outBlob || outBlob.size === 0) {
						try { outBlob = await canvas.convertToBlob({ type: 'image/png' }); } catch {}
					}
					if (outBlob && outBlob.size > 0) return URL.createObjectURL(outBlob);
				}
			} else if (typeof document !== 'undefined') {
				const canvas = document.createElement('canvas');
				canvas.width = width;
				canvas.height = height;
				const ctx = canvas.getContext('2d');
				if (ctx) {
					ctx.drawImage(bitmap, 0, 0, width, height);
					const outBlob = await new Promise<Blob | null>(resolve => canvas.toBlob(b => resolve(b), 'image/webp', 0.82))
						?? await new Promise<Blob | null>(resolve => canvas.toBlob(b => resolve(b), 'image/png'));
					if (outBlob && outBlob.size > 0) return URL.createObjectURL(outBlob);
				}
			}
		} catch {
			// Fall through to raw blob fallback for small formats like .ico that createImageBitmap may reject.
		} finally {
			bitmap?.close();
		}
	}

	if ((mime === 'image/x-icon' || mime === 'image/vnd.microsoft.icon' || mime === 'image/bmp') && bytes.byteLength <= MAX_RAW_FALLBACK_BYTES) {
		return URL.createObjectURL(sourceBlob);
	}
	return null;
}

function revokeUrl(url: string | null): void {
	if (url && url.startsWith('blob:') && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
		try { URL.revokeObjectURL(url); } catch {}
	}
}

export class ThunarThumbnailer {
	private readonly fs: Pick<FileSystem, 'readFile'>;
	private readonly preferences: Pick<ThunarPreferences, 'getProperty'>;
	private readonly maxEntries: number;
	private readonly maxConcurrency: number;
	private readonly maxDim: number;
	private readonly decode: ThumbnailDecoder;
	private readonly cache = new Map<string, string | null>();
	private readonly inFlight = new Map<string, Promise<string | null>>();
	private readonly waiters: (() => void)[] = [];
	private active = 0;
	private disposed = false;

	constructor(
		fs: Pick<FileSystem, 'readFile'>,
		preferences: Pick<ThunarPreferences, 'getProperty'>,
		options: ThunarThumbnailerOptions = {},
	) {
		this.fs = fs;
		this.preferences = preferences;
		this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_CACHE_ENTRIES);
		this.maxConcurrency = Math.max(1, options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY);
		this.maxDim = Math.max(16, options.maxDim ?? THUMBNAIL_MAX_DIM);
		this.decode = options.decode ?? decodeBrowserThumbnail;
	}

	private cacheKey(file: ThunarFile): string {
		const mtime = file.getInfo()?.mtime ?? file.getDate('modified') ?? 0;
		const size = file.getSize();
		return `${file.uri}\0${mtime}\0${size}`;
	}

	shouldThumbnail(file: ThunarFile): boolean {
		if (this.disposed) return false;
		if (file.isDirectory() || file.path === null) return false;
		if (!file.isRegular() && !file.isSymlink()) return false;
		const mode = this.preferences.getProperty<string>('misc-thumbnail-mode');
		if (mode === 'THUNAR_THUMBNAIL_MODE_NEVER') return false;
		if (mode === 'THUNAR_THUMBNAIL_MODE_ONLY_LOCAL' && !file.isLocal()) return false;
		if (!imageMimeForFile(file)) return false;
		const size = file.getSize();
		if (size < 0) return false;
		const maxPref = this.preferences.getProperty<bigint>('misc-thumbnail-max-file-size');
		if (typeof maxPref === 'bigint' && maxPref > 0n) {
			if (BigInt(size) > maxPref) return false;
		} else if (size > UNLIMITED_SAFETY_MAX_BYTES) {
			return false;
		}
		return true;
	}

	// Returns cached URL string, cached negative result (null), or undefined if not yet cached.
	peek(file: ThunarFile): string | null | undefined {
		if (!this.shouldThumbnail(file)) return null;
		const key = this.cacheKey(file);
		if (!this.cache.has(key)) return undefined;
		const value = this.cache.get(key) ?? null;
		this.cache.delete(key);
		this.cache.set(key, value);
		return value;
	}

	private putCache(key: string, url: string | null): void {
		if (this.disposed) {
			revokeUrl(url);
			return;
		}
		if (this.cache.has(key)) {
			const prev = this.cache.get(key) ?? null;
			if (prev !== url) revokeUrl(prev);
			this.cache.delete(key);
		}
		this.cache.set(key, url);
		while (this.cache.size > this.maxEntries) {
			const oldestKey = this.cache.keys().next().value;
			if (oldestKey === undefined) break;
			const oldestVal = this.cache.get(oldestKey) ?? null;
			this.cache.delete(oldestKey);
			revokeUrl(oldestVal);
		}
	}

	private acquireSlot(): Promise<void> {
		if (this.active < this.maxConcurrency) {
			this.active++;
			return Promise.resolve();
		}
		return new Promise<void>(resolve => this.waiters.push(resolve));
	}

	private releaseSlot(): void {
		const next = this.waiters.shift();
		if (next) next();
		else this.active = Math.max(0, this.active - 1);
	}

	async thumbnail(file: ThunarFile): Promise<string | null> {
		if (!this.shouldThumbnail(file)) return null;
		const mime = imageMimeForFile(file);
		const path = file.path;
		if (!mime || path === null) return null;
		const key = this.cacheKey(file);
		if (this.cache.has(key)) {
			const hit = this.cache.get(key) ?? null;
			this.cache.delete(key);
			this.cache.set(key, hit);
			return hit;
		}
		const pending = this.inFlight.get(key);
		if (pending) return pending;

		const task = (async (): Promise<string | null> => {
			await this.acquireSlot();
			try {
				if (this.disposed) return null;
				const bytes = await this.fs.readFile(path);
				if (this.disposed) return null;
				const url = await this.decode(bytes, mime, this.maxDim);
				this.putCache(key, url);
				return this.disposed ? null : url;
			} catch {
				this.putCache(key, null);
				return null;
			} finally {
				this.releaseSlot();
				this.inFlight.delete(key);
			}
		})();

		this.inFlight.set(key, task);
		return task;
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		for (const url of this.cache.values()) revokeUrl(url);
		this.cache.clear();
		this.inFlight.clear();
		while (this.waiters.length) this.waiters.shift()?.();
	}
}
