// user32, shell32 and comctl32 exports that the catalog's shell binaries import
// by ordinal only. Which function an unnamed ordinal is depends on the Windows
// version of the importer; each entry names the version it was taken from.

import { ComClass, CoverageCall, callComMethod, def, defForward, writeGuid } from './apiCoverageCore';
import { mapSL } from './coverageWin9xThunks';

const U32 = 'user32.dll';
const SH32 = 'shell32.dll';
const CC = 'comctl32.dll';
const K32 = 'kernel32.dll';
const GDI = 'gdi32.dll';
const S_OK = 0;
const S_FALSE = 1;
const E_FAIL = 0x8000_4005;
const E_INVALIDARG = 0x8007_0057;
const E_OUTOFMEMORY = 0x8007_000e;
const ERROR_INVALID_WINDOW_HANDLE = 1400;
const HRESULT_FILE_NOT_FOUND = 0x8007_0002;
const MAX_PATH = 260;

const guidArg = (c: CoverageCall, guid: string): number => {
	const p = c.scratch(16);
	writeGuid(c.mem, p, guid);
	return p;
};

const free = (c: CoverageCall, ...ptrs: number[]): void => {
	for (const p of ptrs) if (p !== 0) c.mem.heapFree(p);
};

// ---------------------------------------------------------------------------
// user32

// Windows 7 and 8.1 #1554 (HWND, const RECT*): stores the per-window rectangle
// attribute (attribute 4 of the window's DWM redirection data; dwmapi sets it
// for the thumbnail and peek code). A NULL rectangle resets it.
const windowRects = new Map<number, [number, number, number, number]>();
def(U32, 'Ordinal#1554', 2, (c) => {
	const hwnd = c.arg(0);
	if (!c.host.windows.has(hwnd)) return c.fail(ERROR_INVALID_WINDOW_HANDLE);
	const p = c.arg(1);
	if (p === 0) windowRects.delete(hwnd);
	else windowRects.set(hwnd, [c.mem.readU32(p), c.mem.readU32(p + 4), c.mem.readU32(p + 8), c.mem.readU32(p + 12)]);
	c.ret(1);
});

export function windowAttributeRect(hwnd: number): [number, number, number, number] | undefined {
	return windowRects.get(hwnd);
}

// Windows 7 #2000 (NtUserCallNoParam 5): TRUE once the logon session has loaded
// the desktop wallpaper. Nothing loads it before the shell here, so shell32
// reads Control Panel\Desktop\Wallpaper and applies it itself.
def(U32, 'Ordinal#2000', 0, (c) => c.ret(0));

// Windows 8.1 and 10 #2521 GetProcessDpiAwarenessInternal(hProcess, *awareness)
def(U32, 'Ordinal#2521', 2, async (c) => {
	const out = c.arg(1);
	if (out === 0) return c.fail(87);
	const hr = await c.callHle('shcore.dll', 'GetProcessDpiAwareness', [c.arg(0), out]);
	c.ret(hr === S_OK ? 1 : 0);
});

// Windows 8.1 #2525 and #2527: the enumerators uxtheme uses, which also list
// immersive windows (there are none here) and otherwise match EnumChildWindows
// and EnumDesktopWindows
defForward(U32, 'Ordinal#2525', U32, 'EnumChildWindows');
defForward(U32, 'Ordinal#2527', U32, 'EnumDesktopWindows');

// Windows 8.1 #2557 (RECT*, toAwareness, fromAwareness): converts a rectangle
// between DPI awareness levels. Every monitor runs at 96 DPI here, where the
// conversion leaves the rectangle as it is.
def(U32, 'Ordinal#2557', 3, (c) => c.ret(c.arg(0) !== 0 ? 1 : 0));

// ---------------------------------------------------------------------------
// shell32

// Windows NT 4.0 #84 SHIsBadInterfacePtr(punk, cbVtbl): TRUE when punk, its
// vtable or the vtable's Release slot cannot be read
def(SH32, 'Ordinal#84', 2, (c) => {
	const punk = c.arg(0);
	const cb = Math.max(4, c.arg(1));
	if (punk === 0 || !c.mem.isMapped(punk, 4)) return c.ret(1);
	const vtbl = c.mem.readU32(punk);
	if (vtbl === 0 || !c.mem.isMapped(vtbl, cb)) return c.ret(1);
	const release = c.mem.readU32(vtbl + 8);
	c.ret(release !== 0 && c.mem.isMapped(release, 1) ? 0 : 1);
});

// Windows NT 4.0 and 95 #197 SHGlobalDefect(lpv): a debug build leak check; the
// retail DLL returns at once
def(SH32, 'Ordinal#197', 1, (c) => c.ret(0));

// Windows NT 4.0 #208 Link_RemoveExtraDataSection(psl, dwSig): console.cpl drops
// the NT_CONSOLE_PROPS block of a shortcut this way
const IID_ISHELLLINKDATALIST = '{45E2B4AE-B1C3-11D0-B92F-00A0C90312E1}';
def(SH32, 'Ordinal#208', 2, async (c) => {
	const psl = c.arg(0);
	if (psl === 0) return c.ret(0);
	const iid = guidArg(c, IID_ISHELLLINKDATALIST);
	const pp = c.scratch(4);
	const hr = await callComMethod(c, psl, 0, [iid, pp]);
	const dl = c.mem.readU32(pp);
	if (hr === S_OK && dl !== 0) {
		await callComMethod(c, dl, 5, [c.arg(1)]); // RemoveDataBlock
		await callComMethod(c, dl, 2, []);
	}
	free(c, iid, pp);
	c.ret(0);
});

