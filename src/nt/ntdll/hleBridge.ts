// Guest-memory marshalling between the x86 Win32 HLE and the ported ntdll layers:
// Nt*/Zw* executive calls (syscalls.ts), Ldr* loader calls and NTDLL CRT leaf
// functions (ldrCrt.ts). The ported tables take host values (strings, objects,
// bigints); this file reads stdcall/cdecl arguments out of guest memory, calls
// them, and writes OUT parameters back with the x86 (PE32) structure layouts.

import type { NtdllMemoryView } from './rtl';
import {
	NtdllSyscallTable,
	NtdllStatus,
	normalizeNtSyscallName,
	unixMsToFileTime,
	type NtObjectAttributesInput,
	type NtdllSyscallTableOptions,
} from './syscalls';
import { NtdllCrt, NtdllLoader, type LdrCrtMemory, type LdrRegisterModuleInput } from './ldrCrt';

export interface NtdllBridgeResult {
	returnValue: number;
	stackBytes: number;
	edx?: number;
	ecx?: number;
	ebx?: number;
}

export type NtdllBridgeMemory = NtdllMemoryView &
	LdrCrtMemory & {
		isMapped?(addr: number, size?: number): boolean;
	};

export interface NtdllBridgeModule {
	base: number;
	size: number;
}

export interface NtdllBridgeHost {
	// shared kernel state, so file paths and the object namespace match the rest of the HLE
	syscallOptions?: () => NtdllSyscallTableOptions;
	pebAddress?: number;
	tebAddress?: number;
	cwdPosix?: () => string | null;
	// module hooks mirror kernel32 LoadLibrary / GetModuleHandle / GetProcAddress
	loadModule?: (name: string) => Promise<NtdllBridgeModule | null>;
	findModule?: (name: string) => NtdllBridgeModule | null;
	moduleName?: (base: number) => string | null;
	getProcAddress?: (base: number, nameOrOrdinal: string | number) => number;
}

// handles created by the ported syscall table live in their own guest range so
// they never collide with kernel32, NtKernel file handles or other HLE pools
// (0x69xx, 0x62xx and 0x64xx are taken by bulkApiCompat, modernWin32Dlls and winSecurityDlls)
export const NTDLL_BRIDGE_HANDLE_BASE = 0x6a00_0000;
const HANDLE_RANGE_MASK = 0xff00_0000;
const CURRENT_PROCESS = 0xffff_ffff;
const CURRENT_THREAD = 0xffff_fffe;

const STATUS_ACCESS_VIOLATION = 0xc000_0005;
const STATUS_DLL_NOT_FOUND = 0xc000_0135;
const STATUS_PROCEDURE_NOT_FOUND = 0xc000_007a;
const STATUS_ORDINAL_NOT_FOUND = 0xc000_0138;
const STATUS_INVALID_PARAMETER = 0xc000_000d;
const PSEUDO_MODULE_SIZE = 0x0001_0000;

function ntSuccess(status: number): boolean {
	return status >>> 0 < 0x8000_0000;
}

// Nt*/Zw* names this bridge marshals; everything else stays with the existing fallbacks
const BRIDGED_SYSCALLS = new Set<string>([
	'NtQuerySystemTime',
	'NtYieldExecution',
	'NtQueryInformationProcess',
	'NtSetInformationProcess',
	'NtQueryInformationThread',
	'NtSetInformationThread',
	'NtOpenThreadToken',
	'NtQueryAttributesFile',
	'NtQueryFullAttributesFile',
	'NtDeleteFile',
	'NtCreateEvent',
	'NtOpenEvent',
	'NtSetEvent',
	'NtResetEvent',
	'NtPulseEvent',
	'NtClearEvent',
	'NtQueryEvent',
	'NtCreateMutant',
	'NtOpenMutant',
	'NtReleaseMutant',
	'NtCreateSemaphore',
	'NtOpenSemaphore',
	'NtReleaseSemaphore',
	'NtCreateTimer',
	'NtSetTimer',
	'NtCancelTimer',
	'NtWaitForSingleObject',
	'NtWaitForMultipleObjects',
	'NtSignalAndWaitForSingleObject',
	'CsrGetProcessId',
]);

const BRIDGED_LDR = new Set<string>([
	'LdrLoadDll',
	'LdrUnloadDll',
	'LdrGetDllHandle',
	'LdrGetDllHandleEx',
	'LdrGetProcedureAddress',
	'LdrGetProcedureAddressEx',
	'LdrAddRefDll',
	'LdrDisableThreadCalloutsForDll',
	'LdrRegisterDllNotification',
	'LdrUnregisterDllNotification',
	'LdrShutdownProcess',
	'LdrShutdownThread',
]);

