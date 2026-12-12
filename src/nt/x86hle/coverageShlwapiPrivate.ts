// shlwapi exports that programs import by ordinal: the private helpers shell32,
// explorer, shdocvw and the IE components link against through shlwapip.lib.
// Each one is registered under its name and its ordinal. The ordinal numbers
// are the same from Windows 98 (IE 5) through Windows 7 for 1..550; 556..639
// are the XP SP2/SP3 and Windows 7 additions, numbered as in those releases.
//
// Handlers take the character width as a parameter instead of reading it from
// the export name, because an Ordinal#N name says nothing about A or W.

import { type CoverageCall, type CoverageHandler, ComClass, callComMethod, def, defCdecl, defForward, readGuid, writeGuid } from './apiCoverageCore';
import { expandEnvironment } from './coverageKernel32';
import type { GuestMemory } from './memory';

const SH = 'shlwapi.dll';
const MAX_PATH = 260;
const S_OK = 0;
const S_FALSE = 1;
const E_FAIL = 0x8000_4005;
const E_INVALIDARG = 0x8007_0057;
const E_OUTOFMEMORY = 0x8007_000e;
const E_NOINTERFACE = 0x8000_4002;
const E_ACCESSDENIED = 0x8007_0005;
const E_NOTIMPL = 0x8000_4001;
const OLECMDERR_E_NOTSUPPORTED = 0x8004_0100;
const ERROR_FILE_NOT_FOUND = 2;
const ERROR_GEN_FAILURE = 31;
const ERROR_INSUFFICIENT_BUFFER = 122;
const HKEY_CLASSES_ROOT = 0x8000_0000;
const HKEY_CURRENT_USER = 0x8000_0001;
const HKEY_LOCAL_MACHINE = 0x8000_0002;
const KEY_READ = 0x2_0019;
const KEY_WRITE = 0x2_0006;
const KEY_ALL_ACCESS = 0xf_003f;
const REG_SZ = 1;
const REG_EXPAND_SZ = 2;
const REG_BINARY = 3;
const REG_DWORD = 4;
const INVALID_FILE_ATTRIBUTES = 0xffff_ffff;
const FILE_ATTRIBUTE_DIRECTORY = 0x10;

const VT_EMPTY = 0;
const VT_I2 = 2;
const VT_I4 = 3;
const VT_BSTR = 8;
const VT_DISPATCH = 9;
const VT_BOOL = 11;
const VT_UNKNOWN = 13;
const VT_UI4 = 19;

export const IID_IPropertyBag = '{55272A00-42CB-11CE-8135-00AA004BB851}';
const IID_IDispatch = '{00020400-0000-0000-C000-000000000046}';
const IID_IStream = '{0000000C-0000-0000-C000-000000000046}';
const IID_IServiceProvider = '{6D5140C1-7436-11CE-8034-00AA006009FA}';
const IID_IConnectionPointContainer = '{B196B284-BAB4-101A-B69C-00AA00341D07}';
const IID_IPropertyNotifySink = '{9BFBBC02-EFF1-101A-84ED-00AA00341D07}';
const IID_IOleControlSite = '{B196B289-BAB4-101A-B69C-00AA00341D07}';
const IID_IPersistPropertyBag = '{37D84F60-42CB-11CE-8135-00AA004BB851}';
const IID_IOleCommandTarget = '{B722BCCB-4E68-101B-A2BC-00AA00404770}';
const IID_IContextMenu = '{000214E4-0000-0000-C000-000000000046}';
const IID_IContextMenu2 = '{000214F4-0000-0000-C000-000000000046}';
const IID_IContextMenu3 = '{BCFCE0A0-EC17-11D0-8D10-00A0C90F2719}';
const IID_IQueryInfo = '{00021500-0000-0000-C000-000000000046}';
const IID_IOleInPlaceActiveObject = '{00000117-0000-0000-C000-000000000046}';
const IID_IOleInPlaceFrame = '{00000116-0000-0000-C000-000000000046}';
const IID_IShellBrowser = '{000214E2-0000-0000-C000-000000000046}';
const IID_IInternetSecurityMgrSite = '{79EAC9ED-BAF9-11CE-8C82-00AA004BA90B}';
const IID_IDocHostUIHandler = '{BD3F23C0-D43E-11CF-893B-00AA00BDCE1A}';
const IID_IInternetSecurityManager = '{79EAC9EE-BAF9-11CE-8C82-00AA004BA90B}';
const IID_IProfferService = '{CB728B20-F786-11CE-92AD-00AA00A74CD0}';
const IID_IWebBrowser2 = '{D30C1661-CDAF-11D0-8A3E-00C04FC9E26E}';
const IID_IObjectWithBackReferences = '{321A6A6A-D61F-4BF3-97AE-14BE2986BB36}';
const IID_IRestrict = '{10C9C2A8-83A8-11CF-A3D2-00AA0068D1E8}';
const IID_IShellBrowserService = '{DFBC7E30-F9E5-455F-88F8-FA98C1E494CA}';
const SID_SWebBrowserApp = '{0002DF05-0000-0000-C000-000000000046}';
const SID_STopLevelBrowser = '{4C96BE40-915C-11CF-99D3-00AA004AE837}';
const SID_SProfferService = IID_IProfferService;
const CGID_Explorer = '{000214D0-0000-0000-C000-000000000046}';

const aw = (stem: string): [string, string] => [`${stem}A`, `${stem}W`];
const failed = (hr: number): boolean => (hr | 0) < 0;

// registers name and Ordinal#n together; n = 0 means the export has no ordinal alias
function reg(n: number, name: string, argc: number, h: CoverageHandler): void {
	def(SH, n ? [name, `Ordinal#${n}`] : [name], argc, h);
}

// A/W pair at ordinals nA and nW: the handler gets the width
function regAW(nA: number, nW: number, stem: string, argc: number, h: (c: CoverageCall, wide: boolean) => void | Promise<void>): void {
	const [a, w] = aw(stem);
	reg(nA, a, argc, (c) => h(c, false));
	reg(nW, w, argc, (c) => h(c, true));
}

function fwd(n: number, toDll: string, toFn: string, name?: string): void {
	defForward(SH, `Ordinal#${n}`, toDll, toFn);
	if (name) defForward(SH, name, toDll, toFn);
}

// ---------------------------------------------------------------------------
// guest helpers

const guidCache = new WeakMap<GuestMemory, Map<string, number>>();
export function guidPtr(c: CoverageCall, s: string): number {
	let m = guidCache.get(c.mem);
	if (!m) guidCache.set(c.mem, (m = new Map()));
	let p = m.get(s);
	if (p === undefined) {
		p = c.mem.heapAlloc(16, true);
		writeGuid(c.mem, p, s);
		m.set(s, p);
	}
	return p;
}

// QueryInterface; returns the interface pointer or 0
export async function qi(c: CoverageCall, obj: number, iid: string | number): Promise<number> {
	if (obj === 0) return 0;
	const out = c.scratch(4);
	c.mem.writeU32(out, 0);
	const hr = await callComMethod(c, obj, 0, [typeof iid === 'string' ? guidPtr(c, iid) : iid, out]);
	const p = failed(hr) ? 0 : c.mem.readU32(out);
	c.mem.heapFree(out);
	return p;
}

export async function release(c: CoverageCall, obj: number): Promise<void> {
	if (obj !== 0) await callComMethod(c, obj, 2, []);
}

// IServiceProvider::QueryService on punk (the real IUnknown_QueryService)
export async function queryService(c: CoverageCall, punk: number, sid: string | number, riid: number, ppv: number): Promise<number> {
	if (ppv !== 0) c.mem.writeU32(ppv, 0);
	const sp = await qi(c, punk, IID_IServiceProvider);
	if (sp === 0) return E_NOINTERFACE;
	const hr = await callComMethod(c, sp, 3, [typeof sid === 'string' ? guidPtr(c, sid) : sid, riid, ppv]);
	await release(c, sp);
	return hr;
}

const allocVariant = (c: CoverageCall, vt = VT_EMPTY): number => {
	const v = c.mem.heapAlloc(16, true);
	c.mem.writeU16(v, vt);
	return v;
};
const freeVariant = async (c: CoverageCall, v: number): Promise<void> => {
	await c.callHle('oleaut32.dll', 'VariantClear', [v]);
	c.mem.heapFree(v);
};
const allocBstr = (c: CoverageCall, s: string): Promise<number> => {
	const tmp = c.allocStr(s, true);
	return c.callHle('oleaut32.dll', 'SysAllocString', [tmp]).finally(() => c.mem.heapFree(tmp));
};

// a guest UTF-16 string the caller frees with heapFree
const tmpW = (c: CoverageCall, s: string): number => c.allocStr(s, true);

// registry value through SHGetValueW: string, dword or null
async function regGet(c: CoverageCall, hkey: number, sub: string, value: string): Promise<{ type: number; data: Uint8Array } | null> {
	const pSub = sub ? tmpW(c, sub) : 0;
	const pVal = tmpW(c, value);
	const pType = c.scratch(4);
	const pcb = c.scratch(4);
	const cap = 2048;
	const buf = c.scratch(cap);
	c.mem.writeU32(pcb, cap);
	// SHGetValueW wants a subkey; a value of the key itself goes to RegQueryValueExW
	const err = pSub
		? await c.callHle(SH, 'SHGetValueW', [hkey, pSub, pVal, pType, buf, pcb])
		: await c.callHle('advapi32.dll', 'RegQueryValueExW', [hkey, pVal, 0, pType, buf, pcb]);
	const out = err === 0 ? { type: c.mem.readU32(pType), data: c.mem.readBytes(buf, Math.min(cap, c.mem.readU32(pcb))) } : null;
	for (const p of [pSub, pVal, pType, pcb, buf]) if (p) c.mem.heapFree(p);
	return out;
}

const utf16 = (b: Uint8Array): string => {
	let s = '';
	for (let i = 0; i + 1 < b.length; i += 2) {
		const ch = b[i] | (b[i + 1] << 8);
		if (ch === 0) break;
		s += String.fromCharCode(ch);
	}
	return s;
};

async function regGetStr(c: CoverageCall, hkey: number, sub: string, value: string): Promise<string | null> {
	const r = await regGet(c, hkey, sub, value);
	if (!r || (r.type !== REG_SZ && r.type !== REG_EXPAND_SZ)) return null;
	return utf16(r.data);
}

async function regOpen(c: CoverageCall, hkey: number, sub: string, create: boolean, access = KEY_ALL_ACCESS): Promise<{ err: number; h: number }> {
	const pSub = tmpW(c, sub);
	const out = c.scratch(4);
	c.mem.writeU32(out, 0);
	const err = create
		? await c.callHle('advapi32.dll', 'RegCreateKeyExW', [hkey, pSub, 0, 0, 0, access, 0, out, 0])
		: await c.callHle('advapi32.dll', 'RegOpenKeyExW', [hkey, pSub, 0, access, out]);
	const h = c.mem.readU32(out);
	c.mem.heapFree(pSub);
	c.mem.heapFree(out);
	return { err, h: err === 0 ? h : 0 };
}
const regClose = (c: CoverageCall, h: number): Promise<number> => c.callHle('advapi32.dll', 'RegCloseKey', [h]);

// bytes of an ITEMIDLIST including its terminating zero cb
export function pidlSize(mem: GuestMemory, pidl: number): number {
	if (pidl === 0) return 0;
	let off = 0;
	for (let i = 0; i < 4096; i++) {
		const cb = mem.readU16(pidl + off);
		if (cb === 0) break;
		off += cb;
	}
	return off + 2;
}

const hresultFromWin32 = (e: number): number => (e === 0 ? 0 : ((e & 0xffff) | 0x8007_0000) >>> 0);

// ---------------------------------------------------------------------------
// #1, #2 ParseURL

const URL_E_INVALID_SYNTAX = 0x8004_1001;
const SCHEMES: Record<string, number> = {
	ftp: 1, http: 2, gopher: 3, mailto: 4, news: 5, nntp: 6, telnet: 7, wais: 8, file: 9, mk: 10, https: 11,
	shell: 12, snews: 13, local: 14, javascript: 15, vbscript: 16, about: 17, res: 18,
	'ms-shell-rooted': 19, 'ms-shell-idlist': 20, 'hcp': 21, 'mk:@msitstore': 22,
};

export function parseUrlScheme(s: string): { len: number; scheme: number } | null {
	let i = 0;
	while (i < s.length && /[A-Za-z0-9+.-]/.test(s[i])) i++;
	if (s[i] !== ':' || i <= 1) return null;
	return { len: i, scheme: SCHEMES[s.slice(0, i).toLowerCase()] ?? 0 };
}

regAW(1, 2, 'ParseURL', 2, (c, wide) => {
	const p = c.arg(0);
	const out = c.arg(1);
	if (out === 0 || c.mem.readU32(out) !== 24) return c.ret(E_INVALIDARG);
	const s = c.str(p, wide);
	const r = parseUrlScheme(s);
	if (!r) {
		c.mem.writeU32(out + 4, 0);
		return c.ret(URL_E_INVALID_SYNTAX);
	}
	const u = wide ? 2 : 1;
	c.mem.writeU32(out + 4, p);
	c.mem.writeU32(out + 8, r.len);
	c.mem.writeU32(out + 12, p + (r.len + 1) * u);
	c.mem.writeU32(out + 16, s.length - r.len - 1);
	c.mem.writeU32(out + 20, r.scheme);
	c.ret(S_OK);
});

// ---------------------------------------------------------------------------
// default extensions (#3..#6, #445, #446, #511)

// same order as the PFOPEX_ bits: pif com exe bat lnk cmd
const DEF_EXTS = ['.pif', '.com', '.exe', '.bat', '.lnk', '.cmd'];
const PFOPEX_OPTIONAL = 0x40;

async function attribsOf(c: CoverageCall, path: string): Promise<number> {
	const p = tmpW(c, path);
	const a = await c.callHle('kernel32.dll', 'GetFileAttributesW', [p]);
	c.mem.heapFree(p);
	return a >>> 0;
}

// the default-extension rule: returns the path that exists and its attributes, or null
export async function applyDefExt(c: CoverageCall, path: string, which: number): Promise<{ path: string; attribs: number } | null> {
	const extIdx = (() => {
		for (let i = path.length - 1; i >= 0; i--) {
			if (path[i] === '.') return i;
			if (path[i] === '\\' || path[i] === ' ') break;
		}
		return -1;
	})();
	if (which && (extIdx < 0 || !(which & PFOPEX_OPTIONAL))) {
		if (path.length + 4 >= MAX_PATH) return null;
		for (let i = 0; i < DEF_EXTS.length; i++) {
			if (!(which & (1 << i))) continue;
			const cand = path + DEF_EXTS[i];
			const a = await attribsOf(c, cand);
			if (a !== INVALID_FILE_ATTRIBUTES) return { path: cand, attribs: a };
		}
		// a folder or extensionless file matches the empty extension
		const a = await attribsOf(c, path);
		return a !== INVALID_FILE_ATTRIBUTES ? { path, attribs: a } : null;
	}
	const a = await attribsOf(c, path);
	return a !== INVALID_FILE_ATTRIBUTES ? { path, attribs: a } : null;
}

const isUncServerOrShare = (s: string): boolean => /^\\\\[^\\]+(\\[^\\]+)?\\?$/.test(s);

regAW(3, 4, 'PathFileExistsDefExt', 2, async (c, wide) => {
	const p = c.arg(0);
	if (p === 0) return c.ret(0);
	const s = c.str(p, wide);
	if (isUncServerOrShare(s)) return c.ret(0);
	const r = await applyDefExt(c, s, c.arg(1));
	if (!r) return c.ret(0);
	if (r.path !== s) c.putStr(p, r.path, MAX_PATH, wide);
	c.ret(1);
});

reg(511, 'PathFileExistsDefExtAndAttributesW', 3, async (c) => {
	const p = c.arg(0);
	const pAttr = c.arg(2);
	if (pAttr) c.mem.writeU32(pAttr, INVALID_FILE_ATTRIBUTES);
	if (p === 0) return c.ret(0);
	const s = c.str(p, true);
	const r = await applyDefExt(c, s, c.arg(1));
	if (!r) return c.ret(0);
	if (r.path !== s) c.putStr(p, r.path, MAX_PATH, true);
	if (pAttr) c.mem.writeU32(pAttr, r.attribs);
	c.ret(1);
});

regAW(445, 446, 'PathFileExistsAndAttributes', 2, async (c, wide) => {
	const pAttr = c.arg(1);
	const a = c.arg(0) ? await attribsOf(c, c.str(c.arg(0), wide)) : INVALID_FILE_ATTRIBUTES;
	if (pAttr) c.mem.writeU32(pAttr, a);
	c.ret(a !== INVALID_FILE_ATTRIBUTES ? 1 : 0);
});

// split a ;-separated search path the way NextPath does (blanks trimmed, empty pieces skipped)
export function splitSearchPath(s: string): string[] {
	return s.split(';').map((x) => x.trim()).filter(Boolean);
}

regAW(449, 450, 'NextPath', 3, (c, wide) => {
	const p = c.arg(0);
	if (p === 0) return c.ret(0);
	const u = wide ? 2 : 1;
	const s = c.str(p, wide);
	let i = 0;
	while (s[i] === ';') i++;
	if (i >= s.length) return c.ret(0);
	let end = s.indexOf(';', i);
	if (end < 0) end = s.length;
	const piece = s.slice(i, end).replace(/^ +| +$/g, '');
	if (!piece) return c.ret(0);
	c.putStr(c.arg(1), piece, c.argI(2), wide);
	c.ret(p + (end < s.length ? end + 1 : end) * u);
});

regAW(5, 6, 'PathFindOnPathEx', 3, async (c, wide) => {
	const p = c.arg(0);
	if (p === 0) return c.ret(0);
	const file = c.str(p, wide);
	const which = c.arg(2);
	const dirs: string[] = [];
	const others = c.arg(1);
	if (others !== 0) {
		for (let i = 0; i < 64; i++) {
			const d = c.mem.readU32(others + i * 4);
			if (d === 0) break;
			dirs.push(c.str(d, wide));
		}
	}
	const sysRoot = c.host.env.get('SYSTEMROOT') ?? 'C:\\Windows';
	dirs.push(`${sysRoot}\\System32`, `${sysRoot}\\System`, sysRoot, ...splitSearchPath(c.host.env.get('PATH') ?? ''));
	const seen = new Set<string>();
	for (const d of dirs) {
		const key = d.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		const r = await applyDefExt(c, `${d.replace(/\\$/, '')}\\${file}`, which);
		if (r) {
			c.putStr(p, r.path, MAX_PATH, wide);
			return c.ret(1);
		}
	}
	c.ret(0);
});

