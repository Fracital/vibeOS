// setupapi class image lists and winspool printer queries.
//
// setupapi: the class icons come from the icon resources of setupapi.dll itself
// (a negative class Icon value names one) or of the class installer DLL, as
// SetupDiLoadClassIcon finds them, and the class image list is a comctl32 image
// list of the small icons with one entry per installed class plus the unknown one.
//
// winspool: no printer driver or printer is installed, so OpenPrinter hands out
// no printer handle and the printer and job queries fail on any handle. The
// print monitors are the two the spooler ships without a driver, and the driver
// list is empty.

import { CoverageCall, def, readGuid } from './apiCoverageCore';

const SA = 'setupapi.dll';
const WS = 'winspool.drv';
const ERROR_INVALID_HANDLE = 6;
const ERROR_NOT_ENOUGH_MEMORY = 8;
const ERROR_NOT_SUPPORTED = 50;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_INSUFFICIENT_BUFFER = 122;
const ERROR_INVALID_NAME = 123;
const ERROR_INVALID_LEVEL = 124;
const ERROR_INVALID_USER_BUFFER = 1784;
const ERROR_INVALID_ENVIRONMENT = 1805;
const SE = 0xe000_0000;
const ERROR_INVALID_MACHINENAME = SE | 0x220;
const ERROR_NO_CLASSINSTALL_PARAMS = SE | 0x215;
const ERROR_NO_SUCH_DEVINST = SE | 0x20b;

const free = (c: CoverageCall, ...ptrs: number[]): void => {
	for (const p of ptrs) if (p !== 0) c.mem.heapFree(p);
};

// ---------------------------------------------------------------------------
// class icons

// the class Icon values the class installation INFs write, for classes whose
// key does not carry one; a negative value is an icon id in setupapi.dll
const CLASS_ICON: Record<string, [number, string?]> = {
	'{4D36E965-E325-11CE-BFC1-08002BE10318}': [-51],
	'{4D36E967-E325-11CE-BFC1-08002BE10318}': [-53],
	'{4D36E968-E325-11CE-BFC1-08002BE10318}': [-1],
	'{4D36E969-E325-11CE-BFC1-08002BE10318}': [-9],
	'{4D36E96A-E325-11CE-BFC1-08002BE10318}': [-9],
	'{745A17A0-74D3-11D0-B6FE-00A0C90F57DA}': [-24],
	'{6BDD1FC6-810F-11D0-BEC7-08002BE2092F}': [0, 'sti_ci.dll'],
	'{4D36E96B-E325-11CE-BFC1-08002BE10318}': [-3],
	'{8ECC055D-047F-11D1-A537-0000F8753ED1}': [-19],
	'{4D36E96C-E325-11CE-BFC1-08002BE10318}': [3004, 'mmsys.cpl'],
	'{4D36E96D-E325-11CE-BFC1-08002BE10318}': [0, 'modemui.dll'],
	'{4D36E96F-E325-11CE-BFC1-08002BE10318}': [-2],
	'{4D36E978-E325-11CE-BFC1-08002BE10318}': [-23],
	'{4D36E979-E325-11CE-BFC1-08002BE10318}': [-4],
	'{50127DC3-0F36-415E-A6CC-4CB3BE910B65}': [-28],
	'{4D36E97B-E325-11CE-BFC1-08002BE10318}': [-10],
	'{50DD5230-BA8A-11D1-BF5D-0000F805F530}': [-25],
	'{4D36E97D-E325-11CE-BFC1-08002BE10318}': [-27],
	'{36FC9E60-C465-11CF-8056-444553540000}': [-20],
	'{71A27CDD-812A-11D0-BEC7-08002BE2092F}': [-53],
	'{72631E54-78A4-11D0-BCF7-00AA00B7B32A}': [2, 'batt.dll'],
};
// setupapi's ICON_DEFAULT, shown for a class without an icon of its own
const ICON_DEFAULT = 19;