// cdecl CRT leaf functions with fixed scalar arguments; qsort/bsearch need guest
// callbacks and swprintf needs va_list decoding, so they are left out
const CRT_UNARY = new Set<string>([
	'tolower',
	'toupper',
	'towlower',
	'towupper',
	'isdigit',
	'isxdigit',
	'isalpha',
	'isalnum',
	'isspace',
	'atol',
	'atoi',
]);
const CRT_BINARY = new Set<string>(['strnlen', 'wcsnlen']);

export function isNtdllBridgeName(fn: string): boolean {
	return (
		BRIDGED_SYSCALLS.has(normalizeNtSyscallName(fn)) ||
		BRIDGED_LDR.has(fn) ||
		CRT_UNARY.has(fn) ||
		CRT_BINARY.has(fn) ||
		fn === '_alldvrm' ||
		fn === '_aulldvrm'
	);
}

export function toBridgeHandle(handle: number): number {
	return (NTDLL_BRIDGE_HANDLE_BASE + (handle & 0x00ff_ffff)) >>> 0;
}

export function fromBridgeHandle(guest: number): number | null {
	const g = guest >>> 0;
	if ((g & HANDLE_RANGE_MASK) !== NTDLL_BRIDGE_HANDLE_BASE) return null;
	return g & 0x00ff_ffff;
}

function stripNtPrefix(path: string): string {
	return path.replace(/^\\(\?\?|DosDevices|GLOBAL\?\?)\\/i, '');
}

export class NtdllHleBridge {
	private readonly mem: NtdllBridgeMemory;
	private readonly host: NtdllBridgeHost;
	private syscallTable: NtdllSyscallTable | null = null;
	private ldr: NtdllLoader | null = null;
	private crtImpl: NtdllCrt | null = null;
	private pendingModule: LdrRegisterModuleInput | null = null;

	constructor(mem: NtdllBridgeMemory, host: NtdllBridgeHost = {}) {
		this.mem = mem;
		this.host = host;
	}

	// built on first use so apps that never touch these calls pay nothing
	get syscalls(): NtdllSyscallTable {
		if (this.syscallTable) return this.syscallTable;
		const opts = this.host.syscallOptions?.() ?? {};
		const table = new NtdllSyscallTable(opts);
		const proc = table.getProcessState();
		if (proc && this.host.pebAddress !== undefined) proc.pebAddress = this.host.pebAddress >>> 0;
		const thread = table.getThreadState();
		if (thread && this.host.tebAddress !== undefined) thread.tebAddress = this.host.tebAddress >>> 0;
		this.syscallTable = table;
		return table;
	}

	get loader(): NtdllLoader {
		if (this.ldr) return this.ldr;
		this.ldr = new NtdllLoader({
			memory: this.mem,
			// only ever answers with a module the HLE already resolved, so the
			// loader never falls through to a PeStubRegistry image the HLE cannot run
			onResolveModule: () => this.pendingModule,
		});
		return this.ldr;
	}

	get crt(): NtdllCrt {
		if (!this.crtImpl) this.crtImpl = new NtdllCrt(this.mem);
		return this.crtImpl;
	}

	// releases a bridged handle; returns false when the handle is not ours
	async closeHandle(guest: number): Promise<boolean> {
		const h = fromBridgeHandle(guest);
		if (h === null || !this.syscallTable) return false;
		await this.syscallTable.NtClose(h);
		return true;
	}

	async tryDispatch(fn: string, args: readonly number[]): Promise<NtdllBridgeResult | null> {
		if (CRT_UNARY.has(fn) || CRT_BINARY.has(fn) || fn === '_alldvrm' || fn === '_aulldvrm') {
			return this.dispatchCrt(fn, args);
		}
		if (BRIDGED_LDR.has(fn)) return this.dispatchLdr(fn, args);
		const nt = normalizeNtSyscallName(fn);
		if (BRIDGED_SYSCALLS.has(nt)) return this.dispatchSyscall(nt, args);
		return null;
	}

	// =========================================================================
	// guest memory helpers
	// =========================================================================
	private ok(returnValue: number, argCount: number): NtdllBridgeResult {
		return { returnValue: returnValue >>> 0, stackBytes: argCount * 4 };
	}

