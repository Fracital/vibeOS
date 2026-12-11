// msvcrt.dll exports without another handler in the Win32 HLE. msvcrtStdio.ts
// (MsvcrtStdio) owns FILE streams and fds, src/nt/crt the string, math and
// runtime calls and win32Hle.ts dispatchMsvcrt the start-up helpers; this pack
// adds what programs built against them still import:
//
// - SEH and C++ EH: _except_handler3 and _global_unwind2 over the VC frame
//   layout, __CxxFrameHandler over the FuncInfo tables. RaiseException in
//   win32Hle.ts walks fs:[0] and calls these handlers; a handler that takes the
//   exception writes the continuation into the CONTEXT and answers
//   ExceptionContinueExecution, which the dispatcher resumes from.
// - the C++ runtime classes exception, bad_cast and type_info (thiscall).
// - stream calls on the FILE objects of MsvcrtStdio: the _filbuf/_flsbuf
//   buffer refills the getc/putc macros call, wide character I/O, fgetpos,
//   fsetpos, fscanf, _chsize, _locking, tmpfile, _flushall, _fcloseall.
// - processes: _spawn*, _exec*, system and _popen go through CreateProcess,
//   which hands the child to the shell; the child is a session of its own, so
//   _P_WAIT returns at once with its exit code 0 and a _popen stream is empty.
// - console input for getchar, gets and _ungetch comes from the conhost line
//   queue; with no line ready the call yields and runs again when one arrives.
//
// The exports of msvcrt.dll are also imported from crtdll.dll, msvcrt20.dll,
// msvcrt40.dll and the msvcr7x-12x runtimes, which the dispatcher routes to the
// same msvcrt handlers, so every entry is registered for all of them.

import { CoverageCall, def, defCdecl } from './apiCoverageCore';
import type { CoverageHost } from './apiCoverageCore';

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

const EOF = 0xffff_ffff;
const WEOF = 0xffff;
const ENOENT = 2;
const EBADF = 9;
const EACCES = 13;
const EEXIST = 17;
const EINVAL = 22;
const ERANGE = 34;
const EDEADLOCK = 36;

const EXCEPTION_CONTINUE_EXECUTION = 0;
const EXCEPTION_CONTINUE_SEARCH = 1;
const EXCEPTION_UNWINDING = 2;
const EXCEPTION_EXIT_UNWIND = 4;
const CXX_EXCEPTION = 0xe06d_7363;
const STATUS_UNWIND = 0xc000_0027;

// CONTEXT (x86) register offsets the dispatcher restores on ContinueExecution
const CTX_EBP = 0xb4;
const CTX_EIP = 0xb8;
const CTX_ESP = 0xc4;

// FILE._flag bits the feof/ferror macros of the VC headers test inline
const IOEOF = 0x10;
const IOERR = 0x20;
const O_BINARY = 0x8000;
const O_WTEXT = 0x10000;
const O_U16TEXT = 0x20000;

// ---------------------------------------------------------------------------
// MsvcrtStdio internals, reached through a cast

interface Stream {
	filePtr: number;
	fd: number;
	kind: 'stdin' | 'stdout' | 'stderr' | 'file';
	posixPath: string;
	readable: boolean;
	writable: boolean;
	append: boolean;
	data: Uint8Array;
	size: number;
	pos: number;
	eof: boolean;
	error: boolean;
	dirty: boolean;
	ungetByte: number;
	mode: number;
}

interface Stdio {
	streamsByPtr: Map<number, Stream>;
	streamsByFd: Map<number, Stream>;
	nextFd: number;
	onStdout: (text: string) => void;
	onStderr: (text: string) => void;
	ensureIob(): number;
	setErrno(code: number): void;
	flushStream(s: Stream): Promise<void>;
	ensureStreamCapacity(s: Stream, needed: number): void;
	resolvePosixPath(raw: string): Promise<string>;
	formatPrintfVaList(fmt: string, va: number, wide?: boolean): string;
	getDataExportAddress(name: string): number | null;
	getMainModulePath(): string;
}

interface Conhost {
	partialLineRemainder: string;
	readChars(max: number): string | null;
	hasReadyInput(): boolean;
}

interface HostInternals {
	msvcrt: Stdio;
	crt: { newHandler: number };
	conhost: Conhost;
	waitingForConsoleInput: boolean;
	writeStdout(text: string): void;
	writeStderr(text: string): void;
}

const internals = (c: CoverageCall): HostInternals => c.host as unknown as HostInternals;
const stdio = (c: CoverageCall): Stdio => {
	const s = internals(c).msvcrt;
	s.ensureIob();
	return s;
};
const setErrno = (c: CoverageCall, e: number): void => stdio(c).setErrno(e);
const streamOf = (c: CoverageCall, filePtr: number): Stream | undefined => stdio(c).streamsByPtr.get(filePtr);

// per-subsystem state of this pack (tests run several subsystems in one process)
interface PackState {
	umask: number;
	tmpCounter: number;
	locks: Array<{ path: string; fd: number; start: number; end: number }>;
	popen: Map<number, number>;
	widePushback: Map<number, number>;
	excVtable: number;
	badCastVtable: number;
	unwindingCxx: number;
	tmpnamBuf: number;
	fcvtBuf: number;
	threadTrampoline: number;
}
const states = new WeakMap<CoverageHost, PackState>();
const stateOf = (c: CoverageCall): PackState => {
	let s = states.get(c.host);
	if (!s) {
		s = {
			umask: 0,
			tmpCounter: 0,
			locks: [],
			popen: new Map(),
			widePushback: new Map(),
			excVtable: 0,
			badCastVtable: 0,
			unwindingCxx: 0,
			tmpnamBuf: 0,
			fcvtBuf: 0,
			threadTrampoline: 0,
		};
		states.set(c.host, s);
	}
	return s;
};

const cdecl = (fn: string | readonly string[], h: (c: CoverageCall) => void | Promise<void>): void =>
	defCdecl(CRT, fn, h);

// thiscall: `this` in ECX, the callee pops argc stack dwords like stdcall
const thiscall = (
	fn: string | readonly string[],
	argc: number,
	h: (c: CoverageCall, self: number) => void | Promise<void>
): void => def(CRT, fn, argc, (c) => h(c, c.cpu.ecx >>> 0));

const inGuest = (c: CoverageCall, addr: number, size = 4): boolean => addr >= 0x1000 && addr + size <= c.mem.byteLength;

// runs a compiler funclet (filter, __finally, unwind action, catch block): it
// takes no arguments and reaches the frame's locals through EBP
async function callFunclet(c: CoverageCall, addr: number, frameEbp: number): Promise<number> {
	const cpu = c.cpu;
	const saved = [cpu.esp, cpu.ebp, cpu.ebx, cpu.esi, cpu.edi];
	cpu.ebp = frameEbp >>> 0;
	try {
		return (await c.callGuest(addr, [], true)) >>> 0;
	} finally {
		[cpu.esp, cpu.ebp, cpu.ebx, cpu.esi, cpu.edi] = saved;
	}
}

// thiscall into guest code (copy constructors, destructors)
async function callThis(c: CoverageCall, addr: number, self: number, args: readonly number[]): Promise<number> {
	const cpu = c.cpu;
	const saved = [cpu.esp, cpu.ebp, cpu.ebx, cpu.esi, cpu.edi];
	cpu.ecx = self >>> 0;
	try {
		return (await c.callGuest(addr, args)) >>> 0;
	} finally {
		[cpu.esp, cpu.ebp, cpu.ebx, cpu.esi, cpu.edi] = saved;
	}
}

// ---------------------------------------------------------------------------
// SEH: global unwind, _except_handler3

// calls every handler registered above `target` with an unwinding record so
// __finally blocks and C++ destructors in those frames run, then unlinks them
async function globalUnwind(c: CoverageCall, target: number, rec: number, ctx: number): Promise<void> {
	const fs = c.cpu.fsBase >>> 0;
	const unwindRec = c.scratch(80);
	if (rec !== 0 && inGuest(c, rec, 80)) c.mem.writeBytes(unwindRec, c.mem.readBytes(rec, 80));
	else c.mem.writeU32(unwindRec, STATUS_UNWIND);
	c.mem.writeU32(unwindRec + 4, (c.mem.readU32(unwindRec + 4) | EXCEPTION_UNWINDING) >>> 0);
	const dispCtx = c.scratch(16);
	try {
		let node = c.mem.readU32(fs);
		for (let depth = 0; depth < 256 && node !== target && node !== 0xffff_ffff && inGuest(c, node, 8); depth++) {
			const next = c.mem.readU32(node);
			const handler = c.mem.readU32(node + 4);
			if (inGuest(c, handler, 1)) {
				const saved = [c.cpu.esp, c.cpu.ebp, c.cpu.ebx, c.cpu.esi, c.cpu.edi];
				try {
					await c.callGuest(handler, [unwindRec, node, ctx, dispCtx], true);
				} finally {
					[c.cpu.esp, c.cpu.ebp, c.cpu.ebx, c.cpu.esi, c.cpu.edi] = saved;
				}
			}
			c.mem.writeU32(fs, next);
			if (next <= node) break;
			node = next;
		}
	} finally {
		c.mem.heapFree(unwindRec);
		c.mem.heapFree(dispCtx);
	}
}

// resumes at `eip` in the frame once the dispatcher restores the CONTEXT
function continueAt(c: CoverageCall, ctx: number, eip: number, esp: number, ebp: number, rn: number): void {
	c.mem.writeU32(c.cpu.fsBase >>> 0, rn);
	if (ctx !== 0 && inGuest(c, ctx, 0xcc)) {
		c.mem.writeU32(ctx + CTX_EIP, eip);
		c.mem.writeU32(ctx + CTX_ESP, esp);
		c.mem.writeU32(ctx + CTX_EBP, ebp);
	}
}

cdecl('_global_unwind2', async (c) => {
	await globalUnwind(c, c.arg(0), 0, 0);
	c.ret(0);
});

