// shell32.dll exports without another handler in the Win32 HLE: the shell
// namespace over the file system (IShellFolder, IEnumIDList, IShellItem and
// IShellItem2, IShellItemArray, a CF_HDROP data object and a default context
// menu), the ordinal PIDL, path and string helpers, recent documents, the
// appbar and notification area geometry, association lookups, stock icons and
// folder settings.
//
// The -noname path and string ordinals take TCHAR strings: W on the NT family,
// A on 9x, chosen from the compat profile the way shell32 checks the OS.
//
// PIDLs: an absolute file system PIDL is [My Computer][drive "C:\"][name]...,
// with Unicode name items (type 0x35 folder, 0x36 file) laid out like the
// shell's own: cb, type, pad, size, DOS date and time, attributes, then the
// name at offset 14. Decoding also takes ANSI name items (0x31, 0x32), the
// 4-byte CSIDL items SHGetFolderLocation hands out and every PIDL the
// subsystem recorded in its pidlPaths map, so PIDLs from the older handlers
// resolve here. PIDLs made here are recorded in pidlPaths too, so
// SHGetPathFromIDList answers for them.

import { CoverageCall, ComClass, callComMethod, def, defBoth, defForward, readGuid, writeGuid } from './apiCoverageCore';
import { fileUrlFromPath } from './coverageShlwapi';
import { RegValueType, type NtFsStat } from '../types';

const SH = 'shell32.dll';
const MAX_PATH = 260;
const S_OK = 0;
const S_FALSE = 1;
const E_NOTIMPL = 0x8000_4001;
const E_NOINTERFACE = 0x8000_4002;
const E_POINTER = 0x8000_4003;
const E_FAIL = 0x8000_4005;
const E_INVALIDARG = 0x8007_0057;
const MK_E_NOOBJECT = 0x8004_01e5;
const DV_E_FORMATETC = 0x8004_0064;
const DATA_S_SAMEFORMATETC = 0x0004_0130;
const OLE_E_ADVISENOTSUPPORTED = 0x8004_0003;
const CLASS_E_NOAGGREGATION = 0x8004_0110;
const CO_E_CLASSSTRING = 0x8004_01f3;
const ERROR_SUCCESS = 0;
const ERROR_FILE_NOT_FOUND = 2;
const ERROR_PATH_NOT_FOUND = 3;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_BAD_PATHNAME = 161;
const ERROR_ALREADY_EXISTS = 183;
const ERROR_DIRECTORY = 267;
const ERROR_NOT_FOUND = 1168;
const ERROR_CANCELLED = 1223;
const ERROR_BAD_NETPATH = 53;
const ERROR_NO_NETWORK = 1222;
const SE_ERR_FNF = 2;
const SE_ERR_NOASSOC = 31;
const FIND_EXECUTABLE_OK = 33;
const CF_HDROP = 15;
const TYMED_HGLOBAL = 1;

const CSIDL_DESKTOP = 0x00;
const CSIDL_PERSONAL = 0x05;
const CSIDL_RECENT = 0x08;
const CSIDL_BITBUCKET = 0x0a;
const CSIDL_DESKTOPDIRECTORY = 0x10;
const CSIDL_DRIVES = 0x11;
const CSIDL_APPDATA = 0x1a;
const CSIDL_WINDOWS = 0x24;
const CSIDL_SYSTEM = 0x25;
const CSIDL_PROFILE = 0x28;
const CSIDL_FLAG_DONT_VERIFY = 0x4000;
const CSIDL_FLAG_CREATE = 0x8000;

const SFGAO_CANCOPY = 0x1;
const SFGAO_CANMOVE = 0x2;
const SFGAO_CANLINK = 0x4;
const SFGAO_STORAGE = 0x8;
const SFGAO_CANRENAME = 0x10;
const SFGAO_CANDELETE = 0x20;
const SFGAO_HASPROPSHEET = 0x40;
const SFGAO_DROPTARGET = 0x100;
const SFGAO_HIDDEN = 0x8_0000;
const SFGAO_STREAM = 0x40_0000;
const SFGAO_STORAGEANCESTOR = 0x80_0000;
const SFGAO_FILESYSANCESTOR = 0x1000_0000;
const SFGAO_FOLDER = 0x2000_0000;
const SFGAO_FILESYSTEM = 0x4000_0000;
const SFGAO_HASSUBFOLDER = 0x8000_0000;

const IID_IUNKNOWN = '{00000000-0000-0000-C000-000000000046}';
const IID_ICLASSFACTORY = '{00000001-0000-0000-C000-000000000046}';
const IID_IDATAOBJECT = '{0000010E-0000-0000-C000-000000000046}';
const IID_ISHELLFOLDER = '{000214E6-0000-0000-C000-000000000046}';
const IID_IENUMIDLIST = '{000214F2-0000-0000-C000-000000000046}';
const IID_ICONTEXTMENU = '{000214E4-0000-0000-C000-000000000046}';
const IID_ICONTEXTMENU2 = '{000214F4-0000-0000-C000-000000000046}';
const IID_ICONTEXTMENU3 = '{BCFCE0A0-EC17-11D0-8D10-00A0C90F2719}';
const IID_ISHELLITEM = '{43826D1E-E718-42EE-BC55-A1E261C37BFE}';
const IID_ISHELLITEM2 = '{7E9FB0D3-919F-4307-AB2E-9B1860310C93}';
const IID_ISHELLITEMARRAY = '{B63EA76D-1F85-456F-A19C-48159EFA858B}';
const IID_IENUMSHELLITEMS = '{70629033-E363-4A28-A567-0DB78006E6D7}';
const IID_IPROPERTYSTORE = '{886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99}';
const IID_IPERSISTIDLIST = '{1079ACFC-29BD-11D3-8E0D-00C04F6837D5}';
const IID_IPERSISTFOLDER2 = '{1AC3D9F0-175C-11D1-95BE-00609797EA4F}';
const IID_IENUMASSOCHANDLERS = '{973810AE-9599-4B88-9E4D-6EE98C9552DA}';
const IID_IASSOCHANDLER = '{F04061AC-1659-4A3F-A954-775AA57FC083}';
const BHID_SFOBJECT = '{3981E224-F559-11D3-8E3A-00C04F6837D5}';
const BHID_SFUIOBJECT = '{3981E225-F559-11D3-8E3A-00C04F6837D5}';
const BHID_DATAOBJECT = '{B8C0BD9F-ED24-455C-83E6-D5390C4FE8C4}';
const BHID_ENUMITEMS = '{94F60519-2850-4924-AA5A-D15E84868039}';
const CLSID_MYCOMPUTER = '{20D04FE0-3AEA-1069-A2D8-08002B30309D}';
const CLSID_MYDOCUMENTS = '{450D8FBA-AD25-11D0-98A8-0800361B1103}';
const CLSID_RECYCLEBIN = '{645FF040-5081-101B-9F08-00AA002F954E}';
const FMTID_STORAGE = '{B725F130-47EF-101A-A5F1-02608C9EEBAC}';
const FMTID_PARSINGPATH = '{28636AA6-953D-11D2-B5D6-00C04FD918D0}';
const FMTID_ITEMPATHDISPLAY = '{E3E0584C-B788-4A5A-BB20-7F5A44C9ACDD}';

const VT_EMPTY = 0;
const VT_BSTR = 8;
const VT_UI8 = 21;
const VT_LPWSTR = 31;
const VT_FILETIME = 64;
const VT_CLSID = 72;

const NINE_X = new Set(['win95', 'win98', 'winme']);
const NT6 = new Set(['win7', 'win81', 'win10', 'win11']);

// the TCHAR flavor of the -noname ordinals
const unicodeOs = (c: CoverageCall): boolean => !NINE_X.has(c.host.compatProfile);
const nt6 = (c: CoverageCall): boolean => NT6.has(c.host.compatProfile);
const hresultWin32 = (err: number): number => (err === 0 ? 0 : (0x8007_0000 | (err & 0xffff)) >>> 0);
const iidAt = (c: CoverageCall, p: number): string => (p === 0 ? IID_IUNKNOWN : readGuid(c.mem, p));

// ---------------------------------------------------------------------------
// registry and file system

const registry = (c: CoverageCall) => c.host.kernel.registry;

// HKCR, falling back to the machine classes it merges
function classesString(c: CoverageCall, sub: string, name = ''): string {
	return (
		registry(c).queryString(`HKCR\\${sub}`, name, '') ||
		registry(c).queryString(`HKLM\\Software\\Classes\\${sub}`, name, '')
	);
}

function classesValueNames(c: CoverageCall, sub: string): string[] {
	const v = registry(c).enumValues(`HKCR\\${sub}`) ?? registry(c).enumValues(`HKLM\\Software\\Classes\\${sub}`) ?? [];
	return v.map((e) => e.name);
}

function regDword(c: CoverageCall, path: string, name: string, fallback: number): number {
	const v = registry(c).queryValue(path, name);
	if (v?.type === RegValueType.REG_DWORD) return v.data >>> 0;
	if (v?.type === RegValueType.REG_BINARY && v.data.length >= 4)
		return (v.data[0] | (v.data[1] << 8) | (v.data[2] << 16) | (v.data[3] << 24)) >>> 0;
	return fallback;
}

const posixOf = (c: CoverageCall, win: string): string => c.winToPosix(c.fullPath(win));

async function statPath(c: CoverageCall, win: string): Promise<NtFsStat | null> {
	try {
		return await c.host.kernel.fs.stat(posixOf(c, win));
	} catch {
		return null;
	}
}

async function isDirectory(c: CoverageCall, win: string): Promise<boolean> {
	return (await statPath(c, win))?.isDirectory === true;
}

async function mkdirs(c: CoverageCall, win: string): Promise<boolean> {
	try {
		await c.host.kernel.fs.mkdir(posixOf(c, win), { recursive: true });
		return true;
	} catch {
		return false;
	}
}

async function readText(c: CoverageCall, win: string): Promise<{ text: string; utf16: boolean } | null> {
	let b: Uint8Array;
	try {
		b = await c.host.kernel.fs.readFileBytes(posixOf(c, win));
	} catch {
		return null;
	}
	if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) {
		return { text: new TextDecoder('utf-16le').decode(b.subarray(2)), utf16: true };
	}
	const start = b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? 3 : 0;
	return { text: new TextDecoder().decode(b.subarray(start)), utf16: false };
}

async function writeText(c: CoverageCall, win: string, text: string, utf16: boolean): Promise<boolean> {
	let bytes: Uint8Array;
	if (utf16) {
		bytes = new Uint8Array(2 + text.length * 2);
		bytes[0] = 0xff;
		bytes[1] = 0xfe;
		for (let i = 0; i < text.length; i++) {
			bytes[2 + i * 2] = text.charCodeAt(i) & 0xff;
			bytes[3 + i * 2] = text.charCodeAt(i) >> 8;
		}
	} else {
		bytes = new TextEncoder().encode(text);
	}
	try {
		await c.host.kernel.fs.writeFileBytes(posixOf(c, win), bytes);
		return true;
	} catch {
		return false;
	}
}

// desktop.ini style INI access
export function iniGet(text: string, section: string, key: string): string | null {
	let inSection = false;
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (line.startsWith('[')) {
			inSection = line.slice(1, line.indexOf(']')).trim().toLowerCase() === section.toLowerCase();
			continue;
		}
		if (!inSection) continue;
		const eq = line.indexOf('=');
		if (eq > 0 && line.slice(0, eq).trim().toLowerCase() === key.toLowerCase()) return line.slice(eq + 1).trim();
	}
	return null;
}

export function iniSet(text: string, section: string, key: string, value: string | null): string {
	const lines = text.length > 0 ? text.split(/\r?\n/) : [];
	while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
	let start = -1;
	let end = lines.length;
	for (let i = 0; i < lines.length; i++) {
		const l = lines[i].trim();
		if (!l.startsWith('[')) continue;
		if (start >= 0) {
			end = i;
			break;
		}
		if (l.slice(1, l.indexOf(']')).trim().toLowerCase() === section.toLowerCase()) start = i;
	}
	if (start < 0) {
		if (value === null) return text;
		lines.push(`[${section}]`, `${key}=${value}`);
		return `${lines.join('\r\n')}\r\n`;
	}
	for (let i = start + 1; i < end; i++) {
		const eq = lines[i].indexOf('=');
		if (eq > 0 && lines[i].slice(0, eq).trim().toLowerCase() === key.toLowerCase()) {
			if (value === null) lines.splice(i, 1);
			else lines[i] = `${key}=${value}`;
			return `${lines.join('\r\n')}\r\n`;
		}
	}
	if (value !== null) lines.splice(end, 0, `${key}=${value}`);
	return `${lines.join('\r\n')}\r\n`;
}

// ---------------------------------------------------------------------------
// path text

const joinPath = (base: string, name: string): string => (base.endsWith('\\') ? base + name : `${base}\\${name}`);

export function baseName(p: string): string {
	if (/^[a-zA-Z]:\\?$/.test(p)) return p;
	const t = p.replace(/\\+$/, '');
	const i = t.lastIndexOf('\\');
	return i < 0 ? t : t.slice(i + 1);
}

export function dirName(p: string): string {
	if (/^[a-zA-Z]:\\?$/.test(p)) return p;
	const t = p.replace(/\\+$/, '');
	const i = t.lastIndexOf('\\');
	if (i < 0) return '';
	if (i === 2 && t[1] === ':') return t.slice(0, 3);
	return t.slice(0, i);
}

const extOf = (p: string): string => {
	const b = baseName(p);
	const i = b.lastIndexOf('.');
	return i <= 0 ? '' : b.slice(i).toLowerCase();
};

const isAbsolute = (p: string): boolean => /^[a-zA-Z]:\\/.test(p) || p.startsWith('\\\\');

async function folderPath(c: CoverageCall, csidl: number): Promise<string> {
	const buf = c.scratch(MAX_PATH * 2);
	try {
		await c.callHle(SH, 'SHGetFolderPathW', [0, csidl, 0, 0, buf]);
		return c.mem.readWString(buf, MAX_PATH);
	} finally {
		c.mem.heapFree(buf);
	}
}

// the Recent folder, derived from the profile when SHGetFolderPath does not
// know CSIDL_RECENT (it then answers with My Documents)
async function recentDir(c: CoverageCall): Promise<string> {
	const recent = await folderPath(c, CSIDL_RECENT);
	const docs = await folderPath(c, CSIDL_PERSONAL);
	if (recent && recent.toLowerCase() !== docs.toLowerCase()) return recent;
	if (!unicodeOs(c)) return joinPath(await folderPath(c, CSIDL_WINDOWS), 'Recent');
	if (nt6(c)) return joinPath(await folderPath(c, CSIDL_APPDATA), 'Microsoft\\Windows\\Recent');
	return joinPath(await folderPath(c, CSIDL_PROFILE), 'Recent');
}

const expandEnv = (c: CoverageCall, s: string): string =>
	s.replace(/%([^%]+)%/g, (m, name: string) => c.host.env.get(name.toUpperCase()) ?? m);

// a CoTaskMem copy of a wide string
async function taskStr(c: CoverageCall, s: string): Promise<number> {
	const p = await c.callHle('ole32.dll', 'CoTaskMemAlloc', [(s.length + 1) * 2]);
	if (p !== 0) c.mem.writeWString(p, s, s.length + 1);
	return p;
}

// calls an export with temporary guest copies of the strings (null passes NULL)
async function callWithStrings(
	c: CoverageCall,
	dll: string,
	fn: string,
	args: ReadonlyArray<number | string | null>,
	wide = true
): Promise<number> {
	const owned: number[] = [];
	const raw = args.map((a) => {
		if (a === null) return 0;
		if (typeof a === 'number') return a;
		const p = c.allocStr(a, wide);
		owned.push(p);
		return p;
	});
	try {
		return await c.callHle(dll, fn, raw);
	} finally {
		for (const p of owned) c.mem.heapFree(p);
	}
}

const shellExecute = (
	c: CoverageCall,
	hwnd: number,
	verb: string | null,
	file: string,
	params: string | null,
	dir: string | null,
	show: number
): Promise<number> => callWithStrings(c, SH, 'ShellExecuteW', [hwnd, verb, file, params, dir, show]);

const comRelease = (c: CoverageCall, p: number): Promise<number> =>
	p === 0 ? Promise.resolve(0) : callComMethod(c, p, 2, []);

async function comQi(c: CoverageCall, p: number, iid: string): Promise<number> {
	const g = c.scratch(20);
	writeGuid(c.mem, g, iid);
	const out = g + 16;
	c.mem.writeU32(out, 0);
	const hr = await callComMethod(c, p, 0, [g, out]);
	const obj = hr === 0 ? c.mem.readU32(out) : 0;
	c.mem.heapFree(g);
	return obj;
}

// ---------------------------------------------------------------------------
// PIDL encoding

type Virt = 'desktop' | 'computer' | 'recycle' | 'other' | 'fs';

// a decoded absolute location: its item bytes (no terminator) and what they name
interface Loc {
	items: Uint8Array;
	path: string | null;
	virt: Virt;
}

const le16 = (b: Uint8Array, o: number): number => b[o] | (b[o + 1] << 8);

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
	let n = 0;
	for (const p of parts) n += p.length;
	const out = new Uint8Array(n);
	let o = 0;
	for (const p of parts) {
		out.set(p, o);
		o += p.length;
	}
	return out;
}

function readItems(c: CoverageCall, pidl: number): Uint8Array[] {
	const out: Uint8Array[] = [];
	if (pidl === 0) return out;
	let p = pidl >>> 0;
	for (let i = 0; i < 64; i++) {
		const cb = c.mem.readU16(p);
		if (cb < 2 || cb > 4096) break;
		out.push(c.mem.readBytes(p, cb));
		p = (p + cb) >>> 0;
	}
	return out;
}

function splitItems(bytes: Uint8Array): Uint8Array[] {
	const out: Uint8Array[] = [];
	let o = 0;
	while (o + 2 <= bytes.length) {
		const cb = le16(bytes, o);
		if (cb < 2 || o + cb > bytes.length) break;
		out.push(bytes.subarray(o, o + cb));
		o += cb;
	}
	return out;
}

const pidlByteLength = (c: CoverageCall, pidl: number): number => readItems(c, pidl).reduce((n, b) => n + b.length, 0);

function guidBytes(guid: string): Uint8Array {
	const h = guid.replace(/[{}-]/g, '');
	const b = new Uint8Array(16);
	const put = (o: number, v: number, n: number): void => {
		for (let i = 0; i < n; i++) b[o + i] = (v >>> (i * 8)) & 0xff;
	};
	put(0, parseInt(h.slice(0, 8), 16), 4);
	put(4, parseInt(h.slice(8, 12), 16), 2);
	put(6, parseInt(h.slice(12, 16), 16), 2);
	for (let i = 0; i < 8; i++) b[8 + i] = parseInt(h.slice(16 + i * 2, 18 + i * 2), 16);
	return b;
}