// '/' to '\'; the colon half of the name was never implemented
regAW(447, 448, 'FixSlashesAndColon', 1, (c, wide) => {
	const p = c.arg(0);
	if (p === 0) return c.ret(0);
	const s = c.str(p, wide, MAX_PATH * 4);
	if (s.includes('/')) c.putStr(p, s.replace(/\//g, '\\'), s.length + 1, wide);
	c.ret(0);
});

const PIVC_ALLOW_QUESTIONMARK = 0x1;
const PIVC_ALLOW_STAR = 0x2;
const PIVC_ALLOW_DOT = 0x4;
const PIVC_ALLOW_SLASH = 0x8;
const PIVC_ALLOW_COLON = 0x10;
const PIVC_ALLOW_SEMICOLON = 0x20;
const PIVC_ALLOW_COMMA = 0x40;
const PIVC_ALLOW_SPACE = 0x80;
const PIVC_ALLOW_NONALPHABETIC = 0x100;
const PIVC_ALLOW_QUOTE = 0x200;

export function pathIsValidChar(ch: number, flags: number): boolean {
	switch (ch) {
		case 0x7c: case 0x3e: case 0x3c: case 0x2f:
			return false;
		case 0x3f: return (flags & PIVC_ALLOW_QUESTIONMARK) !== 0;
		case 0x2a: return (flags & PIVC_ALLOW_STAR) !== 0;
		case 0x2e: return (flags & PIVC_ALLOW_DOT) !== 0;
		case 0x5c: return (flags & PIVC_ALLOW_SLASH) !== 0;
		case 0x3a: return (flags & PIVC_ALLOW_COLON) !== 0;
		case 0x3b: return (flags & PIVC_ALLOW_SEMICOLON) !== 0;
		case 0x2c: return (flags & PIVC_ALLOW_COMMA) !== 0;
		case 0x20: return (flags & PIVC_ALLOW_SPACE) !== 0;
		case 0x22: return (flags & PIVC_ALLOW_QUOTE) !== 0;
	}
	if ((ch >= 0x61 && ch <= 0x7a) || (ch >= 0x41 && ch <= 0x5a)) return true;
	if (ch < 0x20) return false;
	return (flags & PIVC_ALLOW_NONALPHABETIC) !== 0;
}

reg(455, 'PathIsValidCharA', 2, (c) => c.ret(pathIsValidChar(c.arg(0) & 0xff, c.arg(1)) ? 1 : 0));
reg(456, 'PathIsValidCharW', 2, (c) => c.ret(pathIsValidChar(c.arg(0) & 0xffff, c.arg(1)) ? 1 : 0));

// in-place case mapping that leaves double-byte characters alone; ANSI code page 1252 has none
const caseNoDbcs = (upper: boolean) => (c: CoverageCall, wide: boolean) => {
	const p = c.arg(0);
	if (p === 0) return c.ret(0);
	const s = c.str(p, wide, MAX_PATH * 4);
	c.putStr(p, upper ? s.toUpperCase() : s.toLowerCase(), s.length + 1, wide);
	c.ret(p);
};
regAW(451, 452, 'CharUpperNoDBCS', 1, caseNoDbcs(true));
regAW(453, 454, 'CharLowerNoDBCS', 1, caseNoDbcs(false));

// ---------------------------------------------------------------------------
// strings (#29, #345, #346, #364, #365, #400)

// C1_SPACE characters of the Unicode table GetStringTypeW reads
export function isCharSpaceW(ch: number): boolean {
	return (
		(ch >= 0x09 && ch <= 0x0d) || ch === 0x20 || ch === 0x85 || ch === 0xa0 || ch === 0x1680 ||
		(ch >= 0x2000 && ch <= 0x200b) || ch === 0x2028 || ch === 0x2029 || ch === 0x202f || ch === 0x205f ||
		ch === 0x3000 || ch === 0xfeff
	);
}
reg(29, 'IsCharSpaceW', 1, (c) => c.ret(isCharSpaceW(c.arg(0) & 0xffff) ? 1 : 0));

// copies at most cch-1 characters plus NUL; returns the end pointer
const strCpyNX = (c: CoverageCall, dst: number, src: number, cch: number, wide: boolean): number => {
	if (dst === 0 || src === 0 || (cch | 0) <= 0) return dst;
	const s = c.str(src, wide, cch);
	const n = c.putStr(dst, s, cch, wide);
	return dst + n * (wide ? 2 : 1);
};
reg(399, 'StrCpyNXA', 3, (c) => c.ret(strCpyNX(c, c.arg(0), c.arg(1), c.arg(2), false)));
reg(400, 'StrCpyNXW', 3, (c) => c.ret(strCpyNX(c, c.arg(0), c.arg(1), c.arg(2), true)));

// (src, dst, cch): returns characters copied plus one, the way StrCpyNX - dst + 1 does
reg(345, 'SHAnsiToAnsi', 3, (c) => {
	const end = strCpyNX(c, c.arg(1), c.arg(0), c.arg(2), false);
	c.ret(c.arg(1) ? end - c.arg(1) + 1 : 0);
});
reg(346, 'SHUnicodeToUnicode', 3, (c) => {
	const end = strCpyNX(c, c.arg(1), c.arg(0), c.arg(2), true);
	c.ret(c.arg(1) ? (end - c.arg(1)) / 2 + 1 : 0);
});

reg(364, 'DoesStringRoundTripA', 3, (c) => {
	if (c.arg(1) && c.argI(2) > 0) c.putStr(c.arg(1), c.str(c.arg(0), false), c.argI(2), false);
	c.ret(1);
});

// Windows-1252 maps every byte, so a string round-trips when each character is in it
const CP1252_HIGH = '\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178';
export function toCp1252(s: string): { bytes: string; exact: boolean } {
	let out = '';
	let exact = true;
	for (const ch of s) {
		const u = ch.charCodeAt(0);
		if (u < 0x80 || (u >= 0xa0 && u <= 0xff)) out += String.fromCharCode(u);
		else {
			const i = CP1252_HIGH.indexOf(ch);
			if (i >= 0) out += String.fromCharCode(0x80 + i);
			else {
				out += '?';
				exact = false;
			}
		}
	}
	return { bytes: out, exact };
}
reg(365, 'DoesStringRoundTripW', 3, (c) => {
	const r = toCp1252(c.str(c.arg(0), true));
	if (c.arg(1) && c.argI(2) > 0) c.putStr(c.arg(1), r.bytes, c.argI(2), false);
	c.ret(r.exact ? 1 : 0);
});

// ---------------------------------------------------------------------------
// data block lists (#17..#22): DATABLOCK_HEADER {cbSize, dwSignature} blocks
// back to back in one LocalAlloc block, ended by a zero DWORD

function listBlocks(mem: GuestMemory, list: number): Array<{ off: number; size: number; sig: number }> {
	const out: Array<{ off: number; size: number; sig: number }> = [];
	if (list === 0) return out;
	let off = 0;
	for (let i = 0; i < 4096; i++) {
		const size = mem.readU32(list + off);
		if (size < 8) break;
		out.push({ off, size, sig: mem.readU32(list + off + 4) });
		off += size;
	}
	return out;
}

function rebuildList(mem: GuestMemory, parts: Uint8Array[]): number {
	if (parts.length === 0) return 0;
	const total = parts.reduce((n, p) => n + p.length, 0) + 4;
	const p = mem.heapAlloc(total, true);
	let off = 0;
	for (const b of parts) {
		mem.writeBytes(p + off, b);
		off += b.length;
	}
	mem.writeU32(p + off, 0);
	return p;
}

function removeBlock(mem: GuestMemory, ppList: number, sig: number): boolean {
	const list = mem.readU32(ppList);
	const blocks = listBlocks(mem, list);
	const keep = blocks.filter((b) => b.sig !== sig);
	if (keep.length === blocks.length) return false;
	const parts = keep.map((b) => mem.readBytes(list + b.off, b.size));
	mem.heapFree(list);
	mem.writeU32(ppList, rebuildList(mem, parts));
	return true;
}

reg(20, 'SHAddDataBlock', 2, (c) => {
	const ppList = c.arg(0);
	const item = c.arg(1);
	if (ppList === 0 || item === 0) return c.ret(0);
	const size = c.mem.readU32(item);
	if (size < 8) return c.ret(0);
	removeBlock(c.mem, ppList, c.mem.readU32(item + 4));
	const list = c.mem.readU32(ppList);
	const parts = listBlocks(c.mem, list).map((b) => c.mem.readBytes(list + b.off, b.size));
	parts.push(c.mem.readBytes(item, size));
	if (list) c.mem.heapFree(list);
	c.mem.writeU32(ppList, rebuildList(c.mem, parts));
	c.ret(1);
});

reg(21, 'SHRemoveDataBlock', 2, (c) => c.ret(c.arg(0) && removeBlock(c.mem, c.arg(0), c.arg(1)) ? 1 : 0));

reg(22, 'SHFindDataBlock', 2, (c) => {
	const list = c.arg(0);
	const b = listBlocks(c.mem, list).find((x) => x.sig === c.arg(1));
	c.ret(b ? list + b.off : 0);
});

reg(19, 'SHFreeDataBlockList', 1, (c) => {
	if (c.arg(0)) c.mem.heapFree(c.arg(0));
	c.ret(0);
});

const STG_E_MEDIUMFULL = 0x8003_0070;
reg(17, 'SHWriteDataBlockList', 2, async (c) => {
	const stm = c.arg(0);
	const list = c.arg(1);
	if (stm === 0) return c.ret(E_INVALIDARG);
	const cbw = c.scratch(4);
	try {
		for (const b of listBlocks(c.mem, list)) {
			c.mem.writeU32(cbw, 0);
			const hr = await callComMethod(c, stm, 4, [list + b.off, b.size, cbw]);
			if (failed(hr)) return c.ret(hr);
			if (c.mem.readU32(cbw) !== b.size) return c.ret(STG_E_MEDIUMFULL);
		}
		const zero = c.scratch(4);
		const hr = await callComMethod(c, stm, 4, [zero, 4, cbw]);
		c.mem.heapFree(zero);
		c.ret(failed(hr) ? hr : c.mem.readU32(cbw) === 4 ? S_OK : STG_E_MEDIUMFULL);
	} finally {
		c.mem.heapFree(cbw);
	}
});

reg(18, 'SHReadDataBlockList', 2, async (c) => {
	const stm = c.arg(0);
	const ppList = c.arg(1);
	if (stm === 0 || ppList === 0) return c.ret(E_INVALIDARG);
	c.mem.writeU32(ppList, 0);
	const parts: Uint8Array[] = [];
	const head = c.scratch(4);
	const cbr = c.scratch(4);
	let hr = S_OK;
	for (let i = 0; i < 4096; i++) {
		c.mem.writeU32(cbr, 0);
		hr = await callComMethod(c, stm, 3, [head, 4, cbr]);
		if (failed(hr) || c.mem.readU32(cbr) !== 4) break;
		const size = c.mem.readU32(head);
		if (size === 0) break;
		if (size < 8 || size > 0x100_0000) {
			hr = E_FAIL;
			break;
		}
		const blk = c.mem.heapAlloc(size, true);
		c.mem.writeU32(blk, size);
		hr = await callComMethod(c, stm, 3, [blk + 4, size - 4, cbr]);
		const got = c.mem.readU32(cbr);
		if (!failed(hr) && got === size - 4) parts.push(c.mem.readBytes(blk, size));
		c.mem.heapFree(blk);
		if (failed(hr) || got !== size - 4) break;
	}
	c.mem.heapFree(head);
	c.mem.heapFree(cbr);
	c.mem.writeU32(ppList, rebuildList(c.mem, parts));
	c.ret(failed(hr) ? hr : S_OK);
});

// ---------------------------------------------------------------------------
// FDSA (#208..#211): {num_items, mem, blocks_alloced, BYTE inc, BYTE block_size, BYTE flags}

reg(208, 'FDSA_Initialize', 5, (c) => {
	const [blockSize, inc, info, mem, init] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	c.mem.writeU32(info, 0);
	c.mem.writeU32(info + 4, mem);
	c.mem.writeU32(info + 8, init);
	c.mem.writeU8(info + 12, (inc || 1) & 0xff);
	c.mem.writeU8(info + 13, blockSize & 0xff);
	c.mem.writeU8(info + 14, 0);
	c.ret(1);
});

reg(209, 'FDSA_Destroy', 1, (c) => {
	const info = c.arg(0);
	if (c.mem.readU8(info + 14) & 1) c.mem.heapFree(c.mem.readU32(info + 4));
	c.ret(1);
});

reg(210, 'FDSA_InsertItem', 3, (c) => {
	const [info, whereIn, block] = [c.arg(0), c.arg(1), c.arg(2)];
	const n = c.mem.readU32(info);
	const where = Math.min(whereIn, n);
	const bs = c.mem.readU8(info + 13);
	let mem = c.mem.readU32(info + 4);
	const alloced = c.mem.readU32(info + 8);
	if (n >= alloced) {
		const inc = c.mem.readU8(info + 12);
		const size = (alloced + inc) * bs;
		const owned = (c.mem.readU8(info + 14) & 1) !== 0;
		const next = c.mem.heapAlloc(Math.max(1, size), true);
		if (mem && n) c.mem.writeBytes(next, c.mem.readBytes(mem, n * bs));
		if (owned && mem) c.mem.heapFree(mem);
		mem = next;
		c.mem.writeU32(info + 4, mem);
		c.mem.writeU8(info + 14, c.mem.readU8(info + 14) | 1);
		c.mem.writeU32(info + 8, alloced + inc);
	}
	if (where < n) c.mem.writeBytes(mem + (where + 1) * bs, c.mem.readBytes(mem + where * bs, (n - where) * bs));
	c.mem.writeBytes(mem + where * bs, c.mem.readBytes(block, bs));
	c.mem.writeU32(info, n + 1);
	c.ret(where);
});

reg(211, 'FDSA_DeleteItem', 2, (c) => {
	const [info, where] = [c.arg(0), c.arg(1)];
	const n = c.mem.readU32(info);
	if (where >= n) return c.ret(0);
	const bs = c.mem.readU8(info + 13);
	const mem = c.mem.readU32(info + 4);
	if (where < n - 1) c.mem.writeBytes(mem + where * bs, c.mem.readBytes(mem + (where + 1) * bs, (n - 1 - where) * bs));
	c.mem.writeU32(info, n - 1);
	c.ret(1);
});

// ---------------------------------------------------------------------------
// menus (#179, #181, #182, #192)

const U = 'user32.dll';
reg(179, 'SHMenuIndexFromID', 2, async (c) => {
	const n = (await c.callHle(U, 'GetMenuItemCount', [c.arg(0)])) | 0;
	for (let i = 0; i < n; i++) {
		if ((await c.callHle(U, 'GetMenuItemID', [c.arg(0), i])) === c.arg(1)) return c.ret(i);
	}
	c.ret(0xffff_ffff);
});
reg(181, 'SHEnableMenuItem', 3, async (c) =>
	c.ret(await c.callHle(U, 'EnableMenuItem', [c.arg(0), c.arg(1), c.arg(2) ? 0 : 1]))
);
reg(182, 'SHCheckMenuItem', 3, async (c) =>
	c.ret(await c.callHle(U, 'CheckMenuItem', [c.arg(0), c.arg(1), c.arg(2) ? 8 : 0]))
);
reg(192, 'SHGetMenuFromID', 2, async (c) => {
	const mii = c.scratch(48);
	c.mem.writeU32(mii, 48);
	c.mem.writeU32(mii + 4, 0x4); // MIIM_SUBMENU
	const ok = await c.callHle(U, 'GetMenuItemInfoW', [c.arg(0), c.arg(1), 0, mii]);
	const sub = ok ? c.mem.readU32(mii + 20) : 0;
	c.mem.heapFree(mii);
	c.ret(sub);
});

reg(198, 'SHSearchMapInt', 4, (c) => {
	const [keys, values, n, key] = [c.arg(0), c.arg(1), c.argI(2), c.argI(3)];
	for (let i = 0; i < n; i++) if ((c.mem.readU32(keys + i * 4) | 0) === key) return c.ret(c.mem.readU32(values + i * 4));
	c.ret(0xffff_ffff);
});

reg(342, 'SHInterlockedCompareExchange', 3, (c) => {
	const old = c.mem.readU32(c.arg(0));
	if (old === c.arg(2)) c.mem.writeU32(c.arg(0), c.arg(1));
	c.ret(old);
});

// ---------------------------------------------------------------------------
// forwards to the W API (the *WrapW exports Windows 7 forwards to other DLLs)

fwd(72, 'user32.dll', 'GetClipboardFormatNameW', 'GetClipboardFormatNameWrapW');
fwd(289, 'winmm.dll', 'PlaySoundW', 'PlaySoundWrapW');
fwd(304, 'gdi32.dll', 'CreateMetaFileW', 'CreateMetaFileWrapW');
fwd(313, 'shell32.dll', 'SHGetFileInfoW', 'SHGetFileInfoWrapW');
fwd(318, 'shell32.dll', 'DragQueryFileW', 'DragQueryFileWrapW');
fwd(332, 'user32.dll', 'CallMsgFilterW', 'CallMsgFilterWrapW');
fwd(333, 'shell32.dll', 'SHBrowseForFolderW', 'SHBrowseForFolderWrapW');
fwd(334, 'shell32.dll', 'SHGetPathFromIDListW', 'SHGetPathFromIDListWrapW');
fwd(335, 'shell32.dll', 'ShellExecuteExW', 'ShellExecuteExWrapW');
fwd(336, 'shell32.dll', 'SHFileOperationW', 'SHFileOperationWrapW');
fwd(337, 'shell32.dll', 'ExtractIconExW', 'ExtractIconExWrapW');
fwd(350, 'version.dll', 'GetFileVersionInfoSizeW', 'GetFileVersionInfoSizeWrapW');
fwd(351, 'version.dll', 'GetFileVersionInfoW', 'GetFileVersionInfoWrapW');
fwd(352, 'version.dll', 'VerQueryValueW', 'VerQueryValueWrapW');
fwd(357, 'shell32.dll', 'SHGetNewLinkInfoW', 'SHGetNewLinkInfoWrapW');
fwd(370, 'shell32.dll', 'ExtractIconW', 'ExtractIconWrapW');
fwd(389, 'comdlg32.dll', 'GetSaveFileNameW', 'GetSaveFileNameWrapW');
fwd(391, 'mpr.dll', 'WNetGetLastErrorW', 'WNetGetLastErrorWrapW');
fwd(394, 'shell32.dll', 'SHChangeNotify', 'SHChangeNotifyWrap');
fwd(401, 'comdlg32.dll', 'PageSetupDlgW', 'PageSetupDlgWrapW');
fwd(402, 'comdlg32.dll', 'PrintDlgW', 'PrintDlgWrapW');
fwd(403, 'comdlg32.dll', 'GetOpenFileNameW', 'GetOpenFileNameWrapW');
// SHCoCreateInstanceAC has CoCreateInstance's arguments and checks no approval list in this shell
fwd(549, 'ole32.dll', 'CoCreateInstance', 'SHCoCreateInstanceAC');
// XP SP3's #556 is GetPrivateProfileStringW with the same arguments
fwd(556, 'kernel32.dll', 'GetPrivateProfileStringW');
fwd(615, SH, 'SHCreateThreadWithHandle');

// ---------------------------------------------------------------------------
// IUnknown helpers (#186..#190, #195, #200..#202, #267, #268, #355, #514, #538, #545)

// IDropTarget: DragEnter(pdo, grfKeyState, POINTL, pdwEffect) slot 3, DragLeave 5, Drop 6
reg(186, 'SHSimulateDrop', 5, async (c) => {
	const [drop, pdo, keys, ppt, peff] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	const x = ppt ? c.mem.readU32(ppt) : 0;
	const y = ppt ? c.mem.readU32(ppt + 4) : 0;
	const effect = peff || c.scratch(4);
	if (!peff) c.mem.writeU32(effect, 7);
	let hr = await callComMethod(c, drop, 3, [pdo, keys, x, y, effect]);
	if (c.mem.readU32(effect) !== 0) hr = await callComMethod(c, drop, 6, [pdo, keys, x, y, effect]);
	else await callComMethod(c, drop, 5, []);
	if (!peff) c.mem.heapFree(effect);
	c.ret(hr);
});

reg(187, 'SHLoadFromPropertyBag', 2, async (c) => {
	if (!c.arg(0) || !c.arg(1)) return c.ret(E_INVALIDARG);
	const ppb = await qi(c, c.arg(0), IID_IPersistPropertyBag);
	if (!ppb) return c.ret(E_NOINTERFACE);
	const hr = await callComMethod(c, ppb, 5, [c.arg(1), 0]);
	await release(c, ppb);
	c.ret(hr);
});

// IOleControlSite: TranslateAccelerator slot 7, OnFocus slot 8
reg(188, 'IUnknown_TranslateAcceleratorOCS', 3, async (c) => {
	const s = await qi(c, c.arg(0), IID_IOleControlSite);
	if (!s) return c.ret(c.arg(0) ? E_NOINTERFACE : E_FAIL);
	const hr = await callComMethod(c, s, 7, [c.arg(1), c.arg(2)]);
	await release(c, s);
	c.ret(hr);
});
reg(189, 'IUnknown_OnFocusOCS', 2, async (c) => {
	const s = await qi(c, c.arg(0), IID_IOleControlSite);
	if (!s) return c.ret(c.arg(0) ? E_NOINTERFACE : E_FAIL);
	const hr = await callComMethod(c, s, 8, [c.arg(1)]);
	await release(c, s);
	c.ret(hr);
});

// IRestrict::IsRestricted(pguidID, dwRestrictAction, pvarArgs, pdwRestrictionResult)
reg(190, 'IUnknown_HandleIRestrict', 5, async (c) => {
	const pres = c.arg(4);
	if (pres) c.mem.writeU32(pres, 0);
	if (!c.arg(0) || !c.arg(1)) return c.ret(E_INVALIDARG);
	const r = await qi(c, c.arg(0), IID_IRestrict);
	if (!r) return c.ret(E_NOINTERFACE);
	const hr = await callComMethod(c, r, 3, [c.arg(1), c.arg(2), c.arg(3), pres]);
	await release(c, r);
	c.ret(hr);
});

// TRUE unless the item's IQueryInfo says QIF_DONTEXPANDFOLDER
reg(195, 'SHIsExpandableFolder', 2, async (c) => {
	const psf = c.arg(0);
	if (!psf) return c.ret(1);
	const ppidl = c.scratch(8);
	c.mem.writeU32(ppidl, c.arg(1));
	const out = ppidl + 4;
	let ret = 1;
	const hr = await callComMethod(c, psf, 10, [0, 1, ppidl, guidPtr(c, IID_IQueryInfo), 0, out]);
	if (!failed(hr) && c.mem.readU32(out)) {
		const pqi = c.mem.readU32(out);
		const pf = c.scratch(4);
		// IQueryInfo: GetInfoTip slot 3, GetInfoFlags slot 4
		if (!failed(await callComMethod(c, pqi, 4, [pf]))) ret = c.mem.readU32(pf) & 0x2 ? 0 : 1;
		c.mem.heapFree(pf);
		await release(c, pqi);
	}
	c.mem.heapFree(ppidl);
	c.ret(ret);
});

const OCTD_DOWN = 1;
const OCTD_DOWNBROADCAST = 2;
// direction a command group's commands travel in a browser frame
async function qsDirection(c: CoverageCall, pguid: number, cCmds: number, pCmds: number): Promise<number> {
	let octd = 0;
	if (pguid === 0) {
		for (let i = 0; i < cCmds; i++) {
			const id = c.mem.readU32(pCmds + i * 8);
			if (id === 23 || id === 22 || id === 36) octd |= OCTD_DOWNBROADCAST; // STOP, REFRESH, ENABLE_INTERACTION
			else if (id === 11 || id === 12 || id === 13 || id === 17) octd |= OCTD_DOWN; // CUT COPY PASTE SELECTALL
			else octd |= 4;
		}
	} else if (readGuid(c.mem, pguid) === CGID_Explorer) {
		for (let i = 0; i < cCmds; i++) {
			const id = c.mem.readU32(pCmds + i * 8);
			// SBCMDID_FILEDELETE, FILEPROPERTIES, FILERENAME, CREATESHORTCUT
			if (id === 0x23 || id === 0x24 || id === 0x25 || id === 0x26) octd |= OCTD_DOWN;
		}
	}
	return octd;
}

reg(202, 'IsQSForward', 3, async (c) => {
	const d = await qsDirection(c, c.arg(0), c.argI(1), c.arg(2));
	c.ret(d === OCTD_DOWN || d === OCTD_DOWNBROADCAST ? d : (OLECMDERR_E_NOTSUPPORTED | 0) >>> 0);
});

// IOleCommandTarget: QueryStatus slot 3, Exec slot 4
reg(200, 'MayQSForward', 6, async (c) => {
	const [punk, , pguid, cCmds, pCmds, pText] = [c.arg(0), c.argI(1), c.arg(2), c.arg(3), c.arg(4), c.arg(5)];
	const d = await qsDirection(c, pguid, cCmds, pCmds);
	if (d !== OCTD_DOWN && d !== OCTD_DOWNBROADCAST) return c.ret(OLECMDERR_E_NOTSUPPORTED);
	const ct = await qi(c, punk, IID_IOleCommandTarget);
	if (!ct) return c.ret(OLECMDERR_E_NOTSUPPORTED);
	const hr = await callComMethod(c, ct, 3, [pguid, cCmds, pCmds, pText]);
	await release(c, ct);
	c.ret(hr);
});
reg(201, 'MayExecForward', 7, async (c) => {
	const [punk, , pguid, id, opt, vin, vout] = [c.arg(0), c.argI(1), c.arg(2), c.arg(3), c.arg(4), c.arg(5), c.arg(6)];
	const cmd = c.scratch(8);
	c.mem.writeU32(cmd, id);
	const d = await qsDirection(c, pguid, 1, cmd);
	c.mem.heapFree(cmd);
	if (d !== OCTD_DOWN && d !== OCTD_DOWNBROADCAST) return c.ret(OLECMDERR_E_NOTSUPPORTED);
	const ct = await qi(c, punk, IID_IOleCommandTarget);
	if (!ct) return c.ret(OLECMDERR_E_NOTSUPPORTED);
	const hr = await callComMethod(c, ct, 4, [pguid, id, opt, vin, vout]);
	await release(c, ct);
	c.ret(hr);
});

reg(267, 'SHWeakQueryInterface', 4, async (c) => {
	const [outer, inner, riid, ppv] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (ppv) c.mem.writeU32(ppv, 0);
	if (!outer || !inner) return c.ret(E_NOINTERFACE);
	const hr = await callComMethod(c, inner, 0, [riid, ppv]);
	if (!failed(hr)) await release(c, outer);
	c.ret(hr);
});
reg(268, 'SHWeakReleaseInterface', 2, async (c) => {
	const [outer, ppv] = [c.arg(0), c.arg(1)];
	if (outer && ppv && c.mem.readU32(ppv)) {
		await callComMethod(c, outer, 1, []);
		await release(c, c.mem.readU32(ppv));
		c.mem.writeU32(ppv, 0);
	}
	c.ret(0);
});

// the interfaces that carry EnableModeless, with its vtable slot
const MODELESS: ReadonlyArray<readonly [string, number]> = [
	[IID_IOleInPlaceActiveObject, 9],
	[IID_IOleInPlaceFrame, 13],
	[IID_IShellBrowser, 9],
	[IID_IInternetSecurityMgrSite, 4],
	[IID_IDocHostUIHandler, 8],
];
reg(355, 'IUnknown_EnableModeless', 2, async (c) => {
	if (!c.arg(0)) return c.ret(E_FAIL);
	for (const [iid, slot] of MODELESS) {
		const p = await qi(c, c.arg(0), iid);
		if (!p) continue;
		const hr = await callComMethod(c, p, slot, [c.arg(1)]);
		await release(c, p);
		return c.ret(hr);
	}
	c.ret(E_NOINTERFACE);
});

// IProfferService: ProfferService(sid, psp, pdwCookie) slot 3, RevokeService(cookie) slot 4
reg(514, 'IUnknown_ProfferService', 4, async (c) => {
	const [site, sid, svc, pcookie] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	const out = c.scratch(4);
	let hr = await queryService(c, site, SID_SProfferService, guidPtr(c, IID_IProfferService), out);
	const ps = c.mem.readU32(out);
	c.mem.heapFree(out);
	if (!failed(hr) && ps) {
		if (svc) hr = await callComMethod(c, ps, 3, [sid, svc, pcookie]);
		else if (pcookie) {
			hr = await callComMethod(c, ps, 4, [c.mem.readU32(pcookie)]);
			c.mem.writeU32(pcookie, 0);
		}
		await release(c, ps);
	}
	c.ret(hr);
});
// the IE 5 form: (punkSite, sidWhere, sidWhat, pService, pdwCookie) proffered at sidWhere
reg(470, 'IUnknown_ProfferServiceOld', 5, async (c) => {
	const [site, sidWhere, sidWhat, svc, pcookie] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	const out = c.scratch(4);
	let hr = await queryService(c, site, sidWhere, guidPtr(c, IID_IProfferService), out);
	const ps = c.mem.readU32(out);
	c.mem.heapFree(out);
	if (!failed(hr) && ps) {
		if (svc) hr = await callComMethod(c, ps, 3, [sidWhat, svc, pcookie]);
		else if (pcookie) {
			hr = await callComMethod(c, ps, 4, [c.mem.readU32(pcookie)]);
			c.mem.writeU32(pcookie, 0);
		}
		await release(c, ps);
	}
	c.ret(hr);
});

reg(538, 'IUnknown_QueryServiceForWebBrowserApp', 3, async (c) =>
	c.ret(await queryService(c, c.arg(0), SID_SWebBrowserApp, c.arg(1), c.arg(2)))
);

// IShellBrowserService::GetPropertyBag(dwFlags, riid, ppv) is its first method
reg(536, 'IUnknown_QueryServicePropertyBag', 4, async (c) => {
	const out = c.scratch(4);
	let hr = await queryService(c, c.arg(0), SID_STopLevelBrowser, guidPtr(c, IID_IShellBrowserService), out);
	const sbs = c.mem.readU32(out);
	c.mem.heapFree(out);
	if (!failed(hr) && sbs) {
		hr = await callComMethod(c, sbs, 3, [c.arg(1), c.arg(2), c.arg(3)]);
		await release(c, sbs);
	}
	c.ret(hr);
});

// IWebBrowser2::ShowBrowserBar(VARIANT* clsid, VARIANT* show, VARIANT* size) is slot 53
reg(539, 'IUnknown_ShowBrowserBar', 3, async (c) => {
	const out = c.scratch(4);
	let hr = await queryService(c, c.arg(0), SID_SWebBrowserApp, guidPtr(c, IID_IWebBrowser2), out);
	const wb = c.mem.readU32(out);
	c.mem.heapFree(out);
	if (failed(hr) || !wb) return c.ret(hr);
	const vClsid = allocVariant(c, VT_BSTR);
	c.mem.writeU32(vClsid + 8, await allocBstr(c, readGuid(c.mem, c.arg(1))));
	const vShow = allocVariant(c, VT_BOOL);
	c.mem.writeU16(vShow + 8, c.arg(2) ? 0xffff : 0);
	const vSize = allocVariant(c, VT_EMPTY);
	hr = await callComMethod(c, wb, 53, [vClsid, vShow, vSize]);
	for (const v of [vClsid, vShow, vSize]) await freeVariant(c, v);
	await release(c, wb);
	c.ret(hr);
});

// IContextMenu3::HandleMenuMsg2 slot 7, IContextMenu2::HandleMenuMsg slot 6
reg(545, 'SHForwardContextMenuMsg', 6, async (c) => {
	const [punk, msg, wp, lp, plres, useCm2] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4), c.arg(5)];
	if (!punk) return c.ret(E_FAIL);
	const cm3 = await qi(c, punk, IID_IContextMenu3);
	if (cm3) {
		const hr = await callComMethod(c, cm3, 7, [msg, wp, lp, plres]);
		await release(c, cm3);
		return c.ret(hr);
	}
	if (useCm2) {
		const cm2 = await qi(c, punk, IID_IContextMenu2);
		if (cm2) {
			if (plres) c.mem.writeU32(plres, 0);
			const hr = await callComMethod(c, cm2, 6, [msg, wp, lp]);
			await release(c, cm2);
			return c.ret(hr);
		}
	}
	c.ret(E_FAIL);
});

