// fastfetch 2.71.0 src/detection/wmtheme/wmtheme.h and wmtheme_linux.c.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendF, ffStrbufAppendNS, ffStrbufAppendS, ffStrbufFirstIndexS, ffStrbufIgnCaseEqualS, ffStrbufSubstrAfter, ffStrbufSubstrBefore, ffStrbufTrim, ffStrbufTrimSpace } from '../../common/FFstrbuf';
import { ffParsePropFileConfig } from '../../common/impl/properties';
import { ffReadFileBuffer, ffReadFileData, ffSearchUserConfigFile } from '../../common/impl/io_unix';
import { ffSettingsGetGnome, ffSettingsGetXFConf, FF_VARIANT_TYPE_STRING } from '../../common/impl/settings';
import { ffStrSet } from '../../common/strutil';
import { cstr, strtod } from '../../common/libc';
import { ffDetectGTK2, ffDetectGTK3, ffDetectGTK4 } from '../gtk_qt/gtk_qt';
import { ffConnectDisplayServer, FF_DE_PRETTY_GNOME, FF_DE_PRETTY_GNOME_CLASSIC, FF_DE_PRETTY_XFCE4, FF_WM_PRETTY_COSMIC_COMP, FF_WM_PRETTY_ENLIGHTENMENT, FF_WM_PRETTY_KWIN, FF_WM_PRETTY_MARCO, FF_WM_PRETTY_MUFFIN, FF_WM_PRETTY_MUTTER, FF_WM_PRETTY_OPENBOX, FF_WM_PRETTY_XFWM4 } from '../displayserver/displayserver';

async function detectWMThemeFromConfigFile(ff: FF, configFile: string, themeRegex: string, defaultValue: string | null, themeOrError: FFstrbuf): Promise<boolean> {
	if (!(await ffParsePropFileConfig(ff, configFile, themeRegex, themeOrError))) {
		ffStrbufAppendF(themeOrError, "Config file %s doesn't exist", configFile);
		return false;
	}
	if (themeOrError.length === 0) {
		if (defaultValue === null) {
			ffStrbufAppendF(themeOrError, "Couldn't find WM theme in %s", configFile);
			return false;
		}
		ffStrbufAppendS(themeOrError, defaultValue);
		return true;
	}
	// Plasma-generated prefixes
	let idx = ffStrbufFirstIndexS(themeOrError, 'qml_');
	if (idx !== themeOrError.length) ffStrbufSubstrAfter(themeOrError, idx + 3);
	idx = ffStrbufFirstIndexS(themeOrError, 'svg__');
	if (idx !== themeOrError.length) ffStrbufSubstrAfter(themeOrError, idx + 4);
	return true;
}

async function detectWMThemeFromSettings(ff: FF, dconfKey: string, schema: string, path: string | null, key: string, themeOrError: FFstrbuf): Promise<boolean> {
	const theme = (await ffSettingsGetGnome(ff, dconfKey, schema, path, key, FF_VARIANT_TYPE_STRING)).strValue;
	if (!ffStrSet(theme)) {
		ffStrbufAppendS(themeOrError, "Couldn't find WM theme in DConf or GSettings");
		return false;
	}
	ffStrbufAppendS(themeOrError, theme);
	return true;
}

async function detectGTKThemeAsWMTheme(ff: FF, themeOrError: FFstrbuf): Promise<boolean> {
	for (const detect of [ffDetectGTK4, ffDetectGTK3, ffDetectGTK2]) {
		const gtk = await detect(ff);
		if (gtk.theme.length > 0) {
			ffStrbufAppend(themeOrError, gtk.theme);
			return true;
		}
	}
	ffStrbufAppendS(themeOrError, "Couldn't detect GTK4/3/2 theme");
	return false;
}

async function detectMutter(ff: FF, themeOrError: FFstrbuf): Promise<boolean> {
	const theme = (await ffSettingsGetGnome(ff, '/org/gnome/shell/extensions/user-theme/name', 'org.gnome.shell.extensions.user-theme', null, 'name', FF_VARIANT_TYPE_STRING)).strValue;
	if (ffStrSet(theme)) {
		ffStrbufAppendS(themeOrError, theme);
		return true;
	}
	return detectGTKThemeAsWMTheme(ff, themeOrError);
}