function guidFromBytes(b: Uint8Array, o: number): string {
	const h = (v: number, n: number): string => v.toString(16).toUpperCase().padStart(n, '0');
	const u32 = (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
	const tail = Array.from(b.subarray(o + 8, o + 16), (x) => h(x, 2)).join('');
	return `{${h(u32, 8)}-${h(le16(b, o + 4), 4)}-${h(le16(b, o + 6), 4)}-${tail.slice(0, 4)}-${tail.slice(4)}}`;
}

// root namespace item: cb 20, type 0x1f, sort order, CLSID
function guidItem(guid: string, sort = 0x50): Uint8Array {
	const b = new Uint8Array(20);
	b[0] = 20;
	b[2] = 0x1f;
	b[3] = sort;
	b.set(guidBytes(guid), 4);
	return b;
}

// drive item: cb 25, type 0x2f, "C:\" in 20 ANSI bytes, two reserved bytes
function driveItem(root: string): Uint8Array {
	const b = new Uint8Array(25);
	b[0] = 25;
	b[2] = 0x2f;
	for (let i = 0; i < root.length && i < 19; i++) b[3 + i] = root.charCodeAt(i);
	return b;
}

function dosDateTime(ms: number): [number, number] {
	const d = new Date(ms > 0 ? ms : Date.UTC(1980, 0, 1));
	const y = Math.max(1980, d.getUTCFullYear());
	const date = ((y - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate();
	const time = (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1);
	return [date, time];
}

// Unicode file system item: cb, type (0x35 folder, 0x36 file), pad, size,
// DOS date, DOS time, attributes, NUL terminated UTF-16 name
function nameItem(name: string, dir: boolean, size: number, mtimeMs: number): Uint8Array {
	const cb = 14 + (name.length + 1) * 2;
	const b = new Uint8Array(cb);
	const dv = new DataView(b.buffer);
	dv.setUint16(0, cb, true);
	b[2] = dir ? 0x35 : 0x36;
	dv.setUint32(4, dir ? 0 : size >>> 0, true);
	const [date, time] = dosDateTime(mtimeMs);
	dv.setUint16(8, date, true);
	dv.setUint16(10, time, true);
	dv.setUint16(12, dir ? 0x10 : 0x20, true);
	for (let i = 0; i < name.length; i++) dv.setUint16(14 + i * 2, name.charCodeAt(i), true);
	return b;
}

async function nameItemFor(c: CoverageCall, fullPath: string): Promise<Uint8Array> {
	const st = await statPath(c, fullPath);
	return nameItem(baseName(fullPath), st?.isDirectory === true, st?.size ?? 0, st?.mtimeMs ?? 0);
}

// name items for each component of rel under base
async function nameItems(c: CoverageCall, base: string, rel: string): Promise<Uint8Array> {
	const parts: Uint8Array[] = [];
	let cur = base;
	for (const name of rel.split('\\').filter(Boolean)) {
		cur = joinPath(cur, name);
		parts.push(await nameItemFor(c, cur));
	}
	return concatBytes(parts);
}

async function encodePath(c: CoverageCall, path: string): Promise<Uint8Array | null> {
	const m = /^([a-zA-Z]):\\?(.*)$/.exec(c.fullPath(path));
	if (!m) return null;
	const root = `${m[1].toUpperCase()}:\\`;
	return concatBytes([guidItem(CLSID_MYCOMPUTER), driveItem(root), await nameItems(c, root, m[2])]);
}

async function locForPath(c: CoverageCall, path: string): Promise<Loc | null> {
	const items = await encodePath(c, path);
	return items ? { items, path: c.fullPath(path), virt: 'fs' } : null;
}

const desktopLoc = (): Loc => ({ items: new Uint8Array(0), path: null, virt: 'desktop' });

function hostPidlPaths(c: CoverageCall): Map<number, string> | undefined {
	return (c.host as unknown as { pidlPaths?: Map<number, string> }).pidlPaths;
}

async function decodeItems(c: CoverageCall, items: readonly Uint8Array[]): Promise<Loc | null> {
	let path: string | null = null;
	let virt: Virt = 'desktop';
	for (const it of items) {
		const t = it[2];
		if (it.length === 4) {
			// SHGetFolderLocation's {cb 4, CSIDL} item
			const csidl = t & 0x7f;
			if (csidl === CSIDL_DESKTOP) [path, virt] = [null, 'desktop'];
			else if (csidl === CSIDL_DRIVES) [path, virt] = [null, 'computer'];
			else if (csidl === CSIDL_BITBUCKET) [path, virt] = [null, 'recycle'];
			else [path, virt] = [await folderPath(c, csidl), 'fs'];
			continue;
		}
		if (t === 0x1f && it.length >= 20) {
			const g = guidFromBytes(it, 4);
			if (g === CLSID_MYCOMPUTER) [path, virt] = [null, 'computer'];
			else if (g === CLSID_MYDOCUMENTS) [path, virt] = [await folderPath(c, CSIDL_PERSONAL), 'fs'];
			else if (g === CLSID_RECYCLEBIN) [path, virt] = [null, 'recycle'];
			else [path, virt] = [null, 'other'];
			continue;
		}
		if ((t & 0xf0) === 0x20 && it.length >= 6) {
			let root = '';
			for (let i = 3; i < it.length && it[i] !== 0; i++) root += String.fromCharCode(it[i]);
			if (!/^[a-zA-Z]:/.test(root)) return null;
			[path, virt] = [`${root.slice(0, 2).toUpperCase()}\\`, 'fs'];
			continue;
		}
		if ((t & 0xf0) === 0x30 && it.length > 14) {
			let name = '';
			if (t & 0x04) {
				for (let i = 14; i + 1 < it.length; i += 2) {
					const ch = le16(it, i);
					if (ch === 0) break;
					name += String.fromCharCode(ch);
				}
			} else {
				for (let i = 14; i < it.length && it[i] !== 0; i++) name += String.fromCharCode(it[i]);
			}
			let base = path;
			if (base === null && virt === 'desktop') base = await folderPath(c, CSIDL_DESKTOPDIRECTORY);
			if (base === null || !name) return null;
			[path, virt] = [joinPath(base, name), 'fs'];
			continue;
		}
		return null;
	}
	return { items: concatBytes(items), path, virt };
}

async function decodePidl(c: CoverageCall, pidl: number): Promise<Loc | null> {
	if (pidl === 0) return null;
	const items = readItems(c, pidl);
	const known = hostPidlPaths(c)?.get(pidl);
	if (known !== undefined) return { items: concatBytes(items), path: known, virt: 'fs' };
	return decodeItems(c, items);
}

const locFromItems = (c: CoverageCall, items: Uint8Array): Promise<Loc | null> => decodeItems(c, splitItems(items));

// a CoTaskMem PIDL holding items, recorded for SHGetPathFromIDList
async function newPidl(c: CoverageCall, items: Uint8Array, path: string | null = null): Promise<number> {
	const p = await c.callHle('ole32.dll', 'CoTaskMemAlloc', [items.length + 2]);
	if (p === 0) return 0;
	c.mem.writeBytes(p, items);
	c.mem.writeU16(p + items.length, 0);
	if (path !== null) hostPidlPaths(c)?.set(p, path);
	return p;
}

// ---------------------------------------------------------------------------
// names and attributes

function computerName(c: CoverageCall): string {
	const p = c.host.compatProfile;
	if (p === 'win81' || p === 'win10' || p === 'win11') return 'This PC';
	if (p === 'win7') return 'Computer';
	return 'My Computer';
}

const virtParsing: Partial<Record<Virt, string>> = {
	computer: `::${CLSID_MYCOMPUTER}`,
	recycle: `::${CLSID_RECYCLEBIN}`,
};

function displayLeaf(c: CoverageCall, loc: Loc): string {
	if (loc.virt === 'desktop') return 'Desktop';
	if (loc.virt === 'computer') return computerName(c);
	if (loc.virt === 'recycle') return 'Recycle Bin';
	if (loc.path === null) return '';
	if (/^[a-zA-Z]:\\$/.test(loc.path)) return `Local Disk (${loc.path.slice(0, 2)})`;
	return baseName(loc.path);
}

function parsingLeaf(c: CoverageCall, loc: Loc): string {
	if (loc.path !== null) return baseName(loc.path);
	return virtParsing[loc.virt] ?? displayLeaf(c, loc);
}

async function absoluteParsing(c: CoverageCall, loc: Loc): Promise<string> {
	if (loc.path !== null) return loc.path;
	if (loc.virt === 'desktop') return folderPath(c, CSIDL_DESKTOPDIRECTORY);
	return virtParsing[loc.virt] ?? displayLeaf(c, loc);
}

// IShellItem::GetDisplayName and SHGetNameFromIDList; null is E_INVALIDARG
async function sigdnName(c: CoverageCall, loc: Loc, sigdn: number): Promise<string | null> {
	switch (sigdn >>> 0) {
		case 0x0000_0000: // SIGDN_NORMALDISPLAY
		case 0x8003_1001: // SIGDN_PARENTRELATIVEEDITING
		case 0x8007_c001: // SIGDN_PARENTRELATIVEFORADDRESSBAR
		case 0x8008_0001: // SIGDN_PARENTRELATIVE
		case 0x8009_4001: // SIGDN_PARENTRELATIVEFORUI
			return displayLeaf(c, loc);
		case 0x8001_8001: // SIGDN_PARENTRELATIVEPARSING
			return parsingLeaf(c, loc);
		case 0x8002_8000: // SIGDN_DESKTOPABSOLUTEPARSING
			return absoluteParsing(c, loc);
		case 0x8004_c000: // SIGDN_DESKTOPABSOLUTEEDITING
			return loc.path ?? displayLeaf(c, loc);
		case 0x8005_8000: // SIGDN_FILESYSPATH
			if (loc.path !== null) return loc.path;
			return loc.virt === 'desktop' ? folderPath(c, CSIDL_DESKTOPDIRECTORY) : null;
		case 0x8006_8000: // SIGDN_URL
			if (loc.path !== null) return fileUrlFromPath(loc.path);
			return loc.virt === 'desktop' ? fileUrlFromPath(await folderPath(c, CSIDL_DESKTOPDIRECTORY)) : null;
		default:
			return null;
	}
}

// IShellFolder::GetDisplayNameOf flags (SHGDN_*)
async function shgdnName(c: CoverageCall, loc: Loc, flags: number): Promise<string> {
	const parsing = (flags & 0x8000) !== 0;
	const inFolder = (flags & 1) !== 0;
	if (parsing && !inFolder) return absoluteParsing(c, loc);
	if (parsing) return parsingLeaf(c, loc);
	if ((flags & 0x4000) !== 0 && !inFolder && loc.path !== null) return loc.path; // SHGDN_FORADDRESSBAR
	return displayLeaf(c, loc);
}

const SFGAO_FS_FOLDER =
	SFGAO_FOLDER |
	SFGAO_FILESYSTEM |
	SFGAO_FILESYSANCESTOR |
	SFGAO_HASSUBFOLDER |
	SFGAO_STORAGEANCESTOR |
	SFGAO_STORAGE |
	SFGAO_CANLINK |
	SFGAO_HASPROPSHEET |
	SFGAO_DROPTARGET;
const SFGAO_FS_FILE =
	SFGAO_FILESYSTEM |
	SFGAO_STREAM |
	SFGAO_CANCOPY |
	SFGAO_CANMOVE |
	SFGAO_CANLINK |
	SFGAO_CANRENAME |
	SFGAO_CANDELETE |
	SFGAO_HASPROPSHEET;

// desktop.ini and thumbs.db are hidden system files on every Windows volume
const isHiddenName = (name: string): boolean => /^(desktop\.ini|thumbs\.db)$/i.test(name);

async function locAttributes(c: CoverageCall, loc: Loc): Promise<number> {
	switch (loc.virt) {
		case 'desktop':
			return (SFGAO_FS_FOLDER & ~SFGAO_CANLINK) >>> 0;
		case 'computer':
			return (
				(SFGAO_FOLDER |
					SFGAO_HASSUBFOLDER |
					SFGAO_FILESYSANCESTOR |
					SFGAO_STORAGEANCESTOR |
					SFGAO_HASPROPSHEET |
					SFGAO_CANLINK) >>>
				0
			);
		case 'recycle':
		case 'other':
			return (SFGAO_FOLDER | SFGAO_DROPTARGET) >>> 0;
		default:
			break;
	}
	if (loc.path === null) return 0;
	const st = await statPath(c, loc.path);
	if (st === null) return 0;
	const hidden = isHiddenName(baseName(loc.path)) ? SFGAO_HIDDEN : 0;
	if (!st.isDirectory) return (SFGAO_FS_FILE | hidden) >>> 0;
	if (/^[a-zA-Z]:\\$/.test(loc.path)) return SFGAO_FS_FOLDER >>> 0;
	return (SFGAO_FS_FOLDER | SFGAO_CANCOPY | SFGAO_CANMOVE | SFGAO_CANRENAME | SFGAO_CANDELETE | hidden) >>> 0;
}

const isFolderLoc = async (c: CoverageCall, loc: Loc): Promise<boolean> =>
	((await locAttributes(c, loc)) & SFGAO_FOLDER) !== 0;

// child items (each a single relative item) of a folder, filtered by SHCONTF_* flags
async function listChildren(c: CoverageCall, loc: Loc, flags: number): Promise<Uint8Array[]> {
	const wantFolders = (flags & 0x20) !== 0;
	const wantFiles = (flags & 0x40) !== 0;
	const wantHidden = (flags & (0x80 | 0x1_0000)) !== 0;
	const out: Uint8Array[] = [];
	if (loc.virt === 'computer') {
		if (!wantFolders) return out;
		const mask = await c.callHle('kernel32.dll', 'GetLogicalDrives', []);
		for (let i = 0; i < 26; i++) if (mask & (1 << i)) out.push(driveItem(`${String.fromCharCode(65 + i)}:\\`));
		if (out.length === 0) out.push(driveItem('C:\\'));
		return out;
	}
	let dir = loc.path;
	if (loc.virt === 'desktop') {
		if (wantFolders) out.push(guidItem(CLSID_MYCOMPUTER));
		dir = await folderPath(c, CSIDL_DESKTOPDIRECTORY);
	}
	if (dir === null) return out;
	let names: string[] = [];
	try {
		names = await c.host.kernel.fs.readdir(posixOf(c, dir));
	} catch {
		return out;
	}
	names.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
	for (const name of names) {
		if (!wantHidden && isHiddenName(name)) continue;
		const st = await statPath(c, joinPath(dir, name));
		if (st === null) continue;
		if (st.isDirectory ? !wantFolders : !wantFiles) continue;
		out.push(nameItem(name, st.isDirectory, st.size, st.mtimeMs));
	}
	return out;
}

// a display name typed into a folder (ParseDisplayName): the relative items and the location
async function parseInFolder(
	c: CoverageCall,
	folder: Loc,
	name: string
): Promise<{ rel: Uint8Array; loc: Loc } | null> {
	let text = name.trim();
	if (/^file:/i.test(text)) {
		text = decodeURIComponent(text.replace(/^file:\/*/i, '')).replace(/\//g, '\\');
	}
	if (text.toUpperCase() === `::${CLSID_MYCOMPUTER}`) {
		if (folder.virt !== 'desktop') return null;
		const rel = guidItem(CLSID_MYCOMPUTER);
		return { rel, loc: { items: rel, path: null, virt: 'computer' } };
	}
	let full: string;
	if (isAbsolute(text) || /^[a-zA-Z]:$/.test(text)) full = c.fullPath(text);
	else {
		const base = folder.path ?? (folder.virt === 'desktop' ? await folderPath(c, CSIDL_DESKTOPDIRECTORY) : null);
		if (base === null) return null;
		full = c.fullPath(joinPath(base, text));
	}
	if ((await statPath(c, full)) === null && !/^[a-zA-Z]:\\$/.test(full)) return null;
	const abs = await locForPath(c, full);
	if (abs === null) return null;
	if (folder.virt === 'desktop') return { rel: abs.items, loc: abs };
	if (folder.virt === 'computer') return { rel: abs.items.subarray(20), loc: abs };
	if (folder.path === null) return null;
	const basePath = folder.path.replace(/\\+$/, '');
	if (full.toLowerCase() !== basePath.toLowerCase() && !full.toLowerCase().startsWith(`${basePath.toLowerCase()}\\`))
		return null;
	const rel = await nameItems(c, folder.path, full.slice(basePath.length));
	return { rel, loc: { items: concatBytes([folder.items, rel]), path: full, virt: 'fs' } };
}

// ---------------------------------------------------------------------------
// COM objects of the namespace

// stores a new object for riid in *ppv, or E_NOINTERFACE when the class lacks it
function handOut<S>(
	c: CoverageCall,
	cls: ComClass<S>,
	iids: readonly string[],
	state: S,
	riid: number,
	ppv: number
): number {
	if (ppv === 0) return E_POINTER;
	const iid = iidAt(c, riid);
	if (iid !== IID_IUNKNOWN && !iids.includes(iid)) {
		c.mem.writeU32(ppv, 0);
		return E_NOINTERFACE;
	}
	c.mem.writeU32(ppv, cls.create(c, state));
	return S_OK;
}

interface EnumIdState {
	list: Uint8Array[];
	pos: number;
}

const ENUMIDLIST_IIDS = [IID_IENUMIDLIST];
const enumIdList: ComClass<EnumIdState> = new ComClass<EnumIdState>('Shell32EnumIDList', ENUMIDLIST_IIDS, [
	{
		name: 'Next',
		argc: 3,
		fn: async (c, _self, st) => {
			const [celt, rgelt, pFetched] = [c.arg(1), c.arg(2), c.arg(3)];
			let n = 0;
			while (n < celt && st.pos < st.list.length) {
				c.mem.writeU32(rgelt + n * 4, await newPidl(c, st.list[st.pos++]));
				n++;
			}
			if (pFetched !== 0) c.mem.writeU32(pFetched, n);
			c.ret(n === celt ? S_OK : S_FALSE);
		},
	},
	{
		name: 'Skip',
		argc: 1,
		fn: (c, _self, st) => {
			const want = c.arg(1);
			const n = Math.min(want, st.list.length - st.pos);
			st.pos += n;
			c.ret(n === want ? S_OK : S_FALSE);
		},
	},
	{
		name: 'Reset',
		argc: 0,
		fn: (c, _self, st) => {
			st.pos = 0;
			c.ret(S_OK);
		},
	},
	{
		name: 'Clone',
		argc: 1,
		fn: (c, _self, st) => {
			const pp = c.arg(1);
			if (pp === 0) return c.ret(E_POINTER);
			c.mem.writeU32(pp, enumIdList.create(c, { list: st.list, pos: st.pos }));
			c.ret(S_OK);
		},
	},
]);

interface FolderState {
	loc: Loc;
}

const FOLDER_IIDS = [IID_ISHELLFOLDER];

// absolute location of a child PIDL of a folder
const childLoc = (c: CoverageCall, folder: Loc, pidl: number): Promise<Loc | null> =>
	locFromItems(c, concatBytes([folder.items, ...readItems(c, pidl)]));

async function childLocs(c: CoverageCall, folder: Loc, cidl: number, apidl: number): Promise<Loc[] | null> {
	const out: Loc[] = [];
	for (let i = 0; i < cidl; i++) {
		const loc = await childLoc(c, folder, c.mem.readU32(apidl + i * 4));
		if (loc === null) return null;
		out.push(loc);
	}
	return out;
}

const shellFolder: ComClass<FolderState> = new ComClass<FolderState>('Shell32Folder', FOLDER_IIDS, [
	{
		name: 'ParseDisplayName',
		argc: 6,
		fn: async (c, _self, st) => {
			const [pszName, pchEaten, ppidl, pdwAttr] = [c.arg(3), c.arg(4), c.arg(5), c.arg(6)];
			if (ppidl === 0) return c.ret(E_POINTER);
			c.mem.writeU32(ppidl, 0);
			if (pszName === 0) return c.ret(E_INVALIDARG);
			const name = c.mem.readWString(pszName);
			const r = await parseInFolder(c, st.loc, name);
			if (r === null) return c.ret(hresultWin32(ERROR_FILE_NOT_FOUND));
			c.mem.writeU32(ppidl, await newPidl(c, r.rel, st.loc.virt === 'desktop' ? r.loc.path : null));
			if (pchEaten !== 0) c.mem.writeU32(pchEaten, name.length);
			if (pdwAttr !== 0)
				c.mem.writeU32(pdwAttr, (c.mem.readU32(pdwAttr) & (await locAttributes(c, r.loc))) >>> 0);
			c.ret(S_OK);
		},
	},
	{
		name: 'EnumObjects',
		argc: 3,
		fn: async (c, _self, st) => {
			const [flags, ppenum] = [c.arg(2), c.arg(3)];
			if (ppenum === 0) return c.ret(E_POINTER);
			const list = await listChildren(c, st.loc, flags);
			c.mem.writeU32(ppenum, enumIdList.create(c, { list, pos: 0 }));
			c.ret(list.length > 0 ? S_OK : S_FALSE);
		},
	},
	{
		name: 'BindToObject',
		argc: 4,
		fn: async (c, _self, st) => {
			const [pidl, riid, ppv] = [c.arg(1), c.arg(3), c.arg(4)];
			if (ppv === 0) return c.ret(E_POINTER);
			c.mem.writeU32(ppv, 0);
			const loc = await childLoc(c, st.loc, pidl);
			if (loc === null || !(await isFolderLoc(c, loc))) return c.ret(E_INVALIDARG);
			c.ret(handOut(c, shellFolder, FOLDER_IIDS, { loc }, riid, ppv));
		},
	},
	{
		name: 'BindToStorage',
		argc: 4,
		fn: (c) => {
			if (c.arg(4) !== 0) c.mem.writeU32(c.arg(4), 0);
			c.ret(E_NOTIMPL);
		},
	},
	{
		name: 'CompareIDs',
		argc: 3,
		fn: async (c, _self, st) => {
			const a = await childLoc(c, st.loc, c.arg(2));
			const b = await childLoc(c, st.loc, c.arg(3));
			if (a === null || b === null) return c.ret(E_INVALIDARG);
			const fa = await isFolderLoc(c, a);
			const fb = await isFolderLoc(c, b);
			let r = fa === fb ? 0 : fa ? -1 : 1;
			if (r === 0) {
				const na = (await absoluteParsing(c, a)).toLowerCase();
				const nb = (await absoluteParsing(c, b)).toLowerCase();
				r = na < nb ? -1 : na > nb ? 1 : 0;
			}
			c.ret(r & 0xffff);
		},
	},
	{
		name: 'CreateViewObject',
		argc: 3,
		fn: (c) => {
			if (c.arg(3) !== 0) c.mem.writeU32(c.arg(3), 0);
			c.ret(E_NOINTERFACE);
		},
	},
	{
		name: 'GetAttributesOf',
		argc: 3,
		fn: async (c, _self, st) => {
			const [cidl, apidl, rgf] = [c.arg(1), c.arg(2), c.arg(3)];
			if (rgf === 0) return c.ret(E_POINTER);
			let attrs = 0xffff_ffff;
			if (cidl === 0) attrs = await locAttributes(c, st.loc);
			const locs = await childLocs(c, st.loc, cidl, apidl);
			if (locs === null) return c.ret(E_INVALIDARG);
			for (const l of locs) attrs &= await locAttributes(c, l);
			c.mem.writeU32(rgf, (c.mem.readU32(rgf) & attrs) >>> 0);
			c.ret(S_OK);
		},
	},
	{
		name: 'GetUIObjectOf',
		argc: 6,
		fn: async (c, _self, st) => {
			const [hwnd, cidl, apidl, riid, ppv] = [c.arg(1), c.arg(2), c.arg(3), c.arg(4), c.arg(6)];
			if (ppv === 0) return c.ret(E_POINTER);
			c.mem.writeU32(ppv, 0);
			const locs = await childLocs(c, st.loc, cidl, apidl);
			if (locs === null) return c.ret(E_INVALIDARG);
			c.ret(await uiObject(c, hwnd, st.loc, locs, iidAt(c, riid), ppv));
		},
	},
	{
		name: 'GetDisplayNameOf',
		argc: 3,
		fn: async (c, _self, st) => {
			const [pidl, flags, pName] = [c.arg(1), c.arg(2), c.arg(3)];
			if (pName === 0) return c.ret(E_POINTER);
			const loc = pidl === 0 ? st.loc : await childLoc(c, st.loc, pidl);
			if (loc === null) return c.ret(E_INVALIDARG);
			// STRRET_WSTR
			c.mem.writeU32(pName, 0);
			c.mem.writeU32(pName + 4, await taskStr(c, await shgdnName(c, loc, flags)));
			c.ret(S_OK);
		},
	},
	{
		name: 'SetNameOf',
		argc: 5,
		fn: async (c, _self, st) => {
			const [pidl, pszName, ppidlOut] = [c.arg(2), c.arg(3), c.arg(5)];
			if (ppidlOut !== 0) c.mem.writeU32(ppidlOut, 0);
			const loc = await childLoc(c, st.loc, pidl);
			if (loc === null || loc.path === null || pszName === 0) return c.ret(E_INVALIDARG);
			const target = joinPath(dirName(loc.path), c.mem.readWString(pszName));
			if ((await statPath(c, target)) !== null) return c.ret(hresultWin32(ERROR_ALREADY_EXISTS));
			try {
				await c.host.kernel.fs.rename(posixOf(c, loc.path), posixOf(c, target));
			} catch {
				return c.ret(hresultWin32(ERROR_FILE_NOT_FOUND));
			}
			if (ppidlOut !== 0) c.mem.writeU32(ppidlOut, await newPidl(c, await nameItemFor(c, target)));
			c.ret(S_OK);
		},
	},
]);

// ---------------------------------------------------------------------------
// IShellItem, IShellItem2

interface ItemState {
	loc: Loc;
}

const ITEM_IIDS = [IID_ISHELLITEM, IID_ISHELLITEM2];

const readPropKey = (c: CoverageCall, p: number): string => `${readGuid(c.mem, p)},${c.mem.readU32(p + 16)}`;

// the IShellItem2 properties a file system item answers
async function itemProperty(
	c: CoverageCall,
	loc: Loc,
	key: string
): Promise<{ vt: number; str?: string; num?: bigint } | null> {
	const st = loc.path !== null ? await statPath(c, loc.path) : null;
	switch (key) {
		case `${FMTID_STORAGE},10`:
			return { vt: VT_LPWSTR, str: displayLeaf(c, loc) };
		case `${FMTID_PARSINGPATH},30`:
			return { vt: VT_LPWSTR, str: await absoluteParsing(c, loc) };
		case `${FMTID_ITEMPATHDISPLAY},7`:
			return loc.path !== null ? { vt: VT_LPWSTR, str: loc.path } : null;
		case `${FMTID_STORAGE},12`:
			return st && !st.isDirectory ? { vt: VT_UI8, num: BigInt(st.size) } : null;
		case `${FMTID_STORAGE},14`:
		case `${FMTID_STORAGE},15`:
		case `${FMTID_STORAGE},16`:
			return st ? { vt: VT_FILETIME, num: BigInt(Math.floor(st.mtimeMs)) * 10000n + 116444736000000000n } : null;
		default:
			return null;
	}
}

async function itemFromLoc(c: CoverageCall, loc: Loc, riid: number, ppv: number): Promise<number> {
	return handOut(c, shellItem, ITEM_IIDS, { loc }, riid, ppv);
}

// a location for any IShellItem: one of ours, or a foreign one by its parsing name
async function locOfItem(c: CoverageCall, psi: number): Promise<Loc | null> {
	if (psi === 0) return null;
	const mine = shellItem.stateOf(psi);
	if (mine !== undefined) return mine.loc;
	const out = c.scratch(4);
	try {
		if ((await callComMethod(c, psi, 5, [0x8002_8000, out])) !== 0) return null;
		const p = c.mem.readU32(out);
		const name = c.mem.readWString(p);
		await c.callHle('ole32.dll', 'CoTaskMemFree', [p]);
		return isAbsolute(name) ? locForPath(c, name) : null;
	} finally {
		c.mem.heapFree(out);
	}
}

const shellItem: ComClass<ItemState> = new ComClass<ItemState>('Shell32Item', ITEM_IIDS, [
	{
		name: 'BindToHandler',
		argc: 4,
		fn: async (c, _self, st) => {
			const [bhid, riid, ppv] = [c.arg(2), c.arg(3), c.arg(4)];
			if (ppv === 0) return c.ret(E_POINTER);
			c.mem.writeU32(ppv, 0);
			const id = iidAt(c, bhid);
			if (id === BHID_SFOBJECT) {
				if (!(await isFolderLoc(c, st.loc))) return c.ret(E_INVALIDARG);
				return c.ret(handOut(c, shellFolder, FOLDER_IIDS, { loc: st.loc }, riid, ppv));
			}
			if (id === BHID_ENUMITEMS) {
				if (!(await isFolderLoc(c, st.loc))) return c.ret(E_INVALIDARG);
				const locs: Loc[] = [];
				for (const it of await listChildren(c, st.loc, 0x20 | 0x40)) {
					const l = await locFromItems(c, concatBytes([st.loc.items, it]));
					if (l !== null) locs.push(l);
				}
				return c.ret(handOut(c, enumShellItems, [IID_IENUMSHELLITEMS], { locs, pos: 0 }, riid, ppv));
			}
			if (id === BHID_SFUIOBJECT || id === BHID_DATAOBJECT) {
				const parent = await parentLoc(c, st.loc);
				return c.ret(await uiObject(c, 0, parent ?? desktopLoc(), [st.loc], iidAt(c, riid), ppv));
			}
			c.ret(MK_E_NOOBJECT);
		},
	},
	{
		name: 'GetParent',
		argc: 1,
		fn: async (c, _self, st) => {
			const pp = c.arg(1);
			if (pp === 0) return c.ret(E_POINTER);
			c.mem.writeU32(pp, 0);
			const parent = await parentLoc(c, st.loc);
			if (parent === null) return c.ret(MK_E_NOOBJECT);
			c.mem.writeU32(pp, shellItem.create(c, { loc: parent }));
			c.ret(S_OK);
		},
	},
	{
		name: 'GetDisplayName',
		argc: 2,
		fn: async (c, _self, st) => {
			const [sigdn, pp] = [c.arg(1), c.arg(2)];
			if (pp === 0) return c.ret(E_POINTER);
			c.mem.writeU32(pp, 0);
			const name = await sigdnName(c, st.loc, sigdn);
			if (name === null) return c.ret(E_INVALIDARG);
			c.mem.writeU32(pp, await taskStr(c, name));
			c.ret(S_OK);
		},
	},
	{
		name: 'GetAttributes',
		argc: 2,
		fn: async (c, _self, st) => {
			const [mask, pAttr] = [c.arg(1), c.arg(2)];
			if (pAttr === 0) return c.ret(E_POINTER);
			const a = ((await locAttributes(c, st.loc)) & mask) >>> 0;
			c.mem.writeU32(pAttr, a);
			c.ret(a === mask >>> 0 ? S_OK : S_FALSE);
		},
	},
	{
		name: 'Compare',
		argc: 3,
		fn: async (c, _self, st) => {
			const [psi, piOrder] = [c.arg(1), c.arg(3)];
			const other = await locOfItem(c, psi);
			if (other === null) return c.ret(E_INVALIDARG);
			const a = (await absoluteParsing(c, st.loc)).toLowerCase();
			const b = (await absoluteParsing(c, other)).toLowerCase();
			const order = a < b ? -1 : a > b ? 1 : 0;
			if (piOrder !== 0) c.mem.writeU32(piOrder, order >>> 0);
			c.ret(order === 0 ? S_OK : S_FALSE);
		},
	},
	// IShellItem2
	{ name: 'GetPropertyStore', argc: 3, fn: (c) => outNull(c, 3, E_NOTIMPL) },
	{ name: 'GetPropertyStoreWithCreateObject', argc: 4, fn: (c) => outNull(c, 4, E_NOTIMPL) },
	{ name: 'GetPropertyStoreForKeys', argc: 5, fn: (c) => outNull(c, 5, E_NOTIMPL) },
	{ name: 'GetPropertyDescriptionList', argc: 3, fn: (c) => outNull(c, 3, E_NOTIMPL) },
	{ name: 'Update', argc: 1, fn: (c) => c.ret(S_OK) },
	{
		name: 'GetProperty',
		argc: 2,
		fn: async (c, _self, st) => {
			const pv = c.arg(2);
			if (pv === 0) return c.ret(E_POINTER);
			c.mem.zero(pv, 16);
			const v = await itemProperty(c, st.loc, readPropKey(c, c.arg(1)));
			if (v === null) return c.ret(S_OK);
			c.mem.writeU16(pv, v.vt);
			if (v.str !== undefined) c.mem.writeU32(pv + 8, await taskStr(c, v.str));
			else if (v.num !== undefined) c.mem.writeU64(pv + 8, v.num);
			c.ret(S_OK);
		},
	},
	{ name: 'GetCLSID', argc: 2, fn: (c) => c.ret(hresultWin32(ERROR_NOT_FOUND)) },
	{ name: 'GetFileTime', argc: 2, fn: (c, _s, st) => itemTyped(c, st.loc, VT_FILETIME) },
	{ name: 'GetInt32', argc: 2, fn: (c) => c.ret(hresultWin32(ERROR_NOT_FOUND)) },
	{ name: 'GetString', argc: 2, fn: (c, _s, st) => itemTyped(c, st.loc, VT_LPWSTR) },
	{ name: 'GetUInt32', argc: 2, fn: (c) => c.ret(hresultWin32(ERROR_NOT_FOUND)) },
	{ name: 'GetUInt64', argc: 2, fn: (c, _s, st) => itemTyped(c, st.loc, VT_UI8) },
	{ name: 'GetBool', argc: 2, fn: (c) => c.ret(hresultWin32(ERROR_NOT_FOUND)) },
]);

function outNull(c: CoverageCall, slot: number, hr: number): void {
	if (c.arg(slot) !== 0) c.mem.writeU32(c.arg(slot), 0);
	c.ret(hr);
}

// IShellItem2::GetString/GetUInt64/GetFileTime(key, out)
async function itemTyped(c: CoverageCall, loc: Loc, vt: number): Promise<void> {
	const out = c.arg(2);
	if (out === 0) return c.ret(E_POINTER);
	const v = await itemProperty(c, loc, readPropKey(c, c.arg(1)));
	if (v === null || v.vt !== vt) return c.ret(hresultWin32(ERROR_NOT_FOUND));
	if (vt === VT_LPWSTR) c.mem.writeU32(out, await taskStr(c, v.str ?? ''));
	else c.mem.writeU64(out, v.num ?? 0n);
	c.ret(S_OK);
}

async function parentLoc(c: CoverageCall, loc: Loc): Promise<Loc | null> {
	const items = splitItems(loc.items);
	if (items.length === 0) return null;
	return locFromItems(c, concatBytes(items.slice(0, -1)));
}

// ---------------------------------------------------------------------------
// IShellItemArray, IEnumShellItems

interface ItemListState {
	locs: Loc[];
	pos: number;
}

const enumShellItems: ComClass<ItemListState> = new ComClass<ItemListState>(
	'Shell32EnumShellItems',
	[IID_IENUMSHELLITEMS],
	[
		{
			name: 'Next',
			argc: 3,
			fn: (c, _self, st) => {
				const [celt, rgelt, pFetched] = [c.arg(1), c.arg(2), c.arg(3)];
				let n = 0;
				while (n < celt && st.pos < st.locs.length) {
					c.mem.writeU32(rgelt + n * 4, shellItem.create(c, { loc: st.locs[st.pos++] }));
					n++;
				}
				if (pFetched !== 0) c.mem.writeU32(pFetched, n);
				c.ret(n === celt ? S_OK : S_FALSE);
			},
		},
		{
			name: 'Skip',
			argc: 1,
			fn: (c, _self, st) => {
				const want = c.arg(1);
				const n = Math.min(want, st.locs.length - st.pos);
				st.pos += n;
				c.ret(n === want ? S_OK : S_FALSE);
			},
		},
		{
			name: 'Reset',
			argc: 0,
			fn: (c, _self, st) => {
				st.pos = 0;
				c.ret(S_OK);
			},
		},
		{
			name: 'Clone',
			argc: 1,
			fn: (c, _self, st) => {
				if (c.arg(1) === 0) return c.ret(E_POINTER);
				c.mem.writeU32(c.arg(1), enumShellItems.create(c, { locs: st.locs, pos: st.pos }));
				c.ret(S_OK);
			},
		},
	]
);

const ITEMARRAY_IIDS = [IID_ISHELLITEMARRAY];
const shellItemArray: ComClass<ItemListState> = new ComClass<ItemListState>('Shell32ItemArray', ITEMARRAY_IIDS, [
	{
		name: 'BindToHandler',
		argc: 4,
		fn: async (c, _self, st) => {
			const [bhid, riid, ppv] = [c.arg(2), c.arg(3), c.arg(4)];
			if (ppv === 0) return c.ret(E_POINTER);
			c.mem.writeU32(ppv, 0);
			const id = iidAt(c, bhid);
			if (id === BHID_DATAOBJECT || id === BHID_SFUIOBJECT) {
				const parent = st.locs.length > 0 ? await parentLoc(c, st.locs[0]) : null;
				return c.ret(await uiObject(c, 0, parent ?? desktopLoc(), st.locs, iidAt(c, riid), ppv));
			}
			c.ret(MK_E_NOOBJECT);
		},
	},
	{ name: 'GetPropertyStore', argc: 3, fn: (c) => outNull(c, 3, E_NOTIMPL) },
	{ name: 'GetPropertyDescriptionList', argc: 3, fn: (c) => outNull(c, 3, E_NOTIMPL) },
	{
		name: 'GetAttributes',
		argc: 3,
		fn: async (c, _self, st) => {
			// SIATTRIBFLAGS_AND 1, SIATTRIBFLAGS_OR 2
			const [how, mask, pAttr] = [c.arg(1), c.arg(2), c.arg(3)];
			if (pAttr === 0) return c.ret(E_POINTER);
			let a = how === 2 ? 0 : 0xffff_ffff;
			for (const l of st.locs) a = how === 2 ? a | (await locAttributes(c, l)) : a & (await locAttributes(c, l));
			if (st.locs.length === 0) a = 0;
			a = (a & mask) >>> 0;
			c.mem.writeU32(pAttr, a);
			c.ret(a === mask >>> 0 ? S_OK : S_FALSE);
		},
	},
	{
		name: 'GetCount',
		argc: 1,
		fn: (c, _self, st) => {
			if (c.arg(1) === 0) return c.ret(E_POINTER);
			c.mem.writeU32(c.arg(1), st.locs.length);
			c.ret(S_OK);
		},
	},
	{
		name: 'GetItemAt',
		argc: 2,
		fn: (c, _self, st) => {
			const [i, pp] = [c.arg(1), c.arg(2)];
			if (pp === 0) return c.ret(E_POINTER);
			c.mem.writeU32(pp, 0);
			if (i >= st.locs.length) return c.ret(E_INVALIDARG);
			c.mem.writeU32(pp, shellItem.create(c, { loc: st.locs[i] }));
			c.ret(S_OK);
		},
	},
	{
		name: 'EnumItems',
		argc: 1,
		fn: (c, _self, st) => {
			if (c.arg(1) === 0) return c.ret(E_POINTER);
			c.mem.writeU32(c.arg(1), enumShellItems.create(c, { locs: st.locs, pos: 0 }));
			c.ret(S_OK);
		},
	},
]);

// ---------------------------------------------------------------------------
// IDataObject over a set of items: CF_HDROP and the Shell IDList Array (CIDA)

interface DataState {
	folder: Uint8Array;
	children: Uint8Array[];
	paths: string[];
	// formats added with SetData: format -> HGLOBAL owned by the object
	stored: Map<number, number>;
}

async function shellIdListFormat(c: CoverageCall): Promise<number> {
	return callWithStrings(c, 'user32.dll', 'RegisterClipboardFormatW', ['Shell IDList Array']);
}

async function globalWith(c: CoverageCall, bytes: Uint8Array): Promise<number> {
	// GMEM_MOVEABLE | GMEM_ZEROINIT
	const h = await c.callHle('kernel32.dll', 'GlobalAlloc', [0x42, bytes.length]);
	if (h === 0) return 0;
	const p = await c.callHle('kernel32.dll', 'GlobalLock', [h]);
	if (p !== 0) c.mem.writeBytes(p, bytes);
	await c.callHle('kernel32.dll', 'GlobalUnlock', [h]);
	return h;
}

// DROPFILES (pFiles 20, wide) followed by the NUL separated list
export function dropFilesBytes(paths: readonly string[]): Uint8Array {
	const text = `${paths.join('\0')}\0\0`;
	const b = new Uint8Array(20 + text.length * 2);
	const dv = new DataView(b.buffer);
	dv.setUint32(0, 20, true);
	dv.setUint32(16, 1, true);
	for (let i = 0; i < text.length; i++) dv.setUint16(20 + i * 2, text.charCodeAt(i), true);
	return b;
}

function cidaBytes(folder: Uint8Array, children: readonly Uint8Array[]): Uint8Array {
	const head = 4 + (children.length + 1) * 4;
	const parts = [folder, ...children];
	let total = head;
	const offsets: number[] = [];
	for (const p of parts) {
		offsets.push(total);
		total += p.length + 2;
	}
	const b = new Uint8Array(total);
	const dv = new DataView(b.buffer);
	dv.setUint32(0, children.length, true);
	parts.forEach((p, i) => {
		dv.setUint32(4 + i * 4, offsets[i], true);
		b.set(p, offsets[i]);
	});
	return b;
}

function parseDropFiles(c: CoverageCall, p: number): string[] {
	const pFiles = c.mem.readU32(p);
	const wide = c.mem.readU32(p + 16) !== 0;
	const out: string[] = [];
	let q = p + pFiles;
	for (let i = 0; i < 4096; i++) {
		const s = wide ? c.mem.readWString(q, 1024) : c.mem.readCString(q, 1024);
		if (!s) break;
		out.push(s);
		q += (s.length + 1) * (wide ? 2 : 1);
	}
	return out;
}

const DATAOBJECT_IIDS = [IID_IDATAOBJECT];

const dataObject: ComClass<DataState> = new ComClass<DataState>('Shell32DataObject', DATAOBJECT_IIDS, [
	{
		name: 'GetData',
		argc: 2,
		fn: async (c, self, st) => {
			const [fmt, med] = [c.arg(1), c.arg(2)];
			if (fmt === 0 || med === 0) return c.ret(E_INVALIDARG);
			const cf = c.mem.readU16(fmt);
			const tymed = c.mem.readU32(fmt + 16);
			if ((tymed & TYMED_HGLOBAL) === 0) return c.ret(DV_E_FORMATETC);
			let h = 0;
			let owner = 0;
			const stored = st.stored.get(cf);
			if (stored !== undefined) {
				// the receiver releases our reference instead of freeing our copy
				h = stored;
				owner = self;
				c.mem.writeU32(self + 4, c.mem.readU32(self + 4) + 1);
			} else if (cf === CF_HDROP && st.paths.length > 0) h = await globalWith(c, dropFilesBytes(st.paths));
			else if (cf === (await shellIdListFormat(c))) h = await globalWith(c, cidaBytes(st.folder, st.children));
			else return c.ret(DV_E_FORMATETC);
			c.mem.writeU32(med, TYMED_HGLOBAL);
			c.mem.writeU32(med + 4, h);
			c.mem.writeU32(med + 8, owner);
			c.ret(S_OK);
		},
	},
	{ name: 'GetDataHere', argc: 2, fn: (c) => c.ret(E_NOTIMPL) },
	{
		name: 'QueryGetData',
		argc: 1,
		fn: async (c, _self, st) => {
			const fmt = c.arg(1);
			if (fmt === 0) return c.ret(E_INVALIDARG);
			const cf = c.mem.readU16(fmt);
			if ((c.mem.readU32(fmt + 16) & TYMED_HGLOBAL) === 0) return c.ret(DV_E_FORMATETC);
			const ok =
				st.stored.has(cf) || (cf === CF_HDROP && st.paths.length > 0) || cf === (await shellIdListFormat(c));
			c.ret(ok ? S_OK : DV_E_FORMATETC);
		},
	},
	{
		name: 'GetCanonicalFormatEtc',
		argc: 2,
		fn: (c) => {
			const [pin, pout] = [c.arg(1), c.arg(2)];
			if (pout === 0) return c.ret(E_POINTER);
			if (pin !== 0) c.mem.copyBlock(pout, pin, 20);
			c.mem.writeU32(pout + 4, 0);
			c.ret(DATA_S_SAMEFORMATETC);
		},
	},
	{
		name: 'SetData',
		argc: 3,
		fn: async (c, _self, st) => {
			const [fmt, med, fRelease] = [c.arg(1), c.arg(2), c.arg(3)];
			if (fmt === 0 || med === 0) return c.ret(E_INVALIDARG);
			if (c.mem.readU32(med) !== TYMED_HGLOBAL) return c.ret(DV_E_FORMATETC);
			const cf = c.mem.readU16(fmt);
			let h = c.mem.readU32(med + 4);
			if (fRelease === 0) {
				// copy the caller's HGLOBAL: it stays theirs
				const size = await c.callHle('kernel32.dll', 'GlobalSize', [h]);
				const src = await c.callHle('kernel32.dll', 'GlobalLock', [h]);
				const bytes = src !== 0 ? c.mem.readBytes(src, size) : new Uint8Array(0);
				await c.callHle('kernel32.dll', 'GlobalUnlock', [h]);
				h = await globalWith(c, bytes);
			}
			const old = st.stored.get(cf);
			if (old !== undefined && old !== h) await c.callHle('kernel32.dll', 'GlobalFree', [old]);
			st.stored.set(cf, h);
			c.ret(S_OK);
		},
	},
	{ name: 'EnumFormatEtc', argc: 2, fn: (c) => outNull(c, 2, E_NOTIMPL) },
	{ name: 'DAdvise', argc: 4, fn: (c) => c.ret(OLE_E_ADVISENOTSUPPORTED) },
	{ name: 'DUnadvise', argc: 1, fn: (c) => c.ret(OLE_E_ADVISENOTSUPPORTED) },
	{ name: 'EnumDAdvise', argc: 1, fn: (c) => outNull(c, 1, OLE_E_ADVISENOTSUPPORTED) },
]);

function dataStateFor(folder: Loc, locs: readonly Loc[]): DataState {
	const children = locs.map((l) =>
		l.items.length >= folder.items.length ? l.items.subarray(folder.items.length) : l.items
	);
	return {
		folder: folder.items,
		children,
		paths: locs.map((l) => l.path).filter((p): p is string => p !== null),
		stored: new Map(),
	};
}

// paths named by any IDataObject: ours directly, others through CF_HDROP
async function dataObjectPaths(c: CoverageCall, pdo: number): Promise<string[] | null> {
	const mine = dataObject.stateOf(pdo);
	if (mine !== undefined) return mine.paths;
	const fmt = c.scratch(20 + 12);
	const med = fmt + 20;
	c.mem.writeU32(fmt, CF_HDROP);
	c.mem.writeU32(fmt + 8, 1); // DVASPECT_CONTENT
	c.mem.writeU32(fmt + 12, 0xffff_ffff);
	c.mem.writeU32(fmt + 16, TYMED_HGLOBAL);
	try {
		if ((await callComMethod(c, pdo, 3, [fmt, med])) !== 0) return null;
		const h = c.mem.readU32(med + 4);
		const p = await c.callHle('kernel32.dll', 'GlobalLock', [h]);
		const paths = p !== 0 ? parseDropFiles(c, p) : [];
		await c.callHle('kernel32.dll', 'GlobalUnlock', [h]);
		const unk = c.mem.readU32(med + 8);
		if (unk !== 0) await comRelease(c, unk);
		else await c.callHle('kernel32.dll', 'GlobalFree', [h]);
		return paths;
	} finally {
		c.mem.heapFree(fmt);
	}
}

// ---------------------------------------------------------------------------
// default context menu: Open and Delete on the items

interface MenuState {
	paths: string[];
	hwnd: number;
	first: number;
}

const MENU_VERBS: ReadonlyArray<{ verb: string; text: string; help: string }> = [
	{ verb: 'open', text: '&Open', help: 'Opens the selected items.' },
	{ verb: 'delete', text: '&Delete', help: 'Deletes the selected items.' },
];

async function runMenuVerb(c: CoverageCall, st: MenuState, verb: string, hwnd: number, show: number): Promise<number> {
	if (verb === 'open') {
		for (const p of st.paths) await shellExecute(c, hwnd, 'open', p, null, dirName(p), show || 1);
		return S_OK;
	}
	if (verb === 'delete') {
		const list = `${st.paths.join('\0')}\0`;
		const from = c.allocStr(list, true);
		const op = c.scratch(32);
		c.mem.writeU32(op, hwnd);
		c.mem.writeU32(op + 4, 3); // FO_DELETE
		c.mem.writeU32(op + 8, from);
		c.mem.writeU16(op + 16, 0x40); // FOF_ALLOWUNDO
		try {
			return (await c.callHle(SH, 'SHFileOperationW', [op])) === 0 ? S_OK : E_FAIL;
		} finally {
			c.mem.heapFree(op);
			c.mem.heapFree(from);
		}
	}
	return E_INVALIDARG;
}

const MENU_IIDS = [IID_ICONTEXTMENU, IID_ICONTEXTMENU2, IID_ICONTEXTMENU3];

const contextMenu: ComClass<MenuState> = new ComClass<MenuState>('Shell32ContextMenu', MENU_IIDS, [
	{
		name: 'QueryContextMenu',
		argc: 5,
		fn: async (c, _self, st) => {
			const [hmenu, index, first, last, flags] = [c.arg(1), c.arg(2), c.arg(3), c.arg(4), c.arg(5)];
			st.first = first;
			const verbs = (flags & 1) !== 0 ? MENU_VERBS.slice(0, 1) : MENU_VERBS; // CMF_DEFAULTONLY
			let n = 0;
			for (const v of verbs) {
				if (first + n > last) break;
				// MF_BYPOSITION | MF_STRING
				await callWithStrings(c, 'user32.dll', 'InsertMenuW', [hmenu, index + n, 0x400, first + n, v.text]);
				n++;
			}
			c.ret(n);
		},
	},
	{
		name: 'InvokeCommand',
		argc: 1,
		fn: async (c, _self, st) => {
			const pici = c.arg(1);
			if (pici === 0) return c.ret(E_INVALIDARG);
			const cb = c.mem.readU32(pici);
			const mask = c.mem.readU32(pici + 4);
			const lpVerb = c.mem.readU32(pici + 12);
			let verb: string | null = null;
			if (lpVerb < 0x1_0000) verb = MENU_VERBS[lpVerb]?.verb ?? null;
			else if ((mask & 0x4000) !== 0 && cb >= 44 && c.mem.readU32(pici + 40) !== 0)
				verb = c.mem.readWString(c.mem.readU32(pici + 40)); // CMIC_MASK_UNICODE: lpVerbW
			else verb = c.mem.readCString(lpVerb);
			if (verb === null) return c.ret(E_INVALIDARG);
			c.ret(
				await runMenuVerb(
					c,
					st,
					verb.toLowerCase(),
					c.mem.readU32(pici + 8) || st.hwnd,
					c.mem.readU32(pici + 24)
				)
			);
		},
	},
	{
		name: 'GetCommandString',
		argc: 5,
		fn: (c) => {
			const [id, type, psz, cch] = [c.arg(1), c.arg(2), c.arg(4), c.arg(5)];
			const v = MENU_VERBS[id];
			if (v === undefined) return c.ret(E_INVALIDARG);
			const wide = (type & 4) !== 0; // GCS_UNICODE
			const kind = type & 3;
			if (kind === 2) return c.ret(S_OK); // GCS_VALIDATE
			c.putStr(psz, kind === 1 ? v.help : v.verb, cch, wide);
			c.ret(S_OK);
		},
	},
	// IContextMenu2, IContextMenu3: the items are plain strings, nothing owner drawn
	{ name: 'HandleMenuMsg', argc: 3, fn: (c) => c.ret(S_OK) },
	{
		name: 'HandleMenuMsg2',
		argc: 4,
		fn: (c) => {
			if (c.arg(4) !== 0) c.mem.writeU32(c.arg(4), 0);
			c.ret(S_OK);
		},
	},
]);

// IShellFolder::GetUIObjectOf and the BHID_SFUIObject / BHID_DataObject handlers
async function uiObject(
	c: CoverageCall,
	hwnd: number,
	folder: Loc,
	locs: readonly Loc[],
	iid: string,
	ppv: number
): Promise<number> {
	if (iid === IID_IDATAOBJECT) {
		c.mem.writeU32(ppv, dataObject.create(c, dataStateFor(folder, locs)));
		return S_OK;
	}
	if (MENU_IIDS.includes(iid)) {
		const paths = locs.map((l) => l.path).filter((p): p is string => p !== null);
		c.mem.writeU32(ppv, contextMenu.create(c, { paths, hwnd, first: 0 }));
		return S_OK;
	}
	return E_NOINTERFACE;
}

// ---------------------------------------------------------------------------
// window property store (SHGetPropertyStoreForWindow): AppUserModelID and friends

interface PropEntry {
	key: Uint8Array;
	vt: number;
	raw: Uint8Array;
	str?: string;
}

const windowProps = new Map<number, Map<string, PropEntry>>();

const propsOf = (hwnd: number): Map<string, PropEntry> => {
	let m = windowProps.get(hwnd);
	if (!m) windowProps.set(hwnd, (m = new Map()));
	return m;
};

const propertyStore: ComClass<{ hwnd: number }> = new ComClass<{ hwnd: number }>(
	'Shell32WindowProps',
	[IID_IPROPERTYSTORE],
	[
		{
			name: 'GetCount',
			argc: 1,
			fn: (c, _self, st) => {
				if (c.arg(1) === 0) return c.ret(E_POINTER);
				c.mem.writeU32(c.arg(1), propsOf(st.hwnd).size);
				c.ret(S_OK);
			},
		},
		{
			name: 'GetAt',
			argc: 2,
			fn: (c, _self, st) => {
				const [i, pkey] = [c.arg(1), c.arg(2)];
				if (pkey === 0) return c.ret(E_POINTER);
				const e = [...propsOf(st.hwnd).values()][i];
				if (e === undefined) return c.ret(E_INVALIDARG);
				c.mem.writeBytes(pkey, e.key);
				c.ret(S_OK);
			},
		},
		{
			name: 'GetValue',
			argc: 2,
			fn: async (c, _self, st) => {
				const [pkey, pv] = [c.arg(1), c.arg(2)];
				if (pkey === 0 || pv === 0) return c.ret(E_POINTER);
				c.mem.zero(pv, 16);
				const e = propsOf(st.hwnd).get(readPropKey(c, pkey));
				if (e === undefined) return c.ret(S_OK);
				c.mem.writeU16(pv, e.vt);
				if (e.vt === VT_LPWSTR) c.mem.writeU32(pv + 8, await taskStr(c, e.str ?? ''));
				else if (e.vt === VT_CLSID) {
					const g = await c.callHle('ole32.dll', 'CoTaskMemAlloc', [16]);
					if (g !== 0) c.mem.writeBytes(g, e.raw.subarray(0, 16));
					c.mem.writeU32(pv + 8, g);
				} else c.mem.writeBytes(pv + 8, e.raw.subarray(0, 8));
				c.ret(S_OK);
			},
		},
		{
			name: 'SetValue',
			argc: 2,
			fn: (c, _self, st) => {
				const [pkey, pv] = [c.arg(1), c.arg(2)];
				if (pkey === 0 || pv === 0) return c.ret(E_POINTER);
				const key = readPropKey(c, pkey);
				const vt = c.mem.readU16(pv);
				const props = propsOf(st.hwnd);
				if (vt === VT_EMPTY) {
					props.delete(key);
					return c.ret(S_OK);
				}
				const entry: PropEntry = { key: c.mem.readBytes(pkey, 20), vt, raw: c.mem.readBytes(pv + 8, 8) };
				const ptr = c.mem.readU32(pv + 8);
				if (vt === VT_LPWSTR || vt === VT_BSTR) {
					entry.vt = VT_LPWSTR;
					entry.str = ptr !== 0 ? c.mem.readWString(ptr) : '';
				} else if (vt === VT_CLSID) entry.raw = ptr !== 0 ? c.mem.readBytes(ptr, 16) : new Uint8Array(16);
				props.set(key, entry);
				c.ret(S_OK);
			},
		},
		{ name: 'Commit', argc: 0, fn: (c) => c.ret(S_OK) },
	]
);

// ---------------------------------------------------------------------------
// SHCreateDefClassObject's class factory over a guest creator callback

interface FactoryState {
	create: number;
	pcRefDll: number;
	riidInst: string | null;
}

const defClassFactory: ComClass<FactoryState> = new ComClass<FactoryState>(
	'Shell32DefClassFactory',
	[IID_ICLASSFACTORY],
	[
		{
			name: 'CreateInstance',
			argc: 3,
			fn: async (c, _self, st) => {
				const [outer, riid, ppv] = [c.arg(1), c.arg(2), c.arg(3)];
				if (ppv === 0) return c.ret(E_POINTER);
				c.mem.writeU32(ppv, 0);
				if (outer !== 0) return c.ret(CLASS_E_NOAGGREGATION);
				const iid = iidAt(c, riid);
				if (st.riidInst !== null && iid !== st.riidInst && iid !== IID_IUNKNOWN) return c.ret(E_NOINTERFACE);
				c.ret(await c.callGuest(st.create, [outer, riid, ppv]));
			},
		},
		{
			name: 'LockServer',
			argc: 1,
			fn: (c, _self, st) => {
				if (st.pcRefDll !== 0)
					c.mem.writeU32(st.pcRefDll, (c.mem.readU32(st.pcRefDll) + (c.arg(1) ? 1 : -1)) >>> 0);
				c.ret(S_OK);
			},
		},
	]
);
defClassFactory.onFinalRelease = (c, _self, st) => {
	if (st.pcRefDll !== 0) c.mem.writeU32(st.pcRefDll, (c.mem.readU32(st.pcRefDll) - 1) >>> 0);
};

// ---------------------------------------------------------------------------
// associations

const PROGRAM_EXTS = new Set(['.exe', '.com', '.bat', '.cmd', '.pif']);

// the open command of an extension: HKCR\.ext -> ProgID -> shell\<default verb>\command
function assocCommand(c: CoverageCall, ext: string, verb?: string): { progid: string; command: string } | null {
	const progid = classesString(c, ext);
	const keys = progid ? [progid, ext] : [ext];
	for (const k of keys) {
		const v = verb ?? (classesString(c, `${k}\\shell`) || 'open');
		const command = classesString(c, `${k}\\shell\\${v}\\command`);
		if (command) return { progid: k, command };
	}
	return null;
}

async function searchProgram(c: CoverageCall, name: string): Promise<string | null> {
	if (isAbsolute(name)) return (await statPath(c, name)) !== null ? c.fullPath(name) : null;
	const buf = c.scratch(MAX_PATH * 2);
	try {
		const n = await callWithStrings(c, 'kernel32.dll', 'SearchPathW', [null, name, '.exe', MAX_PATH, buf, 0]);
		return n > 0 && n < MAX_PATH ? c.mem.readWString(buf, MAX_PATH) : null;
	} finally {
		c.mem.heapFree(buf);
	}
}

// the program a command line starts: quoted, or the shortest existing prefix of an unquoted one
async function programOfCommand(
	c: CoverageCall,
	command: string,
	file: string
): Promise<{ exe: string; rest: string } | null> {
	const cmd = expandEnv(c, command).trim();
	if (cmd.startsWith('"')) {
		const end = cmd.indexOf('"', 1);
		const head = end < 0 ? cmd.slice(1) : cmd.slice(1, end);
		const rest = end < 0 ? '' : cmd.slice(end + 1).trim();
		const exe = head === '%1' || head === '%L' ? file : head;
		return { exe: (await searchProgram(c, exe)) ?? exe, rest };
	}
	const words = cmd.split(' ');
	for (let i = 1; i <= words.length; i++) {
		const head = words.slice(0, i).join(' ');
		const found = await searchProgram(c, head);
		if (found !== null) return { exe: found, rest: words.slice(i).join(' ') };
	}
	if (!words[0]) return null;
	return { exe: words[0], rest: words.slice(1).join(' ') };
}

// FindExecutable: the program that opens file (itself for programs)
async function findExecutable(c: CoverageCall, file: string, dir: string): Promise<{ code: number; exe: string }> {
	if (!file) return { code: SE_ERR_FNF, exe: '' };
	let full = isAbsolute(file) ? file : '';
	if (!full) {
		const base = dir || c.host.currentDir || 'C:\\';
		full = joinPath(base, file);
		if ((await statPath(c, full)) === null) full = (await searchProgram(c, file)) ?? full;
	}
	full = c.fullPath(full);
	if ((await statPath(c, full)) === null) return { code: SE_ERR_FNF, exe: '' };
	const ext = extOf(full);
	if (PROGRAM_EXTS.has(ext)) return { code: FIND_EXECUTABLE_OK, exe: full };
	const a = ext ? assocCommand(c, ext) : null;
	if (a === null) return { code: SE_ERR_NOASSOC, exe: '' };
	const prog = await programOfCommand(c, a.command, full);
	if (prog === null) return { code: SE_ERR_NOASSOC, exe: '' };
	return { code: FIND_EXECUTABLE_OK, exe: prog.exe };
}

interface AssocHandler {
	ext: string;
	progid: string;
	command: string;
	exe: string;
	recommended: boolean;
}

const assocHandler: ComClass<AssocHandler> = new ComClass<AssocHandler>(
	'Shell32AssocHandler',
	[IID_IASSOCHANDLER],
	[
		{
			name: 'GetName',
			argc: 1,
			fn: async (c, _self, st) => {
				if (c.arg(1) === 0) return c.ret(E_POINTER);
				c.mem.writeU32(c.arg(1), await taskStr(c, st.exe));
				c.ret(S_OK);
			},
		},
		{
			name: 'GetUIName',
			argc: 1,
			fn: async (c, _self, st) => {
				if (c.arg(1) === 0) return c.ret(E_POINTER);
				const friendly =
					classesString(c, `Applications\\${baseName(st.exe)}`, 'FriendlyAppName') ||
					classesString(c, st.progid) ||
					baseName(st.exe).replace(/\.[^.]*$/, '');
				c.mem.writeU32(c.arg(1), await taskStr(c, friendly));
				c.ret(S_OK);
			},
		},
		{
			name: 'GetIconLocation',
			argc: 2,
			fn: async (c, _self, st) => {
				const [pp, pIndex] = [c.arg(1), c.arg(2)];
				if (pp === 0 || pIndex === 0) return c.ret(E_POINTER);
				c.mem.writeU32(pp, await taskStr(c, st.exe));
				c.mem.writeU32(pIndex, 0);
				c.ret(S_OK);
			},
		},
		{ name: 'IsRecommended', argc: 0, fn: (c, _self, st) => c.ret(st.recommended ? S_OK : S_FALSE) },
		{
			name: 'MakeDefault',
			argc: 1,
			fn: (c, _self, st) => {
				registry(c).setValue(`HKCR\\${st.ext}`, '', { type: RegValueType.REG_SZ, data: st.progid });
				c.ret(S_OK);
			},
		},
		{
			name: 'Invoke',
			argc: 1,
			fn: async (c, _self, st) => {
				const paths = await dataObjectPaths(c, c.arg(1));
				if (paths === null) return c.ret(E_INVALIDARG);
				for (const p of paths) {
					const args = expandEnv(c, st.command)
						.replace(/"?%[1L]"?/g, `"${p}"`)
						.replace(/%\*/g, '');
					const prog = await programOfCommand(c, args, p);
					if (prog !== null) await shellExecute(c, 0, 'open', prog.exe, prog.rest || null, dirName(p), 1);
				}
				c.ret(S_OK);
			},
		},
		{ name: 'CreateInvoker', argc: 2, fn: (c) => outNull(c, 2, E_NOTIMPL) },
	]
);

interface AssocEnumState {
	handlers: AssocHandler[];
	pos: number;
}

const enumAssocHandlers: ComClass<AssocEnumState> = new ComClass<AssocEnumState>(
	'Shell32EnumAssocHandlers',
	[IID_IENUMASSOCHANDLERS],
	[
		{
			name: 'Next',
			argc: 3,
			fn: (c, _self, st) => {
				const [celt, rgelt, pFetched] = [c.arg(1), c.arg(2), c.arg(3)];
				let n = 0;
				while (n < celt && st.pos < st.handlers.length) {
					c.mem.writeU32(rgelt + n * 4, assocHandler.create(c, st.handlers[st.pos++]));
					n++;
				}
				if (pFetched !== 0) c.mem.writeU32(pFetched, n);
				c.ret(n === celt ? S_OK : S_FALSE);
			},
		},
	]
);

async function handlersFor(c: CoverageCall, ext: string, recommendedOnly: boolean): Promise<AssocHandler[]> {
	const out: AssocHandler[] = [];
	const seen = new Set<string>();
	const def0 = classesString(c, ext);
	const progids = [def0, ...classesValueNames(c, `${ext}\\OpenWithProgids`)].filter(Boolean);
	for (const progid of progids) {
		const command = classesString(
			c,
			`${progid}\\shell\\${classesString(c, `${progid}\\shell`) || 'open'}\\command`
		);
		if (!command) continue;
		const prog = await programOfCommand(c, command, '');
		if (prog === null || seen.has(prog.exe.toLowerCase())) continue;
		seen.add(prog.exe.toLowerCase());
		out.push({ ext, progid, command, exe: prog.exe, recommended: true });
	}
	if (!recommendedOnly) {
		for (const name of classesValueNames(c, `${ext}\\OpenWithList`)) {
			const command = classesString(c, `Applications\\${name}\\shell\\open\\command`) || `"${name}" "%1"`;
			const prog = await programOfCommand(c, command, '');
			if (prog === null || seen.has(prog.exe.toLowerCase())) continue;
			seen.add(prog.exe.toLowerCase());
			out.push({ ext, progid: `Applications\\${name}`, command, exe: prog.exe, recommended: false });
		}
	}
	return out;
}

// ---------------------------------------------------------------------------
// shell items and folders

// the folder location behind an IShellFolder (ours) or null for the desktop
function folderLocOf(c: CoverageCall, psf: number): Loc | null | undefined {
	if (psf === 0) return null;
	return shellFolder.stateOf(psf)?.loc;
}

// SHBindToParent and SHBindToFolderIDListParent(Ex)
async function bindToParent(
	c: CoverageCall,
	root: Loc,
	pidl: number,
	riid: number,
	ppv: number,
	ppidlLast: number
): Promise<number> {
	if (ppv === 0) return E_POINTER;
	c.mem.writeU32(ppv, 0);
	if (ppidlLast !== 0) c.mem.writeU32(ppidlLast, 0);
	if (pidl === 0) return E_INVALIDARG;
	const items = readItems(c, pidl);
	const parentItems = concatBytes([root.items, ...items.slice(0, -1)]);
	const parent = items.length <= 1 ? root : await locFromItems(c, parentItems);
	if (parent === null) return E_INVALIDARG;
	const hr = handOut(c, shellFolder, FOLDER_IIDS, { loc: parent }, riid, ppv);
	if (hr === S_OK && ppidlLast !== 0) {
		const lastLen = items.length > 0 ? items[items.length - 1].length : 0;
		c.mem.writeU32(ppidlLast, (pidl + pidlByteLength(c, pidl) - lastLen) >>> 0);
	}
	return hr;
}

def(SH, 'SHBindToParent', 4, async (c) => {
	c.ret(await bindToParent(c, desktopLoc(), c.arg(0), c.arg(1), c.arg(2), c.arg(3)));
});

def(SH, 'SHBindToFolderIDListParent', 5, async (c) => {
	const root = folderLocOf(c, c.arg(0));
	if (root === undefined) return c.ret(E_INVALIDARG);
	c.ret(await bindToParent(c, root ?? desktopLoc(), c.arg(1), c.arg(2), c.arg(3), c.arg(4)));
});

def(SH, 'SHBindToFolderIDListParentEx', 6, async (c) => {
	const root = folderLocOf(c, c.arg(0));
	if (root === undefined) return c.ret(E_INVALIDARG);
	c.ret(await bindToParent(c, root ?? desktopLoc(), c.arg(1), c.arg(3), c.arg(4), c.arg(5)));
});

async function locFromParsingName(c: CoverageCall, name: string): Promise<Loc | null> {
	const r = await parseInFolder(c, desktopLoc(), name);
	return r === null ? null : r.loc;
}

def(SH, 'SHCreateItemFromParsingName', 4, async (c) => {
	const [psz, riid, ppv] = [c.arg(0), c.arg(2), c.arg(3)];
	if (ppv === 0) return c.ret(E_POINTER);
	c.mem.writeU32(ppv, 0);
	if (psz === 0) return c.ret(E_INVALIDARG);
	const loc = await locFromParsingName(c, c.mem.readWString(psz));
	if (loc === null) return c.ret(hresultWin32(ERROR_FILE_NOT_FOUND));
	c.ret(await itemFromLoc(c, loc, riid, ppv));
});

def(SH, 'SHCreateItemFromIDList', 3, async (c) => {
	const [pidl, riid, ppv] = [c.arg(0), c.arg(1), c.arg(2)];
	if (ppv === 0) return c.ret(E_POINTER);
	c.mem.writeU32(ppv, 0);
	const loc = await decodePidl(c, pidl);
	if (loc === null) return c.ret(E_INVALIDARG);
	c.ret(await itemFromLoc(c, loc, riid, ppv));
});

def(SH, 'SHCreateShellItem', 4, async (c) => {
	const [pidlParent, psfParent, pidl, ppsi] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (ppsi === 0) return c.ret(E_POINTER);
	c.mem.writeU32(ppsi, 0);
	if (pidl === 0) return c.ret(E_INVALIDARG);
	let base: Uint8Array = new Uint8Array(0);
	if (pidlParent !== 0) base = concatBytes(readItems(c, pidlParent));
	else if (psfParent !== 0) {
		const f = folderLocOf(c, psfParent);
		if (!f) return c.ret(E_INVALIDARG);
		base = f.items;
	}
	const loc =
		base.length === 0 && pidlParent === 0
			? await decodePidl(c, pidl)
			: await locFromItems(c, concatBytes([base, ...readItems(c, pidl)]));
	if (loc === null) return c.ret(E_INVALIDARG);
	c.mem.writeU32(ppsi, shellItem.create(c, { loc }));
	c.ret(S_OK);
});

// the absolute items behind any object: our items and folders, or IPersistIDList / IPersistFolder2
async function itemsOfObject(c: CoverageCall, punk: number): Promise<Uint8Array | null> {
	if (punk === 0) return null;
	const mine = shellItem.stateOf(punk) ?? shellFolder.stateOf(punk);
	if (mine !== undefined) return mine.loc.items;
	for (const iid of [IID_IPERSISTIDLIST, IID_IPERSISTFOLDER2]) {
		const obj = await comQi(c, punk, iid);
		if (obj === 0) continue;
		const out = c.scratch(4);
		try {
			if ((await callComMethod(c, obj, 5, [out])) === 0) {
				const p = c.mem.readU32(out);
				const items = concatBytes(readItems(c, p));
				await c.callHle('ole32.dll', 'CoTaskMemFree', [p]);
				return items;
			}
		} finally {
			c.mem.heapFree(out);
			await comRelease(c, obj);
		}
	}
	return null;
}

def(SH, 'SHGetIDListFromObject', 2, async (c) => {
	const [punk, ppidl] = [c.arg(0), c.arg(1)];
	if (ppidl === 0) return c.ret(E_POINTER);
	c.mem.writeU32(ppidl, 0);
	const items = await itemsOfObject(c, punk);
	if (items === null) return c.ret(punk === 0 ? E_INVALIDARG : E_NOINTERFACE);
	const loc = await locFromItems(c, items);
	c.mem.writeU32(ppidl, await newPidl(c, items, loc?.path ?? null));
	c.ret(S_OK);
});

def(SH, 'SHGetItemFromObject', 3, async (c) => {
	const [punk, riid, ppv] = [c.arg(0), c.arg(1), c.arg(2)];
	if (ppv === 0) return c.ret(E_POINTER);
	c.mem.writeU32(ppv, 0);
	const items = await itemsOfObject(c, punk);
	const loc = items !== null ? await locFromItems(c, items) : null;
	if (loc === null) return c.ret(E_NOINTERFACE);
	c.ret(await itemFromLoc(c, loc, riid, ppv));
});

def(SH, 'SHGetNameFromIDList', 3, async (c) => {
	const [pidl, sigdn, pp] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pp === 0) return c.ret(E_POINTER);
	c.mem.writeU32(pp, 0);
	const loc = await decodePidl(c, pidl);
	if (loc === null) return c.ret(E_INVALIDARG);
	const name = await sigdnName(c, loc, sigdn);
	if (name === null) return c.ret(E_INVALIDARG);
	c.mem.writeU32(pp, await taskStr(c, name));
	c.ret(S_OK);
});