reg(611, 'IUnknown_RemoveBackReferences', 1, async (c) => {
	const p = await qi(c, c.arg(0), IID_IObjectWithBackReferences);
	if (!p) return c.ret(c.arg(0) ? E_NOINTERFACE : E_FAIL);
	const hr = await callComMethod(c, p, 3, []);
	await release(c, p);
	c.ret(hr);
});

// Windows 7 #638: QueryInterface for {6915C085-510B-44CD-94AF-28DFA56CF92B} and call its fourth method
reg(638, 'IUnknown_SetFolderViewOptionHint', 2, async (c) => {
	const p = await qi(c, c.arg(0), '{6915C085-510B-44CD-94AF-28DFA56CF92B}');
	if (!p) return c.ret(c.arg(0) ? E_NOINTERFACE : E_FAIL);
	const hr = await callComMethod(c, p, 6, [c.arg(1)]);
	await release(c, p);
	c.ret(hr);
});

// Windows 7 #575: QueryInterface for IWebBrowser2 and Navigate2 to a URL string
reg(575, 'IUnknown_Navigate2', 6, async (c) => {
	const wb = await qi(c, c.arg(0), IID_IWebBrowser2);
	if (!wb) return c.ret(c.arg(0) ? E_NOINTERFACE : E_FAIL);
	const bstr = await allocBstr(c, c.str(c.arg(1), true));
	if (!bstr) {
		await release(c, wb);
		return c.ret(E_OUTOFMEMORY);
	}
	const vUrl = allocVariant(c, VT_BSTR);
	c.mem.writeU32(vUrl + 8, bstr);
	const hr = await callComMethod(c, wb, 52, [vUrl, c.arg(2), c.arg(3), c.arg(4), c.arg(5)]);
	await freeVariant(c, vUrl);
	await release(c, wb);
	c.ret(hr);
});

// ---------------------------------------------------------------------------
// connection points and DISPPARAMS (#281..#288)

// fills args[cnt-1..0] from (vt, value) pairs at va; DISPPARAMS {rgvarg, rgdispidNamedArgs, cArgs, cNamedArgs}
function packDispParams(mem: GuestMemory, params: number, args: number, cnt: number, va: number): void {
	for (let i = cnt - 1, k = 0; i >= 0; i--, k++) {
		const v = args + i * 16;
		mem.writeU32(v, 0);
		mem.writeU32(v + 4, 0);
		mem.writeU16(v, mem.readU32(va + k * 8) & 0xffff);
		mem.writeU32(v + 8, mem.readU32(va + k * 8 + 4));
		mem.writeU32(v + 12, 0);
	}
	if (params) {
		mem.writeU32(params, args);
		mem.writeU32(params + 4, 0);
		mem.writeU32(params + 8, cnt);
		mem.writeU32(params + 12, 0);
	}
}

reg(281, 'SHPackDispParamsV', 4, (c) => {
	packDispParams(c.mem, c.arg(0), c.arg(1), c.arg(2), c.arg(3));
	c.ret(S_OK);
});
// cdecl: the (vt, value) pairs follow cnt on the stack
defCdecl(SH, ['SHPackDispParams', 'Ordinal#282'], (c) => {
	packDispParams(c.mem, c.arg(0), c.arg(1), c.arg(2), (c.cpu.esp + 16) >>> 0);
	c.ret(S_OK);
});

// every sink of the connection point gets IDispatch::Invoke(dispid, IID_NULL, 0, DISPATCH_METHOD, params)
async function invokeSinks(c: CoverageCall, cp: number, dispid: number, params: number): Promise<number> {
	const iid = c.scratch(16);
	const haveIid = !failed(await callComMethod(c, cp, 3, [iid]));
	const pEnum = c.scratch(4);
	let hr = await callComMethod(c, cp, 7, [pEnum]);
	const en = c.mem.readU32(pEnum);
	c.mem.heapFree(pEnum);
	if (failed(hr) || !en) {
		c.mem.heapFree(iid);
		return hr;
	}
	let dp = params;
	if (!dp) dp = c.scratch(16);
	const cd = c.scratch(8);
	const iidNull = c.scratch(16);
	for (let i = 0; i < 10000; i++) {
		if ((await callComMethod(c, en, 3, [1, cd, 0])) !== S_OK) break;
		const unk = c.mem.readU32(cd);
		let disp = haveIid ? await qi(c, unk, iid) : 0;
		if (!disp) disp = await qi(c, unk, IID_IDispatch);
		if (disp) {
			await callComMethod(c, disp, 6, [dispid, iidNull, 0, 1, dp, 0, 0, 0]);
			await release(c, disp);
		}
		await release(c, unk);
	}
	await release(c, en);
	if (!params) c.mem.heapFree(dp);
	for (const p of [cd, iidNull, iid]) c.mem.heapFree(p);
	hr = S_OK;
	return hr;
}

reg(284, 'IConnectionPoint_SimpleInvoke', 3, async (c) => {
	if (!c.arg(0)) return c.ret(E_NOINTERFACE);
	c.ret(await invokeSinks(c, c.arg(0), c.arg(1), c.arg(2)));
});
reg(283, 'IConnectionPoint_InvokeWithCancel', 5, async (c) => {
	if (!c.arg(0)) return c.ret(E_NOINTERFACE);
	c.ret(await invokeSinks(c, c.arg(0), c.arg(1), c.arg(2)));
});

async function findConnectionPoint(c: CoverageCall, punk: number, riid: number): Promise<number> {
	const cpc = await qi(c, punk, IID_IConnectionPointContainer);
	if (!cpc) return 0;
	const out = c.scratch(4);
	c.mem.writeU32(out, 0);
	const hr = await callComMethod(c, cpc, 4, [riid, out]);
	const cp = failed(hr) ? 0 : c.mem.readU32(out);
	c.mem.heapFree(out);
	await release(c, cpc);
	return cp;
}

defCdecl(SH, ['IUnknown_CPContainerInvokeParam', 'Ordinal#286'], async (c) => {
	const [punk, riid, dispid, buffer, cnt] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	if (!punk) return c.ret(E_NOINTERFACE);
	const cp = await findConnectionPoint(c, punk, riid);
	if (!cp) return c.ret(E_NOINTERFACE);
	const dp = c.scratch(16);
	packDispParams(c.mem, dp, buffer, cnt, (c.cpu.esp + 24) >>> 0);
	const hr = await invokeSinks(c, cp, dispid, dp);
	c.mem.heapFree(dp);
	await release(c, cp);
	c.ret(hr);
});

reg(288, 'IUnknown_CPContainerInvokeIndirect', 4, async (c) => {
	if (!c.arg(0)) return c.ret(E_NOINTERFACE);
	const cp = await findConnectionPoint(c, c.arg(0), c.arg(1));
	if (!cp) return c.ret(E_NOINTERFACE);
	const hr = await invokeSinks(c, cp, c.arg(2), c.arg(3));
	await release(c, cp);
	c.ret(hr);
});

// IPropertyNotifySink::OnChanged(dispid) on every sink
reg(287, 'IUnknown_CPContainerOnChanged', 2, async (c) => {
	if (!c.arg(0)) return c.ret(E_NOINTERFACE);
	const cp = await findConnectionPoint(c, c.arg(0), guidPtr(c, IID_IPropertyNotifySink));
	if (!cp) return c.ret(E_NOINTERFACE);
	const pEnum = c.scratch(4);
	const hr = await callComMethod(c, cp, 7, [pEnum]);
	const en = c.mem.readU32(pEnum);
	c.mem.heapFree(pEnum);
	if (!failed(hr) && en) {
		const cd = c.scratch(8);
		for (let i = 0; i < 10000; i++) {
			if ((await callComMethod(c, en, 3, [1, cd, 0])) !== S_OK) break;
			const unk = c.mem.readU32(cd);
			const sink = await qi(c, unk, IID_IPropertyNotifySink);
			if (sink) {
				await callComMethod(c, sink, 3, [c.arg(1)]);
				await release(c, sink);
			}
			await release(c, unk);
		}
		c.mem.heapFree(cd);
		await release(c, en);
	}
	await release(c, cp);
	c.ret(failed(hr) ? hr : S_OK);
});

// ---------------------------------------------------------------------------
// property bags (#471, #472, #477, #515) and the SHPropertyBag_* helpers

const STGM_WRITE = 1;
const STGM_READWRITE = 2;
const STGM_CREATE = 0x1000;
const canRead = (mode: number): boolean => (mode & 3) !== STGM_WRITE;
const canWrite = (mode: number): boolean => (mode & 3) === STGM_WRITE || (mode & 3) === STGM_READWRITE;

const vtOf = (mem: GuestMemory, v: number): number => mem.readU16(v);

// VariantChangeType in place when the caller asked for a type
async function changeForRead(c: CoverageCall, v: number, vt: number): Promise<number> {
	if (vt === VT_EMPTY || vtOf(c.mem, v) === vt) return S_OK;
	return c.callHle('oleaut32.dll', 'VariantChangeType', [v, v, 0, vt]);
}

// a VARIANT's value as a BSTR string, or null when it does not convert
async function variantText(c: CoverageCall, v: number): Promise<string | null> {
	const t = allocVariant(c);
	const hr = await c.callHle('oleaut32.dll', 'VariantChangeType', [t, v, 0, VT_BSTR]);
	const s = failed(hr) ? null : c.str(c.mem.readU32(t + 8), true, 0x10000);
	await freeVariant(c, t);
	return s;
}

interface BagState {
	mode: number;
	read: (c: CoverageCall, name: string, v: number) => Promise<number>;
	write: (c: CoverageCall, name: string, v: number) => Promise<number>;
	close?: (c: CoverageCall) => Promise<void>;
}

const BAG = new ComClass<BagState>('ShlwapiPropertyBag', [IID_IPropertyBag], [
	{
		name: 'Read',
		argc: 3,
		fn: async (c, _self, st) => {
			const [pName, v] = [c.arg(1), c.arg(2)];
			if (!pName || !v) return c.ret(E_INVALIDARG);
			if (!canRead(st.mode)) return c.ret(E_ACCESSDENIED);
			const want = vtOf(c.mem, v);
			c.mem.writeBytes(v, new Uint8Array(16));
			let hr = await st.read(c, c.str(pName, true), v);
			if (!failed(hr)) hr = await changeForRead(c, v, want);
			if (failed(hr)) c.mem.writeBytes(v, new Uint8Array(16));
			c.ret(hr);
		},
	},
	{
		name: 'Write',
		argc: 2,
		fn: async (c, _self, st) => {
			const [pName, v] = [c.arg(1), c.arg(2)];
			if (!pName || !v) return c.ret(E_INVALIDARG);
			if (!canWrite(st.mode)) return c.ret(E_ACCESSDENIED);
			c.ret(await st.write(c, c.str(pName, true), v));
		},
	},
]);
BAG.onFinalRelease = async (c, _self, st) => {
	if (st.close) await st.close(c);
};

async function bagOut(c: CoverageCall, st: BagState, riid: number, ppv: number): Promise<number> {
	if (ppv) c.mem.writeU32(ppv, 0);
	const obj = BAG.create(c, st);
	const hr = await callComMethod(c, obj, 0, [riid, ppv]);
	await release(c, obj);
	return hr;
}

// in-memory bag: VARIANT copies held in guest memory
export function memoryBag(mode: number): BagState {
	const vals = new Map<string, number>();
	return {
		mode,
		read: async (c, name, v) => {
			const s = vals.get(name.toLowerCase());
			if (s === undefined) return E_INVALIDARG;
			return c.callHle('oleaut32.dll', 'VariantCopy', [v, s]);
		},
		write: async (c, name, v) => {
			const key = name.toLowerCase();
			const old = vals.get(key);
			if (old !== undefined) await freeVariant(c, old);
			const s = allocVariant(c);
			const hr = await c.callHle('oleaut32.dll', 'VariantCopy', [s, v]);
			if (failed(hr)) {
				c.mem.heapFree(s);
				vals.delete(key);
				return hr;
			}
			vals.set(key, s);
			return S_OK;
		},
		close: async (c) => {
			for (const s of vals.values()) await freeVariant(c, s);
			vals.clear();
		},
	};
}

reg(477, 'SHCreatePropertyBagOnMemory', 3, async (c) => c.ret(await bagOut(c, memoryBag(c.arg(0)), c.arg(1), c.arg(2))));

// an IStream over a copy of len bytes at p (CreateStreamOnHGlobal over a fresh block)
async function streamOnBytes(c: CoverageCall, p: number, len: number): Promise<number> {
	const h = c.mem.heapAlloc(Math.max(1, len), true);
	c.mem.writeBytes(h, c.mem.readBytes(p, len));
	const out = c.scratch(4);
	c.mem.writeU32(out, 0);
	const hr = await c.callHle('ole32.dll', 'CreateStreamOnHGlobal', [h, 1, out]);
	const stm = failed(hr) ? 0 : c.mem.readU32(out);
	c.mem.heapFree(out);
	if (!stm) c.mem.heapFree(h);
	return stm;
}

