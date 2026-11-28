// xfdesktop src/xfdesktop-backdrop-media.c, 37729c473382ac6bd406b5e0742d7558060e7d43.
// Copyright(c) 2025 The Xfce Development Team
// SPDX-License-Identifier: GPL-2.0-or-later
// The video media kind exists only under ENABLE_VIDEO_BACKDROP, which the
// wasm build leaves out (-Dvideo-backdrop=false), so only image media exist.
import { GObject } from '../../../vgtk/object.ts';
import { gReturnIfFailWarning } from './types.ts';

/**
 * cairo_image_surface_t equivalent: CAIRO_FORMAT_ARGB32 (premultiplied) or
 * CAIRO_FORMAT_RGB24, with the four bytes of each pixel stored in R, G, B, A
 * order instead of cairo's native-endian 0xAARRGGBB word. RGB24 stores 255
 * in the unused byte. Structured-clonable, so the view can paint it as is.
 */
export interface CairoImageSurface {
	format: 'argb32' | 'rgb24';
	width: number;
	height: number;
	data: Uint8ClampedArray<ArrayBuffer>;
}

export enum XfdesktopBackdropMediaKind {
	Image = 0,
	Video = 1,
}

export class XfdesktopBackdropMedia extends GObject {
	kind = XfdesktopBackdropMediaKind.Image;
	imageData: { surface: CairoImageSurface | null } = { surface: null };

	// xfdesktop-backdrop-media.c xfdesktop_backdrop_media_class_init
	// xfdesktop-backdrop-media.c xfdesktop_backdrop_media_init
	constructor() {
		super();
	}

	// xfdesktop-backdrop-media.c xfdesktop_backdrop_media_finalize
	override dispose(): void {
		switch (this.kind) {
			case XfdesktopBackdropMediaKind.Image:
				// cairo_surface_destroy: drop this media's reference
				this.imageData.surface = null;
				break;
			// XFDESKTOP_BACKDROP_MEDIA_KIND_VIDEO: ENABLE_VIDEO_BACKDROP only
		}
		super.dispose();
	}

	// xfdesktop-backdrop-media.c xfdesktop_backdrop_media_new_from_image
	static newFromImage(image: CairoImageSurface): XfdesktopBackdropMedia {
		const bmedia = new XfdesktopBackdropMedia();
		bmedia.kind = XfdesktopBackdropMediaKind.Image;
		bmedia.imageData.surface = image;
		return bmedia;
	}

	// xfdesktop-backdrop-media.c xfdesktop_backdrop_media_get_kind
	getKind(): XfdesktopBackdropMediaKind {
		return this.kind;
	}

	// xfdesktop-backdrop-media.c xfdesktop_backdrop_media_get_image_surface
	getImageSurface(): CairoImageSurface | null {
		if (this.kind !== XfdesktopBackdropMediaKind.Image) {
			gReturnIfFailWarning('xfdesktop_backdrop_media_get_image_surface', 'bmedia->kind == XFDESKTOP_BACKDROP_MEDIA_KIND_IMAGE');
			return null;
		}
		return this.imageData.surface;
	}

	// xfdesktop-backdrop-media.c xfdesktop_backdrop_media_equal
	static equal(a: XfdesktopBackdropMedia | null, b: XfdesktopBackdropMedia | null): boolean {
		if (a === null && b === null) {
			return true;
		}

		if (a === null || b === null) {
			return false;
		}

		const akind = a.getKind();
		const bkind = b.getKind();
		if (akind !== bkind) {
			return false;
		}

		switch (akind) {
			case XfdesktopBackdropMediaKind.Image:
				return a.imageData.surface === b.imageData.surface;
			// XFDESKTOP_BACKDROP_MEDIA_KIND_VIDEO: ENABLE_VIDEO_BACKDROP only
		}

		gReturnIfFailWarning('xfdesktop_backdrop_media_equal', 'reached');
		return false;
	}
}
