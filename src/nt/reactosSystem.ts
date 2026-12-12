// ReactOS shell session on the Win32 HLE: the ReactOS install on the vibedos-reactos disk
// (C:\ReactOS, FAT32) supplies explorer.exe, its shell DLLs, its registry hives and its
// wallpaper, so the ReactOS Desktop entry runs ReactOS's own shell code and draws ReactOS's
// own windows and icons.

import { mountRegfHiveLazy } from './regfParser';
import { encodeRgbaToPngBytes, extractWinBitmap, findPeResourceData } from './x86hle/peIconExtractor';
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

// ---------------------------------------------------------------------------
// Window chrome of the installed visual style. vibeOS draws window frames and caption text
// in HTML (DOM text, CSS fonts); for the ReactOS session they take their pixels from the
// visual style file itself: the [Window.Caption], [Window.FrameLeft|Right|Bottom] and
// [Window.Close|Max|Min|RestoreButton] images of its INI, sliced by ImageCount and keyed on
// TransparentColor, with the caption height, fonts and text colors of its [SysMetrics].
// ---------------------------------------------------------------------------

export interface VisualStyleChrome {
	// CSS for windows under `scope`
	css: string;
	// SysMetrics CaptionBarHeight: the HLE's iCaptionHeight, so client areas line up
	captionHeight: number;
}

type IniSections = Map<string, Map<string, string>>;

function parseIni(text: string): IniSections {
	const out: IniSections = new Map();
	let cur: Map<string, string> | null = null;
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line || line.startsWith(';')) continue;
		const sec = /^\[(.+)\]$/.exec(line);
		if (sec) {
			cur = new Map();
			out.set(sec[1].toLowerCase(), cur);
			continue;
		}
		const eq = line.indexOf('=');
		if (cur && eq > 0) cur.set(line.slice(0, eq).trim().toLowerCase(), line.slice(eq + 1).trim());
	}
	return out;
}

function decodeTextResource(data: Uint8Array): string {
	const utf16 = data.length >= 2 && (data[1] === 0 || (data[0] === 0xff && data[1] === 0xfe));
	return new TextDecoder(utf16 ? 'utf-16le' : 'latin1').decode(data).replace(/^﻿/, '');
}