// predefined mini-icon indexes (SetupDiDrawMiniIcon) by class
const MINI_ICON: Record<string, number> = {
	'{4D36E966-E325-11CE-BFC1-08002BE10318}': 0, // computer
	'{4D36E968-E325-11CE-BFC1-08002BE10318}': 2,
	'{4D36E96F-E325-11CE-BFC1-08002BE10318}': 5,
	'{4D36E96B-E325-11CE-BFC1-08002BE10318}': 6,
	'{4D36E969-E325-11CE-BFC1-08002BE10318}': 9,
	'{4D36E96A-E325-11CE-BFC1-08002BE10318}': 9,
	'{4D36E978-E325-11CE-BFC1-08002BE10318}': 10,
	'{4D36E972-E325-11CE-BFC1-08002BE10318}': 15,
	'{4D36E97D-E325-11CE-BFC1-08002BE10318}': 0,
	'{4D36E97C-E325-11CE-BFC1-08002BE10318}': 8, // sound
	'{4D36E979-E325-11CE-BFC1-08002BE10318}': 14,
	'{4D36E96E-E325-11CE-BFC1-08002BE10318}': 2,
	'{4D36E975-E325-11CE-BFC1-08002BE10318}': 3, // nettrans
	'{4D36E973-E325-11CE-BFC1-08002BE10318}': 16, // netclient
	'{4D36E974-E325-11CE-BFC1-08002BE10318}': 17, // netservice
	'{4D36E97E-E325-11CE-BFC1-08002BE10318}': 18,
	'{8ECC055D-047F-11D1-A537-0000F8753ED1}': 11,
	'{4D36E970-E325-11CE-BFC1-08002BE10318}': 9, // MTD
};
const UNKNOWN_MINI_ICON = 11;
// mini-icon indexes past the predefined bitmap go to classes whose small icon was loaded
const dynamicMini = new Map<string, number>();
const FIRST_DYNAMIC_MINI = 99;

const classKey = (guid: string): string => `HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\${guid}`;

// the class's Icon value and the DLL holding a positive one
function classIcon(c: CoverageCall, guid: string): { id: number; dll: string | null } | null {
	const reg = c.host.kernel.registry;
	const key = classKey(guid);
	const raw = reg.queryString(key, 'Icon', '');
	const known = CLASS_ICON[guid];
	let id: number;
	if (raw !== '') id = parseInt(raw, 10) || 0;
	else if (known) id = known[0];
	else return null;
	// 1 is reserved: the class asks for no icon
	if (id === 1) return null;
	if (id < 0) return { id: -id, dll: null };
	let dll = reg.queryString(key, 'Installer32', '') || reg.queryString(key, 'EnumPropPages32', '');
	if (!dll && known?.[1]) dll = known[1];
	if (!dll) return null;
	return { id, dll: dll.replace(/^"|"$/g, '').split(',')[0].trim() };
}

async function systemDir(c: CoverageCall): Promise<string> {
	const buf = c.scratch(520);
	const n = await c.callHle('kernel32.dll', 'GetSystemDirectoryW', [buf, 260]);
	const dir = n > 0 ? c.mem.readWString(buf, n) : 'C:\\WINDOWS\\system32';
	free(c, buf);
	return dir;
}

// ExtractIconExW on a module: setupapi.dll's own resources for a negative Icon
// value, or the installer DLL's for a positive one
async function extract(c: CoverageCall, file: string, index: number): Promise<{ large: number; small: number }> {
	const p = c.allocStr(file, true);
	const out = c.scratch(8);
	const n = await c.callHle('shell32.dll', 'ExtractIconExW', [p, index, out, out + 4, 1]);
	const large = n !== 0xffff_ffff && n > 0 ? c.mem.readU32(out) : 0;
	const small = n !== 0xffff_ffff && n > 0 ? c.mem.readU32(out + 4) : 0;
	free(c, p, out);
	return { large, small };
}

async function loadClassIcons(c: CoverageCall, guid: string): Promise<{ large: number; small: number; mini: number }> {
	const sys = await systemDir(c);
	const info = classIcon(c, guid);
	let icons = { large: 0, small: 0 };
	if (info) {
		const file = info.dll ? (/^[a-zA-Z]:|^\\/.test(info.dll) ? info.dll : `${sys}\\${info.dll}`) : `${sys}\\setupapi.dll`;
		// ExtractIconEx takes a negative index as a resource id
		icons = await extract(c, file, -info.id);
	}
	if (!icons.large && !icons.small) icons = await extract(c, `${sys}\\setupapi.dll`, -ICON_DEFAULT);
	let mini = MINI_ICON[guid];
	if (mini === undefined) {
		if (icons.small && info) {
			mini = dynamicMini.get(guid) ?? FIRST_DYNAMIC_MINI + dynamicMini.size;
			dynamicMini.set(guid, mini);
		} else mini = UNKNOWN_MINI_ICON;
	}
	return { ...icons, mini };
}

