// Windows 10/11 UWP, C++/CX, Concurrency Runtime, and Universal CRT (UCRT) HLE pack.
// Covers:
//   - vccorlib140_app.dll / vccorlib140.dll (C++/CX WinRT runtime)
//   - vcruntime140_app.dll / vcruntime140_1_app.dll / vcruntime140.dll / vcruntime140_1.dll
//     (and _clr0400 variants)
//   - msvcp140_app.dll / msvcp140.dll / msvcp140_1.dll / msvcp140_2.dll / msvcp140_atomic_wait.dll
//     (and _app / _clr0400 / msvcp_win variants)
//   - concrt140_app.dll / concrt140.dll (Concurrency Runtime)
//   - api-ms-win-crt-*-l1-1-0.dll / ucrtbase.dll (Universal CRT API-set DLLs)

import type { X86Cpu } from '../x86hle/cpu';
import type { GuestMemory } from '../x86hle/memory';
import {
	E_ACCESSDENIED,
	E_BOUNDS,
	E_CHANGED_STATE,
	E_FAIL,
	E_INVALIDARG,
	E_NOTIMPL,
	E_OUTOFMEMORY,
	E_POINTER,
	IID_IActivationFactory,
	IID_IPropertyValue,
	IID_IWeakReferenceSource,
	REGDB_E_CLASSNOTREG,
	S_OK,
	TrustLevel,
	writeGuid,
	type UwpReadArgFn,
	type UwpReturnStdcallFn,
	type WinRtRuntime,
} from './winrtCore';

// Additional WinRT / COM HRESULTs used by __abi_WinRTraise*
export const RPC_E_DISCONNECTED = 0x8001_0108;
export const RPC_E_WRONG_THREAD = 0x8001_010e;

// Concurrency Runtime wait timeout constant
export const COOPERATIVE_WAIT_TIMEOUT = 0xffff_ffff;

// MSVC _Thrd / _Mtx / _Cnd status codes
const THRD_SUCCESS = 0;
const THRD_BUSY = 3;

const VCCORLIB_DLLS = new Set([
	'vccorlib140_app.dll',
	'vccorlib140.dll',
]);

const VCRUNTIME_DLLS = new Set([
	'vcruntime140_app.dll',
	'vcruntime140_1_app.dll',
	'vcruntime140.dll',
	'vcruntime140_1.dll',
	'vcruntime140_clr0400.dll',
	'vcruntime140_1_clr0400.dll',
]);

const MSVCP_DLLS = new Set([
	'msvcp140_app.dll',
	'msvcp140_1_app.dll',
	'msvcp140_2_app.dll',
	'msvcp140_atomic_wait_app.dll',
	'msvcp140.dll',
	'msvcp140_1.dll',
	'msvcp140_2.dll',
	'msvcp140_atomic_wait.dll',
	'msvcp140_clr0400.dll',
	'msvcp_win.dll',
	'msvcp110_win.dll',
]);

const CONCRT_DLLS = new Set([
	'concrt140_app.dll',
	'concrt140.dll',
]);

const UCRTBASE_DLLS = new Set([
	'ucrtbase.dll',
	'ucrtbase_clr0400.dll',
	'ucrtbase_enclave.dll',
]);

export interface UwpCrtExceptionRecord {
	hr: number;
	kind: string;
	message: string;
}

export interface UwpControlBlockState {
	addr: number;
	targetAddr: number;
	strongRef: number;
	weakRef: number;
}

interface MtxState {
	lockCount: number;
	ownerTid: number;
	type: number;
}

interface RwLockState {
	writers: number;
	readers: number;
}

export interface UwpCrtHostView {
	readonly winrt: WinRtRuntime;
	readonly crt: UwpCrtRuntime;
}

const POSIX_ERROR_MESSAGES: Readonly<Record<number, string>> = {
	0: 'no error',
	1: 'operation not permitted',
	2: 'no such file or directory',
	3: 'no such process',
	4: 'interrupted function call',
	5: 'input/output error',
	9: 'bad file descriptor',
	11: 'resource temporarily unavailable',
	12: 'not enough space',
	13: 'permission denied',
	14: 'bad address',
	16: 'resource device',
	17: 'file exists',
	20: 'not a directory',
	21: 'is a directory',
	22: 'invalid argument',
	24: 'too many open files',
	28: 'no space left on device',
	33: 'domain error',
	34: 'result too large',
	38: 'function not implemented',
	42: 'illegal byte sequence',
};

const WIN_TO_POSIX_ERROR: Readonly<Record<number, number>> = {
	0: 0,
	2: 2, // ERROR_FILE_NOT_FOUND -> ENOENT
	3: 2, // ERROR_PATH_NOT_FOUND -> ENOENT
	5: 13, // ERROR_ACCESS_DENIED -> EACCES
	6: 9, // ERROR_INVALID_HANDLE -> EBADF
	8: 12, // ERROR_NOT_ENOUGH_MEMORY -> ENOMEM
	14: 12, // ERROR_OUTOFMEMORY -> ENOMEM
	32: 13, // ERROR_SHARING_VIOLATION -> EACCES
	80: 17, // ERROR_FILE_EXISTS -> EEXIST
	87: 22, // ERROR_INVALID_PARAMETER -> EINVAL
	183: 17, // ERROR_ALREADY_EXISTS -> EEXIST
};

// Normalize MSVC C++ decorated names (x86 and x64) into qualified names.
// Examples:
//   ?Allocate@Heap@Details@Platform@@SAPAXII@Z -> Platform::Details::Heap::Allocate
//   ?_Xout_of_range@std@@YAXPEBD@Z             -> std::_Xout_of_range
//   ??0event@Concurrency@@QEAA@XZ              -> Concurrency::event::ctor
//   ??1event@Concurrency@@QEAA@XZ              -> Concurrency::event::dtor
export function normalizeCppSymbol(fn: string): string {
	if (!fn.startsWith('?')) return fn;
	const sep = fn.indexOf('@@');
	const head = sep >= 0 ? fn.slice(1, sep) : fn.slice(1);
	if (head.startsWith('?0')) {
		const parts = head.slice(2).split('@').filter(Boolean);
		return [...parts.reverse(), 'ctor'].join('::');
	}
	if (head.startsWith('?1')) {
		const parts = head.slice(2).split('@').filter(Boolean);
		return [...parts.reverse(), 'dtor'].join('::');
	}
	if (head.startsWith('?2')) return 'operator new';
	if (head.startsWith('?3')) return 'operator delete';
	if (head.startsWith('?_U')) return 'operator new[]';
	if (head.startsWith('?_V')) return 'operator delete[]';
	const parts = head.split('@').filter(Boolean);
	if (parts.length === 0) return fn;
	return parts.reverse().join('::');
}

export class UwpCrtRuntime {
	readonly consoleOutput: string[] = [];
	readonly exceptions: UwpCrtExceptionRecord[] = [];
	onConsoleWriteLine?: (line: string) => void;

	initializedData = false;
	lastThrownException = 0;
	currentExceptionSlot = 0;
	currentExceptionContextSlot = 0;
	uncaughtExceptions = 0;
	hardwareConcurrency = 4;
	threadId = 1204;
	processId = 1200;

	readonly controlBlocks = new Map<number, UwpControlBlockState>();
	readonly eventSources = new Map<number, Map<number, number>>();
	readonly mutexLocks = new Map<number, MtxState>();
	readonly condVars = new Set<number>();
	readonly concrtEvents = new Map<number, boolean>();
	readonly concrtRwLocks = new Map<number, RwLockState>();
	readonly concrtCritSecs = new Map<number, number>();
	readonly onexitTables = new Map<number, number[]>();
	readonly defaultAtexit: number[] = [];
	readonly env = new Map<string, string>([
		['SystemRoot', 'C:\\Windows'],
		['WINDIR', 'C:\\Windows'],
		['TEMP', 'C:\\Users\\User\\AppData\\Local\\Temp'],
		['TMP', 'C:\\Users\\User\\AppData\\Local\\Temp'],
		['USERPROFILE', 'C:\\Users\\User'],
		['LOCALAPPDATA', 'C:\\Users\\User\\AppData\\Local'],
		['PATH', 'C:\\Windows\\System32;C:\\Windows'],
	]);

	private nextEventToken = 1;
	private nextModuleHandle = 0x7100_0000;
	private perfCounterLast = 1_000_000n;
	private randState = 1;
	private appType = 2; // _crt_gui_app
	private newMode = 0;
	private localeName = 'C';
	private localePtrA = 0;
	private localePtrW = 0;
	private localeConvPtr = 0;

	private errnoSlot = 0;
	private doserrnoSlot = 0;
	private fmodeSlot = 0;
	private commodeSlot = 0;
	private argcSlot = 0;
	private argvSlot = 0;
	private wargvSlot = 0;
	private narrowEnvPtr = 0;
	private wideEnvPtr = 0;
	private narrowEnvSlot = 0;
	private wideEnvSlot = 0;
	private narrowCmdLinePtr = 0;
	private wideCmdLinePtr = 0;
	private pgmptrPtr = 0;
	private wpgmptrPtr = 0;
	private iobBasePtr = 0;
	private boxVtablePtr = 0;
	private defaultSchedulerPtr = 0;
	private globalLocalePtr = 0;
	private readonly syserrorStrings = new Map<number, number>();

	recordException(hr: number, kind: string, message: string): void {
		this.exceptions.push({ hr: hr >>> 0, kind, message });
		this.lastThrownException = hr >>> 0;
	}

	nextToken(): number {
		return this.nextEventToken++;
	}

	allocModuleHandle(): number {
		const h = this.nextModuleHandle >>> 0;
		this.nextModuleHandle = (this.nextModuleHandle + 0x10000) >>> 0;
		return h;
	}

	nextPerfCounter(): bigint {
		const nowTicks = BigInt(Math.floor(performance.now() * 10_000));
		const next = nowTicks > this.perfCounterLast ? nowTicks : this.perfCounterLast + 1n;
		this.perfCounterLast = next;
		return next;
	}

	nextRand(): number {
		this.randState = (Math.imul(this.randState, 214013) + 2531011) >>> 0;
		return (this.randState >>> 16) & 0x7fff;
	}

	setSeed(seed: number): void {
		this.randState = seed >>> 0;
	}

	ensureSlot(mem: GuestMemory, current: number, initVal = 0): number {
		if (current !== 0) return current;
		const ptr = mem.heapAlloc(4, true);
		mem.writeU32(ptr, initVal >>> 0);
		return ptr;
	}

	getErrnoSlot(mem: GuestMemory): number {
		this.errnoSlot = this.ensureSlot(mem, this.errnoSlot, 0);
		return this.errnoSlot;
	}

	getDoserrnoSlot(mem: GuestMemory): number {
		this.doserrnoSlot = this.ensureSlot(mem, this.doserrnoSlot, 0);
		return this.doserrnoSlot;
	}

	getFmodeSlot(mem: GuestMemory): number {
		this.fmodeSlot = this.ensureSlot(mem, this.fmodeSlot, 0x4000);
		return this.fmodeSlot;
	}

	getCommodeSlot(mem: GuestMemory): number {
		this.commodeSlot = this.ensureSlot(mem, this.commodeSlot, 0);
		return this.commodeSlot;
	}

	ensureArgv(mem: GuestMemory, exeName = 'C:\\Windows\\System32\\app.exe'): void {
		if (this.argcSlot === 0) {
			this.argcSlot = mem.heapAlloc(4, true);
			mem.writeU32(this.argcSlot, 1);
		}
		if (this.argvSlot === 0) {
			const arg0 = mem.allocStaticStringA(exeName);
			const arr = mem.heapAlloc(8, true);
			mem.writeU32(arr, arg0);
			mem.writeU32(arr + 4, 0);
			this.argvSlot = mem.heapAlloc(4, true);
			mem.writeU32(this.argvSlot, arr);
			this.pgmptrPtr = arg0;
		}
		if (this.wargvSlot === 0) {
			const warg0 = mem.allocStaticStringW(exeName);
			const warr = mem.heapAlloc(8, true);
			mem.writeU32(warr, warg0);
			mem.writeU32(warr + 4, 0);
			this.wargvSlot = mem.heapAlloc(4, true);
			mem.writeU32(this.wargvSlot, warr);
			this.wpgmptrPtr = warg0;
		}
	}

