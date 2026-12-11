// setupapi.dll exports without another handler in the Win32 HLE, plus the
// cfgmgr32 calls setupapi re-exports.
//
// - INF files: a parser (setupapiInf.ts) over files read from the guest file
//   system, with INFCONTEXT { Inf, CurrentInf, Section, Line } as four DWORDs,
//   appended INFs, [Strings] and directory id substitution, and
//   SetupInstallFromInfSection for AddReg, DelReg, CopyFiles and DelFiles.
// - device information sets hold the elements a caller creates; the machine
//   has no Plug and Play devices of its own, so class enumerations are empty.
//   Install parameters, class install parameters, registry and device
//   properties round-trip. Driver lists are built from INF [Manufacturer]
//   sections.
// - class names, GUIDs and descriptions for the standard setup classes, and
//   class keys under HKLM\SYSTEM\CurrentControlSet\Control\Class.
// - file queues perform their copies, renames and deletes on commit and report
//   each one to the queue callback.
// - the configuration manager tree has only its root devnode, HTREE\ROOT\0.

import { CoverageCall, def, readGuid, writeGuid } from './apiCoverageCore';
import { InfFile, decodeInf, lineKey, INF_STYLE_OLDNT, INF_STYLE_WIN4 } from './setupapiInf';
import type { InfLine } from './setupapiInf';

const SA = 'setupapi.dll';
const CFG = 'cfgmgr32.dll';
const aw = (stem: string): string[] => [`${stem}A`, `${stem}W`];

const INVALID_HANDLE_VALUE = 0xffff_ffff;
const ERROR_FILE_NOT_FOUND = 2;
const ERROR_PATH_NOT_FOUND = 3;
const ERROR_ACCESS_DENIED = 5;
const ERROR_INVALID_HANDLE = 6;
const ERROR_NOT_ENOUGH_MEMORY = 8;
const ERROR_INVALID_DATA = 13;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_INSUFFICIENT_BUFFER = 122;
const ERROR_NO_MORE_ITEMS = 259;
const ERROR_NOT_FOUND = 1168;
const ERROR_INVALID_USER_BUFFER = 1784;
const ERROR_INVALID_FLAGS = 1004;
const ERROR_CANCELLED = 1223;
const TRUST_E_NOSIGNATURE = 0x800b_0100;
const SE = 0xe000_0000;
const ERROR_WRONG_INF_STYLE = SE | 0x100;
const ERROR_SECTION_NOT_FOUND = SE | 0x101;
const ERROR_LINE_NOT_FOUND = SE | 0x102;
const ERROR_NO_ASSOCIATED_CLASS = SE | 0x200;
const ERROR_CLASS_MISMATCH = SE | 0x201;
const ERROR_NO_DRIVER_SELECTED = SE | 0x203;
const ERROR_KEY_DOES_NOT_EXIST = SE | 0x204;
const ERROR_INVALID_DEVINST_NAME = SE | 0x205;
const ERROR_INVALID_CLASS = SE | 0x206;
const ERROR_DEVINST_ALREADY_EXISTS = SE | 0x207;
const ERROR_DEVINFO_NOT_REGISTERED = SE | 0x208;
const ERROR_INVALID_REG_PROPERTY = SE | 0x209;
const ERROR_NO_SUCH_DEVINST = SE | 0x20b;
const ERROR_NO_DEVICE_SELECTED = SE | 0x211;
const ERROR_NO_CLASSINSTALL_PARAMS = SE | 0x215;
const ERROR_INVALID_MACHINENAME = SE | 0x220;
const ERROR_NO_SUCH_DEVICE_INTERFACE = SE | 0x225;
const ERROR_NO_COMPAT_DRIVERS = SE | 0x228;
const ERROR_NO_DEVICE_ICON = SE | 0x229;

// ---------------------------------------------------------------------------
// helpers

// the RequiredSize / ReturnBuffer convention of setupapi string getters
function retText(c: CoverageCall, buf: number, size: number, reqPtr: number, text: string, wide = c.wide): void {
	const need = text.length + 1;
	if (reqPtr !== 0) c.mem.writeU32(reqPtr, need);
	if (buf === 0) {
		if (size !== 0) return c.fail(ERROR_INVALID_USER_BUFFER);
		return c.ok();
	}
	if (size < need) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	c.putStr(buf, text, need, wide);
	c.ok();
}

// a multi-sz: each string NUL-terminated, then one more NUL
function retMultiSz(c: CoverageCall, buf: number, size: number, reqPtr: number, items: string[], wide = c.wide): void {
	const text = items.map((s) => `${s}\0`).join('');
	const need = text.length + 1;
	if (reqPtr !== 0) c.mem.writeU32(reqPtr, need);
	if (buf === 0) return size !== 0 ? c.fail(ERROR_INVALID_USER_BUFFER) : c.ok();
	if (size < need) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	writeChars(c, buf, `${text}\0`, wide);
	c.ok();
}

function writeChars(c: CoverageCall, p: number, text: string, wide: boolean): void {
	for (let i = 0; i < text.length; i++) {
		if (wide) c.mem.writeU16(p + i * 2, text.charCodeAt(i));
		else c.mem.writeU8(p + i, text.charCodeAt(i) & 0xff);
	}
}

function readMultiSz(c: CoverageCall, p: number, maxBytes: number, wide: boolean): string[] {
	const out: string[] = [];
	const step = wide ? 2 : 1;
	let cur = '';
	for (let off = 0; off + step <= maxBytes; off += step) {
		const ch = wide ? c.mem.readU16(p + off) : c.mem.readU8(p + off);
		if (ch === 0) {
			if (cur === '') break;
			out.push(cur);
			cur = '';
		} else cur += String.fromCharCode(ch);
	}
	if (cur !== '') out.push(cur);
	return out;
}

function windir(c: CoverageCall): string {
	return (c.host.env.get('WINDIR') ?? c.host.env.get('SystemRoot') ?? 'C:\\Windows').replace(/\\$/, '');
}

// setup directory ids used in INF %nn% tokens and DestinationDirs
function dirid(c: CoverageCall, id: number, infDir: string): string | null {
	const w = windir(c);
	const sys = `${w}\\System32`;
	const drive = w.slice(0, 2);
	const pf = c.host.env.get('ProgramFiles') ?? `${drive}\\Program Files`;
	switch (id) {
		case 1:
			return infDir;
		case 10:
		case 25:
			return w;
		case 11:
			return sys;
		case 12:
			return `${sys}\\drivers`;
		case 17:
			return `${w}\\inf`;
		case 18:
			return `${w}\\help`;
		case 20:
			return `${w}\\Fonts`;
		case 21:
			return `${sys}\\viewers`;
		case 23:
			return `${sys}\\spool\\drivers\\color`;
		case 24:
		case 30:
		case 54:
			return `${drive}\\`;
		case 50:
			return `${w}\\system`;
		case 51:
			return `${sys}\\spool`;
		case 52:
			return `${sys}\\spool\\drivers`;
		case 53:
			return c.host.env.get('USERPROFILE') ?? `${drive}\\Documents and Settings\\User`;
		case 55:
			return `${sys}\\spool\\prtprocs`;
		case 16422:
			return pf;
		case 16427:
			return `${pf}\\Common Files`;
		default:
			return null;
	}
}

const dirOf = (p: string): string => p.slice(0, Math.max(0, p.lastIndexOf('\\'))) || p;
const baseOf = (p: string): string => p.slice(p.lastIndexOf('\\') + 1);

async function readGuestFile(c: CoverageCall, winPath: string): Promise<Uint8Array | null> {
	try {
		return await c.host.kernel.fs.readFileBytes(c.winToPosix(winPath));
	} catch {
		return null;
	}
}

// ---------------------------------------------------------------------------
// INF handles: HINF is a guest heap block so that the value is unique and
// non-null; each opened or appended file gets its own block for CurrentInf

interface InfHandle {
	handle: number;
	files: number[];
}

const infHandles = new Map<number, InfHandle>();
const infFiles = new Map<number, InfFile>();

async function locateInf(c: CoverageCall, name: string): Promise<string | null> {
	if (name.includes('\\') || name.includes('/') || /^[a-zA-Z]:/.test(name)) {
		const full = c.fullPath(name);
		return (await c.exists(full)) ? full : null;
	}
	for (const dir of [`${windir(c)}\\inf`, `${windir(c)}\\System32`, c.host.currentDir || 'C:\\']) {
		const p = `${dir.replace(/\\$/, '')}\\${name}`;
		if (await c.exists(p)) return p;
	}
	return null;
}

async function loadInf(c: CoverageCall, name: string): Promise<{ inf: InfFile } | { err: number }> {
	const path = await locateInf(c, name);
	if (path === null) return { err: ERROR_FILE_NOT_FOUND };
	const bytes = await readGuestFile(c, path);
	if (bytes === null) return { err: ERROR_FILE_NOT_FOUND };
	const inf = new InfFile(path, decodeInf(bytes));
	const infDir = dirOf(path);
	inf.dirids = (id) => dirid(c, id, infDir);
	return { inf };
}

function registerFile(c: CoverageCall, inf: InfFile): number {
	const id = c.mem.heapAlloc(8, true);
	infFiles.set(id, inf);
	return id;
}

export function openInfHandle(c: CoverageCall, inf: InfFile): number {
	const handle = c.mem.heapAlloc(16, true);
	infHandles.set(handle, { handle, files: [registerFile(c, inf)] });
	return handle;
}

// SetupOpenInfFile(FileName, InfClass, InfStyle, ErrorLine)
def(SA, aw('SetupOpenInfFile'), 4, async (c) => {
	const name = c.argStr(0);
	const cls = c.argStr(1);
	const style = c.arg(2);
	const errLine = c.arg(3);
	if (errLine !== 0) c.mem.writeU32(errLine, 0);
	if (name === '') return c.fail(ERROR_INVALID_PARAMETER, INVALID_HANDLE_VALUE);
	const r = await loadInf(c, name);
	if ('err' in r) return c.fail(r.err, INVALID_HANDLE_VALUE);
	const inf = r.inf;
	// a Windows 4 style request needs a [Version] signature; legacy style takes any file
	const want = style & (INF_STYLE_OLDNT | INF_STYLE_WIN4);
	if (want === INF_STYLE_WIN4 && inf.style !== INF_STYLE_WIN4)
		return c.fail(ERROR_WRONG_INF_STYLE, INVALID_HANDLE_VALUE);
	if (cls !== '' && (inf.versionValue('Class') ?? '').toLowerCase() !== cls.toLowerCase())
		return c.fail(ERROR_CLASS_MISMATCH, INVALID_HANDLE_VALUE);
	c.ret(openInfHandle(c, inf));
});

def(SA, 'SetupOpenMasterInf', 0, async (c) => {
	const r = await loadInf(c, 'layout.inf');
	if ('err' in r) return c.fail(r.err, INVALID_HANDLE_VALUE);
	c.ret(openInfHandle(c, r.inf));
});

// SetupOpenAppendInfFile(FileName, InfHandle, ErrorLine): a null name appends
// the files named by LayoutFile in the [Version] section of the first INF
def(SA, aw('SetupOpenAppendInfFile'), 3, async (c) => {
	const h = infHandles.get(c.arg(1));
	if (c.arg(2) !== 0) c.mem.writeU32(c.arg(2), 0);
	if (!h) return c.fail(ERROR_INVALID_HANDLE);
	let names: string[];
	if (c.arg(0) !== 0) names = [c.argStr(0)];
	else {
		const first = infFiles.get(h.files[0]) as InfFile;
		const line = first.section('Version')?.lines.find((l) => lineKey(l)?.toLowerCase() === 'layoutfile');
		if (!line) return c.fail(ERROR_LINE_NOT_FOUND);
		names = line.fields.map((f) => first.subst(f)).filter((f) => f !== '');
	}
	for (const n of names) {
		const r = await loadInf(c, n);
		if ('err' in r) return c.fail(r.err);
		h.files.push(registerFile(c, r.inf));
	}
	c.ok();
});

def(SA, 'SetupCloseInfFile', 1, (c) => {
	const h = infHandles.get(c.arg(0));
	if (h) {
		for (const f of h.files) {
			infFiles.delete(f);
			c.mem.heapFree(f);
		}
		infHandles.delete(h.handle);
		c.mem.heapFree(h.handle);
	}
	c.ret(0);
});

// ---------------------------------------------------------------------------
// INFCONTEXT

interface Ctx {
	h: InfHandle;
	fileId: number;
	inf: InfFile;
	section: number;
	line: number;
}

function readCtx(c: CoverageCall, p: number): Ctx | null {
	if (p === 0) return null;
	const h = infHandles.get(c.mem.readU32(p));
	const fileId = c.mem.readU32(p + 4);
	const inf = infFiles.get(fileId);
	if (!h || !inf) return null;
	return { h, fileId, inf, section: c.mem.readU32(p + 8), line: c.mem.readU32(p + 12) };
}

function writeCtx(c: CoverageCall, p: number, x: Ctx): void {
	if (p === 0) return;
	c.mem.writeU32(p, x.h.handle);
	c.mem.writeU32(p + 4, x.fileId);
	c.mem.writeU32(p + 8, x.section);
	c.mem.writeU32(p + 12, x.line);
}

function ctxLine(x: Ctx): InfLine | null {
	return x.inf.sections[x.section]?.lines[x.line] ?? null;
}

const keyMatches = (line: InfLine, key: string | null, inf: InfFile): boolean => {
	if (key === null) return true;
	const k = lineKey(line);
	return k !== null && inf.subst(k).toLowerCase() === key.toLowerCase();
};

// first matching line at or after (file, line) in the named section, moving on
// through the appended files
function seek(
	h: InfHandle,
	section: string,
	key: string | null,
	fromFile: number,
	fromLine: number
): Ctx | 'nosection' | 'noline' {
	let sawSection = false;
	for (let fi = fromFile; fi < h.files.length; fi++) {
		const inf = infFiles.get(h.files[fi]) as InfFile;
		const si = inf.sectionIndex(section);
		if (si < 0) continue;
		sawSection = true;
		const lines = inf.sections[si].lines;
		for (let li = fi === fromFile ? fromLine : 0; li < lines.length; li++) {
			if (keyMatches(lines[li], key, inf)) return { h, fileId: h.files[fi], inf, section: si, line: li };
		}
	}
	return sawSection ? 'noline' : 'nosection';
}

function sectionExists(h: InfHandle, section: string): boolean {
	return h.files.some((f) => (infFiles.get(f) as InfFile).sectionIndex(section) >= 0);
}

// SetupFindFirstLine(InfHandle, Section, Key, Context)
def(SA, aw('SetupFindFirstLine'), 4, (c) => {
	const h = infHandles.get(c.arg(0));
	if (!h) return c.fail(ERROR_INVALID_HANDLE);
	const r = seek(h, c.argStr(1), c.arg(2) === 0 ? null : c.argStr(2), 0, 0);
	if (r === 'nosection') return c.fail(ERROR_SECTION_NOT_FOUND);
	if (r === 'noline') return c.fail(ERROR_LINE_NOT_FOUND);
	writeCtx(c, c.arg(3), r);
	c.ok();
});

function findNext(c: CoverageCall, ctxIn: number, key: string | null, ctxOut: number): void {
	const x = readCtx(c, ctxIn);
	if (!x) return c.fail(ERROR_INVALID_PARAMETER);
	const name = x.inf.sections[x.section]?.name;
	if (name === undefined) return c.fail(ERROR_INVALID_PARAMETER);
	const fi = x.h.files.indexOf(x.fileId);
	const r = seek(x.h, name, key, fi, x.line + 1);
	if (typeof r === 'string') return c.fail(ERROR_LINE_NOT_FOUND);
	writeCtx(c, ctxOut, r);
	c.ok();
}

// SetupFindNextLine(ContextIn, ContextOut)
def(SA, 'SetupFindNextLine', 2, (c) => findNext(c, c.arg(0), null, c.arg(1)));
// SetupFindNextMatchLine(ContextIn, Key, ContextOut)
def(SA, aw('SetupFindNextMatchLine'), 3, (c) => findNext(c, c.arg(0), c.arg(1) === 0 ? null : c.argStr(1), c.arg(2)));

// SetupGetLineCount(InfHandle, Section): -1 when no file has the section
def(SA, aw('SetupGetLineCount'), 2, (c) => {
	const h = infHandles.get(c.arg(0));
	if (!h) return c.fail(ERROR_INVALID_HANDLE, 0xffff_ffff);
	const name = c.argStr(1);
	let n = 0;
	let found = false;
	for (const f of h.files) {
		const s = (infFiles.get(f) as InfFile).section(name);
		if (s) {
			found = true;
			n += s.lines.length;
		}
	}
	if (!found) return c.fail(ERROR_SECTION_NOT_FOUND, 0xffff_ffff);
	c.ret(n);
});

// SetupGetLineByIndex(InfHandle, Section, Index, Context)
def(SA, aw('SetupGetLineByIndex'), 4, (c) => {
	const h = infHandles.get(c.arg(0));
	if (!h) return c.fail(ERROR_INVALID_HANDLE);
	const name = c.argStr(1);
	let idx = c.arg(2);
	for (const f of h.files) {
		const inf = infFiles.get(f) as InfFile;
		const si = inf.sectionIndex(name);
		if (si < 0) continue;
		const n = inf.sections[si].lines.length;
		if (idx < n) {
			writeCtx(c, c.arg(3), { h, fileId: f, inf, section: si, line: idx });
			return c.ok();
		}
		idx -= n;
	}
	c.fail(sectionExists(h, name) ? ERROR_LINE_NOT_FOUND : ERROR_SECTION_NOT_FOUND);
});

// SetupGetFieldCount(Context): fields after the key
def(SA, 'SetupGetFieldCount', 1, (c) => {
	const x = readCtx(c, c.arg(0));
	const line = x ? ctxLine(x) : null;
	if (!line) return c.fail(ERROR_INVALID_PARAMETER);
	c.ret(line.fields.length);
});

function ctxField(c: CoverageCall, ctx: number, index: number): string | null {
	const x = readCtx(c, ctx);
	const line = x ? ctxLine(x) : null;
	if (!x || !line) return null;
	return x.inf.field(line, index);
}

// SetupGetStringField(Context, FieldIndex, ReturnBuffer, ReturnBufferSize, RequiredSize)
def(SA, aw('SetupGetStringField'), 5, (c) => {
	const f = ctxField(c, c.arg(0), c.arg(1));
	if (f === null) return c.fail(ERROR_INVALID_PARAMETER);
	retText(c, c.arg(2), c.arg(3), c.arg(4), f);
});

