// fastfetch 2.71.0 src/detection/gtk_qt/gtk_qt.h, gtk.c and qt.c.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendC, ffStrbufAppendS, ffStrbufAppendSInt, ffStrbufAppendUtf32CodePoint, ffStrbufClear, ffStrbufEqualS, ffStrbufIgnCaseEqualS, ffStrbufSetNS, ffStrbufSetS, ffStrbufStartsWithC } from '../../common/FFstrbuf';
import { ffCacheGet } from '../../common/impl/FFcache';
import { ffParsePropFileConfig, ffParsePropFileConfigValues, ffParsePropFileValue, ffParsePropFileValues, ffParsePropLine } from '../../common/impl/properties';
import { ffSettingsGetDConf, ffSettingsGetEnlightenmentProperty, ffSettingsGetGnome, ffSettingsGetXFConf, ffSettingsGetXFConfFirstMatch, FF_VARIANT_TYPE_INT, FF_VARIANT_TYPE_STRING, type FFEnlightenmentSettings } from '../../common/impl/settings';
import { ffStrEquals, ffStrEqualsIgnCase } from '../../common/strutil';
import { isxdigit } from '../../common/libc';
import { ffConnectDisplayServer, FF_DE_PRETTY_BUDGIE, FF_DE_PRETTY_CINNAMON, FF_DE_PRETTY_ENLIGHTENMENT, FF_DE_PRETTY_GNOME, FF_DE_PRETTY_GNOME_CLASSIC, FF_DE_PRETTY_LXQT, FF_DE_PRETTY_MATE, FF_DE_PRETTY_NEBIDE, FF_DE_PRETTY_PLASMA, FF_DE_PRETTY_UNITY, FF_DE_PRETTY_XFCE4 } from '../displayserver/displayserver';

export interface FFGTKResult { theme: FFstrbuf; icons: FFstrbuf; font: FFstrbuf; cursor: FFstrbuf; cursorSize: FFstrbuf; wallpaper: FFstrbuf }
export interface FFQtResult { widgetStyle: FFstrbuf; colorScheme: FFstrbuf; icons: FFstrbuf; font: FFstrbuf; wallpaper: FFstrbuf }

// ---- gtk.c ----

const allPropertiesSet = (result: FFGTKResult): boolean => result.theme.length > 0 && result.icons.length > 0 && result.font.length > 0;

interface FFGTKSettings { theme: FFstrbuf; icons: FFstrbuf; font: FFstrbuf; cursor: FFstrbuf; wallpaper: FFstrbuf; cursorSize: number }

function applyGTKSettings(result: FFGTKResult, settings: FFGTKSettings): void {
	if (result.theme.length === 0) ffStrbufAppend(result.theme, settings.theme);
	if (result.icons.length === 0) ffStrbufAppend(result.icons, settings.icons);
	if (result.font.length === 0) ffStrbufAppend(result.font, settings.font);
	if (result.cursor.length === 0) ffStrbufAppend(result.cursor, settings.cursor);
	if (result.cursorSize.length === 0 && settings.cursorSize > 0) ffStrbufAppendSInt(result.cursorSize, settings.cursorSize);
	if (result.wallpaper.length === 0) ffStrbufAppend(result.wallpaper, settings.wallpaper);
}

// sscanf (key, "/backdrop/screen0/monitor%*[^/]/workspace0/last-image%n", &count) == 0: skip
function testXfconfWallpaperPropKey(key: string): boolean {
	const prefix = '/backdrop/screen0/monitor';
	if (!key.startsWith(prefix)) return true;
	let i = prefix.length;
	const st = i;
	while (i < key.length && key[i] !== '/' && key[i] !== '\0') i++;
	if (i === st) return true;
	return !key.startsWith('/workspace0/last-image', i);
}

