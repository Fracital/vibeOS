// fastfetch 2.71.0 src/detection/terminalfont/terminalfont_linux.c
// (ffDetectTerminalFontPlatform, non-Android, non-Haiku).
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendF, ffStrbufAppendS, ffStrbufFirstIndexC, ffStrbufIgnCaseEqualS, ffStrbufLines, ffStrbufSetStatic, ffStrbufStartsWithIgnCaseS, ffStrbufSubstrAfter, ffStrbufSubstrBefore, ffStrbufSubstrBeforeLastC, ffStrbufTrim, ffStrbufAppend } from '../../common/FFstrbuf';
import { ffFontInitPango, ffFontInitQt, ffFontInitValues, ffFontInitXft, ffFontInitXlfd } from '../../common/impl/font';
import { ffAppendFileBuffer, ffReadFileBuffer, ffSearchUserConfigFile } from '../../common/impl/io_unix';
import { ffParsePropFileConfig, ffParsePropFileConfigValues, ffParsePropFileData, ffParsePropFileHomeValues, ffParsePropLine } from '../../common/impl/properties';
import { ffSettingsGetGnome, ffSettingsGetGSettings, ffSettingsGetXFConf, FF_VARIANT_TYPE_BOOL, FF_VARIANT_TYPE_STRING } from '../../common/impl/settings';
import { ffBinaryExtractStrings } from '../../common/impl/binary_linux';
import { ffStrEquals, ffStrSet, ffStrStartsWith } from '../../common/strutil';
import { sprintf } from '../../common/libc';
import { yyjsonRead, yyjson_get_str, yyjson_is_obj, yyjson_obj_get, YYJSON_READ_ALLOW_COMMENTS, YYJSON_READ_ALLOW_TRAILING_COMMAS } from '../../3rdparty/yyjson';
import { ffConnectDisplayServer } from '../displayserver/displayserver';
import type { FFTerminalResult } from '../terminalshell/terminalshell';
import type { FFTerminalFontResult } from './terminalfont';

async function getSystemMonospaceFont(ff: FF): Promise<string | null> {
	const wmde = await ffConnectDisplayServer(ff);
	if (ffStrbufIgnCaseEqualS(wmde.dePrettyName, 'Cinnamon')) {
		const f = (await ffSettingsGetGnome(ff, '/org/cinnamon/desktop/interface/monospace-font-name', 'org.cinnamon.desktop.interface', null, 'monospace-font-name', FF_VARIANT_TYPE_STRING)).strValue;
		if (ffStrSet(f)) return f;
	} else if (ffStrbufIgnCaseEqualS(wmde.dePrettyName, 'Mate')) {
		const f = (await ffSettingsGetGnome(ff, '/org/mate/interface/monospace-font-name', 'org.mate.interface', null, 'monospace-font-name', FF_VARIANT_TYPE_STRING)).strValue;
		if (ffStrSet(f)) return f;
	}
	return (await ffSettingsGetGnome(ff, '/org/gnome/desktop/interface/monospace-font-name', 'org.gnome.desktop.interface', null, 'monospace-font-name', FF_VARIANT_TYPE_STRING)).strValue;
}

async function systemMonospaceOrError(ff: FF, terminalFont: FFTerminalFontResult): Promise<void> {
	const fontName = await getSystemMonospaceFont(ff);
	if (ffStrSet(fontName)) ffFontInitPango(terminalFont.font, fontName!);
	else ffStrbufAppendS(terminalFont.error, "Couldn't get system monospace font name from GSettings / DConf");
}

async function detectKgx(ff: FF, terminalFont: FFTerminalFontResult): Promise<void> {
	// kgx (GNOME Console) has no profiles
	if (!(await ffSettingsGetGnome(ff, '/org/gnome/Console/use-system-font', 'org.gnome.Console', null, 'use-system-font', FF_VARIANT_TYPE_BOOL)).boolValue) {
		const fontName = (await ffSettingsGetGnome(ff, '/org/gnome/Console/custom-font', 'org.gnome.Console', null, 'custom-font', FF_VARIANT_TYPE_STRING)).strValue;
		if (ffStrSet(fontName)) ffFontInitPango(terminalFont.font, fontName!);
		else ffStrbufAppendF(terminalFont.error, "Couldn't get terminal font from GSettings (org.gnome.Console::custom-font)");
	} else await systemMonospaceOrError(ff, terminalFont);
}

