// fastfetch 2.71.0 src/detection/wm/wm.h and wm_linux.c (Linux, not Android).
// ffBinaryExtractStrings is the ENABLE_ELF=OFF stub, so each probe runs the
// program after it.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufClear, ffStrbufEqualS, ffStrbufIgnCaseEqualS, ffStrbufSetF, ffStrbufSetNS, ffStrbufStartsWithS, ffStrbufSubstrAfter, ffStrbufSubstrAfterFirstC, ffStrbufSubstrAfterFirstS, ffStrbufSubstrAfterLastC, ffStrbufSubstrBeforeFirstC, ffStrbufSubstrBeforeLastC, ffStrbufTrimLeft, ffStrbufTrimRightSpace } from '../../common/FFstrbuf';
import { ffAppendFileBuffer, ffReadFileBuffer } from '../../common/impl/io_unix';
import { ffProcessAppendStdOut } from '../../common/impl/processing_linux';
import { ffBinaryExtractStrings } from '../../common/impl/binary_linux';
import { ffFindExecutableInPath } from '../../common/impl/path';
import { ffStrStartsWith } from '../../common/strutil';

const FF_PATH_PKG_BASE = '/usr/local';

export function ffDetectWMPlugin(_pluginName: FFstrbuf): string | null {
	return 'Not supported on this platform';
}

async function getHyprland(ff: FF, result: FFstrbuf): Promise<string | null> {
	const buffer = new FFstrbuf();
	if (await ffReadFileBuffer(ff, FF_PATH_PKG_BASE + '/include/hyprland/src/version.h', result)) {
		if (ffStrbufSubstrAfterFirstS(result, '\n#define GIT_TAG ')) {
			ffStrbufSubstrAfterFirstC(result, '"');
			ffStrbufSubstrBeforeFirstC(result, '"');
			ffStrbufTrimLeft(result, 'v');
			return null;
		}
		ffStrbufClear(result);
	}
	if ((await ffFindExecutableInPath(ff, 'Hyprland', buffer)) !== null) return 'Failed to find Hyprland executable path';
	ffBinaryExtractStrings(buffer.chars, () => true, 'v0.0.0'.length);
	if (result.length > 0) return null;
	if ((await ffProcessAppendStdOut(ff, result, [buffer.chars, '--version'])) === null) {
		// Hyprland 0.48.1 built from branch ... \nTag: v0.48.1, commits: 5937
		if (ffStrbufSubstrAfterFirstS(result, '\nTag: v')) ffStrbufSubstrBeforeFirstC(result, ',');
		else {
			ffStrbufSubstrAfterFirstC(result, ' ');
			ffStrbufSubstrBeforeFirstC(result, ' ');
		}
		return null;
	}
	return 'Failed to run command `Hyprland --version`';
}

// extractSwayVersion over the `sway --version` output; true to keep looking
function extractSwayVersion(line: string, len: number, result: FFstrbuf): boolean {
	if (!ffStrStartsWith(line, 'sway')) return true;
	if (ffStrStartsWith(line.slice(4), ' version ')) {
		ffStrbufSetNS(result, len - 'sway version '.length, line.slice('sway version '.length));
		ffStrbufTrimRightSpace(result);
		return false;
	}
	const m = /^fx version ([^ ]{1,31}) \(based on sway ([^)]{1,31})\)/.exec(line.slice(4));
	if (m) {
		ffStrbufSetF(result, '%s [swayfx %s]', m[2], m[1]);
		return false;
	}
	return true;
}

async function getSway(ff: FF, result: FFstrbuf): Promise<string | null> {
	const path = new FFstrbuf();
	if ((await ffFindExecutableInPath(ff, 'sway', path)) !== null) return 'Failed to find sway executable path';
	ffBinaryExtractStrings(path.chars, () => true, 'sway version 0.0.0'.length);
	if (result.length > 0) return null;
	const buffer = new FFstrbuf();
	if ((await ffProcessAppendStdOut(ff, buffer, [path.chars, '--version'])) === null) {
		// sway version 1.10
		return extractSwayVersion(buffer.chars, buffer.length, result) ? 'Failed to parse sway version output' : null;
	}
	return 'Failed to run command `sway --version`';
}

// find PROGRAM in $PATH, then `PROGRAM ARG`, then PARSE the output
async function getByPathAndVersion(ff: FF, result: FFstrbuf, program: string, arg: string, minLength: number, parse: (r: FFstrbuf) => void): Promise<string | null> {
	const path = new FFstrbuf();
	if ((await ffFindExecutableInPath(ff, program, path)) !== null) return 'Failed to find ' + program + ' executable path';
	ffBinaryExtractStrings(path.chars, () => true, minLength);
	if (result.length > 0) return null;
	if ((await ffProcessAppendStdOut(ff, result, [path.chars, arg])) === null) { parse(result); return null; }
	return 'Failed to run command `' + program + ' ' + arg + '`';
}

