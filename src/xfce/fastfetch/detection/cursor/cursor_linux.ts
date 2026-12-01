// fastfetch 2.71.0 src/detection/cursor/cursor.h and cursor_linux.c.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendF, ffStrbufAppendS, ffStrbufEqualS, ffStrbufIgnCaseEqualS } from '../../common/FFstrbuf';
import { ffParsePropFileConfigValues, ffParsePropFileData, ffParsePropFileHome, ffParsePropFileHomeValues } from '../../common/impl/properties';
import { ffStrSet } from '../../common/strutil';
import { ffDetectGTK2, ffDetectGTK3, ffDetectGTK4 } from '../gtk_qt/gtk_qt';
import { ffConnectDisplayServer, FF_DE_PRETTY_LXQT, FF_DE_PRETTY_PLASMA, FF_WM_PRETTY_HYPRLAND, FF_WM_PRETTY_WSLG, FF_WM_PROTOCOL_TTY } from '../displayserver/displayserver';

export interface FFCursorResult { theme: FFstrbuf; size: FFstrbuf; error: FFstrbuf }

async function detectCursorGTK(ff: FF, result: FFCursorResult): Promise<boolean> {
	let gtk = await ffDetectGTK4(ff);
	if (gtk.cursor.length === 0) gtk = await ffDetectGTK3(ff);
	if (gtk.cursor.length === 0) gtk = await ffDetectGTK2(ff);
	if (gtk.cursor.length === 0) return false;
	ffStrbufAppend(result.theme, gtk.cursor);
	ffStrbufAppend(result.size, gtk.cursorSize);
	return true;
}

async function detectCursorFromConfigFile(ff: FF, relativeFilePath: string, themeStart: string, themeDefault: string, sizeStart: string, sizeDefault: string, result: FFCursorResult): Promise<void> {
	if (await ffParsePropFileConfigValues(ff, relativeFilePath, [{ start: themeStart, buffer: result.theme }, { start: sizeStart, buffer: result.size }])) {
		if (result.theme.length === 0) ffStrbufAppendS(result.theme, themeDefault);
		if (result.size.length === 0) ffStrbufAppendS(result.size, sizeDefault);
	}
	if (result.theme.length === 0) ffStrbufAppendF(result.error, "Couldn't find cursor in %s", relativeFilePath);
}

async function detectCursorFromXResources(ff: FF, result: FFCursorResult): Promise<boolean> {
	await ffParsePropFileHomeValues(ff, '.Xresources', [{ start: 'Xcursor.theme :', buffer: result.theme }, { start: 'Xcursor.size :', buffer: result.size }]);
	return result.theme.length > 0;
}

function detectCursorFromEnv(ff: FF, result: FFCursorResult): boolean {
	const theme = ff.guest.env.XCURSOR_THEME;
	if (!ffStrSet(theme)) return false;
	ffStrbufAppendS(result.theme, theme);
	ffStrbufAppendS(result.size, ff.guest.env.XCURSOR_SIZE);
	return true;
}

function detectCursorHyprcursor(ff: FF, result: FFCursorResult): boolean {
	const theme = ff.guest.env.HYPRCURSOR_THEME;
	if (!ffStrSet(theme)) return false;
	ffStrbufAppendS(result.theme, theme);
	ffStrbufAppendS(result.size, ff.guest.env.HYPRCURSOR_SIZE);
	return true;
}

export async function ffDetectCursor(ff: FF, result: FFCursorResult): Promise<void> {
	const wmde = await ffConnectDisplayServer(ff);
	if (ffStrbufEqualS(wmde.wmPrettyName, FF_WM_PRETTY_WSLG)) ffStrbufAppendS(result.error, 'WSLg uses native windows cursor');
	else if (ffStrbufIgnCaseEqualS(wmde.wmProtocolName, FF_WM_PROTOCOL_TTY)) ffStrbufAppendS(result.error, "Cursor isn't supported in TTY");
	else if (ffStrbufIgnCaseEqualS(wmde.dePrettyName, FF_DE_PRETTY_PLASMA)) await detectCursorFromConfigFile(ff, 'kcminputrc', 'cursorTheme =', 'Breeze', 'cursorSize =', '24', result);
	else if (ffStrbufIgnCaseEqualS(wmde.dePrettyName, FF_DE_PRETTY_LXQT)) await detectCursorFromConfigFile(ff, 'lxqt/session.conf', 'cursor_theme =', 'Adwaita', 'cursor_size =', '24', result);
	else if (ffStrbufIgnCaseEqualS(wmde.wmPrettyName, FF_WM_PRETTY_HYPRLAND) && detectCursorHyprcursor(ff, result)) return;
	else if (
		!(await detectCursorGTK(ff, result)) &&
		!detectCursorFromEnv(ff, result) &&
		!(await ffParsePropFileHome(ff, '.icons/default/index.theme', 'Inherits =', result.theme)) &&
		!(await detectCursorFromXResources(ff, result)) &&
		!(await ffParsePropFileData(ff, 'icons/default/index.theme', 'Inherits =', result.theme))
	) ffStrbufAppendS(result.error, "Couldn't find cursor");
}
