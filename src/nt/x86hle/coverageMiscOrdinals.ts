// Exports of urlmon, oleaut32, winmm, userenv, version, wininet, wsock32 and
// uxtheme that the catalog imports by ordinal or that no other handler takes:
// the VARIANT and SAFEARRAY wire marshalers, the winmm audio effect (GFX) store,
// profile directory copies, the Ex forms of the version API and the Windows 7
// urlmon private ordinals. Unnamed ordinals name the Windows version they were
// taken from.

import { CoverageCall, def, defCdecl, defForward } from './apiCoverageCore';

const K32 = 'kernel32.dll';
const OA = 'oleaut32.dll';
const E_FAIL = 0x8000_4005;
const E_INVALIDARG = 0x8007_0057;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_NOT_FOUND = 1168;
const MAX_PATH = 260;

const free = (c: CoverageCall, ...ptrs: number[]): void => {
	for (const p of ptrs) if (p !== 0) c.mem.heapFree(p);
};

// ---------------------------------------------------------------------------
// version.dll: the Ex forms take a flags word first (FILE_VER_GET_LOCALISED,
// FILE_VER_GET_NEUTRAL); the resource is the same one the plain calls read

def('version.dll', ['GetFileVersionInfoExW', 'GetFileVersionInfoExA'], 5, (c) =>
	c.callHle('version.dll', c.fn.endsWith('W') ? 'GetFileVersionInfoW' : 'GetFileVersionInfoA', [c.arg(1), c.arg(2), c.arg(3), c.arg(4)]).then((r) => c.ret(r))
);
def('version.dll', ['GetFileVersionInfoSizeExW', 'GetFileVersionInfoSizeExA'], 3, (c) =>
	c
		.callHle('version.dll', c.fn.endsWith('W') ? 'GetFileVersionInfoSizeW' : 'GetFileVersionInfoSizeA', [c.arg(1), c.arg(2)])
		.then((r) => c.ret(r))
);

// ---------------------------------------------------------------------------
// uxtheme #47 DrawThemeBackgroundEx(hTheme, hdc, iPartId, iStateId, pRect, pOptions):
// DTBGOPTS { dwSize, dwFlags, rcClip }; DTBG_CLIPRECT (1) clips to rcClip

def('uxtheme.dll', 'Ordinal#47', 6, async (c) => {
	const opts = c.arg(5);
	let clip = 0;
	if (opts !== 0) {
		if (c.mem.readU32(opts) < 8) return c.ret(E_INVALIDARG);
		if (c.mem.readU32(opts + 4) & 1 && c.mem.readU32(opts) >= 24) clip = opts + 8;
	}
	c.ret(await c.callHle('uxtheme.dll', 'DrawThemeBackground', [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4), clip]));
});

// ---------------------------------------------------------------------------
// advapi32 TraceMessage(LoggerHandle (64-bit), MessageFlags, MessageGuid,
// MessageNumber, ...): cdecl. No event trace session exists, so every logger
// handle is invalid, which is what TraceMessage reports for one.

defCdecl('advapi32.dll', 'TraceMessage', (c) => c.ret(6)); // ERROR_INVALID_HANDLE

// ---------------------------------------------------------------------------
// winmm

// Windows NT 4.0, 95 and 98 #2 is NT4PlaySound, the old export of PlaySoundA
defForward('winmm.dll', 'Ordinal#2', 'winmm.dll', 'PlaySoundA');

// Windows XP audio effects: GFX filters attached to audio device zones. The
// store starts empty (no GFX filter is installed on the virtual hardware) and
// keeps what gfxBatchChange adds for the life of the process.
interface Gfx {
	id: number;
	zone: string;
	factory: string;
	type: number;
	order: number;
}
const gfxs: Gfx[] = [];
let nextGfxId = 1;
const factoryInterfaces: string[] = [];

// DEVICEINTERFACELIST { LONG Count; PWSTR DeviceInterface[Count] } on the process heap
const makeDiList = (c: CoverageCall, names: readonly string[]): number => {
	const list = c.mem.heapAlloc(4 + Math.max(1, names.length) * 4, true);
	c.mem.writeU32(list, names.length);
	names.forEach((n, i) => c.mem.writeU32(list + 4 + i * 4, c.allocStr(n, true)));
	return list;
};