// Windows XP #233 SHGetUserPicturePathW(pszUsername, dwFlags, pszPath)
const SHGUPP_FLAG_BASEPATH = 0x1;
const SHGUPP_FLAG_DEFAULTPICSPATH = 0x2;
const SHGUPP_FLAG_CREATE = 0x8000_0000;
const CSIDL_COMMON_APPDATA = 0x23;
const CSIDL_FLAG_CREATE = 0x8000;

const fileExists = async (c: CoverageCall, path: string): Promise<boolean> => {
	const p = c.allocStr(path, true);
	const a = await c.callHle(K32, 'GetFileAttributesW', [p]);
	free(c, p);
	return a !== 0xffff_ffff;
};

const ensureDir = async (c: CoverageCall, path: string): Promise<void> => {
	let cur = '';
	for (const part of path.split('\\')) {
		cur = cur ? `${cur}\\${part}` : part;
		if (/^[a-zA-Z]:$/.test(cur)) continue;
		const p = c.allocStr(cur, true);
		await c.callHle(K32, 'CreateDirectoryW', [p, 0]);
		free(c, p);
	}
};

async function userPicturePath(c: CoverageCall, user: string | null, flags: number): Promise<{ hr: number; path: string }> {
	const buf = c.scratch(MAX_PATH * 2);
	const csidl = flags & SHGUPP_FLAG_CREATE ? CSIDL_COMMON_APPDATA | CSIDL_FLAG_CREATE : CSIDL_COMMON_APPDATA;
	const hr = await c.callHle(SH32, 'SHGetFolderPathW', [0, csidl, 0, 0, buf]);
	let path = c.mem.readWString(buf, MAX_PATH);
	free(c, buf);
	if (hr !== S_OK) return { hr, path: '' };
	path += flags & SHGUPP_FLAG_DEFAULTPICSPATH ? '\\Microsoft\\User Account Pictures\\Default Pictures' : '\\Microsoft\\User Account Pictures';
	if (flags & SHGUPP_FLAG_CREATE) await ensureDir(c, path);
	if (flags & (SHGUPP_FLAG_BASEPATH | SHGUPP_FLAG_DEFAULTPICSPATH)) return { hr: S_OK, path };
	let name = user;
	if (name === null) {
		const nb = c.scratch(0x202);
		const pn = c.scratch(4);
		c.mem.writeU32(pn, 0x101);
		const ok = await c.callHle('advapi32.dll', 'GetUserNameW', [nb, pn]);
		name = ok ? c.mem.readWString(nb, 0x101) : null;
		free(c, nb, pn);
		if (name === null) return { hr: E_FAIL, path: '' };
	}
	const pic = `${path}\\${name}.bmp`;
	if (await fileExists(c, pic)) return { hr: S_OK, path: pic };
	if (!(flags & SHGUPP_FLAG_CREATE)) return { hr: HRESULT_FILE_NOT_FOUND, path: '' };
	// no picture yet: give the user one of the default pictures
	const defaults = await userPicturePath(c, null, SHGUPP_FLAG_DEFAULTPICSPATH);
	if (defaults.hr !== S_OK) return defaults;
	const fd = c.scratch(592);
	const spec = c.allocStr(`${defaults.path}\\*.bmp`, true);
	const h = await c.callHle(K32, 'FindFirstFileW', [spec, fd]);
	const found: string[] = [];
	if (h !== 0xffff_ffff) {
		do found.push(c.mem.readWString(fd + 44, MAX_PATH));
		while (found.length < 100 && (await c.callHle(K32, 'FindNextFileW', [h, fd])) !== 0);
		await c.callHle(K32, 'FindClose', [h]);
	}
	free(c, fd, spec);
	if (found.length === 0) return { hr: E_FAIL, path: '' };
	const src = c.allocStr(`${defaults.path}\\${found[Math.floor(Math.random() * found.length)]}`, true);
	const dst = c.allocStr(pic, true);
	const ok = await c.callHle(K32, 'CopyFileW', [src, dst, 0]);
	free(c, src, dst);
	return ok ? { hr: S_OK, path: pic } : { hr: E_FAIL, path: '' };
}

def(SH32, 'Ordinal#233', 3, async (c) => {
	const flags = c.arg(1);
	const out = c.arg(2);
	if ((flags & ~0x8000_0003) !== 0 || out === 0) return c.ret(E_INVALIDARG);
	const r = await userPicturePath(c, c.arg(0) !== 0 ? c.argStr(0, true) : null, flags);
	if (r.hr === S_OK) c.putStr(out, r.path, MAX_PATH, true);
	c.ret(r.hr);
});

