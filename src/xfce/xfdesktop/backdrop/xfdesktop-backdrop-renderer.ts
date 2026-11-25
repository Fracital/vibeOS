// xfdesktop src/xfdesktop-backdrop-renderer.c, 37729c473382ac6bd406b5e0742d7558060e7d43.
// Copyright (c) 2004,2024 Brian Tarricone, <brian@tarricone.org>
// Copyright (C) 2002-2003 Jasper Huijsmans (huysmans@users.sourceforge.net)
// Copyright (C) 2003 Benedikt Meurer <benedikt.meurer@unix-ag.uni-siegen.de>
// SPDX-License-Identifier: GPL-2.0-or-later
// Partial port: loader_closed_cb placement and loader_size_prepared_cb sizing.
// Deferred: image decoding and cancellation.
// Browser CSS performs the final image composition instead of GdkPixbuf.
import { ColorStyle, ImageStyle, type Rgba } from './types.ts';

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

// fast_pow, decode_gamma and encode_gamma from the upstream renderer. Use an
// explicit little-endian view so the IEEE high word matches wasm32.
function fastPow(a: number, b: number): number {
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