async function detectPtyxis(ff: FF, terminalFont: FFTerminalFontResult): Promise<void> {
	if (!(await ffSettingsGetGnome(ff, '/org/gnome/Ptyxis/use-system-font', 'org.gnome.Ptyxis', null, 'use-system-font', FF_VARIANT_TYPE_BOOL)).boolValue) {
		const fontName = (await ffSettingsGetGnome(ff, '/org/gnome/Ptyxis/font-name', 'org.gnome.Ptyxis', null, 'font-name', FF_VARIANT_TYPE_STRING)).strValue;
		if (ffStrSet(fontName)) ffFontInitPango(terminalFont.font, fontName!);
		else ffStrbufAppendF(terminalFont.error, "Couldn't get terminal font from GSettings (org.gnome.Ptyxis::font-name)");
	} else await systemMonospaceOrError(ff, terminalFont);
}

async function detectFromGSettings(ff: FF, profilePath: string, profileList: string, profile: string, defaultProfileKey: string, terminalFont: FFTerminalFontResult): Promise<void> {
	const defaultProfile = (await ffSettingsGetGSettings(ff, profileList, null, defaultProfileKey, FF_VARIANT_TYPE_STRING)).strValue;
	if (!ffStrSet(defaultProfile)) {
		ffStrbufAppendF(terminalFont.error, 'Could not get default profile from gsettings: %s', profileList);
		return;
	}
	const path = profilePath + defaultProfile + '/';
	if (!(await ffSettingsGetGSettings(ff, profile, path, 'use-system-font', FF_VARIANT_TYPE_BOOL)).boolValue) {
		const fontName = (await ffSettingsGetGSettings(ff, profile, path, 'font', FF_VARIANT_TYPE_STRING)).strValue;
		if (ffStrSet(fontName)) ffFontInitPango(terminalFont.font, fontName!);
		else ffStrbufAppendF(terminalFont.error, "Couldn't get terminal font from GSettings (%s::%s::font)", profile, path);
	} else await systemMonospaceOrError(ff, terminalFont);
}

async function detectFromConfigFile(ff: FF, configFile: string, start: string, terminalFont: FFTerminalFontResult): Promise<void> {
	const fontName = new FFstrbuf();
	await ffParsePropFileConfig(ff, configFile, start, fontName);
	if (fontName.length === 0) ffStrbufAppendF(terminalFont.error, "Couldn't find %s in .config/%s", start, configFile);
	else ffFontInitPango(terminalFont.font, fontName.chars);
}

async function detectKonsole(ff: FF, terminalFont: FFTerminalFontResult, rcFile: string): Promise<void> {
	const profile = new FFstrbuf();
	if (!(await ffParsePropFileConfig(ff, rcFile, 'DefaultProfile =', profile))) {
		ffStrbufAppendF(terminalFont.error, 'Configuration ".config/%s" doesn\'t exist', rcFile);
		return;
	}
	if (profile.length === 0) {
		ffStrbufAppendS(terminalFont.error, 'Built-in profile is used');
		return;
	}
	const profilePath = new FFstrbuf('konsole/');
	ffStrbufAppend(profilePath, profile);
	const fontName = new FFstrbuf();
	await ffParsePropFileData(ff, profilePath.chars, 'Font =', fontName);
	if (fontName.length === 0) ffStrbufAppendF(terminalFont.error, 'Couldn\'t find "Font=%%[^\\n]" in "%s"', profilePath.chars);
	else ffFontInitQt(terminalFont.font, fontName.chars);
}

async function detectXFCETerminal(ff: FF, terminalFont: FFTerminalFontResult): Promise<void> {
	const useSysFont = new FFstrbuf();
	const fontName = new FFstrbuf();
	let path = 'xfce4/xfconf/xfce-perchannel-xml/xfce4-terminal.xml';
	let configFound = await ffParsePropFileConfigValues(ff, path, [{ start: '<property name="font-use-system" type="bool" value="', buffer: useSysFont }, { start: '<property name="font-name" type="string" value="', buffer: fontName }]);
	if (configFound) {
		ffStrbufSubstrBeforeLastC(useSysFont, '"');
		ffStrbufSubstrBeforeLastC(fontName, '"');
	} else {
		path = 'xfce4/terminal/terminalrc';
		configFound = await ffParsePropFileConfigValues(ff, path, [{ start: 'FontUseSystem = ', buffer: useSysFont }, { start: 'FontName = ', buffer: fontName }]);
	}
	if (configFound && (useSysFont.length === 0 || ffStrbufIgnCaseEqualS(useSysFont, 'false'))) {
		if (fontName.length === 0) ffStrbufAppendF(terminalFont.error, "Couldn't find FontName in %s", path);
		else ffFontInitPango(terminalFont.font, fontName.chars);
	} else {
		const systemFontName = (await ffSettingsGetXFConf(ff, 'xsettings', '/Gtk/MonospaceFontName', FF_VARIANT_TYPE_STRING)).strValue;
		if (ffStrSet(systemFontName)) ffFontInitPango(terminalFont.font, systemFontName!);
		else ffStrbufAppendS(terminalFont.error, "Couldn't find xsettings::/Gtk/MonospaceFontName in XFConf");
	}
}

