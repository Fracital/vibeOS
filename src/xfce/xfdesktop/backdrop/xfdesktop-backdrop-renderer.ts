// xfdesktop src/xfdesktop-backdrop-renderer.c, 37729c473382ac6bd406b5e0742d7558060e7d43.
// Copyright (c) 2004,2024 Brian Tarricone, <brian@tarricone.org>
// Copyright (C) 2002-2003 Jasper Huijsmans (huysmans@users.sourceforge.net)
// Copyright (C) 2003 Benedikt Meurer <benedikt.meurer@unix-ag.uni-siegen.de>
// SPDX-License-Identifier: GPL-2.0-or-later
// Worker-side renderer: canvas, loader callbacks and every image style, with
// GdkPixbuf 2.44 (the wasm build's) loader, composite and copy semantics
// below. The wasm build links only the png and gif pixbuf loaders.
// Named differences: GIF, 16-bit, grayscale and truncated PNG decode to no
// pixbuf (canvas only), since the shared decoder admits 8-bit RGB, RGBA and
// indexed PNG. The rasterizeOpaqueBackdrop path for the view stays as is.
import { ColorStyle, DEFAULT_BACKDROP, GError, G_IO_ERROR, G_IO_ERROR_CANCELLED, G_IO_ERROR_FAILED, ImageStyle, gReturnIfFailWarning, type Rgba } from './types.ts';
import { XfdesktopBackdropMedia, type CairoImageSurface } from './xfdesktop-backdrop-media.ts';
import { compositePixbufNoScale, copyPixbufArea, pixbufToCairoPremul, scalePixbuf } from '../../../vgtk/theme/pixops.ts';
import { decodePixbufPng, type Pixbuf } from '../../../vgtk/theme/pixbufPaint.ts';
import { GObject } from '../../../vgtk/object.ts';
import type { FileSystem } from '../../../vgtk/platform/index.ts';

const XFCE_BACKDROP_BUFFER_SIZE = 32768;

export type RenderCompleteCallback<T = unknown> = (
	bmedia: XfdesktopBackdropMedia | null,
	width: number,
	height: number,
	error: GError | null,
	userData: T,
) => void;

/** The GIO the renderer reads image files through (g_file_read_async). */
export interface BackdropRendererIo {
	fs: Pick<FileSystem, 'readFile'>;
}

interface ImageData {
	cancellable: AbortSignal;
	canvas: Pixbuf;
	imageStyle: ImageStyle;
	imageFile: string | null;
	width: number;
	height: number;
	loader: GdkPixbufLoader;
	loaderSignals: number[];
	imageBuffer: Uint8Array | null;
	callback: RenderCompleteCallback<any>;
	callbackUserData: unknown;
}

// gdk-pixbuf-loader.c SNIFF_BUFFER_SIZE
const SNIFF_BUFFER_SIZE = 4096;

// Small LRU cache of decoded PNG pixbufs keyed by byte length + FNV-1a hash so
// viewport resizes skip re-inflating and unfiltering the same wallpaper PNG.
const PNG_DECODE_CACHE_MAX = 4;
const pngDecodeCache = new Map<string, Pixbuf>();

function pngCacheKey(bytes: Uint8Array): string {
	let h1 = 0x811c9dc5;
	let h2 = 0x01000193;
	const len = bytes.length;
	for (let i = 0; i < len; i++) {
		h1 ^= bytes[i];
		h1 = Math.imul(h1, 0x01000193);
	}
	// Mix length and sample head/tail bytes to avoid collisions.
	h2 ^= len;
	h2 = Math.imul(h2, 0x01000193);
	if (len > 0) {
		h2 ^= bytes[0] ^ (bytes[len - 1] << 8) ^ (bytes[len >> 1] << 16);
		h2 = Math.imul(h2, 0x01000193);
	}
	return len + ':' + (h1 >>> 0).toString(16) + ':' + (h2 >>> 0).toString(16);
}

const MODULE_MIME: Record<'jpeg' | 'webp' | 'gif', string> = {
	jpeg: 'image/jpeg',
	webp: 'image/webp',
	gif: 'image/gif',
};

async function decodeBrowserImage(bytes: Uint8Array, mime: string): Promise<Pixbuf> {
	if (typeof createImageBitmap !== 'function' || typeof Blob !== 'function') {
		throw new Error(`${mime} decoding requires browser createImageBitmap support`);
	}
	const copy = new Uint8Array(bytes.byteLength);
	copy.set(bytes);
	const bitmap = await createImageBitmap(new Blob([copy], { type: mime }));
	try {
		const width = bitmap.width;
		const height = bitmap.height;
		if (width <= 0 || height <= 0 || width * height > 64 * 1024 * 1024) {
			throw new Error(`Invalid decoded image dimensions: ${width}x${height}`);
		}
		let ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null = null;
		if (typeof OffscreenCanvas === 'function') {
			const canvas = new OffscreenCanvas(width, height);
			ctx = canvas.getContext('2d');
		} else if (typeof document !== 'undefined') {
			const canvas = document.createElement('canvas');
			canvas.width = width;
			canvas.height = height;
			ctx = canvas.getContext('2d');
		}
		if (!ctx) throw new Error('2D canvas context unavailable for image decoding');
		ctx.drawImage(bitmap, 0, 0);
		const imageData = ctx.getImageData(0, 0, width, height);
		const data = new Uint8Array(imageData.data.buffer, imageData.data.byteOffset, imageData.data.byteLength).slice();
		return { width, height, hasAlpha: mime !== 'image/jpeg', data };
	} finally {
		bitmap.close();
	}
}