// Windows XP #719 SHParseDarwinIDFromCacheW(pszDescriptor, ppszOut) and #732
// SHReValidateDarwinCache(): the cache holds the Windows Installer advertised
// shortcuts the Start menu registered (SHRegisterDarwinLink); a descriptor that
// is not in it is reported as a missing file
const darwinCache = new Map<string, string>();
export function registerDarwinLink(descriptor: string, localPath: string): void {
	darwinCache.set(descriptor, localPath);
}
def(SH32, 'Ordinal#719', 2, async (c) => {
	const path = darwinCache.get(c.argStr(0, true));
	if (path === undefined) return c.ret(HRESULT_FILE_NOT_FOUND);
	const p = c.allocStr(path, true);
	const hr = await c.callHle('shlwapi.dll', 'SHStrDupW', [p, c.arg(1)]);
	free(c, p);
	c.ret(hr);
});
def(SH32, 'Ordinal#732', 0, async (c) => {
	for (const [desc, path] of darwinCache) if (!(await fileExists(c, path))) darwinCache.delete(desc);
	c.ret(0);
});

// #744 Create_IEnumUICommand(punk, const WVTASKITEM*, cItems, IEnumUICommand**)
// and the Windows 7 #763 that builds the same enumerator: the web view task
// list of a folder (appwiz.cpl "Programs and Features").
// WVTASKITEM: pguidCanonicalName, pszDllName, dwTitleIndexNoSelection,
// dwTitleIndexFileSelected, dwTitleIndexFolderSelected, dwTitleIndexMultiSelected,
// dwTooltipIndex, dwIconIndex, pfn_get_State, pfn_Invoke (40 bytes)
const IID_IUIELEMENT = '{EC6FE84F-DC14-4FBB-889F-EA50FE27FE0F}';
const IID_IUICOMMAND = '{4026DFB9-7691-4142-B71C-DCF08EA4DD9C}';
const IID_IENUMUICOMMAND = '{869447DA-9F84-4E2A-B92D-00642DC8A911}';

interface TaskState {
	punk: number;
	item: number;
}
interface TaskEnumState {
	punk: number;
	items: number;
	count: number;
	pos: number;
}

const loadTaskString = async (c: CoverageCall, item: number, index: number): Promise<string> => {
	if (index === 0) return '';
	const dll = c.mem.readU32(item + 4);
	const h = dll !== 0 ? await c.callHle(K32, 'LoadLibraryExW', [dll, 0, 2]) : 0;
	if (h === 0) return '';
	const buf = c.scratch(1024);
	const n = await c.callHle(U32, 'LoadStringW', [h, index, buf, 512]);
	const s = n > 0 ? c.mem.readWString(buf, n + 1).slice(0, n) : '';
	free(c, buf);
	await c.callHle(K32, 'FreeLibrary', [h]);
	return s;
};

const returnTaskString = async (c: CoverageCall, out: number, text: string): Promise<void> => {
	if (out === 0) return c.ret(E_INVALIDARG);
	const p = c.allocStr(text, true);
	const hr = await c.callHle('shlwapi.dll', 'SHStrDupW', [p, out]);
	free(c, p);
	c.ret(hr);
};

// item array selection decides the title: no selection, file, folder or several
const titleIndex = async (c: CoverageCall, item: number, psia: number): Promise<number> => {
	if (psia === 0) return c.mem.readU32(item + 8);
	const pn = c.scratch(4);
	const hr = await callComMethod(c, psia, 7, [pn]); // IShellItemArray::GetCount
	const n = hr === S_OK ? c.mem.readU32(pn) : 0;
	free(c, pn);
	if (n === 0) return c.mem.readU32(item + 8);
	if (n > 1) return c.mem.readU32(item + 20);
	return c.mem.readU32(item + 12) || c.mem.readU32(item + 16);
};

const uiCommand: ComClass<TaskState> = new ComClass<TaskState>('Shell32UICommand', [IID_IUIELEMENT, IID_IUICOMMAND], [
	{
		name: 'get_Name',
		argc: 2,
		fn: async (c, _self, s) => returnTaskString(c, c.arg(2), await loadTaskString(c, s.item, await titleIndex(c, s.item, c.arg(1)))),
	},
	{
		name: 'get_Icon',
		argc: 2,
		fn: async (c, _self, s) => {
			const dll = c.mem.readU32(s.item + 4);
			const icon = c.mem.readU32(s.item + 28);
			await returnTaskString(c, c.arg(2), `${dll !== 0 ? c.str(dll, true) : 'shell32.dll'},-${icon}`);
		},
	},
	{
		name: 'get_Tooltip',
		argc: 2,
		fn: async (c, _self, s) => returnTaskString(c, c.arg(2), await loadTaskString(c, s.item, c.mem.readU32(s.item + 24))),
	},
	{
		name: 'get_CanonicalName',
		argc: 1,
		fn: (c, _self, s) => {
			const out = c.arg(1);
			const g = c.mem.readU32(s.item);
			if (out === 0) return c.ret(E_INVALIDARG);
			for (let i = 0; i < 16; i++) c.mem.writeU8(out + i, g !== 0 ? c.mem.readU8(g + i) : 0);
			c.ret(S_OK);
		},
	},
	{
		name: 'get_State',
		argc: 3,
		fn: async (c, _self, s) => {
			const out = c.arg(3);
			const pfn = c.mem.readU32(s.item + 32);
			if (pfn === 0) {
				if (out !== 0) c.mem.writeU32(out, 0); // UIS_ENABLED
				return c.ret(S_OK);
			}
			c.ret(await c.callGuest(pfn, [s.punk, c.arg(1), c.arg(2), out]));
		},
	},
	{
		name: 'Invoke',
		argc: 2,
		fn: async (c, _self, s) => {
			const pfn = c.mem.readU32(s.item + 36);
			c.ret(pfn !== 0 ? await c.callGuest(pfn, [s.punk, c.arg(1), c.arg(2)]) : E_FAIL);
		},
	},
]);

