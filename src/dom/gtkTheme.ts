// xsettings consumer for the HTML desktop: GTK theme palettes, fonts, font rendering and
// window scaling. Arc palettes are evaluated from the vendored Arc release in themes/arc/
// (gtk-3.0/_colors.scss, GPL-3.0); see themes/arc/SOURCE and docs/XFCE_APPEARANCE_SOURCE.md.
import { xfconf, xfconfDefaults, xfwmThemeNames } from './xfconf';
import './gtkTheme.css';

export interface FontDescription {
	family: string;
	cssFamily: string;
	weight: number;
	italic: boolean;
	size: number;
}

// Only the fonts vibeOS loads are offered (STYLE.md); Pango aliases map onto them.
export const fontFamilies = ['Open Sans', 'Inconsolata', 'Roboto Mono'] as const;
const familyAliases: Record<string, string> = {
	sans: 'Open Sans',
	'sans-serif': 'Open Sans',
	serif: 'Open Sans',
	monospace: 'Inconsolata',
	mono: 'Inconsolata',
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
	const family = (fontFamilies as readonly string[]).includes(name) ? name : (alias ?? 'Open Sans');
	const generic = family === 'Open Sans' ? 'sans-serif' : 'monospace';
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
const arcComment = 'A flat theme with transparent elements';
const arcTheme = (name: string, variant: ArcVariant): GtkThemeInfo => {
	const palette = arcPalette(variant);
	return {
		name,
		components: 'Gtk3, Xfwm4',
		comment: arcComment,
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
	cssTheme('Adwaita', 'GNOME default style approximated by a vibeOS stylesheet', ['#2e3436', '#f6f5f4', '#3584e4']),
	cssTheme('Adwaita-dark', 'Dark GNOME style approximated by a vibeOS stylesheet', ['#eeeeec', '#353535', '#3584e4']),
	arcTheme('Arc', 'light'),
	arcTheme('Arc-Dark', 'dark'),
	arcTheme('Arc-Darker', 'darker'),
	arcTheme('Arc-Lighter', 'lighter'),
	cssTheme('Greybird', 'Xfce style approximated by a vibeOS stylesheet', ['#3c3c3c', '#cecece', '#398ee7']),
	cssTheme('HighContrast', 'High contrast style approximated by a vibeOS stylesheet', ['#ffffff', '#000000', '#ffec00']),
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
		html.dataset.gtkPanelSystem = String(panelUsesSystemStyle());
		const dpi = settings['/Xft/DPI'] > 0 ? settings['/Xft/DPI'] : 96;
		const ui = parseFontName(settings['/Gtk/FontName']);
		const uiPx = Math.round(ui.size * (dpi / 72) * 10) / 10;
		html.style.setProperty('--gtk-font-family', ui.cssFamily);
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