/**
 * GdkPixbufLoader with PNG, JPEG, WebP and GIF modules: header sniffing,
 * size-prepared and set_size, the needs_scale BILINEAR rescale of
 * gdk-pixbuf-scaled-anim.c, and "closed" on close or failed write. Decoding
 * happens at close, which is unobservable to the renderer's callbacks.
 */
export class GdkPixbufLoader extends GObject {
	private headerBuf = new Uint8Array(SNIFF_BUFFER_SIZE);
	private headerBufOffset = 0;
	private chunks: Uint8Array[] = [];
	private imageModule: 'png' | 'jpeg' | 'webp' | 'gif' | null = null;
	private width = -1;
	private height = -1;
	private sizeFixed = false;
	private closed = false;
	private closing?: Promise<boolean>;
	private pixbuf: Pixbuf | null = null;
	error: GError | null = null;

	// gdk_pixbuf_loader_load_module: _gdk_pixbuf_get_module sniffs the header
	private loadModule(): boolean {
		const h = this.headerBuf.subarray(0, this.headerBufOffset);
		if (h.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((b, i) => h[i] === b)) this.imageModule = 'png';
		else if (h.length >= 3 && h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff) this.imageModule = 'jpeg';
		else if (h.length >= 12 && h[0] === 0x52 && h[1] === 0x49 && h[2] === 0x46 && h[3] === 0x46 && h[8] === 0x57 && h[9] === 0x45 && h[10] === 0x42 && h[11] === 0x50) this.imageModule = 'webp';
		else if (h.length >= 6 && h[0] === 0x47 && h[1] === 0x49 && h[2] === 0x46 && h[3] === 0x38 && (h[4] === 0x37 || h[4] === 0x39) && h[5] === 0x61) this.imageModule = 'gif';
		else {
			this.error = new GError('gdk-pixbuf-error-quark', 3, 'Unrecognized image file format');
			return false;
		}
		this.chunks.push(this.headerBuf.slice(0, this.headerBufOffset));
		return true;
	}

	// gdk_pixbuf_loader_set_size
	setSize(width: number, height: number): void {
		if (!(width >= 0 && height >= 0)) {
			gReturnIfFailWarning('gdk_pixbuf_loader_set_size', 'width >= 0 && height >= 0');
			return;
		}
		if (!this.sizeFixed) {
			this.width = width;
			this.height = height;
		}
	}

	// gdk_pixbuf_loader_write
	write(buf: Uint8Array): boolean {
		if (this.closed || this.closing) {
			gReturnIfFailWarning('gdk_pixbuf_loader_write', 'priv->closed == FALSE');
			return false;
		}
		let data = buf;
		if (data.length > 0 && this.imageModule === null) {
			const eaten = Math.min(SNIFF_BUFFER_SIZE - this.headerBufOffset, data.length);
			this.headerBuf.set(data.subarray(0, eaten), this.headerBufOffset);
			this.headerBufOffset += eaten;
			if (this.headerBufOffset >= SNIFF_BUFFER_SIZE && !this.loadModule()) {
				void this.close();
				return false;
			}
			data = data.subarray(eaten);
		}
		if (data.length > 0) this.chunks.push(data.slice());
		return true;
	}

	// gdk_pixbuf_loader_close, with the module's begin_load, size_func,
	// prepare and stop_load run over the buffered bytes
	close(): Promise<boolean> {
		if (this.closed) return Promise.resolve(true);
		this.closing ??= this.closeReal();
		return this.closing;
	}

	private async closeReal(): Promise<boolean> {
		let retval = true;
		if (this.imageModule === null && !this.loadModule()) retval = false;
		if (this.imageModule !== null) {
			let length = 0;
			for (const chunk of this.chunks) length += chunk.length;
			const bytes = new Uint8Array(length);
			let offset = 0;
			for (const chunk of this.chunks) {
				bytes.set(chunk, offset);
				offset += chunk.length;
			}
			try {
				const cacheKey = pngCacheKey(bytes);
				let decoded = pngDecodeCache.get(cacheKey);
				if (decoded) {
					// Refresh LRU order.
					pngDecodeCache.delete(cacheKey);
					pngDecodeCache.set(cacheKey, decoded);
				} else {
					decoded = this.imageModule === 'png'
						? await decodePixbufPng(bytes, { allowProfile: true, maxPixels: 64 * 1024 * 1024, maxBytes: 64 * 1024 * 1024 })
						: await decodeBrowserImage(bytes, MODULE_MIME[this.imageModule]);
					if (pngDecodeCache.size >= PNG_DECODE_CACHE_MAX) {
						const oldest = pngDecodeCache.keys().next().value;
						if (oldest !== undefined) pngDecodeCache.delete(oldest);
					}
					pngDecodeCache.set(cacheKey, decoded);
				}
				this.sizeFunc(decoded.width, decoded.height);
				this.prepare(decoded);
			} catch (error) {
				this.error = new GError('gdk-pixbuf-error-quark', 0, error instanceof Error ? error.message : String(error));
				retval = false;
			}
		}
		this.chunks = [];
		this.closed = true;
		this.emit('closed');
		return retval;
	}