def(SH, 'SHCreateShellItemArrayFromShellItem', 3, async (c) => {
	const [psi, riid, ppv] = [c.arg(0), c.arg(1), c.arg(2)];
	if (ppv === 0) return c.ret(E_POINTER);
	c.mem.writeU32(ppv, 0);
	const loc = await locOfItem(c, psi);
	if (loc === null) return c.ret(E_INVALIDARG);
	c.ret(handOut(c, shellItemArray, ITEMARRAY_IIDS, { locs: [loc], pos: 0 }, riid, ppv));
});

async function locsOfDataObject(c: CoverageCall, pdo: number): Promise<Loc[] | null> {
	const paths = await dataObjectPaths(c, pdo);
	if (paths === null) return null;
	const out: Loc[] = [];
	for (const p of paths) {
		const l = await locForPath(c, p);
		if (l !== null) out.push(l);
	}
	return out;
}

def(SH, 'SHCreateShellItemArrayFromDataObject', 3, async (c) => {
	const [pdo, riid, ppv] = [c.arg(0), c.arg(1), c.arg(2)];
	if (ppv === 0) return c.ret(E_POINTER);
	c.mem.writeU32(ppv, 0);
	const locs = pdo !== 0 ? await locsOfDataObject(c, pdo) : null;
	if (locs === null || locs.length === 0) return c.ret(E_FAIL);
	c.ret(handOut(c, shellItemArray, ITEMARRAY_IIDS, { locs, pos: 0 }, riid, ppv));
});

