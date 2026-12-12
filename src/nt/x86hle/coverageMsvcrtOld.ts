// The Visual C++ 4.x runtime as msvcrt40.dll (and msvcrt20.dll, msvcirt.dll)
// exported it, beyond what msvcrt.dll shares with it:
//
// - the pre-standard iostream library: ios, istream, ostream, the file streams
//   over filebuf and the string streams over strstreambuf. Objects keep the
//   layout of the VC 4 headers because application code inlines member access
//   (rdbuf, good, width, sputc, getline). Classes deriving from ios reach it
//   through a vbtable, constructors take the hidden "most derived" flag after
//   their arguments, and every streambuf carries an 11 slot vtable of HLE
//   thunks, so an inline sputc that hits a full buffer calls overflow here.
//   A streambuf subclass written by the application is reached through its own
//   vtable. ios and streambuf both hold a critical section that inline lock()
//   enters through _mtlock, so the members here take the same locks.
// - the static data members filebuf::binary, filebuf::openprot and
//   ios::x_statebuf, the time zone and version variables behind __p__daylight
//   and friends, the Pentium FDIV workaround helpers, the single byte code
//   page _ismbc* tests and _mtlock/_mtunlock.
//
// File I/O goes through the CRT descriptor calls (_sopen, _read, _write,
// _lseek), which do no CR/LF translation in this HLE, so filebuf::sync seeks
// back by the unread byte count alone.

import { CoverageCall, def, defCdecl, defForward } from './apiCoverageCore';
import type { CoverageHost } from './apiCoverageCore';
import { registerCrtDataExport } from './msvcrtStdio';

// every DLL that carries the C runtime exports
const CRT = [
	'msvcrt.dll',
	'crtdll.dll',
	'msvcrt10.dll',
	'msvcrt20.dll',
	'msvcrt40.dll',
	'msvcr70.dll',
	'msvcr71.dll',
	'msvcr80.dll',
	'msvcr90.dll',
	'msvcr100.dll',
	'msvcr110.dll',
	'msvcr120.dll',
	'pncrt.dll',
];
// the DLLs that exported the old iostream classes
const IOS_DLLS = ['msvcrt40.dll', 'msvcrt20.dll', 'msvcirt.dll'];
// vtable thunks of the classes implemented here
const VT_DLL = 'vibe-msvcirt.dll';

const EOF = -1;

// ios::io_state
const GOODBIT = 0;
const EOFBIT = 1;
const FAILBIT = 2;
const BADBIT = 4;
// ios::open_mode
const OM_IN = 0x01;
const OM_OUT = 0x02;
const OM_ATE = 0x04;
const OM_APP = 0x08;
const OM_TRUNC = 0x10;
const OM_NOCREATE = 0x20;
const OM_NOREPLACE = 0x40;
const OM_BINARY = 0x80;
// ios format flags
const F_SKIPWS = 0x0001;
const F_LEFT = 0x0002;
const F_INTERNAL = 0x0008;
const F_OCT = 0x0020;
const F_HEX = 0x0040;
const F_SHOWBASE = 0x0080;
const F_UPPERCASE = 0x0200;
const F_SHOWPOS = 0x0400;
const F_UNITBUF = 0x2000;
const F_STDIO = 0x4000;
// ios::seek_dir
const SEEK_BEG = 0;
const SEEK_CUR = 1;
const SEEK_END = 2;

// <fcntl.h> and <share.h>
const O_RDONLY = 0x0000;
const O_WRONLY = 0x0001;
const O_RDWR = 0x0002;
const O_APPEND = 0x0008;
const O_CREAT = 0x0100;
const O_TRUNC = 0x0200;
const O_EXCL = 0x0400;
const O_TEXT = 0x4000;
const O_BINARY = 0x8000;
const SH_DENYRW = 0x10;
const SH_DENYWR = 0x20;
const SH_DENYRD = 0x30;
const SH_DENYNO = 0x40;
const S_IREAD_IWRITE = 0x180;

// filebuf static constants (fstream.h)
const FILEBUF_OPENPROT = 0o644;
const FILEBUF_SH_NONE = 0o4000;
const FILEBUF_SH_READ = 0o5000;
const FILEBUF_SH_WRITE = 0o6000;
const BUFSIZ = 512;

// class ios
const IOS_VFPTR = 0x00;
const IOS_BP = 0x04;
const IOS_STATE = 0x08;
const IOS_DELBUF = 0x1c;
const IOS_TIE = 0x20;
const IOS_FLAGS = 0x24;
const IOS_PRECISION = 0x28;
const IOS_FILL = 0x2c;
const IOS_WIDTH = 0x30;
const IOS_LOCKFLG = 0x34;
const IOS_LOCK = 0x38;
const IOS_SIZE = 0x50;
// class streambuf
const SB_VFPTR = 0x00;
const SB_FALLOC = 0x04;
const SB_FUNBUF = 0x08;
const SB_LASTC = 0x0c;
const SB_BASE = 0x10;
const SB_EBUF = 0x14;
const SB_PBASE = 0x18;
const SB_PPTR = 0x1c;
const SB_EPPTR = 0x20;
const SB_EBACK = 0x24;
const SB_GPTR = 0x28;
const SB_EGPTR = 0x2c;
const SB_LOCKFLG = 0x30;
const SB_LOCK = 0x34;
const SB_SIZE = 0x4c;
// class filebuf : streambuf
const FB_FD = 0x4c;
const FB_OPENED = 0x50;
const FB_SIZE = 0x54;
// class strstreambuf : streambuf
const SSB_DYNAMIC = 0x4c;
const SSB_BUFMIN = 0x50;
const SSB_STATIC = 0x58;
const SSB_ALLOC = 0x5c;
const SSB_FREE = 0x60;
const SSB_SIZE = 0x64;
// class istream : virtual ios { vbptr, _fGline, x_gcount }
const IS_FGLINE = 0x04;
const IS_GCOUNT = 0x08;
const IS_IOS = 0x0c;
// class ostream : virtual ios { vbptr, x_floatused }
const OS_FLOATUSED = 0x04;
const OS_IOS = 0x08;
// class iostream : istream, ostream
const IOSTREAM_OS = 0x0c;
const IOSTREAM_IOS = 0x14;

// streambuf vtable slots
const V_DTOR = 0;
const V_SYNC = 1;
const V_SETBUF = 2;
const V_SEEKOFF = 3;
const V_SEEKPOS = 4;
const V_XSPUTN = 5;
const V_XSGETN = 6;
const V_OVERFLOW = 7;
const V_UNDERFLOW = 8;
const V_PBACKFAIL = 9;
const V_DOALLOCATE = 10;

// ---------------------------------------------------------------------------
// static data members and CRT variables, resolved at load by patchDataImports

registerCrtDataExport('?binary@filebuf@@2HB', 4, (m, a) => m.writeU32(a, O_BINARY));
registerCrtDataExport('?text@filebuf@@2HB', 4, (m, a) => m.writeU32(a, O_TEXT));
registerCrtDataExport('?openprot@filebuf@@2HB', 4, (m, a) => m.writeU32(a, FILEBUF_OPENPROT));
registerCrtDataExport('?sh_none@filebuf@@2HB', 4, (m, a) => m.writeU32(a, FILEBUF_SH_NONE));
registerCrtDataExport('?sh_read@filebuf@@2HB', 4, (m, a) => m.writeU32(a, FILEBUF_SH_READ));
registerCrtDataExport('?sh_write@filebuf@@2HB', 4, (m, a) => m.writeU32(a, FILEBUF_SH_WRITE));
registerCrtDataExport('?basefield@ios@@2JB', 4, (m, a) => m.writeU32(a, 0x70));
registerCrtDataExport('?adjustfield@ios@@2JB', 4, (m, a) => m.writeU32(a, 0x0e));
registerCrtDataExport('?floatfield@ios@@2JB', 4, (m, a) => m.writeU32(a, 0x1800));
// long ios::x_statebuf[MAXINDEX + 1], the iword/pword slots xalloc hands out
const XSTATEBUF = '?x_statebuf@ios@@0PAJA';
const MAXINDEX = 7;
registerCrtDataExport(XSTATEBUF, (MAXINDEX + 1) * 4);

// the time zone the CRT time functions use (_get_timezone answers the same)
registerCrtDataExport('_timezone', 4, (m, a) => m.writeU32(a, (new Date().getTimezoneOffset() * 60) >>> 0));
registerCrtDataExport('_daylight', 4, (m, a) => m.writeU32(a, 0));
registerCrtDataExport('_dstbias', 4, (m, a) => m.writeU32(a, -3600 >>> 0));
registerCrtDataExport('_tzname', 8, (m, a) => {
	for (let i = 0; i < 2; i++) {
		const s = m.heapAlloc(64, true);
		m.writeCString(s, 'UTC', 64);
		m.writeU32(a + i * 4, s);
	}
});
// the version the loader reports for the other CRT version variables
registerCrtDataExport('_winmajor', 4, (m, a) => m.writeU32(a, 5));
registerCrtDataExport('_winminor', 4, (m, a) => m.writeU32(a, 1));
registerCrtDataExport('_winver', 4, (m, a) => m.writeU32(a, 0x0501));
registerCrtDataExport('_osver', 4, (m, a) => m.writeU32(a, 2600));

interface StdioView {
	getDataExportAddress(name: string): number | null;
}
const dataAddr = (c: CoverageCall, name: string): number =>
	(c.host as unknown as { msvcrt: StdioView }).msvcrt.getDataExportAddress(name) ?? 0;

for (const [fn, name] of [
	['__p__daylight', '_daylight'],
	['__p__timezone', '_timezone'],
	['__p__tzname', '_tzname'],
	['__p__dstbias', '_dstbias'],
	['__p__winmajor', '_winmajor'],
	['__p__winminor', '_winminor'],
	['__p__winver', '_winver'],
	['__p__osver', '_osver'],
	['__p__mbctype', '_mbctype'],
	['__p__pwctype', '_pwctype'],
] as const) {
	defCdecl(CRT, fn, (c) => c.ret(dataAddr(c, name)));
}

