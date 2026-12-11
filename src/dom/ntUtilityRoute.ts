// Decides which pure TS NT utility host (src/nt/controlPanelHost.ts, rundll32.ts, cmdProcessor.ts,
// msiexec.ts, mmc.ts) a Windows command line or file open goes to. Kept free of DOM code so the
// routing table runs under node:test (ntUtilityRoute.test.mjs).

import { parseControlRunDllArgs } from '../nt/rundll32';

export type NtUtilityEra =
	| 'win31'
	| 'win95'
	| 'win98'
	| 'winme'
	| 'winnt4'
	| 'win2k'
	| 'winxp'
	| 'win7'
	| 'win81'
	| 'win10'
	| 'win11';

export type NtMmcSnapIn = 'devmgmt.msc' | 'services.msc' | 'eventvwr.msc' | 'diskmgmt.msc';

export type NtUtilityRoute =
	| { kind: 'control-panel'; applet: string | null; subIndex: number; tab?: number | string }
	| { kind: 'rundll32'; commandLine: string }
	| { kind: 'cmd'; argsString: string }
	| { kind: 'msiexec'; argsString: string }
	| { kind: 'mmc'; snapIn: NtMmcSnapIn }
	| { kind: 'admin-tools' };

export interface NtUtilityRouteOptions {
	// true inside an HLE Windows desktop or while a Win32 compat profile is active; outside one,
	// control.exe and cmd.exe keep their XFCE and guest-binary routes
	windowsSession: boolean;
}

const CONTROL_PANEL_CLSIDS = ['21ec2020-3aea-1069-a2dd-08002b30309d', '26ee0668-a00a-44d7-9371-beb064c98683'];
const ADMIN_TOOLS_CLSID = 'd20ea4e1-3957-11d2-a40b-0c5020524153';

const MMC_SNAPINS: ReadonlySet<string> = new Set(['devmgmt.msc', 'services.msc', 'eventvwr.msc', 'diskmgmt.msc']);

// compmgmt.msc has no snap-in of its own here; its tree is the same four tools
const ADMIN_TOOLS_MSC: ReadonlySet<string> = new Set(['compmgmt.msc']);

// control.exe keywords (control desktop, control mouse, ...) as Windows XP through 11 accept them
const CONTROL_KEYWORDS: Readonly<Record<string, NtUtilityRoute>> = {
	desktop: { kind: 'control-panel', applet: 'desk.cpl', subIndex: 0 },
	color: { kind: 'control-panel', applet: 'desk.cpl', subIndex: 0 },
	'date/time': { kind: 'control-panel', applet: 'timedate.cpl', subIndex: 0 },
	international: { kind: 'control-panel', applet: 'intl.cpl', subIndex: 0 },
	mouse: { kind: 'control-panel', applet: 'main.cpl', subIndex: 0 },
	keyboard: { kind: 'control-panel', applet: 'main.cpl', subIndex: 1 },
	userpasswords: { kind: 'control-panel', applet: 'nusrmgr.cpl', subIndex: 0 },
	userpasswords2: { kind: 'control-panel', applet: 'nusrmgr.cpl', subIndex: 0 },
	netconnections: { kind: 'control-panel', applet: 'ncpa.cpl', subIndex: 0 },
	admintools: { kind: 'admin-tools' },
};

// control /name canonical names that are not .cpl applets
const CONTROL_CANONICAL_SPECIAL: Readonly<Record<string, NtUtilityRoute>> = {
	'microsoft.administrativetools': { kind: 'admin-tools' },
	'microsoft.devicemanager': { kind: 'mmc', snapIn: 'devmgmt.msc' },
};

export function splitFirstToken(raw: string): { target: string; rest: string } {
	const trimmed = raw.trim();
	if (!trimmed) return { target: '', rest: '' };
	if (trimmed.startsWith('"')) {
		const close = trimmed.indexOf('"', 1);
		if (close < 0) return { target: trimmed.slice(1), rest: '' };
		return { target: trimmed.slice(1, close), rest: trimmed.slice(close + 1).trim() };
	}
	const space = trimmed.search(/\s/);
	if (space < 0) return { target: trimmed, rest: '' };
	return { target: trimmed.slice(0, space), rest: trimmed.slice(space + 1).trim() };
}

