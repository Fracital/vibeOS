// user32, gdi32, dwmapi and comctl32 exports that no other handler takes: the
// old ChangeMenu entry point, DDEML data handles, the DlgDirList family over the
// file system, window and user object queries, DWM thumbnails, the task dialog
// and the Windows 8 to 10 private DPI and DirectComposition exports, which act
// as on a 96 DPI machine with no DXGI shared surfaces.

import { CoverageCall, def } from './apiCoverageCore';

const U32 = 'user32.dll';
const G32 = 'gdi32.dll';
const K32 = 'kernel32.dll';
const ERROR_INVALID_HANDLE = 6;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_INSUFFICIENT_BUFFER = 122;
const ERROR_INVALID_FLAGS = 1004;
const ERROR_PRIVILEGE_NOT_HELD = 1314;
const ERROR_INVALID_WINDOW_HANDLE = 1400;
const ERROR_LISTBOX_ID_NOT_FOUND = 1416;
const ERROR_NO_WILDCARD_CHARACTERS = 1417;
const ERROR_CONTROL_ID_NOT_FOUND = 1421;
const ERROR_NOT_SUPPORTED = 50;
const S_OK = 0;
const E_INVALIDARG = 0x8007_0057;
const E_HANDLE = 0x8007_0006;
const DESKTOP_HWND = 0x0001_0000;

interface WindowView {
	hwnd: number;
	parentHwnd: number;
	className: string;
	style: number;
	width: number;
	height: number;
	isStandardControl?: boolean;
	ansiProc?: boolean;
}

const win = (c: CoverageCall, hwnd: number): WindowView | undefined =>
	c.host.windows.get(hwnd >>> 0) as unknown as WindowView | undefined;

const free = (c: CoverageCall, ...ptrs: number[]): void => {
	for (const p of ptrs) if (p !== 0) c.mem.heapFree(p);
};

const wstr = (c: CoverageCall, s: string): number => c.allocStr(s, true);

// ---------------------------------------------------------------------------
// security descriptors: self-relative and absolute forms, shared with the
// advapi32 pack (MakeAbsoluteSD) and used for user object security here

export interface SdParts {
	control: number;
	owner: Uint8Array | null;
	group: Uint8Array | null;
	dacl: Uint8Array | null;
	sacl: Uint8Array | null;
}

const SE_OWNER_DEFAULTED = 0x0001;
const SE_GROUP_DEFAULTED = 0x0002;
const SE_DACL_PRESENT = 0x0004;
const SE_SACL_PRESENT = 0x0010;
export const SE_SELF_RELATIVE = 0x8000;

export const sidLength = (c: CoverageCall, p: number): number => 8 + 4 * c.mem.readU8(p + 1);

export function readSid(c: CoverageCall, p: number): Uint8Array | null {
	if (p === 0) return null;
	const n = c.mem.readU8(p + 1);
	if (c.mem.readU8(p) !== 1 || n > 15) return null;
	return new Uint8Array(c.mem.readBytes(p, 8 + 4 * n));
}

function readAcl(c: CoverageCall, p: number): Uint8Array | null {
	if (p === 0) return null;
	const size = c.mem.readU16(p + 2);
	if (size < 8) return null;
	return new Uint8Array(c.mem.readBytes(p, size));
}

// SECURITY_DESCRIPTOR in either form: Revision, Sbz1, Control, then four
// pointers (absolute) or four offsets from the start (SE_SELF_RELATIVE)
export function readSd(c: CoverageCall, p: number): SdParts | null {
	if (p === 0 || c.mem.readU8(p) !== 1) return null;
	const control = c.mem.readU16(p + 2);
	const rel = (control & SE_SELF_RELATIVE) !== 0;
	const at = (off: number): number => {
		const v = c.mem.readU32(p + off);
		if (v === 0) return 0;
		return rel ? (p + v) >>> 0 : v;
	};
	return {
		control,
		owner: readSid(c, at(4)),
		group: readSid(c, at(8)),
		sacl: control & SE_SACL_PRESENT ? readAcl(c, at(12)) : null,
		dacl: control & SE_DACL_PRESENT ? readAcl(c, at(16)) : null,
	};
}

// self-relative layout: header, then owner, group, SACL, DACL
export function buildSelfRelativeSd(parts: SdParts): Uint8Array {
	const size =
		20 +
		(parts.owner?.length ?? 0) +
		(parts.group?.length ?? 0) +
		(parts.sacl?.length ?? 0) +
		(parts.dacl?.length ?? 0);
	const out = new Uint8Array(size);
	const dv = new DataView(out.buffer);
	let control = (parts.control & ~(SE_DACL_PRESENT | SE_SACL_PRESENT)) | SE_SELF_RELATIVE;
	if (parts.dacl) control |= SE_DACL_PRESENT;
	if (parts.sacl) control |= SE_SACL_PRESENT;
	out[0] = 1;
	dv.setUint16(2, control, true);
	let off = 20;
	const put = (slot: number, b: Uint8Array | null): void => {
		if (!b) return;
		out.set(b, off);
		dv.setUint32(slot, off, true);
		off += b.length;
	};
	put(4, parts.owner);
	put(8, parts.group);
	put(12, parts.sacl);
	put(16, parts.dacl);
	return out;
}

export function sidBytes(authority: number, subs: readonly number[]): Uint8Array {
	const b = new Uint8Array(8 + subs.length * 4);
	const dv = new DataView(b.buffer);
	b[0] = 1;
	b[1] = subs.length;
	b[7] = authority;
	subs.forEach((s, i) => dv.setUint32(8 + i * 4, s >>> 0, true));
	return b;
}

// ACL of ACCESS_ALLOWED_ACE entries
export function allowAcl(entries: ReadonlyArray<[Uint8Array, number]>): Uint8Array {
	const size = 8 + entries.reduce((n, [sid]) => n + 8 + sid.length, 0);
	const out = new Uint8Array(size);
	const dv = new DataView(out.buffer);
	out[0] = 2; // ACL_REVISION
	dv.setUint16(2, size, true);
	dv.setUint16(4, entries.length, true);
	let off = 8;
	for (const [sid, mask] of entries) {
		out[off] = 0; // ACCESS_ALLOWED_ACE_TYPE
		dv.setUint16(off + 2, 8 + sid.length, true);
		dv.setUint32(off + 4, mask >>> 0, true);
		out.set(sid, off + 8);
		off += 8 + sid.length;
	}
	return out;
}

export const SID_SYSTEM = sidBytes(5, [18]);
export const SID_ADMINISTRATORS = sidBytes(5, [32, 544]);
// the interactive user, the same SID GetUserObjectInformation(UOI_USER_SID) reports
export const SID_USER = sidBytes(5, [21, 3623811015, 3361044348, 30300820, 1001]);

// ---------------------------------------------------------------------------
// ChangeMenuA(hMenu, cmd, lpszNewItem, cmdInsert, flags): the Windows 2 entry
// point, routed by its MF_ flags to the menu call it stands for