def(SH, 'SHGetItemFromDataObject', 4, async (c) => {
	const [pdo, flags, riid, ppv] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (ppv === 0) return c.ret(E_POINTER);
	c.mem.writeU32(ppv, 0);
	const locs = pdo !== 0 ? await locsOfDataObject(c, pdo) : null;
	if (locs === null || locs.length === 0) return c.ret(E_FAIL);
	if ((flags & 8) !== 0 && locs.length !== 1) return c.ret(E_FAIL); // DOGIF_ONLY_IF_ONE
	c.ret(await itemFromLoc(c, locs[0], riid, ppv));
});

async function createDataObject(
	c: CoverageCall,
	pidlFolder: number,
	cidl: number,
	apidl: number
): Promise<number | null> {
	const folder = pidlFolder !== 0 ? await decodePidl(c, pidlFolder) : desktopLoc();
	if (folder === null) return null;
	const locs = await childLocs(c, folder, cidl, apidl);
	if (locs === null) return null;
	return dataObject.create(c, dataStateFor(folder, locs));
}

def(SH, 'SHCreateDataObject', 6, async (c) => {
	const [pidlFolder, cidl, apidl, riid, ppv] = [c.arg(0), c.arg(1), c.arg(2), c.arg(4), c.arg(5)];
	if (ppv === 0) return c.ret(E_POINTER);
	c.mem.writeU32(ppv, 0);
	const iid = iidAt(c, riid);
	if (iid !== IID_IUNKNOWN && iid !== IID_IDATAOBJECT) return c.ret(E_NOINTERFACE);
	const obj = await createDataObject(c, pidlFolder, cidl, apidl);
	if (obj === null) return c.ret(E_INVALIDARG);
	c.mem.writeU32(ppv, obj);
	c.ret(S_OK);
});

