// xsettings consumer for the HTML desktop: GTK theme palettes, fonts, font rendering and
// window scaling. Arc palettes are evaluated from the vendored Arc release in themes/arc/
// (gtk-3.0/_colors.scss, GPL-3.0); see themes/arc/SOURCE and docs/XFCE_APPEARANCE_SOURCE.md.
import { xfconf, xfconfDefaults, xfwmThemeNames } from './xfconf';
import { assetUrl, setActiveIconTheme } from './types';
import { WINXP_ICON_THEME, resolveWinxpIcon } from './winxpIcons';
import './gtkTheme.css';

export interface FontDescription {
	family: string;
	cssFamily: string;
	weight: number;
	italic: boolean;
	size: number;
}

// Only the fonts vibeOS loads are offered (STYLE.md); Pango aliases map onto them.
export const fontFamilies = ['Noto Sans', 'Noto Sans Mono', 'Open Sans', 'Inconsolata', 'Roboto Mono'] as const;
const familyAliases: Record<string, string> = {
	sans: 'Noto Sans',
	'sans-serif': 'Noto Sans',
	serif: 'Noto Sans',
	'dejavu sans': 'Noto Sans',
	monospace: 'Noto Sans Mono',
	mono: 'Noto Sans Mono',
	'dejavu sans mono': 'Noto Sans Mono',
};
const fontStyles: Array<{ name: string; weight: number; italic: boolean }> = [
	{ name: 'Semi-Bold Italic', weight: 600, italic: true },
	{ name: 'Bold Italic', weight: 700, italic: true },
	{ name: 'Semi-Bold', weight: 600, italic: false },
	{ name: 'Bold', weight: 700, italic: false },
	{ name: 'Italic', weight: 400, italic: true },
	{ name: 'Regular', weight: 400, italic: false },
];
export const fontStyleNames = ['Regular', 'Italic', 'Semi-Bold', 'Semi-Bold Italic', 'Bold', 'Bold Italic'] as const;

// Parse a Pango font description string ("Family [Style] Size") as GtkFontButton stores it.
export const parseFontName = (value: string): FontDescription => {
	const match = /^(.+?)\s+(\d{1,3}(?:\.\d+)?)$/.exec(value.trim());
	let name = match ? match[1] : value.trim();
	const size = match ? Math.max(6, Math.min(72, Number(match[2]))) : 10;
	let weight = 400;
	let italic = false;
	for (const style of fontStyles) {
		if (name.toLowerCase().endsWith(' ' + style.name.toLowerCase())) {
			name = name.slice(0, -style.name.length - 1);
			weight = style.weight;
			italic = style.italic;
			break;
		}
	}
	const alias = familyAliases[name.toLowerCase()];
	const family = (fontFamilies as readonly string[]).includes(name) ? name : (alias ?? 'Noto Sans');
	const generic = family === 'Noto Sans' || family === 'Open Sans' ? 'sans-serif' : 'monospace';
	return { family, cssFamily: `'${family}', ${generic}`, weight, italic, size };
};
export const formatFontName = (family: string, style: string, size: number): string =>
	[family, style === 'Regular' ? '' : style, String(size)].filter(Boolean).join(' ');
export const fontStyleName = (font: FontDescription): string =>
	fontStyles.find((style) => style.weight === font.weight && style.italic === font.italic)?.name ?? 'Regular';

