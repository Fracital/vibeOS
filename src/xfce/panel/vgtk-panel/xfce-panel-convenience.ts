// xfce4-panel e801d6e2, libxfce4panel/xfce-panel-convenience.c.
// Copyright (C) 2006-2010 Nick Schermer <nick@xfce.org>.
// LGPL-2.1-or-later. Worker side: channel name and pixbuf lookup. The GTK
// button constructors and the GtkImage setter are in
// xfce-panel-convenience.view.ts.
import { XfceResourceType, xfceResourceLookup, type ResourceServices } from './xfce-resource.ts';

// xfce_panel_get_channel_name; the static cache is per environment here
export function xfcePanelGetChannelName(env: Readonly<Record<string, string>> = {}): string {
	return env.XFCE_PANEL_CHANNEL_NAME ?? 'xfce4-panel';
}

// A loaded GdkPixbuf: a browser-readable URL plus the pixel size when known.
// width/height are device pixels (dest size times scale), as in GDK.
export interface PanelPixbufSource {
	url: string;
	path: string;
	width?: number;
	height?: number;
	releaseId?: string;
}

export interface PixbufServices extends ResourceServices {
	icons: {
		lookup(name: string, size: number, scale?: number, options?: { symbolic?: boolean; gicon?: boolean }): Promise<{ path: string; url: string; size: number; scale: number } | undefined>;
	};
	fs: ResourceServices['fs'] & {
		readFile(path: string): Promise<Uint8Array>;
		openUrl(path: string): Promise<{ url: string; releaseId: string }>;
	};
}

// gdk_pixbuf_new_from_file needs the pixel size for the scaling step; PNG
// carries it in IHDR. Other formats keep it unknown and are not scaled.
async function pixbufNewFromFile(services: PixbufServices, path: string): Promise<PanelPixbufSource | null> {
	try {
		const bytes = await services.fs.readFile(path);
		const opened = await services.fs.openUrl(path);
		const pixbuf: PanelPixbufSource = { url: opened.url, path, releaseId: opened.releaseId };
		const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
		if (bytes.length >= 24 && png.every((byte, i) => bytes[i] === byte)) {
			const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
			pixbuf.width = view.getUint32(16);
			pixbuf.height = view.getUint32(20);
		}
		return pixbuf;
	} catch {
		return null;
	}
}

// rint rounds half to even
function rint(value: number): number {
	const floor = Math.floor(value);
	if (value - floor !== 0.5) return Math.round(value);
	return floor % 2 === 0 ? floor : floor + 1;
}

// the scaling step of xfce_panel_pixbuf_from_source_at_size_and_scale:
// shrink a source larger than dest * scale, keeping the aspect ratio
export function xfcePanelPixbufScaledSize(srcW: number, srcH: number, destWidth: number, destHeight: number, scale: number): { width: number; height: number } {
	let width = destWidth * scale;
	let height = destHeight * scale;
	if (srcW > width || srcH > height) {
		// calculate the new dimensions
		const ratio = Math.min(width / srcW, height / srcH);
		width = rint(srcW * ratio);
		height = rint(srcH * ratio);
		return { width: Math.max(width, 1), height: Math.max(height, 1) };
	}
	return { width: srcW, height: srcH };
}

// xfce_panel_pixbuf_from_source_at_size_and_scale. A GtkStyleContext
// (symbolic recoloring) is passed as symbolic: true. A theme hit whose load
// fails cannot happen through IconLookup, so the "name.png" and pixmaps
// fallbacks run only when the lookup result cannot be opened.
export async function xfcePanelPixbufFromSourceAtSizeAndScale(services: PixbufServices, source: string, destWidth: number, destHeight: number, scale: number, symbolic = false): Promise<PanelPixbufSource | null> {
	if (destWidth <= 0 || destHeight <= 0) return null;
	const size = Math.min(destWidth, destHeight);
	let pixbuf: PanelPixbufSource | null = null;

	if (source.startsWith('/')) {
		pixbuf = await pixbufNewFromFile(services, source);
		if (pixbuf === null) console.warn('Failed to load image "' + source + '"');
	} else {
		// try to load from the icon theme
		const info = await services.icons.lookup(source, size, scale, symbolic ? { symbolic: true } : undefined);
		if (info !== undefined) {
			pixbuf = info.url ? { url: info.url, path: info.path, width: info.size * info.scale, height: info.size * info.scale } : null;
			if (pixbuf === null) {
				// try to lookup names like application.png in the theme
				const p = source.lastIndexOf('.');
				if (p >= 0) {
					const named = await services.icons.lookup(source.slice(0, p), size, scale);
					if (named?.url) pixbuf = { url: named.url, path: named.path, width: named.size * named.scale, height: named.size * named.scale };
				}

				// maybe they point to a file in the pixbufs folder
				if (pixbuf === null) {
					const name = await xfceResourceLookup(services, XfceResourceType.Data, 'pixmaps/' + source);
					if (name !== null) pixbuf = await pixbufNewFromFile(services, name);
				}
			}
		}
	}

	if (pixbuf === null) {
		// bit ugly as a fallback, but in most cases better then no icon
		const missing = await services.icons.lookup('image-missing', size, scale);
		if (missing?.url) pixbuf = { url: missing.url, path: missing.path, width: missing.size * missing.scale, height: missing.size * missing.scale };
	}

	// scale the pixbuf if required
	if (pixbuf !== null && pixbuf.width !== undefined && pixbuf.height !== undefined) {
		const scaled = xfcePanelPixbufScaledSize(pixbuf.width, pixbuf.height, destWidth, destHeight, scale);
		pixbuf.width = scaled.width;
		pixbuf.height = scaled.height;
	}

	return pixbuf;
}

// xfce_panel_pixbuf_from_source_at_size
export function xfcePanelPixbufFromSourceAtSize(services: PixbufServices, source: string, destWidth: number, destHeight: number): Promise<PanelPixbufSource | null> {
	return xfcePanelPixbufFromSourceAtSizeAndScale(services, source, destWidth, destHeight, 1);
}

// xfce_panel_pixbuf_from_source
export function xfcePanelPixbufFromSource(services: PixbufServices, source: string, size: number): Promise<PanelPixbufSource | null> {
	return xfcePanelPixbufFromSourceAtSize(services, source, size, size);
}