// VC SEH3 frame: [ebp-18] saved ESP, [ebp-14] EXCEPTION_POINTERS*, then the
// registration at ebp-10 { next, handler, scopetable, trylevel }; scope table
// entries are { previousTryLevel, filter, handler } and a NULL filter marks a
// __finally block
cdecl('_except_handler3', async (c) => {
	const rec = c.arg(0);
	const rn = c.arg(1);
	const ctx = c.arg(2);
	if (!inGuest(c, rec, 20) || !inGuest(c, rn - 8, 24)) return c.ret(EXCEPTION_CONTINUE_SEARCH);
	const frameEbp = (rn + 16) >>> 0;
	if ((c.mem.readU32(rec + 4) & (EXCEPTION_UNWINDING | EXCEPTION_EXIT_UNWIND)) !== 0) {
		await c.callHle('msvcrt.dll', '_local_unwind2', [rn, 0xffff_ffff]);
		return c.ret(EXCEPTION_CONTINUE_SEARCH);
	}
	const xp = c.scratch(8);
	c.mem.writeU32(xp, rec);
	c.mem.writeU32(xp + 4, ctx);
	c.mem.writeU32(rn - 4, xp);
	try {
		const scope = c.mem.readU32(rn + 8);
		let level = c.mem.readI32(rn + 12);
		for (let guard = 0; guard < 256 && level !== -1; guard++) {
			const entry = (scope + level * 12) >>> 0;
			if (level < 0 || !inGuest(c, entry, 12)) break;
			const prev = c.mem.readI32(entry);
			const filter = c.mem.readU32(entry + 4);
			const handler = c.mem.readU32(entry + 8);
			if (filter !== 0) {
				const r = (await callFunclet(c, filter, frameEbp)) | 0;
				if (r < 0) return c.ret(EXCEPTION_CONTINUE_EXECUTION);
				if (r > 0) {
					await globalUnwind(c, rn, rec, ctx);
					await c.callHle('msvcrt.dll', '_local_unwind2', [rn, level >>> 0]);
					c.mem.writeU32(rn + 12, prev >>> 0);
					continueAt(c, ctx, handler, c.mem.readU32(rn - 8), frameEbp, rn);
					return c.ret(EXCEPTION_CONTINUE_EXECUTION);
				}
			}
			level = prev;
		}
		c.ret(EXCEPTION_CONTINUE_SEARCH);
	} finally {
		c.mem.heapFree(xp);
	}
});

// ---------------------------------------------------------------------------
// C++ EH: __CxxFrameHandler
//
// FuncInfo { magic, maxState, pUnwindMap, nTryBlocks, pTryBlockMap, nIPMap,
// pIPMap, pESTypeList, EHFlags }; UnwindMapEntry { toState, action };
// TryBlockMapEntry { tryLow, tryHigh, catchHigh, nCatches, pHandlerArray };
// HandlerType { adjectives, pType, dispCatchObj, addressOfHandler }. The
// registration sits at ebp-0C { next, handler, state } with the saved ESP
// below it at ebp-10.

const FI_EHS_FLAG = 1;

async function frameUnwindToState(
	c: CoverageCall,
	rn: number,
	funcInfo: number,
	target: number,
	cxx: boolean
): Promise<void> {
	const maxState = c.mem.readI32(funcInfo + 4);
	const map = c.mem.readU32(funcInfo + 8);
	let cur = c.mem.readI32(rn + 8);
	const st = stateOf(c);
	if (cxx) st.unwindingCxx++;
	try {
		for (let guard = 0; guard < 4096 && cur !== target && cur >= 0 && cur < maxState; guard++) {
			const entry = (map + cur * 8) >>> 0;
			if (!inGuest(c, entry, 8)) break;
			const toState = c.mem.readI32(entry);
			const action = c.mem.readU32(entry + 4);
			// the state moves first, so an exception inside the action does not run it again
			c.mem.writeU32(rn + 8, toState >>> 0);
			if (inGuest(c, action, 1)) await callFunclet(c, action, rn + 12);
			cur = toState;
		}
	} finally {
		if (cxx) st.unwindingCxx--;
	}
	c.mem.writeU32(rn + 8, cur >>> 0);
}

interface CatchMatch {
	tryLow: number;
	tryHigh: number;
	handler: number;
	catchType: number;
}

function typeName(c: CoverageCall, td: number): string {
	return inGuest(c, td, 9) ? c.mem.readCString(td + 8, 512) : '';
}

function findCatch(
	c: CoverageCall,
	funcInfo: number,
	state: number,
	cxxThrowInfo: number,
	catchSeh: boolean
): CatchMatch | null {
	const nTry = Math.min(c.mem.readU32(funcInfo + 12), 256);
	const map = c.mem.readU32(funcInfo + 16);
	// catchable types of the thrown object: [pType, catchableType] pairs
	const thrown: Array<{ td: number; ct: number; name: string }> = [];
	if (cxxThrowInfo !== 0 && inGuest(c, cxxThrowInfo, 16)) {
		const cta = c.mem.readU32(cxxThrowInfo + 12);
		if (inGuest(c, cta, 4)) {
			const n = Math.min(c.mem.readU32(cta), 64);
			for (let i = 0; i < n; i++) {
				const ct = c.mem.readU32(cta + 4 + i * 4);
				if (!inGuest(c, ct, 28)) continue;
				const td = c.mem.readU32(ct + 4);
				thrown.push({ td, ct, name: typeName(c, td) });
			}
		}
	}
	for (let t = 0; t < nTry; t++) {
		const tb = (map + t * 20) >>> 0;
		if (!inGuest(c, tb, 20)) break;
		const tryLow = c.mem.readI32(tb);
		const tryHigh = c.mem.readI32(tb + 4);
		if (state < tryLow || state > tryHigh) continue;
		const nCatch = Math.min(c.mem.readU32(tb + 12), 64);
		const handlers = c.mem.readU32(tb + 16);
		for (let h = 0; h < nCatch; h++) {
			const ht = (handlers + h * 16) >>> 0;
			if (!inGuest(c, ht, 16)) break;
			const td = c.mem.readU32(ht + 4);
			const ellipsis = td === 0 || typeName(c, td) === '';
			let catchType = 0;
			let ok = false;
			if (cxxThrowInfo !== 0) {
				if (ellipsis) ok = true;
				else {
					const name = typeName(c, td);
					const hit = thrown.find((x) => x.td === td || x.name === name);
					if (hit) {
						ok = true;
						catchType = hit.ct;
					}
				}
			} else ok = ellipsis && catchSeh;
			if (ok) return { tryLow, tryHigh, handler: ht, catchType };
		}
	}
	return null;
}

// copies the thrown object into the catch parameter: by reference stores the
// pointer, a class with a copy constructor gets it called, the rest is copied
async function buildCatchObject(c: CoverageCall, frameEbp: number, ht: number, ct: number, obj: number): Promise<void> {
	const adjectives = c.mem.readU32(ht);
	const disp = c.mem.readI32(ht + 8);
	if (disp === 0 || obj === 0) return;
	const slot = (frameEbp + disp) >>> 0;
	if (!inGuest(c, slot, 4)) return;
	const src = ct !== 0 ? (obj + c.mem.readI32(ct + 8)) >>> 0 : obj;
	if ((adjectives & 8) !== 0) {
		c.mem.writeU32(slot, src);
		return;
	}
	if (ct === 0) return;
	const props = c.mem.readU32(ct);
	const size = c.mem.readU32(ct + 20);
	const copy = c.mem.readU32(ct + 24);
	if ((props & 1) === 0 && inGuest(c, copy, 1)) {
		await callThis(c, copy, slot, [src]);
		return;
	}
	if (size > 0 && inGuest(c, slot, size) && inGuest(c, src, size)) c.mem.writeBytes(slot, c.mem.readBytes(src, size));
}

cdecl('__CxxFrameHandler', async (c) => {
	const funcInfo = c.cpu.eax >>> 0;
	const rec = c.arg(0);
	const rn = c.arg(1);
	const ctx = c.arg(2);
	if (!inGuest(c, funcInfo, 20) || !inGuest(c, rec, 20) || !inGuest(c, rn - 4, 16))
		return c.ret(EXCEPTION_CONTINUE_SEARCH);
	const magic = c.mem.readU32(funcInfo);
	if (magic < 0x1993_0520 || magic > 0x1993_0522) return c.ret(EXCEPTION_CONTINUE_SEARCH);
	const code = c.mem.readU32(rec);
	const flags = c.mem.readU32(rec + 4);
	const frameEbp = (rn + 12) >>> 0;
	if ((flags & (EXCEPTION_UNWINDING | EXCEPTION_EXIT_UNWIND)) !== 0) {
		await frameUnwindToState(c, rn, funcInfo, -1, code === CXX_EXCEPTION);
		return c.ret(EXCEPTION_CONTINUE_SEARCH);
	}
	const isCxx =
		code === CXX_EXCEPTION &&
		c.mem.readU32(rec + 16) >= 3 &&
		(c.mem.readU32(rec + 20) & 0xffff_ffe0) === 0x1993_0520;
	const obj = isCxx ? c.mem.readU32(rec + 24) : 0;
	const throwInfo = isCxx ? c.mem.readU32(rec + 28) : 0;
	// /EHs code (EHFlags bit 0 in the 0x19930522 layout) never catches SEH in catch(...)
	const catchSeh = !(
		magic >= 0x1993_0522 &&
		inGuest(c, funcInfo, 36) &&
		(c.mem.readU32(funcInfo + 32) & FI_EHS_FLAG) !== 0
	);
	const state = c.mem.readI32(rn + 8);
	const m = findCatch(c, funcInfo, state, isCxx ? throwInfo || 1 : 0, catchSeh);
	if (!m) return c.ret(EXCEPTION_CONTINUE_SEARCH);
	if (isCxx) await buildCatchObject(c, frameEbp, m.handler, m.catchType, obj);
	await globalUnwind(c, rn, rec, ctx);
	await frameUnwindToState(c, rn, funcInfo, m.tryLow, isCxx);
	c.mem.writeU32(rn + 8, (m.tryHigh + 1) >>> 0);
	const cont = await callFunclet(c, c.mem.readU32(m.handler + 12), frameEbp);
	// the thrown object dies when its catch block ends
	if (isCxx && inGuest(c, throwInfo, 8)) {
		const dtor = c.mem.readU32(throwInfo + 4);
		if (inGuest(c, dtor, 1) && obj !== 0) await callThis(c, dtor, obj, []);
	}
	continueAt(c, ctx, cont, c.mem.readU32(rn - 4), frameEbp, rn);
	c.ret(EXCEPTION_CONTINUE_EXECUTION);
});

cdecl('__uncaught_exception', (c) => c.ret(stateOf(c).unwindingCxx > 0 ? 1 : 0));

// ---------------------------------------------------------------------------
// C++ runtime classes: exception { vfptr, const char *name, int doFree } and
// bad_cast deriving from it; type_info { vfptr, char *undecoratedName, char
// decoratedName[] }

const EXC_SIZE = 12;

// a vtable of HLE thunks { scalar/vector deleting destructor, what } preceded
// by an RTTI complete object locator, so typeid and dynamic_cast see the class
function makeVtable(c: CoverageCall, cls: string, bases: string[]): number {
	const mem = c.mem;
	const typeDesc = (name: string): number => {
		const decorated = `.?AV${name}@@`;
		const td = mem.heapAlloc(8 + decorated.length + 1, true);
		mem.writeCString(td + 8, decorated);
		return td;
	};
	const all = [cls, ...bases];
	const bcds = all.map((n, i) => {
		const bcd = mem.heapAlloc(28, true);
		mem.writeU32(bcd, typeDesc(n));
		mem.writeU32(bcd + 4, all.length - 1 - i); // numContainedBases
		mem.writeU32(bcd + 8, 0); // mdisp
		mem.writeU32(bcd + 12, 0xffff_ffff); // pdisp
		mem.writeU32(bcd + 16, 0); // vdisp
		return bcd;
	});
	const arr = mem.heapAlloc(all.length * 4, true);
	bcds.forEach((b, i) => mem.writeU32(arr + i * 4, b));
	const chd = mem.heapAlloc(16, true);
	mem.writeU32(chd + 8, all.length);
	mem.writeU32(chd + 12, arr);
	const col = mem.heapAlloc(20, true);
	mem.writeU32(col + 12, mem.readU32(bcds[0]));
	mem.writeU32(col + 16, chd);
	const block = mem.heapAlloc(12, true);
	mem.writeU32(block, col);
	const thunk = (fn: string): number => c.host.imports.register('msvcrt.dll', fn).thunkAddr;
	mem.writeU32(block + 4, thunk(`??_E${cls}@@UAEPAXI@Z`));
	mem.writeU32(block + 8, thunk('?what@exception@@UBEPBDXZ'));
	return block + 4;
}