// ---------------------------------------------------------------------------
// old CRT helpers

// _mtlock(PRTL_CRITICAL_SECTION): the lock inline ios::lock() and streambuf::lock() take
defCdecl(CRT, '_mtlock', async (c) => {
	await c.callHle('kernel32.dll', 'EnterCriticalSection', [c.arg(0)]);
	c.ret(0);
});
defCdecl(CRT, '_mtunlock', async (c) => {
	await c.callHle('kernel32.dll', 'LeaveCriticalSection', [c.arg(0)]);
	c.ret(0);
});

// the multibyte code page is single byte (__mb_cur_max 1), so a code above
// 0xFF is no character and the rest answer like the C locale ctype tests
const sbcs = (test: (ch: number) => boolean) => (c: CoverageCall) => {
	const ch = c.arg(0);
	c.ret(ch <= 0xff && test(ch) ? 1 : 0);
};
const isUpper = (ch: number): boolean => ch >= 0x41 && ch <= 0x5a;
const isLower = (ch: number): boolean => ch >= 0x61 && ch <= 0x7a;
const isDigit = (ch: number): boolean => ch >= 0x30 && ch <= 0x39;
const isSpace = (ch: number): boolean => ch === 0x20 || (ch >= 0x09 && ch <= 0x0d);
const isPunct = (ch: number): boolean => ch > 0x20 && ch < 0x7f && !isUpper(ch) && !isLower(ch) && !isDigit(ch);
defCdecl(CRT, '_ismbcalnum', sbcs((ch) => isUpper(ch) || isLower(ch) || isDigit(ch)));
defCdecl(CRT, '_ismbcalpha', sbcs((ch) => isUpper(ch) || isLower(ch)));
defCdecl(CRT, '_ismbcdigit', sbcs(isDigit));
defCdecl(CRT, '_ismbcspace', sbcs(isSpace));
defCdecl(CRT, '_ismbcupper', sbcs(isUpper));
defCdecl(CRT, '_ismbclower', sbcs(isLower));
defCdecl(CRT, '_ismbcpunct', sbcs(isPunct));
defCdecl(CRT, '_ismbcgraph', sbcs((ch) => ch > 0x20 && ch < 0x7f));
defCdecl(CRT, '_ismbcprint', sbcs((ch) => ch >= 0x20 && ch < 0x7f));
// JIS level 0 (non Kanji) needs code page 932
defCdecl(CRT, '_ismbcl0', (c) => c.ret(0));

// with a single byte code page the _mbs functions are the str functions
for (const dll of CRT) {
	defForward(dll, '_mbspbrk', dll, 'strpbrk');
	defForward(dll, '_mbscoll', dll, 'strcoll');
	defForward(dll, '_mbsicoll', dll, '_stricoll');
	defForward(dll, '_mbsncoll', dll, '_strncoll');
	defForward(dll, '_mbsnbcoll', dll, '_strncoll');
	defForward(dll, '_mbsnicoll', dll, '_strnicoll');
	defForward(dll, '_mbsnbicoll', dll, '_strnicoll');
	// the child gets the shell's environment (see _spawnve), and the list form
	// reads its arguments up to the NULL before envp, so the frames are the same
	for (const w of ['', 'w']) {
		defForward(dll, `_${w}spawnle`, dll, `_${w}spawnl`);
		defForward(dll, `_${w}spawnlpe`, dll, `_${w}spawnlp`);
		defForward(dll, `_${w}execle`, dll, `_${w}execl`);
		defForward(dll, `_${w}execlpe`, dll, `_${w}execlp`);
	}
}

// ?_set_se_translator: the translator a thread installs for its SEH exceptions.
// It is kept per thread and handed back to the next caller; the C++ frame
// handler does not call it, so a structured exception is caught by catch(...)
// the way it is for /EHa code without a translator.
const seTranslators = new WeakMap<CoverageHost, Map<number, number>>();
defCdecl(CRT, '?_set_se_translator@@YAP6AXIPAU_EXCEPTION_POINTERS@@@ZP6AXI0@Z@Z', async (c) => {
	let map = seTranslators.get(c.host);
	if (!map) seTranslators.set(c.host, (map = new Map()));
	const tid = await c.callHle('kernel32.dll', 'GetCurrentThreadId', []);
	const prev = map.get(tid) ?? 0;
	map.set(tid, c.arg(0));
	c.ret(prev);
});

// ---------------------------------------------------------------------------
// Pentium FDIV workaround helpers (/QIfdiv). They divide on the x87 stack and
// keep every general register; the memory forms are stdcall over the operand.

interface Fpu {
	fpuGet(i: number): number;
	fpuSet(i: number, v: number): void;
	fpuPush(v: number): void;
	fpuPop(): number;
}
const fpu = (c: CoverageCall): Fpu => c.cpu as unknown as Fpu;
const keepEax = (c: CoverageCall): void => c.ret(c.cpu.eax);

const memOperand = (c: CoverageCall, kind: 'm16i' | 'm32' | 'm32i' | 'm64'): number => {
	const p = (c.cpu.esp + 4) >>> 0;
	switch (kind) {
		case 'm16i':
			return c.mem.readI16(p);
		case 'm32':
			return c.mem.readF32(p);
		case 'm32i':
			return c.mem.readI32(p);
		default:
			return c.mem.readF64(p);
	}
};
for (const kind of ['m16i', 'm32', 'm32i', 'm64'] as const) {
	const argc = kind === 'm64' ? 2 : 1;
	def(CRT, `_adj_fdiv_${kind}`, argc, (c) => {
		const f = fpu(c);
		f.fpuSet(0, f.fpuGet(0) / memOperand(c, kind));
		keepEax(c);
	});
	def(CRT, `_adj_fdivr_${kind}`, argc, (c) => {
		const f = fpu(c);
		f.fpuSet(0, memOperand(c, kind) / f.fpuGet(0));
		keepEax(c);
	});
}

// _adj_fdiv_r: EAX selects the register form, i * 8 + v for ST(i) with v
// 0 FDIV ST,ST(i), 2 FDIVR ST,ST(i), 4 FDIV ST(i),ST, 5 FDIVP ST(i),ST,
// 6 FDIVR ST(i),ST, 7 FDIVRP ST(i),ST; the helper leaves EAX masked to 6 bits
export function fdivRegisterForm(f: Fpu, sel: number): void {
	const i = (sel >> 3) & 7;
	const v = sel & 7;
	const st0 = f.fpuGet(0);
	const sti = f.fpuGet(i);
	switch (v) {
		case 0:
			f.fpuSet(0, st0 / sti);
			break;
		case 2:
			f.fpuSet(0, sti / st0);
			break;
		case 4:
			f.fpuSet(i, sti / st0);
			break;
		case 5:
			f.fpuSet(i, sti / st0);
			f.fpuPop();
			break;
		case 6:
			f.fpuSet(i, st0 / sti);
			break;
		case 7:
			f.fpuSet(i, st0 / sti);
			f.fpuPop();
			break;
		default:
			break;
	}
}
def(CRT, '_adj_fdiv_r', 0, (c) => {
	const sel = c.cpu.eax & 0x3f;
	fdivRegisterForm(fpu(c), sel);
	c.ret(sel);
});
// FDIVP ST(1),ST and FDIVRP ST(1),ST
def(CRT, ['_safe_fdiv', '_safe_fdivr'], 0, (c) => {
	const f = fpu(c);
	const st0 = f.fpuPop();
	f.fpuSet(0, c.fn === '_safe_fdiv' ? f.fpuGet(0) / st0 : st0 / f.fpuGet(0));
	keepEax(c);
});
// FPREM truncates the quotient, FPREM1 rounds it to nearest; the reduction is complete
def(CRT, ['_adj_fprem', '_safe_fprem'], 0, (c) => {
	const f = fpu(c);
	f.fpuSet(0, f.fpuGet(0) % f.fpuGet(1));
	keepEax(c);
});
def(CRT, ['_adj_fprem1', '_safe_fprem1'], 0, (c) => {
	const f = fpu(c);
	const a = f.fpuGet(0);
	const b = f.fpuGet(1);
	const q = Math.round(a / b);
	f.fpuSet(0, a - q * b);
	keepEax(c);
});
// FPATAN: ST(1) = atan2(ST(1), ST(0)) and pop; FPTAN: ST(0) = tan, push 1.0
def(CRT, '_adj_fpatan', 0, (c) => {
	const f = fpu(c);
	const x = f.fpuPop();
	f.fpuSet(0, Math.atan2(f.fpuGet(0), x));
	keepEax(c);
});
def(CRT, '_adj_fptan', 0, (c) => {
	const f = fpu(c);
	f.fpuSet(0, Math.tan(f.fpuGet(0)));
	f.fpuPush(1);
	keepEax(c);
});

// ---------------------------------------------------------------------------
// iostream plumbing

type Impl = (c: CoverageCall, self: number, args: number[]) => number | Promise<number>;

interface IosState {
	// streambuf vtables by class, and the JS behind each of their thunks
	sbVtables: Map<string, number>;
	thunkImpl: Map<number, Impl>;
	// ios vtables (one slot, the vector deleting destructor) and vbtables
	iosVtables: Map<string, number>;
	vbtables: Map<number, number>;
	curIndex: number;
}
const iosStates = new WeakMap<CoverageHost, IosState>();
const iosState = (c: CoverageCall): IosState => {
	let s = iosStates.get(c.host);
	if (!s) {
		s = { sbVtables: new Map(), thunkImpl: new Map(), iosVtables: new Map(), vbtables: new Map(), curIndex: -1 };
		iosStates.set(c.host, s);
	}
	return s;
};

const r32 = (c: CoverageCall, a: number): number => c.mem.readU32(a >>> 0) >>> 0;
const i32 = (c: CoverageCall, a: number): number => c.mem.readI32(a >>> 0);
const w32 = (c: CoverageCall, a: number, v: number): void => c.mem.writeU32(a >>> 0, v >>> 0);

