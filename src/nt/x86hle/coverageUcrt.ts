// Universal CRT and vcruntime140 exports that msvcrt does not have: the
// __stdio_common_* entry points that take an options word and a locale, the
// SEH filters, the _l locale variants (the C locale is the only one here) and
// the stream helpers newer CRT headers inline. api-ms-win-crt-* and the _o_
// names of the private set reach these through lookupCoverage's UCRT alias.

import { type CoverageCall, defCdecl, defCdeclBoth, defForward } from './apiCoverageCore';

const UCRT = 'ucrtbase.dll';
const VCRT = ['vcruntime140.dll', 'vcruntime140_1.dll', 'vcruntime140_app.dll'];
const MSVCRT = 'msvcrt.dll';
const EINVAL = 22;

// locale-taking forms whose C-locale behaviour is the plain function; the extra
// trailing argument is cdecl, so the frame passes through unchanged
for (const [from, to] of [
	['_strtod_l', 'strtod'],
	['_wcstod_l', 'wcstod'],
	['_isctype_l', '_isctype'],
	['fgetwc', 'getwc'],
	['__std_terminate', 'terminate'],
] as const) {
	defForward(UCRT, from, MSVCRT, to);
}
for (const d of VCRT) {
	defForward(d, '__std_terminate', MSVCRT, 'terminate');
	defForward(d, '__RTDynamicCast', MSVCRT, '__RTDynamicCast');
	defForward(d, '_except_handler3', MSVCRT, '_except_handler3');
}

// FILE is 32 bytes on x86 (msvcrt's _iob layout)
const FILE_SIZE = 32;
const iob = async (c: CoverageCall, i: number): Promise<number> => (await c.callHle(MSVCRT, '__iob_func', [])) + i * FILE_SIZE;

defCdecl(UCRT, '__acrt_iob_func', async (c) => c.ret(await iob(c, c.arg(0))));

// (unsigned __int64 options, FILE*, format, locale, va_list)
defCdecl(UCRT, '__stdio_common_vfprintf', async (c) =>
	c.ret(await c.callHle(MSVCRT, 'vfprintf', [c.arg(2), c.arg(3), c.arg(5)]))
);
defCdecl(UCRT, ['__stdio_common_vfwprintf', '__stdio_common_vfwprintf_s', '__stdio_common_vfwprintf_p'], async (c) =>
	c.ret(await c.callHle(MSVCRT, 'vfwprintf', [c.arg(2), c.arg(3), c.arg(5)]))
);
defCdecl(UCRT, ['__stdio_common_vfprintf_s', '__stdio_common_vfprintf_p'], async (c) =>
	c.ret(await c.callHle(MSVCRT, 'vfprintf', [c.arg(2), c.arg(3), c.arg(5)]))
);
// (options, buffer, bufferCount, format, locale, va_list); the input is read up to its NUL
defCdecl(UCRT, '__stdio_common_vswscanf', async (c) =>
	c.ret(await c.callHle(MSVCRT, 'vswscanf', [c.arg(2), c.arg(4), c.arg(6)]))
);
defCdecl(UCRT, '__stdio_common_vsscanf', async (c) =>
	c.ret(await c.callHle(MSVCRT, 'vsscanf', [c.arg(2), c.arg(4), c.arg(6)]))
);

// no signal() handler maps a structured exception here, so the search goes on
defCdeclBoth([UCRT, ...VCRT], ['_seh_filter_exe', '_seh_filter_dll'], (c) => c.ret(0));

// the type_info name cache: an SLIST of malloc'd nodes, Next at offset 0
defCdecl([UCRT, ...VCRT], '__std_type_info_destroy_list', async (c) => {
	const head = c.arg(0);
	if (head) {
		let node = c.mem.readU32(head);
		for (let i = 0; node && i < 100000; i++) {
			const next = c.mem.readU32(node);
			await c.callHle(MSVCRT, 'free', [node]);
			node = next;
		}
		c.mem.writeU32(head, 0);
		c.mem.writeU32(head + 4, 0);
	}
	c.ret(0);
});

