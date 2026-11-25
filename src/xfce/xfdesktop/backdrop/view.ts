// xfdesktop src/xfdesktop-backdrop-renderer.c, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// Browser image composition in place of GdkPixbuf; gradients use CSS linear light.
import { ColorStyle, ImageStyle, type Rgba } from './types.ts';
import type { BackdropFrame } from './runtime.ts';

function rgba(color: Rgba): string {
	return 'rgba(' + color.slice(0, 3).map(value => Math.round(value * 255)).join(',') + ',' + color[3] + ')';
}

export function renderBackdrop(element: HTMLElement, frame: BackdropFrame): void {
	element.style.backgroundColor = frame.colorStyle === ColorStyle.Transparent ? 'transparent' : rgba(frame.color1);
	const gradient = frame.colorStyle === ColorStyle.HorizGradient || frame.colorStyle === ColorStyle.VertGradient
		? 'linear-gradient(' + (frame.colorStyle === ColorStyle.HorizGradient ? 'to right' : 'to bottom') + ' in srgb-linear, ' + rgba(frame.color1) + ', ' + rgba(frame.color2) + ')'
		: 'none';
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