// a vbtable { 0, offset of the virtual base ios from the vbptr }
function vbtable(c: CoverageCall, offset: number): number {
	const st = iosState(c);
	let t = st.vbtables.get(offset);
	if (t === undefined) {
		t = c.mem.heapAlloc(8, true);
		w32(c, t + 4, offset);
		st.vbtables.set(offset, t);
	}
	return t;
}
// the ios subobject of an istream or ostream subobject
const iosOf = (c: CoverageCall, self: number): number => (self + i32(c, r32(c, self) + 4)) >>> 0;

// thiscall into guest code: `this` in ECX, the callee pops its arguments
async function callThis(c: CoverageCall, addr: number, self: number, args: readonly number[]): Promise<number> {
	const cpu = c.cpu;
	const saved = [cpu.ecx, cpu.ebx, cpu.esi, cpu.edi, cpu.ebp];
	cpu.ecx = self >>> 0;
	try {
		return (await c.callGuest(addr, args)) >>> 0;
	} finally {
		[cpu.ecx, cpu.ebx, cpu.esi, cpu.edi, cpu.ebp] = saved;
	}
}

// a virtual call on a streambuf: our classes run their JS directly, a class of
// the application runs its own code
async function vcall(c: CoverageCall, sb: number, slot: number, args: number[] = []): Promise<number> {
	const fn = r32(c, r32(c, sb + SB_VFPTR) + slot * 4);
	const impl = iosState(c).thunkImpl.get(fn);
	const r = impl ? await impl(c, sb, args) : await callThis(c, fn, sb, args);
	return r | 0;
}

const opNew = (c: CoverageCall, n: number): Promise<number> => c.callHle('msvcrt.dll', '??2@YAPAXI@Z', [n]);
const opDelete = async (c: CoverageCall, p: number): Promise<void> => {
	if (p !== 0) await c.callHle('msvcrt.dll', '??3@YAXPAX@Z', [p]);
};
const csInit = (c: CoverageCall, p: number): Promise<number> =>
	c.callHle('kernel32.dll', 'InitializeCriticalSection', [p]);
const csDelete = (c: CoverageCall, p: number): Promise<number> => c.callHle('kernel32.dll', 'DeleteCriticalSection', [p]);
const crtCall = (c: CoverageCall, fn: string, args: number[]): Promise<number> => c.callHle('msvcrt.dll', fn, args);

// ios::lock/unlock and lockbuf/unlockbuf: LockFlg < 0 asks for the lock
async function iosLock(c: CoverageCall, ios: number, on: boolean): Promise<void> {
	if (i32(c, ios + IOS_LOCKFLG) < 0)
		await c.callHle('kernel32.dll', on ? 'EnterCriticalSection' : 'LeaveCriticalSection', [ios + IOS_LOCK]);
}
async function sbLock(c: CoverageCall, sb: number, on: boolean): Promise<void> {
	if (sb !== 0 && i32(c, sb + SB_LOCKFLG) < 0)
		await c.callHle('kernel32.dll', on ? 'EnterCriticalSection' : 'LeaveCriticalSection', [sb + SB_LOCK]);
}

// ---------------------------------------------------------------------------
// streambuf: the non-virtual members and the base class virtuals

const sbGet = (c: CoverageCall, sb: number, f: number): number => r32(c, sb + f);
const sbSet = (c: CoverageCall, sb: number, f: number, v: number): void => w32(c, sb + f, v);
const unbuffered = (c: CoverageCall, sb: number): boolean => i32(c, sb + SB_FUNBUF) !== 0;
const inAvail = (c: CoverageCall, sb: number): number => {
	const g = sbGet(c, sb, SB_GPTR);
	const eg = sbGet(c, sb, SB_EGPTR);
	return g < eg ? eg - g : 0;
};
const outWaiting = (c: CoverageCall, sb: number): number => {
	const p = sbGet(c, sb, SB_PPTR);
	const pb = sbGet(c, sb, SB_PBASE);
	return p >= pb ? p - pb : 0;
};
const blen = (c: CoverageCall, sb: number): number => {
	const b = sbGet(c, sb, SB_BASE);
	const e = sbGet(c, sb, SB_EBUF);
	return e > b ? e - b : 0;
};
function setg(c: CoverageCall, sb: number, eb: number, g: number, eg: number): void {
	sbSet(c, sb, SB_EBACK, eb);
	sbSet(c, sb, SB_GPTR, g);
	sbSet(c, sb, SB_EGPTR, eg);
	w32(c, sb + SB_LASTC, EOF);
}
function setp(c: CoverageCall, sb: number, p: number, ep: number): void {
	sbSet(c, sb, SB_PBASE, p);
	sbSet(c, sb, SB_PPTR, p);
	sbSet(c, sb, SB_EPPTR, ep);
}
const pbump = (c: CoverageCall, sb: number, n: number): void => {
	if (sbGet(c, sb, SB_EPPTR) !== 0) sbSet(c, sb, SB_PPTR, sbGet(c, sb, SB_PPTR) + n);
};
const gbump = (c: CoverageCall, sb: number, n: number): void => {
	if (sbGet(c, sb, SB_EGPTR) !== 0) sbSet(c, sb, SB_GPTR, sbGet(c, sb, SB_GPTR) + n);
};
async function setb(c: CoverageCall, sb: number, b: number, eb: number, alloc: number): Promise<void> {
	if (i32(c, sb + SB_FALLOC) !== 0 && sbGet(c, sb, SB_BASE) !== 0) await opDelete(c, sbGet(c, sb, SB_BASE));
	sbSet(c, sb, SB_BASE, b);
	w32(c, sb + SB_FALLOC, alloc);
	sbSet(c, sb, SB_EBUF, eb);
}
async function allocate(c: CoverageCall, sb: number): Promise<number> {
	if (unbuffered(c, sb) || sbGet(c, sb, SB_BASE) !== 0) return 0;
	if ((await vcall(c, sb, V_DOALLOCATE)) === EOF) return EOF;
	return 1;
}

async function sputc(c: CoverageCall, sb: number, ch: number): Promise<number> {
	const p = sbGet(c, sb, SB_PPTR);
	if (p < sbGet(c, sb, SB_EPPTR)) {
		c.mem.writeU8(p, ch);
		sbSet(c, sb, SB_PPTR, p + 1);
		return ch & 0xff;
	}
	return vcall(c, sb, V_OVERFLOW, [ch >>> 0]);
}
async function sgetc(c: CoverageCall, sb: number): Promise<number> {
	if (unbuffered(c, sb)) {
		if (i32(c, sb + SB_LASTC) === EOF) w32(c, sb + SB_LASTC, await vcall(c, sb, V_UNDERFLOW));
		return i32(c, sb + SB_LASTC);
	}
	return vcall(c, sb, V_UNDERFLOW);
}
async function snextc(c: CoverageCall, sb: number): Promise<number> {
	if (unbuffered(c, sb)) {
		if (i32(c, sb + SB_LASTC) === EOF) await vcall(c, sb, V_UNDERFLOW);
		const v = await vcall(c, sb, V_UNDERFLOW);
		w32(c, sb + SB_LASTC, v);
		return v;
	}
	if (sbGet(c, sb, SB_EGPTR) === 0 || sbGet(c, sb, SB_GPTR) >= sbGet(c, sb, SB_EGPTR)) await vcall(c, sb, V_UNDERFLOW);
	const g = sbGet(c, sb, SB_GPTR) + 1;
	sbSet(c, sb, SB_GPTR, g);
	if (g < sbGet(c, sb, SB_EGPTR)) return c.mem.readU8(g);
	return vcall(c, sb, V_UNDERFLOW);
}
async function sbumpc(c: CoverageCall, sb: number): Promise<number> {
	if (unbuffered(c, sb)) {
		const last = i32(c, sb + SB_LASTC);
		if (last === EOF) return vcall(c, sb, V_UNDERFLOW);
		w32(c, sb + SB_LASTC, EOF);
		return last;
	}
	const g = sbGet(c, sb, SB_GPTR);
	const ch = g < sbGet(c, sb, SB_EGPTR) ? c.mem.readU8(g) : await vcall(c, sb, V_UNDERFLOW);
	sbSet(c, sb, SB_GPTR, sbGet(c, sb, SB_GPTR) + 1);
	return ch;
}
async function stossc(c: CoverageCall, sb: number): Promise<void> {
	if (unbuffered(c, sb)) {
		if (i32(c, sb + SB_LASTC) === EOF) await vcall(c, sb, V_UNDERFLOW);
		else w32(c, sb + SB_LASTC, EOF);
		return;
	}
	if (sbGet(c, sb, SB_GPTR) >= sbGet(c, sb, SB_EGPTR)) await vcall(c, sb, V_UNDERFLOW);
	const g = sbGet(c, sb, SB_GPTR);
	if (g < sbGet(c, sb, SB_EGPTR)) sbSet(c, sb, SB_GPTR, g + 1);
}
async function sputbackc(c: CoverageCall, sb: number, ch: number): Promise<number> {
	const g = sbGet(c, sb, SB_GPTR);
	if (sbGet(c, sb, SB_EBACK) < g) {
		sbSet(c, sb, SB_GPTR, g - 1);
		c.mem.writeU8(g - 1, ch);
		return (ch << 24) >> 24;
	}
	return vcall(c, sb, V_PBACKFAIL, [ch >>> 0]);
}
// sputn of bytes the caller has in JS: staged in a guest buffer for xsputn
async function sputnBytes(c: CoverageCall, sb: number, bytes: Uint8Array): Promise<number> {
	if (bytes.length === 0) return 0;
	const p = c.scratch(bytes.length);
	c.mem.writeBytes(p, bytes);
	try {
		return await vcall(c, sb, V_XSPUTN, [p, bytes.length]);
	} finally {
		c.mem.heapFree(p);
	}
}