// labwc 0.9.0 (+xwayland +nls +rsvg +libsfdo)
const getLabwc = (ff: FF, result: FFstrbuf) => getByPathAndVersion(ff, result, 'labwc', '--version', '0.0.0'.length, r => { ffStrbufSubstrAfterFirstC(r, ' '); ffStrbufSubstrBeforeFirstC(r, ' '); });

async function getNameVersionParen(ff: FF, result: FFstrbuf, program: string): Promise<string | null> {
	// niri 25.11 (commit b35bcae) / umbriel 0.1.0 (7a448abe550e)
	if ((await ffProcessAppendStdOut(ff, result, [program, '--version'])) === null) {
		ffStrbufSubstrAfterFirstC(result, ' ');
		ffStrbufSubstrBeforeLastC(result, '(');
		ffStrbufTrimRightSpace(result);
		return null;
	}
	return 'Failed to run command `' + program + ' --version`';
}

async function getWeston(ff: FF, result: FFstrbuf): Promise<string | null> {
	const path = new FFstrbuf();
	if ((await ffFindExecutableInPath(ff, 'weston', path)) !== null) return 'Failed to find weston executable path';
	// weston 8.0.0\n...
	if ((await ffProcessAppendStdOut(ff, result, [path.chars, '--version'])) === null) {
		ffStrbufSubstrBeforeFirstC(result, '\n');
		ffStrbufSubstrAfterLastC(result, ' ');
		return null;
	}
	return 'Failed to run command `weston --version`';
}

async function getWslg(ff: FF, result: FFstrbuf): Promise<string | null> {
	if (!(await ffAppendFileBuffer(ff, '/mnt/wslg/versions.txt', result))) return 'Failed to read /mnt/wslg/versions.txt';
	if (ffStrbufStartsWithS(result, 'WSLg: ')) {
		// WSL 2.9.3+
		ffStrbufSubstrBeforeFirstC(result, '\n');
		ffStrbufSubstrAfter(result, 'WSLg: '.length - 1);
	} else if (ffStrbufStartsWithS(result, 'WSLg ')) {
		ffStrbufSubstrBeforeFirstC(result, '\n');
		ffStrbufSubstrBeforeFirstC(result, '+');
		ffStrbufSubstrAfterFirstC(result, ':');
		ffStrbufTrimLeft(result, ' ');
	} else {
		ffStrbufClear(result);
		return 'Failed to parse WSLg version from /mnt/wslg/versions.txt';
	}
	return null;
}

const firstLineLastWord = (r: FFstrbuf): void => { ffStrbufSubstrBeforeFirstC(r, '\n'); ffStrbufSubstrAfterLastC(r, ' '); };

export async function ffDetectWMVersion(ff: FF, wmName: FFstrbuf | null, result: FFstrbuf): Promise<string | null> {
	if (!wmName) return 'No WM detected';
	// Wayland compositors
	if (ffStrbufIgnCaseEqualS(wmName, 'Hyprland')) return getHyprland(ff, result);
	if (ffStrbufEqualS(wmName, 'sway')) return getSway(ff, result);
	if (ffStrbufEqualS(wmName, 'labwc')) return getLabwc(ff, result);
	if (ffStrbufEqualS(wmName, 'niri')) return getNameVersionParen(ff, result, 'niri');
	if (ffStrbufEqualS(wmName, 'umbriel')) return getNameVersionParen(ff, result, 'umbriel');
	if (ffStrbufEqualS(wmName, 'weston')) return getWeston(ff, result);
	if (ffStrbufEqualS(wmName, 'WSLg')) return getWslg(ff, result);
	// X11 WMs
	// i3 version 1.10 C 2009...
	if (ffStrbufEqualS(wmName, 'i3')) return getByPathAndVersion(ff, result, 'i3', '--version', '0.0'.length, r => { ffStrbufSubstrAfterFirstS(r, 'version '); ffStrbufSubstrBeforeFirstC(r, ' '); });
	// ctwm version 4.0.1\n...
	if (ffStrbufEqualS(wmName, 'ctwm')) return getByPathAndVersion(ff, result, 'ctwm', '--version', '0.0.0'.length, firstLineLastWord);
	// [FVWM][main]: fvwm Version 2.2.5\n...
	if (ffStrbufEqualS(wmName, 'fvwm')) return getByPathAndVersion(ff, result, 'fvwm', '-version', '0.0.0'.length, firstLineLastWord);
	// Openbox 3.6.1\n...
	if (ffStrbufEqualS(wmName, 'Openbox')) return getByPathAndVersion(ff, result, 'openbox', '--version', '0.0.0'.length, firstLineLastWord);
	return 'Unsupported WM';
}