async function detectMuffin(ff: FF, themeOrError: FFstrbuf): Promise<boolean> {
	const name = (await ffSettingsGetGnome(ff, '/org/cinnamon/theme/name', 'org.cinnamon.theme', null, 'name', FF_VARIANT_TYPE_STRING)).strValue;
	const theme = (await ffSettingsGetGnome(ff, '/org/cinnamon/desktop/wm/preferences/theme', 'org.cinnamon.desktop.wm.preferences', null, 'theme', FF_VARIANT_TYPE_STRING)).strValue;
	if (name === null && theme === null) {
		ffStrbufAppendS(themeOrError, "Couldn't find muffin theme in GSettings / DConf");
		return false;
	}
	if (name === null) { ffStrbufAppendS(themeOrError, theme); return true; }
	if (theme === null) { ffStrbufAppendS(themeOrError, name); return true; }
	ffStrbufAppendF(themeOrError, '%s (%s)', name, theme);
	return true;
}

async function detectXFWM4(ff: FF, themeOrError: FFstrbuf): Promise<boolean> {
	const theme = (await ffSettingsGetXFConf(ff, 'xfwm4', '/general/theme', FF_VARIANT_TYPE_STRING)).strValue;
	if (theme === null) {
		ffStrbufAppendS(themeOrError, "Couldn't find xfwm4::/general/theme in XFConf");
		return false;
	}
	ffStrbufAppendS(themeOrError, theme);
	return true;
}

async function detectOpenbox(ff: FF, dePrettyName: FFstrbuf, themeOrError: FFstrbuf): Promise<boolean> {
	const absolutePath = new FFstrbuf();
	let configFileSubpath = 'openbox/rc.xml';
	if (ffStrbufIgnCaseEqualS(dePrettyName, 'LXQt')) configFileSubpath = 'openbox/lxqt-rc.xml';
	else if (ffStrbufIgnCaseEqualS(dePrettyName, 'LXDE')) configFileSubpath = 'openbox/lxde-rc.xml';
	if (!(await ffSearchUserConfigFile(ff, ff.instance.state.platform.configDirs, configFileSubpath, absolutePath))) {
		ffStrbufAppendF(themeOrError, 'Couldn\'t find config file "%s"', configFileSubpath);
		return false;
	}
	const content = new FFstrbuf();
	if (!(await ffReadFileBuffer(ff, absolutePath.chars, content))) {
		ffStrbufAppendF(themeOrError, 'Couldn\'t read "%s"', absolutePath.chars);
		return false;
	}
	const c = cstr(content.chars);
	const themeStart = c.indexOf('<theme>');
	const themeEnd = themeStart < 0 ? -1 : c.indexOf('</theme>', themeStart);
	if (themeStart < 0 || themeEnd < 0) {
		ffStrbufAppendF(themeOrError, 'Couldn\'t find theme node in "%s"', absolutePath.chars);
		return false;
	}
	let nameStart = c.indexOf('<name>', themeStart);
	const nameEnd = nameStart < 0 ? -1 : c.indexOf('</name>', nameStart);
	// nameEnd past themeEnd: the name is not the theme's child
	if (nameStart >= 0 && nameEnd >= 0 && nameEnd <= themeEnd) {
		nameStart += '<name>'.length;
		ffStrbufAppendNS(themeOrError, nameEnd - nameStart, c.slice(nameStart));
		ffStrbufTrim(themeOrError, ' ');
		if (themeOrError.length > 0) return true;
	}
	ffStrbufAppendF(themeOrError, 'Couldn\'t find theme name in "%s"', absolutePath.chars);
	return false;
}