const sbBase: Record<string, Impl> = {
	sync: (c, sb) => (inAvail(c, sb) > 0 || sbGet(c, sb, SB_PPTR) > sbGet(c, sb, SB_PBASE) ? EOF : 0),
	setbuf: (c, sb, [p, len]) => {
		if (sbGet(c, sb, SB_BASE) !== 0) return 0;
		if (p === 0 || len === 0) w32(c, sb + SB_FUNBUF, 1);
		else {
			sbSet(c, sb, SB_BASE, p);
			sbSet(c, sb, SB_EBUF, p + len);
			w32(c, sb + SB_FUNBUF, 0);
		}
		return sb;
	},
	seekoff: () => EOF,
	seekpos: (c, sb, [pos, mode]) => vcall(c, sb, V_SEEKOFF, [pos, SEEK_BEG, mode]),
	xsputn: async (c, sb, [p, n]) => {
		let out = 0;
		for (; out < (n | 0); out++) {
			const ch = c.mem.readU8(p + out);
			const pp = sbGet(c, sb, SB_PPTR);
			if (unbuffered(c, sb) || pp >= sbGet(c, sb, SB_EPPTR)) {
				if ((await vcall(c, sb, V_OVERFLOW, [ch])) === EOF) break;
			} else {
				c.mem.writeU8(pp, ch);
				sbSet(c, sb, SB_PPTR, pp + 1);
			}
		}
		return out;
	},
	xsgetn: async (c, sb, [p, n]) => {
		let got = 0;
		let left = n | 0;
		if (unbuffered(c, sb)) {
			if (i32(c, sb + SB_LASTC) === EOF) w32(c, sb + SB_LASTC, await vcall(c, sb, V_UNDERFLOW));
			while (left-- > 0) {
				const last = i32(c, sb + SB_LASTC);
				if (last === EOF) break;
				c.mem.writeU8(p + got++, last);
				w32(c, sb + SB_LASTC, await vcall(c, sb, V_UNDERFLOW));
			}
			return got;
		}
		while (left > 0) {
			if ((await vcall(c, sb, V_UNDERFLOW)) === EOF) break;
			const g = sbGet(c, sb, SB_GPTR);
			const count = Math.min(sbGet(c, sb, SB_EGPTR) - g, left);
			if (count > 0) {
				c.mem.copyBlock(p + got, g, count);
				sbSet(c, sb, SB_GPTR, g + count);
				got += count;
				left -= count;
			}
		}
		return got;
	},
	pbackfail: async (c, sb, [ch]) => {
		if (sbGet(c, sb, SB_EBACK) < sbGet(c, sb, SB_GPTR)) return sputbackc(c, sb, ch);
		if ((await vcall(c, sb, V_SEEKOFF, [-1 >>> 0, SEEK_CUR, OM_IN])) === EOF) return EOF;
		const g = sbGet(c, sb, SB_GPTR);
		const eg = sbGet(c, sb, SB_EGPTR);
		if (!unbuffered(c, sb) && eg !== 0) {
			if (eg > g + 1) c.mem.copyBlock(g + 1, g, eg - (g + 1));
			c.mem.writeU8(g, ch);
		}
		return ch;
	},
	doallocate: async (c, sb) => {
		const p = await opNew(c, BUFSIZ);
		if (p === 0) return EOF;
		await setb(c, sb, p, p + BUFSIZ, 1);
		return 1;
	},
};

async function streambufCtor(c: CoverageCall, sb: number, vtable: number): Promise<void> {
	w32(c, sb + SB_VFPTR, vtable);
	for (const f of [SB_FALLOC, SB_FUNBUF, SB_BASE, SB_EBUF, SB_PBASE, SB_PPTR, SB_EPPTR, SB_EBACK, SB_GPTR, SB_EGPTR])
		w32(c, sb + f, 0);
	w32(c, sb + SB_LASTC, EOF);
	w32(c, sb + SB_LOCKFLG, -1);
	await csInit(c, sb + SB_LOCK);
}
// ~streambuf: by now the dynamic type is streambuf, whose sync() only reports
async function streambufDtor(c: CoverageCall, sb: number): Promise<void> {
	await csDelete(c, sb + SB_LOCK);
	if (i32(c, sb + SB_FALLOC) !== 0 && sbGet(c, sb, SB_BASE) !== 0) await opDelete(c, sbGet(c, sb, SB_BASE));
}

// ---------------------------------------------------------------------------
// filebuf

const fbFd = (c: CoverageCall, sb: number): number => i32(c, sb + FB_FD);

async function crtWriteByte(c: CoverageCall, fd: number, ch: number): Promise<number> {
	const p = c.scratch(1);
	c.mem.writeU8(p, ch);
	try {
		return (await crtCall(c, '_write', [fd >>> 0, p, 1])) | 0;
	} finally {
		c.mem.heapFree(p);
	}
}

async function filebufSync(c: CoverageCall, sb: number): Promise<number> {
	const fd = fbFd(c, sb);
	if (fd === -1) return EOF;
	if (unbuffered(c, sb)) return 0;
	const count = outWaiting(c, sb);
	if (count !== 0) {
		const pb = sbGet(c, sb, SB_PBASE);
		const nout = (await crtCall(c, '_write', [fd >>> 0, pb, count])) | 0;
		if (nout !== count) {
			if (nout > 0) {
				pbump(c, sb, -nout);
				c.mem.copyBlock(pb, pb + nout, count - nout);
			}
			return EOF;
		}
	}
	setp(c, sb, 0, 0);
	const unread = inAvail(c, sb);
	// the descriptor reads bytes untranslated, so the unread count is the seek distance
	if (unread > 0 && ((await crtCall(c, '_lseek', [fd >>> 0, -unread >>> 0, SEEK_CUR])) | 0) === -1) return EOF;
	setg(c, sb, 0, 0, 0);
	return 0;
}

async function filebufClose(c: CoverageCall, sb: number): Promise<number> {
	const fd = fbFd(c, sb);
	if (fd === -1) return 0;
	await sbLock(c, sb, true);
	try {
		const retval = await filebufSync(c, sb);
		if (((await crtCall(c, '_close', [fd >>> 0])) | 0) === -1 || retval === EOF) return 0;
		w32(c, sb + FB_FD, -1);
		return sb;
	} finally {
		await sbLock(c, sb, false);
	}
}

async function filebufSetBuffer(c: CoverageCall, sb: number): Promise<void> {
	if (unbuffered(c, sb) || sbGet(c, sb, SB_EBUF) !== 0) return;
	const p = await opNew(c, BUFSIZ);
	if (p === 0) w32(c, sb + SB_FUNBUF, 1);
	else await setb(c, sb, p, p + BUFSIZ, 1);
}

// filebuf::open(name, mode, share): the ios open mode turned into _sopen flags
export function filebufOpenFlags(mode: number, share: number): { oflag: number; shflag: number; mode: number } | null {
	let oflag = mode & OM_BINARY ? O_BINARY : O_TEXT;
	if (!(mode & OM_NOCREATE)) oflag |= O_CREAT;
	if (mode & OM_NOREPLACE) oflag |= O_EXCL;
	if (mode & OM_APP) {
		mode |= OM_OUT;
		oflag |= O_APPEND;
	}
	if (mode & OM_TRUNC) {
		mode |= OM_OUT;
		oflag |= O_TRUNC;
	}
	if (mode & OM_OUT) {
		oflag |= mode & OM_IN ? O_RDWR : O_WRONLY;
		if (!(mode & (OM_IN | OM_APP | OM_ATE | OM_NOREPLACE))) {
			mode |= OM_TRUNC;
			oflag |= O_TRUNC;
		}
	} else if (mode & OM_IN) oflag |= O_RDONLY;
	else return null;
	let shflag = SH_DENYNO;
	switch (share & (FILEBUF_SH_READ | FILEBUF_SH_WRITE | FILEBUF_SH_NONE)) {
		case FILEBUF_SH_NONE:
			shflag = SH_DENYRW;
			break;
		case FILEBUF_SH_READ:
			shflag = SH_DENYWR;
			break;
		case FILEBUF_SH_WRITE:
			shflag = SH_DENYRD;
			break;
		default:
			break;
	}
	return { oflag, shflag, mode };
}

async function filebufOpen(c: CoverageCall, sb: number, name: number, mode: number, share: number): Promise<number> {
	if (fbFd(c, sb) !== -1) return 0;
	const f = filebufOpenFlags(mode, share);
	if (!f) return 0;
	const fd = (await crtCall(c, '_sopen', [name, f.oflag, f.shflag, S_IREAD_IWRITE])) | 0;
	if (fd === -1) return 0;
	w32(c, sb + FB_FD, fd);
	w32(c, sb + FB_OPENED, 1);
	await filebufSetBuffer(c, sb);
	if (f.mode & OM_ATE && (await vcall(c, sb, V_SEEKOFF, [0, SEEK_END, f.mode])) === EOF) {
		await filebufClose(c, sb);
		return 0;
	}
	return sb;
}