def('winmm.dll', 'gfxCreateGfxFactoriesList', 2, (c) => {
	const pp = c.arg(1);
	if (pp === 0) return c.ret(ERROR_INVALID_PARAMETER);
	c.mem.writeU32(pp, makeDiList(c, factoryInterfaces));
	c.ret(0);
});
def('winmm.dll', 'gfxCreateZoneFactoriesList', 1, (c) => {
	const pp = c.arg(0);
	if (pp === 0) return c.ret(ERROR_INVALID_PARAMETER);
	c.mem.writeU32(pp, makeDiList(c, []));
	c.ret(0);
});
def('winmm.dll', 'gfxDestroyDeviceInterfaceList', 1, (c) => {
	const list = c.arg(0);
	if (list === 0 || !c.mem.isMapped(list, 4)) return c.ret(ERROR_INVALID_PARAMETER);
	const n = c.mem.readU32(list) | 0;
	if (n < 0 || n > 0x1_0000) return c.ret(ERROR_INVALID_PARAMETER);
	for (let i = 0; i < n; i++) free(c, c.mem.readU32(list + 4 + i * 4));
	free(c, list);
	c.ret(0);
});
// GFXENUMCALLBACK(Context, Id, GfxFactoryDi, CLSID (16 bytes by value), Type, Order)
def('winmm.dll', 'gfxEnumerateGfxs', 3, async (c) => {
	const zone = c.arg(0);
	const cb = c.arg(1);
	if (zone === 0 || cb === 0) return c.ret(ERROR_INVALID_PARAMETER);
	const z = c.argStr(0, true).toLowerCase();
	let r = 0;
	for (const g of gfxs.filter((x) => x.zone === z)) {
		if (r !== 0) break;
		const di = c.allocStr(g.factory, true);
		r = await c.callGuest(cb, [c.arg(2), g.id, di, 0, 0, 0, 0, g.type, g.order]);
		free(c, di);
	}
	c.ret(r);
});
// gfxOpenGfx(dwGfxId, PHANDLE): the filter's device handle
def('winmm.dll', 'gfxOpenGfx', 2, (c) => {
	if (c.arg(1) === 0) return c.ret(ERROR_INVALID_PARAMETER);
	c.ret(gfxs.some((g) => g.id === c.arg(0)) ? 50 : ERROR_NOT_FOUND); // no kernel filter to open
});
// gfxBatchChange(remove[], cRemove, modify[], cModify, add[], cAdd):
// GFXREMOVEREQUEST { Id, Error }, GFXMODIFYREQUEST { Id, NewOrder, Error },
// GFXADDREQUEST { ZoneFactoryDi, GfxFactoryDi, Type, Order, NewId, Error }
def('winmm.dll', 'gfxBatchChange', 6, (c) => {
	const [rm, nRm, md, nMd, add, nAdd] = [0, 1, 2, 3, 4, 5].map((i) => c.arg(i));
	if ((nRm && rm === 0) || (nMd && md === 0) || (nAdd && add === 0)) return c.ret(ERROR_INVALID_PARAMETER);
	let err = 0;
	for (let i = 0; i < nRm && err === 0; i++) {
		const id = c.mem.readU32(rm + i * 8);
		const k = gfxs.findIndex((g) => g.id === id);
		err = k < 0 ? ERROR_NOT_FOUND : 0;
		if (k >= 0) gfxs.splice(k, 1);
		c.mem.writeU32(rm + i * 8 + 4, err);
	}
	for (let i = 0; i < nMd && err === 0; i++) {
		const p = md + i * 12;
		const g = gfxs.find((x) => x.id === c.mem.readU32(p));
		err = g ? 0 : ERROR_NOT_FOUND;
		if (g) g.order = c.mem.readU32(p + 4);
		c.mem.writeU32(p + 8, err);
	}
	for (let i = 0; i < nAdd && err === 0; i++) {
		const p = add + i * 24;
		const zone = c.str(c.mem.readU32(p), true).toLowerCase();
		const factory = c.str(c.mem.readU32(p + 4), true);
		err = zone && factory ? 0 : ERROR_INVALID_PARAMETER;
		if (err === 0) {
			const id = nextGfxId++;
			gfxs.push({ id, zone, factory, type: c.mem.readU32(p + 8), order: c.mem.readU32(p + 12) });
			c.mem.writeU32(p + 16, id);
		}
		c.mem.writeU32(p + 20, err);
	}
	c.ret(err);
});

// ---------------------------------------------------------------------------
// userenv: copying a profile directory tree (sysdm.cpl "User Profiles", Copy To).
// NT 4.0 #112 CopyProfileDirectoryW(src, dst, flags), XP #124
// CopyProfileDirectoryExW(src, dst, flags, ftDelRefTime, exclusionList) and the
// Windows 7 #209 with two trailing reserved arguments.

const CPD_IGNOREHIVE = 0x4;
const CPD_COPYIFDIFFERENT = 0x10;
const CPD_IGNORECOPYERRORS = 0x2;
const CPD_COPYHIVEONLY = 0x200;