// SetupDiLoadClassIcon(ClassGuid, LargeIcon, MiniIconIndex)
def(SA, 'SetupDiLoadClassIcon', 3, async (c) => {
	const [pGuid, pLarge, pMini] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pGuid === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const r = await loadClassIcons(c, readGuid(c.mem, pGuid));
	if (pLarge !== 0) {
		if (!r.large) return c.fail(1813); // ERROR_RESOURCE_TYPE_NOT_FOUND: setupapi.dll has no icon to give
		c.mem.writeU32(pLarge, r.large);
	}
	if (pMini !== 0) c.mem.writeU32(pMini, r.mini);
	c.ok();
});

// SP_CLASSIMAGELIST_DATA { cbSize, ImageList, Reserved }: Reserved is the list's
// own record, the class GUIDs with their image index
interface ClassImageList {
	guids: Map<string, number>;
	unknown: number;
}
const imageLists = new Map<number, ClassImageList>();
let nextImageList = 0x005d_0004;

async function buildImageList(c: CoverageCall): Promise<void> {
	const [p, pMachine, reserved] = [c.arg(0), c.fn.endsWith('ExW') ? c.arg(1) : 0, c.fn.endsWith('ExW') ? c.arg(2) : 0];
	if (reserved !== 0) return c.fail(ERROR_INVALID_PARAMETER);
	if (p === 0 || c.mem.readU32(p) !== 12) return c.fail(ERROR_INVALID_USER_BUFFER);
	if (pMachine !== 0 && c.str(pMachine) !== '') return c.fail(ERROR_INVALID_MACHINENAME);
	const cx = await c.callHle('user32.dll', 'GetSystemMetrics', [49]); // SM_CXSMICON
	const cy = await c.callHle('user32.dll', 'GetSystemMetrics', [50]);
	const il = await c.callHle('comctl32.dll', 'ImageList_Create', [cx, cy, 0x0001 | 0x0020, 1, 1]); // ILC_MASK | ILC_COLOR32
	if (il === 0) return c.fail(ERROR_NOT_ENOUGH_MEMORY);
	await c.callHle('comctl32.dll', 'ImageList_SetBkColor', [il, await c.callHle('user32.dll', 'GetSysColor', [5])]);
	const count = c.scratch(4);
	await c.callHle(SA, 'SetupDiBuildClassInfoListExW', [0, 0, 0, count, 0, 0]);
	const n = c.mem.readU32(count);
	const buf = c.scratch(Math.max(16, n * 16));
	await c.callHle(SA, 'SetupDiBuildClassInfoListExW', [0, buf, n, count, 0, 0]);
	const rec: ClassImageList = { guids: new Map(), unknown: 0 };
	const add = async (hIcon: number): Promise<number> =>
		(hIcon !== 0 ? await c.callHle('comctl32.dll', 'ImageList_ReplaceIcon', [il, 0xffff_ffff, hIcon]) : 0xffff_ffff) | 0;
	for (let i = 0; i < n; i++) {
		const guid = readGuid(c.mem, buf + i * 16);
		const icons = await loadClassIcons(c, guid);
		const idx = await add(icons.small || icons.large);
		if (idx >= 0) rec.guids.set(guid, idx);
	}
	const sys = await systemDir(c);
	const dflt = await extract(c, `${sys}\\setupapi.dll`, -ICON_DEFAULT);
	rec.unknown = Math.max(0, await add(dflt.small || dflt.large));
	free(c, count, buf);
	const h = nextImageList;
	nextImageList += 4;
	imageLists.set(h, rec);
	c.mem.writeU32(p + 4, il);
	c.mem.writeU32(p + 8, h);
	c.ok();
}

def(SA, 'SetupDiGetClassImageList', 1, (c) => buildImageList(c));
def(SA, ['SetupDiGetClassImageListExW', 'SetupDiGetClassImageListExA'], 3, (c) => buildImageList(c));