const filebufImpl: Record<string, Impl> = {
	sync: (c, sb) => filebufSync(c, sb),
	setbuf: async (c, sb, [p, len]) => {
		if (fbFd(c, sb) !== -1 && sbGet(c, sb, SB_EBUF) !== 0) return 0;
		if (p === 0 || (len | 0) <= 0) w32(c, sb + SB_FUNBUF, 1);
		else await setb(c, sb, p, p + (len | 0), 0);
		return sb;
	},
	seekoff: async (c, sb, [off, dir]) => {
		if (dir > SEEK_END) return EOF;
		if ((await filebufSync(c, sb)) === EOF) return EOF;
		return (await crtCall(c, '_lseek', [fbFd(c, sb) >>> 0, off, dir])) | 0;
	},
	overflow: async (c, sb, [ch]) => {
		const v = ch | 0;
		if ((await allocate(c, sb)) === EOF) return EOF;
		if ((await filebufSync(c, sb)) === EOF) return EOF;
		if (!unbuffered(c, sb)) setp(c, sb, sbGet(c, sb, SB_BASE), sbGet(c, sb, SB_EBUF));
		if (v !== EOF) {
			if (!unbuffered(c, sb) && sbGet(c, sb, SB_PPTR) < sbGet(c, sb, SB_EPPTR)) await sputc(c, sb, v);
			else if ((await crtWriteByte(c, fbFd(c, sb), v)) !== 1) return EOF;
		}
		return 1;
	},
	underflow: async (c, sb) => {
		if (inAvail(c, sb) > 0) return c.mem.readU8(sbGet(c, sb, SB_GPTR));
		if ((await allocate(c, sb)) === EOF) return EOF;
		if ((await filebufSync(c, sb)) === EOF) return EOF;
		const fd = fbFd(c, sb) >>> 0;
		if (unbuffered(c, sb)) {
			const p = c.scratch(1);
			try {
				if (((await crtCall(c, '_read', [fd, p, 1])) | 0) <= 0) return EOF;
				return c.mem.readU8(p);
			} finally {
				c.mem.heapFree(p);
			}
		}
		const base = sbGet(c, sb, SB_BASE);
		const count = (await crtCall(c, '_read', [fd, base, blen(c, sb)])) | 0;
		if (count <= 0) return EOF;
		setg(c, sb, base, base, base + count);
		return c.mem.readU8(base);
	},
};

async function filebufCtor(c: CoverageCall, sb: number, fd: number): Promise<void> {
	await streambufCtor(c, sb, sbVtable(c, 'filebuf'));
	w32(c, sb + FB_OPENED, 0);
	w32(c, sb + FB_FD, fd);
}
async function filebufDtor(c: CoverageCall, sb: number): Promise<void> {
	if (i32(c, sb + FB_OPENED) !== 0) await filebufClose(c, sb);
	else await filebufSync(c, sb);
	await streambufDtor(c, sb);
}

// ---------------------------------------------------------------------------
// strstreambuf

async function strstreambufDoallocate(c: CoverageCall, sb: number): Promise<number> {
	const len = blen(c, sb);
	const bufmin = i32(c, sb + SSB_BUFMIN);
	const size = Math.max(bufmin, len + Math.max(bufmin, 1));
	const alloc = r32(c, sb + SSB_ALLOC);
	const bptr = alloc !== 0 ? await c.callGuest(alloc, [size], true) : await opNew(c, size);
	if (bptr === 0) return EOF;
	const base = sbGet(c, sb, SB_BASE);
	let offset = 0;
	if (len > 0) {
		c.mem.copyBlock(bptr, base, len);
		offset = (bptr - base) | 0;
	}
	const free = r32(c, sb + SSB_FREE);
	if (free !== 0) {
		if (base !== 0) await c.callGuest(free, [base], true);
	} else await opDelete(c, base);
	await setb(c, sb, bptr, bptr + size, 0);
	if (offset !== 0) {
		if (sbGet(c, sb, SB_EGPTR) !== 0)
			setg(
				c,
				sb,
				sbGet(c, sb, SB_EBACK) + offset,
				sbGet(c, sb, SB_GPTR) + offset,
				sbGet(c, sb, SB_EGPTR) + offset
			);
		if (sbGet(c, sb, SB_EPPTR) !== 0) {
			const used = sbGet(c, sb, SB_PPTR) - sbGet(c, sb, SB_PBASE);
			setp(c, sb, sbGet(c, sb, SB_PBASE) + offset, sbGet(c, sb, SB_EPPTR) + offset);
			pbump(c, sb, used);
		}
	}
	return 1;
}

async function strstreambufOverflow(c: CoverageCall, sb: number, ch: number): Promise<number> {
	if (sbGet(c, sb, SB_PPTR) >= sbGet(c, sb, SB_EPPTR)) {
		if (i32(c, sb + SSB_DYNAMIC) === 0) return EOF;
		if ((await strstreambufDoallocate(c, sb)) === EOF) return EOF;
		if (sbGet(c, sb, SB_EPPTR) === 0) {
			setp(c, sb, sbGet(c, sb, SB_BASE) + (sbGet(c, sb, SB_EGPTR) - sbGet(c, sb, SB_EBACK)), sbGet(c, sb, SB_EBUF));
		} else {
			const used = sbGet(c, sb, SB_PPTR) - sbGet(c, sb, SB_PBASE);
			setp(c, sb, sbGet(c, sb, SB_PBASE), sbGet(c, sb, SB_EBUF));
			pbump(c, sb, used);
		}
	}
	if (ch !== EOF) {
		c.mem.writeU8(sbGet(c, sb, SB_PPTR), ch);
		pbump(c, sb, 1);
	}
	return 1;
}

function strstreambufUnderflow(c: CoverageCall, sb: number): number {
	if (sbGet(c, sb, SB_GPTR) >= sbGet(c, sb, SB_EGPTR)) {
		if (sbGet(c, sb, SB_EGPTR) < sbGet(c, sb, SB_PPTR)) {
			const g = sbGet(c, sb, SB_BASE) + (sbGet(c, sb, SB_GPTR) - sbGet(c, sb, SB_EBACK));
			setg(c, sb, sbGet(c, sb, SB_BASE), g, sbGet(c, sb, SB_PPTR));
		}
		if (sbGet(c, sb, SB_GPTR) >= sbGet(c, sb, SB_EGPTR)) return EOF;
	}
	return c.mem.readU8(sbGet(c, sb, SB_GPTR));
}

const strstreambufImpl: Record<string, Impl> = {
	sync: () => 0,
	setbuf: (c, sb, [, len]) => {
		if (len !== 0) w32(c, sb + SSB_BUFMIN, len);
		return sb;
	},
	doallocate: (c, sb) => strstreambufDoallocate(c, sb),
	overflow: (c, sb, [ch]) => strstreambufOverflow(c, sb, ch | 0),
	underflow: (c, sb) => strstreambufUnderflow(c, sb),
	seekoff: async (c, sb, [offU, dir, mode]) => {
		const off = offU | 0;
		let offset = EOF;
		if (mode & OM_IN) {
			strstreambufUnderflow(c, sb);
			const from = [SB_EBACK, SB_GPTR, SB_EGPTR][dir];
			if (from === undefined) return EOF;
			const t = (sbGet(c, sb, from) + off) >>> 0;
			offset = (t - sbGet(c, sb, SB_EBACK)) | 0;
			if (t < sbGet(c, sb, SB_EBACK) || t > sbGet(c, sb, SB_EGPTR)) return EOF;
			gbump(c, sb, t - sbGet(c, sb, SB_GPTR));
		}
		if (mode & OM_OUT) {
			if (sbGet(c, sb, SB_EPPTR) === 0 && (await strstreambufOverflow(c, sb, EOF)) === EOF) return EOF;
			const from = [SB_PBASE, SB_PPTR, SB_EPPTR][dir];
			if (from === undefined) return EOF;
			const t = (sbGet(c, sb, from) + off) >>> 0;
			offset = (t - sbGet(c, sb, SB_PBASE)) | 0;
			if (t < sbGet(c, sb, SB_PBASE)) return EOF;
			if (t > sbGet(c, sb, SB_EPPTR)) {
				if (i32(c, sb + SSB_DYNAMIC) === 0) return EOF;
				w32(c, sb + SSB_BUFMIN, Math.max(i32(c, sb + SSB_BUFMIN), t - sbGet(c, sb, SB_PBASE)));
				if ((await strstreambufDoallocate(c, sb)) === EOF) return EOF;
			}
			pbump(c, sb, t - sbGet(c, sb, SB_PPTR));
		}
		return offset;
	},
};

// strstreambuf() and strstreambuf(char *ptr, int size, char *pstart)
async function strstreambufCtor(c: CoverageCall, sb: number, ptr: number | null, size = 0, pstart = 0): Promise<void> {
	await streambufCtor(c, sb, sbVtable(c, 'strstreambuf'));
	w32(c, sb + SSB_ALLOC, 0);
	w32(c, sb + SSB_FREE, 0);
	if (ptr === null) {
		w32(c, sb + SSB_DYNAMIC, 1);
		w32(c, sb + SSB_BUFMIN, 1);
		w32(c, sb + SSB_STATIC, 0);
		return;
	}
	w32(c, sb + SSB_STATIC, 1);
	w32(c, sb + SSB_DYNAMIC, 0);
	w32(c, sb + SSB_BUFMIN, 0);
	let pend: number;
	if (size === 0) pend = ptr + c.mem.readCString(ptr, 1 << 24).length;
	else if (size < 0) pend = 0xffff_ffff;
	else pend = ptr + size;
	await setb(c, sb, ptr, pend, 0);
	if (pstart !== 0) {
		setg(c, sb, ptr, ptr, pstart);
		setp(c, sb, pstart, pend);
	} else {
		setg(c, sb, ptr, ptr, pend);
		setp(c, sb, 0, 0);
	}
}
async function strstreambufDtor(c: CoverageCall, sb: number): Promise<void> {
	const base = sbGet(c, sb, SB_BASE);
	if (i32(c, sb + SSB_DYNAMIC) !== 0 && base !== 0) {
		const free = r32(c, sb + SSB_FREE);
		if (free !== 0) await c.callGuest(free, [base], true);
		else await opDelete(c, base);
	}
	await streambufDtor(c, sb);
}

// ---------------------------------------------------------------------------
// streambuf vtables: { vector deleting destructor, sync, setbuf, seekoff,
// seekpos, xsputn, xsgetn, overflow, underflow, pbackfail, doallocate }

const SLOT_NAMES = [
	'dtor',
	'sync',
	'setbuf',
	'seekoff',
	'seekpos',
	'xsputn',
	'xsgetn',
	'overflow',
	'underflow',
	'pbackfail',
	'doallocate',
];
const SLOT_ARGC = [1, 0, 2, 3, 2, 2, 2, 1, 0, 1, 0];
const SB_CLASSES: Record<string, { impl: Record<string, Impl>; dtor: (c: CoverageCall, sb: number) => Promise<void> }> = {
	filebuf: { impl: filebufImpl, dtor: filebufDtor },
	strstreambuf: { impl: strstreambufImpl, dtor: strstreambufDtor },
};

