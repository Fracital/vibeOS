// shlwapi exports without another handler in the Win32 HLE: path parsing and
// rewriting, string helpers, URL parsing and escaping, the SHReg* user-specific
// registry layer over advapi32, and the association queries.
//
// Path functions work on the caller's MAX_PATH buffer in place, the way the
// real DLL does, and return pointers into that buffer.

import { CoverageCall, def, defConst } from './apiCoverageCore';
import { expandEnvironment } from './coverageKernel32';

const SH = 'shlwapi.dll';
const MAX_PATH = 260;
const S_OK = 0;
const S_FALSE = 1;
const E_INVALIDARG = 0x8007_0057;
const E_POINTER = 0x8000_4003;
const E_FAIL = 0x8000_4005;
const ERROR_SUCCESS = 0;
const ERROR_FILE_NOT_FOUND = 2;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_MORE_DATA = 234;
const HKEY_CURRENT_USER = 0x8000_0001;
const HKEY_LOCAL_MACHINE = 0x8000_0002;
const KEY_ALL_ACCESS = 0xf003f;
const REG_SZ = 1;
const REG_EXPAND_SZ = 2;

// A/W pair names for a stem
const aw = (stem: string): string[] => [`${stem}A`, `${stem}W`];

const unit = (c: CoverageCall): number => (c.wide ? 2 : 1);

// string at argument i and a writer that stores a new value back into the same buffer
const inPlace = (c: CoverageCall, i: number): { p: number; s: string; put: (v: string) => void } => {
	const p = c.arg(i);
	const s = c.str(p);
	return { p, s, put: (v: string) => c.putStr(p, v, MAX_PATH) };
};

// ---------------------------------------------------------------------------
// path parsing helpers (exported for the tests)

export function pathRootLength(s: string): number {
	if (/^[a-zA-Z]:\\/.test(s)) return 3;
	if (/^[a-zA-Z]:/.test(s)) return 2;
	if (s.startsWith('\\\\')) {
		const m = /^\\\\[^\\]*(\\[^\\]*)?\\?/.exec(s);
		return m ? m[0].length : 2;
	}
	if (s.startsWith('\\')) return 1;
	return 0;
}

export function pathIsRoot(s: string): boolean {
	if (s === '\\' || /^[a-zA-Z]:\\$/.test(s) || s === '\\\\') return true;
	if (s.startsWith('\\\\')) {
		const rest = s.slice(2).split('\\');
		return rest.length <= 2 && !(rest.length === 2 && rest[1] === '');
	}
	return false;
}

// index of the extension dot in the last component, or s.length
export function pathExtIndex(s: string): number {
	for (let i = s.length - 1; i >= 0; i--) {
		const ch = s[i];
		if (ch === '.') return i;
		if (ch === '\\' || ch === ' ') break;
	}
	return s.length;
}

// index where the arguments start (after the first unquoted space), or s.length
export function pathArgsIndex(s: string): number {
	let quoted = false;
	for (let i = 0; i < s.length; i++) {
		if (s[i] === '"') quoted = !quoted;
		else if (s[i] === ' ' && !quoted) return i + 1;
	}
	return s.length;
}

export function canonicalizePath(src: string): string {
	const root = pathRootLength(src);
	const head = src.slice(0, root);
	const out: string[] = [];
	for (const seg of src.slice(root).split('\\')) {
		if (seg === '.' || seg === '') continue;
		if (seg === '..') {
			out.pop();
			continue;
		}
		out.push(seg);
	}
	const trail = src.endsWith('\\') && out.length > 0 ? '\\' : '';
	const r = head + out.join('\\') + trail;
	return r === '' ? '\\' : r;
}

// wildcard match of one PathMatchSpec pattern, case-insensitive
export function matchSpec(name: string, spec: string): boolean {
	const n = name.toLowerCase();
	return spec
		.split(';')
		.map((x) => x.trim().toLowerCase())
		.filter(Boolean)
		.some((p) => {
			if (p === '*.*' || p === '*') return true;
			const re = new RegExp(
				`^${p
					.replace(/[.+^${}()|[\]\\]/g, '\\$&')
					.replace(/\*/g, '.*')
					.replace(/\?/g, '.')}$`,
				's'
			);
			return re.test(n);
		});
}

// ---------------------------------------------------------------------------
// path exports

def(SH, 'PathGetArgsA', 1, (c) => {
	const p = c.arg(0);
	if (p === 0) return c.ret(0);
	c.ret(p + pathArgsIndex(c.str(p)) * unit(c));
});

def(SH, 'PathRemoveArgsA', 1, (c) => {
	const { s, put } = inPlace(c, 0);
	const i = pathArgsIndex(s);
	if (i < s.length || s.endsWith(' ')) put(s.slice(0, i).replace(/ $/, ''));
	c.ret(0);
});

def(SH, aw('PathIsRoot'), 1, (c) => c.ret(pathIsRoot(c.argStr(0)) ? 1 : 0));
def(SH, aw('PathIsFileSpec'), 1, (c) => c.ret(/[:\\]/.test(c.argStr(0)) ? 0 : 1));
def(SH, aw('PathIsUNC'), 1, (c) => {
	const s = c.argStr(0);
	c.ret(s.startsWith('\\\\') && (!s.startsWith('\\\\?\\') || /^\\\\\?\\UNC\\/i.test(s)) ? 1 : 0);
});
def(SH, aw('PathIsNetworkPath'), 1, (c) => c.ret(c.argStr(0).startsWith('\\\\') ? 1 : 0));
def(SH, aw('PathIsUNCServer'), 1, (c) => {
	const s = c.argStr(0);
	c.ret(s.startsWith('\\\\') && !s.slice(2).includes('\\') ? 1 : 0);
});
def(SH, aw('PathIsUNCServerShare'), 1, (c) => {
	const s = c.argStr(0);
	c.ret(/^\\\\[^\\]+\\[^\\]+$/.test(s) ? 1 : 0);
});
def(SH, aw('PathGetDriveNumber'), 1, (c) => {
	const s = c.argStr(0).replace(/^\\\\\?\\/, '');
	c.ret(/^[a-zA-Z]:/.test(s) ? s.toUpperCase().charCodeAt(0) - 65 : -1);
});
def(SH, aw('PathBuildRoot'), 2, (c) => {
	const d = c.argI(1);
	if (c.arg(0) !== 0 && d >= 0 && d < 26) c.putStr(c.arg(0), `${String.fromCharCode(65 + d)}:\\`, 4);
	c.ret(c.arg(0));
});
def(SH, aw('PathSkipRoot'), 1, (c) => {
	const s = c.argStr(0);
	const n = pathRootLength(s);
	if (n === 0 || (s.startsWith('\\') && !s.startsWith('\\\\'))) return c.ret(0);
	c.ret(c.arg(0) + n * unit(c));
});
def(SH, aw('PathFindNextComponent'), 1, (c) => {
	const p = c.arg(0);
	if (p === 0) return c.ret(0);
	const s = c.str(p);
	if (s === '') return c.ret(0);
	const i = s.indexOf('\\');
	c.ret(p + (i < 0 ? s.length : i + 1) * unit(c));
});
def(SH, aw('PathIsPrefix'), 2, (c) => {
	const prefix = c.argStr(0).toLowerCase().replace(/\\$/, '');
	const path = c.argStr(1).toLowerCase();
	c.ret(
		prefix !== '' &&
			(path === prefix ||
				path.startsWith(`${prefix}\\`) ||
				(pathIsRoot(c.argStr(0)) && path.startsWith(c.argStr(0).toLowerCase())))
			? 1
			: 0
	);
});
def(SH, aw('PathIsSameRoot'), 2, (c) => {
	const a = c.argStr(0);
	const b = c.argStr(1);
	const ra = a.slice(0, pathRootLength(a)).toLowerCase();
	c.ret(ra !== '' && ra === b.slice(0, pathRootLength(b)).toLowerCase() ? 1 : 0);
});
def(SH, aw('PathIsLFNFileSpec'), 1, (c) => {
	const s = c.argStr(0);
	const dot = s.lastIndexOf('.');
	const stem = dot >= 0 ? s.slice(0, dot) : s;
	const ext = dot >= 0 ? s.slice(dot + 1) : '';
	c.ret(stem.length > 8 || ext.length > 3 || /[ +,;=[\]]/.test(s) || s.indexOf('.') !== dot ? 1 : 0);
});