// registry bag: REG_DWORD for the integer types, REG_SZ for the rest, REG_BINARY with a GUID header for streams
function regBag(hk: number, mode: number): BagState {
	return {
		mode,
		read: async (c, name, v) => {
			const r = await regGet(c, hk, '', name);
			if (!r) return E_FAIL;
			const dv = new DataView(r.data.buffer, r.data.byteOffset, r.data.byteLength);
			if (r.type === REG_DWORD && r.data.length >= 4) {
				c.mem.writeU16(v, VT_UI4);
				c.mem.writeU32(v + 8, dv.getUint32(0, true));
				return S_OK;
			}
			if (r.type === REG_SZ || r.type === REG_EXPAND_SZ) {
				c.mem.writeU16(v, VT_BSTR);
				c.mem.writeU32(v + 8, await allocBstr(c, utf16(r.data)));
				return S_OK;
			}
			if (r.type === REG_BINARY && r.data.length > 16) {
				const body = r.data.subarray(16);
				const g = c.mem.heapAlloc(body.length, false);
				c.mem.writeBytes(g, body);
				const out = c.scratch(4);
				const hr = await streamOnBytes(c, g, body.length);
				c.mem.heapFree(g);
				c.mem.heapFree(out);
				if (!hr) return E_OUTOFMEMORY;
				c.mem.writeU16(v, VT_UNKNOWN);
				c.mem.writeU32(v + 8, hr);
				return S_OK;
			}
			return E_FAIL;
		},
		write: async (c, name, v) => {
			const vt = vtOf(c.mem, v);
			const pName = tmpW(c, name);
			try {
				if (vt === VT_EMPTY) {
					await c.callHle('advapi32.dll', 'RegDeleteValueW', [hk, pName]);
					return S_OK;
				}
				if ([16, 2, 3, 22, 17, 18, 19, 23, 11].includes(vt)) {
					const t = allocVariant(c);
					const hr = await c.callHle('oleaut32.dll', 'VariantChangeType', [t, v, 0, VT_UI4]);
					if (failed(hr)) {
						c.mem.heapFree(t);
						return hr;
					}
					const err = await c.callHle('advapi32.dll', 'RegSetValueExW', [hk, pName, 0, REG_DWORD, t + 8, 4]);
					c.mem.heapFree(t);
					return err ? E_FAIL : S_OK;
				}
				const s = await variantText(c, v);
				if (s === null) return E_FAIL;
				const p = tmpW(c, s);
				const err = await c.callHle('advapi32.dll', 'RegSetValueExW', [hk, pName, 0, REG_SZ, p, (s.length + 1) * 2]);
				c.mem.heapFree(p);
				return err ? E_FAIL : S_OK;
			} finally {
				c.mem.heapFree(pName);
			}
		},
		close: async (c) => {
			await regClose(c, hk);
		},
	};
}

async function regBagOn(c: CoverageCall, hkey: number, sub: string, mode: number, riid: number, ppv: number): Promise<number> {
	if (ppv) c.mem.writeU32(ppv, 0);
	const access = canWrite(mode) ? (canRead(mode) ? KEY_READ | KEY_WRITE : KEY_WRITE) : KEY_READ;
	const { err, h } = await regOpen(c, hkey, sub, (mode & STGM_CREATE) !== 0 && canWrite(mode), access);
	if (err) return hresultFromWin32(err);
	return bagOut(c, regBag(h, mode), riid, ppv);
}

reg(471, 'SHCreatePropertyBagOnRegKey', 5, async (c) =>
	c.ret(await regBagOn(c, c.arg(0), c.str(c.arg(1), true), c.arg(2), c.arg(3), c.arg(4)))
);

// INI bag: every value is a string in one section
function iniBag(file: string, section: string, mode: number): BagState {
	const call = async (c: CoverageCall, fn: string, mk: (p: { f: number; s: number }) => number[]): Promise<number> => {
		const f = tmpW(c, file);
		const s = tmpW(c, section);
		const r = await c.callHle('kernel32.dll', fn, mk({ f, s }));
		c.mem.heapFree(f);
		c.mem.heapFree(s);
		return r;
	};
	return {
		mode,
		read: async (c, name, v) => {
			const k = tmpW(c, name);
			const def = tmpW(c, '\u0001');
			const buf = c.scratch(2048 * 2);
			await call(c, 'GetPrivateProfileStringW', ({ f, s }) => [s, k, def, buf, 2048, f]);
			const val = c.str(buf, true, 2048);
			for (const p of [k, def, buf]) c.mem.heapFree(p);
			if (val === '\u0001') return E_INVALIDARG;
			c.mem.writeU16(v, VT_BSTR);
			c.mem.writeU32(v + 8, await allocBstr(c, val));
			return S_OK;
		},
		write: async (c, name, v) => {
			const k = tmpW(c, name);
			let ok: number;
			if (vtOf(c.mem, v) === VT_EMPTY) ok = await call(c, 'WritePrivateProfileStringW', ({ f, s }) => [s, k, 0, f]);
			else {
				const text = await variantText(c, v);
				if (text === null) {
					c.mem.heapFree(k);
					return E_FAIL;
				}
				const p = tmpW(c, text);
				ok = await call(c, 'WritePrivateProfileStringW', ({ f, s }) => [s, k, p, f]);
				c.mem.heapFree(p);
			}
			c.mem.heapFree(k);
			return ok ? S_OK : E_FAIL;
		},
	};
}

reg(472, 'SHCreatePropertyBagOnProfileSection', 5, async (c) => {
	if (!c.arg(0) || !c.arg(1)) return c.ret(E_INVALIDARG);
	c.ret(await bagOut(c, iniBag(c.str(c.arg(0), true), c.str(c.arg(1), true), c.arg(2)), c.arg(3), c.arg(4)));
});

// view state bags live under HKCU\...\Shell\Bags\<n>\<name>; n comes from the pidl bytes
const BAGS = 'Software\\Microsoft\\Windows\\Shell\\Bags';
async function pidlBagIndex(c: CoverageCall, pidl: number): Promise<string> {
	if (!pidl) return 'AllFolders';
	const size = pidlSize(c.mem, pidl);
	const b = c.mem.readBytes(pidl, Math.min(size, 0x10000));
	let h = 2166136261;
	for (const x of b) h = Math.imul(h ^ x, 16777619) >>> 0;
	return String(h % 100000);
}
const SHGVSPB_ALLFOLDERS = 0x0002_0000;
reg(515, 'SHGetViewStatePropertyBag', 5, async (c) => {
	const [pidl, pName, flags, riid, ppv] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	if (!pName) {
		if (ppv) c.mem.writeU32(ppv, 0);
		return c.ret(E_INVALIDARG);
	}
	const idx = flags & SHGVSPB_ALLFOLDERS ? 'AllFolders' : await pidlBagIndex(c, pidl);
	c.ret(await regBagOn(c, HKEY_CURRENT_USER, `${BAGS}\\${idx}\\${c.str(pName, true)}`, STGM_READWRITE | STGM_CREATE, riid, ppv));
});

// Windows 7 #616: drops a named bag for one folder, or for every folder when pidl is NULL
reg(616, 'SHResetViewStatePropertyBag', 3, async (c) => {
	const name = c.arg(1) ? c.str(c.arg(1), true) : '';
	const subs: string[] = [];
	if (c.arg(0)) subs.push(await pidlBagIndex(c, c.arg(0)));
	else {
		const { err, h } = await regOpen(c, HKEY_CURRENT_USER, BAGS, false, KEY_READ);
		if (!err) {
			const buf = c.scratch(512);
			for (let i = 0; i < 100000; i++) {
				if (await c.callHle('advapi32.dll', 'RegEnumKeyW', [h, i, buf, 256])) break;
				subs.push(c.str(buf, true));
			}
			c.mem.heapFree(buf);
			await regClose(c, h);
		}
	}
	for (const s of subs) {
		const p = tmpW(c, name ? `${BAGS}\\${s}\\${name}` : `${BAGS}\\${s}`);
		await c.callHle(SH, 'SHDeleteKeyW', [HKEY_CURRENT_USER, p]);
		c.mem.heapFree(p);
	}
	c.ret(S_OK);
});

// SHPropertyBag_ReadType: Read with vt preset, then insist on that type
async function bagRead(c: CoverageCall, ppb: number, name: number, vt: number): Promise<{ hr: number; v: number }> {
	const v = allocVariant(c, vt);
	let hr = ppb && name ? await callComMethod(c, ppb, 3, [name, v, 0]) : E_INVALIDARG;
	if (!failed(hr) && vtOf(c.mem, v) !== vt) {
		hr = await c.callHle('oleaut32.dll', 'VariantChangeType', [v, v, 0, vt]);
	}
	return { hr, v };
}
async function bagWrite(c: CoverageCall, ppb: number, name: number, fill: (v: number) => Promise<void> | void): Promise<number> {
	if (!ppb || !name) return E_INVALIDARG;
	const v = allocVariant(c);
	await fill(v);
	const hr = await callComMethod(c, ppb, 4, [name, v]);
	await freeVariant(c, v);
	return hr;
}

reg(493, 'SHPropertyBag_ReadType', 4, async (c) => {
	const { hr, v } = await bagRead(c, c.arg(0), c.arg(1), c.arg(3));
	if (c.arg(2)) c.mem.writeBytes(c.arg(2), c.mem.readBytes(v, 16));
	else await c.callHle('oleaut32.dll', 'VariantClear', [v]);
	c.mem.heapFree(v);
	c.ret(hr);
});

// readers of a scalar: vt, byte size of the result
const SCALAR_READS: ReadonlyArray<readonly [number, string, number, number]> = [
	[496, 'SHPropertyBag_ReadInt', VT_I4, 4],
	[529, 'SHPropertyBag_ReadLONG', VT_I4, 4],
	[507, 'SHPropertyBag_ReadDWORD', VT_UI4, 4],
	[527, 'SHPropertyBag_ReadSHORT', VT_I2, 2],
];
for (const [n, name, vt, size] of SCALAR_READS) {
	reg(n, name, 3, async (c) => {
		const out = c.arg(2);
		if (!out) return c.ret(E_INVALIDARG);
		const { hr, v } = await bagRead(c, c.arg(0), c.arg(1), vt);
		if (!failed(hr)) {
			if (size === 2) c.mem.writeU16(out, c.mem.readU16(v + 8));
			else c.mem.writeU32(out, c.mem.readU32(v + 8));
		}
		await freeVariant(c, v);
		c.ret(hr);
	});
}
const SCALAR_WRITES: ReadonlyArray<readonly [number, string, number]> = [
	[497, 'SHPropertyBag_WriteInt', VT_I4],
	[530, 'SHPropertyBag_WriteLONG', VT_I4],
	[508, 'SHPropertyBag_WriteDWORD', VT_UI4],
	[528, 'SHPropertyBag_WriteSHORT', VT_I2],
];
for (const [n, name, vt] of SCALAR_WRITES) {
	reg(n, name, 3, async (c) =>
		c.ret(
			await bagWrite(c, c.arg(0), c.arg(1), (v) => {
				c.mem.writeU16(v, vt);
				if (vt === VT_I2) c.mem.writeU16(v + 8, c.arg(2) & 0xffff);
				else c.mem.writeU32(v + 8, c.arg(2));
			})
		)
	);
}

reg(534, 'SHPropertyBag_ReadBOOL', 3, async (c) => {
	const out = c.arg(2);
	if (!out) return c.ret(E_INVALIDARG);
	const { hr, v } = await bagRead(c, c.arg(0), c.arg(1), VT_BOOL);
	if (!failed(hr)) c.mem.writeU32(out, c.mem.readU16(v + 8) ? 1 : 0);
	await freeVariant(c, v);
	c.ret(hr);
});
// the IE 5 form returns the value, with fDefault when it is missing
reg(498, 'SHPropertyBag_ReadBOOLOld', 3, async (c) => {
	const { hr, v } = await bagRead(c, c.arg(0), c.arg(1), VT_BOOL);
	const r = failed(hr) ? c.arg(2) : c.mem.readU16(v + 8) ? 1 : 0;
	await freeVariant(c, v);
	c.ret(r);
});
reg(499, 'SHPropertyBag_WriteBOOL', 3, async (c) =>
	c.ret(
		await bagWrite(c, c.arg(0), c.arg(1), (v) => {
			c.mem.writeU16(v, VT_BOOL);
			c.mem.writeU16(v + 8, c.arg(2) ? 0xffff : 0);
		})
	)
);

reg(520, 'SHPropertyBag_ReadBSTR', 3, async (c) => {
	const out = c.arg(2);
	if (!out) return c.ret(E_INVALIDARG);
	c.mem.writeU32(out, 0);
	const { hr, v } = await bagRead(c, c.arg(0), c.arg(1), VT_BSTR);
	if (!failed(hr)) {
		c.mem.writeU32(out, c.mem.readU32(v + 8));
		c.mem.writeU32(v + 8, 0);
		c.mem.writeU16(v, VT_EMPTY);
	}
	await freeVariant(c, v);
	c.ret(hr);
});

reg(494, 'SHPropertyBag_ReadStr', 4, async (c) => {
	const [buf, cch] = [c.arg(2), c.argI(3)];
	if (!buf || cch <= 0) return c.ret(E_INVALIDARG);
	const { hr, v } = await bagRead(c, c.arg(0), c.arg(1), VT_BSTR);
	if (!failed(hr)) c.putStr(buf, c.str(c.mem.readU32(v + 8), true, 0x10000), cch, true);
	else c.mem.writeU16(buf, 0);
	await freeVariant(c, v);
	c.ret(hr);
});

// Windows 7 #567: the string in a CoTaskMemAlloc buffer
reg(567, 'SHPropertyBag_ReadStrAlloc', 3, async (c) => {
	const out = c.arg(2);
	if (!out) return c.ret(E_INVALIDARG);
	c.mem.writeU32(out, 0);
	const { hr, v } = await bagRead(c, c.arg(0), c.arg(1), VT_BSTR);
	let r = hr;
	if (!failed(hr)) {
		const s = c.str(c.mem.readU32(v + 8), true, 0x10000);
		const p = await c.callHle('ole32.dll', 'CoTaskMemAlloc', [(s.length + 1) * 2]);
		if (p) {
			c.mem.writeWString(p, s, s.length + 1);
			c.mem.writeU32(out, p);
		} else r = E_OUTOFMEMORY;
	}
	await freeVariant(c, v);
	c.ret(r);
});

const writeBstrProp = (c: CoverageCall, text: string): Promise<number> =>
	bagWrite(c, c.arg(0), c.arg(1), async (v) => {
		c.mem.writeU16(v, VT_BSTR);
		c.mem.writeU32(v + 8, await allocBstr(c, text));
	});

reg(495, 'SHPropertyBag_WriteStr', 3, async (c) => c.ret(await writeBstrProp(c, c.str(c.arg(2), true, 0x10000))));
// Windows 7 #570: writes the caller's BSTR (as a string; the bag keeps its own copy)
reg(570, 'SHPropertyBag_WriteBSTR', 3, async (c) => c.ret(await writeBstrProp(c, c.str(c.arg(2), true, 0x10000))));

reg(505, 'SHPropertyBag_ReadGUID', 3, async (c) => {
	const out = c.arg(2);
	if (!out) return c.ret(E_INVALIDARG);
	const { hr, v } = await bagRead(c, c.arg(0), c.arg(1), VT_BSTR);
	let r = hr;
	if (!failed(hr)) r = writeGuid(c.mem, out, c.str(c.mem.readU32(v + 8), true, 64)) ? S_OK : E_FAIL;
	await freeVariant(c, v);
	c.ret(r);
});
reg(506, 'SHPropertyBag_WriteGUID', 3, async (c) => {
	if (!c.arg(2)) return c.ret(E_INVALIDARG);
	c.ret(await writeBstrProp(c, readGuid(c.mem, c.arg(2))));
});

reg(535, 'SHPropertyBag_Delete', 2, async (c) => c.ret(await bagWrite(c, c.arg(0), c.arg(1), () => undefined)));

// compound values are stored as "<name>.<field>" integers
async function readFields(c: CoverageCall, fields: string[], out: number, size: 2 | 4): Promise<number> {
	const base = c.str(c.arg(1), true);
	const vals: number[] = [];
	for (const f of fields) {
		const p = tmpW(c, `${base}.${f}`);
		const { hr, v } = await bagRead(c, c.arg(0), p, VT_I4);
		c.mem.heapFree(p);
		const x = c.mem.readU32(v + 8);
		await freeVariant(c, v);
		if (failed(hr)) return hr;
		vals.push(x);
	}
	vals.forEach((x, i) => (size === 2 ? c.mem.writeU16(out + i * 2, x & 0xffff) : c.mem.writeU32(out + i * 4, x)));
	return S_OK;
}
async function writeFields(c: CoverageCall, fields: string[], src: number, size: 2 | 4): Promise<number> {
	const base = c.str(c.arg(1), true);
	for (let i = 0; i < fields.length; i++) {
		const x = size === 2 ? (c.mem.readU16(src + i * 2) << 16) >> 16 : c.mem.readU32(src + i * 4);
		const p = tmpW(c, `${base}.${fields[i]}`);
		const hr = await bagWrite(c, c.arg(0), p, (v) => {
			c.mem.writeU16(v, VT_I4);
			c.mem.writeU32(v + 8, x >>> 0);
		});
		c.mem.heapFree(p);
		if (failed(hr)) return hr;
	}
	return S_OK;
}
const XY = ['x', 'y'];
const LTRB = ['left', 'top', 'right', 'bottom'];
reg(521, 'SHPropertyBag_ReadPOINTL', 3, async (c) => c.ret(c.arg(2) ? await readFields(c, XY, c.arg(2), 4) : E_INVALIDARG));
reg(522, 'SHPropertyBag_WritePOINTL', 3, async (c) => c.ret(c.arg(2) ? await writeFields(c, XY, c.arg(2), 4) : E_INVALIDARG));
reg(523, 'SHPropertyBag_ReadRECTL', 3, async (c) => c.ret(c.arg(2) ? await readFields(c, LTRB, c.arg(2), 4) : E_INVALIDARG));
reg(524, 'SHPropertyBag_WriteRECTL', 3, async (c) => c.ret(c.arg(2) ? await writeFields(c, LTRB, c.arg(2), 4) : E_INVALIDARG));
reg(525, 'SHPropertyBag_ReadPOINTS', 3, async (c) => c.ret(c.arg(2) ? await readFields(c, XY, c.arg(2), 2) : E_INVALIDARG));
reg(526, 'SHPropertyBag_WritePOINTS', 3, async (c) => c.ret(c.arg(2) ? await writeFields(c, XY, c.arg(2), 2) : E_INVALIDARG));

// an object property; ReadStream wants IStream back, ReadUnknown any interface
async function readUnknown(c: CoverageCall, iid: number, out: number): Promise<number> {
	if (!out) return E_INVALIDARG;
	c.mem.writeU32(out, 0);
	const { hr, v } = await bagRead(c, c.arg(0), c.arg(1), VT_UNKNOWN);
	let r = hr;
	if (!failed(hr)) {
		const unk = c.mem.readU32(v + 8);
		r = unk ? await callComMethod(c, unk, 0, [iid, out]) : E_FAIL;
	}
	await freeVariant(c, v);
	return r;
}
const writeUnknown = (c: CoverageCall, punk: number): Promise<number> =>
	bagWrite(c, c.arg(0), c.arg(1), async (v) => {
		c.mem.writeU16(v, VT_UNKNOWN);
		c.mem.writeU32(v + 8, punk);
		if (punk) await callComMethod(c, punk, 1, []);
	});
reg(531, 'SHPropertyBag_ReadStream', 3, async (c) => c.ret(await readUnknown(c, guidPtr(c, IID_IStream), c.arg(2))));
reg(532, 'SHPropertyBag_WriteStream', 3, async (c) => c.ret(await writeUnknown(c, c.arg(2))));
// Windows 7 #636/#637 have PSPropertyBag_ReadUnknown/WriteUnknown's arguments
reg(636, 'SHPropertyBag_ReadUnknown', 4, async (c) => c.ret(await readUnknown(c, c.arg(2), c.arg(3))));
reg(637, 'SHPropertyBag_WriteUnknown', 3, async (c) => c.ret(await writeUnknown(c, c.arg(2))));

// Windows 7 #613/#614: PROPERTYKEY values stored as "{fmtid} pid" strings
const formatPropertyKey = (mem: GuestMemory, pk: number): string => `${readGuid(mem, pk)} ${mem.readU32(pk + 16)}`;
reg(614, 'SHPropertyBag_ReadPropertyKey', 3, async (c) => {
	const out = c.arg(2);
	if (!out) return c.ret(E_INVALIDARG);
	const { hr, v } = await bagRead(c, c.arg(0), c.arg(1), VT_BSTR);
	let r = hr;
	if (!failed(hr)) {
		const m = /^\s*(\{[^}]+\})\s+(\d+)\s*$/.exec(c.str(c.mem.readU32(v + 8), true, 128));
		if (m && writeGuid(c.mem, out, m[1])) c.mem.writeU32(out + 16, Number(m[2]) >>> 0);
		else r = E_FAIL;
	}
	await freeVariant(c, v);
	c.ret(r);
});
reg(613, 'SHPropertyBag_WritePropertyKey', 3, async (c) => {
	if (!c.arg(2)) return c.ret(E_INVALIDARG);
	c.ret(await writeBstrProp(c, formatPropertyKey(c.mem, c.arg(2))));
});