function sbSlot(cls: string, slot: number): Impl {
	const k = SB_CLASSES[cls];
	const name = SLOT_NAMES[slot];
	if (slot === V_DTOR)
		return async (c, sb, [flags]) => {
			await k.dtor(c, sb);
			if (flags & 1) await opDelete(c, sb);
			return sb;
		};
	return k.impl[name] ?? sbBase[name];
}

for (const cls of Object.keys(SB_CLASSES)) {
	SLOT_NAMES.forEach((name, slot) => {
		const impl = sbSlot(cls, slot);
		def(VT_DLL, `${cls}::${name}`, SLOT_ARGC[slot], async (c) => {
			const args = Array.from({ length: SLOT_ARGC[slot] }, (_, i) => c.arg(i));
			c.ret((await impl(c, c.cpu.ecx >>> 0, args)) >>> 0);
		});
	});
}

function sbVtable(c: CoverageCall, cls: string): number {
	const st = iosState(c);
	let vt = st.sbVtables.get(cls);
	if (vt !== undefined) return vt;
	// one dword before the table for the RTTI locator slot, left empty
	const block = c.mem.heapAlloc((SLOT_NAMES.length + 1) * 4, true);
	vt = block + 4;
	SLOT_NAMES.forEach((name, slot) => {
		const thunk = c.host.imports.register(VT_DLL, `${cls}::${name}`).thunkAddr;
		w32(c, vt! + slot * 4, thunk);
		st.thunkImpl.set(thunk >>> 0, sbSlot(cls, slot));
	});
	st.sbVtables.set(cls, vt);
	return vt;
}

// a filebuf or strstreambuf the stream allocates and later deletes (delbuf)
async function newFilebuf(c: CoverageCall, fd: number): Promise<number> {
	const sb = await opNew(c, FB_SIZE);
	if (sb !== 0) await filebufCtor(c, sb, fd);
	return sb;
}
async function newStrstreambuf(c: CoverageCall, ptr: number | null, size = 0, pstart = 0): Promise<number> {
	const sb = await opNew(c, SSB_SIZE);
	if (sb !== 0) await strstreambufCtor(c, sb, ptr, size, pstart);
	return sb;
}

// ---------------------------------------------------------------------------
// ios

const iosBp = (c: CoverageCall, ios: number): number => r32(c, ios + IOS_BP);
const iosStateOr = (c: CoverageCall, ios: number, bits: number): void =>
	w32(c, ios + IOS_STATE, r32(c, ios + IOS_STATE) | bits);

// ios::ios(): no buffer yet, so badbit
async function iosCtor(c: CoverageCall, ios: number): Promise<void> {
	w32(c, ios + IOS_BP, 0);
	w32(c, ios + IOS_STATE, BADBIT);
	for (let f = 0x0c; f <= 0x18; f += 4) w32(c, ios + f, 0);
	w32(c, ios + IOS_DELBUF, 0);
	w32(c, ios + IOS_TIE, 0);
	w32(c, ios + IOS_FLAGS, 0);
	w32(c, ios + IOS_PRECISION, 6);
	w32(c, ios + IOS_FILL, 0x20);
	w32(c, ios + IOS_WIDTH, 0);
	w32(c, ios + IOS_LOCKFLG, -1);
	await csInit(c, ios + IOS_LOCK);
}
// ios::init(streambuf *)
async function iosInit(c: CoverageCall, ios: number, sb: number): Promise<void> {
	const old = iosBp(c, ios);
	if (i32(c, ios + IOS_DELBUF) !== 0 && old !== 0 && old !== sb) await vcall(c, old, V_DTOR, [1]);
	w32(c, ios + IOS_BP, sb);
	const st = r32(c, ios + IOS_STATE);
	w32(c, ios + IOS_STATE, sb !== 0 ? st & ~BADBIT : st | BADBIT);
}
// ios::~ios(): deletes the buffer it owns
async function iosDtor(c: CoverageCall, ios: number): Promise<void> {
	w32(c, ios + IOS_LOCKFLG, -1);
	await csDelete(c, ios + IOS_LOCK);
	const sb = iosBp(c, ios);
	if (i32(c, ios + IOS_DELBUF) !== 0 && sb !== 0) await vcall(c, sb, V_DTOR, [1]);
	w32(c, ios + IOS_BP, 0);
	w32(c, ios + IOS_STATE, BADBIT);
}

defCdecl(IOS_DLLS, '?xalloc@ios@@SAHXZ', (c) => {
	const st = iosState(c);
	if (st.curIndex >= MAXINDEX) return c.ret(EOF >>> 0);
	c.ret(++st.curIndex);
});

// ---------------------------------------------------------------------------
// ostream (this is the ostream subobject; its ios comes through the vbtable)

async function ostreamFlush(c: CoverageCall, os: number): Promise<void> {
	const ios = iosOf(c, os);
	const sb = iosBp(c, ios);
	await iosLock(c, ios, true);
	await sbLock(c, sb, true);
	if (sb === 0 || (await vcall(c, sb, V_SYNC)) === EOF) iosStateOr(c, ios, FAILBIT);
	await sbLock(c, sb, false);
	await iosLock(c, ios, false);
}

// opfx leaves the stream and its buffer locked for the matching osfx
async function opfx(c: CoverageCall, os: number): Promise<boolean> {
	const ios = iosOf(c, os);
	await iosLock(c, ios, true);
	if (r32(c, ios + IOS_STATE) !== 0) {
		iosStateOr(c, ios, FAILBIT);
		await iosLock(c, ios, false);
		return false;
	}
	const tie = r32(c, ios + IOS_TIE);
	if (tie !== 0) await ostreamFlush(c, tie);
	await sbLock(c, iosBp(c, ios), true);
	return true;
}
async function osfx(c: CoverageCall, os: number): Promise<void> {
	const ios = iosOf(c, os);
	const sb = iosBp(c, ios);
	w32(c, ios + IOS_WIDTH, 0);
	const flags = r32(c, ios + IOS_FLAGS);
	if (flags & F_UNITBUF && (await vcall(c, sb, V_SYNC)) === EOF) w32(c, ios + IOS_STATE, FAILBIT | BADBIT);
	if (flags & F_STDIO) {
		const iob = dataAddr(c, '_iob');
		for (const fp of [iob + 32, iob + 64])
			if (((await crtCall(c, 'fflush', [fp])) | 0) === EOF) iosStateOr(c, ios, FAILBIT);
	}
	await sbLock(c, sb, false);
	await iosLock(c, ios, false);
}

const latin1 = (s: string): Uint8Array => Uint8Array.from(s, (ch) => ch.charCodeAt(0) & 0xff);

// ostream::writepad(leader, value): pads to x_width with x_fill per left/internal/right
async function writepad(c: CoverageCall, os: number, leader: Uint8Array, value: Uint8Array): Promise<void> {
	const ios = iosOf(c, os);
	const sb = iosBp(c, ios);
	const flags = r32(c, ios + IOS_FLAGS);
	const width = r32(c, ios + IOS_WIDTH);
	const fill = c.mem.readU8(ios + IOS_FILL);
	let pad = width > value.length + leader.length ? width - (value.length + leader.length) : 0;
	const padOut = async (): Promise<void> => {
		for (; pad > 0; pad--) if ((await sputc(c, sb, fill)) === EOF) iosStateOr(c, ios, FAILBIT | BADBIT);
	};
	if (!(flags & (F_LEFT | F_INTERNAL))) await padOut();
	if (leader.length > 0 && (await sputnBytes(c, sb, leader)) !== leader.length) iosStateOr(c, ios, FAILBIT | BADBIT);
	if (flags & F_INTERNAL) await padOut();
	if ((await sputnBytes(c, sb, value)) !== value.length) iosStateOr(c, ios, FAILBIT | BADBIT);
	if (flags & F_LEFT) await padOut();
}

// the integer inserters: hex/oct with the 0 or 0x leader under showbase, a +
// under showpos for positive signed values (any nonzero unsigned one)
export function formatInteger(
	n: number,
	flags: number,
	signed: boolean,
	width = 32
): { leader: string; value: string } {
	let leader = '';
	let value: string;
	const u = signed ? n : n >>> 0;
	if (n !== 0 && flags & (F_HEX | F_OCT)) {
		// %x and %o (%hx, %ho) print the two's complement bits of a negative value
		const bits = width === 16 ? n & 0xffff : n >>> 0;
		if (flags & F_HEX) {
			const x = flags & F_UPPERCASE ? 'X' : 'x';
			value = bits.toString(16);
			if (x === 'X') value = value.toUpperCase();
			leader = flags & F_SHOWBASE ? `0${x}` : '';
		} else {
			value = bits.toString(8);
			leader = flags & F_SHOWBASE ? '0' : '';
		}
		return { leader, value };
	}
	value = String(u);
	if (n !== 0 && flags & F_SHOWPOS && (!signed || n > 0)) leader = '+';
	return { leader, value };
}

const ostreamRet = (c: CoverageCall, os: number): void => c.ret(os);
const thiscall = (
	fn: string | readonly string[],
	argc: number,
	h: (c: CoverageCall, self: number) => void | Promise<void>
): void => def(IOS_DLLS, fn, argc, (c) => h(c, c.cpu.ecx >>> 0));

