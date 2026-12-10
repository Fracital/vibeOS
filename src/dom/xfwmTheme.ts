// xfwm4 theme engine for the DOM window manager. Pixmap themes (themerc plus part images) are
// rendered with the semantics of xfwm4 4.20 src/settings.c loadTheme, src/frame.c
// frameCreateTitlePixmap and frameDrawWin, and src/client.c clientGetButtonPixmap. The vendored
// Arc themes live in themes/arc/ (GPL-3.0, see themes/arc/SOURCE). The vibeOS themes
// (Default, Dark, Light) stay CSS themes in desktop.css and xfceLayout.css.
import { xfconf, xfconfDefaults, xfwmPackedThemeNames, xfwmThemeNames, validButtonLayout } from './xfconf';
import type { XfwmThemeName } from './xfconf';
import { parseFontName } from './gtkTheme';
import { assetUrl } from './types';
import './xfwmTheme.css';

export interface XfwmThemeInfo {
	name: XfwmThemeName;
	directory: string | null;
	assets: string | null;
	packed?: boolean;
}
const arcAssets = '/themes/arc/xfwm4/assets.txt';
const packedBundleUrl = '/themes/xfwm4-themes.pack.gz';
// common/xfwm4/meson.build installs light/ for Arc and Arc-Lighter, dark/ for Arc-Dark and Arc-Darker.
const baseXfwmThemes: XfwmThemeInfo[] = [
	{ name: 'Default', directory: null, assets: null },
	{ name: 'Arc', directory: '/themes/arc/xfwm4/light', assets: arcAssets },
	{ name: 'Arc-Dark', directory: '/themes/arc/xfwm4/dark', assets: arcAssets },
	{ name: 'Arc-Dark-solid', directory: '/themes/arc/xfwm4/dark', assets: arcAssets },
	{ name: 'Arc-Darker', directory: '/themes/arc/xfwm4/dark', assets: arcAssets },
	{ name: 'Arc-Darker-solid', directory: '/themes/arc/xfwm4/dark', assets: arcAssets },
	{ name: 'Arc-Lighter', directory: '/themes/arc/xfwm4/light', assets: arcAssets },
	{ name: 'Dark', directory: null, assets: null },
	{ name: 'Light', directory: null, assets: null },
	...xfwmPackedThemeNames.map((name): XfwmThemeInfo => ({ name, directory: null, assets: null, packed: true })),
];
export const xfwmThemes: XfwmThemeInfo[] = [
	baseXfwmThemes[0],
	...baseXfwmThemes.slice(1).sort((a, b) => a.name.localeCompare(b.name)),
];
if (xfwmThemes.length !== xfwmThemeNames.length) throw new Error('xfwm4 theme list out of sync');

interface Pixmap {
	url: string;
	width: number;
	height: number;
}
export interface XfwmCornerRadii {
	tl: number;
	tr: number;
	br: number;
	bl: number;
}
export interface LoadedXfwmTheme {
	name: XfwmThemeName;
	rc: Map<string, string>;
	images: Map<string, Pixmap>;
	radii: XfwmCornerRadii;
}
type ButtonName = 'menu' | 'stick' | 'shade' | 'hide' | 'maximize' | 'close';
const buttonLetters: Record<string, ButtonName> = {
	O: 'menu',
	T: 'stick',
	S: 'shade',
	H: 'hide',
	M: 'maximize',
	C: 'close',
};
const buttonSelectors: Record<ButtonName, string> = {
	menu: '.vo-title-icon',
	stick: '.vo-window-stick',
	shade: '.vo-window-shade',
	hide: '.vo-window-minimize',
	maximize: '.vo-window-maximize',
	close: '.vo-window-close',
};
const partNames = ['top-left', 'title-1', 'title-2', 'title-3', 'title-4', 'title-5', 'top-right'] as const;
const sideNames = ['left', 'right', 'bottom', 'bottom-left', 'bottom-right'] as const;
// The vibeOS button layout the original CSS titlebar was drawn for.
const defaultLayout = 'O|HMC';