const taskEnum: ComClass<TaskEnumState> = new ComClass<TaskEnumState>('Shell32EnumUICommand', [IID_IENUMUICOMMAND], [
	{
		name: 'Next',
		argc: 3,
		fn: async (c, _self, s) => {
			const want = c.arg(1);
			const out = c.arg(2);
			const pFetched = c.arg(3);
			let n = 0;
			while (n < want && s.pos < s.count) {
				if (s.punk !== 0) await callComMethod(c, s.punk, 1, []);
				c.mem.writeU32(out + n * 4, uiCommand.create(c, { punk: s.punk, item: s.items + s.pos * 40 }));
				s.pos++;
				n++;
			}
			if (pFetched !== 0) c.mem.writeU32(pFetched, n);
			c.ret(n === want ? S_OK : S_FALSE);
		},
	},
	{
		name: 'Skip',
		argc: 1,
		fn: (c, _self, s) => {
			const k = c.arg(1);
			s.pos = Math.min(s.count, s.pos + k);
			c.ret(s.pos < s.count ? S_OK : S_FALSE);
		},
	},
	{
		name: 'Reset',
		argc: 0,
		fn: (c, _self, s) => {
			s.pos = 0;
			c.ret(S_OK);
		},
	},
	{
		name: 'Clone',
		argc: 1,
		fn: async (c, _self, s) => {
			if (c.arg(1) === 0) return c.ret(E_INVALIDARG);
			if (s.punk !== 0) await callComMethod(c, s.punk, 1, []);
			c.mem.writeU32(c.arg(1), taskEnum.create(c, { ...s }));
			c.ret(S_OK);
		},
	},
]);
const releasePunk = async (c: CoverageCall, punk: number): Promise<void> => {
	if (punk !== 0) await callComMethod(c, punk, 2, []);
};
uiCommand.onFinalRelease = (c, _self, s) => releasePunk(c, s.punk);
taskEnum.onFinalRelease = (c, _self, s) => releasePunk(c, s.punk);

const createTaskEnum = async (c: CoverageCall): Promise<void> => {
	const [punk, items, count, ppenum] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (ppenum === 0) return c.ret(E_INVALIDARG);
	c.mem.writeU32(ppenum, 0);
	if (items === 0 && count !== 0) return c.ret(E_INVALIDARG);
	if (punk !== 0) await callComMethod(c, punk, 1, []);
	const obj = taskEnum.create(c, { punk, items, count, pos: 0 });
	if (obj === 0) return c.ret(E_OUTOFMEMORY);
	c.mem.writeU32(ppenum, obj);
	c.ret(S_OK);
};
def(SH32, ['Ordinal#744', 'Ordinal#763'], 4, createTaskEnum);

// Windows XP #749 SHGetShellStyleHInstance(): the theme's ShellStyle.dll, or
// the classic one in system32, loaded as a data file
def(SH32, 'Ordinal#749', 0, async (c) => {
	const dir = c.scratch(MAX_PATH * 2);
	const color = c.scratch(200);
	let h = 0;
	const hr = await c.callHle('uxtheme.dll', 'GetCurrentThemeName', [dir, MAX_PATH, color, 100, 0, 0]);
	if (hr === S_OK) {
		const theme = c.mem.readWString(dir, MAX_PATH).replace(/\\[^\\]*$/, '');
		const p = c.allocStr(`${theme}\\Shell\\${c.mem.readWString(color, 100)}\\ShellStyle.dll`, true);
		h = await c.callHle(K32, 'LoadLibraryExW', [p, 0, 2]);
		free(c, p);
	}
	if (h === 0) {
		const src = c.allocStr('%SystemRoot%\\System32\\ShellStyle.dll', true);
		const n = await c.callHle(K32, 'ExpandEnvironmentStringsW', [src, dir, MAX_PATH]);
		if (n > 0 && n <= MAX_PATH) h = await c.callHle(K32, 'LoadLibraryExW', [dir, 0, 2]);
		free(c, src);
	}
	free(c, dir, color);
	c.ret(h);
});

