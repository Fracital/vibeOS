// xfdesktop src/xfdesktop-backdrop-renderer.c, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// Browser image composition in place of GdkPixbuf; upstream manually drawn
// RGB24 gradients use an actual pixel buffer.
import { ColorStyle, ImageStyle, type Rgba } from './types.ts';
import type { BackdropFrame } from './runtime.ts';
import { createGradient } from './xfdesktop-backdrop-renderer.ts';

function rgba(color: Rgba): string {
	return 'rgba(' + color.slice(0, 3).map(value => Math.round(value * 255)).join(',') + ',' + color[3] + ')';
}

const gradientCache = new WeakMap<HTMLElement, { key: string; image: string }>();

export function renderBackdrop(element: HTMLElement, frame: BackdropFrame, width: number, height: number, scale: number): void {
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
}