function rgbTriplet(v: string | undefined): [number, number, number] | null {
	const m = v ? /^(\d+)\s+(\d+)\s+(\d+)/.exec(v) : null;
	return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function cssColor(v: string | undefined, fallback: string): string {
	const t = rgbTriplet(v);
	return t ? `rgb(${t[0]}, ${t[1]}, ${t[2]})` : fallback;
}

function toBase64(bytes: Uint8Array): string {
	let bin = '';
	for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(bin);
}

interface Slice {
	width: number;
	height: number;
	rgba: Uint8ClampedArray;
}

function sliceImage(img: Slice, count: number, index: number, vertical: boolean): Slice {
	const n = Math.max(1, count);
	const w = vertical ? img.width : Math.floor(img.width / n);
	const h = vertical ? Math.floor(img.height / n) : img.height;
	const out = new Uint8ClampedArray(w * h * 4);
	for (let y = 0; y < h; y++) {
		const sy = vertical ? index * h + y : y;
		const sx0 = vertical ? 0 : index * w;
		out.set(img.rgba.subarray((sy * img.width + sx0) * 4, (sy * img.width + sx0 + w) * 4), y * w * 4);
	}
	return { width: w, height: h, rgba: out };
}

function dataUrl(img: Slice): string {
	return `data:image/png;base64,${toBase64(encodeRgbaToPngBytes(img.width, img.height, img.rgba))}`;
}

// a frame image of a vertical sizing part stretched to one pixel row (FrameLeft/Right), so
// three parts compose one nine-slice border image
function centerRow(img: Slice): Slice {
	const y = Math.floor(img.height / 2);
	return { width: img.width, height: 1, rgba: img.rgba.slice(y * img.width * 4, (y + 1) * img.width * 4) };
}

export function buildVisualStyleChrome(msstyles: Uint8Array, scope: string, colorName = '', sizeName = ''): VisualStyleChrome | null {
	const themesIni = findPeResourceData(msstyles, 'TEXTFILE', 'THEMES_INI');
	if (!themesIni) return null;
	// the color and size variant's INI: [File.<color>] names it (FileName=...), else the
	// first variant INI in the file
	const themes = parseIni(decodeTextResource(themesIni));
	let variantName = '';
	for (const [sec, kv] of themes) {
		if (!sec.startsWith('file.')) continue;
		const cn = (kv.get('colorschemes') ?? '').toLowerCase();
		const sz = (kv.get('sizes') ?? '').toLowerCase();
		if ((!colorName || cn.split(',').map((x) => x.trim()).includes(colorName.toLowerCase())) && (!sizeName || sz.split(',').map((x) => x.trim()).includes(sizeName.toLowerCase()))) {
			variantName = sec.slice(5).toUpperCase();
			break;
		}
	}
	const iniData =
		(variantName ? findPeResourceData(msstyles, 'TEXTFILE', `${variantName}_INI`) : null) ??
		findPeResourceData(msstyles, 'TEXTFILE', 'NORMALNORMAL_INI');
	if (!iniData) return null;
	const ini = parseIni(decodeTextResource(iniData));
	const sys = ini.get('sysmetrics') ?? new Map<string, string>();
	const part = (name: string): Map<string, string> => ini.get(name.toLowerCase()) ?? new Map();

	const load = (sec: Map<string, string>, key = 'imagefile'): Slice | null => {
		const file = sec.get(key);
		if (!file) return null;
		const resName = file.replace(/[\\/.]/g, '_').toUpperCase();
		const bmp = extractWinBitmap(msstyles, resName);
		if (!bmp) return null;
		const rgba = new Uint8ClampedArray(bmp.rgba);
		const transparent = /^true$/i.test(sec.get('transparent') ?? '');
		const key3 = rgbTriplet(sec.get('transparentcolor')) ?? [255, 0, 255];
		if (transparent || sec.has('transparentcolor')) {
			for (let i = 0; i < rgba.length; i += 4) {
				if (rgba[i] === key3[0] && rgba[i + 1] === key3[1] && rgba[i + 2] === key3[2]) rgba[i + 3] = 0;
			}
		}
		return { width: bmp.width, height: bmp.height, rgba };
	};
	const states = (sec: Map<string, string>, img: Slice | null): Slice[] => {
		if (!img) return [];
		const count = Number(sec.get('imagecount') ?? '1') || 1;
		const vertical = !/^horizontal$/i.test(sec.get('imagelayout') ?? 'vertical');
		return Array.from({ length: count }, (_, i) => sliceImage(img, count, i, vertical));
	};
	const margins = (sec: Map<string, string>): [number, number, number, number] => {
		const m = (sec.get('sizingmargins') ?? '0,0,0,0').split(',').map((x) => Number(x.trim()) || 0);
		return [m[0] ?? 0, m[1] ?? 0, m[2] ?? 0, m[3] ?? 0];
	};

	const captionPart = part('Window.Caption');
	const captions = states(captionPart, load(captionPart));
	if (captions.length === 0) return null;
	const [cl, cr, ct, cb] = margins(captionPart);
	const captionHeight = Number(sys.get('captionbarheight') ?? '') || captions[0].height;
	const font = (v: string | undefined): string => {
		const m = v ? /^([^,]+),\s*(\d+)(.*)$/.exec(v) : null;
		if (!m) return '';
		const px = Math.round((Number(m[2]) * 96) / 72);
		return `font-family: "${m[1].trim()}", Tahoma, "Open Sans", sans-serif; font-size: ${px}px; font-weight: ${/bold/i.test(m[3]) ? 700 : 400};`;
	};
	const activeText = cssColor(part('Window.Caption(Active)').get('textcolor') ?? sys.get('captiontext'), '#000000');
	const inactiveText = cssColor(part('Window.Caption(Inactive)').get('textcolor') ?? sys.get('inactivecaptiontext'), '#808080');

	// frame: FrameLeft, FrameRight and FrameBottom composed into one nine-slice image per
	// state (active, inactive), each side 4 px as SM_CXFRAME of the classic metrics
	const fl = states(part('Window.FrameLeft'), load(part('Window.FrameLeft')));
	const fr = states(part('Window.FrameRight'), load(part('Window.FrameRight')));
	const fb = states(part('Window.FrameBottom'), load(part('Window.FrameBottom')));
	const frameImage = (i: number): string | null => {
		const L = fl[i] ? centerRow(fl[i]) : null;
		const R = fr[i] ? centerRow(fr[i]) : null;
		const B = fb[i] ?? null;
		if (!L || !R || !B) return null;
		const w = L.width + 1 + R.width;
		const h = 1 + B.height;
		const out = new Uint8ClampedArray(w * h * 4);
		const put = (x: number, y: number, src: Uint8ClampedArray, o: number): void => out.set(src.subarray(o, o + 4), (y * w + x) * 4);
		for (let x = 0; x < L.width; x++) put(x, 0, L.rgba, x * 4);
		for (let x = 0; x < R.width; x++) put(L.width + 1 + x, 0, R.rgba, x * 4);
		// the bottom row: its left and right corners as drawn, one center column between
		for (let y = 0; y < B.height; y++) {
			for (let x = 0; x < w; x++) {
				const sx = x < L.width ? x : x > L.width ? B.width - (w - x) : Math.floor(B.width / 2);
				put(x, 1 + y, B.rgba, (y * B.width + Math.max(0, Math.min(B.width - 1, sx))) * 4);
			}
		}
		return dataUrl({ width: w, height: h, rgba: out });
	};
	const frameActive = frameImage(0);
	const frameInactive = frameImage(1) ?? frameActive;
	const frameL = fl[0]?.width ?? 4;
	const frameR = fr[0]?.width ?? 4;
	const frameB = fb[0]?.height ?? 4;

	const lines: string[] = [];
	const w = `${scope} .w32-window:not(.w32-borderless):not(.w32-embedded-primary)`;
	if (frameActive) {
		lines.push(`${w} { padding: 0; box-shadow: none; border-style: solid; border-width: 0 4px 4px 4px; border-image: url("${frameActive}") 0 ${frameR} ${frameB} ${frameL} fill / 0 4px 4px 4px stretch; background: ${cssColor(sys.get('btnface'), 'var(--w32-face)')}; }`);
		lines.push(`${w}.w32-inactive { border-image-source: url("${frameInactive}"); }`);
	}
	lines.push(
		`${w} > .w32-titlebar { height: ${captionHeight}px; min-height: ${captionHeight}px; margin: 0 -4px 1px -4px; padding: 0 ${Math.max(2, cr)}px 0 ${Math.max(4, cl)}px; background: none; border-style: solid; border-width: ${ct}px ${cr}px ${cb}px ${cl}px; border-image: url("${dataUrl(captions[0])}") ${ct} ${cr} ${cb} ${cl} fill / ${ct}px ${cr}px ${cb}px ${cl}px stretch; color: ${activeText}; ${font(sys.get('captionfont'))} box-sizing: border-box; }`,
	);
	if (captions[1]) lines.push(`${w}.w32-inactive > .w32-titlebar { border-image-source: url("${dataUrl(captions[1])}"); color: ${inactiveText}; }`);

	// caption buttons: background states normal, hot, pushed, disabled, then the same four
	// for an inactive window; the button images carry their glyph
	const button = (sec: string, selector: string): void => {
		const p = part(sec);
		const img = load(p, p.has('imagefile1') ? 'imagefile1' : 'imagefile');
		const st = states(p, img);
		if (st.length === 0) return;
		const url = (i: number): string => dataUrl(st[Math.min(i, st.length - 1)]);
		const bw = st[0].width;
		const bh = st[0].height;
		const base = `${w} .w32-caption-btns ${selector}`;
		lines.push(`${base} { width: ${bw}px; height: ${bh}px; border: none; box-shadow: none; padding: 0; background: url("${url(0)}") no-repeat; }`);
		lines.push(`${base} svg { display: none; }`);
		lines.push(`${base}:hover { background-image: url("${url(1)}"); }`);
		lines.push(`${base}:active { background-image: url("${url(2)}"); padding: 0; border: none; box-shadow: none; }`);
		if (st.length >= 8) lines.push(`${w}.w32-inactive .w32-caption-btns ${selector} { background-image: url("${url(4)}"); }`);
	};
	button('Window.CloseButton', '.w32-caption-btn-close');
	button('Window.MaxButton', '.w32-caption-btn[title="Maximize"]');
	button('Window.RestoreButton', '.w32-caption-btn[title="Restore"]');
	button('Window.MinButton', '.w32-caption-btn[title="Minimize"]');
	lines.push(`${w} .w32-caption-btns { gap: 2px; }`);
	return { css: lines.join('\n'), captionHeight };
}

export interface ReactOsChromeHost {
	readonly registry: NtRegistry;
	readonly fs: NtFsLike;
	readonly objectManager: { windowsToPosix(path: string): string };
}

// the chrome of the visual style named in HKCU\...\ThemeManager (DllName, ColorName,
// SizeName); null when no style is active or its file cannot be read
export async function loadReactOsVisualStyleChrome(nt: ReactOsChromeHost, scope: string): Promise<VisualStyleChrome | null> {
	const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\ThemeManager';
	const str = (name: string): string => {
		const v = nt.registry.queryValue(key, name);
		return v && typeof v.data === 'string' ? v.data : '';
	};
	if (str('ThemeActive') !== '1') return null;
	const dll = str('DllName').replace(/%SystemRoot%/gi, `C:\\${REACTOS_SYSTEM_ROOT}`);
	if (!dll) return null;
	try {
		const bytes = await nt.fs.readFileBytes(nt.objectManager.windowsToPosix(dll));
		return buildVisualStyleChrome(bytes, scope, str('ColorName'), str('SizeName'));
	} catch {
		return null;
	}
}