// Sass color functions used by Arc's _colors.scss, with Sass semantics (HSL percentages).
interface Rgba {
	r: number;
	g: number;
	b: number;
	a: number;
}
const hex = (value: string): Rgba => {
	const digits = value.replace('#', '');
	return {
		r: parseInt(digits.slice(0, 2), 16),
		g: parseInt(digits.slice(2, 4), 16),
		b: parseInt(digits.slice(4, 6), 16),
		a: 1,
	};
};
const toHsl = (color: Rgba): [number, number, number] => {
	const r = color.r / 255;
	const g = color.g / 255;
	const b = color.b / 255;
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const l = (max + min) / 2;
	if (max === min) return [0, 0, l * 100];
	const d = max - min;
	const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
	const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
	return [h * 60, s * 100, l * 100];
};
const fromHsl = (h: number, s: number, l: number, a: number): Rgba => {
	const sat = Math.max(0, Math.min(100, s)) / 100;
	const light = Math.max(0, Math.min(100, l)) / 100;
	const q = light < 0.5 ? light * (1 + sat) : light + sat - light * sat;
	const p = 2 * light - q;
	const channel = (t: number): number => {
		const x = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
		if (x < 1 / 6) return p + (q - p) * 6 * x;
		if (x < 1 / 2) return q;
		if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
		return p;
	};
	const hue = h / 360;
	return {
		r: channel(hue + 1 / 3) * 255,
		g: channel(hue) * 255,
		b: channel(hue - 1 / 3) * 255,
		a,
	};
};
const darken = (color: Rgba, amount: number): Rgba => {
	const [h, s, l] = toHsl(color);
	return fromHsl(h, s, l - amount, color.a);
};
const lighten = (color: Rgba, amount: number): Rgba => darken(color, -amount);
const saturate = (color: Rgba, amount: number): Rgba => {
	const [h, s, l] = toHsl(color);
	return fromHsl(h, s + amount, l, color.a);
};
const transparentize = (color: Rgba, amount: number): Rgba => ({ ...color, a: Math.max(0, color.a - amount) });
const opacify = (color: Rgba, amount: number): Rgba => ({ ...color, a: Math.min(1, color.a + amount) });
const css = (color: Rgba): string => {
	const channel = (value: number): number => Math.round(Math.max(0, Math.min(255, value)));
	const alpha = Math.round(color.a * 1000) / 1000;
	return alpha >= 1
		? `rgb(${channel(color.r)} ${channel(color.g)} ${channel(color.b)})`
		: `rgb(${channel(color.r)} ${channel(color.g)} ${channel(color.b)} / ${alpha})`;
};

export type ArcVariant = 'light' | 'darker' | 'dark' | 'lighter';
export interface GtkPalette {
	base: string;
	text: string;
	bg: string;
	fg: string;
	selectedBg: string;
	selectedFg: string;
	borders: string;
	link: string;
	insensitiveFg: string;
	headerBg: string;
	headerFg: string;
	headerBorder: string;
	menuBg: string;
	panelBg: string;
	panelFg: string;
	entryBg: string;
	entryBorder: string;
	buttonBg: string;
	buttonBorder: string;
	dark: boolean;
}

// Port of the color definitions used by vibeOS from common/gtk-3.0/sass/_colors.scss with
// $transparency == 'true' (the non "-solid" variants). Menu background follows
// _common.scss "menu, .menu" ($_menu_bg) and the panel uses $panel_bg as in _applications.scss.
export const arcPalette = (variant: ArcVariant): GtkPalette => {
	const dark = variant === 'dark';
	const headerDark = variant === 'dark' || variant === 'darker';
	const base = hex(dark ? '#404552' : '#ffffff');
	const text = hex(dark ? '#D3DAE3' : '#5c616c');
	const bg = hex(dark ? '#383C4A' : '#F5F6F7');
	const fg = hex(dark ? '#D3DAE3' : '#5c616c');
	const selectedBg = hex('#5294e2');
	const selectedFg = hex('#ffffff');
	const borders = dark ? darken(bg, 6) : darken(bg, 9);
	const link = dark ? lighten(selectedBg, 20) : darken(selectedBg, 10);
	const insensitiveFg = dark ? transparentize(fg, 0.55) : transparentize(fg, 0.45);
	const headerBg = headerDark ? transparentize(hex('#2f343f'), 0.03) : transparentize(hex('#e7e8eb'), 0.05);
	const headerBorder = headerDark ? darken(headerBg, 4) : darken(headerBg, 7);
	const headerFg =
		variant === 'darker'
			? saturate(transparentize(hex('#D3DAE3'), 0.2), 10)
			: saturate(transparentize(fg, 0.2), 10);
	const sidebarBg = variant === 'lighter' ? transparentize(bg, 0.05) : transparentize(hex('#353945'), 0.05);
	const sidebarFg = variant === 'lighter' ? fg : hex('#BAC3CF');
	const panelBg = opacify(darken(sidebarBg, 4.7), 1);
	const entryBorder = dark ? borders : hex('#cfd6e6');
	return {
		base: css(base),
		text: css(text),
		bg: css(bg),
		fg: css(fg),
		selectedBg: css(selectedBg),
		selectedFg: css(selectedFg),
		borders: css(borders),
		link: css(link),
		insensitiveFg: css(insensitiveFg),
		headerBg: css(opacify(headerBg, 1)),
		headerFg: css(headerFg),
		headerBorder: css(opacify(headerBorder, 1)),
		menuBg: css(dark ? bg : base),
		panelBg: css(panelBg),
		panelFg: css(sidebarFg),
		entryBg: css(base),
		entryBorder: css(entryBorder),
		buttonBg: css(dark ? lighten(base, 2) : lighten(bg, 2)),
		buttonBorder: css(entryBorder),
		dark,
	};
};