async function initGTKSettings(ff: FF): Promise<FFGTKSettings> {
	const settings: FFGTKSettings = { theme: new FFstrbuf(), icons: new FFstrbuf(), font: new FFstrbuf(), cursor: new FFstrbuf(), wallpaper: new FFstrbuf(), cursorSize: 0 };
	let themeName: string | null = null, iconsName: string | null = null, fontName: string | null = null, cursorTheme: string | null = null, wallpaper: string | null = null;
	let cursorSize = 0;
	const wmde = await ffConnectDisplayServer(ff);
	const S = FF_VARIANT_TYPE_STRING, I = FF_VARIANT_TYPE_INT;
	if (wmde.dePrettyName.length > 0) {
		const de = (n: string) => ffStrbufIgnCaseEqualS(wmde.dePrettyName, n);
		const gnome = async (base: string, schema: string, bgKey: string, bgSchema: string, bgGKey: string, cursorBase = base, cursorSchema = schema) => {
			themeName = (await ffSettingsGetGnome(ff, base + '/gtk-theme', schema, null, 'gtk-theme', S)).strValue;
			iconsName = (await ffSettingsGetGnome(ff, base + '/icon-theme', schema, null, 'icon-theme', S)).strValue;
			fontName = (await ffSettingsGetGnome(ff, base + '/font-name', schema, null, 'font-name', S)).strValue;
			cursorTheme = (await ffSettingsGetGnome(ff, cursorBase + '/cursor-theme', cursorSchema, null, 'cursor-theme', S)).strValue;
			cursorSize = (await ffSettingsGetGnome(ff, cursorBase + '/cursor-size', cursorSchema, null, 'cursor-size', I)).intValue;
			wallpaper = (await ffSettingsGetGnome(ff, bgKey, bgSchema, null, bgGKey, S)).strValue;
		};
		if (de(FF_DE_PRETTY_XFCE4)) {
			themeName = (await ffSettingsGetXFConf(ff, 'xsettings', '/Net/ThemeName', S)).strValue;
			iconsName = (await ffSettingsGetXFConf(ff, 'xsettings', '/Net/IconThemeName', S)).strValue;
			fontName = (await ffSettingsGetXFConf(ff, 'xsettings', '/Gtk/FontName', S)).strValue;
			cursorTheme = (await ffSettingsGetXFConf(ff, 'xsettings', '/Gtk/CursorThemeName', S)).strValue;
			cursorSize = (await ffSettingsGetXFConf(ff, 'xsettings', '/Gtk/CursorThemeSize', I)).intValue;
			wallpaper = (await ffSettingsGetXFConfFirstMatch(ff, 'xfce4-desktop', '/backdrop/screen0', S, testXfconfWallpaperPropKey)).strValue;
		} else if (de(FF_DE_PRETTY_CINNAMON)) {
			await gnome('/org/cinnamon/desktop/interface', 'org.cinnamon.desktop.interface', '/org/cinnamon/desktop/background/picture-uri', 'org.cinnamon.desktop.background', 'picture-uri');
		} else if (de(FF_DE_PRETTY_MATE)) {
			await gnome('/org/mate/interface', 'org.mate.interface', '/org/mate/desktop/background', 'org.mate.background', 'picture-filename', '/org/mate/peripherals-mouse', 'org.mate.peripherals-mouse');
		} else if (de(FF_DE_PRETTY_GNOME) || de(FF_DE_PRETTY_GNOME_CLASSIC) || de(FF_DE_PRETTY_UNITY) || de(FF_DE_PRETTY_BUDGIE) || de(FF_DE_PRETTY_NEBIDE)) {
			await gnome('/org/gnome/desktop/interface', 'org.gnome.desktop.interface', '/org/gnome/desktop/background/picture-uri', 'org.gnome.desktop.background', 'picture-uri');
		} else if (de(FF_DE_PRETTY_ENLIGHTENMENT)) {
			const e: FFEnlightenmentSettings = { theme: null, icon_theme: null, use_e_cursor: false, cursor_size: 0, desktop_default_background: null, font: null };
			if (await ffSettingsGetEnlightenmentProperty(ff, e)) {
				themeName = e.theme; iconsName = e.icon_theme; fontName = e.font;
				cursorTheme = e.use_e_cursor ? 'Enlightenment' : 'Application';
				cursorSize = e.cursor_size; wallpaper = e.desktop_default_background;
			}
		}
	} else {
		// standalone WMs: DConf only, so keys the user never set stay unset
		themeName = (await ffSettingsGetDConf(ff, '/org/gnome/desktop/interface/gtk-theme', S)).strValue;
		iconsName = (await ffSettingsGetDConf(ff, '/org/gnome/desktop/interface/icon-theme', S)).strValue;
		fontName = (await ffSettingsGetDConf(ff, '/org/gnome/desktop/interface/font-name', S)).strValue;
		cursorTheme = (await ffSettingsGetDConf(ff, '/org/gnome/desktop/interface/cursor-theme', S)).strValue;
		cursorSize = (await ffSettingsGetDConf(ff, '/org/gnome/desktop/interface/cursor-size', I)).intValue;
	}
	ffStrbufSetS(settings.theme, themeName);
	ffStrbufSetS(settings.icons, iconsName);
	ffStrbufSetS(settings.font, fontName);
	ffStrbufSetS(settings.cursor, cursorTheme);
	ffStrbufSetS(settings.wallpaper, wallpaper);
	settings.cursorSize = cursorSize;
	return settings;
}