async function copyTree(c: CoverageCall, src: string, dst: string, flags: number, exclude: Set<string>, rel: string): Promise<boolean> {
	const pd = c.allocStr(dst, true);
	await c.callHle(K32, 'CreateDirectoryW', [pd, 0]);
	free(c, pd);
	const fd = c.scratch(592);
	const spec = c.allocStr(`${src}\\*`, true);
	const h = await c.callHle(K32, 'FindFirstFileW', [spec, fd]);
	free(c, spec);
	let ok = true;
	if (h !== 0xffff_ffff) {
		do {
			const name = c.mem.readWString(fd + 44, MAX_PATH);
			if (name === '.' || name === '..') continue;
			const attrs = c.mem.readU32(fd);
			const sub = rel ? `${rel}\\${name}` : name;
			if (attrs & 0x10) {
				if (flags & CPD_COPYHIVEONLY || exclude.has(sub.toLowerCase())) continue;
				ok = (await copyTree(c, `${src}\\${name}`, `${dst}\\${name}`, flags, exclude, sub)) && ok;
				continue;
			}
			const hive = /^ntuser\.(dat|man)$/i.test(name) && !rel;
			if (hive && flags & CPD_IGNOREHIVE) continue;
			if (!hive && flags & CPD_COPYHIVEONLY) continue;
			const ps = c.allocStr(`${src}\\${name}`, true);
			const pt = c.allocStr(`${dst}\\${name}`, true);
			let copy = true;
			if (flags & CPD_COPYIFDIFFERENT) {
				// same size and last write time: leave the existing copy alone
				const fd2 = c.scratch(592);
				const h2 = await c.callHle(K32, 'FindFirstFileW', [pt, fd2]);
				if (h2 !== 0xffff_ffff) {
					await c.callHle(K32, 'FindClose', [h2]);
					let same = true;
					for (const off of [20, 24, 28, 32]) same = same && c.mem.readU32(fd + off) === c.mem.readU32(fd2 + off);
					copy = !same;
				}
				free(c, fd2);
			}
			if (copy && !(await c.callHle(K32, 'CopyFileW', [ps, pt, 0])) && !(flags & CPD_IGNORECOPYERRORS)) ok = false;
			free(c, ps, pt);
		} while ((await c.callHle(K32, 'FindNextFileW', [h, fd])) !== 0);
		await c.callHle(K32, 'FindClose', [h]);
	} else ok = false;
	free(c, fd);
	return ok;
}

const copyProfile = async (c: CoverageCall, exclusions: number): Promise<void> => {
	const src = c.argStr(0, true);
	const dst = c.argStr(1, true);
	if (!src || !dst) return c.fail(ERROR_INVALID_PARAMETER);
	const exclude = new Set(
		(exclusions !== 0 ? c.str(exclusions, true) : '')
			.split(';')
			.map((s) => s.trim().replace(/^\\+|\\+$/g, '').toLowerCase())
			.filter(Boolean)
	);
	const ok = await copyTree(c, src.replace(/\\$/, ''), dst.replace(/\\$/, ''), c.arg(2), exclude, '');
	if (!ok) return c.fail(3); // ERROR_PATH_NOT_FOUND
	c.ret(1);
};
def('userenv.dll', 'Ordinal#112', 3, (c) => copyProfile(c, 0));
def('userenv.dll', 'Ordinal#124', 5, (c) => copyProfile(c, c.arg(4)));
def('userenv.dll', 'Ordinal#209', 7, (c) => copyProfile(c, c.arg(4)));

// ---------------------------------------------------------------------------
// wininet