export interface GtkThemeInfo {
	name: string;
	// Components shown under the name, like appearance_settings_load_ui_themes.
	components: string;
	comment: string;
	xfwm4: boolean;
	preview: string;
	palette: GtkPalette | null;
	swatch: [string, string, string];
}
const adwLightPalette: GtkPalette = {
	base: '#ffffff',
	text: '#333334',
	bg: '#fafafb',
	fg: '#323233',
	selectedBg: '#3584e4',
	selectedFg: '#ffffff',
	borders: 'rgb(0 0 0 / 0.15)',
	link: '#1b6acb',
	insensitiveFg: 'rgb(50 50 51 / 0.5)',
	headerBg: '#ebebed',
	headerFg: '#323233',
	headerBorder: 'rgb(0 0 0 / 0.12)',
	menuBg: '#ffffff',
	panelBg: '#242424',
	panelFg: '#ffffff',
	entryBg: '#ffffff',
	entryBorder: 'rgb(0 0 0 / 0.18)',
	buttonBg: '#ebebed',
	buttonBorder: 'rgb(0 0 0 / 0.15)',
	dark: false,
};
const adwDarkPalette: GtkPalette = {
	base: '#1d1d20',
	text: '#ffffff',
	bg: '#222226',
	fg: '#ffffff',
	selectedBg: '#3584e4',
	selectedFg: '#ffffff',
	borders: 'rgb(255 255 255 / 0.15)',
	link: '#78aeed',
	insensitiveFg: 'rgb(255 255 255 / 0.5)',
	headerBg: '#2e2e32',
	headerFg: '#ffffff',
	headerBorder: 'rgb(0 0 0 / 0.36)',
	menuBg: '#36363a',
	panelBg: '#1d1d20',
	panelFg: '#ffffff',
	entryBg: '#303034',
	entryBorder: 'rgb(255 255 255 / 0.15)',
	buttonBg: '#36363a',
	buttonBorder: 'rgb(255 255 255 / 0.15)',
	dark: true,
};
const greybirdPalette: GtkPalette = {
	base: '#fcfcfc',
	text: '#212121',
	bg: '#cecece',
	fg: '#3c3c3c',
	selectedBg: '#398ee7',
	selectedFg: '#ffffff',
	borders: '#828282',
	link: '#2a76c6',
	insensitiveFg: 'rgb(60 60 60 / 0.5)',
	headerBg: '#c4c4c4',
	headerFg: '#3c3c3c',
	headerBorder: '#828282',
	menuBg: '#fcfcfc',
	panelBg: '#2c2c2c',
	panelFg: '#eeeeee',
	entryBg: '#fcfcfc',
	entryBorder: '#9a9a9a',
	buttonBg: '#d8d8d8',
	buttonBorder: '#8c8c8c',
	dark: false,
};
const greybirdDarkPalette: GtkPalette = {
	base: '#2d2e30',
	text: '#ffffff',
	bg: '#3b3e3f',
	fg: '#eeeeec',
	selectedBg: '#145ba6',
	selectedFg: '#ffffff',
	borders: '#1d1f1f',
	link: '#5294e2',
	insensitiveFg: 'rgb(238 238 236 / 0.5)',
	headerBg: '#323536',
	headerFg: '#eeeeec',
	headerBorder: '#1d1f1f',
	menuBg: '#2d2e30',
	panelBg: '#262829',
	panelFg: '#eeeeec',
	entryBg: '#2d2e30',
	entryBorder: '#1d1f1f',
	buttonBg: '#444748',
	buttonBorder: '#1d1f1f',
	dark: true,
};
const redmondPalette: GtkPalette = {
	base: '#ffffff',
	text: '#000000',
	bg: '#c0c0c0',
	fg: '#000000',
	selectedBg: '#000080',
	selectedFg: '#ffffff',
	borders: '#808080',
	link: '#0000ee',
	insensitiveFg: '#808080',
	headerBg: '#c0c0c0',
	headerFg: '#000000',
	headerBorder: '#808080',
	menuBg: '#c0c0c0',
	panelBg: '#c0c0c0',
	panelFg: '#000000',
	entryBg: '#ffffff',
	entryBorder: '#808080',
	buttonBg: '#c0c0c0',
	buttonBorder: '#808080',
	dark: false,
};
const redmondXpPalette: GtkPalette = {
	base: '#ffffff',
	text: '#000000',
	bg: '#ece9d8',
	fg: '#000000',
	selectedBg: '#316ac5',
	selectedFg: '#ffffff',
	borders: '#aca899',
	link: '#003399',
	insensitiveFg: '#aca899',
	headerBg: '#ece9d8',
	headerFg: '#000000',
	headerBorder: '#aca899',
	menuBg: '#ffffff',
	panelBg: '#245edb',
	panelFg: '#ffffff',
	entryBg: '#ffffff',
	entryBorder: '#7f9db9',
	buttonBg: '#f4f3ee',
	buttonBorder: '#003c74',
	dark: false,
};
const windows7Palette: GtkPalette = {
	base: '#ffffff',
	text: '#000000',
	bg: '#f0f0f0',
	fg: '#000000',
	selectedBg: '#3399ff',
	selectedFg: '#ffffff',
	borders: '#b9c9da',
	link: '#0066cc',
	insensitiveFg: '#838383',
	headerBg: '#d9e6f6',
	headerFg: '#000000',
	headerBorder: '#9cb5cf',
	menuBg: '#f0f0f0',
	panelBg: '#1f4e79',
	panelFg: '#ffffff',
	entryBg: '#ffffff',
	entryBorder: '#abadb3',
	buttonBg: '#eaeaea',
	buttonBorder: '#707070',
	dark: false,
};
const windows81Palette: GtkPalette = {
	base: '#ffffff',
	text: '#000000',
	bg: '#f0f0f0',
	fg: '#000000',
	selectedBg: '#3399ff',
	selectedFg: '#ffffff',
	borders: '#cccccc',
	link: '#0066cc',
	insensitiveFg: '#838383',
	headerBg: '#6badf6',
	headerFg: '#000000',
	headerBorder: '#5a9be0',
	menuBg: '#f2f2f2',
	panelBg: '#1c1c1c',
	panelFg: '#ffffff',
	entryBg: '#ffffff',
	entryBorder: '#abadb3',
	buttonBg: '#e1e1e1',
	buttonBorder: '#adadad',
	dark: false,
};
const windows10Palette: GtkPalette = {
	base: '#ffffff',
	text: '#000000',
	bg: '#f0f0f0',
	fg: '#000000',
	selectedBg: '#0078d7',
	selectedFg: '#ffffff',
	borders: '#d9d9d9',
	link: '#0066cc',
	insensitiveFg: '#838383',
	headerBg: '#ffffff',
	headerFg: '#000000',
	headerBorder: '#d9d9d9',
	menuBg: '#f2f2f2',
	panelBg: '#101010',
	panelFg: '#ffffff',
	entryBg: '#ffffff',
	entryBorder: '#7a7a7a',
	buttonBg: '#e1e1e1',
	buttonBorder: '#adadad',
	dark: false,
};
const fluentLightPalette: GtkPalette = {
	base: '#ffffff',
	text: '#1a1a1a',
	bg: '#f3f3f3',
	fg: '#1a1a1a',
	selectedBg: '#0067c0',
	selectedFg: '#ffffff',
	borders: '#e5e5e5',
	link: '#0067c0',
	insensitiveFg: '#8a8a8a',
	headerBg: '#f3f3f3',
	headerFg: '#1a1a1a',
	headerBorder: '#e5e5e5',
	menuBg: '#f9f9f9',
	panelBg: '#f3f3f3',
	panelFg: '#1a1a1a',
	entryBg: '#ffffff',
	entryBorder: '#d1d1d1',
	buttonBg: '#fbfbfb',
	buttonBorder: '#d1d1d1',
	dark: false,
};
const fluentDarkPalette: GtkPalette = {
	base: '#202020',
	text: '#ffffff',
	bg: '#272727',
	fg: '#ffffff',
	selectedBg: '#4cc2ff',
	selectedFg: '#000000',
	borders: '#3a3a3a',
	link: '#4cc2ff',
	insensitiveFg: '#8a8a8a',
	headerBg: '#202020',
	headerFg: '#ffffff',
	headerBorder: '#3a3a3a',
	menuBg: '#2c2c2c',
	panelBg: '#202020',
	panelFg: '#ffffff',
	entryBg: '#2d2d2d',
	entryBorder: '#454545',
	buttonBg: '#323232',
	buttonBorder: '#454545',
	dark: true,
};
const paletteTheme = (name: string, components: string, comment: string, palette: GtkPalette, xfwm4: boolean): GtkThemeInfo => ({
	name,
	components,
	comment,
	xfwm4,
	preview: '',
	palette,
	swatch: [palette.fg, palette.bg, palette.selectedBg],
});
const arcComment = 'A flat theme with transparent elements';
const arcSolidComment = 'A flat theme without transparent elements';
const arcTheme = (name: string, variant: ArcVariant, solid = false): GtkThemeInfo => {
	const palette = arcPalette(variant);
	return {
		name,
		components: 'Gtk3, Xfwm4',
		comment: solid ? arcSolidComment : arcComment,
		xfwm4: true,
		preview: `/themes/arc/gtk-3.0/thumbnail/${variant === 'dark' ? 'dark' : 'light'}.png`,
		palette,
		swatch: [palette.fg, palette.bg, palette.selectedBg],
	};
};
const cssTheme = (name: string, comment: string, swatch: [string, string, string]): GtkThemeInfo => ({
	name,
	components: 'Gtk3 (vibeOS stylesheet)',
	comment,
	xfwm4: false,
	preview: '',
	palette: null,
	swatch,
});
export const gtkThemes: GtkThemeInfo[] = [
	paletteTheme('adw-gtk3', 'Gtk3', 'Unofficial GTK 3 port of libadwaita', adwLightPalette, false),
	paletteTheme('adw-gtk3-dark', 'Gtk3', 'Unofficial dark GTK 3 port of libadwaita', adwDarkPalette, false),
	cssTheme('Adwaita', 'GNOME default style approximated by a vibeOS stylesheet', ['#2e3436', '#f6f5f4', '#3584e4']),
	cssTheme('Adwaita-dark', 'Dark GNOME style approximated by a vibeOS stylesheet', ['#eeeeec', '#353535', '#3584e4']),
	arcTheme('Arc', 'light'),
	arcTheme('Arc-Dark', 'dark'),
	arcTheme('Arc-Dark-solid', 'dark', true),
	arcTheme('Arc-Darker', 'darker'),
	arcTheme('Arc-Darker-solid', 'darker', true),
	arcTheme('Arc-Lighter', 'lighter'),
	paletteTheme('Chicago95', 'Gtk3, Xfwm4', 'Windows 95 theme (grassmunk/Chicago95)', redmondPalette, true),
	paletteTheme('Fluent', 'Gtk3, Xfwm4', 'Windows 11 Fluent Light theme (vinceliuice/Fluent-gtk-theme)', fluentLightPalette, true),
	paletteTheme('Fluent-Dark', 'Gtk3, Xfwm4', 'Windows 11 Fluent Dark theme (vinceliuice/Fluent-gtk-theme)', fluentDarkPalette, true),
	paletteTheme('Greybird', 'Gtk3, Xfwm4', 'Default Xfce theme by the Shimmer Project', greybirdPalette, true),
	paletteTheme('Greybird-dark', 'Gtk3, Xfwm4', 'Dark variant of the Greybird Xfce theme', greybirdDarkPalette, true),
	cssTheme('HighContrast', 'High contrast style approximated by a vibeOS stylesheet', ['#ffffff', '#000000', '#ffec00']),
	paletteTheme('Redmond', 'Gtk3, Xfwm4', 'Classic Windows 95/98 theme (Redmond97)', redmondPalette, true),
	paletteTheme('RedmondXP', 'Gtk3, Xfwm4', 'Windows XP Luna theme (B00merang-Project/Windows-XP)', redmondXpPalette, true),
	paletteTheme('Windows-7', 'Gtk3, Xfwm4', 'Windows 7 Aero theme (B00merang-Project/Windows-7)', windows7Palette, true),
	paletteTheme('Windows-8.1', 'Gtk3, Xfwm4', 'Windows 8.1 theme (B00merang-Project/Windows-8.1)', windows81Palette, true),
	paletteTheme('Windows-10', 'Gtk3, Xfwm4', 'Windows 10 theme (B00merang-Project/Windows-10)', windows10Palette, true),
	cssTheme('vibeOS Classic', 'The original vibeOS look', ['#000000', '#cccccc', '#287cd5']),
];
export const gtkThemeInfo = (name: string): GtkThemeInfo | undefined => gtkThemes.find((theme) => theme.name === name);
export const gtkThemeIsDark = (name: string): boolean => {
	const lower = name.toLowerCase();
	return lower.endsWith('-dark') || lower.includes('-dark-');
};