def(SH, 'CIDLData_CreateFromIDArray', 4, async (c) => {
	const [pidlFolder, cidl, apidl, ppdo] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (ppdo === 0) return c.ret(E_POINTER);
	c.mem.writeU32(ppdo, 0);
	const obj = await createDataObject(c, pidlFolder, cidl, apidl);
	if (obj === null) return c.ret(E_INVALIDARG);
	c.mem.writeU32(ppdo, obj);
	c.ret(S_OK);
});

def(SH, 'SHCreateDefaultContextMenu', 3, async (c) => {
	const [pdcm, riid, ppv] = [c.arg(0), c.arg(1), c.arg(2)];
	if (ppv === 0) return c.ret(E_POINTER);
	c.mem.writeU32(ppv, 0);
	if (pdcm === 0) return c.ret(E_INVALIDARG);
	// DEFCONTEXTMENU: hwnd, pcmcb, pidlFolder, psf, cidl, apidl, ...
	const hwnd = c.mem.readU32(pdcm);
	const pidlFolder = c.mem.readU32(pdcm + 8);
	const psf = c.mem.readU32(pdcm + 12);
	const cidl = c.mem.readU32(pdcm + 16);
	const apidl = c.mem.readU32(pdcm + 20);
	const folder = folderLocOf(c, psf) ?? (pidlFolder !== 0 ? await decodePidl(c, pidlFolder) : desktopLoc());
	if (folder === null) return c.ret(E_INVALIDARG);
	const locs = await childLocs(c, folder, cidl, apidl);
	if (locs === null) return c.ret(E_INVALIDARG);
	const paths = locs.map((l) => l.path).filter((p): p is string => p !== null);
	c.ret(handOut(c, contextMenu, MENU_IIDS, { paths, hwnd, first: 0 }, riid, ppv));
});

def(SH, 'SHAssocEnumHandlers', 3, async (c) => {
	const [pszExtra, filter, ppEnum] = [c.arg(0), c.arg(1), c.arg(2)];
	if (ppEnum === 0) return c.ret(E_POINTER);
	c.mem.writeU32(ppEnum, 0);
	if (pszExtra === 0) return c.ret(E_INVALIDARG);
	const ext = c.mem.readWString(pszExtra).toLowerCase();
	const handlers = await handlersFor(c, ext, (filter & 1) !== 0); // ASSOC_FILTER_RECOMMENDED
	c.mem.writeU32(ppEnum, enumAssocHandlers.create(c, { handlers, pos: 0 }));
	c.ret(S_OK);
});

def(SH, 'SHOpenFolderAndSelectItems', 4, async (c) => {
	const [pidlFolder, cidl, apidl] = [c.arg(0), c.arg(1), c.arg(2)];
	const folder = await decodePidl(c, pidlFolder);
	if (folder === null) return c.ret(E_INVALIDARG);
	if (cidl > 0) {
		const first = await childLoc(c, folder, c.mem.readU32(apidl));
		const target = first?.path ?? null;
		if (target !== null) {
			// the documented command line form of the same request
			await shellExecute(c, 0, 'open', 'explorer.exe', `/select,"${target}"`, null, 1);
			return c.ret(S_OK);
		}
	}
	const where = await absoluteParsing(c, folder);
	await shellExecute(c, 0, 'open', where, null, null, 1);
	c.ret(S_OK);
});

def(SH, 'SHGetPropertyStoreForWindow', 3, (c) => {
	const [hwnd, riid, ppv] = [c.arg(0), c.arg(1), c.arg(2)];
	if (ppv === 0) return c.ret(E_POINTER);
	c.mem.writeU32(ppv, 0);
	if (hwnd === 0 || !c.host.windows.has(hwnd)) return c.ret(E_INVALIDARG);
	c.ret(handOut(c, propertyStore, [IID_IPROPERTYSTORE], { hwnd }, riid, ppv));
});

// ---------------------------------------------------------------------------
// PIDL ordinals

def(SH, 'ILGetNext', 1, (c) => {
	const p = c.arg(0);
	if (p === 0) return c.ret(0);
	const cb = c.mem.readU16(p);
	c.ret(cb === 0 ? 0 : (p + cb) >>> 0);
});

// the case-insensitive identity of one item, for ILFindChild
async function itemKey(c: CoverageCall, it: Uint8Array): Promise<string> {
	const loc = await decodeItems(c, [it]);
	if (loc !== null) return (loc.path !== null ? baseName(loc.path) : loc.virt).toLowerCase();
	return Array.from(it, (b) => b.toString(16)).join('');
}

def(SH, 'ILFindChild', 2, async (c) => {
	const [parent, child] = [c.arg(0), c.arg(1)];
	if (parent === 0 || child === 0) return c.ret(0);
	const a = readItems(c, parent);
	const b = readItems(c, child);
	if (a.length === 0) return c.ret(child);
	if (b.length < a.length) return c.ret(0);
	let off = 0;
	for (let i = 0; i < a.length; i++) {
		if ((await itemKey(c, a[i])) !== (await itemKey(c, b[i]))) return c.ret(0);
		off += b[i].length;
	}
	c.ret((child + off) >>> 0);
});

def(SH, 'ILGetDisplayName', 2, async (c) => {
	const [pidl, out] = [c.arg(0), c.arg(1)];
	const loc = await decodePidl(c, pidl);
	if (loc === null || out === 0) return c.ret(0);
	c.putStr(out, await absoluteParsing(c, loc), MAX_PATH, unicodeOs(c));
	c.ret(1);
});

defForward(SH, 'ILGlobalClone', SH, 'ILClone');
defForward(SH, 'ILGlobalFree', SH, 'ILFree');

def(SH, 'ILLoadFromStream', 2, async (c) => {
	const [stm, ppidl] = [c.arg(0), c.arg(1)];
	if (stm === 0 || ppidl === 0) return c.ret(E_INVALIDARG);
	c.mem.writeU32(ppidl, 0);
	const buf = c.scratch(8);
	try {
		if ((await callComMethod(c, stm, 3, [buf, 2, buf + 4])) !== 0 || c.mem.readU32(buf + 4) !== 2)
			return c.ret(E_FAIL);
		const len = c.mem.readU16(buf);
		if (len === 0) return c.ret(S_OK);
		const p = await c.callHle('ole32.dll', 'CoTaskMemAlloc', [len + 2]);
		if (p === 0) return c.ret(E_FAIL);
		c.mem.zero(p, len + 2);
		if ((await callComMethod(c, stm, 3, [p, len, buf + 4])) !== 0 || c.mem.readU32(buf + 4) !== len) {
			await c.callHle('ole32.dll', 'CoTaskMemFree', [p]);
			return c.ret(E_FAIL);
		}
		c.mem.writeU32(ppidl, p);
		c.ret(S_OK);
	} finally {
		c.mem.heapFree(buf);
	}
});

def(SH, 'ILSaveToStream', 2, async (c) => {
	const [stm, pidl] = [c.arg(0), c.arg(1)];
	if (stm === 0) return c.ret(E_INVALIDARG);
	// the length counts the terminator, the way ILGetSize does
	const len = pidl !== 0 ? pidlByteLength(c, pidl) + 2 : 0;
	const buf = c.scratch(4);
	try {
		c.mem.writeU16(buf, len);
		if ((await callComMethod(c, stm, 4, [buf, 2, 0])) !== 0) return c.ret(E_FAIL);
		if (len > 0 && (await callComMethod(c, stm, 4, [pidl, len, 0])) !== 0) return c.ret(E_FAIL);
		c.ret(S_OK);
	} finally {
		c.mem.heapFree(buf);
	}
});

def(SH, 'SHGetRealIDL', 3, async (c) => {
	const [, simple, pp] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pp === 0) return c.ret(E_POINTER);
	const items = concatBytes(readItems(c, simple));
	c.mem.writeU32(pp, await newPidl(c, items));
	c.ret(S_OK);
});

// system image list index: folders 3, files 0, as SHGetFileInfo answers
def(SH, 'SHMapIDListToImageListIndexAsync', 9, async (c) => {
	const [pidl, piIndex, piSel] = [c.arg(2), c.arg(7), c.arg(8)];
	const loc = await decodePidl(c, pidl);
	const idx = loc !== null && (await isFolderLoc(c, loc)) ? 3 : 0;
	if (piIndex !== 0) c.mem.writeU32(piIndex, idx);
	if (piSel !== 0) c.mem.writeU32(piSel, idx === 3 ? 4 : idx);
	c.ret(S_OK);
});

// ---------------------------------------------------------------------------
// TCHAR path ordinals: W on NT, A on 9x

function tcharForward(name: string, argc: number, dll: string, stem: string): void {
	def(SH, name, argc, (c) => c.tailCall(dll, `${stem}${unicodeOs(c) ? 'W' : 'A'}`));
}

const SHLWAPI = 'shlwapi.dll';
tcharForward('PathIsRoot', 1, SHLWAPI, 'PathIsRoot');
tcharForward('PathBuildRoot', 2, SHLWAPI, 'PathBuildRoot');
tcharForward('PathFindExtension', 1, SHLWAPI, 'PathFindExtension');
tcharForward('PathAddBackslash', 1, SHLWAPI, 'PathAddBackslash');
tcharForward('PathRemoveBlanks', 1, SHLWAPI, 'PathRemoveBlanks');
tcharForward('PathRemoveFileSpec', 1, SHLWAPI, 'PathRemoveFileSpec');
tcharForward('PathAppend', 2, SHLWAPI, 'PathAppend');
tcharForward('PathCombine', 3, SHLWAPI, 'PathCombine');
tcharForward('PathIsUNC', 1, SHLWAPI, 'PathIsUNC');
tcharForward('PathIsRelative', 1, SHLWAPI, 'PathIsRelative');
tcharForward('PathFileExists', 1, SHLWAPI, 'PathFileExists');
tcharForward('PathQuoteSpaces', 1, SHLWAPI, 'PathQuoteSpaces');
tcharForward('PathUnquoteSpaces', 1, SHLWAPI, 'PathUnquoteSpaces');
tcharForward('PathGetDriveNumber', 1, SHLWAPI, 'PathGetDriveNumber');
tcharForward('PathIsDirectory', 1, SHLWAPI, 'PathIsDirectory');
tcharForward('PathRemoveArgs', 1, SHLWAPI, 'PathRemoveArgs');
tcharForward('PathSetDlgItemPath', 3, SHLWAPI, 'PathSetDlgItemPath');
tcharForward('SHGetSpecialFolderPath', 4, SH, 'SHGetSpecialFolderPath');
tcharForward('Win32CreateDirectory', 2, 'kernel32.dll', 'CreateDirectory');
tcharForward('SHWinHelp', 4, 'user32.dll', 'WinHelp');

// an in-place TCHAR path argument
function tcharPath(c: CoverageCall, i: number): { p: number; s: string; wide: boolean; put: (v: string) => void } {
	const p = c.arg(i);
	const wide = unicodeOs(c);
	const s = c.str(p, wide);
	return { p, s, wide, put: (v: string) => c.putStr(p, v, MAX_PATH, wide) };
}

def(SH, 'PathRemoveExtension', 1, (c) => {
	const a = tcharPath(c, 0);
	if (a.p === 0) return c.ret(0);
	const b = baseName(a.s);
	const dot = b.lastIndexOf('.');
	if (dot > 0 && !b.slice(dot).includes(' ')) a.put(a.s.slice(0, a.s.length - (b.length - dot)));
	c.ret(0);
});

// "file,index" in place: returns the index and leaves the unquoted file
export function parseIconLocation(s: string): { file: string; index: number } {
	const t = s.trim();
	let file = t;
	let index = 0;
	const comma = t.lastIndexOf(',');
	if (comma >= 0 && /^\s*-?\d+\s*$/.test(t.slice(comma + 1))) {
		index = parseInt(t.slice(comma + 1), 10);
		file = t.slice(0, comma).trim();
	}
	if (file.startsWith('"') && file.endsWith('"') && file.length >= 2) file = file.slice(1, -1);
	return { file, index };
}

def(SH, 'PathParseIconLocation', 1, (c) => {
	const a = tcharPath(c, 0);
	if (a.p === 0) return c.ret(0);
	const r = parseIconLocation(a.s);
	a.put(r.file);
	c.ret(r.index >>> 0);
});

const EXE_EXTS = new Set(['.exe', '.com', '.pif', '.cmd', '.bat', '.scf', '.scr']);
def(SH, 'PathIsExe', 1, (c) => c.ret(EXE_EXTS.has(extOf(tcharPath(c, 0).s)) ? 1 : 0));

def(SH, 'IsLFNDrive', 1, (c) => c.ret(1));

def(SH, 'PathQualify', 1, (c) => {
	const a = tcharPath(c, 0);
	if (a.p !== 0) a.put(c.fullPath(a.s || '.'));
	c.ret(0);
});

def(SH, 'PathGetShortPath', 1, async (c) => {
	const a = tcharPath(c, 0);
	if (a.p === 0) return c.ret(0);
	const buf = c.scratch(MAX_PATH * 2);
	try {
		const n = await callWithStrings(c, 'kernel32.dll', 'GetShortPathNameW', [a.s, buf, MAX_PATH]);
		if (n > 0 && n < MAX_PATH) a.put(c.mem.readWString(buf, MAX_PATH));
	} finally {
		c.mem.heapFree(buf);
	}
	c.ret(0);
});

// "name (2).ext", "name (3).ext"... the first that does not exist in dir
async function uniqueName(c: CoverageCall, dir: string, file: string): Promise<string> {
	const first = joinPath(dir, file);
	if ((await statPath(c, first)) === null) return first;
	const ext = extOf(file);
	const stem = joinPath(dir, ext ? file.slice(0, file.length - ext.length) : file);
	for (let i = 2; i < 10000; i++) {
		const cand = `${stem} (${i})${ext}`;
		if ((await statPath(c, cand)) === null) return cand;
	}
	return first;
}

def(SH, 'PathYetAnotherMakeUniqueName', 4, async (c) => {
	const [buffer, path, shortName, longName] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (buffer === 0 || path === 0 || shortName === 0) return c.ret(0);
	const file = c.mem.readWString(longName || shortName);
	c.putStr(buffer, await uniqueName(c, c.mem.readWString(path), file), MAX_PATH, true);
	c.ret(1);
});

def(SH, 'PathMakeUniqueName', 5, async (c) => {
	const [buffer, cch, shortTpl, longTpl, dir] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	const wide = unicodeOs(c);
	if (buffer === 0 || (shortTpl === 0 && longTpl === 0)) return c.ret(0);
	const base = dir !== 0 ? c.str(dir, wide) : '';
	const file = c.str(longTpl || shortTpl, wide);
	const name = await uniqueName(c, base || c.host.currentDir || 'C:\\', file);
	const out = dir !== 0 ? name : baseName(name);
	if (out.length >= cch) return c.ret(0);
	c.putStr(buffer, out, cch, wide);
	c.ret(1);
});

const PATH_PROGRAM_EXTS = ['.pif', '.com', '.exe', '.bat', '.lnk', '.cmd'];

// PathResolve: qualify a path, searching the given directories and PATH
async function resolvePath(c: CoverageCall, path: string, dirs: string[], flags: number): Promise<string | null> {
	const tryExts = (flags & 2) !== 0;
	const verify = (flags & 1) !== 0 || tryExts;
	const candidates = (p: string): string[] =>
		tryExts && !extOf(p) ? [p, ...PATH_PROGRAM_EXTS.map((e) => p + e)] : [p];
	const exists = async (p: string): Promise<string | null> => {
		for (const cand of candidates(p)) if ((await statPath(c, cand)) !== null) return c.fullPath(cand);
		return null;
	};
	if (isAbsolute(path) || path.startsWith('\\') || /^[a-zA-Z]:/.test(path)) {
		const full = c.fullPath(path);
		return verify ? exists(full) : full;
	}
	if ((flags & 16) !== 0) return null; // PRF_REQUIREABSOLUTE
	const search = [...dirs];
	if ((flags & 4) === 0) search.push(c.host.currentDir || 'C:\\');
	search.push(...(c.host.env.get('PATH') ?? '').split(';').filter(Boolean));
	for (const d of search) {
		const hit = await exists(joinPath(d, path));
		if (hit !== null) return hit;
	}
	return verify ? null : c.fullPath(path);
}

def(SH, 'PathResolve', 3, async (c) => {
	const a = tcharPath(c, 0);
	const [pDirs, flags] = [c.arg(1), c.arg(2)];
	if (a.p === 0) return c.ret(0);
	const dirs: string[] = [];
	for (let i = 0; pDirs !== 0 && i < 64; i++) {
		const p = c.mem.readU32(pDirs + i * 4);
		if (p === 0) break;
		dirs.push(c.str(p, a.wide));
	}
	const r = await resolvePath(c, a.s, dirs, flags);
	if (r === null) return c.fail(ERROR_FILE_NOT_FOUND);
	a.put(r);
	c.ret(1);
});

// PathCleanupSpec: replaces characters a file name cannot hold with '-'
export function cleanupSpec(dir: string, file: string): { name: string; flags: number } {
	let flags = 0;
	let name = '';
	for (const ch of file.trim()) {
		if ('\\/:*?"<>|'.includes(ch) || ch.charCodeAt(0) < 0x20) {
			name += '-';
			flags |= 1; // PCS_REPLACEDCHAR
		} else name += ch;
	}
	if (name !== file.trim() && flags === 0) flags |= 2; // PCS_REMOVEDCHAR
	const room = MAX_PATH - 1 - (dir ? joinPath(dir, '').length : 0);
	if (room <= 0) return { name: '', flags: (flags | 8 | 0x8000_0000) >>> 0 }; // PCS_PATHTOOLONG | PCS_FATAL
	if (name.length > room) {
		name = name.slice(0, room);
		flags |= 4; // PCS_TRUNCATED
	}
	return { name, flags };
}

def(SH, 'PathCleanupSpec', 2, (c) => {
	const [pDir, pFile] = [c.arg(0), c.arg(1)];
	const wide = unicodeOs(c);
	if (pFile === 0) return c.ret(0);
	const r = cleanupSpec(pDir !== 0 ? c.str(pDir, wide) : '', c.str(pFile, wide));
	c.putStr(pFile, r.name, MAX_PATH, wide);
	c.ret(r.flags);
});