function excVtable(c: CoverageCall): number {
	const st = stateOf(c);
	if (st.excVtable === 0) st.excVtable = makeVtable(c, 'exception', []);
	return st.excVtable;
}

function badCastVtable(c: CoverageCall): number {
	const st = stateOf(c);
	if (st.badCastVtable === 0) st.badCastVtable = makeVtable(c, 'bad_cast', ['exception']);
	return st.badCastVtable;
}

// copies the name into the heap when doFree is set, as the msvcrt constructor does
function excInit(c: CoverageCall, self: number, vtable: number, name: number, copy: boolean): void {
	c.mem.writeU32(self, vtable);
	if (name !== 0 && copy) {
		c.mem.writeU32(self + 4, c.allocStr(c.mem.readCString(name, 0x10000), false));
		c.mem.writeU32(self + 8, 1);
	} else {
		c.mem.writeU32(self + 4, name);
		c.mem.writeU32(self + 8, 0);
	}
}

function excCopy(c: CoverageCall, self: number, vtable: number, rhs: number): void {
	if (self === rhs) return;
	const name = c.mem.readU32(rhs + 4);
	excInit(c, self, vtable, name, c.mem.readU32(rhs + 8) !== 0);
}

function excDtor(c: CoverageCall, self: number, vtable: number): void {
	c.mem.writeU32(self, vtable);
	if (c.mem.readU32(self + 8) !== 0) c.mem.heapFree(c.mem.readU32(self + 4));
	c.mem.writeU32(self + 4, 0);
	c.mem.writeU32(self + 8, 0);
}

// ??0exception@@QAE@ABQBD@Z: the argument is a reference to the char pointer
thiscall('??0exception@@QAE@ABQBD@Z', 1, (c, self) => {
	const ref = c.arg(0);
	excInit(c, self, excVtable(c), ref !== 0 ? c.mem.readU32(ref) : 0, true);
	c.ret(self);
});
thiscall('??0exception@@QAE@ABQBDH@Z', 2, (c, self) => {
	const ref = c.arg(0);
	excInit(c, self, excVtable(c), ref !== 0 ? c.mem.readU32(ref) : 0, false);
	c.ret(self);
});
thiscall('??0exception@@QAE@ABV0@@Z', 1, (c, self) => {
	excCopy(c, self, excVtable(c), c.arg(0));
	c.ret(self);
});
thiscall('??0exception@@QAE@XZ', 0, (c, self) => {
	excInit(c, self, excVtable(c), 0, false);
	c.ret(self);
});
thiscall('??1exception@@UAE@XZ', 0, (c, self) => {
	excDtor(c, self, excVtable(c));
	c.ret(0);
});
thiscall('??4exception@@QAEAAV0@ABV0@@Z', 1, (c, self) => {
	const rhs = c.arg(0);
	if (rhs !== self) {
		const vt = c.mem.readU32(self);
		excDtor(c, self, vt);
		excCopy(c, self, vt, rhs);
	}
	c.ret(self);
});
thiscall('?what@exception@@UBEPBDXZ', 0, (c, self) => {
	const name = c.mem.readU32(self + 4);
	c.ret(name !== 0 ? name : c.mem.allocStaticStringA('Unknown exception'));
});

thiscall('??0bad_cast@@QAE@ABV0@@Z', 1, (c, self) => {
	excCopy(c, self, badCastVtable(c), c.arg(0));
	c.ret(self);
});
thiscall('??0bad_cast@@QAE@PBD@Z', 1, (c, self) => {
	excInit(c, self, badCastVtable(c), c.arg(0), true);
	c.ret(self);
});
thiscall('??0bad_cast@@QAE@ABQBD@Z', 1, (c, self) => {
	const ref = c.arg(0);
	excInit(c, self, badCastVtable(c), ref !== 0 ? c.mem.readU32(ref) : 0, true);
	c.ret(self);
});
thiscall('??1bad_cast@@UAE@XZ', 0, (c, self) => {
	excDtor(c, self, excVtable(c));
	c.ret(0);
});

// scalar (??_G) and vector (??_E) deleting destructors: flag 2 means an array
// with its element count in the dword before it, flag 1 frees the memory
for (const cls of ['exception', 'bad_cast']) {
	const deleting = (c: CoverageCall, self: number): void => {
		const flags = c.arg(0);
		const vt = excVtable(c);
		if ((flags & 2) !== 0) {
			const n = c.mem.readU32(self - 4);
			for (let i = n - 1; i >= 0; i--) excDtor(c, self + i * EXC_SIZE, vt);
			if ((flags & 1) !== 0) c.mem.heapFree(self - 4);
			return c.ret(self - 4);
		}
		excDtor(c, self, vt);
		if ((flags & 1) !== 0) c.mem.heapFree(self);
		c.ret(self);
	};
	thiscall(`??_G${cls}@@UAEPAXI@Z`, 1, deleting);
	thiscall(`??_E${cls}@@UAEPAXI@Z`, 1, deleting);
}

// the undecorated name is allocated on the first type_info::name call
thiscall('??1type_info@@UAE@XZ', 0, (c, self) => {
	const name = c.mem.readU32(self + 4);
	if (name !== 0 && c.mem.heapSize(name) > 0) c.mem.heapFree(name);
	c.mem.writeU32(self + 4, 0);
	c.ret(0);
});

// shares the handler slot with the C _set_new_handler of src/nt/crt, which _callnewh reads
cdecl('?_set_new_handler@@YAP6AHI@ZP6AHI@Z@Z', (c) => {
	const crt = internals(c).crt;
	const old = crt.newHandler >>> 0;
	crt.newHandler = c.arg(0);
	c.ret(old);
});

// ---------------------------------------------------------------------------
// character classes over the _pctype table of MsvcrtStdio

function pctypeVar(c: CoverageCall): number {
	return stdio(c).getDataExportAddress('_pctype') ?? 0;
}

function ctypeOf(c: CoverageCall, ch: number): number {
	const v = pctypeVar(c);
	if (v === 0 || ch < -1 || ch > 255) return 0;
	return c.mem.readU16((c.mem.readU32(v) + ch * 2) >>> 0);
}

cdecl('__p__pctype', (c) => c.ret(pctypeVar(c)));
cdecl('_isctype', (c) => c.ret(ctypeOf(c, c.argI(0)) & c.arg(1) & 0xffff));
// _LEADBYTE (0x8000): code page 1252 has no lead bytes
cdecl('isleadbyte', (c) => c.ret(ctypeOf(c, c.argI(0) & 0xff) & 0x8000));
cdecl('_mbstrlen', (c) => c.ret(c.arg(0) === 0 ? 0 : c.mem.readCString(c.arg(0), 0x7fff_ffff).length));

// ---------------------------------------------------------------------------
// path splitting and building

export interface PathParts {
	drive: string;
	dir: string;
	fname: string;
	ext: string;
}

export function splitPath(path: string): PathParts {
	let rest = path;
	let drive = '';
	if (rest.length >= 2 && rest[1] === ':') {
		drive = rest.slice(0, 2);
		rest = rest.slice(2);
	}
	const slash = Math.max(rest.lastIndexOf('\\'), rest.lastIndexOf('/'));
	const dir = slash >= 0 ? rest.slice(0, slash + 1) : '';
	const file = slash >= 0 ? rest.slice(slash + 1) : rest;
	const dot = file.lastIndexOf('.');
	return dot >= 0
		? { drive, dir, fname: file.slice(0, dot), ext: file.slice(dot) }
		: { drive, dir, fname: file, ext: '' };
}

export function makePath(drive: string, dir: string, fname: string, ext: string): string {
	let out = '';
	if (drive !== '') out += `${drive[0]}:`;
	if (dir !== '') {
		out += dir;
		if (!dir.endsWith('\\') && !dir.endsWith('/')) out += '\\';
	}
	out += fname;
	if (ext !== '') out += ext.startsWith('.') ? ext : `.${ext}`;
	return out;
}

// _MAX_DRIVE, _MAX_DIR, _MAX_FNAME, _MAX_EXT: _splitpath truncates to these
const SPLIT_LIMITS = [3, 256, 256, 256];

cdecl(['_splitpath'], (c) => {
	const p = splitPath(c.argStr(0, false));
	[p.drive, p.dir, p.fname, p.ext].forEach((s, i) => c.putStr(c.arg(i + 1), s, SPLIT_LIMITS[i], false));
	c.ret(0);
});

cdecl('_wsplitpath_s', (c) => {
	const path = c.arg(0);
	const bufs = [1, 3, 5, 7].map((i) => ({ ptr: c.arg(i), size: c.arg(i + 1) }));
	const clear = (): void => bufs.forEach((b) => b.ptr !== 0 && b.size > 0 && c.mem.writeU16(b.ptr, 0));
	if (path === 0 || bufs.some((b) => (b.ptr === 0) !== (b.size === 0))) {
		clear();
		setErrno(c, EINVAL);
		return c.ret(EINVAL);
	}
	const p = splitPath(c.str(path, true, 0x8000));
	const parts = [p.drive, p.dir, p.fname, p.ext];
	if (parts.some((s, i) => bufs[i].ptr !== 0 && s.length + 1 > bufs[i].size)) {
		clear();
		setErrno(c, ERANGE);
		return c.ret(ERANGE);
	}
	parts.forEach((s, i) => c.putStr(bufs[i].ptr, s, bufs[i].size, true));
	c.ret(0);
});

cdecl(['_makepath', '_wmakepath'], (c) => {
	const wide = c.fn === '_wmakepath';
	const out = c.arg(0);
	const s = [1, 2, 3, 4].map((i) => c.argStr(i, wide));
	const text = makePath(s[0], s[1], s[2], s[3]);
	if (out !== 0) {
		if (wide) c.mem.writeWString(out, text, 260);
		else c.mem.writeCString(out, text, 260);
	}
	c.ret(0);
});

// ---------------------------------------------------------------------------
// threads, stack and assertions

// _beginthread takes a cdecl void(void *) routine; the trampoline calls it with
// the argument from a { routine, arg } block and returns 0 as the stdcall
// thread procedure CreateThread expects
const THREAD_TRAMPOLINE = [
	0x8b,
	0x44,
	0x24,
	0x04, // mov eax, [esp+4]
	0xff,
	0x70,
	0x04, // push dword [eax+4]
	0xff,
	0x10, // call [eax]
	0x83,
	0xc4,
	0x04, // add esp, 4
	0x31,
	0xc0, // xor eax, eax
	0xc2,
	0x04,
	0x00, // ret 4
];