reg(533, 'SHGetPerScreenResName', 3, async (c) => {
	if (c.arg(2) !== 0) return c.ret(0);
	const hdc = await c.callHle('user32.dll', 'GetDC', [0]);
	const x = await c.callHle('gdi32.dll', 'GetDeviceCaps', [hdc, 8]);
	const y = await c.callHle('gdi32.dll', 'GetDeviceCaps', [hdc, 10]);
	await c.callHle('user32.dll', 'ReleaseDC', [0, hdc]);
	const n = await c.callHle('user32.dll', 'GetSystemMetrics', [80]);
	const s = `${x | 0}x${y | 0}(${n | 0})`;
	if (!c.arg(0) || c.argI(1) <= 0) return c.ret(0);
	c.ret(c.putStr(c.arg(0), s, c.argI(1), true));
});

// ---------------------------------------------------------------------------
// registry (#205, #206, #266, #280, #343, #344, #491, #516..#519)

async function regSetStr(c: CoverageCall, hkey: number, sub: string, value: string | null, data: string, type = REG_SZ): Promise<number> {
	const pSub = sub ? tmpW(c, sub) : 0;
	const pVal = value !== null ? tmpW(c, value) : 0;
	const pData = tmpW(c, data);
	const err = pSub
		? await c.callHle(SH, 'SHSetValueW', [hkey, pSub, pVal, type, pData, (data.length + 1) * 2])
		: await c.callHle('advapi32.dll', 'RegSetValueExW', [hkey, pVal, 0, type, pData, (data.length + 1) * 2]);
	for (const p of [pSub, pVal, pData]) if (p) c.mem.heapFree(p);
	return err;
}

regAW(205, 206, 'SHGetValueGoodBoot', 6, async (c, wide) => {
	if ((await c.callHle('user32.dll', 'GetSystemMetrics', [67])) !== 0) return c.ret(ERROR_GEN_FAILURE); // SM_CLEANBOOT
	c.ret(await c.callHle(SH, wide ? 'SHGetValueW' : 'SHGetValueA', [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4), c.arg(5)]));
});

// POLICYDATA {DWORD policy; LPCWSTR appstr; LPCWSTR keystr}, cached per entry in polArr (-1 = unread)
reg(266, 'SHRestrictionLookup', 4, async (c) => {
	const [policy, initial, table, cache] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	for (let i = 0; table && i < 1024; i++) {
		const e = table + i * 12;
		const pol = c.mem.readU32(e);
		if (pol === 0) break;
		if (pol !== policy) continue;
		const cached = cache ? c.mem.readU32(cache + i * 4) : 0xffff_ffff;
		if (cached !== 0xffff_ffff) return c.ret(cached);
		const v = await c.callHle(SH, 'SHGetRestriction', [initial, c.mem.readU32(e + 4), c.mem.readU32(e + 8)]);
		if (cache) c.mem.writeU32(cache + i * 4, v);
		return c.ret(v);
	}
	c.ret(0);
});

// a REG_SZ that starts with a digit is parsed; anything else gives the default
reg(280, 'SHRegGetIntW', 3, async (c) => {
	const pType = c.scratch(4);
	const pcb = c.scratch(4);
	const buf = c.scratch(64);
	c.mem.writeU32(pcb, 64);
	await c.callHle(SH, 'SHQueryValueExW', [c.arg(0), c.arg(1), 0, pType, buf, pcb]);
	const s = c.str(buf, true, 32);
	for (const p of [pType, pcb, buf]) c.mem.heapFree(p);
	c.ret(/^[0-9]/.test(s) ? parseInt(s, 10) | 0 : c.arg(2));
});

regAW(343, 344, 'SHRegGetCLSIDKey', 5, async (c, wide) => {
	const [pGuid, pVal, hkcu, create, phk] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	let sub = `Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\CLSID\\${readGuid(c.mem, pGuid)}`;
	if (pVal) sub += `\\${c.str(pVal, wide)}`;
	const { err, h } = await regOpen(c, hkcu ? HKEY_CURRENT_USER : HKEY_LOCAL_MACHINE, sub, create !== 0);
	if (phk) c.mem.writeU32(phk, h);
	c.ret(err);
});

// SHKEY_Root_* in the low nibble, SHKEY_Key_* in the next, SHKEY_Subkey_* in bits 12..15
export function shellKeyPath(flags: number, sub: string): { root: number; path: string } | null {
	const root = (flags & 0xf) === 1 ? HKEY_CURRENT_USER : (flags & 0xf) === 2 ? HKEY_LOCAL_MACHINE : 0;
	const key = [
		'Software\\Microsoft\\Windows\\CurrentVersion\\Explorer',
		'Software\\Microsoft\\Windows\\Shell',
		'Software\\Microsoft\\Windows\\ShellNoRoam',
		'Software\\Classes',
	][(flags >> 4) & 0xf];
	const subkey = ['', 'LocalizedResourceName', 'Handlers', 'Associations', 'Volatile', 'MUICache', 'FileExts'][(flags >> 12) & 0xf];
	if (!root || key === undefined || subkey === undefined) return null;
	let path = key;
	if (subkey) path += `\\${subkey}`;
	if (sub) path += `\\${sub}`;
	return { root, path };
}

async function shellKey(c: CoverageCall, flags: number, sub: string, create: boolean): Promise<number> {
	const k = shellKeyPath(flags, sub);
	if (!k) {
		c.mem.setLastError(87);
		return 0;
	}
	const { err, h } = await regOpen(c, k.root, k.path, create);
	if (err) c.mem.setLastError(err);
	return h;
}

reg(491, 'SHGetShellKey', 3, async (c) => c.ret(await shellKey(c, c.arg(0), c.arg(1) ? c.str(c.arg(1), true) : '', c.arg(2) !== 0)));

reg(516, 'SKGetValueW', 6, async (c) => {
	const hk = await shellKey(c, c.arg(0), c.arg(1) ? c.str(c.arg(1), true) : '', false);
	if (!hk) return c.ret(hresultFromWin32(ERROR_FILE_NOT_FOUND));
	const err = await c.callHle(SH, 'SHQueryValueExW', [hk, c.arg(2), 0, c.arg(3), c.arg(4), c.arg(5)]);
	await regClose(c, hk);
	c.ret(hresultFromWin32(err));
});
reg(517, 'SKSetValueW', 6, async (c) => {
	const hk = await shellKey(c, c.arg(0), c.arg(1) ? c.str(c.arg(1), true) : '', true);
	if (!hk) return c.ret(hresultFromWin32(c.mem.getLastError() || ERROR_FILE_NOT_FOUND));
	const err = await c.callHle('advapi32.dll', 'RegSetValueExW', [hk, c.arg(2), 0, c.arg(3), c.arg(4), c.arg(5)]);
	await regClose(c, hk);
	c.ret(hresultFromWin32(err));
});
reg(518, 'SKDeleteValueW', 3, async (c) => {
	const hk = await shellKey(c, c.arg(0), c.arg(1) ? c.str(c.arg(1), true) : '', false);
	if (!hk) return c.ret(hresultFromWin32(ERROR_FILE_NOT_FOUND));
	const err = await c.callHle('advapi32.dll', 'RegDeleteValueW', [hk, c.arg(2)]);
	await regClose(c, hk);
	c.ret(hresultFromWin32(err));
});
// the value in a LocalAlloc block with room for a terminating NUL
reg(519, 'SKAllocValueW', 6, async (c) => {
	const [pType, ppData, pcb] = [c.arg(3), c.arg(4), c.arg(5)];
	if (ppData) c.mem.writeU32(ppData, 0);
	const hk = await shellKey(c, c.arg(0), c.arg(1) ? c.str(c.arg(1), true) : '', false);
	if (!hk) return c.ret(hresultFromWin32(ERROR_FILE_NOT_FOUND));
	const cb = c.scratch(4);
	let err = await c.callHle(SH, 'SHQueryValueExW', [hk, c.arg(2), 0, 0, 0, cb]);
	if (!err) {
		const size = c.mem.readU32(cb) + 2;
		const p = c.mem.heapAlloc(size, true);
		c.mem.writeU32(cb, size);
		err = await c.callHle(SH, 'SHQueryValueExW', [hk, c.arg(2), 0, pType, p, cb]);
		if (err) c.mem.heapFree(p);
		else {
			if (ppData) c.mem.writeU32(ppData, p);
			if (pcb) c.mem.writeU32(pcb, c.mem.readU32(cb));
		}
	}
	c.mem.heapFree(cb);
	await regClose(c, hk);
	c.ret(hresultFromWin32(err));
});

// ---------------------------------------------------------------------------
// INI strings (#294, #295, #473, #474)

reg(294, 'SHGetIniStringW', 5, async (c) => {
	const [app, key, out, len, file] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	if (!out || !len) return c.ret(0);
	const def = tmpW(c, '');
	await c.callHle('kernel32.dll', 'GetPrivateProfileStringW', [app, key, def, out, len, file]);
	c.mem.heapFree(def);
	c.ret(c.str(out, true, len).length);
});
reg(295, 'SHSetIniStringW', 4, async (c) =>
	c.ret(await c.callHle('kernel32.dll', 'WritePrivateProfileStringW', [c.arg(0), c.arg(1), c.arg(2), c.arg(3)]))
);
// a key that starts with '@' may hold Unicode: drop the marker and use the plain string calls
reg(473, 'SHGetIniStringUTF7W', 5, async (c) => {
	const [app, key, out, len, file] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	const k = key && c.mem.readU16(key) === 0x40 ? key + 2 : key;
	const def = tmpW(c, '');
	const r = await c.callHle('kernel32.dll', 'GetPrivateProfileStringW', [app, k, def, out, len, file]);
	c.mem.heapFree(def);
	c.ret(r);
});
reg(474, 'SHSetIniStringUTF7W', 4, async (c) => {
	const key = c.arg(1);
	const k = key && c.mem.readU16(key) === 0x40 ? key + 2 : key;
	c.ret(await c.callHle('kernel32.dll', 'WritePrivateProfileStringW', [c.arg(0), k, c.arg(2), c.arg(3)]));
});

// ---------------------------------------------------------------------------
// MIME, about box, web folder, URLs (#13, #160, #161, #296, #331, #440, #441, #462)

reg(331, 'MIME_GetExtensionW', 3, async (c) => {
	const [pType, pExt, len] = [c.arg(0), c.arg(1), c.argI(2)];
	if (!pType || !pExt || len <= 2) return c.ret(0);
	const ext = await regGetStr(c, HKEY_CLASSES_ROOT, `MIME\\Database\\Content Type\\${c.str(pType, true)}`, 'Extension');
	if (!ext) return c.ret(0);
	c.putStr(pExt, ext.startsWith('.') ? ext : `.${ext}`, len, true);
	c.ret(1);
});

// Version~Owner~Organization~0~ProductId~UpdateUrl~HelpString
async function aboutInfo(c: CoverageCall): Promise<string> {
	const ie = 'Software\\Microsoft\\Internet Explorer';
	const nt = 'Software\\Microsoft\\Windows NT\\CurrentVersion';
	const win = 'Software\\Microsoft\\Windows\\CurrentVersion';
	const get = async (sub: string, v: string): Promise<string> => (await regGetStr(c, HKEY_LOCAL_MACHINE, sub, v)) ?? '';
	const owner = (await get(win, 'RegisteredOwner')) || (await get(nt, 'RegisteredOwner'));
	const org = (await get(win, 'RegisteredOrganization')) || (await get(nt, 'RegisteredOrganization'));
	return [
		await get(ie, 'Version'),
		owner,
		org,
		'0',
		(await get(`${ie}\\Registration`, 'ProductId')) || (await get(nt, 'ProductId')),
		await get(`${win}\\Internet Settings`, 'IEAKUpdateUrl'),
		await get(ie, 'IEAKHelpString'),
	].join('~');
}
regAW(160, 161, 'SHAboutInfo', 2, async (c, wide) => {
	if (!c.arg(0) || !c.arg(1)) return c.ret(0);
	c.putStr(c.arg(0), await aboutInfo(c), c.arg(1), wide);
	c.ret(1);
});

regAW(440, 441, 'SHGetWebFolderFilePath', 3, async (c, wide) => {
	const [pFile, pOut, cch] = [c.arg(0), c.arg(1), c.argI(2)];
	if (!pFile || !pOut || cch <= 0) return c.ret(E_INVALIDARG);
	const root = c.host.env.get('SYSTEMROOT') ?? 'C:\\Windows';
	const path = `${root}\\Web\\${c.str(pFile, wide)}`;
	if (path.length >= cch || (await attribsOf(c, path)) === INVALID_FILE_ATTRIBUTES) return c.ret(E_FAIL);
	c.putStr(pOut, path, cch, wide);
	c.ret(S_OK);
});

