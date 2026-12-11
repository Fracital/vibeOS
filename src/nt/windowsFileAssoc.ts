// Windows Kernel / Registry File-Association Query API for vibeOS & vibeDOS.
// Resolves Windows shell file associations from NtRegistry (HKCU FileExts
// UserChoice / OpenWithProgids / OpenWithList, HKCR / HKLM\Software\Classes
// ProgID shell\open\command and shell\edit\command) and maps them to native
// Windows applications runnable via vibeDOS.

import type { AppInfo } from '../dom/appInfoModel';
import type { NtRegistry } from './registry';
import { RegValueType } from './types';

export interface WindowsRecommendedApp {
	id: string;
	name: string;
	description: string;
	icon: string;
	command: string;
	exeName: string;
	exeRelPath?: string;
	appId: string;
	isDefault: boolean;
	source: 'registry' | 'builtin';
	progId?: string;
	verb?: 'open' | 'edit';
}

export interface QueryWindowsFileAssocOptions {
	registry?: NtRegistry;
	osId?: string;
	vmId?: string;
	/** Relative paths of executables confirmed present on the mounted VM drive (e.g. '/WINNT/system32/notepad.exe'). */
	existingExePaths?: readonly string[];
}

export interface WindowsDriveContext {
	kind: 'vm' | 'prefix';
	vmId?: string;
	osId?: string;
	relPath: string;
	winPath: string;
}

interface KnownWindowsAppSpec {
	id: string;
	name: string;
	description: string;
	icon: string;
	appId: string;
	defaultExe: string;
}

