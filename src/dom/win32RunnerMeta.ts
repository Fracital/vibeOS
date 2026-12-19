// Lightweight VM EXE icon and Windows era metadata helpers extracted from win32Runner.ts
// so callers like fileManager.ts do not statically pull the 401 KB win32Runner bundle.
import {
	getWindowsEraIcon,
	type WindowsEraIconRole,
	type WindowsIconEra,
} from '../nt/x86hle/kernelDesktop';
import type { Win32CompatProfile } from '../nt/x86hle/win32Hle';
import {
	lookupVmPeStub,
	normalizeVmRelPath,
	type MountedVmDisk,
} from './vmDiskMount';

const MAX_VM_PE_ICON_CACHE = 512;
const vmPeIconCache = new Map<string, string | null>();

function vmPeIconCacheKey(vmId: string, relPath: string): string {
	return `${vmId.trim().toLowerCase()}:${normalizeVmRelPath(relPath).toLowerCase()}`;
}

export function getCachedVmExeIcon(vmId: string, relPath: string): string | null | undefined {
	return vmPeIconCache.get(vmPeIconCacheKey(vmId, relPath));
}

export function setCachedVmExeIcon(
	vmId: string,
	relPath: string,
	iconDataUrl: string | null,
): void {
	const key = vmPeIconCacheKey(vmId, relPath);
	if (vmPeIconCache.has(key)) {
		vmPeIconCache.delete(key);
	} else if (vmPeIconCache.size >= MAX_VM_PE_ICON_CACHE) {
		const oldest = vmPeIconCache.keys().next().value;
		if (oldest !== undefined) vmPeIconCache.delete(oldest);
	}
	vmPeIconCache.set(key, iconDataUrl);
}

export function inferWindowsEraForVmMount(mount: MountedVmDisk): WindowsIconEra {
	const hay = `${mount.vmId} ${mount.osLabel} ${mount.osFamily}`.toLowerCase();
	if (/win11|tiny11|windows\s*11/.test(hay)) return 'win11';
	if (/win10(?!\d)|tiny10|windows\s*10(?!\d)/.test(hay)) return 'win10';
	if (/win81|tiny81|win8\b|windows\s*8/.test(hay)) return 'win81';
	if (/win7|tiny7|windows\s*7|vista/.test(hay)) return 'win7';
	if (/winxp|sandboxp|windows\s*xp/.test(hay)) return 'winxp';
	if (/win2k|windows\s*2000/.test(hay)) return 'win2k';
	if (/winnt4|nt\s*4/.test(hay)) return 'winnt4';
	if (/winme|windows\s*me/.test(hay)) return 'winme';
	if (/win98|windows\s*98/.test(hay)) return 'win98';
	if (/win95|windows\s*95/.test(hay)) return 'win95';
	if (
		/win101|windows\s*1\.0|win203|win20\b|win2\b|windows\s*2(?!\d)|win31|win30|windows\s*3(?!\d)|winnt31|winnt351?|nt\s*3(?:\.[15])?|windows\s*1(?!\d)/.test(
			hay,
		)
	) {
		return 'win31';
	}
	switch (mount.winTheme) {
		case 'mica11':
			return 'win11';
		case 'fluent10':
			return 'win10';
		case 'aero':
			return 'win7';
		case 'luna-blue':
			return 'winxp';
		case 'classic':
			return 'win2k';
		default:
			return 'win2k';
	}
}

export function inferWin32CompatProfileForVmMount(
	mount: MountedVmDisk,
): Win32CompatProfile | undefined {
	const era = inferWindowsEraForVmMount(mount);
	return era === 'win31' ? undefined : era;
}