const parseThemerc = (text: string): Map<string, string> => {
	const rc = new Map<string, string>();
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line || line.startsWith('#')) continue;
		const split = line.indexOf('=');
		if (split < 1) continue;
		rc.set(line.slice(0, split).trim().toLowerCase(), line.slice(split + 1).trim());
	}
	return rc;
};
const preloadedButtonUrls = new Set<string>();
const preloadedButtonImages: HTMLImageElement[] = [];
const preloadButtonUrl = (url: string): void => {
	if (typeof Image === 'undefined' || preloadedButtonUrls.has(url)) return;
	preloadedButtonUrls.add(url);
	const image = new Image();
	image.src = url;
	// Retain the decoded bitmap so the first :hover or :active swap paints without flicker.
	if (typeof image.decode === 'function') void image.decode().catch(() => {});
	preloadedButtonImages.push(image);
};
const cssButtonAssets = [
	'/tango/window/min_idle.png',
	'/tango/window/min_hover.png',
	'/tango/window/min_press.png',
	'/tango/window/max_idle.png',
	'/tango/window/max_hover.png',
	'/tango/window/max_press.png',
	'/tango/window/close_idle.png',
	'/tango/window/close_hover.png',
	'/tango/window/close_press.png',
	'/tango/actions/16/go-up.png',
	'/tango/actions/16/go-down.png',
	'/tango/emblems/16/emblem-favorite.png',
] as const;
const buttonNames: readonly ButtonName[] = ['menu', 'stick', 'shade', 'hide', 'maximize', 'close'];
const buttonStates = ['active', 'inactive', 'prelight', 'pressed'] as const;
const preloadThemeButtons = (loaded: LoadedXfwmTheme | null): void => {
	if (!loaded) {
		for (const path of cssButtonAssets) preloadButtonUrl(assetUrl(path));
		return;
	}
	for (const name of buttonNames) {
		for (const state of buttonStates) {
			const regular = loaded.images.get(`${name}-${state}`)?.url;
			if (regular) preloadButtonUrl(regular);
			const toggled = loaded.images.get(`${name}-toggled-${state}`)?.url;
			if (toggled) preloadButtonUrl(toggled);
		}
	}
};

const detectCornerRadius = (pixmap: Pixmap | undefined, corner: 'tl' | 'tr' | 'bl' | 'br'): Promise<number> => {
	if (!pixmap || typeof document === 'undefined' || typeof Image === 'undefined') return Promise.resolve(0);
	const { width, height, url } = pixmap;
	if (width <= 0 || height <= 0) return Promise.resolve(0);
	return new Promise((resolve) => {
		const img = new Image();
		img.onload = () => {
			try {
				const canvas = document.createElement('canvas');
				canvas.width = width;
				canvas.height = height;
				const ctx = canvas.getContext('2d', { willReadFrequently: true });
				if (!ctx) {
					resolve(0);
					return;
				}
				ctx.drawImage(img, 0, 0);
				const data = ctx.getImageData(0, 0, width, height).data;
				const y = corner === 'tl' || corner === 'tr' ? 0 : height - 1;
				const fromLeft = corner === 'tl' || corner === 'bl';
				const limit = Math.min(width, height);
				let radius = 0;
				for (let i = 0; i < limit; i++) {
					const x = fromLeft ? i : width - 1 - i;
					const alpha = data[(y * width + x) * 4 + 3];
					if (alpha < 128) radius++;
					else break;
				}
				resolve(radius);
			} catch {
				resolve(0);
			}
		};
		img.onerror = () => resolve(0);
		img.src = url;
	});
};
const detectThemeRadii = async (images: Map<string, Pixmap>): Promise<XfwmCornerRadii> => {
	const [tl, tr, br, bl] = await Promise.all([
		detectCornerRadius(images.get('top-left-active'), 'tl'),
		detectCornerRadius(images.get('top-right-active'), 'tr'),
		detectCornerRadius(images.get('bottom-right-active'), 'br'),
		detectCornerRadius(images.get('bottom-left-active'), 'bl'),
	]);
	return { tl, tr, br, bl };
};

const loadImage = (url: string): Promise<Pixmap | null> =>
	new Promise((resolve) => {
		const image = new Image();
		image.onload = () => resolve({ url, width: image.naturalWidth, height: image.naturalHeight });
		image.onerror = () => resolve(null);
		image.src = url;
	});
const cache = new Map<XfwmThemeName, Promise<LoadedXfwmTheme | null>>();

interface PackedThemeEntry {
	rc: string;
	images: Record<string, [number, number, number, number]>;
}
interface PackedThemeBundle {
	themes: Record<string, PackedThemeEntry>;
	payload: Uint8Array;
	urls: Map<string, string>;
}
let packedBundlePromise: Promise<PackedThemeBundle> | null = null;
const loadPackedBundle = (): Promise<PackedThemeBundle> => {
	if (!packedBundlePromise) {
		packedBundlePromise = (async () => {
			const response = await fetch(assetUrl(packedBundleUrl));
			if (!response.ok) throw new Error('xfwm4 theme pack HTTP ' + response.status);
			const compressed = await response.arrayBuffer();
			let raw: Uint8Array;
			if (typeof DecompressionStream === 'function') {
				const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip'));
				raw = new Uint8Array(await new Response(stream).arrayBuffer());
			} else {
				throw new Error('DecompressionStream is required to load packed xfwm4 themes');
			}
			const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
			const headerLen = view.getUint32(0, true);
			const headerText = new TextDecoder().decode(raw.subarray(4, 4 + headerLen));
			const header = JSON.parse(headerText) as { themes: Record<string, PackedThemeEntry> };
			const payload = raw.subarray(4 + headerLen);
			return { themes: header.themes, payload, urls: new Map<string, string>() };
		})().catch((error) => {
			packedBundlePromise = null;
			throw error;
		});
	}
	return packedBundlePromise;
};