// operator<<(short), (unsigned short), (int), (unsigned int), (long), (unsigned long)
for (const [code, width, signed] of [
	['F', 16, true],
	['G', 16, false],
	['H', 32, true],
	['I', 32, false],
	['J', 32, true],
	['K', 32, false],
] as const) {
	thiscall(`??6ostream@@QAEAAV0@${code}@Z`, 1, async (c, os) => {
		let n = c.arg(0);
		if (width === 16) n = signed ? (n << 16) >> 16 : n & 0xffff;
		else if (signed) n |= 0;
		if (await opfx(c, os)) {
			const f = formatInteger(n, r32(c, iosOf(c, os) + IOS_FLAGS), signed, width);
			await writepad(c, os, latin1(f.leader), latin1(f.value));
			await osfx(c, os);
		}
		ostreamRet(c, os);
	});
}
// operator<<(unsigned char): a width pads it like a one character string
thiscall('??6ostream@@QAEAAV0@E@Z', 1, async (c, os) => {
	const ch = c.arg(0) & 0xff;
	if (await opfx(c, os)) {
		const ios = iosOf(c, os);
		const sb = iosBp(c, ios);
		if (r32(c, ios + IOS_WIDTH) !== 0) await writepad(c, os, new Uint8Array(0), Uint8Array.of(ch));
		else if ((await sputc(c, sb, ch)) === EOF && (await vcall(c, sb, V_OVERFLOW, [ch])) === EOF)
			iosStateOr(c, ios, BADBIT | FAILBIT);
		await osfx(c, os);
	}
	ostreamRet(c, os);
});
thiscall('??6ostream@@QAEAAV0@PBD@Z', 1, async (c, os) => {
	const s = c.arg(0);
	if (await opfx(c, os)) {
		await writepad(c, os, new Uint8Array(0), s !== 0 ? latin1(c.mem.readCString(s, 1 << 24)) : new Uint8Array(0));
		await osfx(c, os);
	}
	ostreamRet(c, os);
});
thiscall('?put@ostream@@QAEAAV1@E@Z', 1, async (c, os) => {
	if (await opfx(c, os)) {
		const ios = iosOf(c, os);
		if ((await sputc(c, iosBp(c, ios), c.arg(0) & 0xff)) === EOF) iosStateOr(c, ios, FAILBIT | BADBIT);
		await osfx(c, os);
	}
	ostreamRet(c, os);
});
thiscall('?write@ostream@@QAEAAV1@PBDH@Z', 2, async (c, os) => {
	const n = c.argI(1);
	if (await opfx(c, os)) {
		const ios = iosOf(c, os);
		if ((await vcall(c, iosBp(c, ios), V_XSPUTN, [c.arg(0), n >>> 0])) !== n) iosStateOr(c, ios, FAILBIT | BADBIT);
		await osfx(c, os);
	}
	ostreamRet(c, os);
});
thiscall('?flush@ostream@@QAEAAV1@XZ', 0, async (c, os) => {
	await ostreamFlush(c, os);
	ostreamRet(c, os);
});
thiscall('?opfx@ostream@@QAEHXZ', 0, async (c, os) => c.ret((await opfx(c, os)) ? 1 : 0));
thiscall('?osfx@ostream@@QAEXXZ', 0, async (c, os) => {
	await osfx(c, os);
	c.ret(0);
});
async function streamSeek(c: CoverageCall, self: number, off: number, dir: number, mode: number): Promise<number> {
	const ios = iosOf(c, self);
	const sb = iosBp(c, ios);
	await sbLock(c, sb, true);
	const r = await vcall(c, sb, V_SEEKOFF, [off >>> 0, dir, mode]);
	if (r === EOF) iosStateOr(c, ios, FAILBIT);
	await sbLock(c, sb, false);
	return r;
}
thiscall('?seekp@ostream@@QAEAAV1@J@Z', 1, async (c, os) => {
	await streamSeek(c, os, c.arg(0), SEEK_BEG, OM_OUT);
	ostreamRet(c, os);
});
thiscall('?seekp@ostream@@QAEAAV1@JW4seek_dir@ios@@@Z', 2, async (c, os) => {
	await streamSeek(c, os, c.arg(0), c.arg(1), OM_OUT);
	ostreamRet(c, os);
});
thiscall('?tellp@ostream@@QAEJXZ', 0, async (c, os) => c.ret((await streamSeek(c, os, 0, SEEK_CUR, OM_OUT)) >>> 0));

// endl(ostream&): '\n' through operator<<(unsigned char), then flush
defCdecl(IOS_DLLS, '?endl@@YAAAVostream@@AAV1@@Z', async (c) => {
	const os = c.arg(0);
	if (await opfx(c, os)) {
		const ios = iosOf(c, os);
		const sb = iosBp(c, ios);
		if (r32(c, ios + IOS_WIDTH) !== 0) await writepad(c, os, new Uint8Array(0), Uint8Array.of(10));
		else if ((await sputc(c, sb, 10)) === EOF) iosStateOr(c, ios, BADBIT | FAILBIT);
		await osfx(c, os);
	}
	await ostreamFlush(c, os);
	c.ret(os);
});

// ---------------------------------------------------------------------------
// istream (this is the istream subobject)

async function eatwhite(c: CoverageCall, ios: number): Promise<void> {
	const sb = iosBp(c, ios);
	await sbLock(c, sb, true);
	let ch = await sgetc(c, sb);
	for (;;) {
		if (ch === EOF) {
			iosStateOr(c, ios, EOFBIT);
			break;
		}
		if (!isSpace(ch)) break;
		ch = await snextc(c, sb);
	}
	await sbLock(c, sb, false);
}

// ipfx(need) leaves the stream and its buffer locked for the matching isfx
async function ipfx(c: CoverageCall, is: number, need: number): Promise<boolean> {
	const ios = iosOf(c, is);
	await iosLock(c, ios, true);
	if (need !== 0) w32(c, is + IS_GCOUNT, 0);
	if (r32(c, ios + IOS_STATE) !== 0) {
		iosStateOr(c, ios, FAILBIT);
		await iosLock(c, ios, false);
		return false;
	}
	const tie = r32(c, ios + IOS_TIE);
	if (tie !== 0 && (need === 0 || need > inAvail(c, iosBp(c, ios)))) await ostreamFlush(c, tie);
	await sbLock(c, iosBp(c, ios), true);
	if (need === 0 && r32(c, ios + IOS_FLAGS) & F_SKIPWS) {
		await eatwhite(c, ios);
		if (r32(c, ios + IOS_STATE) !== 0) {
			iosStateOr(c, ios, FAILBIT);
			await sbLock(c, iosBp(c, ios), false);
			await iosLock(c, ios, false);
			return false;
		}
	}
	return true;
}
async function isfx(c: CoverageCall, is: number): Promise<void> {
	const ios = iosOf(c, is);
	await sbLock(c, iosBp(c, ios), false);
	await iosLock(c, ios, false);
}
const gcountAdd = (c: CoverageCall, is: number, n: number): void => w32(c, is + IS_GCOUNT, i32(c, is + IS_GCOUNT) + n);

thiscall('?get@istream@@QAEHXZ', 0, async (c, is) => {
	if (!(await ipfx(c, is, 1))) return c.ret(EOF >>> 0);
	const ios = iosOf(c, is);
	const ch = await sbumpc(c, iosBp(c, ios));
	if (ch === EOF) iosStateOr(c, ios, EOFBIT);
	else gcountAdd(c, is, 1);
	await isfx(c, is);
	c.ret(ch >>> 0);
});
thiscall('?get@istream@@QAEAAV1@AAD@Z', 1, async (c, is) => {
	if (await ipfx(c, is, 1)) {
		const ios = iosOf(c, is);
		const ch = await sbumpc(c, iosBp(c, ios));
		if (ch === EOF) iosStateOr(c, ios, FAILBIT | EOFBIT);
		else gcountAdd(c, is, 1);
		c.mem.writeU8(c.arg(0), ch);
		await isfx(c, is);
	}
	c.ret(is);
});
// the protected get(char *, int lim, int delim) behind get and the inline getline
// (which raises _fGline so the delimiter is extracted too)
thiscall('?get@istream@@IAEAAV1@PADHH@Z', 3, async (c, is) => {
	const b = c.arg(0);
	let lim = c.argI(1);
	const delim = c.argI(2);
	let i = 0;
	if (await ipfx(c, is, 1)) {
		const ios = iosOf(c, is);
		const sb = iosBp(c, ios);
		if (lim-- !== 0) {
			while (i < lim >>> 0) {
				const ch = await sgetc(c, sb);
				if (ch === EOF) {
					iosStateOr(c, ios, EOFBIT);
					if (i === 0) iosStateOr(c, ios, FAILBIT);
					break;
				}
				if (ch === delim) {
					if (i32(c, is + IS_FGLINE) !== 0) {
						gcountAdd(c, is, 1);
						await stossc(c, sb);
					}
					break;
				}
				if (b !== 0) c.mem.writeU8(b + i, ch);
				await stossc(c, sb);
				i++;
			}
			gcountAdd(c, is, i);
		}
		await isfx(c, is);
		lim++;
	}
	if (b !== 0 && lim !== 0) c.mem.writeU8(b + i, 0);
	w32(c, is + IS_FGLINE, 0);
	c.ret(is);
});
thiscall('?read@istream@@QAEAAV1@PADH@Z', 2, async (c, is) => {
	const n = c.argI(1);
	if (await ipfx(c, is, 1)) {
		const ios = iosOf(c, is);
		const got = await vcall(c, iosBp(c, ios), V_XSGETN, [c.arg(0), n >>> 0]);
		w32(c, is + IS_GCOUNT, got);
		if (got >>> 0 < n >>> 0) iosStateOr(c, ios, FAILBIT | EOFBIT);
		await isfx(c, is);
	}
	c.ret(is);
});
thiscall('?peek@istream@@QAEHXZ', 0, async (c, is) => {
	if (!(await ipfx(c, is, 1))) return c.ret(EOF >>> 0);
	const ch = await sgetc(c, iosBp(c, iosOf(c, is)));
	await isfx(c, is);
	c.ret(ch >>> 0);
});
thiscall('?putback@istream@@QAEAAV1@D@Z', 1, async (c, is) => {
	const ios = iosOf(c, is);
	if (r32(c, ios + IOS_STATE) === GOODBIT) {
		const sb = iosBp(c, ios);
		await sbLock(c, sb, true);
		if ((await sputbackc(c, sb, c.arg(0) & 0xff)) === EOF) iosStateOr(c, ios, FAILBIT);
		await sbLock(c, sb, false);
	}
	c.ret(is);
});
thiscall('?seekg@istream@@QAEAAV1@J@Z', 1, async (c, is) => {
	await streamSeek(c, is, c.arg(0), SEEK_BEG, OM_IN);
	c.ret(is);
});
thiscall('?seekg@istream@@QAEAAV1@JW4seek_dir@ios@@@Z', 2, async (c, is) => {
	await streamSeek(c, is, c.arg(0), c.arg(1), OM_IN);
	c.ret(is);
});
thiscall('?tellg@istream@@QAEJXZ', 0, async (c, is) => c.ret((await streamSeek(c, is, 0, SEEK_CUR, OM_IN)) >>> 0));
// ws(istream&): eatwhite
defCdecl(IOS_DLLS, '?ws@@YAAAVistream@@AAV1@@Z', async (c) => {
	const is = c.arg(0);
	await eatwhite(c, iosOf(c, is));
	c.ret(is);
});