	private writable(addr: number, size: number): boolean {
		if (addr === 0) return false;
		return this.mem.isMapped ? this.mem.isMapped(addr >>> 0, size) : true;
	}

	private writeU32Opt(addr: number, value: number): void {
		if (this.writable(addr, 4)) this.mem.writeU32(addr >>> 0, value >>> 0);
	}

	private readCountedString(ptr: number, wide: boolean): string | null {
		if (ptr === 0 || !this.writable(ptr, 8)) return null;
		const len = this.mem.readU16(ptr);
		const buf = this.mem.readU32(ptr + 4);
		if (len === 0 || buf === 0) return '';
		const bytes = this.mem.readBytes(buf, len);
		if (!wide) {
			let s = '';
			for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
			return s;
		}
		let s = '';
		for (let i = 0; i + 1 < bytes.length; i += 2) s += String.fromCharCode(bytes[i] | (bytes[i + 1] << 8));
		return s;
	}

	// OBJECT_ATTRIBUTES (x86): Length, RootDirectory, ObjectName, Attributes, SD, SQOS
	private readObjectAttributes(ptr: number): { name: string | null; root: number; attributes: number } | null {
		if (ptr === 0) return { name: null, root: 0, attributes: 0 };
		if (!this.writable(ptr, 24)) return null;
		const root = this.mem.readU32(ptr + 4);
		const namePtr = this.mem.readU32(ptr + 8);
		const attributes = this.mem.readU32(ptr + 12);
		const name = namePtr !== 0 ? this.readCountedString(namePtr, true) : null;
		return { name, root, attributes };
	}

	// a RootDirectory we do not own is almost always the BaseNamedObjects
	// directory kernel32 hands out, so names are rooted there
	private objectInput(ptr: number): NtObjectAttributesInput | undefined | null {
		const oa = this.readObjectAttributes(ptr);
		if (oa === null) return null;
		if (!oa.name) return undefined;
		if (oa.root !== 0) {
			const own = fromBridgeHandle(oa.root);
			if (own !== null) return { objectName: oa.name, rootDirectory: own, attributes: oa.attributes };
			return { objectName: `\\BaseNamedObjects\\${oa.name}`, attributes: oa.attributes };
		}
		return { objectName: oa.name, attributes: oa.attributes };
	}

	private filePath(ptr: number): string | null {
		const oa = this.readObjectAttributes(ptr);
		if (oa === null || !oa.name) return null;

		// relative opens need the NtKernel file handle namespace, which this table does not share
		if (oa.root !== 0) return null;
		return stripNtPrefix(oa.name);
	}

	private timeoutMs(ptr: number): number | undefined {
		if (ptr === 0 || !this.writable(ptr, 8)) return undefined;
		const raw = BigInt.asIntN(64, this.mem.readU64(ptr));
		if (raw < 0n) return Number(-raw) / 10_000;
		const now = unixMsToFileTime(Date.now());
		return raw > now ? Number(raw - now) / 10_000 : 0;
	}

	private writeHandleOut(pHandle: number, status: number, handle: number): void {
		if (ntSuccess(status)) this.writeU32Opt(pHandle, toBridgeHandle(handle));
	}

	private writeInfo(
		buf: number,
		len: number,
		retLen: number,
		need: number,
		fill: (addr: number) => void,
	): number {
		this.writeU32Opt(retLen, need);
		if (len < need) return NtdllStatus.STATUS_INFO_LENGTH_MISMATCH;
		if (!this.writable(buf, need)) return STATUS_ACCESS_VIOLATION;
		fill(buf >>> 0);
		return NtdllStatus.STATUS_SUCCESS;
	}

