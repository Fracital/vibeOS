// CSS presentation for GDK's named cursors. Custom images arrive as actual
// device pixels on the Broadway C op and are presented by broadway.js.
import { assetUrl } from './types';
import { xfconf } from './xfconf';
import type { CursorThemeName } from './xfconf';
import { getPackedCursorStyle, normalizeCursorThemeId } from './cursorTheme';
import { cursorPng, readXcursor, resizeCursor } from './xcursor';

const names = new Set([
	'auto', 'default', 'none', 'context-menu', 'help', 'pointer', 'progress', 'wait',
	'cell', 'crosshair', 'text', 'vertical-text', 'alias', 'copy', 'move', 'no-drop',
	'not-allowed', 'grab', 'grabbing', 'all-scroll', 'col-resize', 'row-resize',
	'n-resize', 'e-resize', 's-resize', 'w-resize', 'ne-resize', 'nw-resize',
	'se-resize', 'sw-resize', 'ew-resize', 'ns-resize', 'nesw-resize', 'nwse-resize',
	'zoom-in', 'zoom-out',
]);
const aliases: Readonly<Record<string, string>> = {
	left_ptr: 'default', top_left_arrow: 'default', arrow: 'default', xterm: 'text',
	ibeam: 'text', hand1: 'pointer', hand2: 'pointer', pointing_hand: 'pointer',
	watch: 'wait', left_ptr_watch: 'progress', 'half-busy': 'progress', fleur: 'move',
	cross: 'crosshair', crossed_circle: 'not-allowed', forbidden: 'not-allowed',
	not_allowed: 'not-allowed', no_drop: 'no-drop', dnd_no_drop: 'no-drop',
	'dnd-none': 'no-drop', 'dnd-move': 'move', 'dnd-copy': 'copy', 'dnd-link': 'alias',
	question_arrow: 'help', left_ptr_help: 'help', whats_this: 'help',
	openhand: 'grab', closedhand: 'grabbing',
	sb_h_double_arrow: 'ew-resize', h_double_arrow: 'ew-resize',
	sb_v_double_arrow: 'ns-resize', v_double_arrow: 'ns-resize',
	top_side: 'n-resize', bottom_side: 's-resize', left_side: 'w-resize', right_side: 'e-resize',
	top_left_corner: 'nw-resize', top_right_corner: 'ne-resize',
	bottom_left_corner: 'sw-resize', bottom_right_corner: 'se-resize',
	size_hor: 'ew-resize', size_ver: 'ns-resize', size_bdiag: 'nesw-resize', size_fdiag: 'nwse-resize',
	size_all: 'move', split_h: 'col-resize', split_v: 'row-resize', pencil: 'crosshair',
};
export const cssCursorName = (name: string): string => {
	const css = Object.hasOwn(aliases, name) ? aliases[name] : name;
	return names.has(css) ? css : 'default';
};

const kittydogNames = new Set(['all-scroll', 'bottom_left_corner', 'bottom_right_corner', 'bottom_side', 'circle', 'closedhand', 'col-resize', 'cross', 'crossed_circle', 'crosshair', 'default', 'dnd-move', 'dnd-none', 'dnd_no_drop', 'down-arrow', 'draft', 'e-resize', 'ew-resize', 'fleur', 'forbidden', 'grab', 'grabbing', 'h_double_arrow', 'half-busy', 'hand1', 'hand2', 'help', 'ibeam', 'left-arrow', 'left_ptr', 'left_ptr_help', 'left_ptr_watch', 'left_side', 'move', 'n-resize', 'ne-resize', 'nesw-resize', 'no_drop', 'not_allowed', 'ns-resize', 'nw-resize', 'nwse-resize', 'openhand', 'pencil', 'pirate', 'pointer', 'pointing_hand', 'progress', 'question_arrow', 'right-arrow', 'right_side', 'row-resize', 's-resize', 'sb_h_double_arrow', 'sb_v_double_arrow', 'se-resize', 'size-bdiag', 'size-fdiag', 'size-hor', 'size-ver', 'size_all', 'size_bdiag', 'size_fdiag', 'size_hor', 'size_ver', 'split_h', 'split_v', 'sw-resize', 'text', 'top_left_arrow', 'top_left_corner', 'top_right_corner', 'top_side', 'up_arrow', 'v_double_arrow', 'w-resize', 'wait', 'watch', 'whats_this', 'xterm']);
const tangoFiles: Readonly<Record<string, string>> = {
	default: 'pointer', pointer: 'link', text: 'text', crosshair: 'cross', help: 'help',
	move: 'move', grab: 'move', grabbing: 'move', 'all-scroll': 'move', 'not-allowed': 'unavailable',
	'n-resize': 'vert', 's-resize': 'vert', 'e-resize': 'horz', 'w-resize': 'horz',
	'ew-resize': 'horz', 'ns-resize': 'vert', 'col-resize': 'horz', 'row-resize': 'vert',
	'ne-resize': 'dgn2', 'sw-resize': 'dgn2', 'nw-resize': 'dgn1', 'se-resize': 'dgn1',
	'nesw-resize': 'dgn2', 'nwse-resize': 'dgn1',
};
type Hotspots = Record<string, readonly [number, number]>;
const tangoHotspots: Hotspots = {
	pointer: [3, 4], link: [6, 2], text: [11, 12], move: [11, 11], help: [3, 4],
	horz: [11, 11], vert: [11, 11], dgn1: [11, 11], dgn2: [11, 11],
	cross: [11, 11], unavailable: [11, 11], pen: [3, 19],
};

