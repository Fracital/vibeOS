// xfdesktop src/xfdesktop-backdrop-renderer.c, 37729c473382ac6bd406b5e0742d7558060e7d43.
// Copyright (c) 2004,2024 Brian Tarricone, <brian@tarricone.org>
// Copyright (C) 2002-2003 Jasper Huijsmans (huysmans@users.sourceforge.net)
// Copyright (C) 2003 Benedikt Meurer <benedikt.meurer@unix-ag.uni-siegen.de>
// SPDX-License-Identifier: GPL-2.0-or-later
// Partial port: loader_closed_cb placement and loader_size_prepared_cb sizing.
// Deferred: image decoding, cancellation and pixel-exact dithered gradients.
// Browser CSS performs the final image composition instead of GdkPixbuf.
import { ImageStyle } from './types.ts';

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