async function detectCosmicComp(ff: FF, themeOrError: FFstrbuf): Promise<boolean> {
	const path = new FFstrbuf(ff.instance.state.platform.configDirs[0]?.chars ?? '');
	ffStrbufAppendS(path, 'cosmic/');
	const basePathLength = path.length;
	ffStrbufAppendS(path, 'com.system76.CosmicTheme.Mode/v1/is_dark');
	const isDark = await ffReadFileData(ff, path.chars, 1);
	let variant: string;
	if (isDark !== null && isDark.length === 1) variant = isDark === 't' || isDark === '1' ? 'Dark' : 'Light';
	else {
		ffStrbufAppendF(themeOrError, "Couldn't read cosmic theme mode from %s", path.chars);
		return false;
	}
	ffStrbufSubstrBefore(path, basePathLength);
	const name = new FFstrbuf();
	ffStrbufAppendF(path, 'com.system76.CosmicTheme.%s/v1/name', variant);
	if (await ffReadFileBuffer(ff, path.chars, name)) {
		ffStrbufTrimSpace(name);
		ffStrbufTrim(name, '"');
	}
	ffStrbufSubstrBefore(path, basePathLength);
	if (name.length > 0) ffStrbufAppend(themeOrError, name);
	else ffStrbufAppendS(themeOrError, variant);
	const accent = new FFstrbuf();
	ffStrbufAppendF(path, 'com.system76.CosmicTheme.%s/v1/accent', variant);
	if (await ffReadFileBuffer(ff, path.chars, accent)) {
		const a = cstr(accent.chars);
		const baseStart = a.indexOf('base:');
		const contentStart = baseStart < 0 ? -1 : a.indexOf('(', baseStart);
		if (contentStart >= 0) {
			let depth = 1;
			let contentEnd = contentStart + 1;
			while (contentEnd < a.length && depth > 0) {
				if (a[contentEnd] === '(') ++depth;
				else if (a[contentEnd] === ')') --depth;
				++contentEnd;
			}
			if (depth === 0) {
				const values = [0, 0, 0, 1];
				let ok = true;
				for (let i = 0; i < 4; ++i) {
					const key = ['red:', 'green:', 'blue:', 'alpha:'][i];
					let componentStart = a.indexOf(key, contentStart);
					if (componentStart < 0 || componentStart >= contentEnd) { ok = false; break; }
					componentStart += key.length;
					const [value, end] = strtod(a, componentStart);
					if (end === componentStart) { ok = false; break; }
					values[i] = value;
				}
				if (ok) {
					const to8 = (v: number) => (v <= 0 ? 0 : v >= 1 ? 255 : Math.trunc(v * 255 + 0.5) >>> 0);
					const [r, g, b, al] = values.map(to8);
					const rgb = ((r << 16) | (g << 8) | b) >>> 0;
					if (al === 255) ffStrbufAppendF(themeOrError, ' - #%06X', rgb);
					else ffStrbufAppendF(themeOrError, ' - #%06X%02X', rgb, al);
				}
			}
		}
	}
	ffStrbufSubstrBefore(path, basePathLength);
	if (name.length > 0) ffStrbufAppendF(themeOrError, ' (%s)', variant);
	return true;
}

export async function ffDetectWmTheme(ff: FF, themeOrError: FFstrbuf): Promise<boolean> {
	const wm = await ffConnectDisplayServer(ff);
	if (wm.wmPrettyName.length === 0) {
		ffStrbufAppendS(themeOrError, 'WM Theme needs successful WM detection');
		return false;
	}
	const is = (n: string) => ffStrbufIgnCaseEqualS(wm.wmPrettyName, n);
	if (is(FF_WM_PRETTY_KWIN)) return detectWMThemeFromConfigFile(ff, 'kwinrc', 'theme =', 'Breeze', themeOrError);
	if (is(FF_WM_PRETTY_COSMIC_COMP)) return detectCosmicComp(ff, themeOrError);
	if (is(FF_WM_PRETTY_XFWM4) || (is('labwc') && ffStrbufIgnCaseEqualS(wm.dePrettyName, FF_DE_PRETTY_XFCE4))) return detectXFWM4(ff, themeOrError);
	if (is(FF_WM_PRETTY_MUTTER)) {
		if (ffStrbufIgnCaseEqualS(wm.dePrettyName, FF_DE_PRETTY_GNOME) || ffStrbufIgnCaseEqualS(wm.dePrettyName, FF_DE_PRETTY_GNOME_CLASSIC)) return detectMutter(ff, themeOrError);
		return detectGTKThemeAsWMTheme(ff, themeOrError);
	}
	if (is(FF_WM_PRETTY_MUFFIN)) return detectMuffin(ff, themeOrError);
	if (is(FF_WM_PRETTY_MARCO)) return detectWMThemeFromSettings(ff, '/org/mate/Marco/general/theme', 'org.mate.Marco.general', null, 'theme', themeOrError);
	if (is(FF_WM_PRETTY_OPENBOX)) return detectOpenbox(ff, wm.dePrettyName, themeOrError);
	if (is(FF_WM_PRETTY_ENLIGHTENMENT)) return detectGTKThemeAsWMTheme(ff, themeOrError);
	ffStrbufAppendS(themeOrError, 'Unknown WM: ');
	ffStrbufAppend(themeOrError, wm.wmPrettyName);
	return false;
}
