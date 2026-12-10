// Built-in Win32 / Wine / ReactOS GUI applications for vibeOS LiberNT.
import type { DesktopAPI, DesktopWindow } from '../../dom/types';
import { openCalc } from './calc';
import { openNotepad } from './notepad';
import { openRegedit } from './regedit';
import { openWinecfg } from './winecfg';
import { openMinesweeper } from './winmine';
import { openWinver } from './winver';

export { openCalc, openMinesweeper, openNotepad, openRegedit, openWinecfg, openWinver };
export { WIN32_ICONS } from './win32Chrome';

/**
 * Launch a built-in Wine / LiberNT GUI program by name (case-insensitive, with or without .exe).
 * Returns the opened DesktopWindow, or null if the program name is not a built-in GUI app.
 */
export function openWineAppByName(
	desktop: DesktopAPI,
	appName: string,
	args: readonly string[] = [],
): DesktopWindow | null {
	const base = appName
		.trim()
		.replace(/^.*[\\/]/, '')
		.toLowerCase()
		.replace(/\.exe$/, '');

	switch (base) {
		case 'notepad':
		case 'wine-notepad':
			return openNotepad(desktop, args[0]);
		case 'winmine':
		case 'minesweeper':
		case 'wine-winmine':
			return openMinesweeper(desktop);
		case 'calc':
		case 'calculator':
		case 'wine-calc':
			return openCalc(desktop);
		case 'regedit':
		case 'wine-regedit':
			return openRegedit(desktop);
		case 'winecfg':
		case 'wine-winecfg':
			return openWinecfg(desktop);
		case 'winver':
		case 'wine-winver':
			return openWinver(desktop);
		default:
			return null;
	}
}
