// Unified Windows CRT Library Suite dispatcher (UnifiedWindowsCrt).
// Supports all Windows CRT generations: msvcrt.dll, msvcr70..120.dll,
// ucrtbase.dll, api-ms-win-crt-*, vcruntime140*.dll, and msvcp60..140*.dll.

import type { X86Cpu } from '../x86hle/cpu';
import type { GuestMemory } from '../x86hle/memory';
import { haltWithSignalFault } from '../x86hle/guestException';
import { CRT_MATH_FUNCTIONS, dispatchCrtMath } from './crtMath';
import { CRT_STRING_FUNCTIONS, dispatchCrtString } from './crtString';
import { CRT_TIME_LOCALE_FUNCTIONS, CrtTimeLocaleState, dispatchCrtTimeLocale } from './crtTimeLocale';
import {
	EINVAL,
	ENOMEM,
	ERANGE,
	ERRNO_STRINGS,
	readArg,
	readArgI32,
	returnCdecl,
	returnStdcall,
	type CrtRuntimeContext,
} from './crtTypes';

export interface UnifiedWindowsCrtOptions {
	mem: GuestMemory;
	env?: Map<string, string>;
	onExit?: (code: number) => void;
	onStderr?: (text: string) => void;
	onHleThunk?: (addr: number) => Promise<void> | void;
}

interface AlignedAllocRecord {
	rawPtr: number;
	size: number;
	alignment: number;
}

/**
 * Returns true if `dllName` belongs to any Windows CRT generation
 * (msvcrt, msvcr70..120, ucrtbase, api-ms-win-crt-*, vcruntime140*, msvcp60..140*).
 */
export function isCrtDll(dllName: string): boolean {
	const slashIdx = Math.max(dllName.lastIndexOf('\\'), dllName.lastIndexOf('/'));
	const base = (slashIdx >= 0 ? dllName.slice(slashIdx + 1) : dllName).toLowerCase();
	return (
		base === 'msvcrt.dll' ||
		base === 'msvcrt20.dll' ||
		base === 'msvcrt40.dll' ||
		base === 'crtdll.dll' ||
		base.startsWith('msvcr') ||
		base.startsWith('ucrtbase') ||
		base.startsWith('api-ms-win-crt-') ||
		base.startsWith('vcruntime140') ||
		base.startsWith('msvcp')
	);
}

/**
 * Strips UCRT OS-mode `_o_` prefix when present.
 */
export function normalizeCrtFunctionName(fn: string): string {
	if (fn.startsWith('_o_')) {
		return fn.slice(3);
	}
	return fn;
}

// x64 setjmp/longjmp over the MSVC _JUMP_BUFFER (256 bytes): Frame, Rbx, Rsp, Rbp, Rsi, Rdi,
// R12-R15, Rip at 0..80, MxCsr at 88, FpCsr at 92, Xmm6-Xmm15 from 96. The 32-bit layout
// below writes 32-bit EBP/EBX through cpu.regs, which on the x64 CPU are BigInts and threw
// "Cannot mix BigInt" (cmd.exe of Windows 8.1 and 11 calls _setjmp during startup).
interface X64JumpCpu {
	isX64: true;
	engine: { getReg64(i: number): bigint; setReg64(i: number, v: bigint): void; rip: bigint; xmm: Uint8Array };
	readArg64(i: number): bigint;
	pop64(): bigint;
}

function x64JumpCpu(cpu: X86Cpu): X64JumpCpu | null {
	const c = cpu as unknown as Partial<X64JumpCpu>;
	return c.isX64 && c.engine && c.readArg64 && c.pop64 ? (c as X64JumpCpu) : null;
}

// callee-saved GPRs in _JUMP_BUFFER order after Frame: RBX, RSP (patched), RBP, RSI, RDI, R12-R15
const X64_JMPBUF_REGS = [3, 4, 5, 6, 7, 12, 13, 14, 15];

function x64Setjmp(cpu: X64JumpCpu, mem: GuestMemory): void {
	const buf = Number(cpu.readArg64(0) & 0xffff_ffffn) >>> 0;
	const frame = cpu.readArg64(1);
	const retRip = cpu.pop64();
	if (buf !== 0) {
		mem.writeU64(buf, frame);
		X64_JMPBUF_REGS.forEach((r, i) => mem.writeU64(buf + 8 + i * 8, cpu.engine.getReg64(r)));
		mem.writeU64(buf + 80, retRip);
		mem.writeU32(buf + 88, 0x1f80); // MxCsr default
		mem.writeU16(buf + 92, 0x027f); // FpCsr default
		mem.writeBytes(buf + 96, cpu.engine.xmm.subarray(6 * 16, 16 * 16));
	}
	cpu.engine.setReg64(0, 0n);
	cpu.engine.rip = retRip;
}

// no unwind of intermediate frames: termination handlers between the two calls do not run,
// which matches longjmp across frames without __finally blocks (the CRT start-up case)
function x64Longjmp(cpu: X64JumpCpu, mem: GuestMemory): void {
	const buf = Number(cpu.readArg64(0) & 0xffff_ffffn) >>> 0;
	const val = Number(cpu.readArg64(1) & 0xffff_ffffn) | 0;
	if (buf === 0) {
		cpu.engine.rip = cpu.pop64();
		return;
	}
	X64_JMPBUF_REGS.forEach((r, i) => cpu.engine.setReg64(r, mem.readU64(buf + 8 + i * 8)));
	cpu.engine.xmm.set(mem.readBytes(buf + 96, 160), 6 * 16);
	cpu.engine.setReg64(0, BigInt((val === 0 ? 1 : val) >>> 0));
	cpu.engine.rip = mem.readU64(buf + 80);
}