async function detectGTKFromConfigFile(ff: FF, filename: string, result: FFGTKResult): Promise<void> {
	await ffParsePropFileValues(ff, filename, [
		{ start: 'gtk-theme-name =', buffer: result.theme }, { start: 'gtk-icon-theme-name =', buffer: result.icons }, { start: 'gtk-font-name =', buffer: result.font },
		{ start: 'gtk-cursor-theme-name =', buffer: result.cursor }, { start: 'gtk-cursor-theme-size =', buffer: result.cursorSize },
	]);
}

async function detectGTKFromConfigDir(ff: FF, configDir: string, version: string, result: FFGTKResult): Promise<void> {
	await detectGTKFromConfigFile(ff, configDir + 'gtk-' + version + '.0/settings.ini', result);
	if (allPropertiesSet(result)) return;
	await detectGTKFromConfigFile(ff, configDir + 'gtk-' + version + '.0/gtkrc', result);
	if (allPropertiesSet(result)) return;
	await detectGTKFromConfigFile(ff, configDir + 'gtkrc-' + version + '.0', result);
	if (allPropertiesSet(result)) return;
	await detectGTKFromConfigFile(ff, configDir + '.gtkrc-' + version + '.0', result);
}

async function detectGTK(ff: FF, version: string, result: FFGTKResult): Promise<void> {
	// Mate, Cinnamon, GNOME, Unity, Budgie keep the theme in dconf; elsewhere this does nothing
	applyGTKSettings(result, await ffCacheGet(ff, 'gtk-settings', () => initGTKSettings(ff)));
	if (allPropertiesSet(result)) return;
	for (const configDir of ff.instance.state.platform.configDirs) {
		await detectGTKFromConfigDir(ff, configDir.chars, version, result);
		if (allPropertiesSet(result)) break;
	}
}

function detectGTKVersion(ff: FF, version: string): Promise<FFGTKResult> {
	return ffCacheGet(ff, 'gtk' + version, async () => {
		const s = () => new FFstrbuf();
		const result: FFGTKResult = { theme: s(), icons: s(), font: s(), cursor: s(), cursorSize: s(), wallpaper: s() };
		await detectGTK(ff, version, result);
		return result;
	});
}
export const ffDetectGTK2 = (ff: FF): Promise<FFGTKResult> => detectGTKVersion(ff, '2');
export const ffDetectGTK3 = (ff: FF): Promise<FFGTKResult> => detectGTKVersion(ff, '3');
export const ffDetectGTK4 = (ff: FF): Promise<FFGTKResult> => detectGTKVersion(ff, '4');

// ---- qt.c ----

const allValuesSet = (result: FFQtResult): boolean => result.widgetStyle.length > 0 && result.colorScheme.length > 0 && result.icons.length > 0 && result.font.length > 0 && result.wallpaper.length > 0;

const PLASMA_CATEGORY_GENERAL = 0, PLASMA_CATEGORY_KDE = 1, PLASMA_CATEGORY_ICONS = 2, PLASMA_CATEGORY_OTHER = 3;

// getline over the file: lines keep their '\n' and end at a NUL
function fileLines(text: string): string[] {
	const out: string[] = [];
	let i = 0;
	while (i < text.length) {
		const j = text.indexOf('\n', i);
		const line = j < 0 ? text.slice(i) : text.slice(i, j + 1);
		out.push(line.split('\0')[0]);
		if (j < 0) break;
		i = j + 1;
	}
	return out;
}

async function detectPlasmaFromFile(ff: FF, filename: string, result: FFQtResult): Promise<boolean> {
	const text = await ff.guest.readFile(filename);
	if (text === null) return false;
	let category = PLASMA_CATEGORY_OTHER;
	for (const line of fileLines(text)) {
		if (line[0] === '[') {
			// sscanf (line, "[%31[^]]", categoryName); an empty match leaves the buffer as it was
			const m = /^\[([^\]]{1,31})/.exec(line);
			const categoryName = m ? m[1] : '';
			if (ffStrEqualsIgnCase(categoryName, 'General')) category = PLASMA_CATEGORY_GENERAL;
			else if (ffStrEqualsIgnCase(categoryName, 'KDE')) category = PLASMA_CATEGORY_KDE;
			else if (ffStrEqualsIgnCase(categoryName, 'Icons')) category = PLASMA_CATEGORY_ICONS;
			else category = PLASMA_CATEGORY_OTHER;
			continue;
		}
		if (category === PLASMA_CATEGORY_KDE && result.widgetStyle.length === 0) ffParsePropLine(line, 'widgetStyle =', result.widgetStyle);
		else if (category === PLASMA_CATEGORY_ICONS && result.icons.length === 0) ffParsePropLine(line, 'Theme =', result.icons);
		else if (category === PLASMA_CATEGORY_GENERAL) {
			if (result.colorScheme.length === 0) ffParsePropLine(line, 'ColorScheme =', result.colorScheme);
			if (result.font.length === 0) ffParsePropLine(line, 'font =', result.font);
			// before Plasma 5.23 the key was "Font"
			if (result.font.length === 0) ffParsePropLine(line, 'Font =', result.font);
		}
	}
	return true;
}

