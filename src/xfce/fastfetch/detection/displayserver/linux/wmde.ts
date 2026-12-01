// fastfetch 2.71.0 src/detection/displayserver/linux/wmde.c (the __linux__
// process scan). readlinkat on the /proc dfd is a readlink of the joined path.
import type { FF } from '../../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendS, ffStrbufIgnCaseCompS, ffStrbufSet, ffStrbufSetS, ffStrbufSetStatic, ffStrbufSubstrBefore } from '../../../common/FFstrbuf';
import { ffPathExists, ffReadFileData, FF_PATHTYPE_DIRECTORY, DT_DIR, DT_UNKNOWN } from '../../../common/impl/io_unix';
import { ffParsePropFileList } from '../../../common/impl/properties';
import { ffCharIsDigit, ffStrEndsWithIgnCase, ffStrEquals, ffStrEqualsIgnCase, ffStrSet, ffStrStartsWithIgnCase } from '../../../common/strutil';
import { cstr, strtol } from '../../../common/libc';
import * as DS from '../displayserver';
import type { FFDisplayServerResult } from '../displayserver';

function parseEnv(ff: FF): string | null {
	const getenv = (name: string): string | undefined => ff.guest.env[name];
	for (const name of ['XDG_CURRENT_DESKTOP', 'XDG_SESSION_DESKTOP', 'CURRENT_DESKTOP', 'SESSION_DESKTOP', 'DESKTOP_SESSION']) {
		const env = getenv(name);
		if (ffStrSet(env)) return env!;
	}
	if (getenv('KDE_FULL_SESSION') !== undefined || getenv('KDE_SESSION_UID') !== undefined || getenv('KDE_SESSION_VERSION') !== undefined) return 'KDE';
	if (getenv('GNOME_DESKTOP_SESSION_ID') !== undefined) return 'GNOME';
	if (getenv('MATE_DESKTOP_SESSION_ID') !== undefined) return 'Mate';
	if (getenv('TDE_FULL_SESSION') !== undefined) return 'Trinity';
	if (getenv('HYPRLAND_CMD') !== undefined) return 'Hyprland';
	if (getenv('SWAYSOCK') !== undefined) return 'Sway';
	if (getenv('COSMIC_VERSION') !== undefined) return 'COSMIC';
	return null;
}
// the WSLg test of parseEnv needs ffPathExists, so it runs after the synchronous part
async function parseEnvAsync(ff: FF): Promise<string | null> {
	const env = parseEnv(ff);
	if (env !== null) return env;
	if (ff.guest.env.WAYLAND_DISPLAY !== undefined && await ffPathExists(ff, '/mnt/wslg/', FF_PATHTYPE_DIRECTORY)) return 'WSLg';
	return null;
}

function applyPrettyNameIfWM(result: FFDisplayServerResult, name: string | null): void {
	if (!ffStrSet(name)) return;
	const n = name!;
	const eq = (s: string): boolean => ffStrEqualsIgnCase(n, s);
	const set = (s: string): void => ffStrbufSetS(result.wmPrettyName, s);
	if (eq('kwin') || ffStrStartsWithIgnCase(n, 'kwin_') || ffStrEndsWithIgnCase(n, '-kwin_wayland') || ffStrEndsWithIgnCase(n, '-kwin_x11')) set(DS.FF_WM_PRETTY_KWIN);
	else if (eq('gnome-shell') || eq('gnome shell') || eq('gnome-session-binary') || eq('Mutter')) set(DS.FF_WM_PRETTY_MUTTER);
	else if (eq('cinnamon') || ffStrStartsWithIgnCase(n, 'cinnamon-') || eq('Muffin') || eq('Mutter (Muffin)')) set(DS.FF_WM_PRETTY_MUFFIN);
	else if (eq('sway')) set(DS.FF_WM_PRETTY_SWAY);
	else if (eq('weston')) set(DS.FF_WM_PRETTY_WESTON);
	else if (eq('wayfire')) set(DS.FF_WM_PRETTY_WAYFIRE);
	else if (eq('openbox')) set(DS.FF_WM_PRETTY_OPENBOX);
	else if (eq('xfwm4')) set(DS.FF_WM_PRETTY_XFWM4);
	else if (eq('Marco') || eq('Metacity (Marco)')) set(DS.FF_WM_PRETTY_MARCO);
	else if (eq('xmonad')) set(DS.FF_WM_PRETTY_XMONAD);
	else if (eq('WSLg')) set(DS.FF_WM_PRETTY_WSLG);
	else if (eq('dwm')) set(DS.FF_WM_PRETTY_DWM);
	else if (eq('bspwm')) set(DS.FF_WM_PRETTY_BSPWM);
	else if (eq('tinywm')) set(DS.FF_WM_PRETTY_TINYWM);
	else if (eq('qtile')) set(DS.FF_WM_PRETTY_QTILE);
	else if (eq('herbstluftwm')) set(DS.FF_WM_PRETTY_HERBSTLUFTWM);
	else if (eq('icewm')) set(DS.FF_WM_PRETTY_ICEWM);
	else if (eq('dtwm')) set(DS.FF_WM_PRETTY_DTWM);
	else if (eq('fvwm')) set(DS.FF_WM_PRETTY_FVWM);
	else if (eq('ctwm')) set(DS.FF_WM_PRETTY_CTWM);
	else if (eq('hyprland')) set(DS.FF_WM_PRETTY_HYPRLAND);
	else if (eq('ratpoison')) set(DS.FF_WM_PRETTY_RATPOISON);
}