export const CRT_RUNTIME_FUNCTIONS: readonly string[] = [
	// Heap & C++ new/delete
	'malloc', 'calloc', 'realloc', 'free', '_msize', '_recalloc', '_expand',
	'_aligned_malloc', '_aligned_offset_malloc', '_aligned_realloc', '_aligned_recalloc',
	'_aligned_free', '_aligned_msize',
	'??2@YAPAXI@Z', '??2@YAPAXIABUnothrow_t@std@@@Z',
	'??_U@YAPAXI@Z', '??_U@YAPAXIABUnothrow_t@std@@@Z',
	'??3@YAXPAX@Z', '??3@YAXPAXI@Z',
	'??_V@YAXPAX@Z', '??_V@YAXPAXI@Z',
	'_set_new_mode', '_query_new_mode', '_set_new_handler', '_callnewh',
	'_heapmin', '_heapchk', '_CrtSetDbgFlag', '_CrtCheckMemory',
	// Process startup & onexit tables
	'_initterm', '_initterm_e',
	'atexit', '_onexit', '__dllonexit', '_crt_atexit', '_crt_at_quick_exit',
	'_initialize_onexit_table', '_register_onexit_function', '_execute_onexit_table',
	'_register_thread_local_exe_atexit_callback',
	'__set_app_type', '_set_app_type',
	'_configure_narrow_argv', '_configure_wide_argv',
	'_initialize_narrow_environment', '_initialize_wide_environment',
	// Environment
	'getenv', '_wgetenv', 'getenv_s', '_wgetenv_s', '_dupenv_s', '_wdupenv_s',
	'_putenv', '_wputenv', '_putenv_s', '_wputenv_s',
	// Errno & diagnostics
	'_errno', 'errno', '_set_errno', '_get_errno',
	'__doserrno', '_doserrno', '_set_doserrno', '_get_doserrno',
	'strerror', 'strerror_s', '_strerror', '_wcserror', '_wcserror_s',
	'perror', '_wperror',
	'_invalid_parameter_noinfo', '_invalid_parameter_noinfo_noreturn',
	'_set_invalid_parameter_handler', '_get_invalid_parameter_handler',
	// Termination, signals & setjmp/longjmp
	'abort', 'exit', '_exit', '_Exit', '_cexit', '_c_exit', 'quick_exit',
	'_amsg_exit', '_purecall', 'terminate', '?terminate@@YAXXZ', '_set_abort_behavior',
	'signal', 'raise',
	'setjmp', '_setjmp', '_setjmp3', '_setjmpex', '__intrinsic_setjmp', '__intrinsic_setjmpex', 'longjmp', '_seh_longjmp_unwind',
];

export const ALL_CRT_FUNCTIONS: readonly string[] = [
	...CRT_STRING_FUNCTIONS,
	...CRT_MATH_FUNCTIONS,
	...CRT_TIME_LOCALE_FUNCTIONS,
	...CRT_RUNTIME_FUNCTIONS,
];

export function shouldBlockGuestQsgRenderLoopDowngrade(
	name: string,
	nextValue: string,
	currentValue: string | undefined,
): boolean {
	return (
		name.toUpperCase() === 'QSG_RENDER_LOOP' &&
		nextValue.trim().toLowerCase() === 'basic' &&
		currentValue?.trim().toLowerCase() === 'threaded'
	);
}

export class UnifiedWindowsCrt {
	readonly mem: GuestMemory;
	readonly env: Map<string, string>;
	private readonly onExitCb?: (code: number) => void;
	private readonly onStderrCb?: (text: string) => void;
	private onHleThunk?: (addr: number) => Promise<void> | void;

	private readonly timeLocaleState = new CrtTimeLocaleState();
	private readonly alignedAllocs = new Map<number, AlignedAllocRecord>();
	private readonly envNarrowCache = new Map<string, number>();
	private readonly envWideCache = new Map<string, number>();
	private readonly strerrorCache = new Map<number, number>();
	private readonly wcserrorCache = new Map<number, number>();
	private readonly signalHandlers = new Map<number, number>();
	private readonly atexitHandlers: number[] = [];

	private errnoAddr = 0;
	private dosErrnoAddr = 0;
	private strerrorScratchAddr = 0;
	private randSeed = 1;
	private strtokState = 0;
	private wcstokState = 0;
	private newMode = 0;
	private newHandler = 0;
	private invalidParamHandler = 0;
	private abortBehavior = 3; // _WRITE_ABORT_MSG | _CALL_REPORTFAULT
	private crtDbgFlag = 0;
	private readonly startTimeMs = Date.now();
	private exitCode = 0;
	private exited = false;

	private readonly ctx: CrtRuntimeContext;

	constructor(options: UnifiedWindowsCrtOptions) {
		this.mem = options.mem;
		this.env = options.env ?? new Map<string, string>();
		this.onExitCb = options.onExit;
		this.onStderrCb = options.onStderr;
		this.onHleThunk = options.onHleThunk;

		this.ctx = {
			mem: this.mem,
			env: this.env,
			getErrno: () => this.getErrno(),
			setErrno: (e) => this.setErrno(e),
			getErrnoAddr: () => this.getErrnoAddr(),
			getDosErrno: () => this.getDosErrno(),
			setDosErrno: (e) => this.setDosErrno(e),
			getDosErrnoAddr: () => this.getDosErrnoAddr(),
			getRandSeed: () => this.randSeed,
			setRandSeed: (s) => { this.randSeed = s >>> 0; },
			getStrtokState: () => this.strtokState,
			setStrtokState: (p) => { this.strtokState = p >>> 0; },
			getWcstokState: () => this.wcstokState,
			setWcstokState: (p) => { this.wcstokState = p >>> 0; },
			getStartTimeMs: () => this.startTimeMs,
			getHleThunkCallback: () => this.onHleThunk,
			onProcessExit: (code) => {
				this.exitCode = code | 0;
				this.exited = true;
				this.onExitCb?.(this.exitCode);
			},
		};
	}