	getArgcSlot(mem: GuestMemory): number {
		this.ensureArgv(mem);
		return this.argcSlot;
	}

	getArgvSlot(mem: GuestMemory): number {
		this.ensureArgv(mem);
		return this.argvSlot;
	}

	getWargvSlot(mem: GuestMemory): number {
		this.ensureArgv(mem);
		return this.wargvSlot;
	}

	getPgmptr(mem: GuestMemory): number {
		this.ensureArgv(mem);
		return this.pgmptrPtr;
	}

	getWpgmptr(mem: GuestMemory): number {
		this.ensureArgv(mem);
		return this.wpgmptrPtr;
	}

	ensureNarrowEnv(mem: GuestMemory): number {
		if (this.narrowEnvPtr !== 0) return this.narrowEnvPtr;
		const entries = Array.from(this.env.entries()).map(([k, v]) => `${k}=${v}`);
		const arr = mem.heapAlloc((entries.length + 1) * 4, true);
		for (let i = 0; i < entries.length; i++) {
			mem.writeU32((arr + i * 4) >>> 0, mem.allocStaticStringA(entries[i]));
		}
		mem.writeU32((arr + entries.length * 4) >>> 0, 0);
		this.narrowEnvPtr = arr;
		return arr;
	}

	ensureWideEnv(mem: GuestMemory): number {
		if (this.wideEnvPtr !== 0) return this.wideEnvPtr;
		const entries = Array.from(this.env.entries()).map(([k, v]) => `${k}=${v}`);
		const arr = mem.heapAlloc((entries.length + 1) * 4, true);
		for (let i = 0; i < entries.length; i++) {
			mem.writeU32((arr + i * 4) >>> 0, mem.allocStaticStringW(entries[i]));
		}
		mem.writeU32((arr + entries.length * 4) >>> 0, 0);
		this.wideEnvPtr = arr;
		return arr;
	}

	getNarrowEnvSlot(mem: GuestMemory): number {
		const envArr = this.ensureNarrowEnv(mem);
		this.narrowEnvSlot = this.ensureSlot(mem, this.narrowEnvSlot, envArr);
		return this.narrowEnvSlot;
	}

	getWideEnvSlot(mem: GuestMemory): number {
		const envArr = this.ensureWideEnv(mem);
		this.wideEnvSlot = this.ensureSlot(mem, this.wideEnvSlot, envArr);
		return this.wideEnvSlot;
	}

	getNarrowCmdLine(mem: GuestMemory): number {
		if (this.narrowCmdLinePtr === 0) {
			this.narrowCmdLinePtr = mem.allocStaticStringA('');
		}
		return this.narrowCmdLinePtr;
	}

	getWideCmdLine(mem: GuestMemory): number {
		if (this.wideCmdLinePtr === 0) {
			this.wideCmdLinePtr = mem.allocStaticStringW('');
		}
		return this.wideCmdLinePtr;
	}

	getIobFilePtr(mem: GuestMemory, index: number): number {
		if (this.iobBasePtr === 0) {
			this.iobBasePtr = mem.heapAlloc(32 * 3, true);
		}
		const idx = index >= 0 && index < 3 ? index : 1;
		return (this.iobBasePtr + idx * 32) >>> 0;
	}

	getLocaleNameA(mem: GuestMemory): number {
		if (this.localePtrA === 0) {
			this.localePtrA = mem.allocStaticStringA(this.localeName);
		}
		return this.localePtrA;
	}

	getLocaleNameW(mem: GuestMemory): number {
		if (this.localePtrW === 0) {
			this.localePtrW = mem.allocStaticStringW(this.localeName);
		}
		return this.localePtrW;
	}

	setLocaleName(mem: GuestMemory, name: string): void {
		this.localeName = name || 'C';
		this.localePtrA = mem.allocStaticStringA(this.localeName);
		this.localePtrW = mem.allocStaticStringW(this.localeName);
	}

	getLocaleConvPtr(mem: GuestMemory): number {
		if (this.localeConvPtr === 0) {
			// Minimal struct lconv (88 bytes) with decimal_point = "."
			this.localeConvPtr = mem.heapAlloc(96, true);
			const dot = mem.allocStaticStringA('.');
			const empty = mem.allocStaticStringA('');
			mem.writeU32(this.localeConvPtr, dot);
			mem.writeU32(this.localeConvPtr + 4, empty);
			mem.writeU32(this.localeConvPtr + 8, empty);
		}
		return this.localeConvPtr;
	}

	getSyserrorStringPtr(mem: GuestMemory, code: number): number {
		const existing = this.syserrorStrings.get(code);
		if (existing !== undefined) return existing;
		const text = POSIX_ERROR_MESSAGES[code] ?? 'unknown error';
		const ptr = mem.allocStaticStringA(text);
		this.syserrorStrings.set(code, ptr);
		return ptr;
	}

	getBoxVtable(mem: GuestMemory): number {
		if (this.boxVtablePtr === 0) {
			this.boxVtablePtr = mem.heapAlloc(64, true);
		}
		return this.boxVtablePtr;
	}

	getDefaultScheduler(mem: GuestMemory): number {
		if (this.defaultSchedulerPtr === 0) {
			this.defaultSchedulerPtr = mem.heapAlloc(32, true);
			mem.writeU32(this.defaultSchedulerPtr, 1);
		}
		return this.defaultSchedulerPtr;
	}

	getGlobalLocale(mem: GuestMemory): number {
		if (this.globalLocalePtr === 0) {
			this.globalLocalePtr = mem.heapAlloc(32, true);
			mem.writeU32(this.globalLocalePtr, 1);
		}
		return this.globalLocalePtr;
	}

	setAppType(val: number): void {
		this.appType = val | 0;
	}

	getAppType(): number {
		return this.appType;
	}

	setNewMode(val: number): number {
		const prev = this.newMode;
		this.newMode = val | 0;
		return prev;
	}

	getNewMode(): number {
		return this.newMode;
	}
}

function returnCdecl(cpu: X86Cpu, returnStdcall: UwpReturnStdcallFn, retVal: number): void {
	returnStdcall(cpu, retVal >>> 0, 0);
}

function returnCdecl64(cpu: X86Cpu, returnStdcall: UwpReturnStdcallFn, retVal: bigint): void {
	const u = BigInt.asUintN(64, retVal);
	cpu.edx = Number((u >> 32n) & 0xffff_ffffn) >>> 0;
	returnStdcall(cpu, Number(u & 0xffff_ffffn) >>> 0, 0);
}

function returnDouble(cpu: X86Cpu, returnStdcall: UwpReturnStdcallFn, val: number): void {
	cpu.fpuPush(val);
	returnStdcall(cpu, 0, 0);
}

function fnv1a32(text: string): number {
	let h = 0x811c_9dc5;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i) & 0xff;
		h = Math.imul(h, 0x0100_0193) >>> 0;
	}
	return h >>> 0;
}

function memMoveSafe(mem: GuestMemory, dst: number, src: number, len: number): void {
	const count = len >>> 0;
	if (count === 0 || (dst >>> 0) === (src >>> 0)) return;
	const bytes = mem.readBytes(src >>> 0, count);
	mem.writeBytes(dst >>> 0, bytes);
}

// ============================================================================
// 1. vccorlib140_app.dll / vccorlib140.dll (C++/CX WinRT runtime)
// ============================================================================

const ABI_WINRT_RAISE_MAP: Readonly<Record<string, { hr: number; argCount: number; message: string }>> = {
	__abi_WinRTraiseFailureException: { hr: E_FAIL, argCount: 0, message: 'FailureException' },
	__abi_WinRTraiseOutOfMemoryException: { hr: E_OUTOFMEMORY, argCount: 0, message: 'OutOfMemoryException' },
	__abi_WinRTraiseInvalidArgumentException: { hr: E_INVALIDARG, argCount: 0, message: 'InvalidArgumentException' },
	__abi_WinRTraiseNullReferenceException: { hr: E_POINTER, argCount: 0, message: 'NullReferenceException' },
	__abi_WinRTraiseNotImplementedException: { hr: E_NOTIMPL, argCount: 0, message: 'NotImplementedException' },
	__abi_WinRTraiseAccessDeniedException: { hr: E_ACCESSDENIED, argCount: 0, message: 'AccessDeniedException' },
	__abi_WinRTraiseWrongThreadException: { hr: RPC_E_WRONG_THREAD, argCount: 0, message: 'WrongThreadException' },
	__abi_WinRTraiseDisconnectedException: { hr: RPC_E_DISCONNECTED, argCount: 0, message: 'DisconnectedException' },
	__abi_WinRTraiseChangedStateException: { hr: E_CHANGED_STATE, argCount: 0, message: 'ChangedStateException' },
	__abi_WinRTraiseOutOfBoundsException: { hr: E_BOUNDS, argCount: 0, message: 'OutOfBoundsException' },
	__abi_WinRTraiseClassNotRegisteredException: { hr: REGDB_E_CLASSNOTREG, argCount: 0, message: 'ClassNotRegisteredException' },
};