cdecl('_beginthread', async (c) => {
	const st = stateOf(c);
	if (st.threadTrampoline === 0) {
		st.threadTrampoline = c.mem.heapAlloc(THREAD_TRAMPOLINE.length, true);
		c.mem.writeBytes(st.threadTrampoline, new Uint8Array(THREAD_TRAMPOLINE));
	}
	const block = c.mem.heapAlloc(8, true);
	c.mem.writeU32(block, c.arg(0));
	c.mem.writeU32(block + 4, c.arg(2));
	const h = await c.callHle('kernel32.dll', 'CreateThread', [0, c.arg(1), st.threadTrampoline, block, 0, 0]);
	if (h === 0) {
		c.mem.heapFree(block);
		setErrno(c, 11); // EAGAIN
		return c.ret(0xffff_ffff);
	}
	c.ret(h);
});

// no guard page was consumed, so there is nothing to restore
cdecl('_resetstkoflw', (c) => c.ret(1));

const IDIGNORE = 5;

cdecl('_assert', async (c) => {
	const expr = c.argStr(0, false);
	const file = c.argStr(1, false);
	const line = c.arg(2);
	internals(c).writeStderr(`Assertion failed: ${expr}, file ${file}, line ${line}\n`);
	const exe = stdio(c).getMainModulePath();
	const text =
		`Assertion failed!\n\nProgram: ${exe}\nFile: ${file}\nLine: ${line}\n\nExpression: ${expr}\n\n` +
		'For information on how your program can cause an assertion\nfailure, see the Visual C++ documentation on asserts\n\n' +
		'(Press Retry to debug the application - JIT must be enabled)';
	const msg = c.allocStr(text, false);
	const cap = c.allocStr('Microsoft Visual C++ Runtime Library', false);
	// MB_ABORTRETRYIGNORE | MB_ICONHAND | MB_SETFOREGROUND | MB_TASKMODAL
	const r = await c.callHle('user32.dll', 'MessageBoxA', [0, msg, cap, 0x12012]);
	c.mem.heapFree(msg);
	c.mem.heapFree(cap);
	if (r === IDIGNORE) return c.ret(0);
	internals(c).writeStderr('\nabnormal program termination\n');
	await c.tailCall('msvcrt.dll', 'abort');
});

// ---------------------------------------------------------------------------
// stream helpers over the MsvcrtStdio tables

// the conhost line queue gives whole lines ending in CR LF; text mode drops the
// CR and Ctrl+Z reads as end of file. null: no line is ready yet
function consoleChar(c: CoverageCall): number | null {
	const con = internals(c).conhost;
	for (let guard = 0; guard < 4096; guard++) {
		const ch = con.readChars(1);
		if (ch === null) return null;
		if (ch === '\r') continue;
		if (ch === '\x1a') return -1;
		return ch.charCodeAt(0) & 0xff;
	}
	return null;
}

// leaves EIP on the thunk: the runner resumes here once console input arrives
function waitForConsole(c: CoverageCall): void {
	c.returned = true;
	internals(c).waitingForConsoleInput = true;
}

// next byte, -1 at end of file, null when stdin has no line ready
function readByte(c: CoverageCall, s: Stream): number | null {
	if (s.ungetByte >= 0) {
		const b = s.ungetByte;
		s.ungetByte = -1;
		return b;
	}
	if (s.kind === 'stdin') {
		const ch = consoleChar(c);
		if (ch === null) return null;
		if (ch < 0) s.eof = true;
		return ch;
	}
	if (!s.readable) {
		s.error = true;
		return -1;
	}
	if (s.pos >= s.size) {
		s.eof = true;
		return -1;
	}
	return s.data[s.pos++];
}

function writeBytes(c: CoverageCall, s: Stream, bytes: Uint8Array): boolean {
	if (!s.writable) {
		s.error = true;
		return false;
	}
	if (s.kind === 'stdout' || s.kind === 'stderr') {
		let text = '';
		for (const b of bytes) text += String.fromCharCode(b);
		if (s.kind === 'stdout') stdio(c).onStdout(text);
		else stdio(c).onStderr(text);
		return true;
	}
	if (s.append) s.pos = s.size;
	stdio(c).ensureStreamCapacity(s, s.pos + bytes.length);
	s.data.set(bytes, s.pos);
	s.pos += bytes.length;
	if (s.pos > s.size) s.size = s.pos;
	s.dirty = true;
	s.ungetByte = -1;
	return true;
}

// FILE._cnt goes back to 0 (the getc/putc macros decremented it before calling
// _filbuf/_flsbuf) and _flag carries the end-of-file and error bits feof and
// ferror test inline
function syncFile(c: CoverageCall, s: Stream): void {
	const fp = s.filePtr;
	if (!inGuest(c, fp, 32)) return;
	let flag = c.mem.readU32(fp + 12);
	flag = s.eof ? flag | IOEOF : flag & ~IOEOF;
	flag = s.error ? flag | IOERR : flag & ~IOERR;
	c.mem.writeU32(fp + 12, flag >>> 0);
	c.mem.writeU32(fp + 4, 0);
}

const isWideBinary = (s: Stream): boolean => s.kind === 'file' && (s.mode & (O_BINARY | O_WTEXT | O_U16TEXT)) !== 0;

// binary and Unicode modes store UTF-16LE; text mode stores one byte per
// character of the "C" locale
function writeWide(c: CoverageCall, s: Stream, text: string): boolean {
	if (s.kind === 'stdout' || s.kind === 'stderr') {
		if (!s.writable) return false;
		if (s.kind === 'stdout') stdio(c).onStdout(text);
		else stdio(c).onStderr(text);
		return true;
	}
	if (isWideBinary(s)) {
		const b = new Uint8Array(text.length * 2);
		for (let i = 0; i < text.length; i++) {
			b[i * 2] = text.charCodeAt(i) & 0xff;
			b[i * 2 + 1] = text.charCodeAt(i) >>> 8;
		}
		return writeBytes(c, s, b);
	}
	const b = new Uint8Array(text.length);
	for (let i = 0; i < text.length; i++) {
		const ch = text.charCodeAt(i);
		b[i] = ch > 0xff ? 0x3f : ch;
	}
	return writeBytes(c, s, b);
}

// next wide character, -1 at end of file, null when stdin has no line ready
function readWide(c: CoverageCall, s: Stream): number | null {
	const pend = stateOf(c).widePushback;
	const p = pend.get(s.filePtr);
	if (p !== undefined) {
		pend.delete(s.filePtr);
		return p;
	}
	if (isWideBinary(s)) {
		const lo = readByte(c, s);
		if (lo === null || lo < 0) return lo;
		const hi = readByte(c, s);
		if (hi === null || hi < 0) return -1;
		return lo | (hi << 8);
	}
	const b = readByte(c, s);
	if (b === 0x0d && s.kind === 'file' && s.pos < s.size && s.data[s.pos] === 0x0a) {
		s.pos++;
		return 0x0a;
	}
	return b;
}

function addStream(
	c: CoverageCall,
	opts: {
		readable: boolean;
		writable: boolean;
		append?: boolean;
		mode: number;
		shared?: { data: Uint8Array; size: number };
	}
): Stream {
	const ms = stdio(c);
	const fp = c.mem.heapAlloc(32, true);
	const fd = ms.nextFd++;
	c.mem.writeU32(fp + 16, fd);
	const s: Stream = {
		filePtr: fp,
		fd,
		kind: 'file',
		posixPath: '',
		readable: opts.readable,
		writable: opts.writable,
		append: opts.append ?? false,
		data: new Uint8Array(4096),
		size: 0,
		pos: 0,
		eof: false,
		error: false,
		dirty: false,
		ungetByte: -1,
		mode: opts.mode,
	};
	// memory only: never flushed to a path, so the bytes go away with the stream
	Object.defineProperty(s, 'dirty', { get: () => false, set: () => {}, enumerable: true });
	const shared = opts.shared;
	if (shared) {
		// both ends of a pipe see one buffer; each end keeps its own position
		Object.defineProperty(s, 'data', {
			get: () => shared.data,
			set: (v: Uint8Array) => (shared.data = v),
			enumerable: true,
		});
		Object.defineProperty(s, 'size', {
			get: () => shared.size,
			set: (v: number) => (shared.size = v),
			enumerable: true,
		});
	}
	ms.streamsByPtr.set(fp, s);
	ms.streamsByFd.set(fd, s);
	return s;
}

async function closeStream(c: CoverageCall, s: Stream): Promise<void> {
	const ms = stdio(c);
	await ms.flushStream(s);
	if (s.kind !== 'file') return;
	ms.streamsByPtr.delete(s.filePtr);
	ms.streamsByFd.delete(s.fd);
	stateOf(c).widePushback.delete(s.filePtr);
	stateOf(c).popen.delete(s.filePtr);
	c.mem.heapFree(s.filePtr);
}

const stdinStream = (c: CoverageCall): Stream | undefined => stdio(c).streamsByFd.get(0);
const stdoutStream = (c: CoverageCall): Stream | undefined => stdio(c).streamsByFd.get(1);

// ---------------------------------------------------------------------------
// byte and wide character stream calls

cdecl('_filbuf', (c) => {
	const s = streamOf(c, c.arg(0));
	if (!s) return c.ret(EOF);
	const b = readByte(c, s);
	if (b === null) return waitForConsole(c);
	syncFile(c, s);
	c.ret(b < 0 ? EOF : b);
});

cdecl('_flsbuf', (c) => {
	const ch = c.arg(0) & 0xff;
	const s = streamOf(c, c.arg(1));
	if (!s) return c.ret(EOF);
	const ok = writeBytes(c, s, new Uint8Array([ch]));
	syncFile(c, s);
	c.ret(ok ? ch : EOF);
});

cdecl(['fputwc', 'putwc'], (c) => {
	const ch = c.arg(0) & 0xffff;
	const s = streamOf(c, c.arg(1));
	if (!s || !writeWide(c, s, String.fromCharCode(ch))) return c.ret(WEOF);
	c.ret(ch);
});

cdecl('fputws', (c) => {
	const s = streamOf(c, c.arg(1));
	if (!s || c.arg(0) === 0) return c.ret(WEOF);
	c.ret(writeWide(c, s, c.str(c.arg(0), true, 0x100000)) ? 0 : WEOF);
});

cdecl('getwc', (c) => {
	const s = streamOf(c, c.arg(0));
	if (!s) return c.ret(WEOF);
	const ch = readWide(c, s);
	if (ch === null) return waitForConsole(c);
	syncFile(c, s);
	c.ret(ch < 0 ? WEOF : ch);
});

cdecl('ungetwc', (c) => {
	const ch = c.arg(0) & 0xffff;
	const s = streamOf(c, c.arg(1));
	if (!s || ch === WEOF) return c.ret(WEOF);
	if (isWideBinary(s) && s.pos >= 2 && s.data[s.pos - 2] === (ch & 0xff) && s.data[s.pos - 1] === ch >>> 8)
		s.pos -= 2;
	else if (!isWideBinary(s) && ch <= 0xff && s.ungetByte < 0) s.ungetByte = ch;
	else stateOf(c).widePushback.set(s.filePtr, ch);
	s.eof = false;
	syncFile(c, s);
	c.ret(ch);
});