const KNOWN_WINDOWS_APPS: Readonly<Record<string, KnownWindowsAppSpec>> = {
	'notepad.exe': {
		id: 'vibedos-win-notepad',
		name: 'Notepad (Windows via vibeDOS)',
		description: 'Open text file with native Windows Notepad in vibeDOS',
		icon: 'accessories-text-editor',
		appId: 'win2k-notepad',
		defaultExe: 'notepad.exe',
	},
	'mspaint.exe': {
		id: 'vibedos-win-mspaint',
		name: 'Paint (Windows via vibeDOS)',
		description: 'Open image with native Windows Paint in vibeDOS',
		icon: 'applications-graphics',
		appId: 'winxp-mspaint',
		defaultExe: 'mspaint.exe',
	},
	'pbrush.exe': {
		id: 'vibedos-win-mspaint',
		name: 'Paint (Windows via vibeDOS)',
		description: 'Open image with native Windows Paint in vibeDOS',
		icon: 'applications-graphics',
		appId: 'winxp-mspaint',
		defaultExe: 'mspaint.exe',
	},
	'wordpad.exe': {
		id: 'vibedos-win-wordpad',
		name: 'WordPad (Windows via vibeDOS)',
		description: 'Open document with native Windows WordPad in vibeDOS',
		icon: 'x-office-document',
		appId: 'winxp-wordpad',
		defaultExe: 'wordpad.exe',
	},
	'write.exe': {
		id: 'vibedos-win-wordpad',
		name: 'WordPad (Windows via vibeDOS)',
		description: 'Open document with native Windows WordPad in vibeDOS',
		icon: 'x-office-document',
		appId: 'winxp-wordpad',
		defaultExe: 'wordpad.exe',
	},
	'regedit.exe': {
		id: 'vibedos-win-regedit',
		name: 'Registry Editor (Windows via vibeDOS)',
		description: 'Open registry file with native Windows Registry Editor in vibeDOS',
		icon: 'preferences-system',
		appId: 'win2k-regedit',
		defaultExe: 'regedit.exe',
	},
	'cmd.exe': {
		id: 'vibedos-win-cmd',
		name: 'Command Prompt (Windows via vibeDOS)',
		description: 'Run batch script in native Windows Command Prompt via vibeDOS',
		icon: 'utilities-terminal',
		appId: 'win2k-cmd',
		defaultExe: 'cmd.exe',
	},
	'command.com': {
		id: 'vibedos-win-cmd',
		name: 'Command Prompt (Windows via vibeDOS)',
		description: 'Run batch script in native Windows Command Prompt via vibeDOS',
		icon: 'utilities-terminal',
		appId: 'win2k-cmd',
		defaultExe: 'cmd.exe',
	},
	'winhlp32.exe': {
		id: 'vibedos-win-winhlp32',
		name: 'Windows Help (Windows via vibeDOS)',
		description: 'Open Windows Help file in vibeDOS',
		icon: 'help-browser',
		appId: 'vibedos',
		defaultExe: 'winhlp32.exe',
	},
	'hh.exe': {
		id: 'vibedos-win-hh',
		name: 'HTML Help Viewer (Windows via vibeDOS)',
		description: 'Open Compiled HTML Help file in vibeDOS',
		icon: 'help-browser',
		appId: 'vibedos',
		defaultExe: 'hh.exe',
	},
	'wmplayer.exe': {
		id: 'vibedos-win-mplay32',
		name: 'Windows Media Player (Windows via vibeDOS)',
		description: 'Play media file with native Windows Media Player in vibeDOS',
		icon: 'multimedia-player',
		appId: 'winxp-mplay32',
		defaultExe: 'wmplayer.exe',
	},
	'mplayer2.exe': {
		id: 'vibedos-win-mplay32',
		name: 'Windows Media Player (Windows via vibeDOS)',
		description: 'Play media file with native Windows Media Player in vibeDOS',
		icon: 'multimedia-player',
		appId: 'winxp-mplay32',
		defaultExe: 'mplayer2.exe',
	},
	'mplay32.exe': {
		id: 'vibedos-win-mplay32',
		name: 'Windows Media Player (Windows via vibeDOS)',
		description: 'Play media file with native Windows Media Player in vibeDOS',
		icon: 'multimedia-player',
		appId: 'winxp-mplay32',
		defaultExe: 'mplay32.exe',
	},
	'iexplore.exe': {
		id: 'vibedos-win-iexplore',
		name: 'Internet Explorer (Windows via vibeDOS)',
		description: 'Open web page with Internet Explorer in vibeDOS',
		icon: 'web-browser',
		appId: 'vibedos',
		defaultExe: 'iexplore.exe',
	},
	'explorer.exe': {
		id: 'vibedos-win-explorer',
		name: 'Windows Explorer (Windows via vibeDOS)',
		description: 'Open with Windows Explorer in vibeDOS',
		icon: 'system-file-manager',
		appId: 'win2k-explorer',
		defaultExe: 'explorer.exe',
	},
	'msiexec.exe': {
		id: 'vibedos',
		name: 'vibeDOS (Run Installer)',
		description: 'Run Windows Installer package with vibeDOS',
		icon: 'application-x-executable',
		appId: 'vibedos',
		defaultExe: 'msiexec.exe',
	},
	'calc.exe': {
		id: 'vibedos-win-calc',
		name: 'Calculator (Windows via vibeDOS)',
		description: 'Run native Windows Calculator in vibeDOS',
		icon: 'accessories-calculator',
		appId: 'win2k-calc',
		defaultExe: 'calc.exe',
	},
};

export const WINDOWS_DIRECT_EXEC_EXTENSIONS: ReadonlySet<string> = new Set([
	'.exe',
	'.com',
	'.bat',
	'.cmd',
	'.scr',
	'.cpl',
	'.pif',
	'.msi',
]);

