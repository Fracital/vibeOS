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
// at (-region.x, -region.y), scaled by 1 / scale. Paint directly into a
// persistent <canvas> behind the icon view instead of encoding a full-screen
// PNG via canvas.toDataURL() on the main thread.
export function paintBackdropSurface(element: HTMLElement, surface: CairoImageSurface, region: GdkRectangle): void {
	let canvas = element.querySelector<HTMLCanvasElement>(':scope > canvas.vgtk-xfdesktop-backdrop');
	if (!canvas) {
		canvas = element.ownerDocument.createElement('canvas');
		canvas.className = 'vgtk-xfdesktop-backdrop';
		canvas.setAttribute('aria-hidden', 'true');
		Object.assign(canvas.style, {
			position: 'absolute',
			inset: '0',
			width: '100%',
			height: '100%',
			pointerEvents: 'none',
			zIndex: '0',
			display: 'block',
		});
		element.prepend(canvas);
	}
	const width = Math.max(1, region.width);
	const height = Math.max(1, region.height);
	if (canvas.width !== width) canvas.width = width;
	if (canvas.height !== height) canvas.height = height;
	const context = canvas.getContext('2d');
	if (!context) throw Error('Cannot allocate wallpaper surface');
	context.putImageData(new ImageData(backdropSurfaceImageData(surface, { ...region, width, height }), width, height), 0, 0);
	canvas.hidden = false;
	element.style.backgroundColor = 'transparent';
	element.style.backgroundImage = 'none';
	element.dataset.backdropRaster = 'surface';
}

export function clearBackdropSurface(element: HTMLElement): void {
	const canvas = element.querySelector<HTMLCanvasElement>(':scope > canvas.vgtk-xfdesktop-backdrop');
	if (canvas) canvas.hidden = true;
}