	// =========================================================================
	// Nt* executive calls (syscalls.ts)
	// =========================================================================
	private async dispatchSyscall(fn: string, args: readonly number[]): Promise<NtdllBridgeResult | null> {
		const a = (i: number): number => (args[i] ?? 0) >>> 0;
		const t = this.syscalls;
		const cwd = this.host.cwdPosix?.();
		if (cwd) t.cwdPosix = cwd;

		switch (fn) {
			case 'NtQuerySystemTime': {
				if (!this.writable(a(0), 8)) return this.ok(STATUS_ACCESS_VIOLATION, 1);
				const res = t.NtQuerySystemTime();
				this.mem.writeU64(a(0), res.systemTime);
				return this.ok(res.status, 1);
			}
			case 'NtYieldExecution':
				return this.ok(t.NtYieldExecution(), 0);
			case 'CsrGetProcessId':
				return this.ok(t.CsrGetProcessId(), 0);

			case 'NtQueryInformationProcess': {
				if (a(0) !== CURRENT_PROCESS) return null;
				const res = t.NtQueryInformationProcess(-1, a(1) as never);
				if (!ntSuccess(res.status) || !res.info) return this.ok(res.status, 5);
				const info = res.info;
				const u = (k: string): number => Number(info[k] ?? 0) >>> 0;
				switch (a(1)) {
					case 0:
						return this.ok(
							this.writeInfo(a(2), a(3), a(4), 24, (p) => {
								this.mem.writeU32(p, u('exitStatus'));
								this.mem.writeU32(p + 4, u('pebBaseAddress'));
								this.mem.writeU32(p + 8, u('affinityMask'));
								this.mem.writeU32(p + 12, u('basePriority'));
								this.mem.writeU32(p + 16, u('uniqueProcessId'));
								this.mem.writeU32(p + 20, u('inheritedFromUniqueProcessId'));
							}),
							5,
						);
					case 27: {
						// UNICODE_STRING header followed by its buffer, as the kernel returns it
						const name = String(info.imageFileName ?? '');
						const need = 8 + (name.length + 1) * 2;
						return this.ok(
							this.writeInfo(a(2), a(3), a(4), need, (p) => {
								this.mem.writeU16(p, name.length * 2);
								this.mem.writeU16(p + 2, (name.length + 1) * 2);
								this.mem.writeU32(p + 4, p + 8);
								this.mem.writeWString(p + 8, name, name.length + 1);
							}),
							5,
						);
					}
					default: {
						const key = Object.keys(info)[0];
						return this.ok(this.writeInfo(a(2), a(3), a(4), 4, (p) => this.mem.writeU32(p, u(key))), 5);
					}
				}
			}

			case 'NtSetInformationProcess': {
				if (a(0) !== CURRENT_PROCESS) return null;
				const cls = a(1);
				const buf = a(2);
				if (!this.writable(buf, Math.max(1, Math.min(4, a(3))))) return this.ok(STATUS_ACCESS_VIOLATION, 4);
				let info: Record<string, unknown> = {};
				if (cls === 14) info = { basePriority: this.mem.readU32(buf) | 0 };
				// PROCESS_PRIORITY_CLASS { BOOLEAN Foreground; UCHAR PriorityClass; }
				else if (cls === 18) info = { priorityClass: this.mem.readU8(buf + 1) };
				else if (cls === 12) info = { hardErrorMode: this.mem.readU32(buf) };
				else if (cls === 29) info = { breakOnTermination: this.mem.readU32(buf) !== 0 };
				return this.ok(t.NtSetInformationProcess(-1, cls as never, info), 4);
			}

			case 'NtQueryInformationThread': {
				if (a(0) !== CURRENT_THREAD) return null;
				const res = t.NtQueryInformationThread(-2, a(1) as never);
				if (!ntSuccess(res.status) || !res.info) return this.ok(res.status, 5);
				const info = res.info;
				const u = (k: string): number => Number(info[k] ?? 0) >>> 0;
				switch (a(1)) {
					case 0: {
						const cid = (info.clientId ?? {}) as { uniqueProcess?: number; uniqueThread?: number };
						return this.ok(
							this.writeInfo(a(2), a(3), a(4), 28, (p) => {
								this.mem.writeU32(p, u('exitStatus'));
								this.mem.writeU32(p + 4, u('tebBaseAddress'));
								this.mem.writeU32(p + 8, (cid.uniqueProcess ?? 0) >>> 0);
								this.mem.writeU32(p + 12, (cid.uniqueThread ?? 0) >>> 0);
								this.mem.writeU32(p + 16, u('affinityMask'));
								this.mem.writeU32(p + 20, u('priority'));
								this.mem.writeU32(p + 24, u('basePriority'));
							}),
							5,
						);
					}
					case 1:
						return this.ok(
							this.writeInfo(a(2), a(3), a(4), 32, (p) => {
								const big = (k: string): bigint => BigInt((info[k] as bigint | number | undefined) ?? 0n);
								this.mem.writeU64(p, big('creationTime'));
								this.mem.writeU64(p + 8, big('exitTime'));
								this.mem.writeU64(p + 16, big('kernelTime'));
								this.mem.writeU64(p + 24, big('userTime'));
							}),
							5,
						);
					case 17:
						return this.ok(
							this.writeInfo(a(2), a(3), a(4), 1, (p) => this.mem.writeU8(p, info.hideFromDebugger ? 1 : 0)),
							5,
						);
					case 16:
						return this.ok(
							this.writeInfo(a(2), a(3), a(4), 4, (p) => this.mem.writeU32(p, info.isIoPending ? 1 : 0)),
							5,
						);
					default: {
						const key = Object.keys(info)[0];
						return this.ok(this.writeInfo(a(2), a(3), a(4), 4, (p) => this.mem.writeU32(p, u(key))), 5);
					}
				}
			}

			case 'NtSetInformationThread': {
				if (a(0) !== CURRENT_THREAD) return null;
				const cls = a(1);
				const buf = a(2);
				let info: Record<string, unknown> = {};
				if (cls === 2 || cls === 13) {
					if (!this.writable(buf, 4)) return this.ok(STATUS_ACCESS_VIOLATION, 4);
					info = cls === 2 ? { priority: this.mem.readU32(buf) | 0 } : { idealProcessor: this.mem.readU32(buf) };
				} else if (cls === 5) {
					if (!this.writable(buf, 4)) return this.ok(STATUS_ACCESS_VIOLATION, 4);

					// impersonation tokens come from advapi32 handles this table does not know, only reverting is ported
					const token = this.mem.readU32(buf);
					if (token !== 0) return null;
					info = { tokenHandle: 0 };
				}
				return this.ok(t.NtSetInformationThread(-2, cls as never, info), 4);
			}

			case 'NtOpenThreadToken': {
				if (a(0) !== CURRENT_THREAD) return null;
				const res = t.NtOpenThreadToken(-2, a(1), a(2) !== 0);
				this.writeHandleOut(a(3), res.status, res.tokenHandle);
				return this.ok(res.status, 4);
			}

			case 'NtQueryAttributesFile':
			case 'NtQueryFullAttributesFile': {
				const full = fn === 'NtQueryFullAttributesFile';
				const path = this.filePath(a(0));
				if (path === null) return null;
				const need = full ? 56 : 40;
				if (!this.writable(a(1), need)) return this.ok(STATUS_ACCESS_VIOLATION, 2);
				const res = full ? await t.NtQueryFullAttributesFile(path) : await t.NtQueryAttributesFile(path);
				if (ntSuccess(res.status) && res.info) {
					const p = a(1);
					const i = res.info as {
						creationTime: bigint;
						lastAccessTime: bigint;
						lastWriteTime: bigint;
						changeTime: bigint;
						fileAttributes: number;
						allocationSize?: number;
						endOfFile?: number;
					};
					this.mem.writeU64(p, i.creationTime);
					this.mem.writeU64(p + 8, i.lastAccessTime);
					this.mem.writeU64(p + 16, i.lastWriteTime);
					this.mem.writeU64(p + 24, i.changeTime);
					if (full) {
						this.mem.writeU64(p + 32, BigInt(i.allocationSize ?? 0));
						this.mem.writeU64(p + 40, BigInt(i.endOfFile ?? 0));
						this.mem.writeU32(p + 48, i.fileAttributes);
						this.mem.writeU32(p + 52, 0);
					} else {
						this.mem.writeU32(p + 32, i.fileAttributes);
						this.mem.writeU32(p + 36, 0);
					}
				}
				return this.ok(res.status, 2);
			}

			case 'NtDeleteFile': {
				const path = this.filePath(a(0));
				if (path === null) return null;
				return this.ok(await t.NtDeleteFile(path), 1);
			}

			case 'NtCreateEvent': {
				const oa = this.objectInput(a(2));
				if (oa === null) return this.ok(STATUS_ACCESS_VIOLATION, 5);
				const res = t.NtCreateEvent(a(1), oa, (a(3) === 1 ? 1 : 0) as never, (a(4) & 0xff) !== 0);
				this.writeHandleOut(a(0), res.status, res.eventHandle);
				return this.ok(res.status, 5);
			}
			case 'NtCreateMutant': {
				const oa = this.objectInput(a(2));
				if (oa === null) return this.ok(STATUS_ACCESS_VIOLATION, 4);
				const res = t.NtCreateMutant(a(1), oa, (a(3) & 0xff) !== 0);
				this.writeHandleOut(a(0), res.status, res.mutantHandle);
				return this.ok(res.status, 4);
			}
			case 'NtCreateSemaphore': {
				const oa = this.objectInput(a(2));
				if (oa === null) return this.ok(STATUS_ACCESS_VIOLATION, 5);
				const res = t.NtCreateSemaphore(a(1), oa, a(3) | 0, a(4) | 0);
				this.writeHandleOut(a(0), res.status, res.semaphoreHandle);
				return this.ok(res.status, 5);
			}
			case 'NtCreateTimer': {
				const oa = this.objectInput(a(2));
				if (oa === null) return this.ok(STATUS_ACCESS_VIOLATION, 4);
				const res = t.NtCreateTimer(a(1), oa, (a(3) === 1 ? 1 : 0) as never);
				this.writeHandleOut(a(0), res.status, res.timerHandle);
				return this.ok(res.status, 4);
			}
			case 'NtOpenEvent':
			case 'NtOpenMutant':
			case 'NtOpenSemaphore': {
				const oa = this.objectInput(a(2));
				if (oa === null) return this.ok(STATUS_ACCESS_VIOLATION, 3);
				if (oa === undefined) return this.ok(NtdllStatus.STATUS_OBJECT_NAME_INVALID, 3);
				let status: number;
				let handle: number;
				if (fn === 'NtOpenEvent') {
					const res = t.NtOpenEvent(a(1), oa);
					status = res.status;
					handle = res.eventHandle;
				} else if (fn === 'NtOpenMutant') {
					const res = t.NtOpenMutant(a(1), oa);
					status = res.status;
					handle = res.mutantHandle;
				} else {
					const res = t.NtOpenSemaphore(a(1), oa);
					status = res.status;
					handle = res.semaphoreHandle;
				}
				this.writeHandleOut(a(0), status, handle);
				return this.ok(status, 3);
			}

			case 'NtSetEvent':
			case 'NtResetEvent':
			case 'NtPulseEvent': {
				const h = fromBridgeHandle(a(0));
				if (h === null) return null;
				const res = fn === 'NtSetEvent' ? t.NtSetEvent(h) : fn === 'NtResetEvent' ? t.NtResetEvent(h) : t.NtPulseEvent(h);
				if (ntSuccess(res.status)) this.writeU32Opt(a(1), res.previousState);
				return this.ok(res.status, 2);
			}
			case 'NtClearEvent': {
				const h = fromBridgeHandle(a(0));
				if (h === null) return null;
				return this.ok(t.NtClearEvent(h), 1);
			}
			case 'NtQueryEvent': {
				const h = fromBridgeHandle(a(0));
				if (h === null) return null;
				if (a(1) !== 0) return this.ok(NtdllStatus.STATUS_INVALID_INFO_CLASS, 5);
				const res = t.NtQueryEvent(h);
				if (!ntSuccess(res.status) || !res.info) return this.ok(res.status, 5);
				const info = res.info;
				return this.ok(
					this.writeInfo(a(2), a(3), a(4), 8, (p) => {
						this.mem.writeU32(p, info.eventType);
						this.mem.writeU32(p + 4, info.eventState);
					}),
					5,
				);
			}
			case 'NtReleaseMutant': {
				const h = fromBridgeHandle(a(0));
				if (h === null) return null;
				const res = t.NtReleaseMutant(h);
				if (ntSuccess(res.status)) this.writeU32Opt(a(1), res.previousCount);
				return this.ok(res.status, 2);
			}
			case 'NtReleaseSemaphore': {
				const h = fromBridgeHandle(a(0));
				if (h === null) return null;
				const res = t.NtReleaseSemaphore(h, a(1) | 0);
				if (ntSuccess(res.status)) this.writeU32Opt(a(2), res.previousCount);
				return this.ok(res.status, 3);
			}
			case 'NtSetTimer': {
				const h = fromBridgeHandle(a(0));
				if (h === null) return null;
				if (!this.writable(a(1), 8)) return this.ok(STATUS_ACCESS_VIOLATION, 7);

				// the APC routine (arg 2) is not delivered: the port has no guest APC queue
				const due = this.timeoutMs(a(1)) ?? 0;
				const res = t.NtSetTimer(h, due, a(5) | 0);
				if (ntSuccess(res.status) && a(6) !== 0 && this.writable(a(6), 1)) {
					this.mem.writeU8(a(6), res.previousState ? 1 : 0);
				}
				return this.ok(res.status, 7);
			}
			case 'NtCancelTimer': {
				const h = fromBridgeHandle(a(0));
				if (h === null) return null;
				const res = t.NtCancelTimer(h);
				if (ntSuccess(res.status) && a(1) !== 0 && this.writable(a(1), 1)) {
					this.mem.writeU8(a(1), res.currentState ? 1 : 0);
				}
				return this.ok(res.status, 2);
			}

			// waits only cover objects the table created: kernel32 handles keep going to the HLE scheduler
			case 'NtWaitForSingleObject': {
				const h = fromBridgeHandle(a(0));
				if (h === null) return null;
				return this.ok(await t.NtWaitForSingleObject(h, a(1) !== 0, this.timeoutMs(a(2))), 3);
			}
			case 'NtWaitForMultipleObjects': {
				const count = a(0);
				if (count === 0 || count > 64) return this.ok(STATUS_INVALID_PARAMETER, 5);
				if (!this.writable(a(1), count * 4)) return this.ok(STATUS_ACCESS_VIOLATION, 5);
				const handles: number[] = [];
				for (let i = 0; i < count; i++) {
					const h = fromBridgeHandle(this.mem.readU32(a(1) + i * 4));
					if (h === null) return null;
					handles.push(h);
				}
				// WAIT_TYPE: WaitAll = 0, WaitAny = 1
				const waitType = (a(2) === 0 ? 0 : 1) as never;
				return this.ok(await t.NtWaitForMultipleObjects(handles, waitType, a(3) !== 0, this.timeoutMs(a(4))), 5);
			}
			case 'NtSignalAndWaitForSingleObject': {
				const sig = fromBridgeHandle(a(0));
				const wait = fromBridgeHandle(a(1));
				if (sig === null || wait === null) return null;
				return this.ok(await t.NtSignalAndWaitForSingleObject(sig, wait, a(2) !== 0, this.timeoutMs(a(3))), 4);
			}
			default:
				return null;
		}
	}

