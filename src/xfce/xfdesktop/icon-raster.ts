// xfdesktop-icon-view.c get_surface_for_item / update_icon_surface_for_state.
// Reuse the shared GdkPixbuf/Pixman translations; never blend state colors
// with the desktop behind the icon.
import { decodePixbufPng, type Pixbuf } from '../../vgtk/theme/pixbufPaint.ts';
import { scalePixbuf } from '../../vgtk/theme/pixops.ts';
import { encodePixbufPng } from '../../vgtk/theme/pixbufPng.ts';
import { compositeImage, solidSource, type SolidRgba } from '../../vgtk/theme/cairo/cairoImageComposite.ts';
import { mulUn8 } from '../../vgtk/theme/cairo/pixmanCombine32.ts';
import type { IconSurface } from './icon-view-support.ts';

export async function decodeIconRaster(bytes: Uint8Array): Promise<Pixbuf> {
	if (bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71) {
		try { return await decodePixbufPng(bytes, { allowProfile: true, maxPixels: 16 * 1024 * 1024, maxBytes: 16 * 1024 * 1024 }); }
		catch (error) { if (typeof createImageBitmap === 'undefined') throw error; }
	}
	// GIF is the other built-in GdkPixbuf loader. Browser decoding of
	// non-PNG formats is a named difference, not a GdkPixbuf byte oracle.
	if (typeof createImageBitmap === 'undefined' || typeof OffscreenCanvas === 'undefined')
		throw Error('Non-PNG icon decoder unavailable');
	const image = await createImageBitmap(new Blob([new Uint8Array(bytes)]));
	try {
		if (image.width * image.height > 16 * 1024 * 1024) throw Error('Icon too large');
		const canvas = new OffscreenCanvas(image.width, image.height);
		const ctx = canvas.getContext('2d', { willReadFrequently: true });
		if (!ctx) throw Error('Icon raster context unavailable');
		ctx.drawImage(image, 0, 0);
		return { width: image.width, height: image.height, data: new Uint8Array(ctx.getImageData(0, 0, image.width, image.height).data), hasAlpha: true };
	} finally { image.close(); }
}

export async function fetchIconRaster(url: string): Promise<Pixbuf> {
	const response = await fetch(url);
	if (!response.ok) throw Error('Icon unavailable');
	return decodeIconRaster(new Uint8Array(await response.arrayBuffer()));
}

/**
 * Two-stage thumbnail scaling matching xfdesktop_icon_view_get_surface_for_item:
 * stage 1 scales the decoded file to (iconWidth * scaleFactor) preserving aspect ratio,
 * and stage 2 scales down via xfce_gdk_pixbuf_scale_down to the final physical size.
 */
export function scalePixbufTwoStage(
	source: Pixbuf,
	width: number,
	height: number,
	stage1?: { width: number; height: number },
): Pixbuf {
	if (
		stage1 &&
		stage1.width > 0 &&
		stage1.height > 0 &&
		(stage1.width !== width || stage1.height !== height) &&
		(stage1.width !== source.width || stage1.height !== source.height)
	) {
		const mid = scalePixbuf(source, stage1.width, stage1.height, 'bilinear');
		return scalePixbuf(mid, width, height, 'bilinear');
	}
	return scalePixbuf(source, width, height, 'bilinear');
}

export function pixbufSurface(
	source: Pixbuf,
	width: number,
	height: number,
	opacity: number,
	stage1?: { width: number; height: number },
): Uint32Array {
	const scaled = scalePixbufTwoStage(source, width, height, stage1);
	const dest = new Uint32Array(width * height);
	const percent = Math.round(opacity * 100);
	for (let i = 0; i < dest.length; i++) {
		const offset = i * 4, d = scaled.data;
		const alpha = Math.floor((scaled.hasAlpha === false ? 255 : d[offset + 3]) * percent / 100);
		dest[i] = ((alpha << 24) | (mulUn8(d[offset], alpha) << 16) | (mulUn8(d[offset + 1], alpha) << 8) | mulUn8(d[offset + 2], alpha)) >>> 0;
	}
	return dest;
}

/**
 * GTK3 symbolic icon foreground compositing (gtk_icon_info_load_symbolic_for_context):
 * tints monochrome symbolic alpha silhouettes with the theme foreground RGBA
 * using CAIRO_OPERATOR_IN (operator 14) masked by the icon's own alpha channel.
 */
export function applySymbolicRecolor(dest: Uint32Array, width: number, foreground: SolidRgba): void {
	const mask = Uint8Array.from(dest, word => word >>> 24);
	compositeImage(dest, solidSource(foreground), 14, mask, false, 1, width);
}

export function applyIconState(dest: Uint32Array, width: number, effects: IconSurface['effects'], insensitive: SolidRgba, active: SolidRgba): void {
	const mask = () => Uint8Array.from(dest, word => word >>> 24);
	if (effects.insensitive) compositeImage(dest, solidSource(insensitive), 14, mask(), false, 1, width);
	if (effects.selected) compositeImage(dest, solidSource([active[0], active[1], active[2], 0.4]), 5, undefined, false, 1, width);
	if (effects.prelit) compositeImage(dest, solidSource([0.2, 0.2, 0.2, 1]), 19, mask(), false, 1, width);
}

export function surfaceToPixbuf(dest: Uint32Array, width: number, height: number): Pixbuf {
	const data = new Uint8Array(dest.length * 4);
	for (let i = 0; i < dest.length; i++) {
		const word = dest[i], a = word >>> 24, o = i * 4;
		if (a === 255) {
			data[o] = (word >>> 16) & 255;
			data[o + 1] = (word >>> 8) & 255;
			data[o + 2] = word & 255;
			data[o + 3] = 255;
		} else if (a !== 0) {
			const half = a >>> 1;
			data[o] = Math.min(255, Math.floor((((word >>> 16) & 255) * 255 + half) / a));
			data[o + 1] = Math.min(255, Math.floor((((word >>> 8) & 255) * 255 + half) / a));
			data[o + 2] = Math.min(255, Math.floor(((word & 255) * 255 + half) / a));
			data[o + 3] = a;
		}
	}
	return { width, height, data, hasAlpha: true };
}

export async function rasterIconUrl(
	source: Pixbuf,
	surface: IconSurface,
	insensitive: SolidRgba,
	active: SolidRgba,
	foreground?: SolidRgba,
): Promise<string> {
	const width = Math.round(surface.width * surface.deviceScale), height = Math.round(surface.height * surface.deviceScale);
	const pixels = pixbufSurface(source, width, height, surface.opacity, surface.stage1);
	if (surface.symbolic) applySymbolicRecolor(pixels, width, foreground ?? active);
	applyIconState(pixels, width, surface.effects, insensitive, active);
	const png = await encodePixbufPng(surfaceToPixbuf(pixels, width, height), { fast: true });
	let binary = '';
	for (const byte of png) binary += String.fromCharCode(byte);
	return 'data:image/png;base64,' + btoa(binary);
}