// UTF-7 (RFC 2152) for the [InternetShortcut.W] section
export function utf7Encode(s: string): string {
	const direct = /[A-Za-z0-9'(),-./:? \t\r\n!"#$%&*;<=>@[\]^_`{|}]/;
	const b64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
	let out = '';
	let i = 0;
	while (i < s.length) {
		if (s[i] === '+') {
			out += '+-';
			i++;
		} else if (direct.test(s[i])) out += s[i++];
		else {
			const bytes: number[] = [];
			while (i < s.length && !direct.test(s[i]) && s[i] !== '+') {
				const u = s.charCodeAt(i++);
				bytes.push(u >> 8, u & 0xff);
			}
			let bits = 0;
			let n = 0;
			out += '+';
			for (const b of bytes) {
				bits = (bits << 8) | b;
				n += 8;
				while (n >= 6) {
					n -= 6;
					out += b64[(bits >> n) & 63];
				}
			}
			if (n > 0) out += b64[(bits << (6 - n)) & 63];
			if (i < s.length && /[A-Za-z0-9+/-]/.test(s[i])) out += '-';
		}
	}
	return out;
}

export function urlFileContents(url: string): string {
	const sec = (suffix: string, u: string): string => `[InternetShortcut${suffix}]\r\nURL=${u}\r\n`;
	const ansi = toCp1252(url).bytes;
	if (/^[\x00-\x7f]*$/.test(url)) return sec('', ansi);
	return sec('', ansi) + sec('.A', ansi) + sec('.W', utf7Encode(url));
}
reg(296, 'CreateURLFileContentsW', 2, (c) => {
	const pp = c.arg(1);
	if (pp) c.mem.writeU32(pp, 0);
	if (!c.arg(0)) return c.ret(0);
	const text = urlFileContents(c.str(c.arg(0), true, 0x8000));
	if (pp) {
		const p = c.mem.heapAlloc(text.length + 1, true);
		c.mem.writeCString(p, text, text.length + 1);
		c.mem.writeU32(pp, p);
	}
	c.ret(text.length);
});

// common typing mistakes in a scheme name are corrected; anything else is copied
export function urlFixup(url: string): string {
	const m = /^([A-Za-z]+)(:\/*)(.*)$/s.exec(url);
	if (!m) return url;
	const fix: Record<string, string> = { htp: 'http', htttp: 'http', ttp: 'http', hhttp: 'http', htps: 'https', htttps: 'https', ttps: 'https', fpt: 'ftp' };
	const scheme = fix[m[1].toLowerCase()];
	return scheme ? `${scheme}://${m[3]}` : url;
}
reg(462, 'UrlFixupW', 3, (c) => {
	const [pUrl, pOut, cch] = [c.arg(0), c.arg(1), c.argI(2)];
	if (!pUrl || !pOut || cch <= 0) return c.ret(E_INVALIDARG);
	const out = urlFixup(c.str(pUrl, true, 0x8000));
	c.putStr(pOut, out, cch, true);
	c.ret(out.length < cch ? S_OK : S_FALSE);
});

// registers the default Accept: types with the bind context's format enumerator
reg(13, 'RegisterDefaultAcceptHeaders', 2, async (c) => {
	const pbc = c.arg(0);
	if (!pbc) return c.ret(E_INVALIDARG);
	const types = ['*/*'];
	const accepted = 'Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings\\Accepted Documents';
	const { err, h } = await regOpen(c, HKEY_LOCAL_MACHINE, accepted, false, KEY_READ);
	if (!err) {
		const name = c.scratch(512);
		const data = c.scratch(512);
		const cn = c.scratch(4);
		const cd = c.scratch(4);
		for (let i = 0; i < 64; i++) {
			c.mem.writeU32(cn, 256);
			c.mem.writeU32(cd, 512);
			if (await c.callHle('advapi32.dll', 'RegEnumValueW', [h, i, name, cn, 0, 0, data, cd])) break;
			const t = c.str(data, true, 256);
			if (t) types.unshift(t);
		}
		for (const p of [name, data, cn, cd]) c.mem.heapFree(p);
		await regClose(c, h);
	}
	// FORMATETC {cfFormat, ptd, dwAspect, lindex, tymed}
	const fmts = c.mem.heapAlloc(types.length * 20, true);
	for (let i = 0; i < types.length; i++) {
		const p = tmpW(c, types[i]);
		const cf = await c.callHle('user32.dll', 'RegisterClipboardFormatW', [p]);
		c.mem.heapFree(p);
		c.mem.writeU32(fmts + i * 20, cf & 0xffff);
		c.mem.writeU32(fmts + i * 20 + 8, 1);
		c.mem.writeU32(fmts + i * 20 + 12, 0xffff_ffff);
		c.mem.writeU32(fmts + i * 20 + 16, 0xffff_ffff);
	}
	const out = c.scratch(4);
	let hr = await c.callHle('urlmon.dll', 'CreateFormatEnumerator', [types.length, fmts, out]);
	const en = c.mem.readU32(out);
	if (!failed(hr) && en) {
		hr = await c.callHle('urlmon.dll', 'RegisterFormatEnumerator', [pbc, en, 0]);
		await release(c, en);
	}
	c.mem.heapFree(out);
	c.mem.heapFree(fmts);
	c.ret(hr);
});

// ---------------------------------------------------------------------------
// streams and string conversions (#512, #513, #568, #572, #596, #597, #600, #617)

async function streamRW(c: CoverageCall, stm: number, write: boolean, p: number, n: number): Promise<number> {
	const cb = c.scratch(4);
	c.mem.writeU32(cb, 0);
	let hr = await callComMethod(c, stm, write ? 4 : 3, [p, n, cb]);
	if (!failed(hr) && c.mem.readU32(cb) !== n) hr = E_FAIL;
	c.mem.heapFree(cb);
	return hr;
}

reg(513, 'IStream_WritePidl', 2, async (c) => {
	const [stm, pidl] = [c.arg(0), c.arg(1)];
	if (!stm) return c.ret(E_INVALIDARG);
	const size = pidl ? pidlSize(c.mem, pidl) : 0;
	const hdr = c.scratch(4);
	c.mem.writeU32(hdr, size);
	let hr = await streamRW(c, stm, true, hdr, 4);
	c.mem.heapFree(hdr);
	if (!failed(hr) && size) hr = await streamRW(c, stm, true, pidl, size);
	c.ret(hr);
});

// the pidl is checked to end exactly at the stored size before it is handed out
reg(512, 'IStream_ReadPidl', 2, async (c) => {
	const [stm, out] = [c.arg(0), c.arg(1)];
	if (!stm || !out) return c.ret(E_INVALIDARG);
	c.mem.writeU32(out, 0);
	const hdr = c.scratch(4);
	let hr = await streamRW(c, stm, false, hdr, 4);
	const size = c.mem.readU32(hdr);
	c.mem.heapFree(hdr);
	if (failed(hr)) return c.ret(hr);
	if (size < 2 || size > 0x10_0000) return c.ret(E_FAIL);
	const p = await c.callHle('ole32.dll', 'CoTaskMemAlloc', [size]);
	if (!p) return c.ret(E_OUTOFMEMORY);
	hr = await streamRW(c, stm, false, p, size);
	let off = 0;
	while (!failed(hr) && off + 2 <= size) {
		const cb = c.mem.readU16(p + off);
		if (cb === 0) break;
		off += cb;
	}
	if (failed(hr) || off + 2 !== size) {
		await c.callHle('ole32.dll', 'CoTaskMemFree', [p]);
		return c.ret(failed(hr) ? hr : E_FAIL);
	}
	c.mem.writeU32(out, p);
	c.ret(S_OK);
});

// Windows 7 #568: IStream::CopyTo for cb bytes, failing when fewer arrive
reg(568, 'IStream_Copy', 3, async (c) => {
	const [src, dst, cb] = [c.arg(0), c.arg(1), c.arg(2)];
	if (!src || !dst) return c.ret(E_INVALIDARG);
	const read = c.scratch(16);
	// CopyTo(pstm, ULARGE_INTEGER cb, pcbRead, pcbWritten) is slot 7
	let hr = await callComMethod(c, src, 7, [dst, cb, 0, read, read + 8]);
	if (!failed(hr) && c.mem.readU32(read) !== cb) hr = E_FAIL;
	c.mem.heapFree(read);
	c.ret(hr);
});

// Windows 7 #596/#597: a string as a USHORT character count then UTF-16 without NUL
reg(597, 'IStream_WriteStr', 2, async (c) => {
	const [stm, p] = [c.arg(0), c.arg(1)];
	if (!stm) return c.ret(E_INVALIDARG);
	const n = p ? c.str(p, true, 0xffff).length : 0;
	const hdr = c.scratch(2);
	c.mem.writeU16(hdr, n);
	let hr = await streamRW(c, stm, true, hdr, 2);
	c.mem.heapFree(hdr);
	if (!failed(hr) && n) hr = await streamRW(c, stm, true, p, n * 2);
	c.ret(hr);
});
reg(596, 'IStream_ReadStr', 2, async (c) => {
	const [stm, out] = [c.arg(0), c.arg(1)];
	if (!stm || !out) return c.ret(E_INVALIDARG);
	c.mem.writeU32(out, 0);
	const hdr = c.scratch(2);
	let hr = await streamRW(c, stm, false, hdr, 2);
	const n = c.mem.readU16(hdr);
	c.mem.heapFree(hdr);
	if (failed(hr)) return c.ret(hr);
	const p = await c.callHle('ole32.dll', 'CoTaskMemAlloc', [(n + 1) * 2]);
	if (!p) return c.ret(E_OUTOFMEMORY);
	if (n) hr = await streamRW(c, stm, false, p, n * 2);
	if (failed(hr)) {
		await c.callHle('ole32.dll', 'CoTaskMemFree', [p]);
		return c.ret(hr);
	}
	c.mem.writeU16(p + n * 2, 0);
	c.mem.writeU32(out, p);
	c.ret(S_OK);
});

async function taskStr(c: CoverageCall, out: number, s: string, wide: boolean): Promise<number> {
	const p = await c.callHle('ole32.dll', 'CoTaskMemAlloc', [(s.length + 1) * (wide ? 2 : 1)]);
	if (!p) return E_OUTOFMEMORY;
	if (wide) c.mem.writeWString(p, s, s.length + 1);
	else c.mem.writeCString(p, s, s.length + 1);
	c.mem.writeU32(out, p);
	return S_OK;
}

// Windows 7 #572: ExpandEnvironmentStrings into a CoTaskMemAlloc buffer
reg(572, 'SHExpandEnvironmentStringsAlloc', 2, async (c) => {
	const out = c.arg(1);
	if (!out) return c.ret(E_INVALIDARG);
	c.mem.writeU32(out, 0);
	c.ret(await taskStr(c, out, expandEnvironment(c.host.env, c.str(c.arg(0), true, 0x8000)), true));
});
// Windows 7 #600: (code page, ANSI string, out) to a CoTaskMemAlloc wide copy
reg(600, 'SHAnsiToUnicodeAlloc', 3, async (c) => {
	const [cp, src, out] = [c.arg(0), c.arg(1), c.arg(2)];
	if (!out) return c.ret(E_INVALIDARG);
	c.mem.writeU32(out, 0);
	const len = (await c.callHle('kernel32.dll', 'MultiByteToWideChar', [cp, 0, src, -1, 0, 0])) | 0;
	if (len <= 0) return c.ret(hresultFromWin32(c.mem.getLastError() || 87));
	const p = await c.callHle('ole32.dll', 'CoTaskMemAlloc', [len * 2]);
	if (!p) return c.ret(E_OUTOFMEMORY);
	await c.callHle('kernel32.dll', 'MultiByteToWideChar', [cp, 0, src, -1, p, len]);
	c.mem.writeU32(out, p);
	c.ret(S_OK);
});
// Windows 7 #617: wide string to a CoTaskMemAlloc ANSI copy
reg(617, 'SHUnicodeToAnsiAlloc', 2, async (c) => {
	const out = c.arg(1);
	if (!out) return c.ret(E_INVALIDARG);
	c.mem.writeU32(out, 0);
	c.ret(await taskStr(c, out, toCp1252(c.str(c.arg(0), true, 0x8000)).bytes, false));
});

// ---------------------------------------------------------------------------
// dates and file descriptions (#348, #349, #353, #354)

const FDTF_SHORTTIME = 0x1;
const FDTF_SHORTDATE = 0x2;
const FDTF_LONGDATE = 0x4;
const FDTF_LONGTIME = 0x8;
const FDTF_RELATIVE = 0x10;

async function formatDateTime(c: CoverageCall, pft: number, flags: number): Promise<string> {
	const ft = c.scratch(8);
	const st = c.scratch(16);
	await c.callHle('kernel32.dll', 'FileTimeToLocalFileTime', [pft, ft]);
	await c.callHle('kernel32.dll', 'FileTimeToSystemTime', [ft, st]);
	const buf = c.scratch(256 * 2);
	let date = '';
	let time = '';
	if (flags & (FDTF_LONGDATE | FDTF_SHORTDATE)) {
		if (flags & FDTF_RELATIVE) {
			const now = new Date();
			const y = c.mem.readU16(st);
			const m = c.mem.readU16(st + 2);
			const d = c.mem.readU16(st + 6);
			const day = Date.UTC(y, m - 1, d);
			const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
			if (day === today) date = 'Today';
			else if (day === today - 86400000) date = 'Yesterday';
		}
		if (!date) {
			await c.callHle('kernel32.dll', 'GetDateFormatW', [0x400, flags & FDTF_LONGDATE ? 2 : 1, st, 0, buf, 256]);
			date = c.str(buf, true, 256);
		}
	}
	if (flags & (FDTF_LONGTIME | FDTF_SHORTTIME)) {
		await c.callHle('kernel32.dll', 'GetTimeFormatW', [0x400, flags & FDTF_LONGTIME ? 0 : 2, st, 0, buf, 256]);
		time = c.str(buf, true, 256);
	}
	for (const p of [ft, st, buf]) c.mem.heapFree(p);
	if (date && time) return `${date}${flags & FDTF_LONGDATE ? ', ' : ' '}${time}`;
	return date || time;
}

// returns characters written including the NUL, 0 when the buffer is too small
regAW(353, 354, 'SHFormatDateTime', 4, async (c, wide) => {
	const [pft, pflags, buf, cch] = [c.arg(0), c.arg(1), c.arg(2), c.argI(3)];
	if (!pft) return c.ret(0);
	let flags = pflags ? c.mem.readU32(pflags) : FDTF_SHORTDATE | FDTF_SHORTTIME;
	if (!(flags & 0xf)) flags |= FDTF_SHORTDATE | FDTF_SHORTTIME;
	const s = await formatDateTime(c, pft, flags);
	if (!buf || cch <= 0) return c.ret(0);
	if (s.length >= cch) {
		c.putStr(buf, s, cch, wide);
		c.mem.setLastError(ERROR_INSUFFICIENT_BUFFER);
		return c.ret(0);
	}
	c.putStr(buf, s, cch, wide);
	c.ret(s.length + 1);
});

async function versionString(c: CoverageCall, block: number, key: string): Promise<string | null> {
	const pKey = tmpW(c, key);
	const pp = c.scratch(4);
	const pl = c.scratch(4);
	const ok = await c.callHle('version.dll', 'VerQueryValueW', [block, pKey, pp, pl]);
	const s = ok && c.mem.readU32(pl) ? c.str(c.mem.readU32(pp), true, 1024) : null;
	for (const p of [pKey, pp, pl]) c.mem.heapFree(p);
	return s;
}

// the version resource's FileDescription, else the file name without its extension
export async function fileDescription(c: CoverageCall, path: string, versionKey: string | null, cutList: string[]): Promise<string | null> {
	const attr = await attribsOf(c, path);
	if (attr === INVALID_FILE_ATTRIBUTES) return null;
	let desc: string | null = null;
	if (!(attr & FILE_ATTRIBUTE_DIRECTORY) && !isUncServerOrShare(path)) {
		const p = tmpW(c, path);
		const h = c.scratch(4);
		const size = await c.callHle('version.dll', 'GetFileVersionInfoSizeW', [p, h]);
		if (size) {
			const block = c.mem.heapAlloc(size, true);
			if (await c.callHle('version.dll', 'GetFileVersionInfoW', [p, 0, size, block])) {
				if (versionKey) desc = await versionString(c, block, versionKey);
				if (!desc) {
					const pKey = tmpW(c, '\\VarFileInfo\\Translation');
					const pp = c.scratch(4);
					const pl = c.scratch(4);
					if ((await c.callHle('version.dll', 'VerQueryValueW', [block, pKey, pp, pl])) && c.mem.readU32(pl) >= 4) {
						const x = c.mem.readU32(pp);
						const hex = (v: number): string => v.toString(16).toUpperCase().padStart(4, '0');
						desc = await versionString(c, block, `\\StringFileInfo\\${hex(c.mem.readU16(x))}${hex(c.mem.readU16(x + 2))}\\FileDescription`);
					}
					for (const q of [pKey, pp, pl]) c.mem.heapFree(q);
				}
				for (const t of ['040904B0', '040904E4', '04090000']) if (!desc) desc = await versionString(c, block, `\\StringFileInfo\\${t}\\FileDescription`);
			}
			c.mem.heapFree(block);
		}
		c.mem.heapFree(p);
		c.mem.heapFree(h);
	}
	if (!desc) {
		const name = path.slice(path.lastIndexOf('\\') + 1);
		const dot = name.lastIndexOf('.');
		desc = dot > 0 ? name.slice(0, dot) : name;
	}
	for (const cut of cutList) {
		if (cut && desc.toLowerCase().endsWith(cut.toLowerCase())) {
			desc = desc.slice(0, desc.length - cut.length).replace(/ +$/, '');
			break;
		}
	}
	return desc;
}

function multiSz(c: CoverageCall, p: number, wide: boolean): string[] {
	const out: string[] = [];
	if (!p) return out;
	for (let i = 0; i < 64; i++) {
		const s = c.str(p, wide, 260);
		if (!s) break;
		out.push(s);
		p += (s.length + 1) * (wide ? 2 : 1);
	}
	return out;
}

regAW(349, 348, 'SHGetFileDescription', 5, async (c, wide) => {
	const [pPath, pKey, pCut, pDesc, pcch] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	if (!pPath || !pcch) return c.ret(0);
	let cut = multiSz(c, pCut, wide);
	const reg = await regGet(c, HKEY_LOCAL_MACHINE, 'Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileAssociation', 'CutList');
	if (reg) cut = utf16(reg.data).length ? new TextDecoder('utf-16le').decode(reg.data).split('\0').filter(Boolean) : cut;
	const d = await fileDescription(c, c.str(pPath, wide), pKey ? c.str(pKey, wide) : null, cut);
	if (d === null) return c.ret(0);
	if (!pDesc) c.mem.writeU32(pcch, d.length + 1);
	else {
		const n = Math.min(c.mem.readU32(pcch), d.length + 1);
		c.mem.writeU32(pcch, n);
		c.putStr(pDesc, d, n, wide);
	}
	c.ret(1);
});

// ---------------------------------------------------------------------------
// MUI resource libraries and help (#377, #378, #396, #398, #405, #406, #414..#418, #431)

async function mlLoadLibrary(c: CoverageCall, name: string, hModule: number): Promise<number> {
	if (hModule) {
		const buf = c.scratch(MAX_PATH * 2);
		const n = await c.callHle('kernel32.dll', 'GetModuleFileNameW', [hModule, buf, MAX_PATH]);
		const mod = n ? c.str(buf, true, MAX_PATH) : '';
		c.mem.heapFree(buf);
		const slash = mod.lastIndexOf('\\');
		if (slash >= 0) {
			const p = tmpW(c, mod.slice(0, slash + 1) + name);
			const h = await c.callHle('kernel32.dll', 'LoadLibraryW', [p]);
			c.mem.heapFree(p);
			if (h) return h;
		}
	}
	const p = tmpW(c, name);
	const h = await c.callHle('kernel32.dll', 'LoadLibraryW', [p]);
	c.mem.heapFree(p);
	return h;
}
regAW(377, 378, 'MLLoadLibrary', 3, async (c, wide) => c.ret(c.arg(0) ? await mlLoadLibrary(c, c.str(c.arg(0), wide), c.arg(1)) : 0));
reg(418, 'MLFreeLibrary', 1, async (c) => c.ret(await c.callHle('kernel32.dll', 'FreeLibrary', [c.arg(0)])));
// there is no per-language instance cache to drop: every satellite load goes through MLLoadLibrary
reg(431, 'MLClearMLHInstance', 1, (c) => c.ret(S_OK));

// res://<module path>/<resource>
regAW(405, 406, 'MLBuildResURL', 6, async (c, wide) => {
	const [pLib, hMod, , pRes, pDest, cch] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4), c.argI(5)];
	if (!pLib || !pRes || !pDest || cch <= 6) return c.ret(E_INVALIDARG);
	const h = await mlLoadLibrary(c, c.str(pLib, wide), hMod);
	if (!h) return c.ret(E_INVALIDARG);
	const buf = c.scratch(MAX_PATH * 2);
	const n = await c.callHle('kernel32.dll', 'GetModuleFileNameW', [h, buf, MAX_PATH]);
	const path = c.str(buf, true, MAX_PATH);
	c.mem.heapFree(buf);
	await c.callHle('kernel32.dll', 'FreeLibrary', [h]);
	const url = `res://${path}/${c.str(pRes, wide)}`;
	if (!n || url.length >= cch) return c.ret(E_INVALIDARG);
	c.putStr(pDest, url, cch, wide);
	c.ret(S_OK);
});

// HtmlHelp and WinHelp, which here never need the install-on-demand step
regAW(396, 398, 'MLHtmlHelp', 5, async (c, wide) =>
	c.ret(await c.callHle('hhctrl.ocx', wide ? 'HtmlHelpW' : 'HtmlHelpA', [c.arg(0), c.arg(1), c.arg(2), c.arg(3)]))
);
regAW(415, 414, 'SHHtmlHelpOnDemand', 6, async (c, wide) =>
	c.ret(await c.callHle('hhctrl.ocx', wide ? 'HtmlHelpW' : 'HtmlHelpA', [c.arg(0), c.arg(1), c.arg(2), c.arg(3)]))
);
regAW(417, 416, 'SHWinHelpOnDemand', 5, async (c, wide) =>
	c.ret(await c.callHle('user32.dll', wide ? 'WinHelpW' : 'WinHelpA', [c.arg(0), c.arg(1), c.arg(2), c.arg(3)]))
);

// ---------------------------------------------------------------------------
// misc kernel-side helpers (#263, #265, #422, #423, #436, #438, #439, #461, #463..#466, #475, #485, #486)

// TPS_EXECUTEIO -> WT_EXECUTEINIOTHREAD, TPS_LONGEXECTIME -> WT_EXECUTELONGFUNCTION
reg(263, 'SHSetTimerQueueTimer', 7, async (c) => {
	const flags = c.arg(6);
	const wt = (flags & 0x1 ? 0x1 : 0) | (flags & 0x8 ? 0x10 : 0);
	const out = c.scratch(4);
	c.mem.writeU32(out, 0);
	const ok = await c.callHle('kernel32.dll', 'CreateTimerQueueTimer', [out, c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4), wt]);
	const h = ok ? c.mem.readU32(out) : 0;
	c.mem.heapFree(out);
	c.ret(h);
});
reg(265, 'SHCancelTimerQueueTimer', 2, async (c) =>
	c.ret(await c.callHle('kernel32.dll', 'DeleteTimerQueueTimer', [c.arg(0), c.arg(1), 0]))
);

// a named semaphore "shell.<name>" used as a cross-process counter
regAW(422, 423, 'SHGlobalCounterCreateNamed', 2, async (c, wide) => {
	const name = `shell.${c.arg(0) ? c.str(c.arg(0), wide, MAX_PATH - 6) : ''}`;
	const p = tmpW(c, name);
	let h = await c.callHle('kernel32.dll', 'CreateSemaphoreW', [0, c.arg(1), 0x7fff_ffff, p]);
	if (!h) h = await c.callHle('kernel32.dll', 'OpenSemaphoreW', [0x0010_0002, 0, p]);
	c.mem.heapFree(p);
	c.ret(h);
});

const CO_E_CLASSSTRING = 0x8004_01f3;
reg(436, 'CLSIDFromStringWrap', 2, (c) => {
	if (!c.arg(1)) return c.ret(E_INVALIDARG);
	const s = c.arg(0) ? c.str(c.arg(0), true, 64) : '';
	if (!/^\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}$/i.test(s)) return c.ret(CO_E_CLASSSTRING);
	writeGuid(c.mem, c.arg(1), s);
	c.ret(S_OK);
});

// a registry string, resolved through SHLoadIndirectString when it is "@file,-id";
// the W form has its own handler
reg(438, 'SHLoadRegUIStringA', 4, async (c) => {
	const wide = false;
	const [hk, pVal, buf, cch] = [c.arg(0), c.arg(1), c.arg(2), c.argI(3)];
	if (!buf || cch <= 0) return c.ret(E_INVALIDARG);
	c.mem.writeU16(buf, 0);
	const s = await regGetStr(c, hk, '', pVal ? c.str(pVal, wide) : '');
	if (s === null) return c.ret(E_FAIL);
	if (!s.startsWith('@')) {
		c.putStr(buf, s, cch, wide);
		return c.ret(S_OK);
	}
	const src = tmpW(c, s);
	const out = c.scratch(cch * 2 + 2);
	const hr = await c.callHle(SH, 'SHLoadIndirectString', [src, out, cch, 0]);
	if (!failed(hr)) c.putStr(buf, c.str(out, true, cch), cch, wide);
	c.mem.heapFree(src);
	c.mem.heapFree(out);
	c.ret(hr);
});

// per-process compatibility bits from the executable name
const APPCOMPAT: Record<string, number> = {
	'WPWIN7.EXE': 0x5, 'PRWIN70.EXE': 0x5, 'PS80.EXE': 0x15, 'QFINDER.EXE': 0x14, 'PFIM80.EXE': 0x15, 'UA80.EXE': 0x15,
	'PDXWIN32.EXE': 0x15, 'SITEBUILDER.EXE': 0x15, 'HOTDOG4.EXE': 0x2, 'RNAAPP.EXE': 0x1, 'WPWIN8.EXE': 0x14,
	'PRWIN8.EXE': 0x14, 'PP70.EXE': 0x40, 'PP80.EXE': 0x40, 'ABCMM.EXE': 0x40, 'FILLER51.EXE': 0x10,
};
reg(461, 'SHGetAppCompatFlags', 1, async (c) => {
	const buf = c.scratch(MAX_PATH * 2);
	await c.callHle('kernel32.dll', 'GetModuleFileNameW', [0, buf, MAX_PATH]);
	const exe = c.str(buf, true, MAX_PATH).split('\\').pop()?.toUpperCase() ?? '';
	c.mem.heapFree(buf);
	c.ret((APPCOMPAT[exe] ?? 0) & c.arg(0));
});

// ExpandEnvironmentStrings semantics: the size with NUL, nothing written when it does not fit
regAW(463, 464, 'SHExpandEnvironmentStringsForUser', 4, (c, wide) => {
	const [src, dst, size] = [c.arg(1), c.arg(2), c.arg(3)];
	if (!src) return c.ret(0);
	const s = expandEnvironment(c.host.env, c.str(src, wide, 0x8000));
	if (dst && size > s.length) c.putStr(dst, s, size, wide);
	c.ret(s.length + 1);
});
regAW(465, 466, 'PathUnExpandEnvStringsForUser', 4, async (c, wide) =>
	c.ret(await c.callHle(SH, wide ? 'PathUnExpandEnvStringsW' : 'PathUnExpandEnvStringsA', [c.arg(1), c.arg(2), c.arg(3)]))
);

export function mapWin32ErrorToStg(hr: number): number {
	switch (hr >>> 0) {
		case 0x8007_0002:
		case 0x8007_0003:
			return 0x8003_0002; // STG_E_FILENOTFOUND
		case 0x8007_0050:
		case 0x8007_00b7:
			return 0x8003_0050; // STG_E_FILEALREADYEXISTS
		case 0x8007_0005:
			return 0x8003_0005; // STG_E_ACCESSDENIED
	}
	return hr >>> 0;
}
reg(485, 'MapWin32ErrorToSTG', 1, (c) => c.ret(mapWin32ErrorToStg(c.arg(0))));

export function modeToCreateFileFlags(mode: number, create: boolean): { hr: number; access: number; share: number; disp: number } {
	const access = [0x8000_0000, 0x4000_0000, 0xc000_0000][mode & 3];
	if (access === undefined) return { hr: 0x8007_0057, access: 0, share: 0, disp: 0 };
	const share = { 0x30: 0x6, 0x20: 0x1, 0x10: 0 }[mode & 0x70] ?? 0x7;
	const disp = mode & 0x1000 ? 2 : create ? 1 : 3; // CREATE_ALWAYS, CREATE_NEW, OPEN_EXISTING
	return { hr: 0, access: access >>> 0, share, disp };
}
reg(486, 'ModeToCreateFileFlags', 5, (c) => {
	const r = modeToCreateFileFlags(c.arg(0), c.arg(1) !== 0);
	for (const [i, v] of [[2, r.access], [3, r.share], [4, r.disp]] as const) if (c.arg(i)) c.mem.writeU32(c.arg(i), v);
	c.ret(r.hr);
});