// getline over the file: lines keep their '\n' and end at a NUL
function fileLines(text: string): string[] {
	const out: string[] = [];
	let i = 0;
	while (i < text.length) {
		const j = text.indexOf('\n', i);
		out.push((j < 0 ? text.slice(i) : text.slice(i, j + 1)).split('\0')[0]);
		if (j < 0) break;
		i = j + 1;
	}
	return out;
}

async function detectDeepinTerminal(ff: FF, terminalFont: FFTerminalFontResult): Promise<void> {
	const fontName = new FFstrbuf(), fontSize = new FFstrbuf();
	const profile = new FFstrbuf();
	await ffSearchUserConfigFile(ff, ff.instance.state.platform.configDirs, 'deepin/deepin-terminal/config.conf', profile);
	const text = await ff.guest.readFile(profile.chars);
	if (text !== null) {
		const lines = fileLines(text);
		let i = 0;
		for (let count = 0; i < lines.length && count < 2;) {
			const line = lines[i++];
			if (ffStrEquals(line, '[basic.interface.font]\n')) {
				if (i < lines.length) ffParsePropLine(lines[i++], 'value=', fontName);
				++count;
			} else if (ffStrEquals(line, '[basic.interface.font_size]\n')) {
				if (i < lines.length) ffParsePropLine(lines[i++], 'value=', fontSize);
				++count;
			}
		}
	}
	if (fontName.length === 0) ffStrbufAppendS(fontName, 'Noto Sans Mono');
	if (fontSize.length === 0) ffStrbufAppendS(fontSize, '11');
	ffFontInitValues(terminalFont.font, fontName.chars, fontSize.chars);
}

async function detectFootTerminal(ff: FF, terminalFont: FFTerminalFontResult): Promise<void> {
	const font = new FFstrbuf();
	if (!(await ffParsePropFileConfig(ff, 'foot/foot.ini', 'font=', font)) || !ffStrSet(font.chars)) {
		ffFontInitValues(terminalFont.font, 'monospace', '8');
		return;
	}
	// foot splits the list on commas into fallback fonts, each a fontconfig pattern
	const comma = ffStrbufFirstIndexC(font, ',');
	if (comma !== font.length) {
		if (comma + 1 < font.length) ffFontInitXft(terminalFont.fallback, font.chars.slice(comma + 1));
		ffStrbufSubstrBefore(font, comma);
	}
	ffFontInitXft(terminalFont.font, font.chars);
}

async function detectQTerminal(ff: FF, terminalFont: FFTerminalFontResult): Promise<void> {
	const fontName = new FFstrbuf(), fontSize = new FFstrbuf();
	await ffParsePropFileConfigValues(ff, 'qterminal.org/qterminal.ini', [{ start: 'fontFamily=', buffer: fontName }, { start: 'fontSize=', buffer: fontSize }]);
	if (fontName.length === 0) ffStrbufAppendS(fontName, 'monospace');
	if (fontSize.length === 0) ffStrbufAppendS(fontSize, '12');
	ffFontInitValues(terminalFont.font, fontName.chars, fontSize.chars);
}

async function detectXterm(ff: FF, terminalFont: FFTerminalFontResult): Promise<void> {
	const fontName = new FFstrbuf(), fontSize = new FFstrbuf();
	await ffParsePropFileHomeValues(ff, '.Xresources', [{ start: 'xterm*faceName:', buffer: fontName }, { start: 'xterm*faceSize:', buffer: fontSize }]);
	if (fontName.length === 0) await ffParsePropFileHomeValues(ff, '.Xresources', [{ start: 'xterm.vt100.faceName:', buffer: fontName }, { start: 'xterm.vt100.faceSize:', buffer: fontSize }]);
	if (fontName.length === 0) ffStrbufAppendS(fontName, 'fixed');
	if (fontSize.length === 0) ffStrbufAppendS(fontSize, '8.0');
	ffFontInitValues(terminalFont.font, fontName.chars, fontSize.chars);
}