	// =========================================================================
	// Ldr* loader calls (ldrCrt.ts NtdllLoader for refcounts, pinning and
	// notifications; module addresses always come from the HLE's own loader)
	// =========================================================================
	private ensureLdrModuleByName(name: string): { base: number } | null {
		const known = this.loader.getModuleByName(name);
		const found = this.host.findModule?.(name) ?? null;
		if (!found) return known ? { base: known.baseAddress } : null;
		if (!known) {
			this.loader.registerModule({ baseAddress: found.base, sizeOfImage: found.size, baseDllName: name });
		}
		return { base: found.base };
	}

	private ensureLdrModuleByBase(base: number): boolean {
		if (this.loader.getModuleByBase(base)) return true;
		const name = this.host.moduleName?.(base) ?? null;
		if (!name) return false;
		const entry = this.loader.registerModule({ baseAddress: base, sizeOfImage: PSEUDO_MODULE_SIZE, baseDllName: name });
		return entry.baseAddress === base >>> 0;
	}

	private async dispatchLdr(fn: string, args: readonly number[]): Promise<NtdllBridgeResult | null> {
		const a = (i: number): number => (args[i] ?? 0) >>> 0;
		const ldr = this.loader;
		switch (fn) {
			case 'LdrLoadDll': {
				const name = this.readCountedString(a(2), true);
				if (!name) return this.ok(STATUS_INVALID_PARAMETER, 4);
				const chars = a(1) !== 0 && this.writable(a(1), 4) ? this.mem.readU32(a(1)) : 0;
				if (!ldr.getModuleByName(name)) {
					const mod = (await this.host.loadModule?.(name)) ?? null;
					if (!mod) return this.ok(STATUS_DLL_NOT_FOUND, 4);
					this.pendingModule = { baseAddress: mod.base, sizeOfImage: mod.size, baseDllName: name };
				}
				try {
					const res = ldr.LdrLoadDll(null, chars, name);
					if (ntSuccess(res.status)) this.writeU32Opt(a(3), res.moduleHandle);
					return this.ok(res.status, 4);
				} finally {
					this.pendingModule = null;
				}
			}
			case 'LdrGetDllHandle':
			case 'LdrGetDllHandleEx': {
				const ex = fn === 'LdrGetDllHandleEx';
				const off = ex ? 1 : 0;
				const argc = ex ? 5 : 4;
				const name = this.readCountedString(a(off + 2), true);
				if (!name) return this.ok(STATUS_INVALID_PARAMETER, argc);
				const mod = this.ensureLdrModuleByName(name);
				if (!mod) return this.ok(STATUS_DLL_NOT_FOUND, argc);
				const res = ex ? ldr.LdrGetDllHandleEx(a(0), null, 0, name) : ldr.LdrGetDllHandle(null, 0, name);
				if (ntSuccess(res.status)) this.writeU32Opt(a(off + 3), mod.base);
				return this.ok(res.status, argc);
			}
			case 'LdrGetProcedureAddress':
			case 'LdrGetProcedureAddressEx': {
				const argc = fn === 'LdrGetProcedureAddressEx' ? 5 : 4;
				const base = a(0);
				if (!this.ensureLdrModuleByBase(base)) return this.ok(STATUS_DLL_NOT_FOUND, argc);
				const name = a(1) !== 0 ? this.readCountedString(a(1), false) : null;
				const ordinal = a(2) & 0xffff;
				if (!name && ordinal === 0) return this.ok(STATUS_INVALID_PARAMETER, argc);
				const addr = this.host.getProcAddress?.(base, name ? name : ordinal) ?? 0;
				if (addr === 0) return this.ok(name ? STATUS_PROCEDURE_NOT_FOUND : STATUS_ORDINAL_NOT_FOUND, argc);
				this.writeU32Opt(a(3), addr);
				return this.ok(NtdllStatus.STATUS_SUCCESS, argc);
			}
			case 'LdrAddRefDll': {
				if (!this.ensureLdrModuleByBase(a(1))) return this.ok(STATUS_DLL_NOT_FOUND, 2);
				return this.ok(ldr.LdrAddRefDll(a(0), a(1)), 2);
			}
			case 'LdrUnloadDll': {
				if (ldr.getModuleByBase(a(0))) return this.ok(ldr.LdrUnloadDll(a(0)), 1);

				// the HLE never unmaps modules, so a handle it knows is a successful no-op
				return this.ok(this.host.moduleName?.(a(0)) ? NtdllStatus.STATUS_SUCCESS : STATUS_DLL_NOT_FOUND, 1);
			}
			case 'LdrDisableThreadCalloutsForDll': {
				if (!this.ensureLdrModuleByBase(a(0))) return this.ok(STATUS_DLL_NOT_FOUND, 1);
				return this.ok(ldr.LdrDisableThreadCalloutsForDll(a(0)), 1);
			}
			case 'LdrRegisterDllNotification': {
				// the guest callback is recorded by cookie only: host-side loads cannot
				// re-enter the guest CPU synchronously, so notifications are not delivered
				if (a(1) === 0) return this.ok(STATUS_INVALID_PARAMETER, 4);
				const res = ldr.LdrRegisterDllNotification(a(0), () => undefined, a(2));
				if (ntSuccess(res.status)) this.writeU32Opt(a(3), res.cookie);
				return this.ok(res.status, 4);
			}
			case 'LdrUnregisterDllNotification':
				return this.ok(ldr.LdrUnregisterDllNotification(a(0)), 1);
			case 'LdrShutdownProcess':
				ldr.LdrShutdownProcess();
				return this.ok(0, 0);
			case 'LdrShutdownThread':
				ldr.LdrShutdownThread();
				return this.ok(0, 0);
			default:
				return null;
		}
	}