cdecl('fgetws', (c) => {
	const buf = c.arg(0);
	const n = c.argI(1);
	const s = streamOf(c, c.arg(2));
	if (!s || buf === 0 || n <= 0) return c.ret(0);
	let out = '';
	while (out.length < n - 1) {
		const ch = readWide(c, s);
		if (ch === null) {
			if (out === '') return waitForConsole(c);
			break;
		}
		if (ch < 0) break;
		out += String.fromCharCode(ch);
		if (ch === 0x0a) break;
	}
	syncFile(c, s);
	if (out === '') return c.ret(0);
	c.mem.writeWString(buf, out, n);
	c.ret(buf);
});

const printfArgs = (c: CoverageCall, index: number): number => (c.cpu.esp + 4 + index * 4) >>> 0;

cdecl(['fwprintf', 'vfwprintf'], (c) => {
	const s = streamOf(c, c.arg(0));
	const fmt = c.str(c.arg(1), true, 0x10000);
	const va = c.fn === 'vfwprintf' ? c.arg(2) : printfArgs(c, 2);
	const text = stdio(c).formatPrintfVaList(fmt, va, true);
	if (!s || !writeWide(c, s, text)) return c.ret(0xffff_ffff);
	c.ret(text.length);
});

cdecl(['wprintf', 'wprintf_s'], (c) => {
	const text = stdio(c).formatPrintfVaList(c.str(c.arg(0), true, 0x10000), printfArgs(c, 1), true);
	const s = stdoutStream(c);
	if (!s || !writeWide(c, s, text)) return c.ret(0xffff_ffff);
	c.ret(text.length);
});

// fpos_t is a 64-bit byte offset
cdecl('fgetpos', (c) => {
	const s = streamOf(c, c.arg(0));
	const out = c.arg(1);
	if (!s || out === 0) {
		setErrno(c, s ? EINVAL : EBADF);
		return c.ret(0xffff_ffff);
	}
	const pos = Math.max(0, s.pos - (s.ungetByte >= 0 ? 1 : 0));
	c.mem.writeU32(out, pos >>> 0);
	c.mem.writeU32(out + 4, 0);
	c.ret(0);
});

cdecl('fsetpos', (c) => {
	const s = streamOf(c, c.arg(0));
	const p = c.arg(1);
	if (!s || p === 0) {
		setErrno(c, s ? EINVAL : EBADF);
		return c.ret(0xffff_ffff);
	}
	const pos = c.mem.readU32(p);
	if (c.mem.readI32(p + 4) < 0) {
		setErrno(c, EINVAL);
		return c.ret(0xffff_ffff);
	}
	s.pos = pos;
	s.eof = false;
	s.ungetByte = -1;
	stateOf(c).widePushback.delete(s.filePtr);
	syncFile(c, s);
	c.ret(0);
});

cdecl('_telli64', (c) => {
	const s = stdio(c).streamsByFd.get(c.argI(0));
	if (!s) {
		setErrno(c, EBADF);
		return c.ret64(-1n);
	}
	c.ret64(BigInt(s.pos));
});

cdecl('_chsize', async (c) => {
	const s = stdio(c).streamsByFd.get(c.argI(0));
	const size = c.argI(1);
	if (!s) {
		setErrno(c, EBADF);
		return c.ret(0xffff_ffff);
	}
	if (!s.writable || s.kind !== 'file') {
		setErrno(c, EACCES);
		return c.ret(0xffff_ffff);
	}
	if (size < 0) {
		setErrno(c, EINVAL);
		return c.ret(0xffff_ffff);
	}
	if (size > s.size) {
		stdio(c).ensureStreamCapacity(s, size);
		s.data.fill(0, s.size, size);
	}
	s.size = size;
	s.dirty = true;
	// the new length is visible to other opens of the path at once, as on disk
	if (s.posixPath !== '') await stdio(c).flushStream(s);
	c.ret(0);
});

// _locking modes: _LK_UNLCK, _LK_LOCK, _LK_NBLCK, _LK_RLCK, _LK_NBRLCK. Locks
// belong to an fd and cover nbytes from the current position
cdecl('_locking', (c) => {
	const fd = c.argI(0);
	const mode = c.arg(1);
	const n = c.argI(2);
	const s = stdio(c).streamsByFd.get(fd);
	if (!s || n < 0) {
		setErrno(c, s ? EINVAL : EBADF);
		return c.ret(0xffff_ffff);
	}
	const locks = stateOf(c).locks;
	const path = s.posixPath || `fd:${fd}`;
	const start = s.pos;
	const end = s.pos + n;
	if (mode === 0) {
		const i = locks.findIndex((l) => l.path === path && l.fd === fd && l.start === start && l.end === end);
		if (i < 0) {
			setErrno(c, EACCES);
			return c.ret(0xffff_ffff);
		}
		locks.splice(i, 1);
		return c.ret(0);
	}
	if (mode > 4) {
		setErrno(c, EINVAL);
		return c.ret(0xffff_ffff);
	}
	if (locks.some((l) => l.path === path && l.start < end && start < l.end)) {
		// the blocking modes retry for 10 seconds and then report a deadlock
		setErrno(c, mode === 2 || mode === 4 ? EACCES : EDEADLOCK);
		return c.ret(0xffff_ffff);
	}
	locks.push({ path, fd, start, end });
	c.ret(0);
});

// the share flag has no effect: nothing outside this process opens the files
cdecl('_fsopen', (c) => c.tailCall('msvcrt.dll', 'fopen'));
cdecl('_wfsopen', (c) => c.tailCall('msvcrt.dll', '_wfopen'));

cdecl('tmpfile', (c) => c.ret(addStream(c, { readable: true, writable: true, mode: O_BINARY }).filePtr));

cdecl('_pipe', (c) => {
	const pfds = c.arg(0);
	if (pfds === 0) {
		setErrno(c, EINVAL);
		return c.ret(0xffff_ffff);
	}
	const shared = { data: new Uint8Array(Math.max(4096, c.arg(1))), size: 0 };
	const mode = (c.arg(2) & O_BINARY) !== 0 ? O_BINARY : 0x4000;
	const r = addStream(c, { readable: true, writable: false, mode, shared });
	const w = addStream(c, { readable: false, writable: true, append: true, mode, shared });
	c.mem.writeU32(pfds, r.fd);
	c.mem.writeU32(pfds + 4, w.fd);
	c.ret(0);
});

cdecl('_flushall', async (c) => {
	const ms = stdio(c);
	let n = 0;
	for (const s of [...ms.streamsByPtr.values()]) {
		if (s.dirty) await ms.flushStream(s);
		n++;
	}
	c.ret(n);
});

cdecl('_fcloseall', async (c) => {
	let n = 0;
	for (const s of [...stdio(c).streamsByPtr.values()]) {
		if (s.kind !== 'file') continue;
		await closeStream(c, s);
		n++;
	}
	c.ret(n);
});

// ---------------------------------------------------------------------------
// console

cdecl('getchar', (c) => {
	const s = stdinStream(c);
	if (!s) return c.ret(EOF);
	const b = readByte(c, s);
	if (b === null) return waitForConsole(c);
	syncFile(c, s);
	c.ret(b < 0 ? EOF : b);
});

cdecl('gets', (c) => {
	const buf = c.arg(0);
	const s = stdinStream(c);
	if (!s || buf === 0) return c.ret(0);
	if (s.ungetByte < 0 && !internals(c).conhost.hasReadyInput()) return waitForConsole(c);
	let out = '';
	let any = false;
	for (;;) {
		const b = readByte(c, s);
		if (b === null || b < 0) break;
		any = true;
		if (b === 0x0a) break;
		out += String.fromCharCode(b);
	}
	syncFile(c, s);
	if (!any) return c.ret(0);
	c.mem.writeCString(buf, out);
	c.ret(buf);
});

cdecl('_putch', (c) => {
	const ch = c.arg(0) & 0xff;
	internals(c).writeStdout(String.fromCharCode(ch));
	c.ret(ch);
});

// the character goes back in front of the console queue that _getch reads
cdecl('_ungetch', (c) => {
	const ch = c.argI(0);
	if (ch === -1) return c.ret(EOF);
	const con = internals(c).conhost;
	con.partialLineRemainder = String.fromCharCode(ch & 0xff) + con.partialLineRemainder;
	c.ret(ch & 0xff);
});

// ---------------------------------------------------------------------------
// scanf
//
// The sscanf engine of MsvcrtStdio does not report how much input it used,
// which fscanf needs to move the stream position, and it cannot read the
// buffer size argument the _s variants pass after each %s, %c and %[; this one
// does both.

export interface ScanResult {
	// fields assigned, or -1 when the input ended before the first conversion
	count: number;
	consumed: number;
}

export interface ScanSink {
	nextArg(): number;
	writeInt(ptr: number, value: bigint, bytes: number): void;
	writeFloat(ptr: number, value: number, double: boolean): void;
	// returns false when the secure buffer is too small
	writeText(ptr: number, text: string, wide: boolean, terminate: boolean, size: number): boolean;
}

const isWs = (ch: string | undefined): boolean =>
	ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\v' || ch === '\f';