const BUILTIN_EXT_APPS: Readonly<Record<string, readonly string[]>> = {
	'.txt': ['notepad.exe', 'wordpad.exe'],
	'.ini': ['notepad.exe'],
	'.inf': ['notepad.exe'],
	'.log': ['notepad.exe'],
	'.cfg': ['notepad.exe'],
	'.conf': ['notepad.exe'],
	'.csv': ['notepad.exe'],
	'.xml': ['notepad.exe', 'iexplore.exe'],
	'.json': ['notepad.exe'],
	'.md': ['notepad.exe'],
	'.reg': ['regedit.exe', 'notepad.exe'],
	'.bat': ['cmd.exe', 'notepad.exe'],
	'.cmd': ['cmd.exe', 'notepad.exe'],
	'.bmp': ['mspaint.exe'],
	'.dib': ['mspaint.exe'],
	'.png': ['mspaint.exe'],
	'.jpg': ['mspaint.exe'],
	'.jpeg': ['mspaint.exe'],
	'.gif': ['mspaint.exe'],
	'.ico': ['mspaint.exe'],
	'.tif': ['mspaint.exe'],
	'.tiff': ['mspaint.exe'],
	'.rtf': ['wordpad.exe', 'notepad.exe'],
	'.wri': ['wordpad.exe'],
	'.doc': ['wordpad.exe'],
	'.hlp': ['winhlp32.exe'],
	'.chm': ['hh.exe'],
	'.wav': ['mplay32.exe', 'wmplayer.exe'],
	'.avi': ['mplay32.exe', 'wmplayer.exe'],
	'.mid': ['mplay32.exe', 'wmplayer.exe'],
	'.midi': ['mplay32.exe', 'wmplayer.exe'],
	'.mp3': ['wmplayer.exe', 'mplay32.exe'],
	'.wma': ['wmplayer.exe'],
	'.wmv': ['wmplayer.exe'],
	'.htm': ['iexplore.exe', 'notepad.exe'],
	'.html': ['iexplore.exe', 'notepad.exe'],
	'.mht': ['iexplore.exe'],
	'.url': ['iexplore.exe'],
};