// PathProcessCommand: the program of a command line, qualified, optionally quoted with its arguments
def(SH, 'PathProcessCommand', 4, async (c) => {
	const [pSrc, pDst, cch, flags] = [c.arg(0), c.arg(1), c.argI(2), c.arg(3)];
	const wide = unicodeOs(c);
	if (pSrc === 0) return c.ret(0xffff_ffff);
	const src = c.str(pSrc, wide).trim();
	let prog: string;
	let args: string;
	if (src.startsWith('"')) {
		const end = src.indexOf('"', 1);
		prog = end < 0 ? src.slice(1) : src.slice(1, end);
		args = end < 0 ? '' : src.slice(end + 1).trim();
	} else {
		const words = src.split(' ');
		prog = words[0];
		args = words.slice(1).join(' ');
		// PPCF_LONGESTPOSSIBLE: the longest prefix naming an existing file
		if ((flags & 0x80) !== 0) {
			for (let i = words.length; i >= 1; i--) {
				const head = words.slice(0, i).join(' ');
				if ((await resolvePath(c, head, [], 3)) !== null) {
					[prog, args] = [head, words.slice(i).join(' ')];
					break;
				}
			}
		}
	}
	const resolved = await resolvePath(c, prog, [], 3);
	if (resolved === null) return c.ret(0xffff_ffff);
	if ((flags & 0x10) !== 0 && (await isDirectory(c, resolved))) return c.ret(0xffff_ffff); // PPCF_NODIRECTORIES
	let out = (flags & 1) !== 0 && resolved.includes(' ') ? `"${resolved}"` : resolved; // PPCF_ADDQUOTES
	if ((flags & 2) !== 0 && args) out += ` ${args}`; // PPCF_ADDARGUMENTS
	if (pDst !== 0) {
		if (out.length >= cch) return c.ret(0xffff_ffff);
		c.putStr(pDst, out, cch, wide);
	}
	c.ret(out.length + 1);
});

def(SH, 'ParseField', 4, (c) => {
	const [pSrc, nField, pDst, len] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	const wide = unicodeOs(c);
	if (pSrc === 0 || pDst === 0 || len === 0) return c.ret(0);
	const src = c.str(pSrc, wide);
	if (!src) return c.ret(0);
	const fields = src.split(',');
	if (nField < 1 || nField > fields.length) return c.ret(0);
	c.putStr(pDst, fields[nField - 1], len, wide);
	c.ret(1);
});

// ---------------------------------------------------------------------------
// OLE string ordinals

def(SH, 'OleStrToStrN', 4, (c) => {
	const [pStr, nStr, pOle, nOle] = [c.arg(0), c.argI(1), c.arg(2), c.argI(3)];
	if (pStr === 0 || pOle === 0 || nStr <= 0) return c.ret(0);
	const s = c.mem.readWString(pOle, nOle < 0 ? 4096 : nOle);
	c.putStr(pStr, s, nStr, unicodeOs(c));
	c.ret(1);
});

def(SH, 'StrToOleStrN', 4, (c) => {
	const [pWide, nWide, pStr, nStr] = [c.arg(0), c.argI(1), c.arg(2), c.argI(3)];
	if (pWide === 0 || pStr === 0 || nWide <= 0) return c.ret(0);
	const max = nStr < 0 ? 4096 : nStr;
	const s = unicodeOs(c) ? c.mem.readWString(pStr, max) : c.mem.readCString(pStr, max);
	c.putStr(pWide, s, nWide, true);
	c.ret(1);
});

def(SH, 'StrToOleStr', 2, (c) => {
	const [pWide, pStr] = [c.arg(0), c.arg(1)];
	if (pWide === 0 || pStr === 0) return c.ret(0);
	const s = unicodeOs(c) ? c.mem.readWString(pStr) : c.mem.readCString(pStr);
	c.mem.writeWString(pWide, s, s.length + 1);
	c.ret(unicodeOs(c) ? s.length : s.length + 1);
});

def(SH, 'StrRetToStrN', 4, async (c) => {
	const [dest, len, src, pidl] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (dest === 0 || src === 0) return c.ret(0);
	const type = c.mem.readU32(src);
	let s: string;
	if (type === 0) {
		// STRRET_WSTR: the string is ours to free
		const p = c.mem.readU32(src + 4);
		s = p !== 0 ? c.mem.readWString(p) : '';
		if (p !== 0) await c.callHle('ole32.dll', 'CoTaskMemFree', [p]);
	} else if (type === 1) s = pidl !== 0 ? c.mem.readCString(pidl + c.mem.readU32(src + 4)) : '';
	else if (type === 2) s = c.mem.readCString(src + 4, MAX_PATH);
	else return c.ret(0);
	c.putStr(dest, s, len, unicodeOs(c));
	c.ret(1);
});

def(SH, 'SHCLSIDFromString', 2, (c) => {
	const [psz, pclsid] = [c.arg(0), c.arg(1)];
	if (psz === 0 || pclsid === 0) return c.ret(E_INVALIDARG);
	const s = c.str(psz, unicodeOs(c)).trim();
	if (!/^\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}$/i.test(s)) return c.ret(CO_E_CLASSSTRING);
	writeGuid(c.mem, pclsid, s);
	c.ret(S_OK);
});

def(SH, 'AddCommasW', 2, (c) => {
	const [n, out] = [c.arg(0), c.arg(1)];
	if (out !== 0) c.putStr(out, String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','), 40, true);
	c.ret(out);
});

def(SH, ['StrChrA', 'StrChrW'], 2, (c) => {
	const [p, ch] = [c.arg(0), c.arg(1) & (c.wide ? 0xffff : 0xff)];
	if (p === 0) return c.ret(0);
	const s = c.str(p);
	const i = s.indexOf(String.fromCharCode(ch));
	c.ret(i < 0 ? 0 : (p + i * (c.wide ? 2 : 1)) >>> 0);
});
defForward(SH, 'StrCmpNIW', SHLWAPI, 'StrCmpNIW');
defForward(SH, 'StrStrIW', SHLWAPI, 'StrStrIW');
defForward(SH, 'StrCpyNW', SHLWAPI, 'StrCpyNW');

// CheckEscapes: quotes a string holding a space, comma, semicolon or caret, when it fits
export function checkEscapes(s: string, len: number): string {
	return /[ ,;^]/.test(s) && s.length + 2 <= len ? `"${s}"` : s;
}

def(SH, ['CheckEscapesA', 'CheckEscapesW'], 2, (c) => {
	const [p, len] = [c.arg(0), c.arg(1)];
	if (p === 0) return c.ret(0);
	const out = checkEscapes(c.str(p), len);
	if (out.length !== c.str(p).length) c.putStr(p, out, len);
	c.ret(out.length);
});

def(SH, ['SheRemoveQuotesA', 'SheRemoveQuotesW'], 1, (c) => {
	const p = c.arg(0);
	if (p === 0) return c.ret(0);
	const s = c.str(p);
	if (s.startsWith('"')) {
		const inner = s.endsWith('"') && s.length >= 2 ? s.slice(1, -1) : s.slice(1);
		c.putStr(p, inner, s.length + 1);
	}
	c.ret(p);
});

// ---------------------------------------------------------------------------
// change notification, drag and drop

// no change notification registry exists here (SHChangeNotifyRegister hands
// out ids without recording a window), so events have nobody to reach
def(SH, 'SHChangeNotify', 4, (c) => c.ret(0));
def(SH, 'SHChangeNotifyRegisterThread', 1, (c) => c.ret(0));
def(SH, 'SHChangeNotifySuspendResume', 4, (c) => c.ret(1));
def(SH, 'SHChangeNotifyReceive', 4, (c) => c.ret(0));
def(SH, 'SHChangeRegistrationReceive', 2, (c) => c.ret(0));
def(SH, 'ReceiveAddToRecentDocs', 2, (c) => c.ret(0));
def(SH, 'SHWaitOp_Operate', 2, (c) => c.ret(0));

// BOOL DragQueryPoint(HDROP, POINT*): TRUE when the drop landed in the client area
def(SH, 'DragQueryPoint', 2, async (c) => {
	const [hDrop, ppt] = [c.arg(0), c.arg(1)];
	if (ppt === 0) return c.ret(0);
	const hle = (c.host as unknown as { dropHandles?: Map<number, string[]> }).dropHandles;
	if (hle?.has(hDrop)) {
		// the subsystem's drops are made at the cursor over the active window
		c.mem.writeU32(ppt, c.host.cursorX);
		c.mem.writeU32(ppt + 4, c.host.cursorY);
		if (c.host.activeHwnd !== 0) await c.callHle('user32.dll', 'ScreenToClient', [c.host.activeHwnd, ppt]);
		return c.ret(1);
	}
	// a DROPFILES in an HGLOBAL: pFiles, pt, fNC, fWide
	const p = hDrop !== 0 ? await c.callHle('kernel32.dll', 'GlobalLock', [hDrop]) : 0;
	if (p === 0) return c.ret(0);
	c.mem.writeU32(ppt, c.mem.readU32(p + 4));
	c.mem.writeU32(ppt + 4, c.mem.readU32(p + 8));
	const fNC = c.mem.readU32(p + 12);
	await c.callHle('kernel32.dll', 'GlobalUnlock', [hDrop]);
	c.ret(fNC === 0 ? 1 : 0);
});

defForward(SH, 'DragQueryFile', SH, 'DragQueryFileA');
defForward(SH, 'SHGetFileInfo', SH, 'SHGetFileInfoA');
defForward(SH, 'ShellMessageBoxW', SHLWAPI, 'ShellMessageBoxW');
defForward(SH, 'SHRegQueryValueW', 'advapi32.dll', 'RegQueryValueW');
defForward(SH, 'SHRegDeleteKeyW', 'advapi32.dll', 'RegDeleteKeyW');
defForward(SH, 'SHLocalReAlloc', 'kernel32.dll', 'LocalReAlloc');
defForward(SH, 'SHAllocShared', SHLWAPI, 'SHAllocShared');
defForward(SH, 'SHLockShared', SHLWAPI, 'SHLockShared');
defForward(SH, 'SHUnlockShared', SHLWAPI, 'SHUnlockShared');
defForward(SH, 'SHFreeShared', SHLWAPI, 'SHFreeShared');

def(SH, 'DAD_AutoScroll', 3, (c) => c.ret(0));
def(SH, 'DAD_DragEnterEx', 3, (c) => c.ret(1));
def(SH, 'DAD_SetDragImage', 2, (c) => c.ret(1));
def(SH, 'SHRevokeDragDrop', 1, (c) => c.ret(S_OK));
def(SH, 'SHFlushClipboard', 0, async (c) => c.ret(await c.callHle('ole32.dll', 'OleFlushClipboard', [])));

// ---------------------------------------------------------------------------
// recent documents: a shortcut in the Recent folder and the RecentDocs MRU

const RECENT_DOCS = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\RecentDocs';

// a minimal shell link (MS-SHLLINK): header, LinkInfo with the local path, working directory
export function buildShellLink(target: string, st: NtFsStat | null): Uint8Array {
	const ansi = Uint8Array.from(target, (ch) => (ch.charCodeAt(0) < 0x80 ? ch.charCodeAt(0) : 0x3f));
	const volume = new Uint8Array(17);
	const vdv = new DataView(volume.buffer);
	vdv.setUint32(0, 17, true);
	vdv.setUint32(4, 3, true); // DRIVE_FIXED
	vdv.setUint32(12, 16, true);
	const baseOff = 0x1c + volume.length;
	const suffixOff = baseOff + ansi.length + 1;
	const infoSize = suffixOff + 1;
	const info = new Uint8Array(infoSize);
	const idv = new DataView(info.buffer);
	idv.setUint32(0, infoSize, true);
	idv.setUint32(4, 0x1c, true);
	idv.setUint32(8, 1, true); // VolumeIDAndLocalBasePath
	idv.setUint32(12, 0x1c, true);
	idv.setUint32(16, baseOff, true);
	idv.setUint32(24, suffixOff, true);
	info.set(volume, 0x1c);
	info.set(ansi, baseOff);
	const dir = dirName(target);
	const wd = new Uint8Array(2 + dir.length * 2);
	const wdv = new DataView(wd.buffer);
	wdv.setUint16(0, dir.length, true);
	for (let i = 0; i < dir.length; i++) wdv.setUint16(2 + i * 2, dir.charCodeAt(i), true);
	const head = new Uint8Array(76);
	const h = new DataView(head.buffer);
	h.setUint32(0, 0x4c, true);
	head.set(guidBytes('{00021401-0000-0000-C000-000000000046}'), 4);
	h.setUint32(20, 0x02 | 0x10 | 0x80, true); // HasLinkInfo | HasWorkingDir | IsUnicode
	h.setUint32(24, st?.isDirectory ? 0x10 : 0x20, true);
	const ft = BigInt(Math.floor(st?.mtimeMs ?? 0)) * 10000n + 116444736000000000n;
	for (const o of [28, 36, 44]) h.setBigUint64(o, ft, true);
	h.setUint32(52, st && !st.isDirectory ? st.size >>> 0 : 0, true);
	h.setUint32(60, 1, true); // SW_SHOWNORMAL
	return concatBytes([head, info, wd, new Uint8Array(4)]);
}

const utf16z = (s: string): Uint8Array => {
	const b = new Uint8Array((s.length + 1) * 2);
	for (let i = 0; i < s.length; i++) {
		b[i * 2] = s.charCodeAt(i) & 0xff;
		b[i * 2 + 1] = s.charCodeAt(i) >> 8;
	}
	return b;
};

const leadingUtf16 = (b: Uint8Array): string => {
	let s = '';
	for (let i = 0; i + 1 < b.length; i += 2) {
		const ch = b[i] | (b[i + 1] << 8);
		if (ch === 0) break;
		s += String.fromCharCode(ch);
	}
	return s;
};

// moves name to the front of an MRUListEx list, adding it when new
export function mruPush(c: CoverageCall, key: string, name: string, lnk: string): void {
	const reg = registry(c);
	const listVal = reg.queryValue(key, 'MRUListEx');
	const order: number[] = [];
	if (listVal?.type === RegValueType.REG_BINARY) {
		const dv = new DataView(listVal.data.buffer, listVal.data.byteOffset, listVal.data.byteLength);
		for (let i = 0; i + 4 <= listVal.data.length; i += 4) {
			const v = dv.getUint32(i, true);
			if (v === 0xffff_ffff) break;
			order.push(v);
		}
	}
	let slot = -1;
	for (const i of order) {
		const v = reg.queryValue(key, String(i));
		if (v?.type === RegValueType.REG_BINARY && leadingUtf16(v.data).toLowerCase() === name.toLowerCase()) {
			slot = i;
			break;
		}
	}
	if (slot < 0) {
		slot = order.length > 0 ? Math.max(...order) + 1 : 0;
		reg.setValue(key, String(slot), {
			type: RegValueType.REG_BINARY,
			data: concatBytes([utf16z(name), utf16z(lnk)]),
		});
	}
	const next = [slot, ...order.filter((i) => i !== slot)];
	const data = new Uint8Array((next.length + 1) * 4);
	const dv = new DataView(data.buffer);
	next.forEach((v, i) => dv.setUint32(i * 4, v, true));
	dv.setUint32(next.length * 4, 0xffff_ffff, true);
	reg.setValue(key, 'MRUListEx', { type: RegValueType.REG_BINARY, data });
}

async function addRecentDoc(c: CoverageCall, path: string): Promise<void> {
	const full = c.fullPath(path);
	const st = await statPath(c, full);
	if (st === null) return;
	const dir = await recentDir(c);
	await mkdirs(c, dir);
	const lnkName = `${baseName(full)}.lnk`;
	try {
		await c.host.kernel.fs.writeFileBytes(posixOf(c, joinPath(dir, lnkName)), buildShellLink(full, st));
	} catch {
		// the MRU still records the document when the Recent folder is read-only
	}
	mruPush(c, RECENT_DOCS, baseName(full), lnkName);
	const ext = st.isDirectory ? 'Folder' : extOf(full);
	if (ext) mruPush(c, `${RECENT_DOCS}\\${ext}`, baseName(full), lnkName);
}

async function clearRecentDocs(c: CoverageCall): Promise<void> {
	registry(c).deleteKey(RECENT_DOCS);
	const dir = await recentDir(c);
	let names: string[] = [];
	try {
		names = await c.host.kernel.fs.readdir(posixOf(c, dir));
	} catch {
		return;
	}
	for (const n of names) {
		if (!n.toLowerCase().endsWith('.lnk')) continue;
		try {
			await c.host.kernel.fs.rm(posixOf(c, joinPath(dir, n)));
		} catch {
			// a link another process holds stays
		}
	}
}

def(SH, 'SHAddToRecentDocs', 2, async (c) => {
	const [flags, pv] = [c.arg(0) & 0xff, c.arg(1)];
	if (regDword(c, 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer', 'NoRecentDocsHistory', 0))
		return c.ret(0);
	if (pv === 0) {
		await clearRecentDocs(c);
		return c.ret(0);
	}
	let path: string | null = null;
	if (flags === 1)
		path = (await decodePidl(c, pv))?.path ?? null; // SHARD_PIDL
	else if (flags === 2)
		path = c.mem.readCString(pv); // SHARD_PATHA
	else if (flags === 3)
		path = c.mem.readWString(pv); // SHARD_PATHW
	else if (flags === 4 || flags === 8) {
		// SHARD_APPIDINFO {IShellItem*, appid}, SHARD_SHELLITEM
		path = (await locOfItem(c, flags === 4 ? c.mem.readU32(pv) : pv))?.path ?? null;
	} else if (flags === 5) path = (await decodePidl(c, c.mem.readU32(pv)))?.path ?? null; // SHARD_APPIDINFOIDLIST
	if (path) await addRecentDoc(c, path);
	c.ret(0);
});

// ---------------------------------------------------------------------------
// appbars and the notification area, from the taskbar the work area leaves

async function taskbarRect(c: CoverageCall): Promise<[number, number, number, number]> {
	const rc = c.scratch(16);
	try {
		await c.callHle('user32.dll', 'SystemParametersInfoW', [0x30, 0, rc, 0]); // SPI_GETWORKAREA
		const bottom = c.mem.readI32(rc + 12);
		const top = bottom > 0 && bottom < c.host.screenHeight ? bottom : c.host.screenHeight - 30;
		return [0, top, c.host.screenWidth, c.host.screenHeight];
	} finally {
		c.mem.heapFree(rc);
	}
}

function trayWindow(c: CoverageCall): number {
	for (const [h, w] of c.host.windows) if (w.className === 'Shell_TrayWnd') return h;
	return 0;
}

interface AppBar {
	callback: number;
	edge: number;
	rc: [number, number, number, number];
}

const appBars = new Map<number, AppBar>();
const autoHideBars = new Map<number, number>();

const readRect = (c: CoverageCall, p: number): [number, number, number, number] => [
	c.mem.readI32(p),
	c.mem.readI32(p + 4),
	c.mem.readI32(p + 8),
	c.mem.readI32(p + 12),
];
const writeRect = (c: CoverageCall, p: number, r: readonly number[]): void =>
	r.forEach((v, i) => c.mem.writeU32(p + i * 4, v >>> 0));

// ABM_QUERYPOS: keep a proposed bar off the taskbar and the bars already docked on its edge
async function queryAppBarPos(
	c: CoverageCall,
	hwnd: number,
	edge: number,
	rc: [number, number, number, number]
): Promise<[number, number, number, number]> {
	const tb = await taskbarRect(c);
	const r: [number, number, number, number] = [...rc];
	r[3] = Math.min(r[3], tb[1]);
	for (const [h, bar] of appBars) {
		if (h === hwnd || bar.edge !== edge) continue;
		if (edge === 0)
			r[0] = Math.max(r[0], bar.rc[2]); // ABE_LEFT
		else if (edge === 1)
			r[1] = Math.max(r[1], bar.rc[3]); // ABE_TOP
		else if (edge === 2)
			r[2] = Math.min(r[2], bar.rc[0]); // ABE_RIGHT
		else r[3] = Math.min(r[3], bar.rc[1]); // ABE_BOTTOM
	}
	return r;
}

def(SH, 'SHAppBarMessage', 2, async (c) => {
	const [msg, abd] = [c.arg(0), c.arg(1)];
	if (abd === 0 || c.mem.readU32(abd) < 36) return c.ret(0);
	const hwnd = c.mem.readU32(abd + 4);
	const edge = c.mem.readU32(abd + 12);
	switch (msg) {
		case 0: // ABM_NEW
			if (appBars.has(hwnd)) return c.ret(0);
			appBars.set(hwnd, { callback: c.mem.readU32(abd + 8), edge: 3, rc: [0, 0, 0, 0] });
			return c.ret(1);
		case 1: // ABM_REMOVE
			appBars.delete(hwnd);
			for (const [e, h] of autoHideBars) if (h === hwnd) autoHideBars.delete(e);
			return c.ret(1);
		case 2: // ABM_QUERYPOS
		case 3: {
			// ABM_SETPOS
			const r = await queryAppBarPos(c, hwnd, edge, readRect(c, abd + 16));
			writeRect(c, abd + 16, r);
			const bar = appBars.get(hwnd);
			if (msg === 3 && bar) [bar.edge, bar.rc] = [edge, r];
			return c.ret(1);
		}
		case 4: // ABM_GETSTATE: always on top, not auto-hidden
			return c.ret(2);
		case 5: // ABM_GETTASKBARPOS
			c.mem.writeU32(abd + 4, trayWindow(c));
			c.mem.writeU32(abd + 12, 3); // ABE_BOTTOM
			writeRect(c, abd + 16, await taskbarRect(c));
			return c.ret(1);
		case 6: // ABM_ACTIVATE
		case 9: // ABM_WINDOWPOSCHANGED
		case 10: // ABM_SETSTATE
			return c.ret(1);
		case 7: // ABM_GETAUTOHIDEBAR
		case 11: // ABM_GETAUTOHIDEBAREX
			return c.ret(autoHideBars.get(edge) ?? 0);
		case 8: // ABM_SETAUTOHIDEBAR
		case 12: {
			// ABM_SETAUTOHIDEBAREX
			const lParam = c.mem.readU32(abd + 32);
			const cur = autoHideBars.get(edge);
			if (lParam !== 0) {
				if (cur !== undefined && cur !== hwnd) return c.ret(0);
				autoHideBars.set(edge, hwnd);
			} else if (cur === hwnd) autoHideBars.delete(edge);
			return c.ret(1);
		}
		default:
			return c.ret(0);
	}
});

// HRESULT Shell_NotifyIconGetRect(NOTIFYICONIDENTIFIER*, RECT*): the first
// notification area slot, a small icon square at the tray end of the taskbar
def(SH, 'Shell_NotifyIconGetRect', 2, async (c) => {
	const [id, prc] = [c.arg(0), c.arg(1)];
	if (id === 0 || prc === 0 || c.mem.readU32(id) < 28) return c.ret(E_INVALIDARG);
	const [, top, right, bottom] = await taskbarRect(c);
	const size = 16;
	const y = top + Math.max(0, Math.floor((bottom - top - size) / 2));
	writeRect(c, prc, [right - 4 - size, y, right - 4, y + size]);
	c.ret(S_OK);
});

// ---------------------------------------------------------------------------
// icons

// shell32 icon groups follow the SIID order for the classic icons
const SIID_IMAGERES: Record<number, number> = { 77: -78 };
const SIID_MAX = 181;

defBoth(SH, 'SHGetStockIconInfo', 3, async (c) => {
	const [siid, flags, psii] = [c.arg(0), c.arg(1), c.arg(2)];
	const expectedSize = c.x64 ? 544 : 536;
	if (psii === 0 || c.mem.readU32(psii) !== expectedSize || siid >= SIID_MAX) return c.ret(E_INVALIDARG);
	const sys = await folderPath(c, CSIDL_SYSTEM);
	const viaImageres = SIID_IMAGERES[siid];
	const file = joinPath(sys, viaImageres !== undefined ? 'imageres.dll' : 'shell32.dll');
	const index = viaImageres ?? siid;
	const hIconOff = c.x64 ? 8 : 4;
	const sysImgOff = c.x64 ? 16 : 8;
	const iconIdxOff = c.x64 ? 20 : 12;
	const pathOff = c.x64 ? 24 : 16;
	if (c.x64) c.mem.writeU64((psii + hIconOff) >>> 0, 0n);
	else c.mem.writeU32((psii + hIconOff) >>> 0, 0);
	c.mem.writeU32((psii + sysImgOff) >>> 0, viaImageres === undefined ? siid : 0);
	c.mem.writeU32((psii + iconIdxOff) >>> 0, index >>> 0);
	c.putStr((psii + pathOff) >>> 0, file, MAX_PATH, true);
	if ((flags & 0x100) !== 0) {
		// SHGSI_ICON
		const hIcon = await callWithStrings(c, SH, 'ExtractIconW', [0, joinPath(sys, 'shell32.dll'), siid]);
		if (c.x64) c.mem.writeU64((psii + hIconOff) >>> 0, BigInt(hIcon >>> 0));
		else c.mem.writeU32((psii + hIconOff) >>> 0, hIcon);
	}
	c.ret(S_OK);
});

def(SH, 'DuplicateIcon', 2, async (c) => c.ret(await c.callHle('user32.dll', 'CopyIcon', [c.arg(1)])));

// the icon location a file shows: DefaultIcon of its class, its program, or the generic document
async function associatedIconLocation(
	c: CoverageCall,
	path: string,
	index: number
): Promise<{ file: string; index: number }> {
	const ext = extOf(path);
	if (['.exe', '.dll', '.ico', '.cpl', '.scr'].includes(ext)) return { file: path, index };
	const a = ext ? assocCommand(c, ext) : null;
	const progid = classesString(c, ext) || ext;
	const def0 = progid ? classesString(c, `${progid}\\DefaultIcon`) : '';
	if (def0 && !def0.includes('%1')) return parseIconLocation(expandEnv(c, def0));
	if (a !== null) {
		const prog = await programOfCommand(c, a.command, path);
		if (prog !== null) return { file: prog.exe, index: 0 };
	}
	return { file: joinPath(await folderPath(c, CSIDL_SYSTEM), 'shell32.dll'), index: 0 };
}

async function extractAssociated(c: CoverageCall, withId: boolean): Promise<void> {
	const [hInst, pszPath, piIndex] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pszPath === 0 || piIndex === 0) return c.ret(0);
	const path = c.str(pszPath);
	const loc = await associatedIconLocation(c, path, c.mem.readU16(piIndex));
	if (loc.file.toLowerCase() !== path.toLowerCase()) {
		// the caller's 128 character buffer learns where the icon came from
		c.putStr(pszPath, loc.file, 128);
		c.mem.writeU16(piIndex, loc.index & 0xffff);
	}
	if (withId && c.arg(3) !== 0) c.mem.writeU16(c.arg(3), loc.index & 0xffff);
	c.ret(await callWithStrings(c, SH, 'ExtractIconW', [hInst, loc.file, loc.index]));
}

def(SH, ['ExtractAssociatedIconA', 'ExtractAssociatedIconW'], 3, (c) => extractAssociated(c, false));
def(SH, ['ExtractAssociatedIconExA', 'ExtractAssociatedIconExW'], 4, (c) => extractAssociated(c, true));

// HGLOBAL of HICONs, one per icon in the file
def(SH, ['InternalExtractIconListA', 'InternalExtractIconListW'], 3, async (c) => {
	const [hInst, pszFile, pn] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pn !== 0) c.mem.writeU32(pn, 0);
	if (pszFile === 0) return c.ret(0);
	const file = c.str(pszFile);
	const count = await callWithStrings(c, SH, 'ExtractIconW', [hInst, file, 0xffff_ffff]);
	if (count === 0 || count === 1) return c.ret(0);
	const h = await c.callHle('kernel32.dll', 'GlobalAlloc', [0x42, count * 4]);
	const p = h !== 0 ? await c.callHle('kernel32.dll', 'GlobalLock', [h]) : 0;
	if (p === 0) return c.ret(0);
	for (let i = 0; i < count; i++)
		c.mem.writeU32(p + i * 4, await callWithStrings(c, SH, 'ExtractIconW', [hInst, file, i]));
	await c.callHle('kernel32.dll', 'GlobalUnlock', [h]);
	if (pn !== 0) c.mem.writeU32(pn, count);
	c.ret(h);
});

