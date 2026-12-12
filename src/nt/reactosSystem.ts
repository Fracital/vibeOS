// ReactOS shell session on the Win32 HLE: the ReactOS install on the vibedos-reactos disk
// (C:\ReactOS, FAT32) supplies explorer.exe, its shell DLLs, its registry hives and its
// wallpaper, so the ReactOS Desktop entry runs ReactOS's own shell code and draws ReactOS's
// own windows and icons.

import { mountRegfHiveLazy } from './regfParser';
import type { NtRegistry } from './registry';
import type { NtFsLike, NtFsStat } from './types';

export const REACTOS_SYSTEM_ROOT = 'ReactOS';

// real ReactOS images mapped into explorer.exe instead of the HLE packs: the shell namespace
// and folder views (shell32), the controls they draw with (comctl32) and the explorer
// window, address bar and start menu (browseui). Their imports of user32, gdi32, kernel32 and
// the rest still bind to the HLE.
export const REACTOS_SHELL_DLLS: readonly string[] = ['shell32.dll', 'comctl32.dll', 'browseui.dll', 'shlwapi.dll', 'uxtheme.dll'];

// the default profile of the installed system; HKCU comes from its ntuser.dat
export const REACTOS_PROFILE_DIR = 'Documents and Settings/Administrator';

// the environment the installed system gives its Administrator session; shell32 expands
// the profile folders in HKCU User Shell Folders (%USERPROFILE%\Desktop) with it, and an
// unset USERPROFILE put the desktop and start menu at C:\Desktop and C:\Start Menu
export const REACTOS_SESSION_ENV: Readonly<Record<string, string>> = {
	USERNAME: 'Administrator',
	USERPROFILE: 'C:\\Documents and Settings\\Administrator',
	ALLUSERSPROFILE: 'C:\\Documents and Settings\\All Users',
	APPDATA: 'C:\\Documents and Settings\\Administrator\\Application Data',
	HOMEDRIVE: 'C:',
	HOMEPATH: '\\Documents and Settings\\Administrator',
	PROGRAMFILES: 'C:\\Program Files',
	COMMONPROGRAMFILES: 'C:\\Program Files\\Common Files',
	TEMP: 'C:\\Documents and Settings\\Administrator\\Local Settings\\Temp',
	TMP: 'C:\\Documents and Settings\\Administrator\\Local Settings\\Temp',
};

function normalize(path: string): string {
	return path.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, '') || '/';
}

// ReactOS keeps its system tree in C:\ReactOS, while the Win32 HLE answers C:\Windows for
// GetWindowsDirectory and GetSystemDirectory and builds shell32.dll, imageres.dll and font
// paths from it. Paths under drive_c/Windows read the same files from drive_c/ReactOS, so
// SHGetFileInfo and ExtractIconEx on C:\Windows\system32\shell32.dll get ReactOS's icons.
export function createReactOsDriveFs(base: NtFsLike, driveCRoot: string): NtFsLike {
	const root = normalize(driveCRoot);
	const winPrefix = `${root}/windows`;
	const map = (path: string): string => {
		const norm = normalize(path);
		const lower = norm.toLowerCase();
		if (lower === winPrefix || lower.startsWith(`${winPrefix}/`)) {
			return `${root}/${REACTOS_SYSTEM_ROOT}${norm.slice(winPrefix.length)}`;
		}
		return norm;
	};
	return {
		readFile: (p) => base.readFile(map(p)),
		writeFile: (p, d) => base.writeFile(map(p), d),
		readFileBytes: (p) => base.readFileBytes(map(p)),
		writeFileBytes: (p, d) => base.writeFileBytes(map(p), d),
		readdir: (p) => base.readdir(map(p)),
		mkdir: (p, o) => base.mkdir(map(p), o),
		rm: (p, o) => base.rm(map(p), o),
		exists: (p) => base.exists(map(p)),
		stat: (p): Promise<NtFsStat> => base.stat(map(p)),
		rename: (a, b) => base.rename(map(a), map(b)),
	};
}

async function readOptional(fs: NtFsLike, path: string): Promise<Uint8Array | null> {
	try {
		if (!(await fs.exists(path))) return null;
		const bytes = await fs.readFileBytes(path);
		return bytes.byteLength > 0 ? bytes : null;
	} catch {
		return null;
	}
}