export function scanFormatted(
	input: string,
	fmt: string,
	wideFmt: boolean,
	secure: boolean,
	sink: ScanSink
): ScanResult {
	let si = 0;
	let fi = 0;
	let assigned = 0;
	let converted = false;
	const done = (inputFailure: boolean): ScanResult => ({
		count: inputFailure && !converted ? -1 : assigned,
		consumed: si,
	});
	while (fi < fmt.length) {
		const f = fmt[fi];
		if (isWs(f)) {
			while (isWs(fmt[fi])) fi++;
			while (isWs(input[si])) si++;
			continue;
		}
		if (f !== '%' || fmt[fi + 1] === '%') {
			if (f === '%') {
				fi++;
				while (isWs(input[si])) si++;
			}
			if (si >= input.length) return done(true);
			if (input[si] !== fmt[fi]) return done(false);
			si++;
			fi++;
			continue;
		}
		fi++;
		const suppress = fmt[fi] === '*';
		if (suppress) fi++;
		let width = 0;
		while (fmt[fi] >= '0' && fmt[fi] <= '9') width = width * 10 + (fmt.charCodeAt(fi++) - 48);
		let size = '';
		if (fmt.startsWith('I64', fi)) {
			size = 'll';
			fi += 3;
		} else if (fmt.startsWith('I32', fi)) fi += 3;
		else if (fmt.startsWith('hh', fi) || fmt.startsWith('ll', fi)) {
			size = fmt.slice(fi, fi + 2);
			fi += 2;
		} else if ('hlLwjzt'.includes(fmt[fi] ?? '\0')) size = fmt[fi++];
		let spec = fmt[fi++] ?? '';
		// wideness of %s, %c and %[: the format's own width, flipped by h/l/w and capitals
		let wide = wideFmt;
		if (spec === 'S' || spec === 'C') {
			wide = !wideFmt;
			spec = spec.toLowerCase();
		}
		if (size === 'h') wide = false;
		else if (size === 'l' || size === 'w') wide = true;

		if (spec === 'n') {
			if (!suppress) sink.writeInt(sink.nextArg(), BigInt(si), 4);
			continue;
		}
		if (spec !== 'c' && spec !== '[') while (isWs(input[si])) si++;
		if (si >= input.length) return done(true);
		const limit = width > 0 ? Math.min(input.length, si + width) : input.length;

		if ('diouxXp'.includes(spec)) {
			let j = si;
			let neg = false;
			if (input[j] === '+' || input[j] === '-') {
				neg = input[j] === '-';
				j++;
			}
			let radix = spec === 'o' ? 8 : spec === 'x' || spec === 'X' || spec === 'p' ? 16 : 10;
			if (
				(spec === 'i' || radix === 16) &&
				input[j] === '0' &&
				(input[j + 1] === 'x' || input[j + 1] === 'X') &&
				j + 2 < limit
			) {
				radix = 16;
				j += 2;
			} else if (spec === 'i' && input[j] === '0') radix = 8;
			const digitsStart = j;
			let v = 0n;
			while (j < limit) {
				const d = parseInt(input[j], radix);
				if (Number.isNaN(d)) break;
				v = v * BigInt(radix) + BigInt(d);
				j++;
			}
			if (j === digitsStart) return done(false);
			si = j;
			converted = true;
			if (!suppress) {
				const bytes = size === 'hh' ? 1 : size === 'h' ? 2 : size === 'll' ? 8 : 4;
				sink.writeInt(sink.nextArg(), neg ? -v : v, bytes);
				assigned++;
			}
		} else if ('eEfgGaA'.includes(spec)) {
			const m = /^[+-]?(?:inf(?:inity)?|nan|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/i.exec(input.slice(si, limit));
			if (!m) return done(false);
			si += m[0].length;
			converted = true;
			if (!suppress) {
				const t = m[0].toLowerCase().replace(/^([+-]?)inf(inity)?$/, '$1Infinity');
				sink.writeFloat(
					sink.nextArg(),
					/nan/.test(t) ? NaN : Number(t),
					size === 'l' || size === 'L' || size === 'll'
				);
				assigned++;
			}
		} else if (spec === 's' || spec === 'c' || spec === '[') {
			let end = si;
			if (spec === 's') while (end < limit && !isWs(input[end])) end++;
			else if (spec === 'c') end = Math.min(input.length, si + (width > 0 ? width : 1));
			else {
				let invert = false;
				if (fmt[fi] === '^') {
					invert = true;
					fi++;
				}
				const set = new Set<number>();
				if (fmt[fi] === ']') {
					set.add(0x5d);
					fi++;
				}
				while (fi < fmt.length && fmt[fi] !== ']') {
					if (fmt[fi + 1] === '-' && fmt[fi + 2] !== undefined && fmt[fi + 2] !== ']') {
						for (let k = fmt.charCodeAt(fi); k <= fmt.charCodeAt(fi + 2); k++) set.add(k);
						fi += 3;
					} else set.add(fmt.charCodeAt(fi++));
				}
				fi++;
				while (end < limit && set.has(input.charCodeAt(end)) !== invert) end++;
			}
			if (end === si) return done(false);
			const text = input.slice(si, end);
			si = end;
			converted = true;
			if (!suppress) {
				const ptr = sink.nextArg();
				const bufSize = secure ? sink.nextArg() : 0x7fff_ffff;
				if (!sink.writeText(ptr, text, wide, spec !== 'c', bufSize)) return done(false);
				assigned++;
			}
		} else return done(false);
	}
	return done(false);
}

function guestSink(c: CoverageCall, firstArg: number): ScanSink {
	let idx = firstArg;
	const mem = c.mem;
	return {
		nextArg: () => c.arg(idx++),
		writeInt: (p, v, bytes) => {
			if (p === 0) return;
			if (bytes === 1) mem.writeU8(p, Number(BigInt.asUintN(8, v)));
			else if (bytes === 2) mem.writeU16(p, Number(BigInt.asUintN(16, v)));
			else if (bytes === 8) {
				const u = BigInt.asUintN(64, v);
				mem.writeU32(p, Number(u & 0xffff_ffffn));
				mem.writeU32(p + 4, Number(u >> 32n));
			} else mem.writeU32(p, Number(BigInt.asUintN(32, v)));
		},
		writeFloat: (p, v, dbl) => {
			if (p === 0) return;
			if (dbl) mem.writeF64(p, v);
			else mem.writeF32(p, v);
		},
		writeText: (p, text, wide, terminate, size) => {
			if (p === 0) return true;
			const need = text.length + (terminate ? 1 : 0);
			if (need > size) {
				// the secure forms empty the buffer and stop at a field that does not fit
				if (size > 0) {
					if (wide) mem.writeU16(p, 0);
					else mem.writeU8(p, 0);
				}
				return false;
			}
			for (let i = 0; i < text.length; i++) {
				if (wide) mem.writeU16(p + i * 2, text.charCodeAt(i));
				else mem.writeU8(p + i, text.charCodeAt(i) & 0xff);
			}
			if (terminate) {
				if (wide) mem.writeU16(p + text.length * 2, 0);
				else mem.writeU8(p + text.length, 0);
			}
			return true;
		},
	};
}

cdecl('swscanf_s', (c) => {
	if (c.arg(0) === 0 || c.arg(1) === 0) {
		setErrno(c, EINVAL);
		return c.ret(EOF);
	}
	const r = scanFormatted(
		c.str(c.arg(0), true, 0x100000),
		c.str(c.arg(1), true, 0x10000),
		true,
		true,
		guestSink(c, 2)
	);
	c.ret(r.count >>> 0);
});

cdecl('_snwscanf_s', (c) => {
	if (c.arg(0) === 0 || c.arg(2) === 0) {
		setErrno(c, EINVAL);
		return c.ret(EOF);
	}
	const input = c.str(c.arg(0), true, Math.min(c.arg(1), 0x100000));
	const r = scanFormatted(input, c.str(c.arg(2), true, 0x10000), true, true, guestSink(c, 3));
	c.ret(r.count >>> 0);
});

cdecl('fscanf', (c) => {
	const s = streamOf(c, c.arg(0));
	if (!s || c.arg(1) === 0) {
		setErrno(c, s ? EINVAL : EBADF);
		return c.ret(EOF);
	}
	const fmt = c.str(c.arg(1), false, 0x10000);
	if (s.kind === 'stdin') {
		// one console line at a time; what the format leaves goes back to the queue
		const con = internals(c).conhost;
		if (!con.hasReadyInput()) return waitForConsole(c);
		let line = '';
		for (;;) {
			const ch = consoleChar(c);
			if (ch === null || ch < 0) break;
			line += String.fromCharCode(ch);
			if (ch === 0x0a) break;
		}
		const r = scanFormatted(line, fmt, false, false, guestSink(c, 2));
		con.partialLineRemainder = line.slice(r.consumed).replace(/\n$/, '\r\n') + con.partialLineRemainder;
		return c.ret(r.count >>> 0);
	}
	let input = s.ungetByte >= 0 ? String.fromCharCode(s.ungetByte) : '';
	const avail = s.data.subarray(s.pos, s.size);
	for (let i = 0; i < avail.length; i += 4096) input += String.fromCharCode(...avail.subarray(i, i + 4096));
	const r = scanFormatted(input, fmt, false, false, guestSink(c, 2));
	let used = r.consumed;
	if (s.ungetByte >= 0 && used > 0) {
		s.ungetByte = -1;
		used--;
	}
	s.pos += used;
	if (r.count === -1) s.eof = true;
	syncFile(c, s);
	c.ret(r.count >>> 0);
});

// ---------------------------------------------------------------------------
// processes

const P_WAIT = 0;
const P_NOWAIT = 1;
const P_OVERLAY = 2;
const P_NOWAITO = 3;
const P_DETACH = 4;

// argv entries joined the way the CRT builds a child command line: an
// argument with a space or tab is quoted
function joinArgs(args: string[]): string {
	return args.map((a) => (a === '' || /[ \t]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)).join(' ');
}

function readArgv(c: CoverageCall, argv: number, wide: boolean): string[] {
	const out: string[] = [];
	if (argv === 0) return out;
	for (let i = 0; i < 1024; i++) {
		const p = c.mem.readU32(argv + i * 4);
		if (p === 0) break;
		out.push(c.str(p, wide, 0x8000));
	}
	return out;
}

// the l forms pass the arguments on the stack up to a NULL
function readArgList(c: CoverageCall, first: number, wide: boolean): string[] {
	const out: string[] = [];
	for (let i = first; i < first + 1024; i++) {
		const p = c.arg(i);
		if (p === 0) break;
		out.push(c.str(p, wide, 0x8000));
	}
	return out;
}

// the p forms look the program up in the current directory, then PATH, adding
// .exe when the name has no extension
async function searchPath(c: CoverageCall, name: string): Promise<string> {
	if (/[\\/:]/.test(name)) return name;
	const candidates = /\.[^.\\/]*$/.test(name) ? [name] : [name, `${name}.exe`, `${name}.com`, `${name}.bat`];
	const dirs = [c.host.currentDir, ...(c.host.env.get('PATH') ?? c.host.env.get('Path') ?? '').split(';')].filter(
		Boolean
	);
	for (const d of dirs) {
		for (const n of candidates) {
			const full = `${d.replace(/\\$/, '')}\\${n}`;
			if (await c.exists(c.fullPath(full))) return full;
		}
	}
	return name;
}

// starts the program through CreateProcess; returns the process handle or 0
async function createProcess(c: CoverageCall, app: string, cmdLine: string, wide: boolean): Promise<number> {
	const appPtr = app !== '' ? c.allocStr(app, wide) : 0;
	const cmdPtr = c.allocStr(cmdLine, wide);
	const si = c.scratch(wide ? 68 : 68);
	c.mem.writeU32(si, 68);
	const pi = c.scratch(16);
	try {
		const ok = await c.callHle('kernel32.dll', wide ? 'CreateProcessW' : 'CreateProcessA', [
			appPtr,
			cmdPtr,
			0,
			0,
			1,
			0,
			0,
			0,
			si,
			pi,
		]);
		return ok !== 0 ? c.mem.readU32(pi) : 0;
	} finally {
		if (appPtr !== 0) c.mem.heapFree(appPtr);
		c.mem.heapFree(cmdPtr);
		c.mem.heapFree(si);
		c.mem.heapFree(pi);
	}
}

async function exitCodeOf(c: CoverageCall, h: number): Promise<number> {
	await c.callHle('kernel32.dll', 'WaitForSingleObject', [h, 0xffff_ffff]);
	const out = c.scratch(4);
	const ok = await c.callHle('kernel32.dll', 'GetExitCodeProcess', [h, out]);
	const code = ok !== 0 ? c.mem.readU32(out) : 0;
	c.mem.heapFree(out);
	return code;
}

// shared by _spawn* (mode >= 0) and _exec* (mode -1)
async function spawn(
	c: CoverageCall,
	mode: number,
	path: string,
	args: string[],
	wide: boolean,
	search: boolean
): Promise<void> {
	if (path === '') {
		setErrno(c, EINVAL);
		return c.ret(0xffff_ffff);
	}
	if (mode > P_DETACH) {
		setErrno(c, EINVAL);
		return c.ret(0xffff_ffff);
	}
	const app = search ? await searchPath(c, path) : path;
	const h = await createProcess(c, app, joinArgs(args.length > 0 ? args : [path]), wide);
	if (h === 0) {
		setErrno(c, ENOENT);
		return c.ret(0xffff_ffff);
	}
	if (mode === -1 || mode === P_OVERLAY) {
		// the caller is replaced by the child: this process ends here
		await c.callHle('kernel32.dll', 'ExitProcess', [0]);
		c.returned = true;
		return;
	}
	if (mode === P_WAIT) return c.ret(await exitCodeOf(c, h));
	if (mode === P_NOWAIT || mode === P_NOWAITO) return c.ret(h);
	c.ret(0);
}

for (const wide of [false, true]) {
	const w = wide ? 'w' : '';
	// _spawnv(mode, path, argv), _spawnve(mode, path, argv, envp): the child
	// gets the shell's environment, so envp is not passed on
	cdecl([`_${w}spawnv`, `_${w}spawnve`], (c) =>
		spawn(c, c.argI(0), c.argStr(1, wide), readArgv(c, c.arg(2), wide), wide, false)
	);
	cdecl([`_${w}spawnvp`, `_${w}spawnvpe`], (c) =>
		spawn(c, c.argI(0), c.argStr(1, wide), readArgv(c, c.arg(2), wide), wide, true)
	);
	cdecl(`_${w}spawnl`, (c) => spawn(c, c.argI(0), c.argStr(1, wide), readArgList(c, 2, wide), wide, false));
	cdecl(`_${w}spawnlp`, (c) => spawn(c, c.argI(0), c.argStr(1, wide), readArgList(c, 2, wide), wide, true));
	cdecl([`_${w}execv`, `_${w}execve`], (c) =>
		spawn(c, -1, c.argStr(0, wide), readArgv(c, c.arg(1), wide), wide, false)
	);
	cdecl([`_${w}execvp`, `_${w}execvpe`], (c) =>
		spawn(c, -1, c.argStr(0, wide), readArgv(c, c.arg(1), wide), wide, true)
	);
	cdecl(`_${w}execl`, (c) => spawn(c, -1, c.argStr(0, wide), readArgList(c, 1, wide), wide, false));
	cdecl(`_${w}execlp`, (c) => spawn(c, -1, c.argStr(0, wide), readArgList(c, 1, wide), wide, true));
}

const comspec = (c: CoverageCall): string =>
	c.host.env.get('ComSpec') ?? c.host.env.get('COMSPEC') ?? 'C:\\WINDOWS\\system32\\cmd.exe';

cdecl(['system', '_wsystem'], async (c) => {
	const wide = c.fn === '_wsystem';
	// system(NULL) asks whether a command interpreter is present
	if (c.arg(0) === 0) return c.ret(1);
	const shell = comspec(c);
	const h = await createProcess(c, shell, `${joinArgs([shell])} /c ${c.argStr(0, wide)}`, wide);
	if (h === 0) {
		setErrno(c, ENOENT);
		return c.ret(0xffff_ffff);
	}
	c.ret(await exitCodeOf(c, h));
});

cdecl(['_popen', '_wpopen'], async (c) => {
	const wide = c.fn === '_wpopen';
	const cmd = c.argStr(0, wide);
	const mode = c.argStr(1, wide);
	const reading = mode.startsWith('r');
	if (c.arg(0) === 0 || (!reading && !mode.startsWith('w'))) {
		setErrno(c, EINVAL);
		return c.ret(0);
	}
	const shell = comspec(c);
	const h = await createProcess(c, shell, `${joinArgs([shell])} /c ${cmd}`, wide);
	if (h === 0) {
		setErrno(c, ENOENT);
		return c.ret(0);
	}
	const s = addStream(c, { readable: reading, writable: !reading, mode: mode.includes('b') ? O_BINARY : 0x4000 });
	stateOf(c).popen.set(s.filePtr, h);
	c.ret(s.filePtr);
});

cdecl('_pclose', async (c) => {
	const fp = c.arg(0);
	const h = stateOf(c).popen.get(fp);
	const s = streamOf(c, fp);
	if (h === undefined || !s) {
		setErrno(c, EINVAL);
		return c.ret(0xffff_ffff);
	}
	await closeStream(c, s);
	c.ret(await exitCodeOf(c, h));
});

// ---------------------------------------------------------------------------
// files and temporary names

const posixOf = (c: CoverageCall, winPath: string): Promise<string> => stdio(c).resolvePosixPath(winPath);

cdecl('_umask', (c) => {
	const st = stateOf(c);
	const old = st.umask;
	st.umask = c.arg(0) & 0o777;
	c.ret(old);
});

// _utime(path, struct _utimbuf32 *): the VFS keeps no timestamps of its own,
// so only the checks a caller sees remain: the file must exist
cdecl(['_utime', '_wutime'], async (c) => {
	const wide = c.fn === '_wutime';
	if (c.arg(0) === 0) {
		setErrno(c, EINVAL);
		return c.ret(0xffff_ffff);
	}
	const p = await posixOf(c, c.argStr(0, wide));
	if (!(await c.host.kernel.fs.exists(p))) {
		setErrno(c, ENOENT);
		return c.ret(0xffff_ffff);
	}
	c.ret(0);
});

cdecl('_wremove', (c) => c.tailCall('msvcrt.dll', '_wunlink'));

cdecl('_wrename', async (c) => {
	const from = await posixOf(c, c.argStr(0, true));
	const to = await posixOf(c, c.argStr(1, true));
	const fs = c.host.kernel.fs;
	if (!(await fs.exists(from))) {
		setErrno(c, ENOENT);
		return c.ret(0xffff_ffff);
	}
	// rename never replaces an existing file
	if (from.toLowerCase() !== to.toLowerCase() && (await fs.exists(to))) {
		setErrno(c, EACCES);
		return c.ret(0xffff_ffff);
	}
	try {
		await fs.rename(from, to);
	} catch {
		setErrno(c, EACCES);
		return c.ret(0xffff_ffff);
	}
	c.ret(0);
});

// _O_CREAT | _O_TRUNC | _O_RDWR
cdecl('_wcreat', async (c) => c.ret(await c.callHle('msvcrt.dll', '_wopen', [c.arg(0), 0x0302, c.arg(1)])));

// the template ends in six X: a letter and five digits of the process id;
// the letter steps from a to z until the name is free
cdecl('_mktemp', async (c) => {
	const p = c.arg(0);
	const t = p !== 0 ? c.mem.readCString(p, 0x8000) : '';
	if (!t.endsWith('XXXXXX')) {
		setErrno(c, EINVAL);
		return c.ret(0);
	}
	const base = t.slice(0, -6);
	const digits = String(c.host.pid % 100000).padStart(5, '0');
	for (let ch = 0x61; ch <= 0x7a; ch++) {
		const name = `${base}${String.fromCharCode(ch)}${digits}`;
		if (!(await c.exists(c.fullPath(name)))) {
			c.mem.writeCString(p, name, name.length + 1);
			return c.ret(p);
		}
	}
	setErrno(c, EEXIST);
	c.ret(0);
});

async function freeName(c: CoverageCall, make: (n: number) => string): Promise<string> {
	const st = stateOf(c);
	for (let i = 0; i < 4096; i++) {
		const name = make(++st.tmpCounter);
		if (!(await c.exists(c.fullPath(name)))) return name;
	}
	return '';
}

// names "\s<n>." in the root of the current drive; a NULL buffer means the
// CRT's static one
cdecl('tmpnam', async (c) => {
	const name = await freeName(c, (n) => `\\s${n.toString(32)}.`);
	if (name === '') return c.ret(0);
	const st = stateOf(c);
	let buf = c.arg(0);
	if (buf === 0) {
		if (st.tmpnamBuf === 0) st.tmpnamBuf = c.mem.heapAlloc(260, true);
		buf = st.tmpnamBuf;
	}
	c.mem.writeCString(buf, name, 260);
	c.ret(buf);
});

// directory: TMP when it exists, else the dir argument, else the root; the
// result is malloc'd for the caller to free
cdecl('_tempnam', async (c) => {
	const prefix = c.argStr(1, false);
	let dir = '';
	for (const cand of [c.host.env.get('TMP') ?? '', c.argStr(0, false), '\\']) {
		if (cand !== '' && (await c.exists(c.fullPath(cand)))) {
			dir = c.fullPath(cand);
			break;
		}
	}
	if (dir === '') dir = c.host.currentDir;
	const name = await freeName(c, (n) => `${dir.replace(/\\$/, '')}\\${prefix}${n.toString(32)}`);
	if (name === '') {
		setErrno(c, EEXIST);
		return c.ret(0);
	}
	c.ret(c.allocStr(name, false));
});

// ---------------------------------------------------------------------------
// conversions and drives

cdecl('_swab', (c) => {
	const src = c.arg(0);
	const dst = c.arg(1);
	const n = c.argI(2) & ~1;
	if (n > 0 && src !== 0 && dst !== 0) {
		const b = c.mem.readBytes(src, n);
		for (let i = 0; i < n; i += 2) {
			c.mem.writeU8(dst + i, b[i + 1]);
			c.mem.writeU8(dst + i + 1, b[i]);
		}
	}
	c.ret(0);
});

// digits of value rounded to ndigits places after the point, without the point
// or sign; decpt is where the point goes
export function fcvt(value: number, ndigits: number): { digits: string; decpt: number; sign: number } {
	const sign = value < 0 || Object.is(value, -0) ? 1 : 0;
	const abs = Math.abs(value);
	let fixed = abs.toFixed(Math.max(0, Math.min(100, ndigits)));
	if (ndigits < 0) {
		const r = Math.round(abs / 10 ** -ndigits) * 10 ** -ndigits;
		fixed = r.toFixed(0);
	}
	const [intPart, frac = ''] = fixed.split('.');
	let digits = intPart.replace(/^0+/, '');
	let decpt = digits.length;
	if (digits === '') {
		const lead = frac.length - frac.replace(/^0+/, '').length;
		const rest = frac.slice(lead);
		// zero itself reads as ndigits zeros with the point in front of them
		if (rest === '') return abs > 0 ? { digits: '', decpt: -ndigits, sign } : { digits: frac, decpt: 0, sign };
		digits = rest;
		decpt = -lead;
		return { digits, decpt, sign };
	}
	if (ndigits < 0) digits = digits.slice(0, Math.max(0, digits.length + ndigits));
	return { digits: digits + frac, decpt, sign };
}

cdecl('_fcvt', (c) => {
	const value = c.mem.readF64((c.cpu.esp + 4) >>> 0);
	const r = fcvt(value, c.argI(2));
	if (c.arg(3) !== 0) c.mem.writeU32(c.arg(3), r.decpt >>> 0);
	if (c.arg(4) !== 0) c.mem.writeU32(c.arg(4), r.sign);
	const st = stateOf(c);
	if (st.fcvtBuf === 0) st.fcvtBuf = c.mem.heapAlloc(352, true);
	c.mem.writeCString(st.fcvtBuf, r.digits, 352);
	c.ret(st.fcvtBuf);
});

cdecl('_getdrive', (c) => {
	const d = (c.host.currentDir || 'C:\\').toUpperCase().charCodeAt(0);
	c.ret(d >= 0x41 && d <= 0x5a ? d - 0x40 : 0);
});

cdecl('_getdrives', async (c) => c.ret(await c.callHle('kernel32.dll', 'GetLogicalDrives', [])));

// ---------------------------------------------------------------------------
// NLS wrappers (the code page and error flag arguments have no kernel32 match)

cdecl('__crtLCMapStringW', async (c) =>
	c.ret(await c.callHle('kernel32.dll', 'LCMapStringW', [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4), c.arg(5)]))
);
// (unknown, dwInfoType, src, cchSrc, lpCharType)
cdecl('__crtGetStringTypeW', async (c) =>
	c.ret(await c.callHle('kernel32.dll', 'GetStringTypeW', [c.arg(1), c.arg(2), c.arg(3), c.arg(4)]))
);
cdecl('__crtCompareStringW', async (c) =>
	c.ret(
		await c.callHle('kernel32.dll', 'CompareStringW', [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4), c.arg(5)])
	)
);