// long double is double with this compiler: two stack slots, low word first
defCdecl(UCRT, '_ldsign', (c) => c.ret(c.arg(1) & 0x8000_0000 ? 0x8000 : 0));
defCdecl(UCRT, '_ldclass', (c) => {
	const hi = c.arg(1);
	const exp = (hi >>> 20) & 0x7ff;
	const mant = (hi & 0xf_ffff) | c.arg(0);
	if (exp === 0x7ff) return c.ret(mant ? 2 : 1); // FP_NAN, FP_INFINITE
	if (exp === 0) return c.ret(mant ? 0xffff_fffe : 0); // FP_SUBNORMAL, FP_ZERO
	c.ret(0xffff_ffff); // FP_NORMAL
});

// round half away from zero; out-of-range and NaN give LONG_MIN, as the CRT does
export function lroundOf(x: number): number {
	if (!Number.isFinite(x)) return -0x8000_0000;
	const r = x < 0 ? -Math.round(-x) : Math.round(x);
	return r < -0x8000_0000 || r > 0x7fff_ffff ? -0x8000_0000 : r;
}
defCdecl(UCRT, 'lroundf', (c) => {
	const dv = new DataView(new ArrayBuffer(4));
	dv.setUint32(0, c.arg(0), true);
	c.ret(lroundOf(dv.getFloat32(0, true)) >>> 0);
});

// per-stream locks: a critical section for each FILE, so a thread that holds a
// stream across several calls keeps other threads out
const streamLocks = new WeakMap<object, Map<number, number>>();
async function streamLock(c: CoverageCall, file: number): Promise<number> {
	let m = streamLocks.get(c.mem);
	if (!m) streamLocks.set(c.mem, (m = new Map()));
	let cs = m.get(file);
	if (cs === undefined) {
		cs = c.mem.heapAlloc(24, true);
		await c.callHle('kernel32.dll', 'InitializeCriticalSection', [cs]);
		m.set(file, cs);
	}
	return cs;
}
defCdecl(UCRT, '_lock_file', async (c) => {
	if (c.arg(0)) await c.callHle('kernel32.dll', 'EnterCriticalSection', [await streamLock(c, c.arg(0))]);
	c.ret(0);
});
defCdecl(UCRT, '_unlock_file', async (c) => {
	if (c.arg(0)) await c.callHle('kernel32.dll', 'LeaveCriticalSection', [await streamLock(c, c.arg(0))]);
	c.ret(0);
});

// the string then a newline on stdout; WEOF on failure
defCdecl(UCRT, '_putws', async (c) => {
	const out = await iob(c, 1);
	const r = await c.callHle(MSVCRT, 'fputws', [c.arg(0), out]);
	if ((r | 0) < 0) return c.ret(0xffff);
	const n = await c.callHle(MSVCRT, 'fputwc', [10, out]);
	c.ret((n & 0xffff) === 0xffff ? 0xffff : 0);
});

defCdecl(UCRT, '_wfdopen', async (c) => {
	const mode = c.arg(1) ? c.str(c.arg(1), true, 16) : '';
	const p = c.allocStr(mode, false);
	const r = await c.callHle(MSVCRT, '_fdopen', [c.arg(0), p]);
	c.mem.heapFree(p);
	c.ret(r);
});

// (FILE*, __int64 offset, origin): offsets past 2 GB do not exist in the VFS streams here
defCdecl(UCRT, '_fseeki64', async (c) => {
	const lo = c.arg(1);
	const hi = c.arg(2);
	if (!((hi === 0 && lo < 0x8000_0000) || (hi === 0xffff_ffff && lo >= 0x8000_0000))) {
		const errno = await c.callHle(MSVCRT, '_errno', []);
		if (errno) c.mem.writeU32(errno, EINVAL);
		return c.ret(0xffff_ffff);
	}
	c.ret(await c.callHle(MSVCRT, 'fseek', [c.arg(0), lo, c.arg(3)]));
});