	setHleThunkCallback(cb: ((addr: number) => Promise<void> | void) | undefined): void {
		this.onHleThunk = cb;
	}

	getExitCode(): number {
		return this.exitCode;
	}

	hasExited(): boolean {
		return this.exited;
	}

	getErrnoAddr(): number {
		if (this.errnoAddr === 0) {
			this.errnoAddr = this.mem.heapAlloc(4, true);
			this.mem.writeU32(this.errnoAddr, 0);
		}
		return this.errnoAddr;
	}

	getErrno(): number {
		return this.mem.readU32(this.getErrnoAddr()) | 0;
	}

	setErrno(err: number): void {
		this.mem.writeU32(this.getErrnoAddr(), err >>> 0);
	}

	getDosErrnoAddr(): number {
		if (this.dosErrnoAddr === 0) {
			this.dosErrnoAddr = this.mem.heapAlloc(4, true);
			this.mem.writeU32(this.dosErrnoAddr, 0);
		}
		return this.dosErrnoAddr;
	}

	getDosErrno(): number {
		return this.mem.readU32(this.getDosErrnoAddr()) | 0;
	}

	setDosErrno(err: number): void {
		this.mem.writeU32(this.getDosErrnoAddr(), err >>> 0);
	}

	static getSupportedFunctions(): readonly string[] {
		return ALL_CRT_FUNCTIONS;
	}

	private lookupEnv(name: string): string | undefined {
		const direct = this.env.get(name);
		if (direct !== undefined) return direct;
		const upper = name.toUpperCase();
		for (const [k, v] of this.env) {
			if (k.toUpperCase() === upper) return v;
		}
		return undefined;
	}

	private setEnvPair(name: string, value: string): void {
		const upper = name.toUpperCase();
		for (const k of Array.from(this.env.keys())) {
			if (k.toUpperCase() === upper) {
				this.env.delete(k);
			}
		}
		if (value !== '') {
			this.env.set(name, value);
		}
		this.envNarrowCache.delete(upper);
		this.envWideCache.delete(upper);
	}

	private getStrerrorAddr(errnum: number): number {
		const cached = this.strerrorCache.get(errnum);
		if (cached !== undefined) return cached;
		const msg = ERRNO_STRINGS[errnum] ?? 'Unknown error';
		const addr = this.mem.allocStaticStringA(msg);
		this.strerrorCache.set(errnum, addr);
		return addr;
	}

	private getWcserrorAddr(errnum: number): number {
		const cached = this.wcserrorCache.get(errnum);
		if (cached !== undefined) return cached;
		const msg = ERRNO_STRINGS[errnum] ?? 'Unknown error';
		const addr = this.mem.allocStaticStringW(msg);
		this.wcserrorCache.set(errnum, addr);
		return addr;
	}

	private alignedAlloc(size: number, alignment: number, offset = 0): number {
		const align = Math.max(1, alignment >>> 0);
		if ((align & (align - 1)) !== 0) {
			this.setErrno(EINVAL);
			return 0;
		}
		const effAlign = Math.max(4, align);
		const reqSize = Math.max(1, size >>> 0);
		const rawPtr = this.mem.heapAlloc(reqSize + effAlign + offset + 4, false);
		if (rawPtr === 0) {
			this.setErrno(ENOMEM);
			return 0;
		}
		const mask = effAlign - 1;
		// Reserve a 4-byte back-pointer slot right before the returned address to match
		// MSVC's _aligned_malloc layout (callers read `((void**)ptr)[-1]` to pass to _msize).
		const aligned = ((((rawPtr + 4 + offset + mask) & ~mask) >>> 0) - offset) >>> 0;
		this.mem.writeU32((aligned - 4) >>> 0, rawPtr);
		this.alignedAllocs.set(aligned, { rawPtr, size: reqSize, alignment: effAlign });
		return aligned;
	}

	private alignedFree(ptr: number): void {
		if (ptr === 0) return;
		const rec = this.alignedAllocs.get(ptr);
		if (rec) {
			this.alignedAllocs.delete(ptr);
			this.mem.heapFree(rec.rawPtr);
		} else {
			this.mem.heapFree(ptr);
		}
	}

	private async runAtexitHandlers(cpu: X86Cpu): Promise<void> {
		while (this.atexitHandlers.length > 0) {
			const fnPtr = this.atexitHandlers.pop()!;
			if (fnPtr !== 0) {
				await cpu.callGuestCdeclAsync(fnPtr, [], this.onHleThunk);
			}
		}
	}

	/**
	 * Dispatches a CRT export for any Windows CRT DLL.
	 * Automatically strips the UCRT `_o_` OS-mode prefix.
	 * Returns true if the function was handled, false otherwise.
	 */
	async dispatch(cpu: X86Cpu, _dll: string, rawFn: string): Promise<boolean> {
		const fn = normalizeCrtFunctionName(rawFn);

		// 1. String / memory / multibyte / conversion / ctype
		if (dispatchCrtString(this.ctx, cpu, fn)) return true;

		// 2. Math / x87 / 64-bit compiler helpers / RNG / qsort / bsearch
		if (dispatchCrtMath(this.ctx, cpu, fn)) return true;

		// 3. Time & locale
		if (dispatchCrtTimeLocale(this.ctx, this.timeLocaleState, cpu, fn)) return true;

		// 4. Heap, process, environment, errno, signals, setjmp/longjmp
		return this.dispatchRuntime(cpu, fn);
	}