// #750 SHGetAttributesFromDataObject(pdo, dwAttributeMask, *pdwAttributes, *pcItems):
// the SFGAO attributes of the items in the data object's Shell IDList Array
def(SH32, 'Ordinal#750', 4, async (c) => {
	const [pdo, mask, pAttr, pCount] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	let attrs = 0;
	let count = 0;
	let hr: number = S_FALSE;
	if (pdo !== 0) {
		const name = c.allocStr('Shell IDList Array', true);
		const cf = await c.callHle(U32, 'RegisterClipboardFormatW', [name]);
		free(c, name);
		// FORMATETC { cfFormat, ptd, dwAspect DVASPECT_CONTENT, lindex -1, tymed TYMED_HGLOBAL }
		const fe = c.scratch(20);
		c.mem.writeU16(fe, cf);
		c.mem.writeU32(fe + 8, 1);
		c.mem.writeU32(fe + 12, 0xffff_ffff);
		c.mem.writeU32(fe + 16, 1);
		const medium = c.scratch(12);
		if ((await callComMethod(c, pdo, 3, [fe, medium])) === S_OK) {
			hr = S_OK;
			const hg = c.mem.readU32(medium + 4);
			const cida = await c.callHle(K32, 'GlobalLock', [hg]);
			if (cida !== 0) {
				count = c.mem.readU32(cida);
				const parent = (cida + c.mem.readU32(cida + 4)) >>> 0;
				const ppDesk = c.scratch(4);
				await c.callHle(SH32, 'SHGetDesktopFolder', [ppDesk]);
				const desk = c.mem.readU32(ppDesk);
				let psf = desk;
				if (desk !== 0 && c.mem.readU16(parent) !== 0) {
					const iid = guidArg(c, '{000214E6-0000-0000-C000-000000000046}');
					const pp = c.scratch(4);
					if ((await callComMethod(c, desk, 5, [parent, 0, iid, pp])) === S_OK) psf = c.mem.readU32(pp);
					free(c, iid, pp);
				}
				if (psf !== 0 && count > 0) {
					const apidl = c.scratch(count * 4);
					for (let i = 0; i < count; i++) c.mem.writeU32(apidl + i * 4, (cida + c.mem.readU32(cida + 8 + i * 4)) >>> 0);
					const pa = c.scratch(4);
					c.mem.writeU32(pa, mask);
					if ((await callComMethod(c, psf, 9, [count, apidl, pa])) === S_OK) attrs = c.mem.readU32(pa) & mask;
					free(c, apidl, pa);
				}
				if (psf !== 0 && psf !== desk) await callComMethod(c, psf, 2, []);
				if (desk !== 0) await callComMethod(c, desk, 2, []);
				free(c, ppDesk);
				await c.callHle(K32, 'GlobalUnlock', [hg]);
			}
			await c.callHle('ole32.dll', 'ReleaseStgMedium', [medium]);
		}
		free(c, fe, medium);
	}
	if (pAttr !== 0) c.mem.writeU32(pAttr, attrs);
	if (pCount !== 0) c.mem.writeU32(pCount, count);
	c.ret(hr);
});

// Windows 7 #256 is the named SHCreateShellFolderView
defForward(SH32, 'Ordinal#256', SH32, 'SHCreateShellFolderView');

// #155 ILFree(LPITEMIDLIST pidl): frees an ITEMIDLIST allocated on the heap
def(SH32, 'Ordinal#155', 1, (c) => {
	const pidl = c.arg(0);
	if (pidl !== 0) c.mem.heapFree(pidl);
	c.ret(0);
});

// #727 SHGetImageList(int iImageList, REFIID riid, void **ppvObj):
// returns an IImageList COM object backed by comctl32.dll!ImageList_Create
const IID_IIMAGELIST = '{46EB5926-582E-4017-9FDF-E8998DAA0950}';
const IID_IIMAGELIST2 = '{192B9D83-50FC-457B-90A0-2B82A8B5DAE1}';
const SHIL_SIZES: Readonly<Record<number, [number, number]>> = {
	0: [32, 32], // SHIL_LARGE
	1: [16, 16], // SHIL_SMALL
	2: [48, 48], // SHIL_EXTRALARGE
	3: [16, 16], // SHIL_SYSSMALL
	4: [256, 256], // SHIL_JUMBO
};

interface ShellImageListState {
	himl: number;
	cx: number;
	cy: number;
	bkColor: number;
}