function dispatchVccorlib(
	rawFn: string,
	cpu: X86Cpu,
	mem: GuestMemory,
	readArg: UwpReadArgFn,
	returnStdcall: UwpReturnStdcallFn,
	host: UwpCrtHostView,
): boolean {
	const fn = normalizeCppSymbol(rawFn);
	const { crt, winrt } = host;

	// __abi_WinRTraiseException(HRESULT hr) / __abi_WinRTraiseCOMException(HRESULT hr, ...)
	if (fn === '__abi_WinRTraiseException' || fn === '__abi_WinRTraiseCOMException') {
		const hr = readArg(cpu, 0) >>> 0;
		const msg = `${fn}(0x${hr.toString(16)})`;
		crt.recordException(hr, fn, msg);
		const msgPtr = mem.allocStaticStringW(msg);
		winrt.roOriginateErrorW(mem, hr, msg.length, msgPtr);
		returnStdcall(cpu, hr, 1);
		return true;
	}

	const mappedRaise = ABI_WINRT_RAISE_MAP[fn];
	if (mappedRaise) {
		crt.recordException(mappedRaise.hr, fn, mappedRaise.message);
		const msgPtr = mem.allocStaticStringW(mappedRaise.message);
		winrt.roOriginateErrorW(mem, mappedRaise.hr, mappedRaise.message.length, msgPtr);
		returnStdcall(cpu, mappedRaise.hr, mappedRaise.argCount);
		return true;
	}

	if (fn === '__abi_translateCurrentException') {
		const hr = crt.lastThrownException || E_FAIL;
		returnCdecl(cpu, returnStdcall, hr);
		return true;
	}

	switch (fn) {
		// ---- Platform::Details::Heap ----
		case 'Platform::Details::Heap::Allocate':
		case 'Platform::Details::Heap::AllocateException': {
			const size = Math.max(1, readArg(cpu, 0) >>> 0);
			const ptr = mem.heapAlloc(size, true);
			returnCdecl(cpu, returnStdcall, ptr);
			return true;
		}
		case 'Platform::Details::Heap::Free':
		case 'Platform::Details::Heap::FreeException': {
			const ptr = readArg(cpu, 0) >>> 0;
			if (ptr !== 0) mem.heapFree(ptr);
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}

		// ---- Platform::Details::ControlBlock ----
		case 'Platform::Details::ControlBlock::InitControlBlock':
		case 'Platform::Details::ControlBlock::ctor': {
			const self = readArg(cpu, 0) >>> 0;
			const target = readArg(cpu, 1) >>> 0;
			if (self !== 0) {
				const cb: UwpControlBlockState = {
					addr: self,
					targetAddr: target,
					strongRef: 1,
					weakRef: 1,
				};
				crt.controlBlocks.set(self, cb);
				mem.writeU32(self, target);
				mem.writeU32(self + 4, 1);
				mem.writeU32(self + 8, 1);
			}
			returnCdecl(cpu, returnStdcall, self);
			return true;
		}
		case 'Platform::Details::ControlBlock::__abi_AddRef': {
			const self = readArg(cpu, 0) >>> 0;
			let cb = crt.controlBlocks.get(self);
			if (!cb) {
				cb = { addr: self, targetAddr: self ? mem.readU32(self) : 0, strongRef: 1, weakRef: 1 };
				if (self !== 0) crt.controlBlocks.set(self, cb);
			}
			cb.strongRef++;
			if (self !== 0) mem.writeU32(self + 4, cb.strongRef >>> 0);
			returnStdcall(cpu, cb.strongRef >>> 0, 1);
			return true;
		}
		case 'Platform::Details::ControlBlock::__abi_Release': {
			const self = readArg(cpu, 0) >>> 0;
			const cb = crt.controlBlocks.get(self);
			if (!cb) {
				returnStdcall(cpu, 0, 1);
				return true;
			}
			cb.strongRef = Math.max(0, cb.strongRef - 1);
			if (self !== 0) mem.writeU32(self + 4, cb.strongRef >>> 0);
			if (cb.strongRef === 0 && cb.weakRef === 0) {
				crt.controlBlocks.delete(self);
			}
			returnStdcall(cpu, cb.strongRef >>> 0, 1);
			return true;
		}
		case 'Platform::Details::ControlBlock::ResolveWeakReference': {
			// HRESULT ResolveWeakReference(REFIID riid, IInspectable** objectReference)
			// Args: (this, riidPtr, outObjPtr)
			const self = readArg(cpu, 0) >>> 0;
			const outObjPtr = readArg(cpu, 2) >>> 0;
			if (!outObjPtr) {
				returnStdcall(cpu, E_POINTER, 3);
				return true;
			}
			const cb = crt.controlBlocks.get(self);
			if (cb && cb.strongRef > 0 && cb.targetAddr !== 0) {
				cb.strongRef++;
				if (self !== 0) mem.writeU32(self + 4, cb.strongRef >>> 0);
				mem.writeU32(outObjPtr, cb.targetAddr >>> 0);
			} else {
				mem.writeU32(outObjPtr, 0);
			}
			returnStdcall(cpu, S_OK, 3);
			return true;
		}
		case 'Platform::Details::ControlBlock::CreateWeakReference': {
			// CreateWeakReference(IInspectable* target) -> ControlBlock* (or stdcall with outPtr)
			const target = readArg(cpu, 0) >>> 0;
			const cbAddr = mem.heapAlloc(16, true);
			const cb: UwpControlBlockState = {
				addr: cbAddr,
				targetAddr: target,
				strongRef: 1,
				weakRef: 1,
			};
			crt.controlBlocks.set(cbAddr, cb);
			mem.writeU32(cbAddr, target);
			mem.writeU32(cbAddr + 4, 1);
			mem.writeU32(cbAddr + 8, 1);
			returnCdecl(cpu, returnStdcall, cbAddr);
			return true;
		}

		// ---- Platform::Details Lifecycle, Activation, Value & Exception ----
		case 'Platform::Details::InitializeData': {
			const flags = readArg(cpu, 0) >>> 0;
			crt.initializedData = true;
			if (!winrt.initialized) {
				winrt.roInitialize(flags === 0 ? 0 : 1);
			}
			returnCdecl(cpu, returnStdcall, S_OK);
			return true;
		}
		case 'Platform::Details::UninitializeData': {
			crt.initializedData = false;
			if (winrt.initialized) {
				winrt.roUninitialize();
			}
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case 'Platform::Details::GetActivationFactory': {
			// GetActivationFactory(HSTRING classId, REFIID iid, void** outFactory)
			const classId = readArg(cpu, 0) >>> 0;
			const iidPtr = readArg(cpu, 1) >>> 0;
			const outPtr = readArg(cpu, 2) >>> 0;
			let effectiveIidPtr = iidPtr;
			let tempIid = 0;
			if (!effectiveIidPtr) {
				tempIid = mem.heapAlloc(16, true);
				writeGuid(mem, tempIid, IID_IActivationFactory);
				effectiveIidPtr = tempIid;
			}
			const hr = winrt.roGetActivationFactory(mem, classId, effectiveIidPtr, outPtr);
			if (tempIid) mem.heapFree(tempIid);
			returnStdcall(cpu, hr, 3);
			return true;
		}
		case 'Platform::Details::CreateValue': {
			const typeCode = readArg(cpu, 0) >>> 0;
			const rawValue = readArg(cpu, 1) >>> 0;
			const obj = winrt.com.createInspectable(mem, {
				className: 'Windows.Foundation.PropertyValue',
				iids: [IID_IPropertyValue],
				trustLevel: TrustLevel.BaseTrust,
				payload: { typeCode, rawValue },
			});
			returnCdecl(cpu, returnStdcall, obj.addr);
			return true;
		}
		case 'Platform::Details::ReCreateException': {
			const hr = readArg(cpu, 0) >>> 0;
			const obj = winrt.com.createInspectable(mem, {
				className: 'Platform.Exception',
				iids: [IID_IWeakReferenceSource],
				trustLevel: TrustLevel.BaseTrust,
				payload: { hr },
			});
			returnCdecl(cpu, returnStdcall, obj.addr);
			return true;
		}
		case 'Platform::Details::GetIBoxVtable':
		case 'Platform::Details::GetIBoxArrayVtable': {
			returnCdecl(cpu, returnStdcall, crt.getBoxVtable(mem));
			return true;
		}

		// ---- Platform::Details::EventSource* ----
		case 'Platform::Details::EventSourceInitialize': {
			const listPtr = readArg(cpu, 0) >>> 0;
			if (listPtr !== 0) {
				mem.writeU32(listPtr, 0);
				crt.eventSources.set(listPtr, new Map());
			}
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case 'Platform::Details::EventSourceUninitialize': {
			const listPtr = readArg(cpu, 0) >>> 0;
			if (listPtr !== 0) {
				crt.eventSources.delete(listPtr);
				mem.writeU32(listPtr, 0);
			}
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case 'Platform::Details::EventSourceAdd': {
			// EventSourceAdd(void** targets, EventLock* lock, IUnknown* delegate, EventRegistrationToken* tokenOut)
			const listPtr = readArg(cpu, 0) >>> 0;
			const delegatePtr = readArg(cpu, 2) >>> 0;
			const tokenOutPtr = readArg(cpu, 3) >>> 0;
			const token = crt.nextToken();
			let map = crt.eventSources.get(listPtr);
			if (!map) {
				map = new Map();
				crt.eventSources.set(listPtr, map);
			}
			map.set(token, delegatePtr);
			if (tokenOutPtr !== 0) {
				mem.writeU32(tokenOutPtr, token >>> 0);
				mem.writeU32(tokenOutPtr + 4, 0);
			}
			returnCdecl(cpu, returnStdcall, token >>> 0);
			return true;
		}
		case 'Platform::Details::EventSourceRemove': {
			// EventSourceRemove(void** targets, EventLock* lock, EventRegistrationToken token)
			const listPtr = readArg(cpu, 0) >>> 0;
			const token = readArg(cpu, 2) >>> 0;
			crt.eventSources.get(listPtr)?.delete(token);
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case 'Platform::Details::EventSourceGetTargetArray': {
			const listPtr = readArg(cpu, 0) >>> 0;
			const map = crt.eventSources.get(listPtr);
			const count = map ? map.size : 0;
			const arr = mem.heapAlloc(Math.max(4, count * 4), true);
			if (map) {
				let i = 0;
				for (const delegatePtr of map.values()) {
					mem.writeU32((arr + i * 4) >>> 0, delegatePtr >>> 0);
					i++;
				}
			}
			returnCdecl(cpu, returnStdcall, arr);
			return true;
		}
		case 'Platform::Details::EventSourceGetTargetArraySize': {
			const listPtr = readArg(cpu, 0) >>> 0;
			const count = crt.eventSources.get(listPtr)?.size ?? 0;
			returnCdecl(cpu, returnStdcall, count >>> 0);
			return true;
		}

		// ---- Platform::Details::Console::WriteLine ----
		case 'Platform::Details::Console::WriteLine': {
			const arg0 = readArg(cpu, 0) >>> 0;
			let line = '';
			if (arg0 !== 0) {
				if (winrt.hstrings.has(arg0)) {
					line = winrt.hstrings.readJs(arg0, mem);
				} else {
					line = mem.readWString(arg0, 4096);
				}
			}
			crt.consoleOutput.push(line);
			crt.onConsoleWriteLine?.(line);
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}

		default:
			return false;
	}
}

// ============================================================================
// 2. vcruntime140_app.dll / vcruntime140_1_app.dll / vcruntime140.dll
// ============================================================================

function dispatchVcruntime(
	rawFn: string,
	cpu: X86Cpu,
	mem: GuestMemory,
	readArg: UwpReadArgFn,
	returnStdcall: UwpReturnStdcallFn,
	host: UwpCrtHostView,
): boolean {
	const fn = normalizeCppSymbol(rawFn);
	const { crt } = host;

	switch (fn) {
		// ---- Memory & String Intrinsics ----
		case 'memcpy': {
			const dst = readArg(cpu, 0) >>> 0;
			const src = readArg(cpu, 1) >>> 0;
			const len = readArg(cpu, 2) >>> 0;
			if (dst && src && len > 0) mem.copyBlock(dst, src, len);
			returnCdecl(cpu, returnStdcall, dst);
			return true;
		}
		case 'memmove': {
			const dst = readArg(cpu, 0) >>> 0;
			const src = readArg(cpu, 1) >>> 0;
			const len = readArg(cpu, 2) >>> 0;
			if (dst && src && len > 0) memMoveSafe(mem, dst, src, len);
			returnCdecl(cpu, returnStdcall, dst);
			return true;
		}
		case 'memset': {
			const dst = readArg(cpu, 0) >>> 0;
			const val = readArg(cpu, 1) & 0xff;
			const len = readArg(cpu, 2) >>> 0;
			if (dst && len > 0) mem.fillBlock(dst, val, len);
			returnCdecl(cpu, returnStdcall, dst);
			return true;
		}
		case 'memcmp': {
			const a = readArg(cpu, 0) >>> 0;
			const b = readArg(cpu, 1) >>> 0;
			const len = readArg(cpu, 2) >>> 0;
			const cmp = len === 0 || a === b ? 0 : mem.compareBlock(a, b, len);
			returnCdecl(cpu, returnStdcall, cmp >>> 0);
			return true;
		}
		case 'memchr': {
			const ptr = readArg(cpu, 0) >>> 0;
			const ch = readArg(cpu, 1) & 0xff;
			const len = readArg(cpu, 2) >>> 0;
			const found = ptr && len > 0 ? mem.memchrFast(ptr, ch, len) : 0;
			returnCdecl(cpu, returnStdcall, found >>> 0);
			return true;
		}
		case 'strchr': {
			const ptr = readArg(cpu, 0) >>> 0;
			const ch = readArg(cpu, 1) & 0xff;
			if (!ptr) {
				returnCdecl(cpu, returnStdcall, 0);
				return true;
			}
			let p = ptr;
			let result = 0;
			for (let i = 0; i < 65536; i++) {
				const c = mem.readU8(p);
				if (c === ch) {
					result = p;
					break;
				}
				if (c === 0) break;
				p = (p + 1) >>> 0;
			}
			returnCdecl(cpu, returnStdcall, result);
			return true;
		}
		case 'strrchr': {
			const ptr = readArg(cpu, 0) >>> 0;
			const ch = readArg(cpu, 1) & 0xff;
			if (!ptr) {
				returnCdecl(cpu, returnStdcall, 0);
				return true;
			}
			let p = ptr;
			let result = 0;
			for (let i = 0; i < 65536; i++) {
				const c = mem.readU8(p);
				if (c === ch) result = p;
				if (c === 0) break;
				p = (p + 1) >>> 0;
			}
			returnCdecl(cpu, returnStdcall, result);
			return true;
		}
		case 'strstr': {
			const hayPtr = readArg(cpu, 0) >>> 0;
			const needlePtr = readArg(cpu, 1) >>> 0;
			if (!hayPtr || !needlePtr) {
				returnCdecl(cpu, returnStdcall, 0);
				return true;
			}
			const hay = mem.readCString(hayPtr, 65536);
			const needle = mem.readCString(needlePtr, 65536);
			const idx = hay.indexOf(needle);
			returnCdecl(cpu, returnStdcall, idx >= 0 ? (hayPtr + idx) >>> 0 : 0);
			return true;
		}
		case 'wcschr': {
			const ptr = readArg(cpu, 0) >>> 0;
			const ch = readArg(cpu, 1) & 0xffff;
			if (!ptr) {
				returnCdecl(cpu, returnStdcall, 0);
				return true;
			}
			let p = ptr;
			let result = 0;
			for (let i = 0; i < 65536; i++) {
				const c = mem.readU16(p);
				if (c === ch) {
					result = p;
					break;
				}
				if (c === 0) break;
				p = (p + 2) >>> 0;
			}
			returnCdecl(cpu, returnStdcall, result);
			return true;
		}
		case 'wcsrchr': {
			const ptr = readArg(cpu, 0) >>> 0;
			const ch = readArg(cpu, 1) & 0xffff;
			if (!ptr) {
				returnCdecl(cpu, returnStdcall, 0);
				return true;
			}
			let p = ptr;
			let result = 0;
			for (let i = 0; i < 65536; i++) {
				const c = mem.readU16(p);
				if (c === ch) result = p;
				if (c === 0) break;
				p = (p + 2) >>> 0;
			}
			returnCdecl(cpu, returnStdcall, result);
			return true;
		}
		case 'wcsstr': {
			const hayPtr = readArg(cpu, 0) >>> 0;
			const needlePtr = readArg(cpu, 1) >>> 0;
			if (!hayPtr || !needlePtr) {
				returnCdecl(cpu, returnStdcall, 0);
				return true;
			}
			const hay = mem.readWString(hayPtr, 65536);
			const needle = mem.readWString(needlePtr, 65536);
			const idx = hay.indexOf(needle);
			returnCdecl(cpu, returnStdcall, idx >= 0 ? (hayPtr + idx * 2) >>> 0 : 0);
			return true;
		}

		// ---- C++ Exception Handling & RTTI ----
		case '__CxxFrameHandler3':
		case '__CxxFrameHandler4':
		case '__C_specific_handler':
		case '_except_handler4_common': {
			// ExceptionContinueSearch = 1
			returnCdecl(cpu, returnStdcall, 1);
			return true;
		}
		case '_CxxThrowException': {
			// __stdcall void _CxxThrowException(void* pExceptionObject, _ThrowInfo* pThrowInfo)
			const exObj = readArg(cpu, 0) >>> 0;
			crt.lastThrownException = exObj;
			if (crt.currentExceptionSlot !== 0) {
				mem.writeU32(crt.currentExceptionSlot, exObj);
			}
			returnStdcall(cpu, 0, 2);
			return true;
		}
		case '__std_exception_copy': {
			const fromPtr = readArg(cpu, 0) >>> 0;
			const toPtr = readArg(cpu, 1) >>> 0;
			if (fromPtr !== 0 && toPtr !== 0) {
				const whatPtr = mem.readU32(fromPtr);
				const doFree = mem.readU8(fromPtr + 4);
				if (doFree !== 0 && whatPtr !== 0) {
					const msg = mem.readCString(whatPtr, 4096);
					const copy = mem.heapAlloc(msg.length + 1, true);
					mem.writeCString(copy, msg);
					mem.writeU32(toPtr, copy);
					mem.writeU8(toPtr + 4, 1);
				} else {
					mem.writeU32(toPtr, whatPtr);
					mem.writeU8(toPtr + 4, 0);
				}
			}
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case '__std_exception_destroy': {
			const dataPtr = readArg(cpu, 0) >>> 0;
			if (dataPtr !== 0) {
				const whatPtr = mem.readU32(dataPtr);
				const doFree = mem.readU8(dataPtr + 4);
				if (doFree !== 0 && whatPtr !== 0) {
					mem.heapFree(whatPtr);
				}
				mem.writeU32(dataPtr, 0);
				mem.writeU8(dataPtr + 4, 0);
			}
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case '__std_type_info_compare': {
			const lhsPtr = readArg(cpu, 0) >>> 0;
			const rhsPtr = readArg(cpu, 1) >>> 0;
			if (lhsPtr === rhsPtr) {
				returnCdecl(cpu, returnStdcall, 0);
				return true;
			}
			let lhs = lhsPtr !== 0 ? mem.readCString(lhsPtr + 4, 512) : '';
			let rhs = rhsPtr !== 0 ? mem.readCString(rhsPtr + 4, 512) : '';
			if (lhs.startsWith('.')) lhs = lhs.slice(1);
			if (rhs.startsWith('.')) rhs = rhs.slice(1);
			const cmp = lhs < rhs ? -1 : lhs > rhs ? 1 : 0;
			returnCdecl(cpu, returnStdcall, cmp >>> 0);
			return true;
		}
		case '__std_type_info_name': {
			const dataPtr = readArg(cpu, 0) >>> 0;
			if (dataPtr === 0) {
				returnCdecl(cpu, returnStdcall, 0);
				return true;
			}
			const undecorated = mem.readU32(dataPtr);
			if (undecorated !== 0) {
				returnCdecl(cpu, returnStdcall, undecorated);
				return true;
			}
			const firstByte = mem.readU8(dataPtr + 4);
			returnCdecl(cpu, returnStdcall, firstByte === 0x2e ? (dataPtr + 5) >>> 0 : (dataPtr + 4) >>> 0);
			return true;
		}
		case '__std_type_info_hash': {
			const dataPtr = readArg(cpu, 0) >>> 0;
			if (dataPtr === 0) {
				returnCdecl(cpu, returnStdcall, 0);
				return true;
			}
			let name = mem.readCString(dataPtr + 4, 512);
			if (name.startsWith('.')) name = name.slice(1);
			returnCdecl(cpu, returnStdcall, fnv1a32(name));
			return true;
		}
		case '__current_exception': {
			if (crt.currentExceptionSlot === 0) {
				crt.currentExceptionSlot = mem.heapAlloc(4, true);
				mem.writeU32(crt.currentExceptionSlot, crt.lastThrownException);
			}
			returnCdecl(cpu, returnStdcall, crt.currentExceptionSlot);
			return true;
		}
		case '__current_exception_context': {
			if (crt.currentExceptionContextSlot === 0) {
				crt.currentExceptionContextSlot = mem.heapAlloc(4, true);
			}
			returnCdecl(cpu, returnStdcall, crt.currentExceptionContextSlot);
			return true;
		}
		case '__uncaught_exceptions':
		case '__uncaught_exception': {
			returnCdecl(cpu, returnStdcall, crt.uncaughtExceptions >>> 0);
			return true;
		}
		case '_purecall': {
			crt.recordException(E_FAIL, '_purecall', 'Pure virtual function call');
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case '__vcrt_InitializeCriticalSectionEx': {
			const csPtr = readArg(cpu, 0) >>> 0;
			if (csPtr !== 0) mem.zero(csPtr, 24);
			returnStdcall(cpu, 1, 3);
			return true;
		}
		case '__vcrt_GetModuleHandleW': {
			const namePtr = readArg(cpu, 0) >>> 0;
			returnStdcall(cpu, namePtr === 0 ? 0x0040_0000 : crt.allocModuleHandle(), 1);
			return true;
		}
		case '__vcrt_LoadLibraryExW': {
			returnStdcall(cpu, crt.allocModuleHandle(), 3);
			return true;
		}
		case '__vcrt_FlsAlloc':
		case '__vcrt_FlsFree':
		case '__vcrt_FlsSetValue': {
			returnStdcall(cpu, 1, fn === '__vcrt_FlsSetValue' ? 2 : 1);
			return true;
		}
		case '__vcrt_FlsGetValue': {
			returnStdcall(cpu, 0, 1);
			return true;
		}
		case '__telemetry_main_invoke_trigger':
		case '__telemetry_main_return_trigger': {
			returnStdcall(cpu, 0, 1);
			return true;
		}
		default:
			return false;
	}
}

// ============================================================================
// 3. msvcp140_app.dll / msvcp140.dll / msvcp140_1.dll / msvcp140_2.dll /
//    msvcp140_atomic_wait.dll
// ============================================================================

function dispatchMsvcp(
	rawFn: string,
	cpu: X86Cpu,
	mem: GuestMemory,
	readArg: UwpReadArgFn,
	returnStdcall: UwpReturnStdcallFn,
	host: UwpCrtHostView,
): boolean {
	const normalized = normalizeCppSymbol(rawFn);
	// Strip leading std:: so both std::_Xout_of_range and _Xout_of_range match cleanly.
	const fn = normalized.startsWith('std::') ? normalized.slice(5) : normalized;
	const { crt } = host;

	switch (fn) {
		// ---- C++ Standard Library Error Throwers ----
		case '_Xout_of_range':
		case '_Xlength_error':
		case '_Xbad_alloc':
		case '_Xbad_function_call':
		case '_Xinvalid_argument':
		case '_Xoverflow_error':
		case '_Xruntime_error': {
			const msgPtr = readArg(cpu, 0) >>> 0;
			const msg =
				fn !== '_Xbad_alloc' && fn !== '_Xbad_function_call' && msgPtr !== 0
					? mem.readCString(msgPtr, 1024)
					: fn;
			const hr =
				fn === '_Xbad_alloc'
					? E_OUTOFMEMORY
					: fn === '_Xout_of_range'
						? E_BOUNDS
						: fn === '_Xinvalid_argument'
							? E_INVALIDARG
							: E_FAIL;
			crt.recordException(hr, fn, msg);
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}

		// ---- Mutex (_Mtx_*) ----
		case '_Mtx_init_in_situ': {
			const mtx = readArg(cpu, 0) >>> 0;
			const type = readArg(cpu, 1) >>> 0;
			if (mtx !== 0) {
				crt.mutexLocks.set(mtx, { lockCount: 0, ownerTid: 0, type });
				mem.writeU32(mtx, type);
			}
			returnCdecl(cpu, returnStdcall, THRD_SUCCESS);
			return true;
		}
		case '_Mtx_init': {
			const outMtxPtr = readArg(cpu, 0) >>> 0;
			const type = readArg(cpu, 1) >>> 0;
			const mtx = mem.heapAlloc(48, true);
			crt.mutexLocks.set(mtx, { lockCount: 0, ownerTid: 0, type });
			if (outMtxPtr !== 0) mem.writeU32(outMtxPtr, mtx);
			returnCdecl(cpu, returnStdcall, THRD_SUCCESS);
			return true;
		}
		case '_Mtx_destroy_in_situ': {
			const mtx = readArg(cpu, 0) >>> 0;
			if (mtx !== 0) crt.mutexLocks.delete(mtx);
			returnCdecl(cpu, returnStdcall, THRD_SUCCESS);
			return true;
		}
		case '_Mtx_destroy': {
			const mtx = readArg(cpu, 0) >>> 0;
			if (mtx !== 0) {
				crt.mutexLocks.delete(mtx);
				mem.heapFree(mtx);
			}
			returnCdecl(cpu, returnStdcall, THRD_SUCCESS);
			return true;
		}
		case '_Mtx_lock': {
			const mtx = readArg(cpu, 0) >>> 0;
			if (mtx !== 0) {
				const st = crt.mutexLocks.get(mtx) ?? { lockCount: 0, ownerTid: 0, type: 0 };
				st.lockCount++;
				st.ownerTid = crt.threadId;
				crt.mutexLocks.set(mtx, st);
			}
			returnCdecl(cpu, returnStdcall, THRD_SUCCESS);
			return true;
		}
		case '_Mtx_trylock': {
			const mtx = readArg(cpu, 0) >>> 0;
			if (mtx === 0) {
				returnCdecl(cpu, returnStdcall, THRD_BUSY);
				return true;
			}
			const st = crt.mutexLocks.get(mtx) ?? { lockCount: 0, ownerTid: 0, type: 0 };
			const isRecursive = (st.type & 0x100) !== 0;
			if (st.lockCount === 0 || (isRecursive && st.ownerTid === crt.threadId)) {
				st.lockCount++;
				st.ownerTid = crt.threadId;
				crt.mutexLocks.set(mtx, st);
				returnCdecl(cpu, returnStdcall, THRD_SUCCESS);
			} else {
				returnCdecl(cpu, returnStdcall, THRD_BUSY);
			}
			return true;
		}
		case '_Mtx_unlock': {
			const mtx = readArg(cpu, 0) >>> 0;
			if (mtx !== 0) {
				const st = crt.mutexLocks.get(mtx);
				if (st) {
					st.lockCount = Math.max(0, st.lockCount - 1);
					if (st.lockCount === 0) st.ownerTid = 0;
				}
			}
			returnCdecl(cpu, returnStdcall, THRD_SUCCESS);
			return true;
		}
		case '_Mtx_current_owns': {
			const mtx = readArg(cpu, 0) >>> 0;
			const st = crt.mutexLocks.get(mtx);
			const owns = st && st.lockCount > 0 && st.ownerTid === crt.threadId ? 1 : 0;
			returnCdecl(cpu, returnStdcall, owns);
			return true;
		}

		// ---- Condition Variable (_Cnd_*) ----
		case '_Cnd_init_in_situ': {
			const cnd = readArg(cpu, 0) >>> 0;
			if (cnd !== 0) {
				crt.condVars.add(cnd);
				mem.writeU32(cnd, 0);
			}
			returnCdecl(cpu, returnStdcall, THRD_SUCCESS);
			return true;
		}
		case '_Cnd_init': {
			const outPtr = readArg(cpu, 0) >>> 0;
			const cnd = mem.heapAlloc(40, true);
			crt.condVars.add(cnd);
			if (outPtr !== 0) mem.writeU32(outPtr, cnd);
			returnCdecl(cpu, returnStdcall, THRD_SUCCESS);
			return true;
		}
		case '_Cnd_destroy_in_situ': {
			const cnd = readArg(cpu, 0) >>> 0;
			if (cnd !== 0) crt.condVars.delete(cnd);
			returnCdecl(cpu, returnStdcall, THRD_SUCCESS);
			return true;
		}
		case '_Cnd_destroy': {
			const cnd = readArg(cpu, 0) >>> 0;
			if (cnd !== 0) {
				crt.condVars.delete(cnd);
				mem.heapFree(cnd);
			}
			returnCdecl(cpu, returnStdcall, THRD_SUCCESS);
			return true;
		}
		case '_Cnd_wait':
		case '_Cnd_timedwait':
		case '_Cnd_signal':
		case '_Cnd_broadcast': {
			returnCdecl(cpu, returnStdcall, THRD_SUCCESS);
			return true;
		}

		// ---- Threading & Performance Counter ----
		case '_Thrd_id': {
			returnCdecl(cpu, returnStdcall, crt.threadId >>> 0);
			return true;
		}
		case '_Thrd_hardware_concurrency': {
			returnCdecl(cpu, returnStdcall, crt.hardwareConcurrency >>> 0);
			return true;
		}
		case '_Thrd_yield':
		case '_Thrd_sleep': {
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case '_Xtime_get_ticks': {
			const ticks = BigInt(Date.now()) * 10_000n;
			returnCdecl64(cpu, returnStdcall, ticks);
			return true;
		}
		case '_Query_perf_counter': {
			returnCdecl64(cpu, returnStdcall, crt.nextPerfCounter());
			return true;
		}
		case '_Query_perf_frequency': {
			returnCdecl64(cpu, returnStdcall, 10_000_000n);
			return true;
		}

		// ---- Error Maps ----
		case '_Syserror_map': {
			const errCode = readArg(cpu, 0) | 0;
			returnCdecl(cpu, returnStdcall, crt.getSyserrorStringPtr(mem, errCode));
			return true;
		}
		case '_Winerror_map': {
			const winErr = readArg(cpu, 0) | 0;
			returnCdecl(cpu, returnStdcall, (WIN_TO_POSIX_ERROR[winErr] ?? 0) >>> 0);
			return true;
		}
		case '_Winerror_message': {
			const winErr = readArg(cpu, 0) | 0;
			const buf = readArg(cpu, 1) >>> 0;
			const bufLen = readArg(cpu, 2) >>> 0;
			const posix = WIN_TO_POSIX_ERROR[winErr] ?? 0;
			const text = POSIX_ERROR_MESSAGES[posix] ?? `win32 error ${winErr}`;
			if (buf && bufLen > 0) {
				const written = mem.writeCString(buf, text, bufLen);
				returnCdecl(cpu, returnStdcall, written >>> 0);
			} else {
				returnCdecl(cpu, returnStdcall, 0);
			}
			return true;
		}

		// ---- C++20 Atomic Wait (msvcp140_atomic_wait.dll) ----
		case '__std_atomic_wait_direct': {
			returnStdcall(cpu, 1, 4);
			return true;
		}
		case '__std_atomic_notify_one_direct':
		case '__std_atomic_notify_all_direct': {
			returnStdcall(cpu, 0, 1);
			return true;
		}

		// ---- std::locale & std::ios_base Helpers ----
		case 'locale::_Getgloballocale':
		case 'locale::classic': {
			returnCdecl(cpu, returnStdcall, crt.getGlobalLocale(mem));
			return true;
		}
		case 'locale::_Init':
		case 'locale::facet::_Incref':
		case 'locale::facet::_Decref':
		case 'ios_base::_Init':
		case 'ios_base::Init::ctor':
		case 'ios_base::Init::dtor':
		case '_Locinfo::ctor':
		case '_Locinfo::dtor': {
			const self = readArg(cpu, 0) >>> 0;
			returnCdecl(cpu, returnStdcall, self);
			return true;
		}
		case 'uncaught_exceptions': {
			returnCdecl(cpu, returnStdcall, crt.uncaughtExceptions >>> 0);
			return true;
		}

		default: {
			// Broadly handle remaining std::locale::* and std::ios_base::* methods
			if (fn.startsWith('locale::') || fn.startsWith('ios_base::')) {
				const self = readArg(cpu, 0) >>> 0;
				returnCdecl(cpu, returnStdcall, self);
				return true;
			}
			return false;
		}
	}
}

// ============================================================================
// 4. concrt140_app.dll / concrt140.dll (Concurrency Runtime)
// ============================================================================

function dispatchConcrt(
	rawFn: string,
	cpu: X86Cpu,
	mem: GuestMemory,
	readArg: UwpReadArgFn,
	returnStdcall: UwpReturnStdcallFn,
	host: UwpCrtHostView,
): boolean {
	const fn = normalizeCppSymbol(rawFn);
	const { crt } = host;

	switch (fn) {
		// ---- Alloc / Free ----
		case 'Concurrency::Alloc':
		case 'Alloc': {
			const size = Math.max(1, readArg(cpu, 0) >>> 0);
			returnCdecl(cpu, returnStdcall, mem.heapAlloc(size, true));
			return true;
		}
		case 'Concurrency::Free':
		case 'Free': {
			const ptr = readArg(cpu, 0) >>> 0;
			if (ptr !== 0) mem.heapFree(ptr);
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}

		// ---- CurrentScheduler ----
		case 'Concurrency::details::CurrentScheduler::Get':
		case 'Concurrency::CurrentScheduler::Get':
		case 'Concurrency::details::_CurrentScheduler::_Get': {
			returnCdecl(cpu, returnStdcall, crt.getDefaultScheduler(mem));
			return true;
		}
		case 'Concurrency::details::CurrentScheduler::Id':
		case 'Concurrency::CurrentScheduler::Id':
		case 'Concurrency::details::_CurrentScheduler::_Id': {
			returnCdecl(cpu, returnStdcall, 1);
			return true;
		}
		case 'Concurrency::details::CurrentScheduler::GetNumberOfVirtualProcessors':
		case 'Concurrency::CurrentScheduler::GetNumberOfVirtualProcessors':
		case 'Concurrency::details::_CurrentScheduler::_GetNumberOfVirtualProcessors': {
			returnCdecl(cpu, returnStdcall, crt.hardwareConcurrency >>> 0);
			return true;
		}
		case 'Concurrency::details::CurrentScheduler::Create':
		case 'Concurrency::details::CurrentScheduler::Detach':
		case 'Concurrency::details::CurrentScheduler::ScheduleTask':
		case 'Concurrency::CurrentScheduler::Create':
		case 'Concurrency::CurrentScheduler::Detach':
		case 'Concurrency::CurrentScheduler::ScheduleTask': {
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}

		// ---- Context ----
		case 'Concurrency::Context::Yield':
		case 'Concurrency::Context::Block':
		case 'Concurrency::Context::Unblock':
		case 'Concurrency::wait': {
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case 'Concurrency::Context::Id':
		case 'Concurrency::Context::VirtualProcessorId': {
			returnCdecl(cpu, returnStdcall, 1);
			return true;
		}

		// ---- Concurrency::event ----
		case 'Concurrency::event::ctor': {
			const self = readArg(cpu, 0) >>> 0;
			if (self !== 0) {
				crt.concrtEvents.set(self, false);
				mem.writeU32(self, 0);
			}
			returnCdecl(cpu, returnStdcall, self);
			return true;
		}
		case 'Concurrency::event::dtor': {
			const self = readArg(cpu, 0) >>> 0;
			if (self !== 0) crt.concrtEvents.delete(self);
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case 'Concurrency::event::_Set':
		case 'Concurrency::event::set': {
			const self = readArg(cpu, 0) >>> 0;
			if (self !== 0) {
				crt.concrtEvents.set(self, true);
				mem.writeU32(self, 1);
			}
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case 'Concurrency::event::_Reset':
		case 'Concurrency::event::reset': {
			const self = readArg(cpu, 0) >>> 0;
			if (self !== 0) {
				crt.concrtEvents.set(self, false);
				mem.writeU32(self, 0);
			}
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case 'Concurrency::event::_Wait':
		case 'Concurrency::event::wait': {
			const self = readArg(cpu, 0) >>> 0;
			const timeout = readArg(cpu, 1) >>> 0;
			const signaled = crt.concrtEvents.get(self) ?? false;
			if (!signaled && timeout === 0) {
				returnCdecl(cpu, returnStdcall, COOPERATIVE_WAIT_TIMEOUT);
			} else {
				returnCdecl(cpu, returnStdcall, 0);
			}
			return true;
		}

		// ---- Concurrency::reader_writer_lock ----
		case 'Concurrency::reader_writer_lock::ctor': {
			const self = readArg(cpu, 0) >>> 0;
			if (self !== 0) {
				crt.concrtRwLocks.set(self, { writers: 0, readers: 0 });
				mem.writeU32(self, 0);
			}
			returnCdecl(cpu, returnStdcall, self);
			return true;
		}
		case 'Concurrency::reader_writer_lock::dtor': {
			const self = readArg(cpu, 0) >>> 0;
			if (self !== 0) crt.concrtRwLocks.delete(self);
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case 'Concurrency::reader_writer_lock::lock': {
			const self = readArg(cpu, 0) >>> 0;
			if (self !== 0) {
				const st = crt.concrtRwLocks.get(self) ?? { writers: 0, readers: 0 };
				st.writers++;
				crt.concrtRwLocks.set(self, st);
			}
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case 'Concurrency::reader_writer_lock::try_lock': {
			const self = readArg(cpu, 0) >>> 0;
			const st = crt.concrtRwLocks.get(self) ?? { writers: 0, readers: 0 };
			if (st.writers === 0 && st.readers === 0) {
				st.writers = 1;
				if (self !== 0) crt.concrtRwLocks.set(self, st);
				returnCdecl(cpu, returnStdcall, 1);
			} else {
				returnCdecl(cpu, returnStdcall, 0);
			}
			return true;
		}
		case 'Concurrency::reader_writer_lock::lock_read': {
			const self = readArg(cpu, 0) >>> 0;
			if (self !== 0) {
				const st = crt.concrtRwLocks.get(self) ?? { writers: 0, readers: 0 };
				st.readers++;
				crt.concrtRwLocks.set(self, st);
			}
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case 'Concurrency::reader_writer_lock::try_lock_read': {
			const self = readArg(cpu, 0) >>> 0;
			const st = crt.concrtRwLocks.get(self) ?? { writers: 0, readers: 0 };
			if (st.writers === 0) {
				st.readers++;
				if (self !== 0) crt.concrtRwLocks.set(self, st);
				returnCdecl(cpu, returnStdcall, 1);
			} else {
				returnCdecl(cpu, returnStdcall, 0);
			}
			return true;
		}
		case 'Concurrency::reader_writer_lock::unlock': {
			const self = readArg(cpu, 0) >>> 0;
			const st = crt.concrtRwLocks.get(self);
			if (st) {
				if (st.writers > 0) st.writers--;
				else if (st.readers > 0) st.readers--;
			}
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}

		// ---- Concurrency::critical_section ----
		case 'Concurrency::critical_section::ctor': {
			const self = readArg(cpu, 0) >>> 0;
			if (self !== 0) {
				crt.concrtCritSecs.set(self, 0);
				mem.writeU32(self, 0);
			}
			returnCdecl(cpu, returnStdcall, self);
			return true;
		}
		case 'Concurrency::critical_section::dtor': {
			const self = readArg(cpu, 0) >>> 0;
			if (self !== 0) crt.concrtCritSecs.delete(self);
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case 'Concurrency::critical_section::lock': {
			const self = readArg(cpu, 0) >>> 0;
			if (self !== 0) {
				crt.concrtCritSecs.set(self, (crt.concrtCritSecs.get(self) ?? 0) + 1);
			}
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case 'Concurrency::critical_section::try_lock': {
			const self = readArg(cpu, 0) >>> 0;
			const depth = crt.concrtCritSecs.get(self) ?? 0;
			if (depth === 0) {
				if (self !== 0) crt.concrtCritSecs.set(self, 1);
				returnCdecl(cpu, returnStdcall, 1);
			} else {
				returnCdecl(cpu, returnStdcall, 0);
			}
			return true;
		}
		case 'Concurrency::critical_section::unlock': {
			const self = readArg(cpu, 0) >>> 0;
			if (self !== 0) {
				crt.concrtCritSecs.set(self, Math.max(0, (crt.concrtCritSecs.get(self) ?? 1) - 1));
			}
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}

		default:
			return false;
	}
}

// ============================================================================
// 5. Universal CRT API-Set DLLs (api-ms-win-crt-*-l1-1-0.dll / ucrtbase.dll)
// ============================================================================

function dispatchUcrtApiSet(
	rawFn: string,
	cpu: X86Cpu,
	mem: GuestMemory,
	readArg: UwpReadArgFn,
	returnStdcall: UwpReturnStdcallFn,
	host: UwpCrtHostView,
): boolean {
	// UCRT private/app DLLs export _o_<name> wrappers (for example _o_malloc, _o_free, _o_sqrt).
	const fn = rawFn.startsWith('_o_') ? rawFn.slice(3) : rawFn;
	const { crt } = host;

	// Delegate memory/string intrinsics shared with vcruntime.
	if (
		fn === 'memcpy' ||
		fn === 'memmove' ||
		fn === 'memset' ||
		fn === 'memcmp' ||
		fn === 'memchr' ||
		fn === 'strchr' ||
		fn === 'strrchr' ||
		fn === 'strstr' ||
		fn === 'wcschr' ||
		fn === 'wcsrchr' ||
		fn === 'wcsstr'
	) {
		return dispatchVcruntime(fn, cpu, mem, readArg, returnStdcall, host);
	}

	switch (fn) {
		// ---- Runtime (api-ms-win-crt-runtime-l1-1-0.dll) ----
		case '_initterm':
		case '_initterm_e': {
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case '_configure_narrow_argv':
		case '_configure_wide_argv': {
			crt.ensureArgv(mem);
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case '_initialize_narrow_environment': {
			crt.ensureNarrowEnv(mem);
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case '_initialize_wide_environment': {
			crt.ensureWideEnv(mem);
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case '_get_initial_narrow_environment': {
			returnCdecl(cpu, returnStdcall, crt.ensureNarrowEnv(mem));
			return true;
		}
		case '_get_initial_wide_environment': {
			returnCdecl(cpu, returnStdcall, crt.ensureWideEnv(mem));
			return true;
		}
		case '__p___argc': {
			returnCdecl(cpu, returnStdcall, crt.getArgcSlot(mem));
			return true;
		}
		case '__p___argv': {
			returnCdecl(cpu, returnStdcall, crt.getArgvSlot(mem));
			return true;
		}
		case '__p___wargv': {
			returnCdecl(cpu, returnStdcall, crt.getWargvSlot(mem));
			return true;
		}
		case '_get_narrow_winmain_command_line': {
			returnCdecl(cpu, returnStdcall, crt.getNarrowCmdLine(mem));
			return true;
		}
		case '_get_wide_winmain_command_line': {
			returnCdecl(cpu, returnStdcall, crt.getWideCmdLine(mem));
			return true;
		}
		case '_initialize_onexit_table': {
			const tablePtr = readArg(cpu, 0) >>> 0;
			if (tablePtr === 0) {
				returnCdecl(cpu, returnStdcall, 0xffff_ffff);
				return true;
			}
			const sentinel = mem.heapAlloc(4, true);
			mem.writeU32(tablePtr, sentinel);
			mem.writeU32(tablePtr + 4, sentinel);
			mem.writeU32(tablePtr + 8, sentinel);
			crt.onexitTables.set(tablePtr, []);
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case '_register_onexit_function': {
			const tablePtr = readArg(cpu, 0) >>> 0;
			const fnPtr = readArg(cpu, 1) >>> 0;
			if (tablePtr === 0) {
				returnCdecl(cpu, returnStdcall, 0xffff_ffff);
				return true;
			}
			let list = crt.onexitTables.get(tablePtr);
			if (!list) {
				list = [];
				crt.onexitTables.set(tablePtr, list);
			}
			if (fnPtr !== 0) list.push(fnPtr);
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case '_execute_onexit_table': {
			const tablePtr = readArg(cpu, 0) >>> 0;
			if (tablePtr !== 0) {
				crt.onexitTables.delete(tablePtr);
				mem.writeU32(tablePtr, 0);
				mem.writeU32(tablePtr + 4, 0);
				mem.writeU32(tablePtr + 8, 0);
			}
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case '_crt_atexit':
		case '_crt_at_quick_exit':
		case 'atexit': {
			const fnPtr = readArg(cpu, 0) >>> 0;
			if (fnPtr !== 0) crt.defaultAtexit.push(fnPtr);
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case '_register_thread_local_exe_atexit_callback':
		case '_c_exit':
		case '_cexit':
		case '_exit':
		case 'exit':
		case 'quick_exit':
		case 'abort':
		case 'terminate':
		case '_invalid_parameter_noinfo':
		case '_invalid_parameter_noinfo_noreturn':
		case '_seh_filter_exe':
		case '_seh_filter_dll': {
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case '_set_app_type': {
			crt.setAppType(readArg(cpu, 0) | 0);
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case '__get_app_type': {
			returnCdecl(cpu, returnStdcall, crt.getAppType() >>> 0);
			return true;
		}
		case '__p__fmode': {
			returnCdecl(cpu, returnStdcall, crt.getFmodeSlot(mem));
			return true;
		}
		case '__p__commode': {
			returnCdecl(cpu, returnStdcall, crt.getCommodeSlot(mem));
			return true;
		}
		case '_errno': {
			returnCdecl(cpu, returnStdcall, crt.getErrnoSlot(mem));
			return true;
		}
		case '__doserrno': {
			returnCdecl(cpu, returnStdcall, crt.getDoserrnoSlot(mem));
			return true;
		}
		case '_set_errno': {
			mem.writeU32(crt.getErrnoSlot(mem), readArg(cpu, 0) >>> 0);
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case '_get_errno': {
			const outPtr = readArg(cpu, 0) >>> 0;
			if (outPtr !== 0) mem.writeU32(outPtr, mem.readU32(crt.getErrnoSlot(mem)));
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case '_set_new_mode': {
			returnCdecl(cpu, returnStdcall, crt.setNewMode(readArg(cpu, 0) | 0) >>> 0);
			return true;
		}
		case '_query_new_mode': {
			returnCdecl(cpu, returnStdcall, crt.getNewMode() >>> 0);
			return true;
		}
		case '_set_new_handler':
		case '_callnewh': {
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}

		// ---- Heap (api-ms-win-crt-heap-l1-1-0.dll) ----
		case 'malloc': {
			const size = Math.max(1, readArg(cpu, 0) >>> 0);
			returnCdecl(cpu, returnStdcall, mem.heapAlloc(size, false));
			return true;
		}
		case 'calloc': {
			const count = readArg(cpu, 0) >>> 0;
			const elemSize = readArg(cpu, 1) >>> 0;
			const total = Math.max(1, (count * elemSize) >>> 0);
			returnCdecl(cpu, returnStdcall, mem.heapAlloc(total, true));
			return true;
		}
		case 'realloc': {
			const ptr = readArg(cpu, 0) >>> 0;
			const size = Math.max(1, readArg(cpu, 1) >>> 0);
			const next = ptr !== 0 ? mem.heapRealloc(ptr, size, false) : mem.heapAlloc(size, false);
			returnCdecl(cpu, returnStdcall, next);
			return true;
		}
		case '_recalloc': {
			const ptr = readArg(cpu, 0) >>> 0;
			const count = readArg(cpu, 1) >>> 0;
			const elemSize = readArg(cpu, 2) >>> 0;
			const size = Math.max(1, (count * elemSize) >>> 0);
			const next = ptr !== 0 ? mem.heapRealloc(ptr, size, true) : mem.heapAlloc(size, true);
			returnCdecl(cpu, returnStdcall, next);
			return true;
		}
		case 'free':
		case '_aligned_free': {
			const ptr = readArg(cpu, 0) >>> 0;
			if (ptr !== 0) mem.heapFree(ptr);
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case '_msize': {
			const ptr = readArg(cpu, 0) >>> 0;
			returnCdecl(cpu, returnStdcall, ptr !== 0 ? mem.heapSize(ptr) >>> 0 : 0);
			return true;
		}
		case '_aligned_malloc': {
			const size = Math.max(1, readArg(cpu, 0) >>> 0);
			returnCdecl(cpu, returnStdcall, mem.heapAlloc(size, true));
			return true;
		}
		case '_aligned_realloc': {
			const ptr = readArg(cpu, 0) >>> 0;
			const size = Math.max(1, readArg(cpu, 1) >>> 0);
			const next = ptr !== 0 ? mem.heapRealloc(ptr, size, false) : mem.heapAlloc(size, false);
			returnCdecl(cpu, returnStdcall, next);
			return true;
		}

		// ---- String (api-ms-win-crt-string-l1-1-0.dll) ----
		case 'strlen': {
			const ptr = readArg(cpu, 0) >>> 0;
			returnCdecl(cpu, returnStdcall, ptr !== 0 ? mem.strlenFast(ptr) >>> 0 : 0);
			return true;
		}
		case 'strnlen': {
			const ptr = readArg(cpu, 0) >>> 0;
			const maxLen = readArg(cpu, 1) >>> 0;
			returnCdecl(cpu, returnStdcall, ptr !== 0 ? mem.strlenFast(ptr, maxLen) >>> 0 : 0);
			return true;
		}
		case 'wcslen': {
			const ptr = readArg(cpu, 0) >>> 0;
			returnCdecl(cpu, returnStdcall, ptr !== 0 ? mem.wcslenFast(ptr) >>> 0 : 0);
			return true;
		}
		case 'wcsnlen': {
			const ptr = readArg(cpu, 0) >>> 0;
			const maxChars = readArg(cpu, 1) >>> 0;
			returnCdecl(cpu, returnStdcall, ptr !== 0 ? mem.wcslenFast(ptr, maxChars) >>> 0 : 0);
			return true;
		}
		case 'strcmp':
		case '_stricmp': {
			const a = mem.readCString(readArg(cpu, 0) >>> 0, 65536);
			const b = mem.readCString(readArg(cpu, 1) >>> 0, 65536);
			const sa = fn === '_stricmp' ? a.toLowerCase() : a;
			const sb = fn === '_stricmp' ? b.toLowerCase() : b;
			const cmp = sa < sb ? -1 : sa > sb ? 1 : 0;
			returnCdecl(cpu, returnStdcall, cmp >>> 0);
			return true;
		}
		case 'strncmp':
		case '_strnicmp': {
			const n = readArg(cpu, 2) >>> 0;
			const a = mem.readCString(readArg(cpu, 0) >>> 0, n);
			const b = mem.readCString(readArg(cpu, 1) >>> 0, n);
			const sa = fn === '_strnicmp' ? a.toLowerCase() : a;
			const sb = fn === '_strnicmp' ? b.toLowerCase() : b;
			const cmp = sa < sb ? -1 : sa > sb ? 1 : 0;
			returnCdecl(cpu, returnStdcall, cmp >>> 0);
			return true;
		}
		case 'wcscmp':
		case '_wcsicmp': {
			const a = mem.readWString(readArg(cpu, 0) >>> 0, 65536);
			const b = mem.readWString(readArg(cpu, 1) >>> 0, 65536);
			const sa = fn === '_wcsicmp' ? a.toLowerCase() : a;
			const sb = fn === '_wcsicmp' ? b.toLowerCase() : b;
			const cmp = sa < sb ? -1 : sa > sb ? 1 : 0;
			returnCdecl(cpu, returnStdcall, cmp >>> 0);
			return true;
		}
		case 'wcsncmp':
		case '_wcsnicmp': {
			const n = readArg(cpu, 2) >>> 0;
			const a = mem.readWString(readArg(cpu, 0) >>> 0, n);
			const b = mem.readWString(readArg(cpu, 1) >>> 0, n);
			const sa = fn === '_wcsnicmp' ? a.toLowerCase() : a;
			const sb = fn === '_wcsnicmp' ? b.toLowerCase() : b;
			const cmp = sa < sb ? -1 : sa > sb ? 1 : 0;
			returnCdecl(cpu, returnStdcall, cmp >>> 0);
			return true;
		}
		case 'strcpy': {
			const dst = readArg(cpu, 0) >>> 0;
			const src = readArg(cpu, 1) >>> 0;
			if (dst && src) mem.writeCString(dst, mem.readCString(src, 65536));
			returnCdecl(cpu, returnStdcall, dst);
			return true;
		}
		case 'strcpy_s': {
			const dst = readArg(cpu, 0) >>> 0;
			const dstSize = readArg(cpu, 1) >>> 0;
			const src = readArg(cpu, 2) >>> 0;
			if (!dst || !src || dstSize === 0) {
				returnCdecl(cpu, returnStdcall, 22);
				return true;
			}
			mem.writeCString(dst, mem.readCString(src, dstSize), dstSize);
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case 'wcscpy': {
			const dst = readArg(cpu, 0) >>> 0;
			const src = readArg(cpu, 1) >>> 0;
			if (dst && src) mem.writeWString(dst, mem.readWString(src, 65536));
			returnCdecl(cpu, returnStdcall, dst);
			return true;
		}
		case 'wcscpy_s': {
			const dst = readArg(cpu, 0) >>> 0;
			const dstChars = readArg(cpu, 1) >>> 0;
			const src = readArg(cpu, 2) >>> 0;
			if (!dst || !src || dstChars === 0) {
				returnCdecl(cpu, returnStdcall, 22);
				return true;
			}
			mem.writeWString(dst, mem.readWString(src, dstChars), dstChars);
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case 'memcpy_s':
		case 'memmove_s': {
			const dst = readArg(cpu, 0) >>> 0;
			const dstSize = readArg(cpu, 1) >>> 0;
			const src = readArg(cpu, 2) >>> 0;
			const count = readArg(cpu, 3) >>> 0;
			if (!dst || !src || count > dstSize) {
				returnCdecl(cpu, returnStdcall, 22);
				return true;
			}
			memMoveSafe(mem, dst, src, count);
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case '_strdup': {
			const src = readArg(cpu, 0) >>> 0;
			if (!src) {
				returnCdecl(cpu, returnStdcall, 0);
				return true;
			}
			const s = mem.readCString(src, 65536);
			const copy = mem.heapAlloc(s.length + 1, true);
			mem.writeCString(copy, s);
			returnCdecl(cpu, returnStdcall, copy);
			return true;
		}
		case '_wcsdup': {
			const src = readArg(cpu, 0) >>> 0;
			if (!src) {
				returnCdecl(cpu, returnStdcall, 0);
				return true;
			}
			const s = mem.readWString(src, 65536);
			const copy = mem.heapAlloc((s.length + 1) * 2, true);
			mem.writeWString(copy, s);
			returnCdecl(cpu, returnStdcall, copy);
			return true;
		}
		case 'tolower':
		case 'towlower': {
			const c = readArg(cpu, 0) & 0xffff;
			returnCdecl(cpu, returnStdcall, c >= 0x41 && c <= 0x5a ? c + 32 : c);
			return true;
		}
		case 'toupper':
		case 'towupper': {
			const c = readArg(cpu, 0) & 0xffff;
			returnCdecl(cpu, returnStdcall, c >= 0x61 && c <= 0x7a ? c - 32 : c);
			return true;
		}

		// ---- Stdio (api-ms-win-crt-stdio-l1-1-0.dll) ----
		case '__acrt_iob_func': {
			const idx = readArg(cpu, 0) | 0;
			returnCdecl(cpu, returnStdcall, crt.getIobFilePtr(mem, idx));
			return true;
		}
		case 'fflush':
		case 'fclose':
		case 'ferror':
		case 'feof':
		case 'clearerr': {
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case 'puts': {
			const strPtr = readArg(cpu, 0) >>> 0;
			const text = strPtr !== 0 ? mem.readCString(strPtr, 4096) : '';
			crt.consoleOutput.push(text);
			crt.onConsoleWriteLine?.(text);
			returnCdecl(cpu, returnStdcall, text.length + 1);
			return true;
		}
		case '__stdio_common_vsprintf':
		case '__stdio_common_vsprintf_s':
		case '__stdio_common_vsnprintf_s': {
			// (options: u64 (2 dwords), buffer, bufferCount, format, locale, argList)
			const buf = readArg(cpu, 2) >>> 0;
			const bufCount = readArg(cpu, 3) >>> 0;
			const fmtPtr = readArg(cpu, 4) >>> 0;
			const fmt = fmtPtr !== 0 ? mem.readCString(fmtPtr, 4096) : '';
			if (buf !== 0 && bufCount > 0) {
				mem.writeCString(buf, fmt, bufCount);
			}
			returnCdecl(cpu, returnStdcall, fmt.length >>> 0);
			return true;
		}
		case '__stdio_common_vswprintf':
		case '__stdio_common_vswprintf_s':
		case '__stdio_common_vsnwprintf_s': {
			const buf = readArg(cpu, 2) >>> 0;
			const bufCount = readArg(cpu, 3) >>> 0;
			const fmtPtr = readArg(cpu, 4) >>> 0;
			const fmt = fmtPtr !== 0 ? mem.readWString(fmtPtr, 4096) : '';
			if (buf !== 0 && bufCount > 0) {
				mem.writeWString(buf, fmt, bufCount);
			}
			returnCdecl(cpu, returnStdcall, fmt.length >>> 0);
			return true;
		}
		case '__stdio_common_vfprintf':
		case '__stdio_common_vfwprintf': {
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}

		// ---- Math (api-ms-win-crt-math-l1-1-0.dll) ----
		case 'sin':
		case 'cos':
		case 'tan':
		case 'asin':
		case 'acos':
		case 'atan':
		case 'sinh':
		case 'cosh':
		case 'tanh':
		case 'sqrt':
		case 'exp':
		case 'log':
		case 'log10':
		case 'log2':
		case 'floor':
		case 'ceil':
		case 'fabs':
		case 'round':
		case 'trunc':
		case 'cbrt': {
			const x = mem.readF64((cpu.esp + 4) >>> 0);
			let r = x;
			if (fn === 'sin') r = Math.sin(x);
			else if (fn === 'cos') r = Math.cos(x);
			else if (fn === 'tan') r = Math.tan(x);
			else if (fn === 'asin') r = Math.asin(x);
			else if (fn === 'acos') r = Math.acos(x);
			else if (fn === 'atan') r = Math.atan(x);
			else if (fn === 'sinh') r = Math.sinh(x);
			else if (fn === 'cosh') r = Math.cosh(x);
			else if (fn === 'tanh') r = Math.tanh(x);
			else if (fn === 'sqrt') r = Math.sqrt(x);
			else if (fn === 'exp') r = Math.exp(x);
			else if (fn === 'log') r = Math.log(x);
			else if (fn === 'log10') r = Math.log10(x);
			else if (fn === 'log2') r = Math.log2(x);
			else if (fn === 'floor') r = Math.floor(x);
			else if (fn === 'ceil') r = Math.ceil(x);
			else if (fn === 'fabs') r = Math.abs(x);
			else if (fn === 'round') r = Math.round(x);
			else if (fn === 'trunc') r = Math.trunc(x);
			else if (fn === 'cbrt') r = Math.cbrt(x);
			returnDouble(cpu, returnStdcall, r);
			return true;
		}
		case 'pow':
		case 'atan2':
		case 'fmod':
		case 'hypot':
		case 'copysign': {
			const a = mem.readF64((cpu.esp + 4) >>> 0);
			const b = mem.readF64((cpu.esp + 12) >>> 0);
			let r = 0;
			if (fn === 'pow') r = Math.pow(a, b);
			else if (fn === 'atan2') r = Math.atan2(a, b);
			else if (fn === 'fmod') r = a % b;
			else if (fn === 'hypot') r = Math.hypot(a, b);
			else if (fn === 'copysign') r = b < 0 || Object.is(b, -0) ? -Math.abs(a) : Math.abs(a);
			returnDouble(cpu, returnStdcall, r);
			return true;
		}
		case '_isnan': {
			const x = mem.readF64((cpu.esp + 4) >>> 0);
			returnCdecl(cpu, returnStdcall, Number.isNaN(x) ? 1 : 0);
			return true;
		}
		case '_finite': {
			const x = mem.readF64((cpu.esp + 4) >>> 0);
			returnCdecl(cpu, returnStdcall, Number.isFinite(x) ? 1 : 0);
			return true;
		}

		// ---- Convert (api-ms-win-crt-convert-l1-1-0.dll) ----
		case 'atoi':
		case 'atol': {
			const s = mem.readCString(readArg(cpu, 0) >>> 0, 256).trim();
			const val = parseInt(s, 10);
			returnCdecl(cpu, returnStdcall, (Number.isNaN(val) ? 0 : val) | 0);
			return true;
		}
		case '_wtoi':
		case '_wtol': {
			const s = mem.readWString(readArg(cpu, 0) >>> 0, 256).trim();
			const val = parseInt(s, 10);
			returnCdecl(cpu, returnStdcall, (Number.isNaN(val) ? 0 : val) | 0);
			return true;
		}
		case 'strtol':
		case 'strtoul': {
			const strPtr = readArg(cpu, 0) >>> 0;
			const endPtrOut = readArg(cpu, 1) >>> 0;
			const base = readArg(cpu, 2) | 0;
			const s = strPtr !== 0 ? mem.readCString(strPtr, 256) : '';
			const trimmed = s.trimStart();
			const leadSpaces = s.length - trimmed.length;
			const radix = base === 0 ? (trimmed.startsWith('0x') || trimmed.startsWith('0X') ? 16 : 10) : base;
			const val = parseInt(trimmed, radix);
			if (endPtrOut !== 0) {
				mem.writeU32(endPtrOut, (strPtr + (Number.isNaN(val) ? 0 : leadSpaces + trimmed.length)) >>> 0);
			}
			returnCdecl(cpu, returnStdcall, Number.isNaN(val) ? 0 : val >>> 0);
			return true;
		}
		case 'wcstol':
		case 'wcstoul': {
			const strPtr = readArg(cpu, 0) >>> 0;
			const endPtrOut = readArg(cpu, 1) >>> 0;
			const base = readArg(cpu, 2) | 0;
			const s = strPtr !== 0 ? mem.readWString(strPtr, 256) : '';
			const trimmed = s.trimStart();
			const leadSpaces = s.length - trimmed.length;
			const radix = base === 0 ? (trimmed.startsWith('0x') || trimmed.startsWith('0X') ? 16 : 10) : base;
			const val = parseInt(trimmed, radix);
			if (endPtrOut !== 0) {
				mem.writeU32(endPtrOut, (strPtr + (Number.isNaN(val) ? 0 : (leadSpaces + trimmed.length) * 2)) >>> 0);
			}
			returnCdecl(cpu, returnStdcall, Number.isNaN(val) ? 0 : val >>> 0);
			return true;
		}
		case 'atof':
		case 'strtod': {
			const strPtr = readArg(cpu, 0) >>> 0;
			const s = strPtr !== 0 ? mem.readCString(strPtr, 256).trim() : '';
			const val = parseFloat(s);
			returnDouble(cpu, returnStdcall, Number.isNaN(val) ? 0 : val);
			return true;
		}
		case '_wtof':
		case 'wcstod': {
			const strPtr = readArg(cpu, 0) >>> 0;
			const s = strPtr !== 0 ? mem.readWString(strPtr, 256).trim() : '';
			const val = parseFloat(s);
			returnDouble(cpu, returnStdcall, Number.isNaN(val) ? 0 : val);
			return true;
		}

		// ---- Locale (api-ms-win-crt-locale-l1-1-0.dll) ----
		case 'setlocale': {
			const localePtr = readArg(cpu, 1) >>> 0;
			if (localePtr !== 0) {
				crt.setLocaleName(mem, mem.readCString(localePtr, 128));
			}
			returnCdecl(cpu, returnStdcall, crt.getLocaleNameA(mem));
			return true;
		}
		case '_wsetlocale': {
			const localePtr = readArg(cpu, 1) >>> 0;
			if (localePtr !== 0) {
				crt.setLocaleName(mem, mem.readWString(localePtr, 128));
			}
			returnCdecl(cpu, returnStdcall, crt.getLocaleNameW(mem));
			return true;
		}
		case '_configthreadlocale': {
			returnCdecl(cpu, returnStdcall, 2); // _DISABLE_PER_THREAD_LOCALE
			return true;
		}
		case '_create_locale': {
			returnCdecl(cpu, returnStdcall, crt.getGlobalLocale(mem));
			return true;
		}
		case '_free_locale': {
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case 'localeconv': {
			returnCdecl(cpu, returnStdcall, crt.getLocaleConvPtr(mem));
			return true;
		}
		case '___mb_cur_max_func': {
			returnCdecl(cpu, returnStdcall, 1);
			return true;
		}

		// ---- Time (api-ms-win-crt-time-l1-1-0.dll) ----
		case '_time64': {
			const outPtr = readArg(cpu, 0) >>> 0;
			const secs = BigInt(Math.floor(Date.now() / 1000));
			if (outPtr !== 0) mem.writeU64(outPtr, secs);
			returnCdecl64(cpu, returnStdcall, secs);
			return true;
		}
		case '_time32': {
			const outPtr = readArg(cpu, 0) >>> 0;
			const secs = Math.floor(Date.now() / 1000) >>> 0;
			if (outPtr !== 0) mem.writeU32(outPtr, secs);
			returnCdecl(cpu, returnStdcall, secs);
			return true;
		}
		case 'clock': {
			returnCdecl(cpu, returnStdcall, Math.floor(performance.now()) >>> 0);
			return true;
		}
		case '_gmtime64_s':
		case '_localtime64_s': {
			const tmPtr = readArg(cpu, 0) >>> 0;
			const timePtr = readArg(cpu, 1) >>> 0;
			if (!tmPtr || !timePtr) {
				returnCdecl(cpu, returnStdcall, 22);
				return true;
			}
			const secs = Number(mem.readI64(timePtr));
			const d = new Date(secs * 1000);
			const utc = fn === '_gmtime64_s';
			mem.writeU32(tmPtr + 0, utc ? d.getUTCSeconds() : d.getSeconds());
			mem.writeU32(tmPtr + 4, utc ? d.getUTCMinutes() : d.getMinutes());
			mem.writeU32(tmPtr + 8, utc ? d.getUTCHours() : d.getHours());
			mem.writeU32(tmPtr + 12, utc ? d.getUTCDate() : d.getDate());
			mem.writeU32(tmPtr + 16, utc ? d.getUTCMonth() : d.getMonth());
			mem.writeU32(tmPtr + 20, (utc ? d.getUTCFullYear() : d.getFullYear()) - 1900);
			mem.writeU32(tmPtr + 24, utc ? d.getUTCDay() : d.getDay());
			mem.writeU32(tmPtr + 28, 0);
			mem.writeU32(tmPtr + 32, 0);
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case '_tzset': {
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}

		// ---- Environment (api-ms-win-crt-environment-l1-1-0.dll) ----
		case 'getenv': {
			const namePtr = readArg(cpu, 0) >>> 0;
			const name = namePtr !== 0 ? mem.readCString(namePtr, 256) : '';
			const val = crt.env.get(name);
			returnCdecl(cpu, returnStdcall, val !== undefined ? mem.allocStaticStringA(val) : 0);
			return true;
		}
		case '_wgetenv': {
			const namePtr = readArg(cpu, 0) >>> 0;
			const name = namePtr !== 0 ? mem.readWString(namePtr, 256) : '';
			const val = crt.env.get(name);
			returnCdecl(cpu, returnStdcall, val !== undefined ? mem.allocStaticStringW(val) : 0);
			return true;
		}
		case '_putenv_s': {
			const name = mem.readCString(readArg(cpu, 0) >>> 0, 256);
			const val = mem.readCString(readArg(cpu, 1) >>> 0, 1024);
			if (name) crt.env.set(name, val);
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case '_wputenv_s': {
			const name = mem.readWString(readArg(cpu, 0) >>> 0, 256);
			const val = mem.readWString(readArg(cpu, 1) >>> 0, 1024);
			if (name) crt.env.set(name, val);
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case '_get_pgmptr': {
			const outPtr = readArg(cpu, 0) >>> 0;
			if (outPtr !== 0) mem.writeU32(outPtr, crt.getPgmptr(mem));
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case '_get_wpgmptr': {
			const outPtr = readArg(cpu, 0) >>> 0;
			if (outPtr !== 0) mem.writeU32(outPtr, crt.getWpgmptr(mem));
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case '__p__environ': {
			returnCdecl(cpu, returnStdcall, crt.getNarrowEnvSlot(mem));
			return true;
		}
		case '__p__wenviron': {
			returnCdecl(cpu, returnStdcall, crt.getWideEnvSlot(mem));
			return true;
		}

		// ---- Filesystem (api-ms-win-crt-filesystem-l1-1-0.dll) ----
		case '_access':
		case '_waccess':
		case '_access_s':
		case '_waccess_s':
		case '_mkdir':
		case '_wmkdir':
		case '_rmdir':
		case '_wrmdir':
		case '_unlink':
		case '_wunlink': {
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case '_getcwd': {
			const buf = readArg(cpu, 0) >>> 0;
			const maxLen = readArg(cpu, 1) >>> 0;
			const cwd = 'C:\\';
			const target = buf !== 0 ? buf : mem.heapAlloc(Math.max(maxLen, cwd.length + 1), true);
			mem.writeCString(target, cwd, maxLen || undefined);
			returnCdecl(cpu, returnStdcall, target);
			return true;
		}
		case '_wgetcwd': {
			const buf = readArg(cpu, 0) >>> 0;
			const maxChars = readArg(cpu, 1) >>> 0;
			const cwd = 'C:\\';
			const target = buf !== 0 ? buf : mem.heapAlloc(Math.max(maxChars, cwd.length + 1) * 2, true);
			mem.writeWString(target, cwd, maxChars || undefined);
			returnCdecl(cpu, returnStdcall, target);
			return true;
		}

		// ---- Utility & Process (api-ms-win-crt-utility-l1-1-0.dll / -process-) ----
		case 'rand': {
			returnCdecl(cpu, returnStdcall, crt.nextRand());
			return true;
		}
		case 'srand': {
			crt.setSeed(readArg(cpu, 0) >>> 0);
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case 'rand_s': {
			const outPtr = readArg(cpu, 0) >>> 0;
			if (!outPtr) {
				returnCdecl(cpu, returnStdcall, 22);
				return true;
			}
			const r = ((crt.nextRand() << 16) ^ crt.nextRand()) >>> 0;
			mem.writeU32(outPtr, r);
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}
		case 'abs':
		case 'labs': {
			const v = readArg(cpu, 0) | 0;
			returnCdecl(cpu, returnStdcall, Math.abs(v) >>> 0);
			return true;
		}
		case '_rotl': {
			const val = readArg(cpu, 0) >>> 0;
			const shift = readArg(cpu, 1) & 31;
			const res = ((val << shift) | (val >>> (32 - shift))) >>> 0;
			returnCdecl(cpu, returnStdcall, res);
			return true;
		}
		case '_rotr': {
			const val = readArg(cpu, 0) >>> 0;
			const shift = readArg(cpu, 1) & 31;
			const res = ((val >>> shift) | (val << (32 - shift))) >>> 0;
			returnCdecl(cpu, returnStdcall, res);
			return true;
		}
		case '_getpid': {
			returnCdecl(cpu, returnStdcall, crt.processId >>> 0);
			return true;
		}
		case '_kbhit': {
			returnCdecl(cpu, returnStdcall, 0);
			return true;
		}

		default:
			return false;
	}
}

export function isUwpCrtDll(dll: string): boolean {
	const d = dll.toLowerCase();
	return (
		VCCORLIB_DLLS.has(d) ||
		VCRUNTIME_DLLS.has(d) ||
		MSVCP_DLLS.has(d) ||
		CONCRT_DLLS.has(d) ||
		UCRTBASE_DLLS.has(d) ||
		d.startsWith('api-ms-win-crt-')
	);
}

export function tryDispatchUwpCrtDll(
	dll: string,
	fn: string,
	cpu: X86Cpu,
	mem: GuestMemory,
	readArg: UwpReadArgFn,
	returnStdcall: UwpReturnStdcallFn,
	host: UwpCrtHostView,
): boolean {
	const d = dll.toLowerCase();

	if (VCCORLIB_DLLS.has(d)) {
		return dispatchVccorlib(fn, cpu, mem, readArg, returnStdcall, host);
	}
	if (VCRUNTIME_DLLS.has(d)) {
		return dispatchVcruntime(fn, cpu, mem, readArg, returnStdcall, host);
	}
	if (MSVCP_DLLS.has(d)) {
		return dispatchMsvcp(fn, cpu, mem, readArg, returnStdcall, host);
	}
	if (CONCRT_DLLS.has(d)) {
		return dispatchConcrt(fn, cpu, mem, readArg, returnStdcall, host);
	}
	if (UCRTBASE_DLLS.has(d) || d.startsWith('api-ms-win-crt-')) {
		return dispatchUcrtApiSet(fn, cpu, mem, readArg, returnStdcall, host);
	}
	return false;
}