def(SA, 'SetupDiGetClassImageIndex', 3, (c) => {
	const [p, pGuid, pIndex] = [c.arg(0), c.arg(1), c.arg(2)];
	if (p === 0 || c.mem.readU32(p) !== 12) return c.fail(ERROR_INVALID_USER_BUFFER);
	const rec = imageLists.get(c.mem.readU32(p + 8));
	if (!rec || pIndex === 0) return c.fail(ERROR_INVALID_USER_BUFFER);
	const idx = pGuid !== 0 ? rec.guids.get(readGuid(c.mem, pGuid)) : undefined;
	c.mem.writeU32(pIndex, (idx ?? rec.unknown) >>> 0);
	c.ok();
});

def(SA, 'SetupDiDestroyClassImageList', 1, async (c) => {
	const p = c.arg(0);
	if (p === 0 || c.mem.readU32(p) !== 12) return c.fail(ERROR_INVALID_USER_BUFFER);
	const h = c.mem.readU32(p + 8);
	if (!imageLists.has(h)) return c.fail(ERROR_INVALID_USER_BUFFER);
	const il = c.mem.readU32(p + 4);
	if (il !== 0) await c.callHle('comctl32.dll', 'ImageList_Destroy', [il]);
	imageLists.delete(h);
	c.mem.writeU32(p + 8, 0);
	c.ok();
});

// SetupDiGetWizardPage(DeviceInfoSet, DeviceInfoData, InstallWizardData,
// PageType, Flags): the select-device page is a property sheet page over
// setupapi's own dialog and procedure, which the HLE does not carry
const SPWPT_SELECTDEVICE = 1;
const DIF_INSTALLWIZARD = 0x18;
def(SA, 'SetupDiGetWizardPage', 5, async (c) => {
	const [set, , pWiz, pageType] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	const g = c.scratch(16);
	const valid = await c.callHle(SA, 'SetupDiGetDeviceInfoListClass', [set, g]);
	free(c, g);
	if (!valid) return c.fail(ERROR_INVALID_HANDLE);
	if (pageType !== SPWPT_SELECTDEVICE) return c.fail(ERROR_INVALID_PARAMETER);
	if (pWiz === 0 || c.mem.readU32(pWiz) !== 8 || c.mem.readU32(pWiz + 4) !== DIF_INSTALLWIZARD)
		return c.fail(ERROR_INVALID_USER_BUFFER);
	c.fail(ERROR_NOT_SUPPORTED);
});