export function inferWindowsEraIconRoleForExe(exeName: string): WindowsEraIconRole {
	const lower = exeName.trim().toLowerCase().replace(/^.*[\\/]/, '');
	if (
		lower.endsWith('.bat') ||
		lower.endsWith('.cmd') ||
		lower === 'cmd.exe' ||
		lower === 'command.com' ||
		lower === 'powershell.exe' ||
		lower === 'pwsh.exe'
	) {
		return 'terminal';
	}
	switch (lower) {
		case 'notepad.exe':
		case 'notepad':
			return 'notepad';
		case 'calc.exe':
		case 'win32calc.exe':
		case 'calc':
			return 'calc';
		case 'mspaint.exe':
		case 'pbrush.exe':
		case 'snippingtool.exe':
		case 'mspaint':
			return 'paint';
		case 'wordpad.exe':
		case 'write.exe':
		case 'wordpad':
			return 'write';
		case 'taskmgr.exe':
		case 'taskmgr':
			return 'taskmgr';
		case 'regedit.exe':
		case 'regedt32.exe':
		case 'regedit':
			return 'regedit';
		case 'explorer.exe':
		case 'winfile.exe':
		case 'explorer':
			return 'file-manager';
		case 'progman.exe':
			return 'progman';
		case 'control.exe':
		case 'control':
			return 'control-panel';
		case 'charmap.exe':
		case 'charmap':
			return 'charmap';
		case 'sndvol.exe':
		case 'sndvol32.exe':
		case 'sndvol':
			return 'volume';
		case 'sol.exe':
		case 'sol':
			return 'solitaire';
		case 'winmine.exe':
		case 'winmine':
			return 'minesweeper';
		case 'mshearts.exe':
		case 'freecell.exe':
			return 'hearts';
		case 'ski32.exe':
		case 'skifree.exe':
			return 'skifree';
		case 'clock.exe':
			return 'clock';
		case 'calendar.exe':
			return 'calendar';
		case 'cardfile.exe':
			return 'cardfile';
		case 'winver.exe':
		case 'winver':
			return 'info';
		case 'clipbrd.exe':
			return 'clipboard';
		case 'iexplore.exe':
		case 'msedge.exe':
			return 'browser';
		case 'wmplayer.exe':
		case 'mplayer.exe':
		case 'mplayer2.exe':
			return 'media';
		case 'winhlp32.exe':
		case 'winhelp.exe':
		case 'hh.exe':
			return 'help';
		case 'dxdiag.exe':
		case 'msinfo32.exe':
			return 'system-tools';
		default:
			return 'executable';
	}
}

export function isModernWin32CompatProfile(profile?: Win32CompatProfile): boolean {
	return profile === 'win7' || profile === 'win81' || profile === 'win10' || profile === 'win11';
}

let activeWin32CompatOverride: Win32CompatProfile | undefined;

export function getActiveWin32CompatProfile(): Win32CompatProfile | undefined {
	return activeWin32CompatOverride;
}

export function getActiveWin32CompatOverride(): Win32CompatProfile | undefined {
	return activeWin32CompatOverride;
}

export function withWin32CompatProfile<T>(profile: Win32CompatProfile, fn: () => T): T {
	const prev = activeWin32CompatOverride;
	activeWin32CompatOverride = profile;
	try {
		return fn();
	} finally {
		activeWin32CompatOverride = prev;
	}
}

export interface ResolvedVmExeIcon {
	icon: string;
	isRealPeIcon: boolean;
	era: WindowsIconEra;
	role: WindowsEraIconRole;
}

export function resolveInitialVmExeIcon(mount: MountedVmDisk, relPath: string): ResolvedVmExeIcon {
	const normRel = normalizeVmRelPath(relPath);
	const exeName = normRel.slice(normRel.lastIndexOf('/') + 1) || 'program.exe';
	const era = inferWindowsEraForVmMount(mount);
	const role = inferWindowsEraIconRoleForExe(exeName);
	const cached = getCachedVmExeIcon(mount.vmId, normRel);
	if (typeof cached === 'string' && cached.length > 0) {
		return { icon: cached, isRealPeIcon: true, era, role };
	}
	const stubIcon = lookupVmPeStub(mount, normRel)?.iconDataUrl;
	if (stubIcon) {
		setCachedVmExeIcon(mount.vmId, normRel, stubIcon);
		return { icon: stubIcon, isRealPeIcon: true, era, role };
	}
	return { icon: getWindowsEraIcon(era, role), isRealPeIcon: false, era, role };
}