async function detectPlasma(ff: FF, result: FFQtResult): Promise<void> {
	let foundAFile = false;
	for (const configDir of ff.instance.state.platform.configDirs) {
		if (await detectPlasmaFromFile(ff, configDir.chars + 'kdeglobals', result)) foundAFile = true;
		await ffParsePropFileValue(ff, configDir.chars + 'plasma-org.kde.plasma.desktop-appletsrc', 'Image=', result.wallpaper);
		if (allValuesSet(result)) return;
	}
	if (!foundAFile) return;
	// Plasma drops keys left at their default from the file
	if (result.widgetStyle.length === 0) ffStrbufAppendS(result.widgetStyle, 'Breeze');
	if (result.colorScheme.length === 0) ffStrbufAppendS(result.colorScheme, 'BreezeLight');
	if (result.icons.length === 0) ffStrbufAppendS(result.icons, 'Breeze');
	if (result.font.length === 0) ffStrbufAppendS(result.font, 'Noto Sans, 10');
}

async function detectLXQt(ff: FF, result: FFQtResult): Promise<void> {
	await ffParsePropFileConfigValues(ff, 'lxqt/lxqt.conf', [{ start: 'style = ', buffer: result.widgetStyle }, { start: 'icon_theme = ', buffer: result.icons }, { start: 'font = ', buffer: result.font }]);
	await ffParsePropFileConfig(ff, 'pcmanfm-qt/lxqt/settings.conf', 'Wallpaper=', result.wallpaper);
}

async function detectQtCt(ff: FF, qver: string, result: FFQtResult): Promise<void> {
	const file = 'qt' + qver + 'ct/qt' + qver + 'ct.conf';
	const font = new FFstrbuf();
	await ffParsePropFileConfigValues(ff, file, [{ start: 'style=', buffer: result.widgetStyle }, { start: 'icon_theme=', buffer: result.icons }, { start: 'general=', buffer: font }]);
	if (ffStrbufStartsWithC(font, '@')) {
		// a QVariant-encoded value (fastfetch #1053): qt.c copies 5 bytes of the file name
		ffStrbufSetNS(font, 5, file);
	} else if (qver === '5') {
		// fastfetch #1864: \xHHHH escapes
		const p = font.chars;
		let i = 0;
		while (i < p.length && p[i] !== '\0') {
			if (p[i] === '\\' && p[i + 1] === 'x' && isxdigit(p[i + 2]) && isxdigit(p[i + 3]) && isxdigit(p[i + 4]) && isxdigit(p[i + 5])) {
				ffStrbufAppendUtf32CodePoint(result.font, parseInt(p.slice(i + 2, i + 6), 16));
				i += 6;
			} else ffStrbufAppendC(result.font, p[i++]);
		}
	} else {
		result.font.chars = font.chars;
		ffStrbufClear(font);
	}
}

async function detectKvantum(ff: FF, result: FFQtResult): Promise<void> {
	await ffParsePropFileConfigValues(ff, 'Kvantum/kvantum.kvconfig', [{ start: 'theme=', buffer: result.widgetStyle }]);
}

export function ffDetectQt(ff: FF): Promise<FFQtResult> {
	return ffCacheGet(ff, 'qt', async () => {
		const s = () => new FFstrbuf();
		const qt: FFQtResult = { widgetStyle: s(), colorScheme: s(), icons: s(), font: s(), wallpaper: s() };
		const wmde = await ffConnectDisplayServer(ff);
		if (ffStrbufIgnCaseEqualS(wmde.dePrettyName, FF_DE_PRETTY_PLASMA)) await detectPlasma(ff, qt);
		else if (ffStrbufIgnCaseEqualS(wmde.dePrettyName, FF_DE_PRETTY_LXQT)) await detectLXQt(ff, qt);
		else {
			const qPlatformTheme = ff.guest.env.QT_QPA_PLATFORMTHEME;
			if (qPlatformTheme !== undefined && (ffStrEquals(qPlatformTheme, 'qt5ct') || ffStrEquals(qPlatformTheme, 'qt6ct'))) await detectQtCt(ff, qPlatformTheme[2], qt);
		}
		if (ffStrbufEqualS(qt.widgetStyle, 'kvantum') || ffStrbufEqualS(qt.widgetStyle, 'kvantum-dark')) {
			ffStrbufClear(qt.widgetStyle);
			await detectKvantum(ff, qt);
		}
		return qt;
	});
}