function applyNameIfWM(result: FFDisplayServerResult, processName: string | null): void {
	applyPrettyNameIfWM(result, processName);
	if (result.wmPrettyName.length > 0) ffStrbufSetS(result.wmProcessName, processName);
}

function applyBetterWM(result: FFDisplayServerResult, processName: string | null | undefined): void {
	if (!ffStrSet(processName)) return;
	ffStrbufSetS(result.wmProcessName, processName);
	applyPrettyNameIfWM(result, processName!);
	if (result.wmPrettyName.length === 0) ffStrbufAppend(result.wmPrettyName, result.wmProcessName);
}

async function applyPrettyNameIfDE(ff: FF, result: FFDisplayServerResult, name: string | null): Promise<void> {
	if (!ffStrSet(name)) return;
	const n = name!;
	const eq = (s: string): boolean => ffStrEqualsIgnCase(n, s);
	if (eq('KDE') || eq('plasma') || eq('plasmashell') || eq('plasmawayland')) {
		ffStrbufSetStatic(result.deProcessName, 'plasmashell');
		ffStrbufSetStatic(result.dePrettyName, DS.FF_DE_PRETTY_PLASMA);
		applyBetterWM(result, ff.guest.env.KDEWM);
	} else if (eq('GNOME') || eq('ubuntu:GNOME') || eq('ubuntu') || eq('gnome-shell')) {
		ffStrbufSetStatic(result.deProcessName, 'gnome-shell');
		const sessionMode = ff.guest.env.GNOME_SHELL_SESSION_MODE;
		if (sessionMode !== undefined && ffStrEquals(sessionMode, 'classic')) ffStrbufSetStatic(result.dePrettyName, DS.FF_DE_PRETTY_GNOME_CLASSIC);
		else ffStrbufSetStatic(result.dePrettyName, DS.FF_DE_PRETTY_GNOME);
	} else if (eq('X-Cinnamon') || eq('Cinnamon')) {
		ffStrbufSetS(result.deProcessName, 'cinnamon');
		ffStrbufSetS(result.dePrettyName, DS.FF_DE_PRETTY_CINNAMON);
	} else if (eq('XFCE') || eq('X-XFCE') || eq('XFCE4') || eq('X-XFCE4') || eq('xfce4-session')) {
		ffStrbufSetS(result.deProcessName, 'xfce4-session');
		ffStrbufSetS(result.dePrettyName, DS.FF_DE_PRETTY_XFCE4);
	} else if (eq('MATE') || eq('X-MATE') || eq('mate-session')) {
		ffStrbufSetS(result.deProcessName, 'mate-session');
		ffStrbufSetS(result.dePrettyName, DS.FF_DE_PRETTY_MATE);
	} else if (eq('LXQt') || eq('X-LXQt') || eq('lxqt-session')) {
		ffStrbufSetS(result.deProcessName, 'lxqt-session');
		ffStrbufSetS(result.dePrettyName, DS.FF_DE_PRETTY_LXQT);
		if (result.wmProcessName.length === 0) {
			const wmProcessNameBuffer = new FFstrbuf();
			// ffParsePropFileConfig: the first config dir that has the file
			await ffParsePropFileList(ff, ff.instance.state.platform.configDirs, 'lxqt/session.conf', 'window_manager =', wmProcessNameBuffer);
			applyBetterWM(result, wmProcessNameBuffer.chars);
		}
	} else if (eq('Budgie') || eq('X-Budgie') || eq('budgie-desktop') || eq('Budgie:GNOME')) {
		ffStrbufSetS(result.deProcessName, 'budgie-desktop');
		ffStrbufSetS(result.dePrettyName, DS.FF_DE_PRETTY_BUDGIE);
	} else if (eq('dtsession')) {
		ffStrbufSetS(result.deProcessName, 'dtsession');
		ffStrbufSetS(result.dePrettyName, DS.FF_DE_PRETTY_CDE);
	} else if (eq('ukui-session')) {
		ffStrbufSetS(result.deProcessName, 'ukui-session');
		ffStrbufSetS(result.dePrettyName, DS.FF_DE_PRETTY_UKUI);
	} else if (ffStrStartsWithIgnCase(n, 'Unity:Unity')) {
		ffStrbufSetS(result.deProcessName, 'unity-session');
		ffStrbufSetS(result.dePrettyName, DS.FF_DE_PRETTY_UNITY);
	} else if (eq('Enlightenment')) {
		ffStrbufSetS(result.deProcessName, 'enlightenment_start');
		ffStrbufSetS(result.dePrettyName, DS.FF_DE_PRETTY_ENLIGHTENMENT);
	}
}