const MF_SEPARATOR = 0x0800;
const MF_CHANGE = 0x0080;
const MF_APPEND = 0x0100;
const MF_DELETE = 0x0200;
const MF_REMOVE = 0x1000;
const MF_BYPOSITION = 0x0400;
const MF_HELP = 0x4000;

def(U32, ['ChangeMenuA', 'ChangeMenuW'], 5, async (c) => {
	const [hMenu, cmd, item, id] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	let flags = c.arg(4);
	const sfx = c.wide ? 'W' : 'A';
	if (flags & MF_SEPARATOR && cmd === 0 && !(flags & MF_CHANGE)) flags |= MF_APPEND;
	if (item === 0) flags |= MF_SEPARATOR;
	if (flags & MF_REMOVE)
		return c.ret(await c.callHle(U32, 'RemoveMenu', [hMenu, cmd, ((flags & ~MF_REMOVE) | MF_BYPOSITION) >>> 0]));
	if (flags & MF_DELETE) return c.ret(await c.callHle(U32, 'DeleteMenu', [hMenu, cmd, flags & ~MF_DELETE]));
	if (flags & MF_CHANGE) {
		const f = flags & ~MF_CHANGE & (0x07f | MF_HELP | MF_BYPOSITION | MF_SEPARATOR);
		return c.ret(await c.callHle(U32, `ModifyMenu${sfx}`, [hMenu, cmd, f, id, item]));
	}
	if (flags & MF_APPEND) return c.ret(await c.callHle(U32, `AppendMenu${sfx}`, [hMenu, flags & ~MF_APPEND, id, item]));
	c.ret(await c.callHle(U32, `InsertMenu${sfx}`, [hMenu, cmd, flags, id, item]));
});

// ---------------------------------------------------------------------------
// CreateWindowIndirect(CREATEWINDOWINDIRECT*): the Windows 8 private form of
// CreateWindowInBandEx with its arguments in a structure { cbSize, lpszClass,
// lpszName, style, exStyle, x, y, cx, cy, hwndParent, hMenu, hInstance,
// lpParam, dwBand, dwTypeFlags }

def(U32, 'CreateWindowIndirect', 1, async (c) => {
	const p = c.arg(0);
	if (p === 0 || c.mem.readU32(p) < 0x34) return c.fail(ERROR_INVALID_PARAMETER);
	const f = (i: number): number => c.mem.readU32(p + i * 4);
	c.ret(
		await c.callHle(U32, 'CreateWindowExW', [f(4), f(1), f(2), f(3), f(5), f(6), f(7), f(8), f(9), f(10), f(11), f(12)])
	);
});

// ---------------------------------------------------------------------------
// DDEML data handles: a block on the process heap holding the data after a
// wStatus/wFmt header (no header for HDATA_EXECUTE data), as the DDE
// transaction calls pass them

const HDATA_APPOWNED = 0x0001;
const HDATA_EXECUTE = 0x4000;
const DDE_FRELEASE = 0x2000;
const DMLERR_INVALIDPARAMETER = 0x4006;
const CF_FORMATS_WITH_HANDLES = new Set([3, 8, 2, 0x82, 9, 14, 0x8e]);

interface DdeData {
	block: number;
	size: number;
	flags: number;
	locks: number;
}
const ddeData = new Map<number, DdeData>();
let nextDdeData = 0x00dd_0004;

const ddeHeader = (d: DdeData): number => (d.flags & HDATA_EXECUTE ? 0 : 4);

def(U32, 'DdeCreateDataHandle', 7, (c) => {
	const [idInst, pSrc, cbIn, cbOff, hszItem, wFmt, afCmd] = [0, 1, 2, 3, 4, 5, 6].map((i) => c.arg(i));
	let cb = cbIn;
	if (cb === 0xffff_ffff) return c.ret(0);
	if (idInst === 0 || afCmd & ~HDATA_APPOWNED) return c.fail(DMLERR_INVALIDPARAMETER);
	if (cb + cbOff < 4 && pSrc === 0 && CF_FORMATS_WITH_HANDLES.has(wFmt & 0xffff)) cb += 4;
	const flags = hszItem !== 0 ? afCmd : afCmd | HDATA_EXECUTE;
	const hdr = flags & HDATA_EXECUTE ? 0 : 4;
	const size = cb + cbOff + hdr;
	const block = c.mem.heapAlloc(Math.max(4, size), true);
	if (block === 0) return c.fail(0x4008); // DMLERR_MEMORY_ERROR
	if (hdr) {
		c.mem.writeU16(block, afCmd & HDATA_APPOWNED ? 0 : DDE_FRELEASE);
		c.mem.writeU16(block + 2, wFmt & 0xffff);
	}
	if (pSrc !== 0 && cb > 0) c.mem.writeBytes(block + hdr + cbOff, c.mem.readBytes(pSrc, cb));
	const h = nextDdeData;
	nextDdeData += 4;
	ddeData.set(h, { block, size, flags, locks: 0 });
	c.ret(h);
});

def(U32, 'DdeAddData', 4, (c) => {
	const [h, pSrc, cb] = [c.arg(0), c.arg(1), c.arg(2)];
	const d = ddeData.get(h);
	if (!d) return c.fail(DMLERR_INVALIDPARAMETER);
	const off = c.arg(3) + ddeHeader(d);
	if (cb + off > d.size) {
		const grown = c.mem.heapAlloc(cb + off, true);
		if (grown === 0) return c.fail(0x4008);
		c.mem.writeBytes(grown, c.mem.readBytes(d.block, d.size));
		c.mem.heapFree(d.block);
		d.block = grown;
		d.size = cb + off;
	}
	if (pSrc !== 0 && cb > 0) c.mem.writeBytes(d.block + off, c.mem.readBytes(pSrc, cb));
	c.ret(h);
});

def(U32, 'DdeGetData', 4, (c) => {
	const [h, pDst, cbMax] = [c.arg(0), c.arg(1), c.arg(2)];
	const d = ddeData.get(h);
	if (!d) return c.fail(DMLERR_INVALIDPARAMETER);
	const off = c.arg(3) + ddeHeader(d);
	if (off >= d.size) return c.fail(DMLERR_INVALIDPARAMETER);
	if (pDst === 0) return c.ret(d.size - off);
	const n = Math.min(cbMax, d.size - off);
	if (n > 0) c.mem.writeBytes(pDst, c.mem.readBytes(d.block + off, n));
	c.ret(n);
});

def(U32, 'DdeAccessData', 2, (c) => {
	const d = ddeData.get(c.arg(0));
	if (!d) return c.fail(DMLERR_INVALIDPARAMETER);
	const hdr = ddeHeader(d);
	if (c.arg(1) !== 0) c.mem.writeU32(c.arg(1), d.size - hdr);
	d.locks++;
	c.ret(d.block + hdr);
});

def(U32, 'DdeUnaccessData', 1, (c) => {
	const d = ddeData.get(c.arg(0));
	if (!d) return c.fail(DMLERR_INVALIDPARAMETER);
	if (d.locks > 0) d.locks--;
	c.ok();
});