const shellImageListCom = new ComClass<ShellImageListState>(
	'Shell32ImageList',
	[IID_IIMAGELIST, IID_IIMAGELIST2],
	[
		{
			name: 'Add',
			argc: 3,
			fn: async (c, _self, s) => {
				const idx = (await c.callHle(CC, 'ImageList_Add', [s.himl, c.arg(1), c.arg(2)])) | 0;
				if (c.arg(3) !== 0) c.mem.writeU32(c.arg(3), idx >>> 0);
				c.ret(idx >= 0 ? S_OK : E_FAIL);
			},
		},
		{
			name: 'ReplaceIcon',
			argc: 3,
			fn: async (c, _self, s) => {
				const idx = (await c.callHle(CC, 'ImageList_ReplaceIcon', [s.himl, c.arg(1), c.arg(2)])) | 0;
				if (c.arg(3) !== 0) c.mem.writeU32(c.arg(3), idx >>> 0);
				c.ret(idx >= 0 ? S_OK : E_FAIL);
			},
		},
		{ name: 'SetOverlayImage', argc: 2, fn: (c) => c.ret(S_OK) },
		{ name: 'Replace', argc: 3, fn: (c) => c.ret(S_OK) },
		{
			name: 'AddMasked',
			argc: 3,
			fn: async (c, _self, s) => {
				const idx = (await c.callHle(CC, 'ImageList_AddMasked', [s.himl, c.arg(1), c.arg(2)])) | 0;
				if (c.arg(3) !== 0) c.mem.writeU32(c.arg(3), idx >>> 0);
				c.ret(idx >= 0 ? S_OK : E_FAIL);
			},
		},
		{ name: 'Draw', argc: 1, fn: (c) => c.ret(S_OK) },
		{
			name: 'Remove',
			argc: 1,
			fn: async (c, _self, s) => {
				const ok = await c.callHle(CC, 'ImageList_Remove', [s.himl, c.arg(1)]);
				c.ret(ok ? S_OK : E_FAIL);
			},
		},
		{
			name: 'GetIcon',
			argc: 3,
			fn: async (c, _self, s) => {
				const out = c.arg(3);
				if (out === 0) return c.ret(E_INVALIDARG);
				const hicon = await c.callHle(CC, 'ImageList_GetIcon', [s.himl, c.arg(1), c.arg(2)]);
				c.mem.writeU32(out, hicon);
				c.ret(hicon !== 0 ? S_OK : E_FAIL);
			},
		},
		{
			name: 'GetImageInfo',
			argc: 2,
			fn: (c) => {
				const pInfo = c.arg(2);
				if (pInfo === 0) return c.ret(E_INVALIDARG);
				c.mem.zero(pInfo, 32);
				c.ret(S_OK);
			},
		},
		{ name: 'Copy', argc: 4, fn: (c) => c.ret(S_OK) },
		{ name: 'Merge', argc: 7, fn: (c) => c.ret(E_FAIL) },
		{
			name: 'Clone',
			argc: 2,
			fn: async (c, _self, s) => {
				const ppv = c.arg(2);
				if (ppv === 0) return c.ret(E_INVALIDARG);
				const himl = await c.callHle(CC, 'ImageList_Create', [s.cx, s.cy, 0x0021, 4, 4]);
				if (himl === 0) return c.ret(E_OUTOFMEMORY);
				const obj = shellImageListCom.create(c, { himl, cx: s.cx, cy: s.cy, bkColor: s.bkColor });
				if (obj === 0) {
					await c.callHle(CC, 'ImageList_Destroy', [himl]);
					return c.ret(E_OUTOFMEMORY);
				}
				c.mem.writeU32(ppv, obj);
				c.ret(S_OK);
			},
		},
		{
			name: 'GetImageRect',
			argc: 2,
			fn: (c, _self, s) => {
				const prc = c.arg(2);
				if (prc === 0) return c.ret(E_INVALIDARG);
				c.mem.writeU32(prc, 0);
				c.mem.writeU32(prc + 4, 0);
				c.mem.writeU32(prc + 8, s.cx);
				c.mem.writeU32(prc + 12, s.cy);
				c.ret(S_OK);
			},
		},
		{
			name: 'GetIconSize',
			argc: 2,
			fn: (c, _self, s) => {
				const [pcx, pcy] = [c.arg(1), c.arg(2)];
				if (pcx === 0 || pcy === 0) return c.ret(E_INVALIDARG);
				c.mem.writeU32(pcx, s.cx);
				c.mem.writeU32(pcy, s.cy);
				c.ret(S_OK);
			},
		},
		{
			name: 'SetIconSize',
			argc: 2,
			fn: (c, _self, s) => {
				s.cx = c.arg(1);
				s.cy = c.arg(2);
				c.ret(S_OK);
			},
		},
		{
			name: 'GetImageCount',
			argc: 1,
			fn: async (c, _self, s) => {
				const pi = c.arg(1);
				if (pi === 0) return c.ret(E_INVALIDARG);
				const count = await c.callHle(CC, 'ImageList_GetImageCount', [s.himl]);
				c.mem.writeU32(pi, count >>> 0);
				c.ret(S_OK);
			},
		},
		{ name: 'SetImageCount', argc: 1, fn: (c) => c.ret(S_OK) },
		{
			name: 'SetBkColor',
			argc: 2,
			fn: (c, _self, s) => {
				const prev = s.bkColor;
				s.bkColor = c.arg(1);
				if (c.arg(2) !== 0) c.mem.writeU32(c.arg(2), prev);
				c.ret(S_OK);
			},
		},
		{
			name: 'GetBkColor',
			argc: 1,
			fn: (c, _self, s) => {
				if (c.arg(1) === 0) return c.ret(E_INVALIDARG);
				c.mem.writeU32(c.arg(1), s.bkColor);
				c.ret(S_OK);
			},
		},
		{ name: 'BeginDrag', argc: 3, fn: (c) => c.ret(S_OK) },
		{ name: 'EndDrag', argc: 0, fn: (c) => c.ret(S_OK) },
		{ name: 'DragEnter', argc: 3, fn: (c) => c.ret(S_OK) },
		{ name: 'DragLeave', argc: 1, fn: (c) => c.ret(S_OK) },
		{ name: 'DragMove', argc: 2, fn: (c) => c.ret(S_OK) },
		{ name: 'SetDragCursorImage', argc: 4, fn: (c) => c.ret(S_OK) },
		{ name: 'DragShowNolock', argc: 1, fn: (c) => c.ret(S_OK) },
		{ name: 'GetDragImage', argc: 4, fn: (c) => c.ret(E_FAIL) },
		{
			name: 'GetItemFlags',
			argc: 2,
			fn: (c) => {
				if (c.arg(2) !== 0) c.mem.writeU32(c.arg(2), 0);
				c.ret(S_OK);
			},
		},
		{
			name: 'GetOverlayImage',
			argc: 2,
			fn: (c) => {
				if (c.arg(2) !== 0) c.mem.writeU32(c.arg(2), 0);
				c.ret(S_OK);
			},
		},
	]
);