export interface GtkCursorSettings {
	theme: CursorThemeName;
	size: number;
	scale: number;
}
export const gtkCursorSettings = (): GtkCursorSettings => ({
	theme: xfconf.getProperty('xsettings', '/Gtk/CursorThemeName'),
	size: xfconf.getProperty('xsettings', '/Gtk/CursorThemeSize'),
	scale: Math.min(2, Math.max(1, Math.round(window.devicePixelRatio || 1))),
});

const loadImage = (url: string): Promise<HTMLImageElement> => new Promise((resolve, reject) => {
	const image = new Image();
	image.onload = () => resolve(image);
	image.onerror = () => reject(Error('Cannot load cursor image'));
	image.src = url;
});

const cache = new Map<string, Promise<string>>();
const imageStyle = async (
	theme: 'kittydog' | 'tango',
	file: string,
	size: number,
	scale: number,
	fallback: string,
): Promise<string> => {
	const pixels = Math.min(128, Math.max(1, Math.round(size * scale)));
	let png: string;
	let width: number, height: number, x: number, y: number;
	if (theme === 'kittydog') {
		const response = await fetch(assetUrl('/cursors/kittydog/cursors/' + file));
		if (!response.ok) throw new Error('Cannot load Xcursor');
		const image = resizeCursor(readXcursor(await response.arrayBuffer(), pixels), pixels);
		png = await cursorPng(image);
		width = image.width;
		height = image.height;
		x = Math.round(image.xhot / scale);
		y = Math.round(image.yhot / scale);
	} else {
		const image = await loadImage(assetUrl('/cursors/tango/' + file + '.png'));
		const hotspot = tangoHotspots[file];
		if (!hotspot) return fallback;
		const canvas = document.createElement('canvas');
		canvas.width = width = pixels;
		canvas.height = height = pixels;
		const ctx = canvas.getContext('2d');
		if (!ctx) return fallback;
		ctx.imageSmoothingEnabled = false;
		ctx.drawImage(image, 0, 0, width, height);
		png = canvas.toDataURL('image/png');
		x = Math.round(hotspot[0] * size / image.naturalWidth);
		y = Math.round(hotspot[1] * size / image.naturalHeight);
	}
	const logicalWidth = Math.max(1, Math.round(width / scale));
	const logicalHeight = Math.max(1, Math.round(height / scale));
	x = Math.min(logicalWidth - 1, x);
	y = Math.min(logicalHeight - 1, y);
	const quoted = 'url(' + JSON.stringify(png) + ')';
	const density = 'image-set(' + quoted + ' ' + scale + 'x) ' + x + ' ' + y + ', ' + fallback;
	if (scale === 1) return quoted + ' ' + x + ' ' + y + ', ' + fallback;
	if (CSS.supports('cursor', density)) return density;
	// Preserve the device raster in an SVG with logical dimensions when
	// cursor image-set is unsupported by the browser.
	const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + logicalWidth +
		'" height="' + logicalHeight + '" viewBox="0 0 ' + width + ' ' + height +
		'"><image width="' + width + '" height="' + height + '" href="' + png + '"/></svg>';
	return 'url(' + JSON.stringify('data:image/svg+xml,' + encodeURIComponent(svg)) + ') ' + x + ' ' + y + ', ' + fallback;
};

export const themedGtkCursor = (name: string, settings: GtkCursorSettings): Promise<string> => {
	const fallback = cssCursorName(name);
	const {theme, size, scale} = settings;
	if (theme === 'system' || theme === 'Default' || theme === 'default' || fallback === 'none') return Promise.resolve(fallback);
	if (theme !== 'kittydog' && theme !== 'tango') {
		return getPackedCursorStyle(normalizeCursorThemeId(theme), fallback, size, fallback);
	}
	const file = theme === 'kittydog'
		? kittydogNames.has(name) ? name : kittydogNames.has(fallback) ? fallback : undefined
		: tangoFiles[fallback];
	if (!file) return Promise.resolve(fallback);
	const key = [theme, file, size, scale, fallback].join(':');
	let pending = cache.get(key);
	if (!pending) {
		pending = imageStyle(theme, file, size, scale, fallback).catch(() => {
			cache.delete(key);
			return fallback;
		});
		cache.set(key, pending);
	}
	return pending;
};