// SetupGetMultiSzField(Context, FieldIndex, ReturnBuffer, ReturnBufferSize, RequiredSize)
def(SA, aw('SetupGetMultiSzField'), 5, (c) => {
	const x = readCtx(c, c.arg(0));
	const line = x ? ctxLine(x) : null;
	const index = c.arg(1);
	if (!x || !line || index === 0 || index > line.fields.length) return c.fail(ERROR_INVALID_PARAMETER);
	const items = line.fields
		.slice(index - 1)
		.map((f) => x.inf.subst(f))
		.filter((s) => s !== '');
	retMultiSz(c, c.arg(2), c.arg(3), c.arg(4), items);
});

export function parseInfInt(s: string): number | null {
	const t = s.trim();
	if (/^[-+]?0x[0-9a-f]+$/i.test(t)) return parseInt(t, 16) | 0;
	if (/^[-+]?\d+$/.test(t)) return parseInt(t, 10) | 0;
	return null;
}

// SetupGetIntField(Context, FieldIndex, IntegerValue)
def(SA, 'SetupGetIntField', 3, (c) => {
	const f = ctxField(c, c.arg(0), c.arg(1));
	if (f === null) return c.fail(ERROR_INVALID_PARAMETER);
	const v = parseInfInt(f);
	if (v === null) return c.fail(ERROR_INVALID_DATA);
	if (c.arg(2) !== 0) c.mem.writeU32(c.arg(2), v >>> 0);
	c.ok();
});

// SetupGetBinaryField(Context, FieldIndex, ReturnBuffer, ReturnBufferSize, RequiredSize):
// each field from FieldIndex on is one hex byte
def(SA, 'SetupGetBinaryField', 5, (c) => {
	const x = readCtx(c, c.arg(0));
	const line = x ? ctxLine(x) : null;
	const index = c.arg(1);
	if (!x || !line || index === 0 || index > line.fields.length) return c.fail(ERROR_INVALID_PARAMETER);
	const bytes: number[] = [];
	for (const f of line.fields.slice(index - 1)) {
		const t = x.inf.subst(f).trim();
		if (!/^[0-9a-f]{1,2}$/i.test(t)) return c.fail(ERROR_INVALID_DATA);
		bytes.push(parseInt(t, 16));
	}
	if (c.arg(4) !== 0) c.mem.writeU32(c.arg(4), bytes.length);
	if (c.arg(2) === 0) return c.ok();
	if (c.arg(3) < bytes.length) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	c.mem.writeBytes(c.arg(2), new Uint8Array(bytes));
	c.ok();
});

// pSetupGetField(Context, FieldIndex): a pointer to the field text, owned by
// the INF, so it is cached per field
const fieldCache = new Map<string, number>();
def(SA, 'pSetupGetField', 2, (c) => {
	const x = readCtx(c, c.arg(0));
	const line = x ? ctxLine(x) : null;
	if (!x || !line) return c.fail(ERROR_INVALID_PARAMETER);
	const f = x.inf.field(line, c.arg(1));
	if (f === null) return c.fail(ERROR_INVALID_PARAMETER);
	const k = `${x.fileId}:${x.section}:${x.line}:${c.arg(1)}`;
	let p = fieldCache.get(k);
	if (p === undefined) {
		p = c.allocStr(f, true);
		fieldCache.set(k, p);
	}
	c.ret(p);
});

// SetupGetLineText(Context, InfHandle, Section, Key, ReturnBuffer, ReturnBufferSize, RequiredSize):
// the fields after the key joined with commas
def(SA, aw('SetupGetLineText'), 7, (c) => {
	let x: Ctx | null;
	if (c.arg(0) !== 0) x = readCtx(c, c.arg(0));
	else {
		const h = infHandles.get(c.arg(1));
		if (!h) return c.fail(ERROR_INVALID_HANDLE);
		const r = seek(h, c.argStr(2), c.arg(3) === 0 ? null : c.argStr(3), 0, 0);
		if (r === 'nosection') return c.fail(ERROR_SECTION_NOT_FOUND);
		if (r === 'noline') return c.fail(ERROR_LINE_NOT_FOUND);
		x = r;
	}
	const line = x ? ctxLine(x) : null;
	if (!x || !line) return c.fail(ERROR_INVALID_PARAMETER);
	const inf = x.inf;
	retText(c, c.arg(4), c.arg(5), c.arg(6), line.fields.map((f) => inf.subst(f)).join(','));
});

// ---------------------------------------------------------------------------
// SP_INF_INFORMATION { InfStyle, InfCount, VersionData[] }. VersionData is
// opaque to callers: per INF a pair of offsets (file name, then the [Version]
// section as key\0value\0 pairs), followed by the strings, all UTF-16.

function buildInfInformation(infs: InfFile[]): Uint8Array {
	const chunks: string[] = [];
	for (const inf of infs) {
		chunks.push(`${inf.path}\0`);
		const v = inf.section('Version');
		const pairs = (v?.lines ?? [])
			.filter((l) => l.key !== null)
			.map((l) => `${l.key}\0${l.fields.map((f) => inf.subst(f)).join(',')}\0`)
			.join('');
		chunks.push(`${pairs}\0`);
	}
	const head = 8 + infs.length * 8;
	let size = head;
	const offsets: number[] = [];
	for (const ch of chunks) {
		offsets.push(size);
		size += ch.length * 2;
	}
	const out = new Uint8Array(size);
	const dv = new DataView(out.buffer);
	dv.setUint32(0, infs.length === 1 ? infs[0].style : INF_STYLE_WIN4, true);
	dv.setUint32(4, infs.length, true);
	offsets.forEach((o, i) => dv.setUint32(8 + i * 4, o, true));
	chunks.forEach((ch, i) => {
		for (let j = 0; j < ch.length; j++) dv.setUint16(offsets[i] + j * 2, ch.charCodeAt(j), true);
	});
	return out;
}

function readInfoString(c: CoverageCall, info: number, index: number, which: 0 | 1): string[] | null {
	const count = c.mem.readU32(info + 4);
	if (index >= count) return null;
	const off = c.mem.readU32(info + 8 + (index * 2 + which) * 4);
	if (which === 0) return [c.mem.readWString(info + off, 1024)];
	return readMultiSz(c, info + off, 1 << 16, true);
}

// SetupGetInfInformation(InfSpec, SearchControl, ReturnBuffer, ReturnBufferSize, RequiredSize)
def(SA, aw('SetupGetInfInformation'), 5, async (c) => {
	const INFINFO_INF_SPEC_IS_HINF = 1;
	let infs: InfFile[];
	if (c.arg(1) === INFINFO_INF_SPEC_IS_HINF) {
		const h = infHandles.get(c.arg(0));
		if (!h) return c.fail(ERROR_INVALID_HANDLE);
		infs = h.files.map((f) => infFiles.get(f) as InfFile);
	} else {
		const r = await loadInf(c, c.argStr(0));
		if ('err' in r) return c.fail(r.err);
		infs = [r.inf];
	}
	const data = buildInfInformation(infs);
	if (c.arg(4) !== 0) c.mem.writeU32(c.arg(4), data.length);
	if (c.arg(2) === 0) return c.ok();
	if (c.arg(3) < data.length) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	c.mem.writeBytes(c.arg(2), data);
	c.ok();
});

// SetupQueryInfVersionInformation(InfInformation, InfIndex, Key, ReturnBuffer, ReturnBufferSize, RequiredSize):
// a null key lists every key name as a multi-sz
def(SA, aw('SetupQueryInfVersionInformation'), 6, (c) => {
	const pairs = c.arg(0) === 0 ? null : readInfoString(c, c.arg(0), c.arg(1), 1);
	if (pairs === null) return c.fail(ERROR_INVALID_PARAMETER);
	const keys = pairs.filter((_, i) => i % 2 === 0);
	if (c.arg(2) === 0) return retMultiSz(c, c.arg(3), c.arg(4), c.arg(5), keys);
	const want = c.argStr(2).toLowerCase();
	const i = keys.findIndex((k) => k.toLowerCase() === want);
	if (i < 0) return c.fail(ERROR_INVALID_DATA);
	retText(c, c.arg(3), c.arg(4), c.arg(5), pairs[i * 2 + 1] ?? '');
});

// SetupQueryInfFileInformation(InfInformation, InfIndex, ReturnBuffer, ReturnBufferSize, RequiredSize)
def(SA, aw('SetupQueryInfFileInformation'), 5, (c) => {
	const name = c.arg(0) === 0 ? null : readInfoString(c, c.arg(0), c.arg(1), 0);
	if (name === null) return c.fail(ERROR_INVALID_PARAMETER);
	retText(c, c.arg(2), c.arg(3), c.arg(4), name[0]);
});

// no INF carries a catalog signature here
def(SA, 'SetupVerifyInfFileW', 3, async (c) => {
	const path = await locateInf(c, c.argStr(0));
	c.fail(path === null ? ERROR_FILE_NOT_FOUND : TRUST_E_NOSIGNATURE);
});

// XP has no driver store
def(SA, 'SetupGetInfDriverStoreLocationW', 6, (c) => c.fail(ERROR_NOT_FOUND));

// SetupDiGetActualSectionToInstall(InfHandle, InfSectionName, InfSectionWithExt,
// InfSectionWithExtSize, RequiredSize, Extension): the most specific of
// .NTx86, .NT and the bare name that the INF has
def(SA, aw('SetupDiGetActualSectionToInstall'), 6, (c) => {
	const h = infHandles.get(c.arg(0));
	if (!h) return c.fail(ERROR_INVALID_HANDLE);
	const name = c.argStr(1);
	const pick = actualSection(h, name);
	const [buf, size, req, ext] = [c.arg(2), c.arg(3), c.arg(4), c.arg(5)];
	// Extension points at the '.' inside the returned buffer, or is NULL
	if (ext !== 0 && buf !== 0 && size > pick.length) {
		c.mem.writeU32(ext, pick.length > name.length ? buf + name.length * (c.wide ? 2 : 1) : 0);
	}
	retText(c, buf, size, req, pick);
});

export function actualSectionName(has: (n: string) => boolean, name: string): string {
	for (const suffix of ['.NTx86', '.NT']) if (has(name + suffix)) return name + suffix;
	return name;
}

function actualSection(h: InfHandle, name: string): string {
	return actualSectionName((n) => sectionExists(h, n), name);
}

// ---------------------------------------------------------------------------
// setup classes

interface SetupClass {
	name: string;
	guid: string;
	desc: string;
}

const CLASSES: SetupClass[] = [
	['Battery', '{72631E54-78A4-11D0-BCF7-00AA00B7B32A}', 'Batteries'],
	['Bluetooth', '{E0CBF06C-CD8B-4647-BB8A-263B43F0F974}', 'Bluetooth Radios'],
	['CDROM', '{4D36E965-E325-11CE-BFC1-08002BE10318}', 'DVD/CD-ROM drives'],
	['DiskDrive', '{4D36E967-E325-11CE-BFC1-08002BE10318}', 'Disk drives'],
	['Display', '{4D36E968-E325-11CE-BFC1-08002BE10318}', 'Display adapters'],
	['fdc', '{4D36E969-E325-11CE-BFC1-08002BE10318}', 'Floppy disk controllers'],
	['FloppyDisk', '{4D36E980-E325-11CE-BFC1-08002BE10318}', 'Floppy disk drives'],
	['hdc', '{4D36E96A-E325-11CE-BFC1-08002BE10318}', 'IDE ATA/ATAPI controllers'],
	['HIDClass', '{745A17A0-74D3-11D0-B6FE-00A0C90F57DA}', 'Human Interface Devices'],
	['Image', '{6BDD1FC6-810F-11D0-BEC7-08002BE2092F}', 'Imaging devices'],
	['Keyboard', '{4D36E96B-E325-11CE-BFC1-08002BE10318}', 'Keyboards'],
	['LegacyDriver', '{8ECC055D-047F-11D1-A537-0000F8753ED1}', 'Non-Plug and Play Drivers'],
	['Media', '{4D36E96C-E325-11CE-BFC1-08002BE10318}', 'Sound, video and game controllers'],
	['Modem', '{4D36E96D-E325-11CE-BFC1-08002BE10318}', 'Modems'],
	['Monitor', '{4D36E96E-E325-11CE-BFC1-08002BE10318}', 'Monitors'],
	['Mouse', '{4D36E96F-E325-11CE-BFC1-08002BE10318}', 'Mice and other pointing devices'],
	['Net', '{4D36E972-E325-11CE-BFC1-08002BE10318}', 'Network adapters'],
	['Ports', '{4D36E978-E325-11CE-BFC1-08002BE10318}', 'Ports (COM & LPT)'],
	['Printer', '{4D36E979-E325-11CE-BFC1-08002BE10318}', 'Printers'],
	['Processor', '{50127DC3-0F36-415E-A6CC-4CB3BE910B65}', 'Processors'],
	['SCSIAdapter', '{4D36E97B-E325-11CE-BFC1-08002BE10318}', 'SCSI and RAID controllers'],
	['SmartCardReader', '{50DD5230-BA8A-11D1-BF5D-0000F805F530}', 'Smart card readers'],
	['System', '{4D36E97D-E325-11CE-BFC1-08002BE10318}', 'System devices'],
	['Unknown', '{4D36E97E-E325-11CE-BFC1-08002BE10318}', 'Other devices'],
	['USB', '{36FC9E60-C465-11CF-8056-444553540000}', 'Universal Serial Bus controllers'],
	['Volume', '{71A27CDD-812A-11D0-BEC7-08002BE2092F}', 'Storage volumes'],
].map(([name, guid, desc]) => ({ name, guid, desc }));

// classes added by SetupDiInstallClass
const installedClasses: SetupClass[] = [];
const allClasses = (): SetupClass[] => [...CLASSES, ...installedClasses];
const NULL_GUID = '{00000000-0000-0000-0000-000000000000}';

function classByGuid(guid: string): SetupClass | undefined {
	const g = guid.toUpperCase();
	return allClasses().find((k) => k.guid === g);
}

export function classGuidsFromName(name: string): string[] {
	const n = name.toLowerCase();
	return allClasses()
		.filter((k) => k.name.toLowerCase() === n)
		.map((k) => k.guid);
}

const guidArg = (c: CoverageCall, i: number): string | null => (c.arg(i) === 0 ? null : readGuid(c.mem, c.arg(i)));

// remote machines are not reachable: a non-empty MachineName fails
function remoteMachine(c: CoverageCall, i: number): boolean {
	return c.arg(i) !== 0 && c.argStr(i) !== '';
}

// SetupDiClassNameFromGuid(ClassGuid, ClassName, ClassNameSize, RequiredSize[, MachineName, Reserved])
for (const [fns, argc] of [
	[aw('SetupDiClassNameFromGuid'), 4],
	[aw('SetupDiClassNameFromGuidEx'), 6],
] as const) {
	def(SA, fns, argc, (c) => {
		if (argc === 6 && remoteMachine(c, 4)) return c.fail(ERROR_INVALID_MACHINENAME);
		const g = guidArg(c, 0);
		if (g === null) return c.fail(ERROR_INVALID_PARAMETER);
		const k = classByGuid(g);
		if (!k) return c.fail(ERROR_INVALID_CLASS);
		retText(c, c.arg(1), c.arg(2), c.arg(3), k.name);
	});
}

// SetupDiClassGuidsFromName(ClassName, ClassGuidList, ClassGuidListSize, RequiredSize[, MachineName, Reserved])
for (const [fns, argc] of [
	[aw('SetupDiClassGuidsFromName'), 4],
	[aw('SetupDiClassGuidsFromNameEx'), 6],
] as const) {
	def(SA, fns, argc, (c) => {
		if (argc === 6 && remoteMachine(c, 4)) return c.fail(ERROR_INVALID_MACHINENAME);
		if (c.arg(0) === 0) return c.fail(ERROR_INVALID_PARAMETER);
		const guids = classGuidsFromName(c.argStr(0));
		if (c.arg(3) !== 0) c.mem.writeU32(c.arg(3), guids.length);
		const room = c.arg(1) === 0 ? 0 : c.arg(2);
		guids.slice(0, room).forEach((g, i) => writeGuid(c.mem, c.arg(1) + i * 16, g));
		if (room < guids.length) return c.fail(ERROR_INSUFFICIENT_BUFFER);
		c.ok();
	});
}

// SetupDiGetClassDescription(ClassGuid, ClassDescription, ClassDescriptionSize, RequiredSize[, MachineName, Reserved])
for (const [fns, argc] of [
	[aw('SetupDiGetClassDescription'), 4],
	[aw('SetupDiGetClassDescriptionEx'), 6],
] as const) {
	def(SA, fns, argc, (c) => {
		if (argc === 6 && remoteMachine(c, 4)) return c.fail(ERROR_INVALID_MACHINENAME);
		const g = guidArg(c, 0);
		const k = g === null ? undefined : classByGuid(g);
		if (!k) return c.fail(ERROR_INVALID_CLASS);
		retText(c, c.arg(1), c.arg(2), c.arg(3), k.desc);
	});
}

// SetupDiBuildClassInfoList(Flags, ClassGuidList, ClassGuidListSize, RequiredSize[, MachineName, Reserved])
const DIBCI_NODISPLAYCLASS = 2;
for (const [fns, argc] of [
	['SetupDiBuildClassInfoList', 4],
	[aw('SetupDiBuildClassInfoListEx'), 6],
] as const) {
	def(SA, fns, argc, (c) => {
		if (argc === 6 && remoteMachine(c, 4)) return c.fail(ERROR_INVALID_MACHINENAME);
		// NoDisplayClass is set on the legacy driver class only
		const list = allClasses().filter((k) => !(c.arg(0) & DIBCI_NODISPLAYCLASS) || k.name !== 'LegacyDriver');
		if (c.arg(3) !== 0) c.mem.writeU32(c.arg(3), list.length);
		const room = c.arg(1) === 0 ? 0 : c.arg(2);
		list.slice(0, room).forEach((k, i) => writeGuid(c.mem, c.arg(1) + i * 16, k.guid));
		if (room < list.length) return c.fail(ERROR_INSUFFICIENT_BUFFER);
		c.ok();
	});
}

// SetupDiGetINFClass(InfName, ClassGuid, ClassName, ClassNameSize, RequiredSize)
def(SA, aw('SetupDiGetINFClass'), 5, async (c) => {
	const r = await loadInf(c, c.argStr(0));
	if ('err' in r) return c.fail(r.err);
	const guidText = r.inf.versionValue('ClassGUID');
	let name = r.inf.versionValue('Class');
	if (guidText === null && name === null) return c.fail(ERROR_NO_ASSOCIATED_CLASS);
	let guid = guidText ?? classGuidsFromName(name as string)[0] ?? NULL_GUID;
	if (name === null) name = classByGuid(guid)?.name ?? '';
	if (c.arg(1) !== 0 && !writeGuid(c.mem, c.arg(1), guid)) guid = NULL_GUID;
	retText(c, c.arg(2), c.arg(3), c.arg(4), name);
});

// ---------------------------------------------------------------------------
// registry helpers over the advapi32 HLE