// Read themerc and every image named in the theme's asset list, like loadTheme.
export const loadXfwmTheme = (name: XfwmThemeName): Promise<LoadedXfwmTheme | null> => {
	const info = xfwmThemes.find((theme) => theme.name === name);
	if (!info || (!info.packed && (!info.directory || !info.assets))) return Promise.resolve(null);
	let pending = cache.get(name);
	if (!pending) {
		if (info.packed) {
			pending = (async () => {
				try {
					const bundle = await loadPackedBundle();
					const entry = bundle.themes[name];
					if (!entry) throw new Error('xfwm4 theme missing from pack: ' + name);
					const rc = parseThemerc(entry.rc);
					const images = new Map<string, Pixmap>();
					for (const [part, [offset, length, width, height]] of Object.entries(entry.images)) {
						const key = `${offset}:${length}`;
						let url = bundle.urls.get(key);
						if (!url) {
							const slice = bundle.payload.subarray(offset, offset + length);
							url = URL.createObjectURL(new Blob([new Uint8Array(slice)], { type: 'image/png' }));
							bundle.urls.set(key, url);
						}
						images.set(part, { url, width, height });
					}
					if (!images.has('title-3-active')) throw new Error('xfwm4 theme has no title-3-active image');
					const radii = await detectThemeRadii(images);
					const loadedTheme: LoadedXfwmTheme = { name, rc, images, radii };
					preloadThemeButtons(loadedTheme);
					return loadedTheme;
				} catch (error) {
					console.error('xfwm4 theme ' + name, error);
					cache.delete(name);
					return null;
				}
			})();
		} else {
			const directory = info.directory!;
			const assets = info.assets!;
			pending = (async () => {
				try {
					const [rcResponse, listResponse] = await Promise.all([
						fetch(assetUrl(directory + '/themerc')),
						fetch(assetUrl(assets)),
					]);
					if (!rcResponse.ok || !listResponse.ok) throw new Error('xfwm4 theme files are missing');
					const rc = parseThemerc(await rcResponse.text());
					const names = (await listResponse.text()).split(/\s+/).filter((item) => /^[a-z0-9-]+$/.test(item));
					const loaded = await Promise.all(names.map((item) => loadImage(assetUrl(`${directory}/${item}.png`))));
					const images = new Map<string, Pixmap>();
					names.forEach((item, i) => {
						const image = loaded[i];
						if (image) images.set(item, image);
					});
					if (!images.has('title-3-active')) throw new Error('xfwm4 theme has no title-3-active image');
					const radii = await detectThemeRadii(images);
					const loadedTheme: LoadedXfwmTheme = { name, rc, images, radii };
					preloadThemeButtons(loadedTheme);
					return loadedTheme;
				} catch (error) {
					console.error('xfwm4 theme ' + name, error);
					cache.delete(name);
					return null;
				}
			})();
		}
		cache.set(name, pending);
	}
	return pending;
};

// xfwm4 loadSettings () reads its defaults file, then the xfwm4 channel, then
// the theme's themerc: a key the themerc sets wins over the channel, and the
// channel's value (/general/KEY) applies where the themerc has none
const channelOption = (key: string): unknown => (xfconf.getChannel('xfwm4') as Record<string, unknown>)['/general/' + key];
const rcInt = (theme: LoadedXfwmTheme, key: string, fallback = 0): number => {
	const value = Number.parseInt(theme.rc.get(key) ?? '', 10);
	if (Number.isFinite(value)) return value;
	const option = channelOption(key);
	return typeof option === 'number' ? option : fallback;
};
const rcBool = (theme: LoadedXfwmTheme, key: string, fallback: boolean): boolean => {
	const value = theme.rc.get(key);
	if (value != null) return value.toLowerCase() === 'true';
	const option = channelOption(key);
	return typeof option === 'boolean' ? option : fallback;
};
// getTitleShadow (xfwm4 src/settings.c): "true" and "under" draw one shadow below right;
// "frame" draws a 4-way outline; "false" or anything else draws none.
const rcShadow = (theme: LoadedXfwmTheme, key: string): 'none' | 'under' | 'frame' => {
	const option = channelOption(key);
	const value = (theme.rc.get(key) ?? (typeof option === 'string' ? option : 'false')).toLowerCase();
	if (value === 'frame') return 'frame';
	if (value === 'true' || value === 'under') return 'under';
	return 'none';
};
const rcColor = (theme: LoadedXfwmTheme, key: string, fallback: string): string => {
	const value = theme.rc.get(key) ?? '';
	return /^#[0-9a-f]{3,8}$/i.test(value) ? value : fallback;
};
// Whether the theme fixes these settings; xfwm4-settings then makes the controls insensitive.
export const xfwmThemeOverrides = async (name: XfwmThemeName): Promise<{ buttonLayout: boolean; titleAlignment: boolean }> => {
	const theme = await loadXfwmTheme(name);
	return { buttonLayout: !!theme?.rc.has('button_layout'), titleAlignment: !!theme?.rc.has('title_alignment') };
};
export const xfwmButtonImage = (theme: LoadedXfwmTheme | null, button: ButtonName): string | null =>
	theme?.images.get(`${button}-active`)?.url ?? null;