	// gdk_pixbuf_loader_size_func
	private sizeFunc(width: number, height: number): void {
		if (this.width === -1 && this.height === -1) {
			this.width = width;
			this.height = height;
		}
		this.emit('size-prepared', width, height);
		this.sizeFixed = true;
	}

	// gdk_pixbuf_loader_prepare and gdk-pixbuf-scaled-anim.c get_scaled_pixbuf
	private prepare(pixbuf: Pixbuf): void {
		const width = pixbuf.width;
		const height = pixbuf.height;
		const needsScale = this.width > 0 && this.height > 0 && (this.width !== width || this.height !== height);
		if (needsScale && width !== 0 && height !== 0) {
			const xscale = this.width / width;
			const yscale = this.height / height;
			this.pixbuf = scalePixbuf(pixbuf,
				Math.max(Math.trunc(width * xscale + .5), 1),
				Math.max(Math.trunc(height * yscale + .5), 1), 'bilinear');
		} else this.pixbuf = pixbuf;
	}

	// gdk_pixbuf_loader_get_pixbuf
	getPixbuf(): Pixbuf | null {
		return this.pixbuf;
	}
}

// gdk_pixbuf_new: the C buffer is uninitialized; every caller here fills it.
function gdkPixbufNew(hasAlpha: boolean, width: number, height: number): Pixbuf {
	return { width, height, hasAlpha, data: new Uint8Array(width * height * 4) };
}

// gdk_pixbuf_apply_embedded_orientation: neither builtin loader (png, gif)
// sets the "orientation" option, so the result is the image itself.
function gdkPixbufApplyEmbeddedOrientation(image: Pixbuf): Pixbuf {
	return image;
}

// gdk_pixbuf_copy_area -> gdk_pixbuf_scale(NEAREST, 1.0): a straight copy
// that fills the alpha byte when the source has none.
function gdkPixbufCopyArea(src: Pixbuf, srcX: number, srcY: number, width: number, height: number, dest: Pixbuf, destX: number, destY: number): void {
	copyPixbufArea(src, srcX, srcY, width, height, dest, destX, destY);
}

export type GdkInterpType = 'nearest' | 'bilinear';

/**
 * gdk_pixbuf_composite -> _pixops_composite. Only scale 1.0 is reachable
 * from the renderer: the scale arguments differ from 1 only for a rotated
 * image, and no builtin loader of this build reports an orientation. At
 * scale 1 with integer offsets every pixops filter has a single tap of
 * weight 65536, so each pixel blends the clamped source pixel with the
 * formulas of pixops.c (pixops_composite_nearest_noscale, composite_line
 * and composite_pixel), or copies it through _pixops_scale when the source
 * is opaque and overall_alpha is 255.
 */
export function gdkPixbufComposite(src: Pixbuf, dest: Pixbuf, destX: number, destY: number, destWidth: number, destHeight: number,
	offsetX: number, offsetY: number, scaleX: number, scaleY: number, interpType: GdkInterpType, overallAlpha: number): void {
	destX = Math.trunc(destX);
	destY = Math.trunc(destY);
	destWidth = Math.trunc(destWidth);
	destHeight = Math.trunc(destHeight);
	if (!(destX >= 0 && destX + destWidth <= dest.width)) {
		gReturnIfFailWarning('gdk_pixbuf_composite', 'dest_x >= 0 && dest_x + dest_width <= dest->width');
		return;
	}
	if (!(destY >= 0 && destY + destHeight <= dest.height)) {
		gReturnIfFailWarning('gdk_pixbuf_composite', 'dest_y >= 0 && dest_y + dest_height <= dest->height');
		return;
	}
	if (!(overallAlpha >= 0 && overallAlpha <= 255)) {
		gReturnIfFailWarning('gdk_pixbuf_composite', 'overall_alpha >= 0 && overall_alpha <= 255');
		return;
	}
	offsetX = Math.floor(offsetX + 0.5);
	offsetY = Math.floor(offsetY + 0.5);
	if (scaleX === 0 || scaleY === 0) return;
	if (scaleX !== 1 || scaleY !== 1) throw Error('gdk_pixbuf_composite at scale ' + scaleX + 'x' + scaleY + ' is not translated');
	compositePixbufNoScale(src, dest, destX, destY, destWidth, destHeight, offsetX, offsetY, interpType === 'nearest', overallAlpha);
}