const HKEY_CLASSES_ROOT = 0x8000_0000;
const HKEY_CURRENT_USER = 0x8000_0001;
const HKEY_LOCAL_MACHINE = 0x8000_0002;
const HKEY_USERS = 0x8000_0003;
const KEY_ALL_ACCESS = 0xf_003f;
const REG_SZ = 1;
const REG_EXPAND_SZ = 2;
const REG_BINARY = 3;
const REG_DWORD = 4;
const REG_MULTI_SZ = 7;
const REG_NONE = 0;
const CCS = 'SYSTEM\\CurrentControlSet';

async function regKey(
	c: CoverageCall,
	root: number,
	sub: string,
	sam: number,
	create: boolean
): Promise<{ hkey: number } | { err: number }> {
	const out = c.scratch(8);
	const p = c.allocStr(sub, true);
	try {
		const r = create
			? await c.callHle('advapi32.dll', 'RegCreateKeyExW', [
					root,
					p,
					0,
					0,
					0,
					sam || KEY_ALL_ACCESS,
					0,
					out,
					out + 4,
				])
			: await c.callHle('advapi32.dll', 'RegOpenKeyExW', [root, p, 0, sam || KEY_ALL_ACCESS, out]);
		return r === 0 ? { hkey: c.mem.readU32(out) } : { err: r };
	} finally {
		c.mem.heapFree(p);
		c.mem.heapFree(out);
	}
}

async function regSet(
	c: CoverageCall,
	hkey: number,
	name: string | null,
	type: number,
	data: Uint8Array
): Promise<number> {
	const p = name === null ? 0 : c.allocStr(name, true);
	const d = c.scratch(data.length);
	c.mem.writeBytes(d, data);
	try {
		return await c.callHle('advapi32.dll', 'RegSetValueExW', [hkey, p, 0, type, d, data.length]);
	} finally {
		if (p !== 0) c.mem.heapFree(p);
		c.mem.heapFree(d);
	}
}

const regClose = (c: CoverageCall, hkey: number): Promise<number> => c.callHle('advapi32.dll', 'RegCloseKey', [hkey]);

async function regDeleteTree(c: CoverageCall, root: number, sub: string): Promise<number> {
	const p = c.allocStr(sub, true);
	try {
		return await c.callHle('advapi32.dll', 'RegDeleteKeyW', [root, p]);
	} finally {
		c.mem.heapFree(p);
	}
}

export function wideBytes(s: string): Uint8Array {
	const out = new Uint8Array((s.length + 1) * 2);
	for (let i = 0; i < s.length; i++) {
		out[i * 2] = s.charCodeAt(i) & 0xff;
		out[i * 2 + 1] = s.charCodeAt(i) >> 8;
	}
	return out;
}

function multiSzBytes(items: string[]): Uint8Array {
	return wideBytes(items.map((s) => `${s}\0`).join(''));
}

// SetupDiOpenClassRegKeyEx(ClassGuid, samDesired, Flags, MachineName, Reserved):
// the standard class keys exist on every installation, so they are created on
// first use; an unknown class has no key
const DIOCR_INSTALLER = 1;
const DIOCR_INTERFACE = 2;
async function openClassKey(c: CoverageCall, guid: string | null, sam: number, flags: number): Promise<void> {
	if (flags !== DIOCR_INSTALLER && flags !== DIOCR_INTERFACE)
		return c.fail(ERROR_INVALID_FLAGS, INVALID_HANDLE_VALUE);
	const base = flags === DIOCR_INTERFACE ? `${CCS}\\Control\\DeviceClasses` : `${CCS}\\Control\\Class`;
	const known = guid === null || (flags === DIOCR_INSTALLER && classByGuid(guid) !== undefined);
	const sub = guid === null ? base : `${base}\\${guid.toUpperCase()}`;
	const r = await regKey(c, HKEY_LOCAL_MACHINE, sub, sam, known);
	if ('err' in r) return c.fail(ERROR_INVALID_CLASS, INVALID_HANDLE_VALUE);
	if (known && guid !== null) {
		const k = classByGuid(guid) as SetupClass;
		await regSet(c, r.hkey, 'Class', REG_SZ, wideBytes(k.name));
		await regSet(c, r.hkey, null, REG_SZ, wideBytes(k.desc));
	}
	c.ret(r.hkey);
}

def(SA, 'SetupDiOpenClassRegKey', 2, (c) => openClassKey(c, guidArg(c, 0), c.arg(1), DIOCR_INSTALLER));
def(SA, aw('SetupDiOpenClassRegKeyEx'), 5, (c) => {
	if (remoteMachine(c, 3)) return c.fail(ERROR_INVALID_MACHINENAME, INVALID_HANDLE_VALUE);
	return openClassKey(c, guidArg(c, 0), c.arg(1), c.arg(2));
});

// SetupDiInstallClass(hwndParent, InfFileName, Flags, FileQueue): registers the
// class named in the INF [Version] section
def(SA, aw('SetupDiInstallClass'), 4, async (c) => {
	const r = await loadInf(c, c.argStr(1));
	if ('err' in r) return c.fail(r.err);
	const guid = r.inf.versionValue('ClassGUID')?.toUpperCase();
	const name = r.inf.versionValue('Class');
	if (!guid || !name) return c.fail(ERROR_NO_ASSOCIATED_CLASS);
	if (!classByGuid(guid)) installedClasses.push({ name, guid, desc: name });
	const k = await regKey(c, HKEY_LOCAL_MACHINE, `${CCS}\\Control\\Class\\${guid}`, 0, true);
	if ('err' in k) return c.fail(k.err);
	await regSet(c, k.hkey, 'Class', REG_SZ, wideBytes(name));
	await regClose(c, k.hkey);
	c.ok();
});

// ---------------------------------------------------------------------------
// device information sets

interface StoredValue {
	type: number;
	data: Uint8Array;
}

interface InstallParams {
	flags: number;
	flagsEx: number;
	hwndParent: number;
	msgHandler: number;
	msgContext: number;
	fileQueue: number;
	driverPath: string;
}

interface DrvInfo {
	reserved: number;
	type: number;
	desc: string;
	mfg: string;
	provider: string;
	date: bigint;
	version: bigint;
	infPath: string;
	section: string;
	hardwareId: string;
	compatIds: string[];
	rank: number;
	installFlags: number;
	privateData: number;
}

interface DevElem {
	devInst: number;
	id: string;
	classGuid: string;
	props: Map<number, StoredValue>;
	devProps: Map<string, StoredValue>;
	params: InstallParams;
	classParams: Uint8Array | null;
	registered: boolean;
	drivers: Map<number, DrvInfo[]>;
	selectedDriver: DrvInfo | null;
	driverKey: string | null;
}

interface DevSet {
	handle: number;
	classGuid: string | null;
	elems: DevElem[];
	params: InstallParams;
	classParams: Uint8Array | null;
	selected: DevElem | null;
	drivers: Map<number, DrvInfo[]>;
	selectedDriver: DrvInfo | null;
}

const devSets = new Map<number, DevSet>();
// devices registered with SetupDiRegisterDeviceInfo, by upper-case instance id
const registeredDevices = new Map<string, DevElem>();
let nextDevSet = 0x5344_0010;
let nextDevInst = 0x100;
let nextDrvReserved = 1;
const driverKeyCounters = new Map<string, number>();

const newParams = (): InstallParams => ({
	flags: 0,
	flagsEx: 0,
	hwndParent: 0,
	msgHandler: 0,
	msgContext: 0,
	fileQueue: 0,
	driverPath: '',
});

function newSet(classGuid: string | null, handle = 0): DevSet {
	const h = handle || nextDevSet;
	if (!handle) nextDevSet += 4;
	const s: DevSet = {
		handle: h,
		classGuid,
		elems: [],
		params: newParams(),
		classParams: null,
		selected: null,
		drivers: new Map(),
		selectedDriver: null,
	};
	devSets.set(h, s);
	return s;
}

// sets created by SetupDiGetClassDevs and SetupDiCreateDeviceInfoList come
// from the libernt pack; their state is attached here on first use
function liberntSets(c: CoverageCall): Set<number> | null {
	const l = (c.host as unknown as { libernt?: { devInfoSets?: Set<number> } }).libernt;
	return l?.devInfoSets instanceof Set ? l.devInfoSets : null;
}

const foreignSets = new Set<number>();

function getSet(c: CoverageCall, h: number): DevSet | null {
	const s = devSets.get(h);
	const foreign = liberntSets(c);
	if (s) {
		if (foreignSets.has(h) && foreign && !foreign.has(h)) {
			devSets.delete(h);
			foreignSets.delete(h);
			return null;
		}
		return s;
	}
	if (foreign?.has(h)) {
		foreignSets.add(h);
		return newSet(null, h);
	}
	return null;
}

// SP_DEVINFO_DATA { cbSize = 28, ClassGuid, DevInst, Reserved }
const DEVINFO_CB = 28;

function writeDevInfo(c: CoverageCall, p: number, e: DevElem): void {
	if (p === 0) return;
	writeGuid(c.mem, p + 4, e.classGuid);
	c.mem.writeU32(p + 20, e.devInst);
	c.mem.writeU32(p + 24, 0);
}

function setAndElem(c: CoverageCall, hi: number, di: number): { s: DevSet; e: DevElem } | null {
	const s = getSet(c, c.arg(hi));
	if (!s) {
		c.fail(ERROR_INVALID_HANDLE);
		return null;
	}
	const p = c.arg(di);
	if (p === 0 || c.mem.readU32(p) !== DEVINFO_CB) {
		c.fail(p === 0 ? ERROR_INVALID_PARAMETER : ERROR_INVALID_USER_BUFFER);
		return null;
	}
	const inst = c.mem.readU32(p + 20);
	const e = s.elems.find((x) => x.devInst === inst);
	if (!e) {
		c.fail(ERROR_INVALID_PARAMETER);
		return null;
	}
	return { s, e };
}

// SetupDiGetClassDevsEx(ClassGuid, Enumerator, hwndParent, Flags, DeviceInfoSet, MachineName, Reserved):
// no device is present, so the set gains no elements
const DIGCF_ALLCLASSES = 4;
const DIGCF_DEVICEINTERFACE = 0x10;
def(SA, aw('SetupDiGetClassDevsEx'), 7, (c) => {
	if (remoteMachine(c, 5)) return c.fail(ERROR_INVALID_MACHINENAME, INVALID_HANDLE_VALUE);
	const g = guidArg(c, 0);
	// without a class the caller must ask for all classes or for an interface enumeration
	if (g === null && !(c.arg(3) & (DIGCF_ALLCLASSES | DIGCF_DEVICEINTERFACE)))
		return c.fail(ERROR_INVALID_PARAMETER, INVALID_HANDLE_VALUE);
	if (c.arg(4) !== 0) {
		const s = getSet(c, c.arg(4));
		if (!s) return c.fail(ERROR_INVALID_HANDLE, INVALID_HANDLE_VALUE);
		return c.ret(s.handle);
	}
	c.ret(newSet(c.arg(3) & DIGCF_ALLCLASSES ? null : g).handle);
});

// SetupDiCreateDeviceInfoListEx(ClassGuid, hwndParent, MachineName, Reserved)
def(SA, aw('SetupDiCreateDeviceInfoListEx'), 4, (c) => {
	if (remoteMachine(c, 2)) return c.fail(ERROR_INVALID_MACHINENAME, INVALID_HANDLE_VALUE);
	c.ret(newSet(guidArg(c, 0)).handle);
});

// SetupDiGetDeviceInfoListClass(DeviceInfoSet, ClassGuid)
def(SA, 'SetupDiGetDeviceInfoListClass', 2, (c) => {
	const s = getSet(c, c.arg(0));
	if (!s) return c.fail(ERROR_INVALID_HANDLE);
	if (s.classGuid === null) return c.fail(ERROR_NO_ASSOCIATED_CLASS);
	writeGuid(c.mem, c.arg(1), s.classGuid);
	c.ok();
});