// ---------------------------------------------------------------------------
// filebuf and strstreambuf members

thiscall('?setmode@filebuf@@QAEHH@Z', 1, async (c, sb) => {
	const mode = c.argI(0);
	if (mode !== O_BINARY && mode !== O_TEXT) return c.ret(-1 >>> 0);
	await sbLock(c, sb, true);
	let r = -1;
	if (fbFd(c, sb) !== -1 && (await filebufSync(c, sb)) !== EOF) r = (await crtCall(c, '_setmode', [fbFd(c, sb) >>> 0, mode])) | 0;
	await sbLock(c, sb, false);
	c.ret(r >>> 0);
});
thiscall('?freeze@strstreambuf@@QAEXH@Z', 1, (c, sb) => {
	if (i32(c, sb + SSB_STATIC) === 0) w32(c, sb + SSB_DYNAMIC, c.arg(0) === 0 ? 1 : 0);
	c.ret(0);
});
// str() freezes the buffer: the caller owns it from now on
thiscall('?str@strstreambuf@@QAEPADXZ', 0, (c, sb) => {
	w32(c, sb + SSB_DYNAMIC, 0);
	c.ret(sbGet(c, sb, SB_BASE));
});

// ---------------------------------------------------------------------------
// the stream classes: istream-like (ifstream, istrstream), ostream-like
// (ofstream, ostrstream) and iostream-like (fstream, strstream)

type Kind = 'i' | 'o' | 'io';
const CLASS_KIND: Record<string, Kind> = {
	ifstream: 'i',
	istrstream: 'i',
	ofstream: 'o',
	ostrstream: 'o',
	fstream: 'io',
	strstream: 'io',
};
const IOS_OFFSET: Record<Kind, number> = { i: IS_IOS, o: OS_IOS, io: IOSTREAM_IOS };

// ~ios behind the class destructors, which have nothing of their own to undo
async function vbaseDtor(c: CoverageCall, obj: number): Promise<void> {
	await iosDtor(c, iosOf(c, obj));
}

for (const cls of Object.keys(CLASS_KIND)) {
	// the ios vtable has one slot, the vector deleting destructor, entered with
	// `this` on the ios subobject
	def(VT_DLL, `${cls}::vdtor`, 1, async (c) => {
		const obj = ((c.cpu.ecx >>> 0) - IOS_OFFSET[CLASS_KIND[cls]]) >>> 0;
		await vbaseDtor(c, obj);
		if (c.arg(0) & 1) await opDelete(c, obj);
		c.ret(obj);
	});
	thiscall(`??_D${cls}@@QAEXXZ`, 0, async (c, obj) => {
		await vbaseDtor(c, obj);
		c.ret(0);
	});
}

function iosVtable(c: CoverageCall, cls: string): number {
	const st = iosState(c);
	let vt = st.iosVtables.get(cls);
	if (vt === undefined) {
		// the dword before the table is the RTTI locator slot, left empty
		vt = c.mem.heapAlloc(8, true) + 4;
		w32(c, vt, c.host.imports.register(VT_DLL, `${cls}::vdtor`).thunkAddr);
		st.iosVtables.set(cls, vt);
	}
	return vt;
}

// the constructor body shared by every class: virtInit is the hidden flag a
// most derived object passes, which sets the vbptrs and builds the ios base
async function streamCtor(c: CoverageCall, obj: number, cls: string, sb: number, virtInit: number): Promise<number> {
	const kind = CLASS_KIND[cls];
	if (virtInit !== 0) {
		w32(c, obj, vbtable(c, IOS_OFFSET[kind]));
		if (kind === 'io') w32(c, obj + IOSTREAM_OS, vbtable(c, IOSTREAM_IOS - IOSTREAM_OS));
		await iosCtor(c, iosOf(c, obj));
	}
	const ios = iosOf(c, obj);
	if (kind !== 'o') {
		await iosInit(c, ios, sb);
		w32(c, ios + IOS_FLAGS, r32(c, ios + IOS_FLAGS) | F_SKIPWS);
		w32(c, obj + IS_GCOUNT, 0);
		w32(c, obj + IS_FGLINE, 0);
	}
	if (kind !== 'i') {
		await iosInit(c, ios, sb);
		w32(c, obj + (kind === 'io' ? IOSTREAM_OS : 0) + OS_FLOATUSED, 0);
	}
	w32(c, ios + IOS_VFPTR, iosVtable(c, cls));
	w32(c, ios + IOS_DELBUF, 1);
	return ios;
}

// ifstream/ofstream(const char *name, int mode, int prot) and the fd forms
for (const [cls, dir] of [
	['ifstream', OM_IN],
	['ofstream', OM_OUT],
] as const) {
	thiscall(`??0${cls}@@QAE@PBDHH@Z`, 4, async (c, obj) => {
		const sb = await newFilebuf(c, -1);
		const ios = await streamCtor(c, obj, cls, sb, c.arg(3));
		if (sb === 0 || (await filebufOpen(c, sb, c.arg(0), c.arg(1) | dir, c.arg(2))) === 0) iosStateOr(c, ios, FAILBIT);
		c.ret(obj);
	});
	thiscall(`??0${cls}@@QAE@XZ`, 1, async (c, obj) => {
		await streamCtor(c, obj, cls, await newFilebuf(c, -1), c.arg(0));
		c.ret(obj);
	});
	thiscall(`??0${cls}@@QAE@H@Z`, 2, async (c, obj) => {
		await streamCtor(c, obj, cls, await newFilebuf(c, c.argI(0)), c.arg(1));
		c.ret(obj);
	});
	thiscall(`?open@${cls}@@QAEXPBDHH@Z`, 3, async (c, obj) => {
		const ios = iosOf(c, obj);
		const sb = iosBp(c, ios);
		if (fbFd(c, sb) !== -1 || (await filebufOpen(c, sb, c.arg(0), c.arg(1) | dir, c.arg(2))) === 0)
			iosStateOr(c, ios, FAILBIT);
		c.ret(0);
	});
}
thiscall('??0fstream@@QAE@H@Z', 2, async (c, obj) => {
	await streamCtor(c, obj, 'fstream', await newFilebuf(c, c.argI(0)), c.arg(1));
	c.ret(obj);
});
thiscall('??0fstream@@QAE@PBDHH@Z', 4, async (c, obj) => {
	const sb = await newFilebuf(c, -1);
	const ios = await streamCtor(c, obj, 'fstream', sb, c.arg(3));
	if (sb === 0 || (await filebufOpen(c, sb, c.arg(0), c.arg(1), c.arg(2))) === 0) w32(c, ios + IOS_STATE, FAILBIT);
	c.ret(obj);
});
// close() clears the state on success and adds failbit when the buffer will not close
for (const cls of ['ifstream', 'ofstream', 'fstream']) {
	thiscall(`?close@${cls}@@QAEXXZ`, 0, async (c, obj) => {
		const ios = iosOf(c, obj);
		const ok = (await filebufClose(c, iosBp(c, ios))) !== 0;
		w32(c, ios + IOS_STATE, ok ? 0 : r32(c, ios + IOS_STATE) | FAILBIT);
		c.ret(0);
	});
}

thiscall('??0istrstream@@QAE@PAD@Z', 2, async (c, obj) => {
	await streamCtor(c, obj, 'istrstream', await newStrstreambuf(c, c.arg(0), 0), c.arg(1));
	c.ret(obj);
});
thiscall('??0istrstream@@QAE@PADH@Z', 3, async (c, obj) => {
	await streamCtor(c, obj, 'istrstream', await newStrstreambuf(c, c.arg(0), c.argI(1)), c.arg(2));
	c.ret(obj);
});
thiscall('??0ostrstream@@QAE@XZ', 1, async (c, obj) => {
	await streamCtor(c, obj, 'ostrstream', await newStrstreambuf(c, null), c.arg(0));
	c.ret(obj);
});
thiscall('??0strstream@@QAE@XZ', 1, async (c, obj) => {
	await streamCtor(c, obj, 'strstream', await newStrstreambuf(c, null), c.arg(0));
	c.ret(obj);
});
// (char *str, int size, int mode): writing starts at str, or after its text for app/ate
for (const cls of ['ostrstream', 'strstream']) {
	thiscall(`??0${cls}@@QAE@PADHH@Z`, 4, async (c, obj) => {
		const str = c.arg(0);
		const mode = c.arg(2);
		await streamCtor(c, obj, cls, await newStrstreambuf(c, str, c.argI(1), str), c.arg(3));
		const wants = cls === 'ostrstream' ? mode & (OM_APP | OM_ATE) : mode & OM_OUT && mode & (OM_APP | OM_ATE);
		if (wants) {
			const os = cls === 'strstream' ? obj + IOSTREAM_OS : obj;
			await streamSeek(c, os, c.mem.readCString(str, 1 << 24).length, SEEK_BEG, OM_OUT);
		}
		c.ret(obj);
	});
}