def(U32, 'DdeFreeDataHandle', 1, (c) => {
	const h = c.arg(0);
	const d = ddeData.get(h);
	if (!d) return c.fail(DMLERR_INVALIDPARAMETER);
	c.mem.heapFree(d.block);
	ddeData.delete(h);
	c.ok();
});

// ---------------------------------------------------------------------------
// DlgDirList, DlgDirListComboBox, DlgDirSelectEx, DlgDirSelectComboBoxEx: the
// list holds the matching files, then "[dir]" entries, then "[-x-]" drives;
// the static control gets the lower-cased current directory

const DDL_DIRECTORY = 0x0010;
const DDL_DRIVES = 0x4000;
const DDL_EXCLUSIVE = 0x8000;
const DDL_POSTMSGS = 0x2000;
const DDL_NOFILES = 0x1000;
const DDL_VALID = 0xf03f | DDL_NOFILES;
const FIND_ATTR = 0x80 | 0x10 | 0x02 | 0x04 | 0x20 | 0x01;
const EXCLUDE_ATTR = 0x10 | 0x02 | 0x04;

async function listDir(c: CoverageCall, spec: string, attrib: number): Promise<string[]> {
	const out: string[] = [];
	if (attrib !== (DDL_EXCLUSIVE | DDL_DRIVES | DDL_NOFILES)) {
		const fd = c.scratch(592);
		const pSpec = wstr(c, spec);
		const h = await c.callHle(K32, 'FindFirstFileW', [pSpec, fd]);
		if (h !== 0xffff_ffff) {
			let incl = attrib & FIND_ATTR;
			if (!(attrib & DDL_EXCLUSIVE)) incl |= 0x80 | 0x01 | 0x20;
			const excl = ~attrib & EXCLUDE_ATTR;
			const files: string[] = [];
			const dirs: string[] = [];
			do {
				let a = c.mem.readU32(fd);
				if (a === 0x800) a = 0x80; // FILE_ATTRIBUTE_COMPRESSED alone is a normal file
				a &= ~0x800;
				if (a === 0) a = 0x80;
				const name = c.mem.readWString(fd + 44, 260);
				if (a & incl && !(a & excl)) {
					if (a & DDL_DIRECTORY) {
						if (name !== '.' && attrib & DDL_DIRECTORY) dirs.push(`[${name}]`);
					} else if (!(attrib & DDL_NOFILES)) files.push(name);
				}
			} while ((await c.callHle(K32, 'FindNextFileW', [h, fd])) !== 0);
			await c.callHle(K32, 'FindClose', [h]);
			out.push(...files, ...dirs);
		}
		free(c, fd, pSpec);
	}
	if (attrib & DDL_DRIVES) {
		const mask = await c.callHle(K32, 'GetLogicalDrives', []);
		for (let i = 0; i < 26; i++) if (mask & (1 << i)) out.push(`[-${String.fromCharCode(97 + i)}-]`);
	}
	return out;
}

async function dlgDirList(c: CoverageCall, combo: boolean): Promise<void> {
	const [hDlg, pPath, idList, idStaticIn] = [c.arg(0), c.arg(1), c.argI(2), c.argI(3)];
	let attrib = c.arg(4);
	let idStatic = idStaticIn;
	if (hDlg !== 0 && !win(c, hDlg)) return c.fail(ERROR_INVALID_WINDOW_HANDLE);
	if (attrib & ~DDL_VALID) return c.fail(ERROR_INVALID_FLAGS);
	attrib &= ~DDL_NOFILES;
	if (hDlg === 0 && (idStatic || idList)) return c.fail(ERROR_INVALID_PARAMETER);
	let hList = idList !== 0 ? await c.callHle(U32, 'GetDlgItem', [hDlg, idList]) : 0;
	const lw = hList !== 0 ? win(c, hList) : undefined;
	const lcls = lw?.className.toLowerCase() ?? '';
	if (hList !== 0 && !(combo ? lcls === 'combobox' : lcls === 'listbox' || lcls === 'combolbox')) {
		c.mem.setLastError(ERROR_LISTBOX_ID_NOT_FOUND);
		hList = 0;
	} else if (hList === 0 && idList !== 0) c.mem.setLastError(ERROR_LISTBOX_ID_NOT_FOUND);
	if (idStatic < 0 && hList !== 0) idStatic = 0;

	let fileSpec = '*.*';
	if (pPath !== 0) {
		const raw = c.str(pPath);
		if (raw.length > 260) return c.ret(0);
		if (raw === '') fileSpec = '*.*';
		else {
			// the file system ignores case, so the path keeps the caller's spelling and
			// only the file part written back is upper-cased, as DlgDirList returns it
			const spec = raw;
			const pSpec = wstr(c, spec);
			let isDir = false;
			if (!/[*?]/.test(spec)) {
				const attrs = await c.callHle(K32, 'GetFileAttributesW', [pSpec]);
				isDir =
					attrs !== 0xffff_ffff && (attrs & 0x10) !== 0 && (await c.callHle(K32, 'SetCurrentDirectoryW', [pSpec])) !== 0;
			}
			free(c, pSpec);
			if (!isDir) {
				let i = spec.length;
				let wild = spec.endsWith('\\');
				let root = false;
				while (i > 0) {
					const ch = spec[i - 1];
					if (ch === '*' || ch === '?') wild = true;
					if (ch === '\\' || ch === '/' || ch === ':') {
						root = i === 1 || spec[i - 2] === ':' || ch === ':';
						break;
					}
					i--;
				}
				if (!wild) return c.fail(ERROR_NO_WILDCARD_CHARACTERS);
				let dir = spec.slice(0, i > 0 ? i - 1 : 0);
				if (root) dir = spec.slice(0, i);
				fileSpec = spec.slice(i);
				if (dir !== '') {
					const pDir = wstr(c, dir);
					const ok = await c.callHle(K32, 'SetCurrentDirectoryW', [pDir]);
					free(c, pDir);
					if (!ok) return c.ret(0);
				}
			} else fileSpec = '*.*';
			// the caller's buffer gets the file part back, as DlgDirList writes it there
			c.putStr(pPath, fileSpec.toUpperCase(), fileSpec.length + 1);
		}
	}
	if (idStatic !== 0) {
		const cur = c.scratch(520);
		await c.callHle(K32, 'GetCurrentDirectoryW', [260, cur]);
		const text = c.mem.readWString(cur, 260).toLowerCase();
		const pText = wstr(c, text);
		await c.callHle(U32, 'SetDlgItemTextW', [hDlg, idStatic, pText]);
		free(c, cur, pText);
	}
	if (idList !== 0 && hList !== 0) {
		const post = (attrib & DDL_POSTMSGS) !== 0;
		const send = post ? 'PostMessageW' : 'SendMessageW';
		await c.callHle(U32, send, [hList, combo ? 0x014b : 0x0184, 0, 0]); // CB_ / LB_RESETCONTENT
		if (attrib === DDL_DRIVES) attrib |= DDL_EXCLUSIVE;
		if (attrib & DDL_EXCLUSIVE && attrib & (DDL_DRIVES | DDL_DIRECTORY)) attrib |= DDL_NOFILES;
		const items: string[] = [];
		if (!(attrib & DDL_NOFILES)) {
			items.push(...(await listDir(c, fileSpec, attrib & ~(DDL_DIRECTORY | DDL_DRIVES) & ~DDL_POSTMSGS)));
			attrib = (attrib & (DDL_DIRECTORY | DDL_DRIVES | 0x0007)) | DDL_NOFILES;
		}
		if (attrib & (DDL_DIRECTORY | DDL_DRIVES))
			items.push(...(await listDir(c, '*.*', (attrib | DDL_EXCLUSIVE) & ~DDL_POSTMSGS)));
		const sorted = (lw?.style ?? 0) & (combo ? 0x0100 : 0x0002); // CBS_SORT / LBS_SORT
		if (sorted) items.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
		for (const it of items) {
			const p = wstr(c, it);
			await c.callHle(U32, 'SendMessageW', [hList, combo ? 0x0143 : 0x0180, 0, p]); // CB_ / LB_ADDSTRING
			free(c, p);
		}
	}
	c.ret(1);
}