// SHELL_USER_PERMISSION {SHELL_USER_SID {group, user, authority[6]} (16), accessType, fInherit, accessMask, inheritMask, inheritAccessMask}
const CURRENT_USER_SID = [5, 21, 3623811015, 3361044348, 30300820, 1001];
function sidBytes(authority: Uint8Array, subs: number[]): Uint8Array {
	const b = new Uint8Array(8 + subs.length * 4);
	b[0] = 1;
	b[1] = subs.length;
	b.set(authority, 2);
	const dv = new DataView(b.buffer);
	subs.forEach((s, i) => dv.setUint32(8 + i * 4, s >>> 0, true));
	return b;
}
reg(475, 'GetShellSecurityDescriptor', 2, (c) => {
	const [arr, n] = [c.arg(0), c.argI(1)];
	if (!arr || n <= 0) return c.ret(0);
	const aces: Uint8Array[] = [];
	for (let i = 0; i < n; i++) {
		const p = c.mem.readU32(arr + i * 4);
		const group = c.mem.readU32(p);
		const user = c.mem.readU32(p + 4);
		const auth = c.mem.readBytes(p + 8, 6);
		const sid = group === 0 && user === 0 && auth.every((x) => x === 0)
			? sidBytes(new Uint8Array([0, 0, 0, 0, 0, 5]), CURRENT_USER_SID.slice(1))
			: sidBytes(auth, user ? [group, user] : [group]);
		const type = c.mem.readU32(p + 16) === 0 ? 0 : 1; // ACCESS_ALLOWED_ACE_TYPE / ACCESS_DENIED_ACE_TYPE
		const ace = (mask: number, flags: number): Uint8Array => {
			const a = new Uint8Array(8 + sid.length);
			const dv = new DataView(a.buffer);
			a[0] = type;
			a[1] = flags;
			dv.setUint16(2, a.length, true);
			dv.setUint32(4, mask >>> 0, true);
			a.set(sid, 8);
			return a;
		};
		aces.push(ace(c.mem.readU32(p + 24), 0));
		if (c.mem.readU32(p + 20)) aces.push(ace(c.mem.readU32(p + 32), c.mem.readU32(p + 28) & 0xff));
	}
	const aclSize = 8 + aces.reduce((s, a) => s + a.length, 0);
	const sd = c.mem.heapAlloc(20 + aclSize, true);
	// absolute SECURITY_DESCRIPTOR: revision 1, SE_DACL_PRESENT, Dacl pointer at +16
	c.mem.writeU8(sd, 1);
	c.mem.writeU16(sd + 2, 0x4);
	c.mem.writeU32(sd + 16, sd + 20);
	const acl = sd + 20;
	c.mem.writeU8(acl, 2);
	c.mem.writeU16(acl + 2, aclSize);
	c.mem.writeU16(acl + 4, aces.length);
	let off = 8;
	for (const a of aces) {
		c.mem.writeBytes(acl + off, a);
		off += a.length;
	}
	c.ret(sd);
});

// ---------------------------------------------------------------------------
// window helpers (#194, #220, #221, #291, #384, #537, #542)

reg(194, 'SHWaitForSendMessageThread', 2, async (c) => {
	const ph = c.scratch(4);
	c.mem.writeU32(ph, c.arg(0));
	const msg = c.scratch(28);
	let r = 0;
	for (let i = 0; i < 100000; i++) {
		r = await c.callHle(U, 'MsgWaitForMultipleObjects', [1, ph, 0, c.arg(1), 0x40]); // QS_SENDMESSAGE
		if (r !== 1) break;
		// a PeekMessage call delivers the pending sent messages
		await c.callHle(U, 'PeekMessageW', [msg, 0, 0, 0, 0]);
	}
	c.mem.heapFree(ph);
	c.mem.heapFree(msg);
	c.ret(r);
});

// LOGFONTW: lfHeight at 0, lfCharSet at 23
reg(220, 'SHSetDefaultDialogFont', 2, async (c) => {
	const [hDlg, id] = [c.arg(0), c.arg(1)];
	const hf = await c.callHle(U, 'SendMessageW', [hDlg, 0x31, 0, 0]); // WM_GETFONT
	const lf = c.scratch(92);
	const lfDef = c.scratch(92);
	await c.callHle('gdi32.dll', 'GetObjectW', [hf, 92, lf]);
	await c.callHle(U, 'SystemParametersInfoW', [0x1f, 92, lfDef, 0]); // SPI_GETICONTITLELOGFONT
	if (c.mem.readU8(lf + 23) !== c.mem.readU8(lfDef + 23)) {
		const prop = tmpW(c, 'PropDlgFont');
		let font = await c.callHle(U, 'GetPropW', [hDlg, prop]);
		if (!font) {
			c.mem.writeU32(lfDef, c.mem.readU32(lf));
			font = (await c.callHle('gdi32.dll', 'CreateFontIndirectW', [lfDef])) || hf;
			if (font !== hf) await c.callHle(U, 'SetPropW', [hDlg, prop, font]);
		}
		c.mem.heapFree(prop);
		const ctl = await c.callHle(U, 'GetDlgItem', [hDlg, id]);
		await c.callHle(U, 'SendMessageW', [ctl, 0x30, font, 0]); // WM_SETFONT
	}
	c.mem.heapFree(lf);
	c.mem.heapFree(lfDef);
	c.ret(0);
});
reg(221, 'SHRemoveDefaultDialogFont', 1, async (c) => {
	const prop = tmpW(c, 'PropDlgFont');
	const font = await c.callHle(U, 'GetPropW', [c.arg(0), prop]);
	if (font) {
		await c.callHle('gdi32.dll', 'DeleteObject', [font]);
		await c.callHle(U, 'RemovePropW', [c.arg(0), prop]);
	}
	c.mem.heapFree(prop);
	c.ret(0);
});

reg(384, 'SHRestrictedMessageBox', 1, async (c) => {
	const text = tmpW(c, 'This operation has been cancelled due to restrictions in effect on this computer. Please contact your system administrator.');
	const title = tmpW(c, 'Restrictions');
	await c.callHle(U, 'MessageBoxW', [c.arg(0), text, title, 0x10]); // MB_OK | MB_ICONSTOP
	c.mem.heapFree(text);
	c.mem.heapFree(title);
	c.ret(0);
});

// the ANSI form converts the template name and registry value name for the W call
reg(291, 'SHMessageBoxCheckExA', 7, async (c) => {
	const tmpl = c.arg(2);
	const pT = tmpl > 0xffff ? tmpW(c, c.str(tmpl, false)) : tmpl;
	const pV = c.arg(6) ? tmpW(c, c.str(c.arg(6), false)) : 0;
	const r = await c.callHle(SH, 'SHMessageBoxCheckExW', [c.arg(0), c.arg(1), pT, c.arg(3), c.arg(4), c.arg(5), pV]);
	if (tmpl > 0xffff) c.mem.heapFree(pT);
	if (pV) c.mem.heapFree(pV);
	c.ret(r);
});

// SPIF_BOOL / SPIF_DWORD actions pass the value through; a few others need a struct
reg(537, 'SHBoolSystemParametersInfo', 2, async (c) => {
	const [action, pdw] = [c.arg(0), c.arg(1)];
	let ui = 0;
	let pv = 0;
	let aii = 0;
	if (action & 0x3000) pv = action & 1 ? c.mem.readU32(pdw) : pdw;
	else if (action === 0x48 || action === 0x49) {
		aii = c.scratch(8);
		c.mem.writeU32(aii, 8);
		c.mem.writeU32(aii + 4, c.mem.readU32(pdw));
		ui = 8;
		pv = aii;
	} else if (action === 0x26 || action === 0x4a) pv = pdw; // GETDRAGFULLWINDOWS, GETFONTSMOOTHING
	else if (action === 0x25 || action === 0x4b) ui = c.mem.readU32(pdw); // SETDRAGFULLWINDOWS, SETFONTSMOOTHING
	else return c.ret(87);
	const r = await c.callHle(U, 'SystemParametersInfoW', [action, ui, pv, 3]);
	if (action === 0x48) c.mem.writeU32(pdw, c.mem.readU32(aii + 4));
	if (aii) c.mem.heapFree(aii);
	c.ret(r);
});

// shell32's major version for the era: 4 through IE 4/98, 5 for ME and 2000, 6 from XP on
reg(542, 'GetUIVersion', 0, (c) => {
	const p = c.host.compatProfile;
	c.ret(/^win(95|98|nt4|nt351|31|30)$/.test(p) ? 4 : /^win(me|2k)$/.test(p) ? 5 : 6);
});

// ---------------------------------------------------------------------------
// zones (#226..#235, #382, #383): IInternetSecurityManager::ProcessUrlAction

async function securityManager(c: CoverageCall, cache: number): Promise<number> {
	if (cache && c.mem.readU32(cache)) return qi(c, c.mem.readU32(cache), IID_IInternetSecurityManager);
	const out = c.scratch(4);
	c.mem.writeU32(out, 0);
	const hr = await c.callHle('urlmon.dll', 'CoInternetCreateSecurityManager', [0, out, 0]);
	const sm = failed(hr) ? 0 : c.mem.readU32(out);
	c.mem.heapFree(out);
	if (sm && cache) {
		await callComMethod(c, sm, 1, []);
		c.mem.writeU32(cache, sm);
	}
	return sm;
}

// (url, pdwPolicy, cbPolicy, pdwContext, cbContext, action, flags, pisms, ppismCache); returns the ProcessUrlAction result
async function zoneCheck(c: CoverageCall, url: string | null, a: number[]): Promise<number> {
	if (url === null) return E_INVALIDARG;
	const [pPol, cbPol, pCtx, cbCtx, action, flags, site, cache] = a;
	const sm = await securityManager(c, cache);
	if (!sm) return E_FAIL;
	const pol = pPol || c.scratch(4);
	const ctx = pCtx || c.scratch(4);
	if (site) await callComMethod(c, sm, 3, [site]);
	const pUrl = tmpW(c, url);
	// ProcessUrlAction(pwszUrl, dwAction, pPolicy, cbPolicy, pContext, cbContext, dwFlags, dwReserved) is slot 8
	const hr = await callComMethod(c, sm, 8, [pUrl, action, pol, pPol ? cbPol : 4, ctx, pCtx ? cbCtx : 4, flags, 0]);
	c.mem.heapFree(pUrl);
	if (site) await callComMethod(c, sm, 3, [0]);
	if (!pPol) c.mem.heapFree(pol);
	if (!pCtx) c.mem.heapFree(ctx);
	await release(c, sm);
	return hr;
}
const urlArg = (c: CoverageCall, wide: boolean): string | null => (c.arg(0) ? c.str(c.arg(0), wide, 0x8000) : null);
regAW(232, 233, 'ZoneCheckUrlExCache', 9, async (c, wide) => c.ret(await zoneCheck(c, urlArg(c, wide), [1, 2, 3, 4, 5, 6, 7, 8].map((i) => c.arg(i)))));
regAW(230, 231, 'ZoneCheckUrlEx', 8, async (c, wide) => c.ret(await zoneCheck(c, urlArg(c, wide), [...[1, 2, 3, 4, 5, 6, 7].map((i) => c.arg(i)), 0])));
regAW(228, 229, 'ZoneCheckUrl', 4, async (c, wide) => c.ret(await zoneCheck(c, urlArg(c, wide), [0, 0, 0, 0, c.arg(1), c.arg(2), c.arg(3), 0])));
// IInternetHostSecurityManager::ProcessUrlAction(dwAction, pPolicy, cbPolicy, pContext, cbContext, dwFlags, dwReserved) is slot 4
reg(235, 'ZoneCheckHostEx', 7, async (c) => {
	if (!c.arg(0)) return c.ret(E_INVALIDARG);
	const pol = c.arg(1) || c.scratch(4);
	const ctx = c.arg(3) || c.scratch(4);
	const hr = await callComMethod(c, c.arg(0), 4, [c.arg(5), pol, c.arg(1) ? c.arg(2) : 4, ctx, c.arg(3) ? c.arg(4) : 4, c.arg(6), 0]);
	if (!c.arg(1)) c.mem.heapFree(pol);
	if (!c.arg(3)) c.mem.heapFree(ctx);
	c.ret(hr);
});
reg(234, 'ZoneCheckHost', 3, async (c) => {
	if (!c.arg(0)) return c.ret(E_INVALIDARG);
	const pol = c.scratch(4);
	const ctx = c.scratch(4);
	const hr = await callComMethod(c, c.arg(0), 4, [c.arg(1), pol, 4, ctx, 4, c.arg(2), 0]);
	c.mem.heapFree(pol);
	c.mem.heapFree(ctx);
	c.ret(hr);
});

// width of the zone pane: widest zone name in the status bar font plus icon, scroll bar and edges
const ZONE_NAMES = ['My Computer', 'Local intranet', 'Trusted sites', 'Internet', 'Restricted sites', 'Mixed'];
reg(382, 'ZoneComputePaneSize', 1, async (c) => {
	const hwnd = c.arg(0);
	const hdc = await c.callHle(U, 'GetDC', [hwnd]);
	const hf = await c.callHle(U, 'SendMessageW', [hwnd, 0x31, 0, 0]);
	const old = hf ? await c.callHle('gdi32.dll', 'SelectObject', [hdc, hf]) : 0;
	const sz = c.scratch(8);
	let cx = 0;
	for (const n of ZONE_NAMES) {
		const p = tmpW(c, n);
		await c.callHle('gdi32.dll', 'GetTextExtentPoint32W', [hdc, p, n.length, sz]);
		cx = Math.max(cx, c.mem.readU32(sz) | 0);
		c.mem.heapFree(p);
	}
	c.mem.heapFree(sz);
	if (old) await c.callHle('gdi32.dll', 'SelectObject', [hdc, old]);
	await c.callHle(U, 'ReleaseDC', [hwnd, hdc]);
	const m = async (i: number): Promise<number> => (await c.callHle(U, 'GetSystemMetrics', [i])) | 0;
	c.ret(cx + (await m(49)) + (await m(2)) + (await m(45)) * 4); // SM_CXSMICON, SM_CXVSCROLL, SM_CXEDGE
});

// the Internet Options security pages, from inetcpl.cpl's AddInternetPropertySheetsEx
const zonePages = new Map<number, number[]>();
def('vibe-shlwapi.dll', 'ZoneAddPropSheetPage', 2, (c) => {
	const list = zonePages.get(c.arg(1));
	if (!list || list.length >= 16) return c.ret(0);
	list.push(c.arg(0));
	c.ret(1);
});
regAW(0, 383, 'ZoneConfigure', 2, async (c, wide) => {
	const name = tmpW(c, 'inetcpl.cpl');
	const mod = await c.callHle('kernel32.dll', 'LoadLibraryW', [name]);
	c.mem.heapFree(name);
	if (!mod) return c.ret(0);
	const fnName = c.allocStr('AddInternetPropertySheetsEx', false);
	const fn = await c.callHle('kernel32.dll', 'GetProcAddress', [mod, fnName]);
	c.mem.heapFree(fnName);
	if (fn) {
		const url = c.arg(1) ? toCp1252(c.str(c.arg(1), wide, 2048)).bytes : '';
		const pUrl = c.allocStr(url, false);
		const iepi = c.scratch(20);
		c.mem.writeU32(iepi, 20);
		c.mem.writeU32(iepi + 8, pUrl);
		const key = iepi;
		zonePages.set(key, []);
		const addPage = c.host.imports.register('vibe-shlwapi.dll', 'ZoneAddPropSheetPage').thunkAddr;
		await c.callGuest(fn, [addPage, key, 0, 0, iepi]);
		const pages = zonePages.get(key) ?? [];
		zonePages.delete(key);
		if (pages.length) {
			const arr = c.scratch(pages.length * 4);
			pages.forEach((p, i) => c.mem.writeU32(arr + i * 4, p));
			const title = c.allocStr('Internet', false);
			// PROPSHEETHEADERA (40 bytes): dwSize, dwFlags=PSH_PROPTITLE, hwndParent, hInstance, hIcon, pszCaption, nPages, nStartPage, phpage
			const psh = c.scratch(40);
			c.mem.writeU32(psh, 40);
			c.mem.writeU32(psh + 4, 0x1);
			c.mem.writeU32(psh + 8, c.arg(0));
			c.mem.writeU32(psh + 20, title);
			c.mem.writeU32(psh + 24, pages.length);
			c.mem.writeU32(psh + 32, arr);
			await c.callHle('comctl32.dll', 'PropertySheetA', [psh]);
			for (const p of [arr, title, psh]) c.mem.heapFree(p);
		}
		c.mem.heapFree(pUrl);
		c.mem.heapFree(iepi);
	}
	await c.callHle('kernel32.dll', 'FreeLibrary', [mod]);
	c.ret(0);
});

// ---------------------------------------------------------------------------
// context menus and shell folders (#207, #316, #317, #363, #404, #540, #541, #546, #639)

const CMF_DEFAULTONLY = 0x1;
const IDCMD_FIRST = 1;
const IDCMD_LAST = 0x7fff;

// CMINVOKECOMMANDINFOEX (64 bytes); returns the InvokeCommand result
async function invokeOnContextMenu(c: CoverageCall, hwnd: number, site: number, pcm: number, fMask: number, cmf: number, verb: number, dir: number): Promise<number> {
	if (!pcm) return E_INVALIDARG;
	if (site) await c.callHle(SH, 'IUnknown_SetSite', [pcm, site]);
	let hmenu = 0;
	let lpVerb = verb;
	let hr: number = S_OK;
	if (verb <= 0xffff) {
		hmenu = await c.callHle(U, 'CreatePopupMenu', []);
		if (hmenu) {
			hr = await callComMethod(c, pcm, 3, [hmenu, 0, IDCMD_FIRST, IDCMD_LAST, cmf | (verb ? 0 : CMF_DEFAULTONLY)]);
			if (!verb) {
				const id = await c.callHle(U, 'GetMenuDefaultItem', [hmenu, 0, 0]);
				lpVerb = id !== 0xffff_ffff ? id - IDCMD_FIRST : 0;
				if (id === 0xffff_ffff) hr = E_FAIL;
			}
		}
	} else {
		// a string verb still needs the menu built so the handler knows its items
		hmenu = await c.callHle(U, 'CreatePopupMenu', []);
		if (hmenu) await callComMethod(c, pcm, 3, [hmenu, 0, IDCMD_FIRST, IDCMD_LAST, cmf]);
	}
	if (!failed(hr)) {
		const ici = c.scratch(64);
		c.mem.writeU32(ici, 64);
		c.mem.writeU32(ici + 4, fMask);
		c.mem.writeU32(ici + 8, hwnd);
		c.mem.writeU32(ici + 12, lpVerb);
		c.mem.writeU32(ici + 20, dir ? c.allocStr(toCp1252(c.str(dir, true)).bytes, false) : 0);
		c.mem.writeU32(ici + 24, 1); // SW_SHOWNORMAL
		hr = await callComMethod(c, pcm, 4, [ici]);
		if (dir) c.mem.heapFree(c.mem.readU32(ici + 20));
		c.mem.heapFree(ici);
	}
	if (hmenu) await c.callHle(U, 'DestroyMenu', [hmenu]);
	if (site) await c.callHle(SH, 'IUnknown_SetSite', [pcm, 0]);
	return hr;
}

reg(207, 'IContextMenu_Invoke', 4, async (c) =>
	c.ret(c.arg(0) ? await invokeOnContextMenu(c, c.arg(1), 0, c.arg(0), 0, c.arg(3), c.arg(2), 0) : S_OK)
);
reg(540, 'SHInvokeCommandOnContextMenu', 5, async (c) =>
	c.ret(await invokeOnContextMenu(c, c.arg(0), c.arg(1), c.arg(2), c.arg(3), 0, c.arg(4), 0))
);
reg(639, 'SHInvokeCommandOnContextMenuEx', 7, async (c) =>
	c.ret(await invokeOnContextMenu(c, c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4), c.arg(5), c.arg(6)))
);
reg(541, 'SHInvokeCommandsOnContextMenu', 6, async (c) => {
	const [hwnd, site, pcm, fMask, verbs, n] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4), c.arg(5)];
	let hr: number = E_INVALIDARG;
	for (let i = 0; i < n; i++) hr = await invokeOnContextMenu(c, hwnd, site, pcm, fMask, 0, c.mem.readU32(verbs + i * 4), 0);
	if (n === 0) hr = await invokeOnContextMenu(c, hwnd, site, pcm, fMask, 0, 0, 0);
	c.ret(hr);
});
reg(363, 'SHInvokeCommand', 4, async (c) => {
	const [hwnd, psf, pidl, verb] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (!psf) return c.ret(E_INVALIDARG);
	const pp = c.scratch(8);
	c.mem.writeU32(pp, pidl);
	let hr = await callComMethod(c, psf, 10, [hwnd, 1, pp, guidPtr(c, IID_IContextMenu), 0, pp + 4]);
	const pcm = failed(hr) ? 0 : c.mem.readU32(pp + 4);
	c.mem.heapFree(pp);
	if (pcm) {
		hr = await invokeOnContextMenu(c, hwnd, 0, pcm, 0, 0, verb, 0);
		await release(c, pcm);
	}
	c.ret(hr);
});

const IID_IContextMenuSite = '{0811AEBE-0B87-4C54-9E72-548CF649016B}';
// POINT is passed by value as two stack slots
reg(546, 'IUnknown_DoContextMenuPopup', 5, async (c) => {
	const out = c.scratch(4);
	let hr = await queryService(c, c.arg(0), IID_IContextMenuSite, guidPtr(c, IID_IContextMenuSite), out);
	const site = c.mem.readU32(out);
	c.mem.heapFree(out);
	if (!failed(hr) && site) {
		hr = await callComMethod(c, site, 3, [c.arg(1), c.arg(2), c.arg(3), c.arg(4)]);
		await release(c, site);
	}
	c.ret(hr);
});

// a folder that rejects a flag combination is asked again with fewer flags
const SHGDN_FORPARSING = 0x8000;
reg(316, 'IShellFolder_GetDisplayNameOf', 5, async (c) => {
	const [psf, pidl, flags, name, flags2] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	let hr = await callComMethod(c, psf, 11, [pidl, flags, name]);
	if (!failed(hr)) return c.ret(hr);
	const tries = [flags & ~0x7000, flags & (SHGDN_FORPARSING | 0x1)];
	if (!(flags & SHGDN_FORPARSING) || flags2 & 0x1) tries.push(flags & ~(SHGDN_FORPARSING | 0x7000));
	for (const f of tries) {
		if (f === flags) continue;
		hr = await callComMethod(c, psf, 11, [pidl, f, name]);
		if (!failed(hr)) break;
	}
	c.ret(hr);
});
reg(317, 'IShellFolder_ParseDisplayName', 7, async (c) =>
	c.ret(await callComMethod(c, c.arg(0), 3, [1, 2, 3, 4, 5, 6].map((i) => c.arg(i))))
);
reg(404, 'IShellFolder_EnumObjects', 4, async (c) => c.ret(await callComMethod(c, c.arg(0), 4, [c.arg(1), c.arg(2), c.arg(3)])));