// Windows 3.x icon resource probing for 16-bit callers: no NE icon table is read here
def(SH, ['ExtractIconResInfoA', 'ExtractIconResInfoW'], 5, (c) => c.ret(0));
def(SH, 'FreeIconList', 2, (c) => c.ret(0));
def(SH, 'SHUpdateRecycleBinIcon', 0, (c) => c.ret(0));

// ---------------------------------------------------------------------------
// executing and finding programs

def(SH, ['FindExecutableA', 'FindExecutableW'], 3, async (c) => {
	const [pFile, pDir, pResult] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pResult === 0) return c.ret(ERROR_INVALID_PARAMETER);
	const r = await findExecutable(c, c.str(pFile), pDir !== 0 ? c.str(pDir) : '');
	c.putStr(pResult, r.exe, MAX_PATH);
	c.ret(r.code);
});

// RealShellExecute(Ex): ShellExecuteEx with the process handle handed back
async function realShellExecute(c: CoverageCall, ex: boolean): Promise<void> {
	const [hwnd, verb, file, params, dir, , , , show, phProcess] = Array.from({ length: 10 }, (_, i) => c.arg(i));
	const flags = ex ? c.arg(10) : 0;
	const sei = c.scratch(60);
	c.mem.writeU32(sei, 60);
	c.mem.writeU32(sei + 4, (phProcess !== 0 ? 0x40 : 0) | (flags & ~0x40)); // SEE_MASK_NOCLOSEPROCESS
	c.mem.writeU32(sei + 8, hwnd);
	c.mem.writeU32(sei + 12, verb);
	c.mem.writeU32(sei + 16, file);
	c.mem.writeU32(sei + 20, params);
	c.mem.writeU32(sei + 24, dir);
	c.mem.writeU32(sei + 28, show & 0xffff);
	try {
		await c.callHle(SH, c.wide ? 'ShellExecuteExW' : 'ShellExecuteExA', [sei]);
		if (phProcess !== 0) c.mem.writeU32(phProcess, c.mem.readU32(sei + 56));
		c.ret(c.mem.readU32(sei + 32));
	} finally {
		c.mem.heapFree(sei);
	}
}

def(SH, ['RealShellExecuteA', 'RealShellExecuteW'], 10, (c) => realShellExecute(c, false));
def(SH, ['RealShellExecuteExA', 'RealShellExecuteExW'], 11, (c) => realShellExecute(c, true));

def(SH, 'SHEvaluateSystemCommandTemplate', 4, async (c) => {
	const [pTpl, ppApp, ppCmd, ppParams] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	for (const p of [ppApp, ppCmd, ppParams]) if (p !== 0) c.mem.writeU32(p, 0);
	if (pTpl === 0) return c.ret(E_INVALIDARG);
	const prog = await programOfCommand(c, c.mem.readWString(pTpl), '');
	if (prog === null) return c.ret(E_INVALIDARG);
	let app = prog.exe;
	if (!isAbsolute(app)) {
		// unqualified programs come only from the system directories
		const sys = await folderPath(c, CSIDL_SYSTEM);
		const win = await folderPath(c, CSIDL_WINDOWS);
		const name = extOf(app) ? app : `${app}.exe`;
		const hit = [joinPath(sys, name), joinPath(win, name)];
		app = '';
		for (const h of hit) if ((await statPath(c, h)) !== null && !app) app = h;
	}
	if (!app || (await statPath(c, app)) === null) return c.ret(hresultWin32(ERROR_FILE_NOT_FOUND));
	const params = prog.rest.trim();
	if (ppApp !== 0) c.mem.writeU32(ppApp, await taskStr(c, app));
	if (ppCmd !== 0) c.mem.writeU32(ppCmd, await taskStr(c, params ? `"${app}" ${params}` : `"${app}"`));
	if (ppParams !== 0) c.mem.writeU32(ppParams, await taskStr(c, params));
	c.ret(S_OK);
});

def(SH, 'SHOpenWithDialog', 2, async (c) => {
	const [hwnd, info] = [c.arg(0), c.arg(1)];
	if (info === 0) return c.ret(E_INVALIDARG);
	const file = c.mem.readWString(c.mem.readU32(info));
	const flags = c.mem.readU32(info + 8);
	// no chooser window exists: with OAIF_EXEC the registered program opens the file
	if ((flags & 4) !== 0 && extOf(file) && assocCommand(c, extOf(file)) !== null) {
		const r = await shellExecute(c, hwnd, 'open', file, null, dirName(file), 1);
		return c.ret(r > 32 ? S_OK : E_FAIL);
	}
	c.ret(hresultWin32(ERROR_CANCELLED));
});

// Control_RunDLL goes through rundll32, whose host opens the Control Panel
async function runControlPanel(c: CoverageCall, hwnd: number, cmd: string): Promise<boolean> {
	const r = await shellExecute(c, hwnd, 'open', 'rundll32.exe', `shell32.dll,Control_RunDLL ${cmd}`.trim(), null, 1);
	return r > 32;
}

def(SH, ['Control_RunDLLW', 'Control_RunDLLA', 'Control_RunDLL', 'Control_RunDLLAsUserW'], 4, async (c) => {
	await runControlPanel(
		c,
		c.arg(0),
		c.arg(2) !== 0 ? c.str(c.arg(2), c.fn !== 'Control_RunDLLA' && c.fn !== 'Control_RunDLL') : ''
	);
	c.ret(0);
});

def(SH, 'SHRunControlPanel', 2, async (c) => {
	const cmd = c.arg(0) !== 0 ? c.mem.readWString(c.arg(0)) : '';
	c.ret((await runControlPanel(c, c.arg(1), cmd)) ? 1 : 0);
});

def(SH, 'SHHelpShortcuts_RunDLLW', 4, (c) => c.ret(0));
def(SH, 'CallCPLEntry16', 6, (c) => c.ret(0));

// ---------------------------------------------------------------------------
// environment

def(SH, ['DoEnvironmentSubstA', 'DoEnvironmentSubstW'], 2, (c) => {
	const [p, cch] = [c.arg(0), c.arg(1) & 0xffff];
	if (p === 0 || cch === 0) return c.ret(cch);
	const out = expandEnv(c, c.str(p, c.wide, cch));
	// the length counts the terminator, as ExpandEnvironmentStrings reports it
	const len = out.length + 1;
	if (len > cch) return c.ret(cch & 0xffff);
	c.putStr(p, out, cch);
	c.ret(((1 << 16) | len) >>> 0);
});

// rebuilds the environment from the registry, as after a WM_SETTINGCHANGE "Environment"
def(SH, 'RegenerateUserEnvironment', 2, (c) => {
	const [ppPrev, bSet] = [c.arg(0), c.arg(1)];
	const prev = [...c.host.env].map(([k, v]) => `${k}=${v}`).join('\0');
	if (ppPrev !== 0) {
		const block = `${prev}\0\0`;
		const p = c.mem.heapAlloc(block.length * 2, true);
		c.mem.writeWString(p, block, block.length);
		c.mem.writeU32(ppPrev, p);
	}
	if (bSet !== 0) {
		const next = new Map(c.host.env);
		const apply = (key: string): void => {
			for (const e of registry(c).enumValues(key) ?? []) {
				const name = e.name.toUpperCase();
				if (!name) continue;
				let v =
					e.value.type === RegValueType.REG_SZ || e.value.type === RegValueType.REG_EXPAND_SZ
						? e.value.data
						: null;
				if (v === null) continue;
				if (e.value.type === RegValueType.REG_EXPAND_SZ)
					v = v.replace(/%([^%]+)%/g, (m, n: string) => next.get(n.toUpperCase()) ?? m);
				// a user PATH extends the system one
				if (name === 'PATH' && key.startsWith('HKCU') && next.get('PATH')) v = `${next.get('PATH')};${v}`;
				next.set(name, v);
			}
		};
		apply('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment');
		apply('HKCU\\Environment');
		for (const [k, v] of next) c.host.env.set(k, v);
	}
	c.ret(1);
});

// ---------------------------------------------------------------------------
// directories and folders