function baseName(path: string): string {
	const norm = path.replace(/\//g, '\\');
	return norm.slice(norm.lastIndexOf('\\') + 1).toLowerCase();
}

function quoteIfNeeded(value: string): string {
	return /\s/.test(value) && !value.startsWith('"') ? `"${value}"` : value;
}

export function routeControlArgs(argsString: string): NtUtilityRoute {
	const trimmed = argsString.trim();
	if (!trimmed) return { kind: 'control-panel', applet: null, subIndex: 0 };

	const { target: first, rest } = splitFirstToken(trimmed);
	const firstLower = first.toLowerCase();

	if (firstLower === '/name') {
		const { target: canonical, rest: afterName } = splitFirstToken(rest);
		const special = CONTROL_CANONICAL_SPECIAL[canonical.toLowerCase()];
		if (special) return special;
		let tab: string | undefined;
		const pageMatch = /\/page\s+("?)([^"\s]+)\1/i.exec(afterName);
		if (pageMatch) tab = pageMatch[2];
		return { kind: 'control-panel', applet: canonical || null, subIndex: 0, tab };
	}

	const keyword = CONTROL_KEYWORDS[firstLower];
	if (keyword) return keyword;

	if (/\.cpl"?(\s|,|$)/i.test(trimmed)) {
		// control main.cpl @1 (space separated) is the same request as main.cpl,@1
		const commaForm = trimmed.replace(/(\.cpl"?)\s+(?=\S)/i, '$1,');
		const parsed = parseControlRunDllArgs(commaForm);
		return { kind: 'control-panel', applet: parsed.applet, subIndex: parsed.subIndex, tab: parsed.tab };
	}

	// printers, fonts, folders, schedtasks and unknown keywords land on the Control Panel home
	return { kind: 'control-panel', applet: null, subIndex: 0 };
}

export function routeNtUtilityCommand(
	rawCommand: string,
	rawParameters: string,
	options: NtUtilityRouteOptions,
): NtUtilityRoute | null {
	let { target, rest } = splitFirstToken(rawCommand);
	if (!target) return null;
	const whole = rawCommand.trim();

	// ShellExecute hands over an unquoted file path, which may contain spaces
	// ("C:\Documents and Settings\user\setup.msi")
	if (rest && !whole.startsWith('"') && /\.msi$/i.test(whole) && !/^msiexec(\.exe)?$/i.test(baseName(target))) {
		target = whole;
		rest = '';
	}
	const argsString = rawParameters.trim() || rest;
	const base = baseName(target);
	const stem = base.replace(/\.exe$/, '');

	// installer packages open from Thunar too, so .msi does not need a Windows session
	if (base.endsWith('.msi')) {
		return { kind: 'msiexec', argsString: `/i ${quoteIfNeeded(target)}${argsString ? ` ${argsString}` : ''}` };
	}

	if (!options.windowsSession) return null;

	const joined = `${rawCommand} ${rawParameters}`.toLowerCase();
	const isShellNamespace = stem === 'explorer' || target.startsWith('::') || /^shell:/i.test(target);
	if (isShellNamespace) {
		if (joined.includes(ADMIN_TOOLS_CLSID) || /shell:(common )?administrative tools/.test(joined)) {
			return { kind: 'admin-tools' };
		}
		if (CONTROL_PANEL_CLSIDS.some((clsid) => joined.includes(clsid)) || /shell:controlpanelfolder/.test(joined)) {
			return { kind: 'control-panel', applet: null, subIndex: 0 };
		}
		return null;
	}

	if (stem === 'control') return routeControlArgs(argsString);

	// a typed applet name ("desk.cpl" or "desk.cpl,,1") is a control.exe request
	if (/\.cpl(,|$)/.test(base)) {
		return routeControlArgs(argsString ? `${target} ${argsString}` : target);
	}

	if (stem === 'rundll32') return { kind: 'rundll32', commandLine: argsString };
	if (stem === 'cmd') return { kind: 'cmd', argsString };
	if (stem === 'msiexec') return { kind: 'msiexec', argsString };

	if (stem === 'mmc') {
		const snap = baseName(splitFirstToken(argsString).target);
		if (MMC_SNAPINS.has(snap)) return { kind: 'mmc', snapIn: snap as NtMmcSnapIn };
		return { kind: 'admin-tools' };
	}
	if (MMC_SNAPINS.has(base)) return { kind: 'mmc', snapIn: base as NtMmcSnapIn };
	if (ADMIN_TOOLS_MSC.has(base)) return { kind: 'admin-tools' };

	return null;
}

// the control panel host has no Windows 3.1 view; the 9x classic grid is the nearest
export function controlPanelEraFor(
	era: NtUtilityEra,
): 'win95' | 'win98' | 'winme' | 'winnt4' | 'win2k' | 'winxp' | 'win7' | 'win81' | 'win10' | 'win11' {
	return era === 'win31' ? 'win95' : era;
}

export function mmcThemeFor(era: NtUtilityEra): 'classic' | 'xp' | 'win7' | 'win10' {
	switch (era) {
		case 'winxp':
			return 'xp';
		case 'win7':
			return 'win7';
		case 'win81':
		case 'win10':
		case 'win11':
			return 'win10';
		default:
			return 'classic';
	}
}

export interface NtCmdEraInfo {
	banner: string;
	osName: string;
	osVersion: string;
	osBuild: string;
	cwd: string;
}

export function cmdEraInfoFor(era: NtUtilityEra): NtCmdEraInfo {
	switch (era) {
		case 'win31':
		case 'win95':
			return {
				banner: 'Microsoft(R) Windows 95\r\n   (C)Copyright Microsoft Corp 1981-1996.',
				osName: 'Windows 95',
				osVersion: '4.00.950',
				osBuild: '950',
				cwd: 'C:\\',
			};
		case 'win98':
			return {
				banner: 'Microsoft(R) Windows 98\r\n   (C)Copyright Microsoft Corp 1981-1999.',
				osName: 'Windows 98',
				osVersion: '4.10.2222',
				osBuild: '2222',
				cwd: 'C:\\',
			};
		case 'winme':
			return {
				banner: 'Microsoft(R) Windows Millennium\r\n   (C)Copyright Microsoft Corp 1981-2000.',
				osName: 'Windows Millennium',
				osVersion: '4.90.3000',
				osBuild: '3000',
				cwd: 'C:\\',
			};
		case 'winnt4':
			return {
				banner: 'Microsoft(R) Windows NT(TM)\r\n(C) Copyright 1985-1996 Microsoft Corp.',
				osName: 'Microsoft Windows NT',
				osVersion: '4.0.1381',
				osBuild: '1381',
				cwd: 'C:\\',
			};
		case 'win2k':
			return {
				banner: 'Microsoft Windows 2000 [Version 5.00.2195]\r\n(C) Copyright 1985-2000 Microsoft Corp.',
				osName: 'Microsoft Windows 2000',
				osVersion: '5.00.2195',
				osBuild: '2195',
				cwd: 'C:\\',
			};
		case 'winxp':
			return {
				banner: 'Microsoft Windows XP [Version 5.1.2600]\r\n(C) Copyright 1985-2001 Microsoft Corp.',
				osName: 'Microsoft Windows XP',
				osVersion: '5.1.2600',
				osBuild: '2600',
				cwd: 'C:\\',
			};
		case 'win7':
			return {
				banner: 'Microsoft Windows [Version 6.1.7601]\r\nCopyright (c) 2009 Microsoft Corporation.  All rights reserved.',
				osName: 'Microsoft Windows',
				osVersion: '6.1.7601',
				osBuild: '7601',
				cwd: 'C:\\Users\\user',
			};
		case 'win81':
			return {
				banner: 'Microsoft Windows [Version 6.3.9600]\r\n(c) 2013 Microsoft Corporation. All rights reserved.',
				osName: 'Microsoft Windows',
				osVersion: '6.3.9600',
				osBuild: '9600',
				cwd: 'C:\\Users\\user',
			};
		case 'win10':
			return {
				banner: 'Microsoft Windows [Version 10.0.19045.2965]\r\n(c) Microsoft Corporation. All rights reserved.',
				osName: 'Microsoft Windows',
				osVersion: '10.0.19045.2965',
				osBuild: '19045',
				cwd: 'C:\\Users\\user',
			};
		case 'win11':
			return {
				banner: 'Microsoft Windows [Version 10.0.22631.2861]\r\n(c) Microsoft Corporation. All rights reserved.',
				osName: 'Microsoft Windows',
				osVersion: '10.0.22631.2861',
				osBuild: '22631',
				cwd: 'C:\\Users\\user',
			};
	}
}

// cmd.exe /c runs one command and closes; /k runs one and stays; anything else is an interactive shell
export function parseCmdSwitches(argsString: string): { initial: string | null; closeAfter: boolean } {
	const match = /^\s*\/([ck])\s*(.*)$/is.exec(argsString);
	if (!match) return { initial: null, closeAfter: false };
	let command = match[2].trim();
	if (command.startsWith('"') && command.endsWith('"') && command.length >= 2) {
		command = command.slice(1, -1);
	}
	return { initial: command || null, closeAfter: match[1].toLowerCase() === 'c' };
}