def(U32, ['DlgDirListA', 'DlgDirListW'], 5, (c) => dlgDirList(c, false));
def(U32, ['DlgDirListComboBoxA', 'DlgDirListComboBoxW'], 5, (c) => dlgDirList(c, true));

async function dlgDirSelect(c: CoverageCall, combo: boolean): Promise<void> {
	const [hDlg, pOut, cch, idList] = [c.arg(0), c.arg(1), c.argI(2), c.argI(3)];
	const hList = await c.callHle(U32, 'GetDlgItem', [hDlg, idList]);
	if (hList === 0) return c.fail(ERROR_CONTROL_ID_NOT_FOUND);
	const sel = (await c.callHle(U32, 'SendMessageW', [hList, combo ? 0x0147 : 0x0188, 0, 0])) | 0;
	if (sel < 0) return c.ret(0);
	const buf = c.scratch(1040);
	await c.callHle(U32, 'SendMessageW', [hList, combo ? 0x0148 : 0x0189, sel, buf]);
	let text = c.mem.readWString(buf, 520);
	free(c, buf);
	const tab = text.indexOf('\t');
	if (tab >= 0) text = text.slice(0, tab);
	const isDir = text.startsWith('[');
	let out: string;
	if (isDir) {
		out = text[1] === '-' ? `${text[2]}:` : `${text.slice(1, -1)}\\`;
	} else out = text.includes('.') ? text : `${text}.`;
	if (pOut !== 0 && cch > 0) c.putStr(pOut, out, cch);
	c.ret(isDir ? 1 : 0);
}

def(U32, ['DlgDirSelectExA', 'DlgDirSelectExW'], 4, (c) => dlgDirSelect(c, false));
def(U32, ['DlgDirSelectComboBoxExA', 'DlgDirSelectComboBoxExW'], 4, (c) => dlgDirSelect(c, true));

// ---------------------------------------------------------------------------
// window queries

// a window is ANSI when its class was registered by the A call, when an A
// SetWindowLong put in its procedure, or when CreateWindowExA made one of the
// dual-mode system controls
def(U32, 'IsWindowUnicode', 1, (c) => {
	const w = win(c, c.arg(0));
	if (!w) return c.fail(ERROR_INVALID_WINDOW_HANDLE);
	c.ret(w.ansiProc ? 0 : 1);
});

// WindowFromDC: the window a GetDC/GetWindowDC/BeginPaint DC draws on; memory
// DCs and information contexts have none, a screen DC is the desktop's
def(U32, 'WindowFromDC', 1, (c) => {
	const dc = c.host.gdi.getDc(c.arg(0)) as ({ hwnd: number; isMemoryDc?: boolean } | undefined);
	if (!dc) return c.ret(0);
	if (dc.hwnd !== 0) return c.ret(dc.hwnd);
	c.ret(dc.isMemoryDc ? 0 : DESKTOP_HWND);
});

// GetWindowProcessHandle(hwnd, dwDesiredAccess): a process handle to the
// window's owner
def(U32, 'GetWindowProcessHandle', 2, async (c) => {
	if (!win(c, c.arg(0))) return c.fail(ERROR_INVALID_WINDOW_HANDLE);
	const pid = c.scratch(4);
	await c.callHle(U32, 'GetWindowThreadProcessId', [c.arg(0), pid]);
	const id = c.mem.readU32(pid);
	free(c, pid);
	c.ret(await c.callHle(K32, 'OpenProcess', [c.arg(1), 0, id]));
});

// ---------------------------------------------------------------------------
// GetUserObjectSecurity / SetUserObjectSecurity on window stations and
// desktops: each object starts with the descriptor winlogon gives it (owner
// Administrators, group SYSTEM, full access for SYSTEM and the user)

const OWNER_SECURITY_INFORMATION = 1;
const GROUP_SECURITY_INFORMATION = 2;
const DACL_SECURITY_INFORMATION = 4;
const SACL_SECURITY_INFORMATION = 8;
const objectSecurity = new Map<number, SdParts>();

function userObject(c: CoverageCall, h: number): { typeName: string } | null {
	const ws = (c.host as unknown as { windowStations?: { getObjectInfo(h: number): { typeName: string } | null } })
		.windowStations;
	return ws?.getObjectInfo(h) ?? null;
}

function securityOf(h: number, typeName: string): SdParts {
	let sd = objectSecurity.get(h);
	if (!sd) {
		const all = typeName.toLowerCase() === 'desktop' ? 0x000f_01ff : 0x000f_037f;
		sd = {
			control: 0,
			owner: SID_ADMINISTRATORS,
			group: SID_SYSTEM,
			dacl: allowAcl([
				[SID_SYSTEM, all],
				[SID_USER, all],
			]),
			sacl: null,
		};
		objectSecurity.set(h, sd);
	}
	return sd;
}