const paletteKeys: Array<[keyof GtkPalette, string]> = [
	['base', '--gtk-base'],
	['text', '--gtk-text'],
	['bg', '--gtk-bg'],
	['fg', '--gtk-fg'],
	['selectedBg', '--gtk-selected-bg'],
	['selectedFg', '--gtk-selected-fg'],
	['borders', '--gtk-borders'],
	['link', '--gtk-link'],
	['insensitiveFg', '--gtk-insensitive-fg'],
	['headerBg', '--gtk-header-bg'],
	['headerFg', '--gtk-header-fg'],
	['headerBorder', '--gtk-header-border'],
	['menuBg', '--gtk-menu-bg'],
	['panelBg', '--gtk-panel-bg'],
	['panelFg', '--gtk-panel-fg'],
	['entryBg', '--gtk-entry-bg'],
	['entryBorder', '--gtk-entry-border'],
	['buttonBg', '--gtk-button-bg'],
	['buttonBorder', '--gtk-button-border'],
];

// The panel follows the GTK theme only while it still uses the vibeOS default solid color,
// like xfce4-panel's "None (use system style)" background.
const panelUsesSystemStyle = (): boolean => {
	try {
		const channel = xfconf.getChannel('xfce4-panel') as unknown as Record<string, unknown>;
		const defaults = xfconfDefaults['xfce4-panel'] as unknown as Record<string, unknown>;
		const key = '/panels/panel-0/background-rgba';
		return !(key in channel) || channel[key] === defaults[key];
	} catch {
		return true;
	}
};