// gdk_cairo_surface_create_from_pixbuf(pixbuf, 1, NULL) and
// gdk_cairo_surface_paint_pixbuf: RGB24 for three channels, otherwise
// ARGB32 premultiplied with gdkcairo.c's MULT rounding.
export function gdkCairoSurfaceCreateFromPixbuf(pixbuf: Pixbuf): CairoImageSurface {
	const alpha = pixbuf.hasAlpha !== false;
	return { format: alpha ? 'argb32' : 'rgb24', width: pixbuf.width, height: pixbuf.height, data: pixbufToCairoPremul(pixbuf) };
}

// xfdesktop-backdrop-renderer.c image_data_complete
function imageDataComplete(imageData: ImageData, surface: CairoImageSurface): void {
	const bmedia = XfdesktopBackdropMedia.newFromImage(surface);
	imageData.callback(bmedia, imageData.width, imageData.height, null, imageData.callbackUserData);
}

// xfdesktop-backdrop-renderer.c image_data_error
function imageDataError(imageData: ImageData, error: GError | null): void {
	let cbError: GError;

	if (error === null) {
		// upstream names G_IO_ERROR_UNKNOWN, which GIO does not define;
		// every caller passes a GError, so this branch is not reached
		cbError = new GError(G_IO_ERROR, G_IO_ERROR_FAILED, 'Unknown error');
	} else {
		cbError = error;
	}

	let bmedia: XfdesktopBackdropMedia | null;
	let width: number;
	let height: number;
	if (!cbError.matches(G_IO_ERROR, G_IO_ERROR_CANCELLED)) {
		// If there was an error loading the image file, at least return the
		// canvas, which has the solid/gradient color the user has chosen.
		const surface = gdkCairoSurfaceCreateFromPixbuf(imageData.canvas);
		width = surface.width;
		height = surface.height;

		bmedia = XfdesktopBackdropMedia.newFromImage(surface);
	} else {
		bmedia = null;
		width = -1;
		height = -1;
	}

	imageData.callback(bmedia, width, height, cbError, imageData.callbackUserData);
}

// xfdesktop-backdrop-renderer.c image_data_cancelled
function imageDataCancelled(imageData: ImageData): void {
	const error = new GError(G_IO_ERROR, G_IO_ERROR_CANCELLED, 'Image loading was cancelled');
	imageDataError(imageData, error);
}

// xfdesktop-backdrop-renderer.c image_data_free
function imageDataFree(imageData: ImageData): void {
	for (const id of imageData.loaderSignals.splice(0)) imageData.loader.disconnect(id);
	void imageData.loader.close();
	imageData.loader.dispose();
	imageData.imageFile = null;
	imageData.imageBuffer = null;
}

// cairo_set_source_rgba clamps each component to [0, 1]
function restrictValue(value: number): number {
	return value < 0 ? 0 : value > 1 ? 1 : value;
}

// _cairo_color_double_to_short, stored in a uint16_t
function colorDoubleToShort(d: number): number {
	return Math.trunc(d * 65535.0 + 0.5);
}

// xfdesktop-backdrop-renderer.c create_solid. The root window's similar
// surface on Broadway is a CAIRO_FORMAT_ARGB32 image surface; filling a
// clear surface stores cairo's color_to_uint32 premultiplied pixel, which
// gdk_pixbuf_get_from_surface's convert_alpha then unpremultiplies.
export function createSolid(color: Rgba, width: number, height: number): Pixbuf {
	const alpha = restrictValue(color[3]);
	const shorts = [color[0], color[1], color[2]].map(c => colorDoubleToShort(restrictValue(c) * alpha));
	const a = colorDoubleToShort(alpha) >> 8;
	const rgb = shorts.map(s => s >> 8);
	const pixel = a === 0 ? [0, 0, 0, 0] : [...rgb.map(c => Math.trunc((c * 255 + Math.trunc(a / 2)) / a)), a];
	const pix = gdkPixbufNew(true, width, height);
	const packed = new Uint32Array(new Uint8Array(pixel).buffer)[0];
	new Uint32Array(pix.data.buffer, pix.data.byteOffset, width * height).fill(packed);
	return pix;
}

// fast_pow, decode_gamma and encode_gamma from the upstream renderer. Use an
// explicit little-endian view so the IEEE high word matches wasm32.
export function fastPow(a: number, b: number): number {
	const e = Math.trunc(b);
	const u = new DataView(new ArrayBuffer(8));
	u.setFloat64(0, a, true);
	u.setInt32(4, Math.trunc((b - e) * (u.getInt32(4, true) - 1072632447) + 1072632447), true);
	u.setInt32(0, 0, true);
	let r = 1;
	for (let n = e; n; n >>= 1) {
		if (n & 1) r *= a;
		a *= a;
	}
	return r * u.getFloat64(0, true);
}

function decodeGamma(c: number): number {
	return c <= 0.04045 ? c / 12.92 : fastPow((c + 0.055) / 1.055, 2.4);
}

function encodeGamma(c: number): number {
	return c <= 0.0031308 ? c * 12.92 : 1.055 * fastPow(c, 1 / 2.4) - 0.055;
}