// ---------------------------------------------------------------------------
// associations (#381, #407, #409..#412)

async function copyKeyTree(c: CoverageCall, src: number, dst: number): Promise<void> {
	await c.callHle(SH, 'SHCopyKeyW', [src, 0, dst, 0]);
}

reg(381, 'AssocCopyVerbs', 2, async (c) => {
	const [hkSrc, hkDst] = [c.arg(0), c.arg(1)];
	const { err, h } = await regOpen(c, hkSrc, 'shell', false, KEY_READ);
	if (err) return c.ret(E_INVALIDARG);
	let hr: number = E_INVALIDARG;
	const buf = c.scratch(MAX_PATH * 2);
	for (let i = 0; i < 1000; i++) {
		if (await c.callHle('advapi32.dll', 'RegEnumKeyW', [h, i, buf, MAX_PATH])) break;
		const verb = c.str(buf, true, MAX_PATH);
		const s = await regOpen(c, h, verb, false, KEY_READ);
		const d = await regOpen(c, hkDst, `shell\\${verb}`, true);
		if (!s.err && !d.err) {
			await copyKeyTree(c, s.h, d.h);
			hr = S_OK;
		}
		if (s.h) await regClose(c, s.h);
		if (d.h) await regClose(c, d.h);
	}
	c.mem.heapFree(buf);
	const def = await regGetStr(c, h, '', '');
	if (def !== null) await regSetStr(c, hkDst, 'shell', null, def);
	await regClose(c, h);
	c.ret(hr);
});

// ASSOCPROGID {cbSize, pszProgid, pszFriendlyDocName, pszDefaultIcon, ASSOCSHELL*, pszExtensions (multi-sz)}
// ASSOCSHELL {ASSOCVERB* rgVerbs, cVerbs, iDefaultVerb}; ASSOCVERB {pszVerb, pszTitle, pszFriendlyAppName, pszApplication, pszParams, pDDEExec}
reg(407, 'AssocMakeProgid', 4, async (c) => {
	const [flags, pApp, pp, phk] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (phk) c.mem.writeU32(phk, 0);
	if (!pApp || !pp || c.mem.readU32(pp) < 24 || !c.mem.readU32(pp + 4)) return c.ret(E_INVALIDARG);
	const app = c.str(pApp, true);
	const progid = c.str(c.mem.readU32(pp + 4), true);
	if (!progid || (flags & 0x40 && (await attribsOf(c, app)) === INVALID_FILE_ATTRIBUTES)) return c.ret(E_INVALIDARG);
	const { err, h } = await regOpen(c, HKEY_CLASSES_ROOT, progid, true);
	if (err) return c.ret(hresultFromWin32(err));
	const docName = c.mem.readU32(pp + 8);
	const icon = c.mem.readU32(pp + 12);
	if (docName) await regSetStr(c, h, '', null, c.str(docName, true));
	if (icon) await regSetStr(c, h, 'DefaultIcon', null, c.str(icon, true));
	const shell = c.mem.readU32(pp + 16);
	if (shell) {
		const [verbs, n, def] = [c.mem.readU32(shell), c.mem.readU32(shell + 4), c.mem.readU32(shell + 8)];
		for (let i = 0; i < n; i++) {
			const v = verbs + i * 24;
			const name = c.mem.readU32(v) ? c.str(c.mem.readU32(v), true) : '';
			if (!name) continue;
			if (i === def) await regSetStr(c, h, 'shell', null, name);
			const pSub = tmpW(c, `shell\\${name}`);
			await c.callHle(SH, 'SHDeleteKeyW', [h, pSub]);
			c.mem.heapFree(pSub);
			if (c.mem.readU32(v + 4)) await regSetStr(c, h, `shell\\${name}`, null, c.str(c.mem.readU32(v + 4), true));
			const exe = c.mem.readU32(v + 12) ? c.str(c.mem.readU32(v + 12), true) : app;
			const params = c.mem.readU32(v + 16) ? c.str(c.mem.readU32(v + 16), true) : '"%1"';
			await regSetStr(c, h, `shell\\${name}\\command`, null, `"${exe}" ${params}`, flags & 0x200 ? REG_EXPAND_SZ : REG_SZ);
		}
	}
	for (const ext of multiSz(c, c.mem.readU32(pp + 20), true)) await regSetStr(c, HKEY_CLASSES_ROOT, ext, null, progid);
	if (phk) c.mem.writeU32(phk, h);
	else await regClose(c, h);
	c.ret(S_OK);
});

// copies the verbs of an association key under Software\Classes\Applications\<exe>
regAW(410, 409, 'AssocMakeApplicationByKey', 3, async (c, wide) => {
	const [hkSrc, pVerb] = [c.arg(1), c.arg(2)];
	const verb = pVerb ? c.str(pVerb, wide) : (await regGetStr(c, hkSrc, 'shell', '')) || 'open';
	const cmd = await regGetStr(c, hkSrc, `shell\\${verb}\\command`, '');
	const m = cmd ? /^\s*"([^"]+)"|^\s*(\S+)/.exec(cmd) : null;
	const path = m ? m[1] ?? m[2] : '';
	if (!path || path === '%1') return c.ret(hresultFromWin32(1155)); // ERROR_NO_ASSOCIATION
	let exe = path.slice(path.lastIndexOf('\\') + 1);
	if (!exe.includes('.')) exe += '.exe';
	const appKey = `Software\\Classes\\Applications\\${exe}`;
	if ((await regGetStr(c, HKEY_LOCAL_MACHINE, `${appKey}\\shell\\${verb}\\command`, '')) !== null) return c.ret(S_OK);
	const s = await regOpen(c, hkSrc, `shell\\${verb}`, false, KEY_READ);
	const d = await regOpen(c, HKEY_LOCAL_MACHINE, `${appKey}\\shell\\${verb}`, true);
	if (!s.err && !d.err) await copyKeyTree(c, s.h, d.h);
	if (s.h) await regClose(c, s.h);
	if (d.h) await regClose(c, d.h);
	c.ret(s.err || d.err ? hresultFromWin32(s.err || d.err) : S_OK);
});

// HKCU ...\Explorer\FileExts\<ext> "Application"; a NULL application clears it
regAW(412, 411, 'AssocMakeFileExtsToApplication', 3, async (c, wide) => {
	const ext = c.arg(1) ? c.str(c.arg(1), wide) : '';
	const app = c.arg(2) ? c.str(c.arg(2), wide) : null;
	const hk = await shellKey(c, 0x6001, ext, app !== null);
	if (!hk) return c.ret(hresultFromWin32(c.mem.getLastError()));
	let err: number;
	if (app !== null) err = await regSetStr(c, hk, '', 'Application', app);
	else {
		const p = tmpW(c, 'Application');
		err = await c.callHle('advapi32.dll', 'RegDeleteValueW', [hk, p]);
		c.mem.heapFree(p);
	}
	await regClose(c, hk);
	c.ret(hresultFromWin32(err));
});

// ---------------------------------------------------------------------------
// remaining private exports

// unused since IE 5.5: always FALSE
reg(196, 'SHVerbExistsNA', 4, (c) => c.ret(0));
// ETW browser tracing is never switched on here, so there is no event to log
reg(255, 'EventTraceHandler', 2, (c) => c.ret(0));
// icons are mirrored only on a right-to-left (mirrored) system
reg(290, 'SHMirrorIcon', 2, (c) => c.ret(0));

// the taskbar keeps shortcut hotkeys: WMTRAY_SCUNREGISTERHOTKEY / WMTRAY_SCREGISTERHOTKEY with a global atom
regAW(0, 274, 'RegisterGlobalHotkey', 3, async (c, wide) => {
	const cls = c.allocStr('Shell_TrayWnd', false);
	const tray = await c.callHle(U, 'FindWindowA', [cls, 0]);
	c.mem.heapFree(cls);
	if (!tray) return c.ret(0);
	const [oldKey, newKey, path] = [c.arg(0) & 0xffff, c.arg(1) & 0xffff, c.arg(2)];
	if (oldKey) await c.callHle(U, 'SendMessageW', [tray, 0x400 + 234, oldKey, 0]);
	if (newKey) {
		const atom = await c.callHle('kernel32.dll', wide ? 'GlobalAddAtomW' : 'GlobalAddAtomA', [path]);
		if (atom) {
			await c.callHle(U, 'SendMessageW', [tray, 0x400 + 233, newKey, atom]);
			await c.callHle('kernel32.dll', 'GlobalDeleteAtom', [atom]);
		}
	}
	c.ret(1);
});

// a drive whose root is readable has media; UNC paths are not checked
regAW(374, 375, 'SHCheckDiskForMedia', 4, async (c, wide) => {
	const path = c.arg(2) ? c.str(c.arg(2), wide) : '';
	if (!/^[A-Za-z]:/.test(path)) return c.ret(0);
	c.ret((await attribsOf(c, `${path[0]}:\\`)) !== INVALID_FILE_ATTRIBUTES ? 1 : 0);
});

// the error's help mapping only adds a Help button; the box itself is MessageBox
regAW(482, 483, 'SHMessageBoxHelp', 7, async (c, wide) =>
	c.ret(await c.callHle(U, wide ? 'MessageBoxW' : 'MessageBoxA', [c.arg(0), c.arg(1), c.arg(2), c.arg(3)]))
);

const CLSID_ShellImageDataFactory = '{66E4E4FB-F385-4DD0-8D74-A2EFD1BC6178}';
const IID_IShellImageDataFactory = '{9BE8ED5C-EDAB-4D75-90F3-BD5BDBB21C82}';
// conversion goes through the shell image data factory, which has to be registered
reg(488, 'SHConvertGraphicsFile', 3, async (c) => {
	const [pSrc, pDst, flags] = [c.arg(0), c.arg(1), c.arg(2)];
	if (!pSrc || !pDst) return c.ret(E_INVALIDARG);
	const dst = c.str(pDst, true);
	if (flags & 0x1 && (await attribsOf(c, dst)) !== INVALID_FILE_ATTRIBUTES) {
		if (!(await c.callHle('kernel32.dll', 'DeleteFileW', [pDst]))) return c.ret(hresultFromWin32(c.mem.getLastError()));
	}
	if ((await attribsOf(c, dst)) !== INVALID_FILE_ATTRIBUTES) return c.ret(hresultFromWin32(183));
	const out = c.scratch(4);
	let hr = await c.callHle('ole32.dll', 'CoCreateInstance', [guidPtr(c, CLSID_ShellImageDataFactory), 0, 1, guidPtr(c, IID_IShellImageDataFactory), out]);
	const fact = failed(hr) ? 0 : c.mem.readU32(out);
	if (fact) {
		// CreateImageFromFile(pszPath, ppshimg) is slot 5; the image saves itself through IPersistFile::Save
		hr = await callComMethod(c, fact, 5, [pSrc, out]);
		const img = failed(hr) ? 0 : c.mem.readU32(out);
		if (img) {
			// IShellImageData: Decode(dwFlags, cx, cy) slot 3
			hr = await callComMethod(c, img, 3, [0, 0, 0]);
			const pf = failed(hr) ? 0 : await qi(c, img, '{0000010B-0000-0000-C000-000000000046}');
			if (pf) {
				hr = await callComMethod(c, pf, 6, [pDst, 1]);
				await release(c, pf);
			}
			await release(c, img);
		}
		await release(c, fact);
	}
	c.mem.heapFree(out);
	c.ret(hr);
});

// MD5 (RFC 1321) of the file behind a handle, for the security zone template check
export function md5(data: Uint8Array): Uint8Array {
	const s = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
	const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);
	const len = data.length;
	const padded = new Uint8Array(((len + 8) >> 6) * 64 + 64);
	padded.set(data);
	padded[len] = 0x80;
	const dv = new DataView(padded.buffer);
	dv.setUint32(padded.length - 8, (len * 8) >>> 0, true);
	dv.setUint32(padded.length - 4, Math.floor(len / 0x2000_0000), true);
	let [a0, b0, c0, d0] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
	for (let off = 0; off < padded.length; off += 64) {
		let [a, b, c, d] = [a0, b0, c0, d0];
		for (let i = 0; i < 64; i++) {
			let f: number;
			let g: number;
			if (i < 16) {
				f = (b & c) | (~b & d);
				g = i;
			} else if (i < 32) {
				f = (d & b) | (~d & c);
				g = (5 * i + 1) % 16;
			} else if (i < 48) {
				f = b ^ c ^ d;
				g = (3 * i + 5) % 16;
			} else {
				f = c ^ (b | ~d);
				g = (7 * i) % 16;
			}
			const tmp = d;
			d = c;
			c = b;
			const x = (a + f + K[i] + dv.getUint32(off + g * 4, true)) >>> 0;
			const r = s[(i >> 4) * 4 + (i & 3)];
			b = (b + ((x << r) | (x >>> (32 - r)))) >>> 0;
			a = tmp;
		}
		a0 = (a0 + a) >>> 0;
		b0 = (b0 + b) >>> 0;
		c0 = (c0 + c) >>> 0;
		d0 = (d0 + d) >>> 0;
	}
	const out = new Uint8Array(16);
	const odv = new DataView(out.buffer);
	[a0, b0, c0, d0].forEach((v, i) => odv.setUint32(i * 4, v, true));
	return out;
}

reg(550, 'GetTemplateInfoFromHandle', 3, async (c) => {
	const [h, pKey, pSize] = [c.arg(0), c.arg(1), c.arg(2)];
	const size = await c.callHle('kernel32.dll', 'GetFileSize', [h, 0]);
	if (size === 0xffff_ffff) return c.ret(E_FAIL);
	const buf = c.mem.heapAlloc(Math.max(1, size), false);
	const got = c.scratch(4);
	const ok = await c.callHle('kernel32.dll', 'ReadFile', [h, buf, size, got, 0]);
	if (ok) {
		c.mem.writeBytes(pKey, md5(c.mem.readBytes(buf, c.mem.readU32(got))));
		c.mem.writeU32(pSize, size);
	}
	c.mem.heapFree(buf);
	c.mem.heapFree(got);
	c.ret(ok ? S_OK : E_FAIL);
});

// XP SP3 #558: when add-on management is on, records an add-on's use under
// HKCU\...\Ext\Stats\{clsid}\iexplore (Type, Time, Blocked); returns S_FALSE when the feature is off
reg(558, 'SHRecordAddonUse', 3, async (c) => {
	const enabled = await c.callHle('urlmon.dll', 'CoInternetIsFeatureEnabled', [13, 2]); // FEATURE_ADDON_MANAGEMENT, GET_FEATURE_FROM_PROCESS
	if (enabled !== S_OK) return c.ret(S_FALSE);
	if (!c.arg(0)) return c.ret(E_FAIL);
	const { err, h } = await regOpen(c, HKEY_CURRENT_USER, `SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Ext\\Stats\\${readGuid(c.mem, c.arg(0))}\\iexplore`, true);
	if (err) return c.ret(E_FAIL);
	const d = c.scratch(16);
	c.mem.writeU32(d, c.arg(2));
	const name = tmpW(c, 'Type');
	await c.callHle('advapi32.dll', 'RegSetValueExW', [h, name, 0, REG_DWORD, d, 4]);
	c.mem.heapFree(name);
	const cnt = tmpW(c, 'Count');
	await c.callHle('advapi32.dll', 'RegDeleteValueW', [h, cnt]);
	c.mem.heapFree(cnt);
	await c.callHle('kernel32.dll', 'GetSystemTime', [d]);
	const tm = tmpW(c, 'Time');
	await c.callHle('advapi32.dll', 'RegSetValueExW', [h, tm, 0, REG_BINARY, d, 16]);
	c.mem.heapFree(tm);
	if (!(c.arg(1) & 1)) {
		const bl = tmpW(c, 'Blocked');
		await c.callHle('advapi32.dll', 'RegDeleteValueW', [h, bl]);
		c.mem.heapFree(bl);
	}
	c.mem.heapFree(d);
	await regClose(c, h);
	c.ret(S_OK);
});

// XP SP2 and later #561: the URL action a file type opens under, URLACTION_SHELL_EXECUTE_HIGHRISK
// for the dangerous extensions and _MODRISK for the rest
reg(561, 'AssocGetUrlActionForExt', 1, async (c) => {
	const p = c.arg(0);
	if (p && c.str(p, true, 4) !== '' && c.str(p, true, 4) !== '.') {
		if (await c.callHle(SH, 'AssocIsDangerous', [p])) return c.ret(0x1806);
	}
	c.ret(0x1807);
});

// Windows 7 #581: (SIZE* bounds, BOOL center, RECT* rc) rewrites rc as the largest rectangle of
// rc's aspect ratio that fits bounds, at the origin or centered on the free axis
const mulDiv = (a: number, b: number, d: number): number => (d === 0 ? -1 : Math.round((a * b) / d) | 0);
reg(581, 'SHScaleRectToFit', 3, (c) => {
	const [psz, center, prc] = [c.arg(0), c.arg(1), c.arg(2)];
	const cx = c.mem.readU32(psz) | 0;
	const cy = c.mem.readU32(psz + 4) | 0;
	const w = Math.abs((c.mem.readU32(prc + 8) | 0) - (c.mem.readU32(prc) | 0));
	const h = Math.abs((c.mem.readU32(prc + 12) | 0) - (c.mem.readU32(prc + 4) | 0));
	const rw = mulDiv(w, 1000, cx);
	const rh = mulDiv(h, 1000, cy);
	let r: [number, number, number, number];
	if (rw > rh) {
		const nh = mulDiv(h, 1000, rw) || 1;
		const top = center ? ((cy - nh) / 2) | 0 : 0;
		r = [0, top, cx, top + nh];
	} else {
		const nw = mulDiv(w, 1000, rh) || 1;
		const left = center ? ((cx - nw) / 2) | 0 : 0;
		r = [left, 0, left + nw, cy];
	}
	r.forEach((v, i) => c.mem.writeU32(prc + i * 4, v >>> 0));
	c.ret(rw > rh ? r[3] : r[2]);
});

// Windows 7 #628 (shcore #109 from 8.1 on): (HMODULE, LPCWSTR name, LPCWSTR type, IStream**) a
// memory stream over a copy of the resource, as SHCreateMemStream would make it. Win7 WordPad's
// CWordPadApp constructor calls it from a static initializer; popping one argument instead of four
// left ESP 12 bytes low, the constructor's epilog restored EBX/ESI/EDI from the wrong slots and the
// CRT command line scan that compares against EBX ran off the end of guest memory.
// 2000 and XP SP3 number a one-argument path predicate here (BOOL, ret 4), kept for those eras.
const ERROR_RESOURCE_NAME_NOT_FOUND = 1814;
const SHCORE_STREAM_ERAS = /^win(7|81|10|11)$/;
reg(628, 'SHCreateStreamOnModuleResourceW', 4, async (c) => {
	if (c.fn === 'Ordinal#628' && !SHCORE_STREAM_ERAS.test(c.host.compatProfile)) {
		c.returned = true;
		const retAddr = c.mem.readU32(c.cpu.esp);
		c.cpu.esp = (c.cpu.esp + 8) >>> 0;
		c.cpu.eax = 0;
		c.cpu.eip = retAddr;
		return;
	}
	const [hmod, name, type, ppstm] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (ppstm === 0) return c.ret(E_INVALIDARG);
	const hrsrc = await c.callHle('kernel32.dll', 'FindResourceW', [hmod, name, type]);
	const size = hrsrc ? await c.callHle('kernel32.dll', 'SizeofResource', [hmod, hrsrc]) : 0;
	const res = size ? await c.callHle('kernel32.dll', 'LoadResource', [hmod, hrsrc]) : 0;
	const p = res ? await c.callHle('kernel32.dll', 'LockResource', [res]) : 0;
	if (p === 0) return c.ret(hresultFromWin32(c.mem.getLastError() || ERROR_RESOURCE_NAME_NOT_FOUND));
	const stm = await streamOnBytes(c, p, size);
	c.mem.writeU32(ppstm, stm);
	c.ret(stm ? S_OK : E_OUTOFMEMORY);
});

// Windows 7 #633/#634: the shell's numbered global counters (SHGLOBALCOUNTER ids
// below 0x35, kept in a section every process maps); each returns the new value
const globalCounters = new Map<number, number>();
let badCounterHits = 0;
const SHGLOBALCOUNTER_LAST = 0x35;
// by name these are the XP handle-based counters, which have their own handler
def(SH, 'Ordinal#633', 1, (c) => {
	const id = c.argI(0);
	if (id < 0 || id >= SHGLOBALCOUNTER_LAST) return c.ret(0);
	const v = ((globalCounters.get(id) ?? 0) + 1) | 0;
	globalCounters.set(id, v);
	c.ret(v >>> 0);
});
def(SH, 'Ordinal#634', 1, (c) => {
	const id = c.argI(0);
	if (id < 0 || id >= SHGLOBALCOUNTER_LAST) {
		badCounterHits = (badCounterHits + 1) | 0;
		return c.ret(badCounterHits >>> 0);
	}
	const v = ((globalCounters.get(id) ?? 0) - 1) | 0;
	globalCounters.set(id, v);
	c.ret(v >>> 0);
});