// (FILE*, char*** base, char*** ptr, int** count): addresses of _base, _ptr and _cnt
defCdeclBoth(UCRT, '_get_stream_buffer_pointers', (c) => {
	const f = c.arg(0);
	const w = c.x64 ? 8 : 4;
	const put = (i: number, v: number): void => {
		const p = c.arg(i);
		if (!p) return;
		c.mem.writeU32(p, v >>> 0);
		if (c.x64) c.mem.writeU32(p + 4, 0);
	};
	if (!f) return c.ret(EINVAL);
	put(1, f + 2 * w);
	put(2, f);
	put(3, f + w);
	c.ret(0);
});

// x64 language handler for __try/__except/__finally scopes. HandlerData is the
// SCOPE_TABLE {Count; {Begin, End, Handler, Jump}[Count]} of image RVAs and
// DISPATCHER_CONTEXT carries ControlPc, ImageBase, TargetIp and ScopeIndex.
const EXCEPTION_UNWINDING = 0x2;
const EXCEPTION_EXIT_UNWIND = 0x4;
const EXCEPTION_TARGET_UNWIND = 0x20;
const ExceptionContinueExecution = 0;
const ExceptionContinueSearch = 1;
const lo = (v: bigint): number => Number(v & 0xffff_ffffn) >>> 0;

defCdeclBoth([UCRT, ...VCRT, 'ntdll.dll'], ['__C_specific_handler', '__C_specific_handler_noexcept'], async (c) => {
	if (!c.x64) return c.ret(ExceptionContinueSearch);
	const m = c.mem;
	const [rec, ctx, dc] = [c.arg(0), c.arg(2), c.arg(3)];
	const frame = c.arg64(1);
	const imageBase = lo(m.readU64(dc + 8));
	const pc = lo(m.readU64(dc)) - imageBase;
	const table = lo(m.readU64(dc + 56));
	const count = m.readU32(table);
	const flags = m.readU32(rec + 4);
	const scope = (i: number): { begin: number; end: number; handler: number; jump: number } => {
		const e = table + 4 + i * 16;
		return { begin: m.readU32(e), end: m.readU32(e + 4), handler: m.readU32(e + 8), jump: m.readU32(e + 12) };
	};
	if (flags & (EXCEPTION_UNWINDING | EXCEPTION_EXIT_UNWIND)) {
		const target = lo(m.readU64(dc + 32)) - imageBase;
		for (let i = m.readU32(dc + 72); i < count; i++) {
			const s = scope(i);
			if (pc < s.begin || pc >= s.end) continue;
			// the unwind stops at the __except block it is unwinding to
			if (flags & EXCEPTION_TARGET_UNWIND && target >= s.begin && target < s.end && s.jump !== 0 && target === s.jump) break;
			if (s.jump !== 0) continue;
			m.writeU32(dc + 72, i + 1);
			await c.callGuest(imageBase + s.handler, [1, lo(frame)]);
		}
		return c.ret(ExceptionContinueSearch);
	}
	// dispatch: run the filters; EXCEPTION_EXECUTE_HANDLER unwinds to the __except block
	const ptrs = c.scratch(16);
	m.writeU64(ptrs, BigInt(rec));
	m.writeU64(ptrs + 8, BigInt(ctx));
	try {
		for (let i = m.readU32(dc + 72); i < count; i++) {
			const s = scope(i);
			if (pc < s.begin || pc >= s.end || s.jump === 0) continue;
			const verdict = s.handler === 1 ? 1 : (await c.callGuest(imageBase + s.handler, [ptrs, lo(frame)])) | 0;
			if (verdict < 0) return c.ret(ExceptionContinueExecution);
			if (verdict > 0) {
				const unwind = c.host.imports.register('ntdll.dll', 'RtlUnwindEx').thunkAddr;
				await c.callGuest(unwind, [lo(frame), imageBase + s.jump, rec, m.readU32(rec), ctx, lo(m.readU64(dc + 64))]);
				return c.ret(ExceptionContinueSearch);
			}
		}
	} finally {
		m.heapFree(ptrs);
	}
	c.ret(ExceptionContinueSearch);
});