shellImageListCom.onFinalRelease = async (c, _self, s) => {
	if (s.himl !== 0) await c.callHle(CC, 'ImageList_Destroy', [s.himl]);
};

def(SH32, ['Ordinal#727', 'SHGetImageList'], 3, async (c) => {
	const [iImageList, , ppv] = [c.arg(0), c.arg(1), c.arg(2)];
	if (ppv === 0) return c.ret(E_INVALIDARG);
	c.mem.writeU32(ppv, 0);
	const dims = SHIL_SIZES[iImageList];
	if (!dims) return c.ret(E_INVALIDARG);
	const [cx, cy] = dims;
	const himl = await c.callHle(CC, 'ImageList_Create', [cx, cy, 0x0021, 4, 4]); // ILC_MASK | ILC_COLOR32
	if (himl === 0) return c.ret(E_OUTOFMEMORY);
	const obj = shellImageListCom.create(c, { himl, cx, cy, bkColor: 0xffff_ffff });
	if (obj === 0) {
		await c.callHle(CC, 'ImageList_Destroy', [himl]);
		return c.ret(E_OUTOFMEMORY);
	}
	c.mem.writeU32(ppv, obj);
	c.ret(S_OK);
});

// ---------------------------------------------------------------------------
// comctl32

// #163 CreatePage(hpage, hwndParent): the pre-IE5 shell32 entry that creates a
// property page as a plain child dialog. HPROPSHEETPAGE here is the page's
// PROPSHEETPAGE copy; Windows 95 and 98 pass the ANSI structure.
const WS_CHILD = 0x4000_0000;
const DS_3DLOOK = 0x4;
const DS_CONTROL = 0x400;
const KEEP_STYLE = 0x40 | 0x8 | 0x20; // DS_SETFONT, DS_FIXEDSYS, DS_LOCALEDIT
const win9x = (c: CoverageCall): boolean => /^win(9[58]|me)/i.test(c.host.compatProfile);

def(CC, 'Ordinal#163', 2, async (c) => {
	const psp = c.arg(0);
	const parent = c.arg(1);
	if (psp === 0) return c.ret(0);
	const hinst = c.mem.readU32(psp + 8);
	let template = c.mem.readU32(psp + 12);
	let tmp = 0;
	if (template >>> 16 !== 0 && win9x(c)) {
		tmp = c.allocStr(c.str(template, false), true);
		template = tmp;
	}
	const hrsrc = await c.callHle(K32, 'FindResourceW', [hinst, template, 5]); // RT_DIALOG
	free(c, tmp);
	if (hrsrc === 0) return c.ret(0);
	const res = await c.callHle(K32, 'LoadResource', [hinst, hrsrc]);
	const size = await c.callHle(K32, 'SizeofResource', [hinst, hrsrc]);
	if (res === 0 || size < 18) return c.ret(0);
	const copy = c.scratch(size);
	c.mem.copyBlock(copy, res, size);
	// DLGTEMPLATEEX starts with dlgVer 1 and signature 0xFFFF; its style is at +12
	const styleOff = c.mem.readU32(copy) === 0xffff_0001 ? 12 : 0;
	const style = c.mem.readU32(copy + styleOff);
	c.mem.writeU32(copy + styleOff, ((style & KEEP_STYLE) | WS_CHILD | DS_3DLOOK | DS_CONTROL) >>> 0);
	const fn = win9x(c) ? 'CreateDialogIndirectParamA' : 'CreateDialogIndirectParamW';
	const hwnd = await c.callHle(U32, fn, [hinst, copy, parent, c.mem.readU32(psp + 24), psp]);
	free(c, copy);
	c.ret(hwnd);
});

// #164 CreateProxyPage(hpage16, hinst16): a 32-bit page handle standing for a
// page of a 16-bit shell extension (PSP_IS16, lParam = the 16-bit handle). NT
// builds of comctl32 do not have 16-bit pages.
const PSP_IS16 = 0x400;
def(CC, 'Ordinal#164', 2, async (c) => {
	if (!win9x(c)) return c.fail(120, 0); // ERROR_CALL_NOT_IMPLEMENTED
	const src = mapSL(c.arg(0));
	const psp = c.scratch(40);
	c.mem.writeU32(psp, 40);
	c.mem.writeU32(psp + 4, ((src !== 0 && c.mem.isMapped(src, 8) ? c.mem.readU32(src + 4) : 0) | PSP_IS16) >>> 0);
	c.mem.writeU32(psp + 8, c.arg(1));
	c.mem.writeU32(psp + 28, c.arg(0));
	const h = await c.callHle(CC, 'CreatePropertySheetPageA', [psp]);
	free(c, psp);
	c.ret(h);
});

