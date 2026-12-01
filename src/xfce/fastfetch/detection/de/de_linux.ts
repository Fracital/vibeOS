// fastfetch 2.71.0 src/detection/de/de.h and de_linux.c. ENABLE_DBUS=OFF: the
// D-Bus probes return their "not compiled in" error. dlopen is on in the wasm
// build (BINARY_LINK_TYPE=dlopen), but the session links fastfetch without
// shared libraries, so libxfce4util never loads; see loadLibrary.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendS, ffStrbufClear, ffStrbufEqualS, ffStrbufIgnCaseEqualS, ffStrbufSetS, ffStrbufSubstrAfterFirstC, ffStrbufSubstrAfterFirstS, ffStrbufSubstrAfterLastC, ffStrbufSubstrBeforeFirstC, ffStrbufSubstrBeforeLastC, ffStrbufTrim } from '../../common/FFstrbuf';
import { ffParsePropFileData, ffParsePropFileDataValues, ffParsePropFileValue, ffParsePropLines } from '../../common/impl/properties';
import { ffParseSemver } from '../../common/impl/parsing';
import { ffProcessAppendStdOut } from '../../common/impl/processing_linux';
import { ffBinaryExtractStrings } from '../../common/impl/binary_linux';
import { ffFindExecutableInPath } from '../../common/impl/path';
import { FF_DE_PRETTY_BUDGIE, FF_DE_PRETTY_CINNAMON, FF_DE_PRETTY_COSMIC, FF_DE_PRETTY_ENLIGHTENMENT, FF_DE_PRETTY_GNOME, FF_DE_PRETTY_GNOME_CLASSIC, FF_DE_PRETTY_LXQT, FF_DE_PRETTY_MATE, FF_DE_PRETTY_PLASMA, FF_DE_PRETTY_UNITY, FF_DE_PRETTY_XFCE4 } from '../displayserver/displayserver';

const FF_PATH_PKG_BASE = '/usr/local';

// FF_LIBRARY_LOAD_MESSAGE: dlopen of a shared library. The session's
// fastfetch process has no dynamic linker (Emscripten without MAIN_MODULE),
// so dlopen fails; the oracle's DE version is xfce4-session's, the fallback.
function loadLibrary(name: string): string {
	return 'dlopen(' + name + ') failed';
}

async function getKDE(ff: FF, result: FFstrbuf): Promise<void> {
	await ffParsePropFileValue(ff, FF_PATH_PKG_BASE + '/share/wayland-sessions/plasma.desktop', 'X-KDE-PluginInfo-Version =', result);
	if (result.length === 0) await ffParsePropFileValue(ff, FF_PATH_PKG_BASE + '/share/xsessions/plasmax11.desktop', 'X-KDE-PluginInfo-Version =', result);
	for (const f of ['xsessions/plasma.desktop', 'xsessions/plasma5.desktop', 'wayland-sessions/plasmawayland.desktop', 'wayland-sessions/plasmawayland5.desktop']) {
		if (result.length === 0) await ffParsePropFileData(ff, f, 'X-KDE-PluginInfo-Version =', result);
	}
	if (result.length === 0) {
		// plasmashell 5.27.5
		if ((await ffProcessAppendStdOut(ff, result, ['plasmashell', '--version'])) === null) ffStrbufSubstrAfterLastC(result, ' ');
	}
}

function getGnomeByDbus(_result: FFstrbuf): string {
	return 'ffDBusLoadData() failed: dbus support not compiled in';
}

async function getGnome(ff: FF, result: FFstrbuf): Promise<void> {
	getGnomeByDbus(result);
	if (result.length === 0) {
		// GNOME Shell 44.1
		if ((await ffProcessAppendStdOut(ff, result, ['gnome-shell', '--version'])) === null) ffStrbufSubstrAfterLastC(result, ' ');
	}
}

async function getCinnamon(ff: FF, result: FFstrbuf): Promise<void> {
	ffStrbufSetS(result, ff.guest.env.CINNAMON_VERSION);
	if (result.length === 0) await ffParsePropFileData(ff, 'applications/cinnamon.desktop', 'X-GNOME-Bugzilla-Version =', result);
	if (result.length === 0) {
		// Cinnamon 6.2.2
		if ((await ffProcessAppendStdOut(ff, result, ['cinnamon', '--version'])) === null) ffStrbufSubstrAfterLastC(result, ' ');
	}
}

async function getMate(ff: FF, result: FFstrbuf): Promise<void> {
	const major = new FFstrbuf(), minor = new FFstrbuf(), micro = new FFstrbuf();
	await ffParsePropFileDataValues(ff, 'mate-about/mate-version.xml', [{ start: '<platform>', buffer: major }, { start: '<minor>', buffer: minor }, { start: '<micro>', buffer: micro }]);
	ffParseSemver(result, major, minor, micro);
	if (result.length === 0) {
		await ffProcessAppendStdOut(ff, result, ['mate-session', '--version']);
		ffStrbufSubstrAfterFirstC(result, ' ');
		ffStrbufTrim(result, ' ');
	}
}

function getXfce4ByLib(_result: FFstrbuf): string | null {
	return loadLibrary('libxfce4util.so');
}