// rand_r in the Emscripten musl libc used by the wasm reference.
function randThreshold(seed: { value: number }): number {
	let x = seed.value = (Math.imul(seed.value, 1103515245) + 12345) >>> 0;
	x ^= x >>> 11;
	x ^= (x << 7) & 0x9d2c5680;
	x ^= (x << 15) & 0xefc60000;
	x ^= x >>> 18;
	return (x >>> 1) / 2147483647;
}

function roundThreshold(x: number, threshold: number): number {
	const ipart = Math.trunc(x);
	return (x - ipart >= threshold ? ipart + 1 : ipart) & 255;
}

// create_gradient: Cairo RGB24 becomes opaque RGBA. Precompute the encoded
// channels for each position, preserving the C traversal and one shared
// random threshold per pixel (not one per color component).
export function createGradient(
	color1: Rgba, color2: Rgba, width: number, height: number,
	style: ColorStyle.HorizGradient | ColorStyle.VertGradient,
): Uint8ClampedArray<ArrayBuffer> {
	if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) throw Error('Invalid gradient dimensions');
	const horizontal = style === ColorStyle.HorizGradient;
	const maxi = horizontal ? height : width;
	const maxj = horizontal ? width : height;
	const c1 = color1.slice(0, 3).map(decodeGamma);
	const c2 = color2.slice(0, 3).map(decodeGamma);
	const encoded = new Float64Array(maxj * 3);
	for (let j = 0; j < maxj; j++) {
		const position = j / maxj;
		for (let channel = 0; channel < 3; channel++) {
			encoded[j * 3 + channel] = encodeGamma(c1[channel] * (1 - position) + c2[channel] * position) * 255;
		}
	}
	const seed = { value: 0 };
	const data = new Uint8ClampedArray(width * height * 4);
	for (let i = 0; i < maxi; i++) {
		for (let j = 0; j < maxj; j++) {
			const threshold = randThreshold(seed);
			const pixel = (horizontal ? i * width + j : j * width + i) * 4;
			for (let channel = 0; channel < 3; channel++) data[pixel + channel] = roundThreshold(encoded[j * 3 + channel], threshold);
			data[pixel + 3] = 255;
		}
	}
	return data;
}

// xfdesktop-backdrop-renderer.c generate_canvas. A gradient comes from an
// RGB24 surface, so its pixbuf has no alpha channel.
export function generateCanvas(colorStyle: ColorStyle, color1: Rgba, color2: Rgba, width: number, height: number): Pixbuf {
	if (colorStyle === ColorStyle.Solid)
		return createSolid(color1, width, height);
	else if (colorStyle === ColorStyle.Transparent) {
		const c: Rgba = [Math.fround(1.0), Math.fround(1.0), Math.fround(1.0), Math.fround(0.0)];
		return createSolid(c, width, height);
	} else {
		const pixels = createGradient(color1, color2, width, height, colorStyle as ColorStyle.HorizGradient | ColorStyle.VertGradient);
		const canvas: Pixbuf | null = { width, height, hasAlpha: false, data: new Uint8Array(pixels.buffer) };
		if (canvas !== null) {
			return canvas;
		} else {
			return createSolid(color1, width, height);
		}
	}
}