def(SH, aw('PathAddExtension'), 2, (c) => {
	const { s, put } = inPlace(c, 0);
	if (pathExtIndex(s) < s.length) return c.ret(0);
	const ext = c.arg(1) !== 0 ? c.argStr(1) : '.exe';
	if (s.length + ext.length >= MAX_PATH) return c.ret(0);
	put(s + ext);
	c.ok();
});
def(SH, aw('PathRenameExtension'), 2, (c) => {
	const { s, put } = inPlace(c, 0);
	const ext = c.argStr(1);
	const base = s.slice(0, pathExtIndex(s));
	if (base.length + ext.length >= MAX_PATH) return c.ret(0);
	put(base + ext);
	c.ok();
});
def(SH, aw('PathUnquoteSpaces'), 1, (c) => {
	const { s, put } = inPlace(c, 0);
	if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
		put(s.slice(1, -1));
		return c.ok();
	}
	c.ret(0);
});
def(SH, aw('PathQuoteSpaces'), 1, (c) => {
	const { s, put } = inPlace(c, 0);
	if (!s.includes(' ')) return c.ret(0);
	if (s.length + 3 > MAX_PATH) return c.ret(0);
	put(`"${s}"`);
	c.ok();
});
def(SH, 'PathRemoveBlanksA', 1, (c) => {
	const { s, put } = inPlace(c, 0);
	put(s.replace(/^ +| +$/g, ''));
	c.ret(0);
});
def(SH, aw('PathUndecorate'), 1, (c) => {
	const { s, put } = inPlace(c, 0);
	put(s.replace(/\[\d+\](?=\.[^.\\]*$|$)/, ''));
	c.ret(0);
});
def(SH, aw('PathMakePretty'), 1, (c) => {
	const { s, put } = inPlace(c, 0);
	if (s === '' || s !== s.toUpperCase()) return c.ret(0);
	put(s.toLowerCase());
	c.ok();
});
def(SH, aw('PathCanonicalize'), 2, (c) => {
	const src = c.argStr(1);
	if (c.arg(0) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	c.putStr(c.arg(0), canonicalizePath(src), MAX_PATH);
	c.ok();
});
def(SH, aw('PathMatchSpec'), 2, (c) => c.ret(matchSpec(c.argStr(0), c.argStr(1)) ? 1 : 0));
def(SH, 'PathMatchSpecExW', 3, (c) => c.ret(matchSpec(c.argStr(0), c.argStr(1)) ? S_OK : S_FALSE));
def(SH, 'PathMatchSpecExA', 3, (c) => c.ret(matchSpec(c.argStr(0), c.argStr(1)) ? S_OK : S_FALSE));

// GCT_INVALID 0, GCT_LFNCHAR 1, GCT_SHORTCHAR 2, GCT_WILD 4, GCT_SEPARATOR 8
def(SH, aw('PathGetCharType'), 1, (c) => {
	const ch = c.arg(0) & (c.wide ? 0xffff : 0xff);
	if (ch < 0x20 || ch === 0x22 || ch === 0x3c || ch === 0x3e || ch === 0x7c) return c.ret(0);
	if (ch === 0x2a || ch === 0x3f) return c.ret(4);
	if (ch === 0x5c || ch === 0x3a) return c.ret(8);
	if (ch === 0x2f) return c.ret(0);
	if (ch >= 0x80) return c.ret(1 | 2);
	if (' +,;=[].'.includes(String.fromCharCode(ch))) return c.ret(ch === 0x2e ? 1 | 2 : 1);
	c.ret(1 | 2);
});

def(SH, aw('PathSearchAndQualify'), 3, (c) => {
	const full = c.fullPath(c.argStr(0));
	if (c.arg(2) <= full.length) return c.ret(0);
	c.putStr(c.arg(1), full, c.arg(2));
	c.ok();
});

// ellipsis compaction: keeps the file name and as much of the front as fits
export function compactPath(s: string, max: number): string {
	if (s.length <= max) return s;
	if (max <= 3) return '...'.slice(0, Math.max(0, max));
	const slash = s.lastIndexOf('\\');
	const file = slash >= 0 ? s.slice(slash) : s;
	if (file.length + 3 >= max) return `${file.slice(0, max - 3)}...`;
	return `${s.slice(0, max - 3 - file.length)}...${file}`;
}
def(SH, aw('PathCompactPathEx'), 4, (c) => {
	const max = c.arg(2);
	if (c.arg(0) === 0 || max === 0) return c.ret(0);
	c.putStr(c.arg(0), compactPath(c.argStr(1), max - 1), max);
	c.ok();
});
// pixel width estimated at the 8 px average width of the dialog font
def(SH, aw('PathCompactPath'), 3, (c) => {
	const { s, put } = inPlace(c, 1);
	put(compactPath(s, Math.max(4, Math.floor(c.argI(2) / 8))));
	c.ok();
});

def(SH, aw('PathIsContentType'), 2, async (c) => {
	const s = c.argStr(0);
	const want = c.argStr(1).toLowerCase();
	const ext = s.slice(pathExtIndex(s)).toLowerCase();
	if (ext === '') return c.ret(0);
	const v = c.host.kernel.registry.queryString(`HKEY_CLASSES_ROOT\\${ext}`, 'Content Type', '');
	c.ret(v !== '' && v.toLowerCase() === want ? 1 : 0);
});

def(SH, aw('PathIsDirectoryEmpty'), 1, async (c) => {
	const posix = c.winToPosix(c.fullPath(c.argStr(0)));
	try {
		const st = await c.host.kernel.fs.stat(posix);
		if (!st.isDirectory) return c.ret(0);
		c.ret((await c.host.kernel.fs.readdir(posix)).length === 0 ? 1 : 0);
	} catch {
		c.ret(0);
	}
});

def(SH, aw('PathMakeSystemFolder'), 1, async (c) => c.ret((await c.exists(c.fullPath(c.argStr(0)))) ? 1 : 0));
def(SH, aw('PathUnmakeSystemFolder'), 1, async (c) => c.ret((await c.exists(c.fullPath(c.argStr(0)))) ? 1 : 0));

def(SH, aw('PathFindSuffixArray'), 3, (c) => {
	const s = c.argStr(0).toLowerCase();
	const arr = c.arg(1);
	for (let i = 0; i < c.arg(2); i++) {
		const p = c.mem.readU32(arr + i * 4);
		if (p !== 0 && s.endsWith(c.str(p).toLowerCase())) return c.ret(p);
	}
	c.ret(0);
});

// "From" and "To" are directories when their attribute has FILE_ATTRIBUTE_DIRECTORY
def(SH, aw('PathRelativePathTo'), 5, (c) => {
	const from = c.argStr(1);
	const to = c.argStr(3);
	const fromDir = (c.arg(2) & 0x10) !== 0 ? from : from.slice(0, Math.max(0, from.lastIndexOf('\\')));
	const a = canonicalizePath(fromDir).replace(/\\$/, '').split('\\');
	const b = canonicalizePath(to).split('\\');
	if (a[0].toLowerCase() !== b[0].toLowerCase()) return c.ret(0);
	let i = 0;
	while (i < a.length && i < b.length && a[i].toLowerCase() === b[i].toLowerCase()) i++;
	const up = a.slice(i).map(() => '..');
	const rel = up.length === 0 ? ['.', ...b.slice(i)] : [...up, ...b.slice(i)];
	c.putStr(c.arg(0), rel.join('\\'), MAX_PATH);
	c.ok();
});

def(SH, aw('PathFindOnPath'), 2, async (c) => {
	const { s, put } = inPlace(c, 0);
	const dirs: string[] = [];
	const others = c.arg(1);
	if (others !== 0) {
		for (let i = 0; i < 64; i++) {
			const p = c.mem.readU32(others + i * 4);
			if (p === 0) break;
			dirs.push(c.str(p));
		}
	}
	dirs.push(
		c.host.currentDir,
		'C:\\Windows\\System32',
		'C:\\Windows',
		...(c.host.env.get('PATH') ?? '').split(';').filter(Boolean)
	);
	for (const d of dirs) {
		const cand = `${d.replace(/\\$/, '')}\\${s}`;
		if (await c.exists(cand)) {
			put(cand);
			return c.ok();
		}
	}
	c.ret(0);
});

// longest environment value that prefixes the path, in the order the real DLL tries them
def(SH, aw('PathUnExpandEnvStrings'), 3, (c) => {
	const s = c.argStr(0);
	const env = c.host.env;
	let best = '';
	let bestVar = '';
	for (const v of ['ALLUSERSPROFILE', 'APPDATA', 'USERPROFILE', 'ProgramFiles', 'SystemRoot', 'SystemDrive']) {
		const val = env.get(v.toUpperCase());
		if (val && val.length > best.length && s.toLowerCase().startsWith(val.toLowerCase())) {
			best = val;
			bestVar = v;
		}
	}
	if (best === '') return c.ret(0);
	const out = `%${bestVar}%${s.slice(best.length)}`;
	if (c.arg(2) <= out.length) return c.ret(0);
	c.putStr(c.arg(1), out, c.arg(2));
	c.ok();
});

def(SH, aw('PathSetDlgItemPath'), 3, async (c) => {
	await c.callHle('user32.dll', c.wide ? 'SetDlgItemTextW' : 'SetDlgItemTextA', [c.arg(0), c.arg(1), c.arg(2)]);
	c.ret(0);
});

// file URL to DOS path: file:///C:/a%20b -> C:\a b
export function pathFromFileUrl(url: string): string | null {
	const m = /^file:(\/\/\/?|\/)?(.*)$/i.exec(url);
	if (!m) return null;
	let rest = m[2];
	if (m[1] === '//' && !/^[a-zA-Z][:|]/.test(rest)) rest = `\\\\${rest}`;
	rest = rest.replace(/^([a-zA-Z])\|/, '$1:');
	try {
		rest = decodeURIComponent(rest);
	} catch {
		// malformed escapes stay as they are
	}
	return rest.replace(/\//g, '\\');
}
def(SH, aw('PathCreateFromUrl'), 4, (c) => {
	const path = pathFromFileUrl(c.argStr(0));
	if (path === null) return c.ret(E_INVALIDARG);
	const pcch = c.arg(2);
	if (pcch === 0) return c.ret(E_INVALIDARG);
	const have = c.mem.readU32(pcch);
	if (have <= path.length) {
		c.mem.writeU32(pcch, path.length + 1);
		return c.ret(E_POINTER);
	}
	c.putStr(c.arg(1), path, have);
	c.mem.writeU32(pcch, path.length);
	c.ret(S_OK);
});

// ---------------------------------------------------------------------------
// strings

def(SH, 'StrCpyW', 2, (c) => {
	const s = c.argStr(1, true);
	c.mem.writeWString(c.arg(0), s, s.length + 1);
	c.ret(c.arg(0));
});
def(SH, 'StrCatW', 2, (c) => {
	const d = c.argStr(0, true) + c.argStr(1, true);
	c.mem.writeWString(c.arg(0), d, d.length + 1);
	c.ret(c.arg(0));
});
// cchMax counts the appended characters plus the NUL
def(SH, aw('StrNCat'), 3, (c) => {
	const n = c.argI(2);
	if (n <= 0) return c.ret(c.arg(0));
	const d = c.argStr(0) + c.argStr(1).slice(0, n - 1);
	c.putStr(c.arg(0), d, d.length + 1);
	c.ret(c.arg(0));
});
def(SH, 'StrCatChainW', 4, (c) => {
	const [dst, cch, ich, src] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (dst === 0 || cch === 0) return c.ret(ich);
	const add = c.str(src, true);
	const room = cch - 1 - ich;
	const take = add.slice(0, Math.max(0, room));
	for (let i = 0; i < take.length; i++) c.mem.writeU16(dst + (ich + i) * 2, take.charCodeAt(i));
	c.mem.writeU16(dst + (ich + take.length) * 2, 0);
	c.ret(ich + take.length);
});

def(SH, aw('StrTrim'), 2, (c) => {
	const s = c.argStr(0);
	const set = c.argStr(1);
	let a = 0;
	let b = s.length;
	while (a < b && set.includes(s[a])) a++;
	while (b > a && set.includes(s[b - 1])) b--;
	if (a === 0 && b === s.length) return c.ret(0);
	c.putStr(c.arg(0), s.slice(a, b), s.length + 1);
	c.ok();
});
def(SH, aw('StrPBrk'), 2, (c) => {
	const s = c.argStr(0);
	const set = c.argStr(1);
	for (let i = 0; i < s.length; i++) if (set.includes(s[i])) return c.ret(c.arg(0) + i * unit(c));
	c.ret(0);
});
def(SH, aw('StrSpn'), 2, (c) => {
	const s = c.argStr(0);
	const set = c.argStr(1);
	let i = 0;
	while (i < s.length && set.includes(s[i])) i++;
	c.ret(i);
});
def(SH, ['StrStrNW', 'StrStrNIW'], 3, (c) => {
	const hay = c.str(c.arg(0), true, c.arg(2));
	const needle = c.argStr(1, true);
	const ci = c.fn === 'StrStrNIW';
	const i = (ci ? hay.toLowerCase() : hay).indexOf(ci ? needle.toLowerCase() : needle);
	c.ret(i < 0 || needle === '' ? 0 : c.arg(0) + i * 2);
});
def(SH, aw('ChrCmpI'), 2, (c) => {
	const a = String.fromCharCode(c.arg(0) & 0xffff).toLowerCase();
	const b = String.fromCharCode(c.arg(1) & 0xffff).toLowerCase();
	c.ret(a === b ? 0 : 1);
});
def(SH, ['IntlStrEqWorkerA', 'IntlStrEqWorkerW', 'StrIsIntlEqualA', 'StrIsIntlEqualW'], 4, (c) => {
	const n = c.argI(3);
	let a = c.argStr(1).slice(0, n);
	let b = c.argStr(2).slice(0, n);
	if (c.arg(0) === 0) {
		a = a.toLowerCase();
		b = b.toLowerCase();
	}
	c.ret(a === b ? 1 : 0);
});

// digit runs compare by value, the rest case-insensitively (Explorer sort order)
export function compareLogical(a: string, b: string): number {
	const ta = a.toLowerCase().match(/\d+|\D+/g) ?? [];
	const tb = b.toLowerCase().match(/\d+|\D+/g) ?? [];
	for (let i = 0; i < Math.min(ta.length, tb.length); i++) {
		const x = ta[i];
		const y = tb[i];
		const dx = /^\d/.test(x);
		const dy = /^\d/.test(y);
		if (dx && dy) {
			const nx = BigInt(x);
			const ny = BigInt(y);
			if (nx !== ny) return nx < ny ? -1 : 1;
		} else if (x !== y) {
			if (dx !== dy) return dx ? -1 : 1;
			return x < y ? -1 : 1;
		}
	}
	return ta.length === tb.length ? 0 : ta.length < tb.length ? -1 : 1;
}
def(SH, 'StrCmpLogicalW', 2, (c) => c.ret(compareLogical(c.argStr(0, true), c.argStr(1, true))));

def(SH, aw('StrToInt64Ex'), 3, (c) => {
	const s = c.argStr(0).trimStart();
	const hex = (c.arg(1) & 1) !== 0 && /^0x[0-9a-f]/i.test(s);
	const m = hex ? /^0x([0-9a-f]+)/i.exec(s) : /^([+-]?\d+)/.exec(s);
	if (!m) return c.ret(0);
	let v = hex ? BigInt(`0x${m[1]}`) : BigInt(m[1]);
	v = BigInt.asIntN(64, v);
	if (c.arg(2) !== 0) c.mem.writeU64(c.arg(2), BigInt.asUintN(64, v));
	c.ok();
});

// 3 significant digits, truncated: 1536 -> "1.50 KB", 123456 -> "120 KB"
export function formatByteSize(n: bigint): string {
	if (n < 1024n) return `${n} bytes`;
	const units = ['KB', 'MB', 'GB', 'TB', 'PB', 'EB'];
	let v = Number(n);
	let u = -1;
	while (v >= 1000 && u < units.length - 1) {
		v /= 1024;
		u++;
	}
	if (u < 0) {
		v /= 1024;
		u = 0;
	}
	const digits = v >= 100 ? 0 : v >= 10 ? 1 : 2;
	const f = Math.pow(10, digits);
	return `${(Math.floor(v * f) / f).toFixed(digits)} ${units[u]}`;
}
const putSize = (c: CoverageCall, text: string, buf: number, cch: number, wide: boolean): void => {
	if (buf === 0 || cch === 0) return c.ret(0);
	c.putStr(buf, text, cch, wide);
	c.ret(buf);
};
def(SH, 'StrFormatByteSizeA', 3, (c) => putSize(c, formatByteSize(BigInt(c.arg(0))), c.arg(1), c.arg(2), false));
def(SH, 'StrFormatByteSize64A', 4, (c) => putSize(c, formatByteSize(c.arg64(0)), c.arg(2), c.arg(3), false));
def(SH, 'StrFormatByteSizeW', 4, (c) => putSize(c, formatByteSize(c.arg64(0)), c.arg(2), c.arg(3), true));
def(SH, 'StrFormatByteSizeEx', 5, (c) => {
	if (c.arg(3) === 0 || c.arg(4) === 0) return c.ret(E_INVALIDARG);
	c.putStr(c.arg(3), formatByteSize(c.arg64(0)), c.arg(4), true);
	c.ret(S_OK);
});
def(SH, aw('StrFormatKBSize'), 4, (c) => {
	const kb = (c.arg64(0) + 1023n) / 1024n;
	putSize(c, `${kb.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')} KB`, c.arg(2), c.arg(3), c.wide);
});

// " 1 hr 2 min 3 sec" with the requested significant digits; each part starts with a space
export function formatTimeInterval(ms: number, digits: number): string {
	let secs = Math.floor(ms / 1000);
	const parts: Array<[number, string]> = [];
	const h = Math.floor(secs / 3600);
	secs -= h * 3600;
	const m = Math.floor(secs / 60);
	secs -= m * 60;
	if (h) parts.push([h, 'hr']);
	if (m || (h && secs)) parts.push([m, 'min']);
	if (secs || parts.length === 0) parts.push([secs, 'sec']);
	let left = Math.max(1, digits);
	let out = '';
	for (const [v, name] of parts) {
		if (left <= 0) break;
		const s = String(v);
		const keep = s.length > left ? Number(s.slice(0, left)) * Math.pow(10, s.length - left) : v;
		left -= s.length;
		out += ` ${keep} ${name}`;
	}
	return out;
}
def(SH, aw('StrFromTimeInterval'), 4, (c) => {
	const text = formatTimeInterval(c.arg(2), c.argI(3));
	if (c.arg(0) !== 0 && c.arg(1) > 0) c.putStr(c.arg(0), text, c.arg(1));
	c.ret(text.length);
});

// STRRET: uType STRRET_WSTR 0 (pOleStr), STRRET_OFFSET 1 (into the PIDL), STRRET_CSTR 2 (cStr[260])
def(SH, 'StrRetToBSTR', 3, async (c) => {
	const sr = c.arg(0);
	if (sr === 0 || c.arg(2) === 0) return c.ret(E_INVALIDARG);
	const type = c.mem.readU32(sr);
	const text =
		type === 0
			? c.str(c.mem.readU32(sr + 4), true)
			: type === 1
				? c.str(c.arg(1) + c.mem.readU32(sr + 4), false)
				: c.str(sr + 4, false, 260);
	const tmp = c.allocStr(text, true);
	const bstr = await c.callHle('oleaut32.dll', 'SysAllocString', [tmp]);
	c.mem.heapFree(tmp);
	c.mem.writeU32(c.arg(2), bstr);
	c.ret(bstr !== 0 ? S_OK : 0x8007_000e);
});

// ---------------------------------------------------------------------------
// URLs

const URL_UNESCAPE_INPLACE = 0x0010_0000;
const URL_DONT_UNESCAPE_EXTRA_INFO = 0x0200_0000;

// writes an HRESULT-style result into (out, pcch): E_POINTER and the size with the NUL when it does not fit
const putUrl = (c: CoverageCall, text: string, out: number, pcch: number, okCode = S_OK): void => {
	if (pcch === 0) return c.ret(E_INVALIDARG);
	const have = c.mem.readU32(pcch);
	if (out === 0 || have <= text.length) {
		c.mem.writeU32(pcch, text.length + 1);
		return c.ret(E_POINTER);
	}
	c.putStr(out, text, have);
	c.mem.writeU32(pcch, text.length);
	c.ret(okCode);
};

export function urlUnescape(s: string, stopAtExtra: boolean): string {
	let end = s.length;
	if (stopAtExtra) {
		const q = s.search(/[?#]/);
		if (q >= 0) end = q;
	}
	const head = s.slice(0, end).replace(/%([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
	return head + s.slice(end);
}
def(SH, 'UrlUnescapeA', 4, (c) => {
	const flags = c.arg(3);
	const text = urlUnescape(c.argStr(0), (flags & URL_DONT_UNESCAPE_EXTRA_INFO) !== 0);
	if (flags & URL_UNESCAPE_INPLACE) {
		c.putStr(c.arg(0), text, text.length + 1);
		return c.ret(S_OK);
	}
	putUrl(c, text, c.arg(1), c.arg(2));
});

// URL_ESCAPE_SPACES_ONLY 0x04000000, URL_ESCAPE_PERCENT 0x00001000, URL_ESCAPE_SEGMENT_ONLY 0x00002000
export function urlEscape(s: string, flags: number): string {
	const spacesOnly = (flags & 0x0400_0000) !== 0;
	const segment = (flags & 0x2000) !== 0;
	let stop = s.length;
	if (!segment) {
		const q = s.search(/[?#]/);
		if (q >= 0) stop = q;
	}
	let out = '';
	for (let i = 0; i < s.length; i++) {
		const ch = s[i];
		const code = ch.charCodeAt(0);
		if (i >= stop) {
			out += ch;
			continue;
		}
		const unsafe = spacesOnly
			? ch === ' '
			: code <= 0x20 ||
				code >= 0x7f ||
				'"<>\\^`{|}'.includes(ch) ||
				(segment && ch === '/') ||
				(ch === '%' && (flags & 0x1000) !== 0);
		out += unsafe ? `%${code.toString(16).toUpperCase().padStart(2, '0')}` : ch;
	}
	return out;
}
def(SH, aw('UrlEscape'), 4, (c) => putUrl(c, urlEscape(c.argStr(0), c.arg(3)), c.arg(1), c.arg(2)));

const hasScheme = (s: string): boolean => /^[a-zA-Z][a-zA-Z0-9+.-]+:/.test(s) && !/^[a-zA-Z]:[\\/]/.test(s);

export function fileUrlFromPath(path: string): string {
	if (path.startsWith('\\\\')) return `file:${urlEscape(path.replace(/\\/g, '/'), 0x0400_0000)}`;
	return `file:///${urlEscape(path.replace(/\\/g, '/'), 0x0400_0000)}`;
}
def(SH, aw('UrlCreateFromPath'), 4, (c) => {
	const path = c.argStr(0);
	if (hasScheme(path)) return putUrl(c, path, c.arg(1), c.arg(2), S_FALSE);
	putUrl(c, fileUrlFromPath(path), c.arg(1), c.arg(2));
});

// URL_APPLY_DEFAULT 1, URL_APPLY_GUESSSCHEME 2, URL_APPLY_GUESSFILE 4, URL_APPLY_FORCEAPPLY 8
def(SH, aw('UrlApplyScheme'), 4, (c) => {
	const s = c.argStr(0);
	const flags = c.arg(3);
	if (hasScheme(s) && (flags & 8) === 0) return c.ret(S_FALSE);
	let out: string | null = null;
	if (flags & 4 && (/^[a-zA-Z]:[\\/]/.test(s) || s.startsWith('\\\\'))) out = fileUrlFromPath(s);
	else if (flags & 2 && /^www\./i.test(s)) out = `http://${s}`;
	else if (flags & 2 && /^ftp\./i.test(s)) out = `ftp://${s}`;
	else if (flags & 2 && /^gopher\./i.test(s)) out = `gopher://${s}`;
	else if (flags & 1) out = `http://${s}`;
	if (out === null) return c.ret(S_FALSE);
	putUrl(c, out, c.arg(1), c.arg(2));
});

export function canonicalizeUrl(s: string, flags: number): string {
	if (/^[a-zA-Z]:[\\/]/.test(s) || s.startsWith('\\\\')) return fileUrlFromPath(s);
	const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):(.*)$/s.exec(s);
	if (!m) return (flags & 0x0800_0000) === 0 ? urlEscape(s, 0x0400_0000) : s;
	const scheme = m[1].toLowerCase();
	let rest = m[2];
	if (/^(http|https|ftp)$/.test(scheme)) {
		rest = rest.replace(/\\/g, '/');
		const hm = /^\/\/([^/?#]*)(.*)$/s.exec(rest);
		if (hm) {
			let path = hm[2] || '/';
			const q = path.search(/[?#]/);
			const tail = q >= 0 ? path.slice(q) : '';
			const segs: string[] = [];
			for (const seg of (q >= 0 ? path.slice(0, q) : path).split('/')) {
				if (seg === '.') continue;
				if (seg === '..') segs.pop();
				else segs.push(seg);
			}
			path = segs.join('/') || '/';
			if (!path.startsWith('/')) path = `/${path}`;
			rest = `//${hm[1].toLowerCase()}${path}${tail}`;
		}
	}
	// URL_DONT_ESCAPE_EXTRA_INFO 0x02000000 is the default for the unsafe characters
	if ((flags & 0x0800_0000) === 0) rest = urlEscape(rest, 0x0400_0000);
	return `${scheme}:${rest}`;
}
def(SH, aw('UrlCanonicalize'), 4, (c) => putUrl(c, canonicalizeUrl(c.argStr(0), c.arg(3)), c.arg(1), c.arg(2)));

def(SH, aw('UrlCombine'), 5, (c) => {
	const base = c.argStr(0);
	const rel = c.argStr(1);
	let out: string;
	try {
		out = hasScheme(rel) ? rel : new URL(rel, base).href;
	} catch {
		out = rel;
	}
	putUrl(c, out, c.arg(2), c.arg(3));
});

// URLIS_URL 0, OPAQUE 1, NOHISTORY 2, FILEURL 3, APPLIABLE 4, DIRECTORY 5, HASQUERY 6
export function urlIs(s: string, kind: number): boolean {
	const scheme = (/^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(s)?.[1] ?? '').toLowerCase();
	switch (kind) {
		case 0:
			return hasScheme(s);
		case 1:
			return ['mailto', 'news', 'javascript', 'vbscript', 'about', 'shell'].includes(scheme);
		case 2:
			return ['javascript', 'vbscript', 'about', 'mailto', 'shell'].includes(scheme);
		case 3:
			return scheme === 'file';
		case 4:
			return !hasScheme(s);
		case 5:
			return s.endsWith('/') || s.endsWith('\\');
		case 6:
			return s.includes('?');
		default:
			return false;
	}
}
def(SH, aw('UrlIs'), 2, (c) => c.ret(urlIs(c.argStr(0), c.arg(1)) ? 1 : 0));
def(SH, aw('UrlIsNoHistory'), 1, (c) => c.ret(urlIs(c.argStr(0), 2) ? 1 : 0));
def(SH, aw('UrlIsOpaque'), 1, (c) => c.ret(urlIs(c.argStr(0), 1) ? 1 : 0));

def(SH, aw('UrlGetLocation'), 1, (c) => {
	const s = c.argStr(0);
	const i = s.indexOf('#');
	c.ret(i < 0 ? 0 : c.arg(0) + i * unit(c));
});

// URL_PART_SCHEME 1, HOSTNAME 2, USERNAME 3, PASSWORD 4, PORT 5, QUERY 6; URL_PARTFLAG_KEEPSCHEME 1
export function urlPart(s: string, part: number, keepScheme: boolean): string | null {
	const m =
		/^([a-zA-Z][a-zA-Z0-9+.-]*):(?:\/\/(?:([^:@/]*)(?::([^@/]*))?@)?([^:/?#]*)(?::(\d+))?)?([^?#]*)(\?[^#]*)?/.exec(
			s
		);
	if (!m) return null;
	const v = [null, m[1], m[4], m[2], m[3], m[5], m[7]?.slice(1)][part];
	if (v === undefined || v === null) return part === 6 ? '' : null;
	return keepScheme && part !== 1 ? `${m[1]}:${v}` : v;
}
def(SH, aw('UrlGetPart'), 5, (c) => {
	const v = urlPart(c.argStr(0), c.arg(3), (c.arg(4) & 1) !== 0);
	if (v === null) return c.ret(E_INVALIDARG);
	putUrl(c, v, c.arg(1), c.arg(2));
});

def(SH, aw('UrlCompare'), 3, (c) => {
	let a = c.argStr(0);
	let b = c.argStr(1);
	if (c.arg(2) !== 0) {
		a = a.replace(/\/$/, '');
		b = b.replace(/\/$/, '');
	}
	c.ret(a < b ? -1 : a > b ? 1 : 0);
});

// a stable 32-bit hash of the lower-cased URL spread over the output bytes
def(SH, aw('UrlHash'), 3, (c) => {
	const s = c.argStr(0).toLowerCase();
	const out = c.arg(1);
	const n = c.arg(2);
	if (out === 0 || n === 0 || n > 256) return c.ret(E_INVALIDARG);
	for (let k = 0; k < n; k++) {
		let h = (k * 0x9e37_79b9) >>> 0;
		for (let i = 0; i < s.length; i++) h = (Math.imul(h ^ s.charCodeAt(i), 0x0100_0193) >>> 0) ^ k;
		c.mem.writeU8(out + k, h & 0xff);
	}
	c.ret(S_OK);
});

// ---------------------------------------------------------------------------
// registry helpers over advapi32

const regFn = (c: CoverageCall, stem: string): string => `${stem}${c.wide ? 'W' : 'A'}`;

// REG_EXPAND_SZ comes back expanded as REG_SZ, as SHQueryValueEx documents
def(SH, aw('SHQueryValueEx'), 6, async (c) => {
	const [hkey, name, , pType, pData, pcb] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4), c.arg(5)];
	const typeBuf = c.scratch(4);
	const r = await c.callHle('advapi32.dll', regFn(c, 'RegQueryValueEx'), [hkey, name, 0, typeBuf, pData, pcb]);
	const type = c.mem.readU32(typeBuf);
	c.mem.heapFree(typeBuf);
	if (r === ERROR_SUCCESS && type === REG_EXPAND_SZ && pData !== 0 && pcb !== 0) {
		const expanded = expandEnvironment(c.host.env, c.str(pData));
		const need = (expanded.length + 1) * unit(c);
		const have = c.mem.readU32(pcb);
		c.mem.writeU32(pcb, need);
		if (pType !== 0) c.mem.writeU32(pType, REG_SZ);
		if (have < need) return c.ret(ERROR_MORE_DATA);
		c.putStr(pData, expanded, expanded.length + 1);
		return c.ret(ERROR_SUCCESS);
	}
	if (pType !== 0) c.mem.writeU32(pType, type === REG_EXPAND_SZ ? REG_SZ : type);
	c.ret(r);
});

def(SH, aw('SHQueryInfoKey'), 5, async (c) => {
	c.ret(
		await c.callHle('advapi32.dll', regFn(c, 'RegQueryInfoKey'), [
			c.arg(0),
			0,
			0,
			0,
			c.arg(1),
			c.arg(2),
			0,
			c.arg(3),
			c.arg(4),
			0,
			0,
			0,
		])
	);
});
def(SH, aw('SHEnumKeyEx'), 4, async (c) => {
	c.ret(
		await c.callHle('advapi32.dll', regFn(c, 'RegEnumKeyEx'), [c.arg(0), c.arg(1), c.arg(2), c.arg(3), 0, 0, 0, 0])
	);
});
def(SH, aw('SHEnumValue'), 7, async (c) => {
	c.ret(
		await c.callHle('advapi32.dll', regFn(c, 'RegEnumValue'), [
			c.arg(0),
			c.arg(1),
			c.arg(2),
			c.arg(3),
			0,
			c.arg(4),
			c.arg(5),
			c.arg(6),
		])
	);
});

// opens hkey\sub; returns the handle or 0
const openKey = async (c: CoverageCall, hkey: number, sub: number, create = false): Promise<number> => {
	const out = c.scratch(4);
	const r = create
		? await c.callHle('advapi32.dll', regFn(c, 'RegCreateKeyEx'), [hkey, sub, 0, 0, 0, KEY_ALL_ACCESS, 0, out, 0])
		: await c.callHle('advapi32.dll', regFn(c, 'RegOpenKeyEx'), [hkey, sub, 0, KEY_ALL_ACCESS, out]);
	const h = r === ERROR_SUCCESS ? c.mem.readU32(out) : 0;
	c.mem.heapFree(out);
	return h;
};
const closeKey = (c: CoverageCall, h: number): Promise<number> => c.callHle('advapi32.dll', 'RegCloseKey', [h]);

const keyCounts = async (c: CoverageCall, h: number): Promise<{ subkeys: number; values: number }> => {
	const b = c.scratch(8);
	await c.callHle('advapi32.dll', regFn(c, 'RegQueryInfoKey'), [h, 0, 0, 0, b, 0, 0, b + 4, 0, 0, 0, 0]);
	const r = { subkeys: c.mem.readU32(b), values: c.mem.readU32(b + 4) };
	c.mem.heapFree(b);
	return r;
};

def(SH, aw('SHDeleteEmptyKey'), 2, async (c) => {
	const h = await openKey(c, c.arg(0), c.arg(1));
	if (h === 0) return c.ret(ERROR_FILE_NOT_FOUND);
	const n = await keyCounts(c, h);
	await closeKey(c, h);
	if (n.subkeys !== 0 || n.values !== 0) return c.ret(5); // ERROR_ACCESS_DENIED, as the real call reports a non-empty key
	c.ret(await c.callHle('advapi32.dll', regFn(c, 'RegDeleteKey'), [c.arg(0), c.arg(1)]));
});
def(SH, aw('SHDeleteOrphanKey'), 2, async (c) => {
	const h = await openKey(c, c.arg(0), c.arg(1));
	if (h === 0) return c.ret(ERROR_FILE_NOT_FOUND);
	const n = await keyCounts(c, h);
	const cb = c.scratch(4);
	const hasDefault =
		(await c.callHle('advapi32.dll', regFn(c, 'RegQueryValueEx'), [h, 0, 0, 0, 0, cb])) === ERROR_SUCCESS;
	c.mem.heapFree(cb);
	await closeKey(c, h);
	if (n.subkeys !== 0 || hasDefault) return c.ret(ERROR_SUCCESS);
	c.ret(await c.callHle('advapi32.dll', regFn(c, 'RegDeleteKey'), [c.arg(0), c.arg(1)]));
});
def(SH, 'SHRegDuplicateHKey', 1, async (c) => {
	const empty = c.allocStr('', true);
	const out = c.scratch(4);
	const r = await c.callHle('advapi32.dll', 'RegOpenKeyExW', [c.arg(0), empty, 0, KEY_ALL_ACCESS, out]);
	c.ret(r === ERROR_SUCCESS ? c.mem.readU32(out) : 0);
	c.mem.heapFree(out);
	c.mem.heapFree(empty);
});

// SHRegGetPath expands REG_EXPAND_SZ into a MAX_PATH buffer
def(SH, aw('SHRegGetPath'), 5, async (c) => {
	const cb = c.scratch(4);
	c.mem.writeU32(cb, MAX_PATH * unit(c));
	const type = c.scratch(4);
	const r = await c.callHle('shlwapi.dll', regFn(c, 'SHGetValue'), [
		c.arg(0),
		c.arg(1),
		c.arg(2),
		type,
		c.arg(3),
		cb,
	]);
	c.mem.heapFree(cb);
	c.mem.heapFree(type);
	if (r === ERROR_SUCCESS) c.putStr(c.arg(3), expandEnvironment(c.host.env, c.str(c.arg(3))), MAX_PATH);
	c.ret(r);
});
def(SH, aw('SHRegSetPath'), 5, async (c) => {
	const s = c.argStr(3);
	c.ret(
		await c.callHle('shlwapi.dll', regFn(c, 'SHSetValue'), [
			c.arg(0),
			c.arg(1),
			c.arg(2),
			REG_SZ,
			c.arg(3),
			(s.length + 1) * unit(c),
		])
	);
});

// user-specific keys: a pair of HKCU and HKLM handles under one USKEY
interface UsKey {
	hkcu: number;
	hklm: number;
}
const usKeys = new Map<number, UsKey>();
let nextUsKey = 0x6a20_0000;

def(SH, aw('SHRegOpenUSKey'), 5, async (c) => {
	const [path, , rel, ph, ignoreHkcu] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	if (ph === 0) return c.ret(ERROR_INVALID_PARAMETER);
	const parent = rel !== 0 ? usKeys.get(rel) : undefined;
	const hkcu = ignoreHkcu ? 0 : await openKey(c, parent?.hkcu || HKEY_CURRENT_USER, path);
	const hklm = await openKey(c, parent?.hklm || HKEY_LOCAL_MACHINE, path);
	if (hkcu === 0 && hklm === 0) {
		c.mem.writeU32(ph, 0);
		return c.ret(ERROR_FILE_NOT_FOUND);
	}
	const h = (nextUsKey += 4) >>> 0;
	usKeys.set(h, { hkcu, hklm });
	c.mem.writeU32(ph, h);
	c.ret(ERROR_SUCCESS);
});
// SHREGSET_HKCU 1, FORCE_HKCU 2, HKLM 4, FORCE_HKLM 8
def(SH, aw('SHRegCreateUSKey'), 5, async (c) => {
	const [path, , rel, ph, flags] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	if (ph === 0) return c.ret(ERROR_INVALID_PARAMETER);
	const parent = rel !== 0 ? usKeys.get(rel) : undefined;
	const hkcu = flags & 3 ? await openKey(c, parent?.hkcu || HKEY_CURRENT_USER, path, true) : 0;
	const hklm = flags & 12 ? await openKey(c, parent?.hklm || HKEY_LOCAL_MACHINE, path, true) : 0;
	if (hkcu === 0 && hklm === 0) return c.ret(ERROR_FILE_NOT_FOUND);
	const h = (nextUsKey += 4) >>> 0;
	usKeys.set(h, { hkcu, hklm });
	c.mem.writeU32(ph, h);
	c.ret(ERROR_SUCCESS);
});
def(SH, 'SHRegCloseUSKey', 1, async (c) => {
	const k = usKeys.get(c.arg(0));
	if (!k) return c.ret(ERROR_INVALID_PARAMETER);
	if (k.hkcu) await closeKey(c, k.hkcu);
	if (k.hklm) await closeKey(c, k.hklm);
	usKeys.delete(c.arg(0));
	c.ret(ERROR_SUCCESS);
});
def(SH, aw('SHRegQueryUSValue'), 8, async (c) => {
	const [h, name, pType, pData, pcb, ignoreHkcu, pDefault, cbDefault] = [
		c.arg(0),
		c.arg(1),
		c.arg(2),
		c.arg(3),
		c.arg(4),
		c.arg(5),
		c.arg(6),
		c.arg(7),
	];
	const k = usKeys.get(h);
	const have = pcb !== 0 ? c.mem.readU32(pcb) : 0;
	for (const key of k ? [ignoreHkcu ? 0 : k.hkcu, k.hklm] : []) {
		if (key === 0) continue;
		if (pcb !== 0) c.mem.writeU32(pcb, have);
		const r = await c.callHle('advapi32.dll', regFn(c, 'RegQueryValueEx'), [key, name, 0, pType, pData, pcb]);
		if (r === ERROR_SUCCESS || r === ERROR_MORE_DATA) return c.ret(r);
	}
	if (pDefault !== 0 && cbDefault !== 0 && pData !== 0 && have >= cbDefault) {
		c.mem.copyBlock(pData, pDefault, cbDefault);
		if (pcb !== 0) c.mem.writeU32(pcb, cbDefault);
		if (pType !== 0) c.mem.writeU32(pType, REG_SZ);
		return c.ret(ERROR_SUCCESS);
	}
	c.ret(ERROR_FILE_NOT_FOUND);
});
def(SH, aw('SHRegWriteUSValue'), 6, async (c) => {
	const k = usKeys.get(c.arg(0));
	if (!k) return c.ret(ERROR_INVALID_PARAMETER);
	const flags = c.arg(5);
	let r = ERROR_SUCCESS;
	for (const key of [flags & 3 ? k.hkcu : 0, flags & 12 ? k.hklm : 0]) {
		if (key === 0) continue;
		r = await c.callHle('advapi32.dll', regFn(c, 'RegSetValueEx'), [
			key,
			c.arg(1),
			0,
			c.arg(2),
			c.arg(3),
			c.arg(4),
		]);
	}
	c.ret(r);
});
def(SH, aw('SHRegSetUSValue'), 6, async (c) => {
	const flags = c.arg(5) || 1;
	let r = ERROR_FILE_NOT_FOUND;
	for (const root of [flags & 3 ? HKEY_CURRENT_USER : 0, flags & 12 ? HKEY_LOCAL_MACHINE : 0]) {
		if (root === 0) continue;
		const key = await openKey(c, root, c.arg(0), true);
		if (key === 0) continue;
		r = await c.callHle('advapi32.dll', regFn(c, 'RegSetValueEx'), [
			key,
			c.arg(1),
			0,
			c.arg(2),
			c.arg(3),
			c.arg(4),
		]);
		await closeKey(c, key);
	}
	c.ret(r);
});
// SHREGDEL_HKCU 1, SHREGDEL_HKLM 0x10, SHREGDEL_BOTH 0x11, SHREGDEL_DEFAULT 0 (HKCU, else HKLM)
def(SH, aw('SHRegDeleteUSValue'), 3, async (c) => {
	const k = usKeys.get(c.arg(0));
	if (!k) return c.ret(ERROR_INVALID_PARAMETER);
	const flags = c.arg(2);
	let r = ERROR_FILE_NOT_FOUND;
	if ((flags === 0 || flags & 1) && k.hkcu)
		r = await c.callHle('advapi32.dll', regFn(c, 'RegDeleteValue'), [k.hkcu, c.arg(1)]);
	if (((flags === 0 && r !== ERROR_SUCCESS) || flags & 0x10) && k.hklm)
		r = await c.callHle('advapi32.dll', regFn(c, 'RegDeleteValue'), [k.hklm, c.arg(1)]);
	c.ret(r);
});
const usKeyFor = (c: CoverageCall, flags: number): number => {
	const k = usKeys.get(c.arg(0));
	if (!k) return 0;
	// SHREGENUM_HKCU 1, SHREGENUM_HKLM 0x10; DEFAULT and BOTH start with HKCU
	return flags === 0x10 ? k.hklm : k.hkcu || k.hklm;
};
def(SH, aw('SHRegEnumUSValue'), 8, async (c) => {
	const key = usKeyFor(c, c.arg(7));
	if (key === 0) return c.ret(ERROR_INVALID_PARAMETER);
	c.ret(
		await c.callHle('advapi32.dll', regFn(c, 'RegEnumValue'), [
			key,
			c.arg(1),
			c.arg(2),
			c.arg(3),
			0,
			c.arg(4),
			c.arg(5),
			c.arg(6),
		])
	);
});
def(SH, aw('SHRegEnumUSKey'), 5, async (c) => {
	const key = usKeyFor(c, c.arg(4));
	if (key === 0) return c.ret(ERROR_INVALID_PARAMETER);
	c.ret(await c.callHle('advapi32.dll', regFn(c, 'RegEnumKeyEx'), [key, c.arg(1), c.arg(2), c.arg(3), 0, 0, 0, 0]));
});
def(SH, aw('SHRegQueryInfoUSKey'), 6, async (c) => {
	const key = usKeyFor(c, c.arg(5));
	if (key === 0) return c.ret(ERROR_INVALID_PARAMETER);
	c.ret(
		await c.callHle('advapi32.dll', regFn(c, 'RegQueryInfoKey'), [
			key,
			0,
			0,
			0,
			c.arg(1),
			c.arg(2),
			0,
			c.arg(3),
			c.arg(4),
			0,
			0,
			0,
		])
	);
});
def(SH, 'SHRegisterValidateTemplate', 2, (c) => c.ret(S_OK));

// ---------------------------------------------------------------------------
// associations and shell helpers

const DANGEROUS = new Set([
	'.ade',
	'.adp',
	'.app',
	'.asp',
	'.bas',
	'.bat',
	'.cer',
	'.chm',
	'.cmd',
	'.com',
	'.cpl',
	'.crt',
	'.csh',
	'.exe',
	'.fxp',
	'.hlp',
	'.hta',
	'.inf',
	'.ins',
	'.isp',
	'.js',
	'.jse',
	'.ksh',
	'.lnk',
	'.mda',
	'.mdb',
	'.mde',
	'.mdt',
	'.mdw',
	'.mdz',
	'.msc',
	'.msi',
	'.msp',
	'.mst',
	'.ops',
	'.pcd',
	'.pif',
	'.prf',
	'.prg',
	'.reg',
	'.scf',
	'.scr',
	'.sct',
	'.shb',
	'.shs',
	'.tmp',
	'.url',
	'.vb',
	'.vbe',
	'.vbs',
	'.vsmacros',
	'.vss',
	'.vst',
	'.vsw',
	'.ws',
	'.wsc',
	'.wsf',
	'.wsh',
]);
def(SH, 'AssocIsDangerous', 1, (c) => {
	const s = c.argStr(0, true).toLowerCase();
	c.ret(DANGEROUS.has(s.startsWith('.') ? s : s.slice(pathExtIndex(s))) ? 1 : 0);
});

// PERCEIVED_TYPE_TEXT 1, IMAGE 2, AUDIO 3, VIDEO 4, COMPRESSED 5, DOCUMENT 6, SYSTEM 7, APPLICATION 8
const PERCEIVED: Record<string, number> = {
	'.txt': 1,
	'.log': 1,
	'.ini': 1,
	'.inf': 1,
	'.csv': 1,
	'.bmp': 2,
	'.gif': 2,
	'.jpg': 2,
	'.jpeg': 2,
	'.png': 2,
	'.tif': 2,
	'.tiff': 2,
	'.ico': 2,
	'.wmf': 2,
	'.emf': 2,
	'.wav': 3,
	'.mid': 3,
	'.midi': 3,
	'.mp3': 3,
	'.wma': 3,
	'.au': 3,
	'.aif': 3,
	'.snd': 3,
	'.avi': 4,
	'.mpg': 4,
	'.mpeg': 4,
	'.wmv': 4,
	'.asf': 4,
	'.mov': 4,
	'.mp4': 4,
	'.zip': 5,
	'.cab': 5,
	'.gz': 5,
	'.tar': 5,
	'.doc': 6,
	'.rtf': 6,
	'.wri': 6,
	'.pdf': 6,
	'.htm': 6,
	'.html': 6,
	'.dll': 7,
	'.sys': 7,
	'.drv': 7,
	'.exe': 8,
	'.com': 8,
	'.bat': 8,
	'.cmd': 8,
	'.scr': 8,
};
def(SH, 'AssocGetPerceivedType', 4, (c) => {
	const ext = c.argStr(0, true).toLowerCase();
	const t = PERCEIVED[ext] ?? 0;
	if (c.arg(1) !== 0) c.mem.writeU32(c.arg(1), t);
	if (c.arg(2) !== 0) c.mem.writeU32(c.arg(2), 4); // PERCEIVEDFLAG_HARDCODED
	if (c.arg(3) !== 0) c.mem.writeU32(c.arg(3), 0);
	c.ret(t === 0 ? 0x8007_0483 : S_OK);
});
// no association lookups by key here: HRESULT_FROM_WIN32(ERROR_NO_ASSOCIATION)
def(SH, aw('AssocQueryStringByKey'), 6, (c) => c.ret(0x8007_0483));

def(SH, 'SHSkipJunction', 2, (c) => c.ret(0));
def(SH, '_SHGetInstanceExplorer@4', 1, (c) => {
	if (c.arg(0) !== 0) c.mem.writeU32(c.arg(0), 0);
	c.ret(E_FAIL);
});
def(SH, 'SHCreateShellPalette', 1, async (c) => {
	c.ret(await c.callHle('gdi32.dll', 'GetStockObject', [15])); // DEFAULT_PALETTE
});
def(SH, 'GetMenuPosFromID', 2, async (c) => {
	const n = await c.callHle('user32.dll', 'GetMenuItemCount', [c.arg(0)]);
	for (let i = 0; i < (n | 0); i++) {
		if ((await c.callHle('user32.dll', 'GetMenuItemID', [c.arg(0), i])) === c.arg(1)) return c.ret(i);
	}
	c.ret(-1);
});

defConst(SH, 'SHGetInverseCMAP', 2, E_FAIL);

// DLLVERSIONINFO of the shlwapi each era ships (Internet Explorer 4.01 on
// Windows 95 and NT 4.0)
const SHLWAPI_VERSION: Record<string, [number, number, number]> = {
	win95: [4, 71, 1712],
	winnt4: [4, 71, 1712],
	win98: [4, 72, 3110],
	winme: [5, 50, 4134],
	win2k: [5, 0, 3700],
	winxp: [6, 0, 2600],
	win7: [6, 1, 7600],
	win81: [6, 3, 9600],
	win10: [6, 3, 19041],
	win11: [6, 3, 22000],
};
def(SH, 'DllGetVersion', 1, (c) => {
	const p = c.arg(0);
	if (p === 0 || c.mem.readU32(p) < 20) return c.ret(E_INVALIDARG);
	const [major, minor, build] = SHLWAPI_VERSION[c.host.compatProfile] ?? SHLWAPI_VERSION.winxp;
	c.mem.writeU32(p + 4, major);
	c.mem.writeU32(p + 8, minor);
	c.mem.writeU32(p + 12, build);
	c.mem.writeU32(p + 16, /^win(95|98|me)$/.test(c.host.compatProfile) ? 1 : 2); // DLLVER_PLATFORM_WINDOWS / _NT
	c.ret(S_OK);
});