interface Decoration {
	parts: HTMLElement[];
	sides: HTMLElement[];
}
export interface XfwmEngine {
	current(): LoadedXfwmTheme | null;
	frameTop(): number;
	frameBottom(): number;
	relayout(window?: HTMLElement): void;
	dispose(): void;
}

// The native port worker loads xfwmTheme through main-chunk edges reached
// by every port.ts (stage-native.mjs bundles src/vgtk/platform/worker.ts with
// inlineDynamicImports:true, pulling every port and its vgtk statics into
// the worker). Workers have no document, so a top-level
// document.createElement('canvas') throws ReferenceError at module load and
// kills the session worker before loadRegistry's prepare() can reply (the
// 2026-12-01 train-6 cold-boot bug: state=legacy on every default run).
// Lazy-initialize the measure context on first use so the worker never
// touches document at load.
let measure: CanvasRenderingContext2D | null = null;
let measureReady = false;
const textWidth = (text: string, font: string): number => {
	if (!measureReady) {
		measureReady = true;
		if (typeof document !== 'undefined') measure = document.createElement('canvas').getContext('2d');
	}
	if (!measure) return text.length * 7;
	measure.font = font;
	return Math.ceil(measure.measureText(text).width);
};
const shadowCss = (kind: 'none' | 'under' | 'frame', color: string): string =>
	kind === 'none'
		? 'none'
		: kind === 'under'
			? `1px 1px 0 ${color}`
			: `-1px 0 0 ${color}, 1px 0 0 ${color}, 0 -1px 0 ${color}, 0 1px 0 ${color}`;

const themeOptions = new Set(['/general/button_layout', '/general/title_alignment', '/general/title_font']);