// SetupDiGetDeviceInfoListDetail(DeviceInfoSet, DeviceInfoSetDetailData):
// SP_DEVINFO_LIST_DETAIL_DATA { cbSize, ClassGuid, RemoteMachineHandle, RemoteMachineName[] }
def(SA, aw('SetupDiGetDeviceInfoListDetail'), 2, (c) => {
	const s = getSet(c, c.arg(0));
	if (!s) return c.fail(ERROR_INVALID_HANDLE);
	const p = c.arg(1);
	if (p === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const cb = c.wide ? 24 + 263 * 2 : 24 + 263;
	if (c.mem.readU32(p) !== cb) return c.fail(ERROR_INVALID_USER_BUFFER);
	c.mem.zero(p + 4, cb - 4);
	writeGuid(c.mem, p + 4, s.classGuid ?? NULL_GUID);
	c.ok();
});

// SetupDiEnumDeviceInfo(DeviceInfoSet, MemberIndex, DeviceInfoData)
def(SA, 'SetupDiEnumDeviceInfo', 3, (c) => {
	const s = getSet(c, c.arg(0));
	if (!s) return c.fail(ERROR_INVALID_HANDLE);
	const p = c.arg(2);
	if (p === 0) return c.fail(ERROR_INVALID_PARAMETER);
	if (c.mem.readU32(p) !== DEVINFO_CB) return c.fail(ERROR_INVALID_USER_BUFFER);
	const e = s.elems[c.arg(1)];
	if (!e) return c.fail(ERROR_NO_MORE_ITEMS);
	writeDevInfo(c, p, e);
	c.ok();
});

export function validInstanceId(id: string): boolean {
	return /^[^\\\s]+\\[^\\\s]+\\[^\\\s]+$/.test(id);
}

function newElem(id: string, classGuid: string): DevElem {
	return {
		devInst: nextDevInst++,
		id,
		classGuid,
		props: new Map(),
		devProps: new Map(),
		params: newParams(),
		classParams: null,
		registered: false,
		drivers: new Map(),
		selectedDriver: null,
		driverKey: null,
	};
}

// SetupDiCreateDeviceInfo(DeviceInfoSet, DeviceName, ClassGuid, DeviceDescription,
// hwndParent, CreationFlags, DeviceInfoData)
const DICD_GENERATE_ID = 1;
def(SA, aw('SetupDiCreateDeviceInfo'), 7, (c) => {
	const s = getSet(c, c.arg(0));
	if (!s) return c.fail(ERROR_INVALID_HANDLE);
	const name = c.argStr(1);
	const g = guidArg(c, 2);
	if (name === '' || g === null) return c.fail(ERROR_INVALID_PARAMETER);
	if (s.classGuid !== null && s.classGuid !== g) return c.fail(ERROR_CLASS_MISMATCH);
	let id: string;
	if (c.arg(5) & DICD_GENERATE_ID) {
		if (name.includes('\\')) return c.fail(ERROR_INVALID_DEVINST_NAME);
		const base = `ROOT\\${name.toUpperCase()}\\`;
		let n = 0;
		const taken = (x: string): boolean =>
			registeredDevices.has(x.toUpperCase()) || s.elems.some((e) => e.id.toUpperCase() === x.toUpperCase());
		while (taken(base + String(n).padStart(4, '0'))) n++;
		id = base + String(n).padStart(4, '0');
	} else {
		if (!validInstanceId(name)) return c.fail(ERROR_INVALID_DEVINST_NAME);
		id = name.toUpperCase();
		if (registeredDevices.has(id) || s.elems.some((e) => e.id.toUpperCase() === id))
			return c.fail(ERROR_DEVINST_ALREADY_EXISTS);
	}
	const e = newElem(id, g);
	if (c.arg(3) !== 0) e.props.set(SPDRP_DEVICEDESC, { type: REG_SZ, data: wideBytes(c.argStr(3)) });
	s.elems.push(e);
	if (c.arg(6) !== 0) {
		if (c.mem.readU32(c.arg(6)) !== DEVINFO_CB) return c.fail(ERROR_INVALID_USER_BUFFER);
		writeDevInfo(c, c.arg(6), e);
	}
	c.ok();
});

// SetupDiOpenDeviceInfo(DeviceInfoSet, DeviceInstanceId, hwndParent, OpenFlags, DeviceInfoData):
// only registered devices exist outside a set
def(SA, aw('SetupDiOpenDeviceInfo'), 5, (c) => {
	const s = getSet(c, c.arg(0));
	if (!s) return c.fail(ERROR_INVALID_HANDLE);
	const id = c.argStr(1).toUpperCase();
	let e = s.elems.find((x) => x.id.toUpperCase() === id);
	if (!e) {
		const reg = registeredDevices.get(id);
		if (!reg) return c.fail(ERROR_NO_SUCH_DEVINST);
		if (s.classGuid !== null && s.classGuid !== reg.classGuid) return c.fail(ERROR_CLASS_MISMATCH);
		e = reg;
		s.elems.push(e);
	}
	if (c.arg(4) !== 0) {
		if (c.mem.readU32(c.arg(4)) !== DEVINFO_CB) return c.fail(ERROR_INVALID_USER_BUFFER);
		writeDevInfo(c, c.arg(4), e);
	}
	c.ok();
});

// SetupDiDeleteDeviceInfo(DeviceInfoSet, DeviceInfoData): drops the element
// from the set only; a registered device stays registered
def(SA, 'SetupDiDeleteDeviceInfo', 2, (c) => {
	const r = setAndElem(c, 0, 1);
	if (!r) return;
	r.s.elems = r.s.elems.filter((x) => x !== r.e);
	if (r.s.selected === r.e) r.s.selected = null;
	c.ok();
});

// SetupDiRegisterDeviceInfo(DeviceInfoSet, DeviceInfoData, Flags, CompareProc, CompareContext, DupDeviceInfoData)
def(SA, 'SetupDiRegisterDeviceInfo', 6, (c) => {
	const r = setAndElem(c, 0, 1);
	if (!r) return;
	r.e.registered = true;
	registeredDevices.set(r.e.id.toUpperCase(), r.e);
	c.ok();
});

// SetupDiRemoveDevice(DeviceInfoSet, DeviceInfoData)
def(SA, 'SetupDiRemoveDevice', 2, async (c) => {
	const r = setAndElem(c, 0, 1);
	if (!r) return;
	if (!r.e.registered) return c.fail(ERROR_DEVINFO_NOT_REGISTERED);
	registeredDevices.delete(r.e.id.toUpperCase());
	r.e.registered = false;
	await regDeleteTree(c, HKEY_LOCAL_MACHINE, `${CCS}\\Enum\\${r.e.id}\\Device Parameters`);
	await regDeleteTree(c, HKEY_LOCAL_MACHINE, `${CCS}\\Enum\\${r.e.id}`);
	c.ok();
});

// SetupDiGetDeviceInstanceId(DeviceInfoSet, DeviceInfoData, DeviceInstanceId, DeviceInstanceIdSize, RequiredSize)
def(SA, aw('SetupDiGetDeviceInstanceId'), 5, (c) => {
	const r = setAndElem(c, 0, 1);
	if (!r) return;
	retText(c, c.arg(2), c.arg(3), c.arg(4), r.e.id);
});

def(SA, 'SetupDiSetSelectedDevice', 2, (c) => {
	const r = setAndElem(c, 0, 1);
	if (!r) return;
	r.s.selected = r.e;
	c.ok();
});

def(SA, 'SetupDiGetSelectedDevice', 2, (c) => {
	const s = getSet(c, c.arg(0));
	if (!s) return c.fail(ERROR_INVALID_HANDLE);
	if (!s.selected) return c.fail(ERROR_NO_DEVICE_SELECTED);
	if (c.arg(1) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	if (c.mem.readU32(c.arg(1)) !== DEVINFO_CB) return c.fail(ERROR_INVALID_USER_BUFFER);
	writeDevInfo(c, c.arg(1), s.selected);
	c.ok();
});

// selection UI has nothing to choose from: the device list is empty
def(SA, 'SetupDiSelectDevice', 2, (c) =>
	getSet(c, c.arg(0)) ? c.fail(ERROR_CANCELLED) : c.fail(ERROR_INVALID_HANDLE)
);

// install parameters: SP_DEVINSTALL_PARAMS { cbSize, Flags, FlagsEx, hwndParent,
// InstallMsgHandler, InstallMsgHandlerContext, FileQueue, ClassInstallReserved,
// Reserved, DriverPath[MAX_PATH] }
const paramsCb = (wide: boolean): number => (wide ? 36 + 520 : 36 + 260);

function paramsOf(c: CoverageCall): InstallParams | null {
	const s = getSet(c, c.arg(0));
	if (!s) {
		c.fail(ERROR_INVALID_HANDLE);
		return null;
	}
	if (c.arg(1) === 0) return s.params;
	const r = setAndElem(c, 0, 1);
	return r ? r.e.params : null;
}

def(SA, aw('SetupDiGetDeviceInstallParams'), 3, (c) => {
	const prm = paramsOf(c);
	if (!prm) return;
	const p = c.arg(2);
	if (p === 0) return c.fail(ERROR_INVALID_PARAMETER);
	if (c.mem.readU32(p) !== paramsCb(c.wide)) return c.fail(ERROR_INVALID_USER_BUFFER);
	c.mem.writeU32(p + 4, prm.flags);
	c.mem.writeU32(p + 8, prm.flagsEx);
	c.mem.writeU32(p + 12, prm.hwndParent);
	c.mem.writeU32(p + 16, prm.msgHandler);
	c.mem.writeU32(p + 20, prm.msgContext);
	c.mem.writeU32(p + 24, prm.fileQueue);
	c.mem.writeU32(p + 28, 0);
	c.mem.writeU32(p + 32, 0);
	c.putStr(p + 36, prm.driverPath, 260);
	c.ok();
});

def(SA, aw('SetupDiSetDeviceInstallParams'), 3, (c) => {
	const prm = paramsOf(c);
	if (!prm) return;
	const p = c.arg(2);
	if (p === 0) return c.fail(ERROR_INVALID_PARAMETER);
	if (c.mem.readU32(p) !== paramsCb(c.wide)) return c.fail(ERROR_INVALID_USER_BUFFER);
	prm.flags = c.mem.readU32(p + 4);
	prm.flagsEx = c.mem.readU32(p + 8);
	prm.hwndParent = c.mem.readU32(p + 12);
	prm.msgHandler = c.mem.readU32(p + 16);
	prm.msgContext = c.mem.readU32(p + 20);
	prm.fileQueue = c.mem.readU32(p + 24);
	prm.driverPath = c.str(p + 36, c.wide, 260);
	c.ok();
});

// class install parameters start with SP_CLASSINSTALL_HEADER { cbSize = 8, InstallFunction }
function classParamsHolder(c: CoverageCall): { classParams: Uint8Array | null } | null {
	const s = getSet(c, c.arg(0));
	if (!s) {
		c.fail(ERROR_INVALID_HANDLE);
		return null;
	}
	if (c.arg(1) === 0) return s;
	const r = setAndElem(c, 0, 1);
	return r ? r.e : null;
}

// SetupDiSetClassInstallParams(DeviceInfoSet, DeviceInfoData, ClassInstallParams, ClassInstallParamsSize)
def(SA, aw('SetupDiSetClassInstallParams'), 4, (c) => {
	const holder = classParamsHolder(c);
	if (!holder) return;
	const [p, size] = [c.arg(2), c.arg(3)];
	if (p === 0) {
		holder.classParams = null;
		return c.ok();
	}
	if (size < 8 || c.mem.readU32(p) !== 8) return c.fail(ERROR_INVALID_USER_BUFFER);
	holder.classParams = c.mem.readBytes(p, size).slice();
	c.ok();
});

// SetupDiGetClassInstallParams(DeviceInfoSet, DeviceInfoData, ClassInstallParams, ClassInstallParamsSize, RequiredSize)
def(SA, aw('SetupDiGetClassInstallParams'), 5, (c) => {
	const holder = classParamsHolder(c);
	if (!holder) return;
	const data = holder.classParams;
	if (!data) return c.fail(ERROR_NO_CLASSINSTALL_PARAMS);
	if (c.arg(4) !== 0) c.mem.writeU32(c.arg(4), data.length);
	const p = c.arg(2);
	if (p === 0) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	if (c.mem.readU32(p) !== 8) return c.fail(ERROR_INVALID_USER_BUFFER);
	if (c.arg(3) < data.length) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	// the caller's InstallFunction selects which parameters it wants back
	const want = c.mem.readU32(p + 4);
	if (want !== 0 && want !== new DataView(data.buffer, data.byteOffset).getUint32(4, true))
		return c.fail(ERROR_NO_CLASSINSTALL_PARAMS);
	c.mem.writeBytes(p, data);
	c.ok();
});

// ---------------------------------------------------------------------------
// device registry properties (SPDRP_*)

const SPDRP_DEVICEDESC = 0;
const SPDRP_HARDWAREID = 1;
const SPDRP_COMPATIBLEIDS = 2;
const SPDRP_CLASS = 7;
const SPDRP_CLASSGUID = 8;
const SPDRP_DRIVER = 9;
const SPDRP_CONFIGFLAGS = 0xa;
const SPDRP_MFG = 0xb;
const SPDRP_FRIENDLYNAME = 0xc;
const SPDRP_LOCATION_INFORMATION = 0xd;
const SPDRP_UPPERFILTERS = 0x11;
const SPDRP_LOWERFILTERS = 0x12;
const SPDRP_ENUMERATOR_NAME = 0x16;
const SPDRP_MAXIMUM_PROPERTY = 0x25;
const SETTABLE = new Set([
	SPDRP_DEVICEDESC,
	SPDRP_HARDWAREID,
	SPDRP_COMPATIBLEIDS,
	SPDRP_CONFIGFLAGS,
	SPDRP_FRIENDLYNAME,
	SPDRP_LOCATION_INFORMATION,
	SPDRP_UPPERFILTERS,
	SPDRP_LOWERFILTERS,
]);
const MULTI_SZ_PROPS = new Set([SPDRP_HARDWAREID, SPDRP_COMPATIBLEIDS, SPDRP_UPPERFILTERS, SPDRP_LOWERFILTERS]);

function deviceProperty(e: DevElem, prop: number): StoredValue | null {
	const v = e.props.get(prop);
	if (v) return v;
	switch (prop) {
		case SPDRP_CLASSGUID:
			return { type: REG_SZ, data: wideBytes(e.classGuid) };
		case SPDRP_CLASS: {
			const k = classByGuid(e.classGuid);
			return k ? { type: REG_SZ, data: wideBytes(k.name) } : null;
		}
		case SPDRP_ENUMERATOR_NAME:
			return { type: REG_SZ, data: wideBytes(e.id.split('\\')[0]) };
		case SPDRP_DRIVER:
			return e.driverKey ? { type: REG_SZ, data: wideBytes(e.driverKey) } : null;
		case SPDRP_MFG:
			return e.selectedDriver ? { type: REG_SZ, data: wideBytes(e.selectedDriver.mfg) } : null;
		default:
			return null;
	}
}

const isTextType = (t: number): boolean => t === REG_SZ || t === REG_EXPAND_SZ || t === REG_MULTI_SZ;

function wideToAnsiBytes(data: Uint8Array): Uint8Array {
	const out = new Uint8Array(data.length >> 1);
	for (let i = 0; i < out.length; i++) out[i] = data[i * 2 + 1] === 0 ? data[i * 2] : 0x3f;
	return out;
}

function ansiToWideBytes(data: Uint8Array): Uint8Array {
	const out = new Uint8Array(data.length * 2);
	data.forEach((b, i) => (out[i * 2] = b));
	return out;
}

// SetupDiGetDeviceRegistryProperty(DeviceInfoSet, DeviceInfoData, Property,
// PropertyRegDataType, PropertyBuffer, PropertyBufferSize, RequiredSize)
def(SA, aw('SetupDiGetDeviceRegistryProperty'), 7, (c) => {
	const r = setAndElem(c, 0, 1);
	if (!r) return;
	const prop = c.arg(2);
	if (prop >= SPDRP_MAXIMUM_PROPERTY) return c.fail(ERROR_INVALID_REG_PROPERTY);
	const v = deviceProperty(r.e, prop);
	if (!v) return c.fail(ERROR_INVALID_DATA);
	const data = !c.wide && isTextType(v.type) ? wideToAnsiBytes(v.data) : v.data;
	if (c.arg(3) !== 0) c.mem.writeU32(c.arg(3), v.type);
	if (c.arg(6) !== 0) c.mem.writeU32(c.arg(6), data.length);
	if (c.arg(4) === 0 || c.arg(5) < data.length) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	c.mem.writeBytes(c.arg(4), data);
	c.ok();
});

// SetupDiSetDeviceRegistryProperty(DeviceInfoSet, DeviceInfoData, Property, PropertyBuffer, PropertyBufferSize)
def(SA, aw('SetupDiSetDeviceRegistryProperty'), 5, (c) => {
	const r = setAndElem(c, 0, 1);
	if (!r) return;
	const prop = c.arg(2);
	if (!SETTABLE.has(prop)) return c.fail(ERROR_INVALID_REG_PROPERTY);
	if (c.arg(3) === 0 || c.arg(4) === 0) {
		r.e.props.delete(prop);
		return c.ok();
	}
	const type = prop === SPDRP_CONFIGFLAGS ? REG_DWORD : MULTI_SZ_PROPS.has(prop) ? REG_MULTI_SZ : REG_SZ;
	let data: Uint8Array = c.mem.readBytes(c.arg(3), c.arg(4)).slice();
	if (!c.wide && type !== REG_DWORD) data = ansiToWideBytes(data);
	r.e.props.set(prop, { type, data });
	c.ok();
});

// unified device properties keyed by DEVPROPKEY { fmtid, pid }
const propKey = (c: CoverageCall, p: number): string => `${readGuid(c.mem, p)}:${c.mem.readU32(p + 16)}`;

// SetupDiGetDeviceProperty(DeviceInfoSet, DeviceInfoData, PropertyKey, PropertyType,
// PropertyBuffer, PropertyBufferSize, RequiredSize, Flags)
def(SA, 'SetupDiGetDevicePropertyW', 8, (c) => {
	const r = setAndElem(c, 0, 1);
	if (!r) return;
	if (c.arg(2) === 0 || c.arg(3) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	if (c.arg(7) !== 0) return c.fail(ERROR_INVALID_FLAGS);
	const v = r.e.devProps.get(propKey(c, c.arg(2)));
	if (!v) return c.fail(ERROR_NOT_FOUND);
	c.mem.writeU32(c.arg(3), v.type);
	if (c.arg(6) !== 0) c.mem.writeU32(c.arg(6), v.data.length);
	if (c.arg(4) === 0 || c.arg(5) < v.data.length) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	c.mem.writeBytes(c.arg(4), v.data);
	c.ok();
});

// SetupDiSetDeviceProperty(DeviceInfoSet, DeviceInfoData, PropertyKey, PropertyType,
// PropertyBuffer, PropertyBufferSize, Flags): DEVPROP_TYPE_EMPTY deletes
def(SA, 'SetupDiSetDevicePropertyW', 7, (c) => {
	const r = setAndElem(c, 0, 1);
	if (!r) return;
	if (c.arg(2) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	if (c.arg(6) !== 0) return c.fail(ERROR_INVALID_FLAGS);
	const k = propKey(c, c.arg(2));
	if (c.arg(3) === 0) {
		r.e.devProps.delete(k);
		return c.ok();
	}
	if (c.arg(4) === 0 && c.arg(5) !== 0) return c.fail(ERROR_INVALID_USER_BUFFER);
	r.e.devProps.set(k, {
		type: c.arg(3),
		data: c.arg(4) === 0 ? new Uint8Array(0) : c.mem.readBytes(c.arg(4), c.arg(5)).slice(),
	});
	c.ok();
});

// class properties and interface properties: none are stored, and no device
// interfaces exist
def(SA, 'SetupDiGetClassPropertyW', 7, (c) =>
	c.fail(guidArg(c, 0) === null ? ERROR_INVALID_PARAMETER : ERROR_NOT_FOUND)
);
def(SA, 'SetupDiGetDeviceInterfacePropertyW', 8, (c) =>
	c.fail(getSet(c, c.arg(0)) ? ERROR_NO_SUCH_DEVICE_INTERFACE : ERROR_INVALID_HANDLE)
);
def(SA, aw('SetupDiGetDeviceInterfaceDetail'), 6, (c) =>
	c.fail(getSet(c, c.arg(0)) ? ERROR_NO_SUCH_DEVICE_INTERFACE : ERROR_INVALID_HANDLE)
);
def(SA, 'SetupDiOpenDeviceInterfaceRegKey', 4, (c) =>
	c.fail(getSet(c, c.arg(0)) ? ERROR_NO_SUCH_DEVICE_INTERFACE : ERROR_INVALID_HANDLE, INVALID_HANDLE_VALUE)
);

// ---------------------------------------------------------------------------
// device registry keys: DIREG_DEV is Enum\<id>\Device Parameters, DIREG_DRV the
// driver key Control\Class\{guid}\NNNN

const DIREG_DEV = 1;
const DIREG_DRV = 2;
const DIREG_BOTH = 4;

function driverKeyFor(e: DevElem, create: boolean): string | null {
	if (e.driverKey === null && create) {
		const g = e.classGuid.toUpperCase();
		const n = driverKeyCounters.get(g) ?? 0;
		driverKeyCounters.set(g, n + 1);
		e.driverKey = `${g}\\${String(n).padStart(4, '0')}`;
	}
	return e.driverKey;
}

function devKeyPath(e: DevElem, keyType: number, create: boolean): string | null {
	if (keyType === DIREG_DEV) return `${CCS}\\Enum\\${e.id}\\Device Parameters`;
	const dk = driverKeyFor(e, create);
	return dk === null ? null : `${CCS}\\Control\\Class\\${dk}`;
}

// SetupDiOpenDevRegKey(DeviceInfoSet, DeviceInfoData, Scope, HwProfile, KeyType, samDesired)
def(SA, 'SetupDiOpenDevRegKey', 6, async (c) => {
	const r = setAndElem(c, 0, 1);
	if (!r) return c.ret(INVALID_HANDLE_VALUE);
	const kt = c.arg(4);
	if (kt !== DIREG_DEV && kt !== DIREG_DRV) return c.fail(ERROR_INVALID_FLAGS, INVALID_HANDLE_VALUE);
	const path = devKeyPath(r.e, kt, false);
	if (path === null) return c.fail(ERROR_KEY_DOES_NOT_EXIST, INVALID_HANDLE_VALUE);
	const k = await regKey(c, HKEY_LOCAL_MACHINE, path, c.arg(5), false);
	if ('err' in k) return c.fail(ERROR_KEY_DOES_NOT_EXIST, INVALID_HANDLE_VALUE);
	c.ret(k.hkey);
});

// SetupDiCreateDevRegKey(DeviceInfoSet, DeviceInfoData, Scope, HwProfile, KeyType, InfHandle, InfSectionName)
def(SA, aw('SetupDiCreateDevRegKey'), 7, async (c) => {
	const r = setAndElem(c, 0, 1);
	if (!r) return c.ret(INVALID_HANDLE_VALUE);
	const kt = c.arg(4);
	if (kt !== DIREG_DEV && kt !== DIREG_DRV) return c.fail(ERROR_INVALID_FLAGS, INVALID_HANDLE_VALUE);
	const path = devKeyPath(r.e, kt, true) as string;
	const k = await regKey(c, HKEY_LOCAL_MACHINE, path, 0, true);
	if ('err' in k) return c.fail(k.err, INVALID_HANDLE_VALUE);
	const h = infHandles.get(c.arg(5));
	if (h && c.arg(6) !== 0) await installSection(c, h, c.argStr(6), SPINST_REGISTRY, k.hkey, '', 0, 0);
	c.ret(k.hkey);
});

// SetupDiDeleteDevRegKey(DeviceInfoSet, DeviceInfoData, Scope, HwProfile, KeyType)
def(SA, 'SetupDiDeleteDevRegKey', 5, async (c) => {
	const r = setAndElem(c, 0, 1);
	if (!r) return;
	const kt = c.arg(4);
	const types = kt === DIREG_BOTH ? [DIREG_DEV, DIREG_DRV] : [kt];
	if (!types.every((t) => t === DIREG_DEV || t === DIREG_DRV)) return c.fail(ERROR_INVALID_FLAGS);
	let deleted = false;
	for (const t of types) {
		const path = devKeyPath(r.e, t, false);
		if (path !== null && (await regDeleteTree(c, HKEY_LOCAL_MACHINE, path)) === 0) deleted = true;
	}
	if (!deleted) return c.fail(ERROR_KEY_DOES_NOT_EXIST);
	c.ok();
});
// ---------------------------------------------------------------------------
// file queues

interface QueueOp {
	kind: number; // FILEOP_COPY, FILEOP_RENAME, FILEOP_DELETE
	source: string;
	target: string;
	style: number;
}

interface FileQueue {
	handle: number;
	ops: QueueOp[];
	flags: number;
}

const FILEOP_COPY = 0;
const FILEOP_RENAME = 1;
const FILEOP_DELETE = 2;
const FILEOP_ABORT = 0;
const FILEOP_DOIT = 1;
const FILEOP_SKIP = 2;
const SPFILENOTIFY_STARTQUEUE = 1;
const SPFILENOTIFY_ENDQUEUE = 2;
const SPFILENOTIFY_STARTSUBQUEUE = 3;
const SPFILENOTIFY_ENDSUBQUEUE = 4;
const SPFILENOTIFY_STARTDELETE = 5;
const SPFILENOTIFY_DELETEERROR = 7;
const SPFILENOTIFY_STARTRENAME = 8;
const SPFILENOTIFY_RENAMEERROR = 0xa;
const SPFILENOTIFY_STARTCOPY = 0xb;
const SPFILENOTIFY_COPYERROR = 0xd;
const SPFILENOTIFY_NEEDMEDIA = 0xe;
const SPFILENOTIFY_QUEUESCAN = 0xf;
const SP_COPY_DELETESOURCE = 1;
const SP_COPY_REPLACEONLY = 2;
const SP_COPY_NOOVERWRITE = 8;

const queues = new Map<number, FileQueue>();

function newQueue(c: CoverageCall): FileQueue {
	const handle = c.mem.heapAlloc(16, true);
	const q: FileQueue = { handle, ops: [], flags: 0 };
	queues.set(handle, q);
	return q;
}

const join = (...parts: string[]): string =>
	parts
		.filter((p) => p !== '')
		.map((p, i) => (i === 0 ? p.replace(/\\+$/, '') : p.replace(/^\\+|\\+$/g, '')))
		.join('\\');

def(SA, 'SetupOpenFileQueue', 0, (c) => c.ret(newQueue(c).handle));
def(SA, 'SetupCloseFileQueue', 1, (c) => {
	const q = queues.get(c.arg(0));
	if (!q) return c.fail(ERROR_INVALID_HANDLE);
	queues.delete(q.handle);
	c.mem.heapFree(q.handle);
	c.ok();
});

// SetupQueueCopy(QueueHandle, SourceRootPath, SourcePath, SourceFilename,
// SourceDescription, SourceTagfile, TargetDirectory, TargetFilename, CopyStyle)
def(SA, aw('SetupQueueCopy'), 9, (c) => {
	const q = queues.get(c.arg(0));
	if (!q) return c.fail(ERROR_INVALID_HANDLE);
	const file = c.argStr(3);
	if (file === '' || c.arg(6) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	q.ops.push({
		kind: FILEOP_COPY,
		source: join(c.argStr(1), c.argStr(2), file),
		target: join(c.argStr(6), c.argStr(7) || file),
		style: c.arg(8),
	});
	c.ok();
});

// SetupQueueCopyIndirect(CopyParams): SP_FILE_COPY_PARAMS { cbSize, QueueHandle,
// SourceRootPath, SourcePath, SourceFilename, SourceDescription, SourceTagfile,
// TargetDirectory, TargetFilename, CopyStyle, LayoutInf[, SecurityDescriptor] }
def(SA, aw('SetupQueueCopyIndirect'), 1, (c) => {
	const p = c.arg(0);
	if (p === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const cb = c.mem.readU32(p);
	if (cb !== 44 && cb !== 48) return c.fail(ERROR_INVALID_PARAMETER);
	const q = queues.get(c.mem.readU32(p + 4));
	if (!q) return c.fail(ERROR_INVALID_HANDLE);
	const s = (off: number): string => c.str(c.mem.readU32(p + off));
	const file = s(16);
	if (file === '' || c.mem.readU32(p + 28) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	q.ops.push({
		kind: FILEOP_COPY,
		source: join(s(8), s(12), file),
		target: join(s(28), s(32) || file),
		style: c.mem.readU32(p + 36),
	});
	c.ok();
});

// SetupQueueDelete(QueueHandle, PathPart1, PathPart2)
def(SA, aw('SetupQueueDelete'), 3, (c) => {
	const q = queues.get(c.arg(0));
	if (!q) return c.fail(ERROR_INVALID_HANDLE);
	const target = join(c.argStr(1), c.argStr(2));
	q.ops.push({ kind: FILEOP_DELETE, source: '', target, style: 0 });
	c.ok();
});

// SetupQueueRename(QueueHandle, SourcePath, SourceFilename, TargetPath, TargetFilename)
def(SA, aw('SetupQueueRename'), 5, (c) => {
	const q = queues.get(c.arg(0));
	if (!q) return c.fail(ERROR_INVALID_HANDLE);
	const src = join(c.argStr(1), c.argStr(2));
	q.ops.push({ kind: FILEOP_RENAME, source: src, target: join(c.argStr(3) || dirOf(src), c.argStr(4)), style: 0 });
	c.ok();
});

def(SA, 'SetupSetFileQueueFlags', 3, (c) => {
	const q = queues.get(c.arg(0));
	if (!q) return c.fail(ERROR_INVALID_HANDLE);
	q.flags = ((q.flags & ~c.arg(1)) | (c.arg(2) & c.arg(1))) >>> 0;
	c.ok();
});

def(SA, 'SetupGetFileQueueFlags', 2, (c) => {
	const q = queues.get(c.arg(0));
	if (!q) return c.fail(ERROR_INVALID_HANDLE);
	if (c.arg(1) !== 0) c.mem.writeU32(c.arg(1), q.flags);
	c.ok();
});

// SetupScanFileQueue(FileQueue, Flags, Window, CallbackRoutine, CallbackContext, Result)
const SPQ_SCAN_FILE_PRESENCE = 1;
const SPQ_SCAN_USE_CALLBACK = 4;
def(SA, aw('SetupScanFileQueue'), 6, async (c) => {
	const q = queues.get(c.arg(0));
	if (!q) return c.fail(ERROR_INVALID_HANDLE);
	const [flags, cb, ctx, result] = [c.arg(1), c.arg(3), c.arg(4), c.arg(5)];
	if (result === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const copies = q.ops.filter((o) => o.kind === FILEOP_COPY);
	if (flags & SPQ_SCAN_USE_CALLBACK) {
		if (cb === 0) return c.fail(ERROR_INVALID_PARAMETER);
		for (const op of copies) {
			const p = c.allocStr(op.target);
			const r = await c.callGuest(cb, [ctx, SPFILENOTIFY_QUEUESCAN, p, 0]);
			c.mem.heapFree(p);
			if (r !== 0) {
				c.mem.writeU32(result, r);
				return c.fail(r);
			}
		}
		c.mem.writeU32(result, 0);
		return c.ok();
	}
	if (flags & SPQ_SCAN_FILE_PRESENCE) {
		let all = true;
		for (const op of copies) if (!(await c.exists(op.target))) all = false;
		c.mem.writeU32(result, all ? 1 : 0);
		return c.ok();
	}
	c.mem.writeU32(result, 0);
	c.ok();
});

async function ensureDir(c: CoverageCall, winDir: string): Promise<void> {
	try {
		await c.host.kernel.fs.mkdir(c.winToPosix(winDir), { recursive: true });
	} catch {
		// an existing directory is fine; a real failure shows up on the write
	}
}

// performs one queued operation; returns a Win32 error or 0
async function runOp(c: CoverageCall, op: QueueOp): Promise<number> {
	const fs = c.host.kernel.fs;
	try {
		if (op.kind === FILEOP_DELETE) {
			if (!(await c.exists(op.target))) return ERROR_FILE_NOT_FOUND;
			await fs.rm(c.winToPosix(op.target));
			return 0;
		}
		const data = await readGuestFile(c, op.source);
		if (data === null) return ERROR_FILE_NOT_FOUND;
		const exists = await c.exists(op.target);
		if (op.kind === FILEOP_COPY) {
			if (exists && op.style & SP_COPY_NOOVERWRITE) return 0;
			if (!exists && op.style & SP_COPY_REPLACEONLY) return 0;
		}
		await ensureDir(c, dirOf(op.target));
		await fs.writeFileBytes(c.winToPosix(op.target), data);
		if (op.kind === FILEOP_RENAME || op.style & SP_COPY_DELETESOURCE) await fs.rm(c.winToPosix(op.source));
		return 0;
	} catch {
		return ERROR_ACCESS_DENIED;
	}
}

// commits a queue, reporting to a PSP_FILE_CALLBACK (stdcall Context,
// Notification, Param1, Param2) when one is given; returns 0 or an error
async function commitQueue(
	c: CoverageCall,
	q: FileQueue,
	owner: number,
	handler: number,
	ctx: number
): Promise<number> {
	const wide = c.wide || !c.fn.endsWith('A');
	const notify = (n: number, p1: number, p2: number): Promise<number> =>
		handler === 0
			? Promise.resolve(n === SPFILENOTIFY_STARTQUEUE || n === SPFILENOTIFY_STARTSUBQUEUE ? 1 : FILEOP_DOIT)
			: c.callGuest(handler, [ctx, n, p1, p2]);
	if ((await notify(SPFILENOTIFY_STARTQUEUE, owner, 0)) === 0) return ERROR_CANCELLED;
	// FILEPATHS { Target, Source, Win32Error, Flags }
	const fp = c.scratch(16);
	try {
		for (const [kind, start, errNote] of [
			[FILEOP_DELETE, SPFILENOTIFY_STARTDELETE, SPFILENOTIFY_DELETEERROR],
			[FILEOP_RENAME, SPFILENOTIFY_STARTRENAME, SPFILENOTIFY_RENAMEERROR],
			[FILEOP_COPY, SPFILENOTIFY_STARTCOPY, SPFILENOTIFY_COPYERROR],
		] as const) {
			const ops = q.ops.filter((o) => o.kind === kind);
			if (ops.length === 0) continue;
			if ((await notify(SPFILENOTIFY_STARTSUBQUEUE, kind, ops.length)) === 0) return ERROR_CANCELLED;
			for (const op of ops) {
				const t = c.allocStr(op.target, wide);
				const s = op.source === '' ? 0 : c.allocStr(op.source, wide);
				try {
					c.mem.writeU32(fp, t);
					c.mem.writeU32(fp + 4, s);
					c.mem.writeU32(fp + 8, 0);
					c.mem.writeU32(fp + 12, op.style);
					const go = await notify(start, fp, kind);
					if (go === FILEOP_ABORT) return ERROR_CANCELLED;
					if (go === FILEOP_SKIP) continue;
					let err = await runOp(c, op);
					while (err !== 0) {
						c.mem.writeU32(fp + 8, err);
						const pathBuf = c.scratch(520);
						const r = handler === 0 ? FILEOP_ABORT : await notify(errNote, fp, pathBuf);
						c.mem.heapFree(pathBuf);
						if (r === FILEOP_SKIP) break;
						if (r !== FILEOP_DOIT) return err;
						err = await runOp(c, op);
					}
					await notify(start + 1, fp, 0);
				} finally {
					c.mem.heapFree(t);
					if (s !== 0) c.mem.heapFree(s);
				}
			}
			await notify(SPFILENOTIFY_ENDSUBQUEUE, kind, 0);
		}
	} finally {
		c.mem.heapFree(fp);
	}
	q.ops = [];
	await notify(SPFILENOTIFY_ENDQUEUE, 1, 0);
	return 0;
}

// SetupCommitFileQueue(Owner, QueueHandle, MsgHandler, Context)
def(SA, aw('SetupCommitFileQueue'), 4, async (c) => {
	const q = queues.get(c.arg(1));
	if (!q) return c.fail(ERROR_INVALID_HANDLE);
	const err = await commitQueue(c, q, c.arg(0), c.arg(2), c.arg(3));
	if (err !== 0) return c.fail(err);
	c.ok();
});

// the default queue callback context; there is no progress UI to drive
const defaultContexts = new Set<number>();
def(SA, 'SetupInitDefaultQueueCallback', 1, (c) => {
	const p = c.mem.heapAlloc(16, true);
	c.mem.writeU32(p, c.arg(0));
	defaultContexts.add(p);
	c.ret(p);
});
def(SA, 'SetupInitDefaultQueueCallbackEx', 5, (c) => {
	const p = c.mem.heapAlloc(16, true);
	c.mem.writeU32(p, c.arg(0));
	c.mem.writeU32(p + 4, c.arg(1));
	c.mem.writeU32(p + 8, c.arg(2));
	defaultContexts.add(p);
	c.ret(p);
});
def(SA, 'SetupTermDefaultQueueCallback', 1, (c) => {
	if (defaultContexts.delete(c.arg(0))) c.mem.heapFree(c.arg(0));
	c.ret(0);
});

// SetupDefaultQueueCallback(Context, Notification, Param1, Param2): proceeds
// with every operation and skips the ones that fail, as an unattended setup does
def(SA, aw('SetupDefaultQueueCallback'), 4, (c) => {
	switch (c.arg(1)) {
		case SPFILENOTIFY_STARTQUEUE:
		case SPFILENOTIFY_STARTSUBQUEUE:
			return c.ret(1);
		case SPFILENOTIFY_STARTDELETE:
		case SPFILENOTIFY_STARTRENAME:
		case SPFILENOTIFY_STARTCOPY:
			return c.ret(FILEOP_DOIT);
		case SPFILENOTIFY_DELETEERROR:
		case SPFILENOTIFY_RENAMEERROR:
		case SPFILENOTIFY_COPYERROR:
			return c.ret(FILEOP_SKIP);
		case SPFILENOTIFY_NEEDMEDIA:
			return c.ret(FILEOP_ABORT);
		default:
			return c.ret(0);
	}
});

def(SA, 'SetupPromptReboot', 3, (c) => c.ret(0));
def(SA, 'SetupUninstallNewlyCopiedInfs', 3, (c) => c.ok());

// ---------------------------------------------------------------------------
// install sections

const SPINST_REGISTRY = 4;
const SPINST_FILES = 0x10;
const FLG_ADDREG_BINVALUETYPE = 1;
const FLG_ADDREG_NOCLOBBER = 2;
const FLG_ADDREG_DELVAL = 4;
const FLG_ADDREG_APPEND = 8;
const FLG_ADDREG_KEYONLY = 0x10;
const FLG_ADDREG_OVERWRITEONLY = 0x20;
const FLG_ADDREG_DELREG_BIT = 0x8000;

// every value of `key` lines in an install section, comma lists flattened
function directive(h: InfHandle, section: string, key: string): Array<{ inf: InfFile; value: string }> {
	const out: Array<{ inf: InfFile; value: string }> = [];
	for (const f of h.files) {
		const inf = infFiles.get(f) as InfFile;
		for (const l of inf.section(section)?.lines ?? []) {
			if (l.key?.toLowerCase() !== key.toLowerCase()) continue;
			for (const v of l.fields) {
				const s = inf.subst(v).trim();
				if (s !== '') out.push({ inf, value: s });
			}
		}
	}
	return out;
}

function sectionLines(h: InfHandle, section: string): Array<{ inf: InfFile; line: InfLine }> {
	const out: Array<{ inf: InfFile; line: InfLine }> = [];
	for (const f of h.files) {
		const inf = infFiles.get(f) as InfFile;
		for (const line of inf.section(section)?.lines ?? []) out.push({ inf, line });
	}
	return out;
}

function rootKey(name: string, hkr: number): number {
	switch (name.toUpperCase()) {
		case 'HKCR':
			return HKEY_CLASSES_ROOT;
		case 'HKCU':
			return HKEY_CURRENT_USER;
		case 'HKLM':
			return HKEY_LOCAL_MACHINE;
		case 'HKU':
			return HKEY_USERS;
		case 'HKR':
			return hkr;
		default:
			return 0;
	}
}

async function valueExists(c: CoverageCall, hkey: number, name: string): Promise<boolean> {
	const p = c.allocStr(name, true);
	try {
		return (await c.callHle('advapi32.dll', 'RegQueryValueExW', [hkey, p, 0, 0, 0, 0])) === 0;
	} finally {
		c.mem.heapFree(p);
	}
}

// AddReg line: reg-root, subkey, value-name, flags, value...
export function addRegValue(fields: string[], flags: number): { type: number; data: Uint8Array } | null {
	const vals = fields.slice(4);
	const typeBits = flags & (0xffff_0000 | FLG_ADDREG_BINVALUETYPE);
	if (typeBits === 0) return { type: REG_SZ, data: wideBytes(vals[0] ?? '') };
	if (typeBits === 0x0001_0000) return { type: REG_MULTI_SZ, data: multiSzBytes(vals.filter((v) => v !== '')) };
	if (typeBits === 0x0002_0000) return { type: REG_EXPAND_SZ, data: wideBytes(vals[0] ?? '') };
	if (typeBits === 0x0001_0001 && vals.length <= 1) {
		const n = parseInfInt(vals[0] ?? '0') ?? 0;
		return {
			type: REG_DWORD,
			data: new Uint8Array([n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff]),
		};
	}
	if (typeBits === 0x0002_0001) return { type: REG_NONE, data: new Uint8Array(0) };
	// binary data as hex byte fields, with the registry type in the high word
	const bytes = vals.filter((v) => v.trim() !== '').map((v) => parseInt(v.trim(), 16) & 0xff);
	const t = typeBits === 0x0001_0001 ? REG_DWORD : typeBits >>> 16 || REG_BINARY;
	return { type: t, data: new Uint8Array(bytes) };
}

async function doAddReg(c: CoverageCall, h: InfHandle, section: string, hkr: number): Promise<void> {
	for (const { inf, line } of sectionLines(h, section)) {
		const all = [line.key ?? '', ...line.fields].map((f) => inf.subst(f));
		// keyless lines carry the root in the first field
		const fields = line.key === null ? all.slice(1) : all;
		const root = rootKey(fields[0] ?? '', hkr);
		if (root === 0) continue;
		const flags = parseInfInt(fields[3] ?? '') ?? 0;
		const k = await regKey(c, root, fields[1] ?? '', 0, !(flags & FLG_ADDREG_OVERWRITEONLY));
		if ('err' in k) continue;
		try {
			const name = fields[2] ?? '';
			if (flags & FLG_ADDREG_DELREG_BIT || flags & FLG_ADDREG_DELVAL) {
				const p = c.allocStr(name, true);
				await c.callHle('advapi32.dll', 'RegDeleteValueW', [k.hkey, p]);
				c.mem.heapFree(p);
				continue;
			}
			if (flags & FLG_ADDREG_KEYONLY) continue;
			if (fields.length < 5 && name === '') continue;
			if (flags & FLG_ADDREG_NOCLOBBER && (await valueExists(c, k.hkey, name))) continue;
			const v = addRegValue(fields, flags & ~FLG_ADDREG_APPEND);
			if (v) await regSet(c, k.hkey, name === '' ? null : name, v.type, v.data);
		} finally {
			await regClose(c, k.hkey);
		}
	}
}

async function doDelReg(c: CoverageCall, h: InfHandle, section: string, hkr: number): Promise<void> {
	for (const { inf, line } of sectionLines(h, section)) {
		const all = [line.key ?? '', ...line.fields].map((f) => inf.subst(f));
		const fields = line.key === null ? all.slice(1) : all;
		const root = rootKey(fields[0] ?? '', hkr);
		if (root === 0) continue;
		if ((fields[2] ?? '') === '' && fields.length < 3) {
			await regDeleteTree(c, root, fields[1] ?? '');
			continue;
		}
		const k = await regKey(c, root, fields[1] ?? '', 0, false);
		if ('err' in k) continue;
		const p = c.allocStr(fields[2] ?? '', true);
		await c.callHle('advapi32.dll', 'RegDeleteValueW', [k.hkey, p]);
		c.mem.heapFree(p);
		await regClose(c, k.hkey);
	}
}

// [DestinationDirs]: section = dirid[, subdir], DefaultDestDir otherwise
function targetDir(c: CoverageCall, h: InfHandle, section: string | null): string {
	const lookup = (key: string): string | null => {
		for (const { inf, line } of sectionLines(h, 'DestinationDirs')) {
			if (line.key?.toLowerCase() !== key.toLowerCase()) continue;
			const id = parseInfInt(inf.subst(line.fields[0] ?? '')) ?? 11;
			const base = dirid(c, id, dirOf(inf.path)) ?? `${windir(c)}\\System32`;
			const sub = inf.subst(line.fields[1] ?? '');
			return sub === '' ? base : join(base, sub);
		}
		return null;
	};
	return (section !== null ? lookup(section) : null) ?? lookup('DefaultDestDir') ?? `${windir(c)}\\System32`;
}

// source of a file: [SourceDisksFiles] name = diskid[, subdir] and
// [SourceDisksNames] diskid = description, tagfile, unused, path
function sourcePath(h: InfHandle, root: string, name: string): string {
	for (const { inf, line } of [...sectionLines(h, 'SourceDisksFiles.x86'), ...sectionLines(h, 'SourceDisksFiles')]) {
		if (lineKey(line)?.toLowerCase() !== name.toLowerCase() || line.key === null) continue;
		const disk = inf.subst(line.fields[0] ?? '');
		const sub = inf.subst(line.fields[1] ?? '');
		let diskPath = '';
		for (const d of [...sectionLines(h, 'SourceDisksNames.x86'), ...sectionLines(h, 'SourceDisksNames')]) {
			if (d.line.key === disk) {
				diskPath = d.inf.subst(d.line.fields[3] ?? '');
				break;
			}
		}
		return join(root, diskPath, sub, name);
	}
	return join(root, name);
}

// queues the CopyFiles, RenFiles and DelFiles of an install section
function queueSectionFiles(
	c: CoverageCall,
	h: InfHandle,
	section: string,
	q: FileQueue,
	root: string,
	style: number
): void {
	const first = infFiles.get(h.files[0]) as InfFile;
	const srcRoot = root || dirOf(first.path);
	for (const { value } of directive(h, section, 'CopyFiles')) {
		if (value.startsWith('@')) {
			const name = value.slice(1);
			q.ops.push({
				kind: FILEOP_COPY,
				source: sourcePath(h, srcRoot, name),
				target: join(targetDir(c, h, null), name),
				style,
			});
			continue;
		}
		const dir = targetDir(c, h, value);
		for (const { inf, line } of sectionLines(h, value)) {
			const fields = [
				lineKey(line) ?? line.fields[0] ?? '',
				...(line.key === null ? line.fields.slice(1) : line.fields),
			].map((f) => inf.subst(f));
			const dest = fields[0];
			if (dest === '') continue;
			const src = fields[1] || dest;
			const flags = parseInfInt(fields[3] ?? '') ?? 0;
			q.ops.push({
				kind: FILEOP_COPY,
				source: sourcePath(h, srcRoot, src),
				target: join(dir, dest),
				style: style | flags,
			});
		}
	}
	for (const { value } of directive(h, section, 'RenFiles')) {
		const dir = targetDir(c, h, value);
		for (const { inf, line } of sectionLines(h, value)) {
			const newName = inf.subst(line.key ?? line.fields[0] ?? '');
			const oldName = inf.subst(line.key !== null ? (line.fields[0] ?? '') : (line.fields[1] ?? ''));
			if (newName && oldName)
				q.ops.push({ kind: FILEOP_RENAME, source: join(dir, oldName), target: join(dir, newName), style: 0 });
		}
	}
	for (const { value } of directive(h, section, 'DelFiles')) {
		const dir = targetDir(c, h, value);
		for (const { inf, line } of sectionLines(h, value)) {
			const name = inf.subst(lineKey(line) ?? line.fields[0] ?? '');
			if (name) q.ops.push({ kind: FILEOP_DELETE, source: '', target: join(dir, name), style: 0 });
		}
	}
}

// returns 0 or a Win32 error
async function installSection(
	c: CoverageCall,
	h: InfHandle,
	section: string,
	flags: number,
	hkr: number,
	root: string,
	style: number,
	handler: number,
	ctx = 0,
	owner = 0
): Promise<number> {
	if (!sectionExists(h, section)) return ERROR_SECTION_NOT_FOUND;
	if (flags & SPINST_FILES) {
		const q = newQueue(c);
		queueSectionFiles(c, h, section, q, root, style);
		const err = await commitQueue(c, q, owner, handler, ctx);
		queues.delete(q.handle);
		c.mem.heapFree(q.handle);
		if (err !== 0) return err;
	}
	if (flags & SPINST_REGISTRY) {
		for (const { value } of directive(h, section, 'DelReg')) await doDelReg(c, h, value, hkr);
		for (const { value } of directive(h, section, 'AddReg')) await doAddReg(c, h, value, hkr);
	}
	return 0;
}

// SetupInstallFromInfSection(Owner, InfHandle, SectionName, Flags, RelativeKeyRoot,
// SourceRootPath, CopyFlags, MsgHandler, Context, DeviceInfoSet, DeviceInfoData)
def(SA, aw('SetupInstallFromInfSection'), 11, async (c) => {
	const h = infHandles.get(c.arg(1));
	if (!h) return c.fail(ERROR_INVALID_HANDLE);
	const err = await installSection(
		c,
		h,
		c.argStr(2),
		c.arg(3),
		c.arg(4),
		c.argStr(5),
		c.arg(6),
		c.arg(7),
		c.arg(8),
		c.arg(0)
	);
	if (err !== 0) return c.fail(err);
	c.ok();
});

// SetupInstallFilesFromInfSection(InfHandle, LayoutInfHandle, FileQueue, SectionName, SourceRootPath, CopyFlags)
def(SA, aw('SetupInstallFilesFromInfSection'), 6, (c) => {
	const h = infHandles.get(c.arg(0));
	const q = queues.get(c.arg(2));
	if (!h || !q) return c.fail(ERROR_INVALID_HANDLE);
	const section = c.argStr(3);
	if (!sectionExists(h, section)) return c.fail(ERROR_SECTION_NOT_FOUND);
	queueSectionFiles(c, h, section, q, c.argStr(4), c.arg(5));
	c.ok();
});

// SetupGetTargetPath(InfHandle, InfContext, Section, ReturnBuffer, ReturnBufferSize, RequiredSize)
def(SA, aw('SetupGetTargetPath'), 6, (c) => {
	let h = infHandles.get(c.arg(0));
	let section: string | null = c.arg(2) === 0 ? null : c.argStr(2);
	if (c.arg(1) !== 0) {
		const x = readCtx(c, c.arg(1));
		if (!x) return c.fail(ERROR_INVALID_PARAMETER);
		h = x.h;
		section = x.inf.sections[x.section]?.name ?? null;
	}
	if (!h) return c.fail(ERROR_INVALID_HANDLE);
	retText(c, c.arg(3), c.arg(4), c.arg(5), targetDir(c, h, section));
});

// AddService = name, flags, service-install-section: the service key with the
// values the section names
const SPSVCINST_ASSOCSERVICE = 2;
async function installServices(c: CoverageCall, h: InfHandle, section: string): Promise<string | null> {
	let assoc: string | null = null;
	for (const { inf, line } of sectionLines(h, section)) {
		if (line.key?.toLowerCase() !== 'addservice') continue;
		const [name, flagText, svcSection] = line.fields.map((f) => inf.subst(f));
		if (!name) continue;
		if ((parseInfInt(flagText ?? '') ?? 0) & SPSVCINST_ASSOCSERVICE) assoc = name;
		const k = await regKey(c, HKEY_LOCAL_MACHINE, `${CCS}\\Services\\${name}`, 0, true);
		if ('err' in k) continue;
		const dword = (n: number): Uint8Array =>
			new Uint8Array([n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff]);
		for (const s of sectionLines(h, svcSection ?? '')) {
			const key = s.line.key?.toLowerCase();
			const v = s.inf.subst(s.line.fields[0] ?? '');
			if (key === 'displayname') await regSet(c, k.hkey, 'DisplayName', REG_SZ, wideBytes(v));
			else if (key === 'description') await regSet(c, k.hkey, 'Description', REG_SZ, wideBytes(v));
			else if (key === 'servicetype') await regSet(c, k.hkey, 'Type', REG_DWORD, dword(parseInfInt(v) ?? 1));
			else if (key === 'starttype') await regSet(c, k.hkey, 'Start', REG_DWORD, dword(parseInfInt(v) ?? 3));
			else if (key === 'errorcontrol')
				await regSet(c, k.hkey, 'ErrorControl', REG_DWORD, dword(parseInfInt(v) ?? 1));
			else if (key === 'servicebinary') await regSet(c, k.hkey, 'ImagePath', REG_EXPAND_SZ, wideBytes(v));
			else if (key === 'loadordergroup') await regSet(c, k.hkey, 'Group', REG_SZ, wideBytes(v));
		}
		await regClose(c, k.hkey);
	}
	return assoc;
}

// SetupInstallServicesFromInfSection(InfHandle, SectionName, Flags)
def(SA, aw('SetupInstallServicesFromInfSection'), 3, async (c) => {
	const h = infHandles.get(c.arg(0));
	if (!h) return c.fail(ERROR_INVALID_HANDLE);
	const section = c.argStr(1);
	if (!sectionExists(h, section)) return c.fail(ERROR_SECTION_NOT_FOUND);
	await installServices(c, h, section);
	c.ok();
});

// SetupCopyOEMInf(SourceInfFileName, OEMSourceMediaLocation, OEMSourceMediaType,
// CopyStyle, DestinationInfFileName, DestinationInfFileNameSize, RequiredSize,
// DestinationInfFileNameComponent): the INF lands in %windir%\inf as oemN.inf,
// reusing an identical copy
def(SA, aw('SetupCopyOEMInf'), 8, async (c) => {
	const src = c.fullPath(c.argStr(0));
	const data = await readGuestFile(c, src);
	if (data === null) return c.fail(ERROR_FILE_NOT_FOUND);
	const infDir = `${windir(c)}\\inf`;
	let dest = '';
	for (let n = 0; n < 10000; n++) {
		const cand = `${infDir}\\oem${n}.inf`;
		const have = await readGuestFile(c, cand);
		if (have === null) {
			dest = cand;
			break;
		}
		if (have.length === data.length && have.every((b, i) => b === data[i])) {
			if (c.arg(3) & SP_COPY_NOOVERWRITE) return c.fail(80); // ERROR_FILE_EXISTS
			dest = cand;
			break;
		}
	}
	if (!(await c.exists(dest))) {
		await ensureDir(c, infDir);
		try {
			await c.host.kernel.fs.writeFileBytes(c.winToPosix(dest), data);
		} catch {
			return c.fail(ERROR_ACCESS_DENIED);
		}
	}
	const [buf, size, comp] = [c.arg(4), c.arg(5), c.arg(7)];
	if (comp !== 0 && buf !== 0 && size > dest.length)
		c.mem.writeU32(comp, buf + (dest.lastIndexOf('\\') + 1) * (c.wide ? 2 : 1));
	retText(c, buf, size, c.arg(6), dest);
});

// ---------------------------------------------------------------------------
// setup logs: messages go nowhere, as with logging turned off

def(SA, 'SetupOpenLog', 1, (c) => c.ok());
def(SA, 'SetupCloseLog', 0, (c) => c.ret(0));
def(SA, aw('SetupLogError'), 2, (c) => c.ok());
def(SA, aw('SetupInitializeFileLog'), 2, (c) => c.ret(c.mem.heapAlloc(8, true)));
def(SA, 'SetupTerminateFileLog', 1, (c) => c.ok());
def(SA, aw('SetupLogFile'), 9, (c) => c.ok());
def(SA, aw('SetupRemoveFileLogEntry'), 3, (c) => c.ok());

// SetupQuerySourceList(Flags, List, Count): no installation sources are recorded
def(SA, aw('SetupQuerySourceList'), 3, (c) => {
	if (c.arg(1) === 0 || c.arg(2) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	c.mem.writeU32(c.arg(1), c.mem.heapAlloc(4, true));
	c.mem.writeU32(c.arg(2), 0);
	c.ok();
});
def(SA, aw('SetupFreeSourceList'), 2, (c) => {
	if (c.arg(0) !== 0) {
		const list = c.mem.readU32(c.arg(0));
		if (list !== 0) c.mem.heapFree(list);
		c.mem.writeU32(c.arg(0), 0);
	}
	c.ok();
});

// ---------------------------------------------------------------------------
// private helpers other system components import

// the session user is an administrator
def(SA, ['pSetupDoesUserHavePrivilege', 'DoesUserHavePrivilege'], 1, (c) => c.ok());
def(SA, ['pSetupIsUserAdmin', 'IsUserAdmin'], 0, (c) => c.ok());

let globalFlags = 0;
def(SA, 'pSetupGetGlobalFlags', 0, (c) => c.ret(globalFlags));
def(SA, 'pSetupSetGlobalFlags', 1, (c) => {
	globalFlags = c.arg(0);
	c.ret(0);
});

// pSetupGuidFromString(String, Guid): a Win32 error code
def(SA, 'pSetupGuidFromString', 2, (c) =>
	c.ret(c.arg(1) !== 0 && writeGuid(c.mem, c.arg(1), c.argStr(0, true)) ? 0 : 1705)
);

// pSetupStringFromGuid(Guid, String, StringSize)
def(SA, 'pSetupStringFromGuid', 3, (c) => {
	const g = readGuid(c.mem, c.arg(0));
	if (c.arg(2) < g.length + 1) return c.ret(ERROR_INSUFFICIENT_BUFFER);
	c.putStr(c.arg(1), g, c.arg(2), true);
	c.ret(0);
});

// pSetupConcatenatePaths(Target, Path, TargetBufferSize, RequiredSize)
def(SA, 'pSetupConcatenatePaths', 4, (c) => {
	const out = join(c.argStr(0, true), c.argStr(1, true));
	if (c.arg(3) !== 0) c.mem.writeU32(c.arg(3), out.length + 1);
	if (c.arg(2) < out.length + 1) {
		c.putStr(c.arg(0), out, c.arg(2), true);
		return c.ret(0);
	}
	c.putStr(c.arg(0), out, c.arg(2), true);
	c.ok();
});
// ---------------------------------------------------------------------------
// driver lists built from INF [Manufacturer] sections

const SPDIT_CLASSDRIVER = 1;
const SPDIT_COMPATDRIVER = 2;
const DI_ENUMSINGLEINF = 0x1_0000;
const DI_FLAGSEX_SETFAILEDINSTALL = 0x80;

// "mm/dd/yyyy[,w.x.y.z]" from DriverVer
export function parseDriverVer(text: string | null): { date: bigint; version: bigint } {
	if (!text) return { date: 0n, version: 0n };
	const [d, v] = text.split(',').map((s) => s.trim());
	let date = 0n;
	const m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(d ?? '');
	if (m) date = BigInt(Date.UTC(Number(m[3]), Number(m[1]) - 1, Number(m[2]))) * 10000n + 116444736000000000n;
	let version = 0n;
	if (v) {
		const parts = v.split('.').map((p) => BigInt(Number(p) & 0xffff || 0));
		while (parts.length < 4) parts.push(0n);
		version = (parts[0] << 48n) | (parts[1] << 32n) | (parts[2] << 16n) | parts[3];
	}
	return { date, version };
}

function modelsSection(inf: InfFile, base: string, decorations: string[]): string {
	const decos = decorations.map((d) => d.toLowerCase());
	for (const d of ['NTx86', 'NT']) {
		if ((decos.length === 0 || decos.includes(d.toLowerCase())) && inf.section(`${base}.${d}`))
			return `${base}.${d}`;
	}
	return base;
}

function driversFromInf(inf: InfFile, type: number, classGuid: string | null, ids: string[]): DrvInfo[] {
	const out: DrvInfo[] = [];
	const infGuid =
		inf.versionValue('ClassGUID')?.toUpperCase() ??
		(classGuidsFromName(inf.versionValue('Class') ?? '')[0] || null);
	if (type === SPDIT_CLASSDRIVER && classGuid !== null && infGuid !== classGuid.toUpperCase()) return out;
	const provider = inf.versionValue('Provider') ?? '';
	const { date, version } = parseDriverVer(inf.versionValue('DriverVer'));
	const wanted = ids.map((s) => s.toUpperCase());
	for (const mfgLine of inf.section('Manufacturer')?.lines ?? []) {
		const mfg = inf.subst(lineKey(mfgLine) ?? '');
		const fields = (mfgLine.key === null ? [] : mfgLine.fields).map((f) => inf.subst(f).trim());
		const base = fields[0] || mfg;
		const sec = modelsSection(inf, base, fields.slice(1));
		for (const model of inf.section(sec)?.lines ?? []) {
			if (model.key === null) continue;
			const [section, hwid, ...compat] = model.fields.map((f) => inf.subst(f).trim());
			if (!section) continue;
			const modelIds = [hwid ?? '', ...compat].filter((s) => s !== '');
			let rank = 0;
			if (type === SPDIT_COMPATDRIVER) {
				// a match on the device's first hardware id ranks best
				let best = -1;
				modelIds.forEach((mid, mi) => {
					const di = wanted.indexOf(mid.toUpperCase());
					if (di >= 0) {
						const r = (di === 0 ? 0 : 0x1000 + di) + (mi === 0 ? 0 : 0x100 + mi);
						if (best < 0 || r < best) best = r;
					}
				});
				if (best < 0) continue;
				rank = best;
			}
			out.push({
				reserved: nextDrvReserved++,
				type,
				desc: inf.subst(model.key),
				mfg,
				provider,
				date,
				version,
				infPath: inf.path,
				section,
				hardwareId: hwid ?? '',
				compatIds: compat.filter((s) => s !== ''),
				rank,
				installFlags: 0,
				privateData: 0,
			});
		}
	}
	return out;
}

async function infCandidates(c: CoverageCall, prm: InstallParams): Promise<string[]> {
	if (prm.flags & DI_ENUMSINGLEINF) return prm.driverPath ? [c.fullPath(prm.driverPath)] : [];
	const dir = prm.driverPath ? c.fullPath(prm.driverPath) : `${windir(c)}\\inf`;
	try {
		const names = await c.host.kernel.fs.readdir(c.winToPosix(dir));
		return names.filter((n: string) => /\.inf$/i.test(n)).map((n: string) => join(dir, n));
	} catch {
		return [];
	}
}

function hwIds(e: DevElem): string[] {
	const ids: string[] = [];
	for (const prop of [SPDRP_HARDWAREID, SPDRP_COMPATIBLEIDS]) {
		const v = e.props.get(prop);
		if (!v) continue;
		let cur = '';
		for (let i = 0; i + 1 < v.data.length; i += 2) {
			const ch = v.data[i] | (v.data[i + 1] << 8);
			if (ch === 0) {
				if (cur !== '') ids.push(cur);
				cur = '';
			} else cur += String.fromCharCode(ch);
		}
	}
	return ids;
}

// the driver list a (set, element) pair addresses
function driverHolder(c: CoverageCall): { s: DevSet; e: DevElem | null } | null {
	const s = getSet(c, c.arg(0));
	if (!s) {
		c.fail(ERROR_INVALID_HANDLE);
		return null;
	}
	if (c.arg(1) === 0) return { s, e: null };
	const r = setAndElem(c, 0, 1);
	return r ? { s, e: r.e } : null;
}

// SetupDiBuildDriverInfoList(DeviceInfoSet, DeviceInfoData, DriverType)
def(SA, 'SetupDiBuildDriverInfoList', 3, async (c) => {
	const hd = driverHolder(c);
	if (!hd) return;
	const type = c.arg(2);
	if (type !== SPDIT_CLASSDRIVER && type !== SPDIT_COMPATDRIVER) return c.fail(ERROR_INVALID_PARAMETER);
	if (type === SPDIT_COMPATDRIVER && !hd.e) return c.fail(ERROR_INVALID_PARAMETER);
	const prm = hd.e ? hd.e.params : hd.s.params;
	const classGuid = hd.e ? hd.e.classGuid : hd.s.classGuid;
	const ids = hd.e ? hwIds(hd.e) : [];
	const list: DrvInfo[] = [];
	for (const path of await infCandidates(c, prm)) {
		const r = await loadInf(c, path);
		if ('err' in r) continue;
		list.push(...driversFromInf(r.inf, type, classGuid, ids));
	}
	list.sort((a, b) => a.rank - b.rank);
	(hd.e ? hd.e.drivers : hd.s.drivers).set(type, list);
	c.ok();
});

def(SA, 'SetupDiDestroyDriverInfoList', 3, (c) => {
	const hd = driverHolder(c);
	if (!hd) return;
	const holder = hd.e ?? hd.s;
	const old = holder.drivers.get(c.arg(2)) ?? [];
	holder.drivers.delete(c.arg(2));
	if (holder.selectedDriver && old.includes(holder.selectedDriver)) holder.selectedDriver = null;
	c.ok();
});

// no driver search runs in the background, so there is none to cancel
def(SA, 'SetupDiCancelDriverInfoSearch', 1, (c) => c.fail(ERROR_INVALID_HANDLE));

// SP_DRVINFO_DATA { cbSize, DriverType, Reserved, Description[256], MfgName[256],
// ProviderName[256][, DriverDate, DriverVersion] }, packed
const drvInfoSizes = (wide: boolean): [number, number] => (wide ? [1548, 1564] : [780, 796]);

function writeDrvInfo(c: CoverageCall, p: number, d: DrvInfo): void {
	const cs = c.wide ? 2 : 1;
	c.mem.writeU32(p + 4, d.type);
	c.mem.writeU32(p + 8, d.reserved);
	c.putStr(p + 12, d.desc, 256);
	c.putStr(p + 12 + 256 * cs, d.mfg, 256);
	c.putStr(p + 12 + 512 * cs, d.provider, 256);
	if (c.mem.readU32(p) === drvInfoSizes(c.wide)[1]) {
		const off = 12 + 768 * cs;
		c.mem.writeU64(p + off, d.date);
		c.mem.writeU64(p + off + 8, d.version);
	}
}

function drvInfoOk(c: CoverageCall, p: number): boolean {
	return p !== 0 && drvInfoSizes(c.wide).includes(c.mem.readU32(p));
}

// the driver a caller's SP_DRVINFO_DATA names: by Reserved, else by its text
function findDriver(c: CoverageCall, holder: { drivers: Map<number, DrvInfo[]> }, p: number): DrvInfo | null {
	const type = c.mem.readU32(p + 4);
	const list = holder.drivers.get(type) ?? [];
	const reserved = c.mem.readU32(p + 8);
	if (reserved !== 0) return list.find((d) => d.reserved === reserved) ?? null;
	const cs = c.wide ? 2 : 1;
	const desc = c.str(p + 12, c.wide, 256).toLowerCase();
	const mfg = c.str(p + 12 + 256 * cs, c.wide, 256).toLowerCase();
	const prov = c.str(p + 12 + 512 * cs, c.wide, 256).toLowerCase();
	return (
		list.find(
			(d) => d.desc.toLowerCase() === desc && d.mfg.toLowerCase() === mfg && d.provider.toLowerCase() === prov
		) ?? null
	);
}

// SetupDiEnumDriverInfo(DeviceInfoSet, DeviceInfoData, DriverType, MemberIndex, DriverInfoData)
def(SA, aw('SetupDiEnumDriverInfo'), 5, (c) => {
	const hd = driverHolder(c);
	if (!hd) return;
	const p = c.arg(4);
	if (!drvInfoOk(c, p)) return c.fail(ERROR_INVALID_USER_BUFFER);
	const d = (hd.e ?? hd.s).drivers.get(c.arg(2))?.[c.arg(3)];
	if (!d) return c.fail(ERROR_NO_MORE_ITEMS);
	writeDrvInfo(c, p, d);
	c.ok();
});

def(SA, aw('SetupDiSetSelectedDriver'), 3, (c) => {
	const hd = driverHolder(c);
	if (!hd) return;
	const holder = hd.e ?? hd.s;
	const p = c.arg(2);
	if (p === 0) {
		holder.selectedDriver = null;
		return c.ok();
	}
	if (!drvInfoOk(c, p)) return c.fail(ERROR_INVALID_USER_BUFFER);
	const d = findDriver(c, holder, p);
	if (!d) return c.fail(ERROR_INVALID_PARAMETER);
	holder.selectedDriver = d;
	c.mem.writeU32(p + 8, d.reserved);
	c.ok();
});

def(SA, aw('SetupDiGetSelectedDriver'), 3, (c) => {
	const hd = driverHolder(c);
	if (!hd) return;
	const d = (hd.e ?? hd.s).selectedDriver;
	if (!d) return c.fail(ERROR_NO_DRIVER_SELECTED);
	if (!drvInfoOk(c, c.arg(2))) return c.fail(ERROR_INVALID_USER_BUFFER);
	writeDrvInfo(c, c.arg(2), d);
	c.ok();
});

// SetupDiGetDriverInfoDetail(DeviceInfoSet, DeviceInfoData, DriverInfoData,
// DriverInfoDetailData, DriverInfoDetailDataSize, RequiredSize): packed
// { cbSize, InfDate, CompatIDsOffset, CompatIDsLength, Reserved,
// SectionName[256], InfFileName[260], DrvDescription[256], HardwareID[] }
def(SA, aw('SetupDiGetDriverInfoDetail'), 6, (c) => {
	const hd = driverHolder(c);
	if (!hd) return;
	if (!drvInfoOk(c, c.arg(2))) return c.fail(ERROR_INVALID_USER_BUFFER);
	const d = findDriver(c, hd.e ?? hd.s, c.arg(2));
	if (!d) return c.fail(ERROR_INVALID_PARAMETER);
	const cs = c.wide ? 2 : 1;
	const hwOff = 24 + (256 + 260 + 256) * cs;
	const ids = `${d.hardwareId}\0${d.compatIds.map((s) => `${s}\0`).join('')}\0`;
	const need = hwOff + ids.length * cs;
	if (c.arg(5) !== 0) c.mem.writeU32(c.arg(5), need);
	const [p, size] = [c.arg(3), c.arg(4)];
	if (p === 0) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	if (c.mem.readU32(p) !== hwOff + cs) return c.fail(ERROR_INVALID_USER_BUFFER);
	if (size < hwOff + cs) return c.fail(ERROR_INVALID_USER_BUFFER);
	c.mem.writeU64(p + 4, d.date);
	c.mem.writeU32(p + 12, d.compatIds.length ? d.hardwareId.length + 1 : 0);
	c.mem.writeU32(p + 16, d.compatIds.length ? ids.length - d.hardwareId.length - 1 : 0);
	c.mem.writeU32(p + 20, 0);
	c.putStr(p + 24, d.section, 256);
	c.putStr(p + 24 + 256 * cs, d.infPath, 260);
	c.putStr(p + 24 + 516 * cs, d.desc, 256);
	const room = Math.floor((size - hwOff) / cs);
	writeChars(c, p + hwOff, ids.slice(0, room), c.wide);
	if (room < ids.length) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	c.ok();
});

// SP_DRVINSTALL_PARAMS { cbSize = 20, Rank, Flags, PrivateData, Reserved }
function drvInstallTarget(c: CoverageCall): DrvInfo | null {
	const hd = driverHolder(c);
	if (!hd) return null;
	if (!drvInfoOk(c, c.arg(2))) {
		c.fail(ERROR_INVALID_USER_BUFFER);
		return null;
	}
	const d = findDriver(c, hd.e ?? hd.s, c.arg(2));
	if (!d) c.fail(ERROR_INVALID_PARAMETER);
	if (d && (c.arg(3) === 0 || c.mem.readU32(c.arg(3)) !== 20)) {
		c.fail(ERROR_INVALID_USER_BUFFER);
		return null;
	}
	return d;
}

def(SA, aw('SetupDiGetDriverInstallParams'), 4, (c) => {
	const d = drvInstallTarget(c);
	if (!d) return;
	const p = c.arg(3);
	c.mem.writeU32(p + 4, d.rank);
	c.mem.writeU32(p + 8, d.installFlags);
	c.mem.writeU32(p + 12, d.privateData);
	c.mem.writeU32(p + 16, 0);
	c.ok();
});

def(SA, aw('SetupDiSetDriverInstallParams'), 4, (c) => {
	const d = drvInstallTarget(c);
	if (!d) return;
	const p = c.arg(3);
	d.rank = c.mem.readU32(p + 4);
	d.installFlags = c.mem.readU32(p + 8);
	d.privateData = c.mem.readU32(p + 12);
	c.ok();
});

// ---------------------------------------------------------------------------
// class installer: no class installer DLLs are registered, so each request
// gets its default handling

const DIF_SELECTDEVICE = 1;
const DIF_INSTALLDEVICE = 2;
const DIF_REMOVE = 5;
const DIF_SELECTBESTCOMPATDRV = 0x17;
const DIF_REGISTERDEVICE = 0x19;

async function installDevice(c: CoverageCall, e: DevElem): Promise<number> {
	const d = e.selectedDriver;
	if (!d) return e.params.flagsEx & DI_FLAGSEX_SETFAILEDINSTALL ? 0 : ERROR_NO_DRIVER_SELECTED;
	const r = await loadInf(c, d.infPath);
	if ('err' in r) return r.err;
	const hinf = openInfHandle(c, r.inf);
	const h = infHandles.get(hinf) as InfHandle;
	try {
		const section = actualSection(h, d.section);
		const drvKey = driverKeyFor(e, true) as string;
		const k = await regKey(c, HKEY_LOCAL_MACHINE, `${CCS}\\Control\\Class\\${drvKey}`, 0, true);
		if ('err' in k) return k.err;
		try {
			const err = await installSection(c, h, section, SPINST_REGISTRY | SPINST_FILES, k.hkey, '', 0, 0);
			if (err !== 0 && err !== ERROR_SECTION_NOT_FOUND) return err;
			await regSet(c, k.hkey, 'DriverDesc', REG_SZ, wideBytes(d.desc));
			await regSet(c, k.hkey, 'ProviderName', REG_SZ, wideBytes(d.provider));
			await regSet(c, k.hkey, 'InfPath', REG_SZ, wideBytes(baseOf(d.infPath)));
			await regSet(c, k.hkey, 'InfSection', REG_SZ, wideBytes(d.section));
			await regSet(c, k.hkey, 'MatchingDeviceId', REG_SZ, wideBytes(d.hardwareId.toLowerCase()));
		} finally {
			await regClose(c, k.hkey);
		}
		const service = sectionExists(h, `${section}.Services`)
			? await installServices(c, h, `${section}.Services`)
			: null;
		const ek = await regKey(c, HKEY_LOCAL_MACHINE, `${CCS}\\Enum\\${e.id}`, 0, true);
		if (!('err' in ek)) {
			const desc = deviceProperty(e, SPDRP_DEVICEDESC);
			await regSet(c, ek.hkey, 'DeviceDesc', REG_SZ, desc ? desc.data : wideBytes(d.desc));
			const hw = e.props.get(SPDRP_HARDWAREID);
			if (hw) await regSet(c, ek.hkey, 'HardwareID', REG_MULTI_SZ, hw.data);
			await regSet(c, ek.hkey, 'ClassGUID', REG_SZ, wideBytes(e.classGuid));
			const k2 = classByGuid(e.classGuid);
			if (k2) await regSet(c, ek.hkey, 'Class', REG_SZ, wideBytes(k2.name));
			await regSet(c, ek.hkey, 'Driver', REG_SZ, wideBytes(drvKey));
			await regSet(c, ek.hkey, 'Mfg', REG_SZ, wideBytes(d.mfg));
			if (service) await regSet(c, ek.hkey, 'Service', REG_SZ, wideBytes(service));
			await regClose(c, ek.hkey);
		}
		if (!e.props.has(SPDRP_DEVICEDESC)) e.props.set(SPDRP_DEVICEDESC, { type: REG_SZ, data: wideBytes(d.desc) });
		if (service) e.props.set(4, { type: REG_SZ, data: wideBytes(service) });
		e.registered = true;
		registeredDevices.set(e.id.toUpperCase(), e);
		installedDevices.add(e);
		return 0;
	} finally {
		const hh = infHandles.get(hinf);
		if (hh) {
			for (const f of hh.files) infFiles.delete(f);
			infHandles.delete(hinf);
		}
	}
}

const installedDevices = new WeakSet<DevElem>();

def(SA, 'SetupDiInstallDevice', 2, async (c) => {
	const r = setAndElem(c, 0, 1);
	if (!r) return;
	const err = await installDevice(c, r.e);
	if (err !== 0) return c.fail(err);
	c.ok();
});

function selectBestCompat(e: DevElem): boolean {
	const list = e.drivers.get(SPDIT_COMPATDRIVER) ?? [];
	if (list.length === 0) return false;
	e.selectedDriver = list.reduce((a, b) => (b.rank < a.rank ? b : a));
	return true;
}

def(SA, 'SetupDiSelectBestCompatDrv', 2, (c) => {
	const r = setAndElem(c, 0, 1);
	if (!r) return;
	if (!selectBestCompat(r.e)) return c.fail(ERROR_NO_COMPAT_DRIVERS);
	c.ok();
});

// SetupDiCallClassInstaller(InstallFunction, DeviceInfoSet, DeviceInfoData)
def(SA, 'SetupDiCallClassInstaller', 3, async (c) => {
	const s = getSet(c, c.arg(1));
	if (!s) return c.fail(ERROR_INVALID_HANDLE);
	const p = c.arg(2);
	let e: DevElem | null = null;
	if (p !== 0) {
		if (c.mem.readU32(p) !== DEVINFO_CB) return c.fail(ERROR_INVALID_USER_BUFFER);
		e = s.elems.find((x) => x.devInst === c.mem.readU32(p + 20)) ?? null;
		if (!e) return c.fail(ERROR_INVALID_PARAMETER);
	}
	const target = e ?? s.selected;
	switch (c.arg(0)) {
		case DIF_SELECTDEVICE:
			return c.fail(ERROR_CANCELLED);
		case DIF_SELECTBESTCOMPATDRV:
			if (!target) return c.fail(ERROR_NO_DEVICE_SELECTED);
			return selectBestCompat(target) ? c.ok() : c.fail(ERROR_NO_COMPAT_DRIVERS);
		case DIF_INSTALLDEVICE: {
			if (!target) return c.fail(ERROR_NO_DEVICE_SELECTED);
			const err = await installDevice(c, target);
			return err === 0 ? c.ok() : c.fail(err);
		}
		case DIF_REGISTERDEVICE:
			if (!target) return c.fail(ERROR_NO_DEVICE_SELECTED);
			target.registered = true;
			registeredDevices.set(target.id.toUpperCase(), target);
			return c.ok();
		case DIF_REMOVE:
			if (!target) return c.fail(ERROR_NO_DEVICE_SELECTED);
			if (!target.registered) return c.fail(ERROR_DEVINFO_NOT_REGISTERED);
			registeredDevices.delete(target.id.toUpperCase());
			target.registered = false;
			return c.ok();
		default:
			return c.ok();
	}
});

// property changes apply to the state kept here, so there is nothing more to do
def(SA, 'SetupDiChangeState', 2, (c) => {
	const r = setAndElem(c, 0, 1);
	if (!r) return;
	c.ok();
});

// no class or device icons are installed
def(SA, aw('SetupDiLoadClassIcon'), 3, (c) =>
	c.fail(guidArg(c, 0) === null ? ERROR_INVALID_PARAMETER : ERROR_NO_DEVICE_ICON)
);
def(SA, 'SetupDiLoadDeviceIcon', 6, (c) => (setAndElem(c, 0, 1) ? c.fail(ERROR_NO_DEVICE_ICON) : undefined));

// ---------------------------------------------------------------------------
// configuration manager: the root devnode HTREE\ROOT\0 (devnode 1), with the
// devices registered through SetupDi as its root-enumerated children

const CR_SUCCESS = 0;
const CR_INVALID_POINTER = 3;
const CR_INVALID_FLAG = 4;
const CR_INVALID_DEVNODE = 5;
const CR_INVALID_RES_DES = 6;
const CR_INVALID_LOG_CONF = 7;
const CR_NO_SUCH_DEVNODE = 0xd;
const CR_NO_MORE_LOG_CONF = 0xe;
const CR_NO_MORE_RES_DES = 0xf;
const CR_REMOVE_VETOED = 0x17;
const CR_BUFFER_SMALL = 0x1a;
const CR_INVALID_DEVICE_ID = 0x1e;
const CR_INVALID_DATA = 0x1f;
const CR_NO_MORE_HW_PROFILES = 0x23;
const CR_NO_SUCH_VALUE = 0x25;
const CR_MACHINE_UNAVAILABLE = 0x31;
const CR_NO_SUCH_DEVICE_INTERFACE = 0x37;
const ROOT_DEVNODE = 1;
const ROOT_ID = 'HTREE\\ROOT\\0';
const rootProps = new Map<number, StoredValue>();

const children = (): DevElem[] => [...registeredDevices.values()].sort((a, b) => a.devInst - b.devInst);
const devnodeElem = (dn: number): DevElem | undefined => children().find((e) => e.devInst === dn);
const devnodeValid = (dn: number): boolean => dn === ROOT_DEVNODE || devnodeElem(dn) !== undefined;
const devnodeId = (dn: number): string | null => (dn === ROOT_DEVNODE ? ROOT_ID : (devnodeElem(dn)?.id ?? null));

function locate(id: string): number {
	if (id === '' || id.toUpperCase() === ROOT_ID) return ROOT_DEVNODE;
	return registeredDevices.get(id.toUpperCase())?.devInst ?? 0;
}

const cfgDlls = [SA, CFG];

// CM_Locate_DevNode(pdnDevInst, pDeviceID, ulFlags[, hMachine])
for (const [fns, argc, dlls] of [
	[aw('CM_Locate_DevNode'), 3, [SA]],
	[aw('CM_Locate_DevNode_Ex'), 4, cfgDlls],
] as const) {
	def(dlls, fns, argc, (c) => {
		if (c.arg(0) === 0) return c.ret(CR_INVALID_POINTER);
		c.mem.writeU32(c.arg(0), 0);
		if (c.arg(2) & ~7) return c.ret(CR_INVALID_FLAG);
		const id = c.arg(1) === 0 ? '' : c.argStr(1);
		if (id !== '' && !validInstanceId(id)) return c.ret(CR_INVALID_DEVICE_ID);
		const dn = locate(id);
		if (dn === 0) return c.ret(CR_NO_SUCH_DEVNODE);
		c.mem.writeU32(c.arg(0), dn);
		c.ret(CR_SUCCESS);
	});
}

// CM_Get_Parent / CM_Get_Child / CM_Get_Sibling(pdnDevInst, dnDevInst, ulFlags[, hMachine])
function relative(c: CoverageCall, which: 'parent' | 'child' | 'sibling'): void {
	const [out, dn] = [c.arg(0), c.arg(1)];
	if (out === 0) return c.ret(CR_INVALID_POINTER);
	c.mem.writeU32(out, 0);
	if (!devnodeValid(dn)) return c.ret(CR_INVALID_DEVNODE);
	const kids = children();
	let r: number | undefined;
	if (which === 'parent') r = dn === ROOT_DEVNODE ? undefined : ROOT_DEVNODE;
	else if (which === 'child') r = dn === ROOT_DEVNODE ? kids[0]?.devInst : undefined;
	else if (dn !== ROOT_DEVNODE) r = kids[kids.findIndex((e) => e.devInst === dn) + 1]?.devInst;
	if (r === undefined) return c.ret(CR_NO_SUCH_DEVNODE);
	c.mem.writeU32(out, r);
	c.ret(CR_SUCCESS);
}

for (const which of ['parent', 'child', 'sibling'] as const) {
	const stem = `CM_Get_${which[0].toUpperCase()}${which.slice(1)}`;
	def(SA, stem, 3, (c) => relative(c, which));
	def(cfgDlls, `${stem}_Ex`, 4, (c) => relative(c, which));
}

// CM_Get_Device_ID(dnDevInst, Buffer, BufferLen, ulFlags[, hMachine])
function getDeviceId(c: CoverageCall): void {
	const id = devnodeId(c.arg(0));
	if (c.arg(1) === 0) return c.ret(CR_INVALID_POINTER);
	if (id === null) return c.ret(CR_INVALID_DEVNODE);
	if (c.arg(2) < id.length + 1) {
		c.putStr(c.arg(1), id, c.arg(2));
		return c.ret(CR_BUFFER_SMALL);
	}
	c.putStr(c.arg(1), id, c.arg(2));
	c.ret(CR_SUCCESS);
}
def(SA, aw('CM_Get_Device_ID'), 4, getDeviceId);
def(cfgDlls, aw('CM_Get_Device_ID_Ex'), 5, getDeviceId);

// CM_Get_Device_ID_Size(pulLen, dnDevInst, ulFlags[, hMachine]): length without the NUL
for (const [fn, argc] of [
	['CM_Get_Device_ID_Size', 3],
	['CM_Get_Device_ID_Size_Ex', 4],
] as const) {
	def(cfgDlls, fn, argc, (c) => {
		if (c.arg(0) === 0) return c.ret(CR_INVALID_POINTER);
		const id = devnodeId(c.arg(1));
		if (id === null) return c.ret(CR_INVALID_DEVNODE);
		c.mem.writeU32(c.arg(0), id.length);
		c.ret(CR_SUCCESS);
	});
}

const CM_GETIDLIST_FILTER_ENUMERATOR = 1;
const CM_GETIDLIST_FILTER_SERVICE = 2;
const CM_GETIDLIST_FILTER_BUSRELATIONS = 0x20;
const CM_GETIDLIST_FILTER_PRESENT = 0x100;
const CM_GETIDLIST_FILTER_CLASS = 0x200;

export function deviceIdList(
	all: Array<{ id: string; classGuid: string; service: string }>,
	filter: string,
	flags: number
): string[] {
	const f = filter.toUpperCase();
	if (flags & CM_GETIDLIST_FILTER_ENUMERATOR) {
		if (f === '') return all.map((d) => d.id);
		return all
			.filter((d) => d.id.toUpperCase().split('\\')[0] === f || d.id.toUpperCase().startsWith(`${f}\\`))
			.map((d) => d.id);
	}
	if (flags & CM_GETIDLIST_FILTER_SERVICE)
		return all.filter((d) => d.service.toUpperCase() === f && f !== '').map((d) => d.id);
	if (flags & CM_GETIDLIST_FILTER_CLASS) return all.filter((d) => d.classGuid.toUpperCase() === f).map((d) => d.id);
	if (flags & CM_GETIDLIST_FILTER_BUSRELATIONS)
		return f === ROOT_ID ? all.filter((d) => d.id !== ROOT_ID).map((d) => d.id) : [];
	if (flags & 0x1c) return [];
	if (flags & CM_GETIDLIST_FILTER_PRESENT || flags === 0) return all.map((d) => d.id);
	return [];
}

// CM_Get_Device_ID_List_Size(pulLen, pszFilter, ulFlags[, hMachine]): chars
// including the final NUL of the multi-sz
for (const [fns, argc] of [
	[aw('CM_Get_Device_ID_List_Size'), 3],
	[aw('CM_Get_Device_ID_List_Size_Ex'), 4],
] as const) {
	def(cfgDlls, fns, argc, (c) => {
		if (c.arg(0) === 0) return c.ret(CR_INVALID_POINTER);
		const pulLen = c.arg(0);
		const filter = c.arg(1) === 0 ? '' : c.argStr(1);
		const flags = c.arg(2);
		if (flags & ~0x3ff) return c.ret(CR_INVALID_FLAG);
		const ids = idListFor(filter, flags);
		c.mem.writeU32(pulLen, ids.reduce((n, s) => n + s.length + 1, 0) + 1);
		c.ret(CR_SUCCESS);
	});
}

function idListFor(filter: string, flags: number): string[] {
	const service = (e: DevElem): string => {
		const v = e.props.get(4);
		return v ? new TextDecoder('utf-16le').decode(v.data).replace(/\0+$/, '') : '';
	};
	const all = [
		{ id: ROOT_ID, classGuid: '', service: '' },
		...children().map((e) => ({ id: e.id, classGuid: e.classGuid, service: service(e) })),
	];
	return deviceIdList(all, filter, flags);
}

// CM_Get_Device_ID_List(pszFilter, Buffer, BufferLen, ulFlags[, hMachine])
for (const [fns, argc] of [
	[aw('CM_Get_Device_ID_List'), 4],
	[aw('CM_Get_Device_ID_List_Ex'), 5],
] as const) {
	def(cfgDlls, fns, argc, (c) => {
		if (c.arg(1) === 0 || c.arg(2) === 0) return c.ret(CR_INVALID_POINTER);
		if (c.arg(3) & ~0x3ff) return c.ret(CR_INVALID_FLAG);
		const ids = idListFor(c.arg(0) === 0 ? '' : c.argStr(0), c.arg(3));
		const text = `${ids.map((s) => `${s}\0`).join('')}\0`;
		if (c.arg(2) < text.length) return c.ret(CR_BUFFER_SMALL);
		writeChars(c, c.arg(1), text, c.wide);
		c.ret(CR_SUCCESS);
	});
}

// CM_Get_DevNode_Status(pulStatus, pulProblemNumber, dnDevInst, ulFlags[, hMachine])
const DN_ROOT_ENUMERATED = 1;
const DN_DRIVER_LOADED = 2;
const DN_STARTED = 8;
const DN_HAS_PROBLEM = 0x400;
const DN_NT_ENUMERATOR = 0x80_0000;
const DN_NT_DRIVER = 0x100_0000;
const CM_PROB_FAILED_INSTALL = 28;
for (const [fn, argc] of [
	['CM_Get_DevNode_Status', 4],
	['CM_Get_DevNode_Status_Ex', 5],
] as const) {
	def(cfgDlls, fn, argc, (c) => {
		if (c.arg(0) === 0 || c.arg(1) === 0) return c.ret(CR_INVALID_POINTER);
		const dn = c.arg(2);
		if (!devnodeValid(dn)) return c.ret(CR_INVALID_DEVNODE);
		let status = DN_DRIVER_LOADED | DN_STARTED | DN_NT_ENUMERATOR | DN_NT_DRIVER;
		let problem = 0;
		const e = devnodeElem(dn);
		if (e) {
			status = installedDevices.has(e) ? status | DN_ROOT_ENUMERATED : DN_ROOT_ENUMERATED | DN_HAS_PROBLEM;
			if (!installedDevices.has(e)) problem = CM_PROB_FAILED_INSTALL;
		}
		c.mem.writeU32(c.arg(0), status);
		c.mem.writeU32(c.arg(1), problem);
		c.ret(CR_SUCCESS);
	});
}

// CM_Get_DevNode_Registry_Property(dnDevInst, ulProperty, pulRegDataType, Buffer, pulLength, ulFlags[, hMachine]):
// CM_DRP_* is SPDRP_* plus one
for (const [fns, argc] of [
	[aw('CM_Get_DevNode_Registry_Property'), 6],
	[aw('CM_Get_DevNode_Registry_Property_Ex'), 7],
] as const) {
	def(cfgDlls, fns, argc, (c) => {
		const [dn, prop, ptype, buf, plen] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
		if (plen === 0) return c.ret(CR_INVALID_POINTER);
		if (prop === 0 || prop > SPDRP_MAXIMUM_PROPERTY) return c.ret(CR_INVALID_DATA);
		if (!devnodeValid(dn)) return c.ret(CR_INVALID_DEVNODE);
		const e = devnodeElem(dn);
		const v = e ? deviceProperty(e, prop - 1) : (rootProps.get(prop - 1) ?? null);
		if (!v) {
			c.mem.writeU32(plen, 0);
			return c.ret(CR_NO_SUCH_VALUE);
		}
		const data = !c.wide && isTextType(v.type) ? wideToAnsiBytes(v.data) : v.data;
		const room = c.mem.readU32(plen);
		c.mem.writeU32(plen, data.length);
		if (ptype !== 0) c.mem.writeU32(ptype, v.type);
		if (buf === 0 || room < data.length) return c.ret(CR_BUFFER_SMALL);
		c.mem.writeBytes(buf, data);
		c.ret(CR_SUCCESS);
	});
}

// CM_Set_DevNode_Registry_Property(dnDevInst, ulProperty, Buffer, ulLength, ulFlags[, hMachine])
for (const [fns, argc] of [
	[aw('CM_Set_DevNode_Registry_Property'), 5],
	[aw('CM_Set_DevNode_Registry_Property_Ex'), 6],
] as const) {
	def(cfgDlls, fns, argc, (c) => {
		const [dn, prop, buf, len] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
		if (!devnodeValid(dn)) return c.ret(CR_INVALID_DEVNODE);
		if (!SETTABLE.has(prop - 1)) return c.ret(CR_INVALID_DATA);
		const map = devnodeElem(dn)?.props ?? rootProps;
		if (buf === 0 || len === 0) {
			map.delete(prop - 1);
			return c.ret(CR_SUCCESS);
		}
		const type = prop - 1 === SPDRP_CONFIGFLAGS ? REG_DWORD : MULTI_SZ_PROPS.has(prop - 1) ? REG_MULTI_SZ : REG_SZ;
		let data: Uint8Array = c.mem.readBytes(buf, len).slice();
		if (!c.wide && type !== REG_DWORD) data = ansiToWideBytes(data);
		map.set(prop - 1, { type, data });
		c.ret(CR_SUCCESS);
	});
}

// logical configurations: no devnode holds resources
for (const [fn, argc] of [
	['CM_Get_First_Log_Conf', 3],
	['CM_Get_First_Log_Conf_Ex', 4],
] as const) {
	def(cfgDlls, fn, argc, (c) => {
		if (c.arg(0) !== 0) c.mem.writeU32(c.arg(0), 0);
		if (!devnodeValid(c.arg(1))) return c.ret(CR_INVALID_DEVNODE);
		c.ret(CR_NO_MORE_LOG_CONF);
	});
}
def(CFG, 'CM_Add_Empty_Log_Conf', 4, (c) => {
	if (c.arg(0) === 0) return c.ret(CR_INVALID_POINTER);
	c.mem.writeU32(c.arg(0), 0);
	c.ret(CR_INVALID_DEVNODE);
});
def(CFG, 'CM_Free_Log_Conf_Handle', 1, (c) => c.ret(CR_INVALID_LOG_CONF));
def(CFG, 'CM_Add_Res_Des', 6, (c) => c.ret(CR_INVALID_LOG_CONF));
def(CFG, 'CM_Get_Next_Res_Des', 5, (c) => {
	if (c.arg(0) !== 0) c.mem.writeU32(c.arg(0), 0);
	c.ret(c.arg(1) === 0 ? CR_INVALID_RES_DES : CR_NO_MORE_RES_DES);
});
def(CFG, 'CM_Get_Res_Des_Data_Size', 3, (c) => c.ret(CR_INVALID_RES_DES));
def(CFG, 'CM_Get_Res_Des_Data', 4, (c) => c.ret(CR_INVALID_RES_DES));
def(CFG, 'CM_Free_Res_Des_Handle', 1, (c) => c.ret(CR_INVALID_RES_DES));
def(CFG, 'CM_Modify_Res_Des', 6, (c) => c.ret(CR_INVALID_RES_DES));

// machines: only the local one is reachable
def(cfgDlls, 'CM_Connect_MachineW', 2, (c) => {
	if (c.arg(1) === 0) return c.ret(CR_INVALID_POINTER);
	const name = c.argStr(0).replace(/^\\\\/, '');
	const local = (c.host.env.get('COMPUTERNAME') ?? '').toLowerCase();
	if (name !== '' && name !== '.' && name.toLowerCase() !== local) {
		c.mem.writeU32(c.arg(1), 0);
		return c.ret(CR_MACHINE_UNAVAILABLE);
	}
	c.mem.writeU32(c.arg(1), c.mem.heapAlloc(8, true));
	c.ret(CR_SUCCESS);
});
def(cfgDlls, 'CM_Disconnect_Machine', 1, (c) => c.ret(CR_SUCCESS));

// hardware profiles: one, Profile 1; per-device flags round-trip
const hwProfFlags = new Map<string, number>();
def(cfgDlls, aw('CM_Get_HW_Prof_Flags_Ex'), 5, (c) => {
	if (c.arg(2) === 0) return c.ret(CR_INVALID_POINTER);
	const id = c.argStr(0).toUpperCase();
	if (locate(id) === 0) return c.ret(CR_NO_SUCH_DEVNODE);
	c.mem.writeU32(c.arg(2), hwProfFlags.get(`${id}:${c.arg(1) || 1}`) ?? 0);
	c.ret(CR_SUCCESS);
});
def(cfgDlls, aw('CM_Set_HW_Prof_Flags_Ex'), 5, (c) => {
	const id = c.argStr(0).toUpperCase();
	if (locate(id) === 0) return c.ret(CR_NO_SUCH_DEVNODE);
	hwProfFlags.set(`${id}:${c.arg(1) || 1}`, c.arg(2));
	c.ret(CR_SUCCESS);
});
// HWPROFILEINFO { ulHWPI_Ordinal, szHWPI_FriendlyName[80], dwHWPI_Flags }
def(cfgDlls, aw('CM_Get_Hardware_Profile_Info_Ex'), 4, (c) => {
	const p = c.arg(1);
	if (p === 0) return c.ret(CR_INVALID_POINTER);
	if (c.arg(0) !== 0 && c.arg(0) !== 0xffff_ffff) return c.ret(CR_NO_MORE_HW_PROFILES);
	const cs = c.wide ? 2 : 1;
	c.mem.writeU32(p, 1);
	c.putStr(p + 4, 'Profile 1', 80);
	c.mem.writeU32(p + 4 + 80 * cs, 0);
	c.ret(CR_SUCCESS);
});

def(cfgDlls, 'CM_Reenumerate_DevNode_Ex', 3, (c) => c.ret(devnodeValid(c.arg(0)) ? CR_SUCCESS : CR_INVALID_DEVNODE));
def(cfgDlls, 'CM_Setup_DevNode', 2, (c) => c.ret(devnodeValid(c.arg(0)) ? CR_SUCCESS : CR_INVALID_DEVNODE));

// CM_Query_And_Remove_SubTree(dnAncestor, pVetoType, pszVetoName, ulNameLength, ulFlags):
// a registered device is removed; the root cannot be
def(cfgDlls, aw('CM_Query_And_Remove_SubTree'), 5, (c) => {
	const dn = c.arg(0);
	if (!devnodeValid(dn)) return c.ret(CR_INVALID_DEVNODE);
	if (c.arg(1) !== 0) c.mem.writeU32(c.arg(1), dn === ROOT_DEVNODE ? 9 : 0); // PNP_VetoIllegalDeviceRequest
	if (dn === ROOT_DEVNODE) return c.ret(CR_REMOVE_VETOED);
	const e = devnodeElem(dn) as DevElem;
	registeredDevices.delete(e.id.toUpperCase());
	e.registered = false;
	c.ret(CR_SUCCESS);
});

// CM_Enumerate_Classes(ulClassIndex, ClassGuid, ulFlags)
def(cfgDlls, 'CM_Enumerate_Classes', 3, (c) => {
	if (c.arg(1) === 0) return c.ret(CR_INVALID_POINTER);
	const k = allClasses()[c.arg(0)];
	if (!k) return c.ret(CR_NO_SUCH_VALUE);
	writeGuid(c.mem, c.arg(1), k.guid);
	c.ret(CR_SUCCESS);
});

def(cfgDlls, 'CM_Get_Device_Interface_AliasW', 5, (c) => c.ret(CR_NO_SUCH_DEVICE_INTERFACE));
def(CFG, 'CM_Get_Device_Interface_PropertyW', 6, (c) => c.ret(CR_NO_SUCH_DEVICE_INTERFACE));

// no device installation is ever pending
def(cfgDlls, 'CMP_WaitNoPendingInstallEvents', 1, (c) => c.ret(0));