// SetupDiMoveDuplicateDevice(DeviceInfoSet, DestinationDeviceInfoData): the
// DIF_MOVEDEVICE default handler needs SP_MOVEDEV_PARAMS on the destination,
// naming a source device registered in the set; no device here has an
// enumerator instance to move
const DIF_MOVEDEVICE = 0x0e;
def(SA, 'SetupDiMoveDuplicateDevice', 2, async (c) => {
	const [set, pDev] = [c.arg(0), c.arg(1)];
	if (pDev === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const params = c.scratch(36);
	const need = c.scratch(4);
	const ok = await c.callHle(SA, 'SetupDiGetClassInstallParamsW', [set, pDev, params, 36, need]);
	const fn = c.mem.readU32(params + 4);
	free(c, params, need);
	if (!ok) {
		const err = c.mem.getLastError?.() ?? ERROR_NO_CLASSINSTALL_PARAMS;
		return c.fail(err === ERROR_INVALID_HANDLE ? ERROR_INVALID_HANDLE : ERROR_NO_CLASSINSTALL_PARAMS);
	}
	if (fn !== DIF_MOVEDEVICE) return c.fail(ERROR_NO_CLASSINSTALL_PARAMS);
	c.fail(ERROR_NO_SUCH_DEVINST);
});

// ---------------------------------------------------------------------------
// winspool

// a name of the local machine (NULL, empty, or \\COMPUTERNAME)
async function localServer(c: CoverageCall, p: number, wide: boolean): Promise<boolean> {
	if (p === 0) return true;
	const name = c.str(p, wide);
	if (name === '') return true;
	const buf = c.scratch(64);
	const len = c.scratch(4);
	c.mem.writeU32(len, 32);
	await c.callHle('kernel32.dll', 'GetComputerNameW', [buf, len]);
	const me = c.mem.readWString(buf, 32);
	free(c, buf, len);
	return name.replace(/^\\\\/, '').toUpperCase() === me.toUpperCase();
}

const ENVIRONMENTS = ['windows nt x86', 'windows 4.0', 'all'];

// strings packed downward from the end of the caller's buffer, structures upward
function packEnum(
	c: CoverageCall,
	wide: boolean,
	structSize: number,
	rows: string[][],
	buf: number,
	cb: number,
	pNeeded: number,
	pReturned: number
): void {
	const cw = wide ? 2 : 1;
	const need = rows.reduce((s, r) => s + structSize + r.reduce((t, x) => t + (x.length + 1) * cw, 0), 0);
	if (pNeeded !== 0) c.mem.writeU32(pNeeded, need);
	if (pReturned !== 0) c.mem.writeU32(pReturned, 0);
	if (buf === 0 || cb < need) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	let end = buf + cb;
	rows.forEach((r, i) => {
		r.forEach((s, k) => {
			end -= (s.length + 1) * cw;
			c.putStr(end, s, s.length + 1, wide);
			c.mem.writeU32(buf + i * structSize + k * 4, end);
		});
	});
	if (pReturned !== 0) c.mem.writeU32(pReturned, rows.length);
	c.ok();
}

// EnumMonitors(pName, Level, pMonitors, cbBuf, pcbNeeded, pcReturned):
// MONITOR_INFO_1 { pName } or MONITOR_INFO_2 { pName, pEnvironment, pDLLName }
const MONITORS: string[][] = [
	['Local Port', 'Windows NT x86', 'localspl.dll'],
	['Standard TCP/IP Port', 'Windows NT x86', 'tcpmon.dll'],
];
def(WS, ['EnumMonitorsA', 'EnumMonitorsW'], 6, async (c) => {
	const [pName, level, buf, cb, pNeeded, pReturned] = [0, 1, 2, 3, 4, 5].map((i) => c.arg(i));
	if (!(await localServer(c, pName, c.wide))) return c.fail(ERROR_INVALID_NAME);
	if (level !== 1 && level !== 2) return c.fail(ERROR_INVALID_LEVEL);
	if (pNeeded === 0 || pReturned === 0) return c.fail(1780); // RPC_X_NULL_REF_POINTER
	const rows = MONITORS.map((m) => (level === 1 ? [m[0]] : m));
	packEnum(c, c.wide, level === 1 ? 4 : 12, rows, buf, cb, pNeeded, pReturned);
});

// EnumPrinterDrivers(pName, pEnvironment, Level, pDriverInfo, cbBuf, pcbNeeded,
// pcReturned): levels 1 to 6, and no driver is installed
def(WS, ['EnumPrinterDriversA', 'EnumPrinterDriversW'], 7, async (c) => {
	const [pName, pEnv, level, , , pNeeded, pReturned] = [0, 1, 2, 3, 4, 5, 6].map((i) => c.arg(i));
	if (!(await localServer(c, pName, c.wide))) return c.fail(ERROR_INVALID_NAME);
	if (pEnv !== 0 && !ENVIRONMENTS.includes(c.str(pEnv).toLowerCase())) return c.fail(ERROR_INVALID_ENVIRONMENT);
	if (level < 1 || level > 6) return c.fail(ERROR_INVALID_LEVEL);
	if (pNeeded === 0 || pReturned === 0) return c.fail(1780);
	c.mem.writeU32(pNeeded, 0);
	c.mem.writeU32(pReturned, 0);
	c.ok();
});

// no printer is installed, so no handle names a printer: the level is checked
// first, as the spooler's RPC stub does, then the handle
def(WS, ['GetPrinterA', 'GetPrinterW'], 5, (c) => {
	const [, level, , , pNeeded] = [0, 1, 2, 3, 4].map((i) => c.arg(i));
	if (pNeeded !== 0) c.mem.writeU32(pNeeded, 0);
	if (level > 9) return c.fail(ERROR_INVALID_LEVEL);
	c.fail(ERROR_INVALID_HANDLE);
});
def(WS, ['SetPrinterA', 'SetPrinterW'], 4, (c) => {
	if (c.arg(1) > 9) return c.fail(ERROR_INVALID_LEVEL);
	c.fail(ERROR_INVALID_HANDLE);
});
// GetJob(hPrinter, JobId, Level, pJob, cbBuf, pcbNeeded)
def(WS, ['GetJobW', 'GetJobA'], 6, (c) => {
	if (c.arg(5) !== 0) c.mem.writeU32(c.arg(5), 0);
	const level = c.arg(2);
	if (level < 1 || level > 3) return c.fail(ERROR_INVALID_LEVEL);
	c.fail(ERROR_INVALID_HANDLE);
});