	private async dispatchRuntime(cpu: X86Cpu, fn: string): Promise<boolean> {
		const mem = this.mem;

		switch (fn) {
			// -----------------------------------------------------------------
			// Heap & C++ new/delete
			// -----------------------------------------------------------------
			case 'malloc':
			case '??2@YAPAXI@Z':
			case '??2@YAPAXIABUnothrow_t@std@@@Z':
			case '??_U@YAPAXI@Z':
			case '??_U@YAPAXIABUnothrow_t@std@@@Z': {
				const size = readArg(cpu, mem, 0);
				const ptr = mem.heapAlloc(Math.max(1, size), false);
				if (ptr === 0) this.setErrno(ENOMEM);
				returnCdecl(cpu, mem, ptr);
				return true;
			}

			case 'calloc': {
				const count = readArg(cpu, mem, 0);
				const elemSize = readArg(cpu, mem, 1);
				const total = count * elemSize;
				if (total > 0xffff_ffff) {
					this.setErrno(ENOMEM);
					returnCdecl(cpu, mem, 0);
					return true;
				}
				const ptr = mem.heapAlloc(Math.max(1, total >>> 0), true);
				if (ptr === 0) this.setErrno(ENOMEM);
				returnCdecl(cpu, mem, ptr);
				return true;
			}

			case 'realloc': {
				const ptr = readArg(cpu, mem, 0);
				const newSize = readArg(cpu, mem, 1);
				if (ptr === 0) {
					const next = mem.heapAlloc(Math.max(1, newSize), false);
					if (next === 0) this.setErrno(ENOMEM);
					returnCdecl(cpu, mem, next);
					return true;
				}
				if (newSize === 0) {
					mem.heapFree(ptr);
					returnCdecl(cpu, mem, 0);
					return true;
				}
				const oldSize = mem.heapSize(ptr);
				const next = mem.heapAlloc(newSize, false);
				if (next === 0) {
					this.setErrno(ENOMEM);
					returnCdecl(cpu, mem, 0);
					return true;
				}
				if (oldSize > 0) {
					mem.writeBytes(next, mem.readBytes(ptr, Math.min(oldSize, newSize)));
				}
				mem.heapFree(ptr);
				returnCdecl(cpu, mem, next);
				return true;
			}

			case '_recalloc': {
				const ptr = readArg(cpu, mem, 0);
				const count = readArg(cpu, mem, 1);
				const elemSize = readArg(cpu, mem, 2);
				const total = count * elemSize;
				if (total > 0xffff_ffff) {
					this.setErrno(ENOMEM);
					returnCdecl(cpu, mem, 0);
					return true;
				}
				const newSize = total >>> 0;
				if (ptr === 0) {
					const next = mem.heapAlloc(Math.max(1, newSize), true);
					returnCdecl(cpu, mem, next);
					return true;
				}
				if (newSize === 0) {
					mem.heapFree(ptr);
					returnCdecl(cpu, mem, 0);
					return true;
				}
				const oldSize = mem.heapSize(ptr);
				const next = mem.heapAlloc(newSize, true);
				if (next !== 0 && oldSize > 0) {
					mem.writeBytes(next, mem.readBytes(ptr, Math.min(oldSize, newSize)));
					mem.heapFree(ptr);
				}
				returnCdecl(cpu, mem, next);
				return true;
			}

			case 'free':
			case '??3@YAXPAX@Z':
			case '??3@YAXPAXI@Z':
			case '??_V@YAXPAX@Z':
			case '??_V@YAXPAXI@Z': {
				const ptr = readArg(cpu, mem, 0);
				if (ptr !== 0) mem.heapFree(ptr);
				returnCdecl(cpu, mem, 0);
				return true;
			}

			case '_msize': {
				const ptr = readArg(cpu, mem, 0);
				if (ptr === 0) {
					this.setErrno(EINVAL);
					returnCdecl(cpu, mem, 0xffff_ffff);
					return true;
				}
				returnCdecl(cpu, mem, mem.heapSize(ptr));
				return true;
			}

			case '_expand': {
				const ptr = readArg(cpu, mem, 0);
				const size = readArg(cpu, mem, 1);
				const cur = ptr === 0 ? 0 : mem.heapSize(ptr);
				returnCdecl(cpu, mem, cur > 0 && size <= cur ? ptr : 0);
				return true;
			}

			case '_aligned_malloc': {
				const size = readArg(cpu, mem, 0);
				const alignment = readArg(cpu, mem, 1);
				returnCdecl(cpu, mem, this.alignedAlloc(size, alignment, 0));
				return true;
			}

			case '_aligned_offset_malloc': {
				const size = readArg(cpu, mem, 0);
				const alignment = readArg(cpu, mem, 1);
				const offset = readArg(cpu, mem, 2);
				returnCdecl(cpu, mem, this.alignedAlloc(size, alignment, offset));
				return true;
			}

			case '_aligned_realloc':
			case '_aligned_recalloc': {
				const ptr = readArg(cpu, mem, 0);
				const isRecalloc = fn === '_aligned_recalloc';
				const newSize = isRecalloc
					? (readArg(cpu, mem, 1) * readArg(cpu, mem, 2)) >>> 0
					: readArg(cpu, mem, 1);
				const alignment = readArg(cpu, mem, isRecalloc ? 3 : 2);
				if (ptr === 0) {
					const next = this.alignedAlloc(newSize, alignment, 0);
					if (next !== 0 && isRecalloc) mem.writeBytes(next, new Uint8Array(newSize));
					returnCdecl(cpu, mem, next);
					return true;
				}
				if (newSize === 0) {
					this.alignedFree(ptr);
					returnCdecl(cpu, mem, 0);
					return true;
				}
				const oldRec = this.alignedAllocs.get(ptr);
				const oldSize = oldRec ? oldRec.size : mem.heapSize(ptr);
				const next = this.alignedAlloc(newSize, alignment, 0);
				if (next !== 0) {
					if (isRecalloc) mem.writeBytes(next, new Uint8Array(newSize));
					if (oldSize > 0) {
						mem.writeBytes(next, mem.readBytes(ptr, Math.min(oldSize, newSize)));
					}
					this.alignedFree(ptr);
				}
				returnCdecl(cpu, mem, next);
				return true;
			}

			case '_aligned_free': {
				this.alignedFree(readArg(cpu, mem, 0));
				returnCdecl(cpu, mem, 0);
				return true;
			}

			case '_aligned_msize': {
				const ptr = readArg(cpu, mem, 0);
				const rec = this.alignedAllocs.get(ptr);
				returnCdecl(cpu, mem, rec ? rec.size : ptr === 0 ? 0xffff_ffff : mem.heapSize(ptr));
				return true;
			}

			case '_set_new_mode': {
				const prev = this.newMode;
				this.newMode = readArgI32(cpu, mem, 0);
				returnCdecl(cpu, mem, prev);
				return true;
			}
			case '_query_new_mode': {
				returnCdecl(cpu, mem, this.newMode);
				return true;
			}
			case '_set_new_handler': {
				const prev = this.newHandler;
				this.newHandler = readArg(cpu, mem, 0);
				returnCdecl(cpu, mem, prev);
				return true;
			}
			case '_callnewh': {
				returnCdecl(cpu, mem, 0);
				return true;
			}
			case '_heapmin': {
				returnCdecl(cpu, mem, 0);
				return true;
			}
			case '_heapchk': {
				returnCdecl(cpu, mem, -2); // _HEAPOK
				return true;
			}
			case '_CrtSetDbgFlag': {
				const flag = readArgI32(cpu, mem, 0);
				const prev = this.crtDbgFlag;
				if (flag !== -1) this.crtDbgFlag = flag;
				returnCdecl(cpu, mem, prev);
				return true;
			}
			case '_CrtCheckMemory': {
				returnCdecl(cpu, mem, 1);
				return true;
			}

			// -----------------------------------------------------------------
			// Process startup & onexit tables
			// -----------------------------------------------------------------
			case '_initterm':
			case '_initterm_e': {
				const pfbegin = readArg(cpu, mem, 0);
				const pfend = readArg(cpu, mem, 1);
				const x64 = cpu as unknown as {
					isX64?: boolean;
					pop64?: () => bigint;
					rax?: bigint;
					rip?: bigint;
					callGuestX64Async?: (
						addr: number,
						args: readonly number[],
						onHle?: (thunkAddr: number) => Promise<void> | void,
					) => Promise<number>;
				};
				if (x64.isX64 && x64.pop64 && x64.callGuestX64Async) {
					const retAddr64 = x64.pop64();
					let status = 0;
					if (pfbegin !== 0 && pfend > pfbegin) {
						for (let p = pfbegin; p < pfend; p = (p + 8) >>> 0) {
							const fnPtr = Number(mem.readU64(p) & 0xffff_ffffn) >>> 0;
							if (fnPtr !== 0 && mem.isMapped(fnPtr, 1)) {
								const r = await x64.callGuestX64Async(fnPtr, [], this.onHleThunk);
								if (fn === '_initterm_e' && r !== 0) {
									status = r;
									break;
								}
							}
						}
					}
					x64.rax = BigInt(status >>> 0);
					x64.rip = retAddr64;
					return true;
				}
				const retAddr = mem.readU32(cpu.esp);
				cpu.esp = (cpu.esp + 4) >>> 0;

				let status = 0;
				if (pfbegin !== 0 && pfend > pfbegin) {
					for (let p = pfbegin; p < pfend; p = (p + 4) >>> 0) {
						const fnPtr = mem.readU32(p);
						if (fnPtr !== 0) {
							const r = await cpu.callGuestCdeclAsync(fnPtr, [], this.onHleThunk);
							if (fn === '_initterm_e' && r !== 0) {
								status = r;
								break;
							}
						}
					}
				}
				cpu.eax = status >>> 0;
				cpu.eip = retAddr >>> 0;
				return true;
			}

			case 'atexit':
			case '_crt_atexit':
			case '_crt_at_quick_exit': {
				const fnPtr = readArg(cpu, mem, 0);
				if (fnPtr !== 0) this.atexitHandlers.push(fnPtr);
				returnCdecl(cpu, mem, 0);
				return true;
			}

			case '_onexit':
			case '__dllonexit': {
				const fnPtr = readArg(cpu, mem, 0);
				if (fnPtr !== 0) this.atexitHandlers.push(fnPtr);
				returnCdecl(cpu, mem, fnPtr);
				return true;
			}

			case '_initialize_onexit_table': {
				const pTable = readArg(cpu, mem, 0);
				if (pTable === 0) {
					returnCdecl(cpu, mem, 0xffff_ffff);
					return true;
				}
				const cap = 32;
				const arr = mem.heapAlloc(cap * 4, true);
				if (arr === 0) {
					returnCdecl(cpu, mem, 0xffff_ffff);
					return true;
				}
				mem.writeU32(pTable + 0, arr); // _first
				mem.writeU32(pTable + 4, arr); // _last
				mem.writeU32(pTable + 8, (arr + cap * 4) >>> 0); // _end
				returnCdecl(cpu, mem, 0);
				return true;
			}

			case '_register_onexit_function': {
				const pTable = readArg(cpu, mem, 0);
				const fnPtr = readArg(cpu, mem, 1);
				if (pTable === 0) {
					returnCdecl(cpu, mem, 0xffff_ffff);
					return true;
				}
				if (fnPtr === 0) {
					returnCdecl(cpu, mem, 0);
					return true;
				}
				let first = mem.readU32(pTable + 0);
				let last = mem.readU32(pTable + 4);
				let end = mem.readU32(pTable + 8);
				if (first === 0) {
					const cap = 32;
					first = mem.heapAlloc(cap * 4, true);
					last = first;
					end = (first + cap * 4) >>> 0;
				}
				if (last >= end) {
					const curBytes = (end - first) >>> 0;
					const newBytes = Math.max(128, curBytes * 2);
					const grown = mem.heapAlloc(newBytes, true);
					if (grown === 0) {
						returnCdecl(cpu, mem, 0xffff_ffff);
						return true;
					}
					const usedBytes = (last - first) >>> 0;
					if (usedBytes > 0) mem.writeBytes(grown, mem.readBytes(first, usedBytes));
					mem.heapFree(first);
					first = grown;
					last = (grown + usedBytes) >>> 0;
					end = (grown + newBytes) >>> 0;
				}
				mem.writeU32(last, fnPtr);
				last = (last + 4) >>> 0;
				mem.writeU32(pTable + 0, first);
				mem.writeU32(pTable + 4, last);
				mem.writeU32(pTable + 8, end);
				returnCdecl(cpu, mem, 0);
				return true;
			}

			case '_execute_onexit_table': {
				const pTable = readArg(cpu, mem, 0);
				const retAddr = mem.readU32(cpu.esp);
				cpu.esp = (cpu.esp + 4) >>> 0;
				if (pTable !== 0) {
					const first = mem.readU32(pTable + 0);
					const last = mem.readU32(pTable + 4);
					mem.writeU32(pTable + 0, 0);
					mem.writeU32(pTable + 4, 0);
					mem.writeU32(pTable + 8, 0);
					if (first !== 0 && last > first) {
						const fns: number[] = [];
						for (let p = first; p < last; p = (p + 4) >>> 0) {
							fns.push(mem.readU32(p));
						}
						mem.heapFree(first);
						for (let i = fns.length - 1; i >= 0; i--) {
							if (fns[i] !== 0) {
								await cpu.callGuestCdeclAsync(fns[i], [], this.onHleThunk);
							}
						}
					} else if (first !== 0) {
						mem.heapFree(first);
					}
				}
				cpu.eax = 0;
				cpu.eip = retAddr >>> 0;
				return true;
			}

			case '_register_thread_local_exe_atexit_callback':
			case '__set_app_type':
			case '_set_app_type':
			case '_configure_narrow_argv':
			case '_configure_wide_argv':
			case '_initialize_narrow_environment':
			case '_initialize_wide_environment': {
				returnCdecl(cpu, mem, 0);
				return true;
			}

			// -----------------------------------------------------------------
			// Environment
			// -----------------------------------------------------------------
			case 'getenv': {
				const namePtr = readArg(cpu, mem, 0);
				if (namePtr === 0) {
					returnCdecl(cpu, mem, 0);
					return true;
				}
				const name = mem.readCString(namePtr);
				const val = this.lookupEnv(name);
				if (val === undefined) {
					returnCdecl(cpu, mem, 0);
					return true;
				}
				const key = name.toUpperCase();
				let addr = this.envNarrowCache.get(key);
				if (addr === undefined) {
					addr = mem.allocStaticStringA(val);
					this.envNarrowCache.set(key, addr);
				}
				returnCdecl(cpu, mem, addr);
				return true;
			}

			case '_wgetenv': {
				const namePtr = readArg(cpu, mem, 0);
				if (namePtr === 0) {
					returnCdecl(cpu, mem, 0);
					return true;
				}
				const name = mem.readWString(namePtr);
				const val = this.lookupEnv(name);
				if (val === undefined) {
					returnCdecl(cpu, mem, 0);
					return true;
				}
				const key = name.toUpperCase();
				let addr = this.envWideCache.get(key);
				if (addr === undefined) {
					addr = mem.allocStaticStringW(val);
					this.envWideCache.set(key, addr);
				}
				returnCdecl(cpu, mem, addr);
				return true;
			}

			case 'getenv_s':
			case '_wgetenv_s': {
				const pReqSize = readArg(cpu, mem, 0);
				const dst = readArg(cpu, mem, 1);
				const dstElems = readArg(cpu, mem, 2);
				const namePtr = readArg(cpu, mem, 3);
				const isWide = fn === '_wgetenv_s';
				if (pReqSize === 0 || namePtr === 0 || (dst !== 0 && dstElems === 0)) {
					this.setErrno(EINVAL);
					returnCdecl(cpu, mem, EINVAL);
					return true;
				}
				const name = isWide ? mem.readWString(namePtr) : mem.readCString(namePtr);
				const val = this.lookupEnv(name);
				if (val === undefined) {
					mem.writeU32(pReqSize, 0);
					if (dst !== 0 && dstElems > 0) {
						if (isWide) mem.writeU16(dst, 0);
						else mem.writeU8(dst, 0);
					}
					returnCdecl(cpu, mem, 0);
					return true;
				}
				const req = val.length + 1;
				mem.writeU32(pReqSize, req);
				if (dst === 0) {
					returnCdecl(cpu, mem, 0);
					return true;
				}
				if (dstElems < req) {
					if (isWide) mem.writeU16(dst, 0);
					else mem.writeU8(dst, 0);
					this.setErrno(ERANGE);
					returnCdecl(cpu, mem, ERANGE);
					return true;
				}
				if (isWide) mem.writeWString(dst, val);
				else mem.writeCString(dst, val);
				returnCdecl(cpu, mem, 0);
				return true;
			}

			case '_dupenv_s':
			case '_wdupenv_s': {
				const pBuf = readArg(cpu, mem, 0);
				const pLen = readArg(cpu, mem, 1);
				const namePtr = readArg(cpu, mem, 2);
				const isWide = fn === '_wdupenv_s';
				if (pBuf === 0 || namePtr === 0) {
					this.setErrno(EINVAL);
					returnCdecl(cpu, mem, EINVAL);
					return true;
				}
				const name = isWide ? mem.readWString(namePtr) : mem.readCString(namePtr);
				const val = this.lookupEnv(name);
				if (val === undefined) {
					mem.writeU32(pBuf, 0);
					if (pLen !== 0) mem.writeU32(pLen, 0);
					returnCdecl(cpu, mem, 0);
					return true;
				}
				const alloc = mem.heapAlloc(isWide ? (val.length + 1) * 2 : val.length + 1, false);
				if (alloc === 0) {
					this.setErrno(ENOMEM);
					returnCdecl(cpu, mem, ENOMEM);
					return true;
				}
				if (isWide) mem.writeWString(alloc, val);
				else mem.writeCString(alloc, val);
				mem.writeU32(pBuf, alloc);
				if (pLen !== 0) mem.writeU32(pLen, val.length + 1);
				returnCdecl(cpu, mem, 0);
				return true;
			}

			case '_putenv':
			case '_wputenv': {
				const strPtr = readArg(cpu, mem, 0);
				if (strPtr === 0) {
					this.setErrno(EINVAL);
					returnCdecl(cpu, mem, 0xffff_ffff);
					return true;
				}
				const pair = fn === '_wputenv' ? mem.readWString(strPtr) : mem.readCString(strPtr);
				const eq = pair.indexOf('=');
				if (eq <= 0) {
					this.setErrno(EINVAL);
					returnCdecl(cpu, mem, 0xffff_ffff);
					return true;
				}
				this.setEnvPair(pair.slice(0, eq), pair.slice(eq + 1));
				returnCdecl(cpu, mem, 0);
				return true;
			}

			case '_putenv_s':
			case '_wputenv_s': {
				const namePtr = readArg(cpu, mem, 0);
				const valPtr = readArg(cpu, mem, 1);
				if (namePtr === 0 || valPtr === 0) {
					this.setErrno(EINVAL);
					returnCdecl(cpu, mem, EINVAL);
					return true;
				}
				const name = fn === '_wputenv_s' ? mem.readWString(namePtr) : mem.readCString(namePtr);
				const val = fn === '_wputenv_s' ? mem.readWString(valPtr) : mem.readCString(valPtr);
				if (!shouldBlockGuestQsgRenderLoopDowngrade(name, val, this.lookupEnv(name))) {
					this.setEnvPair(name, val);
				}
				returnCdecl(cpu, mem, 0);
				return true;
			}

			// -----------------------------------------------------------------
			// Errno & error strings
			// -----------------------------------------------------------------
			case '_errno':
			case 'errno': {
				returnCdecl(cpu, mem, this.getErrnoAddr());
				return true;
			}
			case '_set_errno': {
				this.setErrno(readArgI32(cpu, mem, 0));
				returnCdecl(cpu, mem, 0);
				return true;
			}
			case '_get_errno': {
				const pVal = readArg(cpu, mem, 0);
				if (pVal === 0) {
					this.setErrno(EINVAL);
					returnCdecl(cpu, mem, EINVAL);
					return true;
				}
				mem.writeU32(pVal, this.getErrno() >>> 0);
				returnCdecl(cpu, mem, 0);
				return true;
			}
			case '__doserrno':
			case '_doserrno': {
				returnCdecl(cpu, mem, this.getDosErrnoAddr());
				return true;
			}
			case '_set_doserrno': {
				this.setDosErrno(readArg(cpu, mem, 0));
				returnCdecl(cpu, mem, 0);
				return true;
			}
			case '_get_doserrno': {
				const pVal = readArg(cpu, mem, 0);
				if (pVal === 0) {
					this.setErrno(EINVAL);
					returnCdecl(cpu, mem, EINVAL);
					return true;
				}
				mem.writeU32(pVal, this.getDosErrno() >>> 0);
				returnCdecl(cpu, mem, 0);
				return true;
			}
			case 'strerror': {
				const errnum = readArgI32(cpu, mem, 0);
				returnCdecl(cpu, mem, this.getStrerrorAddr(errnum));
				return true;
			}
			case '_strerror': {
				const prefixPtr = readArg(cpu, mem, 0);
				const msg = ERRNO_STRINGS[this.getErrno()] ?? 'Unknown error';
				const prefix = prefixPtr !== 0 ? mem.readCString(prefixPtr) : '';
				const full = prefix.length > 0 ? `${prefix}: ${msg}\n` : `${msg}\n`;
				if (this.strerrorScratchAddr === 0) {
					this.strerrorScratchAddr = mem.heapAlloc(256, true);
				}
				mem.writeCString(this.strerrorScratchAddr, full.slice(0, 255));
				returnCdecl(cpu, mem, this.strerrorScratchAddr);
				return true;
			}
			case 'strerror_s': {
				const dst = readArg(cpu, mem, 0);
				const dstsz = readArg(cpu, mem, 1);
				const errnum = readArgI32(cpu, mem, 2);
				if (dst === 0 || dstsz === 0) {
					this.setErrno(EINVAL);
					returnCdecl(cpu, mem, EINVAL);
					return true;
				}
				const msg = ERRNO_STRINGS[errnum] ?? 'Unknown error';
				mem.writeCString(dst, msg.slice(0, dstsz - 1));
				returnCdecl(cpu, mem, 0);
				return true;
			}
			case '_wcserror': {
				const errnum = readArgI32(cpu, mem, 0);
				returnCdecl(cpu, mem, this.getWcserrorAddr(errnum));
				return true;
			}
			case '_wcserror_s': {
				const dst = readArg(cpu, mem, 0);
				const dstsz = readArg(cpu, mem, 1);
				const errnum = readArgI32(cpu, mem, 2);
				if (dst === 0 || dstsz === 0) {
					this.setErrno(EINVAL);
					returnCdecl(cpu, mem, EINVAL);
					return true;
				}
				const msg = ERRNO_STRINGS[errnum] ?? 'Unknown error';
				mem.writeWString(dst, msg.slice(0, dstsz - 1));
				returnCdecl(cpu, mem, 0);
				return true;
			}
			case 'perror':
			case '_wperror': {
				const prefixPtr = readArg(cpu, mem, 0);
				const msg = ERRNO_STRINGS[this.getErrno()] ?? 'Unknown error';
				const prefix = prefixPtr !== 0
					? (fn === '_wperror' ? mem.readWString(prefixPtr) : mem.readCString(prefixPtr))
					: '';
				this.onStderrCb?.(prefix.length > 0 ? `${prefix}: ${msg}\n` : `${msg}\n`);
				returnCdecl(cpu, mem, 0);
				return true;
			}
			case '_invalid_parameter_noinfo': {
				returnCdecl(cpu, mem, 0);
				return true;
			}
			case '_invalid_parameter_noinfo_noreturn': {
				this.ctx.onProcessExit(3);
				cpu.halted = true;
				return true;
			}
			case '_set_invalid_parameter_handler': {
				const prev = this.invalidParamHandler;
				this.invalidParamHandler = readArg(cpu, mem, 0);
				returnCdecl(cpu, mem, prev);
				return true;
			}
			case '_get_invalid_parameter_handler': {
				returnCdecl(cpu, mem, this.invalidParamHandler);
				return true;
			}

			// -----------------------------------------------------------------
			// Termination, signals, setjmp/longjmp
			// -----------------------------------------------------------------
			case 'exit':
			case 'quick_exit': {
				const code = readArgI32(cpu, mem, 0);
				await this.runAtexitHandlers(cpu);
				this.ctx.onProcessExit(code);
				cpu.halted = true;
				return true;
			}
			case '_exit':
			case '_Exit':
			case '_amsg_exit': {
				const code = readArgI32(cpu, mem, 0);
				this.ctx.onProcessExit(code);
				cpu.halted = true;
				return true;
			}
			case '_cexit': {
				const retAddr = mem.readU32(cpu.esp);
				cpu.esp = (cpu.esp + 4) >>> 0;
				await this.runAtexitHandlers(cpu);
				cpu.eax = 0;
				cpu.eip = retAddr >>> 0;
				return true;
			}
			case '_c_exit': {
				returnCdecl(cpu, mem, 0);
				return true;
			}
			case 'abort':
			case '_purecall':
			case 'terminate':
			case '?terminate@@YAXXZ': {
				this.ctx.onProcessExit(3);
				cpu.halted = true;
				return true;
			}
			case '_set_abort_behavior': {
				const flags = readArg(cpu, mem, 0);
				const mask = readArg(cpu, mem, 1);
				const prev = this.abortBehavior;
				this.abortBehavior = ((this.abortBehavior & ~mask) | (flags & mask)) >>> 0;
				returnCdecl(cpu, mem, prev);
				return true;
			}

			case 'signal': {
				const sig = readArgI32(cpu, mem, 0);
				const handler = readArg(cpu, mem, 1);
				const prev = this.signalHandlers.get(sig) ?? 0;
				this.signalHandlers.set(sig, handler);
				returnCdecl(cpu, mem, prev);
				return true;
			}

			case 'raise': {
				const sig = readArgI32(cpu, mem, 0);
				const retAddr = mem.readU32(cpu.esp);
				const handler = this.signalHandlers.get(sig) ?? 0;
				// SIG_DFL = 0, SIG_IGN = 1
				if (handler === 0) {
					this.ctx.onProcessExit(3);
					haltWithSignalFault(cpu, sig, retAddr, 'raise');
				}
				cpu.esp = (cpu.esp + 4) >>> 0;
				if (handler > 1) {
					this.signalHandlers.set(sig, 0);
					await cpu.callGuestCdeclAsync(handler, [sig >>> 0], this.onHleThunk);
				}
				cpu.eax = 0;
				cpu.eip = retAddr >>> 0;
				return true;
			}

			case 'setjmp':
			case '_setjmp':
			case '_setjmp3':
			case '_setjmpex':
			case '__intrinsic_setjmp':
			case '__intrinsic_setjmpex': {
				const x64 = x64JumpCpu(cpu);
				if (x64) {
					x64Setjmp(x64, mem);
					return true;
				}
				const jmpBuf = readArg(cpu, mem, 0);
				const retAddr = mem.readU32(cpu.esp);
				if (jmpBuf !== 0) {
					mem.writeU32(jmpBuf + 0, cpu.regs[5]); // EBP
					mem.writeU32(jmpBuf + 4, cpu.regs[3]); // EBX
					mem.writeU32(jmpBuf + 8, cpu.regs[7]); // EDI
					mem.writeU32(jmpBuf + 12, cpu.regs[6]); // ESI
					mem.writeU32(jmpBuf + 16, (cpu.regs[4] + 4) >>> 0); // caller ESP
					mem.writeU32(jmpBuf + 20, retAddr >>> 0); // return EIP
				}
				returnCdecl(cpu, mem, 0);
				return true;
			}

			case 'longjmp': {
				const x64 = x64JumpCpu(cpu);
				if (x64) {
					x64Longjmp(x64, mem);
					return true;
				}
				const jmpBuf = readArg(cpu, mem, 0);
				const val = readArgI32(cpu, mem, 1);
				if (jmpBuf !== 0) {
					cpu.regs[5] = mem.readU32(jmpBuf + 0); // EBP
					cpu.regs[3] = mem.readU32(jmpBuf + 4); // EBX
					cpu.regs[7] = mem.readU32(jmpBuf + 8); // EDI
					cpu.regs[6] = mem.readU32(jmpBuf + 12); // ESI
					cpu.regs[4] = mem.readU32(jmpBuf + 16); // ESP
					cpu.eip = mem.readU32(jmpBuf + 20); // EIP
					cpu.eax = (val === 0 ? 1 : val) >>> 0;
					return true;
				}
				returnCdecl(cpu, mem, 1);
				return true;
			}

			case '_seh_longjmp_unwind': {
				returnStdcall(cpu, mem, 0, 1);
				return true;
			}

			default:
				return false;
		}
	}
}