// Apply every xsettings property that has a browser equivalent to the document.
export const installXsettings = (): (() => void) => {
	const html = document.documentElement;
	const apply = (): void => {
		const settings = xfconf.getChannel('xsettings');
		const theme = gtkThemeInfo(settings['/Net/ThemeName']);
		const palette = theme?.palette ?? null;
		if (palette) {
			html.dataset.gtkPalette = palette.dark ? 'dark' : 'light';
			for (const [key, property] of paletteKeys) html.style.setProperty(property, String(palette[key]));
			html.style.setProperty('color-scheme', palette.dark ? 'dark' : 'light');
		} else {
			delete html.dataset.gtkPalette;
			for (const [, property] of paletteKeys) html.style.removeProperty(property);
			html.style.removeProperty('color-scheme');
		}
		html.dataset.gtkTheme = settings['/Net/ThemeName'];
		const prevIconTheme = html.dataset.gtkIconTheme;
		const nextIconTheme = settings['/Net/IconThemeName'];
		html.dataset.gtkIconTheme = nextIconTheme;
		setActiveIconTheme(nextIconTheme);
		if (prevIconTheme !== undefined && prevIconTheme !== nextIconTheme) {
			// Live-swap already rendered HTML desktop icons without touching theme preview thumbnails.
			for (const img of document.querySelectorAll<HTMLImageElement>('img')) {
				if (img.closest('.vo-xfce-icon-preview')) continue;
				if (nextIconTheme === WINXP_ICON_THEME) {
					const rawSrc = img.dataset.voTangoSrc ?? img.getAttribute('src') ?? '';
					const mapped = resolveWinxpIcon(rawSrc);
					if (mapped) {
						if (!img.dataset.voTangoSrc) img.dataset.voTangoSrc = rawSrc;
						if (img.srcset && !img.dataset.voTangoSrcset) img.dataset.voTangoSrcset = img.srcset;
						img.removeAttribute('srcset');
						img.src = assetUrl(mapped);
					}
				} else if (img.dataset.voTangoSrc) {
					img.src = img.dataset.voTangoSrc;
					if (img.dataset.voTangoSrcset) img.srcset = img.dataset.voTangoSrcset;
					delete img.dataset.voTangoSrc;
					delete img.dataset.voTangoSrcset;
				}
			}
		}
		html.dataset.gtkPanelSystem = String(panelUsesSystemStyle());
		const isRedmond = settings['/Net/ThemeName'] === 'RedmondXP' || settings['/Net/ThemeName'] === 'Redmond';
		const dpi = settings['/Xft/DPI'] > 0 ? settings['/Xft/DPI'] : 96;
		const ui = parseFontName(settings['/Gtk/FontName']);
		const uiPx = isRedmond ? 11 : Math.round(ui.size * (dpi / 72) * 10) / 10;
		html.style.setProperty('--gtk-font-family', isRedmond ? 'Tahoma, "MS Sans Serif", "Open Sans", sans-serif' : ui.cssFamily);
		html.style.setProperty('--gtk-font-size', `${uiPx}px`);
		html.style.setProperty('--gtk-font-weight', String(ui.weight));
		html.style.setProperty('--gtk-font-style', ui.italic ? 'italic' : 'normal');
		const mono = parseFontName(settings['/Gtk/MonospaceFontName']);
		html.style.setProperty('--gtk-mono-font', mono.cssFamily);
		html.style.setProperty('--gtk-mono-scale', String(mono.size / 10));
		html.dataset.gtkMonoCustom = String(settings['/Gtk/MonospaceFontName'] !== xfconfDefaults.xsettings['/Gtk/MonospaceFontName']);
		const antialias = settings['/Xft/Antialias'];
		html.dataset.xftAntialias = antialias === 0 ? 'off' : antialias === 1 ? 'on' : 'default';
		html.style.setProperty('--xft-dpi-scale', String(dpi / 96));
		html.dataset.xftDpi = String(dpi);
		html.dataset.gdkScale = String(settings['/Gdk/WindowScalingFactor']);
		html.dataset.gtkMenuImages = String(settings['/Gtk/MenuImages']);
		html.dataset.gtkButtonImages = String(settings['/Gtk/ButtonImages']);
	};
	const unsubscribe = xfconf.subscribe((change) => {
		if (change.channel === 'xsettings' || change.channel === 'xfce4-panel') apply();
	});
	apply();
	return unsubscribe;
};

// The xfwm4 theme of the same name as a GTK theme, as theme_selection_changed in
// xfce4-settings dialogs/appearance-settings/main.c does when /Xfce/SyncThemes is set.
export const syncXfwmTheme = (name: string): void => {
	if (!xfconf.getProperty('xsettings', '/Xfce/SyncThemes')) return;
	const theme = gtkThemeInfo(name);
	const xfwm = xfwmThemeNames.find((entry) => entry === name);
	if (theme?.xfwm4 && xfwm) xfconf.setProperty('xfwm4', '/general/theme', xfwm);
	else if (name === 'Adwaita' || name === 'Adwaita-dark') xfconf.setProperty('xfwm4', '/general/theme', 'Default');
};