// #102 GetDiskInfoA(pszPath, *pdwClusterSize, *pdlAvail, *pdlTotal)
def('wininet.dll', 'Ordinal#102', 4, async (c) => {
	const path = c.arg(0);
	if (path === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const [pCluster, pAvail, pTotal] = [c.arg(1), c.arg(2), c.arg(3)];
	let root = c.argStr(0, false);
	if (!root.endsWith('\\')) root += '\\';
	const pRoot = c.allocStr(root, false);
	const q = c.scratch(24);
	let ok = await c.callHle(K32, 'GetDiskFreeSpaceExA', [pRoot, q, q + 8, q + 16]);
	if (ok) {
		if (pAvail !== 0) c.mem.writeU64(pAvail, c.mem.readU64(q));
		if (pTotal !== 0) c.mem.writeU64(pTotal, c.mem.readU64(q + 8));
		if (pCluster !== 0) {
			const drive = c.allocStr(root.slice(0, 3), false);
			const g = c.scratch(16);
			ok = await c.callHle(K32, 'GetDiskFreeSpaceA', [drive, g, g + 4, g + 8, g + 12]);
			if (ok) c.mem.writeU32(pCluster, (c.mem.readU32(g) * c.mem.readU32(g + 4)) >>> 0);
			free(c, drive, g);
		}
	}
	free(c, pRoot, q);
	c.ret(ok ? 1 : 0);
});

// #117 IsDomainLegalCookieDomainW(pchDomain, pchFullDomain): whether a cookie
// set for pchDomain may come from a document on pchFullDomain
const RESTRICTED_SECOND_LEVEL = new Set(['com', 'edu', 'net', 'org', 'gov', 'mil', 'int']);
export function isDomainLegalCookieDomain(domain: string, full: string): boolean {
	const d = domain.toLowerCase();
	const f = full.toLowerCase();
	if (!/[a-z]/.test(d)) return d === f; // an IP address must match whole
	const labels = d.split('.');
	const dots = labels.length - 1;
	const top = labels[labels.length - 1] ?? '';
	const second = labels[labels.length - 2] ?? '';
	let need = 1;
	if (top.length <= 2 && top !== 'tv' && (second.length <= 2 || RESTRICTED_SECOND_LEVEL.has(second))) need = 2;
	if (dots < need || d.replace(/\./g, '') === '') return false;
	return f === d || f.endsWith(`.${d}`);
}
def('wininet.dll', ['Ordinal#117', 'IsDomainLegalCookieDomainW', 'IsDomainLegalCookieDomainA'], 2, (c) => {
	if (c.arg(0) === 0 || c.arg(1) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const wide = c.fn !== 'IsDomainLegalCookieDomainA';
	c.ret(isDomainLegalCookieDomain(c.argStr(0, wide), c.argStr(1, wide)) ? 1 : 0);
});

// ---------------------------------------------------------------------------
// wsock32 #1140 TransmitFile and #1117 SetServiceA (forwarded to mswsock)

// TransmitFile(s, hFile, nNumberOfBytesToWrite, nNumberOfBytesPerSend,
//              lpOverlapped, lpTransmitBuffers, dwFlags)
const transmitFile = async (c: CoverageCall): Promise<void> => {
	const [s, hFile, total, perSend, ov, bufs] = [0, 1, 2, 3, 4, 5].map((i) => c.arg(i));
	const chunk = perSend !== 0 ? Math.min(perSend, 0x1_0000) : 0x1_0000;
	let sent = 0;
	const send = async (p: number, n: number): Promise<boolean> => {
		let off = 0;
		while (off < n) {
			const r = await c.callHle('ws2_32.dll', 'send', [s, p + off, n - off, 0]);
			if (r === 0xffff_ffff || r === 0) return false;
			off += r;
			sent += r;
		}
		return true;
	};
	let ok = true;
	if (bufs !== 0 && c.mem.readU32(bufs + 4) !== 0) ok = await send(c.mem.readU32(bufs), c.mem.readU32(bufs + 4));
	if (ok && hFile !== 0) {
		if (ov !== 0) {
			const hi = c.scratch(4);
			c.mem.writeU32(hi, c.mem.readU32(ov + 12));
			await c.callHle(K32, 'SetFilePointer', [hFile, c.mem.readU32(ov + 8), hi, 0]);
			free(c, hi);
		}
		const buf = c.scratch(chunk);
		const pRead = c.scratch(4);
		let left = total === 0 ? Infinity : total;
		while (ok && left > 0) {
			const want = Math.min(chunk, left);
			if (!(await c.callHle(K32, 'ReadFile', [hFile, buf, want, pRead, 0]))) break;
			const got = c.mem.readU32(pRead);
			if (got === 0) break;
			ok = await send(buf, got);
			left -= got;
		}
		free(c, buf, pRead);
	}
	if (ok && bufs !== 0 && c.mem.readU32(bufs + 12) !== 0) ok = await send(c.mem.readU32(bufs + 8), c.mem.readU32(bufs + 12));
	if (ov !== 0) {
		c.mem.writeU32(ov, ok ? 0 : 0xc000_0001);
		c.mem.writeU32(ov + 4, sent);
		const ev = c.mem.readU32(ov + 16) & ~1;
		if (ev !== 0) await c.callHle(K32, 'SetEvent', [ev]);
	}
	if (!ok) {
		const e = await c.callHle('ws2_32.dll', 'WSAGetLastError', []);
		return c.fail(e || 10054);
	}
	c.ret(1);
};
def('wsock32.dll', 'Ordinal#1140', 7, transmitFile);
def('mswsock.dll', 'TransmitFile', 7, transmitFile);

// SetServiceA(dwNameSpace, dwOperation, dwFlags, lpServiceInfo, lpServiceAsyncInfo,
// lpdwStatusFlags): registrations are kept for this process; no SAP or NDS name
// space provider runs to publish them further
const SERVICE_REGISTER = 1;
const SERVICE_DEREGISTER = 2;
const SERVICE_FLUSH = 3;
const SERVICE_ADD_TYPE = 4;
const SERVICE_DELETE_TYPE = 5;
const services = new Set<string>();
const serviceTypes = new Set<string>();
const setServiceA = (c: CoverageCall): void => {
	const op = c.arg(1);
	const info = c.arg(3);
	const pStatus = c.arg(5);
	if (pStatus !== 0) c.mem.writeU32(pStatus, 0);
	if (op === SERVICE_FLUSH) return c.ret(0);
	if (info === 0) return c.fail(10022, 0xffff_ffff); // WSAEINVAL
	// SERVICE_INFOA: lpServiceType (GUID*) @0, lpServiceName @4
	const type = c.mem.readU32(info);
	const key = type !== 0 ? Array.from({ length: 16 }, (_, i) => c.mem.readU8(type + i)).join(',') : '';
	const name = `${key}|${c.str(c.mem.readU32(info + 4), false).toLowerCase()}`;
	switch (op) {
		case SERVICE_ADD_TYPE:
			serviceTypes.add(key);
			return c.ret(0);
		case SERVICE_DELETE_TYPE:
			serviceTypes.delete(key);
			return c.ret(0);
		case SERVICE_REGISTER:
			services.add(name);
			return c.ret(0);
		case SERVICE_DEREGISTER:
			if (!services.delete(name)) return c.fail(10108, 0xffff_ffff); // WSASERVICE_NOT_FOUND
			return c.ret(0);
		default:
			return c.fail(10022, 0xffff_ffff);
	}
};
def('wsock32.dll', 'Ordinal#1117', 6, setServiceA);
def('mswsock.dll', 'SetServiceA', 6, setServiceA);

// ---------------------------------------------------------------------------
// urlmon private ordinals of the IE 8 build on Windows 7 (inetcpl.cpl,
// iexplore.exe, explorerframe.dll)

// #101: the process-wide value a companion ordinal sets; nothing set it yet
def('urlmon.dll', 'Ordinal#101', 0, (c) => c.ret(0));
// #104 (rclsid, pUnkOuter, dwClsContext, dwAddonFlags, riid, ppv): CoCreateInstance
// behind the add-on manager's allow list; no add-on is disabled here
def('urlmon.dll', 'Ordinal#104', 6, async (c) => {
	const ppv = c.arg(5);
	if (ppv !== 0) c.mem.writeU32(ppv, 0);
	c.ret(await c.callHle('ole32.dll', 'CoCreateInstance', [c.arg(0), c.arg(1), c.arg(2), c.arg(4), ppv]));
});
// #108: TRUE on a server product (Enhanced Security Configuration); this is a
// workstation
def('urlmon.dll', 'Ordinal#108', 0, async (c) => {
	const osvi = c.scratch(156);
	c.mem.writeU32(osvi, 156);
	const ok = await c.callHle(K32, 'GetVersionExA', [osvi]);
	const product = ok ? c.mem.readU8(osvi + 154) : 1;
	free(c, osvi);
	c.ret(product !== 1 ? 1 : 0);
});
// #111 (a, b): TRUE unless the process runs in IE protected mode, which needs a
// low integrity token that nothing here hands out
def('urlmon.dll', 'Ordinal#111', 2, (c) => c.ret(1));
// #410, #414 and #423 walk the list of registered feature change listeners,
// which stays empty without a running IE frame
def('urlmon.dll', ['Ordinal#410', 'Ordinal#414'], 2, (c) => c.ret(0));
def('urlmon.dll', 'Ordinal#423', 4, (c) => c.ret(0));
// #443 (dwKind, *ppOut): E_INVALIDARG without an out pointer, E_FAIL until the
// IE session object it hands out exists
def('urlmon.dll', 'Ordinal#443', 2, (c) => {
	const out = c.arg(1);
	if (out === 0) return c.ret(E_INVALIDARG);
	c.mem.writeU32(out, 0);
	c.ret(E_FAIL);
});

// ---------------------------------------------------------------------------
// oleaut32 VARIANT_User* (287-290) and LPSAFEARRAY_User* (291-294): the NDR
// wire form MIDL proxies use for VARIANT and SAFEARRAY arguments

const VT_BSTR = 8;
const VT_DISPATCH = 9;
const VT_UNKNOWN = 13;
const VT_VARIANT = 12;
const VT_DECIMAL = 14;
const VT_RECORD = 36;
const VT_ARRAY = 0x2000;
const VT_BYREF = 0x4000;
const VT_TYPEMASK = 0x0fff;

const SF_I1 = 16;
const SF_I2 = 2;
const SF_I4 = 3;
const SF_I8 = 20;
const SF_BSTR = 8;
const SF_UNKNOWN = 13;
const SF_DISPATCH = 9;
const SF_VARIANT = 12;
const SF_HAVEIID = VT_UNKNOWN | 0x8000;
const FADF_HAVEIID = 0x40;
const FADF_HAVEVARTYPE = 0x80;
const FADF_BSTR = 0x100;
const FADF_UNKNOWN = 0x200;
const FADF_DISPATCH = 0x400;
const FADF_VARIANT = 0x800;

export function variantTypeSize(vt: number): number {
	switch (vt & ~VT_BYREF) {
		case 16:
		case 17:
			return 1; // I1, UI1
		case 2:
		case 18:
		case 11:
			return 2; // I2, UI2, BOOL
		case 3:
		case 19:
		case 4:
		case 22:
		case 23:
		case 10:
		case 25:
			return 4; // I4, UI4, R4, INT, UINT, ERROR, HRESULT
		case 20:
		case 21:
		case 5:
		case 6:
		case 7:
			return 8; // I8, UI8, R8, CY, DATE
		case VT_DECIMAL:
			return 16;
		case VT_BSTR:
		case VT_UNKNOWN:
		case VT_DISPATCH:
		case VT_VARIANT:
			return 4;
		case VT_RECORD:
			return 8;
		default:
			return (vt & VT_ARRAY) !== 0 ? 4 : 0;
	}
}

const typeAlign = (vt: number): number => {
	if (vt & VT_BYREF) return 3;
	const s = variantTypeSize(vt);
	if (s === 0) return 0;
	return s <= 4 ? s - 1 : 7;
};

// one pass sizes (w === null) or writes the wire form
class Wire {
	pos: number;
	constructor(
		readonly c: CoverageCall,
		start: number,
		readonly write: boolean
	) {
		this.pos = start >>> 0;
	}
	align(a: number): void {
		this.pos = ((this.pos + a) & ~a) >>> 0;
	}
	u32(v: number): void {
		if (this.write) this.c.mem.writeU32(this.pos, v >>> 0);
		this.pos += 4;
	}
	u16(v: number): void {
		if (this.write) this.c.mem.writeU16(this.pos, v & 0xffff);
		this.pos += 2;
	}
	bytes(src: number, n: number): void {
		if (this.write && n > 0 && src !== 0) this.c.mem.copyBlock(this.pos, src, n);
		this.pos += n;
	}
}

async function bstrWire(w: Wire, bstr: number): Promise<void> {
	const c = w.c;
	w.align(3);
	const byteLen = bstr !== 0 ? c.mem.readU32(bstr - 4) : 0;
	const len = (byteLen + 1) >>> 1;
	w.u32(len);
	w.u32(bstr !== 0 ? byteLen : 0xffff_ffff);
	w.u32(len);
	w.bytes(bstr, len * 2);
}

function safeArrayVartype(c: CoverageCall, psa: number): number {
	const f = c.mem.readU16(psa + 2);
	if (f & FADF_HAVEVARTYPE) return c.mem.readU32(psa - 4);
	if (f & FADF_BSTR) return VT_BSTR;
	if (f & FADF_UNKNOWN) return VT_UNKNOWN;
	if (f & FADF_DISPATCH) return VT_DISPATCH;
	if (f & FADF_VARIANT) return VT_VARIANT;
	if (f & 0x20) return VT_RECORD;
	const cb = c.mem.readU32(psa + 4);
	return cb === 1 ? 17 : cb === 2 ? 2 : cb === 8 ? 5 : 3;
}

function unionType(c: CoverageCall, psa: number, vt: number): number {
	switch (variantTypeSize(vt)) {
		case 1:
			return SF_I1;
		case 2:
			return SF_I2;
		case 8:
			return vt === VT_RECORD ? VT_RECORD : SF_I8;
		default:
			break;
	}
	if (vt === VT_BSTR) return SF_BSTR;
	if (vt === VT_VARIANT) return SF_VARIANT;
	if (vt === VT_UNKNOWN || vt === VT_DISPATCH) return c.mem.readU16(psa + 2) & FADF_HAVEIID ? SF_HAVEIID : vt === VT_UNKNOWN ? SF_UNKNOWN : SF_DISPATCH;
	return SF_I4;
}

async function safeArrayWire(w: Wire, ppsa: number): Promise<void> {
	const c = w.c;
	w.align(3);
	const psa = ppsa !== 0 ? c.mem.readU32(ppsa) : 0;
	w.u32(psa !== 0 ? 1 : 0);
	if (psa === 0) return;
	const dims = c.mem.readU16(psa);
	const cb = c.mem.readU32(psa + 4);
	const data = c.mem.readU32(psa + 12);
	let cells = 1;
	for (let i = 0; i < dims; i++) cells *= c.mem.readU32(psa + 16 + i * 8);
	const vt = safeArrayVartype(c, psa);
	const sf = unionType(c, psa, vt);
	w.u32(dims);
	w.u16(dims);
	w.u16(c.mem.readU16(psa + 2));
	w.u32(sf === SF_BSTR || sf === SF_UNKNOWN || sf === SF_DISPATCH || sf === SF_HAVEIID ? 4 : sf === SF_VARIANT ? 16 : cb);
	w.u32(sf);
	w.u32(cells);
	w.u32(data !== 0 ? 1 : 0);
	if (sf === SF_HAVEIID) w.bytes(psa - 16, 16);
	for (let i = dims - 1; i >= 0; i--) w.bytes(psa + 16 + i * 8, 8);
	w.u32(cells);
	if (data === 0) return;
	if (sf === SF_BSTR) {
		for (let i = 0; i < cells; i++) await bstrWire(w, c.mem.readU32(data + i * 4));
	} else if (sf === SF_VARIANT) {
		for (let i = 0; i < cells; i++) await variantWire(w, data + i * 16);
	} else if (sf === SF_UNKNOWN || sf === SF_DISPATCH || sf === SF_HAVEIID) {
		for (let i = 0; i < cells; i++) await interfaceWire(w, c.mem.readU32(data + i * 4));
	} else {
		if (sf === SF_I8) w.align(7);
		w.bytes(data, cells * cb);
	}
}

// an interface pointer travels as a non-NULL marker followed by the pointer: a
// MIDL proxy in this process unmarshals it in the same apartment
async function interfaceWire(w: Wire, punk: number): Promise<void> {
	w.align(3);
	w.u32(punk !== 0 ? 0x7275_7375 : 0);
	if (punk === 0) return;
	w.u32(punk);
	if (w.write) {
		const vtbl = w.c.mem.readU32(punk);
		await w.c.callGuest(w.c.mem.readU32(vtbl + 4), [punk]);
	}
}

async function variantWire(w: Wire, pvar: number): Promise<void> {
	const c = w.c;
	w.align(7);
	const start = w.pos;
	const vt = c.mem.readU16(pvar);
	w.u32(0); // clSize, fixed up below
	w.u32(0);
	w.u16(vt);
	w.u16(c.mem.readU16(pvar + 2));
	w.u16(c.mem.readU16(pvar + 4));
	w.u16(c.mem.readU16(pvar + 6));
	w.u32(vt & VT_ARRAY ? vt & ~VT_TYPEMASK : vt);
	const size = variantTypeSize(vt);
	w.align(typeAlign(vt));
	const ref = c.mem.readU32(pvar + 8);
	if (vt & VT_BYREF) {
		w.u32(Math.max(size, 4));
		if ((vt & VT_TYPEMASK) !== VT_VARIANT) w.bytes(ref, size);
		else w.u32(0x7265_7355);
	} else {
		w.bytes((vt & VT_TYPEMASK) === VT_DECIMAL ? pvar : pvar + 8, size);
	}
	if (vt & VT_ARRAY) {
		if (vt & VT_BYREF) await safeArrayWire(w, ref);
		else await safeArrayWire(w, pvar + 8);
	} else {
		switch (vt) {
			case VT_BSTR:
				await bstrWire(w, ref);
				break;
			case VT_BSTR | VT_BYREF:
				await bstrWire(w, ref !== 0 ? c.mem.readU32(ref) : 0);
				break;
			case VT_VARIANT | VT_BYREF:
				await variantWire(w, ref);
				break;
			case VT_UNKNOWN:
			case VT_DISPATCH:
				await interfaceWire(w, ref);
				break;
			case VT_UNKNOWN | VT_BYREF:
			case VT_DISPATCH | VT_BYREF:
				await interfaceWire(w, ref !== 0 ? c.mem.readU32(ref) : 0);
				break;
			default:
				break;
		}
	}
	if (w.write) c.mem.writeU32(start, ((w.pos - start + 7) >>> 3) >>> 0);
}

// ULONG VARIANT_UserSize(ULONG *pFlags, ULONG Start, VARIANT *pvar)
def(OA, ['Ordinal#287', 'VARIANT_UserSize'], 3, async (c) => {
	const w = new Wire(c, c.arg(1), false);
	await variantWire(w, c.arg(2));
	c.ret(w.pos);
});
// unsigned char *VARIANT_UserMarshal(ULONG *pFlags, unsigned char *Buffer, VARIANT *pvar)
def(OA, ['Ordinal#288', 'VARIANT_UserMarshal'], 3, async (c) => {
	const w = new Wire(c, c.arg(1), true);
	await variantWire(w, c.arg(2));
	c.ret(w.pos);
});

class Reader {
	pos: number;
	constructor(
		readonly c: CoverageCall,
		start: number
	) {
		this.pos = start >>> 0;
	}
	align(a: number): void {
		this.pos = ((this.pos + a) & ~a) >>> 0;
	}
	u32(): number {
		const v = this.c.mem.readU32(this.pos);
		this.pos += 4;
		return v;
	}
	u16(): number {
		const v = this.c.mem.readU16(this.pos);
		this.pos += 2;
		return v;
	}
}

async function readBstr(r: Reader): Promise<number> {
	const c = r.c;
	r.align(3);
	const len = r.u32();
	const byteLen = r.u32();
	r.u32();
	const data = r.pos;
	r.pos += len * 2;
	if (byteLen === 0xffff_ffff) return 0;
	return c.callHle(OA, 'SysAllocStringByteLen', [data, byteLen]);
}

async function readInterface(r: Reader): Promise<number> {
	r.align(3);
	if (r.u32() === 0) return 0;
	return r.u32(); // the reference the marshaling side took is handed over
}

async function readSafeArray(r: Reader, ppsa: number): Promise<void> {
	const c = r.c;
	r.align(3);
	if (r.u32() === 0) {
		const old = c.mem.readU32(ppsa);
		if (old !== 0) await c.callHle(OA, 'SafeArrayDestroy', [old]);
		c.mem.writeU32(ppsa, 0);
		return;
	}
	const dims = r.u32();
	r.u16();
	const features = r.u16();
	const cb = r.u32();
	const sf = r.u32();
	r.u32();
	const hasData = r.u32();
	if (sf === SF_HAVEIID) r.pos += 16;
	const bounds = c.scratch(Math.max(8, dims * 8));
	for (let i = dims - 1; i >= 0; i--) {
		c.mem.writeU32(bounds + i * 8, r.u32());
		c.mem.writeU32(bounds + i * 8 + 4, r.u32());
	}
	const cells = r.u32();
	let vt = 3;
	if (sf === SF_BSTR) vt = VT_BSTR;
	else if (sf === SF_VARIANT) vt = VT_VARIANT;
	else if (sf === SF_UNKNOWN || sf === SF_HAVEIID) vt = features & FADF_DISPATCH ? VT_DISPATCH : VT_UNKNOWN;
	else if (sf === SF_DISPATCH) vt = VT_DISPATCH;
	else if (sf === SF_I1) vt = 17;
	else if (sf === SF_I2) vt = 2;
	else if (sf === SF_I8) vt = 5;
	const psa = await c.callHle(OA, 'SafeArrayCreate', [vt, dims, bounds]);
	free(c, bounds);
	c.mem.writeU32(ppsa, psa);
	if (psa === 0 || !hasData) return;
	const data = c.mem.readU32(psa + 12);
	if (sf === SF_BSTR) {
		for (let i = 0; i < cells; i++) c.mem.writeU32(data + i * 4, await readBstr(r));
	} else if (sf === SF_VARIANT) {
		for (let i = 0; i < cells; i++) await readVariant(r, data + i * 16);
	} else if (sf === SF_UNKNOWN || sf === SF_DISPATCH || sf === SF_HAVEIID) {
		for (let i = 0; i < cells; i++) c.mem.writeU32(data + i * 4, await readInterface(r));
	} else {
		if (sf === SF_I8) r.align(7);
		const n = Math.min(cb, c.mem.readU32(psa + 4)) * cells;
		c.mem.copyBlock(data, r.pos, n);
		r.pos += cb * cells;
	}
}

async function readVariant(r: Reader, pvar: number): Promise<void> {
	const c = r.c;
	r.align(7);
	const start = r.pos;
	const clSize = r.u32();
	r.u32();
	const vt = r.u16();
	const res = [r.u16(), r.u16(), r.u16()];
	r.u32();
	const old = c.mem.readU16(pvar);
	if (!(old & VT_BYREF)) await c.callHle(OA, 'VariantClear', [pvar]);
	c.mem.writeU16(pvar, vt);
	res.forEach((v, i) => c.mem.writeU16(pvar + 2 + i * 2, v));
	const size = variantTypeSize(vt);
	r.align(typeAlign(vt));
	if (vt & VT_BYREF) {
		r.u32();
		const ref = await c.callHle('ole32.dll', 'CoTaskMemAlloc', [Math.max(size, (vt & VT_TYPEMASK) === VT_VARIANT ? 16 : 4)]);
		c.mem.writeU32(pvar + 8, ref);
		if ((vt & VT_TYPEMASK) !== VT_VARIANT) {
			c.mem.copyBlock(ref, r.pos, size);
			r.pos += size;
		} else {
			r.u32();
			for (let i = 0; i < 16; i += 4) c.mem.writeU32(ref + i, 0);
		}
	} else {
		if ((vt & VT_TYPEMASK) === VT_DECIMAL) {
			c.mem.copyBlock(pvar + 2, r.pos + 2, 14);
			c.mem.writeU16(pvar, vt);
		} else c.mem.copyBlock(pvar + 8, r.pos, size);
		r.pos += size;
	}
	const ref = c.mem.readU32(pvar + 8);
	if (vt & VT_ARRAY) await readSafeArray(r, vt & VT_BYREF ? ref : pvar + 8);
	else {
		switch (vt) {
			case VT_BSTR:
				c.mem.writeU32(pvar + 8, await readBstr(r));
				break;
			case VT_BSTR | VT_BYREF:
				c.mem.writeU32(ref, await readBstr(r));
				break;
			case VT_VARIANT | VT_BYREF:
				await readVariant(r, ref);
				break;
			case VT_UNKNOWN:
			case VT_DISPATCH:
				c.mem.writeU32(pvar + 8, await readInterface(r));
				break;
			case VT_UNKNOWN | VT_BYREF:
			case VT_DISPATCH | VT_BYREF:
				c.mem.writeU32(ref, await readInterface(r));
				break;
			default:
				break;
		}
	}
	// clSize is in 8-byte units from the header; trust it for the end position
	if (clSize !== 0 && start + clSize * 8 > r.pos) r.pos = start + clSize * 8;
}

// unsigned char *VARIANT_UserUnmarshal(ULONG *pFlags, unsigned char *Buffer, VARIANT *pvar)
def(OA, ['Ordinal#289', 'VARIANT_UserUnmarshal'], 3, async (c) => {
	const r = new Reader(c, c.arg(1));
	await readVariant(r, c.arg(2));
	c.ret(r.pos);
});

// void VARIANT_UserFree(ULONG *pFlags, VARIANT *pvar)
def(OA, ['Ordinal#290', 'VARIANT_UserFree'], 2, async (c) => {
	const pvar = c.arg(1);
	const vt = c.mem.readU16(pvar);
	const ref = vt & VT_BYREF ? c.mem.readU32(pvar + 8) : 0;
	await c.callHle(OA, 'VariantClear', [pvar]);
	if (ref === 0) return c.ret(0);
	if (vt & VT_ARRAY) {
		const psa = c.mem.readU32(ref);
		if (psa !== 0) await c.callHle(OA, 'SafeArrayDestroy', [psa]);
	} else if (vt === (VT_BSTR | VT_BYREF)) {
		await c.callHle(OA, 'SysFreeString', [c.mem.readU32(ref)]);
	} else if (vt === (VT_VARIANT | VT_BYREF)) {
		await c.callHle(OA, 'VariantClear', [ref]);
	} else if (vt === (VT_UNKNOWN | VT_BYREF) || vt === (VT_DISPATCH | VT_BYREF)) {
		const punk = c.mem.readU32(ref);
		if (punk !== 0) await c.callGuest(c.mem.readU32(c.mem.readU32(punk) + 8), [punk]);
	}
	await c.callHle('ole32.dll', 'CoTaskMemFree', [ref]);
	c.ret(0);
});

// ULONG LPSAFEARRAY_UserSize(ULONG *pFlags, ULONG StartingSize, LPSAFEARRAY *ppsa)
def(OA, ['Ordinal#291', 'LPSAFEARRAY_UserSize'], 3, async (c) => {
	const w = new Wire(c, c.arg(1), false);
	await safeArrayWire(w, c.arg(2));
	c.ret(w.pos);
});
def(OA, ['Ordinal#292', 'LPSAFEARRAY_UserMarshal'], 3, async (c) => {
	const w = new Wire(c, c.arg(1), true);
	await safeArrayWire(w, c.arg(2));
	c.ret(w.pos);
});
def(OA, ['Ordinal#293', 'LPSAFEARRAY_UserUnmarshal'], 3, async (c) => {
	const r = new Reader(c, c.arg(1));
	await readSafeArray(r, c.arg(2));
	c.ret(r.pos);
});
def(OA, ['Ordinal#294', 'LPSAFEARRAY_UserFree'], 2, async (c) => {
	const ppsa = c.arg(1);
	const psa = ppsa !== 0 ? c.mem.readU32(ppsa) : 0;
	if (psa !== 0) await c.callHle(OA, 'SafeArrayDestroy', [psa]);
	c.ret(0);
});