def(U32, 'GetUserObjectSecurity', 5, (c) => {
	const [h, pSi, pSd, nLength, pNeeded] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	const obj = userObject(c, h);
	if (!obj) return c.fail(ERROR_INVALID_HANDLE);
	if (pSi === 0 || pNeeded === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const si = c.mem.readU32(pSi);
	if (si & SACL_SECURITY_INFORMATION) return c.fail(ERROR_PRIVILEGE_NOT_HELD);
	const sd = securityOf(h, obj.typeName);
	const bytes = buildSelfRelativeSd({
		control: sd.control,
		owner: si & OWNER_SECURITY_INFORMATION ? sd.owner : null,
		group: si & GROUP_SECURITY_INFORMATION ? sd.group : null,
		dacl: si & DACL_SECURITY_INFORMATION ? sd.dacl : null,
		sacl: null,
	});
	c.mem.writeU32(pNeeded, bytes.length);
	if (pSd === 0 || nLength < bytes.length) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	c.mem.writeBytes(pSd, bytes);
	c.ok();
});

def(U32, 'SetUserObjectSecurity', 3, (c) => {
	const [h, pSi, pSd] = [c.arg(0), c.arg(1), c.arg(2)];
	const obj = userObject(c, h);
	if (!obj) return c.fail(ERROR_INVALID_HANDLE);
	if (pSi === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const parts = readSd(c, pSd);
	if (!parts) return c.fail(1338); // ERROR_INVALID_SECURITY_DESCR
	const si = c.mem.readU32(pSi);
	if (si & SACL_SECURITY_INFORMATION) return c.fail(ERROR_PRIVILEGE_NOT_HELD);
	const sd = securityOf(h, obj.typeName);
	if (si & OWNER_SECURITY_INFORMATION) {
		if (!parts.owner) return c.fail(1307); // ERROR_INVALID_OWNER
		sd.owner = parts.owner;
	}
	if (si & GROUP_SECURITY_INFORMATION) {
		if (!parts.group) return c.fail(1340); // ERROR_INVALID_PRIMARY_GROUP
		sd.group = parts.group;
	}
	if (si & DACL_SECURITY_INFORMATION) sd.dacl = parts.dacl;
	c.ok();
});

// ---------------------------------------------------------------------------
// Windows 7 to 10 private user32 exports for DWM redirection and DirectManipulation.
// The machine composes with the host's compositor: no DXGI shared surface,
// swap chain binding or DirectManipulation hook exists to take part in.

// DwmGetDxSharedSurface(hwnd, phSurface, pAdapterLuid, pFmtWindow, pPresentFlags, pWin32kUpdateId)
def(U32, 'DwmGetDxSharedSurface', 6, (c) => {
	for (let i = 1; i < 6; i++) {
		const p = c.arg(i);
		if (p !== 0) c.mem.writeU32(p, 0);
	}
	if (c.arg(2) !== 0) c.mem.writeU32(c.arg(2) + 4, 0);
	if (!win(c, c.arg(0))) return c.fail(ERROR_INVALID_WINDOW_HANDLE);
	c.fail(ERROR_NOT_SUPPORTED);
});
// SfmDxBindSwapChain(hwnd, hSwapChain, luid) and SfmDxReleaseSwapChain(hwnd, hSwapChain)
def(U32, 'SfmDxBindSwapChain', 3, (c) => (win(c, c.arg(0)) ? c.fail(ERROR_NOT_SUPPORTED) : c.fail(ERROR_INVALID_WINDOW_HANDLE)));
def(U32, 'SfmDxReleaseSwapChain', 2, (c) =>
	win(c, c.arg(0)) ? c.fail(ERROR_NOT_SUPPORTED) : c.fail(ERROR_INVALID_WINDOW_HANDLE)
);
// RegisterDManipHook(): DirectManipulation is not present, so there is no hook to register
def(U32, 'RegisterDManipHook', 0, (c) => c.fail(ERROR_NOT_SUPPORTED));
// SetWindowCompositionTransition(hwnd, ...): transitions belong to the compositor
def(U32, 'SetWindowCompositionTransition', 7, (c) =>
	win(c, c.arg(0)) ? c.fail(ERROR_NOT_SUPPORTED) : c.fail(ERROR_INVALID_WINDOW_HANDLE)
);
// UpdateDefaultDesktopThumbnail(...): the desktop thumbnail is kept by the
// shell itself when no compositor thumbnail service runs
def(U32, 'UpdateDefaultDesktopThumbnail', 5, (c) => c.fail(ERROR_NOT_SUPPORTED));

// PaintMonitor(hMonitor, hdc, prcMonitor): the desktop background for one
// monitor, which with a single monitor is PaintDesktop's
def(U32, 'PaintMonitor', 3, async (c) => {
	if (c.arg(1) === 0) return c.fail(ERROR_INVALID_HANDLE);
	c.ret(await c.callHle(U32, 'PaintDesktop', [c.arg(1)]));
});

// ---------------------------------------------------------------------------
// gdi32 private DPI exports (Windows 8.1 to 10): the display runs at 96 DPI,
// so the scale factor is 1 and scaling leaves values and regions as they are

def(G32, 'GetDCDpiScaleValue', 1, (c) => (c.host.gdi.getDc(c.arg(0)) ? c.ret(1) : c.fail(ERROR_INVALID_HANDLE)));
def(G32, 'ScaleValues', 3, (c) => {
	if (!c.host.gdi.getDc(c.arg(0))) return c.fail(ERROR_INVALID_HANDLE);
	if (c.arg(1) === 0 && c.arg(2) !== 0) return c.fail(ERROR_INVALID_PARAMETER);
	c.ok();
});
def(G32, 'ScaleRgn', 2, async (c) => {
	if (!c.host.gdi.getDc(c.arg(0))) return c.fail(ERROR_INVALID_HANDLE);
	const box = c.scratch(16);
	const kind = await c.callHle(G32, 'GetRgnBox', [c.arg(1), box]);
	free(c, box);
	if (kind === 0) return c.fail(ERROR_INVALID_HANDLE);
	c.ok();
});
// GetCurrentDpiInfo(hMonitor, DPI_INFO*): { dpiX, dpiY }
def(G32, 'GetCurrentDpiInfo', 2, (c) => {
	const p = c.arg(1);
	if (p === 0) return c.fail(ERROR_INVALID_PARAMETER);
	c.mem.writeU32(p, 96);
	c.mem.writeU32(p + 4, 96);
	c.ok();
});
// CreateDPIScaledDIBSection(hdc, pbmi, usage, ppvBits, hSection, offset, dpi):
// at a scale of 1 the bitmap is CreateDIBSection's
def(G32, 'CreateDPIScaledDIBSection', 7, async (c) =>
	c.ret(await c.callHle(G32, 'CreateDIBSection', [0, 1, 2, 3, 4, 5].map((i) => c.arg(i))))
);
// CreateSessionMappedDIBSection(hdc, pbmi, usage, ppvBits, offset): the
// section is the session's own memory, which here is the process heap
def(G32, 'CreateSessionMappedDIBSection', 5, async (c) =>
	c.ret(await c.callHle(G32, 'CreateDIBSection', [c.arg(0), c.arg(1), c.arg(2), c.arg(3), 0, 0]))
);
// CreateBitmapFromDxSurface(hdc, cx, cy, format, hDxSharedSurface): no DXGI
// shared surface handle is valid
def(G32, 'CreateBitmapFromDxSurface', 5, (c) => c.fail(ERROR_INVALID_PARAMETER));

// CreateScalableFontResourceA/W(fdwHidden, lpszFontRes, lpszFontFile,
// lpszCurrentPath): writes the .FOT font resource file, a 16-bit NE module
// with a FONTDIR naming the face and a FONT resource naming the TrueType file
def(G32, ['CreateScalableFontResourceA', 'CreateScalableFontResourceW'], 4, async (c) => {
	const [hidden, pRes, pFile, pPath] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (pRes === 0 || pFile === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const resName = c.fullPath(c.str(pRes));
	const fileName = c.str(pFile);
	const dir = pPath !== 0 ? c.str(pPath) : '';
	const ttfPath = /^[a-zA-Z]:|^\\/.test(fileName) || dir === '' ? c.fullPath(fileName) : c.fullPath(`${dir.replace(/\\$/, '')}\\${fileName}`);
	const fs = c.host.kernel.fs;
	let ttf: Uint8Array;
	try {
		ttf = await fs.readFileBytes(c.winToPosix(ttfPath));
	} catch {
		return c.fail(2); // ERROR_FILE_NOT_FOUND
	}
	const face = ttfFaceInfo(ttf);
	if (!face) return c.fail(ERROR_INVALID_PARAMETER);
	if (await c.exists(resName)) return c.fail(80); // ERROR_FILE_EXISTS
	// the FONT resource keeps the file name as given: with a current path it is
	// relative to it, without one AddFontResource searches the font path
	try {
		await fs.writeFileBytes(c.winToPosix(resName), buildFot(face, fileName.toUpperCase(), hidden !== 0));
	} catch {
		return c.fail(5); // ERROR_ACCESS_DENIED
	}
	c.ok();
});

interface TtfFace {
	family: string;
	full: string;
	weight: number;
	italic: boolean;
	ascent: number;
	descent: number;
	unitsPerEm: number;
	avgWidth: number;
	maxWidth: number;
	firstChar: number;
	lastChar: number;
	pitchFamily: number;
	charSet: number;
	copyright: string;
}

function ttfFaceInfo(b: Uint8Array): TtfFace | null {
	if (b.length < 12) return null;
	const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
	const tag = dv.getUint32(0);
	let base = 0;
	if (tag === 0x7474_6366) base = dv.getUint32(12); // 'ttcf': the first face
	else if (tag !== 0x0001_0000 && tag !== 0x4f54_544f && tag !== 0x7472_7565) return null;
	const n = dv.getUint16(base + 4);
	const tables = new Map<string, [number, number]>();
	for (let i = 0; i < n; i++) {
		const r = base + 12 + i * 16;
		if (r + 16 > b.length) return null;
		const t = String.fromCharCode(b[r], b[r + 1], b[r + 2], b[r + 3]);
		tables.set(t, [dv.getUint32(r + 8), dv.getUint32(r + 12)]);
	}
	const head = tables.get('head');
	const hhea = tables.get('hhea');
	const name = tables.get('name');
	if (!head || !name) return null;
	const names = new Map<number, string>();
	const [no] = name;
	const count = dv.getUint16(no + 2);
	const strOff = no + dv.getUint16(no + 4);
	for (let i = 0; i < count; i++) {
		const r = no + 6 + i * 12;
		const [pid, eid, lang, nid, len, off] = [0, 2, 4, 6, 8, 10].map((o) => dv.getUint16(r + o));
		const s = strOff + off;
		if (s + len > b.length) continue;
		let text = '';
		if (pid === 3 && (eid === 1 || eid === 0)) {
			if (lang !== 0x409 && names.has(nid)) continue;
			for (let k = 0; k + 1 < len; k += 2) text += String.fromCharCode(dv.getUint16(s + k));
		} else if (pid === 1 && eid === 0 && !names.has(nid)) {
			for (let k = 0; k < len; k++) text += String.fromCharCode(b[s + k]);
		} else continue;
		names.set(nid, text);
	}
	const os2 = tables.get('OS/2');
	const unitsPerEm = dv.getUint16(head[0] + 18) || 2048;
	const macStyle = dv.getUint16(head[0] + 44);
	let weight = macStyle & 1 ? 700 : 400;
	let avgWidth = 0;
	let firstChar = 0x20;
	let lastChar = 0xff;
	let charSet = 0;
	let italic = (macStyle & 2) !== 0;
	if (os2) {
		const o = os2[0];
		avgWidth = dv.getInt16(o + 2);
		weight = dv.getUint16(o + 4);
		const fsSelection = dv.getUint16(o + 62);
		italic = (fsSelection & 1) !== 0;
		firstChar = Math.min(0xff, dv.getUint16(o + 64));
		lastChar = Math.min(0xff, dv.getUint16(o + 66));
	}
	const cmap = tables.get('cmap');
	if (cmap && cmapIsSymbol(dv, cmap[0])) charSet = 2; // SYMBOL_CHARSET
	const post = tables.get('post');
	const fixed = post ? dv.getUint32(post[0] + 12) !== 0 : false;
	return {
		family: names.get(1) ?? 'Unknown',
		full: names.get(4) ?? names.get(1) ?? 'Unknown',
		weight,
		italic,
		ascent: hhea ? dv.getInt16(hhea[0] + 4) : unitsPerEm,
		descent: hhea ? -dv.getInt16(hhea[0] + 6) : 0,
		unitsPerEm,
		avgWidth,
		maxWidth: hhea ? dv.getUint16(hhea[0] + 10) : avgWidth,
		firstChar,
		lastChar,
		// TMPF_TRUETYPE | TMPF_VECTOR, the variable-pitch bit set for proportional faces
		pitchFamily: (fixed ? 0 : 1) | 0x04 | 0x02,
		charSet,
		copyright: names.get(0) ?? '',
	};
}

function cmapIsSymbol(dv: DataView, off: number): boolean {
	const n = dv.getUint16(off + 2);
	for (let i = 0; i < n; i++) {
		if (dv.getUint16(off + 4 + i * 8) === 3 && dv.getUint16(off + 6 + i * 8) === 0) return true;
	}
	return false;
}

// the .FOT layout: a DOS header, an NE header, a resource table with one
// FONTDIR (type 0x8007) and one FONT (type 0x8008) resource, the resident and
// nonresident name tables, then the resource data. The FONTDIR holds a
// FONTDIRENTRY describing the TrueType face; the FONT resource is the font
// file name, which AddFontResource follows to the .TTF.
function buildFot(f: TtfFace, file: string, hidden: boolean): Uint8Array {
	const ascii = (s: string): number[] => [...s].map((ch) => ch.charCodeAt(0) & 0xff);
	const w8 = (a: number[], v: number): void => {
		a.push(v & 0xff);
	};
	const w16 = (a: number[], v: number): void => {
		a.push(v & 0xff, (v >> 8) & 0xff);
	};
	const w32 = (a: number[], v: number): void => {
		w16(a, v & 0xffff);
		w16(a, (v >>> 16) & 0xffff);
	};
	const em = (v: number): number => Math.round((v * 1000) / f.unitsPerEm);

	// FONTDIR: a count, then the FONT resource ordinal and its FONTDIRENTRY
	const fd: number[] = [];
	w16(fd, 1);
	w16(fd, 1);
	const e0 = fd.length;
	w16(fd, 0x0200); // dfVersion
	const sizeAt = fd.length;
	w32(fd, 0); // dfSize
	const copyright = ascii(f.copyright).slice(0, 59);
	for (let i = 0; i < 60; i++) w8(fd, copyright[i] ?? 0);
	w16(fd, hidden ? 0x0083 : 0x0003); // dfType: scalable TrueType resource, 0x80 for a hidden face
	w16(fd, 10); // dfPoints
	w16(fd, 96); // dfVertRes
	w16(fd, 96); // dfHorizRes
	w16(fd, em(f.ascent)); // dfAscent
	w16(fd, 0); // dfInternalLeading
	w16(fd, 0); // dfExternalLeading
	w8(fd, f.italic ? 1 : 0);
	w8(fd, 0); // dfUnderline
	w8(fd, 0); // dfStrikeOut
	w16(fd, f.weight);
	w8(fd, f.charSet);
	w16(fd, 0); // dfPixWidth
	w16(fd, em(f.ascent + f.descent)); // dfPixHeight
	w8(fd, f.pitchFamily);
	w16(fd, em(f.avgWidth));
	w16(fd, em(f.maxWidth));
	w8(fd, f.firstChar);
	w8(fd, f.lastChar);
	w8(fd, Math.max(0, 0x1f - f.firstChar)); // dfDefaultChar, relative to dfFirstChar
	w8(fd, Math.max(0, 0x20 - f.firstChar)); // dfBreakChar
	w16(fd, 0); // dfWidthBytes
	w32(fd, 0); // dfDevice
	const faceAt = fd.length;
	w32(fd, 0); // dfFace
	w32(fd, 0); // dfReserved
	w8(fd, 0); // szDeviceName
	const faceOff = fd.length - e0;
	fd.push(...ascii(f.family), 0);
	const entrySize = fd.length - e0;
	fd[sizeAt] = entrySize & 0xff;
	fd[sizeAt + 1] = (entrySize >> 8) & 0xff;
	fd[faceAt] = faceOff & 0xff;
	fd[faceAt + 1] = (faceOff >> 8) & 0xff;
	const font = [...ascii(file), 0];

	const SHIFT = 4;
	const align = (n: number): number => (n + 15) & ~15;
	const NE = 0x40;
	// tables after the 64-byte NE header, offsets relative to it
	const rsrcOff = 0x40;
	const rsrcLen = 2 + (8 + 12) * 2 + 2;
	const resNames = [7, ...ascii('FONTRES'), 0, 0, 0];
	const resNameOff = rsrcOff + rsrcLen;
	const modRefOff = resNameOff + resNames.length;
	const impOff = modRefOff;
	const entOff = impOff + 1;
	const desc = ascii(`FONTRES 100,96,96 : ${f.full}`).slice(0, 255);
	const nonRes = [desc.length, ...desc, 0, 0, 0];
	const nonResFile = NE + entOff + 2;
	const fdFile = align(nonResFile + nonRes.length);
	const fontFile = align(fdFile + fd.length);
	const total = align(fontFile + font.length);

	const rsrc: number[] = [];
	w16(rsrc, SHIFT);
	for (const [type, off, len] of [
		[0x8007, fdFile, fd.length],
		[0x8008, fontFile, font.length],
	]) {
		w16(rsrc, type);
		w16(rsrc, 1);
		w32(rsrc, 0);
		w16(rsrc, off >> SHIFT);
		w16(rsrc, align(len) >> SHIFT);
		w16(rsrc, 0x0c50); // moveable, pure, preload, discardable
		w16(rsrc, 0x8001); // integer id 1
		w32(rsrc, 0);
	}
	w16(rsrc, 0);

	const out = new Uint8Array(total);
	const dv = new DataView(out.buffer);
	out[0] = 0x4d;
	out[1] = 0x5a;
	dv.setUint32(0x3c, NE, true);
	out[NE] = 0x4e;
	out[NE + 1] = 0x45;
	out[NE + 2] = 5; // ne_ver
	out[NE + 3] = 10; // ne_rev
	dv.setUint16(NE + 0x04, entOff, true); // ne_enttab
	dv.setUint16(NE + 0x06, 2, true); // ne_cbenttab
	dv.setUint16(NE + 0x0c, 0x8000, true); // ne_flags: library module
	dv.setUint16(NE + 0x20, nonRes.length, true); // ne_cbnrestab
	dv.setUint16(NE + 0x22, rsrcOff, true); // ne_segtab (no segments)
	dv.setUint16(NE + 0x24, rsrcOff, true); // ne_rsrctab
	dv.setUint16(NE + 0x26, resNameOff, true); // ne_restab
	dv.setUint16(NE + 0x28, modRefOff, true); // ne_modtab
	dv.setUint16(NE + 0x2a, impOff, true); // ne_imptab
	dv.setUint32(NE + 0x2c, nonResFile, true); // ne_nrestab (file offset)
	dv.setUint16(NE + 0x32, SHIFT, true); // ne_align
	dv.setUint16(NE + 0x34, 2, true); // ne_cres
	out[NE + 0x36] = 2; // ne_exetyp: Windows
	dv.setUint16(NE + 0x3e, 0x0300, true); // ne_expver: 3.0
	out.set(rsrc, NE + rsrcOff);
	out.set(resNames, NE + resNameOff);
	out.set(nonRes, nonResFile);
	out.set(fd, fdFile);
	out.set(font, fontFile);
	return out;
}

// ---------------------------------------------------------------------------
// dwmapi thumbnails: a registered source window shown inside a destination
// window, with the properties DwmUpdateThumbnailProperties sets

interface Thumbnail {
	dest: number;
	source: number;
	rcDest: [number, number, number, number];
	rcSource: [number, number, number, number] | null;
	opacity: number;
	visible: boolean;
	clientOnly: boolean;
}
const thumbnails = new Map<number, Thumbnail>();
let nextThumbnail = 0x0006_0004;
const DWM = 'dwmapi.dll';

const topLevel = (w: WindowView | undefined): boolean => !!w && (w.style & 0x4000_0000) === 0; // not WS_CHILD

def(DWM, 'DwmRegisterThumbnail', 3, (c) => {
	const [dest, source, ph] = [c.arg(0), c.arg(1), c.arg(2)];
	if (ph === 0) return c.ret(E_INVALIDARG);
	c.mem.writeU32(ph, 0);
	if (!topLevel(win(c, dest)) || !topLevel(win(c, source)) || dest === source) return c.ret(E_INVALIDARG);
	const h = nextThumbnail;
	nextThumbnail += 4;
	thumbnails.set(h, {
		dest,
		source,
		rcDest: [0, 0, 0, 0],
		rcSource: null,
		opacity: 255,
		visible: false,
		clientOnly: false,
	});
	c.mem.writeU32(ph, h);
	c.ret(S_OK);
});

def(DWM, 'DwmUnregisterThumbnail', 1, (c) => c.ret(thumbnails.delete(c.arg(0)) ? S_OK : E_HANDLE));

// DWM_THUMBNAIL_PROPERTIES { dwFlags, rcDestination, rcSource, opacity (BYTE),
// fVisible, fSourceClientAreaOnly }
def(DWM, 'DwmUpdateThumbnailProperties', 2, (c) => {
	const t = thumbnails.get(c.arg(0));
	const p = c.arg(1);
	if (!t) return c.ret(E_HANDLE);
	if (p === 0) return c.ret(E_INVALIDARG);
	const flags = c.mem.readU32(p);
	const rect = (o: number): [number, number, number, number] => [
		c.mem.readI32(p + o),
		c.mem.readI32(p + o + 4),
		c.mem.readI32(p + o + 8),
		c.mem.readI32(p + o + 12),
	];
	if (flags & 1) t.rcDest = rect(4);
	if (flags & 2) t.rcSource = rect(20);
	if (flags & 4) t.opacity = c.mem.readU8(p + 36);
	if (flags & 8) t.visible = c.mem.readU32(p + 40) !== 0;
	if (flags & 0x10) t.clientOnly = c.mem.readU32(p + 44) !== 0;
	c.ret(S_OK);
});

def(DWM, 'DwmQueryThumbnailSourceSize', 2, async (c) => {
	const t = thumbnails.get(c.arg(0));
	const p = c.arg(1);
	if (!t) return c.ret(E_HANDLE);
	if (p === 0) return c.ret(E_INVALIDARG);
	const w = win(c, t.source);
	if (!w) return c.ret(E_HANDLE);
	let cx = w.width;
	let cy = w.height;
	if (t.clientOnly) {
		const r = c.scratch(16);
		await c.callHle(U32, 'GetClientRect', [t.source, r]);
		cx = c.mem.readI32(r + 8) - c.mem.readI32(r);
		cy = c.mem.readI32(r + 12) - c.mem.readI32(r + 4);
		free(c, r);
	}
	c.mem.writeU32(p, cx >>> 0);
	c.mem.writeU32(p + 4, cy >>> 0);
	c.ret(S_OK);
});

// ---------------------------------------------------------------------------
// comctl32 #345 TaskDialogIndirect(pTaskConfig, pnButton, pnRadioButton,
// pfVerificationFlagChecked), the Windows 7 ordinal of the named export. The
// dialog runs as a message box with the instruction above the content; the
// button the user picks maps back to the task dialog button in the same place.

const CC = 'comctl32.dll';
const TD_COMMON: ReadonlyArray<[number, number]> = [
	[0x01, 1], // TDCBF_OK_BUTTON -> IDOK
	[0x02, 6], // TDCBF_YES_BUTTON -> IDYES
	[0x04, 7], // TDCBF_NO_BUTTON -> IDNO
	[0x10, 4], // TDCBF_RETRY_BUTTON -> IDRETRY
	[0x08, 2], // TDCBF_CANCEL_BUTTON -> IDCANCEL
	[0x20, 8], // TDCBF_CLOSE_BUTTON -> IDCLOSE
];

async function tdString(c: CoverageCall, hInst: number, p: number): Promise<string> {
	if (p === 0) return '';
	if (p > 0xffff) return c.mem.readWString(p, 4096);
	const buf = c.scratch(2048);
	const n = await c.callHle(U32, 'LoadStringW', [hInst, p, buf, 1024]);
	const s = n > 0 ? c.mem.readWString(buf, n) : '';
	free(c, buf);
	return s;
}

def([CC], ['Ordinal#345', 'TaskDialogIndirect'], 4, async (c) => {
	const [cfg, pnButton, pnRadio, pfVerify] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (cfg === 0 || c.mem.readU32(cfg) !== 96) return c.ret(E_INVALIDARG);
	const f = (o: number): number => c.mem.readU32(cfg + o);
	const [hwndParent, hInst, dwFlags, common] = [f(4), f(8), f(12), f(16)];
	let title = await tdString(c, hInst, f(20));
	if (title === '') {
		const buf = c.scratch(520);
		await c.callHle(K32, 'GetModuleFileNameW', [0, buf, 260]);
		title = c.mem.readWString(buf, 260).split('\\').pop() ?? '';
		free(c, buf);
	}
	const instruction = await tdString(c, hInst, f(28));
	const content = await tdString(c, hInst, f(32));
	const footer = await tdString(c, hInst, f(80));
	const text = [instruction, content, footer].filter((s) => s !== '').join('\n\n');

	const ids: number[] = [];
	const [cButtons, pButtons] = [f(36), f(40)];
	for (let i = 0; i < cButtons && pButtons !== 0; i++) ids.push(c.mem.readI32(pButtons + i * 8));
	for (const [bit, id] of TD_COMMON) if (common & bit) ids.push(id);
	if (ids.length === 0) ids.push(1);
	const cancelable = ids.includes(2) || (dwFlags & 0x0008) !== 0; // TDF_ALLOW_DIALOG_CANCELLATION
	// the message box layout that has a place for each button
	let mbType: number;
	let places: number[];
	if (ids.length === 1) {
		mbType = 0; // MB_OK
		places = [1];
	} else if (ids.length === 2) {
		const last = ids[1];
		if (last === 2) {
			mbType = ids[0] === 4 ? 5 : 1; // MB_RETRYCANCEL / MB_OKCANCEL
			places = ids[0] === 4 ? [4, 2] : [1, 2];
		} else {
			mbType = 4; // MB_YESNO
			places = [6, 7];
		}
	} else {
		mbType = 3; // MB_YESNOCANCEL
		places = [6, 7, 2];
	}
	const mainIcon = f(24);
	if (!(dwFlags & 0x0002)) {
		// TDF_USE_HICON_MAIN not set: TD_WARNING_ICON, TD_ERROR_ICON, TD_INFORMATION_ICON
		const icon = mainIcon & 0xffff;
		if (icon === 0xffff) mbType |= 0x30;
		else if (icon === 0xfffe) mbType |= 0x10;
		else if (icon === 0xfffd) mbType |= 0x40;
	}
	let def = ids.indexOf(c.mem.readI32(cfg + 44));
	if (def < 0) def = 0;
	if (def > 0 && def < places.length) mbType |= def << 8; // MB_DEFBUTTON2 / 3
	const pText = wstr(c, text);
	const pTitle = wstr(c, title);
	const r = await c.callHle(U32, 'MessageBoxW', [hwndParent, pText, pTitle, mbType]);
	free(c, pText, pTitle);
	let place = places.indexOf(r);
	if (place < 0) place = cancelable ? ids.indexOf(2) : 0;
	const chosen = place >= 0 && place < ids.length ? ids[place] : r === 2 ? 2 : ids[0];
	if (pnButton !== 0) c.mem.writeU32(pnButton, chosen >>> 0);
	if (pnRadio !== 0) {
		const [cRadio, pRadio, defRadio] = [f(48), f(52), c.mem.readI32(cfg + 56)];
		let radio = 0;
		if (cRadio > 0 && pRadio !== 0 && !(dwFlags & 0x4000)) {
			// TDF_NO_DEFAULT_RADIO_BUTTON clear: the default, or the first one
			const radios = Array.from({ length: cRadio }, (_, i) => c.mem.readI32(pRadio + i * 8));
			radio = radios.includes(defRadio) ? defRadio : radios[0];
		}
		c.mem.writeU32(pnRadio, radio >>> 0);
	}
	if (pfVerify !== 0) c.mem.writeU32(pfVerify, dwFlags & 0x0100 ? 1 : 0); // TDF_VERIFICATION_FLAG_CHECKED
	c.ret(S_OK);
});