// ---------------------------------------------------------------------------
// __unDName: an MSVC name undecorator for the common shapes (functions, data,
// special members and operators, RTTI type names). A name it cannot parse comes
// back as given.

const UNDNAME_NO_MS_KEYWORDS = 0x2;
const UNDNAME_NO_ACCESS_SPECIFIERS = 0x80;
const UNDNAME_NAME_ONLY = 0x1000;

const SPECIAL_NAMES: Record<string, string> = {
	'2': 'operator new',
	'3': 'operator delete',
	'4': 'operator=',
	'5': 'operator>>',
	'6': 'operator<<',
	'7': 'operator!',
	'8': 'operator==',
	'9': 'operator!=',
	A: 'operator[]',
	C: 'operator->',
	D: 'operator*',
	E: 'operator++',
	F: 'operator--',
	G: 'operator-',
	H: 'operator+',
	I: 'operator&',
	J: 'operator->*',
	K: 'operator/',
	L: 'operator%',
	M: 'operator<',
	N: 'operator<=',
	O: 'operator>',
	P: 'operator>=',
	Q: 'operator,',
	R: 'operator()',
	S: 'operator~',
	T: 'operator^',
	U: 'operator|',
	V: 'operator&&',
	W: 'operator||',
	X: 'operator*=',
	Y: 'operator+=',
	Z: 'operator-=',
	_0: 'operator/=',
	_1: 'operator%=',
	_2: 'operator>>=',
	_3: 'operator<<=',
	_4: 'operator&=',
	_5: 'operator|=',
	_6: 'operator^=',
	_7: "`vftable'",
	_8: "`vbtable'",
	_E: "`vector deleting destructor'",
	_G: "`scalar deleting destructor'",
	_U: 'operator new[]',
	_V: 'operator delete[]',
};