// 32-bit BGRA pixels of a bitmap, or null when it cannot be read
async function readPixels(c: CoverageCall, hbm: number, w: number, h: number): Promise<{ bits: number; bmi: number; hdc: number } | null> {
	const hdc = await c.callHle(U32, 'GetDC', [0]);
	const bmi = c.scratch(44);
	c.mem.writeU32(bmi, 40);
	c.mem.writeU32(bmi + 4, w);
	c.mem.writeU32(bmi + 8, -h >>> 0); // top-down
	c.mem.writeU16(bmi + 12, 1);
	c.mem.writeU16(bmi + 14, 32);
	const bits = c.scratch(w * h * 4);
	const n = await c.callHle(GDI, 'GetDIBits', [hdc, hbm, 0, h, bits, bmi, 0]);
	if (n === 0) {
		free(c, bmi, bits);
		await c.callHle(U32, 'ReleaseDC', [0, hdc]);
		return null;
	}
	return { bits, bmi, hdc };
}

// #414 MirrorIcon(HICON* phiconSmall, HICON* phiconLarge): replaces each icon
// with a horizontally mirrored copy, so it reads right on a mirrored (RTL) DC
def(CC, 'Ordinal#414', 2, async (c) => {
	let ok = 1;
	for (const pp of [c.arg(0), c.arg(1)]) {
		if (pp === 0 || c.mem.readU32(pp) === 0) continue;
		const hicon = c.mem.readU32(pp);
		const ii = c.scratch(20);
		if (!(await c.callHle(U32, 'GetIconInfo', [hicon, ii]))) {
			free(c, ii);
			ok = 0;
			continue;
		}
		const bm = c.scratch(24);
		const color = c.mem.readU32(ii + 16);
		const mask = c.mem.readU32(ii + 12);
		await c.callHle(GDI, 'GetObjectW', [color !== 0 ? color : mask, 24, bm]);
		const w = c.mem.readU32(bm + 4);
		const hgt = color !== 0 ? c.mem.readU32(bm + 8) : c.mem.readU32(bm + 8) >> 1;
		for (const hb of [color, mask]) {
			if (hb === 0 || w === 0 || hgt === 0) continue;
			const rows = hb === mask && color === 0 ? hgt * 2 : hgt;
			const px = await readPixels(c, hb, w, rows);
			if (!px) continue;
			for (let y = 0; y < rows; y++) {
				const row = px.bits + y * w * 4;
				for (let x = 0; x < w >> 1; x++) {
					const a = c.mem.readU32(row + x * 4);
					c.mem.writeU32(row + x * 4, c.mem.readU32(row + (w - 1 - x) * 4));
					c.mem.writeU32(row + (w - 1 - x) * 4, a);
				}
			}
			await c.callHle(GDI, 'SetDIBits', [px.hdc, hb, 0, rows, px.bits, px.bmi, 0]);
			await c.callHle(U32, 'ReleaseDC', [0, px.hdc]);
			free(c, px.bits, px.bmi);
		}
		const mirrored = await c.callHle(U32, 'CreateIconIndirect', [ii]);
		if (color !== 0) await c.callHle(GDI, 'DeleteObject', [color]);
		if (mask !== 0) await c.callHle(GDI, 'DeleteObject', [mask]);
		if (mirrored !== 0) {
			await c.callHle(U32, 'DestroyIcon', [hicon]);
			c.mem.writeU32(pp, mirrored);
		} else ok = 0;
		free(c, ii, bm);
	}
	c.ret(ok);
});

// Windows 7 comctl32 6.0 #392 (hbm, fFlags): a 32bpp DIB section copy of a
// bitmap whose alpha channel is premultiplied into the colour (calc.exe draws
// its button glyphs from these); pixels with alpha 0 become 0, or 0xFFFFFFFF
// when fFlags is set
def(CC, 'Ordinal#392', 2, async (c) => {
	const copy = await c.callHle(U32, 'CopyImage', [c.arg(0), 0, 0, 0, 0x2000]); // LR_CREATEDIBSECTION
	if (copy === 0) return c.ret(0);
	const bm = c.scratch(24);
	if ((await c.callHle(GDI, 'GetObjectW', [copy, 24, bm])) !== 0 && c.mem.readU16(bm + 18) === 32) {
		const w = c.mem.readU32(bm + 4);
		const h = c.mem.readU32(bm + 8);
		const px = await readPixels(c, copy, w, h);
		if (px) {
			const n = w * h;
			let hasAlpha = false;
			for (let i = 0; i < n && !hasAlpha; i++) if (c.mem.readU8(px.bits + i * 4 + 3) !== 0) hasAlpha = true;
			if (hasAlpha) {
				const zero = c.arg(1) !== 0 ? 0xffff_ffff : 0;
				for (let i = 0; i < n; i++) {
					const p = px.bits + i * 4;
					const a = c.mem.readU8(p + 3);
					if (a === 0) {
						c.mem.writeU32(p, zero);
						continue;
					}
					for (let k = 0; k < 3; k++) c.mem.writeU8(p + k, Math.trunc((c.mem.readU8(p + k) * a + 0x80) / 255));
				}
				await c.callHle(GDI, 'SetDIBits', [px.hdc, copy, 0, h, px.bits, px.bmi, 0]);
			}
			await c.callHle(U32, 'ReleaseDC', [0, px.hdc]);
			free(c, px.bits, px.bmi);
		}
	}
	free(c, bm);
	c.ret(copy);
});