// xfdesktop-backdrop-renderer.c loader_closed_cb
async function loaderClosedCb(loader: GdkPixbufLoader, imageData: ImageData): Promise<void> {
	if (imageData.cancellable.aborted) {
		imageDataCancelled(imageData);
		imageDataFree(imageData);
	} else {
		const finalImage = imageData.canvas;

		let image = loader.getPixbuf();
		if (image === null) {
			// XF_DEBUG("image failed to load, displaying canvas only")
			const surface = gdkCairoSurfaceCreateFromPixbuf(finalImage);
			imageDataComplete(imageData, surface);
			imageDataFree(imageData);
		} else {
			/* If the image is supposed to be rotated, do that now */
			const temp = gdkPixbufApplyEmbeddedOrientation(image);

			const iwOrig = image.width;
			image = temp;
			let iw = image.width;
			let ih = image.height;

			const rotated = iwOrig !== iw;

			let w: number, h: number;
			if (imageData.width === 0 || imageData.height === 0) {
				w = iw;
				h = ih;
			} else {
				w = imageData.width;
				h = imageData.height;
			}

			let istyle: ImageStyle;
			if (w === iw && h === ih) {
				/* if the image is the same as the screen size, there's no reason to do
				 * any scaling at all */
				istyle = ImageStyle.Centered;
			} else {
				istyle = imageData.imageStyle;
			}

			let interp: GdkInterpType;
			if (ImageStyle.Tiled === istyle || ImageStyle.Centered === istyle) {
				/* if we don't need to do any scaling, don't do any interpolation.  this
				 * fixes a problem where hyper/bilinear filtering causes blurriness in
				 * some images.  https://bugzilla.xfce.org/show_bug.cgi?id=2939 */
				interp = 'nearest';
			} else {
				// GDK_INTERP_HYPER does nothing as of some old version of gdk-pixbuf
				interp = 'bilinear';
			}

			let xscale = w / iw;
			let yscale = h / ih;

			switch (istyle) {
				case ImageStyle.None:
					break;

				case ImageStyle.Centered: {
					const dx = Math.max(Math.trunc((w - iw) / 2), 0);
					const dy = Math.max(Math.trunc((h - ih) / 2), 0);
					const xo = Math.min(Math.trunc((w - iw) / 2), dx);
					const yo = Math.min(Math.trunc((h - ih) / 2), dy);
					gdkPixbufComposite(image, finalImage, dx, dy, Math.min(w, iw), Math.min(h, ih), xo, yo, 1.0, 1.0, interp, 255);
					break;
				}

				case ImageStyle.Tiled: {
					const tmp = gdkPixbufNew(true, w, h);
					/* Now that the image has been loaded, recalculate the image
					 * size because gdk_pixbuf_get_file_info doesn't always return
					 * the correct size */
					iw = image.width;
					ih = image.height;

					for (let i = 0; (i * iw) < w; i++) {
						for (let j = 0; (j * ih) < h; j++) {
							const newx = iw * i, newy = ih * j;
							let neww = iw, newh = ih;

							if ((newx + neww) > w) {
								neww = w - newx;
							}
							if ((newy + newh) > h) {
								newh = h - newy;
							}

							gdkPixbufCopyArea(image, 0, 0, neww, newh, tmp, newx, newy);
						}
					}

					gdkPixbufComposite(tmp, finalImage, 0, 0, w, h, 0, 0, 1.0, 1.0, interp, 255);
					break;
				}

				case ImageStyle.Stretched:
					gdkPixbufComposite(image, finalImage, 0, 0, w, h, 0, 0, rotated ? xscale : 1, rotated ? yscale : 1, interp, 255);
					break;

				case ImageStyle.Scaled: {
					let xo: number, yo: number;
					if (xscale < yscale) {
						yscale = xscale;
						xo = 0;
						yo = Math.trunc((h - (ih * yscale)) / 2);
					} else {
						xscale = yscale;
						xo = Math.trunc((w - (iw * xscale)) / 2);
						yo = 0;
					}
					const dx = xo;
					const dy = yo;

					gdkPixbufComposite(image, finalImage, dx, dy, iw * xscale, ih * yscale, xo, yo,
						rotated ? xscale : 1, rotated ? yscale : 1, interp, 255);
					break;
				}

				case ImageStyle.Zoomed:
				case ImageStyle.SpanningScreens: {
					let xo: number, yo: number;
					if (xscale < yscale) {
						xscale = yscale;
						xo = Math.trunc((w - (iw * xscale)) * 0.5);
						yo = 0;
					} else {
						yscale = xscale;
						xo = 0;
						yo = Math.trunc((h - (ih * yscale)) * 0.5);
					}

					gdkPixbufComposite(image, finalImage, 0, 0, w, h, xo, yo, rotated ? xscale : 1, rotated ? yscale : 1, interp, 255);
					break;
				}

				default:
					console.error('CRITICAL: Invalid image style: ' + istyle + '\n');
			}

			if (!imageData.cancellable.aborted) {
				const surface = gdkCairoSurfaceCreateFromPixbuf(finalImage);
				imageDataComplete(imageData, surface);
			} else {
				imageDataCancelled(imageData);
			}

			imageDataFree(imageData);
		}
	}
}

// xfdesktop-backdrop-renderer.c loader_size_prepared_cb
function loaderSizePreparedCb(loader: GdkPixbufLoader, width: number, height: number, imageData: ImageData): void {
	switch (imageData.imageStyle) {
		case ImageStyle.Centered:
		case ImageStyle.Tiled:
		case ImageStyle.None:
			/* do nothing */
			break;

		case ImageStyle.Stretched:
			loader.setSize(imageData.width, imageData.height);
			break;

		case ImageStyle.Scaled: {
			let xscale = imageData.width / width;
			let yscale = imageData.height / height;
			if (xscale < yscale) {
				yscale = xscale;
			} else {
				xscale = yscale;
			}

			loader.setSize(Math.trunc(width * xscale), Math.trunc(height * yscale));
			break;
		}

		case ImageStyle.Zoomed:
		case ImageStyle.SpanningScreens: {
			let xscale = imageData.width / width;
			let yscale = imageData.height / height;
			if (xscale < yscale) {
				xscale = yscale;
			} else {
				yscale = xscale;
			}

			loader.setSize(Math.trunc(width * xscale), Math.trunc(height * yscale));
			break;
		}

		default:
			console.error('CRITICAL: Invalid image style: ' + imageData.imageStyle + '\n');
			break;
	}
}

/** GFileInputStream over the bytes g_file_read_async opened. */
interface InputStream {
	bytes: Uint8Array;
	offset: number;
	closed: boolean;
}

function cancelledError(): GError {
	return new GError(G_IO_ERROR, G_IO_ERROR_CANCELLED, 'Operation was cancelled');
}