async function getXFCE4(ff: FF, result: FFstrbuf): Promise<void> {
	getXfce4ByLib(result);
	if (result.length === 0) {
		await ffProcessAppendStdOut(ff, result, ['xfce4-session', '--version']);
		ffStrbufSubstrBeforeFirstC(result, ')');
		ffStrbufSubstrAfterLastC(result, ' ');
		ffStrbufTrim(result, ' ');
	}
}

async function getLXQt(ff: FF, result: FFstrbuf): Promise<void> {
	await ffParsePropFileData(ff, 'gconfig/lxqt.pc', 'Version:', result);
	if (result.length === 0) await ffParsePropFileData(ff, 'cmake/lxqt/lxqt-config.cmake', 'set ( LXQT_VERSION', result);
	if (result.length === 0) await ffParsePropFileData(ff, 'cmake/lxqt/lxqt-config-version.cmake', 'set ( PACKAGE_VERSION', result);
	if (result.length === 0) {
		await ffProcessAppendStdOut(ff, result, ['lxqt-session', '-v']);
		// `result->length = 0` keeps the bytes for ffParsePropLines to read
		const lines = result.chars;
		ffStrbufClear(result);
		ffParsePropLines(lines, 'liblxqt', result);
	}
}

async function getBudgie(ff: FF, result: FFstrbuf): Promise<void> {
	await ffParsePropFileData(ff, 'budgie/budgie-version.xml', '<str>', result);
}

async function getUnity(ff: FF, result: FFstrbuf): Promise<void> {
	if (await ffParsePropFileValue(ff, '/usr/bin/unity', 'parser = OptionParser(version= "%prog ', result)) ffStrbufSubstrBeforeFirstC(result, '"');
}

async function getTrinity(ff: FF, result: FFstrbuf): Promise<string | null> {
	const path = new FFstrbuf();
	if ((await ffFindExecutableInPath(ff, 'tde-config', path)) !== null) return 'Failed to find tde-config path';
	ffStrbufSubstrBeforeLastC(path, '/');
	ffStrbufAppendS(path, '/../lib/libtdecore.so');
	if (ffBinaryExtractStrings(path.chars, () => true, 'R0.0.0'.length) === null) return null;
	ffStrbufClear(path);
	if ((await ffProcessAppendStdOut(ff, path, ['tde-config', '--version'])) === null) {
		ffParsePropLines(path.chars, 'TDE: ', result);
		return null;
	}
	return 'All methods failed';
}

async function getCosmic(ff: FF, result: FFstrbuf): Promise<string | null> {
	const env = ff.guest.env.COSMIC_VERSION;
	if (env !== undefined) { ffStrbufSetS(result, env); return null; }
	if ((await ffProcessAppendStdOut(ff, result, ['cosmic-comp', '--version'])) === null) {
		// cosmic-comp 0.1.0 (git commit fa88002ba41d2edec25dd7ffdee9719fbb928fc0)
		ffStrbufSubstrAfterFirstC(result, ' ');
		ffStrbufSubstrBeforeFirstC(result, ' ');
		return null;
	}
	return 'All methods failed';
}

async function getEnlightenment(ff: FF, result: FFstrbuf): Promise<void> {
	// getEnlightenmentByDbus: dbus support not compiled in
	if (result.length === 0) {
		// ...\nVersion: 0.27.1\n...
		if ((await ffProcessAppendStdOut(ff, result, ['enlightenment', '--version'])) === null) {
			ffStrbufSubstrAfterFirstS(result, 'Version: ');
			ffStrbufSubstrBeforeFirstC(result, '\n');
		}
	}
}

export async function ffDetectDEVersion(ff: FF, deName: FFstrbuf, result: FFstrbuf): Promise<string | null> {
	if (!ff.instance.config.general.detectVersion) return 'Disabled by config';
	if (ffStrbufEqualS(deName, FF_DE_PRETTY_PLASMA)) await getKDE(ff, result);
	else if (ffStrbufEqualS(deName, FF_DE_PRETTY_GNOME)) await getGnome(ff, result);
	// GNOME Classic is GNOME Shell in classic mode: the same version
	else if (ffStrbufEqualS(deName, FF_DE_PRETTY_GNOME_CLASSIC)) await getGnome(ff, result);
	else if (ffStrbufEqualS(deName, FF_DE_PRETTY_CINNAMON)) await getCinnamon(ff, result);
	else if (ffStrbufEqualS(deName, FF_DE_PRETTY_XFCE4)) await getXFCE4(ff, result);
	else if (ffStrbufEqualS(deName, FF_DE_PRETTY_MATE)) await getMate(ff, result);
	else if (ffStrbufEqualS(deName, FF_DE_PRETTY_LXQT)) await getLXQt(ff, result);
	else if (ffStrbufEqualS(deName, FF_DE_PRETTY_BUDGIE)) await getBudgie(ff, result);
	else if (ffStrbufEqualS(deName, FF_DE_PRETTY_UNITY)) await getUnity(ff, result);
	else if (ffStrbufIgnCaseEqualS(deName, 'trinity') || ffStrbufIgnCaseEqualS(deName, 'tde')) await getTrinity(ff, result);
	else if (ffStrbufEqualS(deName, FF_DE_PRETTY_COSMIC)) await getCosmic(ff, result);
	else if (ffStrbufEqualS(deName, FF_DE_PRETTY_ENLIGHTENMENT)) await getEnlightenment(ff, result);
	else return 'Unsupported DE';
	return null;
}
