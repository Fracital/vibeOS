// xfce4-panel e801d6e2, plugins/systray/sn-icon-box.c, icon loading half.
// Copyright (c) 2017 Viktor Odintsev <ninetls@xfce.org>. GPL-2.0-or-later.
// GtkIconTheme lookups and pixbuf scaling need the worker icon service, so
// sn_icon_box_icon_changed runs here and the view only shows the result.
import type { FileSystem, IconLookup } from '../../../../vgtk/platform/types.ts';
import type { SnConfig } from './sn-config.ts';
import type { SnItem, SnPixbuf } from './sn-item.ts';

// what gtk_image_set_from_surface leaves on one GtkImage: a URL at the
// logical size, or nothing after gtk_image_clear
export interface SnIconImage { url: string; size: number; symbolic: boolean }
export interface SnIconBoxState { icon: SnIconImage | null; overlay: SnIconImage | null }

export interface SnIconServices { icons: IconLookup; fs?: FileSystem }

// gtk_icon_theme_new () + gtk_icon_theme_prepend_search_path (theme_path):
// the default search path with the item's directory in front. The icon
// service has no extra search path, so the item directory is searched for
// unthemed icons and its hicolor subdirectories before the regular lookup.
export interface SnIconThemeFromPath { path: string }

function bytesToBase64(bytes: Uint8Array): string {
	let text = '';
	for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(text);
}

async function lookupInPath(services: SnIconServices, theme: SnIconThemeFromPath, iconName: string, iconSize: number, scale: number, preferSymbolic: boolean) {
	const names = preferSymbolic && !iconName.endsWith('-symbolic') ? [iconName + '-symbolic', iconName] : [iconName];
	const candidates: string[] = [];
	for (const name of names) for (const ext of ['png', 'svg', 'xpm']) candidates.push(theme.path + '/' + name + '.' + ext);
	if (services.fs) {
		const hicolor = theme.path + '/hicolor';
		try {
			const sizes = await services.fs.readDir(hicolor);
			const wanted = String(iconSize * scale) + 'x' + String(iconSize * scale);
			const ordered = [...sizes.filter(s => s === wanted), ...sizes.filter(s => s === 'scalable'), ...sizes.filter(s => s !== wanted && s !== 'scalable')];
			for (const size of ordered) {
				let contexts: string[] = [];
				try { contexts = await services.fs.readDir(hicolor + '/' + size); } catch {}
				for (const context of contexts) for (const name of names) for (const ext of ['png', 'svg'])
					candidates.push(hicolor + '/' + size + '/' + context + '/' + name + '.' + ext);
			}
		} catch {}
	}
	for (const path of candidates) {
		const result = await services.icons.lookup(path, iconSize, scale).catch(() => undefined);
		if (result) return result;
	}
	return undefined;
}

// sn_icon_box_load_icon: GTK_ICON_LOOKUP_FORCE_SIZE, plus FORCE_SYMBOLIC
// when symbolic icons are requested
export async function snIconBoxLoadIcon(services: SnIconServices, iconTheme: SnIconThemeFromPath | null, iconName: string, iconSize: number, scale: number, preferSymbolic: boolean): Promise<SnIconImage | null> {
	const info = iconTheme !== null
		? await lookupInPath(services, iconTheme, iconName, iconSize, scale, preferSymbolic)
		: await services.icons.lookup(iconName, iconSize, scale, {symbolic: preferSymbolic}).catch(() => undefined);
	if (info === undefined) return null;
	return {url: info.url, size: iconSize, symbolic: info.symbolic};
}

// gdk_pixbuf_scale_simple (GDK_INTERP_BILINEAR) when the pixbuf is larger
// than the icon or smaller in both directions, then a cairo surface with
// the widget scale factor
export async function snIconBoxPixbufImage(pixbuf: SnPixbuf, iconSize: number, scale: number): Promise<SnIconImage> {
	// loaded on first use: the vgtk theme modules use bundler style
	// extensionless imports, which the Node unit tests cannot resolve
	const [{scalePixbuf}, {encodePixbufPng}] = await Promise.all([
		import('../../../../vgtk/theme/pixops.ts'), import('../../../../vgtk/theme/pixbufPng.ts')]);
	let width = pixbuf.width, height = pixbuf.height;
	let work = {width, height, data: pixbuf.data, hasAlpha: true};
	const size = iconSize * scale;
	if (width > size || height > size || (width < size && height < size)) {
		// scale pixbuf
		if (height < width) {
			height = Math.trunc(size * height / width);
			width = size;
		} else {
			width = Math.trunc(size * width / height);
			height = size;
		}
		work = {...scalePixbuf(work, Math.max(1, width), Math.max(1, height), 'bilinear'), hasAlpha: true};
	}
	const png = await encodePixbufPng(work);
	return {url: 'data:image/png;base64,' + bytesToBase64(png), size: iconSize, symbolic: false};
}

export async function snIconBoxApplyIcon(services: SnIconServices, iconTheme: SnIconThemeFromPath | null, iconName: string | null,
	iconPixbuf: SnPixbuf | null, iconSize: number, scale: number, preferSymbolic: boolean): Promise<SnIconImage | null> {
	let work: SnIconImage | null = null;
	let workIconName: string | null = null;
	// gtk_image_clear happens before anything else
	if (iconName !== null) {
		if (iconName[0] === '/') {
			// it's a path to file
			work = await services.icons.lookup(iconName, iconSize, scale).then(r => r ? {url: r.url, size: iconSize, symbolic: r.symbolic} : null, () => null);
			if (work === null) {
				// try to extract icon name from path
				const s1 = iconName.lastIndexOf('/');
				const s2 = iconName.lastIndexOf('.');
				// a "." before the last "/" makes the g_strndup length wrap,
				// which copies the whole remainder
				workIconName = s2 > s1 ? iconName.slice(s1 + 1, s2) : iconName.slice(s1 + 1);
			}
		} else workIconName = iconName;
		if (work === null && workIconName !== null && iconTheme !== null)
			work = await snIconBoxLoadIcon(services, iconTheme, workIconName, iconSize, scale, preferSymbolic);
		if (work === null && workIconName !== null)
			work = await snIconBoxLoadIcon(services, null, workIconName, iconSize, scale, preferSymbolic);
	}
	if (work === null && iconPixbuf !== null) return snIconBoxPixbufImage(iconPixbuf, iconSize, scale);
	return work;
}

export async function snIconBoxIconChanged(services: SnIconServices, config: SnConfig, item: SnItem, scale: number, previous: SnIconBoxState): Promise<SnIconBoxState> {
	const iconSize = config.getDimensions().iconSize;
	const symbolicIcons = config.getSymbolicIcons();
	const icon = item.getIcon();
	const iconThemeFromPath = icon.themePath !== null ? {path: icon.themePath} : null;
	if (iconSize > 0) {
		return {
			icon: await snIconBoxApplyIcon(services, iconThemeFromPath, icon.iconName, icon.iconPixbuf, iconSize, scale, symbolicIcons),
			overlay: await snIconBoxApplyIcon(services, iconThemeFromPath, icon.overlayIconName, icon.overlayIconPixbuf, iconSize, scale, symbolicIcons),
		};
	}
	return previous;
}