async function createDirectoryEx(c: CoverageCall, path: string): Promise<number> {
	if (!isAbsolute(path)) return ERROR_BAD_PATHNAME;
	const full = c.fullPath(path).replace(/\\+$/, '');
	if ((await statPath(c, full)) !== null) return ERROR_ALREADY_EXISTS;
	const m = /^([a-zA-Z]:\\|\\\\[^\\]+\\[^\\]+\\?)(.*)$/.exec(full);
	if (!m) return ERROR_BAD_PATHNAME;
	let cur = m[1];
	for (const part of m[2].split('\\').filter(Boolean)) {
		if (/[<>:"|?*]/.test(part)) return ERROR_BAD_PATHNAME;
		cur = joinPath(cur, part);
		const st = await statPath(c, cur);
		if (st !== null && !st.isDirectory) return ERROR_PATH_NOT_FOUND;
	}
	return (await mkdirs(c, full)) ? ERROR_SUCCESS : ERROR_PATH_NOT_FOUND;
}

def(SH, ['SHCreateDirectoryExA', 'SHCreateDirectoryExW'], 3, async (c) => {
	const p = c.arg(1);
	const err = p === 0 ? ERROR_BAD_PATHNAME : await createDirectoryEx(c, c.str(p));
	c.mem.setLastError(err);
	c.ret(err);
});

function resolveCsidlFolder(c: CoverageCall, csidl: number): string {
	const id = csidl & 0xff;
	if (id === 0x0024) return 'C:\\WINDOWS';
	if (id === 0x0025) return 'C:\\WINDOWS\\system32';
	if (id === 0x001a) return c.host.env.get('APPDATA') ?? 'C:\\Documents and Settings\\User\\Application Data';
	if (id === 0x001c) return c.host.env.get('LOCALAPPDATA') ?? 'C:\\Documents and Settings\\User\\Local Settings\\Application Data';
	if (id === 0x0023) return 'C:\\Documents and Settings\\All Users\\Application Data';
	if (id === 0x0026) return 'C:\\Program Files';
	if (id === 0x0028) return c.host.env.get('USERPROFILE') ?? 'C:\\Documents and Settings\\User';
	if (id === 0x0010 || id === 0x0000) return 'C:\\Documents and Settings\\User\\Desktop';
	if (id === 0x0014) return 'C:\\WINDOWS\\Fonts';
	return 'C:\\Documents and Settings\\User\\My Documents';
}

defBoth(SH, ['SHGetFolderPathAndSubDirA', 'SHGetFolderPathAndSubDirW'], 6, async (c) => {
	const [hwnd, csidl, hToken, flags, pSub, pPath] = Array.from({ length: 6 }, (_, i) => c.arg(i));
	let hr: number;
	let path: string;
	if (c.x64) {
		hr = S_OK;
		path = resolveCsidlFolder(c, csidl);
	} else {
		const buf = c.scratch(MAX_PATH * 2);
		try {
			hr = await c.callHle(SH, 'SHGetFolderPathW', [hwnd, csidl, hToken, flags, buf]);
			path = c.mem.readWString(buf, MAX_PATH);
		} finally {
			c.mem.heapFree(buf);
		}
	}
	if (hr !== S_OK) return c.ret(hr);
	const sub = pSub !== 0 ? c.str(pSub) : '';
	if (sub) path = joinPath(path, sub);
	if (pPath !== 0) c.putStr(pPath, path, MAX_PATH);
	if ((csidl & CSIDL_FLAG_DONT_VERIFY) !== 0 || (await statPath(c, path)) !== null) return c.ret(S_OK);
	if ((csidl & CSIDL_FLAG_CREATE) === 0) return c.ret(hresultWin32(ERROR_FILE_NOT_FOUND));
	const err = await createDirectoryEx(c, path);
	c.ret(err === ERROR_SUCCESS || err === ERROR_ALREADY_EXISTS ? S_OK : E_FAIL);
});

def(SH, ['SHPathPrepareForWriteA', 'SHPathPrepareForWriteW'], 4, async (c) => {
	const [pPath, flags] = [c.arg(2), c.arg(3)];
	if (pPath === 0) return c.ret(E_INVALIDARG);
	let path = c.str(pPath);
	if ((flags & 4) !== 0) path = dirName(path) || path; // SHPPFW_IGNOREFILENAME
	if ((flags & 3) !== 0) await createDirectoryEx(c, path); // SHPPFW_DIRCREATE, SHPPFW_ASKDIRCREATE
	const st = await statPath(c, path);
	if (st === null) return c.ret(hresultWin32(ERROR_PATH_NOT_FOUND));
	c.ret(st.isDirectory ? S_OK : hresultWin32(ERROR_DIRECTORY));
});

def(SH, 'SHEmptyRecycleBinW', 3, async (c) => {
	const pRoot = c.arg(1);
	const roots = pRoot !== 0 ? [c.mem.readWString(pRoot).slice(0, 3)] : ['C:\\'];
	for (const root of roots) {
		if (!/^[a-zA-Z]:\\?$/.test(root)) return c.ret(E_INVALIDARG);
		for (const bin of ['RECYCLER', '$Recycle.Bin', 'Recycled']) {
			const dir = joinPath(root.slice(0, 2) + '\\', bin);
			let names: string[] = [];
			try {
				names = await c.host.kernel.fs.readdir(posixOf(c, dir));
			} catch {
				continue;
			}
			for (const n of names) {
				if (/^desktop\.ini$/i.test(n)) continue;
				try {
					await c.host.kernel.fs.rm(posixOf(c, joinPath(dir, n)), { recursive: true });
				} catch {
					// an entry in use stays in the bin
				}
			}
		}
	}
	c.ret(S_OK);
});

// LocalizedResourceName in the folder's desktop.ini, or the file's entry in its parent's
def(SH, 'SHGetLocalizedName', 4, async (c) => {
	const [pPath, pModule, cch, pId] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (pPath === 0 || pModule === 0 || pId === 0) return c.ret(E_INVALIDARG);
	const path = c.fullPath(c.mem.readWString(pPath));
	let value: string | null = null;
	if (await isDirectory(c, path))
		value = iniGet(
			(await readText(c, joinPath(path, 'desktop.ini')))?.text ?? '',
			'.ShellClassInfo',
			'LocalizedResourceName'
		);
	if (value === null)
		value = iniGet(
			(await readText(c, joinPath(dirName(path), 'desktop.ini')))?.text ?? '',
			'LocalizedFileNames',
			baseName(path)
		);
	if (value === null || !value.startsWith('@')) return c.ret(E_FAIL);
	const r = parseIconLocation(value.slice(1));
	c.putStr(pModule, r.file, cch, true);
	c.mem.writeU32(pId, Math.abs(r.index));
	c.ret(S_OK);
});

// SHFOLDERCUSTOMSETTINGS against the folder's desktop.ini
def(SH, 'SHGetSetFolderCustomSettings', 3, async (c) => {
	const [pfcs, pPath, mode] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pfcs === 0 || pPath === 0) return c.ret(E_INVALIDARG);
	const dir = c.fullPath(c.mem.readWString(pPath));
	if (!(await isDirectory(c, dir))) return c.ret(hresultWin32(ERROR_PATH_NOT_FOUND));
	const iniPath = joinPath(dir, 'desktop.ini');
	const cur = (await readText(c, iniPath)) ?? { text: '', utf16: false };
	const mask = c.mem.readU32(pfcs + 4);
	const S = '.ShellClassInfo';
	const field = (o: number): number => c.mem.readU32(pfcs + o);
	if ((mode & 2) !== 0) {
		// FCS_FORCEWRITE, FCS_WRITE
		let text = cur.text;
		if (mask & 0x4) text = iniSet(text, S, 'InfoTip', c.mem.readWString(field(24)));
		if (mask & 0x8) text = iniSet(text, S, 'CLSID', field(32) !== 0 ? readGuid(c.mem, field(32)) : null);
		if (mask & 0x10) {
			const icon = field(40) !== 0 ? c.mem.readWString(field(40)) : '';
			const idx = c.mem.readI32(pfcs + 48);
			if (nt6(c)) text = iniSet(text, S, 'IconResource', icon ? `${icon},${idx}` : null);
			else {
				text = iniSet(text, S, 'IconFile', icon || null);
				text = iniSet(text, S, 'IconIndex', icon ? String(idx) : null);
			}
		}
		if (mask & 0x20) text = iniSet(text, S, 'Logo', field(52) !== 0 ? c.mem.readWString(field(52)) || null : null);
		if (mask & 0x40) text = iniSet(text, S, 'Flags', String(field(36)));
		if (!(await writeText(c, iniPath, text, cur.utf16))) return c.ret(E_FAIL);
		return c.ret(S_OK);
	}
	const get = (k: string): string => iniGet(cur.text, S, k) ?? '';
	if (mask & 0x4 && field(24) !== 0) c.putStr(field(24), get('InfoTip'), field(28), true);
	if (mask & 0x8 && field(32) !== 0)
		writeGuid(c.mem, field(32), get('CLSID') || '{00000000-0000-0000-0000-000000000000}');
	if (mask & 0x10 && field(40) !== 0) {
		const res = iniGet(cur.text, S, 'IconResource');
		const loc =
			res !== null
				? parseIconLocation(res)
				: { file: get('IconFile'), index: parseInt(get('IconIndex') || '0', 10) || 0 };
		c.putStr(field(40), loc.file, field(44), true);
		c.mem.writeU32(pfcs + 48, loc.index >>> 0);
	}
	if (mask & 0x20 && field(52) !== 0) c.putStr(field(52), get('Logo'), field(56), true);
	if (mask & 0x40) c.mem.writeU32(pfcs + 36, parseInt(get('Flags') || '0', 10) >>> 0);
	c.ret(S_OK);
});

// "Shortcut to X.lnk" on XP and earlier, "X - Shortcut.lnk" on Vista and later
def(SH, ['SHGetNewLinkInfoA', 'SHGetNewLinkInfoW'], 5, async (c) => {
	const [pTo, pDir, pName, pfMustCopy, flags] = Array.from({ length: 5 }, (_, i) => c.arg(i));
	if (pTo === 0 || pDir === 0 || pName === 0) return c.ret(0);
	if (pfMustCopy !== 0) c.mem.writeU32(pfMustCopy, 0);
	let target: string | null;
	if ((flags & 1) !== 0)
		target = (await decodePidl(c, pTo))?.path ?? null; // SHGNLI_PIDL
	else target = c.str(pTo);
	if (!target) return c.ret(0);
	let stem = baseName(target);
	if (/^[a-zA-Z]:\\?$/.test(stem)) stem = `Drive ${stem[0].toUpperCase()}`;
	if ((flags & 2) !== 0) stem = nt6(c) ? `${stem} - Shortcut` : `Shortcut to ${stem}`; // SHGNLI_PREFIXNAME
	const ext = (flags & 8) !== 0 ? '' : '.lnk'; // SHGNLI_NOLNK
	const dir = c.str(pDir);
	const name = (flags & 4) !== 0 ? joinPath(dir, stem + ext) : await uniqueName(c, dir, stem + ext); // SHGNLI_NOUNIQUE
	c.putStr(pName, name, MAX_PATH);
	c.ret(1);
});

def(SH, 'WriteCabinetState', 1, (c) => {
	const pcs = c.arg(0);
	if (pcs === 0) return c.ret(0);
	const len = Math.max(4, Math.min(c.mem.readU16(pcs), 64));
	registry(c).setValue('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\CabinetState', 'Settings', {
		type: RegValueType.REG_BINARY,
		data: c.mem.readBytes(pcs, len),
	});
	c.ret(1);
});

// SHELLFLAGSTATE bits from the Explorer\Advanced settings
def(SH, 'SHGetSettings', 2, (c) => {
	const [p, mask] = [c.arg(0), c.arg(1)];
	if (p === 0) return c.ret(0);
	const adv = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced';
	const d = (name: string, fallback: number): number => regDword(c, adv, name, fallback);
	const bits: Array<[number, number, boolean]> = [
		[0x1, 0, d('Hidden', 2) === 1], // SSF_SHOWALLOBJECTS
		[0x2, 1, d('HideFileExt', 1) === 0], // SSF_SHOWEXTENSIONS
		[0x8000, 2, d('NoConfirmRecycle', 0) !== 0], // SSF_NOCONFIRMRECYCLE
		[0x20, 3, d('ShowSuperHidden', 0) !== 0], // SSF_SHOWSYSFILES
		[0x8, 4, d('ShowCompColor', 0) !== 0], // SSF_SHOWCOMPCOLOR
		[0x80, 5, true], // SSF_DOUBLECLICKINWEBVIEW
		[0x200, 6, false], // SSF_DESKTOPHTML
		[0x400, 7, d('ClassicViewState', 0) !== 0], // SSF_WIN95CLASSIC
		[0x800, 8, d('DontPrettyPath', 0) !== 0], // SSF_DONTPRETTYPATH
		[0x100, 9, d('ShowAttribCol', 0) !== 0], // SSF_SHOWATTRIBCOL
		[0x1000, 10, d('MapNetDrvBtn', 0) !== 0], // SSF_MAPNETDRVBUTTON
		[0x2000, 11, d('ShowInfoTip', 1) !== 0], // SSF_SHOWINFOTIP
		[0x4000, 12, d('HideIcons', 0) !== 0], // SSF_HIDEICONS
		[0x80_0000, 13, d('AutoCheckSelect', 0) !== 0], // SSF_AUTOCHECKSELECT
		[0x100_0000, 14, d('IconsOnly', 0) !== 0], // SSF_ICONSONLY
	];
	let v = c.mem.readU32(p);
	for (const [m, bit, on] of bits) {
		if ((mask & m) === 0) continue;
		v = on ? v | (1 << bit) : v & ~(1 << bit);
	}
	c.mem.writeU32(p, v >>> 0);
	c.ret(0);
});

def(SH, 'AssocGetDetailsOfPropKey', 5, (c) => {
	const [pv, pfFound] = [c.arg(3), c.arg(4)];
	if (pv !== 0) c.mem.zero(pv, 16);
	if (pfFound !== 0) c.mem.writeU32(pfFound, 0);
	c.ret(S_OK);
});

// no explorer process object is registered (SHSetInstanceExplorer keeps none)
def(SH, 'SHGetInstanceExplorer', 1, (c) => {
	if (c.arg(0) !== 0) c.mem.writeU32(c.arg(0), 0);
	c.ret(E_FAIL);
});
def(SH, 'SHEnableServiceObject', 2, (c) => c.ret(S_OK));

def(SH, 'SHCreateDefClassObject', 5, (c) => {
	const [riid, ppv, create, pcRefDll, riidInst] = Array.from({ length: 5 }, (_, i) => c.arg(i));
	if (ppv === 0) return c.ret(E_POINTER);
	c.mem.writeU32(ppv, 0);
	if (iidAt(c, riid) !== IID_ICLASSFACTORY) return c.ret(E_NOINTERFACE);
	if (create === 0) return c.ret(E_INVALIDARG);
	if (pcRefDll !== 0) c.mem.writeU32(pcRefDll, c.mem.readU32(pcRefDll) + 1);
	c.mem.writeU32(
		ppv,
		defClassFactory.create(c, { create, pcRefDll, riidInst: riidInst !== 0 ? readGuid(c.mem, riidInst) : null })
	);
	c.ret(S_OK);
});

// ---------------------------------------------------------------------------
// dialogs

// "System Settings Change": asks to restart and exits Windows on Yes
async function restartDialog(c: CoverageCall, hwnd: number, prompt: string, ewx: number): Promise<number> {
	const text = `${prompt ? `${prompt}\n` : ''}You must restart your computer before the new settings will take effect.\n\nDo you want to restart your computer now?`;
	// MB_YESNO | MB_ICONQUESTION
	const r = await callWithStrings(c, 'user32.dll', 'MessageBoxW', [hwnd, text, 'System Settings Change', 0x24]);
	if (r === 6) await c.callHle('user32.dll', 'ExitWindowsEx', [ewx || 2, 0]); // IDYES; EWX_REBOOT
	return r;
}

def(SH, 'RestartDialog', 3, async (c) => {
	const p = c.arg(1);
	c.ret(await restartDialog(c, c.arg(0), p !== 0 ? c.mem.readWString(p) : '', c.arg(2)));
});

def(SH, 'RestartDialogEx', 4, async (c) => {
	const p = c.arg(1);
	c.ret(await restartDialog(c, c.arg(0), p !== 0 ? c.mem.readWString(p) : '', c.arg(2)));
});

// no icon chooser window exists: the caller keeps its icon, as on Cancel
def(SH, 'PickIconDlg', 4, (c) => c.ret(0));

def(SH, 'GetFileNameFromBrowse', 7, async (c) => {
	const [hwnd, pFile, cch, pDir, pDefExt, pFilter, pTitle] = Array.from({ length: 7 }, (_, i) => c.arg(i));
	const wide = unicodeOs(c);
	// OPENFILENAME (76 bytes): hwndOwner 4, lpstrFilter 12, lpstrFile 28, nMaxFile 32,
	// lpstrInitialDir 44, lpstrTitle 48, Flags 52, lpstrDefExt 60
	const ofn = c.scratch(76);
	c.mem.writeU32(ofn, 76);
	c.mem.writeU32(ofn + 4, hwnd);
	c.mem.writeU32(ofn + 12, pFilter);
	c.mem.writeU32(ofn + 28, pFile);
	c.mem.writeU32(ofn + 32, cch);
	c.mem.writeU32(ofn + 44, pDir);
	c.mem.writeU32(ofn + 48, pTitle);
	c.mem.writeU32(ofn + 52, 0x0008_1800); // OFN_EXPLORER | OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST
	c.mem.writeU32(ofn + 60, pDefExt);
	try {
		c.ret(await c.callHle('comdlg32.dll', wide ? 'GetOpenFileNameW' : 'GetOpenFileNameA', [ofn]));
	} finally {
		c.mem.heapFree(ofn);
	}
});

def(SH, 'SHOutOfMemoryMessageBox', 3, async (c) => {
	const [hwnd, pCaption, type] = [c.arg(0), c.arg(1), c.arg(2)];
	const caption = pCaption !== 0 ? c.mem.readCString(pCaption) : 'Error';
	c.ret(
		await callWithStrings(c, 'user32.dll', 'MessageBoxW', [
			hwnd,
			'Not enough storage is available to complete this operation.',
			caption,
			type | 0x10,
		])
	);
});

// the find window is not part of this shell
def(SH, 'SHFindFiles', 2, (c) => c.ret(0));
def(SH, 'SHStartNetConnectionDialog', 3, (c) => c.ret(hresultWin32(ERROR_NO_NETWORK)));
def(SH, 'SHValidateUNC', 3, (c) => {
	const p = c.arg(1);
	const s = p !== 0 ? c.mem.readWString(p) : '';
	c.fail(s.startsWith('\\\\') ? ERROR_BAD_NETPATH : ERROR_INVALID_PARAMETER);
});

// ---------------------------------------------------------------------------
// drives, OLE, odds and ends

def(SH, 'IsNetDrive', 1, (c) => c.ret(0));
def(SH, 'InvalidateDriveType', 1, (c) => c.ret(0));
def(SH, 'RealDriveTypeFlags', 2, async (c) => {
	const d = c.arg(0);
	if (d > 25) return c.ret(0);
	c.ret(await callWithStrings(c, 'kernel32.dll', 'GetDriveTypeW', [`${String.fromCharCode(65 + d)}:\\`]));
});
def(SH, 'SHLoadOLE', 1, (c) => c.ret(S_OK));
def(SH, 'SignalFileOpen', 1, (c) => c.ret(1));
def(SH, 'SHWaitForFileToOpen', 3, (c) => c.ret(0));
def(SH, 'SetAppStartingCursor', 2, (c) => c.ret(0));
def(SH, 'SHShellFolderView_Message', 3, (c) => c.ret(0));
def(SH, 'ArrangeWindows', 5, (c) => c.ret(0));
def(SH, 'SHHandleDiskFull', 2, (c) => c.ret(0));
def(SH, 'SHAbortInvokeCommand', 0, (c) => c.ret(1));
def(SH, 'RLBuildListOfPaths', 0, (c) => c.ret(0));

// ---------------------------------------------------------------------------
// FileMenu_*: the owner-drawn folder menus, over plain user32 menus

def(SH, 'FileMenu_DeleteAllItems', 1, async (c) => {
	const h = c.arg(0);
	const n = (await c.callHle('user32.dll', 'GetMenuItemCount', [h])) | 0;
	for (let i = n - 1; i >= 0; i--) await c.callHle('user32.dll', 'DeleteMenu', [h, i, 0x400]);
	c.ret(1);
});
def(SH, 'FileMenu_DrawItem', 2, (c) => c.ret(0));
def(SH, 'FileMenu_FindSubMenuByPidl', 2, (c) => c.ret(0));
def(SH, 'FileMenu_GetLastSelectedItemPidls', 3, (c) => {
	if (c.arg(1) !== 0) c.mem.writeU32(c.arg(1), 0);
	if (c.arg(2) !== 0) c.mem.writeU32(c.arg(2), 0);
	c.ret(0);
});
def(SH, 'FileMenu_HandleMenuChar', 2, (c) => c.ret(0));
def(SH, 'FileMenu_InitMenuPopup', 1, (c) => c.ret(1));
def(SH, 'FileMenu_InsertUsingPidl', 6, (c) => c.ret(0));
def(SH, 'FileMenu_Invalidate', 1, (c) => c.ret(0));
def(SH, 'FileMenu_MeasureItem', 2, (c) => c.ret(0));
def(SH, 'FileMenu_AppendItem', 6, async (c) => {
	const [h, pText, id, , hPopup] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	const wide = unicodeOs(c);
	// FM_SEPARATOR is the text pointer (LPCTSTR)1
	if (pText === 1) return c.ret(await c.callHle('user32.dll', 'AppendMenuW', [h, 0x800, 0, 0]));
	const flags = hPopup !== 0 ? 0x10 : 0; // MF_POPUP
	c.ret(await c.callHle('user32.dll', wide ? 'AppendMenuW' : 'AppendMenuA', [h, flags, hPopup || id, pText]));
});
def(SH, 'FileMenu_TrackPopupMenuEx', 6, (c) => c.tailCall('user32.dll', 'TrackPopupMenuEx'));
def(SH, 'FileMenu_DeleteItemByCmd', 2, async (c) =>
	c.ret(await c.callHle('user32.dll', 'DeleteMenu', [c.arg(0), c.arg(1), 0]))
);
def(SH, 'FileMenu_DeleteItemByIndex', 2, async (c) =>
	c.ret(await c.callHle('user32.dll', 'DeleteMenu', [c.arg(0), c.arg(1), 0x400]))
);
def(SH, 'FileMenu_DeleteItemByFirstID', 2, async (c) => {
	const [h, id] = [c.arg(0), c.arg(1)];
	const first = await c.callHle('user32.dll', 'GetMenuItemID', [h, 0]);
	c.ret(first === id ? await c.callHle('user32.dll', 'DeleteMenu', [h, 0, 0x400]) : 0);
});
def(SH, 'FileMenu_DeleteSeparator', 1, async (c) => {
	const h = c.arg(0);
	// a separator reports item id 0
	const id = await c.callHle('user32.dll', 'GetMenuItemID', [h, 0]);
	c.ret(id === 0 ? await c.callHle('user32.dll', 'DeleteMenu', [h, 0, 0x400]) : 0);
});
def(SH, 'FileMenu_Destroy', 1, async (c) => {
	await c.callHle('user32.dll', 'DestroyMenu', [c.arg(0)]);
	c.ret(0);
});
def(SH, 'FileMenu_AbortInitMenu', 0, (c) => c.ret(0));
def(SH, 'FileMenu_AppendFilesForPidl', 3, (c) => c.ret(0));
def(SH, 'FileMenu_AddFilesForPidl', 7, (c) => c.ret(0));
def(SH, 'FileMenu_GetItemExtent', 2, (c) => c.ret(0));

// ---------------------------------------------------------------------------
// property sheet extension arrays: shell extension DLLs are not loaded here,
// so the documented answer for "no handlers" (NULL, no pages) applies

def(SH, 'SHCreatePropSheetExtArray', 3, (c) => c.ret(0));
def(SH, 'SHCreatePropSheetExtArrayEx', 4, (c) => c.ret(0));
def(SH, 'SHAddFromPropSheetExtArray', 3, (c) => c.ret(0));
def(SH, 'SHReplaceFromPropSheetExtArray', 4, (c) => c.ret(0));
def(SH, 'SHDestroyPropSheetExtArray', 1, (c) => c.ret(0));

// ---------------------------------------------------------------------------
// PifMgr: program information for MS-DOS programs, kept per handle by group

const pifs = new Map<number, Map<string, Uint8Array>>();
let nextPif = 0x5100;

def(SH, 'PifMgr_OpenProperties', 4, (c) => {
	const h = (nextPif += 4);
	pifs.set(h, new Map());
	c.ret(h);
});
def(SH, 'PifMgr_GetProperties', 5, (c) => {
	const [h, pGroup, p, cb] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	const props = pifs.get(h);
	if (props === undefined) return c.ret(0);
	const group = pGroup !== 0 && pGroup > 0xffff ? c.mem.readCString(pGroup) : String(pGroup);
	const data = props.get(group) ?? new Uint8Array(cb);
	const n = Math.min(cb, data.length);
	if (p !== 0 && n > 0) c.mem.writeBytes(p, data.subarray(0, n));
	c.ret(n);
});
def(SH, 'PifMgr_SetProperties', 5, (c) => {
	const [h, pGroup, p, cb] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	const props = pifs.get(h);
	if (props === undefined || p === 0) return c.ret(0);
	const group = pGroup !== 0 && pGroup > 0xffff ? c.mem.readCString(pGroup) : String(pGroup);
	props.set(group, c.mem.readBytes(p, cb));
	c.ret(cb);
});
// NULL on success
def(SH, 'PifMgr_CloseProperties', 2, (c) => {
	const h = c.arg(0);
	c.ret(pifs.delete(h) ? 0 : h);
});

// ---------------------------------------------------------------------------
// ordinal imports: Wine's spec names each ordinal, the named export does the work

const ORDINALS: ReadonlyArray<readonly [number, string]> = [
	[9, 'PifMgr_OpenProperties'],
	[10, 'PifMgr_GetProperties'],
	[11, 'PifMgr_SetProperties'],
	[13, 'PifMgr_CloseProperties'],
	[15, 'ILGetDisplayName'],
	[20, 'ILGlobalClone'],
	[24, 'ILFindChild'],
	[26, 'ILLoadFromStream'],
	[27, 'ILSaveToStream'],
	[29, 'PathIsRoot'],
	[30, 'PathBuildRoot'],
	[31, 'PathFindExtension'],
	[32, 'PathAddBackslash'],
	[33, 'PathRemoveBlanks'],
	[35, 'PathRemoveFileSpec'],
	[36, 'PathAppend'],
	[37, 'PathCombine'],
	[39, 'PathIsUNC'],
	[40, 'PathIsRelative'],
	[43, 'PathIsExe'],
	[45, 'PathFileExists'],
	[47, 'PathMakeUniqueName'],
	[48, 'PathSetDlgItemPath'],
	[49, 'PathQualify'],
	[51, 'PathResolve'],
	[55, 'PathQuoteSpaces'],
	[56, 'PathUnquoteSpaces'],
	[57, 'PathGetDriveNumber'],
	[58, 'ParseField'],
	[59, 'RestartDialog'],
	[62, 'PickIconDlg'],
	[63, 'GetFileNameFromBrowse'],
	[65, 'InvalidateDriveType'],
	[66, 'IsNetDrive'],
	[70, 'SHCreateDefClassObject'],
	[73, 'SHShellFolderView_Message'],
	[75, 'PathYetAnotherMakeUniqueName'],
	[78, 'OleStrToStrN'],
	[79, 'StrToOleStrN'],
	[83, 'CIDLData_CreateFromIDArray'],
	[87, 'SHRevokeDragDrop'],
	[90, 'SHFindFiles'],
	[92, 'PathGetShortPath'],
	[93, 'Win32CreateDirectory'],
	[96, 'StrRetToStrN'],
	[97, 'SHWaitForFileToOpen'],
	[98, 'SHGetRealIDL'],
	[99, 'SetAppStartingCursor'],
	[103, 'SignalFileOpen'],
	[104, 'FileMenu_DeleteAllItems'],
	[105, 'FileMenu_DrawItem'],
	[106, 'FileMenu_FindSubMenuByPidl'],
	[107, 'FileMenu_GetLastSelectedItemPidls'],
	[108, 'FileMenu_HandleMenuChar'],
	[109, 'FileMenu_InitMenuPopup'],
	[110, 'FileMenu_InsertUsingPidl'],
	[111, 'FileMenu_Invalidate'],
	[112, 'FileMenu_MeasureItem'],
	[115, 'FileMenu_AppendItem'],
	[116, 'FileMenu_TrackPopupMenuEx'],
	[117, 'FileMenu_DeleteItemByCmd'],
	[118, 'FileMenu_Destroy'],
	[119, 'IsLFNDrive'],
	[120, 'FileMenu_AbortInitMenu'],
	[121, 'SHFlushClipboard'],
	[124, 'FileMenu_AppendFilesForPidl'],
	[125, 'FileMenu_AddFilesForPidl'],
	[126, 'SHOutOfMemoryMessageBox'],
	[127, 'SHWinHelp'],
	[129, 'DAD_AutoScroll'],
	[131, 'DAD_DragEnterEx'],
	[136, 'DAD_SetDragImage'],
	[140, 'FileMenu_DeleteItemByIndex'],
	[141, 'FileMenu_DeleteItemByFirstID'],
	[142, 'FileMenu_DeleteSeparator'],
	[144, 'FileMenu_GetItemExtent'],
	[146, 'RLBuildListOfPaths'],
	[147, 'SHCLSIDFromString'],
	[148, 'SHMapIDListToImageListIndexAsync'],
	[151, 'SHLoadOLE'],
	[153, 'ILGetNext'],
	[156, 'ILGlobalFree'],
	[159, 'PathIsDirectory'],
	[161, 'SHRunControlPanel'],
	[163, 'StrToOleStr'],
	[166, 'CallCPLEntry16'],
	[167, 'SHAddFromPropSheetExtArray'],
	[168, 'SHCreatePropSheetExtArray'],
	[169, 'SHDestroyPropSheetExtArray'],
	[170, 'SHReplaceFromPropSheetExtArray'],
	[171, 'PathCleanupSpec'],
	[173, 'SHValidateUNC'],
	[175, 'SHGetSpecialFolderPath'],
	[180, 'SHGetNewLinkInfoW'],
	[182, 'ShellMessageBoxW'],
	[184, 'ArrangeWindows'],
	[185, 'SHHandleDiskFull'],
	[194, 'SHCreatePropSheetExtArrayEx'],
	[198, 'SHAbortInvokeCommand'],
	[202, 'SHLocalReAlloc'],
	[203, 'AddCommasW'],
	[215, 'SHStartNetConnectionDialog'],
	[249, 'PathParseIconLocation'],
	[250, 'PathRemoveExtension'],
	[251, 'PathRemoveArgs'],
	[510, 'SHRegQueryValueW'],
	[512, 'SHRegDeleteKeyW'],
	[520, 'SHAllocShared'],
	[521, 'SHLockShared'],
	[522, 'SHUnlockShared'],
	[523, 'SHFreeShared'],
	[525, 'RealDriveTypeFlags'],
	[643, 'SHChangeNotifyReceive'],
	[646, 'SHChangeRegistrationReceive'],
	[647, 'ReceiveAddToRecentDocs'],
	[648, 'SHWaitOp_Operate'],
	[652, 'WriteCabinetState'],
	[653, 'PathProcessCommand'],
	[709, 'SHGetSetFolderCustomSettings'],
	[730, 'RestartDialogEx'],
];

for (const [ord, name] of ORDINALS) defForward(SH, `Ordinal#${ord}`, SH, name);
