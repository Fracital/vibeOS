// xfdesktop src/xfdesktop-backdrop-renderer.c, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// Shared PNG decoding and pixops replace CSS scaling for opaque wall textures.
// Unsupported formats or translucent source composition retain the named fallback.
import { ColorStyle, ImageStyle, type Rgba } from './types.ts';
import type { BackdropFrame } from './runtime.ts';
import { createGradient, rasterizeOpaqueBackdrop } from './xfdesktop-backdrop-renderer.ts';
import { decodePixbufPng } from '../../../vgtk/theme/pixbufPaint.ts';

function rgba(color: Rgba): string {
	return 'rgba(' + color.slice(0, 3).map(value => Math.round(value * 255)).join(',') + ',' + color[3] + ')';
}

const gradientCache = new WeakMap<HTMLElement, { key: string; image: string }>();

export async function renderBackdrop(element: HTMLElement, frame: BackdropFrame, width: number, height: number, scale: number, signal?: AbortSignal): Promise<void> {
	element.style.backgroundColor = frame.colorStyle === ColorStyle.Transparent ? 'transparent' : rgba(frame.color1);
	let gradient = 'none';
	if (frame.colorStyle === ColorStyle.HorizGradient || frame.colorStyle === ColorStyle.VertGradient) {
		const w = Math.max(1, Math.round(width * scale));
		const h = Math.max(1, Math.round(height * scale));
		const key = JSON.stringify([w, h, frame.colorStyle, frame.color1, frame.color2]);
		let cached = gradientCache.get(element);
		if (cached?.key !== key) {
			// Upstream requests physical monitor geometry and manually fills
			// every pixel. Canvas is used only for this equivalent operation.
			const canvas = element.ownerDocument.createElement('canvas');
			canvas.width = w;
			canvas.height = h;
			const context = canvas.getContext('2d');
			if (!context) throw Error('Cannot allocate wallpaper gradient surface');
			const pixels = createGradient(frame.color1, frame.color2, w, h, frame.colorStyle);
			context.putImageData(new ImageData(pixels, w, h), 0, 0);
			cached = { key, image: 'url(' + JSON.stringify(canvas.toDataURL()) + ')' };
			gradientCache.set(element, cached);
		}
		gradient = cached.image;
	} else gradientCache.delete(element);
	const image = frame.url && frame.imageStyle !== ImageStyle.None ? 'url(' + JSON.stringify(frame.url) + ')' : 'none';
	let size = 'auto';
	let repeat = 'no-repeat';
	let position = 'center';
	switch (frame.imageStyle) {
		case ImageStyle.Tiled: repeat = 'repeat'; position = 'left top'; break;
		case ImageStyle.Stretched: size = '100% 100%'; break;
		case ImageStyle.Scaled: size = 'contain'; break;
		case ImageStyle.Zoomed:
		case ImageStyle.SpanningScreens: size = 'cover'; break;
	}
	element.style.backgroundImage = image + ', ' + gradient;
	element.style.backgroundRepeat = repeat + ', no-repeat';
	element.style.backgroundSize = size + ', 100% 100%';
	element.style.backgroundPosition = position + ', center';
	// Keep the old fallback visible while decoding, but mark it honestly.
	if (!frame.url || frame.imageStyle === ImageStyle.None) {
		element.dataset.backdropRaster = 'color';
		return;
	}
	element.dataset.backdropRaster = 'pending';
	try {
		const response = await fetch(frame.url, { signal });
		if (!response.ok) throw Error('Wallpaper read failed');
		const source = await decodePixbufPng(new Uint8Array(await response.arrayBuffer()), {
			allowProfile: true, maxPixels: 64 * 1024 * 1024, maxBytes: 64 * 1024 * 1024,
		});
		if (signal?.aborted) return;
		const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
		const pixels = rasterizeOpaqueBackdrop(source, frame.imageStyle, w, h);
		if (!pixels) throw Error('Translucent or unsupported wallpaper');
		const canvas = element.ownerDocument.createElement('canvas');
		canvas.width = w; canvas.height = h;
		const context = canvas.getContext('2d');
		if (!context) throw Error('Cannot allocate wallpaper surface');
		context.putImageData(new ImageData(pixels, w, h), 0, 0);
		if (signal?.aborted) return;
		element.style.backgroundImage = 'url(' + JSON.stringify(canvas.toDataURL()) + '), ' + gradient;
		element.style.backgroundRepeat = 'no-repeat, no-repeat';
		element.style.backgroundSize = '100% 100%, 100% 100%';
		element.style.backgroundPosition = 'left top, center';
		element.dataset.backdropRaster = 'pixops';
	} catch {
		if (!signal?.aborted) element.dataset.backdropRaster = 'fallback';
	}

}