// g_input_stream_read_async: completes on a later main loop turn and fails
// with G_IO_ERROR_CANCELLED once the cancellable is cancelled
function inputStreamReadAsync(stream: InputStream, imageData: ImageData): void {
	void Promise.resolve().then(() => {
		let result: number | GError;
		if (imageData.cancellable.aborted) result = cancelledError();
		else {
			const count = Math.min(XFCE_BACKDROP_BUFFER_SIZE, stream.bytes.length - stream.offset);
			imageData.imageBuffer = stream.bytes.subarray(stream.offset, stream.offset + count);
			stream.offset += count;
			result = count;
		}
		fileInputStreamReadyCb(stream, result, imageData);
	});
}

// xfdesktop-backdrop-renderer.c file_input_stream_ready_cb
function fileInputStreamReadyCb(stream: InputStream, res: number | GError, imageData: ImageData): void {
	const bytes = typeof res === 'number' ? res : -1;

	if (bytes < 0) {
		stream.closed = true;
		imageDataError(imageData, res as GError);
		imageDataFree(imageData);
	} else if (bytes === 0) {
		stream.closed = true;
		void imageData.loader.close();
	} else if (imageData.loader.write(imageData.imageBuffer!.subarray(0, bytes))) {
		inputStreamReadAsync(stream, imageData);
	} else {
		stream.closed = true;
	}
}

// xfdesktop-backdrop-renderer.c file_ready_cb
function fileReadyCb(res: InputStream | GError, imageData: ImageData): void {
	if (res instanceof GError) {
		imageDataError(imageData, res);
		imageDataFree(imageData);
	} else {
		inputStreamReadAsync(res, imageData);
	}
}

// g_file_read_async on a local path
async function fileReadAsync(path: string, imageData: ImageData, io: BackdropRendererIo): Promise<void> {
	let res: InputStream | GError;
	if (imageData.cancellable.aborted) res = cancelledError();
	else {
		try {
			res = { bytes: await io.fs.readFile(path), offset: 0, closed: false };
			if (imageData.cancellable.aborted) res = cancelledError();
		} catch (error) {
			res = GError.from(error);
		}
	}
	fileReadyCb(res, imageData);
}

// xfdesktop-backdrop-renderer.c xfdesktop_backdrop_render
export function xfdesktopBackdropRender<T>(
	cancellable: AbortSignal,
	colorStyle: ColorStyle,
	color1: Rgba | null,
	color2: Rgba | null,
	imageStyle: ImageStyle,
	imageFile: string | null,
	width: number,
	height: number,
	callback: RenderCompleteCallback<T>,
	callbackUserData: T,
	io: BackdropRendererIo,
): void {
	let bmedia: XfdesktopBackdropMedia;

	if (color1 === null) return gReturnIfFailWarning('xfdesktop_backdrop_render', 'color1 != NULL');
	if (color2 === null) return gReturnIfFailWarning('xfdesktop_backdrop_render', 'color2 != NULL');
	if (!(width > 0)) return gReturnIfFailWarning('xfdesktop_backdrop_render', 'width > 0');
	if (!(height > 0)) return gReturnIfFailWarning('xfdesktop_backdrop_render', 'height > 0');
	if (callback == null) return gReturnIfFailWarning('xfdesktop_backdrop_render', 'callback != NULL');

	let imageData: ImageData | null = null;

	if (colorStyle === ColorStyle.Invalid) {
		colorStyle = ColorStyle.Solid;
	}
	if (imageStyle === ImageStyle.Invalid) {
		imageStyle = ImageStyle.Zoomed;
	}

	const canvas = generateCanvas(colorStyle, color1, color2, width, height);

	if (imageStyle === ImageStyle.None) {
		// If we aren't going to display an image then just return the canvas
		const surface = gdkCairoSurfaceCreateFromPixbuf(canvas);
		bmedia = XfdesktopBackdropMedia.newFromImage(surface);
		callback(bmedia, width, height, null, callbackUserData);
	} else {
		if (imageFile === null) {
			imageFile = DEFAULT_BACKDROP;
		}

		// XF_DEBUG("loading image %s", g_file_peek_path(image_file))

		const loader = new GdkPixbufLoader();
		imageData = {
			cancellable,
			canvas,
			imageStyle,
			imageFile,
			width,
			height,
			callback,
			callbackUserData,
			loader,
			loaderSignals: [],
			imageBuffer: null,
		};

		const data = imageData;
		data.loaderSignals.push(loader.connect('size-prepared', (_loader, w: number, h: number) => loaderSizePreparedCb(loader, w, h, data)));
		data.loaderSignals.push(loader.connect('closed', () => { void loaderClosedCb(loader, data); }));

		void fileReadAsync(imageFile, data, io);
	}
}

// Compatibility exports for backdrop/view.ts and models.test.mjs, which
// place an opaque PNG raster on the view side. They mirror loader_closed_cb
// placement and loader_size_prepared_cb sizing for that path.
export interface ImagePlacement {
	x: number;
	y: number;
	width: number;
	height: number;
	repeat: boolean;
}