function stripFileUri(pathOrUri: string): string {
	const match = /^file:\/\/(?:localhost)?(\/[^?#]*)$/i.exec(pathOrUri);
	if (!match) return pathOrUri;
	try {
		return decodeURIComponent(match[1]);
	} catch {
		return match[1];
	}
}

export function extractWindowsExtension(filePathOrExt: string): string {
	const clean = stripFileUri(filePathOrExt).trim();
	if (!clean) return '';
	if (/^\.[A-Za-z0-9_+-]+$/.test(clean)) return clean.toLowerCase();
	const slash = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
	const base = slash >= 0 ? clean.slice(slash + 1) : clean;
	const dot = base.lastIndexOf('.');
	if (dot <= 0 || dot === base.length - 1) return '';
	return base.slice(dot).toLowerCase();
}

export function inferOsIdFromVmId(vmId: string): string | undefined {
	const low = vmId.toLowerCase();
	if (low.includes('winnt351') || low.includes('nt351') || low.includes('nt3.51')) return 'winnt351';
	if (low.includes('winnt31') || low.includes('nt31') || low.includes('nt3.1')) return 'winnt31';
	if (low.includes('winnt4') || low.includes('nt4')) return 'winnt4';
	if (low.includes('win101') || low.includes('win1.0') || low.includes('windows101')) return 'win101';
	if (low.includes('win203') || low.includes('win20') || low.includes('win2.0')) return 'win20';
	if (low.includes('win2k') || low.includes('win2000') || low.includes('2000')) return 'win2k';
	if (low.includes('winxp') || /\bxp\b/.test(low)) return 'winxp';
	if (low.includes('win95') || /(?:^|[-_])95(?:$|[-_])/.test(low)) return 'win95';
	if (low.includes('win98') || /(?:^|[-_])98(?:$|[-_])/.test(low)) return 'win98';
	if (low.includes('winme')) return 'winme';
	if (low.includes('win31') || low.includes('3.1')) return 'win31';
	if (low.includes('win30') || low.includes('3.0')) return 'win30';
	if (low.includes('win7') || low.includes('windows7') || low.includes('tiny7')) return 'win7';
	if (low.includes('win81') || low.includes('tiny81') || /win8(?!\d)/.test(low)) return 'win81';
	if (/win10(?!\d)/.test(low) || low.includes('tiny10')) return 'win10';
	if (low.includes('win11') || low.includes('tiny11')) return 'win11';
	if (low.includes('reactos')) return 'reactos';
	if (low.includes('freedos')) return 'freedos';
	if (low.includes('msdos') || /(?:^|[-_])dos(?:$|[-_0-9])/.test(low)) return 'msdos';
	return undefined;
}

export function parseWindowsDriveContext(pathOrUri: string): WindowsDriveContext | null {
	const local = stripFileUri(pathOrUri);
	const vmMatch = /^\/mnt\/vm\/([^/]+)(\/.*)?$/i.exec(local);
	if (vmMatch) {
		const vmId = vmMatch[1];
		const relPath = vmMatch[2] || '/';
		const winRel = relPath.replace(/^\/+/, '').replace(/\//g, '\\');
		return {
			kind: 'vm',
			vmId,
			osId: inferOsIdFromVmId(vmId),
			relPath,
			winPath: winRel ? `C:\\${winRel}` : 'C:\\',
		};
	}

	const prefixMatch = /^\/home\/[^/]+\/\.vibedos\/prefixes\/([^/]+)(?:\/drive_c)?(\/.*)?$/i.exec(local);
	if (prefixMatch) {
		const osId = prefixMatch[1];
		const relPath = prefixMatch[2] || '/';
		const winRel = relPath.replace(/^\/+/, '').replace(/\//g, '\\');
		return {
			kind: 'prefix',
			osId,
			relPath,
			winPath: winRel ? `C:\\${winRel}` : 'C:\\',
		};
	}

	const wineMatch = /^\/home\/[^/]+\/\.wine\/drive_c(\/.*)?$/i.exec(local);
	if (wineMatch) {
		const relPath = wineMatch[1] || '/';
		const winRel = relPath.replace(/^\/+/, '').replace(/\//g, '\\');
		return {
			kind: 'prefix',
			relPath,
			winPath: winRel ? `C:\\${winRel}` : 'C:\\',
		};
	}

	return null;
}

export function isWindowsDrivePath(pathOrUri: string): boolean {
	return parseWindowsDriveContext(pathOrUri) !== null;
}

export function extractExeFromWindowsCommand(command: string): {
	isDirectSelfExec: boolean;
	exeName: string;
	rawExePath: string;
} {
	const trimmed = command.trim();
	if (!trimmed) {
		return { isDirectSelfExec: false, exeName: '', rawExePath: '' };
	}

	// Standard exefile / batfile / cmdfile / comfile command: `"%1" %*` or `%1 %*`
	if (/^"?%1"?(?:\s+%\*|\s+%l|\s+%L)?$/i.test(trimmed)) {
		return { isDirectSelfExec: true, exeName: '%1', rawExePath: '%1' };
	}

	let rawExePath = '';
	if (trimmed.startsWith('"')) {
		const closeQuote = trimmed.indexOf('"', 1);
		rawExePath = closeQuote > 1 ? trimmed.slice(1, closeQuote) : trimmed.slice(1);
	} else {
		// Handle unquoted paths that may contain spaces before .exe/.com/.bat
		const exeToken = /^(.+?\.(?:exe|com|bat|cmd))(?:\s|$)/i.exec(trimmed);
		if (exeToken) {
			rawExePath = exeToken[1];
		} else {
			rawExePath = trimmed.split(/\s+/, 1)[0] ?? '';
		}
	}

	const cleanPath = rawExePath.replace(/^["']|["']$/g, '').trim();
	const sepIdx = Math.max(cleanPath.lastIndexOf('\\'), cleanPath.lastIndexOf('/'));
	const base = sepIdx >= 0 ? cleanPath.slice(sepIdx + 1) : cleanPath;
	let exeName = base.toLowerCase();
	if (exeName && !exeName.includes('.') && !exeName.startsWith('%')) {
		exeName += '.exe';
	}
	return {
		isDirectSelfExec: exeName === '%1' || exeName === '%l',
		exeName,
		rawExePath: cleanPath,
	};
}

function makeDirectVibeDosRecommendation(
	ext: string,
	command: string,
	isDefault: boolean,
	source: 'registry' | 'builtin',
	progId?: string,
): WindowsRecommendedApp {
	const isInstaller = ext === '.msi';
	return {
		id: 'vibedos',
		name: isInstaller ? 'vibeDOS (Run Installer)' : 'vibeDOS (Run Executable)',
		description: isInstaller
			? 'Run Windows Installer package with vibeDOS'
			: 'Run Windows executable natively with vibeDOS compatibility layer',
		icon: 'application-x-executable',
		command,
		exeName: '%1',
		appId: 'vibedos',
		isDefault,
		source,
		progId,
		verb: 'open',
	};
}

function titleCaseStem(exeName: string): string {
	const stem = exeName.replace(/\.(exe|com|bat|cmd)$/i, '');
	if (!stem) return 'Windows App';
	return stem.charAt(0).toUpperCase() + stem.slice(1);
}

function buildRecommendationFromCommand(
	ext: string,
	command: string,
	isDefault: boolean,
	source: 'registry' | 'builtin',
	progId?: string,
	verb: 'open' | 'edit' = 'open',
): WindowsRecommendedApp | null {
	const parsed = extractExeFromWindowsCommand(command);
	if (parsed.isDirectSelfExec) {
		return makeDirectVibeDosRecommendation(ext, command, isDefault, source, progId);
	}
	if (!parsed.exeName) return null;

	const known = KNOWN_WINDOWS_APPS[parsed.exeName];
	if (known) {
		return {
			id: known.id,
			name: known.name,
			description: known.description,
			icon: known.icon,
			command,
			exeName: parsed.exeName,
			appId: known.appId,
			isDefault,
			source,
			progId,
			verb,
		};
	}

	const stem = parsed.exeName.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'app';
	const display = titleCaseStem(parsed.exeName);
	return {
		id: `vibedos-win-${stem}`,
		name: `${display} (Windows via vibeDOS)`,
		description: `Open with native Windows ${display} in vibeDOS`,
		icon: 'application-x-executable',
		command,
		exeName: parsed.exeName,
		appId: 'vibedos',
		isDefault,
		source,
		progId,
		verb,
	};
}

function queryClassesString(registry: NtRegistry, subPath: string, valueName = ''): string {
	const roots = ['HKCU\\Software\\Classes', 'HKCR', 'HKLM\\Software\\Classes'];
	for (const root of roots) {
		const val = registry.queryString(`${root}\\${subPath}`, valueName, '').trim();
		if (val) return val;
	}
	return '';
}

function enumClassesValueNames(registry: NtRegistry, subPath: string): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	const roots = ['HKCU\\Software\\Classes', 'HKCR', 'HKLM\\Software\\Classes'];
	for (const root of roots) {
		const values = registry.enumValues(`${root}\\${subPath}`);
		if (!values) continue;
		for (const entry of values) {
			if (!entry.name) continue;
			const key = entry.name.toLowerCase();
			if (seen.has(key)) continue;
			seen.add(key);
			out.push(entry.name);
		}
	}
	return out;
}

function enumClassesSubKeys(registry: NtRegistry, subPath: string): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	const roots = ['HKCU\\Software\\Classes', 'HKCR', 'HKLM\\Software\\Classes'];
	for (const root of roots) {
		const keys = registry.enumSubKeys(`${root}\\${subPath}`);
		if (!keys) continue;
		for (const name of keys) {
			const key = name.toLowerCase();
			if (seen.has(key)) continue;
			seen.add(key);
			out.push(name);
		}
	}
	return out;
}

function queryOpenWithListExes(registry: NtRegistry, keyPath: string): string[] {
	const values = registry.enumValues(keyPath);
	if (!values || values.length === 0) return [];

	const byLetter = new Map<string, string>();
	let mruList = '';
	const fallback: string[] = [];

	for (const entry of values) {
		if (entry.value.type !== RegValueType.REG_SZ && entry.value.type !== RegValueType.REG_EXPAND_SZ) {
			continue;
		}
		const text = entry.value.data.trim();
		if (!text) continue;
		if (entry.name.toLowerCase() === 'mrulist') {
			mruList = text;
		} else if (entry.name.length === 1) {
			byLetter.set(entry.name.toLowerCase(), text);
		} else {
			fallback.push(text);
		}
	}

	const ordered: string[] = [];
	const seen = new Set<string>();
	const push = (exe: string): void => {
		const low = exe.toLowerCase();
		if (!low || seen.has(low)) return;
		seen.add(low);
		ordered.push(exe);
	};

	if (mruList) {
		for (const ch of mruList) {
			const hit = byLetter.get(ch.toLowerCase());
			if (hit) push(hit);
		}
	}
	for (const exe of byLetter.values()) push(exe);
	for (const exe of fallback) push(exe);
	return ordered;
}

function resolveProgIdCommands(
	registry: NtRegistry,
	progId: string,
): Array<{ command: string; verb: 'open' | 'edit' }> {
	const out: Array<{ command: string; verb: 'open' | 'edit' }> = [];
	const openCmd = queryClassesString(registry, `${progId}\\shell\\open\\command`, '');
	if (openCmd) out.push({ command: openCmd, verb: 'open' });
	const editCmd = queryClassesString(registry, `${progId}\\shell\\edit\\command`, '');
	if (editCmd && editCmd !== openCmd) out.push({ command: editCmd, verb: 'edit' });
	return out;
}

function matchExistingExePath(exeName: string, existingExePaths?: readonly string[]): string | undefined {
	if (!existingExePaths?.length || !exeName || exeName === '%1') return undefined;
	const target = exeName.toLowerCase();
	for (const rel of existingExePaths) {
		const slash = rel.lastIndexOf('/');
		const base = (slash >= 0 ? rel.slice(slash + 1) : rel).toLowerCase();
		if (base === target) return rel;
	}
	return undefined;
}

/**
 * Query Windows Kernel / Registry file associations for a file path or extension.
 *
 * Resolution order mirrors Windows Explorer / Shell AssocQueryString:
 *   1. Direct Windows executable types (.exe, .com, .bat, .cmd, .scr, .cpl, .pif, .msi)
 *      always include vibeDOS as the #1 default handler.
 *   2. HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.<ext>\UserChoice (ProgId)
 *   3. HKCR\.<ext> (and HKLM\Software\Classes\.<ext>) default ProgID -> shell\open\command & shell\edit\command
 *   4. HKCU FileExts OpenWithProgids / OpenWithList and HKCR\.<ext> OpenWithProgids / OpenWithList
 *   5. Built-in Windows standard application associations for the extension.
 */
export function queryWindowsFileAssociations(
	filePathOrExt: string,
	options: QueryWindowsFileAssocOptions = {},
): WindowsRecommendedApp[] {
	const ext = extractWindowsExtension(filePathOrExt);
	if (!ext) return [];

	const registry = options.registry;
	const results: WindowsRecommendedApp[] = [];
	const seenIds = new Set<string>();
	const seenExes = new Set<string>();

	const pushRec = (rec: WindowsRecommendedApp | null): void => {
		if (!rec) return;
		const idKey = rec.id.toLowerCase();
		const exeKey = rec.exeName.toLowerCase();
		if (seenIds.has(idKey) || (exeKey && exeKey !== '%1' && seenExes.has(exeKey))) return;
		const matchedRel = matchExistingExePath(rec.exeName, options.existingExePaths);
		if (matchedRel && !rec.exeRelPath) {
			rec.exeRelPath = matchedRel;
		}
		seenIds.add(idKey);
		if (exeKey) seenExes.add(exeKey);
		results.push(rec);
	};

	const isDirectExec = WINDOWS_DIRECT_EXEC_EXTENSIONS.has(ext);

	// 1. Query NtRegistry when available.
	if (registry) {
		const fileExtsBase = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\${ext}`;
		const progIds: Array<{ progId: string; isPrimary: boolean }> = [];
		const seenProgIds = new Set<string>();
		const addProgId = (progId: string, isPrimary: boolean): void => {
			const clean = progId.trim();
			if (!clean) return;
			const key = clean.toLowerCase();
			if (seenProgIds.has(key)) return;
			seenProgIds.add(key);
			progIds.push({ progId: clean, isPrimary });
		};

		// 1a. HKCU UserChoice ProgId (highest priority in Windows)
		const userChoiceProgId = registry.queryString(`${fileExtsBase}\\UserChoice`, 'ProgId', '');
		if (userChoiceProgId) addProgId(userChoiceProgId, true);

		// 1b. HKCR\.<ext> default ProgId
		const defaultProgId = queryClassesString(registry, ext, '');
		if (defaultProgId) addProgId(defaultProgId, progIds.length === 0);

		// 1c. HKCU OpenWithProgids
		const hkcuProgids = registry.enumValues(`${fileExtsBase}\\OpenWithProgids`);
		if (hkcuProgids) {
			for (const v of hkcuProgids) {
				if (v.name) addProgId(v.name, false);
			}
		}

		// 1d. HKCR\.<ext>\OpenWithProgids
		for (const pid of enumClassesValueNames(registry, `${ext}\\OpenWithProgids`)) {
			addProgId(pid, false);
		}

		// Resolve commands for discovered ProgIDs
		for (const { progId, isPrimary } of progIds) {
			const cmds = resolveProgIdCommands(registry, progId);
			for (const { command, verb } of cmds) {
				const rec = buildRecommendationFromCommand(
					ext,
					command,
					isPrimary && verb === 'open' && results.length === 0,
					'registry',
					progId,
					verb,
				);
				pushRec(rec);
			}
		}

		// 1e. HKCU OpenWithList and HKCR OpenWithList
		const openWithExes = [
			...queryOpenWithListExes(registry, `${fileExtsBase}\\OpenWithList`),
			...enumClassesSubKeys(registry, `${ext}\\OpenWithList`),
		];
		for (const exe of openWithExes) {
			const appCmd =
				queryClassesString(registry, `Applications\\${exe}\\shell\\open\\command`, '') ||
				`${exe} "%1"`;
			const rec = buildRecommendationFromCommand(
				ext,
				appCmd,
				results.length === 0,
				'registry',
				undefined,
				'open',
			);
			pushRec(rec);
		}
	}

	// 2. Always guarantee vibeDOS is #1 default for Windows executable types.
	if (isDirectExec) {
		const existingIdx = results.findIndex((r) => r.id === 'vibedos');
		if (existingIdx > 0) {
			const [vd] = results.splice(existingIdx, 1);
			for (const r of results) r.isDefault = false;
			vd.isDefault = true;
			results.unshift(vd);
		} else if (existingIdx === -1) {
			for (const r of results) r.isDefault = false;
			const vd = makeDirectVibeDosRecommendation(
				ext,
				ext === '.msi' ? 'msiexec.exe /i "%1"' : '"%1" %*',
				true,
				'builtin',
				ext === '.exe' ? 'exefile' : undefined,
			);
			seenIds.add('vibedos');
			seenExes.add('%1');
			results.unshift(vd);
		} else {
			results[0].isDefault = true;
		}
	}

	// 3. Supplement with authentic built-in Windows app recommendations for this extension.
	const builtinExes = BUILTIN_EXT_APPS[ext];
	if (builtinExes) {
		for (const exe of builtinExes) {
			const rec = buildRecommendationFromCommand(
				ext,
				`${exe} "%1"`,
				results.length === 0,
				'builtin',
				undefined,
				'open',
			);
			pushRec(rec);
		}
	}

	// Ensure exactly one default if we have recommendations.
	if (results.length > 0 && !results.some((r) => r.isDefault)) {
		results[0].isDefault = true;
	}

	return results;
}

/**
 * Convert a WindowsRecommendedApp into a GIO-compatible AppInfo for Thunar
 * ("Open With", "Recommended Applications", Properties -> "Open With", and double-click).
 */
export function windowsRecommendedAppToAppInfo(rec: WindowsRecommendedApp): AppInfo {
	if (rec.id === 'vibedos' || rec.exeName === '%1') {
		return {
			id: 'vibeos-vibedos.desktop',
			name: rec.name,
			displayName: rec.name,
			description: rec.description,
			icon: rec.icon,
			executable: 'vibeos-open',
			commandline: 'vibeos-open vibedos %F',
			supportsFiles: true,
			supportsUris: true,
			shouldShow: true,
			thunarShouldShow: true,
		};
	}

	const args = ['vibeos-open', 'vibedos', '--vm-app', rec.exeName];
	if (rec.exeRelPath) {
		args.push('--exe-rel', rec.exeRelPath);
	}
	args.push('%F');

	return {
		id: `vibeos-${rec.id}.desktop`,
		name: rec.name,
		displayName: rec.name,
		description: rec.description,
		icon: rec.icon,
		executable: 'vibeos-open',
		commandline: args.join(' '),
		supportsFiles: true,
		supportsUris: true,
		shouldShow: true,
		thunarShouldShow: true,
	};
}