	// =========================================================================
	// NTDLL CRT leaf functions (ldrCrt.ts NtdllCrt), cdecl
	// =========================================================================
	private dispatchCrt(fn: string, args: readonly number[]): NtdllBridgeResult | null {
		const a = (i: number): number => (args[i] ?? 0) >>> 0;
		const crt = this.crt as unknown as Record<string, (...v: number[]) => number>;
		if (CRT_UNARY.has(fn)) return { returnValue: crt[fn](a(0)) >>> 0, stackBytes: 0 };
		if (CRT_BINARY.has(fn)) return { returnValue: crt[fn](a(0), a(1)) >>> 0, stackBytes: 0 };

		// _alldvrm/_aulldvrm: two 64-bit operands, callee pops 16 bytes,
		// quotient in EDX:EAX and remainder in EBX:ECX
		const signed = fn === '_alldvrm';
		const join = (lo: number, hi: number): bigint => {
			const v = (BigInt(hi) << 32n) | BigInt(lo);
			return signed ? BigInt.asIntN(64, v) : v;
		};
		const divisor = join(a(2), a(3));
		if (divisor === 0n) return null;
		const res = signed ? this.crt._alldvrm(join(a(0), a(1)), divisor) : this.crt._aulldvrm(join(a(0), a(1)), divisor);
		const q = BigInt.asUintN(64, res.quotient);
		const r = BigInt.asUintN(64, res.remainder);
		return {
			returnValue: Number(q & 0xffff_ffffn) >>> 0,
			edx: Number(q >> 32n) >>> 0,
			ecx: Number(r & 0xffff_ffffn) >>> 0,
			ebx: Number(r >> 32n) >>> 0,
			stackBytes: 16,
		};
	}
}