async function detectSt(ff: FF, terminalFont: FFTerminalFontResult, terminal: FFTerminalResult): Promise<void> {
	const size = sprintf('/proc/%u/cmdline', terminal.pid);
	const font = new FFstrbuf();
	if (!(await ffAppendFileBuffer(ff, size, font))) {
		ffStrbufAppendF(terminalFont.error, 'Failed to open %s', size);
		return;
	}
	// memmem (font, "\0-f" plus its NUL): the argument of `-f`
	const p = font.chars.indexOf('\0-f\0');
	if (p >= 0) {
		ffStrbufSubstrAfter(font, p + 3);
		// ffStrbufRecalculateLength: up to the next NUL
		font.chars = font.chars.split('\0')[0];
	} else {
		font.chars = '';
		const error = ffBinaryExtractStrings(terminal.exePath.chars, () => true, 'size=0'.length);
		if (error) {
			ffStrbufAppendS(terminalFont.error, error);
			return;
		}
		if (font.length === 0) {
			ffStrbufAppendS(terminalFont.error, 'No font config found in st binary');
			return;
		}
	}
	// "JetBrainsMono Nerd Font Mono:pixelsize=12:antialias=true:autohint=true"
	ffFontInitXft(terminalFont.font, font.chars);
}

async function detectWarp(ff: FF, terminalFont: FFTerminalFontResult): Promise<void> {
	for (const dirPrefix of ff.instance.state.platform.configDirs) {
		const text = await ff.guest.readFile(dirPrefix.chars + 'warp-terminal/user_preferences.json');
		if (text === null) continue;
		const r = yyjsonRead(text, YYJSON_READ_ALLOW_TRAILING_COMMAS | YYJSON_READ_ALLOW_COMMENTS);
		if (!('doc' in r)) continue;
		const prefs = yyjson_obj_get(r.doc, 'prefs');
		if (yyjson_is_obj(prefs)) {
			const fontName = yyjson_get_str(yyjson_obj_get(prefs, 'FontName')) ?? 'Hack';
			const fontSize = yyjson_get_str(yyjson_obj_get(prefs, 'FontSize')) ?? '13';
			ffFontInitValues(terminalFont.font, fontName, fontSize);
		}
		return;
	}
}

async function detectTerminator(ff: FF, result: FFTerminalFontResult): Promise<void> {
	const useSystemFont = new FFstrbuf(), fontName = new FFstrbuf();
	if (!(await ffParsePropFileConfigValues(ff, 'terminator/config', [{ start: 'use_system_font =', buffer: useSystemFont }, { start: 'font =', buffer: fontName }])) || ffStrbufIgnCaseEqualS(useSystemFont, 'True')) {
		const systemFont = await getSystemMonospaceFont(ff);
		if (ffStrSet(systemFont)) ffFontInitPango(result.font, systemFont!);
		else ffStrbufAppendS(result.error, "Couldn't get system monospace font name from GSettings / DConf");
		return;
	}
	if (fontName.length === 0) ffFontInitValues(result.font, 'Mono', '10');
	else ffFontInitPango(result.font, fontName.chars);
}

async function detectWestonTerminal(ff: FF, terminalFont: FFTerminalFontResult): Promise<void> {
	const font = new FFstrbuf(), size = new FFstrbuf();
	await ffParsePropFileConfigValues(ff, 'weston.ini', [{ start: 'font=', buffer: font }, { start: 'font-size=', buffer: size }]);
	if (!font.length) ffStrbufSetStatic(font, 'DejaVu Sans Mono');
	if (!size.length) ffStrbufSetStatic(size, '14');
	ffFontInitValues(terminalFont.font, font.chars, size.chars);
}

async function detectKmscon(ff: FF, terminalFont: FFTerminalFontResult): Promise<void> {
	const fontName = new FFstrbuf(), fontSize = new FFstrbuf();
	await ffParsePropFileConfigValues(ff, 'kmscon/kmscon.conf', [{ start: 'font-size=', buffer: fontSize }, { start: 'font-name=', buffer: fontName }]);
	if (fontName.length === 0) ffStrbufSetStatic(fontName, 'Hack Nerd Font');
	if (fontSize.length === 0) ffStrbufSetStatic(fontSize, '18');
	ffFontInitValues(terminalFont.font, fontName.chars, fontSize.chars);
}

async function detectUrxvt(ff: FF, terminalFont: FFTerminalFontResult): Promise<void> {
	const buffer = new FFstrbuf();
	if (!((await ffParsePropFileHomeValues(ff, '.Xresources', [{ start: 'URxvt.font:', buffer }])) || (await ffParsePropFileHomeValues(ff, '.Xdefaults', [{ start: 'URxvt.font:', buffer }])))) {
		ffStrbufAppendS(terminalFont.error, 'Could not find URxvt.font in .Xresources or .Xdefaults');
		return;
	}
	let index = 0;
	for (const line of ffStrbufLines(buffer, ',')) {
		const font = index === 0 ? terminalFont.font : terminalFont.fallback;
		if (line[0] === '-') ffFontInitXlfd(font, line);
		else if (ffStrStartsWith(line, 'xft:')) ffFontInitXft(font, line.slice(4));
		else {
			ffStrbufAppendF(terminalFont.error, 'Unknown URxvt font format: %s', line);
			continue;
		}
		index++;
		if (index > 1) break;
	}
}