const BASIC_TYPES: Record<string, string> = {
	C: 'signed char',
	D: 'char',
	E: 'unsigned char',
	F: 'short',
	G: 'unsigned short',
	H: 'int',
	I: 'unsigned int',
	J: 'long',
	K: 'unsigned long',
	M: 'float',
	N: 'double',
	O: 'long double',
	X: 'void',
	Z: '...',
};
const EXT_TYPES: Record<string, string> = { N: 'bool', J: '__int64', K: 'unsigned __int64', W: 'wchar_t' };
const CALL_CONV: Record<string, string> = {
	A: '__cdecl',
	C: '__pascal',
	E: '__thiscall',
	G: '__stdcall',
	I: '__fastcall',
};
const CV = ['', 'const ', 'volatile ', 'const volatile '];

class Undecorator {
	private i = 0;
	private names: string[] = [];
	private argTypes: string[] = [];
	constructor(
		private readonly s: string,
		private readonly flags: number
	) {}

	private fail(): never {
		throw new Error('undecorate');
	}
	private peek(): string {
		return this.s[this.i] ?? '';
	}
	private next(): string {
		if (this.i >= this.s.length) this.fail();
		return this.s[this.i++];
	}

	private fragment(): string {
		const ch = this.peek();
		if (ch >= '0' && ch <= '9') {
			this.i++;
			return this.names[ch.charCodeAt(0) - 48] ?? this.fail();
		}
		const end = this.s.indexOf('@', this.i);
		if (end < 0) this.fail();
		const name = this.s.slice(this.i, end);
		this.i = end + 1;
		if (this.names.length < 10) this.names.push(name);
		return name;
	}

	// scopes after the first fragment, innermost first, up to the closing '@'
	private scopes(): string[] {
		const out: string[] = [];
		while (this.peek() !== '@') out.unshift(this.fragment());
		this.i++;
		return out;
	}

	private cls(): string {
		const head = this.fragment();
		return [...this.scopes(), head].join('::');
	}

	private type(): string {
		const ch = this.next();
		if (ch >= '0' && ch <= '9') return this.argTypes[ch.charCodeAt(0) - 48] ?? this.fail();
		if (BASIC_TYPES[ch]) return BASIC_TYPES[ch];
		if (ch === '_') return EXT_TYPES[this.next()] ?? this.fail();
		if (ch === 'V' || ch === 'U' || ch === 'T')
			return `${ch === 'V' ? 'class' : ch === 'U' ? 'struct' : 'union'} ${this.cls()}`;
		if (ch === 'W') {
			this.next();
			return `enum ${this.cls()}`;
		}
		if (ch === 'P' || ch === 'Q' || ch === 'R' || ch === 'S' || ch === 'A' || ch === 'B') {
			const ref = ch === 'A' || ch === 'B';
			const selfCv =
				ch === 'Q' ? ' const' : ch === 'R' || ch === 'B' ? ' volatile' : ch === 'S' ? ' const volatile' : '';
			const q = this.next();
			if (q === '6') {
				const conv = CALL_CONV[this.next()] ?? this.fail();
				const ret = this.type();
				const args = this.args();
				return `${ret} (${this.kw(conv)}${ref ? '&' : '*'})(${args})`;
			}
			const cv = CV['ABCD'.indexOf(q)] ?? this.fail();
			// a pointer target carries its own qualifier (Q, R, S), so the cv letter is not printed twice
			const pointee = this.peek();
			const target = this.type();
			if ('PQRSAB'.includes(pointee)) return `${target} ${ref ? '&' : '*'}${selfCv}`.replace(/ +/g, ' ');
			return `${target} ${cv}${ref ? '&' : '*'}${selfCv}`.replace(/ +/g, ' ');
		}
		return this.fail();
	}

	private args(): string {
		if (this.peek() === 'X') {
			this.i++;
			return 'void';
		}
		const out: string[] = [];
		while (this.peek() !== '@' && this.peek() !== 'Z') {
			const start = this.i;
			const t = this.type();
			if (this.i - start > 1 && this.argTypes.length < 10) this.argTypes.push(t);
			out.push(t);
		}
		if (this.next() === 'Z') out.push('...');
		return out.join(',');
	}

	private kw(word: string): string {
		return (this.flags & UNDNAME_NO_MS_KEYWORDS) !== 0 ? '' : `${word} `;
	}

	run(): string {
		const s = this.s;
		// RTTI type descriptor names: "?AVname@@"
		if (s.startsWith('?A')) {
			this.i = 2;
			return this.type();
		}
		if (this.next() !== '?') this.fail();
		let first = '';
		let ctorKind = '';
		if (this.peek() === '?') {
			this.i++;
			let code = this.next();
			if (code === '_') code += this.next();
			if (code === '0' || code === '1') ctorKind = code;
			else first = SPECIAL_NAMES[code] ?? this.fail();
		} else first = this.fragment();
		const scope = this.scopes();
		const className = scope[scope.length - 1] ?? '';
		if (ctorKind === '0') first = className;
		else if (ctorKind === '1') first = `~${className}`;
		const name = [...scope, first].join('::');
		if ((this.flags & UNDNAME_NAME_ONLY) !== 0) return name;
		const code = this.next();
		const access = (a: string): string => ((this.flags & UNDNAME_NO_ACCESS_SPECIFIERS) !== 0 ? '' : `${a}: `);
		if (code >= '0' && code <= '4') {
			const t = this.type();
			const cv = CV['ABCD'.indexOf(this.next())] ?? '';
			const acc =
				code === '0'
					? access('private') + 'static '
					: code === '1'
						? access('protected') + 'static '
						: code === '2'
							? access('public') + 'static '
							: '';
			return `${acc}${t} ${cv}${name}`.replace(/ +/g, ' ');
		}
		if (code === '6' || code === '7') {
			const cv = CV['ABCD'.indexOf(this.next())] ?? '';
			return `${cv}${name}`;
		}
		const idx = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.indexOf(code);
		if (idx < 0) this.fail();
		let prefix = '';
		let member = false;
		if (code !== 'Y' && code !== 'Z') {
			const group = Math.floor(idx / 8);
			const kind = Math.floor((idx % 8) / 2);
			prefix = access(['private', 'protected', 'public'][group] ?? this.fail());
			if (kind === 1) prefix += 'static ';
			else if (kind === 2) prefix += 'virtual ';
			member = kind !== 1;
		}
		let thisCv = '';
		if (member) {
			const q = this.next();
			thisCv = ['', 'const', 'volatile', 'const volatile']['ABCD'.indexOf(q)] ?? this.fail();
		}
		const conv = CALL_CONV[this.next()] ?? this.fail();
		let ret = '';
		if (this.peek() === '@') this.i++;
		else ret = `${this.type()} `;
		const args = this.args();
		return `${prefix}${ret}${this.kw(conv)}${name}(${args})${thisCv}`.replace(/ +/g, ' ');
	}
}

export function undecorateName(mangled: string, flags = 0): string {
	try {
		return new Undecorator(mangled, flags).run();
	} catch {
		return mangled;
	}
}

// (outputString, name, maxStringLength, pAlloc, pFree, disableFlags): with no
// output buffer the result goes into a block from pAlloc
cdecl('__unDName', async (c) => {
	const out = c.arg(0);
	const name = c.arg(1);
	const max = c.argI(2);
	const pAlloc = c.arg(3);
	if (name === 0) return c.ret(0);
	const text = undecorateName(c.mem.readCString(name, 0x1000), c.arg(5));
	if (out !== 0) {
		if (max <= 0) return c.ret(0);
		c.mem.writeCString(out, text, max);
		return c.ret(out);
	}
	if (pAlloc === 0) return c.ret(0);
	const saved = [c.cpu.esp, c.cpu.ebp, c.cpu.ebx, c.cpu.esi, c.cpu.edi];
	let buf: number;
	try {
		buf = await c.callGuest(pAlloc, [text.length + 1], true);
	} finally {
		[c.cpu.esp, c.cpu.ebp, c.cpu.ebx, c.cpu.esi, c.cpu.edi] = saved;
	}
	if (buf === 0) return c.ret(0);
	c.mem.writeCString(buf, text, text.length + 1);
	c.ret(buf);
});
