// xfdesktop src/xfce-desktop.c draw_backdrop_media, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// The view half of xfce_desktop_draw: the XfdesktopBackdropManager surface
// region is painted 1:1 in device pixels.
import type { CairoImageSurface } from './xfdesktop-backdrop-media.ts';
import type { GdkRectangle } from './xfdesktop-backdrop-manager.ts';
import { cairoSurfaceToRgba } from '../../../vgtk/theme/pixops.ts';

/**
 * The straight-alpha RGBA of region within a manager surface, for
 * putImageData. An ARGB32 surface is premultiplied; RGB24 is opaque. Pixels
 * of the region outside the surface stay transparent.
 */
export function backdropSurfaceImageData(surface: CairoImageSurface, region: GdkRectangle): Uint8ClampedArray<ArrayBuffer> {
	return cairoSurfaceToRgba(
		surface.data,
		surface.width,
		surface.height,
		surface.format === 'rgb24',
		region.x,
		region.y,
		region.width,
		region.height
	);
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