export function loaderClosed(
	imageStyle: ImageStyle,
	iw: number,
	ih: number,
	width: number,
	height: number,
): ImagePlacement | null {
	if (iw <= 0 || ih <= 0 || imageStyle === ImageStyle.None) return null;
	const w = width === 0 || height === 0 ? iw : width;
	const h = width === 0 || height === 0 ? ih : height;
	const istyle = w === iw && h === ih ? ImageStyle.Centered : imageStyle;
	let xscale = w / iw;
	let yscale = h / ih;
	switch (istyle) {
		case ImageStyle.Centered:
			return { x: Math.trunc((w - iw) / 2), y: Math.trunc((h - ih) / 2), width: iw, height: ih, repeat: false };
		case ImageStyle.Tiled:
			return { x: 0, y: 0, width: iw, height: ih, repeat: true };
		case ImageStyle.Stretched:
			return { x: 0, y: 0, width: w, height: h, repeat: false };
		case ImageStyle.Scaled: {
			let xo: number, yo: number;
			if (xscale < yscale) {
				yscale = xscale;
				xo = 0;
				yo = Math.trunc((h - ih * yscale) / 2);
			} else {
				xscale = yscale;
				xo = Math.trunc((w - iw * xscale) / 2);
				yo = 0;
			}
			return { x: xo, y: yo, width: Math.trunc(iw * xscale), height: Math.trunc(ih * yscale), repeat: false };
		}
		case ImageStyle.Zoomed:
		case ImageStyle.SpanningScreens: {
			let xo: number, yo: number;
			if (xscale < yscale) {
				xscale = yscale;
				xo = Math.trunc((w - iw * xscale) * 0.5);
				yo = 0;
			} else {
				yscale = xscale;
				xo = 0;
				yo = Math.trunc((h - ih * yscale) * 0.5);
			}
			return { x: xo, y: yo, width: Math.trunc(iw * xscale), height: Math.trunc(ih * yscale), repeat: false };
		}
		default:
			return null;
	}
}

export function loaderSizePrepared(
	imageStyle: ImageStyle,
	width: number,
	height: number,
	targetWidth: number,
	targetHeight: number,
): [number, number] {
	switch (imageStyle) {
		case ImageStyle.Centered:
		case ImageStyle.Tiled:
		case ImageStyle.None:
			return [width, height];
		case ImageStyle.Stretched:
			return [targetWidth, targetHeight];
		case ImageStyle.Scaled: {
			let xscale = targetWidth / width;
			let yscale = targetHeight / height;
			if (xscale < yscale) yscale = xscale;
			else xscale = yscale;
			return [Math.trunc(width * xscale), Math.trunc(height * yscale)];
		}
		case ImageStyle.Zoomed:
		case ImageStyle.SpanningScreens: {
			let xscale = targetWidth / width;
			let yscale = targetHeight / height;
			if (xscale < yscale) xscale = yscale;
			else yscale = xscale;
			return [Math.trunc(width * xscale), Math.trunc(height * yscale)];
		}
		default:
			return [width, height];
	}
}

// loader_size_prepared_cb -> PNG loader pixops -> loader_closed_cb.
// The opaque source case has no blending rounding: GdkPixbuf copies the
// source RGB channels. Uncovered pixels stay transparent for the separate
// backdrop color/gradient underlay. Never rescale a cropped result in CSS.
export function rasterizeOpaqueBackdrop(source: Pixbuf, style: ImageStyle, width: number, height: number): Uint8ClampedArray<ArrayBuffer> | null {
	if (style === ImageStyle.None || width < 1 || height < 1) return null;
	if (source.hasAlpha !== false) {
		for (let i = 3; i < source.data.length; i += 4) if (source.data[i] !== 255) return null;
	}
	const [w, h] = loaderSizePrepared(style, source.width, source.height, width, height);
	const scaled = w === source.width && h === source.height ? source
		: scalePixbuf(source, Math.max(1, w), Math.max(1, h), 'bilinear');
	const p = loaderClosed(style, scaled.width, scaled.height, width, height);
	if (!p) return null;
	const out = new Uint8ClampedArray(width * height * 4);
	const cover = style === ImageStyle.Zoomed || style === ImageStyle.SpanningScreens || style === ImageStyle.Stretched;
	const x0 = p.repeat || cover ? 0 : Math.max(0, p.x);
	const y0 = p.repeat || cover ? 0 : Math.max(0, p.y);
	const x1 = p.repeat || cover ? width : Math.min(width, p.x + p.width);
	const y1 = p.repeat || cover ? height : Math.min(height, p.y + p.height);
	for (let y = y0; y < y1; y++) {
		const sy = p.repeat ? y % scaled.height : Math.max(0, Math.min(scaled.height - 1, y - p.y));
		for (let x = x0; x < x1; x++) {
			const sx = p.repeat ? x % scaled.width : Math.max(0, Math.min(scaled.width - 1, x - p.x));
			const a = (sy * scaled.width + sx) * 4, b = (y * width + x) * 4;
			out[b] = scaled.data[a]; out[b + 1] = scaled.data[a + 1]; out[b + 2] = scaled.data[a + 2]; out[b + 3] = 255;
		}
	}
	return out;
}