async function detectCosmicTerm(ff: FF, terminalFont: FFTerminalFontResult): Promise<boolean> {
	const fontName = new FFstrbuf(), fontSize = new FFstrbuf();
	const path = new FFstrbuf(ff.instance.state.platform.homeDir.chars);
	ffStrbufAppendS(path, '.config/cosmic/com.system76.CosmicTerm/v1/');
	const baseLen = path.length;
	ffStrbufAppendS(path, 'font_name');
	await ffReadFileBuffer(ff, path.chars, fontName);
	// terminalfont_linux.c trims the quotes off the path, not the name
	ffStrbufTrim(path, '"');
	ffStrbufSubstrBefore(path, baseLen);
	if (fontName.length === 0) ffStrbufSetStatic(fontName, 'Noto Sans Mono');
	ffStrbufAppendS(path, 'font_size');
	if (await ffReadFileBuffer(ff, path.chars, fontSize)) ffStrbufAppendS(fontSize, 'px');
	ffStrbufSubstrBefore(path, baseLen);
	if (fontSize.length === 0) ffStrbufSetStatic(fontSize, '14px');
	ffFontInitValues(terminalFont.font, fontName.chars, fontSize.chars);
	return true;
}

export async function ffDetectTerminalFontPlatform(ff: FF, terminal: FFTerminalResult, terminalFont: FFTerminalFontResult): Promise<boolean> {
	const eq = (n: string) => ffStrbufIgnCaseEqualS(terminal.processName, n);
	const sw = (n: string) => ffStrbufStartsWithIgnCaseS(terminal.processName, n);
	if (eq('konsole')) await detectKonsole(ff, terminalFont, 'konsolerc');
	else if (eq('yakuake')) await detectKonsole(ff, terminalFont, 'yakuakerc');
	else if (eq('xfce4-terminal')) await detectXFCETerminal(ff, terminalFont);
	else if (eq('lxterminal')) await detectFromConfigFile(ff, 'lxterminal/lxterminal.conf', 'fontname =', terminalFont);
	else if (eq('tilix')) await detectFromGSettings(ff, '/com/gexperts/Tilix/profiles/', 'com.gexperts.Tilix.ProfilesList', 'com.gexperts.Tilix.Profile', 'default', terminalFont);
	else if (sw('gnome-terminal')) await detectFromGSettings(ff, '/org/gnome/terminal/legacy/profiles:/:', 'org.gnome.Terminal.ProfilesList', 'org.gnome.Terminal.Legacy.Profile', 'default', terminalFont);
	else if (sw('ptyxis-agent')) await detectPtyxis(ff, terminalFont);
	else if (eq('kgx')) await detectKgx(ff, terminalFont);
	else if (eq('mate-terminal')) await detectFromGSettings(ff, '/org/mate/terminal/profiles/', 'org.mate.terminal.global', 'org.mate.terminal.profile', 'default-profile', terminalFont);
	else if (eq('deepin-terminal')) await detectDeepinTerminal(ff, terminalFont);
	else if (eq('foot')) await detectFootTerminal(ff, terminalFont);
	else if (eq('qterminal')) await detectQTerminal(ff, terminalFont);
	else if (eq('xterm')) await detectXterm(ff, terminalFont);
	else if (eq('st')) await detectSt(ff, terminalFont, terminal);
	else if (eq('warp')) await detectWarp(ff, terminalFont);
	else if (eq('weston-terminal')) await detectWestonTerminal(ff, terminalFont);
	else if (eq('kmscon')) await detectKmscon(ff, terminalFont);
	else if (sw('terminator')) await detectTerminator(ff, terminalFont);
	else if (sw('sakura')) await detectFromConfigFile(ff, 'sakura/sakura.conf', 'font=', terminalFont);
	else if (sw('cosmic-term')) await detectCosmicTerm(ff, terminalFont);
	else if (sw('termite')) await detectFromConfigFile(ff, 'termite/config', 'font =', terminalFont);
	else if (eq('rxvt') || eq('urxvt') || eq('urxvtd')) await detectUrxvt(ff, terminalFont);
	else return false;
	return true;
}


