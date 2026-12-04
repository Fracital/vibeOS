// xfdesktop src/xfce-desktop.c draw_backdrop_media, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// The view half of xfce_desktop_draw: the XfdesktopBackdropManager surface
// region is painted 1:1 in device pixels.
import type { CairoImageSurface } from './xfdesktop-backdrop-media.ts';
import type { GdkRectangle } from './xfdesktop-backdrop-manager.ts';

/**
 * The straight-alpha RGBA of region within a manager surface, for
 * putImageData. An ARGB32 surface is premultiplied; RGB24 is opaque. Pixels
 * of the region outside the surface stay transparent.
 */
export function backdropSurfaceImageData(surface: CairoImageSurface, region: GdkRectangle): Uint8ClampedArray<ArrayBuffer> {
	const w = Math.max(0, region.width), h = Math.max(0, region.height);
	const out = new Uint8ClampedArray(w * h * 4);
	for (let y = 0; y < h; y++) {
		const sy = region.y + y;
		if (sy < 0 || sy >= surface.height) continue;
		for (let x = 0; x < w; x++) {
			const sx = region.x + x;
			if (sx < 0 || sx >= surface.width) continue;
			const p = (sy * surface.width + sx) * 4, q = (y * w + x) * 4;
			const a = surface.format === 'rgb24' ? 255 : surface.data[p + 3];
			for (let c = 0; c < 3; c++) out[q + c] = a === 255 ? surface.data[p + c] : a === 0 ? 0 : Math.min(255, Math.round(surface.data[p + c] * 255 / a));
			out[q + 3] = a;
		}
	}
	return out;
}

// xfce-desktop.c draw_backdrop_media: CAIRO_OPERATOR_SOURCE of the surface
// at (-region.x, -region.y), scaled by 1 / scale. The canvas holds exactly
// the region's raster and CSS maps it onto the window's CSS size.
export function paintBackdropSurface(element: HTMLElement, surface: CairoImageSurface, region: GdkRectangle): void {
	const canvas = element.ownerDocument.createElement('canvas');
	canvas.width = Math.max(1, region.width);
	canvas.height = Math.max(1, region.height);
	const context = canvas.getContext('2d');
	if (!context) throw Error('Cannot allocate wallpaper surface');
	context.putImageData(new ImageData(backdropSurfaceImageData(surface, { ...region, width: canvas.width, height: canvas.height }), canvas.width, canvas.height), 0, 0);
	element.style.backgroundColor = 'transparent';
	element.style.backgroundImage = 'url(' + JSON.stringify(canvas.toDataURL()) + ')';
	element.style.backgroundRepeat = 'no-repeat';
	element.style.backgroundSize = 'cover';
	element.style.backgroundPosition = 'center center';
	element.dataset.backdropRaster = 'surface';
}