// musl basename (3)
function basename(s: string): string {
	if (!s) return '.';
	let i = s.length - 1;
	for (; i && s[i] === '/'; i--);
	const end = i + 1;
	for (; i && s[i - 1] !== '/'; i--);
	return s.slice(i, end);
}

async function getFromProcesses(ff: FF, result: FFDisplayServerResult): Promise<string | null> {
	const userId = ff.instance.state.platform.uid;
	const entries = await ff.guest.readDir('/proc');
	if (entries === null) return 'opendir("/proc") failed';
	const procPath = new FFstrbuf();
	for (const dirent of entries) {
		if ((dirent.type !== DT_DIR && dirent.type !== DT_UNKNOWN) || !ffCharIsDigit(dirent.name[0])) continue;
		ffStrbufSetS(procPath, dirent.name);
		const procFolderPathLength = procPath.length;
		// char loginuid[32]
		ffStrbufAppendS(procPath, '/loginuid');
		const loginuid = await ffReadFileData(ff, '/proc/' + procPath.chars, 31);
		if (loginuid === null || loginuid.length <= 0) continue;
		// long is 32 bits on wasm32
		if (strtol(cstr(loginuid), 0, 10)[0] !== (userId | 0)) continue;
		ffStrbufSubstrBefore(procPath, procFolderPathLength);
		ffStrbufAppendS(procPath, '/exe');
		// char exePath[PATH_MAX]: readlinkat keeps at most PATH_MAX - 1 bytes
		const link = await ff.guest.readlink('/proc/' + procPath.chars);
		let processName: string;
		if (link !== null) processName = basename(cstr(link.slice(0, 4095)));
		else {
			ffStrbufSubstrBefore(procPath, procFolderPathLength);
			ffStrbufAppendS(procPath, '/comm');
			let comm = await ffReadFileData(ff, '/proc/' + procPath.chars, 4095);
			if (comm === null || comm.length <= 0) continue;
			if (comm[comm.length - 1] === '\n') comm = comm.slice(0, -1);
			processName = cstr(comm);
		}
		if (result.dePrettyName.length === 0) await applyPrettyNameIfDE(ff, result, processName);
		if (result.wmPrettyName.length === 0) applyNameIfWM(result, processName);
		if (result.dePrettyName.length > 0 && result.wmPrettyName.length > 0) break;
	}
	return null;
}

export async function ffdsDetectWMDE(ff: FF, result: FFDisplayServerResult): Promise<void> {
	const env = await parseEnvAsync(ff);
	if (result.wmProcessName.length > 0) {
		applyPrettyNameIfWM(result, result.wmProcessName.chars);
		if (result.wmPrettyName.length === 0) ffStrbufSet(result.wmPrettyName, result.wmProcessName);
	} else applyNameIfWM(result, env);
	await applyPrettyNameIfDE(ff, result, env);
	if (result.dePrettyName.length > 0 && result.wmPrettyName.length > 0) return;
	await getFromProcesses(ff, result);
	if ((result.wmPrettyName.length > 0 && result.dePrettyName.length > 0) || !ffStrSet(env)) return;
	else if (result.wmPrettyName.length === 0 && result.dePrettyName.length === 0) {
		ffStrbufSetS(result.wmProcessName, env);
		ffStrbufSetS(result.wmPrettyName, env);
	} else if (result.wmPrettyName.length === 0 && ffStrbufIgnCaseCompS(result.deProcessName, env!) !== 0 && ffStrbufIgnCaseCompS(result.dePrettyName, env!) !== 0) {
		ffStrbufSetS(result.wmProcessName, env);
		ffStrbufSetS(result.wmPrettyName, env);
	} else if (result.dePrettyName.length === 0 && ffStrbufIgnCaseCompS(result.wmProcessName, env!) !== 0 && ffStrbufIgnCaseCompS(result.wmPrettyName, env!) !== 0) {
		ffStrbufSetS(result.deProcessName, env);
		ffStrbufSetS(result.dePrettyName, env);
	}
}