export interface ReactOsShellImages {
	explorer: Uint8Array;
	// lowercase file name to image, for X86HleKernel.loadBundle
	dlls: Record<string, Uint8Array>;
}

// explorer.exe and the shell DLLs from the installed system; null when the disk has no
// ReactOS install readable at driveCRoot
export async function loadReactOsShellImages(fs: NtFsLike, driveCRoot: string): Promise<ReactOsShellImages | null> {
	const root = `${normalize(driveCRoot)}/${REACTOS_SYSTEM_ROOT}`;
	const [explorer, ...dlls] = await Promise.all([
		readOptional(fs, `${root}/explorer.exe`),
		...REACTOS_SHELL_DLLS.map((name) => readOptional(fs, `${root}/system32/${name}`)),
	]);
	if (!explorer) return null;
	const out: Record<string, Uint8Array> = {};
	REACTOS_SHELL_DLLS.forEach((name, i) => {
		const bytes = dlls[i];
		if (bytes) out[name] = bytes;
	});
	if (Object.keys(out).length !== REACTOS_SHELL_DLLS.length) return null;
	return { explorer, dlls: out };
}

// the installed system's hives: SOFTWARE carries the shell's CLSID and folder registrations,
// SYSTEM and DEFAULT the machine and default user settings, the profile's ntuser.dat HKCU
// (desktop colors, wallpaper, explorer view state)
export async function mountReactOsHives(registry: NtRegistry, fs: NtFsLike, driveCRoot: string): Promise<number> {
	const root = normalize(driveCRoot);
	const hives: Array<[string, string]> = [
		[`${root}/${REACTOS_SYSTEM_ROOT}/system32/config/SOFTWARE`, 'HKLM\\SOFTWARE'],
		[`${root}/${REACTOS_SYSTEM_ROOT}/system32/config/SYSTEM`, 'HKLM\\SYSTEM'],
		[`${root}/${REACTOS_SYSTEM_ROOT}/system32/config/DEFAULT`, 'HKU\\.DEFAULT'],
		[`${root}/${REACTOS_PROFILE_DIR}/ntuser.dat`, 'HKCU'],
	];
	const blobs = await Promise.all(hives.map(([path]) => readOptional(fs, path)));
	let mounted = 0;
	hives.forEach(([, mountPoint], i) => {
		const bytes = blobs[i];
		if (!bytes) return;
		try {
			mountRegfHiveLazy(registry, mountPoint, bytes);
			mounted++;
		} catch {
			// a damaged hive leaves that key to the HLE defaults
		}
	});
	return mounted;
}

export interface ReactOsVisualStyleHost {
	readonly mem: { heapAlloc(size: number, zero: boolean): number; writeU32(addr: number, value: number): void };
	readonly win32: { requestThemeChangedBroadcast(): void };
	callGuestExport(moduleName: string, exportName: string, args: number[]): Promise<number | null>;
}

// the installed visual style (HKCU ThemeManager DllName, Mizu on a fresh install) through
// the real uxtheme.dll: its ThemeInitApiHook(uahLoadInit, USERAPIHOOK*) is what user32 runs
// when it loads the theme hooks into a process, and it loads the style; the windows then
// learn of it from WM_THEMECHANGED, sent once explorer first waits for input. Call after
// the bundle is loaded and before the entry point runs.
export async function activateReactOsVisualStyle(hle: ReactOsVisualStyleHost): Promise<boolean> {
	// USERAPIHOOK (32-bit): the size field, 19 function pointers and 3 UAHOWP message masks
	const USERAPIHOOK_SIZE = 0x68;
	const uah = hle.mem.heapAlloc(USERAPIHOOK_SIZE, true);
	if (uah === 0) return false;
	hle.mem.writeU32(uah, USERAPIHOOK_SIZE);
	const ok = await hle.callGuestExport('uxtheme.dll', 'ThemeInitApiHook', [0 /* uahLoadInit */, uah]);
	if (!ok) return false;
	hle.win32.requestThemeChangedBroadcast();
	return true;
}