export const createXfwmEngine = (root: HTMLElement, layer: HTMLElement): XfwmEngine => {
	let theme: LoadedXfwmTheme | null = null;
	let requested: XfwmThemeName = xfconf.getProperty('xfwm4', '/general/theme');
	const decorations = new WeakMap<HTMLElement, Decoration>();
	const watched = new Set<HTMLElement>();
	const image = (name: string): Pixmap | undefined => theme?.images.get(name);
	const width = (name: string): number => image(name)?.width ?? 0;
	const height = (name: string): number => image(name)?.height ?? 0;
	// frameDecorationTop, Left, Right and Bottom use the active images.
	const decorationTop = (): number => height('title-3-active');
	const frameTop = (): number => (theme ? decorationTop() : 30);
	const frameBottom = (): number => (theme ? height('bottom-active') : 0);
	const layout = (): string => {
		const fixed = theme?.rc.get('button_layout');
		if (fixed && validButtonLayout(fixed)) return fixed;
		return xfconf.getProperty('xfwm4', '/general/button_layout');
	};
	const alignment = (): string => {
		const fixed = theme?.rc.get('title_alignment')?.toLowerCase();
		if (fixed === 'left' || fixed === 'right' || fixed === 'center') return fixed;
		const configured = xfconf.getProperty('xfwm4', '/general/title_alignment');
		if (theme && configured === xfconfDefaults.xfwm4['/general/title_alignment']) return 'center';
		return configured;
	};
	const titleFont = () => {
		if (requested === 'RedmondXP') {
			return {
				family: 'Trebuchet MS',
				cssFamily: '"Trebuchet MS", Tahoma, sans-serif',
				size: 10,
				weight: 700,
				italic: false,
				px: 13,
				css: '700 13px "Trebuchet MS", Tahoma, sans-serif',
			};
		}
		if (requested === 'Redmond') {
			return {
				family: 'Tahoma',
				cssFamily: 'Tahoma, "MS Sans Serif", sans-serif',
				size: 8,
				weight: 700,
				italic: false,
				px: 11,
				css: '700 11px Tahoma, "MS Sans Serif", sans-serif',
			};
		}
		const raw = xfconf.getProperty('xfwm4', '/general/title_font');
		const font = parseFontName(raw);
		const dpi = xfconf.getProperty('xsettings', '/Xft/DPI');
		// Standard Pango pt-to-px conversion across all themes and fonts so switching themes
		// or updating /general/title_font never jumps to a different font or scale.
		const px = Math.round(font.size * ((dpi > 0 ? dpi : 96) / 72) * 10) / 10;
		return { ...font, px, css: `${font.italic ? 'italic ' : ''}${font.weight} ${px}px ${font.cssFamily}` };
	};

	const applyRoot = (): void => {
		const font = titleFont();
		root.style.setProperty('--xfwm-title-family', font.cssFamily);
		root.style.setProperty('--xfwm-title-size', font.px + 'px');
		root.style.setProperty('--xfwm-title-weight', String(font.weight));
		root.style.setProperty('--xfwm-title-style', font.italic ? 'italic' : 'normal');
		root.dataset.xfwmTheme = requested;
		root.dataset.xfwmButtonLayout = layout();
		root.dataset.xfwmBorderlessMaximize = String(xfconf.getProperty('xfwm4', '/general/borderless_maximize'));
		root.dataset.xfwmTitlelessMaximize = String(xfconf.getProperty('xfwm4', '/general/titleless_maximize'));
		if (!theme) {
			root.dataset.xfwmEngine = 'css';
			preloadThemeButtons(null);
			for (const name of [...root.style].filter((item) => item.startsWith('--xfwm-frame-'))) root.style.removeProperty(name);
			return;
		}
		root.dataset.xfwmEngine = 'pixmap';
		preloadThemeButtons(theme);
		const set = (name: string, value: string): void => root.style.setProperty('--xfwm-frame-' + name, value);
		set('top', decorationTop() + 'px');
		set('border-top', rcInt(theme, 'frame_border_top') + 'px');
		set('left', width('left-active') + 'px');
		set('right', width('right-active') + 'px');
		set('bottom', height('bottom-active') + 'px');
		set('bottom-left-width', width('bottom-left-active') + 'px');
		set('bottom-left-height', height('bottom-left-active') + 'px');
		set('bottom-right-width', width('bottom-right-active') + 'px');
		set('bottom-right-height', height('bottom-right-active') + 'px');
		set('color-active', theme.name === 'RedmondXP' ? '#ffffff' : rcColor(theme, 'active_text_color', '#ffffff'));
		set('color-inactive', theme.name === 'RedmondXP' ? '#d8e4f8' : rcColor(theme, 'inactive_text_color', '#cccccc'));
		set('shadow-active', theme.name === 'RedmondXP' ? '1px 1px 0 #091d5c' : shadowCss(rcShadow(theme, 'title_shadow_active'), rcColor(theme, 'active_text_shadow_color', '#000000')));
		set('shadow-inactive', theme.name === 'RedmondXP' ? 'none' : shadowCss(rcShadow(theme, 'title_shadow_inactive'), rcColor(theme, 'inactive_text_shadow_color', '#000000')));
		set('voffset-active', rcInt(theme, 'title_vertical_offset_active') + 'px');
		set('voffset-inactive', rcInt(theme, 'title_vertical_offset_inactive') + 'px');
		set('shadow-opacity', String(Math.max(0, Math.min(100, rcInt(theme, 'shadow_opacity', 50))) / 100));
		set('radius-tl', theme.radii.tl + 'px');
		set('radius-tr', theme.radii.tr + 'px');
		set('radius-br', theme.radii.br + 'px');
		set('radius-bl', theme.radii.bl + 'px');
	};

	const imageVar = (pixmap: Pixmap | undefined): string => (pixmap ? `url("${pixmap.url}")` : 'none');
	const undecorate = (element: HTMLElement): void => {
		const decoration = decorations.get(element);
		if (!decoration) return;
		for (const node of [...decoration.parts, ...decoration.sides]) node.remove();
		decorations.delete(element);
	};
	const decorate = (element: HTMLElement, titlebar: HTMLElement): void => {
		undecorate(element);
		if (!theme) return;
		const strip = document.createElement('div');
		strip.className = 'vo-xfwm-title';
		strip.setAttribute('aria-hidden', 'true');
		const parts = partNames.map((name) => {
			const part = document.createElement('span');
			part.className = 'vo-xfwm-part vo-xfwm-' + name;
			part.style.setProperty('--xfwm-a', imageVar(image(name + '-active')));
			part.style.setProperty('--xfwm-i', imageVar(image(name + '-inactive')));
			strip.append(part);
			return part;
		});
		titlebar.prepend(strip);
		const sides = sideNames.map((name) => {
			const side = document.createElement('span');
			side.className = 'vo-xfwm-side vo-xfwm-' + name;
			side.setAttribute('aria-hidden', 'true');
			side.style.setProperty('--xfwm-a', imageVar(image(name + '-active')));
			side.style.setProperty('--xfwm-i', imageVar(image(name + '-inactive')));
			element.append(side);
			return side;
		});
		decorations.set(element, { parts: [strip, ...parts], sides });
	};

	// Pick the pixmap for a button state with clientGetButtonPixmap's toggled fallback, and
	// clientGetButtonState's fallback from prelight or pressed to the plain active image.
	const buttonImages = (name: ButtonName, toggled: boolean): Record<'a' | 'i' | 'p' | 'd', string> => {
		const pick = (state: string): Pixmap | undefined =>
			(toggled ? image(`${name}-toggled-${state}`) : undefined) ?? image(`${name}-${state}`);
		const active = pick('active');
		return {
			a: imageVar(active),
			i: imageVar(pick('inactive') ?? active),
			p: imageVar(pick('prelight') ?? active),
			d: imageVar(pick('pressed') ?? active),
		};
	};
	const setButtonImages = (button: HTMLElement, name: ButtonName, toggled: boolean): void => {
		if (!theme) {
			for (const key of ['a', 'i', 'p', 'd']) button.style.removeProperty('--xfwm-' + key);
			return;
		}
		const images = buttonImages(name, toggled);
		for (const [key, value] of Object.entries(images)) button.style.setProperty('--xfwm-' + key, value);
	};
	const clearInline = (node: HTMLElement): void => {
		for (const property of ['left', 'top', 'width', 'height', 'right', 'text-align', 'line-height', 'padding'])
			node.style.removeProperty(property);
	};

	const relayoutWindow = (element: HTMLElement): void => {
		const titlebar = element.querySelector<HTMLElement>(':scope > .vo-titlebar');
		if (!titlebar) return;
		const chrome = element.classList.contains('vo-window-chrome');
		const maximized = element.classList.contains('vo-maximized');
		const active = element.classList.contains('vo-active');
		const buttons = new Map<ButtonName, HTMLElement>();
		for (const [name, selector] of Object.entries(buttonSelectors) as Array<[ButtonName, string]>) {
			const node = element.querySelector<HTMLElement>(selector);
			if (node) buttons.set(name, node);
		}
		const toggled = (name: ButtonName): boolean =>
			(name === 'maximize' && maximized) ||
			(name === 'shade' && element.classList.contains('vo-shaded')) ||
			(name === 'stick' && element.classList.contains('vo-sticky'));
		for (const [name, node] of buttons) if (name !== 'menu') setButtonImages(node, name, toggled(name));
		const title = titlebar.querySelector<HTMLElement>('.vo-window-title');
		const letters = layout();
		const [leftLetters, rightLetters] = letters.split('|');
		for (const [name, node] of buttons) {
			const letter = Object.keys(buttonLetters).find((key) => buttonLetters[key] === name) ?? '';
			if (letters.includes(letter)) delete node.dataset.xfwmHidden;
			else node.dataset.xfwmHidden = 'true';
		}
		if (chrome) {
			undecorate(element);
			return;
		}
		const custom = !!theme || letters !== defaultLayout;
		element.dataset.xfwmLayout = custom ? 'custom' : 'default';
		if (!custom) {
			undecorate(element);
			for (const node of buttons.values()) clearInline(node);
			if (title) clearInline(title);
			return;
		}
		// Buttons hidden by the application (the emulator hides H and M) are not placed.
		const usable = (letter: string): HTMLElement | null => {
			const node = buttons.get(buttonLetters[letter]);
			return node && node.style.display !== 'none' ? node : null;
		};
		const W = element.offsetWidth;
		if (!theme) {
			// vibeOS Default metrics: 18px buttons 5px from the top, 3px apart, 12px and 10px edges.
			const size = (letter: string): number => (letter === 'O' ? 20 : 18);
			let x = 12;
			for (const letter of leftLetters) {
				const node = usable(letter);
				if (!node) continue;
				const sz = size(letter);
				Object.assign(node.style, { left: x + 'px', top: Math.floor((30 - sz) / 2) + 'px', right: 'auto' });
				x += sz + 3;
			}
			let left = leftLetters.length ? x + 5 : 12;
			let right = W - 10;
			for (const letter of [...rightLetters].reverse()) {
				const node = usable(letter);
				if (!node) continue;
				const sz = size(letter);
				right -= sz;
				Object.assign(node.style, { left: right + 'px', top: Math.floor((30 - sz) / 2) + 'px', right: 'auto' });
				right -= 3;
			}
			let inset = rightLetters.length ? W - right + 11 : 10;
			if (alignment() === 'center') left = inset = Math.max(left, inset);
			if (title)
				Object.assign(title.style, { left: left + 'px', right: inset + 'px', width: 'auto', textAlign: alignment() });
			return;
		}
		if (!decorations.has(element)) decorate(element, titlebar);
		const decoration = decorations.get(element);
		const state = active ? 'active' : 'inactive';
		const decTop = decorationTop();
		// borderless_maximize: frameLeft () and the other frame sizes are 0
		// for a maximized window only while the option is on (frame.c)
		const frameless = maximized && xfconf.getProperty('xfwm4', '/general/borderless_maximize');
		const borderTop = frameless ? rcInt(theme, 'frame_border_top') : 0;
		const cornerLeft = frameless ? 0 : width('top-left-' + state);
		const cornerRight = frameless ? 0 : width('top-right-' + state);
		const frameLeft = frameless ? 0 : width('left-active');
		const frameRight = frameless ? 0 : width('right-active');
		const offset = frameless ? Math.max(0, rcInt(theme, 'maximized_offset')) : rcInt(theme, 'button_offset');
		const spacing = rcInt(theme, 'button_spacing');
		const place = (node: HTMLElement, letter: string, x: number): void => {
			const pixmap = image(`${buttonLetters[letter]}-${state}`) ?? image(`${buttonLetters[letter]}-active`);
			const w = pixmap?.width ?? 0;
			const h = pixmap?.height ?? 0;
			const y = Math.floor((decTop - h + 1) / 2) - borderTop;
			Object.assign(node.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px', right: 'auto' });
		};
		const buttonWidth = (letter: string): number =>
			(image(`${buttonLetters[letter]}-${state}`) ?? image(`${buttonLetters[letter]}-active`))?.width ?? 0;
		// frameDrawWin: left buttons from the left edge, right buttons from the right edge.
		let x = Math.max(0, frameLeft + offset);
		let right = W - frameRight - offset;
		for (const letter of leftLetters) {
			const node = usable(letter);
			if (!node) continue;
			const w = buttonWidth(letter);
			if (x + w + spacing < right) {
				place(node, letter, x);
				x += w + spacing;
				delete node.dataset.xfwmClipped;
			} else node.dataset.xfwmClipped = 'true';
		}
		let left = x + spacing;
		x = W - frameRight + spacing - offset;
		for (const letter of [...rightLetters].reverse()) {
			const node = usable(letter);
			if (!node) continue;
			const w = buttonWidth(letter);
			if (x - w - spacing > left) {
				x = x - w - spacing;
				place(node, letter, x);
				delete node.dataset.xfwmClipped;
			} else node.dataset.xfwmClipped = 'true';
		}
		left = left - 2 * spacing;
		right = x;
		// frameCreateTitlePixmap, in title pixmap coordinates (x = 0 after the top-left corner).
		const topWidth = Math.max(0, W - cornerLeft - cornerRight);
		if (left > right) [left, right] = [right, left];
		if (left < cornerLeft) left = cornerLeft;
		if (right > W - cornerRight) right = W - cornerRight;
		if (right < cornerLeft) right = cornerLeft;
		left -= cornerLeft;
		right -= cornerLeft;
		const font = titleFont();
		const text = title?.textContent ?? '';
		const logical = textWidth(text, font.css);
		const horizontal = rcInt(theme, 'title_horizontal_offset');
		const shadow = rcShadow(theme, active ? 'title_shadow_active' : 'title_shadow_inactive') === 'none' ? 0 : 1;
		const w2 = width('title-2-' + state);
		const w4 = width('title-4-' + state);
		let w1 = 0;
		let w3 = 0;
		let w5 = 0;
		let hoffset = 0;
		if (rcBool(theme, 'full_width_title', true)) {
			w1 = left;
			w5 = topWidth - right;
			w3 = Math.max(0, topWidth - w1 - w2 - w4 - w5);
			const align = alignment();
			hoffset = align === 'left' ? horizontal : align === 'right' ? w3 - logical - horizontal : Math.floor(w3 / 2) - Math.floor(logical / 2);
			if (hoffset < horizontal) hoffset = horizontal;
		} else {
			w3 = Math.max(0, Math.min(logical + shadow, topWidth - w2 - w4));
			w5 = topWidth;
			const align = alignment();
			w1 = align === 'left' ? left + horizontal : align === 'right' ? right - w2 - w3 - w4 - horizontal : left + Math.floor((right - left) / 2) - Math.floor(w3 / 2) - w2;
			if (w1 < left) w1 = left;
		}
		const x3 = w1 + w2;
		const x4 = Math.max(x3, Math.min(x3 + w3, right - w4));
		// Clamp every middle title part inside [cornerLeft, W - cornerRight] so full_width_title=false
		// themes (e.g. RedmondXP) never let title-5 extend behind rounded top-right corner transparency.
		const maxRight = cornerLeft + topWidth;
		const clampPart = (start: number, partWidth: number): [number, number] => {
			const clampedStart = Math.max(cornerLeft, Math.min(start, maxRight));
			const clampedWidth = Math.max(0, Math.min(partWidth, maxRight - clampedStart));
			return [clampedStart, clampedWidth];
		};
		const geometry: Array<[number, number]> = [
			[0, cornerLeft],
			clampPart(cornerLeft, w1),
			clampPart(cornerLeft + w1, w2),
			clampPart(cornerLeft + x3, x4 - x3),
			clampPart(cornerLeft + x4, w4),
			clampPart(cornerLeft + x4 + w4, w5),
			[W - cornerRight, cornerRight],
		];
		decoration?.parts.slice(1).forEach((part, i) => {
			part.style.left = geometry[i][0] + 'px';
			part.style.width = Math.max(0, geometry[i][1]) + 'px';
		});
		if (title) {
			const align = alignment();
			if (rcBool(theme, 'full_width_title', true) && align === 'center' && logical < w3 - 2 * horizontal) {
				const start = cornerLeft + x3 + horizontal;
				Object.assign(title.style, {
					left: start + 'px',
					width: Math.max(0, cornerLeft + x4 - start - horizontal) + 'px',
					right: 'auto',
					textAlign: 'center',
				});
			} else {
				const start = cornerLeft + x3 + hoffset;
				Object.assign(title.style, {
					left: start + 'px',
					width: Math.max(0, cornerLeft + x4 - start) + 'px',
					right: 'auto',
					textAlign: 'left',
				});
			}
		}
		const menu = buttons.get('menu');
		if (menu) {
			// show_app_icon draws the application icon over the menu button (clientUpdateIcon).
			const icon = rcBool(theme, 'show_app_icon', false);
			if (theme.name === 'RedmondXP') {
				// RedmondXP's packed menu-active pixmap has bright top/bottom bands that break the
				// Luna titlebar gradient; leave the menu icon backdrop transparent instead.
				menu.style.setProperty('--xfwm-a', 'none');
				menu.style.setProperty('--xfwm-i', 'none');
				menu.style.setProperty('--xfwm-p', 'none');
				menu.style.setProperty('--xfwm-d', 'none');
			} else {
				menu.style.setProperty('--xfwm-a', imageVar(image('menu-active')));
				menu.style.setProperty('--xfwm-i', imageVar(image('menu-inactive') ?? image('menu-active')));
				menu.style.setProperty('--xfwm-p', imageVar(image('menu-prelight') ?? image('menu-active')));
				menu.style.setProperty('--xfwm-d', imageVar(image('menu-pressed') ?? image('menu-active')));
			}
			menu.dataset.xfwmIcon = String(icon);
		}
	};
	const relayout = (element?: HTMLElement): void => {
		if (element) {
			relayoutWindow(element);
			return;
		}
		for (const node of layer.querySelectorAll<HTMLElement>(':scope > .vo-window')) relayoutWindow(node);
	};

	// Each window is re-laid out when its size, focus, maximized state or title changes.
	const sizes = new ResizeObserver((entries) => {
		for (const entry of entries) if (entry.target instanceof HTMLElement) relayoutWindow(entry.target);
	});
	const states = new MutationObserver((records) => {
		const touched = new Set<HTMLElement>();
		for (const record of records) {
			const target = record.target instanceof HTMLElement ? record.target : record.target.parentElement;
			const element = target?.closest<HTMLElement>('.vo-window');
			if (element) touched.add(element);
		}
		for (const element of touched) relayoutWindow(element);
	});
	const watch = (element: HTMLElement): void => {
		if (watched.has(element)) return;
		watched.add(element);
		sizes.observe(element);
		states.observe(element, { attributes: true, attributeFilter: ['class'] });
		const title = element.querySelector(':scope > .vo-titlebar .vo-window-title');
		if (title) states.observe(title, { childList: true, characterData: true, subtree: true });
		const icon = element.querySelector<HTMLElement>(':scope > .vo-titlebar .vo-title-icon');
		if (icon && !icon.dataset.xfwmMenu) {
			icon.dataset.xfwmMenu = 'true';
			icon.dataset.noWindowDrag = 'true';
			icon.setAttribute('role', 'button');
			icon.setAttribute('aria-label', 'Window menu');
			// xfwm4 opens the window menu from the menu button below the button.
			const openMenu = (event: MouseEvent): void => {
				event.preventDefault();
				event.stopPropagation();
				const bounds = icon.getBoundingClientRect();
				icon.closest('.vo-titlebar')?.dispatchEvent(
					new MouseEvent('contextmenu', {
						bubbles: true,
						cancelable: true,
						clientX: bounds.left,
						clientY: bounds.bottom,
					})
				);
			};
			icon.addEventListener('click', openMenu);
			icon.addEventListener('contextmenu', openMenu);
		}
		relayoutWindow(element);
	};
	const windows = new MutationObserver(() => {
		for (const element of layer.querySelectorAll<HTMLElement>(':scope > .vo-window')) watch(element);
		for (const element of [...watched]) {
			if (element.isConnected) continue;
			watched.delete(element);
			sizes.unobserve(element);
		}
	});
	windows.observe(layer, { childList: true });
	for (const element of layer.querySelectorAll<HTMLElement>(':scope > .vo-window')) watch(element);

	let generation = 0;
	const select = async (): Promise<void> => {
		const ticket = ++generation;
		requested = xfconf.getProperty('xfwm4', '/general/theme');
		const next = await loadXfwmTheme(requested);
		if (ticket !== generation) return;
		theme = next;
		for (const element of layer.querySelectorAll<HTMLElement>(':scope > .vo-window')) undecorate(element);
		applyRoot();
		relayout();
		root.dispatchEvent(new CustomEvent('vibeos:xfwm-theme', { detail: { theme: requested } }));
	};
	const unsubscribe = xfconf.subscribe((change) => {
		if (change.channel === 'xfwm4' && change.path === '/general/theme') {
			void select();
			return;
		}
		if (
			(change.channel === 'xfwm4' && (themeOptions.has(change.path) || /^\/general\/(?:button_|title_|frame_border_top$|full_width_title$|show_app_icon$|maximized_offset$|shadow_opacity$|borderless_maximize$|titleless_maximize$)/.test(change.path))) ||
			(change.channel === 'xsettings' && change.path === '/Xft/DPI')
		) {
			applyRoot();
			relayout();
		}
	});
	applyRoot();
	void select();
	return {
		current: () => theme,
		frameTop,
		frameBottom,
		relayout,
		dispose() {
			unsubscribe();
			sizes.disconnect();
			states.disconnect();
			windows.disconnect();
		},
	};
};
